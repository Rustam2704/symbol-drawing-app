export function createSpriteAnimation({
  canvas,
  source,
  frameSize,
  frameCount,
  frameDuration,
  ImageClass = globalThis.Image,
  setIntervalFn = globalThis.setInterval,
  clearIntervalFn = globalThis.clearInterval,
}) {
  const context = canvas.getContext("2d");
  const sprite = new ImageClass();
  let timer = null;
  let pending = false;

  function drawFrame(frame) {
    context.clearRect(0, 0, frameSize, frameSize);
    context.drawImage(
      sprite,
      frame * frameSize,
      0,
      frameSize,
      frameSize,
      0,
      0,
      frameSize,
      frameSize,
    );
  }

  // A load that has ended without a picture is complete too, but has no width.
  function isLoaded() {
    return sprite.complete && sprite.naturalWidth > 0;
  }

  function play() {
    if (!isLoaded()) {
      pending = true;
      if (sprite.complete) sprite.src = source;
      return;
    }

    pending = false;
    if (timer !== null) {
      clearIntervalFn(timer);
    }

    let frame = 0;
    drawFrame(frame);
    timer = setIntervalFn(() => {
      frame += 1;
      if (frame >= frameCount) {
        clearIntervalFn(timer);
        timer = null;
        drawFrame(0);
        return;
      }
      drawFrame(frame);
    }, frameDuration);
  }

  const handleLoad = () => {
    drawFrame(0);
    if (pending) {
      play();
    }
  };
  // The system may take the memory of a canvas; it comes back empty. A running animation draws
  // its next frame by itself.
  const handleContextRestored = () => {
    if (timer === null && isLoaded()) {
      drawFrame(0);
    }
  };
  sprite.addEventListener("load", handleLoad);
  canvas.addEventListener("contextrestored", handleContextRestored);
  sprite.src = source;

  function dispose() {
    pending = false;
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
    sprite.removeEventListener?.("load", handleLoad);
    canvas.removeEventListener("contextrestored", handleContextRestored);
  }

  return { dispose, play };
}
