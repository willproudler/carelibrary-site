// SEO addresses stay on the website. The interactive destination is the reader's own CARE application.
const reviewSites = new Set(['http://127.0.0.1:8881', 'http://127.0.0.1:8884']);

export async function fullAppOrigin(current, site, fetcher = fetch) {
  if (current.authenticated && current.full_app_origin) return current.full_app_origin;
  if (!current.local_preview || !reviewSites.has(site)) return '';
  const unavailable = new Error('Open CARE Releases and choose “Open web preview” to start the current CARE workspace. Then try again here.');
  unavailable.name = 'CarePreviewUnavailable';
  try {
    const options = {cache:'no-store', signal:AbortSignal.timeout(4000)};
    const manifest = await fetcher(site + '/native/local-preview-workspace.json', options);
    if (!manifest.ok) throw unavailable;
    const {port, revision} = await manifest.json();
    if (![8879, 8886, 8887].includes(port) || !/^[a-f0-9]{64}$/.test(revision)) throw unavailable;
    const origin = 'http://127.0.0.1:' + port;
    const health = await fetcher(origin + '/__care_web_beta_preview', {...options, credentials:'omit'});
    if (health.ok && await health.text() === 'care-web-preview/' + revision) return origin;
  } catch {}
  throw unavailable;
}

export function fullAppAddress(origin, location) {
  if (!origin || location.search) return '';
  const hash = new URLSearchParams(location.hash.slice(1));
  const supported = new Set(['view', 'book', 'source', 'unit', 'ref', 'focus', 'readings', 'demon']);
  if ([...hash.keys()].some(key => !supported.has(key))) return '';
  if (hash.has('demon') && !(hash.get('view') === 'numogram' && /^MESH-(?:0[0-9]|[1-3][0-9]|4[0-4])$/.test(hash.get('demon')))) return '';
  if (hash.has('readings') && !(hash.get('readings') === 'models' && hash.get('view') === 'compare' && hash.get('book') === 'kant')) return '';
  // These public model edition slugs resolve in the browser's reading collection.
  if (hash.get('book')?.startsWith('kant-model-')) return '';
  const views = ['library','workspace','compare','lineage','preparation','studio','reader','saved',
    'run-room','numogram','laterals','corpuses','dialogues'];
  if (hash.has('view') && !views.includes(hash.get('view'))) return '';
  if (hash.has('ref') && !hash.has('book')) return '';
  const target = new URL('/__care_open', origin);
  target.search = hash.toString();
  return target.href;
}
