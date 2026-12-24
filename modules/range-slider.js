import { calculateRangePercent } from "./ui-utils.js";

// The one owner of what a slider sets and shows: the thumb, the filled part, the number beside it
// and the value that the program works with. The user and the program both change it through `set`.
export function createRangeSlider({ input, label, format, toValue = Number, onInput }) {
  let value;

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
  set(input.value);

  return {
    get value() {
      return value;
    },
    set,
  };
}
