import { calculateRangePercent } from "./ui-utils.js";

// A finger that begins to scroll the page on a slider moves the thumb first; then the browser takes
// the touch away. Nobody has chosen that position, so whoever keeps the value notes it in `onStart`
// and puts it back in `onCancel`.
export function watchPress(input, { onStart, onCancel }) {
  let press = null;

  input.addEventListener("pointerdown", (event) => {
    // A second finger finds the thumb already moved by the first one.
    if (press?.type === event.pointerType && !event.isPrimary) return;
    press = { id: event.pointerId, type: event.pointerType };
    onStart();
  });
  input.addEventListener("pointerup", (event) => {
    if (event.pointerId === press?.id) press = null;
  });
  input.addEventListener("pointercancel", (event) => {
    if (event.pointerId !== press?.id) return;
    press = null;
    onCancel();
  });
}

// The one owner of what a slider sets and shows: the thumb, the filled part, the number beside it
// and the value that the program works with. The user and the program both change it through `set`.
export function createRangeSlider({ input, label, format, toValue = Number, onInput }) {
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
    },
    onCancel() {
      if (input.value === standing) return;
      set(standing);
      onInput();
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
