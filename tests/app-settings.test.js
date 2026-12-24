import assert from "node:assert/strict";
import test from "node:test";

import { createSettingsStore } from "../modules/app-settings.js";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

const PALETTE = {
  paper: "#07052f",
  panel: "#101040",
  ink: "#b8f4f2",
  line: "#33b5e0",
  accent: "#10c0e0",
  accentStrong: "#922b91",
  danger: "#ff5566",
};

test("settings store persists valid preferences", () => {
  const settings = createSettingsStore(memoryStorage());
  settings.writeBoolean("swapped", true);
  settings.writeTheme("violet");
  assert.equal(settings.readBoolean("swapped"), true);
  assert.equal(settings.readTheme(), "violet");
});

test("settings store falls back safely when storage fails", () => {
  const storage = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
  };
  for (const settings of [createSettingsStore(storage), createSettingsStore(null)]) {
    assert.equal(settings.readTheme(), "dark");
    assert.equal(settings.readBoolean("swapped"), false);
    assert.equal(settings.readPersonalTheme(), null);
    assert.doesNotThrow(() => settings.writeTheme("violet"));
  }
});

test("unknown themes resolve to dark", () => {
  for (const saved of ["unknown", "toString"]) {
    const settings = createSettingsStore({ getItem: () => saved, setItem() {} });
    assert.equal(settings.readTheme(), "dark");
  }
});

test("personal theme is kept only when every colour is usable", () => {
  const settings = createSettingsStore(memoryStorage());
  settings.writePersonalTheme("violet", { ...PALETTE, ink: "#B8F4F2" });
  assert.deepEqual(settings.readPersonalTheme(), { baseTheme: "violet", palette: PALETTE });

  settings.writePersonalTheme("violet", { ...PALETTE, paper: "blue" });
  settings.writePersonalTheme("unknown", PALETTE);
  assert.deepEqual(settings.readPersonalTheme(), { baseTheme: "violet", palette: PALETTE });
});
