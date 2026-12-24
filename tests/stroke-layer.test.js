import assert from "node:assert/strict";
import test from "node:test";

import { createStrokeLayer } from "../modules/stroke-layer.js";

function createHarness() {
  let drawn = [];
  let isLost = false;
  let restorations = 0;
  const listeners = {};
  const context = { clearRect() { drawn = []; } };
  const canvas = {
    getContext: () => context,
    addEventListener: (type, listener) => { listeners[type] = listener; },
  };
  const requested = [];
  const layer = createStrokeLayer({
    width: 200,
    height: 100,
    drawStroke(stroke, target) {
      assert.equal(target, context);
      requested.push(stroke.id);
      if (!isLost) drawn.push(stroke.id);
    },
    onRestored() { restorations += 1; },
    documentRef: { createElement: () => canvas },
  });
  return {
    canvas,
    layer,
    visible: () => drawn,
    takeRequested: () => requested.splice(0),
    get restorations() { return restorations; },
    loseMemory() {
      isLost = true;
      drawn = [];
      listeners.contextlost();
    },
    giveMemoryBack() {
      isLost = false;
      listeners.contextrestored();
    },
  };
}

test("finished strokes are drawn once", () => {
  const { canvas, layer, takeRequested, visible } = createHarness();
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ id }));
  assert.equal(layer.show([a, b]), canvas);
  assert.deepEqual([canvas.width, canvas.height], [200, 100]);
  assert.deepEqual(takeRequested(), ["a", "b"]);

  layer.show([a, b]);
  assert.deepEqual(takeRequested(), []);
  layer.show([a, b, c]);
  assert.deepEqual(takeRequested(), ["c"]);
  assert.deepEqual(visible(), ["a", "b", "c"]);
});

test("removed and replaced strokes leave nothing behind", () => {
  const { layer, visible } = createHarness();
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ id }));
  layer.show([a, b]);
  layer.show([a]);
  assert.deepEqual(visible(), ["a"]);
  layer.show([c, b]);
  assert.deepEqual(visible(), ["c", "b"]);
  layer.show([]);
  assert.deepEqual(visible(), []);
});

test("a layer that lost its picture asks to be shown again and draws every stroke anew", () => {
  const harness = createHarness();
  const { layer, visible } = harness;
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ id }));
  layer.show([a, b]);

  harness.loseMemory();
  // Another canvas of the pad may be given back first, and the pad is then drawn at once.
  layer.show([a, b]);
  assert.deepEqual(visible(), []);
  assert.equal(harness.restorations, 0);

  harness.giveMemoryBack();
  assert.equal(harness.restorations, 1);
  layer.show([a, b, c]);
  assert.deepEqual(visible(), ["a", "b", "c"]);
});
