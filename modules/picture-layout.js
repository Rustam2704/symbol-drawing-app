import { isFolderOfItem, isSameFile } from "./library-utils.js";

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

// A stored drawing of an earlier time may not tell the version, the time or the size of the file, and
// may name its folder in the former way.
function isGroundOf(ground, { item, page }) {
  const { folder, version, mtime, size } = ground.item;
  const file = {
    ...ground.item,
    folder: isFolderOfItem(folder, item) ? item.folder : folder,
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
  // The place as a record of the drawing gave it, as long as only the window has changed since:
  // null once the user has moved the picture or strokes hold it.
  let recorded = null;
  // How the picture lay when the user began a change that may yet be taken back as a whole, and
  // whose place that was: the picture's own or that of the strokes over it.
  let begun = null;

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

  // What the user does to the picture: from then on the place is the user's own.
  function changePlace(next) {
    const isMoved = setPlace(next);
    if (isMoved) recorded = null;
    return isMoved;
  }

  return {
    // Null without a picture.
    get current() {
      return shown && { ...place, scale: getScale(place, shown) };
    },

    // The place as a record of the drawing keeps it, null without a picture. A picture that nobody
    // has touched since its place was read from a record keeps the very numbers that were read,
    // whatever size the window has now: a page that changes nothing stores nothing new.
    get record() {
      return shown && (recorded || place);
    },

    // To be called when a picture is put on the pad, also when it is the same one again. Without
    // strokes over it, it lies in the middle in the size `zoom`, or at the `stored` place, which
    // may come from a window of another size.
    show(picture, { strokes, visibleArea, zoom, stored = null }) {
      shown = picture;
      ground = findGround(strokes);
      recorded = null;
      if (ground) {
        place = ground.place;
      } else {
        const start = stored || { crop: null, fit: null, zoom, offsetX: 0, offsetY: 0 };
        const fitted = { ...start, fit: start.fit || visibleArea };
        place = resize(fitted, { fit: visibleArea }, picture);
        if (stored) recorded = fitted;
      }
      // A change that is under way goes on over this picture, from where it lies now.
      if (begun) begun = { shown, ground, place, recorded };
    },

    // To be called when the pad is without a picture.
    clear() {
      shown = null;
      place = null;
      ground = null;
      recorded = null;
      begun = null;
    },

    // To be called when a stroke is finished, before `follow` gets it among the strokes.
    hold(stroke) {
      if (!shown) return;
      ground ||= { item: shown.item, page: shown.page, place };
      groundsByStroke.set(stroke, ground);
      recorded = null;
    },

    // To be called when the strokes on the pad or the window change. `isDrawing` tells of a stroke
    // that is not finished yet: it holds the picture under it, too. Answers whether the picture
    // lies differently now.
    follow({ strokes, isDrawing = false, visibleArea }) {
      if (!shown) return false;
      ground = findGround(strokes);
      if (ground) {
        recorded = null;
        return setPlace(ground.place);
      }
      return !isDrawing && setPlace(resize(place, { fit: visibleArea }, shown));
    },

    // What the user does to the picture. Under strokes this is remembered for them.
    move(x, y) {
      return Boolean(shown) && changePlace({ ...place, offsetX: place.offsetX + x, offsetY: place.offsetY + y });
    },

    setZoom(zoom) {
      return Boolean(shown) && changePlace(resize(place, { zoom }, shown));
    },

    setCrop(crop) {
      return Boolean(shown) && changePlace({ ...place, crop, offsetX: 0, offsetY: 0 });
    },

    // Around what the user does in one go and may not have meant (a press on the scale that the
    // system takes away to scroll the page). `cancelChange` puts the picture where it lay at
    // `beginChange` or, when it came later, where it lay when it came, with the very numbers:
    // undoing the steps one by one would only come near them. It answers false and leaves the
    // picture where it lies when that place is not there to go back to: no change was begun, or
    // strokes came or went since and the place is theirs now. A press may be taken away more than
    // once, a finger at a time. Whoever shows the scale shows that of the picture afterwards.
    beginChange() {
      begun = { shown, ground, place, recorded };
    },

    cancelChange() {
      if (!shown || begun?.shown !== shown || begun.ground !== ground) return false;
      recorded = begun.recorded;
      // Without strokes the picture follows the window, which may have changed meanwhile.
      setPlace(ground ? begun.place : resize(begun.place, { fit: place.fit }, shown));
      return true;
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
