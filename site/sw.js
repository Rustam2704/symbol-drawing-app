// The service worker of the published site. site/src/main.rs writes two lines before this text:
// RELEASE, the name of the release, and FILES, its files below /r/RELEASE/.
//
// A release is kept whole, for work without a network. Its files have addresses of their own, so
// a page always runs the code it was published with, and what an interrupted install has stored
// is still right. A newer release takes over as soon as it is stored whole; a page that runs is not
// reloaded by that and gets the newer one when it is opened the next time.
const STORE = "symbol-practice-pad";
const CACHE = `${STORE}:${RELEASE}`;
const PAGE = "/";
const HOME = `/r/${RELEASE}/`;
// Where the release that has taken over last is written down.
const ACTIVE = "/active";

self.addEventListener("install", (event) => event.waitUntil(storeRelease().then(() => self.skipWaiting())));
self.addEventListener("activate", (event) => event.waitUntil(takeOver()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && url.pathname === PAGE) event.respondWith(answer(caches.open(CACHE), PAGE, request));
  // A page of the release before this one may still run and ask for its files.
  else if (url.pathname.startsWith("/r/")) event.respondWith(answer(caches, url.pathname, request));
});

async function storeRelease() {
  const cache = await caches.open(CACHE);
  const stored = new Set((await cache.keys()).map((request) => new URL(request.url).pathname));
  const missing = FILES.map((file) => HOME + file).filter((path) => !stored.has(path));
  await Promise.all(missing.map(async (path) => cache.put(path, await fetchWhole(path))));
  // The page is taken last and only if it names this release: while the site is being published,
  // the page of the next release may answer already.
  const page = await fetchWhole(PAGE, { cache: "no-store" });
  if (!(await page.clone().text()).includes(`"${HOME}"`)) throw new Error("The site's page belongs to another release.");
  await cache.put(PAGE, page);
}

async function fetchWhole(path, options) {
  const response = await fetch(path, options);
  // A redirected answer cannot be given to a page that is being opened.
  if (!response.ok || response.redirected) throw new Error(`${path} was not fetched (${response.status}).`);
  return response;
}

// Two releases stay stored: this one and the one that was active until now, whose pages may still
// run. A page of any other release has no store: one that is two releases behind, or one that was
// opened for the first time while the next release was being published. The site has only the
// newest release, so what such a page still asks for can come only from the browser's own cache,
// which may keep the files of a release for a year. A file that is not there either is missing
// until the page is opened again.
// The release is written down before anything is removed: a worker that is stopped in between
// leaves too much behind, never too little.
async function takeOver() {
  const record = await caches.open(STORE);
  const former = await (await record.match(ACTIVE))?.text();
  await record.put(ACTIVE, new Response(RELEASE));
  const kept = [STORE, CACHE];
  if (former) kept.push(`${STORE}:${former}`);
  const names = await caches.keys();
  await Promise.all(names.filter((name) => !kept.includes(name)).map((name) => caches.delete(name)));
  await self.clients.claim();
}

// A file is named by its path alone: what follows "?" in an address is for a browser's own cache.
async function answer(store, path, request) {
  return (await (await store).match(path, { ignoreVary: true })) || fetch(request);
}
