import assert from "node:assert/strict";
import test from "node:test";

import { renderAreaCropPreview, renderFileCropPreview } from "../modules/crop-preview-renderer.js";

const BACKGROUND = "#070707";

function recordingContext() {
  const calls = [];
  const context = { calls };
  for (const method of [
    "beginPath", "clearRect", "clip", "drawImage", "lineTo", "moveTo", "rect", "restore", "save", "stroke", "strokeRect",
  ]) {
    context[method] = (...args) => calls.push([method, ...args]);
  }
  context.fillRect = (...args) => calls.push(["fillRect", context.fillStyle, ...args]);
  return context;
}

test("area preview draws base image and selected region on the given background", () => {
  const context = recordingContext();
  renderAreaCropPreview({
    canvas: { width: 200, height: 100 },
    context,
    image: { width: 100, height: 50 },
    preview: { x: 10, y: 10, width: 180, height: 90, scale: 1.8 },
    selection: { x: 20, y: 20, width: 50, height: 40 },
    pixelRatio: 2,
    background: BACKGROUND,
  });
  assert.equal(context.calls.filter(([name]) => name === "drawImage").length, 2);
  assert.ok(context.calls.some(([name]) => name === "strokeRect"));
  const fills = context.calls.filter(([name]) => name === "fillRect");
  assert.deepEqual(fills[0], ["fillRect", BACKGROUND, 0, 0, 200, 100]);
  assert.deepEqual(fills.at(-1), ["fillRect", BACKGROUND, 20, 20, 50, 40]);
});

test("file preview skips selection overlay when selection is absent", () => {
  const context = recordingContext();
  const image = { width: 100, height: 50 };
  renderFileCropPreview({
    canvas: { width: 200, height: 100 },
    context,
    image,
    preview: { x: 10, y: 10, scale: 1, space: { x: -20, y: -20 } },
    selection: null,
    pixelRatio: 1,
    background: BACKGROUND,
  });
  assert.deepEqual(context.calls.filter(([name]) => name === "drawImage"), [["drawImage", image, 30, 30, 100, 50]]);
  assert.deepEqual(context.calls.filter(([name]) => name === "fillRect"), [["fillRect", BACKGROUND, 0, 0, 200, 100]]);
  assert.equal(context.calls.some(([name]) => name === "strokeRect"), false);
});
