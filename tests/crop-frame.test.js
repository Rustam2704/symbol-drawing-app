import assert from "node:assert/strict";
import test from "node:test";

import {
  createCropFrame,
  makeCornerFrame,
  makeSquareFrame,
  roundAreaFrame,
  roundSquareFrame,
} from "../modules/crop-frame.js";
import {
  fitFileCropPreview,
  fitImagePreview,
  imageCropToPreviewRect,
  imageSquareToPreviewRect,
} from "../modules/crop-geometry.js";

const IMAGE = { width: 400, height: 200 };
const LARGE = { width: 900, height: 700 };
const SMALL = { width: 500, height: 800 };

// Where a point of the picture is on the preview.
const onAreaPreview = (x, y, preview) => imageCropToPreviewRect({ x, y, width: 0, height: 0 }, preview);
const onFilePreview = (x, y, preview) => imageSquareToPreviewRect({ x, y, width: 0, height: 0 }, preview);

test("an area drawn while the preview changes its size is the area under the pointer", () => {
  const frame = createCropFrame(makeCornerFrame);
  const before = fitImagePreview(IMAGE, LARGE, 20);
  const after = fitImagePreview(IMAGE, SMALL, 20);
  frame.startDrag(onAreaPreview(100, 50, before), before);
  frame.drag(onAreaPreview(200, 100, before), before, 6);
  assert.deepEqual(roundAreaFrame(frame.current, IMAGE), { x: 100, y: 50, width: 100, height: 50 });
  frame.drag(onAreaPreview(300, 150, after), after, 6);
  assert.deepEqual(roundAreaFrame(frame.current, IMAGE), { x: 100, y: 50, width: 200, height: 100 });
});

test("a square keeps its centre when the preview changes its size", () => {
  const frame = createCropFrame(makeSquareFrame);
  const before = fitFileCropPreview(IMAGE, LARGE, 40, 24);
  const after = fitFileCropPreview(IMAGE, SMALL, 40, 24);
  frame.startDrag(onFilePreview(200, 100, before), before);
  frame.drag(onFilePreview(250, 100, after), after, 8);
  assert.deepEqual(roundSquareFrame(frame.current), { x: 150, y: 50, width: 100, height: 100 });
  frame.drag({ x: 10_000, y: 0 }, after, 8);
  assert.deepEqual(roundSquareFrame(frame.current), { x: -40, y: -140, width: 480, height: 480 });
});

test("a tap or a cancelled drag leaves the former frame, also on a preview of another size", () => {
  const former = { x: 10, y: 20, width: 30, height: 30 };
  const before = fitFileCropPreview(IMAGE, LARGE, 40, 24);
  const after = fitFileCropPreview(IMAGE, SMALL, 40, 24);
  const frame = createCropFrame(makeSquareFrame);
  frame.set(former);
  frame.startDrag(onFilePreview(200, 100, before), before);
  frame.drag(onFilePreview(201, 100, after), after, 8);
  assert.deepEqual(frame.current, former);
  frame.drag(onFilePreview(260, 100, after), after, 8);
  assert.notDeepEqual(frame.current, former);
  frame.cancelDrag();
  assert.deepEqual(frame.current, former);
});

test("the smallest frame is measured on the preview", () => {
  const frame = createCropFrame(makeCornerFrame);
  const preview = { x: 0, y: 0, width: 40, height: 20, scale: 0.1 };
  frame.startDrag({ x: 0, y: 0 }, preview);
  frame.drag({ x: 6, y: 6 }, preview, 6);
  assert.equal(frame.current, null);
  frame.drag({ x: 7, y: 7 }, preview, 6);
  assert.deepEqual(roundAreaFrame(frame.current, IMAGE), { x: 0, y: 0, width: 70, height: 70 });
});
