import {session, loginURL, bindLogout, watchSession, prepareAccountStorage, preparePublicStorage, showSessionNavigation} from './auth.mjs';

try {
  const current = await session(globalThis.fetch, {retryTransient:true});
  document.documentElement.dataset.careSourcePublic = String(current.beta_enabled === false);
  if (!current.authenticated && current.beta_enabled !== false) {
    location.replace(loginURL(location.pathname + location.search + location.hash));
  } else if ((current.full_app_origin || current.local_preview) && await openFullApplication(current)) {
    // The assigned full CARE workspace handles this reading.
  } else {
    if(current.local_preview)document.documentElement.dataset.careLocalPreview='true';
    if (current.authenticated) {
      document.documentElement.dataset.careAccount = current.user.email;
      delete document.documentElement.dataset.carePublicMode;
      prepareAccountStorage(current.user.email);
    } else {
      delete document.documentElement.dataset.careAccount;
      document.documentElement.dataset.carePublicMode = 'true';
      preparePublicStorage();
    }
    showSessionNavigation(current);
    bindLogout();
    watchSession(current, {library:true});
    try {
      await import('./boot.mjs?v=81b41d7c082707dd');
    } catch (error) {
      if (!window.CARELibraryBoot) throw error;
      window.CARELibraryBoot.retryStartup(error);
    }
  }
} catch (error) {
  if(window.CARELibraryBoot){window.CARELibraryBoot.fail(error);}else{
  const host = document.querySelector('#reader');
  const message = document.createElement('p');
  message.className = 'loading';
  message.textContent = error.message + ' ';
  const link = document.createElement('a');
  link.href = loginURL(location.pathname + location.search + location.hash);
  link.textContent = 'Return to login';
  message.append(link);
  host.replaceChildren(message);
  }
}


async function openFullApplication(current) {
  const {fullAppAddress, fullAppOrigin} = await import('./native/full-app-entry.mjs');
  if (!fullAppAddress(location.origin, location)) return false;
  const target = fullAppAddress(await fullAppOrigin(current, location.origin), location);
  if (target) location.replace(target);
  return Boolean(target);
}
