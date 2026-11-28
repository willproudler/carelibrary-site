// Each open Library pane owns its trail, including visits inside its embedded reader.
function createLibraryPaneHistory(container, restore) {
  const back = container?.querySelector?.('[data-pane-history="back"]');
  const forward = container?.querySelector?.('[data-pane-history="forward"]');
  const fields = [
    "view", "work", "chapter", "unit", "ref", "routes", "archived", "study_set", "connection",
    "connection_ref", "connection_pane", "field", "member", "pane", "focus_axiom", "focus_passage", "inspect_kind",
    "inspect_id", "inspect_surface", "inspect_scope", "source_original", "q", "cite", "id",
    "import", "import_stage", "process", "care_studio_numogram",
  ];
  const entries = [];
  let index = -1;
  let detach;
  let replayShelf;
  let connectedShelf;

  function key(entry) {
    if (!entry.route) return JSON.stringify([entry.manuscript ? "manuscript" : "run", entry.request]);
    return JSON.stringify([...fields.map(field => entry.route[field] || ""), entry.fragment || entry.route.fragment || ""]);
  }
  function paint() {
    if (back) back.disabled = index < 1;
    if (forward) forward.disabled = index < 0 || index === entries.length - 1;
  }
  function matches(entry) {
    return index >= 0 && key(entries[index]) === key(entry);
  }
  function visit(entry, {replace = false} = {}) {
    if (replace && index >= 0) {
      entries[index] = entry;
      return;
    }
    if (matches(entry)) {
      const old = entries[index].shelfView;
      const next = entry.shelfView;
      if (!old || !next || (old.kind === next.kind && old.scope === next.scope && old.identity === next.identity)) {
        entries[index] = old && !next ? {...entry, shelfView: old} : entry;
        return;
      }
    }
    replayShelf = null;
    entries.splice(index + 1, entries.length, entry);
    if (entries.length > 40) entries.shift();
    index = entries.length - 1;
    paint();
  }
  function move(delta) {
    if (Math.abs(delta) !== 1) return false;
    const current = entries[index];
    if (current?.shelfView) connectedShelf?.checkpoint();
    const next = index + delta;
    if (next < 0 || next >= entries.length) return false;
    const target = entries[next];
    if (current?.shelfView && target.shelfView && matches(target) && connectedShelf?.restore(target.shelfView)) {
      index = next;
      replayShelf = null;
      paint();
      return true;
    }
    disconnect();
    index = next;
    replayShelf = entries[index].shelfView;
    paint();
    restore(entries[index]);
    return true;
  }
  function disconnect() {
    detach?.();
    detach = null;
  }
  function clear() {
    disconnect();
    replayShelf = null;
    entries.length = 0;
    index = -1;
    paint();
  }
  function watch(frame, base, request, onRoute) {
    disconnect();
    let active = true;
    let lastHref = "";
    let undo = [];
    function currentHref() {
      try { return frame.contentWindow.location.href; }
      catch { return ""; }
    }
    function sample() {
      if (!active) return;
      let url;
      try { url = new URL(currentHref()); }
      catch { return; }
      if (url.origin !== base.origin || url.pathname !== base.pathname || url.href === lastHref ||
          url.searchParams.get("care_studio_embed") !== "1" ||
          url.searchParams.get("care_studio_request") !== request) return;
      lastHref = url.href;
      const route = {};
      for (const field of fields) {
        const value = url.searchParams.get(field);
        if (value && value.length <= 2048) route[field] = value;
      }
      if (Object.keys(route).length) onRoute(route, url.hash);
    }
    function unbind() {
      connectedShelf = null;
      for (const remove of undo) {
        try { remove(); } catch { /* A cross-origin navigation may have replaced the document. */ }
      }
      undo = [];
    }
    function bind() {
      if (!active) return;
      unbind();
      let child, history, doc;
      try {
        child = frame.contentWindow;
        if (!child || new URL(currentHref()).origin !== base.origin) return;
        history = child.history;
        doc = frame.contentDocument;
      } catch { return; }
      // Streamlit changes the active reading via replaceState, which emits no popstate.
      // Scope the wrappers to this child document and release them on replacement.
      for (const name of ["pushState", "replaceState"]) {
        const original = history?.[name];
        if (typeof original !== "function") continue;
        const wrapped = function (...args) {
          const result = original.apply(this, args);
          sample();
          return result;
        };
        history[name] = wrapped;
        undo.push(() => { if (history[name] === wrapped) history[name] = original; });
      }
      for (const event of ["popstate", "hashchange"]) {
        child.addEventListener?.(event, sample);
        undo.push(() => child.removeEventListener?.(event, sample));
      }
      sample();
      if (!doc?.dispatchEvent || !child.CustomEvent) return;
      let restoreQueued = false;
      let restoring = false;
      connectedShelf = {
        checkpoint() { doc.dispatchEvent(new child.CustomEvent("care-pane-shelf-ready")); },
        restore(view) {
          if (!active || !lastHref || currentHref() !== lastHref) return false;
          restoring = true;
          try {
            const event = new child.CustomEvent("care-pane-shelf-restore", {cancelable: true, detail: {view}});
            return !doc.dispatchEvent(event);
          } finally { restoring = false; }
        },
      };
      function shelfChanged(event) {
        const shelf = event.detail;
        const current = entries[index];
        if (!active || restoring || !lastHref || currentHref() !== lastHref || !["library", "assistant"].includes(current?.route?.view) ||
            shelf?.version !== 1 || !["library_shelf", "source_shelf"].includes(shelf.kind) ||
            typeof shelf.scope !== "string" || typeof shelf.identity !== "string" || !shelf.shelf) return;
        // Keep the shelf's data without retaining objects from a discarded iframe.
        const snapshot = {...shelf, shelf: {...shelf.shelf}};
        if (!replayShelf) {
          visit({...current, shelfView: snapshot});
          return;
        }
        if (restoreQueued) return;
        restoreQueued = true;
        const target = replayShelf;
        // A freshly rendered shelf may publish before it finishes wiring its restore listener.
        queueMicrotask(() => {
          restoreQueued = false;
          if (!active || frame.contentDocument !== doc || target !== replayShelf) return;
          replayShelf = null;
          if (!connectedShelf?.restore(target)) entries[index] = {...entries[index], shelfView: snapshot};
        });
      }
      doc.addEventListener("care-pane-shelf-view", shelfChanged);
      undo.push(() => doc.removeEventListener("care-pane-shelf-view", shelfChanged));
      connectedShelf.checkpoint();
    }
    frame.addEventListener("load", bind);
    detach = () => {
      active = false;
      frame.removeEventListener?.("load", bind);
      unbind();
    };
    bind();
  }
  back?.addEventListener?.("click", () => move(-1));
  forward?.addEventListener?.("click", () => move(1));
  paint();
  return {visit, move, watch, disconnect, clear, current: () => entries[index], matches};
}

function mountLineageReader(runtime, {
  data = runtime.data?.lineage_reader, work = runtime.data?.stack?.work?.id,
  sourceId = runtime.data?.stack?.active_chapter?.raw_unit_id || "",
  scope = runtime.eventScope || "", mapLink = Boolean(runtime.data?.lineage_available), sourcePin = true,
  dispatch = event => runtime.api?.setTriggerValue("book_action",event),
} = {}) {
  const {root} = runtime;
  if (!work || (!data?.kinds && !mapLink)) return () => {};
  const doc = root.ownerDocument, win = doc.defaultView;
  const controller = new AbortController();
  const bind = (type, callback, options={}) => root.addEventListener(type,callback,{capture:true,signal:controller.signal,...options});
  const send = (action, extra={}) => dispatch({
    action:"lineage_" + action, work_id:work, nonce:win.crypto?.randomUUID?.() || (Date.now() + "-" + Math.random()), ...extra,
  });
  const localAxiom = detail => (detail?.eventScope || "") === scope && detail?.ref?.kind === "axiom" &&
    detail.ref.work_id === work && detail.ref.lineage_eligible;
  if (mapLink) {
    win.addEventListener("care-reader-lineage-view", event => {
      if (localAxiom(event.detail)) event.detail.mapAvailable = true;
    },{signal:controller.signal});
    win.addEventListener("care-reader-lineage-map", event => {
      if (!localAxiom(event.detail)) return;
      event.preventDefault();
      send("map",{target:event.detail.ref.id});
    },{signal:controller.signal});
  }
  const refresh = () => win.dispatchEvent(new win.CustomEvent("care-reader-lineage-refresh",{detail:{eventScope:scope}}));
  if (!data?.kinds) {
    refresh();
    return () => controller.abort();
  }
  const icon = `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 6v3m0 0L5 13m5-4 5 4"/><circle cx="10" cy="4" r="2"/><circle cx="4" cy="15" r="2"/><circle cx="16" cy="15" r="2"/></svg>`;
  const stored = data.draft;
  if (!stored) runtime.lineageFields = null;
  let fields = runtime.lineageFields, dock = null, host = null, current = null;
  if (stored && fields?.nonce !== stored.nonce) {
    fields = {nonce:stored.nonce,kind:stored.kind,breakKind:"",body:"",restatement:"",pins:[]};
    runtime.lineageFields = fields;
  }
  const notice = message => {
    const status = dock?.querySelector("[data-lineage-status]");
    if (status) status.textContent = message;
  };
  const validate = () => {
    if (!stored || !dock || !fields) return "";
    const isChallenge = fields.kind === "challenge";
    const needsPin = ["challenge","support","correction","alternative_reading"].includes(fields.kind);
    const message = isChallenge && !fields.restatement.trim() ? "Restate the axiom first."
      : (isChallenge || fields.kind === "correction") && !fields.breakKind ? "Choose what breaks."
      : needsPin && !fields.pins.length ? "Pin at least one passage."
      : fields.kind === "alternative_reading" && !fields.pins.some(pin => pin.kind === "Passage trace") ? "Pin a passage trace shared by both readings."
      : !fields.body.trim() ? "Enter your note." : "";
    dock.querySelector("[type=submit]").disabled = Boolean(message);
    return message;
  };
  const paintPins = () => {
    dock.querySelector("[data-lineage-pins]").innerHTML = fields.pins.map((pin,index) =>
      `<div>¶ <code>${esc(pin.id)}</code> <q>${esc(pin.quote)}</q><button type="button" data-lineage-unpin="${index}" aria-label="Remove pin">×</button></div>`).join("");
    notice(validate());
  };
  const drawDock = () => {
    const form = dock.querySelector("form");
    if (form?.dataset.kind === fields.kind) {
      notice(data.result?.text || validate());
      return;
    }
    const challenge = fields.kind === "challenge", fault = challenge || fields.kind === "correction";
    const kind = data.kinds[fields.kind];
    dock.dataset.tone = fault ? "dispute" : "note";
    dock.innerHTML = `<header><button type="button" data-lineage-close aria-label="Back to axiom lineage">← Lineage</button><span>Private draft</span></header>
      <form data-kind="${esc(fields.kind)}"><h3>${esc(kind)}</h3>
        <blockquote aria-label="Recorded axiom wording"><p>${esc(stored.target.text)}</p></blockquote>
        ${challenge ? `<label><b>1 &nbsp; Say it back first</b><small>Restate the axiom in your own words</small>
          <textarea data-lineage-field="restatement" maxlength="6000" rows="3">${esc(fields.restatement)}</textarea></label>` : ""}
        ${fault ? `<fieldset><legend><b>${challenge ? "2 &nbsp; " : ""}What breaks?</b></legend><div class="lineage-breaks">
          ${Object.entries(data.breaks).map(([key,label]) => `<label><input type="radio" name="break" value="${key}" ${fields.breakKind === key ? "checked" : ""}><span>${esc(label)}</span></label>`).join("")}</div></fieldset>` : ""}
        <div class="lineage-pin-section"><b>${challenge ? "3 &nbsp; " : ""}Pin it to the text</b><small>Select words in the source pane or below.</small>
          <div data-lineage-pins></div>
          ${stored.passages.length ? `<details><summary>Source evidence · ${stored.passages.length}</summary>${stored.passages.map(passage =>
            `<article><code>¶ ${esc(passage.id)} · ${esc(passage.kind)}</code>
              <p data-lineage-evidence="${esc(passage.id)}">${esc(passage.text.slice(0,180000))}</p>
              <button type="button" data-lineage-pin>Pin selected words</button></article>`).join("")}</details>`
            : "<p>No source passage is registered for this axiom.</p>"}</div>
        <label><b>${challenge ? "4 &nbsp; Your objection" : "Your note"}</b><textarea data-lineage-field="body" maxlength="12000" rows="4">${esc(fields.body)}</textarea></label>
        <footer><span data-lineage-status role="status"></span><button type="submit">File ${esc(kind.toLowerCase())}</button></footer>
      </form>`;
    paintPins();
    if (data.result?.text) notice(data.result.text);
  };
  const floating = doc.createElement("button");
  floating.type = "button";
  floating.dataset.lineagePin = "";
  floating.className = "lineage-pin-float";
  floating.textContent = "¶ Pin to note";
  floating.hidden = true;
  if (stored && sourcePin) root.append(floating);
  let selectedPin = null;
  const pinSelection = treeRoot => {
    const tree = (treeRoot || root).getRootNode();
    const selection = tree.getSelection?.() || win.getSelection?.();
    if (!selection?.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const element = node => node.nodeType === 1 ? node : node.parentElement;
    const selector = "[data-lineage-evidence],.passage-text";
    const node = element(range.startContainer)?.closest(selector);
    if (!node || node !== element(range.endContainer)?.closest(selector) || !(treeRoot || root).contains(node)) return null;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(node);
    prefix.setEnd(range.startContainer,range.startOffset);
    const quote = range.toString();
    if (!quote.trim() || [...quote].length > 1400) return null;
    const id = node.dataset.lineageEvidence || node.closest("[data-select-passage]")?.dataset.selectPassage;
    const rawId = node.closest("[data-select-passage]")?.dataset.sourceUnit;
    const candidates = stored.passages.filter(p => p.id === id || p.id === rawId);
    for (const passage of candidates) {
      let start = passage.id === node.dataset.lineageEvidence ? prefix.toString().length : passage.text.indexOf(quote);
      if (!node.dataset.lineageEvidence && start !== passage.text.lastIndexOf(quote)) continue;
      if (start < 0 || passage.text.slice(start,start + quote.length) !== quote) continue;
      const charStart = [...passage.text.slice(0,start)].length;
      return {id:passage.id,start:charStart,end:charStart+[...quote].length,
              quote,hash:passage.hash,kind:passage.kind,rect:range.getBoundingClientRect()};
    }
    return null;
  };
  bind("pointerup", event => {
    if (!dock || event.target.closest("[data-lineage-pin]")) return;
    selectedPin = pinSelection();
    floating.hidden = !selectedPin;
    if (!floating.hidden) {
      const r = selectedPin.rect, bounds = root.getBoundingClientRect();
      floating.style.left = Math.max(6,Math.min(r.left-bounds.left,bounds.width-150)) + "px";
      floating.style.top = Math.max(5,r.top-bounds.top-34) + "px";
    }
  });
  bind("pointerdown",event => {
    if (event.target.matches("[data-lineage-pin]")) event.preventDefault();
  });
  const addPin = pin => {
    if (!pin) {notice("Select exact words in one of the available source passages.");return;}
    const {rect,...evidence} = pin;
    if (fields.pins.length >= 12) {notice("Choose up to twelve pins.");return;}
    if (!fields.pins.some(p => p.id === evidence.id && p.start === evidence.start && p.end === evidence.end)) fields.pins.push(evidence);
    selectedPin = null;
    floating.hidden = true;
    paintPins();
  };
  bind("click", event => {
    if (!event.target.closest(".lineage-pin-float")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (dock && fields) addPin(selectedPin || pinSelection());
  });

  let panelListeners = null;
  const attachPanel = panel => {
    panelListeners?.abort();
    panelListeners = new AbortController();
    const on = (type,callback) => panel.addEventListener(type,callback,{signal:panelListeners.signal});
    on("pointerdown",event => {
      if (event.target.closest("[data-lineage-pin]")) event.preventDefault();
    });
    on("click",event => {
      const target = event.target.closest("button");
      if (!target) return;
      if (target.dataset.lineageOpen) send("open",{target:current.id,kind:target.dataset.lineageOpen,source_id:sourceId});
      else if (target.hasAttribute("data-lineage-close")) send("close");
      else if (target.hasAttribute("data-lineage-map")) send("map",{target:current.id});
      else if (target.dataset.lineageThread) send("thread",{note:target.dataset.lineageThread});
      else if (fields && dock && target.hasAttribute("data-lineage-unpin")) {
        fields.pins.splice(Number(target.dataset.lineageUnpin),1);
        paintPins();
      } else if (fields && dock && target.hasAttribute("data-lineage-pin")) addPin(pinSelection(panel));
    });
    on("change",event => {
      if (event.target.matches("[data-lineage-note-kind]") && event.target.value in data.kinds) {
        send("open",{target:current.id,kind:event.target.value,source_id:sourceId});
      } else if (dock && event.target.name === "break") {
        fields.breakKind=event.target.value;
        notice(validate());
      }
    });
    on("input",event => {
      const key = event.target.dataset.lineageField;
      if (dock && key) {fields[key]=event.target.value;notice(validate());}
    });
    on("keydown",event => {
      if (dock?.contains(event.target) && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        dock.querySelector("form")?.requestSubmit();
      }
    });
    on("submit",event => {
      if (!dock?.contains(event.target) || !stored) return;
      event.preventDefault();
      if (validate()) return;
      send("file",{target:stored.target.id,target_version:stored.target.version,target_hash:stored.target.hash,
        kind:fields.kind,break_kind:fields.breakKind,restatement:fields.restatement,body:fields.body,pins:fields.pins});
    });
  };
  win.addEventListener("care-reader-lineage-view", event => {
    const detail = event.detail || {}, ref = detail.ref;
    if (scope !== (detail.eventScope||"")) return;
    const available = ref?.kind === "axiom" && ref.work_id === work && ref.lineage_eligible;
    const panel = available && detail.host;
    if (!panel) {
      dock = null;
      selectedPin = null;
      floating.hidden = true;
    }
    if (!available) return;
    event.preventDefault();
    if (!panel) return;
    if (host !== panel) attachPanel(panel);
    host = panel;
    current = ref;
    const draft = stored?.target.id === ref.id ? stored : null;
    const result = data.result?.target === ref.id ? data.result : null;
    const mark = data.marks[ref.id];
    const key = JSON.stringify([work,ref.id,ref.text,draft?.nonce,result,mark]);
    if (panel.dataset.lineageKey !== key) {
      panel.dataset.lineageKey = key;
      const trace = [...root.querySelectorAll("[data-select-axiom]")]
        .find(card => card.dataset.selectAxiom === ref.id)?.querySelector(".axiom-trace")?.textContent;
      panel.innerHTML = draft
        ? '<div data-lineage-compose></div>'
        : `<div class="crv-lineage-summary"><header><span class="crv-lineage-glyph">${icon}</span><div><h3>Axiom lineage</h3><code>${esc(ref.id)}</code></div></header>
          <blockquote>${esc(ref.text)}</blockquote>
          <div class="crv-lineage-record"><span>Recorded evidence</span><span>${esc(trace || (mapLink ? "See the reading map" : "Available when drafting a note"))}</span></div>
          ${mark?.count ? `<div class="crv-lineage-record"><span>${mark.count} ${mark.count === 1 ? "note" : "notes"}${mark.open ? ` · ${mark.open} open` : ""}</span>
            <button type="button" data-lineage-thread="${esc(mark.id)}">Open thread ↗</button></div>` : ""}
          ${result ? `<p class="crv-lineage-result" role="status">${esc(result.text)}</p>` : ""}
          <div class="crv-lineage-actions">
            <button type="button" data-lineage-open="challenge"><span aria-hidden="true">†</span> Challenge</button>
            <select data-lineage-note-kind aria-label="Add another kind of note">
              <option value="">Add a note…</option>
              ${Object.entries(data.kinds).filter(([kind]) => kind !== "challenge").map(([kind,label]) => `<option value="${esc(kind)}">${esc(label)}</option>`).join("")}
            </select>
            ${mapLink ? '<button type="button" data-lineage-map>Open map ↗</button>' : ""}
          </div></div>`;
    }
    dock = panel.querySelector("[data-lineage-compose]");
    if (dock) {
      const isNew = !dock.querySelector("form");
      drawDock();
      if (isNew) win.requestAnimationFrame(() => {
        const field = panel.querySelector("textarea");
        if (!panel.hidden && field && !field.closest("[hidden]")) field.focus({preventScroll:true});
      });
    }
  },{signal:controller.signal});
  refresh();
  return () => {controller.abort();panelListeners?.abort();floating.remove();};
}

const axiomMapPageSize = 64;
const axiomMapTimeout = 20_000;
const axiomMapLayers = new Set(["CH","CL","MC","WB"]);
const axiomMapDirections = ["incoming","outgoing"];

function createLineageAxiomMap(readingKey) {
  return {readingKey, sheet:"", pinned:"", hover:"", focus:"", inflight:null, records:new Map(), sections:new Map(),
    scroll:null};
}

function refreshLineageAxiomMap(state, readingKey) {
  if (state.readingKey === readingKey) return;
  state.readingKey = readingKey;
  state.records.clear();
  state.inflight = null;
  state.hover = "";
  state.focus = state.pinned;
}

function axiomMapSheets(graph) {
  return graph.nodes.filter(node => axiomMapLayers.has(node.layer) && node.status !== "unresolved");
}

function axiomMapInitialSheet(graph, current) {
  const sheets = axiomMapSheets(graph);
  return sheets.find(node => node.id === current || node.source_raw_unit_id === current)?.id ||
    sheets.find(node => node.layer === "CH")?.id || sheets[0]?.id || "";
}

function axiomMapSections(state) {
  if (!state.sections.has(state.sheet)) state.sections.set(state.sheet,new Map());
  return state.sections.get(state.sheet);
}

function axiomMapSelect(state, id, axiom="") {
  if (id !== state.sheet) {
    state.sheet = id;
    state.scroll = null;
    state.pinned = "";
  }
  state.hover = "";
  state.focus = axiom;
  axiomMapReveal(state);
}

function axiomMapReveal(state) {
  const record = state.records.get(state.sheet);
  if (!record || record.error) return;
  const [first] = record.sheet.sections;
  const levels = axiomMapSections(state);
  if (first && !record.sheet.sections.some(section => levels.has(section.id))) levels.set(first.id,axiomMapPageSize);
  const item = record.items.get(state.focus);
  if (!item || item.unitId !== state.sheet) {
    if (state.focus) state.focus = state.pinned = "";
    return;
  }
  const limit = Math.ceil((item.index + 1) / axiomMapPageSize) * axiomMapPageSize;
  levels.set(item.sectionId,Math.max(levels.get(item.sectionId) || 0,limit));
  state.pinned = item.id;
}

function indexLineageAxiomSheet(payload) {
  const items = new Map(Object.entries(payload.related || {}));
  const adjacent = new Map();
  for (const section of payload.sheet.sections || []) {
    section.items.forEach((item,index) => items.set(item.id,{
      ...item, index, unitId:payload.sheet.id, section:section.name, sectionId:section.id,
    }));
  }
  for (const {source,target} of payload.edges || []) {
    if (source === target || !items.has(source) || !items.has(target)) continue;
    for (const id of [source,target]) {
      if (!adjacent.has(id)) adjacent.set(id,{incoming:new Set(),outgoing:new Set()});
    }
    adjacent.get(source).outgoing.add(target);
    adjacent.get(target).incoming.add(source);
  }
  return {...payload,items,adjacent};
}

function receiveLineageAxiomMap(state, payload) {
  const request = state.inflight;
  if (!request || !payload || request.id !== payload.sheet?.id || request.request !== payload.request) return;
  state.inflight = null;
  state.records.set(request.id,indexLineageAxiomSheet(payload));
  // Keep recently inspected sheets instant without retaining every axiom
  // in a long book's browser session.
  if (state.records.size > 8) {
    const discard = [...state.records.keys()].find(id => id !== state.sheet && id !== request.id);
    if (discard) state.records.delete(discard);
  }
  axiomMapReveal(state);
}

function nextLineageAxiomMapRequest(state, request, now) {
  if (!state.sheet || state.inflight || state.records.has(state.sheet)) return null;
  state.inflight = {id:state.sheet,request,since:now};
  return state.inflight;
}

function expireLineageAxiomMapRequest(state, request) {
  if (state.inflight !== request) return false;
  state.inflight = null;
  if (state.sheet === request.id) {
    state.records.set(request.id,{error:"This sheet took too long to load."});
    return true;
  }
  return false;
}

function axiomMapCurrent(state) {
  const record = state.records.get(state.sheet);
  const item = record?.items?.get(state.pinned || state.hover);
  return {record,item,links:record?.adjacent?.get(item?.id)};
}

function axiomMapSheetOptions(graph, current) {
  return mapColumns(axiomMapSheets(graph)).map(group =>
    `<optgroup label="${esc(group.name)}">${group.rows.map(node =>
      `<option value="${esc(node.id)}"${node.id === current ? " selected" : ""}>${esc(node.title || node.id)}</option>`
    ).join("")}</optgroup>`).join("");
}

function axiomMapRow(item, act, direction="") {
  const address = item.address || short(item.id,24);
  return `<button type="button" class="ln-am-claim" data-act="${act}" data-id="${esc(item.id)}"
    ${direction ? `data-am-endpoint="${direction}"` : 'data-am-card aria-pressed="false"'}>
    <code>${esc(address)}</code><span>${esc(item.text || item.id)}</span></button>`;
}

function axiomMapClaims(state, record) {
  const levels = axiomMapSections(state);
  if (!record.sheet.sections.length) return '<p class="ln-am-empty">No axioms are recorded on this sheet.</p>';
  return record.sheet.sections.map(section => {
    const limit = levels.get(section.id) || 0;
    const rest = Math.max(0,section.items.length - limit);
    const label = section.name || (section.number ? "Section " + section.number : "Axioms");
    return `<section class="ln-am-section">
      <button type="button" class="ln-am-section-title" data-act="am-section" data-id="${esc(section.id)}" aria-expanded="${Boolean(limit)}">
        <i aria-hidden="true">${limit ? "−" : "+"}</i><span>${esc(label)}</span><small>${section.items.length}</small>
      </button>
      ${limit ? `<div class="ln-am-claims">${section.items.slice(0,limit).map(item => axiomMapRow(item,"am-axiom")).join("")}
        ${rest ? button("am-more",`Show ${Math.min(rest,axiomMapPageSize)} more`,section.id,'class="ln-am-more"') : ""}</div>` : ""}
      </section>`;
  }).join("");
}

function lineageAxiomMapMarkup(data,state) {
  const node = data.graph.nodes.find(row => row.id === state.sheet);
  const record = state.records.get(state.sheet);
  const body = record?.error
    ? `<div class="ln-am-empty" role="status"><p>${esc(record.error)}</p>${button("am-retry","Retry")}</div>`
    : record ? axiomMapClaims(state,record) : '<p class="ln-am-empty" role="status">Loading axioms…</p>';
  return `<section class="ln-axiom-map" aria-label="Axiom map for ${esc(data.graph.book.title)}">
    <header class="ln-am-toolbar"><label>Sheet
      <select data-change="am-sheet" aria-label="Axiom map sheet">${axiomMapSheetOptions(data.graph,state.sheet)}</select></label>
      ${record?.items && !record.error ? `<span>${record.sheet.sections.reduce((total,section) => total + section.items.length,0)} axioms</span>` : ""}
    </header>
    <div class="ln-am-layout">
      <div class="ln-am-scroll" data-am-scroll="${esc(state.sheet)}" tabindex="0" aria-label="Scrollable axiom map">
        <div class="ln-am-scene" data-am-scene>
          <svg class="ln-am-wires" data-am-wires aria-hidden="true"></svg>
          <section class="ln-am-lane" aria-label="Incoming links"><h3>Incoming</h3><div data-am-lane="incoming"></div></section>
          <section class="ln-am-lane ln-am-sheet" aria-label="Selected sheet" data-am-sheet data-layer="${esc(node?.layer)}" style="${node ? layerStyle(node) : ""}">
            <header><span>${node ? esc(layerLabel(node)) : ""}</span><h2>${esc(node?.title || state.sheet)}</h2></header>
            ${body}
          </section>
          <section class="ln-am-lane" aria-label="Outgoing links"><h3>Outgoing</h3><div data-am-lane="outgoing"></div></section>
        </div>
      </div>
      <aside class="ln-am-inspector" data-am-inspector aria-label="Axiom reading" tabindex="0"></aside>
    </div>
  </section>`;
}

function axiomMapNeighborMarkup(graph, current, direction) {
  const byId = new Map(axiomMapSheets(graph).map(node => [node.id,node]));
  const ids = direction === "incoming" ? byId.get(current)?.parents || [] :
    [...byId.values()].filter(node => node.parents.includes(current)).map(node => node.id);
  const cards = ids.map(id => byId.get(id)).filter(Boolean).map(node =>
    `<button type="button" class="ln-am-neighbor" data-act="am-sheet" data-id="${esc(node.id)}"
      data-layer="${esc(node.layer)}" style="${layerStyle(node)}">
      <small>${esc(layerLabel(node))}</small><strong>${esc(node.title || node.id)}</strong></button>`
  ).join("");
  return cards ? `<div class="ln-am-neighbors"><p>Related sheets</p>${cards}</div>` : "";
}

function axiomMapLinkedMarkup(graph, state, record, links, direction) {
  if (!links?.size) return '<p class="ln-am-empty">No direct axiom links recorded.</p>';
  const byId = new Map(graph.nodes.map(node => [node.id,node]));
  const sections = new Map();
  for (const id of links) {
    const item = record.items.get(id);
    if (!sections.has(item.unitId)) sections.set(item.unitId,new Map());
    const sheet = sections.get(item.unitId), section = item.section || "";
    if (!sheet.has(section)) sheet.set(section,[]);
    sheet.get(section).push(item);
  }
  return [...sections].map(([id,group]) => {
    const node = byId.get(id);
    const title = id === state.sheet ? "Same sheet" : node?.title || id;
    return `<section class="ln-am-linked" data-layer="${esc(node?.layer)}" style="${node ? layerStyle(node) : ""}">
      <header>${esc(title)}</header>
      ${[...group].map(([name,items]) => `<div class="ln-am-linked-section">
        ${name ? `<small>${esc(name)}</small>` : ""}${items.map(item => axiomMapRow(item,"am-follow",direction)).join("")}</div>`).join("")}
    </section>`;
  }).join("");
}

function paintLineageAxiomMap(root, state, data) {
  const map = root.querySelector(".ln-axiom-map");
  if (!map) return;
  const scroll = map.querySelector("[data-am-scroll]");
  const height = scroll.clientHeight + "px";
  if (scroll.style.getPropertyValue("--am-view-height") !== height) scroll.style.setProperty("--am-view-height",height);
  const {record,item,links} = axiomMapCurrent(state);
  const inspector = map.querySelector("[data-am-inspector]");
  const key = item?.id || "";
  const changed = inspector.dataset.amCurrent !== key;
  if (changed) {
    inspector.dataset.amCurrent = key;
    for (const direction of axiomMapDirections) {
      map.querySelector(`[data-am-lane="${direction}"]`).innerHTML = item
        ? axiomMapLinkedMarkup(data.graph,state,record,links?.[direction],direction)
        : axiomMapNeighborMarkup(data.graph,state.sheet,direction);
    }
    inspector.scrollTop = 0;
    inspector.innerHTML = item
      ? `<header><span>${esc(item.section)}</span><code>${esc(item.address || short(item.id,24))}</code></header>
        <blockquote>${esc(item.text || item.id)}</blockquote>
        <footer><span>${links?.incoming.size || 0} in · ${links?.outgoing.size || 0} out</span>
          ${button("am-read","Open in Library",item.id)}</footer>`
      : '<p class="ln-am-empty">Hover or focus an axiom to read it and see its direct links. Click to keep it in view.</p>';
  }
  if (changed || inspector.dataset.amPinned !== state.pinned) {
    inspector.dataset.amPinned = state.pinned;
    for (const card of map.querySelectorAll("[data-am-card]")) {
      card.toggleAttribute("data-am-current",key === card.dataset.id);
      card.setAttribute("aria-pressed",String(state.pinned === card.dataset.id));
    }
  }
  paintLineageAxiomWires(map,state,item);
}

function axiomMapWire(from, to, direction, loop) {
  const startY = (from.top + from.bottom) / 2, endY = (to.top + to.bottom) / 2;
  let startX = from.right, endX = to.left, controlX, finishX, angle = 1;
  if (loop) {
    endX = to.right;
    controlX = finishX = Math.max(startX,endX) + 24;
    angle = -1;
  } else {
    controlX = finishX = (startX + endX) / 2;
  }
  const path = `M ${startX} ${startY} C ${controlX} ${startY} ${finishX} ${endY} ${endX} ${endY}`;
  const arrow = `M ${endX - angle * 6} ${endY - 3} L ${endX} ${endY} L ${endX - angle * 6} ${endY + 3}`;
  return `<path class="ln-am-wire" data-direction="${direction}" d="${path} ${arrow}"/>`;
}

function paintLineageAxiomWires(map,state,item) {
  const svg = map.querySelector("[data-am-wires]");
  const scene = map.querySelector("[data-am-scene]");
  const current = scene.querySelector("[data-am-card][data-am-current]");
  if (!current || !item) {svg.innerHTML = ""; return;}
  const {left,top,width,height} = scene.getBoundingClientRect();
  const viewport = map.querySelector("[data-am-scroll]").getBoundingClientRect();
  const sheetBounds = map.querySelector("[data-am-sheet]").getBoundingClientRect();
  const laneBounds = Object.fromEntries(axiomMapDirections.map(direction =>
    [direction,map.querySelector(`[data-am-lane="${direction}"]`).getBoundingClientRect()]));
  const anchorVisible = (rect,bounds) => {
    const y = (rect.top + rect.bottom) / 2;
    return rect.left < bounds.right && rect.right > bounds.left && y >= bounds.top && y <= bounds.bottom;
  };
  const offset = (rect, frame) => {
    return {left:frame.left-left,right:frame.right-left,top:rect.top-top,bottom:rect.bottom-top};
  };
  const currentRect = current.getBoundingClientRect();
  if (!anchorVisible(currentRect,viewport)) {svg.innerHTML = ""; return;}
  const centre = offset(currentRect,sheetBounds);
  const local = new Map([...scene.querySelectorAll("[data-am-card]")].map(card => [card.dataset.id,card]));
  const record = state.records.get(state.sheet);
  const paths = [];
  for (const target of scene.querySelectorAll("[data-am-endpoint]")) {
    const id = target.dataset.id, direction = target.dataset.amEndpoint;
    const candidate = record.items.get(id)?.unitId === item.unitId && local.get(id);
    const localRect = candidate?.getBoundingClientRect?.();
    const inside = localRect && anchorVisible(localRect,viewport);
    const rect = inside ? localRect : target.getBoundingClientRect();
    if (!anchorVisible(rect,viewport) || !inside && !anchorVisible(rect,laneBounds[direction])) continue;
    const frame = inside ? sheetBounds : target.closest(".ln-am-linked").getBoundingClientRect();
    const point = offset(rect,frame);
    paths.push(direction === "incoming" ? axiomMapWire(point,centre,direction,Boolean(inside)) :
      axiomMapWire(centre,point,direction,Boolean(inside)));
  }
  svg.setAttribute("viewBox",`0 0 ${width} ${height}`);
  svg.innerHTML = paths.join("");
}

const atlasLayoutModes = {
  sections: {sheetWidth: 290, sectionHeight: 43},
  axioms: {sheetWidth: 410, sectionHeight: 40},
};
const atlasBandLabels = {RAW: "Sources", CH: "Chapters", CL: "Clusters", MC: "Macros", WB: "Whole book"};
const atlasLayerOrder = ["RAW", "CH", "CL", "MC", "WB"];
const atlasSort = new Intl.Collator("en", {numeric: true});
const atlasCellSize = 128;
const atlasSheetInsets = {inset: 13, gap: 13, headHeight: 61, dotPitch: 16, rowPitch: 20};
const atlasBoardInsets = {padding: 32, sheetGap: 27, rowGap: 64, bandGap: 112, bandHeader: 36};

function atlasRectangle(x, y, w, h) {
  return {x, y, w, h, cx: x + w / 2, cy: y + h / 2};
}

function atlasTier(sheets, graph) {
  const order = new Map((graph?.nodes || []).map((node, index) => [node.id, {...node, index}]));
  const tiers = new Map();
  for (const sheet of sheets) {
    if (!atlasLayerOrder.includes(sheet.layer)) continue;
    const node = order.get(sheet.id);
    const level = sheet.layer === "MC" && Number.isSafeInteger(node?.mc_level) && node.mc_level > 0 ? node.mc_level : 0;
    const id = level ? `MC-L${level}` : sheet.layer;
    if (!tiers.has(id)) {
      const label = level ? `Macro L${level}` : atlasBandLabels[sheet.layer];
      tiers.set(id, {id, label, layer: sheet.layer, level, sheets: []});
    }
    tiers.get(id).sheets.push({
      ...sheet, title: node?.title || sheet.title || sheet.id, order: node?.index ?? Infinity,
      mc_color: node?.mc_color || "", mc_level: level,
    });
  }
  for (const tier of tiers.values()) {
    const numerical = tier.layer === "CL" || tier.layer === "MC";
    tier.sheets.sort((a, b) => numerical ? atlasSort.compare(a.id, b.id) : a.order - b.order);
  }
  return [...tiers.values()].sort((a, b) =>
    atlasLayerOrder.indexOf(a.layer) - atlasLayerOrder.indexOf(b.layer) || a.level - b.level);
}

function atlasMeasureSheet(sheet, layout, mode) {
  const {inset, gap, headHeight, dotPitch, rowPitch} = atlasSheetInsets;
  const columns = sheet.sections.length === 1 ? 1 : 2;
  const sectionWidth = (layout.sheetWidth - 2 * inset - gap * (columns - 1)) / columns;
  const dotColumns = Math.max(1, Math.floor((sectionWidth - 2 * inset) / dotPitch));
  const rows = [];
  let height = headHeight;
  for (let row = 0; row < sheet.sections.length; row += columns) {
    const group = sheet.sections.slice(row, row + columns);
    const rowHeight = layout.sectionHeight + (mode === "axioms"
      ? Math.max(...group.map(section => Math.ceil(section.items.length / dotColumns))) * rowPitch : 0);
    rows.push({group, height: rowHeight});
    height += rowHeight + gap;
  }
  return {...sheet, rows, sectionWidth, dotColumns, height};
}

function atlasBoardGeometry(tiers, sheetWidth) {
  const {padding, sheetGap, rowGap, bandGap, bandHeader} = atlasBoardInsets;
  const largestTier = Math.max(1, ...tiers.map(tier => tier.sheets.length));
  const idealAspect = 1.62;
  const tierBounds = tiers.map(tier => Math.max(...tier.sheets.map(sheet => sheet.height)));
  const fixedHeight = 2 * padding + tiers.length * bandHeader + Math.max(0, tiers.length - 1) * bandGap;
  let closest;
  for (let columns = 1; columns <= largestTier; columns++) {
    const gridWidth = columns * (sheetWidth + sheetGap) - sheetGap;
    const width = gridWidth + 2 * padding;
    let height = fixedHeight, heightBound = fixedHeight;
    for (let tierIndex = 0; tierIndex < tiers.length; tierIndex++) {
      const {sheets} = tiers[tierIndex];
      const rowCount = Math.ceil(sheets.length / columns);
      heightBound += tierBounds[tierIndex] * rowCount + (rowCount - 1) * rowGap;
      let tallest = 0;
      for (let index = 0; index < sheets.length; index++) {
        tallest = Math.max(tallest, sheets[index].height);
        if ((index + 1) % columns === 0 && index + 1 < sheets.length) {
          height += tallest + rowGap;
          tallest = 0;
        }
      }
      height += tallest;
    }
    const distance = Math.abs(Math.log(width / height / idealAspect));
    if (!closest || distance < closest.distance) closest = {columns, gridWidth, width, height, distance};
    // Future column counts can only widen the board and reduce this maximum
    // possible height, even if a particular rearrangement moves a tall row.
    if (Math.log(width / heightBound / idealAspect) >= closest.distance) break;
  }
  return closest;
}

function atlasSheetGeometry(sheet, x, y, layout, model) {
  const {inset, gap, headHeight, dotPitch, rowPitch} = atlasSheetInsets;
  const {sectionWidth, dotColumns} = sheet;
  const dotSize = 8;
  const count = sheet.sections.reduce((sum, section) => sum + section.items.length, 0);
  const bandSheet = {id: sheet.id, title: sheet.title, layer: sheet.layer, mc_color: sheet.mc_color,
    mc_level: sheet.mc_level, count, sectionCount: sheet.sections.length};
  let sectionY = y + headHeight;
  for (const {group, height: rowHeight} of sheet.rows) {
    for (const [column, section] of group.entries()) {
      const sectionX = x + inset + column * (sectionWidth + gap);
      const rect = atlasRectangle(sectionX, sectionY, sectionWidth, rowHeight);
      const id = JSON.stringify([sheet.id, section.id]);
      const title = section.name || (section.number ? `Section ${section.number}` : "Axioms");
      const grouped = {id, title, name: title, number: section.number, sectionId: section.id, unitId: sheet.id,
        layer: sheet.layer, mc_color: sheet.mc_color, count: section.items.length, kind: "section", ...rect};
      model.sections.push(grouped);
      model.sectionsById.set(id, grouped);
      if (model.mode === "sections") {
        model.nodes.push(grouped);
        model.nodesById.set(id, grouped);
        model.members.set(id, []);
      }
      for (const [index, item] of section.items.entries()) {
        if (model.itemToNode.has(item.id)) continue;
        if (model.mode === "sections") {
          model.itemToNode.set(item.id, id);
          model.members.get(id).push(item.id);
          continue;
        }
        const centreX = sectionX + inset + (index % dotColumns + .5) * dotPitch;
        const centreY = sectionY + layout.sectionHeight + Math.floor(index / dotColumns) * rowPitch;
        const node = {id: item.id, address: item.address, unitId: sheet.id, sectionId: section.id,
          groupId: id, section: title, layer: sheet.layer, mc_color: sheet.mc_color,
          kind: sheet.layer === "RAW" ? "passage" : "axiom",
          ...atlasRectangle(centreX - dotSize / 2, centreY - dotSize / 2, dotSize, dotSize)};
        model.itemToNode.set(item.id, item.id);
        model.nodes.push(node);
        model.nodesById.set(item.id, node);
      }
    }
    sectionY += rowHeight + gap;
  }
  const result = {...bandSheet, ...atlasRectangle(x, y, layout.sheetWidth, sheet.height)};
  model.sheets.push(result);
  model.sheetsById.set(sheet.id, result);
}

function atlasWire(source, target, internal) {
  let x1 = source.cx, y1 = source.cy, x2 = target.cx, y2 = target.cy;
  let c1x, c1y, c2x, c2y;
  if (source.id === target.id) {
    const spread = Math.min(19, source.w / 2);
    x1 -= spread;
    x2 += spread;
    y1 = y2 = source.y + 1;
    c1x = x1 - 15;
    c2x = x2 + 15;
    c1y = c2y = y1 - 31;
  } else if (internal && Math.abs(y2 - y1) >= 13) {
    const spread = Math.min(70, 17 + Math.abs(y2 - y1) * .19);
    const direction = source.cx <= target.cx ? 1 : -1;
    x1 += direction * source.w / 2;
    x2 += direction * target.w / 2;
    c1x = c2x = direction === 1 ? Math.max(x1, x2) + spread : Math.min(x1, x2) - spread;
    c1y = y1;
    c2y = y2;
  } else if (Math.abs(y2 - y1) < 13) {
    y1 = source.y;
    y2 = target.y;
    const rise = Math.min(internal ? 45 : 100, 13 + Math.abs(x2 - x1) * .21);
    c1x = x1;
    c2x = x2;
    c1y = c2y = Math.min(y1, y2) - rise;
  } else {
    const down = y2 > y1;
    y1 = down ? source.y + source.h : source.y;
    y2 = down ? target.y : target.y + target.h;
    c1x = x1;
    c2x = x2;
    c1y = c2y = (y1 + y2) / 2;
  }
  return {x1, y1, c1x, c1y, c2x, c2y, x2, y2,
    minX: Math.min(x1, c1x, c2x, x2), minY: Math.min(y1, c1y, c2y, y2),
    maxX: Math.max(x1, c1x, c2x, x2), maxY: Math.max(y1, c1y, c2y, y2)};
}

function atlasIndexEdges(layout, pairs) {
  const bySource = new Map();
  for (const [source, target] of pairs) {
    const originId = layout.itemToNode.get(source), destinationId = layout.itemToNode.get(target);
    if (originId === undefined || destinationId === undefined) continue;
    if (!layout.outgoing.has(source)) layout.outgoing.set(source, new Map());
    if (!layout.incoming.has(target)) layout.incoming.set(target, new Map());
    if (layout.outgoing.get(source).has(target)) continue;
    if (!bySource.has(originId)) bySource.set(originId, new Map());
    const edges = bySource.get(originId);
    if (!edges.has(destinationId)) {
      const origin = layout.nodesById.get(originId), destination = layout.nodesById.get(destinationId);
      const internal = origin.unitId === destination.unitId;
      const id = layout.edges.length;
      const edge = {id, source: originId, target: destinationId, count: 0, layer: destination.layer,
        kind: internal ? "internal" : "across", ...atlasWire(origin, destination, internal)};
      edges.set(destinationId, edge);
      layout.edges.push(edge);
    }
    const projected = edges.get(destinationId);
    projected.count += 1;
    layout.outgoing.get(source).set(target, projected.id);
    layout.incoming.get(target).set(source, projected.id);
  }
}

function atlasIndexNodes(nodes) {
  const grid = new Map();
  for (const node of nodes) {
    for (let y = Math.floor(node.y / atlasCellSize); y <= Math.floor((node.y + node.h) / atlasCellSize); y++) {
      for (let x = Math.floor(node.x / atlasCellSize); x <= Math.floor((node.x + node.w) / atlasCellSize); x++) {
        const key = `${x},${y}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(node);
      }
    }
  }
  return grid;
}

function buildLineageAtlas(payload, graph, mode) {
  mode = mode === "axioms" ? mode : "sections";
  const geometry = atlasLayoutModes[mode];
  const atlas = {mode, bands: [], sheets: [], sections: [], nodes: [], edges: [],
    nodesById: new Map(), sheetsById: new Map(), sectionsById: new Map(),
    members: new Map(), itemToNode: new Map(), incoming: new Map(), outgoing: new Map()};
  const tiers = atlasTier(payload?.sheets || [], graph).map(tier => ({
    ...tier, sheets: tier.sheets.map(sheet => atlasMeasureSheet(sheet, geometry, mode)),
  }));
  const {padding, sheetGap, rowGap, bandGap, bandHeader} = atlasBoardInsets;
  const {columns, gridWidth, width, height} = atlasBoardGeometry(tiers, geometry.sheetWidth);
  atlas.width = width;
  atlas.height = height;
  let y = padding;
  for (const tier of tiers) {
    const top = y;
    y += bandHeader;
    for (let start = 0; start < tier.sheets.length; start += columns) {
      const row = tier.sheets.slice(start, start + columns);
      const rowWidth = row.length * (geometry.sheetWidth + sheetGap) - sheetGap;
      const left = (atlas.width - rowWidth) / 2;
      row.forEach((sheet, index) =>
        atlasSheetGeometry(sheet, left + index * (geometry.sheetWidth + sheetGap), y, geometry, atlas));
      y += Math.max(...row.map(sheet => sheet.height)) + rowGap;
    }
    y -= rowGap;
    atlas.bands.push({id: tier.id, layer: tier.layer, label: tier.label, count: tier.sheets.length,
      ...atlasRectangle(padding, top, gridWidth, y - top)});
    y += bandGap;
  }
  atlasIndexEdges(atlas, payload?.edges || []);
  atlas.grid = atlasIndexNodes(atlas.nodes);
  return atlas;
}

function atlasNodesInBounds(layout, left, top, right, bottom) {
  const found = new Set();
  if (right < 0 || bottom < 0 || left > layout.width || top > layout.height) return [];
  for (let y = Math.floor(Math.max(0, top) / atlasCellSize); y <= Math.floor(Math.min(layout.height, bottom) / atlasCellSize); y++) {
    for (let x = Math.floor(Math.max(0, left) / atlasCellSize); x <= Math.floor(Math.min(layout.width, right) / atlasCellSize); x++) {
      for (const node of layout.grid.get(`${x},${y}`) || []) {
        if (node.x <= right && node.x + node.w >= left && node.y <= bottom && node.y + node.h >= top) found.add(node);
      }
    }
  }
  return [...found];
}

function atlasNodeAt(layout, x, y, radius = 0) {
  let closest = null, distance = Infinity;
  for (const node of atlasNodesInBounds(layout, x - radius, y - radius, x + radius, y + radius)) {
    const edgeX = Math.max(node.x - x, x - node.x - node.w, 0);
    const edgeY = Math.max(node.y - y, y - node.y - node.h, 0);
    if (edgeX * edgeX + edgeY * edgeY > radius * radius) continue;
    const squared = (node.cx - x) ** 2 + (node.cy - y) ** 2;
    if (squared < distance) {closest = node; distance = squared;}
  }
  return closest;
}

function traceLineageAtlas(layout, id, {directOnly = false} = {}) {
  const seeds = layout.mode === "sections" ? layout.members.get(id) || [] : layout.nodesById.has(id) ? [id] : [];
  const edges = new Set();
  const traverse = lookup => {
    const reached = new Set(), direct = new Set(), visited = new Set(seeds);
    const pending = [...seeds];
    for (let cursor = 0; cursor < (directOnly ? seeds.length : pending.length); cursor++) {
      for (const [item, edge] of lookup.get(pending[cursor]) || []) {
        edges.add(edge);
        const node = layout.itemToNode.get(item);
        if (node !== id) {
          reached.add(node);
          if (cursor < seeds.length) direct.add(node);
        }
        if (!visited.has(item)) {visited.add(item); pending.push(item);}
      }
    }
    return {reached, direct};
  };
  // Walk the original item graph. An aggregate edge between two sections
  // doesn't imply that each item in one cites every item in the other.
  const upstream = traverse(layout.incoming), downstream = traverse(layout.outgoing);
  return {incoming: upstream.reached, outgoing: downstream.reached, directIncoming: upstream.direct,
    directOutgoing: downstream.direct, edges};
}

const atlasColors = {
  RAW: "#ca9370", CH: "#8faed0", CL: "#83b8a7", MC: "#af9bd1", WB: "#d7ccaf",
};
const atlasInk = "#ece6ec";
const atlasInternal = "#d5ad8a";
const atlasAcross = "#a4a8c3";
const atlasHighlight = "#c9b6fc";

function lineageAtlasMarkup(data,state) {
  const payload = data.axiomAtlas;
  const mode = state.mode || "sections";
  return `<section class="ln-atlas" aria-label="Lineage connections">
    ${!payload || payload.error ? `<div class="ln-atlas-status" role="status">
      <p>${payload?.error ? esc(payload.error) : "Loading recorded connections…"}</p>
      ${payload?.error ? '<button type="button" data-atlas-action="retry">Retry</button>' : ""}
    </div>` : `<div class="ln-atlas-toolbar">
      <nav class="ln-segment" aria-label="Connection detail">
        <button type="button" data-atlas-mode="sections" aria-pressed="${mode === "sections"}">Sections</button>
        <button type="button" data-atlas-mode="axioms" aria-pressed="${mode === "axioms"}">Axioms</button>
      </nav>
      <div class="ln-atlas-jump">
        <select data-atlas-sheet aria-label="Find a sheet"></select>
        <select data-atlas-section aria-label="Find a section" hidden></select>
        <select data-atlas-axiom aria-label="Find an axiom" hidden></select>
      </div>
      <div class="ln-atlas-zoom" role="group" aria-label="Connections zoom">
        <button type="button" data-atlas-action="out" aria-label="Zoom out">−</button>
        <button type="button" data-atlas-action="reset" aria-label="Reset zoom to 100%">100%</button>
        <button type="button" data-atlas-action="in" aria-label="Zoom in">+</button>
        <button type="button" data-atlas-action="fit" aria-label="Fit all connections">Fit</button>
      </div>
    </div>
    <div class="ln-atlas-layout">
      <div class="ln-atlas-viewport" data-atlas-viewport tabindex="0"
        aria-label="Connection map. Arrow keys pan, plus and minus zoom, F fits. Use the sheet and section selectors to navigate.">
        <canvas aria-hidden="true"></canvas>
        <div class="ln-atlas-legend" aria-hidden="true">
          <span><i></i>Between sheets</span><span><i></i>Within a sheet</span>
        </div>
      </div>
      <aside class="ln-atlas-inspector" aria-label="Connection details" data-atlas-inspector></aside>
    </div>`}
  </section>`;
}

function atlasPaintEdge(context,edge) {
  context.moveTo(edge.x1,edge.y1);
  context.bezierCurveTo(edge.c1x,edge.c1y,edge.c2x,edge.c2y,edge.x2,edge.y2);
}

function atlasRounded(context,x,y,w,h,r) {
  context.beginPath();
  context.roundRect(x,y,w,h,r);
}

function atlasFitLabel(context,label,x,y,maxWidth) {
  if (maxWidth <= 0) return;
  if (context.measureText(label).width > maxWidth) {
    let end = Math.floor(label.length * maxWidth / context.measureText(label).width);
    while (end > 0 && context.measureText(label.slice(0,end).trimEnd() + "…").width > maxWidth) end--;
    label = label.slice(0,end).trimEnd() + "…";
  }
  context.fillText(label,x,y);
}

function paintAtlasEdges(context,layout,focus,zoom,left,top,right,bottom,dimmed=false) {
  const overview = zoom < .36;
  const batches = new Map();
  const visible = focus ? Array.from(focus.trace.edges,id => layout.edges[id]) : layout.edges;
  for (const edge of visible) {
    if (edge.maxX < left || edge.minX > right || edge.maxY < top || edge.minY > bottom) continue;
    const internal = edge.kind === "internal";
    const direct = Boolean(focus && (edge.source === focus.id || edge.target === focus.id));
    const color = focus
      ? internal ? "#e7bf98" : focus.trace.incoming.has(edge.target) || edge.target === focus.id ? "#a9ccef" : "#c3aef5"
      : internal ? atlasInternal : overview ? atlasAcross : atlasColors[edge.layer] || atlasAcross;
    const weight = focus ? 0 : Math.min(3,Math.floor(Math.log2(edge.count || 1)));
    const key = `${color}:${internal}:${direct}:${weight}`;
    if (!batches.has(key)) batches.set(key,{color,internal,direct,weight,edges:[]});
    batches.get(key).edges.push(edge);
  }
  context.lineCap = "round";
  for (const {color,internal,direct,weight,edges} of batches.values()) {
    context.beginPath();
    for (const edge of edges) atlasPaintEdge(context,edge);
    const crowded = edges.length > 700;
    context.strokeStyle = color;
    const opacity = overview ? crowded ? .11 : .18 : crowded ? .16 : .30;
    context.globalAlpha = focus ? direct ? .96 : .57 : opacity * (dimmed ? .31 : 1);
    context.lineWidth = (focus ? direct ? 1.65 : .94 : overview ? .31 + weight * .15 : .49 + weight * .21) / zoom;
    context.setLineDash(internal && (focus || !overview) ? [2.7 / zoom,2.2 / zoom] : []);
    context.stroke();
    if (direct && focus.selected && zoom >= .43) {
      context.beginPath();
      context.setLineDash([]);
      for (const edge of edges) {
        const angle = Math.atan2(edge.y2-edge.c2y,edge.x2-edge.c2x);
        const length = 4.6 / zoom;
        context.moveTo(edge.x2-Math.cos(angle-.5)*length,edge.y2-Math.sin(angle-.5)*length);
        context.lineTo(edge.x2,edge.y2);
        context.lineTo(edge.x2-Math.cos(angle+.5)*length,edge.y2-Math.sin(angle+.5)*length);
      }
      context.lineWidth = 1.05 / zoom;
      context.stroke();
    }
  }
  context.lineCap = "butt";
  context.setLineDash([]);
  context.globalAlpha = 1;
}

function paintLineageAtlas(context,layout,camera,size,focus,dimmed=false) {
  const {zoom,x,y} = camera;
  const {width,height,ratio} = size;
  context.setTransform(ratio,0,0,ratio,0,0);
  if (!focus) context.clearRect(0,0,width,height);
  context.translate(x,y);
  context.scale(zoom,zoom);
  const left = -x / zoom, top = -y / zoom;
  const right = left + width / zoom, bottom = top + height / zoom;
  const seen = rect => rect.x + rect.w >= left && rect.x <= right && rect.y + rect.h >= top && rect.y <= bottom;
  if (!focus) {
    for (const band of layout.bands) {
      if (band.y > bottom || band.y + band.h < top) continue;
      const color = atlasColors[band.layer] || atlasInk;
      context.fillStyle = color + "06";
      context.fillRect(left,band.y,right-left,band.h);
    }
    for (const sheet of layout.sheets) {
      if (!seen(sheet)) continue;
      const color = atlasColors[sheet.layer] || atlasInk;
      atlasRounded(context,sheet.x,sheet.y,sheet.w,sheet.h,8);
      context.fillStyle = "#201d29d9";
      context.fill();
      context.strokeStyle = color + "4c";
      context.lineWidth = .72 / zoom;
      context.stroke();
      context.fillStyle = color + "18";
      context.fillRect(sheet.x+2,sheet.y+4,sheet.w-4,44);
      context.fillStyle = color + "55";
      context.fillRect(sheet.x+7,sheet.y+47,sheet.w-14,Math.max(1,.55/zoom));
    }
  }

  paintAtlasEdges(context,layout,focus,zoom,left,top,right,bottom,dimmed);

  for (const sheet of focus ? [] : layout.sheets) {
    if (!seen(sheet) || zoom < .43) continue;
    const font = Math.min(22,Math.max(15,11/zoom));
    context.font = `600 ${font}px system-ui`;
    context.fillStyle = atlasInk;
    atlasFitLabel(context,sheet.title,sheet.x+12,sheet.y+26,sheet.w-24);
    if (zoom >= .62 && sheet.count) {
      context.font = "500 11px system-ui";
      context.fillStyle = atlasColors[sheet.layer] || atlasInk;
      context.fillText(`${sheet.count} ${sheet.layer === "RAW" ? "passages" : "axioms"}`,sheet.x+12,sheet.y+44);
    }
  }
  if (layout.mode === "axioms") {
    const groupId = focus && layout.nodesById.get(focus.id)?.groupId;
    const sections = focus ? groupId ? [layout.sectionsById.get(groupId)] : [] : layout.sections;
    for (const section of sections) {
      if (!section || !seen(section)) continue;
      const color = atlasColors[section.layer] || atlasInk;
      atlasRounded(context,section.x,section.y,section.w,section.h,5);
      if (!focus) {
        context.fillStyle = color + "0d";
        context.fill();
      }
      context.strokeStyle = focus ? atlasHighlight + "84" : color + "26";
      context.lineWidth = (focus ? 1.1 : .46) / zoom;
      context.stroke();
      if (!focus && zoom >= .56) {
        context.font = `600 ${Math.max(12,9/zoom)}px system-ui`;
        context.fillStyle = color;
        atlasFitLabel(context,section.title,section.x+8,section.y+17,section.w-16);
        context.fillStyle = color + "34";
        context.fillRect(section.x+8,section.y+25,section.w-16,.75);
      }
    }
  }

  for (const node of atlasNodesInBounds(layout,left,top,right,bottom)) {
    const color = atlasColors[node.layer] || atlasInk;
    const selected = node.id === focus?.id;
    const connected = selected || focus?.trace.incoming.has(node.id) || focus?.trace.outgoing.has(node.id);
    if (focus && !connected) continue;
    if (layout.mode === "sections") {
      atlasRounded(context,node.x,node.y,node.w,node.h,5);
      context.fillStyle = selected ? "#3a3150" : connected ? "#302836" : "#282431e6";
      context.fill();
      context.strokeStyle = selected ? atlasHighlight : color + (connected ? "aa" : "55");
      context.lineWidth = (selected ? 1.7 : connected ? 1 : .58) / zoom;
      context.stroke();
      context.fillStyle = color + (connected ? "ec" : "a0");
      context.fillRect(node.x+4,node.y+5,Math.max(2,.7/zoom),node.h-10);
      if (zoom >= .56) {
        const baseline = node.y+node.h/2+4;
        context.font = "500 12px system-ui";
        context.fillStyle = selected ? atlasInk : color;
        atlasFitLabel(context,node.title,node.x+11,baseline,node.w-37);
        context.fillStyle = atlasInk;
        context.font = "500 10px system-ui";
        context.textAlign = "right";
        context.fillText(String(node.count),node.x+node.w-8,baseline);
        context.textAlign = "start";
      }
    } else {
      const radius = Math.max(node.w*.38,.87/zoom);
      if (node.kind === "passage") {
        atlasRounded(context,node.cx-radius,node.cy-radius,2*radius,2*radius,1.25);
      } else {
        context.beginPath();
        context.arc(node.cx,node.cy,radius,0,Math.PI*2);
      }
      context.fillStyle = color + (focus || zoom > .75 ? "ff" : "cc");
      context.fill();
      if (connected) {
        context.strokeStyle = selected ? atlasHighlight : "#ded3f8";
        context.lineWidth = (selected ? 1.9 : .80) / zoom;
        context.stroke();
      }
      if (zoom >= 1.7 && node.address) {
        const ordinal = node.address.match(/(?:^|[.\s])(\d{1,3})$/)?.[1];
        if (!ordinal) continue;
        context.fillStyle = color + "d8";
        context.font = "500 7px ui-monospace,monospace";
        context.textAlign = "center";
        context.fillText(ordinal,node.cx,node.cy+12);
        context.textAlign = "start";
      }
    }
  }
  for (const band of layout.bands) {
    const y = band.y - 13 / zoom;
    if (y < top || y > bottom) continue;
    const color = atlasColors[band.layer] || atlasInk;
    const x = Math.max(left + 12 / zoom,Math.min(band.x + 6,right - 128 / zoom));
    context.font = `600 ${11/zoom}px system-ui`;
    const labelWidth = context.measureText(band.label).width;
    const count = String(band.count);
    context.font = `500 ${10/zoom}px system-ui`;
    const countWidth = context.measureText(count).width;
    const end = x+labelWidth+countWidth+37/zoom;
    context.fillStyle = color + "30";
    if (!focus && end+6/zoom < right) context.fillRect(end+6/zoom,y+10/zoom,right-end-6/zoom,.55/zoom);
    atlasRounded(context,x,y,end-x,20/zoom,5/zoom);
    context.fillStyle = "#221e2a";
    context.fill();
    context.beginPath();
    context.arc(x+9/zoom,y+10/zoom,2.3/zoom,0,Math.PI*2);
    context.fillStyle = color;
    context.fill();
    context.font = `600 ${11/zoom}px system-ui`;
    context.fillStyle = atlasInk;
    context.fillText(band.label,x+16/zoom,y+14/zoom);
    context.font = `500 ${10/zoom}px system-ui`;
    context.fillStyle = color;
    context.fillText(count,x+labelWidth+25/zoom,y+14/zoom);
  }
}

function paintAtlasFrame(context,base,layout,camera,size,focus) {
  const {width,height,ratio} = size;
  const dimmed = Boolean(focus?.selected);
  const key = JSON.stringify([layout.mode,width,height,ratio,camera.x,camera.y,camera.zoom,dimmed]);
  const {canvas,context:baseContext} = base;
  if (base.key !== key) {
    if (canvas.width !== Math.round(width*ratio)) canvas.width = Math.round(width*ratio);
    if (canvas.height !== Math.round(height*ratio)) canvas.height = Math.round(height*ratio);
    paintLineageAtlas(baseContext,layout,camera,size,null,dimmed);
    base.key = key;
  }
  context.setTransform(1,0,0,1,0,0);
  context.clearRect(0,0,canvas.width,canvas.height);
  context.drawImage(canvas,0,0);
  if (focus) paintLineageAtlas(context,layout,camera,size,focus);
}

function mountLineageAtlas(root,{data,state,onPreview,getPreview,onSheet,getSheet,onInspect,onRead,onRetry,win}) {
  const atlas = root.querySelector(".ln-atlas");
  const controller = new win.AbortController();
  const bind = (element,name,callback,options={}) =>
    element.addEventListener(name,callback,{...options,signal:controller.signal});
  const dispose = () => controller.abort();
  if (!data.axiomAtlas || data.axiomAtlas.error) {
    const retry = atlas?.querySelector('[data-atlas-action="retry"]');
    if (retry) bind(retry,"click",() => onRetry?.());
    return {dispose,refresh() {}};
  }
  const viewport = atlas.querySelector("[data-atlas-viewport]");
  const canvas = viewport.querySelector("canvas");
  const context = canvas.getContext("2d");
  const inspector = atlas.querySelector("[data-atlas-inspector]");
  const sheetPicker = atlas.querySelector("[data-atlas-sheet]");
  const sectionPicker = atlas.querySelector("[data-atlas-section]");
  const axiomPicker = atlas.querySelector("[data-atlas-axiom]");
  const ratioLimit = 2;
  const size = {width:0,height:0,ratio:1};
  if (state.model?.payload !== data.axiomAtlas) {
    const canvas = root.ownerDocument.createElement("canvas");
    state.model = {
      payload:data.axiomAtlas,
      layouts:new Map(),
      sheets:new Map(data.axiomAtlas.sheets.map(sheet => [sheet.id,sheet])),
      titles:new Map(data.graph.nodes.map(node => [node.id,node.title || node.id])),
      base:{canvas,context:canvas.getContext("2d")},
    };
  }
  const {base,layouts,sheets,titles} = state.model;
  const cameras = state.cameras ??= {};
  const lookup = state.selection ??= {};
  const openHeadings = state.openHeadings ??= new Map();
  const initialItem = state.initialItem;
  if (initialItem) state.mode = "axioms";
  state.mode ||= "sections";
  let layout, camera, hover=state.hover || "", focus, paintedDetails="", frame=0, previewTimer=0, dragging=false, swallow=false;
  const cursor = new Map();
  const fitZoom = () => Math.min(1,Math.max(.01,Math.min(
    (size.width - 34) / layout.width,(size.height - 38) / layout.height,
  )));
  const fit = () => {
    camera.zoom = fitZoom();
    camera.x = (size.width - layout.width * camera.zoom) / 2;
    camera.y = (size.height - layout.height * camera.zoom) / 2;
    camera.fit = true;
    queuePaint();
  };
  const clampCamera = () => {
    const minX = size.width*.24 - layout.width*camera.zoom;
    const maxX = size.width*.76;
    const minY = size.height*.24 - layout.height*camera.zoom;
    const maxY = size.height*.76;
    camera.x = Math.min(maxX,Math.max(minX,camera.x));
    camera.y = Math.min(maxY,Math.max(minY,camera.y));
  };
  const zoomAt = (target,point={x:size.width/2,y:size.height/2}) => {
    const zoom = Math.max(Math.min(fitZoom()*.74,.16),Math.min(4,target));
    const factor = zoom/camera.zoom;
    camera.x = point.x-(point.x-camera.x)*factor;
    camera.y = point.y-(point.y-camera.y)*factor;
    camera.zoom = zoom;
    camera.fit = false;
    clampCamera();
    queuePaint();
  };
  const panBy = (x,y) => {
    camera.x += x;
    camera.y += y;
    camera.fit = false;
    clampCamera();
    queuePaint();
  };
  const center = (point,zoom) => {
    camera.zoom = Math.max(camera.zoom,zoom);
    camera.x = size.width/2 - point.cx*camera.zoom;
    camera.y = size.height/2 - point.cy*camera.zoom;
    camera.fit = false;
    clampCamera();
    queuePaint();
  };
  const selected = () => lookup[state.mode] || "";
  const activeNode = () => layout.nodesById.get(selected() || hover);
  function queuePaint() {
    if (!frame) frame = win.requestAnimationFrame(() => {
      frame = 0;
      atlas.querySelector('[data-atlas-action="reset"]').textContent = Math.round(camera.zoom*100) + "%";
      if (context && base.context && size.width && size.height) paintAtlasFrame(context,base,layout,camera,size,focus);
    });
  }

  const detailText = (unit,id,sectionId) => {
    const section = getSheet?.(unit)?.sections?.find(row => row.id === sectionId);
    const item = section?.items.find(row => row.id === id);
    return item ? {...item,section:section.name} : getPreview?.(unit,id) || {};
  };
  const getSection = () => sheets.get(state.sheet)?.sections.find(section => section.id === state.section);
  const getUnitName = id => titles.get(id) || id;
  const sectionLabel = section => section.name || (section.number ? "Section " + section.number : "Axioms");
  const option = (value,text) => `<option value="${esc(value)}">${esc(text)}</option>`;
  const updatePickers = () => {
    sheetPicker.value = sheets.has(state.sheet) ? state.sheet : "";
    const sectionKey = state.sheet || "";
    if (sectionPicker.dataset.unit !== sectionKey) {
      sectionPicker.dataset.unit = sectionKey;
      const sheet = sheets.get(state.sheet);
      sectionPicker.innerHTML = option("","Find a section") +
        (sheet?.sections || []).map(section => option(section.id,sectionLabel(section))).join("");
      sectionPicker.hidden = !sheet;
    }
    sectionPicker.value = getSection()?.id || "";
    const axiomKey = JSON.stringify([state.sheet,state.section]);
    if (axiomPicker.dataset.section !== axiomKey) {
      axiomPicker.dataset.section = axiomKey;
      const section = getSection();
      const passage = sheets.get(state.sheet)?.layer === "RAW";
      axiomPicker.setAttribute("aria-label",passage ? "Find a passage" : "Find an axiom");
      axiomPicker.innerHTML = option("",passage ? "Find a passage" : "Find an axiom") +
        (section?.items || []).map(item => option(item.id,item.address || item.id)).join("");
      axiomPicker.hidden = !section?.items.length;
    }
    axiomPicker.value = state.mode === "axioms" ? selected() : "";
  };

  const setFocus = () => {
    const node = activeNode();
    if (!node) focus = null;
    else if (focus?.id !== node.id || focus.selected !== Boolean(selected())) {
      focus = {id:node.id,selected:Boolean(selected()),trace:traceLineageAtlas(layout,node.id,{directOnly:!selected()})};
    }
  };
  const directLinks = (ids,label) => {
    if (!ids?.size) return "";
    const links = [...ids].map(id => layout.nodesById.get(id)).filter(Boolean);
    return `<details class="ln-atlas-links"><summary>${links.length} ${label}</summary>
      ${links.map(link => `<button type="button" data-atlas-follow="${esc(link.id)}" data-layer="${esc(link.layer)}">
        <span>${esc(link.address || link.title)}</span><small>${esc(getUnitName(link.unitId))}</small>
      </button>`).join("")}</details>`;
  };
  const headingsFor = (sheet,reading,pinned) => {
    const expanded = openHeadings.get(sheet.id) || new Set();
    const words = new Map((reading?.sections || []).map(section => [section.id,section]));
    return `<div class="ln-atlas-section-list" data-atlas-contents="${esc(sheet.id)}">
      ${sheet.sections.map(group => {
        const section = words.get(group.id) || group;
        return `<details data-atlas-heading="${esc(group.id)}"${expanded.has(group.id) ? " open" : ""}>
          <summary><span>${esc(sectionLabel(section))}</span><small>${group.items.length}</small></summary>
          <div class="ln-atlas-item-list">${section.items.map(item =>
            `<button type="button" class="ln-atlas-item" data-atlas-item="${esc(item.id)}"${pinned === item.id ? ' aria-current="true"' : ""}>
              <code>${esc(item.address || item.id)}</code>${item.text ? `<span>${esc(item.text)}</span>` : ""}
            </button>`).join("")}</div>
        </details>`;
      }).join("")}
    </div>`;
  };
  const openHeading = (unit,id) => {
    if (!id) return;
    if (!openHeadings.has(unit)) openHeadings.set(unit,new Set());
    openHeadings.get(unit).add(id);
  };
  const inspectorItemFocus = () => {
    const active = atlas.getRootNode().activeElement;
    return inspector.contains(active) ? active?.dataset.atlasItem : "";
  };
  const revealInspector = (attribute,value) => {
    const target = [...inspector.querySelectorAll("[data-" + attribute + "]")]
      .find(element => element.getAttribute("data-" + attribute) === value);
    const row = target?.matches("details") ? target.querySelector("summary") : target;
    if (!row) return;
    const panelBox = inspector.getBoundingClientRect(), rowBox = row.getBoundingClientRect();
    if (rowBox.top < panelBox.top) inspector.scrollTop += rowBox.top-panelBox.top-12;
    else if (rowBox.bottom > panelBox.bottom) inspector.scrollTop += rowBox.bottom-panelBox.bottom+12;
  };
  const refresh = () => {
    const pinned = selected();
    const node = pinned || !state.sheet ? activeNode() : null;
    const sheet = sheets.get(node?.unitId || state.sheet);
    const retainedSheet = sheet && sheet.id === state.sheet;
    const reading = retainedSheet && getSheet?.(sheet.id);
    const isClaim = node && state.mode === "axioms";
    const preview = isClaim ? detailText(node.unitId,node.id,node.sectionId) : {};
    const key = JSON.stringify([state.mode,sheet?.id,node?.id,pinned,preview.text,reading?.request,reading?.error]);
    if (paintedDetails === key) return;
    paintedDetails = key;
    const scroll = state.inspectorUnit === sheet?.id ? inspector.scrollTop || state.inspectorScroll || 0 : 0;
    const focusItem = inspectorItemFocus() || state.inspectorFocus;
    state.inspectorFocus = "";
    state.inspectorUnit = sheet?.id;
    state.inspectorScroll = 0;
    if (!sheet) {
      delete inspector.dataset.layer;
      const count = data.axiomAtlas.edges.length.toLocaleString();
      inspector.innerHTML = `<header class="ln-atlas-inspector-head"><h2 class="ln-atlas-sheet-heading">Recorded connections</h2>
        <p>${esc(count)} links</p></header>
        <div class="ln-atlas-inspector-body"><p class="ln-atlas-hint">Select a section to read its axioms and trace their connections.</p></div>`;
      return;
    }
    const section = sheet.sections.find(row => row.id === node?.sectionId);
    const address = preview.address || node?.address;
    const sectionName = preview.section || (section && sectionLabel(section));
    const trace = node && focus?.trace;
    const tally = (count,name) => `<span><b>${count}</b> ${name}</span>`;
    inspector.dataset.layer = sheet.layer;
    inspector.innerHTML = `<header class="ln-atlas-inspector-head">
      <span class="ln-atlas-layer"><i></i>${esc(atlasBandLabels[sheet.layer])}</span>
      <h2 class="ln-atlas-sheet-heading">${esc(getUnitName(sheet.id))}</h2></header>
      <div class="ln-atlas-inspector-body">
        ${node ? `<div class="ln-atlas-item-reading">
          <div class="ln-atlas-section-label"><h3>${esc(sectionName)}</h3>${address ? `<code>${esc(address)}</code>` : ""}</div>
          ${preview.text ? `<blockquote>${esc(preview.text)}</blockquote>` : ""}
          <p class="ln-atlas-count">${tally(trace?.incoming.size || 0,"upstream")}${tally(trace?.outgoing.size || 0,"downstream")}</p>
          ${pinned ? directLinks(trace?.directIncoming,"direct sources") + directLinks(trace?.directOutgoing,"direct uses") : ""}
        </div>` : ""}
        ${retainedSheet ? `<div class="ln-atlas-inspector-actions">
          ${pinned && state.mode === "sections" ? '<button type="button" data-atlas-action="drill">View axioms</button>' : ""}
          ${onInspect && sheet.layer !== "RAW" ? '<button type="button" data-atlas-action="inspect">Inspect sheet</button>' : ""}
          ${pinned && onRead && isClaim ? '<button type="button" data-atlas-action="read">Open in Library</button>' : ""}
          ${pinned ? '<button type="button" data-atlas-action="clear">Clear selection</button>' : ""}
        </div>
        ${reading?.error ? `<p role="status" class="ln-atlas-hint">${esc(reading.error)}
          <button type="button" data-atlas-action="retry-sheet">Retry</button></p>` :
          !reading && sheet.layer !== "RAW" ? '<p role="status" class="ln-atlas-hint">Loading axioms…</p>' : ""}
        ${headingsFor(sheet,reading,pinned)}` : ""}
      </div>`;
    inspector.scrollTop = scroll;
    if (focusItem) [...inspector.querySelectorAll("[data-atlas-item]")].find(item => item.dataset.atlasItem === focusItem)?.focus({preventScroll:true});
  };
  function previewNode(node,now=false) {
    win.clearTimeout(previewTimer);
    if (!node || node.layer !== "RAW" || state.mode !== "axioms" || !onPreview || detailText(node.unitId,node.id,node.sectionId).text) return;
    if (now) onPreview(node.unitId,node.id,{selected:true});
    else previewTimer = win.setTimeout(() => onPreview(node.unitId,node.id,{selected:false}),235);
  }
  function paintSelection() {
    setFocus();
    refresh();
    queuePaint();
  }
  const pick = (node,move=false) => {
    lookup[state.mode] = node?.id || "";
    hover = state.hover = "";
    if (node) {
      state.sheet = node.unitId;
      state.section = node.sectionId;
      openHeading(state.sheet,state.section);
      if (node.layer !== "RAW") onSheet?.(state.sheet);
      if (move) center(node,Math.max(state.mode === "axioms" ? .79 : .62,fitZoom()));
    }
    previewNode(node,true);
    updatePickers();
    paintSelection();
  };
  const chooseAxiom = (id) => {
    if (!id) {pick(null); return;}
    if (state.mode !== "axioms") loadLayout("axioms");
    const claim = layout.nodesById.get(id);
    if (!claim) return;
    pick(claim,true);
    revealInspector("atlas-item",id);
  };
  function loadLayout(mode) {
    if (layout && mode !== state.mode) hover = state.hover = "";
    state.mode = mode;
    if (!layouts.has(mode)) layouts.set(mode,buildLineageAtlas(data.axiomAtlas,data.graph,mode));
    layout = layouts.get(mode);
    camera = cameras[mode] ??= {zoom:1,x:0,y:0,fit:true};
    if (!layout.nodesById.has(selected())) delete lookup[mode];
    focus = null;
    for (const control of atlas.querySelectorAll("[data-atlas-mode]")) {
      control.setAttribute("aria-pressed",String(control.dataset.atlasMode === mode));
    }
    if (camera.fit && size.width > 0) fit();
    updatePickers();
    paintSelection();
    if (selected()) previewNode(activeNode(),true);
  }
  const shiftMode = mode => {
    if (mode === state.mode) return;
    const node = activeNode();
    loadLayout(mode);
    if (!node) return;
    const groupId = JSON.stringify([node.unitId,node.sectionId]);
    if (mode === "sections") pick(layout.nodesById.get(groupId),true);
    else {
      const claim = layout.nodesById.get(selected());
      if (claim?.groupId === groupId) pick(claim,true);
      else {
        lookup[state.mode] = "";
        state.sheet = node.unitId;
        state.section = node.sectionId;
        const section = layout.sectionsById.get(groupId);
        if (section) center(section,.9);
        updatePickers();
        paintSelection();
      }
    }
  };
  const clear = () => pick(null);
  const act = (action) => {
    if (action === "in") zoomAt(camera.zoom*1.29);
    else if (action === "out") zoomAt(camera.zoom/1.29);
    else if (action === "fit") fit();
    else if (action === "reset") zoomAt(1);
    else if (action === "clear") clear();
    else if (action === "retry-sheet") onSheet?.(state.sheet,true);
    const node = activeNode();
    if (action === "inspect" && state.sheet) onInspect?.(state.sheet,state.mode === "axioms" ? selected() : "");
    if (!node) return;
    if (action === "drill") shiftMode("axioms");
    if (action === "read") onRead?.(node.unitId,node.id);
  };

  sheetPicker.innerHTML = option("","Find a sheet") + [...sheets.values()].map(sheet =>
    option(sheet.id,`${sheet.layer === "RAW" ? "Source" : sheet.layer} · ${getUnitName(sheet.id)}`)).join("");
  loadLayout(state.mode);
  const resize = () => {
    const width = viewport.clientWidth, height = viewport.clientHeight;
    const ratio = Math.min(ratioLimit,win.devicePixelRatio || 1);
    if (!width || !height || width === size.width && height === size.height && ratio === size.ratio) return;
    if (!camera.fit && size.width) {
      camera.x += (width-size.width)/2;
      camera.y += (height-size.height)/2;
    }
    Object.assign(size,{width,height,ratio});
    canvas.width = Math.round(width*ratio);
    canvas.height = Math.round(height*ratio);
    if (camera.fit) fit();
    else { clampCamera(); queuePaint(); }
  };
  const observer = win.ResizeObserver ? new win.ResizeObserver(resize) : null;
  observer?.observe(viewport);
  bind(win,"resize",resize);
  resize();
  if (initialItem) {
    const item = layout.nodesById.get(initialItem);
    if (item && (!state.initialUnit || item.unitId === state.initialUnit)) pick(item,true);
    delete state.initialItem;
    delete state.initialUnit;
  }
  if (state.sheet && sheets.get(state.sheet)?.layer !== "RAW") onSheet?.(state.sheet);
  if (state.focusTarget) atlas.querySelector(state.focusTarget)?.focus({preventScroll:true});

  bind(atlas,"click",event => {
    const mode = event.target.closest("[data-atlas-mode]")?.dataset.atlasMode;
    const action = event.target.closest("[data-atlas-action]")?.dataset.atlasAction;
    const follow = event.target.closest("[data-atlas-follow]")?.dataset.atlasFollow;
    const item = event.target.closest("[data-atlas-item]")?.dataset.atlasItem;
    if (item) chooseAxiom(item);
    if (follow) {
      pick(layout.nodesById.get(follow),true);
      viewport.focus({preventScroll:true});
    }
    if (mode) shiftMode(mode);
    if (action) act(action);
  });
  bind(inspector,"toggle",event => {
    const heading = event.target.dataset?.atlasHeading;
    const unit = event.target.closest?.("[data-atlas-contents]")?.dataset.atlasContents;
    if (!heading || !unit) return;
    if (event.target.open) openHeading(unit,heading);
    else openHeadings.get(unit)?.delete(heading);
  },{capture:true});
  bind(sheetPicker,"change",() => {
    state.sheet = sheetPicker.value;
    state.section = "";
    lookup[state.mode] = "";
    hover = state.hover = "";
    previewNode(null);
    const sheet = sheets.get(state.sheet);
    if (sheet) {
      if (!openHeadings.has(sheet.id)) openHeading(sheet.id,sheet.sections[0]?.id);
      if (sheet.layer !== "RAW") onSheet?.(sheet.id);
    }
    const rect = layout.sheets.find(sheet => sheet.id === state.sheet);
    if (rect) center({cx:rect.x+rect.w/2,cy:rect.y+rect.h/2},.56);
    else fit();
    updatePickers();
    paintSelection();
  });
  bind(sectionPicker,"change",() => {
    state.section = sectionPicker.value;
    if (!state.section) { clear(); return; }
    if (state.mode !== "sections") loadLayout("sections");
    pick(layout.nodesById.get(JSON.stringify([state.sheet,state.section])),true);
    revealInspector("atlas-heading",state.section);
  });
  bind(axiomPicker,"change",() => chooseAxiom(axiomPicker.value));
  const pointOf = event => {
    const rect = viewport.getBoundingClientRect();
    return {x:event.clientX-rect.left,y:event.clientY-rect.top};
  };
  const nodeAt = point => atlasNodeAt(layout,(point.x-camera.x)/camera.zoom,(point.y-camera.y)/camera.zoom,
    Math.min(48,6/camera.zoom));
  bind(viewport,"wheel",event => {
    event.preventDefault();
    const mult = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1;
    const factor = event.ctrlKey || event.metaKey ? .008 : .0015;
    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) && factor < .002) {
      panBy(-mult*(event.deltaX || event.deltaY),0);
    } else {
      zoomAt(camera.zoom*Math.exp(Math.max(-.24,Math.min(.24,-event.deltaY*mult*factor))),pointOf(event));
    }
  },{passive:false});
  const pinchRange = () => {
    const [a,b] = [...cursor.values()];
    return {span:Math.hypot(a.x-b.x,a.y-b.y),x:(a.x+b.x)/2,y:(a.y+b.y)/2};
  };
  const startDrag = () => {
    dragging = swallow = true;
    hover = state.hover = "";
    previewNode(null);
    viewport.dataset.dragging = "";
    paintSelection();
  };
  bind(viewport,"pointerdown",event => {
    if (event.button !== 0 || cursor.size >= 2) return;
    if (!cursor.size) swallow = false;
    const point = pointOf(event);
    cursor.set(event.pointerId,{...point,startX:point.x,startY:point.y});
    viewport.setPointerCapture(event.pointerId);
    if (cursor.size === 2) startDrag();
  });
  bind(viewport,"pointermove",event => {
    const point = pointOf(event), start = cursor.get(event.pointerId);
    if (start) {
      if (cursor.size === 2) {
        const before = pinchRange();
        cursor.set(event.pointerId,{...start,...point});
        const after = pinchRange();
        if (before.span > 0) zoomAt(camera.zoom*after.span/before.span,before);
        panBy(after.x-before.x,after.y-before.y);
        return;
      }
      if (!dragging && Math.hypot(point.x-start.startX,point.y-start.startY) >= 5) startDrag();
      if (dragging) panBy(point.x-start.x,point.y-start.y);
      cursor.set(event.pointerId,{...start,...point});
      return;
    }
    if (camera.zoom < .16 && layout.nodes.length > 16000) return;
    const node = nodeAt(point);
    viewport.toggleAttribute("data-hittable",Boolean(node));
    if (selected() || (node?.id || "") === hover) return;
    hover = state.hover = node?.id || "";
    previewNode(node);
    paintSelection();
  });
  const endDrag = event => {
    if (!cursor.delete(event.pointerId) || cursor.size) return;
    if (dragging) {
      dragging = false;
      delete viewport.dataset.dragging;
    }
  };
  bind(viewport,"pointerup",endDrag);
  bind(viewport,"pointercancel",event => {
    endDrag(event);
    swallow = false;
  });
  bind(viewport,"pointerleave",() => {
    if (!hover) return;
    hover = state.hover = "";
    previewNode(null);
    paintSelection();
  });
  bind(viewport,"click",event => {
    if (swallow) { swallow = false; return; }
    const node = nodeAt(pointOf(event));
    pick(node?.id === selected() ? null : node);
  });
  bind(viewport,"keydown",event => {
    const movement = {ArrowLeft:[55,0],ArrowRight:[-55,0],ArrowUp:[0,55],ArrowDown:[0,-55]}[event.key];
    const actions = {"+":"in","=":"in","-":"out",f:"fit",F:"fit",Escape:"clear"};
    if (movement) panBy(...movement);
    else if (actions[event.key]) act(actions[event.key]);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  return {
    refresh,
    dispose() {
      state.inspectorScroll = inspector.scrollTop;
      state.inspectorFocus = inspectorItemFocus();
      const active = atlas.getRootNode().activeElement;
      state.focusTarget = ["viewport","sheet","section","axiom"].map(key => `[data-atlas-${key}]`)
        .find(selector => active?.matches(selector) && atlas.contains(active));
      controller.abort();
      observer?.disconnect();
      win.clearTimeout(previewTimer);
      if (frame) win.cancelAnimationFrame(frame);
    },
  };
}

const layers = {RAW:["¶","Source"], CH:["CH","Chapter"], CL:["CL","Cluster"], MC:["MC","Macro"], WB:["WB","Whole book"]};
const views = {map:"Map", timeline:"Timeline", object:"Object", disputes:"Disputes"};
const mapLayouts = {graph:"Graph", family:"Family", tree:"Tree"};
const clamp = (value,min,max) => Math.max(min,Math.min(max,value));
const zoomValue = zoom => clamp(zoom,.001,2.5);
const zoomLabel = zoom => (zoom < .1 ? Number((zoom * 100).toFixed(1)) : Math.round(zoom * 100)) + "%";
const mapCard = {width:224,height:55,columnGap:58,rowGap:14,padding:36};

function readCamera(saved) {
  const zoom = Number.isFinite(saved?.zoom) ? zoomValue(saved.zoom) : 1;
  const center = Array.isArray(saved?.center) && saved.center.length === 2 && saved.center.every(Number.isFinite)
    ? saved.center : null;
  return {zoom,center,overview:saved?.overview === true};
}

function overviewCamera(width,height,viewportWidth,viewportHeight) {
  const inset = Math.min(48,viewportWidth * .1,viewportHeight * .1);
  return {center:[width / 2,height / 2],zoom:zoomValue(Math.min(1,
    (viewportWidth - inset * 2) / width,(viewportHeight - inset * 2) / height)),overview:true};
}

function zoomAt(camera,zoom,dx=0,dy=0) {
  zoom = zoomValue(zoom);
  const shift = 1 / camera.zoom - 1 / zoom;
  return {center:[camera.center[0] + dx * shift,camera.center[1] + dy * shift],zoom,overview:false};
}
const verdicts = {upheld:["⋗","Dissent kept"], withdrawn:["−","Withdrawn"], attested:["❯","Attested"], alternative:["⑂","Both readings kept"]};
const ranks = Object.keys(layers);
const numericOrder = new Intl.Collator("en", {numeric:true});
const macroLevel = node => node.layer === "MC" && Number.isSafeInteger(node.mc_level) && node.mc_level > 0 ? node.mc_level : 0;
const columnId = node => macroLevel(node) ? "MC-L" + macroLevel(node) : ranks.includes(node.layer) ? node.layer : "OTHER";
const layerLabel = node => macroLevel(node) ? "MC L" + macroLevel(node) : layers[node.layer]?.[0] || node.layer;
const layerStyle = node => node.layer === "MC" && /^#[0-9a-f]{6}$/i.test(node.mc_color)
  ? `--mc-reader-accent:${node.mc_color};` : "";
const layerBadge = node => `<span class="ln-chip ln-layer-chip" data-layer="${esc(node.layer)}" style="${layerStyle(node)}">${esc(layerLabel(node))}</span>`;
const statuses = {recorded:"Recorded", registered:"Registered", current:"Current", "repair-needed":"Needs re-check", excluded:"Excluded", superseded:"Superseded", running:"Running", failed:"Failed", unresolved:"Unresolved dependency", diverged:"Alternative kept"};
const esc = text => String(text ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[ch]);
const short = (id, n = 12) => String(id || "").split(":").at(-1).slice(0, n);
const human = key => String(key || "").replaceAll("_"," ").replace(/^./, ch => ch.toUpperCase());
const date = value => {
  const instant = new Date(value || "");
  return Number.isNaN(+instant) ? "Date unrecorded" : new Intl.DateTimeFormat("en-GB", {day:"numeric", month:"short", year:"numeric"}).format(instant);
};
const bytes = n => n >= 1e6 ? (n / 1e6).toFixed(1) + " MB" : n >= 1000 ? (n / 1000).toFixed(1) + " KB" : n + " B";
const button = (action, label, id="", extra="") => `<button type="button" data-act="${action}" data-id="${esc(id)}" ${extra}>${esc(label)}</button>`;
const chip = (label, kind="") => `<span class="ln-chip ${kind}">${esc(label)}</span>`;
const empty = (heading, message, action="") => `<div class="ln-empty"><h2>${esc(heading)}</h2><p>${esc(message)}</p>${action}</div>`;
const panelTitle = (view, label, right="") => `<header class="ln-panel-title"><span class="ln-kicker">${esc(view)}</span><strong>${esc(label)}</strong>${right ? `<div>${right}</div>` : ""}</header>`;
const verdict = note => verdicts[note.verdict] || [note.kind === "challenge" ? "†" : note.kind === "alternative_reading" ? "⑂" : note.kind === "support" ? "⊕" : "·", "Open"];
const readState = (data, win) => {
  const initial = data.initial || {};
  let cached = {};
  try { cached = JSON.parse(win.sessionStorage.getItem("care.lineage:" + data.work)) || {}; } catch (_) {}
  return {
    view: initial.board in views ? initial.board : cached.view in views ? cached.view : "map",
    panels: cached.panels !== false,
    cameras: {
      graph:readCamera(cached.mapCameras?.graph),
      family:readCamera(cached.mapCameras?.family),
    },
    mapLayout: Object.hasOwn(mapLayouts,cached.mapLayout) ? cached.mapLayout : "graph", mapResolution: "sheets",
    treeOpen: new Map(), treeOffset: 0,
    hidden: new Set(Array.isArray(cached.hidden) ? cached.hidden : []),
    wide: new Set(), selection: new Set(), stateFilter: "", note: initial.note || "",
    scope: "book", filter: "all", historyMode: "version", historyId: "", compare: false, reading: "both",
    objectMode: cached.objectMode === "packed" ? "packed" : "inside", objectPart: "source",
    axiomOpen: false, viewerOpen: false, binderOpen: cached.binderOpen === true,
  };
};

function mapColumns(nodes) {
  const tiers = [...new Set(nodes.map(macroLevel).filter(Boolean))].sort((a,b) => a-b);
  const columns = [...ranks.slice(0,4), ...tiers.map(level => "MC-L" + level), "WB", "OTHER"];
  const entries = new Map(columns.map(id => [id, []]));
  for (const node of nodes) entries.get(columnId(node)).push(node);
  return [...entries].filter(([,rows]) => rows.length).map(([id,rows]) => {
    const node = rows[0];
    const level = macroLevel(node);
    return {
      id, rows: node.layer === "CL" || node.layer === "MC" ? rows.sort((a,b) => numericOrder.compare(a.id,b.id)) : rows,
      layer: id === "OTHER" ? "OTHER" : node.layer, label: id === "OTHER" ? "Other" : layerLabel(node),
      name: level ? "Macro L" + level : layers[id]?.[1] || "Other dependencies",
    };
  });
}

function family(nodes, selected, include = () => true) {
  const parents = new Map(nodes.map(node => [node.id, node.parents.filter(id => include(id,node))]));
  const children = new Map();
  for (const node of nodes) {
    for (const parent of parents.get(node.id)) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(node.id);
    }
  }
  const collect = lookup => {
    const found = new Set(), pending = [selected];
    while (pending.length) {
      const id = pending.pop();
      if (!id || found.has(id)) continue;
      found.add(id);
      pending.push(...(lookup.get(id) || []));
    }
    return found;
  };
  const dependents = collect(children);
  dependents.delete(selected);
  return {path: new Set([...collect(parents), ...dependents]), dependents};
}

function mapBranchPath(nodes,selected,columns) {
  const laneById = new Map(columns.flatMap(({rows},index) => rows.map(row => [row.id,index])));
  const byId = new Map(nodes.map(row => [row.id,row]));
  return family(nodes,selected,(id,row) =>
    laneById.get(id) <= laneById.get(row.id) || !byId.get(id)?.parents.includes(row.id)).path;
}

function bookPanel(d, model, content) {
  return `<aside class="ln-panel ln-context" tabindex="0" aria-label="Book context"><div class="ln-kicker ln-violet">${esc(d.work)}.care</div>
    <h1>${esc(model.book.title)}</h1><p class="ln-muted">${esc([model.book.author, model.book.year].filter(Boolean).join(" · "))}</p>
    ${content}</aside>`;
}

function treeRows(nodes, includes, expanded = () => true) {
  const lookup = new Map(nodes.map(row => [row.id,row]));
  const referenced = new Set(nodes.flatMap(row => row.parents));
  const roots = nodes.filter(row => !referenced.has(row.id)).map(row => row.id);
  const covered = new Set();
  const cover = root => {
    const pending = [root];
    while (pending.length) {
      const id = pending.pop();
      if (covered.has(id)) continue;
      covered.add(id);
      pending.push(...(lookup.get(id)?.parents || []));
    }
  };
  roots.forEach(cover);
  for (const {id} of nodes) {
    if (!covered.has(id)) {roots.push(id);cover(id);}
  }
  const visible = ids => {
    // Keep the dependency path usable when a tier or a state is hidden.
    const visited = new Set(), out = [], pending = [...ids].reverse();
    while (pending.length) {
      const id = pending.pop(), row = lookup.get(id);
      if (!row || visited.has(id)) continue;
      visited.add(id);
      if (includes(row)) out.push(id);
      else pending.push(...[...row.parents].reverse());
    }
    return out;
  };
  const rows = [], shown = new Set();
  const pending = visible(roots).reverse().map(id => ({id,depth:0,parentIndex:-1}));
  while (pending.length) {
    const {id,depth,parentIndex} = pending.pop(), row = lookup.get(id), shared = shown.has(id);
    shown.add(id);
    const branches = shared ? [] : visible(row.parents);
    const open = branches.length > 0 && expanded(row);
    const index = rows.length;
    rows.push({row,depth,parentIndex,shared,open,branchCount:branches.length});
    if (open) pending.push(...branches.reverse().map(id => ({id,depth:depth+1,parentIndex:index})));
  }
  return rows;
}

function mapTree(nodes, s, stateOf, dependents, selected) {
  const rows = treeRows(nodes,
    row => !s.hidden.has(columnId(row)) && (!s.stateFilter || stateOf(row) === s.stateFilter),
    row => s.treeOpen.get(row.id) ?? (dependents.has(row.id) || row.id === selected || row.layer === "WB"));
  return `<div class="ln-tree" data-tree tabindex="0" aria-label="Dependency tree">
    ${rows.length ? `<ul>${rows.map(({row,depth,shared,open,branchCount}) => `<li style="--tree-depth:${Math.min(depth,12)}">
      ${branchCount ? button("tree-expand",open ? "▾" : "▸",row.id,
        `aria-expanded="${open}" aria-label="${open ? "Collapse" : "Expand"} dependencies of ${esc(row.title || row.id)}"`)
        : '<span class="ln-tree-spacer" aria-hidden="true"></span>'}
      <button type="button" class="ln-tree-node ${s.selection.has(row.id) ? "is-grouped" : ""}" data-act="node" data-id="${esc(row.id)}" aria-pressed="${row.id === selected}">
        ${layerBadge(row)}<span>${esc(row.title || row.id)}</span>
        ${row.title && row.title !== row.id ? `<code>${esc(row.id)}</code>` : ""}
        ${shared ? '<small>Shared dependency</small>' : ""}</button>
      </li>`).join("")}</ul>` : empty("No matching nodes","Show a layer or clear the node state filter.")}</div>`;
}

function familyLayout(nodes, includes) {
  const {width:cardWidth,height:cardHeight,columnGap,rowGap,padding} = mapCard;
  const stepX = cardWidth + columnGap, stepY = cardHeight + rowGap;
  const rows = treeRows(nodes,includes);
  const columns = mapColumns(nodes.filter(includes));
  const cards = new Map();
  const lanes = columns.map(({rows},column) => rows.map(row => {
    const card = {row,column,x:padding + column * stepX,y:0,inputs:[]};
    cards.set(row.id,card);
    return card;
  }));
  // Keep all the connections to a shared input while drawing its card just once.
  const edges = [];
  for (const {row,parentIndex} of rows) {
    if (parentIndex < 0) continue;
    const input = cards.get(row.id), reading = cards.get(rows[parentIndex].row.id);
    if (input === reading || reading.inputs.includes(input)) continue;
    reading.inputs.push(input);
    edges.push({input,reading,throughHidden:!reading.row.parents.includes(row.id)});
  }
  let bottom = padding;
  for (const lane of lanes) {
    const preferred = lane.map((card,index) => {
      const incoming = card.inputs.filter(input => input.column < card.column).map(input => input.y);
      const y = incoming.length ? (Math.min(...incoming) + Math.max(...incoming)) / 2 : padding + index * stepY;
      return {card,y};
    }).sort((a,b) => a.y - b.y);
    let nextY = padding;
    for (const {card,y} of preferred) {
      card.y = Math.max(y,nextY);
      nextY = card.y + stepY;
      bottom = Math.max(bottom,card.y + cardHeight);
    }
  }
  const width = padding * 2 + Math.max(0,lanes.length - 1) * stepX + cardWidth;
  return {cards:[...cards.values()],edges,width,height:bottom + padding,cardWidth,cardHeight};
}

function mapNode(row,x,y,s,state,path,selected) {
  const active = row.id === selected;
  // Long adopted-build version names belong in the viewer, where they can be read in full.
  const version = /^v?\d{1,4}$/i.test(row.version || "") ? row.version : "";
  const title = row.title || row.id;
  const label = title === row.id ? layerLabel(row) : row.id;
  return `<button type="button" class="ln-node ${active ? "is-selected" : ""} ${path.has(row.id) ? "in-path" : ""}
    ${state === "unresolved" ? "is-dashed" : ""} ${s.selection.has(row.id) ? "is-grouped" : ""}"
    data-act="node" data-id="${esc(row.id)}" aria-pressed="${active}" aria-label="${esc(title)} · ${esc(label)}" title="${esc(title)}"
    data-layer="${esc(row.layer)}" style="left:${x}px;top:${y}px;${layerStyle(row)}">
    <span><i class="ln-state" data-status="${esc(state)}" aria-hidden="true">◉</i><code>${esc(label)}</code>
      ${version ? `<b>${esc(version)}</b>` : ""}</span><strong>${esc(title)}</strong></button>`;
}

function mapFamily(nodes, s, stateOf, path, selected) {
  const {cards,edges,width,height} = familyLayout(nodes,
    row => !s.hidden.has(columnId(row)) && (!s.stateFilter || stateOf(row) === s.stateFilter));
  if (!cards.length) return empty("No matching nodes","Show a layer or clear the node state filter.");
  const links = edges.map(({input,reading,throughHidden}) => ({from:input.row.id,to:reading.row.id,throughHidden}));
  const wires = mapWires(new Map(cards.map(card => [card.row.id,card])),links,path);
  const boxes = cards.map(({row,x,y}) => mapNode(row,x,y,s,stateOf(row),path,selected)).join("");
  return mapCanvas({width,height,boxes,edges:wires},"family");
}

function mapWireRoute(from,to,bridgeAt,reciprocal) {
  const {width,height,columnGap} = mapCard;
  const direction = Math.sign(to.x - from.x);
  const x = from.x + (direction < 0 ? 0 : width), endX = to.x + (direction > 0 ? 0 : width);
  const y = from.y + height / 2, endY = to.y + height / 2;
  const tail = reciprocal ? 7 : 0;
  const startSign = direction || 1, endSign = -direction || 1;
  const first = x + startSign * tail, last = endX + endSign * tail;
  const head = `M${x} ${y}${tail ? `H${first}` : ""}`, foot = tail ? `H${endX}` : "";
  const arrow = (edge,center,side) => {
    const back = edge + side * 5;
    return `M${back} ${center-3}L${edge+side} ${center}L${back} ${center+3}`;
  };
  const arrows = reciprocal ? arrow(x,y,startSign) + arrow(endX,endY,endSign) : "";
  if (!direction) {
    const turn = x + columnGap / 2;
    return {d:`${head}C${turn} ${y} ${turn} ${endY} ${last} ${endY}${foot}`,arrows};
  }
  const curve = (start,finish,fromY,toY) => {
    const offset = (finish - start) * .55;
    return `C${start+offset} ${fromY} ${finish-offset} ${toY} ${finish} ${toY}`;
  };
  if (Math.abs(endX - x) <= columnGap) {
    return {d:`${head}${curve(first,last,y,endY)}${foot}`,arrows};
  }
  const bridgeY = bridgeAt(Math.min(from.x,to.x),Math.max(from.x,to.x),(y + endY) / 2);
  const start = x + direction * columnGap * .72, end = endX - direction * columnGap * .72;
  return {d:`${head}${curve(first,start,y,bridgeY)}H${end}${curve(end,last,bridgeY,endY)}${foot}`,arrows};
}

function mapWires(cards,links,path,extraObstacles=[]) {
  const direct = new Map(), lanes = new Map(), corridors = new Map();
  for (const {from,to,throughHidden} of links) {
    if (throughHidden) continue;
    if (!direct.has(from)) direct.set(from,new Set());
    direct.get(from).add(to);
  }
  for (const {x,y} of [...cards.values(),...extraObstacles]) {
    if (!lanes.has(x)) lanes.set(x,[]);
    lanes.get(x).push(y);
  }
  const bridgeAt = (left,right,ideal) => {
    const key = left + ":" + right;
    if (!corridors.has(key)) {
      const rows = [...lanes].filter(([x]) => x > left && x < right).flatMap(([,rows]) => rows).sort((a,b) => a-b);
      const blocked = [];
      for (const y of rows) {
        const low = y - 4, high = y + mapCard.height + 4;
        const last = blocked.at(-1);
        if (last && last[1] >= low) last[1] = high;
        else blocked.push([low,high]);
      }
      corridors.set(key,blocked);
    }
    const obstruction = corridors.get(key).find(([low,high]) => ideal > low && ideal < high);
    if (!obstruction) return ideal;
    const [low,high] = obstruction;
    return ideal - low <= high - ideal ? low : high;
  };
  const quiet = [], highlighted = [];
  for (const {from,to,throughHidden} of links) {
    if (from === to) continue;
    const input = cards.get(from), reading = cards.get(to);
    const reciprocal = !throughHidden && direct.get(to)?.has(from);
    // Face the two arrows along a single wire when the record links both ways.
    if (reciprocal && (input.x > reading.x || input.x === reading.x && input.y > reading.y)) continue;
    const {d,arrows} = mapWireRoute(input,reading,bridgeAt,reciprocal);
    const glow = path.has(from) && path.has(to);
    const classes = [glow && "glow",throughHidden && "ln-via-hidden",input.x >= reading.x && !reciprocal && "ln-return"].filter(Boolean).join(" ");
    (glow ? highlighted : quiet).push(`<path class="${classes}" data-from="${esc(from)}" data-to="${esc(to)}"${reciprocal ? ' data-reciprocal=""' : ""} d="${d}"/>${arrows ? `<path class="${classes} ln-wire-arrow" d="${arrows}"/>` : ""}`);
  }
  return quiet.join("") + highlighted.join("");
}

function mapBoard(d, s) {
  const {book, nodes} = d.graph;
  const selected = d.details.id;
  const node = nodes.find(row => row.id === selected);
  if (!node) return `<section class="ln-panel">${panelTitle("Map", book.title)}
    ${empty("No recorded build", "Open Import to prepare a source or build its reading.", '<button type="button" data-act="import">Open Import</button>')}</section>`;
  const {path, dependents} = family(nodes, selected);
  const stateOf = row => !d.historic && d.divergence.includes(row.id) ? "diverged" : row.status;
  const columns = mapColumns(nodes);
  const statusesHere = [...new Set(nodes.map(stateOf))];
  const visible = columns.filter(column => !s.hidden.has(column.id));
  const layerMenu = columns.map(({id,rows,layer,name}) => `<button class="ln-list-btn" data-act="layer" data-id="${id}" aria-pressed="${!s.hidden.has(id)}">
    <i class="ln-square" data-layer="${layer}" style="${layerStyle(rows[0])}"></i>${esc(name)}<span>${rows.length}</span></button>`).join("");
  const statusMenu = statusesHere.map(key => `<button class="ln-list-btn" data-act="node-status" data-id="${key}" aria-pressed="${s.stateFilter === key}">
    <i class="ln-state" data-status="${key}">◉</i>${statuses[key] || human(key)}<span>${nodes.filter(row => stateOf(row) === key).length}</span></button>`).join("");
  const groups = d.groups.map(group => `<button class="ln-list-btn" data-act="select-group" data-id="${esc(group.id)}">▫ ${esc(group.name)}<span>${group.nodes.length}</span></button>`).join("");
  const ordered = [...columns].reverse().flatMap(column => column.rows);
  let layout;
  if (s.mapLayout === "tree") layout = mapTree(ordered,s,stateOf,dependents,selected);
  else {
    const mapPath = mapBranchPath(nodes,selected,columns);
    layout = s.mapLayout === "family" ? mapFamily(ordered,s,stateOf,mapPath,selected)
      : mapGraph(nodes,visible,s,stateOf,mapPath,selected);
  }
  const viewer = s.viewerOpen ? `<aside class="ln-map-viewer" id="ln-map-viewer" aria-label="Lineage Viewer" hidden>
    <header class="ln-viewer-header"><div><span class="ln-kicker">CARE Lineage</span><strong>Lineage Viewer</strong></div>
      ${button("lineage-viewer","×","", 'aria-label="Dismiss Lineage Viewer" title="Close Lineage Viewer"')}</header>
    ${mapInspector(d,node,ordered.filter(row => path.has(row.id)),stateOf,dependents)}
  </aside>` : "";
  const history = d.history.states.length ? `<section><h3>Build</h3>
    ${d.historic ? '<p class="ln-muted">Read-only saved reading</p>' : ""}
    <select data-change="scrub" aria-label="Inspect a saved version"><option value="">Current build</option>${d.history.states.map(row =>
    `<option value="${esc(row.id)}" ${row.id === d.historic ? "selected" : ""}>${esc(date(row.date) + " · " + short(row.id))}</option>`).join("")}</select></section>` : "";
  const binder = s.binderOpen ? `<div class="ln-map-binder" id="ln-map-binder">${bookPanel(d,d.graph,
    `<section><h3>Layers</h3>${layerMenu}</section>
     <section><h3>Groups</h3>${groups || '<p class="ln-muted">No saved groups.</p>'}
       ${d.local && !d.historic ? button("group-form","Group the selection") : ""}</section>
     <section><h3>Node states</h3>${statusMenu}</section>${history}
     ${s.mapLayout === "tree" ? "" : '<small class="ln-muted">Drag or scroll to pan · Trackpad pinch or ⌘/Ctrl + scroll to zoom<br>Shift-drag to select · F to fit</small>'}`)}</div>` : "";
  return `<section class="ln-map ln-map-grid" aria-label="Lineage map for ${esc(book.title)}">${layout}${binder}${viewer}</section>`;
}

function mapGraph(nodes, visible, s, stateOf, path, selected) {
  const coords = new Map();
  const rowOrder = new Map(), expandCards = [];
  const {width:laneWidth,height:cardHeight,columnGap:laneGap,rowGap,padding:startX} = mapCard;
  const startY = 62, rowHeight = cardHeight + rowGap;
  let maxY = startY + cardHeight;
  const cards = visible.map(({id:key, rows, layer, label}, col) => {
    const ordered = layer === "RAW" || layer === "CH" ? rows : rows.map((row,index) => {
      const upstream = row.parents.map(id => rowOrder.get(id)).filter(Number.isFinite);
      return {row,key:upstream.length ? upstream.reduce((sum,position) => sum + position,0) / upstream.length : index};
    }).sort((a,b) => a.key - b.key).map(({row}) => row);
    ordered.forEach((row,index) => rowOrder.set(row.id,index));
    const filtered = ordered.filter(row => !s.stateFilter || stateOf(row) === s.stateFilter);
    const limit = s.wide.has(key) ? filtered.length : 32;
    let shown = filtered.slice(0, limit);
    if (shown.length < filtered.length) {
      const inFamily = filtered.filter(row => row.id !== selected && path.has(row.id)).slice(0, 5);
      const selectedRows = filtered.filter(row => row.id === selected);
      shown = [...new Map([...shown, ...selectedRows, ...inFamily].map(row => [row.id, row])).values()];
    }
    const x = startX + col * (laneWidth + laneGap);
    const heading = `<span class="ln-column-label" data-column="${key}" data-layer="${layer}" style="left:${x}px;${layerStyle(rows[0])}">${esc(label)} · ${rows.length}</span>`;
    const hasMore = shown.length < filtered.length || s.wide.has(key) && shown.length > 32;
    const moreY = startY + shown.length * rowHeight;
    maxY = Math.max(maxY,startY + shown.length * rowHeight + (hasMore ? 36 : 0));
    const boxes = shown.map((row, index) => {
      const y = startY + index * rowHeight;
      coords.set(row.id, {x, y});
      return mapNode(row,x,y,s,stateOf(row),path,selected);
    }).join("");
    if (hasMore) expandCards.push({x,y:moreY});
    const more = hasMore
      ? button("expand", s.wide.has(key) ? "⌃ Collapse" : `⌄ ${filtered.length - shown.length} more`, key,
               `class="ln-more" style="left:${x}px;top:${moreY}px;width:${laneWidth}px"`) : "";
    return heading + boxes + more;
  }).join("");
  const w = Math.max(340, startX * 2 + visible.length * (laneWidth + laneGap) - laneGap);
  const links = nodes.filter(row => coords.has(row.id)).flatMap(row =>
    row.parents.filter(id => coords.has(id)).map(id => ({from:id,to:row.id})));
  const edges = mapWires(coords,links,path,expandCards);
  return mapCanvas({width:w,height:maxY + 24,boxes:cards,edges},"graph");
}

function mapCanvas({width,height,boxes,edges}, layout) {
  const label = layout === "family" ? "Sideways dependency tree" : "Dependency map";
  return `<div class="ln-map-viewport"><div class="ln-graph" data-graph="${layout}" tabindex="0" aria-label="${label}">
    <div class="ln-map-space" data-width="${width}" data-height="${height}" style="width:${width}px;height:${height}px;--card-width:${mapCard.width}px;--card-height:${mapCard.height}px">
      <svg class="ln-wires" viewBox="0 0 ${width} ${height}" aria-hidden="true">${edges}</svg>${boxes}
    </div></div></div>`;
}

function mapInspector(d, node, line, stateOf, dependents) {
  const selected = node.id;
  const details = d.details;
  const visibleVersions = details.versions || [];
  const versionChoices = visibleVersions.map(row => `<option value="${esc(row.id)}">${esc(row.label || row.id)} · ${esc(short(row.hash))}</option>`).join("");
  const notes = d.historic ? [] : d.notes.filter(note => note.work_id === d.work && note.target.unit_id === selected);
  return `<div class="ln-inspector" tabindex="0" aria-label="Selected node" data-selected-node="${esc(selected)}"><header><div>${layerBadge(node)} <code>${esc(node.id)}</code></div>
    <div class="ln-segment">${details.items?.length && !d.publishedOnly ? button("preview-axiom","Axiom Viewer") : ""}${!d.historic && node.status !== "unresolved" ? button("read","↗ Read",node.id) : ""}</div></header>
    <h2>${esc(node.title || node.id)}</h2>
    <p class="ln-muted">${esc(statuses[stateOf(node)] || human(stateOf(node)))}${details.items ? ` · ${details.items.length} axioms · ${details.trace_count} traces` : ""}</p>
    ${details.excerpt ? `<section><h3>Source excerpt</h3><blockquote>${esc(details.excerpt)}</blockquote></section>` : ""}
    <section><h3>Its family line</h3><div class="ln-family">${line.map(row =>
      `<button class="ln-list-btn ${row.id === selected ? "is-selected" : ""}" data-act="node" data-id="${esc(row.id)}">${layerBadge(row)} <code>${esc(row.id)}</code></button>`).join("")}</div>
    <p class="ln-muted">${dependents.size} recorded dependents</p></section>
    ${details.items?.length ? `<details class="ln-axioms"><summary>Axioms · ${details.items.length}</summary>${details.items.map(row =>
      `<div data-lineage-item="${esc(row.id)}"><code>${esc(row.id)}</code><blockquote>${esc(row.display_text || row.text)}</blockquote>
        ${d.publishedOnly ? "" : button("preview-axiom","View axiom",row.id)}${!d.historic ? " " + button("read-item","Read axiom",row.id) : ""}</div>`).join("")}</details>` : ""}
    <section><h3>Versions</h3>${visibleVersions.map(row => `<div class="ln-version">${chip(row.label || human(row.kind))}
      <div>${esc(date(row.date))} · ${esc(human(row.kind))}<br><code title="${esc(row.hash)}">${esc(short(row.hash))}</code></div></div>`).join("") ||
      `<p class="ln-muted">${esc(node.version || "No revision recorded")}</p>`}
    ${visibleVersions.length > 1 ? `<details><summary>Compare versions</summary><form data-form="compare-units">
      <label>First <select name="first">${versionChoices}</select></label><label>Second <select name="second">${versionChoices}</select></label>
      <button type="submit">Compare fingerprints</button><div role="status"></div></form></details>` : ""}</section>
    <section><h3>Notes on this node</h3>${notes.map(note => `<button class="ln-note-link" data-act="note" data-id="${esc(note.id)}">
    <code>${esc(human(note.kind) + " · " + verdict(note)[1])}</code><span>${esc(note.body)}</span></button>`).join("") || '<p class="ln-muted">No filed notes.</p>'}</section></div>`;
}

function dataEvents(d) {
  const notes = d.notes.filter(note => note.work_id === d.work);
  return [...d.events, ...notes.flatMap(note => [note,...note.thread].map(row => ({
    id:row.id,date:row.date,author:row.author,unit:note.target.id,kind:row.kind ? human(row.kind) : "Review",
    label:row.verdict ? verdicts[row.verdict][1] : row.parent ? "Reply" : "Filed",
  })))];
}

function timelineBoard(d,s) {
  const history = d.history;
  const remaining = new Map([...history.states].sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).map(row => [row.id,row]));
  const states = [];
  while (remaining.size) {
    const next = [...remaining.values()].find(row => row.parents.every(id => !remaining.has(id)));
    if (!next) break;
    states.push(next);
    remaining.delete(next.id);
  }
  const indexes = new Map(states.map((row,index) => [row.id,index+1]));
  const label = row => "v" + indexes.get(row.id);
  const receipts = history.receipts;
  const events = [...dataEvents(d)].sort((a,b) => String(b.date || "").localeCompare(String(a.date || "")));
  const activity = events.length ? `<div class="ln-timeline-events"><h3>Library activity</h3>
    ${events.slice(0,60).map(row => `<div class="ln-timeline-row"><time>${esc(date(row.date))}</time><span>${esc([row.kind, row.unit, human(row.label), row.author].filter(Boolean).join(" · "))}</span><code title="${esc(row.hash || row.id)}">${esc(short(row.hash || row.id))}</code></div>`).join("")}</div>` : "";
  const selected = states.find(row => row.id === s.historyId) || states.at(-1);
  const sidebar = bookPanel(d,d.graph,`<section><h3>Heads</h3>${chip(states.length + " versions")} ${chip(history.heads.length + " heads")}
    ${history.heads.map(id => button("history-select", label(states.find(row => row.id === id)) + " · " + short(id),id,'class="ln-list-btn"')).join("")}
    ${history.heads.length > 1 ? button("compare","⇆ Compare heads") : ""}</section>`);
  if (!selected) return `<div class="ln-grid ${s.panels ? "" : "ln-no-panels"}">${sidebar}<section class="ln-panel ln-main">${panelTitle("Timeline",d.graph.book.title)}
    <div class="ln-dots">${empty("No portable history recorded", "Received .care readings and their ancestry appear here.",
    (d.local && d.currentCandidate ? button("capture","Verify and record current build","","class=ln-primary") + " " : "") + button("view","Object","object"))}</div>${activity}</section></div>`;
  const positions = new Map();
  const rows = new Map(), span = Math.max(1, Date.parse(states.at(-1).date) - Date.parse(states[0].date));
  const width = Math.max(620, states.length * 64 + 55);
  for (const [index,row] of states.entries()) {
    const source = row.source;
    if (!rows.has(source)) rows.set(source, rows.size);
    const xDate = (Date.parse(row.date) - Date.parse(states[0].date)) / span * (width-90);
    const x = 34 + (s.historyMode === "date" && span > 1 ? xDate : (width-90) * index / Math.max(1, states.length - 1));
    // Separate siblings on different rails. The edge always comes from the saved parent IDs.
    const parent = positions.get(row.parents[0]);
    const previousSibling = row.parents.length === 1 && states.slice(0,index).some(candidate => candidate.parents[0] === row.parents[0]);
    positions.set(row.id,{x,y:(parent?.y || 65 + rows.get(source)*72) + (previousSibling ? 45 : 0)});
  }
  const height = Math.max(185, ...[...positions.values()].map(position => position.y+65));
  const connections = states.flatMap(row => row.parents.map(id => {
    const a=positions.get(id), b=positions.get(row.id);
    return a && b ? `<path d="M${a.x} ${a.y}H${(a.x+b.x)/2}V${b.y}H${b.x}"/>` : "";
  })).join("");
  const points = states.map(row => {
    const {x,y}=positions.get(row.id);
    return `<button class="ln-point ${row.id===selected.id ? "is-selected" : ""}" data-act="history-select" data-id="${row.id}"
       title="${esc(date(row.date) + " · " + short(row.id))}" style="left:${x}px;top:${y}px"><b>●</b><code>${label(row)}${history.heads.includes(row.id) ? " · head" : ""}</code></button>`;
  }).join("");
  const colors = {Source:"#c98a5e", Readings:"#7ea2cf", History:"#a593f0", Provenance:"#878194"};
  const totals = states.map(row => Object.values(row.sizes).reduce((a,b) => a+b,0));
  const ceiling = Math.max(1,...totals);
  const growth = states.map((row,index) => `<button data-act="history-select" data-id="${row.id}" title="${label(row)} · ${bytes(totals[index])}"
       aria-label="${label(row)} · ${bytes(totals[index])}">${Object.keys(colors).map(key =>
       `<i style="height:${(row.sizes[key] || 0)*100/ceiling}%;background:${colors[key]}"></i>`).join("")}</button>`).join("");
  const switcher = [["version","By version"],["date","By date"],["receive","Receives"]].map(([key,title]) =>
    button("history-mode",title,key,`aria-pressed="${key===s.historyMode}"`)).join("");
  const table = `<div class="ln-timeline-events"><h3>${s.historyMode === "receive" ? "Received files" : "Latest versions"}</h3>
    ${s.historyMode === "receive" ? [...receipts].reverse().map(receipt =>
      `<div class="ln-timeline-row"><time>${esc(date(receipt.date))}</time><span>${receipt.new_states ? "Reading received · " + receipt.new_states + " new" : "Received again · no new version"}</span><code>${esc(short(receipt.id))}</code></div>`).join("")
      : [...states].reverse().map(row => `<button class="ln-timeline-row" data-act="history-select" data-id="${row.id}"><time>${esc(date(row.date))}</time>
        <span>${label(row)} · ${row.parents.length > 1 ? "Multiple parents" : row.parents.length ? "Descendant" : "First preserved reading"}${row.actor ? " · " + esc(row.actor) : ""}</span><code>${esc(short(row.hash))}</code></button>`).join("")}</div>`;
  const graph = s.historyMode === "receive" ? "" : `<div class="ln-timeline-graph ln-dots"><div style="width:${width}px;height:${height}px">
    <svg class="ln-wires" viewBox="0 0 ${width} ${height}" aria-hidden="true">${connections}</svg>${points}</div></div>
    <section class="ln-growth"><h3>Growth rings · recorded snapshot bytes</h3><div class="ln-growth-plot">${growth}</div>
      <div class="ln-legend">${Object.entries(colors).map(([key,color]) => `<span style="--legend:${color}">${key}</span>`).join("")}</div></section>`;
  const current = `<section class="ln-panel ln-main">${panelTitle("Timeline",d.graph.book.title,`<div class="ln-segment">${switcher}</div>`)}${graph}${table}${activity}</section>`;
  const predecessors = selected.parents.map(id => states.find(row => row.id === id)).filter(Boolean);
  const inspector = `<aside class="ln-panel ln-inspector"><header>${chip(label(selected),"violet")}<time>${esc(date(selected.date))}</time></header>
    <h2>${selected.parents.length ? "Reading received" : "First preserved reading"}</h2><p class="ln-muted">First seen in this history store.</p><section><h3>Snapshot hash</h3><code class="ln-hash">${esc(selected.hash)}</code></section>
    <section><h3>Parent snapshots</h3>${predecessors.map(row => `<div class="ln-version">${chip(label(row))}<code title="${esc(row.hash)}">${esc(short(row.hash))}</code></div>`).join("") || '<p class="ln-muted">Root state</p>'}</section>
    ${s.compare ? `<section><h3>Head identities</h3>${states.filter(row => history.heads.includes(row.id)).map(row => `<p><code>${esc(row.hash)}</code></p>`).join("")}</section>` : ""}
    <section><h3>Snapshot by layer</h3>${Object.entries(selected.sizes).map(([key,size]) => `<div class="ln-meter"><span>${key}</span><meter min="0" max="${Math.max(...Object.values(selected.sizes),1)}" value="${size}"></meter><code>${bytes(size)}</code></div>`).join("")}</section>
    ${d.local ? button("snapshot","↗ Open saved version",selected.id,'class="ln-primary"') : ""}</aside>`;
  return `<div class="ln-grid ${s.panels ? "" : "ln-no-panels"}">${sidebar}${current}${inspector}</div>`;
}

const objectMarks = {
  disclosure: '<path d="M-17 0v-6a17 10 0 0 1 34 0v6"/><rect x="-25" y="0" width="50" height="17" rx="4"/>',
  provenance: [-50,-17,17,50].map(x => `<path transform="translate(${x} 1)" d="m-4 12 8-15m0 15 8-15M-8 2H9M-10 7H7"/>`).join(""),
  history: '<path d="M-65 11h130m-103 0C-20 11-21-6 0-6h27c16 0 18 17 38 17"/><ellipse cx="-65" cy="11" rx="5" ry="2.5"/><ellipse cx="-38" cy="11" rx="5" ry="2.5"/><ellipse cy="-6" rx="5" ry="2.5"/><ellipse cx="27" cy="-6" rx="5" ry="2.5"/><ellipse cx="65" cy="11" rx="5" ry="2.5"/>',
  scholarship: '<rect x="-42" y="-12" width="84" height="34" rx="3" class="ln-object-paper"/><path class="ln-object-ink" d="M-32-4h57M-32 3h64m-64 7h60m-60 7h47"/>',
  readings: ['#6e98c6','#6fb59f','#a593f0','#d8d2c3'].map((fill,i) => `<rect x="${i * 24 - 46}" y="-10" width="18" height="31" rx="2" fill="${fill}" stroke="none"/>`).join(""),
  source: '<path d="M-55-10h110m-110 7h99m-99 7h78m-78 7H55m-110 7h91"/>',
};

function objectDrawing(parts, packed, activePart) {
  const spacing = packed ? 15 : 61;
  const height = 168 + spacing * (parts.length - 1);
  const plates = parts.map(({id,color},index) => {
    const y = 21 + index * spacing;
    const side = "M32 42v14l64 44h132l64-44V42l-64 44H96Z";
    const face = "M32 42 96 0h132l64 42-64 44H96Z";
    const mark = packed
      ? (index === 0 ? '<path class="ln-packed-mark" d="M44 0 0-15-43-2v24L0 35l44-14"/><ellipse class="ln-packed-dot" cy="10" rx="6" ry="3.5"/>' : "")
      : objectMarks[id];
    return `<g class="ln-object-layer" data-part="${id}" data-active="${id === activePart}" ${packed ? "" : `data-act="object-part" data-id="${id}"`} style="--plate:${color}" transform="translate(0 ${y})">
      <path class="ln-object-side" d="${side}"/><path class="ln-object-edge" d="M228 86v14l64-44V42Z"/>
      <path class="ln-object-face" d="${face}"/>
      ${mark ? `<g class="ln-object-mark" transform="translate(162 ${packed ? 32 : 58})">${mark}</g>` : ""}
      ${packed ? "" : '<path class="ln-object-leader" d="M298 42h24"/><circle class="ln-object-dot" cx="324" cy="42" r="2.2"/>'}
    </g>`;
  }).reverse().join("");
  const bottom = height - 28;
  return `<svg viewBox="0 0 344 ${height}" aria-hidden="true">
    <ellipse cx="163" cy="${bottom}" rx="120" ry="12" class="ln-object-shadow"/>
    ${packed ? "" : `<path class="ln-object-guides" d="M32 62V${bottom-22}M292 62V${bottom-22}"/>`}
    ${plates}</svg>`;
}

function objectBoard(d,s) {
  const snapshot = d.history.states.find(row => row.id === d.historic) || (d.history.heads.length === 1 ? d.history.states.find(row => row.id === d.history.heads[0]) : null);
  const totals = Object.fromEntries(ranks.map(key => [key,d.graph.nodes.filter(row => row.layer === key && row.status !== "unresolved").length]));
  const notes = d.notes.filter(row => row.work_id === d.work).length;
  const language = d.graph.book.language;
  let sourceLanguage = language;
  try { if (language) sourceLanguage = new Intl.DisplayNames(["en"],{type:"language"}).of(language); } catch (_) {}
  const parts = [
    ["Disclosure","What may leave · what stays private","Choose when reviewing export","#d4d2d8"],
    ["Provenance",snapshot ? bytes(snapshot.sizes.Provenance || 0) + " of snapshot evidence" : "Seal and recorded evidence",snapshot ? short(snapshot.seal) : d.currentCandidate ? "Verify on prepare" : "Awaiting snapshot","#9cbed2"],
    ["History",d.history.states.length + " states · " + d.history.heads.length + " heads",d.history.states.length ? "Recorded" : "No snapshots","#a593f0"],
    ["Scholarship",notes + " notes · " + d.groups.length + " groups","Opt-in for book history","#d8cfbb"],
    ["Readings",["CH","CL","MC","WB"].map(key => totals[key] + " " + key).join(" · "),"","#82abcd"],
    ["Source",totals.RAW + " chapters" + (sourceLanguage ? " · " + sourceLanguage : ""),"","#da9c6c"],
  ].map(([name,summary,tag,color]) => ({id:name.toLowerCase(),name,summary,tag,color}));
  const packed = s.objectMode === "packed";
  const cards = parts.map(({id,name,summary,tag,color}) => `<button type="button" class="ln-object-part" data-act="object-part" data-id="${id}"
    aria-pressed="${s.objectPart === id}" style="--plate:${color}"><span><span class="ln-object-layer-name">${name}</span>
    <span class="ln-object-detail">${esc(summary)}</span></span>${tag ? chip(tag) : ""}</button>`).join("");
  const preview = `<figure class="ln-object-drawing">${objectDrawing(parts,packed,packed ? "" : s.objectPart)}
    ${packed ? `<figcaption><strong>${esc(d.graph.book.title)}</strong> ${chip(".care","violet")}
      <div class="ln-muted">${snapshot ? "Recorded snapshot" : "Build preview"}</div></figcaption>` : ""}</figure>`;
  const digest = snapshot?.hash;
  const current = `<section class="ln-main ln-object-main" aria-label="CARE object for ${esc(d.graph.book.title)}">
    <div class="ln-object-canvas" data-object-mode="${s.objectMode}">${preview}${packed ? "" : `<div class="ln-object-parts" aria-label="Object layers">${cards}</div>`}</div>
    <footer class="ln-object-foot"><h3>Snapshot identity</h3>${digest ? `<code class="ln-hash">${esc(digest)}</code>` :
      `<p class="ln-muted">${d.history.heads.length > 1 ? "Choose a history head in export or Timeline." : "A verified reading kept in history gets a snapshot identity."}</p>`}</footer></section>`;
  const selected = parts.find(part => part.id === s.objectPart) || parts.at(-1);
  return `<div class="ln-object-stage">${current}
    <aside class="ln-object-inspector ln-inspector" aria-label="Object layer contents" data-selected-node="${selected.id}" tabindex="0" style="--plate:${selected.color}">
      <div class="ln-kicker">Object layer</div><h2>${selected.name}</h2><p class="ln-muted">${esc(selected.summary)}</p>
      ${packed ? `<nav class="ln-segment ln-object-layer-nav" aria-label="Object layers">${parts.map(part =>
        button("object-part",part.name,part.id,`aria-pressed="${s.objectPart === part.id}"`)).join("")}</nav>` : ""}
      ${objectContents(d,selected.id,snapshot)}
    </aside></div>`;
}

function objectContents(d, layer, snapshot) {
  if (layer === "source" || layer === "readings") {
    const columns = mapColumns(d.graph.nodes.filter(row => row.status !== "unresolved" &&
      (layer === "source" ? row.layer === "RAW" : ranks.includes(row.layer) && row.layer !== "RAW")));
    const list = rows => rows.map(row => `<button type="button" class="ln-list-btn ln-object-row" data-act="object-node" data-id="${esc(row.id)}">
      ${layerBadge(row)}<span><strong>${esc(row.title || row.id)}</strong>${row.title && row.title !== row.id ? `<code>${esc(row.id)}</code>` : ""}</span></button>`).join("");
    return columns.map(({name,rows}) => layer === "source" ? `<section aria-label="Source chapters">${list(rows)}</section>` :
      `<details class="ln-object-section" open><summary>${esc(name)} <span>${rows.length}</span></summary>${list(rows)}</details>`).join("") ||
      `<p class="ln-muted">No recorded ${layer === "source" ? "source chapters" : "readings"}.</p>`;
  }
  if (layer === "provenance") {
    return snapshot ? `<section><h3>Build seal</h3><code class="ln-hash">${esc(snapshot.seal)}</code>
      <h3>Snapshot fingerprint</h3><code class="ln-hash">${esc(snapshot.hash)}</code>
      <p>${snapshot.files} recorded resources · ${bytes(snapshot.sizes.Provenance || 0)} of evidence</p></section>` :
      `<p class="ln-muted">${d.currentCandidate ? "Review export to verify the current build and its recorded evidence." : "A verified snapshot lists its build seal and evidence here."}</p>`;
  }
  if (layer === "history") {
    const rows = [...d.history.states].reverse().map(row =>
      `<button type="button" class="ln-list-btn ln-object-row" data-act="object-state" data-id="${esc(row.id)}">
        <span><strong>${esc(date(row.date))}${d.history.heads.includes(row.id) ? " · Head" : ""}</strong><code>${esc(short(row.hash || row.id))}</code></span></button>`).join("");
    return `<section><h3>Saved snapshots</h3>${rows || '<p class="ln-muted">No saved snapshots.</p>'}</section>
      ${d.history.receipts.length ? button("object-receipts",`Received files · ${d.history.receipts.length}`) : ""}`;
  }
  if (layer === "scholarship") {
    const notes = d.notes.filter(row => row.work_id === d.work).map(note =>
      `<button type="button" class="ln-note-link" data-act="note" data-id="${esc(note.id)}">
        <code>${esc(human(note.kind) + " · " + (note.author || note.target.id))}</code><span>${esc(note.body)}</span></button>`).join("");
    const groups = d.groups.map(group => `<details class="ln-object-section"><summary>${esc(group.name)} <span>${group.nodes.length}</span></summary>
      ${group.nodes.map(id => `<p><code>${esc(id)}</code></p>`).join("")}</details>`).join("");
    return `<section><h3>Notes</h3>${notes || '<p class="ln-muted">No filed notes.</p>'}</section>
      <section><h3>Groups</h3>${groups || '<p class="ln-muted">No saved groups.</p>'}</section>`;
  }
  return `<section><h3>Research share</h3><p>Derived readings and ancestry metadata.</p></section>
    <section><h3>Book history</h3><p>Sealed readings, source files, provenance and selected ancestry.</p>
      <p class="ln-muted">Include private notes, threads and groups when reviewing export.</p></section>`;
}

function noteRows(notes) {
  return notes.map(note => {
    const [mark, state] = verdict(note);
    return `<button class="ln-dispute-row" data-act="note" data-id="${esc(note.id)}">
      <span class="ln-mark" data-kind="${esc(note.verdict || note.kind)}">${mark}</span><code>${esc(note.target.id)}</code>
      <span>${esc(human(note.break_kind || note.kind))} <small>${esc(note.pins[0]?.quote || note.body)}</small></span>
      <span>${esc(note.author)}</span><time>${esc(date(note.date))}</time>
      <span data-kind="${esc(note.verdict || note.kind)}">${esc(state)}</span></button>`;
  }).join("");
}

function ledger(d,s) {
  const notes = d.notes.filter(note => s.scope === "all" || note.work_id === d.work);
  const bins = {all:notes, open:notes.filter(note => !note.verdict), resolved:notes.filter(note => note.verdict && note.verdict !== "withdrawn"),
                withdrawn:notes.filter(note => note.verdict === "withdrawn")};
  const scope = button("scope","This book","book",`aria-pressed="${s.scope === "book"}"`) + button("scope","Whole library","all",`aria-pressed="${s.scope === "all"}"`);
  const filters = Object.entries(bins).map(([key, rows]) => button("filter-note",human(key) + " " + rows.length,key,`aria-pressed="${key === s.filter}"`)).join("");
  const graphKinds = ["challenge","alternative_reading","support"];
  const byUnit = new Map();
  for (const note of notes) {
    const unit = note.target.unit_id;
    const group = byUnit.get(unit) || {id:unit, counts:{}, note:note.id};
    group.counts[note.kind] = (group.counts[note.kind] || 0) + 1;
    byUnit.set(unit,group);
  }
  const chapters = s.scope === "book" ? d.graph.nodes.filter(node => node.layer === "CH") : [];
  const graphRows = [...new Map([...chapters.map(row => [row.id,byUnit.get(row.id) || {id:row.id,counts:{}}]),...byUnit]).values()];
  const max = Math.max(1,...graphRows.map(row => graphKinds.reduce((sum,kind) => sum + (row.counts[kind] || 0),0)));
  const snag = notes.length ? `<div class="ln-snag">
    ${graphRows.map(row => `<button data-act="note" data-id="${esc(row.note || "")}" ${row.note ? "" : "disabled"} title="${esc(row.id)}" aria-label="${esc(row.id)}">
      ${graphKinds.map(kind => `<i data-kind="${kind}" style="height:${(row.counts[kind] || 0)*86/max}%"></i>`).join("")}</button>`).join("")}</div>` : '<p class="ln-muted">Challenges, alternative readings and support will appear here when filed.</p>';
  const current = `<section class="ln-panel ln-main">${panelTitle("Disputes",d.graph.book.title,`<div class="ln-segment">${scope}</div>`)}
    <section class="ln-snag-section"><h3>Where readers snag</h3><div class="ln-legend"><span style="--legend:#f19a92">Challenges</span><span style="--legend:#bcaaf6">Alternative readings</span><span style="--legend:#8fd3aa">Support</span></div>
      ${snag}</section><section class="ln-ledger"><div class="ln-segment">${filters}</div>
    ${bins[s.filter].length ? '<div class="ln-dispute-row ln-table-head"><span></span><span>Target</span><span>Kind of note</span><span>By</span><span>Opened</span><span>Status</span></div>'
      + noteRows([...bins[s.filter]].reverse()) : empty("No entries", "File a note from an axiom in the Library.")}</section></section>`;
  const dissent = new Map();
  for (const note of notes.filter(row => row.verdict === "upheld")) dissent.set(note.target.id,(dissent.get(note.target.id)||0)+1);
  const side = `<aside class="ln-panel ln-inspector"><section><h3>Hall of refutations</h3><p class="ln-muted">Refutation certificates appear after an applied correction.</p></section>
    <section><h3>Dissent on record</h3>${[...dissent].map(([key,count]) => `<p><code>${esc(key)}</code> · ${count}</p>`).join("") || '<p class="ln-muted">No reviewed dissent.</p>'}</section>
    <section><h3>Known misreadings</h3><p class="ln-muted">Build-linked checks are planned.</p></section></aside>`;
  return `<div class="ln-grid ln-two ${s.panels ? "" : "ln-no-panels"}">${current}${side}</div>`;
}

function pins(note) {
  return note.pins.map(pin => `<span class="ln-chip source" title="${esc(pin.id + " · " + pin.start + "–" + pin.end)}">¶ ${esc(pin.language)} “${esc(pin.quote)}”</span>`).join("");
}

function inquiry(d,s,note) {
  const [mark, state] = verdict(note);
  const canReview = d.actor === "William";
  const canWithdraw = d.actor === note.author;
  const form = !d.local || note.verdict ? "" : `<form data-form="thread" data-note="${esc(note.id)}"><label>Reply or review
    <textarea name="body" rows="3" maxlength="12000" required></textarea></label>
    <div class="ln-segment"><label>Record <select name="verdict"><option value="">Reply</option>
      ${canReview ? '<option value="upheld">Keep dissent</option>' : ""}
      ${canReview && note.kind === "support" ? '<option value="attested">Attest</option>' : ""}
      ${canReview && note.kind === "alternative_reading" ? '<option value="alternative">Keep both readings</option>' : ""}
      ${canWithdraw ? '<option value="withdrawn">Withdraw</option>' : ""}</select></label>
      <button type="submit" class="ln-primary">Save</button></div></form>`;
  const times = [note,...note.thread];
  const sidebar = `<aside class="ln-panel ln-context"><code class="ln-violet">${esc(note.target.id)}</code><h1>This axiom’s line</h1>
    <section>${times.map(turn => `<div class="ln-version"><i>○</i><div><time>${esc(date(turn.date))}</time><br>${esc(turn.verdict ? verdicts[turn.verdict][1] : turn.kind ? human(turn.kind) : "Reply")}</div></div>`).join("")}</section>
    <section><h3>Taking part</h3><p>${esc([...new Set(times.map(turn => turn.author))].join(" · "))}</p></section></aside>`;
  const header = panelTitle("Disputes",note.target.id,button("back-notes","← Disputes") + chip(mark + " " + state,"violet"));
  const current = `<section class="ln-panel ln-main">${header}<div class="ln-inquiry">
    <article class="ln-quoted"><h3>Wording at filing · ${esc(note.target.version || "version unlabelled")}</h3><blockquote>${esc(note.target.text)}</blockquote></article>
    <h3>The disputation</h3><div class="ln-thread">
      <article><header><code>${esc(human(note.kind) + (note.break_kind ? " · " + human(note.break_kind) : ""))}</code> ${esc(note.author)} <time>${esc(date(note.date))}</time></header>
        ${note.restatement ? `<p class="ln-muted"><b>Restatement · ${esc(note.restatement.check)}</b><br>${esc(note.restatement.text)}</p>` : ""}
        <blockquote>${esc(note.body)}</blockquote><div class="ln-pins">${pins(note)}</div></article>
      ${note.thread.map(turn => `<article><header><code>${turn.verdict ? "Review" : "Reply"}</code> ${esc(turn.author)} <time>${esc(date(turn.date))}</time></header><blockquote>${esc(turn.body)}</blockquote>
        ${turn.verdict ? chip(verdicts[turn.verdict][1],"violet") : ""}</article>`).join("")}</div>${form}</div></section>`;
  const side = `<aside class="ln-panel ln-inspector"><section><h3>Outcome</h3><h2 data-kind="${esc(note.verdict || note.kind)}">${mark} ${state}</h2>
    <p class="ln-muted">Private · ${esc(note.author)}</p></section><section><h3>Axiom fingerprint</h3><code class="ln-hash">${esc(note.target.hash)}</code></section>
    <section><h3>Cite this note</h3><code class="ln-hash">${esc(note.id)}</code>${button("citation","Copy citation",note.id)}</section></aside>`;
  return `<div class="ln-grid ${s.panels ? "" : "ln-no-panels"}">${sidebar}${current}${side}</div>`;
}

function faultLine(d,s,note) {
  const affected = [...family(d.graph.nodes,note.target.unit_id).dependents];
  const side = `<aside class="ln-panel ln-inspector"><code class="ln-violet">${esc(note.target.id)}</code><h2>Fault line</h2>
    <p class="ln-muted">Both readings are kept in the local ledger.</p><section><h3>Read the two versions</h3><div class="ln-segment">
    ${[["a","Reading A"],["b","Reading B"],["both","Side by side"]].map(([key, title]) => button("reading",title,key,`aria-pressed="${s.reading === key}"`)).join("")}</div></section>
    <section><h3>Recorded dependents</h3>${affected.map(id => `<p><code>${esc(id)}</code></p>`).join("") || '<p class="ln-muted">No recorded dependents.</p>'}</section>
    ${button("thread","Open thread",note.id)}</aside>`;
  const current = `<section class="ln-panel ln-main">${panelTitle("Disputes",note.target.id,button("back-notes","← Disputes") + chip("⑂ Both readings kept","violet"))}
    <div class="ln-fault ln-dots"><div class="ln-readings">
      ${s.reading !== "b" ? `<article><h3>Reading A · ${esc(note.target.version)}</h3><blockquote>${esc(note.target.text)}</blockquote></article>` : ""}
      ${s.reading !== "a" ? `<article class="ln-alt"><h3>Reading B · ${esc(note.author)}</h3><blockquote>${esc(note.body)}</blockquote></article>` : ""}
    </div><div class="ln-seam">⑂ &nbsp; Shared passage evidence</div><div class="ln-floor">${pins(note)}</div></div>
    <footer class="ln-object-foot"><h3>The disagreement, kept</h3><p>${esc(date(note.date))} · ${esc(note.author)} filed an alternative reading</p></footer></section>`;
  return `<div class="ln-grid ln-two ${s.panels ? "" : "ln-no-panels"}">${current}${side}</div>`;
}

const previewIcons = {
  book:'<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H11a2 2 0 0 1 2 2v14.5a2.7 2.7 0 0 0-2-1H6.5A2.5 2.5 0 0 1 4 16V5.5Zm16 0A2.5 2.5 0 0 0 17.5 3H15a2 2 0 0 0-2 2v14.5a2.7 2.7 0 0 1 2-1h2.5A2.5 2.5 0 0 0 20 16V5.5Z"/>',
  shelf:'<path d="M3 6c4-1 7 0 9 2 2-2 5-3 9-2v12c-4-1-7 0-9 2-2-2-5-3-9-2zM12 8v12"/>',
  expand:'<path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/>',
  full:'<path d="M12 5H5v14h14v-7M13 4h7v7m0-7-9 9"/>',
  minimize:'<path d="M5 17h14"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  back:'<path d="m14 7-5 5 5 5"/>',
  forward:'<path d="m10 7 5 5-5 5"/>',
};

function previewIcon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${previewIcons[name]}</svg>`;
}

function previewControl(action, label, icon, attributes="") {
  return `<button type="button" data-act="${action}" aria-label="${label}" title="${label}" ${attributes}>${previewIcon(icon)}</button>`;
}

function libraryPreviewEntry(data, item="", id=data.details.id) {
  if (data.historic || !data.work) return null;
  const node = data.graph.nodes.find(row => row.id === id && row.status !== "unresolved");
  if (!node || item && (id !== data.details.id || !data.details.items?.some(row => row.id === item))) return null;
  const route = {view:"workspace",work:data.work};
  if (node.layer === "RAW") route.chapter = node.id;
  else {
    route.unit = node.id;
    if (node.source_raw_unit_id) route.chapter = node.source_raw_unit_id;
    if (item) route.focus_axiom = item;
  }
  return {route,title:node.title || node.id,layer:node.layer,node:node.id};
}

function mountPreviewPanels(host, win) {
  host.innerHTML = `<div class="ln-preview-tools" data-preview-tools role="group" aria-label="Reading previews" hidden>
    ${previewControl("lineage-viewer","Open Lineage Viewer","book",'aria-expanded="false" aria-controls="ln-map-viewer"')}
    ${previewControl("preview-library","Open Library","book",'aria-expanded="false" aria-controls="ln-preview-library"')}</div>
    <aside class="ln-preview-panel" id="ln-preview-library" aria-label="Library Pane" hidden>
      <header>
        <div class="ln-preview-history">
          ${previewControl("library-back","Back in Library Pane","back",'data-pane-history="back"')}
          ${previewControl("library-forward","Forward in Library Pane","forward",'data-pane-history="forward"')}
        </div>
        <div class="ln-preview-heading"><small>Reading pane</small><strong>CARE Library</strong></div>
        <div class="ln-preview-actions" role="group" aria-label="Library Pane controls">
          ${previewControl("library-shelf","Open bookshelf","shelf")}
          ${previewControl("library-expand","Expand Library Pane","expand",'aria-pressed="false"')}
          ${previewControl("library-full","Open in main Library","full")}
          ${previewControl("library-minimize","Minimise Library Pane","minimize")}
          ${previewControl("library-close","Close Library Pane","close")}
        </div>
      </header>
      <iframe title="Reading in the Library Pane"></iframe>
    </aside>`;
  const rail = host.querySelector("[data-preview-tools]");
  const viewer = rail.querySelector('[data-act="lineage-viewer"]');
  const library = rail.querySelector('[data-act="preview-library"]');
  const pane = host.querySelector("#ln-preview-library");
  const frame = pane.querySelector("iframe");
  const expandButton = pane.querySelector('[data-act="library-expand"]');
  let showing = false;
  let canPreview = false;
  let readable = false;
  let selectedNode = "";

  const paint = () => {
    pane.hidden = !(showing && canPreview && readable);
    library.setAttribute("aria-expanded",String(!pane.hidden));
  };
  const setHeading = entry => {
    const shelf = entry.route.view === "library";
    pane.dataset.libraryLayer = shelf ? "" : (entry.layer || "").toLowerCase();
    pane.querySelector("small").textContent = shelf ? "Bookshelf" : "Reading pane";
    pane.querySelector("strong").textContent = shelf ? "CARE Library" : entry.title || "CARE Library";
  };
  const restore = entry => {
    const request = win.crypto?.randomUUID?.() || Date.now().toString(36);
    const target = new URL(readingPaneURL(win.location.href,entry.route,request,entry.node));
    if (entry.fragment) target.hash = entry.fragment;
    setHeading(entry);
    frame.src = target.href;
    history.watch(frame,target,request,(route,fragment) => {
      const previous = history.current() || entry;
      const sameBook = route.work === previous.route.work;
      const sameReading = sameBook && previous.node === (route.unit || route.chapter);
      const next = {...previous,route,fragment,node:sameReading ? previous.node : "",
        title:sameReading ? previous.title : "",layer:sameReading ? previous.layer : ""};
      // The reader fills in the source chapter for a sheet with no explicit anchor.
      const resolvedChapter = route.unit && route.chapter &&
        history.matches({...next,route:{...route,chapter:""}});
      history.visit(next,{replace:resolvedChapter});
      setHeading(next);
    });
  };
  const history = createLibraryPaneHistory(pane,restore);
  const resume = () => {showing=true;paint();};
  const open = (entry, {recenter=false}={}) => {
    const chapter = history.current()?.route.chapter;
    if (entry.route.unit && !entry.route.chapter && chapter) {
      const anchored = {...entry,route:{...entry.route,chapter}};
      if (history.matches(anchored)) entry = anchored;
    }
    const same = history.matches(entry);
    history.visit(entry);
    if (!same || recenter) restore(entry);
    resume();
  };
  const minimise = () => {showing=false;paint();};
  const close = () => {
    minimise();
    history.clear();
    frame.removeAttribute("src");
    pane.classList.remove("ln-preview-expanded");
    expandButton.setAttribute("aria-pressed","false");
    expandButton.setAttribute("aria-label","Expand Library Pane");
    expandButton.title = "Expand Library Pane";
  };
  return {
    open, resume, minimise, close, current:history.current,
    showing: () => showing,
    focusViewer: () => viewer.focus({preventScroll:true}),
    setViewerExpanded(open) {
      const label = open ? "Close Lineage Viewer" : "Open Lineage Viewer";
      viewer.setAttribute("aria-expanded",String(open));
      viewer.setAttribute("aria-label",label);
      viewer.title = label;
    },
    focusLibrary: () => library.focus({preventScroll:true}),
    focusPane: () => pane.querySelector('[data-act="library-minimize"]').focus({preventScroll:true}),
    update(d,s) {
      const follow = showing && canPreview && selectedNode && selectedNode !== d.details.id
        && history.current()?.node !== d.details.id;
      selectedNode = d.details.id;
      canPreview = s.view === "map" && s.mapResolution === "sheets" && Boolean(d.details.id);
      readable = !d.historic && Boolean(showing && history.current() || libraryPreviewEntry(d));
      rail.hidden = !canPreview;
      rail.dataset.libraryLayer = d.previewLayer;
      library.disabled = !readable;
      const entry = follow && canPreview && libraryPreviewEntry(d);
      if (entry) open(entry);
      else paint();
    },
    expand() {
      const expanded = pane.classList.toggle("ln-preview-expanded");
      const label = expanded ? "Restore Library Pane size" : "Expand Library Pane";
      expandButton.setAttribute("aria-pressed",String(expanded));
      expandButton.setAttribute("aria-label",label);
      expandButton.title = label;
    },
    full() {
      const entry = history.current();
      if (!entry) return;
      const target = new URL(win.location.href);
      target.search = new URLSearchParams(entry.route).toString();
      target.hash = entry.fragment || "";
      win.location.assign(target.href);
    },
    destroy() {history.clear();host.replaceChildren();},
  };
}

function readingPaneURL(location, route, request, node="") {
  const address = new URL(location);
  address.search = "";
  address.hash = "";
  const params = {...route, care_studio_embed:"1", care_studio_pane_reading:"1", care_studio_request:request};
  if (node && node === (route.unit || route.chapter)) params.care_studio_focus_pane = node;
  for (const [key,value] of Object.entries(params)) {
    if (value) address.searchParams.set(key,value);
  }
  return address.href;
}

function zoomControls(s) {
  return `<div class="ln-zoom" role="group" aria-label="Map zoom">
    ${button("zoom-out","−","",'aria-label="Zoom out"')}
    ${button("zoom-reset",zoomLabel(s.cameras[s.mapLayout].zoom),"",'aria-label="Reset zoom to 100%"')}
    ${button("zoom-in","+","",'aria-label="Zoom in"')}
    ${button("fit","Fit","",'aria-label="Fit whole map"')}</div>`;
}

function formatBar(d,s,status) {
  const map = s.view === "map" && d.work;
  const detail = map && s.mapResolution !== "sheets";
  const object = s.view === "object" && d.work;
  const resolution = map && d.axiomMapAvailable ? `<nav aria-label="Map resolution" class="ln-segment">
    ${button("map-resolution","Sheets","sheets",`aria-pressed="${!detail}"`)}
    ${typeof lineageAtlasMarkup === "function" ? button("map-resolution","Connections","connections",`aria-pressed="${s.mapResolution === "connections"}"`) : ""}
    ${button("map-resolution","Inspector","axioms",`aria-pressed="${s.mapResolution === "axioms"}"`)}</nav>` : "";
  const layout = map && !detail ? `<nav aria-label="Map layout" class="ln-segment">${Object.entries(mapLayouts).map(([id,label]) =>
    button("map-layout",label,id,`aria-pressed="${s.mapLayout === id}"`)).join("")}</nav>` : "";
  const objectTools = object ? `<nav class="ln-segment" aria-label="Object view">${["inside","packed"].map(id =>
    button("object-mode",human(id),id,`aria-pressed="${s.objectMode === id}"`)).join("")}</nav>
    ${d.local ? `<div class="ln-segment" role="group" aria-label="CARE file exchange">
      ${button("send","Send","",d.currentCandidate || d.history.states.length ? 'title="Review export"' :
        'disabled title="Export needs a sealed build or a saved snapshot"')}
      ${button("receive","Receive","",'title="Choose a .care file"')}</div>` : ""}` : "";
  const sidebar = map ? detail ? "" : button("binder","◫ Binder","",`aria-expanded="${s.binderOpen}" aria-controls="ln-map-binder"`) :
    !object && d.work ? button("panels","◫ Panels","",`aria-pressed="${s.panels}"`) : "";
  return `<div class="ln-toolbar"><div class="ln-tools" role="group" aria-label="Lineage format bar">${d.publishedOnly ? "" : button("choose-book","Books","",'title="Choose a book in Lineage"')}${sidebar}
    ${d.publishedOnly ? "" : `<nav aria-label="Lineage views" class="ln-segment">${Object.entries(views).map(([id,label]) =>
      button("view",label,id,`aria-pressed="${id === s.view}"`)).join("")}</nav>`}
    ${resolution}${layout}${map && !detail && s.cameras[s.mapLayout] ? zoomControls(s) : ""}
    ${map && !detail && d.local && !d.historic ? button("group-form","▫ Group") : ""}
    ${map && !detail && s.stateFilter ? button("node-status","Clear filter") : ""}
    ${map && d.historic ? button("live","Return to current build") : ""}${objectTools}</div>
    ${map ? "" : `<span class="ln-status"><i></i>${esc(status)}</span>`}</div>`;
}

const lineageTitleOrder = new Intl.Collator(undefined,{numeric:true,sensitivity:"base"});

function lineageRecentBooks(books,storage) {
  const visits = new Map(books.map(book => [book.id, Date.parse(book.visitedAt) || 0]));
  try {
    const history = JSON.parse(storage.getItem("care-writing-book-history-v1") || "[]");
    if (Array.isArray(history)) {
      for (const entry of history) {
        if (entry?.kind === "book" && visits.has(entry.id)) {
          visits.set(entry.id,Math.max(visits.get(entry.id),Date.parse(entry.at) || 0));
        }
      }
    }
  } catch (_) { /* The catalogue can still supply saved Reader visits. */ }
  return books.filter(book => visits.get(book.id)).sort((a,b) => visits.get(b.id) - visits.get(a.id)).slice(0,6);
}

function lineageBookPicker(books,win) {
  const alphabetical = [...books].sort((a,b) => lineageTitleOrder.compare(a.title,b.title) ||
    lineageTitleOrder.compare(a.author,b.author));
  let storage;
  try { storage = win.sessionStorage; } catch (_) {}
  const recent = lineageRecentBooks(alphabetical,storage);
  const choices = rows => rows.map(book => `<button type="button" data-act="book" data-id="${esc(book.id)}">
    <strong>${esc(book.title)}</strong>${book.author ? `<span>${esc(book.author)}</span>` : ""}</button>`).join("");
  return `<section class="ln-panel ln-picker" aria-labelledby="ln-picker-title">
    <header><h2 id="ln-picker-title">Open a book in Lineage</h2>
      <input type="search" data-book-query placeholder="Find a Library book" aria-label="Find a Library book"></header>
    <section class="ln-picker-group" aria-labelledby="ln-picker-recent"><h3 id="ln-picker-recent">Recently visited</h3>
      ${recent.length ? `<div class="ln-picker-list ln-picker-recent">${choices(recent)}</div>` : '<p class="ln-muted">No recent Library books.</p>'}</section>
    <section class="ln-picker-group" aria-labelledby="ln-picker-all"><h3 id="ln-picker-all">All books · A–Z</h3>
      <div class="ln-picker-list">${choices(alphabetical)}</div>
      <p class="ln-muted" data-book-empty ${alphabetical.length ? "hidden" : ""}>${alphabetical.length ? "No matching books." : "No Library books available."}</p></section>
  </section>`;
}

const instances = new WeakMap();
export default function ({parentElement, data, setTriggerValue}) {
  const root = parentElement.querySelector("[data-lineage]");
  const previews = parentElement.querySelector("[data-lineage-previews]");
  if (!root || !previews || !data) return;
  const win = root.ownerDocument.defaultView;
  let runtime = instances.get(root);
  // Detach handlers before rebinding, even if the host cleans up the old render later.
  runtime?.cleanup?.();
  const route = JSON.stringify(data.initial);
  if (!runtime || runtime.work !== data.work) {
    runtime?.libraryPane.destroy();
    runtime = {root,work:data.work,state:readState(data,win),route,libraryPane:mountPreviewPanels(previews,win)};
    instances.set(root,runtime);
  } else if (runtime.route !== route) {
    runtime.route = route;
    if (data.initial?.board in views) runtime.state.view = data.initial.board;
    runtime.state.note = data.initial?.note || "";
  }
  const {state:s,libraryPane} = runtime;
  const axiomMapAvailable = data.axiomMapAvailable && !data.historic && typeof createLineageAxiomMap === "function";
  if (!axiomMapAvailable) s.mapResolution = "sheets";
  const detailMap = () => s.view === "map" && s.mapResolution === "axioms" && runtime.axiomMap;
  const connectionsMap = () => s.view === "map" && s.mapResolution === "connections" && runtime.atlas?.view;
  if (!runtime.atlas || runtime.atlas.key !== data.axiomAtlasReadingKey) {
    runtime.atlas = {key:data.axiomAtlasReadingKey,view:runtime.atlas?.view || {},previews:new Map(),readings:new Map()};
  }
  const atlas = runtime.atlas;
  if (atlas?.request && data.axiomAtlas?.request === atlas.request.token) {
    atlas.payload = data.axiomAtlas;
    atlas.request = null;
  }
  if (atlas?.previewRequest && data.axiomAtlasPreview?.request === atlas.previewRequest.token) {
    if (atlas.previews.size >= 64) atlas.previews.delete(atlas.previews.keys().next().value);
    atlas.previews.set(data.axiomAtlasPreview.item,data.axiomAtlasPreview.detail);
    atlas.previewRequest = null;
  }
  if (atlas?.readingRequest && data.axiomAtlasReading?.request === atlas.readingRequest.token) {
    if (atlas.readings.size >= 8) atlas.readings.delete(atlas.readings.keys().next().value);
    atlas.readings.set(data.axiomAtlasReading.id,data.axiomAtlasReading);
    atlas.readingRequest = null;
  }
  if (runtime.axiomMap) {
    refreshLineageAxiomMap(runtime.axiomMap,data.axiomMapReadingKey);
    receiveLineageAxiomMap(runtime.axiomMap,data.axiomMap);
    if (axiomMapAvailable && !axiomMapSheets(data.graph).some(node => node.id === runtime.axiomMap.sheet)) {
      axiomMapSelect(runtime.axiomMap,axiomMapInitialSheet(data.graph,data.details.id));
    }
  }
  const paintMapViewer = () => {
    const viewer = root.querySelector(".ln-map-viewer");
    const open = Boolean(viewer && s.viewerOpen && !s.axiomOpen && !libraryPane.showing());
    if (viewer) viewer.hidden = !open;
    libraryPane.setViewerExpanded(open);
  };
  const axiomCommand = (act,id="") => win.dispatchEvent(new win.CustomEvent("care-lineage-axiom-command",{
    detail:{scope:data.viewerScope,act,id},
  }));
  const requestToken = () => win.crypto?.randomUUID?.() || (Date.now() + "-" + Math.random());
  const send = (action, attributes={}) => setTriggerValue("action",{action,work:data.work,nonce:requestToken(),...attributes});
  let atlasMount, atlasTimer, atlasReadingTimer;
  const loadAtlas = () => {
    if (atlas.payload || atlasTimer) return;
    const request = atlas.request ??= {token:requestToken(),until:Date.now() + 30_000};
    atlasTimer = win.setTimeout(() => {
      atlasTimer = 0;
      if (atlas.request !== request) return;
      atlas.request = null;
      atlas.payload = {error:"The connections took too long to load."};
      if (connectionsMap()) render();
    },Math.max(0,request.until-Date.now()));
    if (!request.sent) {
      request.sent = true;
      send("axiom-atlas",{request:request.token});
    }
  };
  const previewAtlasItem = (id,item,options={}) => {
    if (!options.selected || !item || atlas.previews.has(item)) return;
    if (atlas.previewRequest?.item === item && atlas.previewRequest.until > Date.now()) return;
    const token = requestToken();
    atlas.previewRequest = {token,item,until:Date.now() + 15_000};
    send("axiom-atlas-preview",{id,item,request:token});
  };
  const readAtlasSheet = (id,retry=false) => {
    if (retry) atlas.readings.delete(id);
    if (atlas.readings.has(id)) return;
    const previous = atlas.readingRequest;
    const request = previous?.id === id ? previous : {id,token:requestToken(),until:Date.now() + 15_000};
    if (request === previous && atlasReadingTimer) return;
    if (atlasReadingTimer) win.clearTimeout(atlasReadingTimer);
    atlas.readingRequest = request;
    atlasReadingTimer = win.setTimeout(() => {
      atlasReadingTimer = 0;
      if (atlas.readingRequest !== request) return;
      atlas.readingRequest = null;
      atlas.readings.set(id,{error:"The axioms for this sheet took too long to load."});
      atlasMount?.refresh();
    },Math.max(0,request.until-Date.now()));
    if (request !== previous) send("axiom-atlas-reading",{id,request:request.token});
  };
  const openInspector = (id="",item="") => {
    const detail = runtime.axiomMap ??= createLineageAxiomMap(data.axiomMapReadingKey);
    const sheet = id || detail.sheet || axiomMapInitialSheet(data.graph,data.details.id);
    axiomMapSelect(detail,sheet,item);
    s.mapResolution = "axioms";
  };
  let axiomPaint = 0, axiomRequestTimer = 0;
  const paintAxiomMap = () => {
    if (detailMap()) paintLineageAxiomMap(root,runtime.axiomMap,data);
  };
  const queueAxiomPaint = () => {
    if (!axiomPaint) axiomPaint = win.requestAnimationFrame(() => {
      axiomPaint = 0;
      paintAxiomMap();
    });
  };
  const pumpAxiomMap = () => {
    const detail = detailMap();
    if (!detail || axiomRequestTimer) return;
    const request = nextLineageAxiomMapRequest(detail,win.crypto?.randomUUID?.() || (Date.now() + "-" + Math.random()),Date.now());
    const inProgress = detail.inflight;
    if (!inProgress) return;
    axiomRequestTimer = win.setTimeout(() => {
      axiomRequestTimer = 0;
      expireLineageAxiomMapRequest(detail,inProgress);
      if (detailMap()) render();
    },Math.max(0,axiomMapTimeout - (Date.now() - inProgress.since)));
    if (request) send("axiom-map-sheet",{id:request.id,request:request.request});
  };
  const save = () => {
    try { win.sessionStorage.setItem("care.lineage:" + data.work, JSON.stringify({
      view:s.view,panels:s.panels,binderOpen:s.binderOpen,mapCameras:s.cameras,
      mapLayout:s.mapLayout,hidden:[...s.hidden],objectMode:s.objectMode,
    })); } catch (_) {}
  };
  let canvas, pendingPaint = 0;
  const paintMap = () => {
    if (!canvas?.clientWidth || !canvas.clientHeight) return;
    const world = canvas.firstElementChild;
    const width = Number(world.dataset.width), height = Number(world.dataset.height);
    const camera = s.cameras[canvas.dataset.graph];
    const halfX = canvas.clientWidth / 2, halfY = canvas.clientHeight / 2;
    if (camera.overview) Object.assign(camera,overviewCamera(width,height,halfX * 2,halfY * 2));
    camera.center ??= [Math.min(width / 2,halfX / camera.zoom),Math.min(height / 2,halfY / camera.zoom)];
    const overscanX = halfX * .8 / camera.zoom, overscanY = halfY * .8 / camera.zoom;
    const x = clamp(camera.center[0],-overscanX,width + overscanX);
    const y = clamp(camera.center[1],-overscanY,height + overscanY);
    camera.center = [x,y];
    world.style.transform = `translate(${halfX - x * camera.zoom}px,${halfY - y * camera.zoom}px) scale(${camera.zoom})`;
    const control = root.querySelector("[data-act=zoom-reset]");
    const label = zoomLabel(camera.zoom);
    if (control && control.textContent !== label) control.textContent = label;
  };
  const queueMapPaint = () => {
    if (pendingPaint) return;
    pendingPaint = win.requestAnimationFrame(() => {
      pendingPaint = 0;
      paintMap();
      save();
    });
  };
  const revealMapCard = (card) => {
    if (!card || !canvas) return;
    const camera = s.cameras[canvas.dataset.graph];
    const cardBounds = card.getBoundingClientRect(), bounds = canvas.getBoundingClientRect();
    if (cardBounds.left >= bounds.left && cardBounds.right <= bounds.right &&
        cardBounds.top >= bounds.top && cardBounds.bottom <= bounds.bottom) return;
    camera.center = [card.offsetLeft + card.offsetWidth / 2,card.offsetTop + card.offsetHeight / 2];
    camera.overview = false;
    paintMap();
  };
  const fitBoardToViewport = () => {
    const viewportHeight = win.visualViewport?.height || win.innerHeight;
    if (viewportHeight > 0) {
      const available = Math.max(0, Math.floor(viewportHeight - Math.max(0, root.getBoundingClientRect().top)));
      if (runtime.availableHeight !== available) {
        root.parentElement.style.setProperty("--ln-available", available + "px");
        runtime.availableHeight = available;
      }
    }
    paintMap();
    paintAxiomMap();
  };
  const observer = win.ResizeObserver ? new win.ResizeObserver(fitBoardToViewport) : null;
  const render = () => {
    atlasMount?.dispose();
    atlasMount = null;
    const oldTree = root.querySelector("[data-tree]");
    const detail = detailMap();
    const connections = connectionsMap();
    const oldAxiomScroll = root.querySelector("[data-am-scroll]");
    const sheetSelect = detail && root.querySelector("[data-change=am-sheet]");
    const retainSheetFocus = sheetSelect && sheetSelect === root.getRootNode?.()?.activeElement;
    if (detail && oldAxiomScroll?.dataset.amScroll === detail.sheet) {
      detail.scroll = [oldAxiomScroll.scrollLeft,oldAxiomScroll.scrollTop];
    }
    if (oldTree && runtime.renderedWork === data.work) s.treeOffset = oldTree.scrollTop;
    const selectionChanged = s.view === "map" &&
      (runtime.mapSelection !== data.details.id || runtime.mapSnapshot !== data.historic);
    const keepPanelScroll = runtime.renderedView === s.view && runtime.renderedNote === s.note;
    const contextScroll = keepPanelScroll ? root.querySelector(".ln-context")?.scrollTop : 0;
    const oldInspector = keepPanelScroll ? root.querySelector(".ln-inspector") : null;
    const inspectorScroll = oldInspector?.scrollTop;
    const oldSelection = oldInspector?.dataset.selectedNode;
    runtime.renderedView = s.view;
    runtime.renderedNote = s.note;
    runtime.renderedWork = data.work;
    const note = data.notes.find(note => note.id === s.note);
    const bookNotes = data.notes.filter(note => note.work_id === data.work);
    const open = bookNotes.filter(note => note.kind === "challenge" && !note.verdict).length;
    const status = data.historic ? "Saved reading · " + short(data.historic)
      : s.view === "disputes" ? open + " open challenges · " + bookNotes.filter(row => row.verdict).length + " reviewed"
      : s.view === "timeline" ? data.history.heads.length + " recorded heads"
      : s.view === "object" ? "Local file exchange"
      : data.graph.nodes.filter(node => node.status !== "unresolved").length + " recorded nodes · " + open + " open challenges";
    const picker = !data.work ? lineageBookPicker(data.books,win) : "";
    const atlasData = connections ? {...data,axiomAtlas:atlas.payload} : null;
    const board = picker || (connections ? lineageAtlasMarkup(atlasData,connections) :
      detail ? lineageAxiomMapMarkup(data,detail) : s.view === "map" ? mapBoard(data,s) : s.view === "timeline" ? timelineBoard(data,s) :
      s.view === "object" ? objectBoard(data,s) : note ? note.verdict === "alternative" && !s.showThread && note.work_id === data.work ? faultLine(data,s,note) : inquiry(data,s,note) : ledger(data,s));
    observer?.disconnect();
    root.dataset.view = data.work ? s.view : "picker";
    root.innerHTML = (data.work ? formatBar(data,s,status) : "") + (data.feedback ? `<p class="ln-feedback" role="status">${esc(data.feedback)}</p>` : "") + board;
    canvas = root.querySelector("[data-graph]");
    paintMapViewer();
    fitBoardToViewport();
    observer?.observe(canvas || root);
    if (canvas) {
      const camera = s.cameras[canvas.dataset.graph];
      if (selectionChanged && !camera.overview && runtime.clickedNode !== data.details.id) {
        revealMapCard(canvas.querySelector(".ln-node.is-selected"));
      }
      runtime.mapSelection = data.details.id;
      runtime.mapSnapshot = data.historic;
    }
    const tree = root.querySelector("[data-tree]");
    if (tree && s.treeOffset) tree.scrollTop = s.treeOffset;
    const context = root.querySelector(".ln-context");
    if (context && contextScroll) context.scrollTop = contextScroll;
    const inspector = root.querySelector(".ln-inspector");
    if (inspector && inspectorScroll && inspector.dataset.selectedNode === oldSelection) inspector.scrollTop = inspectorScroll;
    if (detail) {
      const scroll = root.querySelector("[data-am-scroll]");
      const sheet = root.querySelector("[data-am-sheet]");
      if (detail.scroll) {
        [scroll.scrollLeft,scroll.scrollTop] = detail.scroll;
      } else if (scroll.clientWidth < sheet.offsetLeft + sheet.offsetWidth) {
        scroll.scrollLeft = Math.max(0,sheet.offsetLeft - (scroll.clientWidth - sheet.offsetWidth) / 2);
      }
      if (detail.focus) {
        const claim = [...root.querySelectorAll("[data-am-card]")].find(row => row.dataset.id === detail.focus);
        if (claim) {
          detail.focus = "";
          claim.scrollIntoView({block:"nearest",inline:"nearest"});
          claim.focus({preventScroll:true});
        }
      } else if (retainSheetFocus) root.querySelector("[data-change=am-sheet]")?.focus({preventScroll:true});
      queueAxiomPaint();
      pumpAxiomMap();
    }
    if (connections) {
      atlasMount = mountLineageAtlas(root,{
        data:atlasData,state:connections,win,onPreview:previewAtlasItem,
        getPreview:(_,item) => atlas.previews.get(item),
        onSheet:readAtlasSheet,getSheet:id => atlas.readings.get(id),
        onInspect:(id,item) => {openInspector(id,item); render();},
        onRead:(id,item) => send("read",{id,item}),
        onRetry:() => {atlas.payload = null; render();},
      });
      loadAtlas();
    }
    if (data.historic && libraryPane.current()) libraryPane.close();
    if (s.view !== "map" && s.axiomOpen) axiomCommand("close");
    libraryPane.update(data,s);
    paintMapViewer();
  };
  render();
  const zoom = (factor, point) => {
    if (!canvas?.clientWidth || !canvas.clientHeight) return;
    const camera = s.cameras[canvas.dataset.graph];
    const box = canvas.getBoundingClientRect();
    Object.assign(camera,zoomAt(camera,factor ? camera.zoom * factor : 1,
      point ? point.clientX - box.left - box.width / 2 : 0,
      point ? point.clientY - box.top - box.height / 2 : 0));
    queueMapPaint();
  };
  const panBy = (dx,dy) => {
    const camera = s.cameras[canvas.dataset.graph];
    camera.center = [camera.center[0] + dx / camera.zoom,camera.center[1] + dy / camera.zoom];
    camera.overview = false;
    queueMapPaint();
  };
  const fit = () => {
    if (!canvas) return;
    s.cameras[canvas.dataset.graph].overview = true;
    paintMap();
    save();
  };
  let activePan, pinchScale = 0;
  const controller = new AbortController();
  win.addEventListener("resize",fitBoardToViewport,{signal:controller.signal});
  win.visualViewport?.addEventListener("resize",fitBoardToViewport,{signal:controller.signal});
  const bind = (type, handler, options={}) => root.addEventListener(type,handler,{signal:controller.signal,...options});
  const launchLibrary = (item="",id=data.details.id) => {
    const entry = libraryPreviewEntry(data,item,id);
    if (!entry) return;
    libraryPane.open(entry);
    libraryPane.update(data,s);
    paintMapViewer();
    libraryPane.focusPane();
  };
  const previewClick = event => {
    const target = event.target.closest("[data-act]");
    if (!target || target.disabled) return;
    const {act,id} = target.dataset;
    if (act === "lineage-viewer") {
      s.viewerOpen = !root.querySelector(".ln-map-viewer:not([hidden])");
      libraryPane.minimise();
      if (s.axiomOpen) axiomCommand("close");
      render();
      if (s.viewerOpen) root.querySelector('.ln-map-viewer [data-act="lineage-viewer"]')?.focus({preventScroll:true});
      else libraryPane.focusViewer();
    } else if (act === "preview-axiom") {
      if (!data.details.items?.length) return;
      libraryPane.minimise();
      axiomCommand(id ? "open" : "toggle",id);
    } else if (act === "preview-library") {
      axiomCommand("close");
      if (libraryPane.current()?.node !== data.details.id) launchLibrary();
      else if (libraryPane.showing()) libraryPane.minimise();
      else {libraryPane.resume();libraryPane.focusPane();}
    } else if (act === "library-minimize") {libraryPane.minimise();libraryPane.focusLibrary();}
    else if (act === "library-close") {libraryPane.close();libraryPane.focusLibrary();}
    else if (act === "library-expand") libraryPane.expand();
    else if (act === "library-full") libraryPane.full();
    else if (act === "library-shelf") {
      libraryPane.open({route:{view:"library"},title:"CARE Library",node:libraryPane.current()?.node});
    }
    paintMapViewer();
  };
  previews.addEventListener("click",previewClick,{signal:controller.signal});
  previews.addEventListener("keydown",event => {
    if (event.key !== "Escape" || !libraryPane.showing()) return;
    event.preventDefault();
    libraryPane.minimise();
    libraryPane.focusLibrary();
    paintMapViewer();
  },{signal:controller.signal});
  win.addEventListener("care-lineage-axiom-status",event => {
    if (event.detail?.scope !== data.viewerScope) return;
    s.axiomOpen = event.detail.open;
    libraryPane.update(data,s);
    paintMapViewer();
    if (!s.axiomOpen && root.ownerDocument.activeElement?.closest(".lineage-companion")) libraryPane.focusViewer();
  },{signal:controller.signal});
  win.addEventListener("care-lineage-open-library",event => {
    if (event.detail?.scope === data.viewerScope && s.view === "map") {
      launchLibrary(event.detail.id);
    }
  },{signal:controller.signal});
  const stopLineageNotes = mountLineageReader(runtime,{
    data:data.axiomLineage,work:data.work,sourceId:libraryPreviewEntry(data)?.route.chapter || "",
    scope:data.viewerScope,mapLink:false,sourcePin:false,
    dispatch:event=>setTriggerValue("action",{...event,work:data.work}),
  });
  bind("dblclick", event => {
    const row = event.target.closest("[data-lineage-item]");
    if (!row || event.target.closest("button") || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    launchLibrary(row.dataset.lineageItem);
  });
  bind("click", event => {
    const target = event.target.closest("[data-act]");
    if (!target || target.disabled) return;
    if (["preview-axiom","lineage-viewer"].includes(target.dataset.act)) {previewClick(event);return;}
    if (runtime.skipClick && target.dataset.act === "node") { runtime.skipClick = false; return; }
    const {act,id} = target.dataset;
    switch (act) {
      case "view": s.view=id; s.note=""; break;
      case "map-resolution": {
        if (!axiomMapAvailable || !["sheets","axioms","connections"].includes(id)) return;
        if (id === "axioms" && !runtime.axiomMap) openInspector();
        const pinned = detailMap()?.pinned;
        if (id === "connections" && pinned &&
            (atlas.view.mode !== "axioms" || atlas.view.selection?.axioms !== pinned)) {
          atlas.view.initialItem = pinned;
        }
        s.mapResolution = id;
        if (id !== "sheets") {
          libraryPane.minimise();
          if (s.axiomOpen) axiomCommand("close");
        }
        break;
      }
      case "am-sheet":
        if (!detailMap()) return;
        axiomMapSelect(runtime.axiomMap,id);
        render();
        root.querySelector("[data-change=am-sheet]")?.focus({preventScroll:true});
        return;
      case "am-retry": if (detailMap()) runtime.axiomMap.records.delete(runtime.axiomMap.sheet); break;
      case "am-section":
      case "am-more": {
        const detail = detailMap();
        if (!detail) return;
        const levels = axiomMapSections(detail);
        const count = levels.get(id) || 0;
        levels.set(id,act === "am-section" && count ? 0 : count + axiomMapPageSize);
        detail.hover = "";
        break;
      }
      case "am-axiom": {
        const detail = detailMap();
        if (!detail) return;
        detail.pinned = detail.pinned === id ? "" : id;
        detail.hover = detail.pinned || event.detail === 0 ? "" : id;
        queueAxiomPaint();
        return;
      }
      case "am-follow":
      case "am-read": {
        const detail = detailMap(), item = detail && axiomMapCurrent(detail).record?.items?.get(id);
        if (!item) return;
        if (act === "am-read") {send("read",{id:item.unitId,item:id}); return;}
        axiomMapSelect(detail,item.unitId,id);
        render();
        return;
      }
      case "map-layout": s.mapLayout=id; break;
      case "tree-expand": s.treeOpen.set(id,target.getAttribute("aria-expanded") !== "true"); break;
      case "object-mode": s.objectMode=id; break;
      case "object-part": s.objectPart=id; break;
      case "object-node": {
        const node = data.graph.nodes.find(row => row.id === id);
        if (!node) return;
        s.view="map"; s.mapResolution="sheets"; s.viewerOpen=true; s.stateFilter="";
        libraryPane.minimise();
        s.hidden.delete(columnId(node));
        save(); send("node",{id}); return;
      }
      case "object-state": s.view="timeline"; s.historyMode="version"; s.historyId=id; break;
      case "object-receipts": s.view="timeline"; s.historyMode="receive"; break;
      case "binder": s.binderOpen=!s.binderOpen; break;
      case "panels": s.panels=!s.panels; break;
      case "zoom-out": case "zoom-in": zoom(act === "zoom-in" ? 1.2 : 1/1.2); return;
      case "zoom-reset": zoom(0); return;
      case "fit": fit(); return;
      case "layer": s.hidden.has(id) ? s.hidden.delete(id) : s.hidden.add(id); break;
      case "expand": s.wide.has(id) ? s.wide.delete(id) : s.wide.add(id); break;
      case "node-status": s.stateFilter=s.stateFilter===id ? "" : id; break;
      case "node":
        if (event.shiftKey) {s.selection.has(id) ? s.selection.delete(id) : s.selection.add(id); break;}
        if (target.closest("[data-graph],[data-tree],.ln-family") && !event.metaKey && !event.ctrlKey && !event.altKey) {
          // The first click can repaint the map, so match the second click by sheet ID.
          if (event.detail === 2 && runtime.clickedNode === id) {
            launchLibrary("",id);
            return;
          }
          runtime.clickedNode = event.detail === 1 ? id : "";
        }
        if (id === data.details.id && libraryPane.showing()) {
          const entry = libraryPreviewEntry(data);
          if (entry) libraryPane.open(entry,{recenter:true});
        }
        send("node",{id}); return;
      case "group-form": {
        const selected = s.selection.size || data.details.id;
        if (!selected) return;
        const prior = root.querySelector("form[data-form=group]");
        if (prior) {prior.remove(); return;}
        const form = root.ownerDocument.createElement("form");
        form.className = "ln-group-form";
        form.dataset.form = "group";
        form.innerHTML = '<label>Group name <input name="name" maxlength="120" required></label><button class="ln-primary" type="submit">Save group</button>';
        root.querySelector(".ln-toolbar").after(form);
        form.elements.name.focus();
        return;
      }
      case "select-group": s.selection=new Set(data.groups.find(row => row.id===id)?.nodes || []); break;
      case "history-mode": s.historyMode=id; break;
      case "history-select": s.historyId=id; break;
      case "compare": s.compare=!s.compare; break;
      case "snapshot": s.view="map"; save(); send("snapshot",{id}); return;
      case "live": send("live"); return;
      case "note": s.note=id; s.view="disputes"; s.showThread=false; s.reading="both"; break;
      case "thread": s.showThread=true; break;
      case "reading": s.reading=id; break;
      case "back-notes": s.note=""; break;
      case "scope": s.scope=id; break;
      case "filter-note": s.filter=id; break;
      case "citation":
        win.navigator.clipboard?.writeText(id).then(() => { target.textContent="Citation copied"; }).catch(() => { target.textContent="Select citation text to copy"; });
        return;
      case "read-item": send("read",{id:data.details.id,item:id}); return;
      case "import": case "book": case "choose-book": case "read": case "send": case "receive": case "capture": send(act,{id}); return;
      default: return;
    }
    save();
    render();
    const replacement = [...root.querySelectorAll("button[data-act]")].find(button => button.dataset.act === act && button.dataset.id === id);
    replacement?.focus({preventScroll:true});
  });
  bind("change", event => {
    const select = event.target.closest("[data-change=scrub]");
    if (select) send(select.value ? "snapshot" : "live",{id:select.value});
    if (detailMap() && event.target.matches("[data-change=am-sheet]") &&
        axiomMapSheets(data.graph).some(node => node.id === event.target.value)) {
      axiomMapSelect(runtime.axiomMap,event.target.value);
      render();
      root.querySelector("[data-change=am-sheet]")?.focus({preventScroll:true});
    }
  });
  bind("input", event => {
    if (!event.target.matches("[data-book-query]")) return;
    const q = event.target.value.trim().toLocaleLowerCase();
    root.querySelectorAll(".ln-picker [data-act=book]").forEach(button => {
      button.hidden = ![...button.children].some(field => field.textContent.toLocaleLowerCase().includes(q));
    });
    const all = root.querySelector("[data-book-empty]");
    if (all) all.hidden = Boolean(all.parentElement.querySelector("[data-act=book]:not([hidden])"));
  });
  bind("submit", event => {
    const form = event.target;
    if (!form.dataset.form) return;
    event.preventDefault();
    const fields = new FormData(form);
    if (form.dataset.form === "group") send("group",{name:fields.get("name"),nodes:s.selection.size ? [...s.selection] : [data.details.id]});
    if (form.dataset.form === "compare-units") {
      const status = form.querySelector('[role="status"]');
      const find = key => data.details.versions.find(row => row.id === fields.get(key));
      const first = find("first"), second = find("second");
      status.textContent = first.hash === second.hash ? "The recorded fingerprints match." : first.hash + " → " + second.hash;
      return;
    }
    if (form.dataset.form === "thread") {
      const note = data.notes.find(row => row.id === form.dataset.note);
      if (note) send("thread",{note:note.id, note_work:note.work_id,body:fields.get("body"),verdict:fields.get("verdict")});
    }
  });
  bind("keydown", event => {
    if (s.view !== "map" || event.target.closest("input,textarea,select") || event.metaKey || event.ctrlKey) return;
    if (event.key === "Escape" && detailMap()) {
      const detail = runtime.axiomMap;
      detail.hover = detail.pinned = "";
      queueAxiomPaint();
      return;
    }
    if (event.key === "Escape" && root.querySelector(".ln-map-viewer:not([hidden])")) {
      event.preventDefault(); s.viewerOpen=false; render(); libraryPane.focusViewer(); return;
    }
    if (!canvas) return;
    if (event.key.toLowerCase() === "f") {event.preventDefault();fit();return;}
    if (event.target !== canvas) return;
    const step = {ArrowLeft:[-64,0],ArrowRight:[64,0],ArrowUp:[0,-64],ArrowDown:[0,64]}[event.key];
    if (step) {event.preventDefault();panBy(...step);}
  });
  bind("wheel", event => {
    if (!event.target.closest("[data-graph]")) return;
    event.preventDefault();
    if (pinchScale) return;
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
    const dx = event.deltaX * units, dy = event.deltaY * units;
    if (event.ctrlKey || event.metaKey) {
      zoom(Math.exp(clamp(-dy * (event.ctrlKey ? .009 : .003),-.22,.22)),event);
    } else if (event.shiftKey && !dx) panBy(dy,0);
    else if (dx || dy) panBy(dx,dy);
  }, {passive:false});
  bind("gesturestart", event => {
    if (!event.target.closest("[data-graph]")) return;
    event.preventDefault();
    pinchScale = event.scale || 1;
  }, {passive:false});
  bind("gesturechange", event => {
    if (!pinchScale || !canvas || !(event.scale > 0)) return;
    event.preventDefault();
    zoom(event.scale / pinchScale,event);
    pinchScale = event.scale;
  }, {passive:false});
  bind("gestureend", event => {
    if (!pinchScale) return;
    event.preventDefault();
    pinchScale = 0;
  }, {passive:false});
  bind("focusin", event => {
    const card = event.target.closest("[data-graph] .ln-node");
    if (event.target.matches(":focus-visible") && card) revealMapCard(card);
    const claim = event.target.closest("[data-am-card]");
    const detail = detailMap();
    if (detail && !detail.pinned && claim && event.target.matches(":focus-visible")) {
      detail.hover = claim.dataset.id;
      queueAxiomPaint();
    }
  });
  bind("pointerover", event => {
    const claim = event.target.closest("[data-am-card]"), detail = detailMap();
    if (detail && !detail.pinned && claim && detail.hover !== claim.dataset.id) {
      detail.hover = claim.dataset.id;
      queueAxiomPaint();
    }
  });
  bind("pointerout", event => {
    const detail = detailMap();
    if (detail && !detail.pinned && detail.hover && !event.relatedTarget?.closest?.(".ln-axiom-map")) {
      detail.hover = "";
      queueAxiomPaint();
    }
  });
  bind("scroll", event => {
    if (detailMap() && event.target.matches?.("[data-am-scroll],[data-am-lane]")) queueAxiomPaint();
  }, {capture:true});
  bind("pointerdown", event => {
    if (!event.target.closest("[data-graph]") || activePan || event.button !== 0) return;
    activePan = {canvas,id:event.pointerId,x:event.clientX,y:event.clientY,moved:false};
    if (event.shiftKey) {
      event.preventDefault();
      const rect = root.ownerDocument.createElement("div");
      rect.className = "ln-lasso";
      root.append(rect);
      activePan.rect = rect;
    }
    if (!event.target.closest("button") || event.shiftKey) canvas.setPointerCapture(event.pointerId);
  });
  bind("pointermove", event => {
    if (!activePan || activePan.id !== event.pointerId) return;
    const {canvas,x,y,rect} = activePan;
    if (rect) {
      const bound = root.getBoundingClientRect();
      Object.assign(rect.style,{left:Math.min(x,event.clientX)-bound.left+"px",top:Math.min(y,event.clientY)-bound.top+"px",
        width:Math.abs(event.clientX-x)+"px",height:Math.abs(event.clientY-y)+"px"});
    } else {
      const dx = x - event.clientX, dy = y - event.clientY;
      if (!activePan.moved && Math.hypot(dx,dy) < 3) return;
      if (!activePan.moved) {
        activePan.moved = true;
        canvas.setPointerCapture(event.pointerId);
        canvas.dataset.panning = "";
      }
      panBy(dx,dy);
      activePan.x = event.clientX;
      activePan.y = event.clientY;
    }
  });
  const finish = event => {
    if (!activePan || activePan.id !== event.pointerId) return;
    const {canvas,rect,moved} = activePan;
    activePan = null;
    delete canvas.dataset.panning;
    if (moved || rect) {
      runtime.skipClick = true;
      win.setTimeout(() => {runtime.skipClick=false;},0);
    }
    if (rect) {
      const area = rect.getBoundingClientRect();
      if (area.width > 3 && area.height > 3 && event.type !== "pointercancel") {
        s.selection = new Set([...canvas.querySelectorAll(".ln-node")].filter(card => {
          const b=card.getBoundingClientRect();
          return b.right>=area.left && b.left<=area.right && b.bottom>=area.top && b.top<=area.bottom;
        }).map(card => card.dataset.id));
        rect.remove();
        render();
      } else {
        rect.remove();
      }
    }
  };
  bind("pointerup",finish);
  bind("pointercancel",finish);
  bind("lostpointercapture",finish);
  runtime.cleanup = () => {
    controller.abort();
    observer?.disconnect();
    atlasMount?.dispose();
    if (atlasTimer) win.clearTimeout(atlasTimer);
    if (atlasReadingTimer) win.clearTimeout(atlasReadingTimer);
    win.cancelAnimationFrame(pendingPaint);
    if (axiomPaint) win.cancelAnimationFrame(axiomPaint);
    if (axiomRequestTimer) win.clearTimeout(axiomRequestTimer);
    activePan?.rect?.remove();
    stopLineageNotes();
  };
  return runtime.cleanup;
}
