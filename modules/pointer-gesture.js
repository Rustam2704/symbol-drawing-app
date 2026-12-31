// What a surface keeps of the pointer that it follows, from the press to the release.
export function recordPointer({ pointerId, pointerType }) {
  return { id: pointerId, type: pointerType };
}

// Whether a pointer is down is the browser's knowledge, and the page only hears of it. A menu or a
// dialog of the system may take the release of a gesture and report nothing; with the mouse the next
// move tells of the released button, a finger or a pen does not move then. The next press tells it,
// wherever on the page it lands: the pressed pointer was up until now, and so was every other one of
// its type if the browser calls this one primary. A finger may come back with a new id.
export function pressEndsGesture(recorded, press) {
  if (!recorded) return false;
  return press.pointerId === recorded.id
    || (press.isPrimary && press.pointerType === recorded.type);
}
