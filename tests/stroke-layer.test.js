import assert from "node:assert/strict";
import test from "node:test";

import { createStrokeLayer } from "../modules/stroke-layer.js";

function createHarness() {
  let drawn = [];
  const context = { clearRect() { drawn = []; } };
  const canvas = { getContext: () => context };
  const requested = [];
  const layer = createStrokeLayer({
    width: 200,
    height: 100,
    drawStroke(stroke, target) {
      assert.equal(target, context);
      requested.push(stroke.id);
      drawn.push(stroke.id);
    },
    documentRef: { createElement: () => canvas },
  });
  return {
    canvas,
    layer,
    visible: () => drawn,
    takeRequested: () => requested.splice(0),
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

test("removed, replaced and invalidated strokes leave nothing behind", () => {
  const { layer, visible } = createHarness();
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ id }));
  layer.show([a, b]);
  layer.show([a]);
  assert.deepEqual(visible(), ["a"]);
  layer.show([c, b]);
  assert.deepEqual(visible(), ["c", "b"]);
  layer.show([]);
  assert.deepEqual(visible(), []);

  layer.show([a, b]);
  layer.invalidate();
  assert.deepEqual(visible(), []);
  layer.show([a, b]);
  assert.deepEqual(visible(), ["a", "b"]);
});
