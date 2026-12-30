import assert from "node:assert/strict";
import test from "node:test";

import { getStorageWarning } from "../modules/storage-warning.js";

const TOO_LARGE = "This drawing is too large for the browser to keep:";

// What is said of a drawing with `strokes` strokes when the records hold `kept` of them.
function warn(outcome, strokes, kept) {
  const asked = [];
  const text = getStorageWarning(outcome, strokes, (after) => {
    asked.push(after);
    return kept;
  });
  return { text, asked };
}

test("where no storage has failed for want of room there is no warning and nothing is counted", () => {
  for (const [reload, nextOpening] of [["kept", "kept"], ["kept", "occupied"], ["unavailable", "unavailable"]]) {
    assert.deepEqual(warn({ reload, nextOpening }, 5, 1), { text: "", asked: [] });
  }
});

test("an earlier state is told with its count of strokes, a single one in the singular", () => {
  const warnings = [
    [{ reload: "failed", nextOpening: "failed" }, "reload", "after a reload"],
    [{ reload: "failed", nextOpening: "kept" }, "reload", "after a reload"],
    [{ reload: "kept", nextOpening: "failed" }, "nextOpening", "once this tab is closed"],
  ];
  for (const [outcome, record, when] of warnings) {
    for (const [kept, count] of [[1, "1 stroke"], [2, "2 strokes"], [21, "21 strokes"]]) {
      assert.deepEqual(warn(outcome, 30, kept), {
        text: `${TOO_LARGE} ${when} an earlier state of it will be there, with ${count} where there are 30 now.`,
        asked: [record],
      });
    }
  }
});

test("nothing is said to be left when the records hold no stroke", () => {
  assert.equal(
    warn({ reload: "failed", nextOpening: "failed" }, 5, 0).text,
    `${TOO_LARGE} after a reload nothing of it will be there.`,
  );
  assert.equal(
    warn({ reload: "kept", nextOpening: "failed" }, 5, 0).text,
    `${TOO_LARGE} once this tab is closed nothing of it will be there.`,
  );
});

test("as many strokes as now mean that something else is missing, also when it is one or none", () => {
  for (const strokes of [0, 1, 5]) {
    assert.equal(
      warn({ reload: "failed", nextOpening: "failed" }, strokes, strokes).text,
      `${TOO_LARGE} after a reload its last changes will be missing.`,
    );
    assert.equal(
      warn({ reload: "kept", nextOpening: "failed" }, strokes, strokes).text,
      `${TOO_LARGE} once this tab is closed its last changes will be missing.`,
    );
  }
});

test("a drawing that only the shared storage has taken stays until another tab draws", () => {
  assert.equal(
    warn({ reload: "failed", nextOpening: "kept" }, 5, 5).text,
    `${TOO_LARGE} after a reload it will be there only until another tab draws.`,
  );
  // The shared storage has the drawing of another tab: this one is not in it.
  assert.equal(
    warn({ reload: "failed", nextOpening: "occupied" }, 5, 5).text,
    `${TOO_LARGE} after a reload its last changes will be missing.`,
  );
});
