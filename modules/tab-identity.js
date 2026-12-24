const KEY = "symbolPracticeTab";

// crypto.randomUUID is missing when the page is opened over plain http from another device.
export function createRandomName() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join("-");
}

// The name by which a tab knows its own records among those that all tabs share. Every page of the
// program calls this when it loads: a browser may freeze a page together with the copy of the tab's
// storage that it has, so the name must be there before the first page of the tab can be left. It
// never changes after that, and every later copy has the same one.
// Answers null when the browser does not let the page keep anything for the tab: a name that the
// next page would not find is none.
export function ensureTabIdentity({ getStorage = () => globalThis.sessionStorage } = {}) {
  try {
    const storage = getStorage();
    const known = storage.getItem(KEY);
    if (known) return known;
    const created = createRandomName();
    storage.setItem(KEY, created);
    return created;
  } catch {
    return null;
  }
}
