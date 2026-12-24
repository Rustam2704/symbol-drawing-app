// The reader of characters finds writing only in a range of sizes: print of a few pixels is a blur
// to it, and a character much higher than a hundred pixels is a shape, not writing (a snapshot of
// one character, 400 pixels wide, is read in no size from its own upwards). A photo does not tell
// how large its writing is. So it is read in several sizes, and the best reading is taken:
// as it is; enlarged and enhanced, for small print; and reduced, for large writing.

const ENHANCEMENT = "grayscale(1) contrast(1.65) brightness(1.08)";
// Small print is enlarged; a photo from a phone is large already and would not fit in memory.
const ENLARGED_WIDTH = 1600;
const LARGEST_SIDE = 4000;
// The shorter sides of the reduced readings. Two of them, so that writing of any size up to the
// whole picture is in the reader's range in one of the readings.
const REDUCED_SIDES = [192, 96];
// A character that fills its picture reaches the edges, where the reader does not find writing:
// a reduced reading has an empty border, this part of its shorter side wide, on every side.
const BORDER = 0.25;

// The readings of a picture of this size, each { width, height, border, filter }: the size the
// picture is drawn in, the width of the empty border around it, and the canvas filter for it.
export function listReadings(width, height) {
  const shorter = Math.min(width, height);
  const enlargement = Math.min(
    Math.max(2, ENLARGED_WIDTH / width),
    LARGEST_SIDE / Math.max(width, height),
  );
  const sizeAt = (scale) => ({
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  });
  return [
    { width, height, border: 0, filter: "none" },
    { ...sizeAt(enlargement), border: 0, filter: ENHANCEMENT },
    ...REDUCED_SIDES.filter((side) => side < shorter).map((side) => ({
      ...sizeAt(side / shorter),
      border: Math.round(side * BORDER),
      filter: "none",
    })),
  ];
}
