// Generated from care_platform/writing_studio_picker.py by tools/export_native_studio_picker.py.
export const pickerMarkup = "<span class=\"studio-mode-hint\" data-mode-hint aria-hidden=\"true\" hidden></span>\n  <section id=\"care-studio-picker-panel\" class=\"studio-picker-panel\" data-picker-panel\n           aria-label=\"CARE Studio books and drafts\" hidden>\n    <header class=\"studio-picker-header\">\n      <div><span data-picker-kicker>CARE STUDIO</span><strong data-picker-title>Open in Studio</strong></div>\n      <button type=\"button\" class=\"studio-picker-new\" data-picker-new>+ New Draft</button>\n      <button type=\"button\" class=\"studio-picker-new\" data-picker-home hidden>Open a copy\u2026</button>\n    </header>\n    <label class=\"studio-picker-search\">\n      <svg aria-hidden=\"true\" viewBox=\"0 0 24 24\"><circle cx=\"10.5\" cy=\"10.5\" r=\"5.5\"/><path d=\"m15 15 4 4\"/></svg>\n      <input type=\"search\" data-picker-search placeholder=\"Find books, drafts or folders\u2026\" aria-label=\"Find books, drafts or folders\" maxlength=\"300\" autocomplete=\"off\">\n    </label>\n    <div class=\"studio-picker-results\" data-picker-results></div>\n  </section>";
const instances = new WeakMap()
const art = {
  folder:'<path d="M3 7h7l2 2h9v10H3z"/>',
  draft:'<path d="M6 3h8l4 4v14H6zm8 0v5h4m-8 5h4m-4 3h4"/>',
  book:'<path d="M7 3h12v18H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm1 0v14m-3 2a2 2 0 0 1 2-2h12m-8-9h5"/>',
  reading:'<path d="M12 6v15M3 5c4-1 7-1 9 1 2-2 5-2 9-1v14c-4-1-7-1-9 2-2-3-5-3-9-2z"/>',
  arrow:'<path d="m9 6 6 6-6 6"/>',
}
function pickerMatches(query, ...values) {
  const text = values.join(' ').toLocaleLowerCase()
  return query.split(/\s+/).every(term => text.includes(term))
}
function folderTrail(id, byId) {
  const path = [], seen = new Set()
  for (let folder = byId.get(id); folder && !seen.has(folder.id); folder = byId.get(folder.parent_id)) {
    seen.add(folder.id)
    path.unshift(folder)
  }
  return path
}
export default function({parentElement, data, setTriggerValue, setStateValue, onPickerOpen, onPickerAction, setPickerController}) {
  const root = parentElement.querySelector('[data-studio-picker]')
  if (!root) return
  const doc = root.ownerDocument, view = doc.defaultView
  const switcher = root.querySelector('[data-mode-switch]')
  const trigger = root.querySelector('[data-picker-trigger]')
  const readerTrigger = root.querySelector('[data-reader-trigger]')
  const hint = root.querySelector('[data-mode-hint]')
  const panel = root.querySelector('[data-picker-panel]')
  const search = root.querySelector('[data-picker-search]')
  const results = root.querySelector('[data-picker-results]')
  const newDraft = root.querySelector('[data-picker-new]')
  const openCopy = root.querySelector('[data-picker-home]')
  const kicker = root.querySelector('[data-picker-kicker]')
  const title = root.querySelector('[data-picker-title]')
  const native = typeof panel.showPopover === 'function'
  if (native && !panel.hasAttribute('popover')) panel.setAttribute('popover', 'manual')
  const nativeHint = typeof hint?.showPopover === 'function'
  if (nativeHint) hint.setAttribute('popover', 'manual')
  let hintTimer
  const hideHint = () => {
    clearTimeout(hintTimer)
    if (!hint || hint.hidden) return
    if (nativeHint && hint.matches(':popover-open')) hint.hidePopover()
    hint.hidden = true
  }
  const showHint = button => {
    hideHint()
    if (!hint || !panel.hidden) return
    hintTimer = setTimeout(() => {
      if (!root.isConnected || !panel.hidden) return
      hint.textContent = button.getAttribute('aria-description')
      hint.hidden = false
      if (nativeHint) hint.showPopover()
      const anchor = button.getBoundingClientRect()
      const width = hint.getBoundingClientRect().width
      const center = (anchor.left + anchor.right - width) / 2
      hint.style.left = `${Math.max(8, Math.min(center, view.innerWidth - width - 8))}px`
      hint.style.top = `${anchor.bottom + 8}px`
    }, 500)
  }
  const state = instances.get(root) || {folder:null, menu:'studio', anchor:trigger}
  instances.set(root, state)
  trigger.toggleAttribute('data-active', Boolean(data.active))
  readerTrigger?.toggleAttribute('data-active', Boolean(data.reader_active))
  if (switcher) {
    for(const [button,key] of [[trigger,'Studio'],[readerTrigger,'Reader']]){
      const text=button?.querySelector('.studio-picker-label')
      if(text && data.toolbar_labels?.[key]){text.textContent=data.toolbar_labels[key];button.setAttribute('aria-label','CARE '+text.textContent)}
    }
    const mode = data.active ? 'studio' : data.reader_active ? 'reader' : ''
    if (mode) switcher.dataset.mode = mode
    else switcher.removeAttribute('data-mode')
    trigger.setAttribute('aria-description', data.reader_book ? 'Edit this Book in Studio' : data.reader_draft ? 'Edit this draft in Studio' : 'Recent Studio books and drafts')
    readerTrigger.setAttribute('aria-description', data.can_review ? 'Read this document in Reader' : 'Open books, drafts and readings in Reader')
    for (const [button, selected, navigates] of [[trigger, data.active, data.reader_draft || data.reader_book], [readerTrigger, data.reader_active, data.can_review]]) {
      if (selected) button.setAttribute('aria-current', onPickerAction ? 'page' : 'true')
      else button.removeAttribute('aria-current')
      if (navigates) button.removeAttribute('aria-haspopup')
      else button.setAttribute('aria-haspopup', 'dialog')
      button.onpointerenter = event => {if (event.pointerType === 'mouse') showHint(button)}
      button.onfocus = () => {if (button.matches(':focus-visible')) showHint(button)}
      button.onpointerleave = button.onblur = button.onpointerdown = hideHint
    }
  }
  const folders = data.folders || [], drafts = data.drafts || [], books = data.books || []
  const readings = data.readings || []
  const draftSearch = data.draft_search
  const searchQuery = () => search.value.trim().toLowerCase().replace(/\s+/g, ' ')
  let searchTimer
  const queueSearch = () => {
    clearTimeout(searchTimer)
    const query = searchQuery()
    if (!draftSearch || query === draftSearch.query || query === state.requestedQuery) return
    searchTimer = setTimeout(() => {
      state.requestedQuery = query
      setStateValue('draft_query', query)
    }, 220)
  }
  if (draftSearch?.query === state.requestedQuery) state.requestedQuery = undefined
  const byId = new Map(folders.map(folder => [folder.id, folder]))
  const byDraft = new Map(drafts.map(draft => [draft.id, draft]))
  const byBook = new Map(books.map(book => [book.id, book]))
  const readerTarget = (kind, id) => {
    const file = (kind === 'book' ? byBook : byDraft).get(id)
    return onPickerAction ? file?.id : file?.reading_id
  }
  if (!byId.has(state.folder)) state.folder = null
  const alphabetical = (left, right) => left.localeCompare(right, undefined, {numeric:true, sensitivity:'base'})
  const location = id => ['Drafts', ...folderTrail(id, byId).map(folder => folder.name)].join(' / ')
  const make = (tag, text, className) => {
    const node = doc.createElement(tag)
    if (text !== undefined) node.textContent = text
    if (className) node.className = className
    return node
  }
  const icon = kind => {
    const span = make('i')
    span.setAttribute('aria-hidden', 'true')
    span.innerHTML = '<svg viewBox="0 0 24 24">'+art[kind]+'</svg>'
    return span
  }
  const row = (kind, identity, title, subtitle, preview) => {
    const button = make('button', undefined, 'studio-picker-row')
    button.type = 'button'
    button.dataset.pickerAction = kind
    button.dataset.pickerIdentity = identity
    const copy = make('span')
    const name = make('strong', preview || title)
    if (preview) name.dataset.titlePreview = ''
    copy.append(name)
    if (subtitle) copy.append(make('small', subtitle))
    button.append(icon(kind), copy)
    if (kind === 'folder') button.append(icon('arrow'))
    return button
  }
  const selectFolder = id => {
    state.folder = byId.has(id) ? id : null
    search.value = ''
    queueSearch()
    paint()
    results.scrollTop = 0
    search.focus({preventScroll:true})
  }
  function paint() {
    const reader = state.menu === 'reader'
    const query = searchQuery()
    const searching = Boolean(query && draftSearch && query !== draftSearch.query)
    const textMatches = new Set(draftSearch?.query === query ? draftSearch.ids : [])
    const items = []
    const heading = title => items.push(make('h3', title))
    if (data.status) {
      const status = make('p', data.status, 'studio-picker-empty')
      status.setAttribute('role', 'status')
      results.replaceChildren(status)
      return
    }
    const showFolder = folder => items.push(row('folder', folder.id, folder.name, query && location(folder.parent_id)))
    const showDraft = (draft, subtitle) => items.push(row('draft', draft.id, draft.title, subtitle, draft.title_preview))
    const showBook = book => items.push(row('book', book.id, book.title, 'Book' + (query ? ' · ' + location(book.folder_id) : '')))
    const showReading = copy => items.push(row('reading', copy.id, copy.title, copy.location, copy.title_preview))
    const recentReadings = readings.filter(copy => (copy.id.startsWith('draft:') && textMatches.has(copy.id.slice(6))) ||
      pickerMatches(query, copy.title_preview ?? copy.title, copy.location))
    const shownReadings = reader && (query || !state.folder) ? recentReadings : []
    const shownReadingIds = new Set(shownReadings.map(copy => copy.id))
    const showFile = (kind, id) => {
      if (!reader) return true
      const target = readerTarget(kind, id)
      return Boolean(target) && !shownReadingIds.has(target)
    }
    if (shownReadings.length) {
      heading(query ? 'Reading copies' : 'Recent readings')
      shownReadings.forEach(showReading)
    }
    const readingShelf = () => {
      const head = make('div', undefined, 'studio-picker-reading-head')
      const more = make('button', 'Browse readings', 'studio-picker-link')
      more.type = 'button'
      more.dataset.pickerAction = 'reader-menu'
      head.append(make('h3', 'Recent readings'), more)
      items.push(head)
    }
    if (query) {
      const matches = [
        ...folders.filter(folder => pickerMatches(query, folder.name, location(folder.parent_id))).map(folder => [showFolder, folder]),
        ...books.filter(book => showFile('book', book.id) && pickerMatches(query, book.title, location(book.folder_id))).map(book => [showBook, book]),
        ...drafts.filter(draft => showFile('draft', draft.id) &&
          (textMatches.has(draft.id) || pickerMatches(query, draft.title_preview ?? draft.title, location(draft.folder_id))))
          .map(draft => [entry => showDraft(entry, location(entry.folder_id)), draft]),
      ]
      if (matches.length) {
        heading('Search results')
        matches.slice(0, 60).forEach(([show, entry]) => show(entry))
      }
      if (!reader && recentReadings.length) {heading('Reading copies'); recentReadings.forEach(showReading)}
      if (!searching && !items.length) items.push(make('p', 'No books, drafts, folders or readings match.', 'studio-picker-empty'))
      if (matches.length > 60) items.push(make('p', 'Refine your search to see more matches.', 'studio-picker-empty'))
    } else {
      const shownBookIds = new Set()
      const shownDraftIds = new Set()
      if (state.folder) {
        const crumbs = make('nav', undefined, 'studio-picker-crumbs')
        crumbs.setAttribute('aria-label', 'Current folder')
        const path = [{id:'', name:'Drafts'}, ...folderTrail(state.folder, byId)]
        path.forEach((part, index) => {
          if (index) crumbs.append(make('span', '/'))
          if (index === path.length - 1) crumbs.append(make('span', part.name))
          else {
            const button = make('button', part.name)
            button.type = 'button'; button.dataset.pickerAction = 'folder'; button.dataset.pickerIdentity = part.id
            crumbs.append(button)
          }
        })
        items.push(crumbs)
      } else {
        const recentBooks = (data.recent_books || []).filter(book => showFile('book', book.id))
        const recentDrafts = (data.recent || []).filter(draft => showFile('draft', draft.id))
        if (recentBooks.length) {
          heading('Recent books')
          recentBooks.slice(0, data.show_readings ? 3 : 5).forEach(book => {
            shownBookIds.add(book.id)
            items.push(row('book', book.id, book.title, book.location))
          })
        }
        if (recentDrafts.length) {
          heading('Recent drafts')
          recentDrafts.slice(0, data.show_readings ? 3 : 5).forEach(draft => {
            shownDraftIds.add(draft.id)
            showDraft(draft, draft.location)
          })
        }
        if (!reader && data.show_readings) {
          readingShelf()
          recentReadings.slice(0, 2).forEach(showReading)
          if (!recentReadings.length) items.push(make('p', 'Opened reading copies will appear here.', 'studio-picker-empty'))
        }
      }
      const children = folders.filter(folder => (folder.parent_id || null) === state.folder)
        .sort((a,b) => alphabetical(a.name, b.name))
      const visibleDrafts = drafts.filter(draft => (draft.folder_id || null) === state.folder &&
        showFile('draft', draft.id) && !(reader && shownDraftIds.has(draft.id)))
        .sort((a,b) => alphabetical(a.title_preview || a.title, b.title_preview || b.title))
      const visibleBooks = books.filter(book => (book.folder_id || null) === state.folder &&
        showFile('book', book.id) && !shownBookIds.has(book.id))
        .sort((a,b) => alphabetical(a.title, b.title))
      if (children.length) {heading('Folders'); children.forEach(showFolder)}
      if (visibleBooks.length) {heading(state.folder ? 'Books in this folder' : 'Other books here'); visibleBooks.forEach(showBook)}
      if (visibleDrafts.length) {heading(state.folder ? 'Drafts in this folder' : 'All drafts here'); visibleDrafts.forEach(draft => showDraft(draft))}
      const emptyRoot = reader ? !items.length : !shownBookIds.size && !data.recent?.length
      if (!children.length && !visibleDrafts.length && !visibleBooks.length && (state.folder || emptyRoot)) {
        const empty = reader ? 'Books, drafts and readings will appear here.' : 'Create a draft to start writing.'
        items.push(make('p', state.folder ? 'This folder is empty.' : empty, 'studio-picker-empty'))
      }
    }
    if (searching || query && draftSearch?.error) {
      const status = make('p', searching ? 'Searching draft text…' : 'Draft text search is unavailable.', 'studio-picker-empty')
      status.setAttribute('role', 'status')
      items.push(status)
    }
    results.replaceChildren(...items)
  }
  function close(refocus = false) {
    clearTimeout(searchTimer)
    hideHint()
    if (panel.hidden) return
    if (native && panel.matches(':popover-open')) panel.hidePopover()
    panel.hidden = true
    if (onPickerAction) panel.removeAttribute('role')
    state.anchor.setAttribute('aria-expanded','false')
    if (refocus) state.anchor.focus({preventScroll:true})
  }
  function position() {
    const rect = (switcher || trigger).getBoundingClientRect()
    const width = panel.getBoundingClientRect().width
    panel.style.left = `${Math.max(8, Math.min(rect.right - width, view.innerWidth - width - 8))}px`
    panel.style.top = `${rect.bottom + 5}px`
    panel.style.setProperty('--picker-top', panel.style.top)
  }
  function open(menu = 'studio', anchor = trigger) {
    hideHint()
    state.anchor.setAttribute('aria-expanded', 'false')
    state.menu = menu
    panel.dataset.pickerMode = menu
    state.anchor = anchor
    state.folder = null
    search.value = ''
    queueSearch()
    search.placeholder = draftSearch ? 'Find books, drafts, folders, readings or draft text…' : 'Find books, drafts, folders or readings…'
    search.setAttribute('aria-label', search.placeholder.replace('…', ''))
    if (kicker) kicker.textContent = menu === 'reader' ? 'CARE READER' : 'CARE STUDIO'
    if (title) title.textContent = menu === 'reader' ? 'Open in Reader' : 'Open in Studio'
    if (openCopy) openCopy.hidden = menu !== 'reader' || data.actions_unavailable === true
    newDraft.hidden = menu === 'reader' || data.actions_unavailable === true
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-label', menu === 'reader' ? 'CARE Reader books, drafts and readings' : 'CARE Studio books and drafts')
    paint()
    panel.hidden = false
    if (native && !panel.matches(':popover-open')) panel.showPopover()
    position()
    anchor.setAttribute('aria-expanded','true')
    search.focus({preventScroll:true})
    onPickerOpen?.()
  }
  function navigate(action) {
    if (onPickerAction) return onPickerAction(action)
    const resume = () => setTriggerValue('action',{...action, nonce:Date.now()+'-'+Math.random()})
    const request = new view.CustomEvent('care-workspace-before-navigation', {cancelable:true, detail:{resume, modeSwitch:action.type}})
    if (view.dispatchEvent(request)) resume()
  }
  function emit(type, identity) {
    if (type === 'open' && !byDraft.has(identity)) return
    if (type === 'open-book' && !byBook.has(identity)) return
    close(true)
    const detail = type === 'new' ? {folder_id:state.folder} : {target_id:identity}
    if (onPickerAction) return onPickerAction({type, ...detail})
    if (data.active) {
      view.dispatchEvent(new view.CustomEvent('care-writing-file-command', {
        detail:{command:{open:'open-recent','open-book':'open-recent-book',new:'new'}[type], ...detail},
      }))
    } else {
      navigate({type, ...detail})
    }
  }
  function read(choice, identity = null) {
    close(true)
    if (onPickerAction) return onPickerAction({type:`reader-${choice}`, target_id:identity})
    if (data.active) {
      const request = new view.CustomEvent('care-writing-file-command', {
        cancelable:true, detail:{command:'open-care-reader', reader_choice:choice, reader_target:identity},
      })
      if (!view.dispatchEvent(request)) return
    }
    if (choice !== 'current') navigate({type:`reader-${choice}`, target_id:identity})
  }
  function collectRecents({detail}) {
    for (const visit of data.recent_library_routes || []) detail?.add?.(visit.route, visit.title, 'Route', visit.opened_at)
  }
  if (data.active || data.reader_active) doc.addEventListener?.('care:librarian-library-recents', collectRecents)
  const outside = event => {if (!event.composedPath().includes(root)) close()}
  const toggle = (menu, button) => !panel.hidden && state.menu === menu ? close(true) : open(menu, button)
  const keepLink = event => onPickerAction && event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
  trigger.onclick = event => {
    if (keepLink(event)) return
    event?.preventDefault()
    if (!data.reader_draft && !data.reader_book) return toggle('studio', trigger)
    close(false)
    navigate({type:'edit-reading'})
  }
  trigger.onkeydown = event => {
    if (event.key === 'Escape') hideHint()
    if (event.key === 'ArrowDown') {event.preventDefault(); open('studio', trigger)}
  }
  if (readerTrigger) {
    readerTrigger.onclick = event => {
      if (keepLink(event)) return
      event?.preventDefault()
      return data.can_review ? read('current') : toggle('reader', readerTrigger)
    }
    readerTrigger.onkeydown = event => {
      if (event.key === 'Escape') hideHint()
      if (event.key === 'ArrowDown') {event.preventDefault(); open('reader', readerTrigger)}
    }
  }
  if (openCopy) openCopy.onclick = () => read('home')
  newDraft.onclick = () => emit('new')
  search.oninput = () => {paint(); results.scrollTop = 0; queueSearch()}
  results.onclick = event => {
    const button = event.target.closest('button[data-picker-action]')
    if (!button) return
    const {pickerAction, pickerIdentity} = button.dataset
    if (pickerAction === 'folder') selectFolder(pickerIdentity)
    else if (pickerAction === 'reader-menu') open('reader', readerTrigger)
    else if (pickerAction === 'reading') read('open', pickerIdentity)
    else if (state.menu === 'reader') {
      const target = readerTarget(pickerAction, pickerIdentity)
      if (target) read('open', target)
    } else emit(pickerAction === 'book' ? 'open-book' : 'open', pickerIdentity)
  }
  panel.onkeydown = event => {
    if (event.key === 'Escape') {event.preventDefault();event.stopPropagation();close(true);return}
    const rows = [...results.querySelectorAll('.studio-picker-row')]
    const current = rows.indexOf(event.target)
    if ((current !== -1 || event.target === search) && ['ArrowDown','ArrowUp'].includes(event.key) && rows.length) {
      event.preventDefault()
      const next = event.key === 'ArrowDown' ? Math.min(rows.length - 1, current + 1) : current - 1
      if (next < 0) search.focus({preventScroll:true})
      else rows[next].focus()
    } else if (event.target === search && search.value.trim() && event.key === 'Enter' && rows.length) {
      event.preventDefault(); rows[0].click()
    }
  }
  panel.ontoggle = event => {if (event.newState === 'closed' && !panel.matches(':popover-open')) close()}
  view.addEventListener('pointerdown', outside, true)
  const resize = () => {hideHint(); if (!panel.hidden) position()}
  view.addEventListener('resize', resize)
  setPickerController?.({open: menu => open(menu, menu === 'reader' ? readerTrigger : trigger), close})
  if (!panel.hidden) {
    const focused = results.contains(doc.activeElement) ? doc.activeElement.dataset : null
    paint()
    queueSearch()
    position()
    if (focused?.pickerAction) {
      const next = [...results.querySelectorAll('[data-picker-action]')].find(item =>
        item.dataset.pickerAction === focused.pickerAction && item.dataset.pickerIdentity === focused.pickerIdentity)
      const target = next || search
      target.focus({preventScroll:true})
    }
  }
  return () => {
    clearTimeout(searchTimer)
    hideHint()
    doc.removeEventListener?.('care:librarian-library-recents', collectRecents)
    view.removeEventListener('pointerdown', outside, true)
    view.removeEventListener('resize', resize)
  }
}
