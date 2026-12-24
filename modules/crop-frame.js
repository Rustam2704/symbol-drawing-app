import {
  clampPointToRect,
  makeCenteredSquare,
  makeRect,
  previewRectToImageCrop,
  previewSquareToImageCrop,
} from "./crop-geometry.js";

const ORIGIN = { x: 0, y: 0 };
// The picture seen as a preview of itself.
const PICTURE_ITSELF = { x: 0, y: 0, scale: 1, space: ORIGIN };

function toPicturePoint(point, preview) {
  const inside = clampPointToRect(point, preview);
  const space = preview.space || ORIGIN;
  return {
    x: (inside.x - preview.x) / preview.scale + space.x,
    y: (inside.y - preview.y) / preview.scale + space.y,
  };
}

// The shapes answer null for a frame that is too small: a tap is not a selection.
export function makeCornerFrame(start, point, smallest) {
  const frame = makeRect(start, point);
  return Math.min(frame.width, frame.height) > smallest ? frame : null;
}

export function makeSquareFrame(center, point, smallest, space) {
  const side = Math.max(Math.abs(point.x - center.x), Math.abs(point.y - center.y)) * 2;
  return side >= smallest ? makeCenteredSquare(center, side, space, smallest) : null;
}

export function roundAreaFrame(frame, image) {
  return previewRectToImageCrop(frame, PICTURE_ITSELF, image);
}

export function roundSquareFrame(frame) {
  return previewSquareToImageCrop(frame, PICTURE_ITSELF);
}

// The frame of a crop dialog. The frame and the point it is drawn from are kept in pixels of the
// picture. The preview changes its size with the window, so it only serves to read the pointer.
export function createCropFrame(makeFrame) {
  let current = null;
  let beforeDrag = null;
  let anchor = null;

  return {
    get current() {
      return current;
    },

    set(frame) {
      current = frame;
      beforeDrag = frame;
    },

    startDrag(point, preview) {
      beforeDrag = current;
      anchor = toPicturePoint(point, preview);
    },

    // `smallest` is the shortest side of a frame on the preview.
    drag(point, preview, smallest) {
      current = makeFrame(anchor, toPicturePoint(point, preview), smallest / preview.scale, preview.space)
        || beforeDrag;
    },

    cancelDrag() {
      current = beforeDrag;
    },
  };
}
