import assert from "node:assert/strict";
import test from "node:test";

import { createPictureLayout } from "../modules/picture-layout.js";

const UPRIGHT = { width: 600, height: 1000 };
const LYING = { width: 1000, height: 600 };
const AREA = { x: 100, y: 200, width: 300, height: 400 };

const makeItem = (name, version = "v1") => ({ name, folder: "/pictures", version, mtime: 1, size: 10 });
const makePicture = (name, page = 1, version = "v1") => ({
  item: makeItem(name, version), page, width: 600, height: 800,
});

// The pad reports its events to the layout the way the program does.
function createPad({ strokes = [], visibleArea = UPRIGHT, zoom = 1, layout = createPictureLayout() } = {}) {
  const pad = { strokes, visibleArea };
  return {
    layout,
    // The strokes or the window are other ones now.
    change(changes) {
      Object.assign(pad, changes);
      return layout.follow({ ...pad, ...changes });
    },
    finishStroke(stroke = {}) {
      layout.hold(stroke);
      pad.strokes = [...pad.strokes, stroke];
      return layout.follow(pad);
    },
    open(picture, stored) {
      layout.show(picture, { ...pad, zoom: layout.current?.zoom ?? zoom, stored });
    },
  };
}

const placeOf = ({ current: { scale, ...place } }) => place;

test("the picture is fitted anew when the pad becomes empty, and lies as before when the strokes return", () => {
  const { layout, change, finishStroke, open } = createPad();
  const stroke = {};
  open(makePicture("a.png"));
  layout.move(40, 80);
  const drawnOn = layout.current;
  assert.deepEqual(drawnOn, { crop: null, fit: UPRIGHT, zoom: 1, scale: 1, offsetX: 40, offsetY: 80 });
  assert.equal(finishStroke(stroke), false);

  assert.equal(change({ visibleArea: LYING }), false, "the window was turned under the strokes");
  assert.deepEqual(layout.current, drawnOn);

  assert.equal(change({ strokes: [] }), true, "the strokes were deleted");
  assert.deepEqual(layout.current, { crop: null, fit: LYING, zoom: 1, scale: 0.75, offsetX: 30, offsetY: 60 });

  assert.equal(change({ strokes: [stroke] }), true, "the deletion was undone");
  assert.deepEqual(layout.current, drawnOn);

  change({ strokes: [] });
  finishStroke();
  assert.deepEqual(layout.current.fit, LYING, "a new drawing has nothing to do with the deleted one");
});

test("what the user does to a picture that was drawn on is there again when the picture is", () => {
  const { layout, change, finishStroke, open } = createPad();
  const picture = makePicture("a.pdf", 1);
  open(picture);
  layout.setCrop(AREA);
  layout.move(40, 80);
  finishStroke();
  const drawnOn = placeOf(layout);
  assert.deepEqual(drawnOn, { crop: AREA, fit: UPRIGHT, zoom: 1, offsetX: 40, offsetY: 80 });

  for (const other of [picture, makePicture("a.pdf", 2), makePicture("b.png")]) {
    open(other);
    if (other !== picture) {
      assert.deepEqual(placeOf(layout), { crop: null, fit: UPRIGHT, zoom: 1, offsetX: 0, offsetY: 0 });
    }
    open(makePicture("a.pdf", 1));
    assert.deepEqual(placeOf(layout), drawnOn);
  }

  assert.equal(layout.move(1, 2), true);
  assert.equal(layout.setZoom(2), true);
  const changed = placeOf(layout);
  assert.deepEqual(changed, { ...drawnOn, zoom: 2, offsetX: 82, offsetY: 164 });
  open(makePicture("b.png"));
  layout.setZoom(0.5);
  change({ visibleArea: LYING });
  open(picture);
  assert.deepEqual(placeOf(layout), changed);

  assert.equal(layout.setCrop(null), true);
  open(makePicture("b.png"));
  open(picture);
  assert.deepEqual(placeOf(layout), { crop: null, fit: UPRIGHT, zoom: 2, offsetX: 0, offsetY: 0 });
});

test("a picture that was not drawn on is put back in the middle when it is opened again", () => {
  const { layout, change, open } = createPad();
  const middle = { crop: null, fit: UPRIGHT, zoom: 2, offsetX: 0, offsetY: 0 };
  open(makePicture("a.png"));
  layout.setZoom(2);
  // On an empty pad, and with strokes that belong to no picture.
  for (const strokes of [[], [{}]]) {
    change({ strokes });
    layout.setCrop(AREA);
    layout.move(40, 80);
    open(makePicture("a.png"));
    assert.deepEqual(placeOf(layout), middle);
    assert.deepEqual(layout.list(strokes), []);
  }
});

test("the memory goes with the strokes and returns with them, whatever was done meanwhile", () => {
  const { layout, change, finishStroke, open } = createPad();
  const [first, second] = [{}, {}];
  open(makePicture("a.png"));
  layout.setCrop(AREA);
  finishStroke(first);
  layout.move(40, 80);
  finishStroke(second);
  const drawnOn = placeOf(layout);

  change({ strokes: [] });
  open(makePicture("a.png"));
  assert.deepEqual(placeOf(layout), { crop: null, fit: UPRIGHT, zoom: 1, offsetX: 0, offsetY: 0 });
  layout.setZoom(2);
  layout.move(-7, 0);

  assert.equal(change({ strokes: [first, second] }), true, "the deletion was undone");
  assert.deepEqual(placeOf(layout), drawnOn);
  change({ strokes: [first] });
  assert.deepEqual(placeOf(layout), drawnOn, "one of the strokes over the picture is enough");
  change({ strokes: [] });
  layout.move(5, 5);
  open(makePicture("a.png"));
  assert.equal(layout.current.offsetX, 0, "undone down to nothing");
});

test("another file or page under the strokes follows the window", () => {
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

test("every picture that was drawn on keeps its own place as long as its strokes are on the pad", () => {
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
  assert.deepEqual(
    layout.list([onFirst, onSecond]).map(({ item, strokes }) => [item.name, strokes]),
    [["a.png", [onFirst]], ["b.png", [onSecond]]],
  );

  change({ strokes: [onFirst] });
  assert.deepEqual(layout.current.fit, UPRIGHT);
  assert.deepEqual(layout.list([onFirst]).map(({ item }) => item.name), ["a.png"]);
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

test("on an empty pad a stored picture returns to the same place of the present window", () => {
  const { layout, open } = createPad({ visibleArea: LYING, zoom: 3 });
  open(makePicture("a.png"), { crop: AREA, fit: UPRIGHT, zoom: 1, offsetX: 40, offsetY: 80 });
  assert.deepEqual(layout.current, { crop: AREA, fit: LYING, zoom: 1, scale: 1.5, offsetX: 30, offsetY: 60 });
});

test("a restored drawing has the places of all its pictures, but not of a file that was changed", () => {
  const before = createPad();
  const strokes = [{}, {}, {}];
  for (const [index, name] of ["a.png", "b.png", "a.png"].entries()) {
    before.open(makePicture(name));
    before.layout.setCrop(AREA);
    before.layout.move(10 * (index + 1), 0);
    before.finishStroke(strokes[index]);
  }
  const grounds = before.layout.list(strokes);
  assert.deepEqual(grounds.map(({ place }) => place.offsetX), [30, 20]);

  const { layout, change, open } = createPad({ strokes, visibleArea: LYING });
  layout.restore(grounds);
  open(makePicture("b.png"), { crop: null, fit: LYING, zoom: 1, offsetX: 1, offsetY: 1 });
  assert.deepEqual(placeOf(layout), grounds[1].place);
  open(makePicture("a.png", 1, "v2"));
  assert.deepEqual(placeOf(layout), { crop: null, fit: LYING, zoom: 1, offsetX: 0, offsetY: 0 });
  open(makePicture("a.png"));
  assert.deepEqual(placeOf(layout), grounds[0].place);
  change({ strokes: [strokes[0]] });
  assert.deepEqual(layout.list([strokes[0]]).length, 1);
});

test("an earlier record that tells less of the file belongs to the file it names", () => {
  const place = { crop: AREA, fit: UPRIGHT, zoom: 1, offsetX: 40, offsetY: 80 };
  const open = (version, picture) => {
    const strokes = [{}];
    const pad = createPad({ strokes });
    pad.layout.restore([{ item: { name: "a.png", folder: "/pictures", version }, page: 1, place, strokes }]);
    pad.open(picture);
    return pad;
  };
  assert.deepEqual(placeOf(open("v1", makePicture("a.png")).layout), place);
  assert.equal(open("v2", makePicture("a.png")).layout.current.offsetX, 0);
  assert.equal(open(null, makePicture("b.png")).layout.current.offsetX, 0);

  const unversioned = open(null, makePicture("a.png"));
  assert.deepEqual(placeOf(unversioned.layout), place);
  // From here on the file is known.
  unversioned.open(makePicture("a.png", 1, "v2"));
  assert.equal(unversioned.layout.current.offsetX, 0);
});

test("an earlier record that holds the full path of the folder belongs to the file there", () => {
  const place = { crop: AREA, fit: UPRIGHT, zoom: 1, offsetX: 40, offsetY: 80 };
  const live = makePicture("a.png");
  live.item = { ...live.item, folder: "images", folderPath: "/program/images" };
  const open = (folder) => {
    const strokes = [{}];
    const pad = createPad({ strokes });
    pad.layout.restore([{ item: { ...makeItem("a.png"), folder }, page: 1, place, strokes }]);
    pad.open(live);
    return pad.layout.list(strokes)[0].item.folder === "images" ? placeOf(pad.layout) : null;
  };
  assert.deepEqual(open("/program/images"), place, "from here on the folder has its name");
  assert.deepEqual(open("images"), place);
  assert.equal(open("/other/images"), null);
});

test("the moved picture keeps its middle when its size changes", () => {
  const { layout, open } = createPad();
  open(makePicture("a.png"));
  layout.move(10, -30);
  assert.equal(layout.setZoom(2), true);
  assert.deepEqual(layout.current, { crop: null, fit: UPRIGHT, zoom: 2, scale: 2, offsetX: 20, offsetY: -60 });
  assert.equal(layout.setZoom(2), false);
});

test("a pad without a picture has no place, and a stroke there belongs to none", () => {
  const { layout, change, finishStroke, open } = createPad();
  const [without, over] = [{}, {}];
  const isUntouched = () => {
    assert.equal(layout.current, null);
    assert.equal(change({ visibleArea: LYING }), false);
    assert.equal(layout.move(1, 1), false);
    assert.equal(layout.setZoom(3), false);
  };
  isUntouched();
  finishStroke(without);
  assert.deepEqual(layout.list([without]), []);

  open(makePicture("a.png"));
  finishStroke(over);
  layout.clear();
  isUntouched();
  assert.equal(layout.list([without, over])[0].place.offsetX, 0);
});

test("a file that differs only in its time or only in its size has another ground", () => {
  const { layout, finishStroke, open } = createPad();
  const picture = makePicture("a.png");
  open(picture);
  layout.move(40, 80);
  finishStroke();
  for (const change of [{ mtime: 2 }, { size: 11 }]) {
    open({ ...picture, item: { ...picture.item, ...change } });
    assert.equal(layout.current.offsetX, 0, JSON.stringify(change));
  }
});

test("a move along one axis or another area of the same size lies differently", () => {
  const { layout, open } = createPad();
  open(makePicture("a.png"));
  assert.equal(layout.move(5, 0), true);
  assert.equal(layout.move(0, 5), true);
  layout.setCrop(AREA);
  assert.equal(layout.setCrop({ ...AREA, x: 0 }), true);
});

test("the restored strokes over one picture still share its place", () => {
  const before = createPad();
  const [first, second] = [{}, {}];
  before.open(makePicture("a.png"));
  before.finishStroke(first);
  before.finishStroke(second);

  const { layout, change, open } = createPad({ strokes: [first, second] });
  layout.restore(before.layout.list([first, second]));
  open(makePicture("a.png"));
  layout.move(40, 80);
  change({ strokes: [second] });
  assert.deepEqual([layout.current.offsetX, layout.current.offsetY], [40, 80]);
  assert.equal(layout.list([first, second]).length, 1);
});

test("a picture that nobody has touched since its place was read is recorded as it was read", () => {
  const stored = { crop: AREA, fit: UPRIGHT, zoom: 1, offsetX: 40, offsetY: 80 };
  const { layout, change, open } = createPad({ visibleArea: LYING, zoom: 3 });
  open(makePicture("a.png"), stored);
  assert.deepEqual(layout.record, stored);

  // Another window: the picture lies anew, its record stays.
  change({ visibleArea: { width: 500, height: 700 } });
  change({ visibleArea: UPRIGHT });
  assert.deepEqual(layout.record, stored);
  assert.equal(layout.current.fit, UPRIGHT);

  // What changes nothing leaves it, too.
  assert.equal(layout.move(0, 0), false);
  assert.equal(layout.setZoom(1), false);
  assert.deepEqual(layout.record, stored);
});

test("what the user does to a picture goes into its record", () => {
  const stored = { crop: null, fit: UPRIGHT, zoom: 1, offsetX: 40, offsetY: 80 };
  const acts = [
    ({ layout }) => layout.move(5, 0),
    ({ layout }) => layout.setZoom(2),
    ({ layout }) => layout.setCrop(AREA),
    ({ finishStroke }) => finishStroke(),
  ];
  for (const act of acts) {
    const pad = createPad({ visibleArea: LYING });
    pad.open(makePicture("a.png"), stored);
    act(pad);
    assert.deepEqual(pad.layout.record, placeOf(pad.layout));
    assert.equal(pad.layout.record.fit, LYING);
  }
});

test("a record follows the picture that is on the pad", () => {
  const { layout, open } = createPad({ visibleArea: LYING });
  assert.equal(layout.record, null);
  // A record of an earlier time tells no fit: it gets the window in which it was read.
  open(makePicture("a.png"), { crop: null, fit: null, zoom: 2, offsetX: 40, offsetY: 80 });
  assert.deepEqual(layout.record, { crop: null, fit: LYING, zoom: 2, offsetX: 40, offsetY: 80 });
  // Another picture, opened by the user: nothing was read for it.
  open(makePicture("b.png"));
  assert.deepEqual(layout.record, { crop: null, fit: LYING, zoom: 2, offsetX: 0, offsetY: 0 });
  assert.deepEqual(layout.record, placeOf(layout));
  layout.clear();
  assert.equal(layout.record, null);
});

test("a change that is taken back leaves the picture and its record as they were, to the last digit", () => {
  const stored = { crop: AREA, fit: UPRIGHT, zoom: 1.7, offsetX: 41.3, offsetY: -80.9 };
  const { layout, open } = createPad({ visibleArea: { width: 913, height: 577 } });
  open(makePicture("a.png"), stored);
  const before = layout.current;

  layout.beginChange();
  assert.equal(layout.setZoom(2.3), true);
  assert.equal(layout.setZoom(0.31), true);
  // Back at the same scale step by step, the picture lies only nearly as before.
  layout.setZoom(1.7);
  assert.notDeepEqual(layout.record, stored);

  assert.equal(layout.cancelChange(), true);
  assert.deepEqual(layout.current, before);
  assert.deepEqual(layout.record, stored);

  // One finger of two was taken away and the other one went on: it goes back to the same place.
  layout.setZoom(3);
  assert.equal(layout.cancelChange(), true);
  assert.deepEqual(layout.current, before);
  assert.deepEqual(layout.record, stored);
});

test("a change over strokes is taken back for them, too", () => {
  const { layout, change, finishStroke, open } = createPad();
  const stroke = {};
  open(makePicture("a.png"));
  layout.move(13.7, 0);
  finishStroke(stroke);
  const before = layout.current;

  layout.beginChange();
  layout.setZoom(2.9);
  assert.equal(layout.cancelChange(), true);
  assert.deepEqual(layout.current, before);
  // The strokes have the place back as well: it returns with them.
  change({ strokes: [] });
  change({ strokes: [stroke] });
  assert.deepEqual(layout.current, before);
  assert.deepEqual(layout.list([stroke])[0].place, placeOf(layout));
});

test("the window may change while a change is under way", () => {
  const { layout, change, open } = createPad({ visibleArea: LYING });
  open(makePicture("a.png"));
  const zoom = layout.current.zoom;
  layout.beginChange();
  layout.setZoom(4);
  change({ visibleArea: UPRIGHT });
  assert.equal(layout.cancelChange(), true);
  // A picture without strokes lies in the present window.
  assert.equal(layout.current.fit, UPRIGHT);
  assert.equal(layout.current.zoom, zoom);
});

test("nothing is taken back when the place of the beginning is not there to go back to", () => {
  const { layout, change, finishStroke, open } = createPad({ visibleArea: LYING });
  // No change was begun.
  open(makePicture("a.png"));
  assert.equal(layout.cancelChange(), false);

  // Another picture came meanwhile, with a place of its own: the change goes back to that.
  const kept = { crop: AREA, fit: LYING, zoom: 2.5, offsetX: 7.5, offsetY: -3.25 };
  layout.beginChange();
  layout.setZoom(3);
  open(makePicture("b.png"), kept);
  const arrived = layout.current;
  layout.setZoom(5);
  assert.notDeepEqual(layout.record, kept);
  assert.equal(layout.cancelChange(), true);
  assert.deepEqual(layout.current, arrived);
  assert.deepEqual(layout.record, kept);
  assert.equal(layout.current.zoom, 2.5);

  // The strokes over the picture came back meanwhile (an undone deletion): the place is theirs.
  const stroke = {};
  layout.move(50, 0);
  finishStroke(stroke);
  const underStrokes = layout.current;
  change({ strokes: [] });
  layout.setZoom(0.6);
  layout.beginChange();
  layout.setZoom(0.7);
  change({ strokes: [stroke] });
  assert.equal(layout.cancelChange(), false);
  assert.deepEqual(layout.current, underStrokes);
  assert.deepEqual(layout.list([stroke])[0].place, placeOf(layout));

  // The strokes went meanwhile, or the first one was drawn: the same.
  layout.beginChange();
  change({ strokes: [] });
  assert.equal(layout.cancelChange(), false);
  layout.beginChange();
  finishStroke();
  assert.equal(layout.cancelChange(), false);

  // The pad has no picture any more.
  layout.beginChange();
  layout.clear();
  assert.equal(layout.cancelChange(), false);
  assert.equal(layout.current, null);
});
