import assert from "node:assert/strict";
import test from "node:test";

import { createLibraryApi, isServerAbsent } from "../modules/library-api.js";

function response({ ok = true, status = 200, json, text = "", buffer = new ArrayBuffer(0) }) {
  return {
    ok,
    status,
    async json() {
      if (json instanceof Error) throw json;
      return json;
    },
    async text() {
      return text;
    },
    async arrayBuffer() {
      return buffer;
    },
  };
}

function apiAnswering(answer) {
  return createLibraryApi({
    createUrl: (path) => path,
    fetchImpl: async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
}

test("listImages delegates URL creation and returns JSON", async () => {
  const calls = [];
  const api = createLibraryApi({
    createUrl: (path, params) => `${path}?dir=${params.dir}&from=${params.from}`,
    fetchImpl: async (...args) => {
      calls.push(args);
      return response({ json: { folder: "images", items: [] } });
    },
  });
  assert.deepEqual(await api.listImages("images"), { folder: "images", items: [] });
  assert.equal(calls[0][0], "/api/images?dir=images&from=");
  assert.deepEqual(calls[0][1], { cache: "no-store", signal: undefined });

  await api.listImages("study-sets/test", { fromLink: true });
  assert.equal(calls[1][0], "/api/images?dir=study-sets/test&from=link");
});

test("cropImage sends JSON and surfaces server errors", async () => {
  let request;
  const api = createLibraryApi({
    createUrl: () => "",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return response({ ok: false, status: 400, json: { ok: false, error: "Bad crop" } });
    },
  });
  const crop = { folder: "images", name: "a.png", version: "1f-3-a", dataUrl: "data:image/png;base64,AA==" };
  await assert.rejects(api.cropImage(crop), (error) => {
    assert.equal(error.message, "Bad crop");
    assert.equal(isServerAbsent(error), false);
    return true;
  });
  assert.equal(request.url, "/api/crop-image");
  assert.deepEqual(JSON.parse(request.options.body), crop);
});

test("a server that does not answer is told from a refused request", async () => {
  const answers = [new TypeError("fetch failed"), response({ status: 502, ok: false, json: new SyntaxError("<html>") })];
  for (const answer of answers) {
    await assert.rejects(apiAnswering(answer).listImages("images"), isServerAbsent);
  }
  await assert.rejects(
    apiAnswering(response({ ok: false, status: 500, json: {} })).listImages("images"),
    /The folder could not be read \(500\)/,
  );
});

test("a cancelled request stays a cancelled request", async () => {
  const cancelled = new DOMException("cancelled", "AbortError");
  for (const answer of [cancelled, response({ json: cancelled })]) {
    await assert.rejects(apiAnswering(answer).listImages("images"), { name: "AbortError" });
  }
});

test("file contents are read, and a missing file is an error", async () => {
  const buffer = new Uint8Array([60, 115, 118, 103, 47, 62]).buffer;
  assert.equal(await apiAnswering(response({ buffer })).readBuffer("/a.svg"), buffer);
  await assert.rejects(apiAnswering(response({ ok: false, status: 404 })).readBuffer("/a.pdf"), /File loading failed \(404\)/);
});

test("a file is asked for in a way that no link and no form can copy", async () => {
  const calls = [];
  const api = createLibraryApi({
    createUrl: () => assert.fail("the request has no parameters in its address"),
    fetchImpl: async (...args) => {
      calls.push(args);
      return response({ json: { ok: true, item: null, folder: "" } });
    },
  });
  assert.deepEqual(await api.selectFile({ dir: "images", x: 10, y: 20, more: "ignored" }), { ok: true, item: null, folder: "" });
  assert.deepEqual(calls, [["/api/select-file", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dir: "images", x: 10, y: 20 }),
  }]]);
});

