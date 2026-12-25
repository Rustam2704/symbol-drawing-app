import { getStroke } from "./vendor/perfect-freehand-package/package/dist/esm/index.mjs";

import { browserFiles, isSupportedFile, READ_ONLY_MESSAGE } from "./web/browser-files.js";
import { createAudioEffects } from "./modules/audio-effects.js";
import { queryAppElements } from "./modules/app-elements.js";
import { drawBrushStroke } from "./modules/brush-stroke-renderer.js";
import { fillCanvas, renderImageContained, resizeCanvasToDisplaySize } from "./modules/canvas-utils.js";
import { createSettingsStore, THEME_COLORS } from "./modules/app-settings.js";
import { findAutoCropBox } from "./modules/auto-crop.js";
import {
  createCropFrame,
  makeCornerFrame,
  makeSquareFrame,
  roundAreaFrame,
  roundSquareFrame,
} from "./modules/crop-frame.js";
import {
  cropTouchesImage,
  fitFileCropPreview,
  fitImagePreview,
  imageCropToPreviewRect,
  imageSquareToPreviewRect,
} from "./modules/crop-geometry.js";
import { renderAreaCropPreview, renderFileCropPreview } from "./modules/crop-preview-renderer.js";
import { createDeleteEffectController } from "./modules/delete-effect-controller.js";
import {
  createDeleteParticleData,
  createDeleteTrajectoryRenderer,
  createMissingDeleteRenderer,
} from "./modules/delete-trajectory-renderer.js";
import { createFolderChoice } from "./modules/folder-choice.js";
import { createFolderPathField } from "./modules/folder-path-field.js";
import { createFrameScheduler } from "./modules/frame-scheduler.js";
import { createHistory } from "./modules/history.js";
import {
  canCropSourceItem,
  createApiUrl as apiUrl,
  createVersionedFileUrl,
  isFolderOfItem,
  isSameFile,
  sortLibraryItems,
} from "./modules/library-utils.js";
import { createLibraryApi, isServerAbsent } from "./modules/library-api.js";
import { createLibraryPanel } from "./modules/library-panel.js";
import { createLibraryRenderer } from "./modules/library-renderer.js";
import { createMediaLoader } from "./modules/media-loader.js";
import { createNoticeLine } from "./modules/notice-line.js";
import { createImageCropService } from "./modules/image-crop-service.js";
import { createKeyboardShortcutHandler } from "./modules/keyboard-shortcuts.js";
import { createPdfService } from "./modules/pdf-service.js";
import { createPictureLayout } from "./modules/picture-layout.js";
import { createRangeSlider, watchPress } from "./modules/range-slider.js";
import { createRequestGate } from "./modules/request-gate.js";
import { createSessionStore } from "./modules/session-store.js";
import { createSpriteAnimation } from "./modules/sprite-animation.js";
import { createStrokeLayer } from "./modules/stroke-layer.js";
import { ensureTabIdentity } from "./modules/tab-identity.js";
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
  pageNav,
  appNotice,
  padNotice,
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
} = queryAppElements(document);
const backgroundContext = backgroundCanvas.getContext("2d");
const context = canvas.getContext("2d");
const cropContext = cropCanvas.getContext("2d");
const fileCropContext = fileCropCanvas.getContext("2d");
function reportError(error) {
  window.alert(getErrorMessage(error));
}

const noticeLine = createNoticeLine({
  show(text) {
    appNotice.textContent = text;
    appNotice.hidden = !text;
  },
  // On the pad: the user looks there while drawing, and the panel may be off the screen.
  showState(text) {
    padNotice.textContent = text;
    padNotice.hidden = !text;
  },
});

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
const colorPickerState = { hue: 0, saturation: 0, value: 0, pendingColor: "#1f1d1a", target: { kind: "pen" } };
const UI_THEME_PALETTES = Object.freeze({
  current: { paper: "#fbfaf7", panel: "#ffffff", ink: "#202124", line: "#d8d2c8", accent: "#237c6b", accentStrong: "#155e50", danger: "#b3342d" },
  dark: { paper: "#070707", panel: "#1a1a1a", ink: "#808080", line: "#4d4d4d", accent: "#4d4d4d", accentStrong: "#808080", danger: "#1a1a1a" },
  violet: { paper: "#07052f", panel: "#211052", ink: "#b8f4f2", line: "#44206c", accent: "#922b91", accentStrong: "#10c0e0", danger: "#641d68" },
  sunset: { paper: "#062c3c", panel: "#0a4457", ink: "#d7f3ee", line: "#126c83", accent: "#f48470", accentStrong: "#ffe0aa", danger: "#bd5e62" },
});

function exponentialRangeValue(position, centerValue) {
  return centerValue * (10 ** ((Number(position) / (RANGE_POSITION_MAX / 2)) - 1));
}

function exponentialRangePosition(value, centerValue) {
  return Math.round((Math.log10(value / centerValue) + 1) * (RANGE_POSITION_MAX / 2));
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
  // The file that a crop has put in the place of `sourceItem`, until it is on the pad itself.
  replacement: null,
  pdfDocument: null,
  pdfPage: 1,
  pdfPageCount: 0,
  showGrid: true,
  showBackground: true,
  toolMode: "pressure",
  // The files of the folder that was read last. Which folder is wanted is asked of folderChoice.
  libraryItems: [],
  librarySort: "date",
  fileSource: "local",
  serverAnswered: false,
  penColor: "#1f1d1a",
  recentColors: ["#1f1d1a", "#237c6b", "#b3342d"],
  theme: settings.readTheme(),
  themeBase: "current",
  personalThemePalette: null,
  menusSwapped: settings.readBoolean("symbolPracticeMenusSwapped"),
};

const penSizeSlider = createRangeSlider({
  input: penSizeInput,
  label: penSizeValue,
  toValue: (position) => exponentialRangeValue(position, 10),
  format: (size) => `${size.toFixed(1)} px`,
  onInput: updatePenThumbPreview,
});
const backgroundTransparencySlider = createRangeSlider({
  input: backgroundOpacityInput,
  label: backgroundOpacityValue,
  format: (transparency) => `${(transparency * 100).toFixed(1)}%`,
  onInput: () => scheduleBackgroundDraw(),
});
const backgroundScaleSlider = createRangeSlider({
  input: backgroundScaleInput,
  label: backgroundScaleValue,
  toValue: (position) => exponentialRangeValue(position, 1),
  format: (scale) => `${scale.toFixed(scale < 1 ? 2 : 1)}x`,
  onInput: () => {
    if (pictureLayout.setZoom(backgroundScaleSlider.value)) scheduleBackgroundDraw();
  },
  onPress: () => pictureLayout.beginChange(),
  // Nobody has chosen a scale: the picture lies as before the press, in the stored drawing too,
  // which may have been stored with a scale of the press meanwhile.
  onCancel: () => {
    pictureLayout.cancelChange();
    // The slider is back where the press began. The picture may lie otherwise: another one came
    // meanwhile, or a stroke was drawn over it where the press had brought it.
    showPictureScale();
    scheduleBackgroundDraw();
    saveSession();
  },
});

const history = createHistory();
const pictureLayout = createPictureLayout();
const sessionStore = createSessionStore({ tab: ensureTabIdentity() });
const session = sessionStore.read();
const folderChoice = createFolderChoice({
  rememberedFolder: session?.folder,
  canReadPaths: () => state.fileSource === "local",
});
let sessionRestored = false;
// The picture of the last session until it is on the pad again or the user has opened another one.
let awaitedPicture = null;

// `stored` tells how many strokes the records hold that stay when the present drawing found no room:
// not always all but the last ones, since a deleted drawing that was brought back is stored anew.
function getStorageWarning({ reload, nextOpening }, strokes, countStored) {
  if (reload !== "failed" && nextOpening !== "failed") return "";
  const [when, kept] = reload === "failed"
    ? ["after a reload", countStored("reload")]
    : ["once this tab is closed", countStored("nextOpening")];
  // The storage of the tab has no room, the shared one has taken the drawing: a reload finds it
  // there, until another tab draws and this one is left with the earlier state that it has.
  if (reload === "failed" && nextOpening === "kept" && kept === strokes) {
    return "This drawing is too large for the browser to keep: after a reload it will be there only until another tab draws.";
  }
  let rest = `an earlier state of it will be there, with ${kept} strokes where there are ${strokes} now`;
  if (kept === 0) rest = "nothing of it will be there";
  // The strokes are all there, or as many: something else is missing, or cannot be told.
  if (kept === strokes) rest = "its last changes will be missing";
  return `This drawing is too large for the browser to keep: ${when} ${rest}.`;
}

// What a record tells of a picture: its file, the page and the place on the pad, where the scale is
// the position of its slider.
function makePictureRecord({ item, page, place }) {
  const { name, folder, type, source, version, mtime, size } = item;
  const { crop, fit, zoom, offsetX, offsetY } = place;
  const scale = exponentialRangePosition(zoom, 1);
  return { name, folder, type, source, version, mtime, size, page, crop, fit, scale, offsetX, offsetY };
}

function readPictureRecord({ page, crop, fit, scale, offsetX, offsetY, ...item }) {
  const zoom = scale === null ? backgroundScaleSlider.value : exponentialRangeValue(scale, 1);
  return { item, page, place: { crop, fit, zoom, offsetX, offsetY } };
}

// What the user made by hand outlives a reload, another page of the program and a closed tab.
function saveSession() {
  if (!sessionRestored) return;
  const item = state.sourceItem;
  // While a deleted drawing flies back together, the pad itself is still empty.
  const { strokes } = history.current;
  const outcome = sessionStore.write({
    strokes,
    grounds: pictureLayout.list(strokes)
      .map((ground) => ({ picture: makePictureRecord(ground), strokes: ground.strokes })),
    // The theme is a setting of all tabs, but the pens belong to the theme that is on here.
    penTheme: state.themeBase,
    penColor: state.penColor,
    recentColors: state.recentColors,
    folder: folderChoice.remembered,
    picture: item && item.source !== "browser"
      ? makePictureRecord({ item, page: state.pdfPage, place: pictureLayout.record })
      : awaitedPicture,
  });
  const warning = getStorageWarning(outcome, strokes.length, (after) => sessionStore.countStored(after));
  if (warning) noticeLine.hold("storage", warning);
  else noticeLine.release("storage");
}

function recordHistory(kind) {
  const node = history.record(kind, state.strokes);
  refitPicture();
  updateUndoButton();
  saveSession();
  return node;
}

const FILE_CROP_PADDING = 40;

const cropState = {
  pointerId: null,
  useFullImage: false,
  previewRect: null,
  frame: createCropFrame(makeCornerFrame),
};

const fileCropState = {
  // The picture and the file this dialog was opened for. Whatever is loaded meanwhile, only
  // these are cut and saved.
  job: null,
  pointerId: null,
  previewRect: null,
  frame: createCropFrame(makeSquareFrame),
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

// A picture that was drawn on brings its own scale with it.
function showPictureScale() {
  const { current } = pictureLayout;
  if (!current || current.zoom === backgroundScaleSlider.value) return;
  backgroundScaleSlider.set(exponentialRangePosition(current.zoom, 1));
}

// For the events that fill or empty the pad or change its window.
function refitPicture() {
  const isMoved = pictureLayout.follow({
    // While a deleted drawing flies back together it is on the pad already.
    strokes: history.current.strokes,
    isDrawing: Boolean(state.activeStroke),
    visibleArea: getVisibleArea(),
  });
  showPictureScale();
  if (isMoved) drawBackgroundLayer();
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
      !colorPickerPanel.hidden && colorPickerState.target.key === key,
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
  const { crop: area, scale, offsetX, offsetY } = pictureLayout.current;
  const crop = area || { x: 0, y: 0, width: image.width, height: image.height };
  const width = crop.width * scale;
  const height = crop.height * scale;
  const x = (canvas.width - width) / 2 + offsetX;
  const y = (canvas.height - height) / 2 + offsetY;

  backgroundContext.save();
  backgroundContext.globalAlpha = 1 - backgroundTransparencySlider.value;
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

const strokeDrawScheduler = createFrameScheduler(drawStrokeLayer);
const finishedStrokeLayer = createStrokeLayer({
  width: canvas.width,
  height: canvas.height,
  drawStroke,
  onRestored: strokeDrawScheduler.schedule,
});

function drawStrokeLayer() {
  strokeDrawScheduler.cancel();
  const finishedStrokes = state.activeStroke
    ? state.strokes.filter((stroke) => stroke !== state.activeStroke)
    : state.strokes;
  clearStrokeLayer();
  context.drawImage(finishedStrokeLayer.show(finishedStrokes), 0, 0);
  if (state.activeStroke) drawStroke(state.activeStroke, context);
}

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

function updatePenThumbPreview() {
  penThumbPreview.style.setProperty("--pen-progress", String(calculateRangePercent(penSizeInput) / 100));
  penThumbPreview.style.setProperty("--pen-preview-size", `${penSizeSlider.value}px`);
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

// The target is fixed here and does not depend on the theme that is on when the choice ends:
// { kind: "pen" }, or a colour of the personal theme: { kind: "theme", key, baseTheme, palette },
// where the last two are what that theme begins with if there is none yet.
function openColorPicker(color, target) {
  Object.assign(colorPickerState, hexToHsv(color), { target });
  colorPickerPanel.hidden = false;
  colorPickerButton.setAttribute("aria-expanded", "true");
  updateColorPickerVisuals();
  updatePersonalThemeButtons();
}

function applyPickedColor({ target, pendingColor }) {
  if (target.kind === "pen") {
    setPenColor(pendingColor);
    return;
  }
  // Another tab may have changed the stored theme since this one read it.
  const { baseTheme, palette } = settings.readPersonalTheme() || target;
  settings.writePersonalTheme(baseTheme, { ...palette, [target.key]: pendingColor });
  setTheme("personal");
}

function closeColorPicker({ apply = true } = {}) {
  if (colorPickerPanel.hidden) return;
  // The choice is over before its colour is applied: that sets the theme, which ends a choice, too.
  colorPickerPanel.hidden = true;
  colorPickerButton.setAttribute("aria-expanded", "false");
  if (apply) applyPickedColor(colorPickerState);
  updatePersonalThemeButtons();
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
  closeColorPicker();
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
  // The file of a picture that waits for its replacement is not there any more.
  fileCropButton.disabled = !state.backgroundImage || !canCropSourceItem(item) || isReadOnly
    || Boolean(state.replacement);
  fileCropButton.title = state.backgroundImage && canCropSourceItem(item) && isReadOnly ? READ_ONLY_MESSAGE : "";
}

function getFolderPathTextWidth(text) {
  const measuringCanvas = getFolderPathTextWidth.canvas || document.createElement("canvas");
  getFolderPathTextWidth.canvas = measuringCanvas;
  const measuringContext = measuringCanvas.getContext("2d");
  measuringContext.font = window.getComputedStyle(folderPathInput).font;
  return measuringContext.measureText(text).width;
}

function shortenFolderPath(fullPath) {
  const style = window.getComputedStyle(folderPathInput);
  const horizontalPadding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const availableWidth = Math.max(20, (folderPathInput.clientWidth || 120) - horizontalPadding);
  return shortenMiddle(fullPath, availableWidth, getFolderPathTextWidth);
}

const folderPathField = createFolderPathField({
  input: folderPathInput,
  getFolder: () => folderChoice.wantedPath,
  shorten: shortenFolderPath,
  onChoose(folder) {
    noticeLine.say();
    openFolder({ folder });
  },
});

function updateFolderPathDisplay() {
  folderPathInput.title = state.fileSource === "browser"
    ? "Browsers do not expose the full local folder path."
    : folderChoice.wantedPath;
  folderPathField.show();
}

function updateLibraryHeader({ isPdf }) {
  libraryTitle.textContent = isPdf ? "Pages" : "Images";
  sortByDateButton.disabled = isPdf;
  sortByNameButton.disabled = isPdf;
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
  refitPicture();
  const effectHandled = deleteEffects.undo(undoneNode, targetNode);
  if (!effectHandled) {
    state.strokes = [...targetNode.strokes];
  }
  drawStrokeLayer();
  updateUndoButton();
  saveSession();
}

function finishActiveStroke() {
  const stroke = state.activeStroke;
  if (!stroke) return;
  stroke.complete = true;
  state.activeStroke = null;
  state.lastPoint = null;
  pictureLayout.hold(stroke);
  recordHistory("draw");
  drawStrokeLayer();
}

function discardActiveStroke() {
  if (!state.activeStroke) return;
  state.strokes = state.strokes.filter((stroke) => stroke !== state.activeStroke);
  state.activeStroke = null;
  state.lastPoint = null;
  refitPicture();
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
  // Whether a pointer is down is the browser's knowledge, and the pad only hears of it. A menu or
  // a dialog of the system may take the release of a gesture and report nothing; with the mouse the
  // next move tells of the released button (isEndOfMouseDrag), a finger or a pen does not move
  // then. So a pointer that is down and is pressed again has ended its former gesture: this press
  // is the first word of it.
  if (event.pointerId === state.activePointer?.id) {
    finishActiveStroke();
    releasePointer();
  }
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
    size: penSizeSlider.value * scale,
    scale,
    points: [point],
  };
  state.strokes = [...state.strokes, state.activeStroke];
  drawStrokeLayer();
}

// The one rule for the pad, the crop dialogs and the colour field: with the mouse, a drag lasts as
// long as the left button is down. While another button is held, its release is reported as a move.
function isEndOfMouseDrag(event) {
  return event.pointerType === "mouse" && !(event.buttons & 1);
}

function continueDrawing(event) {
  if (event.pointerId !== state.activePointer?.id) return;
  event.preventDefault();
  if (isEndOfMouseDrag(event)) {
    stopDrawing(event);
    return;
  }

  if (state.lastPanPoint) {
    const point = getPoint(event);
    pictureLayout.move(point.x - state.lastPanPoint.x, point.y - state.lastPanPoint.y);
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
// What is to be on the pad: a picture, a PDF or another page of the open one. The latest choice
// counts, so each is registered when it is made and not when its file begins to load.
const padRequestGate = createRequestGate();
const imageCropService = createImageCropService();
const libraryRenderer = createLibraryRenderer({
  container: libraryList,
  getItemUrl: createVersionedFileUrl,
  onSelectItem: loadLibraryItem,
  onSelectPdfPage: setPdfPage,
  renderPdfThumbnail,
});
const libraryPanel = createLibraryPanel({ renderFolder, renderPages: renderPdfPages });

// Another document needs another panel at once: showPages() or closePages().
function setPdfDocument(documentProxy = null, pageCount = 0, pageNumber = 1) {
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
  noticeLine.say();

  try {
    const payload = await libraryApi.selectFile({
      dir: folderChoice.wanted,
      x: Math.round(window.screenX + window.outerWidth / 2),
      y: Math.round(window.screenY + window.outerHeight / 2),
    });
    if (!payload.item) {
      return;
    }

    await Promise.all([openFolder({ folder: payload.folder }), loadLibraryItem(payload.item)]);
  } catch (error) {
    noticeLine.say(getErrorMessage(error));
  } finally {
    chooseFileButton.disabled = false;
  }
}

// The button stays usable while the browser's own window is open: some systems never report
// that it was closed.
async function chooseFromBrowser(choose) {
  noticeLine.say();
  try {
    if (await choose()) await openFolder();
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
  // Learn and Generate Symbols are pages of the program's server.
  pageNav.hidden = isBrowser;
}

// `place` is where the last session had the picture. Under strokes the layout knows better.
function applyLoadedBackground(image, item, place = null) {
  awaitedPicture = null;
  state.backgroundImage = image;
  // The replaced file itself may arrive once more, if it was on its way when the crop was saved.
  if (item === state.replacement || !isSameFile(item, state.sourceItem)) state.replacement = null;
  state.sourceItem = item;
  pictureLayout.show({ item, page: state.pdfPage, width: image.width, height: image.height }, {
    strokes: history.current.strokes,
    visibleArea: getVisibleArea(),
    zoom: backgroundScaleSlider.value,
    stored: place,
  });
  showPictureScale();
  state.showBackground = true;
  updateToggleButtons();
  updateCropButtons();
  drawBackgroundLayer();
  if (cropDialog.open) showCropDialogPicture();
  saveSession();
}

function removePicture() {
  state.backgroundImage = null;
  state.sourceItem = null;
  state.replacement = null;
  pictureLayout.clear();
  if (cropDialog.open) cropDialog.close();
  updateCropButtons();
  drawBackgroundLayer();
  saveSession();
}

// The pad never keeps a picture whose file was replaced by a crop: it takes the new file as soon
// as no other choice is on its way. To be called after the crop and when a file that was chosen has
// been loaded or has failed.
async function renewPicture() {
  if (state.replacement && !padRequestGate.isPending) await loadLibraryItem(state.replacement);
}

async function readItemImage(item) {
  const file = item.source === "browser" ? await browserFiles.getFile(item) : null;
  const url = createVersionedFileUrl(item);
  if (/\.svg$/i.test(item.name)) {
    return mediaLoader.fromSvgBytes(file ? await file.arrayBuffer() : await libraryApi.readBuffer(url));
  }
  return file ? mediaLoader.fromFile(file) : mediaLoader.fromSource(url);
}

async function readItemBuffer(item) {
  if (item.source === "browser") return (await browserFiles.getFile(item)).arrayBuffer();
  return libraryApi.readBuffer(createVersionedFileUrl(item));
}

// Registers the choice of a picture or a PDF. Its `showPages` puts the pages of the PDF into the
// panel, unless the user has asked for a folder before they could be shown.
function choosePicture() {
  return { ...padRequestGate.begin(), showPages: libraryPanel.expectPages() };
}

async function openItem(item, choice, saved) {
  if (item.type === "pdf" && state.pdfDocument && isSameFile(item, state.sourceItem)) {
    // Already open: there is nothing to load, and the page where the user was is shown anew.
    choice.showPages();
    applyLoadedBackground(state.backgroundImage, item);
    return;
  }

  if (item.type === "pdf") {
    const buffer = await readItemBuffer(item);
    if (!choice.isCurrent()) return;
    const pdf = await pdfService.readBuffer(buffer, saved?.page, { signal: choice.signal });
    if (!choice.isCurrent()) {
      pdfService.disposeDocument(pdf.documentProxy);
      return;
    }
    setPdfDocument(pdf.documentProxy, pdf.pageCount, pdf.pageNumber);
    choice.showPages();
    applyLoadedBackground(pdf.image, item, saved?.place);
    return;
  }

  const image = await readItemImage(item);
  if (!choice.isCurrent()) return;
  setPdfDocument();
  libraryPanel.closePages();
  applyLoadedBackground(image, item, saved?.place);
}

function findFile(items, { name, folder, type }) {
  return items.find((item) => item.name === name && isFolderOfItem(folder, item) && item.type === type);
}

// The server refuses a file that is not the listed one any more. Answers what lies under its name
// now, if that is another state of the file. The list that has the file is out of date, too, and is
// read again; a list of another folder stays, and the folder of the file is only looked into.
// A picture that did not load does not tell why: the page gets no answer of the server from an
// image. The list of the folder does: the file that has this name now, if it is another version.
async function findChangedFile(item, choice) {
  let found;
  try {
    const isListed = !folderChoice.isReading && Boolean(findFile(state.libraryItems, item));
    if (isListed && await readFolder() !== "replaced") {
      found = findFile(state.libraryItems, item);
    } else {
      found = findFile((await libraryApi.listImages(item.folder, { signal: choice.signal })).items, item);
    }
  } catch (error) {
    if (choice.isCurrent()) console.warn("The folder of a file that did not load could not be read.", error);
  }
  return found && found.version !== item.version ? found : null;
}

async function loadLibraryItem(item, { choice = choosePicture(), saved = null } = {}) {
  try {
    try {
      await openItem(item, choice, saved);
    } catch (error) {
      // An AbortError is the user's own answer, such as a closed password question.
      const mayBeChanged = item.source !== "browser" && error.name !== "AbortError" && choice.isCurrent();
      const changed = mayBeChanged ? await findChangedFile(item, choice) : null;
      if (!changed || !choice.isCurrent()) throw error;
      // The place was chosen on the file as it was then.
      await openItem(changed, choice, saved && { ...saved, place: null });
    }
  } catch (error) {
    // `item` is still the file that was asked for: a replacement is given up under its own name.
    if (!choice.isCurrent()) return;
    if (isSameFile(item, state.replacement)) {
      removePicture();
      reportError(`The cropped picture is saved but could not be loaded, so the pad is without a picture. ${getErrorMessage(error)}`);
    } else if (error.name !== "AbortError") {
      reportError(error);
    }
  } finally {
    choice.end();
    await renewPicture();
  }
}

async function setPdfPage(pageNumber) {
  if (!state.pdfDocument) {
    return;
  }

  // The latest choice counts, also when it is the page that is still shown.
  const request = padRequestGate.begin();
  try {
    const nextPage = Math.min(Math.max(Number(pageNumber) || 1, 1), state.pdfPageCount);
    const image = nextPage === state.pdfPage
      ? state.backgroundImage
      : await pdfService.renderPage(state.pdfDocument, nextPage, { signal: request.signal });
    if (!request.isCurrent()) return;
    state.pdfPage = nextPage;
    applyLoadedBackground(image, state.sourceItem);
  } catch (error) {
    if (request.isCurrent()) reportError(error);
  } finally {
    request.end();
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
  const currentCrop = cropState.useFullImage ? null : pictureLayout.current.crop;
  renderAreaCropPreview({
    canvas: cropCanvas,
    context: cropContext,
    image: state.backgroundImage,
    preview,
    selection: imageCropToPreviewRect(cropState.frame.current || currentCrop, preview),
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
  cropState.frame.set(null);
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
    selection: imageSquareToPreviewRect(fileCropState.frame.current, preview),
    pixelRatio: window.devicePixelRatio || 1,
    background: getActiveThemePalette().paper,
  });
}

function setDefaultFileCropSelection() {
  const { image } = fileCropState.job;
  const side = Math.min(image.width, image.height) * 0.94;
  fileCropState.frame.set({
    x: (image.width - side) / 2,
    y: (image.height - side) / 2,
    width: side,
    height: side,
  });
}

function openFileCropDialog() {
  if (fileCropButton.disabled) {
    return;
  }

  fileCropState.job = { item: state.sourceItem, image: state.backgroundImage };
  fileCropState.pointerId = null;
  setDefaultFileCropSelection();
  fileCropDialog.showModal();
  applyFileCropButton.focus();
  fitFileCropCanvas();
  drawFileCropPreview();
}

function applyAutoCrop() {
  const crop = findAutoCropBox({
    ...imageCropService.readPixels(fileCropState.job.image),
    padding: FILE_CROP_PADDING,
  });
  if (crop) fileCropState.frame.set(crop);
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
  const { name, folder, url, mtime, size, version, archivedFolder, archivedName, leftover } = payload;
  return { item: { ...item, name, folder, url, mtime, size, version }, archivedFolder, archivedName, leftover };
}

async function saveFileCrop() {
  const { job, frame } = fileCropState;
  if (!job) {
    return;
  }

  const crop = roundSquareFrame(frame.current);
  if (crop.width < 8 || !cropTouchesImage(crop, job.image)) {
    reportError("The frame does not contain any part of the picture. Draw it over the character.");
    return;
  }

  applyFileCropButton.disabled = true;
  autoCropButton.disabled = true;

  try {
    const dataUrl = imageCropService.cropToDataUrl(job.image, crop, job.item.name);
    const saved = job.item.source === "browser"
      ? await browserFiles.saveCrop(job.item, dataUrl)
      : await saveCropOnServer(job.item, dataUrl);

    // Also a dialog that was closed and opened again meanwhile: its file has been replaced, too.
    if (isSameFile(fileCropState.job?.item, job.item)) fileCropDialog.close();
    noticeLine.say(
      `Cropped. The original is kept in the folder ${saved.archivedFolder} as ${saved.archivedName}.`
      + (saved.leftover ? ` ${saved.leftover} is in use and could not be removed.` : ""),
    );
    // From here on nobody can choose the replaced file: neither in the list nor from the pad.
    state.libraryItems = state.libraryItems.map((item) => (isSameFile(item, job.item) ? saved.item : item));
    libraryPanel.updateFolder();
    // Another picture may be on the pad by now, or chosen and still on its way there.
    if (isSameFile(state.sourceItem, job.item)) {
      state.replacement = saved.item;
      updateCropButtons();
    }
    await renewPicture();
    await readFolder();
  } catch (error) {
    reportError(error);
  } finally {
    applyFileCropButton.disabled = false;
    autoCropButton.disabled = false;
  }
}

function renderPdfPages() {
  updateLibraryHeader({ isPdf: true });
  libraryRenderer.renderPdfPages(Array.from({ length: state.pdfPageCount }, (_, index) => index + 1));
}

async function renderPdfThumbnail(pageNumber, targetCanvas, signal) {
  try {
    const source = await pdfService.renderPageCanvas(state.pdfDocument, pageNumber, 0.28, { signal });
    renderImageContained(targetCanvas, source, { pixelRatio: window.devicePixelRatio || 1 });
  } catch (error) {
    if (signal.aborted) return;
    console.warn(`The thumbnail of page ${pageNumber} could not be drawn.`, error);
    fillCanvas(targetCanvas, "#102024");
  }
}

function updateSortButtons() {
  for (const [button, mode] of [[sortByDateButton, "date"], [sortByNameButton, "name"]]) {
    button.classList.toggle("active", state.librarySort === mode);
    button.setAttribute("aria-pressed", String(state.librarySort === mode));
  }
}

function renderFolder() {
  updateLibraryHeader({ isPdf: false });
  updateSortButtons();
  // The list of a folder that is only read again stays, and with it the place the user is at in it.
  if (folderChoice.isReadingAnother) {
    libraryRenderer.renderMessage("Scanning images...");
    return;
  }
  if (state.fileSource === "browser" && !browserFiles.isActive()) {
    libraryRenderer.renderMessage("Choose a local folder to display its images and PDFs.");
    return;
  }
  libraryRenderer.renderItems(sortLibraryItems(state.libraryItems, state.librarySort));
}

function setLibrarySort(mode) {
  state.librarySort = mode;
  libraryPanel.updateFolder();
}

function updateFolderDisplay() {
  updateFolderPathDisplay();
  libraryPanel.updateFolder();
}

// The user asks for a folder or, without a name, for the wanted one again.
function openFolder(choice) {
  const reading = readFolder(choice);
  libraryPanel.showFolder();
  return reading;
}

// The path and the list change together, and only when the folder has been read: after a
// failure the former folder is still there. The panel keeps what the user has chosen for it.
// Answers "read", "failed" or, when another folder was asked for meanwhile, "replaced".
async function readFolder(choice) {
  const reading = folderChoice.begin(choice);
  updateFolderDisplay();
  // A path, but no server that could read it.
  if (!reading) return "failed";

  try {
    const isBrowser = state.fileSource === "browser";
    const result = isBrowser
      ? await browserFiles.scan()
      : await libraryApi.listImages(reading.folder, { signal: reading.signal, fromLink: reading.fromLink });
    if (!reading.isCurrent()) return "replaced";
    if (!result) {
      // Nothing has been chosen in the browser's own window yet.
      reading.fail();
      updateFolderDisplay();
      return "failed";
    }
    reading.succeed(result.folder, { isPath: !isBrowser, path: result.folderPath });
    state.serverAnswered ||= !isBrowser;
    state.libraryItems = result.items;
    updateFolderDisplay();
    if (isBrowser && !result.writable) noticeLine.say(READ_ONLY_MESSAGE);
    saveSession();
    return "read";
  } catch (error) {
    if (!reading.isCurrent()) return "replaced";
    reading.fail();
    if (isServerAbsent(error) && !state.serverAnswered) {
      // The page is open without the program's server, as on the public site.
      setFileSource("browser");
    } else {
      noticeLine.say(getErrorMessage(error));
    }
    updateFolderDisplay();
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
    // This choice replaces a pen colour that was being made in the palette. A colour of the theme
    // is another matter: for it this is a click outside, which applies it.
    closeColorPicker({ apply: colorPickerState.target.kind !== "pen" });
    setPenColor(state.recentColors[Number(button.dataset.colorIndex)]);
  });
});

colorPickerButton.addEventListener("click", () => {
  const wasPenPalette = !colorPickerPanel.hidden && colorPickerState.target.kind === "pen";
  closeColorPicker();
  if (!wasPenPalette) openColorPicker(state.penColor, { kind: "pen" });
});

personalThemeButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const key = button.dataset.themeColor;
    closeColorPicker();
    // These colours belong to the personal theme. An existing one is shown first, so that it is
    // continued and not replaced by a copy of the theme that is on.
    if (state.theme !== "personal" && settings.readPersonalTheme()) setTheme("personal");
    const palette = { ...getActiveThemePalette() };
    openColorPicker(palette[key], { kind: "theme", key, baseTheme: state.themeBase, palette });
  });
});

function updateColorFromField(event) {
  const rect = colorPickerField.getBoundingClientRect();
  colorPickerState.saturation = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  colorPickerState.value = 1 - Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
  updateColorPickerVisuals();
}

colorPickerField.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  colorPickerField.setPointerCapture(event.pointerId);
  updateColorFromField(event);
});
colorPickerField.addEventListener("pointermove", (event) => {
  if (!colorPickerField.hasPointerCapture(event.pointerId)) return;
  if (isEndOfMouseDrag(event)) colorPickerField.releasePointerCapture(event.pointerId);
  else updateColorFromField(event);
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
// The bar shows whole degrees only, so the hue itself is kept.
let hueBeforePress = colorPickerState.hue;
watchPress(colorPickerHue, {
  onStart() {
    hueBeforePress = colorPickerState.hue;
  },
  onCancel() {
    colorPickerState.hue = hueBeforePress;
    updateColorPickerVisuals();
  },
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
  noticeLine.say();
  if (state.fileSource === "browser" && !browserFiles.canRescan()) chooseFromBrowser(browserFiles.chooseFolder);
  else openFolder();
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
  noticeLine.say(file ? "" : "Only pictures and PDF files can be opened.");
  if (file) loadLibraryItem(browserFiles.makeSingleItem(file));
});

sortByDateButton.addEventListener("click", () => setLibrarySort("date"));
sortByNameButton.addEventListener("click", () => setLibrarySort("name"));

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
  cropState.frame.set(null);
  cropState.useFullImage = true;
  drawCropPreview();
});

applyCropButton.addEventListener("click", () => {
  cropDialog.close();
  if (cropState.frame.current) {
    pictureLayout.setCrop(roundAreaFrame(cropState.frame.current, state.backgroundImage));
  } else if (cropState.useFullImage && pictureLayout.current.crop) {
    pictureLayout.setCrop(null);
  } else {
    // The area is the same, so the picture stays where the user has put it.
    return;
  }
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
  cropState.frame.startDrag(getCropPoint(event), cropState.previewRect);
});

cropCanvas.addEventListener("pointermove", (event) => {
  if (event.pointerId !== cropState.pointerId) {
    return;
  }

  event.preventDefault();
  if (isEndOfMouseDrag(event)) {
    endCropSelection(event);
    return;
  }
  cropState.frame.drag(getCropPoint(event), cropState.previewRect, 6);
  drawCropPreview();
});

function endCropSelection(event) {
  if (event.pointerId !== cropState.pointerId) return;
  cropState.pointerId = null;
  if (event.type === "pointercancel") {
    cropState.frame.cancelDrag();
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
  fileCropState.frame.startDrag(getFileCropPoint(event), fileCropState.previewRect);
});

fileCropCanvas.addEventListener("pointermove", (event) => {
  if (event.pointerId !== fileCropState.pointerId) {
    return;
  }

  event.preventDefault();
  if (isEndOfMouseDrag(event)) {
    endFileCropSelection(event);
    return;
  }
  const smallestSide = 8 * (window.devicePixelRatio || 1);
  fileCropState.frame.drag(getFileCropPoint(event), fileCropState.previewRect, smallestSide);
  drawFileCropPreview();
});

function endFileCropSelection(event) {
  if (event.pointerId !== fileCropState.pointerId) return;
  fileCropState.pointerId = null;
  if (event.type === "pointercancel") {
    fileCropState.frame.cancelDrag();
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
for (const surface of [canvas, cropCanvas, fileCropCanvas, colorPickerField]) {
  // `touch-action` only forbids the scroll. As long as the touch itself is not taken, the browser
  // still sees a fling in a quick stroke, and a tap that follows soon gives its button no click.
  surface.addEventListener("touchstart", (event) => event.preventDefault(), { passive: false });
}
for (const target of [canvas, backgroundCanvas]) {
  // The system took the picture's memory away and gave it back empty.
  target.addEventListener("contextrestored", () => {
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
  refitPicture();
  if (cropDialog.open) {
    fitCropCanvas();
    drawCropPreview();
  }
  if (fileCropDialog.open) {
    fitFileCropCanvas();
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
  pictureLayout.restore(session.grounds
    .map(({ picture, strokes }) => ({ ...readPictureRecord(picture), strokes })));
  if (session.recentColors) state.recentColors = session.recentColors;
  if (session.penColor) setPenColor(session.penColor);
  // Another tab may have changed the theme since these pens were stored.
  if (session.penTheme) exchangeThemePens(session.penTheme, state.themeBase);
  awaitedPicture = session.picture;
  drawStrokeLayer();
}

// Answers whether the list shows the folder of a link.
async function openFirstFolder(session) {
  const linkedFolder = new URLSearchParams(window.location.search).get("folder");
  if (linkedFolder) {
    // Only this visit was asked for by the link; a later reload continues where the user was.
    window.history.replaceState(null, "", window.location.pathname);
    const usualSort = state.librarySort;
    // The names of a generated set begin with the numbers of its characters in the text.
    state.librarySort = "name";
    const linkResult = await readFolder({ folder: linkedFolder, fromLink: true });
    if (linkResult !== "failed") return linkResult === "read";
    state.librarySort = usualSort;
  }

  const result = await readFolder({ folder: session?.folder || "" });
  if (result === "failed" && session?.folder) await readFolder({ folder: "" });
  return false;
}

// The picture belongs to the drawing, whichever folder the list shows. Its choice dates from the
// opening of the program, so whatever the user has chosen since then is newer.
async function restorePicture(saved, choice) {
  try {
    if (!saved || state.fileSource !== "local") return;
    let item = findFile(state.libraryItems, saved);
    try {
      item ||= findFile((await libraryApi.listImages(saved.folder, { signal: choice.signal })).items, saved);
    } catch (error) {
      if (!choice.isCurrent()) return;
      if (!isServerAbsent(error)) awaitedPicture = null;
      console.warn("The picture of the last session was not found.", error);
      return;
    }
    if (!choice.isCurrent()) return;
    if (!item) {
      awaitedPicture = null;
      return;
    }
    // The area, the size and the place were chosen on the file as it was then.
    const isChanged = saved.version && saved.version !== item.version;
    await loadLibraryItem(item, {
      choice,
      saved: { page: saved.page, place: isChanged ? null : readPictureRecord(saved).place },
    });
  } finally {
    choice.end();
  }
}

// The browser may keep a page that was left and bring it back as it was. If another page of this tab
// has continued the drawing since then, the page begins anew from what is stored.
window.addEventListener("pageshow", (event) => {
  if (!event.persisted || !sessionStore.isBehind()) return;
  // This page may still run for a moment, and nothing it does then may be stored.
  sessionRestored = false;
  window.location.reload();
});

// The page of the published site says itself that it has no server (site/head.html). Elsewhere the
// first request that nobody answers tells it.
const isPublished = document.querySelector('meta[name="symbol-practice-server"]')?.content === "none";
setFileSource(isPublished ? "browser" : "local");
setTheme(state.theme);
updateMenuSwap();
fitCanvasToContainer();
updateColorPalette();
updateToggleButtons();
setToolMode("pressure");
updateCropButtons();
restoreDrawing(session);
updateUndoButton();
sessionRestored = true;
const firstPicture = choosePicture();
openFirstFolder(session).then((isLinkOpen) => {
  // Whoever followed a link wants to see its folder: the pages of a restored PDF do not take its
  // place. A link that did not open is no choice, and the panel shows what the session had.
  const choice = isLinkOpen ? { ...firstPicture, showPages() {} } : firstPicture;
  return restorePicture(session?.picture, choice);
});
