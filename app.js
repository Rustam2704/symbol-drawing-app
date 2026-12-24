import { getStroke } from "./vendor/perfect-freehand-package/package/dist/esm/index.mjs";

import { browserFiles, isSupportedFile, READ_ONLY_MESSAGE } from "./web/browser-files.js";
import { createAudioEffects } from "./modules/audio-effects.js";
import { createAsyncTaskQueue } from "./modules/async-task-queue.js";
import { queryAppElements } from "./modules/app-elements.js";
import { drawBrushStroke } from "./modules/brush-stroke-renderer.js";
import { fillCanvas, renderImageContained, resizeCanvasToDisplaySize } from "./modules/canvas-utils.js";
import { createSettingsStore, THEME_COLORS } from "./modules/app-settings.js";
import { findAutoCropBox } from "./modules/auto-crop.js";
import {
  clampPointToRect,
  cropTouchesImage,
  fitFileCropPreview,
  fitImagePreview,
  imageCropToPreviewRect,
  imageSquareToPreviewRect,
  makeCenteredSquare,
  makeRect,
  previewRectToImageCrop,
  previewSquareToImageCrop,
} from "./modules/crop-geometry.js";
import { renderAreaCropPreview, renderFileCropPreview } from "./modules/crop-preview-renderer.js";
import { createDeleteEffectController } from "./modules/delete-effect-controller.js";
import {
  createDeleteParticleData,
  createDeleteTrajectoryRenderer,
  createMissingDeleteRenderer,
} from "./modules/delete-trajectory-renderer.js";
import { createFrameScheduler } from "./modules/frame-scheduler.js";
import { createHistory } from "./modules/history.js";
import {
  canCropSourceItem,
  createApiUrl as apiUrl,
  createVersionedFileUrl,
  isSameFile,
  sortLibraryItems,
} from "./modules/library-utils.js";
import { createLibraryApi, isServerAbsent } from "./modules/library-api.js";
import { createLibraryRenderer } from "./modules/library-renderer.js";
import { createMediaLoader } from "./modules/media-loader.js";
import { createImageCropService } from "./modules/image-crop-service.js";
import { createKeyboardShortcutHandler } from "./modules/keyboard-shortcuts.js";
import { createPdfService } from "./modules/pdf-service.js";
import { createRequestGate } from "./modules/request-gate.js";
import { createSessionStore } from "./modules/session-store.js";
import { createSpriteAnimation } from "./modules/sprite-animation.js";
import { createStrokeLayer } from "./modules/stroke-layer.js";
import { calculateRangePercent, getErrorMessage, normalizeColor, shortenMiddle } from "./modules/ui-utils.js";

const {
  appShell,
  backgroundCanvas,
  canvas,
  deleteEffectCanvas,
  clearButton,
  gauntletCanvas,
  undoButton,
  timeGauntletCanvas,
  swapMenuButton,
  personalThemeButton,
  currentThemeButton,
  darkThemeButton,
  violetThemeButton,
  sunsetThemeButton,
  chooseFileButton,
  chooseBrowserFilesButton,
  appNotice,
  penSizeInput,
  penRangeControl,
  penThumbPreview,
  backgroundOpacityInput,
  backgroundScaleInput,
  penSizeValue,
  backgroundOpacityValue,
  backgroundScaleValue,
  gridToggle,
  backgroundToggle,
  pointerModeButton,
  handModeButton,
  brushModeButton,
  pressureModeButton,
  cropButton,
  fileCropButton,
  cropDialog,
  cropCanvas,
  applyCropButton,
  resetCropButton,
  closeCropButton,
  fileCropDialog,
  fileCropCanvas,
  closeFileCropButton,
  autoCropButton,
  applyFileCropButton,
  libraryTitle,
  folderPathInput,
  libraryList,
  refreshLibraryButton,
  sortByDateButton,
  sortByNameButton,
  colorSwatches,
  personalThemeButtons,
  colorPickerButton,
  colorPickerPanel,
  colorPickerField,
  colorPickerFieldThumb,
  colorPickerHue,
  colorPickerPreview,
  colorPickerHex,
  rangeInputs,
} = queryAppElements(document);
const backgroundContext = backgroundCanvas.getContext("2d");
const context = canvas.getContext("2d");
const cropContext = cropCanvas.getContext("2d");
const fileCropContext = fileCropCanvas.getContext("2d");
function reportError(error) {
  window.alert(getErrorMessage(error));
}

function showNotice(message = "") {
  appNotice.textContent = message;
  appNotice.hidden = !message;
}

const GAUNTLET_FRAME_SIZE = 80;
const GAUNTLET_FRAME_COUNT = 48;
const GAUNTLET_FRAME_DURATION = 10;
const gauntletAnimation = createSpriteAnimation({
  canvas: gauntletCanvas,
  source: "./assets/thanos_snap.png",
  frameSize: GAUNTLET_FRAME_SIZE,
  frameCount: GAUNTLET_FRAME_COUNT,
  frameDuration: GAUNTLET_FRAME_DURATION,
});
const timeGauntletAnimation = createSpriteAnimation({
  canvas: timeGauntletCanvas,
  source: "./assets/thanos_time.png",
  frameSize: GAUNTLET_FRAME_SIZE,
  frameCount: GAUNTLET_FRAME_COUNT,
  frameDuration: GAUNTLET_FRAME_DURATION,
});
const scheduleIdleWork = (callback) => {
  if ("requestIdleCallback" in window) {
    window.requestIdleCallback(callback, { timeout: 1000 });
  } else {
    window.setTimeout(callback, 0);
  }
};
const audioEffects = createAudioEffects({ schedulePrepare: scheduleIdleWork });

const settings = createSettingsStore();

const RANGE_POSITION_MAX = 1000;
const colorPickerState = { hue: 0, saturation: 0, value: 0, pendingColor: "#1f1d1a", target: "pen", themeKey: null };
const UI_THEME_PALETTES = Object.freeze({
  current: { paper: "#fbfaf7", panel: "#ffffff", ink: "#202124", line: "#d8d2c8", accent: "#237c6b", accentStrong: "#155e50", danger: "#b3342d" },
  dark: { paper: "#070707", panel: "#1a1a1a", ink: "#808080", line: "#4d4d4d", accent: "#4d4d4d", accentStrong: "#808080", danger: "#1a1a1a" },
  violet: { paper: "#07052f", panel: "#211052", ink: "#b8f4f2", line: "#44206c", accent: "#922b91", accentStrong: "#10c0e0", danger: "#641d68" },
  sunset: { paper: "#062c3c", panel: "#0a4457", ink: "#d7f3ee", line: "#126c83", accent: "#f48470", accentStrong: "#ffe0aa", danger: "#bd5e62" },
});

function exponentialRangeValue(position, centerValue) {
  return centerValue * (10 ** ((Number(position) / (RANGE_POSITION_MAX / 2)) - 1));
}

const state = {
  // The one pointer (finger, pen or mouse) that draws or moves the page; the others are ignored.
  activePointer: null,
  lastPoint: null,
  lastPanPoint: null,
  strokes: [],
  activeStroke: null,
  // The picture on the pad and the file it came from always change together.
  backgroundImage: null,
  sourceItem: null,
  backgroundFit: null,
  crop: null,
  pdfDocument: null,
  pdfPage: 1,
  pdfPageCount: 0,
  backgroundTransparency: Number(backgroundOpacityInput.value),
  backgroundScale: exponentialRangeValue(backgroundScaleInput.value, 1),
  showGrid: true,
  showBackground: true,
  penSize: exponentialRangeValue(penSizeInput.value, 10),
  backgroundOffsetX: 0,
  backgroundOffsetY: 0,
  toolMode: "pressure",
  libraryItems: [],
  librarySort: "date",
  libraryMode: "folder",
  libraryFolder: "",
  libraryLoading: false,
  fileSource: "local",
  serverAnswered: false,
  penColor: "#1f1d1a",
  recentColors: ["#1f1d1a", "#237c6b", "#b3342d"],
  theme: settings.readTheme(),
  themeBase: "current",
  personalThemePalette: null,
  menusSwapped: settings.readBoolean("symbolPracticeMenusSwapped"),
};

const history = createHistory();
const sessionStore = createSessionStore();
let sessionRestored = false;
// The picture of the last session until it is on the pad again or the user has opened another one.
let awaitedPicture = null;
let storageWarning = "";

function getStorageWarning({ reload, nextOpening }) {
  if (reload === "failed") {
    return "This drawing is too large for the browser to keep: after a reload its last strokes will be missing.";
  }
  if (nextOpening === "failed") {
    return "This drawing is too large for the browser to keep for the next time: once this tab is closed, its last strokes will be missing.";
  }
  return "";
}

// What the user made by hand outlives a reload, another page of the program and a closed tab.
function saveSession() {
  if (!sessionRestored) return;
  const item = state.sourceItem;
  const outcome = sessionStore.write({
    // While a deleted drawing flies back together, the pad itself is still empty.
    strokes: history.current.strokes,
    // The theme is a setting of all tabs, but the pens belong to the theme that is on here.
    penTheme: state.themeBase,
    penColor: state.penColor,
    recentColors: state.recentColors,
    folder: state.fileSource === "local" ? state.libraryFolder : "",
    picture: item && item.source !== "browser"
      ? {
          name: item.name,
          folder: item.folder,
          type: item.type,
          version: item.version,
          page: state.pdfPage,
          crop: state.crop,
          fit: state.backgroundFit,
          scale: backgroundScaleInput.value,
          offsetX: state.backgroundOffsetX,
          offsetY: state.backgroundOffsetY,
        }
      : awaitedPicture,
  });
  const warning = getStorageWarning(outcome);
  if (warning && warning !== storageWarning) showNotice(warning);
  storageWarning = warning;
}

function recordHistory(kind) {
  const node = history.record(kind, state.strokes);
  if (kind === "delete") {
    // How the picture lay under the strokes: on the empty pad it may be fitted anew.
    node.picture = { item: state.sourceItem, page: state.pdfPage, fit: state.backgroundFit };
  }
  updateUndoButton();
  saveSession();
  return node;
}

const FILE_CROP_PADDING = 40;

const cropState = {
  pointerId: null,
  selectionBefore: null,
  useFullImage: false,
  previewRect: null,
  startPoint: null,
  selection: null,
};

const fileCropState = {
  // The picture and the file this dialog was opened for. Whatever is loaded meanwhile, only
  // these are cut and saved.
  job: null,
  pointerId: null,
  selectionBefore: null,
  previewRect: null,
  centerPoint: null,
  selection: null,
};

function getPdfLibrary() {
  return (
    globalThis.pdfjsLib ||
    (typeof window !== "undefined" ? window.pdfjsLib : null) ||
    document.defaultView?.pdfjsLib
  );
}

function fitCanvasToContainer() {
  const workspace = canvas.parentElement;
  const displayWidth = Math.max(1, workspace.clientWidth);
  const displayHeight = Math.max(1, workspace.clientHeight);
  const displaySide = Math.max(displayWidth, displayHeight);
  for (const target of [backgroundCanvas, canvas]) {
    target.style.width = `${displaySide}px`;
    target.style.height = `${displaySide}px`;
  }
  const effectSide = displaySide;
  deleteEffectCanvas.style.width = `${effectSide}px`;
  deleteEffectCanvas.style.height = `${effectSide}px`;
  deleteTrajectoryRenderer.resize(
    effectSide,
    effectSide,
    window.devicePixelRatio || 1,
  );
}

function getCanvasScale(rect = canvas.getBoundingClientRect()) {
  return canvas.width / Math.max(1, rect.width);
}

function getPoint(event, rect = canvas.getBoundingClientRect()) {
  const scale = getCanvasScale(rect);
  return {
    x: (event.clientX - rect.left) * scale,
    y: (event.clientY - rect.top) * scale,
    time: event.timeStamp,
    pressure: event.pressure && event.pressure > 0 ? event.pressure : 0.55,
  };
}

// The pad is a square as large as the longer side of its window; this is the part that is seen.
function getVisibleArea() {
  const workspace = canvas.parentElement;
  const side = Math.max(1, workspace.clientWidth, workspace.clientHeight);
  return {
    width: (canvas.width * Math.max(1, workspace.clientWidth)) / side,
    height: (canvas.height * Math.max(1, workspace.clientHeight)) / side,
  };
}

function clearStrokeLayer() {
  context.clearRect(0, 0, canvas.width, canvas.height);
}

function clearBackgroundLayer() {
  backgroundContext.clearRect(0, 0, backgroundCanvas.width, backgroundCanvas.height);
}

function hexWithAlpha(hex, alpha) {
  const red = parseInt(hex.slice(1, 3), 16);
  const green = parseInt(hex.slice(3, 5), 16);
  const blue = parseInt(hex.slice(5, 7), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function getActiveThemePalette() {
  return state.personalThemePalette || UI_THEME_PALETTES[state.theme] || UI_THEME_PALETTES.current;
}

function updatePersonalThemeButtons() {
  const palette = getActiveThemePalette();
  personalThemeButtons.forEach((button) => {
    const key = button.dataset.themeColor;
    button.style.background = palette[key];
    button.classList.toggle(
      "active",
      !colorPickerPanel.hidden && colorPickerState.target === "theme" && colorPickerState.themeKey === key,
    );
  });
  const storedPersonalTheme = settings.readPersonalTheme();
  // Without a personal theme of its own the button starts one from the theme that is on.
  const previewPalette = state.theme === "personal" ? palette : storedPersonalTheme?.palette || palette;
  const previewKeys = ["paper", "panel", "accent", "accentStrong"];
  Array.from(personalThemeButton.children).forEach((swatch, index) => {
    swatch.style.background = previewPalette[previewKeys[index]];
  });
}

function applyPersonalThemePalette() {
  const palette = getActiveThemePalette();
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--paper", palette.paper);
  rootStyle.setProperty("--panel", palette.panel);
  rootStyle.setProperty("--ink", palette.ink);
  rootStyle.setProperty("--line", palette.line);
  rootStyle.setProperty("--accent", palette.accent);
  rootStyle.setProperty("--accent-strong", palette.accentStrong);
  rootStyle.setProperty("--danger", palette.danger);
  updatePersonalThemeButtons();
}

function drawPaper() {
  backgroundContext.fillStyle = getActiveThemePalette().paper;
  backgroundContext.fillRect(0, 0, backgroundCanvas.width, backgroundCanvas.height);
}

function drawGrid() {
  if (!state.showGrid) {
    return;
  }

  const palette = getActiveThemePalette();
  const shortSide = Math.min(canvas.width, canvas.height);
  const step = Math.max(36, Math.floor(shortSide / 8));
  const centerX = canvas.width / 2;
  const centerY = canvas.height / 2;

  backgroundContext.save();
  backgroundContext.strokeStyle = hexWithAlpha(palette.line, 0.32);
  backgroundContext.lineWidth = 1;
  backgroundContext.beginPath();

  for (let x = centerX % step; x < canvas.width; x += step) {
    backgroundContext.moveTo(x, 0);
    backgroundContext.lineTo(x, canvas.height);
  }

  for (let y = centerY % step; y < canvas.height; y += step) {
    backgroundContext.moveTo(0, y);
    backgroundContext.lineTo(canvas.width, y);
  }
  backgroundContext.stroke();

  backgroundContext.strokeStyle = hexWithAlpha(palette.accentStrong, 0.42);
  backgroundContext.beginPath();
  backgroundContext.moveTo(centerX, 0);
  backgroundContext.lineTo(centerX, canvas.height);
  backgroundContext.moveTo(0, centerY);
  backgroundContext.lineTo(canvas.width, centerY);
  backgroundContext.stroke();

  backgroundContext.strokeStyle = hexWithAlpha(palette.danger, 0.42);
  backgroundContext.beginPath();
  backgroundContext.moveTo(0, 0);
  backgroundContext.lineTo(canvas.width, canvas.height);
  backgroundContext.moveTo(canvas.width, 0);
  backgroundContext.lineTo(0, canvas.height);
  backgroundContext.stroke();
  backgroundContext.restore();
}

function drawBackgroundImage() {
  if (!state.backgroundImage || !state.showBackground) {
    return;
  }

  const image = state.backgroundImage;
  const crop = state.crop || { x: 0, y: 0, width: image.width, height: image.height };
  const fit = state.backgroundFit || getVisibleArea();
  const scale = Math.min(fit.width / crop.width, fit.height / crop.height) * state.backgroundScale;
  const width = crop.width * scale;
  const height = crop.height * scale;
  const x = (canvas.width - width) / 2 + state.backgroundOffsetX;
  const y = (canvas.height - height) / 2 + state.backgroundOffsetY;

  backgroundContext.save();
  backgroundContext.globalAlpha = 1 - state.backgroundTransparency;
  backgroundContext.drawImage(image, crop.x, crop.y, crop.width, crop.height, x, y, width, height);
  backgroundContext.restore();
}

function drawStroke(stroke, target) {
  // Below one canvas pixel the size still counts: on a wide pad a canvas pixel is more than one of the screen.
  const baseSize = Math.max(0.1, stroke.size);
  if (stroke.type === "brush") {
    drawBrushStroke(target, stroke, baseSize);
    return;
  }

  const options = { ...getFreehandOptions(stroke.type, baseSize), last: Boolean(stroke.complete) };
  const inputPoints = stroke.points.map((point) => [point.x, point.y, point.pressure || 0.5]);
  const outline = getStroke(inputPoints, options);
  if (!outline.length) return;

  target.save();
  target.fillStyle = stroke.color;
  target.beginPath();
  const firstPoint = outline[0];
  const secondPoint = outline[1] || firstPoint;
  target.moveTo(
    (firstPoint[0] + secondPoint[0]) / 2,
    (firstPoint[1] + secondPoint[1]) / 2,
  );
  for (let index = 1; index <= outline.length; index += 1) {
    const point = outline[index % outline.length];
    const nextPoint = outline[(index + 1) % outline.length];
    target.quadraticCurveTo(
      point[0],
      point[1],
      (point[0] + nextPoint[0]) / 2,
      (point[1] + nextPoint[1]) / 2,
    );
  }
  target.closePath();
  target.fill();
  target.restore();
}

function getFreehandOptions(type, size) {
  if (type === "pressure") {
    return {
      size,
      thinning: 0.72,
      smoothing: 0.58,
      streamline: 0.5,
      simulatePressure: false,
      start: { taper: 0, cap: true },
      end: { taper: 0, cap: true },
    };
  }

  return {
    size,
    thinning: 0.45,
    smoothing: 0.52,
    streamline: 0.45,
    simulatePressure: true,
    start: { taper: 0, cap: true },
    end: { taper: 0, cap: true },
  };
}

function drawBackgroundLayer() {
  clearBackgroundLayer();
  drawPaper();
  drawBackgroundImage();
  drawGrid();
}

const finishedStrokeLayer = createStrokeLayer({ width: canvas.width, height: canvas.height, drawStroke });

function drawStrokeLayer() {
  strokeDrawScheduler.cancel();
  const finishedStrokes = state.activeStroke
    ? state.strokes.filter((stroke) => stroke !== state.activeStroke)
    : state.strokes;
  clearStrokeLayer();
  context.drawImage(finishedStrokeLayer.show(finishedStrokes), 0, 0);
  if (state.activeStroke) drawStroke(state.activeStroke, context);
}

const strokeDrawScheduler = createFrameScheduler(drawStrokeLayer);
const backgroundDrawScheduler = createFrameScheduler(drawBackgroundLayer);
const scheduleBackgroundDraw = backgroundDrawScheduler.schedule;

function getDeleteBounds(strokes) {
  let minX = canvas.width;
  let minY = canvas.height;
  let maxX = 0;
  let maxY = 0;
  let hasPoints = false;
  for (const stroke of strokes) {
    // The widest line of any tool: the brush drawn slowly reaches 1.17 sizes to each side.
    const padding = stroke.size * 1.2 + 2;
    for (const point of stroke.points) {
      hasPoints = true;
      minX = Math.min(minX, point.x - padding);
      minY = Math.min(minY, point.y - padding);
      maxX = Math.max(maxX, point.x + padding);
      maxY = Math.max(maxY, point.y + padding);
    }
  }
  if (!hasPoints) return null;
  const x = Math.max(0, Math.floor(minX));
  const y = Math.max(0, Math.floor(minY));
  const right = Math.min(canvas.width, Math.ceil(maxX));
  const bottom = Math.min(canvas.height, Math.ceil(maxY));
  if (right <= x || bottom <= y) return null;
  return { x, y, width: right - x, height: bottom - y };
}

function createDeleteParticles(strokes) {
  const bounds = getDeleteBounds(strokes);
  if (!bounds) return null;
  const pixels = context.getImageData(bounds.x, bounds.y, bounds.width, bounds.height);
  return createDeleteParticleData(pixels, bounds.x, bounds.y);
}

function createDeleteRenderer() {
  try {
    return createDeleteTrajectoryRenderer({
      canvas: deleteEffectCanvas,
      assetUrl: "./assets/delete-trajectories-1000x1000-1000-js-wave-shift-010s.dtv",
      mapUrl: "./assets/delete-particle-map-1000x1000-1000-wave-shift-010s.dpm",
    });
  } catch (error) {
    console.warn("Deletions are shown without the animation.", error);
    return createMissingDeleteRenderer();
  }
}

const deleteTrajectoryRenderer = createDeleteRenderer();
deleteTrajectoryRenderer.ready.catch((error) => {
  console.warn("Deletions are shown without the animation.", error);
});
let layoutUpdatePending = false;

function flushPendingLayoutUpdate() {
  if (!layoutUpdatePending) return;
  layoutUpdatePending = false;
  layoutResizeScheduler.schedule();
}

const deleteEffects = createDeleteEffectController({
  drawStrokes: drawStrokeLayer,
  getCurrentHistoryNode: () => history.current,
  onFinish: flushPendingLayoutUpdate,
  renderer: deleteTrajectoryRenderer,
  effectType: "1000",
  setStrokes: (strokes) => {
    state.strokes = strokes;
  },
});

function playDeleteFeedback(deleteHistoryNode) {
  deleteHistoryNode.stopSound = audioEffects.playDeleteSound();
  gauntletAnimation.play();
}

function deleteAllStrokes() {
  if (deleteEffects.canRestartDelete(history.current.id)) {
    const deleteHistoryNode = recordHistory("delete");
    playDeleteFeedback(deleteHistoryNode);
    deleteEffects.restartDelete(deleteHistoryNode.parent.id, deleteHistoryNode);
    return;
  }
  finishActiveStroke();
  if (!state.strokes.length) {
    return;
  }

  const deletedStrokes = state.strokes;
  state.strokes = [];
  const deleteHistoryNode = recordHistory("delete");
  playDeleteFeedback(deleteHistoryNode);

  const particles = createDeleteParticles(deletedStrokes);
  drawStrokeLayer();
  deleteEffects.start(deleteHistoryNode, particles);
}

function updateUndoButton() {
  undoButton.disabled = !history.canUndo;
}

function updateRangeValues() {
  penSizeValue.textContent = `${state.penSize.toFixed(1)} px`;
  backgroundOpacityValue.textContent = `${(state.backgroundTransparency * 100).toFixed(1)}%`;
  backgroundScaleValue.textContent = `${state.backgroundScale.toFixed(state.backgroundScale < 1 ? 2 : 1)}x`;
}

function updatePenThumbPreview() {
  penThumbPreview.style.setProperty("--pen-progress", String(calculateRangePercent(penSizeInput) / 100));
  penThumbPreview.style.setProperty("--pen-preview-size", `${state.penSize}px`);
  penThumbPreview.style.setProperty("--pen-preview-color", state.penColor);
}

function hexToHsv(hex) {
  const value = normalizeColor(hex).slice(1);
  const red = parseInt(value.slice(0, 2), 16) / 255;
  const green = parseInt(value.slice(2, 4), 16) / 255;
  const blue = parseInt(value.slice(4, 6), 16) / 255;
  const maximum = Math.max(red, green, blue);
  const minimum = Math.min(red, green, blue);
  const delta = maximum - minimum;
  let hue = 0;
  if (delta) {
    if (maximum === red) hue = 60 * (((green - blue) / delta) % 6);
    else if (maximum === green) hue = 60 * (((blue - red) / delta) + 2);
    else hue = 60 * (((red - green) / delta) + 4);
  }
  return {
    hue: (hue + 360) % 360,
    saturation: maximum ? delta / maximum : 0,
    value: maximum,
  };
}

function hsvToHex(hue, saturation, value) {
  const chroma = value * saturation;
  const segment = ((hue % 360) + 360) % 360 / 60;
  const secondary = chroma * (1 - Math.abs((segment % 2) - 1));
  const pairs = [[chroma, secondary, 0], [secondary, chroma, 0], [0, chroma, secondary], [0, secondary, chroma], [secondary, 0, chroma], [chroma, 0, secondary]];
  const [red, green, blue] = pairs[Math.floor(segment) % 6];
  const match = value - chroma;
  return `#${[red, green, blue].map((channel) => Math.round((channel + match) * 255).toString(16).padStart(2, "0")).join("")}`;
}

function updateColorPickerVisuals() {
  const { hue, saturation, value } = colorPickerState;
  const color = hsvToHex(hue, saturation, value);
  colorPickerState.pendingColor = color;
  colorPickerField.style.setProperty("--picker-hue", `hsl(${hue} 100% 50%)`);
  colorPickerFieldThumb.style.left = `${saturation * 100}%`;
  colorPickerFieldThumb.style.top = `${(1 - value) * 100}%`;
  colorPickerFieldThumb.style.background = color;
  colorPickerHue.value = String(Math.round(hue));
  colorPickerPreview.style.background = color;
  colorPickerHex.value = color;
}

function openColorPicker(color = state.penColor, target = "pen", themeKey = null) {
  Object.assign(colorPickerState, hexToHsv(color), { target, themeKey });
  colorPickerPanel.hidden = false;
  colorPickerButton.setAttribute("aria-expanded", "true");
  updateColorPickerVisuals();
  updatePersonalThemeButtons();
}

function closeColorPicker({ apply = true } = {}) {
  if (colorPickerPanel.hidden) return;
  if (apply && colorPickerState.target === "theme" && colorPickerState.themeKey) {
    // Another tab may have changed the stored theme since this one read it.
    const stored = state.theme === "personal" ? settings.readPersonalTheme() : null;
    settings.writePersonalTheme(stored?.baseTheme || state.themeBase, {
      ...(stored?.palette || getActiveThemePalette()),
      [colorPickerState.themeKey]: colorPickerState.pendingColor,
    });
    setTheme("personal");
  } else if (apply) {
    setPenColor(colorPickerState.pendingColor);
  }
  colorPickerPanel.hidden = true;
  colorPickerButton.setAttribute("aria-expanded", "false");
  updatePersonalThemeButtons();
}

function updateRangeFill(input) {
  input.style.setProperty("--range-progress", `${calculateRangePercent(input)}%`);
}

function updateColorPalette() {
  colorSwatches.forEach((button, index) => {
    const color = state.recentColors[index] || "#1f1d1a";
    button.style.backgroundColor = color;
    button.classList.toggle("active", color === state.penColor);
    button.setAttribute("aria-label", `Use ${color}`);
  });
  updatePenThumbPreview();
}

function setPenColor(color) {
  const nextColor = normalizeColor(color);
  if (!/^#[0-9a-f]{6}$/.test(nextColor)) {
    return;
  }

  state.penColor = nextColor;
  if (!state.recentColors.includes(nextColor)) {
    state.recentColors = [nextColor, ...state.recentColors].slice(0, 3);
  }
  updateColorPalette();
  saveSession();
}

// Each theme has its own three pens. Only those are exchanged with the theme; a colour that
// the user mixed stays.
function exchangeThemePens(previousTheme, nextTheme) {
  if (previousTheme === nextTheme) return;
  const previousPens = THEME_COLORS[previousTheme].pens;
  const nextPens = THEME_COLORS[nextTheme].pens;
  const exchange = (color) => nextPens[previousPens.indexOf(color)] || color;
  state.recentColors = [...new Set([...state.recentColors.map(exchange), ...nextPens])].slice(0, 3);
  setPenColor(exchange(state.penColor));
}

function updateToggleButtons() {
  gridToggle.classList.toggle("active", state.showGrid);
  backgroundToggle.classList.toggle("active", state.showBackground);
  gridToggle.setAttribute("aria-pressed", String(state.showGrid));
  backgroundToggle.setAttribute("aria-pressed", String(state.showBackground));
}

function updateMenuSwap() {
  appShell.classList.toggle("menus-swapped", state.menusSwapped);
  swapMenuButton.classList.toggle("active", state.menusSwapped);
  swapMenuButton.setAttribute("aria-pressed", String(state.menusSwapped));
}

function setTheme(theme) {
  const previousBase = state.themeBase;
  if (theme === "personal") {
    let personalTheme = settings.readPersonalTheme();
    if (!personalTheme) {
      const baseTheme = Object.hasOwn(THEME_COLORS, state.theme) ? state.theme : "current";
      personalTheme = { baseTheme, palette: { ...UI_THEME_PALETTES[baseTheme] } };
      settings.writePersonalTheme(personalTheme.baseTheme, personalTheme.palette);
    }
    state.theme = "personal";
    state.themeBase = personalTheme.baseTheme;
    state.personalThemePalette = { ...personalTheme.palette };
  } else {
    state.theme = Object.hasOwn(THEME_COLORS, theme) ? theme : "current";
    state.themeBase = state.theme;
    state.personalThemePalette = { ...UI_THEME_PALETTES[state.theme] };
  }
  document.documentElement.dataset.theme = state.themeBase;
  [[personalThemeButton, "personal"], [currentThemeButton, "current"], [darkThemeButton, "dark"], [violetThemeButton, "violet"], [sunsetThemeButton, "sunset"]]
    .forEach(([button, buttonTheme]) => {
      const isActive = state.theme === buttonTheme;
      button.classList.toggle("active", isActive);
      button.setAttribute("aria-pressed", String(isActive));
    });

  settings.writeTheme(state.theme);
  applyPersonalThemePalette();

  exchangeThemePens(previousBase, state.themeBase);
  drawBackgroundLayer();
}

function setToolMode(mode) {
  state.toolMode = mode;
  pointerModeButton.classList.toggle("active", mode === "pointer");
  handModeButton.classList.toggle("active", mode === "hand");
  brushModeButton.classList.toggle("active", mode === "brush");
  pressureModeButton.classList.toggle("active", mode === "pressure");
  pointerModeButton.setAttribute("aria-pressed", String(mode === "pointer"));
  handModeButton.setAttribute("aria-pressed", String(mode === "hand"));
  brushModeButton.setAttribute("aria-pressed", String(mode === "brush"));
  pressureModeButton.setAttribute("aria-pressed", String(mode === "pressure"));
  updateCanvasCursor(false);
}

function updateCanvasCursor(isPanning) {
  if (state.toolMode === "hand") {
    canvas.style.cursor = isPanning ? "grabbing" : "url('./assets/hand-cursor.svg') 16 19, grab";
    return;
  }

  if (state.toolMode === "pressure") {
    canvas.style.cursor = "url('./assets/stylus-cursor.svg') 2 2, crosshair";
    return;
  }

  if (state.toolMode === "brush") {
    canvas.style.cursor = "url('./assets/calligraphy-brush-cursor.svg') 5 3, crosshair";
    return;
  }

  canvas.style.cursor = "crosshair";
}

function updateCropButtons() {
  const item = state.sourceItem;
  const isReadOnly = item?.source === "browser" && !browserFiles.canWrite(item);
  cropButton.disabled = !state.backgroundImage;
  fileCropButton.disabled = !state.backgroundImage || !canCropSourceItem(item) || isReadOnly;
  fileCropButton.title = state.backgroundImage && canCropSourceItem(item) && isReadOnly ? READ_ONLY_MESSAGE : "";
}

function getFolderPathTextWidth(text) {
  const measuringCanvas = getFolderPathTextWidth.canvas || document.createElement("canvas");
  getFolderPathTextWidth.canvas = measuringCanvas;
  const measuringContext = measuringCanvas.getContext("2d");
  measuringContext.font = window.getComputedStyle(folderPathInput).font;
  return measuringContext.measureText(text).width;
}

function updateFolderPathDisplay(forceFull = false) {
  const fullPath = state.libraryFolder || "";
  folderPathInput.title = state.fileSource === "browser"
    ? "Browsers do not expose the full local folder path."
    : fullPath;

  if (forceFull) {
    folderPathInput.value = fullPath;
    return;
  }
  // A path that is being typed is not touched.
  if (document.activeElement === folderPathInput) return;

  const style = window.getComputedStyle(folderPathInput);
  const horizontalPadding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const availableWidth = Math.max(20, (folderPathInput.clientWidth || 120) - horizontalPadding);
  folderPathInput.value = shortenMiddle(fullPath, availableWidth, getFolderPathTextWidth);
}

function setLibraryMode(mode) {
  state.libraryMode = mode;
  const isPdf = mode === "pdf";
  libraryTitle.textContent = isPdf ? "Pages" : "Images";
  sortByDateButton.disabled = isPdf;
  sortByNameButton.disabled = isPdf;
  folderPathInput.disabled = false;
  refreshLibraryButton.disabled = false;
}

function undoLastStroke() {
  if (state.activeStroke) {
    // The stroke under the pen is the last thing that was done.
    timeGauntletAnimation.play();
    audioEffects.playReverseSound();
    discardActiveStroke();
    return;
  }
  deleteEffects.settleReassembly();
  if (!history.canUndo) {
    return;
  }

  timeGauntletAnimation.play();
  audioEffects.playReverseSound();
  const { undoneNode, targetNode } = history.undo();
  undoneNode.stopSound?.();
  if (undoneNode.kind === "delete") putPictureBackUnderStrokes(undoneNode.picture);
  const effectHandled = deleteEffects.undo(undoneNode, targetNode);
  if (!effectHandled) {
    state.strokes = [...targetNode.strokes];
  }
  drawStrokeLayer();
  updateUndoButton();
  saveSession();
}

function putPictureBackUnderStrokes({ item, page, fit }) {
  if (item !== state.sourceItem || page !== state.pdfPage || fit === state.backgroundFit) return;
  state.backgroundFit = fit;
  drawBackgroundLayer();
}

function finishActiveStroke() {
  if (!state.activeStroke) return;
  state.activeStroke.complete = true;
  state.activeStroke = null;
  state.lastPoint = null;
  recordHistory("draw");
  drawStrokeLayer();
}

function discardActiveStroke() {
  if (!state.activeStroke) return;
  state.strokes = state.strokes.filter((stroke) => stroke !== state.activeStroke);
  state.activeStroke = null;
  state.lastPoint = null;
  drawStrokeLayer();
}

function releasePointer() {
  const { id } = state.activePointer;
  state.activePointer = null;
  if (state.lastPanPoint) {
    state.lastPanPoint = null;
    updateCanvasCursor(false);
    saveSession();
  }
  if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  flushPendingLayoutUpdate();
}

function startDrawing(event) {
  // Only the pen's tip, a finger and the left button draw.
  if (event.button !== 0) return;
  event.preventDefault();
  if (state.activePointer) {
    // The palm may touch the screen before the pen does: the pen takes over from it.
    const penAfterPalm = event.pointerType === "pen" && state.activePointer.type === "touch";
    if (!penAfterPalm) return;
    discardActiveStroke();
    releasePointer();
  }
  // Otherwise a slider or a field that was used last keeps taking the keys.
  document.activeElement?.blur?.();
  canvas.setPointerCapture(event.pointerId);
  state.activePointer = { id: event.pointerId, type: event.pointerType };

  if (state.toolMode === "hand") {
    state.lastPanPoint = getPoint(event);
    updateCanvasCursor(true);
    return;
  }

  deleteEffects.settleReassembly();
  const rect = canvas.getBoundingClientRect();
  const point = getPoint(event, rect);
  const scale = getCanvasScale(rect);
  state.lastPoint = point;
  state.activeStroke = {
    type: state.toolMode === "brush" ? "brush" : state.toolMode === "pressure" ? "pressure" : "freehand",
    color: state.penColor,
    size: state.penSize * scale,
    scale,
    points: [point],
  };
  state.strokes = [...state.strokes, state.activeStroke];
  drawStrokeLayer();
}

function continueDrawing(event) {
  if (event.pointerId !== state.activePointer?.id) return;
  event.preventDefault();

  if (state.lastPanPoint) {
    const point = getPoint(event);
    state.backgroundOffsetX += point.x - state.lastPanPoint.x;
    state.backgroundOffsetY += point.y - state.lastPanPoint.y;
    state.lastPanPoint = point;
    scheduleBackgroundDraw();
    return;
  }

  if (!state.activeStroke) return;
  const rect = canvas.getBoundingClientRect();
  const coalesced = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
  for (const sample of coalesced.length ? coalesced : [event]) {
    const point = getPoint(sample, rect);
    const previous = state.lastPoint;
    if (point.x === previous.x && point.y === previous.y && point.time === previous.time) continue;
    state.activeStroke.points.push(point);
    state.lastPoint = point;
  }
  strokeDrawScheduler.schedule();
}

function stopDrawing(event) {
  if (event.pointerId !== state.activePointer?.id) return;
  // The system takes a touch away when it turns out to be a gesture or a palm.
  if (event.type === "pointercancel" && state.activePointer.type === "touch") discardActiveStroke();
  else finishActiveStroke();
  releasePointer();
}

const mediaLoader = createMediaLoader();

const pdfService = createPdfService({
  pdfLibrary: getPdfLibrary(),
  workerSrc: "./vendor/pdf.worker.min.js",
  canvasToImage: mediaLoader.fromCanvas,
  askPassword: (wasWrong) => window.prompt(
    wasWrong ? "This password does not fit. Password of the PDF:" : "This PDF needs a password:",
  ),
});
const libraryApi = createLibraryApi({ createUrl: apiUrl });
const pdfThumbnailQueue = createAsyncTaskQueue({ concurrency: 2 });
const libraryRequestGate = createRequestGate();
const mediaLoadRequestGate = createRequestGate();
const pdfPageRequestGate = createRequestGate();
const imageCropService = createImageCropService();
const libraryRenderer = createLibraryRenderer({
  container: libraryList,
  getItemUrl: createVersionedFileUrl,
  onSelectItem: loadLibraryItem,
  onSelectPdfPage: setPdfPage,
  renderPdfThumbnail,
});

function setPdfDocument(documentProxy = null, pageCount = 0, pageNumber = 1) {
  pdfPageRequestGate.cancel();
  pdfThumbnailQueue.clear();
  const previousDocument = state.pdfDocument;
  state.pdfDocument = documentProxy;
  state.pdfPage = pageNumber;
  state.pdfPageCount = pageCount;
  if (previousDocument && previousDocument !== documentProxy) {
    pdfService.disposeDocument(previousDocument);
  }
}

async function chooseFileFromServer() {
  chooseFileButton.disabled = true;
  showNotice();

  try {
    const payload = await libraryApi.selectFile({
      dir: state.libraryFolder,
      x: Math.round(window.screenX + window.outerWidth / 2),
      y: Math.round(window.screenY + window.outerHeight / 2),
    });
    if (!payload.item) {
      return;
    }

    await loadLibrary(payload.folder);
    await loadLibraryItem(state.libraryItems.find((item) => isSameFile(item, payload.item)) || payload.item);
  } catch (error) {
    showNotice(getErrorMessage(error));
  } finally {
    chooseFileButton.disabled = false;
  }
}

// The button stays usable while the browser's own window is open: some systems never report
// that it was closed.
async function chooseFromBrowser(choose) {
  showNotice();
  try {
    if (await choose()) await loadLibrary();
  } catch (error) {
    if (error.name !== "AbortError") reportError(error);
  }
}

function setFileSource(source) {
  state.fileSource = source;
  const isBrowser = source === "browser";
  folderPathInput.readOnly = isBrowser;
  chooseFileButton.textContent = isBrowser ? "Choose folder" : "Choose image or PDF";
  chooseBrowserFilesButton.hidden = !isBrowser;
}

function setBackgroundScale(sliderValue) {
  backgroundScaleInput.value = sliderValue;
  state.backgroundScale = exponentialRangeValue(backgroundScaleInput.value, 1);
  updateRangeValues();
}

function applyLoadedBackground(image, item, saved = null) {
  awaitedPicture = null;
  state.backgroundImage = image;
  state.sourceItem = item;
  // Strokes were drawn over the picture as it lay then; an empty pad takes it as large as it can.
  state.backgroundFit = (history.current.strokes.length && saved?.fit) || getVisibleArea();
  if (saved?.scale) setBackgroundScale(saved.scale);
  state.crop = saved?.crop || null;
  state.showBackground = true;
  state.backgroundOffsetX = saved?.offsetX || 0;
  state.backgroundOffsetY = saved?.offsetY || 0;
  updateToggleButtons();
  updateCropButtons();
  drawBackgroundLayer();
  if (cropDialog.open) showCropDialogPicture();
  saveSession();
}

async function readItemImage(item) {
  const file = item.source === "browser" ? await browserFiles.getFile(item) : null;
  const url = createVersionedFileUrl(item);
  if (/\.svg$/i.test(item.name)) {
    return mediaLoader.fromSvgText(file ? await file.text() : await libraryApi.readText(url));
  }
  return file ? mediaLoader.fromFile(file) : mediaLoader.fromSource(url);
}

async function readItemBuffer(item) {
  if (item.source === "browser") return (await browserFiles.getFile(item)).arrayBuffer();
  return libraryApi.readBuffer(createVersionedFileUrl(item));
}

async function loadLibraryItem(item, saved = null) {
  const request = mediaLoadRequestGate.begin();
  if (item.type === "pdf" && state.pdfDocument && isSameFile(item, state.sourceItem)) {
    // Already open: back to its pages, at the page where the user was.
    showPdfPages();
    return;
  }

  try {
    if (item.type === "pdf") {
      const buffer = await readItemBuffer(item);
      if (!request.isCurrent()) return;
      const pdf = await pdfService.readBuffer(buffer, saved?.page);
      if (!request.isCurrent()) {
        pdfService.disposeDocument(pdf.documentProxy);
        return;
      }
      setPdfDocument(pdf.documentProxy, pdf.pageCount, pdf.pageNumber);
      showPdfPages();
      applyLoadedBackground(pdf.image, item, saved);
      return;
    }

    const image = await readItemImage(item);
    if (!request.isCurrent()) return;
    setPdfDocument();
    if (state.libraryMode === "pdf") renderLibrary();
    applyLoadedBackground(image, item, saved);
  } catch (error) {
    if (request.isCurrent() && error.name !== "AbortError") reportError(error);
  }
}

async function setPdfPage(pageNumber) {
  if (!state.pdfDocument) {
    return;
  }

  // The latest choice counts, also when it is the page that is still shown.
  const request = pdfPageRequestGate.begin();
  if (!state.showBackground) {
    state.showBackground = true;
    updateToggleButtons();
    drawBackgroundLayer();
  }
  const nextPage = Math.min(Math.max(Number(pageNumber) || 1, 1), state.pdfPageCount);
  if (nextPage === state.pdfPage) {
    return;
  }

  try {
    const image = await pdfService.renderPage(state.pdfDocument, nextPage);
    if (!request.isCurrent()) return;
    state.pdfPage = nextPage;
    applyLoadedBackground(image, state.sourceItem);
  } catch (error) {
    if (request.isCurrent()) reportError(error);
  }
}

function fitCropCanvas() {
  resizeCanvasToDisplaySize(cropCanvas, window.devicePixelRatio || 1);
}

function getPreviewRect() {
  const padding = 24 * (window.devicePixelRatio || 1);
  return fitImagePreview(state.backgroundImage, cropCanvas, padding);
}

function drawCropPreview() {
  if (!state.backgroundImage) {
    return;
  }

  const preview = getPreviewRect();
  cropState.previewRect = preview;
  const currentCrop = cropState.useFullImage ? null : state.crop;
  const selection = cropState.selection || imageCropToPreviewRect(currentCrop, cropState.previewRect);
  renderAreaCropPreview({
    canvas: cropCanvas,
    context: cropContext,
    image: state.backgroundImage,
    preview,
    selection,
    pixelRatio: window.devicePixelRatio || 1,
    background: getActiveThemePalette().paper,
  });
}

function getCropPoint(event) {
  const rect = cropCanvas.getBoundingClientRect();
  const ratioX = cropCanvas.width / rect.width;
  const ratioY = cropCanvas.height / rect.height;

  return {
    x: (event.clientX - rect.left) * ratioX,
    y: (event.clientY - rect.top) * ratioY,
  };
}

function showCropDialogPicture() {
  cropState.selection = null;
  cropState.pointerId = null;
  cropState.useFullImage = false;
  fitCropCanvas();
  drawCropPreview();
}

function openCropDialog() {
  if (!state.backgroundImage) {
    return;
  }

  cropDialog.showModal();
  applyCropButton.focus();
  showCropDialogPicture();
}

function fitFileCropCanvas() {
  resizeCanvasToDisplaySize(fileCropCanvas, window.devicePixelRatio || 1);
}

function getFileCropPreviewRect() {
  const padding = 24 * (window.devicePixelRatio || 1);
  return fitFileCropPreview(fileCropState.job.image, fileCropCanvas, FILE_CROP_PADDING, padding);
}

function getFileCropPoint(event) {
  const rect = fileCropCanvas.getBoundingClientRect();
  const ratioX = fileCropCanvas.width / rect.width;
  const ratioY = fileCropCanvas.height / rect.height;

  return {
    x: (event.clientX - rect.left) * ratioX,
    y: (event.clientY - rect.top) * ratioY,
  };
}

function drawFileCropPreview() {
  if (!fileCropState.job) {
    return;
  }

  const preview = getFileCropPreviewRect();
  fileCropState.previewRect = preview;
  renderFileCropPreview({
    canvas: fileCropCanvas,
    context: fileCropContext,
    image: fileCropState.job.image,
    preview,
    selection: fileCropState.selection,
    pixelRatio: window.devicePixelRatio || 1,
    background: getActiveThemePalette().paper,
  });
}

function setDefaultFileCropSelection() {
  const { image } = fileCropState.job;
  const side = Math.min(image.width, image.height) * 0.94;
  fileCropState.selection = imageSquareToPreviewRect(
    { x: (image.width - side) / 2, y: (image.height - side) / 2, width: side, height: side },
    fileCropState.previewRect,
  );
}

function openFileCropDialog() {
  if (fileCropButton.disabled) {
    return;
  }

  fileCropState.job = { item: state.sourceItem, image: state.backgroundImage };
  fileCropState.selection = null;
  fileCropState.pointerId = null;
  fileCropDialog.showModal();
  applyFileCropButton.focus();
  fitFileCropCanvas();
  fileCropState.previewRect = getFileCropPreviewRect();
  setDefaultFileCropSelection();
  drawFileCropPreview();
}

function applyAutoCrop() {
  const crop = findAutoCropBox({
    ...imageCropService.readPixels(fileCropState.job.image),
    padding: FILE_CROP_PADDING,
  });
  if (crop) fileCropState.selection = imageSquareToPreviewRect(crop, fileCropState.previewRect);
  else setDefaultFileCropSelection();
  drawFileCropPreview();
}

// Both ways of saving answer with the new file, the place of the original and, when the old
// file could not be removed, its name.
async function saveCropOnServer(item, dataUrl) {
  const payload = await libraryApi.cropImage({
    folder: item.folder,
    name: item.name,
    version: item.version,
    dataUrl,
  });
  const { name, folder, url, mtime, size, version, archivedPath, leftover } = payload;
  return { item: { ...item, name, folder, url, mtime, size, version }, archivedPath, leftover };
}

async function saveFileCrop() {
  const { job, selection, previewRect } = fileCropState;
  if (!job || !selection) {
    return;
  }

  const crop = previewSquareToImageCrop(selection, previewRect);
  if (crop.width < 8 || !cropTouchesImage(crop, job.image)) {
    reportError("The frame does not contain any part of the picture. Draw it over the character.");
    return;
  }

  applyFileCropButton.disabled = true;
  autoCropButton.disabled = true;
  const loadBeforeSaving = mediaLoadRequestGate.generation;

  try {
    const dataUrl = imageCropService.cropToDataUrl(job.image, crop, job.item.name);
    const saved = job.item.source === "browser"
      ? await browserFiles.saveCrop(job.item, dataUrl)
      : await saveCropOnServer(job.item, dataUrl);

    if (fileCropState.job === job) fileCropDialog.close();
    const [archiveFolder, archiveName] = saved.archivedPath.split(/[\\/]/).slice(-2);
    showNotice(
      `Cropped. The original is kept in the folder ${archiveFolder} as ${archiveName}.`
      + (saved.leftover ? ` ${saved.leftover} is in use and could not be removed.` : ""),
    );
    // The user may have closed the dialog and gone on to another picture meanwhile.
    if (mediaLoadRequestGate.generation === loadBeforeSaving && isSameFile(state.sourceItem, job.item)) {
      await loadLibraryItem(saved.item);
    }
    await loadLibrary();
  } catch (error) {
    reportError(error);
  } finally {
    applyFileCropButton.disabled = false;
    autoCropButton.disabled = false;
  }
}

function showPdfPages() {
  setLibraryMode("pdf");
  libraryRenderer.renderPdfPages(Array.from({ length: state.pdfPageCount }, (_, index) => index + 1));
}

async function renderPdfThumbnail(pageNumber, targetCanvas) {
  const documentProxy = state.pdfDocument;
  if (!documentProxy) {
    return;
  }

  try {
    const source = await pdfThumbnailQueue.run(() =>
      pdfService.renderPageCanvas(documentProxy, pageNumber, 0.28),
    );
    if (state.pdfDocument !== documentProxy) return;
    renderImageContained(targetCanvas, source, { pixelRatio: window.devicePixelRatio || 1 });
  } catch (error) {
    if (error.name === "AbortError") return;
    fillCanvas(targetCanvas, "#102024");
  }
}

function updateSortButtons() {
  for (const [button, mode] of [[sortByDateButton, "date"], [sortByNameButton, "name"]]) {
    button.classList.toggle("active", state.librarySort === mode);
    button.setAttribute("aria-pressed", String(state.librarySort === mode));
  }
}

function renderLibrary() {
  setLibraryMode("folder");
  updateFolderPathDisplay();
  updateSortButtons();
  if (state.fileSource === "browser" && !browserFiles.isActive()) {
    libraryRenderer.renderMessage("Choose a local folder to display its images and PDFs.");
    return;
  }
  libraryRenderer.renderItems(sortLibraryItems(state.libraryItems, state.librarySort));
}

function setLibrarySort(mode) {
  if (state.libraryMode === "pdf") {
    return;
  }
  state.librarySort = mode;
  if (state.libraryLoading) updateSortButtons();
  else renderLibrary();
}

let requestedLibrary = null;

function refreshLibrary() {
  // While a folder is being read, that one is meant, not the one before it.
  return state.libraryLoading ? loadLibrary(requestedLibrary.folder, requestedLibrary) : loadLibrary();
}

// The path and the list change together, and only when the folder has been read: after a
// failure the former folder is still there.
// Answers "read", "failed" or, when another folder was asked for meanwhile, "replaced".
async function loadLibrary(folder = state.libraryFolder, { fromLink = false } = {}) {
  const request = libraryRequestGate.begin();
  requestedLibrary = { folder, fromLink };
  state.libraryLoading = true;
  setLibraryMode("folder");
  libraryRenderer.renderMessage("Scanning images...");

  try {
    const isBrowser = state.fileSource === "browser";
    const result = isBrowser
      ? await browserFiles.scan()
      : await libraryApi.listImages(folder, { signal: request.signal, fromLink });
    if (!request.isCurrent()) return "replaced";
    state.serverAnswered ||= !isBrowser;
    state.libraryLoading = false;
    state.libraryFolder = result.folder;
    state.libraryItems = result.items;
    renderLibrary();
    if (isBrowser && !result.writable) showNotice(READ_ONLY_MESSAGE);
    saveSession();
    return "read";
  } catch (error) {
    if (!request.isCurrent()) return "replaced";
    state.libraryLoading = false;
    if (isServerAbsent(error) && !state.serverAnswered) {
      // The page is open without the program's server, as on the public site.
      setFileSource("browser");
    } else {
      showNotice(getErrorMessage(error));
    }
    renderLibrary();
    return "failed";
  }
}

clearButton.addEventListener("click", deleteAllStrokes);
const handleKeyboardShortcut = createKeyboardShortcutHandler({
  onClear: deleteAllStrokes,
  onUndo: undoLastStroke,
  isBlocked: () => cropDialog.open || fileCropDialog.open,
});
window.addEventListener("keydown", handleKeyboardShortcut);

undoButton.addEventListener("click", undoLastStroke);

swapMenuButton.addEventListener("click", () => {
  state.menusSwapped = !state.menusSwapped;
  settings.writeBoolean("symbolPracticeMenusSwapped", state.menusSwapped);
  updateMenuSwap();
});

[[personalThemeButton, "personal"], [currentThemeButton, "current"], [darkThemeButton, "dark"], [violetThemeButton, "violet"], [sunsetThemeButton, "sunset"]]
  .forEach(([button, theme]) => button.addEventListener("click", () => setTheme(theme)));

rangeInputs.forEach((input) => {
  input.addEventListener("input", () => updateRangeFill(input));
  updateRangeFill(input);
});

function setPenRangeAdjusting(adjusting) {
  penRangeControl.classList.toggle("adjusting", adjusting);
}

penSizeInput.addEventListener("pointerdown", () => setPenRangeAdjusting(true));
penSizeInput.addEventListener("keydown", () => setPenRangeAdjusting(true));
penSizeInput.addEventListener("keyup", () => setPenRangeAdjusting(false));
penSizeInput.addEventListener("blur", () => setPenRangeAdjusting(false));
window.addEventListener("pointerup", () => setPenRangeAdjusting(false));
window.addEventListener("pointercancel", () => setPenRangeAdjusting(false));

colorSwatches.forEach((button) => {
  button.addEventListener("click", () => {
    // This choice replaces the one that was being made in the palette.
    const color = state.recentColors[Number(button.dataset.colorIndex)];
    closeColorPicker({ apply: false });
    setPenColor(color);
  });
});

colorPickerButton.addEventListener("click", () => {
  const wasPenPalette = !colorPickerPanel.hidden && colorPickerState.target === "pen";
  closeColorPicker();
  if (!wasPenPalette) openColorPicker(state.penColor, "pen");
});

personalThemeButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const key = button.dataset.themeColor;
    closeColorPicker();
    // These colours belong to the personal theme. An existing one is shown first, so that it is
    // continued and not replaced by a copy of the theme that is on.
    if (state.theme !== "personal" && settings.readPersonalTheme()) setTheme("personal");
    openColorPicker(getActiveThemePalette()[key], "theme", key);
  });
});

function updateColorFromField(event) {
  const rect = colorPickerField.getBoundingClientRect();
  colorPickerState.saturation = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  colorPickerState.value = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
  updateColorPickerVisuals();
}

colorPickerField.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  colorPickerField.setPointerCapture(event.pointerId);
  updateColorFromField(event);
});
colorPickerField.addEventListener("pointermove", (event) => {
  if (colorPickerField.hasPointerCapture(event.pointerId)) updateColorFromField(event);
});

colorPickerField.tabIndex = 0;
colorPickerField.addEventListener("keydown", (event) => {
  const step = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02] }[event.key];
  if (!step) return;
  event.preventDefault();
  colorPickerState.saturation = Math.max(0, Math.min(1, colorPickerState.saturation + step[0]));
  colorPickerState.value = Math.max(0, Math.min(1, colorPickerState.value + step[1]));
  updateColorPickerVisuals();
});

colorPickerHue.addEventListener("input", () => {
  colorPickerState.hue = Number(colorPickerHue.value);
  updateColorPickerVisuals();
});

colorPickerHex.addEventListener("input", () => {
  const color = normalizeColor(colorPickerHex.value);
  if (!/^#[0-9a-f]{6}$/.test(color)) return;
  Object.assign(colorPickerState, hexToHsv(color));
  updateColorPickerVisuals();
});
// Text that is not a colour gives way to the colour that is chosen.
colorPickerHex.addEventListener("blur", updateColorPickerVisuals);

// Before the pad gets the event: the first stroke after the choice has the new colour.
document.addEventListener("pointerdown", (event) => {
  if (
    !colorPickerPanel.contains(event.target)
    && !event.target.closest(".color-swatch, .personal-theme-colors")
  ) {
    closeColorPicker();
  }
}, { capture: true });

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeColorPicker({ apply: false });
});

chooseFileButton.addEventListener("click", () => {
  if (state.fileSource === "browser") chooseFromBrowser(browserFiles.chooseFolder);
  else chooseFileFromServer();
});
chooseBrowserFilesButton.addEventListener("click", () => chooseFromBrowser(browserFiles.chooseFiles));

refreshLibraryButton.addEventListener("click", () => {
  showNotice();
  if (state.fileSource === "browser" && !browserFiles.canRescan()) chooseFromBrowser(browserFiles.chooseFolder);
  else refreshLibrary();
});

// A picture or a PDF can also be dropped on the page.
document.addEventListener("dragover", (event) => {
  if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
});
document.addEventListener("drop", (event) => {
  const files = Array.from(event.dataTransfer?.files || []);
  if (!files.length) return;
  event.preventDefault();
  if (cropDialog.open || fileCropDialog.open) return;
  const file = files.find(isSupportedFile);
  showNotice(file ? "" : "Only pictures and PDF files can be opened.");
  if (file) loadLibraryItem(browserFiles.makeSingleItem(file));
});

folderPathInput.addEventListener("focus", () => {
  updateFolderPathDisplay(true);
  folderPathInput.select();
});

folderPathInput.addEventListener("blur", () => {
  if (state.fileSource === "browser") {
    updateFolderPathDisplay();
    return;
  }
  const nextFolder = folderPathInput.value.trim();
  if (nextFolder && nextFolder !== state.libraryFolder) {
    showNotice();
    loadLibrary(nextFolder);
    return;
  }
  updateFolderPathDisplay();
});

folderPathInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    folderPathInput.blur();
  }
});

sortByDateButton.addEventListener("click", () => setLibrarySort("date"));
sortByNameButton.addEventListener("click", () => setLibrarySort("name"));

penSizeInput.addEventListener("input", () => {
  state.penSize = exponentialRangeValue(penSizeInput.value, 10);
  updateRangeValues();
  updatePenThumbPreview();
});

backgroundOpacityInput.addEventListener("input", () => {
  state.backgroundTransparency = Number(backgroundOpacityInput.value);
  updateRangeValues();
  scheduleBackgroundDraw();
});

backgroundScaleInput.addEventListener("input", () => {
  const nextScale = exponentialRangeValue(backgroundScaleInput.value, 1);
  // The point in the middle of the pad stays there, so a moved picture cannot leave the pad.
  state.backgroundOffsetX *= nextScale / state.backgroundScale;
  state.backgroundOffsetY *= nextScale / state.backgroundScale;
  state.backgroundScale = nextScale;
  updateRangeValues();
  scheduleBackgroundDraw();
});
backgroundScaleInput.addEventListener("change", saveSession);

gridToggle.addEventListener("click", () => {
  state.showGrid = !state.showGrid;
  updateToggleButtons();
  drawBackgroundLayer();
});

backgroundToggle.addEventListener("click", () => {
  state.showBackground = !state.showBackground;
  updateToggleButtons();
  drawBackgroundLayer();
});

pointerModeButton.addEventListener("click", () => setToolMode("pointer"));
handModeButton.addEventListener("click", () => setToolMode("hand"));
brushModeButton.addEventListener("click", () => setToolMode("brush"));
pressureModeButton.addEventListener("click", () => setToolMode("pressure"));

cropButton.addEventListener("click", openCropDialog);
fileCropButton.addEventListener("click", openFileCropDialog);

closeCropButton.addEventListener("click", () => {
  cropDialog.close();
});

closeFileCropButton.addEventListener("click", () => {
  fileCropDialog.close();
});

resetCropButton.addEventListener("click", () => {
  cropState.selection = null;
  cropState.useFullImage = true;
  drawCropPreview();
});

applyCropButton.addEventListener("click", () => {
  cropDialog.close();
  if (cropState.selection) {
    state.crop = previewRectToImageCrop(cropState.selection, cropState.previewRect, state.backgroundImage);
  } else if (cropState.useFullImage && state.crop) {
    state.crop = null;
  } else {
    // The area is the same, so the picture stays where the user has put it.
    return;
  }
  state.backgroundOffsetX = 0;
  state.backgroundOffsetY = 0;
  drawBackgroundLayer();
  saveSession();
});

cropCanvas.addEventListener("pointerdown", (event) => {
  if (!state.backgroundImage || cropState.pointerId !== null || event.button !== 0) {
    return;
  }

  event.preventDefault();
  cropCanvas.setPointerCapture(event.pointerId);
  cropState.pointerId = event.pointerId;
  cropState.selectionBefore = cropState.selection;
  cropState.startPoint = clampPointToRect(getCropPoint(event), cropState.previewRect);
});

cropCanvas.addEventListener("pointermove", (event) => {
  if (event.pointerId !== cropState.pointerId) {
    return;
  }

  event.preventDefault();
  const point = clampPointToRect(getCropPoint(event), cropState.previewRect);
  const selection = makeRect(cropState.startPoint, point);
  // A tap is not a selection.
  const isSelection = Math.min(selection.width, selection.height) > 6;
  cropState.selection = isSelection ? selection : cropState.selectionBefore;
  drawCropPreview();
});

function endCropSelection(event) {
  if (event.pointerId !== cropState.pointerId) return;
  cropState.pointerId = null;
  if (event.type === "pointercancel") {
    cropState.selection = cropState.selectionBefore;
    drawCropPreview();
  }
}
cropCanvas.addEventListener("pointerup", endCropSelection);
cropCanvas.addEventListener("pointercancel", endCropSelection);
cropCanvas.addEventListener("lostpointercapture", endCropSelection);

fileCropDialog.addEventListener("close", () => {
  fileCropState.job = null;
});

autoCropButton.addEventListener("click", applyAutoCrop);
applyFileCropButton.addEventListener("click", saveFileCrop);

fileCropCanvas.addEventListener("pointerdown", (event) => {
  if (!fileCropState.job || fileCropState.pointerId !== null || event.button !== 0) {
    return;
  }

  event.preventDefault();
  fileCropCanvas.setPointerCapture(event.pointerId);
  fileCropState.pointerId = event.pointerId;
  fileCropState.selectionBefore = fileCropState.selection;
  fileCropState.centerPoint = clampPointToRect(getFileCropPoint(event), fileCropState.previewRect);
});

fileCropCanvas.addEventListener("pointermove", (event) => {
  if (event.pointerId !== fileCropState.pointerId) {
    return;
  }

  event.preventDefault();
  const point = clampPointToRect(getFileCropPoint(event), fileCropState.previewRect);
  const side = Math.max(
    Math.abs(point.x - fileCropState.centerPoint.x),
    Math.abs(point.y - fileCropState.centerPoint.y),
  ) * 2;
  const minimumSide = 8 * (window.devicePixelRatio || 1);
  // A tap is not a selection: the frame that was there stays.
  fileCropState.selection = side >= minimumSide
    ? makeCenteredSquare(fileCropState.centerPoint, side, fileCropState.previewRect, minimumSide)
    : fileCropState.selectionBefore;
  drawFileCropPreview();
});

function endFileCropSelection(event) {
  if (event.pointerId !== fileCropState.pointerId) return;
  fileCropState.pointerId = null;
  if (event.type === "pointercancel") {
    fileCropState.selection = fileCropState.selectionBefore;
    drawFileCropPreview();
  }
}
fileCropCanvas.addEventListener("pointerup", endFileCropSelection);
fileCropCanvas.addEventListener("pointercancel", endFileCropSelection);
fileCropCanvas.addEventListener("lostpointercapture", endFileCropSelection);

canvas.addEventListener("pointerdown", startDrawing);
canvas.addEventListener("pointermove", continueDrawing);
canvas.addEventListener("pointerup", stopDrawing);
canvas.addEventListener("pointercancel", stopDrawing);
canvas.addEventListener("lostpointercapture", stopDrawing);
canvas.addEventListener("contextmenu", (event) => {
  // A pen held still, or a long touch, is not a request for the browser's menu.
  if (state.activePointer) event.preventDefault();
});
for (const target of [canvas, backgroundCanvas]) {
  // The system took the picture's memory away and gave it back empty.
  target.addEventListener("contextrestored", () => {
    finishedStrokeLayer.invalidate();
    drawBackgroundLayer();
    drawStrokeLayer();
  });
}

function updateLayoutAfterResize() {
  if (deleteEffects.isActive() || state.activePointer) {
    layoutUpdatePending = true;
    return;
  }
  layoutUpdatePending = false;
  fitCanvasToContainer();
  updateFolderPathDisplay();
  if (state.backgroundImage && !state.strokes.length) {
    // With strokes on the pad the picture keeps its size: they are drawn over it.
    state.backgroundFit = getVisibleArea();
    drawBackgroundLayer();
  }
  if (cropDialog.open) {
    const crop = cropState.selection
      && previewRectToImageCrop(cropState.selection, cropState.previewRect, state.backgroundImage);
    fitCropCanvas();
    cropState.selection = crop && imageCropToPreviewRect(crop, getPreviewRect());
    drawCropPreview();
  }
  if (fileCropDialog.open) {
    const crop = previewSquareToImageCrop(fileCropState.selection, fileCropState.previewRect);
    fitFileCropCanvas();
    fileCropState.previewRect = getFileCropPreviewRect();
    fileCropState.selection = imageSquareToPreviewRect(crop, fileCropState.previewRect);
    drawFileCropPreview();
  }
}

const layoutResizeScheduler = createFrameScheduler(updateLayoutAfterResize);
window.addEventListener("resize", layoutResizeScheduler.schedule);
// The pad also changes its size when only the panels around it do.
new ResizeObserver(layoutResizeScheduler.schedule).observe(canvas.parentElement);

function restoreDrawing(session) {
  if (!session) return;
  for (const stroke of session.strokes) {
    state.strokes = [...state.strokes, stroke];
    history.record("draw", state.strokes);
  }
  if (session.recentColors) state.recentColors = session.recentColors;
  if (session.penColor) setPenColor(session.penColor);
  // Another tab may have changed the theme since these pens were stored.
  if (session.penTheme) exchangeThemePens(session.penTheme, state.themeBase);
  awaitedPicture = session.picture;
  drawStrokeLayer();
}

async function openFirstFolder(session) {
  const linkedFolder = new URLSearchParams(window.location.search).get("folder");
  if (linkedFolder) {
    // Only this visit was asked for by the link; a later reload continues where the user was.
    window.history.replaceState(null, "", window.location.pathname);
    // The names of a generated set begin with the numbers of its characters in the text.
    state.librarySort = "name";
    if (await loadLibrary(linkedFolder, { fromLink: true }) !== "failed") return;
  }

  const result = await loadLibrary(session?.folder || "");
  if (result === "failed" && session?.folder && state.fileSource === "local") await loadLibrary("");
}

// The picture belongs to the drawing, whichever folder the list shows.
async function restorePicture(saved) {
  if (!saved || state.fileSource !== "local") return;
  const findIn = (items) => items.find((item) => (
    item.name === saved.name && item.folder === saved.folder && item.type === saved.type
  ));
  let item = findIn(state.libraryItems);
  try {
    item ||= findIn((await libraryApi.listImages(saved.folder)).items);
  } catch (error) {
    if (!isServerAbsent(error)) awaitedPicture = null;
    console.warn("The picture of the last session was not found.", error);
    return;
  }
  // A picture that the user has chosen meanwhile is not replaced.
  if (state.sourceItem || mediaLoadRequestGate.generation) return;
  if (!item) {
    awaitedPicture = null;
    return;
  }
  // The area, the size and the place were chosen on the file as it was then.
  const isChanged = saved.version && saved.version !== item.version;
  await loadLibraryItem(item, isChanged ? { page: saved.page } : saved);
}

const session = sessionStore.read();
setFileSource("local");
setTheme(state.theme);
updateMenuSwap();
fitCanvasToContainer();
updateRangeValues();
updateColorPalette();
updateToggleButtons();
setToolMode("pressure");
updateCropButtons();
restoreDrawing(session);
updateUndoButton();
sessionRestored = true;
openFirstFolder(session).then(() => restorePicture(session?.picture));
