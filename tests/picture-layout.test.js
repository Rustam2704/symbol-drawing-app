import assert from "node:assert/strict";
import test from "node:test";

import { createPictureLayout, layOutPicture } from "../modules/picture-layout.js";

const UPRIGHT = { width: 600, height: 1000 };
const LYING = { width: 1000, height: 600 };

const makeItem = (name) => ({ name, folder: "/pictures", version: "v1", mtime: 1, size: 10 });
const makePicture = (name, page = 1) => ({ item: makeItem(name), page, width: 600, height: 800 });

function createPad() {
  const layout = createPictureLayout();
  const pad = { firstStroke: null, visibleArea: UPRIGHT, picture: null, zoom: 1 };
  return {
    layout,
    change: (changes) => layout.update({ ...Object.assign(pad, changes) }),
    open(picture, placed = {}) {
      pad.picture = picture;
      return layout.update({ ...pad, placed: { offsetX: 0, offsetY: 0, ...placed } });
    },
  };
}

test("the fit follows from the strokes, their fit and the visible area", () => {
  const inputs = {
    visibleArea: LYING,
    picture: { width: 600, height: 800 },
    zoom: 2,
    former: { scale: 2, offsetX: 40, offsetY: -20 },
  };
  assert.deepEqual(layOutPicture({ ...inputs, hasStrokes: true, drawnFit: UPRIGHT }), {
    fit: UPRIGHT, scale: 2, offsetX: 40, offsetY: -20,
  });
  assert.deepEqual(layOutPicture({ ...inputs, hasStrokes: false, drawnFit: UPRIGHT }), {
    fit: LYING, scale: 1.5, offsetX: 30, offsetY: -15,
  });
});

test("the picture is fitted anew when the pad becomes empty, and lies as before when the strokes return", () => {
  const { layout, change, open } = createPad();
  const firstStroke = {};
  open(makePicture("a.png"));
  layout.move(40, 80);
  const drawnOn = layout.current;
  assert.equal(change({ firstStroke }), false);

  assert.equal(change({ visibleArea: LYING }), false, "the window was turned under the strokes");
  assert.deepEqual(layout.current, drawnOn);

  assert.equal(change({ firstStroke: null }), true, "the strokes were deleted");
  assert.deepEqual(layout.current, { fit: LYING, scale: 0.75, offsetX: 30, offsetY: 60 });

  assert.equal(change({ firstStroke }), true, "the deletion was undone");
  assert.deepEqual(layout.current, drawnOn);
});

test("the same file read again is the same picture for the strokes", () => {
  const { layout, change, open } = createPad();
  const firstStroke = {};
  open(makePicture("a.png"));
  change({ firstStroke });
  change({ firstStroke: null, visibleArea: LYING });
  open(makePicture("a.png"));
  assert.deepEqual(layout.current.fit, LYING);
  change({ firstStroke });
  assert.deepEqual(layout.current.fit, UPRIGHT);
  open(makePicture("a.png"));
  assert.deepEqual(layout.current.fit, UPRIGHT);
});

test("another file or page under the strokes takes the visible area, the former one gets its fit back", () => {
  const { layout, change, open } = createPad();
  open(makePicture("a.pdf", 1));
  change({ firstStroke: {} });
  change({ visibleArea: LYING });
  open(makePicture("a.pdf", 2));
  assert.deepEqual(layout.current.fit, LYING);
  open(makePicture("b.pdf", 1));
  assert.deepEqual(layout.current.fit, LYING);
  change({ visibleArea: UPRIGHT });
  assert.deepEqual(layout.current.fit, LYING);
  change({ visibleArea: LYING });
  open(makePicture("a.pdf", 1));
  assert.deepEqual(layout.current.fit, UPRIGHT);
});

test("a stroke begun before the pad has followed the window belongs to the fit that is shown", () => {
  const { layout, change, open } = createPad();
  open(makePicture("a.png"));
  change({ firstStroke: {}, visibleArea: LYING });
  assert.deepEqual(layout.current.fit, UPRIGHT);
});

test("a stored picture returns under its strokes, and on an empty pad to the same place of the present window", () => {
  const stored = { fit: UPRIGHT, offsetX: 40, offsetY: 80 };
  const withStrokes = createPad();
  const firstStroke = {};
  const picture = makePicture("a.png");
  withStrokes.layout.rememberFit(firstStroke, picture, UPRIGHT);
  withStrokes.change({ firstStroke, picture, visibleArea: LYING, placed: stored });
  assert.deepEqual(withStrokes.layout.current, { ...stored, scale: 1 });

  const empty = createPad();
  empty.change({ picture, visibleArea: LYING, placed: stored });
  assert.deepEqual(empty.layout.current, { fit: LYING, scale: 0.75, offsetX: 30, offsetY: 60 });
});

test("the moved picture keeps its middle when its size changes", () => {
  const { layout, change, open } = createPad();
  open(makePicture("a.png"));
  layout.move(10, -30);
  assert.equal(change({ zoom: 2 }), true);
  assert.deepEqual(layout.current, { fit: UPRIGHT, scale: 2, offsetX: 20, offsetY: -60 });
});
