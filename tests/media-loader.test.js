import assert from "node:assert/strict";
import test from "node:test";

import { createMediaLoader } from "../modules/media-loader.js";

class FakeImage {
  listeners = new Map();
  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }
  set src(value) {
    this.source = value;
    queueMicrotask(() => this.listeners.get(value === "bad" ? "error" : "load")?.());
  }
}

class FakeReader {
  listeners = new Map();
  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }
  readAsDataURL(file) {
    this.result = file.result;
    queueMicrotask(() => this.listeners.get(file.fail ? "error" : "load")?.());
  }
}

test("media loader resolves image sources and canvases", async () => {
  const loader = createMediaLoader({ ImageClass: FakeImage, FileReaderClass: FakeReader });
  assert.equal((await loader.fromSource("image-data")).source, "image-data");
  assert.equal((await loader.fromCanvas({ toDataURL: () => "canvas-data" })).source, "canvas-data");
});

test("media loader reads files and normalizes failures", async () => {
  const loader = createMediaLoader({ ImageClass: FakeImage, FileReaderClass: FakeReader });
  assert.equal((await loader.fromFile({ result: "file-data" })).source, "file-data");
  await assert.rejects(loader.fromSource("bad"), /Could not load image/);
  await assert.rejects(loader.fromFile({ fail: true }), /Could not read image/);
});

function fakeSvg(attributes) {
  return {
    localName: "svg",
    attributes: { ...attributes },
    getAttribute(name) {
      return this.attributes[name] ?? null;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  };
}

function loadSvg(root) {
  return createMediaLoader({
    ImageClass: FakeImage,
    DOMParserClass: class {
      parseFromString() {
        return { documentElement: root };
      }
    },
    XMLSerializerClass: class {
      serializeToString(node) {
        return JSON.stringify(node.attributes);
      }
    },
  }).fromSvgText("");
}

test("drawings in lines are rendered large, whatever size they name", async () => {
  const withoutSize = fakeSvg({ viewBox: " 0 0 100 50 ", width: "100%" });
  assert.match((await loadSvg(withoutSize)).source, /^data:image\/svg\+xml/);
  assert.deepEqual(withoutSize.attributes, { viewBox: " 0 0 100 50 ", width: "1024", height: "512" });

  const withoutViewBox = fakeSvg({ width: "2048", height: "1024" });
  await loadSvg(withoutViewBox);
  assert.deepEqual(withoutViewBox.attributes, { viewBox: "0 0 2048 1024", width: "2048", height: "1024" });

  await assert.rejects(loadSvg({ localName: "parsererror" }), /Could not load image/);
});
