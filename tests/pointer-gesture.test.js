import assert from "node:assert/strict";
import test from "node:test";

import { pressEndsGesture, recordPointer } from "../modules/pointer-gesture.js";

const TYPES = ["touch", "pen", "mouse"];

function press(pointerId, pointerType, isPrimary) {
  return { pointerId, pointerType, isPrimary };
}

test("a press of the recorded pointer itself ends its gesture, whatever else it says", () => {
  for (const recordedType of TYPES) {
    const recorded = recordPointer(press(5, recordedType, true));
    for (const pressedType of TYPES) {
      for (const isPrimary of [true, false]) {
        assert.equal(pressEndsGesture(recorded, press(5, pressedType, isPrimary)), true);
      }
    }
  }
});

test("the first pointer may have the id 0", () => {
  const recorded = recordPointer(press(0, "mouse", true));
  assert.equal(pressEndsGesture(recorded, press(0, "mouse", false)), true);
  assert.equal(pressEndsGesture(recorded, press(1, "mouse", false)), false);
});

test("a primary press of the recorded type ends the gesture of a finger that came back with a new id", () => {
  for (const type of TYPES) {
    assert.equal(pressEndsGesture(recordPointer(press(5, type, true)), press(6, type, true)), true);
  }
});

test("a primary press of another type tells nothing: a palm and a pen are down together", () => {
  for (const recordedType of TYPES) {
    for (const pressedType of TYPES.filter((type) => type !== recordedType)) {
      const recorded = recordPointer(press(5, recordedType, true));
      assert.equal(pressEndsGesture(recorded, press(6, pressedType, true)), false);
    }
  }
});

test("a further finger is not primary and ends nothing", () => {
  const recorded = recordPointer(press(5, "touch", true));
  assert.equal(pressEndsGesture(recorded, press(6, "touch", false)), false);
  assert.equal(pressEndsGesture(recorded, press(7, "touch", false)), false);
});

test("without a recorded pointer there is no gesture to end", () => {
  for (const isPrimary of [true, false]) {
    assert.equal(pressEndsGesture(null, press(5, "touch", isPrimary)), false);
  }
});
