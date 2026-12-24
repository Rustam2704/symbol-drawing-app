import assert from "node:assert/strict";
import test from "node:test";

import {
  canCropSourceItem,
  createApiUrl,
  createVersionedFileUrl,
  isFolderOfItem,
  isSameFile,
  sortLibraryItems,
} from "../modules/library-utils.js";

test("createApiUrl encodes values, preserves numeric zero and drops empty ones", () => {
  assert.equal(
    createApiUrl("/api/file", { name: "你 好.png", page: 0, from: "", dir: undefined }, "http://localhost:5173"),
    "/api/file?name=%E4%BD%A0+%E5%A5%BD.png&page=0",
  );
});

test("the address of a file changes with its contents", () => {
  const item = { url: "/api/file?name=symbol.png", version: "1f-3-a", mtime: 2, size: 3 };
  assert.equal(createVersionedFileUrl(item), "/api/file?name=symbol.png&v=1f-3-a");
  assert.equal(createVersionedFileUrl({ ...item, version: "20-3-b" }), "/api/file?name=symbol.png&v=20-3-b");
  assert.equal(createVersionedFileUrl({ url: "/images/symbol.png", mtime: 2, size: 3 }), "/images/symbol.png");
  assert.equal(createVersionedFileUrl({ ...item, source: "browser", url: "blob:1" }), "blob:1");
});

test("a file is the same only in one folder and with unchanged contents", () => {
  const item = { source: "server", folder: "images", name: "symbol.png", version: "1f-3-a", mtime: 2, size: 3 };
  assert.equal(isSameFile(item, { ...item }), true);
  for (const change of [{ source: "browser" }, { folder: "other" }, { name: "b.png" }, { version: "20-3-b" }, { mtime: 4 }, { size: 5 }]) {
    assert.equal(isSameFile(item, { ...item, ...change }), false);
  }
  assert.equal(isSameFile(null, null), false);
});

test("a record names the folder of a file by its name or, as earlier versions did, by its full path", () => {
  const item = { folder: "images", folderPath: "/program/images" };
  assert.equal(isFolderOfItem("images", item), true);
  assert.equal(isFolderOfItem("/program/images", item), true);
  assert.equal(isFolderOfItem("/former/images", item), false);
  assert.equal(isFolderOfItem("/program", item), false);
  assert.equal(isFolderOfItem("", item), false);
  // A file of the browser has no path, and one that was dropped on the page has no folder either.
  assert.equal(isFolderOfItem("Lesson", { folder: "Lesson" }), true);
  assert.equal(isFolderOfItem(undefined, { folder: "Lesson" }), false);
});

test("library sorting is immutable and deterministic", () => {
  const items = [
    { name: "page10.png", mtime: 1 },
    { name: "page2.png", mtime: 2 },
    { name: "page1.png", mtime: 1 },
  ];
  assert.deepEqual(sortLibraryItems(items, "name").map((item) => item.name), ["page1.png", "page2.png", "page10.png"]);
  assert.deepEqual(items.map((item) => item.name), ["page10.png", "page2.png", "page1.png"]);
  assert.deepEqual(sortLibraryItems(items, "date").map((item) => item.name), ["page2.png", "page1.png", "page10.png"]);
});

test("only pictures can be cropped", () => {
  assert.equal(canCropSourceItem({ type: "image", name: "symbol.webp" }), true);
  assert.equal(canCropSourceItem({ type: "pdf", name: "symbol.pdf" }), false);
  assert.equal(canCropSourceItem(null), false);
});

test("the version is added as one encoded query value", () => {
  assert.equal(createVersionedFileUrl({ url: "/images/a.png", version: "1&b=2" }), "/images/a.png?v=1%26b%3D2");
});
