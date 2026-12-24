import { createRequestGate } from "./request-gate.js";

// The one answer to "which folder is wanted": the folder that is being read now or, when none is,
// the one that was read last. A folder that could not be read is no longer wanted.
// `canReadPaths` answers false where only the browser's own window opens folders: a path means
// something only to the program's server.
export function createFolderChoice({ rememberedFolder = "", canReadPaths = () => true } = {}) {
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

    // The folder to begin with next time: the last one that has been read, also when a link named
    // it. A mistyped path or a link that does not open does not take the place of the one kept so far.
    get remembered() {
      return remembered;
    },

    // Without a choice the wanted folder is read again, in the way in which it was asked for.
    // Answers null for a choice by path where nobody can read it: the wanted folder stays.
    begin(choice = null) {
      if (choice && !canReadPaths()) return null;
      const { folder, fromLink = false } = choice || wanted;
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
