const exploreStorageKey = "care.library.explore.display.v1";
const explorePreferenceEvent = "care-explore-display";
function exploreDisplay(view, fallback = "open") {
  try { return view?.localStorage.getItem(exploreStorageKey) || view?.careExploreDisplay || fallback; }
  catch { return view?.careExploreDisplay || fallback; }
}
function setExploreDisplay(view, mode) {
  if (!view || !["open", "collapsed", "hidden"].includes(mode)) return;
  view.careExploreDisplay = mode;
  try { view.localStorage.setItem(exploreStorageKey, mode); } catch {}
  view.dispatchEvent(new view.CustomEvent(explorePreferenceEvent));
}

export {exploreDisplay, setExploreDisplay, explorePreferenceEvent};
