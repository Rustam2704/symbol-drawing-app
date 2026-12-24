// The one owner of the notice line. It knows the last message of an action and the states that still
// hold, each under its reason, and shows what was said last. A message is over when the next action
// clears or replaces it, a state only when it is released.
export function createNoticeLine({ show }) {
  const MESSAGE = Symbol("message");
  // In the order in which they were said.
  const texts = new Map();

  function put(kind, text) {
    texts.delete(kind);
    if (text) texts.set(kind, text);
    show([...texts.values()].at(-1) || "");
  }

  return {
    // Without a text the last message is cleared.
    say(text = "") {
      put(MESSAGE, text);
    },

    // To be called as often as the state is found: only a new text is said again.
    hold(reason, text) {
      if (texts.get(reason) !== text) put(reason, text);
    },

    release(reason) {
      if (texts.has(reason)) put(reason, "");
    },
  };
}
