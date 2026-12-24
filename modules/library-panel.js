// The one answer to "what does the panel beside the pad show": the list of the folder or the pages
// of the open PDF. Only a choice of the user changes it. A folder that has been read is new data
// for the list and does not bring the list back.
export function createLibraryPanel({ renderFolder, renderPages }) {
  let showsPages = false;
  let choice = 0;

  function showFolder() {
    choice += 1;
    showsPages = false;
    renderFolder();
  }

  return {
    showFolder,

    // For a PDF that is still to be opened. Answers the function that shows its pages, unless the
    // user has asked for something else meanwhile.
    expectPages() {
      choice += 1;
      const ownChoice = choice;
      return () => {
        if (ownChoice !== choice) return;
        showsPages = true;
        renderPages();
      };
    },

    // The PDF is not open any more.
    closePages() {
      if (showsPages) showFolder();
    },

    updateFolder() {
      if (!showsPages) renderFolder();
    },
  };
}
