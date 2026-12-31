import assert from "node:assert/strict";
import test from "node:test";

import { createSpriteAnimation } from "../modules/sprite-animation.js";

test("sprite animation restarts and disposes its interval", () => {
  const draws = [];
  const cleared = [];
  let intervalCallback;
  class FakeImage {
    complete = true;
    naturalWidth = 320;
    addEventListener(type, listener) {
      this.listener = listener;
    }
    removeEventListener() {
      this.listener = null;
    }
    set src(value) {
      this.source = value;
    }
  }
  const animation = createSpriteAnimation({
    canvas: Object.assign(new EventTarget(), {
      getContext: () => ({
        clearRect() {},
        drawImage(...args) {
          draws.push(args);
        },
      }),
    }),
    source: "sprite.png",
    frameSize: 80,
    frameCount: 2,
    frameDuration: 10,
    ImageClass: FakeImage,
    setIntervalFn(callback) {
      intervalCallback = callback;
      return 7;
    },
    clearIntervalFn(id) {
      cleared.push(id);
    },
  });
  animation.play();
  intervalCallback();
  intervalCallback();
  assert.ok(draws.length >= 3);
  animation.play();
  animation.dispose();
  assert.ok(cleared.includes(7));
});

// An animation of two frames whose picture arrives, or fails, when the test says so.
function animate() {
  const requests = [];
  const frames = [];
  let sprite;
  let tick = null;
  class LoadingImage extends EventTarget {
    complete = true;
    naturalWidth = 0;
    constructor() {
      super();
      sprite = this;
    }
    set src(value) {
      requests.push(value);
      this.complete = false;
      this.naturalWidth = 0;
    }
    finish(type) {
      this.complete = true;
      this.naturalWidth = type === "load" ? 160 : 0;
      this.dispatchEvent(new Event(type));
    }
  }
  const canvas = Object.assign(new EventTarget(), {
    getContext: () => ({
      clearRect() {},
      drawImage: (_sprite, left) => frames.push(left / 80),
    }),
  });
  const animation = createSpriteAnimation({
    canvas,
    source: "sprite.png",
    frameSize: 80,
    frameCount: 2,
    frameDuration: 10,
    ImageClass: LoadingImage,
    setIntervalFn: (callback) => {
      tick = callback;
      return 7;
    },
    clearIntervalFn: () => {
      tick = null;
    },
  });
  return {
    animation,
    frames,
    requests,
    finishLoad: (type) => sprite.finish(type),
    isRunning: () => tick !== null,
    restoreContext: () => canvas.dispatchEvent(new Event("contextrestored")),
    tick: () => tick(),
  };
}

test("a press asks again for a picture whose load failed, and plays when it arrives", () => {
  const { animation, finishLoad, frames, isRunning, requests, tick } = animate();
  animation.play();
  assert.equal(requests.length, 1, "the first load is still on its way");
  finishLoad("error");
  assert.equal(requests.length, 1, "nobody pressed since the load failed");
  animation.play();
  animation.play();
  assert.deepEqual(requests, ["sprite.png", "sprite.png"]);
  assert.deepEqual(frames, []);
  finishLoad("load");
  assert.ok(isRunning());
  tick();
  tick();
  assert.deepEqual(frames, [0, 0, 1, 0]);
  assert.ok(!isRunning());
  animation.play();
  assert.equal(requests.length, 2);
});

test("a canvas whose memory came back shows the first frame again", () => {
  const { animation, finishLoad, frames, restoreContext, tick } = animate();
  restoreContext();
  assert.deepEqual(frames, [], "there is no picture to draw yet");
  finishLoad("load");
  restoreContext();
  assert.deepEqual(frames, [0, 0]);
  animation.play();
  tick();
  restoreContext();
  assert.deepEqual(frames, [0, 0, 0, 1], "a running animation goes on by itself");
  tick();
  animation.dispose();
  restoreContext();
  assert.deepEqual(frames, [0, 0, 0, 1, 0]);
});
