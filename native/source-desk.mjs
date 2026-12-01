const SHARED_SOURCE_BINDER=(()=>{
const writingBinderLimit = 50;
const writingBinderDrag = "application/x-care-binder-item";
const binderIcons = {
  draft: "M10 4v12M4 10h12",
  folder: "M2.5 5h5l2 2H17v9H2.5zM11 10v4m-2-2h4",
  book: "M10 5C8 3.5 5.5 3 2.5 4v11.5c3-1 5.5-.5 7.5 1 2-1.5 4.5-2 7.5-1V4C14.5 3 12 3.5 10 5Zm0 0v11.5",
  part: "M4 3.5h12v13H4zM4 7h12M7 10h6M7 13h4",
  files: "M6 4h10v11H6zM4 7H3v10h10v-1M9 8h4m-4 3h4",
  trash: "M4 6h12m-9 0V4h6v2M6 6l1 11h6l1-11M9 9v5m2-5v5",
  archive: "M3 4h14v4H3zM5 8v8h10V8m-7 3h4",
};

function binderIcon(name) {
  const icon = element("span", undefined, `binder-icon binder-icon-${name}`);
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = `<svg viewBox="0 0 20 20"><path d="${binderIcons[name]}"/></svg>`;
  return icon;
}

function binderIconButton(name, label, handler) {
  const button = makeButton("", handler);
  button.append(binderIcon(name));
  button.title = label;
  button.setAttribute("aria-label", label);
  return button;
}

function binderDraftRow(runtime, draft, {sharedTitles = new Set(), selected = new Set()} = {}) {
  const binder = runtime.binder;
  const label = draft.title_preview ?? draft.title;
  const accessibleTitle = label || "Empty draft";
  const row = element("div", undefined, "binder-draft");
  if (draft.first_draft) row.dataset.binderFirstDraftsDrop = "";
  else row.dataset.binderDropFolder = binder.contents.foldersById.has(draft.folder_id) ? draft.folder_id : "";
  row.dataset.binderDragDraft = draft.id;
  row.draggable = !binder.locked;
  if (draft.shared) row.setAttribute("data-binder-shared", "");
  if (draft.first_draft) row.setAttribute("data-binder-first-draft", "");
  if (!draft.shared && !draft.first_draft) {
    const checkbox = element("input");
    checkbox.type = "checkbox"; checkbox.dataset.binderInclude = draft.id;
    checkbox.checked = selected.has(draft.id);
    row.toggleAttribute("data-binder-selected", checkbox.checked);
    checkbox.disabled = binder.locked || (!checkbox.checked && binder.order.length >= writingBinderLimit);
    checkbox.setAttribute("aria-label", "Select " + accessibleTitle); row.append(checkbox);
  }
  const open = makeButton(label, event => {
    if (!draft.shared && !draft.first_draft) {
      if (event?.shiftKey) return selectWritingBinderRange(runtime, draft.id);
      if (event?.metaKey || event?.ctrlKey) return setWritingBinderDraft(runtime, draft.id, !binder.order.includes(draft.id));
      binder.selectionAnchor = draft.id;
    }
    closeBinderReading(runtime, false);
    if (draft.id === runtime.docId) restoreSelection(runtime);
    else send(runtime, "open", {target_id: draft.id});
  });
  open.className = "binder-draft-open"; open.dataset.binderDraft = draft.id;
  if (draft.title_preview) open.dataset.binderTitlePreview = "";
  if (!label) open.setAttribute("aria-label", "Open empty draft");
  const badge = draft.shared ? "Shared" : (sharedTitles.has(draft.title) ? "Local" : "");
  const badgeText = draft.offline ? "Shared · offline" : draft.return_pending ? "Return pending" : badge;
  open.title = badgeText ? `${accessibleTitle} · ${badgeText}` : accessibleTitle;
  if (badge) {
    open.classList.add("binder-draft-labeled");
    open.replaceChildren(element("span", label, "binder-draft-name"),
      element("span", badgeText, `binder-draft-badge binder-draft-badge-${badge.toLowerCase()}`));
  }
  open.disabled = binder.locked;
  const actions = binderItemMenuButton(runtime, "document", draft.id, draft.title);
  row.addEventListener("contextmenu", event => {
    if (binder.locked) return;
    event.preventDefault();
    actions.click();
  });
  row.append(open, actions);
  return row;
}

function closeBinderItemMenu(binder, focus = false) {
  if (binder.menu.hidden) return;
  const trigger = binder.menuTrigger;
  binder.menuTrigger = null;
  binder.menu.hidden = true;
  if (trigger.tagName !== "SUMMARY") trigger.setAttribute("aria-expanded", "false");
  if (focus) trigger.focus({preventScroll: true});
}

function positionBinderItemMenu({menu, panel}, anchor) {
  const bounds = panel.getBoundingClientRect();
  const below = anchor.bottom - bounds.top + 4;
  const above = anchor.top - bounds.top - menu.offsetHeight - 4;
  menu.style.top = Math.max(0, below + menu.offsetHeight <= bounds.height ? below : above) + "px";
}

function showBinderItemMenu(binder, trigger, label, buttons) {
  const {menu} = binder;
  closeBinderItemMenu(binder);
  binder.menuTrigger = trigger;
  if (trigger.tagName !== "SUMMARY") trigger.setAttribute("aria-expanded", "true");
  menu.setAttribute("aria-label", label);
  menu.replaceChildren(...buttons);
  menu.hidden = false;
  positionBinderItemMenu(binder, trigger.getBoundingClientRect());
  buttons[0].focus({preventScroll: true});
}


function element(tag,text,className){return el(tag,className||'',text||'')}
function makeButton(text,handler){return button(text,handler)}
function closeBinderReading(){}
function restoreSelection(runtime){openSection(runtime.source,runtime.docId)}
function send(runtime,action,value){if(action==='open')openSection(runtime.source,value.target_id)}
function setWritingBinderDraft(runtime,id){selectBinderChapter(runtime.source,id,{toggle:true})}
function selectWritingBinderRange(runtime,id){selectBinderChapter(runtime.source,id,{range:true})}
function binderItemMenuButton(runtime,kind,id,name){const r=runtime.source;const trigger=makeButton('…',()=>{const existing=r.root.querySelector('.binder-item-menu');if(existing)existing.remove();const section=r.sections.find(value=>value.id===id);if(!section)return;const menu=el('div','binder-item-menu');menu.setAttribute('role','group');menu.setAttribute('aria-label',`Manage ${name}`);for(const [label,action] of activeSection(section)?[['Edit source text','edit_source'],['Section size…','split_options'],[section.include?'Exclude section':'Restore section',section.include?'exclude_section':'restore_section'],['Open mini page','open_mini_page']]:[['Restore section','restore_section'],['Open mini page','open_mini_page']]){const control=makeButton(label,()=>{menu.remove();trigger.setAttribute('aria-expanded','false');if(action==='open_mini_page')openMiniPage(r,section,0);else emit(r,{action,...base(section)})});control.disabled=r.data.disabled&&action!=='open_mini_page';menu.append(control)}const panel=r.root.querySelector('.desk-index');panel.append(menu);const binder={menu,panel};positionBinderItemMenu(binder,trigger.getBoundingClientRect());trigger.setAttribute('aria-expanded','true')});trigger.className='binder-item-actions';trigger.title=`Manage ${name}`;trigger.setAttribute('aria-label',`Manage ${name}`);trigger.setAttribute('aria-expanded','false');return trigger}
function prepareBinder(r) {
 const order=r.sections.filter(section=>section.include).map(section=>section.id);
 return {source:r,docId:r.selected,selected:new Set(order),
         binder:{locked:Boolean(r.data.disabled),order,contents:{foldersById:new Map()},
                 get selectionAnchor(){return r.binderSelectionAnchor||r.selected},
                 set selectionAnchor(id){
                    r.binderSelectionAnchor=id;
                    if(r.stitch?.size||r.pageGroupSelected){clearSourceGroupSelection(r);refreshSourceGroupSelection(r)}
                 }}};
}
return {icon:binderIcon,prepare:prepareBinder,row(r,section,runtime=prepareBinder(r)){
const row=binderDraftRow(runtime,{id:section.id,title:section.title},{selected:runtime.selected,currentDraft:r.selected});row.toggleAttribute('data-binder-selected',false);row.toggleAttribute('data-source-current',section.id===r.selected);row.toggleAttribute('data-source-stitch-selected',Boolean(r.stitch?.has(section.id)));if(r.data.view==='run'||['ready','running'].includes(r.data.run_context?.stage))row.querySelector('.binder-item-actions')?.remove();if(!section.include)row.classList.add('excluded');const navigation=row.querySelector('.binder-draft-open');if(navigation)navigation.disabled=false;const checkbox=row.querySelector('input');if(checkbox){checkbox.disabled=Boolean(r.data.disabled);checkbox.checked=section.include;checkbox.setAttribute('aria-label',`${section.include?'Exclude':'Include'} ${section.title}`);checkbox.addEventListener('change',()=>setSectionKeep(r,section,checkbox.checked));if(r.data.view==='run'||['ready','running'].includes(r.data.run_context?.stage)){const mark=el('span','source-inclusion-marker',section.include?'✓':'–');mark.setAttribute('role','img');mark.setAttribute('aria-label',section.include?'Included in this run':'Excluded from this run');checkbox.replaceWith(mark)}}return row}};

})();
/* Exact source offsets; the caller measures this text in the real A4 folio. */
const CareA4Pagination=(()=>{
  const word=/[\p{L}\p{N}\p{M}_’'\-]/u;
  const lower=(values,value)=>{let lo=0,hi=values.length;while(lo<hi){const mid=(lo+hi)>>>1;if(values[mid]<value)lo=mid+1;else hi=mid}return lo};
  const upper=(values,value)=>{let lo=0,hi=values.length;while(lo<hi){const mid=(lo+hi)>>>1;if(values[mid]<=value)lo=mid+1;else hi=mid}return lo};
  const cancelled=options=>{if(options.cancelled?.()){const error=new Error('A4 pagination was superseded');error.name='AbortError';throw error}};
  const sourceLength=body=>{let count=0;for(const character of body)count++;return count};
  function sourceIndex(body){
    const units=new Uint32Array(body.length+1);let count=0;
    for(let offset=0;offset<body.length;){units[count++]=offset;offset+=body.codePointAt(offset)>0xffff?2:1}units[count]=body.length;
    const unitToPoint=value=>lower(units.subarray(0,count+1),value);
    const comments=[],markers=[];const pattern=/<!--[\s\S]*?(?:-->|$)/g;let match;
    while((match=pattern.exec(body))){const start=unitToPoint(match.index),end=unitToPoint(match.index+match[0].length);comments.push({start,end});const marker=match[0].match(/^<!--\s*CARE_PDF_PAGE:\s*(\d+)\s*-->$/);if(marker&&Number.isSafeInteger(Number(marker[1]))&&Number(marker[1])>0)markers.push({start,number:Number(marker[1])})}
    const commentStarts=comments.map(value=>value.start),markerStarts=markers.map(value=>value.start);
    const insideComment=point=>{const index=upper(commentStarts,point)-1;return index>=0&&comments[index].start<point&&point<comments[index].end?comments[index]:null};
    const slice=(start,end)=>body.slice(units[start],units[end]);
    const boundarySafe=point=>point===0||point===count?true:!insideComment(point)&&!(word.test(slice(point-1,point))&&word.test(slice(point,point+1)));
    const boundaries=[0];let commentIndex=0;
    for(let point=0;point<count;point++){
      const comment=comments[commentIndex];
      if(comment&&point===comment.start){if(boundaries.at(-1)!==point)boundaries.push(point);if(boundaries.at(-1)!==comment.end)boundaries.push(comment.end);point=comment.end-1;commentIndex++;continue}
      if(/\s/u.test(slice(point,point+1)))boundaries.push(point+1);
    }
    if(boundaries.at(-1)!==count)boundaries.push(count);
    const pageLabel=numbers=>{if(!numbers.length)return '';const groups=[];let first=numbers[0],last=first;for(const number of numbers.slice(1)){if(number===last+1){last=number;continue}groups.push(first===last?String(first):`${first}–${last}`);first=last=number}groups.push(first===last?String(first):`${first}–${last}`);return `Source PDF ${groups.join(', ')}`};
    const sourceLabelAt=(start,end)=>{
      const numbers=[],owner=upper(markerStarts,start)-1;if(owner>=0)numbers.push(markers[owner].number);
      for(let index=lower(markerStarts,start),stop=lower(markerStarts,end);index<stop;index++)numbers.push(markers[index].number);
      const unique=[...new Set(numbers)],unknownPrefix=markers.length&&start<markers[0].start&&slice(start,Math.min(end,markers[0].start)).trim();
      return {source_pages:unique,source_page_start:unique.length?Math.min(...unique):null,source_page_end:unique.length?Math.max(...unique):null,source_page_label:pageLabel(unique),source_page_mapping:unique.length?(unknownPrefix?'partial':'preserved-markers'):'unknown'};
    };
    let graphemes=null;
    const fallbackBoundaries=(start,end)=>{
      if(graphemes===null){
        graphemes=[];
        if(globalThis.Intl?.Segmenter&&/[\p{M}\u200d\ufe0e\ufe0f\p{Emoji_Modifier}\p{Regional_Indicator}]/u.test(body)){
          const segmenter=new Intl.Segmenter(undefined,{granularity:'grapheme'});
          for(const segment of segmenter.segment(body))graphemes.push(unitToPoint(segment.index));
          graphemes.push(count);
        }
      }
      const values=[];
      for(let point=start+1;point<=end;point++){
        const comment=insideComment(point);if(comment){point=comment.end-1;continue}
        if(graphemes.length&&graphemes[lower(graphemes,point)]!==point)continue;
        const next=point<count?slice(point,point+1):'',previous=slice(point-1,point);
        if(!graphemes.length&&(/[\p{M}\u200d\ufe0e\ufe0f\p{Emoji_Modifier}]/u.test(next)||previous==='\u200d'))continue;
        values.push(point);
      }
      return values;
    };
    return {length:count,slice,units,comments,commentStarts,boundaries,boundarySafe,insideComment,sourceLabelAt,fallbackBoundaries};
  }
  function page(index,start,end,{overflow=false}={}){
    const first=index.boundarySafe(start),last=index.boundarySafe(end);
    return {start,end,text:index.slice(start,end),...index.sourceLabelAt(start,end),start_boundary_safe:first,end_boundary_safe:last,boundary_safe:first&&last,overflow,measured:true,pagination_kind:'measured-a4'};
  }
  function* generate(body,fits,options={}){
    if(typeof body!=='string'||typeof fits!=='function')throw new TypeError('Measured source pagination needs exact text and a fit callback');
    const index=sourceIndex(body),maxProbe=Math.max(200,Math.floor(options.maxProbeCharacters||12000)),end=options.end??index.length;
    let start=options.start??0,pageIndex=0,previousBoundaryCount=0;
    if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end>index.length||start>end)throw new RangeError('Invalid source page span');
    if(!index.length){yield page(index,0,0);return}
    while(start<end){
      cancelled(options);
      const measurements=new Map();
      const measure=end=>{
        cancelled(options);if(measurements.has(end))return measurements.get(end);
        const result=Boolean(fits(index.slice(start,end),start,end,{pageIndex,firstPage:pageIndex===0}));measurements.set(end,result);return result;
      };
      let limit=Math.min(end,start+maxProbe);const enclosing=index.insideComment(limit);if(enclosing)limit=enclosing.start>start?enclosing.start:enclosing.end;
      const first=upper(index.boundaries,start),last=upper(index.boundaries,limit)-1;
      let low=first,high=last,best=-1,bestBoundary=-1;
      // Neighbouring manuscript pages usually carry a similar amount of
      // prose. Confirm the preceding page's capacity first, then bracket a
      // density change instead of laying out a 12,000-character candidate on
      // every page. The adjacent failing boundary still proves maximal fit.
      if(previousBoundaryCount&&first<=last){
        const guess=Math.min(last,first+previousBoundaryCount-1);
        if(measure(index.boundaries[guess])){
          bestBoundary=guess;best=index.boundaries[guess];low=guess+1;
          for(let step=1;low<=last;step*=2){
            const candidate=Math.min(last,guess+step);
            if(measure(index.boundaries[candidate])){bestBoundary=candidate;best=index.boundaries[candidate];low=candidate+1;if(candidate===last)break}
            else{high=candidate-1;break}
          }
        }else{
          high=guess-1;
          for(let step=1;high>=first;step*=2){
            const candidate=Math.max(first,guess-step);
            if(measure(index.boundaries[candidate])){bestBoundary=candidate;best=index.boundaries[candidate];low=candidate+1;break}
            high=candidate-1;if(candidate===first)break;
          }
        }
      }
      while(low<=high){const mid=(low+high)>>>1;if(measure(index.boundaries[mid])){bestBoundary=mid;best=index.boundaries[mid];low=mid+1}else high=mid-1}
      let overflow=false;
      if(best<=start){
        // A very long source word can occupy more than one sheet. Display it
        // intact across exact codepoint slices, and disable semantic cuts at
        // the unsafe page edges rather than clipping or losing its remainder.
        const emergency=index.fallbackBoundaries(start,limit);low=0;high=emergency.length-1;
        while(low<=high){const mid=(low+high)>>>1;if(measure(emergency[mid])){best=emergency[mid];low=mid+1}else high=mid-1}
        if(best<=start){const error=new Error('The A4 measuring area cannot fit one complete source grapheme or marker');error.name='A4MeasurementError';error.sourceOffset=start;throw error}
      }
      if(best<=start||best>index.length)throw new Error('A4 pagination could not advance through the exact source');
      const divided=options.keepTogether?.find(([entryStart,,entryEnd])=>entryStart>start&&entryStart<best&&best<entryEnd);
      if(divided&&index.boundarySafe(divided[0])&&index.slice(start,divided[0]).trim()){
        best=divided[0];bestBoundary=lower(index.boundaries,best);
      }
      previousBoundaryCount=bestBoundary>=first?bestBoundary-first+1:0;
      cancelled(options);yield page(index,start,best,{overflow});start=best;pageIndex++;
    }
  }
  function paginate(body,fits,options={}){const pages=[],total=sourceLength(body);for(const value of generate(body,fits,options)){pages.push(value);options.onPage?.(value,{pages:pages.length,processed:value.end,total});options.onProgress?.({pages:pages.length,processed:value.end,total,done:false})}options.onProgress?.({pages:pages.length,processed:total,total,done:true});return pages}
  async function paginateAsync(body,fits,options={}){
    const pages=[],total=sourceLength(body),every=Math.max(1,Math.floor(options.yieldEvery||6));
    const yieldControl=options.yieldControl||(()=>new Promise(resolve=>setTimeout(resolve,0)));
    for(const value of generate(body,fits,options)){
      pages.push(value);options.onPage?.(value,{pages:pages.length,processed:value.end,total});if(pages.length%every===0){options.onProgress?.({pages:pages.length,processed:value.end,total,done:false});cancelled(options);await yieldControl();cancelled(options)}
    }
    options.onProgress?.({pages:pages.length,processed:total,total,done:true});return pages;
  }
  function fromOffsets(body,ends,span={}){
    if(typeof body!=='string'||!Array.isArray(ends)||!ends.length)throw new TypeError('A measured-page cache needs its exact source and ordered page ends');
    const index=sourceIndex(body),pages=[],finish=span.end??index.length;let start=span.start??0;
    if(index.length===0&&ends.length===1&&ends[0]===0)return [page(index,0,0)];
    for(const end of ends){if(!Number.isInteger(end)||end<=start||end>index.length||index.insideComment(end))throw new Error('The measured-page offsets do not partition this source');pages.push(page(index,start,end));start=end}
    if(start!==finish)throw new Error('The measured-page cache does not contain the complete source');return pages;
  }
  return {paginate,paginateAsync,fromOffsets,sourceIndex,generate};
})();
function paginateMeasuredSource(body,fits,options={}){return CareA4Pagination.paginate(body,fits,options)}
function paginateMeasuredSourceAsync(body,fits,options={}){return CareA4Pagination.paginateAsync(body,fits,options)}
function createMeasuredSourceIterator(body,fits,options={}){return CareA4Pagination.generate(body,fits,options)}
function pagesFromMeasuredOffsets(body,ends,span){return CareA4Pagination.fromOffsets(body,ends,span)}
function createSourcePageLocator(body){const index=CareA4Pagination.sourceIndex(body);return (start,end)=>index.sourceLabelAt(start,end)}

// Typesetting is a view of exact source spans. No source character is rewritten.
const SOURCE_TYPOGRAPHY_VERSION='care-source-typesetting/2';
function renderSourceEntry(body,text,offset,entryStart,titleEnd,formatted){
 const entry=el('div','desk-source-entry');
 entry.dataset.entryStart=String(offset===entryStart);
 for(const token of text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)||[]){
  if(!token)continue;
  const value=token.replace(/[\r\n]+$/,'');
  if(value.trim()){
   const line=el('span','desk-prose-line desk-source-entry-field');
   const titleLength=Math.min(pointLength(value),Math.max(0,titleEnd-offset));
   if(titleLength){
    const title=el('span','desk-source-entry-title');
    title.setAttribute('role','heading');title.setAttribute('aria-level','3');
    formatted(title,pointSlice(value,0,titleLength),offset);line.append(title);
   }
   formatted(line,pointSlice(value,titleLength),offset+titleLength);
   entry.append(line);
  }else if(value){entry.append(el('span','desk-source-syntax',value))}
  if(token.length>value.length)entry.append(el('span','desk-source-syntax',token.slice(value.length)));
  offset+=pointLength(token);
 }
 body.append(entry);
}
function sourceBookBlocks(text,section={}){
 const comments=[];let before=0,commentOffset=0;for(const match of String(text||'').matchAll(/<!--[^]*?-->/g)){commentOffset+=pointLength(text.slice(before,match.index));const end=commentOffset+pointLength(match[0]);comments.push({start:commentOffset,end});before=match.index+match[0].length;commentOffset=end}
 const lines=[];let offset=0;for(const token of String(text||'').match(/[^\r\n]*(?:\r\n|\r|\n|$)/g)||[]){if(!token)continue;const end=offset+pointLength(token);lines.push({text:token,start:offset,end});offset=end}
 const blocks=[];blocks.comments=comments;let group=[],fence='',previous='';
 const displayHeadings=new Set(arr(section.display_headings));
 const titleKey=value=>String(value||'').replace(/[^\p{L}\p{N}]/gu,'').toLocaleLowerCase(),sectionTitle=titleKey(section.title);
 function push(kind,rows,extra={}){if(!rows.length)return;const value={start:rows[0].start,end:rows.at(-1).end,kind,...extra};blocks.push(value);if(kind!=='break'&&kind!=='syntax')previous=kind}
 function flush(){if(!group.length)return;const content=group.map(row=>row.text.trim()).filter(Boolean),lengths=content.map(pointLength),short=lengths.filter(value=>value<55).length,words=content.join(' '),letters=(words.match(/\p{L}/gu)||[]).length;
  const verse=content.length>=3&&short/content.length>=.6,prose=!verse&&pointLength(words)>=75&&letters>=pointLength(words)*.5;
  push(prose?'paragraph':'literal',group,{indent:prose&&previous==='paragraph'});group=[];
 }
 for(let index=0;index<lines.length;index++){
  const row=lines[index],value=row.text.trim(),opening=value.match(/^(`{3,}|~{3,})/);
  if(fence||opening){flush();push('literal',[row],{code:true});if(fence&&opening&&opening[1][0]===fence[0]&&opening[1].length>=fence.length)fence='';else if(!fence&&opening)fence=opening[1];continue}
  const comment=comments.find(span=>span.start<row.end&&span.end>row.start);if(comment){flush();const left=row.start+pointLength(row.text.slice(0,row.text.length-row.text.trimStart().length)),right=row.end-pointLength(row.text.slice(row.text.trimEnd().length));push(comment.start<=left&&comment.end>=right?'syntax':'literal',[row]);continue}
  if(!value){flush();push('break',[row],{preserve:previous==='literal'});continue}
  const markdown=value.match(/^(#{1,6})[ \t]+/),letters=[...value].filter(char=>/\p{L}/u.test(char)),upper=letters.length>=8&&letters.every(char=>char===char.toLocaleUpperCase()),words=value.split(/\s+/).length;
  const isolated=!lines[index-1]?.text.trim()||!lines[index+1]?.text.trim()||/^\s{3,}\S/.test(row.text);
  const key=titleKey(value),named=Boolean(sectionTitle&&key.length>=8&&(sectionTitle===key||sectionTitle.endsWith(key))),bare=!/^[>|$\\]|[=+{}\[\]]/.test(value)&&!/[.!?;]$/.test(value)&&words<=14&&pointLength(value)<=120;
  if(markdown||displayHeadings.has(value)||(isolated&&bare&&(named||upper))){flush();push('heading',[row],{level:markdown?Math.min(3,markdown[1].length):(named?1:2),markdown:Boolean(markdown)});continue}
  const protectedLine=/^(?:[>|]|[-*+]\s|\d+(?:\.\d+)*[.)]?\s|\[\d+\]|\$|\\(?:\[|\]|begin|end)|(?: {4}|\t)\S)/.test(row.text)||/[\t]|\S[ ]{3,}\S/.test(row.text);
  if(protectedLine){flush();push('literal',[row]);continue}
  group.push(row);
 }
 flush();blocks.comments=comments.filter(comment=>!blocks.some(block=>block.code&&block.start<comment.end&&block.end>comment.start));return blocks;
}
function sourceTypographyBlocks(r,section){
 const raw=r.layoutRawSections?.find(value=>value.id===section.id)||section,digest=String(raw.body_sha256||''),title=String(raw.title||'');if(!r.typographyBlocks)r.typographyBlocks=new Map();
 const headings=raw.display_headings||[];
 let key=digest?JSON.stringify(['revision',digest,title,headings]):'',blocks=key&&r.typographyBlocks.get(key);if(blocks)return blocks;
 const text=arr(raw.pages).map(page=>page.text||'').join('');if(!key)key=JSON.stringify(['unproved',title,text]);blocks=r.typographyBlocks.get(key);if(!blocks){blocks=sourceBookBlocks(text,raw);r.typographyBlocks.set(key,blocks);while(r.typographyBlocks.size>48)r.typographyBlocks.delete(r.typographyBlocks.keys().next().value)}return blocks;
}
function renderSourceBookText(r,body,section,page,formatted){
 const blocks=sourceTypographyBlocks(r,section),start=page.start,end=page.end;let low=0,high=blocks.length;while(low<high){const middle=(low+high)>>1;if(blocks[middle].end<=start)low=middle+1;else high=middle}
 const sourceFormatted=(parent,text,offset)=>{let cursor=offset;const finish=offset+pointLength(text);for(const comment of blocks.comments||[]){if(comment.end<=offset)continue;if(comment.start>=finish)break;const left=Math.max(cursor,comment.start),right=Math.min(finish,comment.end);if(left>cursor)formatted(parent,pointSlice(text,cursor-offset,left-offset),cursor);if(right>left)parent.append(el('span','desk-source-syntax',pointSlice(text,left-offset,right-offset)));cursor=Math.max(cursor,right)}if(cursor<finish)formatted(parent,pointSlice(text,cursor-offset),cursor)};
 let cursor=start;
 for(let index=low;index<blocks.length&&blocks[index].start<end;index++){
  const block=blocks[index],from=Math.max(start,block.start),to=Math.min(end,block.end);if(to<=from)continue;
  if(from>cursor)sourceFormatted(body,pointSlice(page.text,cursor-start,from-start),cursor);
  const text=pointSlice(page.text,from-start,to-start);let node;
  if(block.kind==='heading'){node=el('span','desk-prose-heading desk-prose-h'+block.level+' desk-book-heading');node.setAttribute('role','heading');node.setAttribute('aria-level',String(block.level));if(block.markdown&&from===block.start){const marker=text.match(/^(\s*#{1,6}[ \t]+)/);if(marker){node.append(el('span','desk-source-syntax',marker[0]));sourceFormatted(node,text.slice(marker[0].length),from+pointLength(marker[0]))}else sourceFormatted(node,text,from)}else sourceFormatted(node,text,from)}
  else if(block.kind==='paragraph'){node=el('span','desk-prose-line desk-book-paragraph');node.dataset.indent=String(Boolean(block.indent&&from===block.start));if(from>block.start)node.classList.add('source-paragraph-continuation');sourceFormatted(node,text,from)}
  else if(block.kind==='break'||block.kind==='syntax'){node=el('span',block.kind==='break'?(block.preserve?'desk-book-literal':'desk-book-break desk-source-syntax'):'desk-source-syntax');node.textContent=text}
  else{node=el('span','desk-prose-line desk-book-literal');if(block.code){for(const segment of exclusionSegments({start:from,end:to,text},arr(section.excluded_ranges))){if(segment.excluded)node.append(el('span','desk-faded',segment.text));else node.append(document.createTextNode(segment.text))}}else sourceFormatted(node,text,from)}
  node.dataset.sourceStart=String(from);node.dataset.sourceEnd=String(to);body.append(node);cursor=to;
 }
 if(cursor<end)sourceFormatted(body,pointSlice(page.text,cursor-start,end-start),cursor);
}
function setSourceTypography(r,value){
 const typography=value==='book'?'book':'original';if((r.typography||'original')===typography)return;
 const anchor=captureSourceAnchor(r);r.typography=typography;r.root.dataset.typography=typography;if(anchor)r.layoutPrioritySection=anchor.id;
 try{localStorage.setItem('care-import-typography-v1',typography)}catch(_){}
 hideSelection(r);r.layoutInputSignature='';syncSourceLayout(r,r.layoutRawSections||arr(r.data.sections));render(r);
}
function sourceTypographyControls(r,format){
 const host=format?.querySelector('.reader-format-options');if(!host)return;const group=el('div','source-typography-controls');group.setAttribute('role','group');group.setAttribute('aria-label','Paragraph style');group.append(el('span','source-format-label','Paragraphs'));
 for(const [value,label,description] of [['book','Book','Indented paragraphs, with no extra paragraph gaps'],['original','Original','Keep the source spacing']]){const choice=button(label,()=>{format.open=false;setSourceTypography(r,value)});choice.dataset.sourceTypography=value;choice.title=description;choice.setAttribute('aria-pressed',String((r.typography||'original')===value));group.append(choice)}host.append(group);
}

/* A continuous source overview; canonical pages are mounted near the viewport. */
function disposeVirtualSourceOverview(r,{retainReadingMode=false}={}){
 const state=r.overviewVirtual,remembered=state?{mode:state.previewMode==='medium'?'medium':'small'}:r.pendingPreviewReadingMode;
 state?.cleanup?.();r.overviewVirtual=null;r.pendingPreviewReadingMode=retainReadingMode?remembered:null;
}
function overviewPreviewExpandIcon(icon,expanded){icon.innerHTML=`<svg viewBox="0 0 20 20"><path d="${expanded?'M5 10h10':'M3 8V3h5M12 3h5v5M17 12v5h-5M8 17H3v-5'}"/></svg>`}
function syncOverviewPreviewExpandControls(r){
 const expanded=r.overviewVirtual?.previewMode==='medium';
 for(const control of r.root.querySelectorAll('[data-overview-expand]')){
  const label=expanded?'Minimize page preview':'Expand page preview';control.setAttribute('aria-label',label);control.title=label;control.setAttribute('aria-expanded',String(expanded));
  if(control.firstElementChild)overviewPreviewExpandIcon(control.firstElementChild,expanded);
 }
}
function overviewPreviewExpandControl(r){
 const expanded=r.overviewVirtual?.previewMode==='medium',label=expanded?'Minimize page preview':'Expand page preview';
 const control=button('',()=>{const state=r.overviewVirtual;if(state)state.setPreviewExpanded(!state.previewExpanded)},'source-preview-expand');
 control.dataset.overviewExpand='';control.setAttribute('aria-label',label);control.title=label;control.setAttribute('aria-expanded',String(expanded));
 const icon=el('span');icon.setAttribute('aria-hidden','true');overviewPreviewExpandIcon(icon,expanded);control.append(icon);return control;
}
function exitSourcePreviewReadingMode(r){
 r.pendingPreviewReadingMode=null;const state=r.overviewVirtual;if(state)state.setPreviewMode('small',{focus:false});else r.root.dataset.previewReading='small';return Promise.resolve();
}
function syncSourcePreviewFormatControls(r){syncOverviewPreviewExpandControls(r)}
function sourcePreviewFormatControls(r,format){
 // Import uses one expand/minimize control. Dedicated reader actions are kept
 // separately in reader_preview_archive, outside this active source workspace.
 for(const controls of format?.querySelectorAll('.source-preview-format-controls,.source-preview-format-actions')||[])controls.remove();
}
function compactOverviewRows(slots,columns,height){
 const rows=[];
 for(let start=0;start<slots.length;start+=columns){
  const refs=slots.slice(start,start+columns),groups=[];
  for(const ref of refs){
   let group=groups.at(-1);
   if(group?.section.id!==ref.section.id){group={section:ref.section,refs:[]};groups.push(group)}
   group.refs.push(ref);
  }
  rows.push({kind:'compact',refs,groups,height:height+35});
 }
 return rows;
}
function renderVirtualOverview(r,host){
 disposeVirtualSourceOverview(r,{retainReadingMode:true});
 const compact=r.overviewLayout==='compact';
 const frame=el('div','source-overview');frame.dataset.overviewZoom=String(r.overviewZoom||25);
 const board=el('div','source-overview-board source-overview-continuous');board.tabIndex=0;board.setAttribute('aria-label',compact?'Book overview':'Chapter list, with pages grouped by chapter');
 const intro=el('div','source-overview-intro');intro.append(el('strong','',r.data.title||'Book overview'),el('span'));board.append(intro);
 const canvas=el('div','source-overview-virtual'),top=el('div','source-overview-spacer'),windowHost=el('div','source-overview-window'),bottom=el('div','source-overview-spacer');
 top.setAttribute('aria-hidden','true');bottom.setAttribute('aria-hidden','true');canvas.append(top,windowHost,bottom);board.append(canvas);
 const preview=el('aside','source-overview-preview');preview.setAttribute('aria-label','Selected page preview');frame.append(board,preview);host.append(frame);
 const view=r.root.ownerDocument.defaultView,state={board,canvas,windowHost,rows:[],starts:[0],slots:[],rowByKey:new Map(),nodes:new Map(),first:-1,end:-1,frame:null,disposed:false,entryKey:r.overviewEntryKey||'',width:0,columns:1,pageWidth:60,previewExpanded:false,previewMode:'small'};r.overviewVirtual=state;
 const topOffset=()=>typeof canvas.offsetTop==='number'?canvas.offsetTop:64;
 function rowAt(y){let low=0,high=state.starts.length-1;while(low<high){const middle=(low+high+1)>>>1;if(state.starts[middle]<=y)low=middle;else high=middle-1}return Math.min(state.rows.length,low)}
 function firstSlot(row){for(let index=Math.min(row,state.rows.length-1);index>=0;index--){const item=state.rows[index];if(item?.refs?.length)return item.refs[0]}return state.slots[0]||null}
 function anchor(){const y=Math.max(0,board.scrollTop-topOffset()),row=rowAt(y),descriptor=state.rows[row],ref=firstSlot(row);if(descriptor?.kind==='header')return {key:`head:${descriptor.section.id}`,id:descriptor.section.id,index:0,header:true,pending:false,fraction:(y-state.starts[row])/Math.max(1,descriptor.height),entryKey:state.entryKey};return ref?{key:ref.key,id:ref.section.id,index:ref.index,pending:Boolean(ref.pending),fraction:(y-state.starts[Math.min(row,state.rows.length-1)])/Math.max(1,state.rows[row]?.height||1),entryKey:state.entryKey}:null}
 function makeCard(ref){
  if(ref.pending){const card=button('',()=>{r.layoutPrioritySection=ref.section.id;r.pendingSectionFocus='';r.overviewPendingFocus={id:ref.section.id,index:ref.index,sha:ref.section.body_sha256};r.overviewSelection=new Set();r.overviewActiveKey='';r.selected=ref.section.id;r.page=-1;hideSelection(r);paint(true);renderOverviewPreview(r);refreshSectionTools(r)},'source-overview-page source-overview-pending');card.dataset.overviewPending=ref.key;card.setAttribute('aria-label',`Prepare chapter page ${ref.index+1}, ${ref.section.title}`);const paper=el('span','source-overview-pending-paper');paper.append(el('span','','Preparing…'));card.append(paper,el('small','','Fitting'));return card}
  const card=button('',event=>{const fresh=pageRows(r).find(value=>value.key===ref.key);if(fresh)chooseOverviewPage(r,fresh,event)},'source-overview-page');card.dataset.overviewPage=ref.key;card.append(pageMiniature(r,ref),el('small','',String(ref.number)));card.addEventListener('dblclick',()=>{const fresh=pageRows(r).find(value=>value.key===ref.key);if(fresh)openBookPage(r,fresh)});return card;
 }
 function sizeCard(card){
  // Mount each canonical sheet at its final thumbnail size immediately. A
  // deferred root-wide fit may run while a new card has no layout width; it
  // must never expose an unscaled 210 mm sheet over its neighbours.
  const paper=card.querySelector('.source-scaled-paper')||card.querySelector('.source-overview-pending-paper');if(!paper)return;
  const width=Math.max(1,Math.min(state.pageWidth,(state.width-8*(state.columns-1))/state.columns-8)),size=r.canonicalPageSize||{width:210*96/25.4,height:297*96/25.4};
  paper.style.width=`${width}px`;paper.style.inlineSize=`${width}px`;paper.style.height=`${width*297/210}px`;
  const stage=paper.querySelector('.source-paper-stage');if(stage)stage.style.transform=`scale(${width/size.width})`;
 }
 function updateCard(card,ref){
  sizeCard(card);if(ref.pending)return;
  card.setAttribute('aria-label',`Book page ${ref.number}, chapter page ${ref.index+1} of ${ref.section.pages.length}, ${ref.section.title}`);
  setSourcePageSelected(r,card,ref.key,true);card.classList.toggle('source-overview-cut',r.pendingOverviewCut===ref.key);
  card.title=`${ref.section.title} · ${sourcePageLabel(ref)}`;const number=card.querySelector('small');if(number)number.textContent=String(ref.number);
 }
 function paint(force=false){
  if(state.disposed)return;if(r.root.isConnected===false){state.cleanup();return}
  const y=Math.max(0,board.scrollTop-topOffset()),height=board.clientHeight||650,overscan=Math.max(120,state.pageRowHeight||120),allSmall=state.slots.length<=120;
  let first=allSmall?0:Math.max(0,rowAt(Math.max(0,y-overscan))),end=allSmall?state.rows.length:Math.min(state.rows.length,rowAt(y+height+overscan)+1),cards=0;
  for(let index=first;index<end;index++){cards+=state.rows[index].refs?.length||0;if(cards>120){end=index;break}}
  top.style.height=`${state.starts[first]||0}px`;bottom.style.height=`${Math.max(0,state.starts.at(-1)-(state.starts[end]||0))}px`;canvas.style.minHeight=`${state.starts.at(-1)}px`;
  const keys=state.rows.slice(first,end).map(row=>row.kind==='header'?`head:${row.section.id}`:row.refs.map(ref=>ref.key).join(',')).join('|');
  if(force||first!==state.first||end!==state.end||state.keys!==keys){
   const next=new Map(),rows=[];
   for(let index=first;index<end;index++){
    const descriptor=state.rows[index];let row;
    if(descriptor.kind==='header'){
     row=el('div',`source-overview-virtual-header${descriptor.section.include||descriptor.section.printedHeading?'':' excluded'}`);const hierarchy=recordedHierarchy(descriptor.section);if(hierarchy)row.append(el('div','source-recorded-hierarchy',hierarchy));const head=el('header','source-overview-group-head');head.append(renderKeepCheck(r,descriptor.section),el('strong','',descriptor.section.title),el('span','',descriptor.section.pagination_complete===false?'Fitting pages…':`${descriptor.section.pages.length} reading pages`));row.append(head);
    }else{
     const mountCard=(parent,ref)=>{
      let card=state.nodes.get(ref.key);
      if(!card||card.dataset.overviewSourceRevision!==ref.section.body_sha256){card=makeCard(ref);card.dataset.overviewSourceRevision=ref.section.body_sha256}
      updateCard(card,ref);next.set(ref.key,card);parent.append(card);
     };
     if(descriptor.kind==='compact'){
      row=el('div','source-overview-virtual-row source-compact-row');
      row.style.gridTemplateColumns=`repeat(${state.columns},minmax(0,1fr))`;
      for(const {section,refs} of descriptor.groups){
       const group=el('div',`source-compact-chapter${section.include||section.printedHeading?'':' excluded'}`);
       group.style.gridColumn=`span ${refs.length}`;
       const title=el('header','source-compact-chapter-title','');
       title.title=section.title;
       if(refs[0].index===0)title.append(renderKeepCheck(r,section),el('strong','',section.title));
       const cards=el('div','source-compact-pages');cards.style.gridTemplateColumns=`repeat(${refs.length},minmax(0,1fr))`;
       for(const ref of refs){
        const cell=el('div','source-compact-cell');
        mountCard(cell,ref);
        if(r.pendingOverviewCut===ref.key)cell.append(button('Split here',()=>chooseSplit(r,ref,{beforePage:true}),'source-compact-split'));
        cards.append(cell);
       }
       group.append(title,cards);row.append(group);
      }
     }else{
     row=el('div',`source-overview-virtual-row${descriptor.section.include||descriptor.section.printedHeading?'':' excluded'}`);row.style.gridTemplateColumns=`repeat(${state.columns},minmax(0,1fr))`;
     for(const ref of descriptor.refs)mountCard(row,ref);
     }
    }
    row.style.height=`${descriptor.height}px`;row.dataset.overviewVirtualRow=String(index);rows.push(row);
   }
   windowHost.replaceChildren(...rows);state.nodes=next;state.first=first;state.end=end;state.keys=keys;
  }else for(const [key,card]of state.nodes){const ref=state.slots.find(value=>value.key===key);if(ref)updateCard(card,ref)}
  if(r.overviewPendingFocus)r.layoutPrioritySection=r.overviewPendingFocus.id;else{const visibleFirst=rowAt(y),visibleEnd=Math.min(state.rows.length,rowAt(y+height)+1);for(let index=visibleFirst;index<visibleEnd;index++){const pending=state.rows[index].refs?.find(ref=>ref.pending);if(pending){r.layoutPrioritySection=pending.section.id;break}}}
  r.overviewScrollTop=board.scrollTop;scheduleScaledPapers(r);
 }
 function schedule(){if(state.disposed||state.frame)return;state.frame=view.requestAnimationFrame(()=>{state.frame=null;paint()})}
 function reveal(key,fraction=0,{force=false}={}){const row=state.rowByKey.get(key);if(row===undefined)return false;const start=topOffset()+state.starts[row],finish=start+state.rows[row].height,height=board.clientHeight||650;if(force||start<board.scrollTop+8)board.scrollTop=Math.max(0,start+fraction*state.rows[row].height-8);else if(finish>board.scrollTop+height-8)board.scrollTop=Math.max(0,finish-height+8);paint();return true}
 function refresh(){
  if(state.disposed)return;const before=state.slots.length && board.scrollTop>topOffset()?anchor():null,selectedKey=r.overviewPendingFocus?`pending:${r.overviewPendingFocus.id}|${r.overviewPendingFocus.index}`:r.overviewActiveKey,selectedRow=state.rowByKey.get(selectedKey),oldY=Math.max(0,board.scrollTop-topOffset()),selectedVisible=selectedRow!==undefined&&state.starts[selectedRow]<oldY+(board.clientHeight||650)&&state.starts[selectedRow+1]>oldY,style=view.getComputedStyle?.(board)||{},padding=(parseFloat(style.paddingLeft)||0)+(parseFloat(style.paddingRight)||0),width=Math.max(70,(board.clientWidth||800)-padding),pageWidth=240*(r.overviewZoom||25)/100,gap=8,columns=Math.max(1,Math.floor((width+gap)/(pageWidth+gap+6))),pageRowHeight=Math.ceil(pageWidth*297/210+31),oldColumns=state.columns,oldWidth=state.pageWidth;
  state.width=width;state.columns=columns;state.pageWidth=pageWidth;state.pageRowHeight=pageRowHeight;state.slots=sourceBookSlots(r);state.rows=[];state.starts=[0];state.rowByKey=new Map();
  if(compact){
   state.rows=compactOverviewRows(state.slots,columns,pageRowHeight);
   state.rows.forEach((row,index)=>{
    state.starts.push(state.starts.at(-1)+row.height);
    for(const ref of row.refs){
     state.rowByKey.set(ref.key,index);
     if(ref.index===0)state.rowByKey.set(`head:${ref.section.id}`,index);
    }
   });
  }else{
   for(let index=0;index<state.slots.length;){const section=state.slots[index].section,group=[];while(index<state.slots.length&&state.slots[index].section.id===section.id)group.push(state.slots[index++]);const hierarchy=recordedHierarchy(section),headerHeight=hierarchy?76:55;state.rowByKey.set(`head:${section.id}`,state.rows.length);state.rows.push({kind:'header',section,height:headerHeight});state.starts.push(state.starts.at(-1)+headerHeight);for(let offset=0;offset<group.length;offset+=columns){const refs=group.slice(offset,offset+columns),row=state.rows.length;state.rows.push({kind:'pages',section,refs,height:pageRowHeight});state.starts.push(state.starts.at(-1)+pageRowHeight);for(const ref of refs)state.rowByKey.set(ref.key,row)}}
  }
  intro.children[1].textContent=r.layoutPending?`${r.layoutFittedPages||pageRows(r).length} pages fitted · continuing in background`:`${pageRows(r).length} book pages · ${r.sections.filter(section=>section.include).length} chapters`;
  if(before){let row=state.rowByKey.get(before.key);if(row===undefined){const refs=state.slots.filter(ref=>ref.section.id===before.id),ref=refs[Math.min(before.index,refs.length-1)];if(ref)row=state.rowByKey.get(ref.key)}if(row!==undefined)board.scrollTop=Math.max(0,topOffset()+state.starts[row]+before.fraction*state.rows[row].height)}
  const changed=oldColumns!==columns||oldWidth!==pageWidth,chosen=selectedOverviewPage(r);paint(changed);if(changed&&selectedVisible)reveal(selectedKey);const signature=JSON.stringify([chosen?.key||'',Boolean(r.layoutPending),chosen?.number,chosen?.section.include,r.overviewPendingFocus]);if(signature!==state.previewSignature){state.previewSignature=signature;renderOverviewPreview(r)}
 }
 function setPreviewMode(mode,{focus=true}={}){
  if(state.disposed)return;mode=mode==='medium'?'medium':'small';
  state.previewMode=mode;state.previewExpanded=mode==='medium';frame.classList.toggle('source-preview-expanded',state.previewExpanded);r.root.dataset.previewReading=mode;
  preview.setAttribute('aria-label',state.previewExpanded?'Enlarged page preview':'Selected page preview');
  syncOverviewPreviewExpandControls(r);scheduleScaledPapers(r);
  if(focus)preview.querySelector('[data-overview-expand]')?.focus({preventScroll:true});
 }
 function setPreviewExpanded(expanded){setPreviewMode(expanded?'medium':'small')}
 function onPreviewKey(event){if(event.key==='Escape'&&state.previewExpanded){event.preventDefault();event.stopPropagation?.();setPreviewMode('small')}}
 function cleanup(){if(state.disposed)return;const saved=anchor();if(saved)r.overviewViewportAnchor=saved;setPreviewMode('small',{focus:false});state.disposed=true;board.removeEventListener('scroll',schedule);view.removeEventListener?.('resize',refresh);r.root.removeEventListener('keydown',onPreviewKey);state.resizeObserver?.disconnect();if(state.frame)view.cancelAnimationFrame(state.frame);state.frame=null}
 Object.assign(state,{paint,refresh,reveal,cleanup,anchor,setPreviewExpanded,setPreviewMode});board.addEventListener('scroll',schedule,{passive:true});view.addEventListener?.('resize',refresh);r.root.addEventListener('keydown',onPreviewKey);
 if(typeof ResizeObserver==='function'){state.resizeObserver=new ResizeObserver(()=>{const size=Math.round(board.clientWidth||0);if(size!==state.observedWidth){state.observedWidth=size;refresh()}else schedule()});state.resizeObserver.observe(board)}
 const saved=r.overviewViewportAnchor,savedScroll=Math.max(0,Number(r.overviewScrollTop)||0);refresh();
 if(saved&&saved.entryKey===state.entryKey&&savedScroll>0){
  const key=state.rowByKey.has(saved.key)?saved.key:state.slots.find(ref=>ref.section.id===saved.id&&ref.index===saved.index)?.key,row=key?state.rowByKey.get(key):undefined;
  // Restore the measured viewport itself. Selection reveal adds visual padding
  // for a new selection; applying that offset here would drift on every return.
  board.scrollTop=row!==undefined?Math.max(0,topOffset()+state.starts[row]+(Number(saved.fraction)||0)*state.rows[row].height):savedScroll;paint();
 }else if(savedScroll>0){board.scrollTop=savedScroll;paint()}else{const key=r.overviewPendingFocus?`pending:${r.overviewPendingFocus.id}|${r.overviewPendingFocus.index}`:r.overviewActiveKey;if(key)reveal(key)}
 renderOverviewPreview(r);const reading=r.pendingPreviewReadingMode;r.pendingPreviewReadingMode=null;if(reading?.mode==='medium')setPreviewMode('medium',{focus:false});return state;
}

/* Run is a view inside the source desk. The native machine fits this measured
   slot; the existing toolbar, material and Binder keep their original DOM. */
const SOURCE_RUN_SLOT_OWNER=Symbol.for('care.source.run.slot.owner');
const SOURCE_RUN_HOST=Symbol.for('care.source.run.host');
const SOURCE_RUN_ZOOMS=Symbol.for('care.source.run.zooms');
function rememberSourceRunZoom(r){
 const key=String(r.data?.source_view_state_key||''),html=r.root.ownerDocument.documentElement;if(!key)return;
 let values=html[SOURCE_RUN_ZOOMS];if(!(values instanceof Map))values=html[SOURCE_RUN_ZOOMS]=new Map();
 values.delete(key);values.set(key,Math.max(80,Math.min(110,Number(r.runZoom)||100)));while(values.size>32)values.delete(values.keys().next().value);
}
function restoreSourceRunZoom(r){
 if(Number.isFinite(r.runZoom)&&r.runZoom>=80&&r.runZoom<=110)return r.runZoom;
 const html=r.root.ownerDocument.documentElement,key=String(r.data?.source_view_state_key||''),prior=html[SOURCE_RUN_SLOT_OWNER];
 const saved=html[SOURCE_RUN_ZOOMS]?.get?.(key)??(prior?.data?.source_view_state_key===key?prior.runZoom:undefined);
 r.runZoom=Number.isFinite(saved)&&saved>=80&&saved<=110?saved:100;return r.runZoom;
}
function sourceRunWorkspace(r){return r.data.view==='run'||['ready','running'].includes(r.data.run_context?.stage)}
function sourceRunHostLease(r){return r.root.ownerDocument.documentElement[SOURCE_RUN_HOST]}
function sourceRunHostActive(r){const host=sourceRunHostLease(r);return Boolean(host&&host.owner?.isConnected!==false&&host.mode==='run'&&r.data.source_view_state_key&&host.source_key===r.data.source_view_state_key)}
function syncSourceRunBinderLayer(r){
 const index=r.root.querySelector('.desk-index'),view=r.root.ownerDocument.defaultView,host=sourceRunHostLease(r);if(!index||typeof index.showPopover!=='function')return;
 const enabled=sourceRunWorkspace(r)&&host&&host.owner?.isConnected!==false&&host.source_key===r.data.source_view_state_key&&['source','run'].includes(host.mode)&&(view.innerWidth||r.root.clientWidth)<=900&&r.sidebarOpen!==false;
 const properties=['position','inset','left','top','width','inline-size','height','block-size','max-height','max-block-size','margin','display'];
 if(!enabled){r.mobileRunBinderActive=false;try{index.hidePopover()}catch(_){}index.removeAttribute('popover');if(r.mobileRunBinderStyles){for(const name of properties){const value=r.mobileRunBinderStyles[name];if(value)index.style.setProperty(name,value);else index.style.removeProperty(name)}r.mobileRunBinderStyles=null}return}
 if(!r.mobileRunBinderStyles)r.mobileRunBinderStyles=Object.fromEntries(properties.map(name=>[name,index.style.getPropertyValue(name)]));
 index.setAttribute('popover','auto');r.mobileRunBinderActive=true;
 const box=r.root.getBoundingClientRect(),bar=r.root.querySelector('.desk-view-modes')?.getBoundingClientRect(),top=Math.max(box.top+48,(bar?.bottom||box.top+36)+12),width=Math.min(280,(view.innerWidth||r.root.clientWidth)-24),height=Math.max(180,(view.innerHeight||r.root.clientHeight)-top-16);
 for(const [name,value]of Object.entries({position:'fixed',inset:'auto',left:`${Math.max(12,box.left+12)}px`,top:`${top}px`,width:`${width}px`,'inline-size':`${width}px`,height:`${height}px`,'block-size':`${height}px`,'max-height':`${height}px`,'max-block-size':`${height}px`,margin:'0',display:'grid'}))index.style.setProperty(name,value,'important');
 try{index.showPopover()}catch(_){}
 if(!r.mobileRunBinderToggle){r.mobileRunBinderToggle=event=>{if(event.newState!=='closed'||!r.mobileRunBinderActive)return;r.sidebarOpen=false;r.mobileRunBinderActive=false;r.root.classList.add('sidebar-closed');r.root.querySelector('[data-desk-binder]')?.setAttribute('aria-expanded','false');scheduleSourceRunLayout(r)};index.addEventListener('toggle',r.mobileRunBinderToggle)}
}
function sourceDeskNavigate(r,view,sourceId=''){
 if(!['whole','overview','run'].includes(view))return;
 saveSourceViewState(r);
 if(view==='run'&&r.data.view==='run'){r.mode='run';hideSelection(r);render(r)}
 const owner=r.root.ownerDocument;if(owner?.defaultView?.CustomEvent)owner.dispatchEvent(new owner.defaultView.CustomEvent('care-history-source-view',{detail:{view,expect_server:true}}));
 r.api.setTriggerValue('action',{action:view==='run'?'view_run':'view_source',view,...(sourceId?{source_id:sourceId,filename:r.sections.find(section=>section.id===sourceId)?.filename||''}:{}),nonce:`${Date.now()}-${Math.random().toString(16).slice(2)}`});
}
function sourceRunIcon(kind){const icon=el('span','icon'),path=kind==='run'?'M4 10h12m-5-5 5 5-5 5':kind==='overview'?'M3 3h5v5H3Z M12 3h5v5h-5Z M3 12h5v5H3Z M12 12h5v5h-5Z':'M10 5C7 3 4 3 2 4v12c3-1 5-1 8 1 3-2 5-2 8-1V4c-2-1-5-1-8 1Zm0 0v12';icon.innerHTML=`<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="${path}"/></svg>`;return icon}
function sourceRunReviewControls(r,tabs){
 tabs.setAttribute('role','group');tabs.setAttribute('aria-label','Book, Overview and Run');tabs.classList.add('source-run-views');tabs.replaceChildren();
 for(const [view,label,icon]of [['whole','Book','book'],['overview','Overview','overview']]){const choice=button('',()=>sourceDeskNavigate(r,view),'source-run-view');choice.append(sourceRunIcon(icon));choice.dataset.sourceReviewView=view;choice.title=label;choice.setAttribute('aria-label',label);choice.setAttribute('aria-pressed',String(r.mode===view));tabs.append(choice)}
}
function sourceRunViewControl(r,tabs){
 r.root.dataset.runWorkspace=String(sourceRunWorkspace(r));
 if(r.data.view!=='run'&&!r.data.choices_saved)return;
 if(tabs.querySelector('[data-source-run-view]'))return;
 const run=button('',()=>sourceDeskNavigate(r,'run'),'source-run-view');run.append(sourceRunIcon('run'));run.dataset.sourceRunView='';run.title='Run';run.setAttribute('aria-label','Run');run.setAttribute('aria-pressed',String(r.mode==='run'));tabs.append(run);
}
function positionSourceRunNativeControl(r,node,selector){
 const trigger=r.root.ownerDocument.querySelector?.(selector);if(!trigger)return;
 const box=node.getBoundingClientRect(),container=trigger.closest?.('.st-key-care_import_run_format,.st-key-care_source_desk_tools')||trigger.closest?.('.stElementContainer')||trigger.parentElement;
 if(container){container.style.setProperty('--care-source-native-left',`${box.left}px`);container.style.setProperty('--care-source-native-top',`${box.top}px`)}trigger.click();
}
function installSourceDropdownLayers(r,modes){
 r.cleanupSourceDropdowns?.();const doc=r.root.ownerDocument,view=doc.defaultView,entries=[];
 const close=entry=>{entry.details.open=false;try{entry.panel.hidePopover()}catch(_){}};
 const position=entry=>{const box=entry.summary.getBoundingClientRect(),panel=entry.panel,bounds=panel.getBoundingClientRect(),width=view.innerWidth||doc.documentElement.clientWidth,height=view.innerHeight||doc.documentElement.clientHeight;panel.style.left=`${Math.max(8,Math.min(box.left,width-bounds.width-8))}px`;panel.style.top=`${Math.max(8,Math.min(box.bottom+6,height-bounds.height-8))}px`};
 for(const details of modes.querySelectorAll('details')){const summary=details.querySelector('summary'),panel=details.querySelector('.writing-zoom-options,.source-group-options,.source-more-options');if(!summary||!panel||typeof panel.showPopover!=='function')continue;
  panel.setAttribute('popover','manual');panel.style.position='fixed';panel.style.inset='auto';panel.style.margin='0';const entry={details,summary,panel};
  const toggle=event=>{if(event.target&&event.target!==details)return;if(!details.open){try{panel.hidePopover()}catch(_){}return}for(const other of entries)if(other!==entry)close(other);try{panel.showPopover();position(entry)}catch(_){}};
  entry.toggle=toggle;details.addEventListener('toggle',toggle);entries.push(entry);
 }
 if(!entries.length){r.cleanupSourceDropdowns=undefined;return}
 const outside=event=>{const path=event.composedPath?.()||[];for(const entry of entries)if(entry.details.open&&!path.includes(entry.panel)&&!path.includes(entry.summary)&&!entry.panel.contains(event.target)&&!entry.summary.contains(event.target))close(entry)};
 const escape=event=>{if(event.key==='Escape')for(const entry of entries)if(entry.details.open)close(entry)};
 const resize=()=>{for(const entry of entries)if(entry.details.open)position(entry)};
 doc.addEventListener?.('pointerdown',outside,true);doc.addEventListener?.('keydown',escape,true);view.addEventListener('resize',resize);
 r.cleanupSourceDropdowns=()=>{for(const entry of entries){entry.details.removeEventListener('toggle',entry.toggle);try{entry.panel.hidePopover()}catch(_){}}doc.removeEventListener?.('pointerdown',outside,true);doc.removeEventListener?.('keydown',escape,true);view.removeEventListener('resize',resize)};
}
function sourceRunToolbar(r,modes){
 restoreSourceRunZoom(r);
 const tabs=modes.querySelector('.source-book-tabs');if(tabs){sourceRunReviewControls(r,tabs);sourceRunViewControl(r,tabs)}
 const format=modes.querySelector('.reader-format');if(format){const summary=format.querySelector('summary');if(summary){format.replaceChildren(summary);summary.addEventListener('click',event=>{event.preventDefault();positionSourceRunNativeControl(r,summary,'.st-key-care_import_run_format button')})}}
 for(const node of modes.querySelectorAll('[data-zoom-out],[data-zoom-in]'))node.title='Machine size';
 const presets=modes.querySelector('.writing-zoom-options');if(presets){presets.replaceChildren();for(const zoom of [80,90,100,110]){const choice=button(`${zoom}%`,()=>{changeZoom(r,zoom);choice.closest('details').open=false});presets.append(choice)}}
 const more=modes.querySelector('.source-more-menu');if(more){const summary=more.querySelector('summary');more.replaceChildren(summary);summary.setAttribute('aria-label','Run options and source checks');summary.title='Run options and source checks';summary.addEventListener('click',event=>{event.preventDefault();positionSourceRunNativeControl(r,summary,'.st-key-care_source_desk_tools button')})}
}
function syncSourceRunLayout(r){
 syncSourceRunBinderLayer(r);
 const doc=r.root.ownerDocument,slot=r.root.querySelector('.source-run-slot'),visible=r.mode==='run'&&Boolean(slot)&&r.root.isConnected&&sourceRunHostActive(r);
 const owner=doc.documentElement,style=owner.style;if(!visible){syncSourceRunFlowCard(r,false);if(owner[SOURCE_RUN_SLOT_OWNER]===r){style.setProperty('--care-import-run-visible','hidden');delete owner[SOURCE_RUN_SLOT_OWNER]}return}
 const box=slot.getBoundingClientRect();if(box.width<=0||box.height<=0){syncSourceRunFlowCard(r,false);return}owner[SOURCE_RUN_SLOT_OWNER]=r;style.setProperty('--care-import-run-visible','visible');
 style.setProperty('--care-source-run-scale',String(restoreSourceRunZoom(r)/100));
 for(const [name,value]of [['left',box.left],['top',box.top],['width',box.width],['height',box.height]])style.setProperty(`--care-import-run-${name}`,`${Math.round(value)}px`);
 syncSourceRunFlowCard(r,true);
 const view=doc.defaultView;if(view.CustomEvent&&view.dispatchEvent)view.dispatchEvent(new view.CustomEvent('care-source-run-layout',{detail:{source_view_state_key:r.data.source_view_state_key||''}}));
}
function scheduleSourceRunLayout(r){if(r.runLayoutFrame)return;const view=r.root.ownerDocument.defaultView;r.runLayoutFrame=view.requestAnimationFrame(()=>{r.runLayoutFrame=null;syncSourceRunLayout(r)})}
function sourceRunBinderStatus(r){
 const context=r.data.run_context||{},workStage=String(context.work_stage||''),aggregate=['CL','MC','WB','RECONCILE'].includes(workStage),states=new Map(arr(context.section_states).map(row=>[String(row.source_id||row.review_source||''),row]));
 const index=r.root.querySelector('.desk-index'),search=index?.querySelector('.desk-search');
 if(index&&search){
  let slot=index.querySelector('.source-run-summary-slot');if(!slot){slot=el('div','source-run-summary-slot');search.replaceWith(slot);slot.append(search)}
  let summary=slot.querySelector('.source-run-binder-summary');if(!summary){summary=el('div','source-run-binder-summary');summary.setAttribute('role','status');summary.setAttribute('aria-live','polite');slot.append(summary)}
  const show=sourceRunWorkspace(r)&&aggregate&&['running','stopping','queued'].includes(String(context.status||''));summary.hidden=!show;
  search.hidden=show&&r.mode==='run'&&r.indexMode==='binder';
  if(show){
   const kept=r.sections.filter(section=>section.include!==false),allRead=kept.length>0&&kept.every(section=>(states.get(section.id)||states.get(section.filename))?.state==='saved');
   const action=({CL:'Grouping chapters',MC:'Building the architecture',WB:'Reading the whole book',RECONCILE:'Final checks'})[workStage];
   const sentence=allRead?'Every chapter read.':action;
   const names={PASSAGES:'Passages',CH:'Chapters',GROUNDING:'Links',CL:'Groups',MC:'Architecture',WB:'Whole book',RECONCILE:'Final checks'};
   const progress=String(context.stage_progress_label||'').slice(0,240).replace(/\b(PASSAGES|GROUNDING|RECONCILE|CH|CL|MC|WB)\b/g,name=>names[name]).replace(new RegExp('^'+names[workStage]+'\\s*·\\s*','i'),'');
   const detail=allRead?({CL:'Now grouping them',MC:'Now building the architecture',WB:'Now reading the whole book',RECONCILE:'Checking the saved reading'})[workStage]:'';
   const signature=JSON.stringify([sentence,detail,progress]);if(summary.dataset.signature!==signature){summary.dataset.signature=signature;summary.replaceChildren(el('strong','',sentence),el('span','',[detail,progress].filter(Boolean).join(' · ')))}
  }
 }
 for(const row of r.root.querySelectorAll('[data-section]')){if(!row.closest('.desk-index')||!(row.classList.contains('binder-draft')||row.classList.contains('desk-index-item')||row.classList.contains('source-side-virtual-header')))continue;row.querySelector('.source-run-state')?.remove();row.classList.remove('source-run-current');if(!sourceRunWorkspace(r))continue;const section=r.sections.find(value=>value.id===row.dataset.section);if(!section||section.printedHeading)continue;const detail=states.get(section.id)||states.get(section.filename),state=section.include===false?'excluded':detail?.state||detail?.run_status||'pending';
 const visibleState=aggregate&&state==='current'?'pending':state;
 row.dataset.runState=visibleState;const marker=el('span',`source-run-state source-run-state-${visibleState}`,visibleState==='saved'?'✓':visibleState==='failed'?'!':visibleState==='excluded'?'–':'');marker.setAttribute('role','img');marker.setAttribute('aria-label',aggregate&&state==='current'?'Included in this run':detail?.status_label||({saved:'Saved',current:'Running',failed:'Needs inspection',excluded:'Excluded',pending:'Waiting'}[visibleState]||'Waiting'));marker.title=marker.getAttribute('aria-label');row.append(marker);row.classList.toggle('source-run-current',visibleState==='current');
 }
 const note=r.root.querySelector('.desk-index-note');if(note)note.textContent='';
}
function installSourceRunListeners(r){
 const view=r.root.ownerDocument.defaultView;
 const update=event=>{const detail=event.detail||{};if(!r.data.source_view_state_key||detail.source_view_state_key!==r.data.source_view_state_key||!sourceRunWorkspace(r))return;const context=detail.run_context||detail;if(String(context.process_id||'')!==String(r.data.run_context?.process_id||''))return;r.data.run_context={stage:r.data.run_context?.stage||context.stage||'',process_id:context.process_id||'',status:context.status||'',work_stage:String(context.work_stage||''),stage_progress_label:String(context.stage_progress_label||'').slice(0,240),speed:String(context.speed||''),section_states:arr(context.section_states)};sourceRunBinderStatus(r);syncSourceRunFlowCard(r)};
 const resize=()=>scheduleSourceRunLayout(r),hostChanged=()=>{syncSourceRunLayout(r);scheduleSourceRunLayout(r)};view.addEventListener('care-source-run-status',update);view.addEventListener('care-source-run-host-state',hostChanged);view.addEventListener('resize',resize);
 const Observer=view.ResizeObserver;const observer=Observer?new Observer(resize):null;observer?.observe(r.root);
 const Mutation=view.MutationObserver;let previousHost=sourceRunHostLease(r);const hostObserver=Mutation?new Mutation(()=>{const host=sourceRunHostLease(r);if(host!==previousHost||host?.owner?.isConnected===false||!r.root.isConnected){previousHost=host;syncSourceRunLayout(r)}else if(r.runFlowCard){syncSourceRunFlowCard(r)}}):null;hostObserver?.observe(r.root.ownerDocument.documentElement,{childList:true,subtree:true});
 r.cleanupRun=()=>{try{r.runFlowCard?.hidePopover?.()}catch(_){}r.runFlowCard?.remove();r.runFlowCard=null;r.cleanupSourceDropdowns?.();r.mobileRunBinderActive=false;const index=r.root.querySelector('.desk-index');if(index&&r.mobileRunBinderToggle)index.removeEventListener('toggle',r.mobileRunBinderToggle);try{index?.hidePopover?.()}catch(_){}observer?.disconnect();hostObserver?.disconnect();view.removeEventListener('care-source-run-status',update);view.removeEventListener('care-source-run-host-state',hostChanged);view.removeEventListener('resize',resize);if(r.runLayoutFrame)view.cancelAnimationFrame(r.runLayoutFrame);const owner=r.root.ownerDocument.documentElement;if(owner[SOURCE_RUN_SLOT_OWNER]===r){owner.style.setProperty('--care-import-run-visible','hidden');delete owner[SOURCE_RUN_SLOT_OWNER]}};
}

/* The workflow capsule is an orientation aid. Run and Stop live only in the
   engine; this component never locates or activates a native run control. */
function sourceRunWorkflowModel(r){
 const context=r.data.run_context||{},status=String(context.status||'');
 return{finished:status==='complete',current:context.process_id?3:2,status};
}
function syncSourceRunFlowCard(r,visible){
 const doc=r.root.ownerDocument;if(visible===undefined)visible=r.mode==='run'&&r.root.isConnected&&sourceRunHostActive(r);
 const toolsOpen=Array.from(doc.querySelectorAll?.('[data-testid="stPopoverBody"]:has([data-import-run-tools])')||[]).some(node=>{const box=node.getBoundingClientRect?.(),style=doc.defaultView.getComputedStyle?.(node);return box?.width>0&&box?.height>0&&style?.display!=='none'&&style?.visibility!=='hidden'});
 visible=Boolean(visible&&!r.mobileRunBinderActive&&!toolsOpen);let card=r.runFlowCard;
 if(!visible){if(card){try{card.hidePopover?.()}catch(_){}card.hidden=true}return}
 if(!card){
  if(typeof doc.createElement!=='function')return;
  card=doc.createElement('aside');card.className='source-run-flow-card';card.setAttribute('aria-label','Import steps');card.setAttribute('popover','manual');
  const steps=doc.createElement('ol');steps.className='source-run-flow-steps';
  for(const label of ['Source','Sections','Run','Progress']){
   const step=doc.createElement('li'),mark=doc.createElement('span'),text=doc.createElement('span');
   mark.className='source-run-flow-mark';text.textContent=label;step.append(mark,text);steps.append(step);
  }
  card.append(steps);r.root.append(card);r.runFlowCard=card;r.runFlowNodes={steps:[...steps.children]};
 }
 const model=sourceRunWorkflowModel(r),signature=JSON.stringify(model);
 if(r.runFlowSignature!==signature){
  r.runFlowSignature=signature;
  for(const [index,step]of r.runFlowNodes.steps.entries()){
   const done=model.finished||index<model.current,current=!model.finished&&index===model.current;
   step.dataset.state=done?'done':current?'current':'next';step.firstElementChild.textContent=done?'✓':String(index+1).padStart(2,'0');
   if(current)step.setAttribute('aria-current','step');else step.removeAttribute('aria-current');
  }
 }
 card.hidden=false;if(typeof card.showPopover==='function'){try{if(!card.matches?.(':popover-open'))card.showPopover()}catch(_){}}
}

const INSTANCES=new WeakMap();
const SOURCE_DESK_OWNER=Symbol.for('care.source.desk.owner');
const arr=value=>Array.isArray(value)?value:[];
const pointLength=value=>Array.from(value).length;
const pointSlice=(value,start,end)=>Array.from(value).slice(start,end).join('');
const previewText=value=>String(value||'').replace(/<!--[^]*?-->/g,'').replace(/^#{1,6}[ \t]+/gm,'').replace(/\*\*|__/g,'').trim();
function sourcePresentationSections(sections){
 return sections.flatMap(section=>{
  const boundary=section.opening_heading_end,end=section.pages?.at(-1)?.end,title=section.opening_heading_title;
  if(!Number.isSafeInteger(boundary)||boundary<=0||boundary>=end||!title)return [section];
  // Both views refer to the same source. Page measurement and saved selections use
  // the original character offsets, including any Unicode or Markdown in the prefix.
  const prefix=section.pages.filter(page=>page.start<boundary).map(page=>pointSlice(page.text,0,boundary-page.start)).join('');
  const headingWords=(prefix.match(/\S+/gu)||[]).length;
  const heading={...section,id:'printed-heading:'+section.id,filename:'',review_source:'',archive_path:'',title,
   printedHeading:true,ownerId:section.id,include:false,word_count:headingWords,excluded_ranges:[],presentationSpan:{start:0,end:boundary}};
  return [heading,{...section,word_count:Math.max(0,(section.word_count||0)-headingWords),presentationSpan:{start:boundary,end}}];
 });
}
function sourceLayoutKey(section){
 const span=section.presentationSpan;
 const key=span?`${section.body_sha256}@${span.start}-${span.end}`:section.body_sha256;
 return section.display_headings?.length||section.source_entries_layout?.length?`${key}:${layoutHash(JSON.stringify([section.display_headings,section.source_entries_layout]))}`:key;
}
function canonicalSourceRows(r){return r.sections.filter(section=>!section.printedHeading)}
function sectionReadOnlyCheck(section){
 const check=el('input','source-keep-check');check.type='checkbox';check.checked=false;check.disabled=true;
 check.title='Printed heading · preserved in the source';check.setAttribute('aria-label',section.title+' · printed heading, read only');
 return check;
}
function printedHeadingBinderRow(r,section){
 const row=el('div','binder-draft'),open=button(section.title,()=>openSection(r,section.id),'binder-draft-open');
 row.dataset.printedHeading='';open.title='Printed heading · '+section.title;row.append(sectionReadOnlyCheck(section),open);return row;
}
function sourceReference(section){const start=section.source_page_start,end=section.source_page_end;if(start)return `SOURCE PDF ${start}${end&&end!==start?'–'+end:''}`;const match=String(section.source_entry||'').match(/^pdf-pages?-(\d+)(?:-(\d+))?$/);return match?`SOURCE PDF ${match[1]}${match[2]?'–'+match[2]:''}`:'PRESERVED SOURCE TEXT'}
function el(tag,cls='',text=''){const node=document.createElement(tag);if(cls)node.className=cls;if(text!=='')node.textContent=text;return node}
function button(text,handler,cls=''){const node=el('button',cls,text);node.type='button';node.addEventListener('click',handler);return node}
function current(r){return r.sections.find(section=>section.id===r.selected)||r.sections.find(section=>section.include&&section.pages.length)||r.sections.find(section=>section.include)||r.sections[0]}
function hideSelection(r){const hadSelection=Boolean(r.selection);r.selection=null;r.tools.hidden=true;r.tools.classList.remove('context-menu');if(hadSelection)refreshSectionTools(r)}
function emit(r,event){if(r.data.disabled)return;hideSelection(r);r.api.setTriggerValue('action',{...event,expected_plan_sha256:r.data.expected_plan_sha256||'',nonce:`${Date.now()}-${Math.random().toString(16).slice(2)}`});r.toast.textContent=['edit_source','split_options','entry_structure'].includes(event.action)?'Opening source tools…':'Saving this source review…'}
function base(section){return {filename:section.filename,body_sha256:section.body_sha256,review_source:section.review_source,archive_path:section.archive_path}}
function exclusionSegments(page,ranges){const start=page.start,end=page.end,bounds=new Set([start,end]);for(const range of ranges){if(range.start<end&&range.end>start){bounds.add(Math.max(start,range.start));bounds.add(Math.min(end,range.end))}}const points=[...bounds].sort((a,b)=>a-b);return points.slice(0,-1).map((from,index)=>({text:pointSlice(page.text,from-start,points[index+1]-start),excluded:ranges.some(range=>range.start<=from&&range.end>=points[index+1])}))}
function activeSection(section){return !section.printedHeading&&!section.archive_path&&!String(section.review_source||'').startsWith('excluded:')}
function reorderSections(r,from,to,after=false){
 const sections=[...r.sections].filter(activeSection).sort((a,b)=>Number(a.order)-Number(b.order)),source=sections.findIndex(section=>section.id===from);
 if(source<0||from===to)return;const [moved]=sections.splice(source,1),target=sections.findIndex(section=>section.id===to);if(target<0)return;sections.splice(target+(after?1:0),0,moved);
 emit(r,{action:'reorder_sections',...base(sections[0]),sections:sections.map(base)});
}
const ENTRY_TITLE_MATCHES = new WeakMap();
function entryTitleKey(value) {
 return value.normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC').toLocaleLowerCase().trim().replace(/\s+/gu, ' ');
}
function matchingEntryMembers(section, query) {
 const members = section?.entry_members;
 if (!query || !members?.length) return [];
 const previous = ENTRY_TITLE_MATCHES.get(members);
 if (previous?.query === query) return previous.matches;
 const key = entryTitleKey(query);
 const matches = key ? members.filter(member => entryTitleKey(member.title).includes(key)) : [];
 ENTRY_TITLE_MATCHES.set(members, {query, matches});
 return matches;
}
function entryPageAtAnchor(r, anchor) {
 return pageRows(r).find(ref => ref.section.id === anchor.id && ref.section.body_sha256 === anchor.sha
   && ref.page.start <= anchor.offset && anchor.offset < ref.page.end);
}
function selectEntryPage(r, ref) {
 r.pendingEntryFocus = null;
 r.pendingSectionFocus = '';
 r.overviewPendingFocus = null;
 r.initialSourceFocused = true;
 r.lastIncoming = String(r.data.selected_filename || '');
 r.lastFocusNonce = r.data.focus_nonce;
 if (r.mode === 'overview') chooseOverviewPage(r, ref);
 else {
  const fromRun = r.mode === 'run';
  openBookPage(r, ref);
  if (fromRun) sourceDeskNavigate(r, 'whole', ref.section.id);
 }
}
function openEntryMember(r, section, member) {
 const anchor = {id:section.id, sha:section.body_sha256, offset:member.start};
 const ref = entryPageAtAnchor(r, anchor);
 if (ref) selectEntryPage(r, ref);
 else if (r.layoutPending) {
  r.pendingSectionFocus = '';
  r.layoutPrioritySection = section.id;
  r.pendingEntryFocus = anchor;
  r.toast.textContent = 'Fitting the page for ' + member.title + '…';
 }
}
function resolvePendingEntry(r) {
 const pending = r.pendingEntryFocus;
 if (!pending) return false;
 const ref = entryPageAtAnchor(r, pending);
 if (ref) {
  r.layoutPainted = true;
  r.toast.textContent = '';
  selectEntryPage(r, ref);
  return true;
 }
 if (!r.layoutPending || !r.sections.some(section => section.id === pending.id && section.body_sha256 === pending.sha)) r.pendingEntryFocus = null;
 return false;
}
function sourceOutlineParents(section){
 if(section.source_reading_layout!=='publisher-contents')return [];
 return arr(section.source_parent_hierarchy).map(item=>typeof item==='string'?item:item?.title||item?.label||'').map(title=>String(title).trim()).filter(Boolean);
}
function sourceOutlineParentPaths(sections){
 const paths=new Set();
 for(const section of sections){
  if(section.printedHeading)continue;
  const parents=sourceOutlineParents(section);
  for(let depth=1;depth<=parents.length;depth++)paths.add(JSON.stringify(parents.slice(0,depth)));
 }
 return paths;
}
function renderIndex(r){
 const list=r.root.querySelector('.desk-index-list'),mode=r.indexMode||'pages';if(list.dataset.indexMode==='binder')r.binderScrollTop=list.scrollTop;list.dataset.indexMode=mode;list.classList.toggle('binder-tree',mode==='binder');r.root.querySelector('.desk-index').dataset.mode=mode;
 const railModes=r.root.querySelector('.desk-rail-modes');renderSidebarColumnControl(r,railModes);if(!railModes.querySelector('.desk-binder-close')&&r.data.reader_binder_close_html){const holder=el('div');holder.innerHTML=r.data.reader_binder_close_html;const close=holder.firstElementChild;close.id='';close.classList.add('desk-binder-close');close.addEventListener('click',()=>{r.sidebarOpen=false;r.root.classList.add('sidebar-closed');const binder=r.root.querySelector('[data-desk-binder]');binder?.setAttribute('aria-expanded','false');binder?.focus({preventScroll:true});syncSourceRunLayout(r);scheduleSourceRunLayout(r)});railModes.append(close)}
 for(const choice of r.root.querySelectorAll('.desk-rail-modes [data-mode]'))choice.setAttribute('aria-pressed',String(choice.dataset.mode===(r.indexMode||'pages')));
 const query=r.query.trim().toLocaleLowerCase(),sections=r.indexMode==='binder'?[...r.sections].sort((a,b)=>Number(a.order)-Number(b.order)):r.sections;if(mode==='pages'){renderSidebarPages(r,list,query);sourceRunBinderStatus(r);syncSourceNavigationHighlight(r);return}
 disposeVirtualSourceSidebar(r);list.replaceChildren();
 const binder=SHARED_SOURCE_BINDER.prepare(r);
 const parentPaths=sourceOutlineParentPaths(sections);
 const matches=query?new Set(pageRows(r).filter(ref=>matchesPageQuery(ref,query)).map(ref=>ref.section.id)):null;
 let outline=[];
 for(const section of sections){
  const entries = matchingEntryMembers(section, query);
  if(matches&&!matches.has(section.id)&&!entries.length)continue;
  let row;
  if(section.printedHeading){row=printedHeadingBinderRow(r,section)}else if(r.indexMode==='binder'){row=SHARED_SOURCE_BINDER.row(r,section,binder);const existing=row.querySelector('input');if(existing)existing.replaceWith(renderKeepCheck(r,section))}else{
  row=el('div',`desk-index-item${section.id===r.selected?' active':''}${section.include?'':' excluded'}`);row.dataset.section=section.id;
  const check=el('input','desk-stitch-box');check.type='checkbox';check.checked=r.stitch.has(section.id);check.disabled=r.data.disabled||!activeSection(section);check.setAttribute('aria-label',`Select ${section.title} for stitching`);
  check.addEventListener('change',()=>{if(check.checked)r.stitch.add(section.id);else r.stitch.delete(section.id);renderStitch(r)});
  const open=button('',()=>openSection(r,section.id),'desk-section-button');
  if(r.indexMode!=='binder'){const miniature=el('span','desk-miniature');miniature.append(el('b','',section.title),el('i','',previewText(section.pages[0].text).slice(0,430)));open.append(miniature)}
  else open.append(el('span','desk-outline-number',String(section.order).padStart(2,'0')));
  open.append(el('strong','',section.title),el('small','',`${Number(section.word_count).toLocaleString()} words${section.include?'':' · excluded'}`));open.setAttribute('aria-current',section.id===r.selected?'page':'false');
  row.append(check,open);
  }
  row.dataset.section=section.id;
  if(section.source_reading_layout==='publisher-contents'){
   const parents=sourceOutlineParents(section);
   parents.forEach((title,depth)=>{
    if(outline[depth]===title&&parents.slice(0,depth).every((value,i)=>outline[i]===value))return;
    const heading=el('div','source-outline-heading',title);
    heading.setAttribute('role','heading');
    heading.setAttribute('aria-level',String(depth+2));
    heading.style.setProperty('--source-outline-level',String(depth));
    list.append(heading);
   });
   row.style.setProperty('--source-outline-level',String(parents.length));
   row.classList.add('source-outline-reading');
   outline=[...parents,section.title];
   if(!section.printedHeading&&parentPaths.has(JSON.stringify(outline))){
    row.classList.add('source-outline-parent');
    const title=row.querySelector('.binder-draft-open');
    title?.setAttribute('aria-description','Part heading with source text');
   }
  }else if(!section.printedHeading){outline=[]}
  if(r.indexMode==='binder'&&activeSection(section)&&!r.data.disabled){row.draggable=true;row.setAttribute('aria-description','Drag to change chapter reading order');row.addEventListener('dragstart',event=>{r.dragSection=section.id;row.classList.add('dragging');event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',section.id)});row.addEventListener('dragend',()=>{r.dragSection='';row.classList.remove('dragging');for(const item of list.children)item.classList.remove('drop-before','drop-after')});row.addEventListener('dragover',event=>{if(!r.dragSection)return;event.preventDefault();const after=event.clientY>row.getBoundingClientRect().top+row.offsetHeight/2;row.classList.toggle('drop-before',!after);row.classList.toggle('drop-after',after)});row.addEventListener('dragleave',()=>row.classList.remove('drop-before','drop-after'));row.addEventListener('drop',event=>{if(!r.dragSection)return;event.preventDefault();const after=event.clientY>row.getBoundingClientRect().top+row.offsetHeight/2;reorderSections(r,r.dragSection,section.id,after);r.dragSection=''})}
  list.append(row);
  for (const member of entries) {
   const result = button(member.title, () => openEntryMember(r, section, member), 'source-binder-entry');
   result.setAttribute('aria-label', member.title + ' · ' + section.title);
   list.append(result);
  }
 }
 list.scrollTop=r.binderScrollTop||0;sourceRunBinderStatus(r);syncSourceNavigationHighlight(r);
}
function openMiniPage(r,section,pageIndex=0){
 if(!section)return;r.root.querySelector('.desk-mini-pane')?.remove();hideSelection(r);
 const pane=el('aside','desk-mini-pane');pane.setAttribute('aria-label',`Mini page · ${section.title}`);const header=el('header','desk-mini-pane-header');header.append(el('span','',section.title));const close=button('×',()=>pane.remove(),'desk-mini-close');close.setAttribute('aria-label','Close mini page');header.append(close);
 const body=el('div','desk-mini-pane-body source-preview-scroll');body.tabIndex=0;const ref=pageRows(r).find(value=>value.section.id===section.id&&value.index===Math.min(pageIndex,section.pages.length-1));if(ref)body.append(scaledSourcePage(r,ref,'preview'));if(!section.include)body.classList.add('excluded');pane.append(header,body);r.root.append(pane);
 const rootBox=r.root.getBoundingClientRect();pane.style.left=`${Math.max(8,rootBox.width-Math.min(330,rootBox.width*.75)-24)}px`;pane.style.top='58px';
 header.addEventListener('pointerdown',event=>{if(event.target.closest('button'))return;event.preventDefault();const before=pane.getBoundingClientRect(),root=r.root.getBoundingClientRect(),dx=event.clientX-before.left,dy=event.clientY-before.top;header.setPointerCapture(event.pointerId);const move=event=>{pane.style.left=`${Math.max(4,Math.min(root.width-pane.offsetWidth-4,event.clientX-root.left-dx))}px`;pane.style.top=`${Math.max(4,Math.min(root.height-45,event.clientY-root.top-dy))}px`};const up=()=>{header.removeEventListener('pointermove',move);header.removeEventListener('pointerup',up);header.removeEventListener('pointercancel',up)};header.addEventListener('pointermove',move);header.addEventListener('pointerup',up);header.addEventListener('pointercancel',up)});
 close.focus({preventScroll:true});scheduleScaledPapers(r);
}

function openSection(r,identity){
 r.pendingEntryFocus = null;
 const section = r.sections.find(value => value.id === identity);
 const member = matchingEntryMembers(section, r.query)[0];
 if (member) { openEntryMember(r, section, member); return }
 if(r.mode==='run'){r.selected=identity;sourceDeskNavigate(r,'whole',identity);return}const candidates=pageRows(r).filter(value=>value.section.id===identity),ref=candidates.find(value=>matchesPageQuery(value,r.query))||candidates[0];r.layoutPrioritySection=identity;if(ref){if(r.mode==='overview')chooseOverviewPage(r,ref);else{selectSourcePages(r,ref);openBookPage(r,ref)}}else if(r.layoutPending){followSourceNavigation(r);r.pendingSectionFocus=identity;r.selected=identity;r.page=0;if(r.mode==='whole')r.bookVirtual?.reveal?.(`pending:${identity}|0`);r.toast.textContent='Preparing this chapter’s pages…'}}
function renderStitch(r){
 const host=r.root.querySelector('.desk-stitch');if(!host)return;
 const chapters=r.stitch?.size||0,pages=r.overviewSelection?.size||0;
 const count=chapters||pages,showSelection=count>1&&(chapters||(r.pageGroupSelected&&r.mode!=='overview'));
 const dirty=r.mode!=='run'&&r.data.boundaries_locked&&!r.data.disabled;
 host.hidden=!showSelection&&!dirty;host.replaceChildren();if(host.hidden)return;
 host.append(el('span','',dirty?'Chapter choices have changed.':`${count} ${chapters?'chapters':'pages'} selected`));
 const actions=el('div','desk-stitch-actions');
 if(showSelection)actions.append(button('Clear',()=>{clearSourceGroupSelection(r);refreshSourceGroupSelection(r)}),selectedGroupButton(r));
 if(dirty)actions.append(button('Save chapter choices',()=>emit(r,{action:'save_chapter_choices'}),'primary'));
 host.append(actions);
}
function clearSourceGroupSelection(r){
 r.stitch?.clear();
 r.pageGroupSelected=false;
 r.overviewSelection=new Set(r.overviewActiveKey?[r.overviewActiveKey]:[]);
 r.overviewAnchor=r.overviewActiveKey;
}
function syncSourcePageSelection(r){
 for(const key of ['overviewPage','sideVirtualPage']){
  const selector=key==='overviewPage'?'[data-overview-page]':'[data-side-virtual-page]';
  for(const node of r.root.querySelectorAll(selector))setSourcePageSelected(r,node,node.dataset[key],key==='overviewPage');
 }
}
function setSourcePageSelected(r,node,key,overview){
 const selected=Boolean(r.overviewSelection?.has(key))&&(overview||r.pageGroupSelected);
 node.classList.toggle('selected',selected);
 node.setAttribute('aria-pressed',String(selected));
}
function refreshSourceGroupSelection(r){
 renderIndex(r);renderStitch(r);syncSourcePageSelection(r);renderOverviewPreview(r);refreshSectionTools(r);
}
function selectBinderChapter(r,id,{range=false,toggle=false}={}){
 if(r.data.disabled)return;
 const rows=canonicalSourceRows(r);
 const target=rows.findIndex(section=>section.id===id);
 if(target<0)return;
 const anchor=r.binderSelectionAnchor||r.selected;
 const from=rows.findIndex(section=>section.id===anchor);
 r.pageGroupSelected=false;
 r.overviewSelection=new Set();
 r.overviewAnchor='';
 if(range&&from>=0){
  r.stitch=new Set(rows.slice(Math.min(from,target),Math.max(from,target)+1).map(section=>section.id));
 }else{
  if(!r.stitch.size&&from>=0&&anchor!==id)r.stitch.add(anchor);
  if(toggle&&r.stitch.has(id))r.stitch.delete(id);else r.stitch.add(id);
  r.binderSelectionAnchor=id;
 }
 refreshSourceGroupSelection(r);
}
function selectedRange(r){
 const shadow=r.root.getRootNode(),doc=r.root.ownerDocument,view=doc.defaultView;
 const selections=[];try{if(shadow.getSelection)selections.push(shadow.getSelection())}catch(_){}try{selections.push(view.getSelection())}catch(_){}
 for(const selected of selections){if(!selected||selected.isCollapsed)continue;let ranges=[];try{if(selected.rangeCount)ranges.push(selected.getRangeAt(0))}catch(_){}
  try{if(selected.getComposedRanges)ranges.push(...selected.getComposedRanges({shadowRoots:shadow.host?[shadow]:[]}))}catch(_){}
  if(r.root.contains(selected.anchorNode)&&r.root.contains(selected.focusNode)){try{const range=doc.createRange();range.setStart(selected.anchorNode,selected.anchorOffset);range.setEnd(selected.focusNode,selected.focusOffset);if(range.collapsed){range.setStart(selected.focusNode,selected.focusOffset);range.setEnd(selected.anchorNode,selected.anchorOffset)}ranges.push(range)}catch(_){}}
  for(const value of ranges){if(!r.root.contains(value.startContainer)||!r.root.contains(value.endContainer))continue;try{const range=doc.createRange();range.setStart(value.startContainer,value.startOffset);range.setEnd(value.endContainer,value.endOffset);if(!range.collapsed)return range}catch(_){}}
 }return null;
}
function syncCanvasTop(r){const doc=r.root.ownerDocument;let bottom=0;for(const node of doc.querySelectorAll('.st-key-care_study_command,.st-key-care_study_workspace_strip,.st-key-care_workspace_tabs,.st-key-care_study_workspace_tabs,.care-workspace-tabs,.care-tab-strip')){const rect=node.getBoundingClientRect();if(rect.width>0&&rect.height>0&&rect.top<220)bottom=Math.max(bottom,rect.bottom)}if(bottom)doc.documentElement.style.setProperty('--care-source-desk-top',`${Math.ceil(bottom)}px`)}
function selection(r){
 const range=selectedRange(r);if(!range)return hideSelection(r);
 const node=range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement;
 const body=node?.closest?.('.desk-body');if(!body||!r.root.contains(body)||!body.contains(range.endContainer))return hideSelection(r);
 const section=r.sections.find(value=>value.id===body.dataset.section),page=section?.pages[Number(body.dataset.page)];if(!page||section.printedHeading)return hideSelection(r);
 const prefix=document.createRange();prefix.selectNodeContents(body);prefix.setEnd(range.startContainer,range.startOffset);
 const text=range.toString();if(!text.trim())return hideSelection(r);const from=pointLength(prefix.toString()),length=pointLength(text);
 if(pointSlice(page.text,from,from+length)!==text)return hideSelection(r);
 r.selection={...base(section),start:page.start+from,end:page.start+from+length,text};r.contextSection=section;r.contextPage=Number(body.dataset.page);refreshSectionTools(r);
 for(const control of r.tools.querySelectorAll('button')){control.hidden=section.include?['restore_section','edit_source','split_options'].includes(control.dataset.action):!['restore_section','open_mini_page'].includes(control.dataset.action)}
 const box=range.getBoundingClientRect(),width=section.include?350:230,left=Math.max(8,Math.min(window.innerWidth-width-8,box.left+box.width/2-width/2));
 r.tools.style.left=`${left}px`;r.tools.style.top=`${Math.max(8,box.top-49)}px`;r.tools.hidden=r.data.disabled;
}
function sourceText(r,body,section,page,allowEntries=true){
 const text=page.text;
 function raw(parent,value,offset){const virtual={start:offset,end:offset+pointLength(value),text:value};for(const segment of exclusionSegments(virtual,arr(section.excluded_ranges))){if(segment.excluded)parent.append(el('span','desk-faded',segment.text));else parent.append(document.createTextNode(segment.text))}}
 function formatted(parent,value,offset){const pattern=/(<!--[^]*?-->)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)/g;let cursor=0,match;while((match=pattern.exec(value))){raw(parent,value.slice(cursor,match.index),offset+pointLength(value.slice(0,cursor)));if(match[1])parent.append(el('span','desk-source-syntax',match[0]));else{const strong=el('strong'),syntax=el('span','desk-source-syntax',match[0].slice(0,2));strong.append(syntax);raw(strong,match[0].slice(2,-2),offset+pointLength(value.slice(0,match.index))+2);strong.append(el('span','desk-source-syntax',match[0].slice(-2)));parent.append(strong)}cursor=match.index+match[0].length}raw(parent,value.slice(cursor),offset+pointLength(value.slice(0,cursor)))}
 if(allowEntries&&section.source_entries_layout?.length){
  const entries=section.source_entries_layout.filter(([start,,end])=>end>page.start&&start<page.end);
  if(entries.length){
   let cursor=page.start;
   const slice=(from,to)=>pointSlice(text,from-page.start,to-page.start);
   const prose=end=>{
    if(end<=cursor)return;
    const fragment=slice(cursor,end);
    if(fragment.trim())sourceText(r,body,section,{start:cursor,end,text:fragment},false);
    else body.append(el('span','desk-source-syntax',fragment));
   };
   for(const [start,titleEnd,end] of entries){
    const left=Math.max(page.start,start),right=Math.min(page.end,end);
    prose(left);renderSourceEntry(body,slice(left,right),left,start,titleEnd,formatted);cursor=right;
   }
   prose(page.end);return;
  }
 }
 if((r.typography||'original')==='book')return renderSourceBookText(r,body,section,page,formatted);
 const tokens=text.match(/<!--[^]*?-->|[^\r\n]*(?:\r\n|\r|\n|$)/g)||[];let offset=page.start;
 for(const token of tokens){if(!token)continue;if(token.startsWith('<!--')){body.append(el('span','desk-source-syntax',token));offset+=pointLength(token);continue}const heading=token.match(/^(#{1,6}[ \t]+)([^]*)$/);if(heading||section.display_headings?.includes(token.trim())){const prefix=heading?.[1]||'',level=heading?Math.min(3,prefix.trim().length):2,line=el('span','desk-prose-heading desk-prose-h'+level);line.setAttribute('role','heading');line.setAttribute('aria-level',String(level));if(prefix)line.append(el('span','desk-source-syntax',prefix));formatted(line,token.slice(prefix.length),offset+pointLength(prefix));body.append(line)}else{const line=el('span','desk-prose-line');formatted(line,token,offset);body.append(line)}offset+=pointLength(token)}
}
function makeLeaf(r,section,pageIndex,options={}){
 const page=section.pages[pageIndex],leaf=el('article',`desk-leaf${section.include||section.printedHeading?'':' excluded'}`);
 const running=el('div','desk-running');running.append(el('span','',r.data.title||'CARE · Source review'),el('span','',`${String(section.order).padStart(2,'0')}`));leaf.append(running);
 if(pageIndex===0&&!section.printedHeading){leaf.classList.add('desk-chapter-start');leaf.append(el('h4','desk-title',section.title))};const body=el('div','desk-body');body.dataset.section=section.id;body.dataset.page=String(pageIndex);const refs=pageRows(r),global=refs.find(ref=>ref.section.id===section.id&&ref.index===pageIndex);body.setAttribute('aria-label',`Book page ${global?.number||pageIndex+1} of ${refs.length}; chapter page ${pageIndex+1} of ${section.pages.length}, ${section.title}`);
 sourceText(r,body,section,page);
 if(options.interactive!==false||options.splitInteractive){
  body.addEventListener('click',event=>{
   if(!r.splitMode||selectedRange(r))return;
   const line=event.target.closest?.('.desk-prose-line,.desk-prose-heading');
   if(line&&body.contains(line)){event.preventDefault();splitCandidate(r,body,line,section,page,event)}
  });
 }
 leaf.append(body);if(pageIndex===0&&!section.printedHeading&&options.interactive!==false){const ref=pageRows(r).find(value=>value.section.id===section.id&&value.index===pageIndex);if(ref)leaf.append(makeBoundary(r,section,ref))}
 const caption=el('div','desk-page-caption');const sourceLabel=page.source_page_label||'';const origin=el('span','',sourceLabel);origin.title=sourceLabel;caption.append(origin,el('span','',r.layoutPending?`Chapter page ${pageIndex+1} · More book pages are fitting`:`Book page ${global?.number||pageIndex+1} / ${refs.length} · Chapter page ${pageIndex+1} / ${section.pages.length}`));leaf.append(caption);return leaf;
}
function updateSourceLeafLabel(r,leaf,ref){if(!leaf||!ref)return;const total=pageRows(r).length,body=leaf.querySelector('.desk-body'),label=r.layoutPending?`Chapter page ${ref.index+1}, ${ref.section.title}; remaining book pages are fitting`:`Book page ${ref.number} of ${total}; chapter page ${ref.index+1} of ${ref.section.pages.length}, ${ref.section.title}`;if(body?.getAttribute('aria-label')!==label)body?.setAttribute('aria-label',label);const caption=leaf.querySelector('.desk-page-caption')?.lastElementChild,text=r.layoutPending?`Chapter page ${ref.index+1} · More book pages are fitting`:`Book page ${ref.number} / ${total} · Chapter page ${ref.index+1} / ${ref.section.pages.length}`;if(caption&&caption.textContent!==text)caption.textContent=text}
function renderPage(r,host){
 const section=current(r);if(!section){host.append(el('div','desk-empty','No source sections to review.'));return}r.page=Math.min(Math.max(0,r.page),section.pages.length-1);
 const toolbar=el('div','desk-toolbar');toolbar.append(el('span','desk-label',section.printedHeading?'Printed heading':`${section.include?'Included in reading':'Excluded from reading'} · ${Number(section.word_count).toLocaleString()} words`));
 const toggle=button(section.include?'Exclude section':'Restore section',()=>emit(r,{action:section.include?'exclude_section':'restore_section',...base(section)}));toggle.disabled=r.data.disabled||section.printedHeading;if(!section.printedHeading)toolbar.append(toggle);host.append(toolbar,makeLeaf(r,section,r.page));
 const nav=el('nav','desk-navigation');nav.setAttribute('aria-label','Reading pages');const previous=button('‹',()=>turnPage(r,-1));previous.setAttribute('aria-label','Previous reading page');previous.disabled=r.page===0&&r.sections.indexOf(section)===0;
 const next=button('›',()=>turnPage(r,1));next.setAttribute('aria-label','Next reading page');next.disabled=r.page===section.pages.length-1&&r.sections.indexOf(section)===r.sections.length-1;
 const select=el('select');select.setAttribute('aria-label','Choose a reading page');for(let index=0;index<section.pages.length;index++){const option=el('option','',`Reading page ${index+1} of ${section.pages.length}`);option.value=String(index);option.selected=index===r.page;select.append(option)}
 select.addEventListener('change',()=>{r.page=Number(select.value);hideSelection(r);renderContent(r)});nav.append(previous,select,next);host.append(nav,el('p','desk-hint',r.data.disabled?'Source review is read only while this book is running.':'Select a passage to start a chapter here, or leave it out of the reading.'));
}
function sourceBookSlots(r){
 const refs=pageRows(r);if(!r.layoutPending||!r.layoutRawSections)return refs;
 const bySection=new Map();for(const ref of refs){if(!bySection.has(ref.section.id))bySection.set(ref.section.id,[]);bySection.get(ref.section.id).push(ref)}
 const rawById=new Map(r.layoutRawSections.map(section=>[section.id,section])),slots=[];
 for(const section of r.sections){const fitted=bySection.get(section.id)||[],raw=rawById.get(section.id),end=section.source_char_end??raw?.pages?.at(-1)?.end??0,processed=fitted.at(-1)?.page.end||0;let count=fitted.length;if(!section.pagination_complete){const estimate=processed>0?Math.ceil(end/processed*fitted.length):(raw?.pages?.length||1);count=Math.min(50000,Math.max(count+(processed<end?1:0),estimate,1))}slots.push(...fitted);for(let index=fitted.length;index<count;index++)slots.push({key:`pending:${section.id}|${index}`,section,index,pending:true})}
 return slots;
}
// A4 sizes and browser scroll offsets have different pixel precision. Treat a
// position within one CSS pixel of a row boundary as that exact boundary.
function sourceBookSlotIndex(state,top=state.viewport.scrollTop){const step=Math.max(1,state.step),nearest=Math.round(top/step),index=Math.abs(top-nearest*step)<=1?nearest:Math.floor(top/step);return Math.max(0,Math.min(state.slots.length-1,index))}
function sourceNavigationRef(r){if(r.overviewPendingFocus||r.pendingSectionFocus)return null;return r.sourceNavigationKey?pageRows(r).find(ref=>ref.key===r.sourceNavigationKey):null}
function setSourceNavigation(r,ref){if(!ref||ref.pending)return;r.pendingEntryFocus=null;r.sourceNavigationKey=ref.key;r.root.dataset.pageNavigation='explicit';syncSourceNavigationHighlight(r)}
function followSourceNavigation(r){r.sourceNavigationKey='';r.root.dataset.pageNavigation='follow';syncSourceNavigationHighlight(r)}
function syncSourceNavigationHighlight(r){
 const explicit=r.mode==='run'?null:sourceNavigationRef(r);if(r.sourceNavigationKey&&!explicit)r.sourceNavigationKey='';r.root.dataset.pageNavigation=explicit?'explicit':'follow';
 const current=explicit||sourceSidebarFocus(r);for(const card of r.root.querySelectorAll('[data-side-virtual-page]')){const selected=card.dataset.sideVirtualPage===current?.key;card.classList.toggle('active',selected);card.classList.toggle('navigation-selected',Boolean(explicit&&selected));card.setAttribute('aria-current',selected?'page':'false')}
 for(const row of r.root.querySelectorAll('[data-section]')){if(!row.classList.contains('binder-draft')&&!row.classList.contains('desk-index-item'))continue;const selected=row.dataset.section===current?.section.id;row.toggleAttribute('data-source-current',selected);row.classList.toggle('navigation-selected',Boolean(explicit&&selected));row.querySelector('.binder-draft-open')?.setAttribute('aria-current',String(selected))}
 setMinimapMarker(r,'navigation-selected',explicit?.section.id);
}
function focusSourceNavigation(r){r.root.querySelector(r.mode==='overview'?'.source-overview-board':'.desk-continuous,.desk-page-scroll')?.focus({preventScroll:true})}
function sourcePageKeydown(r,event){
 const delta={ArrowLeft:-1,ArrowUp:-1,ArrowRight:1,ArrowDown:1}[event.key];if(!delta||r.mode==='run'||event.altKey||event.metaKey||event.ctrlKey)return false;
 const doc=r.root.ownerDocument,shadow=r.root.getRootNode(),active=event.composedPath?.()[0]||event.target||shadow.activeElement||doc.activeElement;
 if(!active||!r.root.contains(active)||active.isContentEditable||active.closest?.('[contenteditable=true]')||/^(INPUT|SELECT|TEXTAREA|OPTION|SUMMARY)$/.test(active.tagName||''))return false;
 if(active.closest?.('[role=slider],[role=spinbutton],[role=menu],[role=listbox],[role=combobox],.desk-selection-tools,.binder-item-menu,.reader-format,.source-more-menu,.source-group-menu'))return false;
 event.preventDefault();const target=toolbarTarget(r),ref=pageRows(r).find(value=>value.section.id===target.section?.id&&value.index===target.page);if(ref)setSourceNavigation(r,ref);turnPage(r,delta);focusSourceNavigation(r);return true;
}
function disposeVirtualSourceBook(r){r.bookVirtual?.cleanup?.();r.bookVirtual=null}
function renderVirtualBook(r,host){
 disposeVirtualSourceBook(r);
 const viewport=el('div','desk-continuous source-book-scroll');viewport.style.scrollBehavior='auto';viewport.tabIndex=0;viewport.setAttribute('aria-label','Complete source document, continuous pages');
 const wrapper=el('div','source-book-virtual'),topSpacer=el('div','source-book-spacer'),windowHost=el('div','source-book-window'),bottomSpacer=el('div','source-book-spacer');
 topSpacer.setAttribute('aria-hidden','true');bottomSpacer.setAttribute('aria-hidden','true');wrapper.append(topSpacer,windowHost,bottomSpacer);viewport.append(wrapper);host.append(viewport);
 const view=r.root.ownerDocument.defaultView,state={viewport,wrapper,topSpacer,windowHost,bottomSpacer,refs:[],step:0,first:-1,end:-1,frame:null,disposed:false,nodes:new Map(),slots:[]};r.bookVirtual=state;
 function metrics(){const size=r.canonicalPageSize||{width:210*96/25.4,height:297*96/25.4},zoom=(r.zoom||90)/100;return {height:size.height*zoom,step:size.height*zoom+22,zoom}}
 function anchor(){const index=sourceBookSlotIndex(state),ref=state.slots[index];return ref?{key:ref.key,id:ref.section.id,index:ref.index,pending:Boolean(ref.pending),fraction:Math.max(0,(viewport.scrollTop-index*state.step)/Math.max(1,state.step))}:null}
 function currentSlot(){return state.slots[sourceBookSlotIndex(state)]||null}
 function currentRef(){const ref=currentSlot();return ref&&!ref.pending?ref:null}
 function paint(force=false,deferChrome=false){
  if(state.disposed)return;if(r.root.isConnected===false){state.cleanup();return}
  const count=state.slots.length,height=viewport.clientHeight||700,step=Math.max(1,state.step);if(count&&viewport.scrollTop>=count*step)viewport.scrollTop=Math.max(0,count*step-height);
  const visible=Math.max(1,Math.ceil(height/step)),currentIndex=sourceBookSlotIndex(state),first=Math.max(0,currentIndex-2),end=Math.min(count,first+Math.min(12,visible+5));
  topSpacer.style.height=`${first*state.step}px`;bottomSpacer.style.height=`${Math.max(0,(count-end)*state.step)}px`;wrapper.style.minHeight=`${count*state.step}px`;
  const keys=state.slots.slice(first,end).map(ref=>ref.key).join('|');
  if(force||first!==state.first||end!==state.end||keys!==state.keys){
   const next=new Map(),rows=[];for(let index=first;index<end;index++){const ref=state.slots[index];let row=state.nodes.get(ref.key);if(!row){row=el('div','source-book-virtual-row');if(ref.pending){const pending=el('div','source-book-pending');pending.append(el('strong','',ref.section.title),el('span','','Preparing this chapter’s pages…'));pending.style.width=`${(r.canonicalPageSize?.width||210*96/25.4)*(r.zoom||90)/100}px`;pending.style.height=`${state.step-22}px`;row.append(pending)}else{const leaf=makeLeaf(r,ref.section,ref.index);leaf.dataset.bookPage=ref.key;row.append(leaf)}}if(!ref.pending)updateSourceLeafLabel(r,row.querySelector('.desk-leaf'),ref);row.style.height=`${state.step}px`;row.dataset.bookVirtualIndex=String(index);next.set(ref.key,row);rows.push(row)}
   if(typeof windowHost.insertBefore==='function'){const keep=new Set(rows);for(const child of [...windowHost.children])if(!keep.has(child))child.remove();for(let index=0;index<rows.length;index++)if(windowHost.children[index]!==rows[index])windowHost.insertBefore(rows[index],windowHost.children[index]||null)}else windowHost.replaceChildren(...rows);state.nodes=next;state.first=first;state.end=end;state.keys=keys;
  }
  const visibleSlot=state.slots[sourceBookSlotIndex(state)];if(visibleSlot?.pending){r.layoutPrioritySection=visibleSlot.section.id;r.selected=visibleSlot.section.id;r.page=visibleSlot.index}const target=currentRef();if(target){r.selected=target.section.id;r.page=target.index;r.overviewActiveKey=target.key;r.bookAnchorKey=target.key;r.bookStart=state.slots.indexOf(target)}
  if(!deferChrome){syncSourceSidebarFocus(r);syncSourceNavigationHighlight(r);updateBookMinimap(r);scheduleScaledPapers(r)}
 }
 function schedule(){if(state.disposed)return;const step=Math.max(1,state.step),firstVisible=sourceBookSlotIndex(state),lastVisible=Math.min(state.slots.length,Math.ceil((viewport.scrollTop+(viewport.clientHeight||700))/step));if(firstVisible<state.first||lastVisible>state.end){if(state.frame)view.cancelAnimationFrame(state.frame);state.frame=null;paint(false,true)}if(state.frame)return;state.frame=view.requestAnimationFrame(()=>{state.frame=null;paint()})}
 function reveal(key,fraction=0){const index=state.slots.findIndex(ref=>ref.key===key);if(index<0)return false;viewport.scrollTop=Math.max(0,index*state.step+fraction*state.step);state.programmaticTop=viewport.scrollTop;paint();return true}
 function refresh(){
  if(state.disposed)return;const before=anchor(),shape=metrics(),oldStep=state.step;state.refs=pageRows(r);state.slots=sourceBookSlots(r);state.step=shape.step;r.root.style.setProperty('--reader-studio-zoom',String(shape.zoom));
  let anchored=before&&state.slots.findIndex(ref=>ref.key===before.key);if(before&&anchored<0&&before.pending){const chapter=state.slots.map((ref,index)=>({ref,index})).filter(item=>item.ref.section.id===before.id);anchored=chapter[Math.min(before.index,chapter.length-1)]?.index??-1}if(before&&anchored>=0){viewport.scrollTop=anchored*state.step+before.fraction*state.step}else if(!oldStep){const key=r.bookScrollKey||r.bookAnchorKey||r.overviewActiveKey;const index=state.slots.findIndex(ref=>ref.key===key);if(index>=0)viewport.scrollTop=index*state.step}
  for(const [key,row] of state.nodes){row.style.height=`${state.step}px`;const ref=state.slots.find(value=>value.key===key);if(ref&&!ref.pending)updateSourceLeafLabel(r,row.querySelector('.desk-leaf'),ref)}
  paint(oldStep!==state.step);
 }
 function onScroll(){if(r.sourceNavigationKey&&(state.programmaticTop===undefined||Math.abs(viewport.scrollTop-state.programmaticTop)>1))followSourceNavigation(r);schedule()}
 function onUserScroll(){state.programmaticTop=undefined;if(r.sourceNavigationKey)followSourceNavigation(r)}
 function onPagePointer(event){if(event.target?.closest?.('.desk-body,.desk-leaf')&&!event.target?.isContentEditable)viewport.focus({preventScroll:true})}
 function cleanup(){if(state.disposed)return;state.disposed=true;viewport.removeEventListener('scroll',onScroll);viewport.removeEventListener('wheel',onUserScroll);viewport.removeEventListener('touchmove',onUserScroll);viewport.removeEventListener('pointerdown',onPagePointer);view.removeEventListener?.('resize',resize);state.resizeObserver?.disconnect();if(state.frame)view.cancelAnimationFrame(state.frame);state.frame=null}
 function resize(){if(r.zoomPreference==='fit')changeZoom(r,'fit');else refresh()}
 Object.assign(state,{paint,reveal,refresh,cleanup,currentRef,currentSlot,anchor});viewport.addEventListener('scroll',onScroll,{passive:true});viewport.addEventListener('wheel',onUserScroll,{passive:true});viewport.addEventListener('touchmove',onUserScroll,{passive:true});viewport.addEventListener('pointerdown',onPagePointer);view.addEventListener?.('resize',resize);
 if(typeof ResizeObserver==='function'){state.resizeObserver=new ResizeObserver(()=>schedule());state.resizeObserver.observe(viewport)}
 refresh();if(r.restoreBookScrollTop!==undefined){viewport.scrollTop=r.restoreBookScrollTop;delete r.restoreBookScrollTop;paint()}else if(r.bookScrollKey)reveal(r.bookScrollKey,r.bookScrollFraction||0);r.bookScrollKey='';r.bookScrollFraction=0;return state;
}
function renderWhole(r,host){return renderVirtualBook(r,host)}

function turnPage(r,delta){if(r.mode==='run')return;if(r.layoutPending&&!hasVisibleFittedPage(r))return;const target=toolbarTarget(r),refs=pageRows(r),index=refs.findIndex(ref=>ref.section.id===target.section?.id&&ref.index===target.page),next=refs[index+delta];if(!next)return;if(r.mode==='overview')chooseOverviewPage(r,next);else openBookPage(r,next)}
function renderBundle(r,host){
 const bundle=el('div','desk-bundle'),heading=el('div','desk-bundle-heading');heading.append(el('span','desk-kicker','Your reading · section bundle'),el('h4','',r.data.title||'The prepared chapters'),el('p','',`${r.sections.filter(section=>section.include).length} included sections, in reading order. Excluded sheets stay visible and can be restored.`));bundle.append(heading);
 const grid=el('div','desk-bundle-grid');for(const section of [...r.sections].sort((a,b)=>Number(a.order)-Number(b.order))){const card=button('',()=>openSection(r,section.id),`desk-chapter-card${section.include?'':' excluded'}`);card.append(el('span','number',section.include?`SECTION ${String(section.order).padStart(2,'0')}`:'EXCLUDED'),el('strong','',section.title),el('span','excerpt',previewText(section.pages[0].text).slice(0,230)),el('small','',`${Number(section.word_count).toLocaleString()} WORDS · ${section.pages.length} READING PAGES`));grid.append(card)}
 if(!grid.childElementCount)grid.append(el('div','desk-empty','No source sections yet.'));bundle.append(grid);host.append(bundle);
}
// A fitted page is immutable and may appear in many incremental layout snapshots.
const SOURCE_PAGE_SEARCH_TEXT=new WeakMap();
function pageSearchText(page){
 if(!SOURCE_PAGE_SEARCH_TEXT.has(page))SOURCE_PAGE_SEARCH_TEXT.set(page,previewText(page.text).toLocaleLowerCase().replace(/\s+/g,' '));
 return SOURCE_PAGE_SEARCH_TEXT.get(page);
}
function pageRows(r){
 const signature=r.signature||JSON.stringify(r.sections.map(section=>[section.id,section.body_sha256,section.pages?.length]));
 if(r.pageIndexSignature===signature&&r.pageIndex)return r.pageIndex;
 const sourceSignature=JSON.stringify(r.sections.map(section=>[section.id,section.body_sha256]));if(r.pageSourceSignature&&r.pageSourceSignature!==sourceSignature)r.pendingCut=null;r.pageSourceSignature=sourceSignature;
 let number=0;r.pageIndex=r.sections.flatMap(section=>arr(section.pages).map((page,index)=>({key:`${section.id}|${section.body_sha256}|${page.start}`,section,index,number:++number,page,searchText:pageSearchText(page)})));r.pageIndexSignature=signature;
 const valid=new Set(r.pageIndex.map(ref=>ref.key));r.overviewSelection=new Set([...(r.overviewSelection||[])].filter(key=>valid.has(key)));if(!valid.has(r.overviewActiveKey))r.overviewActiveKey=(r.pageIndex.find(ref=>ref.section.include&&previewText(ref.page.text))||r.pageIndex.find(ref=>ref.section.include)||r.pageIndex[0])?.key||'';return r.pageIndex;
}
function adjacentSections(r,section,direction){const rows=canonicalSourceRows(r),index=rows.findIndex(value=>value.id===section.id),other=rows[index+(direction<0?-1:1)];if(!other||!activeSection(section)||!activeSection(other)||!section.include||!other.include)return null;return direction<0?[other,section]:[section,other]}
function pageAction(r,ref,action){
 if(!ref||r.data?.disabled)return null;const fresh=pageRows(r).find(value=>value.key===ref.key);if(!fresh||fresh.section.body_sha256!==ref.section.body_sha256||fresh.page.start!==ref.page.start||fresh.page.end!==ref.page.end||fresh.page.text!==ref.page.text)return null;const {section,page}=fresh;if(section.printedHeading)return null;
 if(action==='restore')return {action:'restore_section',...base(section)};
 if(r.data?.boundaries_locked||!activeSection(section)||!section.include)return null;
 if(action==='split'){if(page.start_boundary_safe===false||page.start<=(section.presentationSpan?.start||0)||!previewText(page.text))return null;return {action:'start_chapter',...base(section),start:page.start,end:page.end,text:page.text,title:`${section.title} · ${ref.number}`}}
 if(action==='exclude'){if(page.start_boundary_safe===false||page.end_boundary_safe===false)return null;const end=section.source_char_end??section.pages[section.pages.length-1]?.end;if(page.start===(section.presentationSpan?.start||0)&&page.end===end)return {action:'exclude_section',...base(section)};return {action:'exclude',...base(section),start:page.start,end:page.end,text:page.text}}
 return null;
}
function setSectionKeep(r,section,keep){if(r.data.disabled||!section||section.printedHeading||Boolean(section.include)===Boolean(keep))return;if(!keep&&!activeSection(section))return;emit(r,{action:keep?'restore_section':'exclude_section',...base(section)})}
function sourcePageLabel(ref){return ref.page.source_page_label||`Reading page ${ref.number}`}
function overviewBatchSize(r){return pageRows(r).length<=120?120:96}
function selectedOverviewPage(r){const refs=pageRows(r),pending=r.overviewPendingFocus;if(pending){const section=r.sections.find(value=>value.id===pending.id);if(!section||(pending.sha&&pending.sha!==section.body_sha256)){r.overviewPendingFocus=null;const fallback=refs.find(value=>value.key===r.overviewActiveKey)||firstIncludedPage(r);if(fallback){r.overviewActiveKey=fallback.key;r.overviewSelection=new Set([fallback.key]);r.selected=fallback.section.id;r.page=fallback.index}return fallback}const index=section?.pagination_complete?Math.min(pending.index,section.pages.length-1):pending.index,ref=refs.find(value=>value.section.id===pending.id&&value.index===index);if(!ref)return null;r.overviewPendingFocus=null;r.overviewActiveKey=ref.key;r.overviewSelection=new Set([ref.key]);r.selected=ref.section.id;r.page=ref.index;return ref}return refs.find(ref=>ref.key===r.overviewActiveKey)||firstIncludedPage(r)}
function selectSourcePages(r,ref,event={}){
 const refs=pageRows(r),position=refs.findIndex(value=>value.key===ref.key);
 if(position<0)return;
 const anchor=refs.findIndex(value=>value.key===r.overviewAnchor);
 const toggle=event.metaKey||event.ctrlKey;
 r.stitch?.clear();
 if(event.shiftKey&&anchor>=0){
  if(!toggle)r.overviewSelection.clear();
  for(const value of refs.slice(Math.min(anchor,position),Math.max(anchor,position)+1))r.overviewSelection.add(value.key);
 }else if(toggle){
  if(r.overviewSelection.has(ref.key))r.overviewSelection.delete(ref.key);else r.overviewSelection.add(ref.key);
  r.overviewAnchor=ref.key;
 }else{
  r.overviewSelection=new Set([ref.key]);
  r.overviewAnchor=ref.key;
 }
 r.pageGroupSelected=Boolean(event.shiftKey||toggle);
}
function chooseOverviewPage(r,ref,event={}){
 const refs=pageRows(r);selectSourcePages(r,ref,event);
 if(r.pendingOverviewCut){r.pendingOverviewCut='';r.overviewVirtual?.paint(true)}
 setSourceNavigation(r,ref);r.overviewPendingFocus=null;r.pendingSectionFocus='';r.sideStart=Math.floor(refs.indexOf(ref)/48)*48;r.overviewActiveKey=ref.key;r.selected=ref.section.id;r.page=ref.index;hideSelection(r);refreshSourceGroupSelection(r);syncBookTabs(r);revealOverviewPage(r,ref.key);syncSourceNavigationHighlight(r);focusSourceNavigation(r);
}
function switchBookView(r,overview,{preserveOverviewZoom=false,redraw=true,layout=r.overviewLayout}={}){
 r.pendingOverviewCut='';
 if(overview)r.overviewLayout=layout==='compact'?'compact':'chapters';
 if(overview){const active=toolbarTarget(r),scroll=r.root.querySelector('.desk-continuous');if(r.mode!=='overview'){r.bookZoom=r.zoom||90;r.bookViewportState={start:r.bookStart||0,count:r.bookCount||12,scrollTop:scroll?.scrollTop||0,anchor:r.bookVirtual?.anchor?.()}}r.mode='overview';r.overviewZoom=preserveOverviewZoom?(r.overviewZoom||25):25;if(active.pending&&active.section){const index=r.bookVirtual?.currentSlot?.()?.index||0;r.overviewPendingFocus={id:active.section.id,index,sha:active.section.body_sha256};r.overviewActiveKey='';r.overviewSelection=new Set();r.overviewEntryKey=`pending:${active.section.id}|${index}`;r.overviewScrollTop=0}else{const ref=pageRows(r).find(value=>value.section.id===active.section?.id&&value.index===active.page)||pageRows(r)[0];if(ref){if(r.overviewEntryKey!==ref.key)r.overviewScrollTop=0;r.overviewEntryKey=ref.key;r.overviewActiveKey=ref.key;if(!r.pageGroupSelected&&!r.stitch?.size)r.overviewSelection=new Set([ref.key]);r.overviewAnchor ||= ref.key;r.overviewStart=Math.floor(pageRows(r).indexOf(ref)/overviewBatchSize(r))*overviewBatchSize(r)}}}
 else{const board=r.root.querySelector('.source-overview-board');if(board)r.overviewScrollTop=board.scrollTop;const ref=selectedOverviewPage(r);r.mode='whole';r.zoom=r.bookZoom||90;if(ref){r.selected=ref.section.id;r.page=ref.index;if(!r.forceBookTarget&&ref.key===r.overviewEntryKey&&r.bookViewportState){r.bookStart=r.bookViewportState.start;r.bookCount=r.bookViewportState.count;r.restoreBookScrollTop=r.bookViewportState.scrollTop;if(r.bookViewportState.anchor){r.bookScrollKey=r.bookViewportState.anchor.key;r.bookScrollFraction=r.bookViewportState.anchor.fraction;delete r.restoreBookScrollTop}}else{r.bookStart=Math.max(0,pageRows(r).indexOf(ref)-1);r.bookCount=12;r.bookScrollKey=ref.key}}else if(r.overviewPendingFocus){const pending=r.overviewPendingFocus;r.selected=pending.id;r.page=pending.index;r.bookScrollKey=`pending:${pending.id}|${pending.index}`;r.layoutPrioritySection=pending.id;delete r.restoreBookScrollTop}}
 r.forceBookTarget=false;r.splitMode=false;r.pendingCut=null;r.root.classList.remove('desk-split-mode');hideSelection(r);if(redraw){renderIndex(r);renderContent(r);renderStitch(r);scheduleSourceViewSave(r)}
}
function applyRequestedSourceView(r){
 const requested=r.data.requested_source_view,nonce=r.data.view_request_nonce;
 if(!['whole','overview'].includes(requested)||typeof nonce!=='string'||!nonce||nonce.length>200)return false;
 const consumed=r.sourceViewRequestNonces||(r.sourceViewRequestNonces=new Set());if(consumed.has(nonce))return false;
 consumed.add(nonce);
 if(r.mode===requested)return false;
 switchBookView(r,requested==='overview',{preserveOverviewZoom:true,redraw:false});return true;
}
const SOURCE_VIEW_STORAGE_PREFIX='care-import-source-view-v1:';
function sourceViewStorageKey(r){const value=r.data?.source_view_state_key;return typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(value)?SOURCE_VIEW_STORAGE_PREFIX+value:''}
function sourceViewNumber(value,min=0,max=100000000){return typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max?value:null}
function sourceViewAnchor(r,ref,fraction=0){return ref?{id:String(ref.section.id).slice(0,4096),sha:String(ref.section.body_sha256).slice(0,200),offset:ref.page.start,index:ref.index,fraction:sourceViewNumber(fraction,0,1)||0}:null}
function saveSourceViewState(r){
 const key=sourceViewStorageKey(r);if(!key||r.mode==='run')return;
 try{if(!r.root.isConnected){if(r.sourceViewLastConnectedState)sessionStorage.setItem(key,JSON.stringify(r.sourceViewLastConnectedState));return}if(r.pendingSourceViewRestore)return;const refs=pageRows(r),target=toolbarTarget(r),selected=refs.find(ref=>ref.section.id===target.section?.id&&ref.index===target.page),list=r.root.querySelector('.desk-index-list'),book=r.bookVirtual?.anchor?.(),overview=r.overviewVirtual?.anchor?.(),overviewRef=overview&&refs.find(ref=>ref.key===overview.key||ref.section.id===overview.id&&ref.index===overview.index);
  const value={version:1,indexMode:r.indexMode==='binder'?'binder':'pages',sidebarOpen:r.sidebarOpen!==false,query:String(r.query||'').slice(0,500),binderScrollTop:sourceViewNumber((r.indexMode==='binder'?list?.scrollTop:r.binderScrollTop)||0)||0,sidebarScrollTop:sourceViewNumber(list?.scrollTop||0)||0,mode:['whole','overview','page'].includes(r.mode)?r.mode:'whole',focusNonce:r.lastFocusNonce,overviewLayout:r.overviewLayout,zoom:sourceViewNumber(r.zoom,30,160)||90,bookZoom:sourceViewNumber(r.bookZoom,30,160)||90,overviewZoom:sourceViewNumber(r.overviewZoom,15,50)||25,selected:sourceViewAnchor(r,selected,book?.fraction),overviewAnchor:sourceViewAnchor(r,overviewRef,overview?.fraction),overviewScrollTop:sourceViewNumber(r.overviewVirtual?.board?.scrollTop||r.overviewScrollTop||0)||0};
  if(!value.selected)return;r.sourceViewLastConnectedState=value;sessionStorage.setItem(key,JSON.stringify(value));
 }catch(_){}
}
function scheduleSourceViewSave(r){if(!sourceViewStorageKey(r)||!r.root.isConnected||r.viewStateSaveFrame)return;const view=r.root.ownerDocument.defaultView;r.viewStateSaveFrame=view.requestAnimationFrame(()=>{r.viewStateSaveFrame=null;if(r.root.isConnected)saveSourceViewState(r)})}
function restoreSourceViewState(r,rawSections,{fromRun=false}={}){
 if(r.data.view==='run')return false;
 if(!fromRun&&(r.sourceViewStateChecked||r.signature!==undefined))return false;r.sourceViewStateChecked=true;
 const key=sourceViewStorageKey(r);if(!key)return false;
 const nonce=r.data.view_request_nonce,requested=nonce&&['whole','overview'].includes(r.data.requested_source_view);
 try{const text=sessionStorage.getItem(key);if(!text||text.length>6000)return false;const saved=JSON.parse(text);if(saved?.version!==1)return false;
  const focus=String(r.data.focus_nonce||'');
  if(!requested&&focus&&!focus.startsWith('open:')&&focus!==saved.focusNonce)return false;
  const anchor=saved.selected;let section=anchor&&rawSections.find(value=>value.id===anchor.id&&value.body_sha256===anchor.sha);
  if(section?.presentationSpan&&anchor.offset<section.presentationSpan.start)section=rawSections.find(value=>value.printedHeading&&value.id==='printed-heading:'+section.id);
  const end=section?.presentationSpan?.end??section?.pages?.at(-1)?.end??0;
  if(!section||sourceViewNumber(anchor.offset,section.presentationSpan?.start||0,end)===null)return false;
  for(const [field,min,max]of [['zoom',30,160],['bookZoom',30,160],['overviewZoom',15,50]]){const value=sourceViewNumber(saved[field],min,max);if(value!==null)r[field]=value}r.zoomPreference=String(r.zoom||90);if(typeof saved.sidebarOpen==='boolean'){r.sidebarOpen=saved.sidebarOpen;r.root.classList.toggle('sidebar-closed',!r.sidebarOpen)}
  r.indexMode=saved.indexMode==='binder'?'binder':'pages';r.overviewLayout=saved.overviewLayout==='compact'?'compact':'chapters';r.query=typeof saved.query==='string'?saved.query.slice(0,500):'';const search=r.root.querySelector('.desk-search');if(search)search.value=r.query;
  r.binderScrollTop=sourceViewNumber(saved.binderScrollTop)||0;r.restoredSidebarScrollTop=sourceViewNumber(saved.sidebarScrollTop)||0;r.selected=section.id;r.page=0;r.initialSourceFocused=true;r.lastIncoming=String(r.data.selected_filename||'');r.lastFocusNonce=r.data.focus_nonce;
  r.restoredSourceAnchor={id:section.id,sha:section.body_sha256,offset:anchor.offset};r.layoutPrioritySection=section.id;r.pendingSourceViewRestore=saved;return true;
 }catch(_){return false}
}
function restoreSourceViewViewport(r){
 const saved=r.pendingSourceViewRestore;if(!saved)return;const selected=selectedOverviewPage(r)||pageRows(r).find(ref=>ref.section.id===r.selected&&ref.index===r.page);if(!selected)return;
 r.bookScrollKey=selected.key;r.bookScrollFraction=sourceViewNumber(saved.selected?.fraction,0,1)||0;
 if(r.mode==='overview'&&saved.mode==='overview'){const anchor=saved.overviewAnchor,ref=anchor&&pageRows(r).find(value=>value.section.id===anchor.id&&value.section.body_sha256===anchor.sha&&value.page.start<=anchor.offset&&(value.page.end>anchor.offset||value.page.start===value.page.end));if(ref){r.overviewEntryKey=selected.key;r.overviewViewportAnchor={key:ref.key,id:ref.section.id,index:ref.index,fraction:sourceViewNumber(anchor.fraction,0,1)||0,entryKey:selected.key};r.overviewScrollTop=Math.max(1,sourceViewNumber(saved.overviewScrollTop)||0)}}
 r.pendingSourceViewRestore=null;r.restoredSourceAnchor=null;
}
function restoreSourceSidebarScroll(r){const value=r.restoredSidebarScrollTop;if(value===undefined||r.layoutPending&&!hasVisibleFittedPage(r))return;const list=r.root.querySelector('.desk-index-list');if(list&&r.indexMode==='pages'){list.scrollTop=value;r.sideVirtual?.paint?.(true)}r.restoredSidebarScrollTop=undefined}
function openBookPage(r,ref){if(!ref||ref.pending)return;setSourceNavigation(r,ref);r.forceBookTarget=true;r.overviewActiveKey=ref.key;r.bookZoom=r.bookZoom||r.zoom||90;switchBookView(r,false);syncSourceNavigationHighlight(r);focusSourceNavigation(r)}
function runPageAction(r,ref,action){const event=pageAction(r,ref,action);if(!event){r.toast.textContent=r.data.boundaries_locked?'Save your chapter choices before changing a text boundary.':action==='split'?'This page already begins a chapter.':'This source page is read only.';return}emit(r,event)}
function groupPageSection(r,ref,direction,boundary=false){if(!ref||r.data.disabled||r.data.boundaries_locked)return;const sections=adjacentSections(r,ref.section,direction);if(!sections)return;emit(r,{action:'merge_sections',...base(sections[0]),sections:sections.map(base),...(boundary?{title:sections[0].title}:{})})}
function recordedHierarchy(section){const value=section.source_parent_hierarchy||section.parent_hierarchy||section.parent_chapter||section.volume_label;if(Array.isArray(value))return value.map(item=>typeof item==='string'?item:item?.title||item?.label||'').filter(Boolean).join(' / ');return typeof value==='string'?value:''}
function selectedPageSpan(r){
 if(r.stitch?.size)return null;
 const refs=pageRows(r);let selected;
 if(r.mode==='overview'||r.pageGroupSelected){selected=refs.filter(ref=>r.overviewSelection?.has(ref.key));if(!selected.length&&!r.pageGroupSelected){const active=selectedOverviewPage(r);selected=active?[active]:[]}}
 else{const target=toolbarTarget(r),ref=refs.find(value=>value.section.id===target.section?.id&&value.index===target.page);selected=ref?[ref]:[]}
 if(!selected.length)return null;const section=selected[0].section;if(!activeSection(section)||!section.include||selected.some(ref=>ref.section.id!==section.id||ref.section.body_sha256!==section.body_sha256))return null;
 for(let index=1;index<selected.length;index++)if(selected[index-1].page.end!==selected[index].page.start)return null;
 if(selected[0].page.start_boundary_safe===false||selected[selected.length-1].page.end_boundary_safe===false)return null;return {section,refs:selected,start:selected[0].page.start,end:selected[selected.length-1].page.end,text:selected.map(ref=>ref.page.text).join('')};
}
function groupSelectedPages(r){const span=selectedPageSpan(r);if(!span||r.data.disabled||r.data.boundaries_locked)return;const first=span.refs[0].number,last=span.refs[span.refs.length-1].number;emit(r,{action:'group_pages',...base(span.section),start:span.start,end:span.end,text:span.text,title:`${span.section.title} · ${first===last?'page '+first:'pages '+first+'–'+last}`})}
function selectedPageGroupButton(r){
 const choice=button('Make selected pages a chapter',()=>groupSelectedPages(r));
 choice.dataset.groupSelection='pages';syncGroupSelectionButton(r,choice);return choice;
}
function renderKeepCheck(r,section){if(section.printedHeading)return sectionReadOnlyCheck(section);if(r.data.view==='run'||['ready','running'].includes(r.data.run_context?.stage)){const mark=el('span','source-inclusion-marker',section.include?'✓':'–');mark.setAttribute('role','img');mark.setAttribute('aria-label',section.include?'Included in this run':'Excluded from this run');return mark}const input=el('input','source-keep-check');input.type='checkbox';input.checked=Boolean(section.include);input.disabled=Boolean(r.data.disabled);input.title=`${section.include?'Exclude':'Restore'} ${section.title}`;input.setAttribute('aria-label',`Keep ${section.title} in the reading`);input.addEventListener('change',()=>setSectionKeep(r,section,input.checked));return input}
function pageMiniature(r,ref,cls=''){const paper=scaledSourcePage(r,ref,'thumbnail');if(cls)paper.classList.add(cls);return paper}
function matchesPageQuery(ref,query){const text=String(query||'').trim().toLocaleLowerCase().replace(/\s+/g,' ');if(!text)return true;const number=text.match(/^(?:page\s*)?(\d+)$/);if(number)return ref.number===Number(number[1]);
 const entries = matchingEntryMembers(ref.section, text);
 if (entries.length) return entries.some(member => ref.page.start <= member.start && member.start < ref.page.end) || ref.searchText.includes(text);
 return `${ref.section.title} ${recordedHierarchy(ref.section)} ${ref.section.source_entry||''} ${ref.page.source_page_label||''}`.toLocaleLowerCase().includes(text)||ref.searchText.includes(text)}
function disposeVirtualSourceSidebar(r) {
  if(r.sideVirtual&&!r.sideVirtual.disposed){const state=r.sideVirtual;r.sideViewportState={query:state.query,scrollTop:state.list.scrollTop,focusKey:state.focusKey,rows:state.rows,starts:state.starts}}
  r.sideVirtual?.cleanup?.();
  r.sideVirtual = null;
}

function sourceSidebarFocus(r) {
  const explicit=sourceNavigationRef(r);if(explicit)return explicit;if(r.mode==='whole'&&r.bookVirtual?.currentSlot?.()?.pending)return;
  const refs=pageRows(r);
  return (r.mode==='overview'&&refs.find(ref=>ref.key===r.overviewActiveKey))
    ||refs.find(ref=>ref.section.id===r.selected&&ref.index===r.page)
    ||firstIncludedPage(r);
}

function syncSourceSidebarFocus(r) {
  if((r.indexMode||'pages')!=='pages'||!r.sideVirtual||r.sideVirtual.disposed)return;
  r.sideVirtual.syncFocus(sourceSidebarFocus(r)?.key||'');
}

function sidebarColumnCount(r){if(r.sideColumns!==1&&r.sideColumns!==2){try{r.sideColumns=localStorage.getItem('care-import-sidebar-columns-v1')==='1'?1:2}catch(_){r.sideColumns=2}}return r.sideColumns}
function renderSidebarColumnControl(r,rail){
 let control=rail.querySelector('.desk-side-columns');if(!control){control=button('',()=>{r.sideColumns=sidebarColumnCount(r)===2?1:2;try{localStorage.setItem('care-import-sidebar-columns-v1',String(r.sideColumns))}catch(_){}renderIndex(r);const state=r.sideVirtual;if(state){state.reveal(sourceSidebarFocus(r)?.key||'');state.paint()}});control.className='desk-side-columns';rail.append(control)}
 const columns=sidebarColumnCount(r);control.hidden=(r.indexMode||'pages')!=='pages';control.title=columns===2?'Show one larger page per row':'Show two pages per row';control.setAttribute('aria-label',control.title);control.setAttribute('aria-pressed',String(columns===1));control.dataset.columns=String(columns);control.innerHTML=`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="${columns===1?6:3}" y="4" width="${columns===1?12:7}" height="16" rx="1.2"/>${columns===2?'<rect x="14" y="4" width="7" height="16" rx="1.2"/>':''}</svg>`;
}

function renderVirtualSidebarPages(r, list, query = '') {
  if((r.indexMode||'pages')!=='pages')return;
  const view = r.root.ownerDocument.defaultView;
  const normalizedQuery = String(query || '').trim().toLocaleLowerCase();
  const pageIndex = pageRows(r);
  const refs = pageIndex.filter(ref => matchesPageQuery(ref, normalizedQuery));
  const returning = !r.sideVirtual;
  const previous = r.sideVirtual || r.sideViewportState;
  const style = view.getComputedStyle?.(list);
  const padding = (parseFloat(style?.paddingLeft || 0) || 0) + (parseFloat(style?.paddingRight || 0) || 0);
  const availableWidth = Math.max(140, (list.clientWidth || (previous?.width ? previous.width + padding : 240)) - padding);
  const width = Math.round(availableWidth);
  const columns=sidebarColumnCount(r);
  const signature = `${r.pageIndexSignature || r.signature || ''}|${normalizedQuery}|${width}|${columns}`;
  const focusRef = sourceSidebarFocus(r);
  const focusKey = focusRef?.key || '';
  const becameVisible = Boolean(previous && previous.viewportHeight <= 0 && list.clientHeight > 0);

  const intact = !previous?.disposed && previous?.list === list && previous.wrapper.parentNode === list;
  if (intact && previous.signature === signature && previous.pageIndex === pageIndex) {
    previous.syncFocus(focusKey);
    if(becameVisible)previous.reveal(focusKey);
    previous.viewportHeight=list.clientHeight;
    previous.paint();
    return;
  }

  const savedTop = previous && previous.query === normalizedQuery
    ? previous.scrollTop || 0 : normalizedQuery ? 0 : list.scrollTop || 0;
  const oldFocus = previous?.focusKey || '';
  previous?.cleanup?.();
  list.replaceChildren();

  const gap = 8;
  const cardWidth = (width - gap * (columns - 1)) / columns;
  const paperWidth = Math.max(50, cardWidth - 10);
  const paperHeight = paperWidth * 297 / 210;
  const pageRowHeight = Math.ceil(paperHeight + 34);
  const headerHeight = 44;
  const rows = [], starts = [0], pageRowByKey = new Map();
  for (let index = 0; index < refs.length;) {
    const section = refs[index].section;
    const group = [];
    while (index < refs.length && refs[index].section.id === section.id) group.push(refs[index++]);
    rows.push({kind:'header', section, height:headerHeight});
    starts.push(starts.at(-1) + headerHeight);
    for (let offset = 0; offset < group.length; offset += columns) {
      const pair = group.slice(offset, offset + columns), rowIndex = rows.length;
      rows.push({kind:'pages', section, refs:pair, height:pageRowHeight});
      starts.push(starts.at(-1) + pageRowHeight);
      for (const ref of pair) pageRowByKey.set(ref.key, rowIndex);
    }
  }

  const wrapper = el('div', 'source-side-virtual');
  wrapper.dataset.columns=String(columns);
  wrapper.setAttribute('aria-label', 'Source pages, continuous thumbnail list');
  const topSpacer = el('div', 'source-side-virtual-spacer');
  const windowHost = el('div', 'source-side-virtual-window');
  const bottomSpacer = el('div', 'source-side-virtual-spacer');
  topSpacer.setAttribute('aria-hidden', 'true');
  bottomSpacer.setAttribute('aria-hidden', 'true');
  wrapper.append(topSpacer, windowHost, bottomSpacer);
  if(!refs.length){const status=el('p','source-sidebar-status',normalizedQuery?'No matching pages.':r.layoutPending?'Preparing page thumbnails…':'No source pages.');status.setAttribute('role','status');wrapper.append(status)}
  list.append(wrapper);
  const state = {
    signature, query:normalizedQuery, list, wrapper, width, pageIndex, columns, nodes:new Map(),
    rows, starts, pageRowByKey, scrollTop:savedTop, focusKey, viewportHeight:list.clientHeight, first:-1, end:-1,
    frame:null, disposed:false, resizeObserver:null, connectedObserver:null,
  };
  r.sideVirtual = state;
  r.sideViewportState = null;

  function rowAt(y) {
    let low = 0, high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >>> 1;
      if (starts[middle] <= y) low = middle; else high = middle - 1;
    }
    return Math.min(rows.length, low);
  }

  function active(ref) {
    return ref.key === state.focusKey;
  }

  function makeRow(model) {
    if (model.kind === 'header') {
      const header = el('div', `source-side-virtual-header${model.section.include || model.section.printedHeading ? '' : ' excluded'}`);
      header.dataset.section=model.section.id;
      header.style.height = `${model.height}px`;
      header.append(renderKeepCheck(r, model.section), el('strong', '', model.section.title));
      header.title = recordedHierarchy(model.section) || model.section.title;
      return header;
    }
    const row = el('div', `source-side-virtual-row${model.section.include || model.section.printedHeading ? '' : ' excluded'}`);
    row.style.height = `${model.height}px`;
    row.style.gridTemplateColumns=`repeat(${columns},minmax(0,1fr))`;
    for (const ref of model.refs) {
      const card = button('', event => {
        if(r.mode==='run'){r.selected=ref.section.id;r.page=ref.index;sourceDeskNavigate(r,'whole',ref.section.id)}else if (r.mode === 'overview') chooseOverviewPage(r, ref, event);
        else{selectSourcePages(r,ref,event);openBookPage(r,ref)}
      }, 'source-side-virtual-card');
      card.dataset.sideVirtualPage = ref.key;
      card.classList.toggle('active', active(ref));
      card.setAttribute('aria-current', active(ref) ? 'page' : 'false');
      setSourcePageSelected(r,card,ref.key,false);
      card.setAttribute('aria-label', `${ref.section.title}, reading page ${ref.number}`);
      card.title = `${ref.section.title} · ${sourcePageLabel(ref)}`;
      const paper = scaledSourcePage(r, ref, 'thumbnail', {width:paperWidth});
      card.append(paper, el('small', '', `${ref.number} · ${ref.page.source_page_label || 'Reading page'}`));
      row.append(card);
    }
    return row;
  }

  function paint(force = false) {
    if (state.disposed) return;
    if(r.sideVirtual!==state||(r.indexMode||'pages')!=='pages'||wrapper.parentNode!==list){state.cleanup();return}
    if (r.root.isConnected === false) { state.cleanup(); return; }
    const height = list.clientHeight || 650;
    const maximumTop=Math.max(0,starts.at(-1)-height);
    if(list.scrollTop>maximumTop)list.scrollTop=maximumTop;
    state.scrollTop = list.scrollTop;
    const overscan = pageRowHeight * 2;
    const first = Math.max(0, rowAt(Math.max(0, list.scrollTop - overscan)));
    let end = Math.min(rows.length, rowAt(list.scrollTop + height + overscan) + 1);
    // A very tall window still has a hard bound on live canonical page DOM.
    let cards = 0;
    for (let index = first; index < end; index++) {
      cards += rows[index].kind === 'pages' ? rows[index].refs.length : 0;
      if (cards > 40) { end = index; break; }
    }
    if (first !== state.first || end !== state.end || force) {
      state.first = first; state.end = end;
      topSpacer.style.height = `${starts[first] || 0}px`;
      bottomSpacer.style.height = `${Math.max(0, starts.at(-1) - (starts[end] || 0))}px`;
      for(const [index,node] of state.nodes)if(index<first||index>=end){node.remove();state.nodes.delete(index)}
      const ordered=[];
      for (let index = first; index < end; index++) {
        const model = rows[index];
        let node=state.nodes.get(index);
        if(!node){node=makeRow(model);state.nodes.set(index,node)}
        ordered.push(node);
      }
      // Native reconciliation leaves overlapping sheets connected; scrolling
      // never detaches and repaints every visible canonical page.
      if(typeof windowHost.insertBefore==='function'){
        for(let index=0;index<ordered.length;index++)if(windowHost.children[index]!==ordered[index])windowHost.insertBefore(ordered[index],windowHost.children[index]||null);
      }else if(ordered.some((node,index)=>windowHost.children[index]!==node)||windowHost.children.length!==ordered.length)windowHost.replaceChildren(...ordered);
      sourceRunBinderStatus(r);syncSourceNavigationHighlight(r);scheduleScaledPapers(r);
    }
  }

  function reveal(key) {
    const row = pageRowByKey.get(key);
    if (row === undefined) return;
    const top = starts[row], bottom = starts[row + 1], height = list.clientHeight || 650;
    if (top < list.scrollTop || bottom > list.scrollTop + height) {
      list.scrollTop = Math.max(0, top - Math.max(0, (height - pageRowHeight) / 2));
      state.scrollTop = list.scrollTop;
    }
  }

  function syncFocus(key) {
    if(state.disposed)return;if(key===state.focusKey){syncSourceNavigationHighlight(r);return;}
    state.focusKey=key;
    reveal(key);
    paint();
    for(const card of windowHost.querySelectorAll('[data-side-virtual-page]')){
      const selected=card.dataset.sideVirtualPage===key;
      card.classList.toggle('active',selected);
      card.setAttribute('aria-current',selected?'page':'false');
    }syncSourceNavigationHighlight(r);
  }

  function schedule() {
    if (state.disposed) return;
    state.scrollTop = list.scrollTop;
    const visibleFirst=rowAt(list.scrollTop),visibleEnd=Math.min(rows.length,rowAt(list.scrollTop+(list.clientHeight||650))+1);
    // A scrollbar jump can outrun a busy animation frame. Fill that newly
    // exposed window immediately, using already scaled, clipped papers.
    if(visibleFirst<state.first||visibleEnd>state.end)paint();
    if (state.frame !== null) return;
    state.frame = view.requestAnimationFrame(() => { state.frame = null; paint(); });
  }

  function resize() {
    if (state.disposed) return;
    if((r.indexMode||'pages')!=='pages'){state.cleanup();return}
    if (r.root.isConnected === false) { state.cleanup(); return; }
    const nextStyle = view.getComputedStyle?.(list);
    const nextPadding = (parseFloat(nextStyle?.paddingLeft || 0) || 0) + (parseFloat(nextStyle?.paddingRight || 0) || 0);
    const nextWidth = Math.round(Math.max(140, (list.clientWidth || width) - nextPadding));
    if (nextWidth !== width) renderVirtualSidebarPages(r, list, query);
    else {
      const nextHeight=list.clientHeight;
      if(state.viewportHeight<=0&&nextHeight>0)reveal(sourceSidebarFocus(r)?.key||'');
      state.viewportHeight=nextHeight;
      schedule();
    }
  }

  state.paint = paint;
  state.reveal = reveal;
  state.syncFocus = syncFocus;
  state.cleanup = () => {
    if (state.disposed) return;
    state.disposed = true;
    if (state.frame !== null) view.cancelAnimationFrame?.(state.frame);
    state.resizeObserver?.disconnect();
    state.connectedObserver?.disconnect();
    list.removeEventListener('scroll', schedule);
    view.removeEventListener('resize', resize);
  };
  list.addEventListener('scroll', schedule, {passive:true});
  view.addEventListener('resize', resize);
  if (view.ResizeObserver) {
    state.resizeObserver = new view.ResizeObserver(resize);
    state.resizeObserver.observe(list);
  }
  // Detect removal of the app's component host without polling or timers.
  if (view.MutationObserver && r.root.ownerDocument.documentElement) {
    state.connectedObserver = new view.MutationObserver(() => {
      if (r.root.isConnected === false) state.cleanup();
    });
    state.connectedObserver.observe(r.root.ownerDocument.documentElement, {childList:true, subtree:true});
  }
  let anchoredTop=savedTop;if(previous&&previous.query===normalizedQuery&&previous.rows&&previous.starts){let oldRow=0;while(oldRow+1<previous.starts.length&&previous.starts[oldRow+1]<=savedTop)oldRow++;const old=previous.rows[oldRow],ref=old?.refs?.find(value=>pageRowByKey.has(value.key));if(ref)anchoredTop=starts[pageRowByKey.get(ref.key)]+Math.max(0,savedTop-previous.starts[oldRow])}const maximumTop = Math.max(0, starts.at(-1) - (list.clientHeight || 650));
  list.scrollTop = Math.min(anchoredTop, maximumTop);
  if (returning || becameVisible || normalizedQuery !== previous?.query || focusKey !== oldFocus) reveal(focusKey);
  paint(true);
}
function renderSidebarPages(r,list,query){renderVirtualSidebarPages(r,list,query)}

function renderOverview(r,host){return renderVirtualOverview(r,host)}
function renderOverviewPreview(r){
 const host=r.root.querySelector('.source-overview-preview');if(!host)return;
 r.pendingCut=null;host.replaceChildren();const ref=selectedOverviewPage(r);if(!ref){const pending=r.overviewPendingFocus,section=pending&&r.sections.find(value=>value.id===pending.id);host.append(el('p','desk-empty',pending?`Preparing chapter page ${pending.index+1}${section?' · '+section.title:''}…`:'Choose a source page.'));return}
 const head=el('header','source-preview-head');
 const pageLocation=button(r.layoutPending?`Chapter page ${ref.index+1} · fitting remaining pages`:`Book page ${ref.number} of ${pageRows(r).length} · Chapter page ${ref.index+1} of ${ref.section.pages.length}`,()=>revealOverviewPage(r,ref.key),'source-preview-location');
 pageLocation.title='Show the selected page in the overview';head.append(pageLocation);const navigation=el('div','source-preview-navigation'),position=pageRows(r).indexOf(ref);const previous=button('‹',()=>{const target=pageRows(r)[position-1];if(target)chooseOverviewPage(r,target)});previous.disabled=position===0;previous.setAttribute('aria-label','Previous source page');const next=button('›',()=>{const target=pageRows(r)[position+1];if(target)chooseOverviewPage(r,target)});next.disabled=position===pageRows(r).length-1;next.setAttribute('aria-label','Next source page');navigation.append(previous,next,overviewPreviewExpandControl(r));head.append(navigation);host.append(head,el('strong','source-preview-title',ref.section.title),el('span','source-preview-reference',sourcePageLabel(ref)));
 const viewport=el('div','source-preview-scroll');viewport.tabIndex=0;viewport.append(scaledSourcePage(r,ref,'preview',{splitInteractive:true}));host.append(viewport);
 if(ref.section.printedHeading||r.data.published_source){
  const actions=el('div','source-preview-actions');if(ref.section.printedHeading)actions.append(el('span','','Printed heading'));actions.append(button('Open in Book',()=>openBookPage(r,ref),'primary'));host.append(actions);syncSourcePreviewFormatControls(r);scheduleScaledPapers(r);return;
 }
 const tools=el('div','source-preview-actions');const split=button(splitLabel(r,ref),()=>chooseSplit(r,ref,{beforePage:true}));split.disabled=!canSplit(r,ref);split.title=r.data.boundaries_locked?'Save chapter choices first':split.textContent;
 const group=el('details','source-group-menu');const groupLabel=el('summary','','Group chapters');group.append(groupLabel);const groupOptions=el('div','source-group-options');groupOptions.append(selectedChapterGroupButton(r),selectedPageGroupButton(r));for(const [direction,label] of [[-1,'Join whole chapter with previous'],[1,'Join whole chapter with next']]){const option=button(label,()=>groupPageSection(r,ref,direction));option.disabled=r.data.disabled||r.data.boundaries_locked||!adjacentSections(r,ref.section,direction);groupOptions.append(option)}group.append(groupOptions);
 const exclude=button(ref.section.include?'Exclude page':'Restore chapter',()=>runPageAction(r,ref,ref.section.include?'exclude':'restore'));exclude.disabled=!pageAction(r,ref,ref.section.include?'exclude':'restore');const open=button('Open in Book',()=>openBookPage(r,ref),'primary');tools.append(split,group,exclude,open);host.append(tools);
 const chapters=r.stitch?.size||0,selected=chapters||r.overviewSelection?.size||0;
 if(selected>1){const selection=el('div','source-multi-actions');selection.append(el('span','',`${selected} ${chapters?'chapters':'pages'} selected`),selectedGroupButton(r));host.append(selection)}
 syncSourcePreviewFormatControls(r);scheduleScaledPapers(r);
}
function selectedChapterGroup(r){
 let selected;
 if(r.stitch?.size)selected=r.stitch;
 else if((r.mode==='overview'||r.pageGroupSelected)&&r.overviewSelection?.size>1){
  selected=new Set(pageRows(r).filter(ref=>r.overviewSelection.has(ref.key)).map(ref=>ref.section.id));
 }else return null;
 if(selected.size<2)return null;
 const rows=canonicalSourceRows(r),first=rows.findIndex(section=>selected.has(section.id));
 if(first<0)return null;
 const range=rows.slice(first,first+selected.size);
 return range.length===selected.size&&range.every(section=>selected.has(section.id)&&activeSection(section)&&section.include)?range:null;
}
function selectedChapterGroupButton(r){
 const choice=button('Join selected whole chapters',()=>{
  const current=selectedChapterGroup(r);if(current&&!r.data.disabled&&!r.data.boundaries_locked)emit(r,{action:'merge_sections',...base(current[0]),sections:current.map(base)});
 });
 choice.dataset.groupSelection='chapters';syncGroupSelectionButton(r,choice);return choice;
}
function selectedGroupButton(r){
 const chapters=new Set(pageRows(r).filter(ref=>r.overviewSelection?.has(ref.key)).map(ref=>ref.section.id));
 return r.stitch?.size||chapters.size>1?selectedChapterGroupButton(r):selectedPageGroupButton(r);
}
function syncGroupSelectionButton(r,choice){
 const locked=r.data.disabled||r.data.boundaries_locked;
 if(choice.dataset.groupSelection==='chapters'){
  const sections=selectedChapterGroup(r);
  choice.disabled=locked||!sections;
  choice.textContent=sections?`Join ${sections.length} selected chapters`:'Join selected whole chapters';
  choice.title='Select adjacent included chapters or pages from those chapters.';
 }else{
  const span=selectedPageSpan(r);
  const whole=span&&span.start===(span.section.presentationSpan?.start||0)
   &&span.end===(span.section.source_char_end??span.section.pages.at(-1)?.end)
   &&span.section.pagination_complete!==false;
  choice.disabled=locked||!span||whole;
  choice.textContent=whole?'These pages already form a chapter':'Make selected pages a chapter';
  choice.title='Select contiguous pages in a single chapter.';
 }
 if(r.data.boundaries_locked)choice.title='Save chapter choices first';
}
function makeBoundary(r,section,ref){const boundary=el('div','source-chapter-boundary');boundary.append(el('span','',`Chapter starts · ${section.title}`));const previous=adjacentSections(r,section,-1);if(previous){const remove=button('×',()=>groupPageSection(r,ref,-1,true));remove.title='Remove this boundary and group with the previous chapter';remove.setAttribute('aria-label',`Remove chapter boundary before ${section.title}`);remove.disabled=r.data.disabled||r.data.boundaries_locked;boundary.append(remove)}return boundary}
function canSplit(r,ref){return !r.data.disabled&&!r.data.boundaries_locked&&ref&&activeSection(ref.section)&&ref.section.include}
function splitLabel(r,ref){
 if(r.pendingOverviewCut&&r.pendingOverviewCut===ref?.key)return 'Split here';
 return pageAction(r,ref,'split')?'Split before':'Split between words…';
}
function chooseSplit(r,ref,{beforePage=false}={}){
 if(!canSplit(r,ref))return;
 const boundary=beforePage&&r.mode==='overview'&&pageAction(r,ref,'split');
 if(boundary){
  if(r.splitMode)setSourceSplitMode(r,false);
  const confirmed=r.pendingOverviewCut===ref.key;
  r.pendingOverviewCut=confirmed?'':ref.key;
  r.overviewVirtual?.paint(true);renderOverviewPreview(r);refreshSectionTools(r);
  if(confirmed)emit(r,boundary);
  return;
 }
 if(r.mode==='overview'&&!r.splitMode&&!r.root.querySelector('.source-overview-preview')?.getClientRects().length){
  openBookPage(r,ref);
 }
 setSourceSplitMode(r,!r.splitMode);
}
function clearPendingSourceCut(r){
 r.pendingCut=null;
 r.root.querySelector('.source-pending-cut')?.remove();
 r.root.querySelector('.source-preview-cut-controls')?.remove();
}
function setSourceSplitMode(r,enabled){
 r.splitMode=enabled;
 r.root.classList.toggle('desk-split-mode',enabled);
 clearPendingSourceCut(r);
 r.toast.textContent=enabled?(r.mode==='overview'?'Click between words in the page preview.':'Click between words where the next chapter should start.'):'';
 refreshSectionTools(r);
}
function splitWordStarts(text){
 return Array.from(text.matchAll(/<!--[^]*?-->|[\p{L}\p{M}\p{N}_’'-]+/gu))
  .filter(match=>!match[0].startsWith('<!--')).map(match=>match.index);
}
function splitPointAtClick(line,event){
 const doc=line.ownerDocument,root=line.getRootNode(),text=line.textContent,starts=splitWordStarts(text);
 if(!starts.length)return null;
 const {clientX:x,clientY:y}=event;
 const position=doc.caretPositionFromPoint?.(x,y,root.host?{shadowRoots:[root]}:undefined);
 const native=doc.caretRangeFromPoint?.(x,y);
 const node=position?.offsetNode||native?.startContainer,offset=position?.offset??native?.startOffset;
 const range=doc.createRange();
 let target;
 if(node&&line.contains(node)){
  range.selectNodeContents(line);range.setEnd(node,offset);
  const clicked=range.toString().length;
  target=starts.reduce((nearest,start)=>Math.abs(start-clicked)<Math.abs(nearest-clicked)?start:nearest);
 }
 // WebKit may return the shadow host. Resolve visible word starts in the
 // clicked text block so a split still works at the same position.
 const walker=doc.createTreeWalker(line,4);
 let current,startIndex=0,nearest=null,distance=Infinity;
 while((current=walker.nextNode())){
  const endIndex=startIndex+current.length;
  if(!current.parentElement.closest('.desk-source-syntax')){
   for(const start of target===undefined?starts:[target]){
    if(start<startIndex||start>=endIndex)continue;
    range.setStart(current,start-startIndex);range.collapse(true);
    let rect=range.getBoundingClientRect();
    if(!rect.height){
     const unit=start-startIndex;
     range.setEnd(current,unit+(current.data.codePointAt(unit)>0xffff?2:1));
     rect=range.getBoundingClientRect();
    }
    if(!rect.height)continue;
    const vertical=Math.max(rect.top-y,0,y-rect.bottom);
    const score=vertical*4+Math.abs(rect.left-x);
    if(score<distance){nearest={offset:pointLength(text.slice(0,start)),rect};distance=score}
   }
  }
  if(target!==undefined&&nearest)break;
  startIndex=endIndex;
 }
 return nearest;
}
function splitCandidate(r,body,line,section,page,event){
 if(!r.splitMode||!canSplit(r,{section}))return;
 const point=splitPointAtClick(line,event);
 if(!point)return;
 const prefix=body.ownerDocument.createRange();prefix.selectNodeContents(body);prefix.setEndBefore(line);
 const start=page.start+pointLength(prefix.toString())+point.offset;
 const tail=pointSlice(page.text,start-page.start,page.end-page.start);
 const text=page.end_boundary_safe===false?tail.replace(/[\p{L}\p{N}\p{M}_’'-]+$/u,''):tail;
 if(start<=(section.presentationSpan?.start||0)||!previewText(text)||(start===page.start&&page.start_boundary_safe===false)){
  r.toast.textContent='This is already the start of a chapter. Choose a later word.';return;
 }
 const leaf=body.closest('.desk-leaf'),preview=leaf.closest('.source-overview-preview'),box=leaf.getBoundingClientRect(),scale=box.width/(leaf.offsetWidth||box.width)||1;
 const candidate={action:'start_chapter',...base(section),start,end:start+pointLength(text),text};
 clearPendingSourceCut(r);r.pendingCut=candidate;
 const marker=el('div','source-pending-cut');
 marker.style.top=`${Math.max(0,(point.rect.top-box.top)/scale)}px`;
 const caret=el('span','source-cut-caret');caret.style.left=`${(point.rect.left-box.left)/scale}px`;caret.style.height=`${point.rect.height/scale}px`;caret.setAttribute('aria-hidden','true');
 const confirm=button('Split here',()=>{setSourceSplitMode(r,false);emit(r,candidate)},'primary');
 const cancel=button('×',()=>clearPendingSourceCut(r));cancel.setAttribute('aria-label','Cancel chapter boundary');
 marker.append(caret);leaf.append(marker);
 if(preview){
  const controls=el('div','source-preview-cut-controls');controls.append(confirm,cancel);preview.append(controls);
 }else marker.append(confirm,cancel);
}
function paperToneControls(r,format){const host=format?.querySelector('.reader-format-options');if(!host)return;const tones=el('div','source-paper-tones');tones.setAttribute('role','group');tones.setAttribute('aria-label','Paper tone');for(const [tone,label] of [['neutral','Neutral'],['warm','Warm'],['rich','Rich']]){const choice=button('',()=>{r.paperTone=tone;r.root.dataset.paperTone=tone;r.root.ownerDocument.documentElement.dataset.paperTone=tone;try{localStorage.setItem('care-import-paper-tone-v1',tone)}catch(_){}scheduleScaledPapers(r);for(const node of tones.children)node.setAttribute('aria-pressed',String(node.dataset.paperTone===tone))},'source-paper-tone');choice.dataset.paperTone=tone;choice.title=label;choice.setAttribute('aria-label',`${label} paper`);choice.setAttribute('aria-pressed',String((r.paperTone||'warm')===tone));tones.append(choice)}host.append(tones)}
const BOOK_STRUCTURE_OPTIONS=[
 ['named-entries','Spells, hymns and other entries…','Preview one section per recognised spell, hymn, prayer, recipe or similar entry'],
 ['entry-groups','Group entries…','Preview grouping neighbouring entries by printed section or count'],
 ['original-sections','Original book sections…','Preview the book’s original section divisions'],
 ['care-sections','Book sections for CARE…','Preview publisher chapters, reading sizes and coverage']
];
function entryStructureButton(r,menu,[mode,label,description]){
 const choice=button(label,()=>{menu.open=false;emit(r,{action:'entry_structure',mode})});
 choice.dataset.entryStructure=mode;
 choice.title=description;
 return choice;
}
function sourceEntryStructureControls(r,format){
 const host=format?.querySelector('.reader-format-options');
 if(!host||r.data.disabled)return;
 const group=el('div','source-entry-structure-controls');
 group.setAttribute('role','group');group.setAttribute('aria-label','Chapter structure');
 group.append(el('span','source-format-label','Chapter structure'));
 const choices=[
  ['auto','Automatic…','Preview the chapter structure CARE detects in this book'],
  ['recipes','Recipes…','Preview one chapter per recipe'],
  ...BOOK_STRUCTURE_OPTIONS,
  ['named','Custom entry headings…','Split using a heading word printed in this edition'],
  ['short','Short entries…','Preview numbered entries, complete paragraphs or individual lines']
 ];
 for(const option of choices)group.append(entryStructureButton(r,format,option));
 host.append(group);
}
function currentSourceView(r){return r.mode!=='overview'?'book':r.overviewLayout==='compact'?'compact':'overview'}
function syncBookTabs(r){for(const node of r.root.querySelectorAll('[data-book-view]'))node.setAttribute('aria-selected',String(node.dataset.bookView===currentSourceView(r)))}
const SOURCE_A4_LAYOUT_VERSION='source-a4-canonical/3';
const SOURCE_A4_CACHE=new Map();
const SOURCE_A4_STORAGE_KEY='care-import-a4-offsets-v2';
function layoutHash(value){let hash=2166136261;for(let index=0;index<value.length;index++){hash^=value.charCodeAt(index);hash=Math.imul(hash,16777619)}return (hash>>>0).toString(16)}
function readA4OffsetCache(){try{const value=JSON.parse(sessionStorage.getItem(SOURCE_A4_STORAGE_KEY)||'[]');return Array.isArray(value)?value.slice(-256):[]}catch(_){return []}}
function saveA4OffsetCache(pending){
 if(!pending.size)return;
 try{
  const entries=new Map(readA4OffsetCache());
  for(const [key,offsets] of pending){entries.delete(key);entries.set(key,offsets)}
  const latest=[...entries].slice(-256);
  let text=JSON.stringify(latest);
  while(text.length>700000&&latest.length>1){latest.shift();text=JSON.stringify(latest)}
  sessionStorage.setItem(SOURCE_A4_STORAGE_KEY,text);
 }catch(_){}finally{pending.clear()}
}
function hasIncludedPageText(section,page){return Boolean(section.include)&&exclusionSegments(page,arr(section.excluded_ranges)).some(segment=>!segment.excluded&&previewText(segment.text))}
function firstIncludedPage(r){const refs=pageRows(r),kept=refs.find(ref=>hasIncludedPageText(ref.section,ref.page));if(kept)return kept;if(r.layoutPending&&r.sections.some(section=>section.include&&section.pagination_complete!==true))return;return refs.find(ref=>ref.section.include)||refs[0]}
function captureSourceAnchor(r){try{const target=toolbarTarget(r),section=target.section,page=section?.pages?.[target.page];return section&&page?{id:section.id,sha:section.body_sha256,offset:page.start}:null}catch(_){return null}}
function focusMeasuredAnchor(r,anchor){const refs=pageRows(r);let ref=anchor&&refs.find(value=>value.section.id===anchor.id&&value.section.body_sha256===anchor.sha&&value.page.start<=anchor.offset&&(value.page.end>anchor.offset||value.page.start===value.page.end));if(!ref)ref=firstIncludedPage(r);if(!ref)return;if(r.sourceNavigationKey&&r.sourceNavigationKey!==ref.key)followSourceNavigation(r);r.selected=ref.section.id;r.page=ref.index;r.overviewActiveKey=ref.key;r.overviewSelection=new Set([ref.key]);r.overviewStart=Math.floor(refs.indexOf(ref)/overviewBatchSize(r))*overviewBatchSize(r);r.sideStart=Math.floor(refs.indexOf(ref)/48)*48;r.bookStart=refs.indexOf(ref);r.bookCount=12;r.bookScrollKey=ref.key;delete r.restoreBookScrollTop}
function applyIncomingSourceFocus(r){const incoming=String(r.data.selected_filename||''),nonce=r.data.focus_nonce,changed=incoming&&(incoming!==r.lastIncoming||(nonce&&nonce!==r.lastFocusNonce));if(changed){const section=r.sections.find(value=>value.id===incoming)||r.sections.find(value=>activeSection(value)&&value.filename===incoming)||r.sections.find(value=>value.filename===incoming);if(!section||!section.pages.length)return;const kept=section.pages.find(value=>hasIncludedPageText(section,value));if(section.include&&!kept&&r.layoutPending&&section.pagination_complete!==true)return;const page=kept||section.pages.find(value=>previewText(value.text))||section.pages[0];focusMeasuredAnchor(r,{id:section.id,sha:section.body_sha256,offset:page.start});r.lastIncoming=incoming;r.lastFocusNonce=nonce;r.initialSourceFocused=true}else if(!r.initialSourceFocused){const ref=firstIncludedPage(r);if(ref){focusMeasuredAnchor(r,{id:ref.section.id,sha:ref.section.body_sha256,offset:ref.page.start});r.initialSourceFocused=true}}}
function makeCanonicalMeasurer(r){
 const probe=el('article','desk-leaf source-measure-page'),body=el('div','desk-body'),caption=el('div','desk-page-caption');caption.append(el('span','','Source PDF 1000–1001'),el('span','','Book page 10000 / 10000 · Chapter page 10000 / 10000'));probe.append(body,caption);r.root.append(probe);
 const view=r.root.ownerDocument.defaultView,style=view.getComputedStyle(body),paper=view.getComputedStyle(probe),sample=el('span','source-measure-glyph','AaMm Ww 0123456789 λογος');body.append(sample);const glyph=sample.getBoundingClientRect(),variants=[];
 for(const size of [1,2,3]){const heading=el('span',`desk-prose-heading desk-prose-h${size}${r.typography==='book'?' desk-book-heading':''}`,'Heading');body.append(heading);const value=view.getComputedStyle(heading);variants.push([value.fontFamily,value.fontSize,value.lineHeight,value.marginBlockStart,value.marginBlockEnd]);heading.remove()}
 const paragraph=el('span','desk-prose-line desk-book-paragraph','A paragraph');paragraph.dataset.indent='true';body.append(paragraph);const paragraphStyle=view.getComputedStyle(paragraph);variants.push([paragraphStyle.fontFamily,paragraphStyle.fontSize,paragraphStyle.lineHeight,paragraphStyle.whiteSpace,paragraphStyle.textIndent,paragraphStyle.marginBlockStart,paragraphStyle.marginBlockEnd]);paragraph.remove();
 const strong=el('strong','','AaMm');body.append(strong);const bold=view.getComputedStyle(strong);variants.push([bold.fontFamily,bold.fontSize,bold.fontWeight,bold.lineHeight]);strong.remove();
 const signature=layoutHash(JSON.stringify([SOURCE_A4_LAYOUT_VERSION,SOURCE_TYPOGRAPHY_VERSION,r.typography||'original',sourceText.toString(),sourceBookBlocks.toString(),renderSourceBookText.toString(),style.fontFamily,style.fontSize,style.lineHeight,style.letterSpacing,style.tabSize,style.wordBreak,style.overflowWrap,probe.clientWidth,probe.clientHeight,body.clientWidth,body.clientHeight,paper.paddingTop,paper.paddingRight,paper.paddingBottom,paper.paddingLeft,glyph.width,glyph.height,variants]));body.replaceChildren();const width=probe.offsetWidth,height=probe.offsetHeight;
 if(width<700||height<1000||body.clientHeight<200){probe.remove();throw new Error('The source page geometry is not available yet. Reopen this source to fit its pages.')}
 r.canonicalPageSize={width,height};return {signature,width,height,font:style.font||`${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,fit(section,text,start,end){body.replaceChildren();sourceText(r,body,section,{text,start,end});return body.scrollHeight<=body.clientHeight+1&&body.scrollWidth<=body.clientWidth+1},remove(){probe.remove()}};
}
function updateLayoutStatus(r){const text=r.root.querySelector('[data-source-layout-progress]');if(text){const done=!r.layoutPending&&!r.layoutError;text.hidden=done;text.textContent=done?'':r.layoutError||`${r.layoutCompletedSections||0} of ${r.layoutTotalSections||0} ${r.layoutRawSections?.some(section=>section.printedHeading)?'sections':'chapters'} · ${r.layoutFittedPages||0} pages fitted`;}const meter=r.root.querySelector('[data-source-layout-meter]');if(meter){meter.max=Math.max(1,r.layoutTotalSections||1);meter.value=r.layoutCompletedSections||0}}
function renderLayoutStatus(r,host){const note=el('section','source-layout-progress');note.setAttribute('role','status');note.append(el('strong','',r.layoutError?'Page layout needs attention':'Fitting source pages'),el('p','',r.layoutError?'Your preserved source has not been changed.':'Using the book’s type and A4 size. Book, Overview and preview will use the same fitted pages.'));const text=el('span');text.dataset.sourceLayoutProgress='';const meter=el('progress');meter.dataset.sourceLayoutMeter='';note.append(text,meter);if(r.layoutError){const retry=button('Retry page layout',()=>{r.layoutInputSignature='';syncSourceLayout(r,r.layoutRawSections);render(r)});note.append(retry)}host.append(note);updateLayoutStatus(r)}
function hasVisibleFittedPage(r){const refs=pageRows(r);if(r.layoutPending&&!r.layoutPainted){const incoming=r.restoredSourceAnchor?.id||String(r.data.selected_filename||''),requested=r.sections.find(section=>section.id===incoming)||r.sections.find(section=>section.filename===incoming);if(requested)return refs.some(ref=>ref.section.id===requested.id&&(requested.include?hasIncludedPageText(requested,ref.page):previewText(ref.page.text)));if(r.sections.some(section=>section.include))return refs.some(ref=>hasIncludedPageText(ref.section,ref.page))}return refs.some(ref=>previewText(ref.page.text))||(!r.layoutPending&&refs.length>0)}
function publishFittedPages(r,anchor,redraw=false){
 const oldAnchor=captureSourceAnchor(r);
 r.sections=r.layoutRawSections.map(section=>({...section,pages:r.layoutPages.get(sourceLayoutKey(section))||[],source_char_end:r.layoutSourceEnds.get(sourceLayoutKey(section)),pagination_complete:r.layoutCompletedHashes.has(sourceLayoutKey(section))}));r.pageIndexSignature='';r.pageIndex=null;
 if(resolvePendingEntry(r))return;
 if(!hasVisibleFittedPage(r))return;
 if(!r.layoutPainted){const relevant=anchor&&r.sections.some(section=>section.id===anchor.id&&section.body_sha256===anchor.sha);if(relevant&&!pageRows(r).some(ref=>ref.section.id===anchor.id&&ref.page.start<=anchor.offset&&ref.page.end>anchor.offset))return;focusMeasuredAnchor(r,anchor);applyIncomingSourceFocus(r);restoreSourceViewViewport(r);r.layoutPainted=true;render(r);return}
 const waiting=r.pendingSectionFocus&&pageRows(r).find(ref=>ref.section.id===r.pendingSectionFocus);if(waiting){r.pendingSectionFocus='';r.bookScrollKey=waiting.key;r.selected=waiting.section.id;r.page=waiting.index;r.overviewActiveKey=waiting.key}
 if(r.mode==='whole'&&r.bookVirtual){r.bookVirtual.refresh();if(r.bookScrollKey){r.bookVirtual.reveal(r.bookScrollKey);r.bookScrollKey=''}if(redraw){renderIndex(r);for(const row of r.bookVirtual.nodes.values()){const key=row.querySelector('[data-book-page]')?.dataset.bookPage,ref=pageRows(r).find(value=>value.key===key);if(ref)updateSourceLeafLabel(r,row.querySelector('.desk-leaf'),ref)}}updateLayoutStatus(r);return}
 if(r.mode==='overview'&&r.overviewVirtual){r.overviewVirtual.refresh();if(redraw)renderIndex(r);updateLayoutStatus(r);return}
 if(redraw){render(r);if(oldAnchor&&!r.sections.some(section=>section.id===r.selected))focusMeasuredAnchor(r,oldAnchor)}else updateLayoutStatus(r);
}
function syncSourceLayout(r,rawSections){
 const input=JSON.stringify([r.typography||'original',rawSections.map(section=>[section.id,sourceLayoutKey(section)])]);r.layoutRawSections=rawSections;
 if(r.layoutInputSignature===input){if(r.layoutPages)r.sections=rawSections.map(section=>({...section,pages:r.layoutPages.get(sourceLayoutKey(section))||[],source_char_end:r.layoutSourceEnds.get(sourceLayoutKey(section)),pagination_complete:r.layoutCompletedHashes.has(sourceLayoutKey(section))}));return Boolean(r.layoutPending)}
 const anchor=r.restoredSourceAnchor||captureSourceAnchor(r);r.layoutInputSignature=input;r.layoutPending=true;r.layoutPainted=false;r.layoutError='';r.layoutCompletedSections=0;r.layoutFittedPages=0;r.layoutTotalSections=rawSections.length;r.layoutPages=new Map();r.layoutSourceEnds=new Map(rawSections.map(section=>[sourceLayoutKey(section),section.presentationSpan?.end??section.pages.at(-1)?.end??0]));r.layoutCompletedHashes=new Set();r.sections=rawSections.map(section=>({...section,pages:[]}));r.pageIndexSignature='';r.pageIndex=null;const generation=(r.layoutGeneration||0)+1;r.layoutGeneration=generation;const cancelled=()=>r.layoutGeneration!==generation||!r.root.isConnected;
 r.layoutPromise=(async()=>{let measurer,warm;const jobs=[];try{
  warm=makeCanonicalMeasurer(r);try{if(r.root.ownerDocument.fonts?.load)await r.root.ownerDocument.fonts.load(warm.font,'AaMm Ww 0123456789 λογος')}catch(_){}if(r.root.ownerDocument.fonts?.ready)await r.root.ownerDocument.fonts.ready;warm.remove();warm=null;if(cancelled())return;
  if(typeof createMeasuredSourceIterator!=='function')throw new Error('The measured-page helper could not be loaded. Reopen this source to retry.');
  measurer=makeCanonicalMeasurer(r);
  const persisted=new Map(readA4OffsetCache()),pendingOffsets=new Map(),pendingJobs=new Map(),occurrences=new Map();
  const sectionById=new Map(rawSections.map(section=>[section.id,section]));
  const incoming=String(r.data.selected_filename||'');
  function priority(section){
   const owner=section.printedHeading?sectionById.get(section.ownerId):section;
   return owner.id===incoming||activeSection(owner)&&owner.filename===incoming?2:owner.include?1:0;
  }
  const ordered=[...rawSections].sort((a,b)=>priority(b)-priority(a));
  for(const section of ordered){
   const key=sourceLayoutKey(section);
   occurrences.set(key,(occurrences.get(key)||0)+1);
  }
  for(const section of ordered){
   const sourceKey=sourceLayoutKey(section);
   if(r.layoutPages.has(sourceKey))continue;
   const body=section.pages.map(page=>page.text).join(''),key=`${sourceKey}:${measurer.signature}`;
   let pages=SOURCE_A4_CACHE.get(key);
   if(!pages&&persisted.has(key)){
    try{pages=pagesFromMeasuredOffsets(body,persisted.get(key),section.presentationSpan)}catch(_){pages=null}
   }
   const job={section,body,key,sourceKey,pages:pages||[],iterator:null};
   jobs.push(job);r.layoutPages.set(sourceKey,job.pages);
   if(pages){
    r.layoutCompletedHashes.add(sourceKey);r.layoutCompletedSections+=occurrences.get(sourceKey);r.layoutFittedPages+=pages.length;
   }else pendingJobs.set(sourceKey,job);
  }
  publishFittedPages(r,anchor);
  let publishedPages=r.layoutFittedPages,lastPublish=Date.now();
  // Fitting thousands of single-page entries should repaint the book in batches.
  // An explicitly opened section and the first readable page still publish immediately.
  const publishEvery=Math.max(12,Math.ceil(rawSections.length/48));
  while(pendingJobs.size){
   if(cancelled())return;
   const began=Date.now();
   let advanced=0;
   do{
    const wanted=sectionById.get(r.pendingSectionFocus||r.layoutPrioritySection);
    const job=(wanted&&pendingJobs.get(sourceLayoutKey(wanted)))||pendingJobs.values().next().value;
    if(!job.iterator)job.iterator=createMeasuredSourceIterator(job.body,(text,start,end)=>measurer.fit(job.section,text,start,end),{...job.section.presentationSpan,keepTogether:job.section.source_entries_layout,cancelled});
    const next=job.iterator.next();
    if(next.done){
     pendingJobs.delete(job.sourceKey);job.iterator=null;r.layoutCompletedHashes.add(job.sourceKey);
     r.layoutCompletedSections+=occurrences.get(job.sourceKey);SOURCE_A4_CACHE.set(job.key,job.pages);
     while(SOURCE_A4_CACHE.size>256)SOURCE_A4_CACHE.delete(SOURCE_A4_CACHE.keys().next().value);
     pendingOffsets.set(job.key,job.pages.map(page=>page.end));
     if(pendingOffsets.size>=48)saveA4OffsetCache(pendingOffsets);
    }else{
     job.pages.push(next.value);r.layoutFittedPages++;advanced++;
    }
    if(!r.layoutPainted||r.pendingSectionFocus===job.section.id||r.pendingEntryFocus?.id===job.section.id||
       r.layoutFittedPages-publishedPages>=publishEvery||
       (r.layoutFittedPages>publishedPages&&Date.now()-lastPublish>=200)){
     publishFittedPages(r,anchor);publishedPages=r.layoutFittedPages;lastPublish=Date.now();
    }
   }while(pendingJobs.size&&advanced<4&&Date.now()-began<10&&!cancelled());
   updateLayoutStatus(r);
   if(pendingJobs.size)await new Promise(resolve=>setTimeout(resolve,0));
  }
  saveA4OffsetCache(pendingOffsets);
  if(cancelled())return;r.layoutPending=false;publishFittedPages(r,anchor,true);applyIncomingSourceFocus(r);scheduleScaledPapers(r);
 }catch(error){if(cancelled()||error?.name==='AbortError')return;r.layoutError=String(error?.message||error);r.layoutPending=true;if(!hasVisibleFittedPage(r))renderContent(r);else updateLayoutStatus(r)}finally{for(const job of jobs)job.iterator?.return?.();warm?.remove();measurer?.remove()}})();return true;
}

function scheduleScaledPapers(r){if(r.scaleFrame)return;const view=r.root.ownerDocument.defaultView;r.scaleFrame=view.requestAnimationFrame(()=>{r.scaleFrame=null;if(r.root.isConnected)fitScaledPapers(r)})}
function fitScaledPapers(r){const size=r.canonicalPageSize||{width:210*96/25.4,height:297*96/25.4};for(const frame of r.root.querySelectorAll('[data-scaled-source-page]')){const stage=frame.querySelector('.source-paper-stage');if(!stage)continue;let width=frame.clientWidth,height=Infinity;if(frame.dataset.scaledSourcePage==='preview'){const viewport=frame.closest('.source-preview-scroll');if(!viewport)continue;const style=r.root.ownerDocument.defaultView.getComputedStyle(viewport);width=viewport.clientWidth-parseFloat(style.paddingLeft||0)-parseFloat(style.paddingRight||0);height=viewport.clientHeight-parseFloat(style.paddingTop||0)-parseFloat(style.paddingBottom||0)}if(width<=0||height<=0)continue;const scale=Math.min(width/size.width,height/size.height);stage.style.transform=`scale(${scale})`;frame.style.height=`${size.height*scale}px`;if(frame.dataset.scaledSourcePage==='preview')frame.style.width=`${size.width*scale}px`}}
function scaledSourcePage(r,ref,kind='thumbnail',options={}){const frame=el('span',`source-scaled-paper${kind==='preview'?' source-preview-paper':''}`);frame.dataset.scaledSourcePage=kind;frame.setAttribute('aria-hidden',kind==='thumbnail'?'true':'false');frame.style.overflow='hidden';frame.style.isolation='isolate';const stage=el('span','source-paper-stage');stage.style.transform='scale(0)';const width=Number(options.width),size=r.canonicalPageSize||{width:210*96/25.4,height:297*96/25.4};if(Number.isFinite(width)&&width>0){const scale=width/size.width;frame.style.width=`${width}px`;frame.style.height=`${size.height*scale}px`;stage.style.transform=`scale(${scale})`}stage.append(makeLeaf(r,ref.section,ref.index,{interactive:false,splitInteractive:options.splitInteractive}));frame.append(stage);scheduleScaledPapers(r);return frame}

function changeZoom(r,value){
 if(r.mode==='run'){r.runZoom=Math.max(80,Math.min(110,Number(value)||100));if(typeof rememberSourceRunZoom==='function')rememberSourceRunZoom(r);r.root.ownerDocument.documentElement.style.setProperty('--care-source-run-scale',String(r.runZoom/100));const readout=r.root.querySelector('[data-zoom-percent]');if(readout)readout.textContent=`${r.runZoom}%`;return}
 if(r.mode==='overview'){r.overviewZoom=Math.max(15,Math.min(50,Number(value)||25));r.root.style.setProperty('--overview-page-width',`${240*r.overviewZoom/100}px`);const readout=r.root.querySelector('[data-zoom-percent]');if(readout)readout.textContent=`${r.overviewZoom}%`;r.overviewVirtual?.refresh?.();scheduleScaledPapers(r);return}
 if(value==='fit'){const viewport=r.root.querySelector('.desk-page-scroll,.desk-continuous'),style=viewport&&getComputedStyle(viewport),width=viewport?viewport.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight):794,height=viewport?viewport.clientHeight-parseFloat(style.paddingTop)-12:1123;r.zoom=Math.max(30,Math.min(100,Math.floor(Math.min(width/794,height/1123)*100)));r.zoomPreference='fit'}
 else{r.zoom=Math.max(70,Math.min(160,Math.round(Number(value||90)/10)*10));r.zoomPreference=String(r.zoom)}
 r.bookZoom=r.zoom;r.root.style.setProperty('--reader-studio-zoom',String(r.zoom/100));try{localStorage.setItem('care-writing-zoom',r.zoomPreference)}catch(_){}const control=r.root.querySelector('[data-zoom-percent]');if(control){control.textContent=`${r.zoom}%`;control.closest('summary')?.setAttribute('aria-label',`Document zoom ${r.zoom}%. Choose a zoom level`)}
 for(const choice of r.root.querySelectorAll('[data-zoom-level]'))choice.setAttribute('aria-pressed',String(choice.dataset.zoomLevel===r.zoomPreference));r.bookVirtual?.refresh?.();
}
function toolbarTarget(r){
 const pageFor=(section,value)=>Math.max(0,Math.min(Number.isInteger(Number(value))?Number(value):0,Math.max(0,(section.pages?.length||1)-1)));
 if(r.selection?.text&&r.contextSection){const section=r.sections.find(value=>value.id===r.contextSection.id);if(section&&(!r.selection.body_sha256||section.body_sha256===r.selection.body_sha256))return {section,page:pageFor(section,r.contextPage)}}
 const explicit=sourceNavigationRef(r);if(explicit&&r.mode!=='run')return {section:explicit.section,page:explicit.index};
 if(r.mode==='overview'){const ref=selectedOverviewPage(r);if(ref)return {section:ref.section,page:ref.index};if(r.overviewPendingFocus)return {section:r.sections.find(value=>value.id===r.overviewPendingFocus.id),page:-1,pending:true}}
 if(r.mode==='whole'){
  const slot=r.bookVirtual?.currentSlot?.();if(slot?.pending)return {section:slot.section,page:-1,pending:true};const visible=r.bookVirtual?.currentRef?.();if(visible)return {section:visible.section,page:visible.index};
  const viewport=r.root?.querySelector?.('.desk-continuous'),bounds=viewport?.getBoundingClientRect?.(),controls=r.root?.querySelector?.('.desk-view-modes')?.getBoundingClientRect?.();
  if(bounds&&bounds.bottom>bounds.top){const top=Math.max(bounds.top,controls?.bottom||bounds.top)+4;for(const leaf of viewport.querySelectorAll('.desk-leaf')){const rect=leaf.getBoundingClientRect();if(rect.bottom<=top||rect.top>=bounds.bottom)continue;const body=leaf.querySelector('.desk-body'),section=r.sections.find(value=>value.id===body?.dataset.section);if(section)return {section,page:pageFor(section,body.dataset.page)}}}
 }
 const section=current(r);return {section,page:section?pageFor(section,r.page):0};
}
function updateSectionToolTargets(r,modes=r.root.querySelector('.desk-view-modes')){
 if(!modes)return;const {section,pending}=toolbarTarget(r);
 for(const control of modes.querySelectorAll('[data-source-tool]')){const tool=control.dataset.sourceTool,action=tool==='toggle_section'?(section?.include?'exclude_section':'restore_section'):tool;const label={edit_source:'Edit source text',split_options:'Section size and boundaries',exclude_section:'Exclude section',restore_section:'Restore section',open_mini_page:'Open mini page',clean_text:'Clean and typeset…'}[action];control.title=label;control.setAttribute('aria-label',label);control.disabled=!section||(pending&&action==='open_mini_page')||(action!=='open_mini_page'&&(r.data.disabled||section.printedHeading||(!activeSection(section)&&action!=='restore_section')));if(tool==='toggle_section'){const icon=section?.include?'trash':'draft';if(control.dataset.icon!==icon){control.replaceChildren(SHARED_SOURCE_BINDER.icon(icon));control.dataset.icon=icon}}}
}
function positionSourceTools(r,summary){const doc=r.root.ownerDocument,rect=summary.getBoundingClientRect(),workspace=doc.querySelector?.('.st-key-care_source_desk_workspace')?.getBoundingClientRect();if(workspace)doc.documentElement.style.setProperty('--care-source-tools-left',`${Math.max(0,rect.left-workspace.left)}px`);const trigger=doc.querySelector?.('.st-key-care_source_desk_tools button');if(trigger){trigger.tabIndex=-1;trigger.setAttribute('aria-hidden','true')}}
function sectionTools(r,modes){
 if(r.data.published_source)return;
 const tools=el('details','source-more-menu');const summary=el('summary');summary.setAttribute('aria-label','More source tools');summary.title='More source tools';
 summary.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
 tools.append(summary);const options=el('div','source-more-options');options.setAttribute('role','group');options.setAttribute('aria-label','Source section tools');
 const definitions=[['clean_text','part'],['edit_source','part'],['split_options','folder'],['open_mini_page','files']];
 for(const [tool,icon] of definitions){const control=button('',async()=>{const {section,page}=toolbarTarget(r);if(!section)return;tools.open=false;const action=tool;if(action!=='open_mini_page'&&(r.data.disabled||!activeSection(section))){r.toast.textContent='This source section is read only.';return}const proof=base(section);if(action!=='open_mini_page'&&typeof exitSourcePreviewReadingMode==='function')await exitSourcePreviewReadingMode(r);if(action==='clean_text'&&typeof setSourceTypography==='function')setSourceTypography(r,'book');if(action==='open_mini_page')openMiniPage(r,section,page);else emit(r,{action,...proof})});control.append(SHARED_SOURCE_BINDER.icon(icon),document.createTextNode({clean_text:'Clean and typeset…',edit_source:'Edit source text',split_options:'Section size and boundaries',open_mini_page:'Open mini page'}[tool]));control.dataset.sourceTool=tool;control.dataset.icon=icon;options.append(control)}
 const settings=button('Book details and source checks…',async()=>{tools.open=false;if(typeof exitSourcePreviewReadingMode==='function')await exitSourcePreviewReadingMode(r);const trigger=r.root.ownerDocument.querySelector?.('.st-key-care_source_desk_tools button');if(trigger){positionSourceTools(r,summary);trigger.click()}else r.toast.textContent='Source tools are available when this book finishes opening.'});settings.append(SHARED_SOURCE_BINDER.icon('folder'));settings.className='source-more-settings';options.append(settings);tools.append(options);modes.append(tools);tools.addEventListener('toggle',()=>{if(tools.open)updateSectionToolTargets(r,modes)});updateSectionToolTargets(r,modes);
 const view=r.root.ownerDocument.defaultView;if(r.toolAnchorFrame)view.cancelAnimationFrame(r.toolAnchorFrame);r.toolAnchorFrame=view.requestAnimationFrame(()=>{r.toolAnchorFrame=null;if(summary.isConnected)positionSourceTools(r,summary)});
}

function refreshSectionTools(r){const modes=r.root.querySelector('.desk-view-modes');if(!modes)return;syncOperationAvailability(r,modes);updateSectionToolTargets(r,modes)}
function revealOverviewPage(r,key){if(r.overviewVirtual){r.overviewVirtual.reveal(key);return}const board=r.root.querySelector('.source-overview-board'),card=[...r.root.querySelectorAll('[data-overview-page]')].find(node=>node.dataset.overviewPage===key);if(!board||!card)return;const box=board.getBoundingClientRect(),target=card.getBoundingClientRect();if(target.top<box.top+8)board.scrollTop+=target.top-box.top-8;else if(target.bottom>box.bottom-8)board.scrollTop+=target.bottom-box.bottom+8}
function renderBookMinimap(r,host){
 const firstPage=new Map(),rawById=new Map((r.layoutRawSections||[]).map(section=>[section.id,section]));
 for(const ref of pageRows(r))if(!firstPage.has(ref.section.id))firstPage.set(ref.section.id,ref.number);
 const nav=el('nav','source-book-minimap');nav.setAttribute('aria-label','Book chapter minimap');
 r.minimap={marks:new Map(),active:null,'navigation-selected':null};
 for(const section of r.sections){
  const number=firstPage.get(section.id),mark=button('',()=>openSection(r,section.id),'source-minimap-mark');
  mark.style.flexGrow=String(section.pages.length||rawById.get(section.id)?.pages?.length||1);
  mark.dataset.minimapSection=section.id;
  mark.title=number?`${section.title} · reading page ${number}`:`${section.title} · preparing pages`;
  mark.setAttribute('aria-label',`Go to ${section.title}`);
  if(!section.include)mark.classList.add('excluded');
  nav.append(mark);r.minimap.marks.set(section.id,mark);
 }
 host.append(nav);updateBookMinimap(r);
}
function setMinimapMarker(r,state,id){
 const minimap=r.minimap;
 if(!minimap||minimap[state]===id)return;
 minimap.marks.get(minimap[state])?.classList.remove(state);
 minimap.marks.get(id)?.classList.add(state);
 minimap[state]=id;
}
function updateBookMinimap(r){if(r.minimap)setMinimapMarker(r,'active',toolbarTarget(r).section?.id)}
function toolbarPage(r){
 const {section,page}=toolbarTarget(r);
 return pageRows(r).find(ref=>ref.section.id===section?.id&&ref.index===page);
}
function syncOperationAvailability(r,modes){
 const ref=toolbarPage(r),locked=r.data.disabled||r.data.boundaries_locked||(r.layoutPending&&!hasVisibleFittedPage(r));
 for(const control of modes.querySelectorAll('[data-page-operation]')){
  const operation=control.dataset.pageOperation;
  const include=ref?.section.include;
  const label=operation==='split'?(r.pendingOverviewCut&&r.pendingOverviewCut===ref?.key?'Split here':'Split'):include||!ref?'Exclude':'Restore';
  if(operation==='split'){
   control.disabled=locked||!canSplit(r,ref);
   control.setAttribute('aria-pressed',String(Boolean(r.splitMode||r.pendingOverviewCut)));
   control.setAttribute('aria-label',label);
   control.title=r.data.boundaries_locked?'Save chapter choices first':r.pendingOverviewCut?'Confirm split before this page':r.splitMode?'Cancel split (Escape)':r.mode==='overview'?'Mark a split between words in the page preview':'Mark a split between words';
  }else{
   control.disabled=!pageAction(r,ref,include?'exclude':'restore');
   control.title=include?'Exclude selected reading page':'Restore the complete excluded chapter';
  }
  if(control.dataset.label!==label){
   if(operation==='split'){
    control.innerHTML='<svg class="source-split-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="m8.2 8.2 11 11m-11-3.4 11-11"/></svg>';
   }else control.replaceChildren(SHARED_SOURCE_BINDER.icon(include||!ref?'trash':'draft'),document.createTextNode(label));
   control.dataset.label=label;
  }
 }
 for(const choice of modes.querySelectorAll('[data-group-direction]'))choice.disabled=locked||!ref||!adjacentSections(r,ref.section,Number(choice.dataset.groupDirection));
 for(const choice of modes.querySelectorAll('[data-group-selection]'))syncGroupSelectionButton(r,choice);
}
function operationTools(r,modes){
 if(r.data.published_source)return;
 const tools=el('span','source-operation-tools');tools.setAttribute('role','group');tools.setAttribute('aria-label','Source page actions');
 const split=button('Split',()=>chooseSplit(r,toolbarPage(r),{beforePage:Boolean(r.pendingOverviewCut)}),'source-operation-button');split.dataset.pageOperation='split';tools.append(split);
 const group=el('details','source-group-menu source-toolbar-group');const summary=el('summary','','Group');summary.prepend?.(SHARED_SOURCE_BINDER.icon('folder'));group.append(summary);
 const options=el('div','source-group-options');options.append(selectedChapterGroupButton(r),selectedPageGroupButton(r));
 for(const [direction,label] of [[-1,'Join whole chapter with previous'],[1,'Join whole chapter with next']]){
  const choice=button(label,()=>{group.open=false;groupPageSection(r,toolbarPage(r),direction)});
  choice.dataset.groupDirection=String(direction);options.append(choice);
 }
 if(!r.data.disabled){for(const option of BOOK_STRUCTURE_OPTIONS)options.append(entryStructureButton(r,group,option))}
 group.append(options);tools.append(group);
 const exclude=button('Exclude',()=>{const page=toolbarPage(r);if(page)runPageAction(r,page,page.section.include?'exclude':'restore')},'source-operation-button');exclude.dataset.pageOperation='exclude';tools.append(exclude);
 modes.append(tools);
 syncOperationAvailability(r,modes);
}
function renderContent(r){
 r.minimap=null;disposeVirtualSourceBook(r);disposeVirtualSourceOverview(r,{retainReadingMode:r.mode==='overview'||r.mode==='bundle'});const host=r.root.querySelector('.desk-main');host.replaceChildren();let modes;const overview=r.mode==='overview'||r.mode==='bundle';if(overview)r.mode='overview';const run=r.mode==='run';r.root.dataset.bookView=run?'run':overview?'overview':'book';r.root.dataset.paperTone=r.paperTone||'warm';r.root.style.setProperty('--overview-page-width',`${240*(r.overviewZoom||25)/100}px`);
 if(r.data.reader_controls_html){const holder=el('div');holder.innerHTML=r.data.reader_controls_html;modes=holder.firstElementChild;modes.hidden=false;modes.id='';modes.className='desk-view-modes writing-zoom';const binder=modes.querySelector('#reader-binder');binder.hidden=false;binder.id='';binder.dataset.deskBinder='';binder.setAttribute('aria-expanded',String(r.sidebarOpen!==false));binder.addEventListener('click',()=>{r.sidebarOpen=r.sidebarOpen===false;r.root.classList.toggle('sidebar-closed',r.sidebarOpen===false);binder.setAttribute('aria-expanded',String(r.sidebarOpen!==false));syncSourceRunLayout(r);scheduleSourceRunLayout(r)});
 modes.querySelector('[data-zoom-out]').addEventListener('click',()=>changeZoom(r,(run?r.runZoom||100:overview?r.overviewZoom||25:r.zoom)- (overview?5:10)));modes.querySelector('[data-zoom-in]').addEventListener('click',()=>changeZoom(r,(run?r.runZoom||100:overview?r.overviewZoom||25:r.zoom)+(overview?5:10)));
 const presets=modes.querySelector('.writing-zoom-options');if(overview&&presets){presets.replaceChildren();for(const zoom of [15,20,25,30,40,50]){const choice=button(`${zoom}%`,()=>{changeZoom(r,zoom);choice.closest('details').open=false});choice.dataset.zoomLevel=String(zoom);presets.append(choice)}}else for(const choice of modes.querySelectorAll('[data-zoom-level]'))choice.addEventListener('click',()=>{changeZoom(r,choice.dataset.zoomLevel);choice.closest('details').open=false});
 const format=modes.querySelector('#reader-format');for(const choice of modes.querySelectorAll('[data-reader-layout]'))choice.addEventListener('click',()=>{const layout=choice.dataset.readerLayout;r.mode=layout==='continuous'?'whole':'page';r.zoom=r.bookZoom||r.zoom||90;try{localStorage.setItem('care-writing-layout',layout)}catch(_){}hideSelection(r);renderContent(r)});paperToneControls(r,format);sourceTypographyControls(r,format);sourcePreviewFormatControls(r,format);sourceEntryStructureControls(r,format);
 const tabs=el('span','source-book-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Source view');for(const [value,label] of [['book','Book'],['overview','Chapter List'],['compact','Overview']]){const choice=button(label,()=>{switchBookView(r,value!=='book',{layout:value==='compact'?'compact':'chapters',preserveOverviewZoom:r.mode==='overview'});const doc=r.root.ownerDocument,view=doc.defaultView;if(view.CustomEvent&&doc.dispatchEvent)doc.dispatchEvent(new view.CustomEvent('care-history-source-view',{detail:{view:value==='book'?'whole':'overview',expect_server:false}}))});choice.dataset.bookView=value;choice.setAttribute('role','tab');choice.disabled=Boolean(r.layoutPending&&!hasVisibleFittedPage(r));choice.setAttribute('aria-selected',String(value===currentSourceView(r)));tabs.append(choice)}if(!run&&sourceRunWorkspace(r))sourceRunReviewControls(r,tabs);if(!run)sourceRunViewControl(r,tabs);binder.after(tabs);
 }else modes=el('nav','desk-view-modes writing-zoom');
 modes.setAttribute('aria-label','Source views, page actions and format');modes.addEventListener('pointerover',()=>syncOperationAvailability(r,modes));modes.addEventListener('focusin',()=>syncOperationAvailability(r,modes));modes.addEventListener('mousedown',event=>{if(event.button===0)event.preventDefault()});host.append(modes);
 if(run){const slot=el('div','source-run-slot');slot.setAttribute('aria-label','Run controls');host.append(slot)}else if(r.layoutPending&&!hasVisibleFittedPage(r))renderLayoutStatus(r,host);else if(overview)renderOverview(r,host);else if(r.mode==='whole')renderWhole(r,host);else{const viewport=el('div','desk-page-scroll');host.append(viewport);renderPage(r,viewport)}if((!r.layoutPending||hasVisibleFittedPage(r))&&!overview&&r.mode==='whole')renderBookMinimap(r,host);operationTools(r,modes);sectionTools(r,modes);if(run)sourceRunToolbar(r,modes);installSourceDropdownLayers(r,modes);syncSourceRunLayout(r);scheduleSourceRunLayout(r);if(!run&&r.layoutPending&&hasVisibleFittedPage(r)){const note=el('span','source-layout-running');note.dataset.sourceLayoutProgress='';host.append(note);updateLayoutStatus(r)}
 r.root.style.setProperty('--reader-studio-zoom',String((r.zoom||90)/100));const readout=modes.querySelector('[data-zoom-percent]');if(readout){readout.textContent=`${run?r.runZoom||100:overview?r.overviewZoom||25:r.zoom||90}%`;readout.closest('summary')?.setAttribute('aria-label',`Document zoom ${overview?r.overviewZoom||25:r.zoom||90}%. Choose a zoom level`)}scheduleScaledPapers(r);if(r.zoomPreference==='fit'&&!r.fitInitialized&&!overview&&!run&&!r.layoutPending){r.fitInitialized=true;changeZoom(r,'fit')}
}
function render(r){renderIndex(r);restoreSourceSidebarScroll(r);renderContent(r);renderStitch(r);syncSourceNavigationHighlight(r);scheduleScaledPapers(r);scheduleSourceViewSave(r)}
function setup(root){const r={root,sections:[],selected:'',page:0,stitch:new Set(),query:'',localBundleOpen:false,mode:'whole',wholeCount:8,indexMode:'pages',zoom:90,zoomPreference:'90',bookZoom:90,overviewZoom:25,overviewSelection:new Set(),paperTone:'warm',typography:'original'};try{const saved=localStorage.getItem('care-writing-zoom');if(saved&&saved!=='fit'&&Number.isFinite(Number(saved))){r.zoom=Math.max(70,Math.min(160,Math.round(Number(saved)/10)*10));r.zoomPreference=String(r.zoom)}else if(saved==='fit')r.zoomPreference='fit'}catch(_){};try{const tone=localStorage.getItem('care-import-paper-tone-v1');if(['neutral','warm','rich'].includes(tone))r.paperTone=tone}catch(_){};try{const typography=localStorage.getItem('care-import-typography-v1');if(typography==='book'||typography==='original')r.typography=typography}catch(_){};root.dataset.typography=r.typography;const top=el('header','desk-top');const heading=el('div');heading.append(el('span','desk-kicker','CARE · Source preparation'),el('h3'));top.append(heading,el('span','desk-count'));const workspace=el('div','desk-workspace');const index=el('aside','desk-index writing-binder');index.setAttribute('aria-label','Source sections');const railModes=el('nav','desk-rail-modes binder-head');railModes.setAttribute('aria-label','Source sidebar view');for(const [mode,label] of [['pages','Pages'],['binder','Binder']]){const toggle=button(label,()=>{r.indexMode=mode;renderIndex(r);renderStitch(r);refreshSectionTools(r)});toggle.dataset.mode=mode;railModes.append(toggle)}index.append(railModes);const search=el('input','desk-search binder-search');search.type='search';search.placeholder='Find a page or text';search.setAttribute('aria-label','Find a reading page number, source text or chapter');search.addEventListener('input',()=>{r.query=search.value;renderIndex(r)});index.append(search,el('div','desk-index-list'),el('p','desk-index-note'));workspace.append(index,el('main','desk-main'));r.toast=el('div','desk-toast');r.toast.setAttribute('role','status');r.tools=el('div','desk-selection-tools');r.tools.hidden=true;r.tools.setAttribute('role','toolbar');r.tools.setAttribute('aria-label','Selected passage actions');r.tools.addEventListener('pointerdown',event=>event.preventDefault());for(const [label,action] of [['Start chapter here','start_chapter'],['Exclude this','exclude'],['Edit source text','edit_source'],['Section size…','split_options'],['Restore section','restore_section'],['Open mini page','open_mini_page']]){const control=button(label,()=>{if(action==='open_mini_page'){openMiniPage(r,r.contextSection||current(r),r.contextPage??r.page??0)}else if(r.selection)emit(r,{action,...r.selection})});control.dataset.action=action;r.tools.append(control)}root.append(top,workspace,el('footer','desk-stitch'),r.toast,r.tools);const onSelection=()=>{scheduleSourceViewSave(r);clearTimeout(r.selectionTimer);r.selectionTimer=setTimeout(()=>selection(r),80)};const onResize=()=>{syncCanvasTop(r);scheduleScaledPapers(r);if(r.root.querySelector('.source-book-minimap'))updateBookMinimap(r)};root.addEventListener('pointerup',onSelection);root.addEventListener('keyup',onSelection);window.addEventListener('resize',onResize);const onKey=event=>{if(event.key==='Escape'){r.pendingPreviewReadingMode=null;hideSelection(r);root.querySelector('.desk-mini-pane')?.remove();if(r.pendingOverviewCut){r.pendingOverviewCut='';r.overviewVirtual?.paint(true);renderOverviewPreview(r);refreshSectionTools(r)}if(r.splitMode)setSourceSplitMode(r,false)}const shadow=root.getRootNode(),active=shadow.activeElement||event.composedPath?.()[0]||document.activeElement;if(!root.contains(active)||active?.isContentEditable||active?.closest?.('[contenteditable=true]')||/INPUT|SELECT|TEXTAREA/.test(active?.tagName||''))return;sourcePageKeydown(r,event)};const onScroll=event=>{hideSelection(r);if(root.contains(event?.target))scheduleSourceViewSave(r)};const checkpoint=()=>saveSourceViewState(r);window.addEventListener('care-workspace-checkpoint',checkpoint);document.addEventListener('care:open-run-room',checkpoint);document.addEventListener('selectionchange',onSelection);document.addEventListener('keydown',onKey);window.addEventListener('scroll',onScroll,true);const onContextMenu=event=>{const body=event.target.closest?.('.desk-body,.desk-leaf');if(!body||!root.contains(body)||r.data.disabled)return;event.preventDefault();const textBody=body.matches('.desk-body')?body:body.querySelector('.desk-body'),section=r.sections.find(value=>value.id===textBody?.dataset.section);if(!section||section.printedHeading){hideSelection(r);return}r.contextSection=section;r.contextPage=Number(textBody.dataset.page)||0;selection(r);if(!r.selection)r.selection=base(section);for(const control of r.tools.querySelectorAll('button')){const action=control.dataset.action;control.hidden=section.include?(action==='restore_section'||(['start_chapter','exclude'].includes(action)&&!r.selection.text)):!['restore_section','open_mini_page'].includes(action)}r.tools.style.left=`${Math.max(8,Math.min(window.innerWidth-210,event.clientX))}px`;r.tools.style.top=`${Math.max(8,Math.min(window.innerHeight-210,event.clientY))}px`;r.tools.classList.add('context-menu');r.tools.hidden=false};root.addEventListener('contextmenu',onContextMenu);r.cleanup=()=>{r.cleanupRun?.();saveSourceViewState(r);if(r.viewStateSaveFrame)root.ownerDocument.defaultView.cancelAnimationFrame(r.viewStateSaveFrame);r.viewStateSaveFrame=null;r.layoutGeneration=(r.layoutGeneration||0)+1;disposeVirtualSourceSidebar(r);disposeVirtualSourceBook(r);disposeVirtualSourceOverview(r);if(r.scaleFrame)root.ownerDocument.defaultView.cancelAnimationFrame(r.scaleFrame);if(r.toolAnchorFrame)root.ownerDocument.defaultView.cancelAnimationFrame(r.toolAnchorFrame);r.paperResizeObserver?.disconnect();clearTimeout(r.selectionTimer);root.removeEventListener('pointerup',onSelection);root.removeEventListener('keyup',onSelection);root.removeEventListener('contextmenu',onContextMenu);window.removeEventListener('resize',onResize);document.removeEventListener('selectionchange',onSelection);document.removeEventListener('keydown',onKey);window.removeEventListener('scroll',onScroll,true);window.removeEventListener('care-workspace-checkpoint',checkpoint);document.removeEventListener('care:open-run-room',checkpoint)};if(typeof ResizeObserver==='function'){r.paperResizeObserver=new ResizeObserver(()=>scheduleScaledPapers(r));r.paperResizeObserver.observe(root)}installSourceRunListeners(r);return r}
export default function(component){
 const root=component.parentElement.querySelector('[data-source-desk]');if(!root)return;let r=INSTANCES.get(root);if(r&&root[SOURCE_DESK_OWNER]!==r)return;if(!r){root[SOURCE_DESK_OWNER]?.cleanup?.();root.replaceChildren();r=setup(root);INSTANCES.set(root,r);root[SOURCE_DESK_OWNER]=r}r.api=component;r.data=component.data||{};root.dataset.theme=r.data.theme==='light'?'light':'dark';root.dataset.typography=r.typography||'original';syncCanvasTop(r);
 const sourceSections=arr(r.data.sections),rawSections=r.data.view==='run'?sourceSections:sourcePresentationSections(sourceSections),returningFromRun=r.lastView==='run'&&r.data.view!=='run';restoreSourceViewState(r,rawSections,{fromRun:returningFromRun});const signature=JSON.stringify([rawSections.map(section=>[section.id,section.body_sha256,section.title,section.include,section.order,section.excluded_ranges,section.presentationSpan,section.source_parent_hierarchy,section.parent_chapter,section.entry_members,section.display_headings]),r.data.title,r.data.author,r.data.boundaries_locked,r.data.choices_saved,r.data.focus_nonce]),change=signature!==r.signature||r.lastView!==r.data.view||r.lastDisabled!==r.data.disabled;
 if(signature!==r.signature){r.signature=signature;if([...r.stitch].some(id=>!rawSections.some(section=>section.id===id&&section.body_sha256===r.sections.find(previous=>previous.id===id)?.body_sha256)))r.stitch.clear();r.toast.textContent='';r.pendingCut=null;r.pendingOverviewCut='';r.splitMode=false;root.classList.remove('desk-split-mode');hideSelection(r)}
 syncSourceLayout(r,rawSections);if(!r.layoutPending){r.pageIndexSignature='';applyIncomingSourceFocus(r)}
 if(!r.sections.some(section=>section.id===r.selected))r.selected=(r.sections.find(section=>section.include)||r.sections[0])?.id||'';
 if(r.lastView!==r.data.view){saveSourceViewState(r);r.localBundleOpen=false;const savedMode=r.pendingSourceViewRestore?.mode;r.mode=r.data.view==='run'?'run':(['whole','overview','page'].includes(savedMode)?savedMode:r.data.view==='bundle'?'overview':'whole');if(r.mode==='run'&&!r.hasSourceView){r.indexMode='binder'}}r.hasSourceView=r.hasSourceView||r.mode!=='run';r.lastView=r.data.view;r.lastDisabled=r.data.disabled;root.querySelector('.desk-top h3').textContent=r.data.title||'Review the source';root.querySelector('.desk-count').textContent=`${r.sections.filter(section=>section.include).length} included · ${sourceSections.length} sections`;const viewRequested=r.data.view==='run'?false:applyRequestedSourceView(r);if(r.pendingSourceViewRestore&&!r.layoutPending){focusMeasuredAnchor(r,r.restoredSourceAnchor);restoreSourceViewViewport(r)}if(change||viewRequested)render(r);
 return()=>{queueMicrotask(()=>{if(!root.isConnected&&root[SOURCE_DESK_OWNER]===r){r.cleanup();INSTANCES.delete(root);delete root[SOURCE_DESK_OWNER]}})};
}

export const sourceDeskControls = {"reader_controls_html": "<div class=\"writing-zoom requires-reader\" id=\"reader-zoom\" role=\"group\" aria-label=\"Reading format and zoom\" hidden>\n    <button type=\"button\" id=\"reader-binder\" aria-controls=\"contents\" aria-expanded=\"false\" title=\"Open Binder\" hidden>\n      <svg class=\"icon\" viewBox=\"0 0 20 20\" aria-hidden=\"true\"><path d=\"M3.5 4.5h13v11h-13zM8 4.5v11m3-8h3m-3 3h3\"/></svg>\n      <span>Binder</span>\n    </button>\n    <button type=\"button\" data-zoom-out title=\"Zoom out\" aria-label=\"Zoom out\">\u2212</button>\n    <details class=\"writing-zoom-choices\">\n      <summary title=\"Choose a zoom level\" aria-label=\"Document zoom 100%. Choose a zoom level\">\n        <span data-zoom-percent>100%</span>\n        <svg class=\"icon\" aria-hidden=\"true\" viewBox=\"0 0 20 20\"><path d=\"m5 8 5 5 5-5\"/></svg>\n      </summary>\n      <div class=\"writing-zoom-options\" role=\"group\" aria-label=\"Zoom presets\">\n        <button type=\"button\" data-zoom-level=\"fit\" title=\"Fit a page in view, or fit the width in continuous view\">Fit size</button>\n        <button type=\"button\" data-zoom-level=\"70\">70%</button>\n        <button type=\"button\" data-zoom-level=\"80\">80%</button>\n        <button type=\"button\" data-zoom-level=\"90\">90%</button>\n        <button type=\"button\" data-zoom-level=\"100\">100%</button>\n        <button type=\"button\" data-zoom-level=\"110\">110%</button>\n        <button type=\"button\" data-zoom-level=\"120\">120%</button>\n        <button type=\"button\" data-zoom-level=\"130\">130%</button>\n        <button type=\"button\" data-zoom-level=\"140\">140%</button>\n        <button type=\"button\" data-zoom-level=\"150\">150%</button>\n        <button type=\"button\" data-zoom-level=\"160\">160%</button>\n      </div>\n    </details>\n    <button type=\"button\" data-zoom-in title=\"Zoom in\" aria-label=\"Zoom in\">+</button>\n    <details class=\"writing-zoom-choices reader-format\" id=\"reader-format\">\n      <summary aria-label=\"Reading format\" title=\"Reading format\">\n        <span aria-hidden=\"true\">Aa</span><span class=\"reader-format-label\" aria-hidden=\"true\">Format</span>\n      </summary>\n      <div class=\"writing-zoom-options reader-format-options\" role=\"group\" aria-label=\"Page layout\">\n        <button type=\"button\" data-reader-layout=\"paper\">Page view</button>\n        <button type=\"button\" data-reader-layout=\"continuous\">Continuous</button>\n      </div>\n    </details>\n  </div>", "reader_binder_close_html": "<button type=\"button\" class=\"quiet\" id=\"reader-binder-close\" aria-label=\"Close Binder\" title=\"Close Binder\">\n            <svg viewBox=\"0 0 20 20\" aria-hidden=\"true\"><path d=\"m5 5 10 10M15 5 5 15\"/></svg>\n          </button>"};
