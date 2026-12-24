// The field with the path of the folder. It shows the wanted folder, shortened to its width, and
// in full while the user is in it. Only text that was changed there is a choice of a folder: the
// wanted folder may have become another one since the field was entered.
export function createFolderPathField({ input, getFolder, shorten, onChoose }) {
  let isEntered = false;
  let textAtEntry = "";

  function show() {
    // A path that is being typed is not touched.
    if (!isEntered) input.value = shorten(getFolder());
  }

  input.addEventListener("focus", () => {
    isEntered = true;
    input.value = getFolder();
    textAtEntry = input.value;
    input.select();
  });

  input.addEventListener("blur", () => {
    isEntered = false;
    const folder = input.value.trim();
    if (input.value !== textAtEntry && folder && folder !== getFolder()) onChoose(folder);
    else show();
  });

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") input.blur();
  });

  return { show };
}
