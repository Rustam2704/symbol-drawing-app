import { PaddleOCR } from "/vendor/paddleocr/index.mjs";
import { listReadings } from "/modules/photo-readings.js";
import { ensureTabIdentity } from "/modules/tab-identity.js";

// The drawing pad finds its newest drawing by it, also when this page was the first of the tab.
ensureTabIdentity();

const photoInput = document.querySelector("#photoInput");
const photoPreview = document.querySelector("#photoPreview");
const photoPlaceholder = document.querySelector("#photoPlaceholder");
const recognizeButton = document.querySelector("#recognizeButton");
const setNameInput = document.querySelector("#setNameInput");
const recognizedText = document.querySelector("#recognizedText");
const recognizedSummary = document.querySelector("#recognizedSummary");
const generateButton = document.querySelector("#generateButton");
const statusPill = document.querySelector("#statusPill");
const resultPanel = document.querySelector("#resultPanel");
const resultPath = document.querySelector("#resultPath");
const symbolGallery = document.querySelector("#symbolGallery");
const openFolderButton = document.querySelector("#openFolderButton");
const openDrawLink = document.querySelector("#openDrawLink");
const openLearnLink = document.querySelector("#openLearnLink");

// What the page says while no photo is chosen.
const noPhotoStatus = statusPill.textContent;

let shownPhoto = null;
let previewUrl = "";
let paddleOcr = null;
let generatedFolder = "";
// The text as the program last wrote it; anything else in the field is the user's own work.
let lastRecognizedText = "";

// A copy of the server's definition (CHINESE_RANGES in symbol_library.py), which makes the set.
const chineseCharacter = /[\u3005\u3007\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;

// Every one as often as the text has it, normalised as the server does before it takes them.
function chineseOccurrences(text) {
  return Array.from(text.normalize("NFKC")).filter((character) => chineseCharacter.test(character));
}

function chineseCharacters(text) {
  return [...new Set(chineseOccurrences(text))];
}

function setStatus(message) {
  statusPill.textContent = message;
}

// Every action tells its trouble in a place of its own, beside what the user looks at then: a
// reading and the making of a set may run at the same time, and the page scrolls to a new set.
function messageLine(selector) {
  const line = document.querySelector(selector);
  return {
    say(error) {
      line.textContent = error instanceof Error ? error.message : String(error);
      line.hidden = false;
    },
    clear() {
      line.hidden = true;
      line.textContent = "";
    },
  };
}

const recognizeMessage = messageLine("#recognizeMessage");
const generateMessage = messageLine("#generateMessage");
// What the made set lacks, and what its button could not do: both belong to the result.
const resultNotes = messageLine("#resultNotes");
const openFolderMessage = messageLine("#openFolderMessage");

async function postJson(url, body) {
  let response;
  let payload;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    payload = await response.json();
  } catch (error) {
    throw new Error("Сервер приложения не отвечает. Запустите его и повторите.", { cause: error });
  }
  if (!response.ok || !payload.ok) throw new Error(payload.error || `Ошибка сервера (${response.status}).`);
  return payload;
}

function updateSummary() {
  const characters = chineseCharacters(recognizedText.value);
  recognizedSummary.textContent = `${characters.length} уникальных китайских символов: ${characters.join(" ")}`;
}

// Makes the preview and the status agree with the field, which alone knows the chosen photo.
function showChosenPhoto() {
  const file = photoInput.files[0] ?? null;
  if (file === shownPhoto) return;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  shownPhoto = file;
  previewUrl = file ? URL.createObjectURL(file) : "";
  if (file) photoPreview.src = previewUrl;
  else photoPreview.removeAttribute("src");
  photoPreview.hidden = !file;
  photoPlaceholder.hidden = Boolean(file);
  if (file) recognizeMessage.clear();
  setStatus(file ? "Фото выбрано" : noPhotoStatus);
}

photoInput.addEventListener("change", showChosenPhoto);
// A browser may put the photo back into the field without a change event when the page is reloaded.
window.addEventListener("pageshow", showChosenPhoto);

recognizedText.addEventListener("input", updateSummary);

async function getPaddleOcr() {
  if (paddleOcr) return paddleOcr;
  setStatus("Загрузка PP-OCRv5…");
  paddleOcr = await PaddleOCR.create({
    lang: "ch",
    ocrVersion: "PP-OCRv5",
    textDetectionModelName: "PP-OCRv5_mobile_det",
    textDetectionModelAsset: {
      url: "/vendor/paddleocr/models/PP-OCRv5_mobile_det_onnx_infer.tar",
    },
    textRecognitionModelName: "PP-OCRv5_mobile_rec",
    textRecognitionModelAsset: {
      url: "/vendor/paddleocr/models/PP-OCRv5_mobile_rec_onnx_infer.tar",
    },
    worker: true,
    ortOptions: {
      backend: "wasm",
      wasmPaths: "/vendor/paddleocr/ort/",
      numThreads: 1,
      simd: true,
    },
  });
  return paddleOcr;
}

// A picture that does not fit into the reader's memory may leave it without memory for any other
// one. So a reader whose reading failed is closed, and the next reading starts a new one.
function discardPaddleOcr(ocr) {
  if (paddleOcr === ocr) paddleOcr = null;
  ocr.dispose().catch(() => {});
}

// The reader drops transparency: dark text on a transparent ground (a picture saved from notes or
// from an editor) would be black on black for it. So it gets every picture drawn on a ground that
// what is drawn in the picture stands out against: white, or black under a light drawing.
function groundOf(bitmap) {
  const side = 64;
  const probe = document.createElement("canvas");
  probe.width = side;
  probe.height = side;
  const context = probe.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, side, side);
  const { data } = context.getImageData(0, 0, side, side);
  let light = 0;
  let drawn = 0;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    light += alpha * (0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2]);
    drawn += alpha;
  }
  return drawn && light / drawn > 160 ? "#000000" : "#ffffff";
}

function drawOnGround(bitmap, ground, { width, height, border, filter }) {
  const canvas = document.createElement("canvas");
  canvas.width = width + 2 * border;
  canvas.height = height + 2 * border;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = ground;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.filter = filter;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, border, border, width, height);
  return canvas;
}

// The picture in every size the reader is to try: the best reading of them is taken.
async function readingsOf(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const ground = groundOf(bitmap);
    return listReadings(bitmap.width, bitmap.height)
      .map((reading) => drawOnGround(bitmap, ground, reading));
  } finally {
    bitmap.close();
  }
}

function resultText(result) {
  return result.items.map((item) => item.text.trim()).filter(Boolean).join("\n");
}

// Characters read with confidence speak for a reading, guesses speak against it. A reading
// without characters is the worst one: guesses can be corrected by hand, nothing cannot.
function resultQuality(result) {
  let hasCharacters = false;
  const worth = result.items.reduce((sum, item) => {
    const count = chineseOccurrences(item.text).length;
    hasCharacters ||= count > 0;
    return sum + count * (item.score - 0.5);
  }, 0);
  return hasCharacters ? worth : -Infinity;
}

recognizeButton.addEventListener("click", async () => {
  const file = photoInput.files?.[0];
  if (!file) {
    recognizeMessage.say("Сначала выберите фотографию.");
    return;
  }
  recognizeMessage.clear();
  recognizeButton.disabled = true;
  try {
    const ocr = await getPaddleOcr();
    setStatus("Распознавание…");
    const readings = await readingsOf(file);
    let results;
    try {
      results = await ocr.predict(readings, {
        textDetLimitSideLen: 1600,
        textDetLimitType: "max",
        textRecScoreThresh: 0.2,
      });
    } catch (error) {
      discardPaddleOcr(ocr);
      throw error;
    }
    const result = results.reduce((best, candidate) =>
      resultQuality(candidate) > resultQuality(best) ? candidate : best
    );
    if (photoInput.files?.[0] !== file) {
      setStatus("Фото сменилось");
      recognizeMessage.say("Пока шло распознавание, вы выбрали другую фотографию. Нажмите Recognize ещё раз.");
      return;
    }
    const text = resultText(result);
    if (!chineseCharacters(text).length) {
      setStatus("Иероглифы не найдены");
      recognizeMessage.say("На фотографии не найдены китайские иероглифы. Текст в поле не изменён.");
      return;
    }
    const isEdited = recognizedText.value.trim() && recognizedText.value !== lastRecognizedText;
    if (isEdited && !window.confirm("В поле есть ваш текст. Заменить его распознанным?")) {
      setStatus("Текст не изменён");
      return;
    }
    recognizedText.value = text;
    lastRecognizedText = text;
    updateSummary();
    setStatus(`Найдено: ${chineseCharacters(text).length}`);
  } catch (error) {
    recognizeMessage.say(error);
    setStatus("Ошибка OCR");
  } finally {
    recognizeButton.disabled = false;
  }
});

function renderItems(items) {
  symbolGallery.innerHTML = "";
  const fragment = document.createDocumentFragment();
  for (const item of items) {
    const card = document.createElement("div");
    card.className = "symbol-card";
    const image = document.createElement("img");
    image.src = item.url;
    image.alt = item.name;
    image.loading = "lazy";
    const name = document.createElement("span");
    name.textContent = item.name.replace(/\.[^.]+$/, "");
    name.title = item.name;
    card.append(image, name);
    fragment.append(card);
  }
  symbolGallery.append(fragment);
}

generateButton.addEventListener("click", async () => {
  generateMessage.clear();
  resultNotes.clear();
  openFolderMessage.clear();
  const fonts = Array.from(document.querySelectorAll('input[name="font"]:checked'), (input) => input.value);
  generateButton.disabled = true;
  // The former set must not look like the result of this attempt.
  resultPanel.hidden = true;
  setStatus("Создание папки…");
  try {
    const payload = await postJson("/api/generate-symbol-set", {
      name: setNameInput.value,
      text: recognizedText.value,
      fonts,
    });
    generatedFolder = payload.folder;
    // A server that was started before this page was updated tells only one of them, the path.
    resultPath.textContent = payload.folderPath || generatedFolder;
    openDrawLink.href = `/?folder=${encodeURIComponent(generatedFolder)}`;
    // Only a character Learn has a button for: the manifest also lists those without a picture.
    const firstCharacter = payload.set?.characters[0] || "";
    openLearnLink.href = `/learn?set=${encodeURIComponent(payload.manifest.name)}&character=${encodeURIComponent(firstCharacter)}`;
    renderItems(payload.items);
    resultPanel.hidden = false;
    resultPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    // Those that have a picture: the manifest also lists the others, which the notes name.
    setStatus(`${(payload.set ?? payload.manifest).characters.length} символов`);
    const missing = Object.entries(payload.manifest.missing).filter(([, characters]) => characters.length);
    const notes = [];
    if (missing.length) {
      const fontLabel = (font) => document.querySelector(`input[name="font"][value="${font}"]`).parentElement.textContent.trim();
      notes.push(`Нет картинок: ${missing.map(([font, characters]) => `${fontLabel(font)}: ${characters.join(" ")}`).join("; ")}.`);
    }
    // A server that was started before this page was updated does not report them yet.
    const dropped = payload.manifest.dropped || [];
    if (dropped.length) notes.push(`Эти знаки не поддерживаются и в набор не вошли: ${dropped.join(" ")}.`);
    if (notes.length) resultNotes.say(notes.join(" "));
  } catch (error) {
    generateMessage.say(error);
    setStatus("Ошибка генерации");
  } finally {
    generateButton.disabled = false;
  }
});

openFolderButton.addEventListener("click", async () => {
  if (!generatedFolder) return;
  openFolderMessage.clear();
  try {
    await postJson("/api/open-study-folder", { folder: generatedFolder });
  } catch (error) {
    openFolderMessage.say(error);
  }
});

updateSummary();
