// Optional About examples keep viewer history and appearance in memory.
const EPHEMERAL_VIEWER_STORES = new WeakMap()
function referenceViewerStorage(root,kind='sessionStorage'){
  if(root?.dataset?.ephemeralWorkspace!=='true')return root?.ownerDocument?.defaultView?.[kind]
  let stores=EPHEMERAL_VIEWER_STORES.get(root)
  if(!stores){stores={};EPHEMERAL_VIEWER_STORES.set(root,stores)}
  if(!stores[kind]){const values=new Map();stores[kind]={getItem:key=>values.has(String(key))?values.get(String(key)):null,setItem:(key,value)=>values.set(String(key),String(value)),removeItem:key=>values.delete(String(key)),clear:()=>values.clear()}}
  return stores[kind]
}

const INSTANCES = new WeakMap()
const SAVED_VIEWERS = new WeakMap()
let lastDraftHandoff = ""
const keyFor = (kind, id, scope="") => `${String(kind || "").toLowerCase()}\u0000${String(id || "")}${scope?`\u0000${scope}`:""}`
const elementKey = element => keyFor(element.dataset.careReferenceKind, element.dataset.careReferenceId, element.dataset.careReferenceScope)
const HISTORY_KEY = "care-reference-history-v1"
const HISTORY_TEXT_LIMIT = 12_000
const TEXT_SIZE_KEY = "care-reference-viewer-text-size-v1"
const TEXT_SCALES = [.78,.88,1,1.12,1.26]
const VIEWER_VIBRANT_KEY = "care-vibrant-view-v2"
const VIEWER_VIBRANT_EVENT = "care-vibrant-view-change"
const layerColor = layer => ({
  CB:"#a96624",WB:"#9a4327",MC:"#594f88",CL:"#2d6b67",CH:"#3d668b",
  NUMO:"#3d765a",XR:"#6e4f9a",XS:"#8b4f86",SC:"#8f394b",XA:"#51667e",SOURCE:"#8a431d",PASSAGE:"#8a431d"
}[String(layer || "").toUpperCase()] || "#b56f3b")
const labelViewerAction = (element, label) => {
  element.title = label
  element.setAttribute("aria-label", label)
}
function setupViewerVibrantView(runtime) {
  const root=runtime.root,doc=root.ownerDocument||document,view=doc.defaultView||window
  const read=()=>{
    if(root.dataset.ephemeralWorkspace!=='true'&&doc.body?.dataset?.careVibrantViewVersion==='2')return doc.body.dataset.careVibrantView==='true'
    try{const saved=referenceViewerStorage(root,'localStorage')?.getItem(VIEWER_VIBRANT_KEY);if(saved!==null&&saved!==undefined)return saved==='true'}catch(_){}
    return false
  }
  const paint=enabled=>{
    runtime.vibrantView=enabled===true;root.dataset.vibrantView=String(runtime.vibrantView)
    if(root.dataset.ephemeralWorkspace!=='true'&&doc.body){doc.body.dataset.careVibrantView=String(runtime.vibrantView);doc.body.dataset.careVibrantViewVersion='2'}
  }
  const change=event=>{if(root.dataset.ephemeralWorkspace==='true')return;if(typeof event.detail?.enabled==='boolean')paint(event.detail.enabled)}
  const storage=event=>{if(root.dataset.ephemeralWorkspace==='true')return;if(event.key===VIEWER_VIBRANT_KEY||event.key===null)paint(event.key!==null&&event.newValue==='true')}
  view.addEventListener(VIEWER_VIBRANT_EVENT,change);view.addEventListener('storage',storage)
  let disposed=false
  runtime.cleanupVibrantView=()=>{if(disposed)return;disposed=true;view.removeEventListener(VIEWER_VIBRANT_EVENT,change);view.removeEventListener('storage',storage);delete root.dataset.vibrantView}
  paint(read())
}
function followCompactToolbar(runtime) {
  const root = runtime.root
  const doc = root.ownerDocument
  const view = doc.defaultView
  const layout = doc.querySelector(".st-key-care_study_layout")
  const toolbar = layout?.closest(".st-key-care_study_command")
  if (!toolbar || !view?.ResizeObserver) return
  // Use the toolbar's effective state, including its narrow layout.
  const update = () => root.toggleAttribute("data-compact-toolbar",
    view.getComputedStyle(layout).getPropertyValue("--care-command-compact").trim() === "1")
  const observer = new view.ResizeObserver(update)
  observer.observe(toolbar)
  const preference = view.MutationObserver ? new view.MutationObserver(update) : null
  preference?.observe(doc.documentElement,{attributes:true,attributeFilter:["data-care-toolbar-labels"]})
  update()
  return () => {
    observer.disconnect()
    preference?.disconnect()
    root.removeAttribute("data-compact-toolbar")
  }
}
function dismissMobileViewerOutside(runtime,event) {
  // Wait for a completed tap: pointerdown would dismiss during native scrolling.
  if(!runtime.open||event.type!=="click"||event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return false
  const view=runtime.root.ownerDocument?.defaultView||window
  if(!view.matchMedia?.("(max-width: 640px)").matches)return false
  const path=typeof event.composedPath==="function"?event.composedPath():[event.target]
  if(path.includes(runtime.panel)||path.includes(runtime.launcher)||runtime.panel.contains(event.target)||runtime.launcher.contains(event.target))return false
  // The first outside tap dismisses without activating a control underneath.
  event.preventDefault();event.stopImmediatePropagation();runtime.onClose()
  return true
}
function setup(parentElement, root, setTriggerValue, eventRoot=null, eventScope='') {
  const runtime = {
    root, eventRoot, eventScope, registry:new Map(), sequence:[], selected:null, spatialElement:null, open:false, surface:"read", toolScreen:"home", statusTimer:null, textScaleIndex:2, setTriggerValue,
    launcher:root.querySelector(".crv-launcher"),launcherLabel:root.querySelector(".crv-launcher-label"),panel:root.querySelector(".crv-panel"),close:root.querySelector(".crv-close"),returnStudio:root.querySelector(".crv-return-studio"),
    commands:root.querySelector(".crv-reference-commands"),options:root.querySelector(".crv-reference-options"),
    panePins:root.querySelector(".crv-pane-pins"),panePinTrigger:root.querySelector(".crv-pane-pin-trigger"),panePinList:root.querySelector(".crv-pane-pin-list"),
    textSmaller:root.querySelector(".crv-text-smaller"),textLarger:root.querySelector(".crv-text-larger"),previous:root.querySelector(".crv-previous"),next:root.querySelector(".crv-next"),referenceId:root.querySelector(".crv-reference-id"),copyId:root.querySelector(".crv-copy-id:not([data-copy-reading])"),empty:root.querySelector(".crv-empty"),content:root.querySelector(".crv-content"),
    readingLinks:[...root.querySelectorAll("[data-copy-reading]")],readingLinkTools:root.querySelector(".crv-reading-link-tools"),
    lineageTab:root.querySelector(".crv-lineage-tab"),lineageSurface:root.querySelector(".crv-lineage-surface"),openLineage:root.querySelector(".crv-open-lineage"),
    compareTab:root.querySelector(".crv-compare-tab"),compareSurface:root.querySelector(".crv-compare-surface"),
    routesTab:root.querySelector(".crv-routes-tab"),routesSurface:root.querySelector(".crv-routes-surface"),
    readTab:root.querySelector(".crv-read-tab"),toolsTab:root.querySelector(".crv-tools-tab"),editionTab:root.querySelector(".crv-edition-tab"),readSurface:root.querySelector(".crv-read-surface"),toolsSurface:root.querySelector(".crv-tools-surface"),editionSurface:root.querySelector(".crv-edition-surface"),emptyEdition:root.querySelector(".crv-empty-edition"),
    draftUsesTab:root.querySelector(".crv-draft-uses-tab"),draftUsesCount:root.querySelector(".crv-draft-uses-count"),draftUsesSurface:root.querySelector(".crv-draft-uses-surface"),draftUsesAxiom:root.querySelector(".crv-draft-axiom"),draftUsesStatus:root.querySelector(".crv-draft-uses-status"),draftUsesList:root.querySelector(".crv-draft-uses-list"),draftUsesRetry:root.querySelector(".crv-draft-uses-retry"),workspaceUses:root.querySelector(".crv-workspace-uses"),
    annotations:root.querySelector(".crv-annotations"),annotationGroups:root.querySelector(".crv-annotation-groups"),annotationComposer:root.querySelector(".crv-annotation-composer"),annotationForm:root.querySelector(".crv-annotation-form"),
    annotationType:root.querySelector(".crv-annotation-type"),annotationUseLabel:root.querySelector(".crv-annotation-use-label"),annotationUse:root.querySelector(".crv-annotation-use"),annotationText:root.querySelector(".crv-annotation-text"),annotationStatus:root.querySelector(".crv-annotation-status"),annotationSave:root.querySelector(".crv-annotation-save"),annotationDrafts:new Map(),
    cleanSource:root.querySelector(".crv-clean-source"),title:root.querySelector(".crv-title"),meta:root.querySelector(".crv-meta"),text:root.querySelector(".crv-text"),citation:root.querySelector(".crv-citation"),openLink:root.querySelector(".crv-open"),sheetLink:root.querySelector(".crv-open-sheet"),clear:root.querySelector(".crv-clear"),
    recordedTraces:root.querySelector(".crv-recorded-traces"),
    copyText:root.querySelector(".crv-copy-text"),original:root.querySelector(".crv-original"),copyCitation:root.querySelector(".crv-copy-citation"),copyShortCitation:root.querySelector(".crv-copy-short-citation"),copyIbidCitation:root.querySelector(".crv-copy-ibid-citation"),
    write:root.querySelector(".crv-write"),send:root.querySelector(".crv-send"),
    toolHome:root.querySelector(".crv-tool-home"),rateScreen:root.querySelector(".crv-rate-screen"),qualityScreen:root.querySelector(".crv-quality-screen"),historyScreen:root.querySelector(".crv-history-screen"),sheetScreen:root.querySelector(".crv-sheet-screen"),
    toolVersions:root.querySelector(".crv-tool-versions"),toolRerun:root.querySelector(".crv-tool-rerun"),versionsScreen:root.querySelector(".crv-versions-screen"),
    versionBuild:root.querySelector(".crv-version-build"),versionBuildLabel:root.querySelector(".crv-version-build-label"),
    versionLanguage:root.querySelector(".crv-version-language"),versionLanguageLabel:root.querySelector(".crv-version-language-label"),
    toolRate:root.querySelector(".crv-tool-rate"),toolFavourite:root.querySelector(".crv-tool-favourite"),toolQuality:root.querySelector(".crv-tool-quality"),toolCollect:root.querySelector(".crv-tool-collect"),toolFamily:root.querySelector(".crv-tool-family"),toolDownloadSheet:root.querySelector(".crv-tool-download-sheet"),toolDownloadRoute:root.querySelector(".crv-tool-download-route"),toolRevealSheet:root.querySelector(".crv-tool-reveal-sheet"),toolSheet:root.querySelector(".crv-tool-sheet"),toolHistory:root.querySelector(".crv-tool-history"),
    ratingSummary:root.querySelector(".crv-rating-summary"),favouriteSummary:root.querySelector(".crv-favourite-summary"),qualitySummary:root.querySelector(".crv-quality-summary"),stars:root.querySelector(".crv-stars"),qualityButtons:[...root.querySelectorAll("[data-rank]")],toolBacks:[...root.querySelectorAll(".crv-tool-back")],
    historyList:root.querySelector(".crv-history-list"),historyClear:root.querySelector(".crv-history-clear"),status:root.querySelector(".crv-status"),sheetTitle:root.querySelector(".crv-sheet-title"),sheetMeta:root.querySelector(".crv-sheet-meta"),sheetModes:[...root.querySelectorAll("[data-sheet-mode]")],sheetTraces:root.querySelector(".crv-sheet-traces"),sheetCollect:root.querySelector(".crv-sheet-collect"),sheetExport:root.querySelector(".crv-sheet-export"),
    edition:null,editionTitle:root.querySelector(".crv-edition-title"),editionDescription:root.querySelector(".crv-edition-description"),editionStatistics:root.querySelector(".crv-edition-statistics"),editionPrepare:root.querySelector(".crv-edition-prepare"),editionDownloads:root.querySelector(".crv-edition-downloads"),editionMarkdown:root.querySelector(".crv-edition-markdown"),editionPdf:root.querySelector(".crv-edition-pdf"),editionStatus:root.querySelector(".crv-edition-status"),
  }
  try {
    const savedScale = referenceViewerStorage(root,'sessionStorage').getItem(TEXT_SIZE_KEY)
    const parsedScale = savedScale === null ? Number.NaN : Number(savedScale)
    if (Number.isInteger(parsedScale)) runtime.textScaleIndex = Math.max(0,Math.min(TEXT_SCALES.length-1,parsedScale))
  } catch (_) {}
  runtime.stars.innerHTML=""
  for (let score=1;score<=5;score+=1) { const button=document.createElement("button");button.type="button";button.className="crv-star";button.dataset.score=String(score);button.setAttribute("aria-label",`${score} star${score===1?"":"s"}`);button.textContent="★";runtime.stars.append(button) }
  const surfaceFor = element => element.closest(".care-axiom,.relative-card,.passage-card,.related-axiom,.lineage-node,.lineage-passage-card,.family-card") || element
  runtime.historyRecords = () => {
    try { const value = JSON.parse(referenceViewerStorage(root,'sessionStorage').getItem(runtime.historyKey || HISTORY_KEY) || "[]"); return Array.isArray(value) ? value : [] }
    catch (_) { return [] }
  }
  runtime.lineageElement = ref => {
    if (!ref?.id) return null
    return [...document.querySelectorAll("[data-care-lineage-node]")].find(
      element => String(element.dataset.careLineageNode || "") === String(ref.id)
    ) || null
  }
  runtime.renderLineageFlow = () => {
    document.querySelectorAll(".family-edge.flowing:not([data-care-flow-order])").forEach(element => {
      element.classList.remove("flowing");element.style.removeProperty("--flow-delay")
    })
    document.querySelectorAll(".family-edge[data-care-flow-order]").forEach(element => {
      const order=Math.max(0,Number(element.dataset.careFlowOrder||0));element.classList.add("flowing");element.style.setProperty("--flow-delay",`${order*160}ms`)
    })
    document.querySelectorAll(".family-card.flow-node:not([data-care-flow-node])").forEach(element=>element.classList.remove("flow-node"))
    document.querySelectorAll(".family-card[data-care-flow-node]").forEach(element=>element.classList.add("flow-node"))
    document.querySelectorAll(".family-card.flow-selected").forEach(element=>element.classList.remove("flow-selected"))
    document.querySelectorAll(".family-tree-board[data-care-flow-focus]").forEach(board=>{
      const focus=String(board.dataset.careFlowFocus||"");if(!focus)return
      ;[...board.querySelectorAll("[data-care-lineage-node]")].find(element=>String(element.dataset.careLineageNode||"")===focus)?.classList.add("flow-selected")
    })
  }
  runtime.markSpatial = element => {
    document.querySelectorAll(".family-card.keyboard-selected,.lineage-node.keyboard-selected").forEach(card=>card.classList.remove("keyboard-selected"))
    runtime.spatialElement=element||null
    if(!element)return
    element.classList.add("keyboard-selected")
    try{element.focus({preventScroll:true})}catch(_){element.focus()}
    element.scrollIntoView({behavior:"smooth",block:"center",inline:"center"})
  }
  runtime.remember = ref => {
    if (runtime.readOnly || !ref?.id) return
    const record = {
      kind:ref.kind,
      id:ref.id,
      scope:ref.scope||"",
      title:ref.title||ref.id,
      metadata:ref.metadata||[],
      text:typeof ref.text === "string" ? ref.text.slice(0,HISTORY_TEXT_LIMIT) : "",
      layer:ref.layer||"",
      accent:ref.accent||"",
      work_id:ref.work_id||ref.studio_route?.work||"",
      destination:ref.destination||"/",
      at:new Date().toISOString(),
    }
    if (ref.studio_route && Object.keys(ref.studio_route).length) record.studio_route = ref.studio_route
    const records = runtime.historyRecords().filter(item => keyFor(item.kind,item.id,item.scope) !== keyFor(ref.kind,ref.id,ref.scope))
    records.unshift(record)
    try { referenceViewerStorage(root,'sessionStorage').setItem(runtime.historyKey || HISTORY_KEY, JSON.stringify(records.slice(0,60))) } catch (_) {}
  }
  runtime.renderHistory = () => {
    runtime.historyList.replaceChildren()
    for (const item of runtime.historyRecords().slice(0,60)) {
      const link=document.createElement("a");link.className="crv-history-item";link.href=item.destination||"/"
      const kind=document.createElement("div");kind.className="crv-history-kind";kind.textContent=item.kind||"reference"
      const title=document.createElement("div");title.className="crv-history-title";title.textContent=item.title||item.id
      const id=document.createElement("div");id.className="crv-history-id";id.textContent=item.id||""
      link.append(kind,title,id);runtime.historyList.append(link)
    }
    if (!runtime.historyList.children.length) {
      const empty=document.createElement("div");empty.className="crv-history-title";empty.textContent="No axiom or passage history yet.";runtime.historyList.append(empty)
    }
  }
  runtime.renderAnnotations = (ref, uses, visible) => {
    const types = ref?.writing_annotation_types
    const typeOptions = types && typeof types === "object" ? Object.entries(types) : []
    const show = visible && Boolean(uses) && typeOptions.length > 0
    runtime.annotations.hidden = !show
    if (!show) {
      runtime.annotationGroups.replaceChildren()
      runtime.renderedAnnotations = null
      runtime.annotationKey = ""
      return
    }
    const key = keyFor(ref.kind, ref.id, ref.scope)
    const pending = runtime.annotationPending
    const ack = ref.writing_annotation_ack
    if (pending?.key === key && pending.nonce === ack?.nonce) {
      runtime.annotationPending = null
      runtime.annotationResult = {key, message: ack.error || "Note saved."}
      if (!ack.error) {
        runtime.annotationDrafts.delete(key)
        runtime.annotationText.value = ""
      }
    }
    const draft = runtime.annotationDrafts.get(key)
    if (runtime.annotationKey !== key || runtime.annotationUses !== uses) {
      const option = (value, label) => {
        const element = document.createElement("option")
        element.value = value
        element.textContent = label
        return element
      }
      const attachable = uses.filter(use => use.id && use.same_reading === true)
      runtime.annotationType.replaceChildren(...typeOptions.map(([type,label]) => option(type,label)))
      runtime.annotationUse.replaceChildren(
        option("", "Axiom in general"),
        ...attachable.map((use,index) => option(use.id, `${index + 1}. ${use.document_title || "Untitled draft"}`)),
      )
      runtime.annotationType.value = draft?.type || typeOptions[0][0]
      runtime.annotationUse.value = attachable.some(use => use.id === draft?.useId) ? draft.useId : ""
      runtime.annotationUseLabel.hidden = !attachable.length
      runtime.annotationText.value = draft?.text || ""
      if (draft?.text) runtime.annotationComposer.open = true
      runtime.annotationKey = key
      runtime.annotationUses = uses
    }
    const saving = runtime.annotationPending?.key === key
    runtime.annotationSave.disabled = saving
    runtime.annotationType.disabled = saving
    runtime.annotationUse.disabled = saving
    runtime.annotationText.readOnly = saving
    runtime.annotationStatus.textContent = saving ? "Saving note…" :
      runtime.annotationResult?.key === key ? runtime.annotationResult.message : ref.writing_annotations_error || ""
    const notes = Array.isArray(ref.writing_annotations) ? ref.writing_annotations : null
    if (runtime.renderedAnnotations === notes) return
    runtime.renderedAnnotations = notes
    runtime.annotationGroups.replaceChildren()
    for (const [type,label] of typeOptions) {
      const entries = (notes || []).filter(note => note.type === type)
      if (!entries.length) continue
      const group = document.createElement("section")
      group.className = "crv-annotation-group"
      group.dataset.annotationType = type
      const heading = document.createElement("h5")
      heading.className = "crv-annotation-chip"
      heading.textContent = label
      const list = document.createElement("ul")
      for (const note of entries) {
        const item = document.createElement("li")
        item.className = "crv-annotation-entry"
        const text = document.createElement("p")
        text.textContent = note.text
        item.append(text)
        const use = note.use_id ? uses.find(use => use.id === note.use_id) : null
        if (use?.document_title) {
          const context = document.createElement("small")
          context.textContent = use.document_title
          item.append(context)
        }
        list.append(item)
      }
      group.append(heading, list)
      runtime.annotationGroups.append(group)
    }
  }
  runtime.renderDraftUses = (ref, available) => {
    const uses = available && Array.isArray(ref.writing_uses) ? ref.writing_uses : null
    const visible = available && runtime.surface === "writing_uses"
    runtime.draftUsesTab.hidden = !available
    runtime.draftUsesTab.classList.toggle("active", visible)
    runtime.draftUsesTab.setAttribute("aria-selected", visible ? "true" : "false")
    runtime.draftUsesCount.hidden = !uses?.length
    runtime.draftUsesCount.textContent = uses?.length ? String(uses.length) : ""
    runtime.draftUsesSurface.hidden = !visible
    const workspaceUrl = visible && ref.workspace_uses_url
    runtime.workspaceUses.hidden = !workspaceUrl
    if (workspaceUrl) runtime.workspaceUses.href = workspaceUrl
    else runtime.workspaceUses.removeAttribute("href")
    runtime.root.classList.toggle("has-draft-uses", available)
    runtime.root.classList.toggle("viewing-draft-uses", visible)
    runtime.renderAnnotations(ref, uses, visible)
    if (!visible) {
      runtime.draftUsesList.replaceChildren()
      runtime.renderedDraftUses = null
      return
    }
    if (runtime.draftUsesAxiomRef !== ref) {
      runtime.draftUsesAxiomRef = ref
      runtime.draftUsesAxiom.style.setProperty("--crv-draft-axiom-accent", ref.accent || layerColor(ref.layer))
      if (typeof ref.reading_block_html === "string") runtime.draftUsesAxiom.innerHTML = ref.reading_block_html
      else runtime.draftUsesAxiom.textContent = ref.text || "No exact wording is registered for this reference."
    }
    const error = ref.writing_uses_error || ""
    runtime.draftUsesStatus.textContent = error || (!uses ? "Finding linked passages…" : !uses.length ? `No drafts cite this ${ref.kind === "passage" ? "source passage" : "axiom"} yet.` : "")
    runtime.draftUsesStatus.hidden = !runtime.draftUsesStatus.textContent
    runtime.draftUsesRetry.hidden = !error
    if (runtime.renderedDraftUses === uses) return
    runtime.renderedDraftUses = uses
    runtime.draftUsesList.replaceChildren()
    for (const use of uses || []) {
      const card = document.createElement("li")
      card.className = "crv-draft-use"
      const title = document.createElement("h4")
      title.className = "crv-draft-use-title"
      title.textContent = use.document_title || "Untitled draft"
      card.append(title)
      if (use.quote) {
        const quote = document.createElement("blockquote")
        quote.className = "crv-draft-use-quote"
        quote.textContent = use.quote
        card.append(quote)
      }
      if (use.note) {
        const note = document.createElement("p")
        note.className = "crv-draft-use-note"
        note.textContent = use.note
        card.append(note)
      }
      if (use.id) {
        const actions = document.createElement("div")
        actions.className = "crv-draft-use-actions"
        if (runtime.draftUsesBeside) {
          const beside = document.createElement("button")
          beside.type = "button"
          beside.className = "crv-draft-use-open"
          beside.dataset.draftUseId = use.id
          beside.dataset.draftUseMode = "beside"
          beside.textContent = "Open"
          beside.title = "Open in Write beside"
          actions.append(beside)
        }
        const open = document.createElement("button")
        open.type = "button"
        open.className = "crv-draft-use-open"
        open.dataset.draftUseId = use.id
        if (runtime.draftUsesBeside) {
          open.dataset.draftUseMode = "full"
          open.title = "Open in CARE Studio"
          open.setAttribute("aria-label", open.title)
          open.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M7 4H3.5v8.5H12V9m-4-5h4v4m0-4L7 9"/></svg>'
        } else open.textContent = use.anchor_available ? "Go to draft passage" : "Open draft"
        actions.append(open)
        if (use.same_reading === false) {
          const version = document.createElement("span")
          version.className = "crv-draft-use-tag"
          version.textContent = "Linked to an earlier reading"
          actions.append(version)
        }
        card.append(actions)
      }
      runtime.draftUsesList.append(card)
    }
  }
  runtime.requestCleanSource = type => {
    const ref = runtime.selected, view = root.ownerDocument.defaultView
    if (ref?.kind !== "passage" || !view?.CustomEvent) return false
    return !view.dispatchEvent(new view.CustomEvent(type, {cancelable:true, detail:{id:ref.id, scope:ref.scope || ""}}))
  }
  runtime.onCleanSource = () => { if (runtime.requestCleanSource("care-open-clean-source")) runtime.onClose() }
  runtime.paintReaderLineage = ref => {
    const active = runtime.open && runtime.surface === "lineage"
    const detail = {eventScope:runtime.eventScope||"", ref, host:active ? runtime.lineageSurface : null, mapAvailable:false}
    const event = new CustomEvent("care-reader-lineage-view", {cancelable:true, detail})
    const available = (runtime.lineageContext || runtime.studioMode && !runtime.studioEmbed) && !window.dispatchEvent(event)
    runtime.openLineage.hidden = !detail.mapAvailable
    if (!available && runtime.surface === "lineage") runtime.surface = "read"
    runtime.lineageTab.hidden = !available
    runtime.lineageTab.classList.toggle("active",available && active)
    runtime.lineageTab.setAttribute("aria-selected",String(available && active))
    runtime.lineageSurface.hidden = !available || !active
    runtime.root.classList.toggle("has-reader-lineage",available)
    runtime.root.classList.toggle("viewing-reader-lineage",available && active)
  }
  runtime.onReaderLineageRefresh = event => {
    if ((runtime.eventScope||"") !== (event.detail?.eventScope||"")) return
    const wasLineage = runtime.surface === "lineage"
    runtime.paintReaderLineage(runtime.selected)
    if (wasLineage && runtime.surface !== "lineage") runtime.render()
  }
  runtime.onOpenLineage = () => {
    const accepted = !window.dispatchEvent(new CustomEvent("care-reader-lineage-map", {
      cancelable:true, detail:{eventScope:runtime.eventScope||"",ref:runtime.selected},
    }))
    if (accepted) runtime.onClose()
  }
  runtime.renderRecordedTraces = ref => {
    const details = runtime.recordedTraces
    if (!details) return
    const traces = Array.isArray(ref?.recorded_traces) ? ref.recorded_traces : []
    details.hidden = traces.length === 0
    if (details.hidden) return
    const key = keyFor(ref.kind, ref.id, ref.scope)
    if (details.dataset.referenceKey !== key) details.open = false
    details.dataset.referenceKey = key
    const list = details.querySelector("ul")
    list.replaceChildren(...traces.map(identity => {
      const row = document.createElement("li")
      const match = runtime.sequence.find(item => item !== ref && item.id === identity && item.work_id === ref.work_id)
      if (!match) {
        row.textContent = identity
        return row
      }
      const button = document.createElement("button")
      button.type = "button"
      button.textContent = identity
      button.addEventListener("click", () => runtime.select(match, {open:true, scroll:true}))
      row.append(button)
      return row
    }))
  }
  runtime.renderCompareRoutes = ref => {
    const route = runtime.comparison?.route, surface = runtime.routesSurface
    const routeKey = ref ? keyFor(ref.kind, ref.id, ref.scope) : ""
    const routeAvailable = route?.focus && keyFor(route.focus.kind, route.focus.id, route.focus.scope) === routeKey
    const visible = runtime.open && runtime.surface === "routes"
    if (runtime.comparison) {
      const view = surface.ownerDocument.defaultView
      const marksVisible = visible && Boolean(routeAvailable)
      if (view && view.__careCompareRoutesVisible !== marksVisible) {
        view.__careCompareRoutesVisible = marksVisible
        view.dispatchEvent(new view.CustomEvent("care-compare-route-visibility", {detail:{visible:marksVisible}}))
      }
    }
    runtime.routesTab.classList.toggle("active", visible)
    runtime.routesTab.setAttribute("aria-selected", String(visible))
    surface.hidden = !visible
    if (!visible) return
    const doc = surface.ownerDocument
    const element = (tag, text, css) => {
      const node = doc.createElement(tag)
      if (text) node.textContent = text
      if (css) node.className = css
      return node
    }
    const action = (label, target) => {
      const button = element("button", label)
      button.type = "button"
      const {kind,id,scope} = target
      button.addEventListener("click", () => runtime.emit("compare_route_show", {kind:ref.kind, target:{kind,id,scope}}))
      return button
    }
    const axioms = (rows, title, initiallyOpen = false) => {
      const details = element("details", "", "crv-route-axioms")
      const list = element("ul")
      details.append(element("summary", `${title} · ${rows.length}`), list)
      details.open = initiallyOpen
      for (const item of rows) {
        const row = element("li"), top = element("div")
        top.append(element("strong", [item.layer, item.label, item.title].filter(Boolean).join(" · ")),
          action("Show axiom", item))
        row.append(top, element("p", item.text))
        list.append(row)
      }
      return details
    }
    surface.replaceChildren()
    if (!routeAvailable) {
      const unavailable = runtime.comparison?.route_unavailable
      const missing = unavailable && keyFor(unavailable.kind, unavailable.id, unavailable.scope) === routeKey
      const status = element("p", missing ? "No recorded route is available for this reference." : "Loading recorded routes…")
      status.setAttribute("role", "status")
      surface.append(status)
      return
    }
    if (runtime.compareRouteKey !== routeKey || !route.readers.some(reader => reader.work_id === runtime.compareRouteReader)) {
      runtime.compareRouteKey = routeKey
      runtime.compareRouteReader = route.source_work
    }
    if (route.sources.length > 1) {
      const field = element("label", "Source passage", "crv-route-anchor")
      const select = element("select")
      for (const source of route.sources) {
        select.append(element("option", [source.title, source.label].filter(Boolean).join(" · ")))
      }
      select.addEventListener("change", () => {
        const {kind,id,scope} = route.sources[select.selectedIndex]
        runtime.emit("compare_route_focus", {kind:ref.kind, target:{kind,id,scope}})
      })
      field.append(select)
      surface.append(field)
    }
    if (route.axioms.length) surface.append(axioms(route.axioms, "Linked axioms", !route.readers.length))
    if (!route.readers.length) {
      if (!route.axioms.length) surface.append(element("p", "No resolved passages or axioms on this route."))
      return
    }
    const readers = element("div", "", "crv-route-readers")
    readers.setAttribute("role", "group")
    readers.setAttribute("aria-label", "Readings")
    for (const reader of route.readers) {
      const button = element("button", reader.label), active = reader.work_id === runtime.compareRouteReader
      button.type = "button"
      button.setAttribute("aria-pressed", String(active))
      if (reader.accent && CSS.supports("color", reader.accent)) button.style.setProperty("--route-reader", reader.accent)
      button.addEventListener("click", () => {
        if (active) return
        runtime.compareRouteReader = reader.work_id
        runtime.renderCompareRoutes(ref)
        surface.querySelector(".crv-route-readers [aria-pressed=true]")?.focus({preventScroll:true})
      })
      readers.append(button)
    }
    surface.append(readers)
    const reader = route.readers.find(candidate => candidate.work_id === runtime.compareRouteReader)
    if (!reader?.passages.length) {
      surface.append(element("p", "No matching registered passage in this reading."))
      return
    }
    for (const hit of reader.passages) {
      const card = element("article", "", "crv-route-card"), heading = element("header")
      if (reader.accent && CSS.supports("color", reader.accent)) card.style.setProperty("--route-reader", reader.accent)
      const address = hit.sequence_number ? `Passage ${hit.sequence_number}` : hit.id
      heading.append(element("strong", [hit.chapter_title, address].filter(Boolean).join(" · ")), action("Show source", hit))
      card.append(heading)
      const matchingText = (hit.overlaps || []).map(span => span.overlap_text).filter(Boolean).join("\n\n") || hit.overlap_text
      card.append(element("blockquote", matchingText || hit.text))
      if (matchingText && matchingText !== hit.text) {
        const full = element("details")
        full.append(element("summary", "Full passage"), element("blockquote", hit.text))
        card.append(full)
      }
      if (hit.axioms.length) card.append(axioms(hit.axioms, "Axioms on this route"))
      else card.append(element("p", "No recorded axiom links for this passage."))
      surface.append(card)
    }
  }
  runtime.render = () => {
    const ref = runtime.selected
    runtime.renderRecordedTraces(ref)
    const lineage = runtime.lineageContext
    const original = Boolean(ref?.original_text && runtime.originalId === keyFor(ref.kind, ref.id, ref.scope))
    runtime.original.hidden = !(lineage || runtime.comparison) || !ref?.original_text
    runtime.original.textContent = original ? "Show translation" : "Show original"
    runtime.copyShortCitation.hidden = runtime.copyIbidCitation.hidden = Boolean(lineage)
    runtime.cleanSource.hidden = !runtime.requestCleanSource("care-can-open-clean-source")
    runtime.write.hidden = !ref?.writing_available
    runtime.send.hidden = !ref?.send_available
    labelViewerAction(runtime.write, ref?.kind === "passage" ? "Write beside this passage" : "Write beside this axiom")
    const hasEdition=Boolean(runtime.edition)
    const hasComparison=Boolean(runtime.comparison)
    const hasRoutes=Boolean(runtime.comparison?.routes_enabled&&ref?.scope?.startsWith("compare:"))
    runtime.routesTab.hidden=!hasRoutes
    const draftUsesAvailable = !lineage && Boolean(ref?.writing_uses_available)
    if(runtime.surface==="edition"&&!hasEdition)runtime.surface="read"
    if(runtime.surface==="comparison"&&!hasComparison)runtime.surface="read"
    if(runtime.surface==="routes"&&!hasRoutes)runtime.surface="read"
    if(runtime.surface==="writing_uses"&&!draftUsesAvailable)runtime.surface="read"
    runtime.paintReaderLineage(ref)
    runtime.root.style.setProperty("--crv-text-scale",String(TEXT_SCALES[runtime.textScaleIndex]))
    runtime.root.style.setProperty("--crv-accent",runtime.surface==="writing_uses"?"#9bccaf":runtime.paneAccent||ref?.accent||layerColor(ref?.layer || ref?.kind))
    runtime.textSmaller.disabled=runtime.textScaleIndex===0;runtime.textLarger.disabled=runtime.textScaleIndex===TEXT_SCALES.length-1
    runtime.panel.hidden = !runtime.open
    runtime.launcher.hidden = runtime.open
    runtime.launcher.setAttribute("aria-expanded", runtime.open ? "true" : "false")
    runtime.launcherLabel.textContent = "Axiom viewer"
    const resume = !runtime.open && !runtime.registry.has(runtime.writeBesideReturn?.key) && runtime.canRestoreStudio()
    const launcherLabel = resume ? `Axiom viewer · Resume CARE Studio beside this ${ref.kind === "passage" ? "passage" : "axiom"}` : `${runtime.open ? "Close" : "Open"} Axiom viewer`
    runtime.launcher.setAttribute("aria-label", launcherLabel)
    runtime.launcher.title = launcherLabel
    runtime.root.classList.toggle("has-edition",hasEdition)
    runtime.empty.hidden = Boolean(ref)||["edition","comparison"].includes(runtime.surface)
    runtime.content.hidden = !ref&&!hasComparison&&runtime.surface!=="edition"
    runtime.commands.hidden = !ref
    if (!runtime.open || !ref) {
      runtime.options.open = false
      runtime.panePins.open = false
    }
    runtime.emptyEdition.hidden=!hasEdition
    runtime.referenceId.textContent = ref ? ref.id : "Select an axiom or passage"
    runtime.copyId.hidden = !ref
    for (const link of runtime.readingLinks) link.hidden = !ref?.[link.dataset.copyReading]
    runtime.returnStudio.hidden = !ref || !runtime.studioViewerReturnKey || keyFor(ref.kind, ref.id, ref.scope) !== runtime.studioViewerReturnKey
    const book = runtime.bookFor(ref)
    const versions = runtime.versionsFor(ref)
    runtime.toolRerun.hidden = !book?.rerun
    runtime.toolVersions.hidden = !versions
    if (runtime.toolScreen === "versions") {
      if (versions) runtime.renderVersions(versions)
      else runtime.toolScreen = "home"
    }
    if (ref) {
      if (ref.kind !== "axiom" && !ref.bookmark_available && !runtime.sheetContext && !runtime.routeDownload?.url && !book?.rerun && !versions && runtime.surface === "tools") { runtime.surface="read";runtime.toolScreen="home" }
      runtime.title.textContent = ref.title || ref.id
      runtime.meta.textContent = Array.isArray(ref.metadata) ? ref.metadata.filter(Boolean).join(" · ") : ""
      if(!original && typeof ref.reading_block_html === "string")runtime.text.innerHTML = ref.reading_block_html
      else runtime.text.textContent = (original ? ref.original_text : ref.text) || "No exact wording is registered for this reference."
      runtime.citation.textContent = ref.citation || ""
      runtime.openLink.href = ref.destination || "/"
      const fieldPassage = ref.kind === "passage" && ref.studio_route?.view === "field" && ref.studio_route.field
      runtime.openLink.hidden = lineage ? !lineage.live : !ref.destination || runtime.readOnly && Boolean(ref.sheet_destination) || runtime.studioMode && !ref.studio_route?.work && !fieldPassage
      runtime.openLink.classList.toggle("crv-open-reference-in-library", Boolean(lineage) || ref.kind === "passage")
      labelViewerAction(runtime.openLink, lineage ? "Open in Library" : hasRoutes ? "Open Compare routes" : ref.kind === "passage" ? "Open passage in Library" : ref.open_label || "Open full axiom")
      runtime.sheetLink.hidden = Boolean(lineage) || !ref.sheet_destination
      runtime.sheetLink.href = ref.sheet_destination || "/"
      const axiomTools=ref.kind === "axiom",hasSheet=Boolean(runtime.sheetContext),hasRouteDownload=Boolean(runtime.routeDownload?.url)
      runtime.toolsTab.hidden = runtime.readOnly || Boolean(lineage) || !axiomTools && !ref.bookmark_available && !hasSheet && !hasRouteDownload && !book?.rerun && !versions
      ;[runtime.toolRate,runtime.toolQuality,runtime.toolCollect,runtime.toolFamily].forEach(element=>{element.hidden=!axiomTools})
      runtime.toolFavourite.hidden=!axiomTools&&!ref.bookmark_available
      runtime.toolFavourite.querySelector("span:not(.crv-tool-icon)").textContent=ref.kind==="passage"?"Bookmark passage":"Favourite"
      runtime.toolFamily.hidden=!axiomTools||(runtime.studioMode&&!ref.studio_route?.work)
      runtime.toolFamily.querySelector("span:not(.crv-tool-icon)").textContent=runtime.studioMode?"Routes":"Family"
      runtime.toolFamily.querySelector("small").textContent=runtime.studioMode?"Follow connected axioms":"Open lineage"
      runtime.toolSheet.hidden=!hasSheet||runtime.studioMode
      const hasSheetFile=Boolean(ref.sheet_download_url)
      runtime.toolDownloadSheet.hidden=!hasSheetFile;runtime.toolRevealSheet.hidden=!hasSheetFile||runtime.studioMode
      runtime.toolDownloadSheet.href=ref.sheet_download_url||"/";runtime.toolDownloadSheet.download=ref.sheet_download_name||"CARE-sheet.md"
      runtime.toolDownloadRoute.hidden=!hasRouteDownload;runtime.toolDownloadRoute.href=runtime.routeDownload?.url||"/";runtime.toolDownloadRoute.download=runtime.routeDownload?.file_name||"CARE-route.md"
      const rating=Number(ref.rating||0);runtime.ratingSummary.textContent=rating?`${"★".repeat(rating)}${"☆".repeat(5-rating)}`:"Not rated"
      const saved=ref.kind==="passage"?ref.bookmarked:ref.favourite
      runtime.favouriteSummary.textContent=saved?"Saved":"Save";runtime.toolFavourite.classList.toggle("active",Boolean(saved));runtime.toolFavourite.setAttribute("aria-pressed",String(Boolean(saved)))
      runtime.qualitySummary.textContent=ref.quality?String(ref.quality).replace(/^./,value=>value.toUpperCase()):"Unmarked"
      runtime.stars.querySelectorAll(".crv-star").forEach(button=>button.classList.toggle("active",Number(button.dataset.score)<=rating))
      runtime.qualityButtons.forEach(button=>button.classList.toggle("active",button.dataset.rank===ref.quality))
      if(hasSheet){
        runtime.sheetTitle.textContent=runtime.sheetContext.title||"CARE sheet"
        runtime.sheetMeta.textContent=[runtime.sheetContext.level,runtime.sheetContext.unit_label,runtime.sheetContext.summary].filter(Boolean).join(" · ")
        runtime.sheetModes.forEach(button=>button.classList.toggle("active",button.dataset.sheetMode===runtime.sheetContext.mode))
        runtime.sheetTraces.classList.toggle("active",Boolean(runtime.sheetContext.show_traces));runtime.sheetTraces.setAttribute("aria-pressed",runtime.sheetContext.show_traces?"true":"false")
      }
    } else runtime.toolsTab.hidden=true
    runtime.editionTab.hidden=!hasEdition
    if(hasEdition){
      const edition=runtime.edition||{},stats=edition.statistics||{},ready=edition.status==="ready"
      runtime.editionTitle.textContent=edition.title||"Take the preserved reading with you."
      runtime.editionDescription.textContent=edition.description||"Every finding, exact quotation, and resolved CARE axiom in one complete edition."
      runtime.editionStatistics.textContent=[stats.findings?`${stats.findings} findings`:"",stats.axioms?`${stats.axioms} cited axioms`:"",stats.quotations?`${stats.quotations} verified quotations`:""].filter(Boolean).join("  /  ")
      runtime.editionPrepare.hidden=ready
      runtime.editionPrepare.disabled=edition.status==="preparing"
      runtime.editionPrepare.textContent=edition.status==="preparing"?"Preparing the complete edition…":"Prepare the complete edition"
      runtime.editionDownloads.hidden=!ready
      runtime.editionMarkdown.href=edition.markdown_url||"/";runtime.editionMarkdown.download=edition.markdown_name||"complete-findings.md"
      runtime.editionPdf.href=edition.pdf_url||"/";runtime.editionPdf.download=edition.pdf_name||"complete-edition.pdf"
      runtime.editionStatus.textContent=edition.message||""
    }
    runtime.readTab.hidden=!ref
    runtime.readSurface.hidden=runtime.surface!=="read"||!ref;runtime.toolsSurface.hidden=runtime.surface!=="tools";runtime.editionSurface.hidden=runtime.surface!=="edition"
    runtime.readTab.classList.toggle("active",runtime.surface==="read");runtime.readTab.setAttribute("aria-selected",runtime.surface==="read"?"true":"false")
    runtime.toolsTab.classList.toggle("active",runtime.surface==="tools");runtime.toolsTab.setAttribute("aria-selected",runtime.surface==="tools"?"true":"false")
    runtime.editionTab.classList.toggle("active",runtime.surface==="edition");runtime.editionTab.setAttribute("aria-selected",runtime.surface==="edition"?"true":"false")
    if(runtime.compareTab){
      const comparing=runtime.surface==="comparison"
      runtime.panel.classList.toggle("crv-comparison-empty",comparing&&!ref)
      runtime.compareTab.hidden=!hasComparison
      runtime.compareTab.classList.toggle("active",comparing)
      runtime.compareTab.setAttribute("aria-selected",String(comparing))
      runtime.compareSurface.hidden=!comparing
      if(hasComparison){
        for(const button of runtime.compareSurface.querySelectorAll("[data-compare-control]")){
          const {compareControl:control,compareValue:value}=button.dataset
          if(control==="layer")button.setAttribute("aria-pressed",String(value===runtime.comparison.layer))
          else if(control==="source"&&value==="chapter")button.hidden=!runtime.comparison.source_chapters
          else if(control==="source"){
            button.setAttribute("aria-pressed",String(Boolean(runtime.comparison.source)))
            button.disabled=runtime.comparison.view!=="Library"
          }else if(control==="sheets")button.disabled=runtime.comparison.sheets===false
          else if(control==="writing")button.hidden=!runtime.comparison.writing
        }
      }
    }
    runtime.renderDraftUses(ref, draftUsesAvailable)
    runtime.renderCompareRoutes(ref)
    runtime.conversation?.paint(ref, runtime.open && runtime.surface === "read")
    if (runtime.conversation) {
      const hasConversation = runtime.root.classList.contains("has-axiom-conversation")
      const conversationTools = hasConversation && !runtime.toolsTab.hidden
      const linkHost = conversationTools ? runtime.readingLinkTools : runtime.copyId.parentElement
      runtime.readingLinkTools.hidden = !conversationTools || !runtime.readingLinks.some(link => !link.hidden)
      for (const link of runtime.readingLinks) {
        if (link.parentElement !== linkHost) linkHost.append(link)
      }
      runtime.root.querySelector(".crv-eyebrow").textContent =
        hasConversation && ref ? ref.layer || "CARE AXIOM" : "CARE REFERENCE VIEWER"
      runtime.root.querySelector(".crv-shortcuts").textContent = hasConversation
        ? "C comment · X challenge · N note · J/K next/previous · T tools · Esc back/close"
        : "Arrow keys move spatially in lineage · J/K move in order · Enter preview/open · T tools · Esc back/close"
    }
    runtime.toolHome.hidden=runtime.toolScreen!=="home";runtime.rateScreen.hidden=runtime.toolScreen!=="rate";runtime.qualityScreen.hidden=runtime.toolScreen!=="quality";runtime.historyScreen.hidden=runtime.toolScreen!=="history";runtime.sheetScreen.hidden=runtime.toolScreen!=="sheet"
    runtime.versionsScreen.hidden = runtime.toolScreen !== "versions"
    const position = ref ? runtime.sequence.findIndex(item => keyFor(item.kind,item.id,item.scope) === keyFor(ref.kind,ref.id,ref.scope)) : -1
    runtime.previous.disabled = position <= 0
    runtime.next.disabled = position < 0 || position >= runtime.sequence.length - 1
    const selectedKey = ref ? keyFor(ref.kind, ref.id, ref.scope) : ""
    document.querySelectorAll("[data-care-reference-kind][data-care-reference-id]").forEach(element => {
      const matches = Boolean(selectedKey && elementKey(element) === selectedKey)
      element.classList.toggle("previewing", matches); surfaceFor(element).classList.toggle("previewing", matches)
      if (element.hasAttribute("data-care-reference-open") && element.hasAttribute("aria-pressed")) element.setAttribute("aria-pressed", String(matches))
    })
    document.querySelectorAll("[data-care-reference-bookmark][data-care-reference-kind][data-care-reference-id]").forEach(button => {
      const item=runtime.registry.get(elementKey(button));const active=Boolean(item?.favourite)
      button.classList.toggle("active",active);button.setAttribute("aria-pressed",active?"true":"false")
      button.setAttribute("aria-label",`${active?"Remove favourite":"Favourite"} ${button.dataset.careReferenceId||"axiom"}`);button.title=active?"Remove from favourites":"Save to favourites"
    })
    runtime.renderLineageFlow(ref)
    if (lineage) window.dispatchEvent(new CustomEvent("care-lineage-axiom-status",{detail:{scope:lineage.scope,open:runtime.open}}))
    if (runtime.toolScreen==="history") runtime.renderHistory()
  }
  runtime.scrollTo = ref => {
    const element = [...document.querySelectorAll("[data-care-reference-kind][data-care-reference-id]")].find(item => elementKey(item) === keyFor(ref.kind,ref.id,ref.scope))
    if (!element) return
    const section = element.hasAttribute("data-care-reference-open") && element.closest("details")
    if (section) section.open = true
    surfaceFor(element).scrollIntoView({behavior:"smooth",block:"center"})
  }
  runtime.select = (ref,{open=runtime.open,scroll=false,remember=true,surface="read"}={}) => {
    if (!ref) return
    if (runtime.selected !== ref) {
      runtime.writeBesidePending = null
      runtime.options.open = false
    }
    runtime.paneAccent="";runtime.selected=ref;runtime.open=open;runtime.surface=surface;runtime.toolScreen="home";if(remember)runtime.remember(ref);runtime.render();if(scroll)runtime.scrollTo(ref)
  }
  runtime.move = delta => {
    if (!runtime.sequence.length) return
    const current=runtime.selected?runtime.sequence.findIndex(item=>keyFor(item.kind,item.id,item.scope)===keyFor(runtime.selected.kind,runtime.selected.id,runtime.selected.scope)):-1
    const nextIndex=Math.max(0,Math.min(runtime.sequence.length-1,(current<0?(delta>0?0:runtime.sequence.length-1):current+delta)))
    runtime.select(runtime.sequence[nextIndex],{open:runtime.open,scroll:true,surface:runtime.surface==="lineage"?"lineage":"read"})
  }
  runtime.moveSpatial = direction => {
    const currentElement=runtime.spatialElement||runtime.lineageElement(runtime.selected),board=currentElement?.closest(".family-tree-board")
    if (!currentElement || !board) return false
    const currentRect=currentElement.getBoundingClientRect(),cx=currentRect.left+currentRect.width/2,cy=currentRect.top+currentRect.height/2
    const candidates=[]
    board.querySelectorAll("[data-care-lineage-node][data-care-lineage-href]").forEach(element=>{
      if(element===currentElement)return
      const ref=runtime.registry.get(keyFor(element.dataset.careReferenceKind,element.dataset.careReferenceId))||null
      const rect=element.getBoundingClientRect(),dx=rect.left+rect.width/2-cx,dy=rect.top+rect.height/2-cy
      let primary=0,cross=0
      if(direction==="left"){if(dx>=-4)return;primary=-dx;cross=Math.abs(dy)}
      else if(direction==="right"){if(dx<=4)return;primary=dx;cross=Math.abs(dy)}
      else if(direction==="up"){if(dy>=-4)return;primary=-dy;cross=Math.abs(dx)}
      else {if(dy<=4)return;primary=dy;cross=Math.abs(dx)}
      const crossWeight=(direction==="left"||direction==="right")?2.8:1.9
      candidates.push({element,ref,score:primary+cross*crossWeight,primary,cross})
    })
    candidates.sort((a,b)=>a.score-b.score||a.primary-b.primary||a.cross-b.cross)
    if(!candidates.length)return false
    const next=candidates[0];runtime.markSpatial(next.element)
    if(next.ref)runtime.select(next.ref,{open:runtime.open,scroll:false})
    return true
  }
  runtime.moveLineageOrder = delta => {
    const current=runtime.spatialElement||runtime.lineageElement(runtime.selected),board=current?.closest(".family-tree-board")
    if(!current||!board)return false
    const elements=[...board.querySelectorAll("[data-care-lineage-node][data-care-lineage-href]")]
    const position=elements.indexOf(current);if(position<0||!elements.length)return false
    const next=elements[Math.max(0,Math.min(elements.length-1,position+delta))]
    if(!next||next===current)return false
    runtime.markSpatial(next)
    const ref=runtime.registry.get(keyFor(next.dataset.careReferenceKind,next.dataset.careReferenceId))||null
    if(ref)runtime.select(ref,{open:runtime.open,scroll:false})
    return true
  }
  runtime.showStatus = message => {
    runtime.status.textContent = message
    if (runtime.statusTimer !== null) window.clearTimeout(runtime.statusTimer)
    runtime.statusTimer = window.setTimeout(() => { runtime.status.textContent = "" }, 1500)
  }
  runtime.copy = async (value, message = "Copied") => {
    const text=String(value || "");if(!text)return
    try {
      if(!navigator.clipboard?.writeText)throw new Error("Clipboard unavailable")
      await navigator.clipboard.writeText(text);runtime.showStatus(message)
    } catch (_) {
      const helper=document.createElement("textarea");helper.value=text;helper.setAttribute("readonly","");helper.style.cssText="position:fixed;left:-9999px;top:0;opacity:0";runtime.root.appendChild(helper);helper.select()
      const copied=document.execCommand("copy");helper.remove();runtime.showStatus(copied?message:"Select the text and copy it manually")
    }
  }
  runtime.selectedText = (element = null) => {
    const selections=[]
    const addSelection=selection=>{if(selection&&!selections.includes(selection))selections.push(selection)}
    try{addSelection(window.getSelection?.())}catch(_){}
    try{addSelection(document.getSelection?.())}catch(_){}
    try{addSelection(runtime.root.getRootNode()?.getSelection?.())}catch(_){}
    for(const selection of selections){
      if(selection.isCollapsed)continue
      if(element && (!element.contains(selection.anchorNode) || !element.contains(selection.focusNode)))continue
      const value=String(selection.toString()||"")
      if(value.trim())return value
    }
    return ""
  }
  runtime.selectionWithin = element => Boolean(element && runtime.selectedText(element))
  runtime.bookFor = ref => {
    const book = runtime.bookTools
    return ref && book?.work_id && book.work_id === ref.work_id && !ref.scope && !runtime.lineageContext ? book : null
  }
  runtime.versionsFor = ref => {
    const book = runtime.bookFor(ref)
    if (!book || !ref.unit_id) return null
    return ref.kind === "passage" ? book.sources?.[ref.unit_id] : book.sheets?.[ref.unit_id]
  }
  runtime.renderVersions = versions => {
    const fields = [
      [runtime.versionBuild, runtime.versionBuildLabel, versions.builds, runtime.bookTools.work_id, "work_id"],
      [runtime.versionLanguage, runtime.versionLanguageLabel, versions.languages, versions.selected_id, "id"],
    ]
    for (const [select, label, choices, picked, key] of fields) {
      label.hidden = !choices?.length
      if (label.hidden) continue
      select.replaceChildren(...choices.map(choice => {
        const option = document.createElement("option")
        option.value = choice[key]
        option.textContent = choice.label
        option.disabled = choice.available === false
        return option
      }))
      select.value = picked
    }
  }
  runtime.showTools = screen => {
    if (runtime.readOnly) return
    const ref = runtime.selected
    if (ref?.kind !== "axiom" && !ref?.bookmark_available && !runtime.sheetContext && !runtime.routeDownload?.url
        && !runtime.bookFor(ref)?.rerun && !runtime.versionsFor(ref)) return
    runtime.open = true
    runtime.surface = "tools"
    runtime.toolScreen = screen || "home"
    runtime.render()
  }
  runtime.showEdition = () => {if(!runtime.edition)return;runtime.open=true;runtime.surface="edition";runtime.toolScreen="home";runtime.render()}
  runtime.showRead = () => {runtime.surface="read";runtime.toolScreen="home";runtime.render()}
  runtime.emit = (type,payload={}) => {
    if (!runtime.selected?.id) return
    const nonce = `${Date.now()}-${Math.random()}`
    runtime.setTriggerValue("action",{type,id:runtime.selected.id,scope:runtime.selected.scope||"",nonce,...payload})
    return nonce
  }
  runtime.emitAfterDraftSaved = (type, payload, {opensDrawer = false} = {}) => {
    const ref = runtime.selected
    if (!ref) return
    const key = keyFor(ref.kind, ref.id, ref.scope)
    const resume = () => {
      const active = INSTANCES.get(parentElement)
      const selected = active?.selected
      if (!selected || keyFor(selected.kind, selected.id, selected.scope) !== key) return
      const nonce = active.emit(type, {kind:selected.kind, ...payload})
      if (opensDrawer) active.writeBesidePending = {nonce, key, surface:active.surface}
    }
    if (window.dispatchEvent(new CustomEvent("care-workspace-before-navigation", {cancelable:true, detail:{resume}}))) resume()
  }
  runtime.loadDraftUses = (retry = false) => {
    const ref = runtime.selected
    if (!ref?.writing_uses_available) return
    const key = keyFor(ref.kind, ref.id, ref.scope)
    if (!retry && (Array.isArray(ref.writing_uses) || ref.writing_uses_error || runtime.draftUsesRequestKey === key)) return
    runtime.draftUsesRequestKey = key
    runtime.emit("studio_load_writing_uses", {kind: ref.kind})
  }
  runtime.onDraftUsesTab = () => {
    if (!runtime.selected?.writing_uses_available) return
    runtime.open = true
    runtime.surface = "writing_uses"
    runtime.render()
    runtime.loadDraftUses()
  }
  runtime.onDraftUsesRetry = () => runtime.loadDraftUses(true)
  runtime.onDraftUseOpen = event => {
    const button = event.target.closest("[data-draft-use-id]")
    const useId = button?.dataset.draftUseId
    if (!useId) return
    const opensDrawer = button.dataset.draftUseMode === "beside"
    runtime.emitAfterDraftSaved(opensDrawer ? "studio_open_writing_beside" : "studio_open_writing_use", {use_id:useId}, {opensDrawer})
  }
  runtime.onWriteBesideReady = event => {
    const pending = runtime.writeBesidePending
    if (!pending || pending.nonce !== event.detail?.nonce) return
    runtime.writeBesidePending = null
    const ref = runtime.selected
    if (!runtime.open || !ref || keyFor(ref.kind, ref.id, ref.scope) !== pending.key) return
    runtime.writeBesideReturn = {key:pending.key, surface:pending.surface, nonce:pending.nonce}
    runtime.onClose()
  }
  runtime.resumeWriteBesideReference = (consume = true) => {
    const remembered = runtime.writeBesideReturn
    const ref = remembered && runtime.registry.get(remembered.key)
    if (consume) runtime.writeBesideReturn = null
    if (!ref) return false
    runtime.previewSource = null
    const showUses = remembered.surface === "writing_uses" && ref.writing_uses_available
    runtime.select(ref, {open:true, surface:showUses ? "writing_uses" : "read"})
    if (showUses) runtime.loadDraftUses()
    return true
  }
  runtime.onWriteBesideReturn = event => {
    if (runtime.comparison && runtime.writeBesideReturn?.nonce === event.detail?.nonce &&
        runtime.resumeWriteBesideReference(false)) event.preventDefault()
  }
  runtime.onAnnotationInput = () => {
    if (!runtime.annotationKey) return
    runtime.annotationDrafts.set(runtime.annotationKey, {
      type: runtime.annotationType.value, useId: runtime.annotationUse.value, text: runtime.annotationText.value,
    })
    if (runtime.annotationDrafts.size > 12) runtime.annotationDrafts.delete(runtime.annotationDrafts.keys().next().value)
  }
  runtime.onAnnotationSubmit = event => {
    event.preventDefault()
    const key = runtime.annotationKey
    if (!key || runtime.annotationPending?.key === key) return
    const text = runtime.annotationText.value.trim()
    if (!text) {
      runtime.annotationStatus.textContent = "Write a note first."
      return
    }
    runtime.onAnnotationInput()
    const nonce = runtime.emit("studio_add_writing_annotation", {
      annotation_type: runtime.annotationType.value, text, use_id: runtime.annotationUse.value,
    })
    if (nonce) {
      runtime.annotationPending = {key, nonce}
      runtime.render()
    }
  }
  runtime.canRestoreStudio = () => {
    const ref = runtime.selected
    return Boolean(runtime.studioReturnKey && ref?.writing_uses_available && keyFor(ref.kind, ref.id, ref.scope) === runtime.studioReturnKey)
  }
  runtime.onLauncher = () => {
    if (!runtime.open && runtime.resumeWriteBesideReference()) return
    if (!runtime.open && runtime.canRestoreStudio()) {
      runtime.studioReturnKey = ""
      runtime.render()
      runtime.emit("studio_restore_writing", {kind: runtime.selected?.kind})
      return
    }
    runtime.writeBesidePending = null
    runtime.previewSource=null;runtime.open = !runtime.open
    if(runtime.open&&!runtime.selected&&runtime.comparison)runtime.surface="comparison"
    runtime.render()
    if (runtime.open) runtime.close.focus?.({preventScroll:true})
  }
  runtime.setTextScale = delta => {
    const next=Math.max(0,Math.min(TEXT_SCALES.length-1,runtime.textScaleIndex+delta))
    if(next===runtime.textScaleIndex)return
    runtime.textScaleIndex=next
    try { referenceViewerStorage(root,'sessionStorage').setItem(TEXT_SIZE_KEY,String(next)) } catch (_) {}
    runtime.render();runtime.showStatus(delta<0?"Viewer text made smaller":"Viewer text made larger")
  }
  runtime.onTextSmaller = () => runtime.setTextScale(-1)
  runtime.onTextLarger = () => runtime.setTextScale(1)
  runtime.onClose = event => {
    runtime.writeBesidePending=null;runtime.previewSource=null;runtime.open=false;runtime.surface="read";runtime.toolScreen="home";runtime.render()
    if (event?.currentTarget === runtime.close || event?.type === "keydown" && runtime.panel.contains(event.target)) runtime.launcher.focus?.({preventScroll:true})
  }
  runtime.onCompareRouteOpen = () => {if (runtime.comparison && runtime.open) runtime.onClose()}
  runtime.onClear = () => { runtime.selected = null;runtime.surface="read";runtime.toolScreen="home";runtime.open = true;runtime.render() }
  runtime.onPrevious = () => runtime.move(-1)
  runtime.onNext = () => runtime.move(1)
  runtime.onHistoryClear = () => { try { referenceViewerStorage(root,'sessionStorage').removeItem(runtime.historyKey || HISTORY_KEY) } catch (_) {};runtime.renderHistory() }
  runtime.onCopyText = () => {
    const ref = runtime.selected
    if (!ref) return
    runtime.copy(ref.original_text && runtime.originalId === keyFor(ref.kind, ref.id, ref.scope)
      ? ref.original_text : ref.reading_text ?? ref.text)
  }
  runtime.onOriginal = () => {
    const ref = runtime.selected
    if (!(runtime.lineageContext || runtime.comparison) || !ref?.original_text) return
    const key = keyFor(ref.kind, ref.id, ref.scope)
    runtime.originalId = runtime.originalId === key ? "" : key
    runtime.options.open = false
    runtime.render()
    runtime.text.focus({preventScroll:true})
  }
  runtime.onCopyId = async () => {
    const reference=runtime.selected
    if(await runtime.copyStudioReference?.(reference)){runtime.showStatus("Copied CARE reference");return}
    runtime.copy(reference?.id, "Copied CARE ID")
  }
  runtime.onCopyReading = event => runtime.copy(runtime.selected?.[event.currentTarget.dataset.copyReading], "Copied reading link")
  runtime.onCopyCitation = () => runtime.copy(runtime.selected?.citation, "Copied full reference")
  runtime.onCopyShortCitation = () => runtime.copy(runtime.selected?.citation_short, "Copied short note")
  runtime.onCopyIbidCitation = () => runtime.copy(runtime.selected?.citation_ibid, "Copied Ibid. + CARE ID")
  runtime.onWrite = () => {
    if (runtime.selected?.writing_available) runtime.emitAfterDraftSaved("write_beside_axiom", {}, {opensDrawer:true})
  }
  runtime.onSend = () => {
    if (runtime.selected?.send_available) runtime.emitAfterDraftSaved("send_axiom", {})
  }
  runtime.onReturnToStudio = () => {
    if (!runtime.returnStudio.hidden) runtime.emitAfterDraftSaved("studio_return_to_draft", {})
  }
  runtime.onReadTab=()=>runtime.showRead();runtime.onToolsTab=()=>runtime.showTools("home");runtime.onEditionTab=()=>runtime.showEdition();runtime.onEmptyEdition=()=>runtime.showEdition()
  runtime.onLineageTab=()=>{runtime.surface="lineage";runtime.render();runtime.panel.scrollTop=0}
  runtime.onRoutesTab=()=>{
    const ref = runtime.selected, focus = runtime.comparison?.route?.focus
    if (!runtime.comparison?.routes_enabled || !ref?.scope?.startsWith("compare:")) return
    runtime.surface = "routes"
    runtime.render()
    runtime.panel.scrollTop = 0
    if (!focus || keyFor(focus.kind, focus.id, focus.scope) !== keyFor(ref.kind, ref.id, ref.scope)) {
      runtime.emit("compare_route_focus", {kind:ref.kind})
    }
  }
  runtime.onCompareTab=()=>{if(!runtime.comparison)return;runtime.surface="comparison";runtime.render();runtime.panel.scrollTop=0}
  runtime.onCompareControl=event=>{
    const button=event.target.closest?.("[data-compare-control]")
    if(!runtime.comparison||!button||button.disabled)return
    const {compareControl:control,compareValue:value}=button.dataset
    const {left,right,top,bottom}=button.getBoundingClientRect()
    root.ownerDocument.dispatchEvent(new CustomEvent("care-compare-control",{detail:{control,value,surface:"viewer",anchor:{left,right,top,bottom}}}))
  }
  runtime.onToolRate=()=>runtime.showTools("rate");runtime.onToolQuality=()=>runtime.showTools("quality");runtime.onToolHistory=()=>runtime.showTools("history");runtime.onToolSheet=()=>runtime.showTools("sheet")
  runtime.onToolFavourite=()=>{
    const ref=runtime.selected;if(!ref)return
    if(ref.kind==="passage"){
      if(!ref.bookmark_available)return
      const active=!Boolean(ref.bookmarked);ref.bookmarked=active;runtime.render();runtime.showStatus(active?"Passage saved":"Passage bookmark removed");runtime.emit("source_bookmark",{active});return
    }
    const active=!Boolean(ref.favourite);ref.favourite=active;runtime.render();runtime.showStatus(active?"Saved to favourites":"Removed from favourites");runtime.emit("favourite",{active})
  }
  runtime.onToolCollect=()=>{runtime.showStatus("Added to export collection");runtime.emit("collect")}
  runtime.onToolFamily=()=>!runtime.routesTab.hidden?runtime.onRoutesTab():runtime.studioMode?runtime.emit("studio_open_reference"):runtime.emit("open_lineage")
  runtime.openLineageLibrary=()=>{
    if (!runtime.lineageContext?.live || !runtime.selected) return
    window.dispatchEvent(new CustomEvent("care-lineage-open-library",{detail:{
      scope:runtime.lineageContext.scope,id:runtime.selected.id,
    }}))
    runtime.onClose()
  }
  runtime.openLibraryBeside = route => {
    if (runtime.studioEmbed || !route?.view) return false
    const accepted = !root.ownerDocument.dispatchEvent(new CustomEvent("care:open-reference-library-beside", {
      cancelable:true, detail:{route, title:runtime.selected?.metadata?.[1] || "CARE Library"},
    }))
    if (accepted) runtime.onClose()
    return accepted
  }
  runtime.onOpenReference=event=>{
    if (runtime.lineageContext) {event.preventDefault();runtime.openLineageLibrary();return}
    if(!runtime.studioMode||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return
    if (!runtime.routesTab.hidden) {event.preventDefault();runtime.onRoutesTab();return}
    if (runtime.selected?.kind === "passage") {
      const route = runtime.selected.studio_route
      if (runtime.openLibraryBeside(route)) {event.preventDefault();return}
      if (route?.view === "field" && !route.work) return
    }
    event.preventDefault()
    runtime.emit("studio_open_reference")
  }
  runtime.onOpenSheet=event=>{
    if(!runtime.studioMode||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return
    const route = runtime.selected?.studio_sheet_route
    if (runtime.openLibraryBeside(route)) {event.preventDefault();return}
    if (route?.view === "field" && !route.work) return
    event.preventDefault();runtime.emit("studio_open_sheet")
  }
  runtime.panePinEvent = (type,paneId) => window.dispatchEvent(new CustomEvent(type, {
    cancelable:true, detail:{eventScope:runtime.eventScope||"",...(paneId?{paneId}:{})},
  }))
  runtime.onPanePin = event => {
    const choice = event.target?.closest?.("[data-crv-pin-pane]")
    if (!choice || !runtime.panePinList.contains(choice)) return
    runtime.panePins.open = false
    runtime.panePinTrigger.focus({preventScroll:true})
    runtime.panePinEvent("care:toggle-source-pin",choice.dataset.crvPinPane)
  }
  runtime.onPanePinState = event => {
    const state = event.detail
    if (!runtime.studioMode || runtime.lineageContext || (state?.eventScope || "") !== (runtime.eventScope || "")) return
    const panes = state?.available && Array.isArray(state.panes) ? state.panes.filter(pane => typeof pane?.id === "string" && pane.id && typeof pane.title === "string" && pane.title) : []
    runtime.panePins.hidden = !panes.length
    if (!panes.length) runtime.panePins.open = false
    runtime.panePins.classList.toggle("has-pins",panes.some(pane => pane.pinned))
    const doc = root.ownerDocument
    runtime.panePinList.replaceChildren(...panes.map(pane => {
      const choice = doc.createElement("button"), dot = doc.createElement("span"), name = doc.createElement("span"), side = doc.createElement("span")
      choice.type = "button"
      choice.className = "crv-pane-pin-choice"
      choice.dataset.crvPinPane = pane.id
      choice.setAttribute("aria-pressed",String(Boolean(pane.pinned)))
      choice.style.setProperty("--crv-pin-accent",/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(pane.accent) ? pane.accent : "var(--crv-accent)")
      dot.className = "crv-pane-pin-dot"
      dot.setAttribute("aria-hidden","true")
      name.className = "crv-pane-pin-name"
      name.textContent = pane.title
      side.className = "crv-pane-pin-side"
      side.textContent = pane.pinned ? (pane.side === "end" ? "Right" : "Left") : ""
      side.setAttribute("aria-hidden","true")
      if (pane.pinned) choice.setAttribute("aria-description",`Pinned on the ${side.textContent.toLowerCase()}`)
      choice.append(dot,name,side)
      return choice
    }))
  }
  runtime.onToolRevealSheet=()=>{runtime.showStatus("Opening the original CARE sheet in Finder");runtime.emit("sheet_reveal")}
  runtime.onToolVersions = () => {
    if (!runtime.versionsFor(runtime.selected)) return
    runtime.showTools("versions")
    const control = runtime.versionBuildLabel.hidden ? runtime.versionLanguage : runtime.versionBuild
    control.focus?.()
  }
  runtime.onToolRerun = () => {
    if (runtime.bookFor(runtime.selected)?.rerun) runtime.emit("book_rerun", {kind:runtime.selected.kind})
  }
  runtime.onVersionBuild = () => {
    const picked = runtime.versionBuild.value
    if (runtime.versionsFor(runtime.selected)?.builds?.some(row => row.work_id === picked && row.available)
        && picked !== runtime.bookTools.work_id) runtime.emit("book_version", {kind:"viewer_build", work_id:picked})
  }
  runtime.onVersionLanguage = () => {
    const versions = runtime.versionsFor(runtime.selected)
    const picked = runtime.versionLanguage.value
    if (versions?.languages?.some(row => row.id === picked && row.available) && picked !== versions.selected_id) {
      runtime.emit("book_version", {kind:runtime.selected.kind === "passage" ? "source" : "sheet", variant_id:picked})
    }
  }
  runtime.onToolBack=()=>runtime.showTools("home")
  runtime.onStars=event=>{const button=event.target.closest("[data-score]");if(!button)return;const score=Number(button.dataset.score);runtime.selected.rating=score;runtime.render();runtime.showStatus(`${score} star${score===1?"":"s"} saved`);runtime.emit("rate",{score})}
  runtime.onQuality=event=>{const button=event.target.closest("[data-rank]");if(!button)return;const rank=String(button.dataset.rank||"");runtime.selected.quality=rank;runtime.render();runtime.showStatus(`${rank.replace(/^./,value=>value.toUpperCase())} mark saved`);runtime.emit("quality",{rank})}
  runtime.onSheetMode=event=>{const button=event.target.closest("[data-sheet-mode]");if(!button||!runtime.sheetContext)return;const value=String(button.dataset.sheetMode||"");runtime.sheetContext.mode=value;runtime.render();runtime.showStatus(`${value} selected`);runtime.emit("sheet_view",{value,sheet_id:runtime.sheetContext.unit_id||""})}
  runtime.onSheetTraces=()=>{if(!runtime.sheetContext)return;const active=!Boolean(runtime.sheetContext.show_traces);runtime.sheetContext.show_traces=active;runtime.render();runtime.showStatus(active?"Source traces shown":"Source traces hidden");runtime.emit("sheet_traces",{active,sheet_id:runtime.sheetContext.unit_id||""})}
  runtime.onSheetCollect=()=>{if(!runtime.sheetContext)return;runtime.showStatus("Full CARE sheet added");runtime.emit("sheet_collect",{sheet_id:runtime.sheetContext.unit_id||""})}
  runtime.onSheetExport=()=>{if(!runtime.sheetContext)return;runtime.emit("sheet_export",{sheet_id:runtime.sheetContext.unit_id||""})}
  runtime.onEditionPrepare=()=>{if(!runtime.edition)return;runtime.editionPrepare.disabled=true;runtime.editionPrepare.textContent="Preparing the complete edition…";runtime.editionStatus.textContent="Binding every finding, quotation, and cited axiom…";runtime.setTriggerValue("action",{type:"edition_prepare",id:runtime.edition.signature||"edition",nonce:`${Date.now()}-${Math.random()}`})}
  runtime.onReferencePreview=event=>{
    if(runtime.eventScope&&event.detail?.event_scope!==runtime.eventScope)return;
const detail=event.detail||{},ref=runtime.registry.get(keyFor(detail.kind,detail.id,detail.scope));if(!ref)return;runtime.previewSource=detail.source||null;const selected=runtime.selected&&keyFor(runtime.selected.kind,runtime.selected.id,runtime.selected.scope)===keyFor(ref.kind,ref.id,ref.scope);runtime.select(ref,{open:true,remember:!selected})}
  runtime.onReferenceDismissPreview=event=>{
    if(runtime.eventScope&&event.detail?.event_scope!==runtime.eventScope)return;
if(!runtime.previewSource||event.detail?.source!==runtime.previewSource)return;runtime.previewSource=null;runtime.open=false;runtime.render()}
  runtime.onLineageCommand = event => {
    const {scope, act, id} = event.detail || {}
    if (!runtime.lineageContext || scope !== runtime.lineageContext.scope) return
    if (act === "close" || act === "toggle" && runtime.open) {runtime.onClose();return}
    const ref = id ? runtime.registry.get(keyFor("axiom",id)) : runtime.selected || runtime.sequence[0]
    if (ref) {
      runtime.select(ref,{open:true,remember:false})
      runtime.close.focus?.({preventScroll:true})
    }
  }
  runtime.onReferenceSelect = event => {
    if(runtime.eventScope&&event.detail?.event_scope!==runtime.eventScope)return;

    const detail = event.detail || {}
    const ref = runtime.registry.get(keyFor(detail.kind, detail.id, detail.scope))
    if (!ref) return
    const selected = runtime.selected && keyFor(runtime.selected.kind, runtime.selected.id, runtime.selected.scope) === keyFor(ref.kind, ref.id, ref.scope)
    const showUses = detail.open === true && detail.surface === "writing_uses" && ref.writing_uses_available
    const showLineage = detail.open === true && detail.surface === "lineage" && ref.lineage_eligible
    const showRoutes = detail.open === true && detail.surface === "routes" && runtime.comparison?.routes_enabled
    runtime.select(ref, {open:detail.open === true || runtime.open, remember:!selected, surface:showRoutes ? "routes" : showLineage ? "lineage" : showUses ? "writing_uses" : "read"})
    if (showLineage && !runtime.lineageTab.hidden) {runtime.panel.scrollTop=0;runtime.lineageTab.focus({preventScroll:true})}
    if (showUses) runtime.loadDraftUses()
    if(runtime.eventScope)runtime.setTriggerValue("action",{type:"preview_select",id:ref.id,scope:ref.scope||""})
    event.preventDefault?.()
  }
  runtime.onReferenceClearSelection=event=>{
    if(runtime.eventScope&&event.detail?.event_scope!==runtime.eventScope)return;
const detail=event.detail||{},selected=runtime.selected;if(!selected||keyFor(selected.kind,selected.id,selected.scope)!==keyFor(detail.kind,detail.id,detail.scope))return;runtime.selected=null;runtime.previewSource=null;runtime.surface="read";runtime.toolScreen="home";runtime.render()}
  runtime.onPaneFocus = event => {
    if(runtime.eventRoot&&!event.composedPath?.().includes(runtime.eventRoot))return;

    if(!runtime.studioMode)return
    const path=typeof event.composedPath==="function"?event.composedPath():[event.target]
    const pane=path.find(node=>node instanceof Element&&node.matches('.desk-window[data-layer],.field-pane[data-pane]'))
    if(!pane)return
    const field=pane.matches('.field-pane'),style=pane.ownerDocument.defaultView.getComputedStyle(pane)
    const accent=style.getPropertyValue(field?'--color':'--pane-accent').trim()
    if(!/^#[0-9a-f]{3,8}$/i.test(accent)&&!/^rgba?\([\d.,%\s]+\)$/i.test(accent)&&!/^hsla?\([\d.,%\s]+\)$/i.test(accent))return
    runtime.paneAccent=accent;runtime.root.style.setProperty('--crv-accent',accent)
  }
  runtime.onDocumentClick = event => {
    for (const disclosure of [runtime.options,runtime.panePins]) {
      if (disclosure?.open && !event.composedPath?.().includes(disclosure) && !disclosure.contains(event.target)) disclosure.open = false
    }
    if (runtime.lineageContext) return
    if(runtime.eventRoot&&!event.composedPath?.().includes(runtime.eventRoot))return;

    if(dismissMobileViewerOutside(runtime,event))return
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (event.target instanceof Element && event.target.closest("a[data-care-reference-direct]")) return
    const bookmark = event.target instanceof Element ? event.target.closest("[data-care-reference-bookmark][data-care-reference-kind][data-care-reference-id]") : null
    if (bookmark && !root.contains(bookmark)) {
      const bookmarkRef=runtime.registry.get(elementKey(bookmark))
      if (!bookmarkRef) return
      event.preventDefault();event.stopPropagation();const active=!Boolean(bookmarkRef.favourite);bookmarkRef.favourite=active;runtime.selected=bookmarkRef;runtime.render();runtime.showStatus(active?"Saved to favourites":"Removed from favourites");runtime.emit("favourite",{active});return
    }
    const target = event.target instanceof Element ? event.target.closest("[data-care-reference-kind][data-care-reference-id]") : null
    if (!target || root.contains(target)) return
    if(target.matches(".care-axiom") && runtime.selectionWithin(target))return
    const key = elementKey(target)
    const ref = runtime.registry.get(key)
    if (!ref) return
    const selected = runtime.selected && keyFor(runtime.selected.kind, runtime.selected.id, runtime.selected.scope) === key
    const directLink=event.target instanceof Element ? event.target.closest("a[data-care-reference-kind][data-care-reference-id]") : null
    if (runtime.readOnly && runtime.open && selected && target.hasAttribute("data-care-reference-open")) {
      event.preventDefault(); event.stopPropagation()
      runtime.emit(ref.kind === "passage" ? "studio_open_reference" : "studio_open_sheet")
      return
    }
    event.preventDefault(); event.stopPropagation(); runtime.select(ref,{open:directLink?true:runtime.open||target.hasAttribute("data-care-reference-open"),remember:!selected})
  }
  runtime.eventComesFromEditable = event => {
    const path=typeof event.composedPath==="function"?event.composedPath():[event.target]
    return path.some(node=>node instanceof HTMLElement&&(node.matches("input,textarea,select")||node.isContentEditable))
  }
  runtime.onDocumentKeydown = event => {
    if (runtime.lineageContext && (!runtime.open || !event.composedPath().includes(root))) return
    if(runtime.eventRoot&&!event.composedPath?.().includes(runtime.eventRoot))return;

    // The ordinary CARE sheet owns its selection controls. These attributes
    // are absent inside Routes, whose viewer shortcuts remain unchanged.
    const path=typeof event.composedPath==="function"?event.composedPath():[event.target]
    if(path.some(node=>node instanceof HTMLElement&&node.matches('[role="dialog"],[data-writing-studio],[data-reading-map]')))return
    if(path.some(node=>node instanceof HTMLElement&&(node.matches("[data-reading-sheet]")||node.matches('[data-pane="original"]'))))return
    if(runtime.eventComesFromEditable(event))return
    const origin=event.composedPath?.()[0]||event.target
    const target=origin instanceof Element?origin:null
    const key=String(event.key||"").toLowerCase()
    const command=event.metaKey||event.ctrlKey
    // Native copy handles the current text selection without a notification.
    if(command&&key==="c"&&!event.altKey)return
    if (event.defaultPrevented || command || event.altKey || event.shiftKey) return
    const disclosure = runtime.panePins?.open ? runtime.panePins : runtime.options?.open ? runtime.options : null
    if (key === "escape" && disclosure) {
      event.preventDefault()
      disclosure.open = false
      disclosure.querySelector("summary")?.focus({preventScroll:true})
      return
    }
    if (path.includes(runtime.panePins)) return
    if (runtime.conversation?.keydown(key, path)) {event.preventDefault();return}
    if (key.startsWith("arrow")&&!runtime.selected) return
    if (key==="arrowdown") {event.preventDefault();if(!runtime.moveSpatial("down"))runtime.move(1);return}
    if (key==="arrowup") {event.preventDefault();if(!runtime.moveSpatial("up"))runtime.move(-1);return}
    if (key==="arrowleft") {if(runtime.moveSpatial("left"))event.preventDefault();return}
    if (key==="arrowright") {if(runtime.moveSpatial("right"))event.preventDefault();return}
    if (key==="j") {event.preventDefault();if(!runtime.moveLineageOrder(1))runtime.move(1);return}
    if (key==="k") {event.preventDefault();if(!runtime.moveLineageOrder(-1))runtime.move(-1);return}
    if (key==="escape"&&runtime.open) {event.preventDefault();if(runtime.surface==="tools"&&runtime.toolScreen!=="home")runtime.showTools("home");else if(["tools","writing_uses","lineage","routes"].includes(runtime.surface)||runtime.surface==="comparison"&&runtime.selected)runtime.showRead();else runtime.onClose(event);return}
    if (key==="enter"&&path.some(node=>node instanceof HTMLElement&&node.matches(".crv-draft-uses-tab,.crv-draft-uses-retry,.crv-workspace-uses,[data-draft-use-id],.crv-annotation-save,.crv-annotation-composer summary"))) return
    if (key==="enter"&&target?.closest("button,a")) return
    if (key==="enter"&&runtime.selected) {
      event.preventDefault()
      if (!runtime.open) {runtime.open=true;runtime.render()}
      else if (runtime.lineageContext) runtime.openLineageLibrary()
      else if (runtime.comparison?.routes_enabled && !runtime.routesTab.hidden && !runtime.readOnly) runtime.onRoutesTab()
      else if (runtime.studioMode) runtime.emit(runtime.readOnly&&runtime.selected.kind==="axiom"?"studio_open_sheet":"studio_open_reference")
      else window.location.assign(runtime.selected.destination||"/")
      return
    }
    if (key==="t"&&!runtime.readOnly&&!runtime.lineageContext&&(runtime.selected?.kind==="axiom"||runtime.selected?.bookmark_available)) {event.preventDefault();if(runtime.surface==="tools")runtime.showRead();else runtime.showTools("home");return}
  }
  runtime.onDocumentCopy = event => {
    if(runtime.eventRoot&&!event.composedPath?.().includes(runtime.eventRoot))return;

    if(event.defaultPrevented || event.composedPath().some(node=>node instanceof HTMLElement&&node.matches('[role="dialog"]')))return
    const scopedCopy = runtime.studioEmbed || runtime.copyStudioReference
    if (scopedCopy && runtime.eventComesFromEditable(event)) return
    // The embedded desk owns copies from its reading panes and the browser
    // owns selections spanning multiple references.
    const value=runtime.selectedText(scopedCopy ? runtime.text : null)
    if(!value)return
    if(event.clipboardData){event.clipboardData.setData("text/plain",value);event.preventDefault();return}
    if(navigator.clipboard?.writeText){navigator.clipboard.writeText(value).catch(()=>{});event.preventDefault()}
  }
  runtime.launcher.addEventListener("click", runtime.onLauncher); runtime.close.addEventListener("click", runtime.onClose); runtime.returnStudio.addEventListener("click", runtime.onReturnToStudio)
  runtime.textSmaller.addEventListener("click",runtime.onTextSmaller);runtime.textLarger.addEventListener("click",runtime.onTextLarger)
  runtime.previous.addEventListener("click",runtime.onPrevious);runtime.next.addEventListener("click",runtime.onNext)
  runtime.clear.addEventListener("click", runtime.onClear); runtime.copyId.addEventListener("click", runtime.onCopyId); runtime.copyText.addEventListener("click", runtime.onCopyText)
  runtime.original.addEventListener("click",runtime.onOriginal)
  for (const link of runtime.readingLinks) link.addEventListener("click", runtime.onCopyReading)
  runtime.cleanSource.addEventListener("click",runtime.onCleanSource)
  runtime.openLink.addEventListener("click",runtime.onOpenReference);runtime.sheetLink.addEventListener("click",runtime.onOpenSheet)
  runtime.panePinList.addEventListener("click",runtime.onPanePin)
  window.addEventListener("care:source-pin-state",runtime.onPanePinState)
  runtime.copyCitation.addEventListener("click", runtime.onCopyCitation)
  runtime.copyShortCitation.addEventListener("click", runtime.onCopyShortCitation)
  runtime.copyIbidCitation.addEventListener("click", runtime.onCopyIbidCitation)
  runtime.write.addEventListener("click", runtime.onWrite)
  runtime.send.addEventListener("click", runtime.onSend)
  runtime.draftUsesTab.addEventListener("click", runtime.onDraftUsesTab)
  runtime.lineageTab.addEventListener("click", runtime.onLineageTab)
  runtime.compareTab?.addEventListener("click",runtime.onCompareTab)
  runtime.routesTab.addEventListener("click",runtime.onRoutesTab)
  runtime.compareSurface?.addEventListener("click",runtime.onCompareControl)
  runtime.openLineage.addEventListener("click", runtime.onOpenLineage)
  window.addEventListener("care-reader-lineage-refresh",runtime.onReaderLineageRefresh)
  runtime.draftUsesRetry.addEventListener("click", runtime.onDraftUsesRetry)
  runtime.draftUsesList.addEventListener("click", runtime.onDraftUseOpen)
  runtime.annotationForm.addEventListener("input", runtime.onAnnotationInput)
  runtime.annotationForm.addEventListener("submit", runtime.onAnnotationSubmit)
  runtime.readTab.addEventListener("click",runtime.onReadTab);runtime.toolsTab.addEventListener("click",runtime.onToolsTab);runtime.editionTab.addEventListener("click",runtime.onEditionTab);runtime.emptyEdition.addEventListener("click",runtime.onEmptyEdition);runtime.editionPrepare.addEventListener("click",runtime.onEditionPrepare)
  runtime.toolRate.addEventListener("click",runtime.onToolRate);runtime.toolQuality.addEventListener("click",runtime.onToolQuality);runtime.toolHistory.addEventListener("click",runtime.onToolHistory);runtime.toolSheet.addEventListener("click",runtime.onToolSheet)
  runtime.toolVersions.addEventListener("click",runtime.onToolVersions);runtime.toolRerun.addEventListener("click",runtime.onToolRerun)
  runtime.versionBuild.addEventListener("change",runtime.onVersionBuild);runtime.versionLanguage.addEventListener("change",runtime.onVersionLanguage)
  runtime.toolFavourite.addEventListener("click",runtime.onToolFavourite);runtime.toolCollect.addEventListener("click",runtime.onToolCollect);runtime.toolFamily.addEventListener("click",runtime.onToolFamily);runtime.toolRevealSheet.addEventListener("click",runtime.onToolRevealSheet);runtime.toolBacks.forEach(button=>button.addEventListener("click",runtime.onToolBack))
  runtime.stars.addEventListener("click",runtime.onStars);runtime.qualityScreen.addEventListener("click",runtime.onQuality);runtime.historyClear.addEventListener("click",runtime.onHistoryClear)
  runtime.sheetScreen.addEventListener("click",runtime.onSheetMode);runtime.sheetTraces.addEventListener("click",runtime.onSheetTraces);runtime.sheetCollect.addEventListener("click",runtime.onSheetCollect);runtime.sheetExport.addEventListener("click",runtime.onSheetExport)
  document.addEventListener("pointerdown",runtime.onPaneFocus,true)
  document.addEventListener("focusin",runtime.onPaneFocus,true)
  document.addEventListener("click", runtime.onDocumentClick, true)
  document.addEventListener("keydown",runtime.onDocumentKeydown,true)
  document.addEventListener("copy",runtime.onDocumentCopy,true)
  window.addEventListener("care-reference-preview",runtime.onReferencePreview)
  window.addEventListener("care-reference-dismiss-preview",runtime.onReferenceDismissPreview)
  window.addEventListener("care-compare-route-open",runtime.onCompareRouteOpen)
  window.addEventListener("care-reference-select",runtime.onReferenceSelect)
  window.addEventListener("care-lineage-axiom-command",runtime.onLineageCommand)
  window.addEventListener("care-reference-clear-selection",runtime.onReferenceClearSelection)
  window.addEventListener("care-write-beside-ready",runtime.onWriteBesideReady)
  window.addEventListener("care:write-beside-return-to-axiom",runtime.onWriteBesideReturn)
  Object.assign(runtime,SAVED_VIEWERS.get(parentElement)||{})
  if (typeof setupAxiomConversation === "function") runtime.conversation = setupAxiomConversation(runtime)
  setupViewerVibrantView(runtime)
  INSTANCES.set(parentElement, runtime)
  return runtime
}

function teardown(parentElement, runtime) {
  // The host may return an earlier render's cleanup after its replacement is
  // already live. That cleanup must neither detach new handlers nor save stale state.
  if(runtime.disposed)return
  runtime.disposed=true
  runtime.cleanupVibrantView?.()
  runtime.cleanupToolbar?.()
  runtime.conversation?.destroy()
  SAVED_VIEWERS.set(parentElement,{selected:runtime.selected,defaultKey:runtime.defaultKey,open:runtime.open,openRequest:runtime.openRequest,previewSource:runtime.previewSource,surface:runtime.surface,toolScreen:runtime.toolScreen,textScaleIndex:runtime.textScaleIndex,paneAccent:runtime.paneAccent,draftUsesRequestKey:runtime.draftUsesRequestKey,annotationDrafts:runtime.annotationDrafts,annotationPending:runtime.annotationPending,annotationResult:runtime.annotationResult,writeBesidePending:runtime.writeBesidePending,writeBesideReturn:runtime.writeBesideReturn,lineageScope:runtime.lineageContext?.scope,originalId:runtime.originalId,conversationDrafts:runtime.conversation?.drafts,compareRouteKey:runtime.compareRouteKey,compareRouteReader:runtime.compareRouteReader})
  runtime.renderLineageFlow(null)
  runtime.markSpatial(null)
  runtime.launcher.removeEventListener("click", runtime.onLauncher); runtime.close.removeEventListener("click", runtime.onClose); runtime.returnStudio.removeEventListener("click", runtime.onReturnToStudio)
  runtime.textSmaller.removeEventListener("click",runtime.onTextSmaller);runtime.textLarger.removeEventListener("click",runtime.onTextLarger)
  runtime.previous.removeEventListener("click",runtime.onPrevious);runtime.next.removeEventListener("click",runtime.onNext)
  runtime.clear.removeEventListener("click", runtime.onClear); runtime.copyId.removeEventListener("click", runtime.onCopyId); runtime.copyText.removeEventListener("click", runtime.onCopyText)
  runtime.original.removeEventListener("click",runtime.onOriginal)
  for (const link of runtime.readingLinks) link.removeEventListener("click", runtime.onCopyReading)
  runtime.cleanSource.removeEventListener("click",runtime.onCleanSource)
  runtime.openLink.removeEventListener("click",runtime.onOpenReference);runtime.sheetLink.removeEventListener("click",runtime.onOpenSheet)
  runtime.panePinList.removeEventListener("click",runtime.onPanePin)
  window.removeEventListener("care:source-pin-state",runtime.onPanePinState)
  runtime.copyCitation.removeEventListener("click", runtime.onCopyCitation)
  runtime.copyShortCitation.removeEventListener("click", runtime.onCopyShortCitation)
  runtime.copyIbidCitation.removeEventListener("click", runtime.onCopyIbidCitation)
  runtime.write.removeEventListener("click", runtime.onWrite)
  runtime.send.removeEventListener("click", runtime.onSend)
  runtime.draftUsesTab.removeEventListener("click", runtime.onDraftUsesTab)
  runtime.lineageTab.removeEventListener("click", runtime.onLineageTab)
  runtime.openLineage.removeEventListener("click", runtime.onOpenLineage)
  window.removeEventListener("care-reader-lineage-refresh",runtime.onReaderLineageRefresh)
  runtime.draftUsesRetry.removeEventListener("click", runtime.onDraftUsesRetry)
  runtime.draftUsesList.removeEventListener("click", runtime.onDraftUseOpen)
  runtime.annotationForm.removeEventListener("input", runtime.onAnnotationInput)
  runtime.annotationForm.removeEventListener("submit", runtime.onAnnotationSubmit)
  runtime.readTab.removeEventListener("click",runtime.onReadTab);runtime.toolsTab.removeEventListener("click",runtime.onToolsTab);runtime.editionTab.removeEventListener("click",runtime.onEditionTab);runtime.emptyEdition.removeEventListener("click",runtime.onEmptyEdition);runtime.editionPrepare.removeEventListener("click",runtime.onEditionPrepare)
  runtime.compareTab?.removeEventListener("click",runtime.onCompareTab)
  runtime.routesTab.removeEventListener("click",runtime.onRoutesTab)
  runtime.compareSurface?.removeEventListener("click",runtime.onCompareControl)
  runtime.toolRate.removeEventListener("click",runtime.onToolRate);runtime.toolQuality.removeEventListener("click",runtime.onToolQuality);runtime.toolHistory.removeEventListener("click",runtime.onToolHistory);runtime.toolSheet.removeEventListener("click",runtime.onToolSheet)
  runtime.toolVersions.removeEventListener("click",runtime.onToolVersions);runtime.toolRerun.removeEventListener("click",runtime.onToolRerun)
  runtime.versionBuild.removeEventListener("change",runtime.onVersionBuild);runtime.versionLanguage.removeEventListener("change",runtime.onVersionLanguage)
  runtime.toolFavourite.removeEventListener("click",runtime.onToolFavourite);runtime.toolCollect.removeEventListener("click",runtime.onToolCollect);runtime.toolFamily.removeEventListener("click",runtime.onToolFamily);runtime.toolRevealSheet.removeEventListener("click",runtime.onToolRevealSheet);runtime.toolBacks.forEach(button=>button.removeEventListener("click",runtime.onToolBack))
  runtime.stars.removeEventListener("click",runtime.onStars);runtime.qualityScreen.removeEventListener("click",runtime.onQuality);runtime.historyClear.removeEventListener("click",runtime.onHistoryClear)
  runtime.sheetScreen.removeEventListener("click",runtime.onSheetMode);runtime.sheetTraces.removeEventListener("click",runtime.onSheetTraces);runtime.sheetCollect.removeEventListener("click",runtime.onSheetCollect);runtime.sheetExport.removeEventListener("click",runtime.onSheetExport)
  document.removeEventListener("pointerdown",runtime.onPaneFocus,true)
  document.removeEventListener("focusin",runtime.onPaneFocus,true)
  document.removeEventListener("click", runtime.onDocumentClick, true)
  document.removeEventListener("keydown",runtime.onDocumentKeydown,true)
  document.removeEventListener("copy",runtime.onDocumentCopy,true)
  window.removeEventListener("care-reference-preview",runtime.onReferencePreview)
  window.removeEventListener("care-reference-dismiss-preview",runtime.onReferenceDismissPreview)
  window.removeEventListener("care-compare-route-open",runtime.onCompareRouteOpen)
  window.removeEventListener("care-reference-select",runtime.onReferenceSelect)
  window.removeEventListener("care-lineage-axiom-command",runtime.onLineageCommand)
  window.removeEventListener("care-reference-clear-selection",runtime.onReferenceClearSelection)
  window.removeEventListener("care-write-beside-ready",runtime.onWriteBesideReady)
  window.removeEventListener("care:write-beside-return-to-axiom",runtime.onWriteBesideReturn)
  if (runtime.statusTimer !== null) window.clearTimeout(runtime.statusTimer)
  if(INSTANCES.get(parentElement)===runtime)INSTANCES.delete(parentElement)
}

export default function(component) {
  const { parentElement, data, setTriggerValue } = component
  const root = parentElement.querySelector("[data-care-reference-viewer-root]")
  if (!root) return
  root.dataset.ephemeralWorkspace=String(Boolean(data?.ephemeral_workspace))
  let runtime = INSTANCES.get(parentElement)
  // Dispose before binding this render. A late host cleanup then becomes a
  // no-op, while setup restores the viewer's saved selection and reading state.
  if(runtime)teardown(parentElement,runtime)
  runtime = setup(parentElement, root, setTriggerValue, component.eventRoot, component.eventScope)
  runtime.renderCleanup=()=>teardown(parentElement,runtime)
  runtime.setTriggerValue = setTriggerValue
  runtime.readOnly = Boolean(data?.read_only)
  runtime.comparison = data?.comparison || null
  runtime.studioMode = Boolean(data?.studio_mode)
  runtime.studioEmbed = Boolean(data?.studio_embed)
  runtime.lineageContext = data?.lineage_companion || null
  root.classList.toggle("lineage-companion",Boolean(runtime.lineageContext))
  if (runtime.lineageContext) {
    runtime.eventScope = runtime.lineageContext.scope
    if (runtime.lineageScope !== runtime.eventScope) {runtime.open=false;runtime.surface="read";runtime.originalId=""}
  }
  runtime.copyStudioReference = data?.copy_studio_reference
  runtime.draftUsesBeside = Boolean(data?.draft_uses_beside)
  runtime.studioReturnKey = data?.studio_return?.id ? keyFor(data.studio_return.kind || "axiom", data.studio_return.id, data.studio_return.scope) : ""
  runtime.studioViewerReturnKey = data?.studio_viewer_return?.id ? keyFor(data.studio_viewer_return.kind, data.studio_viewer_return.id, data.studio_viewer_return.scope) : ""
  runtime.routeDownload = data?.route_download||null
  runtime.historyKey = data?.studio_embed ? "care-studio-embedded-reference-history-v1" : runtime.studioMode ? "care-studio-reference-history-v1" : HISTORY_KEY
  root.classList.toggle("inline-launcher", Boolean(data?.inline_launcher))
  if (!data?.inline_launcher) runtime.cleanupToolbar = followCompactToolbar(runtime)
  if(runtime.spatialElement&&!runtime.spatialElement.isConnected)runtime.spatialElement=null
  runtime.sheetContext = data?.sheet_context && typeof data.sheet_context === "object" ? {...data.sheet_context} : null
  runtime.bookTools = data?.book_tools || null
  runtime.edition = data?.edition && typeof data.edition === "object" && Object.keys(data.edition).length ? {...data.edition} : null
  runtime.sequence = Array.isArray(data?.references) ? data.references : []
  runtime.conversationConfig = data?.conversation || null
  runtime.registry = new Map(runtime.sequence.map(ref => [keyFor(ref.kind, ref.id, ref.scope), ref]))
  const defaultKey = keyFor(data?.default_kind, data?.default_id, data?.default_scope)
  const defaultRef = runtime.registry.get(defaultKey)
  if (runtime.lineageContext && !defaultRef) runtime.open = false
  const requestRef = data?.open_id ? runtime.registry.get(keyFor(data.open_kind || "axiom", data.open_id, data.open_scope)) : defaultRef
  const inspectRef = data?.inspect_id ? runtime.registry.get(keyFor(data.inspect_kind, data.inspect_id, data.inspect_scope)) : defaultRef
  // A desk selection changes the viewer once; unrelated reruns preserve its own navigation.
  const defaultChanged = Boolean(data?.follow_default) && runtime.defaultKey !== defaultKey
  runtime.defaultKey = data?.follow_default ? defaultKey : null
  if (defaultChanged || !runtime.selected || !runtime.registry.has(keyFor(runtime.selected.kind, runtime.selected.id, runtime.selected.scope))) {
    runtime.paneAccent=""
    runtime.selected = defaultRef || null
    if (defaultChanged) {runtime.surface="read";runtime.toolScreen="home"}
    if (defaultRef) runtime.remember(defaultRef)
  } else {
    const next=runtime.registry.get(keyFor(runtime.selected.kind, runtime.selected.id, runtime.selected.scope))
    if(next.accent!==runtime.selected.accent||next.layer!==runtime.selected.layer)runtime.paneAccent=""
    runtime.selected=next
  }
  if (data?.open_request && data.open_request !== runtime.openRequest && requestRef) {
    runtime.openRequest = data.open_request
    runtime.writeBesidePending = null
    runtime.writeBesideReturn = null
    runtime.selected = requestRef
    runtime.surface = ["writing_uses","routes"].includes(data.request_surface) ? data.request_surface : "read"; runtime.toolScreen = "home"
    runtime.remember(requestRef)
    runtime.open = true
  }
  if (data?.open_default && inspectRef) {
    runtime.writeBesidePending = null
    runtime.writeBesideReturn = null
    runtime.selected = inspectRef
    runtime.surface = data.open_surface === "writing_uses" ? "writing_uses" : "read"
    runtime.remember(inspectRef)
    runtime.open = true
  }
  if (data?.clean_legacy_query) {
    const url = new URL(window.location.href)
    for (const param of ["inspect_kind", "inspect_id", "inspect_surface", "inspect_scope"]) url.searchParams.delete(param)
    window.history.replaceState(window.history.state, "", url)
  }
  // The drawer can become ready between component cleanups and setup.
  const pending = runtime.writeBesidePending
  const selected = runtime.selected
  const nonce = pending?.nonce
  const readyDrawer = nonce && runtime.open && selected && pending.key === keyFor(selected.kind, selected.id, selected.scope)
    && [...document.querySelectorAll("[data-care-write-beside-ready]:not([data-care-write-beside-closing])")]
      .some(panel => panel.isConnected && !panel.hidden && panel.getAttribute("data-care-write-beside-ready") === nonce)
  if (readyDrawer) runtime.onWriteBesideReady({detail:{nonce}})
  else runtime.render()
  if (data?.open_default && inspectRef && data.open_surface === "challenges") runtime.conversation?.showChallenges()
  const draftHandoff = data?.draft_handoff
  if (data?.studio_embed && draftHandoff?.nonce && draftHandoff.nonce !== lastDraftHandoff && window.parent !== window) {
    const {document, block, reference, nonce} = draftHandoff
    const request = new URL(window.location.href).searchParams.get("care_studio_request")
    lastDraftHandoff = nonce
    window.parent.postMessage({type:"care-study-draft", request, document, block, reference}, window.location.origin)
  }
  if(runtime.surface==="writing_uses")runtime.loadDraftUses()
  if(runtime.studioMode){
    if(runtime.panePinEvent("care:query-source-pin"))runtime.panePins.hidden=true
    window.dispatchEvent(new CustomEvent("care-reference-viewer-ready"))
  }
  return runtime.renderCleanup
}
