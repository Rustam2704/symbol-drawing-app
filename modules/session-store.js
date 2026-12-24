const KEY = "symbolPracticeSession";
const FORMAT = 1;

// Points are kept as whole numbers in one list: a drawing takes a fraction of the space
// that the same points take as objects.
function packStroke(stroke) {
  const points = [];
  let previousTime = stroke.points[0]?.time || 0;
  for (const point of stroke.points) {
    const time = Math.round(point.time || 0);
    points.push(Math.round(point.x * 10), Math.round(point.y * 10), time - Math.round(previousTime), Math.round(point.pressure * 1000));
    previousTime = time;
  }
  return JSON.stringify({ type: stroke.type, color: stroke.color, size: stroke.size, scale: stroke.scale, points });
}

function unpackStroke(packed) {
  const points = [];
  let time = 0;
  for (let index = 0; index + 3 < packed.points.length; index += 4) {
    time += packed.points[index + 2];
    points.push({
      x: packed.points[index] / 10,
      y: packed.points[index + 1] / 10,
      time,
      pressure: packed.points[index + 3] / 1000,
    });
  }
  const isValid = points.length > 0
    && ["freehand", "brush", "pressure"].includes(packed.type)
    && isColor(packed.color)
    && packed.size > 0
    && points.every((point) => [point.x, point.y, point.time, point.pressure].every(Number.isFinite));
  if (!isValid) throw new Error("Unknown stroke format.");
  return { type: packed.type, color: packed.color, size: packed.size, scale: packed.scale || 1, points, complete: true };
}

const isColor = (value) => /^#[0-9a-f]{6}$/.test(value);
const isName = (value) => typeof value === "string" && value !== "";
const areNumbers = (...values) => values.every(Number.isFinite);

function readPicture(picture) {
  if (!isName(picture?.name) || !isName(picture.folder) || !["image", "pdf"].includes(picture.type)) return null;
  const { crop, fit } = picture;
  return {
    ...picture,
    crop: crop && areNumbers(crop.x, crop.y, crop.width, crop.height) && crop.width > 0 && crop.height > 0 ? crop : null,
    fit: fit && areNumbers(fit.width, fit.height) && fit.width > 0 && fit.height > 0 ? fit : null,
    scale: areNumbers(parseFloat(picture.scale)) ? picture.scale : null,
    offsetX: areNumbers(picture.offsetX) ? picture.offsetX : 0,
    offsetY: areNumbers(picture.offsetY) ? picture.offsetY : 0,
  };
}

// A part that cannot be used is left out; the strokes are worth more than the rest.
function readSession(saved) {
  const { recentColors } = saved;
  return {
    strokes: saved.strokes.map(unpackStroke),
    penColor: isColor(saved.penColor) ? saved.penColor : null,
    recentColors: Array.isArray(recentColors) && recentColors.length === 3 && recentColors.every(isColor)
      ? recentColors
      : null,
    folder: isName(saved.folder) ? saved.folder : "",
    picture: readPicture(saved.picture),
  };
}

// The drawing is kept for the tab itself (reload, a visit to another page) and, for the next
// time the program is opened, in the storage that all tabs share.
export function createSessionStore({
  getStorages = () => [globalThis.sessionStorage, globalThis.localStorage],
} = {}) {
  const packedStrokes = new WeakMap();

  function storages() {
    try {
      return getStorages().filter(Boolean);
    } catch {
      return [];
    }
  }

  function pack(stroke) {
    if (!packedStrokes.has(stroke)) packedStrokes.set(stroke, packStroke(stroke));
    return packedStrokes.get(stroke);
  }

  return {
    read() {
      for (const storage of storages()) {
        try {
          const saved = JSON.parse(storage.getItem(KEY) || "null");
          if (saved?.format !== FORMAT) continue;
          return readSession(saved);
        } catch {
          // Damaged or written by another version: the next storage may have a usable one.
        }
      }
      return null;
    },

    // Answers whether the drawing is kept. Where the browser allows no storage at all there is
    // nothing to lose, and the answer is yes. A drawing that has outgrown the storage leaves its
    // earlier state there.
    write({ strokes, ...rest }) {
      const available = storages();
      const text = `${JSON.stringify({ format: FORMAT, ...rest }).slice(0, -1)},"strokes":[${strokes.map(pack).join(",")}]}`;
      const kept = available.filter((storage) => {
        try {
          storage.setItem(KEY, text);
          return true;
        } catch (error) {
          console.warn("The drawing could not be stored.", error);
          return false;
        }
      });
      if (kept.length) {
        // A smaller storage must not answer later with an earlier drawing.
        available.filter((storage) => !kept.includes(storage)).forEach((storage) => storage.removeItem(KEY));
      }
      return kept.length > 0 || available.length === 0;
    },
  };
}
