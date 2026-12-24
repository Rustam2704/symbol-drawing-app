import assert from "node:assert/strict";
import test from "node:test";

import { listReadings } from "../modules/photo-readings.js";

const ENHANCED = "grayscale(1) contrast(1.65) brightness(1.08)";

test("a snapshot of one character is read as it is, enlarged, and reduced twice with a border", () => {
  assert.deepEqual(listReadings(410, 373), [
    { width: 410, height: 373, border: 0, filter: "none" },
    { width: 1600, height: 1456, border: 0, filter: ENHANCED },
    { width: 211, height: 192, border: 48, filter: "none" },
    { width: 106, height: 96, border: 24, filter: "none" },
  ]);
});

test("a photo from a phone is not enlarged beyond what fits in memory, and is reduced like any other", () => {
  assert.deepEqual(listReadings(4000, 3000), [
    { width: 4000, height: 3000, border: 0, filter: "none" },
    { width: 4000, height: 3000, border: 0, filter: ENHANCED },
    { width: 256, height: 192, border: 48, filter: "none" },
    { width: 128, height: 96, border: 24, filter: "none" },
  ]);
  assert.deepEqual(listReadings(3000, 6000)[1], { width: 2000, height: 4000, border: 0, filter: ENHANCED });
});

test("small print is enlarged at least twice", () => {
  assert.deepEqual(listReadings(1000, 700)[1], { width: 2000, height: 1400, border: 0, filter: ENHANCED });
  assert.deepEqual(listReadings(300, 500)[1].width, 1600);
});

test("a reduced reading is never larger than the picture", () => {
  assert.deepEqual(listReadings(800, 160).map(({ height }) => height), [160, 320, 96]);
  assert.deepEqual(listReadings(192, 600).map(({ width }) => width), [192, 1280, 96]);
  assert.deepEqual(listReadings(96, 96).map(({ width }) => width), [96, 1600]);
  assert.deepEqual(listReadings(60, 2000).map(({ width }) => width), [60, 120]);
});

test("the shorter side of a reduced reading is the same whichever side it is", () => {
  for (const [width, height] of [[700, 340], [340, 700], [5000, 333], [333, 5000]]) {
    const reduced = listReadings(width, height).slice(2);
    assert.deepEqual(reduced.map((reading) => Math.min(reading.width, reading.height)), [192, 96]);
    assert.deepEqual(reduced.map((reading) => reading.border), [48, 24]);
    for (const reading of reduced) {
      const ratio = (reading.width / reading.height) / (width / height);
      assert.ok(ratio > 0.99 && ratio < 1.01, `${width}x${height} keeps its shape`);
    }
  }
});
