import { THEME_COLORS } from "./app-settings.js";

const KEY = "symbolPracticeSession";
const FORMAT = 1;
// The strokes come last in a record, so that what stands before them can be read without them.
const STROKES_START = ',"strokes":[';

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

// Answers null for a stroke that is damaged.
function unpackStroke(packed) {
  if (!Array.isArray(packed?.points)) return null;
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
  if (!isValid) return null;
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
    version: isName(picture.version) ? picture.version : null,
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
  const strokes = saved.strokes.map(unpackStroke).filter(Boolean);
  if (saved.strokes.length && !strokes.length) throw new Error("No stroke of the drawing can be read.");
  return {
    strokes,
    penTheme: Object.hasOwn(THEME_COLORS, saved.penTheme) ? saved.penTheme : null,
    penColor: isColor(saved.penColor) ? saved.penColor : null,
    recentColors: Array.isArray(recentColors) && recentColors.length === 3 && recentColors.every(isColor)
      ? recentColors
      : null,
    folder: isName(saved.folder) ? saved.folder : "",
    picture: readPicture(saved.picture),
  };
}

// Answers null when the record is damaged or has another format.
function readHead(text) {
  try {
    const head = JSON.parse(`${text.slice(0, text.indexOf(STROKES_START))}}`);
    return head.format === FORMAT ? head : null;
  } catch {
    return null;
  }
}

// crypto.randomUUID is missing when the page is opened over plain http from another device.
function createRevision() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join("-");
}

// The drawing is kept twice: for the tab itself (reload, a visit to another page) and, for the
// next time the program is opened, in the storage that all tabs share. The shared record is one
// for all tabs, so each record names its strokes with a revision: a tab that has not changed its
// strokes replaces only a record of the same strokes, never a drawing made in another tab.
export function createSessionStore({
  getStorages = () => [globalThis.sessionStorage, globalThis.localStorage],
} = {}) {
  const packedStrokes = new WeakMap();
  // The strokes this tab read or wrote last, their revision, and the revision of the shared
  // record that they may replace. The last two differ only while a change of the strokes has
  // not found room in the shared storage.
  let held;
  forget();

  function forget() {
    held = { strokes: "", revision: null, replaces: null };
  }

  function storages() {
    try {
      return getStorages();
    } catch {
      return [];
    }
  }

  function pack(stroke) {
    if (!packedStrokes.has(stroke)) packedStrokes.set(stroke, packStroke(stroke));
    return packedStrokes.get(stroke);
  }

  const packAll = (strokes) => strokes.map(pack).join(",");

  function remember(saved, strokes) {
    const skipped = saved.strokes.length - strokes.length;
    if (skipped) console.warn(`Damaged strokes of the last drawing that were left out: ${skipped}.`);
    // Without its damaged strokes this is not the drawing that the revision names: the shared
    // record may still have them whole.
    const revision = !skipped && isName(saved.revision) ? saved.revision : null;
    held = { strokes: packAll(strokes), revision, replaces: revision && (saved.replaces || revision) };
  }

  function mayReplace(text) {
    const head = readHead(text);
    if (!head) return false;
    if (head.revision) return [held.revision, held.replaces].includes(head.revision);
    // Written before there were revisions.
    return text.endsWith(`${STROKES_START}${held.strokes}]}`);
  }

  function writeShared(storage, text, isChanged) {
    if (!storage) return "unavailable";
    try {
      const present = storage.getItem(KEY);
      if (present !== null) {
        if (!isChanged && !mayReplace(present)) return "occupied";
        held.replaces = readHead(present)?.revision || null;
      }
      storage.setItem(KEY, text);
      held.replaces = held.revision;
      return "kept";
    } catch (error) {
      console.warn("The drawing could not be stored for the next opening.", error);
      return "failed";
    }
  }

  function writeTab(storage, text, isShared) {
    if (!storage) return "unavailable";
    try {
      storage.setItem(KEY, text);
      return "kept";
    } catch (error) {
      console.warn("The drawing could not be stored for this tab.", error);
      if (!isShared) return "failed";
      // A reload then finds the shared record, and not an earlier state of the drawing here.
      storage.removeItem(KEY);
      return "kept";
    }
  }

  return {
    read() {
      forget();
      for (const storage of storages()) {
        try {
          const saved = JSON.parse(storage?.getItem(KEY) || "null");
          if (saved?.format !== FORMAT) continue;
          const session = readSession(saved);
          remember(saved, session.strokes);
          return session;
        } catch {
          // Damaged or written by another version: the next storage may have a usable one.
        }
      }
      return null;
    },

    // Answers separately whether the drawing outlives a reload and whether it is there the next
    // time the program is opened: "kept", "failed" (what was stored before is still there) or
    // "unavailable" (the browser allows no such storage). The next opening can also be
    // "occupied": the shared record has another drawing or cannot be read, and the strokes here
    // have not changed since.
    write({ strokes, ...rest }) {
      const [tab, shared] = storages();
      const packed = packAll(strokes);
      const isChanged = packed !== held.strokes;
      held.strokes = packed;
      if (isChanged || !held.revision) held.revision = createRevision();
      const { revision } = held;
      const makeRecord = (extra) => (
        `${JSON.stringify({ format: FORMAT, revision, ...extra, ...rest }).slice(0, -1)}${STROKES_START}${packed}]}`
      );

      const nextOpening = writeShared(shared, makeRecord(), isChanged);
      // The right to replace the shared record outlives a reload, too.
      const replaces = nextOpening === "failed" ? held.replaces : undefined;
      const reload = writeTab(tab, makeRecord({ replaces }), nextOpening === "kept");
      return { reload, nextOpening };
    },
  };
}
