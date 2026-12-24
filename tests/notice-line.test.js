import assert from "node:assert/strict";
import test from "node:test";

import { createNoticeLine } from "../modules/notice-line.js";

function openLine() {
  const shown = [];
  const states = [];
  const line = createNoticeLine({ show: (text) => shown.push(text), showState: (text) => states.push(text) });
  return { ...line, shown, states, text: () => shown.at(-1) ?? "", state: () => states.at(-1) ?? "" };
}

test("the line shows the last message until it is cleared", () => {
  const line = openLine();
  line.say("Cropped.");
  assert.equal(line.text(), "Cropped.");
  line.say("The folder was not found.");
  assert.equal(line.text(), "The folder was not found.");
  line.say();
  assert.equal(line.text(), "");
  assert.deepEqual(line.states, []);
});

test("a state that still holds is shown in its own place, whatever is said meanwhile", () => {
  const line = openLine();
  line.hold("storage", "Too large.");
  assert.deepEqual([line.state(), line.text()], ["Too large.", ""]);
  // An action that only clears the line, such as Refresh, and one that has a message.
  line.say();
  line.say("Cropped.");
  // The state is found again with every stroke.
  line.hold("storage", "Too large.");
  assert.deepEqual([line.state(), line.text()], ["Too large.", "Cropped."]);
  assert.deepEqual(line.states, ["Too large."]);

  line.release("storage");
  assert.deepEqual([line.state(), line.text()], ["", "Cropped."]);
  line.release("storage");
  assert.deepEqual(line.states, ["Too large.", ""]);
});

test("a state whose text has changed is told again, and of two states the one told last", () => {
  const line = openLine();
  line.hold("storage", "Missing after the tab is closed.");
  line.hold("storage", "Missing after a reload.");
  assert.equal(line.state(), "Missing after a reload.");
  line.hold("server", "The server has stopped.");
  assert.equal(line.state(), "The server has stopped.");
  line.hold("storage", "Missing after the tab is closed.");
  assert.equal(line.state(), "Missing after the tab is closed.");
  line.release("storage");
  assert.equal(line.state(), "The server has stopped.");
  line.release("server");
  assert.equal(line.state(), "");
});
