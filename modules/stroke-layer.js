// Finished strokes never change, so they are drawn once into a picture of their own.
// While a new stroke is being drawn, only that stroke is calculated anew.
// `onRestored` is called when the layer has lost its picture and can draw it again.
export function createStrokeLayer({
  width,
  height,
  drawStroke,
  onRestored,
  documentRef = globalThis.document,
}) {
  const canvas = documentRef.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  let drawn = [];

  function forget() {
    drawn = [];
  }

  // The system may take the memory of a canvas away and give it back empty, each canvas at its own
  // time. What was drawn between the two events is lost as well.
  canvas.addEventListener("contextlost", forget);
  canvas.addEventListener("contextrestored", () => {
    forget();
    onRestored();
  });

  function show(strokes) {
    const continues = drawn.length <= strokes.length && drawn.every((stroke, index) => stroke === strokes[index]);
    if (!continues) {
      context.clearRect(0, 0, width, height);
      forget();
    }
    strokes.slice(drawn.length).forEach((stroke) => drawStroke(stroke, context));
    drawn = [...strokes];
    return canvas;
  }

  return { show };
}
