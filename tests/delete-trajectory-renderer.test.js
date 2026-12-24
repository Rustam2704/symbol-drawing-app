import assert from "node:assert/strict";
import test from "node:test";

import { createDeleteTrajectoryRenderer } from "../modules/delete-trajectory-renderer.js";

function createFile(signature, version, fields, payloadLength) {
  const buffer = new ArrayBuffer(16 + payloadLength);
  new Uint8Array(buffer).set([...signature].map((letter) => letter.charCodeAt(0)));
  const view = new DataView(buffer);
  view.setUint8(4, version);
  fields.forEach((value, index) => view.setUint16(6 + index * 2, value, true));
  return buffer;
}

const FILES = {
  trajectories: createFile("DTV2", 2, [2, 2, 2, 61, 60], 61 * 2 * 3),
  map: createFile("DPM1", 1, [2, 2, 2, 63, 2], 2 * 2 * 2),
};

// A graphics card whose memory can be taken away: then it answers nothing, and what was uploaded
// before does not come back.
function createCard() {
  const listeners = {};
  const attributes = {};
  const drawn = [];
  let isLost = false;
  let isReturnAwaited = false;
  let memory = 1;
  let bound = null;
  let texture = null;
  const isUsable = (stored) => Boolean(stored?.isFilled) && stored.memory === memory;
  const calls = {
    getParameter: (name) => (isLost ? null : {
      MAX_VERTEX_TEXTURE_IMAGE_UNITS: 4,
      ALIASED_POINT_SIZE_RANGE: [1, 64],
      MAX_TEXTURE_SIZE: 4096,
    }[name]),
    getShaderParameter: () => !isLost,
    getProgramParameter: () => !isLost,
    getAttribLocation: (program, name) => name,
    createBuffer: () => (isLost ? null : { memory, isFilled: false }),
    bindBuffer(target, buffer) { bound = buffer; },
    bufferData(target, values) {
      if (!isLost && bound) bound.isFilled = values.length > 0;
    },
    vertexAttribPointer(name) { attributes[name] = bound; },
    texImage2D() {
      if (!isLost) texture = { memory, isFilled: true };
    },
    drawArrays(mode, first, count) {
      const isComplete = isUsable(texture) && Object.values(attributes).every(isUsable);
      drawn.push(isComplete ? count : "nothing to draw from");
    },
  };
  const gl = new Proxy(calls, {
    get: (target, name) => target[name] ?? (/^[A-Z][A-Z0-9_]*$/.test(name) ? name : () => ({})),
  });
  return {
    canvas: {
      width: 1000,
      height: 1000,
      getContext: () => gl,
      addEventListener: (type, listener) => { listeners[type] = listener; },
    },
    takeDrawn: () => drawn.splice(0),
    takeMemory() { isLost = true; },
    reportLoss() {
      isReturnAwaited = false;
      listeners.webglcontextlost({ preventDefault() { isReturnAwaited = true; } });
    },
    // As in a browser: only to a page that has asked for it when the loss was reported.
    giveMemoryBack() {
      if (!isReturnAwaited) return;
      isLost = false;
      memory += 1;
      listeners.webglcontextrestored();
    },
  };
}

function createRenderer(card, filesArrive = Promise.resolve()) {
  return createDeleteTrajectoryRenderer({
    canvas: card.canvas,
    assetUrl: "trajectories",
    mapUrl: "map",
    logicalWidth: 2,
    logicalHeight: 2,
    trajectoryCount: 2,
    fetchImpl: async (url) => {
      await filesArrive;
      return { ok: true, arrayBuffer: async () => FILES[url] };
    },
  });
}

const PARTICLES = { count: 1, positions: new Uint16Array([1, 1]), colors: new Uint8Array([1, 2, 3, 255]) };

test("a running effect is drawn again after the card's memory was taken away and given back", async () => {
  const card = createCard();
  const renderer = createRenderer(card);
  await renderer.ready;
  renderer.setEffectParticles("a", PARTICLES);
  renderer.drawEffects([{ id: "a", frame: 1 }]);
  assert.deepEqual(card.takeDrawn(), [1]);

  card.takeMemory();
  card.reportLoss();
  assert.equal(renderer.getStatus(), "failed");
  card.giveMemoryBack();
  assert.equal(renderer.getStatus(), "ready");
  renderer.drawEffects([{ id: "a", frame: 2 }]);
  assert.deepEqual(card.takeDrawn(), [1]);
});

test("files that arrive while the card has no memory are used once it is given back", async () => {
  const card = createCard();
  let deliver;
  const renderer = createRenderer(card, new Promise((resolve) => { deliver = resolve; }));
  renderer.setEffectParticles("a", PARTICLES);
  card.takeMemory();
  deliver();
  await renderer.ready;
  card.reportLoss();
  assert.equal(renderer.getStatus(), "failed");

  card.giveMemoryBack();
  assert.equal(renderer.getStatus(), "ready");
  renderer.drawEffects([{ id: "a", frame: 1 }]);
  assert.deepEqual(card.takeDrawn(), [1]);
});
