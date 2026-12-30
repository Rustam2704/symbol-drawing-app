import assert from "node:assert/strict";
import test from "node:test";

import worker from "../site/worker.js";

const ORIGIN = "https://pad.example";
const HOME = "/r/0123456789abcdef/";
const LASTING = "public, max-age=31536000, immutable";

// The Worker with the files of a release, by path, and the server behind the name, which answers
// every address it is asked for.
function startSite(t, files) {
  const passedOn = [];
  t.mock.method(globalThis, "fetch", async (request) => {
    passedOn.push(new URL(request.url).pathname);
    return new Response("the server behind the name");
  });
  const ASSETS = {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const headers = pathname.startsWith("/r/") ? { "cache-control": LASTING } : {};
      return pathname in files ? new Response(files[pathname], { headers }) : new Response("", { status: 404, headers });
    },
  };
  return { ask: (path) => worker.fetch(new Request(ORIGIN + path), { ASSETS }), passedOn };
}

test("a file that is there is returned as it is", async (t) => {
  const site = startSite(t, { "/": "the page", [`${HOME}app.js`]: "app" });

  const file = await site.ask(`${HOME}app.js`);

  assert.equal(file.status, 200);
  assert.equal(file.headers.get("cache-control"), LASTING);
  assert.equal(await file.text(), "app");
  assert.equal(await (await site.ask("/")).text(), "the page");
  assert.deepEqual(site.passedOn, []);
});

test("a file that no release has is answered 404, is not passed on, and may be there the next time", async (t) => {
  const site = startSite(t, {});

  const missing = await site.ask(`${HOME}app.js`);

  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("cache-control"), "no-store");
  assert.deepEqual(site.passedOn, []);
});

test("any other address that is not there is passed on", async (t) => {
  const site = startSite(t, {});

  for (const path of ["/learn", "/generate", "/app.js", "/research"]) {
    assert.equal(await (await site.ask(path)).text(), "the server behind the name", path);
  }
  assert.deepEqual(site.passedOn, ["/learn", "/generate", "/app.js", "/research"]);
});
