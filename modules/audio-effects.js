const SNAP = "./assets/finger-snap3.ogg?v=2";
const REVERSED_SNAP = "./assets/finger-snap3-reversed.ogg";
const REVERSED_BELL = "./assets/bell-reverse-2x.ogg";
const DUST = Array.from({ length: 6 }, (_, index) => `./assets/thanos_dust_${index + 1}-2x.ogg`);

export function createAudioEffects({
  windowRef = globalThis.window || {},
  fetchImpl = globalThis.fetch,
  schedulePrepare = (callback) => callback(),
} = {}) {
  const AudioContextClass = windowRef.AudioContext || windowRef.webkitAudioContext;
  const sounds = new Map();
  const reversePlayback = new Set();
  let audioContext = null;

  async function prepareSound(path) {
    try {
      const response = await fetchImpl(path);
      if (!response.ok) throw new Error(String(response.status));
      sounds.set(path, await audioContext.decodeAudioData(await response.arrayBuffer()));
    } catch (error) {
      // The others still play without this one.
      console.warn(`The sound ${path} did not load.`, error);
    }
  }

  function prepare() {
    if (!AudioContextClass) return Promise.resolve();
    audioContext = new AudioContextClass();
    return Promise.all([SNAP, REVERSED_SNAP, REVERSED_BELL, ...DUST].map(prepareSound));
  }

  function play(paths) {
    const buffers = paths.map((path) => sounds.get(path)).filter(Boolean);
    if (!buffers.length) return () => {};

    audioContext.resume();
    const startTime = audioContext.currentTime + 0.005;
    const sources = buffers.map((buffer) => {
      const source = audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(audioContext.destination);
      source.start(startTime);
      return source;
    });
    return () => sources.forEach((source) => source.stop());
  }

  function stopReverseSounds() {
    reversePlayback.forEach((stop) => stop());
    reversePlayback.clear();
  }

  schedulePrepare(prepare);

  return {
    // Returns the function that silences this one deletion.
    playDeleteSound() {
      stopReverseSounds();
      const loadedDust = DUST.filter((path) => sounds.has(path));
      return play([SNAP, loadedDust[Math.floor(Math.random() * loadedDust.length)]]);
    },

    playReverseSound() {
      reversePlayback.add(play([REVERSED_SNAP, REVERSED_BELL]));
    },
  };
}
