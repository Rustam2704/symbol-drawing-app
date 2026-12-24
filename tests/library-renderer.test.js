import assert from "node:assert/strict";
import test from "node:test";

import { createLibraryRenderer } from "../modules/library-renderer.js";

class FakeElement {
  children = [];
  listeners = {};

  constructor(tagName) {
    this.tagName = tagName;
  }

  append(...nodes) {
    for (const node of nodes) this.children.push(...(node.tagName === "#fragment" ? node.children : [node]));
  }

  replaceChildren() {
    this.children = [];
  }

  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }
}

function createHarness(t, options = {}) {
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createDocumentFragment: () => new FakeElement("#fragment"),
  };
  t.after(() => { delete globalThis.document; });
  const container = new FakeElement("div");
  const selected = [];
  const renderer = createLibraryRenderer({
    container,
    getItemUrl: (item) => `${item.url}?v=1`,
    onSelectItem: (item) => selected.push(item),
    onSelectPdfPage: (page) => selected.push(page),
    renderPdfThumbnail() {},
    ...options,
  });
  return { container, renderer, selected };
}

test("library items show names without extensions and open on click", (t) => {
  const { container, renderer, selected } = createHarness(t);
  const items = [
    { name: "你-nǐ.png", type: "image", url: "/a.png" },
    { name: "book.pdf", type: "pdf", url: "/book.pdf" },
  ];
  renderer.renderItems(items);
  assert.deepEqual(container.children.map((button) => button.children.at(-1).textContent), ["你-nǐ", "book"]);
  assert.equal(container.children[0].children[0].src, "/a.png?v=1");
  container.children[1].listeners.click();
  assert.deepEqual(selected, [items[1]]);
});

test("an empty folder replaces the former list with a message", (t) => {
  const { container, renderer } = createHarness(t);
  renderer.renderItems([{ name: "a.png", type: "image", url: "/a.png" }]);
  renderer.renderItems([]);
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].className, "library-empty");
});

const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

test("page thumbnails are drawn after all pages are in the list", async (t) => {
  const drawn = [];
  const { container, renderer, selected } = createHarness(t, {
    renderPdfThumbnail(pageNumber, canvas) {
      drawn.push(pageNumber);
      assert.equal(container.children.length, 3);
      assert.equal(container.children[pageNumber - 1].children[0], canvas);
    },
  });
  renderer.renderPdfPages([1, 2, 3]);
  await settle();
  assert.deepEqual(drawn, [1, 2, 3]);
  container.children[1].listeners.click();
  assert.deepEqual(selected, [2]);
});

test("a list that is replaced takes its thumbnails with it", async (t) => {
  const begun = [];
  const { renderer } = createHarness(t, {
    renderPdfThumbnail: (pageNumber, canvas, signal) => new Promise((resolve) => {
      begun.push({ pageNumber, signal });
      signal.addEventListener("abort", resolve);
    }),
  });
  renderer.renderPdfPages([1, 2, 3, 4]);
  await settle();
  assert.deepEqual(begun.map(({ pageNumber }) => pageNumber), [1, 2]);

  for (const replaceList of [
    () => renderer.renderItems([{ name: "a.png", type: "image", url: "/a.png" }]),
    () => renderer.renderMessage("Scanning images..."),
  ]) {
    replaceList();
    await settle();
    assert.equal(begun.length, 2);
    assert.ok(begun.every(({ signal }) => signal.aborted));
  }

  renderer.renderPdfPages([1, 2, 3, 4]);
  await settle();
  assert.deepEqual(begun.slice(2).map(({ pageNumber }) => pageNumber), [1, 2]);
});
