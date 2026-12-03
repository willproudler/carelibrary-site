// Project application copy into the active locale. Never use edited values or book prose as source copy.
const interfaceControls = [
  '[data-care-ui]', 'label', 'button', 'summary', '[role="menuitem"]', '[role="tooltip"]', '[data-baseweb="tooltip"]',
  '[data-testid="stTooltipContent"]', '[data-testid="stWidgetLabel"]', '.stTooltipContent',
  '.desk-menu-heading', '.desk-menu-empty', '.reader-display-choice', '.sheet-version-fields > small',
  '.sheet-version-heading strong', '.sheet-versions [role="status"]', '.library-toolbar', '.library-more-panel',
  '.library-summary', '.book-layers', '.source-open-label', '.source-add-card .book-copy', '.source-date',
  '.care-rooms-heading', '.care-rooms-tools', '.care-preview-menu-heading', '.room-unavailable', '.source-menu-label', '.source-draft-label', '.source-preparing-detail', '.source-run-stage', '.source-state',
  '.desk-empty', '.desk-kicker', '.source-format-label', '.source-layout-progress', '.source-ui-label',
  '.st-key-care_source_import_panel [data-testid="stCaptionContainer"]', '.library-empty', '.trace-empty', '.inspector-empty', '.sheet-reading-modes', '.window-titlebar > span',
  '.pane-bookmark-heading', '.desk-menu-panel', '.desk-menu-empty', '.slider-jump-search-row label',
  '[data-testid="stAlertContent"]', '.st-key-care_desktop_settings [data-testid="stMarkdownContainer"]',
  '[id="desk-selection-help"]', '.pane-type', '.care-section > summary', '.care-settings-heading', '.care-settings-sidebar-title',
  '.care-settings-nav-label', '.care-settings-row-name', '.care-settings-row-detail', '.care-settings-footnote',
  '.care-settings-label', '.workbench-menu a', '.room-card-label', '.nav-label', '.mobile-more-label',
  '.mobile-library-label', '.workspace-label', '.workspace-project-badge', '.workspace-menu', '[role="dialog"] h2', '.desk-selection-help', '.st-key-care_desktop_settings [data-testid="stCaptionContainer"]',
  '.slider-jump-option', '.unit-drawer-kicker', '[data-slider-title]', '[data-slider-preview-title]',
  '.care-heading h2', '.reader-full-title', 'select option', '[role="option"]', '[role="status"]'
].join(',');
const interfaceAttributes = ['title', 'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext',
  'placeholder', 'alt', 'data-tooltip', 'data-tip', 'data-hint', 'data-original-title', 'data-bs-title', 'data-care-title', 'data-placeholder', 'data-studio-use-label'];
const protectedInterfaceText = [
  'script', 'style', 'svg', 'code', 'pre', 'textarea', 'input', '[contenteditable]:not([contenteditable="false"])',
  '[translate="no"]', '.axiom-text', '.passage-text', '[data-select-axiom]', '[data-select-passage]',
  '[data-document-title]', '.workspace-title-text', '.unit-drawer-work', '.book-card:not(.source-add-card) .book-copy > strong', '.book-copy > span:not([class])',
  '[data-shelf-input="author"] option:not([value=""])', '.book-object', '.book-cover', 'kbd'
].join(',');
const interfaceSourceKey = Symbol.for('care.interface.source-copy');
const desktopInterfaceKey = Symbol.for('care.interface.desktop-locale');
// Streamlit portals render language choices outside the settings dialog.
const pickerLanguageNames = {"aa": "Afar", "ab": "Аҧсуа", "ae": "Avestan", "af": "Afrikaans", "ak": "Akan", "am": "አማርኛ", "an": "Aragonés", "ar": "العربية", "as": "অসমীয়া", "av": "Авар", "ay": "Aymara", "az": "Azərbaycanca", "ba": "Башҡортса", "be": "Беларуская", "bg": "Български", "bho": "भोजपुरी", "bi": "Bislama", "bm": "Bamanankan", "bn": "বাংলা", "bo": "བོད་ཡིག", "br": "Brezhoneg", "bs": "Bosanski", "ca": "Català", "ce": "Нохчийн", "ceb": "Cebuano", "ch": "Chamoru", "co": "Corsu", "cr": "Cree", "cs": "Čeština", "cu": "Church Slavonic", "cv": "Чӑвашла", "cy": "Cymraeg", "da": "Dansk", "de": "Deutsch", "dv": "ދިވެހި", "dz": "རྫོང་ཁ", "ee": "Eʋegbe", "el": "Ελληνικά", "en": "English", "eo": "Esperanto", "es": "Español", "et": "Eesti", "eu": "Euskara", "fa": "فارسی", "ff": "Fulfulde", "fi": "Suomi", "fil": "Filipino", "fj": "Vosa Vakaviti", "fo": "Føroyskt", "fr": "Français", "fy": "Frysk", "ga": "Gaeilge", "gd": "Gàidhlig", "gl": "Galego", "gn": "Avañe’ẽ", "grc": "Ἑλληνική", "gu": "ગુજરાતી", "gv": "Gaelg", "ha": "Hausa", "haw": "ʻŌlelo Hawaiʻi", "he": "עברית", "hi": "हिन्दी", "ho": "Hiri Motu", "hr": "Hrvatski", "ht": "Kreyòl ayisyen", "hu": "Magyar", "hy": "Հայերեն", "hz": "Otjiherero", "ia": "Interlingua", "id": "Bahasa Indonesia", "ie": "Interlingue", "ig": "Igbo", "ii": "ꆈꌠꉙ", "ik": "Iñupiaq", "io": "Ido", "is": "Íslenska", "it": "Italiano", "iu": "ᐃᓄᒃᑎᑐᑦ", "ja": "日本語", "jv": "Basa Jawa", "ka": "ქართული", "kg": "Kikongo", "ki": "Gĩkũyũ", "kj": "Oshikwanyama", "kk": "Қазақша", "kl": "Kalaallisut", "km": "ខ្មែរ", "kn": "ಕನ್ನಡ", "ko": "한국어", "kr": "Kanuri", "ks": "کٲشُر", "ku": "Kurdî", "kv": "Коми", "kw": "Kernewek", "ky": "Кыргызча", "la": "Latina", "lb": "Lëtzebuergesch", "lg": "Luganda", "li": "Limburgs", "ln": "Lingála", "lo": "ລາວ", "lt": "Lietuvių", "lu": "Luba-Katanga", "lv": "Latviešu", "mg": "Malagasy", "mh": "Kajin M̧ajeļ", "mi": "Te reo Māori", "mk": "Македонски", "ml": "മലയാളം", "mn": "Монгол", "mr": "मराठी", "ms": "Bahasa Melayu", "mt": "Malti", "my": "မြန်မာဘာသာ", "na": "Nauru", "nb": "Norsk bokmål", "nd": "IsiNdebele", "ne": "नेपाली", "ng": "Oshindonga", "nl": "Nederlands", "nn": "Norsk nynorsk", "no": "Norsk", "nr": "IsiNdebele", "nv": "Diné bizaad", "ny": "Chichewa", "oc": "Occitan", "oj": "Ojibwa", "om": "Afaan Oromoo", "or": "ଓଡ଼ିଆ", "os": "Ирон", "pa": "ਪੰਜਾਬੀ", "pi": "Pali", "pl": "Polski", "ps": "پښتو", "pt": "Português", "qu": "Runasimi", "rm": "Rumantsch", "rn": "Kirundi", "ro": "Română", "ru": "Русский", "rw": "Kinyarwanda", "sa": "संस्कृतम्", "sc": "Sardu", "sd": "سنڌي", "se": "Davvisámegiella", "sg": "Sängö", "si": "සිංහල", "sk": "Slovenčina", "sl": "Slovenščina", "sm": "Gagana Samoa", "sn": "ChiShona", "so": "Soomaali", "sq": "Shqip", "sr": "Српски", "ss": "SiSwati", "st": "Sesotho", "su": "Basa Sunda", "sv": "Svenska", "sw": "Kiswahili", "ta": "தமிழ்", "te": "తెలుగు", "tg": "Тоҷикӣ", "th": "ไทย", "ti": "ትግርኛ", "tk": "Türkmençe", "tl": "Tagalog", "tn": "Setswana", "to": "Lea faka-Tonga", "tr": "Türkçe", "ts": "XiTsonga", "tt": "Татарча", "tw": "Twi", "ty": "Reo Tahiti", "ug": "ئۇيغۇرچە", "uk": "Українська", "ur": "اردو", "uz": "Oʻzbekcha", "ve": "Tshivenḓa", "vi": "Tiếng Việt", "vo": "Volapük", "wa": "Walon", "wo": "Wolof", "xh": "IsiXhosa", "yi": "ייִדיש", "yo": "Yorùbá", "yue": "粵語", "za": "Vahcuengh", "zh": "简体中文", "zu": "IsiZulu"};
const pickerEndonyms = new Set(Object.values(pickerLanguageNames));
function interfaceLookup(code, labels) {
  const entries = new Map(Object.entries(labels).filter(([key]) => key !== 'name').map(([key,value]) => [key.toLowerCase(),value]));
  const aliases = {'language and versions':'Language & translation', 'language & versions':'Language & translation',
    'original texts':'Original text', 'saved machine translation':'Machine translation', 'original reading':'Original reading format'};
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  // Match only authored templates. Insert identifiers, passage references and user titles verbatim.
  const templatePatterns = [
    ['Controls for {pane}', /^Controls for (.+)$/i], ['Minimise {pane}', /^Minimise (.+)$/i],
    ['Restore {pane}', /^Restore (.+)$/i], ['Fold all sections in {pane}', /^Fold all sections in (.+)$/i],
    ['Expand all sections in {pane}', /^Expand all sections in (.+)$/i],
    ['Pin {pane} on the left', /^Pin (.+) on the left$/i], ['Pin {pane} on the right', /^Pin (.+) on the right$/i],
    ['Unpin {pane} on the left', /^Unpin (.+) on the left$/i], ['Unpin {pane} on the right', /^Unpin (.+) on the right$/i],
    ['Pin {pane}', /^Pin (.+)$/i], ['Unpin {pane}', /^Unpin (.+)$/i],
    ['Pane size: {size}. Change to {next}', /^Pane size: (.+)\. Change to (.+)$/i],
    ['Back to {place}', /^Back to (.+)$/i], ['Forward to {place}', /^Forward to (.+)$/i],
    ['Previous {item}', /^Previous (.+)$/i], ['Next {item}', /^Next (.+)$/i],
    ['Open chapter {number}', /^Open chapter (\d+)$/i], ['Open passage {number}', /^Open passage ([\d.]+)$/i],
    ['Open cluster {number}', /^Open cluster (\d+)$/i], ['Open metacluster {number}', /^Open metacluster (\d+)$/i],
    ['Passage {number}', /^Passage ([\d.]+)$/i], ['{layer} sheet', /^((?:CH|CL|MC|WB|XA)(?: L\d+)?) sheet$/i],
    ['Browse CARE Import, {place}', /^Browse CARE Import, (.+)$/i],
    ['Apply {language} to all panes and Routes', /^Apply (.+) to all panes and Routes$/i],
    ['Choose {item}', /^Choose (.+)$/i], ['Close {item}', /^Close (.+)$/i],
    ['Read {item}', /^Read (.+)$/i], ['Options for {item}', /^Options for (.+)$/i],
    ['Open Routes for {item}', /^Open Routes for (.+)$/i],
    ['Saved language for {pane}', /^Saved language for (.+)$/i],
    ['Translation language for {pane}', /^Translation language for (.+)$/i],
    ['{item} stops', /^(.+) stops$/i]
  ].filter(([key]) => Object.hasOwn(labels,key));
  function lookup(source, dynamic = true) {
    const word = source.trim(), lower = word.toLowerCase();
    const exact = (word !== 'name' && Object.hasOwn(labels,word) && labels[word]) || entries.get(lower) || entries.get(aliases[lower]?.toLowerCase());
    if (exact) return exact;
    if (!dynamic || !word) return null;
    if (word.startsWith('CARE ')) {
      const room = lookup(word.slice(5), false);
      if (room) return 'CARE ' + room;
    }
    if (word.endsWith('…') || word.endsWith('...')) {
      const label = lookup(word.replace(/(?:…|\.{3})$/, ''), false);
      if (label) return label + '…';
    }
    for (const [key,pattern] of templatePatterns) {
      const matched = word.match(pattern);
      if (!matched) continue;
      const fields = key.match(/\{\w+\}/g);
      return labels[key].replace(/\{\w+\}/g, field => {
        const part = matched[fields.indexOf(field)+1];
        if (key === '{layer} sheet') return part.toUpperCase();
        if (field === '{language}' && pickerEndonyms.has(part)) return part;
        return lookup(part) || part;
      });
    }
    if (word.includes(' / ')) {
      const parts = word.split(' / '), values = parts.map(part => lookup(part) || part);
      if (parts.some((part,index) => part !== values[index])) return values.join(' / ');
    }
    if (word.includes(' · ')) {
      const parts = word.split(' · '), values = parts.map(part => lookup(part) || part);
      if (parts.some((part,index) => part !== values[index])) return values.join(' · ');
    }
    if (code !== 'ja') {
      const chapters = word.match(/^chapters? (\d+(?:[–—-]\d+)?)$/i);
      if (chapters) {
        const plural = lower.startsWith('chapters'), field = plural ? '{range}' : '{number}';
        const template = labels[plural ? 'Chapters {range}' : 'Chapter {number}'];
        return template ? template.replace(field, chapters[1]) : (labels[plural ? 'Chapters' : 'Chapter'] || '') + ' ' + chapters[1];
      }
      const date = word.match(/^Added (\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/);
      if (date && months.includes(date[2])) {
        const formatted = new Intl.DateTimeFormat(code,{dateStyle:'medium',timeZone:'UTC'}).format(Date.UTC(+date[3],months.indexOf(date[2]),+date[1]));
        return (labels['Added {date}'] || '{date}').replace('{date}',formatted);
      }
      const count = word.match(/^(\d+) (sources?|collections?|books?|passages?|chapters?|axioms?|sections?)$/i);
      if (count) {
        const noun = count[2].replace(/s$/i,'').toLowerCase();
        const label = entries.get(noun+'s') || entries.get(noun);
        if (label) return label+' ('+Number(count[1]).toLocaleString(code)+')';
      }
      const bookmark = word.match(/^(Bookmark|Unbookmark) (.+)$/i);
      if (bookmark) {
        const verb = entries.get(bookmark[1].toLowerCase()) || (bookmark[1].toLowerCase() === 'unbookmark' && entries.get('remove bookmark'));
        if (verb) return verb + ' · ' + (lookup(bookmark[2]) || bookmark[2]);
      }
      const caption = word.match(/^(.+?):\s+(.+)$/);
      if (caption) {
        const action = lookup(caption[1],false);
        if (action) return action + (code === 'zh' ? '：' : ' · ') + (lookup(caption[2]) || caption[2]);
      }
      return null;
    }
    let match = word.match(/^chapters?\s+(\d+)(?:\s*[–—-]\s*(\d+))?$/i);
    if (match) return '第' + Number(match[1]) + (match[2] ? '～' + Number(match[2]) : '') + '章';
    match = word.match(/^(\d+)\s+(sections?|sources?|collections?|books?|items?|notes?|passages?|chapters?|axioms?|running|saved)$/i);
    if (match) {
      const units = {section:'セクション',source:'件の資料',collection:'件のコレクション',book:'冊',item:'件',note:'件のメモ',
        passage:'節',chapter:'章',axiom:'件の公理',running:'件を実行中',saved:'件を保存済み'};
      return match[1] + units[match[2].toLowerCase().replace(/s$/, '')];
    }
    match = word.match(/^Added (\d{1,2}) ([A-Z][a-z]{2}) (\d{4})$/);
    if (match && months.includes(match[2])) return '追加日 ' + match[3] + '年' + (months.indexOf(match[2])+1) + '月' + Number(match[1]) + '日';
    match = word.match(/^(.+?):\s+(.+)$/);
    if (match) {
      const action = lookup(match[1], false);
      if (action) return action + '：' + (lookup(match[2]) || match[2]);
    }
    match = word.match(/^(?:Apply (.+) to all panes and Routes)$/i);
    if (match) return 'すべてのペインと経路に' + (lookup(match[1],false) || match[1]) + 'を適用';
    match = word.match(/^(Saved language for|Translation language for|Bookmark|Unbookmark) (.+)$/i);
    if (match) {
      const phrases = {'saved language for':'の保存済みの言語','translation language for':'の翻訳先の言語',bookmark:'にしおりを追加',unbookmark:'のしおりを外す'};
      return (lookup(match[2]) || match[2]) + phrases[match[1].toLowerCase()];
    }
    match = word.match(/^Browse CARE Import, (.+)$/);
    if (match) return 'CARE インポートを表示：' + (lookup(match[1]) || match[1]);
    match = word.match(/^(Choose|Close|Read|Options for|Open Routes for) (.+)$/i);
    if (match) {
      const verbs = {choose:'を選択',close:'を閉じる',read:'を読む','options for':'の操作','open routes for':'の経路を開く'};
      return (lookup(match[2]) || match[2]) + verbs[match[1].toLowerCase()];
    }
    return null;
  }
  return lookup;
}
function observeInterface(root, code, labels, extraControls = '', includeShadows = false, revision = '') {
  if (!root?.querySelectorAll || !labels) return () => {};
  const doc = root.ownerDocument || root, view = doc.defaultView;
  const publisher = doc[desktopInterfaceKey];
  // A native component can remount on every Streamlit rerun. Reuse the desktop
  // observer while its catalogue is current instead of scanning every open pane again.
  if (includeShadows && publisher) {
    if (revision && publisher.code === code && publisher.revision === revision && publisher.root === root) return publisher.retain();
    publisher.dispose?.();
  }
  const shadow = root.getRootNode?.();
  if (!includeShadows && publisher && shadow?.host) {
    publisher.watch(shadow);
    return () => {};
  }
  if (code === 'en' && !doc[interfaceSourceKey]) return () => {};
  const sources = doc[interfaceSourceKey] || (doc[interfaceSourceKey] = new WeakMap());
  const controls = extraControls ? interfaceControls + ',' + extraControls : interfaceControls;
  const candidates = controls + ',' + interfaceAttributes.map(name => '[' + name + ']').join(',');
  const lookup = interfaceLookup(code, labels);

  const observers = new Map();
  const pendingHosts = new Set();
  let pendingFrame;
  // Streamlit can attach a shadow root after inserting its host. That attachment
  // produces no light-DOM mutation. Observe the first layout as well as the insertion.
  const resize = includeShadows && view?.ResizeObserver ? new view.ResizeObserver(records => {
    for (const {target} of records) if (target.shadowRoot) registerHost(target);
  }) : null;
  function registerHost(host) {
    if (host.shadowRoot) {
      pendingHosts.delete(host);
      resize?.unobserve(host);
      watch(host.shadowRoot);
    } else if (host.matches?.('[data-testid="stBidiComponentIsolated"]') && !pendingHosts.has(host)) {
      pendingHosts.add(host);
      resize?.observe(host);
      if (!pendingFrame && view?.requestAnimationFrame) pendingFrame = view.requestAnimationFrame(() => {
        pendingFrame = null;
        for (const pending of pendingHosts) if (pending.shadowRoot) registerHost(pending);
      });
    }
  }
  const token = {};
  let leases = 0, retirement = null, disposed = false;
  function retain() {
    if (retirement !== null) { view.clearTimeout(retirement); retirement = null; }
    leases++;
    let released = false;
    return () => {
      if (released || disposed) return;
      released = true;
      if (--leases === 0) retirement = view.setTimeout(dispose,0);
    };
  }
  const owner = {code, watch, root, revision, retain, dispose};
  if (includeShadows) doc[desktopInterfaceKey] = owner;
  function project(node, attr = '') {
    if (disposed || (doc[desktopInterfaceKey] && doc[desktopInterfaceKey] !== owner)) return;
    const value = attr ? node.getAttribute(attr) : node.nodeValue;
    if (!value?.trim()) return;
    const memo = sources.get(node), previous = memo?.get(attr);
    if (previous?.owner === token && previous.display === value) return;
    const source = previous?.display === value ? previous.source : value;
    const option = attr ? null : node.parentElement;
    if (option?.closest?.('[role="option"],[data-baseweb="select"]') && pickerEndonyms.has(source.trim())) return;
    let translation = code === 'en' ? null : lookup(source);
    if (option?.hasAttribute('data-edition-language')) {
      const [name, ...details] = source.trim().split(' · ');
      translation = [name, ...details.map(detail => code === 'en' ? detail : lookup(detail) || detail)].join(' · ');
    }
    const display = translation ? source.replace(source.trim(), () => translation) : source;
    if (display === value) return;
    const record = memo || new Map();
    record.set(attr, {source,display,owner:token});
    sources.set(node,record);
    if (attr) node.setAttribute(attr,display);
    else node.nodeValue = display;
  }
  function walk(parent) {
    for (const node of parent.childNodes) {
      if (node.nodeType === 3) project(node);
      else if (node.nodeType === 1 && !node.matches(protectedInterfaceText)
               && !node.matches('button,summary,select,option,[role="option"]')) walk(node);
    }
  }
  function control(el) {
    if (!el.matches || el.closest('script,style,[translate="no"]')) return;
    for (const attr of interfaceAttributes) if (el.hasAttribute(attr)) project(el,attr);
    if (!el.matches(controls) || el.closest(protectedInterfaceText)) return;
    walk(el);
  }
  function scan(el) {
    if (!el?.querySelectorAll) return;
    if (el.matches?.(candidates)) control(el);
    if (el.parentElement?.closest(controls) && !el.matches(controls) && !el.closest(protectedInterfaceText)) walk(el);
    el.querySelectorAll(candidates).forEach(control);
    if (includeShadows) {
      registerHost(el);
      for (const host of el.querySelectorAll('[data-testid="stBidiComponentIsolated"]')) registerHost(host);
    }
  }
  // A single Streamlit repaint can add a whole tree and then report its children,
  // or rewrite a tooltip repeatedly. Visit the final connected subtree once per frame.
  const subtrees = new Set(), texts = new Set(), attributes = new Map();
  let frame = null, prune = false;
  function underAdded(node) {
    for (let parent = node.parentNode; parent; parent = parent.parentNode) if (subtrees.has(parent)) return true;
    return false;
  }
  function flush() {
    frame = null;
    for (const element of subtrees) if (element.isConnected && !underAdded(element)) scan(element);
    for (const [el,names] of attributes) if (el.isConnected && !subtrees.has(el) && !underAdded(el) && !el.closest('[translate="no"]')) {
      for (const name of names) project(el,name);
    }
    for (const node of texts) {
      const el = node.parentElement;
      if (node.isConnected && !underAdded(node) && el?.closest(controls) && !el.closest(protectedInterfaceText)) project(node);
    }
    subtrees.clear(); attributes.clear(); texts.clear();
    if (prune) {
      for (const host of pendingHosts) if (!host.isConnected) { resize?.unobserve(host); pendingHosts.delete(host); }
      for (const [scope,subscription] of observers) if (scope.host && !scope.host.isConnected) {
        subscription?.disconnect(); observers.delete(scope);
      }
      prune = false;
    }
  }
  function queueChanges(records) {
    if (disposed || (doc[desktopInterfaceKey] && doc[desktopInterfaceKey] !== owner)) return;
    for (const record of records) {
      const {target,type,attributeName} = record;
      if (type === 'childList') {
        if (includeShadows && record.removedNodes.length && (pendingHosts.size || observers.size > 1)) prune = true;
        for (const node of record.addedNodes) {
          if (node.nodeType === 1) subtrees.add(node);
          else if (node.nodeType === 3) texts.add(node);
        }
      } else {
        const key = type === 'attributes' ? attributeName : '';
        const last = sources.get(target)?.get(key);
        if (last?.owner === token && last.display === (key ? target.getAttribute(key) : target.nodeValue)) continue;
        if (!key) texts.add(target);
        else {
          if (!attributes.has(target)) attributes.set(target,new Set());
          attributes.get(target).add(key);
        }
      }
    }
    if (frame === null && (subtrees.size || texts.size || attributes.size || prune)) {
      if (view.requestAnimationFrame) frame = view.requestAnimationFrame(flush);
      else flush();
    }
  }
  function watch(scope) {
    if (observers.has(scope)) return;
    observers.set(scope,null);
    scan(scope);
    if (!view?.MutationObserver) return;
    const observer = new view.MutationObserver(queueChanges);
    observer.observe(scope,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:interfaceAttributes});
    observers.set(scope,observer);
  }
  function opened(event) {
    for (const node of event.composedPath()) if (node.shadowRoot) watch(node.shadowRoot);
  }
  watch(root);
  if (includeShadows) for (const event of ['focusin','pointerover']) root.addEventListener(event,opened,true);
  return includeShadows && revision ? retain() : dispose;
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (retirement !== null) view.clearTimeout(retirement);
    if (doc[desktopInterfaceKey] === owner) delete doc[desktopInterfaceKey];
    if (frame !== null) view.cancelAnimationFrame(frame);
    subtrees.clear(); texts.clear(); attributes.clear();
    resize?.disconnect();
    if (pendingFrame) view.cancelAnimationFrame(pendingFrame);
    pendingHosts.clear();
    for (const observer of observers.values()) observer?.disconnect();
    if (includeShadows) for (const event of ['focusin','pointerover']) root.removeEventListener(event,opened,true);
  };
}

export {observeInterface};
