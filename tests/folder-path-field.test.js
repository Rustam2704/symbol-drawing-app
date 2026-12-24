import assert from "node:assert/strict";
import test from "node:test";

import { createFolderPathField } from "../modules/folder-path-field.js";

function createHarness(folder, { textBefore = "", hasFocus = false } = {}) {
  const listeners = {};
  const input = {
    value: textBefore,
    ownerDocument: {},
    addEventListener(type, listener) { listeners[type] = listener; },
    select() {},
    blur() {
      this.ownerDocument.activeElement = null;
      listeners.blur();
    },
  };
  if (hasFocus) input.ownerDocument.activeElement = input;
  const harness = { folder, input, chosen: [] };
  harness.field = createFolderPathField({
    input,
    getFolder: () => harness.folder,
    shorten: (path) => path.slice(-4),
    onChoose: (path) => harness.chosen.push(path),
  });
  harness.enter = () => {
    input.ownerDocument.activeElement = input;
    listeners.focus();
  };
  // The field loses the focus with its window and stays the active element of the page.
  harness.leaveWindow = () => listeners.blur();
  harness.press = (key) => listeners.keydown({ key });
  return harness;
}

test("the field shows a short path, and the full one while the user is in it", () => {
  const { enter, field, input } = createHarness("/home/pictures");
  field.show();
  assert.equal(input.value, "ures");
  enter();
  assert.equal(input.value, "/home/pictures");
  input.blur();
  assert.equal(input.value, "ures");
});

test("a path that was not changed chooses nothing, although another folder has been opened since", () => {
  const harness = createHarness("/folder-a");
  harness.enter();
  harness.folder = "/folder-b";
  harness.field.show();
  assert.equal(harness.input.value, "/folder-a");
  harness.input.blur();
  assert.deepEqual(harness.chosen, []);
  assert.equal(harness.input.value, "er-b");
});

test("a changed path is chosen, also the former one while another folder is wanted", () => {
  const harness = createHarness("/folder-b");
  harness.enter();
  harness.input.value = " /folder-a ";
  harness.press("a");
  assert.deepEqual(harness.chosen, []);
  harness.press("Enter");
  assert.deepEqual(harness.chosen, ["/folder-a"]);
});

test("a field entered before its owner started chooses only what is changed from then on", () => {
  for (const textBefore of ["", "/ho…res", "/typed-before"]) {
    const harness = createHarness("/folder-a", { textBefore, hasFocus: true });
    harness.field.show();
    assert.equal(harness.input.value, textBefore);
    harness.input.blur();
    assert.deepEqual(harness.chosen, []);
    assert.equal(harness.input.value, "er-a");
  }

  const harness = createHarness("/folder-a", { textBefore: "/fold", hasFocus: true });
  harness.input.value = "/folder-b";
  harness.press("Enter");
  assert.deepEqual(harness.chosen, ["/folder-b"]);
});

test("leaving a field whose entry was not seen chooses nothing", () => {
  const harness = createHarness("/home/pictures");
  harness.field.show();
  harness.input.blur();
  assert.deepEqual(harness.chosen, []);
  assert.equal(harness.input.value, "ures");
});

test("an empty path and the wanted folder itself choose nothing", () => {
  const harness = createHarness("/folder-a");
  for (const text of [" ", "/folder-a "]) {
    harness.enter();
    harness.input.value = text;
    harness.input.blur();
    assert.equal(harness.input.value, "er-a");
  }
  assert.deepEqual(harness.chosen, []);
});

test("switching to another window keeps the entry as it is until the field is really left", () => {
  const harness = createHarness("/home/pictures");
  harness.enter();
  harness.input.value = "/home/books/chin";
  harness.leaveWindow();
  harness.field.show();
  assert.deepEqual(harness.chosen, []);
  assert.equal(harness.input.value, "/home/books/chin");

  harness.enter();
  assert.equal(harness.input.value, "/home/books/chin");
  harness.input.value += "ese";
  harness.input.blur();
  assert.deepEqual(harness.chosen, ["/home/books/chinese"]);
});
