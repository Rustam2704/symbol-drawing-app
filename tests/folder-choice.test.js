import assert from "node:assert/strict";
import test from "node:test";

import { createFolderChoice } from "../modules/folder-choice.js";

function createOpened(folder, options) {
  const folders = createFolderChoice(options);
  folders.begin({ folder }).succeed(folder);
  return folders;
}

test("the folder that is being read is the wanted one, and the last one entered wins", () => {
  const folders = createOpened("/a");
  const second = folders.begin({ folder: "/b" });
  assert.equal(folders.wanted, "/b");
  assert.equal(folders.isReading, true);

  const third = folders.begin({ folder: "/c" });
  assert.equal(second.signal.aborted, true);
  second.fail();
  assert.equal(folders.wanted, "/c");
  second.succeed("/b");
  assert.equal(folders.wanted, "/c");
  assert.equal(folders.isReading, true);

  third.succeed("/c");
  assert.equal(folders.wanted, "/c");
  assert.equal(folders.isReading, false);
});

test("where nobody can read a path, a choice by path changes nothing", () => {
  let hasServer = true;
  const folders = createFolderChoice({ rememberedFolder: "/last", canReadPaths: () => hasServer });
  folders.begin({ folder: "/last" }).fail();
  hasServer = false;
  assert.equal(folders.begin({ folder: "/typed" }), null);
  assert.equal(folders.wanted, "");
  assert.equal(folders.isReading, false);

  // What the browser's own window has opened is read again, and a path does not stop that.
  const chosen = folders.begin();
  assert.equal(folders.begin({ folder: "/typed" }), null);
  assert.equal(chosen.isCurrent(), true);
  chosen.succeed("Lesson", { isPath: false });
  assert.equal(folders.begin({ folder: "/typed" }), null);
  assert.equal(folders.wanted, "Lesson");
  assert.equal(folders.remembered, "/last");
});

test("reading again without a name means the wanted folder, also while it is still being read", () => {
  const folders = createOpened("/a");
  folders.begin({ folder: "/set", fromLink: true });
  const again = folders.begin();
  assert.equal(again.folder, "/set");
  assert.equal(again.fromLink, true);
  again.succeed("/sets/set");
  const later = folders.begin();
  assert.equal(later.folder, "/sets/set");
  assert.equal(later.fromLink, false);
});

test("the server's name of the folder is asked for and remembered, its path is only shown", () => {
  const folders = createFolderChoice({ rememberedFolder: "/former/images" });
  assert.equal(folders.wantedPath, "");
  const first = folders.begin({ folder: folders.remembered });
  assert.equal(folders.wantedPath, "/former/images");
  first.succeed("images", { path: "/program/images" });
  assert.equal(folders.wanted, "images");
  assert.equal(folders.remembered, "images");
  assert.equal(folders.wantedPath, "/program/images");

  const again = folders.begin();
  assert.equal(again.folder, "images");
  assert.equal(folders.wantedPath, "/program/images", "the same folder is read again");
  again.fail();

  const typed = folders.begin({ folder: "/program/study-sets/Lesson" });
  assert.equal(folders.wanted, "/program/study-sets/Lesson");
  assert.equal(folders.wantedPath, "/program/study-sets/Lesson");
  typed.fail();
  assert.equal(folders.wanted, "images");
  assert.equal(folders.wantedPath, "/program/images");

  folders.begin({ folder: "" }).succeed("Lesson", { isPath: false });
  assert.equal(folders.wantedPath, "Lesson");
  assert.equal(folders.remembered, "images");
});

test("after a failure the folder that was read last is wanted again", () => {
  const folders = createOpened("/a");
  folders.begin({ folder: "/missing" }).fail();
  assert.equal(folders.wanted, "/a");
  assert.equal(folders.isReading, false);
});

test("the remembered folder gives way only to a folder that has been read", () => {
  const folders = createFolderChoice({ rememberedFolder: "/last" });
  const linked = folders.begin({ folder: "/foreign", fromLink: true });
  assert.equal(folders.remembered, "/last");
  linked.fail();
  assert.equal(folders.remembered, "/last");
  folders.begin({ folder: "/set", fromLink: true }).succeed("/sets/set");
  assert.equal(folders.remembered, "/sets/set");
  folders.begin({ folder: "/last" }).succeed("/last");
  folders.begin({ folder: "" }).succeed("Selected files", { isPath: false });
  assert.equal(folders.wanted, "Selected files");
  assert.equal(folders.remembered, "/last");
  folders.begin({ folder: "" }).succeed("/images");
  assert.equal(folders.remembered, "/images");
});

test("a folder that stands in for the remembered one does not take its place, also when it is read again", () => {
  const folders = createFolderChoice({ rememberedFolder: "/last" });
  folders.begin({ folder: "/last" }).fail();
  folders.begin({ folder: "", standsIn: true }).succeed("images", { path: "/program/images" });
  assert.equal(folders.wanted, "images");
  assert.equal(folders.remembered, "/last");

  // By Refresh, also twice and after a failure.
  folders.begin().succeed("images", { path: "/program/images" });
  assert.equal(folders.remembered, "/last");
  folders.begin().fail();
  folders.begin().succeed("images", { path: "/program/images" });
  assert.equal(folders.remembered, "/last");
});

test("a choice of the user ends the standing in once its folder has been read", () => {
  const folders = createFolderChoice({ rememberedFolder: "/last" });
  folders.begin({ folder: "/last" }).fail();
  folders.begin({ folder: "", standsIn: true }).succeed("images");

  folders.begin({ folder: "/mistyped" }).fail();
  assert.equal(folders.wanted, "images");
  assert.equal(folders.remembered, "/last");
  folders.begin().succeed("images");
  assert.equal(folders.remembered, "/last");

  folders.begin({ folder: "/typed" }).succeed("/typed");
  assert.equal(folders.remembered, "/typed");
  folders.begin().succeed("/typed");
  // The same folder that stood in before, now chosen by the user.
  folders.begin({ folder: "images" }).succeed("images");
  assert.equal(folders.remembered, "images");
});

test("what is read without a choice after every folder has failed is no choice either", () => {
  const folders = createFolderChoice({ rememberedFolder: "/last" });
  folders.begin({ folder: "/last" }).fail();
  folders.begin({ folder: "", standsIn: true }).fail();
  folders.begin().succeed("images");
  assert.equal(folders.remembered, "/last");

  // Where nothing is remembered there is nothing to stand in for.
  const fresh = createFolderChoice();
  fresh.begin({ folder: "" }).fail();
  fresh.begin().succeed("images");
  assert.equal(fresh.remembered, "images");
});

// What a page finds in the record of the session when it opens: the folder and whether it was read.
const reopen = ({ remembered, isRememberedUnread }) => (
  createFolderChoice({ rememberedFolder: remembered, isRememberedUnread })
);
const readAtStart = (folders) => folders.begin({ folder: folders.remembered, atStart: true });
const stateOf = ({ remembered, isRememberedUnread }) => ({ remembered, isRememberedUnread });
const READ = { remembered: "/last", isRememberedUnread: false };
const UNREAD = { remembered: "/last", isRememberedUnread: true };

test("the start tells that the remembered folder cannot be read any more", () => {
  const folders = createFolderChoice({ rememberedFolder: "/last" });
  assert.deepEqual(stateOf(folders), READ);
  assert.equal(readAtStart(folders).fail({ isRefused: true }), true);
  assert.deepEqual(stateOf(folders), UNREAD);
});

test("the start is silent as long as the remembered folder stays away, and tells when it goes again", () => {
  const second = reopen(UNREAD);
  assert.equal(readAtStart(second).fail({ isRefused: true }), false);
  assert.deepEqual(stateOf(second), UNREAD);

  const third = reopen(second);
  readAtStart(third).succeed("/last");
  assert.deepEqual(stateOf(third), READ);

  const fourth = reopen(third);
  assert.equal(readAtStart(fourth).fail({ isRefused: true }), true);
  assert.deepEqual(stateOf(fourth), UNREAD);
});

test("a failure is always told to the user who has asked for the folder", () => {
  const folders = reopen(UNREAD);
  assert.equal(folders.begin({ folder: "/last" }).fail({ isRefused: true }), true);
  assert.deepEqual(stateOf(folders), UNREAD);
  assert.equal(folders.begin({ folder: "/last", fromLink: true }).fail({ isRefused: true }), true);
  assert.equal(folders.begin({ folder: "/mistyped" }).fail({ isRefused: true }), true);
  assert.deepEqual(stateOf(folders), UNREAD);

  // Refresh while the page still reads the folder that it begins with.
  readAtStart(folders);
  const again = folders.begin();
  assert.equal(again.folder, "/last");
  assert.equal(again.fail({ isRefused: true }), true);
  // And after that.
  assert.equal(folders.begin().fail({ isRefused: true }), true);
  assert.deepEqual(stateOf(folders), UNREAD);
});

test("Refresh finds out that the remembered folder is gone", () => {
  const folders = createOpened("/last");
  assert.equal(folders.begin().fail({ isRefused: true }), true);
  assert.deepEqual(stateOf(folders), UNREAD);
  folders.begin().succeed("/last");
  assert.deepEqual(stateOf(folders), READ);
});

test("a failure in which nobody has answered says nothing of the remembered folder", () => {
  for (const state of [READ, UNREAD]) {
    const folders = reopen(state);
    assert.equal(readAtStart(folders).fail(), true);
    assert.deepEqual(stateOf(folders), state);
    assert.equal(folders.begin({ folder: "/last" }).fail(), true);
    assert.deepEqual(stateOf(folders), state);
  }
});

test("where no folder is remembered, the start tells every failure", () => {
  const folders = createFolderChoice();
  for (let start = 0; start < 2; start += 1) {
    assert.equal(readAtStart(folders).fail({ isRefused: true }), true);
    assert.deepEqual(stateOf(folders), { remembered: "", isRememberedUnread: false });
  }
});

test("only a folder that the user has chosen changes what is known of the remembered one", () => {
  for (const state of [READ, UNREAD]) {
    const folders = reopen(state);
    assert.equal(folders.begin({ folder: "", standsIn: true }).fail({ isRefused: true }), true);
    assert.deepEqual(stateOf(folders), state);
    folders.begin({ folder: "", standsIn: true }).succeed("images");
    assert.deepEqual(stateOf(folders), state);
    folders.begin().succeed("images");
    assert.equal(folders.begin().fail({ isRefused: true }), true);
    assert.deepEqual(stateOf(folders), state);
    folders.begin({ folder: "" }).succeed("Lesson", { isPath: false });
    assert.deepEqual(stateOf(folders), state);

    folders.begin({ folder: "/typed" }).succeed("/typed");
    assert.deepEqual(stateOf(folders), { remembered: "/typed", isRememberedUnread: false });
  }
});

test("a folder that is read again is not another folder", () => {
  const folders = createFolderChoice();
  // Nothing has been read yet: the folder that the page begins with is another one than none.
  const first = folders.begin({ folder: "" });
  assert.equal(folders.isReadingAnother, true);
  first.succeed("images", { path: "/program/images" });
  assert.equal(folders.isReadingAnother, false);

  // After a crop and by Refresh.
  const again = folders.begin();
  assert.deepEqual([folders.isReading, folders.isReadingAnother], [true, false]);
  again.succeed("images", { path: "/program/images" });
  // Asked for by the name it is known under.
  folders.begin({ folder: "images" });
  assert.equal(folders.isReadingAnother, false);

  const other = folders.begin({ folder: "/elsewhere" });
  assert.deepEqual([folders.isReading, folders.isReadingAnother], [true, true]);
  other.fail();
  assert.deepEqual([folders.isReading, folders.isReadingAnother], [false, false]);
  folders.begin();
  assert.equal(folders.isReadingAnother, false);

  // A folder that never opened leaves nothing to read again.
  const never = createFolderChoice();
  never.begin({ folder: "/typed" }).fail();
  never.begin();
  assert.equal(never.isReadingAnother, true);
});

