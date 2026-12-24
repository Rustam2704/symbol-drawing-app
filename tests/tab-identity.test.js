import assert from "node:assert/strict";
import test from "node:test";

import { ensureTabIdentity } from "../modules/tab-identity.js";

function memoryStorage() {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

const refuse = () => { throw new Error("forbidden"); };

test("a tab gets its identity once and every page of it finds the same one", () => {
  const storage = memoryStorage();
  const identity = ensureTabIdentity({ getStorage: () => storage });
  assert.match(identity, /^[0-9a-z]+(-[0-9a-z]+){3}$/);
  assert.deepEqual([...storage.values], [["symbolPracticeTab", identity]]);

  storage.setItem = refuse;
  assert.equal(ensureTabIdentity({ getStorage: () => storage }), identity);
});

test("two tabs have different identities", () => {
  const [first, second] = [memoryStorage(), memoryStorage()]
    .map((storage) => ensureTabIdentity({ getStorage: () => storage }));
  assert.notEqual(first, second);
});

test("a tab whose storage cannot be used has no identity", () => {
  assert.equal(ensureTabIdentity({ getStorage: refuse }), null);
  assert.equal(ensureTabIdentity({ getStorage: () => null }), null);
  assert.equal(ensureTabIdentity({ getStorage: () => ({ ...memoryStorage(), getItem: refuse }) }), null);
  // An identity that the next page would not find is none.
  assert.equal(ensureTabIdentity({ getStorage: () => ({ ...memoryStorage(), setItem: refuse }) }), null);
});
