import assert from "node:assert/strict";
import test from "node:test";

import { createMediaLoader, decodeXml, svgLengthInPixels } from "../modules/media-loader.js";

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

test("a drawing sized in millimetres keeps all of itself and its proportions", async () => {
  // Without a viewBox the drawing's own units are pixels: a sheet of 210 x 297 mm is 794 x 1123 of them.
  const sheet = fakeSvg({ width: "210mm", height: "297mm" });
  await loadSvg(sheet);
  const { viewBox, ...shown } = sheet.attributes;
  assert.deepEqual(shown, { width: "794", height: "1123" });
  assert.deepEqual(viewBox.split(" ").map((side) => Math.round(Number(side) * 1000)), [0, 0, 793701, 1122520]);

  const mixed = fakeSvg({ viewBox: "0 0 50 50", width: "5cm", height: "50mm" });
  await loadSvg(mixed);
  assert.deepEqual(mixed.attributes, { viewBox: "0 0 50 50", width: "1024", height: "1024" });

  const relative = fakeSvg({ viewBox: "0 0 100 50", width: "20em", height: "10em" });
  await loadSvg(relative);
  assert.deepEqual(relative.attributes, { viewBox: "0 0 100 50", width: "1024", height: "512" });
});

test("lengths are read with their units", () => {
  const cases = [["96", 96], [" 1in ", 96], ["72pt", 96], ["6PC", 96], ["2.54cm", 96], ["101.6Q", 96], [".5px", 0.5], ["1e2", 100], ["+20", 20]];
  for (const [text, pixels] of cases) assert.ok(Math.abs(svgLengthInPixels(text) - pixels) < 1e-9, text);
  for (const text of ["", "50%", "3em", "10 px wide", "-5", "abc", "1constructor", "1e400", "++2"]) {
    assert.ok(Number.isNaN(svgLengthInPixels(text)), text);
  }
});

test("the text of a drawing is read in the encoding the file itself names", () => {
  const utf16 = (text, littleEndian, mark) => {
    const view = new DataView(new ArrayBuffer((text.length + mark) * 2));
    if (mark) view.setUint16(0, 0xfeff, littleEndian);
    [...text].forEach((letter, index) => view.setUint16((index + mark) * 2, letter.charCodeAt(0), littleEndian));
    return view.buffer;
  };
  const drawing = '<?xml version="1.0"?><svg><title>\u9f8d \u041f\u0440\u0438\u0432\u0435\u0442</title></svg>';
  assert.equal(decodeXml(utf16(drawing, true, 1)), drawing);
  assert.equal(decodeXml(utf16(drawing, false, 1)), drawing);
  assert.equal(decodeXml(utf16(drawing, true, 0)), drawing);
  assert.equal(decodeXml(utf16(drawing, false, 0)), drawing);
  assert.equal(decodeXml(new TextEncoder().encode(drawing).buffer), drawing);
  assert.equal(decodeXml(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(drawing)]).buffer), drawing);

  const declared = `<?xml version='1.0' encoding='windows-1251'?><svg><title>`;
  const cyrillic = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2];
  const bytes = new Uint8Array([...new TextEncoder().encode(declared), ...cyrillic, ...new TextEncoder().encode("</title></svg>")]);
  assert.equal(decodeXml(bytes.buffer), `${declared}\u041f\u0440\u0438\u0432\u0435\u0442</title></svg>`);

  // A name no browser knows, and a word "encoding" that is not in the declaration.
  const unknown = '<?xml version="1.0" encoding="x-no-such"?><svg>\u9f8d</svg>';
  assert.equal(decodeXml(new TextEncoder().encode(unknown).buffer), unknown);
  for (const later of ['<svg data-encoding="windows-1251">\u9f8d</svg>', '<svg><text encoding="windows-1251">\u9f8d</text></svg>']) {
    assert.equal(decodeXml(new TextEncoder().encode(later).buffer), later);
  }
  // Saved anew as UTF-8 by a program that kept the old declaration.
  for (const name of ["UTF-16", "utf-16le", "UTF-16BE", "UCS-2", "UTF-32", "ucs-4", "ISO-10646-UCS-2", "csUnicode", "unicodeFEFF", "Unicode"]) {
    const stale = `<?xml version="1.0" encoding="${name}"?><svg>\u9f8d</svg>`;
    assert.equal(decodeXml(new TextEncoder().encode(stale).buffer), stale);
  }
  assert.equal(decodeXml(new ArrayBuffer(0)), "");
  assert.equal(decodeXml(new Uint8Array([0x3c]).buffer), "<");
});

test("a drawing given as bytes is loaded like its text", async () => {
  const root = fakeSvg({ viewBox: "0 0 100 50" });
  let parsed = "";
  const loader = createMediaLoader({
    ImageClass: FakeImage,
    DOMParserClass: class {
      parseFromString(text) {
        parsed = text;
        return { documentElement: root };
      }
    },
    XMLSerializerClass: class {
      serializeToString() {
        return "<svg/>";
      }
    },
  });
  const loading = loader.fromSvgBytes(new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x8d, 0x9f]).buffer);
  assert.equal((await loading).source, "data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E");
  assert.equal(parsed, "<\u9f8d");
});

