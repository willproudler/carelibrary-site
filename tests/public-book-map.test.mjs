import assert from 'node:assert/strict';
import test from 'node:test';
import {projectCorpusMap} from '../tools/public-corpus-map.mjs';
import {createLibraryLoader} from '../library-loader.mjs';

const field = {id:'published',entity_id:'CB',title:'Corpus'};
function book(id,seal,revision) {
  return {id,slug:id,seal,title:id,units:[{id:'WB',layer:'WB',revision}],sources:[]};
}
const a = book('a','one','first'), b = book('b','two','second');
const pane = (id,version) => ({id,unit_id:'WB',layer:'WB',version,items:[{id:'axiom'}, {id:version}]});
const bundle = {id:field.id,entity_id:'CB',
  route_panes:[pane('left','first'),pane('right','second')],
  panes:[{id:'root',unit_id:'CB',layer:'CB',origin_pane_ids:['left','right'],
    sections:[{number:1,item_ids:['claim']}],items:[{id:'claim',source_trace:['axiom','first']}]}],
  source_units:[{unit_id:'WB',revisions:[{seal_id:'one',revision_id:'first'},{seal_id:'two',revision_id:'second'}]}]};

test('corpus book links use the exact published seal and revision, including colliding unit IDs', () => {
  const model = projectCorpusMap(field,bundle,[a,b,book('stale','two','first')]);
  assert.deepEqual(model.books,['a','b']);
  assert.equal(model.routes.a.scope,'left');
  assert.equal(model.routes.b.scope,'right');
  assert.deepEqual(model.nodes.find(n=>n.kind==='CB').sheet.sections[0].items[0].sources,['a']);
  assert.deepEqual(projectCorpusMap(field,bundle,[a,book('ambiguous','one','first'),b]).books,['b']);
  assert.equal(projectCorpusMap(field,bundle,[book('unrelated','three','third')]),null);
});

test('two books share one immutable map fetch, including overlapping opens', async () => {
  const model = projectCorpusMap(field,bundle,[a,b]);
  const descriptor = {url:'./data/chunks/map-'+'a'.repeat(24)+'.json',corpus:model.corpus};
  let requests = 0;
  const loader = createLibraryLoader({works:[a,b],public_assets:{version:1,book_maps:{a:descriptor,b:descriptor}}},{
    baseURL:'https://example.test/library.html',fetch:async (_url,options)=>{
      requests++; assert.equal(options.cache,'force-cache');
      return new Response(JSON.stringify(model));
    }});
  await Promise.all([loader.ensureBookMap('a'),loader.ensureBookMap('b'),loader.ensureBookMap('unrelated')]);
  assert.equal(requests,1);
  assert.equal(loader.bookMap('a'),loader.bookMap('b'));
  assert.equal(loader.bookMap('unrelated'),undefined);
});
