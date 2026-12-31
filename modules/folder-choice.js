import { createRequestGate } from "./request-gate.js";

// The one answer to "which folder is wanted": the folder that is being read now or, when none is,
// the one that was read last. A folder that could not be read is no longer wanted.
// `canReadPaths` answers false where only the browser's own window opens folders: a path means
// something only to the program's server.
// A folder is asked for and remembered by `folder`: the name the server gives it or, until it is read,
// what the user has typed or a link has named. The user is shown `path`, where the folder lies today.
// `rememberedFolder` and `isRememberedUnread` are what the last session has left.
export function createFolderChoice({
  rememberedFolder = "",
  isRememberedUnread = false,
  canReadPaths = () => true,
} = {}) {
  const gate = createRequestGate();
  // `standsIn`: nobody has chosen this folder, it is read because the remembered one cannot be.
  // Until a folder has been read, that is true of the one the server begins with, too.
  let lastRead = { folder: "", path: "", fromLink: false, standsIn: Boolean(rememberedFolder) };
  let hasRead = false;
  let wanted = lastRead;
  let remembered = rememberedFolder;
  let isUnread = isRememberedUnread;

  return {
    get wanted() {
      return wanted.folder;
    },

    // For showing only.
    get wantedPath() {
      return wanted.path;
    },

    get isReading() {
      return gate.isPending;
    },

    // False while the folder that was read last is read again (after a crop, by Refresh): what is
    // shown of it stays until the new list is there.
    get isReadingAnother() {
      return gate.isPending && !(hasRead && wanted.folder === lastRead.folder);
    },

    // The folder to begin with next time: the last one that has been read, also when a link named
    // it. A mistyped path or a link that does not open does not take the place of the one kept so far,
    // nor does a folder that only stands in for it.
    get remembered() {
      return remembered;
    },

    // Whether the server refused the last reading of the remembered folder.
    get isRememberedUnread() {
      return isUnread;
    },

    // Without a choice the wanted folder is read again, in the way in which it was asked for.
    // Answers null for a choice by path where nobody can read it: the wanted folder stays.
    // `atStart`: the page itself asks for the remembered folder because it opens. That is true of
    // this one reading and not kept with the wanted folder: whoever has it read again is the user.
    begin(choice = null) {
      if (choice && !canReadPaths()) return null;
      const { folder, path = folder, fromLink = false, standsIn = false, atStart = false } = choice || wanted;
      wanted = { folder, path, fromLink, standsIn };
      const request = gate.begin();
      return {
        folder,
        fromLink,
        signal: request.signal,
        isCurrent: request.isCurrent,

        // `isPath` is false in a browser that tells only what the folder itself is called: it is
        // shown, but the server could not find the folder by it.
        succeed(readFolder, { isPath = true, path = readFolder } = {}) {
          if (!request.isCurrent()) return;
          lastRead = { folder: readFolder, path, fromLink: false, standsIn };
          hasRead = true;
          wanted = lastRead;
          if (isPath && !standsIn) {
            remembered = readFolder;
            isUnread = false;
          }
          request.end();
        },

        // `isRefused`: the server has answered that it cannot read the folder. Any other failure
        // says nothing of the folder.
        // Answers whether the user is to be told: not when a start only finds the remembered folder
        // still away, which was told when it went.
        fail({ isRefused = false } = {}) {
          if (!request.isCurrent()) return false;
          wanted = lastRead;
          request.end();
          const isRememberedRefused = isRefused && !standsIn && remembered !== "" && folder === remembered;
          if (!isRememberedRefused) return true;
          const wasUnread = isUnread;
          isUnread = true;
          return !(atStart && wasUnread);
        },
      };
    },
  };
}
