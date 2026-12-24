import { isSameFile } from "./library-utils.js";

// The place of a picture is { crop, fit, zoom, offsetX, offsetY }: the area of the picture that is
// shown, or null for all of it; the area of the pad it is fitted into, in canvas pixels; how much
// larger the user has made it; and how far it was moved from the middle. The scale follows from
// the first three.
function getScale({ crop, fit, zoom }, picture) {
  const area = crop || picture;
  return Math.min(fit.width / area.width, fit.height / area.height) * zoom;
}

// The point in the middle of the pad stays there, so a moved picture cannot leave the pad.
function resize(place, change, picture) {
  const resized = { ...place, ...change };
  const growth = getScale(resized, picture) / getScale(place, picture);
  return { ...resized, offsetX: place.offsetX * growth, offsetY: place.offsetY * growth };
}

function isSamePlace(first, second, picture) {
  return first.crop === second.crop
    && first.offsetX === second.offsetX
    && first.offsetY === second.offsetY
    && getScale(first, picture) === getScale(second, picture);
}

// A stored drawing of an earlier time may not tell the version, the time or the size of the file.
function isGroundOf(ground, { item, page }) {
  const { version, mtime, size } = ground.item;
  const file = {
    ...ground.item,
    version: version ?? item.version,
    mtime: mtime ?? item.mtime,
    size: size ?? item.size,
  };
  return ground.page === page && isSameFile(file, item);
}

// The one owner of the place of the picture. A picture is { item, page, width, height }: the file,
// the page of a PDF and the size of the whole picture.
//
// Strokes stay on the picture they were drawn over. So the drawing remembers the whole place of
// every picture that it was drawn on: only the user changes it, and it is there again whenever
// that picture is. A picture nobody has drawn on is fitted into the part of the pad that is seen.
export function createPictureLayout() {
  // What each stroke was drawn over: { item, page, place }, one object for all strokes over the
  // same picture. It counts as long as one of them is on the pad. A stroke is the same object in
  // every step of the history, so an undone deletion brings the place back, too.
  const groundsByStroke = new WeakMap();
  // The picture on the pad, its place and, if one of the strokes there was drawn over it, its ground.
  let shown = null;
  let place = null;
  let ground = null;

  function findGround(strokes) {
    for (const stroke of strokes) {
      const found = groundsByStroke.get(stroke);
      if (found && isGroundOf(found, shown)) {
        found.item = shown.item;
        return found;
      }
    }
    return null;
  }

  // Answers whether the picture lies differently now.
  function setPlace(next) {
    const former = place;
    place = next;
    if (ground) ground.place = next;
    return !isSamePlace(former, next, shown);
  }

  return {
    // Null without a picture.
    get current() {
      return shown && { ...place, scale: getScale(place, shown) };
    },

    // To be called when a picture is put on the pad, also when it is the same one again. Without
    // strokes over it, it lies in the middle in the size `zoom`, or at the `stored` place, which
    // may come from a window of another size.
    show(picture, { strokes, visibleArea, zoom, stored = null }) {
      shown = picture;
      ground = findGround(strokes);
      if (ground) {
        place = ground.place;
        return;
      }
      const start = stored || { crop: null, fit: null, zoom, offsetX: 0, offsetY: 0 };
      place = resize({ ...start, fit: start.fit || visibleArea }, { fit: visibleArea }, picture);
    },

    // To be called when the pad is without a picture.
    clear() {
      shown = null;
      place = null;
      ground = null;
    },

    // To be called when a stroke is finished, before `follow` gets it among the strokes.
    hold(stroke) {
      if (!shown) return;
      ground ||= { item: shown.item, page: shown.page, place };
      groundsByStroke.set(stroke, ground);
    },

    // To be called when the strokes on the pad or the window change. `isDrawing` tells of a stroke
    // that is not finished yet: it holds the picture under it, too. Answers whether the picture
    // lies differently now.
    follow({ strokes, isDrawing = false, visibleArea }) {
      if (!shown) return false;
      ground = findGround(strokes);
      if (ground) return setPlace(ground.place);
      return !isDrawing && setPlace(resize(place, { fit: visibleArea }, shown));
    },

    // What the user does to the picture. Under strokes this is remembered for them.
    move(x, y) {
      return Boolean(shown) && setPlace({ ...place, offsetX: place.offsetX + x, offsetY: place.offsetY + y });
    },

    setZoom(zoom) {
      return Boolean(shown) && setPlace(resize(place, { zoom }, shown));
    },

    setCrop(crop) {
      return Boolean(shown) && setPlace({ ...place, crop, offsetX: 0, offsetY: 0 });
    },

    // The memory of the drawing as a list of { item, page, place, strokes }, to be stored with it
    // and to be given back before its pictures are shown.
    list(strokes) {
      const listed = new Map();
      for (const stroke of strokes) {
        const found = groundsByStroke.get(stroke);
        if (!found) continue;
        if (!listed.has(found)) listed.set(found, { ...found, strokes: [] });
        listed.get(found).strokes.push(stroke);
      }
      return [...listed.values()];
    },

    restore(grounds) {
      for (const { item, page, place: remembered, strokes } of grounds) {
        const restored = { item, page, place: remembered };
        strokes.forEach((stroke) => groundsByStroke.set(stroke, restored));
      }
    },
  };
}
