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

const PERSONAL_THEME = "symbolPracticePersonalTheme";
const START = { baseTheme: "violet", palette: PALETTE };

test("a choice that ends with its first colour starts no personal theme", () => {
  const storage = memoryStorage();
  const settings = createSettingsStore(storage);
  const change = { from: PALETTE.ink, to: PALETTE.ink, start: START };
  assert.equal(settings.changePersonalThemeColor("ink", change), false);
  assert.equal(storage.getItem(PERSONAL_THEME), null);
});

test("a choice that ends with its first colour leaves the stored personal theme as it is", () => {
  const storage = memoryStorage();
  // Not the text the store itself would write, so a needless write shows.
  const stored = JSON.stringify({ palette: { ...PALETTE, ink: "#ABCDEF" }, baseTheme: "sunset" }, null, 1);
  storage.setItem(PERSONAL_THEME, stored);
  const settings = createSettingsStore(storage);
  const change = { from: "#abcdef", to: "#abcdef", start: START };
  assert.equal(settings.changePersonalThemeColor("ink", change), false);
  assert.equal(storage.getItem(PERSONAL_THEME), stored);
});

test("colours that differ only in letter case are the same choice", () => {
  const storage = memoryStorage();
  const settings = createSettingsStore(storage);
  const change = { from: "#B8F4F2", to: "#b8f4f2", start: START };
  assert.equal(settings.changePersonalThemeColor("ink", change), false);
  assert.equal(storage.getItem(PERSONAL_THEME), null);
});

test("the first changed colour starts the personal theme from the theme that is on", () => {
  const settings = createSettingsStore(memoryStorage());
  const change = { from: PALETTE.ink, to: "#ABCDEF", start: START };
  assert.equal(settings.changePersonalThemeColor("ink", change), true);
  assert.deepEqual(settings.readPersonalTheme(), {
    baseTheme: "violet",
    palette: { ...PALETTE, ink: "#abcdef" },
  });
});

test("a changed colour continues the stored personal theme", () => {
  const settings = createSettingsStore(memoryStorage());
  const palette = { ...PALETTE, paper: "#123456" };
  settings.writePersonalTheme("sunset", palette);
  const change = { from: PALETTE.ink, to: "#abcdef", start: START };
  assert.equal(settings.changePersonalThemeColor("ink", change), true);
  assert.deepEqual(settings.readPersonalTheme(), {
    baseTheme: "sunset",
    palette: { ...palette, ink: "#abcdef" },
  });
});

test("a changed colour that could not be stored is not reported as written", () => {
  const full = {
    getItem: () => null,
    setItem() {
      throw new Error("full");
    },
  };
  const change = { from: PALETTE.ink, to: "#abcdef", start: START };
  for (const settings of [createSettingsStore(full), createSettingsStore(null)]) {
    assert.equal(settings.changePersonalThemeColor("ink", change), false);
  }
});
