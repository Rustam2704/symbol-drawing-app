const imageExtensionPattern = /\.(png|jpe?g|webp|ico|avif|gif|svg)$/i;
const nameCollator =
  typeof Intl !== "undefined" && Intl.Collator
    ? new Intl.Collator("zh-u-co-pinyin", { numeric: true, sensitivity: "base" })
    : null;

export function canCropSourceItem(item) {
  return item?.type === "image" && imageExtensionPattern.test(item.name);
}

export function compareNames(a, b) {
  if (nameCollator) {
    return nameCollator.compare(a, b);
  }
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export function createApiUrl(path, params = {}, origin = window.location.origin) {
  const url = new URL(path, origin);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, value);
    }
  });
  return `${url.pathname}${url.search}`;
}

// Whether the folder of a record is the one the item lies in. Records of earlier versions hold the
// full path instead of the folder's name.
export function isFolderOfItem(folder, item) {
  return folder === item.folder || (Boolean(item.folderPath) && folder === item.folderPath);
}

export function isSameFile(first, second) {
  return Boolean(first && second)
    && first.source === second.source
    && first.folder === second.folder
    && first.name === second.name
    && first.version === second.version
    && first.mtime === second.mtime
    && first.size === second.size;
}

// The address changes with the contents, so the browser never shows an earlier state of a file.
// The version is the server's own: it sends no other bytes under it. A file without one is asked
// for as it is now.
export function createVersionedFileUrl(item) {
  if (item.source === "browser" || !item.version) return item.url;
  const separator = item.url.includes("?") ? "&" : "?";
  return `${item.url}${separator}v=${encodeURIComponent(item.version)}`;
}

export function sortLibraryItems(items, sortMode) {
  const sorted = [...items];
  if (sortMode === "name") {
    return sorted.sort((a, b) => compareNames(a.name, b.name));
  }
  return sorted.sort((a, b) => {
    const dateDelta = (b.mtime || 0) - (a.mtime || 0);
    return dateDelta || compareNames(a.name, b.name);
  });
}
