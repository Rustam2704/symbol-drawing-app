import assert from "node:assert/strict";
import test from "node:test";

import { createKeyboardShortcutHandler, isEditableTarget } from "../modules/keyboard-shortcuts.js";

function keyboardEvent(key, overrides = {}) {
  let prevented = false;
  return {
    key,
    target: { tagName: "CANVAS" },
    preventDefault() {
      prevented = true;
    },
    get prevented() {
      return prevented;
    },
    ...overrides,
  };
}

function createHarness(options = {}) {
  const actions = [];
  const handler = createKeyboardShortcutHandler({
    onClear: () => actions.push("clear"),
    onUndo: () => actions.push("undo"),
    ...options,
  });
  return { actions, handler };
}

test("keyboard shortcuts route clear and undo commands", () => {
  const { actions, handler } = createHarness();
  const deleteEvent = keyboardEvent("Delete");
  const backspaceEvent = keyboardEvent("Backspace");
  const ctrlZEvent = keyboardEvent("z", { code: "KeyZ", ctrlKey: true });
  handler(deleteEvent);
  handler(backspaceEvent);
  handler(ctrlZEvent);
  assert.deepEqual(actions, ["clear", "undo", "undo"]);
  assert.equal(deleteEvent.prevented, true);
  assert.equal(ctrlZEvent.prevented, true);
});

test("undo works in a Cyrillic layout and leaves Ctrl+Shift+Z alone", () => {
  const { actions, handler } = createHarness();
  handler(keyboardEvent("\u044f", { code: "KeyZ", ctrlKey: true }));
  assert.deepEqual(actions, ["undo"]);
  const redoEvent = keyboardEvent("Z", { code: "KeyZ", ctrlKey: true, shiftKey: true });
  handler(redoEvent);
  assert.deepEqual(actions, ["undo"]);
  assert.equal(redoEvent.prevented, false);
});

test("a key of a shortcut with other modifiers is left to the browser", () => {
  const { actions, handler } = createHarness();
  const chords = [
    keyboardEvent("Delete", { ctrlKey: true, shiftKey: true }),
    keyboardEvent("Delete", { shiftKey: true }),
    keyboardEvent("Delete", { ctrlKey: true }),
    keyboardEvent("Backspace", { ctrlKey: true }),
    keyboardEvent("Backspace", { altKey: true }),
    keyboardEvent("Backspace", { metaKey: true }),
    keyboardEvent("z", { code: "KeyZ", ctrlKey: true, altKey: true }),
    keyboardEvent("z", { code: "KeyZ" }),
  ];
  chords.forEach(handler);
  assert.deepEqual(actions, []);
  assert.deepEqual(chords.map((event) => event.prevented), chords.map(() => false));
  handler(keyboardEvent("z", { code: "KeyZ", metaKey: true }));
  assert.deepEqual(actions, ["undo"]);
});

test("keyboard shortcuts ignore editing and repeated events", () => {
  const { actions, handler } = createHarness();
  handler(keyboardEvent("Delete", { target: { tagName: "INPUT", type: "text" } }));
  handler(keyboardEvent("Backspace", { target: { tagName: "INPUT" } }));
  handler(keyboardEvent("Backspace", { repeat: true }));
  assert.deepEqual(actions, []);
  assert.equal(isEditableTarget({ tagName: "DIV", isContentEditable: true }), true);
});

test("a slider that has the focus does not take the shortcuts away", () => {
  const { actions, handler } = createHarness();
  handler(keyboardEvent("Delete", { target: { tagName: "INPUT", type: "range" } }));
  assert.deepEqual(actions, ["clear"]);
});

test("nothing happens while the shortcuts are blocked", () => {
  let blocked = true;
  const { actions, handler } = createHarness({ isBlocked: () => blocked });
  const event = keyboardEvent("Delete");
  handler(event);
  assert.deepEqual(actions, []);
  assert.equal(event.prevented, false);
  blocked = false;
  handler(event);
  assert.deepEqual(actions, ["clear"]);
});
