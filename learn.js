const search = document.querySelector("#search");
const wrapper = document.querySelector("#wrapper");
const characterView = document.querySelector("#character");
const handwritingElement = $(".handwriting");
const candidateOutput = document.querySelector("#candidateOutput");
const strokeOrder = document.querySelector("#strokeOrder");
const metadataBody = document.querySelector("#metadataBody");
const decompositionBody = document.querySelector("#decompositionBody");
const setSelect = document.querySelector("#setSelect");
const studyCharacters = document.querySelector("#studyCharacters");

const strokes = [];
let handwriting;
let matcher;
let animation = null;
let animationFrame = 0;
let sets = [];

function getZoom() {
  const xZoom = search.clientWidth / wrapper.offsetWidth;
  const yZoom = search.clientHeight / wrapper.offsetHeight;
  return Math.min(xZoom, yZoom, 1);
}

function updateWrapperZoom() {
  const zoom = getZoom();
  wrapper.style.transform = `scale(${zoom}) translate(-50%, -50%)`;
  wrapper.style.webkitTransform = wrapper.style.transform;
}

function candidateLink(character) {
  const link = document.createElement("a");
  link.className = "candidate";
  link.href = `#/codepoint/${character.charCodeAt(0)}`;
  link.textContent = character;
  return link;
}

function refreshCandidates() {
  const candidates = matcher ? matcher.match(strokes, 8) : [];
  candidateOutput.replaceChildren(...candidates.map(candidateLink));
}

function addStroke(stroke) {
  strokes.push(stroke);
  refreshCandidates();
}

function showSearch() {
  location.hash = "";
  search.hidden = false;
  characterView.hidden = true;
  updateWrapperZoom();
}

function svgElement(name, attributes = {}) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

function renderStrokeFrame(row, step) {
  const grid = svgElement("g", { stroke: "lightgray", "stroke-dasharray": "1,1", "stroke-width": "1", transform: "scale(4,4)" });
  grid.append(
    svgElement("line", { x1: 0, y1: 0, x2: 256, y2: 256 }),
    svgElement("line", { x1: 256, y1: 0, x2: 0, y2: 256 }),
    svgElement("line", { x1: 128, y1: 0, x2: 128, y2: 256 }),
    svgElement("line", { x1: 0, y1: 128, x2: 256, y2: 128 })
  );
  const strokesGroup = svgElement("g", { transform: "scale(1,-1) translate(0,-900)" });
  const complete = step.animations.length - (step.complete ? 0 : 1);
  row.strokes.slice().reverse().forEach((path, reverseIndex) => {
    const index = row.strokes.length - reverseIndex - 1;
    strokesGroup.append(svgElement("path", { d: path, class: index < complete ? "complete" : "incomplete" }));
  });
  step.animations.slice(complete).forEach((item) => {
    const clip = svgElement("clipPath", { id: item.clip });
    clip.append(svgElement("path", { d: item.stroke }));
    strokesGroup.append(clip, svgElement("path", {
      class: `animation ${item.class}`,
      "clip-path": `url(#${item.clip})`, d: item.median,
      "stroke-dasharray": `${item.length} ${item.spacing}`,
      "stroke-dashoffset": item.advance,
    }));
  });
  strokeOrder.replaceChildren(grid, strokesGroup);
}

function animateCharacter(row) {
  cancelAnimationFrame(animationFrame);
  animation = new makemeahanzi.Animation({ delay: 0.3, speed: 0.02 }, row.strokes, row.medians);
  const advance = () => {
    const step = animation.step();
    renderStrokeFrame(row, step);
    if (!step.complete) animationFrame = requestAnimationFrame(advance);
  };
  advance();
}

function metadataField(label, value) {
  const field = document.createElement("div");
  field.className = "field";
  const heading = document.createElement("label");
  heading.className = "control-label";
  heading.textContent = label;
  const body = document.createElement("div");
  body.className = "value";
  body.textContent = value || "";
  field.append(heading, body);
  return field;
}

function renderDecomposition(node, dependencies) {
  const block = document.createElement("div");
  block.className = "decomposition";
  const header = document.createElement("div");
  header.className = "header";
  const value = document.createElement("div");
  value.className = "value";
  value.textContent = node.value;
  header.append(value, " -");
  const text = document.createElement(node.type === "character" && dependencies[node.value] ? "a" : "div");
  text.className = node.type === "character" && dependencies[node.value] ? "text link" : "text";
  text.textContent = node.type === "compound"
    ? (makemeahanzi.Decomposition.ids_data[node.value]?.label || "Compound")
    : (dependencies[node.value] || "(unknown)");
  if (text.tagName === "A") text.href = `#/codepoint/${node.value.charCodeAt(0)}`;
  block.append(header, text);
  for (const child of node.children || []) block.append(renderDecomposition(child, dependencies));
  return block;
}

async function lookupCharacter(character) {
  const part = Math.floor(character.charCodeAt(0) / 256);
  const response = await fetch(`/references/makemeahanzi-demo/public/characters/part-${part}.txt`);
  if (!response.ok) throw new Error(`Character data ${response.status}`);
  return (await response.json()).find((row) => row.character === character);
}

async function showCharacter(character) {
  const row = await lookupCharacter(character);
  if (!row) return;
  search.hidden = true;
  characterView.hidden = false;
  document.querySelector("#metadataCharacter").textContent = character;
  document.querySelector("#decompositionCharacter").textContent = character;
  metadataBody.replaceChildren(
    metadataField("Definition:", row.definition),
    metadataField("Pinyin:", row.pinyin.join(", ")),
    metadataField("Radical:", row.radical)
  );
  const tree = makemeahanzi.Decomposition.convertDecompositionToTree(row.decomposition);
  decompositionBody.replaceChildren(renderDecomposition(tree, row.dependencies || {}));
  animateCharacter(row);
}

async function route() {
  if (!location.hash.startsWith("#/codepoint/")) {
    showSearch();
    return;
  }
  const codepoint = Number.parseInt(location.hash.split("/").pop(), 10);
  await showCharacter(String.fromCharCode(codepoint));
}

document.querySelector(".clear.button").addEventListener("click", () => {
  strokes.length = 0;
  handwriting.clear();
  refreshCandidates();
});
document.querySelector(".undo.button").addEventListener("click", () => {
  strokes.pop();
  handwriting.undo();
  refreshCandidates();
});
document.querySelector("#searchLink").addEventListener("click", (event) => {
  event.preventDefault();
  showSearch();
});
window.addEventListener("hashchange", () => route().catch(console.error));
window.addEventListener("resize", updateWrapperZoom);

async function loadSets() {
  const response = await fetch("/api/symbol-sets", { cache: "no-store" });
  const payload = await response.json();
  sets = payload.sets || [];
  for (const set of sets) setSelect.add(new Option(`${set.name} · ${set.characters.length}`, set.name));
  const requested = new URLSearchParams(location.search).get("set");
  if (requested && sets.some((set) => set.name === requested)) setSelect.value = requested;
  renderSet();
}

function renderSet() {
  const set = sets.find((item) => item.name === setSelect.value);
  studyCharacters.replaceChildren(...(set?.characters || []).map((character) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = character;
    button.addEventListener("click", () => { location.hash = `#/codepoint/${character.charCodeAt(0)}`; });
    return button;
  }));
}
setSelect.addEventListener("change", renderSet);

const zoom = getZoom();
handwriting = new makemeahanzi.Handwriting(handwritingElement, addStroke, zoom);
updateWrapperZoom();
makemeahanzi.mediansPromise.then((medians) => {
  matcher = new makemeahanzi.Matcher(medians);
  refreshCandidates();
}).catch(console.error);
await loadSets();
const initial = new URLSearchParams(location.search).get("character");
if (initial) location.hash = `#/codepoint/${initial.charCodeAt(0)}`;
await route();
