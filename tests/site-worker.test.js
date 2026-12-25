import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const RELEASE = "0123456789abcdef";
const FORMER = "fedcba9876543210";
const HOME = `/r/${RELEASE}/`;
const STORE = "symbol-practice-pad";
const CACHE = `${STORE}:${RELEASE}`;
const ORIGIN = "https://pad.example";
const source = await readFile(new URL("../site/sw.js", import.meta.url), "utf8");

const pageOf = (release) => `<head><base href="/r/${release}/" /></head>`;
const wholeSite = () => ({ "/": pageOf(RELEASE), [`${HOME}app.js`]: "app", [`${HOME}modules/a.js`]: "a" });

// The worker's text with a browser of maps around it. `site` is what the network answers, by path;
// `stored` is what the browser's caches hold already, by the cache's name and the path.
function startWorker({ site = {}, files = ["app.js", "modules/a.js"], stored = {} } = {}) {
  const listeners = {};
  const cachesByName = new Map(Object.entries(stored).map(([name, entries]) => [name, new Map(Object.entries(entries))]));
  const fetched = [];
  const did = [];
  const pathOf = (key) => new URL(typeof key === "string" ? key : key.url, ORIGIN).pathname;
  const open = (name) => {
    if (!cachesByName.has(name)) cachesByName.set(name, new Map());
    const entries = cachesByName.get(name);
    return {
      keys: async () => [...entries.keys()].map((path) => ({ url: ORIGIN + path })),
      put: async (key, response) => { entries.set(pathOf(key), response); },
      match: async (key) => entries.get(pathOf(key)),
    };
  };
  const caches = {
    open: async (name) => open(name),
    keys: async () => [...cachesByName.keys()],
    delete: async (name) => cachesByName.delete(name),
    async match(key) {
      for (const name of cachesByName.keys()) {
        const found = await open(name).match(key);
        if (found) return found;
      }
      return undefined;
    },
  };
  const fetch = async (key, options) => {
    const path = pathOf(key);
    fetched.push(options?.cache ? `${path} ${options.cache}` : path);
    const answer = site[path];
    if (answer === undefined) return { ok: false, status: 404, redirected: false };
    const response = { ok: true, status: 200, redirected: answer.redirected === true, body: String(answer.text ?? answer), text: async () => String(answer.text ?? answer), clone: () => response };
    return response;
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type, listener) => { listeners[type] = listener; },
    skipWaiting: async () => { did.push("skipWaiting"); },
    clients: { claim: async () => { did.push("claim"); } },
  };
  new Function("self", "caches", "fetch", "RELEASE", "FILES", source)(self, caches, fetch, RELEASE, files);

  // What the browser does with an event: the work it is told to wait for, or the answer.
  const send = (type, event = {}) => {
    let work = null;
    listeners[type]({ ...event, waitUntil: (promise) => { work = promise; }, respondWith: (promise) => { work = promise; } });
    return work;
  };
  return {
    send,
    ask: (path, { mode = "no-cors", method = "GET", origin = ORIGIN } = {}) => send("fetch", { request: { url: origin + path, mode, method } }),
    fetched,
    did,
    stored: (name = CACHE) => [...(cachesByName.get(name)?.keys() ?? [])].sort(),
    names: () => [...cachesByName.keys()].sort(),
    active: async () => cachesByName.get(STORE)?.get("/active")?.text(),
  };
}

test("an install stores every file of the release and its page, and then takes over", async () => {
  const worker = startWorker({ site: wholeSite() });

  await worker.send("install");

  assert.deepEqual(worker.stored(), ["/", `${HOME}app.js`, `${HOME}modules/a.js`]);
  assert.ok(worker.fetched.includes("/ no-store"));
  assert.deepEqual(worker.did, ["skipWaiting"]);
});

test("an install that could not fetch a file fails without taking over, and the next one fetches only the rest", async () => {
  const site = wholeSite();
  delete site[`${HOME}modules/a.js`];
  const first = startWorker({ site });
  await assert.rejects(first.send("install"), /modules\/a\.js was not fetched \(404\)/);
  assert.deepEqual(first.stored(), [`${HOME}app.js`]);
  assert.deepEqual(first.did, []);

  const second = startWorker({ site: wholeSite(), stored: { [CACHE]: { [`${HOME}app.js`]: { body: "app" } } } });
  await second.send("install");

  assert.deepEqual(second.fetched.sort(), ["/ no-store", `${HOME}modules/a.js`]);
  assert.deepEqual(second.stored(), ["/", `${HOME}app.js`, `${HOME}modules/a.js`]);
});

test("the page of another release is not stored, and the install fails", async () => {
  const worker = startWorker({ site: { ...wholeSite(), "/": pageOf(FORMER) } });

  await assert.rejects(worker.send("install"), /belongs to another release/);

  assert.ok(!worker.stored().includes("/"));
  assert.deepEqual(worker.did, []);
});

test("a redirected answer is not stored", async () => {
  const worker = startWorker({ site: { ...wholeSite(), "/": { text: pageOf(RELEASE), redirected: true } } });

  await assert.rejects(worker.send("install"), /\/ was not fetched/);

  assert.ok(!worker.stored().includes("/"));
});

test("the first release removes what the former site has stored, and writes itself down", async () => {
  const worker = startWorker({
    stored: { "signs-20261014-3-shell": { "/app.js": {} }, "signs-20261014-3-runtime": { "/": {} }, [CACHE]: { "/": {} } },
  });

  await worker.send("activate");

  assert.deepEqual(worker.names(), [STORE, CACHE].sort());
  assert.equal(await worker.active(), RELEASE);
  assert.deepEqual(worker.did, ["claim"]);
});

test("a release keeps the files of the one it follows, and of no other", async () => {
  const worker = startWorker({
    stored: {
      [STORE]: { "/active": new Response(FORMER) },
      [`${STORE}:${FORMER}`]: { "/": {} },
      [`${STORE}:aaaaaaaaaaaaaaaa`]: { "/": {} },
      [CACHE]: { "/": {} },
    },
  });

  await worker.send("activate");

  assert.deepEqual(worker.names(), [STORE, `${STORE}:${FORMER}`, CACHE].sort());
  assert.equal(await worker.active(), RELEASE);
});

test("a page that is opened gets the page of this release, whatever follows the path", async () => {
  const worker = startWorker({
    stored: { [`${STORE}:${FORMER}`]: { "/": { body: "the former page" } }, [CACHE]: { "/": { body: "the page" } } },
  });

  assert.equal((await worker.ask("/?folder=x", { mode: "navigate" })).body, "the page");
  assert.deepEqual(worker.fetched, []);
});

test("files are answered from what is stored, those of the release before as well", async () => {
  const worker = startWorker({
    stored: { [`${STORE}:${FORMER}`]: { [`/r/${FORMER}/app.js`]: { body: "former app" } }, [CACHE]: { [`${HOME}app.js`]: { body: "app" } } },
  });

  assert.equal((await worker.ask(`${HOME}app.js?v=20261224`)).body, "app");
  assert.equal((await worker.ask(`/r/${FORMER}/app.js`)).body, "former app");
  assert.deepEqual(worker.fetched, []);
});

test("what is not stored is fetched, and other addresses are left to the browser", async () => {
  const worker = startWorker({ site: wholeSite() });

  assert.equal((await worker.ask(`${HOME}app.js`)).body, "app");
  assert.equal((await worker.ask("/", { mode: "navigate" })).body, pageOf(RELEASE));
  assert.deepEqual(worker.fetched, [`${HOME}app.js`, "/"]);
  for (const [path, options] of [
    ["/learn", { mode: "navigate" }],
    ["/", {}],
    ["/api/images", {}],
    ["/sw.js", {}],
    ["/manifest.webmanifest", {}],
    [`${HOME}app.js`, { method: "POST" }],
    [`${HOME}app.js`, { origin: "https://other.example" }],
  ]) {
    assert.equal(worker.ask(path, options), null, `${path} ${JSON.stringify(options)}`);
  }
});
