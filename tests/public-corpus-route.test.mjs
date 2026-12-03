import test from 'node:test';
import assert from 'node:assert/strict';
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
 const calls=[];
 const {reference,bundle}=await publishedCorpusRoute(field,model,'final','CB:a',async id=>{calls.push(id);return book(id);});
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
