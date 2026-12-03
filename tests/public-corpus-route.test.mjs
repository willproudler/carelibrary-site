import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryLoader} from '../library-loader.mjs';
import {createPublicAssetPlan} from '../tools/build-public-assets.mjs';
import {bookPane,publishedCorpusRoute} from '../public-corpus-route.mjs';

const pane=(id,unit_id,layer,items,origin_pane_ids=[])=>({id,unit_id,layer,items,origin_pane_ids,strict_origin_bindings:true});
const field={id:'field',reference_mode:'preserved-on-demand',bundle:{field:'corpus',preview_depth:'WB',members:[],
  panes:[pane('final','CB','CB',[{id:'CB:a',source_trace:['WB:a','WB:b','OLD:a']}],['whole-a','whole-b','old'])],
  route_panes:[pane('whole-a','WB','WB',[{id:'WB:a'}]),pane('whole-b','WB','WB',[{id:'WB:b'}]),pane('old','OLD','WB',[{id:'OLD:a'}])]}};
const model={corpus:'CB',field:'field',title:'Corpus',books:['A','B'],nodes:[],routes:{
  A:{scope:'whole-a',unit:'WB'},B:{scope:'whole-b',unit:'WB'}}};
const book=work=>({work,title:work,panes:[
  {unit_id:'WB',layer:'WB',rows:[['WB:'+work.toLowerCase(),'Whole book',['CH:shared']]]},
  {unit_id:'CH',layer:'CH',rows:[['CH:shared','Chapter in '+work,['RAW:p']]]},
  {unit_id:'RAW',layer:'SOURCE',rows:[['RAW:p','Passage in '+work]]},
]});
test('each exact WB continues to its own source, including colliding passage addresses',async()=>{
 const calls=[],progress=[];
 const {reference,bundle}=await publishedCorpusRoute(field,model,'final','CB:a',
   async id=>{calls.push(id);return book(id);},value=>progress.push(value));
 assert.deepEqual(progress.map(p=>p.books),[0,1,2]);
 assert.deepEqual(progress.map(p=>p.links),[3,5,7]);
 assert.ok(progress.every(p=>p.total===2));
 assert.equal(progress.at(-1).links,reference.route_edges.length);
 assert.deepEqual(calls.sort(),['A','B']);
 assert.deepEqual(reference.route_layers.SOURCE.map(c=>c.text).sort(),['Passage in A','Passage in B']);
 assert.equal(reference.route_edges.length,7);
 for(const c of reference.route_layers.SOURCE){
  assert.ok(bundle.panes.some(p=>p.id===c.source_pane));
  assert.ok(reference.route_edges.some(e=>e.source_pane===c.source_pane&&e.target_pane===bookPane(c.work_id,'CH')));
 }
});
test('follow a nested citation inside its edition and reject another sheet with the same address',async()=>{
 const r=await publishedCorpusRoute(field,model,bookPane('B','CH'),'CH:shared',async id=>book(id));
 assert.deepEqual(r.reference.route_layers.SOURCE.map(c=>c.text),['Passage in B']);
 await assert.rejects(publishedCorpusRoute(field,model,bookPane('B','RAW'),'CH:shared',async id=>book(id)));
});

test('Corpus uses the selected saved wording throughout the sealed route and the open WB sheet', async()=>{
 const source={id:'RAW',title:'Source',sha256:'source-hash',paragraphs:[
   {id:'p',text:'Original passage'},{id:'q',text:'Unaligned passage'}],
   translations:[{id:'s-en',source_sha256:'source-hash',language_code:'en',paragraphs:[
     {id:'p',text:'English passage',source_paragraph_ids:['p']},
     {id:'q',text:'Composite display',source_paragraph_ids:['p','q']}]}]};
 const sections=(id,text,refs=[])=>[{name:'Section',number:'1',items:[{id,text,refs}]}];
 const sheet=(id,layer,ref,refs)=>({id,title:id,layer,sha256:id+'-hash',revision:'1',
   sections:sections(ref,'Original '+id,refs),
   translations:['en','de'].map(code=>({id:id+code,language_code:code,title:code+' '+id,source_sha256:id+'-hash',revision:'1',
     sections:sections(ref,code+' '+ref,['unrecorded-trace'])}))});
 const work={id:'A',slug:'a',seal:'seal-A',title:'Book A',language_code:'grc',sources:[source],
   units:[sheet('CH','CH','ch',['p','q']),sheet('WB','WB','wb',['ch'])]};
 const {catalog,files}=createPublicAssetPlan({works:[work]});
 const requests=[];
 const loader=createLibraryLoader(catalog,{baseURL:'https://example.test/',fetch:async url=>{
   const path='.'+url.pathname;requests.push(path);return new Response(files.get(path));}});
 const wb={id:'wb',text:'Original WB',reading_html:'<b>Original WB</b>',reading_text:'Original WB',section_number:'1'};
 const origin=pane('whole-a','WB','WB',[wb]);
 origin.sections=[{name:'Original section',items:[wb]}];
 const field={reference_mode:'preserved-on-demand',bundle:{field:'corpus',preview_depth:'WB',
   panes:[pane('root','CB','CB',[{id:'cb',source_trace:['wb']}],['whole-a'])],route_panes:[origin]}};
 const map={corpus:'CB',title:'Corpus',books:['A'],nodes:[],routes:{A:{scope:'whole-a',unit:'WB'}}};
 const open=(scope,id,preference={})=>publishedCorpusRoute(field,map,scope,id,work=>loader.routeBook(work,preference));
 const {reference}=await open('root','cb');
 assert.equal(reference.route_layers.WB[0].text,'en wb');
 assert.equal(reference.built_from[0].text,'en wb');
 assert.equal(reference.route_layers.WB[0].reading_html,undefined);
 assert.equal(reference.route_layers.CH[0].sheet_title,'en CH');
 assert.deepEqual(reference.source_passages.map(c=>c.text),['English passage','Unaligned passage']);
 assert.deepEqual(reference.route_edges.map(e=>[e.source_id,e.target_id]),[['wb','cb'],['ch','wb'],['p','ch'],['q','ch']]);
 const selected=await open('whole-a','wb',{readingLanguage:'de',paneVersions:{CH:'original'}});
 assert.equal(selected.reference.text,'de wb');
 const paneItem=selected.bundle.panes.find(p=>p.id==='whole-a').sections[0].items[0];
 assert.equal(paneItem.text,'de wb');assert.equal(paneItem.reading_html,undefined);
 assert.equal(selected.reference.route_layers.CH[0].text,'Original CH');
 const original=await open('root','cb',{readingLanguage:'original'});
 assert.deepEqual(original.reference.route_edges,reference.route_edges);
 assert.equal(original.reference.route_layers.WB[0].text,'Original WB');
 assert.equal(wb.reading_html,'<b>Original WB</b>');
 assert.equal((await open(bookPane('A','CH'),'ch',{readingLanguage:'en'})).reference.text,'en ch');
 assert.equal(requests.includes(catalog.public_assets.works.A.url),false);
 assert.equal(requests.length,3,'one graph and the two requested languages, reused on navigation');
});
