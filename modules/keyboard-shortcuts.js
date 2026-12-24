const INPUTS_WITHOUT_TEXT = ["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"];

export function isEditableTarget(target) {
  const tagName = String(target?.tagName || "").toLowerCase();
  if (tagName === "input") return !INPUTS_WITHOUT_TEXT.includes(String(target.type || "text").toLowerCase());
  return ["textarea", "select"].includes(tagName) || Boolean(target?.isContentEditable);
}

// A shortcut is a whole chord: the key and exactly its modifiers. The same key with other modifiers
// belongs to the browser (Ctrl+Shift+Delete clears its history, Alt+Backspace goes a page back).
export function createKeyboardShortcutHandler({ onClear, onUndo, isBlocked = () => false }) {
  function actionOf(event) {
    if (event.altKey || event.shiftKey) return null;
    if (event.ctrlKey || event.metaKey) return event.code === "KeyZ" ? onUndo : null;
    if (event.key === "Delete") return onClear;
    return event.key === "Backspace" ? onUndo : null;
  }

  return function handleKeyboardShortcut(event) {
    if (event.repeat || isEditableTarget(event.target) || isBlocked()) return;
    const action = actionOf(event);
    if (!action) return;
    event.preventDefault();
    action();
  };
}
