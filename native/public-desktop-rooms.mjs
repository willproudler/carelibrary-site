import {savedVariants, ORIGINAL} from '../saved-translations.mjs';
import {ancestors} from '../library-core.mjs';
import {createPublicReaderAdapter} from '../public-reader-adapter.mjs';

const layers = ['WB', 'MC', 'CL', 'CH'];
const original = work => ({readingLanguages: {[work.id]: ORIGINAL}});

function element(doc, tag, text) {
  const node = doc.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function selector(doc, caption, rows, selected) {
  const label = element(doc, 'label', caption + ' ');
  const input = element(doc, 'select');
  for (const [value, text] of rows) {
    const option = element(doc, 'option', text);
    option.value = value;
    input.append(option);
  }
  input.value = selected;
  label.append(input);
  return {label, input};
}

async function surface(host, css, contains) {
  const response = await fetch(new URL(css, import.meta.url));
  if (!response.ok) throw Error('The room styles could not be loaded.');
  const doc = host.ownerDocument;
  const stage = element(doc, 'div');
  const root = stage.attachShadow({mode: 'open'});
  const style = element(doc, 'style', await response.text());
  root.append(style, contains(doc));
  return {stage, root};
}

export function lineageGraph(work) {
  const ids = new Set([...work.sources, ...work.units].map(row => row.id));
  const nodes = [
    ...work.sources.map(row => ({id: row.id, title: row.title, layer: 'RAW', order: row.order, status: 'recorded', parents: []})),
    ...work.units.map(row => ({id: row.id, title: row.title, layer: row.layer, order: row.order, status: 'recorded',
      version: row.revision, mc_level: row.layer === 'MC' ? Number(row.id.match(/_L([1-9]\d*)_/)?.[1] || 0) : undefined,
      parents: (row.parents || []).filter(parent => ids.has(parent))})),
  ];
  const byId = new Map(nodes.map(node => [node.id, node]));
  for (const source of work.sources) {
    const chapter = byId.get(source.chapter_id);
    if (chapter && !chapter.parents.includes(source.id)) chapter.parents.push(source.id);
  }
  return {book: {id: work.id, title: work.title, author: work.author, year: work.year}, nodes, edges: []};
}

function orderedSheets(work, include) {
  const depth = row => Number(row.id.match(/_L(\d+)_/)?.[1] || 1);
  return layers.flatMap(layer => {
    const sheets = work.units.filter(unit => unit.layer === layer && include(unit));
    return layer === 'MC' ? sheets.sort((a,b) => depth(b) - depth(a)) : sheets;
  });
}

export function translatedSheets(work) {
  return orderedSheets(work, unit => savedVariants(unit).length);
}

function languageMark(language, isOriginal) {
  const primary = String(language || '').split('-')[0].toUpperCase();
  const code = /^[A-Z]{2,3}$/.test(primary) ? primary : '文';
  const paper = isOriginal ? '#303b49' : '#25413e';
  const ink = isOriginal ? '#e0e9f5' : '#d8efdf';
  return `<svg width="100%" height="100%" viewBox="0 0 24 24" aria-hidden="true">
    <rect x=".6" y=".6" width="22.8" height="22.8" rx="4" fill="${paper}" stroke="${ink}" stroke-opacity=".32"/>
    <text x="12" y="16" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="650" font-size="${code.length === 3 ? 9 : 12}" fill="${ink}">${code}</text>
  </svg>`;
}

function relatedSource(work, sheet) {
  const branch = ancestors(work, sheet.id);
  return work.sources.find(row => branch.has(row.chapter_id) || branch.has(row.id));
}

function lineageSurface(doc) {
  const shell = element(doc, 'div');
  shell.className = 'ln-shell';
  const board = element(doc, 'main');
  board.setAttribute('data-lineage', '');
  board.setAttribute('aria-label', 'CARE Lineage');
  const previews = element(doc, 'div');
  previews.setAttribute('data-lineage-previews', '');
  shell.append(board, previews);
  return shell;
}

async function mountLineage(host, work, adapter, go, initial) {
  const [{default: mount}, {stage, root}] = await Promise.all([
    import('./lineage-board.mjs'), surface(host, './lineage-board.css', lineageSurface),
  ]);
  const graph = lineageGraph(work);
  const nodeFor = id => graph.nodes.find(node => node.id === id);
  const workURL = new URLSearchParams({view: 'lineage', book: work.slug});
  const selected = nodeFor(initial) || graph.nodes.find(node => node.layer === 'WB') || graph.nodes[0];
  let finish;
  function paint(id) {
    const node = nodeFor(id);
    const items = node && node.layer !== 'RAW' ? adapter.unit(id).sections.flatMap(section => section.items) : [];
    const detail = node?.layer === 'RAW'
      ? {excerpt: work.sources.find(row => row.id === id)?.text?.slice(0, 600)}
      : node ? {items, trace_count: work.units.find(row => row.id === id)?.sections
          .flatMap(section => section.items).reduce((count, item) => count + (item.refs || []).length, 0) || 0} : {};
    finish = mount({parentElement: root, data: {
      work: work.id, graph, initial: {board: 'map'}, history: {states: [], heads: []},
      details: {id, ...detail}, notes: [], groups: [], events: [], divergence: [], books: [], local: false,
      publishedOnly: true,
    }, setTriggerValue(_kind, action) {
      if (action.action === 'node' && nodeFor(action.id)) paint(action.id);
      else if (action.action === 'read' && nodeFor(action.id)) {
        const destination = new URLSearchParams({book: work.slug});
        destination.set(nodeFor(action.id).layer === 'RAW' ? 'source' : 'unit', action.id);
        if (action.item) destination.set('focus', action.item);
        go('#' + destination);
      } else if (action.action === 'import') {
        workURL.set('view', 'preparation');
        go('#' + workURL);
      }
    }});
  }
  return {stage, start: () => {paint(selected?.id || ''); return () => finish?.();}};
}

async function mountCompare(host, work, adapter, go, initial, options) {
  const models = options.modelReadings;
  const sheets = models ? orderedSheets(work, unit => models.readings[0].positions[unit.id]) : translatedSheets(work);
  const modelById = new Map(models?.readings.map(row => [row.id, row]));
  const [{default: mount}, {stage, root}] = await Promise.all([
    import('./study-desk.mjs'), surface(host, './study-desk.css', doc => {
      const desk = element(doc, 'section');
      desk.setAttribute('data-study-desk', '');
      desk.className = 'study-desk';
      return desk;
    }),
  ]);
  const doc = host.ownerDocument;
  if (!sheets.length) {
    return {stage: element(doc, 'p', 'This book has one published reading. Choose a book with a saved translation to compare it side by side.'), start: () => {}};
  }
  const opening = initial || models?.shelf_sheet || models?.opening;
  let sheet = sheets.find(row => row.id === opening) || sheets[0];
  const active = new Set(models?.shelf_models.map(row => row.id).filter(id => modelById.get(id)?.positions[sheet.id]));
  let modelAdapter = models ? createPublicReaderAdapter({works:await models.sheet(sheet.id)}, {partial:true}) : null;
  let moveId = 0;
  async function move(next) {
    const request = ++moveId;
    try {
      const peers = models ? await models.sheet(next.id) : null;
      if (request !== moveId) return;
      if (peers) modelAdapter = createPublicReaderAdapter({works:peers}, {partial:true});
      sheet = next;
      options.onCompareSheet?.(sheet.id);
      rendition = savedVariants(sheet)[0]?.id;
      if (sheet.layer !== 'WB') source = relatedSource(work, sheet) || source;
      paint();
    } catch (error) {
      if (request === moveId) {
        options.reportError(error.message);
      }
    }
  }
  async function completeAdapter(id) {
    const node = modelAdapter?.index.nodes.get(id);
    return node ? options.fullModel(node.work.slug) : adapter;
  }
  let source = relatedSource(work, sheet) || work.sources[0];
  let rendition = savedVariants(sheet)[0]?.id;
  let finish, viewer, closeViewer;
  let selectionRequest = 0;
  const wrap = element(doc, 'div');
  stage.style.height = '100%';
  wrap.append(stage);
  const track = sheets.map(row => ({id: row.id, layer: row.layer, title: row.title, order: row.order}));
  function paint() {
    const variants = adapter.paneLanguages(sheet.id, original(work));
    const version = variants.options.find(option => option.id === rendition) || variants.options.find(option => option.id !== ORIGINAL);
    const chapter = source && {...adapter.chapter(source.id, original(work)), work_id: work.id, work_title: work.title, author: work.author,
      readSourceBook:(current, {original:forceOriginal=false}={}) => adapter.readSourceBook(work, original(work), current, forceOriginal),
      compare_scope: 'compare:source', compare_options: work.sources.map(row => ({id: row.id, layer: 'SOURCE', title: row.title}))};
    const saved = options.saved(), favourites = new Set(saved.favourites);
    if (chapter) chapter.bookmarks = saved.bookmarks.filter(mark => mark.work_id === work.id && mark.care_unit_id === source.id);
    const axiomMarks = {};
    const readings = models ? Array.from(active, reading => {
      const row = modelById.get(reading);
      const owner = row.file ? row.id : work.id;
      const position = row.positions[sheet.id];
      const positions = track.flatMap(stop => row.positions[stop.id] ? [{...stop, id:row.positions[stop.id][0]}] : []);
      const [id, model] = position || [];
      const appearance = row.models[model] || Object.values(row.models)[0];
      return {reading:row.id, owner, id, track:positions, ...appearance, projected:id ? (row.file ? modelAdapter : adapter).unit(id) : null};
    }) : [variants.options.find(option => option.id === ORIGINAL), version].map(({id, label, language_code}) => ({
        reading:id === ORIGINAL ? 'original' : 'translation', label, brand_html:languageMark(language_code, id === ORIGINAL),
        owner:work.id, id:sheet.id, track,
        projected:adapter.unit(sheet.id, {paneVersions:{[sheet.id]:id}}),
      }));
    const panes = readings.map(({reading, owner, id, projected, ...header}) => {
      const scope = 'compare:' + reading;
      axiomMarks[scope] = Object.fromEntries((projected?.sections || []).flatMap(section =>
        section.items.map(item => [item.id, favourites.has(item.id)])));
      return {...header, reading, selected:id, work_title:work.title,
        bookmarked:saved.bookmarks.some(mark => mark.work_id === owner && mark.care_unit_id === id && !mark.passage_id),
        sheet:projected && {...projected, work_id:owner, work_title:work.title, author:work.author, compare_scope:scope},
        versions:projected?.sheet_versions, sealed:false};
    });
    const choices = (models?.readings || []).filter(row => !active.has(row.id) && row.positions[sheet.id]).map(row => {
      const model = row.models[row.positions[sheet.id][1]];
      return {work_id:row.id, model_label:model.label, provider_mark_html:model.brand_html, available:true};
    });
    finish?.();
    finish = mount({parentElement: root, data: {mode: 'compare', compare_version_choices:choices, layer: sheet.layer, compare_panes: panes, compare_source: chapter, compare_axiom_bookmarks: axiomMarks},
      async setTriggerValue(kind, action) {
        try {
          if (kind === 'seek') {
            const reading = models?.readings.find(row => row.id === action.reading);
            const base = reading && Object.keys(reading.positions).find(id => reading.positions[id][0] === action.sheet);
            const next = sheets.find(row => row.id === (base || action.sheet));
            if (next) void move(next);
          } else if (action.action === 'bookmark' || action.action === 'source_bookmark') {
            const owner = await completeAdapter(action.sheet);
            if (!owner) return;
            options.mark('bookmark_action',{action:'toggle',work_id:owner.index.nodes.get(action.sheet)?.work?.id || work.id,care_unit_id:action.sheet,passage_id:action.passage,active:action.active});
            paint();
          } else if (action.action === 'axiom_bookmark') {
            const owner = await completeAdapter(action.id);
            if (!owner) return;
            options.mark('axiom_favourite_action',{work_id:owner.index.nodes.get(action.id)?.work?.id || work.id,care_item_id:action.id,active:action.active});
            paint();
          } else if (action.action === 'add_readings' && models) {
            for (const id of action.builds || []) if (choices.some(row => row.work_id === id)) active.add(id);
            paint();
          } else if (action.action === 'close_reading') {
            if (models && active.size > 2) {
              active.delete(action.reading);
              paint();
            } else {
              const remaining = readings.find(row => row.reading !== action.reading && row.id);
              go('#' + new URLSearchParams({book:models?.readings.find(row => row.id === remaining?.owner)?.slug || adapter.workFor(remaining?.owner)?.slug || work.slug, unit:remaining?.id || sheet.id}));
            }
          } else if (action.action === 'source') {
            source = work.sources.find(row => row.id === action.sheet) || source;
            paint();
          } else if (action.action === 'version' && action.reading === 'translation' && action.version !== ORIGINAL) {
            rendition = action.version;
            paint();
          } else if (['route', 'return_to_reading', 'open_reading'].includes(action.action)) {
            const target = modelAdapter?.index.nodes.get(action.id || action.sheet) || adapter.index.nodes.get(action.id || action.sheet);
            const params = new URLSearchParams({book: target?.work?.slug || work.slug});
            if (action.sheet && !action.id) params.set(work.sources.some(row => row.id === action.sheet) ? 'source' : 'unit', action.sheet);
            if (action.id) params.set('ref', action.id);
            go('#' + params);
          }
        } catch (error) { options.reportError(error.message); }
      }});
  }
  async function showAxiom(event) {
    const {id, scope, kind} = event.detail || {};
    if (!scope?.startsWith('compare:')) return;
    const request = ++selectionRequest;
    let viewerAdapter;
    try { viewerAdapter = await completeAdapter(id); }
    catch (error) { options.reportError(error.message); return; }
    if (!viewerAdapter || request !== selectionRequest) return;
    const owner = viewerAdapter.index.nodes.get(id)?.work?.id;
    if (!owner || (owner !== work.id && !active.has(owner))) return;
    const state = scope === 'compare:translation' ? {paneVersions: {[sheet.id]: rendition}} : original(work);
    const card = {...viewerAdapter.card(id, {state}), scope, favourite:options.saved().favourites.includes(id),
      writing_available:Boolean(options.writeBeside)};
    closeViewer?.();
    closeViewer = viewer.render({
      studio_mode: true, comparison: {}, references: [card], default_id: id, default_kind: kind, default_scope: scope,
      follow_default: true, ephemeral_workspace: true,
    }, (kind,value) => {
      const node = viewerAdapter.index.nodes.get(value.id);
      if (kind !== 'action' || !node || (node.work?.id !== work.id && !active.has(node.work?.id))) return;
      if (value.type === 'favourite') {
        options.mark('axiom_favourite_action',{care_item_id:node.id,active:value.active});
        paint();
      } else if (value.type === 'studio_open_reference' || value.type === 'studio_open_sheet') {
        options.openReference(node,value.type === 'studio_open_reference');
      } else if (value.type === 'write_beside_axiom') options.writeBeside?.(value.nonce);
    });
  }
  return {stage: wrap, start: () => {
    const win = doc.defaultView;
    viewer = options.attachCompareViewer(wrap);
    closeViewer = viewer.render({studio_mode:true, ephemeral_workspace:true, references:[]}, () => {});
    win.addEventListener('care-reference-select', showAxiom);
    paint();
    return () => {
      ++moveId;
      ++selectionRequest;
      win.removeEventListener('care-reference-select', showAxiom);
      finish?.();
      closeViewer?.();
      viewer.restore();
    };
  }};
}

async function mountPreparation(host, work) {
  const [{default: mount, sourceDeskControls}, {stage, root}] = await Promise.all([
    import('./source-desk.mjs'), surface(host, './source-desk.css', doc => {
      const desk = element(doc, 'section');
      desk.className = 'source-desk';
      desk.setAttribute('part','source-desk');
      desk.setAttribute('data-source-desk', '');
      return desk;
    }),
  ]);
  const sections = work.sources.map(row => ({
    id: row.id, filename: row.id, title: row.title, body_sha256: row.sha256, order: row.order,
    include: true, excluded_ranges: [], word_count: row.text.trim().split(/\s+/u).length,
    reading_page_count: 1, pages: [{start: 0, end: Array.from(row.text).length, text: row.text, source_pages: []}],
  }));
  return {stage, start: () => mount({parentElement: root, data: {
    ...sourceDeskControls, sections, published_source: true, disabled: true, boundaries_locked: true, title: work.title, author: work.author,
    view: 'source', requested_source_view: 'overview', view_request_nonce: work.id, theme: 'dark',
  }, setTriggerValue() {}})};
}

async function mountRunRoom(host) {
  const [{default: ledgers}, {stage, root}] = await Promise.all([
    import('./empty-run-ledgers.mjs'), surface(host, './run-ledger.css', doc => element(doc, 'section')),
  ]);
  const doc = host.ownerDocument, section = root.querySelector('section');
  const style = element(doc, 'style', `
    section{height:calc(100dvh - 9rem);min-height:16rem;display:flex;flex-direction:column;background:#18120e}
    .toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:.45rem;padding:.6rem .8rem;background:#211a15;color:#deccba}
    .toolbar input,.toolbar button{font:inherit;color:inherit;background:#201a16;border:1px solid #574737;border-radius:5px;padding:.38rem .65rem}
    .toolbar input{max-width:100%;width:15rem}.toolbar button[aria-pressed=true]{background:#69472d;border-color:#a87949}
    .toolbar button:disabled{opacity:.58}.tools{margin-left:auto}.run-ledger{height:auto;flex:1}
    @media(max-width:650px){.toolbar input{width:100%}.ledger-table.utility{min-width:32rem}}
  `);
  const toolbar = element(doc, 'div'), ledger = element(doc, 'div'), search = element(doc, 'input');
  toolbar.className = 'toolbar';
  search.type = 'search';
  search.placeholder = 'Find a run or book…';
  search.setAttribute('aria-label', 'Find a run or book');
  toolbar.append(search);
  ledger.className = 'run-ledger';
  ledger.setAttribute('aria-live', 'polite');
  function select(view) {
    ledger.dataset.view = view;
    ledger.innerHTML = ledgers[view];
    if (search.value.trim()) ledger.querySelector('.ledger-utility-empty').textContent = 'No runs match these filters.';
    for (const button of toolbar.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view));
  }
  for (const [view, label] of [['now','Running'], ['needs_you','Paused'], ['finished','Completed']]) {
    const button = element(doc, 'button', label);
    button.dataset.view = view;
    button.onclick = () => select(view);
    toolbar.append(button);
  }
  for (const label of ['Costs', 'New build', 'Tools']) {
    const button = element(doc, 'button', label);
    if (label === 'Costs') button.className = 'tools';
    button.disabled = true;
    button.title = 'Available in the Mac app';
    toolbar.append(button);
  }
  search.oninput = () => select(ledger.dataset.view);
  select('now');
  root.append(style);
  section.append(toolbar, ledger);
  return {stage, start: () => {}};
}

export async function prepareDesktopRoom(host, view, options) {
  const {work, books, adapter, go, initial} = options;
  const render = {lineage: mountLineage, compare: mountCompare, preparation: mountPreparation, 'run-room': mountRunRoom}[view];
  const doc = host.ownerDocument;
  const result = await render(host, work, adapter, go, initial, options);
  result.stage.classList.add('desktop-room-stage');
  if (view === 'compare') return result;
  const name = {lineage: 'Lineage', preparation: 'Import', 'run-room': 'Run Room'}[view];
  const nav = element(doc, 'header');
  nav.className = 'desktop-room-controls';
  nav.append(element(doc, 'h1', name));
  if (work) {
    const bookPicker = selector(doc, view === 'preparation' ? 'Published book' : 'Book', books.map(book => [book.slug, book.title]), work.slug);
    bookPicker.input.onchange = () => go('#' + new URLSearchParams({view, book: bookPicker.input.value}));
    nav.append(bookPicker.label);
  }
  return {nav, ...result};
}
