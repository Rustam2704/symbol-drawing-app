import assert from "node:assert/strict";
import test from "node:test";

import {
  clampPointToRect,
  cropTouchesImage,
  fitFileCropPreview,
  fitImagePreview,
  imageCropToPreviewRect,
  imageSquareToPreviewRect,
  makeCenteredSquare,
  makeRect,
  previewRectToImageCrop,
  previewSquareToImageCrop,
} from "../modules/crop-geometry.js";

test("image crop round-trips through preview coordinates", () => {
  const image = { width: 1000, height: 500 };
  const preview = fitImagePreview(image, { width: 600, height: 400 }, 20);
  const crop = { x: 100, y: 50, width: 400, height: 200 };
  assert.deepEqual(previewRectToImageCrop(imageCropToPreviewRect(crop, preview), preview, image), crop);
});

test("a piece of a tiny picture is at least one pixel and stays inside it", () => {
  const image = { width: 3, height: 3 };
  const preview = fitImagePreview(image, { width: 300, height: 300 }, 0);
  assert.deepEqual(
    previewRectToImageCrop({ x: 299, y: 299, width: 1, height: 1 }, preview, image),
    { x: 2, y: 2, width: 1, height: 1 },
  );
});

test("file crop square round-trips through padded preview", () => {
  const preview = fitFileCropPreview({ width: 500, height: 300 }, { width: 800, height: 600 }, 40, 24);
  const crop = { x: -20, y: 10, width: 320, height: 320 };
  assert.deepEqual(previewSquareToImageCrop(imageSquareToPreviewRect(crop, preview), preview), crop);
});

test("the space around a long picture lets one square hold all of it", () => {
  const preview = fitFileCropPreview({ width: 1000, height: 100 }, { width: 600, height: 400 }, 0, 0);
  assert.deepEqual(preview.space, { x: 0, y: -450, width: 1000, height: 1000 });
  assert.equal(preview.width, preview.height);
});

test("a crop beside the picture is told from one that touches it", () => {
  const image = { width: 100, height: 100 };
  assert.equal(cropTouchesImage({ x: -30, y: -30, width: 30, height: 30 }, image), false);
  assert.equal(cropTouchesImage({ x: 100, y: 20, width: 30, height: 30 }, image), false);
  assert.equal(cropTouchesImage({ x: -30, y: -30, width: 31, height: 31 }, image), true);
});

test("selection helpers clamp and normalize geometry", () => {
  const bounds = { x: 10, y: 20, width: 100, height: 80 };
  assert.deepEqual(clampPointToRect({ x: -5, y: 200 }, bounds), { x: 10, y: 100 });
  assert.deepEqual(makeRect({ x: 8, y: 9 }, { x: 2, y: 4 }), { x: 2, y: 4, width: 6, height: 5 });
  const square = makeCenteredSquare({ x: 60, y: 60 }, 200, bounds, 8);
  assert.deepEqual(square, { x: 20, y: 20, width: 80, height: 80 });
});
