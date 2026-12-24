import { isSameFile } from "./library-utils.js";

function getScale(fit, picture, zoom) {
  return Math.min(fit.width / picture.width, fit.height / picture.height) * zoom;
}

// How the picture lies on the pad: `fit` is the area it is fitted into, in canvas pixels, `scale`
// follows from it, and the offsets tell how far the picture was moved from the middle.
//
// Strokes stay on the picture they were drawn over, so under them it keeps the fit it had then:
// `drawnFit`. A picture nobody has drawn on takes the part of the pad that is seen now.
export function layOutPicture({ drawnFit, visibleArea, picture, zoom, former }) {
  const fit = drawnFit || visibleArea;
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
  // The picture that each stroke was drawn over, and the fit it had. This counts as long as the
  // stroke is on the pad. A stroke is the same object in every step of the history, also when an
  // undone deletion brings it back.
  const groundsByStroke = new WeakMap();
  let current = null;

  function findFit(strokes, { item, page }) {
    for (const stroke of strokes) {
      const ground = groundsByStroke.get(stroke);
      if (ground && ground.page === page && isSameFile(ground.item, item)) return ground.fit;
    }
    return null;
  }

  return {
    get current() {
      return current;
    },

    // To be called when a stroke over the picture is finished.
    rememberFit(stroke, { item, page }, fit = current.fit) {
      groundsByStroke.set(stroke, { item, page, fit });
    },

    isDrawnOn: (strokes, picture) => findFit(strokes, picture) !== null,

    // To be called when the strokes on the pad, the window, the picture or its size change.
    // `isDrawing` tells of a stroke that is not finished yet: it holds the picture under it, too.
    // `placed` comes with another picture or another area of it: where it was put, and the fit
    // that this place was measured with. Answers whether the picture lies differently now.
    update({ strokes, isDrawing = false, visibleArea, picture, zoom, placed = null }) {
      const previous = current;
      const former = placed
        ? { ...placed, scale: getScale(placed.fit || visibleArea, picture, zoom) }
        : current;
      current = layOutPicture({
        drawnFit: findFit(strokes, picture) || (isDrawing && !placed ? current.fit : null),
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
