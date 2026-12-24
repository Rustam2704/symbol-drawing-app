// Finished strokes never change, so they are drawn once into a picture of their own.
// While a new stroke is being drawn, only that stroke is calculated anew.
export function createStrokeLayer({ width, height, drawStroke, documentRef = globalThis.document }) {
  const canvas = documentRef.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  let drawn = [];

  function invalidate() {
    context.clearRect(0, 0, width, height);
    drawn = [];
  }

  function show(strokes) {
    const continues = drawn.length <= strokes.length && drawn.every((stroke, index) => stroke === strokes[index]);
    if (!continues) invalidate();
    strokes.slice(drawn.length).forEach((stroke) => drawStroke(stroke, context));
    drawn = [...strokes];
    return canvas;
  }

  return { invalidate, show };
}
