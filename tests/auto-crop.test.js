import assert from "node:assert/strict";
import test from "node:test";

import { findAutoCropBox } from "../modules/auto-crop.js";

function pixels(width, height, color = [255, 255, 255, 255]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) data.set(color, index * 4);
  return data;
}

function fill(data, width, box, color) {
  for (let y = box.y; y < box.y + box.height; y += 1) {
    for (let x = box.x; x < box.x + box.width; x += 1) data.set([...color, 255], (y * width + x) * 4);
  }
}

test("auto crop finds content against a solid background", () => {
  const data = pixels(10, 8);
  fill(data, 10, { x: 3, y: 2, width: 4, height: 4 }, [0, 0, 0]);
  assert.deepEqual(findAutoCropBox({ data, width: 10, height: 8 }), { x: 3, y: 2, width: 5, height: 5 });
});

test("auto crop covers the only opaque pixel on transparency", () => {
  const data = pixels(6, 6, [0, 0, 0, 0]);
  data.set([20, 30, 40, 255], (2 * 6 + 2) * 4);
  assert.deepEqual(findAutoCropBox({ data, width: 6, height: 6, padding: 2 }), { x: 2, y: 2, width: 1, height: 1 });
});

test("auto crop ignores a pale guide cross and a pale frame", () => {
  const side = 100;
  const data = pixels(side, side, [255, 253, 248, 255]);
  const guide = [221, 215, 205];
  const frame = [189, 181, 169];
  fill(data, side, { x: 0, y: 49, width: side, height: 2 }, guide);
  fill(data, side, { x: 49, y: 0, width: 2, height: side }, guide);
  fill(data, side, { x: 0, y: 0, width: side, height: 2 }, frame);
  fill(data, side, { x: 0, y: side - 2, width: side, height: 2 }, frame);
  fill(data, side, { x: 0, y: 0, width: 2, height: side }, frame);
  fill(data, side, { x: side - 2, y: 0, width: 2, height: side }, frame);
  fill(data, side, { x: 20, y: 30, width: 20, height: 20 }, [24, 23, 21]);
  assert.deepEqual(findAutoCropBox({ data, width: side, height: side }), { x: 18, y: 28, width: 24, height: 24 });
});

test("auto crop finds a small character on a large sheet", () => {
  const data = pixels(200, 200);
  fill(data, 200, { x: 120, y: 60, width: 10, height: 10 }, [0, 0, 0]);
  assert.deepEqual(findAutoCropBox({ data, width: 200, height: 200 }), { x: 119, y: 59, width: 12, height: 12 });
});

test("auto crop takes a drawing of one colour on transparency for the drawing, however much it covers", () => {
  const data = pixels(10, 10, [0, 0, 0, 0]);
  fill(data, 10, { x: 1, y: 1, width: 8, height: 8 }, [0, 0, 0]);
  assert.deepEqual(findAutoCropBox({ data, width: 10, height: 10 }), { x: 0, y: 0, width: 9, height: 9 });
});

test("auto crop returns null when no foreground exists", () => {
  assert.equal(findAutoCropBox({ data: pixels(4, 4), width: 4, height: 4 }), null);
});
