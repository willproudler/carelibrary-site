const el=id=>document.getElementById(id);
const make=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const fmt=n=>Number(n).toLocaleString();
const api='/api/numo/reference/';
let generation=0, nextNumber=0;
async function read(path){const response=await fetch(api+path);if(!response.ok)throw Error(response.status===401?'Sign in to CARE to open this index.':'The saved AQ index could not be loaded.');return response.json();}
function link(total,offset=0,kind=el('kind').value){return '?'+new URLSearchParams({total,kind,offset});}
async function directory(start){
 const page=await read('numbers?start='+start);
 el('coverage').textContent=fmt(page.objects)+' saved records across '+fmt(page.count)+' AQ numbers';
 page.numbers.forEach(([n,count])=>{const a=make('a',fmt(n));a.href=link(n);a.title=fmt(count)+' records';el('numbers').append(a);});
 nextNumber=page.next;el('next-numbers').hidden=nextNumber==null;
}
async function show(){
 const gen=++generation,p=new URLSearchParams(location.search),total=p.get('total')||'333',kind=p.get('kind')||'all',offset=Number(p.get('offset')||0);
 el('number').value=total;el('kind').value=kind;el('heading').textContent='AQ '+fmt(total);el('status').textContent='Loading…';
 el('previous').hidden=el('next').hidden=true;el('matches').replaceChildren();
 const data=await read('matches?'+new URLSearchParams({total,match_kind:kind,offset}));if(gen!==generation)return;
 el('status').textContent=data.total_count?fmt(offset+1)+'–'+fmt(offset+data.records.length)+' of '+fmt(data.total_count)+' matches':'No matches at this number.';
 for(const r of data.records){const li=make('li',''),d=make('details',''),s=make('summary',r.text+(r.text_truncated?'…':''));s.append(make('small',[r.work_title,r.author,r.source_label].filter(Boolean).join(' · ')));d.append(s);li.append(d);el('matches').append(li);
 d.addEventListener('toggle',async()=>{if(!d.open||d.dataset.loaded)return;d.dataset.loaded='1';try{const {record}=await read('matches?'+new URLSearchParams({total,id:r.id}));const body=make('article','');body.append(make('p',record.text));const dl=make('dl','');
 for(const [key,value] of Object.entries({Record:record.id,Source:record.source_id,Zone:record.zone,Occurrences:record.occurrence_count,...record.provenance})){if(value==null||value==='')continue;dl.append(make('dt',key.replaceAll('_',' ')),make('dd',String(value)));}body.append(dl);d.append(body);}catch(e){d.append(make('p',e.message));delete d.dataset.loaded;}});}
 el('previous').hidden=offset===0;el('next').hidden=!data.has_more;el('previous').onclick=()=>navigate(link(total,Math.max(0,offset-data.limit)));el('next').onclick=()=>navigate(link(total,offset+data.limit));
}
function navigate(url){history.pushState(null,'',url);show().catch(fail);scrollTo(0,0);}
function fail(e){el('status').textContent=e.message;}
document.querySelector('form').onsubmit=e=>{e.preventDefault();navigate(link(el('number').value));};
el('kind').onchange=()=>navigate(link(el('number').value));onpopstate=()=>show().catch(fail);
el('next-numbers').onclick=async()=>{el('next-numbers').disabled=true;try{await directory(nextNumber);}catch(e){fail(e);}finally{el('next-numbers').disabled=false;}};
const initial=new URLSearchParams(location.search);
async function savedLibrary(){
 const content=el('library');content.hidden=false;el('aq').hidden=true;
 const title=document.querySelector('h1');
 function entry(name,params){const a=make('a',name);a.href='?'+new URLSearchParams(params);return a;}
 if(initial.has('reading')){
   const record=await read('reading?'+new URLSearchParams({id:initial.get('reading')}));
   title.textContent=record.title;el('coverage').textContent=record.run_ref+' · '+record.contract_status;
   const article=make('article','');article.className='reading';
   for(const line of record.markdown.split(/\n\s*\n/)){const heading=line.match(/^#{1,6} (.+)$/);article.append(make(heading?'h3':'p',heading?heading[1]:line));}
   content.append(article);return;
 }
 const library=await read('library');
 if(initial.get('view')==='readings'){
   const work=initial.get('work');
   const runs=work?library.runs.filter(run=>run.work_id===work):library.runs;
   title.textContent=work&&runs.length?runs[0].title:'Saved NUMO readings';el('coverage').textContent=fmt(runs.length)+' saved versions';
   const list=make('ol','');content.append(list);
   for(const run of runs){const li=make('li','');li.append(entry(run.host_title||run.title,{reading:run.id}),make('small',[run.title,run.author,run.version,run.is_latest?'Current':'Earlier version'].filter(Boolean).join(' · ')));list.append(li);}
   return;
 }
 const appearances=await read('appearances'),selected=initial.get('demon');
 title.textContent='Demon appearances';el('coverage').textContent=library.demons.length+' Matrix chambers';
 for(const demon of library.demons){if(selected&&demon.id!==selected)continue;
   const header=make('details',''),bs=appearances[demon.id]||[];header.append(make('summary',demon.name+' · '+bs.length+(bs.length===1?' book':' books')));header.open=!!selected;content.append(header);
   if(!bs.length)header.append(make('p','No recorded book appearances.'));
   for(const b of bs){const book=make('details','');book.append(make('summary',b.title+(b.author?' · '+b.author:'')+' ('+b.readings.length+')'));header.append(book);
     for(const item of b.readings){const a=make('article','');a.append(entry(item.host_title||item.host_id,{reading:item.run_id}),make('small',[item.role,item.is_latest?'Current':'Earlier version',item.run_id].filter(Boolean).join(' · ')),make('p',item.proposition||''),make('small',(item.source_trace||[]).join(' · ')));book.append(a);}
   }
 }
}
if(initial.has('view')||initial.has('demon')||initial.has('reading'))savedLibrary().catch(e=>el('coverage').textContent=e.message);
else {directory(0).catch(fail);show().catch(fail);}
