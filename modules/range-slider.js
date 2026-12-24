import { calculateRangePercent } from "./ui-utils.js";

// A finger that begins to scroll the page on a slider moves the thumb first; then the browser takes
// the touch away. Nobody has chosen that position, so whoever keeps the value notes it in `onStart`
// and puts it back in `onCancel`.
export function watchPress(input, { onStart, onCancel }) {
  // The pointers that are down on the slider. A press lasts from the first of them to the last.
  const down = new Set();

  input.addEventListener("pointerdown", (event) => {
    // A first pointer begins the press, also after one whose release was never reported. A second
    // finger finds the thumb already moved by the first.
    if (event.isPrimary || !down.size) {
      down.clear();
      onStart();
    }
    down.add(event.pointerId);
  });
  input.addEventListener("pointerup", (event) => {
    // What a lifted finger has set is chosen: a finger that stays goes back to that.
    if (down.delete(event.pointerId) && down.size) onStart();
  });
  input.addEventListener("pointercancel", (event) => {
    if (down.delete(event.pointerId)) onCancel();
  });
}

// The one owner of what a slider sets and shows: the thumb, the filled part, the number beside it
// and the value that the program works with. The user and the program both change it through `set`.
// `onPress` tells of the beginning of a press and `onCancel` of a press that the system took away,
// after the position is back: with true if that has moved the thumb. Whoever has made more of the
// positions in between than `onInput` can redo takes it back there.
export function createRangeSlider({
  input,
  label,
  format,
  toValue = Number,
  onInput,
  onPress = () => {},
  onCancel = (isMoved) => {
    if (isMoved) onInput();
  },
}) {
  let value;
  // What a cancelled press goes back to: the position it found or one the program has set since.
  let standing;

  function set(position) {
    input.value = position;
    value = toValue(input.value);
    input.style.setProperty("--range-progress", `${calculateRangePercent(input)}%`);
    label.textContent = format(value);
  }

  input.addEventListener("input", () => {
    set(input.value);
    onInput();
  });
  watchPress(input, {
    onStart() {
      standing = input.value;
      onPress();
    },
    onCancel() {
      const isMoved = input.value !== standing;
      if (isMoved) set(standing);
      onCancel(isMoved);
    },
  });
  set(input.value);

  return {
    get value() {
      return value;
    },
    set(position) {
      set(position);
      standing = input.value;
    },
  };
}
