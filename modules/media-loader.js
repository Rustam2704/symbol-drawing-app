const SVG_LONG_SIDE = 1024;

// CSS pixels in each unit that stands by itself (CSS Values: 1in = 96px = 2.54cm = 72pt = 6pc, 1Q = 1/4 mm).
const PIXELS_PER_UNIT = new Map([
  ["", 1], ["px", 1], ["in", 96], ["cm", 96 / 2.54], ["mm", 96 / 25.4], ["q", 96 / 101.6], ["pt", 96 / 72], ["pc", 16],
]);

// A side of a drawing in pixels. A share of the place it is put in (%) or of a letter (em) is no size.
export function svgLengthInPixels(text) {
  const match = /^\s*(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(text);
  return match ? Number(match[1]) * (PIXELS_PER_UNIT.get(match[2].toLowerCase()) ?? NaN) : NaN;
}

export function createMediaLoader({
  ImageClass = globalThis.Image,
  FileReaderClass = globalThis.FileReader,
  DOMParserClass = globalThis.DOMParser,
  XMLSerializerClass = globalThis.XMLSerializer,
} = {}) {
  function fromSource(source) {
    return new Promise((resolve, reject) => {
      const image = new ImageClass();
      image.addEventListener("load", () => resolve(image), { once: true });
      image.addEventListener("error", () => reject(new Error("Could not load image.")), { once: true });
      image.src = source;
    });
  }

  function fromCanvas(canvas) {
    return fromSource(canvas.toDataURL("image/png"));
  }

  function fromFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReaderClass();
      reader.addEventListener(
        "load",
        async () => {
          try {
            resolve(await fromSource(reader.result));
          } catch (error) {
            reject(error);
          }
        },
        { once: true },
      );
      reader.addEventListener("error", () => reject(new Error("Could not read image.")), { once: true });
      reader.readAsDataURL(file);
    });
  }

  // A drawing in lines has no size in pixels, and many files give none. It is rendered large,
  // so that a piece cut out of it stays sharp.
  async function fromSvgText(text) {
    const root = new DOMParserClass().parseFromString(text, "image/svg+xml").documentElement;
    if (root?.localName !== "svg") throw new Error("Could not load image.");
    const viewBox = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    const hasViewBox = viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0;
    const ownSize = ["width", "height"].map((name) => svgLengthInPixels(root.getAttribute(name) || ""));
    const [width, height] = ownSize.every((side) => side > 0)
      ? ownSize
      : (hasViewBox ? [viewBox[2], viewBox[3]] : [300, 150]);
    if (!hasViewBox) root.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const scale = Math.max(1, SVG_LONG_SIDE / Math.max(width, height));
    root.setAttribute("width", String(Math.round(width * scale)));
    root.setAttribute("height", String(Math.round(height * scale)));
    const source = new XMLSerializerClass().serializeToString(root);
    return fromSource(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`);
  }

  return { fromCanvas, fromFile, fromSource, fromSvgText };
}
