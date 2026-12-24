import assert from "node:assert/strict";
import test from "node:test";

import { createNoticeLine } from "../modules/notice-line.js";

function openLine() {
  const shown = [];
  const line = createNoticeLine({ show: (text) => shown.push(text) });
  return { ...line, shown, text: () => shown.at(-1) ?? "" };
}

test("the line shows the last message until it is cleared", () => {
  const line = openLine();
  line.say("Cropped.");
  assert.equal(line.text(), "Cropped.");
  line.say("The folder was not found.");
  assert.equal(line.text(), "The folder was not found.");
  line.say();
  assert.equal(line.text(), "");
});

test("a state that still holds is shown again when the message is over", () => {
  const line = openLine();
  line.hold("storage", "Too large.");
  assert.equal(line.text(), "Too large.");
  // An action that only clears the line, such as Refresh.
  line.say();
  assert.equal(line.text(), "Too large.");

  line.say("Cropped.");
  // The state is found again with every stroke; the message is newer.
  line.hold("storage", "Too large.");
  assert.equal(line.text(), "Cropped.");
  line.say("");
  assert.equal(line.text(), "Too large.");

  line.release("storage");
  assert.equal(line.text(), "");
  line.say();
  assert.equal(line.text(), "");
});

test("a state whose text has changed is said again", () => {
  const line = openLine();
  line.hold("storage", "Missing after the tab is closed.");
  line.say("Cropped.");
  line.hold("storage", "Missing after a reload.");
  assert.equal(line.text(), "Missing after a reload.");
});

test("a released state does not touch a message or another state", () => {
  const line = openLine();
  line.hold("storage", "Too large.");
  line.say("Cropped.");
  line.release("storage");
  assert.equal(line.text(), "Cropped.");
  line.say();
  assert.equal(line.text(), "");

  // The message was said before the state and has not been cleared since.
  line.say("Cropped.");
  line.hold("storage", "Too large.");
  line.release("storage");
  assert.equal(line.text(), "Cropped.");
  line.say();

  line.hold("storage", "Too large.");
  line.hold("server", "No answer.");
  assert.equal(line.text(), "No answer.");
  line.release("server");
  assert.equal(line.text(), "Too large.");
});

test("a state that is found or missed again does not write the line anew", () => {
  const line = openLine();
  line.release("storage");
  assert.deepEqual(line.shown, []);
  line.hold("storage", "Too large.");
  line.hold("storage", "Too large.");
  assert.deepEqual(line.shown, ["Too large."]);
});
