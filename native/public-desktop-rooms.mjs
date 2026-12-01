import {savedVariants, ORIGINAL} from '../saved-translations.mjs';
import {ancestors} from '../library-core.mjs';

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

export function translatedSheets(work) {
  const depth = row => Number(row.id.match(/_L(\d+)_/)?.[1] || 1);
  return layers.flatMap(layer => {
    const sheets = work.units.filter(unit => unit.layer === layer && savedVariants(unit).length);
    return layer === 'MC' ? sheets.sort((a,b) => depth(b) - depth(a)) : sheets;
  });
}

function relatedSource(work, sheet) {
  const branch = ancestors(work, sheet.id);
  return work.sources.find(row => branch.has(row.chapter_id) || branch.has(row.id));
}

async function compareViewer(host) {
  const doc = host.ownerDocument;
  const [{default: mount}, {stage, root}, markup] = await Promise.all([
    import('./reference-viewer.mjs'),
    surface(host, './reference-viewer.css', doc => element(doc, 'div')),
    fetch(new URL('./reference-viewer.html', import.meta.url)).then(response => {
      if (!response.ok) throw Error('The Axiom Viewer could not be loaded.');
      return response.text();
    }),
  ]);
  root.querySelector('div').innerHTML = markup;
  return {stage, root, mount, doc};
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
  const sheets = translatedSheets(work);
  const [{default: mount}, {stage, root}, viewer] = await Promise.all([
    import('./study-desk.mjs'), surface(host, './study-desk.css', doc => {
      const desk = element(doc, 'section');
      desk.setAttribute('data-study-desk', '');
      desk.className = 'study-desk';
      return desk;
    }), compareViewer(host),
  ]);
  const doc = host.ownerDocument;
  if (!sheets.length) {
    return {stage: element(doc, 'p', 'This book has one published reading. Choose a book with a saved translation to compare it side by side.'), start: () => {}};
  }
  const sheetPicker = selector(doc, 'Reading', sheets.map(row => [row.id, `${row.layer} · ${row.title}`]), initial || sheets[0].id);
  let sheet = sheets.find(row => row.id === sheetPicker.input.value) || sheets[0];
  let source = relatedSource(work, sheet) || work.sources[0];
  let rendition = savedVariants(sheet)[0]?.id;
  let finish, closeViewer;
  const wrap = element(doc, 'div');
  stage.style.height = '100%';
  wrap.append(stage, viewer.stage);
  const track = sheets.map(row => ({id: row.id, layer: row.layer, title: row.title, order: row.order}));
  function paint() {
    const variants = adapter.paneLanguages(sheet.id, original(work));
    const version = variants.options.find(option => option.id === rendition) || variants.options.find(option => option.id !== ORIGINAL);
    const chapter = source && {...adapter.chapter(source.id, original(work)), work_id: work.id, work_title: work.title, author: work.author,
      compare_scope: 'compare:source', compare_options: work.sources.map(row => ({id: row.id, layer: 'SOURCE', title: row.title}))};
    const saved = options.saved(), favourites = new Set(saved.favourites);
    if (chapter) chapter.bookmarks = saved.bookmarks.filter(mark => mark.work_id === work.id && mark.care_unit_id === source.id);
    const axiomMarks = {};
    const panes = [[ORIGINAL, variants.options.find(option => option.id === ORIGINAL)?.label || 'Original'],
      [version.id, version.label]].map(([id, label]) => {
      const projected = adapter.unit(sheet.id, {paneVersions: {[sheet.id]: id}});
      const reading = id === ORIGINAL ? 'original' : 'translation';
      axiomMarks['compare:' + reading] = Object.fromEntries(projected.sections.flatMap(section =>
        section.items.map(item => [item.id,favourites.has(item.id)])));
      return {reading, label, track, work_title: work.title, selected: sheet.id,
        bookmarked: saved.bookmarks.some(mark => mark.work_id === work.id && mark.care_unit_id === sheet.id && !mark.passage_id),
        sheet: {...projected, work_id: work.id, work_title: work.title, author: work.author, compare_scope: 'compare:' + reading},
        versions: projected.sheet_versions, sealed: false};
    });
    finish?.();
    finish = mount({parentElement: root, data: {mode: 'compare', layer: sheet.layer, compare_panes: panes, compare_source: chapter, compare_axiom_bookmarks: axiomMarks},
      setTriggerValue(kind, action) {
        if (kind === 'seek') {
          const next = sheets.find(row => row.id === action.sheet);
          if (next) {
            sheet = next;
            sheetPicker.input.value = sheet.id;
            rendition = savedVariants(sheet)[0]?.id;
            if (sheet.layer !== 'WB') source = relatedSource(work, sheet) || source;
            paint();
          }
        } else if (action.action === 'bookmark' || action.action === 'source_bookmark') {
          options.mark('bookmark_action',{action:'toggle',work_id:work.id,care_unit_id:action.sheet,passage_id:action.passage,active:action.active});
          paint();
        } else if (action.action === 'axiom_bookmark') {
          options.mark('axiom_favourite_action',{work_id:work.id,care_item_id:action.id,active:action.active});
          paint();
        } else if (action.action === 'close_reading') {
          go('#' + new URLSearchParams({book:work.slug,unit:sheet.id}));
        } else if (action.action === 'source') {
          source = work.sources.find(row => row.id === action.sheet) || source;
          paint();
        } else if (action.action === 'version' && action.reading === 'translation' && action.version !== ORIGINAL) {
          rendition = action.version;
          paint();
        } else if (['route', 'return_to_reading', 'open_reading'].includes(action.action)) {
          const params = new URLSearchParams({book: work.slug});
          if (action.sheet && !action.id) params.set(work.sources.some(row => row.id === action.sheet) ? 'source' : 'unit', action.sheet);
          if (action.id) params.set('ref', action.id);
          go('#' + params);
        }
      }});
  }
  sheetPicker.input.onchange = () => {
    sheet = sheets.find(row => row.id === sheetPicker.input.value) || sheets[0];
    rendition = savedVariants(sheet)[0]?.id;
    if (sheet.layer !== 'WB') source = relatedSource(work, sheet) || source;
    paint();
  };
  function showAxiom(event) {
    const {id, scope, kind} = event.detail || {};
    if (!scope?.startsWith('compare:') || adapter.index.nodes.get(id)?.work?.id !== work.id) return;
    const state = scope === 'compare:translation' ? {paneVersions: {[sheet.id]: rendition}} : original(work);
    const card = {...adapter.card(id, {state}), scope, favourite:options.saved().favourites.includes(id),
      writing_available:Boolean(options.writeBeside)};
    closeViewer?.();
    closeViewer = viewer.mount({parentElement: viewer.root, data: {
      studio_mode: true, comparison: {}, references: [card], default_id: id, default_kind: kind, default_scope: scope,
      follow_default: true, ephemeral_workspace: true,
    }, setTriggerValue(kind,value) {
      const node = adapter.index.nodes.get(value.id);
      if (kind !== 'action' || node?.work?.id !== work.id) return;
      if (value.type === 'favourite') {
        options.mark('axiom_favourite_action',{care_item_id:node.id,active:value.active});
        paint();
      } else if (value.type === 'studio_open_reference' || value.type === 'studio_open_sheet') {
        options.openReference(node,value.type === 'studio_open_reference');
      } else if (value.type === 'write_beside_axiom') options.writeBeside?.(value.nonce);
    }});
  }
  return {stage: wrap, controls: sheetPicker.label, start: () => {
    const win = viewer.doc.defaultView;
    win.addEventListener('care-reference-select', showAxiom);
    paint();
    return () => {
      win.removeEventListener('care-reference-select', showAxiom);
      finish?.();
      closeViewer?.();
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
  const [{default: mount}, {stage, root}] = await Promise.all([
    import('./run-terminal.mjs'), surface(host, './run-terminal.css', doc => {
      const terminal = element(doc, 'section');
      terminal.className = 'jade-terminal';
      terminal.setAttribute('data-run-terminal', '');
      return terminal;
    }),
  ]);
  return {stage, start: () => mount({parentElement: root, data: {
    variant: 'room', process_id: 'beta-run-preview', preview: true, expanded: true,
    status: 'ready', status_line: 'Run Room preview', lines: ['Choose a source and prepare a CARE build in the Mac app.'],
  }})};
}

export async function prepareDesktopRoom(host, view, options) {
  const {work, books, adapter, go, initial} = options;
  const render = {lineage: mountLineage, compare: mountCompare, preparation: mountPreparation, 'run-room': mountRunRoom}[view];
  const doc = host.ownerDocument;
  const name = {lineage: 'Lineage', compare: 'CARE Compare', preparation: 'Import', 'run-room': 'Run Room'}[view];
  const nav = element(doc, 'header');
  nav.className = 'desktop-room-controls';
  nav.append(element(doc, 'h1', name));
  if (work) {
    const bookPicker = selector(doc, view === 'preparation' ? 'Published book' : 'Book', books.map(book => [book.slug, book.title]), work.slug);
    bookPicker.input.onchange = () => go('#' + new URLSearchParams({view, book: bookPicker.input.value}));
    nav.append(bookPicker.label);
  }
  const result = await render(host, work, adapter, go, initial, options);
  if (result.controls) nav.append(result.controls);
  const notes = {compare: 'Compare the published reading and its saved translation.'};
  if (notes[view]) nav.append(element(doc, 'p', notes[view]));
  result.stage.classList.add('desktop-room-stage');
  return {nav, ...result};
}
