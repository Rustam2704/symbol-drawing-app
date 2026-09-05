function interpolatePoint(start, end, amount) {
  return {
    x: start.x + (end.x - start.x) * amount,
    y: start.y + (end.y - start.y) * amount,
    time: start.time + (end.time - start.time) * amount,
  };
}

function resamplePolyline(points, maximumSpacing) {
  if (points.length < 2) return points.map((point) => ({ ...point }));

  const firstTime = Number.isFinite(points[0].time) ? points[0].time : 0;
  const result = [{ ...points[0], time: firstTime }];
  for (let index = 1; index < points.length; index += 1) {
    const startTime = Number.isFinite(points[index - 1].time)
      ? points[index - 1].time
      : result[result.length - 1].time;
    const endTime = Number.isFinite(points[index].time) ? points[index].time : startTime + 16;
    const start = { ...points[index - 1], time: startTime };
    const end = { ...points[index], time: endTime };
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const subdivisions = Math.max(1, Math.ceil(distance / maximumSpacing));
    for (let step = 1; step <= subdivisions; step += 1) {
      result.push(interpolatePoint(start, end, step / subdivisions));
    }
  }
  return result;
}

function calculateRadii(points, brushSize) {
  const radii = [];
  let modeledPressure = 0.5;

  for (let index = 0; index < points.length; index += 1) {
    if (index > 0) {
      const previous = points[index - 1];
      const point = points[index];
      const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
      const elapsed = Math.max(0.25, point.time - previous.time);
      const velocity = distance / elapsed;
      const velocityPressure = 1 - Math.min(1, velocity / Math.max(0.01, brushSize * 0.045));
      modeledPressure = modeledPressure * 0.7 + velocityPressure * 0.3;
    }
    radii.push(Math.max(0.5, brushSize * (0.5 - 0.82 * (0.5 - modeledPressure))));
  }
  return radii;
}

function getSegmentNormal(start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return null;
  return { x: -dy / length, y: dx / length };
}

function addSegment(context, start, end, startRadius, endRadius, normal) {
  context.moveTo(start.x + normal.x * startRadius, start.y + normal.y * startRadius);
  context.lineTo(end.x + normal.x * endRadius, end.y + normal.y * endRadius);
  context.lineTo(end.x - normal.x * endRadius, end.y - normal.y * endRadius);
  context.lineTo(start.x - normal.x * startRadius, start.y - normal.y * startRadius);
  context.closePath();
}

function addBevelJoin(context, point, radius, incomingNormal, outgoingNormal) {
  context.moveTo(point.x + incomingNormal.x * radius, point.y + incomingNormal.y * radius);
  context.lineTo(point.x + outgoingNormal.x * radius, point.y + outgoingNormal.y * radius);
  context.lineTo(point.x, point.y);
  context.closePath();

  context.moveTo(point.x - incomingNormal.x * radius, point.y - incomingNormal.y * radius);
  context.lineTo(point.x - outgoingNormal.x * radius, point.y - outgoingNormal.y * radius);
  context.lineTo(point.x, point.y);
  context.closePath();
}

export function drawBrushStroke(context, stroke, baseSize) {
  const brushSize = baseSize * 1.28;
  const points = resamplePolyline(stroke.points, Math.max(0.75, brushSize * 0.08));
  const radii = calculateRadii(points, brushSize);

  context.save();
  context.fillStyle = stroke.color;
  context.beginPath();

  if (points.length === 1) {
    context.arc(points[0].x, points[0].y, radii[0], 0, Math.PI * 2);
  } else {
    const normals = [];
    for (let index = 1; index < points.length; index += 1) {
      const normal = getSegmentNormal(points[index - 1], points[index]);
      normals.push(normal);
      if (normal) {
        addSegment(context, points[index - 1], points[index], radii[index - 1], radii[index], normal);
      }
    }

    for (let index = 1; index < points.length - 1; index += 1) {
      const incomingNormal = normals[index - 1];
      const outgoingNormal = normals[index];
      if (incomingNormal && outgoingNormal) {
        addBevelJoin(context, points[index], radii[index], incomingNormal, outgoingNormal);
      }
    }

    const firstNormal = normals.find(Boolean);
    const lastNormal = [...normals].reverse().find(Boolean);
    if (firstNormal && lastNormal) {
      context.moveTo(points[0].x + radii[0], points[0].y);
      context.arc(points[0].x, points[0].y, radii[0], 0, Math.PI * 2);
      const lastIndex = points.length - 1;
      context.moveTo(points[lastIndex].x + radii[lastIndex], points[lastIndex].y);
      context.arc(points[lastIndex].x, points[lastIndex].y, radii[lastIndex], 0, Math.PI * 2);
    }
  }

  context.fill();
  context.restore();
}
