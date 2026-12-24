// Squared grid lines, frames and paper shades are paler than the character itself.
const INK_SHARE_OF_CONTRAST = 0.5;
const MINIMUM_CONTRAST = 30;

function findBackground(data) {
  const counts = new Uint32Array(4096);
  let transparent = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 16) transparent += 1;
    else counts[((data[index] >> 4) << 8) | ((data[index + 1] >> 4) << 4) | (data[index + 2] >> 4)] += 1;
  }
  if (transparent > data.length / 8) return null;

  const shade = counts.indexOf(counts.reduce((most, count) => Math.max(most, count), 0));
  const sum = [0, 0, 0];
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 16) continue;
    if ((((data[index] >> 4) << 8) | ((data[index + 1] >> 4) << 4) | (data[index + 2] >> 4)) !== shade) continue;
    sum[0] += data[index];
    sum[1] += data[index + 1];
    sum[2] += data[index + 2];
  }
  return sum.map((channel) => channel / counts[shade]);
}

// How much every pixel differs from the background. Without a background colour (a drawing on
// a transparent sheet) every visible pixel belongs to the character.
function measureContrast(data, background) {
  const contrast = new Uint16Array(data.length / 4);
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 16) continue;
    contrast[index / 4] = background
      ? Math.abs(data[index] - background[0])
        + Math.abs(data[index + 1] - background[1])
        + Math.abs(data[index + 2] - background[2])
      : 765;
  }
  return contrast;
}

function findStrongContrast(contrast) {
  const counts = new Uint32Array(766);
  for (const value of contrast) counts[value] += 1;
  // Even a small character on a large sheet covers this much; a few odd pixels do not count.
  let remaining = contrast.length / 2000;
  let value = counts.length - 1;
  while (value > 0 && remaining > counts[value]) {
    remaining -= counts[value];
    value -= 1;
  }
  return value;
}

export function findAutoCropBox({ data, width, height, padding = 0 }) {
  if (!width || !height || data.length < width * height * 4) {
    return null;
  }

  const background = findBackground(data);
  let contrast = measureContrast(data, background);
  let strongContrast = findStrongContrast(contrast);
  if (background && strongContrast < MINIMUM_CONTRAST && data.some((value, index) => index % 4 === 3 && value < 16)) {
    // One colour on a transparent sheet: that colour is the drawing, however much it covers.
    contrast = measureContrast(data, null);
    strongContrast = findStrongContrast(contrast);
  }
  if (strongContrast < MINIMUM_CONTRAST) return null;
  const inkContrast = strongContrast * INK_SHARE_OF_CONTRAST;

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (contrast[y * width + x] < inkContrast) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + 1);
      maxY = Math.max(maxY, y + 1);
    }
  }

  const longSide = Math.max(width, height) + padding * 2;
  const side = Math.min(Math.max(maxX - minX, maxY - minY) * 1.18, longSide);
  const place = (start, end, size) => {
    const margin = (longSide - size) / 2;
    const position = (start + end) / 2 - side / 2;
    return Math.round(Math.min(Math.max(position, -margin), size + margin - side));
  };
  return {
    x: place(minX, maxX, width),
    y: place(minY, maxY, height),
    width: Math.round(side),
    height: Math.round(side),
  };
}
