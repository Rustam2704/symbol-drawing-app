// A finished stroke is never changed, so the steps share the stroke objects:
// a step costs one list, and comparing or copying points is not needed.
export function createHistory({ limit = 200 } = {}) {
  let nextId = 1;
  let current = { id: 0, kind: "root", strokes: [], parent: null };

  function forgetOldSteps() {
    let node = current;
    for (let depth = 0; node && depth < limit; depth += 1) node = node.parent;
    // The step beyond the limit becomes the beginning; everything before it is released.
    if (node) node.parent = null;
  }

  return {
    get current() {
      return current;
    },

    get canUndo() {
      return current.parent !== null;
    },

    record(kind, strokes) {
      current = { id: nextId, kind, strokes: [...strokes], parent: current };
      nextId += 1;
      forgetOldSteps();
      return current;
    },

    undo() {
      if (!current.parent) return null;
      const undoneNode = current;
      current = undoneNode.parent;
      return { undoneNode, targetNode: current };
    },
  };
}
