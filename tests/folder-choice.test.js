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

  const third = folders.begin({ folder: "/a" });
  assert.equal(second.signal.aborted, true);
  second.succeed("/b");
  second.fail();
  assert.equal(folders.wanted, "/a");
  assert.equal(folders.isReading, true);

  third.succeed("/a");
  assert.equal(folders.wanted, "/a");
  assert.equal(folders.isReading, false);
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
  folders.begin({ folder: "" }).succeed("Selected files", { isPath: false });
  assert.equal(folders.wanted, "Selected files");
  assert.equal(folders.remembered, "/last");
  folders.begin({ folder: "" }).succeed("/images");
  assert.equal(folders.remembered, "/images");
});
