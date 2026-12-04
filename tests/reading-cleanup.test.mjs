import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPublicReaderAdapter} from '../public-reader-adapter.mjs';
import {publicReadingText} from '../native/reading-views.mjs';

const data=JSON.parse(readFileSync(new URL('../data/library.json',import.meta.url)));

test('Kant model axioms hide role tags in reading panes and viewer cards but retain the recorded sheet',()=>{
  const folder=new URL('../data/kant-readings/',import.meta.url);
  const index=JSON.parse(readFileSync(new URL('index.json',folder)));
  const sheets=JSON.parse(readFileSync(new URL(index.sheets[index.shelf_sheet],folder)));
  const sheet=Object.values(sheets).find(row=>row.id==='WB_BDE0');
  const item=sheet.sections.flatMap(section=>section.items).find(row=>row.id==='WB_BDE0:GA-01');
  const raw=item.text;
  assert.match(raw,/^\[Persistent\] Every added determination/);
  const projected=()=>createPublicReaderAdapter({works:[{id:'model',slug:'model',sources:[],units:[sheet]}]},{partial:true});
  const adapter=projected();
  const pane=adapter.unit(sheet.id).sections.flatMap(section=>section.items).find(row=>row.id===item.id);
  const prose=raw.slice('[Persistent] '.length);
  assert.equal(pane.reading_text,prose);
  assert.equal(adapter.card(item.id).reading_text,prose);
  assert.ok(pane.reading_block_html.includes(prose));
  assert.deepEqual(pane.source_trace,item.refs);
  assert.equal(pane.text,raw);
  assert.equal(item.text,raw);
  for(const [input,expected] of [
    ['**[Emergent]** [Mutating] A [Persistent] reference.','A [Persistent] reference.'],
    ['[Persistent](https://example.org) is a link.','[Persistent](https://example.org) is a link.'],
    ['[Editor] An actual textual note.','[Editor] An actual textual note.'],
  ]){
    item.text=input;
    assert.equal(projected().card(item.id).reading_text,expected);
    assert.equal(item.text,input);
  }
});

test('every public CARE sheet uses clean prose without changing canonical text or routes',()=>{
  const original=JSON.stringify(data),adapter=createPublicReaderAdapter(data);
  const originalState={readingLanguages:Object.fromEntries(data.works.map(work=>[work.id,'original']))};
  let count=0;
  for(const source of [...data.works.flatMap(work=>work.units),data.lateral].filter(Boolean)){
    const display=adapter.unit(source.id,originalState);
    for(const [sectionIndex,section] of source.sections.entries()){
      for(const [position,item] of section.items.entries()){
        const projected=display.sections[sectionIndex].items[position];
        assert.equal(projected.text,item.text);
        assert.deepEqual(projected.source_trace,item.refs);
        assert.doesNotMatch(projected.reading_text,/^\[(?:Persistent|Mutating|Attractor|Emergent|Terminal)\]|\n(?:Relation Type|Inheritance Type|Source Trace)\s*[—:]/);
        const card=adapter.card(item.id,{state:originalState});
        assert.equal(card.text,item.text);
        assert.equal(card.reading_text,projected.reading_text);
        if(projected.reading_text!==item.text)count++;
      }
    }
  }
  assert.ok(count>700);
  assert.equal(JSON.stringify(data),original);
});

test('saved translation cleanup is pinned to its exact original wording',()=>{
  let checked=0;
  function visit(value){
    if(Array.isArray(value))return value.forEach(visit);
    if(!value||typeof value!=='object')return;
    if(value.id&&value.text?.startsWith('[Mutating]')){
      assert.ok(!publicReadingText(value).startsWith('[Mutating]'));
      assert.equal(publicReadingText({...value,text:'A newly revised claim.'}),'A newly revised claim.');
      checked++;
    }
    Object.values(value).forEach(visit);
  }
  visit(data);
  assert.ok(checked>0);
});
