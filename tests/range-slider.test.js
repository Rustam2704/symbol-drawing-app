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
