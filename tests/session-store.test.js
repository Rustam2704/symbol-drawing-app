import assert from "node:assert/strict";
import test from "node:test";

import { createSessionStore } from "../modules/session-store.js";

function memoryStorage() {
  const values = new Map();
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
    name: "symbol.png", folder: "images", type: "image", page: 1, scale: "0.4", offsetX: 5, offsetY: -3,
    crop: { x: 0, y: 0, width: 10, height: 10 }, fit: { width: 1000, height: 600 },
  };
  const colours = { penColor: "#1f1d1a", recentColors: ["#1f1d1a", "#237c6b", "#b3342d"] };
  store.write({ ...drawing(), ...colours, picture });
  assert.deepEqual(store.read(), { folder: "images", strokes: RESTORED_STROKES, ...colours, picture });

  store.write({
    ...drawing(), folder: 7, penColor: "red", recentColors: ["#1f1d1a"], picture: { ...picture, fit: {}, offsetX: "5" },
  });
  assert.deepEqual(store.read(), {
    folder: "", strokes: RESTORED_STROKES, penColor: null, recentColors: null,
    picture: { ...picture, fit: null, offsetX: 0 },
  });

  store.write({ ...drawing(), picture: { name: "symbol.png" } });
  assert.equal(store.read().picture, null);
});

test("full or forbidden storage does not stop the application", (t) => {
  t.mock.method(console, "warn", () => {});
  const full = memoryStorage();
  const shared = memoryStorage();
  const store = createSessionStore({ getStorages: () => [full, shared] });
  assert.equal(store.write({ ...drawing(), folder: "earlier" }), true);
  full.setItem = () => { throw new Error("quota exceeded"); };
  assert.equal(store.write(drawing()), true);
  // The storage that could not take the drawing does not answer with the earlier one.
  assert.equal(store.read().folder, "images");

  shared.setItem = full.setItem;
  assert.equal(store.write({ ...drawing(), folder: "later" }), false);
  assert.equal(store.read().folder, "images");

  const forbidden = createSessionStore({
    getStorages() {
      throw new Error("forbidden");
    },
  });
  assert.equal(forbidden.write(drawing()), true);
  assert.equal(forbidden.read(), null);
});
