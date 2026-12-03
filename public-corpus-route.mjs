// Continue each preserved whole-book citation only inside its bound published edition.
import {fieldReference,loadPublicField} from './public-fields.mjs';

const indices = new WeakMap();
export const bookPane = (work,unit) => 'edition:'+work+':'+unit;
function bookIndex(book) {
  if (indices.has(book)) return indices.get(book);
  const items=new Map(), uses=new Map();
  for(const pane of book.panes) for(const row of pane.rows) {
    items.set(row[0],{pane,row});
    for(const ref of row[2]||[]) {
      if(!uses.has(ref))uses.set(ref,[]);
      uses.get(ref).push(row[0]);
    }
  }
  const result={items,uses};indices.set(book,result);return result;
}
export async function publishedCorpusRoute(field,model,scope,id,loadBook) {
  if(!scope||!id)throw Error('This route has no recorded sheet address.');
  const bookId=model.books.find(work=>scope.startsWith(bookPane(work,'')));
  let root,upper;
  if(!bookId){
    await loadPublicField(field);
    upper=fieldReference(field,scope,id,{completeCorpus:true});
    if(!upper || upper.source_pane!==scope)throw Error('This citation is unavailable in the selected corpus edition.');
  }
  const panes=new Map(),cards=new Map(),edges=new Map(),feeds=new Map();
  const key=(pane,ref)=>JSON.stringify([pane,ref]);
  function addCard(card){
    const k=key(card.source_pane,card.id);
    if(!cards.has(k))cards.set(k,{...card,node_id:k});
    return cards.get(k);
  }
  function link(from,to,kind){
    const pair=JSON.stringify([from.node_id,to.node_id]);
    if(edges.has(pair))return;
    edges.set(pair,{source_id:from.id,target_id:to.id,source_pane:from.source_pane,target_pane:to.source_pane,
      source_node_id:from.node_id,target_node_id:to.node_id,source_layer:from.layer,target_layer:to.layer,kind});
    if(!feeds.has(from.node_id))feeds.set(from.node_id,new Set());
    feeds.get(from.node_id).add(to.id);
  }
  const boundary=new Map(Object.entries(model.routes).map(([work,r])=>[r.scope,work]));
  if(upper){
    root=addCard(upper);
    for(const c of Object.values(upper.route_layers).flat())addCard(c);
    const queue=[...field.bundle.panes,...field.bundle.route_panes];
    for(let i=0;i<queue.length;i++){
      const p=queue[i];if(panes.has(p.id))continue;
      panes.set(p.id,p);queue.push(...(p.variants||[]));
    }
    for(const e of upper.route_edges){
      const a=cards.get(key(e.source_pane,e.source_id)),b=cards.get(key(e.target_pane,e.target_id));
      if(a&&b)link(a,b,e.kind);
    }
  }
  const starts=new Map();
  if(bookId)starts.set(bookId,[id]);
  else for(const c of cards.values()){
    const work=boundary.get(c.source_pane);
    if(work&&c.layer==='WB'&&c.resolved!==false){
      c.work_id=work;
      if(!starts.has(work))starts.set(work,[]);
      starts.get(work).push(c.id);
    }
  }
  const books=await Promise.all([...starts.keys()].map(loadBook));
  for(const book of books){
    const work=book.work, binding=model.routes[work], {items,uses}=bookIndex(book);
    const paneScope=p=>p.unit_id===binding.unit?binding.scope:bookPane(work,p.unit_id);
    const make=({pane,row})=>{
      const saved=paneScope(pane);
      if(!panes.has(saved))panes.set(saved,{id:saved,unit_id:pane.unit_id,layer:pane.layer,title:pane.title,
        reading_title:pane.title,work_id:work,work_title:book.title,version:pane.version,role:'origin'});
      return addCard({id:row[0],text:row[1],source_pane:saved,unit_id:pane.unit_id,work_id:work,
        work_title:book.title,sheet_title:pane.title,title:pane.title,layer:pane.layer,resolved:true,
        kind:pane.layer==='SOURCE'?'passage':row[0]===pane.unit_id?'sheet':'axiom'});
    };
    const first=items.get(id),outgoing=Boolean(bookId&&first?.pane.layer==='SOURCE');
    if(bookId){
      if(!first||paneScope(first.pane)!==scope)throw Error('This citation belongs to a different sheet.');
      root=make(first);
    }
    const queue=[...starts.get(work)], seen=new Set();
    for(let i=0;i<queue.length;i++){
      const ref=queue[i];if(seen.has(ref))continue;seen.add(ref);
      const entry=items.get(ref);if(!entry)continue;
      const parent=make(entry);
      for(const next of (outgoing?uses.get(ref):entry.row[2])||[]){
        const target=items.get(next);if(!target)continue;
        const child=make(target);
        if(outgoing)link(parent,child,'source_trace');else link(child,parent,'source_trace');
        if(!seen.has(next))queue.push(next);
      }
    }
  }
  const layers={},usedPanes=new Map();
  for(const c of cards.values()){
    c.feeds_ids=[...(feeds.get(c.node_id)||[])];c.feeds_id=c.feeds_ids[0]||'';
    if(c!==root)(layers[c.layer]||=[]).push(c);
    const pane=panes.get(c.source_pane);
    if(pane&&!usedPanes.has(pane.id)){
      const {variants,items,sections,...metadata}=pane;
      usedPanes.set(pane.id,pane.id===scope?{...metadata,items,sections}:metadata);
    }
  }
  const routeEdges=[...edges.values()];
  const reference={...root,route_layers:layers,route_edges:routeEdges,
    source_passages:layers.SOURCE||[],route_mode:root.kind==='passage'?'outgoing':'incoming'};
  return {id:'map-corpus:'+model.corpus,title:model.title,field:'corpus',reference,reference_id:id,pane_id:scope,
    bundle:{panes:[...usedPanes.values()],map_stage_scopes:model.nodes.filter(n=>n.sheet).map(n=>n.sheet.scope)}};
}
