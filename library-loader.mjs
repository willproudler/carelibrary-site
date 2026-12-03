/* The catalogue is small; complete books are fetched only when opened. */
import {readingLanguage, selectedVariant, bookTitle} from './saved-translations.mjs';
const emptyLateral=()=>({id:'',title:'',parents:[],sections:[]});
const message='This reading could not load. Please try again.';
const immutableURL=/^\.\/data\/chunks\/(?:work|lateral|references|map|route)-[a-f0-9]{24}\.json$/;

export async function fetchPublicJSON(url,{fetch:fetcher=globalThis.fetch.bind(globalThis),cache='default',timeout=45000,retries=1,baseURL=import.meta.url}={}) {
  for(let attempt=0;;attempt++){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeout);
    try{
      const response=await fetcher(new URL(url,baseURL),{cache:attempt?'reload':cache,signal:controller.signal});
      if(!response.ok){
        const error=Error(message);error.retryable=response.status===408||response.status===429||response.status>=500;throw error;
      }
      let data;
      try{data=await response.json();}catch{const error=Error('This published reading is incomplete. Please try again.');error.retryable=false;throw error;}
      if(!data||typeof data!=='object'||Array.isArray(data)){const error=Error('This published reading is incomplete. Please try again.');error.retryable=false;throw error;}
      return data;
    }catch(error){
      if(attempt>=retries||error.retryable===false)throw Error(error.name==='AbortError'?'This reading took too long to load. Please try again.':error.message||message);
    }finally{clearTimeout(timer);}
    await new Promise(resolve=>setTimeout(resolve,400));
  }
}

// Cover files belong to the published app's root, even when the document is
// a clean /books/.../ or /numogram/.../ URL. Keep exported source/path records
// untouched; project only known public cover values into browser copies.
export function projectPublicCovers(value,baseURL=import.meta.url) {
  if(Array.isArray(value)){
    const projected=value.map(row=>projectPublicCovers(row,baseURL));
    return projected.some((row,index)=>row!==value[index])?projected:value;
  }
  if(!value||typeof value!=='object')return value;
  let projected=value;
  for(const [key,row] of Object.entries(value)){
    const next=key==='cover_url'&&typeof row==='string'&&/^(?:\.\/|\/)?assets\/covers\/[a-z0-9/_%. -]+$/i.test(row)
      ?new URL(row,baseURL).href:projectPublicCovers(row,baseURL);
    if(next!==row){if(projected===value)projected={...value};projected[key]=next;}
  }
  return projected;
}

export function createLibraryLoader(catalog,{fetch:fetcher=globalThis.fetch.bind(globalThis),baseURL=import.meta.url}={}) {
  if(!Array.isArray(catalog?.works)||catalog.public_assets?.version!==1)throw Error('The library catalogue could not load. Please refresh to try again.');
  const projected=projectPublicCovers(catalog,baseURL);
  const data={...projected,works:[...projected.works]},assets=data.public_assets,pending=new Map(),loaded=new Set();
  data.lateral ||= emptyLateral();
  const byId=new Map(data.works.map(work=>[work.id,work]));
  const bySlug=new Map(data.works.map(work=>[work.slug,work.id]));
  const aliases=new Map(data.works.filter(work=>work.version_work_id).map(work=>[work.version_work_id,work.id]));
  const ownerHeaders=new Map(data.works.flatMap(work=>[...work.sources,...work.units].map(unit=>[unit.id,work.id])));
  if(data.lateral.id)ownerHeaders.set(data.lateral.id,data.lateral.id);
  const comparisonWorks = new Map();
  let referenceOwners;
  function comparisonIndex() {
    return once('kant-readings', () => fetchPublicJSON('./data/kant-readings/index.json', {fetch:fetcher, baseURL, cache:'no-cache'}));
  }
  function comparisonWork(row) {
    return once(row.file, async () => {
      if (!/^kant-model-[a-z0-9]+-[0-9a-f]{24}\.json$/.test(row.file)) throw Error(message);
      const work = await fetchPublicJSON('./data/kant-readings/' + row.file, {fetch:fetcher, baseURL, cache:'force-cache'});
      if (work.id !== row.id || work.slug !== row.slug) throw Error(message);
      comparisonWorks.set(work.id, work);
      loaded.add(work.id);
      return work;
    });
  }
  async function ensureModelBook(slug) {
    const index = await comparisonIndex();
    const row = index.readings.find(row => row.slug === slug);
    if (!row) throw Error(message);
    return comparisonWork(row);
  }
  async function modelReadings(work) {
    const index = await comparisonIndex();
    if (work.version_work_id !== index.edition) throw Error('This comparison belongs to another edition.');
    return {...index, async sheet(id) {
      const name = index.sheets[id];
      if (!/^sheet-[0-9a-f]{24}\.json$/.test(name || '')) throw Error(message);
      const units = await once(name, () => fetchPublicJSON('./data/kant-readings/' + name, {fetch:fetcher, baseURL, cache:'force-cache'}));
      return index.readings.filter(row => row.file && row.positions[id]).map(row => {
        const unit = units[row.id];
        if (unit?.id !== row.positions[id][0]) throw Error(message);
        return {id:row.id, slug:row.slug, title:work.title, author:work.author, language_code:work.language_code,
          sources:[], units:[unit]};
      });
    }};
  }
  const resolveId=value=>byId.has(value)?value:bySlug.get(value)||aliases.get(value);
  function once(key,load){
    if(!pending.has(key)){
      const request=Promise.resolve().then(load);
      pending.set(key,request);request.catch(()=>{if(pending.get(key)===request)pending.delete(key);});
    }
    return pending.get(key);
  }
  function chunk(descriptor){
    if(!immutableURL.test(descriptor?.url||''))throw Error('This reading has no published file.');
    return fetchPublicJSON(new URL(descriptor.url,baseURL),{fetch:fetcher,cache:'force-cache'});
  }
  // A corpus can need a graph and several translations per book. Share four
  // download slots across every route opened in this reader.
  const routeWaiters=[];
  let freeRouteSlots=4;
  function routeChunk(url){
    return once(url,async()=>{
      if(freeRouteSlots>0)freeRouteSlots--;
      else await new Promise(resolve=>routeWaiters.push(resolve));
      try{return await chunk({url});}
      finally{
        const next=routeWaiters.shift();
        if(next)next();
        else freeRouteSlots++;
      }
    });
  }
  function ensureWork(value){
    if (comparisonWorks.has(value)) return Promise.resolve(comparisonWorks.get(value));
    const id=resolveId(value);
    if(!id)return Promise.reject(Error('This book is not in the public collection.'));
    return once('work:'+id,async()=>{
      const work=projectPublicCovers(await chunk(assets.works[id]),baseURL),header=byId.get(id);
      if(work.id!==id||work.slug!==header.slug||!Array.isArray(work.sources)||!Array.isArray(work.units))throw Error('This published book does not match its shelf entry.');
      const position=data.works.findIndex(row=>row.id===id);data.works[position]=work;byId.set(id,work);loaded.add(id);return work;
    });
  }
  const maps = new Map();
  async function corpusMap(corpus) {
    const descriptor=assets.corpus_maps?.[corpus];
    if(!descriptor)return;
    const model=await once(descriptor.url,()=>chunk(descriptor));
    if(model.corpus!==corpus)throw Error('The published corpus map has changed.');
    return model;
  }
  async function routeBook(id,state = {}) {
    const descriptor=assets.route_books?.[id], work=byId.get(id);
    if(!descriptor || !work)throw Error('This edition has no published source routes.');
    const language=readingLanguage(work,state), preference={...state,readingLanguage:language};
    const choices=new Map(), languages=new Set();
    for(const pane of [...work.units,...work.sources]){
      const choice=selectedVariant(pane,work,preference);
      if(choice && descriptor.translations?.[choice.language_code]){
        choices.set(pane.id,choice);
        languages.add(choice.language_code);
      }
    }
    const [book,...saved]=await Promise.all([descriptor.url,...[...languages].map(code=>descriptor.translations[code])]
      .map(routeChunk));
    if(book.work!==id || book.seal!==descriptor.seal)throw Error('The route belongs to another book edition.');
    const byLanguage=new Map();
    for(const [i,code] of [...languages].entries()){
      const file=saved[i];
      if(file.work!==id || file.seal!==book.seal || file.language!==code)throw Error('The route translation belongs to another edition or language.');
      byLanguage.set(code,file.variants);
    }
    const readings=new Map();
    for(const [unit,choice] of choices){
      const reading=byLanguage.get(choice.language_code)?.[choice.id];
      if(reading?.unit===unit)readings.set(unit,{...reading,variant:choice.id,language:choice.language_code});
    }
    return {...book,title:bookTitle(work,preference),readings};
  }
  async function ensureBookMap(id,corpus) {
    const descriptor = corpus ? assets.corpus_maps?.[corpus] : assets.book_maps?.[id];
    if (!descriptor) return;
    const model = await once(descriptor.url, () => chunk(descriptor));
    if (model.corpus !== descriptor.corpus || !model.books.includes(id)) throw Error('The map belongs to another edition.');
    maps.set(id, model);
  }
  async function ensureWorks(ids){return Promise.all([...new Set(ids)].map(ensureWork));}
  function ensureLateral(){
    if(!data.lateral.id)return Promise.resolve(data);
    return once('lateral',async()=>{
      const descriptor=assets.lateral;
      if(!descriptor||!Array.isArray(descriptor.dependencies))throw Error('This saved comparison has no published file.');
      const [lateral]=await Promise.all([chunk(descriptor),ensureWorks(descriptor.dependencies)]);
      if(lateral.id!==data.lateral.id||!Array.isArray(lateral.sections))throw Error('This published comparison does not match its shelf entry.');
      data.lateral=projectPublicCovers(lateral,baseURL);return data;
    });
  }
  async function ensureAll(){await Promise.all([ensureWorks(data.works.map(work=>work.id)),ensureLateral()]);return data;}
  async function ownerFor(id){
    if(ownerHeaders.has(id))return ownerHeaders.get(id);
    referenceOwners ||= await once('references',()=>chunk(assets.reference_owners));
    if (Object.hasOwn(referenceOwners,id)) return referenceOwners[id];
    const code = /^(?:CH|CL|MC|WB|RAW)_([A-Z0-9]+)(?:_|:|$)/.exec(id)?.[1];
    if (code && bySlug.has('kant')) {
      const models = await comparisonIndex();
      const row = models.readings.find(entry => entry.slug === 'kant-model-' + code.toLowerCase());
      if (row) return (await comparisonWork(row)).id;
    }
    return null;
  }
  async function ensureReference(id){const owner=await ownerFor(id);if(!owner)throw Error('This saved reference is no longer in the public collection.');return owner===data.lateral.id?ensureLateral():ensureWork(owner);}
  return {data,comparisonWorks,modelReadings,ensureModelBook,corpusMap,routeBook,ensureBookMap,bookMap:id=>maps.get(id),ensureWork,ensureWorks,ensureLateral,ensureAll,ownerFor,ensureReference,isWorkLoaded:value=>loaded.has(resolveId(value))};
}

let sharedLibrary;
export function loadLibrary(options={}) {
  const load=async()=>{
    const baseURL=options.baseURL||import.meta.url;
    const catalog=await fetchPublicJSON(new URL('./data/catalogue.json',baseURL),{fetch:options.fetch,cache:'no-cache'});
    return createLibraryLoader(catalog,{...options,baseURL});
  };
  if(options.fetch||options.baseURL)return load();
  if(!sharedLibrary){sharedLibrary=load();sharedLibrary.catch(()=>{sharedLibrary=null;});}
  return sharedLibrary;
}
