import assert from "node:assert/strict";
import test from "node:test";

import { createImageCropService } from "../modules/image-crop-service.js";

function fakeDocument({ toDataURL = (type, quality) => `data:${type};quality=${quality}` } = {}) {
  const canvases = [];
  return {
    canvases,
    createElement() {
      const calls = [];
      const context = {
        calls,
        drawImage(...args) {
          calls.push(["drawImage", ...args]);
        },
        fillRect(...args) {
          calls.push(["fillRect", ...args]);
        },
        getImageData() {
          return { data: new Uint8ClampedArray(16) };
        },
      };
      const canvas = {
        width: 0,
        height: 0,
        context,
        getContext: () => context,
        toDataURL,
      };
      canvases.push(canvas);
      return canvas;
    },
  };
}

test("crop service reads source pixels", () => {
  const documentRef = fakeDocument();
  const service = createImageCropService({ documentRef });
  const result = service.readPixels({ width: 2, height: 2 });
  assert.equal(result.data.length, 16);
  assert.deepEqual([result.width, result.height], [2, 2]);
});

test("crop service pads out-of-bounds JPEG crops and preserves format", () => {
  const documentRef = fakeDocument();
  const service = createImageCropService({ documentRef });
  const result = service.cropToDataUrl(
    { width: 100, height: 80 },
    { x: -10, y: 5, width: 50, height: 50 },
    "image.jpg",
  );
  assert.equal(result, "data:image/jpeg;quality=0.96");
  const [canvas] = documentRef.canvases;
  assert.deepEqual([canvas.width, canvas.height], [50, 50]);
  assert.equal(canvas.context.calls[0][0], "fillRect");
  assert.deepEqual(canvas.context.calls[1].slice(2), [0, 5, 40, 50, 10, 0, 40, 50]);
});

test("pictures the browser cannot write in their own format become PNG", () => {
  const service = createImageCropService({ documentRef: fakeDocument() });
  const crop = { x: 0, y: 0, width: 10, height: 10 };
  const formatOf = (name) => service.cropToDataUrl({ width: 10, height: 10 }, crop, name).split(";")[0];
  assert.equal(formatOf("symbol.WEBP"), "data:image/webp");
  assert.equal(formatOf("symbol.svg"), "data:image/png");
  assert.equal(formatOf("symbol.gif"), "data:image/png");
});

test("a crop that the browser could not build is refused", () => {
  const service = createImageCropService({ documentRef: fakeDocument({ toDataURL: () => "data:," }) });
  assert.throws(
    () => service.cropToDataUrl({ width: 10, height: 10 }, { x: 0, y: 0, width: 10, height: 10 }, "a.png"),
    /too large/,
  );
});
