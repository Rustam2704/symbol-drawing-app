// The field with the path of the folder. It shows the wanted folder, shortened to its width, and
// in full while the user is in it. Only text that was changed there is a choice of a folder: the
// wanted folder may have become another one since the field was entered.
export function createFolderPathField({
  input,
  getFolder,
  shorten,
  onChoose,
  document = input.ownerDocument,
}) {
  let isEntered = false;
  let textAtEntry = "";

  function show() {
    // A path that is being typed is not touched.
    if (!isEntered) input.value = shorten(getFolder());
  }

  function noteEntry() {
    isEntered = true;
    textAtEntry = input.value;
  }

  // The page can be used before its scripts run. What stands in the field by now may be the user's
  // own text: it stays, and only what is changed from here on is a choice.
  if (document.activeElement === input) noteEntry();

  input.addEventListener("focus", () => {
    // Back from another window: the same entry goes on.
    if (isEntered) return;
    input.value = getFolder();
    noteEntry();
    input.select();
  });

  input.addEventListener("blur", () => {
    // Only the window was left: in the page the focus is still here.
    if (document.activeElement === input) return;
    const isChanged = isEntered && input.value !== textAtEntry;
    isEntered = false;
    const folder = input.value.trim();
    if (isChanged && folder && folder !== getFolder()) onChoose(folder);
    else show();
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") input.blur();
  });

  return { show };
}
