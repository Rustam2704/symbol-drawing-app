import assert from "node:assert/strict";
import test from "node:test";

import { createFolderPathField } from "../modules/folder-path-field.js";

function createHarness(folder) {
  const listeners = {};
  const input = {
    value: "",
    addEventListener(type, listener) { listeners[type] = listener; },
    select() {},
    blur() { listeners.blur(); },
  };
  const harness = { folder, input, chosen: [] };
  harness.field = createFolderPathField({
    input,
    getFolder: () => harness.folder,
    shorten: (path) => path.slice(-4),
    onChoose: (path) => harness.chosen.push(path),
  });
  harness.enter = () => listeners.focus();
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
