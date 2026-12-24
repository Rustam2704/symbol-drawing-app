// The one owner of what the page tells the user outside of its windows. The message of an action is
// shown in the line (`show`) until the next action clears or replaces it. A state that still holds,
// each under its reason, is shown in a place of its own (`showState`), whatever is said meanwhile,
// until it is released; of several states the one that was told last.
export function createNoticeLine({ show, showState }) {
  // In the order in which they were told.
  const states = new Map();
  const showStates = () => showState([...states.values()].at(-1) || "");

  return {
    // Without a text the last message is cleared.
    say(text = "") {
      show(text);
    },

    // To be called as often as the state is found: only a new text is told again.
    hold(reason, text) {
      if (states.get(reason) === text) return;
      states.delete(reason);
      states.set(reason, text);
      showStates();
    },

    release(reason) {
      if (states.delete(reason)) showStates();
    },
  };
}
