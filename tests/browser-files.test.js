import assert from "node:assert/strict";
import test from "node:test";

import { createBrowserFiles, READ_ONLY_MESSAGE } from "../web/browser-files.js";

const ARCHIVE = "crop-originals-signs-app";

// A folder in memory with the part of the browser's directory interface that the module uses.
function memoryDirectory(name, contents = {}) {
  const files = new Map();
  const directories = new Map();
  let clock = 1000;

  function put(fileName, parts) {
    clock += 1;
    files.set(fileName, new File(parts, fileName, { lastModified: clock }));
  }

  function fileHandle(fileName) {
    return {
      kind: "file",
      name: fileName,
      getFile: async () => files.get(fileName),
      async createWritable() {
        const parts = [];
        return {
          write: async (content) => { parts.push(content); },
          close: async () => put(fileName, parts),
        };
      },
    };
  }

  for (const [fileName, text] of Object.entries(contents)) put(fileName, [text]);
  return {
    kind: "directory",
    name,
    directories,
    put: (fileName, text) => put(fileName, [text]),
    async texts() {
      const entries = await Promise.all([...files].map(async ([fileName, file]) => [fileName, await file.text()]));
      return Object.fromEntries(entries);
    },
    async *values() {
      for (const fileName of [...files.keys()]) yield fileHandle(fileName);
      yield* directories.values();
    },
    async getFileHandle(fileName, { create = false } = {}) {
      if (directories.has(fileName)) throw new DOMException("a folder", "TypeMismatchError");
      if (!files.has(fileName)) {
        if (!create) throw new DOMException("missing", "NotFoundError");
        put(fileName, []);
      }
      return fileHandle(fileName);
    },
    async getDirectoryHandle(directoryName, { create = false } = {}) {
      if (!directories.has(directoryName)) {
        if (!create) throw new DOMException("missing", "NotFoundError");
        directories.set(directoryName, memoryDirectory(directoryName));
      }
      return directories.get(directoryName);
    },
    async removeEntry(fileName) {
      if (!files.delete(fileName)) throw new DOMException("missing", "NotFoundError");
    },
  };
}

// The "address" of a cropped picture is simply its text.
function createHarness(directories, { croppedType = "image/png", ...options } = {}) {
  const created = [];
  const revoked = [];
  const chosen = [...directories];
  const browserFiles = createBrowserFiles({
    windowRef: { showDirectoryPicker: async () => chosen.shift() },
    documentRef: {},
    urlApi: {
      createObjectURL() {
        created.push(`blob:${created.length + 1}`);
        return created.at(-1);
      },
      revokeObjectURL: (url) => revoked.push(url),
    },
    fetchImpl: async (text) => ({ blob: async () => new Blob([text], { type: croppedType }) }),
    ...options,
  });
  return { browserFiles, revoked };
}

async function openFolder(directory, options) {
  const { browserFiles } = createHarness([directory], options);
  await browserFiles.chooseFolder();
  const { items } = await browserFiles.scan();
  return { browserFiles, items: Object.fromEntries(items.map((item) => [item.name, item])) };
}

test("browser file scans filter entries and release object URLs", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "png", "notes.txt": "text" });
  const { browserFiles, revoked } = createHarness([directory]);
  assert.equal(browserFiles.isActive(), false);

  assert.equal(await browserFiles.chooseFolder(), true);
  const first = await browserFiles.scan();
  assert.deepEqual([first.folder, first.writable, first.items.length], ["practice", true, 1]);
  assert.equal(first.items[0].name, "symbol.png");
  assert.equal(first.items[0].url, "blob:1");
  assert.equal(browserFiles.canWrite(first.items[0]), true);

  await browserFiles.scan();
  assert.deepEqual(revoked, ["blob:1"]);
  assert.equal(browserFiles.isActive(), true);
  assert.equal(browserFiles.canRescan(), true);
});

test("a generated set shows the pictures of all its fonts and crops each in its own folder", async () => {
  const set = memoryDirectory("Lesson", { "manifest.json": "{}" });
  for (const font of ["knmaiyuan", "yozai"]) {
    (await set.getDirectoryHandle(font, { create: true })).put("001.png", font);
  }
  (await set.getDirectoryHandle(ARCHIVE, { create: true })).put("001.png", "original");
  const { browserFiles } = createHarness([set]);
  await browserFiles.chooseFolder();
  const { items } = await browserFiles.scan();
  assert.deepEqual(items.map((item) => item.folder), ["Lesson/knmaiyuan", "Lesson/yozai"]);

  await browserFiles.saveCrop(items[1], "cropped");
  assert.deepEqual(await set.directories.get("knmaiyuan").texts(), { "001.png": "knmaiyuan" });
  assert.deepEqual(await set.directories.get("yozai").texts(), { "001.png": "cropped" });
});

test("only the newest of two scans keeps its addresses", async () => {
  const { browserFiles, revoked } = createHarness([memoryDirectory("practice", { "symbol.png": "png" })]);
  await browserFiles.chooseFolder();
  const [older, newer] = await Promise.all([browserFiles.scan(), browserFiles.scan()]);
  assert.deepEqual(revoked, [older.items[0].url]);
  assert.notEqual(newer.items[0].url, older.items[0].url);
});

test("a crop goes to the folder the picture was read from, not to the one shown now", async () => {
  const first = memoryDirectory("first", { "symbol.png": "first original" });
  const second = memoryDirectory("second", { "symbol.png": "second original" });
  const { browserFiles } = createHarness([first, second]);
  await browserFiles.chooseFolder();
  const [item] = (await browserFiles.scan()).items;
  await browserFiles.chooseFolder();
  await browserFiles.scan();

  const saved = await browserFiles.saveCrop(item, "cropped");
  assert.equal(saved.item.folder, "first");
  assert.deepEqual(await first.texts(), { "symbol.png": "cropped" });
  assert.deepEqual(await second.texts(), { "symbol.png": "second original" });
});

test("two crops of one file keep both originals", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "original" });
  const { browserFiles, items } = await openFolder(directory);

  const first = await browserFiles.saveCrop(items["symbol.png"], "first crop");
  const second = await browserFiles.saveCrop(first.item, "second crop");

  assert.equal(first.archivedPath, `practice/${ARCHIVE}/symbol.png`);
  assert.equal(second.archivedPath, `practice/${ARCHIVE}/symbol-2.png`);
  assert.deepEqual(await directory.texts(), { "symbol.png": "second crop" });
  assert.deepEqual(await directory.directories.get(ARCHIVE).texts(), {
    "symbol.png": "original",
    "symbol-2.png": "first crop",
  });
});

test("a crop is refused when the file has changed since it was opened", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "original" });
  const { browserFiles, items } = await openFolder(directory);
  // The same length: only the date tells that the contents are different.
  directory.put("symbol.png", "ORIGINAL");
  await assert.rejects(browserFiles.saveCrop(items["symbol.png"], "cropped"), /has changed since it was opened/);
  assert.deepEqual(await directory.texts(), { "symbol.png": "ORIGINAL" });
  assert.equal(directory.directories.size, 0);
});

test("an empty or foreign cropped picture is refused", async () => {
  for (const [content, croppedType] of [["", "image/png"], ["<html>", "text/html"]]) {
    const directory = memoryDirectory("practice", { "symbol.png": "original" });
    const { browserFiles, items } = await openFolder(directory, { croppedType });
    await assert.rejects(browserFiles.saveCrop(items["symbol.png"], content), /cropped picture is empty/);
    assert.deepEqual(await directory.texts(), { "symbol.png": "original" });
    assert.equal(directory.directories.size, 0);
  }
});

test("a crop that becomes PNG never replaces another picture", async () => {
  const directory = memoryDirectory("practice", { "symbol.svg": "<svg/>", "symbol.png": "neighbour" });
  const { browserFiles, items } = await openFolder(directory);
  const saved = await browserFiles.saveCrop(items["symbol.svg"], "cropped");
  assert.equal(saved.item.name, "symbol-2.png");
  assert.equal(saved.leftover, "");
  assert.deepEqual(await directory.texts(), { "symbol.png": "neighbour", "symbol-2.png": "cropped" });
  assert.deepEqual(await directory.directories.get(ARCHIVE).texts(), { "symbol.svg": "<svg/>" });
});

// A browser without direct access to folders hands over a list of files.
function selectFiles(paths) {
  const selected = paths.map((path) => ({
    name: path.split("/").at(-1),
    webkitRelativePath: path,
    size: 3,
  }));
  return createHarness([], {
    windowRef: {},
    documentRef: {
      createElement: () => {
        const listeners = {};
        return {
          files: selected,
          addEventListener(type, listener) { listeners[type] = listener; },
          click() { listeners.change(); },
        };
      },
    },
  }).browserFiles;
}

test("a generated set is recognised in a list of files too", async () => {
  const browserFiles = selectFiles(["Lesson/manifest.json", "Lesson/yozai/001.png", `Lesson/${ARCHIVE}/001.png`]);
  await browserFiles.chooseFolder();
  assert.deepEqual((await browserFiles.scan()).items.map((item) => item.folder), ["Lesson/yozai"]);
});

test("a browser that only reads folders lists the top level and refuses a crop", async () => {
  const browserFiles = selectFiles(["practice/symbol.png", `practice/${ARCHIVE}/symbol.png`, "practice/notes.txt"]);
  assert.equal(await browserFiles.chooseFolder(), true);
  const { folder, items, writable } = await browserFiles.scan();
  assert.deepEqual([folder, items.length, writable], ["practice", 1, false]);
  assert.equal(browserFiles.canRescan(), false);
  assert.equal(browserFiles.canWrite(items[0]), false);
  await assert.rejects(browserFiles.saveCrop(items[0], "cropped"), { message: READ_ONLY_MESSAGE });
});
