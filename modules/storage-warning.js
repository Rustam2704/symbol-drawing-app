// `stored` tells how many strokes the records hold that stay when the present drawing found no room:
// not always all but the last ones, since a deleted drawing that was brought back is stored anew.
export function getStorageWarning({ reload, nextOpening }, strokes, countStored) {
  if (reload !== "failed" && nextOpening !== "failed") return "";
  const [when, kept] = reload === "failed"
    ? ["after a reload", countStored("reload")]
    : ["once this tab is closed", countStored("nextOpening")];
  // The storage of the tab has no room, the shared one has taken the drawing: a reload finds it
  // there, until another tab draws and this one is left with the earlier state that it has.
  if (reload === "failed" && nextOpening === "kept" && kept === strokes) {
    return "This drawing is too large for the browser to keep: after a reload it will be there only until another tab draws.";
  }
  let rest = `an earlier state of it will be there, with ${kept} ${kept === 1 ? "stroke" : "strokes"} where there are ${strokes} now`;
  if (kept === 0) rest = "nothing of it will be there";
  // The strokes are all there, or as many: something else is missing, or cannot be told.
  if (kept === strokes) rest = "its last changes will be missing";
  return `This drawing is too large for the browser to keep: ${when} ${rest}.`;
}
