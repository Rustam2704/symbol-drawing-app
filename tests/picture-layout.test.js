import assert from "node:assert/strict";
import test from "node:test";

import { createPictureLayout, layOutPicture } from "../modules/picture-layout.js";

const UPRIGHT = { width: 600, height: 1000 };
const LYING = { width: 1000, height: 600 };

const makeItem = (name) => ({ name, folder: "/pictures", version: "v1", mtime: 1, size: 10 });
const makePicture = (name, page = 1) => ({ item: makeItem(name), page, width: 600, height: 800 });

function createPad() {
  const layout = createPictureLayout();
  const pad = { strokes: [], visibleArea: UPRIGHT, picture: null, zoom: 1 };
  const change = (changes) => layout.update({ ...Object.assign(pad, changes) });
  return {
    layout,
    change,
    finishStroke(stroke = {}) {
      layout.rememberFit(stroke, pad.picture);
      return change({ strokes: [...pad.strokes, stroke], isDrawing: false });
    },
    open(picture, placed = {}) {
      pad.picture = picture;
      return layout.update({ ...pad, placed: { offsetX: 0, offsetY: 0, ...placed } });
    },
  };
}

test("the fit is that of the strokes or, without any, the visible area", () => {
  const inputs = {
    visibleArea: LYING,
    picture: { width: 600, height: 800 },
    zoom: 2,
    former: { scale: 2, offsetX: 40, offsetY: -20 },
  };
  assert.deepEqual(layOutPicture({ ...inputs, drawnFit: UPRIGHT }), {
    fit: UPRIGHT, scale: 2, offsetX: 40, offsetY: -20,
  });
  assert.deepEqual(layOutPicture({ ...inputs, drawnFit: null }), {
    fit: LYING, scale: 1.5, offsetX: 30, offsetY: -15,
  });
});

test("the picture is fitted anew when the pad becomes empty, and lies as before when the strokes return", () => {
  const { layout, change, finishStroke, open } = createPad();
  const stroke = {};
  open(makePicture("a.png"));
  layout.move(40, 80);
  const drawnOn = layout.current;
  assert.equal(finishStroke(stroke), false);

  assert.equal(change({ visibleArea: LYING }), false, "the window was turned under the strokes");
  assert.deepEqual(layout.current, drawnOn);

  assert.equal(change({ strokes: [] }), true, "the strokes were deleted");
  assert.deepEqual(layout.current, { fit: LYING, scale: 0.75, offsetX: 30, offsetY: 60 });

  assert.equal(change({ strokes: [stroke] }), true, "the deletion was undone");
  assert.deepEqual(layout.current, drawnOn);

  change({ strokes: [] });
  finishStroke();
  assert.deepEqual(layout.current.fit, LYING, "a new drawing has nothing to do with the deleted one");
});

test("the same file read again is the same picture for the strokes", () => {
  const { layout, change, finishStroke, open } = createPad();
  const stroke = {};
  open(makePicture("a.png"));
  finishStroke(stroke);
  change({ strokes: [], visibleArea: LYING });
  open(makePicture("a.png"));
  assert.deepEqual(layout.current.fit, LYING);
  change({ strokes: [stroke] });
  assert.deepEqual(layout.current.fit, UPRIGHT);
  open(makePicture("a.png"));
  assert.deepEqual(layout.current.fit, UPRIGHT);
});

test("another file or page under the strokes follows the window, the former one gets its fit back", () => {
  const { layout, change, finishStroke, open } = createPad();
  open(makePicture("a.pdf", 1));
  finishStroke();
  for (const other of [makePicture("a.pdf", 2), makePicture("b.pdf", 1)]) {
    change({ visibleArea: UPRIGHT });
    open(other);
    assert.deepEqual(layout.current.fit, UPRIGHT);
    assert.equal(change({ visibleArea: LYING }), true);
    assert.deepEqual(layout.current.fit, LYING);
    open(other);
    assert.deepEqual(layout.current.fit, LYING);
  }
  open(makePicture("a.pdf", 1));
  assert.deepEqual(layout.current.fit, UPRIGHT);
});

test("every picture that was drawn on keeps its own fit as long as its strokes are on the pad", () => {
  const { layout, change, finishStroke, open } = createPad();
  const [onFirst, onSecond] = [{}, {}];
  const [first, second] = [makePicture("a.png"), makePicture("b.png")];
  open(first);
  finishStroke(onFirst);
  change({ visibleArea: LYING });
  open(second);
  finishStroke(onSecond);
  change({ visibleArea: UPRIGHT });
  assert.deepEqual(layout.current.fit, LYING);
  open(first);
  assert.deepEqual(layout.current.fit, UPRIGHT);
  open(second);
  assert.deepEqual(layout.current.fit, LYING);
  assert.equal(layout.isDrawnOn([onFirst, onSecond], second), true);

  change({ strokes: [onFirst] });
  assert.deepEqual(layout.current.fit, UPRIGHT);
  assert.equal(layout.isDrawnOn([onFirst], second), false);
});

test("a stroke begun before the pad has followed the window belongs to the fit that is shown", () => {
  const { layout, change, finishStroke, open } = createPad();
  open(makePicture("a.png"));
  assert.equal(change({ isDrawing: true, visibleArea: LYING }), false);
  assert.equal(change({ isDrawing: false }), true, "the stroke was taken back");
  assert.deepEqual(layout.current.fit, LYING);

  change({ isDrawing: true, visibleArea: UPRIGHT });
  finishStroke();
  assert.deepEqual(layout.current.fit, LYING);
});

test("a stored picture returns under its strokes, and on an empty pad to the same place of the present window", () => {
  const stored = { fit: UPRIGHT, offsetX: 40, offsetY: 80 };
  const withStrokes = createPad();
  const stroke = {};
  const picture = makePicture("a.png");
  withStrokes.layout.rememberFit(stroke, picture, UPRIGHT);
  withStrokes.change({ strokes: [stroke], picture, visibleArea: LYING, placed: stored });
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
