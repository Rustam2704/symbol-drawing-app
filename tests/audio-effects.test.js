import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";

import { createAudioEffects } from "../modules/audio-effects.js";

const page = new URL("../index.html", import.meta.url);

// The path of a sound stands for its contents, so the test sees what is playing.
function fakeAudio({ missing = /^$/ } = {}) {
  const requested = [];
  const sources = [];
  class AudioContext {
    currentTime = 1;
    destination = {};
    resume() {}
    async decodeAudioData(data) {
      return data;
    }
    createBufferSource() {
      const source = {
        isPlaying: false,
        connect() {},
        start() {
          source.isPlaying = true;
        },
        stop() {
          source.isPlaying = false;
        },
      };
      sources.push(source);
      return source;
    }
  }
  let prepared;
  const effects = createAudioEffects({
    windowRef: { AudioContext },
    fetchImpl: async (path) => {
      requested.push(path);
      return { ok: !missing.test(path), status: 404, arrayBuffer: async () => path };
    },
    schedulePrepare: (callback) => { prepared = callback(); },
  });
  return {
    effects,
    playing: () => sources.filter((source) => source.isPlaying).map((source) => source.buffer),
    prepared,
    requested,
  };
}

test("audio preparation is scheduled and no-op environments remain safe", () => {
  let scheduled;
  const effects = createAudioEffects({
    windowRef: {},
    fetchImpl: () => {
      throw new Error("fetch should not run without an audio context");
    },
    schedulePrepare(callback) {
      scheduled = callback;
    },
  });
  assert.equal(typeof scheduled, "function");
  assert.doesNotThrow(() => scheduled());
  assert.doesNotThrow(() => effects.playDeleteSound()());
  assert.doesNotThrow(() => effects.playReverseSound());
});

test("audio context creation is deferred until scheduled preparation", async () => {
  let scheduled;
  let contextCount = 0;
  class AudioContext {
    constructor() {
      contextCount += 1;
    }
    async decodeAudioData(data) {
      return data;
    }
  }
  createAudioEffects({
    windowRef: { AudioContext },
    fetchImpl: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }),
    schedulePrepare: (callback) => { scheduled = callback; },
  });
  assert.equal(contextCount, 0);
  await scheduled();
  assert.equal(contextCount, 1);
});

test("every sound the application asks for exists", async () => {
  const audio = fakeAudio();
  await audio.prepared;
  assert.ok(audio.requested.length > 0);
  assert.deepEqual(audio.requested.filter((path) => !existsSync(new URL(path, page))), []);
});

test("delete and reverse sounds play, and each deletion can be silenced", async () => {
  const audio = fakeAudio();
  await audio.prepared;

  const silence = audio.effects.playDeleteSound();
  assert.equal(audio.playing().length, 2);
  assert.match(audio.playing()[0], /finger-snap3\.ogg/);
  assert.match(audio.playing()[1], /thanos_dust_/);
  silence();
  assert.deepEqual(audio.playing(), []);

  audio.effects.playReverseSound();
  assert.equal(audio.playing().filter((path) => /reverse/.test(path)).length, 2);
  audio.effects.playDeleteSound();
  assert.equal(audio.playing().filter((path) => /reverse/.test(path)).length, 0);
  assert.equal(audio.playing().length, 2);
});

test("a sound that did not load does not silence the others", async (t) => {
  t.mock.method(console, "warn", () => {});
  const audio = fakeAudio({ missing: /bell|thanos_dust_[1-5]/ });
  await audio.prepared;

  audio.effects.playReverseSound();
  assert.equal(audio.playing().length, 1);
  audio.effects.playDeleteSound();
  assert.equal(audio.playing().length, 2);
  assert.match(audio.playing()[1], /thanos_dust_6/);
});
