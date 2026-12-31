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
  assert.deepEqual(store.read(), {
    folder: "images", folderUnread: false, strokes: RESTORED_STROKES, ...colours, picture, grounds: [],
  });

  store.write({
    ...drawing(), folder: 7, penTheme: "toString", penColor: "red", recentColors: ["#1f1d1a"],
    picture: { ...picture, fit: {}, offsetX: "5", version: 7, scale: "wide" },
  });
  assert.deepEqual(store.read(), {
    folder: "", folderUnread: false, strokes: RESTORED_STROKES, penTheme: null, penColor: null, recentColors: null,
    picture: { ...picture, fit: null, offsetX: 0, version: null, scale: null },
    grounds: [],
  });

  store.write({ ...drawing(), picture: { name: "symbol.png" } });
  assert.equal(store.read().picture, null);
});

test("a record tells that its folder could not be read, and nothing of a folder that was", () => {
  const storages = [memoryStorage(), memoryStorage()];
  const store = createSessionStore({ getStorages: () => storages });
  const stored = () => storages.map((storage) => JSON.parse([...storage.values.values()][0]));
  store.write({ ...drawing(), folderUnread: true });
  assert.deepEqual(stored().map((record) => record.folderUnread), [true, true]);
  assert.equal(store.read().folderUnread, true);
  assert.equal(createSessionStore({ getStorages: () => [memoryStorage(), storages[1]] }).read().folderUnread, true);

  // The folder is back.
  store.write({ ...drawing(), folderUnread: false });
  assert.deepEqual(stored().map((record) => Object.hasOwn(record, "folderUnread")), [false, false]);
  assert.equal(store.read().folderUnread, false);
});

test("a folder counts as read where a record does not tell that it was not", () => {
  const storage = memoryStorage();
  const store = createSessionStore({ getStorages: () => [storage] });
  store.write(drawing());
  const [[key, text]] = storage.values;
  assert.equal(store.read().folderUnread, false);

  for (const folderUnread of ["true", 1, {}, [true], null, false]) {
    storage.values.set(key, JSON.stringify({ ...JSON.parse(text), folderUnread }));
    assert.equal(store.read().folderUnread, false, JSON.stringify(folderUnread));
  }
  // Without a usable folder there is none that could not be read.
  storage.values.set(key, JSON.stringify({ ...JSON.parse(text), folder: 7, folderUnread: true }));
  assert.equal(store.read().folderUnread, false);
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

test("a tab that finds the folder gone or back changes nothing else of the shared record", () => {
  const shared = memoryStorage();
  const openTab = (tab) => {
    const store = createSessionStore({ getStorages: () => [memoryStorage(), shared], tab });
    return { store, session: store.read() };
  };
  const drawer = openTab("1a-2b-3c-4d");
  drawer.store.write({ folder: "images", penColor: "#1f1d1a", strokes: addStroke() });
  const guest = openTab("5e-6f-7g-8h");
  drawer.store.write({ folder: "images", penColor: "#237c6b", strokes: addStroke() });

  const tell = () => {
    const { folder, folderUnread, penColor } = recordOf(shared);
    return { folder, folderUnread, penColor };
  };
  guest.store.write({ ...guest.session, folderUnread: true });
  assert.deepEqual(tell(), { folder: "images", folderUnread: true, penColor: "#237c6b" });
  drawer.store.write({ folder: "images", penColor: "#b3342d", strokes: addStroke() });
  assert.deepEqual(tell(), { folder: "images", folderUnread: true, penColor: "#b3342d" });
  guest.store.write({ ...guest.session, folderUnread: false });
  assert.deepEqual(tell(), { folder: "images", folderUnread: undefined, penColor: "#b3342d" });

  // Another folder takes the place of the unread one together with what is known of it.
  guest.store.write({ ...guest.session, folderUnread: true });
  drawer.store.write({ folder: "other", penColor: "#b3342d", strokes: addStroke() });
  assert.deepEqual(tell(), { folder: "other", folderUnread: undefined, penColor: "#b3342d" });
});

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

const storedOf = (store) => ({ reload: store.countStored("reload"), nextOpening: store.countStored("nextOpening") });

test("a store tells what a full storage has left, which need not be all but the last strokes", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = browser();
  const { tab: latest, store, reload } = openTab();
  assert.deepEqual(storedOf(store), { reload: 0, nextOpening: 0 });
  const strokes = [100, 200, 300, 400].reduce(addStroke, []);
  store.write({ folder: "images", strokes: strokes.slice(0, 3) });
  assert.deepEqual(storedOf(store), { reload: 3, nextOpening: 3 });

  // The fourth stroke finds no room: the first three stay.
  const accepts = [latest, shared].map((storage) => storage.setItem);
  const refuseLarge = (storage, accept) => (key, text) => {
    if (JSON.parse(text).strokes.length > 3) refuse();
    accept.call(storage, key, text);
  };
  [latest, shared].forEach((storage, index) => { storage.setItem = refuseLarge(storage, accepts[index]); });
  const failed = { reload: "failed", nextOpening: "failed" };
  assert.deepEqual(store.write({ folder: "images", strokes }), failed);
  assert.deepEqual(storedOf(store), { reload: 3, nextOpening: 3 });

  // Deleted: the empty drawing is stored. Brought back: it finds no room again, and nothing of it
  // is there for a reload.
  assert.deepEqual(store.write({ folder: "images", strokes: [] }), { reload: "kept", nextOpening: "kept" });
  assert.deepEqual(store.write({ folder: "images", strokes }), failed);
  assert.deepEqual(storedOf(store), { reload: 0, nextOpening: 0 });
  assert.deepEqual(reload().session.strokes, []);

  // Only the shared storage is full: a reload has all of it, the next opening what was there.
  latest.setItem = accepts[0];
  assert.deepEqual(store.write({ folder: "images", strokes }), { reload: "kept", nextOpening: "failed" });
  assert.deepEqual(storedOf(store), { reload: 4, nextOpening: 0 });
  // A record that cannot be read counts as none.
  shared.values.set("symbolPracticeSession", "{");
  assert.equal(store.countStored("nextOpening"), 0);
});

test("what a full storage has left is counted as a reload would read it", (t) => {
  t.mock.method(console, "warn", () => {});
  const { openTab } = browser();
  const { tab, store } = openTab();
  store.write({ folder: "images", strokes: [100, 200, 300].reduce(addStroke, []) });
  const damage = (strokes) => tab.setItem("symbolPracticeSession", JSON.stringify({ ...recordOf(tab), strokes }));

  // A damaged stroke is left out by a reload, and is not counted either.
  damage([recordOfStroke(), null, recordOfStroke()]);
  assert.equal(store.countStored("reload"), 2);
  assert.equal(openTab(tab).session.strokes.length, 2);
  // A record without one usable stroke is passed over for the shared one.
  damage([null, {}]);
  assert.equal(store.countStored("reload"), 3);
  assert.equal(openTab(tab).session.strokes.length, 3);
});

test("what a full storage has left is not read again while it stays the same", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = browser();
  const { store } = openTab();
  const strokes = [100, 200, 300].reduce(addStroke, []);
  store.write({ folder: "images", strokes: strokes.slice(0, 2) });
  // The tab keeps a stroke that the shared storage has no room for: two different records.
  const accept = shared.setItem;
  shared.setItem = refuse;
  assert.deepEqual(store.write({ folder: "images", strokes }), { reload: "kept", nextOpening: "failed" });

  const parse = t.mock.method(JSON, "parse");
  const wholeReads = () => parse.mock.calls.filter((call) => String(call.arguments[0]).includes('"strokes":[')).length;
  assert.deepEqual(storedOf(store), { reload: 3, nextOpening: 2 });
  const first = wholeReads();
  assert.deepEqual(storedOf(store), { reload: 3, nextOpening: 2 });
  assert.equal(wholeReads(), first);

  // Nor is a record that cannot be read at all.
  shared.setItem = accept;
  shared.setItem("symbolPracticeSession", '{"format":1,"strokes":[');
  assert.equal(store.countStored("nextOpening"), 0);
  const damaged = wholeReads();
  assert.equal(damaged, first + 1);
  assert.equal(store.countStored("nextOpening"), 0);
  assert.equal(wholeReads(), damaged);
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

test("a full tab storage keeps the record that it has, and the answer tells that it took no other", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = browser();
  const { tab, store, session, reload } = openTab();
  store.write({ ...drawing(), folder: "earlier" });
  const other = openTab();
  const earlier = tab.getItem("symbolPracticeSession");
  tab.setItem = refuse;

  // The shared record has another drawing: the earlier record of the tab is the only one.
  other.store.write({ folder: "images", strokes: addStroke(other.session.strokes) });
  assert.deepEqual(store.write(drawing()), { reload: "failed", nextOpening: "occupied" });
  assert.deepEqual(reload().session.strokes, RESTORED_STROKES);
  assert.equal(session, null);

  // The shared record takes the drawing, the tab's storage does not: its earlier record stays.
  const strokes = addStroke(addStroke(drawing().strokes), 200);
  assert.deepEqual(store.write({ folder: "images", strokes }), { reload: "failed", nextOpening: "kept" });
  assert.equal(tab.getItem("symbolPracticeSession"), earlier);
  assert.equal(store.isBehind(), false);
  // These tabs have no identity: which record is the newer one of the tab cannot be told, and a
  // reload has the earlier state, as the page was told.
  assert.deepEqual(storedOf(store), { reload: 1, nextOpening: 3 });
  assert.equal(reload().session.folder, "earlier");

  shared.setItem = refuse;
  assert.deepEqual(
    store.write({ folder: "images", strokes: addStroke(strokes, 300) }),
    { reload: "failed", nextOpening: "failed" },
  );
  assert.deepEqual(storedOf(store), { reload: 1, nextOpening: 3 });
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
  for (const kind of BROWSERS) {
    const tab = browserOf(kind).openTab();
    const first = tab.openPage();
    const strokes = drawOn(first, 100);
    const second = tab.openPage();
    const earlier = textOf(tab.latest);
    second.view.setItem = refuse;

    // The drawing is only in the shared record then, and the tab has its earlier state.
    second.store.write({ folder: "images", strokes: addStroke(strokes, 200) });
    assert.equal(textOf(tab.latest), earlier, kind);
    assert.equal(second.store.isBehind(), false, kind);
    assert.equal(first.store.isBehind(), true, kind);

    assert.equal(first.store.read().strokes.length, 2, kind);
    assert.equal(first.store.isBehind(), false, kind);
  }
});

const BROWSERS = ["firefox", "chromium"];

// In Firefox a page gets the tab's storage as it is when the page is loaded; what a later page
// writes there does not reach it, and a reload of a page that Back has revived reads the same old
// copy. In Chromium all pages of a tab have one storage. In both, the storage that all tabs share
// is always as it is now, and a duplicated tab begins with a copy of the tab's storage.
function browserOf(kind) {
  const shared = memoryStorage();
  function openTab(earlier = []) {
    const latest = memoryStorage(earlier);
    function openPage() {
      const { values, getItem } = memoryStorage(latest.values);
      const view = kind === "chromium" ? latest : {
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
    return { latest, openPage, duplicate: () => openTab(latest.values) };
  }
  return { shared, openTab };
}

const firefox = () => browserOf("firefox");
const xOfStrokes = (session) => session.strokes.map((stroke) => stroke.points[0].x);
const textOf = (storage) => storage.getItem("symbolPracticeSession");
const versionOf = ({ page, sequence }) => ({ page, sequence });
// The pad stores what it shows also when it has only been loaded.
const load = ({ store, session }) => store.write(session ?? { folder: "images", strokes: [] });
// One more stroke on the pad of a page; `strokes` tells what is there when it is not what was read.
function drawOn({ store, session }, x, strokes = session?.strokes) {
  const drawn = addStroke(strokes, x);
  store.write({ folder: "images", ...session, strokes: drawn });
  return drawn;
}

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

  const { tab, ancestors, ...version } = recordOf(shared);
  const strokes = addStroke(revived.session.strokes, 300);
  assert.deepEqual(revived.store.write({ folder: "images", strokes }), { reload: "kept", nextOpening: "kept" });
  for (const record of [recordOf(shared), recordOf(revived.view)]) {
    assert.notEqual(record.page, version.page);
    assert.equal(record.sequence, 1);
    assert.deepEqual(record.ancestors, [versionOf(version), ...ancestors]);
    assert.equal(record.strokes.length, 3);
  }
  // Only the shared record can be of another tab.
  assert.equal(recordOf(shared).tab, tab);
  assert.equal("tab" in recordOf(revived.view), false);
  assert.equal(revived.store.isBehind(), false);

  // Forward: now the second page is the one that was left behind.
  assert.equal(second.store.isBehind(), true);
  assert.deepEqual(xOfStrokes(second.reload().session), [100, 200, 300]);
});

test("a later drawing of another tab never takes the place of the tab's own", () => {
  const { shared, openTab } = firefox();
  const own = openTab().openPage();
  own.store.write({ folder: "images", strokes: addStroke([], 100) });
  const { tab } = recordOf(shared);

  const other = openTab().openPage();
  assert.deepEqual(xOfStrokes(other.session), [100]);
  let { strokes } = other.session;
  for (const x of [200, 300, 400]) {
    strokes = addStroke(strokes, x);
    other.store.write({ folder: "images", strokes });
  }
  assert.notEqual(recordOf(shared).tab, tab);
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
  const { tab } = recordOf(shared);
  const { page, sequence, ancestors } = recordOf(view);
  const sameVersion = { format: 1, tab, page, sequence, ancestors, strokes: [recordOfStroke()] };
  shared.setItem("symbolPracticeSession", JSON.stringify(sameVersion));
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
  const version = versionOf(recordOf(shared));

  const second = openPage();
  second.store.write({ folder: "images", strokes: addStroke(second.session.strokes, 200) });
  for (const { view } of [first, second]) assert.equal(view.getItem("symbolPracticeSession"), null);
  assert.equal(second.store.isBehind(), false);
  assert.equal(first.store.isBehind(), true);
  assert.deepEqual(xOfStrokes(first.reload().session), [100, 200]);
  assert.deepEqual(recordOf(shared).ancestors, [version]);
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
  assert.equal(recordOf(shared).page, recordOf(view).page);
});

test("a page that is only loaded changes no record and puts no other page behind", () => {
  for (const kind of BROWSERS) {
    const { shared, openTab } = browserOf(kind);
    const { latest, openPage } = openTab();
    const first = openPage();
    const strokes = addStroke();
    // A file that was opened through the browser has no version.
    const drawnOn = pictureRecord("a.png", { source: "browser", version: undefined });
    const picture = pictureRecord("b.png", { crop: null });
    first.store.write({ folder: "images", penColor: "#1f1d1a", picture, strokes, grounds: [{ picture: drawnOn, strokes }] });
    const texts = [textOf(latest), textOf(shared)];

    const second = openPage();
    // Once with the picture as it was read and once more when its file is on the pad.
    for (const shown of [second.session.picture, picture]) {
      const outcome = second.store.write({ ...second.session, picture: shown });
      assert.deepEqual(outcome, { reload: "kept", nextOpening: "kept" });
      assert.deepEqual([textOf(latest), textOf(shared)], texts, kind);
    }
    assert.equal(first.store.isBehind(), false, kind);
    assert.equal(second.store.isBehind(), false, kind);

    // Another place of the picture is a change, though the strokes are the same.
    const [ground] = second.session.grounds;
    const moved = { ...ground, picture: { ...ground.picture, offsetX: 70 } };
    second.store.write({ ...second.session, grounds: [moved] });
    assert.equal(first.store.isBehind(), true, kind);
    assert.equal(first.reload().session.grounds[0].picture.offsetX, 70);
  }
});

test("a scale is a number for the page, and in the record of the picture always the same text", () => {
  for (const scale of [0, 1, 437, 1000, null]) {
    const stored = scale === null ? undefined : String(scale);
    for (const given of [scale, stored]) {
      const { shared, openTab } = browserOf("firefox");
      const { latest, openPage } = openTab();
      const strokes = addStroke();
      const picture = pictureRecord("a.png", { scale: given });
      openPage().store.write({ folder: "images", strokes, picture, grounds: [{ picture, strokes }] });
      const text = textOf(shared);
      const record = recordOf(shared);
      assert.equal(record.picture.scale, stored);
      assert.equal(record.grounds[0].scale, scale ?? undefined);

      const page = openPage();
      assert.equal(page.session.picture.scale, scale);
      assert.equal(page.session.grounds[0].picture.scale, scale);
      load(page);
      assert.equal(textOf(shared), text);

      // A record that has them the other way round is of the same version.
      record.picture.scale = scale;
      record.grounds[0].scale = stored;
      for (const storage of [latest, shared]) storage.setItem("symbolPracticeSession", JSON.stringify(record));
      load(openPage());
      assert.equal(textOf(shared), text);
    }
  }
});

test("a page that was left before it stored anything begins anew from what a later page drew", () => {
  for (const kind of BROWSERS) {
    const { openPage } = browserOf(kind).openTab();
    const first = openPage();
    assert.equal(first.store.isBehind(), false);
    drawOn(openPage(), 100);
    assert.equal(first.store.isBehind(), true, kind);
    assert.deepEqual(xOfStrokes(first.reload().session), [100], kind);
  }
});

test("a record of an earlier time gets a lineage as soon as a page stores it", () => {
  for (const kind of BROWSERS) {
    const { shared, openTab } = browserOf(kind);
    const record = { format: 1, revision: "a", tab: "b", sequence: 7, folder: "images", strokes: [recordOfStroke()] };
    shared.setItem("symbolPracticeSession", JSON.stringify(record));
    const { openPage } = openTab();
    const first = openPage();
    load(first);
    const second = openPage();
    const strokes = drawOn(second, 200);
    assert.equal(first.store.isBehind(), true, kind);
    assert.equal(first.reload().session.strokes.length, strokes.length, kind);
  }
});

test("a page that has only read a record without a lineage begins anew from what a later page drew", () => {
  const tab = "1a-2b-3c-4d";
  const stroke = JSON.stringify(recordOfStroke());
  const records = [
    `{"format":1,"revision":"5e-6f-7g-8h","folder":"images","picture":null,"grounds":[],"strokes":[${stroke}]}`,
    // The first records that named their tab.
    `{"format":1,"revision":"5e-6f-7g-8h","tab":"${tab}","sequence":7,"penTheme":"current","penColor":"#1f1d1a",`
      + `"recentColors":["#1f1d1a","#237c6b","#b3342d"],"folder":"images","picture":null,"grounds":[],"strokes":[${stroke}]}`,
  ];
  for (const kind of BROWSERS) {
    for (const record of records) {
      const { shared, openTab } = browserOf(kind);
      shared.setItem("symbolPracticeSession", record);
      const { openPage } = openTab([["symbolPracticeTab", tab], ["symbolPracticeSession", record]]);
      // It is left before its first save.
      const first = openPage();
      assert.equal(first.session.strokes.length, 1);
      assert.equal(first.store.isBehind(), false, kind);

      const second = openPage();
      load(second);
      drawOn(second, 200);
      assert.equal(first.store.isBehind(), true, kind);
      assert.deepEqual(xOfStrokes(first.reload().session), [10.5, 200], kind);
    }
  }
});

test("open the pad again, Back, a stroke, Forward: the later page shows the stroke", () => {
  for (const kind of BROWSERS) {
    const { openPage } = browserOf(kind).openTab();
    const first = openPage();
    load(first);
    const second = openPage();
    load(second);

    assert.equal(first.store.isBehind(), false, kind);
    drawOn(first, 100);
    assert.equal(second.store.isBehind(), true, kind);
    assert.deepEqual(xOfStrokes(second.reload().session), [100], kind);
  }
});

test("a tab that is only opened does not hide the later drawing of the first tab from its pages", () => {
  for (const kind of BROWSERS) {
    const { shared, openTab } = browserOf(kind);
    const { openPage } = openTab();
    const first = openPage();
    first.store.write({ folder: "images", strokes: addStroke([], 100) });
    const second = openPage();
    second.store.write({ folder: "images", strokes: addStroke(second.session.strokes, 200) });
    const text = textOf(shared);

    const other = openTab().openPage();
    assert.equal(load(other).nextOpening, "kept");
    assert.equal(textOf(shared), text, kind);
    other.store.write({ ...other.session, folder: "other" });
    assert.equal(recordOf(shared).folder, "other");

    assert.equal(first.store.isBehind(), true, kind);
    assert.deepEqual(xOfStrokes(first.reload().session), [100, 200], kind);

    // With a stroke of its own the shared drawing is that of the other tab.
    other.store.write({ folder: "other", strokes: addStroke(other.session.strokes, 300) });
    assert.notEqual(recordOf(shared).tab, JSON.parse(text).tab);
  }
});

test("moving the picture under another tab's drawing does not hide a stroke of an earlier page", () => {
  for (const kind of BROWSERS) {
    const { openTab } = browserOf(kind);
    openTab().openPage().store.write({ folder: "images", strokes: addStroke([], 100) });
    const { openPage } = openTab();
    const first = openPage();
    load(first);
    const second = openPage();
    second.store.write({ ...second.session, picture: pictureRecord("a.png", { offsetX: 70 }) });

    const revived = first.store.isBehind() ? first.reload() : first;
    revived.store.write({ ...revived.session, strokes: addStroke(revived.session.strokes, 200) });
    assert.equal(second.store.isBehind(), true, kind);
    assert.deepEqual(xOfStrokes(second.reload().session), [100, 200], kind);
  }
});

const BLACK = "#1f1d1a";
const GREEN = "#237c6b";
const RED = "#b3342d";

// A browser with a drawing over a picture. `drawer` is a page of the tab that drew it.
function browserWithDrawing(kind) {
  const { shared, openTab } = browserOf(kind);
  const tab = openTab();
  const strokes = addStroke([], 100);
  const picture = pictureRecord("a.png", { offsetX: 0 });
  tab.openPage().store.write({
    folder: "images", penTheme: "current", penColor: BLACK, recentColors: [BLACK, GREEN, RED],
    picture, strokes, grounds: [{ picture, strokes }],
  });
  return { shared, openTab, tab, drawer: tab.openPage() };
}

// Something else than the strokes is changed on the pad of a page.
function changeOn({ store, session }, changed) {
  return store.write(Object.assign(session, changed));
}

// The picture under the strokes is the shown one: both fields tell its place.
function movePictureOn(page, offsetX) {
  const picture = { ...page.session.picture, offsetX };
  return changeOn(page, { picture, grounds: page.session.grounds.map((ground) => ({ ...ground, picture })) });
}

const KEPT = { reload: "kept", nextOpening: "kept" };
const lineOf = ({ tab, page, sequence, ancestors }) => ({ tab, page, sequence, ancestors });
const contentOf = ({ tab, page, sequence, ancestors, ...content }) => content;
function assertPlace({ picture, grounds }, offsetX, message) {
  assert.deepEqual([picture.offsetX, ...grounds.map((ground) => (ground.picture ?? ground).offsetX)], [offsetX, offsetX], message);
}

test("what is changed under another tab's drawing joins the later state that its own tab gave it", () => {
  for (const kind of BROWSERS) {
    const { shared, openTab, tab, drawer: earlier } = browserWithDrawing(kind);
    const guest = openTab().openPage();
    load(guest);
    const drawer = tab.openPage();
    movePictureOn(drawer, 77);
    const line = lineOf(recordOf(shared));

    assert.deepEqual(changeOn(guest, { penColor: GREEN }), KEPT, kind);
    assertPlace(recordOf(shared), 77, kind);
    assert.equal(recordOf(shared).penColor, GREEN, kind);
    assert.deepEqual(lineOf(recordOf(shared)), line, kind);
    const { session } = openTab().openPage();
    assertPlace(session, 77, kind);
    assert.equal(session.penColor, GREEN, kind);

    // For its own reload the guest keeps what is on its pad.
    assertPlace(guest.reload().session, 0, kind);
    assert.equal(guest.reload().session.penColor, GREEN, kind);

    assert.equal(drawer.store.isBehind(), false, kind);
    assert.equal(earlier.store.isBehind(), true, kind);
    assertPlace(earlier.reload().session, 77, kind);
  }
});

test("the tab that drew does not put its earlier state over what another tab has changed since", () => {
  for (const kind of BROWSERS) {
    const { shared, openTab, tab } = browserWithDrawing(kind);
    const drawer = tab.openPage();
    load(drawer);
    const guest = openTab().openPage();
    load(guest);
    changeOn(guest, { penColor: GREEN });
    const stored = textOf(shared);
    const owner = recordOf(shared).tab;

    // Nothing was changed on the page of the tab that drew: the record stays.
    assert.deepEqual(load(drawer), KEPT, kind);
    assert.equal(textOf(shared), stored, kind);
    // What it changes joins what the other tab changed, as a later version of its own.
    assert.deepEqual(movePictureOn(drawer, 77), KEPT, kind);
    assertPlace(recordOf(shared), 77, kind);
    assert.equal(recordOf(shared).penColor, GREEN, kind);
    assert.equal(recordOf(shared).tab, owner, kind);
    assert.deepEqual(versionOf(recordOf(shared)), versionOf(recordOf(tab.latest)), kind);
    assert.equal(guest.store.isBehind(), false, kind);
    // Its own reload shows what was on its pad.
    assert.equal(drawer.reload().session.penColor, BLACK, kind);
    assertPlace(drawer.reload().session, 77, kind);

    // A stroke is drawn over all that the page shows, and is stored with that.
    drawOn(drawer, 300);
    assert.equal(recordOf(shared).penColor, BLACK, kind);
    assertPlace(recordOf(shared), 77, kind);
  }
});

test("a change that the shared storage did not take is offered again by the page, but not after a reload", (t) => {
  t.mock.method(console, "warn", () => {});
  for (const kind of BROWSERS) {
    for (const who of ["drawer", "guest"]) {
      const { shared, openTab, tab } = browserWithDrawing(kind);
      const page = who === "drawer" ? tab.openPage() : openTab().openPage();
      load(page);
      const accept = shared.setItem;
      shared.setItem = refuse;
      assert.deepEqual(movePictureOn(page, 77), { reload: "kept", nextOpening: "failed" }, `${kind}, ${who}`);
      assertPlace(recordOf(shared), 0, `${kind}, ${who}`);
      // The page offers it again with whatever it stores next.
      shared.setItem = accept;
      assert.deepEqual(changeOn(page, { penColor: GREEN }), KEPT, `${kind}, ${who}`);
      assertPlace(recordOf(shared), 77, `${kind}, ${who}`);

      shared.setItem = refuse;
      assert.deepEqual(movePictureOn(page, 88), { reload: "kept", nextOpening: "failed" }, `${kind}, ${who}`);
      shared.setItem = accept;
      // The reloaded page shows the change and has nothing of its own to store yet: the record of
      // the tab tells nothing of what the shared one lacks.
      const reloaded = page.reload();
      assertPlace(reloaded.session, 88, `${kind}, ${who}`);
      assert.deepEqual(Object.keys(recordOf(reloaded.view)).filter((key) => key === "waits" || key === "replaces"), []);
      assert.deepEqual(load(reloaded), KEPT, `${kind}, ${who}`);
      assertPlace(recordOf(shared), 77, `${kind}, ${who}`);
      // What it changes from then on is stored as ever.
      assert.deepEqual(movePictureOn(reloaded, 99), KEPT, `${kind}, ${who}`);
      assertPlace(recordOf(shared), 99, `${kind}, ${who}`);
      assertPlace(openTab().openPage().session, 99, `${kind}, ${who}`);
    }
  }
});

test("a reloaded page whose change the shared storage did not take leaves what another tab has changed since", (t) => {
  t.mock.method(console, "warn", () => {});
  for (const kind of BROWSERS) {
    for (const who of ["drawer", "guest"]) {
      const { shared, openTab, tab } = browserWithDrawing(kind);
      const page = who === "drawer" ? tab.openPage() : openTab().openPage();
      const other = openTab().openPage();
      [page, other].forEach(load);
      const accept = shared.setItem;
      shared.setItem = refuse;
      assert.deepEqual(changeOn(page, { folder: "other" }), { reload: "kept", nextOpening: "failed" }, `${kind}, ${who}`);
      const reloaded = page.reload();
      const record = textOf(reloaded.view);

      // There is room again, and another tab moves the picture before this one stores anything.
      shared.setItem = accept;
      assert.deepEqual(movePictureOn(other, 77), KEPT, `${kind}, ${who}`);
      // A page that only loads changes neither record.
      const stored = textOf(shared);
      assert.deepEqual(load(reloaded), KEPT, `${kind}, ${who}`);
      assert.equal(textOf(reloaded.view), record, `${kind}, ${who}`);
      assert.equal(textOf(shared), stored, `${kind}, ${who}`);
      // What it changes itself joins what the other tab did, part by part.
      assert.deepEqual(changeOn(reloaded, { penColor: GREEN }), KEPT, `${kind}, ${who}`);
      assert.deepEqual([recordOf(shared).folder, recordOf(shared).penColor], ["images", GREEN], `${kind}, ${who}`);
      assertPlace(recordOf(shared), 77, `${kind}, ${who}`);
      assert.deepEqual(changeOn(other, { folder: "third" }), KEPT, `${kind}, ${who}`);
      assert.deepEqual(movePictureOn(reloaded, 33), KEPT, `${kind}, ${who}`);
      assert.equal(recordOf(shared).folder, "third", `${kind}, ${who}`);
      assertPlace(recordOf(shared), 33, `${kind}, ${who}`);
    }
  }
});

test("a drawing that only the shared storage took is not lost when another tab draws", (t) => {
  t.mock.method(console, "warn", () => {});
  for (const kind of BROWSERS) {
    const { shared, openTab } = browserOf(kind);
    const page = openTab().openPage();
    const first = drawOn(page, 100);
    const other = openTab().openPage();
    const earlier = textOf(page.view);
    page.view.setItem = refuse;

    // The tab's storage takes no more, the shared one does: the page is told so.
    const strokes = addStroke(first, 200);
    assert.deepEqual(page.store.write({ folder: "images", strokes }), { reload: "failed", nextOpening: "kept" }, kind);
    assert.equal(textOf(page.view), earlier, kind);
    assert.equal(page.store.isBehind(), false, kind);
    // The newest record of the tab is the shared one: a reload shows all of the drawing.
    assert.deepEqual(storedOf(page.store), { reload: 2, nextOpening: 2 }, kind);
    assert.deepEqual(xOfStrokes(page.reload().session), [100, 200], kind);

    // Another tab draws: the shared record is its drawing, and this tab has its earlier state.
    drawOn(other, 300, []);
    assert.deepEqual(recordOf(shared).strokes.length, 1, kind);
    assert.deepEqual(storedOf(page.store), { reload: 1, nextOpening: 1 }, kind);
    assert.deepEqual(xOfStrokes(page.reload().session), [100], kind);
  }
});

test("a page that only loads changes no record while the shared storage is full, and tells that it is", (t) => {
  t.mock.method(console, "warn", () => {});
  for (const kind of BROWSERS) {
    const { shared, openTab } = browserOf(kind);
    const tab = openTab();
    const first = tab.openPage();
    const strokes = drawOn(first, 100);
    shared.setItem = refuse;
    // A stroke that the shared storage has no room for: the tab's record names what it may replace.
    const failed = { reload: "kept", nextOpening: "failed" };
    assert.deepEqual(first.store.write({ folder: "images", strokes: addStroke(strokes, 200) }), failed, kind);
    assert.equal(recordOf(tab.latest).replaces, recordOf(shared).revision, kind);
    const written = textOf(tab.latest);
    for (const page of [tab.openPage(), tab.openPage()]) {
      assert.deepEqual(load(page), failed, kind);
      assert.equal(textOf(tab.latest), written, kind);
      assert.equal(first.store.isBehind(), false, kind);
    }
  }
});

test("the pens of a theme are changed under another tab's drawing as one", () => {
  for (const kind of BROWSERS) {
    const { shared, openTab } = browserWithDrawing(kind);
    const [first, second] = [openTab().openPage(), openTab().openPage()];
    [first, second].forEach(load);
    const pens = ({ penTheme, penColor, recentColors }) => ({ penTheme, penColor, recentColors });

    // One tab goes over to the other theme, whose pens it gets; the other one, still in the
    // former theme, takes another pen of that.
    const dark = { penTheme: "dark", penColor: "#ffffff", recentColors: ["#ffffff", "#ffd60a"] };
    changeOn(first, dark);
    assert.deepEqual(pens(recordOf(shared)), dark, kind);
    changeOn(second, { penColor: GREEN });
    // Not the pen of one theme under the name of the other.
    assert.deepEqual(pens(recordOf(shared)), { penTheme: "current", penColor: GREEN, recentColors: [BLACK, GREEN, RED] }, kind);

    // A part that the page has no value for any more has none in the record.
    changeOn(first, { penTheme: "dark", penColor: "#ffffff", recentColors: undefined });
    assert.deepEqual(pens(recordOf(shared)), { ...dark, recentColors: undefined }, kind);
  }
});

test("two tabs that show a drawing of a closed tab both add what they change to the next opening", () => {
  for (const kind of BROWSERS) {
    const { shared, openTab } = browserWithDrawing(kind);
    const [first, second] = [openTab().openPage(), openTab().openPage()];
    [first, second].forEach(load);
    const assertShared = (offsetX, told) => {
      const { session } = openTab().openPage();
      assertPlace(recordOf(shared), offsetX, kind);
      assertPlace(session, offsetX, kind);
      for (const [field, value] of Object.entries(told)) assert.deepEqual(session[field], value, `${kind}, ${field}`);
    };

    movePictureOn(first, 77);
    assert.deepEqual(changeOn(second, { penColor: GREEN }), KEPT, kind);
    assertShared(77, { penColor: GREEN, folder: "images" });

    // The same field: the one that is stored later. What was stored before is not stored again.
    changeOn(first, { penColor: RED });
    assertShared(77, { penColor: RED });
    changeOn(second, { folder: "other" });
    assertShared(77, { penColor: RED, folder: "other", recentColors: [BLACK, GREEN, RED] });
    movePictureOn(second, 5);
    assertShared(5, { penColor: RED });
    changeOn(first.reload(), { penTheme: "dark" });
    assertShared(5, { penTheme: "dark", penColor: RED, folder: "other" });

    // A picture that is taken off the pad is a change, too; the one drawn on stays where it is.
    changeOn(first, { picture: null });
    assert.equal("picture" in recordOf(shared), false, kind);
    assert.equal(recordOf(shared).grounds[0].offsetX, 5, kind);
  }
});

test("a tab that only shows another tab's drawing leaves the shared record as it is", () => {
  for (const kind of BROWSERS) {
    const { shared, openTab, drawer } = browserWithDrawing(kind);
    const guest = openTab().openPage();
    const assertUntouched = () => {
      const text = textOf(shared);
      for (const page of [guest, guest, guest.reload()]) {
        assert.deepEqual(load(page), KEPT, kind);
        assert.equal(textOf(shared), text, kind);
      }
    };
    assertUntouched();
    movePictureOn(drawer, 77);
    assertUntouched();
    changeOn(drawer, { penColor: GREEN, folder: "other", picture: null });
    assertUntouched();
  }
});

test("a tab that draws on another tab's drawing owns the shared record with all that it shows", () => {
  for (const kind of BROWSERS) {
    const { shared, openTab, drawer } = browserWithDrawing(kind);
    const guestTab = openTab();
    const guest = guestTab.openPage();
    load(guest);
    movePictureOn(drawer, 77);
    changeOn(drawer, { folder: "other" });
    changeOn(guest, { penColor: GREEN });

    const strokes = addStroke(guest.session.strokes, 200);
    const [ground] = guest.session.grounds;
    assert.deepEqual(changeOn(guest, { strokes, grounds: [{ ...ground, strokes }] }), KEPT, kind);
    const record = recordOf(shared);
    assertPlace(record, 0, kind);
    assert.equal(record.folder, "images", kind);
    assert.equal(record.tab, guestTab.latest.getItem("symbolPracticeTab"), kind);
    assert.deepEqual(contentOf(record), contentOf(recordOf(guest.view)), kind);
    assert.deepEqual(xOfStrokes(openTab().openPage().session), [100, 200], kind);
  }
});

test("another tab's drawing is told by the shared record alone, whatever the tab's own record tells", () => {
  const put = (storage, { strokes, ...head }) => {
    storage.setItem("symbolPracticeSession", JSON.stringify({ ...head, strokes }));
  };
  for (const kind of BROWSERS) {
    const { shared, openTab, drawer } = browserWithDrawing(kind);
    const guestTab = openTab();
    load(guestTab.openPage());
    movePictureOn(drawer, 77);
    const later = recordOf(shared);

    // The tab's own record has no lineage: it gets one, and the shared record keeps that of its tab.
    put(guestTab.latest, contentOf(recordOf(guestTab.latest)));
    const guest = guestTab.openPage();
    const text = textOf(shared);
    assert.deepEqual(load(guest), KEPT, kind);
    assert.equal(textOf(shared), text, kind);
    assert.equal(recordOf(guest.view).sequence, 1, kind);
    changeOn(guest, { penColor: GREEN });
    assertPlace(recordOf(shared), 77, kind);
    assert.equal(recordOf(shared).penColor, GREEN, kind);
    assert.deepEqual(lineOf(recordOf(shared)), lineOf(later), kind);

    // A shared record that does not tell whose it is becomes that of the tab that stores next.
    const { tab, ...withoutTab } = later;
    for (const untold of [withoutTab, contentOf(later)]) {
      put(shared, untold);
      const page = guestTab.openPage();
      assert.deepEqual(load(page), KEPT, kind);
      assertPlace(recordOf(shared), 0, kind);
      assert.equal(recordOf(shared).tab, guestTab.latest.getItem("symbolPracticeTab"), kind);
    }
  }
});

test("a change under another tab's drawing that found no room is stored as soon as there is some", (t) => {
  t.mock.method(console, "warn", () => {});
  for (const kind of BROWSERS) {
    const { shared, openTab, drawer } = browserWithDrawing(kind);
    const guest = openTab().openPage();
    load(guest);
    movePictureOn(drawer, 77);
    const accept = shared.setItem;
    shared.setItem = refuse;
    const failed = { reload: "kept", nextOpening: "failed" };
    assert.deepEqual(changeOn(guest, { penColor: GREEN }), failed, kind);
    assert.deepEqual(load(guest), failed, kind);

    shared.setItem = accept;
    assert.deepEqual(load(guest), KEPT, kind);
    assertPlace(recordOf(shared), 77, kind);
    assert.equal(recordOf(shared).penColor, GREEN, kind);
  }
});

test("damaged parts of another tab's record do not stop a page from storing its change", () => {
  const unusable = { toString: 1, valueOf: 1 };
  const damages = [
    ...[7, "x", [], { scale: unusable }, pictureRecord("a.png", { scale: unusable })].map((picture) => ({ picture })),
    ...[7, "x", {}, [null, 7, "x", { scale: unusable }]].map((grounds) => ({ grounds })),
    { penTheme: 7, penColor: {}, recentColors: "x", folder: [] },
  ];
  for (const damaged of damages) {
    const { shared, openTab } = browserWithDrawing("firefox");
    const guest = openTab().openPage();
    const { strokes, ...head } = recordOf(shared);
    shared.setItem("symbolPracticeSession", JSON.stringify({ ...head, ...damaged, strokes }));
    const message = JSON.stringify(damaged);
    assert.deepEqual(changeOn(guest, { penColor: GREEN }), KEPT, message);
    const { session } = openTab().openPage();
    assert.equal(session.penColor, GREEN, message);
    assert.deepEqual(xOfStrokes(session), [100], message);
  }
});

test("two pages that could not know of each other keep each its own drawing", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = firefox();
  const { openPage } = openTab();
  const first = openPage();
  const strokes = drawOn(first, 100);
  const second = openPage();
  const accept = shared.setItem;
  shared.setItem = refuse;
  drawOn(second, 200);
  shared.setItem = accept;

  // The stroke of the second page is only in a storage that the first one does not see.
  assert.equal(first.store.isBehind(), false);
  drawOn(first, 300, strokes);
  assert.deepEqual(xOfStrokes(first.reload().session), [100, 300]);
  assert.equal(second.store.isBehind(), false);
  assert.deepEqual(xOfStrokes(second.reload().session), [100, 200]);
});

test("a tab that was changed after it was duplicated keeps its own drawing, and so does the copy", () => {
  for (const kind of BROWSERS) {
    for (const isReloaded of [false, true]) {
      const { shared, openTab } = browserOf(kind);
      const original = openTab();
      const first = original.openPage();
      drawOn(first, 100);
      const shown = isReloaded ? first.reload() : first;
      const copy = original.duplicate().openPage();
      load(copy);

      drawOn(shown, 200, addStroke([], 100));
      drawOn(copy, 400, drawOn(copy, 300));
      assert.equal(shown.store.isBehind(), false, kind);
      const next = original.openPage();
      assert.deepEqual(xOfStrokes(next.session), [100, 200], kind);
      assert.equal(load(next).nextOpening, "occupied");
      assert.deepEqual(xOfStrokes(copy.reload().session), [100, 300, 400], kind);
      assert.equal(recordOf(shared).strokes.length, 3);
    }
  }
});

test("a tab that was not changed since it was duplicated goes on with the drawing of its copy", () => {
  for (const kind of BROWSERS) {
    const original = browserOf(kind).openTab();
    const first = original.openPage();
    drawOn(first, 100);
    drawOn(original.duplicate().openPage(), 200);

    assert.equal(first.store.isBehind(), true, kind);
    assert.deepEqual(xOfStrokes(first.reload().session), [100, 200], kind);
  }
});

test("however many pages draw in one of two duplicated tabs, the other keeps its own drawing", () => {
  for (const kind of BROWSERS) {
    for (const isCopyWaiting of [false, true]) {
      const original = browserOf(kind).openTab();
      const first = original.openPage();
      const strokes = drawOn(first, 100);
      const copy = original.duplicate();
      const inCopy = copy.openPage();
      load(inCopy);

      const [waiting, busy] = isCopyWaiting ? [inCopy, first] : [first, inCopy];
      const [waitingTab, busyTab] = isCopyWaiting ? [copy, original] : [original, copy];
      const drawn = drawOn(busy, 200, strokes);
      drawOn(waiting, 300, strokes);
      load(waitingTab.openPage());
      drawOn(busy, 400, drawn);
      drawOn(busyTab.openPage(), 500);
      drawOn(busyTab.openPage(), 600);

      assert.equal(waiting.store.isBehind(), false, kind);
      assert.deepEqual(xOfStrokes(waiting.reload().session), [100, 300], kind);
      assert.deepEqual(xOfStrokes(busyTab.openPage().session), [100, 200, 400, 500, 600], kind);
    }
  }
});

test("a page finds itself among the 32 pages that changed the drawing last", () => {
  const { shared, openTab } = firefox();
  const { openPage } = openTab();
  const first = openPage();
  drawOn(first, 100);
  for (let count = 1; count <= 32; count += 1) drawOn(openPage(), 100 + count);
  assert.equal(first.store.isBehind(), true);
  assert.equal(first.reload().session.strokes.length, 33);

  drawOn(openPage(), 200);
  assert.equal(recordOf(shared).ancestors.length, 32);
  assert.equal(first.store.isBehind(), false);
  assert.deepEqual(xOfStrokes(first.reload().session), [100]);
});

test("however many strokes a later page adds, an earlier page finds itself behind them", () => {
  const { shared, openTab } = firefox();
  const { openPage } = openTab();
  const first = openPage();
  drawOn(first, 100);
  const { ancestors, ...version } = recordOf(shared);

  const second = openPage();
  let { strokes } = second.session;
  for (let count = 1; count <= 33; count += 1) strokes = drawOn(second, 100 + count, strokes);
  assert.deepEqual(recordOf(shared).ancestors, [versionOf(version), ...ancestors]);
  assert.equal(first.store.isBehind(), true);
  assert.equal(first.reload().session.strokes.length, 34);
});

test("a shared record that names no real tab becomes the record of the tab that opens it", () => {
  const { shared, openTab } = firefox();
  drawOn(openTab().openPage(), 100);
  for (const name of ["a", "", 7, null]) {
    const { strokes, ...head } = recordOf(shared);
    shared.setItem("symbolPracticeSession", JSON.stringify({ ...head, tab: name, strokes }));
    const { latest, openPage } = openTab();
    load(openPage());
    assert.equal(recordOf(shared).tab, latest.getItem("symbolPracticeTab"), JSON.stringify(name));
  }
});

test("a lineage that no program wrote counts as none", () => {
  const { shared, openTab } = firefox();
  const { store, view, reload } = openTab().openPage();
  store.write({ folder: "images", strokes: addStroke([], 100) });
  const { tab } = recordOf(shared);
  const own = recordOf(view);
  const put = (storage, { strokes, ...head }) => {
    storage.setItem("symbolPracticeSession", JSON.stringify({ ...head, strokes }));
  };
  const strokes = [recordOfStroke(), recordOfStroke()];
  const later = { ...own, tab, page: "1-2-3-z", sequence: 1, ancestors: [versionOf(own)], strokes };
  put(shared, later);
  assert.equal(store.isBehind(), true);
  assert.equal(reload().session.strokes.length, 2);

  const badNumbers = [-1, 0, 1.5, "1", null, 1e300, undefined];
  const wrongs = [
    ...badNumbers.map((sequence) => ({ sequence })),
    ...badNumbers.map((sequence) => ({ ancestors: [versionOf(own), { page: own.page, sequence }] })),
    ...["a", "", 7, null, undefined].flatMap((name) => [{ page: name }, { tab: name }]),
    ...[undefined, null, {}, "x", [null], [versionOf(own), "x"], Array(33).fill(versionOf(own))]
      .map((ancestors) => ({ ancestors })),
  ];
  for (const wrong of wrongs) {
    put(shared, { ...later, ...wrong });
    assert.equal(store.isBehind(), false, JSON.stringify(wrong));
    assert.equal(reload().session.strokes.length, 1, JSON.stringify(wrong));
  }

  // An own record without a version is older than what a page of this tab has stored with one, but
  // it does not give way to another tab. What is drawn next has a lineage again.
  for (const wrong of wrongs.filter((fields) => !("tab" in fields))) {
    put(view, { ...own, ...wrong });
    put(shared, later);
    assert.equal(reload().session.strokes.length, 2, JSON.stringify(wrong));
    put(shared, { ...later, tab: "4-5-6-z" });
    const page = reload();
    assert.deepEqual(xOfStrokes(page.session), [100], JSON.stringify(wrong));
    assert.equal(page.store.isBehind(), false);
    drawOn(page, 200);
    assert.equal(recordOf(view).sequence, 1);
    assert.deepEqual(recordOf(view).ancestors, []);
  }
});

// The same seed always gives the same numbers from 0 to 1.
function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

const COMPANIES = ["no other tab", "tabs where nobody draws", "tabs that draw", "duplicated tabs"];

// The user goes through the pages and tabs of a browser. Every change of the content is a node that
// grows from the node its page held, and the folder of a record tells which node it holds, so what
// the store does is compared with what really happened. Answers the first fault against each rule.
function walk({ kind, company, seed, length }) {
  const random = seededRandom(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const { openTab } = browserOf(kind);
  const nodes = [];
  const tabs = [];
  const trace = [];
  const faults = new Map();
  // Which tab drew last; a copy of a tab has the same identity.
  let drawer = null;
  // The picture that is moved under the strokes of another tab lies elsewhere in the shared record,
  // too, though its version stays: after that only the strokes can be followed.
  let isPlaceShared = false;
  let current;

  function fault(rule, detail) {
    if (!faults.has(rule)) {
      faults.set(rule, `${kind}, ${company}, seed ${seed}, step ${trace.length}: ${detail} after ${trace.join(" ")}`);
    }
  }
  function addNode(tab, parent, isStroke) {
    const id = nodes.length;
    nodes.push({ parent, strokes: isStroke ? id : nodes[parent].strokes });
    if (isStroke) drawer = { identity: tab.identity, strokes: id };
    return id;
  }
  function checkTaken(held, taken) {
    const [from, to] = isPlaceShared ? [nodes[held].strokes, nodes[taken].strokes] : [held, taken];
    let id = to;
    while (id !== null && id !== from) id = nodes[id].parent;
    if (id === null) fault("a page takes only what was made from its own", `${taken} in place of ${held}`);
  }
  const shownIn = (tab) => tab.pads[tab.position];
  function save({ page, node, strokes, picture }) {
    const grounds = strokes.length ? [{ picture, strokes }] : [];
    page.store.write({ folder: String(node), strokes, picture, grounds });
  }
  // As app.js does when it is loaded.
  function showPad(tab, page) {
    const { session } = page;
    const strokes = session?.strokes ?? [];
    const text = textOf(page.view);
    const node = session ? Number(session.folder) : addNode(tab, null, true);
    if (text !== null) checkTaken(Number(JSON.parse(text).folder), node);
    const pad = {
      page, node, strokes,
      picture: session?.picture ?? pictureRecord("a.png"),
      steps: strokes.map((stroke, index) => strokes.slice(0, index)),
    };
    // The picture is stored as it was read, and again when its file is on the pad.
    save(pad);
    save({ ...pad, picture: { ...pad.picture, scale: String(pad.picture.scale) } });
    return pad;
  }
  function addTab(identity, opened) {
    const tab = { identity, opened, position: 0, pads: [] };
    tabs.push(tab);
    tab.pads.push(showPad(tab, opened.openPage()));
    return tab;
  }
  const addNewTab = () => addTab(tabs.length, openTab());
  function change(tab, changed, isStroke) {
    const pad = shownIn(tab);
    if (!isStroke && drawer.identity !== tab.identity && drawer.strokes === nodes[pad.node].strokes) isPlaceShared = true;
    Object.assign(pad, changed, { node: addNode(tab, pad.node, isStroke) });
    save(pad);
  }
  function draw(tab, strokes) {
    const { steps, strokes: former } = shownIn(tab);
    change(tab, { strokes, steps: [...steps, former] }, true);
  }
  function go(tab, by) {
    if (!tab.pads[tab.position + by]) return;
    const newest = shownIn(tab).node;
    tab.position += by;
    const { page, node } = shownIn(tab);
    if (!page.store.isBehind()) return;
    if (node === newest && company !== "duplicated tabs") {
      fault("a page that holds the newest content of its tab is not behind", `${node}`);
    }
    tab.pads[tab.position] = showPad(tab, page.reload());
    checkTaken(node, shownIn(tab).node);
  }
  const actions = {
    draw: (tab) => draw(tab, addStroke(shownIn(tab).strokes, 10 + trace.length)),
    undo(tab) {
      const { steps } = shownIn(tab);
      if (steps.length) change(tab, { strokes: steps.at(-1), steps: steps.slice(0, -1) }, true);
    },
    clear: (tab) => shownIn(tab).strokes.length && draw(tab, []),
    move: (tab) => change(tab, { picture: pictureRecord("a.png", { scale: trace.length - 1 }) }, false),
    open(tab) {
      tab.position += 1;
      tab.pads.splice(tab.position, Infinity, showPad(tab, tab.opened.openPage()));
    },
    back: (tab) => go(tab, -1),
    forward: (tab) => go(tab, 1),
    look: () => addNewTab(),
    moveElsewhere: (tab) => tabs.at(-1) !== tab && actions.move(tabs.at(-1)),
    // Few tabs, so that they meet again and again.
    newTab() {
      current = tabs.length < 4 ? addNewTab() : pick(tabs);
    },
    otherTab() {
      current = pick(tabs.filter((tab) => tab !== current));
    },
    duplicate(tab) {
      if (tabs.length < 4) current = addTab(tab.identity, tab.opened.duplicate());
      else actions.otherTab();
    },
  };
  const ofOneTab = ["draw", "draw", "draw", "undo", "clear", "move", "open", "open", "back", "back", "back", "forward", "forward"];
  const choices = {
    "no other tab": ofOneTab,
    "tabs where nobody draws": [...ofOneTab, "look", "moveElsewhere"],
    "tabs that draw": [...ofOneTab, "newTab", "otherTab", "otherTab"],
    "duplicated tabs": [...ofOneTab, "duplicate", "duplicate", "otherTab"],
  }[company];

  // The drawing of an earlier visit is what every tab begins with, also one where nobody draws yet.
  if (company !== "no other tab") actions.draw(addNewTab());
  current = addNewTab();
  const isAlone = !choices.includes("otherTab");
  while (trace.length < length) {
    const name = pick(choices);
    const { node, strokes } = shownIn(current);
    trace.push(name);
    actions[name](current);
    const now = shownIn(current);
    const isWalking = ["open", "back", "forward", "look", "moveElsewhere"].includes(name);
    if (!isAlone || !isWalking) continue;
    const isKept = company === "no other tab" ? now.node === node : String(xOfStrokes(now)) === String(xOfStrokes({ strokes }));
    if (!isKept) {
      fault("the pad shows what was last seen in the tab", `[${xOfStrokes(now)}] in place of [${xOfStrokes({ strokes })}]`);
    }
  }
  return faults;
}

test("wherever the user goes, nothing that was drawn is replaced by what does not contain it", () => {
  const broken = new Map();
  let count = 0;
  for (const kind of BROWSERS) {
    for (const company of COMPANIES) {
      for (let seed = 1; seed <= 30; seed += 1) {
        count += 1;
        for (const [rule, text] of walk({ kind, company, seed, length: 30 + (seed % 11) })) {
          broken.set(rule, [...(broken.get(rule) ?? []), text]);
        }
      }
    }
  }
  const summary = [...broken].map(([rule, texts]) => {
    const [shortest] = texts.sort((first, second) => first.length - second.length);
    return `${rule}: broken in ${texts.length} of ${count} walks, the shortest: ${shortest}`;
  });
  assert.deepEqual(summary, []);
});

test("a tab without an identity knows only its own record as its own", () => {
  const { shared, openTab } = browser();
  const { tab, store, reload } = openTab();
  store.write({ folder: "images", strokes: addStroke() });
  for (const record of [recordOf(tab), recordOf(shared)]) {
    assert.equal("tab" in record, false);
    assert.equal("sequence" in record, false);
  }
  // Each has a whole lineage, so that only whose record it is decides.
  for (const stranger of [{}, { tab: null }, { tab: "a" }]) {
    const lineage = { page: "1-2-3-z", sequence: 9, ancestors: [] };
    const record = { format: 1, ...stranger, ...lineage, strokes: [recordOfStroke(), recordOfStroke()] };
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

test("a write does not fetch the tab's own record", (t) => {
  const { tab, store } = browser().openTab();
  const fetched = t.mock.method(tab, "getItem");
  for (const strokes of [addStroke(), addStroke(addStroke()), addStroke(addStroke())]) {
    assert.deepEqual(store.write({ folder: "images", strokes }), { reload: "kept", nextOpening: "kept" });
  }
  assert.equal(fetched.mock.callCount(), 0);
});

test("a shared storage that cannot be read does not keep a drawing from its tab", (t) => {
  t.mock.method(console, "warn", () => {});
  const { shared, openTab } = browser();
  const { store, reload } = openTab();
  shared.getItem = refuse;
  assert.deepEqual(store.write(drawing()), { reload: "kept", nextOpening: "failed" });
  assert.deepEqual(reload().session.strokes, RESTORED_STROKES);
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
