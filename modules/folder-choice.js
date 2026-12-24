import { createRequestGate } from "./request-gate.js";

// The one answer to "which folder is wanted": the folder that is being read now or, when none is,
// the one that was read last. A folder that could not be read is no longer wanted.
export function createFolderChoice({ rememberedFolder = "" } = {}) {
  const gate = createRequestGate();
  let lastRead = { folder: "", fromLink: false };
  let wanted = lastRead;
  let remembered = rememberedFolder;

  return {
    get wanted() {
      return wanted.folder;
    },

    get isReading() {
      return gate.isPending;
    },

    // The folder to begin with next time: only one that has been read. A mistyped path or a
    // folder named by somebody's link does not take the place of the one kept so far.
    get remembered() {
      return remembered;
    },

    // Without a folder the wanted one is read again, in the way in which it was asked for.
    begin({ folder, fromLink = false } = wanted) {
      wanted = { folder, fromLink };
      const request = gate.begin();
      return {
        folder,
        fromLink,
        signal: request.signal,
        isCurrent: request.isCurrent,

        // `isPath` is false in a browser that tells only the name of the folder.
        succeed(readFolder, { isPath = true } = {}) {
          if (!request.isCurrent()) return;
          lastRead = { folder: readFolder, fromLink: false };
          wanted = lastRead;
          if (isPath) remembered = readFolder;
          request.end();
        },

        fail() {
          if (!request.isCurrent()) return;
          wanted = lastRead;
          request.end();
        },
      };
    },
  };
}
