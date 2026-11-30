
const OWNERS = new WeakMap(), OWNER = Symbol.for('care.run.terminal.owner');
const REVEALED = Symbol.for('care.run.terminal.revealed');
const OPEN_HISTORY = Symbol.for('care.run.terminal.open-history');
function node(doc, tag, cls, text) {
  const element = doc.createElement(tag);
  if (cls) element.className = cls;
  if (text !== undefined) element.textContent = text;
  return element;
}
function errorLine(text) {
  return /(?:^|\s)(?:ERROR|FATAL)(?::|\s)/.test(text) || /^\s*Traceback\b|\b[A-Za-z]*Error:\s|^\s*(?:Pipeline|Run|Build) (?:error|failed)\b/i.test(text);
}
const SEGMENTS = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, {granularity: 'grapheme'}) : null;
function graphemes(text) {return SEGMENTS ? [...SEGMENTS.segment(text)].map(part => part.segment) : Array.from(text);}
function now(runtime) {return runtime.root.ownerDocument.defaultView.performance?.now?.() ?? Date.now();}
function reducedMotion(runtime) {return Boolean(runtime.root.ownerDocument.defaultView.matchMedia?.('(prefers-reduced-motion: reduce)').matches);}
function alreadyShown(runtime) {return Boolean(runtime.root.ownerDocument.defaultView[REVEALED]?.has(runtime.processId));}
function peekCount(runtime) {return runtime.variant === 'mini' ? 1 : runtime.variant === 'quiet' ? 4 : runtime.variant === 'room' || runtime.variant === 'utility' ? 3 : 5;}
function scrollPeek(runtime) {
  runtime.peek.scrollTop = runtime.peek.scrollHeight;
  runtime.peek.scrollLeft = runtime.variant === 'mini' ? runtime.peek.scrollWidth : 0;
  if (runtime.variant === 'room' || runtime.variant === 'quiet' || runtime.variant === 'utility') {
    for (const line of runtime.tape.children) line.scrollLeft = 0;
  }
}
function cancelReveal(runtime) {runtime.revealAnimation?.cancel(); runtime.revealAnimation = null;}
function revealDrawer(runtime, requested, lines) {
  if (runtime.variant === 'mini' || runtime.variant === 'utility' || runtime.preview) {cancelReveal(runtime); return;}
  if (reducedMotion(runtime) || lines.some(errorLine)) cancelReveal(runtime);
  if (!requested || runtime.root.hidden || !lines.length || !runtime.processId) return;
  const view = runtime.root.ownerDocument.defaultView;
  const seen = view[REVEALED] || (view[REVEALED] = new Set());
  if (seen.has(runtime.processId)) return;
  // Consume the explicit Run's first visible sheet, even when its appearance
  // must be immediate. A later heartbeat or inspection cannot replay it.
  seen.add(runtime.processId);
  if (reducedMotion(runtime) || lines.some(errorLine) || typeof runtime.root.animate !== 'function') return;
  cancelReveal(runtime);
  runtime.revealAnimation = runtime.root.animate([
    {transform: 'translateY(calc(-100% + 22px))', opacity: .96},
    {transform: 'translateY(0)', opacity: 1}
  ], {duration: 240, easing: 'cubic-bezier(.2,.7,.3,1)'});
}
function stopTyping(runtime) {
  runtime.typeEpoch++;
  if (runtime.typeFrame !== null) runtime.root.ownerDocument.defaultView.cancelAnimationFrame?.(runtime.typeFrame);
  runtime.typeFrame = null;
}
function placeCursor(runtime) {
  if (runtime.interrupted || runtime.variant === 'utility') {runtime.cursor.remove(); return;}
  const rows = runtime.expanded ? runtime.output.children : runtime.tape.children;
  const last = rows[rows.length - 1];
  if (last) last.append(runtime.cursor);
  else runtime.cursor.remove();
}
function paintPeek(runtime) {
  const tail = runtime.typedText ? runtime.typedText.split('\n').slice(-peekCount(runtime)) : runtime.keepGlass && runtime.variant !== 'mini' && !runtime.preview ? [''] : [];
  runtime.tape.replaceChildren(...tail.map((text, index) => node(runtime.root.ownerDocument, 'span',
    `terminal-line${errorLine(text) ? ' is-error' : ''}${runtime.interrupted && text === runtime.statusLine ? ' is-interrupted' : ''}${index === tail.length - 1 ? ' is-current' : ''}`, text)));
  placeCursor(runtime); scrollPeek(runtime);
}
function finishTyping(runtime) {
  stopTyping(runtime); runtime.pending = []; runtime.typeDeadline = 0;
  runtime.typedText = runtime.targetText || ''; runtime.root.dataset.typing = 'false';
  paintPeek(runtime);
}
function continueTyping(runtime) {
  if (runtime.disposed || runtime.typeFrame !== null || !runtime.pending.length) return;
  const view = runtime.root.ownerDocument.defaultView;
  if (runtime.variant === 'utility' || runtime.expanded || !runtime.follow || reducedMotion(runtime) ||
      typeof view.requestAnimationFrame !== 'function' || now(runtime) >= runtime.typeDeadline) {
    finishTyping(runtime); return;
  }
  const epoch = runtime.typeEpoch;
  const tick = () => {
    if (runtime.disposed || runtime.typeEpoch !== epoch) return;
    runtime.typeFrame = null;
    if (reducedMotion(runtime)) {finishTyping(runtime); return;}
    const time = now(runtime), remaining = runtime.typeDeadline - time;
    const elapsed = Math.max(1, time - runtime.typeLast); runtime.typeLast = time;
    const count = remaining <= 0 ? runtime.pending.length : Math.max(1, Math.ceil(runtime.pending.length * elapsed / remaining));
    runtime.typedText += runtime.pending.splice(0, count).join(''); paintPeek(runtime);
    if (runtime.pending.length) runtime.typeFrame = view.requestAnimationFrame(tick);
    else {runtime.typeDeadline = 0; runtime.root.dataset.typing = 'false';}
  };
  runtime.typeLast = now(runtime);
  runtime.typeFrame = view.requestAnimationFrame(tick);
}
function continuation(previous, next) {
  if (next.startsWith(previous)) return {drop: 0};
  // A capped real tail may have lost complete old lines while a new line is
  // still being written. Only a known exact suffix can continue typing.
  for (let offset = previous.indexOf('\n') + 1; offset > 0 && offset < previous.length;) {
    if (next.startsWith(previous.slice(offset))) return {drop: offset};
    const following = previous.indexOf('\n', offset); offset = following < 0 ? 0 : following + 1;
  }
  return null;
}
function receive(runtime, previousLines, lines, displayLines) {
  const previous = runtime.targetText, target = displayLines.join('\n');
  const change = previous === null ? null : continuation(previous, target);
  const firstLaunchText = previous === null && runtime.freshLaunch && lines.length > 0;
  const candidate = firstLaunchText ? '' : change && change.drop <= runtime.typedText.length ? runtime.typedText.slice(change.drop) : null;
  const newError = lines.some(line => errorLine(line) && !previousLines.includes(line));
  stopTyping(runtime); runtime.targetText = target;
  if (runtime.preview || runtime.variant === 'utility' || (previous === null && !firstLaunchText) || candidate === null || !target.startsWith(candidate) || newError ||
      runtime.expanded || !runtime.follow || reducedMotion(runtime)) {
    finishTyping(runtime); return;
  }
  // Do not expose half a combined glyph if a partial provider write extended
  // the last grapheme that was previously received.
  let prefix = '';
  for (const part of graphemes(target)) {if (prefix.length + part.length > candidate.length) break; prefix += part;}
  runtime.typedText = prefix; runtime.pending = graphemes(target.slice(prefix.length));
  if (!runtime.pending.length) {finishTyping(runtime); return;}
  const time = now(runtime);
  if (!runtime.typeDeadline) runtime.typeDeadline = time + Math.min(1500, Math.max(180, runtime.pending.length * 14));
  runtime.root.dataset.typing = 'true'; paintPeek(runtime); continueTyping(runtime);
}
function paintState(runtime) {
  runtime.root.dataset.expanded = String(runtime.expanded);
  if (runtime.variant === 'utility') {
    const host = runtime.root.getRootNode?.()?.host;
    const slot = host?.closest('.st-key-room_utility_detail_log');
    if (slot && slot.dataset.logExpanded !== String(runtime.expanded)) slot.dataset.logExpanded = String(runtime.expanded);
  }
  runtime.inspect.hidden = runtime.variant === 'mini';
  if (!runtime.inspect.hidden) {
    const label = runtime.variant === 'utility' ? (runtime.expanded ? 'Show less' : 'Show run log') : '';
    if (runtime.inspect.textContent !== label) runtime.inspect.textContent = label;
    runtime.inspect.setAttribute('aria-expanded', String(runtime.expanded));
    runtime.inspect.title = label || (runtime.expanded ? 'Close inspection' : 'Inspect');
    runtime.inspect.setAttribute('aria-label', label || (runtime.expanded ? 'Close inspection' : runtime.preview ? 'Inspect run preview' : 'Inspect run output'));
  }
  runtime.output.hidden = !runtime.expanded;
  runtime.peek.hidden = runtime.expanded;
  placeCursor(runtime);
}
function makeHandle(doc, variant) {
  const handle = node(doc, 'div', 'terminal-handle');
  handle.setAttribute('aria-describedby', 'run-terminal-accessible');
  if (variant === 'mini' || variant === 'utility') {
    handle.setAttribute('role', 'log'); handle.setAttribute('aria-live', 'off');
    handle.setAttribute('aria-label', 'Current terminal output');
  }
  return handle;
}
function setVariant(runtime, variant) {
  if (runtime.variant === variant) return;
  // A variant may change in an existing inspector without mounting a new
  // process. Rebind its presentation listeners once, preserving the real tape.
  runtime.cleanup();
  runtime.clearHistory();
  const hadLogRole = runtime.variant === 'mini' || runtime.variant === 'utility'; runtime.variant = variant;
  const hasLogRole = variant === 'mini' || variant === 'utility';
  if (hadLogRole !== hasLogRole) {
    const previous = runtime.handle;
    runtime.handle = makeHandle(runtime.root.ownerDocument, variant); runtime.handle.append(runtime.peek);
    previous.replaceWith(runtime.handle);
  }
  if (hasLogRole) {runtime.expanded = false; runtime.follow = true; cancelReveal(runtime);}
  paintPeek(runtime);
}
function captureAnchor(runtime) {
  if (!runtime.expanded || runtime.history?.text) return null;
  const bounds = runtime.output.getBoundingClientRect();
  for (const [index, line] of [...runtime.output.children].entries()) {
    const box = line.getBoundingClientRect();
    if (box.bottom > bounds.top + 4) return {
      text: line.textContent, index, previous: runtime.output.children[index - 1]?.textContent || '',
      next: runtime.output.children[index + 1]?.textContent || '',
      offset: box.top - bounds.top
    };
  }
  return null;
}
function restoreAnchor(runtime, anchor, previousTop) {
  if (!anchor) {runtime.output.scrollTop = previousTop; return;}
  const rows = [...runtime.output.children];
  const candidates = rows.map((line, index) => ({line, index})).filter(({line, index}) =>
    line.textContent === anchor.text && (!anchor.next || rows[index + 1]?.textContent === anchor.next));
  const score = candidate => (anchor.previous && rows[candidate.index - 1]?.textContent !== anchor.previous ? 1000 : 0) +
    Math.abs(candidate.index - anchor.index);
  const match = candidates.sort((a, b) => score(a) - score(b))[0]?.line;
  if (match) {
    const offset = match.getBoundingClientRect().top - runtime.output.getBoundingClientRect().top;
    runtime.output.scrollTop += offset - anchor.offset;
  } else runtime.output.scrollTop = previousTop;
}
function receiveHistory(runtime, packet) {
  const history = runtime.history;
  if (!runtime.expanded || !history || packet?.nonce !== history.nonce) return;
  if (packet.reset && history.acknowledged && packet.end === history.end) return;
  if (!packet.reset && packet.start !== history.end) {
    if (packet.end > history.end) runtime.requestHistory();
    return;
  }
  const output = runtime.output;
  if (packet.reset) {
    const previousHeight = output.clientHeight;
    const distanceFromEnd = output.scrollHeight - output.clientHeight - output.scrollTop;
    history.text = output.ownerDocument.createTextNode(packet.text);
    output.replaceChildren(history.text);
    if (!runtime.follow) output.scrollTop = output.scrollHeight - output.clientHeight - distanceFromEnd;
    else if (output.clientHeight > previousHeight) runtime.revealLog();
  } else history.text?.appendData(packet.text);
  history.end = packet.end;
  if (runtime.follow) output.scrollTop = output.scrollHeight;
  if (!history.acknowledged && packet.reset) {
    history.acknowledged = true;
    runtime.api.setStateValue('log_open', {process_id: history.processId, nonce: history.nonce, acknowledged: true});
  }
}
function bind(runtime) {
  if (!runtime.disposed) return;
  runtime.disposed = false;
  if (runtime.variant !== 'mini') runtime.inspect.addEventListener('click', runtime.toggle);
  runtime.output.addEventListener('scroll', runtime.scroll, {passive: true});
  if (runtime.variant === 'utility') {
    runtime.root.addEventListener('wheel', runtime.keepWheelInLog, {passive: false});
    runtime.output.addEventListener('keydown', runtime.scrollKeys);
  }
  runtime.motionQuery = runtime.root.ownerDocument.defaultView.matchMedia?.('(prefers-reduced-motion: reduce)');
  runtime.motionQuery?.addEventListener?.('change', runtime.motionChange);
  const Resize = runtime.root.ownerDocument.defaultView.ResizeObserver;
  if (Resize && runtime.variant !== 'utility') {
    runtime.observer = new Resize(() => {
      if (runtime.disposed) return;
      scrollPeek(runtime);
      if (!runtime.expanded) return;
      if (runtime.follow) runtime.output.scrollTop = runtime.output.scrollHeight;
      else restoreAnchor(runtime, runtime.anchor, runtime.output.scrollTop);
      runtime.anchor = captureAnchor(runtime);
    });
    runtime.observer.observe(runtime.output);
    runtime.observer.observe(runtime.peek);
  }
}
function setup(root, variant) {
  const doc = root.ownerDocument;
  const runtime = {root, processId: null, expanded: false, follow: true,
    signature: '', generation: 0, anchor: null, observer: null, disposed: true, lines: [],
    targetText: null, typedText: '', pending: [], typeDeadline: 0, typeLast: 0, typeEpoch: 0, typeFrame: null,
    revealAnimation: null, motionQuery: null, variant, preview: false, keepGlass: false, freshLaunch: false,
    statusLine: '', interrupted: false, historyEnabled: false, history: null};
  runtime.handle = makeHandle(doc, variant);
  runtime.peek = node(doc, 'span', 'terminal-peek');
  runtime.peek.id = 'run-terminal-peek';
  runtime.peek.setAttribute('aria-hidden', 'true');
  runtime.tape = node(doc, 'span', 'terminal-tape');
  runtime.peek.append(runtime.tape);
  runtime.handle.append(runtime.peek);
  runtime.output = node(doc, 'div', 'terminal-output');
  runtime.output.id = 'run-terminal-output'; runtime.output.tabIndex = 0;
  runtime.output.setAttribute('role', 'log');
  runtime.output.setAttribute('aria-label', 'Saved terminal output');
  runtime.output.setAttribute('aria-live', 'off');
  const frost = node(doc, 'span', 'terminal-frost'); frost.setAttribute('aria-hidden', 'true');
  runtime.cursor = node(doc, 'span', 'terminal-cursor'); runtime.cursor.setAttribute('aria-hidden', 'true');
  runtime.accessible = node(doc, 'span', 'terminal-accessible'); runtime.accessible.id = 'run-terminal-accessible';
  runtime.inspect = node(doc, 'button', 'terminal-pull'); runtime.inspect.type = 'button';
  runtime.inspect.setAttribute('aria-controls', 'run-terminal-output');
  runtime.inspect.setAttribute('aria-describedby', 'run-terminal-accessible');
  root.append(runtime.handle, runtime.output, frost, runtime.accessible, runtime.inspect);
  runtime.clearHistory = () => {
    runtime.history = null;
    runtime.signature = '';
  };
  runtime.requestHistory = () => {
    const history = runtime.history ?? {processId: runtime.processId, text: null, end: 0, top: 0, follow: runtime.follow};
    history.nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    history.acknowledged = false;
    runtime.history = doc.defaultView[OPEN_HISTORY] = history;
    runtime.api.setStateValue('log_open', {process_id: history.processId, nonce: history.nonce});
  };
  runtime.revealLog = () => {
    root.scrollIntoView?.({block: 'nearest', inline: 'nearest', behavior: 'instant'});
  };
  runtime.toggle = () => {
    if (runtime.variant === 'mini' || runtime.inspect.disabled) return;
    runtime.expanded = !runtime.expanded;
    if (runtime.expanded) finishTyping(runtime);
    paintState(runtime);
    if (runtime.expanded && runtime.follow) runtime.output.scrollTop = runtime.output.scrollHeight;
    if (runtime.variant === 'utility' && runtime.expanded) {
      runtime.revealLog();
      runtime.output.focus?.({preventScroll: true});
    }
    runtime.anchor = captureAnchor(runtime);
    if (runtime.historyEnabled) {
      if (runtime.expanded) runtime.requestHistory();
      else {
        if (doc.defaultView[OPEN_HISTORY] === runtime.history) delete doc.defaultView[OPEN_HISTORY];
        runtime.clearHistory();
        runtime.api.setStateValue('log_open', null);
      }
    }
  };
  runtime.scroll = () => {
    if (!runtime.expanded) return;
    runtime.follow = runtime.output.scrollHeight - runtime.output.scrollTop - runtime.output.clientHeight <= 24;
    if (runtime.history) {
      runtime.history.top = runtime.output.scrollTop;
      runtime.history.follow = runtime.follow;
    }
    runtime.anchor = captureAnchor(runtime);
  };
  runtime.keepWheelInLog = event => {
    if (!runtime.expanded || event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const output = runtime.output;
    if (!output.contains(event.target)) {
      // Keep the trackpad on the log even when the pointer is still over its toggle.
      const scale = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? output.clientHeight : 1;
      output.scrollTop += event.deltaY * scale;
      event.preventDefault();
      return;
    }
    const atStart = event.deltaY < 0 && output.scrollTop <= 0;
    const atEnd = event.deltaY > 0 && output.scrollHeight - output.clientHeight - output.scrollTop <= 1;
    if (atStart || atEnd) event.preventDefault();
  };
  runtime.scrollKeys = event => {
    if (!runtime.expanded || event.altKey || event.shiftKey) return;
    const output = runtime.output;
    if (event.key === 'Home' || (event.metaKey && event.key === 'ArrowUp')) output.scrollTop = 0;
    else if (event.key === 'End' || (event.metaKey && event.key === 'ArrowDown')) output.scrollTop = output.scrollHeight;
    else if (event.key === 'PageUp') output.scrollTop -= output.clientHeight;
    else if (event.key === 'PageDown') output.scrollTop += output.clientHeight;
    else return;
    event.preventDefault();
    runtime.scroll();
  };
  runtime.motionChange = event => {if (event.matches) {finishTyping(runtime); cancelReveal(runtime);}};
  runtime.cleanup = () => {
    runtime.disposed = true; runtime.observer?.disconnect(); runtime.observer = null;
    stopTyping(runtime);
    cancelReveal(runtime); runtime.motionQuery?.removeEventListener?.('change', runtime.motionChange);
    runtime.inspect.removeEventListener('click', runtime.toggle);
    runtime.output.removeEventListener('scroll', runtime.scroll);
    runtime.root.removeEventListener('wheel', runtime.keepWheelInLog);
    runtime.output.removeEventListener('keydown', runtime.scrollKeys);
  };
  return runtime;
}
export default function(component) {
  const root = component.parentElement.querySelector('[data-run-terminal]');
  if (!root) return;
  const data = component.data || {}, variant = ['room', 'mini', 'quiet', 'utility'].includes(data.variant) ? data.variant : 'panel';
  let runtime = OWNERS.get(root);
  if (runtime && root[OWNER] !== runtime) return;
  if (!runtime) {
    root[OWNER]?.cleanup?.(); root.replaceChildren(); runtime = setup(root, variant);
    OWNERS.set(root, runtime); root[OWNER] = runtime;
  }
  setVariant(runtime, variant);
  bind(runtime);
  runtime.api = component;
  runtime.historyEnabled = variant === 'utility' && data.history_enabled === true;
  const generation = ++runtime.generation;
  const identity = String(data.process_id || '');
  let restoreHistory = false;
  if (identity !== runtime.processId) {
    stopTyping(runtime);
    cancelReveal(runtime);
    runtime.processId = identity; runtime.expanded = variant !== 'mini' && variant !== 'utility' && Boolean(data.expanded);
    runtime.follow = true; runtime.signature = ''; runtime.anchor = null; runtime.lines = [];
    runtime.targetText = null; runtime.typedText = ''; runtime.pending = []; runtime.typeDeadline = 0;
    runtime.keepGlass = false;
    runtime.clearHistory();
    runtime.output.scrollTop = 0;
    if (runtime.historyEnabled) {
      // Streamlit can recreate the inspector during a fragment refresh.
      const view = root.ownerDocument.defaultView;
      const history = view[OPEN_HISTORY];
      if (history?.processId === identity) {
        runtime.history = history; runtime.expanded = true; runtime.follow = history.follow;
        if (history.text) runtime.output.replaceChildren(history.text);
        restoreHistory = true;
      } else delete view[OPEN_HISTORY];
    }
  }
  root.dataset.status = String(data.status || 'unknown');
  root.dataset.variant = variant;
  const wasPreview = runtime.preview;
  runtime.preview = Boolean(data.preview); root.dataset.preview = String(runtime.preview);
  if (wasPreview && !runtime.preview) {
    stopTyping(runtime); runtime.targetText = null; runtime.typedText = ''; runtime.pending = [];
    runtime.typeDeadline = 0; runtime.signature = ''; runtime.lines = [];
  }
  runtime.freshLaunch = Boolean(runtime.processId) && Boolean(data.reveal) && !runtime.preview && variant !== 'mini' && variant !== 'utility' && !alreadyShown(runtime);
  if (runtime.freshLaunch) runtime.keepGlass = true;
  root.setAttribute('aria-label', runtime.preview ? 'Run preview' : 'Run output');
  runtime.output.setAttribute('aria-label', runtime.preview ? 'Prepared run preview' : 'Saved terminal output');
  const lines = (Array.isArray(data.lines) ? data.lines : []).slice(-120).map(value => String(value));
  const projected = Array.isArray(data.display_lines) && data.display_lines.length === lines.length &&
    data.display_lines.every(line => typeof line === 'string') ? data.display_lines : lines;
  runtime.statusLine = typeof data.status_line === 'string' ? data.status_line : '';
  if (data.interrupted === true && lines.some(errorLine)) runtime.statusLine = '';
  runtime.interrupted = data.interrupted === true && Boolean(runtime.statusLine) && !lines.some(errorLine);
  root.dataset.interrupted = String(runtime.interrupted);
  const displayLines = runtime.statusLine ? runtime.interrupted ? [...projected, runtime.statusLine] : [runtime.statusLine, ...projected] : projected;
  root.hidden = !lines.length && !runtime.statusLine && (!runtime.keepGlass || variant === 'mini' || runtime.preview);
  runtime.inspect.disabled = !lines.length;
  root.dataset.error = String(lines.slice(-peekCount(runtime)).some(errorLine));
  runtime.accessible.textContent = displayLines.slice(-peekCount(runtime)).join('\n');
  const summarized = new Set(Array.isArray(data.summarized_commands) ? data.summarized_commands : []);
  const signature = JSON.stringify([lines, displayLines, runtime.preview, [...summarized]]);
  receiveHistory(runtime, data.history_update);
  if (signature !== runtime.signature) {
    const follow = runtime.follow, anchor = follow ? null : captureAnchor(runtime);
    const previousTop = runtime.output.scrollTop; runtime.signature = signature;
    if (!runtime.history?.text) {
      runtime.output.replaceChildren(...lines.map((text, index) => {
        const summary = summarized.has(index) ? projected[index] : text;
        const line = node(root.ownerDocument, 'div',
          `terminal-line${errorLine(text) ? ' is-error' : ''}${index === lines.length - 1 ? ' is-current' : ''}`, summary);
        if (summary !== text) line.title = text;
        return line;
      }));
      if (follow) runtime.output.scrollTop = runtime.output.scrollHeight;
      else restoreAnchor(runtime, anchor, previousTop);
    }
    receive(runtime, runtime.lines, lines, displayLines); runtime.lines = lines;
  }
  paintState(runtime); scrollPeek(runtime);
  if (restoreHistory) runtime.output.scrollTop = runtime.follow ? runtime.output.scrollHeight : runtime.history.top;
  runtime.anchor = captureAnchor(runtime);
  continueTyping(runtime);
  revealDrawer(runtime, Boolean(data.reveal), lines);
  return () => {
    // Streamlit may dispose an old render after the next one has mounted.
    if (root[OWNER] === runtime && runtime.generation === generation) runtime.cleanup();
  };
}
