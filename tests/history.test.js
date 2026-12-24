import assert from "node:assert/strict";
import test from "node:test";

import { createHistory } from "../modules/history.js";

function stroke(x) {
  return { type: "freehand", color: "#000000", points: [{ x, y: x, pressure: 0.5 }] };
}

test("history keeps 200 steps and releases the older ones", () => {
  const history = createHistory();
  for (let index = 1; index <= 205; index += 1) history.record("draw", [stroke(index)]);

  let keptSteps = 0;
  for (let node = history.current; node; node = node.parent) keptSteps += 1;
  assert.equal(keptSteps, 201);

  let undoCount = 0;
  while (history.canUndo) {
    history.undo();
    undoCount += 1;
  }
  assert.equal(undoCount, 200);
  assert.equal(history.current.strokes[0].points[0].x, 5);
  assert.equal(history.undo(), null);
});

test("undo returns the undone step and the step it leads back to", () => {
  const history = createHistory();
  const drawing = history.record("draw", [stroke(1)]);
  const deletion = history.record("delete", []);
  const result = history.undo();
  assert.equal(result.undoneNode, deletion);
  assert.equal(result.targetNode, drawing);
  assert.equal(history.current, drawing);
});

test("a recorded step keeps its own list and shares the strokes themselves", () => {
  const history = createHistory();
  const strokes = [stroke(1)];
  const first = history.record("draw", strokes);
  strokes.push(stroke(2));
  const second = history.record("draw", strokes);
  assert.equal(first.strokes.length, 1);
  assert.equal(second.strokes.length, 2);
  assert.equal(second.strokes[0], first.strokes[0]);
});

test("a step recorded after an undo does not take the number of the undone one", () => {
  const history = createHistory();
  history.record("draw", [stroke(1)]);
  const deletion = history.record("delete", []);
  history.undo();
  const next = history.record("draw", [stroke(1), stroke(2)]);
  assert.notEqual(next.id, deletion.id);
});
