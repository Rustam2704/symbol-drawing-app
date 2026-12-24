import assert from "node:assert/strict";
import test from "node:test";

import { drawBrushStroke } from "../modules/brush-stroke-renderer.js";

// Collects the closed parts that one fill paints together.
function drawParts(stroke, baseSize = 12) {
  const parts = [];
  const discs = [];
  let points = [];
  let fills = 0;
  drawBrushStroke({
    save() {},
    restore() {},
    beginPath() {},
    moveTo(x, y) { points = [{ x, y }]; },
    lineTo(x, y) { points.push({ x, y }); },
    arc(x, y, radius, start, end, anticlockwise) {
      points = [];
      discs.push({ x, y, radius, anticlockwise });
    },
    closePath() {
      if (points.length > 2) parts.push(points);
    },
    fill() { fills += 1; },
  }, { color: "#000000", scale: 1, ...stroke }, baseSize);
  assert.equal(fills, 1);
  return { discs, parts };
}

function signedArea(points) {
  return points.reduce((sum, point, index) => {
    const next = points[(index + 1) % points.length];
    return sum + (point.x * next.y - next.x * point.y) / 2;
  }, 0);
}

// A straight line drawn at one speed, in pixels per millisecond.
function line({ speed, step, length = 100 }) {
  const points = [];
  for (let time = 0; time * speed <= length; time += step) {
    points.push({ x: Math.round(time * speed), y: 0, time });
  }
  return { points };
}

test("a tap leaves a round dot", () => {
  const { discs, parts } = drawParts({ points: [{ x: 5, y: 7, time: 0 }, { x: 5, y: 7, time: 30 }] }, 100);
  assert.equal(parts.length, 0);
  assert.equal(discs.length, 1);
  assert.deepEqual([discs[0].x, discs[0].y, discs[0].radius], [5, 7, 64]);
});

test("all parts of a line go round in one direction, so turns leave no holes", () => {
  const corners = [[10, 10], [90, 10], [20, 40], [90, 90], [90, 20], [10, 90]];
  const { discs, parts } = drawParts({
    points: corners.map(([x, y], index) => ({ x, y, time: index * 100 })),
  });
  assert.ok(parts.length > corners.length);
  // The discs are drawn anticlockwise; a positive area would be the other way round.
  assert.ok(discs.every((disc) => disc.anticlockwise));
  assert.deepEqual(parts.filter((part) => signedArea(part) > 1e-6), []);
});

test("a fast line is thinner than a slow one", () => {
  const slow = drawParts(line({ speed: 0.1, step: 10 }));
  const fast = drawParts(line({ speed: 2, step: 5 }));
  assert.ok(slow.discs.at(-1).radius > fast.discs.at(-1).radius * 3);
});

test("a disc lies over every joint, so no thin gaps are left between the parts", () => {
  const { discs, parts } = drawParts(line({ speed: 0.5, step: 8 }));
  assert.equal(discs.length, parts.length + 1);
});

test("the width does not depend on how often the pointer reports", () => {
  const everyMillisecond = drawParts(line({ speed: 0.5, step: 1 }));
  const everyEight = drawParts(line({ speed: 0.5, step: 8 }));
  for (const end of [0, -1]) {
    const difference = everyMillisecond.discs.at(end).radius - everyEight.discs.at(end).radius;
    assert.ok(Math.abs(difference) < 1e-6);
  }
});
