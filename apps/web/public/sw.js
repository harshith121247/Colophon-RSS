/*
 * Keeps recent articles readable without a connection.
 *
 * Two boxes: the app itself (no personal data), and the reader's own library. The library box
 * is emptied when they sign out, sign in, delete the account, or the server says the session
 * has ended, so nothing is left for the next person at this device.
 */
const SHELL = 'colophon-shell-v1';
const LIBRARY = 'colophon-library-v1';
const LIMITS = [
  [SHELL, /^\/_next\/static\//, 300],
  [LIBRARY, /^\/api\/entries\/\d+$/, 200],
  [LIBRARY, /^\/api\/entries$/, 20],
  [LIBRARY, /^\/api\/img\//, 400],
];
const KEPT = /^\/api\/(?:me|subscriptions|folders|tags|smart-folders|counts|entries(?:\/\d+)?)$/;

const SIDEBAR = ['me', 'subscriptions', 'folders', 'tags', 'smart-folders', 'counts'].map(
  (name) => `/api/${name}`,
);

/** Goes up whenever the library is emptied, so an answer still on its way isn't put back. */
let generation = 0;
async function forget() {
  generation += 1;
  await caches.delete(LIBRARY);
}

async function put(box, request, response, since) {
  if (since !== generation) return;
  const cache = await caches.open(box);
  await cache.put(request, response);
  // The box may have been emptied between those two lines.
  if (since !== generation && box === LIBRARY) await caches.delete(LIBRARY);
}

/** Drops the oldest of each kind; a cache lists its contents in the order they came. */
async function trim() {
  for (const [box, kind, most] of LIMITS) {
    if (!(await caches.has(box))) continue;
    const cache = await caches.open(box);
    const all = (await cache.keys()).filter((r) => kind.test(new URL(r.url).pathname));
    await Promise.all(all.slice(0, Math.max(0, all.length - most)).map((r) => cache.delete(r)));
  }
}

/** For files that never change under the same address. */
async function cacheFirst(box, request) {
  const since = generation;
  const cached = await caches.match(request, { cacheName: box });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await put(box, request, response.clone(), since);
  return response;
}

/** The newest answer when there is a connection, the last one when there isn't. */
async function networkFirst(request) {
  const since = generation;
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const cached = await caches.match(request, { cacheName: LIBRARY });
    if (cached) return cached;
    throw error;
  }
  if (response.status === 401) await forget();
  else if (response.ok) await put(LIBRARY, request, response.clone(), since);
  return response;
}

/** The front page for visitors has the same address, and must not be kept as the app. */
const isReader = (response) =>
  response.ok && !response.redirected && response.headers.has('x-colophon-reader');

async function page(request) {
  const url = new URL(request.url);
  const since = generation;
  try {
    const response = await fetch(request);
    if (url.pathname === '/' && url.search === '' && isReader(response))
      await put(SHELL, '/', response.clone(), since);
    return response;
  } catch (error) {
    const shell = await caches.match('/', { cacheName: SHELL });
    if (!shell) throw error;
    // The reader finds its place in the address by itself, so one copy serves them all.
    return url.pathname === '/' ? shell : Response.redirect('/', 302);
  }
}

/** Fetches what the reader will probably open next, one at a time. */
async function keep({ ids, assets, lists }) {
  const get = (path) =>
    fetch(path, { credentials: 'same-origin', headers: { accept: 'text/html, */*' } });
  const has = (box, path) => caches.match(path, { cacheName: box });
  const since = generation;
  try {
    if (!(await has(SHELL, '/'))) {
      const shell = await get('/');
      if (isReader(shell)) await put(SHELL, '/', shell, since);
    }
    for (const path of assets) await cacheFirst(SHELL, path);
    // On a first visit these were loaded before this worker was in charge.
    for (const path of [...SIDEBAR, ...lists])
      if (!(await has(LIBRARY, path))) await networkFirst(new Request(path));
    for (const id of ids) {
      if (since !== generation) return;
      const path = `/api/entries/${id}`;
      const kept = (await has(LIBRARY, path)) ?? (await networkFirst(new Request(path)));
      if (!kept.ok) return;
      const pictures = (await kept.clone().text()).match(/\/api\/img\/[\w/-]+/g) ?? [];
      for (const picture of [...new Set(pictures)].slice(0, 4)) await cacheFirst(LIBRARY, picture);
    }
  } catch {
    // The connection went away; what was kept so far still helps.
  }
  await trim();
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
  const { type, ids, assets, list } = event.data ?? {};
  if (type !== 'keep' || !Array.isArray(ids) || !Array.isArray(assets)) return;
  event.waitUntil(
    keep({
      ids: ids.filter(Number.isSafeInteger).slice(0, 30),
      lists: typeof list === 'string' && list.startsWith('/api/entries?') ? [list] : [],
      assets: assets.filter((a) => typeof a === 'string' && a.startsWith('/_next/static/')),
    }),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method !== 'GET') {
    const changesReader =
      /^\/api\/auth\/(?:login|logout|logout-all|link\/redeem|delete-account)$/.test(url.pathname) ||
      (request.method === 'DELETE' && url.pathname === '/api/me');
    if (changesReader)
      event.respondWith(
        fetch(request).then(async (response) => {
          if (response.ok) await forget();
          return response;
        }),
      );
    return;
  }
  // Coming back from Google, or from the link that confirms an address, somebody signs in.
  if (/^\/api\/auth\/(?:google\/callback|verify)$/.test(url.pathname))
    event.respondWith(forget().then(() => fetch(request)));
  else if (request.mode === 'navigate') event.respondWith(page(request));
  else if (url.pathname.startsWith('/_next/static/')) event.respondWith(cacheFirst(SHELL, request));
  else if (url.pathname.startsWith('/api/img/')) event.respondWith(cacheFirst(LIBRARY, request));
  // Searches are too many and too personal to be worth keeping.
  else if (KEPT.test(url.pathname) && !url.searchParams.has('q'))
    event.respondWith(networkFirst(request));
});
