/* Build browser delivery files from the unchanged, reviewed public export. */
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,realpath} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {incoming} from '../library-core.mjs';
import {savedVariants, paneTitle, editorialSourceTitle} from '../saved-translations.mjs';
import {projectCorpusMap} from './public-corpus-map.mjs';
import {gzipSync} from 'node:zlib';
import {materializePublicLibrary} from './materialize-public-library.mjs';

const encode=value=>JSON.stringify(value)+'\n';
const digest=value=>createHash('sha256').update(value).digest('hex');
const rows=value=>Array.isArray(value)?value:[];
const sourceCoverURL=/^\.\/assets\/covers\/[a-zA-Z0-9_.-]+\.(?:png|jpe?g|webp)$/i;
const deliveryCoverURL=/^\.\/assets\/covers\/web\/cover-([a-f0-9]{24})\.webp$/;

export async function validateCoverVariants(root,manifest) {
  if(manifest?.version!==1||!manifest.covers||typeof manifest.covers!=='object'||Array.isArray(manifest.covers))throw Error('Invalid cover delivery manifest.');
  const covers=Object.create(null),coverRoot=await realpath(resolve(root,'assets/covers'));
  for(const [source,variant] of Object.entries(manifest.covers)){
    const match=deliveryCoverURL.exec(variant?.url||'');
    if(!sourceCoverURL.test(source)||!match)throw Error('Cover delivery paths must stay inside the public covers directory.');
    const sourcePath=await realpath(resolve(root,source)),targetPath=await realpath(resolve(root,variant.url));
    if(!sourcePath.startsWith(coverRoot+'/')||!targetPath.startsWith(coverRoot+'/'))throw Error('Cover delivery paths must stay inside the public covers directory.');
    const [original,delivered]=await Promise.all([readFile(sourcePath),readFile(targetPath)]);
    if(digest(original)!==variant.source_sha256||digest(delivered)!==variant.sha256||!variant.sha256.startsWith(match[1])||delivered.length!==variant.bytes)throw Error('A generated cover changed. Regenerate the web cover copies before publishing.');
    if(!Number.isInteger(variant.width)||!Number.isInteger(variant.height)||Math.min(variant.width,variant.height)<1||Math.max(variant.width,variant.height)>600)throw Error('A generated cover exceeds its delivery size.');
    covers[source]=variant.url;
  }
  return covers;
}

function deliveryCovers(value,variants) {
  if(Array.isArray(value))return value.map(row=>deliveryCovers(row,variants));
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value).map(([key,child])=>[key,key==='cover_url'&&variants[child]?variants[child]:deliveryCovers(child,variants)]));
}

function paneHeader(pane) {
  const {text,sections,paragraphs,translations,...header}=pane;
  return {...header,...(sections?{sections:[]}:{}),...(paragraphs?{paragraphs:[]}:{}),
    ...(translations?{translations:rows(translations).map(paneHeader)}:{})};
}

// Edges always come from the recorded edition. Fetch its saved wording separately by language.
function routeAssets(work, addFile) {
  const languages = new Map(), sources = new Map(work.sources.map(source => [source.chapter_id, source]));
  const panes = [...work.units, ...work.sources].map(unit => {
    const source = Array.isArray(unit.paragraphs);
    const entries = source ? unit.paragraphs : rows(unit.sections).flatMap(section => section.items);
    const addresses = new Set(entries.map(item => item.id));
    const routeRows = entries.map(item => {
      const refs = incoming(item).map(link => link.id);
      return refs.length ? [item.id,item.text,refs] : [item.id,item.text];
    });
    routeRows.push([unit.id,unit.title,entries.map(item => item.id)]);
    for (const variant of savedVariants(unit)) {
      if (!unit.sha256 || variant.source_sha256 !== unit.sha256 || variant.revision !== unit.revision) continue;
      const language = variant.language_code, state = {readingLanguage:language, paneVersions:{[unit.id]:variant.id}};
      const title = editorialSourceTitle(source ? unit : sources.get(unit.id),work,state,unit) || paneTitle(unit,work,state);
      const items = Object.create(null), sections = Object.create(null);
      for (const section of variant.sections || []) {
        sections[section.number] = section.name;
        for (const item of section.items) if (addresses.has(item.id)) items[item.id] = item.text;
      }
      for (const item of variant.paragraphs || []) {
        if (addresses.has(item.id) && item.kind !== 'display' &&
            (!item.source_paragraph_ids || (item.source_paragraph_ids.length === 1 && item.source_paragraph_ids[0] === item.id))) {
          items[item.id] = item.text;
        }
      }
      items[unit.id] = title;
      if (!languages.has(language)) languages.set(language,Object.create(null));
      languages.get(language)[variant.id] = {unit:unit.id,title,items,sections};
    }
    return {unit_id:unit.id,title:unit.reading_title || unit.title,version:unit.revision,layer:source?'SOURCE':unit.layer,rows:routeRows};
  });
  const identity = {work:work.id,seal:work.seal};
  const {url} = addFile('route',{...identity,title:work.title,panes});
  const translations = Object.fromEntries([...languages].map(([language,variants]) =>
    [language,addFile('route',{...identity,language,variants}).url]));
  return {url,seal:work.seal,translations};
}

export function createPublicAssetPlan(data,{coverVariants={}}={}) {
  if(!Array.isArray(data.works))throw Error('The public export has no works.');
  if(Object.keys(coverVariants).length)data=deliveryCovers(data,coverVariants);
  const files=new Map(),owners=Object.create(null),workIds=new Set(),slugs=new Set();
  const addFile=(kind,value)=>{
    const content=encode(value),sha256=digest(content),url=`./data/chunks/${kind}-${sha256.slice(0,24)}.json`;
    files.set(url,content);return {url,sha256,bytes:Buffer.byteLength(content)};
  };
  const register=(id,owner)=>{
    if(typeof id!=='string'||!id||Object.hasOwn(owners,id))throw Error(`Invalid or duplicate public identity: ${id}`);
    owners[id]=owner;
  };
  for(const work of data.works){
    if(!work.id||!work.slug||workIds.has(work.id)||slugs.has(work.slug))throw Error('Public books must have unique IDs and slugs.');
    workIds.add(work.id);slugs.add(work.slug);
    for(const source of rows(work.sources)){register(source.id,work.id);for(const row of rows(source.paragraphs))register(row.id,work.id);}
    for(const unit of rows(work.units)){register(unit.id,work.id);for(const section of rows(unit.sections))for(const item of rows(section.items))register(item.id,work.id);}
  }
  const lateral=data.lateral?.id?data.lateral:null;
  if(lateral){register(lateral.id,lateral.id);for(const section of rows(lateral.sections))for(const item of rows(section.items))register(item.id,lateral.id);}
  const dependencies=new Set();
  const verify=(item,owner)=>{
    const targets=[...rows(item.refs),...rows(item.deep_refs),...rows(item.passages).map(row=>row.id)];
    for(const id of targets){
      if(!Object.hasOwn(owners,id))throw Error(`Missing public reference: ${id}`);
      if(owner===lateral?.id){if(owners[id]!==owner)dependencies.add(owners[id]);}
      else if(owners[id]!==owner)throw Error(`A book reference crosses a book boundary: ${item.id} -> ${id}`);
    }
  };
  const assets={version:1,revision:digest(encode(data)),works:Object.create(null),route_books:Object.create(null)};
  for(const work of data.works){
    for(const source of rows(work.sources))for(const item of rows(source.paragraphs))verify(item,work.id);
    for(const unit of rows(work.units)){
      for(const parent of rows(unit.parents))if(owners[parent]!==work.id)throw Error(`Invalid parent: ${unit.id} -> ${parent}`);
      for(const section of rows(unit.sections))for(const item of rows(section.items))verify(item,work.id);
    }
    assets.works[work.id]=addFile('work',work);
    assets.route_books[work.id]=routeAssets(work,addFile);
  }
  if(lateral){
    for(const id of rows(lateral.parents)){if(!owners[id])throw Error(`Missing lateral parent: ${id}`);dependencies.add(owners[id]);}
    for(const section of rows(lateral.sections))for(const item of rows(section.items))verify(item,lateral.id);
    assets.lateral={...addFile('lateral',lateral),dependencies:[...dependencies]};
  }
  assets.reference_owners=addFile('references',owners);
  const catalog={...data,works:data.works.map(({editorial_titles,...work})=>({...work,sources:rows(work.sources).map(paneHeader),units:rows(work.units).map(paneHeader)})),
    ...(lateral?{lateral:paneHeader(lateral)}:{}),public_assets:assets};
  return {catalog,files};
}

// Keep index startup small. Published work files include reading layouts and
// alternate editions that the Studio text index does not need to decode.
function searchSections(unit) {
  return rows(unit.sections).map(section=>({name:section.name,items:rows(section.items).map(item=>[
    item.id,item.text,[...new Set([...rows(item.refs),...rows(item.deep_refs),...rows(item.passages).map(passage=>passage.id)])].slice(0,24),
  ])}));
}

async function buildSearchProjection(root,data,revision) {
  const directory=resolve(root,'search');
  await mkdir(directory,{recursive:true});
  const manifest={version:1,revision,works:Object.create(null)};
  async function write(kind,value) {
    const content=encode(value),sha256=digest(content);
    const name=`${kind}-${sha256.slice(0,24)}.json`;
    await writeFile(resolve(directory,name),content);
    return {name,sha256,bytes:Buffer.byteLength(content)};
  }
  for(const {id,slug,title,author,year,sources,units} of data.works){
    manifest.works[id]=await write('work',{id,slug,title,author,year,
      sources:rows(sources).map(chapter=>({id:chapter.id,title:chapter.title,
        paragraphs:rows(chapter.paragraphs).filter(passage=>passage.kind==='passage').map(passage=>[passage.id,passage.text])})),
      units:rows(units).map(unit=>({id:unit.id,title:unit.title,layer:unit.layer,sections:searchSections(unit)})),
    });
  }
  if(data.lateral?.id){
    const {id,title,layer}=data.lateral;
    manifest.lateral=await write('lateral',{id,title,layer,sections:searchSections(data.lateral)});
  }
  await writeFile(resolve(directory,'catalogue.json'),encode(manifest));
}

export async function buildPublicAssets(root=fileURLToPath(new URL('..',import.meta.url))) {
  await materializePublicLibrary(root);
  const data=JSON.parse(await readFile(resolve(root,'data/library.json'),'utf8'));
  const headings=JSON.parse(await readFile(new URL('./synthesis-headings.json',import.meta.url),'utf8'));
  for(const work of data.works){
    const edition=headings[work.id];
    if(!edition || edition.seal!==work.seal)continue;
    for(const unit of work.units){
      const saved=edition.sheets[unit.id];
      if(!saved || saved.sha256!==unit.sha256)continue;
      unit.identity={...unit.identity,range_label:saved.range};
      if(saved.title)unit.reading_title=saved.title;
      for(const variant of unit.translations||[]){
        const title=saved.translations[variant.sha256];
        if(title && variant.source_sha256===unit.sha256)variant.reading_title=title;
      }
    }
  }
  const timaeus=data.works.find(work=>work.id==='WORK_STORE_PERSEUS_GREEK_TLG0059_TLG031_PERSEUS_GRC2');
  if(timaeus){
    const titles=JSON.parse(await readFile(new URL('../data/timaeus_titles.json',import.meta.url),'utf8'));
    if(titles.work_id===timaeus.id){
      timaeus.editorial_titles=titles;
      timaeus.book_titles=Object.fromEntries(Object.entries(titles.languages).map(([code,row])=>[code,row.book_title]));
    }
  }
  // The completed beta corpus is delivered alongside the reviewed book export.
  let betaCorpus;
  try { betaCorpus = JSON.parse(await readFile(resolve(root,'data/beta-corpus.json'),'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (betaCorpus) {
    if (betaCorpus.field !== 'corpus' || betaCorpus.entity_id !== 'CB_PUBLISHED_BETA_LIBRARY')
      throw Error('Invalid beta corpus catalogue entry.');
    data.fields = [...(data.fields || []).filter(field => field.id !== betaCorpus.id), betaCorpus];
  }
  let coverManifest;
  try{coverManifest=JSON.parse(await readFile(resolve(root,'data/cover-variants.json'),'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const coverVariants=coverManifest?await validateCoverVariants(root,coverManifest):{};
  const {catalog,files}=createPublicAssetPlan(data,{coverVariants});
  const kant = catalog.works.find(work => work.slug === 'kant');
  if (kant) {
    const comparison = JSON.parse(await readFile(resolve(root,'data/kant-readings/index.json'),'utf8'));
    if (comparison.edition !== kant.version_work_id) throw Error('The comparison belongs to another Kant edition.');
    catalog.kant_compare = {url:'/library.html#view=compare&book=kant&readings=models',models:comparison.shelf_models};
  }
  for (const field of (data.fields || []).filter(f => f.field === 'corpus' && f.bundle_url)) {
    if (!/^\.\/data\/fields\/[a-f0-9]+-[a-f0-9]+\.json$/.test(field.bundle_url)) throw Error('Invalid published corpus URL.');
    const bytes = await readFile(resolve(root,field.bundle_url));
    if (digest(bytes) !== field.bundle_sha256) throw Error('Published corpus checksum changed.');
    const map = projectCorpusMap(field,JSON.parse(bytes).bundle,data.works);
    if (field === betaCorpus && map?.books.length !== data.works.length)
      throw Error('The beta corpus must bind every released WholeBook edition.');
    if (!map) continue;
    const content = encode(map), hash = digest(content), url = './data/chunks/map-' + hash.slice(0,24) + '.json';
    files.set(url,content);
    const byWork = catalog.public_assets.book_maps ||= Object.create(null);
    const descriptor={url,corpus:map.corpus};
    (catalog.public_assets.corpus_maps||={})[map.corpus]=descriptor;
    for (const work of map.books) if(field===betaCorpus||!byWork[work])byWork[work]=descriptor;
  }
  await mkdir(resolve(root,'data/chunks'),{recursive:true});
  for(const [url,contents] of files)await writeFile(resolve(root,url),contents);
  await buildSearchProjection(root,data,catalog.public_assets.revision);
  // Publish the catalogue last so it never refers to files still being written.
  const encoded=encode(catalog);
  await writeFile(resolve(root,'data/catalogue.json'),encoded);
  return {works:data.works.length,catalogBytes:Buffer.byteLength(encoded),catalogGzipBytes:gzipSync(encoded).length,
    originalGzipBytes:gzipSync(encode(data)).length,chunkCount:files.size,revision:catalog.public_assets.revision};
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const result=await buildPublicAssets(process.argv[2]?resolve(process.argv[2]):undefined);
  console.log(`Prepared ${result.works} books; catalogue ${(result.catalogBytes/1024).toFixed(1)} KB (${(result.catalogGzipBytes/1024).toFixed(1)} KB gzip, ${(100*(1-result.catalogGzipBytes/result.originalGzipBytes)).toFixed(1)}% less than the complete export); ${result.chunkCount} immutable files.`);
}
