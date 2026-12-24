import assert from "node:assert/strict";
import test from "node:test";

import { createRangeSlider } from "../modules/range-slider.js";

function createHarness() {
  const listeners = {};
  const style = {};
  const input = {
    min: "0",
    max: "1000",
    value: "500",
    style: { setProperty: (name, value) => { style[name] = value; } },
    addEventListener: (type, listener) => { listeners[type] = listener; },
  };
  const label = { textContent: "" };
  const reported = [];
  const slider = createRangeSlider({
    input,
    label,
    toValue: (position) => Number(position) / 100,
    format: (value) => `${value.toFixed(1)}x`,
    onInput: () => reported.push(slider.value),
  });
  return {
    input,
    reported,
    slider,
    shown: () => [input.value, style["--range-progress"], label.textContent, slider.value],
    pointer(type, pointerId, { pointerType = "touch", isPrimary = true } = {}) {
      listeners[type]({ pointerId, pointerType, isPrimary });
    },
    drag(position) {
      input.value = position;
      listeners.input();
    },
  };
}

test("a slider shows its first position in all its parts", () => {
  const { reported, shown } = createHarness();
  assert.deepEqual(shown(), ["500", "50%", "5.0x", 5]);
  assert.deepEqual(reported, []);
});

test("a position set by the program and one set by the user change the same parts", () => {
  const { drag, reported, shown, slider } = createHarness();
  slider.set("650");
  assert.deepEqual(shown(), ["650", "65%", "6.5x", 6.5]);
  assert.deepEqual(reported, []);
  drag("200");
  assert.deepEqual(shown(), ["200", "20%", "2.0x", 2]);
  assert.deepEqual(reported, [2]);
});

test("a touch that the browser takes away leaves the slider where it was", () => {
  const { drag, pointer, reported, shown } = createHarness();
  const before = shown();
  pointer("pointerdown", 2);
  drag("877");
  pointer("pointercancel", 2);
  assert.deepEqual(shown(), before);
  assert.deepEqual(reported, [8.77, 5]);

  pointer("pointerdown", 3);
  pointer("pointercancel", 3);
  assert.deepEqual(reported, [8.77, 5], "nothing was moved, so there is nothing to tell");
});

test("two fingers that are taken away leave the slider where the first one found it", () => {
  const { drag, pointer, reported, shown } = createHarness();
  const before = shown();
  pointer("pointerdown", 2);
  drag("877");
  pointer("pointerdown", 3, { isPrimary: false });
  drag("900");
  pointer("pointercancel", 2);
  pointer("pointercancel", 3);
  assert.deepEqual(shown(), before);
  assert.deepEqual(reported, [8.77, 9, 5]);
});

test("a finished press stays, also when its pen leaves the screen later", () => {
  const { drag, pointer, reported, slider } = createHarness();
  pointer("pointerdown", 7, { pointerType: "pen" });
  drag("877");
  pointer("pointerup", 7, { pointerType: "pen" });
  pointer("pointercancel", 7, { pointerType: "pen" });
  assert.equal(slider.value, 8.77);
  assert.deepEqual(reported, [8.77]);
});

test("a finger is noticed after a mouse whose release was not reported", () => {
  const { drag, pointer, slider } = createHarness();
  pointer("pointerdown", 1, { pointerType: "mouse" });
  drag("600");
  pointer("pointerdown", 2);
  drag("877");
  pointer("pointercancel", 2);
  assert.equal(slider.value, 6);
});

test("a cancelled press goes back to what the program has set meanwhile", () => {
  const { drag, pointer, reported, slider } = createHarness();
  pointer("pointerdown", 2);
  slider.set("650");
  drag("877");
  pointer("pointercancel", 2);
  assert.equal(slider.value, 6.5);
  assert.deepEqual(reported, [8.77, 6.5]);
});

test("a second finger that is taken away goes back to what the lifted first one has set", () => {
  const { drag, pointer, reported, shown } = createHarness();
  pointer("pointerdown", 2);
  drag("700");
  pointer("pointerdown", 3, { isPrimary: false });
  pointer("pointerup", 2);
  const chosen = shown();
  drag("120");
  pointer("pointercancel", 3);
  assert.deepEqual(shown(), chosen);
  assert.deepEqual(reported, [7, 1.2, 7]);
});

test("whoever asks is told of the beginning of a press and of a press that was taken away", () => {
  const listeners = {};
  const input = {
    min: "0",
    max: "1000",
    value: "500",
    style: { setProperty() {} },
    addEventListener: (type, listener) => { listeners[type] = listener; },
  };
  const told = [];
  const slider = createRangeSlider({
    input,
    label: {},
    format: String,
    onInput: () => told.push(`input ${slider.value}`),
    onPress: () => told.push(`press ${slider.value}`),
    onCancel: (isMoved) => told.push(`cancel ${slider.value} ${isMoved}`),
  });
  const pointer = (type, pointerId, isPrimary = true) => listeners[type]({ pointerId, isPrimary });
  const drag = (position) => {
    input.value = position;
    listeners.input();
  };

  pointer("pointerdown", 1);
  drag("700");
  drag("500");
  // The thumb is where it was, but the positions in between were reported: that is told, too.
  pointer("pointercancel", 1);
  assert.deepEqual(told, ["press 500", "input 700", "input 500", "cancel 500 false"]);

  told.length = 0;
  pointer("pointerdown", 1);
  drag("700");
  pointer("pointerdown", 2, false);
  drag("800");
  // What the lifted finger has set is chosen: the press of the other one begins from there.
  pointer("pointerup", 1);
  drag("900");
  pointer("pointercancel", 2);
  assert.deepEqual(told, ["press 500", "input 700", "input 800", "press 800", "input 900", "cancel 800 true"]);
});

