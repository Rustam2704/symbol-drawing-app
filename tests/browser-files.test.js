import assert from "node:assert/strict";
import test from "node:test";

import { createBrowserFiles, READ_ONLY_MESSAGE } from "../web/browser-files.js";

const ARCHIVE = "crop-originals-signs-app";

// A folder in memory with the part of the browser's directory interface that the module uses.
function memoryDirectory(name, contents = {}) {
  const files = new Map();
  const directories = new Map();
  const unreadable = new Set();
  // Name -> "write" (the write fails) or "cut" (the file is replaced but comes out short).
  const failing = new Map();
  const aborted = [];
  let clock = 1000;
  // Set by a test to do something in the middle of a read or a write.
  const hooks = {};

  function put(fileName, parts, date) {
    clock += 1;
    files.set(fileName, new File(parts, fileName, { lastModified: date ?? clock }));
  }

  function fileHandle(fileName) {
    return {
      kind: "file",
      name: fileName,
      getFile: async () => {
        await hooks.read?.();
        if (unreadable.has(fileName) || !files.has(fileName)) throw new DOMException("gone", "NotFoundError");
        return files.get(fileName);
      },
      async createWritable() {
        const parts = [];
        return {
          write: async (content) => {
            hooks.write?.(fileName);
            if (failing.get(fileName) === "write") throw new DOMException("disk full", "QuotaExceededError");
            parts.push(content);
          },
          close: async () => put(fileName, failing.get(fileName) === "cut" ? [] : parts),
          abort: async () => { aborted.push(fileName); },
        };
      },
    };
  }

  for (const [fileName, text] of Object.entries(contents)) put(fileName, [text]);
  return {
    kind: "directory",
    name,
    directories,
    unreadable,
    failing,
    aborted,
    put: (fileName, text, date) => put(fileName, [text], date),
    hooks,
    date: (fileName) => files.get(fileName).lastModified,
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
      const folder = directories.get(fileName);
      if (folder && !Object.keys(await folder.texts()).length) {
        directories.delete(fileName);
        return;
      }
      if (!files.delete(fileName)) throw new DOMException("missing", "NotFoundError");
    },
  };
}

const setManifest = (...fonts) => JSON.stringify({
  characters: ["人"],
  files: Object.fromEntries(fonts.map((font) => [font, []])),
});

// Web Locks in memory: requests for one name run one after another.
function memoryLocks() {
  const queues = new Map();
  return {
    request(name, run) {
      const result = (queues.get(name) ?? Promise.resolve()).then(run);
      queues.set(name, result.catch(() => {}));
      return result;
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
  return { browserFiles, created, revoked };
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

test("a file that is in no list gets no address, and the lists keep and release their own", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "png" });
  const { browserFiles, created, revoked } = createHarness([directory]);
  const dropped = ["first.png", "second.svg", "third.pdf"].map((name) => new File([name], name));
  for (const file of dropped) {
    const item = browserFiles.makeSingleItem(file);
    assert.equal(item.url, "");
    assert.equal(await browserFiles.getFile(item), file);
  }
  assert.deepEqual([created, revoked], [[], []]);

  await browserFiles.chooseFolder();
  const { items } = await browserFiles.scan();
  assert.equal(items[0].url, "blob:1");
  browserFiles.makeSingleItem(dropped[0]);
  assert.deepEqual([created, revoked], [["blob:1"], []]);
  await browserFiles.scan();
  assert.deepEqual([created, revoked], [["blob:1", "blob:2"], ["blob:1"]]);
});

test("a generated set shows the pictures of all its fonts and crops each in its own folder", async () => {
  const set = memoryDirectory("Lesson", { "manifest.json": setManifest("knmaiyuan", "yozai") });
  for (const font of ["knmaiyuan", "yozai"]) {
    (await set.getDirectoryHandle(font, { create: true })).put("001.png", font);
  }
  (await set.getDirectoryHandle(ARCHIVE, { create: true })).put("001.png", "original");
  (await set.getDirectoryHandle("notes", { create: true })).put("001.png", "not a font");
  const { browserFiles } = createHarness([set]);
  await browserFiles.chooseFolder();
  const { items } = await browserFiles.scan();
  assert.deepEqual(items.map((item) => item.folder), ["Lesson/knmaiyuan", "Lesson/yozai"]);

  await browserFiles.saveCrop(items[1], "cropped");
  assert.deepEqual(await set.directories.get("knmaiyuan").texts(), { "001.png": "knmaiyuan" });
  assert.deepEqual(await set.directories.get("yozai").texts(), { "001.png": "cropped" });
});

test("a picture beside the font folders does not belong to a set, in an ordinary folder it is listed", async () => {
  // A set whose list of fonts is empty is a set, too.
  for (const [manifest, expected] of [
    [setManifest("yozai"), ["Lesson/yozai/001.png"]],
    [setManifest(), []],
    ["{}", ["Lesson/root.png"]],
  ]) {
    const folder = memoryDirectory("Lesson", { "root.png": "root", "manifest.json": manifest });
    (await folder.getDirectoryHandle("yozai", { create: true })).put("001.png", "yozai");
    const { browserFiles } = createHarness([folder]);
    const listed = selectFiles(["Lesson/root.png", "Lesson/manifest.json", "Lesson/yozai/001.png"], manifest);
    for (const files of [browserFiles, listed]) {
      await files.chooseFolder();
      const { items } = await files.scan();
      assert.deepEqual(items.map((item) => `${item.folder}/${item.name}`), expected);
    }
  }
});

test("nothing is read before something has been chosen", async () => {
  const cancelled = createBrowserFiles({
    windowRef: {},
    documentRef: {
      createElement: () => ({
        addEventListener(type, listener) { if (type === "cancel") this.cancel = listener; },
        click() { this.cancel(); },
      }),
    },
    urlApi: { createObjectURL: () => assert.fail("there is no file"), revokeObjectURL() {} },
  });
  assert.equal(await cancelled.scan(), null);
  assert.equal(await cancelled.chooseFiles(), false);
  assert.equal(await cancelled.chooseFolder(), false);
  assert.equal(await cancelled.scan(), null);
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

  assert.deepEqual([first.archivedFolder, first.archivedName], [ARCHIVE, "symbol.png"]);
  assert.deepEqual([second.archivedFolder, second.archivedName], [ARCHIVE, "symbol-2.png"]);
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

// The browser's file input: a click hands over what "picked" gives at that moment.
function fileInput(picked) {
  return {
    createElement: () => {
      const listeners = {};
      return {
        files: picked(),
        addEventListener(type, listener) { listeners[type] = listener; },
        click() { listeners.change(); },
      };
    },
  };
}

// A browser without direct access to folders hands over a list of files.
function selectFiles(paths, manifest = setManifest("yozai"), manifestSize = 3) {
  const content = new Blob([manifest]);
  const selected = paths.map((path) => ({
    name: path.split("/").at(-1),
    webkitRelativePath: path,
    size: path.endsWith("/manifest.json") ? manifestSize : 3,
    text: () => content.text(),
    arrayBuffer: () => content.arrayBuffer(),
  }));
  return createHarness([], {
    windowRef: {},
    documentRef: fileInput(() => selected),
  }).browserFiles;
}

test("a generated set is recognised in a list of files too", async () => {
  const browserFiles = selectFiles(["Lesson/manifest.json", "Lesson/yozai/001.png", `Lesson/${ARCHIVE}/001.png`, "Lesson/notes/001.png"]);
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

test("Crop is off for a file that came alone because of that, if the folder list would give it", async () => {
  const cameAlone = "This file was opened without its folder, so Crop is off. Open it from the folder list to crop it.";
  const file = new File(["png"], "symbol.png");
  const writing = createHarness([]).browserFiles;
  const reading = selectFiles(["practice/symbol.png"]);
  await reading.chooseFolder();
  const { items: [listed] } = await reading.scan();

  assert.equal(reading.whyReadOnly(reading.makeSingleItem(file), { hasServer: true }), cameAlone);
  assert.equal(writing.whyReadOnly(writing.makeSingleItem(file), { hasServer: false }), cameAlone);
  assert.equal(reading.whyReadOnly(reading.makeSingleItem(file), { hasServer: false }), READ_ONLY_MESSAGE);
  assert.equal(reading.whyReadOnly(listed, { hasServer: false }), READ_ONLY_MESSAGE);
  assert.equal(reading.whyReadOnly(listed, { hasServer: true }), READ_ONLY_MESSAGE);
});

test("a foreign manifest does not turn a folder into a set", async () => {
  const paths = ["../x", "..", "/abs", "a/b", "a\\b", ".", "", "C:", ".. "];
  const foreign = [
    '{"name": "extension"}', '{"characters": [], "files": ["a"]}', "not JSON", "null",
    '{"characters": [1], "files": {}}', '{"characters": [], "fonts": "x", "files": {}}',
    '{"characters": [], "fonts": [[]], "files": {}}', '{"characters": [], "fonts": null, "files": {}}', '{"characters": [], "files": {"node_modules": [1]}}',
    '{"characters": [], "files": {"node_modules": [{"character": "人"}]}}',
    '{"characters": [], "files": {"node_modules": [{"character": "人", "name": 1}]}}',
  ];
  for (const manifest of [...foreign, ...paths.map((path) => setManifest("node_modules", path))]) {
    const project = memoryDirectory("project", { "manifest.json": manifest, "icon.png": "icon" });
    (await project.getDirectoryHandle("node_modules", { create: true })).put("logo.png", "logo");
    const { items } = await openFolder(project);
    assert.deepEqual(Object.keys(items), ["icon.png"]);

    const listed = selectFiles(["project/manifest.json", "project/icon.png", "project/node_modules/logo.png"], manifest);
    await listed.chooseFolder();
    assert.deepEqual((await listed.scan()).items.map((item) => item.name), ["icon.png"]);
  }
});

test("only valid UTF-8 with JSON of the standard makes a set, a byte order mark is allowed", async () => {
  const written = Buffer.from(setManifest("yozai"));
  const withNote = (value) => Buffer.concat([Buffer.from('{"note": ['), value, Buffer.from("], "), written.subarray(1)]);
  const inSet = ["Lesson/yozai/001.png"];
  const inFolder = ["Lesson/root.png"];
  for (const [title, manifest, expected] of [
    ["a number", withNote(Buffer.from("1")), inSet],
    ["a byte order mark", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), written]), inSet],
    ["NaN", withNote(Buffer.from("NaN")), inFolder],
    ["Infinity", withNote(Buffer.from("Infinity")), inFolder],
    ["-Infinity", withNote(Buffer.from("-Infinity")), inFolder],
    ["a byte that is no UTF-8", withNote(Buffer.from([0x22, 0xff, 0x22])), inFolder],
    ["NaN as a text", withNote(Buffer.from('"NaN"')), inSet],
    ["nan", withNote(Buffer.from("nan")), inFolder],
    ["a number beyond all numbers", withNote(Buffer.from("1e999")), inSet],
    ["half a pair as an escape", withNote(Buffer.from('"\\ud800"')), inSet],
    ["an overlong form", withNote(Buffer.from([0x22, 0xc0, 0x80, 0x22])), inFolder],
    ["half a pair as bytes", withNote(Buffer.from([0x22, 0xed, 0xa0, 0x80, 0x22])), inFolder],
    ["two byte order marks", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf]), written]), inFolder],
    ["UTF-16", Buffer.from(`\ufeff${written}`, "utf16le"), inFolder],
    ["a sign cut off at the end", Buffer.concat([written, Buffer.from([0xe4, 0xba])]), inFolder],
    ["an empty file", Buffer.from(""), inFolder],
    ["a line break in a font's name", Buffer.from(setManifest("yozai", "a\n")), inSet],
    ["a font's name of dots and spaces", Buffer.from(setManifest("yozai", ". .")), inFolder],
  ]) {
    const folder = memoryDirectory("Lesson", { "root.png": "root", "manifest.json": manifest });
    (await folder.getDirectoryHandle("yozai", { create: true })).put("001.png", "yozai");
    const { browserFiles } = createHarness([folder]);
    const listed = selectFiles(["Lesson/root.png", "Lesson/manifest.json", "Lesson/yozai/001.png"], manifest);
    for (const [way, files] of [["folder", browserFiles], ["list of files", listed]]) {
      await files.chooseFolder();
      const { items } = await files.scan();
      assert.deepEqual(items.map((item) => `${item.folder}/${item.name}`), expected, `${title}, ${way}`);
    }
  }
});

test("a manifest larger than a set's can be is not read", async () => {
  const LIMIT = 16 * 1024 * 1024;
  const paths = ["project/manifest.json", "project/icon.png", "project/node_modules/logo.png"];
  for (const [size, expected] of [[LIMIT, ["logo.png"]], [LIMIT + 1, ["icon.png"]]]) {
    const listed = selectFiles(paths, setManifest("node_modules"), size);
    await listed.chooseFolder();
    assert.deepEqual((await listed.scan()).items.map((item) => item.name), expected);
  }
});

test("a manifest of more than a hundred levels is no set's, an integer of any length is a number", async () => {
  const paths = ["project/manifest.json", "project/icon.png", "project/node_modules/logo.png"];
  // The manifest itself is the first level.
  const nested = (levels) => "[".repeat(levels - 1) + "]".repeat(levels - 1);
  const nestedObjects = (levels) => '{"a":'.repeat(levels - 1) + "1" + "}".repeat(levels - 1);
  for (const [title, note, expected] of [
    ["100 lists", nested(100), ["logo.png"]],
    ["101 lists", nested(101), ["icon.png"]],
    ["100 objects", nestedObjects(100), ["logo.png"]],
    ["101 objects", nestedObjects(101), ["icon.png"]],
    ["100000 lists", nested(100000), ["icon.png"]],
    ["5000 digits", "1".repeat(5000), ["logo.png"]],
  ]) {
    const listed = selectFiles(paths, setManifest("node_modules").replace("{", `{"note": ${note}, `));
    await listed.chooseFolder();
    assert.deepEqual((await listed.scan()).items.map((item) => item.name), expected, title);
  }
});

test("an entry that cannot be read is left out of the list", async () => {
  const directory = memoryDirectory("practice", { "gone.png": "gone", "kept.png": "kept" });
  directory.unreadable.add("gone.png");
  const { items } = await openFolder(directory);
  assert.deepEqual(Object.keys(items), ["kept.png"]);
});

test("overlapping crops from two tabs keep both originals and both results", async () => {
  const directory = memoryDirectory("practice", { "symbol.svg": "<svg/>", "symbol.gif": "gif" });
  const lockManager = memoryLocks();
  const first = await openFolder(directory, { lockManager });
  const second = await openFolder(directory, { lockManager });

  await Promise.all([
    first.browserFiles.saveCrop(first.items["symbol.svg"], "from svg"),
    second.browserFiles.saveCrop(second.items["symbol.gif"], "from gif"),
  ]);
  assert.deepEqual(await directory.texts(), { "symbol.png": "from svg", "symbol-2.png": "from gif" });
  assert.deepEqual(await directory.directories.get(ARCHIVE).texts(), { "symbol.svg": "<svg/>", "symbol.gif": "gif" });
});

test("the second of two overlapping crops of one picture is refused, the original stays", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "original" });
  const lockManager = memoryLocks();
  const first = await openFolder(directory, { lockManager });
  const second = await openFolder(directory, { lockManager });

  const [done, refused] = await Promise.allSettled([
    first.browserFiles.saveCrop(first.items["symbol.png"], "first crop"),
    second.browserFiles.saveCrop(second.items["symbol.png"], "second"),
  ]);
  assert.equal(done.status, "fulfilled");
  assert.match(refused.reason.message, /has changed since it was opened/);
  assert.deepEqual(await directory.texts(), { "symbol.png": "first crop" });
  assert.deepEqual(await directory.directories.get(ARCHIVE).texts(), { "symbol.png": "original" });
});

test("a failed write aborts its stream and leaves no extra copy", async () => {
  for (const [name, target] of [["symbol.png", "symbol.png"], ["symbol.svg", "symbol.png"]]) {
    const directory = memoryDirectory("practice", { [name]: "original" });
    const { browserFiles, items } = await openFolder(directory);
    directory.failing.set(target, "write");
    await assert.rejects(browserFiles.saveCrop(items[name], "cropped"), { name: "QuotaExceededError" });
    assert.deepEqual(directory.aborted, [target]);
    assert.deepEqual(await directory.texts(), { [name]: "original" });
    assert.equal(directory.directories.size, 0);
  }
});

test("a failed write removes only its own copy, and none if the file itself was spoilt", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "original" });
  const archive = await directory.getDirectoryHandle(ARCHIVE, { create: true });
  archive.put("symbol.png", "older");
  const { browserFiles, items } = await openFolder(directory);

  directory.failing.set("symbol.png", "write");
  await assert.rejects(browserFiles.saveCrop(items["symbol.png"], "cropped"), { name: "QuotaExceededError" });
  assert.deepEqual(await archive.texts(), { "symbol.png": "older" });

  directory.failing.set("symbol.png", "cut");
  await assert.rejects(browserFiles.saveCrop(items["symbol.png"], "cropped"), /not written completely/);
  assert.deepEqual(await archive.texts(), { "symbol.png": "older", "symbol-2.png": "original" });
});

test("a crop is refused when only the size tells that the file has changed", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "original" });
  const { browserFiles, items } = await openFolder(directory);
  directory.put("symbol.png", "longer contents", directory.date("symbol.png"));
  await assert.rejects(browserFiles.saveCrop(items["symbol.png"], "cropped"), /has changed since/);
  assert.deepEqual(await directory.texts(), { "symbol.png": "longer contents" });
});

test("the archived original stays when the file changed during a failed crop", async () => {
  for (const [text, sameDate] of [["ORIGINAL", false], ["cut", true]]) {
    const directory = memoryDirectory("practice", { "symbol.png": "original" });
    const { browserFiles, items } = await openFolder(directory);
    const date = directory.date("symbol.png");
    directory.hooks.write = () => {
      directory.put("symbol.png", text, sameDate ? date : undefined);
      throw new Error("failed");
    };
    await assert.rejects(browserFiles.saveCrop(items["symbol.png"], "cropped"), /failed/);
    assert.deepEqual(await directory.directories.get(ARCHIVE).texts(), { "symbol.png": "original" });
  }
});

test("a failed crop keeps an archive folder that was there before", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "original" });
  await directory.getDirectoryHandle(ARCHIVE, { create: true });
  const { browserFiles, items } = await openFolder(directory);
  directory.failing.set("symbol.png", "write");
  await assert.rejects(browserFiles.saveCrop(items["symbol.png"], "cropped"), { name: "QuotaExceededError" });
  assert.equal(directory.directories.has(ARCHIVE), true);
});

test("a folder with the wanted name makes the new file take a number", async () => {
  const directory = memoryDirectory("practice", { "symbol.svg": "<svg/>" });
  await directory.getDirectoryHandle("symbol.png", { create: true });
  const { browserFiles, items } = await openFolder(directory);
  const saved = await browserFiles.saveCrop(items["symbol.svg"], "cropped");
  assert.equal(saved.item.name, "symbol-2.png");
});

test("a name that cannot be checked is not taken for free", async () => {
  const directory = memoryDirectory("practice", { "symbol.svg": "<svg/>", "symbol.png": "neighbour" });
  const { browserFiles, items } = await openFolder(directory);
  const getFileHandle = directory.getFileHandle;
  directory.getFileHandle = async (name, options) => {
    if (name === "symbol.png" && !options?.create) throw new DOMException("locked", "NotReadableError");
    return getFileHandle(name, options);
  };
  await assert.rejects(browserFiles.saveCrop(items["symbol.svg"], "cropped"), { name: "NotReadableError" });
  assert.deepEqual(await directory.texts(), { "symbol.svg": "<svg/>", "symbol.png": "neighbour" });
});

test("a crop that is not PNG, or of a .PNG file, keeps the file name", async () => {
  for (const [name, croppedType] of [["symbol.jpg", "image/jpeg"], ["symbol.PNG", "image/png"]]) {
    const directory = memoryDirectory("practice", { [name]: "original" });
    const { browserFiles, items } = await openFolder(directory, { croppedType });
    await browserFiles.saveCrop(items[name], "cropped");
    assert.deepEqual(await directory.texts(), { [name]: "cropped" });
  }
});

test("an old file that cannot be removed is reported", async () => {
  const directory = memoryDirectory("practice", { "symbol.svg": "<svg/>" });
  const { browserFiles, items } = await openFolder(directory);
  directory.removeEntry = async () => { throw new DOMException("locked", "NoModificationAllowedError"); };
  const saved = await browserFiles.saveCrop(items["symbol.svg"], "cropped");
  assert.equal(saved.leftover, "symbol.svg");
});

test("the original is archived beside its picture, not in the folder shown now", async () => {
  const first = memoryDirectory("first", { "symbol.svg": "<svg/>" });
  const second = memoryDirectory("second", {});
  const { browserFiles } = createHarness([first, second]);
  await browserFiles.chooseFolder();
  const [item] = (await browserFiles.scan()).items;
  await browserFiles.chooseFolder();
  await browserFiles.saveCrop(item, "cropped");
  assert.deepEqual(await second.texts(), {});
  assert.equal(second.directories.size, 0);
  assert.deepEqual(await first.directories.get(ARCHIVE).texts(), { "symbol.svg": "<svg/>" });
});

test("an older scan that ends last does not take the newer list's addresses", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "png" });
  const { browserFiles, revoked } = createHarness([directory]);
  await browserFiles.chooseFolder();
  let release;
  directory.hooks.read = () => new Promise((resolve) => { release = resolve; });
  const olderScan = browserFiles.scan();
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  directory.hooks.read = undefined;
  const newer = await browserFiles.scan();
  release();
  const older = await olderScan;
  assert.notEqual(older.items[0].url, newer.items[0].url);
  assert.deepEqual(revoked, [older.items[0].url]);
});

test("a failed scan leaves the shown list's addresses", async () => {
  const directory = memoryDirectory("practice", { "symbol.png": "png" });
  const { browserFiles, revoked } = createHarness([directory]);
  await browserFiles.chooseFolder();
  await browserFiles.scan();
  directory.values = () => { throw new DOMException("gone", "NotFoundError"); };
  await assert.rejects(browserFiles.scan());
  assert.deepEqual(revoked, []);
});

test("a font folder that cannot be read does not hide the others", async () => {
  const set = memoryDirectory("Lesson", { "manifest.json": setManifest("a", "b") });
  const broken = await set.getDirectoryHandle("a", { create: true });
  broken.values = () => { throw new DOMException("gone", "NotFoundError"); };
  (await set.getDirectoryHandle("b", { create: true })).put("001.png", "b");
  const { items } = await openFolder(set);
  assert.deepEqual(Object.keys(items), ["001.png"]);
});

test("a manifest without characters or without lists of entries names no font", async () => {
  for (const manifest of ['{"files": {"extra": []}}', '{"characters": [], "files": {"extra": "x"}}']) {
    const project = memoryDirectory("project", { "manifest.json": manifest, "icon.png": "icon" });
    (await project.getDirectoryHandle("extra", { create: true })).put("logo.png", "logo");
    const { items } = await openFolder(project);
    assert.deepEqual(Object.keys(items), ["icon.png"]);
  }
});

test("the archive is never a font, even when a manifest names it", async () => {
  const set = memoryDirectory("Lesson", { "manifest.json": setManifest(ARCHIVE) });
  (await set.getDirectoryHandle(ARCHIVE, { create: true })).put("001.png", "original");
  const { items } = await openFolder(set);
  assert.deepEqual(Object.keys(items), []);
});

test("a list of files leaves out deeper folders and obeys only the top manifest", async () => {
  const deep = selectFiles(["Lesson/manifest.json", "Lesson/yozai/old/001.png", "Lesson/yozai/001.png"]);
  await deep.chooseFolder();
  assert.deepEqual((await deep.scan()).items.map((item) => item.folder), ["Lesson/yozai"]);
  const nested = selectFiles(["Lesson/sub/manifest.json", "Lesson/yozai/001.png"]);
  await nested.chooseFolder();
  assert.deepEqual((await nested.scan()).items, []);
});

test("a cancelled choice leaves the former one, a new choice replaces it", async () => {
  let picked = [];
  const directory = memoryDirectory("practice", { "symbol.png": "png" });
  let cancelPicker = false;
  const { browserFiles } = createHarness([], {
    windowRef: {
      showDirectoryPicker: async () => {
        if (cancelPicker) throw new DOMException("closed", "AbortError");
        return directory;
      },
    },
    documentRef: fileInput(() => picked),
  });
  const names = async () => (await browserFiles.scan()).items.map((item) => item.name);
  await browserFiles.chooseFolder();
  cancelPicker = true;
  await assert.rejects(browserFiles.chooseFolder(), { name: "AbortError" });
  assert.equal(await browserFiles.chooseFiles(), false);
  assert.deepEqual(await names(), ["symbol.png"]);
  picked = [new File(["x"], "picked.png")];
  assert.equal(await browserFiles.chooseFiles(), true);
  assert.deepEqual(await names(), ["picked.png"]);
});

test("a cancelled folder input leaves the former choice", async () => {
  let picked = [new File(["x"], "picked.png")];
  const { browserFiles } = createHarness([], {
    windowRef: {},
    documentRef: fileInput(() => picked),
  });
  await browserFiles.chooseFolder();
  picked = [];
  assert.equal(await browserFiles.chooseFolder(), false);
  assert.equal(await browserFiles.chooseFiles(), false);
  assert.equal((await browserFiles.scan()).items.length, 1);
});
