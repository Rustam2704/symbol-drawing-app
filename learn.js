import { ensureTabIdentity } from "/modules/tab-identity.js";

// The drawing pad finds its newest drawing by it, also when this page was the first of the tab.
ensureTabIdentity();

const search = document.querySelector("#search");
const wrapper = document.querySelector("#wrapper");
const characterView = document.querySelector("#character");
const handwritingElement = $(".handwriting");
const candidateOutput = document.querySelector("#candidateOutput");
const strokeOrder = document.querySelector("#strokeOrder");
const orderPane = document.querySelector("#orderPane");
const metadataBody = document.querySelector("#metadataBody");
const characterMessage = document.querySelector("#characterMessage");
const decompositionPanel = document.querySelector("#decompositionPanel");
const decompositionBody = document.querySelector("#decompositionBody");
const setSelect = document.querySelector("#setSelect");
const studyCharacters = document.querySelector("#studyCharacters");

const characterAddress = "#/codepoint/";
const strokes = [];
let handwriting;
let matcher;
let animationFrame = 0;
let routeNumber = 0;
let openedHash = null;
let shownRow = null;
let sets = [];

function getZoom() {
  const xZoom = search.clientWidth / wrapper.offsetWidth;
  const yZoom = search.clientHeight / wrapper.offsetHeight;
  return Math.min(xZoom, yZoom);
}

function updateWrapperZoom() {
  if (search.hidden) return;
  const zoom = getZoom();
  wrapper.style.transform = `scale(${zoom}) translate(-50%, -50%)`;
  wrapper.style.webkitTransform = wrapper.style.transform;
}

function updateLayout() {
  const vertical = window.innerWidth < window.innerHeight;
  characterView.classList.toggle("short", window.innerWidth <= 480);
  characterView.classList.toggle("vertical", vertical);
  characterView.classList.toggle("horizontal", !vertical);
  if (vertical) characterView.prepend(orderPane);
  else characterView.append(orderPane);
  metadataBody.querySelectorAll(".control-label").forEach(formatLabel);
}

function addressOf(character) {
  return `${characterAddress}${character.codePointAt(0)}`;
}

function characterLink(character, className) {
  const link = document.createElement("a");
  link.className = className;
  link.href = addressOf(character);
  link.textContent = character;
  return link;
}

function refreshCandidates() {
  const candidates = matcher.match(strokes, 8);
  candidateOutput.replaceChildren(...candidates.map((character) => characterLink(character, "candidate")));
}

function clearPad() {
  strokes.length = 0;
  handwriting.clear();
  if (matcher) refreshCandidates();
}

function addStroke(stroke) {
  strokes.push(stroke);
  if (matcher) refreshCandidates();
}

function showSearch() {
  search.hidden = false;
  characterView.hidden = true;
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
  const animation = new makemeahanzi.Animation({ delay: 0.3, speed: 0.02 }, row.strokes, row.medians);
  let last = null;
  const advance = (now) => {
    // A hidden tab gets no frames: the pause is not a part of the animation.
    const elapsed = last === null ? 0 : Math.min(now - last, 100);
    last = now;
    const step = animation.step(elapsed * 60 / 1000);
    renderStrokeFrame(row, step);
    if (!step.complete) animationFrame = requestAnimationFrame(advance);
  };
  animationFrame = requestAnimationFrame(advance);
}

function lowerFirst(text) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function etymologyText(etymology) {
  const { type, hint, semantic, phonetic } = etymology;
  if (type === "ideographic" || type === "pictographic") {
    return hint ? `${type} - ${lowerFirst(hint)}` : type;
  }
  const meaning = `${semantic || "?"}${hint ? ` (${lowerFirst(hint)})` : ""}`;
  return `${type} - ${meaning} provides the meaning while ${phonetic || "?"} provides the pronunciation.`;
}

function linkCharacters(text) {
  return Array.from(text, (character) => (
    /\p{Script=Han}/u.test(character) ? characterLink(character, "link") : character
  ));
}

function formatLabel(heading) {
  const { label } = heading.dataset;
  heading.textContent = characterView.classList.contains("short") ? `${label.slice(0, 3)}:` : label;
}

function metadataField(label, value) {
  const field = document.createElement("div");
  field.className = "field";
  const heading = document.createElement("label");
  heading.className = "control-label";
  heading.dataset.label = label;
  formatLabel(heading);
  const body = document.createElement("div");
  body.className = "value";
  body.append(...linkCharacters(value || ""));
  field.append(heading, body);
  return field;
}

// A dependency is stored as "pinyin - definition". A missing pinyin is empty
// there, a missing definition is the word "undefined".
function dependencyText(dependency) {
  const separator = dependency.indexOf(" - ");
  const pinyin = dependency.slice(0, separator);
  const definition = dependency.slice(separator + 3);
  const known = [pinyin, definition === "undefined" ? "" : definition].filter(Boolean);
  return known.join(" - ") || "(unknown)";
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
  const dependency = node.type === "character" ? dependencies[node.value] : undefined;
  const text = document.createElement(dependency ? "a" : "div");
  text.className = dependency ? "text link" : "text";
  if (node.type === "compound") {
    text.textContent = lowerFirst(makemeahanzi.Decomposition.ids_data[node.value]?.label || "Compound");
  } else {
    text.textContent = dependency ? dependencyText(dependency) : "(unknown)";
  }
  if (dependency) text.href = addressOf(node.value);
  block.append(header, text);
  for (const child of node.children || []) block.append(renderDecomposition(child, dependencies));
  return block;
}

async function lookupCharacter(character) {
  const path = `/references/makemeahanzi-demo/public/characters/part-${character.codePointAt(0) >> 8}.txt`;
  const response = await fetch(path);
  if (response.status === 404) {
    throw new Error(`Make Me a Hanzi does not have this character, or its data is not installed (${path} was not found).`);
  }
  if (!response.ok) throw new Error(`the server answered ${response.status} for ${path}.`);
  const row = (await response.json()).find((item) => item.character === character);
  if (!row) throw new Error("Make Me a Hanzi does not have this character.");
  return row;
}

function fillCharacterView(character, metadata, decomposition, message) {
  document.querySelector("#metadataCharacter").textContent = character;
  document.querySelector("#decompositionCharacter").textContent = character;
  metadataBody.replaceChildren(...metadata);
  decompositionBody.replaceChildren(...decomposition);
  strokeOrder.replaceChildren();
  characterMessage.textContent = message;
  characterMessage.hidden = !message;
  decompositionPanel.hidden = Boolean(message);
  orderPane.hidden = Boolean(message);
}

function renderCharacter(row) {
  const metadata = [
    metadataField("Definition:", row.definition),
    metadataField("Pinyin:", row.pinyin.join(", ")),
    metadataField("Radical:", row.radical),
  ];
  if (row.etymology) metadata.push(metadataField("Formation:", etymologyText(row.etymology)));
  const tree = makemeahanzi.Decomposition.convertDecompositionToTree(row.decomposition);
  fillCharacterView(row.character, metadata, [renderDecomposition(tree, row.dependencies || {})], "");
  shownRow = row;
  animateCharacter(row);
}

async function showCharacter(character) {
  const number = routeNumber;
  search.hidden = true;
  characterView.hidden = false;
  fillCharacterView(character, [], [], "");
  try {
    const row = await lookupCharacter(character);
    if (number === routeNumber) renderCharacter(row);
  } catch (error) {
    console.error(error);
    if (number === routeNumber) fillCharacterView(character, [], [], `No data for ${character}: ${error.message}`);
  }
}

// Leaves the view before: its animation, its strokes and an answer still on the way.
function openCharacter() {
  openedHash = location.hash;
  routeNumber += 1;
  shownRow = null;
  cancelAnimationFrame(animationFrame);
  clearPad();
  if (!location.hash.startsWith(characterAddress)) {
    showSearch();
    return;
  }
  const codepoint = Number(location.hash.slice(characterAddress.length));
  if (Number.isInteger(codepoint) && codepoint > 0 && codepoint <= 0x10ffff) {
    showCharacter(String.fromCodePoint(codepoint));
  } else {
    search.hidden = true;
    characterView.hidden = false;
    fillCharacterView("?", [], [], "This address does not name a character.");
  }
}

// The address stays the same when the open character is chosen again.
function replayCharacter() {
  if (shownRow) animateCharacter(shownRow);
  else openCharacter();
}

document.querySelector(".clear.button").addEventListener("click", clearPad);
document.querySelector(".undo.button").addEventListener("click", () => {
  if (handwriting.strokeCount === 0) return;
  // A stroke that is still being drawn is on the pad, but not yet in the list.
  handwriting.undo();
  strokes.length = handwriting.strokeCount;
  if (matcher) refreshCandidates();
});
document.querySelector("#searchLink").addEventListener("click", (event) => {
  event.preventDefault();
  if (location.hash.startsWith(characterAddress)) location.hash = "";
});
document.addEventListener("click", (event) => {
  const link = event.target.closest(`a[href^="${characterAddress}"]`);
  if (link && link.hash === location.hash) replayCharacter();
});
window.addEventListener("resize", updateLayout);

async function loadSets() {
  try {
    const response = await fetch("/api/symbol-sets", { cache: "no-store" });
    if (!response.ok) {
      // The server says why, e.g. a folder of the sets that it has no permission to look into.
      const answer = await response.json().catch(() => null);
      throw new Error(answer?.error || `the server answered ${response.status}.`);
    }
    sets = (await response.json()).sets || [];
  } catch (error) {
    console.error(error);
    studyCharacters.textContent = `The sets could not be loaded: ${error.message}`;
    return;
  }
  for (const set of sets) setSelect.add(new Option(`${set.name} · ${set.characters.length}`, set.name));
  renderSet();
}

// The chosen set is recorded in the address alone; the list shows what stands there.
function addressedSet() {
  const name = new URLSearchParams(location.search).get("set");
  return sets.find((item) => item.name === name);
}

function renderSet() {
  const set = addressedSet();
  setSelect.value = set?.name || "";
  studyCharacters.replaceChildren(...(set?.characters || []).map((character) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = character;
    button.addEventListener("click", () => {
      const address = addressOf(character);
      if (location.hash === address) replayCharacter();
      else location.hash = address;
    });
    return button;
  }));
}
setSelect.addEventListener("change", () => {
  const url = new URL(location.href);
  if (setSelect.value) url.searchParams.set("set", setSelect.value);
  else url.searchParams.delete("set");
  history.replaceState(history.state, "", url);
  renderSet();
});
// The address is the only record of the chosen set and of the open character.
// popstate comes for every move through history, a followed link included;
// hashchange does not come in Firefox when ?set= differs as well. A link to the
// open character brings popstate too, so only another hash opens a view.
function route() {
  if ((addressedSet()?.name || "") !== setSelect.value) renderSet();
  if (location.hash !== openedHash) openCharacter();
}
window.addEventListener("popstate", route);

// ?character= only says what to open first. It moves into the address of the
// character, or a reload would come back to it from any other one.
function takeInitialCharacter() {
  const url = new URL(location.href);
  const initial = url.searchParams.get("character");
  if (initial === null) return;
  url.searchParams.delete("character");
  if (initial && !url.hash.startsWith(characterAddress)) url.hash = addressOf(initial);
  history.replaceState(history.state, "", url);
}

handwriting = new makemeahanzi.Handwriting(handwritingElement, addStroke);
new ResizeObserver(updateWrapperZoom).observe(search);
makemeahanzi.mediansPromise.then((medians) => {
  matcher = new makemeahanzi.Matcher(medians);
  refreshCandidates();
}).catch((error) => {
  console.error(error);
  const message = document.createElement("p");
  message.id = "candidateMessage";
  message.textContent = "The data for recognition could not be loaded.";
  candidateOutput.replaceChildren(message);
});
takeInitialCharacter();
updateLayout();
route();
loadSets();
