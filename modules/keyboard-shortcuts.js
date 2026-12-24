const INPUTS_WITHOUT_TEXT = ["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"];

export function isEditableTarget(target) {
  const tagName = String(target?.tagName || "").toLowerCase();
  if (tagName === "input") return !INPUTS_WITHOUT_TEXT.includes(String(target.type || "text").toLowerCase());
  return ["textarea", "select"].includes(tagName) || Boolean(target?.isContentEditable);
}

export function createKeyboardShortcutHandler({ onClear, onUndo, isBlocked = () => false }) {
  return function handleKeyboardShortcut(event) {
    if (event.repeat || isEditableTarget(event.target) || isBlocked()) return;

    const key = String(event.key || "");
    if ((event.ctrlKey || event.metaKey) && event.code === "KeyZ" && !event.shiftKey) {
      event.preventDefault();
      onUndo();
      return;
    }
    if (key === "Delete") {
      event.preventDefault();
      onClear();
    } else if (key === "Backspace") {
      event.preventDefault();
      onUndo();
    }
  };
}
