import assert from "node:assert/strict";
import test from "node:test";

import { createDeleteEffectController } from "../modules/delete-effect-controller.js";
import { DELETE_VIDEO_FORWARD_FRAMES } from "../modules/delete-trajectory-renderer.js";

function createHarness({ status = "ready", effectType } = {}) {
  let frameCallback;
  // Frames asked for and not cancelled: "step" and "run" play only these.
  const pending = new Map();
  let time = 0;
  let frameRequests = 0;
  let currentNode = { id: 1, strokes: [] };
  let strokes = [];
  let strokeDraws = 0;
  let finishCalls = 0;
  const draws = [];
  const buffers = new Map();
  const renderer = {
    clear() {},
    drawEffects(commands) {
      draws.push(commands.map((command) => ({ ...command })));
      return true;
    },
    getStatus() { return status; },
    removeEffect(id) { buffers.delete(id); },
    setEffectParticles(id, particles) { buffers.set(id, particles); },
  };
  const controller = createDeleteEffectController({
    effectType,
    cancelFrame: (id) => pending.delete(id),
    drawStrokes() { strokeDraws += 1; },
    getCurrentHistoryNode: () => currentNode,
    onFinish() { finishCalls += 1; },
    renderer,
    requestFrame(callback) {
      frameCallback = callback;
      frameRequests += 1;
      pending.set(frameRequests, callback);
      return frameRequests;
    },
    setStrokes(value) { strokes = value; },
  });
  function step(milliseconds = 17) {
    const [entry] = pending;
    if (!entry) return false;
    pending.delete(entry[0]);
    time += milliseconds;
    entry[1](time);
    return true;
  }
  function run(milliseconds) {
    for (let count = 0; count < 500 && step(milliseconds); count += 1);
  }
  return {
    step,
    run,
    buffers,
    controller,
    draws,
    get frameCallback() { return frameCallback; },
    get frameRequests() { return frameRequests; },
    get finishCalls() { return finishCalls; },
    get strokeDraws() { return strokeDraws; },
    get strokes() { return strokes; },
    set currentNode(node) { currentNode = node; },
    set status(value) { status = value; },
  };
}

const particles = () => ({
  count: 2,
  positions: new Uint16Array([1, 1, 2, 2]),
  colors: new Uint8Array(8),
  trajectories: new Uint8Array(2),
});

test("reverse playback uses every second recorded frame", () => {
  const harness = createHarness();
  const deleteNode = { id: 2, kind: "delete" };
  const targetNode = { id: 1, strokes: [{ points: [{ x: 5, y: 5 }] }] };
  harness.currentNode = targetNode;

  assert.equal(harness.controller.start(deleteNode, particles()), true);
  harness.frameCallback(0);
  harness.frameCallback(17);
  assert.equal(harness.draws.at(-1)[0].frame, 1);

  assert.equal(harness.controller.undo(deleteNode, targetNode), true);
  harness.frameCallback(34);
  harness.frameCallback(51);
  assert.equal(harness.draws.at(-2)[0].frame, 0);
  assert.equal(harness.strokes[0].points[0].x, 5);
  assert.equal(harness.strokeDraws, 1);
  assert.equal(harness.controller.isActive(), false);
});

test("sequential deletes animate independently in one RAF loop", () => {
  const harness = createHarness();
  const first = { id: 2, kind: "delete" };
  const second = { id: 4, kind: "delete" };
  harness.controller.start(first, particles());
  harness.frameCallback(0);
  harness.frameCallback(34);
  harness.controller.start(second, particles());

  const simultaneous = harness.draws.at(-1);
  assert.equal(simultaneous.length, 2);
  assert.ok(simultaneous[0].frame > simultaneous[1].frame);

  harness.frameCallback(51);
  harness.frameCallback(68);
  const advanced = harness.draws.at(-1);
  assert.equal(advanced.length, 2);
  assert.ok(advanced[0].frame > advanced[1].frame);
});

test("Delete during Undo reverses the existing effect without rebuilding particles", () => {
  const harness = createHarness();
  const originalDelete = { id: 2, kind: "delete" };
  const targetNode = { id: 1, strokes: [{ points: [{ x: 3, y: 3 }] }] };
  const sourceParticles = particles();
  harness.currentNode = targetNode;
  harness.controller.start(originalDelete, sourceParticles);
  harness.frameCallback(0);
  harness.frameCallback(100);
  harness.controller.undo(originalDelete, targetNode);
  harness.frameCallback(117);
  harness.frameCallback(134);
  const reverseFrame = harness.draws.at(-1)[0].frame;

  assert.equal(harness.controller.canRestartDelete(targetNode.id), true);
  const replacementDelete = { id: 3, kind: "delete" };
  assert.equal(harness.controller.restartDelete(targetNode.id, replacementDelete), true);
  assert.equal(replacementDelete.deleteEffect.particles, sourceParticles);
  assert.equal(harness.draws.at(-1)[0].frame, reverseFrame);

  harness.frameCallback(151);
  harness.frameCallback(168);
  assert.ok(harness.draws.at(-1)[0].frame > reverseFrame);
  assert.equal(harness.buffers.size, 1);
});

test("a deletion while the animation files are loading is finished at once", () => {
  const harness = createHarness({ status: "loading" });
  const deleteNode = { id: 2, kind: "delete" };
  assert.equal(harness.controller.start(deleteNode, particles()), false);
  assert.equal(harness.controller.isActive(), false);
  assert.equal(harness.finishCalls, 1);
  assert.equal(harness.frameRequests, 0);
  assert.equal(harness.controller.undo(deleteNode, { id: 1, strokes: [] }), false);

  // Nothing of it appears when the files arrive; the next deletion is animated.
  harness.status = "ready";
  assert.equal(harness.buffers.size, 0);
  assert.deepEqual(harness.draws, []);
  assert.equal(harness.controller.start({ id: 4 }, particles()), true);
  harness.frameCallback(0);
  harness.frameCallback(17);
  assert.equal(harness.draws.at(-1).length, 1);
  assert.equal(harness.draws.at(-1)[0].frame, 1);
});

test("Undo after the graphics context was lost ends the effect at once", () => {
  const harness = createHarness();
  const deleteNode = { id: 2, kind: "delete" };
  harness.controller.start(deleteNode, particles());
  harness.status = "failed";
  assert.equal(harness.controller.undo(deleteNode, { id: 1, strokes: [] }), false);
  assert.equal(harness.controller.isActive(), false);
  assert.equal(harness.buffers.size, 0);
  assert.equal(harness.finishCalls, 1);
});

test("an interrupted reassembly gives the whole drawing back", () => {
  const interruptions = [
    (harness) => harness.controller.settleReassembly(),
    (harness) => {
      harness.status = "failed";
      harness.frameCallback(17);
    },
  ];
  for (const interrupt of interruptions) {
    const harness = createHarness();
    const deleteNode = { id: 2, kind: "delete" };
    const targetNode = { id: 1, strokes: [{ points: [{ x: 5, y: 5 }] }] };
    harness.currentNode = targetNode;
    harness.controller.start(deleteNode, particles());
    harness.controller.undo(deleteNode, targetNode);
    assert.deepEqual(harness.strokes, []);

    interrupt(harness);
    assert.deepEqual(harness.strokes, targetNode.strokes);
    // The next stroke is added to the drawing, not to the step in the history.
    assert.notEqual(harness.strokes, targetNode.strokes);
    assert.equal(harness.controller.isActive(), false);
    assert.equal(harness.buffers.size, 0);
  }
});

test("completed forward animation reaches the final stored frame", () => {
  const harness = createHarness();
  harness.controller.start({ id: 2 }, particles());
  harness.frameCallback(0);
  for (let timestamp = 17; timestamp <= 1_050 && harness.controller.isActive(); timestamp += 17) {
    harness.frameCallback(timestamp);
  }
  const renderedFrames = harness.draws.flat().map((command) => command.frame);
  assert.ok(renderedFrames.includes(DELETE_VIDEO_FORWARD_FRAMES - 1));
  assert.equal(harness.finishCalls, 1);
});

const target = { id: 1, strokes: [{ points: [] }] };
const deletion = (id = 2) => ({ id, kind: "delete" });

test("undo of a finished deletion runs by itself and gives the drawing back", () => {
  const harness = createHarness();
  const node = deletion();
  harness.controller.start(node, particles());
  harness.run();
  harness.controller.undo(node, target);
  harness.run();
  assert.deepEqual(harness.strokes, target.strokes);
});

test("frames that change nothing do not stop the animation", () => {
  const harness = createHarness();
  harness.controller.start(deletion(), particles());
  harness.run(4);
  assert.equal(harness.controller.isActive(), false);
});

test("the next deletion is animated after a reassembly was settled", () => {
  const harness = createHarness();
  const node = deletion();
  harness.controller.start(node, particles());
  harness.controller.undo(node, target);
  harness.controller.settleReassembly();
  harness.controller.start(deletion(3), particles());
  harness.run();
  assert.equal(harness.controller.isActive(), false);
});

test("a drawing does not come back onto another step of the history", () => {
  for (const interrupt of [
    (harness) => harness.run(),
    (harness) => { harness.status = "failed"; harness.step(); },
  ]) {
    const harness = createHarness();
    const node = deletion();
    harness.controller.start(node, particles());
    harness.controller.undo(node, target);
    harness.currentNode = { id: 9 };
    interrupt(harness);
    assert.deepEqual(harness.strokes, []);
  }
});

test("the end is announced once, when the last effect is gone", () => {
  const harness = createHarness();
  harness.controller.start(deletion(2), particles());
  harness.step();
  harness.step(50);
  harness.controller.start(deletion(3), particles());
  harness.status = "loading";
  harness.controller.start(deletion(4), particles());
  harness.status = "ready";
  while (harness.draws.at(-1).length === 2) harness.step();
  assert.equal(harness.finishCalls, 0);
  harness.run();
  assert.equal(harness.finishCalls, 1);
});

test("the end is announced when the renderer fails", () => {
  const harness = createHarness();
  harness.controller.start(deletion(), particles());
  harness.status = "failed";
  harness.step();
  assert.equal(harness.finishCalls, 1);
});

test("undo leaves the pad alone when it cannot show the effect or did not make it", () => {
  const harness = createHarness();
  const node = deletion();
  harness.controller.start(node, particles());
  harness.status = "failed";
  const untouched = harness.strokes;
  assert.equal(harness.controller.undo(node, target), false);
  assert.equal(harness.strokes, untouched);

  const other = createHarness({ effectType: "other" });
  const otherUntouched = other.strokes;
  assert.equal(other.controller.undo(node, target), false);
  assert.equal(other.strokes, otherUntouched);
});

test("undo of a repeated deletion turns the same effect round", () => {
  const harness = createHarness();
  const first = deletion(2);
  harness.controller.start(first, particles());
  harness.controller.undo(first, target);
  const second = deletion(3);
  assert.equal(harness.controller.restartDelete(target.id, second), true);
  harness.controller.undo(second, target);
  assert.equal(harness.draws.at(-1).length, 1);
});

test("only the reassembly of the same step is restarted", () => {
  const harness = createHarness();
  const node = deletion();
  harness.controller.start(node, particles());
  harness.controller.undo(node, target);
  assert.equal(harness.controller.restartDelete(7, deletion(8)), false);
});

test("frames never pass the last recorded one", () => {
  const harness = createHarness();
  harness.controller.start(deletion(), particles());
  harness.step();
  harness.step();
  harness.run(50);
  assert.ok(Math.max(...harness.draws.flat().map((command) => command.frame)) <= DELETE_VIDEO_FORWARD_FRAMES - 1);
});

test("settling a reassembly lets a running deletion go on", () => {
  const harness = createHarness();
  harness.controller.start(deletion(), particles());
  harness.controller.settleReassembly();
  assert.equal(harness.controller.isActive(), true);
});
