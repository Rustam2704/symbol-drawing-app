import { THEME_COLORS } from "./app-settings.js";
import { createRandomName } from "./tab-identity.js";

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
  // A file that was dropped on the page has no folder.
  if (!isName(picture?.name) || typeof picture.folder !== "string" || !["image", "pdf"].includes(picture.type)) return null;
  const { isDrawnOn, drawnBy, ...known } = picture;
  const { crop, fit } = picture;
  return {
    ...known,
    version: isName(picture.version) ? picture.version : null,
    crop: crop && areNumbers(crop.x, crop.y, crop.width, crop.height) && crop.width > 0 && crop.height > 0 ? crop : null,
    fit: fit && areNumbers(fit.width, fit.height) && fit.width > 0 && fit.height > 0 ? fit : null,
    scale: areNumbers(parseFloat(picture.scale)) ? parseFloat(picture.scale) : null,
    offsetX: areNumbers(picture.offsetX) ? picture.offsetX : 0,
    offsetY: areNumbers(picture.offsetY) ? picture.offsetY : 0,
  };
}

// The pictures that the strokes were drawn over, each with its place and its strokes. A record has
// the numbers of the strokes; `strokes` has null for a damaged one.
function readGrounds(saved, strokes) {
  return listGrounds(saved).flatMap((ground) => {
    const picture = readPicture(ground);
    const own = Array.isArray(ground?.drawnBy) ? ground.drawnBy.map((number) => strokes[number]).filter(Boolean) : [];
    return picture?.fit && own.length ? [{ picture, strokes: own }] : [];
  });
}

// Earlier records have only the shown picture. The oldest of them do not tell whether it was drawn
// on: in their time any drawing held it.
function listGrounds({ grounds, picture, strokes }) {
  if (Array.isArray(grounds)) return grounds;
  return picture && picture.isDrawnOn !== false ? [{ ...picture, drawnBy: [...strokes.keys()] }] : [];
}

// A part that cannot be used is left out; the strokes are worth more than the rest.
function readSession(saved) {
  const { recentColors } = saved;
  const unpacked = saved.strokes.map(unpackStroke);
  const strokes = unpacked.filter(Boolean);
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
    grounds: readGrounds(saved, unpacked),
  };
}

// The name "strokes" must not stand in a record before the strokes themselves: STROKES_START.
function packGrounds(grounds, strokes) {
  const numbers = new Map(strokes.map((stroke, index) => [stroke, index]));
  return grounds.map((ground) => ({
    ...ground.picture,
    drawnBy: ground.strokes.map((stroke) => numbers.get(stroke)),
  }));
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

// What a stored record is known by: its revision or, when it is damaged or has none, a number made
// of its whole text.
function identify(text) {
  const revision = readHead(text)?.revision;
  if (isName(revision)) return revision;
  let first = 0xdeadbeef;
  let second = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 2654435761);
    second = Math.imul(second ^ code, 1597334677);
  }
  return `text:${text.length}-${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`;
}

// The drawing is kept twice: for the tab itself (reload, a visit to another page) and, for the
// next time the program is opened, in the storage that all tabs share. The shared record is one
// for all tabs, so each record names its strokes with a revision: a tab that has not changed its
// strokes replaces only a record of the same strokes, never a drawing made in another tab.
// `tab` is the identity of the tab, null when it has none. With it each record also tells which tab
// wrote it and, by a sequence that grows with every write, which of that tab's records is later.
export function createSessionStore({
  getStorages = () => [globalThis.sessionStorage, globalThis.localStorage],
  tab = null,
} = {}) {
  const packedStrokes = new WeakMap();
  // The strokes this tab read or wrote last, their revision, and what the shared record that they
  // may replace is known by. The last two differ only while a change of the strokes has not found
  // room in the shared storage.
  let held;
  // The whole record of the tab as this store read or wrote it last, null when there was none.
  // Another text there was written by a later page of the tab.
  let tabRecord = null;
  // The highest sequence among the records of this tab that this store has read or written.
  let sequence = 0;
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

  // The tab's record and the shared one: null where there is none, undefined where nothing can be read.
  function readTexts() {
    return storages().map((storage) => {
      try {
        return storage?.getItem(KEY);
      } catch {
        return undefined;
      }
    });
  }

  // Answers 0 for a record that another tab wrote or that does not tell its tab.
  function sequenceOf(text) {
    const head = tab !== null && text ? readHead(text) : null;
    return head?.tab === tab && Number.isSafeInteger(head.sequence) ? head.sequence : 0;
  }

  // The one rule for which record is the newest of this tab: its own one, unless this same tab wrote
  // the shared one later. That happens where the tab's storage has no room for the drawing, and in
  // Firefox: a page that Back revives there, and its reload too, sees the tab's storage as it was
  // when the page was left, while the shared storage is always as it is now. The record of another
  // tab never takes the place of an own one.
  // Two limits are accepted. A duplicated tab begins with a copy of the tab's storage and so with
  // the same identity: when both copies are then drawn on, a reload of one takes the later drawing
  // of the other. And when the later page could not store its drawing in the shared storage, or
  // another tab has replaced it there since, a page that is revived in Firefox cannot know of it.
  const isSharedLater = (shared, ownSequence) => sequenceOf(shared) > ownSequence;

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

  function mayReplace(text, identity) {
    if (identity === held.revision || identity === held.replaces) return true;
    const head = readHead(text);
    // Written before there were revisions, but the strokes are the same.
    return head !== null && !head.revision && text.endsWith(`${STROKES_START}${held.strokes}]}`);
  }

  function writeShared(storage, text, isChanged) {
    if (!storage) return "unavailable";
    try {
      const present = storage.getItem(KEY);
      if (present !== null) {
        const identity = identify(present);
        if (!isChanged && !mayReplace(present, identity)) return "occupied";
        // Kept until there is room. It names this one record, so whatever another tab writes
        // there meanwhile is safe.
        held.replaces = identity;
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
      tabRecord = text;
      return "kept";
    } catch (error) {
      console.warn("The drawing could not be stored for this tab.", error);
      if (!isShared) return "failed";
      // A reload then finds the shared record, and not an earlier state of the drawing here.
      storage.removeItem(KEY);
      tabRecord = null;
      return "kept";
    }
  }

  return {
    read() {
      forget();
      const [own, shared] = readTexts();
      tabRecord = own ?? null;
      sequence = Math.max(sequence, sequenceOf(own), sequenceOf(shared));
      for (const text of isSharedLater(shared, sequenceOf(own)) ? [shared, own] : [own, shared]) {
        try {
          const saved = JSON.parse(text || "null");
          if (saved?.format !== FORMAT) continue;
          const session = readSession(saved);
          remember(saved, session.strokes);
          return session;
        } catch {
          // Damaged or written by another version: the other record may be a usable one.
        }
      }
      return null;
    },

    // Whether another page of this tab has stored its state since this store read or wrote the
    // newest record: what is held here is then an earlier state, and writing it would undo that one.
    isBehind() {
      const [own, shared] = readTexts();
      // Where nothing can be read, there is nothing newer to begin from.
      return (own !== undefined && own !== tabRecord) || isSharedLater(shared, sequence);
    },

    // Answers separately whether the drawing outlives a reload and whether it is there the next
    // time the program is opened: "kept", "failed" (what was stored before is still there) or
    // "unavailable" (the browser allows no such storage). The next opening can also be
    // "occupied": the shared record has another drawing or cannot be read, and the strokes here
    // have not changed since.
    // `grounds` tells which pictures the strokes were drawn over: a list of { picture, strokes }.
    write({ strokes, grounds = [], ...others }) {
      const [own, shared] = storages();
      const packed = packAll(strokes);
      const isChanged = packed !== held.strokes;
      held.strokes = packed;
      if (isChanged || !held.revision) held.revision = createRandomName();
      const { revision } = held;
      const next = sequence + 1;
      const writer = tab === null ? {} : { tab, sequence: next };
      const rest = { ...others, grounds: packGrounds(grounds, strokes) };
      const makeRecord = (extra) => (
        `${JSON.stringify({ format: FORMAT, revision, ...writer, ...extra, ...rest }).slice(0, -1)}${STROKES_START}${packed}]}`
      );

      const nextOpening = writeShared(shared, makeRecord(), isChanged);
      // The right to replace the shared record outlives a reload, too.
      const replaces = nextOpening === "failed" ? held.replaces : undefined;
      const reload = writeTab(own, makeRecord({ replaces }), nextOpening === "kept");
      // A number that no record got stays free: the next page of the tab will use it.
      if (reload === "kept" || nextOpening === "kept") sequence = next;
      return { reload, nextOpening };
    },
  };
}
