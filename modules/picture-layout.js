import { isSameFile } from "./library-utils.js";

function getScale(fit, picture, zoom) {
  return Math.min(fit.width / picture.width, fit.height / picture.height) * zoom;
}

// How the picture lies on the pad: `fit` is the area it is fitted into, in canvas pixels, `scale`
// follows from it, and the offsets tell how far the picture was moved from the middle.
//
// Strokes stay on the picture they were drawn over, so under them it keeps the fit it had then.
// On an empty pad it takes the part of the pad that is seen now.
export function layOutPicture({ hasStrokes, drawnFit, visibleArea, picture, zoom, former }) {
  const fit = (hasStrokes && drawnFit) || visibleArea;
  const scale = getScale(fit, picture, zoom);
  // The point in the middle of the pad stays there, so a moved picture cannot leave the pad.
  const growth = scale / former.scale;
  return { fit, scale, offsetX: former.offsetX * growth, offsetY: former.offsetY * growth };
}

function isSameLayout(first, second) {
  return Boolean(first)
    && first.scale === second.scale
    && first.offsetX === second.offsetX
    && first.offsetY === second.offsetY;
}

// The one owner of the layout. A picture is { item, page, width, height }: the file, the page of
// a PDF and the size of the area that is shown.
export function createPictureLayout() {
  // The fits that the pictures had under a drawing. A drawing is known by its first stroke: it is
  // the same object in every step of the history, also when an undone deletion brings it back.
  const fitsByDrawing = new WeakMap();
  let current = null;

  function findFit(firstStroke, { item, page }) {
    const known = fitsByDrawing.get(firstStroke) || [];
    return known.find((entry) => entry.page === page && isSameFile(entry.item, item))?.fit;
  }

  function rememberFit(firstStroke, picture, fit) {
    if (findFit(firstStroke, picture)) return;
    const { item, page } = picture;
    fitsByDrawing.set(firstStroke, [...(fitsByDrawing.get(firstStroke) || []), { item, page, fit }]);
  }

  return {
    get current() {
      return current;
    },

    rememberFit,

    // To be called when the strokes on the pad, the window, the picture or its size change.
    // `placed` comes with another picture or another area of it: where it was put, and the fit
    // that this place was measured with. Answers whether the picture lies differently now.
    update({ firstStroke, visibleArea, picture, zoom, placed = null }) {
      const previous = current;
      const former = placed
        ? { ...placed, scale: getScale(placed.fit || visibleArea, picture, zoom) }
        : current;
      if (firstStroke) rememberFit(firstStroke, picture, placed ? visibleArea : current.fit);
      current = layOutPicture({
        hasStrokes: Boolean(firstStroke),
        drawnFit: findFit(firstStroke, picture),
        visibleArea,
        picture,
        zoom,
        former,
      });
      return !isSameLayout(previous, current);
    },

    move(x, y) {
      if (current) current = { ...current, offsetX: current.offsetX + x, offsetY: current.offsetY + y };
    },
  };
}
