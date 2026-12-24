import assert from "node:assert/strict";
import test from "node:test";

import { createSessionStore } from "../modules/session-store.js";
import { ensureTabIdentity } from "../modules/tab-identity.js";

function memoryStorage(earlier = []) {
  const values = new Map(earlier);
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

function drawing() {
  return {
    folder: "images",
    strokes: [{
      type: "brush",
      color: "#1f1d1a",
      size: 12.5,
      scale: 2,
      complete: true,
      points: [
        { x: 10.5, y: 20.3, time: 1000, pressure: 0.5 },
        { x: 11.2, y: 21, time: 1016, pressure: 0.75 },
      ],
    }],
  };
}

// The time of a point counts from the beginning of its stroke.
const RESTORED_STROKES = [{
  ...drawing().strokes[0],
  points: [
    { x: 10.5, y: 20.3, time: 0, pressure: 0.5 },
    { x: 11.2, y: 21, time: 16, pressure: 0.75 },
  ],
}];

test("a drawing survives writing and reading", () => {
  const storages = [memoryStorage(), memoryStorage()];
  createSessionStore({ getStorages: () => storages }).write(drawing());

  const reloaded = createSessionStore({ getStorages: () => storages }).read();
  assert.equal(reloaded.folder, "images");
  assert.deepEqual(reloaded.strokes, RESTORED_STROKES);

  // A new tab has only the storage that all tabs share.
  const newTab = createSessionStore({ getStorages: () => [memoryStorage(), storages[1]] }).read();
  assert.deepEqual(newTab.strokes, RESTORED_STROKES);
});

test("a damaged copy is passed over for a usable one", () => {
  const storages = [memoryStorage(), memoryStorage()];
  const store = createSessionStore({ getStorages: () => storages });
  store.write(drawing());
  const [key] = storages[0].values.keys();

  for (const damaged of ["{", "{}", '{"format":1}', '{"format":1,"strokes":[{"type":"brush","points":[]}]}']) {
    storages[0].values.set(key, damaged);
    assert.deepEqual(store.read().strokes, RESTORED_STROKES);
  }
  storages[1].values.set(key, "{");
  assert.equal(store.read(), null);
});

test("parts that cannot be used are left out and the strokes stay", () => {
  const storage = memoryStorage();
  const store = createSessionStore({ getStorages: () => [storage] });
  const picture = {
    name: "symbol.png", folder: "images", type: "image", page: 1, scale: 400, offsetX: 5, offsetY: -3,
    crop: { x: 0, y: 0, width: 10, height: 10 }, fit: { width: 1000, height: 600 }, version: "18f-2a-7",
  };
  const colours = { penTheme: "current", penColor: "#1f1d1a", recentColors: ["#1f1d1a", "#237c6b", "#b3342d"] };
  store.write({ ...drawing(), ...colours, picture });
  assert.deepEqual(store.read(), { folder: "images", strokes: RESTORED_STROKES, ...colours, picture, grounds: [] });

  store.write({
    ...drawing(), folder: 7, penTheme: "toString", penColor: "red", recentColors: ["#1f1d1a"],
    picture: { ...picture, fit: {}, offsetX: "5", version: 7, scale: "wide" },
  });
  assert.deepEqual(store.read(), {
    folder: "", strokes: RESTORED_STROKES, penTheme: null, penColor: null, recentColors: null,
    picture: { ...picture, fit: null, offsetX: 0, version: null, scale: null },
    grounds: [],
  });

  store.write({ ...drawing(), picture: { name: "symbol.png" } });
  assert.equal(store.read().picture, null);
});

function pictureRecord(name, more = {}) {
  return {
    name, folder: "images", type: "image", version: "18f-2a-7", mtime: 1766577600.25, size: 42, page: 1,
    crop: { x: 0, y: 0, width: 10, height: 10 }, fit: { width: 1000, height: 600 }, scale: 400, offsetX: 5, offsetY: -3,
    ...more,
  };
}

test("every picture that was drawn on is stored with its place and its strokes", () => {
  const { shared, openTab } = browser();
  const strokes = addStroke(addStroke(addStroke(), 200), 300);
  const first = { picture: pictureRecord("a.pdf", { type: "pdf", page: 3 }), strokes: [strokes[0], strokes[2]] };
  const second = {
    picture: pictureRecord("b.png", { folder: "", source: "browser", version: null, crop: null }),
    strokes: [strokes[1]],
  };
  openTab().store.write({ folder: "images", strokes, picture: null, grounds: [first, second] });

  const { store, session } = openTab();
  assert.equal(session.picture, null);
  assert.deepEqual(session.grounds, [
    { picture: first.picture, strokes: [session.strokes[0], session.strokes[2]] },
    { picture: second.picture, strokes: [session.strokes[1]] },
  ]);
  // They are the strokes of the drawing themselves, not copies.
  assert.equal(session.grounds[0].strokes[1], session.strokes[2]);

  // Another place is not another drawing.
  const { revision } = recordOf(shared);
  const moved = { ...session.grounds[0], picture: { ...first.picture, offsetX: 70 } };
  assert.equal(store.write({ folder: "images", strokes: session.strokes, grounds: [moved] }).nextOpening, "kept");
  assert.equal(recordOf(shared).revision, revision);
  assert.deepEqual(openTab().session.grounds.map(({ picture }) => picture.offsetX), [70]);
});

test("a stored place that cannot be used is left out, and a damaged stroke does not shift the others", (t) => {
  t.mock.method(console, "warn", () => {});
  const { openTab } = browser();
  const { tab, store } = openTab();
  const strokes = addStroke(addStroke(addStroke(), 200), 300);
  store.write({ folder: "images", strokes });
  const record = recordOf(tab);
  record.strokes[0] = null;
  record.grounds = [
    null,
    { ...pictureRecord("lost.png"), drawnBy: [0, 7, "x"] },
    pictureRecord("nobody.png"),
    { ...pictureRecord("flat.png", { fit: null }), drawnBy: [1] },
    { ...pictureRecord("a.png"), drawnBy: [0, 2] },
  ];
  const { strokes: packed, ...head } = record;
  tab.setItem("symbolPracticeSession", JSON.stringify({ ...head, strokes: packed }));

  const { session } = openTab(tab);
  assert.equal(session.strokes.length, 2);
  assert.deepEqual(session.grounds, [{ picture: pictureRecord("a.png"), strokes: [session.strokes[1]] }]);
});

test("in an earlier record the shown picture is the one that was drawn on, unless it tells otherwise", () => {
  const { mtime, size, ...earlier } = pictureRecord("a.png", { scale: "400" });
  const read = (picture, strokes = [recordOfStroke(), recordOfStroke()]) => {
    const { shared, openTab } = browser();
    shared.setItem("symbolPracticeSession", JSON.stringify({ format: 1, folder: "images", picture, strokes }));
    return openTab().session;
  };
  for (const told of [{ isDrawnOn: true }, {}]) {
    const session = read({ ...earlier, ...told });
    assert.deepEqual(session.picture, { ...earlier, scale: 400 });
    assert.deepEqual(session.grounds, [{ picture: { ...earlier, scale: 400 }, strokes: session.strokes }]);
  }
  assert.deepEqual(read({ ...earlier, isDrawnOn: false }).grounds, []);
  assert.deepEqual(read({ ...earlier, isDrawnOn: false }).picture, { ...earlier, scale: 400 });
  assert.deepEqual(read(earlier, []).grounds, []);
  assert.deepEqual(read(null).grounds, []);
});

// One browser: every tab has its own storage and all of them share one.
function browser() {
  const shared = memoryStorage();
  function openTab(tab = memoryStorage()) {
    const store = createSessionStore({ getStorages: () => [tab, shared] });
    return { tab, store, session: store.read(), reload: () => openTab(tab) };
  }
  return { shared, openTab };
}

function addStroke(strokes = [], x = 100) {
  const [stroke] = drawing().strokes;
  return [...strokes, { ...stroke, points: [{ x, y: 5, time: 10, pressure: 0.5 }] }];
}

const recordOf = (storage) => JSON.parse(storage.getItem("symbolPracticeSession"));
const refuse = () => { throw new Error("quota exceeded"); };

test("a tab that did not draw does not replace the newer drawing of another tab", () => {
  const { shared, openTab } = browser();
  const first = openTab();
  first.store.write(drawing());
  const second = openTab();
  const newer = addStroke(second.session.strokes);
  assert.deepEqual(second.store.write({ folder: "images", strokes: newer }), { reload: "kept", nextOpening: "kept" });

  const stale = first.reload();
  assert.deepEqual(
    stale.store.write({ folder: "other", strokes: stale.session.strokes }),
    { reload: "kept", nextOpening: "occupied" },
  );
  assert.equal(openTab().session.strokes.length, 2);
  // For its own reload the tab keeps what is on its pad.
  assert.equal(stale.reload().session.strokes.length, 1);
  assert.equal(stale.reload().session.folder, "other");

  // Its next stroke is the latest work of the user.
  const continued = addStroke(addStroke(stale.session.strokes, 200), 300);
  assert.equal(stale.store.write({ folder: "other", strokes: continued }).nextOpening, "kept");
  assert.equal(recordOf(shared).strokes.length, 3);
  assert.equal(second.store.write({ folder: "images", strokes: newer }).nextOpening, "occupied");
  assert.equal(recordOf(shared).strokes.length, 3);
});

test("strokes that were read and not touched are not a change", () => {
  const { shared, openTab } = browser();
  const { scale, ...withoutScale } = drawing().strokes[0];
  openTab().store.write({ folder: "images", strokes: [withoutScale] });
  const { revision } = recordOf(shared);

  const { tab, store, session } = openTab();
  assert.equal(store.write({ folder: "other", strokes: session.strokes }).nextOpening, "kept");
  assert.equal(recordOf(shared).folder, "other");
  assert.equal(recordOf(shared).revision, revision);
  assert.equal(recordOf(tab).revision, revision);

  store.write({ folder: "other", strokes: addStroke(session.strokes) });
  assert.notEqual(recordOf(shared).revision, revision);
  assert.equal(recordOf(tab).revision, recordOf(shared).revision);
});

test("a shared record that cannot be read is replaced only by a change of the strokes", () => {
  for (const unreadable of ["{", '{"format":1,"revision":"a","strokes":[{"type"', '{"format":2,"revision":"a","strokes":[]}']) {
    const { shared, openTab } = browser();
    shared.setItem("symbolPracticeSession", unreadable);
    const { store, session } = openTab();
    assert.equal(session, null);
    assert.equal(store.write({ folder: "images", strokes: [] }).nextOpening, "occupied");
    assert.equal(shared.getItem("symbolPracticeSession"), unreadable);

    assert.equal(store.write({ folder: "images", strokes: addStroke() }).nextOpening, "kept");
    assert.equal(openTab().session.strokes.length, 1);
  }
});

test("a damaged stroke is left out and the rest of the drawing is read", (t) => {
  t.mock.method(console, "warn", () => {});
  for (const damaged of [null, {}, { type: "brush", points: [] }, { ...recordOfStroke(), color: "red" }]) {
    const { shared, openTab } = browser();
    const { tab, store } = openTab();
    store.write({ folder: "images", strokes: addStroke(drawing().strokes) });
    const record = recordOf(tab);
    record.strokes[1] = damaged;
    tab.setItem("symbolPracticeSession", JSON.stringify(record));

    const { store: reloaded, session } = openTab(tab);
    assert.deepEqual(session.strokes, RESTORED_STROKES);
    assert.equal(session.folder, "images");
    // The shared record still has the stroke that is missing here.
    assert.equal(reloaded.write({ folder: "images", strokes: session.strokes }).nextOpening, "occupied");
    assert.equal(recordOf(shared).strokes.length, 2);
  }
});

function recordOfStroke() {
  return { type: "brush", color: "#1f1d1a", size: 12.5, scale: 2, points: [105, 203, 0, 500] };
}

test("a full shared storage keeps its earlier record and the tab keeps the drawing", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = browser();
  const { store, reload } = openTab();
  store.write(drawing());
  const earlier = shared.getItem("symbolPracticeSession");
  const accept = shared.setItem;
  shared.setItem = refuse;

  const strokes = addStroke(drawing().strokes);
  const failed = { reload: "kept", nextOpening: "failed" };
  assert.deepEqual(store.write({ folder: "images", strokes }), failed);
  assert.equal(shared.getItem("symbolPracticeSession"), earlier);
  // The stroke is still not stored there: neither a write without a change nor a reload hides it.
  assert.deepEqual(store.write({ folder: "other", strokes }), failed);
  const reloaded = reload();
  assert.equal(reloaded.session.strokes.length, 2);
  assert.deepEqual(reloaded.store.write({ folder: "other", strokes: reloaded.session.strokes }), failed);

  shared.setItem = accept;
  assert.equal(reloaded.store.write({ folder: "other", strokes: reloaded.session.strokes }).nextOpening, "kept");
  assert.equal(openTab().session.strokes.length, 2);
});

test("a drawing that waits for room does not replace what another tab drew meanwhile", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = browser();
  const { store, reload } = openTab();
  store.write(drawing());
  const other = openTab();
  const accept = shared.setItem;
  shared.setItem = refuse;
  store.write({ folder: "images", strokes: addStroke(drawing().strokes) });
  shared.setItem = accept;
  other.store.write({ folder: "images", strokes: addStroke(addStroke(other.session.strokes), 200) });

  const { store: reloaded, session } = reload();
  assert.equal(reloaded.write({ folder: "images", strokes: session.strokes }).nextOpening, "occupied");
  assert.equal(recordOf(shared).strokes.length, 3);
});

test("a drawing waits for room also in place of a record that has no revision", (t) => {
  t.mock.method(console, "warn", () => {});
  const withoutRevision = [
    "{",
    '{"format":2,"revision":"a","strokes":[]}',
    JSON.stringify({ format: 1, folder: "images", strokes: [recordOfStroke()] }),
  ];
  const failed = { reload: "kept", nextOpening: "failed" };
  for (const earlier of withoutRevision) {
    for (const anotherTabDraws of [false, true]) {
      const { shared, openTab } = browser();
      shared.setItem("symbolPracticeSession", earlier);
      const { store, session, reload } = openTab();
      const other = openTab();
      const accept = shared.setItem;
      shared.setItem = refuse;

      const strokes = addStroke(session?.strokes);
      assert.deepEqual(store.write({ folder: "images", strokes }), failed);
      assert.deepEqual(store.write({ folder: "other", strokes }), failed);
      const { store: reloaded, session: kept } = reload();
      assert.deepEqual(reloaded.write({ folder: "other", strokes: kept.strokes }), failed);
      assert.equal(shared.getItem("symbolPracticeSession"), earlier);

      shared.setItem = accept;
      if (anotherTabDraws) {
        // The same length and nearly the same text: only the record that was there may be replaced.
        shared.setItem("symbolPracticeSession", `${earlier.slice(0, -1)} `);
        assert.equal(store.write({ folder: "other", strokes }).nextOpening, "occupied");
        other.store.write({ folder: "images", strokes: addStroke(strokes, 200) });
      }
      const expected = anotherTabDraws ? "occupied" : "kept";
      assert.equal(reloaded.write({ folder: "other", strokes: kept.strokes }).nextOpening, expected);
      assert.equal(store.write({ folder: "other", strokes }).nextOpening, expected);
      assert.equal(recordOf(shared).strokes.length, strokes.length + (anotherTabDraws ? 1 : 0));
    }
  }
});

test("a full tab storage gives up its record only for the same drawing in the shared one", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = browser();
  const { tab, store, session, reload } = openTab();
  store.write({ ...drawing(), folder: "earlier" });
  const other = openTab();
  tab.setItem = refuse;

  // The shared record has another drawing: the earlier record of the tab is the only one.
  other.store.write({ folder: "images", strokes: addStroke(other.session.strokes) });
  assert.deepEqual(store.write(drawing()), { reload: "failed", nextOpening: "occupied" });
  assert.deepEqual(reload().session.strokes, RESTORED_STROKES);
  assert.equal(session, null);

  // The shared record takes the drawing: a reload answers with it, not with the earlier one.
  const strokes = addStroke(addStroke(drawing().strokes), 200);
  assert.deepEqual(store.write({ folder: "images", strokes }), { reload: "kept", nextOpening: "kept" });
  assert.equal(tab.values.size, 0);
  assert.equal(reload().session.strokes.length, 3);

  shared.setItem = refuse;
  assert.deepEqual(
    store.write({ folder: "images", strokes: addStroke(strokes, 300) }),
    { reload: "failed", nextOpening: "failed" },
  );
  assert.equal(reload().session.strokes.length, 3);
});

test("a record written before there were revisions is read and continued", () => {
  const { shared, openTab } = browser();
  const record = (strokes) => JSON.stringify({ format: 1, penColor: "#1f1d1a", folder: "images", strokes });
  shared.setItem("symbolPracticeSession", record([recordOfStroke()]));

  const { store, session } = openTab();
  assert.equal(session.folder, "images");
  assert.equal(session.strokes.length, 1);
  assert.equal(session.penTheme, null);
  // The same strokes: nothing is lost when the record is written anew, with a revision.
  assert.equal(store.write({ folder: "other", strokes: session.strokes }).nextOpening, "kept");
  assert.ok(recordOf(shared).revision);
  assert.equal(recordOf(shared).folder, "other");

  // Another drawing of that time stays.
  shared.setItem("symbolPracticeSession", record([recordOfStroke(), recordOfStroke()]));
  assert.equal(store.write({ folder: "other", strokes: session.strokes }).nextOpening, "occupied");
  assert.equal(recordOf(shared).strokes.length, 2);
});

test("a page is behind when a later page of its tab has stored anything", () => {
  const { shared, openTab } = browser();
  const { tab, store: first } = openTab();
  assert.equal(first.isBehind(), false);
  const strokes = addStroke();
  first.write({ folder: "images", strokes });
  assert.equal(first.isBehind(), false);

  // Another tab writes only the shared record.
  openTab().store.write({ folder: "images", strokes: addStroke(strokes, 200) });
  assert.equal(first.isBehind(), false);

  const { store: second, session } = openTab(tab);
  assert.equal(second.isBehind(), false);
  second.write({ folder: "images", strokes: addStroke(session.strokes, 300) });
  assert.equal(second.isBehind(), false);
  assert.equal(first.isBehind(), true);

  // Having read the newer state, the first page continues it.
  const { strokes: newest } = first.read();
  assert.equal(newest.length, 2);
  assert.equal(first.isBehind(), false);

  // The same strokes, only the picture under them lies elsewhere.
  const { revision } = recordOf(tab);
  const moved = [{ picture: pictureRecord("a.png", { offsetX: 70 }), strokes: newest }];
  first.write({ folder: "images", strokes: newest, grounds: moved });
  assert.equal(recordOf(tab).revision, revision);
  assert.equal(first.isBehind(), false);
  assert.equal(second.isBehind(), true);
  assert.equal(recordOf(shared).revision, revision);
});

test("a page is behind also when the later page found no room in the tab's storage", (t) => {
  t.mock.method(console, "warn", () => {});
  const { openTab } = browser();
  const { tab, store: first } = openTab();
  first.write(drawing());
  const { store: second, session } = openTab(tab);
  const accept = tab.setItem;
  tab.setItem = refuse;

  // The drawing is only in the shared record then, and the tab has none.
  second.write({ folder: "images", strokes: addStroke(session.strokes) });
  assert.equal(tab.values.size, 0);
  assert.equal(second.isBehind(), false);
  assert.equal(first.isBehind(), true);

  tab.setItem = accept;
  assert.equal(first.read().strokes.length, 2);
  assert.equal(first.isBehind(), false);
});

// A browser as Firefox is. A page gets the tab's storage as it is when the page is loaded; what a
// later page writes there does not reach it, and a reload of a page that Back has revived reads the
// same old copy. The storage that all tabs share is always as it is now.
function firefox() {
  const shared = memoryStorage();
  function openTab() {
    const latest = memoryStorage();
    function openPage() {
      const { values, getItem } = memoryStorage(latest.values);
      const view = {
        getItem,
        setItem(key, value) {
          latest.setItem(key, value);
          values.set(key, value);
        },
        removeItem(key) {
          latest.removeItem(key);
          values.delete(key);
        },
      };
      function load() {
        const store = createSessionStore({
          getStorages: () => [view, shared],
          tab: ensureTabIdentity({ getStorage: () => view }),
        });
        return { view, store, session: store.read(), reload: load };
      }
      return load();
    }
    return { latest, openPage };
  }
  return { shared, openTab };
}

const xOfStrokes = (session) => session.strokes.map((stroke) => stroke.points[0].x);

test("a page revived with an old copy of the tab's storage begins anew from the newest drawing", () => {
  const { shared, openTab } = firefox();
  const { openPage } = openTab();
  const first = openPage();
  assert.equal(first.session, null);
  first.store.write({ folder: "images", strokes: addStroke([], 100) });
  assert.equal(first.store.isBehind(), false);

  const second = openPage();
  assert.deepEqual(xOfStrokes(second.session), [100]);
  assert.equal(second.store.isBehind(), false);
  second.store.write({ folder: "images", strokes: addStroke(second.session.strokes, 200) });
  assert.equal(second.store.isBehind(), false);

  assert.equal(recordOf(first.view).strokes.length, 1);
  assert.equal(first.store.isBehind(), true);
  const revived = first.reload();
  assert.deepEqual(xOfStrokes(revived.session), [100, 200]);
  assert.equal(revived.store.isBehind(), false);

  const { tab, sequence } = recordOf(shared);
  const strokes = addStroke(revived.session.strokes, 300);
  assert.deepEqual(revived.store.write({ folder: "images", strokes }), { reload: "kept", nextOpening: "kept" });
  for (const record of [recordOf(shared), recordOf(revived.view)]) {
    assert.equal(record.tab, tab);
    assert.equal(record.sequence, sequence + 1);
    assert.equal(record.strokes.length, 3);
  }
  assert.equal(revived.store.isBehind(), false);

  // Forward: now the second page is the one that was left behind.
  assert.equal(second.store.isBehind(), true);
  assert.deepEqual(xOfStrokes(second.reload().session), [100, 200, 300]);
});

test("a later drawing of another tab never takes the place of the tab's own", () => {
  const { shared, openTab } = firefox();
  const own = openTab().openPage();
  own.store.write({ folder: "images", strokes: addStroke([], 100) });

  const other = openTab().openPage();
  assert.deepEqual(xOfStrokes(other.session), [100]);
  let { strokes } = other.session;
  for (const x of [200, 300, 400]) {
    strokes = addStroke(strokes, x);
    other.store.write({ folder: "images", strokes });
  }
  assert.notEqual(recordOf(shared).tab, recordOf(own.view).tab);
  assert.ok(recordOf(shared).sequence > recordOf(own.view).sequence);

  assert.equal(own.store.isBehind(), false);
  assert.deepEqual(xOfStrokes(own.reload().session), [100]);
  // A new tab has no record of its own and takes the shared one, whoever wrote it.
  assert.equal(openTab().openPage().session.strokes.length, 4);
});

test("an earlier record of the same tab in the shared storage is not preferred to the tab's own", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = firefox();
  const { store, view, reload } = openTab().openPage();
  store.write({ folder: "images", strokes: addStroke([], 100) });
  const accept = shared.setItem;
  shared.setItem = refuse;
  store.write({ folder: "images", strokes: addStroke(addStroke([], 100), 200) });
  assert.ok(recordOf(shared).sequence < recordOf(view).sequence);
  assert.equal(store.isBehind(), false);
  assert.deepEqual(xOfStrokes(reload().session), [100, 200]);

  shared.setItem = accept;
  const { sequence, tab } = recordOf(view);
  shared.setItem("symbolPracticeSession", JSON.stringify({ format: 1, tab, sequence, strokes: [recordOfStroke()] }));
  assert.equal(store.isBehind(), false);
  assert.deepEqual(xOfStrokes(reload().session), [100, 200]);
});

test("a page is behind also when the tab's storage never had room for a drawing", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = firefox();
  const { latest, openPage } = openTab();
  const first = openPage();
  latest.setItem = refuse;
  first.store.write({ folder: "images", strokes: addStroke([], 100) });
  assert.equal(first.store.isBehind(), false);

  const second = openPage();
  second.store.write({ folder: "images", strokes: addStroke(second.session.strokes, 200) });
  for (const { view } of [first, second]) assert.equal(view.getItem("symbolPracticeSession"), null);
  assert.equal(second.store.isBehind(), false);
  assert.equal(first.store.isBehind(), true);
  assert.deepEqual(xOfStrokes(first.reload().session), [100, 200]);
  assert.equal(recordOf(shared).sequence, 2);
});

test("a write that no storage took does not hide what a later page stored", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = firefox();
  const { latest, openPage } = openTab();
  const first = openPage();
  const strokes = addStroke([], 100);
  first.store.write({ folder: "images", strokes });
  const accepts = [latest, shared].map((storage) => storage.setItem);
  for (const storage of [latest, shared]) storage.setItem = refuse;
  for (const x of [200, 300]) {
    const lost = { folder: "images", strokes: addStroke(strokes, x) };
    assert.deepEqual(first.store.write(lost), { reload: "failed", nextOpening: "failed" });
  }
  [latest, shared].forEach((storage, index) => { storage.setItem = accepts[index]; });
  assert.equal(first.store.isBehind(), false);

  const second = openPage();
  second.store.write({ folder: "images", strokes: addStroke(second.session.strokes, 400) });
  assert.equal(first.store.isBehind(), true);
  assert.deepEqual(xOfStrokes(first.reload().session), [100, 400]);
});

test("records that do not tell their tab are read as before: the tab's own one first", () => {
  const { shared, openTab } = firefox();
  const { store, view, reload } = openTab().openPage();
  const record = (count) => JSON.stringify({ format: 1, folder: "images", strokes: Array(count).fill(recordOfStroke()) });
  shared.setItem("symbolPracticeSession", record(2));
  assert.equal(reload().session.strokes.length, 2);

  view.setItem("symbolPracticeSession", record(1));
  assert.equal(reload().session.strokes.length, 1);
  const { strokes } = store.read();
  assert.equal(strokes.length, 1);
  assert.equal(store.isBehind(), false);
  shared.setItem("symbolPracticeSession", record(3));
  assert.equal(store.isBehind(), false);

  store.write({ folder: "images", strokes: addStroke(strokes) });
  assert.equal(recordOf(view).sequence, 1);
  assert.equal(recordOf(shared).sequence, 1);
  assert.equal(recordOf(shared).tab, recordOf(view).tab);
});

test("a tab without an identity knows only its own record as its own", () => {
  const { shared, openTab } = browser();
  const { tab, store, reload } = openTab();
  store.write({ folder: "images", strokes: addStroke() });
  for (const record of [recordOf(tab), recordOf(shared)]) {
    assert.equal("tab" in record, false);
    assert.equal("sequence" in record, false);
  }
  for (const stranger of [{}, { tab: null, sequence: 9 }, { tab: "a", sequence: 9 }]) {
    const record = { format: 1, ...stranger, strokes: [recordOfStroke(), recordOfStroke()] };
    shared.setItem("symbolPracticeSession", JSON.stringify(record));
    assert.equal(store.isBehind(), false);
    assert.equal(reload().session.strokes.length, 1);
  }
});

test("a page is not behind a storage that cannot be read", () => {
  const { tab, store } = browser().openTab();
  store.write(drawing());
  tab.getItem = refuse;
  assert.equal(store.isBehind(), false);
  assert.equal(createSessionStore({ getStorages: () => [undefined, undefined] }).isBehind(), false);
  assert.equal(createSessionStore({ getStorages: refuse }).isBehind(), false);
});

test("forbidden storage does not stop the application", () => {
  const forbidden = createSessionStore({
    getStorages() {
      throw new Error("forbidden");
    },
  });
  assert.deepEqual(forbidden.write(drawing()), { reload: "unavailable", nextOpening: "unavailable" });
  assert.equal(forbidden.read(), null);
});

test("the same strokes under a newer revision are another tab's record and stay", () => {
  const { shared, openTab } = browser();
  const first = openTab();
  first.store.write(drawing());
  // The other tab draws one more stroke, undoes it and goes on to another folder.
  const second = openTab();
  second.store.write({ folder: "images", strokes: addStroke(second.session.strokes) });
  second.store.write({ folder: "later", strokes: second.session.strokes });

  assert.equal(first.store.write(drawing()).nextOpening, "occupied");
  assert.equal(recordOf(shared).folder, "later");
});

test("a page whose tab record cannot be read is not behind it", () => {
  for (const unreadable of ["{", '{"format":2,"strokes":[]}']) {
    const { openTab } = browser();
    const tab = memoryStorage();
    tab.setItem("symbolPracticeSession", unreadable);
    assert.equal(openTab(tab).store.isBehind(), false);
  }
});

test("a stroke of no known kind, without a width or with a broken point is left out", (t) => {
  t.mock.method(console, "warn", () => {});
  const good = recordOfStroke();
  for (const damaged of [
    { ...good, type: "spray" },
    { ...good, size: 0 },
    { ...good, size: null },
    { ...good, points: ["x", 203, 0, 500] },
    { ...good, points: [105, 203, "x", 500] },
  ]) {
    const { shared, openTab } = browser();
    shared.setItem("symbolPracticeSession", JSON.stringify({ format: 1, folder: "images", strokes: [good, damaged] }));
    assert.equal(openTab().session.strokes.length, 1, JSON.stringify(damaged));
  }
});

test("a picture of no known kind and a crop without an area are not restored", () => {
  const { openTab } = browser();
  const { store } = openTab();
  store.write({ ...drawing(), picture: pictureRecord("a.png", { type: "video" }) });
  assert.equal(openTab().session.picture, null);
  for (const crop of [{ x: 0, y: 0, width: 0, height: 10 }, { x: 0, y: 0, width: 10, height: -1 }, { x: 0 }]) {
    store.write({ ...drawing(), picture: pictureRecord("a.png", { crop }) });
    assert.equal(store.read().picture.crop, null);
  }
});
