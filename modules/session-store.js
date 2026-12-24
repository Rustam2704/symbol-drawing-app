import { THEME_COLORS } from "./app-settings.js";
import { createRandomName } from "./tab-identity.js";

const KEY = "symbolPracticeSession";
const FORMAT = 1;
// The strokes come last in a record, so that what stands before them can be read without them.
const STROKES_START = ',"strokes":[';
const ANCESTORS_KEPT = 32;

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
// As createRandomName makes them.
const isRandomName = (value) => typeof value === "string" && /^[0-9a-z]{1,7}(-[0-9a-z]{1,7}){3}$/.test(value);
const isVersion = (value) => isRandomName(value?.page) && Number.isSafeInteger(value.sequence) && value.sequence > 0;
const nameVersion = ({ page, sequence }) => ({ page, sequence });

// The position of the slider, null when there is none. A record may have it as text.
function readScale(value) {
  const scale = typeof value === "string" ? parseFloat(value) : value;
  return Number.isFinite(scale) ? scale : null;
}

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
    scale: readScale(picture.scale),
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

// A version of the content is named by the page that made it and by the number of the change in that
// page: { page, sequence }. The lineage of a record is its version and `ancestors`: the versions
// that this one grew from, the last one of each page, the nearest first.
// Answers null when the record has none that can be used.
function readLineage(head) {
  const ancestors = head?.ancestors;
  const isValid = isVersion(head)
    && Array.isArray(ancestors) && ancestors.length <= ANCESTORS_KEPT && ancestors.every(isVersion);
  if (!isValid) return null;
  return { ...nameVersion(head), ancestors: ancestors.map(nameVersion) };
}

// Whether the record of this lineage was made from that version and is not the version itself. The
// changes of one page follow each other, so a higher number of a page contains its lower ones.
function isLater(lineage, version) {
  const isSame = lineage.page === version.page && lineage.sequence === version.sequence;
  return !isSame && [lineage, ...lineage.ancestors]
    .some(({ page, sequence }) => page === version.page && sequence >= version.sequence);
}

// The shared record of the strokes of this revision: `line` names the tab that has drawn them and
// their lineage, `head` is what the record tells besides the strokes. Answers null when the record
// has other strokes or does not tell whose they are.
function readDrawer(text, revision) {
  const head = text ? readHead(text) : null;
  const lineage = readLineage(head);
  if (!lineage || head.revision !== revision || !isRandomName(head.tab)) return null;
  return { line: { tab: head.tab, ...lineage }, head };
}

// What a record tells besides its lineage and its rights: the strokes are named by their revision.
// The order is always the same and a field without a value is left out, so that the same content is
// the same text, whether a value was null or missing and in whichever shape a scale was given.
function describe({ penTheme, penColor, recentColors, folder, picture, grounds }, revision) {
  const scale = readScale(picture?.scale);
  const described = {
    format: FORMAT, revision, penTheme, penColor, recentColors, folder,
    // Always text: earlier versions of the program, which know only this picture, take the number 0
    // (the smallest scale) for "no scale".
    picture: picture && { ...picture, scale: scale === null ? null : String(scale) },
    grounds: Array.isArray(grounds)
      ? grounds.map((ground) => ({ ...ground, scale: readScale(ground?.scale) }))
      : grounds,
  };
  return JSON.stringify(described, (key, value) => value ?? undefined);
}

// What a content consists of besides its strokes. Fields that mean something only together change
// together: the theme tells whose pens the colours are.
const CONTENT_PARTS = [["penTheme", "penColor", "recentColors"], ["folder"], ["picture"], ["grounds"]];

// The fields of the parts, each as a whole, that have one of these fields.
function listParts(fields) {
  return CONTENT_PARTS.filter((part) => part.some((field) => fields.includes(field))).flat();
}

// The fields of the parts that differ between two described contents: `before`, null when there
// is none, and `now`.
function listChanged(before, now) {
  const former = JSON.parse(before);
  const latest = JSON.parse(now);
  return listParts(CONTENT_PARTS.flat()
    .filter((field) => JSON.stringify(former?.[field]) !== JSON.stringify(latest[field])));
}

// The content of a record with only these fields replaced by those of a described content.
function addChanges(head, fields, now, revision) {
  const latest = JSON.parse(now);
  // A field that the page has no value for has none in the record either.
  return describe({ ...head, ...Object.fromEntries(fields.map((field) => [field, latest[field]])) }, revision);
}

// What a tab's record tells of the content that the shared record has taken, where it is not the
// content of the tab's record itself: these fields as they are in the described content `before`,
// null for a field that has nothing there.
function listFormer(before, fields) {
  const former = JSON.parse(before);
  return Object.fromEntries(fields.map((field) => [field, former?.[field] ?? null]));
}

// The described content that the shared record has taken, from the content of a tab's record and
// what `listFormer` has put into the record as `waits`. It is only ever compared with, field by
// field, so whatever else stands there tells nothing.
function restoreFormer(content, waits) {
  if (waits === null || typeof waits !== "object") return content;
  try {
    // Without its empty values, like every described content.
    return JSON.stringify({ ...JSON.parse(content), ...waits }, (key, value) => value ?? undefined);
  } catch {
    // Nested deeper than can be written again: no program has made it, and it tells nothing.
    return content;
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
// `tab` is the identity of the tab, null when it has none. With it each record also has a lineage,
// and the shared one names the tab whose drawing it holds: so a page finds out what the later pages
// of its tab have made of the drawing.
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
  // The content that this store read or stored last and its lineage, null when there was none.
  let content = null;
  let lineage = null;
  // The content up to which the changes of this page are in the shared record, null when none of
  // it is: `content`, but for a change that the shared record has not taken. The tab's record tells
  // where the two differ, so that a reload knows as much as the page did.
  let sharedContent = null;
  // The name of this page in the versions that it makes, and how many it has stored.
  const page = createRandomName();
  let changes = 0;
  forget();

  function forget() {
    held = { strokes: "", revision: null, replaces: null };
    content = null;
    lineage = null;
    sharedContent = null;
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

  // The lineage of the shared record, null when it holds the drawing of another tab.
  function readSharedLineage(text) {
    const head = tab !== null && text ? readHead(text) : null;
    return head?.tab === tab ? readLineage(head) : null;
  }

  // The one rule for which record is the newest of this tab: its own one, unless the shared one is
  // of this same tab and was made from it. That happens where the tab's storage has no room for the
  // drawing, and in Firefox: a page that Back revives there, and its reload too, sees the tab's
  // storage as it was when the page was left, while the shared storage is always as it is now.
  // `version` is null where there is nothing yet or a record of an earlier time without a lineage:
  // whatever a page of this tab has stored with one is later.
  // So no version is ever replaced by one that was not made from it. The accepted limits:
  // - Another tab has drawn meanwhile, and the shared record is its drawing: a page that is revived
  //   in Firefox cannot know what a later page of its own tab did.
  // - As long as this tab shows the drawing of another one and has no stroke of its own, whatever
  //   else is changed here (the place of the picture, its crop, another picture, the folder, the
  //   colours) is no version of its own: an earlier page of this tab that is revived in Firefox does
  //   not learn of it, and what is drawn there takes its place.
  // - Nor can such a page know when the later page found no room in the shared storage.
  // - A duplicated tab has the same identity and cannot be told from a later page of the same tab. A
  //   page of the original that Back or Forward brings back takes the later content of the copy as
  //   long as it knows of no change in the original since. In Firefox an earlier page cannot see what
  //   a later page of the original has drawn, and takes the content of the copy in spite of it.
  //   Where both changes are known, none takes the place of the other.
  // - More than ANCESTORS_KEPT pages, one after the other, have changed the drawing while an earlier
  //   page was waiting in the browser's page cache: that page no longer finds itself among them.
  function isContinued(shared, version) {
    const later = readSharedLineage(shared);
    return later !== null && (version === null || isLater(later, version));
  }

  // The records in the order in which a page of this tab would try them now.
  function inReadingOrder(own, shared) {
    return isContinued(shared, own ? readLineage(readHead(own)) : null) ? [shared, own] : [own, shared];
  }

  // The number of strokes that `read` would take from a record, null when it would pass the record
  // over. A record may be as large as the storage, so what was found is kept with the text that it
  // was found in: for the record of the tab and for the shared one.
  let counted = [];
  function countRead(text) {
    const known = counted.find((entry) => entry.text === text);
    if (known) return known.strokes;
    let strokes = null;
    try {
      const saved = JSON.parse(text);
      if (saved?.format === FORMAT) strokes = readSession(saved).strokes.length;
    } catch {
      // Damaged: `read` goes on to the other record.
    }
    counted = [{ text, strokes }, ...counted].slice(0, 2);
    return strokes;
  }

  // The number of strokes in the first of the records that can be read, 0 when none can.
  function countStrokes(texts) {
    for (const text of texts) {
      const strokes = text ? countRead(text) : null;
      if (strokes !== null) return strokes;
    }
    return 0;
  }

  // The lineage of a change that is made here.
  function growLineage() {
    const version = { page, sequence: changes + 1 };
    if (lineage === null) return { ...version, ancestors: [] };
    if (lineage.page === page) return { ...version, ancestors: lineage.ancestors };
    return { ...version, ancestors: [nameVersion(lineage), ...lineage.ancestors].slice(0, ANCESTORS_KEPT) };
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
      for (const text of inReadingOrder(own, shared)) {
        try {
          const saved = JSON.parse(text || "null");
          if (saved?.format !== FORMAT) continue;
          const session = readSession(saved);
          remember(saved, session.strokes);
          content = describe(saved, held.revision);
          // What the shared record did not take of this record waits for it after a reload, too.
          sharedContent = restoreFormer(content, saved.waits);
          lineage = tab === null ? null : readLineage(saved);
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
      return (own !== undefined && own !== tabRecord) || isContinued(shared, lineage);
    },

    // What a failed `write` has left: how many strokes a reload of this page (`after` is "reload")
    // or the next opening of the program ("nextOpening") would bring back now. It need not be the
    // beginning of what is on the pad: the drawing may have been deleted and brought back since the
    // last record that found room. Only the asked one is read: the other record may be one that
    // every stroke changes.
    countStored(after) {
      const [own, shared] = readTexts();
      return countStrokes(after === "reload" ? inReadingOrder(own, shared) : [shared]);
    },

    // Answers separately whether the drawing outlives a reload and whether it is there the next
    // time the program is opened: "kept", "failed" (what was stored before is still there) or
    // "unavailable" (the browser allows no such storage). The next opening can also be
    // "occupied": the shared record has another drawing or cannot be read, and the strokes here have
    // not changed since.
    // `grounds` tells which pictures the strokes were drawn over: a list of { picture, strokes }.
    write({ strokes, grounds = [], ...others }) {
      const [own, shared] = storages();
      const packed = packAll(strokes);
      const isChanged = packed !== held.strokes;
      held.strokes = packed;
      if (isChanged || !held.revision) held.revision = createRandomName();
      const { revision } = held;
      const nextContent = describe({ ...others, grounds: packGrounds(grounds, strokes) }, revision);
      // Whoever shows the strokes of another tab leaves the shared record to that tab, whose pages
      // still have to find it. What is changed here besides the strokes is then no version of its
      // own: the earlier pages of this tab could not find it and would go on from the version before,
      // and this page would never learn of their strokes.
      const drawer = readDrawer(readTexts()[1], revision);
      const isOfAnotherTab = drawer !== null && drawer.line.tab !== tab;
      // The same content keeps its lineage, so that a page which only loads changes no record.
      const isSameVersion = lineage !== null && (isOfAnotherTab || nextContent === content);
      let nextLineage = null;
      if (tab !== null) nextLineage = isSameVersion ? lineage : growLineage();
      const makeRecord = (described, more) => {
        const added = JSON.stringify(more).slice(1, -1);
        return `${described.slice(0, -1)}${added && `,${added}`}${STROKES_START}${packed}]}`;
      };

      // Every tab that shows these strokes may have changed the rest since it was read here (the
      // place of a picture, a crop, a colour), whichever of them has drawn the strokes. So while the
      // shared record has the strokes of this page, it stays as it is but for what was changed on
      // this page: the whole content of this page would undo the changes of the others. The
      // accepted limit: where two tabs that show the same strokes change the same part, the next
      // opening shows the one that was stored last. With a new stroke the page stores all that it
      // shows: the stroke was drawn over that.
      const sharedLine = isOfAnotherTab ? drawer.line : nextLineage && { tab, ...nextLineage };
      const changed = listChanged(sharedContent, nextContent);
      const sharedRecord = makeRecord(
        drawer === null ? nextContent : addChanges(drawer.head, changed, nextContent, revision),
        { ...sharedLine },
      );
      const nextOpening = writeShared(shared, sharedRecord, isChanged);
      if (nextOpening === "kept") sharedContent = nextContent;
      // What a shared storage that is full or cannot be used has not taken, it may take later, also
      // after a reload: the tab's record keeps the right to replace the shared record, and tells
      // what of the content waits. Without that a reloaded page would drop the change, or put all
      // that it shows over what the other tabs have changed meanwhile. Only a change under strokes
      // that the shared record has can wait so: strokes that it has not got take all with them when
      // they get there, and what they were drawn over before would only take room that they need.
      // A record of which all is taken tells nothing, so that a page which only loads changes none.
      const isWaiting = nextOpening === "failed" || nextOpening === "unavailable";
      const hasWaitingPart = isWaiting && changed.length > 0 && held.replaces === held.revision;
      // The right to replace the record of these very strokes, or none where there is no record,
      // is what a reload takes a record to have anyway: told, it would change the text of the
      // record at the first load after it.
      const hasOwnRight = isWaiting && held.replaces !== null && held.replaces !== held.revision;
      const rights = {
        replaces: hasOwnRight ? held.replaces : undefined,
        waits: hasWaitingPart ? listFormer(sharedContent, changed) : undefined,
      };
      const reload = writeTab(own, makeRecord(nextContent, { ...nextLineage, ...rights }), nextOpening === "kept");
      if (reload === "kept" || nextOpening === "kept") {
        content = nextContent;
        lineage = nextLineage;
        // A number that no record got stays free.
        if (lineage?.page === page) changes = lineage.sequence;
      }
      return { reload, nextOpening };
    },
  };
}
