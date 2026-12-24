import assert from "node:assert/strict";
import test from "node:test";

import { createLibraryPanel } from "../modules/library-panel.js";

function createHarness() {
  const shown = [];
  const panel = createLibraryPanel({
    renderFolder: () => shown.push("folder"),
    renderPages: () => shown.push("pages"),
  });
  return { panel, shown };
}

test("a folder that answers late does not take the pages away", () => {
  const { panel, shown } = createHarness();
  panel.updateFolder();
  panel.expectPages()();
  panel.updateFolder();
  assert.deepEqual(shown, ["folder", "pages"]);
  panel.showFolder();
  panel.updateFolder();
  assert.deepEqual(shown, ["folder", "pages", "folder", "folder"]);
});

test("while a PDF is being opened the folder goes on being shown", () => {
  const { panel, shown } = createHarness();
  panel.expectPages();
  panel.updateFolder();
  assert.deepEqual(shown, ["folder"]);
});

test("a PDF that opens after the user has asked for the folder does not take the folder away", () => {
  const { panel, shown } = createHarness();
  const showPages = panel.expectPages();
  panel.showFolder();
  showPages();
  assert.deepEqual(shown, ["folder"]);
});

test("the folder comes back when the PDF is closed, and only then", () => {
  const { panel, shown } = createHarness();
  panel.closePages();
  assert.deepEqual(shown, []);
  panel.expectPages()();
  panel.closePages();
  assert.deepEqual(shown, ["pages", "folder"]);
});
