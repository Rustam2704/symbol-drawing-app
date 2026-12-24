import assert from "node:assert/strict";
import test from "node:test";

import { createRequestGate } from "../modules/request-gate.js";

test("request gate invalidates and aborts superseded work", () => {
  const gate = createRequestGate();
  const first = gate.begin();
  assert.equal(first.isCurrent(), true);
  const second = gate.begin();
  assert.equal(first.signal.aborted, true);
  assert.equal(first.isCurrent(), false);
  assert.equal(second.isCurrent(), true);
  assert.equal(second.signal.aborted, false);
});

test("the gate waits until its latest request has ended", () => {
  const gate = createRequestGate();
  assert.equal(gate.isPending, false);
  const first = gate.begin();
  const second = gate.begin();
  first.end();
  assert.equal(gate.isPending, true);
  second.end();
  assert.equal(gate.isPending, false);
  assert.equal(second.isCurrent(), true);
});
