export const THEME_COLORS = Object.freeze({
  current: {
    paper: "#fbfaf7",
    grid: "rgba(73, 68, 60, 0.16)",
    guide: "rgba(35, 124, 107, 0.24)",
    margin: "rgba(179, 52, 45, 0.18)",
    pens: ["#1f1d1a", "#237c6b", "#b3342d"],
  },
  dark: {
    paper: "#070707",
    grid: "rgba(77, 77, 77, 0.28)",
    guide: "rgba(77, 77, 77, 0.4)",
    margin: "rgba(26, 26, 26, 0.65)",
    pens: ["#b3b3b3", "#4d4d4d", "#1a1a1a"],
  },
  violet: {
    paper: "#07052f",
    grid: "rgba(51, 181, 224, 0.18)",
    guide: "rgba(16, 192, 224, 0.4)",
    margin: "rgba(145, 43, 145, 0.4)",
    pens: ["#b8f4f2", "#10c0e0", "#922b91"],
  },
  sunset: {
    paper: "#062c3c",
    grid: "rgba(45, 139, 157, 0.22)",
    guide: "rgba(78, 190, 188, 0.42)",
    margin: "rgba(244, 132, 112, 0.42)",
    pens: ["#ffe0aa", "#4ebebc", "#f48470"],
  },
});

const PERSONAL_THEME_KEYS = ["paper", "panel", "ink", "line", "accent", "accentStrong", "danger"];

function normalizePersonalColor(value) {
  const color = String(value || "").toLowerCase();
  return /^#[0-9a-f]{6}$/.test(color) ? color : null;
}

function normalizePersonalPalette(value) {
  if (!value || typeof value !== "object") return null;
  const palette = {};
  for (const key of PERSONAL_THEME_KEYS) {
    const color = normalizePersonalColor(value[key]);
    if (!color) return null;
    palette[key] = color;
  }
  return palette;
}

function normalizePersonalTheme(value) {
  const baseTheme = Object.hasOwn(THEME_COLORS, value?.baseTheme) ? value.baseTheme : null;
  const palette = normalizePersonalPalette(value?.palette);
  return baseTheme && palette ? { baseTheme, palette } : null;
}

function findBrowserStorage() {
  try {
    return globalThis.localStorage;
  } catch {
    // The browser forbids this page to keep data; it works without its preferences.
    return null;
  }
}

export function createSettingsStore(storage = findBrowserStorage()) {
  function read(key) {
    try {
      return storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  // Says whether the value was stored.
  function write(key, value) {
    if (!storage) return false;
    try {
      storage.setItem(key, String(value));
      return true;
    } catch {
      // Preferences are optional; application behavior must not depend on storage access.
      return false;
    }
  }

  function readPersonalTheme() {
    try {
      return normalizePersonalTheme(JSON.parse(read("symbolPracticePersonalTheme") || "null"));
    } catch {
      return null;
    }
  }

  function writePersonalTheme(baseTheme, palette) {
    const normalized = normalizePersonalTheme({ baseTheme, palette });
    if (!normalized) return false;
    return write("symbolPracticePersonalTheme", JSON.stringify(normalized));
  }

  return {
    readBoolean(key) {
      return read(key) === "true";
    },
    writeBoolean(key, value) {
      write(key, value);
    },
    readTheme() {
      const theme = read("symbolPracticeTheme");
      return theme === "personal" || Object.hasOwn(THEME_COLORS, theme) ? theme : "dark";
    },
    writeTheme(theme) {
      write("symbolPracticeTheme", theme === "personal" || Object.hasOwn(THEME_COLORS, theme) ? theme : "dark");
    },
    readPersonalTheme,
    writePersonalTheme,
    // Takes a colour that was picked for the personal theme and says whether the theme was written.
    // `from` is the colour the choice began with: a choice that ends with it changes nothing.
    // `start` is the { baseTheme, palette } the theme begins with if there is none yet.
    changePersonalThemeColor(key, { from, to, start }) {
      if (normalizePersonalColor(to) === normalizePersonalColor(from)) return false;
      // Another tab may have changed the stored theme since this one read it.
      const { baseTheme, palette } = readPersonalTheme() || start;
      return writePersonalTheme(baseTheme, { ...palette, [key]: to });
    },
  };
}
