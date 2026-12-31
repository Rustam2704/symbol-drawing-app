const ALLOWED_FILE_PATTERN = /\.(png|jpe?g|webp|ico|avif|gif|svg|pdf)$/i;
const ARCHIVE_FOLDER = "crop-originals-signs-app";
// A folder with this file is a generated set: its pictures lie one level deeper, a folder for each font.
const SET_MANIFEST = "manifest.json";
// As MANIFEST_LIMIT in symbol_library.py.
const MANIFEST_LIMIT = 16 * 1024 * 1024;
// As MANIFEST_LEVELS in symbol_library.py: so many objects and lists may lie one in another, the
// manifest itself included.
const MANIFEST_LEVELS = 100;
// One name for the whole program: two tabs must not choose names or replace files at once.
const CROP_LOCK = "symbol-practice-pad:crop";

export const READ_ONLY_MESSAGE =
  "This browser opens folders for reading only, so Crop is off. Chrome and Edge can also edit the files.";
const NO_FOLDER_MESSAGE =
  "This file was opened without its folder, so Crop is off. Open it from the folder list to crop it.";

export function isSupportedFile(file) {
  return ALLOWED_FILE_PATTERN.test(file.name);
}

// The folders of a set, read from its manifest: only the pictures in them belong to the set. Null
// for an ordinary folder, also when its manifest.json was not written by this program (others use
// the same name) or cannot be read.
// What makes a set is written down at read_study_set in symbol_library.py, and what is listed for
// it at list_library_items in server_library.py; this is the same rule.
async function setFontFolders(getManifest) {
  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const isPlainName = (name) => /^(?![. ]*$)[^/\\:\0]+$/.test(name);
  const areTexts = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
  const areEntries = (value) => Array.isArray(value) && value.every((entry) => (
    isObject(entry) && typeof entry.character === "string" && typeof entry.name === "string"
  ));
  const isDeeperThan = (levels, record) => {
    let level = [record];
    for (let passed = 0; passed < levels; passed += 1) {
      level = level.flatMap((outer) => Object.values(outer).filter((inner) => isObject(inner) || Array.isArray(inner)));
    }
    return level.length > 0;
  };
  let manifest;
  try {
    const file = await getManifest();
    if (file.size > MANIFEST_LIMIT) return null;
    // Not file.text(): that puts a replacement sign for bytes that are no UTF-8.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    manifest = JSON.parse(text);
  } catch {
    return null;
  }
  const isSet = isObject(manifest)
    && !isDeeperThan(MANIFEST_LEVELS, manifest)
    && areTexts(manifest.characters)
    && (!("fonts" in manifest) || areTexts(manifest.fonts))
    && isObject(manifest.files)
    && Object.entries(manifest.files).every(([name, entries]) => isPlainName(name) && areEntries(entries));
  return isSet ? Object.keys(manifest.files).filter((name) => name !== ARCHIVE_FOLDER) : null;
}

export function createBrowserFiles({
  windowRef = globalThis.window,
  documentRef = globalThis.document,
  urlApi = globalThis.URL,
  fetchImpl = globalThis.fetch,
  lockManager = globalThis.navigator?.locks,
} = {}) {
  let directoryHandle = null;
  let selectedFiles = [];
  let objectUrls = [];
  let scanNumber = 0;

  // Every item knows the folder it was read from: the folder shown on the screen may be
  // another one by the time the item is used.
  // `urls` are the addresses of the list the item is in, released with that list. An item in no
  // list gets no address: nothing would release it.
  // `cameAlone`: the file was handed over by itself, without a choice of a folder or of files.
  function makeItem(file, { handle = null, directory = null, folder = "", urls = null, cameAlone = false } = {}) {
    const url = urls ? urlApi.createObjectURL(file) : "";
    urls?.push(url);
    return {
      name: file.name,
      folder,
      url,
      type: file.name.toLowerCase().endsWith(".pdf") ? "pdf" : "image",
      mime: file.type || "application/octet-stream",
      mtime: file.lastModified || 0,
      size: file.size,
      file,
      handle,
      directory,
      cameAlone,
      source: "browser",
    };
  }

  function canOpenForWriting() {
    return "showDirectoryPicker" in windowRef;
  }

  function chooseWithInput({ folder }) {
    return new Promise((resolve) => {
      const input = documentRef.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.webkitdirectory = folder;
      if (!folder) input.accept = "image/*,.pdf";
      input.addEventListener("change", () => resolve(Array.from(input.files || [])), { once: true });
      input.addEventListener("cancel", () => resolve([]), { once: true });
      input.click();
    });
  }

  async function readDirectory(directory, urls) {
    const items = [];
    async function addPicture(handle, parent, folder) {
      let file;
      try {
        file = await handle.getFile();
      } catch {
        // Removed or locked while the folder was being read: the others are still listed.
        return;
      }
      items.push(makeItem(file, { handle, directory: parent, folder, urls }));
    }

    const subfolders = [];
    const pictures = [];
    let manifest = null;
    for await (const handle of directory.values()) {
      if (handle.kind === "directory") subfolders.push(handle);
      else if (handle.name === SET_MANIFEST) manifest = handle;
      else if (isSupportedFile(handle)) pictures.push(handle);
    }

    const fonts = manifest ? await setFontFolders(() => manifest.getFile()) : null;
    if (!fonts) {
      for (const picture of pictures) await addPicture(picture, directory, directory.name);
      return { folder: directory.name, items, writable: true };
    }
    for (const subfolder of subfolders.filter(({ name }) => fonts.includes(name))) {
      try {
        for await (const handle of subfolder.values()) {
          if (handle.kind !== "file" || !isSupportedFile(handle)) continue;
          await addPicture(handle, subfolder, `${directory.name}/${subfolder.name}`);
        }
      } catch {
        // The same for a whole folder of the set.
      }
    }
    return { folder: directory.name, items, writable: true };
  }

  async function readSelection(urls) {
    const located = selectedFiles.map((file) => ({
      file,
      folders: (file.webkitRelativePath || "").split("/").slice(0, -1),
    }));
    const folder = located[0].folders[0] || "Selected files";
    const manifest = located.find(({ file, folders }) => file.name === SET_MANIFEST && folders.length === 1);
    const fonts = manifest ? await setFontFolders(() => manifest.file) : null;
    const isListed = (folders) => (
      fonts ? folders.length === 2 && fonts.includes(folders[1]) : folders.length <= 1
    );
    const items = located
      .filter(({ file, folders }) => isSupportedFile(file) && isListed(folders))
      .map(({ file, folders }) => makeItem(file, { folder: folders.join("/") || folder, urls }));
    return { folder, items, writable: false };
  }

  async function writeFile(handle, content) {
    const writer = await handle.createWritable();
    try {
      await writer.write(content);
      await writer.close();
    } catch (error) {
      // The write error is the one to report, also when the stream is already beyond aborting.
      await writer.abort?.().catch(() => {});
      throw error;
    }
    if ((await handle.getFile()).size !== content.size) throw new Error("The file was not written completely.");
  }

  async function isTaken(directory, name) {
    try {
      await directory.getFileHandle(name);
      return true;
    } catch (error) {
      if (error.name === "NotFoundError") return false;
      if (error.name === "TypeMismatchError") return true;
      throw error;
    }
  }

  // Never replaces anything: a taken name gets a number.
  async function writeNewFile(directory, name, content) {
    const dot = name.lastIndexOf(".");
    let freeName = name;
    for (let number = 2; await isTaken(directory, freeName); number += 1) {
      freeName = `${name.slice(0, dot)}-${number}${name.slice(dot)}`;
    }
    const handle = await directory.getFileHandle(freeName, { create: true });
    try {
      await writeFile(handle, content);
    } catch (error) {
      await directory.removeEntry(freeName).catch(() => {});
      throw error;
    }
    return handle;
  }

  async function openArchive(directory) {
    try {
      return { archive: await directory.getDirectoryHandle(ARCHIVE_FOLDER), isNew: false };
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
      return { archive: await directory.getDirectoryHandle(ARCHIVE_FOLDER, { create: true }), isNew: true };
    }
  }

  async function replaceWithCrop(item, cropped) {
    const { directory, handle } = item;
    const original = await handle.getFile();
    if (original.size !== item.size || (original.lastModified || 0) !== item.mtime) {
      throw new Error("This file has changed since it was opened. Press Refresh, open it again and repeat the crop.");
    }
    const { archive, isNew } = await openArchive(directory);
    let archived = null;
    let output = handle;
    let leftover = "";
    try {
      archived = await writeNewFile(archive, item.name, original);
      const extension = item.name.split(".").pop().toLowerCase();
      if (cropped.type === "image/png" && extension !== "png") {
        output = await writeNewFile(directory, item.name.replace(/\.[^.]+$/, ".png"), cropped);
        try {
          await directory.removeEntry(item.name);
        } catch {
          leftover = item.name;
        }
      } else {
        await writeFile(handle, cropped);
      }
    } catch (error) {
      // The copy is extra only while the file itself is as it was; otherwise it is all that is left of it.
      const current = await handle.getFile().catch(() => null);
      if (current?.size === original.size && current.lastModified === original.lastModified) {
        if (archived) await archive.removeEntry(archived.name).catch(() => {});
        // Refused by the browser if anything else is in the folder.
        if (isNew) await directory.removeEntry(ARCHIVE_FOLDER).catch(() => {});
      }
      throw error;
    }
    return {
      item: makeItem(await output.getFile(), { handle: output, directory, folder: item.folder, urls: objectUrls }),
      archivedFolder: ARCHIVE_FOLDER,
      archivedName: archived.name,
      leftover,
    };
  }

  const api = {
    isActive() {
      return Boolean(directoryHandle || selectedFiles.length);
    },

    // Files picked one by one or in a read-only folder are a fixed list; only a new choice renews it.
    canRescan() {
      return Boolean(directoryHandle);
    },

    canWrite(item) {
      return Boolean(item?.handle && item?.directory);
    },

    // For an item that cannot be written. The folder list is a way out only where its files can
    // be written: by the program's server or by this browser.
    whyReadOnly(item, { hasServer }) {
      return item.cameAlone && (hasServer || canOpenForWriting()) ? NO_FOLDER_MESSAGE : READ_ONLY_MESSAGE;
    },

    async chooseFolder() {
      if (canOpenForWriting()) {
        directoryHandle = await windowRef.showDirectoryPicker({ mode: "readwrite" });
        selectedFiles = [];
        return true;
      }
      const files = await chooseWithInput({ folder: true });
      if (!files.length) return false;
      directoryHandle = null;
      selectedFiles = files;
      return true;
    },

    async chooseFiles() {
      const files = await chooseWithInput({ folder: false });
      if (!files.length) return false;
      directoryHandle = null;
      selectedFiles = files;
      return true;
    },

    // Answers null as long as nothing has been chosen: that is not a folder without pictures.
    async scan() {
      if (!api.isActive()) return null;
      scanNumber += 1;
      const number = scanNumber;
      const urls = [];
      let result = null;
      try {
        result = await (directoryHandle ? readDirectory(directoryHandle, urls) : readSelection(urls));
      } finally {
        // Only the newest list keeps its addresses.
        const isNewest = result && number === scanNumber;
        const outdated = isNewest ? objectUrls : urls;
        if (isNewest) objectUrls = urls;
        outdated.forEach((url) => urlApi.revokeObjectURL(url));
      }
      return result;
    },

    makeSingleItem(file) {
      return makeItem(file, { cameAlone: true });
    },

    async getFile(item) {
      return item.handle ? item.handle.getFile() : item.file;
    },

    async saveCrop(item, dataUrl) {
      if (!api.canWrite(item)) throw new Error(READ_ONLY_MESSAGE);
      const cropped = await (await fetchImpl(dataUrl)).blob();
      if (!cropped.size || !cropped.type.startsWith("image/")) {
        throw new Error("The cropped picture is empty; the file was not changed.");
      }

      const replace = () => replaceWithCrop(item, cropped);
      return lockManager ? lockManager.request(CROP_LOCK, replace) : replace();
    },
  };

  return api;
}

export const browserFiles = createBrowserFiles();
