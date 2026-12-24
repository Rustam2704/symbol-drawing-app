const ALLOWED_FILE_PATTERN = /\.(png|jpe?g|webp|ico|avif|gif|svg|pdf)$/i;
const ARCHIVE_FOLDER = "crop-originals-signs-app";
// A folder with this file is a generated set: its pictures lie one level deeper, a folder for each font.
const SET_MANIFEST = "manifest.json";

export const READ_ONLY_MESSAGE =
  "This browser opens folders for reading only, so Crop is off. Chrome and Edge can also edit the files.";

export function isSupportedFile(file) {
  return ALLOWED_FILE_PATTERN.test(file.name);
}

export function createBrowserFiles({
  windowRef = globalThis.window,
  documentRef = globalThis.document,
  urlApi = globalThis.URL,
  fetchImpl = globalThis.fetch,
} = {}) {
  let directoryHandle = null;
  let selectedFiles = [];
  let objectUrls = [];
  let scanNumber = 0;

  // Every item knows the folder it was read from: the folder shown on the screen may be
  // another one by the time the item is used.
  function makeItem(file, { handle = null, directory = null, folder = "", urls = objectUrls } = {}) {
    const url = urlApi.createObjectURL(file);
    urls.push(url);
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
      source: "browser",
    };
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
    async function read(current, folder) {
      const subfolders = [];
      let isSet = false;
      for await (const handle of current.values()) {
        if (handle.kind === "directory") {
          if (handle.name !== ARCHIVE_FOLDER) subfolders.push(handle);
        } else if (handle.name === SET_MANIFEST) {
          isSet = true;
        } else if (isSupportedFile(handle)) {
          items.push(makeItem(await handle.getFile(), { handle, directory: current, folder, urls }));
        }
      }
      if (!isSet) return;
      for (const subfolder of subfolders) await read(subfolder, `${folder}/${subfolder.name}`);
    }
    await read(directory, directory.name);
    return { folder: directory.name, items, writable: true };
  }

  function readSelection(urls) {
    const located = selectedFiles.map((file) => ({
      file,
      folders: (file.webkitRelativePath || "").split("/").slice(0, -1),
    }));
    const folder = located[0]?.folders[0] || "Selected files";
    const isSet = located.some(({ file, folders }) => file.name === SET_MANIFEST && folders.length === 1);
    const items = located
      .filter(({ file, folders }) => (
        isSupportedFile(file) && folders.length <= (isSet ? 2 : 1) && !folders.slice(1).includes(ARCHIVE_FOLDER)
      ))
      .map(({ file, folders }) => makeItem(file, { folder: folders.join("/") || folder, urls }));
    return { folder, items, writable: false };
  }

  async function writeFile(handle, content) {
    const writer = await handle.createWritable();
    await writer.write(content);
    await writer.close();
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

    async chooseFolder() {
      if ("showDirectoryPicker" in windowRef) {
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

    async scan() {
      scanNumber += 1;
      const number = scanNumber;
      const urls = [];
      let result = null;
      try {
        result = directoryHandle ? await readDirectory(directoryHandle, urls) : readSelection(urls);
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
      return makeItem(file);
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

      const { directory, handle } = item;
      const original = await handle.getFile();
      if (original.size !== item.size || (original.lastModified || 0) !== item.mtime) {
        throw new Error("This file has changed since it was opened. Press Refresh, open it again and repeat the crop.");
      }
      const archive = await directory.getDirectoryHandle(ARCHIVE_FOLDER, { create: true });
      const archived = await writeNewFile(archive, item.name, original);

      const extension = item.name.split(".").pop().toLowerCase();
      const becomesPng = cropped.type === "image/png" && extension !== "png";
      let output = handle;
      let leftover = "";
      if (becomesPng) {
        output = await writeNewFile(directory, item.name.replace(/\.[^.]+$/, ".png"), cropped);
        try {
          await directory.removeEntry(item.name);
        } catch {
          leftover = item.name;
        }
      } else {
        await writeFile(handle, cropped);
      }
      return {
        item: makeItem(await output.getFile(), { handle: output, directory, folder: item.folder }),
        archivedPath: `${directory.name}/${ARCHIVE_FOLDER}/${archived.name}`,
        leftover,
      };
    },
  };

  return api;
}

export const browserFiles = createBrowserFiles();
