// The hand speed at which the brush is at its thinnest, in screen pixels per millisecond.
const THINNEST_SPEED = 1.555;
// Speed is measured over at least this long: single samples of a fast mouse are whole pixels
// a millisecond apart, and their speed jumps between nothing and double.
const SPEED_WINDOW_MS = 16;

function joinCoincidentPoints(points) {
  const result = [];
  for (const point of points) {
    const previous = result[result.length - 1];
    const time = Number.isFinite(point.time) ? point.time : (previous ? previous.time + 16 : 0);
    if (previous && previous.x === point.x && previous.y === point.y) {
      previous.time = time;
    } else {
      result.push({ x: point.x, y: point.y, time });
    }
  }
  return result;
}

function addSpeeds(points) {
  let travelled = 0;
  points.forEach((point, index) => {
    if (index > 0) travelled += Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y);
    point.travelled = travelled;
  });

  const speedBetween = (start, end) => (
    (end.travelled - start.travelled) / Math.max(0.25, end.time - start.time)
  );
  let windowStart = 0;
  let firstMeasured = points.length - 1;
  points.forEach((point, index) => {
    while (windowStart + 1 < index && point.time - points[windowStart + 1].time >= SPEED_WINDOW_MS) {
      windowStart += 1;
    }
    if (point.time - points[windowStart].time >= SPEED_WINDOW_MS) firstMeasured = Math.min(firstMeasured, index);
    point.speed = speedBetween(points[windowStart], point);
  });
  // The beginning has nothing behind it to measure, so it takes the first speed that is known.
  for (let index = 0; index < firstMeasured; index += 1) points[index].speed = points[firstMeasured].speed;
}

function resamplePolyline(points, maximumSpacing) {
  const result = [points[0]];
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1];
    const end = points[index];
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const subdivisions = Math.max(1, Math.ceil(distance / maximumSpacing));
    for (let step = 1; step <= subdivisions; step += 1) {
      const amount = step / subdivisions;
      result.push({
        x: start.x + (end.x - start.x) * amount,
        y: start.y + (end.y - start.y) * amount,
        speed: start.speed + (end.speed - start.speed) * amount,
      });
    }
  }
  return result;
}

function calculateRadii(points, brushSize, speedLimit) {
  const speedPressure = (point) => 1 - Math.min(1, point.speed / speedLimit);
  // The width follows the speed over the length of the line, however densely it was sampled.
  const settlingLength = brushSize * 0.224;
  let modeledPressure = speedPressure(points[0]);

  return points.map((point, index) => {
    if (index > 0) {
      const distance = Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y);
      modeledPressure += (speedPressure(point) - modeledPressure) * (1 - Math.exp(-distance / settlingLength));
    }
    return Math.max(0.25, brushSize * (0.5 - 0.82 * (0.5 - modeledPressure)));
  });
}

function getSegmentNormal(start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  return { x: -dy / length, y: dx / length };
}

// All parts below go round in the same direction. Parts that overlap in opposite directions
// would cancel each other and leave holes in the line.
function addSegment(context, start, end, startRadius, endRadius, normal) {
  context.moveTo(start.x + normal.x * startRadius, start.y + normal.y * startRadius);
  context.lineTo(end.x + normal.x * endRadius, end.y + normal.y * endRadius);
  context.lineTo(end.x - normal.x * endRadius, end.y - normal.y * endRadius);
  context.lineTo(start.x - normal.x * startRadius, start.y - normal.y * startRadius);
  context.closePath();
}

function addDisc(context, point, radius) {
  context.moveTo(point.x + radius, point.y);
  context.arc(point.x, point.y, radius, 0, Math.PI * 2, true);
  context.closePath();
}

export function drawBrushStroke(context, stroke, baseSize) {
  const brushSize = baseSize * 1.28;
  const inputPoints = joinCoincidentPoints(stroke.points);

  context.save();
  context.fillStyle = stroke.color;
  context.beginPath();

  if (inputPoints.length === 1) {
    addDisc(context, inputPoints[0], brushSize * 0.5);
  } else {
    addSpeeds(inputPoints);
    const points = resamplePolyline(inputPoints, Math.max(0.75, brushSize * 0.08));
    const radii = calculateRadii(points, brushSize, THINNEST_SPEED * (stroke.scale || 1));
    for (let index = 1; index < points.length; index += 1) {
      const normal = getSegmentNormal(points[index - 1], points[index]);
      addSegment(context, points[index - 1], points[index], radii[index - 1], radii[index], normal);
    }
    // A disc on every joint rounds the turns and lies over the edge two segments share,
    // where a thin line of the background would show through otherwise.
    points.forEach((point, index) => addDisc(context, point, radii[index]));
  }

  context.fill();
  context.restore();
}
