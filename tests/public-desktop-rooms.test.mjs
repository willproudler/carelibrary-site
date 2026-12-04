import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {lineageGraph, translatedSheets} from '../native/public-desktop-rooms.mjs';

const work = {
  id: 'published', title: 'Published work', author: 'Writer',
  sources: [{id: 'source', chapter_id: 'chapter', order: 1, title: 'Source'}],
  units: [
    {id: 'chapter', layer: 'CH', title: 'Chapter', parents: []},
    {id: 'macro_L2_01', layer: 'MC', title: 'Macro', parents: ['chapter', 'unpublished']},
    {id: 'whole', layer: 'WB', title: 'Whole', parents: ['macro_L2_01'], translations: [
      {id: 'saved-fr', language_code: 'fr', sections: [{items: [{text: 'Rendu sauvegardé'}]}]},
    ]},
  ],
};

test('published Lineage uses the Mac map with recorded work-local links', () => {
  const graph = lineageGraph(work);
  assert.deepEqual(graph.nodes.map(({id, parents}) => [id, parents]), [
    ['source', []], ['chapter', ['source']], ['macro_L2_01', ['chapter']], ['whole', ['macro_L2_01']],
  ]);
  assert.deepEqual(work.units[0].parents, []);
  assert.equal(graph.nodes[2].mc_level, 2);
  const board = readFileSync(new URL('../native/lineage-board.mjs', import.meta.url), 'utf8');
  const render = new Function(board.replace('export default function (', 'function mount (') + '\nreturn {mapBoard, readState};')();
  const data = {graph, work: work.id, details: {id: 'whole'}, notes: [], groups: [], history: {states: []}, divergence: []};
  const markup = render.mapBoard(data, render.readState(data, {}));
  assert.match(markup, /Lineage map for Published work/);
  assert.match(markup, /macro_L2_01/);
  assert.doesNotMatch(markup, /unpublished/);
});

test('Compare offers only sheets with a distinct saved rendition', () => {
  assert.deepEqual(translatedSheets(work).map(row => row.id), ['whole']);
  const noReading = {...work, units: [{...work.units[2], translations: [{id: 'header-only', language_code: 'fr'}]}]};
  assert.deepEqual(translatedSheets(noReading), []);
});

test('Compare keeps metacluster depths in the same order as the Mac reader', () => {
  const sheet = work.units[2];
  const rows = ['CH_1','MC_X_L1_01','WB_1','MC_X_L2_01','CL_1','MC_X_L1_02']
    .map(id => ({...sheet,id,layer:id.split('_')[0]}));
  assert.deepEqual(translatedSheets({...work,units:rows}).map(row => row.id),
    ['WB_1','MC_X_L2_01','MC_X_L1_01','MC_X_L1_02','CL_1','CH_1']);
});

test('the Kant shelf entry opens the latest reading per provider and offers earlier readings on demand', async () => {
  const {createLibraryLoader} = await import('../library-loader.mjs');
  const {createPublicReaderAdapter} = await import('../public-reader-adapter.mjs');
  const folder = new URL('../data/kant-readings/', import.meta.url);
  const index = JSON.parse(readFileSync(new URL('index.json', folder)));
  const kant = {...work, id:'WORK_KANT_PURE_REASON', slug:'kant', version_work_id:index.edition};
  const requests = [];
  const loader = createLibraryLoader({public_assets:{version:1},works:[kant]}, {
    fetch:async url => {
      requests.push(url.pathname.split('/').at(-1));
      return new Response(readFileSync(new URL(requests.at(-1), folder)));
    },
  });
  assert.deepEqual(requests, []);
  const models = await loader.modelReadings(kant);
  const source = models.opening;
  const peers = await models.sheet(source);
  assert.deepEqual(models.shelf_models.map(row => row.label),
    ['GPT-6.2 Astra', 'Claude Haiku 5.5', 'Gemini 3.5 Flash Lite', 'DeepSeek Flash', 'Grok 4.6']);
  const selected = new Set(models.shelf_models.map(row => row.id));
  const optional = models.readings.filter(row => !selected.has(row.id));
  assert.deepEqual(optional.map(row => row.positions[source][1]), ['gpt-5.6-luna']);
  assert.equal(models.readings.length, 6);
  assert.equal(new Set(models.readings.map(row => row.positions[source][0])).size, 6);
  assert.equal(peers.length, 5);
  const adapter = createPublicReaderAdapter({works:peers}, {partial:true});
  for (const row of models.readings.slice(1)) {
    const [id, model] = row.positions[source];
    assert.ok(row.models[model].label);
    assert.ok(adapter.unit(id).item_count > 0);
  }
  await models.sheet(source);
  assert.deepEqual(requests, ['index.json',index.sheets[source]]);
  assert.equal(loader.data.works.length, 1);
  const peer = await loader.ensureModelBook(models.readings[1].slug);
  const full = createPublicReaderAdapter({works:[peer]});
  const item = adapter.unit(models.readings[1].positions[source][0]).sections[0].items[0];
  assert.equal(full.card(item.id).id, item.id);
  assert.equal(requests.length, 3);
  assert.match(readFileSync(new URL('../index.html',import.meta.url),'utf8'), /href="\/library\.html#view=compare&amp;book=kant&amp;readings=models">Compare Kant across models/);
});

test('named Explore sheets keep the books in order and link to their readings', () => {
  const js = readFileSync(new URL('../native/study-desk.mjs', import.meta.url), 'utf8');
  const {library, shelfResults, shelfDefaults, exploreShelf, exploreContent, exploreTip, exploreList, dailyExploreAxiom} = new Function(
    js.replace('export default function(component)', 'function mount(component)') +
    '\nreturn {library,shelfResults,shelfDefaults,exploreShelf,exploreContent,exploreTip,exploreList,dailyExploreAxiom}')();
  const index = JSON.parse(readFileSync(new URL('../data/kant-readings/index.json', import.meta.url)));
  const comparison = {url:'#view=compare&book=kant&readings=models', models:index.shelf_models};
  const books = [{id:'a',title:'A book',author:'A writer',beta_available:true}];
  for (const scope of ['', 'beta']) {
    const data = {books, library_scope:scope, explore_surface:'browser', kant_compare:comparison, interface_language:'de'};
    const state = shelfDefaults();
    assert.deepEqual(shelfResults(data,state).selection.items.map(row=>row.id), ['a']);
    assert.match(library(data,state), /data-shelf-grid><section data-explore-shelf/);
    assert.equal(exploreList.filter(kind=>kind==='sources').length,1);
    const sheet = kind => exploreContent(data,exploreTip(data,kind,{}),kind,false);
    for (const kind of exploreList) {
      assert.deepEqual([...sheet(kind).matchAll(/data-explore-step="(-?1)"/g)].map(match=>match[1]),['-1','1']);
      assert.doesNotMatch(sheet(kind),/data-explore-dot/);
    }
    assert.match(sheet('language'),/data-explore-locale/);
    assert.match(sheet('language'),/lang="de" translate="no" selected>Deutsch/);
    assert.match(sheet('compare'),/view=compare&amp;book=kant/);
    assert.match(sheet('corpus'),/corpus_ref=CB_PUBLISHED_BETA_LIBRARY%3AGA-01/);
    assert.match(sheet('contest'),/inspect=axiom/);
    assert.match(sheet('sources'),/Project Gutenberg/);
    assert.match(sheet('mac'),/data:image\/png/);
    assert.match(sheet('numo'),/data-numogram-zone=/);
    assert.equal(exploreShelf({...data,studio_embed:true},state),'');
  }
  const today = new Date(2026,11,2);
  assert.deepEqual(dailyExploreAxiom([],today),dailyExploreAxiom([],today));
  assert.notEqual(dailyExploreAxiom([],today).ref,dailyExploreAxiom([],new Date(2026,11,3)).ref);
});

test('Run Room shows the Mac ledger for each empty status',async()=>{
  const {default:views}=await import('../native/empty-run-ledgers.mjs');
  assert.deepEqual(Object.keys(views),['now','needs_you','finished']);
  for(const [view,html] of Object.entries(views)){
    assert.ok(html.includes('utility '+view));
    assert.match(html,/<thead>/);
    assert.match(html,/<tbody><\/tbody>/);
    assert.match(html,/No (running|paused|completed) builds/);
  }
});
