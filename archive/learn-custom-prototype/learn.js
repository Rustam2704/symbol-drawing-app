const SVG_NS = "http://www.w3.org/2000/svg";
const characterTitle = document.querySelector("#characterTitle");
const dictionaryLine = document.querySelector("#dictionaryLine");
const definitionLine = document.querySelector("#definitionLine");
const referenceLayer = document.querySelector("#referenceLayer");
const completedLayer = document.querySelector("#completedLayer");
const activeMedian = document.querySelector("#activeMedian");
const traceCanvas = document.querySelector("#traceCanvas");
const traceContext = traceCanvas.getContext("2d");
const hanziBoard = document.querySelector("#hanziBoard");
const strokeStatus = document.querySelector("#strokeStatus");
const learnStatus = document.querySelector("#learnStatus");
const characterForm = document.querySelector("#characterForm");
const characterInput = document.querySelector("#characterInput");
const learnError = document.querySelector("#learnError");
const setList = document.querySelector("#setList");
const previousButton = document.querySelector("#previousButton");
const nextButton = document.querySelector("#nextButton");
const resetButton = document.querySelector("#resetButton");
const animateButton = document.querySelector("#animateButton");

let current = null;
let strokeIndex = 0;
let drawing = false;
let trace = [];
let sequence = [];
let sequenceIndex = -1;
let animationToken = 0;

function makePath(data, className) {
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", data);
  path.setAttribute("class", className);
  return path;
}

function displayMedian() {
  const median = current?.medians?.[strokeIndex] || [];
  activeMedian.setAttribute("points", median.map(([x, y]) => `${x},${900 - y}`).join(" "));
}

function renderCharacter() {
  referenceLayer.innerHTML = "";
  completedLayer.innerHTML = "";
  current.strokes.forEach((stroke) => referenceLayer.append(makePath(stroke, "reference-stroke")));
  current.strokes.slice(0, strokeIndex).forEach((stroke) => completedLayer.append(makePath(stroke, "completed-stroke")));
  displayMedian();
  characterTitle.textContent = current.character;
  dictionaryLine.textContent = current.pinyin || "";
  definitionLine.textContent = current.definition || "";
  const total = current.strokes.length;
  strokeStatus.textContent = strokeIndex >= total ? `Готово — ${total} штрихов` : `Штрих ${strokeIndex + 1} из ${total}`;
  learnStatus.textContent = strokeIndex >= total ? "Символ завершён" : `${strokeIndex + 1} / ${total}`;
  activeMedian.hidden = strokeIndex >= total;
  document.querySelectorAll(".character-button").forEach((button) => button.classList.toggle("active", button.dataset.character === current.character));
}

async function openCharacter(character, { updateUrl = true } = {}) {
  const chosen = Array.from(character || "").find((item) => /\p{Script=Han}/u.test(item));
  if (!chosen) return;
  learnError.hidden = true;
  learnStatus.textContent = "Загрузка…";
  animationToken += 1;
  try {
    const response = await fetch(`/api/hanzi?character=${encodeURIComponent(chosen)}`, { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.error || "Данные штрихов не найдены.");
    current = payload.hanzi;
    characterInput.value = chosen;
    strokeIndex = 0;
    if (!sequence.includes(chosen)) sequence = [chosen];
    sequenceIndex = sequence.indexOf(chosen);
    clearTrace();
    renderCharacter();
    if (updateUrl) {
      const url = new URL(location.href);
      url.searchParams.set("character", chosen);
      history.replaceState(null, "", url);
    }
  } catch (error) {
    learnError.textContent = error.message;
    learnError.hidden = false;
    learnStatus.textContent = "Нет данных";
  }
}

function resizeTraceCanvas() {
  const rect = hanziBoard.getBoundingClientRect();
  const ratio = Math.max(1, devicePixelRatio || 1);
  traceCanvas.width = Math.round(rect.width * ratio);
  traceCanvas.height = Math.round(rect.height * ratio);
  traceContext.setTransform(ratio, 0, 0, ratio, 0, 0);
  traceContext.lineCap = "round";
  traceContext.lineJoin = "round";
}

function pointerPoint(event) {
  const rect = traceCanvas.getBoundingClientRect();
  return {
    screenX: event.clientX - rect.left,
    screenY: event.clientY - rect.top,
    x: ((event.clientX - rect.left) / rect.width) * 1024,
    y: 900 - ((event.clientY - rect.top) / rect.height) * 1024,
  };
}

function clearTrace() {
  const rect = traceCanvas.getBoundingClientRect();
  traceContext.clearRect(0, 0, rect.width, rect.height);
}

function distance(a, b) {
  return Math.hypot(a.x - b[0], a.y - b[1]);
}

function pointToSegmentDistance(point, start, end) {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((point.x - start[0]) * dx + (point.y - start[1]) * dy) / lengthSquared)) : 0;
  return Math.hypot(point.x - (start[0] + t * dx), point.y - (start[1] + t * dy));
}

function distanceToMedian(point, median) {
  let best = Infinity;
  for (let index = 1; index < median.length; index += 1) {
    best = Math.min(best, pointToSegmentDistance(point, median[index - 1], median[index]));
  }
  return best;
}

function validateTrace(points, median) {
  if (points.length < 4 || median.length < 2) return false;
  if (distance(points[0], median[0]) > 135) return false;
  if (distance(points.at(-1), median.at(-1)) > 175) return false;
  const samples = points.filter((_, index) => index % Math.max(1, Math.floor(points.length / 20)) === 0);
  const average = samples.reduce((sum, point) => sum + distanceToMedian(point, median), 0) / samples.length;
  return average <= 105;
}

traceCanvas.addEventListener("pointerdown", (event) => {
  if (!current || strokeIndex >= current.strokes.length) return;
  drawing = true;
  trace = [pointerPoint(event)];
  traceCanvas.setPointerCapture(event.pointerId);
  clearTrace();
  traceContext.strokeStyle = "#237c6b";
  traceContext.lineWidth = Math.max(8, hanziBoard.clientWidth * .035);
  traceContext.beginPath();
  traceContext.moveTo(trace[0].screenX, trace[0].screenY);
});

traceCanvas.addEventListener("pointermove", (event) => {
  if (!drawing) return;
  const point = pointerPoint(event);
  trace.push(point);
  traceContext.lineTo(point.screenX, point.screenY);
  traceContext.stroke();
});

function finishStroke(event) {
  if (!drawing) return;
  drawing = false;
  if (event) trace.push(pointerPoint(event));
  const accepted = validateTrace(trace, current.medians[strokeIndex] || []);
  if (accepted) {
    strokeIndex += 1;
    strokeStatus.textContent = "Правильно";
    window.setTimeout(() => {
      clearTrace();
      renderCharacter();
    }, 180);
  } else {
    traceContext.strokeStyle = "#b3342d";
    traceContext.stroke();
    strokeStatus.textContent = "Попробуйте ещё раз: начните с зелёной точки и следуйте направлению";
    window.setTimeout(clearTrace, 500);
  }
}

traceCanvas.addEventListener("pointerup", finishStroke);
traceCanvas.addEventListener("pointercancel", finishStroke);

resetButton.addEventListener("click", () => {
  animationToken += 1;
  strokeIndex = 0;
  clearTrace();
  if (current) renderCharacter();
});

animateButton.addEventListener("click", async () => {
  if (!current) return;
  const token = ++animationToken;
  strokeIndex = 0;
  renderCharacter();
  for (let index = 1; index <= current.strokes.length; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 420));
    if (token !== animationToken) return;
    strokeIndex = index;
    renderCharacter();
  }
});

characterForm.addEventListener("submit", (event) => {
  event.preventDefault();
  openCharacter(characterInput.value);
});

previousButton.addEventListener("click", () => {
  if (sequence.length) openCharacter(sequence[Math.max(0, sequenceIndex - 1)]);
});
nextButton.addEventListener("click", () => {
  if (sequence.length) openCharacter(sequence[Math.min(sequence.length - 1, sequenceIndex + 1)]);
});

async function loadSets() {
  try {
    const response = await fetch("/api/symbol-sets", { cache: "no-store" });
    const payload = await response.json();
    setList.innerHTML = "";
    if (!payload.sets.length) {
      setList.textContent = "Пока нет наборов. Создайте первый на странице Generate Symbols.";
      return;
    }
    const requestedSet = new URLSearchParams(location.search).get("set");
    for (const set of payload.sets) {
      const block = document.createElement("section");
      block.className = "set-block";
      const heading = document.createElement("h3");
      heading.textContent = `${set.name} · ${set.characters.length}`;
      const characters = document.createElement("div");
      characters.className = "set-characters";
      for (const character of set.characters) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "character-button";
        button.dataset.character = character;
        button.textContent = character;
        button.addEventListener("click", () => {
          sequence = set.characters;
          sequenceIndex = sequence.indexOf(character);
          openCharacter(character);
        });
        characters.append(button);
      }
      block.append(heading, characters);
      setList.append(block);
      if (set.name === requestedSet) sequence = set.characters;
    }
  } catch (error) {
    setList.textContent = `Не удалось загрузить наборы: ${error.message}`;
  }
}

const resizeObserver = new ResizeObserver(resizeTraceCanvas);
resizeObserver.observe(hanziBoard);
resizeTraceCanvas();
await loadSets();
const initialCharacter = new URLSearchParams(location.search).get("character") || sequence[0] || "永";
await openCharacter(initialCharacter, { updateUrl: false });
