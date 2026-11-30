import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createPublicReaderAdapter} from '../public-reader-adapter.mjs';

test('a chapter axiom in each published book resolves to its exact registered source passage', () => {
  const root = new URL('../',import.meta.url);
  const json = name => JSON.parse(readFileSync(new URL(name,root)));
  const catalog = json('data/catalogue.json');
  for (const header of catalog.works) {
    const work = json(catalog.public_assets.works[header.id].url);
    const adapter = createPublicReaderAdapter({...catalog,works:[work],lateral:{id:'',sections:[],parents:[]}});
    let found = false;
    for (const sheet of work.units.filter(unit => unit.layer === 'CH')) {
      for (const section of sheet.sections) {
        for (const item of section.items) {
          const reference = adapter.reference(item.id);
          const source = reference?.source_passages?.[0];
          if (!source) continue;
          const target = adapter.index.nodes.get(source.id);
          assert.equal(target.kind,'passage');
          assert.equal(target.work.id,work.id);
          assert.equal(target.unit.id,source.unit_id);
          assert.ok(adapter.chapter(target.unit.id).passages.some(p => p.id === source.id));
          found = true;
          break;
        }
        if (found) break;
      }
      if (found) break;
    }
    assert.ok(found,work.title);
  }
});
