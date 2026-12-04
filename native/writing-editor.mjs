const writingMerge = (() => {
class DraftMergeConflict extends Error {
  constructor() {
    super("Both versions changed the same part of the draft.");
  }
}

const same = (left, right) => left.length === right.length && left.every((token, index) => token === right[index]);

// Myers' shortest edit path. Cap the amount of work on a wholesale replacement.
function editPath(before, after) {
  const trace = [];
  let previous = new Map([[1, 0]]);
  const limit = Math.min(before.length + after.length, 512);
  for (let distance = 0; distance <= limit; distance++) {
    const current = new Map();
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const down = previous.get(diagonal + 1) ?? -1;
      const right = previous.get(diagonal - 1) ?? -1;
      let x = diagonal === -distance || (diagonal !== distance && right < down) ? down : right + 1;
      let y = x - diagonal;
      while (x < before.length && y < after.length && before[x] === after[y]) {
        x++;
        y++;
      }
      if (x >= before.length && y >= after.length) return backtrack(trace, before, after, distance);
      current.set(diagonal, x);
    }
    trace.push(current);
    previous = current;
  }
  return null;
}

function backtrack(trace, before, after, distance) {
  let x = before.length;
  let y = after.length;
  const path = [];
  for (let index = distance; index > 0; index--) {
    const previous = trace[index - 1];
    const diagonal = x - y;
    const down = previous.get(diagonal + 1) ?? -1;
    const right = previous.get(diagonal - 1) ?? -1;
    const from = diagonal === -index || (diagonal !== index && right < down) ? diagonal + 1 : diagonal - 1;
    const priorX = previous.get(from);
    const priorY = priorX - from;
    while (x > priorX && y > priorY) {
      path.push({type: "keep"});
      x--;
      y--;
    }
    if (x === priorX) path.push({type: "insert", token: after[--y]});
    else {
      path.push({type: "delete"});
      x--;
    }
  }
  while (x-- > 0) path.push({type: "keep"});
  return path.reverse();
}

function tokenEdits(before, after) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  if (endBefore === start && endAfter === start) return [];
  const replacement = after.slice(start, endAfter);
  if (endBefore === start || endAfter === start) return [{start, end: endBefore, tokens: replacement}];
  const path = editPath(before.slice(start, endBefore), replacement);
  if (!path) return [{start, end: endBefore, tokens: replacement}];
  const edits = [];
  let offset = start;
  let edit = null;
  for (const step of path) {
    if (step.type === "keep") {
      edit = null;
      offset++;
      continue;
    }
    if (!edit) {
      edit = {start: offset, end: offset, tokens: []};
      edits.push(edit);
    }
    if (step.type === "insert") edit.tokens.push(step.token);
    else edit.end = ++offset;
  }
  return edits;
}

function overlap(left, right) {
  if (left.start === left.end) return right.start < left.start && left.start < right.end;
  if (right.start === right.end) return left.start < right.start && right.start < left.end;
  return left.start < right.end && right.start < left.end;
}

function mergeTokens(base, latest, local) {
  if (same(base, local) || same(latest, local)) return latest;
  if (same(base, latest)) return local;
  const sharedEdits = tokenEdits(base, latest);
  const localEdits = tokenEdits(base, local);
  const edits = [...sharedEdits];
  for (const edit of localEdits) {
    if (sharedEdits.some(other => other.start === edit.start && other.end === edit.end && same(other.tokens, edit.tokens))) continue;
    if (sharedEdits.some(other => overlap(edit, other))) throw new DraftMergeConflict();
    edits.push(edit);
  }
  // Existing shared text precedes a simultaneous insertion at the same position.
  edits.sort((left, right) => left.start - right.start || left.end - right.end);
  const combined = [];
  let cursor = 0;
  for (const edit of edits) {
    for (let index = cursor; index < edit.start; index++) combined.push(base[index]);
    for (const token of edit.tokens) combined.push(token);
    cursor = edit.end;
  }
  for (let index = cursor; index < base.length; index++) combined.push(base[index]);
  return combined;
}

const markupToken = /<\/?[a-z][\w:-]*(?:\s+[\w:-]+(?:="[^"]*")?)*\s*\/?>|&(?:#[0-9]+|#x[\da-f]+|[a-z][a-z0-9]+);|[\s\S]/giu;

function parseBlocks(document, html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const blocks = new Map();
  for (const node of template.content.childNodes) {
    if (node.nodeType === 3 && !node.data.trim()) continue;
    const id = node.dataset?.blockId;
    if (!id || blocks.has(id)) throw new DraftMergeConflict();
    blocks.set(id, node.outerHTML);
  }
  return blocks;
}

function mergeMarkup(document, id, base, latest, local) {
  const tokens = value => value.match(markupToken) || [];
  const merged = mergeTokens(tokens(base), tokens(latest), tokens(local)).join("");
  // A merge of two formatting edits must still be well-formed and retain its anchor.
  if (parseBlocks(document, merged).get(id) !== merged) throw new DraftMergeConflict();
  return merged;
}

function mergeBlocks(document, baseHTML, latestHTML, localHTML) {
  if (baseHTML === localHTML || latestHTML === localHTML) return latestHTML;
  if (baseHTML === latestHTML) return localHTML;
  const base = parseBlocks(document, baseHTML);
  const latest = parseBlocks(document, latestHTML);
  const local = parseBlocks(document, localHTML);
  for (const [id, previous] of base) {
    if ((!latest.has(id) && local.has(id) && local.get(id) !== previous) ||
        (!local.has(id) && latest.has(id) && latest.get(id) !== previous)) throw new DraftMergeConflict();
  }
  const order = mergeTokens([...base.keys()], [...latest.keys()], [...local.keys()]);
  if (new Set(order).size !== order.length) throw new DraftMergeConflict();
  return order.map(id => {
    const previous = base.get(id);
    const shared = latest.get(id);
    const yours = local.get(id);
    if (shared === yours || yours === previous || yours === undefined) return shared;
    if (shared === previous || shared === undefined) return yours;
    if (previous === undefined) throw new DraftMergeConflict();
    return mergeMarkup(document, id, previous, shared, yours);
  }).join("");
}

function mergeDraft(document, base, latest, local) {
  return {
    title: mergeTokens(Array.from(base.title), Array.from(latest.title), Array.from(local.title)).join(""),
    html: mergeBlocks(document, base.html, latest.html, local.html),
  };
}

function rebaseTextOffset(before, after, offset) {
  let shift = 0;
  for (const edit of tokenEdits(before.split(""), after.split(""))) {
    if (offset < edit.start) break;
    if (offset < edit.end) return edit.start + shift + Math.min(offset - edit.start, edit.tokens.length);
    shift += edit.tokens.length - (edit.end - edit.start);
  }
  return offset + shift;
}

return {DraftMergeConflict, mergeDraft, rebaseTextOffset};
})();
function createManuscriptPaneFrame(doc, manuscript, onLoad) {
  const frame = doc.createElement("iframe");
  frame.title = manuscript.title || "Manuscript";
  frame.setAttribute("sandbox", "allow-same-origin allow-popups allow-popups-to-escape-sandbox");
  frame.addEventListener("load", () => {
    const content = frame.contentDocument;
    if (!content) return;
    onLoad?.(content);
    if (manuscript.start) {
      const section = Array.from(content.querySelectorAll("[data-manuscript-section]"))
        .find(node => node.dataset.manuscriptSection === manuscript.start);
      if (section && content.scrollingElement) content.scrollingElement.scrollTop = section.offsetTop;
    }
  }, {once: true});
  frame.srcdoc = manuscript.html;
  return frame;
}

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

// Measure the sheets separately and lay the single native editor over them.
// Breaks change the spacing in that editor, while its text and blocks stay put.
const a4Break = "[data-a4-break]";
const a4PageStart = "[data-a4-page-start]";
const a4Gap = "--writing-a4-gap";
const a4Mount = Symbol.for("care.writing.a4.mount");

function installWritingA4(runtime) {
  const well = runtime.paper.closest(".page-well");
  const source = runtime.paper.closest(".page");
  const frame = source.closest(".manuscript-frame") || well;
  const parent = source.parentElement;
  const existing = parent.parentElement === frame && parent.classList.contains("writing-a4-stage");
  const stage = existing ? parent : element("div", undefined, "writing-a4-stage");
  if (!existing) {
    let anchor = source;
    while (anchor.parentElement !== frame) anchor = anchor.parentElement;
    frame.insertBefore(stage, anchor);
    stage.append(source);
  } else {
    // A component remount can keep the previously wrapped editor DOM.
    stage[a4Mount]?.abort();
    stripWritingA4Layout(runtime.paper);
    stage.classList.remove("writing-a4-live");
  }
  const pages = stage.querySelector(":scope > .writing-a4-pages") ||
    element("div", undefined, "writing-a4-pages");
  pages.hidden = true;
  pages.setAttribute("role", "region");
  pages.setAttribute("aria-label", "A4 pages");
  if (pages.parentElement !== stage) stage.append(pages);
  runtime.footnotes.dataset.a4Original = "";
  const state = runtime.a4 = {
    well, stage, pages, active: false, width: 0, frame: 0, caretFrame: 0, timer: 0,
    signature: null, document: "", followCaret: false,
  };
  const mount = new AbortController();
  const {signal} = mount;
  stage[a4Mount] = mount;
  runtime.controller.signal.addEventListener("abort", () => mount.abort(), {once: true, signal});
  if (typeof MutationObserver === "function") {
    // The sheets are measured copies. If a repaint detaches the editable
    // layer, put its original nodes (including unsaved edits) back above them.
    const paper = runtime.paper;
    const observer = new MutationObserver(() => {
      if (signal.aborted || !state.active || !stage.isConnected || stage.hidden || pages.parentElement !== stage) return;
      let restored = false;
      if (!source.parentNode && !stage.querySelector(":scope > .page")) {
        stage.insertBefore(source, pages);
        restored = true;
      }
      if (source.parentElement === stage && !paper.parentNode && !source.querySelector(":scope > [data-paper]")) {
        source.prepend(paper);
        restored = true;
      }
      if (restored) {
        state.signature = null;
        refreshWritingA4(runtime);
      }
    });
    // Only structural changes matter here. Typing inside the paper does not
    // wake this observer, and deliberately clearing a draft stays cleared.
    observer.observe(stage, {childList: true});
    observer.observe(source, {childList: true});
    signal.addEventListener("abort", () => observer.disconnect(), {once: true});
  }
  for (const event of ["wheel", "pointerdown"]) {
    well.addEventListener(event, () => { state.followCaret = false; }, {passive: true, signal});
  }
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (state.width === width) return;
      state.width = width;
      stage.style.setProperty("--writing-well-width", `${width}px`);
      refreshWritingA4(runtime);
    });
    observer.observe(well);
    signal.addEventListener("abort", () => observer.disconnect(), {once: true});
  }
  document.fonts?.ready.then(() => {
    if (signal.aborted) return;
    state.signature = null;
    refreshWritingA4(runtime);
  });
  signal.addEventListener("abort", () => {
    if (stage[a4Mount] === mount) delete stage[a4Mount];
    cancelWritingPagePaint(state);
    cancelAnimationFrame(state.caretFrame);
  }, {once: true});
}

function clearWritingA4Start(block) {
  block.removeAttribute("data-a4-page-start");
  block.style.removeProperty(a4Gap);
  if (!block.style.length) block.removeAttribute("style");
}

function stripWritingA4Layout(root) {
  for (const gap of root.querySelectorAll(a4Break)) gap.remove();
  for (const block of root.querySelectorAll(a4PageStart)) clearWritingA4Start(block);
}

function cancelWritingPagePaint(state) {
  if (state.frame) cancelAnimationFrame(state.frame);
  clearTimeout(state.timer);
  state.frame = state.timer = 0;
  state.firstInputAt = state.paintAfter = null;
}

function queueWritingPagePaint(state, paint, delay, typing) {
  // A long manuscript can take several frames to measure. Prefer a pause
  // between words, with a deadline so page turns still advance in a long run.
  if (typing && state.layoutMs > 32) {
    const now = performance.now();
    state.firstInputAt ??= now;
    state.paintAfter = Math.min(now + 400, state.firstInputAt + 2000);
  }
  if (state.timer || state.frame) return;
  function nextFrame() {
    state.timer = 0;
    state.frame = requestAnimationFrame(() => {
      state.frame = 0;
      const wait = (state.paintAfter ?? 0) - performance.now();
      if (wait > 0) {
        state.timer = setTimeout(nextFrame, wait);
        return;
      }
      state.firstInputAt = state.paintAfter = null;
      paint();
    });
  }
  if (delay) state.timer = setTimeout(nextFrame, delay);
  else nextFrame();
}

function refreshWritingA4(runtime, immediate = false, followCaret = false, typing = false) {
  const state = runtime.a4;
  if (!state || runtime.composing) return;
  const documentChanged = state.document !== runtime.docId;
  if (documentChanged) {
    if (state.caretFrame) cancelAnimationFrame(state.caretFrame);
    state.caretFrame = 0;
    state.document = runtime.docId;
    state.layoutMs = 0;
    state.signature = null;
    state.followCaret = false;
    state.pages.replaceChildren();
    state.well.scrollTop = 0;
  }
  if (!typing || immediate || documentChanged || runtime.continuous) cancelWritingPagePaint(state);
  const wasActive = state.active;
  state.active = Boolean(!runtime.continuous && runtime.docId);
  state.pages.hidden = !state.active;
  state.stage.classList.toggle("writing-a4-live", state.active);
  // Reveal a new line on the next frame, even while page layout is deferred
  // during a burst of typing or the draft is in continuous view.
  if (followCaret) state.followCaret = followCaret;
  if (followCaret === "insert" && !state.caretFrame) {
    state.caretFrame = requestAnimationFrame(() => {
      state.caretFrame = 0;
      if (!runtime.composing && !runtime.composingFootnote) followWritingA4Caret(runtime, !state.active);
    });
  }
  if (!state.active) {
    if (wasActive) {
      const restore = writingA4Selection(runtime);
      stripWritingA4Layout(runtime.paper);
      restore?.();
    }
    state.signature = null;
    if (state.followCaret !== "insert") state.followCaret = false;
    return;
  }
  if (immediate) paintWritingA4(runtime);
  else queueWritingPagePaint(state, () => paintWritingA4(runtime), typing ? 180 : 0, typing);
}

function writingA4Boundary(block, node, offset) {
  const range = document.createRange();
  range.setStart(block, 0);
  range.setEnd(node, offset);
  return writingProseRange(range).length;
}

// Prefer breaks after a word (or a hard line break), with a grapheme fallback
// for very long unbroken tokens. A marker is kept with the preceding word.
function writingA4Breaks(block) {
  const initial = {node: block, offset: 0, text: 0};
  const prose = writingProseText(block);
  const final = {node: block, offset: block.childNodes.length, text: prose.length};
  if (block.matches("hr, table")) return [initial, final];
  const result = [initial];
  let text = 0;
  let lastLeaf = null;
  let run = null;
  function add(node, offset, merge = false) {
    const point = {node, offset, text, run};
    if (merge && result.length > 1) result[result.length - 1] = point;
    else result.push(point);
  }
  function addText(node, offset) {
    run ||= {start: result.length - 1, end: null};
    add(node, offset);
  }
  function endRun() {
    if (run) run.end = result.length - 1;
    run = null;
  }
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.length) return;
      // Formatting and citation nodes can divide one word into text nodes.
      // They must not introduce a page-break opportunity inside that word.
      if (run && text && /\S/u.test(prose[text - 1]) &&
          prose[text - 1] !== "\u00ad" && /\S/u.test(node.data[0]) &&
          result.length > 1 && result[result.length - 1].text === text) result.pop();
      const start = text;
      for (const match of node.data.matchAll(/\s+|\u00ad/g)) {
        const offset = match.index + match[0].length;
        if (offset === node.length) break;
        text = start + offset;
        addText(node, offset);
        if (/[\r\n]/.test(match[0])) endRun();
      }
      text = start + node.length;
      addText(node, node.length);
      if (/[\r\n][^\S\r\n]*$/.test(node.data)) endRun();
      lastLeaf = node;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches(a4Break)) return;
    if (node.matches("[data-writing-footnote], br, hr")) {
      const parent = node.parentNode;
      const index = Array.prototype.indexOf.call(parent.childNodes, node);
      const marker = node.matches("[data-writing-footnote]");
      if (!marker) endRun();
      add(parent, index + 1, marker && lastLeaf && !lastLeaf.matches?.("br, hr"));
      lastLeaf = node;
      return;
    }
    const paragraph = node !== block && node.matches("p, div, h1, h2, h3, h4, h5, h6, blockquote, pre, li");
    if (paragraph) endRun();
    const previous = lastLeaf;
    for (const child of node.childNodes) visit(child);
    if (paragraph) {
      const parent = node.parentNode;
      const index = Array.prototype.indexOf.call(parent.childNodes, node);
      add(parent, index + 1, previous !== lastLeaf);
      endRun();
    }
  }
  visit(block);
  if (result.length > 1 && lastLeaf) result[result.length - 1] = final;
  else result.push(final);
  endRun();
  return result;
}

function writingA4Part(block, start, end) {
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const copy = block.cloneNode(false);
  copy.classList.remove("jump-highlight", "writing-a4-citation");
  let content = range.cloneContents();
  // A range wholly inside a nested paragraph or formatted span omits its
  // ancestors. Retain those wrappers so line measurements use their styles.
  for (let ancestor = range.commonAncestorContainer; ancestor !== block; ancestor = ancestor.parentNode) {
    if (ancestor.nodeType !== Node.ELEMENT_NODE) continue;
    const wrapper = ancestor.cloneNode(false);
    wrapper.append(content);
    content = wrapper;
  }
  copy.append(content);
  if (copy.matches(a4PageStart)) clearWritingA4Start(copy);
  stripWritingA4Layout(copy);
  if (block.matches("ol, ul") && start.node !== block) {
    let item = start.node.nodeType === Node.ELEMENT_NODE ? start.node : start.node.parentElement;
    while (item && item.parentElement !== block) item = item.parentElement;
    if (item?.matches("li")) {
      const position = [...block.children].indexOf(item);
      if (block.matches("ol")) copy.start = (block.hasAttribute("start") ? block.start : 1) + position;
      copy.firstElementChild?.classList.add("writing-a4-continued-item");
    }
  } else if (block.matches("ol") && start.offset) {
    const position = [...block.childNodes].slice(0, start.offset).filter(node => node.localName === "li").length;
    copy.start = (block.hasAttribute("start") ? block.start : 1) + position;
  }
  return {node: copy, block, start};
}

function writingA4Characters(block, start, end) {
  // Normal text uses word boundaries. Build grapheme boundaries lazily only
  // when the next word is too wide/tall even on an otherwise blank page.
  let node = start.node.nodeType === Node.TEXT_NODE && start.offset < start.node.length ? start.node
    : end.node.nodeType === Node.TEXT_NODE ? end.node : null;
  if (!node) {
    const piece = document.createRange();
    piece.setStart(start.node, start.offset);
    piece.setEnd(end.node, end.offset);
    const walker = writingProseWalker(block);
    while ((node = walker.nextNode())) {
      if (node.length && node !== start.node && piece.intersectsNode(node)) break;
    }
  }
  if (node?.nodeType !== Node.TEXT_NODE) return [];
  const begin = node === start.node ? start.offset : 0;
  const finish = node === end.node ? end.offset : node.length;
  const text = node.data.slice(begin, finish);
  const segments = typeof Intl.Segmenter === "function"
    ? Array.from(new Intl.Segmenter(undefined, {granularity: "grapheme"}).segment(text), entry => entry.segment)
    : Array.from(text);
  let offset = begin;
  const base = writingA4Boundary(block, node, begin);
  return segments.slice(0, -1).map(segment => {
    offset += segment.length;
    return {node, offset, text: base + offset - begin};
  });
}

function writingA4Sheet(mode) {
  const article = element("article", undefined, "writing-a4-sheet");
  const paper = element("div", undefined, "paper writing-a4-paper");
  const notes = element("section", undefined, "draft-footnotes writing-a4-notes");
  notes.dataset.mode = mode;
  notes.setAttribute("aria-label", "Reference footnotes on this page");
  const list = element("ol");
  notes.append(list);
  notes.hidden = true;
  article.append(paper, notes);
  return {article, paper, notes, list};
}

function writingA4FootnoteRows(paper, rows) {
  return [...paper.querySelectorAll("[data-writing-footnote]")].flatMap(marker => {
    const id = marker.dataset.writingFootnote;
    const saved = rows.get(id);
    if (!saved) return [];
    const row = saved.cloneNode(true);
    row.value = Number(marker.dataset.footnoteNumber);
    return [row];
  });
}

function writingA4Search(first, last, fits) {
  let best = first - 1;
  while (first <= last) {
    const middle = (first + last) >>> 1;
    if (fits(middle)) {
      best = middle;
      first = middle + 1;
    } else last = middle - 1;
  }
  return best;
}

function writingA4LastFit(first, last, fits) {
  // Bound the search near one sheet. An imported paragraph can contain
  // hundreds of pages, so avoid reflowing its entire remainder each time.
  let size = 96;
  let upper = Math.min(last, first + size - 1);
  let lower = first;
  while (fits(upper)) {
    if (upper === last) return last;
    lower = upper + 1;
    size *= 2;
    upper = Math.min(last, first + size - 1);
  }
  return writingA4Search(lower, upper - 1, fits);
}

function writingA4HasTwoLines(content, start = 0, end = writingProseText(content).length) {
  const first = writingA4BoundaryLine(content, start, true);
  const last = writingA4BoundaryLine(content, end, false);
  return Boolean(first && last && (last.top >= first.bottom || last.bottom <= first.top));
}

function writingA4BalancedBreak(boundaries, start, first, lastFit, hasPageContent, hasTwoLines) {
  const cut = boundaries[lastFit];
  const run = cut.run;
  if (!run || lastFit >= run.end) return lastFit;
  const beginning = Math.max(first - 1, run.start);
  const from = beginning >= first ? boundaries[beginning] : start;
  const end = boundaries[run.end];
  const canDefer = beginning >= first || hasPageContent;
  const long = (count, from, to) => count > 96 || to.text - from.text > 4096;
  const enough = index => hasTwoLines(from, boundaries[index]);
  if (!long(lastFit - beginning, from, cut) && !enough(lastFit)) return canDefer ? beginning : lastFit;
  if (long(run.end - lastFit, cut, end) || hasTwoLines(cut, end)) return lastFit;

  // A line left at the top of the next sheet should travel with one more
  // line. Only take that line if the earlier sheet still has two of its own.
  const lower = beginning + 1;
  const earlier = writingA4Search(lower, lastFit - 1, index => hasTwoLines(boundaries[index], end));
  if (earlier >= lower && enough(earlier)) return earlier;
  return canDefer ? beginning : lastFit;
}

function writingA4BoundaryLine(content, offset, after) {
  const doc = content.ownerDocument;
  const walker = writingProseWalker(content);
  let position = 0;
  let glyph = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const begin = Math.max(0, offset - position);
    const end = Math.min(node.length, offset - position);
    const text = after ? node.data.slice(begin) : node.data.slice(0, Math.max(0, end));
    const match = (after ? /\S/u : /\S(?=\s*$)/u).exec(text);
    if (match) {
      const index = (after ? begin : 0) + match.index;
      const segment = typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter(undefined, {granularity: "grapheme"}).segment(node.data).containing(index)
        : {index, segment: match[0]};
      glyph = {node, start: segment.index, end: segment.index + segment.segment.length};
      if (after) break;
    }
    position += node.length;
    if (!after && position >= offset) break;
  }
  if (!glyph) return null;
  const range = doc.createRange();
  range.setStart(glyph.node, glyph.start);
  range.setEnd(glyph.node, glyph.end);
  return [...range.getClientRects()].find(rect => rect.width > 0 && rect.height > 0) || null;
}

function writingA4SameLine(left, right) {
  return Boolean(left && right && Math.min(left.bottom, right.bottom) > Math.max(left.top, right.top) + .5);
}

function writingA4CompleteLineBreak(boundaries, start, first, lastFit, hasPageContent, lineAt) {
  if (lastFit < first) return lastFit;
  const cut = boundaries[lastFit];
  const run = cut.run;
  if (!run || lastFit >= run.end) return lastFit;
  const beginning = Math.max(first - 1, run.start);
  const canDefer = beginning >= first || hasPageContent;
  const next = lineAt(cut, true);
  let complete = lastFit;
  if (writingA4SameLine(lineAt(cut, false), next)) {
    const lower = beginning + 1;
    const prior = writingA4Search(lower, lastFit - 1, index => {
      const before = lineAt(boundaries[index], false);
      return Boolean(before && before.bottom <= next.top + .5);
    });
    if (prior < lower) return canDefer ? beginning : lastFit;
    complete = prior;
  }
  const from = beginning >= first ? boundaries[beginning] : start;
  if (canDefer && writingA4SameLine(lineAt(from, true), lineAt(boundaries[complete], false))) return beginning;
  return complete;
}

function writingA4ExistingGap({node, offset}) {
  const before = node.nodeType === Node.TEXT_NODE ? offset === 0 && node.previousSibling : node.childNodes[offset - 1];
  const after = node.nodeType === Node.TEXT_NODE ? offset === node.length && node.nextSibling : node.childNodes[offset];
  return [before, after].find(candidate => candidate?.matches?.(a4Break));
}

function writingA4InsertGap(range) {
  const gap = element("span");
  gap.dataset.a4Break = "";
  gap.contentEditable = "false";
  gap.setAttribute("aria-hidden", "true");
  const {startContainer: node, startOffset: offset} = range;
  // Avoid splitting text nodes when the break is already at their edge.
  if (node.nodeType === Node.TEXT_NODE && offset === 0) node.before(gap);
  else if (node.nodeType === Node.TEXT_NODE && offset === node.length) node.after(gap);
  else range.insertNode(gap);
  return gap;
}

function writingA4Selection(runtime) {
  if (typeof writingSelectionRange !== "function" || typeof writingHistoryBookmark !== "function") return null;
  let paper = runtime.paper;
  const active = paper.getRootNode?.().activeElement;
  if (active && active !== paper && paper.contains(active) &&
      active.matches?.('[contenteditable="true"], [contenteditable="plaintext-only"]')) paper = active;
  if (!paper.matches?.(":focus")) return null;
  const editing = paper === runtime.paper ? runtime : Object.assign(Object.create(runtime), {paper});
  const range = writingSelectionRange(paper);
  const bookmark = range && writingHistoryBookmark(editing, range);
  if (!bookmark) return null;
  return () => {
    if (!paper.matches(":focus")) return;
    // Splitting a text node can leave the same prose offset on the wrong side
    // of a noneditable page spacer. Restore even when the offset is unchanged:
    // native caret affinity and a reversed selection also belong to the user.
    restoreWritingHistoryBookmark(editing, bookmark);
    const restored = writingSelectionRange(paper);
    if (restored) {
      editing.range = restored.cloneRange();
      editing.rangeReversed = bookmark.reversed;
    }
  };
}

function alignWritingA4(runtime, turns) {
  const {paper} = runtime;
  const restore = writingA4Selection(runtime);
  try {
    const scale = runtime.a4.scale || 1;
    const margins = new Set();
    const breaks = new Set();
    const placements = turns.map(({part, paper: nextPage}) => {
      const {block, start} = part;
      if (start.node === block && start.offset === 0) {
        margins.add(block);
        return {margin: block, nextPage, block, start};
      }
      const existing = writingA4ExistingGap(start);
      if (existing) breaks.add(existing);
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.collapse(true);
      return {gap: existing, range, nextPage, block, start};
    });
    for (const gap of paper.querySelectorAll(a4Break)) if (!breaks.has(gap)) gap.remove();
    for (const block of paper.querySelectorAll(a4PageStart)) if (!margins.has(block)) clearWritingA4Start(block);
    // Work backwards so splitting a text node leaves earlier caret offsets valid.
    for (const placement of [...placements].reverse()) {
      if (!placement.margin && !placement.gap) placement.gap = writingA4InsertGap(placement.range);
    }
    // Each turn's displacement includes the previous turns, so size in order.
    const tops = placements.map(({nextPage}) => nextPage.getBoundingClientRect().top);
    for (const [index, {margin, gap, nextPage, block, start}] of placements.entries()) {
      if (margin) {
        const current = parseFloat(getComputedStyle(margin).marginBlockStart) || 0;
        const offset = (tops[index] - margin.getBoundingClientRect().top) / scale;
        margin.dataset.a4PageStart = "";
        margin.style.setProperty(a4Gap, `${Math.max(0, current + offset)}px`);
      } else {
        const bounds = gap.getBoundingClientRect();
        const offset = (bounds.height + tops[index] - bounds.bottom) / scale;
        gap.style.setProperty(a4Gap, `${Math.max(0, offset)}px`);
      }
      // A continued nested paragraph can have different margins in its clone.
      // Match the actual text line after placing the page's box.
      const actual = writingA4BoundaryLine(block, start.text, true);
      const target = writingA4BoundaryLine(nextPage, 0, true);
      if (actual && target) {
        const node = margin || gap;
        const current = margin ? parseFloat(getComputedStyle(margin).marginBlockStart) || 0
          : gap.getBoundingClientRect().height / scale;
        node.style.setProperty(a4Gap, `${Math.max(0, current + (target.top - actual.top) / scale)}px`);
      }
    }
    runtime.a4.layoutNodes = placements.map(({gap, margin}) => gap || margin);
  } finally {
    restore?.();
  }
}

function writingA4CaretRect(range, afterInsertion) {
  const usable = rect => Number.isFinite(rect.top) && Number.isFinite(rect.bottom) && rect.bottom > rect.top;
  const native = [...range.getClientRects()].find(usable);
  if (native || !afterInsertion) return native;

  // A newly wrapped line can briefly have no collapsed range rectangle.
  // Measure its adjacent character or line break, never its enclosing block.
  const {startContainer, startOffset} = range;
  const inText = startContainer.nodeType === Node.TEXT_NODE;
  const after = !inText && startContainer.childNodes[startOffset];
  let node = inText ? startContainer : after || startContainer.childNodes[startOffset - 1];
  const forward = inText ? startOffset === 0 : Boolean(after);
  while (node?.matches?.(a4Break) || (node?.nodeType === Node.TEXT_NODE && !node.length)) {
    node = forward ? node.nextSibling : node.previousSibling;
  }
  // A caret at an element boundary can point into nested authored formatting.
  // Find its adjacent glyph without measuring an entire multi-line paragraph.
  while (node?.nodeType === Node.ELEMENT_NODE && node.localName !== "br") {
    const children = [...node.childNodes].filter(child => !child.matches?.(a4Break));
    node = forward ? children[0] : children[children.length - 1];
  }
  if (node?.localName === "br") {
    const line = node.getBoundingClientRect();
    if (usable(line)) return line;
  }
  if (node?.nodeType !== Node.TEXT_NODE || !node.length) return;
  const offset = node === startContainer ? startOffset : forward ? 0 : node.length;
  const start = Math.max(0, offset - 1);
  const glyph = range.cloneRange();
  glyph.setStart(node, start);
  glyph.setEnd(node, start + 1);
  return [...glyph.getClientRects()].find(usable);
}

function followWritingA4Caret(runtime, consume = true) {
  const {a4: state, paper} = runtime;
  const request = state.followCaret;
  if (consume) state.followCaret = false;
  if (!request) return;
  if (!paper.matches(":focus")) return;
  const range = writingSelectionRange(paper);
  if (!range?.collapsed) return;
  const caret = writingA4CaretRect(range, request === "insert");
  if (!caret) return;
  const viewport = state.well.getBoundingClientRect();
  const top = viewport.top + writingViewportInset(state.well);
  const margin = 32;
  const bottomClearance = request === "insert" ? Math.max(margin, (viewport.bottom - top) * .32) : margin;
  if (caret.bottom > viewport.bottom - bottomClearance) state.well.scrollTop += caret.bottom - viewport.bottom + bottomClearance;
  else if (caret.top < top + margin) state.well.scrollTop += caret.top - top - margin;
  if (Number.isFinite(caret.left) && Number.isFinite(caret.right) && Number.isFinite(viewport.left) && Number.isFinite(viewport.right)) {
    const width = state.well.clientWidth;
    const right = Number.isFinite(width) && width > 0 ? Math.min(viewport.right, viewport.left + width) : viewport.right;
    const clearance = Math.min(margin, Math.max(0, right - viewport.left) / 4);
    if (caret.right > right - clearance) state.well.scrollLeft += caret.right - right + clearance;
    else if (caret.left < viewport.left + clearance) state.well.scrollLeft += caret.left - viewport.left - clearance;
  }
}

function paintWritingA4(runtime) {
  const state = runtime.a4;
  if (!state?.active || state.pages.hidden || runtime.composing || runtime.composingFootnote) return;
  const {pages, stage} = state;
  const scale = state.scale || 1;
  const mode = runtime.footnotes.dataset.mode;
  const box = pages.getBoundingClientRect();
  if (!box.width) return;
  const width = box.width / scale;
  stage.style.setProperty("--writing-a4-width", `${width}px`);
  stage.style.setProperty("--writing-a4-left", `${(box.left - stage.getBoundingClientRect().left) / scale}px`);
  const clean = runtime.paper.cloneNode(true);
  stripWritingA4Layout(clean);
  const signature = JSON.stringify([runtime.docId, clean.innerHTML, runtime.footnoteList.innerHTML, mode, width, scale]);
  if (signature === state.signature && state.layoutNodes.every(node => runtime.paper.contains(node))) {
    followWritingA4Caret(runtime);
    return;
  }
  const started = performance.now();
  const prior = [...pages.children].find(page => page.getBoundingClientRect().bottom > state.well.getBoundingClientRect().top);
  const priorOffset = prior && prior.getBoundingClientRect().top - state.well.getBoundingClientRect().top;
  const priorIndex = prior && [...pages.children].indexOf(prior);
  const rows = new Map([...runtime.footnoteList.children].map(row => [row.dataset.footnoteId, row]));
  const assembled = document.createDocumentFragment();
  const turns = [];
  let firstPart = null;
  const sheet = writingA4Sheet(mode);
  sheet.article.classList.add("writing-a4-probe");
  sheet.article.setAttribute("aria-hidden", "true");
  sheet.article.inert = true;
  pages.append(sheet.article);
  function paintRows() {
    if (!rows.size) return;
    const pageRows = writingA4FootnoteRows(sheet.paper, rows);
    sheet.list.replaceChildren(...pageRows);
    sheet.notes.hidden = !pageRows.length;
  }

  let space;
  function fits() {
    paintRows();
    if (space === undefined) {
      const sheetBox = sheet.article.getBoundingClientRect();
      const styles = getComputedStyle(sheet.article);
      space = sheetBox.height / scale - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom) -
        parseFloat(styles.borderTopWidth) - parseFloat(styles.borderBottomWidth);
    }
    const used = (sheet.paper.getBoundingClientRect().height +
      (sheet.notes.hidden ? 0 : sheet.notes.getBoundingClientRect().height)) / scale;
    return used <= space + 0.5;
  }

  function finish(oversized = false) {
    const next = writingA4Sheet(mode);
    next.article.setAttribute("aria-label", `Page ${assembled.childElementCount + 1}`);
    next.article.classList.toggle("writing-a4-oversized", oversized);
    next.paper.append(...sheet.paper.children);
    if (assembled.childElementCount && firstPart) turns.push({part: firstPart, paper: next.paper});
    firstPart = null;
    next.paper.inert = true;
    next.paper.setAttribute("aria-hidden", "true");
    next.list.append(...sheet.list.children);
    next.notes.hidden = !next.list.childElementCount;
    assembled.append(next.article);
  }

  function commit(part) {
    firstPart ||= part;
    sheet.paper.append(part.node);
  }

  try {
    for (const block of runtime.paper.children) {
      const boundaries = writingA4Breaks(block);
      const last = boundaries.length - 1;
      let start = boundaries[0];
      let first = 1;
      while (first <= last) {
        let fittedEnd;
        function test(candidate) {
          const part = writingA4Part(block, start, candidate);
          sheet.paper.append(part.node);
          const acceptable = fits();
          part.node.remove();
          if (acceptable && candidate === boundaries[last]) fittedEnd = part;
          return acceptable;
        }

        let lastFit = writingA4LastFit(first, last, index => test(boundaries[index]));
        if (lastFit === last) {
          commit(fittedEnd);
          break;
        }
        if (lastFit >= first) {
          // Compose a little beyond the fitted text before choosing a break.
          // Reflowing a suffix alone can turn half a line into a second line.
          const hasPageContent = Boolean(sheet.paper.childElementCount);
          const probe = writingA4Part(block, start, boundaries[Math.min(last, lastFit + 96)]);
          sheet.paper.append(probe.node);
          let balanced;
          try {
            const lineAt = (point, after) => writingA4BoundaryLine(probe.node, point.text - start.text, after);
            const complete = writingA4CompleteLineBreak(boundaries, start, first, lastFit, hasPageContent, lineAt);
            balanced = complete < first ? complete : writingA4BalancedBreak(
              boundaries, start, first, complete, hasPageContent,
              (from, to) => writingA4HasTwoLines(probe.node, from.text - start.text, to.text - start.text),
            );
            balanced = writingA4CompleteLineBreak(boundaries, start, first, balanced, hasPageContent, lineAt);
          } finally {
            probe.node.remove();
          }
          if (balanced < first || (balanced !== lastFit && test(boundaries[balanced]))) lastFit = balanced;
        }
        if (lastFit >= first) {
          commit(writingA4Part(block, start, boundaries[lastFit]));
          paintRows();
          finish();
          start = boundaries[lastFit];
          first = lastFit + 1;
        } else if (sheet.paper.childElementCount) {
          paintRows();
          finish();
        } else {
          const extra = writingA4Characters(block, start, boundaries[first]);
          const lastCharacter = writingA4Search(0, extra.length - 1, index => test(extra[index]));
          if (lastCharacter >= 0) {
            commit(writingA4Part(block, start, extra[lastCharacter]));
            paintRows();
            finish();
            start = extra[lastCharacter];
          } else {
            // A table or very long full-text note may itself be taller than
            // A4. Keep it readable and on the same sheet as its citation.
            commit(writingA4Part(block, start, boundaries[first]));
            const oversized = !fits();
            finish(oversized);
            start = boundaries[first++];
          }
        }
      }
    }
    if (sheet.paper.childElementCount || !assembled.childElementCount) {
      paintRows();
      finish();
    }
    const restoreFootnote = writingA4FootnoteFocus(pages, state.well);
    runtime.replacingFootnoteFields = true;
    try {
      pages.replaceChildren(assembled);
      // A Book probe only measures cuts. Its caller aligns the actual chapter.
      if (state.measuredTurns) state.measuredTurns.push(...turns);
      else alignWritingA4(runtime, turns);
      state.signature = signature;
      state.layoutMs = performance.now() - started;
      const current = priorIndex == null ? null : pages.children[Math.min(priorIndex, pages.children.length - 1)];
      if (current && priorOffset !== false && priorOffset !== undefined) {
        state.well.scrollTop += current.getBoundingClientRect().top - state.well.getBoundingClientRect().top - priorOffset;
      }
      if (restoreFootnote) restoreFootnote();
      else followWritingA4Caret(runtime);
    } finally {
      runtime.replacingFootnoteFields = false;
    }
  } finally {
    sheet.article.remove();
  }
}

function writingA4FootnoteFocus(pages, well) {
  const field = pages.getRootNode().activeElement;
  if (!field?.dataset?.footnoteNote || !pages.contains(field)) return null;
  const {footnoteNote} = field.dataset;
  const position = footnoteNoteSelection(field);
  const top = field.getBoundingClientRect().top;
  return () => {
    const replacement = pages.querySelector(`[data-footnote-note="${CSS.escape(footnoteNote)}"]`);
    if (!replacement) return;
    restoreFootnoteNoteSelection(replacement, position);
    well.scrollTop += replacement.getBoundingClientRect().top - top;
  };
}

function writingViewportInset(well) {
  return parseFloat(well.style?.getPropertyValue("--studio-scroll-inset")) || 0;
}

function scrollWritingA4Context(well, origin) {
  const inset = writingViewportInset(well);
  const margin = Math.min(140, Math.max(0, well.clientHeight - inset) * .22);
  const top = well.scrollTop + origin.top - well.getBoundingClientRect().top - inset - margin;
  well.scrollTo({top: Math.max(0, top), behavior: "auto"});
}

function revealWritingA4(runtime, blockId, reference) {
  const state = runtime.a4;
  if (!state?.active) return false;
  refreshWritingA4(runtime, true);
  const marker = reference && [...runtime.paper.querySelectorAll("[data-writing-footnote]")]
    .find(node => node.dataset.writingFootnote === reference.id);
  const block = findBlock(runtime, blockId);
  if (!marker && !block) return false;

  // Keep the citation in view when its quotation starts on an earlier sheet.
  const highlight = marker || block;
  let origin = highlight.getBoundingClientRect();
  const quote = reference && referenceRange(runtime, reference);
  const firstLine = quote && [...quote.getClientRects()].find(rect => rect.height > 0);
  if (firstLine && origin.top - firstLine.top < state.well.clientHeight * .62) origin = firstLine;
  scrollWritingA4Context(state.well, origin);
  highlight.classList.add("writing-a4-citation");
  clearTimeout(runtime.highlightTimer);
  runtime.highlightTimer = setTimeout(() => highlight.classList.remove("writing-a4-citation"), 2100);
  return true;
}

// Book pages use the native draft's measured A4 compositor. Only disposable
// page furniture and its existing, capture-safe line gaps touch the live view.
function bookPaginationRoman(value) {
  let result = "";
  for (const [amount, letters] of [[1000,"m"],[900,"cm"],[500,"d"],[400,"cd"],[100,"c"],[90,"xc"],[50,"l"],[40,"xl"],[10,"x"],[9,"ix"],[5,"v"],[4,"iv"],[1,"i"]]) {
    while (value >= amount) { result += letters; value -= amount; }
  }
  return result;
}

function bookPaginationFolios(groups) {
  let physical = 0, front = 0, main = 0, started = false;
  return groups.flatMap(group => {
    if (group.kind === "chapter" && !started) { started = true; main = 0; }
    return Array.from({length: group.count}, (_, index) => {
      const label = started ? String(++main) : bookPaginationRoman(++front);
      return {section: group.id, index, physical: ++physical, label,
        show: group.kind !== "title" && group.kind !== "part", arabic: started};
    });
  });
}

function bookPaginationContext(runtime) {
  const binder = runtime.binder;
  const book = binder?.bookOverviewId && !binder.reading.hidden && binder.contents.booksById.get(binder.bookOverviewId);
  return book && binder.readingText && binder.bookPages ? {binder, book} : null;
}

function bookPaginationClean(node) {
  const copy = node.cloneNode(true);
  stripWritingA4Layout(copy);
  for (const decoration of copy.querySelectorAll("[data-book-pagination-pages], [data-book-pagination-probe]")) decoration.remove();
  return copy;
}

function bookPaginationSignature(runtime, context) {
  const {binder, book} = context;
  const styles = body => {
    const value = getComputedStyle(body);
    return [value.fontFamily, value.fontSize, value.lineHeight, value.letterSpacing, value.fontWeight];
  };
  return JSON.stringify([book.id, book.layout, runtime.footnotes?.dataset.mode,
    [...binder.bookPages.keys()],
    ["title", "subtitle", "author", "contents"].map(key => binder.bookFields?.[key]?.textContent || ""),
    Boolean(!binder.bookFields?.subtitle?.textContent && binder.bookFields?.subtitle?.matches?.(":focus")),
    book.sections.map(section => {
      const body = binder.bookBodies.get(section.id), title = binder.bookTitles.get(section.id);
      const editor = typeof binderBookCitationEditor === "function" && binderBookCitationEditor(runtime, section.id);
      return [section.id, section.kind, section.parent_section_id, section.heading_level,
        title?.textContent, body?.bookLoaded, body && bookPaginationClean(body).innerHTML,
        body && styles(body), title && styles(title), editor?.footnoteList?.innerHTML];
    }),
  ]);
}

function bookPaginationUnits(runtime, sheet) {
  const units = [], binder = runtime.binder;
  const bodySections = new Map([...binder.bookBodies].map(([identity, body]) => [body, identity]));
  const titles = new Map([...binder.bookTitles].map(([identity, title]) => [title, identity]));
  const add = (node, section, block = "", headings = new Map()) => {
    if (!node || getComputedStyle(node).display === "none") return;
    units.push({node, section, block, headings, key: String(units.length)});
  };
  const visit = (node, section = "") => {
    if (node.matches?.("[data-book-pagination-pages], [data-book-pagination-probe], .binder-book-footnotes, .binder-book-next-entry")) return;
    if (bodySections.has(node)) {
      const identity = bodySections.get(node);
      const headings = new Map([...node.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((heading, index) => [heading, index]));
      for (const block of node.children) if (!block.matches(a4Break)) add(block, identity, block.dataset.blockId || "", headings);
    } else if (titles.has(node)) add(node, titles.get(node));
    else if (node.matches?.(".binder-book-nested-section")) {
      for (const child of node.children) visit(child, node.dataset.bookSectionHost || section);
    } else if (node.matches?.(".binder-book-pages")) {
      for (const row of node.children) if (!row.matches(".binder-book-next-entry")) add(row, "contents");
    } else add(node, section);
  };
  const identity = sheet.dataset.bookSectionHost || (sheet.classList.contains("binder-book-cover") ? "title" : "contents");
  for (const child of sheet.children) visit(child, identity);
  return units;
}

function bookPaginationGroupSignature(sheet, units, generation) {
  const clean = bookPaginationClean(sheet);
  clearBookPaginationFurniture(clean);
  for (const field of clean.querySelectorAll("[data-book-page-ref]")) {
    field.textContent = ""; field.removeAttribute("aria-label");
  }
  return JSON.stringify([generation, clean.innerHTML, units.map(unit => {
    const value = getComputedStyle(unit.node);
    return [value.fontFamily, value.fontSize, value.lineHeight, value.letterSpacing, value.fontWeight];
  })]);
}

function bookPaginationCopyTypography(source, target) {
  const style = getComputedStyle(source);
  for (const property of ["fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "whiteSpace", "textAlign", "tabSize", "wordBreak", "overflowWrap"]) {
    if (style[property]) target.style[property] = style[property];
  }
}

function bookPaginationFurniture(sheet, pages) {
  // Keep these structural rules with the generated nodes as well as the CSS.
  // An already-open desktop view can receive the new renderer before its
  // cached stylesheet: an uncontained absolute page must never cover Binder.
  Object.assign(sheet.style, {position: "relative", isolation: "isolate", background: "transparent",
    borderColor: "transparent", boxShadow: "none"});
  Object.assign(pages.style, {position: "absolute", inset: "0 auto auto 0", insetInlineStart: "0px",
    inlineSize: "100%", margin: "0px", padding: "0px", gap: "24px", zIndex: "auto", pointerEvents: "none"});
  for (const child of sheet.children) if (child !== pages) {
    child.style.position = "relative"; child.style.zIndex = "1";
  }
}

function clearBookPaginationFurniture(sheet) {
  for (const property of ["position", "isolation", "background", "border-color", "box-shadow", "min-block-size", "--book-pagination-height"]) {
    sheet.style.removeProperty(property);
  }
  for (const child of sheet.children) {
    child.style.removeProperty("position"); child.style.removeProperty("z-index");
    if (child.style.length === 0) child.removeAttribute("style");
  }
}

function clearBookPaginationSheet(sheet) {
  sheet.querySelector(":scope > [data-book-pagination-pages]")?.remove();
  sheet.classList.remove("book-paginated-sheet");
  delete sheet.dataset.bookPageCount;
  clearBookPaginationFurniture(sheet);
  stripWritingA4Layout(sheet);
}

function bookPaginationProbe(runtime, sheet, units) {
  const doc = sheet.ownerDocument, context = runtime.binder;
  const stage = element("div", undefined, "writing-a4-stage writing-a4-live book-pagination-probe");
  stage.dataset.bookPaginationProbe = ""; stage.setAttribute("aria-hidden", "true"); stage.inert = true;
  Object.assign(stage.style, {position: "absolute", inset: "0 auto auto -100000px", inlineSize: "210mm",
    visibility: "hidden", pointerEvents: "none"});
  // Retain contextual Book selectors when measuring Contents and source blocks.
  for (const name of ["binder-book-contents", "binder-book-cover", "binder-book-part"]) {
    if (sheet.classList.contains(name)) stage.classList.add(name);
  }
  const source = element("article", undefined, "page"), paper = element("div", undefined, "paper");
  const pages = element("div", undefined, "writing-a4-pages");
  source.append(paper); stage.append(source, pages);
  const origin = sheet.getBoundingClientRect(), scale = origin.width / parseFloat(getComputedStyle(sheet).width) || runtime.a4.scale || 1;
  const top = origin.top + (parseFloat(getComputedStyle(sheet).paddingTop) || 0) * scale;
  let previous = top;
  for (const unit of units) {
    const bounds = unit.node.getBoundingClientRect();
    const wrapper = element("div", undefined, "binder-book-chapter-text book-pagination-unit");
    wrapper.dataset.bookPaginationKey = unit.key;
    wrapper.style.marginBlockStart = `${Math.max(0, (bounds.top - previous) / scale)}px`;
    previous = bounds.bottom;
    const copy = bookPaginationClean(unit.node);
    for (const marker of copy.querySelectorAll("[data-writing-footnote]")) {
      marker.dataset.writingFootnote = JSON.stringify([unit.section, marker.dataset.writingFootnote]);
    }
    bookPaginationCopyTypography(unit.node, copy);
    copy.style.marginBlockStart = "0px"; copy.style.marginBlockEnd = "0px";
    const originals = [unit.node, ...unit.node.querySelectorAll("h1,h2,h3,h4,h5,h6")];
    const copies = [copy, ...copy.querySelectorAll("h1,h2,h3,h4,h5,h6")];
    originals.forEach((heading, index) => {
      if (unit.headings.has(heading)) copies[index].dataset.bookPaginationHeading = String(unit.headings.get(heading));
    });
    wrapper.append(copy); paper.append(wrapper);
  }
  const list = element("ol"), mode = runtime.footnotes?.dataset.mode || "citation";
  const sections = new Set(units.map(unit => unit.section));
  for (const identity of sections) {
    const editor = typeof binderBookCitationEditor === "function" && binderBookCitationEditor(runtime, identity);
    for (const row of editor?.footnoteList?.children || []) {
      const copy = row.cloneNode(true);
      copy.dataset.bookPaginationSection = identity;
      copy.dataset.bookPaginationReference = row.dataset.footnoteId;
      copy.dataset.footnoteId = JSON.stringify([identity, row.dataset.footnoteId]);
      list.append(copy);
    }
  }
  const footnotes = element("aside"); footnotes.dataset.mode = mode;
  // Finish reading chapter geometry before attaching any of the measured
  // copies. Interleaved inserts force a layout for each source paragraph.
  context.readingText.append(stage);
  const proxy = Object.assign(Object.create(runtime), {paper, docId: `book-pages:${context.bookOverviewId}`,
    footnotes, footnoteList: list, composing: false, composingFootnote: false,
    a4: {active: true, pages, stage, well: {scrollTop: 0, getBoundingClientRect: () => stage.getBoundingClientRect()},
      scale, signature: null, layoutNodes: [], measuredTurns: [], followCaret: false}});
  return {proxy, stage, pages, units, scale};
}

function bookPaginationRestoreFootnoteIdentities(pages) {
  for (const row of pages.querySelectorAll("[data-book-pagination-reference]")) {
    row.dataset.footnoteId = row.dataset.bookPaginationReference;
  }
}

function bookPaginationTurns(probe) {
  const byKey = new Map(probe.units.map(unit => [unit.key, unit]));
  return probe.proxy.a4.measuredTurns.flatMap(({part, paper}) => {
    const unit = byKey.get(part.block.dataset.bookPaginationKey);
    if (!unit) return [];
    const text = part.start.text;
    const point = text ? pointAtOffset(unit.node, text) : [unit.node, 0];
    return point ? [{part: {block: unit.node, start: {node: point[0], offset: point[1], text}}, paper}] : [];
  });
}

function bookPaginationPageMap(probe) {
  const sections = new Map(), blocks = new Map(), headings = new Map();
  const descriptors = new Map(probe.units.map(unit => [unit.key, unit]));
  [...probe.pages.children].forEach((page, index) => {
    for (const copy of page.querySelectorAll("[data-book-pagination-key]")) {
      const unit = descriptors.get(copy.dataset.bookPaginationKey);
      if (!unit) continue;
      if (unit.section && !sections.has(unit.section)) sections.set(unit.section, index);
      const key = unit.section + ":" + unit.block;
      if (unit.block && !blocks.has(key)) blocks.set(key, index);
      for (const heading of copy.querySelectorAll("[data-book-pagination-heading]")) {
        const key = unit.section + ":" + heading.dataset.bookPaginationHeading;
        if (!headings.has(key)) headings.set(key, index);
      }
    }
  });
  return {sections, blocks, headings};
}

function bookPaginationValues(runtime, state) {
  for (const field of runtime.binder.bookContentsList?.querySelectorAll("[data-book-page-ref]") || []) {
    const section = field.dataset.bookPageRef, block = field.dataset.bookPageBlock;
    const heading = field.dataset.bookPageHeadingIndex;
    const value = (heading != null && state.headings.get(section + ":" + heading)) ||
      (block && state.blocks.get(section + ":" + block)) || state.sections.get(section) || "—";
    if (field.textContent !== value) field.textContent = value;
    field.setAttribute("aria-label", value === "—" ? "Page is loading" : `Go to page ${value}`);
  }
}

function observeBookPagination(runtime, state) {
  state.observer?.takeRecords();
  state.observer?.observe(runtime.binder.readingText, {childList: true, characterData: true, subtree: true,
    attributes: true, attributeFilter: ["style", "class", "hidden", "data-mode"]});
}

function keepBookPaginationPosition(runtime, roots) {
  const well = runtime.a4.well, scrollTop = well.scrollTop;
  const viewport = well.getBoundingClientRect();
  const top = viewport.top + (typeof writingViewportInset === "function" ? writingViewportInset(well) : 0);
  const visible = node => {
    const rect = node.getBoundingClientRect();
    return rect.bottom > top + 1 && rect.top < viewport.bottom && rect.bottom > rect.top;
  };
  const sheet = scrollTop > 1 && roots.find(visible);
  const source = sheet && [...sheet.querySelectorAll(
    "[data-book-heading], [data-book-section] > :not([data-a4-break])",
  )].find(visible);
  const anchor = source || sheet;
  const text = source && source.getBoundingClientRect().top < top && typeof writingModeTextAnchor === "function" &&
    writingModeTextAnchor(source, top);
  const position = () => {
    const line = text && writingModeTextRect(source, text.offset);
    return line ? line.top + line.height * text.ratio : anchor.getBoundingClientRect().top;
  };
  const before = anchor && position();
  return () => {
    const target = anchor?.isConnected ? well.scrollTop + position() - before : scrollTop;
    if (Math.abs(well.scrollTop - target) > .5) well.scrollTop = target;
  };
}

function clearBookPagination(runtime, state) {
  state.observer?.disconnect();
  try {
    for (const sheet of runtime.binder.readingText.querySelectorAll(".book-paginated-sheet")) {
      const restoreSelection = typeof writingA4Selection === "function" &&
        writingA4Selection(Object.assign(Object.create(runtime), {paper: sheet}));
      try { clearBookPaginationSheet(sheet); }
      finally { if (restoreSelection) restoreSelection(); }
    }
    runtime.binder.reading.classList.remove("book-pagination-live");
    state.bookId = null; state.signature = null; state.sections = new Map(); state.blocks = new Map(); state.headings = new Map();
    state.cache?.clear();
    bookPaginationValues(runtime, state);
  } finally { observeBookPagination(runtime, state); }
}

function followBookPaginationCaret(runtime, state, consume = true) {
  if (!state.followCaret || runtime.binder?.bookComposing || runtime.composing ||
      typeof followWritingA4Caret !== "function") return;
  const body = typeof binderBookEditingTarget === "function" && binderBookEditingTarget(runtime);
  const request = state.followCaret;
  const expected = state.followBody;
  if (consume) { state.followCaret = false; state.followBody = null; }
  if (!body || body !== expected) return;
  // The standalone draft is hidden while a Book is open. Follow the real
  // chapter's local caret without making the whole Book a scrolling target.
  const editing = Object.assign(Object.create(runtime), {paper: body,
    a4: {well: runtime.a4.well, followCaret: request}});
  followWritingA4Caret(editing);
}

function paintBookPagination(runtime, state) {
  const context = bookPaginationContext(runtime);
  if (!context || runtime.binder.bookComposing || runtime.composing) return;
  const {binder, book} = context;
  if (runtime.continuous) {
    clearBookPagination(runtime, state);
    followBookPaginationCaret(runtime, state);
    return;
  }
  // Keep the last measured layout while a new chapter is loading. Clearing it
  // would temporarily collapse long chapters above the current viewport.
  if (book.sections.some(section => !section.available)) {
    clearBookPagination(runtime, state); return;
  }
  if (book.sections.some(section => !binder.bookBodies.get(section.id)?.bookLoaded)) {
    if (state.bookId !== book.id || !state.cache?.size) clearBookPagination(runtime, state);
    return;
  }
  binder.reading.classList.add("book-pagination-live");
  const signature = bookPaginationSignature(runtime, context);
  if (signature === state.signature) { bookPaginationValues(runtime, state); followBookPaginationCaret(runtime, state); return; }
  const roots = [...binder.readingText.children].filter(sheet => sheet.matches(".binder-book-sheet"));
  if (!roots.length || roots.some(sheet => sheet.getBoundingClientRect().width <= 0)) return;
  const restorePosition = keepBookPaginationPosition(runtime, roots);
  const started = performance.now();
  state.observer?.disconnect();
  const groups = [], cache = new Map();
  try {
    for (const sheet of roots) {
      const existingUnits = bookPaginationUnits(runtime, sheet);
      const key = bookPaginationGroupSignature(sheet, existingUnits, state.generation || 0);
      const prior = state.cache?.get(sheet);
      if (prior?.key === key && prior.group.pages.parentElement === sheet) {
        groups.push(prior.group); cache.set(sheet, prior); continue;
      }
      // Capture before stripping old turns: removing a gap can already move a
      // native selection in the chapter that owns it.
      const restoreSelection = typeof writingA4Selection === "function" &&
        writingA4Selection(Object.assign(Object.create(runtime), {paper: sheet}));
      let probe;
      try {
        clearBookPaginationSheet(sheet);
        const units = bookPaginationUnits(runtime, sheet);
        probe = bookPaginationProbe(runtime, sheet, units);
        paintWritingA4(probe.proxy);
        bookPaginationRestoreFootnoteIdentities(probe.pages);
        const count = probe.pages.children.length;
        if (!count) continue;
        const map = bookPaginationPageMap(probe), turns = bookPaginationTurns(probe);
        const identity = sheet.dataset.bookSectionHost || (sheet.classList.contains("binder-book-cover") ? "title" : "contents");
        const section = book.sections.find(section => section.id === identity);
        probe.pages.dataset.bookPaginationPages = ""; probe.pages.classList.add("book-pagination-pages");
        probe.pages.setAttribute("aria-label", `Pages for ${section?.title || identity}`);
        sheet.prepend(probe.pages); sheet.classList.add("book-paginated-sheet"); sheet.dataset.bookPageCount = String(count);
        bookPaginationFurniture(sheet, probe.pages);
        const box = probe.pages.getBoundingClientRect();
        sheet.style.setProperty("--book-pagination-height", `${box.height / probe.scale}px`);
        sheet.style.minBlockSize = `${box.height / probe.scale}px`;
        alignWritingA4(Object.assign(Object.create(runtime), {paper: sheet, a4: {scale: probe.scale}}), turns);
        const measuredPapers = [...probe.pages.children].map(page => {
          const paper = page.querySelector(".writing-a4-paper");
          return [paper, paper.getBoundingClientRect().height / probe.scale];
        });
        for (const [paper, height] of measuredPapers) {
          paper.replaceChildren(); paper.style.blockSize = `${height}px`;
        }
        const group = {id: identity, kind: section?.kind || identity, count, pages: probe.pages, map};
        groups.push(group); cache.set(sheet, {key, group});
      } finally {
        try { if (restoreSelection) restoreSelection(); }
        finally { probe?.stage.remove(); }
      }
    }
    state.sections = new Map(); state.blocks = new Map(); state.headings = new Map();
    const folios = bookPaginationFolios(groups);
    let offset = 0;
    for (const group of groups) {
      const labels = folios.slice(offset, offset + group.count); offset += group.count;
      state.sections.set(group.id, labels[0].label);
      for (const type of ["sections", "blocks", "headings"]) {
        for (const [identity, page] of group.map[type]) state[type].set(identity, labels[page].label);
      }
      [...group.pages.children].forEach((page, index) => {
        page.dataset.bookPhysicalPage = String(labels[index].physical);
        let folio = page.querySelector(":scope > .book-page-folio");
        if (!folio) {
          folio = element("span", "", "book-page-folio"); folio.setAttribute("aria-hidden", "true");
          Object.assign(folio.style, {position: "absolute", inset: "auto 10% 4.5% auto"}); page.append(folio);
        }
        const text = labels[index].show ? labels[index].label : "";
        if (folio.textContent !== text) folio.textContent = text;
      });
    }
    state.bookId = book.id; state.cache = cache; state.signature = signature; state.error = null;
    state.layoutMs = performance.now() - started;
    bookPaginationValues(runtime, state);
  } catch (error) {
    // A geometry failure leaves the native sources and their ordinary
    // footnotes readable. Do not retain partly measured page labels.
    clearBookPagination(runtime, state); state.error = error;
    if (typeof status === "function") status(runtime, "CARE could not lay out the Book pages. Your chapter text is still here.", true);
  } finally {
    observeBookPagination(runtime, state);
    restorePosition();
    if (typeof revealBinderBookFootnote === "function") revealBinderBookFootnote(runtime);
    followBookPaginationCaret(runtime, state);
  }
}

function refreshBookPagination(runtime, immediate = false) {
  const context = bookPaginationContext(runtime);
  if (!context || typeof requestAnimationFrame !== "function" || typeof paintWritingA4 !== "function") return;
  const binder = context.binder;
  let state = binder.bookPagination;
  if (!state) {
    state = binder.bookPagination = {frame: 0, timer: 0, caretFrame: 0, followCaret: false,
      signature: null, sections: new Map(), blocks: new Map(), headings: new Map()};
    const signal = runtime.controller?.signal;
    if (typeof MutationObserver === "function") {
      state.observer = new MutationObserver(records => {
        if (records.some(record => !record.target.closest?.("[data-book-pagination-pages], [data-book-pagination-probe]"))) refreshBookPagination(runtime);
      });
      state.observer.observe(binder.readingText, {childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden", "data-mode"]});
    }
    const force = () => { state.signature = null; state.generation = (state.generation || 0) + 1; refreshBookPagination(runtime); };
    if (typeof ResizeObserver === "function") {
      state.resize = new ResizeObserver(() => refreshBookPagination(runtime)); state.resize.observe(runtime.a4.well);
    }
    const fonts = binder.reading.ownerDocument.fonts;
    fonts?.ready.then(() => { if (!signal?.aborted) force(); });
    fonts?.addEventListener?.("loadingdone", force, {signal});
    const openFootnote = event => typeof handleBinderBookFootnoteEvent === "function" && handleBinderBookFootnoteEvent(runtime, event);
    binder.readingText.addEventListener("click", openFootnote, {capture: true, signal});
    binder.readingText.addEventListener("keydown", openFootnote, {capture: true, signal});
    const requestCaret = event => {
      if (event.isComposing || binder.bookComposing || runtime.composing) return;
      const body = typeof binderBookEditingTarget === "function" && binderBookEditingTarget(runtime);
      if (!body || (event.target !== body && !body.contains(event.target))) return;
      state.followBody = body;
      state.followCaret = event.type === "compositionend" || event.inputType?.startsWith("insert") ? "insert" : true;
      if (!state.caretFrame) state.caretFrame = requestAnimationFrame(() => {
        state.caretFrame = 0;
        followBookPaginationCaret(runtime, state, false);
      });
      queueWritingPagePaint(state, () => paintBookPagination(runtime, state), 100, true);
    };
    binder.readingText.addEventListener("input", requestCaret, {signal});
    binder.readingText.addEventListener("compositionend", requestCaret, {signal});
    const cancelCaret = () => { state.followCaret = false; state.followBody = null; };
    for (const event of ["wheel", "pointerdown"]) runtime.a4.well.addEventListener(event, cancelCaret, {passive: true, signal});
    binder.readingText.addEventListener("keydown", event => {
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End"].includes(event.key)) cancelCaret();
    }, {signal});
    signal?.addEventListener("abort", () => {
      cancelWritingPagePaint(state); cancelAnimationFrame(state.caretFrame);
      state.observer?.disconnect(); state.resize?.disconnect();
    }, {once: true});
  }
  if (immediate) {
    cancelWritingPagePaint(state);
    paintBookPagination(runtime, state);
    return;
  }
  queueWritingPagePaint(state, () => paintBookPagination(runtime, state), 100, false);
}

// The editor's pagination and paragraph commands can replace DOM nodes used
// by native undo. Keep one history for the editable draft and its footnotes.
const writingHistorySteps = 60;
const writingHistoryBudget = 8_000_000;
const writingHistoryGroupWindow = 700;
const writingHistoryGroupedEdits = new Set(["insertText", "deleteContentBackward", "deleteContentForward"]);

function writingHistoryDecoration(node) {
  return node.matches?.("[data-a4-break], [data-writing-footnote]");
}

function writingHistoryLength(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.length;
  if (writingHistoryDecoration(node)) return 0;
  if (node.localName === "br") return 1;
  return [...node.childNodes].reduce((length, child) => length + writingHistoryLength(child), 0);
}

function writingHistoryPoint(paper, node, offset) {
  if (node === paper) return {paperOffset: offset};
  const marker = node.closest?.("[data-writing-footnote]") || node.parentElement?.closest("[data-writing-footnote]");
  if (marker) {
    node = marker.parentNode;
    offset = Array.prototype.indexOf.call(node.childNodes, marker) + Number(offset > 0);
  }
  const block = topBlock(paper, node);
  if (!block?.dataset.blockId) return null;
  // Count explicit line breaks as well as text so an empty line or a caret at
  // the start of a new line can round-trip through the saved markup.
  let position = node.nodeType === Node.TEXT_NODE ? offset :
    [...node.childNodes].slice(0, offset).reduce((length, child) => length + writingHistoryLength(child), 0);
  for (let current = node; current !== block; current = current.parentNode) {
    for (let sibling = current.previousSibling; sibling; sibling = sibling.previousSibling) {
      position += writingHistoryLength(sibling);
    }
  }
  return {blockId: block.dataset.blockId, position, forward: offset === 0};
}

function writingHistoryBookmark(runtime, range) {
  if (!rangeInPaper(runtime.paper, range)) return null;
  const start = writingHistoryPoint(runtime.paper, range.startContainer, range.startOffset);
  const end = range.collapsed ? start : writingHistoryPoint(runtime.paper, range.endContainer, range.endOffset);
  if (!start || !end) return null;
  const selection = selectionFor(runtime.paper);
  const reversed = !range.collapsed && selection?.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
  return {start, end, collapsed: range.collapsed, reversed};
}

function writingHistoryBoundary(runtime, point) {
  if (point.paperOffset !== undefined) return [runtime.paper, Math.min(point.paperOffset, runtime.paper.childNodes.length)];
  const block = findBlock(runtime, point.blockId);
  if (!block) return null;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (writingHistoryDecoration(node)) return NodeFilter.FILTER_REJECT;
      if (node.nodeType === Node.TEXT_NODE || node.localName === "br") return NodeFilter.FILTER_ACCEPT;
      return NodeFilter.FILTER_SKIP;
    },
  });
  let remaining = point.position;
  let last = [block, 0];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const size = writingHistoryLength(node);
    if (node.nodeType === Node.TEXT_NODE) {
      if (!size) continue;
      if (remaining < size) return [node, remaining];
      last = [node, size];
    } else {
      const index = Array.prototype.indexOf.call(node.parentNode.childNodes, node);
      if (remaining === 0) return [node.parentNode, index];
      last = [node.parentNode, index + 1];
    }
    remaining -= size;
    if (remaining === 0 && !point.forward) return last;
  }
  return last;
}

function restoreWritingHistoryBookmark(runtime, bookmark) {
  const start = bookmark && writingHistoryBoundary(runtime, bookmark.start);
  const end = bookmark && writingHistoryBoundary(runtime, bookmark.end);
  if (!start || !end) {
    runtime.range = null;
    restoreSelection(runtime);
    return;
  }
  const range = document.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  restoreSelection(runtime, range);
  if (bookmark.reversed) selectionFor(runtime.paper)?.setBaseAndExtent?.(...end, ...start);
}

function resetWritingHistory(runtime) {
  runtime.editHistory = runtime.docId ? {
    documentId: runtime.docId, current: {html: capture(runtime).html, bookmark: null, positions: writingHistoryPositions(runtime)},
    undo: [], redo: [], pending: null, group: null, replaying: false,
  } : null;
}

function writingHistoryPositions(runtime) {
  const positions = {};
  if (runtime.references?.some(reference => reference.id)) {
    footnotePositions(runtime, null, positions, {compareSaved: false});
  }
  return positions;
}

function restoreWritingFootnotePositions(runtime, positions) {
  const references = new Map((runtime.references || []).map(reference => [reference.id, reference]));
  const placed = Object.entries(positions || {}).filter(([identity]) => references.has(identity));
  if (!placed.length) return;
  const existing = new Map([...runtime.paper.querySelectorAll("[data-writing-footnote]")]
    .map(marker => [marker.dataset.writingFootnote, marker]));
  // Insert equal-offset markers in reverse order so their saved order survives.
  for (const [identity, [blockId, position, order]] of placed.sort((left, right) => right[1][2] - left[1][2])) {
    const point = writingHistoryBoundary(runtime, {blockId, position, forward: false});
    if (!point) continue;
    const anchor = document.createRange();
    anchor.setStart(...point);
    anchor.collapse(true);
    anchor.insertNode(existing.get(identity) || footnoteMarker(references.get(identity), order));
  }
}

function beginWritingEdit(runtime, kind = "", range = writingSelectionRange(runtime.paper) || runtime.range) {
  const history = runtime.editHistory;
  if (!history || history.replaying) return;
  const pending = {kind, bookmark: writingHistoryBookmark(runtime, range)};
  if (runtime.references?.length) {
    const positions = {};
    const changed = footnotePositions(runtime, null, positions);
    pending.footnotes = {positions, changed};
  }
  history.pending = pending;
  // Cancelled beforeinput events should not lend their caret to a later edit.
  if (kind !== "composition") setTimeout(() => {
    if (history.pending === pending) history.pending = null;
  }, 0);
}

function sameWritingHistoryCaret(left, right) {
  return left?.collapsed && right?.collapsed &&
    left.start.blockId === right.start.blockId && left.start.position === right.start.position &&
    left.start.paperOffset === right.start.paperOffset && left.start.forward === right.start.forward;
}

function rememberWritingEdit(runtime, removed = []) {
  const history = runtime.editHistory;
  if (!history || history.documentId !== runtime.docId || history.replaying) return;
  const pending = history.pending;
  history.pending = null;
  const html = capture(runtime).html;
  const positions = writingHistoryPositions(runtime);
  const deletingFootnotes = removed.length > 0;
  const movingFootnotes = pending?.kind === "moveFootnote" &&
    JSON.stringify(pending.footnotes?.positions || {}) !== JSON.stringify(positions);
  if (html === history.current.html && !deletingFootnotes && !movingFootnotes) return;

  const now = performance.now();
  const before = pending?.bookmark || history.current.bookmark;
  const kind = pending?.kind;
  const groupable = !deletingFootnotes && writingHistoryGroupedEdits.has(kind) && before?.collapsed;
  const group = history.group;
  if (!groupable || group?.kind !== kind || now - group.at > writingHistoryGroupWindow ||
      !sameWritingHistoryCaret(before, history.current.bookmark)) {
    const entry = {...history.current, bookmark: before,
      positions: pending?.footnotes?.positions || history.current.positions};
    if (deletingFootnotes) {
      const beforeNotes = pending?.footnotes;
      const afterPositions = {};
      footnotePositions(runtime, null, afterPositions, {compareSaved: false});
      const restorePositions = {...beforeNotes?.changed};
      const deletePositions = {};
      for (const [identity, location] of Object.entries(beforeNotes?.positions || {})) {
        const after = afterPositions[identity];
        if (after && (location[0] !== after[0] || location[1] !== after[1])) {
          restorePositions[identity] = location;
          deletePositions[identity] = after;
        }
      }
      entry.footnotes = {ids: removed, restore: true, restorePositions, deletePositions};
      history.deletion = {entry, redo: [...history.redo], unchangedBody: html === history.current.html};
    } else if (movingFootnotes) {
      entry.footnotes = {
        clipboard: true, removed: [], restored: [], positions: entry.positions || {}, inversePositions: positions,
      };
    }
    history.undo.push(entry);
  }
  history.redo.length = 0;
  history.current = {html, bookmark: writingHistoryBookmark(runtime, writingSelectionRange(runtime.paper) || runtime.range),
    positions};
  history.group = groupable ? {kind, at: now} : null;
  trimWritingHistory(history);
}

function trimWritingHistory(history) {
  let size = history.current.html.length + history.undo.reduce((total, entry) => total + entry.html.length, 0);
  while (history.undo.length > writingHistorySteps || (size > writingHistoryBudget && history.undo.length > 1)) {
    size -= history.undo.shift().html.length;
  }
}

function recordWritingClipboardEdit(runtime, before, after, {added = [], removed = []}) {
  const history = runtime.editHistory;
  if (!history || history.documentId !== runtime.docId || history.replaying ||
      (before.html === after.html && !added.length && !removed.length)) return;
  const entry = {html: before.html, bookmark: before.bookmark, positions: structuredClone(before.positions || {})};
  if (added.length || removed.length) {
    entry.footnotes = {
      clipboard: true, removed: [...added], restored: [...removed],
      positions: structuredClone(before.positions || {}), inversePositions: structuredClone(after.positions || {}),
    };
  }
  history.undo.push(entry);
  history.redo.length = 0;
  history.pending = null;
  history.group = null;
  history.current = {html: after.html, bookmark: after.bookmark, positions: structuredClone(after.positions || {})};
  trimWritingHistory(history);
}

function acknowledgeWritingFootnoteDeletion(runtime, success) {
  const history = runtime.editHistory;
  const deletion = history?.deletion;
  if (!deletion) return;
  history.deletion = null;
  if (success) return;
  delete deletion.entry.footnotes;
  if (deletion.unchangedBody) {
    history.undo = history.undo.filter(entry => entry !== deletion.entry);
    history.redo = deletion.redo;
  }
}

function acknowledgeWritingFootnoteHistory(runtime, ack, snapshot) {
  const history = runtime.editHistory;
  const replay = history?.footnoteReplay;
  if (history) history.footnoteReplay = null;
  if (ack.error) return;
  runtime.paper.replaceChildren(safeFragment(snapshot.html, true));
  if (typeof adoptWritingParagraphStyles === "function") adoptWritingParagraphStyles(runtime);
  runtime.blocks = new Map([...runtime.paper.children].map(block => [block.dataset.blockId, blockText(block)]));
  runtime.snapshot = null;
  if (!replay) return;
  const {next, from, to} = replay;
  from.pop();
  const notes = next.footnotes;
  const inverse = notes.clipboard ? {
    ...notes, removed: notes.restored, restored: notes.removed,
    positions: notes.inversePositions, inversePositions: notes.positions,
  } : {...notes, restore: !notes.restore};
  to.push({...history.current, footnotes: inverse});
  history.current = {html: snapshot.html, bookmark: next.bookmark, positions: next.positions || {}};
  // The acknowledgement also brings the restored markers. Wait until those
  // are painted before locating the caret in the authored text.
  const {docId} = runtime;
  requestAnimationFrame(() => {
    if (!runtime.pending && runtime.docId === docId && runtime.root.isConnected) {
      restoreWritingHistoryBookmark(runtime, next.bookmark);
    }
  });
}

function applyWritingHistory(runtime, direction, nativeChanged = false) {
  const history = runtime.editHistory;
  if (!history || history.documentId !== runtime.docId || history.replaying || runtime.composing ||
      runtime.paper.contentEditable !== "true") return false;
  const from = direction === "redo" ? history.redo : history.undo;
  const to = direction === "redo" ? history.undo : history.redo;
  const next = from.at(-1);
  if (!next && !nativeChanged) return true;

  const target = next || history.current;
  history.pending = null;
  history.group = null;
  if (target.footnotes) {
    if (nativeChanged) {
      runtime.paper.replaceChildren(safeFragment(history.current.html, true));
      if (typeof adoptWritingParagraphStyles === "function") adoptWritingParagraphStyles(runtime);
      restoreWritingFootnotePositions(runtime, history.current.positions);
      runtime.snapshot = null;
      updatePaper(runtime);
    }
    if (runtime.pending || runtime.queued || runtime.collaboration && !canChangeFootnotes(runtime)) {
      status(runtime, "Wait for the current draft save, then undo or redo the footnote.");
      return true;
    }
    const notes = target.footnotes;
    const changes = notes.clipboard ? {
      removed_footnotes: notes.removed, restored_footnotes: notes.restored, footnote_positions: notes.positions,
    } : notes.restore ? {restored_footnotes: notes.ids, footnote_positions: notes.restorePositions} :
      {removed_footnotes: notes.ids, footnote_positions: notes.deletePositions};
    history.footnoteReplay = {next, from, to};
    send(runtime, "history-footnotes", changes, {...capture(runtime), html: target.html});
    return true;
  }
  history.replaying = true;
  try {
    runtime.paper.replaceChildren(safeFragment(target.html, true));
    if (typeof adoptWritingParagraphStyles === "function") adoptWritingParagraphStyles(runtime);
    restoreWritingFootnotePositions(runtime, target.positions);
    restoreWritingHistoryBookmark(runtime, target.bookmark);
    markEdited(runtime, true);
    if (next) {
      from.pop();
      to.push(history.current);
    }
    history.current = {html: capture(runtime).html, bookmark: target.bookmark, positions: writingHistoryPositions(runtime)};
  } finally {
    history.replaying = false;
  }
  return true;
}

function writingHistoryDirection(event) {
  if (event.inputType === "historyUndo") return "undo";
  if (event.inputType === "historyRedo") return "redo";
  return "";
}

function writingHistoryBeforeInput(runtime, event, range = writingSelectionRange(runtime.paper) || runtime.range) {
  const history = runtime.editHistory;
  if (!history || history.replaying || event.defaultPrevented || runtime.composing || event.isComposing) return;
  const direction = writingHistoryDirection(event);
  if (direction) {
    if (event.cancelable && applyWritingHistory(runtime, direction)) event.preventDefault();
  } else if (!history.pending) beginWritingEdit(runtime, event.inputType, range);
}

function writingHistoryInput(runtime, event) {
  const direction = writingHistoryDirection(event);
  return Boolean(direction && applyWritingHistory(runtime, direction, true));
}

function writingHistoryKey(runtime, event) {
  if (event.defaultPrevented || event.isComposing || runtime.composing || runtime.composingFootnote ||
      event.altKey || !writingPrimaryShortcut(event)) return false;
  const key = event.key.toLowerCase();
  const direction = key === "z" ? (event.shiftKey ? "redo" : "undo") : key === "y" && event.ctrlKey ? "redo" : "";
  if (!direction || !applyWritingHistory(runtime, direction)) return false;
  event.preventDefault();
  return true;
}

const writingFindBoundary = "p,div,h1,h2,h3,h4,h5,h6,blockquote,pre,li,td,th,br,hr";
const writingFindWidget = "[contenteditable=false],[data-a4-break],[data-writing-footnote]";
const writingFindBookField = "[data-book-section], [data-book-section-title], .binder-book-title, .binder-book-subtitle, .binder-book-author, .binder-book-contents-title, .binder-book-contents > [data-book-heading]";

function writingFindSource(runtime) {
  const book = runtime.binder;
  if (book?.reading && !book.reading.hidden) {
    return book.bookOverviewId ? {id: book.bookOverviewId, paper: book.readingText, book} : null;
  }
  return runtime.docId ? {id: runtime.docId, paper: runtime.paper, book: null} : null;
}

function writingFindSourceIsCurrent(runtime) {
  const source = runtime.find.source;
  const current = writingFindSource(runtime);
  return Boolean(source && current && source.id === current.id && source.paper === current.paper && source.book === current.book);
}

function writingFindSegments(paper) {
  const segments = [];
  let text = "";
  let runs = [];
  function finish() {
    if (!runs.length) return;
    segments.push({text, runs});
    text = "";
    runs = [];
  }
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE && node.length) {
      runs.push({node, offset: text.length});
      text += node.data;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches(writingFindWidget)) return;
    const boundary = node.matches(writingFindBoundary);
    if (boundary) finish();
    for (const child of node.childNodes) visit(child);
    if (boundary) finish();
  }
  for (const block of paper.childNodes) {
    visit(block);
    finish();
  }
  return segments;
}

function writingFindPattern(query, exactCase) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), exactCase ? "gu" : "giu");
}

function writingFindMatches(paper, query, exactCase) {
  if (!query) return [];
  const pattern = writingFindPattern(query, exactCase);
  const matches = [];
  for (const {text, runs} of writingFindSegments(paper)) {
    let firstRun = 0;
    for (const found of text.matchAll(pattern)) {
      const end = found.index + found[0].length;
      while (runs[firstRun].offset + runs[firstRun].node.length <= found.index) firstRun += 1;
      const slices = [];
      for (let index = firstRun; index < runs.length && runs[index].offset < end; index += 1) {
        const {node, offset} = runs[index];
        slices.push({node, start: Math.max(0, found.index - offset), end: Math.min(node.length, end - offset)});
      }
      matches.push(slices);
    }
  }
  return matches;
}

function replaceWritingFindMatch(match, value) {
  // Edit only authored text. A single match may straddle styled runs or a
  // footnote marker without deleting the surrounding markup or widgets.
  for (let index = match.length - 1; index >= 0; index -= 1) {
    const {node, start, end} = match[index];
    node.replaceData(start, end - start, index === 0 ? value : "");
  }
}

function writingFindRange(match) {
  if (!match?.length) return null;
  const first = match[0];
  const last = match.at(-1);
  const range = document.createRange();
  range.setStart(first.node, first.start);
  range.setEnd(last.node, last.end);
  return range;
}

function paintWritingFindMatch(runtime, reveal = false) {
  const state = runtime.find;
  if (!state.mode) return;
  const match = state.matches[state.index];
  const rects = [];
  for (const slice of match || []) {
    if (!state.source.paper.contains(slice.node) || slice.end > slice.node.length) continue;
    const range = writingFindRange([slice]);
    rects.push(...range.getClientRects());
  }
  const well = runtime.a4.well;
  const viewport = well.getBoundingClientRect();
  const wellTop = viewport.top + writingViewportInset(well);
  const panelBottom = state.mode === "local" ? state.panel.getBoundingClientRect().bottom : viewport.top;
  const visibleTop = Math.max(wellTop, panelBottom);
  if (reveal && rects.length && (rects[0].top < visibleTop + 12 || rects[0].bottom > viewport.bottom - 35)) {
    scrollWritingA4Context(well, rects[0]);
    paintWritingFindMatch(runtime);
    return;
  }
  const origin = state.overlay.getBoundingClientRect();
  const highlights = [];
  for (const rect of rects) {
    const left = Math.max(rect.left, viewport.left);
    const top = Math.max(rect.top, wellTop);
    const width = Math.min(rect.right, viewport.right) - left;
    const height = Math.min(rect.bottom, viewport.bottom) - top;
    if (width <= 0 || height <= 0) continue;
    const highlight = element("span");
    Object.assign(highlight.style, {
      left: `${left - origin.left}px`, top: `${top - origin.top}px`,
      width: `${width}px`, height: `${height}px`,
    });
    highlights.push(highlight);
  }
  state.overlay.replaceChildren(...highlights);
}

function writingFindCanReplace(runtime) {
  return !runtime.find.source?.book && runtime.paper.contentEditable === "true" && !runtime.clipboardDialog.open &&
    !runtime.composing && !runtime.composingFootnote;
}

function writingFindStatus(runtime) {
  const state = runtime.find;
  return {query: state.query.value, count: state.matches.length, index: state.matches.length ? state.index : -1,
    caseSensitive: state.exactCase, canReplace: writingFindCanReplace(runtime),
    ...(state.source?.book ? {placeholder: "Find in Book"} : {})};
}

function nearbyWritingBookMatch(runtime) {
  const state = runtime.find, well = runtime.a4.well;
  const viewport = well.getBoundingClientRect();
  const top = viewport.top + writingViewportInset(well);
  const blockBounds = new Map();
  const visible = state.matches.findIndex(([slice]) => {
    const block = slice.node.parentElement?.closest("[data-block-id]") || slice.node.parentElement;
    if (!block) return false;
    if (!blockBounds.has(block)) blockBounds.set(block, block.getBoundingClientRect());
    const bounds = blockBounds.get(block);
    if (bounds.bottom <= top || bounds.top >= viewport.bottom) return false;
    return [...writingFindRange([slice]).getClientRects()].some(rect => rect.bottom > top && rect.top < viewport.bottom);
  });
  if (visible >= 0) return visible;
  return Math.max(0, state.matches.findIndex(([slice]) => state.initialField?.contains(slice.node)));
}

function refreshWritingFind(runtime, index = runtime.find.index, reveal = false, wrap = false) {
  const state = runtime.find;
  if (!writingFindSourceIsCurrent(runtime)) return false;
  const {paper, book} = state.source;
  const find = field => writingFindMatches(field, state.query.value, state.exactCase);
  // Search the authored fields once, in manuscript order. The Contents
  // repeats chapter titles and the page furniture contains measurement copies.
  if (book) {
    const fields = ["title", "subtitle", "author", "contents"].map(key => book.bookFields?.[key]);
    for (const [id, body] of book.bookBodies) {
      fields.push(book.bookTitles.get(id), body.bookLoaded ? body : null);
    }
    state.matches = fields.filter(field => field && paper.contains(field)).flatMap(find);
  } else state.matches = find(paper);
  const count = state.matches.length;
  if (index === null) index = book ? nearbyWritingBookMatch(runtime) : 0;
  state.index = count && wrap ? ((index % count) + count) % count : Math.min(Math.max(0, index), Math.max(0, count - 1));
  state.count.textContent = count ? `${state.index + 1} of ${count}` : state.query.value ? "No matches" : "";
  state.previous.disabled = state.next.disabled = count < 2;
  state.replace.disabled = state.replaceAll.disabled = count === 0 || !writingFindCanReplace(runtime);
  paintWritingFindMatch(runtime, reveal);
  return writingFindStatus(runtime);
}

function closeWritingFind(runtime, returnToDraft = true) {
  const state = runtime.find;
  if (!state?.mode) return;
  const restore = returnToDraft && writingFindSourceIsCurrent(runtime);
  if (restore) refreshWritingFind(runtime);
  const match = state.matches[state.index];
  state.mode = null;
  state.panel.hidden = true;
  state.overlay.replaceChildren();
  state.observer.disconnect();
  if (restore) {
    const range = writingFindRange(match) || state.initialRange;
    if (state.source.book) {
      const field = range?.startContainer.parentElement?.closest(writingFindBookField) || state.initialField;
      if (field && ["true", "plaintext-only"].includes(field.contentEditable)) {
        if (rangeInPaper(field, range)) restoreSelection(Object.assign(Object.create(runtime), {paper: field}), range);
        else field.focus({preventScroll: true});
      }
    } else if (runtime.paper.contentEditable === "true") {
      if (rangeInPaper(runtime.paper, range)) restoreSelection(runtime, range);
      else restoreSelection(runtime);
      rememberSelection(runtime);
    }
  }
  state.matches = [];
  state.source = null;
  state.initialField = null;
  state.initialRange = null;
  state.recheck = false;
}

function startWritingFind(runtime, mode, reuseQuery = false) {
  const state = runtime.find;
  const source = writingFindSource(runtime);
  if (!state || !source || runtime.clipboardDialog.open) return false;
  if (state.mode && (!writingFindSourceIsCurrent(runtime) || state.mode !== mode)) closeWritingFind(runtime, false);
  if (state.mode) return writingFindStatus(runtime);
  state.source = source;
  if (source.book) {
    const active = source.paper.getRootNode().activeElement;
    state.initialField = source.paper.contains(active) ? active.closest?.(writingFindBookField) : null;
    state.initialRange = writingSelectionRange(state.initialField || source.paper)?.cloneRange();
    state.replaceRow.hidden = true;
    state.expand.setAttribute("aria-expanded", "false");
  } else {
    rememberSelection(runtime);
    state.initialRange = runtime.range?.cloneRange();
  }
  const selection = state.initialRange?.toString();
  if (!reuseQuery && selection && selection.length <= 500 && !selection.includes("\n")) state.query.value = selection;
  state.mode = mode;
  state.panel.hidden = mode !== "local";
  state.notice.textContent = "";
  const label = source.book ? "Find in Book" : "Find in draft";
  state.query.placeholder = label;
  state.query.setAttribute?.("aria-label", label);
  state.panel.setAttribute?.("aria-label", source.book ? label : "Find and replace in draft");
  if (state.expand) state.expand.hidden = Boolean(source.book);
  state.observer.observe(source.paper, {subtree: true, characterData: true, childList: true,
    attributes: true, attributeFilter: ["contenteditable"]});
  if (runtime.binder?.reading) state.observer.observe(runtime.binder.reading, {attributes: true, attributeFilter: ["hidden"]});
  return refreshWritingFind(runtime, null, true);
}

function openWritingFind(runtime, showReplace = false, reuseQuery = false) {
  const state = runtime.find;
  if (startWritingFind(runtime, "local", reuseQuery) === false) return false;
  if (showReplace && !state.source.book) {
    state.replaceRow.hidden = false;
    state.expand.setAttribute("aria-expanded", "true");
  }
  state.query.focus({preventScroll: true});
  state.query.select();
  return true;
}

function requestWritingFind(runtime, options = {}) {
  const source = writingFindSource(runtime);
  if (!source) return false;
  const doc = runtime.paper.ownerDocument;
  return !doc.dispatchEvent(new doc.defaultView.CustomEvent("care-find-request", {cancelable: true,
    detail: {path: [source.paper], ...options}}));
}

function writingFindShortcut(runtime, event) {
  const key = String(event.key || "").toLowerCase();
  const controlFind = key === "f" && event.ctrlKey && !event.metaKey && !event.shiftKey &&
    !event.getModifierState?.("AltGraph");
  if (event.defaultPrevented || (!controlFind && !writingPrimaryShortcut(event)) || event.altKey || event.isComposing ||
      runtime.composing || runtime.composingFootnote || runtime.binder?.bookComposing || runtime.clipboardDialog.open) return false;
  const source = writingFindSource(runtime);
  if (!source) return false;
  const target = writingShortcutTarget(runtime, event);
  if (!target) return false;
  const field = target.closest("input, textarea, select, [contenteditable=true], [contenteditable=plaintext-only]");
  const fieldInSource = source.book ? source.paper.contains(field) && field?.matches?.(writingFindBookField) :
    field === runtime.paper || runtime.paper.contains(field) || field === runtime.title;
  if (field && !fieldInSource && !runtime.find.panel.contains(target)) return false;
  const replace = key === "h" && (event.metaKey ? event.shiftKey : !event.shiftKey);
  if (key === "f" || replace) {
    const showReplace = replace || Boolean(event.shiftKey);
    event.preventDefault();
    if (!runtime.compact && requestWritingFind(runtime, {replace: showReplace})) return true;
    openWritingFind(runtime, showReplace);
    return true;
  }
  if (key !== "g" || !runtime.find.query.value) return false;
  event.preventDefault();
  if (!runtime.compact && requestWritingFind(runtime, {direction: event.shiftKey ? -1 : 1})) return true;
  if (runtime.find.panel.hidden) openWritingFind(runtime, false, true);
  refreshWritingFind(runtime, runtime.find.index + (event.shiftKey ? -1 : 1), true, true);
  return true;
}

function runWritingReplace(runtime, all, value = runtime.find.replacement.value) {
  const state = runtime.find;
  if (!state.mode || !writingFindCanReplace(runtime) || !writingFindSourceIsCurrent(runtime)) return 0;
  refreshWritingFind(runtime);
  if (!state.matches.length) return 0;
  const edits = all ? [...state.matches].reverse() : [state.matches[state.index]];
  let changed = 0;
  for (const match of edits) {
    if (match.map(({node, start, end}) => node.data.slice(start, end)).join("") === value) continue;
    if (!changed) beginWritingEdit(runtime, all ? "replaceAll" : "replace", writingFindRange(state.matches[state.index]));
    replaceWritingFindMatch(match, value);
    changed += 1;
  }
  if (changed) markEdited(runtime, true, [], null, state.mode === "local");
  const replacementsContainingQuery = [...value.matchAll(writingFindPattern(state.query.value, state.exactCase))].length;
  refreshWritingFind(runtime, all ? 0 : state.index + replacementsContainingQuery, !all, !all);
  if (all) state.notice.textContent = changed ? `${changed} replaced` : "No changes";
  return changed;
}

function writingFindToolbar(runtime, listeners) {
  const state = runtime.find;
  const active = () => state.mode === "toolbar" && writingFindSourceIsCurrent(runtime) && runtime.root.isConnected;
  return {
    get label() { return writingFindSource(runtime)?.book ? "Find in Book" : "Find in draft"; },
    start: () => startWritingFind(runtime, "toolbar"),
    setQuery(query) {
      if (!active()) return false;
      state.query.value = query;
      return refreshWritingFind(runtime, null, true);
    },
    step(direction) {
      if (!active()) return false;
      return refreshWritingFind(runtime, state.index + direction, true, true);
    },
    setCaseSensitive(value) {
      if (!active()) return false;
      state.exactCase = Boolean(value);
      state.exactCaseButton.setAttribute("aria-pressed", String(state.exactCase));
      return refreshWritingFind(runtime, null, true);
    },
    replace(value, all) {
      if (!active()) return false;
      const replaced = runWritingReplace(runtime, all, value);
      return {...writingFindStatus(runtime), replaced};
    },
    close() {
      if (state.mode === "toolbar") closeWritingFind(runtime, false);
    },
    subscribe(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  };
}

function installWritingFind(runtime) {
  const surface = runtime.paper.closest(".writing-surface");
  const panel = element("section", undefined, "writing-find");
  panel.setAttribute("role", "search");
  panel.setAttribute("aria-label", "Find and replace in draft");
  panel.hidden = true;
  const overlay = element("div", undefined, "writing-find-overlay");
  overlay.setAttribute("aria-hidden", "true");
  const findRow = element("div", undefined, "writing-find-row");
  const replaceRow = element("div", undefined, "writing-find-row");
  replaceRow.hidden = true;
  const {signal} = runtime.controller;

  function field(label, type) {
    const input = element("input");
    input.type = type;
    input.placeholder = label;
    input.setAttribute("aria-label", label);
    input.autocomplete = "off";
    input.spellcheck = false;
    input.maxLength = 500;
    return input;
  }
  function button(text, label, action) {
    const control = element("button", text);
    control.type = "button";
    control.setAttribute("aria-label", label);
    control.title = label;
    control.addEventListener("click", action, {signal});
    return control;
  }
  function step(amount) {
    state.notice.textContent = "";
    refreshWritingFind(runtime, state.index + amount, true, true);
  }
  const query = field("Find in draft", "search");
  const replacement = field("Replace with", "text");
  const count = element("span", "", "writing-find-count");
  count.setAttribute("aria-live", "polite");
  const notice = element("span", "", "writing-find-notice");
  notice.setAttribute("role", "status");
  const exactCase = button("Aa", "Match case", () => {
    state.exactCase = !state.exactCase;
    exactCase.setAttribute("aria-pressed", String(state.exactCase));
    state.notice.textContent = "";
    refreshWritingFind(runtime, null, true);
  });
  exactCase.setAttribute("aria-pressed", "false");
  const previous = button("↑", "Previous match (Shift+Enter)", () => step(-1));
  const next = button("↓", "Next match (Enter)", () => step(1));
  const expand = button("Replace", "Replace controls", () => {
    replaceRow.hidden = !replaceRow.hidden;
    expand.setAttribute("aria-expanded", String(!replaceRow.hidden));
    (replaceRow.hidden ? query : replacement).focus({preventScroll: true});
  });
  expand.setAttribute("aria-expanded", "false");
  const close = button("×", "Close find (Escape)", () => closeWritingFind(runtime));
  const replace = button("Replace", "Replace current match", () => runWritingReplace(runtime, false));
  const replaceAll = button("All", "Replace all matches", () => runWritingReplace(runtime, true));
  findRow.append(query, count, exactCase, previous, next, expand, close);
  replaceRow.append(replacement, replace, replaceAll);
  panel.append(findRow, replaceRow, notice);
  surface.append(overlay, panel);

  const listeners = new Set();
  function invalidate() {
    const notify = state.mode === "toolbar";
    closeWritingFind(runtime, false);
    if (notify) for (const callback of listeners) callback(false);
  }
  let frame = 0;
  function schedule(recheck = false) {
    if (!state.mode) return;
    state.recheck ||= recheck;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!state.mode) return;
      if (!writingFindSourceIsCurrent(runtime) || !runtime.root.isConnected) return invalidate();
      const recheck = state.recheck;
      state.recheck = false;
      if (recheck) {
        const snapshot = refreshWritingFind(runtime);
        if (state.mode === "toolbar") for (const callback of listeners) callback(snapshot);
      } else paintWritingFindMatch(runtime);
    });
  }
  const observer = new MutationObserver(() => schedule(true));
  const state = runtime.find = {
    panel, overlay, observer, query, replacement, count, notice, previous, next, expand, exactCaseButton: exactCase,
    replaceRow, replace, replaceAll, mode: null, exactCase: false, matches: [], index: 0,
  };
  const toolbar = runtime.compact ? null : writingFindToolbar(runtime, listeners);
  runtime.paper.ownerDocument.addEventListener("care-find-targets", event => {
    if (!runtime.root.isConnected || !writingFindSource(runtime) || runtime.clipboardDialog.open ||
        runtime.composing || runtime.composingFootnote || runtime.binder?.bookComposing || !Array.isArray(event.detail?.targets)) return;
    event.detail.targets.push({root: runtime.root, kind: "studio", main: !runtime.compact,
      open: ({replace} = {}) => openWritingFind(runtime, replace), toolbar});
  }, {signal});
  query.addEventListener("input", () => {
    notice.textContent = "";
    refreshWritingFind(runtime, null, true);
  }, {signal});
  runtime.a4.well.addEventListener("scroll", () => schedule(), {passive: true, signal});
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => schedule()) : null;
  resize?.observe(runtime.a4.well);
  window.addEventListener("keydown", event => {
    if (!runtime.root.isConnected || !writingFindSource(runtime) || event.isComposing || event.defaultPrevented) return;
    if (runtime.clipboardDialog.open || document.querySelector('[role="dialog"]')) return;
    if (writingFindShortcut(runtime, event)) return;
    if (!writingShortcutTarget(runtime, event)) return;
    if (!panel.hidden && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeWritingFind(runtime);
    } else if (!panel.hidden && event.key === "Enter") {
      if (event.composedPath().includes(query)) {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      } else if (event.composedPath().includes(replacement)) {
        event.preventDefault();
        runWritingReplace(runtime, false);
      }
    }
  }, {capture: true, signal});
  signal.addEventListener("abort", () => {
    invalidate();
    listeners.clear();
    resize?.disconnect();
    cancelAnimationFrame(frame);
  }, {once: true});
}

// A4 spacers are part of the editable flow, so WebKit paints the native
// selection through page margins and footnotes. Paint only authored text
// rectangles while retaining the browser's actual editable selection.
const writingSelectionWidget = "[contenteditable=false],[data-a4-break],[data-writing-footnote]";
const writingBookSelectionWidgets = `${writingSelectionWidget},[data-book-pagination-pages],[data-book-pagination-probe],button,[aria-hidden="true"]`;

function writingSelectionRects(paper, selection, viewport, widgets = writingSelectionWidget) {
  const doc = paper.ownerDocument;
  const walker = doc.createTreeWalker(paper, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!selection.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      if (node.matches(widgets)) return NodeFilter.FILTER_REJECT;
      if (node.parentNode === paper || node.parentElement?.matches?.("[data-book-section]")) {
        const bounds = node.getBoundingClientRect();
        if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_SKIP;
    },
  });
  const range = doc.createRange();
  const rects = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const start = node === selection.startContainer ? selection.startOffset : 0;
    const end = node === selection.endContainer ? selection.endOffset : node.length;
    if (!node.data.slice(start, end).trim()) continue;
    range.setStart(node, start);
    range.setEnd(node, end);
    for (const rect of range.getClientRects()) {
      const left = Math.max(rect.left, viewport.left);
      const top = Math.max(rect.top, viewport.top);
      const width = Math.min(rect.right, viewport.right) - left;
      const height = Math.min(rect.bottom, viewport.bottom) - top;
      if (width > 0 && height > 0) rects.push({left, top, width, height});
    }
  }
  return rects;
}

function installWritingSelection(runtime) {
  const {paper, a4, controller} = runtime;
  const {well, stage} = a4;
  const doc = paper.ownerDocument;
  const root = paper.getRootNode();
  const view = doc.defaultView;
  const {signal} = controller;
  const overlay = element("div", undefined, "writing-selection-overlay");
  overlay.setAttribute("aria-hidden", "true");
  stage.append(overlay);
  let frame = 0;
  let painted = null;

  function clear() {
    if (!painted) return;
    painted.classList.remove("writing-text-selection");
    painted = null;
    overlay.replaceChildren();
  }

  function paint() {
    const binder = runtime.binder;
    const book = binder?.bookOverviewId && !binder.reading.hidden;
    const source = book ? binder.readingText : paper;
    const host = book ? binder.reading : stage;
    if (!source.isConnected || (book ? !host.classList.contains("book-pagination-live") : !a4.active || stage.hidden)) return clear();
    const focused = book && (root.activeElement || doc.activeElement);
    if (focused?.closest?.("[data-footnote-note]")) return clear();
    const field = focused?.closest?.('[contenteditable="true"], [contenteditable="plaintext-only"]');
    let target = field && source.contains(field) ? field : source;
    let selection = writingSelectionRange(target);
    if (!selection && target !== source) {
      target = source;
      selection = writingSelectionRange(source);
    }
    if (!selection || selection.collapsed) return clear();
    const styled = book ? host : paper;
    if (painted && painted !== styled) clear();
    const rects = writingSelectionRects(target, selection, well.getBoundingClientRect(),
      book ? writingBookSelectionWidgets : writingSelectionWidget);
    // A selection can extend through a viewport containing only page space.
    if (!rects.length && !painted && (!book || target === source)) return;
    if (overlay.parentNode !== host) host.append(overlay);
    const origin = overlay.getBoundingClientRect();
    const scale = a4.scale || 1;
    const highlights = rects.map(rect => {
      const highlight = element("span");
      Object.assign(highlight.style, {
        left: `${(rect.left - origin.left) / scale}px`, top: `${(rect.top - origin.top) / scale}px`,
        width: `${rect.width / scale}px`, height: `${rect.height / scale}px`,
      });
      return highlight;
    });
    overlay.replaceChildren(...highlights);
    if (painted) return;
    painted = styled;
    styled.classList.add("writing-text-selection");
  }

  function schedule() {
    if (frame || (!a4.active && !painted && !runtime.binder?.bookOverviewId)) return;
    frame = view.requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  }
  runtime.scheduleWritingSelection = schedule;

  doc.addEventListener("selectionchange", schedule, {signal});
  if (root !== doc) root.addEventListener("selectionchange", schedule, {signal});
  well.addEventListener("pointermove", event => {
    if (event.buttons & 1) schedule();
  }, {passive: true, signal});
  well.addEventListener("pointerup", schedule, {signal});
  well.addEventListener("keyup", schedule, {signal});
  well.addEventListener("scroll", () => { if (painted) schedule(); }, {passive: true, signal});
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (painted) schedule(); }) : null;
  resize?.observe(well);
  const mutation = new MutationObserver(records => {
    if (painted && records.some(record => !overlay.contains(record.target))) schedule();
  });
  mutation.observe(well, {childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["style", "class", "hidden"]});
  signal.addEventListener("abort", () => {
    delete runtime.scheduleWritingSelection;
    resize?.disconnect();
    mutation.disconnect();
    view.cancelAnimationFrame(frame);
    clear();
    overlay.remove();
  }, {once: true});
}

// One Book outline for the navigator and its editable Contents page.
const binderBookHeadingSelector = "h1,h2,h3,h4,h5,h6";

function binderBookHeadingBlock(body, heading) {
  let block = heading;
  while (block?.parentElement && block.parentElement !== body) block = block.parentElement;
  return block?.parentElement === body ? block : null;
}

function binderBookOutlineRows(runtime) {
  const binder = runtime.binder;
  const book = binder?.bookOverviewId && !binder.reading.hidden && binder.contents.booksById.get(binder.bookOverviewId);
  if (!book) return null;
  const layout = {...binderBookLayout(book), ...binder.bookLayoutDraft};
  const rows = [];
  if (layout.title_page) rows.push({id: "title", label: layout.title_page_title, level: 1,
    section: "title", block: "", kind: "title"});
  if (layout.contents_page) rows.push({id: "contents", label: binder.bookFields?.contents?.textContent.trim() || layout.contents_title,
    level: 1, section: "contents", block: "", kind: "contents"});
  const byId = new Map(book.sections.map(section => [section.id, section]));
  const parentOf = section => section?.parent_section_id || section?.parent_part_id || null;
  const depthOf = section => {
    let depth = 0, parent = parentOf(section); const seen = new Set([section.id]);
    while (parent && byId.has(parent) && !seen.has(parent)) { seen.add(parent); depth++; parent = parentOf(byId.get(parent)); }
    return depth;
  };
  let chapterNumber = 0, partNumber = 0;
  for (const section of book.sections) {
    if (section.kind === "chapter") chapterNumber++;
    if (section.kind === "part") partNumber++;
    const depth = depthOf(section);
    const label = binder.bookTitles?.get(section.id)?.textContent.trim() || section.display_title || section.title ||
      (section.kind === "part" ? `Part ${partNumber}` : section.kind === "subheading" ? "Untitled heading" : "Untitled chapter");
    rows.push({id: section.id, label, level: depth + 1, parent_section_id: parentOf(section), structural_depth: depth,
      ...(section.kind === "chapter" ? {chapter_number: chapterNumber} : {}),
      ...(section.kind === "subheading" ? {heading_level: Math.max(1, Math.min(6, Number(section.heading_level) || 1))} : {}),
      section: section.id, block: "", kind: section.kind});
    const body = binder.bookBodies?.get(section.id);
    if (!body?.bookLoaded) continue;
    [...body.querySelectorAll(binderBookHeadingSelector)].forEach((heading, index) => {
      const block = binderBookHeadingBlock(body, heading);
      if (!block) return;
      if (!block.dataset.blockId) block.dataset.blockId = `book-${id()}`;
      const label = typeof writingHeadingLabel === "function" ? writingHeadingLabel(heading) : heading.textContent.trim();
      const headingLevel = Number(heading.localName.slice(1));
      rows.push({id: `${section.id}:${block.dataset.blockId}${block === heading ? "" : ":" + index}`, label: label || "Untitled heading", empty: !label,
        level: depth + headingLevel + 1, section: section.id, block: block.dataset.blockId,
        parent_section_id: section.id,
        kind: "heading", heading_level: headingLevel, heading_index: index});
    });
  }
  return rows;
}

function binderBookOutlineHeading(runtime, row) {
  const body = runtime.binder?.bookBodies?.get(row.section);
  if (!body?.bookLoaded || !row.block) return null;
  const headings = [...body.querySelectorAll(binderBookHeadingSelector)];
  const heading = headings[row.heading_index];
  if (heading && binderBookHeadingBlock(body, heading)?.dataset.blockId === row.block) return heading;
  return headings.find(node => binderBookHeadingBlock(body, node)?.dataset.blockId === row.block) || null;
}

function navigateBinderBookOutline(runtime, row) {
  const rows = binderBookOutlineRows(runtime);
  if (!rows || !rows.some(current => current.id === row.id)) return false;
  jumpToBinderBookPage(runtime, row.section, row.block);
  const heading = row.kind === "heading" && binderBookOutlineHeading(runtime, row);
  if (heading) {
    const body = runtime.binder.bookBodies.get(row.section);
    body.focus({preventScroll: true});
    const range = body.ownerDocument.createRange?.();
    const selection = body.getRootNode().getSelection?.() || body.ownerDocument.getSelection?.();
    if (range && selection) {
      range.selectNodeContents(heading); range.collapse(true);
      selection.removeAllRanges(); selection.addRange(range);
      runtime.binder.bookRange = range.cloneRange();
    }
    runtime.binder.activeBookBody = body;
    const well = runtime.a4.well;
    const top = well.scrollTop + heading.getBoundingClientRect().top - well.getBoundingClientRect().top - 22;
    well.scrollTo(0, Math.max(0, top));
  }
  return true;
}

function binderBookContentsEntrySelected(field) {
  if (!field.textContent.trim()) return true;
  const selection = field.getRootNode().getSelection?.() || field.ownerDocument.getSelection?.();
  if (!selection?.rangeCount) return false;
  const range = selection.getRangeAt(0);
  return !range.collapsed && field.contains(range.startContainer) && field.contains(range.endContainer) &&
    range.toString() === field.textContent;
}

function deleteBinderBookContentsEntry(runtime, row) {
  const binder = runtime.binder;
  const book = binder?.bookOverviewId && binder.contents.booksById.get(binder.bookOverviewId);
  if (!book || binder.locked || binder.bookComposing || binder.bookSaveError) return false;
  const section = book.sections.find(part => part.id === row.section);
  if (!section) return false;
  if (flushBinderBook(runtime, () => deleteBinderBookContentsEntry(runtime, row))) return true;
  if (row.kind !== "heading") {
    // The server detaches this page and keeps its full source in First drafts.
    // No edition or original draft is deleted by a Contents edit.
    binderBookAction(runtime, book.id, "book-remove-section", {section_id: section.id});
    return true;
  }
  const body = binder.bookBodies.get(section.id), heading = binderBookOutlineHeading(runtime, row);
  if (!heading || body.contentEditable !== "true") return false;
  const entries = binderBookOutlineRows(runtime).filter(entry => !["title", "contents"].includes(entry.kind));
  const position = entries.findIndex(entry => entry.id === row.id);
  const adjacent = entries[position + 1] || entries[position - 1];
  const adjacentHeading = adjacent?.kind === "heading" ? binderBookOutlineHeading(runtime, adjacent) : null;
  body.focus({preventScroll: true});
  const range = body.ownerDocument.createRange?.();
  const selection = body.getRootNode().getSelection?.() || body.ownerDocument.getSelection?.();
  if (range && selection) {
    range.selectNode(heading);
    selection.removeAllRanges(); selection.addRange(range);
    // A native edit preserves Undo for the removed heading. The range contains
    // that node only; writing before and after it stays in the chapter.
    body.ownerDocument.execCommand?.("delete", false);
  }
  if (body.contains(heading)) heading.remove();
  if (!body.childNodes.length) body.innerHTML = "<p><br></p>";
  binder.activeBookBody = body;
  let caret = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (selection && (!caret || !body.contains(caret.startContainer) || !body.contains(caret.endContainer))) {
    caret = body.ownerDocument.createRange(); caret.selectNodeContents(body); caret.collapse(true);
    selection.removeAllRanges(); selection.addRange(caret);
  }
  binder.bookRange = caret?.cloneRange() || null;
  markBinderBookChanged(runtime, body);
  refreshBinderBookContents(runtime, true);
  const next = binderBookOutlineRows(runtime).find(entry => adjacentHeading ?
    entry.kind === "heading" && binderBookOutlineHeading(runtime, entry) === adjacentHeading : entry.id === adjacent?.id);
  binder.bookFocusAfterPaint = {section: next?.section || section.id, block: next?.block || "",
    headingIndex: next?.heading_index, contents: true, collapse: true};
  focusBinderBookOutline(runtime);
  if (typeof paintOutline === "function") paintOutline(runtime);
  return true;
}

// Chapter citations use the same marker, scholarly text, and saved anchors as a draft.
function binderBookCitationContext(runtime, sectionId = "") {
  const binder = runtime.binder;
  const book = binder?.bookOverviewId && !binder.reading.hidden && binder.contents.booksById.get(binder.bookOverviewId);
  const identity = sectionId || binder?.activeBookBody?.dataset.bookSection || "";
  const section = book?.sections.find(part => part.id === identity && part.available);
  const body = section && binder.bookBodies?.get(section.id);
  return book && section && body?.bookLoaded ? {book, section, body} : null;
}

function binderBookCitationFields(context) {
  return {studio_book_id: context.book.id, studio_book_revision: context.book.revision,
    ...(context.book.shared ? {studio_book_scope: context.book._remote_scope} : {}),
    studio_section_id: context.section.id, studio_scan_scope: "chapter",
    studio_document_revisions: {[context.section.document_id]: context.section.revision}};
}

function binderBookCitationEditor(runtime, sectionId = "") {
  const context = binderBookCitationContext(runtime, sectionId);
  const state = context && runtime.binder.bookCitations?.get(context.section.id);
  if (!state) return null;
  const proxy = state.editor;
  proxy.references = state.references.filter(reference => !state.removed.has(reference.id));
  proxy.revision = context.section.revision;
  const mode = runtime.footnotes?.dataset.mode || "citation";
  if (proxy.footnotes.dataset.mode !== mode) proxy.footnotes.dataset.mode = mode;
  return proxy;
}

function openBinderBookCitation(runtime, sectionId, referenceId) {
  const context = binderBookCitationContext(runtime, sectionId);
  const editor = binderBookCitationEditor(runtime, sectionId);
  if (!context || !editor?.references.some(reference => reference.id === referenceId && reference.target.kind !== "manual")) return;
  const bookId = context.book.id, scope = context.book._remote_scope, documentId = context.section.document_id;
  runtime.binder.activeBookBody = context.body;
  const perform = () => {
    const saved = binderBookCitationContext(runtime, sectionId);
    const references = saved && binderBookCitationEditor(runtime, sectionId)?.references;
    if (saved?.book.id === bookId && saved.book._remote_scope === scope &&
        saved.section.document_id === documentId && references?.some(reference => reference.id === referenceId)) {
      send(runtime, "axiom-footnote", {reference_id: referenceId, ...binderBookCitationFields(saved)});
    }
  };
  if (!flushBinderBook(runtime, perform)) perform();
}

function binderBookPrintedFootnote(runtime, sectionId, referenceId) {
  const binder = runtime.binder;
  // Physical footnotes are clones outside each editable source body. Their
  // section identity matters: copied chapters can retain the same reference ID.
  const printed = [...(binder.readingText?.querySelectorAll("[data-book-pagination-section]") || [])]
    .find(row => row.dataset.bookPaginationSection === sectionId && row.dataset.footnoteId === referenceId &&
      row.closest("[data-book-pagination-pages]"));
  if (printed) return printed;
  if (binder.reading.classList?.contains("book-pagination-live")) return null;
  const editor = binderBookCitationEditor(runtime, sectionId);
  return !editor?.footnotes.hidden && [...(editor?.footnoteList.children || [])]
    .find(row => row.dataset.footnoteId === referenceId) || null;
}

function revealBinderBookFootnote(runtime) {
  const binder = runtime.binder, request = binder.bookFootnoteJump;
  if (!request) return false;
  const context = binderBookCitationContext(runtime, request.sectionId);
  if (!context || context.book.id !== request.bookId || context.book._remote_scope !== request.scope ||
      context.section.document_id !== request.documentId) {
    binder.bookFootnoteJump = null; return false;
  }
  const row = binderBookPrintedFootnote(runtime, request.sectionId, request.referenceId);
  if (!row) return false;
  binder.bookFootnoteJump = null;
  const target = row.querySelector("[data-open-printed-footnote]") || row.querySelector("[data-footnote-note]") || row;
  const well = runtime.a4?.well;
  if (well?.getBoundingClientRect) {
    const top = Math.max(0, well.scrollTop + row.getBoundingClientRect().top - well.getBoundingClientRect().top - 32);
    if (well.scrollTo) well.scrollTo(0, top); else well.scrollTop = top;
  } else row.scrollIntoView?.({block: "center", inline: "nearest", behavior: "auto"});
  target.focus?.({preventScroll: true});
  return true;
}

function jumpToBinderBookFootnote(runtime, sectionId, referenceId) {
  const context = binderBookCitationContext(runtime, sectionId);
  if (!context || !binderBookCitationEditor(runtime, sectionId)?.references.some(reference => reference.id === referenceId)) return;
  runtime.binder.activeBookBody = context.body;
  runtime.binder.bookFootnoteJump = {bookId: context.book.id, scope: context.book._remote_scope,
    documentId: context.section.document_id, sectionId, referenceId};
  if (!revealBinderBookFootnote(runtime) && typeof refreshBookPagination === "function") refreshBookPagination(runtime);
}

function binderBookFootnoteSelected(node) {
  const root = node.getRootNode?.(), doc = node.ownerDocument;
  const selection = root?.getSelection?.() || doc?.getSelection?.() || doc?.defaultView?.getSelection?.();
  if (!selection || selection.isCollapsed !== false) return false;
  if (node.contains(selection.anchorNode) || node.contains(selection.focusNode)) return true;
  try { return Boolean(selection.rangeCount && selection.getRangeAt(0).intersectsNode(node)); }
  catch { return false; }
}

function handleBinderBookFootnoteEvent(runtime, event) {
  const target = event.target?.closest ? event.target : event.target?.parentElement;
  const printed = target?.closest("[data-open-printed-footnote]");
  const marker = target?.closest("[data-writing-footnote]");
  if (!printed && !marker) return false;
  const node = printed || marker;
  const source = node.closest("[data-book-pagination-section], [data-book-citation-section], [data-book-section]");
  const sectionId = source?.dataset.bookPaginationSection || source?.dataset.bookCitationSection || source?.dataset.bookSection;
  if (!sectionId) return false;
  // Claim stale Book nodes too, so they can never fall through to the hidden
  // standalone draft's footnote handlers.
  const context = binderBookCitationContext(runtime, sectionId);
  if (!context || node.closest("[data-book-pagination-probe]")) return true;
  const editor = binderBookCitationEditor(runtime, sectionId);
  const referenceId = printed?.dataset.openPrintedFootnote || marker?.dataset.writingFootnote;
  const reference = editor?.references.find(reference => reference.id === referenceId);
  if (!reference || source.dataset.bookSection && source !== context.body ||
      source.dataset.bookCitationSection && source !== editor.footnotes ||
      source.dataset.bookPaginationSection && (!node.closest("[data-book-pagination-pages]") ||
        !runtime.binder.readingText?.contains(source))) return true;
  if (event.type === "keydown" && !["Enter", " "].includes(event.key)) {
    return !(event.key === "Escape" || (event.metaKey || event.ctrlKey) && String(event.key).toLowerCase() === "s");
  }
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
      target.closest("[data-footnote-note], input, textarea, select") ||
      event.type === "click" && (event.detail > 1 || binderBookFootnoteSelected(node))) return true;
  event.preventDefault(); event.stopPropagation();
  if (printed || reference.target.kind !== "manual" && (event.metaKey || event.ctrlKey)) openBinderBookCitation(runtime, sectionId, referenceId);
  else jumpToBinderBookFootnote(runtime, sectionId, referenceId);
  return true;
}

function paintBinderBookFootnoteNavigation(editor) {
  for (const marker of editor.paper.querySelectorAll("[data-writing-footnote]")) {
    marker.tabIndex = -1;
    marker.removeAttribute("role");
    marker.setAttribute("aria-label", `Go to footnote ${marker.dataset.footnoteNumber}`);
    marker.title = "Go to footnote · ⌘-click to open reference · Option-drag to move";
  }
}

function paintBinderBookReferences(runtime) {
  const binder = runtime.binder;
  if (!binder?.bookOverviewId || binder.reading.hidden) return false;
  const context = binderBookCitationContext(runtime);
  const editor = context && binderBookCitationEditor(runtime, context.section.id);
  const references = editor?.references || [];
  const signature = JSON.stringify(["book", binder.bookOverviewId, context?.section.id, references]);
  if (signature === runtime.referenceSignature) return true;
  runtime.referenceSignature = signature;
  runtime.refCount.textContent = references.length ? "(" + references.length + ")" : "";
  runtime.sharedReferenceCards = null;
  const cards = references.map(reference => {
    const {card, actions, target} = resultCard(reference);
    actions.append(makeButton("Read beside draft", () => openBinderBookCitation(runtime, context.section.id, reference.id)),
      makeButton("Go to passage", () => jumpToBinderBookPage(runtime, context.section.id, reference.block_id)));
    if (reference.note) card.append(element("p", reference.note, "reference-location"));
    card.append(citationDetails(target));
    return card;
  });
  runtime.referenceList.replaceChildren(...(cards.length ? cards : [element("p", context ?
    "Axioms and source passages linked in this chapter will appear here." : "Select a chapter to see its references.", "empty-results")]));
  return true;
}

function observeBinderBookCitationMode(runtime) {
  const binder = runtime.binder;
  if (binder.bookCitationModeObserver || typeof MutationObserver !== "function" || !runtime.footnotes) return;
  const observer = new MutationObserver(() => {
    for (const [sectionId] of binder.bookCitations || []) {
      const editor = binderBookCitationEditor(runtime, sectionId);
      if (editor) { paintFootnotes(editor); paintBinderBookFootnoteNavigation(editor); }
    }
  });
  observer.observe(runtime.footnotes, {attributes: true, attributeFilter: ["data-mode"]});
  binder.bookCitationModeObserver = observer;
  runtime.controller?.signal.addEventListener("abort", () => observer.disconnect(), {once: true});
}

function installBinderBookCitationEvents(runtime, sectionId, body, footnotes) {
  const open = event => handleBinderBookFootnoteEvent(runtime, event);
  for (const node of [body, footnotes]) {
    node.addEventListener("click", open, {capture: true});
    node.addEventListener("keydown", open, {capture: true});
  }
  footnotes.addEventListener("keydown", event => {
    if (["Backspace", "Delete"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
    }
  }, {capture: true});
  body.addEventListener("input", () => {
    const state = runtime.binder.bookCitations?.get(sectionId);
    if (!state) return;
    const present = new Set([...body.querySelectorAll("[data-writing-footnote]")].map(marker => marker.dataset.writingFootnote));
    const painted = new Set(state.editor.paintedFootnotes || []);
    const cancelled = new Set();
    for (const reference of state.references) {
      if (present.has(reference.id)) state.removed.delete(reference.id);
      else if (painted.has(reference.id)) {
        if (state.restored?.delete(reference.id)) {
          cancelled.add(reference.id);
          const submitted = runtime.binder.bookSent?.edits?.find(edit => edit.id === sectionId)?.restored_footnotes || [];
          if (state.savedIds?.has(reference.id) || submitted.includes(reference.id)) state.removed.add(reference.id);
          else state.removed.delete(reference.id);
        } else state.removed.add(reference.id);
      }
    }
    if (cancelled.size) state.references = state.references.filter(reference => !cancelled.has(reference.id));
  }, {capture: true});
  body.addEventListener("focusin", () => {
    runtime.binder.activeBookBody = body;
    paintBinderBookReferences(runtime);
  });
}

function paintBinderBookCitations(runtime, book, section, saved, body, sheet) {
  const binder = runtime.binder;
  binder.bookCitations ||= new Map();
  let state = binder.bookCitations.get(section.id);
  if (state?.editor.paper !== body) {
    state?.editor.footnotes.remove();
    const footnotes = element("aside", undefined, "draft-footnotes binder-book-footnotes");
    footnotes.dataset.bookCitationSection = section.id;
    footnotes.setAttribute("aria-label", `Footnotes for ${section.title}`);
    footnotes.hidden = true;
    const list = element("ol"); footnotes.append(list); sheet.append(footnotes);
    const editor = Object.assign(Object.create(runtime), {paper: body, docId: section.document_id,
      revision: section.revision, references: [], footnotes, footnoteList: list, footnoteModeButton: null,
      footnoteNotes: new Map(), editorReadOnly: true, bookCitationOwner: runtime, bookCitationSectionId: section.id});
    state = {editor, references: [], removed: new Set(), restored: new Set(), savedIds: new Set(), sourceRevision: 0};
    binder.bookCitations.set(section.id, state);
    installBinderBookCitationEvents(runtime, section.id, body, footnotes);
  }
  if (body.nextElementSibling !== state.editor.footnotes && typeof body.after === "function") body.after(state.editor.footnotes);
  if (Array.isArray(saved?.references) && saved.revision >= state.sourceRevision) {
    state.restored ||= new Set();
    state.savedIds = new Set(saved.references.map(reference => reference.id));
    for (const identity of state.restored) if (state.savedIds.has(identity)) state.restored.delete(identity);
    const provisional = state.references.filter(reference => state.restored.has(reference.id));
    state.references = [...saved.references, ...provisional];
    state.sourceRevision = saved.revision;
    const savedIds = new Set(state.references.map(reference => reference.id));
    for (const identity of state.removed) if (!savedIds.has(identity)) state.removed.delete(identity);
  }
  const editor = binderBookCitationEditor(runtime, section.id);
  if (editor) { paintFootnotes(editor); paintBinderBookFootnoteNavigation(editor); }
  observeBinderBookCitationMode(runtime);
  if (binder.activeBookBody === body) paintBinderBookReferences(runtime);
}

function removeBinderBookCitations(runtime, sectionId) {
  const state = runtime.binder?.bookCitations?.get(sectionId);
  if (!state) return;
  const pending = new Set(state.restored || []);
  state.references = state.references.filter(reference => !pending.has(reference.id));
  state.restored?.clear();
  for (const reference of state.references) state.removed.add(reference.id);
}

function restoreBinderBookCitations(runtime, sectionId, references, removed = []) {
  const state = runtime.binder?.bookCitations?.get(sectionId);
  if (!state) return;
  state.references = references.map(reference => ({...reference}));
  state.removed = new Set(removed);
  state.savedIds ||= new Set();
  state.restored = new Set(state.references.filter(reference => !state.removed.has(reference.id) &&
    !state.savedIds.has(reference.id)).map(reference => reference.id));
  state.editor.references = state.references.filter(reference => !state.removed.has(reference.id));
  state.editor.footnoteSignature = null;
}

function captureBinderBookCitations(runtime, section, body) {
  const editor = binderBookCitationEditor(runtime, section.id);
  const positions = {};
  if (editor) footnotePositions(editor, null, positions, {compareSaved: false});
  const clone = body.cloneNode(true);
  if (typeof stripWritingA4Layout === "function") stripWritingA4Layout(clone);
  for (const marker of clone.querySelectorAll("[data-writing-footnote]")) marker.remove();
  const removed = runtime.binder.bookCitations?.get(section.id)?.removed;
  const restored = runtime.binder.bookCitations?.get(section.id)?.restored;
  return {html: clone.innerHTML, ...(Object.keys(positions).length ? {footnote_positions: positions} : {}),
    ...(editor?.footnoteNotes?.size ? {footnote_notes: Object.fromEntries(editor.footnoteNotes)} : {}),
    ...(removed?.size ? {removed_footnotes: [...removed]} : {}),
    ...(restored?.size ? {restored_footnotes: [...restored]} : {})};
}

// The keyboard command stays inside the focused editing host. WebKit can
// collapse a range that crosses from a plain-text title into the rich body.
function selectBinderBookEditable(runtime, target) {
  const binder = runtime.binder;
  const field = target?.closest?.("[contenteditable]");
  if (!field?.isConnected || binder.locked || binder.bookComposing ||
      !["true", "plaintext-only"].includes(field.contentEditable) ||
      !binder.readingText.contains(field) || field.matches?.("[data-footnote-note]")) return false;
  const range = selectWritingEditableContents(runtime, field);
  if (!range) return false;
  clearBinderBookChapterSelection(runtime);
  binder.chapterSelectionTombstone = null;
  binder.bookClipboardField = field;
  binder.bookClipboardRange = range.cloneRange();
  binder.activeBookBody = field.dataset.bookSection ? field : null;
  binder.bookRange = binder.activeBookBody ? range.cloneRange() : null;
  binder.bookRangeReversed = false;
  return true;
}

// The explicit toolbar action can include both fields. Keep its exact bounded
// chapter intent for native Copy/Cut rather than falling back to the Book.
function binderBookChapterContext(runtime, target = null) {
  const binder = runtime.binder;
  const book = binder?.bookOverviewId && !binder.reading.hidden && binder.contents.booksById.get(binder.bookOverviewId);
  if (!book) return null;
  const doc = binder.reading.ownerDocument || runtime.paper?.ownerDocument;
  const active = target || binder.reading.getRootNode().activeElement || doc?.activeElement;
  const field = active?.closest?.("[data-book-section], [data-book-section-title]");
  const identity = field?.dataset.bookSection || field?.dataset.bookSectionTitle;
  const section = identity && book.sections.find(part => part.id === identity && ["chapter", "subheading"].includes(part.kind) && part.available);
  const body = section && binder.bookBodies?.get(section.id), title = section && binder.bookTitles?.get(section.id);
  const sheet = section && binder.bookPages?.get(section.id);
  if (!body?.isConnected || !title?.isConnected || !sheet?.contains(body) || !sheet.contains(title) ||
      body.contentEditable !== "true" || !["true", "plaintext-only"].includes(title.contentEditable)) return null;
  return {book, section, body, title, sheet};
}

function clearBinderBookChapterSelection(runtime) {
  if (runtime.binder) {
    const selected = runtime.binder.chapterSelection;
    if (selected) runtime.binder.chapterSelectionTombstone = selected;
    runtime.binder.chapterSelection = null;
  }
}

function binderBookCrossHostSelection(runtime) {
  const binder = runtime.binder;
  if (!binder?.bookOverviewId || binder.reading.hidden) return false;
  const selection = selectionFor(binder.reading);
  if (!selection || selection.isCollapsed) return false;
  const field = node => (node?.nodeType === 1 ? node : node?.parentElement)
    ?.closest?.("[data-book-section], [data-book-section-title]");
  const range = typeof writingSelectionRange === "function" && writingSelectionRange(binder.reading);
  const start = field(range?.startContainer || selection.anchorNode);
  const end = field(range?.endContainer || selection.focusNode);
  if (start && end && start !== end) return true;
  const old = binder.chapterSelectionTombstone;
  return Boolean(old && selection === old.selection &&
    ["anchorNode", "anchorOffset", "focusNode", "focusOffset"].every(key => selection[key] === old[key]));
}

function selectBinderBookChapter(runtime, target = null) {
  const context = binderBookChapterContext(runtime, target);
  if (!context || runtime.binder.locked || runtime.binder.bookComposing) return false;
  const {body, title, sheet} = context, doc = body.ownerDocument;
  const well = runtime.a4?.well;
  const viewport = well && {top: well.scrollTop, left: well.scrollLeft};
  body.focus({preventScroll: true});
  const range = doc.createRange();
  range.setStart(title, 0); range.setEnd(body, body.childNodes.length);
  const selection = selectionFor(sheet);
  if (!selection) return false;
  try {
    if (selection.setBaseAndExtent) selection.setBaseAndExtent(title, 0, body, body.childNodes.length);
    else { selection.removeAllRanges(); selection.addRange(range); }
  } catch {
    try { selection.removeAllRanges(); selection.addRange(range); } catch { return false; }
  }
  if (selection.isCollapsed === true) return false;
  runtime.binder.activeBookBody = body;
  // A cross-editable chapter range is not an in-body axiom selection. Never
  // leave an older paragraph/caret as the target of a subsequent link action.
  runtime.binder.bookRange = null;
  runtime.binder.bookClipboardRange = null;
  runtime.binder.chapterSelection = {...context, range: range.cloneRange(), selection,
    titleText: title.textContent || "", bodyHTML: body.innerHTML,
    anchorNode: selection.anchorNode, anchorOffset: selection.anchorOffset,
    focusNode: selection.focusNode, focusOffset: selection.focusOffset};
  runtime.binder.chapterSelectionTombstone = null;
  if (well) { well.scrollTop = viewport.top; well.scrollLeft = viewport.left; }
  return true;
}

function currentBinderBookChapterSelection(runtime) {
  const binder = runtime.binder, selected = binder?.chapterSelection;
  if (!selected) return null;
  const book = binder.bookOverviewId === selected.book.id && !binder.reading.hidden &&
    binder.contents.booksById.get(binder.bookOverviewId);
  const selection = selectionFor(selected.sheet);
  if (!book || !book.sections.some(part => part.id === selected.section.id && part.document_id === selected.section.document_id) ||
      binder.bookBodies?.get(selected.section.id) !== selected.body || binder.bookTitles?.get(selected.section.id) !== selected.title ||
      !selected.body.isConnected || !selected.title.isConnected || selected.body.innerHTML !== selected.bodyHTML ||
      (selected.title.textContent || "") !== selected.titleText || selection !== selected.selection || selection.isCollapsed === true ||
      ["anchorNode", "anchorOffset", "focusNode", "focusOffset"].some(key => selection[key] !== selected[key])) {
    clearBinderBookChapterSelection(runtime); return null;
  }
  return selected;
}

function binderBookChapterClipboard(runtime, selected) {
  const bodyRange = selected.body.ownerDocument.createRange();
  bodyRange.selectNodeContents(selected.body);
  const editor = typeof binderBookCitationEditor === "function" && binderBookCitationEditor(runtime, selected.section.id);
  const source = editor || Object.assign(Object.create(runtime), {
    paper: selected.body, docId: selected.section.document_id, references: [], footnoteNotes: new Map(),
  });
  const copied = writingClipboardContent(source, bodyRange);
  const heading = selected.titleText ? `<h2>${writingClipboardEscape(selected.titleText)}</h2>` : "";
  const text = [selected.titleText, copied.text].filter(Boolean).join("\n\n");
  const packet = {...copied.packet, html: heading + copied.packet.html, text};
  const portable = copied.html.replace(/\sdata-care-studio-fragment="[^"]*"/g, "");
  let attribute = "";
  if (packet.slots.length) {
    const token = id();
    writingFragmentCache.set(token, packet);
    while (writingFragmentCache.size > 10) writingFragmentCache.delete(writingFragmentCache.keys().next().value);
    try { sessionStorage.setItem("care-studio-fragment-clipboard-v1", JSON.stringify({token, packet})); } catch {}
    attribute = ` data-care-studio-fragment="${writingClipboardEscape(token)}"`;
  }
  return {packet, text, html: `<div${attribute}>${heading}${portable}</div>`};
}

function binderBookChapterCanChange(runtime, selected) {
  return currentBinderBookChapterSelection(runtime) === selected && !runtime.pending && !runtime.navigationLocked &&
    !runtime.binder.locked && !runtime.binder.bookComposing && selected.body.contentEditable === "true" &&
    ["true", "plaintext-only"].includes(selected.title.contentEditable);
}

function replaceBinderBookChapterSelection(runtime, selected, text = "") {
  if (!binderBookChapterCanChange(runtime, selected)) return false;
  const state = runtime.binder.bookCitations?.get(selected.section.id);
  const before = {titleText: selected.title.textContent || "", bodyHTML: selected.body.innerHTML,
    references: (state?.references || []).map(reference => ({...reference})), removed: [...(state?.removed || [])]};
  if (typeof removeBinderBookCitations === "function") removeBinderBookCitations(runtime, selected.section.id);
  clearBinderBookChapterSelection(runtime);
  runtime.binder.chapterSelectionTombstone = null;
  selected.title.textContent = "Untitled chapter";
  const paragraph = selected.body.ownerDocument.createElement("p");
  if (text) paragraph.textContent = text.replace(/\r\n?/g, "\n");
  else paragraph.append(selected.body.ownerDocument.createElement("br"));
  selected.body.replaceChildren(paragraph);
  markBinderBookChanged(runtime, selected.body);
  runtime.binder.chapterHistory = {bookId: selected.book.id, sectionId: selected.section.id,
    before, after: {titleText: selected.title.textContent, bodyHTML: selected.body.innerHTML}, applied: true};
  const caret = selected.body.ownerDocument.createRange();
  caret.selectNodeContents(paragraph); caret.collapse(false);
  restoreSelection(Object.assign(Object.create(runtime), {paper: selected.body}), caret);
  runtime.binder.bookRange = caret.cloneRange();
  return true;
}

function nativeBinderBookChapterClipboard(runtime, event, cut = false) {
  if (!binderBookChapterContext(runtime, event.composedPath?.()[0] || event.target)) return false;
  const selected = currentBinderBookChapterSelection(runtime);
  if (!event.clipboardData || event.defaultPrevented) return false;
  if (!selected) {
    if (!cut || !binderBookCrossHostSelection(runtime)) return false;
    event.preventDefault();
    status(runtime, "Select the chapter again before cutting its title and text.", true); return true;
  }
  event.preventDefault();
  if (cut && !binderBookChapterCanChange(runtime, selected)) {
    status(runtime, "Wait for the chapter save, then cut again.", true); return true;
  }
  try {
    const copied = binderBookChapterClipboard(runtime, selected);
    event.clipboardData.setData("text/plain", copied.text);
    event.clipboardData.setData("text/html", copied.html);
    if (copied.packet.slots.length) event.clipboardData.setData(studioFragmentMime, JSON.stringify(copied.packet));
  } catch {
    status(runtime, "CARE could not copy the chapter. Its text is still here.", true); return true;
  }
  if (cut) replaceBinderBookChapterSelection(runtime, selected);
  return true;
}

async function copyBinderBookChapterSelection(runtime) {
  const selected = currentBinderBookChapterSelection(runtime);
  if (!selected) return false;
  try {
    const copied = binderBookChapterClipboard(runtime, selected);
    if (typeof navigator.clipboard.write === "function" && typeof ClipboardItem === "function") {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([copied.text], {type: "text/plain"}),
        "text/html": new Blob([copied.html], {type: "text/html"}),
      })]);
    } else await navigator.clipboard.writeText(copied.text);
  } catch { status(runtime, "Press Copy with the chapter selected to copy it.", true); }
  return true;
}

async function pasteBinderBookChapterSelection(runtime, providedText = null) {
  const selected = currentBinderBookChapterSelection(runtime);
  if (!selected) {
    if (!binderBookCrossHostSelection(runtime)) return false;
    status(runtime, "Select the chapter again before replacing its title and text.", true); return true;
  }
  try {
    const text = providedText == null ? await readWritingPlainClipboard(runtime) : providedText;
    if (typeof text === "string" && text && !replaceBinderBookChapterSelection(runtime, selected, text)) {
      status(runtime, "The chapter changed. Select the text again before pasting.", true);
    }
  } catch { status(runtime, "Press Paste with the chapter text selected.", true); }
  return true;
}

function binderBookChapterHistoryCommand(runtime, command) {
  if (!["undo", "redo"].includes(command)) return false;
  const binder = runtime.binder, history = binder?.chapterHistory;
  if (!history || history.bookId !== binder.bookOverviewId || binder.reading.hidden ||
      (command === "undo") !== history.applied) return false;
  const body = binder.bookBodies?.get(history.sectionId), title = binder.bookTitles?.get(history.sectionId);
  const expected = history.applied ? history.after : history.before;
  if (!body?.isConnected || !title?.isConnected || body.innerHTML !== expected.bodyHTML || title.textContent !== expected.titleText) {
    binder.chapterHistory = null; return false;
  }
  if (runtime.pending || runtime.navigationLocked || binder.locked || binder.bookComposing) {
    status(runtime, "Wait for the chapter save, then try again.", true); return true;
  }
  const active = binderBookChapterContext(runtime);
  if (active && active.section.id !== history.sectionId) return false;
  const next = command === "undo" ? history.before : history.after;
  clearBinderBookChapterSelection(runtime); binder.chapterSelectionTombstone = null;
  title.textContent = next.titleText; body.innerHTML = next.bodyHTML;
  if (command === "undo" && typeof restoreBinderBookCitations === "function") {
    restoreBinderBookCitations(runtime, history.sectionId, history.before.references, history.before.removed);
  } else if (command === "redo" && typeof removeBinderBookCitations === "function") {
    removeBinderBookCitations(runtime, history.sectionId);
  }
  history.applied = command === "redo";
  binder.activeBookBody = body;
  markBinderBookChanged(runtime, body);
  next.titleText = title.textContent; next.bodyHTML = body.innerHTML;
  const range = body.ownerDocument.createRange(); range.selectNodeContents(body); range.collapse(false);
  restoreSelection(Object.assign(Object.create(runtime), {paper: body}), range);
  binder.bookRange = range.cloneRange();
  return true;
}

function installBinderBookChapterSelection(runtime) {
  const doc = runtime.paper.ownerDocument, view = doc.defaultView, signal = runtime.controller.signal;
  const clipboardControl = target => target?.closest?.('[data-action="copy"], [data-action="paste"], [data-action="paste-match"], [data-file-command="copy"], [data-file-command="paste"], [data-file-command="paste-match"]');
  const clear = () => clearBinderBookChapterSelection(runtime);
  const historyAtTarget = (event, command) => {
    const context = binderBookChapterContext(runtime, event.composedPath?.()[0] || event.target);
    if (context && typeof binderBookQuoteHistoryCommand === "function" && binderBookQuoteHistoryCommand(runtime, command)) return true;
    return context?.section.id === runtime.binder?.chapterHistory?.sectionId && binderBookChapterHistoryCommand(runtime, command);
  };
  doc.addEventListener("pointerdown", event => { if (!clipboardControl(event.composedPath?.()[0] || event.target)) clear(); }, {capture: true, signal});
  doc.addEventListener("keydown", event => {
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Escape"].includes(event.key)) clear();
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key?.toLowerCase() === "z" &&
        historyAtTarget(event, event.shiftKey ? "redo" : "undo")) event.preventDefault();
  }, {capture: true, signal});
  doc.addEventListener("selectionchange", () => { if (runtime.binder?.chapterSelection) currentBinderBookChapterSelection(runtime); }, {signal});
  doc.addEventListener("input", event => {
    clear();
    const field = runtime.binder?.bookClipboardField;
    if (field?.contains(event.composedPath?.()[0] || event.target)) writingExplicitSelections.delete(field);
    if (event.target?.closest?.("[data-book-section], [data-book-section-title]") && runtime.binder) runtime.binder.chapterHistory = null;
  }, {capture: true, signal});
  doc.addEventListener("beforeinput", event => {
    if (!binderBookChapterContext(runtime, event.composedPath?.()[0] || event.target)) return;
    if (["historyUndo", "historyRedo"].includes(event.inputType) &&
        historyAtTarget(event, event.inputType === "historyUndo" ? "undo" : "redo")) {
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    const selected = currentBinderBookChapterSelection(runtime);
    if (!selected && !binderBookCrossHostSelection(runtime)) return;
    if (!/^(insert|delete)/.test(event.inputType || "")) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (!selected) { status(runtime, "Select the chapter again before replacing its title and text.", true); return; }
    if (["insertText", "insertCompositionText", "insertParagraph", "insertLineBreak"].includes(event.inputType) || /^delete/.test(event.inputType)) {
      const text = /^delete/.test(event.inputType) ? "" : event.data || (["insertParagraph", "insertLineBreak"].includes(event.inputType) ? "\n" : "");
      if (!replaceBinderBookChapterSelection(runtime, selected, text)) status(runtime, "Wait for the chapter save, then try again.", true);
    }
  }, {capture: true, signal});
  doc.addEventListener("focusin", event => {
    const selected = runtime.binder?.chapterSelection, target = event.composedPath?.()[0] || event.target;
    if (selected && !selected.title.contains(target) && !selected.body.contains(target) && !clipboardControl(target)) clear();
  }, {signal});
  // Native cross-host paste must not let WebKit choose another editing root.
  doc.addEventListener("paste", event => {
    const context = binderBookChapterContext(runtime, event.composedPath?.()[0] || event.target);
    if (!context) return;
    if (typeof pasteBinderBookSourceQuote === "function" && pasteBinderBookSourceQuote(runtime, context.body, event)) {
      event.stopImmediatePropagation(); return;
    }
    if (!event.clipboardData || !currentBinderBookChapterSelection(runtime) && !binderBookCrossHostSelection(runtime)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    void pasteBinderBookChapterSelection(runtime, event.clipboardData.getData("text/plain"));
  }, {capture: true, signal});
  view?.addEventListener("blur", clear, {signal});
  view?.addEventListener("care-workspace-before-navigation", clear, {signal});
  signal.addEventListener("abort", clear, {once: true});
}

// Keep a Book citation attached to the chapter and words chosen at the click.
function binderBookLinkSelection(runtime) {
  const context = binderBookSearchContext(runtime);
  if (!context?.section?.available || !context.body?.bookLoaded || !context.range || context.range.collapsed) return null;
  const editing = Object.assign(Object.create(runtime), {paper: context.body, range: context.range});
  const passage = passageSelection(editing, context.range);
  return passage ? {context, passage} : null;
}

function binderBookLinkTexts(body) {
  return new Map([...body.children].filter(block => block.dataset.blockId)
    .map(block => [block.dataset.blockId, writingSharedBlockText(block, false)]));
}

function binderBookSourceFields(runtime, sectionId) {
  const binder = runtime.binder;
  const book = binder?.bookOverviewId && !binder.reading.hidden && binder.contents.booksById.get(binder.bookOverviewId);
  const section = book?.sections.find(part => part.id === sectionId && part.available);
  return section ? {studio_book_id: book.id, studio_book_revision: book.revision,
    ...(book.shared ? {studio_book_scope: book._remote_scope} : {}),
    studio_section_id: section.id, studio_scan_scope: "passage", studio_document_revisions: {[section.document_id]: section.revision}} : null;
}

function linkBinderBookSelection(runtime, target) {
  const selected = binderBookLinkSelection(runtime);
  if (!selected) return;
  const {context, passage} = selected;
  const chosen = {bookId: context.book.id, sectionId: context.section.id, documentId: context.section.document_id,
    before: binderBookLinkTexts(context.body), extra: {
      item_id: target.item_id || "", target_key: target.target_key || "", block_id: passage.blockId,
      ...(target.history_item_id ? {history_item_id: target.history_item_id, work_id: target.work_id || "",
        history_scope: target.history_scope || "", history_route: target.history_route && {...target.history_route}} : {}),
      quote: passage.selection.text, selection: {...passage.selection},
    }};
  const perform = () => {
    const binder = runtime.binder;
    if (binder?.bookOverviewId !== chosen.bookId || binder.reading.hidden) return;
    if (flushBinderBook(runtime, perform)) return;
    const fields = binderBookSourceFields(runtime, chosen.sectionId);
    const section = binder.contents.booksById.get(chosen.bookId)?.sections.find(part => part.id === chosen.sectionId);
    const body = binder.bookBodies.get(chosen.sectionId);
    if (!fields || section.document_id !== chosen.documentId || !body?.bookLoaded) return;
    const rebased = rebaseWritingSharedLink(chosen.extra, chosen.before, binderBookLinkTexts(body));
    if (!rebased) {
      status(runtime, "The selected passage changed. Highlight it again to add this link.", true);
      return;
    }
    send(runtime, "link", {...fields, ...rebased});
  };
  perform();
}

function sendBinderBookCitationAction(runtime, sectionId, type, extra = {}) {
  const bookId = runtime.binder?.bookOverviewId;
  const perform = () => {
    if (runtime.binder?.bookOverviewId !== bookId || runtime.binder.reading.hidden) return;
    if (flushBinderBook(runtime, perform)) return;
    const fields = binderBookSourceFields(runtime, sectionId);
    if (fields) send(runtime, type, {...fields, ...extra});
  };
  perform();
}

function sendWritingReferenceAction(runtime, type, extra) {
  const binder = runtime.binder;
  if (!binder?.bookOverviewId) return send(runtime, type, extra);
  const section = binderBookSearchContext(runtime)?.section ||
    binder.contents.booksById.get(binder.bookOverviewId)?.sections.find(part => part.available);
  if (section) sendBinderBookCitationAction(runtime, section.id, type, extra);
}

function binderBookQuotedText(text) {
  const value = String(text || "").trim();
  const pairs = [["“", "”"], ["‘", "’"], ['"', '"'], ["'", "'"], ["«", "»"]];
  return pairs.some(([first, last]) => value.length > 1 && value.startsWith(first) && value.endsWith(last)) ? value : `“${value}”`;
}

function insertWritingSourceQuote(editor, range, text) {
  const {paper} = editor, doc = paper.ownerDocument;
  range.deleteContents();
  range.collapse(true);
  const node = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
  const paragraph = node?.closest("p, h1, h2, h3, h4, h5, h6, pre");
  const split = paragraph && paper.contains(paragraph) && paragraph !== paper;
  const quote = doc.createElement("blockquote"), emphasis = doc.createElement("em");
  quote.dataset.writingQuotation = "source";
  const quotation = doc.createTextNode(binderBookQuotedText(text));
  emphasis.append(quotation); quote.append(emphasis);
  const continuation = doc.createElement("p");
  if (split) {
    const tail = doc.createRange();
    tail.selectNodeContents(paragraph);
    tail.setStart(range.startContainer, range.startOffset);
    continuation.append(tail.extractContents());
    continuation.style.cssText = paragraph.style.cssText;
    continuation.style.removeProperty("--writing-a4-gap");
    paragraph.after(quote, continuation);
    if (!paragraph.textContent && !paragraph.querySelector("[data-writing-footnote], br")) paragraph.remove();
  } else {
    const fragment = doc.createDocumentFragment();
    fragment.append(quote, continuation);
    range.insertNode(fragment);
  }
  if (!continuation.childNodes.length) continuation.append(doc.createElement("br"));
  const quotedRange = doc.createRange();
  quotedRange.selectNodeContents(quotation);
  const nextRange = doc.createRange();
  nextRange.selectNodeContents(continuation); nextRange.collapse(true);
  return {quotation, quotedRange, nextRange, continuation};
}

function binderBookQuoteSnapshot(runtime, context) {
  const clone = context.body.cloneNode(true);
  if (typeof stripWritingA4Layout === "function") stripWritingA4Layout(clone);
  const state = runtime.binder.bookCitations?.get(context.section.id);
  return {bodyHTML: clone.innerHTML,
    cleanHTML: captureBinderBookCitations(runtime, context.section, context.body).html,
    references: JSON.parse(JSON.stringify(state?.references || [])), removed: [...(state?.removed || [])]};
}

function restoreBinderBookQuoteSnapshot(runtime, context, snapshot) {
  context.body.innerHTML = snapshot.bodyHTML;
  const state = runtime.binder.bookCitations?.get(context.section.id);
  const desired = new Set(snapshot.references.filter(reference => !snapshot.removed.includes(reference.id)).map(reference => reference.id));
  const removed = new Set(snapshot.removed);
  for (const identity of state?.savedIds || []) if (!desired.has(identity)) removed.add(identity);
  restoreBinderBookCitations(runtime, context.section.id, snapshot.references, [...removed]);
  runtime.binder.activeBookBody = context.body;
  if (typeof adoptWritingParagraphStyles === "function") adoptWritingParagraphStyles(Object.assign(Object.create(runtime), {paper: context.body}));
}

function pasteBinderBookSourceQuote(runtime, body, event) {
  if (event.defaultPrevented || !event.clipboardData) return false;
  const clipboard = event.clipboardData;
  let source;
  try {
    source = studioClipboardSource(runtime, clipboard.getData("text/plain"), clipboard.getData("text/html"),
      clipboard.getData(studioSourceMime));
  } catch { return false; }
  if (!source || !["passage-quote", "reference"].includes(source.mode)) return false;
  event.preventDefault();
  const context = binderBookCitationContext(runtime, body?.dataset.bookSection);
  const binder = runtime.binder;
  if (!context || context.body !== body || body.contentEditable !== "true" || binder.locked || binder.bookComposing ||
      runtime.pending || binder.bookSent || runtime.queued && !["scan", "scan-deeper"].includes(runtime.queued.type)) {
    status(runtime, "Wait for the chapter save, then paste the quotation again.", true); return true;
  }
  if (typeof binderBookCrossHostSelection === "function" && binderBookCrossHostSelection(runtime)) {
    status(runtime, "Place the cursor in the chapter text to paste a source quotation.", true); return true;
  }
  const current = writingSelectionRange(body);
  const selected = rangeInPaper(body, current) ? current : rangeInPaper(body, binder.bookRange) ? binder.bookRange : null;
  if (!selected || selectedFootnotes(body, selected).length) {
    status(runtime, "Place the cursor beside the existing footnotes to paste this quotation.", true); return true;
  }
  const before = binderBookQuoteSnapshot(runtime, context);
  const dirty = new Map([...binder.bookDirty || []].map(([identity, value]) => [identity, {...value}]));
  const pendingBefore = {dirty, metadata: binder.bookMetaDirty, revision: binder.bookEditRevision};
  try {
    binder.activeBookBody = body;
    const editor = binderBookCitationEditor(runtime, context.section.id) || Object.assign(Object.create(runtime), {paper: body});
    const range = restoreSelection(editor, selected.cloneRange()).cloneRange();
    let anchor, inserted;
    if (source.mode === "passage-quote") {
      inserted = insertWritingSourceQuote(editor, range, source.quote);
      normalizeBlocks(body);
      anchor = passageSelection(editor, inserted.quotedRange, studioReferenceSelectionLimit);
    } else anchor = passageSelection(editor, range, studioReferenceSelectionLimit) || citationPoint(editor, range);
    if (!anchor) throw new Error("Place the cursor in a paragraph to paste this quotation.");
    const caret = inserted?.nextRange || range;
    caret.collapse(Boolean(inserted)); restoreSelection(editor, caret);
    binder.bookRange = caret.cloneRange();
    markBinderBookChanged(runtime, body);
    clearTimeout(binder.bookSaveTimer); binder.bookSaveTimer = 0;
    const snapshot = captureBinderBook(runtime);
    if (!snapshot) throw new Error("This Book could not save the quotation.");
    binder.bookQuoteEdit = {bookId: context.book.id, sectionId: context.section.id, documentId: context.section.document_id,
      before, pendingBefore, range: caret.cloneRange(), continuationBlockId: inserted?.continuation.dataset.blockId, snapshot};
    binder.bookQuoteHistory = null; binder.chapterHistory = null;
    binder.bookSent = snapshot;
    runtime.queued = null;
    send(runtime, "paste-cited", {source, ...binderBookSourceFields(runtime, context.section.id),
      book_snapshot: snapshot, block_id: anchor.blockId, selection: anchor.selection});
    binder.bookQuoteEdit.nonce = runtime.pending?.nonce || "";
  } catch (error) {
    restoreBinderBookQuoteSnapshot(runtime, context, before);
    binder.bookDirty = dirty; binder.bookMetaDirty = pendingBefore.metadata; binder.bookEditRevision = pendingBefore.revision;
    binder.bookSent = null; binder.bookQuoteEdit = null;
    status(runtime, error.message || "CARE could not paste this quotation. Try again.", true);
  }
  return true;
}

function acknowledgeBinderBookQuotePaste(runtime, ack) {
  const binder = runtime.binder, edit = binder?.bookQuoteEdit;
  if (!edit || edit.nonce && ack.nonce !== edit.nonce) return;
  if (ack.error || ack.citation_error || !ack.citation_reference_id) {
    const context = binderBookCitationContext(runtime, edit.sectionId);
    if (context && context.book.id === edit.bookId && context.section.document_id === edit.documentId) {
      restoreBinderBookQuoteSnapshot(runtime, context, edit.before);
      binder.bookDirty = edit.pendingBefore.dirty; binder.bookMetaDirty = edit.pendingBefore.metadata;
      binder.bookEditRevision = edit.pendingBefore.revision; binder.bookSent = null; binder.bookSaveError = false;
    }
    binder.bookQuoteEdit = null;
    status(runtime, ack.error || ack.citation_error || "The quotation could not be linked. Its original text has been kept.", true);
    return;
  }
  edit.referenceId = ack.citation_reference_id;
}

function finishBinderBookQuotePaste(runtime) {
  const binder = runtime.binder, edit = binder?.bookQuoteEdit;
  if (!edit?.referenceId) return;
  const context = binderBookCitationContext(runtime, edit.sectionId);
  const editor = binderBookCitationEditor(runtime, edit.sectionId);
  if (!context || context.book.id !== edit.bookId || !editor?.references.some(reference => reference.id === edit.referenceId)) return;
  const after = binderBookQuoteSnapshot(runtime, context);
  binder.bookQuoteHistory = {bookId: edit.bookId, sectionId: edit.sectionId, documentId: edit.documentId,
    before: edit.before, after, applied: true};
  binder.bookQuoteEdit = null;
  const marker = [...context.body.querySelectorAll("[data-writing-footnote]")].find(node => node.dataset.writingFootnote === edit.referenceId);
  const continuation = edit.continuationBlockId && [...context.body.children]
    .find(block => block.dataset.blockId === edit.continuationBlockId);
  const range = continuation ? context.body.ownerDocument.createRange() : marker ? footnoteBoundary(marker, true) : edit.range;
  if (continuation) { range.selectNodeContents(continuation); range.collapse(true); }
  if (rangeInPaper(context.body, range)) {
    restoreSelection(editor, range); binder.bookRange = range.cloneRange();
  }
}

function binderBookQuoteHistoryCommand(runtime, command) {
  if (!["undo", "redo"].includes(command)) return false;
  const binder = runtime.binder, history = binder?.bookQuoteHistory;
  if (!history || history.bookId !== binder.bookOverviewId || binder.reading.hidden ||
      (command === "undo") !== history.applied) return false;
  const context = binderBookCitationContext(runtime, history.sectionId);
  if (!context || context.section.document_id !== history.documentId) return false;
  const expected = history.applied ? history.after : history.before;
  const current = binderBookQuoteSnapshot(runtime, context);
  const activeIds = snapshot => snapshot.references.filter(reference => !snapshot.removed.includes(reference.id))
    .map(reference => reference.id).sort();
  if (current.cleanHTML !== expected.cleanHTML || JSON.stringify(activeIds(current)) !== JSON.stringify(activeIds(expected))) {
    binder.bookQuoteHistory = null; return false;
  }
  if (runtime.pending || runtime.navigationLocked || binder.locked || binder.bookComposing) {
    status(runtime, "Wait for the chapter save, then try again.", true); return true;
  }
  const active = binderBookCitationContext(runtime);
  if (active && active.section.id !== history.sectionId) return false;
  restoreBinderBookQuoteSnapshot(runtime, context, command === "undo" ? history.before : history.after);
  history.applied = command === "redo";
  markBinderBookChanged(runtime, context.body);
  const editor = binderBookCitationEditor(runtime, context.section.id);
  if (editor) paintFootnotes(editor);
  const range = context.body.ownerDocument.createRange(); range.selectNodeContents(context.body); range.collapse(false);
  restoreSelection(editor || Object.assign(Object.create(runtime), {paper: context.body}), range);
  binder.bookRange = range.cloneRange();
  return true;
}

const binderBookDragMime = "application/x-care-book-drag";

function paintBinderBookDrag(runtime) {
  const binder = runtime.binder;
  if (!binder?.tree) return;
  for (const row of binder.tree.querySelectorAll("[data-binder-book-section]")) {
    const book = binder.contents.booksById.get(row.dataset.binderBook);
    const section = book?.sections.find(part => part.id === row.dataset.binderBookSection);
    const button = row.querySelector(".binder-draft-open");
    if (!section || !button) continue;
    row.draggable = Boolean(section.available && !binder.locked && (!book.shared || !book.read_only && ["owner", "editor"].includes(book.role)));
    if (section.kind === "part") {
      const label = section.title || `Part ${book.sections.filter(part => part.kind === "part").findIndex(part => part.id === section.id) + 1}`;
      const name = button.querySelector(".binder-book-section-name");
      if (name) name.textContent = label;
      button.setAttribute("aria-label", section.title ? `Part: ${label}` : label);
      continue;
    }
    const number = section.kind === "chapter" ? book.sections.filter(part => part.kind === "chapter")
      .findIndex(part => part.id === section.id) + 1 : "";
    const preview = button.dataset.binderTitlePreview;
    const title = preview ?? section.title;
    const accessibleTitle = number ? `Chapter ${number}: ${title}` : title;
    button.setAttribute("aria-label", preview === "" ? (number ? `Open empty chapter ${number}` : "Open empty draft") : accessibleTitle);
    const existing = button.querySelector(".binder-book-number");
    if (!existing) {
      const gutter = element("span", number ? String(number) : "", "binder-book-number");
      gutter.setAttribute("aria-hidden", "true");
      button.replaceChildren(gutter, element("span", title, "binder-book-section-name"));
    } else { existing.textContent = number ? String(number) : "";
      button.querySelector(".binder-book-section-name").textContent = title; }
  }
}

function binderBookDragSource(runtime, node) {
  const binder = runtime.binder;
  const row = node?.closest?.("[data-binder-book-section]");
  if (row && binder.panel.contains(row)) {
    const book = binder.contents.booksById.get(row.dataset.binderBook);
    const section = book?.sections.find(part => part.id === row.dataset.binderBookSection);
    return section?.available && (!book.shared || !book.read_only && ["owner", "editor"].includes(book.role)) ? {kind: "section", book: book.id, section: section.id,
      ...(book.shared ? {scope: JSON.stringify(book._remote_scope)} : {}),
      document: section.document_id, node: row} : null;
  }
  const bookSource = node?.closest?.("[data-binder-drag-book]");
  const sourceBook = bookSource && binder.contents.booksById.get(bookSource.dataset.binderDragBook);
  if (sourceBook && !sourceBook.shared && binder.panel.contains(bookSource)) return {kind: "book", book: sourceBook.id, node: bookSource};
  const folderSource = node?.closest?.("[data-binder-drag-folder]");
  if (folderSource && binder.panel.contains(folderSource) && binder.contents.foldersById.has(folderSource.dataset.binderDragFolder))
    return {kind: "folder", folder: folderSource.dataset.binderDragFolder, node: folderSource};
  const source = node?.closest?.("[data-binder-drag-draft]");
  const draft = source && binder.contents.byId.get(source.dataset.binderDragDraft);
  if (!draft || !binder.panel.contains(source) ||
      binder.order.includes(draft.id) && binder.order.length > 1 || draft.shared && draft.offline) return null;
  return {kind: draft.shared ? "shared" : "document", document: draft.id, node: source};
}

const binderBookSectionParent = section => section?.parent_section_id || section?.parent_part_id || null;
function binderBookDragBranch(book, sectionId) {
  const result = new Set([sectionId]);
  for (let changed = true; changed;) {
    changed = false;
    for (const section of book.sections) if (!result.has(section.id) && result.has(binderBookSectionParent(section))) {
      result.add(section.id); changed = true;
    }
  }
  return result;
}

function binderBookSectionHead(row) {
  const head = row.children[0];
  return head?.classList.contains("binder-section-head") || head?.classList.contains("binder-part-head") ? head : row;
}

function binderBookDropIntent(runtime, node, clientY, source) {
  const binder = runtime.binder;
  let row = node?.closest?.("[data-binder-book-section]");
  const drop = node?.closest?.("[data-binder-book-drop]");
  const blankBranch = drop && (drop.classList.contains("binder-section-children") ||
    drop.classList.contains("binder-part-children")) && (!row || !drop.contains(row));
  if (blankBranch) row = null;
  let target = blankBranch ? drop : row || drop;
  if (target && binder.panel.contains(target)) {
    const book = binder.contents.booksById.get(target.dataset.binderBook || target.dataset.binderBookDrop);
    if (!book || !source) return null;
    if (source.kind === "book" && source.book === book.id) return null;
    const sourceBook = source.kind === "section" && binder.contents.booksById.get(source.book);
    const sourceSection = sourceBook && sourceBook.sections.find(part => part.id === source.section);
    if (source.kind === "section" && !sourceSection) return null;
    if (book.shared && (source.kind !== "section" || source.book !== book.id ||
        book.read_only || !["owner", "editor"].includes(book.role))) return null;
    if (sourceBook?.shared && (source.book !== book.id || source.scope !== JSON.stringify(sourceBook._remote_scope))) return null;
    const branch = sourceBook && source.book === book.id ? binderBookDragBranch(sourceBook, source.section) : new Set();
    const container = ["book", "folder"].includes(source.kind);
    let before = "", edge = "append", parent = blankBranch ?
      drop.dataset.binderBookDropParent || drop.dataset.binderBookDropPart || null : null;
    if (row) {
      const section = book.sections.find(part => part.id === row.dataset.binderBookSection);
      if (!section) return null;
      const head = binderBookSectionHead(row), rect = head.getBoundingClientRect();
      const fraction = rect.height ? (clientY - rect.top) / rect.height : 0;
      if (fraction >= .2 && fraction <= .8) {
        if (!["part", "chapter", "subheading"].includes(section.kind)) return null;
        parent = section.id; edge = "inside"; target = head;
      } else {
        parent = binderBookSectionParent(section);
        const siblings = book.sections.filter(part => binderBookSectionParent(part) === parent);
        const index = siblings.findIndex(part => part.id === section.id);
        edge = fraction < .2 ? "before" : "after";
        before = edge === "before" ? section.id : siblings[index + 1]?.id || "";
        target = edge === "before" ? head : row;
      }
    }
    const parentSection = parent && book.sections.find(part => part.id === parent);
    if (parent && (!parentSection || parentSection.available === false || branch.has(parent))) return null;
    if ((container || sourceSection?.kind === "part") && parentSection && parentSection.kind !== "part") return null;
    if (parent && ["front_matter", "back_matter"].includes(sourceSection?.kind)) return null;
    if (branch.has(before)) return null;
    if (parentSection && ["chapter", "subheading"].includes(parentSection.kind)) {
      let height = 0;
      if (sourceSection) for (const part of sourceBook.sections) {
        let current = part, depth = 0; const seen = new Set();
        while (current && current.id !== sourceSection.id && !seen.has(current.id)) {
          seen.add(current.id); current = sourceBook.sections.find(row => row.id === binderBookSectionParent(current)); depth++;
        }
        if (current?.id === sourceSection.id) height = Math.max(height, depth);
      }
      if ((parentSection.kind === "chapter" ? 0 : Number(parentSection.heading_level || 1)) + 1 + height > 6) return null;
    }
    const rank = kind => kind === "front_matter" ? 0 : kind === "back_matter" ? 2 : 1;
    const sourceRank = rank(container ? "part" : sourceSection?.kind || "chapter");
    const remaining = book.sections.filter(part => binderBookSectionParent(part) === parent && !branch.has(part.id));
    if (!row || edge === "inside") before = remaining.find(part => rank(part.kind) > sourceRank)?.id || "";
    const position = before ? remaining.findIndex(part => part.id === before) : remaining.length;
    if (position < 0 || position && rank(remaining[position - 1].kind) > sourceRank ||
        position < remaining.length && rank(remaining[position].kind) < sourceRank) return null;
    if (source.kind === "section" && source.book === book.id && binderBookSectionParent(sourceSection) === parent) {
      const reordered = [...remaining]; reordered.splice(position, 0, sourceSection);
      const previous = book.sections.filter(part => binderBookSectionParent(part) === parent);
      if (reordered.length === previous.length && reordered.every((part, index) => part.id === previous[index].id)) return null;
    }
    if (!row && target.classList.contains("binder-book-sections")) {
      const rendered = [...target.querySelectorAll("[data-binder-book-section]")].filter(node =>
        binderBookSectionParent(book.sections.find(part => part.id === node.dataset.binderBookSection)) === parent);
      const boundary = before && rendered.find(node => node.dataset.binderBookSection === before);
      const last = [...rendered].reverse().find(node => node.dataset.binderBookSection !== source.section &&
        rank(book.sections.find(part => part.id === node.dataset.binderBookSection)?.kind) <= sourceRank);
      if (boundary) { target = boundary; edge = "before"; }
      else if (last) { target = last; edge = "after"; }
    }
    let lineNode = null, lineEdge = "";
    if (!row && edge !== "inside") {
      const rendered = [...binder.tree.querySelectorAll("[data-binder-book-section]")].filter(node => node.dataset.binderBook === book.id &&
        binderBookSectionParent(book.sections.find(part => part.id === node.dataset.binderBookSection)) === parent);
      lineNode = before && rendered.find(node => node.dataset.binderBookSection === before);
      if (lineNode) lineEdge = "before";
      else { lineNode = [...rendered].reverse().find(node => node.dataset.binderBookSection !== source.section); lineEdge = "after"; }
    }
    const nestedHeading = parentSection && ["chapter", "subheading"].includes(parentSection.kind);
    const label = source.kind === "shared" ? (nestedHeading ? "Add a private copy as subheading" : "Add a private copy to Book") :
      container ? "Add as Part" : nestedHeading && edge === "inside" ? "Nest as subheading" : "";
    return {kind: "book", book: book.id, ...(book.shared ? {scope: JSON.stringify(book._remote_scope)} : {}),
      parent, before, edge, node: target, lineNode, lineEdge, label, copy: source.kind === "shared"};
  }
  if (source?.kind !== "section") return null;
  if (binder.contents.booksById.get(source.book)?.shared) return null;
  const folder = node?.closest?.("[data-binder-drop-folder]");
  return folder && binder.panel.contains(folder) ?
    {kind: "folder", folder: folder.dataset.binderDropFolder || null, node: folder} : null;
}

function commitBinderBookDrag(runtime, source, destination) {
  const binder = runtime.binder;
  const intent = {source: {...source, node: null}, destination: {...destination, node: null}};
  const perform = () => {
    if (binder.locked || binder.bookSaveError) return;
    const payload = {};
    const isContainer = ["book", "folder"].includes(intent.source.kind);
    if (intent.source.kind === "folder") {
      if (!binder.contents.foldersById.has(intent.source.folder)) return;
      payload.source_folder_id = intent.source.folder;
    } else if (intent.source.kind === "book") {
      const book = binder.contents.booksById.get(intent.source.book);
      if (!book) return;
      Object.assign(payload, {source_book_id: book.id, source_book_revision: book.revision});
    } else if (intent.source.kind === "section") {
      const book = binder.contents.booksById.get(intent.source.book);
      const section = book?.sections.find(part => part.id === intent.source.section && part.available);
      if (!section || section.document_id !== intent.source.document) return;
      if (book.shared && (intent.source.scope !== JSON.stringify(book._remote_scope) ||
          intent.destination.kind !== "book" || intent.destination.book !== book.id)) return;
      Object.assign(payload, {source_book_id: book.id, source_book_revision: book.revision,
        source_section_id: section.id, target_revision: section.revision});
    } else {
      const draft = binder.contents.byId.get(intent.source.document);
      if (!draft || draft.shared && draft.offline ||
          (intent.source.kind === "shared") !== Boolean(draft.shared)) return;
      Object.assign(payload, intent.source.kind === "shared" ? {source_shared_id: draft.id} : {target_document_id: draft.id});
      payload.target_revision = runtime.docId === draft.id ? runtime.revision : draft.revision;
    }
    if (intent.destination.kind === "book") {
      const book = binder.contents.booksById.get(intent.destination.book);
      if (!book || intent.destination.before && !book.sections.some(part => part.id === intent.destination.before)) return;
      if (intent.destination.parent && !book.sections.some(part => part.id === intent.destination.parent)) return;
      if (book.shared && (intent.destination.scope !== JSON.stringify(book._remote_scope) ||
          intent.source.kind !== "section" || intent.source.book !== book.id || book.read_only || !["owner", "editor"].includes(book.role))) return;
      Object.assign(payload, {destination_book_id: book.id, destination_book_revision: book.revision,
        before_section_id: intent.destination.before, destination_parent_id: intent.destination.parent || null});
      if (book.shared) payload.remote_scope = book._remote_scope;
      binder.booksOpen.set(book.id, true);
      if (intent.destination.parent) binder.partsOpen?.set(`${book.id}:${intent.destination.parent}`, true);
    } else {
      if (intent.destination.folder && !binder.contents.foldersById.has(intent.destination.folder)) return;
      payload.destination_folder_id = intent.destination.folder;
      if (intent.destination.folder) binder.foldersOpen.set(intent.destination.folder, true);
    }
    if (binder.bookOverviewId) Object.assign(payload, {active_book_id: binder.bookOverviewId, book_manuscript: true});
    binderAction(runtime, isContainer ? "book-container-drop" : "book-drag", payload);
  };
  if (binder.bookOverviewId) {
    if (!flushBinderBook(runtime, perform)) perform();
  } else if (typeof holdNavigation !== "function" || !holdNavigation(runtime, perform)) perform();
}

function installBinderBookDrag(runtime) {
  const binder = runtime.binder;
  if (!binder || binder.bookDragInstalled) return;
  binder.bookDragInstalled = true;
  const panel = binder.panel, signal = runtime.controller.signal;
  let source = null, token = "", highlighted = null, insertionLine = null, copyHint = null;
  let scrollFrame = 0, scrollSpeed = 0;
  const stopScroll = () => { scrollSpeed = 0; if (scrollFrame) cancelAnimationFrame(scrollFrame); scrollFrame = 0; };
  const scroll = () => {
    scrollFrame = 0;
    if (!source || !scrollSpeed || !binder.tree.isConnected) return;
    binder.tree.scrollTop += scrollSpeed;
    scrollFrame = requestAnimationFrame(scroll);
  };
  const autoscroll = event => {
    if (typeof requestAnimationFrame !== "function") return;
    const rect = binder.tree.getBoundingClientRect();
    scrollSpeed = event.clientY < rect.top + 56 ? -10 : event.clientY > rect.bottom - 56 ? 10 : 0;
    if (scrollSpeed && !scrollFrame) scrollFrame = requestAnimationFrame(scroll);
    else if (!scrollSpeed) stopScroll();
  };
  const highlight = intent => {
    highlighted?.removeAttribute("data-book-drop-edge");
    highlighted?.removeAttribute("data-book-drop-copy");
    highlighted?.removeAttribute("aria-description");
    insertionLine?.removeAttribute("data-book-insert-edge"); copyHint?.remove(); copyHint = null;
    highlighted = intent?.node || null;
    insertionLine = intent?.lineNode || null;
    if (insertionLine) insertionLine.dataset.bookInsertEdge = intent.lineEdge;
    if (highlighted) {
      highlighted.dataset.bookDropEdge = intent.edge || "folder";
      if (intent.copy) highlighted.dataset.bookDropCopy = "";
      if (intent.copy) highlighted.setAttribute("aria-description", "Copy shared draft into Book");
      if (intent.label) {
        copyHint = element("span", intent.label, "binder-book-copy-hint");
        copyHint.setAttribute("aria-hidden", "true"); highlighted.append(copyHint);
      }
    }
  };
  const clear = () => {
    source?.node?.removeAttribute("data-book-dragging");
    source = null; token = ""; highlight(null); stopScroll(); binder.rootDrop.hidden = true;
  };
  const bookArea = node => node?.closest?.("[data-binder-book-section], [data-binder-book-drop]");
  panel.addEventListener("dragstart", event => {
    clear();
    if (!event.dataTransfer || binder.locked) return;
    source = binderBookDragSource(runtime, event.target);
    if (!source) return;
    token = id(); event.dataTransfer.setData(binderBookDragMime, token);
    event.dataTransfer.effectAllowed = source.kind === "shared" ? "copyMove" : "move";
    if (["section", "book"].includes(source.kind)) {
      event.stopPropagation(); binder.drag = null; source.node.dataset.bookDragging = "";
      if (source.kind === "section") { binder.rootDrop.textContent = "Move to Drafts"; binder.rootDrop.hidden = false; }
    }
  }, {capture: true, signal});
  panel.addEventListener("dragstart", event => {
    // The ordinary Binder listener runs first in the bubble phase. Keep its
    // folder moves while permitting a shared source's private-copy drop.
    if (source?.kind === "shared" && event.dataTransfer) event.dataTransfer.effectAllowed = "copyMove";
  }, {signal});
  panel.addEventListener("dragover", event => {
    if (source && binder.tree.contains(event.target)) autoscroll(event);
    else stopScroll();
    const intent = !binder.locked && binderBookDropIntent(runtime, event.target, event.clientY, source);
    highlight(intent);
    if (intent || bookArea(event.target) || ["section", "book"].includes(source?.kind)) event.stopPropagation();
    if (!intent || !event.dataTransfer) {
      if (bookArea(event.target) && event.dataTransfer) event.dataTransfer.dropEffect = "none";
      return;
    }
    event.preventDefault(); event.dataTransfer.dropEffect = intent.copy ? "copy" : "move";
  }, {capture: true, signal});
  panel.addEventListener("drop", event => {
    const intent = !binder.locked && binderBookDropIntent(runtime, event.target, event.clientY, source);
    const dragged = source;
    const accepted = Boolean(intent && event.dataTransfer?.getData(binderBookDragMime) === token);
    if (!intent && !bookArea(event.target) && !["section", "book"].includes(source?.kind)) return;
    event.preventDefault(); event.stopPropagation(); clear(); binder.drag = null;
    if (accepted) commitBinderBookDrag(runtime, dragged, intent);
  }, {capture: true, signal});
  panel.addEventListener("dragleave", event => {
    if (highlighted && !highlighted.contains(event.relatedTarget)) highlight(null);
    if (!binder.tree.contains(event.relatedTarget)) stopScroll();
  }, {capture: true, signal});
  panel.addEventListener("dragend", clear, {capture: true, signal});
  signal.addEventListener("abort", stopScroll, {once: true});
}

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

function writingBinderContents(documents, folders, books = []) {
  const byId = new Map(documents.map(document => [document.id, document]));
  const foldersById = new Map(folders.map(folder => [folder.id, folder]));
  const foldersByParent = new Map();
  const documentsByFolder = new Map();
  const booksById = new Map(books.map(book => [book.id, book]));
  const booksByFolder = new Map();
  const bookDocuments = new Set();
  const bookFolders = new Set();
  const sharedFolders = new Set();
  const firstDraftFolders = new Set();
  const firstDrafts = [];
  const group = (groups, key, item) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  };
  for (const folder of [...folders].sort((left, right) => left.name.localeCompare(right.name))) {
    group(foldersByParent, foldersById.has(folder.parent_id) ? folder.parent_id : null, folder);
  }
  for (const book of [...books].sort((left, right) => left.title.localeCompare(right.title))) {
    group(booksByFolder, foldersById.has(book.folder_id) ? book.folder_id : null, book);
    for (const section of book.sections) {
      if (section.available) bookDocuments.add(section.document_id);
    }
    let folder = foldersById.get(book.folder_id);
    while (folder && !bookFolders.has(folder.id)) {
      bookFolders.add(folder.id);
      folder = foldersById.get(folder.parent_id);
    }
  }
  for (const draft of documents) {
    for (const protectedFolders of [draft.shared && sharedFolders, draft.first_draft && firstDraftFolders].filter(Boolean)) {
      let folder = foldersById.get(draft.folder_id);
      while (folder && !protectedFolders.has(folder.id)) {
        protectedFolders.add(folder.id); folder = foldersById.get(folder.parent_id);
      }
    }
  }
  for (const document of [...documents].sort((left, right) =>
    (left.title_preview || left.title).localeCompare(right.title_preview || right.title))) {
    if (bookDocuments.has(document.id) || document.hidden_by_container) continue;
    if (document.first_draft) firstDrafts.push(document);
    else group(documentsByFolder, foldersById.has(document.folder_id) ? document.folder_id : null, document);
  }
  return {byId, foldersById, foldersByParent, documentsByFolder, sharedFolders, booksById, booksByFolder, bookDocuments, bookFolders, firstDrafts, firstDraftFolders};
}

function installWritingBinder(runtime) {
  if (runtime.binder) return;
  const panel = element("aside", undefined, "writing-binder");
  panel.id = "care-writing-binder";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Project Binder");
  const head = element("header", undefined, "binder-head");
  head.dataset.binderDropFolder = "";
  const title = element("h2", "Drafts");
  title.title = "Drop a draft or folder here to move it to the top level";
  const create = binderIconButton("draft", "New draft", () => {
    runtime.focusNewDraft = true;
    send(runtime, "new");
  });
  const files = binderIconButton("files", "Manage drafts and folders", () => send(runtime, "files"));
  const newFolder = binderIconButton("folder", "New folder", () => openBinderFolderForm(runtime, null));
  const newBook = binderIconButton("book", "New book", () => openBinderBookForm(runtime, null, newBook));
  head.append(title, create, newFolder, newBook, files);

  const search = element("input", undefined, "binder-search");
  search.type = "search";
  search.autocomplete = "off";
  search.maxLength = 300;
  search.placeholder = "Find in the Binder";
  search.setAttribute("aria-label", "Find a draft, folder, book or draft text in the Binder");
  const folderForm = element("form", undefined, "binder-folder-form");
  folderForm.hidden = true;
  const folderName = element("input");
  folderName.setAttribute("aria-label", "New folder name");
  folderName.placeholder = "Folder name";
  folderName.autocomplete = "off";
  folderName.required = true;
  folderName.maxLength = 120;
  const folderSubmit = element("button", "Create");
  folderSubmit.type = "submit";
  const folderCancel = makeButton("×", () => {
    folderForm.hidden = true;
    const trigger = runtime.binder.formTrigger;
    (trigger?.isConnected ? trigger : newFolder).focus({preventScroll: true});
  });
  folderCancel.setAttribute("aria-label", "Cancel");
  const folderLocation = element("small", "New folder in Drafts");
  folderForm.append(folderLocation, folderName, folderSubmit, folderCancel);

  const tree = element("div", undefined, "binder-tree");
  tree.dataset.binderDropFolder = "";
  const rootDrop = element("div", "Move to Drafts", "binder-root-drop");
  rootDrop.dataset.binderDropFolder = "";
  rootDrop.hidden = true;
  rootDrop.title = "Drop here to move out of folders";
  const searchArea = element("div", undefined, "binder-search-area");
  searchArea.append(search, rootDrop);
  const menu = element("div", undefined, "binder-item-menu");
  menu.id = "care-binder-item-menu";
  menu.hidden = true;
  menu.setAttribute("role", "group");
  const placementForm = element("form", undefined, "binder-folder-form binder-placement-form");
  placementForm.hidden = true;
  const placementLabel = element("small");
  const placementFolder = element("select");
  placementFolder.setAttribute("aria-label", "Destination folder");
  const placementSubmit = element("button", "Move"); placementSubmit.type = "submit";
  const placementCancel = makeButton("×", () => closeBinderPlacementForm(runtime, true));
  placementCancel.setAttribute("aria-label", "Cancel move");
  placementForm.append(placementLabel, placementFolder, placementSubmit, placementCancel);
  const trash = element("details", undefined, "binder-trash");
  const trashSummary = element("summary");
  trash.dataset.binderTrashDrop = "";
  trashSummary.dataset.binderTrashDrop = "";
  const trashCount = element("span", undefined, "binder-trash-count");
  trashSummary.append(binderIcon("trash"), element("span", "Trash"), trashCount);
  const trashList = element("div", undefined, "binder-trash-list");
  trash.append(trashSummary, trashList);
  const archive = element("details", undefined, "binder-archive");
  archive.hidden = true;
  const archiveSummary = element("summary");
  const archiveCount = element("span", undefined, "binder-archive-count");
  archive.dataset.binderFirstDraftsDrop = "";
  archiveSummary.dataset.binderFirstDraftsDrop = "";
  archiveSummary.append(binderIcon("archive"), element("span", "First drafts"), archiveCount);
  const archiveList = element("div", undefined, "binder-archive-list");
  archive.append(archiveSummary, archiveList);
  const firstDrafts = archive, firstDraftsSummary = archiveSummary, firstDraftsCount = archiveCount, firstDraftsList = archiveList;
  const notice = element("p", undefined, "binder-notice");
  notice.hidden = true;
  notice.setAttribute("role", "status");

  const exportArea = element("section", undefined, "binder-export");
  exportArea.setAttribute("aria-label", "Selected drafts");
  exportArea.hidden = true;
  const selectionDetails = element("details", undefined, "binder-order");
  const count = element("summary", "0 drafts selected", "binder-count");
  const selection = element("ol", undefined, "binder-selection");
  selectionDetails.append(count, selection);
  const footer = element("div", undefined, "binder-footer");
  const read = makeButton("Read together", () => {
    const document_ids = [...runtime.binder.order];
    if (document_ids.length) binderAction(runtime, "read", {
      document_ids, footnote_mode: runtime.footnotes.dataset.mode,
    });
  });
  read.className = "binder-read";
  const compile = makeButton("Compile…", () => {
    const document_ids = [...runtime.binder.order];
    if (document_ids.length) send(runtime, "compile", {document_ids});
  });
  compile.className = "binder-compile";
  const groupSelection = makeButton("New folder from selection…", () => openBinderSelectionFolder(runtime, groupSelection));
  groupSelection.className = "binder-group-selection";
  footer.append(read, compile);
  exportArea.append(selectionDetails, groupSelection, footer);
  panel.append(head, searchArea, folderForm, placementForm, tree, menu, archive, trash, notice, exportArea);
  runtime.navigator.append(panel);

  const reading = element("section", undefined, "binder-reading");
  reading.hidden = true;
  reading.setAttribute("aria-label", "Read selected drafts together");
  const readingHead = element("header", undefined, "binder-reading-head");
  const readingTitle = element("span");
  const closeReading = makeButton("Back to draft", () => closeBinderReading(runtime));
  const backToBook = makeButton("← Back to book", () => {
    if (runtime.binder.editingBook) send(runtime, "open-book", {target_id: runtime.binder.editingBook});
  });
  backToBook.className = "binder-back-to-book";
  backToBook.hidden = true;
  const bookNotice = element("p", undefined, "binder-notice binder-book-notice");
  bookNotice.hidden = true;
  bookNotice.setAttribute("role", "status");
  const readingText = element("article", undefined, "binder-reading-text");
  readingHead.append(readingTitle, closeReading);
  reading.append(readingHead, bookNotice, readingText);
  const frame = runtime.a4.stage.parentElement;
  frame.insertBefore(backToBook, runtime.a4.stage);
  frame.append(reading);
  const binder = runtime.binder = {
    panel, create, files, newFolder, newBook, search, tree, rootDrop, menu, folderForm, folderName, folderSubmit, folderLocation,
    trash, trashSummary, trashCount, trashList, archive, archiveSummary, archiveCount, archiveList,
    firstDrafts, firstDraftsSummary, firstDraftsCount, firstDraftsList,
    placementForm, placementLabel, placementFolder, placementSubmit, placementTrigger: null, placementTarget: "",
    notice, exportArea, selection, count, read, compile, groupSelection,
    reading, readingTitle, readingText, closeReading, backToBook, bookNotice,
    launcher: runtime.root.querySelector("[data-binder-edge]"),
    order: [], foldersOpen: new Map(), booksOpen: new Map(), partsOpen: new Map(), contents: writingBinderContents([], []), locked: false,
  };
  const signal = runtime.controller.signal;
  installBinderDestination(runtime, "trash-selection", trashSummary);
  installBinderDestination(runtime, "first-drafts-selection", archiveSummary);
  binder.launcher?.addEventListener("click", () => toggleWritingBinder(runtime), {signal});
  paintWritingBinderLauncher(binder);
  const cancelDismissal = () => cancelWritingBinderDismissal(runtime);
  runtime.navigator.addEventListener("focusin", cancelDismissal, {signal});
  runtime.navigator.addEventListener("pointerdown", cancelDismissal, {signal});
  signal.addEventListener("abort", cancelDismissal, {once: true});
  let searchTimer;
  search.addEventListener("input", () => {
    renderWritingBinderTree(runtime);
    clearTimeout(searchTimer);
    const query = binderSearchQuery(binder);
    if (runtime.searchBinderDrafts && query !== runtime.binderSearch?.query) {
      searchTimer = setTimeout(() => runtime.searchBinderDrafts?.(query), 220);
    }
  }, {signal});
  signal.addEventListener("abort", () => clearTimeout(searchTimer), {once: true});
  folderForm.addEventListener("submit", event => {
    event.preventDefault();
    const name = folderName.value.trim();
    if (binder.locked || !name) return;
    if (binder.creatingBook) {
      binderAction(runtime, "create-book", {
        book_title: name, folder_id: binder.creatingIn, document_ids: binder.creatingSelection || [],
      });
    } else if (binder.renamingItem) {
      const {kind, id} = binder.renamingItem;
      binderAction(runtime, "rename", {...binderItemFields(binder, kind, id), name});
    } else if (binder.creatingSelection) {
      binderAction(runtime, "folder-from-selection", {
        folder_name: name, folder_id: binder.creatingIn,
        document_ids: binder.creatingSelection,
        document_revisions: binderDocumentRevisions(binder, binder.creatingSelection),
      });
    } else binderAction(runtime, "create-folder", {folder_name: name, folder_id: binder.creatingIn});
  }, {signal});
  placementForm.addEventListener("submit", event => {
    event.preventDefault();
    if (binder.locked || !binder.placementTarget) return;
    placeBinderDraft(runtime, binder.placementTarget, placementFolder.value || null, false);
  }, {signal});
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (!menu.hidden) closeBinderItemMenu(binder, true);
    else if (!placementForm.hidden) closeBinderPlacementForm(runtime, true);
    else if (folderForm.hidden) closeWritingBinder(runtime);
    else folderCancel.click();
  }, {signal});
  window.addEventListener("pointerdown", event => {
    if (menu.hidden) return;
    const path = event.composedPath();
    if (!path.includes(menu) && !path.includes(binder.menuTrigger)) closeBinderItemMenu(binder);
  }, {capture: true, signal});
  menu.addEventListener("mousedown", event => {
    // Keep focus inside the popup until the action receives its click.
    if (event.button === 0 && event.target.closest("button")) event.preventDefault();
  }, {signal});
  tree.addEventListener("scroll", () => {
    if (menu.hidden || !tree.contains(binder.menuTrigger)) return;
    const anchor = binder.menuTrigger.getBoundingClientRect();
    const viewport = tree.getBoundingClientRect();
    if (anchor.bottom <= viewport.top || anchor.top >= viewport.bottom) closeBinderItemMenu(binder);
    else positionBinderItemMenu(binder, anchor);
  }, {passive: true, signal});
  // WebKit can blur the current button before delivering the next button's
  // click. Dismiss on an actual move of focus outside the menu.
  window.addEventListener("focusin", event => {
    const path = event.composedPath();
    if (!menu.hidden && !path.includes(menu) && !path.includes(binder.menuTrigger)) closeBinderItemMenu(binder);
  }, {signal});
  tree.addEventListener("change", event => {
    const checkbox = event.target.closest("input[data-binder-include]");
    if (!checkbox) return;
    setWritingBinderDraft(runtime, checkbox.dataset.binderInclude, checkbox.checked);
  }, {signal});
  reading.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    closeBinderReading(runtime);
  }, {signal});
  installWritingBinderDrag(runtime);
  if (typeof installBinderBookDrag === "function") installBinderBookDrag(runtime);
}

function paintWritingBinderLauncher({launcher, panel}) {
  if (!launcher) return;
  launcher.hidden = !panel.hidden;
  launcher.setAttribute("aria-expanded", String(!panel.hidden));
}

function cancelWritingBinderDismissal(runtime) {
  const binder = runtime.binder;
  if (!binder?.dismissTimer) return;
  clearTimeout(binder.dismissTimer);
  binder.dismissTimer = null;
}

function scheduleWritingBinderDismissal(runtime) {
  const binder = runtime.binder;
  if (!binder || binder.panel.hidden || runtime.outlineWide !== false || binder.dismissTimer) return;
  binder.dismissTimer = setTimeout(() => {
    binder.dismissTimer = null;
    if (binder.panel.hidden || runtime.outlineWide !== false || runtime.composing ||
        binder.locked || binder.drag || binder.order.length || !binder.menu.hidden ||
        !binder.folderForm.hidden || binder.placementForm?.hidden === false || !binder.reading.hidden ||
        [runtime.pending, runtime.queued].some(action => ["binder", "compile"].includes(action?.type)) ||
        runtime.navigator.contains(runtime.paper.getRootNode().activeElement) ||
        writingSelectionRange(runtime.paper)?.collapsed === false) return;
    runtime.navigatorClosed = true;
    closeWritingBinder(runtime, false);
  }, 2800);
}

function closeWritingBinder(runtime, focus = true) {
  const binder = runtime.binder;
  if (!binder || binder.panel.hidden) return false;
  cancelWritingBinderDismissal(runtime);
  closeBinderItemMenu(binder);
  binder.panel.hidden = true;
  runtime.root.classList.remove("binder-open");
  paintWritingBinderLauncher(binder);
  paintWritingNavigator(runtime);
  if (focus && binder.reading.hidden) {
    if (runtime.docId) restoreSelection(runtime);
    else binder.launcher?.focus({preventScroll: true});
  }
  return true;
}

function toggleWritingBinder(runtime) {
  if (runtime.compact) return;
  if (!closeWritingBinder(runtime)) openWritingBinder(runtime);
}

function openWritingBinder(runtime, focus = true) {
  installWritingBinder(runtime);
  cancelWritingBinderDismissal(runtime);
  runtime.navigatorClosed = false;
  if (runtime.binder.panel.hidden) {
    runtime.binder.panel.hidden = false;
    runtime.root.classList.add("binder-open");
    paintWritingBinderLauncher(runtime.binder);
    renderWritingBinderTree(runtime);
    renderWritingBinderTrash(runtime);
    renderWritingBinderSelection(runtime);
    paintWritingBinderCurrent(runtime, {forceReveal: true});
  }
  paintWritingNavigator(runtime);
  if (focus) runtime.binder.search.focus({preventScroll: true});
}

function binderAction(runtime, operation, fields) {
  const {notice, bookNotice, locked} = runtime.binder;
  if (locked) return;
  notice.hidden = true;
  bookNotice.hidden = true;
  send(runtime, "binder", {operation, ...fields});
}

function openBinderFolderForm(runtime, folderId, trigger = null) {
  const binder = runtime.binder;
  if (binder.placementForm) closeBinderPlacementForm(runtime);
  binder.creatingBook = false;
  binder.creatingIn = folderId;
  binder.creatingSelection = null;
  binder.renamingItem = null;
  binder.formTrigger = trigger;
  binder.folderLocation.textContent = "New folder in " + (binder.contents.foldersById.get(folderId)?.name || "Drafts");
  binder.folderSubmit.textContent = "Create";
  binder.folderName.setAttribute("aria-label", "New folder name");
  binder.folderName.placeholder = "Folder name";
  binder.folderName.maxLength = 120;
  binder.folderName.value = "";
  binder.folderForm.hidden = false;
  binder.folderName.focus({preventScroll: true});
}

function openBinderBookForm(runtime, folderId, trigger, selection = []) {
  const {binder} = runtime;
  openBinderFolderForm(runtime, folderId, trigger);
  binder.creatingBook = true;
  binder.creatingSelection = selection;
  binder.folderLocation.textContent = "New book in " + (binder.contents.foldersById.get(folderId)?.name || "Drafts");
  binder.folderName.setAttribute("aria-label", "New book title");
  binder.folderName.placeholder = "Book title";
  binder.folderName.maxLength = 300;
}

function binderDocumentRevisions(binder, identities) {
  return Object.fromEntries(identities.map(identity => [identity, binder.contents.byId.get(identity)?.revision]));
}

function openBinderSelectionFolder(runtime, trigger = null) {
  const binder = runtime.binder;
  const identities = [...binder.order];
  if (binder.locked || !identities.length) return;
  const locations = new Set(identities.map(identity => binder.contents.byId.get(identity)?.folder_id || null));
  const parent = locations.size === 1 ? [...locations][0] : null;
  openBinderFolderForm(runtime, parent, trigger);
  binder.creatingSelection = identities;
  binder.folderLocation.textContent += ` · ${identities.length} ${identities.length === 1 ? "selected draft" : "selected drafts"}`;
}

function openBinderRenameForm(binder, kind, id, name, trigger) {
  binder.creatingBook = false;
  binder.creatingSelection = null;
  binder.renamingItem = {kind, id};
  binder.formTrigger = trigger;
  binder.folderLocation.textContent = kind === "folder" ? "Rename folder" : "Rename draft";
  binder.folderSubmit.textContent = "Rename";
  binder.folderName.setAttribute("aria-label", binder.folderLocation.textContent);
  binder.folderName.maxLength = kind === "folder" ? 120 : 300;
  binder.folderName.value = name;
  binder.folderForm.hidden = false;
  binder.folderName.focus({preventScroll: true});
  binder.folderName.select();
}

function binderItemFields(binder, kind, id) {
  const fields = {item_kind: kind, target_id: id};
  const revision = kind === "document" && binder.contents.byId.get(id)?.revision;
  if (Number.isSafeInteger(revision) && revision > 0) fields.target_revision = revision;
  return fields;
}

function placeBinderDraft(runtime, id, folderId = null, firstDraft = false) {
  const binder = runtime.binder, draft = binder.contents.byId.get(id);
  if (binder.locked || !draft) return;
  if (firstDraft) binder.firstDrafts.open = true;
  binderAction(runtime, "place-draft", {
    ...binderItemFields(binder, "document", id),
    folder_id: firstDraft ? draft.folder_id || null : folderId,
    first_draft: firstDraft,
  });
}

function binderFolderLocations(binder) {
  const {foldersById} = binder.contents;
  return [...foldersById.values()].map(folder => {
    const names = [folder.name], visited = new Set([folder.id]);
    let parent = foldersById.get(folder.parent_id);
    while (parent && !visited.has(parent.id)) {
      visited.add(parent.id); names.unshift(parent.name); parent = foldersById.get(parent.parent_id);
    }
    return {id: folder.id, label: names.join(" / ")};
  }).sort((left, right) => left.label.localeCompare(right.label));
}

function closeBinderPlacementForm(runtime, focus = false) {
  const binder = runtime.binder;
  binder.placementForm.hidden = true;
  binder.placementTarget = "";
  const trigger = binder.placementTrigger;
  binder.placementTrigger = null;
  if (focus) (trigger?.isConnected ? trigger : binder.search).focus({preventScroll: true});
}

function openBinderPlacementForm(runtime, id, trigger = null) {
  const binder = runtime.binder, draft = binder.contents.byId.get(id);
  if (binder.locked || !draft) return;
  binder.folderForm.hidden = true;
  binder.placementTarget = id;
  binder.placementTrigger = trigger;
  binder.placementLabel.textContent = `Move “${draft.title}”`;
  const destinations = [{id: "", label: "Drafts"}, ...binderFolderLocations(binder)];
  binder.placementFolder.replaceChildren(...destinations.map(({id, label}) => {
    const option = element("option", label); option.value = id; return option;
  }));
  binder.placementFolder.value = binder.contents.foldersById.has(draft.folder_id) ? draft.folder_id : "";
  binder.placementForm.hidden = false;
  binder.placementFolder.focus({preventScroll: true});
}

function trashBinderItem(runtime, kind, id) {
  binderAction(runtime, "trash", binderItemFields(runtime.binder, kind, id));
}

function moveBinderSelection(runtime, operation, identities) {
  const {binder} = runtime;
  if (binder.locked || !identities.length) return;
  if (operation === "first-drafts-selection") binder.firstDrafts.open = true;
  binderAction(runtime, operation, {
    document_ids: [...identities], document_revisions: binderDocumentRevisions(binder, identities),
  });
}

function binderDestinationLabel(operation, count) {
  const drafts = count === 1 ? "selected draft" : `${count} selected drafts`;
  return `Move ${drafts} to ${operation === "trash-selection" ? "Trash" : "First drafts"}`;
}

function installBinderDestination(runtime, operation, trigger) {
  const {binder, controller: {signal}} = runtime;
  const destination = trigger.parentElement;
  const openMenu = event => {
    if (binder.locked || !binder.order.length) return;
    event.preventDefault();
    const action = makeButton(binderDestinationLabel(operation, binder.order.length), () => {
      closeBinderItemMenu(binder, true);
      moveBinderSelection(runtime, operation, binder.order);
    });
    if (operation === "trash-selection") action.className = "binder-menu-trash";
    const view = makeButton(`${destination.open ? "Hide" : "Show"} ${operation === "trash-selection" ? "Trash" : "First drafts"}`, () => {
      closeBinderItemMenu(binder, true);
      destination.open = !destination.open;
    });
    showBinderItemMenu(binder, trigger, action.textContent, [action, view]);
  };
  trigger.addEventListener("click", event => {
    if (binder.locked || !binder.order.length) return;
    event.preventDefault();
    closeBinderItemMenu(binder);
    moveBinderSelection(runtime, operation, binder.order);
  }, {signal});
  trigger.addEventListener("contextmenu", openMenu, {signal});
  trigger.addEventListener("keydown", event => {
    if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) openMenu(event);
  }, {signal});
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

function binderItemMenuButton(runtime, kind, id, name) {
  const {binder} = runtime;
  const label = `Manage ${kind === "folder" ? "folder " : ""}${name}`;
  const trigger = makeButton("…", () => {
    if (binder.locked) return;
    if (binder.menuTrigger === trigger) return closeBinderItemMenu(binder, true);
    const action = (text, handler) => makeButton(text, () => {
      closeBinderItemMenu(binder, true);
      handler();
    });
    const buttons = [];
    const draft = kind === "document" ? binder.contents.byId.get(id) : null;
    const group = binder.order.length > 1 && binder.order.includes(id) ? [...binder.order] : null;
    if (draft?.first_draft) {
      buttons.push(action("Move to Drafts", () => placeBinderDraft(runtime, id)));
      buttons.push(action("Move to folder…", () => openBinderPlacementForm(runtime, id, trigger)));
    } else if (draft?.shared) {
      buttons.push(action("Move to folder…", () => openBinderPlacementForm(runtime, id, trigger)));
      if (draft.folder_id) buttons.push(action("Move to Drafts", () => placeBinderDraft(runtime, id)));
      buttons.push(action("Send to First drafts", () => placeBinderDraft(runtime, id, null, true)));
      if (draft.can_unshare) {
        const text = draft.return_pending ? "Finish moving to this Mac…" : "Stop sharing…";
        buttons.push(action(text, () => send(runtime, "unshare", {target_document_id: id})));
      }
    } else {
      if (kind === "folder") buttons.push(
        action("New draft", () => {
          runtime.focusNewDraft = true;
          send(runtime, "new", {folder_id: id});
        }),
        action("New folder", () => openBinderFolderForm(runtime, id, trigger)),
        action("New book", () => openBinderBookForm(runtime, id, trigger)),
        action("Convert to Book", () => {
          const convert = () => binderAction(runtime, "convert-folder-to-book", {folder_id: id});
          if (!flushBinderBook(runtime, convert)) convert();
        }),
      );
      if (kind === "document" && binder.order.includes(id)) {
        buttons.push(action("New folder from selection…", () => openBinderSelectionFolder(runtime, trigger)));
        buttons.push(action("New book from selection…", () => {
          const locations = new Set(binder.order.map(identity => binder.contents.byId.get(identity)?.folder_id || null));
          openBinderBookForm(runtime, locations.size === 1 ? [...locations][0] : null, trigger, [...binder.order]);
        }));
        if (binder.order.some(identity => binder.contents.byId.get(identity)?.folder_id)) {
          buttons.push(action("Move selection to Drafts", () => binderAction(runtime, "move-selection", {
            document_ids: [...binder.order], document_revisions: binderDocumentRevisions(binder, binder.order), folder_id: null,
          })));
        }
      } else {
        const location = kind === "folder" ? binder.contents.foldersById.get(id)?.parent_id : binder.contents.byId.get(id)?.folder_id;
        if (location) buttons.push(action("Move to Drafts", () => kind === "document" ? placeBinderDraft(runtime, id) :
          binderAction(runtime, "move", {...binderItemFields(binder, kind, id), folder_id: null})));
      }
      if (kind === "document") {
        buttons.push(action("Move to folder…", () => openBinderPlacementForm(runtime, id, trigger)));
        buttons.push(action(group ? binderDestinationLabel("first-drafts-selection", group.length) : "Send to First drafts", () => {
          if (group) moveBinderSelection(runtime, "first-drafts-selection", group);
          else placeBinderDraft(runtime, id, null, true);
        }));
      }
      buttons.push(action("Rename…", () => openBinderRenameForm(binder, kind, id, name, trigger)));
      if (kind !== "folder" || !(binder.contents.sharedFolders.has(id) || binder.contents.bookFolders.has(id) || binder.contents.firstDraftFolders?.has(id))) {
        const trashLabel = group ? binderDestinationLabel("trash-selection", group.length) : "Move to Trash";
        const trash = action(trashLabel, () => {
          if (group) moveBinderSelection(runtime, "trash-selection", group);
          else trashBinderItem(runtime, kind, id);
        });
        trash.className = "binder-menu-trash";
        buttons.push(trash);
      }
    }
    showBinderItemMenu(binder, trigger, label, buttons);
  });
  trigger.className = "binder-item-actions";
  trigger.dataset.binderFileAction = "";
  trigger.title = label;
  trigger.setAttribute("aria-label", label);
  trigger.setAttribute("aria-controls", binder.menu.id);
  trigger.setAttribute("aria-expanded", "false");
  trigger.disabled = binder.locked;
  return trigger;
}

function binderDropTarget(binder, node) {
  const drop = node?.closest?.("[data-binder-drop-folder], [data-binder-trash-drop], [data-binder-first-drafts-drop]");
  if (!drop || !binder.panel.contains(drop) || binder.locked || !binder.drag) return null;
  const {foldersById, byId} = binder.contents;
  const {kind, id, documentIds} = binder.drag;
  const draft = kind === "document" && byId.get(id);
  if (drop.hasAttribute("data-binder-first-drafts-drop")) {
    return draft && !draft.first_draft && !binder.firstDrafts.hidden ? binder.firstDraftsSummary : null;
  }
  if (drop.hasAttribute("data-binder-trash-drop")) {
    if (kind === "document" && (!draft || draft.shared || draft.first_draft) || kind === "folder" &&
        (binder.contents.sharedFolders.has(id) || binder.contents.bookFolders.has(id) || binder.contents.firstDraftFolders?.has(id))) return null;
    return binder.trashSummary;
  }

  const folder = drop.dataset.binderDropFolder || null;
  if (kind === "document" && documentIds?.length) {
    if (documentIds.every(identity => !byId.get(identity)?.first_draft && (byId.get(identity)?.folder_id || null) === folder)) return null;
  } else {
    const current = (kind === "folder" ? foldersById.get(id)?.parent_id : byId.get(id)?.folder_id) || null;
    if (current === folder && !byId.get(id)?.first_draft) return null;
  }
  let ancestor = folder;
  const visited = new Set();
  while (ancestor && !visited.has(ancestor)) {
    if (kind === "folder" && ancestor === id) return null;
    visited.add(ancestor);
    ancestor = foldersById.get(ancestor)?.parent_id;
  }
  return drop;
}

function installWritingBinderDrag(runtime) {
  const {binder, controller: {signal}} = runtime;
  const {panel} = binder;
  function highlight(target) {
    if (target === binder.dropTarget) return;
    binder.dropTarget?.removeAttribute("data-binder-drop-active");
    binder.dropTarget = target;
    target?.setAttribute("data-binder-drop-active", "");
  }
  function clear() {
    highlight(null);
    binder.drag = null;
    binder.rootDrop.hidden = true;
  }
  panel.addEventListener("dragstart", event => {
    const source = event.target.closest("[data-binder-drag-folder], [data-binder-drag-draft]");
    if (!source || !event.dataTransfer || binder.locked) return;
    const folderId = source.dataset.binderDragFolder;
    binder.drag = {kind: folderId ? "folder" : "document", id: folderId || source.dataset.binderDragDraft};
    if (!folderId && binder.order.includes(binder.drag.id) && binder.order.length > 1) {
      binder.drag.documentIds = [...binder.order];
    }
    binder.rootDrop.textContent = binder.drag.documentIds?.length > 1
      ? `Move ${binder.drag.documentIds.length} drafts to Drafts` : "Move to Drafts";
    binder.rootDrop.hidden = false;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(writingBinderDrag, binder.drag.id);
  }, {signal});
  panel.addEventListener("dragover", event => {
    const target = binderDropTarget(binder, event.target);
    highlight(target);
    if (!target || !event.dataTransfer) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }, {signal});
  panel.addEventListener("dragleave", event => {
    if (binder.dropTarget?.contains(event.target) && !binder.dropTarget.contains(event.relatedTarget)) highlight(null);
  }, {signal});
  panel.addEventListener("drop", event => {
    const target = binderDropTarget(binder, event.target);
    const dragged = binder.drag;
    clear();
    if (!target || event.dataTransfer?.getData(writingBinderDrag) !== dragged.id) return;
    event.preventDefault();
    if (target.hasAttribute("data-binder-trash-drop")) {
      if (dragged.documentIds?.length > 1) moveBinderSelection(runtime, "trash-selection", dragged.documentIds);
      else trashBinderItem(runtime, dragged.kind, dragged.id);
    } else if (target.hasAttribute("data-binder-first-drafts-drop")) {
      if (dragged.documentIds?.length > 1) moveBinderSelection(runtime, "first-drafts-selection", dragged.documentIds);
      else placeBinderDraft(runtime, dragged.id, null, true);
    } else {
      const folder_id = target.dataset.binderDropFolder || null;
      if (folder_id) binder.foldersOpen.set(folder_id, true);
      if (dragged.documentIds?.length > 1) binderAction(runtime, "move-selection", {
        document_ids: dragged.documentIds, document_revisions: binderDocumentRevisions(binder, dragged.documentIds), folder_id,
      });
      else if (dragged.kind === "document" && (binder.contents.byId.get(dragged.id)?.shared || binder.contents.byId.get(dragged.id)?.first_draft)) {
        placeBinderDraft(runtime, dragged.id, folder_id);
      } else binderAction(runtime, "move", {...binderItemFields(binder, dragged.kind, dragged.id), folder_id});
    }
  }, {signal});
  panel.addEventListener("dragend", clear, {signal});
}

function showBinderReading(runtime, preview, archived = false) {
  if (runtime.binderHost?.showReading) return runtime.binderHost.showReading(preview, archived);
  const {binder, a4} = runtime;
  if (binder.reading.hidden) binder.draftScroll = [a4.well.scrollLeft, a4.well.scrollTop];
  binder.bookOverviewId = null;
  binder.currentBookSection = "";
  if (binder.bookTools) binder.bookTools.hidden = true;
  binder.closeReading.hidden = false;
  binder.backToBook.hidden = true;
  binder.reading.classList.remove("binder-book-overview");
  binder.bookNotice.hidden = true;
  binder.readingTitle.textContent = archived ? `${preview.title} · First draft` :
    `${preview.count} ${preview.count === 1 ? "draft" : "drafts"} · Reading copy`;
  binder.reading.setAttribute("aria-label", archived ? "Read earlier draft" : "Read selected drafts together");
  binder.closeReading.textContent = archived ? "Close preview" : "Back to draft";
  binder.readingArchive = archived;
  // This fragment is produced by the same server-side allowlist as HTML compilation.
  binder.readingText.innerHTML = preview.html;
  a4.stage.hidden = true;
  runtime.root.classList.remove("binder-book-open-view");
  runtime.root.classList.add("binder-reading-open");
  binder.reading.hidden = false;
  a4.well.scrollTo(0, 0);
  binder.closeReading.focus({preventScroll: true});
  paintWritingBinderCurrent(runtime);
}

function closeBinderReading(runtime, focus = true, {repaintBinder = true} = {}) {
  const {binder, a4} = runtime;
  if (binder.reading.hidden) return;
  const bookOpen = Boolean(binder.bookOverviewId);
  if (bookOpen && flushBinderBook(runtime, () => closeBinderReading(runtime, focus, {repaintBinder}))) return;
  if (bookOpen && typeof closeWritingChapterRecovery === "function") closeWritingChapterRecovery(runtime);
  if (binder.bookTools) binder.bookTools.hidden = true;
  binder.closeReading.hidden = false;
  binder.bookOverviewId = null;
  binder.currentBookSection = "";
  binder.bookViewSignature = null;
  binder.bookPreviewRequest = null;
  binder.bookOutlineRequest = null;
  binder.bookFocusAfterPaint = null;
  binder.backToBook.hidden = !binder.editingBook;
  binder.reading.hidden = true;
  binder.reading.classList.remove("binder-book-overview");
  binder.readingText.replaceChildren();
  runtime.root.classList.remove("binder-reading-open", "binder-book-open-view");
  a4.stage.hidden = false;
  refreshWritingA4(runtime, true);
  a4.well.scrollTo(...binder.draftScroll);
  if (bookOpen && !binder.panel.hidden && repaintBinder) renderWritingBinderTree(runtime);
  if (runtime.anchor && typeof paintAnchor === "function") paintAnchor(runtime);
  if (typeof updateWritingBrowserRecoveryButton === "function") updateWritingBrowserRecoveryButton(runtime);
  if (!focus) return;
  if (bookOpen && !binder.panel.hidden) binder.search.focus({preventScroll: true});
  else if (binder.readingArchive && !binder.panel.hidden) binder.archiveSummary.focus({preventScroll: true});
  else if (!binder.panel.hidden && !binder.read.disabled) binder.read.focus({preventScroll: true});
  else if (runtime.docId) restoreSelection(runtime);
}

function openBinderBook(runtime, bookId, page = "title") {
  const {binder, a4} = runtime;
  const book = binder.contents.booksById.get(bookId);
  if (!book || binder.locked) return;
  if (runtime.binderHost?.openBook) return runtime.binderHost.openBook(book, page);
  if (!binder.bookOverviewId && typeof holdNavigation === "function" &&
      holdNavigation(runtime, () => openBinderBook(runtime, bookId, page))) return;
  if (binder.bookOverviewId && binder.bookOverviewId !== bookId &&
      flushBinderBook(runtime, () => openBinderBook(runtime, bookId, page))) return;
  if (binder.reading.hidden) binder.draftScroll = [a4.well.scrollLeft, a4.well.scrollTop];
  if (binder.bookOverviewId !== bookId) {
    if (typeof closeWritingChapterRecovery === "function") closeWritingChapterRecovery(runtime);
    binder.bookPreview = null;
    binder.bookPreviewRequest = null;
    binder.bookDetails?.remove?.(); binder.bookDetails = null;
    binder.bookDirty = new Map();
    binder.bookMetaDirty = false; binder.bookEditRevision = null; binder.bookSaveError = false;
    binder.bookSaveRetryable = false;
    binder.bookCover = null; binder.bookContentsSheet = null;
    binder.bookNextEntry = null; binder.bookOutlineRequest = null; binder.bookFocusAfterPaint = null;
    binder.bookPages = new Map(); binder.bookBodies = new Map(); binder.bookTitles = new Map();
    binder.bookCitations = new Map(); binder.chapterSelection = null; binder.chapterHistory = null;
    binder.bookFields = {}; binder.bookLayoutDraft = null;
    binder.currentBookSection = "";
    binder.activeBookBody = null; binder.bookRange = null;
  }
  const initial = runtime.initialBookManuscript;
  if (initial?.book_id === bookId && initial.book_revision === book.revision && Array.isArray(initial.sections)) {
    binder.bookPreview = initial;
    binder.bookPreviewRequest = binderBookVersions(book);
  }
  binder.bookOverviewId = bookId;
  binder.bookViewSignature = null;
  binder.booksOpen.set(bookId, true);
  binder.readingArchive = false;
  binder.readingTitle.textContent = "";
  binder.reading.setAttribute("aria-label", "Book manuscript");
  binder.reading.classList.add("binder-book-overview");
  binder.closeReading.hidden = true;
  binder.backToBook.hidden = true;
  binder.bookNotice.hidden = true;
  a4.stage.hidden = true;
  runtime.root.classList.add("binder-reading-open", "binder-book-open-view");
  binder.reading.hidden = false;
  paintBinderBook(runtime);
  if (runtime.anchor && typeof paintAnchor === "function") paintAnchor(runtime);
  if (!binder.panel.hidden) renderWritingBinderTree(runtime);
  if (runtime.bookModePosition?.bookId !== bookId) {
    jumpToBinderBookPage(runtime, binder.bookPages.has(page) ? page : [...binder.bookPages.keys()][0]);
  }
}

const binderBookPartTypes = {
  front_matter: "Front matter", part: "Part", chapter: "Chapter", subheading: "Subheading", back_matter: "Back matter",
};
const binderBookLastBody = book => [...book.sections].reverse().find(row => ["chapter", "part", "subheading"].includes(row.kind));
const binderBookLayout = book => ({title_page: true, contents_page: true,
  title_page_title: "Title page", contents_title: "Contents", ...(book.layout || {})});

function binderBookSectionTree(book) {
  const rows = new Map(book.sections.map(section => [section.id, section])), parents = new Map(), children = new Map();
  for (const section of book.sections) {
    let parent = section.parent_section_id || section.parent_part_id || null;
    const visited = new Set([section.id]);
    for (let cursor = parent; cursor;) {
      if (visited.has(cursor) || !["part", "chapter", "subheading"].includes(rows.get(cursor)?.kind)) { parent = null; break; }
      visited.add(cursor); cursor = rows.get(cursor).parent_section_id || rows.get(cursor).parent_part_id;
    }
    parents.set(section.id, parent);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(section);
  }
  return {rows, parents, children};
}

function binderBookStructureRows(sections) {
  return sections.map(section => ({id: section.id, kind: section.kind,
    ...(section.parent_section_id || section.parent_part_id ? {parent_section_id: section.parent_section_id || section.parent_part_id} :
      Object.prototype.hasOwnProperty.call(section, "parent_section_id") || Object.prototype.hasOwnProperty.call(section, "parent_part_id") ?
        {parent_section_id: null} : {})}));
}

function binderBookMoveSection(book, sectionId, offset) {
  const tree = binderBookSectionTree(book), parent = tree.parents.get(sectionId);
  const siblings = tree.children.get(parent) || [], index = siblings.findIndex(row => row.id === sectionId);
  const neighbor = siblings[index + offset];
  if (!neighbor) return null;
  const subtree = identity => {
    const result = new Set([identity]);
    for (const child of tree.children.get(identity) || []) for (const nested of subtree(child.id)) result.add(nested);
    return result;
  };
  const movedIds = subtree(sectionId), neighborIds = subtree(neighbor.id);
  const moved = book.sections.filter(row => movedIds.has(row.id));
  const remaining = book.sections.filter(row => !movedIds.has(row.id));
  const target = offset < 0 ? remaining.findIndex(row => row.id === neighbor.id) :
    remaining.findLastIndex(row => neighborIds.has(row.id)) + 1;
  remaining.splice(target, 0, ...moved);
  return binderBookStructureRows(remaining);
}

function openBinderBookSection(runtime, section, bookId) {
  if (!section.available || runtime.binder.locked) return;
  if (runtime.binderHost?.openSection) return runtime.binderHost.openSection(section, bookId);
  if (runtime.binder.bookOverviewId !== bookId) openBinderBook(runtime, bookId, section.id);
  else jumpToBinderBookPage(runtime, section.id);
}

function binderBookAction(runtime, bookId, operation, fields = {}) {
  const book = runtime.binder.contents.booksById.get(bookId);
  if (!book) return;
  if (typeof sharedBinderBookActionAllowed === "function" && !sharedBinderBookActionAllowed(book, operation)) {
    binderBookStatus(runtime, "This action is available in a private Book.", true); return;
  }
  if (!["book-save", "book-preview"].includes(operation) &&
      flushBinderBook(runtime, () => binderBookAction(runtime, bookId, operation, fields))) return;
  binderAction(runtime, operation, {book_id: bookId, book_revision: book.revision,
    ...(book.shared ? {remote_scope: book._remote_scope} : {}),
    ...(runtime.binder.bookOverviewId === bookId ? {book_manuscript: true} : {}), ...fields});
}

function binderBookForm(label) {
  const disclosure = element("details", undefined, "binder-book-form");
  const form = element("form");
  disclosure.append(element("summary", label), form);
  return {disclosure, form};
}
function binderBookField(form, name, tag, value, limit = 0) {
  const label = element("label", name), input = element(tag);
  if (limit) input.maxLength = limit;
  label.append(input); form.append(label); input.value = value;
  return input;
}
function binderBookSubmit(form, label, action) {
  const submit = element("button", label); submit.type = "submit"; form.append(submit);
  form.addEventListener("submit", event => { event.preventDefault(); action(); });
  return submit;
}

function binderBookEditingTarget(runtime) {
  const binder = runtime.binder;
  return binder?.bookOverviewId && !binder.reading.hidden && binder.activeBookBody?.isConnected &&
    binder.activeBookBody.contentEditable === "true" ? binder.activeBookBody : null;
}
function binderBookSearchContext(runtime) {
  const binder = runtime.binder;
  const book = binder?.bookOverviewId && binder.contents.booksById.get(binder.bookOverviewId);
  if (!book || binder.reading.hidden) return null;
  const body = binderBookEditingTarget(runtime);
  const section = body && book.sections.find(part => part.id === body.dataset.bookSection);
  const current = body && typeof writingSelectionRange === "function" && writingSelectionRange(body);
  const range = body && (rangeInPaper(body, current) ? current :
    rangeInPaper(body, binder.bookRange) ? binder.bookRange : null);
  return {book, body, section, range};
}
function binderBookScanFields(runtime, scope, context = binderBookSearchContext(runtime)) {
  if (!context || !["book", "chapter", "passage", "query"].includes(scope)) return null;
  const {book} = context;
  let {section} = context;
  if (["chapter", "passage"].includes(scope) && (!section || !section.available)) return null;
  let sections = scope === "passage" ? [section] : book.sections;
  if (scope === "chapter") {
    const tree = binderBookSectionTree(book);
    while (section && section.kind !== "chapter") section = tree.rows.get(tree.parents.get(section.id));
    if (!section) return null;
    sections = [];
    const collect = row => { sections.push(row); for (const child of tree.children.get(row.id) || []) collect(child); };
    collect(section);
  }
  if (scope !== "query" && (!sections.length || sections.some(part => !part.available))) return null;
  return {studio_book_id: book.id, studio_book_revision: book.revision, studio_scan_scope: scope,
    ...(book.shared ? {studio_book_scope: book._remote_scope} : {}),
    studio_section_id: ["chapter", "passage"].includes(scope) ? section.id : "",
    studio_document_revisions: Object.fromEntries(sections.filter(part => part.available)
      .map(part => [part.document_id, part.revision]))};
}
function binderBookScanSelection(runtime, context = binderBookSearchContext(runtime)) {
  if (!context?.body || !context.range) return null;
  const editing = Object.assign(Object.create(runtime), {paper: context.body, range: context.range});
  let range = context.range;
  if (range.collapsed) {
    const block = topBlock(context.body, range.startContainer);
    if (!block) return null;
    range = context.body.ownerDocument.createRange();
    range.selectNodeContents(block);
  }
  return passageSelection(editing, range, writingSearchTextLimit);
}
function matchingBinderBookScan(runtime, progress) {
  const bookOpen = Boolean(runtime.binder?.bookOverviewId);
  if (!bookOpen && !progress?.studio_book_id) return true;
  if (!bookOpen || !progress?.studio_book_id) return false;
  const context = binderBookSearchContext(runtime);
  if (!context) return false;
  const section = context?.book.sections.find(part => part.id === progress.studio_section_id);
  const fields = binderBookScanFields(runtime, progress.studio_scan_scope, {...context, section});
  if (!fields) return false;
  // A passage/chapter result remains tied to its original chapter even after
  // moving the caret to another chapter; changes to the saved source retire it.
  if (["chapter", "passage"].includes(progress.studio_scan_scope)) {
    if (!section?.available) return false;
    fields.studio_section_id = section.id;
    if (progress.studio_scan_scope === "passage") fields.studio_document_revisions = {[section.document_id]: section.revision};
  }
  return fields.studio_book_id === progress.studio_book_id &&
    JSON.stringify(fields.studio_book_scope || null) === JSON.stringify(progress.studio_book_scope || null) &&
    fields.studio_book_revision === progress.studio_book_revision &&
    Object.keys(fields.studio_document_revisions).length === Object.keys(progress.studio_document_revisions || {}).length &&
    Object.entries(fields.studio_document_revisions).every(([id, version]) => progress.studio_document_revisions[id] === version);
}
function binderBookSearchProgressFields(progress) {
  return Object.fromEntries(["studio_book_id", "studio_book_revision", "studio_scan_scope", "studio_section_id",
    "studio_document_revisions"].map(field => [field, progress[field]]));
}
function scanBinderBook(runtime, scope, live = false) {
  const context = binderBookSearchContext(runtime);
  const fields = binderBookScanFields(runtime, scope, context);
  const selection = scope === "passage" ? binderBookScanSelection(runtime, context) : null;
  if (!fields || scope === "passage" && !selection) {
    status(runtime, scope === "book" ? "Restore unavailable chapters before scanning the whole Book." :
      "Place the cursor or select text in a chapter to scan it.", true);
    return;
  }
  const query = scope === "query" ? runtime.query.value.trim() : selection?.selection.text || "";
  if (scope === "query" && !query || live && scope === "passage" && query.length < 48) return;
  const captured = {...fields, ...(selection ? {block_id: selection.blockId, studio_selection: selection.selection} : {})};
  const perform = () => {
    const latest = binderBookSearchContext(runtime);
    if (!latest || latest.book.id !== captured.studio_book_id) return;
    const chosen = ["chapter", "passage"].includes(scope) ? latest.book.sections.find(part => part.id === captured.studio_section_id) : latest.section;
    const current = binderBookScanFields(runtime, scope, {...latest, section: chosen});
    if (!current) return;
    // The chosen passage is frozen at the click, never replaced with a later
    // caret selection. The server validates it against the newly saved chapter.
    const source = {...current, studio_section_id: captured.studio_section_id,
      ...(selection ? {block_id: captured.block_id, studio_selection: captured.studio_selection} : {})};
    const settings = writingSearchOptions(runtime);
    const signature = JSON.stringify([runtime.searchKind, scope, source, settings, query]);
    if (live && (signature === runtime.lastScan || runtime.panel.hidden || runtime.suggestionPane.hidden || !runtime.live.checked)) return;
    runtime.lastScan = signature; runtime.lastSearchScope = scope; runtime.hasSearched = true;
    selectTab(runtime, "suggestions");
    if (["scan", "scan-deeper"].includes(runtime.queued?.type)) runtime.queued = null;
    if (typeof beginWritingScanFeedback === "function") beginWritingScanFeedback(runtime, scope);
    send(runtime, "scan", {query, scope, search_kind: runtime.searchKind, ...source, ...settings,
      ...(runtime.asyncSearch ? {background_search: true} : {})});
    paintResults(runtime);
  };
  if (!flushBinderBook(runtime, perform)) perform();
}
function binderBookDirty(runtime) {
  const binder = runtime.binder;
  return Boolean(binder?.bookOverviewId && (binder.bookMetaDirty || binder.bookDirty?.size || binder.bookSent));
}
function binderBookStatus(runtime, text, error = false) {
  if (!runtime.binder.bookStatus) return;
  runtime.binder.bookStatus.textContent = text;
  runtime.binder.bookStatus.toggleAttribute("data-error", error);
}
function markBinderBookChanged(runtime, body = null, {typing = false, textOnly = false, textBlock = null} = {}) {
  const binder = runtime.binder;
  if (!binder?.bookOverviewId) return;
  const activeBook = binder.contents.booksById.get(binder.bookOverviewId);
  if (typeof sharedBinderBookEditable === "function" && !sharedBinderBookEditable(activeBook)) return;
  if (binder.bookEditRevision == null) binder.bookEditRevision = activeBook?.revision;
  if (body?.dataset.bookSection) {
    const section = activeBook?.sections.find(row => row.id === body.dataset.bookSection);
    if (typeof captureWritingChapterRecovery === "function") captureWritingChapterRecovery(runtime, activeBook, section, body, textBlock);
    if (!textOnly && !binder.bookComposing && typeof normalizeBlocks === "function") normalizeBlocks(body);
    if (!textOnly && typeof preserveWritingParagraphStyles === "function") {
      preserveWritingParagraphStyles(Object.assign(Object.create(runtime), {paper: body}));
    }
    if (section && !binder.bookDirty.has(section.id)) binder.bookDirty.set(section.id, {revision: body.bookBodyVersion ?? section.revision});
  } else binder.bookMetaDirty = true;
  binderBookStatus(runtime, "Unsaved");
  if (typeof journalSharedBinderBook === "function") journalSharedBinderBook(runtime);
  if (typeof resumeSharedBinderBook === "function") resumeSharedBinderBook(runtime);
  clearTimeout(binder.bookPaintTimer);
  binder.bookPaintTimer = 0;
  const bookId = binder.bookOverviewId;
  const paint = () => {
    binder.bookPaintTimer = 0;
    if (binder.bookOverviewId !== bookId) return;
    if (runtime.anchor && typeof paintAnchor === "function") paintAnchor(runtime);
    if (typeof paintOutline === "function") paintOutline(runtime);
  };
  if (typing) binder.bookPaintTimer = setTimeout(paint, 180);
  else paint();
  if (typeof refreshBookPagination === "function") refreshBookPagination(runtime);
  clearTimeout(binder.bookSaveTimer);
  binder.bookSaveTimer = setTimeout(() => {
    binder.bookSaveTimer = 0;
    if (!binder.bookComposing) flushBinderBook(runtime);
  }, 650);
}
function captureBinderBook(runtime) {
  const binder = runtime.binder, book = binder.contents.booksById.get(binder.bookOverviewId);
  if (!book) return null;
  const title = binder.bookFields?.title?.textContent.trim() || book.title;
  const author = binder.bookFields?.author?.textContent.trim() || "";
  const layout = {...binderBookLayout(book), ...binder.bookLayoutDraft};
  const subtitle = binder.bookFields?.subtitle?.textContent.trim();
  // Empty subtitles are omitted at rest. Retain an explicit clear through the
  // save acknowledgement so the same edit does not get queued twice.
  if (subtitle !== undefined && (subtitle || layout.subtitle || Object.hasOwn(binder.bookSent?.layout || {}, "subtitle"))) {
    layout.subtitle = subtitle;
  }
  if (binder.bookFields?.contents) layout.contents_title = binder.bookFields.contents.textContent.trim() || "Contents";
  for (const section of book.sections) {
    const body = binder.bookBodies.get(section.id);
    if (body?.bookLoaded && binder.bookDirty?.has(section.id) && typeof preserveWritingParagraphStyles === "function") {
      preserveWritingParagraphStyles(Object.assign(Object.create(runtime), {paper: body}));
    }
  }
  const edits = book.sections.filter(section => binder.bookDirty?.has(section.id)).map(section => ({
    id: section.id, revision: binder.bookDirty.get(section.id)?.revision ?? binder.bookBodies.get(section.id)?.bookBodyVersion ?? section.revision,
    title: binder.bookTitles?.has(section.id) ? binder.bookTitles.get(section.id).textContent.trim() : section.title,
    ...(binder.bookBodies.get(section.id)?.bookLoaded ?
      (typeof captureBinderBookCitations === "function" ? captureBinderBookCitations(runtime, section, binder.bookBodies.get(section.id)) :
        {html: binder.bookBodies.get(section.id).innerHTML}) : {}),
  }));
  return {book_id: book.id, book_revision: binder.bookEditRevision ?? book.revision, title, author, layout, edits,
    ...(book.shared ? {remote_scope: book._remote_scope} : {})};
}
function flushBinderBook(runtime, resume = null) {
  const binder = runtime.binder;
  if (!binder?.bookOverviewId || (!binderBookDirty(runtime) && !binder.bookComposing)) return false;
  if (resume) binder.bookResume = resume;
  const book = binder.contents.booksById.get(binder.bookOverviewId);
  if (book?.shared && typeof sharedBinderBookScope === "function" &&
      (!sharedBinderBookEditable(book) || binder.sharedBook?.scope !== sharedBinderBookScope(book))) {
    if (binder.sharedBook) sharedBinderBookRecovery(runtime, binder.sharedBook, "Connect to this Book’s editing workspace before saving.");
    return true;
  }
  clearTimeout(binder.bookSaveTimer); binder.bookSaveTimer = 0;
  if (runtime.pending || binder.bookSent || binder.bookComposing || binder.bookSaveError) return true;
  const snapshot = captureBinderBook(runtime);
  if (!snapshot) return false;
  binder.bookSent = snapshot;
  if (typeof journalSharedBinderBook === "function") journalSharedBinderBook(runtime);
  binderBookStatus(runtime, "Saving…");
  send(runtime, "binder", {operation: "book-save", ...snapshot});
  return true;
}

function holdBinderBookNavigation(runtime, resume) {
  const binder = runtime.binder;
  if (binder.bookSaveError) {
    if (!binder.bookSaveRetryable) {
      binder.bookNotice?.scrollIntoView?.({block: "nearest"});
      return true;
    }
    // Only a fresh user gesture retries an interrupted write. Keep the Book
    // and chapter revisions captured when these edits began.
    binder.bookSaveError = false;
    binder.bookSaveRetryable = false;
    binder.bookNotice.hidden = true;
  }
  const saving = flushBinderBook(runtime);
  if (!saving && !runtime.pending && !runtime.queued && !binder.bookResume) return false;
  // A tab click and an editing command can both be waiting for the same save.
  // The editing command owns bookResume and must finish before the tab leaves.
  binder.bookTabNavigation = resume;
  return true;
}

function finishBinderBookNavigation(runtime) {
  const binder = runtime.binder, resume = binder.bookTabNavigation;
  if (!resume) return;
  if (binder.bookSaveError || !binder.bookOverviewId || !runtime.root.isConnected) {
    binder.bookTabNavigation = null;
    return;
  }
  if (runtime.pending || runtime.queued || binder.bookResume || flushBinderBook(runtime)) return;
  binder.bookTabNavigation = null;
  resume();
}

function acknowledgeBinderBook(runtime, ack) {
  const binder = runtime.binder;
  if (!binder.bookOverviewId) return;
  if (typeof acknowledgeSharedBinderBook === "function" && acknowledgeSharedBinderBook(runtime, ack)) {
    binder.sharedBookHandledAck = ack; return;
  }
  const saved = ack?.binder_book_organized || ack?.binder_book_linked || ack?.binder_book_saved || ack?.binder_book_outline;
  if ((ack?.error || ack?.binder_error) && binder.bookSent) {
    binder.bookSent = null;
    binder.bookSaveError = true;
    binder.bookSaveRetryable = ack.binder_save_retryable === true;
    binderBookStatus(runtime, "Could not save", true);
    return;
  }
  if (!saved || saved.book?.id !== binder.bookOverviewId) return;
  const sent = binder.bookSent, current = captureBinderBook(runtime);
  if (sent && current) {
    if (current.title === sent.title && current.author === sent.author &&
        JSON.stringify(current.layout) === JSON.stringify(sent.layout)) binder.bookMetaDirty = false;
    for (const edit of sent.edits) {
      const savedSection = saved.book.sections.find(row => row.id === edit.id);
      const body = binder.bookBodies?.get(edit.id);
      if (body && savedSection) body.bookBodyVersion = savedSection.revision;
      const dirty = binder.bookDirty.get(edit.id);
      if (dirty && savedSection) dirty.revision = savedSection.revision;
      const now = current.edits.find(row => row.id === edit.id);
      const authoredEdit = value => value && Object.fromEntries(Object.entries(value).filter(([key]) => key !== "revision"));
      if (now && JSON.stringify(authoredEdit(now)) === JSON.stringify(authoredEdit(edit))) {
        binder.bookDirty.delete(edit.id);
      }
    }
  }
  binder.bookSent = null;
  binder.bookEditRevision = binder.bookMetaDirty || binder.bookDirty.size ? saved.book.revision : null;
  binder.bookSaveError = false;
  if (saved.manuscript) binder.bookPreview = saved.manuscript;
  if (saved.book) binder.bookPreviewRequest = binderBookVersions(saved.book);
  if (!binder.bookMetaDirty) binder.bookLayoutDraft = null;
  if (saved.book) binder.contents.booksById.set(saved.book.id, saved.book);
  if (ack.binder_book_outline) finishBinderBookOutline(runtime, saved);
  if (saved.removed_section_id && (!ack.binder_book_organized ||
      [saved.source_book_id, saved.destination_book_id].includes(binder.bookOverviewId))) binder.bookFocusAfterPaint = {
    section: saved.focus_section_id || "", contents: true, collapse: true,
  };
  binderBookStatus(runtime, binder.bookDirty.size || binder.bookMetaDirty ? "Unsaved" : "Saved");
  queueMicrotask(() => {
    if (binder.bookDirty.size || binder.bookMetaDirty) flushBinderBook(runtime);
    else if (binder.bookResume) { const resume = binder.bookResume; binder.bookResume = null; resume(); }
  });
}

function jumpToBinderBookPage(runtime, identity, blockId = "") {
  if (runtime.binderHost?.jumpToPage) return runtime.binderHost.jumpToPage(identity, blockId);
  if (runtime.bookModePosition?.bookId === runtime.binder?.bookOverviewId) return;
  const {binder} = runtime;
  const page = binder.bookPages?.get(identity);
  if (!page) return;
  setWritingBinderBookPosition(runtime, binder.bookOverviewId, identity);
  refreshBinderBookContents(runtime);
  const source = binder.bookBodies?.get(identity);
  const target = blockId ? [...(source?.querySelectorAll("[data-block-id]") || [])].find(node => node.dataset.blockId === blockId) :
    binder.bookTitles?.get(identity) || page.querySelector("[data-book-heading]");
  scrollBinderBookField(runtime, target || page, {top: identity === "title"});
  target?.focus({preventScroll: true});
}
function scrollBinderBookField(runtime, field, {nearest = false, top = false} = {}) {
  const {well} = runtime.a4;
  const bounds = field.getBoundingClientRect(), frame = well.getBoundingClientRect();
  if (nearest && bounds.top >= frame.top + 22 && bounds.bottom <= frame.bottom - 22) return;
  const offset = nearest && bounds.top >= frame.top + 22 ? bounds.bottom - frame.bottom + 22 : bounds.top - frame.top - 22;
  well.scrollTo(well.scrollLeft, top ? 0 : Math.max(0, well.scrollTop + offset));
}
function binderBookSheet(kind, heading, caption) {
  const sheet = element("section", undefined, `binder-book-sheet binder-book-${kind}`);
  const title = element(kind === "cover" ? "h1" : "h2", heading);
  title.dataset.bookHeading = "";
  if (caption) sheet.append(element("p", caption, "binder-book-kicker"));
  sheet.append(title);
  return {sheet, title};
}
function inlineBinderBookField(runtime, field, label, changed, {multiline = false, onEnter = null} = {}) {
  field.contentEditable = multiline ? "true" : "plaintext-only";
  field.setAttribute("contenteditable", field.contentEditable);
  field.setAttribute("role", "textbox"); field.setAttribute("aria-label", label);
  field.setAttribute("aria-multiline", String(multiline)); field.spellcheck = true;
  field.addEventListener("compositionstart", () => { runtime.binder.bookComposing = true; });
  field.addEventListener("compositionend", () => { runtime.binder.bookComposing = false; changed(); });
  let nativeNode = null, nativeRecords = [];
  const observer = multiline && typeof MutationObserver === "function" ?
    new MutationObserver(records => { nativeRecords.push(...records); }) : null;
  if (observer) {
    field.addEventListener("beforeinput", event => {
      observer.disconnect(); nativeNode = null; nativeRecords = [];
      if (event.defaultPrevented || event.isComposing || runtime.binder.bookComposing ||
          !["insertText", "deleteContentBackward", "deleteContentForward"].includes(event.inputType)) return;
      const range = typeof writingSelectionRange === "function" && writingSelectionRange(field);
      if (!range?.collapsed || range.startContainer.nodeType !== 3) return;
      nativeNode = range.startContainer;
      observer.observe(field, {characterData: true, childList: true, attributes: true, subtree: true});
    });
    runtime.controller?.signal.addEventListener("abort", () => observer.disconnect(), {once: true});
  }
  field.addEventListener("input", event => {
    const records = observer ? nativeRecords.concat(observer.takeRecords()) : [];
    observer?.disconnect();
    const textOnly = Boolean(nativeNode && records.length &&
      records.every(record => record.type === "characterData" && record.target === nativeNode));
    const textBlock = textOnly && typeof topBlock === "function" ? topBlock(field, nativeNode) : null;
    nativeNode = null; nativeRecords = [];
    changed(event, {textOnly, textBlock, typing: Boolean(multiline && event.inputType && !event.isComposing)});
  });
  field.addEventListener("focusout", () => { if (!runtime.binder.bookComposing) flushBinderBook(runtime); });
  if (!multiline) {
    const enter = event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          runtime.binder.bookComposing || event.cancelable === false) return;
      event.preventDefault();
      if (event.repeat) return;
      if (!onEnter?.()) field.blur?.();
      flushBinderBook(runtime);
    };
    field.addEventListener("keydown", event => { if (event.key === "Enter") enter(event); });
    if (onEnter) field.addEventListener("beforeinput", event => {
      if (["insertParagraph", "insertLineBreak"].includes(event.inputType)) enter(event);
    });
  }
  return field;
}
function paintBinderBookSubtitle(field, subtitle) {
  if (field.textContent.trim() !== subtitle) field.textContent = subtitle;
  field.toggleAttribute("data-empty", !subtitle);
}
function binderBookCover(runtime, book) {
  const {sheet, title} = binderBookSheet("cover", book.title);
  title.className = "binder-book-title";
  title.setAttribute("aria-description", "Press Enter to edit the optional subtitle.");
  const subtitle = element("p", "", "binder-book-subtitle");
  subtitle.setAttribute("aria-placeholder", "Subtitle");
  paintBinderBookSubtitle(subtitle, binderBookLayout(book).subtitle || "");
  const author = element("p", book.author || "", "binder-book-author");
  author.dataset.placeholder = "Author";
  const enterField = field => () => {
    if (runtime.binder.locked || field.contentEditable !== "plaintext-only") return false;
    focusBinderBookField(field, {collapse: true});
    scrollBinderBookField(runtime, field, {nearest: true});
    return true;
  };
  inlineBinderBookField(runtime, title, "Book title", () => markBinderBookChanged(runtime), {onEnter: enterField(subtitle)});
  inlineBinderBookField(runtime, subtitle, "Book subtitle", () => {
    subtitle.toggleAttribute("data-empty", !subtitle.textContent.trim());
    markBinderBookChanged(runtime);
  }, {onEnter: enterField(author)});
  const syncLayout = () => { if (typeof refreshBookPagination === "function") refreshBookPagination(runtime); };
  subtitle.addEventListener("focusin", syncLayout);
  subtitle.addEventListener("focusout", syncLayout);
  inlineBinderBookField(runtime, author, "Book author", () => markBinderBookChanged(runtime));
  sheet.append(subtitle, author);
  runtime.binder.bookFields = {title, subtitle, author};
  return sheet;
}
function binderBookVersions(book) {
  return JSON.stringify([book.id, book.revision, book.sections.map(({id, revision, available}) => [id, revision, available])]);
}
function requestBinderBookPreview(runtime, book) {
  const {binder} = runtime, version = binderBookVersions(book);
  if (binder.bookPreviewRequest === version || binder.bookSent) return;
  binder.bookPreviewRequest = version;
  queueMicrotask(() => {
    const current = binder.contents.booksById.get(book.id);
    if (!current || binder.bookOverviewId !== book.id || binder.bookPreviewRequest !== version) return;
    if (runtime.pending || binder.locked) { binder.bookPreviewRequest = null; return; }
    binderBookAction(runtime, book.id, "book-preview");
  });
}
function paintBinderBookBodies(runtime, book) {
  const binder = runtime.binder;
  const preview = binder.bookPreview?.book_id === book.id ? binder.bookPreview.sections : null;
  const available = new Map((preview || []).map(part => [part.id, part]));
  for (const section of book.sections) {
    const body = binder.bookBodies?.get(section.id);
    if (!body) continue;
    const saved = available.get(section.id);
    const paintCitations = () => {
      if (body.bookLoaded && typeof paintBinderBookCitations === "function") {
        paintBinderBookCitations(runtime, book, section, saved, body, binder.bookPages.get(section.id));
      }
    };
    if (binder.bookDirty?.has(section.id) || binder.bookComposing) { paintCitations(); continue; }
    const loaded = saved?.revision === section.revision && typeof saved?.html === "string";
    if (loaded && body.bookBodyVersion === saved?.revision && body.bookLoaded) { paintCitations(); continue; }
    if (!loaded) {
      body.contentEditable = "false";
      body.setAttribute("contenteditable", "false");
      if (!body.bookHasSource) body.textContent = !section.available ? "This draft is unavailable in Studio." : saved?.html === null
        ? "This chapter is too large to open in the assembled manuscript." : "Loading…";
      body.bookLoaded = false;
      continue;
    }
    // The private Studio store sanitises saved markup. Preserve every authored block,
    // including opening text that happens to match its chapter title.
    body.innerHTML = saved.html || "<p><br></p>";
    if (typeof adoptWritingParagraphStyles === "function") {
      adoptWritingParagraphStyles(Object.assign(Object.create(runtime), {paper: body}));
    }
    body.bookBodyVersion = saved.revision; body.bookLoaded = true; body.bookHasSource = true;
    body.contentEditable = "true"; body.setAttribute("contenteditable", "true");
    paintCitations();
  }
}
function createBinderBookOutline(runtime, kind, afterSection = "", title = "", options = {}) {
  const binder = runtime.binder, bookId = binder.bookOverviewId;
  const book = binder.contents.booksById.get(bookId);
  if (!book || binder.locked || options.entry && binder.bookOutlineRequest?.entry === options.entry) return;
  if (flushBinderBook(runtime, () => {
    if (binder.bookOverviewId === bookId) createBinderBookOutline(runtime, kind, afterSection, title, options);
  })) return;
  if (typeof sharedBinderBookActionAllowed === "function" && !sharedBinderBookActionAllowed(book, "book-outline")) return;
  const section = book.sections.find(row => row.id === afterSection);
  binder.bookOutlineRequest = {...options, title};
  binderBookAction(runtime, bookId, "book-outline", {
    entry_kind: kind, entry_title: title || (kind === "part" ? "Untitled part" : kind === "heading" ? "Untitled heading" : "Untitled chapter"),
    after_section_id: afterSection, ...(options.parent ? {parent_section_id: options.parent} : {}),
    ...(kind === "heading" && section ? {document_revision: section.revision} : {}),
  });
}
function finishBinderBookOutline(runtime, saved) {
  const binder = runtime.binder, request = binder.bookOutlineRequest;
  binder.bookOutlineRequest = null;
  if (!saved?.section_id || !request) return;
  if (request.entry?.textContent.trim() === request.title) request.entry.textContent = "";
  binder.bookFocusAfterPaint = {section: saved.section_id, block: saved.block_id,
    contents: request.contents, collapse: request.contents && Boolean(request.title)};
}
function binderBookContentsRow(runtime, section, title, block = null, outlineRow = null) {
  const binder = runtime.binder;
  const row = element("li", undefined, `binder-book-page${block || section.kind === "subheading" ? " binder-book-subheading" : section.kind === "part" ? " binder-book-part-entry" : ""}`);
  const depth = Math.max(0, Number(outlineRow?.level || 1) - 1);
  row.dataset.bookContentsDepth = String(depth);
  row.dataset.bookContentsParent = outlineRow?.parent_section_id || "";
  row.style.setProperty("--book-contents-depth", String(depth));
  row.dataset.bookContentsKind = block ? "heading" : section.kind;
  row.dataset.bookContentsSection = section.id;
  if (block) {
    row.dataset.bookContentsBlock = outlineRow?.block || block.dataset.blockId;
    row.dataset.bookOutlineLevel = String(outlineRow?.heading_level || 2);
  }
  const field = element("span", title, "binder-book-contents-title");
  if (block) field.dataset.placeholder = "Subheading…";
  const partLabel = section.kind === "part" ? `Part ${binder.contents.booksById.get(binder.bookOverviewId).sections.filter(row => row.kind === "part").findIndex(row => row.id === section.id) + 1}` : "";
  if (!block && partLabel && !title) field.dataset.placeholder = partLabel;
  field.dataset.bookOutlineTitle = section.id;
  if (block) field.dataset.bookOutlineBlock = outlineRow?.block || block.dataset.blockId;
  if (outlineRow?.heading_index != null) field.dataset.bookOutlineIndex = String(outlineRow.heading_index);
  field.contentEditable = "plaintext-only";
  field.setAttribute("contenteditable", "plaintext-only"); field.setAttribute("role", "textbox");
  field.setAttribute("aria-label", `${block ? "Subheading" : binderBookPartTypes[section.kind]} title`);
  const update = () => {
    const text = field.textContent.trim();
    if (block) block.textContent = text;
    else if (binder.bookTitles?.get(section.id)) binder.bookTitles.get(section.id).textContent = text;
    markBinderBookChanged(runtime, binder.bookBodies.get(section.id));
  };
  field.addEventListener("input", update);
  field.addEventListener("compositionstart", () => { binder.bookComposing = true; });
  field.addEventListener("compositionend", () => { binder.bookComposing = false; update(); });
  field.addEventListener("focusout", () => { if (!binder.bookComposing) flushBinderBook(runtime); });
  field.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (["Backspace", "Delete"].includes(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey &&
        typeof binderBookContentsEntrySelected === "function" && binderBookContentsEntrySelected(field)) {
      event.preventDefault();
      deleteBinderBookContentsEntry(runtime, outlineRow || {
        section: section.id, block: block?.dataset.blockId || "", kind: block ? "heading" : section.kind,
      });
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) createBinderBookOutline(runtime, block ? "heading" : "chapter", section.id, "", {contents: true});
    } else if (event.key === "Tab" && !event.shiftKey && section.kind === "chapter") {
      event.preventDefault();
      if (!event.repeat) createBinderBookOutline(runtime, "heading", section.id, "", {contents: true});
    } else if (event.key === "Tab" && event.shiftKey && block) {
      event.preventDefault(); binder.bookOutlineFields?.get(section.id)?.focus({preventScroll: true});
    }
  });
  const navigate = () => outlineRow && typeof navigateBinderBookOutline === "function" ?
    navigateBinderBookOutline(runtime, outlineRow) : jumpToBinderBookPage(runtime, section.id, block?.dataset.blockId);
  field.addEventListener("dblclick", navigate);
  const jump = makeButton("—", navigate);
  jump.title = `Go to ${title || partLabel}`; jump.setAttribute("aria-label", jump.title);
  jump.className = "binder-book-contents-jump";
  jump.dataset.bookPageRef = section.id;
  jump.dataset.bookPageBlock = block?.dataset.blockId || "";
  if (outlineRow?.heading_index != null) jump.dataset.bookPageHeadingIndex = String(outlineRow.heading_index);
  row.append(field, jump);
  if (!block) binder.bookOutlineFields.set(section.id, field);
  return row;
}
function refreshBinderBookContents(runtime, force = false) {
  const binder = runtime.binder, book = binder.contents.booksById.get(binder.bookOverviewId);
  if (!book || !binder.bookContentsList) return;
  const active = binder.reading.getRootNode().activeElement;
  if (!force && active?.closest?.(".binder-book-contents-title")) return;
  binder.bookOutlineFields = new Map();
  const rows = [];
  const outlineRows = typeof binderBookOutlineRows === "function" ? binderBookOutlineRows(runtime) : null;
  const tree = binderBookSectionTree(book);
  const sectionDepth = section => {
    let depth = 0, parent = tree.parents.get(section.id);
    while (parent) { depth++; parent = tree.parents.get(parent); }
    return depth;
  };
  for (const section of book.sections) {
    const title = binder.bookTitles?.get(section.id)?.textContent.trim() || section.title;
    const depth = sectionDepth(section);
    rows.push(binderBookContentsRow(runtime, section, title, null, outlineRows?.find(row => row.id === section.id) || {
      level: depth + 1, parent_section_id: tree.parents.get(section.id), structural_depth: depth,
    }));
    const body = binder.bookBodies.get(section.id);
    if (!body?.bookLoaded) continue;
    if (outlineRows) {
      for (const entry of outlineRows.filter(row => row.section === section.id && row.kind === "heading")) {
        const heading = binderBookOutlineHeading(runtime, entry);
        if (heading) rows.push(binderBookContentsRow(runtime, section, heading.textContent || "", heading, entry));
      }
    } else for (const heading of body.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
        if (!heading.dataset.blockId) heading.dataset.blockId = `book-${id()}`;
        const level = Number(heading.localName?.slice(1) || heading.tagName?.slice(1) || 1);
        rows.push(binderBookContentsRow(runtime, section, heading.textContent, heading, {
          level: depth + level + 1, heading_level: level, parent_section_id: section.id,
        }));
    }
  }
  binder.bookNextEntry ||= binderBookNextContentsEntry(runtime);
  rows.push(binder.bookNextEntry);
  binder.bookContentsList.replaceChildren(...rows);
  if (typeof refreshBookPagination === "function") refreshBookPagination(runtime);
}
function binderBookNextContentsEntry(runtime) {
  const binder = runtime.binder;
  const row = element("li", undefined, "binder-book-page binder-book-next-entry");
  const entry = element("span", "", "binder-book-contents-title");
  entry.dataset.placeholder = "Next chapter…";
  entry.contentEditable = "plaintext-only"; entry.setAttribute("contenteditable", "plaintext-only");
  entry.setAttribute("role", "textbox"); entry.setAttribute("aria-label", "Add a chapter to the contents");
  const commit = () => {
    const book = binder.contents.booksById.get(binder.bookOverviewId);
    if (!book || binder.bookComposing) return;
    createBinderBookOutline(runtime, "chapter", binderBookLastBody(book)?.id || "", entry.textContent.trim(), {contents: true, entry});
  };
  entry.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") { event.preventDefault(); if (!event.repeat) commit(); }
  });
  const add = makeButton("+", commit);
  add.className = "binder-book-contents-jump";
  add.title = "Create chapter"; add.setAttribute("aria-label", add.title);
  row.append(entry, add);
  return row;
}
function withBinderBook(runtime, bookId, action) {
  if (runtime.binderHost?.withBook) return runtime.binderHost.withBook(bookId, action);
  const binder = runtime.binder;
  if (binder.bookOverviewId !== bookId) {
    if (flushBinderBook(runtime, () => withBinderBook(runtime, bookId, action))) return;
    if (!binder.bookOverviewId && typeof holdNavigation === "function" &&
        holdNavigation(runtime, () => withBinderBook(runtime, bookId, action))) return;
    openBinderBook(runtime, bookId);
  }
  if (binder.bookOverviewId === bookId) action();
}
function openBinderBookDetails(runtime, bookId) {
  const binder = runtime.binder, book = binder.contents.booksById.get(bookId);
  if (!book) return;
  binder.bookDetails?.remove?.();
  const details = binderBookForm("Book details"); details.disclosure.classList.add("binder-book-details");
  details.disclosure.open = true;
  const language = binderBookField(details.form, "Language", "input", book.language || "en", 40);
  const location = binderBookField(details.form, "Binder location", "select", "");
  const root = element("option", "Drafts"); root.value = ""; location.append(root);
  const appendLocations = (parent, prefix = []) => {
    for (const folder of binder.contents.foldersByParent.get(parent) || []) {
      const labels = [...prefix, folder.name], option = element("option", labels.join(" / "));
      option.value = folder.id; location.append(option); appendLocations(folder.id, labels);
    }
  };
  appendLocations(null); location.value = book.folder_id || "";
  const intent = binderBookField(details.form, "What are you trying to do?", "textarea", book.intent || "", 20000); intent.rows = 4;
  binderBookSubmit(details.form, "Save details", () => {
    binderBookAction(runtime, book.id, "book-update", {language: language.value.trim(), folder_id: location.value || null, intent: intent.value});
    details.disclosure.open = false;
  });
  details.form.append(makeButton("Close", () => { details.disclosure.open = false; }));
  binder.panel.insertBefore(details.disclosure, binder.notice); binder.bookDetails = details.disclosure;
  openWritingBinder(runtime, false); language.focus({preventScroll: true});
}
function binderBookMenu(runtime, book, section = null) {
  const binder = runtime.binder;
  const sectionName = section?.title || (section?.kind === "part" ? `Part ${book.sections.filter(row => row.kind === "part").findIndex(row => row.id === section.id) + 1}` : "Untitled");
  const label = section ? `Manage ${sectionName}` : `Manage book ${book.title}`;
  const trigger = makeButton("…", () => {
    if (binder.locked) return;
    if (binder.menuTrigger === trigger) return closeBinderItemMenu(binder, true);
    closeBinderItemMenu(binder);
    const choices = [];
    const action = (label, callback) => choices.push(makeButton(label, () => { closeBinderItemMenu(binder); withBinderBook(runtime, book.id, callback); }));
    if (section) {
      const move = offset => {
        const sections = binderBookMoveSection(book, section.id, offset);
        if (sections) binderBookAction(runtime, book.id, "book-update", {sections});
      };
      if (binderBookMoveSection(book, section.id, -1)) action("Move earlier", () => move(-1));
      if (binderBookMoveSection(book, section.id, 1)) action("Move later", () => move(1));
      if (["chapter", "part", "subheading"].includes(section.kind)) action("Add chapter after", () => createBinderBookOutline(runtime, "chapter", section.id));
      if (["chapter", "subheading"].includes(section.kind)) action("New draft in chapter", () =>
        createBinderBookOutline(runtime, "chapter", "", "Untitled draft", {parent: section.id}));
      action("Remove from book", () => binderBookAction(runtime, book.id, "book-remove-section", {section_id: section.id}));
    } else {
      action("Add chapter", () => createBinderBookOutline(runtime, "chapter", binderBookLastBody(book)?.id || ""));
      action("Add part", () => createBinderBookOutline(runtime, "part", binderBookLastBody(book)?.id || ""));
      if (!book.shared) {
      action("Save edition", () => prepareBinderBook(runtime, "book-freeze"));
      action("Export…", () => prepareBinderBook(runtime, "book-export"));
      action("Book details…", () => openBinderBookDetails(runtime, book.id));
      action("Convert to Folder", () => binderBookAction(runtime, book.id, "convert-book-to-folder"));
      action("Open in Library", () => binderBookAction(runtime, book.id, "book-library"));
      }
    }
    binder.menuTrigger = trigger; trigger.setAttribute("aria-expanded", "true");
    binder.menu.replaceChildren(...choices); binder.menu.hidden = false;
    positionBinderItemMenu(binder, trigger.getBoundingClientRect()); choices[0]?.focus({preventScroll: true});
  });
  trigger.className = "binder-item-actions"; trigger.dataset.binderFileAction = "";
  trigger.title = label; trigger.setAttribute("aria-label", label); trigger.disabled = binder.locked;
  trigger.setAttribute("aria-controls", binder.menu.id); trigger.setAttribute("aria-expanded", "false");
  return trigger;
}
function prepareBinderBook(runtime, operation) {
  const binder = runtime.binder, bookId = binder.bookOverviewId;
  if (flushBinderBook(runtime, () => prepareBinderBook(runtime, operation))) return;
  const book = binder.contents.booksById.get(bookId);
  if (book) binderBookAction(runtime, bookId, operation, {
    document_revisions: Object.fromEntries(book.sections.map(row => [row.document_id, row.revision])),
  });
}
function paintBinderBookTools(runtime, book) {
  const binder = runtime.binder;
  if (binder.bookTools) binder.bookTools.remove?.();
  const tools = element("nav", undefined, "binder-book-tools"); tools.setAttribute("aria-label", "Book tools");
  const add = element("details", undefined, "binder-book-add-menu");
  const summary = element("summary", "+"); summary.setAttribute("aria-label", "Add to book"); summary.title = "Add to book";
  const options = element("div", undefined, "binder-book-add-options");
  const addPage = (label, kind, title = "") => options.append(makeButton(label, () => {
    add.open = false;
    if (["chapter", "part"].includes(kind)) createBinderBookOutline(runtime, kind, binderBookLastBody(book)?.id || "", title);
    else binderBookAction(runtime, book.id, "book-add-section", {section_kind: kind, section_title: title || label});
  }));
  addPage("Chapter", "chapter"); addPage("Part", "part");
  for (const label of ["Dedication", "Foreword", "Introduction"]) addPage(label, "front_matter");
  for (const label of ["Acknowledgements", "Bibliography"]) addPage(label, "back_matter");
  add.append(summary, options);
  const pages = element("details", undefined, "binder-book-add-menu");
  pages.append(element("summary", "Pages"));
  const pageOptions = element("div", undefined, "binder-book-add-options");
  const layout = binderBookLayout(book);
  for (const [field, label] of [["title_page", "title page"], ["contents_page", "contents page"]]) {
    pageOptions.append(makeButton(`${layout[field] ? "Remove" : "Restore"} ${label}`, () => {
      binder.bookLayoutDraft = {...layout, [field]: !layout[field]};
      markBinderBookChanged(runtime); pages.open = false; flushBinderBook(runtime);
    }));
  }
  const candidates = book.shared ? [] : [...binder.contents.byId.values()].filter(draft => !draft.shared && !draft.hidden_by_container && !book.sections.some(row => row.document_id === draft.id));
  for (const draft of candidates) pageOptions.append(makeButton(`Add “${draft.title}”`, () => {
    pages.open = false; binderBookAction(runtime, book.id, "book-add-section", {section_kind: "chapter", target_document_id: draft.id});
  }));
  pages.append(pageOptions);
  const contents = binderIconButton("book", "Go to contents", () => jumpToBinderBookPage(runtime, "contents"));
  contents.disabled = !layout.contents_page;
  const exportBook = makeButton("Export…", () => prepareBinderBook(runtime, "book-export"));
  exportBook.dataset.bookExport = "";
  if (book.shared) exportBook.dataset.sharedBookUnsupported = "";
  const state = element("span", binderBookDirty(runtime) ? "Saving…" : "Saved", "binder-book-save-status"); state.setAttribute("role", "status");
  binder.bookStatus = state;
  tools.append(contents, add, pages, exportBook, state);
  binder.bookTools = tools;
  binder.panel.insertBefore(tools, binder.tree);
}
function reconcileBinderBookSheets(container, wanted, nested = false) {
  const current = [...container.children].filter(node => !nested || node.dataset.bookSectionHost);
  const available = new Set(wanted);
  for (const sheet of current) if (!available.has(sheet)) sheet.remove();
  const nextSheet = node => {
    while (node && !available.has(node)) node = node.nextElementSibling;
    return node;
  };
  let next = current.find(sheet => available.has(sheet));
  for (const sheet of wanted) {
    if (next === sheet) next = nextSheet(sheet.nextElementSibling);
    else if (next) container.insertBefore(sheet, next);
    else container.append(sheet);
  }
}

function paintBinderBook(runtime) {
  if (runtime.binderHost?.paintBook) return runtime.binderHost.paintBook();
  const binder = runtime.binder;
  if (!binder.bookOverviewId) return;
  const book = binder.contents.booksById.get(binder.bookOverviewId);
  if (!book) return closeBinderReading(runtime, false);
  if (typeof prepareSharedBinderBook === "function") prepareSharedBinderBook(runtime, book);
  binder.bookDirty ||= new Map();
  requestBinderBookPreview(runtime, book);
  const layout = {...binderBookLayout(book), ...binder.bookLayoutDraft};
  if (!binder.bookMetaDirty && binder.bookFields?.subtitle) {
    paintBinderBookSubtitle(binder.bookFields.subtitle, layout.subtitle || "");
  }
  const signature = JSON.stringify([book.id, layout.title_page, layout.contents_page,
    book.sections.map(({id, kind, parent_section_id, parent_part_id, heading_level}) => [id, kind, parent_section_id || parent_part_id, heading_level])]);
  if (signature === binder.bookViewSignature) {
    if (!binder.bookMetaDirty) {
      if (binder.bookFields?.title && binder.bookFields.title.textContent.trim() !== book.title) binder.bookFields.title.textContent = book.title;
      if (binder.bookFields?.author && binder.bookFields.author.textContent.trim() !== book.author) binder.bookFields.author.textContent = book.author;
      if (binder.bookFields?.contents && binder.bookFields.contents.textContent.trim() !== layout.contents_title) binder.bookFields.contents.textContent = layout.contents_title;
    }
    for (const section of book.sections) if (!binder.bookDirty.has(section.id) && binder.bookTitles.get(section.id)) {
      if (binder.bookTitles.get(section.id).textContent.trim() !== section.title) binder.bookTitles.get(section.id).textContent = section.title;
    }
    paintBinderBookBodies(runtime, book);
    if (typeof finishBinderBookQuotePaste === "function") finishBinderBookQuotePaste(runtime);
    refreshBinderBookContents(runtime, Boolean(binder.bookFocusAfterPaint));
    focusBinderBookOutline(runtime);
    runtime.documentZoom?.refreshSurface();
    if (typeof refreshBookPagination === "function") refreshBookPagination(runtime);
    if (typeof paintOutline === "function") paintOutline(runtime);
    if (typeof applySharedBinderBookAccess === "function") applySharedBinderBookAccess(runtime, book);
    return;
  }
  const scroll = runtime.a4.well.scrollTop;
  const active = binder.reading.getRootNode().activeElement;
  const range = active && typeof writingSelectionRange === "function" ? writingSelectionRange(active) : null;
  const caret = range ? {start: range.startContainer, startOffset: range.startOffset,
    end: range.endContainer, endOffset: range.endOffset} : null;
  const cover = binder.bookCover || (binder.bookCover = binderBookCover(runtime, book));
  let contents = binder.bookContentsSheet;
  if (!contents) {
    const created = binderBookSheet("contents", layout.contents_title); contents = created.sheet;
    inlineBinderBookField(runtime, created.title, "Contents page title", () => markBinderBookChanged(runtime));
    binder.bookFields.contents = created.title;
    const list = element("ol", undefined, "binder-book-pages"); list.setAttribute("aria-label", "Book contents");
    contents.append(list); binder.bookContentsList = list; binder.bookContentsSheet = contents;
  }
  const contentsList = binder.bookContentsList;
  const priorPages = binder.bookPages;
  const sheets = new Map(), bodies = new Map(), titles = new Map();
  if (layout.title_page) sheets.set("title", cover);
  if (layout.contents_page) sheets.set("contents", contents);
  let chapterNumber = 0, partNumber = 0;
  for (const section of book.sections) {
    const caption = section.kind === "chapter" ? `Chapter ${++chapterNumber}` : section.kind === "part" ? `Part ${++partNumber}` : "";
    const existingSheet = binder.bookPages?.get(section.id), existingBody = binder.bookBodies?.get(section.id);
    const level = Math.max(1, Math.min(6, Number(section.heading_level) || 1));
    const nested = section.kind === "subheading";
    const created = existingSheet ? {sheet: existingSheet, title: binder.bookTitles.get(section.id)} :
      nested ? {sheet: element("section"), title: element(`h${level}`, section.title)} :
        binderBookSheet(section.kind === "part" ? "part" : "chapter", section.title, caption);
    const sheet = created.sheet;
    let title = created.title, changedTitle = false;
    const tag = nested ? `h${level}` : "h2";
    if ((title.localName || title.tagName?.toLowerCase()) !== tag) {
      const replacement = element(tag, title.textContent);
      title.replaceWith(replacement); title = replacement; changedTitle = true;
    }
    if (!existingSheet && nested) sheet.append(title);
    if (nested && sheet.classList.contains("book-paginated-sheet") && typeof clearBookPaginationSheet === "function") {
      clearBookPaginationSheet(sheet);
    }
    sheet.classList.toggle("binder-book-nested-section", nested);
    sheet.classList.toggle("binder-book-sheet", !nested);
    sheet.classList.toggle("binder-book-part", !nested && section.kind === "part");
    sheet.classList.toggle("binder-book-chapter", !nested && section.kind !== "part");
    sheet.dataset.bookSectionHost = section.id;
    title.dataset.bookHeading = "";
    title.classList.toggle("binder-book-nested-title", nested);
    if (nested) title.dataset.headingLevel = String(level); else delete title.dataset.headingLevel;
    const kicker = sheet.querySelector(".binder-book-kicker");
    if (kicker && !caption) kicker.remove?.();
    else if (kicker && kicker.textContent !== caption) kicker.textContent = caption;
    else if (!kicker && caption) {
      const label = element("p", caption, "binder-book-kicker"); sheet.insertBefore(label, title);
    }
    title.dataset.bookSectionTitle = section.id;
    if (section.kind === "part") title.dataset.placeholder = "Part title (optional)"; else delete title.dataset.placeholder;
    const body = existingBody || element("div", undefined, "binder-book-chapter-text"); body.dataset.bookSection = section.id;
    if (!existingBody || changedTitle) inlineBinderBookField(runtime, title, `${binderBookPartTypes[section.kind]} title`,
      () => markBinderBookChanged(runtime, body), {onEnter: () => {
        if (body.contentEditable !== "true" || !body.bookLoaded) return false;
        const firstBlock = body.firstElementChild || body;
        focusBinderBookField(firstBlock, {host: body, collapse: true, start: true});
        scrollBinderBookField(runtime, firstBlock, {nearest: true});
        return true;
      }});
    if (!existingBody) {
    inlineBinderBookField(runtime, body, `Text of ${section.title}`, (_, options) => markBinderBookChanged(runtime, body, options), {multiline: true});
    const rememberBookPassage = event => {
      binder.activeBookBody = body;
      if (event?.type === "focusin" && typeof updateWritingBrowserRecoveryButton === "function") {
        updateWritingBrowserRecoveryButton(runtime);
      }
      const range = typeof writingSelectionRange === "function" && writingSelectionRange(body);
      if (range && body.contains(range.commonAncestorContainer)) binder.bookRange = range.cloneRange();
      if (!(event?.type === "keyup" && binder.bookPaintTimer) && runtime.anchor && typeof paintAnchor === "function") paintAnchor(runtime);
    };
    body.addEventListener("focusin", rememberBookPassage);
    body.addEventListener("keydown", event => {
      if (typeof tabInBinderBook === "function") tabInBinderBook(runtime, body, event);
    });
    body.addEventListener("paste", event => {
      if (typeof pasteBinderBookSourceQuote === "function" && pasteBinderBookSourceQuote(runtime, body, event)) return;
      const clipboard = event.clipboardData;
      if (!clipboard || typeof safeFragment !== "function" || !body.ownerDocument.execCommand) return;
      const html = clipboard.getData("text/html"), text = clipboard.getData("text/plain");
      if (!html && !text) return;
      event.preventDefault();
      if (html) {
        const holder = element("div"); holder.append(safeFragment(html));
        body.ownerDocument.execCommand("insertHTML", false, holder.innerHTML);
      } else body.ownerDocument.execCommand("insertText", false, text);
      markBinderBookChanged(runtime, body);
    });
    body.addEventListener("focusout", () => { refreshBinderBookContents(runtime); });
    body.addEventListener("keyup", rememberBookPassage);
    body.addEventListener("mouseup", rememberBookPassage);
    sheet.append(body);
    }
    sheets.set(section.id, sheet); bodies.set(section.id, body); titles.set(section.id, title);
  }
  binder.bookPages = sheets; binder.bookBodies = bodies; binder.bookTitles = titles;
  binder.bookViewSignature = signature;
  for (const [identity, sheet] of priorPages || []) if (!sheets.has(identity)) sheet.remove?.();
  const tree = binderBookSectionTree(book), pages = [];
  for (const [identity, sheet] of sheets) {
    const section = tree.rows.get(identity);
    if (section) reconcileBinderBookSheets(sheet, (tree.children.get(identity) || [])
      .filter(child => child.kind === "subheading").map(child => sheets.get(child.id)), true);
    if (section?.kind !== "subheading" || !sheets.has(tree.parents.get(identity))) pages.push(sheet);
  }
  reconcileBinderBookSheets(binder.readingText, pages);
  paintBinderBookTools(runtime, book);
  paintBinderBookBodies(runtime, book);
  if (typeof finishBinderBookQuotePaste === "function") finishBinderBookQuotePaste(runtime);
  refreshBinderBookContents(runtime, Boolean(binder.bookFocusAfterPaint));
  if (typeof refreshBookPagination === "function") refreshBookPagination(runtime);
  if (!binder.bookFocusAfterPaint && active?.isConnected && binder.reading.contains(active) &&
      binder.reading.getRootNode().activeElement !== active) {
    active.focus({preventScroll: true});
    if (caret?.start.isConnected && caret.end.isConnected && active.ownerDocument.createRange) {
      const restored = active.ownerDocument.createRange();
      restored.setStart(caret.start, caret.startOffset); restored.setEnd(caret.end, caret.endOffset);
      const selection = active.getRootNode().getSelection?.() || active.ownerDocument.getSelection?.();
      selection?.removeAllRanges(); selection?.addRange(restored);
    }
  }
  if (!binder.bookFocusAfterPaint && runtime.a4.well.scrollTop !== scroll) runtime.a4.well.scrollTop = scroll;
  focusBinderBookOutline(runtime);
  runtime.documentZoom?.refreshSurface();
  if (typeof paintOutline === "function") paintOutline(runtime);
  if (typeof applySharedBinderBookAccess === "function") applySharedBinderBookAccess(runtime, book);
}


function focusBinderBookOutline(runtime) {
  const binder = runtime.binder, focus = binder.bookFocusAfterPaint;
  if (!focus) return;
  const field = focus.contents ? (focus.block ? [...binder.bookContentsList.querySelectorAll("[data-book-outline-block]")].find(node =>
    node.dataset.bookOutlineBlock === focus.block && (focus.headingIndex == null || Number(node.dataset.bookOutlineIndex) === focus.headingIndex)) :
    binder.bookOutlineFields.get(focus.section) || (focus.collapse ? binder.bookContentsList.querySelector('[aria-label="Add a chapter to the contents"]') : null)) :
    (focus.block ? [...(binder.bookBodies.get(focus.section)?.querySelectorAll("[data-block-id]") || [])].find(node => node.dataset.blockId === focus.block) : binder.bookTitles.get(focus.section));
  binder.bookFocusAfterPaint = null;
  if (!field) return;
  if (typeof refreshBookPagination === "function") refreshBookPagination(runtime, true);
  focusBinderBookField(field, {collapse: focus.collapse,
    host: focus.block && !focus.contents ? binder.bookBodies.get(focus.section) : field});
  scrollBinderBookField(runtime, field, {nearest: focus.contents});
  setWritingBinderBookPosition(runtime, binder.bookOverviewId, focus.contents ? "contents" : focus.section);
}

function focusBinderBookField(field, {collapse = false, start = false, host = field} = {}) {
  host.focus({preventScroll: true});
  if (field.ownerDocument.createRange) {
    const range = field.ownerDocument.createRange();
    range.selectNodeContents(field);
    if (collapse) range.collapse(start);
    const selection = field.getRootNode().getSelection?.() || field.ownerDocument.getSelection?.();
    selection?.removeAllRanges(); selection?.addRange(range);
  }
}

function setWritingBinderDraft(runtime, id, included) {
  const binder = runtime.binder;
  const draft = binder?.contents.byId.get(id);
  if (!draft || binder.locked || draft.shared || draft.first_draft) return;
  binder.selectionAnchor = id;
  if (included && binder.order.length < writingBinderLimit && !binder.order.includes(id)) binder.order.push(id);
  if (!included) binder.order = binder.order.filter(selected => selected !== id);
  renderWritingBinderSelection(runtime);
}

function selectWritingBinderRange(runtime, toId) {
  const binder = runtime.binder;
  const visible = [...binder.tree.querySelectorAll("[data-binder-draft]")]
    .filter(button => !binder.contents.byId.get(button.dataset.binderDraft)?.shared && !binder.contents.byId.get(button.dataset.binderDraft)?.first_draft && !button.closest("details:not([open])"))
    .map(button => button.dataset.binderDraft);
  const from = visible.indexOf(binder.selectionAnchor);
  const to = visible.indexOf(toId);
  if (from < 0 || to < 0) return setWritingBinderDraft(runtime, toId, true);
  binder.order = [...new Set([...binder.order, ...visible.slice(Math.min(from, to), Math.max(from, to) + 1)])]
    .slice(0, writingBinderLimit);
  renderWritingBinderSelection(runtime);
}

function reportWritingBinderSelection(runtime) {
  if (!runtime.binder) return;
  window.dispatchEvent(new CustomEvent("care-writing-binder-selection-change", {
    detail: {ids: [...runtime.binder.order]},
  }));
}

function lockWritingBinder(runtime, locked) {
  const binder = runtime.binder;
  if (!binder) return;
  binder.locked = locked;
  if (locked) closeBinderItemMenu(binder);
  binder.create.disabled = locked;
  binder.files.disabled = locked;
  binder.newFolder.disabled = locked;
  binder.newBook.disabled = locked;
  binder.backToBook.disabled = locked;
  binder.readingText.setAttribute("aria-busy", String(locked));
  for (const field of binder.readingText.querySelectorAll("[contenteditable]")) {
    if (locked) {
      if (field.bookPriorEditable === undefined) field.bookPriorEditable = field.contentEditable;
      field.contentEditable = "false"; field.setAttribute("contenteditable", "false");
    } else if (field.bookPriorEditable !== undefined) {
      field.contentEditable = field.bookPriorEditable; field.setAttribute("contenteditable", field.contentEditable);
      delete field.bookPriorEditable;
    }
  }
  binder.groupSelection.disabled = locked || !binder.order.length;
  binder.folderName.disabled = locked;
  binder.folderSubmit.disabled = locked;
  if (binder.placementFolder) binder.placementFolder.disabled = locked;
  if (binder.placementSubmit) binder.placementSubmit.disabled = locked;
  binder.read.disabled = binder.compile.disabled = locked || !binder.order.length;
  for (const button of binder.panel.querySelectorAll("[data-binder-draft], [data-binder-file-action]")) {
    button.disabled = locked;
  }
  for (const row of binder.panel.querySelectorAll("[data-binder-drag-draft]")) row.draggable = !locked;
  for (const checkbox of binder.tree.querySelectorAll("[data-binder-include]")) {
    checkbox.disabled = locked || (!checkbox.checked && binder.order.length >= writingBinderLimit);
  }
  const book = binder.contents.booksById.get(binder.bookOverviewId);
  if (typeof applySharedBinderBookAccess === "function") applySharedBinderBookAccess(runtime, book);
}

function binderTreeRows(tree) {
  return Array.from(tree.querySelectorAll("[data-binder-drag-folder], [data-binder-draft], [data-binder-open-book]"), row => {
    const {binderDragFolder, binderDraft, binderOpenBook, binderOpenSection} = row.dataset;
    return [JSON.stringify([binderDragFolder, binderDraft, binderOpenBook, binderOpenSection]), row];
  });
}

function captureWritingBinderTrashPosition(runtime, trashed) {
  const {binder} = runtime;
  if (!binder || binder.panel.hidden || !binder.trashed || !trashed.length) return null;
  const previous = new Set(binder.trashed.map(item => item.id));
  if (trashed.every(item => previous.has(item.id))) return null;
  const {tree} = binder;
  const scrollTop = tree.scrollTop;
  const anchors = [];
  if (scrollTop > 0) {
    const bounds = tree.getBoundingClientRect();
    for (const [key, row] of binderTreeRows(tree)) {
      const rect = row.getBoundingClientRect();
      if (rect.height && rect.bottom > bounds.top && rect.top < bounds.bottom) anchors.push([key, rect.top - bounds.top]);
    }
  }
  return {scrollTop, anchors};
}

function restoreWritingBinderTrashPosition(tree, {scrollTop, anchors}) {
  const rows = new Map(anchors.length ? binderTreeRows(tree) : []);
  const top = tree.getBoundingClientRect().top;
  for (const [key, offset] of anchors) {
    const rect = rows.get(key)?.getBoundingClientRect();
    if (!rect?.height) continue;
    tree.scrollTop += rect.top - top - offset;
    return;
  }
  tree.scrollTop = scrollTop;
}

function paintWritingBinder(runtime, documents, folders, trashed = [], acknowledgement, archived = [], books = [], initialBook = "", editingBook = null,
  trashPosition = captureWritingBinderTrashPosition(runtime, trashed)) {
  const binder = runtime.binder;
  if (!binder) return;
  const ack = runtime.acknowledgedType === "binder" ||
    runtime.acknowledgedType === "link" && acknowledgement?.binder_book_linked ||
    runtime.acknowledgedType === "paste-cited" && acknowledgement?.binder_book_saved ? acknowledgement : null;
  if (ack?.binder_placed && binder.placementForm) closeBinderPlacementForm(runtime);
  if (ack?.binder_folder) {
    if (binder.creatingIn) binder.foldersOpen.set(binder.creatingIn, true);
    binder.foldersOpen.set(ack.binder_folder, true);
    binder.folderForm.hidden = true;
    binder.search.value = "";
    binder.newFolder.focus({preventScroll: true});
  }
  if (ack?.binder_renamed) {
    binder.folderForm.hidden = true;
    binder.renamingItem = null;
    binder.search.focus({preventScroll: true});
  }
  binder.contents = writingBinderContents(documents, folders, books);
  const organizedBook = ack?.binder_book_organized?.open_book_id;
  if (organizedBook && binder.contents.booksById.has(organizedBook)) {
    openWritingBinder(runtime, false); openBinderBook(runtime, organizedBook);
    const manuscript = ack.binder_book_organized.manuscript;
    if (manuscript?.book_id === organizedBook) binder.bookPreview = manuscript;
  }
  acknowledgeBinderBook(runtime, ack);
  const editingId = typeof editingBook === "string" ? editingBook : editingBook?.id;
  binder.editingBook = binder.contents.booksById.has(editingId) ? editingId : "";
  binder.backToBook.hidden = !binder.editingBook || !binder.reading.hidden;
  if (binder.editingBook) binder.backToBook.title = `Back to ${binder.contents.booksById.get(binder.editingBook).title}`;
  if (initialBook !== binder.routeBook) {
    binder.routeBook = initialBook;
    if (initialBook && binder.contents.booksById.has(initialBook)) {
      openWritingBinder(runtime, false);
      openBinderBook(runtime, initialBook);
    }
  }
  if (ack?.binder_book_created) {
    if (binder.creatingIn) binder.foldersOpen.set(binder.creatingIn, true);
    binder.folderForm.hidden = true;
    binder.creatingBook = false;
    binder.search.value = "";
    binder.order = binder.order.filter(identity => !binder.creatingSelection?.includes(identity));
    binder.creatingSelection = null;
    openBinderBook(runtime, ack.binder_book_created);
  }
  if (ack?.binder_book_converted) {
    const converted = ack.binder_book_converted;
    binder.search.value = "";
    if (converted.mode === "book" && converted.book?.id && binder.contents.booksById.has(converted.book.id)) {
      openWritingBinder(runtime, false); openBinderBook(runtime, converted.book.id);
      if (converted.manuscript) { binder.bookPreview = converted.manuscript; paintBinderBook(runtime); }
    } else if (converted.mode === "folder") {
      if (binder.bookOverviewId === converted.book?.id) closeBinderReading(runtime, false);
      if (converted.folder?.id) binder.foldersOpen.set(converted.folder.id, true);
      openWritingBinder(runtime, false);
    }
    binder.signature = null;
  }
  if (ack?.binder_book_preview && ack.binder_book_preview.book_id === binder.bookOverviewId && binder.sharedBookHandledAck !== ack) {
    binder.bookPreview = ack.binder_book_preview;
    const current = binder.contents.booksById.get(binder.bookOverviewId);
    const received = new Map(binder.bookPreview.sections.map(section => [section.id, section.revision]));
    if (current?.sections.every(section => !section.available || received.get(section.id) === section.revision)) {
      binder.bookPreviewRequest = binderBookVersions(current);
    }
  }
  paintBinderBook(runtime);
  // Book acknowledgements may schedule a follow-up save or a queued command.
  if (binder.bookTabNavigation) queueMicrotask(() => finishBinderBookNavigation(runtime));
  if (!runtime.pending && !binder.bookSent && (binder.bookDirty?.size || binder.bookMetaDirty)) {
    queueMicrotask(() => { if (!runtime.pending) flushBinderBook(runtime); });
  }
  if (ack?.binder_preview) showBinderReading(runtime, ack.binder_preview);
  if (runtime.acknowledgedType === "open-archive" && acknowledgement?.binder_archive_preview) {
    showBinderReading(runtime, acknowledgement.binder_archive_preview, true);
  }
  if ((ack?.binder_error || ack?.error) && binder.sharedBookHandledAck !== ack) {
    const notice = binder.bookOverviewId ? binder.bookNotice : binder.notice;
    notice.textContent = ack.binder_error || ack.error;
    notice.removeAttribute("data-success");
    notice.hidden = false;
    if (binder.bookOverviewId && binder.bookSaveError) {
      const recover = element("span", "Your changes are kept here. ", "binder-book-recovery");
      const copy = makeButton("Copy unsaved text", () => {
        const text = [binder.bookFields.title?.textContent, binder.bookFields.subtitle?.textContent, binder.bookFields.author?.textContent,
          ...[...binder.bookPages.entries()].filter(([key]) => !["title", "contents"].includes(key)).map(([, sheet]) => sheet.textContent)].filter(Boolean).join("\n\n");
        globalThis.navigator?.clipboard?.writeText(text).then(() => { copy.textContent = "Copied"; }).catch(() => { copy.textContent = "Select the text to copy"; });
      });
      const reload = makeButton("Reload saved book", () => {
        if (typeof window.confirm === "function" && !window.confirm("Reload the saved Book and discard the unsaved changes shown here?")) return;
        binder.bookDirty.clear(); binder.bookMetaDirty = false; binder.bookSent = null;
        binder.bookSaveError = false; binder.bookEditRevision = null; binder.bookResume = null;
        binder.bookPreview = null; binder.bookPreviewRequest = null;
        binder.bookCover = null; binder.bookContentsSheet = null; binder.bookViewSignature = null;
        binder.bookNextEntry = null; binder.bookOutlineRequest = null; binder.bookFocusAfterPaint = null;
        binder.bookPages = new Map(); binder.bookBodies = new Map(); binder.bookTitles = new Map(); binder.bookFields = {};
        binder.bookCitations = new Map(); binder.chapterSelection = null; binder.chapterHistory = null;
        binder.bookLayoutDraft = null; notice.hidden = true; paintBinderBook(runtime);
      });
      recover.append(copy, reload); notice.append(recover);
    }
  } else if (ack?.binder_book_organized?.copied_shared) {
    const notice = binder.bookOverviewId ? binder.bookNotice : binder.notice;
    notice.textContent = "Private copy added to Book";
    notice.setAttribute("data-success", "");
    notice.hidden = false;
  } else if (ack?.binder_book_edition && binder.bookOverviewId) {
    binder.bookNotice.textContent = `${ack.binder_book_edition.label || `Edition ${ack.binder_book_edition.number}`} saved.`;
    binder.bookNotice.setAttribute("data-success", "");
    binder.bookNotice.hidden = false;
  }
  const fileShape = documents.map(({id, title, title_preview, folder_id, first_draft, shared, offline, can_unshare, return_pending, hidden_by_container}) =>
    [id, title, title_preview, folder_id, first_draft, shared, offline, can_unshare, return_pending, hidden_by_container])
    .sort(([left], [right]) => left.localeCompare(right));
  const bookShape = books.map(({id, title, folder_id, sections, layout}) => [id, title, folder_id, layout,
    sections.map(({id, title, kind, available, parent_section_id, parent_part_id, heading_level}) =>
      [id, title, kind, available, parent_section_id || parent_part_id, heading_level])]);
  const signature = JSON.stringify([fileShape, bookShape, folders, trashed, archived,
    runtime.selectedDraftId || runtime.docId, binder.editingBook, runtime.readerBinderBookId, runtime.binderSearch]);
  const moved = new Set(ack?.binder_selection_moved || []);
  if (signature === binder.signature && !ack?.binder_folder && !moved.size) return;
  binder.signature = signature;
  binder.trashed = trashed;
  binder.archived = archived;
  binder.order = binder.order.filter(id => {
    const draft = binder.contents.byId.get(id);
    return draft && !moved.has(id) && !binder.contents.bookDocuments.has(id) &&
      !draft.shared && !draft.first_draft && !draft.hidden_by_container;
  });
  if (binder.panel.hidden) {
    reportWritingBinderSelection(runtime);
    return;
  }
  renderWritingBinderTree(runtime, Boolean(trashPosition));
  renderWritingBinderTrash(runtime);
  renderWritingBinderSelection(runtime);
  if (trashPosition) restoreWritingBinderTrashPosition(binder.tree, trashPosition);
}

function binderSearchQuery(binder) {
  return binder.search.value.trim().toLowerCase().replace(/\s+/g, " ");
}

function matchesBinderTitle(query, title = "", preview) {
  const placeholder = /^(?:untitled(?: (?:draft|document|chapter))?|new (?:draft|document))(?: (?:\d+|\(\d+\)))?$/i;
  return (preview ?? (placeholder.test(title) ? "" : title)).toLowerCase().includes(query);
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

function renderWritingBinderFirstDrafts(runtime, keepPosition = false) {
  const {binder} = runtime;
  const archived = binder.archived || [];
  const protectedIds = new Set(archived.map(draft => draft.id));
  const drafts = (binder.contents.firstDrafts || []).filter(draft => !protectedIds.has(draft.id));
  const total = archived.length + drafts.length;
  const unavailable = !total && runtime.showUnavailableArchive;
  const query = binderSearchQuery(binder);
  const textMatches = new Set(runtime.binderSearch?.query === query ? runtime.binderSearch.ids : []);
  const originals = archived.filter(draft => matchesBinderTitle(query, draft.title));
  const visible = drafts.filter(draft => textMatches.has(draft.id) || matchesBinderTitle(query, draft.title, draft.title_preview));
  binder.archive.hidden = false;
  binder.archiveCount.textContent = unavailable ? "Full version" : total ? String(total) : "";
  if (unavailable) {
    binder.archiveList.replaceChildren(element("p", "First drafts is available in the desktop app.", "binder-empty"));
    return;
  }
  const sharedTitles = new Set([...binder.contents.byId.values()].filter(draft => draft.shared).map(draft => draft.title));
  const notes = visible.map(draft => binderDraftRow(runtime, draft, {sharedTitles}));
  binder.archiveList.replaceChildren(...notes, ...originals.map(item => {
    const row = element("div", undefined, "binder-archive-item");
    const title = element("span", item.title);
    title.title = `${item.title} · Revision ${item.revision}`;
    const preview = makeButton("Preview", () => send(runtime, "open-archive", {target_document_id: item.id}));
    preview.setAttribute("aria-label", `Preview archived ${item.title}, revision ${item.revision}`);
    preview.dataset.binderFileAction = "";
    preview.disabled = binder.locked;
    row.append(title, preview);
    return row;
  }));
  if (!visible.length && !originals.length) binder.archiveList.append(element("p", query ? "No first drafts match." : "Keep early drafts here.", "binder-empty"));
  if (query && (visible.length || originals.length)) binder.archive.open = true;
  paintWritingBinderCurrent(runtime, {keepPosition});
}

function renderWritingBinderTrash(runtime) {
  const {binder} = runtime;
  const trashed = binder.trashed || [];
  binder.trashCount.textContent = trashed.length ? String(trashed.length) : "";
  binder.trashList.replaceChildren(...trashed.map(item => {
    const row = element("div", undefined, "binder-trash-item");
    const title = element("span", item.title);
    title.title = item.title;
    const restore = makeButton("Restore", () => binderAction(runtime, "restore", {
      item_kind: item.kind, target_id: item.id,
    }));
    restore.setAttribute("aria-label", `Restore ${item.kind === "folder" ? "folder" : "draft"} ${item.title}`);
    restore.dataset.binderFileAction = "";
    restore.disabled = binder.locked;
    row.append(title, restore);
    return row;
  }));
  if (!trashed.length) binder.trashList.append(element("p", "Trash is empty.", "binder-empty"));
}

function writingBinderCurrentLocation(runtime) {
  const {binder} = runtime;
  const draft = runtime.selectedDraftId || runtime.docId || "";
  const {booksById} = binder.contents;
  const openBookId = runtime.binderHost ? runtime.readerBinderBookId : !binder.reading.hidden && binder.bookOverviewId;
  const openBook = booksById.get(openBookId);
  const sectionForDraft = book => book?.sections.find(section => section.available &&
    (section.document_id === draft || book.shared && `shared-${section.document_id}` === draft));
  if (openBook) return {book: openBook.id, section: runtime.binderHost ? sectionForDraft(openBook)?.id : binder.currentBookSection};
  const editingBook = booksById.get(binder.editingBook);
  const source = sectionForDraft(editingBook) ? editingBook : [...booksById.values()].find(sectionForDraft);
  return source ? {book: source.id, section: sectionForDraft(source).id} : {draft};
}

function paintWritingBinderCurrent(runtime, {forceReveal = false, keepPosition = false} = {}) {
  const {binder} = runtime;
  if (binder.panel.hidden) return;
  const {book, section, draft} = writingBinderCurrentLocation(runtime);
  const key = JSON.stringify([book, section, draft]);
  const buttons = Array.from(binder.panel.querySelectorAll(book ? "[data-binder-open-book]" : "[data-binder-draft]"));
  const bookButtons = book && buttons.filter(button => button.dataset.binderOpenBook === book);
  const currentBook = bookButtons && bookButtons.find(button => !button.dataset.binderOpenSection);
  const current = book ? bookButtons.find(button => button.dataset.binderOpenSection === section) || currentBook :
    buttons.find(button => button.dataset.binderDraft === draft);
  const previous = binder.currentBinderRow;
  if (previous !== current) previous?.removeAttribute("aria-current");
  current?.setAttribute("aria-current", "true");
  if (binder.currentBinderBook !== currentBook) binder.currentBinderBook?.removeAttribute("data-binder-current-book");
  currentBook?.setAttribute("data-binder-current-book", "");
  if (!keepPosition && current && !binder.search.value.trim() && (forceReveal || !previous || key !== binder.currentBinderKey)) {
    for (let parent = current.parentElement; parent && parent !== binder.panel; parent = parent.parentElement) {
      binder.currentBinderDisclosures?.get(parent)?.();
      if (parent === binder.archive) parent.open = true;
    }
    if (binder.tree.contains(current)) {
      const bounds = binder.tree.getBoundingClientRect(), row = current.getBoundingClientRect();
      if (row.top < bounds.top) binder.tree.scrollTop += row.top - bounds.top;
      else if (row.bottom > bounds.bottom) binder.tree.scrollTop += row.bottom - bounds.bottom;
    }
  }
  binder.currentBinderRow = current;
  binder.currentBinderBook = currentBook;
  binder.currentBinderKey = key;
}

function setWritingBinderBookPosition(runtime, book, section) {
  const {binder} = runtime;
  if (!binder || binder.bookOverviewId !== book || binder.currentBookSection === section) return;
  binder.currentBookSection = section;
  paintWritingBinderCurrent(runtime);
}

function renderWritingBinderTree(runtime, keepPosition = false) {
  const binder = runtime.binder;
  const disclosures = binder.currentBinderDisclosures = new WeakMap();
  closeBinderItemMenu(binder);
  const {foldersById, foldersByParent, documentsByFolder, booksById, booksByFolder} = binder.contents;
  const sharedTitles = new Set([...binder.contents.byId.values()]
    .filter(document => document.shared).map(document => document.title));
  const query = binderSearchQuery(binder);
  const textMatches = new Set(runtime.binderSearch?.query === query ? runtime.binderSearch.ids : []);
  const selected = new Set(binder.order);
  const seen = new Set();
  const containsCurrent = new Set();
  const {draft: currentDraft, book: currentBook} = keepPosition ? {} : writingBinderCurrentLocation(runtime);
  let current = (currentBook ? booksById.get(currentBook) : binder.contents.byId.get(currentDraft))?.folder_id;
  while (current && !containsCurrent.has(current)) {
    containsCurrent.add(current);
    current = foldersById.get(current)?.parent_id;
  }
  const appendChildren = (container, parentId, reveal) => {
    for (const folder of foldersByParent.get(parentId) || []) {
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      const details = element("details", undefined, "binder-folder");
      const children = element("div", undefined, "binder-folder-children");
      children.dataset.binderDropFolder = folder.id;
      const showAll = reveal || folder.name.toLocaleLowerCase().includes(query);
      appendChildren(children, folder.id, showAll);
      if (!showAll && !children.childElementCount) continue;
      const summary = element("summary", folder.name);
      summary.title = folder.name;
      summary.dataset.binderDragFolder = summary.dataset.binderDropFolder = folder.id;
      summary.draggable = true;
      details.append(summary, children);
      details.open = Boolean(query) || (binder.foldersOpen.get(folder.id) ?? containsCurrent.has(folder.id));
      disclosures.set(details, () => { binder.foldersOpen.set(folder.id, true); details.open = true; });
      details.addEventListener("toggle", () => {
        if (!binder.search.value.trim() && details.isConnected) binder.foldersOpen.set(folder.id, details.open);
      });
      const row = element("div", undefined, "binder-folder-row");
      row.dataset.binderDropFolder = folder.id;
      row.append(details, binderItemMenuButton(runtime, "folder", folder.id, folder.name));
      container.append(row);
    }
    for (const book of booksByFolder.get(parentId) || []) {
      const showAll = reveal || book.title.toLocaleLowerCase().includes(query);
      const sectionPreview = part => {
        if (book.shared || !part.available || !["chapter", "subheading"].includes(part.kind)) return undefined;
        const draft = binder.contents.byId.get(part.document_id);
        return draft?.title === part.title ? draft.title_preview : undefined;
      };
      const matchesPartTitle = part => textMatches.has(part.document_id) || matchesBinderTitle(query, part.title, sectionPreview(part));
      if (!showAll && !book.sections.some(matchesPartTitle)) continue;
      const structure = binderBookSectionTree(book);
      let chapterNumber = 0;
      const chapterNumbers = new Map(book.sections.filter(part => part.kind === "chapter")
        .map(part => [part.id, ++chapterNumber]));
      const row = element("div", undefined, "binder-book-row");
      const head = element("div", undefined, "binder-book-row-head");
      const children = element("div", undefined, "binder-book-sections");
      row.dataset.binderBook = head.dataset.binderBook = children.dataset.binderBook = book.id;
      head.dataset.binderBookDrop = children.dataset.binderBookDrop = book.id;
      children.id = `binder-book-${book.id}`;
      const toggle = makeButton("", () => {
        const expanded = children.hidden;
        binder.booksOpen.set(book.id, expanded);
        setExpanded(expanded);
      });
      toggle.className = "binder-book-toggle";
      toggle.setAttribute("aria-controls", children.id);
      const setExpanded = expanded => {
        children.hidden = !expanded;
        toggle.textContent = "";
        toggle.dataset.expanded = String(expanded);
        toggle.title = `${expanded ? "Collapse" : "Expand"} ${book.title}`;
        toggle.setAttribute("aria-label", toggle.title);
        toggle.setAttribute("aria-expanded", String(expanded));
      };
      setExpanded(Boolean(query) || (binder.booksOpen.get(book.id) ?? book.id === currentBook));
      disclosures.set(children, () => { binder.booksOpen.set(book.id, true); setExpanded(true); });
      const open = makeButton("", () => openBinderBook(runtime, book.id));
      open.className = "binder-book-open";
      open.dataset.binderOpenBook = book.id;
      open.append(binderIcon("book"), element("span", book.title, "binder-book-name"));
      if (book.shared || book.shared_baseline) open.append(element("span", book.shared ? "Shared" : "Original",
        `binder-draft-badge binder-draft-badge-${book.shared ? "shared" : "local"}`));
      open.title = `Open book: ${book.title}`;
      open.dataset.binderDragBook = book.id; open.draggable = true;
      open.setAttribute("aria-label", open.title);
      open.dataset.binderFileAction = "";
      open.disabled = binder.locked;
      head.append(toggle, open, binderBookMenu(runtime, book));
      const layout = binderBookLayout(book);
      for (const [identity, title] of [["title", layout.title_page_title], ["contents", layout.contents_title]]) {
        if (identity === "title" ? !layout.title_page : !layout.contents_page) continue;
        const sheet = makeButton(title, () => openBinderBook(runtime, book.id, identity));
        sheet.className = "binder-draft-open binder-book-generated";
        sheet.dataset.binderOpenBook = book.id;
        sheet.dataset.binderOpenSection = identity;
        sheet.dataset.binderFileAction = "";
        sheet.disabled = binder.locked;
        children.append(sheet);
      }
      binder.partsOpen ||= new Map();
      const matchesSection = (part, reveal) => reveal || matchesPartTitle(part) ||
        (structure.children.get(part.id) || []).some(child => matchesSection(child, false));
      const appendSections = (parent, container, reveal) => {
      for (const part of structure.children.get(parent) || []) {
        if (!matchesSection(part, reveal)) continue;
        const partLabel = part.title || (part.kind === "part" ? `Part ${book.sections.filter(row => row.kind === "part").findIndex(row => row.id === part.id) + 1}` : "Untitled");
        const preview = sectionPreview(part);
        const displayTitle = preview ?? partLabel;
        const number = chapterNumbers.get(part.id);
        const label = number ? [number, displayTitle].filter(Boolean).join(" · ") : displayTitle;
        const section = makeButton(label, () => openBinderBookSection(runtime, part, book.id));
        section.className = "binder-draft-open";
        section.dataset.binderOpenBook = book.id;
        section.dataset.binderOpenSection = part.id;
        section.title = displayTitle;
        if (preview !== undefined) section.dataset.binderTitlePreview = preview;
        if (preview === "") {
          section.title = number ? `Open empty chapter ${number}` : "Open empty draft";
          section.setAttribute("aria-label", section.title);
        }
        section.disabled = !part.available || binder.locked;
        if (part.available) section.dataset.binderFileAction = "";
        const sectionRow = element("div", undefined, "binder-book-section-row");
        sectionRow.dataset.binderBookSection = part.id;
        sectionRow.dataset.binderBook = book.id;
        sectionRow.draggable = Boolean(part.available);
        if (part.kind === "subheading") sectionRow.classList.add("binder-book-subheading-row");
        if (part.kind === "part" || structure.children.has(part.id)) {
          sectionRow.classList.add("binder-book-branch-row");
          if (part.kind === "part") sectionRow.classList.add("binder-book-part-row");
          const head = element("div", undefined, "binder-part-head binder-section-head");
          const nested = element("div", undefined, "binder-part-children binder-section-children");
          nested.id = `binder-part-${book.id}-${part.id}`;
          nested.dataset.binderBook = nested.dataset.binderBookDrop = book.id;
          nested.dataset.binderBookDropParent = nested.dataset.binderBookParent = part.id;
          if (part.kind === "part") nested.dataset.binderBookDropPart = part.id;
          head.dataset.binderBook = head.dataset.binderBookDrop = book.id;
          head.dataset.binderBookDropParent = head.dataset.binderBookParent = part.id;
          if (part.kind === "part") head.dataset.binderBookDropPart = part.id;
          const key = `${book.id}:${part.id}`;
          const toggle = makeButton("", () => { binder.partsOpen.set(key, nested.hidden); setExpanded(nested.hidden); });
          toggle.className = "binder-book-toggle binder-part-toggle";
          toggle.setAttribute("aria-controls", nested.id);
          const setExpanded = expanded => {
            nested.hidden = !expanded;
            toggle.dataset.expanded = String(expanded);
            toggle.title = `${expanded ? "Collapse" : "Expand"} ${part.kind === "part" ? "part " : ""}${partLabel}`;
            toggle.setAttribute("aria-label", toggle.title); toggle.setAttribute("aria-expanded", String(expanded));
          };
          setExpanded(Boolean(query) || (binder.partsOpen.get(key) ?? true));
          disclosures.set(nested, () => { binder.partsOpen.set(key, true); setExpanded(true); });
          if (part.kind === "part") {
            section.classList.add("binder-part-open");
            section.replaceChildren(binderIcon("part"), element("span", partLabel, "binder-book-section-name"));
          }
          head.append(toggle, section, binderBookMenu(runtime, book, part));
          sectionRow.append(head, nested);
          appendSections(part.id, nested, reveal || matchesPartTitle(part));
        } else {
          const head = element("div", undefined, "binder-part-head binder-section-head");
          const spacer = element("span", undefined, "binder-section-disclosure-space"); spacer.setAttribute("aria-hidden", "true");
          head.append(spacer, section, binderBookMenu(runtime, book, part));
          sectionRow.append(head);
        }
        container.append(sectionRow);
      }
      };
      appendSections(null, children, showAll);
      row.append(head, children);
      container.append(row);
    }
    for (const document of documentsByFolder.get(parentId) || []) {
      if (!reveal && !textMatches.has(document.id) && !matchesBinderTitle(query, document.title, document.title_preview)) continue;
      container.append(binderDraftRow(runtime, document, {sharedTitles, selected}));
    }
  };
  const fragment = document.createDocumentFragment();
  appendChildren(fragment, null, !query);
  if (!fragment.childElementCount) {
    const message = !query ? "Create a draft, folder or book to begin." :
      runtime.searchBinderDrafts && runtime.binderSearch?.query !== query ? "Searching draft text…" :
      runtime.binderSearch?.error ? "Draft text search is unavailable." : "No drafts, folders or books match.";
    fragment.append(element("p", message, "binder-empty"));
  }
  binder.tree.replaceChildren(fragment);
  renderWritingBinderFirstDrafts(runtime, keepPosition);
  if (typeof paintBinderBookDrag === "function") paintBinderBookDrag(runtime);
}

function renderWritingBinderSelection(runtime) {
  const binder = runtime.binder;
  const selected = new Set(binder.order);
  for (const checkbox of binder.tree.querySelectorAll("[data-binder-include]")) {
    checkbox.checked = selected.has(checkbox.dataset.binderInclude);
    checkbox.parentElement.toggleAttribute("data-binder-selected", checkbox.checked);
    checkbox.disabled = binder.locked || (!checkbox.checked && binder.order.length >= writingBinderLimit);
  }
  const rows = binder.order.map((id, position) => {
    const draft = binder.contents.byId.get(id);
    const title = draft?.title_preview || draft?.title || "Untitled";
    const row = element("li", undefined, "binder-ordered-draft");
    const name = element("span", title, "binder-ordered-name");
    if (draft?.title_preview) name.dataset.binderTitlePreview = "";
    name.title = title;
    const actions = element("div", undefined, "binder-order-actions");
    for (const [offset, label, symbol] of [[-1, "Move earlier", "↑"], [1, "Move later", "↓"]]) {
      const button = makeButton(symbol, () => {
        const to = position + offset;
        [binder.order[position], binder.order[to]] = [binder.order[to], binder.order[position]];
        renderWritingBinderSelection(runtime);
        const controls = binder.selection.children[to].querySelectorAll("button");
        const next = controls[offset < 0 ? 0 : 1];
        (next.disabled ? controls[offset < 0 ? 1 : 0] : next).focus({preventScroll: true});
      });
      button.title = label;
      button.setAttribute("aria-label", label + ": " + title);
      button.disabled = position + offset < 0 || position + offset >= binder.order.length;
      actions.append(button);
    }
    const remove = makeButton("×", () => {
      binder.order = binder.order.filter(selectedId => selectedId !== id);
      renderWritingBinderSelection(runtime);
      const next = binder.selection.children[Math.min(position, binder.order.length - 1)];
      (next?.querySelector("button:last-child") || binder.search).focus({preventScroll: true});
    });
    remove.title = "Remove from compilation";
    remove.setAttribute("aria-label", "Remove " + title + " from compilation");
    actions.append(remove);
    row.append(name, actions);
    return row;
  });
  binder.selection.replaceChildren(...rows);
  binder.exportArea.hidden = !rows.length;
  binder.count.textContent = rows.length === 0 ? "0 drafts selected" :
    rows.length === writingBinderLimit ? writingBinderLimit + " drafts selected · limit" :
      rows.length === 1 ? "1 draft selected" : rows.length + " drafts selected";
  binder.read.disabled = binder.compile.disabled = binder.locked || !rows.length;
  binder.groupSelection.disabled = binder.locked || !rows.length;
  binder.trashSummary.title = rows.length ? binderDestinationLabel("trash-selection", rows.length) : "Show Trash";
  binder.firstDraftsSummary.title = rows.length ? binderDestinationLabel("first-drafts-selection", rows.length) : "Show First drafts";
  reportWritingBinderSelection(runtime);
}

// Book tabs carry only server-authorized Book/section identities. The main tab
// follows numbered chapters; a second chapter tab retains its own fixed label.
function writingBookTabChapter(book, sectionId) {
  const sections = new Map((book?.sections || []).map(section => [section.id,section]));
  let section = sections.get(sectionId), visited = new Set();
  while (section && !visited.has(section.id)) {
    if (section.kind === 'chapter') return section;
    visited.add(section.id);
    section = sections.get(section.parent_section_id || section.parent_part_id);
  }
  return null;
}

function installWritingBookTabs(runtime) {
  if (runtime.compact || runtime.bookTabs) return;
  const doc = runtime.root.ownerDocument, view = doc.defaultView, {signal} = runtime.controller;
  const state = runtime.bookTabs = {data:{},route:'',published:'',pending:false};
  function publish(focused = false) {
    if (runtime.bookModePosition) return;
    const binder = runtime.binder, book = binder?.contents?.booksById.get(binder.bookOverviewId);
    if (!book || binder.reading.hidden) return;
    let sectionId = '';
    if (focused) {
      const active = runtime.root.getRootNode().activeElement || doc.activeElement;
      for (const [id,body] of binder.bookBodies || []) if (body === active || body.contains(active)) sectionId = id;
      for (const [id,title] of binder.bookTitles || []) if (title === active || title.contains(active)) sectionId = id;
    }
    if (!sectionId) {
      const well = runtime.a4.well, frame = well.getBoundingClientRect(), top = frame.top+Math.min(64,(frame.height || well.clientHeight || 500)/4);
      let best = null;
      for (const [id,page] of binder.bookPages || []) {
        const rect = page.getBoundingClientRect();
        if (rect.bottom <= frame.top || rect.top >= frame.bottom) continue;
        if (!best || rect.top <= top && (best.top > top || rect.top >= best.top)) best = {id,top:rect.top};
      }
      sectionId = best?.id || '';
    }
    if (sectionId && typeof setWritingBinderBookPosition === 'function') setWritingBinderBookPosition(runtime, book.id, sectionId);
    const chapter = writingBookTabChapter(book,sectionId);
    const tab = state.data.initial_book === book.id && state.data.initial_book_tab ? state.data.initial_book_tab : 'studio-book:'+book.id;
    const detail = {book_id:book.id,tab_id:tab,section_id:chapter?.id || ''};
    const signature = JSON.stringify(detail);
    if (signature === state.published) return;
    state.published = signature;
    state.lastPublished = detail;
    doc.dispatchEvent(new view.CustomEvent('care-writing-book-position',{detail}));
  }
  state.publish = publish;
  const schedule = () => {
    if (state.pending) return;
    state.pending = true;
    view.requestAnimationFrame(() => { state.pending = false;if (!signal.aborted) publish(false); });
  };
  runtime.a4.well.addEventListener('scroll',schedule,{signal,passive:true});
  runtime.root.addEventListener('focusin',()=>publish(true),{signal});
  runtime.root.addEventListener('input',()=>publish(true),{signal});
  view.addEventListener('resize',schedule,{signal});
  const observer = typeof view.MutationObserver === 'function' ? new view.MutationObserver(schedule) : null;
  if (runtime.binder?.reading) observer?.observe(runtime.binder.reading,{childList:true,subtree:true});
  signal.addEventListener('abort',()=>observer?.disconnect(),{once:true});
}

function updateWritingBookTabs(runtime, data) {
  const state = runtime.bookTabs;
  if (!state) return;
  const previousBook = state.data.initial_book;
  if (state.data !== data) state.published = '';
  state.data = data;
  if (previousBook && !data.initial_book && runtime.binder?.bookOverviewId && typeof closeBinderReading === 'function') {
    closeBinderReading(runtime,false);
  }
  const route = JSON.stringify([data.initial_book || '',data.initial_book_tab || '',data.initial_book_section || '']);
  if (route !== state.route && data.initial_book === runtime.binder?.bookOverviewId) {
    // The incoming reading position is more precise than the saved chapter
    // route. Consume that route without jumping over the mode handoff.
    if (runtime.bookModePosition?.bookId === data.initial_book) {
      state.route = route;
      return;
    }
    const echo = state.lastPublished;
    if (echo?.book_id === data.initial_book && echo.tab_id === data.initial_book_tab &&
        echo.section_id === (data.initial_book_section || "")) {
      state.route = route;
      state.published = JSON.stringify(echo);
      return;
    }
    const section = data.initial_book_section || (runtime.binder.bookPages?.has('title') ? 'title' : runtime.binder.bookPages?.keys().next().value);
    if (section && runtime.binder.bookPages?.has(section)) {
      state.route = route; state.published = '';
      jumpToBinderBookPage(runtime,section);
    }
  } else if (!data.initial_book) state.route = route;
  state.publish(false);
}

const writingFontFamilies = new Set([
  "Iowan Old Style", "Georgia", "Palatino", "Times New Roman", "Helvetica", "Arial", "Menlo",
]);
const writingDefaultFont = "var(--serif, Georgia)";
const writingDefaultSize = "var(--writing-default-size, 12pt)";
const writingLineHeights = new Set(["1", "1.15", "1.3", "1.5", "2"]);
const writingParagraphSelector = "p, div, h1, h2, h3, h4, h5, h6, blockquote, pre";
const writingHeadingSelector = "h1, h2, h3, h4, h5, h6";
const writingInlineMarks = new Map([
  ["bold", ["strong", "strong, b"]],
  ["italic", ["em", "em, i"]],
  ["underline", ["u", "u"]],
  ["strikeThrough", ["s", "s, strike, del"]],
]);
const writingListCommands = {insertUnorderedList: "ul", insertOrderedList: "ol"};

function safeWritingFont(value) {
  const family = String(value || "").trim().replace(/^(["'])(.*)\1$/, "$2");
  return writingFontFamilies.has(family) || family === writingDefaultFont ? family : "";
}

function safeWritingSize(value) {
  const size = String(value || "").trim();
  if (size === writingDefaultSize) return size;
  const points = /^(\d{1,2})pt$/.exec(size)?.[1];
  return points && Number(points) >= 8 && Number(points) <= 72 ? Number(points) + "pt" : "";
}

function safeWritingLineHeight(value) {
  return typeof value === "string" && writingLineHeights.has(value) ? value : "";
}

function writingParagraphTextNodes(unit) {
  const nodes = [];
  const walker = unit.ownerDocument.createTreeWalker(unit, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.length && !node.parentElement.closest("[contenteditable=false], [data-writing-footnote], [data-a4-break]")) nodes.push(node);
  }
  return nodes;
}

function writingLineSpacingAt(unit) {
  return safeWritingLineHeight(unit?.style?.lineHeight) || "auto";
}

function paintWritingLineSpacing(runtime, units) {
  if (!runtime.lineSpacing) return;
  const first = writingLineSpacingAt(units[0]);
  runtime.lineSpacing.value = units.every(unit => writingLineSpacingAt(unit) === first) ? first : "";
  const available = writingLineSpacingAvailable(runtime);
  runtime.lineSpacing.disabled = runtime.paper.contentEditable !== "true" || !available;
  runtime.lineSpacing.title = !available ?
    "Restart CARE Remote on the host Mac to enable shared line spacing." : "Line spacing for the selected paragraphs";
}

function writingLineSpacingAvailable(runtime) {
  if (runtime.binder?.bookOverviewId) {
    const book = runtime.binder.contents?.booksById.get(runtime.binder.bookOverviewId);
    return !book?.shared || book.line_spacing === 1;
  }
  if (typeof writingSharedDocument !== "function" || !writingSharedDocument(runtime.docId)) return true;
  const state = runtime.collaboration;
  return (state?.base?.line_spacing ?? state?.config?.line_spacing) === 1;
}

function writingLineSpacing(runtime, range, value) {
  if (value !== "auto" && !safeWritingLineHeight(value)) return false;
  const units = writingParagraphUnits(runtime.paper, range);
  for (const unit of units) {
    if (value === "auto") {
      unit.style.removeProperty("line-height");
      // Older full-paragraph font edits wrapped every word in a span. Move a
      // uniform text size onto the paragraph so its old larger strut does not
      // leave oversized leading around the smaller manuscript text.
      const sizes = writingParagraphTextNodes(unit).map(node => writingTypographyAt(runtime.paper, node).size);
      if (sizes.length && sizes[0] && sizes.every(size => size === sizes[0])) {
        unit.style.fontSize = sizes[0] + "pt";
        for (const descendant of unit.querySelectorAll("[style]")) {
          if (!descendant.closest("[contenteditable=false], [data-writing-footnote], [data-a4-break]")) {
            descendant.style.removeProperty("font-size");
            if (!descendant.style.length) descendant.removeAttribute("style");
          }
        }
      }
    } else unit.style.lineHeight = value;
    if (!unit.style.length) unit.removeAttribute("style");
  }
  return Boolean(units.length);
}

function writingLogicalParagraph(paper, node) {
  const block = topBlock(paper, node);
  const nested = writingElement(node)?.closest(writingParagraphSelector);
  return nested && block?.contains(nested) ? nested : block;
}

function writingParagraphUnits(paper, range) {
  if (range.collapsed) {
    const unit = writingLogicalParagraph(paper, range.startContainer);
    return unit ? [unit] : selectedWritingBlocks(paper, range);
  }
  return selectedWritingBlocks(paper, range).flatMap(block => {
    if (block.localName !== "div") return [block];
    const children = [...block.children].filter(child => child.matches(writingParagraphSelector));
    return children.length ? children.filter(child => {
      if (!range.intersectsNode(child)) return false;
      if (!child.contains(range.endContainer) || child.contains(range.startContainer)) return true;
      const prefix = range.cloneRange();
      prefix.setStart(child, 0);
      const content = prefix.cloneContents();
      return Boolean(content.textContent || content.querySelector("br"));
    }) : [block];
  });
}

function writingTypographyAt(paper, node) {
  let font = "", size = "";
  for (let ancestor = writingElement(node); ancestor && ancestor !== paper; ancestor = ancestor.parentElement) {
    font ||= safeWritingFont(ancestor.style?.fontFamily);
    size ||= safeWritingSize(ancestor.style?.fontSize);
    if (font && size) break;
  }
  return {font: writingFontFamilies.has(font) ? font : "default", size: size.endsWith("pt") ? size.slice(0, -2) : ""};
}

function writingHardLine(unit, selected) {
  if (!unit.querySelector("br") && !/[\r\n]/.test(unit.textContent)) return null;
  const left = document.createRange();
  const right = document.createRange();
  const compare = (a, b) => {
    left.setStart(...a);
    left.collapse(true);
    right.setStart(...b);
    right.collapse(true);
    return left.compareBoundaryPoints(Range.START_TO_START, right);
  };
  const first = [unit, 0];
  const last = [unit, unit.childNodes.length];
  const start = [selected.startContainer, selected.startOffset];
  const end = [selected.endContainer, selected.endOffset];
  let from = first;
  let to = last;
  const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const boundaries = [];
    if (node.nodeType === Node.TEXT_NODE) {
      for (const match of node.data.matchAll(/\r\n|[\r\n]/g)) {
        boundaries.push([[node, match.index], [node, match.index + match[0].length]]);
      }
    } else if (node.localName === "br") {
      const parent = node.parentNode;
      const offset = Array.prototype.indexOf.call(parent.childNodes, node);
      boundaries.push([[parent, offset], [parent, offset + 1]]);
    }
    for (const [before, after] of boundaries) {
      if (compare(after, start) <= 0) from = after;
      if (compare(before, end) >= 0) {
        to = before;
        break;
      }
    }
    if (to !== last) break;
  }
  if (from === first && to === last || compare(from, to) >= 0) return null;
  return {first, from, to, last};
}

function writingStylePiece(unit, tag, start, end) {
  const range = document.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  const content = range.cloneContents();
  if (!content.childNodes.length) return null;
  const part = element(tag);
  part.style.cssText = unit.style.cssText;
  part.style.removeProperty("--writing-a4-gap");
  part.append(content);
  return part;
}

function splitWritingStyleUnit(runtime, unit, range, tag) {
  const cuts = writingHardLine(unit, range);
  if (!cuts) return false;
  const {first, from, to, last} = cuts;
  const middle = writingStylePiece(unit, tag, from, to);
  if (!middle || !middle.textContent.trim()) return false;
  // Hard breaks inside a pasted heading usually belong to the surrounding
  // body. Keep the original anchor wrapper and all characters for citations.
  const heading = unit.matches(writingHeadingSelector);
  const before = writingStylePiece(unit, unit.localName, first, from);
  const after = writingStylePiece(unit, heading ? "p" : unit.localName, to, last);
  if (!before?.textContent.trim() && !after?.textContent.trim()) return false;
  const pieces = [before, middle, after].filter(Boolean);
  if (unit.parentElement === runtime.paper) {
    const wrapper = element("div");
    wrapper.dataset.blockId = unit.dataset.blockId;
    wrapper.append(...pieces);
    unit.replaceWith(wrapper);
  } else unit.replaceWith(...pieces);
  return true;
}

function writingTypography(runtime, range, command, value) {
  const font = value === "default" ? writingDefaultFont : safeWritingFont(value);
  const size = !value || value === "default" ? writingDefaultSize : safeWritingSize(value + "pt");
  if (command === "fontFamily" && !font || command === "fontSize" && !size) return false;
  const reset = command === "clearTypography";
  const apply = (node, explicit) => {
    if (command === "fontFamily" || reset) node.style.fontFamily = reset ? (explicit ? writingDefaultFont : "") : font;
    if (command === "fontSize" || reset) node.style.fontSize = reset ? (explicit ? writingDefaultSize : "") : size;
    if (!node.style.length) node.removeAttribute("style");
  };
  if (range.collapsed) {
    const block = writingParagraphUnits(runtime.paper, range)[0];
    if (!block) return false;
    apply(block, false);
    return true;
  }
  const bookmark = writingHistoryBookmark(runtime, range);
  const portions = writingTextPortions(range);
  const selected = new Map(portions.map(portion => [portion.node, portion]));
  const wholeNodes = new Set();
  const whole = writingParagraphUnits(runtime.paper, range).filter(unit => {
    const nodes = writingParagraphTextNodes(unit);
    const complete = nodes.length && nodes.every(node => {
      const portion = selected.get(node);
      return portion && portion.start === 0 && portion.end === node.length;
    });
    if (complete) for (const node of nodes) wholeNodes.add(node);
    return complete;
  });
  for (const unit of whole) {
    apply(unit, false);
    for (const descendant of unit.querySelectorAll("[style]")) {
      if (descendant.closest("[contenteditable=false], [data-writing-footnote], [data-a4-break]")) continue;
      if (command === "fontFamily" || reset) descendant.style.removeProperty("font-family");
      if (command === "fontSize" || reset) descendant.style.removeProperty("font-size");
      if (!descendant.style.length) descendant.removeAttribute("style");
    }
  }
  for (const {node, start, end} of portions) {
    if (wholeNodes.has(node)) continue;
    if (start === 0 && end === node.length && node.parentElement.localName === "span" &&
        node.parentElement.childNodes.length === 1) {
      apply(node.parentElement, true);
      continue;
    }
    if (end < node.length) node.splitText(end);
    const selected = start ? node.splitText(start) : node;
    const wrapper = element("span");
    apply(wrapper, true);
    selected.before(wrapper);
    wrapper.append(selected);
  }
  if (!portions.length) return false;
  restoreWritingHistoryBookmark(runtime, bookmark);
  return true;
}

function writingTextPortions(range) {
  const portions = [];
  function add(node) {
    if (node.parentElement.closest("[contenteditable=false], [data-writing-footnote], [data-a4-break]")) return;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (start < end) portions.push({node, start, end});
  }
  const ancestor = range.commonAncestorContainer;
  if (ancestor.nodeType === Node.TEXT_NODE) add(ancestor);
  else {
    const walker = document.createTreeWalker(ancestor, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (range.intersectsNode(node)) add(node);
    }
  }
  return portions;
}

function writingFormatState(paper, range, command) {
  const start = writingElement(range.startContainer);
  const listTag = writingListCommands[command];
  if (listTag) {
    const list = start.closest("ul, ol");
    return list?.localName === listTag && paper.contains(list);
  }
  const mark = writingInlineMarks.get(command);
  if (mark && !range.collapsed) return Boolean(start.closest(mark[1]));
  return null;
}

function styleSimpleWritingList(runtime, range, tag) {
  if (!tag) return false;
  const blocks = selectedWritingBlocks(runtime.paper, range);
  if (blocks.length !== 1) return false;
  const [block] = blocks;
  const list = block.matches("ul, ol");
  if (!list && !block.matches("p, div")) return false;
  const source = list ? block.firstElementChild : block;
  if (!source || (list && block.childNodes.length !== 1) ||
      source.querySelector("p, div, h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, pre, hr")) return false;
  const unlist = block.localName === tag;
  const replacement = element(unlist ? "p" : tag);
  replacement.dataset.blockId = block.dataset.blockId;
  replacement.style.cssText = block.style.cssText;
  replacement.style.removeProperty("--writing-a4-gap");
  const destination = unlist ? replacement : element("li");
  const {startContainer, startOffset, endContainer, endOffset} = range;
  destination.append(...source.childNodes);
  if (!unlist) replacement.append(destination);
  block.replaceWith(replacement);
  const restored = document.createRange();
  const point = (node, offset) => {
    if (node === source) return [destination, offset];
    if (node !== block) return [node, offset];
    return [replacement, unlist && offset ? replacement.childNodes.length : offset];
  };
  restored.setStart(...point(startContainer, startOffset));
  restored.setEnd(...point(endContainer, endOffset));
  restoreSelection(runtime, restored, runtime.rangeReversed);
  return true;
}

function styleWritingInline(runtime, range, command) {
  const [tag, selector] = writingInlineMarks.get(command);
  const portions = writingTextPortions(range);
  if (!portions.length) return false;
  const bookmark = writingHistoryBookmark(runtime, range);
  const remove = portions.every(({node}) => node.parentElement.closest(selector));
  for (const {node, start, end} of portions) {
    if (!remove && node.parentElement.closest(selector)) continue;
    if (end < node.length) node.splitText(end);
    const selected = start ? node.splitText(start) : node;
    if (remove) unwrapWritingMark(selected, selector);
    else {
      const wrapper = element(tag);
      selected.before(wrapper);
      wrapper.append(selected);
    }
  }
  restoreWritingHistoryBookmark(runtime, bookmark);
  return true;
}

function unwrapWritingMark(selected, selector) {
  // Lift only the selected text out of its marks. Move the surrounding nodes
  // intact so links, other emphasis and citation markers stay where they were.
  let content = selected;
  while (content.parentElement.closest(selector)) {
    const parent = content.parentElement;
    const after = parent.cloneNode(false);
    while (content.nextSibling) after.append(content.nextSibling);
    if (!parent.matches(selector)) {
      const retained = parent.cloneNode(false);
      retained.append(content);
      content = retained;
    }
    parent.after(content);
    if (after.firstChild) content.after(after);
    if (!parent.firstChild) parent.remove();
  }
}

function writingHeadingLabel(node) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let label = "";
  for (let child = walker.nextNode(); child; child = walker.nextNode()) {
    if (child.localName === "br") break;
    if (child.nodeType !== Node.TEXT_NODE) continue;
    const line = child.data.split(/[\r\n]/, 1)[0];
    label += line;
    if (line.length !== child.data.length || label.length > 110) break;
  }
  label = label.replace(/\s+/g, " ").trim();
  return label.length > 110 ? label.slice(0, 107).trimEnd() + "…" : label;
}
// Paragraph and heading definitions travel with the draft's ordinary HTML.
// Only the first anchored block carries the typed registry; normal paste never
// imports it. Inline formatting makes the saved appearance readable everywhere.
const writingNamedStyles = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6"]);
const writingStyleMemory = new WeakMap();

function validatedWritingParagraphStyles(value) {
  let definitions;
  try { definitions = typeof value === "string" && value.length <= 4096 ? JSON.parse(value) : value; }
  catch { return {}; }
  if (!definitions || typeof definitions !== "object" || Array.isArray(definitions) ||
      Object.keys(definitions).length > 7) return {};
  const result = {};
  const fields = ["font", "size", "bold", "italic", "underline", "align"];
  for (const [tag, style] of Object.entries(definitions)) {
    if (!writingNamedStyles.has(tag) || !style || typeof style !== "object" || Array.isArray(style) ||
        Object.keys(style).some(key => !fields.includes(key) && !["weight", "lineHeight"].includes(key)) || fields.some(key => !Object.hasOwn(style, key)) ||
        !(style.font === "default" || writingFontFamilies.has(style.font)) ||
        !(style.size === "default" || typeof style.size === "string" && /^(?:[89]|[1-6][0-9]|7[0-2])$/.test(style.size)) ||
        ["bold", "italic", "underline"].some(key => typeof style[key] !== "boolean") ||
        Object.hasOwn(style, "weight") && !["400", "500", "600", "700", "800", "900"].includes(style.weight) ||
        Object.hasOwn(style, "lineHeight") && style.lineHeight !== "auto" && !safeWritingLineHeight(style.lineHeight) ||
        !["left", "center", "right", "justify"].includes(style.align)) return {};
    result[tag] = Object.fromEntries(fields.map(key => [key, style[key]]));
    if (Object.hasOwn(style, "weight")) result[tag].weight = style.weight;
    if (Object.hasOwn(style, "lineHeight")) result[tag].lineHeight = style.lineHeight;
  }
  return result;
}

function encodedWritingParagraphStyles(value) {
  const definitions = validatedWritingParagraphStyles(value);
  const ordered = Object.fromEntries(Object.keys(definitions).sort().map(tag => [tag,
    Object.fromEntries(Object.entries(definitions[tag]).sort(([left], [right]) => left.localeCompare(right))),
  ]));
  return Object.keys(ordered).length ? JSON.stringify(ordered) : "";
}

function adoptWritingParagraphStyles(runtime) {
  const definitions = validatedWritingParagraphStyles(runtime.paper.firstElementChild?.dataset.writingStyles || "{}");
  writingStyleMemory.set(runtime.paper, definitions);
  return definitions;
}

function writingParagraphDefinitions(runtime) {
  const saved = runtime.paper.firstElementChild?.dataset.writingStyles;
  if (saved) {
    const definitions = validatedWritingParagraphStyles(saved);
    writingStyleMemory.set(runtime.paper, definitions);
    return definitions;
  }
  return writingStyleMemory.get(runtime.paper) || {};
}

function preserveWritingParagraphStyles(runtime) {
  const definitions = writingParagraphDefinitions(runtime);
  const encoded = encodedWritingParagraphStyles(definitions);
  const first = runtime.paper.firstElementChild;
  for (const block of runtime.paper.children) {
    if (block === first && encoded) block.dataset.writingStyles = encoded;
    else delete block.dataset.writingStyles;
  }
}

function writeWritingParagraphDefinitions(runtime, definitions) {
  writingStyleMemory.set(runtime.paper, definitions);
  const first = runtime.paper.firstElementChild;
  if (first) first.dataset.writingStyles = encodedWritingParagraphStyles(definitions);
  preserveWritingParagraphStyles(runtime);
}

function clearWritingParagraphFontOverrides(unit) {
  for (const node of unit.querySelectorAll("[style]")) {
    if (node.closest("[data-writing-footnote], [data-a4-break], [contenteditable=false]")) continue;
    node.style.removeProperty("font-family");
    node.style.removeProperty("font-size");
    if (!node.style.length) node.removeAttribute("style");
  }
}

function applyWritingNamedStyle(unit, style) {
  clearWritingParagraphFontOverrides(unit);
  // A heading's whole label takes its named style. Imported/direct marks must
  // not silently keep it bold or italic after that state was turned off.
  // Body paragraphs retain intentional emphasis within their prose.
  if (/^h[1-6]$/.test(unit.localName || "")) {
    for (const node of unit.querySelectorAll("b, strong, i, em, u")) {
      if (node.closest("[data-writing-footnote], [data-a4-break], [contenteditable=false]")) continue;
      node.replaceWith(...node.childNodes);
    }
    for (const node of unit.querySelectorAll("[style]")) {
      if (node.closest("[data-writing-footnote], [data-a4-break], [contenteditable=false]")) continue;
      for (const property of ["font-weight", "font-style", "text-decoration-line"]) node.style.removeProperty(property);
      if (!node.style.length) node.removeAttribute("style");
    }
  }
  unit.style.textAlign = style.align;
  unit.style.fontFamily = style.font === "default" ? writingDefaultFont : style.font;
  unit.style.fontSize = style.size === "default" ? writingDefaultSize : style.size + "pt";
  unit.style.fontWeight = style.weight || (style.bold ? "700" : "400");
  unit.style.fontStyle = style.italic ? "italic" : "normal";
  unit.style.textDecorationLine = style.underline ? "underline" : "none";
  unit.style.lineHeight = safeWritingLineHeight(style.lineHeight);
}

function applyWritingParagraphPreset(runtime, tag, range = writingSelectionRange(runtime.paper) || runtime.range) {
  const style = writingParagraphDefinitions(runtime)[tag];
  if (!style || !rangeInPaper(runtime.paper, range)) return false;
  const units = writingParagraphUnits(runtime.paper, range).filter(unit => unit.localName === tag);
  for (const unit of units) applyWritingNamedStyle(unit, style);
  return Boolean(units.length);
}

function resetWritingParagraphTypography(runtime, range) {
  const defaults = writingParagraphDefinitions(runtime).p;
  const units = writingParagraphUnits(runtime.paper, range);
  for (const unit of units) {
    clearWritingParagraphFontOverrides(unit);
    unit.style.fontFamily = defaults && defaults.font !== "default" ? defaults.font : writingDefaultFont;
    unit.style.fontSize = defaults && defaults.size !== "default" ? defaults.size + "pt" : writingDefaultSize;
  }
  return Boolean(units.length);
}

function selectedWritingParagraphStyle(runtime, range) {
  const unit = writingParagraphUnits(runtime.paper, range)[0];
  const tag = unit?.localName;
  if (!writingNamedStyles.has(tag)) return null;
  const selectedNode = writingElement(range.startContainer);
  const node = selectedNode && unit.contains(selectedNode) ? selectedNode : unit;
  const view = unit.ownerDocument.defaultView;
  const computed = view.getComputedStyle(node);
  const paragraph = view.getComputedStyle(unit);
  const explicit = writingTypographyAt(runtime.paper, node);
  const size = explicit.size || String(Math.max(8, Math.min(72, Math.round(parseFloat(computed.fontSize) * .75) || 12)));
  const weight = ["400", "500", "600", "700", "800", "900"].includes(computed.fontWeight) ? computed.fontWeight :
    computed.fontWeight === "bold" ? "700" : "400";
  return {tag, style: {
    font: explicit.font || "default", size, weight,
    bold: computed.fontWeight === "bold" || Number(computed.fontWeight) >= 600,
    italic: computed.fontStyle === "italic",
    underline: Boolean(node.closest("u")) || [computed, paragraph].some(value =>
      (value.textDecorationLine || value.textDecoration || "").split(/\s+/).includes("underline")),
    align: ["left", "center", "right", "justify"].includes(paragraph.textAlign) ? paragraph.textAlign : "left",
    ...(writingLineSpacingAvailable(runtime) ? {lineHeight: writingLineSpacingAt(unit)} : {}),
  }};
}

function updateWritingParagraphStyle(runtime, range) {
  const selected = selectedWritingParagraphStyle(runtime, range);
  if (!selected) return false;
  const bookmark = typeof writingHistoryBookmark === "function" ? writingHistoryBookmark(runtime, range) : null;
  const changed = setWritingParagraphStyle(runtime, selected.tag, selected.style);
  if (bookmark) restoreWritingHistoryBookmark(runtime, bookmark);
  return changed;
}

function setWritingParagraphStyle(runtime, tag, style) {
  const valid = validatedWritingParagraphStyles({[tag]: style});
  if (!valid[tag]) return false;
  const definitions = {...writingParagraphDefinitions(runtime), [tag]: style};
  const units = [...runtime.paper.querySelectorAll(tag)];
  for (const unit of units) {
    if (unit.closest("[data-writing-footnote], [data-a4-break], [contenteditable=false]")) continue;
    applyWritingNamedStyle(unit, style);
  }
  writeWritingParagraphDefinitions(runtime, definitions);
  return Boolean(runtime.paper.firstElementChild);
}

function writingParagraphStylesAvailable(runtime) {
  if (runtime.binder?.bookOverviewId || typeof writingSharedDocument !== "function" || !writingSharedDocument(runtime.docId)) return true;
  const state = runtime.collaboration;
  return (state?.base?.paragraph_styles ?? state?.config?.paragraph_styles) === 1;
}

function paintWritingParagraphStyleMenu(runtime) {
  const update = runtime.root?.querySelector?.('[data-command="updateParagraphStyle"]');
  if (!update) return;
  const tag = runtime.format?.value;
  const named = writingNamedStyles.has(tag);
  const label = tag === "p" ? "Paragraph" : /^h[1-6]$/.test(tag || "") ? "Heading " + tag.slice(1) : "style";
  update.textContent = `Update ${label} to match selection`;
  const available = writingParagraphStylesAvailable(runtime);
  update.disabled = !named || runtime.paper.contentEditable !== "true" || !available;
  update.title = available ? "Apply the selected formatting to this style throughout the document" :
    "Save shared edits, then restart CARE Remote on the host Mac to enable shared paragraph styles.";
  const reset = runtime.root.querySelector('[data-command="resetParagraphFont"]');
  if (reset) reset.disabled = runtime.paper.contentEditable !== "true";
}

// Explicit plain-text paste keeps the destination's typography and never
// interprets copied Library tokens or shared-footnote metadata.
function insertWritingMatchStyle(runtime, target, text) {
  if (typeof text !== "string" || !text || !currentClipboardTarget(runtime, target)) return;
  const normalized = text.replace(/\r\n?/g, "\n");
  if (target.range && selectedFootnotes(runtime.paper, target.range).length) {
    // Replacing an existing citation must use the ordinary citation transaction
    // so Undo and the other collaborator retain the correct footnote identities.
    return clipboardFootnoteAction(runtime, target, {
      document_id: runtime.docId, text: normalized,
      html: writingClipboardEscape(normalized).replaceAll("\n", "<br>"), slots: [],
    });
  }
  return insertClipboard(runtime, target, normalized);
}

async function pasteWritingAndMatchStyle(runtime, providedText = null) {
  runtime.matchStylePasteTarget = null;
  if (runtime.binder?.bookOverviewId) return pasteBinderBookFromMenu(runtime, providedText);
  const target = clipboardTarget(runtime);
  if (!currentClipboardTarget(runtime, target) || runtime.paper.contentEditable !== "true") return;
  let text = providedText;
  if (text == null) {
    runtime.matchStylePasteTarget = target;
    try { text = await readWritingPlainClipboard(runtime); }
    catch {
      if (runtime.matchStylePasteTarget !== target || !currentClipboardTarget(runtime, target)) return;
      // Browsers that deny scripted clipboard reads can still deliver a real
      // paste event at the saved caret, without moving the text into a dialog.
      restoreSelection(runtime, target.range);
      status(runtime, "Press ⌘V to paste and match style.");
      return;
    }
    if (runtime.matchStylePasteTarget !== target) return;
    runtime.matchStylePasteTarget = null;
  }
  if (typeof text === "string") return insertWritingMatchStyle(runtime, target, text);

}

function writingPasteMatchAtFocus(runtime, event, target) {
  if (event.defaultPrevented || (!runtime.docId && !runtime.binder?.bookOverviewId) || !runtime.root.isConnected ||
      runtime.composing || runtime.composingFootnote || !target ||
      target.closest?.("input, textarea, select, [data-footnote-note]")) return false;
  const bookBody = runtime.binder?.bookOverviewId &&
    typeof binderBookEditingTarget === "function" && binderBookEditingTarget(runtime);
  const paper = bookBody || runtime.paper;
  if (!paper?.contains(target) || paper.contentEditable !== "true") return false;
  event.preventDefault();
  void pasteWritingAndMatchStyle(runtime,
    typeof event.detail?.text === "string" ? event.detail.text : null);
  return true;
}

function installWritingPasteMatch(runtime) {
  const {signal} = runtime.controller;
  const doc = runtime.paper.ownerDocument;
  const options = runtime.formatting?.querySelector("[data-format-more-options]");
  if (options) {
    const paste = doc.createElement("button");
    paste.type = "button";
    paste.textContent = "Paste and Match Style";
    paste.title = "Paste and Match Style (⌥⇧⌘V)";
    paste.addEventListener("pointerdown", () => rememberSelection(runtime), {signal});
    paste.addEventListener("click", () => void pasteWritingAndMatchStyle(runtime), {signal});
    options.append(paste);
  }
  doc.addEventListener("paste", event => {
    const target = runtime.matchStylePasteTarget;
    if (!target) return;
    runtime.matchStylePasteTarget = null;
    const focused = event.composedPath?.()[0] || event.target;
    if (!currentClipboardTarget(runtime, target) || !runtime.paper.contains(focused) || !event.clipboardData) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    insertWritingMatchStyle(runtime, target, event.clipboardData.getData("text/plain"));
  }, {capture: true, signal});
  doc.addEventListener("pointerdown", () => { runtime.matchStylePasteTarget = null; }, {capture: true, signal});
  doc.addEventListener("care-native-edit-command", event => {
    if (event.detail?.command !== "paste-match-style") return;
    writingPasteMatchAtFocus(runtime, event,
      runtime.root.getRootNode().activeElement || doc.activeElement);
  }, {signal});
  doc.addEventListener("keydown", event => {
    const ordinaryPaste = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey &&
      (event.code === "KeyV" || String(event.key || "").toLowerCase() === "v");
    if (!ordinaryPaste && !["Meta", "Control", "Alt", "Shift"].includes(event.key)) runtime.matchStylePasteTarget = null;
    const key = event.code === "KeyV" || String(event.key || "").toLowerCase() === "v";
    if (!key || !event.metaKey || event.ctrlKey || !event.altKey || !event.shiftKey ||
        event.isComposing || event.getModifierState?.("AltGraph")) return;
    writingPasteMatchAtFocus(runtime, event, writingShortcutTarget(runtime, event));
  }, {capture: true, signal});
}

const writeBesidePanelOwners = new WeakMap();

function setWriteBesideMinimized(runtime, minimized) {
  const tools = runtime.writeBesideMinimize;
  if (!tools || tools.minimized === minimized) return false;
  tools.set(minimized);
  return true;
}

function installWriteBesideMinimize(runtime, panel) {
  if (!runtime.compact || !panel?.isConnected) return;
  if (runtime.writeBesideMinimize?.panel === panel) return;
  runtime.writeBesideMinimize?.close();
  const doc = runtime.root.ownerDocument, view = doc.defaultView;
  if (!doc.body || !doc.head) return;
  const button = doc.createElement("button");
  button.type = "button"; button.className = "care-write-beside-resume"; button.hidden = true;
  button.title = "Resume Write beside"; button.setAttribute("aria-label", "Resume Write beside");
  button.setAttribute("aria-expanded", "false");
  button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 20 20"><path d="M4 4h8M4 8h5M4 12h3m4 3-3 1 1-3 6-6 2 2-6 6Z"/></svg>';
  const style = doc.createElement("style");
  style.textContent = `
    [data-care-write-beside-minimized] { visibility:hidden!important; pointer-events:none!important; }
    #main[data-tab-write-split] > #studio-workspace[data-care-write-beside-minimized] { display:none!important; }
    .care-write-beside-resume {
      position:fixed; z-index:999991; box-sizing:border-box;
      right:var(--write-beside-resume-right,max(1rem,env(safe-area-inset-right)));
      bottom:var(--write-beside-resume-bottom,calc(max(1rem,env(safe-area-inset-bottom)) + 3.35rem));
      display:grid; place-items:center; width:2.6rem; height:2.6rem; padding:.5rem;
      border:1px solid #8db7aa9e; border-radius:.7rem; background:#20272a; color:#a4c9bd;
      box-shadow:inset 0 1px #c9e6df1c,0 .35rem 1rem #0005; cursor:pointer;
    }
    .care-write-beside-resume[hidden] { display:none!important; }
    .care-write-beside-resume:is(:hover,:focus-visible) { border-color:#b3d8ca; background:#303d3d; outline:2px solid #a4c9bd55; outline-offset:2px; }
    .care-write-beside-resume svg { width:1.2rem; height:1.2rem; fill:none; stroke:currentColor; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }
  `;
  doc.head.append(style); doc.body.append(button);
  const controller = new view.AbortController(), {signal} = controller;
  let saved;
  const tools = runtime.writeBesideMinimize = {panel, button, minimized:false, request:runtime.writingClipboardRequest};
  const fit = () => {
    const visual = view.visualViewport;
    const mobile = Boolean(view.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches || view.navigator?.maxTouchPoints);
    const keyboard = mobile && visual && (visual.scale || 1) <= 1.05 &&
      Math.max(view.innerHeight, doc.documentElement.clientHeight) - visual.height > 80;
    button.hidden = !tools.minimized || Boolean(keyboard);
    const launcher = [...doc.querySelectorAll(".crv-launcher")].find(node => {
      const bounds = node.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && view.getComputedStyle(node).position === "fixed";
    });
    if (launcher) {
      const bounds = launcher.getBoundingClientRect();
      button.style.setProperty("--write-beside-resume-right", Math.max(8, view.innerWidth - bounds.right) + "px");
      button.style.setProperty("--write-beside-resume-bottom", Math.max(8, view.innerHeight - bounds.top + 8) + "px");
    }
  };
  tools.set = minimized => {
    if (!panel.isConnected || runtime.controller.signal.aborted) return;
    if (minimized && !tools.minimized) saved = {
      document:runtime.docId, range:typeof writingSelectionRange === "function" ? writingSelectionRange(runtime.paper)?.cloneRange() : null,
      top:runtime.a4?.well.scrollTop, left:runtime.a4?.well.scrollLeft,
    };
    tools.minimized = minimized;
    panel.toggleAttribute("data-care-write-beside-minimized", minimized);
    panel.inert = minimized;
    runtime.writeBesidePlacement?.sync();
    button.hidden = !minimized;
    button.setAttribute("aria-expanded", String(!minimized));
    if (minimized) button.focus({preventScroll:true});
    else view.requestAnimationFrame(() => {
      if (!panel.isConnected || tools.minimized || controller.signal.aborted || runtime.controller.signal.aborted) return;
      if (typeof refreshWritingA4 === "function") refreshWritingA4(runtime, true);
      if (saved?.document === runtime.docId && saved.range && typeof restoreSelection === "function") restoreSelection(runtime, saved.range);
      if (runtime.a4?.well && saved?.document === runtime.docId) {
        runtime.a4.well.scrollTop = saved.top; runtime.a4.well.scrollLeft = saved.left;
      }
    });
    fit();
  };
  panel.careWriteBesideRestore = () => setWriteBesideMinimized(runtime, false);
  button.addEventListener("click", () => tools.set(false), {signal});
  view.addEventListener("resize", fit, {signal});
  view.visualViewport?.addEventListener("resize", fit, {signal});
  view.visualViewport?.addEventListener("scroll", fit, {signal});
  const Observer = view.MutationObserver;
  const observer = Observer ? new Observer(fit) : null;
  observer?.observe(doc.body, {childList:true, subtree:true});
  tools.close = () => {
    controller.abort(); observer?.disconnect(); button.remove(); style.remove();
    panel.removeAttribute("data-care-write-beside-minimized"); panel.inert = false;
    delete panel.careWriteBesideRestore;
    if (runtime.writeBesideMinimize === tools) runtime.writeBesideMinimize = null;
  };
  runtime.controller.signal.addEventListener("abort", tools.close, {once:true, signal});
  fit();
}

function onWriteBesideEscape(runtime) {
  runtime.root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
        !runtime.writeBesidePanel?.hasAttribute("data-care-write-beside-source") ||
        event.target.closest('[role="dialog"], select') || runtime.clipboardDialog?.open) return;
    if (setWriteBesideMinimized(runtime, true)) event.preventDefault();
  }, {signal:runtime.controller.signal});
}

function resumeCompareAxiom(runtime) {
  const doc = runtime.root.ownerDocument, view = doc.defaultView;
  if (!runtime.revealedWriteBeside || !doc.querySelector("[data-care-compare]")) return false;
  const event = new view.CustomEvent("care:write-beside-return-to-axiom", {
    cancelable:true, detail:{nonce:runtime.revealedWriteBeside},
  });
  const accepted = !view.dispatchEvent(event);
  if (accepted && !runtime.writeBesidePanel?.hasAttribute("data-care-write-beside-source"))
    setWriteBesideMinimized(runtime, true);
  return accepted;
}

function installWriteBesidePlacement(runtime, panel) {
  if (runtime.writeBesidePlacement?.panel === panel ||
      (runtime.writeBesideHost !== panel && !panel.closest?.(".st-key-care_study_write_beside_mount"))) return;
  runtime.writeBesidePlacement?.close();
  const doc = runtime.root.ownerDocument, view = doc.defaultView;
  const button = runtime.root.querySelector('[data-action="place-writing"]');
  if (!button) return;
  const minimize = runtime.root.querySelector('[data-action="minimize-writing"]');
  const closeButton = runtime.root.querySelector('[data-action="close"]');
  const controller = new view.AbortController(), {signal} = controller;
  const preference = "care-write-beside-placement";
  let wantsSource = false;
  try { wantsSource = view.sessionStorage.getItem(preference) === "source"; } catch {}
  let source, anchor, strip, hiddenChildren = [], frame = null;
  const release = () => {
    for (const child of hiddenChildren) child.inert = false;
    hiddenChildren = [];
    source = null;
  };
  const queue = () => {
    if (frame !== null) return;
    frame = view.requestAnimationFrame(() => { frame = null; sync(); });
  };
  const resize = view.ResizeObserver ? new view.ResizeObserver(queue) : null;
  const label = (control, text) => {
    control.title = text;
    control.setAttribute("aria-label", text);
  };
  function sync() {
    if (!panel.isConnected || signal.aborted) return;
    const slot = {};
    doc.dispatchEvent(new view.CustomEvent("care:write-beside-source-slot", {detail:slot}));
    const compare = Boolean(doc.querySelector("[data-care-compare]"));
    button.hidden = !slot.pane && !compare;
    if (slot.strip !== strip) {
      strip?.removeEventListener("scroll", queue);
      resize?.disconnect();
      strip = slot.strip;
      strip?.addEventListener("scroll", queue, {passive:true});
      if (strip) resize?.observe(strip);
    }
    const wanted = wantsSource && !runtime.writeBesideMinimize?.minimized ? slot.pane : null;
    if (wanted !== anchor) {
      anchor?.removeAttribute("data-care-write-beside-anchor");
      anchor = wanted;
      anchor?.setAttribute("data-care-write-beside-anchor", "");
    }
    const bounds = slot.pane?.getBoundingClientRect(), track = slot.strip?.getBoundingClientRect();
    const left = bounds && Math.max(bounds.left, track.left, 0);
    const right = bounds && Math.min(bounds.right, track.right, view.innerWidth);
    const top = bounds && Math.max(bounds.top, track.top, 0);
    const bottom = bounds && Math.min(bounds.bottom, track.bottom, view.innerHeight);
    const docked = Boolean(wanted && bounds &&
      right - left >= Math.min(220, bounds.width * .8) && bottom - top >= 160);
    if (source !== (docked ? slot.pane : null)) {
      if (source) resize?.unobserve(source);
      release();
      if (docked) {
        source = slot.pane;
        resize?.observe(source);
        hiddenChildren = [...source.children].filter(child => !child.inert);
        hiddenChildren.forEach(child => { child.inert = true; });
      }
    }
    panel.toggleAttribute("data-care-write-beside-source", docked);
    if (docked) {
      panel.style.setProperty("--write-source-left", left + "px");
      panel.style.setProperty("--write-source-top", top + "px");
      panel.style.setProperty("--write-source-width", right - left + "px");
      panel.style.setProperty("--write-source-height", bottom - top + "px");
    } else panel.style.removeProperty("--write-source-height");
    label(button, wantsSource ? "Move Write beside to the right" : "Move Write beside to the source pane");
    button.setAttribute("aria-pressed", String(wantsSource));
    label(minimize, docked ? "Show source text and minimize Write beside" : "Minimize Write beside");
    label(closeButton, docked ? "Close Write beside and show source text" : "Close Write beside");
    return {docked, compare, pane:slot.pane};
  }
  const tools = runtime.writeBesidePlacement = {panel, sync, toggle() {
    const state = sync();
    if (!state) return;
    wantsSource = !wantsSource;
    try { view.sessionStorage.setItem(preference, wantsSource ? "source" : "right"); } catch {}
    if (wantsSource && !state.docked) {
      if (state.pane) state.pane.scrollIntoView({block:"nearest", inline:"nearest"});
      else if (state.compare) doc.dispatchEvent(new view.CustomEvent("care-compare-control", {
        detail:{control:"source", value:"show-for-writing"},
      }));
    }
    sync();
    queue();
  }, close() {
    controller.abort();
    if (frame !== null) view.cancelAnimationFrame(frame);
    strip?.removeEventListener("scroll", queue);
    resize?.disconnect();
    release();
    anchor?.removeAttribute("data-care-write-beside-anchor");
    panel.removeAttribute("data-care-write-beside-source");
    if (runtime.writeBesidePlacement === tools) runtime.writeBesidePlacement = null;
  }};
  doc.addEventListener("care:write-beside-source-changed", queue, {signal});
  doc.addEventListener("scroll", queue, {capture:true, passive:true, signal});
  view.addEventListener("resize", queue, {signal});
  view.visualViewport?.addEventListener("resize", queue, {signal});
  runtime.controller.signal.addEventListener("abort", tools.close, {once:true,signal});
  sync();
}

function installWriteBesideResize(runtime) {
  const root = runtime.root;
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  const host = root.getRootNode().host || root;
  const surface = host.closest(".st-key-care_writing_drawer_surface");
  const panel = runtime.writeBesideHost || surface?.parentElement;
  if (!panel?.isConnected || !view) return;
  if (runtime.writeBesidePanel === panel) return panel;
  runtime.writeBesideResize?.abort();
  const resize = new AbortController();
  const {signal} = resize;
  runtime.controller.signal.addEventListener("abort", () => resize.abort(), {once: true, signal});
  runtime.writeBesideResize = resize;
  runtime.writeBesidePanel = panel;
  writeBesidePanelOwners.set(panel, runtime);

  const grip = doc.createElement("div");
  grip.dataset.careWriteBesideResize = "";
  grip.tabIndex = 0;
  grip.title = "Drag to resize · arrow keys adjust · double-click resets";
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "vertical");
  grip.setAttribute("aria-label", "Resize Write beside");
  panel.append(grip);

  const preference = "care-write-beside-width";
  let drag = null;
  const limits = () => {
    const viewport = view.innerWidth;
    const margin = Math.max(0, viewport - panel.getBoundingClientRect().right);
    const available = Math.max(0, viewport - 2 * margin);
    const rem = parseFloat(view.getComputedStyle(doc.documentElement).fontSize) || 16;
    return {
      min: Math.min(21 * rem, available),
      max: view.matchMedia("(max-width: 42rem), (max-height: 36rem)").matches
        ? available : Math.min(56 * rem, .76 * viewport, available),
    };
  };
  const sync = () => {
    const {min, max} = limits();
    const width = Math.round(panel.getBoundingClientRect().width);
    grip.setAttribute("aria-valuemin", String(Math.round(min)));
    grip.setAttribute("aria-valuemax", String(Math.round(max)));
    grip.setAttribute("aria-valuenow", String(width));
    grip.setAttribute("aria-valuetext", `${width} pixels wide`);
  };
  const apply = width => {
    const {min, max} = limits();
    panel.style.setProperty("--write-beside-width", Math.round(Math.max(min, Math.min(max, width))) + "px");
    sync();
  };
  const remember = () => {
    try {
      view.sessionStorage.setItem(preference, panel.style.getPropertyValue("--write-beside-width"));
    } catch {}
  };
  try {
    const saved = parseFloat(view.sessionStorage.getItem(preference));
    if (Number.isFinite(saved) && saved > 0) panel.style.setProperty("--write-beside-width", saved + "px");
  } catch {}
  sync();

  grip.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag) return;
    drag = {id: event.pointerId, x: event.clientX, width: panel.getBoundingClientRect().width};
    grip.setPointerCapture(event.pointerId);
    grip.setAttribute("data-dragging", "");
    event.preventDefault();
  }, {signal});
  grip.addEventListener("pointermove", event => {
    if (event.pointerId === drag?.id) apply(drag.width + drag.x - event.clientX);
  }, {signal});
  const endDrag = event => {
    if (event.pointerId !== drag?.id) return;
    drag = null;
    grip.removeAttribute("data-dragging");
    remember();
  };
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
    grip.addEventListener(event, endDrag, {signal});
  }
  grip.addEventListener("keydown", event => {
    const current = panel.getBoundingClientRect().width;
    const {min, max} = limits();
    const delta = event.shiftKey ? 80 : 24;
    const widths = {ArrowLeft: current + delta, ArrowRight: current - delta, Home: min, End: max};
    if (!Object.hasOwn(widths, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    apply(widths[event.key]);
    remember();
  }, {signal});
  grip.addEventListener("dblclick", () => {
    panel.style.removeProperty("--write-beside-width");
    remember();
    sync();
  }, {signal});
  view.addEventListener("resize", sync, {signal});
  signal.addEventListener("abort", () => {
    grip.remove();
    if (writeBesidePanelOwners.get(panel) !== runtime) return;
    writeBesidePanelOwners.delete(panel);
    delete panel.dataset.careWriteBesideRequest;
    panel.removeAttribute("data-care-write-beside-ready");
    panel.removeAttribute("data-care-write-beside-closing");
  }, {once: true});
  return panel;
}

function revealWriteBeside(runtime, nonce) {
  if (runtime.controller.signal.aborted || !runtime.root.isConnected) return false;
  const panel = installWriteBesideResize(runtime);
  if (!panel) return false;
  installWriteBesideMinimize(runtime, panel);
  if (runtime.writeBesideMinimize && runtime.writeBesideMinimize.request !== runtime.writingClipboardRequest) {
    runtime.writeBesideMinimize.request = runtime.writingClipboardRequest;
    setWriteBesideMinimized(runtime, false);
  }
  const closing = runtime.pending?.type === "close" || runtime.queued?.type === "close";
  if (closing) panel.setAttribute("data-care-write-beside-closing", "");
  else panel.removeAttribute("data-care-write-beside-closing");
  if (runtime.writingClipboardRequest) panel.dataset.careWriteBesideRequest = runtime.writingClipboardRequest;
  else delete panel.dataset.careWriteBesideRequest;
  panel.setAttribute("data-care-write-beside-ready", nonce || "");
  installWriteBesidePlacement(runtime, panel);
  if (nonce && nonce !== runtime.revealedWriteBeside) {
    setWriteBesideMinimized(runtime, false);
    runtime.revealedWriteBeside = nonce;
    const view = runtime.root.ownerDocument.defaultView;
    view.dispatchEvent(new view.CustomEvent("care-write-beside-ready", {detail: {nonce}}));
  }
  return true;
}

const writingZoomPreference = "care-writing-zoom";
const writingZoomMin = 70;
const writingZoomMax = 160;
const writingZoomStep = 10;

function writingZoomReading(runtime) {
  const reading = runtime.binder?.reading;
  return reading && reading.hidden === false ? reading : null;
}

function writingZoomPercent(value) {
  const percent = Number(value || 100);
  return Number.isFinite(percent)
    ? Math.max(writingZoomMin, Math.min(writingZoomMax, Math.round(percent / writingZoomStep) * writingZoomStep))
    : 100;
}

function writingFitPercent(runtime) {
  const {well, pages, scale = 1} = runtime.a4;
  const reading = writingZoomReading(runtime);
  const sheet = reading ? reading.querySelector?.(".binder-book-sheet") || reading :
    runtime.continuous ? runtime.paper.closest(".page") : pages;
  const sheetWidth = sheet.getBoundingClientRect().width / scale;
  const padding = getComputedStyle(well);
  const width = well.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
  const height = well.clientHeight - parseFloat(padding.paddingTop) - parseFloat(padding.paddingBottom) - 8;
  if (!sheetWidth || width <= 0 || height <= 0) return 100;
  const fit = runtime.continuous ? width / sheetWidth : Math.min(width / sheetWidth, height / (sheetWidth * 297 / 210));
  return Math.max(1, Math.min(100, Math.floor(fit * 100)));
}

function writingZoomFocusRect(runtime) {
  const {paper, a4} = runtime;
  const reading = writingZoomReading(runtime);
  if (reading) {
    const active = reading.getRootNode().activeElement;
    if (!active || !reading.contains(active)) return null;
    const range = writingSelectionRange(active)?.cloneRange();
    if (!range) return null;
    range.collapse(false);
    return range.getClientRects()[0] || active.getBoundingClientRect();
  }
  const active = paper.getRootNode().activeElement;
  if (active?.dataset?.footnoteNote && a4.stage.contains(active)) return active.getBoundingClientRect();
  const range = writingSelectionRange(paper)?.cloneRange();
  if (!range) return null;
  range.collapse(false);
  return range.getClientRects()[0] || topBlock(paper, range.startContainer)?.getBoundingClientRect();
}

function applyWritingZoom(runtime, percent, preserveScroll) {
  const {paper, a4} = runtime;
  const {well, stage} = a4;
  const reading = writingZoomReading(runtime);
  const source = reading || paper.closest(".page");
  const scale = percent / 100;
  const previousScale = a4.scale || 1;
  // The assembled Book and read-together preview are siblings of the native
  // draft stage. Keep the same zoom ready on them even while they are hidden.
  if (runtime.binder?.reading?.style) runtime.binder.reading.style.zoom = String(scale);
  if (scale === previousScale) return;

  const viewport = preserveScroll && well.getBoundingClientRect();
  const focus = preserveScroll && writingZoomFocusRect(runtime);
  const visibleFocus = focus && focus.bottom > viewport.top && focus.top < viewport.bottom;
  const scrollTop = preserveScroll ? well.scrollTop : 0;
  const relativeTop = scrollTop && (viewport.top - source.getBoundingClientRect().top) / previousScale;

  a4.scale = scale;
  well.style.setProperty("--writing-page-zoom", String(scale));
  stage.classList.toggle("writing-zoomed", scale !== 1);
  if (!preserveScroll) return;

  if (!reading) refreshWritingA4(runtime, true);
  const updatedFocus = visibleFocus && writingZoomFocusRect(runtime);
  if (updatedFocus) {
    well.scrollTop += updatedFocus.top - focus.top;
    if (focus.right > viewport.left && focus.left < viewport.right) {
      well.scrollLeft += updatedFocus.left - focus.left;
    }
  } else {
    well.scrollTop = scrollTop ? well.scrollTop + source.getBoundingClientRect().top - viewport.top + relativeTop * scale : 0;
  }
  if (runtime.find?.mode && (!reading || runtime.find.source?.book)) paintWritingFindMatch(runtime);
  runtime.peerReview?.refresh();
}

function installWritingZoom(runtime) {
  const control = runtime.root.querySelector("[data-writing-zoom]");
  if (!control || !CSS.supports("zoom", "1.1")) return;
  const decrease = control.querySelector("[data-zoom-out]");
  const choices = control.querySelector("[data-zoom-choices]");
  const summary = choices.querySelector("summary");
  const readout = summary.querySelector("[data-zoom-percent]");
  const levels = choices.querySelectorAll("[data-zoom-level]");
  const increase = control.querySelector("[data-zoom-in]");
  const {signal} = runtime.controller;
  const {well} = runtime.a4;
  let preference = "100";
  let transferredFit;
  try {
    const saved = localStorage.getItem(writingZoomPreference);
    preference = saved === "fit" ? saved : String(writingZoomPercent(saved));
  } catch {
    // Zoom can still change when browser storage is unavailable.
  }
  let percent = preference === "fit" ? 100 : Number(preference);
  const fitGeometry = () => `${well.clientWidth}:${well.clientHeight}:${Boolean(runtime.continuous)}:${writingZoomReading(runtime) ? runtime.binder.bookOverviewId || "preview" : "draft"}`;

  function paintControls() {
    readout.textContent = `${percent}%`;
    const mode = preference === "fit" ? "Fit size. " : "";
    summary.setAttribute("aria-label", `Document zoom ${percent}%. ${mode}Choose a zoom level`);
    decrease.disabled = percent <= writingZoomMin;
    increase.disabled = percent >= writingZoomMax;
    for (const level of levels) level.setAttribute("aria-pressed", String(level.dataset.zoomLevel === preference));
  }

  function change(value) {
    if (runtime.composing || runtime.composingFootnote) return;
    transferredFit = undefined;
    preference = value === "fit" ? value : String(writingZoomPercent(value));
    percent = preference === "fit" ? writingFitPercent(runtime) : Number(preference);
    applyWritingZoom(runtime, percent, true);
    paintControls();
    try {
      localStorage.setItem(writingZoomPreference, preference);
    } catch {
      // Keep the chosen zoom for this Studio session.
    }
  }

  function closeChoices() {
    if (!choices.open) return;
    const returnFocus = choices.contains(choices.getRootNode().activeElement);
    choices.open = false;
    if (returnFocus) summary.focus({preventScroll: true});
  }

  runtime.documentZoom = {
    snapshot: () => ({preference, percent}),
    restore(zoom) {
      if (!zoom) return;
      preference = zoom.preference === "fit" ? "fit" : String(writingZoomPercent(zoom.preference));
      if (preference === "fit") {
        percent = zoom.percent >= 1 && zoom.percent <= 100 ? zoom.percent : writingFitPercent(runtime);
      } else {
        percent = Number(preference);
      }
      applyWritingZoom(runtime, percent, false);
      // Keep the incoming visual scale until the viewport or page layout changes.
      transferredFit = preference === "fit" ? fitGeometry() : undefined;
      paintControls();
    },
    refreshSurface() {
      if (preference === "fit" && transferredFit !== fitGeometry()) percent = writingFitPercent(runtime);
      applyWritingZoom(runtime, percent, false);
      paintControls();
    },
  };
  runtime.refreshWritingFit = () => {
    if (preference !== "fit" || runtime.composing || runtime.composingFootnote || transferredFit === fitGeometry()) return;
    transferredFit = undefined;
    const next = writingFitPercent(runtime);
    if (next === percent) return;
    percent = next;
    applyWritingZoom(runtime, percent, true);
    paintControls();
  };
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(runtime.refreshWritingFit);
    observer.observe(runtime.a4.well);
    signal.addEventListener("abort", () => observer.disconnect(), {once: true});
  }
  if (typeof MutationObserver === "function" && runtime.binder?.reading) {
    let surface = fitGeometry();
    const observer = new MutationObserver(() => {
      const next = fitGeometry();
      if (next === surface) return;
      surface = next;
      runtime.documentZoom.refreshSurface();
    });
    observer.observe(runtime.root, {attributes: true, attributeFilter: ["class"]});
    observer.observe(runtime.binder.reading, {attributes: true, attributeFilter: ["class", "hidden"]});
    signal.addEventListener("abort", () => observer.disconnect(), {once: true});
  }

  // Clicking the view controls keeps the editor's native selection and focus.
  control.addEventListener("mousedown", event => {
    if (event.button === 0) event.preventDefault();
  }, {signal});
  decrease.addEventListener("click", () => change((Math.ceil(percent / writingZoomStep) - 1) * writingZoomStep), {signal});
  increase.addEventListener("click", () => change((Math.floor(percent / writingZoomStep) + 1) * writingZoomStep), {signal});
  for (const level of levels) level.addEventListener("click", () => {
    change(level.dataset.zoomLevel);
    closeChoices();
  }, {signal});
  control.ownerDocument.addEventListener("pointerdown", event => {
    if (!event.composedPath().includes(choices)) closeChoices();
  }, {signal});
  runtime.root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !choices.open) return;
    event.preventDefault();
    closeChoices();
  }, {signal, capture: true});
  applyWritingZoom(runtime, percent, false);
  paintControls();
  control.hidden = false;
}

const writingPeerLabels = {
  comment: "Comment",
  highlight: "Highlight",
  agree_use: "Agree with this use",
  contest_use: "Contest this use",
  contest_axiom: "Contest the axiom",
};
const writingPeerSeenPrefix = "care-writing-peer-seen-v1:";
const writingPeerShortcutLifetime = 48 * 60 * 60 * 1000;

function writingPeerReviewVersions(reviews) {
  const versions = new Map();
  for (const review of reviews || []) {
    if (!review.own_review && review.review_id && review.review_version) versions.set(review.review_id, review.review_version);
  }
  return versions;
}

function writingPeerHasUnread(versions, seen) {
  for (const [identity, version] of versions) {
    if (seen.get(identity) !== version) return true;
  }
  return false;
}

function writingPeerUnreadNotice(reviews, seen) {
  const unread = (reviews || []).filter(review => !review.own_review && review.review_id &&
    review.review_version && seen.get(review.review_id) !== review.review_version);
  const names = [...new Set(unread.map(review => review.reviewer).filter(Boolean))];
  if (!unread.length) return "";
  const actor = names.length > 2 ? names.slice(0, 2).join(", ") + " and others" : names.join(" and ") || "A reader";
  const axioms = unread.some(review => ["agree_use", "contest_use", "contest_axiom"].includes(review.kind));
  return actor + (axioms ? " marked axioms in this text" : " added Reader marks to this text");
}

// Reader anchors use Unicode code points, include explicit line breaks and
// omit editor furniture. DOM Ranges instead address UTF-16 text nodes.
function writingPeerBlockText(block) {
  const chunks = [];
  const runs = [];
  let length = 0;
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE && node.length) {
      const characters = [...node.data];
      chunks.push(node.data);
      runs.push({node, characters, offset: length});
      length += characters.length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches("[data-a4-break],[data-writing-footnote]")) return;
    if (node.localName === "br") {
      chunks.push("\n");
      length += 1;
      return;
    }
    for (const child of node.childNodes) visit(child);
  }
  visit(block);
  return {characters: [...chunks.join("")], runs};
}

function writingPeerSpans(anchor, blocks, blockIndices, blockText) {
  if (!anchor?.quote || !Number.isInteger(anchor.start) || !Number.isInteger(anchor.end)) return [];
  const first = blockIndices.get(anchor.block_id);
  const last = blockIndices.get(anchor.end_block_id);
  if (first == null || last == null || last < first || anchor.start < 0 || anchor.end < 0) return [];
  const spans = [];
  const text = [];
  for (let index = first; index <= last; index++) {
    const block = blocks[index];
    const {characters, runs} = blockText(block);
    const start = index === first ? anchor.start : 0;
    const end = index === last ? anchor.end : characters.length;
    if (end > characters.length || start > end) return [];
    text.push(characters.slice(start, end).join(""));
    for (const run of runs) {
      const localStart = Math.max(start - run.offset, 0);
      const localEnd = Math.min(end - run.offset, run.characters.length);
      if (localStart >= localEnd) continue;
      spans.push({
        block, node: run.node, start: run.characters.slice(0, localStart).join("").length,
        end: run.characters.slice(0, localEnd).join("").length,
      });
    }
  }
  return text.join("\n") === anchor.quote ? spans : [];
}

function writingPeerMarginSlots(items, top, bottom, gap) {
  const ordered = [...items].sort((a, b) => a.y - b.y);
  const chosen = new Set();
  let room = bottom - top + gap;
  for (const item of [...ordered].sort((a, b) => Number(b.active) - Number(a.active))) {
    const needed = item.height + gap;
    if (needed > room) continue;
    chosen.add(item);
    room -= needed;
  }
  let nextTop = top;
  const slots = ordered.filter(item => chosen.has(item)).map(item => {
    const y = Math.max(nextTop, Math.min(item.y - 20, bottom - item.height));
    nextTop = y + item.height + gap;
    return {item, top: y};
  });
  let nextBottom = bottom;
  for (const slot of [...slots].reverse()) {
    slot.top = Math.min(slot.top, nextBottom - slot.item.height);
    nextBottom = slot.top - gap;
  }
  return slots;
}

function writingPeerThread(source, port, margin) {
  // Take a fine leader below the selected line, then bend across the gutter.
  // The long portion stays below the letters when the mark is mid-sentence.
  const turn = Math.min(port.x - 8, Math.max(source.x, margin));
  const shoulder = Math.min(turn, source.x + 10);
  const bend = Math.max(4, (port.x - turn) * .5);
  return `M ${source.x} ${source.y} C ${shoulder} ${source.y}, ${shoulder} ${source.floor}, ${Math.min(turn, shoulder + 4)} ${source.floor} L ${turn} ${source.floor} C ${turn + bend} ${source.floor}, ${port.x - bend} ${port.y}, ${port.x} ${port.y}`;
}

function installWritingPeerReview(runtime) {
  const {root, paper, a4: {well}, controller: {signal}} = runtime;
  const toggle = root.querySelector("[data-peer-review-toggle]");
  const menu = root.querySelector("[data-peer-review-menu]");
  const notice = root.querySelector("[data-peer-review-notice]");
  const librarian = root.querySelector('[data-action="peek-research"]');
  const unread = root.querySelector("[data-peer-review-unread]");
  const menuUnread = root.querySelector("[data-peer-review-menu-unread]");
  const count = root.querySelector("[data-peer-review-count]");
  const panel = root.querySelector("[data-peer-review-pane]");
  const overlay = root.querySelector("[data-peer-review-overlay]");
  const list = root.querySelector("[data-peer-review-list]");
  const margin = root.querySelector("[data-peer-review-margin]");
  const index = root.querySelector("[data-peer-review-index]");
  const indexToggle = root.querySelector("[data-peer-review-index-toggle]");
  const indexClose = root.querySelector("[data-peer-review-index-close]");
  const indexCount = root.querySelector("[data-peer-review-index-count]");
  const located = root.querySelector("[data-peer-review-located]");
  const unplaced = root.querySelector("[data-peer-review-unplaced]");
  const unplacedList = root.querySelector("[data-peer-review-unplaced-list]");
  const empty = root.querySelector("[data-peer-review-empty]");
  const importButton = root.querySelector("[data-peer-review-import]");
  const marks = root.querySelector("[data-peer-review-marks]");
  const threads = root.querySelector("[data-peer-review-threads]");
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  const range = doc.createRange();
  let entries = [];
  let frame = 0;
  let signature = "";
  let currentDocument = "";
  let currentAccount = "";
  let versions = new Map();
  let seen = new Map();
  let shortcutTimer = 0;
  let shortcutActivity = null;
  let active = null;
  let hovered = null;
  let listSignature = "";
  let opening = false;
  let indexRequested = false;
  let rebuild = false;
  let reviews = [];

  function paintUnread() {
    const pending = writingPeerHasUnread(versions, seen);
    unread.hidden = !pending;
    menuUnread.hidden = !pending;
    librarian.setAttribute("aria-label", pending ? "CARE the Librarian, unread Reader review" : "CARE the Librarian");
    menu.setAttribute("aria-label", pending ? "Reader review, unread" : "Reader review");
    if (notice) {
      const message = writingPeerUnreadNotice(reviews, seen);
      notice.hidden = !message;
      notice.textContent = message ? message + " · Open marks" : "";
    }
  }

  function loadSeen() {
    try {
      seen = new Map(JSON.parse(view.localStorage.getItem(seenKey()) || "[]"));
    } catch {
      seen = new Map();
    }
  }

  function seenKey() {
    return writingPeerSeenPrefix + (currentAccount ? currentAccount + ":" : "") + currentDocument;
  }

  function markSeen() {
    if (!writingPeerHasUnread(versions, seen)) return;
    for (const [identity, version] of versions) seen.set(identity, version);
    try {
      view.localStorage.setItem(seenKey(), JSON.stringify([...seen]));
    } catch {
      // Keep seen state for the open draft when browser storage is blocked.
    }
    paintUnread();
    if (typeof writingSharedDocument === "function" && writingSharedDocument(currentDocument) && typeof send === "function") {
      send(runtime, "peer-review-seen", {review_ids: [...versions.keys()]});
    }
  }

  function hideShortcut() {
    view.clearTimeout(shortcutTimer);
    shortcutTimer = 0;
    shortcutActivity = null;
    toggle.hidden = true;
    setVisible(false);
  }

  function expireShortcut() {
    const remaining = writingPeerShortcutLifetime - (Date.now() - shortcutActivity);
    if (remaining > 0) shortcutTimer = view.setTimeout(expireShortcut, remaining);
    else hideShortcut();
  }

  function openReview() {
    if (!currentDocument) return;
    markSeen();
    shortcutActivity = Date.now();
    if (!shortcutTimer) shortcutTimer = view.setTimeout(expireShortcut, writingPeerShortcutLifetime);
    toggle.hidden = false;
    setVisible(true, true);
  }

  function setVisible(visible, focus = false) {
    if (visible === !panel.hidden) return;
    if (visible && runtime.activePane === "research") {
      runtime.activePane = "";
      clearTimeout(runtime.scanTimer);
      renderPanel(runtime);
    }
    panel.hidden = !visible;
    overlay.hidden = !visible;
    toggle.setAttribute("aria-expanded", String(visible));
    toggle.title = visible ? "Close Reader review" : "Show Reader review";
    if (visible) {
      opening = true;
      schedule(true);
      if (focus) toggle.focus({preventScroll: true});
    } else {
      view.cancelAnimationFrame(frame);
      frame = 0;
      indexRequested = false;
      hovered = null;
      marks.replaceChildren();
      threads.replaceChildren();
      if (focus) (toggle.hidden ? librarian : toggle).focus({preventScroll: true});
    }
  }

  function resolveEntries() {
    const blocks = [...paper.children].filter(block => block.dataset.blockId);
    const indices = new Map(blocks.map((block, index) => [block.dataset.blockId, index]));
    const cache = new Map();
    const blockText = block => {
      if (!cache.has(block)) cache.set(block, writingPeerBlockText(block));
      return cache.get(block);
    };
    const markerMap = new Map([...paper.querySelectorAll("[data-writing-footnote]")]
      .map(marker => [marker.dataset.writingFootnote, marker]));
    for (const entry of entries) {
      const {review} = entry;
      const prose = review.kind === "comment" || review.kind === "highlight";
      entry.spans = prose ? writingPeerSpans(review.current_anchor, blocks, indices, blockText) : [];
      entry.marker = !prose && review.reference_id ? markerMap.get(review.reference_id) : null;
      entry.located = Boolean(entry.marker || entry.spans.length);
      for (const {button, placement} of [entry.margin, entry.index]) {
        button.hidden = !entry.located;
        placement.textContent = entry.located
          ? review.revision !== runtime.revision ? "From an earlier draft" : ""
          : review.status === "unplaced" ? "From the reviewed draft · no matching location"
          : "Location unavailable in the current text";
      }
    }
    const next = JSON.stringify(entries.map(entry => [entry.review.id, entry.located]));
    if (next === listSignature) return;
    listSignature = next;
    const matching = entries.filter(entry => entry.located);
    const missing = entries.filter(entry => !entry.located);
    located.replaceChildren(...matching.map(entry => entry.index.card));
    unplacedList.replaceChildren(...missing.map(entry => entry.index.card));
    unplaced.hidden = !missing.length;
    empty.hidden = Boolean(entries.length);
    indexCount.textContent = String(entries.length);
    indexToggle.setAttribute("aria-label", missing.length
      ? `All ${entries.length} marks, ${missing.length} without a location` : `All ${entries.length} marks`);
  }

  function rectsFor({node, start, end}) {
    if (!node || !paper.contains(node) || node.length < end) return [];
    range.setStart(node, start);
    range.setEnd(node, end);
    return range.getClientRects();
  }

  function svgElement(tag, attributes) {
    const node = doc.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  }

  function paintMargin(candidates, origin, viewport) {
    const page = paper.parentElement.getBoundingClientRect();
    const left = page.right + 18;
    const width = Math.min(336, viewport.right - left - 23);
    const top = viewport.top + 10;
    const indexRequired = width < 220 || viewport.bottom - top < 250 || !entries.some(entry => entry.located);
    // If the author opens a review elsewhere in the draft, let them see its marks right away.
    if (opening) indexRequested = !indexRequired && !candidates.length;
    opening = false;
    indexToggle.hidden = indexRequired;
    indexClose.hidden = indexRequired;
    index.hidden = !(indexRequired || indexRequested);
    indexToggle.setAttribute("aria-expanded", String(!index.hidden));
    margin.hidden = !index.hidden;
    if (margin.hidden) {
      threads.replaceChildren();
      return;
    }
    const laneBottom = Math.min(viewport.bottom, indexToggle.getBoundingClientRect().top) - 10;
    const geometry = [];
    const candidatesByEntry = new Map(candidates.map(source => [source.entry, source]));
    for (const entry of entries) {
      const source = candidatesByEntry.get(entry);
      const {card} = entry.margin;
      card.hidden = !source;
      if (!source) continue;
      card.style.left = `${left - origin.left}px`;
      card.style.width = `${width}px`;
      card.style.maxHeight = `${Math.max(64, Math.min(320, laneBottom - top))}px`;
      geometry.push({entry, source, y: source.y, card, height: card.getBoundingClientRect().height,
        active: entry === active || entry === hovered || card.matches(":focus-within")});
    }
    const slots = writingPeerMarginSlots(geometry, top, laneBottom, 10);
    const shown = new Set(slots.map(slot => slot.item));
    for (const item of geometry) item.card.hidden = !shown.has(item);
    const wires = [];
    for (const {item, top: cardTop} of slots) {
      const {entry, source, card} = item;
      card.style.top = `${cardTop - origin.top}px`;
      const start = {x: source.x - origin.left, y: source.y - origin.top, floor: source.floor - origin.top};
      const port = {x: left - origin.left + 1, y: cardTop - origin.top + Math.min(20, item.height / 2)};
      const wire = svgElement("g", {"data-kind": entry.review.kind});
      if (entry === active || entry === hovered || card.matches(":focus-within")) wire.setAttribute("data-active", "");
      wire.append(svgElement("path", {d: writingPeerThread(start, port, page.right - origin.left - 12)}),
        svgElement("circle", {cx: start.x, cy: start.y, r: 2}),
        svgElement("circle", {cx: port.x, cy: port.y, r: 2.6}));
      wires.push(wire);
    }
    threads.setAttribute("viewBox", `0 0 ${origin.width} ${origin.height}`);
    threads.replaceChildren(...wires);
  }

  function paintMarks() {
    if (panel.hidden || !root.isConnected) return;
    if (rebuild) resolveEntries();
    rebuild = false;
    const origin = overlay.getBoundingClientRect();
    const bounds = well.getBoundingClientRect();
    const viewport = {top: bounds.top + writingViewportInset(well), bottom: bounds.bottom,
      left: bounds.left, right: bounds.right};
    const shown = [];
    const candidates = [];
    const visibility = new Map();
    const inView = block => {
      if (visibility.has(block)) return visibility.get(block);
      const rect = block.getBoundingClientRect();
      const visible = rect.bottom > viewport.top && rect.top < viewport.bottom;
      visibility.set(block, visible);
      return visible;
    };
    for (const entry of entries) {
      let source = null;
      const add = (rect, citation = false) => {
        const left = Math.max(rect.left, viewport.left);
        const top = Math.max(rect.top, viewport.top);
        const width = Math.min(rect.right, viewport.right) - left;
        const height = Math.min(rect.bottom, viewport.bottom) - top;
        if (width <= 0 || height <= 0) return;
        const mark = element("span");
        mark.dataset.kind = entry.review.kind;
        mark.toggleAttribute("data-active", entry === active || entry === hovered);
        mark.toggleAttribute("data-citation", citation);
        Object.assign(mark.style, {
          left: `${left - origin.left}px`, top: `${top - origin.top}px`,
          width: `${width}px`, height: `${height}px`,
        });
        shown.push(mark);
        const x = Math.min(left + width + 4, viewport.right);
        const y = top + height * (citation ? .58 : .86);
        const floor = Math.min(viewport.bottom, top + height + (citation ? 9 : 1));
        if (!source || y < source.y - 4 || (Math.abs(y - source.y) <= 4 && x > source.x)) {
          source = {entry, x, y, floor};
        }
      };
      if (entry.marker) add(entry.marker.getBoundingClientRect(), true);
      for (const span of entry.spans) {
        if (inView(span.block)) for (const rect of rectsFor(span)) add(rect);
      }
      if (source) candidates.push(source);
    }
    marks.replaceChildren(...shown);
    paintMargin(candidates, origin, viewport);
  }

  function schedule(refresh = false) {
    if (panel.hidden) return;
    rebuild ||= refresh;
    if (frame) return;
    frame = view.requestAnimationFrame(() => {
      frame = 0;
      paintMarks();
    });
  }

  function reveal(entry) {
    refreshWritingA4(runtime, true);
    resolveEntries();
    const rect = entry.marker?.getBoundingClientRect() || [...rectsFor(entry.spans[0] || {})]
      .find(candidate => candidate.height > 0);
    if (!rect?.height) return;
    active = entry;
    for (const item of entries) {
      for (const {card, button} of [item.margin, item.index]) {
        card.toggleAttribute("data-active", item === active);
        button.setAttribute("aria-pressed", String(item === active));
      }
    }
    scrollWritingA4Context(well, rect);
    schedule();
  }

  function makeCard(entry) {
    const {review} = entry;
    const card = element("article", undefined, "peer-review-card");
    card.dataset.kind = review.kind;
    card.dataset.peerMarkId = review.id;
    const head = element("header", undefined, "peer-review-byline");
    head.append(element("strong", review.reviewer), element("span", writingPeerLabels[review.kind]));
    card.append(head);
    if (review.reference_label) card.append(element("p", review.reference_label, "peer-review-reference"));
    if (review.reference_text) card.append(element("blockquote", review.reference_text, "peer-review-axiom"));
    if (review.anchor?.quote) card.append(element("blockquote", review.anchor.quote, "peer-review-excerpt"));
    if (review.body) card.append(element("p", review.body, "peer-review-body"));
    const placement = element("p", undefined, "peer-review-placement");
    const button = element("button", review.reference_id ? "Go to citation" : "Go to passage");
    button.type = "button";
    button.hidden = true;
    button.addEventListener("click", () => reveal(entry));
    card.append(placement, button);
    return {card, button, placement};
  }

  function render(incomingReviews) {
    reviews = incomingReviews || [];
    menu.hidden = !runtime.docId;
    const config = runtime.collaboration?.config;
    const account = [config?.storage_scope, config?.account_id].filter(Boolean).join(":");
    if (runtime.docId !== currentDocument || account !== currentAccount) {
      currentDocument = runtime.docId;
      currentAccount = account;
      active = null;
      hideShortcut();
      loadSeen();
      list.scrollTop = 0;
    }
    const next = JSON.stringify([currentAccount, currentDocument, runtime.revision, reviews]);
    if (signature !== next) {
      signature = next;
      versions = writingPeerReviewVersions(reviews);
      paintUnread();
      const previous = active?.review.id;
      const focused = panel.getRootNode().activeElement?.closest("[data-peer-mark-id]");
      const inMargin = focused && margin.contains(focused);
      hovered = null;
      entries = (reviews || []).filter(review => Object.hasOwn(writingPeerLabels, review.kind)).map(review => {
        const entry = {review, spans: [], marker: null, located: false};
        entry.margin = makeCard(entry);
        entry.index = makeCard(entry);
        entry.margin.card.hidden = true;
        entry.margin.card.addEventListener("pointerenter", () => { hovered = entry; schedule(); });
        entry.margin.card.addEventListener("pointerleave", () => { hovered = null; schedule(); });
        entry.margin.card.addEventListener("focusin", () => schedule());
        entry.margin.card.addEventListener("focusout", () => schedule());
        return entry;
      });
      active = entries.find(entry => entry.review.id === previous) || null;
      for (const entry of entries) {
        for (const {card, button} of [entry.margin, entry.index]) {
          card.toggleAttribute("data-active", entry === active);
          button.setAttribute("aria-pressed", String(entry === active));
        }
      }
      count.hidden = !entries.length;
      count.textContent = String(entries.length);
      toggle.setAttribute("aria-label", entries.length
        ? `Reader review, ${entries.length} ${entries.length === 1 ? "mark" : "marks"}` : "Reader review");
      listSignature = "";
      margin.replaceChildren(...entries.map(entry => entry.margin.card));
      schedule(true);
      if (focused && !panel.hidden) {
        resolveEntries();
        const entry = entries.find(entry => entry.review.id === focused.dataset.peerMarkId);
        const replacement = !inMargin && entry?.index.button;
        (replacement && !replacement.hidden ? replacement : toggle).focus({preventScroll: true});
      }
    }
  }

  runtime.peerReview = {
    render,
    open(reviewId) {
      openReview();
      const entry = entries.find(entry => entry.review.review_id === reviewId);
      if (entry) { indexRequested = true; reveal(entry); }
    },
    close() {
      if (panel.hidden) return false;
      setVisible(false);
      return true;
    },
    refresh: () => schedule(),
  };
  menu.addEventListener("click", openReview, {signal});
  notice?.addEventListener("click", openReview, {signal});
  toggle.addEventListener("click", () => {
    if (panel.hidden) openReview();
    else setVisible(false, true);
  }, {signal});
  function keepShortcutActive() {
    if (shortcutActivity === null) return;
    const now = Date.now();
    if (now - shortcutActivity >= writingPeerShortcutLifetime) hideShortcut();
    else shortcutActivity = now;
  }
  root.addEventListener("pointerdown", keepShortcutActive, {passive: true, signal});
  root.addEventListener("keydown", keepShortcutActive, {signal});
  view.addEventListener("storage", event => {
    if (event.key !== seenKey()) return;
    loadSeen();
    paintUnread();
  }, {signal});
  indexToggle.addEventListener("click", () => {
    indexRequested = true;
    paintMarks();
    indexClose.focus({preventScroll: true});
  }, {signal});
  indexClose.addEventListener("click", () => {
    indexRequested = false;
    paintMarks();
    indexToggle.focus({preventScroll: true});
  }, {signal});
  importButton.addEventListener("click", () => send(runtime, "peer-review-import"), {signal});
  panel.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    setVisible(false, true);
  }, {signal});
  well.addEventListener("scroll", () => schedule(), {passive: true, signal});
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => schedule()) : null;
  resize?.observe(well);
  const mutation = new MutationObserver(() => schedule(true));
  mutation.observe(paper, {childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["style", "data-block-id", "data-a4-page-start", "data-writing-footnote"]});
  signal.addEventListener("abort", () => {
    view.cancelAnimationFrame(frame);
    view.clearTimeout(shortcutTimer);
    resize?.disconnect();
    mutation.disconnect();
  }, {once: true});
}

// A cursor is a stable block ID and a UTF-16 offset into authored content,
// using the same line-break and footnote rules as Studio's undo bookmarks.
const writingCollaborationPresenceLifetime = 15000;

function writingCollaborationPoint(paper, node, offset, end) {
  if (node === paper) {
    const children = [...paper.childNodes];
    const before = children.slice(0, offset).reverse().find(child => child.dataset?.blockId);
    const after = children.slice(offset).find(child => child.dataset?.blockId);
    const block = end ? before || after : after || before;
    return block ? {block_id: block.dataset.blockId, offset: block === before ? writingHistoryLength(block) : 0} : null;
  }
  const point = writingHistoryPoint(paper, node, offset);
  return point?.blockId ? {block_id: point.blockId, offset: point.position} : null;
}

function writingCollaborationSelection(paper) {
  const active = paper.getRootNode().activeElement;
  if (active && !paper.contains(active)) return null;
  const range = writingSelectionRange(paper);
  if (!range) return null;
  const start = writingCollaborationPoint(paper, range.startContainer, range.startOffset, false);
  const end = range.collapsed ? start : writingCollaborationPoint(paper, range.endContainer, range.endOffset, true);
  if (!start || !end) return null;
  const selection = selectionFor(paper);
  const backward = !range.collapsed && (selection?.direction === "backward" ||
    (selection?.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset));
  return backward ? {anchor: end, focus: start} : {anchor: start, focus: end};
}

function writingCollaborationColor(identity) {
  let hash = 0;
  for (const char of String(identity)) hash = Math.imul(hash, 31) + char.codePointAt(0) | 0;
  return `hsl(${(hash >>> 0) % 360} 75% 69%)`;
}

function writingCollaborationCaret(doc, point, scale) {
  const probe = doc.createRange();
  probe.setStart(...point);
  probe.collapse(true);
  const caret = probe.getBoundingClientRect();
  if (caret.height) return caret;

  // A collapsed range in an empty line often has no box. Measure its
  // placeholder break or its line container without inserting a marker.
  const [node, offset] = point;
  const line = node.nodeType === 1 ? node : node.parentElement;
  const adjacentBreak = line.childNodes[offset]?.localName === "br" ? line.childNodes[offset] :
    (line.childNodes[offset - 1]?.localName === "br" ? line.childNodes[offset - 1] : null);
  if (adjacentBreak) {
    const box = adjacentBreak.getBoundingClientRect();
    if (box.height) return box;
  }
  const box = line.getBoundingClientRect();
  if (!box.height) return null;
  const font = doc.defaultView.getComputedStyle(line);
  const lineHeight = (parseFloat(font.lineHeight) || parseFloat(font.fontSize) * 1.2) * scale || box.height;
  const left = font.direction === "rtl" ? box.right : box.left;
  const top = box.top;
  const height = Math.min(box.height, lineHeight);
  return {left, top, bottom: top + height, height};
}

function installWritingCollaborationCursors(runtime) {
  const {paper, controller: {signal}} = runtime;
  const doc = paper.ownerDocument;
  const view = doc.defaultView;
  const well = paper.closest(".page-well");
  const surface = paper.closest(".writing-surface");
  const overlay = doc.createElement("div");
  overlay.className = "writing-collaboration-overlay";
  overlay.setAttribute("aria-hidden", "true");
  surface.append(overlay);
  const presence = doc.createElement("div");
  presence.className = "writing-collaboration-presence";
  presence.setAttribute("role", "status");
  presence.hidden = true;
  surface.append(presence);

  let peers = [];
  let frame = 0;
  let expiry = 0;

  function mark(className, color, left, top, width, height) {
    const node = doc.createElement("span");
    node.className = className;
    node.style.setProperty("--writing-peer-color", color);
    Object.assign(node.style, {left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`});
    return node;
  }

  function paint() {
    if (!peers.length || !paper.isConnected) {
      overlay.replaceChildren();
      return;
    }
    const origin = overlay.getBoundingClientRect();
    const wellBounds = well.getBoundingClientRect();
    const viewport = {
      left: Math.max(wellBounds.left, origin.left), top: Math.max(wellBounds.top, origin.top),
      right: Math.min(wellBounds.right, origin.right), bottom: Math.min(wellBounds.bottom, origin.bottom),
    };
    const blocks = new Map([...paper.children].filter(block => block.dataset.blockId)
      .map((block, index) => [block.dataset.blockId, {block, index}]));
    const lengths = new Map();
    function resolve(point) {
      const value = point && blocks.get(point.block_id);
      if (!value || !Number.isSafeInteger(point.offset) || point.offset < 0) return null;
      if (!lengths.has(value.block)) lengths.set(value.block, writingHistoryLength(value.block));
      if (point.offset > lengths.get(value.block)) return null;
      return {...value, offset: point.offset,
        boundary: writingHistoryBoundary(runtime, {blockId: point.block_id, position: point.offset, forward: true})};
    }

    const highlights = [];
    const carets = [];
    for (const peer of peers) {
      const anchor = resolve(peer.selection?.anchor);
      const focus = resolve(peer.selection?.focus);
      if (!anchor?.boundary || !focus?.boundary) continue;
      const color = writingCollaborationColor(peer.session_id);
      if (anchor.index !== focus.index || anchor.offset !== focus.offset) {
        const backward = anchor.index > focus.index || (anchor.index === focus.index && anchor.offset > focus.offset);
        const [start, end] = backward ? [focus, anchor] : [anchor, focus];
        const range = doc.createRange();
        range.setStart(...start.boundary);
        range.setEnd(...end.boundary);
        for (const rect of writingSelectionRects(paper, range, viewport)) {
          highlights.push(mark("writing-collaboration-highlight", color,
            rect.left - origin.left, rect.top - origin.top, rect.width, rect.height));
        }
      }
      const caret = writingCollaborationCaret(doc, focus.boundary, runtime.a4?.scale || 1);
      if (!caret || caret.left < viewport.left || caret.left > viewport.right ||
          caret.bottom <= viewport.top || caret.top >= viewport.bottom) continue;
      const top = Math.max(caret.top, viewport.top) - origin.top;
      const node = mark("writing-collaboration-caret", color, caret.left - origin.left, top, 2,
        Math.min(caret.bottom, viewport.bottom) - origin.top - top);
      const name = doc.createElement("span");
      name.className = "writing-collaboration-name";
      name.textContent = peer.name || "Collaborator";
      node.toggleAttribute("data-label-below", caret.top < viewport.top + 22);
      node.toggleAttribute("data-label-left", caret.left > viewport.right - 145);
      node.append(name);
      carets.push(node);
    }
    overlay.replaceChildren(...highlights, ...carets);
  }

  function schedule() {
    if (!frame && !signal.aborted) frame = view.requestAnimationFrame(() => {
      frame = 0;
      paint();
    });
  }

  function setPeers(next) {
    if (signal.aborted) return;
    const wasActive = peers.length > 0;
    const current = Array.isArray(next) ? next.filter(peer => peer?.session_id) : [];
    peers = current.filter(peer => peer.selection);
    const names = [...new Map(current.map(peer => [
      peer.account_id || peer.session_id, peer.name || "Collaborator",
    ])).values()].sort((a, b) => a.localeCompare(b));
    const online = names.length > 2 ? `${names[0]} and ${names.length - 1} others are here` :
      (names.length === 2 ? `${names.join(" and ")} are here` : (names.length ? `${names[0]} is here` : ""));
    if (presence.textContent !== online) presence.textContent = online;
    if (presence.hidden !== !online) presence.hidden = !online;
    view.clearTimeout(expiry);
    // A failed poll should never leave permanent presence on the page.
    if (current.length) expiry = view.setTimeout(() => setPeers([]), writingCollaborationPresenceLifetime);
    if (peers.length && !wasActive) {
      layout.observe(surface, {childList: true, subtree: true, characterData: true, attributes: true,
        attributeFilter: ["class", "style", "hidden"]});
      resized?.observe(well);
      resized?.observe(paper);
    } else if (wasActive && !peers.length) {
      layout.disconnect();
      resized?.disconnect();
    }
    if (peers.length || wasActive) schedule();
  }

  const layout = new view.MutationObserver(records => {
    if (peers.length && records.some(record => !overlay.contains(record.target) && !presence.contains(record.target))) {
      schedule();
    }
  });
  const resized = typeof view.ResizeObserver === "function" ? new view.ResizeObserver(() => {
    if (peers.length) schedule();
  }) : null;
  well.addEventListener("scroll", () => { if (peers.length) schedule(); }, {passive: true, signal});
  view.addEventListener("resize", () => { if (peers.length) schedule(); }, {passive: true, signal});
  signal.addEventListener("abort", () => {
    view.clearTimeout(expiry);
    view.cancelAnimationFrame(frame);
    layout.disconnect();
    resized?.disconnect();
    overlay.remove();
    presence.remove();
  }, {once: true});

  return {getSelection: () => writingCollaborationSelection(paper), setPeers};
}

// Shared drafts use CARE Remote as their only saved copy. The ordinary editor
// stays mounted and only receives changes to the blocks that actually changed.
const writingSharedAction = new Set(["delete-footnotes", "move-footnote", "history-footnotes", "clipboard-footnotes"]);
const writingSharedLocalOnly = new Set(["paste-cited", "axiom-notes"]);
const writingSharedPoll = 800;
const writingSharedSave = 220;

function writingCollaborationEditable(runtime) {
  if (!writingSharedDocument(runtime.docId)) return true;
  const role = runtime.collaboration?.base?.role || runtime.collaboration?.config?.role;
  return role === "editor" || role === "owner";
}

function writingSharedNotice(runtime, message) {
  status(runtime, message);
}

function writingSharedSnapshot(runtime) {
  const {html, title, footnote_notes} = capture(runtime);
  return {html, title: title.trim() || "Untitled", ...(footnote_notes && {footnote_notes})};
}

function writingSharedBodyEqual(left, right) {
  return left?.html === right?.html && left?.title === right?.title;
}

function writingSharedFragment(document, html) {
  const fragment = safeFragment(html, true);
  const container = document.createElement("div");
  container.append(fragment);
  return container;
}

function writingSharedBlockTexts(document, html, withBreaks = true) {
  const container = writingSharedFragment(document, html);
  return new Map([...container.children].map(block => [block.dataset.blockId, writingSharedBlockText(block, withBreaks)]));
}

function writingSharedBlockText(block, withBreaks) {
  if (!withBreaks && !block.querySelector(inlineFootnote + "," + a4Break)) return block.textContent;
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.data;
    if (writingHistoryDecoration(node)) return "";
    if (node.localName === "br") return withBreaks ? "\n" : "";
    return [...node.childNodes].map(visit).join("");
  }
  return visit(block);
}

function writingSharedPosition(point, before, after) {
  if (!point?.blockId) return point;
  if (!after.has(point.blockId) || !before.has(point.blockId)) return null;
  const original = before.get(point.blockId), latest = after.get(point.blockId);
  if (original === latest) return point;
  return {...point, position: writingMerge.rebaseTextOffset(original, latest, point.position)};
}

function writingSharedBookmark(bookmark, before, after) {
  if (!bookmark) return null;
  const start = writingSharedPosition(bookmark.start, before, after);
  const end = writingSharedPosition(bookmark.end, before, after);
  return start && end ? {...bookmark, start, end} : null;
}

function writingSharedPositions(positions, before, after) {
  const result = {};
  for (const [id, [blockId, position, order]] of Object.entries(positions || {})) {
    const mapped = writingSharedPosition({blockId, position}, before, after);
    if (mapped) result[id] = [blockId, mapped.position, order];
  }
  return result;
}

function rebaseWritingSharedLink(extra, before, after) {
  const selection = extra.selection;
  const first = extra.block_id, last = selection?.end_block_id || first;
  if (!selection || typeof selection.text !== "string" || !selection.text.trim() ||
      !Number.isSafeInteger(selection.start) || !Number.isSafeInteger(selection.end) ||
      selection.start < 0 || selection.end < 0 || !before.has(first) || !before.has(last) ||
      !after.has(first) || !after.has(last)) return null;
  const quote = (texts, start, end) => {
    const keys = [...texts.keys()], from = keys.indexOf(first), to = keys.indexOf(last);
    if (from < 0 || to < from || start > texts.get(first).length || end > texts.get(last).length ||
        first === last && start > end) return null;
    return first === last ? texts.get(first).slice(start, end) :
      texts.get(first).slice(start) + keys.slice(from + 1, to).map(key => texts.get(key)).join("") + texts.get(last).slice(0, end);
  };
  if (quote(before, selection.start, selection.end) !== selection.text) return null;
  const start = writingSharedPosition({blockId: first, position: selection.start}, before, after)?.position;
  // Anchor the end to its last selected character, excluding a new insertion
  // exactly after that character. We never adopt a user's newly moved range.
  const endPoint = writingSharedPosition({blockId: last, position: Math.max(0, selection.end - 1)}, before, after);
  const end = endPoint && endPoint.position + Number(selection.end > 0);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || quote(after, start, end) !== selection.text) return null;
  return {...extra, selection: {...selection, start, end}};
}

function rebaseWritingSharedHistory(runtime, before, latest) {
  const history = runtime.editHistory;
  if (!history || before === latest) return;
  const {ownerDocument: doc} = runtime.paper;
  const base = {title: "", html: before}, shared = {title: "", html: latest};
  function rebase(entry) {
    const html = writingMerge.mergeDraft(doc, base, shared, {title: "", html: entry.html}).html;
    const beforeText = writingSharedBlockTexts(doc, entry.html), afterText = writingSharedBlockTexts(doc, html);
    const positions = writingSharedPositions(entry.positions, beforeText, afterText);
    const footnotes = entry.footnotes && {...entry.footnotes};
    if (footnotes) {
      for (const key of ["positions", "inversePositions", "restorePositions", "deletePositions"]) {
        if (footnotes[key]) footnotes[key] = writingSharedPositions(footnotes[key], beforeText, afterText);
      }
    }
    return {...entry, html, positions, bookmark: writingSharedBookmark(entry.bookmark, beforeText, afterText),
      ...(footnotes && {footnotes})};
  }
  for (const key of ["undo", "redo"]) {
    const transformed = [];
    for (const entry of history[key].slice().reverse()) {
      try { transformed.unshift(rebase(entry)); }
      catch (error) {
        if (!(error instanceof writingMerge.DraftMergeConflict)) throw error;
        // An older undo that overlaps a collaborator's change is no longer safe.
        break;
      }
    }
    history[key] = transformed;
  }
  history.current = {...rebase({...history.current, html: before}), html: latest};
  history.pending = null;
  history.group = null;
}

function writingSharedReferences(draft, html = draft.html) {
  const doc = document;
  const saved = writingSharedBlockTexts(doc, draft.html);
  const current = html === draft.html ? saved : writingSharedBlockTexts(doc, html);
  return (Array.isArray(draft.references) ? draft.references : []).map(reference => {
    if (reference.target) return reference;
    const raw = saved.get(reference.block_id);
    // Reader packets store Unicode code-point offsets; Studio counts UTF-16 and BRs.
    const offset = raw == null || !Number.isSafeInteger(reference.offset) ? null :
      Array.from(raw).slice(0, reference.offset).join("").length;
    const marker = offset == null ? null :
      writingSharedPosition({blockId: reference.block_id, position: offset}, saved, current);
    return {
      id: reference.id, item_id: reference.item_id,
      block_id: marker?.blockId || null, marker_offset: marker?.position ?? null,
      marker_order: Number.isSafeInteger(reference.number) ? reference.number - 1 : null,
      note: reference.note || "", shared_citation: reference.citation || "",
      shared_library_url: reference.library_url || "",
      target: {kind: reference.kind, item_id: reference.item_id, label: reference.label || reference.item_id,
        text: reference.text || "", target_key: "shared:" + reference.id},
    };
  });
}

function paintWritingSharedReferenceCards(runtime) {
  const previous = runtime.sharedReferenceCards || new Map();
  const next = new Map(), nodes = [];
  for (const ref of runtime.references) {
    let entry = previous.get(ref.id);
    if (!entry) {
      const {card, actions} = resultCard(ref);
      const locate = makeButton("Go to passage", () => {
        const current = runtime.references.find(row => row.id === ref.id);
        if (current?.block_id) jump(runtime, current.block_id, current);
      });
      const remove = makeButton("Remove link", () => {
        if (canChangeFootnotes(runtime)) deleteFootnotes(runtime, [ref.id]);
      });
      actions.append(locate, remove);
      if (safeHref(ref.shared_library_url)) actions.prepend(makeButton("Open source", () => openFootnote(runtime, ref.id)));
      const location = element("p", "", "reference-location");
      const details = element("details", undefined, "result-note");
      const summary = element("summary");
      const note = element("textarea");
      const save = makeButton("Save note", () => {
        if (entry.conflict && !window.confirm("Another collaborator changed this note. Save your version over it?")) return;
        entry.conflict = false;
        send(runtime, "note", {reference_id: ref.id, note: note.value});
      });
      note.setAttribute("aria-label", "Note on this use");
      note.rows = 3;
      note.maxLength = 10000;
      note.value = ref.note || "";
      details.append(summary, note, save);
      card.append(location);
      if (ref.shared_citation) card.append(element("p", ref.shared_citation, "reference-location"));
      card.append(details);
      entry = {card, locate, location, remove, note, summary, save, saved: note.value};
    }
    const currentNote = ref.note || "";
    if (entry.saved !== currentNote) {
      if (entry.note.value === entry.saved || entry.note.value === currentNote) {
        entry.note.value = currentNote;
        entry.conflict = false;
      } else entry.conflict = true;
      entry.saved = currentNote;
    }
    entry.summary.textContent = currentNote ? "Edit note on this use" : "Add note on this use";
    entry.locate.hidden = !ref.block_id || !findBlock(runtime, ref.block_id);
    entry.location.textContent = entry.locate.hidden ? "This passage has been removed from the draft." : "Linked to this draft";
    entry.note.readOnly = entry.save.disabled = entry.remove.disabled = !writingCollaborationEditable(runtime);
    next.set(ref.id, entry);
    nodes.push(entry.card);
  }
  runtime.sharedReferenceCards = next;
  if (!nodes.length) nodes.push(element("p", "References you link to this shared draft will appear here.", "empty-results"));
  const {referenceList} = runtime;
  let last = null;
  for (const node of nodes) {
    const position = last ? last.nextSibling : referenceList.firstChild;
    if (node !== position) referenceList.insertBefore(node, position);
    last = node;
  }
  while (last?.nextSibling) last.nextSibling.remove();
}

function patchWritingSharedDraft(runtime, draft, snapshot, options = {}) {
  const before = writingSharedSnapshot(runtime);
  const doc = runtime.paper.ownerDocument, {paper} = runtime;
  const active = paper.getRootNode().activeElement || doc.activeElement;
  const changed = before.html !== snapshot.html;
  const range = writingSelectionRange(paper);
  const liveBookmark = active === paper && range && writingHistoryBookmark(runtime, range);
  const savedBookmark = writingHistoryBookmark(runtime, runtime.range);
  const note = active?.closest?.("[data-footnote-note]");
  const noteId = note?.dataset.footnoteNote;
  const noteSelection = note && footnoteNoteSelection(note);
  const notes = new Map(Object.entries(snapshot.footnote_notes || {}));
  runtime.footnoteNotes = notes;

  if (runtime.title.value !== snapshot.title && !(active === runtime.title && before.title === snapshot.title)) {
    const {value, selectionStart, selectionEnd, selectionDirection} = runtime.title;
    runtime.title.value = snapshot.title;
    if (active === runtime.title) runtime.title.setSelectionRange(
      writingMerge.rebaseTextOffset(value, snapshot.title, selectionStart),
      writingMerge.rebaseTextOffset(value, snapshot.title, selectionEnd), selectionDirection,
    );
  }

  if (changed) {
    if (!options.resetHistory) rebaseWritingSharedHistory(runtime, before.html, snapshot.html);
    const target = writingSharedFragment(doc, snapshot.html);
    // Compare with the actual clean snapshot, including markup that the
    // server just normalized. Sanitizing both sides here keeps the old DOM
    // when it still differs from the saved copy, causing repeated no-op saves.
    const original = doc.createElement("template");
    original.innerHTML = before.html;
    const originals = new Map([...original.content.children].map(block => [block.dataset.blockId, block.outerHTML]));
    const existing = new Map([...paper.children].map(block => [block.dataset.blockId, block]));
    let previous = null;
    for (const block of [...target.children]) {
      const key = block.dataset.blockId;
      const old = existing.get(key);
      const next = old && originals.get(key) === block.outerHTML ? old : block;
      const position = previous ? previous.nextSibling : paper.firstChild;
      if (next !== position) paper.insertBefore(next, position);
      previous = next;
    }
    while (previous?.nextSibling) previous.nextSibling.remove();
    if (!previous) paper.replaceChildren();
    normalizeBlocks(paper);
    if (typeof adoptWritingParagraphStyles === "function") adoptWritingParagraphStyles(runtime);
    runtime.blocks = new Map([...paper.children].map(block => [block.dataset.blockId, blockText(block)]));
  }

  const references = writingSharedReferences(draft, snapshot.html);
  const old = new Map(runtime.references.map(reference => [reference.id, reference]));
  const refsChanged = JSON.stringify(references) !== JSON.stringify(runtime.references);
  if (refsChanged) {
    for (const marker of paper.querySelectorAll(inlineFootnote)) {
      const ref = references.find(row => row.id === marker.dataset.writingFootnote);
      const prior = old.get(marker.dataset.writingFootnote);
      const location = footnoteLocation(paper, footnoteBoundary(marker));
      if (!ref || (ref.block_id !== prior?.block_id || ref.marker_offset !== prior?.marker_offset) &&
          (ref.block_id !== location?.[0] || ref.marker_offset !== location?.[1])) marker.remove();
    }
    runtime.references = references;
  }
  runtime.snapshot = null;
  if (changed || refsChanged || noteId && options.resetHistory) {
    if (refsChanged) paintReferences(runtime);
    updatePaper(runtime);
    if (changed) {
      const beforeText = writingSharedBlockTexts(doc, before.html);
      const afterText = writingSharedBlockTexts(doc, snapshot.html);
      const mapped = writingSharedBookmark(liveBookmark || savedBookmark, beforeText, afterText);
      if (liveBookmark) restoreWritingHistoryBookmark(runtime, mapped);
      else if (mapped) {
        const start = writingHistoryBoundary(runtime, mapped.start), end = writingHistoryBoundary(runtime, mapped.end);
        runtime.range = start && end ? doc.createRange() : null;
        if (runtime.range) {
          runtime.range.setStart(...start);
          runtime.range.setEnd(...end);
        }
      } else runtime.range = null;
    }
    if (noteId && !active.isConnected) {
      const field = [...runtime.root.querySelectorAll("[data-footnote-note]")]
        .find(node => node.dataset.footnoteNote === noteId);
      field?.focus({preventScroll: true});
      if (field && noteSelection) restoreFootnoteNoteSelection(field, noteSelection);
    }
  }
  if (options.resetHistory) resetWritingHistory(runtime);
}

function setWritingSharedStatus(state, message, error = false) {
  if (state.runtime.collaboration !== state) return;
  if (state.runtime.status.textContent !== message || Boolean(state.runtime.status.hasAttribute?.("data-error")) !== error) {
    status(state.runtime, message, error);
  }
}

function writingSharedURL(config) {
  const url = new URL(config.url, document.baseURI);
  if (url.origin !== window.location.origin ||
      url.pathname !== "/__care_studio_sync/drafts/" + config.id || url.search || url.hash) throw new Error("Invalid shared draft address");
  return url.pathname;
}

async function requestWritingShared(state, suffix = "", method = "GET", body, options = {}) {
  const result = await fetch(state.url + suffix, {
    method, cache: "no-store", credentials: "same-origin", redirect: "error",
    headers: {"X-Care-Studio-Capability": state.config.capability,
      ...(body ? {"Content-Type": "application/json"} : {})},
    ...(body ? {body: JSON.stringify(body)} : {}),
    ...(options.keepalive ? {keepalive: true} : {signal: state.controller.signal}),
  });
  const data = await result.json().catch(() => ({}));
  if (!result.ok) throw Object.assign(new Error(data.error || "The shared draft is unavailable."), {status: result.status, data});
  return data;
}

function normalizeWritingShared(state, draft) {
  if (draft?.id !== state.config.id || !Number.isSafeInteger(draft.revision) || draft.revision < 1 ||
      typeof draft.title !== "string" || typeof draft.html !== "string") throw new Error("Invalid shared draft");
  const container = writingSharedFragment(state.runtime.paper.ownerDocument, draft.html);
  normalizeBlocks(container);
  return {id: draft.id, title: draft.title, html: container.innerHTML, revision: draft.revision,
    role: draft.role, references: Array.isArray(draft.references) ? draft.references : [],
    paragraph_styles: draft.paragraph_styles === 1 ? 1 : 0, line_spacing: draft.line_spacing === 1 ? 1 : 0};
}

function writingSharedDirty(state, local = writingSharedSnapshot(state.runtime)) {
  return !writingSharedBodyEqual(state.base, local) || Object.keys(local.footnote_notes || {}).length ||
    Boolean(state.operation || state.outgoing);
}

function journalWritingShared(state, local = writingSharedSnapshot(state.runtime)) {
  try {
    if (writingSharedDirty(state, local) || state.conflict) {
      localStorage.setItem(state.journal, JSON.stringify({writer: state.session, base: state.base, local,
        outgoing: state.outgoing, operation: state.operation, conflict: state.conflict}));
    } else if (JSON.parse(localStorage.getItem(state.journal) || "null")?.writer === state.session) {
      localStorage.removeItem(state.journal);
    }
    state.storageFailed = false;
  } catch { state.storageFailed = true; }
}

function setWritingSharedConflict(state, message) {
  state.conflict = true;
  state.after = null;
  state.runtime.collaborationPanel.hidden = false;
  state.runtime.collaborationMessage.textContent = message;
  state.runtime.collaborationRetry.hidden = true;
  setNavigationLock(state.runtime, false);
  journalWritingShared(state);
  setWritingSharedStatus(state, state.storageFailed ? "Copy your edits before closing" : "Your edits are kept on this device");
}

function adoptWritingShared(state, latest, previous, local) {
  const {runtime} = state;
  const merged = writingMerge.mergeDraft(runtime.paper.ownerDocument, previous, latest, local);
  const previousNotes = new Map((previous.references || state.base.references).map(ref => [ref.id, ref.note || ""]));
  const latestNotes = new Map(latest.references.map(ref => [ref.id, ref.note || ""]));
  const notes = {};
  for (const [identity, note] of Object.entries(local.footnote_notes || {})) {
    if (latestNotes.get(identity) === note) continue;
    if (!latestNotes.has(identity) || previousNotes.get(identity) !== latestNotes.get(identity)) {
      throw new writingMerge.DraftMergeConflict();
    }
    notes[identity] = note;
  }
  if (Object.keys(notes).length) merged.footnote_notes = notes;
  state.base = latest;
  state.presenceTexts = null;
  runtime.base = {title: latest.title, html: latest.html};
  runtime.revision = latest.revision;
  patchWritingSharedDraft(runtime, latest, merged);
  setNavigationLock(runtime, Boolean(state.after?.lock || state.operation));
  journalWritingShared(state);
}

function rejectWritingSharedOperation(state, reason) {
  const {runtime} = state;
  if (!state.operation) return;
  const {type} = state.operation;
  state.operation = null;
  runtime.removingFootnotes = null;
  if (type === "clipboard-footnotes") acknowledgeWritingClipboard(runtime, {error: reason});
  if (type === "delete-footnotes") acknowledgeWritingFootnoteDeletion(runtime, false);
  if (type === "history-footnotes" && runtime.editHistory) runtime.editHistory.footnoteReplay = null;
  // The body can still be edited. Restore the saved references and their
  // mapped anchors so an unsuccessful metadata write never deletes a note.
  patchWritingSharedDraft(runtime, state.base, writingSharedSnapshot(runtime));
  setNavigationLock(runtime, false);
}

function finishWritingSharedOperation(state, accepted) {
  const {runtime, operation} = state;
  if (!operation) return;
  state.operation = null;
  runtime.removingFootnotes = null;
  const {type} = operation;
  if (type === "clipboard-footnotes") acknowledgeWritingClipboard(runtime, {});
  if (type === "delete-footnotes") acknowledgeWritingFootnoteDeletion(runtime, true);
  if (type === "history-footnotes") acknowledgeWritingFootnoteHistory(runtime, {}, accepted);
}

function writingSharedOperationPayload(type, extra, positions) {
  if (type === "move-footnote") return {footnote_positions: positions};
  const result = {};
  for (const key of ["footnote_positions", "removed_footnotes", "restored_footnotes", "pasted_footnotes"]) {
    if (Object.hasOwn(extra, key)) result[key] = extra[key];
  }
  if (!result.footnote_positions && positions) result.footnote_positions = positions;
  return result;
}

function writingSharedSavePayload(pending, account) {
  return {revision: pending.base.revision, title: pending.local.title, html: pending.local.html,
    mutation_id: pending.mutation, account_id: account, ...pending.operation?.payload,
    ...(pending.local.footnote_notes && {footnote_notes: pending.local.footnote_notes})};
}

async function syncWritingSharedOnce(state) {
  const {runtime} = state;
  const local = writingSharedSnapshot(runtime);
  const dirty = writingSharedDirty(state, local);
  if (state.rejected && same(state.rejected, local)) return;
  if (!state.outgoing && dirty && writingCollaborationEditable(runtime)) {
    const operation = state.operation;
    state.outgoing = {base: state.base, local: operation?.snapshot || local, mutation: id(), operation};
    journalWritingShared(state);
  }
  const pending = state.outgoing;
  try {
    const response = pending
      ? await requestWritingShared(state, "", "PUT", writingSharedSavePayload(pending, state.config.account_id))
      : await requestWritingShared(state);
    if (runtime.collaboration !== state || !runtime.root.isConnected) return;
    const latest = normalizeWritingShared(state, response);
    // Never mutate the live DOM during an IME composition.
    if (runtime.composing || runtime.composingFootnote || runtime.pending) return;
    if (pending) {
      state.outgoing = null;
      // Exact submitted notes are acknowledged; edits made in flight still
      // rebase against the submitted note values.
      const submitted = new Map(Object.entries(pending.local.footnote_notes || {}));
      for (const [identity, note] of submitted) {
        if (runtime.footnoteNotes.get(identity) === note) runtime.footnoteNotes.delete(identity);
      }
      runtime.snapshot = null;
      const prior = {...pending.local, references: pending.base.references.map(ref =>
        submitted.has(ref.id) ? {...ref, note: submitted.get(ref.id)} : ref)};
      if (pending.operation) finishWritingSharedOperation(state, latest);
      adoptWritingShared(state, latest, prior, writingSharedSnapshot(runtime));
    } else if (latest.revision !== state.base.revision || latest.role !== state.base.role ||
        latest.paragraph_styles !== state.base.paragraph_styles ||
        latest.line_spacing !== state.base.line_spacing ||
        !writingSharedBodyEqual(state.base, latest) || JSON.stringify(latest.references) !== JSON.stringify(state.base.references)) {
      if (state.operation) throw new writingMerge.DraftMergeConflict();
      adoptWritingShared(state, latest, state.base, writingSharedSnapshot(runtime));
    }
    state.rejected = null;
    runtime.collaborationPanel.hidden = true;
    if (writingSharedDirty(state)) {
      setWritingSharedStatus(state, "Saving shared edits…");
      queueWritingShared(state);
    } else {
      setWritingSharedStatus(state, writingCollaborationEditable(runtime) ? "Saved to shared draft" : "Shared draft · read only");
      if (state.after) {
        const {run} = state.after;
        state.after = null;
        setNavigationLock(runtime, false);
        run();
      }
    }
  } catch (error) {
    if (runtime.collaboration !== state || !runtime.root.isConnected) return;
    if (error.status === 409 && pending && error.data?.draft) {
      if (runtime.composing || runtime.composingFootnote || runtime.pending) return;
      try {
        state.outgoing = null;
        if (pending.operation) throw new writingMerge.DraftMergeConflict();
        const latest = normalizeWritingShared(state, error.data.draft);
        adoptWritingShared(state, latest, pending.base, writingSharedSnapshot(runtime));
        queueWritingShared(state, 0);
        return;
      } catch (conflict) { error = conflict; }
    }
    if (error instanceof writingMerge.DraftMergeConflict) {
      setWritingSharedConflict(state, "Both versions changed the same part of this draft. Copy your version before loading the shared one.");
      return;
    }
    if (state.after?.leavingTab) {
      // The tab stays open after a failed sync. Let the author keep typing
      // while the same outgoing mutation retries in the background.
      state.after = null;
      setNavigationLock(runtime, Boolean(state.operation));
    }
    if (pending && [400, 413, 415, 422].includes(error.status)) {
      state.outgoing = null;
      rejectWritingSharedOperation(state, error.message);
      state.rejected = writingSharedSnapshot(runtime);
      state.after = null;
      setNavigationLock(runtime, false);
      runtime.collaborationPanel.hidden = false;
      runtime.collaborationMessage.textContent = error.message;
      runtime.collaborationRetry.hidden = false;
    }
    if ([401, 403, 404].includes(error.status)) {
      state.after = null;
      if (dirty) {
        runtime.collaborationPanel.hidden = false;
        runtime.collaborationMessage.textContent = "The shared draft is unavailable. You can copy your unsynced edits.";
        runtime.collaborationRetry.hidden = false;
      }
      setNavigationLock(runtime, Boolean(state.operation));
      setWritingSharedStatus(state, "Shared draft unavailable · check your CARE Remote connection", true);
    } else {
      journalWritingShared(state);
      setWritingSharedStatus(state, state.storageFailed && writingSharedDirty(state)
        ? "Could not sync · copy your edits before closing" : "Could not sync shared draft · retrying", true);
    }
  }
}

function syncWritingShared(state) {
  const {runtime} = state;
  if (state.running || state.resetting || runtime.pending || runtime.composing || runtime.composingFootnote || state.conflict ||
      !runtime.root.isConnected || runtime.collaboration !== state) return;
  state.running = syncWritingSharedOnce(state).finally(() => { state.running = null; });
}

function queueWritingShared(state, delay = writingSharedSave) {
  clearTimeout(state.timer);
  if (!state.conflict) state.timer = setTimeout(() => syncWritingShared(state), delay);
}

function writingSharedPresenceSelection(state, selection, toServer) {
  if (!selection) return null;
  const {runtime} = state;
  const saved = state.presenceTexts ||= writingSharedBlockTexts(runtime.paper.ownerDocument, state.base.html);
  function map(point) {
    const block = point && findBlock(runtime, point.block_id);
    const accepted = point && saved.get(point.block_id);
    if (!block || accepted == null || !Number.isSafeInteger(point.offset)) return null;
    const displayed = writingSharedBlockText(block, true);
    const [before, after] = toServer ? [displayed, accepted] : [accepted, displayed];
    return {block_id: point.block_id, offset: writingMerge.rebaseTextOffset(before, after, Math.min(point.offset, before.length))};
  }
  const anchor = map(selection.anchor), focus = map(selection.focus);
  return anchor && focus ? {anchor, focus} : null;
}

async function updateWritingSharedPresence(state) {
  const {runtime} = state;
  if (state.presencePending || runtime.collaboration !== state || !runtime.root.isConnected) return;
  state.presencePending = true;
  const revision = state.base.revision;
  try {
    const selection = state.conflict || runtime.composing || runtime.composingFootnote ? null :
      writingSharedPresenceSelection(state, runtime.collaborationCursors?.getSelection(), true);
    const response = await requestWritingShared(state, "/presence", "POST",
      {session_id: state.session, account_id: state.config.account_id, revision, selection});
    if (runtime.collaboration === state) {
      runtime.collaborationCursors?.setPeers((response.peers || []).map(peer => ({...peer,
        selection: peer.revision === state.base.revision && !state.conflict
          ? writingSharedPresenceSelection(state, peer.selection, false) : null})));
    }
  } catch {
    if (runtime.collaboration === state) runtime.collaborationCursors?.setPeers([]);
  } finally { state.presencePending = false; }
}

function stopWritingCollaboration(runtime) {
  const state = runtime.collaboration;
  if (!state) return;
  journalWritingShared(state);
  runtime.collaboration = null;
  runtime.collaborationCursors?.setPeers([]);
  runtime.collaborationPanel.hidden = true;
  clearTimeout(state.timer);
  clearInterval(state.poll);
  clearInterval(state.presence);
  state.controller.abort();
  void requestWritingShared(state, "/presence", "POST",
    {session_id: state.session, account_id: state.config.account_id, active: false}, {keepalive: true}).catch(() => {});
}

function startWritingCollaboration(runtime, config, document) {
  if (!writingSharedDocument(runtime.docId)) return;
  if (!config || config.id !== runtime.docId.slice(7) || typeof config.capability !== "string" || !config.capability) {
    setNavigationLock(runtime, false);
    writingSharedNotice(runtime, "Shared draft unavailable · connect to CARE Remote");
    return;
  }
  const active = runtime.collaboration;
  if (active?.config.id === config.id && active.config.account_id === config.account_id) {
    active.config = config;
    if (!runtime.pending && writingSharedDirty(active) && !active.after) queueWritingShared(active);
    return;
  }
  if (active) stopWritingCollaboration(runtime);
  let url;
  try { url = writingSharedURL(config); }
  catch { writingSharedNotice(runtime, "Shared draft unavailable · check your CARE Remote connection"); return; }
  const state = {runtime, config, url, session: id(), controller: new AbortController(),
    journal: "care-studio-shared-v1:" + (config.account_id || "") + ":" + config.id};
  runtime.collaboration = state;
  try {
    state.base = normalizeWritingShared(state, {...document, id: config.id, role: config.role,
      references: config.references, paragraph_styles: config.paragraph_styles, line_spacing: config.line_spacing});
  } catch {
    runtime.collaboration = null;
    writingSharedNotice(runtime, "This shared draft could not open");
    return;
  }
  runtime.base = {title: state.base.title, html: state.base.html};
  patchWritingSharedDraft(runtime, state.base, runtime.base);
  paintWritingSharedReferenceCards(runtime);
  setNavigationLock(runtime, false);
  setWritingSharedStatus(state, "Connecting to shared draft…");
  try {
    const saved = JSON.parse(localStorage.getItem(state.journal) || "null");
    if (saved?.local && saved.base?.id === config.id) {
      state.base = normalizeWritingShared(state, saved.base);
      runtime.base = {title: state.base.title, html: state.base.html};
      runtime.revision = state.base.revision;
      state.outgoing = saved.outgoing || null;
      state.operation = saved.operation || null;
      patchWritingSharedDraft(runtime, state.base, {...saved.local,
        html: writingSharedFragment(runtime.paper.ownerDocument, saved.local.html).innerHTML}, {resetHistory: true});
      if (saved.conflict) setWritingSharedConflict(state, "Your edits are still here. Copy them before loading the shared version.");
      if (state.operation && !state.conflict) setNavigationLock(runtime, true);
      journalWritingShared(state);
    }
  } catch { /* The current saved draft can still open without local recovery. */ }
  state.poll = setInterval(() => syncWritingShared(state), writingSharedPoll);
  state.presence = setInterval(() => void updateWritingSharedPresence(state), writingSharedPoll);
  syncWritingShared(state);
  void updateWritingSharedPresence(state);
}

function deferWritingShared(state, run, lock = false, {leavingTab = false} = {}) {
  const {runtime} = state;
  const local = writingSharedSnapshot(runtime);
  if (state.conflict || (state.rejected && same(state.rejected, local))) {
    runtime.collaborationPanel.scrollIntoView({block: "nearest"});
    return true;
  }
  // An in-flight write stays dirty until the server acknowledges its mutation.
  // A clean background read has no local edits to protect when leaving a tab.
  if (!writingSharedDirty(state, local) && (leavingTab || !state.running)) return false;
  if (!state.after || lock && !state.after.lock) state.after = {run, lock, leavingTab};
  if (lock) setNavigationLock(runtime, true);
  setWritingSharedStatus(state, "Saving shared edits…");
  queueWritingShared(state, 0);
  return true;
}

function handleWritingSharedAction(runtime, type, extra, authoredSnapshot, run) {
  if (!writingSharedDocument(runtime.docId)) return false;
  const state = runtime.collaboration;
  if (writingSharedLocalOnly.has(type)) {
    writingSharedNotice(runtime, "New Library references can be added in a private draft.");
    return true;
  }
  if (type === "reload") {
    if (state) void loadWritingSharedVersion(state);
    return true;
  }
  if (type === "save") {
    if (state && !state.conflict) {
      state.rejected = null;
      queueWritingShared(state, 0);
    }
    return true;
  }
  if (type === "note") {
    if (state && writingCollaborationEditable(runtime) && !state.operation && !state.conflict &&
        runtime.references.some(reference => reference.id === extra.reference_id)) {
      runtime.footnoteNotes.set(extra.reference_id, String(extra.note || "").slice(0, 10000));
      runtime.snapshot = null;
      writingSharedEdited(runtime);
      updatePaper(runtime);
      queueWritingShared(state, 0);
    }
    return true;
  }
  if (type === "link") {
    if (!state || !writingCollaborationEditable(runtime)) {
      writingSharedNotice(runtime, "Connect to the shared draft with edit access before adding a link.");
      return true;
    }
    const before = writingSharedBlockTexts(runtime.paper.ownerDocument,
      (authoredSnapshot || writingSharedSnapshot(runtime)).html, false);
    return deferWritingShared(state, () => {
      const after = writingSharedBlockTexts(runtime.paper.ownerDocument, writingSharedSnapshot(runtime).html, false);
      const rebased = rebaseWritingSharedLink(extra, before, after);
      if (rebased) run(rebased);
      else writingSharedNotice(runtime, "The selected passage changed while edits were syncing. Select it again to add this link.");
    }, true);
  }
  if (writingSharedAction.has(type)) {
    if (!state || !writingCollaborationEditable(runtime) || state.operation || state.conflict) return true;
    const snapshot = authoredSnapshot || writingSharedSnapshot(runtime);
    const positions = Object.hasOwn(extra, "footnote_positions") ? null : footnotePositions(runtime, extra.reference_id);
    state.operation = {type, snapshot: {title: snapshot.title.trim() || "Untitled", html: snapshot.html, footnote_notes: snapshot.footnote_notes},
      payload: writingSharedOperationPayload(type, extra, positions)};
    journalWritingShared(state);
    setNavigationLock(runtime, true);
    queueWritingShared(state, 0);
    return true;
  }
  return Boolean(state && deferWritingShared(state, run, navigationActions.has(type)));
}

function writingSharedEdited(runtime) {
  const state = runtime.collaboration;
  if (!state) return;
  if (state.rejected && !same(state.rejected, writingSharedSnapshot(runtime))) state.rejected = null;
  journalWritingShared(state);
  if (!state.conflict) setWritingSharedStatus(state, "Unsaved shared edits");
}

async function loadWritingSharedVersion(state) {
  const {runtime} = state;
  if (state.resetting || runtime.collaboration !== state) return;
  if (writingSharedDirty(state) && !window.confirm("Load the shared version and discard edits that have not synced?")) return;
  state.resetting = true;
  try {
    const latest = normalizeWritingShared(state, await requestWritingShared(state));
    if (runtime.collaboration !== state) return;
    state.conflict = false;
    state.rejected = null;
    state.outgoing = null;
    state.operation = null;
    state.after = null;
    state.base = latest;
    state.presenceTexts = null;
    runtime.clipboardEdit = null;
    runtime.removingFootnotes = null;
    runtime.base = {title: latest.title, html: latest.html};
    runtime.revision = latest.revision;
    runtime.collaborationPanel.hidden = true;
    patchWritingSharedDraft(runtime, latest, runtime.base, {resetHistory: true});
    setNavigationLock(runtime, false);
    try { localStorage.removeItem(state.journal); } catch { /* The server version is still loaded. */ }
    journalWritingShared(state);
    setWritingSharedStatus(state, "Loaded shared version");
  } catch {
    setWritingSharedStatus(state, "Could not load the shared version · your edits are still here", true);
  } finally { state.resetting = false; }
}

function installWritingCollaboration(runtime) {
  const {root, controller} = runtime;
  runtime.collaborationCursors = installWritingCollaborationCursors(runtime);
  runtime.collaborationPanel = root.querySelector("[data-collaboration-recovery]");
  runtime.collaborationMessage = root.querySelector("[data-collaboration-message]");
  runtime.collaborationRetry = root.querySelector("[data-collaboration-retry]");
  const options = {signal: controller.signal};
  root.querySelector("[data-collaboration-copy]").addEventListener("click", () => void copyText(runtime), options);
  root.querySelector("[data-collaboration-load]").addEventListener("click", () => {
    if (runtime.collaboration) void loadWritingSharedVersion(runtime.collaboration);
  }, options);
  runtime.collaborationRetry.addEventListener("click", () => {
    if (runtime.collaboration) {
      runtime.collaboration.rejected = null;
      queueWritingShared(runtime.collaboration, 0);
    }
  }, options);
  controller.signal.addEventListener("abort", () => stopWritingCollaboration(runtime), {once: true});
}

// A shared Book has one remote manifest and separately anchored source drafts.
// Binder never turns those sources into private documents while opening them.
function sharedBinderBookScope(book) {
  return book?.shared && Array.isArray(book._remote_scope) && book._remote_scope.length === 3 &&
    book._remote_scope.every(value => typeof value === "string" && value) ? JSON.stringify(book._remote_scope) : null;
}

function sharedBinderBookEditable(book) {
  return !book?.shared || !book.read_only && ["owner", "editor"].includes(book.role);
}

function sharedBinderBookActionAllowed(book, operation) {
  return !book?.shared || operation === "book-preview" || sharedBinderBookEditable(book) &&
    ["book-save", "book-update", "book-drag", "book-outline", "book-add-section", "book-remove-section"].includes(operation);
}

function sharedBinderBookValue(base, latest, local) {
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  if (same(base, local) || same(latest, local)) return latest;
  if (same(base, latest)) return local;
  throw new writingMerge.DraftMergeConflict();
}

function sharedBinderBookMetadata(base, latest, local) {
  const merged = writingMerge.mergeDraft(document, {title: base.title, html: ""},
    {title: latest.title, html: ""}, {title: local.title, html: ""});
  const layout = {};
  for (const key of new Set([...Object.keys(base.layout || {}), ...Object.keys(latest.layout || {}), ...Object.keys(local.layout || {})])) {
    const layoutValue = book => key === "subtitle" ? book.layout?.subtitle || "" : book.layout?.[key];
    const value = sharedBinderBookValue(layoutValue(base), layoutValue(latest), layoutValue(local));
    // An empty value is meaningful only while clearing a saved subtitle.
    if (key !== "subtitle" || value || latest.layout?.subtitle) layout[key] = value;
  }
  return {title: merged.title, author: sharedBinderBookValue(base.author || "", latest.author || "", local.author || ""), layout};
}

function sharedBinderBookLayoutsEqual(left, right) {
  left ||= {}; right ||= {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every(key => key === "subtitle" ? (left.subtitle || "") === (right.subtitle || "") :
    JSON.stringify(left[key]) === JSON.stringify(right[key]));
}

function sharedBinderBookReferenceLocation(reference) {
  return reference?.block_id && Number.isSafeInteger(reference.marker_offset) ?
    [reference.block_id, reference.marker_offset, reference.marker_order ?? 0] : null;
}

function sharedBinderBookReferenceContent(reference) {
  if (!reference) return null;
  const {block_id, marker_offset, marker_order, ...content} = reference;
  return JSON.stringify(content);
}

function mergeSharedBinderBookChapter(doc, base, latest, local, localReferences) {
  const merged = writingMerge.mergeDraft(doc, base, latest, local);
  const texts = html => writingSharedBlockTexts(doc, html);
  const baseText = texts(base.html), latestText = texts(latest.html), localText = texts(local.html), mergedText = texts(merged.html);
  const map = (position, before, after) => {
    if (!position) return null;
    const point = writingSharedPosition({blockId: position[0], position: position[1]}, before, after);
    return point ? [point.blockId, point.position, position[2] ?? 0] : null;
  };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const prior = new Map((base.references || []).map(reference => [reference.id, reference]));
  const current = new Map((localReferences || []).map(reference => [reference.id, reference]));
  const remote = new Map((latest.references || []).map(reference => [reference.id, reference]));
  const removed = new Set(local.removed_footnotes || []), restored = new Set(local.restored_footnotes || []);
  const references = [], positions = {}, notes = {};
  for (const identity of new Set([...remote.keys(), ...restored])) {
    const before = prior.get(identity), after = remote.get(identity), yours = current.get(identity);
    const localPosition = local.footnote_positions?.[identity] || sharedBinderBookReferenceLocation(yours);
    const expectedLocal = map(sharedBinderBookReferenceLocation(before), baseText, localText);
    const moved = before && !same(localPosition, expectedLocal);
    if (removed.has(identity)) {
      if (after && (sharedBinderBookReferenceContent(after) !== sharedBinderBookReferenceContent(before) ||
          !same(sharedBinderBookReferenceLocation(after), map(sharedBinderBookReferenceLocation(before), baseText, latestText)))) throw new writingMerge.DraftMergeConflict();
      continue;
    }
    if (!after && !restored.has(identity)) {
      if (moved) throw new writingMerge.DraftMergeConflict();
      continue;
    }
    const reference = after || yours;
    if (!reference) throw new writingMerge.DraftMergeConflict();
    const localNote = Object.hasOwn(local.footnote_notes || {}, identity) ? local.footnote_notes[identity] :
      yours?.note ?? before?.note ?? after?.note ?? "";
    const note = before && after ? sharedBinderBookValue(before.note || "", after.note || "", localNote) :
      after ? after.note || "" : localNote;
    if (after && note !== (after.note || "")) notes[identity] = note;
    const remotePosition = sharedBinderBookReferenceLocation(after);
    const expectedRemote = map(sharedBinderBookReferenceLocation(before), baseText, latestText);
    const yoursMerged = map(localPosition, localText, mergedText), remoteMerged = map(remotePosition, latestText, mergedText);
    if (moved && after && !same(remotePosition, expectedRemote) && !same(yoursMerged, remoteMerged)) throw new writingMerge.DraftMergeConflict();
    const position = moved || restored.has(identity) ? yoursMerged : remoteMerged;
    references.push({...reference, note, block_id: position?.[0] || null, marker_offset: position?.[1] ?? null,
      marker_order: position?.[2] ?? null});
    if (position) positions[identity] = position;
  }
  // A remotely removed citation that was moved locally must not disappear.
  for (const [identity, reference] of prior) {
    if (remote.has(identity) || removed.has(identity)) continue;
    const position = local.footnote_positions?.[identity] || sharedBinderBookReferenceLocation(current.get(identity));
    const note = local.footnote_notes?.[identity] ?? current.get(identity)?.note ?? reference.note ?? "";
    if (!same(position, map(sharedBinderBookReferenceLocation(reference), baseText, localText)) || note !== (reference.note || "")) throw new writingMerge.DraftMergeConflict();
  }
  return {...merged, references, footnote_positions: positions,
    ...(Object.keys(notes).length ? {footnote_notes: notes} : {}),
    ...(removed.size ? {removed_footnotes: [...removed].filter(identity => remote.has(identity))} : {}),
    ...(restored.size ? {restored_footnotes: [...restored].filter(identity => !remote.has(identity))} : {})};
}

function replaceSharedBinderBookMetadata(binder, book) {
  binder.contents.booksById.set(book.id, book);
  for (const rows of binder.contents.booksByFolder?.values() || []) {
    const index = rows.findIndex(row => row.id === book.id); if (index >= 0) rows[index] = book;
  }
}

function patchSharedBinderBookChapter(runtime, section, merged) {
  const binder = runtime.binder, body = binder.bookBodies.get(section.id), title = binder.bookTitles.get(section.id);
  if (!body || !title) return;
  const proxy = Object.assign(Object.create(runtime), {paper: body});
  const before = captureBinderBookCitations(runtime, section, body).html;
  const active = body.getRootNode().activeElement, range = writingSelectionRange(body);
  const bookmark = active === body && range && writingHistoryBookmark(proxy, range);
  if (before !== merged.html) {
    const target = writingSharedFragment(body.ownerDocument, merged.html);
    const old = writingSharedFragment(body.ownerDocument, before);
    const originals = new Map([...old.children].map(block => [block.dataset.blockId, block.outerHTML]));
    const existing = new Map([...body.children].map(block => [block.dataset.blockId, block]));
    let previous = null;
    for (const block of [...target.children]) {
      const key = block.dataset.blockId, current = existing.get(key);
      const next = current && originals.get(key) === block.outerHTML ? current : block;
      const position = previous ? previous.nextSibling : body.firstChild;
      if (next !== position) body.insertBefore(next, position);
      previous = next;
    }
    while (previous?.nextSibling) previous.nextSibling.remove();
    if (!previous) body.replaceChildren();
    normalizeBlocks(body);
    if (typeof adoptWritingParagraphStyles === "function") adoptWritingParagraphStyles(proxy);
    binder.chapterHistory = null; binder.chapterQuoteHistory = null;
    binder.chapterSelection = null; binder.bookRange = null;
  }
  if (title.textContent !== merged.title) title.textContent = merged.title;
  const state = binder.bookCitations?.get(section.id);
  if (state) {
    const positions = new Map(merged.references.map(reference => [reference.id, sharedBinderBookReferenceLocation(reference)]));
    for (const marker of body.querySelectorAll(inlineFootnote)) {
      const current = footnoteLocation(body, footnoteBoundary(marker));
      const expected = positions.get(marker.dataset.writingFootnote);
      if (!expected || current?.[0] !== expected[0] || current?.[1] !== expected[1]) marker.remove();
    }
    state.references = merged.references; state.removed = new Set(merged.removed_footnotes || []);
    state.restored = new Set(merged.restored_footnotes || []); state.sourceRevision = section.revision;
    state.savedIds = new Set((merged.savedReferences || []).map(reference => reference.id));
    state.editor.footnoteSignature = null;
    state.editor.footnoteNotes = new Map(Object.entries(merged.footnote_notes || {}));
    const editor = binderBookCitationEditor(runtime, section.id); if (editor) paintFootnotes(editor);
  }
  body.bookBodyVersion = section.revision; body.bookLoaded = true; body.bookHasSource = true;
  if (bookmark) {
    const mapped = writingSharedBookmark(bookmark, writingSharedBlockTexts(body.ownerDocument, before), writingSharedBlockTexts(body.ownerDocument, merged.html));
    restoreWritingHistoryBookmark(proxy, mapped);
  }
}

function journalSharedBinderBook(runtime) {
  const binder = runtime.binder, state = binder?.sharedBook;
  if (!state?.journal || binder.bookOverviewId !== state.id) return;
  try {
    if (state.recovery && state.conflict) {
      localStorage.setItem(state.journal, JSON.stringify(state.recovery)); return;
    }
    if (binderBookDirty(runtime) || state.conflict) localStorage.setItem(state.journal,
      JSON.stringify({writer: state.session, base: state.base, manuscript: state.manuscript, local: captureBinderBook(runtime),
        outgoing: binder.bookSent || state.failedSent || null,
        references: Object.fromEntries([...(binder.bookCitations || [])].map(([identity, row]) => [identity, row.references]))}));
    else if (JSON.parse(localStorage.getItem(state.journal) || "null")?.writer === state.session) localStorage.removeItem(state.journal);
  } catch { state.storageFailed = true; }
}

function sharedBinderBookRecovery(runtime, state, message) {
  const binder = runtime.binder;
  if (binder.bookSent) state.failedSent = binder.bookSent;
  state.conflict = true; binder.bookSaveError = true; binder.bookSent = null; binder.bookResume = null;
  const notice = binder.bookNotice; notice.textContent = message + " Your unsaved text is still here. "; notice.hidden = false;
  notice.removeAttribute("data-success");
  const copy = makeButton("Copy unsaved text", () => {
    const recovered = state.recovery?.local;
    const text = recovered ? [recovered.title, recovered.layout?.subtitle, recovered.author, ...(recovered.edits || []).flatMap(edit =>
      [edit.title, writingProseText(writingSharedFragment(binder.reading.ownerDocument, edit.html || ""))])].filter(Boolean).join("\n\n") :
      [binder.bookFields?.title?.textContent, binder.bookFields?.subtitle?.textContent, binder.bookFields?.author?.textContent,
        ...[...binder.bookBodies].flatMap(([identity, body]) => [binder.bookTitles.get(identity)?.textContent, writingProseText(body)])].filter(Boolean).join("\n\n");
    globalThis.navigator?.clipboard?.writeText(text).then(() => { copy.textContent = "Copied"; }).catch(() => { copy.textContent = "Select the text to copy"; });
  });
  const retry = makeButton("Try again", () => {
    state.conflict = false; binder.bookSaveError = false;
    binderBookAction(runtime, state.id, "book-preview");
  });
  const reload = makeButton("Load shared version", () => {
    if (typeof window.confirm === "function" && !window.confirm("Load the saved shared Book and discard the unsaved changes shown here? Copy them first if you want to keep them.")) return;
    binder.bookDirty.clear(); binder.bookMetaDirty = false; binder.bookSent = null; binder.bookSaveError = false;
    binder.bookEditRevision = null; binder.bookPreviewRequest = null; binder.bookViewSignature = null;
    binder.bookPreview = null; binder.bookCover = null; binder.bookContentsSheet = null;
    binder.bookPages = new Map(); binder.bookBodies = new Map(); binder.bookTitles = new Map(); binder.bookFields = {};
    binder.bookCitations = new Map(); binder.bookLayoutDraft = null;
    state.conflict = false; state.manuscript = null; state.recovery = null;
    try { if (state.journal) localStorage.removeItem(state.journal); } catch {}
    notice.hidden = true; paintBinderBook(runtime);
  });
  notice.append(copy, retry, reload); binderBookStatus(runtime, "Shared edits need attention", true);
  journalSharedBinderBook(runtime);
}

function prepareSharedBinderBook(runtime, book) {
  const binder = runtime.binder;
  if (!book.shared) return;
  const scope = sharedBinderBookScope(book);
  let state = binder.sharedBook;
  if (state && (state.id !== book.id || state.scope !== scope)) {
    clearTimeout(state.timer);
    if (state.id === book.id && binderBookDirty(runtime)) {
      sharedBinderBookRecovery(runtime, state, "Connect to the original workspace before saving this Book."); return;
    }
    state = null;
  }
  if (!state) {
    state = binder.sharedBook = {id: book.id, scope, base: structuredClone(book), manuscript: null, timer: 0,
      session: id(), journal: scope ? "care-studio-book:" + scope : null};
    try { state.recovery = state.journal && JSON.parse(localStorage.getItem(state.journal) || "null"); } catch {}
    state.failedSent = state.recovery?.outgoing || null;
    runtime.controller?.signal.addEventListener("abort", () => clearTimeout(state.timer), {once: true});
  }
  if (!state.timer) state.timer = setTimeout(() => {
    state.timer = 0;
    if (binder.sharedBook !== state || binder.bookOverviewId !== state.id || binder.reading.hidden || runtime.controller?.signal.aborted) return;
    if (!state.conflict && !runtime.pending && !binder.bookSent && !binder.bookComposing && !binder.locked && !binder.bookDirty?.size && !binder.bookMetaDirty) {
      binderBookAction(runtime, state.id, "book-preview");
    }
    prepareSharedBinderBook(runtime, binder.contents.booksById.get(state.id) || state.base);
  }, 2000);
}

function acknowledgeSharedBinderBook(runtime, ack) {
  const binder = runtime.binder, book = binder.contents.booksById.get(binder.bookOverviewId);
  if (!book?.shared) return false;
  prepareSharedBinderBook(runtime, book);
  const state = binder.sharedBook;
  const saved = ack?.binder_book_saved || ack?.binder_book_linked || ack?.binder_book_organized || ack?.binder_book_outline || ack?.binder_book_conflict;
  const manuscript = saved?.manuscript || ack?.binder_book_preview;
  const latest = saved?.book || manuscript?.book || book;
  if (state.scope !== sharedBinderBookScope(latest)) {
    replaceSharedBinderBookMetadata(binder, state.base);
    sharedBinderBookRecovery(runtime, state, "This Book belongs to another workspace."); return true;
  }
  if (!manuscript || manuscript.book_id !== book.id) {
    if (ack?.binder_error || ack?.error) {
      sharedBinderBookRecovery(runtime, state, ack.binder_error || ack.error); return true;
    }
    return false;
  }
  const acceptedSave = Boolean(ack?.binder_book_saved || ack?.binder_book_linked || ack?.binder_book_organized || ack?.binder_book_outline);
  if (binder.bookSent && !acceptedSave && !ack?.binder_book_conflict) {
    replaceSharedBinderBookMetadata(binder, state.base); return true;
  }
  if (binder.bookComposing) {
    state.deferred = {book: latest, manuscript, ack}; replaceSharedBinderBookMetadata(binder, state.base); return true;
  }
  const previous = state.manuscript;
  const recovery = !previous && state.recovery;
  const local = recovery?.local || captureBinderBook(runtime);
  let sent = acceptedSave ? binder.bookSent : null;
  if (ack?.binder_book_conflict) { binder.bookSent = null; state.failedSent = null; }
  if (!sent && state.failedSent) {
    const candidate = state.failedSent;
    const committed = candidate.edits.every(edit => {
      const saved = manuscript.sections.find(row => row.id === edit.id);
      return saved?.html === edit.html && saved?.title === edit.title;
    }) && latest.title === candidate.title && (latest.author || "") === candidate.author &&
      sharedBinderBookLayoutsEqual(latest.layout, candidate.layout);
    if (committed) sent = candidate;
    else if (latest.revision !== candidate.book_revision) {
      replaceSharedBinderBookMetadata(binder, state.base);
      sharedBinderBookRecovery(runtime, state, "CARE could not confirm whether the interrupted save reached the workspace. Copy your text before loading the shared version.");
      return true;
    }
  }
  const originalBook = recovery?.base || state.base;
  const baseBook = sent ? {...originalBook, title: sent.title, author: sent.author, layout: sent.layout} : originalBook;
  const baseManuscript = recovery?.manuscript || previous;
  try {
    const metadata = binder.bookMetaDirty || recovery ? sharedBinderBookMetadata(baseBook, latest, local) :
      {title: latest.title, author: latest.author || "", layout: latest.layout || {}};
    const patches = [];
    for (const edit of local?.edits || []) {
      const section = latest.sections.find(row => row.id === edit.id);
      const before = baseManuscript?.sections.find(row => row.id === edit.id);
      const after = manuscript.sections.find(row => row.id === edit.id);
      if (!section || !before || !after || section.document_id !== before.document_id) throw new writingMerge.DraftMergeConflict();
      const submitted = sent?.edits.find(row => row.id === edit.id);
      const submittedReferences = acceptedSave ? after.references : before.references;
      const base = submitted ? {...before, ...submitted, references: (submittedReferences || []).filter(reference =>
        !submitted.removed_footnotes?.includes(reference.id)).map(reference => {
        const position = submitted.footnote_positions?.[reference.id];
        const mapped = position ? {...reference, block_id: position[0], marker_offset: position[1], marker_order: position[2]} : reference;
        return Object.hasOwn(submitted.footnote_notes || {}, reference.id) ? {...mapped, note: submitted.footnote_notes[reference.id]} : mapped;
      })} : before;
      const references = recovery?.references?.[edit.id] || binder.bookCitations?.get(edit.id)?.references || before.references;
      const merged = mergeSharedBinderBookChapter(binder.reading.ownerDocument, base, after, edit, references);
      patches.push({section, merged: {...merged, savedReferences: after.references || []}, latest: after});
    }
    // Compute every source first. A conflict never leaves half the Book patched.
    replaceSharedBinderBookMetadata(binder, latest);
    binder.bookSent = null; binder.bookSaveError = false; state.conflict = false;
    binder.bookPreview = manuscript; binder.bookPreviewRequest = binderBookVersions(latest);
    binder.bookMetaDirty = metadata.title !== latest.title || metadata.author !== (latest.author || "") || !sharedBinderBookLayoutsEqual(metadata.layout, latest.layout);
    if (binder.bookMetaDirty) {
      if (binder.bookFields.title) binder.bookFields.title.textContent = metadata.title;
      if (binder.bookFields.author) binder.bookFields.author.textContent = metadata.author;
      if (binder.bookFields.subtitle) paintBinderBookSubtitle(binder.bookFields.subtitle, metadata.layout.subtitle || "");
      binder.bookLayoutDraft = metadata.layout;
    } else binder.bookLayoutDraft = null;
    for (const {section, merged, latest: after} of patches) {
      patchSharedBinderBookChapter(runtime, section, merged);
      const ordered = value => Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
      const changed = merged.title !== after.title || merged.html !== after.html || Object.keys(merged.footnote_notes || {}).length || merged.removed_footnotes?.length || merged.restored_footnotes?.length ||
        JSON.stringify(ordered(merged.footnote_positions)) !== JSON.stringify(ordered(Object.fromEntries((after.references || []).map(reference => [reference.id, sharedBinderBookReferenceLocation(reference)]).filter(([, position]) => position))));
      if (changed) binder.bookDirty.set(section.id, {revision: section.revision}); else binder.bookDirty.delete(section.id);
    }
    state.base = structuredClone(latest); state.manuscript = structuredClone(manuscript); state.recovery = null; state.deferred = null; state.failedSent = null;
    binder.bookEditRevision = binder.bookMetaDirty || binder.bookDirty.size ? latest.revision : null;
    if (ack?.binder_book_outline && typeof finishBinderBookOutline === "function") finishBinderBookOutline(runtime, saved);
    binder.bookNotice.hidden = true;
    binderBookStatus(runtime, binder.bookDirty.size || binder.bookMetaDirty ? "Saving shared edits…" : "Saved to shared Book");
    journalSharedBinderBook(runtime);
    if (!binder.bookDirty.size && !binder.bookMetaDirty && binder.bookResume) {
      const resume = binder.bookResume; binder.bookResume = null; queueMicrotask(resume);
    }
  } catch (error) {
    replaceSharedBinderBookMetadata(binder, state.base);
    state.latest = {book: latest, manuscript};
    sharedBinderBookRecovery(runtime, state, "Both versions changed the same part of this Book. Copy your version before loading the shared one.");
  }
  return true;
}

function resumeSharedBinderBook(runtime) {
  const state = runtime.binder?.sharedBook;
  if (!state?.deferred || runtime.binder.bookComposing) return;
  queueMicrotask(() => {
    if (!state.deferred || runtime.binder.sharedBook !== state || runtime.binder.bookOverviewId !== state.id || runtime.binder.bookComposing) return;
    const {book, manuscript, ack} = state.deferred; state.deferred = null;
    acknowledgeSharedBinderBook(runtime, ack || {binder_book_preview: {...manuscript, book}});
    paintBinderBook(runtime);
    if (!runtime.pending && !state.conflict && binderBookDirty(runtime)) flushBinderBook(runtime);
  });
}

function applySharedBinderBookAccess(runtime, book) {
  if (!book?.shared) return;
  const binder = runtime.binder, editable = sharedBinderBookEditable(book);
  if (!editable || binder.sharedBook?.scope !== sharedBinderBookScope(book)) {
    for (const field of binder.readingText.querySelectorAll("[contenteditable]")) {
      field.contentEditable = "false"; field.setAttribute("contenteditable", "false"); field.bookPriorEditable = "false";
    }
  }
  for (const field of binder.readingText.querySelectorAll(".binder-book-next-entry")) field.hidden = !editable;
  for (const button of binder.bookTools?.querySelectorAll("[data-shared-book-unsupported]") || []) {
    button.disabled = true; button.title = "This action is available in a private Book.";
  }
}

// Native view transitions suppress animation frames while their update
// promise is pending. Layout preparation must run as a task in that phase;
// otherwise waiting for a frame to release the promise deadlocks the switch.
// The returned cancellation function works for both scheduling mechanisms.
function scheduleWritingModeLayout(view, callback) {
  let active = true;
  const pending = view.careWritingModeTransition;
  const run = () => {
    if (!active) return;
    active = false;
    if (!pending?.superseded) callback();
  };
  const task = Boolean(pending?.transition && !pending.completed) ||
    typeof view.requestAnimationFrame !== "function";
  const handle = task ? view.setTimeout(run, 0) : view.requestAnimationFrame(run);
  return () => {
    if (!active) return;
    active = false;
    if (task) view.clearTimeout(handle);
    else view.cancelAnimationFrame(handle);
  };
}

// Keep the outgoing manuscript on screen until the other mode has restored
// its real layout and reading position. Both component hosts share this record.
function writingModeTransitionPending(view, mode, draft) {
  const pending = view.careWritingModeTransition;
  return Boolean(pending && !pending.completed && pending.mode === mode && pending.draft === draft);
}

function completeWritingModeTransition(view, mode, draft) {
  const pending = view.careWritingModeTransition;
  if (!pending || pending.completed || pending.mode !== mode || pending.draft !== draft) return false;
  pending.completed = true;
  view.clearTimeout(pending.timer);
  pending.release();
  if (!pending.transition && view.careWritingModeTransition === pending) delete view.careWritingModeTransition;
  return true;
}

function cancelWritingModeTransition(view) {
  const pending = view.careWritingModeTransition;
  if (!pending) return;
  completeWritingModeTransition(view, pending.mode, pending.draft);
  pending.transition?.skipTransition();
}

// A captured root has the old viewport's paper and text coordinates. Never
// blend it over a resized live manuscript. Retain the actual mode handoff so
// its incoming layout and reading position can still finish normally.
function invalidateWritingModeSnapshot(view) {
  const pending = view.careWritingModeTransition;
  if (!pending?.transition) return;
  const transition = pending.transition;
  pending.snapshotInvalidated = true;
  pending.transition = null;
  pending.capture();
  pending.release();
  transition.skipTransition();
  if (pending.completed && view.careWritingModeTransition === pending) delete view.careWritingModeTransition;
}

function afterWritingModeSnapshot(view, navigate) {
  const pending = view.careWritingModeTransition;
  if (!pending || !pending.transition) return navigate();
  pending.captured.then(() => {
    if (!pending.superseded && (view.careWritingModeTransition === pending || pending.completed)) navigate();
  });
}

function beginWritingModeTransition(view, mode, draft) {
  if (!["studio", "reader"].includes(mode) || typeof draft !== "string" || !draft) return;
  if (writingModeTransitionPending(view, mode, draft)) return;
  const previous = view.careWritingModeTransition;
  if (previous) {
    previous.superseded = true;
    cancelWritingModeTransition(view);
  }
  const doc = view.document;
  if (!view.careWritingModeTransitionListener && doc) {
    view.addEventListener("care-writing-mode-ready", event => {
      completeWritingModeTransition(view, event.detail?.mode, event.detail?.draft);
    });
    const resized = () => invalidateWritingModeSnapshot(view);
    view.addEventListener("resize", resized);
    view.visualViewport?.addEventListener("resize", resized);
    doc.addEventListener?.("fullscreenchange", resized);
    if (typeof view.MutationObserver === "function" && doc.documentElement) {
      new view.MutationObserver(resized).observe(doc.documentElement, {
        attributes: true, attributeFilter: ["data-care-native-fullscreen", "data-care-writing-fullscreen"],
      });
    }
    view.careWritingModeTransitionListener = true;
  }
  let release, captured;
  const prepared = new Promise(resolve => { release = resolve; });
  const snapshot = new Promise(resolve => { captured = resolve; });
  const pending = {mode, draft, release, capture: captured, captured: snapshot, completed: false, transition: null, timer: null};
  view.careWritingModeTransition = pending;
  if (typeof doc?.startViewTransition === "function") {
    if (!doc.querySelector("[data-care-mode-transition-style]")) {
      const style = doc.createElement("style");
      style.setAttribute("data-care-mode-transition-style", "");
      style.textContent = `
        ::view-transition-group(root) { animation: none; }
        ::view-transition-old(root) { animation: care-mode-out 170ms ease-out both; mix-blend-mode: normal; }
        ::view-transition-new(root) { animation: care-mode-in 170ms ease-out both; mix-blend-mode: normal; }
        @keyframes care-mode-out { to { opacity: 0; } }
        @keyframes care-mode-in { from { opacity: 0; } }
        @media (prefers-reduced-motion: reduce) {
          ::view-transition-old(root), ::view-transition-new(root) { animation-duration: .01ms; }
        }
      `;
      doc.head.append(style);
    }
    try {
      pending.transition = doc.startViewTransition(() => {
        captured();
        return prepared;
      });
      // A native transition can be skipped by a backgrounded WebView. Restore
      // normal rendering in that case; the mode handoff remains authoritative.
      pending.transition.finished.catch(() => {}).finally(() => {
        captured();
        if (pending.snapshotInvalidated) return;
        if (!pending.completed) {
          pending.completed = true;
          view.clearTimeout(pending.timer);
          pending.release();
        }
        if (view.careWritingModeTransition === pending) delete view.careWritingModeTransition;
      });
    } catch {
      // Older WebViews keep the same restored geometry without a crossfade.
      pending.transition = null;
    }
  }
  pending.timer = view.setTimeout(() => {
    if (pending.completed) return;
    completeWritingModeTransition(view, mode, draft);
    pending.transition?.skipTransition();
  }, 4000);
}

// Match the visible prose across the editable and read-only renderers by block ID.
function writingModeSourceDocument(value) {
  return typeof value === "string" ? value.replace(/^shared-([a-f0-9]{32})$/, "$1") : "";
}

const writingModeTextWidgets = "[data-a4-break],[data-writing-footnote],[data-book-pagination-pages],[data-book-pagination-probe],.writing-a4-pages,.reference-mark,button,input,select,textarea,[aria-hidden=true],[contenteditable=false]";

function writingModeTextNodes(block) {
  const doc = block?.ownerDocument;
  if (!doc?.createTreeWalker) return [];
  const nodes = [], walker = doc.createTreeWalker(block, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.data && !node.parentElement?.closest(writingModeTextWidgets)) nodes.push(node);
  }
  return nodes;
}

function writingModeTextRect(block, offset) {
  const doc = block?.ownerDocument;
  if (!doc?.createRange || !Number.isInteger(offset) || offset < 0) return null;
  for (const node of writingModeTextNodes(block)) {
    if (offset >= node.length) { offset -= node.length; continue; }
    const range = doc.createRange();
    range.setStart(node, offset); range.setEnd(node, offset + 1);
    return Array.from(range.getClientRects()).find(rect => rect.width > 0 && rect.height > 0) || null;
  }
  return null;
}

function writingModeTextAnchor(block, top) {
  const doc = block?.ownerDocument;
  if (!doc?.createRange || !(doc.caretRangeFromPoint || doc.caretPositionFromPoint)) return null;
  const nodes = writingModeTextNodes(block), range = doc.createRange();
  let prefix = 0;
  for (const node of nodes) {
    range.setStart(node, 0); range.setEnd(node, node.length);
    const line = Array.from(range.getClientRects()).find(rect => rect.width > 0 && rect.height > 0 && rect.bottom > top + 1);
    if (!line) { prefix += node.length; continue; }
    const x = line.left + Math.min(1, line.width / 2);
    const y = Math.min(line.bottom - .5, Math.max(line.top + .5, top + .5));
    const caret = doc.caretRangeFromPoint?.(x, y) || doc.caretPositionFromPoint?.(x, y);
    const target = caret?.startContainer || caret?.offsetNode;
    const localOffset = caret?.startOffset ?? caret?.offset;
    let offset = 0;
    for (const candidate of nodes) {
      if (candidate === target && Number.isInteger(localOffset)) {
        offset += Math.min(Math.max(0, localOffset), candidate.length);
        const rect = writingModeTextRect(block, offset);
        if (rect) return {offset, ratio: (top - rect.top) / rect.height};
        break;
      }
      offset += candidate.length;
    }
    // A hit in an inline wrapper or a page gap has no text caret. Measure the
    // first character on the visible line directly, keeping native selection intact.
    let low = 0, high = node.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      range.setStart(node, 0); range.setEnd(node, middle + 1);
      const boxes = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
      if (!boxes.length || boxes[boxes.length - 1].bottom <= top + 1) low = middle + 1;
      else high = middle;
    }
    const rect = writingModeTextRect(block, prefix + low);
    return rect ? {offset: prefix + low, ratio: (top - rect.top) / rect.height} : null;
  }
  return null;
}

function rememberWritingModePosition(view, mode, draft, scroller, blocks, attribute,
  {top = 0, zoom, layout, documentOf, pageOf} = {}) {
  if (!draft || !scroller) return;
  const first = scroller.scrollTop > 1 && Array.from(blocks).find(block => block.getBoundingClientRect().bottom > top + 1);
  const rect = first && first.getBoundingClientRect();
  view.careWritingModePosition = {
    mode, draft, time: Date.now(), block: first ? first.getAttribute(attribute) : "",
    document: first && documentOf ? writingModeSourceDocument(documentOf(first)) : "",
    page: first && pageOf ? pageOf(first) || "" : "",
    ratio: rect && rect.height ? (top - rect.top) / rect.height : 0,
    text: first && first.getAttribute(attribute) ? writingModeTextAnchor(first, top) : null,
    scrollTop: scroller.scrollTop,
    progress: scroller.scrollHeight > scroller.clientHeight ? scroller.scrollTop / (scroller.scrollHeight - scroller.clientHeight) : 0,
    zoom, layout,
  };
}

function findWritingModeBlock(position, blocks, attribute, {documentOf, pageOf} = {}) {
  const source = writingModeSourceDocument(position?.document);
  return Array.from(blocks).find(block => {
    if (position.block) {
      if (block.getAttribute(attribute) !== position.block) return false;
      return !source || !documentOf || writingModeSourceDocument(documentOf(block)) === source;
    }
    return position.page && pageOf && pageOf(block) === position.page;
  });
}

function takeWritingModePosition(view, mode, draft) {
  const position = view.careWritingModePosition;
  if (position?.mode !== mode || position.draft !== draft) return null;
  delete view.careWritingModePosition;
  return Date.now() - position.time < 30_000 ? position : null;
}

function restoreWritingModePosition(position, scroller, block, top = 0) {
  const rect = block?.getBoundingClientRect();
  const text = position.text && writingModeTextRect(block, position.text.offset);
  // A paragraph can wrap differently in the two modes. Keep the same part of it in view.
  const extent = scroller.scrollHeight - scroller.clientHeight;
  const fallback = Number.isFinite(extent) && extent > 0 && Number.isFinite(position.progress)
    ? extent * position.progress : Number.isFinite(position.scrollTop) ? position.scrollTop : 0;
  scroller.scrollTop = text ? scroller.scrollTop + text.top + text.height * position.text.ratio - top :
    rect ? scroller.scrollTop + rect.top + rect.height * position.ratio - top : fallback;
}

/* Keep document controls with the full Studio format bar. The original nodes
 * retain their Binder/zoom handlers, state, keyboard controls and focus rules. */
function installWritingToolbarControls(runtime) {
  if (runtime.compact || runtime.writingToolbarControls) return;
  const tools = runtime.formatting?.querySelector(".format-tools");
  const binder = runtime.root.querySelector("[data-binder-edge]");
  const zoom = runtime.root.querySelector("[data-writing-zoom]");
  if (!tools || !binder) return;

  const history = tools.querySelector(".history");
  const versions = runtime.root.querySelector('[data-action="recovery-history"]');
  if (history && versions) {
    versions.setAttribute("aria-label", "Version history");
    history.append(versions);
  }

  const group = tools.ownerDocument.createElement("div");
  group.className = "format-group format-navigation-tools";
  group.dataset.formatNavigation = "";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", "Document controls");
  group.append(binder);
  if (zoom) group.append(zoom);
  tools.prepend(group);

  const refresh = () => {
    // The old edge launcher disappears when the Binder opens. In the format
    // bar it remains a toggle, including while no draft is open.
    if (binder.hidden) binder.hidden = false;
    const open = binder.getAttribute("aria-expanded") === "true";
    const label = `${open ? "Close" : "Open"} Project Binder`;
    binder.title = label;
    binder.setAttribute("aria-label", label);
  };
  refresh();
  if (typeof MutationObserver === "function") {
    const observer = new MutationObserver(refresh);
    observer.observe(binder, {attributes: true, attributeFilter: ["hidden", "aria-expanded"]});
    runtime.controller.signal.addEventListener("abort", () => observer.disconnect(), {once: true});
  }
  runtime.writingToolbarControls = {group, binder, zoom, refresh};
}

// Presentation state for the opening Find view. Search, references and reading
// actions keep their existing handlers and saved state.
function paintLibrarianFind(runtime) {
  const pane = runtime.suggestionPane;
  if (!pane?.dataset) return;
  const progress = runtime.searchProgress;
  const busy = [runtime.pending, runtime.queued].some(action =>
    ["scan", "scan-deeper", "scan-poll"].includes(action?.type));
  const ready = typeof writingSearchReady !== "function" || writingSearchReady(runtime);
  const idle = ready && !runtime.hasSearched && !progress && !busy &&
    !(runtime.suggestions?.length);
  pane.dataset.findIdle = String(idle);
  const anchor = String(runtime.anchor?.textContent || "");
  pane.dataset.findSelection = String(Boolean(anchor && !anchor.startsWith("Highlight ")));
}

function installLibrarianFind(runtime) {
  const pane = runtime.suggestionPane;
  if (!pane) return;
  pane.classList.add("librarian-find");
  paintLibrarianFind(runtime);
}

// Only locations the Library companion can reopen belong in this menu.
function librarianRecentLibraryRoute(value) {
  if (!value || typeof value !== "object") return null;
  const route = {};
  for (const key of ["view", "work", "chapter", "unit", "ref", "routes", "archived", "study_set",
    "connection", "connection_ref", "connection_pane", "field", "member", "pane", "focus_axiom", "focus_passage",
    "inspect_kind", "inspect_id", "inspect_surface", "inspect_scope", "source_original", "q"]) {
    if (typeof value[key] === "string" && value[key] && value[key].length <= 2048) route[key] = value[key];
  }
  return ((route.view === "workspace" && route.work) || (route.view === "field" && route.field) ||
    ["library", "landing", "saved"].includes(route.view)) ? route : null;
}

function localLibrarianRecents(host) {
  const rows = [];
  function add(params, title, kind, at = "") {
    const route = librarianRecentLibraryRoute(params);
    if (route && title) rows.push({route, title, kind, at});
  }
  const address = new URL(host.location.href);
  const appRoot = address.pathname.replace(/\/(?:writing-studio|care-reader)\/?$/, "").replace(/\/$/, "");
  function routeAt(value) {
    if (!value) return null;
    try {
      const url = new URL(value, address);
      if (url.origin === address.origin && [appRoot, ""].includes(url.pathname.replace(/\/$/, ""))) {
        return Object.fromEntries(url.searchParams);
      }
    } catch {}
    return null;
  }
  const kinds = {book:"Book", field:"Field", "study set":"Study set", axiom:"Axiom", passage:"Passage"};
  for (const key of ["care-librarian-pane-readings-v1", "care-writing-book-history-v1", "care-writing-reference-history-v1",
    "care-studio-reference-history-v1", "care-studio-embedded-reference-history-v1", "care-reference-history-v1"]) {
    let saved;
    try { saved = JSON.parse(host.sessionStorage.getItem(key) || "[]"); } catch { continue; }
    if (!Array.isArray(saved)) continue;
    for (const row of saved.slice(0, 60)) {
      if (row?.id && Object.hasOwn(kinds, row.kind)) {
        add(row.studio_route || row.route || routeAt(row.destination), row.title || row.id, kinds[row.kind], row.at);
      }
    }
  }
  for (const visit of host.careLibraryHistory?.recent(60) || []) {
    const params = routeAt(visit.url);
    // Shelf filters and collections recorded without a URL cannot be restored in the companion.
    if (params && !visit.view) add(params, visit.title, visit.kind);
  }
  host.document.dispatchEvent(new host.CustomEvent("care:librarian-library-recents", {detail:{add}}));
  const seen = new Set();
  return rows.sort((a, b) => String(b.at).localeCompare(String(a.at))).filter(row => {
    const key = new URLSearchParams(row.route).toString();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function installLibrarianRecents(trigger, menu, host, openLibrary, signal) {
  const list = menu?.querySelector("[data-recent-list]");
  if (!trigger || !list) return;
  const doc = trigger.ownerDocument, view = doc.defaultView;
  const popover = typeof menu.showPopover === "function";
  if (popover) menu.setAttribute("popover", "manual");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-controls", [trigger.getAttribute("aria-controls"), menu.id].filter(Boolean).join(" "));
  trigger.setAttribute("aria-keyshortcuts", "ArrowDown Shift+F10");
  trigger.setAttribute("aria-description", "Hold, or press Down Arrow, for recent Library items.");
  trigger.title = "Open Library · Hold for recent items";
  let press, timer, suppressClick = false, previousExpanded;

  function cancelPress() {
    view.clearTimeout(timer);
    press = null;
  }
  function close(restoreFocus = false) {
    cancelPress();
    if (menu.hidden) return;
    if (popover && menu.matches(":popover-open")) menu.hidePopover();
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", previousExpanded || "false");
    if (restoreFocus) trigger.focus({preventScroll:true});
  }
  function show() {
    if (!menu.hidden) return;
    const choices = localLibrarianRecents(host).map(row => {
      const choice = doc.createElement("button");
      choice.type = "button";
      choice.tabIndex = -1;
      choice.setAttribute("role", "menuitem");
      const title = doc.createElement("span"), kind = doc.createElement("small");
      title.textContent = row.title;
      kind.textContent = row.kind;
      choice.append(title, kind);
      choice.onclick = () => { close(true); openLibrary(row.route, row.title); };
      return choice;
    });
    if (!choices.length) {
      const empty = doc.createElement("p");
      empty.setAttribute("role", "status");
      empty.textContent = "No recent Library items.";
      choices.push(empty);
    }
    list.replaceChildren(...choices);
    previousExpanded = trigger.getAttribute("aria-expanded");
    trigger.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    if (popover) {
      menu.showPopover();
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(288, view.innerWidth - 16);
      menu.style.width = width + "px";
      menu.style.left = Math.max(8, Math.min(rect.left, view.innerWidth - width - 8)) + "px";
      const height = menu.offsetHeight;
      const top = rect.bottom + height + 5 < view.innerHeight ? rect.bottom + 5 : rect.top - height - 5;
      menu.style.top = Math.max(8, Math.min(top, view.innerHeight - height - 8)) + "px";
    }
    (list.querySelector("button") || menu).focus({preventScroll:true});
  }
  const listen = (node, name, handler, capture = false) => node.addEventListener(name, handler, {capture, signal});
  listen(trigger, "pointerdown", event => {
    cancelPress();
    suppressClick = false;
    if (event.button !== 0 || event.isPrimary === false || trigger.disabled) return;
    press = {id:event.pointerId, x:event.clientX, y:event.clientY};
    timer = view.setTimeout(() => { suppressClick = true; show(); }, 420);
  });
  listen(doc, "pointermove", event => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
      suppressClick = true;
      cancelPress();
    }
  }, true);
  const release = event => { if (press?.id === event.pointerId) cancelPress(); };
  listen(doc, "pointerup", release, true);
  listen(doc, "pointercancel", release, true);
  listen(trigger, "pointerleave", release);
  listen(trigger, "dragenter", () => close());
  listen(trigger, "contextmenu", event => {
    event.preventDefault();
    cancelPress();
    suppressClick = true;
    show();
  });
  listen(trigger, "click", event => {
    if (suppressClick) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClick = false;
    } else close();
  }, true);
  listen(trigger, "keydown", event => {
    if (event.key === "Escape" && press) {
      event.preventDefault(); event.stopPropagation(); cancelPress(); suppressClick = true;
      return;
    }
    suppressClick = false;
    if (event.key === "ArrowDown" || event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault(); event.stopPropagation(); cancelPress(); show();
    }
  });
  listen(menu, "keydown", event => {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      event.stopPropagation(); close(true); return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const buttons = [...list.querySelectorAll("button")];
    if (!buttons.length) return;
    event.preventDefault(); event.stopPropagation();
    const index = buttons.indexOf(event.target);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
      (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  });
  listen(doc, "pointerdown", event => {
    const path = event.composedPath();
    if (!path.includes(trigger) && !path.includes(menu)) close();
  }, true);
  listen(view, "blur", () => close());
  listen(view, "resize", () => close());
  signal?.addEventListener("abort", () => close(), {once:true});
  return close;
}

// A decorative activity wash, driven only by the existing search lifecycle.
// There is no estimated percentage, animation timer, or manuscript observer.
function beginWritingScanFeedback(runtime, scope = "query") {
  runtime.scanFeedback = {
    identity: runtime.binder?.bookOverviewId || runtime.docId || "",
    kind: runtime.searchKind,
    settings: typeof writingSearchOptions === "function" ? JSON.stringify(writingSearchOptions(runtime)) : null,
    scope,
    awaiting: true,
  };
  paintWritingScanFeedback(runtime);
}

function writingScanFeedbackNodes(runtime) {
  const pane = runtime.suggestionPane;
  const actions = pane?.querySelector?.(".scan-actions");
  if (!actions) return null;
  if (!runtime.scanFeedbackStatus?.isConnected) {
    const status = document.createElement("p");
    status.className = "scan-feedback-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.setAttribute("aria-atomic", "true");
    const heading = document.createElement("span");
    heading.className = "scan-feedback-heading";
    const detail = document.createElement("span");
    detail.className = "scan-feedback-detail";
    detail.textContent = "The first scan can take a little longer while the Library gets ready.";
    status.append(heading, detail);
    status.hidden = true;
    actions.after(status);
    runtime.scanFeedbackStatus = status;
    runtime.scanFeedbackHeading = heading;
  }
  return {pane, actions, status: runtime.scanFeedbackStatus, heading: runtime.scanFeedbackHeading};
}

function paintWritingScanFeedback(runtime, state = null) {
  const nodes = writingScanFeedbackNodes(runtime);
  if (!nodes) return;
  const current = runtime.binder?.bookOverviewId || runtime.docId || "";
  let feedback = runtime.scanFeedback;
  if (feedback && (feedback.identity !== current || feedback.kind !== runtime.searchKind ||
      (feedback.settings && typeof writingSearchOptions === "function" &&
       feedback.settings !== JSON.stringify(writingSearchOptions(runtime))))) feedback = runtime.scanFeedback = null;
  const progress = runtime.searchProgress;
  const matches = state?.matchesSettings ?? (typeof matchingWritingSearchSettings !== "function" ||
    matchingWritingSearchSettings(runtime, progress));
  const action = [runtime.queued, runtime.pending].find(value =>
    ["scan", "scan-deeper", "scan-poll"].includes(value?.type) &&
    (!value.extra?.search_kind || value.extra.search_kind === runtime.searchKind) &&
    (!value.extra?.search_mode || value.extra.search_mode === runtime.searchMode));
  const running = matches && progress?.status === "running";
  const observed = Boolean(action || running);
  if (feedback && observed) feedback.awaiting = false;
  const error = Boolean(runtime.error || (matches && progress?.error && !action && !feedback?.awaiting));
  const busy = !error && Boolean(state ? state.waiting || state.deepening || state.running ||
    feedback?.awaiting : observed || feedback?.awaiting);
  const append = Boolean(state?.deepening || action?.type === "scan-deeper" ||
    feedback?.scope === "deeper" || (running && progress.append));
  const scope = append ? "deeper" : action?.extra?.studio_scan_scope || action?.extra?.scope ||
    feedback?.scope || progress?.studio_scan_scope || runtime.lastSearchScope || "query";
  const selected = scope === "passage" ? "scan-passage" : scope === "chapter" ? "scan-chapter" :
    ["book", "document", "draft"].includes(scope) ? "scan-draft" : scope === "deeper" ? "scan-deeper" : "query";
  if (nodes.pane.dataset.scanBusy !== String(busy)) nodes.pane.dataset.scanBusy = String(busy);
  for (const button of nodes.pane.querySelectorAll(
    '.scan-actions button, [data-search-submit], [data-action="scan-deeper"]')) {
    const active = busy && (selected === "query" ? button.hasAttribute("data-search-submit") :
      button.dataset.action === selected);
    if (button.dataset.scanBusy !== String(active)) button.dataset.scanBusy = String(active);
    if (button.getAttribute("aria-busy") !== String(active)) button.setAttribute("aria-busy", String(active));
  }
  nodes.status.hidden = !busy;
  if (busy) {
    const kind = runtime.searchKind === "passage" ? "source passages" : "Library ideas";
    const heading = append ? "Looking further through the Library…" :
      selected === "scan-passage" ? `Finding ${kind} for your passage…` :
      selected === "scan-chapter" ? `Finding ${kind} for this chapter…` :
      selected === "scan-draft" ? `Finding ${kind} for your ${scope === "book" ? "book" : "draft"}…` :
      `Searching ${kind}…`;
    if (nodes.heading.textContent !== heading) nodes.heading.textContent = heading;
  } else if (feedback) {
    feedback.awaiting = false;
  }
}

const writingResumeLibraryIcon = '<svg class="icon" aria-hidden="true" viewBox="0 0 20 20"><path d="M10 5C8 3.7 5.4 3.4 2.5 4.2v11c2.9-.8 5.5-.5 7.5.8m0-11c2-1.3 4.6-1.6 7.5-.8v11c-2.9-.8-5.5-.5-7.5.8m0-11v11"/></svg>';
// The ten canonical zones and five primary currents of the Numogram, reduced
// from the native map. This is the diagram glyph, not the old concentric icon.
const writingResumeNumogramIcon = '<svg class="icon resume-numogram-glyph" aria-hidden="true" viewBox="65 35 500 820"><g fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"><path d="M250 95H355M425 235L485 345M160 310L120 412M295 480L305 595M290 700V805" opacity=".55"/><path d="M301 97C299 133 271 133 257 122M450 290C350 325 260 332 190 315M139 363C194 373 242 416 277 454M301 546C408 535 491 455 488 375M290 755C347 768 352 720 319 707"/><circle data-numogram-zone="3" cx="250" cy="95" r="24"/><circle data-numogram-zone="6" cx="355" cy="95" r="24"/><circle data-numogram-zone="2" cx="425" cy="235" r="24"/><circle data-numogram-zone="7" cx="485" cy="345" r="24"/><circle data-numogram-zone="5" cx="160" cy="310" r="24"/><circle data-numogram-zone="4" cx="120" cy="412" r="24"/><circle data-numogram-zone="1" cx="295" cy="480" r="24"/><circle data-numogram-zone="8" cx="305" cy="595" r="24"/><circle data-numogram-zone="9" cx="290" cy="700" r="24"/><circle data-numogram-zone="0" cx="290" cy="805" r="24"/></g></svg>';

function installWritingResumeStack(runtime) {
  if (runtime.compact || runtime.resumeStack) return;
  const {root, controller} = runtime;
  const doc = root.ownerDocument, view = doc.defaultView;
  const launchers = root.querySelector('.writing-launchers');
  const library = root.querySelector('[data-action="resume-library"]');
  const librarian = root.querySelector('[data-action="peek-research"]');
  if (!launchers || !librarian || !view) return;

  const group = doc.createElement('div'); group.className = 'writing-resume-tools';
  const column = doc.createElement('div'); column.className = 'writing-resume-stack';
  const chooser = doc.createElement('button'); chooser.type = 'button'; chooser.className = 'writing-resume-chooser';
  chooser.title = 'Library, NUMO and Librarian'; chooser.setAttribute('aria-label', 'Open reading tools');
  chooser.setAttribute('aria-expanded', 'false'); chooser.setAttribute('aria-controls', 'care-writing-resume-choices');
  chooser.innerHTML = writingResumeLibraryIcon;
  const popup = doc.createElement('div'); popup.className = 'writing-resume-popup';
  popup.id = 'care-writing-resume-choices'; popup.hidden = true;
  popup.setAttribute('role', 'group'); popup.setAttribute('aria-label', 'Available reading tools');
  group.append(column, chooser, popup); launchers.append(group);
  const homes = new Map();
  let numo = null, numoOwner = null, numoFocus = null, narrow = false, opened = false, keyboard = false, visibleCount = 0;
  let viewportBaseline = Math.max(doc.documentElement?.clientHeight || 0, view.innerHeight || 0, view.visualViewport?.height || 0);
  const {signal} = controller;

  function retain(node) {
    if (!node || homes.has(node)) return;
    const anchor = doc.createComment('care-reading-tool');
    node.before(anchor); homes.set(node, anchor);
  }
  function returnHome(node) {
    const anchor = homes.get(node);
    if (!anchor) return;
    if (anchor.isConnected) anchor.replaceWith(node);
    else node.remove();
    homes.delete(node);
  }
  function iconButton(node, icon, label) {
    if (!node) return;
    node.innerHTML = icon + '<span data-resume-label>' + label + '</span>';
    node.title = label;
    node.setAttribute('aria-label', label);
  }
  retain(library); retain(librarian);
  iconButton(library, writingResumeLibraryIcon, 'Resume Library');
  librarian.title = 'CARE the Librarian'; librarian.setAttribute('aria-label', 'CARE the Librarian');

  function close(restore = false) {
    opened = false; popup.hidden = true; chooser.setAttribute('aria-expanded', 'false');
    if (restore && narrow && !chooser.hidden) chooser.focus({preventScroll:true});
  }
  function activeElement() {
    let active = root.getRootNode().activeElement || doc.activeElement;
    for (let depth = 0; active && depth < 10; depth++) {
      let next = active.shadowRoot?.activeElement;
      if (!next && active.tagName === 'IFRAME') {
        try { next = active.contentDocument?.activeElement; } catch {}
      }
      if (!next || next === active) break;
      active = next;
    }
    return active;
  }
  function viewport() {
    const visual = view.visualViewport;
    const layoutHeight = Math.max(doc.documentElement?.clientHeight || 0, view.innerHeight || 0);
    const active = activeElement();
    const editable = Boolean(active?.isContentEditable || active?.closest?.('textarea, input:not([type="button"]):not([type="submit"]), [contenteditable="true"], [contenteditable="plaintext-only"]'));
    const mobile = Boolean(view.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches ||
      view.navigator?.maxTouchPoints || /Android|iPhone|iPad|iPod|Mobile/i.test(view.navigator?.userAgent || ''));
    if (!editable && !keyboard) viewportBaseline = layoutHeight;
    // A mobile viewport can also pan to the caret; offsetTop must not cancel
    // the height lost to an onscreen keyboard.
    const available = visual ? visual.height : layoutHeight;
    const reduced = Math.max(layoutHeight, mobile ? viewportBaseline : 0) - available > 80;
    keyboard = Boolean(narrow && mobile && visual && (visual.scale || 1) <= 1.05 && reduced && (editable || keyboard));
    if (keyboard && opened) close();
    group.hidden = !visibleCount || keyboard;
    root.style.setProperty('--writing-tools-visible-height', (visual?.height || layoutHeight) + 'px');
    root.style.setProperty('--writing-resume-stack-height', (keyboard || !visibleCount ? 0 : narrow ? 2.25 : visibleCount * 2.25 + Math.max(0, visibleCount - 1) * .35) + 'rem');
    root.toggleAttribute('data-writing-tools-keyboard', keyboard);
  }
  function paint() {
    const width = root.getBoundingClientRect().width || root.clientWidth || view.innerWidth;
    const next = width <= 640;
    if (next !== narrow) close();
    narrow = next;
    root.toggleAttribute('data-resume-compact', narrow);
    root.style.setProperty('--writing-resume-popup-max', Math.max(120, width - 32) + 'px');
    const target = narrow ? popup : column;
    for (const [index, node] of [library, numo, librarian].filter(Boolean).entries()) {
      retain(node);
      if (target.children[index] !== node) target.insertBefore(node, target.children[index] || null);
    }
    const visible = [library, numo, librarian].filter(node => node && !node.hidden).length;
    visibleCount = visible;
    group.hidden = visible === 0; chooser.hidden = !narrow || !visible; column.hidden = narrow;
    popup.hidden = !narrow || !opened || !visible;
    chooser.setAttribute('aria-expanded', String(!popup.hidden));
    viewport();
  }
  const controlsWatch = typeof view.MutationObserver === 'function' ? new view.MutationObserver(paint) : null;
  function watchControls() {
    controlsWatch?.disconnect();
    for (const node of [library, numo, librarian].filter(Boolean)) {
      controlsWatch?.observe(node, {attributes:true, attributeFilter:['hidden']});
    }
  }
  function findNumo() {
    const owner = doc.querySelector('.care-numo-companion');
    const candidate = owner?.careNumoResume || owner?.querySelector('[data-numo-resume]');
    if (candidate === numo && owner === numoOwner) return;
    if (numoOwner?.careNumoFocusResume === numoFocus) delete numoOwner.careNumoFocusResume;
    if (numo) returnHome(numo);
    numoOwner = owner; numo = candidate || null;
    if (numo) {
      owner.careNumoResume = numo;
      owner.careNumoFocusResume = numoFocus = () => focusResume(candidate);
      retain(numo); iconButton(numo, writingResumeNumogramIcon,
        owner.careNumoDockState?.mode === 'minimized' ? 'Resume NUMO' : 'Open NUMO');
    }
    watchControls(); paint();
  }
  function focusResume(node) {
    paint();
    const target = narrow && popup.hidden ? chooser : node;
    if (!group.hidden && target && !target.hidden) target.focus({preventScroll:true});
  }
  chooser.addEventListener('pointerdown', event => { if (event.button === 0) event.preventDefault(); }, {signal});
  chooser.addEventListener('click', () => { opened = !opened; paint(); }, {signal});
  popup.addEventListener('click', event => {
    if (!event.target.closest('button:not(:disabled)')) return;
    close();
    queueMicrotask(() => {
      // Keep the destination focus chosen by Library/NUMO. If a tool only
      // toggles its panel, do not strand keyboard focus in the hidden menu.
      if (!signal.aborted && narrow && !group.hidden && popup.contains(activeElement())) chooser.focus({preventScroll:true});
    });
  }, {signal});
  doc.addEventListener('pointerdown', event => { if (!event.composedPath().includes(group)) close(); }, {signal});
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && opened) { event.preventDefault(); event.stopPropagation(); close(true); }
  }, {signal, capture:true});
  view.addEventListener('resize', paint, {signal});
  view.visualViewport?.addEventListener('resize', viewport, {signal});
  view.visualViewport?.addEventListener('scroll', viewport, {signal});
  root.addEventListener('focusin', viewport, {signal});
  root.addEventListener('focusout', () => queueMicrotask(viewport), {signal});
  const resize = typeof view.ResizeObserver === 'function' ? new view.ResizeObserver(paint) : null;
  resize?.observe(root);
  const pageWatch = typeof view.MutationObserver === 'function' ? new view.MutationObserver(findNumo) : null;
  pageWatch?.observe(doc.querySelector('[data-testid="stMain"]') || doc.body, {childList:true,subtree:true});
  runtime.resumeStack = {group, column, chooser, popup, paint, findNumo, close, viewport, focusResume,
    get narrow(){return narrow;}, get numo(){return numo;}, get keyboard(){return keyboard;}};
  watchControls(); findNumo(); paint();
  signal.addEventListener('abort', () => {
    controlsWatch?.disconnect(); pageWatch?.disconnect(); resize?.disconnect();
    if (numoOwner?.careNumoFocusResume === numoFocus) delete numoOwner.careNumoFocusResume;
    for (const node of [...homes.keys()]) returnHome(node);
    group.remove();
    for (const key of ['--writing-resume-stack-height','--writing-tools-visible-height','--writing-resume-popup-max']) root.style.removeProperty(key);
    root.removeAttribute('data-resume-compact'); root.removeAttribute('data-writing-tools-keyboard');
  }, {once:true});
}

// A companion keeps its route and scroll position when another takes its place.
function installWritingCompanionVisibility(runtime) {
  if (runtime.compact || runtime.companionVisibility) return;
  const doc = runtime.root.ownerDocument, {signal} = runtime.controller;
  let switching = false;
  const select = which => {
    if (switching || signal.aborted) return;
    switching = true;
    try {
      if (which !== 'library' && runtime.libraryRequest && !runtime.libraryMinimized) {
        // Automatic switching must not focus the button that has just closed.
        runtime.libraryMinimized = true;
        updateLibraryDockVisibility(runtime);
      }
      if (which !== 'librarian' && !runtime.panel.hidden) {
        runtime.activePane = '';
        renderPanel(runtime);
      }
      if (which !== 'numo') {
        doc.dispatchEvent(new doc.defaultView.CustomEvent('care:numogram-companion-minimize'));
      }
    } finally { switching = false; }
  };
  for (const [name, which] of [
    ['care:library-companion-visibility', 'library'],
    ['care:librarian-visibility', 'librarian'],
    ['care:numogram-companion-visibility', 'numo'],
  ]) doc.addEventListener(name, event => {
    if (event.detail?.open === true) select(which);
  }, {signal});
  runtime.companionVisibility = {select};
  // Reconcile a restored NUMO with the newly mounted Studio surface.
  if (!runtime.panel.hidden) select('librarian');
  else if (runtime.libraryRequest && !runtime.libraryMinimized) select('library');
  else if (doc.querySelector('.care-numo-companion')?.careNumoDockState?.mode === 'open') select('numo');
}

// The Outline follows actual heading levels. Book page titles remain separate
// structural entries; a chapter's number never depends on filtering or folding.
function writingOutlineTreeNodes(rows, book = false) {
  const roots = [], nodes = [], sections = new Map(), stacks = new Map();
  let chapter = 0;
  for (const [index, row] of rows.entries()) {
    const heading = !book || row.kind === 'heading';
    const level = heading || book && row.kind === 'subheading' ? Math.min(6, Math.max(1, Number(row.heading_level || row.level) || 1)) : 0;
    if (book && row.kind === 'chapter') chapter++;
    const node = {id:String(row.id ?? index), row, children:[], parent:null, level, heading,
      label:String(row.label ?? row.text ?? row.title ?? '').trim() || 'Untitled heading',
      number:book && row.kind === 'chapter' ? String(row.chapter_number || chapter) : ''};
    nodes.push(node);
    if (!heading) sections.set(String(row.section || row.id), node);
  }
  for (const node of nodes) {
    const {row,level,heading} = node;
    if (heading) {
      const section = book ? String(row.section || '') : '';
      const stack = stacks.get(section) || [];
      while (stack.length && stack.at(-1).level >= level) stack.pop();
      node.parent = stack.at(-1) || (book ? sections.get(section) : null) || null;
      stack.push(node); stacks.set(section, stack);
    } else {
      const parent = row.parent_section_id || row.parent_part_id;
      node.parent = parent ? sections.get(String(parent)) || null : null;
      stacks.set(String(row.section || row.id), []);
    }
  }
  for (const node of nodes) {
    const seen = new Set([node]);
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (seen.has(parent)) { node.parent = null; break; }
      seen.add(parent);
    }
  }
  const treeLevel = node => node.treeLevel ||= node.parent ? treeLevel(node.parent) + 1 : 1;
  for (const node of nodes) {
    node.treeLevel = treeLevel(node);
    const owner = book && node.heading ? sections.get(String(node.row.section || '')) : null;
    node.indent = node.heading ? (owner ? treeLevel(owner) : 0) + node.level - 1 : node.treeLevel - 1;
    (node.parent?.children || roots).push(node);
  }
  return {roots,nodes};
}

function paintWritingOutlineTree(runtime, rows, {book = false, onNavigate = () => {}} = {}) {
  const list = runtime.outlineList;
  if (!list) return;
  const doc = list.ownerDocument;
  const scope = book ? `book:${runtime.binder?.bookOverviewId || ''}` : `document:${runtime.docId || ''}`;
  const scopes = runtime.outlineTreeScopes ||= new Map();
  let state = scopes.get(scope);
  if (!state) {
    state = {collapsed:new Set(),depth:6,focusId:'',activeId:''}; scopes.set(scope,state);
    if (scopes.size > 24) scopes.delete(scopes.keys().next().value);
  }
  let tree = runtime.outlineTree;
  if (!tree) {
    const controls = doc.createElement('label'); controls.className = 'outline-tree-controls';
    const caption = doc.createElement('span'); caption.textContent = 'Headings';
    const depth = doc.createElement('select'); depth.setAttribute('aria-label','Outline heading depth');
    depth.title = 'Show headings through this style level';
    controls.append(caption,depth); list.before(controls);
    list.classList.add('outline-tree'); list.setAttribute('role','tree');
    list.setAttribute('aria-label','Document outline');
    tree = runtime.outlineTree = {controls,depth,list,visible:[],items:new Map(),state,scope,book,rows,onNavigate};
    const {signal} = runtime.controller;
    depth.addEventListener('change', () => {
      tree.state.depth = Number(depth.value); renderWritingOutlineTree(runtime);
    }, {signal});
    list.addEventListener('focusin', event => {
      const item = event.target.closest('[data-outline-tree-id]');
      if (item) setWritingOutlineTreeFocus(tree,item.dataset.outlineTreeId,false);
    }, {signal});
    list.addEventListener('click', event => {
      const item = event.target.closest('[data-outline-tree-id]');
      if (!item || !tree.items.has(item.dataset.outlineTreeId)) return;
      const node = tree.items.get(item.dataset.outlineTreeId).node;
      if (event.target.closest('[data-outline-tree-toggle]') && node.visibleChildren.length) {
        toggleWritingOutlineTree(runtime,node);
        setWritingOutlineTreeFocus(tree,node.id,true);
      } else {
        setWritingOutlineTreeFocus(tree,node.id,false);
        tree.state.activeId = node.id; tree.onNavigate(node.row);
        paintWritingOutlineTreeActive(tree);
      }
      event.stopPropagation();
    }, {signal});
    list.addEventListener('keydown', event => {
      const item = event.target.closest('[data-outline-tree-id]');
      const current = item && tree.items.get(item.dataset.outlineTreeId)?.node;
      if (!current || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End','Enter',' '].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const index = tree.visible.indexOf(current);
      if (event.key === 'ArrowDown') setWritingOutlineTreeFocus(tree,tree.visible[Math.min(tree.visible.length-1,index+1)]?.id,true);
      else if (event.key === 'ArrowUp') setWritingOutlineTreeFocus(tree,tree.visible[Math.max(0,index-1)]?.id,true);
      else if (event.key === 'Home') setWritingOutlineTreeFocus(tree,tree.visible[0]?.id,true);
      else if (event.key === 'End') setWritingOutlineTreeFocus(tree,tree.visible.at(-1)?.id,true);
      else if (event.key === 'ArrowRight') {
        if (current.visibleChildren.length && tree.state.collapsed.has(current.id)) toggleWritingOutlineTree(runtime,current);
        else if (current.visibleChildren.length) setWritingOutlineTreeFocus(tree,current.visibleChildren[0].id,true);
      } else if (event.key === 'ArrowLeft') {
        if (current.visibleChildren.length && !tree.state.collapsed.has(current.id)) toggleWritingOutlineTree(runtime,current);
        else if (current.parent) setWritingOutlineTreeFocus(tree,current.parent.id,true);
      } else {
        tree.state.activeId = current.id; tree.onNavigate(current.row); paintWritingOutlineTreeActive(tree);
      }
    }, {signal});
    signal.addEventListener('abort', () => controls.remove(), {once:true});
  }
  Object.assign(tree,{state,scope,book,rows,onNavigate});
  list.dataset.outlineTreeBook = String(book);
  list.setAttribute('aria-label',book ? 'Book outline' : 'Document outline');
  const options = [];
  if (book) {
    const option = doc.createElement('option'); option.value = '0'; option.textContent = 'None'; options.push(option);
  }
  for (let level = 1; level <= 6; level++) {
    const option = doc.createElement('option'); option.value = String(level); option.textContent = `H${level}`; options.push(option);
  }
  tree.depth.replaceChildren(...options); tree.depth.value = String(state.depth);
  renderWritingOutlineTree(runtime);
}

function setWritingOutlineTreeFocus(tree, id, focus) {
  if (!id || !tree.items.has(id)) return;
  tree.state.focusId = id;
  for (const [key,{item}] of tree.items) item.tabIndex = key === id ? 0 : -1;
  if (focus) {
    const item = tree.items.get(id).item;
    item.focus({preventScroll:true});
    // The treeitem includes its entire branch. Scroll its own row rather than
    // dragging a long expanded branch to the top of the navigation pane.
    item.querySelector('.outline-tree-line')?.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }
}

function paintWritingOutlineTreeActive(tree) {
  for (const [id,{item}] of tree.items) item.setAttribute('aria-selected',String(id === tree.state.activeId));
}

function toggleWritingOutlineTree(runtime,node) {
  const state = runtime.outlineTree.state;
  state.collapsed.has(node.id) ? state.collapsed.delete(node.id) : state.collapsed.add(node.id);
  state.focusId = node.id;
  renderWritingOutlineTree(runtime);
  setWritingOutlineTreeFocus(runtime.outlineTree,node.id,true);
}

function renderWritingOutlineTree(runtime) {
  const tree = runtime.outlineTree, {list,state} = tree, doc = list.ownerDocument;
  const active = list.getRootNode().activeElement || doc.activeElement;
  const restoreFocus = list.contains(active);
  const {roots,nodes} = writingOutlineTreeNodes(tree.rows,tree.book);
  const allowed = node => !node.level || node.level <= state.depth;
  for (const node of nodes) node.visibleChildren = node.children.filter(allowed);
  tree.visible = []; tree.items = new Map();
  const make = (node,index,size) => {
    const item = doc.createElement('div'); item.className = 'outline-tree-item';
    item.dataset.outlineTreeId = node.id; item.dataset.headingLevel = String(node.level);
    item.dataset.outlineTreeKind = node.row.kind || 'heading';
    item.setAttribute('role','treeitem'); item.setAttribute('aria-level',String(node.treeLevel));
    item.setAttribute('aria-posinset',String(index+1)); item.setAttribute('aria-setsize',String(size));
    item.setAttribute('aria-label',(node.number ? `Chapter ${node.number}: ` : '')+node.label);
    item.tabIndex = -1;
    const line = doc.createElement('div'); line.className = 'outline-tree-line';
    line.style.setProperty('--outline-tree-indent',String(node.indent));
    const toggle = doc.createElement('span'); toggle.className = 'outline-tree-toggle';
    toggle.dataset.outlineTreeToggle = ''; toggle.setAttribute('aria-hidden','true');
    toggle.innerHTML = '<svg viewBox="0 0 16 16"><path d="m6 4 4 4-4 4"/></svg>';
    const number = doc.createElement('span'); number.className = 'outline-tree-number';
    number.textContent = node.number; number.setAttribute('aria-hidden','true');
    const label = doc.createElement('span'); label.className = 'outline-tree-label'; label.textContent = node.label;
    line.append(toggle,number,label); item.append(line);
    tree.items.set(node.id,{item,node}); tree.visible.push(node);
    if (node.visibleChildren.length) {
      const expanded = !state.collapsed.has(node.id); item.setAttribute('aria-expanded',String(expanded));
      if (expanded) {
        const group = doc.createElement('div'); group.className = 'outline-tree-group'; group.setAttribute('role','group');
        group.append(...node.visibleChildren.map((child,index) => make(child,index,node.visibleChildren.length))); item.append(group);
      }
    } else item.dataset.outlineTreeLeaf = '';
    return item;
  };
  const shown = roots.filter(allowed);
  if (shown.length) list.replaceChildren(...shown.map((node,index) => make(node,index,shown.length)));
  else {
    const empty = doc.createElement('p'); empty.className = 'empty-results outline-tree-empty';
    empty.textContent = tree.rows.length ? 'No headings at this depth.' : tree.book ? 'Add a chapter to build this Book’s outline.' : 'Add a heading to make a place you can jump back to.';
    list.replaceChildren(empty);
  }
  // A deleted or filtered heading returns the roving tab stop to the nearest
  // visible ancestor, then to the first entry. Collapsed state is kept by ID.
  const byId = new Map(nodes.map(node => [node.id,node]));
  let focused = byId.get(state.focusId);
  while (focused && !tree.items.has(focused.id)) focused = focused.parent;
  const target = focused?.id || tree.visible[0]?.id;
  if (target) setWritingOutlineTreeFocus(tree,target,restoreFocus);
  paintWritingOutlineTreeActive(tree);
}

const writingBrowserRecoveryPrefix = "care-private-draft-text-v1:";
const writingBrowserRecoveryBudget = 1_500_000;
const writingBrowserRecoveryCopies = 24;
const writingRecoveryCheckpointInterval = 8_000;
const writingRecoveryPostInterval = 750;
const writingRecoveryChrome = "[data-a4-break], [data-writing-footnote]";

function writingRecoveryProse(node) {
  // Read authored nodes without a synchronous layout pass. Page dividers
  // and generated citation numbers are not part of the author's prose.
  if (node.nodeType === 3) return node.data;
  if (node.matches?.(writingRecoveryChrome)) return "";
  if (node.localName === "br") return "\n";
  if (blockTags.has(node.localName) && node.childNodes?.length === 1 && node.childNodes[0].localName === "br") return "";
  const pieces = [];
  for (const child of node.childNodes || []) {
    if (child.matches?.(writingRecoveryChrome)) continue;
    const text = writingRecoveryProse(child);
    const block = blockTags.has(child.localName) || ["li", "tr"].includes(child.localName);
    if (block && pieces.length && !pieces.at(-1).endsWith("\n")) pieces.push("\n");
    pieces.push(text);
    if (block && child.nextSibling && !text.endsWith("\n")) pieces.push("\n");
    if (["td", "th"].includes(child.localName) && child.nextSibling) pieces.push("\t");
  }
  return pieces.join("");
}

function storedWritingBrowserCopies(prefix = writingBrowserRecoveryPrefix) {
  const copies = [];
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const value = localStorage.getItem(key);
      try {
        const copy = JSON.parse(value);
        if (Number.isFinite(copy?.at) && typeof copy.text === "string" && typeof copy.title === "string") {
          copies.push({key, size: value.length, copy});
        }
      } catch { /* One invalid copy does not hide the others. */ }
    }
  } catch { /* Storage may be unavailable in a transient browser session. */ }
  return copies.sort((left, right) => right.copy.at - left.copy.at);
}

function saveWritingBrowserCopy(key, copy) {
  try {
    localStorage.setItem(key, JSON.stringify(copy));
    return true;
  } catch {
    return false;
  }
}

function pruneWritingBrowserCopies() {
  let size = 0;
  const retainedDocuments = new Set();
  try {
    for (const [index, row] of storedWritingBrowserCopies().entries()) {
      const documentId = row.key.slice(writingBrowserRecoveryPrefix.length).split(":", 1)[0];
      const removed = row.copy.acknowledged && retainedDocuments.has(documentId) &&
        (index >= writingBrowserRecoveryCopies || size + row.size > writingBrowserRecoveryBudget);
      if (removed) localStorage.removeItem(row.key);
      else {
        size += row.size;
        retainedDocuments.add(documentId);
      }
    }
  } catch { /* The successfully stored copy remains available. */ }
}

function writingBrowserCopyBase(documentId, copy) {
  return writingBrowserRecoveryPrefix + documentId + ":" + copy.writer_id;
}

function writingCopyLosesText(before, after) {
  for (const field of ["title", "text"]) {
    const old = before[field], current = after[field];
    if (old === current) continue;
    let start = 0, end = old.length, other = current.length;
    while (start < end && start < other && old[start] === current[start]) start++;
    while (end > start && other > start && old[end - 1] === current[other - 1]) { end--; other--; }
    if (end > start) return true;
  }
  return (before.footnotes || []).some((note, index) => {
    const current = after.footnotes?.[index] || "";
    return current !== note && !current.includes(note);
  });
}

function readWritingBrowserCopy(key) {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { return null; }
}

function keepWritingBrowserCheckpoint(runtime, copy) {
  const base = writingBrowserCopyBase(runtime.docId, copy);
  const key = base + ":history:" + copy.sequence;
  const live = readWritingBrowserCopy(base + ":live");
  const verified = live?.sequence === copy.sequence ? live : copy;
  queueWritingRecoveryCopy(runtime, verified, false);
  return Boolean(readWritingBrowserCopy(key)) || saveWritingBrowserCopy(key, verified);
}

function isWritingRecoveryDraft(runtime) {
  return Boolean(runtime.docId && !writingSharedDocument(runtime.docId) &&
    !runtime.binder?.bookOverviewId && !runtime.bookCitationOwner);
}

function captureWritingBrowserRecovery(runtime, changedBlock = null, bodyUnchanged = false, provisional = false) {
  if (!isWritingRecoveryDraft(runtime) || !runtime.paper) return;
  const old = runtime.browserRecovery;
  const samePaper = old?.docId === runtime.docId && old.paper === runtime.paper;
  const children = runtime.paper.childNodes;
  let content = samePaper ? old.content : null;
  if (!content || !bodyUnchanged) {
    if (changedBlock && content?.positions.has(changedBlock) &&
        changedBlock.parentNode === runtime.paper && content.childCount === children.length) {
      content.parts[content.positions.get(changedBlock)] = writingRecoveryProse(changedBlock);
    } else {
      const nodes = [...children].filter(node => !node.matches?.(writingRecoveryChrome));
      content = {childCount: children.length, parts: nodes.map(writingRecoveryProse),
        positions: new Map(nodes.map((node, index) => [node, index]))};
    }
  }
  const title = runtime.title.value;
  const text = content.parts.join("\n");
  const notes = new Map((runtime.references || []).map(reference => [reference.id, reference.note || ""]));
  for (const [identity, note] of runtime.footnoteNotes || []) notes.set(identity, note);
  const footnotes = [...notes.values()].filter(Boolean);
  const notesKey = JSON.stringify(footnotes);
  if (samePaper && old.copy.title === title && old.copy.text === text && old.notesKey === notesKey &&
      Boolean(old.copy.provisional) === provisional && old.saved) {
    old.content = content;
    return old.copy;
  }
  runtime.recoveryWriter ||= id();
  runtime.recoverySequence = (runtime.recoverySequence || 0) + 1;
  const copy = {
    title, text, footnotes, at: Date.now(), writer_id: runtime.recoveryWriter,
    sequence: runtime.recoverySequence, base_revision: runtime.revision,
    ...(provisional && {provisional: true}),
  };
  const key = writingBrowserCopyBase(runtime.docId, copy) + ":live";
  const durable = samePaper ? old.durable : readWritingBrowserCopy(key);
  const previous = samePaper ? old.copy : durable;
  const destructive = Boolean(previous && writingCopyLosesText(previous, copy));
  let checkpointAt = samePaper ? old.checkpointAt : durable?.at ?? copy.at;
  const stillDeleting = samePaper && old.destructive && old.saved;
  const checkpoint = [previous, durable].filter(Boolean).filter(
    (entry, index, source) => source.indexOf(entry) === index && !entry.provisional &&
      (provisional || destructive && !stillDeleting || copy.at - checkpointAt >= writingRecoveryCheckpointInterval));
  let canReplace = true;
  for (const entry of checkpoint) {
    if (!keepWritingBrowserCheckpoint(runtime, entry) && entry === durable) canReplace = false;
  }
  if (checkpoint.length) checkpointAt = copy.at;
  const saved = canReplace && saveWritingBrowserCopy(key, copy);
  runtime.browserRecovery = {
    docId: runtime.docId, paper: runtime.paper, content, copy, notesKey, saved, destructive, checkpointAt,
    durable: saved ? copy : durable,
  };
  if (saved && (!samePaper || checkpoint.length)) pruneWritingBrowserCopies();
  queueWritingRecoveryCopy(runtime, copy);
  updateWritingBrowserRecoveryButton(runtime);
  updateWritingRecoveryWarning(runtime);
  return copy;
}

function writingBrowserRecoveryFor(documentId) {
  if (!documentId || writingSharedDocument(documentId)) return [];
  const seen = new Set();
  return storedWritingBrowserCopies(writingBrowserRecoveryPrefix + documentId + ":").filter(({key, copy}) => {
    const identity = copy.writer_id ? copy.writer_id + ":" + copy.sequence : key;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

function writingRecoveryDocument(runtime) {
  const binder = runtime.binder;
  if (!binder?.bookOverviewId) return isWritingRecoveryDraft(runtime) ? runtime.docId : "";
  const book = binder.contents.booksById.get(binder.bookOverviewId);
  if (!book || book.shared) return "";
  const identity = binder.activeBookBody?.dataset.bookSection;
  const section = book.sections.find(row => row.id === identity && row.available);
  return runtime.recoveryChapters?.[section?.document_id] ? section.document_id : "";
}

function updateWritingBrowserRecoveryButton(runtime) {
  const button = runtime.root?.querySelector?.('[data-action="browser-recovery-copy"]');
  if (!button) return;
  const docId = writingRecoveryDocument(runtime);
  const current = runtime.browserRecovery?.docId === docId ? runtime.browserRecovery : runtime.chapterRecovery?.get(docId)?.browserRecovery;
  button.hidden = !(docId && (current?.saved || writingBrowserRecoveryFor(docId).length));
}

function writingRecoveryCopyText(copy) {
  const notes = Array.isArray(copy.footnotes) && copy.footnotes.length
    ? "\n\nFootnote notes\n" + copy.footnotes.join("\n") : "";
  return copy.text + notes || copy.title;
}

function selectWritingBrowserCopy(runtime, index) {
  const copy = runtime.browserRecoveryVersions?.[index]?.copy;
  if (!copy) return;
  runtime.clipboardField.value = writingRecoveryCopyText(copy);
  runtime.clipboardField.focus();
  runtime.clipboardField.select();
}

function openWritingBrowserRecovery(runtime) {
  const rows = writingBrowserRecoveryFor(writingRecoveryDocument(runtime));
  if (!rows.length || runtime.clipboardDialog.open) return;
  runtime.browserRecoveryVersions = rows;
  showClipboardDialog(runtime, null, "recovery-copy", writingRecoveryCopyText(rows[0].copy));
  const dialog = runtime.clipboardDialog;
  dialog.querySelector("[data-clipboard-title]").textContent = "Browser recovery copies";
  const picker = dialog.querySelector("[data-browser-recovery-versions]");
  picker.replaceChildren(...rows.map(({copy}, index) => {
    const option = element("option", new Date(copy.at).toLocaleString() + " · " + copy.title);
    option.value = String(index);
    return option;
  }));
  picker.parentElement.hidden = rows.length < 2;
}

function updateWritingRecoveryWarning(runtime) {
  const host = runtime.recoveryHost || runtime;
  const warning = host.root?.querySelector?.("[data-recovery-warning]");
  if (!warning) return;
  const docId = writingRecoveryDocument(host);
  const active = host.binder?.bookOverviewId ? host.chapterRecovery?.get(docId) : host;
  const browser = active?.browserRecovery;
  const transport = active?.recoveryTransport;
  warning.hidden = !(browser?.docId === docId && !browser.saved && transport?.highestAcknowledged !== browser.copy.sequence &&
    (!transport || transport.failures));
}

function writingRecoveryConnection(runtime, offered) {
  if (!isWritingRecoveryDraft(runtime) || typeof offered?.capability !== "string" || !offered.capability) return;
  try {
    const url = new URL(offered.url, window.location.origin);
    if (url.origin === window.location.origin && !url.username && !url.password && !url.search && !url.hash &&
        ["/__care_studio_sync/drafts/private-recovery/", "/__care_private_recovery/drafts/"]
          .some(prefix => url.pathname === prefix + encodeURIComponent(runtime.docId))) {
      return {url: url.href, capability: offered.capability};
    }
  } catch { /* Invalid recovery endpoints are ignored. */ }
}

function configureWritingRecoveryTransport(runtime, offered) {
  const old = runtime.recoveryTransport;
  const connection = writingRecoveryConnection(runtime, offered);
  if (old && (!connection || old.docId !== runtime.docId)) {
    flushWritingRecoveryTransport(old, true);
    old.detached = true;
    runtime.recoveryTransport = null;
  }
  if (!connection) return;
  const fresh = !runtime.recoveryTransport;
  const state = runtime.recoveryTransport ||= {
    runtime, docId: runtime.docId, lastAttempt: -Infinity, active: 0, failures: 0, waiting: new Map(),
  };
  state.connection = connection;
  if (fresh) {
    // The queue shares the browser's committed copy records. Reopening the
    // draft after an outage replays its own outstanding records only.
    for (const row of writingBrowserRecoveryFor(runtime.docId).reverse()) {
      queueWritingRecoveryCopy(runtime, row.copy, row.key.endsWith(":live"), false);
    }
  }
  scheduleWritingRecoveryTransport(state);
  updateWritingRecoveryWarning(runtime);
}

function scheduleWritingRecoveryTransport(state) {
  if (!state?.waiting.size || state.timer || state.active || state.detached) return;
  const interval = writingRecoveryPostInterval * 2 ** state.failures;
  const wait = Math.max(0, state.lastAttempt + interval - Date.now());
  if (!wait) flushWritingRecoveryTransport(state);
  else state.timer = setTimeout(() => flushWritingRecoveryTransport(state), wait);
}

function queueWritingRecoveryCopy(runtime, copy, live = true, schedule = true) {
  const state = runtime.recoveryTransport;
  if (!state || state.docId !== runtime.docId || copy.acknowledged || copy.provisional ||
      typeof copy.writer_id !== "string" || !Number.isSafeInteger(copy.sequence) || copy.sequence < 1 ||
      !Number.isSafeInteger(copy.base_revision) || copy.base_revision < 1) return;
  const key = copy.writer_id + (live ? ":live" : ":" + copy.sequence);
  const current = state.waiting.get(key);
  if (!current || current.sequence <= copy.sequence) state.waiting.set(key, copy);
  if (schedule) scheduleWritingRecoveryTransport(state);
}

function acknowledgeWritingRecoveryCopy(state, copy) {
  const key = writingBrowserCopyBase(state.docId, copy);
  for (const storageKey of [key + ":live", key + ":history:" + copy.sequence]) {
    const persisted = readWritingBrowserCopy(storageKey);
    if (persisted?.writer_id === copy.writer_id && persisted.sequence === copy.sequence) {
      saveWritingBrowserCopy(storageKey, {...persisted, acknowledged: true});
    }
  }
  for (const [waitingKey, candidate] of state.waiting) {
    if (candidate.writer_id === copy.writer_id && candidate.sequence === copy.sequence) state.waiting.delete(waitingKey);
  }
  if (state.runtime.browserRecovery?.copy.writer_id === copy.writer_id &&
      state.runtime.browserRecovery?.copy.sequence === copy.sequence) state.highestAcknowledged = copy.sequence;
  pruneWritingBrowserCopies();
  if (!state.detached) updateWritingRecoveryWarning(state.runtime);
}

function flushWritingRecoveryTransport(state, departing = false) {
  if (!state) return;
  clearTimeout(state.timer);
  state.timer = null;
  if (!state.waiting.size || state.detached || state.active && !departing) return;
  const ordered = [...state.waiting.entries()].sort(([, a], [, b]) => a.at - b.at || a.sequence - b.sequence);
  // Prioritise the last text the user saw on shutdown. Older pending
  // checkpoints stay queued for replay and keep their original identities.
  const [key, copy] = departing ? ordered.at(-1) : ordered[0];
  state.waiting.delete(key);
  state.active += 1;
  state.lastAttempt = Date.now();
  const {url, capability} = state.connection;
  const {title, base_revision, writer_id, sequence} = copy;
  const body = JSON.stringify({title, text: writingRecoveryCopyText(copy), base_revision, writer_id, sequence});
  const launch = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await fetch(url, {
        method: "POST", headers: {"Content-Type": "application/json", "X-Care-Recovery-Capability": capability},
        body, credentials: "same-origin", redirect: "error", signal: controller.signal,
        keepalive: departing && body.length * 3 < 60_000,
      });
      if (!response.ok || response.headers.get("X-Care-Recovery-Version") !== "1" ||
          (await response.json()).saved !== true) throw new Error("Recovery copy was not acknowledged");
      state.failures = 0;
      acknowledgeWritingRecoveryCopy(state, copy);
    } catch {
      // Retry the identical sequence only if no later editor state superseded
      // it. The local text and rich browser copies do not depend on the HTTP path.
      const later = state.waiting.get(key);
      if (!later || later.sequence <= copy.sequence) state.waiting.set(key, copy);
      state.failures = Math.min(5, state.failures + 1);
      if (!state.detached) updateWritingRecoveryWarning(state.runtime);
    } finally {
      clearTimeout(timeout);
      state.active -= 1;
      scheduleWritingRecoveryTransport(state);
    }
  };
  void launch();
}

function captureWritingChapterRecovery(runtime, book, section, body, changedBlock) {
  if (book?.shared || !section?.available || !body?.bookLoaded || !runtime.recoveryChapters?.[section.document_id]) return;
  const docId = section.document_id;
  const chapters = runtime.chapterRecovery ||= new Map();
  const chapter = chapters.get(docId) || {docId, recoveryHost: runtime};
  chapters.set(docId, chapter);
  const citations = runtime.binder.bookCitations?.get(section.id);
  chapter.paper = body;
  chapter.title = {value: runtime.binder.bookTitles.get(section.id)?.textContent.trim() || section.title};
  chapter.revision = body.bookBodyVersion ?? section.revision;
  chapter.references = citations?.references.filter(reference => !citations.removed.has(reference.id));
  chapter.footnoteNotes = citations?.editor.footnoteNotes;
  configureWritingRecoveryTransport(chapter, runtime.recoveryChapters[docId]);
  captureWritingBrowserRecovery(chapter, changedBlock, false, Boolean(runtime.binder.bookComposing));
  updateWritingBrowserRecoveryButton(runtime);
}

function closeWritingChapterRecovery(runtime) {
  for (const chapter of runtime.chapterRecovery?.values() || []) configureWritingRecoveryTransport(chapter, null);
  runtime.chapterRecovery?.clear();
}

function flushWritingRecoveryTargets(runtime, departing = false, clear = false) {
  if (clear) {
    configureWritingRecoveryTransport(runtime, null);
    closeWritingChapterRecovery(runtime);
    return;
  }
  flushWritingRecoveryTransport(runtime.recoveryTransport, departing);
  for (const chapter of runtime.chapterRecovery?.values() || []) flushWritingRecoveryTransport(chapter.recoveryTransport, departing);
}

function requestWritingRecoveryHistory(runtime) {
  if (!runtime.recoveryHistoryAvailable) return false;
  flushWritingRecoveryTargets(runtime, true);
  runtime.api.setTriggerValue("request_recovery", {document_id: writingRecoveryDocument(runtime), nonce: id()});
  return true;
}

const writingEditorMount = Symbol.for("care.studio.writing-editor.mount");
const recovery = new Map();
const privateDraftJournal = "care-private-draft-recovery-v1:";
const privateDraftSaveLimit = 2000;
const blockTags = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "ul", "ol", "hr", "table"]);
const inlineTags = new Set(["b", "strong", "i", "em", "u", "s", "strike", "br", "code", "a", "li", "del", "mark", "sub", "sup", "tbody", "thead", "tr", "td", "th"]);
const ignoredTags = new Set(["script", "style", "iframe", "object", "embed", "svg", "math", "img", "video", "audio", "form", "button"]);
const paragraphStarters = new Map([
  ["#", ["formatBlock", "h1"]],
  ["##", ["formatBlock", "h2"]],
  ["###", ["formatBlock", "h3"]],
  [">", ["formatBlock", "blockquote"]],
  ["-", ["insertUnorderedList", null]],
  ["1.", ["insertOrderedList", null]],
]);
const paragraphStyles = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre"]);
const paragraphAlignments = new Set(["left", "center", "right", "justify"]);
const inlineFootnote = "[data-writing-footnote]";
const textOf = node => node.matches?.(".paper") ? [...node.children].map(blockText).filter(Boolean).join(" ") : blockText(node);
const blockText = node => writingProseText(node).replace(/\s+/g, " ").trim();
const id = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
const writingSharedDocument = id => typeof id === "string" && /^shared-[a-f0-9]{32}$/.test(id);
const navigationActions = new Set([
  "new", "open", "open-book", "close", "reload", "studio", "reading-open", "files", "import", "export", "compile", "studio-backup",
  "peer-review-import", "open-care-reader", "remote-share", "remote-review-request", "remote-connect", "remote-send", "discovery-publish", "open-archive", "unshare",
  "history-open", "axiom-notes", "axiom-footnote", "library-full", "library-draft", "binder",
  "open-use", "compact-axiom", "studio-axiom-return", "paste-cited", "manual-footnote", "delete-footnotes", "move-footnote", "history-footnotes", "clipboard-footnotes",
]);
const preserveQueuedDraftEdits = new Set(["paste-cited", "manual-footnote", "delete-footnotes", "move-footnote"]);
const studioSourceMime = "application/x-care-studio-source";
const studioFragmentMime = "application/x-care-studio-fragment";
const writingFragmentCache = new Map();
const writingExplicitSelections = new WeakMap();
const studioReferenceSelectionLimit = 20000;
const readingHistoryKeys = [
  "care-writing-reference-history-v1", "care-studio-reference-history-v1",
  "care-studio-embedded-reference-history-v1", "care-reference-history-v1",
];
const historyKinds = new Set(["axioms", "routes", "books", "runs"]);
const writingSearchKinds = new Set(["axiom", "passage"]);
const writingSearchModes = new Set(["classic", "deep", "explore", "wild", "challenge"]);
const writingSearchSettingsKey = "care-writing-search-settings-v1";
const writingSearchTextLimit = 160000;
const shellNavigation = [
  ".st-key-care_study_home button",
  ".st-key-care_study_library button",
  ".st-key-care_study_add_book button",
  ".st-key-care_study_writing button",
  ".st-key-care_study_laterals button",
  ".st-key-care_study_dialogues button",
  ".st-key-care_study_corpuses button",
  ".st-key-care_study_numo button",
  ".st-key-care_study_store button",
  ".st-key-care_study_rooms_library button",
  ".st-key-care_study_rooms_add_book button",
  ".st-key-care_study_rooms_peer_reader button",
  ".st-key-care_study_rooms_run button",
  ".st-key-care_study_rooms_saved button",
].join(",");

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function safeHref(value) {
  if (!value) return "";
  try {
    const url = new URL(value, document.baseURI);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function safeFragment(html, preserveIds = false) {
  const template = document.createElement("template");
  template.innerHTML = html;
  function copy(source, parent, top = false) {
    if (source.nodeType === Node.TEXT_NODE) {
      parent.append(document.createTextNode(source.textContent));
      return;
    }
    const tag = source.localName;
    if (!tag || ignoredTags.has(tag) || source.hasAttribute("data-writing-footnote")) return;
    const family = safeWritingFont(source.style?.fontFamily);
    const size = safeWritingSize(source.style?.fontSize);
    const leading = typeof safeWritingLineHeight === "function" ? safeWritingLineHeight(source.style?.lineHeight) : "";
    const weight = {normal: "400", bold: "700", "400": "400", "500": "500", "600": "600", "700": "700", "800": "800", "900": "900"}[source.style?.fontWeight] || "";
    const slant = ["normal", "italic"].includes(source.style?.fontStyle) ? source.style.fontStyle : "";
    const decoration = ["none", "underline"].includes(source.style?.textDecorationLine) ? source.style.textDecorationLine : "";
    const allowed = blockTags.has(tag) || inlineTags.has(tag) || (tag === "span" && (family || size || weight || slant || decoration));
    const node = allowed ? element(tag) : document.createDocumentFragment();
    if (allowed && blockTags.has(tag) && ["left", "center", "right", "justify"].includes(source.style?.textAlign)) {
      node.style.textAlign = source.style.textAlign;
    }
    if (family && (blockTags.has(tag) || tag === "span")) node.style.fontFamily = family;
    if (size && (blockTags.has(tag) || tag === "span")) node.style.fontSize = size;
    if (leading && blockTags.has(tag)) node.style.lineHeight = leading;
    if (blockTags.has(tag) || tag === "span") {
      if (weight) node.style.fontWeight = weight;
      if (slant) node.style.fontStyle = slant;
      if (decoration) node.style.textDecorationLine = decoration;
    }
    if (preserveIds && top && blockTags.has(tag) && /^[\w-]{1,100}$/.test(source.dataset.blockId || "")) {
      node.dataset.blockId = source.dataset.blockId;
    }
    if (tag === "blockquote" && source.dataset.writingQuotation === "source") {
      node.dataset.writingQuotation = "source";
    }
    if (preserveIds && top && blockTags.has(tag) && typeof encodedWritingParagraphStyles === "function") {
      const definitions = encodedWritingParagraphStyles(source.dataset.writingStyles);
      if (definitions) node.dataset.writingStyles = definitions;
    }
    if (tag === "a") {
      const href = safeHref(source.getAttribute("href"));
      if (href) node.setAttribute("href", href);
    }
    if (tag === "ol" && /^-?[0-9]{1,8}$/.test(source.getAttribute("start") || "")) {
      node.setAttribute("start", source.getAttribute("start"));
    }
    if (tag === "td" || tag === "th") {
      for (const attribute of ["colspan", "rowspan"]) {
        const value = source.getAttribute(attribute) || "";
        if (/^[1-9][0-9]{0,2}$/.test(value)) node.setAttribute(attribute, value);
      }
    }
    const style = source.style;
    if (allowed && blockTags.has(tag) && ["left", "center", "right", "justify"].includes(style?.textAlign)) {
      node.style.textAlign = style.textAlign;
    }
    let container = node;
    if (tag === "span" || tag === "font") {
      const marks = [];
      if (!(tag === "span" && weight) && (style?.fontWeight === "bold" || Number(style?.fontWeight) >= 600)) marks.push("strong");
      if (!(tag === "span" && slant) && style?.fontStyle === "italic") marks.push("em");
      if (!(tag === "span" && decoration) && (style?.textDecorationLine || style?.textDecoration || "").includes("underline")) marks.push("u");
      if ((style?.textDecorationLine || style?.textDecoration || "").includes("line-through")) marks.push("s");
      for (const mark of marks) {
        const wrapper = element(mark);
        container.append(wrapper);
        container = wrapper;
      }
    }
    for (const child of source.childNodes) copy(child, container);
    parent.append(node);
  }
  const fragment = document.createDocumentFragment();
  for (const child of template.content.childNodes) copy(child, fragment, true);
  return fragment;
}

function selectionFor(paper) {
  const root = paper.getRootNode();
  return root.getSelection?.() || paper.ownerDocument.getSelection();
}

function rangeInPaper(paper, range) {
  return Boolean(range && paper.contains(range.startContainer) && paper.contains(range.endContainer));
}

function writingProseText(node) {
  if (!node.querySelector?.(inlineFootnote)) return node.textContent || "";
  const walker = writingProseWalker(node);
  let text = "";
  for (let child = walker.nextNode(); child; child = walker.nextNode()) text += child.data;
  return text;
}

function writingProseRange(range) {
  const text = range.toString();
  if (!text) return "";
  const ancestor = range.commonAncestorContainer;
  if (!ancestor?.querySelector?.(inlineFootnote) && !ancestor?.closest?.(inlineFootnote) &&
      !ancestor?.parentElement?.closest(inlineFootnote)) return text;
  return writingProseText(writingWholeFootnotes(range).cloneContents());
}

function writingProseWalker(node) {
  return node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
    acceptNode: text => text.parentElement?.closest(inlineFootnote)
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
}

function writingSelectionRange(paper) {
  const selection = selectionFor(paper);
  if (!selection) return null;
  const range = selection.rangeCount ? selection.getRangeAt(0) : null;
  if (rangeInPaper(paper, range)) return range;
  // WebKit may retarget the selection to the shadow host.
  const composed = selection.getComposedRanges?.({shadowRoots: [paper.getRootNode()]})?.[0];
  if (!rangeInPaper(paper, composed)) {
    const explicit = writingExplicitSelections.get(paper);
    const active = paper.getRootNode().activeElement || paper.ownerDocument.activeElement;
    if (!explicit || !paper.isConnected || explicit.range.collapsed || selection !== explicit.selection || selection.isCollapsed !== false ||
        !paper.contains(active) || !rangeInPaper(paper, explicit.range) ||
        ["anchorNode", "anchorOffset", "focusNode", "focusOffset"].some(key => selection[key] !== explicit[key]) ||
        selection.toString() !== explicit.text) {
      writingExplicitSelections.delete(paper);
      return null;
    }
    return explicit.range.cloneRange();
  }
  const result = document.createRange();
  result.setStart(composed.startContainer, composed.startOffset);
  result.setEnd(composed.endContainer, composed.endOffset);
  return result;
}

function topBlock(paper, node) {
  if (!node) return null;
  let block = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  while (block && block !== paper && block.parentNode !== paper) block = block.parentElement;
  return block?.parentNode === paper ? block : null;
}

function normalizeBlocks(paper, prior = new Map()) {
  let paragraph = null;
  for (const child of [...paper.childNodes]) {
    if (child.matches?.(a4Break)) {
      child.remove();
      continue;
    }
    if (child.nodeType === Node.ELEMENT_NODE && blockTags.has(child.localName)) {
      paragraph = null;
      continue;
    }
    if (!paragraph) {
      paragraph = element("p");
      paper.insertBefore(paragraph, child);
    }
    paragraph.append(child);
  }
  if (!paper.firstElementChild) {
    const empty = element("p");
    empty.append(element("br"));
    paper.append(empty);
  }
  const blocks = [...paper.children];
  const assigned = new Map();
  for (const block of blocks) {
    const key = block.dataset.blockId;
    if (!key) continue;
    const duplicate = assigned.get(key);
    if (!duplicate) {
      assigned.set(key, block);
    } else if (prior.get(key) === blockText(block) && prior.get(key) !== blockText(duplicate)) {
      delete duplicate.dataset.blockId;
      assigned.set(key, block);
    } else {
      delete block.dataset.blockId;
    }
  }
  const unassignedByText = new Map();
  for (const [key, text] of prior) {
    if (!text || assigned.has(key)) continue;
    const keys = unassignedByText.get(text) || [];
    keys.push(key);
    unassignedByText.set(text, keys);
  }
  for (const block of blocks) {
    if (!block.dataset.blockId) {
      const matches = unassignedByText.get(blockText(block)) || [];
      block.dataset.blockId = matches.length === 1 ? matches.pop() : id();
    }
  }
}

function cleanWritingCaptureBlock(block) {
  if (block.matches(a4PageStart)) clearWritingA4Start(block);
  stripWritingA4Layout(block);
  for (const marker of block.querySelectorAll("[data-writing-footnote]")) marker.remove();
  block.classList.remove("jump-highlight", "writing-a4-citation");
  if (!block.className) block.removeAttribute("class");
  return block;
}

function captureWritingTextEdit(runtime, block, previous) {
  const cached = runtime.authoredCapture;
  // Only the native input path, after verifying characterData-only mutations,
  // may reuse neighbouring paragraphs. Any other invalidation uses a complete
  // capture, including formatting, composition, paste, footnotes and undo.
  if (!previous || cached?.snapshot !== previous || cached.document !== runtime.docId ||
      cached.paper !== runtime.paper || block.parentNode !== runtime.paper ||
      cached.parts.length !== runtime.paper.childElementCount || !cached.positions.has(block)) return;
  const clone = cleanWritingCaptureBlock(block.cloneNode(true));
  cached.parts[cached.positions.get(block)] = clone.outerHTML;
  runtime.snapshot = {title: runtime.title.value, html: cached.parts.join("")};
  if (runtime.footnoteNotes?.size) runtime.snapshot.footnote_notes = Object.fromEntries(runtime.footnoteNotes);
  cached.snapshot = runtime.snapshot;
}

function capture(runtime) {
  if (runtime.snapshot) return runtime.snapshot;
  if (typeof preserveWritingParagraphStyles === "function") preserveWritingParagraphStyles(runtime);
  const clone = runtime.paper.cloneNode(true);
  stripWritingA4Layout(clone);
  for (const marker of clone.querySelectorAll("[data-writing-footnote]")) marker.remove();
  for (const block of clone.children) {
    block.classList.remove("jump-highlight", "writing-a4-citation");
    if (!block.className) block.removeAttribute("class");
  }
  runtime.snapshot = {title: runtime.title.value, html: clone.innerHTML};
  if (runtime.footnoteNotes?.size) runtime.snapshot.footnote_notes = Object.fromEntries(runtime.footnoteNotes);
  const originals = [...runtime.paper.children];
  const copies = [...clone.children];
  // normalizeBlocks normally guarantees this. Retain a full-capture fallback
  // if a foreign editor introduces direct text nodes outside its paragraphs.
  runtime.authoredCapture = originals.length === copies.length && clone.childNodes.length === copies.length ? {
    paper: runtime.paper, document: runtime.docId, snapshot: runtime.snapshot,
    positions: new Map(originals.map((block, index) => [block, index])),
    parts: copies.map(block => block.outerHTML),
  } : null;
  return runtime.snapshot;
}

const same = (a, b) => a?.title === b?.title && a?.html === b?.html &&
  JSON.stringify(a?.footnote_notes || {}) === JSON.stringify(b?.footnote_notes || {});

function removePrivateDraftJournal(entry) {
  if (!entry) return;
  try {
    // A different editor can still be writing this draft in another window.
    if (localStorage.getItem(entry.key) === entry.value) localStorage.removeItem(entry.key);
  } catch { /* The draft still has its ordinary database save. */ }
}

function clearPrivateDraftJournal(runtime) {
  removePrivateDraftJournal(runtime.recoveryWrite);
  removePrivateDraftJournal(runtime.recoveryOrigin);
  runtime.recoveryWrite = null;
  runtime.recoveryOrigin = null;
}

function writePrivateDraftJournal(runtime, snapshot) {
  const inFlight = runtime.pending?.type === "save" ? runtime.pending.snapshot : null;
  const sent = inFlight && !same(snapshot, inFlight) ? inFlight : null;
  if (same(snapshot, runtime.base) && !sent) return;
  const previous = runtime.recoveryWrite;
  const revision = runtime.revision;
  if (previous?.document === runtime.docId && previous.snapshot === snapshot &&
      previous.sent === sent && previous.revision === revision) return;
  try {
    runtime.recoveryWriter ||= id();
    const key = privateDraftJournal + runtime.docId + ":" + runtime.recoveryWriter;
    const value = JSON.stringify({revision, snapshot, sent, at: Date.now()});
    localStorage.setItem(key, value);
    runtime.recoveryWrite = {key, value, document: runtime.docId, snapshot, sent, revision};
  } catch { /* Continue database autosaving if device storage is unavailable. */ }
}

function savedPrivateDraftMatches(snapshot, saved, references) {
  if (typeof snapshot?.html !== "string" || typeof snapshot.title !== "string") return false;
  if ((snapshot.title.trim() || "Untitled") !== saved.title) return false;
  if (snapshot.html !== saved.html) {
    const body = element("div");
    body.append(safeFragment(snapshot.html, true));
    if (body.innerHTML !== saved.html) return false;
  }
  return Object.entries(snapshot.footnote_notes || {}).every(([identity, note]) =>
    references.some(reference => reference.id === identity && (reference.note || "") === note));
}

function readPrivateDraftJournal(runtime, references) {
  if (!runtime.docId) return null;
  const prefix = privateDraftJournal + runtime.docId + ":";
  let newest = null;
  try {
    const keys = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(prefix)) continue;
      const value = localStorage.getItem(key);
      let entry;
      try { entry = JSON.parse(value); }
      catch { continue; }
      if (!Number.isInteger(entry?.revision) || !Number.isFinite(entry.at) ||
          typeof entry.snapshot?.title !== "string" || typeof entry.snapshot.html !== "string") continue;
      const record = {...entry, key, value};
      if (savedPrivateDraftMatches(entry.snapshot, runtime.base, references)) {
        removePrivateDraftJournal(record);
      } else if (!newest || newest.at < entry.at) newest = record;
    }
  } catch { /* A private draft can open without a device journal. */ }
  return newest;
}

function storeRecovery(runtime) {
  if (!runtime.docId) return;
  if (writingSharedDocument(runtime.docId)) {
    if (runtime.collaboration) journalWritingShared(runtime.collaboration);
    return;
  }
  const snapshot = capture(runtime);
  if (same(snapshot, runtime.base) && !runtime.pending) {
    recovery.delete(runtime.docId);
    clearPrivateDraftJournal(runtime);
    return;
  }
  writePrivateDraftJournal(runtime, snapshot);
  recovery.delete(runtime.docId);
  recovery.set(runtime.docId, {
    snapshot, base: runtime.base, revision: runtime.revision, pending: runtime.pending, error: runtime.error,
    retryableDraftError: runtime.retryableDraftError,
    clipboardEdit: runtime.clipboardEdit, manualFootnoteEdit: runtime.manualFootnoteEdit,
    journal: runtime.recoveryWrite || runtime.recoveryOrigin,
  });
  while (recovery.size > 10) recovery.delete(recovery.keys().next().value);
}

function status(runtime, message, error = false) {
  runtime.status.textContent = message;
  runtime.status.toggleAttribute("data-error", error);
  runtime.emptyStatus.textContent = error ? message : "";
  runtime.root.querySelector('[data-action="reload"]').hidden = !(error && runtime.docId && !writingSharedDocument(runtime.docId));
}

function setNavigationLock(runtime, locked) {
  const bookOpen = Boolean(runtime.binder?.bookOverviewId);
  const readOnly = locked || (!bookOpen && writingSharedDocument(runtime.docId) && !writingCollaborationEditable(runtime));
  runtime.title.readOnly = readOnly;
  runtime.paper.contentEditable = !readOnly && runtime.docId ? "true" : "false";
  if (runtime.navigationLocked !== locked || runtime.editorReadOnly !== readOnly) {
    runtime.navigationLocked = locked;
    runtime.editorReadOnly = readOnly;
    for (const field of runtime.root.querySelectorAll("[data-footnote-note]")) setFootnoteNoteEditable(field, !readOnly);
  }
  runtime.select.disabled = locked;
  for (const button of runtime.root.querySelectorAll(
    '[data-action="new"],[data-action="close"],[data-action="studio"],[data-action="compact-axiom"],[data-action="studio-axiom-return"],[data-command]'
  )) {
    button.disabled = locked || Boolean(button.dataset.command && readOnly);
  }
  runtime.format.disabled = readOnly;
  if (runtime.formatLauncher) runtime.formatLauncher.disabled = readOnly;
  const manualNote = runtime.root.querySelector('[data-action="manual-footnote"]');
  if (manualNote) {
    manualNote.disabled = readOnly || bookOpen || writingSharedDocument(runtime.docId);
    manualNote.title = bookOpen ? "Footnotes are available in a chapter’s Studio draft" :
      writingSharedDocument(runtime.docId) ? "Insert footnotes in a private Studio draft" : "Insert footnote";
  }
  for (const field of [runtime.alignment, runtime.fontFamily, runtime.fontSize, runtime.lineSpacing]) if (field) field.disabled = readOnly;
  if (runtime.lineSpacing && !writingLineSpacingAvailable(runtime)) runtime.lineSpacing.disabled = true;
  lockWritingBinder(runtime, locked);
  if (!runtime.binder?.bookOverviewId && typeof paintWritingParagraphStyleMenu === "function") paintWritingParagraphStyleMenu(runtime);
}

function writingActionLocksNavigation(type, extra = {}) {
  return navigationActions.has(type) &&
    !(type === "binder" && ["book-save", "book-preview"].includes(extra?.operation));
}

// Streamlit's one-shot JSON triggers can be lost across overlapping reruns.
// Retry once per navigation request, only while this exact save still needs an ack.
function retryWritingNavigationSave(runtime) {
  const pending = runtime.pending;
  if (!pending?.savePacket || runtime.navigationSaveRetryTimer ||
      !(runtime.externalNavigation || runtime.binder?.bookTabNavigation)) return;
  const delay = Math.max(0, pending.sentAt + 8000 - Date.now());
  runtime.navigationSaveRetryTimer = setTimeout(() => {
    runtime.navigationSaveRetryTimer = 0;
    if (runtime.pending !== pending || !runtime.root.isConnected ||
        !(runtime.externalNavigation || runtime.binder?.bookTabNavigation)) return;
    const packet = JSON.parse(pending.savePacket);
    if (runtime.docId !== packet.document_id || (packet.book_id && runtime.binder?.bookOverviewId !== packet.book_id)) return;
    pending.sentAt = Date.now();
    runtime.api.setTriggerValue("action", packet);
  }, delay);
}

function send(runtime, type, extra = {}, authoredSnapshot = null, sharedFlushed = false) {
  const bookmark = type === "axiom-bookmark";
  const studioBackup = type === "studio-backup";
  const archiveOnly = studioBackup && (Boolean(extra.book_id) || writingSharedDocument(runtime.docId));
  const remoteBook = studioBackup && runtime.binder?.contents?.booksById.get(extra.book_id)?.shared;
  const bookWrite = type === "binder" && (["book-save", "book-preview", "book-outline"].includes(extra.operation)
    || extra.book_manuscript === true);
  const bookSearch = ["scan", "scan-deeper", "scan-poll"].includes(type) && Boolean(extra.studio_book_id);
  const bookCitation = ["link", "read", "history-read", "reading-open", "axiom-footnote", "axiom-notes", "paste-cited"].includes(type) && Boolean(extra.studio_book_id);
  const bookSend = ["remote-send", "discovery-publish", "open-care-reader"].includes(type) && Boolean(extra.book_id);
  if (type === "save" && runtime.binder?.bookOverviewId) {
    // Save the visible chapters without queuing a hidden-draft save behind them.
    flushBinderBook(runtime);
    return;
  }
  if (!bookmark && !bookWrite && !bookCitation && !remoteBook && typeof flushBinderBook === "function" &&
      flushBinderBook(runtime, () => send(runtime, type, extra, authoredSnapshot, sharedFlushed))) return;
  const includeDraft = !(bookWrite || bookSearch || bookCitation || bookSend || archiveOnly);
  if (includeDraft && !sharedFlushed && type !== "axiom-bookmark" && writingSharedDocument(runtime.docId) && handleWritingSharedAction(runtime, type, extra, authoredSnapshot,
    (resumedExtra = extra) => send(runtime, type, resumedExtra, authoredSnapshot, true))) return;
  if (runtime.pending) {
    const navigation = writingActionLocksNavigation(type, extra);
    if (type !== "save" && (!runtime.queued || (navigation && ["scan", "scan-deeper"].includes(runtime.queued.type)))) {
      runtime.queued = {type, extra};
      if (navigation) setNavigationLock(runtime, true);
      if (type === "close") runtime.writeBesidePanel?.setAttribute("data-care-write-beside-closing", "");
    }
    return;
  }
  // Saved readings belong to the Library, not to the draft below the results.
  // In Book view there may not be a single-draft editor to capture at all.
  if (bookmark) {
    const nonce = id();
    runtime.pending = {type, nonce, snapshot: runtime.base, extra};
    runtime.api.setTriggerValue("action", {type, nonce, ...extra});
    return;
  }
  if (!runtime.docId && !bookSearch && !bookCitation && !bookSend && !["new", "open", "open-book", "close", "files", "import", "compile", "studio-backup", "peer-review-import", "open-care-reader", "remote-connect", "open-archive", "unshare", "binder", "history-open", "history-load",
    "library-close", "library-full", "library-draft", "open-use", "compact-axiom"].includes(type)) return;
  if (type === "scan-poll") {
    const nonce = id();
    runtime.pending = {type, nonce, snapshot: runtime.base, extra};
    runtime.api.setTriggerValue("action", {type, nonce, document_id: runtime.docId, ...extra});
    return;
  }
  clearTimeout(runtime.saveTimer);
  runtime.saveTimer = 0;
  runtime.saveQueuedAt = null;
  const snapshot = includeDraft ? authoredSnapshot || (runtime.docId ? capture(runtime) : {title: "", html: ""}) : {title: "", html: ""};
  if (includeDraft && !same(snapshot, runtime.base) &&
      (authoredSnapshot && type !== "history-footnotes" || type === "paste-cited") &&
      typeof captureWritingBrowserRecovery === "function") captureWritingBrowserRecovery(runtime);
  const positions = includeDraft && runtime.docId && runtime.references?.length && type !== "history-footnotes" &&
    !Object.hasOwn(extra, "footnote_positions") ? footnotePositions(runtime, extra.reference_id) : null;
  const movedFootnotes = positions && Object.keys(positions).length > 0;
  if (type === "save" && same(snapshot, runtime.base) && !movedFootnotes && !runtime.error) {
    status(runtime, "Saved privately");
    return;
  }
  const nonce = id();
  runtime.pending = {type, nonce, snapshot, extra};
  if (type === "close") runtime.writeBesidePanel?.setAttribute("data-care-write-beside-closing", "");
  runtime.error = "";
  const navigation = writingActionLocksNavigation(type, extra);
  if (navigation) {
    clearTimeout(runtime.scanTimer);
    setNavigationLock(runtime, true);
  }
  const searchStatus = extra.search_kind === "passage" ? "Finding passages…" : "Finding axioms…";
  status(runtime, ["scan", "scan-deeper"].includes(type) ? searchStatus : type === "read" ? "Opening reading…" :
    type === "review-draft" ? "Preparing review…" : type === "review-poll" ? "Checking review…" :
      studioBackup ? "Backing up Studio…" : "Saving…");
  if (includeDraft) storeRecovery(runtime);
  const packet = {
    type, nonce, document_id: archiveOnly ? "" : runtime.docId, revision: runtime.revision, ...snapshot, ...extra,
    ...(["export", "compile"].includes(type) ? {footnote_mode: runtime.footnotes?.dataset.mode} : {}),
    ...(movedFootnotes ? {footnote_positions: positions} : {}),
  };
  const savingBook = type === "binder" && extra.operation === "book-save" &&
    runtime.binder?.contents?.booksById.get(extra.book_id);
  if (runtime.privateSaveRedelivery && (type === "save" && !writingSharedDocument(runtime.docId) || savingBook && !savingBook.shared)) {
    runtime.pending.savePacket = JSON.stringify(packet);
    runtime.pending.sentAt = Date.now();
    retryWritingNavigationSave(runtime);
  }
  runtime.api.setTriggerValue("action", packet);
}

function requestStudioBackup(runtime) {
  if (runtime.pending?.type === "studio-backup" || runtime.queued?.type === "studio-backup") return;
  const binder = runtime.binder;
  const book = binder?.contents?.booksById.get(binder.bookOverviewId);
  if (runtime.composing || runtime.composingFootnote || binder?.bookComposing) {
    status(runtime, "Finish the current text input before backing up Studio.", true);
    return;
  }
  const run = () => send(runtime, "studio-backup", book ? {book_id: book.id} : {});
  if (!book || book.shared || !holdBinderBookNavigation(runtime, run)) run();
}

function scheduleSave(runtime, delay = 650) {
  if (runtime.bookCitationOwner) {
    markBinderBookChanged(runtime.bookCitationOwner, runtime.paper);
    return;
  }
  if (writingSharedDocument(runtime.docId)) {
    const state = runtime.collaboration;
    if (state && !state.conflict && writingSharedDirty(state)) queueWritingShared(state, Math.min(delay, writingSharedSave));
    return;
  }
  clearTimeout(runtime.saveTimer);
  runtime.saveTimer = 0;
  if (!runtime.docId || runtime.error || runtime.composing || runtime.composingFootnote) return;
  const now = Date.now();
  runtime.saveQueuedAt ??= now;
  if (runtime.pending) return;
  const wait = Math.max(0, Math.min(delay, privateDraftSaveLimit - (now - runtime.saveQueuedAt)));
  runtime.saveTimer = setTimeout(() => {
    runtime.saveTimer = 0;
    send(runtime, "save");
  }, wait);
}

function holdNavigation(runtime, resume, closingTab = false) {
  if (!runtime.root.isConnected) return false;
  // A search status poll hasn't changed the draft. A late reply is ignored
  // by nonce, so it needn't keep a tab waiting or delay its final autosave.
  if (runtime.pending?.type === "scan-poll" && !runtime.queued) runtime.pending = null;
  if (runtime.binder?.bookOverviewId) {
    const held = holdBinderBookNavigation(runtime, resume);
    if (held) retryWritingNavigationSave(runtime);
    return held;
  }
  if (!runtime.docId) return false;
  if (!closingTab && runtime.compact && !runtime.writingClipboardRequest && writingSharedDocument(runtime.docId)) return false;
  if (runtime.pending?.type === "close" || runtime.queued?.type === "close") return false;
  if (runtime.collaboration) return deferWritingShared(runtime.collaboration, () => {
    if (typeof scheduleWritingModeLayout === "function") scheduleWritingModeLayout(window, resume);
    else requestAnimationFrame(resume);
  }, true, {leavingTab: true});
  if (!runtime.pending && same(capture(runtime), runtime.base)) return false;
  if (runtime.externalNavigation) {
    retryWritingNavigationSave(runtime);
    return true;
  }
  if (runtime.error) {
    if (!runtime.retryableDraftError) {
      status(runtime, runtime.error, true);
      return true;
    }
    // A fresh tab click retries the current prose at its original revision.
    // A failed attempt never navigates on its own.
    runtime.error = "";
    runtime.retryableDraftError = false;
  }
  runtime.externalNavigation = resume;
  if (!preserveQueuedDraftEdits.has(runtime.queued?.type)) runtime.queued = null;
  finishNavigation(runtime);
  retryWritingNavigationSave(runtime);
  return true;
}

function finishNavigation(runtime) {
  const resume = runtime.externalNavigation;
  if (!resume || runtime.pending) return;
  if (runtime.error) {
    runtime.externalNavigation = null;
    return;
  }
  if (preserveQueuedDraftEdits.has(runtime.queued?.type)) {
    const {type, extra} = runtime.queued;
    runtime.queued = null;
    send(runtime, type, extra);
    return;
  }
  if (!same(capture(runtime), runtime.base)) {
    send(runtime, "save");
    setNavigationLock(runtime, true);
    return;
  }
  runtime.externalNavigation = null;
  if (typeof scheduleWritingModeLayout === "function") scheduleWritingModeLayout(window, resume);
  else requestAnimationFrame(resume);
}

function onAck(runtime, ack, incoming) {
  if (!ack?.nonce || ack.nonce !== runtime.pending?.nonce) return false;
  clearTimeout(runtime.navigationSaveRetryTimer);
  runtime.navigationSaveRetryTimer = 0;
  const {type, snapshot, extra} = runtime.pending;
  if (type === "open-care-reader" && (ack.error || ack.binder_error) && typeof cancelWritingModeTransition === "function") {
    cancelWritingModeTransition(window);
  }
  runtime.acknowledgedType = type;
  if (type === "paste-cited" && extra?.studio_book_id && typeof acknowledgeBinderBookQuotePaste === "function") {
    acknowledgeBinderBookQuotePaste(runtime, ack);
  }
  runtime.pending = null;
  setNavigationLock(runtime, false);
  if (type === "binder" && extra?.operation === "book-outline" && (ack.error || ack.binder_error) &&
      typeof finishBinderBookOutline === "function") finishBinderBookOutline(runtime, null);
  if (type === "axiom-bookmark") {
    if (runtime.bookmarkStatus) {
      runtime.bookmarkStatus.textContent = ack.bookmark_error || ack.bookmark_notice || ack.error || "";
      runtime.bookmarkStatus.toggleAttribute("data-error", Boolean(ack.bookmark_error || ack.error));
    }
    if (!ack.bookmark_error && !ack.error && typeof ack.bookmark_id === "string") {
      runtime.savedAxiomIds ||= new Set();
      if (ack.bookmark_active === true) runtime.savedAxiomIds.add(ack.bookmark_id);
      else if (ack.bookmark_active === false) runtime.savedAxiomIds.delete(ack.bookmark_id);
    }
    syncResultBookmarks(runtime);
    return false;
  }
  // A progress poll never writes the draft. Its acknowledgement must not
  // declare text typed while it was in flight to have been saved.
  if (type === "scan-poll") return false;
  runtime.retryableDraftError = false;
  if (type === "studio-backup" && (extra?.book_id || writingSharedDocument(runtime.docId))) {
    if (ack.error) runtime.queued = null;
    status(runtime, ack.error || "Studio backup saved", Boolean(ack.error));
    return false;
  }
  if (["remote-send", "discovery-publish", "open-care-reader"].includes(type) && extra?.book_id) {
    runtime.error = String(ack.error || ack.binder_error || "");
    if (runtime.error) status(runtime, runtime.error, true);
    return false;
  }
  if (["scan", "scan-deeper"].includes(type) && extra?.studio_book_id) {
    runtime.error = String(ack.error || "");
    if (runtime.error) status(runtime, runtime.error, true);
    return false;
  }
  if (["link", "read", "history-read", "reading-open", "axiom-footnote", "axiom-notes", "paste-cited"].includes(type) && extra?.studio_book_id) {
    runtime.error = String(ack.error || "");
    status(runtime, runtime.error || (type === "paste-cited" ? "Quotation linked to chapter" : type === "link" ? "Linked to chapter" : "Opened chapter reference"), Boolean(runtime.error));
    return false;
  }
  if (type === "binder" && (["book-save", "book-preview", "book-outline"].includes(extra?.operation)
      || extra?.book_manuscript === true)) {
    // These mutations carry their own chapter revisions. Leave the single
    // draft's base untouched; its incoming saved body is reconciled below.
    runtime.error = String(ack.error || "");
    if (runtime.error) status(runtime, runtime.error, true);
    return false;
  }
  if (type === "delete-footnotes") {
    runtime.removingFootnotes = null;
    acknowledgeWritingFootnoteDeletion(runtime, !ack.error);
  }
  if (type === "history-footnotes") {
    acknowledgeWritingFootnoteHistory(runtime, ack, snapshot);
    if (!ack.error && typeof captureWritingBrowserRecovery === "function") captureWritingBrowserRecovery(runtime);
  }
  if (type === "clipboard-footnotes") acknowledgeWritingClipboard(runtime, ack);
  if (type === "paste-cited" && runtime.sourceQuoteEdit) {
    const edit = runtime.sourceQuoteEdit;
    runtime.sourceQuoteEdit = null;
    if (ack.error || ack.citation_error || !ack.citation_reference_id) {
      runtime.pastedFootnoteCaret = null;
      restoreWritingClipboard(runtime, edit.before);
    } else recordWritingClipboardEdit(runtime, edit.before, edit.after, {added: [ack.citation_reference_id]});
  }
  if (type === "manual-footnote") acknowledgeManualFootnote(runtime, ack);
  if (type === "axiom-footnote") restoreOpenedFootnoteFocus(runtime, extra?.reference_id, !ack.error);
  if ((type === "delete-footnotes" && !extra?.keep_printed_focus) || type === "move-footnote") {
    const {docId, range} = runtime;
    requestAnimationFrame(() => {
      if (!runtime.pending && runtime.docId === docId && runtime.root.isConnected && rangeInPaper(runtime.paper, range)) {
        restoreSelection(runtime, range);
      }
    });
  }
  if (["read", "history-read"].includes(type)) runtime.readingError = String(ack.error || "");
  if (ack.error) {
    if (runtime.queued?.type === "delete-footnotes") acknowledgeWritingFootnoteDeletion(runtime, false);
    if (type === "close" || runtime.queued?.type === "close") {
      runtime.writeBesidePanel?.removeAttribute("data-care-write-beside-closing");
    }
    runtime.queued = null;
    runtime.removingFootnotes = null;
    runtime.error = String(ack.error);
    runtime.retryableDraftError = !ack.conflict && !writingSharedDocument(runtime.docId);
    // The server may have saved the draft before a secondary action failed.
    if (ack.saved && !writingSharedDocument(runtime.docId)) {
      runtime.revision = ack.revision ?? runtime.revision;
      runtime.base = snapshot;
    }
    status(runtime, runtime.error, true);
    storeRecovery(runtime);
    return false;
  }
  runtime.error = "";
  const reloaded = type === "reload";
  if (reloaded) {
    recovery.delete(runtime.docId);
    clearPrivateDraftJournal(runtime);
    runtime.docId = "";
  } else {
    if (writingSharedDocument(runtime.docId)) {
      if (runtime.collaboration) queueWritingShared(runtime.collaboration, 0);
    } else if (type === "binder" && typeof ack.binder_title === "string") {
      if (runtime.title.value === snapshot.title) runtime.title.value = ack.binder_title;
      runtime.snapshot = null;
      runtime.base = {...snapshot, title: ack.binder_title};
    } else runtime.base = snapshot;
    if (!writingSharedDocument(runtime.docId) && String(incoming?.id || "") === runtime.docId) {
      runtime.revision = ack.revision ?? incoming.revision ?? runtime.revision;
    }
    storeRecovery(runtime);
  }
  if (!writingSharedDocument(runtime.docId) || ack.citation_error) {
    const unsaved = !writingSharedDocument(runtime.docId) && !same(capture(runtime), runtime.base);
    status(runtime, ack.citation_error || (unsaved ? "Unsaved edits" :
      type === "studio-backup" ? "Studio backup saved" : "Saved privately"), Boolean(ack.citation_error));
  }
  return reloaded;
}

function showWritingRecovery(runtime, snapshot) {
  runtime.snapshot = null;
  runtime.footnoteNotes = new Map(Object.entries(snapshot.footnote_notes || {}));
  runtime.title.value = snapshot.title;
  runtime.paper.replaceChildren(safeFragment(snapshot.html, true));
  if (typeof adoptWritingParagraphStyles === "function") adoptWritingParagraphStyles(runtime);
}

function loadDocument(runtime, doc, blockId, initialQuery, acknowledgement, references = [], {keepBinderPosition = false} = {}) {
  clearTimeout(runtime.navigationSaveRetryTimer);
  runtime.navigationSaveRetryTimer = 0;
  if (runtime.binder && runtime.docId !== String(doc?.id || "")) {
    closeBinderReading(runtime, false, {repaintBinder: !keepBinderPosition});
  }
  if (runtime.docId) storeRecovery(runtime);
  runtime.clipboardEpoch += 1;
  if (runtime.clipboardDialog.open) runtime.clipboardDialog.close();
  runtime.docId = String(doc?.id || "");
  runtime.revision = doc?.revision ?? 0;
  runtime.recoveryWrite = null;
  runtime.recoveryOrigin = null;
  if (runtime.browserRecovery) runtime.browserRecovery.content = null;
  runtime.pending = null;
  runtime.queued = null;
  runtime.clipboardEdit = null;
  runtime.sourceQuoteEdit = null;
  runtime.manualFootnoteEdit = null;
  runtime.manualFootnoteFocus = null;
  runtime.pastedFootnoteCaret = null;
  runtime.error = "";
  runtime.retryableDraftError = false;
  runtime.anchorId = "";
  runtime.range = null;
  runtime.lastScan = "";
  runtime.lastSearchScope = initialQuery ? "query" : "";
  runtime.hasSearched = Boolean(initialQuery);
  runtime.references = [];
  runtime.footnoteNotes = new Map();
  runtime.composingFootnote = false;
  runtime.removingFootnotes = null;
  runtime.footnoteSignature = null;
  runtime.readingError = "";
  runtime.root.classList.remove("has-selection");
  clearTimeout(runtime.saveTimer);
  runtime.saveTimer = 0;
  runtime.saveQueuedAt = null;
  clearTimeout(runtime.scanTimer);
  runtime.snapshot = null;
  runtime.title.value = doc?.title || "";
  runtime.paper.replaceChildren(safeFragment(doc?.html || "", true));
  normalizeBlocks(runtime.paper);
  if (typeof adoptWritingParagraphStyles === "function") adoptWritingParagraphStyles(runtime);
  runtime.base = capture(runtime);
  const savedDraft = writingSharedDocument(runtime.docId) ? null : recovery.get(runtime.docId);
  const deviceJournal = !savedDraft && !writingSharedDocument(runtime.docId) && readPrivateDraftJournal(runtime, references);
  if (savedDraft) {
    const pending = savedDraft.pending;
    const acknowledged = pending && pending.nonce === acknowledgement?.nonce;
    const savedTitle = (pending?.snapshot.title || "").trim() || "Untitled";
    const scratch = element("div");
    if (pending) scratch.append(safeFragment(pending.snapshot.html, true));
    const pendingWasSaved = pending && same({title: savedTitle, html: scratch.innerHTML}, runtime.base);
    const incomingBase = runtime.base;
    showWritingRecovery(runtime, savedDraft.snapshot);
    runtime.recoveryOrigin = savedDraft.journal;
    runtime.error = savedDraft.error;
    runtime.retryableDraftError = savedDraft.retryableDraftError;
    if (acknowledged) {
      runtime.pending = pending;
      runtime.clipboardEdit = savedDraft.clipboardEdit;
      runtime.manualFootnoteEdit = savedDraft.manualFootnoteEdit;
      runtime.base = savedDraft.base;
      runtime.revision = savedDraft.revision;
    } else if (!pendingWasSaved) {
      runtime.base = savedDraft.base;
      if (savedDraft.revision !== runtime.revision) {
        runtime.error = "This draft changed in another window. Copy your edits or reload the saved draft.";
        runtime.retryableDraftError = false;
        runtime.revision = savedDraft.revision;
      }
    } else {
      // A navigation can remove the component before the server delivers its
      // acknowledgment. Keep any typing that happened after the saved snapshot.
      runtime.base = incomingBase;
    }
  } else if (deviceJournal) {
    showWritingRecovery(runtime, deviceJournal.snapshot);
    runtime.recoveryOrigin = deviceJournal;
    const saveReachedDatabase = runtime.revision === deviceJournal.revision + 1 &&
      savedPrivateDraftMatches(deviceJournal.sent, runtime.base, references);
    if (runtime.revision !== deviceJournal.revision && !saveReachedDatabase) {
      runtime.error = "Recovered edits from this device. The saved draft has changed. Copy these edits before reloading the saved draft.";
    }
  }
  runtime.blocks = new Map([...runtime.paper.children].map(block => [block.dataset.blockId, blockText(block)]));
  runtime.query.value = initialQuery || "";
  runtime.anchorId = blockId || runtime.paper.firstElementChild?.dataset.blockId || "";
  setNavigationLock(runtime, writingActionLocksNavigation(runtime.pending?.type, runtime.pending?.extra));
  updatePaper(runtime);
  resetWritingHistory(runtime);
  if (runtime.error) status(runtime, runtime.error, true);
  else if (runtime.pending) status(runtime, "Saving…");
  else if (!same(capture(runtime), runtime.base)) {
    status(runtime, deviceJournal ? "Recovered unsaved edits" : "Unsaved edits");
    scheduleSave(runtime, 100);
  } else status(runtime, writingSharedDocument(runtime.docId) ? "Connecting to shared draft…" : "Saved privately");
}

function findBlock(runtime, blockId) {
  const {paper, blocks} = runtime;
  let index = runtime.blockElements;
  if (index?.paper === paper && index.blocks === blocks && index.count === paper.childElementCount) {
    const block = index.byId.get(blockId);
    if (block?.parentNode === paper && block.dataset.blockId === blockId) return block;
  }
  index = runtime.blockElements = {paper, blocks, count: paper.childElementCount,
    byId: new Map([...paper.children].map(block => [block.dataset.blockId, block]))};
  return index.byId.get(blockId);
}

function activeBlock(runtime) {
  return findBlock(runtime, runtime.anchorId) || runtime.paper.firstElementChild;
}

function selectedQuote(runtime, block) {
  if (rangeInPaper(runtime.paper, runtime.range) && !runtime.range.collapsed) {
    const selection = writingProseRange(runtime.range).trim();
    if (selection) return selection.slice(0, 3000);
  }
  return block ? textOf(block).slice(0, 3000) : "";
}

function blockAtBoundary(paper, node, offset, end) {
  if (node !== paper) return topBlock(paper, node);
  const child = paper.childNodes[end ? offset - 1 : offset];
  return topBlock(paper, child);
}

function offsetInBlock(block, node, offset, end = false) {
  if (!block.contains(node)) return end ? writingProseText(block).length : 0;
  const prefix = document.createRange();
  prefix.selectNodeContents(block);
  prefix.setEnd(node, offset);
  return writingProseRange(prefix).length;
}

function passageSelection(runtime, range = runtime.range, maxLength = 3000) {
  const {paper} = runtime;
  if (!rangeInPaper(paper, range) || range.collapsed) return null;
  const text = writingProseRange(range);
  if (!text.trim() || text.length > maxLength) return null;
  const start = blockAtBoundary(paper, range.startContainer, range.startOffset, false);
  const end = blockAtBoundary(paper, range.endContainer, range.endOffset, true);
  if (!start?.dataset.blockId || !end?.dataset.blockId) return null;
  return {
    blockId: start.dataset.blockId,
    selection: {
      start: offsetInBlock(start, range.startContainer, range.startOffset),
      end: offsetInBlock(end, range.endContainer, range.endOffset, true),
      end_block_id: end.dataset.blockId, text,
    },
  };
}

function rememberSelection(runtime, hasText) {
  if (runtime.binder?.bookOverviewId) {
    rememberBinderBookFormatSelection(runtime);
    if (runtime.anchor) paintAnchor(runtime);
    return;
  }
  const {paper} = runtime;
  // A native select can briefly move the browser selection as it opens.
  // Keep the manuscript range and the control's pending value during that time.
  if (runtime.formatting?.contains(paper.getRootNode().activeElement)) return;
  const range = writingSelectionRange(paper);
  if (!range) return;
  runtime.range = range.cloneRange();
  const selection = selectionFor(paper);
  runtime.rangeReversed = !range.collapsed && selection?.anchorNode === range.endContainer &&
    selection.anchorOffset === range.endOffset;
  const block = topBlock(paper, range.startContainer);
  if (block) runtime.anchorId = block.dataset.blockId;
  const paragraph = writingLogicalParagraph(paper, range.startContainer);
  const units = range.collapsed ? [paragraph] : writingParagraphUnits(paper, range);
  const tags = [...runtime.format.options].map(option => option.value);
  const tag = unit => tags.includes(unit?.localName) ? unit.localName : "p";
  const alignment = unit => unit?.style.textAlign || "left";
  const formatValue = tag(units[0]);
  const alignValue = alignment(units[0]);
  runtime.format.value = units.every(unit => tag(unit) === formatValue) ? formatValue : "";
  if (runtime.alignment) runtime.alignment.value = units.every(unit => alignment(unit) === alignValue) ? alignValue : "";
  if (typeof paintWritingLineSpacing === "function") paintWritingLineSpacing(runtime, units);
  const typography = range.collapsed ? [] : writingTextPortions(range).map(({node}) => writingTypographyAt(paper, node));
  const {font, size} = typography[0] || writingTypographyAt(paper, range.startContainer);
  if (runtime.fontFamily) runtime.fontFamily.value = typography.every(style => style.font === font) ? font : "";
  if (runtime.fontSize) {
    const sameSize = typography.every(style => style.size === size);
    runtime.fontSize.placeholder = sameSize ? "Auto" : "Mixed";
    runtime.fontSize.value = sameSize ? size : "";
  }
  for (const button of runtime.root.querySelectorAll("[data-command][aria-pressed]")) {
    const command = button.dataset.command;
    const state = writingFormatState(paper, range, command);
    button.setAttribute("aria-pressed", String(state ?? Boolean(paper.ownerDocument.queryCommandState?.(command))));
  }
  runtime.root.classList.toggle("has-selection", !range.collapsed);
  if (typeof paintWritingParagraphStyleMenu === "function") paintWritingParagraphStyleMenu(runtime);
  paintAnchor(runtime, hasText, block);
}

function restoreSelection(runtime, range = runtime.range, reversed = false) {
  const {paper} = runtime;
  paper.focus({preventScroll: true});
  const selection = selectionFor(paper);
  if (!rangeInPaper(paper, range)) {
    const activeRange = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (rangeInPaper(paper, activeRange)) return activeRange;
    range = document.createRange();
    range.selectNodeContents(activeBlock(runtime) || paper);
    range.collapse(false);
  }
  try {
    if (selection?.setBaseAndExtent) {
      const start = [range.startContainer, range.startOffset];
      const end = [range.endContainer, range.endOffset];
      selection.setBaseAndExtent(...(reversed ? [...end, ...start] : [...start, ...end]));
    } else {
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  } catch {
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  return range;
}

function paintAnchor(runtime, hasText, block) {
  if (runtime.binder?.bookOverviewId && typeof binderBookSearchContext === "function") {
    const context = binderBookSearchContext(runtime);
    const selected = context?.range && !context.range.collapsed ? binderBookScanSelection(runtime, context) : null;
    const text = selected?.selection.text.replace(/\s+/g, " ").trim() || "";
    runtime.anchor.textContent = text ? `Selected chapter passage · “${text.length > 85 ? text.slice(0, 82) + "…" : text}”` :
      context?.section ? `Current chapter · ${context.section.title}` : "Click a chapter to scan its text.";
    for (const button of runtime.root.querySelectorAll("[data-link-passage]")) button.disabled = !binderBookLinkSelection(runtime);
    if (typeof paintBinderBookReferences === "function") paintBinderBookReferences(runtime);
    const passage = runtime.root.querySelector('[data-action="scan-passage"]');
    const draft = runtime.root.querySelector('[data-action="scan-draft"]');
    let chapter = runtime.root.querySelector('[data-action="scan-chapter"]');
    if (!chapter) {
      chapter = element("button", "Scan chapter"); chapter.type = "button";
      chapter.dataset.action = "scan-chapter"; passage.after(chapter);
    }
    chapter.hidden = false; chapter.title = "Scan the chapter containing the cursor";
    draft.textContent = "Scan book"; draft.title = "Scan the saved text of every chapter in this Book";
    const ready = writingSearchReady(runtime);
    passage.disabled = !ready || !binderBookScanSelection(runtime, context);
    chapter.disabled = !ready || !binderBookScanFields(runtime, "chapter", context);
    draft.disabled = !ready || !binderBookScanFields(runtime, "book", context);
    if (typeof paintLibrarianFind === "function") paintLibrarianFind(runtime);
    return;
  }
  const chapter = runtime.root.querySelector('[data-action="scan-chapter"]');
  if (chapter) chapter.hidden = true;
  const draft = runtime.root.querySelector('[data-action="scan-draft"]');
  draft.textContent = "Scan draft"; draft.title = "Scan this draft";
  const selection = passageSelection(runtime);
  const selected = selection?.selection.text.replace(/\s+/g, " ").trim() || "";
  const preview = selected.length > 85 ? selected.slice(0, 82) + "…" : selected;
  runtime.anchor.textContent = preview ? "Selected passage · “" + preview + "”" : "Highlight the words you want to link.";
  for (const button of runtime.root.querySelectorAll("[data-link-passage]")) button.disabled = !selection;
  const ready = writingSearchReady(runtime);
  runtime.root.querySelector('[data-action="scan-passage"]').disabled = !ready || !selectedQuote(runtime, block || activeBlock(runtime));
  runtime.root.querySelector('[data-action="scan-draft"]').disabled = !ready || !(hasText ?? Boolean(textOf(runtime.paper)));
  if (typeof paintLibrarianFind === "function") paintLibrarianFind(runtime);
}

function paintWritingPaperSummary(runtime) {
  const text = textOf(runtime.paper);
  const words = text ? text.split(/\s+/).length : 0;
  runtime.count.textContent = String(words) + (words === 1 ? " word" : " words");
  runtime.paper.dataset.empty = String(!text);
  return Boolean(text);
}

function paintWritingPaperPanels(runtime) {
  if (!runtime.compact || runtime.activePane === "outline") paintOutline(runtime);
  if (runtime.draftReviewPane) paintDraftReview(runtime);
}

function updatePaper(runtime, followCaret = false, typing = false) {
  clearTimeout(runtime.paperSummaryTimer);
  paintAnchor(runtime, paintWritingPaperSummary(runtime));
  paintFootnotes(runtime);
  refreshWritingA4(runtime, false, followCaret, typing);
  paintWritingPaperPanels(runtime);
}

function markEdited(runtime, updateBlocks = false, removedFootnotes = [], backspaceCaret = null, followCaret = true,
  {typing = false, textBlock = null} = {}) {
  if (typeof captureWritingBrowserRecovery === "function") captureWritingBrowserRecovery(runtime, textBlock, !updateBlocks);
  const previous = runtime.snapshot;
  runtime.snapshot = null;
  if (textBlock) {
    captureWritingTextEdit(runtime, textBlock, previous);
    const text = blockText(textBlock);
    runtime.blocks.set(textBlock.dataset.blockId, text);
    const hasText = Boolean(text) || [...runtime.blocks.values()].some(Boolean);
    runtime.paper.dataset.empty = String(!hasText);
    rememberSelection(runtime, hasText);
    clearTimeout(runtime.paperSummaryTimer);
    runtime.paperSummaryTimer = setTimeout(() => {
      paintWritingPaperSummary(runtime);
      paintWritingPaperPanels(runtime);
    }, 180);
    refreshWritingA4(runtime, false, followCaret, true);
    rememberWritingEdit(runtime);
  } else if (updateBlocks) {
    normalizeBlocks(runtime.paper, runtime.blocks);
    runtime.blocks = new Map([...runtime.paper.children].map(block => [block.dataset.blockId, blockText(block)]));
    rememberSelection(runtime);
    updatePaper(runtime, followCaret, typing);
    if (backspaceCaret) restoreWritingBackspaceCaret(runtime, backspaceCaret);
    rememberWritingEdit(runtime, removedFootnotes);
  }
  if (writingSharedDocument(runtime.docId)) writingSharedEdited(runtime);
  else {
    storeRecovery(runtime);
    if (!runtime.error && runtime.status?.textContent !== "Unsaved edits") status(runtime, "Unsaved edits");
  }
  scheduleSave(runtime);
  if (updateBlocks && !runtime.panel.hidden && runtime.live.checked && !runtime.composing && !runtime.error) {
    clearTimeout(runtime.scanTimer);
    runtime.scanTimer = setTimeout(() => scan(runtime, "passage", true),
      ["wild", "challenge"].includes(runtime.searchMode) ? 3000 :
        runtime.searchMode === "explore" ? 2800 : runtime.searchMode === "deep" ? 2400 : 1900);
  }
}

function preferredWritingSearchSettings() {
  try {
    const value = JSON.parse(localStorage.getItem(writingSearchSettingsKey) || "null");
    return {mode: writingSearchModes.has(value?.mode) ? value.mode : "deep",
      scope: ["work", "book"].includes(value?.scope) ? value.scope : "library",
      ...(typeof value?.book_id === "string" && value.book_id.length <= 2048 && value.book_id ? {book_id: value.book_id} : {})};
  } catch {
    return {mode: "deep", scope: "library"};
  }
}

function writingSearchOptions(runtime) {
  // A mounted editor always has settings; absent settings keep older embedded callers compatible.
  if (!runtime.searchMode) return {};
  if (runtime.searchScope === "book") return {search_mode: runtime.searchMode, search_scope: "book",
    search_work_id: runtime.searchBookId || ""};
  const route = writingSearchLibraryRoute(runtime);
  const currentWork = String(route?.work || runtime.searchWorkId || "");
  const scope = runtime.searchScope === "work" && currentWork ? "work" : "library";
  return {search_mode: runtime.searchMode, search_scope: scope,
    search_work_id: scope === "work" ? currentWork : "",
    ...(scope === "work" && route ? {search_library_route: route} : {})};
}

function writingSearchLibraryRoute(runtime) {
  if (!runtime.libraryRequest || !runtime.libraryFrameRequest || runtime.libraryDock?.hidden) return null;
  const route = libraryLocation(runtime);
  return route?.work ? route : null;
}

function selectedWritingSearchBook(runtime) {
  return (runtime.searchBooks || []).find(book => book.work_id === runtime.searchBookId);
}

function writingSearchReady(runtime) {
  return runtime.searchScope !== "book" || Boolean(selectedWritingSearchBook(runtime));
}

function writingSearchBookStatus(runtime) {
  if (runtime.searchScope !== "book" || writingSearchReady(runtime)) return "";
  return runtime.searchBookId ? "The saved book is unavailable. Choose another book to search." : "Choose a book to start searching.";
}

function matchingWritingSearchSettings(runtime, progress) {
  if (typeof matchingBinderBookScan === "function" && !matchingBinderBookScan(runtime, progress)) return false;
  if (!runtime.searchMode) return true;
  if (!writingSearchReady(runtime)) return false;
  if (!progress) return !runtime.searchSettingsChanged;
  const selected = writingSearchOptions(runtime);
  return (progress.mode || "classic") === selected.search_mode &&
    (progress.scope || "library") === selected.search_scope &&
    (!["work", "book"].includes(selected.search_scope) || (progress.work_id || "") === selected.search_work_id);
}

function paintWritingSearchBooks(runtime) {
  if (!runtime.searchBookSelect) return;
  const books = runtime.searchBooks || [];
  const fold = value => String(value || "").normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();
  const filter = fold(runtime.searchBookFilter.value).trim();
  const selected = selectedWritingSearchBook(runtime);
  const words = filter.split(/\s+/).filter(Boolean);
  const matches = books.filter(book => words.every(word => fold([book.title, book.author, book.work_id].join(" ")).includes(word)));
  const signature = JSON.stringify([books, filter, runtime.searchBookId]);
  if (signature !== runtime.searchBookOptionsSignature) {
    const option = (value, label) => {
      const node = element("option", label);
      node.value = value;
      return node;
    };
    const label = book => [book.title || book.work_id, book.author].filter(Boolean).join(" — ");
    const pinned = selected && !matches.includes(selected) ? [option(selected.work_id, "Selected: " + label(selected))] : [];
    runtime.searchBookSelect.replaceChildren(option("", matches.length ? "Choose a book…" : "No matching books"),
      ...pinned, ...matches.map(book => option(book.work_id, label(book))));
    runtime.searchBookSelect.value = selected?.work_id || "";
    runtime.searchBookOptionsSignature = signature;
  }
  runtime.searchBookSelect.disabled = !books.length;
  runtime.searchBookPicker.hidden = runtime.searchScope !== "book";
  runtime.searchBookStatus.textContent = writingSearchBookStatus(runtime) ||
    (selected ? [selected.title || selected.work_id, selected.author].filter(Boolean).join(" · ") :
      `${matches.length} ${matches.length === 1 ? "book" : "books"}${filter ? " match your filter" : " available"}`);
}

function paintWritingSearchSettings(runtime) {
  if (!runtime.searchModeSelect) return;
  const options = writingSearchOptions(runtime);
  runtime.searchModeSelect.value = options.search_mode;
  runtime.searchScopeSelect.value = options.search_scope;
  const currentBook = runtime.searchScopeSelect.querySelector('[value="work"]');
  const currentWork = writingSearchLibraryRoute(runtime)?.work || runtime.searchWorkId;
  if (currentBook) currentBook.disabled = !currentWork;
  runtime.searchScopeSelect.title = currentWork ? "" : "Open a book or write beside a Library reading to search the current book.";
  const names = {deep: "Thorough", classic: "Classic", explore: "Explore", wild: "Wild connections", challenge: "Possible challenges"};
  const book = selectedWritingSearchBook(runtime);
  const scopeName = options.search_scope === "book" ? book?.title || "Choose a book" :
    options.search_scope === "work" ? "Current book" : "Whole library";
  runtime.searchSettingSummary.textContent = `${names[options.search_mode]} · ${scopeName}`;
  runtime.searchSettingHelp.textContent = {
    classic: "The original search: matches phrases and distinctive words, with wider passes on request.",
    deep: "Finds close matches to your main ideas, using the Library’s wording and relevant authors named in your text.",
    explore: "Starts with close matches, then follows vocabulary and recorded connections across the Library. Each result explains its connection.",
    wild: "Follows unlikely trails through recorded routes, Numogram correspondences and structural analogies. Draft scans keep close matches first; precise NUMO searches can lead with their recorded connections.",
    challenge: "Tests a claim against the Library. Look for counterclaims, exceptions and rival explanations, with the source wording shown beside each lead.",
  }[options.search_mode];
  paintWritingSearchBooks(runtime);
  if (runtime.searchSubmit) runtime.searchSubmit.disabled = !writingSearchReady(runtime);
}

function invalidateWritingSearch(runtime) {
  clearTimeout(runtime.scanTimer);
  clearTimeout(runtime.searchPollTimer);
  if (["scan", "scan-deeper"].includes(runtime.queued?.type)) runtime.queued = null;
  runtime.suggestions = [];
  runtime.searchProgress = null;
  runtime.hasSearched = false;
  runtime.lastScan = "";
  runtime.searchSettingsChanged = true;
}

function updateWritingSearchWork(runtime, value) {
  runtime.searchContextWorkId = String(value || "");
  const workId = String(writingSearchLibraryRoute(runtime)?.work || runtime.searchContextWorkId);
  if (runtime.searchWorkId !== workId && runtime.searchScope === "work") invalidateWritingSearch(runtime);
  runtime.searchWorkId = workId;
  paintWritingSearchSettings(runtime);
}

function updateWritingSearchBooks(runtime, values) {
  const oldSelected = selectedWritingSearchBook(runtime);
  const seen = new Set();
  runtime.searchBooks = (Array.isArray(values) ? values : []).flatMap(book => {
    const workId = String(book?.work_id || "");
    if (!workId || seen.has(workId)) return [];
    seen.add(workId);
    return [{work_id: workId, title: String(book.title || workId), author: String(book.author || "")}];
  });
  if (runtime.searchScope === "book" && Boolean(oldSelected) !== Boolean(selectedWritingSearchBook(runtime))) {
    invalidateWritingSearch(runtime);
  }
  if (runtime.searchScope === "book" && !writingSearchReady(runtime) && !runtime.searchBookAttentionShown) {
    if (runtime.searchSettingsDetails) runtime.searchSettingsDetails.open = true;
    runtime.searchBookAttentionShown = true;
  }
}

function saveWritingSearchSettings(runtime) {
  try {
    localStorage.setItem(writingSearchSettingsKey, JSON.stringify({mode: runtime.searchMode, scope: runtime.searchScope,
      ...(runtime.searchBookId ? {book_id: runtime.searchBookId} : {})}));
  } catch {
    // Search works when browser storage is unavailable.
  }
}

function chooseWritingSearchSettings(runtime) {
  const repeat = runtime.hasSearched || Boolean(runtime.query.value.trim());
  runtime.searchMode = writingSearchModes.has(runtime.searchModeSelect.value) ? runtime.searchModeSelect.value : "deep";
  runtime.searchScope = runtime.searchScopeSelect.value === "book" ? "book" :
    runtime.searchScopeSelect.value === "work" && (writingSearchLibraryRoute(runtime)?.work || runtime.searchWorkId) ? "work" : "library";
  saveWritingSearchSettings(runtime);
  invalidateWritingSearch(runtime);
  paintWritingSearchSettings(runtime);
  if (repeat && (runtime.docId || runtime.binder?.bookOverviewId) && writingSearchReady(runtime)) scan(runtime, runtime.lastSearchScope || "query");
  else paintResults(runtime);
  if (runtime.docId && runtime.paper) paintAnchor(runtime);
  paintDraftReview(runtime);
}

function chooseWritingSearchBook(runtime) {
  const identity = String(runtime.searchBookSelect.value || "");
  runtime.searchBookId = (runtime.searchBooks || []).some(book => book.work_id === identity) ? identity : "";
  saveWritingSearchSettings(runtime);
  const repeat = runtime.hasSearched || Boolean(runtime.query.value.trim());
  invalidateWritingSearch(runtime);
  paintWritingSearchSettings(runtime);
  if (repeat && (runtime.docId || runtime.binder?.bookOverviewId) && writingSearchReady(runtime)) scan(runtime, runtime.lastSearchScope || "query");
  else paintResults(runtime);
  if (runtime.docId && runtime.paper) paintAnchor(runtime);
  paintDraftReview(runtime);
}

function boundedWritingSearchText(value, limit = writingSearchTextLimit) {
  const text = String(value || "").trim();
  if (text.length <= limit) return text;
  // Preserve a spread of complete neighborhoods even for drafts beyond the scan limit.
  const sections = 17;
  const size = Math.floor((limit - (sections - 1) * 2) / sections);
  return Array.from({length: sections}, (_, index) => {
    const start = Math.floor((text.length - size) * index / (sections - 1));
    return text.slice(start, start + size);
  }).join("\n\n");
}

function writingDraftSearchText(runtime) {
  if (!runtime.searchMode || runtime.searchMode === "classic") return textOf(runtime.paper).slice(0, 12000);
  const blocks = Array.from(runtime.paper.children || [], block => blockText(block)).filter(Boolean);
  return boundedWritingSearchText(blocks.length ? blocks.join("\n\n") : textOf(runtime.paper));
}

function writingReviewText(runtime) {
  const blocks = Array.from(runtime.paper.children || [], block => blockText(block)).filter(Boolean);
  return boundedWritingSearchText(blocks.length ? blocks.join("\n\n") : textOf(runtime.paper));
}

function draftReviewWorking(review) {
  return ["pending", "queued", "running", "in_progress"].includes(review?.status);
}

function reviewWritingDraft(runtime) {
  if (runtime.binder?.bookOverviewId) return;
  if (!runtime.docId || !writingSearchReady(runtime) || draftReviewWorking(runtime.draftReview) ||
      [runtime.pending, runtime.queued].some(action => ["review-draft", "review-poll"].includes(action?.type) || navigationActions.has(action?.type))) return;
  const model = String(runtime.draftReviewModelSelect.value || "");
  if (!(runtime.reviewModels || []).some(value => value.id === model)) return;
  const query = writingReviewText(runtime);
  if (!query) return;
  send(runtime, "review-draft", {query, model, ...writingSearchOptions(runtime)});
  runtime.draftReviewPane.open = true;
  paintDraftReview(runtime);
}

function pollWritingDraftReview(runtime) {
  if (runtime.binder?.bookOverviewId) return;
  const review = runtime.draftReview;
  if (!runtime.docId || !review?.id || !draftReviewWorking(review) ||
      [runtime.pending, runtime.queued].some(action => ["review-draft", "review-poll"].includes(action?.type) || navigationActions.has(action?.type))) return;
  send(runtime, "review-poll", {review_id: review.id});
  paintDraftReview(runtime);
}

function paintDraftReviewModels(runtime, values) {
  const seen = new Set();
  const models = (Array.isArray(values) ? values : []).flatMap(model => {
    const identity = String(model?.id || "");
    if (!identity || seen.has(identity)) return [];
    seen.add(identity);
    return [{id: identity, label: String(model.label || identity)}];
  });
  runtime.reviewModels = models;
  const signature = JSON.stringify(models);
  if (signature === runtime.draftReviewModelsSignature || !runtime.draftReviewModelSelect) return;
  const selected = runtime.draftReviewModelSelect.value;
  runtime.draftReviewModelSelect.replaceChildren(...models.map(model => {
    const option = element("option", model.label);
    option.value = model.id;
    return option;
  }));
  runtime.draftReviewModelSelect.value = models.some(model => model.id === selected) ? selected : models[0]?.id || "";
  runtime.draftReviewModelsSignature = signature;
}

function paintDraftReview(runtime, incoming = runtime.draftReview) {
  if (!runtime.draftReviewPane) return;
  const bookOpen = Boolean(runtime.binder?.bookOverviewId);
  const review = bookOpen || incoming?.document_id && incoming.document_id !== runtime.docId ? null : incoming;
  runtime.draftReview = review;
  const submitting = [runtime.pending, runtime.queued].some(action => action?.type === "review-draft");
  const polling = [runtime.pending, runtime.queued].some(action => action?.type === "review-poll");
  const working = draftReviewWorking(review);
  const models = runtime.reviewModels || [];
  const ready = writingSearchReady(runtime);
  const findings = Array.isArray(review?.findings) ? review.findings :
    Array.isArray(review?.report?.findings) ? review.report.findings : [];
  const dirty = review && runtime.base ? !same(capture(runtime), runtime.base) : false;
  const stale = Boolean(review?.stale || dirty || (review?.revision != null && review.revision !== runtime.revision));
  const hasText = runtime.paper ? Boolean(textOf(runtime.paper)) : Boolean(runtime.docId);
  runtime.draftReviewButton.disabled = bookOpen || !runtime.docId || !hasText || !models.length || !ready || submitting || working || polling;
  runtime.draftReviewModelSelect.disabled = bookOpen || submitting || working;
  runtime.draftReviewPollButton.hidden = !working || !review?.id;
  runtime.draftReviewPollButton.disabled = submitting || polling;
  runtime.draftReviewStatus.dataset.error = String(Boolean(review?.error));
  runtime.draftReviewStatus.textContent = bookOpen ? "Open a chapter in Studio to request a model review." :
    submitting ? "Preparing the draft and local reading shortlist…" :
    polling ? "Checking review progress…" : review?.error ? String(review.error) :
      working ? "The model is reviewing this saved draft. Check progress when you are ready." :
        !models.length ? "No review model is available in the Library settings." :
          !ready ? writingSearchBookStatus(runtime) : review ?
            findings.length ? "Reading leads from the review" : "The review returned no supported reading leads." : "";
  runtime.draftReviewRevision.hidden = !review;
  runtime.draftReviewRevision.dataset.stale = String(stale);
  runtime.draftReviewRevision.textContent = review ?
    `Saved revision ${review.revision ?? "—"} · ${review.model || "Review model"}${stale ? ". The draft has changed since this review; request a fresh review for the current text." : ""}${review.report?.draft_sampled ? " This long-draft review used excerpts distributed across the text." : ""}` : "";
  const signature = JSON.stringify([review?.id, findings]);
  if (signature === runtime.draftReviewFindingsSignature) return;
  runtime.draftReviewFindingsSignature = signature;
  const labels = {support: "Possible support", challenge: "Possible challenge", gap: "Possible gap",
    complicates: "Possible qualification", analogy: "Possible analogy", unclear: "Uncertain connection",
    supports: "Possible support", challenges: "Possible challenge", contradicts: "Possible challenge"};
  const cards = findings.map(finding => {
    const card = element("article", undefined, "draft-review-finding");
    card.append(element("span", labels[finding.relation] || "Reading lead", "eyebrow"));
    const quote = (label, value) => {
      if (!value) return;
      card.append(element("span", label, "draft-review-quote-label"), element("blockquote", String(value)));
    };
    quote("In your draft", finding.draft_quote);
    const target = finding.target;
    if (target) {
      card.append(element("strong", target.title || target.label || target.item_id || "Library reading"));
      const location = [target.work_title, target.item_id].filter(Boolean).join(" · ");
      if (location) card.append(element("span", location, "draft-review-quote-label"));
    }
    quote(target ? target.kind === "passage" ? "Original source passage" : "CARE analysis" : "Library evidence", finding.source_quote);
    if (finding.explanation) card.append(element("p", String(finding.explanation)));
    if (target?.target_key) {
      const actions = element("div", undefined, "result-actions");
      actions.append(readingButton(runtime, target));
      card.append(actions);
    }
    return card;
  });
  runtime.draftReviewFindings.replaceChildren(...cards);
}

function scan(runtime, scope, live = false) {
  if (runtime.binder?.bookOverviewId && typeof scanBinderBook === "function") {
    if (!writingSearchReady(runtime)) { paintResults(runtime); return; }
    return scanBinderBook(runtime, scope === "document" ? "book" : scope, live);
  }
  if (!runtime.docId) return;
  if (runtime.searchMode) updateWritingSearchWork(runtime, runtime.searchContextWorkId ?? runtime.searchWorkId);
  if (!writingSearchReady(runtime)) { paintResults(runtime); return; }
  const block = activeBlock(runtime);
  let query = runtime.query.value.trim();
  if (scope === "passage") query = selectedQuote(runtime, block);
  if (scope === "document") query = writingDraftSearchText(runtime);
  if (!query || (live && query.length < 48)) return;
  const blockId = block?.dataset.blockId || "";
  const kind = runtime.searchKind;
  const settings = writingSearchOptions(runtime);
  const signature = JSON.stringify([kind, scope, blockId, settings, query]);
  if (live && (signature === runtime.lastScan || runtime.panel.hidden || runtime.suggestionPane.hidden || !runtime.live.checked)) return;
  runtime.lastScan = signature;
  runtime.lastSearchScope = scope;
  runtime.hasSearched = true;
  selectTab(runtime, "suggestions");
  if (["scan", "scan-deeper"].includes(runtime.queued?.type)) runtime.queued = null;
  if (typeof beginWritingScanFeedback === "function") beginWritingScanFeedback(runtime, scope);
  send(runtime, "scan", {query, block_id: blockId, scope, search_kind: kind, ...settings,
    ...(runtime.asyncSearch ? {background_search: true} : {})});
  paintResults(runtime);
}

function deepenWritingSearch(runtime) {
  const progress = runtime.searchProgress;
  if ((!runtime.docId && !runtime.binder?.bookOverviewId) || !progress?.more || progress.status === "running" || runtime.suggestionKind !== runtime.searchKind || runtime.queued ||
      !writingSearchReady(runtime) ||
      !matchingWritingSearchSettings(runtime, progress) ||
      ["scan", "scan-deeper"].includes(runtime.pending?.type) || navigationActions.has(runtime.pending?.type)) return;
  if (typeof beginWritingScanFeedback === "function") beginWritingScanFeedback(runtime, "deeper");
  send(runtime, "scan-deeper", {
    search_id: progress.id, search_depth: progress.depth, search_kind: runtime.searchKind, ...writingSearchOptions(runtime),
    ...(progress.studio_book_id ? binderBookSearchProgressFields(progress) : {}),
    ...(runtime.asyncSearch ? {background_search: true} : {}),
  });
  paintResults(runtime);
}

function scheduleWritingSearchPoll(runtime) {
  clearTimeout(runtime.searchPollTimer);
  runtime.searchPollTimer = 0;
  const progress = runtime.searchProgress;
  if (!runtime.asyncSearch || (!runtime.docId && !runtime.binder?.bookOverviewId) || progress?.status !== "running" ||
      !progress.job_id || runtime.panel.hidden || runtime.suggestionPane.hidden ||
      !matchingWritingSearchSettings(runtime, progress)) return;
  runtime.searchPollTimer = setTimeout(() => {
    runtime.searchPollTimer = 0;
    if (!runtime.root.isConnected || runtime.searchProgress !== progress) return;
    if (!runtime.pending && !runtime.queued && !runtime.externalNavigation && !runtime.saveTimer &&
        !runtime.composing && !runtime.composingFootnote && (runtime.binder?.bookOverviewId ? !binderBookDirty(runtime) : same(capture(runtime), runtime.base))) {
      send(runtime, "scan-poll", {search_id: progress.id, search_job: progress.job_id,
        ...(progress.studio_book_id ? binderBookSearchProgressFields(progress) : {})}, null, true);
    }
    scheduleWritingSearchPoll(runtime);
  }, 650);
}

function installWritingSearchScroll(runtime) {
  const pane = runtime.suggestionPane;
  const options = {signal: runtime.controller.signal, passive: true};
  let lastTop = pane.scrollTop;
  let lastWheel = -Infinity;
  let intent = null;
  const nearEnd = distance => pane.scrollHeight > pane.clientHeight + 1 &&
    pane.scrollHeight - pane.clientHeight - pane.scrollTop <= distance;
  const arm = event => {
    const progress = runtime.searchProgress;
    if (event.isTrusted === false || !progress?.more || runtime.panel.hidden || pane.hidden) return;
    intent = {id: progress.id, depth: progress.depth, until: Date.now() + 1600};
  };
  const load = () => {
    const progress = runtime.searchProgress;
    if (!intent || Date.now() > intent.until || intent.id !== progress?.id || intent.depth !== progress.depth ||
        runtime.panel.hidden || pane.hidden) return;
    intent = null;
    deepenWritingSearch(runtime);
  };
  pane.addEventListener("wheel", event => {
    if (event.isTrusted === false) return;
    if (event.deltaY > 0 && Date.now() - lastWheel > 220) arm(event);
    lastWheel = Date.now();
    // An additional downward gesture at the bottom can request a pass even
    // when the scroll container has no farther pixels to move through.
    if (event.deltaY > 0 && nearEnd(1)) load();
  }, options);
  pane.addEventListener("touchstart", arm, options);
  pane.addEventListener("pointerdown", event => {
    if (event.pointerType === "mouse" && event.target === pane) arm(event);
  }, options);
  pane.addEventListener("keydown", event => {
    if (!event.repeat && ["PageDown", "End", "ArrowDown", " "].includes(event.key) &&
        !event.target?.closest?.("input, textarea, select, button, a, [contenteditable]")) arm(event);
  }, options);
  pane.addEventListener("scroll", () => {
    const down = pane.scrollTop > lastTop;
    lastTop = pane.scrollTop;
    if (down && nearEnd(92)) load();
  }, options);
}

function chooseWritingSearchKind(runtime, kind) {
  if (!writingSearchKinds.has(kind) || runtime.searchKind === kind) return;
  clearTimeout(runtime.scanTimer);
  runtime.searchKind = kind;
  if (runtime.query.value.trim() && (runtime.docId || runtime.binder?.bookOverviewId)) scan(runtime, "query");
  else paintResults(runtime);
}

function selectTab(runtime, tab) {
  for (const button of runtime.root.querySelectorAll("[data-tab]")) {
    button.setAttribute("aria-pressed", String(button.dataset.tab === tab));
  }
  runtime.suggestionPane.hidden = tab !== "suggestions";
  runtime.referencePane.hidden = tab !== "references";
  if (runtime.readingPane) runtime.readingPane.hidden = tab !== "reading";
  if (runtime.historyPane) runtime.historyPane.hidden = tab !== "history";
  runtime.activeResearchTab = tab;
  if (tab === "history") paintHistory(runtime);
  scheduleWritingSearchPoll(runtime);
}

function renderPanel(runtime) {
  const hidePanes = runtime.focus && runtime.compact;
  runtime.panel.hidden = runtime.activePane !== "research" || hidePanes;
  const librarianOpen = !runtime.panel.hidden;
  if (!runtime.compact && runtime.librarianOpen !== librarianOpen) {
    runtime.librarianOpen = librarianOpen;
    if (!librarianOpen) runtime.closeRecentChoices?.();
    const doc = runtime.root.ownerDocument;
    doc.dispatchEvent(new doc.defaultView.CustomEvent("care:librarian-visibility", {detail:{open:librarianOpen}}));
  }
  scheduleWritingSearchPoll(runtime);
  if (!runtime.panel.hidden) runtime.peerReview?.close();
  if (runtime.compact) runtime.outline.hidden = runtime.activePane !== "outline" || hidePanes;
  else if (!runtime.docId && !(runtime.binder?.bookOverviewId && !runtime.binder.reading.hidden)) {
    runtime.outline.hidden = true;
    paintWritingNavigator(runtime);
  }
  runtime.formatting.hidden = runtime.compact && (!runtime.docId || !runtime.formattingOpen || runtime.focus);
  runtime.root.classList.toggle("no-panel", runtime.panel.hidden && runtime.outline.hidden);
  runtime.root.classList.toggle("focus", runtime.focus && runtime.compact);
  runtime.root.classList.toggle("bare", !runtime.compact);
  runtime.measureWritingScroll?.();
  const peek = runtime.root.querySelector('[data-action="peek-research"]');
  if (peek) {
    peek.hidden = runtime.compact;
    peek.setAttribute("aria-expanded", String(!runtime.panel.hidden));
  }
  runtime.root.querySelector('[data-action="panel"]').setAttribute("aria-expanded", String(!runtime.panel.hidden));
  runtime.root.querySelector('[data-action="outline"]').setAttribute("aria-expanded", String(!runtime.outline.hidden));
  paintWritingFormatLauncher(runtime);
  runtime.root.querySelector('[data-action="focus"]').setAttribute("aria-pressed", String(runtime.focus));
  if (runtime.compact && !runtime.outline.hidden) paintOutline(runtime);
  if (!runtime.panel.hidden && runtime.activeResearchTab === "history") {
    loadHistoryText(runtime);
    paintHistory(runtime);
  }
}

function renderLayout(runtime, immediate = false) {
  runtime.root.classList.toggle("continuous", runtime.continuous);
  refreshWritingA4(runtime, immediate);
  runtime.refreshWritingFit?.();
  runtime.peerReview?.refresh();
  const button = runtime.root.querySelector('[data-action="layout"]');
  if (button) {
    button.querySelector("span").textContent = "A4 pages";
    button.setAttribute("aria-label", "A4 pages");
    button.setAttribute("aria-pressed", String(!runtime.continuous));
    button.title = runtime.continuous ? "Switch to A4 pages" : "Switch to continuous view";
  }
}

function libraryBase(runtime) {
  const base = new URL(window.location.href);
  base.pathname = runtime?.libraryEntryPath || base.pathname.replace(/\/writing-studio\/?$/, "/");
  base.search = "";
  base.hash = "";
  return base;
}

function libraryFrameLocation(frame, request, runtime) {
  try {
    const base = libraryBase(runtime);
    const url = new URL(frame.contentWindow.location.href);
    if (url.origin === base.origin && url.pathname === base.pathname &&
        url.searchParams.get("care_studio_embed") === "1" &&
        url.searchParams.get("care_studio_request") === request) {
      return Object.fromEntries(url.searchParams);
    }
  } catch {
    // The initial Library route is still available while the frame loads.
  }
  return null;
}

function libraryLocation(runtime) {
  const route = libraryFrameLocation(runtime.libraryFrame, runtime.libraryFrameRequest, runtime);
  if (route && runtime.libraryReportedWorkId) route.work = runtime.libraryReportedWorkId;
  return route;
}

function openWritingLibrary(runtime) {
  if (runtime.compact) return false;
  if (setLibraryMinimized(runtime, false)) return true;
  if (!runtime.libraryRequest) return false;
  // Use the normal save/queue path before leaving the current draft.
  send(runtime, "library-full", {route: libraryLocation(runtime)});
  return true;
}

function openWritingBookReader(runtime, book) {
  if (flushBinderBook(runtime, () => openWritingBookReader(runtime, book))) return;
  runtime.measureWritingScroll?.();
  const well = runtime.a4?.well;
  if (well) {
    rememberWritingModePosition(window, "reader", "book:" + book.id, well,
    writingBookModeBlocks(runtime), "data-block-id", {
      top: well.getBoundingClientRect().top + writingViewportInset(well),
      zoom: runtime.documentZoom?.snapshot(),
      layout: {binderOpen: runtime.root.classList.contains("binder-open"), pageLayout: runtime.continuous ? "continuous" : "paper",
        footnotes: writingModeFootnotes(runtime)},
      documentOf: block => writingBookModeDocument(runtime, block),
      pageOf: block => writingBookModePage(block),
    });
    if (typeof beginWritingModeTransition === "function") beginWritingModeTransition(window, "reader", "book:" + book.id);
  }
  const navigate = () => send(runtime, "open-care-reader", {book_id: book.id, reader_choice: "current",
    section_id: runtime.binder.activeBookBody?.dataset.bookSection || ""});
  if (typeof afterWritingModeSnapshot === "function") afterWritingModeSnapshot(window, navigate);
  else navigate();
}

function writingModeFootnoteParts(content) {
  const parts = [];
  const visit = (node, inherited = {}) => {
    const style = {...inherited};
    const tag = node.localName?.toLowerCase();
    if (tag === "em" || tag === "i") style.italic = true;
    if (node.classList?.contains("footnote-id")) style.identity = true;
    if (node.classList?.contains("footnote-unavailable")) style.unavailable = true;
    if (node.nodeType === 3) {
      const text = node.data ?? node.textContent ?? "";
      if (text) parts.push({text, ...style});
    } else {
      for (const child of node.childNodes || []) visit(child, style);
    }
  };
  if (content) visit(content);
  return parts;
}

function writingModeFootnotes(runtime) {
  const mode = runtime.footnotes?.dataset.mode || "citation";
  const documents = [];
  const append = (identity, editor) => {
    if (!identity || !editor?.footnoteList) return;
    const rows = [...editor.footnoteList.children].flatMap((row, index) => {
      const id = row.dataset.footnoteId;
      if (!id) return [];
      const field = row.querySelector("[data-footnote-note]");
      return [{id, number: Number.isInteger(row.value) && row.value > 0 ? row.value : index + 1,
        parts: writingModeFootnoteParts(row.querySelector(".footnote-content")),
        note: field ? (typeof readFootnoteNote === "function" ? readFootnoteNote(field) : field.textContent.replaceAll("\u200b", "")) : "",
        manual: Boolean(field?.hasAttribute("data-manual-footnote"))}];
    });
    documents.push({document: typeof writingModeSourceDocument === "function" ? writingModeSourceDocument(identity) : identity, rows});
  };
  const binder = runtime.binder;
  const book = binder?.bookOverviewId && !binder.reading.hidden && binder.contents?.booksById.get(binder.bookOverviewId);
  if (book && typeof binderBookCitationEditor === "function") {
    for (const section of book.sections) append(section.document_id, binderBookCitationEditor(runtime, section.id));
  } else append(runtime.docId, runtime);
  return {mode, documents};
}

function restoreWritingModeFootnotes(runtime, snapshot) {
  const modes = ["compact", "detailed", "citation", "citation_id", "citation_id_text"];
  if (!runtime.footnotes || !modes.includes(snapshot?.mode)) return;
  runtime.footnotes.dataset.mode = snapshot.mode;
  if (runtime.footnoteModeButton) runtime.footnoteModeButton.value = snapshot.mode;
  runtime.footnoteSignature = null;
  for (const state of runtime.binder?.bookCitations?.values() || []) {
    state.editor.footnotes.dataset.mode = snapshot.mode;
    state.editor.footnoteSignature = null;
  }
}

function writingBookModeBlocks(runtime) {
  return [...runtime.binder.reading.querySelectorAll(".binder-book-cover, .binder-book-contents, [data-block-id], [data-book-section-title]")]
    .filter(block => !block.closest?.("[data-book-pagination-pages], [data-book-pagination-probe]"));
}

function writingBookModePage(block) {
  const section = block.closest?.("[data-book-section], [data-book-section-host]");
  if (section) return section.dataset.bookSection || section.dataset.bookSectionHost || "";
  if (block.matches?.(".binder-book-cover")) return "title";
  if (block.matches?.(".binder-book-contents")) return "contents";
  return "";
}

function writingBookModeDocument(runtime, block) {
  const sectionId = writingBookModePage(block);
  return runtime.binder.contents?.booksById.get(runtime.binder.bookOverviewId)?.sections
    .find(section => section.id === sectionId)?.document_id || "";
}

function completeWritingStudioHandoff(runtime, pending) {
  pending.cancelSettle?.();
  pending.cancelSettle = null;
  runtime.bookModePosition = null;
  runtime.draftModePosition = null;
  const doc = runtime.root.ownerDocument;
  const view = doc?.defaultView;
  if (view && typeof completeWritingModeTransition === "function") {
    completeWritingModeTransition(view, "studio", pending.identity || "book:" + pending.bookId);
  } else if (doc && view?.CustomEvent) {
    doc.dispatchEvent(new view.CustomEvent("care-writing-mode-ready", {
      detail: {mode: "studio", draft: pending.identity || "book:" + pending.bookId},
    }));
  }
  runtime.bookTabs?.publish(false);
}

function settleWritingStudioHandoff(runtime, pending, restore) {
  if (pending.cancelSettle) return;
  const settled = () => {
    pending.cancelSettle = null;
    if (runtime.root.isConnected === false || runtime.controller?.signal?.aborted) return;
    if (runtime.bookModePosition === pending || runtime.draftModePosition === pending) restore(runtime, true);
  };
  const view = runtime.root.ownerDocument?.defaultView;
  if (view && typeof scheduleWritingModeLayout === "function") {
    pending.cancelSettle = scheduleWritingModeLayout(view, settled);
  } else if (typeof requestAnimationFrame === "function") {
    const frame = requestAnimationFrame(settled);
    pending.cancelSettle = () => cancelAnimationFrame(frame);
  } else completeWritingStudioHandoff(runtime, pending);
}

function restoreWritingBookModePosition(runtime, settled = false) {
  const pending = runtime.bookModePosition;
  if (!pending || runtime.binder?.bookOverviewId !== pending.bookId) return;
  if (Date.now() - pending.position.time > 30_000) {
    completeWritingStudioHandoff(runtime, pending);
    return;
  }
  const book = runtime.binder.contents?.booksById.get(pending.bookId);
  // Every preceding chapter contributes to the target's position. Restore only
  // after their saved bodies have arrived, then paginate synchronously.
  const received = new Map((runtime.binder.bookPreview?.sections || []).map(section => [section.id, section]));
  if (book?.sections.some(section => section.available && !runtime.binder.bookBodies?.get(section.id)?.bookLoaded &&
      received.get(section.id)?.html !== null)) return;
  const fonts = runtime.root.ownerDocument?.fonts;
  if (fonts?.status === "loading") {
    if (!pending.waitingForFonts) {
      pending.waitingForFonts = true;
      fonts.ready.then(() => { pending.waitingForFonts = false; restoreWritingBookModePosition(runtime); });
    }
    return;
  }
  const blocks = writingBookModeBlocks(runtime);
  const block = typeof findWritingModeBlock === "function" ? findWritingModeBlock(pending.position, blocks, "data-block-id", {
    documentOf: candidate => writingBookModeDocument(runtime, candidate), pageOf: writingBookModePage,
  }) : blocks.find(node => node.dataset.blockId === pending.position.block);
  if (pending.position.block && !block && !book) return;
  const well = runtime.a4?.well;
  if (!well) return;
  runtime.measureWritingScroll?.();
  if (typeof refreshBookPagination === "function") refreshBookPagination(runtime, true);
  runtime.measureWritingScroll?.();
  restoreWritingModePosition(pending.position, well, block,
    well.getBoundingClientRect().top + writingViewportInset(well));
  if (settled) completeWritingStudioHandoff(runtime, pending);
  else settleWritingStudioHandoff(runtime, pending, restoreWritingBookModePosition);
}

function restoreWritingDraftModePosition(runtime, settled = false) {
  const pending = runtime.draftModePosition;
  if (!pending || runtime.docId !== pending.identity) return;
  const fonts = runtime.root.ownerDocument?.fonts;
  if (fonts?.status === "loading") {
    if (!pending.waitingForFonts) {
      pending.waitingForFonts = true;
      fonts.ready.then(() => { pending.waitingForFonts = false; restoreWritingDraftModePosition(runtime); });
    }
    return;
  }
  const well = runtime.a4?.well;
  if (!well) return;
  runtime.measureWritingScroll?.();
  refreshWritingA4(runtime, true);
  runtime.measureWritingScroll?.();
  restoreWritingModePosition(pending.position, well, findBlock(runtime, pending.position.block),
    well.getBoundingClientRect().top + writingViewportInset(well));
  if (settled) completeWritingStudioHandoff(runtime, pending);
  else settleWritingStudioHandoff(runtime, pending, restoreWritingDraftModePosition);
}

function refreshWritingMarginOverlays(runtime) {
  if (runtime.find?.mode) paintWritingFindMatch(runtime);
  runtime.peerReview?.refresh();
}

function setLibraryExpanded(runtime, expanded) {
  runtime.libraryExpanded = Boolean(expanded && runtime.libraryRequest);
  runtime.root.classList.toggle("library-expanded", runtime.libraryExpanded);
  runtime.root.getRootNode?.().host?.toggleAttribute("data-care-expanded-library", runtime.libraryExpanded && !runtime.libraryMinimized);
  refreshWritingMarginOverlays(runtime);
  const button = runtime.root.querySelector('[data-action="library-width"]');
  if (button) {
    button.setAttribute("aria-pressed", String(runtime.libraryExpanded));
    button.title = runtime.libraryExpanded ? "Restore Library beside draft" : "Expand Library to fill Studio";
  }
  return button;
}

function updateLibraryDockVisibility(runtime) {
  const hasLibrary = Boolean(runtime.libraryRequest);
  const minimized = hasLibrary && Boolean(runtime.libraryMinimized);
  const open = hasLibrary && !minimized;
  runtime.libraryDock.hidden = !hasLibrary;
  runtime.libraryDock.inert = minimized;
  runtime.root.classList.toggle("library-open", open);
  runtime.root.classList.toggle("library-minimized", minimized);
  runtime.root.getRootNode?.().host?.toggleAttribute("data-care-expanded-library", open && runtime.libraryExpanded);
  if (runtime.libraryResume) runtime.libraryResume.hidden = !minimized;
  if (!runtime.compact && runtime.libraryDockOpen !== open) {
    runtime.libraryDockOpen = open;
    refreshWritingMarginOverlays(runtime);
    const doc = runtime.root.ownerDocument;
    doc.dispatchEvent(new doc.defaultView.CustomEvent("care:library-companion-visibility", {detail:{open}}));
  }
}

function setWritingFullscreen(runtime, active) {
  if (runtime.compact || Boolean(runtime.writingFullscreen) === active) return;
  const {root, writingFullscreenButton: button} = runtime;
  const doc = root.ownerDocument;
  runtime.writingFullscreen = active;
  root.toggleAttribute("data-writing-fullscreen", active);
  doc.documentElement.toggleAttribute("data-care-writing-fullscreen", active);
  button.title = active ? "Exit writing view (Esc)" : "Enter writing view";
  button.setAttribute("aria-label", active ? "Exit writing view" : "Enter writing view");
  button.querySelector("span").textContent = active ? "Exit writing view" : "Writing view";
  if (active) {
    const style = runtime.writingFullscreenStyle = doc.createElement("style");
    style.textContent = `
      html[data-care-writing-fullscreen] { overflow: hidden !important; }
      html[data-care-writing-fullscreen] :is(.beta-workbench, .app-header, #open-books) {
        display: none !important;
      }
      html[data-care-writing-fullscreen] .st-key-care_studio_navigation_host {
        position: fixed !important; inset: 0 auto auto 0 !important;
        inline-size: 100% !important; block-size: 0 !important; min-height: 0 !important;
        overflow: visible !important; z-index: 999981 !important;
        visibility: hidden !important; pointer-events: none !important;
      }
      html[data-care-writing-fullscreen] :is(.st-key-care_writing_studio_surface, [data-testid="stLayoutWrapper"]:has(> .st-key-care_writing_studio_surface)) {
        overflow: visible !important;
      }
    `;
    doc.head.append(style);
  } else {
    runtime.writingFullscreenStyle?.remove();
  }
  updateLibraryDockVisibility(runtime);
  if (root.isConnected && runtime.a4) {
    // The window size is unchanged, but the writing well has new bounds.
    runtime.a4.signature = null;
    refreshWritingA4(runtime, true);
  }
}

function minimizeWritingFullscreenCompanion(runtime) {
  if (!runtime.writingFullscreen) return false;
  if (runtime.libraryRequest && !runtime.libraryMinimized) {
    if (runtime.libraryExpanded) setLibraryExpanded(runtime, false)?.focus({preventScroll: true});
    else setLibraryMinimized(runtime, true);
    return true;
  }
  const doc = runtime.root.ownerDocument;
  if (doc.querySelector?.(".care-numo-companion")?.careNumoDockState?.mode === "open") {
    doc.dispatchEvent(new doc.defaultView.CustomEvent("care:numogram-companion-minimize"));
    return true;
  }
  return false;
}

function setLibraryMinimized(runtime, minimized) {
  if (runtime.compact || !runtime.libraryRequest || Boolean(runtime.libraryMinimized) === minimized) return false;
  runtime.libraryMinimized = minimized;
  updateLibraryDockVisibility(runtime);
  if (minimized) {
    if (runtime.resumeStack) runtime.resumeStack.focusResume(runtime.libraryResume);
    else runtime.libraryResume.focus({preventScroll: true});
  } else {
    runtime.activePane = "";
    runtime.peerReview?.close();
    renderPanel(runtime);
    runtime.libraryDock.querySelector('[data-action="minimize-library"]').focus({preventScroll: true});
  }
  return true;
}

function revealDockPassage(runtime, referenceId) {
  const reference = runtime.references.find(row => row.id === referenceId);
  const well = runtime.paper.closest(".page-well");
  if (!reference || !well) return;
  if (revealWritingA4(runtime, reference.block_id, reference)) return;
  const range = referenceRange(runtime, reference);
  const firstLine = range && [...range.getClientRects()].find(rect => rect.height > 0);
  const marker = [...runtime.paper.querySelectorAll("[data-writing-footnote]")]
    .find(node => node.dataset.writingFootnote === referenceId);
  const origin = firstLine || marker?.getBoundingClientRect() || findBlock(runtime, reference.block_id)?.getBoundingClientRect();
  if (origin) scrollWritingA4Context(well, origin);
}

function paintLibraryRun(runtime, run) {
  const panel = runtime.libraryRun || element("section", undefined, "library-dock-run");
  if (!runtime.libraryRun) {
    panel.setAttribute("aria-label", "Saved run details");
    runtime.libraryFrame.after(panel);
    runtime.libraryRun = panel;
  }
  panel.hidden = false;
  const status = element("strong", run.status_label || "Saved run", "library-dock-run-status");
  status.dataset.status = run.status || "";
  panel.replaceChildren(status);
  const dates = [["Started", run.started_at], ["Completed", run.completed_at], ["Last activity", run.opened_at]];
  const facts = element("dl", undefined, "library-dock-run-facts");
  for (const [label, timestamp] of dates) {
    const date = historyDate(timestamp);
    if (date) facts.append(element("dt", label), element("dd", date));
  }
  if (facts.childElementCount) panel.append(facts);
  if (run.stages?.length) {
    const stages = element("dl", undefined, "library-dock-run-facts");
    for (const stage of run.stages) stages.append(element("dt", stage.name), element("dd", stage.status));
    panel.append(element("h3", "Recorded stages"), stages);
  }
  if (run.reading_route) panel.append(makeButton("Open saved reading", () => send(runtime, "history-open", {
    kind: "run", key: run.key, destination: "reading", beside: true,
  })));
  else panel.append(element("p", "Saved run record. A Library reading is available here when this attempt owns a completed build."));
  panel.scrollTop = 0;
}

function paintLibraryDockHeading(runtime, dock) {
  const modes = {sheet: "Reading pane", axiom: "Axiom", route: "Evidence route", source: "Source passage", notes: "Axiom notes", library: "Bookshelf", "study-set": "Study set", search: "Search", run: "Saved run", manuscript: "Manuscript"};
  const label = dock.mode === "notes" && String(dock.layer).toLowerCase() === "source"
    ? "Passage notes" : modes[dock.mode] || "CARE Library";
  const title = dock.title || "CARE Library";
  runtime.libraryDock.querySelector("[data-library-title]").textContent = ["study-set", "manuscript"].includes(dock.mode) ? title : title.replaceAll("_", " ");
  runtime.libraryDock.querySelector("[data-library-label]").textContent =
    [label, dock.reference].filter(Boolean).join(" · ");
  runtime.libraryDock.dataset.libraryLayer = String(dock.layer || "").toLowerCase();
}

function trackWritingLibraryRoute(runtime, dock) {
  const history = runtime.libraryPaneHistory;
  if (!history) return;
  history.watch(runtime.libraryFrame, libraryBase(runtime), dock.request, (route, fragment) => {
    if (history.matches({route, fragment})) return;
    const title = runtime.searchBooks?.find(book => book.work_id === route.work)?.title || "CARE Library";
    const mode = ({library: route.study_set ? "study-set" : "library", landing: "search",
      workspace: route.source_original ? "source" : "sheet"})[route.view] || "sheet";
    const entry = {route, fragment, mode, title, reference: route.ref || route.connection_ref};
    history.visit(entry);
    runtime.libraryReportedWorkId = "";
    paintLibraryDockHeading(runtime, entry);
  });
}

function confirmWritingLibraryHeading(runtime, heading) {
  paintLibraryDockHeading(runtime, heading);
  const current = runtime.libraryPaneHistory?.current();
  if (!runtime.libraryPending && current?.route) runtime.libraryPaneHistory.visit({...current, ...heading});
}

function finishLibraryFrame(runtime, pending, reveal = false) {
  if (!pending || runtime.libraryPending !== pending) return;
  runtime.libraryPending = null;
  clearTimeout(pending.fallback);
  clearTimeout(pending.indicator);
  pending.readyObserver?.disconnect();
  runtime.libraryLoading.hidden = true;
  if (!reveal) {
    pending.frame.remove();
    return;
  }
  runtime.libraryFrame.remove();
  runtime.libraryFrame = pending.frame;
  runtime.libraryFrameRequest = pending.dock.request;
  pending.frame.removeAttribute("data-library-staging");
  pending.frame.removeAttribute("aria-hidden");
  pending.frame.inert = false;
  paintLibraryDockHeading(runtime, pending.dock);
  trackWritingLibraryRoute(runtime, pending.dock);
}

function stageLibraryFrame(runtime, dock, url) {
  // Keep the current reading interactive until its replacement can be shown.
  // Insert the new iframe once, since moving a mounted iframe can reload it.
  const frame = element("iframe");
  frame.dataset.libraryFrame = "";
  frame.dataset.libraryStaging = "";
  frame.title = runtime.libraryFrame.title;
  frame.inert = true;
  frame.setAttribute("aria-hidden", "true");
  const pending = runtime.libraryPending = {frame, dock};
  if (!runtime.libraryFrameRequest) pending.indicator = setTimeout(() => {
    if (runtime.libraryPending === pending) runtime.libraryLoading.hidden = false;
  }, 500);
  frame.addEventListener("load", () => {
    const location = libraryFrameLocation(frame, dock.request, runtime);
    if (!location) return;
    const child = frame.contentDocument;
    child?.addEventListener("keydown", event => {
      if (runtime.libraryFrame !== frame || runtime.libraryFrameRequest !== dock.request ||
          !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      document.dispatchEvent(new CustomEvent("care:spotlight-open"));
    }, {capture: true, signal: runtime.controller.signal});
    if (runtime.libraryPending !== pending) return;
    clearTimeout(pending.fallback);
    // Companion views without a reader handshake still display their response.
    pending.fallback = setTimeout(() => finishLibraryFrame(runtime, pending, true), 5000);
    let selector = "";
    if (location.view === "landing") {
      selector = location.q ? ".st-key-care_study_results" : ".st-key-care_study_search_box";
    } else if (location.view === "field") {
      selector = ".st-key-care_study_field_desk";
    }
    if (child && selector) {
      const revealReading = () => {
        if (child.querySelector(selector)) finishLibraryFrame(runtime, pending, true);
      };
      pending.readyObserver?.disconnect();
      pending.readyObserver = new MutationObserver(revealReading);
      pending.readyObserver.observe(child, {childList: true, subtree: true});
      revealReading();
    }
  }, {signal: runtime.controller.signal});
  frame.src = url.href;
  runtime.libraryFrame.after(frame);
}

function handleLibraryFrameMessage(runtime, event) {
  if (!runtime.libraryRequest || event.origin !== window.location.origin) return;
  if (event.data?.type === "care-studio-reader-ready") {
    const pending = runtime.libraryPending;
    if (pending && event.source === pending.frame.contentWindow && event.data.request === pending.dock.request) {
      finishLibraryFrame(runtime, pending, true);
    }
    if (event.source === runtime.libraryFrame?.contentWindow && event.data.request === runtime.libraryFrameRequest) {
      if (typeof event.data.shelfTitle === "string") {
        const title = event.data.shelfTitle.trim().slice(0, 300);
        confirmWritingLibraryHeading(runtime, {title: title || "CARE Library", mode: title ? "study-set" : "library"});
      }
      if (typeof event.data.workTitle === "string") {
        const title = event.data.workTitle.trim().slice(0, 300);
        runtime.libraryReportedWorkId = runtime.searchBooks?.some(book => book.work_id === event.data.workId)
          ? event.data.workId : "";
        confirmWritingLibraryHeading(runtime, {title: title || "CARE Library",
          mode: event.data.readingKind === "passage" ? "source" : title ? "sheet" : "library",
          layer: typeof event.data.readingLayer === "string" ? event.data.readingLayer.slice(0, 24) : "",
          reference: typeof event.data.readingReference === "string" ? event.data.readingReference.slice(0, 300) : ""});
      }
      updateWritingSearchWork(runtime, runtime.searchContextWorkId || "");
      paintResults(runtime);
      paintDraftReview(runtime);
    }
    return;
  }
  if (event.data?.type !== "care-study-draft" || !runtime.libraryFrameRequest ||
      event.source !== runtime.libraryFrame?.contentWindow || event.data.request !== runtime.libraryFrameRequest) return;
  if (typeof event.data.document !== "string" || typeof event.data.reference !== "string") return;
  send(runtime, "library-draft", {target_document: event.data.document, reference_id: event.data.reference});
}

function paintLibraryDock(runtime, dock, replay = false) {
  if (!runtime.libraryDock || !runtime.libraryFrame) return;
  const run = dock?.mode === "run" ? dock.run : null;
  const manuscript = dock?.mode === "manuscript" ? dock.manuscript : null;
  if (!(dock?.request && (dock.route || run || manuscript))) {
    runtime.libraryPaneHistory?.clear();
    runtime.libraryServerRequest = "";
    if (runtime.libraryRequest) {
      finishLibraryFrame(runtime, runtime.libraryPending);
      runtime.libraryFrame.removeAttribute("srcdoc");
      runtime.libraryFrame.removeAttribute("src");
      requestAnimationFrame(() => {
        if (!runtime.libraryRequest && runtime.docId && !runtime.a4?.active) restoreSelection(runtime);
      });
    }
    runtime.libraryRequest = "";
    runtime.libraryFrameRequest = "";
    runtime.libraryReportedWorkId = "";
    runtime.libraryMinimized = false;
    updateLibraryDockVisibility(runtime);
    if (runtime.libraryExpanded) setLibraryExpanded(runtime, false);
    return;
  }
  if (!replay) {
    if (runtime.libraryServerRequest === dock.request) return;
    runtime.libraryServerRequest = dock.request;
    runtime.libraryPaneHistory?.visit(dock);
  }
  runtime.libraryPaneHistory?.disconnect();
  runtime.libraryRequest = dock.request;
  runtime.libraryReportedWorkId = "";
  runtime.libraryMinimized = false;
  updateLibraryDockVisibility(runtime);
  finishLibraryFrame(runtime, runtime.libraryPending);
  runtime.activePane = "";
  runtime.peerReview?.close();
  if (runtime.compact) runtime.libraryDock.querySelector('[data-action="close-library"]').focus({preventScroll: true});
  runtime.libraryDock.querySelector('[data-action="library-full"]').hidden = Boolean(run || manuscript);
  runtime.libraryFrame.hidden = Boolean(run) || !runtime.libraryFrameRequest;
  if (run || !runtime.libraryFrameRequest) paintLibraryDockHeading(runtime, dock);
  if (run) {
    runtime.libraryFrame.removeAttribute("srcdoc");
    runtime.libraryFrame.removeAttribute("src");
    runtime.libraryFrameRequest = "";
    paintLibraryRun(runtime, run);
    return;
  }
  if (runtime.libraryRun) runtime.libraryRun.hidden = true;
  if (manuscript) {
    const frame = createManuscriptPaneFrame(runtime.root.ownerDocument, manuscript);
    frame.dataset.libraryFrame = "";
    runtime.libraryFrame.replaceWith(frame);
    runtime.libraryFrame = frame;
    runtime.libraryFrameRequest = dock.request;
    paintLibraryDockHeading(runtime, dock);
    return;
  }
  const url = libraryBase(runtime);
  for (const [key, value] of Object.entries(dock.route)) url.searchParams.set(key, value);
  if (typeof dock.fragment === "string") url.hash = dock.fragment;
  url.searchParams.set("care_studio_embed", "1");
  url.searchParams.set("care_studio_request", runtime.libraryRequest);
  if (!runtime.compact) url.searchParams.set("care_studio_pane_reading", "1");
  const requests = runtime.librarySourceRequests;
  requests.add(runtime.libraryRequest);
  if (requests.size > 16) requests.delete(requests.values().next().value);
  stageLibraryFrame(runtime, dock, url);
  if (dock.draft_reference && !runtime.compact) requestAnimationFrame(() => {
    if (runtime.libraryRequest === dock.request && runtime.docId === dock.draft_id) {
      revealDockPassage(runtime, dock.draft_reference);
    }
  });
}

function observeLibraryShell(runtime) {
  if (typeof ResizeObserver !== "function") return;
  const shell = document.querySelector(".st-key-care_studio_navigation_host");
  if (!shell) return;
  const measure = () => {
    const height = shell.getBoundingClientRect().height;
    runtime.root.style.setProperty("--library-shell-height", height + "px");
  };
  const observer = new ResizeObserver(measure);
  observer.observe(shell);
  measure();
  runtime.shellObserver = observer;
}

function installWritingScrollViewport(runtime) {
  const {formatting, navigator, a4: {well}, controller: {signal}} = runtime;
  let inset = 0;
  let navigatorInset = 0;
  const measure = () => {
    const top = well.getBoundingClientRect().top;
    const toolbarBottom = formatting.hidden || formatting.inert ? top :
      formatting.parentElement.getBoundingClientRect().top + formatting.offsetHeight;
    // Narrow Studio places the navigator above the draft instead of in the left rail.
    const layoutInset = getComputedStyle(navigator).position === "relative"
      ? Math.max(0, navigator.getBoundingClientRect().bottom - top) : 0;
    if (layoutInset !== navigatorInset) {
      well.style.setProperty("--studio-navigator-inset", `${layoutInset}px`);
      if (well.scrollTop > 0) well.scrollTop = Math.max(0, well.scrollTop + layoutInset - navigatorInset);
      navigatorInset = layoutInset;
    }
    const next = Math.max(0, toolbarBottom - top, layoutInset);
    if (next === inset) return;
    well.style.setProperty("--studio-scroll-inset", `${next}px`);
    inset = next;
  };
  runtime.measureWritingScroll = measure;
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(measure);
    observer.observe(formatting);
    observer.observe(navigator);
    observer.observe(well.parentElement);
    signal.addEventListener("abort", () => observer.disconnect(), {once: true});
  }
}

function togglePane(runtime, pane) {
  runtime.activePane = runtime.activePane === pane && !(runtime.focus && runtime.compact) ? "" : pane;
  if (runtime.compact) runtime.focus = false;
  if (runtime.activePane !== "research") clearTimeout(runtime.scanTimer);
  renderPanel(runtime);
}

function paintWritingFormatLauncher(runtime) {
  const expanded = !runtime.formatting.hidden && !runtime.formatting.inert;
  runtime.root.querySelector('[data-action="formatting"]').setAttribute("aria-expanded",
    String(expanded));
  runtime.formatLauncher.hidden = !runtime.compact || !runtime.docId || runtime.focus || expanded;
}

function tuckWritingFormatBar(runtime, tucked) {
  if (Boolean(runtime.formatting.inert) === tucked) return;
  runtime.formatting.inert = tucked;
  paintWritingFormatLauncher(runtime);
  runtime.measureWritingScroll?.();
}

function fitStudioFormatGroups(formatting, more, groups) {
  const tools = more.parentElement;
  // Measure the full row under the same width cap and container queries as
  // the visible toolbar. Copying keeps focused controls and menus in place.
  const probe = formatting.cloneNode(false);
  probe.removeAttribute("id");
  probe.classList.add("format-fit-probe");
  probe.inert = true;
  const row = tools.cloneNode(false);
  const moreProbe = more.cloneNode(false);
  moreProbe.open = false;
  moreProbe.append(more.querySelector("summary").cloneNode(true));
  const fixed = [...tools.querySelectorAll(".format-caption, .format-group:not([data-format-min])")]
    .map(control => control.cloneNode(true));
  fixed.push(moreProbe);
  const entries = groups.map(entry => ({...entry, copy: entry.group.cloneNode(true)}));
  row.append(...fixed, ...entries.map(entry => entry.copy));
  probe.append(row, ...[...formatting.children].filter(child => child !== tools).map(child => child.cloneNode(true)));
  formatting.parentElement.append(probe);

  const gap = parseFloat(row.ownerDocument.defaultView.getComputedStyle(row).columnGap) || 0;
  let room = row.getBoundingClientRect().width + gap;
  for (const control of fixed) {
    const {width} = control.getBoundingClientRect();
    if (width) room -= width + gap;
  }
  const fitting = new Set();
  for (const {group, copy} of entries.sort((first, second) => first.minWidth - second.minWidth)) {
    const cost = copy.getBoundingClientRect().width + gap;
    if (cost <= room + .1) {
      fitting.add(group);
      room -= cost;
    }
  }
  probe.remove();
  return fitting;
}

function installWritingFormatOverflow(runtime, options) {
  const rail = runtime.formatting.parentElement;
  if (!rail) return;
  const overflow = options.querySelector("[data-format-overflow]");
  const groups = [...runtime.formatting.querySelectorAll("[data-format-min]")].filter(
    group => !group.hidden && !options.contains(group),
  ).map((group, order) => {
    const anchor = group.ownerDocument.createComment("Format group");
    group.before(anchor);
    return {group, anchor, order, minWidth: Number(group.dataset.formatMin)};
  });
  const {signal} = runtime.controller;
  const {well} = runtime.a4;
  const placeMenu = () => {
    if (runtime.compact || !runtime.formatMore.open) return;
    const right = runtime.formatMore.getBoundingClientRect().right - runtime.formatting.getBoundingClientRect().left;
    runtime.formatMore.style.setProperty("--format-more-right", `${right}px`);
  };
  const update = () => {
    const {width} = rail.getBoundingClientRect();
    if (!width || (!runtime.compact && runtime.formatting.hidden)) return;
    const doc = rail.ownerDocument;
    const rem = parseFloat(doc.defaultView.getComputedStyle(doc.documentElement).fontSize) || 16;
    const fitting = runtime.compact ? null : fitStudioFormatGroups(runtime.formatting, runtime.formatMore, groups);
    runtime.narrowFormat = width / rem < 44;
    if (runtime.compact && !runtime.narrowFormat && runtime.formattingOpen) tuckWritingFormatBar(runtime, false);
    for (const {group, anchor, order, minWidth} of groups) {
      const intoMore = fitting ? !fitting.has(group) : width / rem < minWidth;
      if (group.parentNode === (intoMore ? overflow : anchor.parentNode)) continue;
      const active = rail.getRootNode().activeElement;
      const focused = group.contains(active);
      if (intoMore) {
        if (focused) runtime.formatMore.open = true;
        const next = groups.find(entry => entry.order > order && entry.group.parentNode === overflow);
        overflow.insertBefore(group, next?.group || null);
      } else {
        anchor.after(group);
      }
      if (focused) active.focus({preventScroll: true});
    }
    placeMenu();
  };
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(update);
    observer.observe(rail);
    if (!runtime.compact) {
      observer.observe(runtime.formatting);
      if (runtime.writingFullscreenButton) observer.observe(runtime.writingFullscreenButton);
    }
    signal.addEventListener("abort", () => observer.disconnect(), {once: true});
  } else {
    window.addEventListener("resize", update, {signal});
  }
  update();
  if (!runtime.compact) {
    runtime.formatMore.addEventListener("toggle", placeMenu, {signal});
    rail.ownerDocument?.fonts?.ready.then(() => { if (!signal.aborted) update(); });
    return;
  }

  // Respond to a scrolling gesture rather than caret following, Find, or pagination.
  let previous = well.scrollTop;
  let gesture = -Infinity;
  const scrolling = () => { gesture = performance.now(); };
  well.addEventListener("wheel", event => {
    if (event.deltaY && !event.ctrlKey) scrolling();
  }, {passive: true, signal});
  well.addEventListener("touchmove", scrolling, {passive: true, signal});
  well.addEventListener("scroll", () => {
    const top = well.scrollTop;
    const delta = top - previous;
    previous = top;
    if (!runtime.narrowFormat || !runtime.formattingOpen || runtime.formatting.hidden || performance.now() - gesture > 240 ||
        runtime.formatMore.open || runtime.formatting.contains(rail.getRootNode().activeElement)) return;
    if (top < 4 || delta < -1) tuckWritingFormatBar(runtime, false);
    else if (top > 24 && delta > 1 && writingSelectionRange(runtime.paper)?.collapsed !== false) {
      tuckWritingFormatBar(runtime, true);
    }
  }, {passive: true, signal});
}

function installWritingFormatBar(runtime) {
  const footnotes = runtime.formatting.querySelector("[data-format-footnotes]");
  if (footnotes && runtime.footnoteModeButton) footnotes.append(runtime.footnoteModeButton);
  const more = runtime.formatting.querySelector("[data-format-more]");
  const options = more.querySelector("[data-format-more-options]");
  for (const [selector, label] of [
    ['[data-command="strikeThrough"]', "Strikethrough"],
    ['[data-command="clearTypography"]', "Reset font and size"],
    ['[data-action="select-all-text"]', "Select all text"],
  ]) {
    const control = runtime.formatting.querySelector(selector);
    control.textContent = label;
    control.classList.remove("strikethrough");
    options.append(control);
  }
  if (runtime.compact) options.append(footnotes);
  else {
    runtime.root.insertBefore(runtime.formatting.parentElement, runtime.workspace);
    runtime.formatting.setAttribute("aria-label", "Studio tools");
    runtime.formatting.querySelector('[data-action="collaborate"]').hidden = false;
    const tools = runtime.formatting.querySelector("[data-format-document-tools]");
    tools.prepend(runtime.root.querySelector('[data-action="layout"]'));
    tools.hidden = false;
  }
  more.hidden = false;
  runtime.formatMore = more;
  installWritingFormatOverflow(runtime, options);
  options.addEventListener("click", event => {
    if (event.target.closest("button:not(:disabled)")) queueMicrotask(() => { more.open = false; });
  }, {signal: runtime.controller.signal});
}

function cancelWritingFormatDismissal(runtime) {
  clearTimeout(runtime.formatDismissTimer);
  runtime.formatDismissTimer = null;
}

function scheduleWritingFormatDismissal(runtime) {
  if (!runtime.compact || !runtime.formattingOpen || runtime.formatting.hidden ||
      runtime.formatting.inert || runtime.formatDismissTimer) return;
  runtime.formatDismissTimer = setTimeout(() => {
    runtime.formatDismissTimer = null;
    if (!runtime.formattingOpen || runtime.formatting.hidden || runtime.composing || runtime.formatMore.open ||
        runtime.formatting.contains(runtime.paper.getRootNode().activeElement) ||
        writingSelectionRange(runtime.paper)?.collapsed === false) return;
    runtime.formattingOpen = false;
    tuckWritingFormatBar(runtime, true);
  }, 2800);
}

function openWritingFormatting(runtime, footnotes = false) {
  if (!runtime.binder?.bookOverviewId && (!runtime.docId || runtime.paper.contentEditable !== "true")) return;
  rememberSelection(runtime);
  if (runtime.compact) {
    cancelWritingFormatDismissal(runtime);
    runtime.formattingOpen = true;
    tuckWritingFormatBar(runtime, false);
    runtime.focus = false;
    renderPanel(runtime);
  }
  if (footnotes && runtime.formatMore.contains(runtime.footnoteModeButton)) runtime.formatMore.open = true;
  (footnotes ? runtime.footnoteModeButton : runtime.format).focus({preventScroll: true});
}

function closeWritingFormatting(runtime) {
  if (runtime.compact) {
    cancelWritingFormatDismissal(runtime);
    runtime.formattingOpen = false;
    if (runtime.formatMore) runtime.formatMore.open = false;
    renderPanel(runtime);
    tuckWritingFormatBar(runtime, false);
  }
  const body = typeof binderBookEditingTarget === "function" && binderBookEditingTarget(runtime);
  if (body) restoreSelection(Object.assign(Object.create(runtime), {paper: body}), runtime.binder.bookRange);
  else restoreSelection(runtime);
}

function paintWritingNavigator(runtime) {
  const binderOpen = runtime.binder && !runtime.binder.panel.hidden;
  const views = runtime.navigator.querySelector(".studio-navigator-views");
  views.hidden = runtime.navigatorClosed || (!binderOpen && runtime.outline.hidden);
  if (runtime.libraryDockOpen) refreshWritingMarginOverlays(runtime);
  for (const button of views.querySelectorAll("[data-navigator-view]")) {
    const isBinder = button.dataset.navigatorView === "binder";
    const bookOpen = Boolean(runtime.binder?.bookOverviewId && !runtime.binder.reading.hidden);
    button.disabled = !isBinder && !runtime.docId && !bookOpen;
    button.setAttribute("aria-pressed", String(isBinder === Boolean(binderOpen)));
  }
}

function installOutline(runtime) {
  const surface = runtime.navigator.parentElement;
  const update = () => {
    const {width} = surface.getBoundingClientRect();
    if (!width) return;
    const doc = runtime.root.ownerDocument;
    const rem = parseFloat(doc.defaultView.getComputedStyle(doc.documentElement).fontSize) || 16;
    const wide = width >= 64 * rem;
    if (runtime.outlineWide === wide) return;
    runtime.outlineWide = wide;
    runtime.outlineDisclosure.open = wide;
  };
  const {signal} = runtime.controller;
  runtime.navigator.addEventListener("click", event => {
    if (event.target.closest("[data-close-writing-navigator]")) {
      runtime.navigatorClosed = true;
      closeWritingBinder(runtime, false);
      paintWritingNavigator(runtime);
      if (runtime.docId && runtime.binder.reading.hidden) restoreSelection(runtime);
      return;
    }
    const button = event.target.closest("[data-navigator-view]");
    if (!button) return;
    if (button.dataset.navigatorView === "binder") {
      openWritingBinder(runtime, false);
    } else {
      runtime.outlineRequested = true;
      runtime.outlineDisclosure.open = true;
      paintOutline(runtime);
      closeWritingBinder(runtime, false);
    }
  }, {signal});
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(update);
    observer.observe(surface);
    signal.addEventListener("abort", () => observer.disconnect(), {once: true});
  } else {
    window.addEventListener("resize", update, {signal});
    requestAnimationFrame(update);
  }
}

function noteTyping(runtime, dismissTools = true) {
  if (dismissTools) {
    scheduleWritingFormatDismissal(runtime);
    if (runtime.binder) scheduleWritingBinderDismissal(runtime);
  }
  if (runtime.compact) return;
  const now = performance.now();
  runtime.typingCount = now - (runtime.lastType || 0) > 950 ? 1 : (runtime.typingCount || 0) + 1;
  runtime.lastType = now;
  if (runtime.typingCount < 3) return;
  runtime.root.classList.add("typing");
  clearTimeout(runtime.typingTimer);
  runtime.typingTimer = setTimeout(() => runtime.root.classList.remove("typing"), 1700);
}

function paintOutline(runtime) {
  const bookRows = typeof binderBookOutlineRows === "function" ? binderBookOutlineRows(runtime) : null;
  if (bookRows !== null) {
    if (!runtime.compact) {
      runtime.outline.hidden = false;
      paintWritingNavigator(runtime);
    }
    const signature = JSON.stringify(["book", runtime.binder.bookOverviewId, bookRows]);
    if (signature === runtime.outlineSignature) return;
    runtime.outlineSignature = signature;
    if (typeof paintWritingOutlineTree === "function") {
      paintWritingOutlineTree(runtime, bookRows, {book: true, onNavigate: row => {
        if (!runtime.compact && !runtime.outlineWide) runtime.outlineDisclosure.open = false;
        navigateBinderBookOutline(runtime, row);
      }});
      return;
    }
    runtime.outlineList.replaceChildren(...(bookRows.length ? bookRows.map(row => {
      const button = makeButton(row.label, () => {
        if (!runtime.compact && !runtime.outlineWide) runtime.outlineDisclosure.open = false;
        navigateBinderBookOutline(runtime, row);
      });
      button.dataset.level = String(Math.min(6, Math.max(1, row.level || 1)));
      button.dataset.bookOutline = row.id;
      return button;
    }) : [element("p", "Add a chapter to build this Book’s outline.", "empty-results")]));
    return;
  }
  const headings = [...runtime.paper.querySelectorAll(writingHeadingSelector)]
    .map((heading, index) => [index, topBlock(runtime.paper, heading)?.dataset.blockId,
      heading.localName.slice(1), writingHeadingLabel(heading)])
    .filter(([, blockId, , text]) => blockId && text);
  if (!runtime.compact) {
    runtime.outline.hidden = !runtime.docId || (!headings.length && !runtime.outlineRequested);
    paintWritingNavigator(runtime);
  }
  const signature = JSON.stringify(["document", runtime.docId, headings]);
  if (signature === runtime.outlineSignature) return;
  runtime.outlineSignature = signature;
  if (typeof paintWritingOutlineTree === "function") {
    const rows = headings.map(([index, block, level, label]) => ({
      id: `heading:${block}${runtime.paper.querySelectorAll(writingHeadingSelector)[index]?.parentElement === runtime.paper ? "" : ":" + index}`,
      label, block, index, kind: "heading", heading_level: Number(level),
    }));
    paintWritingOutlineTree(runtime, rows, {book: false, onNavigate: row => navigateWritingOutlineHeading(runtime, row)});
    return;
  }
  runtime.outlineList.replaceChildren(...(headings.length ? headings.map(([index, blockId, level, text]) => {
    const button = makeButton(text, () => {
      if (runtime.binder) closeBinderReading(runtime, false);
      if (!runtime.compact && !runtime.outlineWide) runtime.outlineDisclosure.open = false;
      const heading = runtime.paper.querySelectorAll(writingHeadingSelector)[index];
      if (!heading || heading.parentElement === runtime.paper) return jump(runtime, blockId, null, true);
      refreshWritingA4(runtime, true);
      const caret = document.createRange();
      caret.selectNodeContents(heading);
      caret.collapse(true);
      restoreSelection(runtime, caret);
      rememberSelection(runtime);
      scrollWritingA4Context(runtime.a4.well, heading.getBoundingClientRect());
    });
    button.dataset.level = level;
    return button;
  }) : [element("p", "Add a heading to make a place you can jump back to.", "empty-results")]));
}

function navigateWritingOutlineHeading(runtime, row) {
  if (runtime.binder) closeBinderReading(runtime, false);
  if (!runtime.compact && !runtime.outlineWide) runtime.outlineDisclosure.open = false;
  const heading = runtime.paper.querySelectorAll(writingHeadingSelector)[row.index];
  if (!heading || heading.parentElement === runtime.paper) return jump(runtime, row.block, null, true);
  refreshWritingA4(runtime, true);
  const caret = document.createRange();
  caret.selectNodeContents(heading); caret.collapse(true);
  restoreSelection(runtime, caret); rememberSelection(runtime);
  scrollWritingA4Context(runtime.a4.well, heading.getBoundingClientRect());
}

function targetOf(record) {
  return record.target || record;
}

function makeButton(label, handler) {
  const button = element("button", label);
  button.type = "button";
  button.addEventListener("click", handler);
  return button;
}

function browserHistory(key) {
  try {
    const rows = JSON.parse(window.sessionStorage.getItem(key) || "[]");
    return Array.isArray(rows) ? rows.filter(row => row && typeof row === "object") : [];
  } catch {
    return [];
  }
}

function rememberReading(target) {
  if (!target?.item_id || target.kind === "passage") return;
  const key = readingHistoryKeys[0];
  const scope = target.preserved_pane || "";
  const entry = {
    kind: "axiom", id: target.item_id, scope, title: target.title, work_id: target.work_id,
    metadata: [target.work_title].filter(Boolean), layer: target.layer, text: target.text?.slice(0, 12_000),
    studio_route: target.route, destination: target.href, at: new Date().toISOString(),
  };
  const previous = browserHistory(key).filter(row => row.id !== entry.id || row.scope !== scope);
  try {
    window.sessionStorage.setItem(key, JSON.stringify([entry, ...previous].slice(0, 60)));
  } catch {
    // The Librarian still shows whatever history the browser can read.
  }
}

function historyRows(runtime) {
  if (runtime.historyKind === "books") return browserHistory("care-writing-book-history-v1").slice(0, 40);
  if (runtime.historyKind !== "axioms") return runtime.history?.[runtime.historyKind] || [];
  const seen = new Set();
  return readingHistoryKeys.flatMap(browserHistory)
    .filter(row => row.kind === "axiom" && typeof row.id === "string")
    .sort((first, second) => String(second.at || "").localeCompare(String(first.at || "")))
    .filter(row => {
      const identity = row.id + "\u0000" + (row.scope || "");
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    }).slice(0, 60).map(row => ({
      ...row, text: row.text || (!row.scope && runtime.history?.axiom_text?.[row.id]) || "",
    }));
}

function loadHistoryText(runtime) {
  if (runtime.compact || runtime.panel.hidden || runtime.activeResearchTab !== "history" ||
      runtime.historyKind !== "axioms" || runtime.pending) return;
  const items = historyRows(runtime).filter(row => !row.scope && !row.text && !runtime.historyRequested.has(row.id))
    .slice(0, 20).map(row => {
      runtime.historyRequested.add(row.id);
      const href = safeHref(row.destination);
      const work = href ? new URL(href).searchParams.get("work") : "";
      return {id: row.id, work_id: row.work_id || row.studio_route?.work || work || ""};
    });
  if (items.length) send(runtime, "history-load", {kind: "axioms", items});
}

function historyDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleString(undefined, {month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"});
}

function paintHistory(runtime) {
  if (!runtime.historyList) return;
  const kind = runtime.historyKind;
  const rows = historyRows(runtime);
  const waiting = runtime.pending?.type === "history-load" && runtime.pending.extra?.kind === kind;
  const bookOpen = Boolean(runtime.binder?.bookOverviewId && !runtime.binder.reading.hidden);
  const linkReady = kind === "axioms" && Boolean(bookOpen ? binderBookLinkSelection(runtime) : runtime.docId && passageSelection(runtime));
  const signature = JSON.stringify([kind, rows, waiting, Boolean(runtime.docId), bookOpen, linkReady]);
  if (signature === runtime.historySignature) return;
  runtime.historySignature = signature;
  for (const button of runtime.root.querySelectorAll("[data-history-kind]")) {
    button.setAttribute("aria-pressed", String(button.dataset.historyKind === kind));
  }
  const list = rows.map(row => {
    const rowKind = {axioms: "axiom", routes: "route", books: "book", runs: "run"}[kind];
    const {card, actions} = resultCard({
      title: row.title, label: row.id || row.key, layer: row.layer || row.id, text: row.text,
      metadata: [
        ...(Array.isArray(row.metadata) ? row.metadata : []), row.subtitle, row.status_label,
        historyDate(row.at || row.opened_at),
      ].filter(Boolean).join(" · "),
    });
    card.classList.add("history-card");
    card.dataset.kind = rowKind;
    actions.classList.add("history-actions");
    actions.addEventListener?.("pointerdown", event => {
      if (event.button != null && event.button !== 0 || !event.target.closest?.("button")) return;
      rememberSelection(runtime); event.preventDefault();
    });
    if (rowKind === "axiom" && runtime.docId && !row.scope) {
      actions.append(makeButton("Read beside draft", () => {
        selectTab(runtime, "reading");
        runtime.root.querySelector('[data-tab="reading"]').hidden = false;
        runtime.readingContent?.replaceChildren(element("p", "Opening reading…", "empty-results"));
        runtime.readingSignature = "";
        send(runtime, "history-read", {
          item_id: row.id, work_id: row.work_id || "", destination: row.destination || "", open_library: !runtime.compact,
        });
      }));
    }
    if (rowKind === "run") {
      actions.append(makeButton("Open book", () => send(runtime, "history-open", {
        kind: "run", key: row.key, destination: "book", beside: true,
      })));
    } else if (rowKind !== "axiom" || row.studio_route || (row.destination && row.destination !== "/")) {
      const label = {axiom: "Open full reading", route: "Open route", book: "Open book"}[rowKind];
      actions.append(makeButton(label, () => send(runtime, "history-open", {
        kind: rowKind, key: row.key || "", item_id: row.id || "",
        route: row.studio_route || row.route || null, destination: row.destination || "",
        reading_title: row.title || "", beside: !runtime.compact,
      })));
    }
    if (rowKind === "axiom" && typeof row.id === "string" && row.id.trim() && row.id.length <= 2048) {
      const href = safeHref(row.destination);
      let route = row.studio_route || row.route || null;
      if (!route && href && new URL(href).origin === new URL(document.baseURI).origin) route = Object.fromEntries(new URL(href).searchParams);
      const work = row.work_id || route?.work || (href ? new URL(href).searchParams.get("work") : "") || "";
      const link = linkButton(runtime, {kind: "axiom", item_id: row.id, history_item_id: row.id, work_id: work,
        history_scope: row.scope || "", history_route: route});
      link.textContent = "Link this axiom";
      link.dataset.historyLink = "";
      link.disabled = !linkReady;
      actions.append(link);
    }
    return card;
  });
  const empty = {
    axioms: "Axioms you open in CARE appear here.",
    routes: "Routes you open in the Library appear here.",
    books: "Books you open in the Library appear here.",
    runs: "Recent activity from the Run Room appears here.",
  };
  runtime.historyList.replaceChildren(...(list.length ? list : [
    element("p", waiting ? "Loading history…" : empty[kind], "empty-results"),
  ]));
}

function chooseHistoryKind(runtime, kind) {
  if (!historyKinds.has(kind)) return;
  runtime.historyKind = kind;
  if (runtime.historyPane) runtime.historyPane.scrollTop = 0;
  if (kind === "routes" || kind === "runs") send(runtime, "history-load", {kind});
  if (kind === "axioms") loadHistoryText(runtime);
  paintHistory(runtime);
}

function shortenWritingPassage(value, limit) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const prefix = chars.slice(0, limit - 1).join("");
  const wordBoundary = prefix.search(/\s+\S*$/);
  return (wordBoundary >= limit / 2 ? prefix.slice(0, wordBoundary) : prefix).trimEnd() + "…";
}

function resultCard(record, {fullPassage = false, showSearchMatch = false, bookmark = null} = {}) {
  const target = targetOf(record);
  const card = element("article", undefined, "result");
  const passage = target.kind === "passage";
  const layer = passage ? "source" : String(target.layer || target.label || "").toLowerCase().match(/^(source|raw|ch|cl|mc|wb|numo)(?=[\s_.:/-]|$)/)?.[1];
  if (layer) card.dataset.layer = layer === "raw" ? "source" : layer;
  let meta = target.display_metadata || target.metadata || [target.work_title, target.label || target.item_id, target.version].filter(Boolean).join(" · ");
  if (passage) {
    const page = target.citation?.page;
    const location = page ? `${target.citation.page_kind === "pdf" ? "PDF page" : "Page"} ${page}` : "";
    const details = [target.item_id, location].filter(value => value && !meta.includes(value));
    meta = [meta, ...details].filter(Boolean).join(" · ");
  }
  const identity = bookmark ? element("div", undefined, "result-identity") : card;
  if (meta) identity.append(element("span", meta, "eyebrow"));
  identity.append(element("strong", target.display_title || target.title || target.label || target.item_id || (passage ? "Source passage" : "CARE axiom")));
  if (bookmark) {
    const header = element("header", undefined, "result-head");
    header.append(identity, bookmark);
    card.append(header);
  }
  const shownText = passage ? target.text : target.display_text ?? target.text;
  const excerpt = passage && !fullPassage ? shortenWritingPassage(shownText, 520) : shownText;
  if (excerpt) {
    const prose = element("p", excerpt);
    if (passage && target.target_key && target.work_id && !target.preserved &&
        (!target.rendition_type || target.rendition_type === "canonical")) prose.dataset.sourceQuoteKey = target.target_key;
    card.append(prose);
  }
  if (target.display_language_note) card.append(element("p", String(target.display_language_note), "result-language-note"));
  const match = record.search_match || target.search_match;
  if (showSearchMatch && match?.reason) {
    const note = element("p", undefined, "search-match");
    if (match.label) note.append(element("span", String(match.label) + " · ", "search-match-label"));
    note.append(document.createTextNode(String(match.reason)));
    card.append(note);
  }
  const actions = element("div", undefined, "result-actions");
  card.append(actions);
  return {card, actions, target};
}

function resultBookmarkBusy(runtime) {
  return [runtime.pending, runtime.queued].find(action => action?.type === "axiom-bookmark");
}

function syncResultBookmarks(runtime) {
  const busy = resultBookmarkBusy(runtime);
  for (const button of runtime.results.querySelectorAll("[data-axiom-bookmark]")) {
    const saved = runtime.savedAxiomIds.has(button.dataset.axiomBookmark);
    button.setAttribute("aria-pressed", String(saved));
    button.setAttribute("aria-disabled", String(Boolean(busy || runtime.queued)));
    button.toggleAttribute("data-saving", busy?.extra?.target_key === button.dataset.targetKey);
    button.title = saved ? "Remove from Saved readings" : "Save axiom";
  }
}

function resultBookmark(runtime, target) {
  const button = makeButton("", () => {
    if (resultBookmarkBusy(runtime) || runtime.queued) return;
    runtime.bookmarkStatus.textContent = "";
    runtime.bookmarkStatus.removeAttribute("data-error");
    send(runtime, "axiom-bookmark", {
      target_key: target.target_key,
      active: !runtime.savedAxiomIds.has(target.bookmark_id),
    });
    syncResultBookmarks(runtime);
  });
  button.className = "result-bookmark";
  button.dataset.axiomBookmark = target.bookmark_id;
  button.dataset.targetKey = target.target_key;
  button.setAttribute("aria-label", `Bookmark axiom ${target.item_id}`);
  button.innerHTML = '<svg class="icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 3.25h10v14l-5-3.5-5 3.5z"/></svg>';
  return button;
}

function readingButton(runtime, target, label = "Read beside draft") {
  return makeButton(label, () => {
    const openLibrary = label === "Read beside draft" && !runtime.compact;
    runtime.activePane = "research";
    const tab = runtime.root.querySelector('[data-tab="reading"]');
    if (tab) tab.hidden = false;
    selectTab(runtime, "reading");
    renderPanel(runtime);
    if (runtime.reading?.focus?.target_key === target.target_key && target.target_key) {
      const passage = target.kind === "passage";
      const route = passage ? runtime.reading.focus.route : runtime.reading.focus.sheet_route;
      if (openLibrary && Object.keys(route || {}).length) {
        sendWritingReferenceAction(runtime, "reading-open", {destination: passage ? "source" : "sheet", item_id: target.item_id, target_key: target.target_key, beside: true});
      }
      return;
    }
    runtime.readingError = "";
    runtime.readingSignature = "";
    runtime.readingContent?.replaceChildren(element("p", "Opening reading…", "empty-results"));
    sendWritingReferenceAction(runtime, "read", {target_key: target.target_key || "", item_id: target.item_id || "", open_library: openLibrary});
  });
}

function linkButton(runtime, target) {
  const passageTarget = target.kind === "passage";
  const button = makeButton(passageTarget ? "Link passage" : "Link selection", () => {
    if (runtime.binder?.bookOverviewId) return linkBinderBookSelection(runtime, target);
    const passage = passageSelection(runtime);
    if (!passage) return;
    const quote = renderedText(runtime, runtime.range.cloneContents()).trim().slice(0, 3000) || passage.selection.text.trim();
    send(runtime, "link", {
      item_id: target.item_id || "",
      target_key: target.target_key || "",
      ...(target.history_item_id ? {history_item_id: target.history_item_id, work_id: target.work_id || "",
        history_scope: target.history_scope || "", history_route: target.history_route && {...target.history_route}} : {}),
      block_id: passage.blockId,
      quote,
      selection: passage.selection,
    });
  });
  button.dataset.linkPassage = "";
  button.title = `Highlight text in the draft to attach this ${passageTarget ? "source passage" : "axiom"}`;
  button.disabled = runtime.binder?.bookOverviewId ? !binderBookLinkSelection(runtime) : !passageSelection(runtime);
  if (runtime.binder?.bookOverviewId) button.title = "Highlight words in this chapter to attach this reference";
  return button;
}

function pointAtOffset(block, offset) {
  const walker = writingProseWalker(block);
  let node;
  while ((node = walker.nextNode())) {
    if (offset <= node.length) return [node, offset];
    offset -= node.length;
  }
  return offset === 0 ? [block, block.childNodes.length] : null;
}

function referenceRange(runtime, reference) {
  const location = reference.selection;
  if (!location) return null;
  const first = findBlock(runtime, reference.block_id);
  const last = findBlock(runtime, location.end_block_id);
  if (!first || !last) return null;
  const locate = (start, end) => {
    const blankPoint = first === last && start === 0 && end === 0 && !writingProseText(first);
    const startPoint = blankPoint ? [first, 0] : pointAtOffset(first, start);
    const endPoint = blankPoint ? startPoint : pointAtOffset(last, end);
    if (!startPoint || !endPoint) return null;
    const range = document.createRange();
    range.setStart(...startPoint);
    range.setEnd(...endPoint);
    return writingProseRange(range) === location.text ? range : null;
  };
  const saved = locate(location.start, location.end);
  if (saved || first !== last || !location.text) return saved;
  const text = writingProseText(first);
  const offset = text.indexOf(location.text);
  if (offset < 0 || text.indexOf(location.text, offset + 1) >= 0) return null;
  return locate(offset, offset + location.text.length);
}

function footnoteFocusIsNeutral(runtime, node) {
  const doc = runtime.paper.ownerDocument;
  return !node || node === doc.body || node === doc.documentElement || node === runtime.paper.getRootNode().host;
}

function installFootnoteFocusReturn(runtime) {
  const doc = runtime.paper.ownerDocument;
  const {signal} = runtime.controller;
  const cancel = () => {
    runtime.openedFootnoteFocus = null;
    runtime.pastedFootnoteCaret = null;
  };
  // A new pointer or focus gesture owns focus, even while the route loads.
  doc.addEventListener("pointerdown", cancel, {capture: true, signal});
  doc.addEventListener("focusin", event => {
    if (!runtime.openedFootnoteFocus && !runtime.pastedFootnoteCaret) return;
    const target = event.composedPath?.()[0] || event.target;
    if (footnoteFocusIsNeutral(runtime, target)) return;
    if (target !== runtime.openedFootnoteFocus?.marker) runtime.openedFootnoteFocus = null;
    if (target !== runtime.paper) runtime.pastedFootnoteCaret = null;
  }, {signal});
  doc.addEventListener("keydown", event => {
    const claim = runtime.pastedFootnoteCaret;
    if (!claim || claim.documentId !== runtime.docId || !runtime.navigationLocked ||
        event.key !== " " || !event.cancelable || event.defaultPrevented || event.isComposing ||
        event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
    const target = event.composedPath?.()[0] || event.target;
    if (target !== runtime.paper && !footnoteFocusIsNeutral(runtime, target)) return;
    event.preventDefault();
    claim.spaces += " ";
  }, {capture: true, signal});
  doc.defaultView?.addEventListener("blur", cancel, {signal});
}

function restoreOpenedFootnoteFocus(runtime, referenceId, success) {
  const claim = runtime.openedFootnoteFocus;
  if (!claim || claim.identity !== referenceId) return;
  if (!success) { runtime.openedFootnoteFocus = null; return; }
  requestAnimationFrame(() => {
    if (runtime.openedFootnoteFocus !== claim) return;
    runtime.openedFootnoteFocus = null;
    if (runtime.docId !== claim.documentId || !runtime.root.isConnected || runtime.paper.contentEditable !== "true") return;
    const active = runtime.paper.getRootNode().activeElement || runtime.paper.ownerDocument.activeElement;
    if (active !== claim.marker && !footnoteFocusIsNeutral(runtime, active)) return;
    const marker = [...runtime.paper.querySelectorAll(inlineFootnote)]
      .find(item => item.dataset.writingFootnote === claim.identity);
    marker?.focus({preventScroll: true});
  });
}

function restorePastedFootnoteCaret(runtime, acknowledgement) {
  const claim = runtime.pastedFootnoteCaret;
  runtime.pastedFootnoteCaret = null;
  const {paper} = runtime;
  if (!claim || claim.documentId !== runtime.docId || !runtime.root.isConnected || paper.contentEditable !== "true") return;
  const active = paper.getRootNode().activeElement || paper.ownerDocument.activeElement;
  if (active !== paper && !footnoteFocusIsNeutral(runtime, active)) return;

  // WebKit can blur the draft while the paste is saved. Restore the prose
  // caret after the new marker is painted, without scrolling the editor.
  const identity = acknowledgement?.citation_reference_id;
  const marker = identity && [...paper.querySelectorAll(inlineFootnote)]
    .find(item => item.dataset.writingFootnote === identity);
  const continuation = claim.continuationBlockId && findBlock(runtime, claim.continuationBlockId);
  const range = continuation ? paper.ownerDocument.createRange() : marker ? footnoteBoundary(marker, true) : claim.range;
  if (continuation) { range.selectNodeContents(continuation); range.collapse(true); }
  if (!rangeInPaper(paper, range)) return;
  restoreSelection(runtime, range);
  runtime.range = range.cloneRange();
  rememberSelection(runtime);
  if (claim.spaces && marker) insertWritingBoundaryText(runtime, claim.spaces, range);
}

function openFootnote(runtime, referenceId) {
  const reference = runtime.references?.find(item => item.id === referenceId);
  if (reference?.target.kind === "manual") {
    focusManualFootnote(runtime, referenceId);
    return;
  }
  if (writingSharedDocument(runtime.docId)) {
    const link = safeHref(reference?.shared_library_url);
    if (link) window.open(link, "_blank", "noopener,noreferrer");
    else {
      runtime.activePane = "research";
      selectTab(runtime, "references");
      renderPanel(runtime);
    }
    return;
  }
  const marker = [...runtime.paper.querySelectorAll(inlineFootnote)]
    .find(item => item.dataset.writingFootnote === referenceId);
  const active = runtime.paper.getRootNode().activeElement || runtime.paper.ownerDocument.activeElement;
  runtime.openedFootnoteFocus = marker && active === marker
    ? {identity: referenceId, documentId: runtime.docId, marker} : null;
  send(runtime, "axiom-footnote", {reference_id: referenceId});
}

function footnoteIdentity(reference) {
  return reference.target.item_id || reference.item_id || reference.target.label;
}

function numberFootnote(marker, reference, index) {
  const number = String(index + 1);
  marker.dataset.footnoteNumber = number;
  if (marker.textContent !== number) marker.textContent = number;
  marker.setAttribute("aria-label", reference.target.kind === "manual" ? `Edit footnote ${number}` :
    `Open route for footnote ${number}: ${footnoteIdentity(reference)}`);
}

function footnoteMarker(reference, index) {
  const marker = element("sup", undefined, "footnote-marker");
  marker.dataset.writingFootnote = reference.id;
  marker.title = reference.target.kind === "manual" ? "⌘-click to edit note · Option-drag to move" :
    "⌘-click to open reference · Option-drag to move";
  marker.setAttribute("role", "link");
  numberFootnote(marker, reference, index);
  marker.tabIndex = 0;
  return marker;
}

function writingFootnoteParts(reference, previous, mode) {
  const target = reference.target;
  if (target.kind === "manual") return [];
  const passage = target.kind === "passage";
  const clipboardPassage = target.clipboard_passage;
  const quotedPassage = passage && clipboardPassage?.quoted === true;
  if (passage && !quotedPassage && clipboardPassage?.label) return [
    {text: clipboardPassage.label, identity: true},
    ...(clipboardPassage.excerpt ? [{text: ` — “${clipboardPassage.excerpt}”`}] : []),
  ];
  const referenceId = footnoteIdentity(reference);
  const identity = referenceId || (passage ? "Source passage" : "CARE axiom");
  const source = target.academic_citation;
  const excerpt = passage && !quotedPassage ? shortenWritingPassage(source?.excerpt || target.text, 300) : "";
  const detailed = passage ? excerpt : target.text;
  if (!quotedPassage && mode === "compact") return [{text: identity, identity: true}];
  if (!quotedPassage && mode === "detailed") return [
    {text: identity, identity: true},
    ...(detailed ? [{text: " — " + detailed}] : []),
  ];
  const includeText = mode === "citation_id_text";
  if (reference.shared_citation && !source?.title) {
    let citation = String(reference.shared_citation);
    const text = String(passage ? excerpt : target.text || "").trim();
    // Portable editions may already have one selected style baked into their
    // citation. Remove only our exact trailing decorations before restyling.
    if (!passage && text && citation.endsWith(" — " + text)) citation = citation.slice(0, -(text.length + 3));
    if (!passage && referenceId && citation.endsWith(` [${referenceId}]`)) citation = citation.slice(0, -(referenceId.length + 3));
    const showId = referenceId && (quotedPassage || !passage && (mode === "citation_id" || includeText)) && !citation.includes(referenceId);
    return [
      {text: citation},
      ...(showId ? [{text: " "}, {text: `[${referenceId}]`, identity: true}] : []),
      ...(includeText && !quotedPassage && text && !citation.includes(text) ? [{text: " — " + text}] : []),
      ...(includeText && !passage && !text ? [{text: " — Axiom text not included in this shared reference.", unavailable: true}] : []),
    ];
  }
  const suffix = [];
  if (referenceId && (quotedPassage || (!passage && source?.title && (mode === "citation_id" || includeText)))) {
    suffix.push({text: " "}, {text: `[${referenceId}]`, identity: true});
  }
  if (excerpt && (!source?.page || includeText)) suffix.push({text: ` “${excerpt}”`});
  if (!passage && includeText) {
    const axiomText = String(detailed || "").trim();
    if (axiomText) suffix.push({text: ` — ${axiomText}`});
  }
  const period = text => /[.!?]$/.test(text) ? text : text + ".";
  if (!source?.title) return [
    {text: period(passage ? source?.locator || (quotedPassage ? "CARE source passage" : `CARE source passage ${identity}`) :
      `CARE axiom${referenceId ? " " + referenceId : ""}`)},
    ...suffix,
  ];
  const prior = previous?.target.academic_citation;
  const priorClipboard = previous?.target.clipboard_passage;
  const priorScholarly = priorClipboard?.quoted === true || (!priorClipboard && mode !== "compact" && mode !== "detailed");
  if (priorScholarly && source.source_key && source.source_key === prior?.source_key &&
      source.title === prior.title && source.locator && prior.locator) {
    const samePlace = !passage && source.locator_key && source.locator_key === prior.locator_key &&
      source.locator === prior.locator;
    return [{text: samePlace ? "Ibid." : period("Ibid., " + source.locator)}, ...suffix];
  }
  const tail = (source.details || "") + (source.locator ? ", " + source.locator : "");
  return [
    {text: source.lead || ""},
    {text: source.title, italic: true},
    {text: tail ? period(tail) : /[.!?]$/.test(source.title) ? "" : "."},
    ...suffix,
  ];
}

function appendWritingFootnote(parent, parts) {
  for (const part of parts) {
    if (!part.text) continue;
    if (part.italic) parent.append(element("em", part.text));
    else if (part.identity) parent.append(element("span", part.text, "footnote-id"));
    else if (part.unavailable) {
      const unavailable = element("span", part.text, "footnote-unavailable");
      unavailable.title = "Remove this link and relink the axiom to include its text.";
      parent.append(unavailable);
    }
    else parent.append(document.createTextNode(part.text));
  }
}

const footnoteNoteSelector = "[data-footnote-note]";
const printedFootnoteSelector = "[data-open-printed-footnote]";
const footnoteNoteCaret = "\u200b";
const footnoteCaretMemory = new WeakMap();

function setFootnoteNoteEditable(field, editable) {
  field.setAttribute("contenteditable", editable ? "plaintext-only" : "false");
  if (editable && field.contentEditable !== "plaintext-only") field.contentEditable = "true";
}

function plainFootnoteNote(text) {
  return text.replaceAll(footnoteNoteCaret, "").replace(/\r\n?/g, "\n");
}

function readFootnoteNote(field) {
  const text = plainFootnoteNote(field.textContent);
  return text && field.childElementCount ? plainFootnoteNote(field.innerText) : text;
}

function footnoteNoteDOMText(text) {
  return !text || text.endsWith("\n") ? text + footnoteNoteCaret : text;
}

function writeFootnoteNote(field, text) {
  field.textContent = footnoteNoteDOMText(text);
  field.toggleAttribute("data-note-space", /^\S/.test(text));
  field.toggleAttribute("data-note-empty", !text);
}

function footnoteNoteText(runtime, reference) {
  return plainFootnoteNote(runtime.footnoteNotes?.get(reference.id) ?? reference.note ?? "");
}

function footnoteNoteSelection(field, range = writingSelectionRange(field)) {
  if (!range) return footnoteCaretMemory.get(field) || null;
  const offset = (node, at) => {
    const prefix = range.cloneRange();
    prefix.selectNodeContents(field);
    prefix.setEnd(node, at);
    return prefix.toString().replaceAll(footnoteNoteCaret, "").length;
  };
  const selection = selectionFor(field);
  const position = {
    start: offset(range.startContainer, range.startOffset),
    end: offset(range.endContainer, range.endOffset),
    backward: !range.collapsed && selection.anchorNode === range.endContainer &&
      selection.anchorOffset === range.endOffset,
  };
  footnoteCaretMemory.set(field, position);
  return position;
}

function restoreFootnoteNoteSelection(field, position = null) {
  if (field.getRootNode().activeElement !== field) field.focus({preventScroll: true});
  const length = readFootnoteNote(field).length;
  const startOffset = Math.min(position?.start ?? length, length);
  const endOffset = Math.min(position?.end ?? length, length);
  footnoteCaretMemory.set(field, {start: startOffset, end: endOffset, backward: Boolean(position?.backward)});
  // The trailing character gives an empty line a visual caret stop. The
  // insertion point still belongs before it, so Backspace reaches the newline.
  const at = offset => pointAtOffset(field, length ? offset : field.textContent.length);
  const start = at(startOffset);
  const end = at(endOffset);
  const selection = selectionFor(field);
  if (!start || !end || !selection) return;
  if (selection.setBaseAndExtent) {
    selection.setBaseAndExtent(...(position?.backward ? end : start), ...(position?.backward ? start : end));
    return;
  }
  const range = field.ownerDocument.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  selection.removeAllRanges();
  selection.addRange(range);
}

function recordFootnoteNote(runtime, field) {
  runtime.footnoteInputEpoch = (runtime.footnoteInputEpoch || 0) + 1;
  const value = readFootnoteNote(field);
  const text = value.length > 10000 ? value.slice(0, 10000).replace(/[\ud800-\udbff]$/, "") : value;
  if (field.childElementCount || field.textContent !== footnoteNoteDOMText(text)) {
    const position = footnoteNoteSelection(field);
    writeFootnoteNote(field, text);
    restoreFootnoteNoteSelection(field, position);
  } else {
    field.toggleAttribute("data-note-space", /^\S/.test(text));
    field.toggleAttribute("data-note-empty", !text);
    footnoteNoteSelection(field);
  }
  runtime.footnoteNotes.set(field.dataset.footnoteNote, text);
  if (typeof captureWritingBrowserRecovery === "function") captureWritingBrowserRecovery(runtime, null, true);
  runtime.snapshot = null;
  const original = runtime.footnoteList.querySelector(
    `[data-footnote-note="${CSS.escape(field.dataset.footnoteNote)}"]`);
  if (original && original !== field) writeFootnoteNote(original, text);
  storeRecovery(runtime);
  scheduleSave(runtime);
  clearTimeout(runtime.footnoteLayoutTimer);
  runtime.footnoteLayoutTimer = setTimeout(() => refreshWritingA4(runtime), 180);
}

function replaceFootnoteNoteText(runtime, field, value, position = footnoteNoteSelection(field)) {
  const before = readFootnoteNote(field);
  const {start, end} = position || {start: before.length, end: before.length};
  const text = plainFootnoteNote(value);
  const caret = start + text.length;
  writeFootnoteNote(field, before.slice(0, start) + text + before.slice(end));
  restoreFootnoteNoteSelection(field, {start: caret, end: caret});
  recordFootnoteNote(runtime, field);
}

function editFootnoteNoteAtCaret(runtime, field, event) {
  if (event.defaultPrevented || event.cancelable === false || event.isComposing || runtime.composingFootnote ||
      event.metaKey || event.ctrlKey || event.altKey || !field.isContentEditable) return false;
  const type = event.inputType;
  const lineBreak = event.key === "Enter" || type === "insertParagraph" || type === "insertLineBreak";
  const backwards = event.key === "Backspace" || type === "deleteContentBackward";
  const forwards = event.key === "Delete" || type === "deleteContentForward";
  if (!lineBreak && (!(backwards || forwards) || event.shiftKey)) return false;
  const range = writingSelectionRange(field);
  const text = readFootnoteNote(field);
  let {start, end} = footnoteNoteSelection(field, range) || {start: text.length, end: text.length};
  if (lineBreak) {
    event.preventDefault();
    replaceFootnoteNoteText(runtime, field, "\n", {start, end});
    return true;
  }
  if (start === end) {
    const index = backwards ? start - 1 : end;
    if (index >= 0 && index < text.length) {
      if (range && text[index] !== "\n") return false;
      const characters = backwards ? text.slice(0, start) : text.slice(end);
      const adjacent = typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter(undefined, {granularity: "grapheme"}).segment(characters)
          .containing(backwards ? characters.length - 1 : 0)?.segment
        : Array.from(characters).at(backwards ? -1 : 0);
      if (backwards) start -= adjacent?.length || 0;
      else end += adjacent?.length || 0;
    }
  } else if (range && !text.slice(start, end).includes("\n")) return false;
  event.preventDefault();
  if (start !== end) replaceFootnoteNoteText(runtime, field, "", {start, end});
  return true;
}

function footnoteNoteKeyFallback(runtime, field, event) {
  if (event.defaultPrevented || event.isComposing || runtime.composingFootnote || event.metaKey || event.ctrlKey ||
      [...event.key].length !== 1 || !field.isContentEditable) return;
  const position = footnoteNoteSelection(field);
  const epoch = runtime.footnoteInputEpoch;
  setTimeout(() => {
    // A visible WebKit caret in a shadow root does not always accept native
    // typing. Use the remembered offsets only if the browser did not edit it.
    if (!event.defaultPrevented && !runtime.composingFootnote && epoch === runtime.footnoteInputEpoch &&
        field.isConnected && field.isContentEditable && field.getRootNode().activeElement === field) {
      replaceFootnoteNoteText(runtime, field, event.key, position);
    }
  }, 0);
}

function installFootnoteNotes(runtime) {
  const {root, controller: {signal}} = runtime;
  const fieldFor = event => event.target.closest(footnoteNoteSelector);
  root.addEventListener("click", event => {
    const row = event.target.closest("li[data-footnote-id]");
    if (event.detail !== 1 || event.target !== row) return;
    const selection = selectionFor(row);
    if (selection?.isCollapsed === false && row.contains(selection.anchorNode)) return;
    const field = row.querySelector(footnoteNoteSelector);
    if (!field?.isContentEditable) return;
    const tail = readFootnoteNote(field) || field.dataset.manualFootnote !== undefined ? field : row.querySelector(printedFootnoteSelector);
    const rect = [...tail.getClientRects()].at(-1);
    if (!rect || event.clientY < rect.top - 2 || event.clientY > rect.bottom + 2) return;
    const rtl = row.ownerDocument.defaultView.getComputedStyle(row).direction === "rtl";
    if (rtl ? event.clientX <= rect.left : event.clientX >= rect.right) restoreFootnoteNoteSelection(field);
  }, {signal});
  root.addEventListener("input", event => {
    const field = fieldFor(event);
    if (field && !event.isComposing && !runtime.composingFootnote) recordFootnoteNote(runtime, field);
  }, {signal});
  root.addEventListener("keydown", event => {
    const field = fieldFor(event);
    if (field) footnoteNoteKeyFallback(runtime, field, event);
  }, {signal});
  root.addEventListener("beforeinput", event => {
    const field = fieldFor(event);
    if (!field || event.isComposing || runtime.composingFootnote) return;
    if (editFootnoteNoteAtCaret(runtime, field, event)) return;
    if (event.inputType?.startsWith("format")) event.preventDefault();
    else if (event.inputType === "insertText" && event.cancelable && event.data && !writingSelectionRange(field)) {
      event.preventDefault();
      replaceFootnoteNoteText(runtime, field, event.data);
    }
  }, {signal});
  root.addEventListener("paste", event => {
    const field = fieldFor(event);
    if (!field) return;
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain");
    if (text) replaceFootnoteNoteText(runtime, field, text);
  }, {signal});
  root.addEventListener("drop", event => {
    if (fieldFor(event)) event.preventDefault();
  }, {signal});
  root.addEventListener("compositionstart", event => {
    const field = fieldFor(event);
    if (!field) return;
    runtime.composingFootnote = true;
    runtime.footnoteComposition = {field, text: readFootnoteNote(field), position: footnoteNoteSelection(field)};
    clearTimeout(runtime.saveTimer);
    runtime.saveTimer = 0;
  }, {signal});
  root.addEventListener("compositionend", event => {
    const field = fieldFor(event);
    if (!field) return;
    runtime.composingFootnote = false;
    const composition = runtime.footnoteComposition;
    runtime.footnoteComposition = null;
    if (event.data && composition?.field === field && composition.text === readFootnoteNote(field)) {
      replaceFootnoteNoteText(runtime, field, event.data, composition.position);
    } else recordFootnoteNote(runtime, field);
  }, {signal});
  root.addEventListener("focusin", event => {
    const field = fieldFor(event);
    if (field && !readFootnoteNote(field) && !writingSelectionRange(field)) restoreFootnoteNoteSelection(field);
  }, {signal});
  root.addEventListener("focusout", event => {
    if (!fieldFor(event) || runtime.replacingFootnoteFields) return;
    runtime.composingFootnote = false;
    runtime.footnoteComposition = null;
    scheduleSave(runtime, 0);
  }, {signal});
  signal.addEventListener("abort", () => clearTimeout(runtime.footnoteLayoutTimer), {once: true});
}

function reconcileFootnoteNotes(runtime, savedReferences) {
  if (!runtime.footnoteNotes?.size) return;
  const references = new Map(savedReferences.map(reference => [reference.id, reference]));
  const base = {...runtime.base.footnote_notes};
  for (const [identity, text] of runtime.footnoteNotes) {
    const reference = references.get(identity);
    if (!reference || (reference.note || "") === text) {
      runtime.footnoteNotes.delete(identity);
      delete base[identity];
      runtime.snapshot = null;
    }
  }
  runtime.base = {...runtime.base, footnote_notes: base};
}

function installFootnoteMode(runtime) {
  const control = runtime.footnoteModeButton;
  if (!control || !runtime.footnotes) return;
  const preferenceKey = "care-writing-footnote-style";
  const available = new Set(Array.from(control.options, option => option.value));
  let mode = "citation";
  try {
    const saved = localStorage.getItem(preferenceKey);
    if (available.has(saved)) mode = saved;
  } catch {
    // The scholarly default remains available when preferences are blocked.
  }
  runtime.footnotes.dataset.mode = control.value = mode;
  control.addEventListener("change", () => {
    const selected = available.has(control.value) ? control.value : "citation";
    runtime.footnotes.dataset.mode = selected;
    try {
      localStorage.setItem(preferenceKey, selected);
    } catch {
      // Apply the preference to the current editor even without storage.
    }
    paintFootnotes(runtime);
    refreshWritingA4(runtime);
  }, {signal: runtime.controller.signal});
}

function footnoteBoundary(marker, after = false) {
  const range = marker.ownerDocument.createRange();
  if (after) range.setStartAfter(marker);
  else range.setStartBefore(marker);
  range.collapse(true);
  return range;
}

function writingWholeFootnotes(range) {
  const {startContainer, startOffset, endContainer, endOffset} = range;
  const markerAt = node => (node.parentElement?.closest(inlineFootnote) || node.closest?.(inlineFootnote));
  const start = markerAt(startContainer);
  const end = markerAt(endContainer);
  if (!start && !end) return range;
  if (range.collapsed) {
    return footnoteBoundary(start, startOffset > 0);
  }
  const whole = range.cloneRange();
  // A partially selected number still carries the complete citation. An
  // endpoint touching the number's outside edge leaves the citation alone.
  if (start) whole.setStartBefore(start);
  if (end) whole.setEndAfter(end);
  if (start && startOffset === (startContainer.nodeType === Node.TEXT_NODE ? startContainer.length : startContainer.childNodes.length)) {
    whole.setStartAfter(start);
  }
  if (end && endOffset === 0) whole.setEndBefore(end);
  return whole;
}

function writingBoundaryCaret(paper, caret, includePageGaps = false) {
  if (!caret?.collapsed || paper.contentEditable !== "true") return null;
  const {startContainer: node, startOffset: offset} = caret;
  const marker = writingElement(node)?.closest(inlineFootnote);
  if (marker) return footnoteBoundary(marker, offset > 0);
  const atText = node.nodeType === Node.TEXT_NODE;
  let before = atText ? offset === 0 && node.previousSibling : node.childNodes[offset - 1];
  let after = atText ? offset === node.length && node.nextSibling : node.childNodes[offset];
  while (before?.nodeType === Node.TEXT_NODE && !before.length) before = before.previousSibling;
  while (after?.nodeType === Node.TEXT_NODE && !after.length) after = after.nextSibling;
  const boundary = includePageGaps ? inlineFootnote + "," + a4Break : inlineFootnote;
  if (before?.matches?.(boundary) || after?.matches?.(boundary) ||
      (!includePageGaps && (adjacentFootnote(paper, caret, true) || adjacentFootnote(paper, caret, false)))) {
    return caret.cloneRange();
  }
  return null;
}

function insertWritingBoundaryText(runtime, text, caret = writingSelectionRange(runtime.paper)) {
  const position = writingBoundaryCaret(runtime.paper, caret, true);
  if (!position) return false;

  // Native insertion next to an inline citation or page spacer can swallow
  // a space or put it inside the decoration. Insert at the prose boundary.
  beginWritingEdit(runtime, "insertText", caret);
  writeTextAtCaret(position, text);
  finishWritingBoundaryEdit(runtime, position);
  return true;
}

function writeTextAtCaret(position, text) {
  const container = position.startContainer;
  if (container.nodeType === Node.TEXT_NODE) {
    const index = position.startOffset;
    container.insertData(index, text);
    position.setStart(container, index + text.length);
  } else {
    const inserted = container.ownerDocument.createTextNode(text);
    position.insertNode(inserted);
    position.setStart(inserted, text.length);
  }
  position.collapse(true);
}

function finishWritingBoundaryEdit(runtime, position, identities = []) {
  const removed = identities.length && omitFootnotes(runtime, identities);
  restoreSelection(runtime, position);
  markEdited(runtime, true, removed || [], null, "insert");
  if (removed) {
    paintReferences(runtime);
    send(runtime, "delete-footnotes", {removed_footnotes: removed});
  }
  noteTyping(runtime);
}

function writingBreakUnit(paper, node) {
  const unit = writingElement(node)?.closest(`${writingParagraphSelector}, li, td, th`);
  return unit !== paper && paper.contains(unit) ? unit : null;
}

function writeBreakAtCaret(position, unit, soft) {
  const tail = position.cloneRange();
  tail.setEnd(unit, unit.childNodes.length);
  if (soft || unit.matches("pre, td, th")) {
    const remainder = tail.cloneContents();
    const terminal = !writingHistoryLength(remainder) && !remainder.querySelector(`${inlineFootnote}, hr, table, ul, ol`);
    const line = element("br");
    position.insertNode(line);
    // At the end of an editable block, the browser needs a trailing break
    // to display the caret on the line created by the authored break.
    if (terminal) line.after(element("br"));
    position.setStartAfter(line);
  } else {
    const remainder = tail.extractContents();
    const tag = unit.matches(writingHeadingSelector) && !writingHistoryLength(remainder) &&
      !remainder.querySelector(inlineFootnote) ? "p" : unit.localName;
    const next = element(tag);
    next.style.cssText = unit.style.cssText;
    next.style.removeProperty("--writing-a4-gap");
    // If a split moves the entire original paragraph, block normalization
    // can keep its original identity with the prose and its citation.
    if (unit.dataset.blockId) next.dataset.blockId = unit.dataset.blockId;
    next.append(remainder);
    for (const part of [unit, next]) {
      if (!writingHistoryLength(part) && !part.querySelector(`${inlineFootnote}, hr, table, ul, ol`)) {
        part.append(element("br"));
      }
    }
    unit.after(next);
    position.setStart(next, 0);
  }
  position.collapse(true);
}

function insertWritingFootnoteBreak(runtime, inputType, caret = writingSelectionRange(runtime.paper)) {
  const position = writingBoundaryCaret(runtime.paper, caret);
  const unit = position && writingBreakUnit(runtime.paper, position.startContainer);
  if (!unit) return false;
  beginWritingEdit(runtime, inputType, caret);
  writeBreakAtCaret(position, unit, inputType === "insertLineBreak");
  finishWritingBoundaryEdit(runtime, position);
  return true;
}

function replaceWritingFootnoteSelection(runtime, inputType, text, original, range) {
  const {paper} = runtime;
  const start = writingBreakUnit(paper, range.startContainer);
  const end = writingBreakUnit(paper, range.endContainer);
  if (!start || !end || (start !== end &&
      (start.parentNode !== end.parentNode || !start.matches(writingParagraphSelector) || !end.matches(writingParagraphSelector)))) return false;
  const identities = selectedFootnotes(paper, range).map(marker => marker.dataset.writingFootnote);
  if (identities.length && !canChangeFootnotes(runtime)) return true;
  beginWritingEdit(runtime, inputType, original);
  const position = range.cloneRange();
  if (start !== end) {
    // Join the surviving paragraph fragments as a normal text replacement
    // would, keeping the cursor at the join and the later formatting intact.
    const tail = position.cloneRange();
    tail.collapse(false);
    tail.setEnd(end, end.childNodes.length);
    const remainder = tail.extractContents();
    position.deleteContents();
    end.remove();
    position.setStart(start, start.childNodes.length);
    start.append(remainder);
  } else position.deleteContents();
  position.collapse(true);
  if (inputType === "insertText") {
    if (text) writeTextAtCaret(position, text);
  } else writeBreakAtCaret(position, start, inputType === "insertLineBreak");
  finishWritingBoundaryEdit(runtime, position, identities);
  return true;
}

function keepFootnoteOnTerminalLine(anchor) {
  const {startContainer, startOffset} = anchor;
  const inText = startContainer.nodeType === Node.TEXT_NODE;
  if (inText && startContainer.data.slice(0, startOffset).trim()) return anchor;
  let previous = inText ? startContainer.previousSibling : startContainer.childNodes[startOffset - 1];
  while (previous?.matches?.(inlineFootnote)) previous = previous.previousSibling;
  if (previous?.localName !== "br") return anchor;
  let prose = previous.previousSibling;
  while (prose?.matches?.(inlineFootnote)) prose = prose.previousSibling;
  if (!prose?.textContent.trim()) return anchor;
  const line = previous.closest("p, div, h1, h2, h3, h4, h5, h6, li, blockquote, pre, td, th");
  if (!line) return anchor;
  const remainder = anchor.cloneRange();
  remainder.setEnd(line, line.childNodes.length);
  if (writingProseRange(remainder).trim()) return anchor;

  // A trailing line break still belongs to the draft. A citation placed at
  // its empty end belongs with the prose on the preceding line.
  const before = anchor.cloneRange();
  before.setStartBefore(previous);
  before.collapse(true);
  return before;
}

function normalizedFootnoteAnchor(runtime, position) {
  let anchor = keepFootnoteOnTerminalLine(position);
  const block = topBlock(runtime.paper, anchor.startContainer);
  if (!block) return anchor;
  const prefix = anchor.cloneRange();
  prefix.selectNodeContents(runtime.paper);
  prefix.setEnd(anchor.startContainer, anchor.startOffset);
  const remainder = anchor.cloneRange();
  remainder.setEnd(runtime.paper, runtime.paper.childNodes.length);
  const before = writingProseRange(prefix);
  const visible = before.trimEnd();
  if (visible && !writingProseRange(remainder).trim()) {
    const point = pointAtOffset(runtime.paper, visible.length);
    if (point) {
      const between = anchor.cloneRange();
      between.setStart(...point);
      between.setEnd(anchor.startContainer, anchor.startOffset);
      const blankLines = between.cloneContents().querySelector("br, p, div, h1, h2, h3, h4, h5, h6, li, blockquote, pre");
      if (writingProseRange(between) || blankLines) {
        anchor = anchor.cloneRange();
        anchor.setStart(...point);
        anchor.collapse(true);
      }
    }
  }
  const paragraph = writingLogicalParagraph(runtime.paper, anchor.startContainer);
  if (!paragraph) return anchor;
  const left = anchor.cloneRange();
  left.selectNodeContents(paragraph);
  left.setEnd(anchor.startContainer, anchor.startOffset);
  const right = anchor.cloneRange();
  right.setEnd(paragraph, paragraph.childNodes.length);
  for (const br of paragraph.querySelectorAll("br")) {
    if (footnoteBoundary(br).compareBoundaryPoints(Range.START_TO_START, anchor) >= 0) {
      right.setEndBefore(br);
      break;
    }
  }
  const leftText = writingProseRange(left);
  const word = /^[\p{L}\p{N}\p{M}_'’‐‑–-]+[.,!?;:…»”’")\]}]*/u.exec(writingProseRange(right));
  if (!/[\p{L}\p{N}\p{M}_]$/u.test(leftText) || !word ||
      !/^[\p{L}\p{N}\p{M}_]/u.test(word[0])) return anchor;
  const end = pointAtOffset(paragraph, leftText.length + word[0].length);
  if (!end) return anchor;
  const afterWord = anchor.cloneRange();
  afterWord.setStart(...end);
  afterWord.collapse(true);
  return afterWord;
}

function footnoteLocation(paper, range) {
  const point = writingHistoryPoint(paper, range.startContainer, range.startOffset);
  return point?.blockId ? [point.blockId, point.position] : null;
}

function savedFootnoteAnchor(runtime, reference) {
  if (reference.marker_offset != null) {
    const point = writingHistoryBoundary(runtime, {
      blockId: reference.block_id, position: reference.marker_offset, forward: false,
    });
    if (point) {
      const anchor = document.createRange();
      anchor.setStart(...point);
      anchor.collapse(true);
      return anchor;
    }
  }
  let anchor = referenceRange(runtime, reference);
  const block = !anchor && !reference.selection && findBlock(runtime, reference.block_id);
  if (block && block.localName !== "hr") {
    const container = ["ul", "ol"].includes(block.localName) ? block.lastElementChild || block : block;
    anchor = document.createRange();
    anchor.selectNodeContents(container);
  }
  anchor?.collapse(false);
  return anchor;
}

function footnotePositions(runtime, movedId, allPositions = null, {compareSaved = true} = {}) {
  const {paper} = runtime;
  const references = new Map(runtime.references.map(reference => [reference.id, reference]));
  const markers = [...paper.querySelectorAll(inlineFootnote)].map((marker, order) => ({
    identity: marker.dataset.writingFootnote, location: footnoteLocation(paper, footnoteBoundary(marker)), order,
  }));
  const moved = movedId && markers.find(marker => marker.identity === movedId)?.location;
  const positions = {};
  for (const {identity, location, order} of markers) {
    const reference = references.get(identity);
    if (!reference || !location) continue;
    if (allPositions) allPositions[identity] = [...location, order];
    if (!compareSaved) continue;
    const saved = savedFootnoteAnchor(runtime, reference);
    const [blockId, offset] = location;
    const [savedBlock, savedOffset] = saved && footnoteLocation(paper, saved) || [];
    const sharesDropPoint = moved?.[0] === blockId && moved[1] === offset;
    if (sharesDropPoint || blockId !== savedBlock || offset !== savedOffset ||
        (reference.marker_order != null && reference.marker_order !== order)) {
      positions[identity] = [blockId, offset, order];
    }
  }
  return positions;
}

function adjacentFootnote(paper, caret, backwards) {
  const block = topBlock(paper, caret.startContainer);
  if (!block) return null;
  const paragraph = writingLogicalParagraph(paper, caret.startContainer);
  const offset = writingHistoryPoint(paper, caret.startContainer, caret.startOffset)?.position;
  const markers = [...block.querySelectorAll(inlineFootnote)]
    .filter(marker => writingLogicalParagraph(paper, marker) === paragraph);
  if (backwards) markers.reverse();
  return markers.find(marker => {
    const edge = footnoteBoundary(marker, backwards);
    const order = caret.compareBoundaryPoints(Range.START_TO_START, edge);
    return (backwards ? order >= 0 : order <= 0)
      && writingHistoryPoint(paper, edge.startContainer, edge.startOffset)?.position === offset;
  }) || null;
}

function selectedFootnotes(paper, range) {
  if (!range || range.collapsed) return [];
  const first = range.cloneRange();
  const last = range.cloneRange();
  first.collapse(true);
  last.collapse(false);
  return [...paper.querySelectorAll(inlineFootnote)].filter(marker =>
    first.compareBoundaryPoints(Range.START_TO_START, footnoteBoundary(marker)) <= 0
    && last.compareBoundaryPoints(Range.START_TO_START, footnoteBoundary(marker, true)) >= 0);
}

function writingA4GapInRange(paper, range) {
  const block = topBlock(paper, range.startContainer);
  if (!block || topBlock(paper, range.endContainer) !== block) return null;
  return [...block.querySelectorAll(a4Break)].find(gap => range.intersectsNode(gap)) || null;
}

function writingA4GapForDeletion(paper, range, marker, backwards) {
  if (!range) return null;
  if (!range.collapsed) {
    const start = writingHistoryPoint(paper, range.startContainer, range.startOffset);
    const end = writingHistoryPoint(paper, range.endContainer, range.endOffset);
    if (start?.position == null || start.blockId !== end?.blockId || start.position !== end.position) return null;
    return writingA4GapInRange(paper, range);
  }
  if (!marker) return null;
  const edge = footnoteBoundary(marker, backwards);
  const between = range.cloneRange();
  if (backwards) between.setStart(edge.startContainer, edge.startOffset);
  else between.setEnd(edge.startContainer, edge.startOffset);
  return writingA4GapInRange(paper, between);
}

function clickedWritingA4Gap(runtime, event) {
  if (!runtime.a4?.active || event.detail !== 1 || event.target.closest(inlineFootnote)) return false;
  const selection = writingSelectionRange(runtime.paper);
  if (selection && !selection.collapsed) return false;
  const {clientX: x, clientY: y} = event;
  return runtime.a4.layoutNodes?.some(node => {
    if (!node.matches(a4Break)) return false;
    const {top, right, bottom, left} = node.getBoundingClientRect();
    return x >= left && x < right && y >= top && y < bottom;
  }) || false;
}

function removedByNativeFootnoteEdit(runtime, inputType, selection) {
  const removed = new Set(selection?.identities);
  const preserved = new Set(selection?.preserved);
  // In A4 mode WebKit can remove a widget while editing a synthetic gap.
  // Only a deliberate caret action or selected citation can remove its link.
  if (!runtime.a4?.active && (selection || inputType?.startsWith("delete"))) {
    const remaining = new Set([...runtime.paper.querySelectorAll(inlineFootnote)].map(marker => marker.dataset.writingFootnote));
    for (const identity of runtime.paintedFootnotes || []) {
      if (!remaining.has(identity) && !preserved.has(identity)) removed.add(identity);
    }
  }
  return [...removed];
}

function canChangeFootnotes(runtime) {
  if (writingSharedDocument(runtime.docId)) {
    const state = runtime.collaboration;
    if (!state || state.conflict || state.operation || state.outgoing || !writingCollaborationEditable(runtime)) {
      writingSharedNotice(runtime, state?.conflict ? "Resolve the shared draft conflict before editing its footnotes."
        : "Wait for shared edits to sync before changing a footnote.");
      return false;
    }
  }
  if (!runtime.navigationLocked &&
      (!runtime.pending || !runtime.queued || ["scan", "scan-deeper"].includes(runtime.queued.type))) return true;
  status(runtime, "Wait for the current draft action, then edit the footnote.");
  return false;
}

function omitFootnotes(runtime, identities) {
  runtime.removingFootnotes = new Set(identities);
  for (const marker of runtime.paper.querySelectorAll(inlineFootnote)) {
    if (runtime.removingFootnotes.has(marker.dataset.writingFootnote)) marker.remove();
  }
  runtime.references = runtime.references.filter(reference => !runtime.removingFootnotes.has(reference.id));
  return [...runtime.removingFootnotes];
}

function deleteFootnotes(runtime, identities, caret, keepPrintedFocus = false) {
  if (runtime.editHistory) beginWritingEdit(runtime, "deleteFootnote", caret || writingSelectionRange(runtime.paper) || runtime.range);
  const removed_footnotes = omitFootnotes(runtime, identities);
  if (caret) restoreSelection(runtime, caret);
  rememberSelection(runtime);
  runtime.snapshot = null;
  paintReferences(runtime);
  updatePaper(runtime);
  if (runtime.editHistory) rememberWritingEdit(runtime, removed_footnotes);
  send(runtime, "delete-footnotes", keepPrintedFocus ? {removed_footnotes, keep_printed_focus: true} : {removed_footnotes});
}

function printedFootnotesSurface(runtime) {
  return runtime.a4?.active ? runtime.a4.pages : runtime.footnoteList;
}

function selectedPrintedFootnotes(runtime) {
  const printed = printedFootnotesSurface(runtime);
  const selection = writingSelectionRange(printed);
  if (!selection || selection.collapsed) return [];
  const start = selection.cloneRange();
  const end = selection.cloneRange();
  start.collapse(true);
  end.collapse(false);
  return [...printed.querySelectorAll(printedFootnoteSelector)].filter(link => {
    const linkStart = link.ownerDocument.createRange();
    linkStart.selectNodeContents(link);
    const linkEnd = linkStart.cloneRange();
    linkStart.collapse(true);
    linkEnd.collapse(false);
    return start.compareBoundaryPoints(Range.START_TO_START, linkEnd) < 0 &&
      end.compareBoundaryPoints(Range.START_TO_START, linkStart) > 0;
  }).map(link => link.dataset.openPrintedFootnote);
}

function removePrintedFootnotes(runtime, identities) {
  if (runtime.navigationLocked || !canChangeFootnotes(runtime)) return;
  const removed = new Set(identities.filter(identity => runtime.references.some(reference => reference.id === identity)));
  if (!removed.size) return;
  const printed = printedFootnotesSurface(runtime);
  const links = [...printed.querySelectorAll(printedFootnoteSelector)];
  const index = links.findIndex(link => removed.has(link.dataset.openPrintedFootnote));
  const survives = link => !removed.has(link.dataset.openPrintedFootnote);
  const neighbor = (links.slice(index + 1).find(survives) ||
    links.slice(0, Math.max(0, index)).reverse().find(survives))?.dataset.openPrintedFootnote;
  const marker = !neighbor && [...runtime.paper.querySelectorAll(inlineFootnote)]
    .find(item => removed.has(item.dataset.writingFootnote));
  const documentId = runtime.docId;
  deleteFootnotes(runtime, [...removed], marker ? footnoteBoundary(marker) : null, Boolean(neighbor));
  if (neighbor) requestAnimationFrame(() => {
    if (!runtime.root.isConnected || runtime.docId !== documentId) return;
    printed.querySelector(`[data-open-printed-footnote="${CSS.escape(neighbor)}"]`)?.focus({preventScroll: true});
  });
}

function deletePrintedFootnoteSelection(runtime, event, focused = null) {
  if (event.defaultPrevented || !["Backspace", "Delete"].includes(event.key) || event.isComposing ||
      event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  const target = event.composedPath?.()[0] || event.target;
  if (runtime.paper.contains(target) || target?.closest?.("input, textarea, select") ||
      (target?.isContentEditable && !target.closest(footnoteNoteSelector))) return false;
  const identities = selectedPrintedFootnotes(runtime);
  if (!identities.length && focused) identities.push(focused.dataset.openPrintedFootnote);
  if (!identities.length && (!target?.closest?.("li[data-footnote-id]") || target.isContentEditable ||
      !printedFootnotesSurface(runtime).contains(target))) return false;
  event.preventDefault();
  if (identities.length) removePrintedFootnotes(runtime, identities);
  return true;
}

function footnoteNativeEditRange(paper, event) {
  const target = event.getTargetRanges?.().find(range => rangeInPaper(paper, range));
  if (!target) return null;
  const range = paper.ownerDocument.createRange();
  range.setStart(target.startContainer, target.startOffset);
  range.setEnd(target.endContainer, target.endOffset);
  return range;
}

function footnoteParagraphJoin(paper, range, authoredSelection) {
  if (!range || range.collapsed || (authoredSelection && !authoredSelection.collapsed) ||
      writingLogicalParagraph(paper, range.startContainer) ===
      writingLogicalParagraph(paper, range.endContainer)) return false;
  const start = writingHistoryPoint(paper, range.startContainer, range.startOffset);
  const end = writingHistoryPoint(paper, range.endContainer, range.endOffset);
  if (!start?.blockId || !end?.blockId) return false;
  if (start.blockId === end.blockId) return start.position === end.position;
  return !writingProseRange(range) && !range.cloneContents().querySelector("br, hr, table");
}

function writingBackspaceCaret(runtime, event, authoredSelection, native) {
  if (event.inputType !== "deleteContentBackward" || event.isComposing || runtime.composing ||
      (authoredSelection && !authoredSelection.collapsed)) return null;
  const {paper} = runtime;
  const caret = authoredSelection || native;
  if (!rangeInPaper(paper, caret)) return null;
  const at = authoredSelection?.startContainer || native?.endContainer;
  const paragraph = writingLogicalParagraph(paper, at);
  let anchor;
  let preserved = [];
  if (paragraph && ["p", "div"].includes(paragraph.localName) && !writingProseText(paragraph) &&
      !paragraph.closest("li, td, th") && !paragraph.querySelector("hr, table, ul, ol")) {
    let previous = paragraph.previousSibling;
    while (previous && (previous.matches?.(a4Break) || previous.nodeType === Node.TEXT_NODE && !previous.data)) {
      previous = previous.previousSibling;
    }
    if (previous?.matches?.("p, div, h1, h2, h3, h4, h5, h6, blockquote, pre")) {
      anchor = paper.ownerDocument.createRange();
      anchor.selectNodeContents(previous);
      anchor.collapse(false);
      preserved = [...previous.querySelectorAll(inlineFootnote), ...paragraph.querySelectorAll(inlineFootnote)]
        .map(marker => marker.dataset.writingFootnote);
    }
  }
  if (!anchor && native && !native.collapsed && !writingProseRange(native) &&
      writingLogicalParagraph(paper, native.startContainer) === writingLogicalParagraph(paper, native.endContainer) &&
      native.cloneContents().querySelectorAll("br").length === 1) {
    // Deleting an empty hard line can have the same WebKit caret-affinity
    // problem as joining an empty paragraph. The authored break remains a
    // normal native deletion; only its resulting insertion point is repaired.
    anchor = native.cloneRange();
    anchor.collapse(true);
    preserved = selectedFootnotes(paper, native).map(marker => marker.dataset.writingFootnote);
  }
  if (!anchor) return null;
  const point = writingHistoryPoint(paper, anchor.startContainer, anchor.startOffset);
  return point?.blockId ? {documentId: runtime.docId, point, range: anchor, preserved} : null;
}

function restoreWritingBackspaceCaret(runtime, saved) {
  if (runtime.docId !== saved.documentId || runtime.paper.contentEditable !== "true") return;
  const point = writingHistoryBoundary(runtime, {...saved.point, forward: false});
  let caret = saved.range;
  if (point) {
    caret = runtime.paper.ownerDocument.createRange();
    caret.setStart(...point);
    caret.collapse(true);
  }
  if (!rangeInPaper(runtime.paper, caret)) return;
  // Repainting may have replaced a noneditable number removed during the
  // native join. Stay after that surviving number, ready for a deliberate
  // following Backspace, rather than restoring a stale before-widget edge.
  const preserved = new Set(saved.preserved);
  for (const marker of runtime.paper.querySelectorAll(inlineFootnote)) {
    if (!preserved.has(marker.dataset.writingFootnote)) continue;
    const location = footnoteLocation(runtime.paper, footnoteBoundary(marker));
    if (location?.[0] === saved.point.blockId && location[1] === saved.point.position) {
      caret = footnoteBoundary(marker, true);
    }
  }
  restoreSelection(runtime, caret);
  rememberSelection(runtime);
}

function editFootnoteAtCaret(runtime, event) {
  if (event.defaultPrevented || !event.cancelable || runtime.paper.contentEditable !== "true" ||
      runtime.composing || event.isComposing) return false;
  const backwards = event.key === "Backspace" || event.inputType === "deleteContentBackward";
  const deletion = backwards || event.key === "Delete" || event.inputType === "deleteContentForward";
  const arrow = event.key === "ArrowLeft" || event.key === "ArrowRight";
  if (!deletion) runtime.clickedA4Gap = false;
  if ((!deletion && !arrow) || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
  const focused = event.target.closest?.(inlineFootnote);
  const native = footnoteNativeEditRange(runtime.paper, event);
  const authoredSelection = writingSelectionRange(runtime.paper);
  const selection = authoredSelection && !authoredSelection.collapsed ? authoredSelection : native || authoredSelection;
  const range = selection && writingWholeFootnotes(selection);
  const joining = native && footnoteParagraphJoin(runtime.paper, native, authoredSelection);
  const selected = deletion && !range?.collapsed && selectedFootnotes(runtime.paper, range);
  if (!focused && selected?.length && !joining) {
    const first = writingHistoryPoint(runtime.paper, range.startContainer, range.startOffset);
    const last = writingHistoryPoint(runtime.paper, range.endContainer, range.endOffset);
    if (first?.blockId && first.blockId === last?.blockId && first.position === last.position) {
      event.preventDefault();
      if (canChangeFootnotes(runtime)) {
        const caret = range.cloneRange();
        caret.collapse(true);
        deleteFootnotes(runtime, selected.map(marker => marker.dataset.writingFootnote), caret);
      }
      return true;
    }
  }
  const inline = authoredSelection?.collapsed &&
    (authoredSelection.startContainer.parentElement?.closest(inlineFootnote) ||
      authoredSelection.startContainer.closest?.(inlineFootnote));
  const marker = focused || inline || (range?.collapsed &&
    adjacentFootnote(runtime.paper, range, arrow ? event.key === "ArrowLeft" : backwards));
  if (joining) return false;
  if (deletion && runtime.a4?.active) {
    // The pointer can resolve to the nearest inline marker when the user
    // clicks the blank area. Wait for an explicit caret placement or edit.
    if (runtime.clickedA4Gap && !focused && !native) {
      event.preventDefault();
      return true;
    }
    const gap = !focused && writingA4GapForDeletion(runtime.paper, range, marker, backwards);
    if (gap) {
      event.preventDefault();
      restoreSelection(runtime, footnoteBoundary(gap, !backwards));
      return true;
    }
  }
  if (!marker) return false;
  event.preventDefault();
  if (deletion) {
    if (canChangeFootnotes(runtime)) deleteFootnotes(runtime, [marker.dataset.writingFootnote], footnoteBoundary(marker));
  }
  else restoreSelection(runtime, footnoteBoundary(marker, event.key === "ArrowRight"));
  return true;
}

function writingTextRangeAtPoint(paper, event, scale = 1) {
  const doc = paper.ownerDocument;
  const root = paper.getRootNode();
  const {clientX: x, clientY: y} = event;
  let hit = event.composedPath?.().find(node => node.nodeType === Node.ELEMENT_NODE && paper.contains(node)) || event.target;
  let paragraph = hit && writingLogicalParagraph(paper, hit);
  if (!paragraph) {
    hit = root.elementFromPoint?.(x, y);
    paragraph = hit && paper.contains(hit) && writingLogicalParagraph(paper, hit);
  }
  if (!paragraph || !paper.contains(paragraph) || typeof Intl.Segmenter !== "function") return null;
  const excluded = `${inlineFootnote},${a4Break},[contenteditable=false]`;
  const walker = doc.createTreeWalker(paragraph, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      return node.matches(excluded) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    },
  });
  const probe = doc.createRange();
  let nearest = null;
  // Stay within the paragraph under the pointer, even for a large imported draft.
  for (let node = walker.nextNode(), visited = 0; node && visited < 256; node = walker.nextNode(), visited++) {
    if (!node.length) continue;
    probe.selectNodeContents(node);
    const rects = probe.getClientRects();
    let from = 0;
    let to = rects.length;
    while (from < to) {
      const middle = (from + to) >>> 1;
      if (rects[middle].bottom < y) from = middle + 1;
      else to = middle;
    }
    const style = doc.defaultView.getComputedStyle(node.parentElement);
    const lineHeight = (parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2 || 0) * scale;
    for (const line of [rects[from], rects[from - 1]]) {
      if (!line?.height) continue;
      const tolerance = Math.max(2 * scale, (lineHeight - line.height) / 2);
      if (y < line.top - tolerance || y > line.bottom + tolerance) continue;
      const distance = Math.max(line.left - x, 0, x - line.right) + Math.max(line.top - y, 0, y - line.bottom);
      if (!nearest || distance < nearest.distance) nearest = {node, line, distance};
    }
  }
  if (!nearest) return null;
  const {node, line} = nearest;
  const glyphAt = offset => {
    probe.setStart(node, offset);
    probe.setEnd(node, Math.min(node.length, offset + 1));
    return probe.getBoundingClientRect();
  };
  const boundary = test => {
    let from = 0;
    let to = node.length;
    while (from < to) {
      const middle = (from + to) >>> 1;
      if (test(glyphAt(middle))) to = middle;
      else from = middle + 1;
    }
    return from;
  };
  const first = boundary(rect => rect.bottom > line.top + .5);
  const end = boundary(rect => rect.top >= line.bottom - .5);
  const segments = new Intl.Segmenter(undefined, {granularity: "grapheme"}).segment(node.data);
  const rtl = doc.defaultView.getComputedStyle(node.parentElement).direction === "rtl";
  let best = null;
  let offset = first;
  for (let visited = 0; offset < end && visited < 512; visited++) {
    const segment = segments.containing(offset);
    if (!segment) break;
    const finish = segment.index + segment.segment.length;
    probe.setStart(node, segment.index);
    probe.setEnd(node, finish);
    const glyph = probe.getBoundingClientRect();
    if (glyph.width && glyph.height && glyph.bottom > line.top && glyph.top < line.bottom) {
      for (const [at, fallback] of [[segment.index, rtl ? glyph.right : glyph.left], [finish, rtl ? glyph.left : glyph.right]]) {
        probe.setStart(node, at);
        probe.collapse(true);
        const caret = [...probe.getClientRects()].find(rect => rect.height && y >= rect.top && y <= rect.bottom);
        const distance = Math.abs(x - (caret?.left ?? fallback));
        if (!best || distance < best.distance) best = {offset: at, distance};
      }
    }
    offset = finish;
  }
  if (!best || offset < end) return null;
  const range = doc.createRange();
  range.setStart(node, best.offset);
  range.collapse(true);
  return range;
}

function writingRangeAtPoint(paper, event, scale = 1) {
  const doc = paper.ownerDocument;
  const root = paper.getRootNode();
  const {clientX: x, clientY: y} = event;
  const valid = range => rangeInPaper(paper, range) && topBlock(paper, range.startContainer) &&
    !writingElement(range.startContainer)?.closest(a4Break);
  let range;
  try {
    const point = root === doc ? doc.caretPositionFromPoint?.(x, y) :
      doc.caretPositionFromPoint?.(x, y, {shadowRoots: [root]});
    if (point && paper.contains(point.offsetNode)) {
      range = doc.createRange();
      range.setStart(point.offsetNode, point.offset);
    }
  } catch {}
  if (!valid(range)) try {
    range = root.caretRangeFromPoint?.(x, y);
  } catch {}
  if (!valid(range) && root !== doc) try {
    range = doc.caretRangeFromPoint?.(x, y);
  } catch {}
  if (!valid(range)) range = writingTextRangeAtPoint(paper, event, scale);
  if (!valid(range)) {
    const selection = writingSelectionRange(paper);
    const rect = selection?.collapsed && selection.getBoundingClientRect();
    if (rect && Math.abs(rect.left - x) < 16 && y >= rect.top && y <= rect.bottom) range = selection.cloneRange();
  }
  if (!valid(range)) return null;
  range?.collapse(true);
  return range;
}

function dropFootnote(runtime, event) {
  const marker = runtime.draggingFootnote;
  if (!marker) return false;
  event.preventDefault();
  runtime.draggingFootnote = null;
  if (runtime.paper.contentEditable !== "true" || !runtime.paper.contains(marker) || !canChangeFootnotes(runtime)) return true;
  const {paper} = runtime;
  let range = writingRangeAtPoint(paper, event, runtime.a4?.scale || 1);
  if (!rangeInPaper(paper, range) || !topBlock(paper, range.startContainer)) return true;
  const atMarker = writingElement(range.startContainer)?.closest(inlineFootnote);
  if (atMarker === marker) return true;
  if (atMarker) {
    const box = atMarker.getBoundingClientRect();
    range = footnoteBoundary(atMarker, event.clientX > (box.left + box.right) / 2);
  }
  range = normalizedFootnoteAnchor(runtime, range);
  beginWritingEdit(runtime, "moveFootnote", range);
  range.insertNode(marker);
  restoreSelection(runtime, footnoteBoundary(marker, true));
  rememberSelection(runtime);
  runtime.snapshot = null;
  updatePaper(runtime);
  rememberWritingEdit(runtime);
  send(runtime, "move-footnote", {reference_id: marker.dataset.writingFootnote});
  return true;
}

function installFootnotePointerDrag(runtime) {
  const {paper, controller: {signal}} = runtime;
  const doc = paper.ownerDocument;
  let gesture = null;
  let suppressClick = false;
  const finish = () => {
    const current = gesture;
    gesture = null;
    runtime.footnotePointerDragging = false;
    if (!current?.moved) return current;
    paper.style.cursor = current.cursor;
    current.marker.style.opacity = current.opacity;
    if (paper.hasPointerCapture?.(current.pointer)) paper.releasePointerCapture(current.pointer);
    return current;
  };
  paper.addEventListener("pointerdown", event => {
    suppressClick = false;
    if (event.button !== 0 || event.isPrimary === false || event.pointerType === "touch" ||
        paper.contentEditable !== "true" || runtime.navigationLocked) return;
    const marker = event.target.closest?.(inlineFootnote);
    if (!event.altKey || !marker || !paper.contains(marker)) return;
    finish();
    gesture = {marker, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false};
  }, {signal});
  doc.addEventListener("pointermove", event => {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (!gesture.moved) {
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 6) return;
      if (!canChangeFootnotes(runtime)) { finish(); return; }
      gesture.moved = true;
      gesture.cursor = paper.style.cursor;
      gesture.opacity = gesture.marker.style.opacity;
      paper.style.cursor = "grabbing";
      gesture.marker.style.opacity = ".55";
      runtime.footnotePointerDragging = true;
      try { paper.setPointerCapture?.(gesture.pointer); } catch {}
    }
    event.preventDefault();
  }, {signal});
  doc.addEventListener("pointerup", event => {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    const current = finish();
    if (!current.moved) return;
    suppressClick = true;
    runtime.draggingFootnote = current.marker;
    dropFootnote(runtime, event);
  }, {signal});
  doc.addEventListener("pointercancel", event => {
    if (gesture?.pointer === event.pointerId) {
      if (gesture.moved) suppressClick = true;
      finish();
    }
  }, {signal});
  doc.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !gesture?.moved) return;
    event.preventDefault();
    event.stopPropagation();
    suppressClick = true;
    finish();
  }, {signal, capture: true});
  paper.addEventListener("dragstart", () => {
    // Native dragging takes over only before the pointer gesture activates.
    if (!gesture?.moved) finish();
  }, {signal});
  paper.addEventListener("click", event => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopPropagation();
  }, {signal, capture: true});
  doc.defaultView?.addEventListener("blur", finish, {signal});
  signal.addEventListener("abort", finish, {once: true});
}

function paintFootnotes(runtime) {
  if (!runtime.footnotes || !runtime.footnoteList) return;
  if (runtime.footnoteModeButton) runtime.footnoteModeButton.hidden = !runtime.docId;
  const current = new Map();
  const references = new Set(runtime.references.map(reference => reference.id));
  for (const marker of runtime.paper.querySelectorAll(inlineFootnote)) {
    const identity = marker.dataset.writingFootnote;
    if (!references.has(identity) || current.has(identity)) marker.remove();
    else current.set(identity, marker);
  }
  const notes = runtime.references.map(reference => {
    const marker = current.get(reference.id);
    const position = marker ? footnoteBoundary(marker) : savedFootnoteAnchor(runtime, reference);
    // An existing marker is already anchored in the draft. Normalising it
    // again while typing can move it across a just-inserted space.
    const anchor = marker || reference.target.kind === "manual" ? position : position && normalizedFootnoteAnchor(runtime, position);
    return {reference, anchor, marker, move: anchor !== position};
  }).sort((left, right) => {
    if (!left.anchor) return right.anchor ? 1 : 0;
    if (!right.anchor) return -1;
    return left.anchor.compareBoundaryPoints(Range.START_TO_START, right.anchor) ||
      (left.reference.marker_order ?? Number.MAX_SAFE_INTEGER) - (right.reference.marker_order ?? Number.MAX_SAFE_INTEGER);
  });
  const attached = notes.filter(note => note.anchor);
  runtime.paintedFootnotes = attached.map(note => note.reference.id);
  // Keep live markers in place while typing. Rebuilding them moves the native
  // caret across a footnote and can put the number back at its old offset.
  for (let index = attached.length - 1; index >= 0; index--) {
    const {reference, anchor, marker, move} = attached[index];
    if (marker) numberFootnote(marker, reference, index);
    if (!marker || move) anchor.insertNode(marker || footnoteMarker(reference, index));
  }
  if (runtime.bookCitationOwner && typeof paintBinderBookFootnoteNavigation === "function") {
    paintBinderBookFootnoteNavigation(runtime);
  }
  if (attached.some(note => note.move)) scheduleSave(runtime);
  const mode = runtime.footnotes.dataset.mode || "citation";
  const styled = notes.map(({reference, anchor}, index) => ({
    reference, parts: writingFootnoteParts(reference, anchor && notes[index - 1]?.anchor
      ? notes[index - 1].reference : null, mode),
  }));
  const signature = JSON.stringify(styled.map(({reference, parts}) => [
    reference.id, reference.target.target_key, footnoteIdentity(reference), parts,
  ]));
  if (signature === runtime.footnoteSignature) {
    for (const [index, row] of [...runtime.footnoteList.children].entries()) {
      const field = row.querySelector("[data-footnote-note]");
      const text = footnoteNoteText(runtime, styled[index].reference);
      if (readFootnoteNote(field) !== text) writeFootnoteNote(field, text);
    }
    return;
  }
  runtime.footnoteSignature = signature;
  const rows = styled.map(({reference, parts}, index) => {
    const row = element("li");
    row.dataset.footnoteId = reference.id;
    const identity = footnoteIdentity(reference);
    const link = element("span", undefined, "footnote-link");
    link.dataset.openPrintedFootnote = reference.id;
    link.setAttribute("role", "link");
    link.tabIndex = 0;
    if (reference.target.clipboard_passage) link.dataset.clipboardPassage = "";
    if (reference.target.clipboard_passage?.quoted === true) link.dataset.quotedPassage = "";
    link.title = `Open ${reference.target.kind === "passage" ? "source passage" : "axiom route for"} ${identity}`;
    const content = element("span", undefined, "footnote-content");
    appendWritingFootnote(content, parts);
    link.append(content);
    const field = element("span", undefined, "footnote-note");
    field.dataset.footnoteNote = reference.id;
    if (reference.target.kind === "manual") {
      link.hidden = true;
      link.removeAttribute("data-open-printed-footnote");
      field.setAttribute("data-manual-footnote", "");
    }
    field.setAttribute("aria-label", `Note on footnote ${index + 1}`);
    field.setAttribute("role", "textbox");
    field.setAttribute("aria-multiline", "true");
    setFootnoteNoteEditable(field, !runtime.editorReadOnly);
    field.tabIndex = 0;
    writeFootnoteNote(field, footnoteNoteText(runtime, reference));
    row.append(link, field);
    return row;
  });
  runtime.footnotes.hidden = !rows.length;
  runtime.footnoteList.replaceChildren(...rows);
}

function readingDestination(runtime, target, destination, label) {
  return makeButton(label, () => sendWritingReferenceAction(runtime, "reading-open", {
    destination, item_id: target.item_id || "", target_key: target.target_key || "",
    beside: !runtime.compact,
  }));
}

function paintReading(runtime, reading) {
  if (!runtime.readingContent) return;
  runtime.reading = reading;
  const tab = runtime.root.querySelector('[data-tab="reading"]');
  if (tab) tab.hidden = !reading?.focus && runtime.activeResearchTab !== "reading";
  runtime.root.classList.toggle("has-reading", Boolean(reading?.focus));
  const signature = JSON.stringify([reading || null, runtime.readingError]);
  if (signature === runtime.readingSignature) return;
  runtime.readingSignature = signature;
  if (!reading?.focus) {
    if (runtime.readingError) runtime.readingContent.replaceChildren(element("p", runtime.readingError, "empty-results"));
    else if (runtime.pending?.type !== "read") {
      runtime.readingContent.replaceChildren();
      if (runtime.activeResearchTab === "reading") selectTab(runtime, "suggestions");
      if (tab) tab.hidden = true;
    }
    return;
  }

  const focus = resultCard(reading.focus, {fullPassage: true});
  focus.card.classList.add("reading-card");
  focus.actions.classList.add("reading-actions");
  const passage = focus.target.kind === "passage";
  const hasSheet = Object.keys(focus.target.sheet_route || {}).length > 0;
  if (passage) {
    if (focus.target.href || Object.keys(focus.target.route || {}).length) {
      focus.actions.append(readingDestination(runtime, focus.target, "source", "Open exact source"));
    }
  } else {
    if (hasSheet) focus.actions.append(readingDestination(runtime, focus.target, "sheet", runtime.compact ? "Open full panes" : "Open pane beside draft"));
    if (Object.keys(focus.target.route || {}).length) focus.actions.append(readingDestination(runtime, focus.target, "route", runtime.compact ? "Open full route" : "Open route beside draft"));
    if (!hasSheet && focus.target.href) focus.actions.append(readingDestination(runtime, focus.target, "axiom", "Open in Library"));
  }
  if (focus.target.target_key && !(passage && reading.current === false)) focus.actions.append(linkButton(runtime, focus.target));
  if (reading.current === false) {
    const message = passage ? "The exact source is unavailable. Showing the saved passage." :
      "Saved wording. Current Library routes may differ.";
    focus.card.append(element("p", message, "reference-location"));
  }

  const sections = runtime.readingError ? [element("p", runtime.readingError, "empty-results"), focus.card] : [focus.card];
  const previous = reading.nearby?.find(target => target.offset === -1);
  const next = reading.nearby?.find(target => target.offset === 1);
  if (previous || next) {
    const browse = element("nav", undefined, "reading-actions reading-browse");
    browse.setAttribute("aria-label", "Move through this book");
    if (previous) browse.append(readingButton(runtime, previous, passage ? "← Previous passage" : "← Previous axiom"));
    if (next) browse.append(readingButton(runtime, next, passage ? "Next passage →" : "Next axiom →"));
    sections.push(browse);
  }
  if (reading.chain?.some(target => target.direction !== "focus")) {
    const chain = element("section", undefined, "reading-route");
    chain.append(element("h3", "Evidence route", "reading-heading"));
    for (const target of reading.chain) {
      if (target.direction === "focus") continue;
      const step = resultCard(target);
      step.card.classList.add("route-step");
      if (target.kind === "passage") {
        if (target.href || Object.keys(target.route || {}).length) {
          step.actions.append(readingDestination(runtime, target, "source", "Open exact source"));
        }
        if (target.target_key) step.actions.append(linkButton(runtime, target));
      } else if (target.kind === "axiom") {
        step.actions.append(readingButton(runtime, target));
      }
      chain.append(step.card);
    }
    sections.push(chain);
  }
  if (reading.nearby?.length) {
    const nearby = element("section", undefined, "reading-neighbors");
    nearby.append(element("h3", "Nearby in this book", "reading-heading"));
    for (const target of reading.nearby) {
      const card = resultCard(target);
      card.actions.append(readingButton(runtime, target));
      nearby.append(card.card);
    }
    sections.push(nearby);
  }
  runtime.readingContent.replaceChildren(...sections);
  runtime.readingPane.scrollTop = 0;
}

function jump(runtime, blockId, reference = null, focusEditor = false) {
  const block = findBlock(runtime, blockId);
  if (!block) return;
  runtime.anchorId = blockId;
  const exact = reference?.selection && referenceRange(runtime, reference);
  const range = exact || document.createRange();
  if (!exact) {
    range.selectNodeContents(block);
    range.collapse(true);
  }
  runtime.range = range.cloneRange();
  if (revealWritingA4(runtime, blockId, reference)) {
    if (focusEditor) {
      restoreSelection(runtime, range);
      runtime.anchorId = blockId;
      runtime.range = range.cloneRange();
    }
    paintAnchor(runtime);
    return;
  }
  runtime.paper.focus({preventScroll: true});
  const selection = selectionFor(runtime.paper);
  selection?.removeAllRanges();
  selection?.addRange(range);
  const marker = exact && [...runtime.paper.querySelectorAll("[data-writing-footnote]")]
    .find(node => node.dataset.writingFootnote === reference.id);
  const anchor = marker || block;
  if (runtime.compact) scrollWritingA4Context(runtime.a4.well, anchor.getBoundingClientRect());
  else anchor.scrollIntoView({block: "center", behavior: "auto"});
  if (!reference?.selection) {
    block.classList.add("jump-highlight");
    clearTimeout(runtime.highlightTimer);
    runtime.highlightTimer = setTimeout(() => block.classList.remove("jump-highlight"), 2100);
  }
  paintAnchor(runtime);
}

function paintResults(runtime) {
  if (typeof paintLibrarianFind === "function") paintLibrarianFind(runtime);
  const kind = runtime.searchKind;
  const passage = kind === "passage";
  const ready = writingSearchReady(runtime);
  const challenge = runtime.searchMode === "challenge";
  const wild = runtime.searchMode === "wild";
  const isWaiting = type => [runtime.pending, runtime.queued].some(action =>
    action?.type === type && action.extra?.search_kind === kind &&
    (!runtime.searchMode || (action.extra?.search_mode === runtime.searchMode &&
      action.extra?.search_scope === writingSearchOptions(runtime).search_scope &&
      (action.extra?.search_work_id || "") === writingSearchOptions(runtime).search_work_id)));
  const matchesSettings = matchingWritingSearchSettings(runtime, runtime.searchProgress);
  const running = matchesSettings && runtime.searchProgress?.status === "running";
  const waiting = isWaiting("scan") || (running && !runtime.searchProgress.append);
  const deepening = isWaiting("scan-deeper") || (running && runtime.searchProgress.append);
  if (typeof paintWritingScanFeedback === "function") paintWritingScanFeedback(runtime, {waiting, deepening, running, matchesSettings});
  const progress = !waiting && matchesSettings && runtime.suggestionKind === kind ? runtime.searchProgress : null;
  const suggestions = waiting || !matchesSettings ? [] : runtime.suggestions.filter(record =>
    (targetOf(record).kind === "passage") === passage);
  const searched = Boolean(progress) || (runtime.hasSearched && runtime.suggestionKind === kind);
  const cardsSignature = JSON.stringify(suggestions);
  const signature = JSON.stringify([kind, writingSearchOptions(runtime), ready, waiting, deepening, searched, progress, cardsSignature]);
  if (signature === runtime.suggestionsSignature) {
    syncResultBookmarks(runtime);
    return;
  }
  runtime.suggestionsSignature = signature;
  for (const button of runtime.root.querySelectorAll("[data-search-kind]")) {
    button.setAttribute("aria-pressed", String(button.dataset.searchKind === kind));
  }
  runtime.query.setAttribute("aria-label", challenge ? "Claim to test" : passage ? "Search source passages" : "Search axioms by idea or ID");
  runtime.query.placeholder = challenge ? "Enter a claim or a reading ID…" :
    passage ? "Search by phrase or passage ID…" : "Search by idea or axiom ID…";
  if (runtime.searchHint) runtime.searchHint.textContent = challenge ?
    "Try a statement such as “Memory preserves the past unchanged,” or scan a claim in your draft." :
    wild ? "Start with an image, a mechanism, a Numogram name or an exact reading ID." :
    passage ? "Use a phrase or an exact source passage ID." : "Try an idea, a phrase or an exact ID such as CH_KCPI:A3.";
  runtime.results.setAttribute("aria-busy", String(waiting || deepening));
  runtime.searchStatus.textContent = runtime.searchProgress?.error || (!ready ? writingSearchBookStatus(runtime) : waiting ?
    (challenge ? "Looking for counterpoints and exceptions…" : wild ? "Following connections across the Library…" :
      passage ? "Searching source passages…" : "Searching axioms…") :
    suggestions.length ? "" : searched ?
      (challenge ? (progress?.more ? "No grounded counterpoint in this pass. Search deeper to look further." :
        "No grounded counterpoint found. Try a shorter claim with a clear subject and assertion.") :
        progress?.more ? "No matches yet. Try a wider search below." :
        passage ? "No source passages found. Try a shorter phrase or a passage ID." : "No related axioms found. Try a shorter phrase.") :
      (challenge ? "Scan a claim or draft to look for possible counterpoints in the Library." :
        passage ? "Search the original texts by phrase or passage ID." : "Search by idea or scan your writing to find related axioms."));
  runtime.searchDeeper.hidden = !progress || (!progress.more && !suggestions.length);
  runtime.searchDeeperButton.hidden = !progress?.more;
  runtime.searchDeeperButton.disabled = waiting || deepening || !ready;
  runtime.searchDepthStatus.textContent = deepening ? "Searching wider…" :
    progress && !progress.more && suggestions.length ? "Reached the end of this search." : "";
  const continuing = progress?.id && progress.id === runtime.paintedScanId;
  runtime.paintedScanId = progress?.id;
  if (cardsSignature === runtime.resultCardsSignature) {
    syncResultBookmarks(runtime);
    return;
  }
  runtime.resultCardsSignature = cardsSignature;
  const cardKeys = suggestions.map(record => JSON.stringify(record));
  const priorCards = runtime.resultCardKeys || [];
  const append = continuing && priorCards.every((key, index) => cardKeys[index] === key);
  runtime.resultCardKeys = cardKeys;
  const scroll = continuing ? runtime.suggestionPane.scrollTop : 0;
  const cards = suggestions.slice(append ? priorCards.length : 0).map(record => {
    const reading = targetOf(record);
    const bookmark = reading.bookmark_id && reading.target_key ? resultBookmark(runtime, reading) : null;
    const {card, actions, target} = resultCard(record, {showSearchMatch: true, bookmark});
    actions.append(readingButton(runtime, target), linkButton(runtime, target));
    return card;
  });
  if (append) runtime.results.append(...cards);
  else runtime.results.replaceChildren(...cards);
  syncResultBookmarks(runtime);
  if (continuing) runtime.suggestionPane.scrollTop = scroll;
  if (typeof paintLibrarianFind === "function") paintLibrarianFind(runtime);
}

function citationDetails(target) {
  const details = element("details", undefined, "result-note");
  details.append(element("summary", "Saved citation"));
  const passage = target.kind === "passage";
  const source = passage ? target.citation || {} : {};
  const bibliography = target.academic_citation || {};
  const dateBasis = {
    reviewed_original_work: "Reviewed date of the original work",
    catalogued_original_work: "Date of the original work",
    recorded_composition_period: "Recorded writing period",
    saved_original_work: "Saved date of the original work",
    unknown: "Historical date not recorded",
  }[bibliography.historical_date_basis] || "";
  const fields = [
    [passage ? "Source passage ID" : "Reading", passage ? target.item_id : target.label || target.item_id],
    ["Work date", bibliography.historical_date_label],
    ["Date basis", dateBasis],
    ["Edition details", bibliography.edition_details],
    ["Chapter", source.chapter],
    ["Section", source.section],
    [source.page_kind === "pdf" ? "PDF page" : "Printed page", source.page],
    ["Build", target.build_id],
    ["Version", target.revision_id || target.version],
    ["Record", target.version_status === "registered" ? "Registered version" : "Snapshot taken when linked"],
    ["Source route", Array.isArray(target.source_route) ? target.source_route.join(" → ") : target.source_route],
    ["Fingerprint", target.content_sha256],
  ].filter(([, value]) => value);
  const list = element("dl", undefined, "citation-details");
  for (const [label, value] of fields) list.append(element("dt", label), element("dd", value));
  details.append(list);
  return details;
}

function paintReferences(runtime) {
  if (runtime.binder?.bookOverviewId && typeof paintBinderBookReferences === "function") {
    paintBinderBookReferences(runtime);
    return;
  }
  const signature = JSON.stringify(runtime.references);
  if (signature === runtime.referenceSignature) return;
  runtime.referenceSignature = signature;
  runtime.refCount.textContent = runtime.references.length ? "(" + runtime.references.length + ")" : "";
  if (writingSharedDocument(runtime.docId)) {
    paintWritingSharedReferenceCards(runtime);
    return;
  }
  runtime.sharedReferenceCards = null;
  const cards = runtime.references.map(reference => {
    if (reference.target.kind === "manual") {
      const card = element("article", undefined, "result");
      card.append(element("strong", "Footnote"), element("p", footnoteNoteText(runtime, reference) || "Write this note below your draft."));
      const actions = element("div", undefined, "result-actions");
      actions.append(makeButton("Edit footnote", () => focusManualFootnote(runtime, reference.id)),
        makeButton("Remove footnote", () => {
          if (!runtime.navigationLocked && canChangeFootnotes(runtime)) deleteFootnotes(runtime, [reference.id]);
        }));
      card.append(actions);
      return card;
    }
    const {card, actions, target} = resultCard(reference);
    actions.append(readingButton(runtime, target),
      makeButton(target.kind === "passage" ? "Passage notes" : "Axiom notes",
        () => send(runtime, "axiom-notes", {reference_id: reference.id})));
    const block = findBlock(runtime, reference.block_id);
    const location = reference.quote || (block ? textOf(block) : "");
    card.append(element("p", location ? "Linked passage · “" + location.slice(0, 220) + "”" : "Linked to this draft", "reference-location"));
    if (block) actions.append(makeButton("Go to passage", () => jump(runtime, reference.block_id, reference)));
    else card.append(element("p", "This passage has been removed from the draft.", "reference-location"));
  actions.append(makeButton("Remove link", () => {
    if (!runtime.navigationLocked && canChangeFootnotes(runtime)) deleteFootnotes(runtime, [reference.id]);
  }));
    const note = element("details", undefined, "result-note");
    const summary = element("summary", reference.note ? "Edit note on this use" : "Add note on this use");
    const textarea = element("textarea");
    textarea.setAttribute("aria-label", "Note on this use");
    textarea.rows = 3;
    textarea.maxLength = 10000;
    textarea.value = reference.note || "";
    if (reference.note) card.append(element("p", reference.note));
    note.append(summary, textarea, makeButton("Save note", () => send(runtime, "note", {
      reference_id: reference.id, note: textarea.value,
    })));
    card.append(note, citationDetails(target));
    if (reference.annotations?.length) {
      const notes = element("details", undefined, "result-note");
      notes.append(element("summary", "Studio notes · " + reference.annotations.length));
      for (const annotation of reference.annotations) {
        const entry = element("article", undefined, "reference-annotation");
        entry.append(element("strong", String(annotation.note_type || "comment").replaceAll("_", " ")),
          element("p", annotation.body), element("small", annotation.author));
        notes.append(entry);
      }
      card.append(notes);
    }
    return card;
  });
  runtime.referenceList.replaceChildren(...(cards.length ? cards : [
    element("p", "Axioms and source passages you link to this document will appear here.", "empty-results"),
  ]));
}

function paintDocuments(runtime, documents) {
  const signature = JSON.stringify(documents.map(({id, title, title_preview}) => [id, title, title_preview]));
  if (signature !== runtime.documentSignature) {
    runtime.documentSignature = signature;
    const placeholder = element("option", documents.length ? "Choose a draft" : "No drafts yet");
    placeholder.value = "";
    placeholder.disabled = true;
    runtime.select.replaceChildren(placeholder, ...documents.map(doc => {
      const option = element("option", doc.title_preview || doc.title || "Untitled document");
      if (doc.title_preview) option.className = "writing-title-preview";
      option.value = doc.id;
      return option;
    }));
  }
  runtime.select.value = runtime.docId;
  if (runtime.select.selectedIndex < 0) runtime.select.selectedIndex = 0;
  if (runtime.compact && runtime.drawerDraftLabel) {
    const option = runtime.select.selectedOptions[0];
    const title = option?.textContent || "Choose a draft";
    runtime.drawerDraftLabel.textContent = title;
    runtime.drawerDraftLabel.className = option?.className || "";
    runtime.select.title = title;
  }
}

function renderedText(runtime, fragment) {
  const scratch = element("div", undefined, "clipboard-measure");
  scratch.append(fragment);
  stripWritingA4Layout(scratch);
  runtime.root.append(scratch);
  const text = scratch.innerText;
  scratch.remove();
  return text;
}

function clipboardTarget(runtime) {
  rememberSelection(runtime);
  const range = runtime.range && writingWholeFootnotes(runtime.range);
  return {documentId: runtime.docId, epoch: runtime.clipboardEpoch, range: range?.cloneRange()};
}

function currentClipboardTarget(runtime, target) {
  return runtime.root.isConnected && Boolean(target.documentId) && target.documentId === runtime.docId &&
    target.epoch === runtime.clipboardEpoch;
}

function clipboardEdit(command, value = null) {
  try {
    return document.execCommand(command, false, value);
  } catch {
    return false;
  }
}

async function readWritingPlainClipboard(runtime) {
  // A deliberate Paste action in the Mac app can use AppKit directly. WebKit's
  // asynchronous clipboard permission gate must not turn it into another form.
  const view = runtime.paper.ownerDocument.defaultView;
  const native = view?.webkit?.messageHandlers?.carePasteMatch;
  if (native?.postMessage) {
    try {
      const text = await native.postMessage({command: "paste-match-style"});
      if (typeof text === "string") return text;
    } catch { /* A browser or older app can use the standard clipboard API. */ }
  }
  return (view?.navigator || globalThis.navigator).clipboard.readText();
}

function showClipboardDialog(runtime, target, mode, text = "") {
  const recoveryCopy = mode === "recovery-copy";
  if ((!recoveryCopy && !currentClipboardTarget(runtime, target)) || !runtime.root.isConnected || runtime.clipboardDialog.open) return;
  if (recoveryCopy) mode = "copy";
  runtime.clipboardTarget = target;
  runtime.clipboardMatchStyle = mode === "paste-match";
  runtime.clipboardField.value = text;
  runtime.clipboardField.readOnly = mode === "copy";
  runtime.clipboardField.setAttribute("aria-label", mode === "copy" ? "Text to copy" : "Text to paste");
  runtime.clipboardDialog.querySelector("[data-clipboard-title]").textContent = mode === "copy" ? "Copy text" :
    mode === "paste-match" ? "Paste and Match Style" : "Paste text";
  runtime.clipboardDialog.querySelector("[data-clipboard-hint]").textContent = mode === "copy"
    ? "Press ⌘C to copy the selected text."
    : "Press ⌘V here, then choose Insert text.";
  runtime.clipboardDialog.querySelector("[data-clipboard-insert]").hidden = mode === "copy";
  runtime.clipboardDialog.querySelector("[data-clipboard-cancel]").textContent = mode === "copy" ? "Done" : "Cancel";
  const versions = runtime.clipboardDialog.querySelector("[data-browser-recovery-versions]");
  if (versions?.parentElement) versions.parentElement.hidden = true;
  runtime.clipboardDialog.showModal();
  runtime.clipboardField.focus();
  if (mode === "copy") runtime.clipboardField.select();
}

function writingClipboardEscape(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function writingPortableClipboardMarkup(html, text, notes) {
  if (!notes.length) return {html, text};
  const definitions = [];
  const plainNotes = [];
  for (const {placeholder, key, number, parts, note} of notes) {
    // Office-aware editors can recognise these footnote hints. Other editors
    // receive complete, ordinary HTML links and note text rather than numbers
    // detached from their sources. Native conversion belongs to the receiver.
    const attributes = `class="MsoFootnoteReference" style="mso-footnote-id:${key}"`;
    const reference = `<a ${attributes} id="_${key}ref" name="_${key}ref" href="#_${key}" role="doc-noteref"><sup>${number}</sup></a>`;
    html = html.replace(placeholder, reference);
    const citation = parts.map(part => part.italic
      ? `<em>${writingClipboardEscape(part.text || "")}</em>` : writingClipboardEscape(part.text || "")).join("");
    const addition = note ? ` ${writingClipboardEscape(note).replaceAll("\n", "<br>")}` : "";
    definitions.push(`<div style="mso-element:footnote" id="${key}" role="doc-footnote"><p class="MsoFootnoteText">` +
      `<a ${attributes} id="_${key}" name="_${key}" href="#_${key}ref" role="doc-backlink"><sup>${number}</sup></a> ` +
      citation + addition + "</p></div>");
    plainNotes.push(`[${number}] ${parts.map(part => part.text || "").join("")}${note ? " " + note : ""}`);
  }
  return {
    html: html + `<div style="mso-element:footnote-list"><h2>Footnotes</h2>${definitions.join("")}</div>`,
    text: text.replace(/\s+$/, "") + "\n\nFootnotes\n" + plainNotes.join("\n"),
  };
}

function writingPortableClipboard(runtime, source, text) {
  const notes = [];
  const scope = id().replace(/[^a-zA-Z0-9]/g, "");
  const mode = runtime.footnotes?.dataset.mode || "citation";
  let previous = null;
  for (const marker of source.querySelectorAll(inlineFootnote)) {
    const reference = runtime.references.find(row => row.id === marker.dataset.writingFootnote);
    if (!reference) { marker.remove(); continue; }
    const number = /^[1-9][0-9]{0,5}$/.test(marker.dataset.footnoteNumber || "")
      ? marker.dataset.footnoteNumber : String(notes.length + 1);
    const key = `ftn${scope}n${notes.length + 1}`;
    const placeholder = `CARECLIPREF${scope}N${notes.length + 1}END`;
    notes.push({placeholder, key, number, parts: writingFootnoteParts(reference, previous, mode),
      note: footnoteNoteText(runtime, reference)});
    previous = reference;
    marker.replaceWith(document.createTextNode(placeholder));
  }
  return writingPortableClipboardMarkup(source.innerHTML, text, notes);
}

// A manuscript fragment carries reference identities separately from its rich
// text. Only the private store can resolve those identities into source links.
function writingClipboardContent(runtime, range, printed = []) {
  const content = element("div");
  const selected = printed.length ? printed : selectedFootnotes(runtime.paper, range).map(marker => marker.dataset.writingFootnote);
  if (printed.length) {
    for (const identity of printed) {
      const original = runtime.paper.querySelector(`[data-writing-footnote="${identity}"]`);
      const reference = runtime.references.find(row => row.id === identity);
      if (original) content.append(original.cloneNode(true));
      else if (reference) content.append(footnoteMarker(reference, runtime.references.indexOf(reference)));
    }
  } else content.append(range.cloneContents());
  stripWritingA4Layout(content);
  const packet = {version: 1, document_id: runtime.docId, html: "", text: "", slots: []};
  const external = content.cloneNode(true);
  const textCopy = content.cloneNode(true);
  for (const marker of textCopy.querySelectorAll(inlineFootnote)) {
    marker.replaceWith(document.createTextNode(`[${marker.dataset.footnoteNumber || ""}]`));
  }
  if (printed.length) {
    const labels = printed.map(identity => [...runtime.footnoteList.querySelectorAll("[data-open-printed-footnote]")]
      .find(link => link.dataset.openPrintedFootnote === identity)?.querySelector(".footnote-content"));
    if (labels.every(Boolean)) {
      external.replaceChildren();
      for (const label of labels) {
        const paragraph = element("p");
        paragraph.append(...[...label.childNodes].map(node => node.cloneNode(true)));
        external.append(paragraph);
      }
      textCopy.replaceChildren(...[...external.childNodes].map(node => node.cloneNode(true)));
    }
  }
  for (const marker of content.querySelectorAll(inlineFootnote)) {
    const reference = runtime.references.find(row => row.id === marker.dataset.writingFootnote);
    if (!reference || !selected.includes(reference.id)) {
      marker.remove();
      continue;
    }
    const placeholder = `CAREFOOTNOTE${id().replace(/[^a-zA-Z0-9]/g, "")}END`;
    packet.slots.push({placeholder, source_reference_id: reference.id, note: footnoteNoteText(runtime, reference)});
    marker.replaceWith(document.createTextNode(placeholder));
  }
  packet.html = content.innerHTML;
  const portable = printed.length ? {html: external.innerHTML, text: renderedText(runtime, textCopy)}
    : writingPortableClipboard(runtime, external, renderedText(runtime, textCopy));
  packet.text = portable.text;
  const token = id();
  if (packet.slots.length) {
    writingFragmentCache.set(token, packet);
    while (writingFragmentCache.size > 10) writingFragmentCache.delete(writingFragmentCache.keys().next().value);
    try { sessionStorage.setItem("care-studio-fragment-clipboard-v1", JSON.stringify({token, packet})); } catch {}
  }
  const attribute = packet.slots.length ? ` data-care-studio-fragment="${writingClipboardEscape(token)}"` : "";
  return {packet, text: packet.text, html: `<div${attribute}>${portable.html}</div>`};
}

function studioClipboardFragment(text, html, metadata = "") {
  let packet;
  try {
    if (metadata && metadata.length < 3_000_000) packet = JSON.parse(metadata);
    if (!packet && html && html.length < 3_000_000) {
      const template = element("template");
      template.innerHTML = html;
      const tags = template.content.querySelectorAll("[data-care-studio-fragment]");
      const token = tags.length === 1 && tags[0].getAttribute("data-care-studio-fragment");
      if (token && token.length <= 100) {
        packet = writingFragmentCache.get(token);
        if (!packet) {
          const saved = JSON.parse(sessionStorage.getItem("care-studio-fragment-clipboard-v1"));
          if (saved?.token === token) packet = saved.packet;
        }
      }
    }
  } catch { return null; }
  if (packet?.version !== 1 || typeof packet.document_id !== "string" || !packet.document_id || packet.document_id.length > 128 ||
      typeof packet.html !== "string" || packet.html.length > 2_000_000 || typeof packet.text !== "string" ||
      packet.text.replace(/\r\n?/g, "\n") !== text.replace(/\r\n?/g, "\n") ||
      !Array.isArray(packet.slots) || !packet.slots.length || packet.slots.length > 2000) return null;
  const seen = new Set();
  for (const slot of packet.slots) {
    if (!slot || typeof slot.source_reference_id !== "string" || !slot.source_reference_id || slot.source_reference_id.length > 128 ||
        typeof slot.note !== "string" || slot.note.length > 20000 ||
        typeof slot.placeholder !== "string" || !/^CAREFOOTNOTE[a-zA-Z0-9]{1,100}END$/.test(slot.placeholder) ||
        seen.has(slot.placeholder) || packet.html.split(slot.placeholder).length !== 2) return null;
    seen.add(slot.placeholder);
  }
  return packet;
}

function writingClipboardState(runtime) {
  const positions = {};
  footnotePositions(runtime, null, positions);
  return {
    ...capture(runtime), bookmark: writingHistoryBookmark(runtime, writingSelectionRange(runtime.paper) || runtime.range),
    positions, nodes: [...runtime.paper.childNodes].map(node => node.cloneNode(true)), references: runtime.references,
  };
}

function restoreWritingClipboard(runtime, before) {
  runtime.paper.replaceChildren(...before.nodes);
  if (typeof adoptWritingParagraphStyles === "function") adoptWritingParagraphStyles(runtime);
  runtime.references = before.references;
  runtime.snapshot = null;
  runtime.blocks = new Map([...runtime.paper.children].map(block => [block.dataset.blockId, blockText(block)]));
  restoreWritingHistoryBookmark(runtime, before.bookmark);
  updatePaper(runtime);
}

function clipboardFootnoteAction(runtime, target, packet, cut = false, printed = []) {
  if (!currentClipboardTarget(runtime, target) || runtime.paper.contentEditable !== "true") return false;
  if (writingSharedDocument(runtime.docId)) {
    if (!canChangeFootnotes(runtime)) return false;
    if (!cut && !writingSharedDocument(packet?.document_id)) {
      writingSharedNotice(runtime, "Paste private Library references into a private draft. Use Paste and Match Style to paste only the text.");
      return false;
    }
  }
  if (runtime.pending || (runtime.queued && !["scan", "scan-deeper"].includes(runtime.queued.type))) {
    status(runtime, "Wait for the current draft save, then try again.");
    return false;
  }
  const range = restoreSelection(runtime, target.range).cloneRange();
  const before = writingClipboardState(runtime);
  const removed = printed.length ? printed : selectedFootnotes(runtime.paper, range).map(marker => marker.dataset.writingFootnote);
  const added = [];
  try {
    runtime.applyingClipboard = true;
    if (cut) {
      if (printed.length) {
        for (const marker of runtime.paper.querySelectorAll(inlineFootnote)) {
          if (printed.includes(marker.dataset.writingFootnote)) marker.remove();
        }
      } else range.deleteContents();
      range.collapse(true);
      restoreSelection(runtime, range);
    } else {
      const fragment = element("div");
      fragment.append(safeFragment(packet.html));
      if (!clipboardEdit("insertHTML", fragment.innerHTML)) throw new Error("CARE could not place the copied footnotes. Try pasting again.");
      const insertedEnd = writingSelectionRange(runtime.paper)?.cloneRange();
      insertedEnd?.collapse(false);
      const walker = document.createTreeWalker(runtime.paper, NodeFilter.SHOW_TEXT);
      const texts = [];
      for (let text = walker.nextNode(); text; text = walker.nextNode()) texts.push(text);
      for (const slot of packet.slots) {
        const text = texts.find(node => node.data.includes(slot.placeholder));
        if (!text) throw new Error("The copied footnotes could not be placed. Copy the selection again.");
        const at = text.data.indexOf(slot.placeholder);
        const placeholder = text.splitText(at);
        const tail = placeholder.splitText(slot.placeholder.length);
        if (insertedEnd?.startContainer === placeholder && insertedEnd.startOffset === placeholder.length) {
          // Replacing the final placeholder must leave the caret after its
          // marker, ready for the next typed word, including marker-only paste.
          insertedEnd.setStart(tail, 0);
          insertedEnd.collapse(true);
        }
        texts.push(tail);
        const identity = id();
        const marker = footnoteMarker({id: identity, target: {item_id: slot.source_reference_id}}, 0);
        placeholder.replaceWith(marker);
        added.push({id: identity,
          source_document_id: writingSharedDocument(runtime.docId) ? packet.document_id.slice(7) : packet.document_id,
          source_reference_id: slot.source_reference_id, note: slot.note});
      }
      if (insertedEnd) restoreSelection(runtime, insertedEnd);
    }
    normalizeBlocks(runtime.paper, runtime.blocks);
    runtime.blocks = new Map([...runtime.paper.children].map(block => [block.dataset.blockId, blockText(block)]));
    runtime.snapshot = null;
    rememberSelection(runtime);
    const positions = {};
    for (const [order, marker] of [...runtime.paper.querySelectorAll(inlineFootnote)].entries()) {
      const point = footnoteLocation(runtime.paper, footnoteBoundary(marker));
      if (!point) throw new Error("Place the cursor in a paragraph to paste a footnote.");
      positions[marker.dataset.writingFootnote] = [...point, order];
      marker.dataset.footnoteNumber = String(order + 1);
    }
    for (const reference of added) reference.location = positions[reference.id];
    const after = {...capture(runtime), bookmark: writingHistoryBookmark(runtime, runtime.range), positions};
    runtime.clipboardEdit = {before, after, added: added.map(row => row.id), removed};
    runtime.queued = null;
    send(runtime, "clipboard-footnotes", {pasted_footnotes: added, removed_footnotes: removed}, after);
    return true;
  } catch (error) {
    restoreWritingClipboard(runtime, before);
    status(runtime, error.message || "CARE could not paste the footnotes. Try again.", true);
    return false;
  } finally { runtime.applyingClipboard = false; }
}

function insertManualFootnote(runtime) {
  if (runtime.binder?.bookOverviewId || !runtime.docId || runtime.paper.contentEditable !== "true" || runtime.composing || runtime.composingFootnote ||
      writingSharedDocument(runtime.docId)) return;
  if (runtime.pending || runtime.queued) {
    status(runtime, "Wait for the current draft save, then insert the footnote.");
    return;
  }
  rememberSelection(runtime);
  const range = restoreSelection(runtime, runtime.range?.cloneRange(), runtime.rangeReversed).cloneRange();
  range.collapse(false);
  const before = writingClipboardState(runtime);
  const identity = id();
  const reference = {id: identity, target: {kind: "manual", item_id: "NOTE:" + identity, label: "Footnote"}, note: ""};
  try {
    const marker = footnoteMarker(reference, 0);
    range.insertNode(marker);
    runtime.references = [...runtime.references, reference];
    restoreSelection(runtime, footnoteBoundary(marker, true));
    runtime.range = writingSelectionRange(runtime.paper)?.cloneRange() || range;
    const positions = {};
    for (const [order, item] of [...runtime.paper.querySelectorAll(inlineFootnote)].entries()) {
      const point = footnoteLocation(runtime.paper, footnoteBoundary(item));
      if (!point) throw new Error("Place the cursor in a paragraph before inserting a footnote.");
      positions[item.dataset.writingFootnote] = [...point, order];
    }
    const location = positions[identity];
    reference.block_id = location[0];
    reference.marker_offset = location[1];
    reference.marker_order = location[2];
    runtime.snapshot = null;
    const after = {...capture(runtime), bookmark: writingHistoryBookmark(runtime, runtime.range), positions};
    runtime.manualFootnoteEdit = {before, after, identity};
    send(runtime, "manual-footnote", {reference_id: identity, location, footnote_positions: positions}, after);
    updatePaper(runtime, false);
  } catch (error) {
    runtime.manualFootnoteEdit = null;
    restoreWritingClipboard(runtime, before);
    status(runtime, error.message || "CARE could not insert the footnote. Try again.", true);
  }
}

function acknowledgeManualFootnote(runtime, ack) {
  const edit = runtime.manualFootnoteEdit;
  runtime.manualFootnoteEdit = null;
  if (!edit) return;
  if (ack.error || ack.manual_reference_id !== edit.identity) {
    restoreWritingClipboard(runtime, edit.before);
    return;
  }
  recordWritingClipboardEdit(runtime, edit.before, edit.after, {added: [edit.identity]});
  runtime.manualFootnoteFocus = {documentId: runtime.docId, identity: edit.identity};
}

function focusManualFootnote(runtime, identity) {
  refreshWritingA4(runtime, true);
  const scope = runtime.a4?.active ? runtime.a4.pages : runtime.footnoteList;
  const field = scope.querySelector(`[data-footnote-note="${CSS.escape(identity)}"]`);
  if (!field) return false;
  field.scrollIntoView({block: "nearest", inline: "nearest"});
  restoreFootnoteNoteSelection(field);
  return true;
}

function insertWritingFragment(runtime, target, packet) {
  return clipboardFootnoteAction(runtime, target, packet);
}

function acknowledgeWritingClipboard(runtime, ack) {
  const edit = runtime.clipboardEdit;
  runtime.clipboardEdit = null;
  if (!edit) return;
  if (ack.error) restoreWritingClipboard(runtime, edit.before);
  else {
    recordWritingClipboardEdit(runtime, edit.before, edit.after, {added: edit.added, removed: edit.removed});
    const {docId, range} = runtime;
    requestAnimationFrame(() => {
      if (!runtime.pending && runtime.docId === docId && rangeInPaper(runtime.paper, range)) restoreSelection(runtime, range);
    });
  }
}

function paintWritingShareButton(runtime) {
  const button = runtime.formatting?.querySelector('[data-action="collaborate"]');
  if (!button) return;
  const binder = runtime.binder;
  const book = binder?.bookOverviewId && !binder.reading.hidden && binder.contents.booksById.get(binder.bookOverviewId);
  const shared = book ? book.shared === true : writingSharedDocument(runtime.docId);
  button.dataset.sharedFile = String(shared);
  button.disabled = !book && !runtime.docId;
  button.title = shared ? "Send this shared file or request reader review" : "Send this file for collaboration or reader review";
  button.setAttribute('aria-label', button.title);
}

function nativeWritingSourceQuote(runtime, event) {
  const bookOpen = runtime.binder?.bookOverviewId && !runtime.binder.reading.hidden;
  if (!runtime.root || writingSharedDocument(runtime.docId) && !bookOpen) return false;
  const range = writingSelectionRange(runtime.root);
  if (!range || range.collapsed) return false;
  const first = writingElement(range.startContainer)?.closest?.("[data-source-quote-key]");
  const last = writingElement(range.endContainer)?.closest?.("[data-source-quote-key]");
  if (!first || first !== last) return false;
  const choices = [
    ...(runtime.suggestions || []), ...(runtime.references || []).map(reference => reference.target),
    ...(bookOpen && typeof binderBookCitationEditor === "function" ? binderBookCitationEditor(runtime)?.references || [] : []).map(reference => reference.target),
    runtime.reading?.focus, ...(runtime.reading?.nearby || []), ...(runtime.reading?.chain || []),
  ].filter(Boolean).map(targetOf);
  const source = choices.find(reading => reading.kind === "passage" && reading.target_key === first.dataset.sourceQuoteKey);
  const quote = range.toString().replace(/\r\n?/g, "\n").trim();
  if (!source || !quote || quote.length > studioReferenceSelectionLimit - 2 ||
      !String(source.text || "").replace(/\s+/g, " ").includes(quote.replace(/\s+/g, " "))) return false;
  const request = runtime.writingClipboardRequest || (runtime.sourceQuoteRequest ||= id());
  const packet = {kind: "passage", id: source.item_id, work_id: source.work_id, request,
    mode: "passage-quote", text: quote, quote, source_text: source.text,
    ...(source.passage_set_id ? {source_version: source.passage_set_id} : {})};
  const token = id();
  try {
    sessionStorage.setItem("care-studio-source-clipboard-v1", JSON.stringify({token, packet}));
    event.clipboardData.setData("text/plain", quote);
    event.clipboardData.setData("text/html", `<span data-care-studio-source="${token}">${writingClipboardEscape(quote)}</span>`);
    try { event.clipboardData.setData(studioSourceMime, token); } catch {}
  } catch { return false; }
  runtime.librarySourceRequests.add(request);
  event.preventDefault();
  return true;
}

function nativeWritingClipboard(runtime, event, cut = false) {
  if ((event.composedPath?.()[0] || event.target)?.closest?.("input, textarea, select, [data-footnote-note]")) return;
  if (typeof nativeBinderBookChapterClipboard === "function" && nativeBinderBookChapterClipboard(runtime, event, cut)) return;
  if (runtime.binder?.bookOverviewId && !runtime.binder.reading.hidden &&
      runtime.binder.reading.contains(event.composedPath?.()[0] || event.target)) return;
  if (!event.clipboardData || event.defaultPrevented || event.target.closest?.("input, textarea, select, [data-footnote-note]")) return;
  let manuscript = writingSelectionRange(runtime.paper);
  if (!cut && !manuscript && nativeWritingSourceQuote(runtime, event)) return;
  const target = clipboardTarget(runtime);
  let printed = [];
  if (!manuscript || manuscript.collapsed) {
    printed = selectedPrintedFootnotes(runtime);
    const focused = event.target.closest?.(inlineFootnote);
    if (!printed.length && focused && runtime.paper.contains(focused)) {
      manuscript = document.createRange();
      manuscript.selectNode(focused);
      target.range = manuscript;
    }
    const footer = event.target.closest?.("[data-open-printed-footnote]");
    if (!printed.length && !focused && footer) printed = [footer.dataset.openPrintedFootnote];
  }
  else target.range = writingWholeFootnotes(manuscript);
  if (!printed.length && (!manuscript || manuscript.collapsed)) return;
  const content = writingClipboardContent(runtime, target.range, printed);
  if (cut && (!content.packet.slots.length || runtime.pending || runtime.navigationLocked)) {
    if (content.packet.slots.length) event.preventDefault();
    return;
  }
  try {
    event.clipboardData.setData("text/plain", content.text);
    event.clipboardData.setData("text/html", content.html);
    if (content.packet.slots.length) event.clipboardData.setData(studioFragmentMime, JSON.stringify(content.packet));
  } catch {
    // A rejected clipboard write must leave the source selection in place.
    if (cut) event.preventDefault();
    return;
  }
  event.preventDefault();
  if (cut) clipboardFootnoteAction(runtime, target, null, true, printed);
}

async function copyWritingFragment(runtime, target) {
  const content = writingClipboardContent(runtime, target.range);
  try {
    await navigator.clipboard.write([new ClipboardItem({
      "text/plain": new Blob([content.text], {type: "text/plain"}),
      "text/html": new Blob([content.html], {type: "text/html"}),
    })]);
    if (currentClipboardTarget(runtime, target)) status(runtime,
      content.packet.slots.length ? "Copied with footnotes" : "Copied to clipboard");
  } catch {
    if (currentClipboardTarget(runtime, target)) status(runtime, "Press Copy with the text selected to copy its footnotes.", true);
  }
}

async function copyText(runtime) {
  if (runtime.binder?.bookOverviewId) return copyBinderBookText(runtime);
  const target = clipboardTarget(runtime);
  if (!currentClipboardTarget(runtime, target)) return;
  const {range} = target;
  if (range && !range.collapsed && rangeInPaper(runtime.paper, range) && selectedFootnotes(runtime.paper, range).length) {
    return copyWritingFragment(runtime, target);
  }
  if ((!range || range.collapsed) && runtime.references?.length) {
    const whole = runtime.paper.ownerDocument.createRange();
    whole.selectNodeContents(runtime.paper);
    return copyWritingFragment(runtime, {...target, range: whole});
  }
  const text = range && !range.collapsed && rangeInPaper(runtime.paper, range)
    ? renderedText(runtime, range.cloneContents()) : renderedText(runtime, runtime.paper.cloneNode(true));
  if (!text) return;
  restoreSelection(runtime, range);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    if (!currentClipboardTarget(runtime, target)) return;
    const fallback = element("textarea");
    fallback.value = text;
    fallback.className = "clipboard-measure";
    runtime.root.append(fallback);
    fallback.select();
    const copied = clipboardEdit("copy");
    fallback.remove();
    if (!copied) {
      showClipboardDialog(runtime, target, "copy", text);
      return;
    }
    restoreSelection(runtime, range);
  }
  if (currentClipboardTarget(runtime, target) && !runtime.error) status(runtime, "Copied to clipboard");
}

function citedWritingClipboard(runtime) {
  const range = runtime.paper.ownerDocument.createRange();
  range.selectNodeContents(runtime.paper);
  const {html, text} = writingClipboardContent(runtime, range);
  return {html, text};
}

async function copyWritingWithFootnotes(runtime) {
  if (runtime.binder?.bookOverviewId) return copyBinderBookText(runtime);
  const target = clipboardTarget(runtime);
  if (!currentClipboardTarget(runtime, target)) return;
  const {html, text} = citedWritingClipboard(runtime);
  if (!text) return;
  try {
    await navigator.clipboard.write([new ClipboardItem({
      "text/html": new Blob([html], {type: "text/html"}),
      "text/plain": new Blob([text], {type: "text/plain"}),
    })]);
    if (currentClipboardTarget(runtime, target) && !runtime.error) status(runtime, "Draft and footnotes copied");
  } catch {
    if (!currentClipboardTarget(runtime, target)) return;
    try {
      await navigator.clipboard.writeText(text);
      if (currentClipboardTarget(runtime, target) && !runtime.error) status(runtime, "Draft and footnotes copied as text");
    } catch {
      showClipboardDialog(runtime, target, "copy", text);
    }
  }
}

function selectedWritingBlocks(paper, range) {
  const first = blockAtBoundary(paper, range.startContainer, range.startOffset, false) ||
    (range.collapsed ? blockAtBoundary(paper, range.startContainer, range.startOffset, true) : null);
  if (range.collapsed) return first ? [first] : [];
  const last = blockAtBoundary(paper, range.endContainer, range.endOffset, true);
  const blocks = [...paper.children];
  const start = blocks.indexOf(first);
  let end = blocks.indexOf(last);
  if (start < 0 || end < start) return [];
  if (end > start && last.contains(range.endContainer)) {
    const prefix = range.cloneRange();
    prefix.setStart(last, 0);
    const content = prefix.cloneContents();
    if (!content.textContent && !content.querySelector("br, hr, table")) end--;
  }
  return blocks.slice(start, end + 1);
}

function styleWritingBlocks(runtime, range, tag) {
  if (!paragraphStyles.has(tag)) return false;
  const {startContainer, startOffset, endContainer, endOffset} = range;
  const selection = selectionFor(runtime.paper);
  const backward = !range.collapsed && selection?.anchorNode === endContainer && selection.anchorOffset === endOffset;
  const units = writingParagraphUnits(runtime.paper, range);
  if (units.length === 1 && paragraphStyles.has(units[0].localName)) {
    const bookmark = writingHistoryBookmark(runtime, range);
    if (splitWritingStyleUnit(runtime, units[0], range, tag)) {
      restoreWritingHistoryBookmark(runtime, bookmark);
      if (typeof applyWritingParagraphPreset === "function") applyWritingParagraphPreset(runtime, tag);
      return true;
    }
  }
  const changed = new Map();
  for (const block of units) {
    if (!paragraphStyles.has(block.localName) || block.localName === tag) continue;
    const replacement = element(tag);
    if (block.dataset.blockId) replacement.dataset.blockId = block.dataset.blockId;
    replacement.style.cssText = block.style.cssText;
    replacement.style.removeProperty("--writing-a4-gap");
    replacement.append(...block.childNodes);
    block.replaceWith(replacement);
    changed.set(block, replacement);
  }
  if (!changed.size) return typeof applyWritingParagraphPreset === "function" && applyWritingParagraphPreset(runtime, tag, range);
  const updated = document.createRange();
  updated.setStart(changed.get(startContainer) || startContainer, startOffset);
  updated.setEnd(changed.get(endContainer) || endContainer, endOffset);
  restoreSelection(runtime, updated);
  if (backward) selection.setBaseAndExtent?.(updated.endContainer, endOffset, updated.startContainer, startOffset);
  if (typeof applyWritingParagraphPreset === "function") applyWritingParagraphPreset(runtime, tag, updated);
  return true;
}

function formatText(runtime, command, value = null) {
  if (runtime.binder?.bookOverviewId) {
    formatBinderBookText(runtime, command, value);
    return;
  }
  if (runtime.paper.contentEditable !== "true" || runtime.composing) return;
  if (command === "lineSpacing" && !writingLineSpacingAvailable(runtime)) {
    status(runtime, "Restart CARE Remote on the host Mac to enable shared line spacing.");
    return;
  }
  if (command === "updateParagraphStyle" && !writingParagraphStylesAvailable(runtime)) {
    status(runtime, "Save shared edits, then restart CARE Remote on the host Mac to enable shared paragraph styles.");
    return;
  }
  if (command === "undo" || command === "redo") {
    applyWritingHistory(runtime, command);
    return;
  }
  rememberSelection(runtime);
  const range = restoreSelection(runtime, runtime.range?.cloneRange(), runtime.rangeReversed);
  runtime.range = range.cloneRange();
  beginWritingEdit(runtime, "format", range);
  if (command === "formatBlock") {
    if (styleWritingBlocks(runtime, range, value)) markEdited(runtime, true);
  } else if (command === "resetParagraphFont" || command === "updateParagraphStyle") {
    const bookmark = writingHistoryBookmark(runtime, range);
    const changed = command === "resetParagraphFont" ? resetWritingParagraphTypography(runtime, range) :
      updateWritingParagraphStyle(runtime, range);
    if (changed) {
      restoreWritingHistoryBookmark(runtime, bookmark);
      markEdited(runtime, true);
    }
  } else if (command === "align" && paragraphAlignments.has(value)) {
    for (const block of writingParagraphUnits(runtime.paper, range)) block.style.textAlign = value;
    markEdited(runtime, true);
  } else if (command === "lineSpacing") {
    if (writingLineSpacing(runtime, range, value)) markEdited(runtime, true);
  } else if (["fontFamily", "fontSize", "clearTypography"].includes(command)) {
    if (writingTypography(runtime, range, command, value)) markEdited(runtime, true);
  } else if (!range.collapsed && writingInlineMarks.has(command)) {
    if (styleWritingInline(runtime, range, command)) markEdited(runtime, true);
  } else if (styleSimpleWritingList(runtime, range, writingListCommands[command])) {
    markEdited(runtime, true);
  } else if (clipboardEdit(command, value)) {
    markEdited(runtime, true);
  }
  rememberSelection(runtime);
}

function rememberBinderBookFormatSelection(runtime) {
  const focused = runtime.root.getRootNode().activeElement;
  const field = focused?.closest?.('[contenteditable="true"], [contenteditable="plaintext-only"]');
  if (field && runtime.binder.readingText.contains(field)) {
    const selected = writingSelectionRange(field);
    runtime.binder.bookClipboardField = field;
    if (selected) runtime.binder.bookClipboardRange = selected.cloneRange();
    if (!field.dataset.bookSection) {
      runtime.binder.activeBookBody = null;
      runtime.binder.bookRange = null;
      return;
    }
  }
  const body = typeof binderBookEditingTarget === "function" && binderBookEditingTarget(runtime);
  if (!body) return;
  const range = writingSelectionRange(body);
  if (!range) return;
  runtime.binder.bookRange = range.cloneRange();
  const selection = selectionFor(body);
  runtime.binder.bookRangeReversed = !range.collapsed && selection?.anchorNode === range.endContainer &&
    selection.anchorOffset === range.endOffset;
  // Read the same paragraph and typography state as a standalone Studio draft,
  // without switching its active document or research/citation anchor.
  const paragraph = writingLogicalParagraph(body, range.startContainer);
  const units = range.collapsed ? [paragraph] : writingParagraphUnits(body, range);
  const tags = [...runtime.format.options].map(option => option.value);
  const tag = unit => tags.includes(unit?.localName) ? unit.localName : "p";
  const alignment = unit => unit?.style.textAlign || "left";
  const formatValue = tag(units[0]);
  const alignValue = alignment(units[0]);
  runtime.format.value = units.every(unit => tag(unit) === formatValue) ? formatValue : "";
  if (runtime.alignment) runtime.alignment.value = units.every(unit => alignment(unit) === alignValue) ? alignValue : "";
  if (typeof paintWritingLineSpacing === "function") paintWritingLineSpacing(Object.assign(Object.create(runtime), {paper: body}), units);
  const typography = range.collapsed ? [] : writingTextPortions(range).map(({node}) => writingTypographyAt(body, node));
  const {font, size} = typography[0] || writingTypographyAt(body, range.startContainer);
  if (runtime.fontFamily) runtime.fontFamily.value = typography.every(style => style.font === font) ? font : "";
  if (runtime.fontSize) {
    const consistent = typography.every(style => style.size === size);
    runtime.fontSize.placeholder = consistent ? "Auto" : "Mixed";
    runtime.fontSize.value = consistent ? size : "";
  }
  for (const button of runtime.root.querySelectorAll("[data-command][aria-pressed]")) {
    const command = button.dataset.command;
    const state = writingFormatState(body, range, command);
    button.setAttribute("aria-pressed", String(state ?? Boolean(body.ownerDocument.queryCommandState?.(command))));
  }
  if (typeof paintWritingParagraphStyleMenu === "function") {
    paintWritingParagraphStyleMenu(Object.assign(Object.create(runtime), {paper: body}));
  }
}

function formatBinderBookText(runtime, command, value = null) {
  if (["undo", "redo"].includes(command) && typeof binderBookQuoteHistoryCommand === "function" &&
      binderBookQuoteHistoryCommand(runtime, command)) return;
  if (["undo", "redo"].includes(command) && typeof binderBookChapterHistoryCommand === "function" &&
      binderBookChapterHistoryCommand(runtime, command)) return;
  const body = typeof binderBookEditingTarget === "function" && binderBookEditingTarget(runtime);
  if (!body || body.contentEditable !== "true" || runtime.binder.bookComposing) return;
  if (command === "lineSpacing" && !writingLineSpacingAvailable(runtime)) {
    status(runtime, "Restart CARE Remote on the host Mac to enable shared line spacing.");
    return;
  }
  const active = writingSelectionRange(body);
  const saved = rangeInPaper(body, active) ? active : runtime.binder.bookRange;
  const editing = Object.assign(Object.create(runtime), {
    paper: body, range: saved, rangeReversed: Boolean(runtime.binder.bookRangeReversed),
    anchorId: topBlock(body, saved?.startContainer)?.dataset.blockId || "",
  });
  const range = restoreSelection(editing, saved?.cloneRange(), editing.rangeReversed);
  const context = typeof binderBookCitationContext === "function" && binderBookCitationContext(runtime, body.dataset.bookSection);
  const before = context && ["lineSpacing", "fontFamily", "fontSize", "clearTypography"].includes(command) &&
    typeof binderBookQuoteSnapshot === "function" ? binderBookQuoteSnapshot(runtime, context) : null;
  let changed = false;
  if (command === "formatBlock") changed = styleWritingBlocks(editing, range, value);
  else if (command === "resetParagraphFont") changed = resetWritingParagraphTypography(editing, range);
  else if (command === "updateParagraphStyle") {
    const selected = selectedWritingParagraphStyle(editing, range);
    if (!selected) return;
    const bookmark = writingHistoryBookmark(editing, range);
    for (const chapter of runtime.binder.readingText.querySelectorAll("[data-book-section]")) {
      if (chapter.contentEditable !== "true") continue;
      const chapterRuntime = Object.assign(Object.create(runtime), {paper: chapter});
      if (setWritingParagraphStyle(chapterRuntime, selected.tag, selected.style)) markBinderBookChanged(runtime, chapter);
    }
    restoreWritingHistoryBookmark(editing, bookmark);
    runtime.binder.bookRange = writingSelectionRange(body)?.cloneRange() || editing.range;
    rememberBinderBookFormatSelection(runtime);
    return;
  }
  else if (command === "align" && paragraphAlignments.has(value)) {
    for (const block of writingParagraphUnits(body, range)) block.style.textAlign = value;
    changed = true;
  } else if (command === "lineSpacing") {
    changed = writingLineSpacing(editing, range, value);
  } else if (["fontFamily", "fontSize", "clearTypography"].includes(command)) {
    changed = writingTypography(editing, range, command, value);
  } else if (!range.collapsed && writingInlineMarks.has(command)) {
    changed = styleWritingInline(editing, range, command);
  } else if (styleSimpleWritingList(editing, range, writingListCommands[command])) changed = true;
  else changed = Boolean(clipboardEdit(command, value));
  if (!changed) return;
  normalizeBlocks(body);
  if (typeof preserveWritingParagraphStyles === "function") preserveWritingParagraphStyles(editing);
  runtime.binder.bookRange = writingSelectionRange(body)?.cloneRange() || editing.range;
  markBinderBookChanged(runtime, body);
  if (before) {
    runtime.binder.bookQuoteHistory = {bookId: context.book.id, sectionId: context.section.id,
      documentId: context.section.document_id, before, after: binderBookQuoteSnapshot(runtime, context), applied: true};
    runtime.binder.chapterHistory = null;
  }
  rememberBinderBookFormatSelection(runtime);
}

function selectBinderBookBody(runtime) {
  const field = runtime.binder.bookClipboardField;
  return selectBinderBookChapter(runtime, field?.dataset.bookSection || field?.dataset.bookSectionTitle
    ? field : runtime.binder.activeBookBody);
}

function binderBookClipboardTarget(runtime) {
  rememberBinderBookFormatSelection(runtime);
  const field = runtime.binder.bookClipboardField ||
    (typeof binderBookEditingTarget === "function" && binderBookEditingTarget(runtime));
  if (!field?.isConnected) return null;
  const active = writingSelectionRange(field);
  const saved = rangeInPaper(field, runtime.binder.bookClipboardRange) ? runtime.binder.bookClipboardRange : runtime.binder.bookRange;
  return {field, range: active || (rangeInPaper(field, saved) ? saved : null), bookId: runtime.binder.bookOverviewId};
}

async function copyBinderBookText(runtime) {
  if (typeof copyBinderBookChapterSelection === "function" && await copyBinderBookChapterSelection(runtime)) return;
  const target = binderBookClipboardTarget(runtime);
  if (!target) return;
  const {field, range} = target;
  const text = range && !range.collapsed ? range.toString() : field.innerText || field.textContent;
  if (!text) return;
  try { await navigator.clipboard.writeText(text); }
  catch {
    if (!field.isConnected || runtime.binder.bookOverviewId !== target.bookId) return;
    restoreSelection(Object.assign(Object.create(runtime), {paper: field}), range);
    clipboardEdit("copy");
  }
}

async function pasteBinderBookFromMenu(runtime, providedText = null) {
  if (typeof pasteBinderBookChapterSelection === "function" && await pasteBinderBookChapterSelection(runtime, providedText)) return;
  const target = binderBookClipboardTarget(runtime);
  if (!target) return;
  let text = providedText;
  try { if (text == null) text = await readWritingPlainClipboard(runtime); }
  catch {
    status(runtime, "Press Paste with the insertion point in your Book.", true);
    return;
  }
  const {field, range, bookId} = target;
  if (!text || !field.isConnected || runtime.binder.bookOverviewId !== bookId ||
      !["true", "plaintext-only"].includes(field.contentEditable)) return;
  const editing = Object.assign(Object.create(runtime), {paper: field});
  const insertion = restoreSelection(editing, range?.cloneRange());
  if (!clipboardEdit("insertText", text)) {
    insertion.deleteContents();
    insertion.insertNode(field.ownerDocument.createTextNode(text));
    insertion.collapse(false);
    restoreSelection(editing, insertion);
  }
  if (field.dataset.bookSection) markBinderBookChanged(runtime, field);
  else field.dispatchEvent(new Event("input", {bubbles: true}));
}

function writingElement(node) {
  return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
}

function moveWritingListItem(item, outdent) {
  const list = item.parentElement;
  if (!list.matches("ul, ol")) return false;
  if (outdent) {
    const parent = list.parentElement;
    if (!parent.matches("li") || list !== parent.lastChild) return false;
    // Keep later siblings after this item in reading order.
    if (item.nextElementSibling) {
      const remainder = element(list.localName);
      while (item.nextElementSibling) remainder.append(item.nextElementSibling);
      item.append(remainder);
    }
    parent.after(item);
    if (!list.firstElementChild) list.remove();
    return true;
  }
  const previous = item.previousElementSibling;
  if (!previous) return false;
  let nested = previous.lastElementChild;
  if (nested?.localName !== list.localName) {
    nested = element(list.localName);
    previous.append(nested);
  }
  nested.append(item);
  return true;
}

function tabInWriting(runtime, event, {
  begin = range => beginWritingEdit(runtime, "indent", range),
  changed = () => markEdited(runtime, true),
  remember = () => rememberSelection(runtime),
} = {}) {
  if (event.key !== "Tab" || event.altKey || event.metaKey || event.ctrlKey ||
      event.isComposing || runtime.composing || runtime.paper.contentEditable !== "true") return false;
  const {paper} = runtime;
  const range = writingSelectionRange(paper);
  if (!range) return false;
  const start = writingElement(range.startContainer);
  const cell = start.closest("td, th");
  const table = cell?.closest("table");
  if (table) {
    const cells = [...table.querySelectorAll("td, th")].filter(candidate => candidate.closest("table") === table);
    const next = cells[cells.indexOf(cell) + (event.shiftKey ? -1 : 1)];
    if (!next) return false;
    event.preventDefault();
    const caret = document.createRange();
    caret.selectNodeContents(next);
    caret.collapse(true);
    restoreSelection(runtime, caret);
    remember();
    next.scrollIntoView({block: "nearest"});
    return true;
  }
  const item = start.closest("li");
  if (item && range.collapsed) {
    const {startContainer, startOffset} = range;
    begin(range);
    if (moveWritingListItem(item, event.shiftKey)) {
      event.preventDefault();
      const caret = document.createRange();
      caret.setStart(startContainer, startOffset);
      caret.collapse(true);
      restoreSelection(runtime, caret);
      changed();
      return true;
    }
  }
  if (event.shiftKey) {
    const block = topBlock(paper, range.startContainer);
    const first = block && pointAtOffset(block, 0)?.[0];
    if (first?.nodeType !== Node.TEXT_NODE || !first.data.startsWith("\t")) return false;
    event.preventDefault();
    begin(range);
    first.deleteData(0, 1);
    restoreSelection(runtime, range);
    changed();
    return true;
  }
  event.preventDefault();
  begin(range);
  range.deleteContents();
  const tab = document.createTextNode("\t");
  range.insertNode(tab);
  range.setStartAfter(tab);
  range.collapse(true);
  restoreSelection(runtime, range);
  changed();
  return true;
}

function tabInBinderBook(runtime, body, event) {
  const binder = runtime.binder;
  if (event.defaultPrevented || event.key !== "Tab" || binder?.locked || binder?.bookComposing ||
      body.contentEditable !== "true" || typeof binderBookCitationContext !== "function") return false;
  const context = binderBookCitationContext(runtime, body.dataset.bookSection);
  if (!context || context.body !== body) return false;
  const editing = Object.assign(Object.create(runtime), {paper: body, composing: binder.bookComposing, editHistory: null});
  let before;
  const remember = () => {
    binder.activeBookBody = body;
    binder.bookRange = writingSelectionRange(body)?.cloneRange() || binder.bookRange;
  };
  return tabInWriting(editing, event, {
    begin: () => { before ||= binderBookQuoteSnapshot(runtime, context); },
    remember,
    changed: () => {
      remember();
      markBinderBookChanged(runtime, body);
      binder.bookQuoteHistory = {bookId: context.book.id, sectionId: context.section.id,
        documentId: context.section.document_id, before, after: binderBookQuoteSnapshot(runtime, context), applied: true};
      binder.chapterHistory = null;
    },
  });
}

function selectWritingDocument(runtime) {
  if (runtime.binder?.bookOverviewId) {
    const selected = selectBinderBookBody(runtime);
    if (selected) runtime.scheduleWritingSelection?.();
    return selected;
  }
  const {paper} = runtime;
  if (paper.contentEditable !== "true") return;
  const range = selectWritingEditableContents(runtime, paper);
  if (!range) return;
  runtime.range = range.cloneRange();
  rememberSelection(runtime);
  runtime.scheduleWritingSelection?.();
}

function selectWritingEditableContents(runtime, field) {
  const well = runtime.a4?.well;
  const viewport = well && {top: well.scrollTop, left: well.scrollLeft};
  const range = field.ownerDocument.createRange();
  range.selectNodeContents(field);
  const editing = field === runtime.paper ? runtime : Object.assign(Object.create(runtime), {paper: field});
  writingExplicitSelections.delete(field);
  const selection = selectionFor(field);
  try {
    restoreSelection(editing, range);
    if (selection?.setBaseAndExtent) selection.setBaseAndExtent(field, 0, field, field.childNodes.length);
    if (!selection?.setBaseAndExtent || (selection.isCollapsed && !range.collapsed)) selection?.selectAllChildren?.(field);
  } catch {
    // Some WebKit releases reject cross-shadow ranges through one Selection
    // API while accepting the editable-root operation through another.
    try { selection?.selectAllChildren?.(field); } catch {}
  }
  if (selection?.isCollapsed === false) writingExplicitSelections.set(field, {
    range: range.cloneRange(), selection, text: range.toString(),
    anchorNode: selection.anchorNode, anchorOffset: selection.anchorOffset,
    focusNode: selection.focusNode, focusOffset: selection.focusOffset,
  });
  if (well) {
    well.scrollTop = viewport.top;
    well.scrollLeft = viewport.left;
  }
  return selection?.isCollapsed === true && !range.collapsed ? null : range;
}

function writingSelectAllAtFocus(runtime, event, target) {
  if (runtime.binder?.bookOverviewId && !runtime.binder.reading.hidden) {
    if (event.defaultPrevented || runtime.composing || runtime.composingFootnote ||
        !runtime.root.isConnected || !selectBinderBookEditable(runtime, target)) return false;
    event.preventDefault();
    runtime.scheduleWritingSelection?.();
    if (runtime.anchor) paintAnchor(runtime);
    return true;
  }
  if (event.defaultPrevented || !runtime.docId || !runtime.root.isConnected || runtime.composing ||
      runtime.composingFootnote || runtime.paper.contentEditable !== "true" ||
      !target || !runtime.paper.contains(target) ||
      target.closest?.("input, textarea, select, [data-footnote-note], [contenteditable=plaintext-only]")) return false;
  event.preventDefault();
  selectWritingDocument(runtime);
  return true;
}

function installWritingSelectAll(runtime) {
  const {paper, controller: {signal}} = runtime;
  const doc = paper.ownerDocument;
  const clear = () => {
    writingExplicitSelections.delete(paper);
    const field = runtime.binder?.bookClipboardField;
    if (field) writingExplicitSelections.delete(field);
  };
  // AppKit handles menu key equivalents before WebKit's DOM keydown. Claim
  // only a focused manuscript; inputs and embedded readers keep native Select All.
  doc.addEventListener("care-native-edit-command", event => {
    if (event.detail?.command !== "select-all") return;
    const root = paper.getRootNode();
    writingSelectAllAtFocus(runtime, event, root.activeElement || doc.activeElement);
  }, {signal});
  doc.addEventListener("keydown", event => {
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Escape"].includes(event.key)) clear();
    if (!writingPrimaryShortcut(event) || event.isComposing || event.altKey || event.shiftKey ||
        String(event.key || "").toLowerCase() !== "a") return;
    writingSelectAllAtFocus(runtime, event, writingShortcutTarget(runtime, event));
  }, {capture: true, signal});
  doc.addEventListener("pointerdown", clear, {capture: true, signal});
  doc.addEventListener("focusin", event => {
    const target = event.composedPath?.()[0] || event.target;
    if (!paper.contains(target)) clear();
  }, {signal});
  // beforeinput still needs the selected author range for replacement history
  // and citation deletion. Invalidate only after that edit has been consumed.
  paper.addEventListener("input", clear, {signal});
  doc.defaultView?.addEventListener("blur", clear, {signal});
  doc.defaultView?.addEventListener("care-workspace-before-navigation", clear, {signal});
  signal.addEventListener("abort", clear, {once: true});
}

function writingShortcutTarget(runtime, event) {
  const target = event.composedPath?.().find(node => node?.nodeType === Node.ELEMENT_NODE) || event.target;
  return target && runtime.root.contains(target) ? target : null;
}

function writingPrimaryShortcut(event) {
  const platform = globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform || "";
  if (/mac|iphone|ipad|ipod/i.test(platform) && event.ctrlKey) return false;
  return Boolean(event.metaKey) !== Boolean(event.ctrlKey) && !event.getModifierState?.("AltGraph") &&
    !(event.ctrlKey && event.altKey);
}

function writingSaveShortcut(runtime, event) {
  if (event.defaultPrevented || event.isComposing || runtime.composing || runtime.composingFootnote ||
      (!runtime.docId && !runtime.binder?.bookOverviewId) || !writingPrimaryShortcut(event) || event.altKey || event.shiftKey ||
      String(event.key || "").toLowerCase() !== "s") return false;
  event.preventDefault();
  send(runtime, "save");
  return true;
}

function writingFormatShortcut(runtime, event) {
  if (event.defaultPrevented || !writingPrimaryShortcut(event) || event.isComposing || runtime.composing ||
      runtime.composingFootnote || (!runtime.binder?.bookOverviewId && runtime.paper.contentEditable !== "true")) return false;
  const key = String(event.key || "").toLowerCase();
  if (!event.altKey && !event.shiftKey && key === "a") {
    return writingSelectAllAtFocus(runtime, event, writingShortcutTarget(runtime, event));
  }
  if (event.altKey) {
    if (event.shiftKey) return false;
    const style = {Digit0: "p", Digit1: "h1", Digit2: "h2", Digit3: "h3"}[event.code];
    if (!style) return false;
    event.preventDefault();
    rememberSelection(runtime);
    formatText(runtime, "formatBlock", style);
    return true;
  }
  const alignment = event.shiftKey && {l: "left", e: "center", r: "right", j: "justify"}[key];
  const command = event.shiftKey
    ? {Digit7: "insertOrderedList", Digit8: "insertUnorderedList", KeyX: "strikeThrough"}[event.code] ||
      {"7": "insertOrderedList", "8": "insertUnorderedList", x: "strikeThrough"}[key]
    : {b: "bold", i: "italic", u: "underline"}[key];
  if (alignment) {
    event.preventDefault();
    rememberSelection(runtime);
    formatText(runtime, "align", alignment);
    return true;
  }
  if (!command) return false;
  event.preventDefault();
  rememberSelection(runtime);
  formatText(runtime, command);
  return true;
}

function applyParagraphStarter(runtime, event) {
  if (event.key !== " " || event.altKey || event.metaKey || event.ctrlKey ||
      event.isComposing || runtime.composing || runtime.paper.contentEditable !== "true") return;
  rememberSelection(runtime);
  const {paper, range} = runtime;
  const block = range && topBlock(paper, range.startContainer);
  const prefix = range?.startContainer;
  if (!range?.collapsed || !["p", "div"].includes(block?.localName) ||
      block.childNodes.length !== 1 || prefix !== block.firstChild ||
      prefix.nodeType !== Node.TEXT_NODE || range.startOffset !== prefix.length) return;
  const format = paragraphStarters.get(prefix.textContent);
  if (!format) return;

  event.preventDefault();
  beginWritingEdit(runtime, "format", range);
  const blockId = block.dataset.blockId;
  if (format[0] === "formatBlock") {
    const caret = document.createRange();
    const blank = element("br");
    block.replaceChildren(blank);
    caret.setStartBefore(blank);
    caret.collapse(true);
    styleWritingBlocks(runtime, caret, format[1]);
    markEdited(runtime, true);
    return;
  }
  const selection = selectionFor(paper);
  const wholePrefix = range.cloneRange();
  wholePrefix.setStart(prefix, 0);
  selection.removeAllRanges();
  selection.addRange(wholePrefix);
  runtime.applyingStarter = true;
  try {
    if (document.execCommand("delete")) {
      document.execCommand(format[0], false, format[1]);
    } else {
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand("insertText", false, " ");
    }
  } finally {
    runtime.applyingStarter = false;
  }
  rememberSelection(runtime);
  const replacement = runtime.range && topBlock(paper, runtime.range.startContainer);
  if (replacement && !replacement.dataset.blockId && !findBlock(runtime, blockId)) {
    replacement.dataset.blockId = blockId;
  }
  markEdited(runtime, true);
}

function insertClipboard(runtime, target, text, html = "") {
  if (!currentClipboardTarget(runtime, target) || runtime.paper.contentEditable !== "true") return;
  const range = restoreSelection(runtime, target.range).cloneRange();
  beginWritingEdit(runtime, "paste", range);
  if (html) {
    const scratch = element("div");
    scratch.append(safeFragment(html));
    if (scratch.textContent.trim() && clipboardEdit("insertHTML", scratch.innerHTML)) {
      markEdited(runtime, true);
      return;
    }
    if (!text) text = renderedText(runtime, scratch);
  }
  if (!text) return;
  text = text.replace(/\r\n?/g, "\n");
  if (!clipboardEdit("insertText", text)) {
    // WebKit can reject the editing command for a shadow-root selection.
    // Keep the pasted text at the stored caret even in that case.
    range.deleteContents();
    range.insertNode(document.createTextNode(text));
    range.collapse(false);
    restoreSelection(runtime, range);
  }
  markEdited(runtime, true);
}

function studioClipboardSource(runtime, text, html, token) {
  if (!runtime.writingClipboardRequest && !runtime.librarySourceRequests.size) return null;
  if (!token && html && html.length < 800000) {
    const template = element("template");
    template.innerHTML = html;
    const tags = template.content.querySelectorAll("[data-care-studio-source]");
    if (tags.length === 1) token = tags[0].getAttribute("data-care-studio-source");
  }
  if (!token || token.length > 100) return null;
  let packet;
  try {
    const stored = JSON.parse(sessionStorage.getItem("care-studio-source-clipboard-v1"));
    if (stored?.token !== token) return null;
    packet = stored.packet;
  } catch {
    return null;
  }
  const quoting = packet?.kind === "passage" && packet.mode === "passage-quote";
  if (!writingSearchKinds.has(packet?.kind) || (!quoting && packet.mode !== "reference") ||
      !packet.request || (packet.request !== runtime.writingClipboardRequest && !runtime.librarySourceRequests.has(packet.request)) ||
      typeof packet.id !== "string" || !packet.id || packet.id.length > 300 ||
      typeof packet.work_id !== "string" || !packet.work_id || packet.work_id.length > 300 ||
      typeof packet.source_text !== "string" || !packet.source_text.trim() ||
      packet.source_text.length > 2000000) return null;
  if (quoting) {
    if (typeof packet.quote !== "string" || !packet.quote || packet.quote.length > studioReferenceSelectionLimit - 2 ||
        packet.quote !== packet.quote.trim() || packet.text !== packet.quote ||
        text.replace(/\r\n?/g, "\n") !== packet.quote ||
        !packet.source_text.replace(/\s+/g, " ").includes(packet.quote.replace(/\s+/g, " "))) return null;
  } else if (packet.text !== packet.id || text !== packet.id) return null;
  const {kind, id, work_id, mode, source_text, source_version, request} = packet;
  const source = {kind, id, work_id, mode, source_text, request};
  if (quoting) source.quote = packet.quote;
  if (typeof source_version === "string" && source_version) source.source_version = source_version;
  return source;
}

function citationPoint(runtime, range) {
  const {paper} = runtime;
  const {endContainer: node, endOffset: offset} = range;
  const next = blockAtBoundary(paper, node, offset, false);
  const block = next || blockAtBoundary(paper, node, offset, true);
  if (!block?.dataset.blockId) return null;
  const position = offsetInBlock(block, node, offset, !next);
  return {
    blockId: block.dataset.blockId,
    selection: {start: position, end: position, end_block_id: block.dataset.blockId, text: ""},
  };
}

function insertCitedClipboard(runtime, target, source) {
  if (!currentClipboardTarget(runtime, target) || runtime.paper.contentEditable !== "true") return;
  if (source.mode === "passage-quote") return insertSourceQuotation(runtime, target, source);
  if (runtime.queued && runtime.queued.type !== "scan") {
    status(runtime, "Wait for the current draft action, then paste the reference again.", true);
    return;
  }
  const range = restoreSelection(runtime, target.range).cloneRange();
  const anchor = passageSelection(runtime, range, studioReferenceSelectionLimit) || citationPoint(runtime, range);
  range.collapse(false);
  restoreSelection(runtime, range);
  if (anchor) {
    runtime.pastedFootnoteCaret = {documentId: runtime.docId, range, spaces: ""};
    send(runtime, "paste-cited", {source, block_id: anchor.blockId, selection: anchor.selection});
  } else status(runtime, "Place the cursor in a paragraph to paste a Library reference.", true);
}

function insertSourceQuotation(runtime, target, source) {
  if (runtime.pending || (runtime.queued && !["scan", "scan-deeper"].includes(runtime.queued.type))) {
    status(runtime, "Wait for the current draft save, then paste the quotation again.", true);
    return;
  }
  const range = restoreSelection(runtime, target.range).cloneRange();
  if (selectedFootnotes(runtime.paper, range).length) {
    status(runtime, "Place the cursor beside the existing footnotes to paste this quotation.", true);
    return;
  }
  const before = writingClipboardState(runtime);
  try {
    runtime.applyingClipboard = true;
    const inserted = insertWritingSourceQuote(runtime, range, source.quote);
    normalizeBlocks(runtime.paper, runtime.blocks);
    runtime.blocks = new Map([...runtime.paper.children].map(block => [block.dataset.blockId, blockText(block)]));
    const anchor = passageSelection(runtime, inserted.quotedRange, studioReferenceSelectionLimit);
    if (!anchor) throw new Error("Place the cursor in a paragraph to paste this quotation.");
    const caret = inserted.nextRange;
    restoreSelection(runtime, caret);
    runtime.snapshot = null;
    rememberSelection(runtime);
    runtime.sourceQuoteEdit = {before, after: {
      ...capture(runtime), bookmark: writingHistoryBookmark(runtime, caret), positions: writingHistoryPositions(runtime),
    }};
    runtime.pastedFootnoteCaret = {documentId: runtime.docId, range: caret.cloneRange(),
      continuationBlockId: inserted.continuation.dataset.blockId, spaces: ""};
    runtime.queued = null;
    send(runtime, "paste-cited", {source, block_id: anchor.blockId, selection: anchor.selection});
  } catch (error) {
    runtime.sourceQuoteEdit = null;
    runtime.pastedFootnoteCaret = null;
    restoreWritingClipboard(runtime, before);
    status(runtime, error.message || "CARE could not paste this quotation. Try again.", true);
  } finally { runtime.applyingClipboard = false; }
}

function pasteClipboard(runtime, target, text, html = "", metadata = "", fragmentMetadata = "") {
  const fragment = studioClipboardFragment(text, html, fragmentMetadata);
  if (fragment) return insertWritingFragment(runtime, target, fragment);
  const source = studioClipboardSource(runtime, text, html, metadata);
  if (source) insertCitedClipboard(runtime, target, source);
  else insertClipboard(runtime, target, text, html);
}

function paste(runtime, event) {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  event.preventDefault();
  pasteClipboard(runtime, clipboardTarget(runtime),
    clipboard.getData("text/plain"), clipboard.getData("text/html"), clipboard.getData(studioSourceMime), clipboard.getData(studioFragmentMime));
}

async function pasteFromMenu(runtime) {
  if (runtime.binder?.bookOverviewId) return pasteBinderBookFromMenu(runtime);
  const target = clipboardTarget(runtime);
  if (!currentClipboardTarget(runtime, target) || runtime.paper.contentEditable !== "true") return;
  let text = "", html = "", metadata = "", fragment = "";
  {
    try {
      const items = await navigator.clipboard.read();
      const item = items.find(item => item.types.includes("text/plain"));
      if (item) {
        const read = async type => item.types.includes(type) ? (await item.getType(type)).text() : "";
        [text, html, metadata, fragment] = await Promise.all([
          read("text/plain"), read("text/html").catch(() => ""),
          read(item.types.includes(studioSourceMime) ? studioSourceMime : "web " + studioSourceMime).catch(() => ""),
          read(item.types.includes(studioFragmentMime) ? studioFragmentMime : "web " + studioFragmentMime).catch(() => ""),
        ]);
      }
    } catch {
      // Native paste in the dialog can still read the source data.
    }
  }
  if (text) {
    const copied = studioClipboardFragment(text, html, fragment);
    if (copied) return insertWritingFragment(runtime, target, copied);
    const source = studioClipboardSource(runtime, text, html, metadata);
    if (source) insertCitedClipboard(runtime, target, source);
    else insertClipboard(runtime, target, text);
    return;
  }
  try {
    text = await navigator.clipboard.readText();
  } catch {
    // The explicit paste gesture in the dialog works without clipboard read access.
  }
  if (text) insertClipboard(runtime, target, text);
  else showClipboardDialog(runtime, target, "paste");
}

function setup(root, api) {
  const get = selector => root.querySelector(selector);
  const drawerTools = get("#care-writing-drawer-tools");
  const drawerToolsToggle = get('[data-action="drawer-tools"]');
  const drawerToolsOpen = () => drawerToolsToggle.getAttribute("aria-expanded") === "true";
  const setDrawerTools = open => drawerToolsToggle.setAttribute("aria-expanded", String(open));
  const searchSettings = preferredWritingSearchSettings();
  const runtime = {
    root, api, docId: "", revision: 0, blocks: new Map(), references: [], footnoteNotes: new Map(), clipboardEpoch: 0,
    librarySourceRequests: new Set(),
    activePane: "", activeResearchTab: "suggestions", formattingOpen: false, focus: false,
    continuous: false, controller: new AbortController(),
    workspace: get("[data-workspace]"), empty: get("[data-empty]"), emptyStatus: get("[data-empty-status]"),
    select: get("[data-documents]"), drawerDraftLabel: get("[data-drawer-draft-label]"),
    title: get("[data-title]"), paper: get("[data-paper]"),
    status: get("[data-status]"), count: get("[data-count]"), format: get("[data-format]"),
    alignment: get("[data-alignment]"),
    fontFamily: get("[data-font-family]"), fontSize: get("[data-font-size]"), lineSpacing: get("[data-line-spacing]"),
    panel: get("[data-research]"), suggestionPane: get("[data-suggestions]"), referencePane: get("[data-references]"),
    readingPane: get("[data-reading]"), readingContent: get("[data-reading-content]"),
    libraryDock: get("[data-library-dock]"), libraryFrame: get("[data-library-frame]"),
    libraryLoading: get("[data-library-loading]"), libraryExpanded: false,
    libraryResume: get('[data-action="resume-library"]'),
    historyPane: get("[data-history]"), historyList: get("[data-history-list]"), historyKind: "axioms", historyRequested: new Set(),
    footnotes: get("[data-footnotes]"), footnoteList: get("[data-footnote-list]"),
    footnoteModeButton: get("[data-footnote-mode]"),
    navigator: get("[data-writing-navigator]"), outline: get("[data-outline]"), outlineList: get("[data-outline-list]"),
    outlineDisclosure: get("[data-outline-disclosure]"), formatting: get("[data-formatting]"),
    formatLauncher: get('[data-action="open-formatting"]'),
    writingFullscreenButton: get('[data-action="writing-fullscreen"]'),
    query: get("[data-query]"), live: get("[data-live]"), anchor: get("[data-anchor]"), results: get("[data-results]"),
    searchStatus: get("[data-search-status]"), searchKind: "axiom", suggestionKind: "axiom", suggestions: [],
    bookmarkStatus: get("[data-suggestion-bookmark-status]"), savedAxiomIds: new Set(),
    searchMode: searchSettings.mode, searchScope: searchSettings.scope, searchWorkId: "",
    searchBooks: [], searchBookId: searchSettings.book_id || "",
    searchModeSelect: get("[data-search-mode]"), searchScopeSelect: get("[data-search-scope]"),
    searchSettingSummary: get("[data-search-setting-summary]"), searchSettingHelp: get("[data-search-setting-help]"),
    searchSettingsDetails: get("[data-search-settings]"), searchSubmit: get("[data-search-submit]"),
    searchHint: get("[data-search-hint]"), searchBookPicker: get("[data-search-book-picker]"),
    searchBookFilter: get("[data-search-book-filter]"), searchBookSelect: get("[data-search-book]"),
    searchBookStatus: get("[data-search-book-status]"),
    draftReviewPane: get("[data-draft-review-pane]"), draftReviewModelSelect: get("[data-draft-review-model]"),
    draftReviewButton: get('[data-action="review-draft"]'), draftReviewPollButton: get('[data-action="review-poll"]'),
    draftReviewStatus: get("[data-draft-review-status]"), draftReviewRevision: get("[data-draft-review-revision]"),
    draftReviewFindings: get("[data-draft-review-findings]"), reviewModels: [], draftReview: null,
    searchDeeper: get("[data-search-deeper]"), searchDeeperButton: get('[data-action="scan-deeper"]'),
    searchDepthStatus: get("[data-search-depth-status]"),
    refCount: get("[data-ref-count]"), referenceList: get("[data-reference-list]"),
    clipboardDialog: get("[data-clipboard-dialog]"), clipboardField: get("[data-clipboard-field]"),
  };
  installWritingA4(runtime);
  installWritingSelection(runtime);
  installWritingSelectAll(runtime);
  installBinderBookChapterSelection(runtime);
  installWritingPasteMatch(runtime);
  installLibrarianFind(runtime);
  installFootnoteMode(runtime);
  installFootnoteNotes(runtime);
  installFootnoteFocusReturn(runtime);
  installWritingSearchScroll(runtime);
  runtime.libraryPaneHistory = createLibraryPaneHistory(runtime.libraryDock, entry => {
    paintLibraryDock(runtime, {...entry, request: id(), draft_reference: ""}, true);
  });
  function on(node, name, handler) {
    node.addEventListener(name, handler, {signal: runtime.controller.signal});
  }
  // Confirm that a native edit changed only one text node before skipping the
  // structural cleanup. Browsers can also emit insertText for DOM rewrites.
  let nativeTextEdit = null;
  let nativeTextRecords = [];
  const nativeTextObserver = new MutationObserver(records => { nativeTextRecords.push(...records); });
  function finishNativeTextEdit(inputType) {
    if (!nativeTextEdit) return;
    const records = nativeTextRecords.concat(nativeTextObserver.takeRecords());
    nativeTextObserver.disconnect();
    const edit = nativeTextEdit;
    nativeTextEdit = null;
    nativeTextRecords = [];
    if (edit.inputType !== inputType) return;
    const isolated = records.length && records.every(record => record.type === "characterData" && record.target === edit.node);
    return {typing: true, textBlock: isolated ? edit.block : null};
  }
  root.ownerDocument.addEventListener("care:numogram-draft-scan", event => {
    if (runtime.compact || !runtime.docId || !root.isConnected) return;
    event.detail.receive(runtime.paper);
  }, {signal: runtime.controller.signal});
  runtime.controller.signal.addEventListener("abort", () => nativeTextObserver.disconnect(), {once: true});
  on(runtime.paper, "beforeinput", event => {
    finishNativeTextEdit();
    if (runtime.applyingClipboard) return;
    if (editFootnoteAtCaret(runtime, event)) return;
    const native = footnoteNativeEditRange(runtime.paper, event);
    const authoredSelection = writingSelectionRange(runtime.paper);
    if (!event.defaultPrevented && !event.isComposing && !runtime.composing && event.cancelable &&
        runtime.paper.contentEditable === "true" && /^(insertText|insertParagraph|insertLineBreak)$/.test(event.inputType)) {
      const {inputType, data} = event;
      const selection = authoredSelection || native;
      let handled = false;
      if (selection?.collapsed) {
        handled = inputType === "insertText" ?
          data && insertWritingBoundaryText(runtime, data, selection) : insertWritingFootnoteBreak(runtime, inputType, selection);
      } else if (selection) {
        const whole = writingWholeFootnotes(selection);
        handled = whole !== selection && replaceWritingFootnoteSelection(runtime, inputType, data, selection, whole);
      }
      if (handled) {
        event.preventDefault();
        return;
      }
    }
    const backspaceCaret = writingBackspaceCaret(runtime, event, authoredSelection, native);
    runtime.backspaceCaret = backspaceCaret;
    if (backspaceCaret) setTimeout(() => {
      if (runtime.backspaceCaret === backspaceCaret) runtime.backspaceCaret = null;
    }, 0);
    const bookmark = authoredSelection || native?.cloneRange();
    if (!authoredSelection && bookmark && event.inputType?.startsWith("delete")) {
      bookmark.collapse(!event.inputType.endsWith("Backward"));
    }
    writingHistoryBeforeInput(runtime, event, bookmark || runtime.range);
    if (event.defaultPrevented || runtime.composing || event.isComposing ||
        !/^(delete|insert)/.test(event.inputType || "")) return;
    const caret = authoredSelection || native;
    const node = caret?.startContainer;
    const plainTextEdit = writingHistoryGroupedEdits.has(event.inputType) && caret?.collapsed &&
      node.nodeType === Node.TEXT_NODE && !node.parentElement.closest(writingSelectionWidget) &&
      (event.inputType === "insertText" || native?.startContainer === node && native.endContainer === node);
    const block = plainTextEdit && topBlock(runtime.paper, node);
    if (block?.dataset.blockId && runtime.blocks.has(block.dataset.blockId) && !backspaceCaret) {
      nativeTextEdit = {inputType: event.inputType, node, block};
      nativeTextObserver.observe(runtime.paper, {characterData: true, childList: true, attributes: true, subtree: true});
    }
    const selectionRange = authoredSelection && !authoredSelection.collapsed ? authoredSelection : native || authoredSelection;
    const range = selectionRange && writingWholeFootnotes(selectionRange);
    if ((!range || range.collapsed) && !backspaceCaret) return;
    const identities = range && !range.collapsed ?
      selectedFootnotes(runtime.paper, range).map(marker => marker.dataset.writingFootnote) : [];
    if (identities.length && !canChangeFootnotes(runtime) && event.cancelable) {
      event.preventDefault();
      return;
    }
    const joining = native && event.inputType.startsWith("delete") &&
      footnoteParagraphJoin(runtime.paper, range, authoredSelection);
    const selection = joining || backspaceCaret ?
      {identities: [], preserved: [...new Set([...identities, ...(backspaceCaret?.preserved || [])])]} : {identities};
    runtime.selectedFootnotes = selection;
    setTimeout(() => {
      if (runtime.selectedFootnotes === selection) runtime.selectedFootnotes = null;
    }, 0);
  });
  on(runtime.paper, "input", event => {
    const nativeEdit = finishNativeTextEdit(event.inputType);
    if (runtime.applyingClipboard) return;
    if (writingHistoryInput(runtime, event)) return;
    if ((event.isComposing || runtime.composing) && typeof captureWritingBrowserRecovery === "function") {
      captureWritingBrowserRecovery(runtime, nativeEdit?.textBlock, false, true);
    }
    if (!event.isComposing && !runtime.composing && !runtime.applyingStarter) {
      const selection = runtime.selectedFootnotes;
      runtime.selectedFootnotes = null;
      const backspaceCaret = runtime.backspaceCaret;
      runtime.backspaceCaret = null;
      const removed = nativeEdit?.textBlock ? [] : removedByNativeFootnoteEdit(runtime, event.inputType, selection);
      const removed_footnotes = removed.length && canChangeFootnotes(runtime) && omitFootnotes(runtime, removed);
      markEdited(runtime, true, removed_footnotes || [], backspaceCaret,
        event.inputType?.startsWith("insert") ? "insert" : true, removed_footnotes ? undefined : nativeEdit);
      if (removed_footnotes) {
        paintReferences(runtime);
        send(runtime, "delete-footnotes", {removed_footnotes});
      }
      noteTyping(runtime, event.isTrusted && /^(insertText|insertParagraph|insertLineBreak|insertReplacementText|deleteContentBackward|deleteContentForward)$/.test(event.inputType));
    }
  });
  on(runtime.paper, "keydown", event => {
    if (editFootnoteAtCaret(runtime, event) || writingHistoryKey(runtime, event) ||
        tabInWriting(runtime, event) || writingFormatShortcut(runtime, event)) return;
    if (applyParagraphStarter(runtime, event) || event.defaultPrevented || !event.cancelable || event.isComposing ||
        runtime.composing || event.altKey || event.metaKey || event.ctrlKey) return;
    // Tab-focused citation links keep their keyboard activation. A prose
    // caret near the same superscript should keep editing the manuscript.
    if (runtime.paper.getRootNode().activeElement?.matches?.(inlineFootnote)) return;
    if (event.key === "Enter" &&
        insertWritingFootnoteBreak(runtime, event.shiftKey ? "insertLineBreak" : "insertParagraph")) event.preventDefault();
    if (event.key === " " && insertWritingBoundaryText(runtime, " ")) event.preventDefault();
  });
  on(runtime.paper, "click", event => {
    runtime.clickedA4Gap = clickedWritingA4Gap(runtime, event);
  });
  on(runtime.title, "input", () => markEdited(runtime));
  on(runtime.title, "keydown", event => {
    if (event.key !== "Enter" || event.isComposing || runtime.title.readOnly) return;
    event.preventDefault();
    restoreSelection(runtime);
  });
  on(runtime.paper, "compositionstart", () => {
    const selection = writingSelectionRange(runtime.paper);
    const whole = selection && writingWholeFootnotes(selection);
    if (whole && whole !== selection) restoreSelection(runtime, whole);
    beginWritingEdit(runtime, "composition");
    runtime.composing = true;
    cancelWritingFormatDismissal(runtime);
    if (runtime.binder) cancelWritingBinderDismissal(runtime);
    clearTimeout(runtime.saveTimer);
    runtime.saveTimer = 0;
    clearTimeout(runtime.paperSummaryTimer);
  });
  on(runtime.paper, "compositionend", event => {
    runtime.composing = false;
    markEdited(runtime, true, [], null, "insert");
    noteTyping(runtime, event.isTrusted && Boolean(event.data));
  });
  on(runtime.paper, "paste", event => paste(runtime, event));
  on(runtime.root, "copy", event => nativeWritingClipboard(runtime, event));
  on(runtime.root, "cut", event => nativeWritingClipboard(runtime, event, true));
  on(window, "message", event => handleLibraryFrameMessage(runtime, event));
  if (runtime.historyPane) on(runtime.historyPane, "scroll", () => {
    const pane = runtime.historyPane;
    if (pane.scrollHeight - pane.scrollTop - pane.clientHeight < 180) loadHistoryText(runtime);
  });
  on(runtime.clipboardDialog, "submit", event => {
    event.preventDefault();
    const target = runtime.clipboardTarget;
    const text = runtime.clipboardField.value;
    const matchStyle = runtime.clipboardMatchStyle;
    runtime.clipboardDialog.close();
    if (target) {
      if (matchStyle) insertWritingMatchStyle(runtime, target, text);
      else insertClipboard(runtime, target, text);
    }
  });
  on(runtime.clipboardField, "paste", event => {
    const clipboard = event.clipboardData;
    const target = runtime.clipboardTarget;
    if (!clipboard || !target || runtime.clipboardField.readOnly || runtime.clipboardMatchStyle) return;
    const source = studioClipboardSource(runtime,
      clipboard.getData("text/plain"), clipboard.getData("text/html"), clipboard.getData(studioSourceMime), clipboard.getData(studioFragmentMime));
    if (!source) return;
    event.preventDefault();
    runtime.clipboardTarget = null;
    runtime.clipboardDialog.close();
    insertCitedClipboard(runtime, target, source);
  });
  const recoveryVersions = get("[data-browser-recovery-versions]");
  if (recoveryVersions) on(recoveryVersions, "change", () => selectWritingBrowserCopy(runtime, Number(recoveryVersions.value)));
  on(runtime.clipboardDialog, "close", () => {
    const target = runtime.clipboardTarget;
    runtime.clipboardTarget = null;
    runtime.clipboardMatchStyle = false;
    runtime.clipboardField.value = "";
    if (target && currentClipboardTarget(runtime, target) && !runtime.paper.matches(":focus")) {
      restoreSelection(runtime, target.range);
    }
  });
  // Pasted and dropped markup must both pass through the editor allowlist.
  on(runtime.paper, "drop", event => {
    if (dropFootnote(runtime, event)) return;
    if (event.dataTransfer?.types.includes("text/html") || event.dataTransfer?.files.length) event.preventDefault();
  });
  on(runtime.paper, "dragstart", event => {
    const selection = writingSelectionRange(runtime.paper);
    if (runtime.footnotePointerDragging || event.target.closest?.(inlineFootnote) ||
        (selection && selectedFootnotes(runtime.paper, writingWholeFootnotes(selection)).length)) event.preventDefault();
  });
  on(runtime.paper, "dragover", event => {
    if (!runtime.draggingFootnote) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  });
  on(runtime.paper, "dragend", () => { runtime.draggingFootnote = null; });
  installFootnotePointerDrag(runtime);
  const rememberNativeSelection = () => rememberSelection(runtime,
    runtime.paper.dataset.empty === undefined ? undefined : runtime.paper.dataset.empty === "false");
  for (const event of ["pointerup", "keyup", "focus"]) on(runtime.paper, event, rememberNativeSelection);
  on(document, "selectionchange", rememberNativeSelection);
  on(window, "care-workspace-before-navigation", event => {
    if (event.detail?.saveEditor) event.detail.saveEditor(done => holdNavigation(runtime, done, true));
    else if (typeof event.detail?.resume === "function" && holdNavigation(runtime, event.detail.resume)) event.preventDefault();
  });
  on(window, "care-writing-binder-selection-request", () => reportWritingBinderSelection(runtime));
  on(window, "care-writing-file-command", event => {
    if (runtime.compact || !root.isConnected) return;
    const command = event.detail?.command;
    if (command === "studio-backup") return requestStudioBackup(runtime);
    if (command === "recovery-history" && typeof requestWritingRecoveryHistory === "function") {
      return requestWritingRecoveryHistory(runtime);
    }
    if (command === "export" && runtime.binder?.bookOverviewId) {
      const bookId = runtime.binder.bookOverviewId;
      const prepare = () => {
        const book = runtime.binder.contents.booksById.get(bookId);
        if (!book) return;
        binderBookAction(runtime, bookId, "book-export", {
          document_revisions: Object.fromEntries(book.sections.map(section => [section.document_id, section.revision])),
        });
      };
      if (!flushBinderBook(runtime, prepare)) prepare();
      return;
    }
    if (command === "copy") return void copyText(runtime);
    if (command === "copy-cited") return void copyWritingWithFootnotes(runtime);
    if (command === "paste") return void pasteFromMenu(runtime);
    if (command === "paste-match-style") return void pasteWritingAndMatchStyle(runtime);
    if (command === "binder") return toggleWritingBinder(runtime);
    if (command === "select-drafts") return openWritingBinder(runtime);
    if (command === "select-draft" && typeof event.detail.target_id === "string" && runtime.binder) {
      const id = event.detail.target_id;
      openWritingBinder(runtime, false);
      return setWritingBinderDraft(runtime, id, !runtime.binder.order.includes(id));
    }
    if (command === "find") {
      if (!requestWritingFind(runtime)) openWritingFind(runtime);
      return;
    }
    if (command === "format" || command === "footnote-style") return openWritingFormatting(runtime, command === "footnote-style");
    if (command === "manual-footnote") return insertManualFootnote(runtime);
    if (command === "open-recent" && typeof event.detail.target_id === "string") {
      return send(runtime, "open", {target_id: event.detail.target_id});
    }
    if (command === "open-recent-book" && typeof event.detail.target_id === "string") {
      return send(runtime, "open-book", {target_id: event.detail.target_id});
    }
    if (!["new", "files", "import", "save", "export", "peer-review-import", "open-care-reader", "remote-share", "remote-review-request", "remote-connect", "discovery-publish"].includes(command)) return;
    const visibleBook = runtime.binder?.bookOverviewId && !runtime.binder.reading.hidden &&
      runtime.binder.contents.booksById.get(runtime.binder.bookOverviewId);
    if (command === "discovery-publish") {
      return send(runtime, command, visibleBook ? {book_id: visibleBook.id} : {});
    }
    if (visibleBook && ["remote-share", "remote-review-request"].includes(command)) {
      return send(runtime, "remote-send", {book_id: visibleBook.id, initial_mode: command === "remote-review-request" ? "reader" : "editor"});
    }
    if (visibleBook && command === "export") return prepareBinderBook(runtime, "book-export");
    if (visibleBook && command === "open-care-reader" &&
        (!event.detail.reader_choice || event.detail.reader_choice === "current")) {
      event.preventDefault();
      return openWritingBookReader(runtime, visibleBook);
    }
    if (command === "new") {
      runtime.focusNewDraft = true;
      const folder = event.detail.folder_id;
      return send(runtime, "new", typeof folder === "string" && folder ? {folder_id: folder} : {});
    }
    if (command === "open-care-reader") {
      event.preventDefault();
      const {reader_choice, reader_target} = event.detail;
      const sameDraft = reader_choice === "current" ||
        (reader_choice === "open" && reader_target === `draft:${runtime.docId}`);
      if (sameDraft && runtime.a4?.well) {
        const well = runtime.a4.well;
        runtime.measureWritingScroll?.();
        rememberWritingModePosition(window, "reader", runtime.docId, well, runtime.paper.children, "data-block-id", {
          top: well.getBoundingClientRect().top + writingViewportInset(well),
          zoom: runtime.documentZoom?.snapshot(),
          layout: {binderOpen: runtime.root.classList.contains("binder-open"), pageLayout: runtime.continuous ? "continuous" : "paper",
            footnotes: writingModeFootnotes(runtime)},
          documentOf: () => runtime.docId,
        });
        if (typeof beginWritingModeTransition === "function") beginWritingModeTransition(window, "reader", runtime.docId);
      }
      const navigate = () => send(runtime, command, {reader_choice, reader_target});
      if (sameDraft && typeof afterWritingModeSnapshot === "function") return afterWritingModeSnapshot(window, navigate);
      return navigate();
    }
    send(runtime, command);
  });
  document.addEventListener("click", event => {
    if (!root.isConnected || runtime.replayingNavigation) return;
    const target = event.target.closest?.(shellNavigation);
    if (!target) return;
    if (target.matches(".st-key-care_study_library button") && openWritingLibrary(runtime)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const selector = shellNavigation.split(",").find(option => target.matches(option));
    const resume = () => {
      runtime.replayingNavigation = true;
      try {
        document.querySelector(selector)?.click();
      } finally {
        runtime.replayingNavigation = false;
      }
    };
    if (holdNavigation(runtime, resume)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, {capture: true, signal: runtime.controller.signal});
  on(document, "keydown", event => {
    if (root.isConnected && deletePrintedFootnoteSelection(runtime, event)) return;
    if (event.defaultPrevented || event.key !== "Escape" || event.isComposing ||
        runtime.compact || !root.isConnected || runtime.clipboardDialog.open || document.querySelector('[role="dialog"]')) return;
    event.preventDefault();
    if (minimizeWritingFullscreenCompanion(runtime)) return;
    if (runtime.writingFullscreen && runtime.panel.hidden && !runtime.peerReview?.close()) {
      setWritingFullscreen(runtime, false);
      runtime.writingFullscreenButton.focus({preventScroll: true});
      return;
    }
    if (runtime.writingFullscreen) {
      if (!runtime.panel.hidden) togglePane(runtime, "research");
      return;
    }
    if (runtime.libraryExpanded && !runtime.libraryMinimized) setLibraryExpanded(runtime, false)?.focus();
    else if (!runtime.peerReview?.close()) togglePane(runtime, "research");
  });
  on(window, "beforeunload", event => {
    if (!root.isConnected) return;
    const bookDirty = typeof binderBookDirty === "function" && binderBookDirty(runtime);
    const draftDirty = runtime.docId && (runtime.collaboration ? writingSharedDirty(runtime.collaboration) :
      !same(capture(runtime), runtime.base));
    if (!bookDirty && !draftDirty) return;
    if (draftDirty) storeRecovery(runtime);
    event.preventDefault();
    event.returnValue = "";
  });
  const preserveOnHide = () => {
    if (!root.isConnected) return;
    storeRecovery(runtime);
    if (typeof flushWritingRecoveryTargets === "function") flushWritingRecoveryTargets(runtime, true);
  };
  on(window, "pagehide", preserveOnHide);
  on(document, "visibilitychange", () => {
    if (document.visibilityState === "hidden") preserveOnHide();
  });
  on(window, "online", () => {
    if (typeof flushWritingRecoveryTargets === "function") flushWritingRecoveryTargets(runtime);
  });
  on(runtime.paper, "focusout", () => scheduleSave(runtime, 0));
  on(runtime.paper, "focusin", () => {
    if (!runtime.narrowFormat) return;
    scheduleWritingFormatDismissal(runtime);
    if (runtime.binder) scheduleWritingBinderDismissal(runtime);
  });
  on(runtime.title, "focusout", () => scheduleSave(runtime, 0));
  on(runtime.select, "change", () => {
    const targetId = runtime.select.value;
    runtime.select.value = runtime.docId;
    if (!targetId || targetId === runtime.docId) return;
    if (runtime.compact) setDrawerTools(false);
    send(runtime, "open", {target_id: targetId});
  });
  on(runtime.formatting, "pointerdown", () => {
    cancelWritingFormatDismissal(runtime);
    rememberSelection(runtime);
  });
  on(runtime.formatLauncher, "pointerdown", () => rememberSelection(runtime));
  on(runtime.formatting, "focusin", () => cancelWritingFormatDismissal(runtime));
  on(runtime.format, "change", () => formatText(runtime, "formatBlock", runtime.format.value));
  on(runtime.alignment, "change", () => formatText(runtime, "align", runtime.alignment.value));
  on(runtime.fontFamily, "change", () => formatText(runtime, "fontFamily", runtime.fontFamily.value));
  on(runtime.fontSize, "change", () => formatText(runtime, "fontSize", runtime.fontSize.value));
  on(runtime.lineSpacing, "change", () => formatText(runtime, "lineSpacing", runtime.lineSpacing.value));
  on(runtime.fontSize, "keydown", event => {
    if (event.key !== "Enter" || event.isComposing || !runtime.fontSize.validity.valid) return;
    event.preventDefault();
    formatText(runtime, "fontSize", runtime.fontSize.value);
  });
  on(get("[data-search-form]"), "submit", event => {
    event.preventDefault();
    scan(runtime, "query");
  });
  on(runtime.searchModeSelect, "change", () => chooseWritingSearchSettings(runtime));
  on(runtime.searchScopeSelect, "change", () => chooseWritingSearchSettings(runtime));
  on(runtime.searchBookFilter, "input", () => paintWritingSearchBooks(runtime));
  on(runtime.searchBookSelect, "change", () => chooseWritingSearchBook(runtime));
  on(runtime.draftReviewModelSelect, "change", () => paintDraftReview(runtime));
  on(runtime.live, "change", () => {
    if (!runtime.live.checked) clearTimeout(runtime.scanTimer);
    else scan(runtime, "passage", true);
  });
  document.addEventListener("pointerdown", event => {
    if (runtime.compact && drawerToolsOpen() && !event.composedPath().includes(root.getRootNode().host || root)) {
      setDrawerTools(false);
    }
  }, {capture: true, signal: runtime.controller.signal});
  on(root, "pointerdown", event => {
    runtime.clickedA4Gap = false;
    const marker = event.target.closest(inlineFootnote);
    if (marker && (event.metaKey || event.ctrlKey || event.altKey)) event.preventDefault();
    if (runtime.compact && drawerToolsOpen() &&
        !drawerTools.contains(event.target) && !drawerToolsToggle.contains(event.target)) setDrawerTools(false);
    if (runtime.formatMore?.open && !runtime.formatMore.contains(event.target)) runtime.formatMore.open = false;
    if (!runtime.compact && !runtime.outlineWide && runtime.outlineDisclosure.open &&
        !runtime.navigator.contains(event.target)) runtime.outlineDisclosure.open = false;
    if (event.target.closest('[data-command], [data-link-passage], [data-action="manual-footnote"], [data-action="minimize-writing"], [data-action="place-writing"]')) event.preventDefault();
  });
  on(root, "keydown", event => {
    if (typeof handleBinderBookFootnoteEvent === "function" &&
        handleBinderBookFootnoteEvent(runtime, event)) return;
    if (runtime.clipboardDialog.contains(event.target)) return;
    if (runtime.compact && event.target === runtime.select && event.key === "Escape") return;
    const printed = event.target.closest(printedFootnoteSelector);
    if (printed && writingHistoryKey(runtime, event)) return;
    if (printed && event.key === "Enter") {
      event.preventDefault();
      openFootnote(runtime, printed.dataset.openPrintedFootnote);
      return;
    }
    if (deletePrintedFootnoteSelection(runtime, event, printed)) return;
    const note = event.target.closest(footnoteNoteSelector);
    if (note && editFootnoteNoteAtCaret(runtime, note, event)) return;
    const footnote = event.target.closest("[data-writing-footnote]");
    if (footnote && !event.defaultPrevented && ["Enter", " "].includes(event.key) &&
        runtime.paper.getRootNode().activeElement === footnote) {
      event.preventDefault();
      openFootnote(runtime, footnote.dataset.writingFootnote);
      return;
    }
    if (writingSaveShortcut(runtime, event)) return;
    const bookBody = typeof binderBookEditingTarget === "function" && binderBookEditingTarget(runtime);
    if (bookBody?.contains(event.target) && writingFormatShortcut(runtime, event)) return;
    if (event.key === "Escape" && !event.isComposing) {
      if (runtime.compact && drawerToolsOpen()) {
        event.preventDefault();
        setDrawerTools(false);
        drawerToolsToggle.focus();
      } else if (runtime.compact && runtime.libraryRequest) {
        event.preventDefault();
        send(runtime, "library-close");
      } else if (!runtime.compact && runtime.outline.contains(event.target)) {
        event.preventDefault();
        runtime.outlineDisclosure.open = false;
        runtime.outlineDisclosure.querySelector("summary").focus();
      } else if (runtime.panel.contains(event.target) || runtime.outline.contains(event.target)) {
        event.preventDefault();
        togglePane(runtime, runtime.activePane);
        (runtime.compact ? drawerToolsToggle : get('[data-action="peek-research"]'))?.focus();
      } else if (runtime.focus) {
        event.preventDefault();
        runtime.focus = false;
        renderPanel(runtime);
      } else if (runtime.formatting.contains(event.target) && (!runtime.writingFullscreen || runtime.formatMore?.open)) {
        event.preventDefault();
        if (runtime.formatMore?.open) {
          runtime.formatMore.open = false;
          runtime.formatMore.querySelector("summary").focus();
        } else closeWritingFormatting(runtime);
      }
    }
  });
  on(root, "click", event => {
    if (typeof handleBinderBookFootnoteEvent === "function" &&
        handleBinderBookFootnoteEvent(runtime, event)) return;
    const pageNote = event.target.closest(printedFootnoteSelector);
    if (pageNote) {
      if (!selectedPrintedFootnotes(runtime).includes(pageNote.dataset.openPrintedFootnote)) {
        openFootnote(runtime, pageNote.dataset.openPrintedFootnote);
      }
      return;
    }
    const footnote = event.target.closest("[data-writing-footnote]");
    if (footnote) {
      if (event.metaKey || event.ctrlKey || event.detail === 0) {
        event.preventDefault();
        openFootnote(runtime, footnote.dataset.writingFootnote);
      } else if (event.detail === 1 && !event.altKey && !event.shiftKey &&
          runtime.paper.contentEditable === "true" && writingSelectionRange(runtime.paper)?.collapsed !== false) {
        const {left, right} = footnote.getBoundingClientRect();
        const rtl = getComputedStyle(footnote).direction === "rtl";
        restoreSelection(runtime, footnoteBoundary(footnote, (event.clientX >= (left + right) / 2) !== rtl));
        rememberSelection(runtime);
      }
      return;
    }
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.tab) selectTab(runtime, button.dataset.tab);
    if (button.dataset.historyKind) chooseHistoryKind(runtime, button.dataset.historyKind);
    if (button.dataset.searchKind) chooseWritingSearchKind(runtime, button.dataset.searchKind);
    if (button.dataset.command) formatText(runtime, button.dataset.command);
    const action = button.dataset.action;
    if (action === "manual-footnote") insertManualFootnote(runtime);
    if (action === "drawer-tools") {
      setDrawerTools(!drawerToolsOpen());
      return;
    }
    if (action === "recovery-history" && typeof requestWritingRecoveryHistory === "function") {
      setDrawerTools(false);
      return requestWritingRecoveryHistory(runtime);
    }
    if (action === "browser-recovery-copy" && typeof openWritingBrowserRecovery === "function") {
      setDrawerTools(false);
      return openWritingBrowserRecovery(runtime);
    }
    if (action === "new") {
      runtime.focusNewDraft = true;
      if (runtime.compact) setDrawerTools(false);
    }
    if (["save", "open", "close", "new", "studio", "files"].includes(action)) send(runtime, action);
    if (action === "reload" && (same(capture(runtime), runtime.base) || window.confirm("Reload the saved document and discard unsaved edits in this editor?"))) send(runtime, "reload");
    if (action === "copy") void copyText(runtime);
    if (action === "paste") void pasteFromMenu(runtime);
    if (action === "clipboard-close") runtime.clipboardDialog.close();
    if (action === "scan-passage") scan(runtime, "passage");
    if (action === "scan-chapter") scan(runtime, "chapter");
    if (action === "scan-draft") scan(runtime, "document");
    if (action === "scan-deeper") deepenWritingSearch(runtime);
    if (action === "focus") {
      runtime.focus = !runtime.focus;
      renderPanel(runtime);
      if (runtime.focus) restoreSelection(runtime);
    }
    if (action === "formatting") {
      if (runtime.compact) setDrawerTools(false);
      if (runtime.formattingOpen && !runtime.focus && !runtime.formatting.inert) closeWritingFormatting(runtime);
      else openWritingFormatting(runtime);
    }
    if (action === "open-formatting") openWritingFormatting(runtime);
    if (action === "close-formatting") closeWritingFormatting(runtime);
    if (action === "writing-fullscreen") {
      setWritingFullscreen(runtime, !runtime.writingFullscreen);
      if (event.detail && rangeInPaper(runtime.paper, runtime.range)) {
        restoreSelection(runtime, runtime.range, runtime.rangeReversed);
      }
    }
    if (action === "collaborate") {
      const book = runtime.binder?.bookOverviewId && !runtime.binder.reading.hidden &&
        runtime.binder.contents.booksById.get(runtime.binder.bookOverviewId);
      send(runtime, "remote-send", book ? {book_id: book.id} : {});
    }
    if (action === "ribbon-find" && !requestWritingFind(runtime)) openWritingFind(runtime);
    if (action === "ribbon-export") {
      if (runtime.binder?.bookOverviewId) prepareBinderBook(runtime, "book-export");
      else send(runtime, "export");
    }
    if (action === "select-all-text") selectWritingDocument(runtime);
    if (action === "layout") {
      rememberSelection(runtime);
      runtime.continuous = !runtime.continuous;
      try {
        localStorage.setItem("care-writing-layout", runtime.continuous ? "continuous" : "paper");
      } catch {
        // The current editor can still switch layouts when preferences are blocked.
      }
      renderLayout(runtime, true);
      const range = runtime.range;
      if (rangeInPaper(runtime.paper, range)) {
        const origin = range.getClientRects()[0];
        if (origin) scrollWritingA4Context(runtime.a4.well, origin);
      }
    }
    if (action === "panel") togglePane(runtime, "research");
    if (action === "peek-research") togglePane(runtime, "research");
    if (["history-library", "resume-library"].includes(action)) {
      const doc = runtime.root.ownerDocument;
      doc.dispatchEvent(new doc.defaultView.CustomEvent("care:library-companion-open"));
    }
    if (action === "history-library") {
      if (setLibraryMinimized(runtime, false)) return;
      send(runtime, "history-open", {kind: "library", beside: !runtime.compact});
    }
    if (action === "numogram-companion") {
      setLibraryMinimized(runtime, true);
      runtime.activePane = "";
      renderPanel(runtime);
      const doc = runtime.root.ownerDocument;
      doc.dispatchEvent(new doc.defaultView.CustomEvent("care:numogram-companion-open"));
    }
    if (action === "review-draft") reviewWritingDraft(runtime);
    if (action === "review-poll") pollWritingDraftReview(runtime);
    if (action === "minimize-library") setLibraryMinimized(runtime, true);
    if (action === "resume-library") setLibraryMinimized(runtime, false);
    if (action === "close-library") send(runtime, "library-close");
    if (action === "library-shelf") send(runtime, "history-open", {kind: "library", beside: true});
    if (action === "library-full") send(runtime, "library-full", {route: libraryLocation(runtime)});
    if (action === "compact-axiom") {
      if (!resumeCompareAxiom(runtime)) send(runtime, "compact-axiom");
    }
    if (action === "place-writing") runtime.writeBesidePlacement?.toggle();
    if (action === "minimize-writing" && runtime.compact) setWriteBesideMinimized(runtime, true);
    if (action === "studio-axiom-return") send(runtime, "studio-axiom-return");
    if (action === "library-width") {
      setLibraryExpanded(runtime, !runtime.libraryExpanded);
    }
    if (action === "outline") togglePane(runtime, "outline");
    if (action === "close-panel" || action === "close-outline") {
      togglePane(runtime, runtime.activePane);
      (runtime.compact ? drawerToolsToggle : get('[data-action="peek-research"]'))?.focus();
    }
  });
  return runtime;
}

export default function(component) {
  const root = component.parentElement.querySelector("[data-writing-studio]");
  if (!root) return;
  // An asset update can load a new module against the same live manuscript.
  // Its original renderer owns the DOM, listeners and pending acknowledgements
  // until the host genuinely detaches that root.
  if (!root[writingEditorMount]) {
    const runtime = mountWritingEditor(root, component);
    const render = next => {
      updateWritingEditor(runtime, next);
      return () => queueMicrotask(() => {
        if (root.isConnected || root[writingEditorMount] !== render) return;
        delete root[writingEditorMount];
        unmountWritingEditor(runtime);
      });
    };
    render.rememberReaderPosition = draft => {
      const well = runtime.a4?.well;
      if (!well || runtime.compact || runtime.docId !== draft) return;
      runtime.measureWritingScroll?.();
      rememberWritingModePosition(well.ownerDocument.defaultView, "reader", draft, well, runtime.paper.children, "data-block-id", {
        top: well.getBoundingClientRect().top + writingViewportInset(well),
        zoom: runtime.documentZoom?.snapshot(),
        layout: {binderOpen: root.classList.contains("binder-open"), pageLayout: runtime.continuous ? "continuous" : "paper",
          footnotes: writingModeFootnotes(runtime)},
        documentOf: () => runtime.docId,
      });
    };
    root[writingEditorMount] = render;
  }
  return root[writingEditorMount](component);
}

function mountWritingEditor(root, {data, setTriggerValue}) {
  const runtime = setup(root, {setTriggerValue});
  runtime.compact = Boolean(data.compact);
  installWritingToolbarControls(runtime);
  installWritingResumeStack(runtime);
  installWritingCompanionVisibility(runtime);
  installWritingFormatBar(runtime);
  installWritingFind(runtime);
  installWritingScrollViewport(runtime);
  installWritingCollaboration(runtime);
  if (data.compact) {
    root.setAttribute("aria-label", "Write beside");
    onWriteBesideEscape(runtime);
    const back = root.querySelector('[data-action="close-library"]');
    back.title = "Back to draft";
    back.setAttribute("aria-label", "Back to draft");
    for (const action of ["library-shelf", "library-width", "minimize-library"]) {
      root.querySelector(`[data-action="${action}"]`).hidden = true;
    }
  } else {
    if (data.librarian_recents_available) {
      runtime.closeRecentChoices = installLibrarianRecents(root.querySelector('[data-action="history-library"]'),
        root.querySelector("[data-librarian-recents]"), window,
        (route, title) => send(runtime, "history-open", {kind:"book", route, reading_title:title, beside:true}),
        runtime.controller.signal);
    }
    installOutline(runtime);
    installWritingBinder(runtime);
    installWritingBookTabs(runtime);
    installWritingZoom(runtime);
    installWritingPeerReview(runtime);
    selectTab(runtime, "suggestions");
    observeLibraryShell(runtime);
    try {
      runtime.continuous = localStorage.getItem("care-writing-layout") === "continuous";
    } catch {
      // Fall back to paper view.
    }
  }
  return runtime;
}

function updateWritingEditor(runtime, component) {
  const {root} = runtime;
  const {data, setTriggerValue, setStateValue} = component;
  runtime.api = {setTriggerValue};
  runtime.binderSearch = data.binder_search;
  runtime.searchBinderDrafts = data.binder_search && setStateValue ? query => setStateValue("binder_query", query) : null;
  runtime.libraryEntryPath = data.library_entry_path || "";
  runtime.writeBesideHost = component.writeBesideHost || null;
  runtime.privateSaveRedelivery = Boolean(data.private_save_redelivery);
  runtime.recoveryHistoryAvailable = Boolean(data.recovery_history_available);
  runtime.recoveryChapters = data.recovery_chapters || {};
  updateWritingSearchBooks(runtime, data.search_books);
  updateWritingSearchWork(runtime, data.search_work_id || data.context?.work_id || "");
  runtime.writingClipboardRequest = data.compact ? data.writing_clipboard_request || "" : "";
  const incoming = data.document || null;
  const incomingId = String(incoming?.id || "");
  const trash = data.trash || [];
  const trashPosition = captureWritingBinderTrashPosition(runtime, trash);
  // A selected shared row can stay in the Binder while its draft is unavailable.
  runtime.selectedDraftId = String(data.selected_id || incomingId);
  const changedDocument = runtime.docId !== incomingId;
  const incomingModeBook = !data.compact && data.initial_book;
  const incomingModeIdentity = incomingModeBook ? "book:" + incomingModeBook : incomingId;
  const incomingModePosition = !data.compact && !data.initial_block && !data.initial_reference && incomingModeIdentity &&
    takeWritingModePosition(window, "studio", incomingModeIdentity);
  if (runtime.bookModePosition && runtime.bookModePosition.bookId !== incomingModeBook) runtime.bookModePosition = null;
  if (runtime.draftModePosition && runtime.draftModePosition.identity !== incomingModeIdentity) runtime.draftModePosition = null;
  if (incomingModePosition) {
    const pending = {identity: incomingModeIdentity, bookId: incomingModeBook || "", position: incomingModePosition};
    if (incomingModeBook) runtime.bookModePosition = pending;
    else runtime.draftModePosition = pending;
    const pageLayout = incomingModePosition.layout?.pageLayout;
    if (["paper", "continuous"].includes(pageLayout)) runtime.continuous = pageLayout === "continuous";
    restoreWritingModeFootnotes(runtime, incomingModePosition.layout?.footnotes);
  }
  runtime.initialBookManuscript = data.initial_book_manuscript || null;
  if (changedDocument) {
    cancelWritingFormatDismissal(runtime);
    if (runtime.binder) cancelWritingBinderDismissal(runtime);
    runtime.formattingOpen = false;
    tuckWritingFormatBar(runtime, false);
  }
  const shared = writingSharedDocument(incomingId);
  root.toggleAttribute("data-shared-draft", shared);
  if (changedDocument || !data.collaboration) stopWritingCollaboration(runtime);
  runtime.asyncSearch = Boolean(data.async_search);
  const acknowledgement = data.acknowledgement;
  const focusNewDraft = runtime.focusNewDraft && incomingId && changedDocument;
  if (focusNewDraft || acknowledgement?.error) runtime.focusNewDraft = false;
  const reloaded = onAck(runtime, acknowledgement, incoming);
  const staleSavedVersion = !reloaded && !shared && !changedDocument && incoming && incoming.revision < runtime.revision;
  const newerSavedVersion = !shared && incoming && incoming.revision > runtime.revision &&
    !runtime.pending && !runtime.error && same(capture(runtime), runtime.base);
  runtime.suggestionKind = data.search_kind === "passage" ? "passage" : "axiom";
  const contextSearchTarget = data.context?.target_key || "";
  const changedContext = contextSearchTarget !== (runtime.contextSearchTarget || "");
  if (changedDocument || reloaded || changedContext) runtime.searchKind = runtime.suggestionKind;
  if (changedContext && !changedDocument && !reloaded) {
    runtime.query.value = data.initial_query || "";
    runtime.hasSearched = Boolean(data.initial_query);
    runtime.lastScan = "";
    runtime.lastSearchScope = data.initial_query ? "query" : "";
  }
  runtime.contextSearchTarget = contextSearchTarget;
  if (changedDocument || reloaded || newerSavedVersion) {
    const options = {keepBinderPosition: Boolean(trashPosition)};
    loadDocument(runtime, incoming, data.initial_block, data.initial_query, acknowledgement, data.references, options);
    // A remount may recover a save or reload that was already acknowledged.
    if (onAck(runtime, acknowledgement, incoming)) {
      loadDocument(runtime, incoming, data.initial_block, data.initial_query, acknowledgement, data.references, options);
    }
  }
  if (typeof configureWritingRecoveryTransport === "function") configureWritingRecoveryTransport(runtime, data.recovery_connection);
  if (runtime.externalNavigation) {
    finishNavigation(runtime);
  } else if (runtime.queued && !runtime.pending) {
    const {type, extra} = runtime.queued;
    runtime.queued = null;
    send(runtime, type, extra);
  } else if (!runtime.binder?.bookOverviewId && runtime.docId && !runtime.error && !same(capture(runtime), runtime.base) && !runtime.saveTimer) {
    scheduleSave(runtime);
  }
  const current = Boolean(incoming && incomingId);
  const manuscriptOpen = !data.compact && Boolean(data.initial_book || runtime.binder?.bookOverviewId);
  const editableSurface = current || manuscriptOpen;
  if (!editableSurface) setWritingFullscreen(runtime, false);
  runtime.writingFullscreenButton.hidden = !editableSurface || runtime.compact;
  root.classList.toggle("no-document", !current);
  runtime.workspace.hidden = !current && runtime.compact;
  runtime.empty.hidden = current || !runtime.compact;
  if (!current) runtime.paper.contentEditable = "false";
  root.classList.toggle("compact", Boolean(data.compact));
  root.querySelector('[data-action="studio-axiom-return"]').hidden = !current || runtime.compact || !data.axiom_return_available;
  root.querySelector('[data-action="close"]').hidden = !data.compact;
  root.querySelector('[data-action="minimize-writing"]').hidden = !data.compact;
  root.querySelector('[data-action="studio"]').hidden = !data.compact || !current;
  const drawerTools = root.querySelector('[data-action="drawer-tools"]');
  drawerTools.hidden = !data.compact;
  const layout = root.querySelector('[data-action="layout"]');
  if (layout) layout.hidden = Boolean(data.compact) || !editableSurface;
  const drawerReading = runtime.compact && Boolean(data.library_dock?.route && data.library_dock.request);
  drawerTools.disabled = (!current && !runtime.recoveryHistoryAvailable) || drawerReading;
  if (drawerTools.disabled) drawerTools.setAttribute("aria-expanded", "false");
  const recoveryHistory = root.querySelector('[data-action="recovery-history"]');
  if (recoveryHistory) recoveryHistory.hidden = !runtime.recoveryHistoryAvailable || drawerReading;
  for (const action of ["focus", "panel", "outline", "formatting", "copy", "paste", "save"]) {
    const button = root.querySelector(`[data-action="${action}"]`);
    if (button) button.hidden = !editableSurface || drawerReading || (!runtime.compact && ["focus", "panel", "outline"].includes(action));
  }
  runtime.title.hidden = !current;
  const files = root.querySelector('[data-action="files"]');
  if (files) files.hidden = Boolean(data.compact);
  root.querySelector('[data-action="compact-axiom"]').hidden = !runtime.compact || !data.context?.target_key;
  if (!staleSavedVersion && (!shared || !runtime.collaboration)) {
    runtime.references = (data.references || []).filter(reference => !runtime.removingFootnotes?.has(reference.id));
    if (!shared) reconcileFootnoteNotes(runtime, data.references || []);
  }
  runtime.history = data.history || {};
  paintDocuments(runtime, data.documents || []);
  if (!runtime.compact) {
    runtime.showUnavailableArchive = data.show_unavailable_archive === true;
    paintWritingBinder(runtime, data.documents || [], data.folders || [], trash, acknowledgement,
      data.archived || [], data.books || [], data.initial_book || "", data.editing_book || null, trashPosition);
    updateWritingBookTabs(runtime, data);
    paintWritingShareButton(runtime);
    setNavigationLock(runtime, Boolean(runtime.navigationLocked));
  }
  if (typeof updateWritingBrowserRecoveryButton === "function") updateWritingBrowserRecoveryButton(runtime);
  if (typeof updateWritingRecoveryWarning === "function") updateWritingRecoveryWarning(runtime);
  const matchingSearch = matchingWritingSearchSettings(runtime, data.search_progress);
  runtime.suggestions = matchingSearch ? data.suggestions || [] : [];
  runtime.savedAxiomIds = new Set(data.saved_axiom_ids || []);
  runtime.searchProgress = matchingSearch ? data.search_progress : null;
  if (matchingSearch && data.search_progress) runtime.searchSettingsChanged = false;
  paintResults(runtime);
  paintDraftReviewModels(runtime, data.review_models);
  paintDraftReview(runtime, data.draft_review || null);
  paintReferences(runtime);
  paintReading(runtime, data.reading);
  if (data.reading?.focus && ["read", "history-read"].includes(runtime.acknowledgedType) && !acknowledgement?.error) {
    rememberReading(data.reading.focus);
  }
  const pastedFootnote = runtime.acknowledgedType === "paste-cited";
  runtime.acknowledgedType = null;
  const initialReference = runtime.references.find(reference => reference.id === data.initial_reference);
  const initialBlock = initialReference?.block_id || data.initial_block;
  const jumpKey = [incomingId, initialBlock || "", data.initial_reference || "", data.context?.jump || ""].join(":");
  const jumpToReference = current && initialBlock && runtime.lastJump !== jumpKey;
  if (jumpToReference && !data.compact) {
    runtime.activePane = "research";
    selectTab(runtime, "references");
  } else if (changedDocument && !data.compact && data.reading?.focus) {
    runtime.activePane = "research";
    selectTab(runtime, "reading");
  }
  if (focusNewDraft && !data.compact) runtime.activePane = "";
  const paneEpoch = data.library_history_epoch || "";
  if (runtime.libraryHistoryEpoch !== undefined && runtime.libraryHistoryEpoch !== paneEpoch) {
    paintLibraryDock(runtime, null);
  }
  runtime.libraryHistoryEpoch = paneEpoch;
  paintLibraryDock(runtime, data.library_dock);
  renderPanel(runtime);
  renderLayout(runtime);
  runtime.measureWritingScroll?.();
  const modeBookId = runtime.binder?.bookOverviewId;
  const modePosition = !jumpToReference && !focusNewDraft && incomingModePosition;
  if (modePosition) {
    // Restore the shared document layout before measuring zoom and the page.
    if (modePosition.layout?.binderOpen === true) openWritingBinder(runtime, false);
    else if (modePosition.layout?.binderOpen === false) closeWritingBinder(runtime, false);
    runtime.documentZoom?.restore(modePosition.zoom);
    if (modeBookId && !runtime.bookModePosition) runtime.bookModePosition = {identity: "book:" + modeBookId, bookId: modeBookId, position: modePosition};
  }
  if (current) updatePaper(runtime);
  if (runtime.bookModePosition) restoreWritingBookModePosition(runtime);
  if (runtime.draftModePosition) restoreWritingDraftModePosition(runtime);
  if (current && shared) startWritingCollaboration(runtime, data.collaboration, incoming);
  runtime.peerReview?.render(data.peer_reviews);
  if (data.peer_review_request?.document_id === incomingId) {
    const request = JSON.stringify(data.peer_review_request);
    if (runtime.lastPeerReviewRequest !== request) {
      runtime.lastPeerReviewRequest = request;
      runtime.peerReview?.open(data.peer_review_request.review_id);
    }
  }
  if (pastedFootnote) restorePastedFootnoteCaret(runtime, acknowledgement);
  if (runtime.manualFootnoteFocus) {
    const claim = runtime.manualFootnoteFocus;
    runtime.manualFootnoteFocus = null;
    requestAnimationFrame(() => {
      if (runtime.docId === claim.documentId && runtime.root.isConnected && !runtime.pending) {
        focusManualFootnote(runtime, claim.identity);
      }
    });
  }
  if (jumpToReference) requestAnimationFrame(() => jump(runtime, initialBlock, initialReference));
  else if (!modePosition && !runtime.draftModePosition && !runtime.binder?.bookOverviewId && (focusNewDraft || (changedDocument && current && !runtime.compact))) {
    requestAnimationFrame(() => {
      if (focusNewDraft || !runtime.a4?.active) restoreSelection(runtime);
    });
  }
  if (runtime.compact && !revealWriteBeside(runtime, data.write_beside_nonce)) {
    requestAnimationFrame(() => revealWriteBeside(runtime, data.write_beside_nonce));
  }
  runtime.lastJump = jumpKey;
  component.setSnapshotReader?.(() => ({
    ...capture(runtime), footnote_positions: footnotePositions(runtime),
  }));
}

function unmountWritingEditor(runtime) {
  runtime.bookModePosition?.cancelSettle?.();
  runtime.draftModePosition?.cancelSettle?.();
  runtime.bookModePosition = null;
  runtime.draftModePosition = null;
  setWritingFullscreen(runtime, false);
  storeRecovery(runtime);
  if (typeof flushWritingRecoveryTargets === "function") flushWritingRecoveryTargets(runtime, true, true);
  clearTimeout(runtime.scanTimer);
  clearTimeout(runtime.searchPollTimer);
  clearTimeout(runtime.saveTimer);
  clearTimeout(runtime.navigationSaveRetryTimer);
  clearTimeout(runtime.highlightTimer);
  clearTimeout(runtime.typingTimer);
  cancelWritingFormatDismissal(runtime);
  if (runtime.binder) cancelWritingBinderDismissal(runtime);
  clearTimeout(runtime.paperSummaryTimer);
  finishLibraryFrame(runtime, runtime.libraryPending);
  runtime.libraryPaneHistory?.clear();
  runtime.shellObserver?.disconnect();
  runtime.controller.abort();
}

export function rememberStudioModePosition(parentElement, draft) {
  const root = parentElement.querySelector("[data-writing-studio]");
  root?.[writingEditorMount]?.rememberReaderPosition?.(draft);
}
