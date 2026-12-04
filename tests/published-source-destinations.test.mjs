import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createPublicReaderAdapter} from '../public-reader-adapter.mjs';

test('the Reader opens the complete published source from any chapter in the selected language', () => {
  const json = name => JSON.parse(readFileSync(new URL('../'+name,import.meta.url)));
  const catalog = json('data/catalogue.json');
  for (const header of catalog.works) {
    const work = json(catalog.public_assets.works[header.id].url);
    const adapter = createPublicReaderAdapter({works:[work]});
    const source = work.sources[Math.floor(work.sources.length / 2)];
    const stack = adapter.stack(work.id, {rawUnitId:source.id, readingLanguage:'en'});
    const book = stack.readSourceBook(stack.active_chapter);
    const ids = work.sources.map(row => row.id);
    assert.deepEqual(book.chapters.map(row => row.raw_unit_id), ids, work.title);
    assert.deepEqual(book.chapters.find(row => row.raw_unit_id === source.id).passages.map(row => row.text),
      stack.active_chapter.passages.map(row => row.text), work.title);
    assert.ok(book.chapters.at(-1).passages.some(row => row.text), work.title);
    if (work.sources[0].id === 'RAW_JP8E_SEC1') {
      assert.equal(book.chapters.length,76);
      assert.equal(book.translatedCount,76);
      const original = stack.readSourceBook(stack.active_chapter,{original:true});
      assert.equal(original.language,'grc');
      assert.deepEqual(original.chapters.map(row => row.raw_unit_id),ids);
      assert.equal(original.chapters.at(-1).passages.at(-1).text,work.sources.at(-1).paragraphs.at(-1).text);
    }
  }
});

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

test('Timaeus shows matching chapter ranges and reading-language titles in panes, sliders and routes', () => {
  const json = path => JSON.parse(readFileSync(new URL('../'+path,import.meta.url)));
  const catalog=json('data/catalogue.json');
  const header=catalog.works.find(w=>w.units.some(u=>u.id==='MC_JP8E_L2_01'));
  const work=json(catalog.public_assets.works[header.id].url);
  const adapter=createPublicReaderAdapter({...catalog,works:[work],lateral:{id:'',sections:[],parents:[]}});
  const routes=catalog.public_assets.route_books[work.id];
  const route=json(routes.url), english=json(routes.translations.en);
  for(const [id,range] of [['CL_JP8E_01','Chapters 01–03'],['MC_JP8E_L2_01','Chapters 01–48']]){
    const unit=work.units.find(u=>u.id===id), variant=unit.translations.find(v=>v.language_code==='en');
    const en=adapter.unit(id,{readingLanguage:'en'}),original=adapter.unit(id,{readingLanguage:'original'});
    const options=adapter.stack(work.id,{unitId:id,readingLanguage:'en'}).sheet_options[unit.layer];
    assert.equal(en.identity.range_label,range);
    assert.equal(options.find(row=>row.id===id).range_label,range);
    assert.equal(en.title,variant.reading_title);
    assert.ok(en.title && en.title!==range && en.title!==unit.original_title);
    assert.equal(english.variants[variant.id].title,en.title);
    assert.notEqual(original.title,en.title);
    assert.equal(route.panes.find(p=>p.unit_id===id).title,original.title);
  }
});
