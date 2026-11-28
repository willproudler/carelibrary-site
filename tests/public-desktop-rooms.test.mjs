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
