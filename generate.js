import { PaddleOCR } from "/vendor/paddleocr/index.mjs";

const photoInput = document.querySelector("#photoInput");
const photoPreview = document.querySelector("#photoPreview");
const photoPlaceholder = document.querySelector("#photoPlaceholder");
const recognizeButton = document.querySelector("#recognizeButton");
const setNameInput = document.querySelector("#setNameInput");
const recognizedText = document.querySelector("#recognizedText");
const recognizedSummary = document.querySelector("#recognizedSummary");
const generateButton = document.querySelector("#generateButton");
const statusPill = document.querySelector("#statusPill");
const errorText = document.querySelector("#errorText");
const resultPanel = document.querySelector("#resultPanel");
const resultPath = document.querySelector("#resultPath");
const symbolGallery = document.querySelector("#symbolGallery");
const openFolderButton = document.querySelector("#openFolderButton");
const openDrawLink = document.querySelector("#openDrawLink");
const openLearnLink = document.querySelector("#openLearnLink");

let previewUrl = "";
let paddleOcr = null;
let generatedFolder = "";

function chineseCharacters(text) {
  return [...new Set(Array.from(text).filter((character) => /\p{Script=Han}/u.test(character)))];
}

function setStatus(message) {
  statusPill.textContent = message;
}

function showError(error) {
  errorText.textContent = error instanceof Error ? error.message : String(error);
  errorText.hidden = false;
}

function clearError() {
  errorText.hidden = true;
  errorText.textContent = "";
}

function updateSummary() {
  const characters = chineseCharacters(recognizedText.value);
  recognizedSummary.textContent = `${characters.length} уникальных китайских символов: ${characters.join(" ")}`;
}

photoInput.addEventListener("change", () => {
  const file = photoInput.files?.[0];
  if (!file) return;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(file);
  photoPreview.src = previewUrl;
  photoPreview.hidden = false;
  photoPlaceholder.hidden = true;
  clearError();
  setStatus("Фото выбрано");
});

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
      wasmPaths: "/node_modules/onnxruntime-web/dist/",
      numThreads: 1,
      simd: true,
    },
  });
  return paddleOcr;
}

async function enhancedImage(file) {
  const bitmap = await createImageBitmap(file);
  const minimumWidth = 1600;
  const scale = Math.max(2, minimumWidth / bitmap.width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.filter = "grayscale(1) contrast(1.65) brightness(1.08)";
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

function resultText(result) {
  return result.items.map((item) => item.text.trim()).filter(Boolean).join("\n");
}

function resultQuality(result) {
  const text = resultText(result);
  const hanCount = Array.from(text).filter((character) => /\p{Script=Han}/u.test(character)).length;
  const confidence = result.items.reduce((sum, item) => sum + item.score, 0);
  return hanCount * 10 + confidence;
}

recognizeButton.addEventListener("click", async () => {
  const file = photoInput.files?.[0];
  if (!file) {
    showError("Сначала выберите фотографию.");
    return;
  }
  clearError();
  recognizeButton.disabled = true;
  try {
    const ocr = await getPaddleOcr();
    setStatus("Распознавание…");
    const enhanced = await enhancedImage(file);
    const results = await ocr.predict([file, enhanced], {
      textDetLimitSideLen: 1600,
      textDetLimitType: "max",
      textRecScoreThresh: 0.2,
    });
    const result = results.reduce((best, candidate) =>
      resultQuality(candidate) > resultQuality(best) ? candidate : best
    );
    recognizedText.value = resultText(result);
    updateSummary();
    setStatus(`Найдено: ${chineseCharacters(recognizedText.value).length}`);
  } catch (error) {
    showError(error);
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
  clearError();
  const fonts = Array.from(document.querySelectorAll('input[name="font"]:checked'), (input) => input.value);
  generateButton.disabled = true;
  setStatus("Создание папки…");
  try {
    const response = await fetch("/api/generate-symbol-set", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: setNameInput.value, text: recognizedText.value, fonts }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.error || "Не удалось создать папку.");
    generatedFolder = payload.folder;
    resultPath.textContent = generatedFolder;
    openDrawLink.href = `/?folder=${encodeURIComponent(generatedFolder)}`;
    const firstCharacter = payload.manifest.characters[0] || "";
    openLearnLink.href = `/learn?set=${encodeURIComponent(payload.manifest.name)}&character=${encodeURIComponent(firstCharacter)}`;
    renderItems(payload.items);
    resultPanel.hidden = false;
    resultPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    setStatus(`${payload.manifest.characters.length} символов`);
  } catch (error) {
    showError(error);
    setStatus("Ошибка генерации");
  } finally {
    generateButton.disabled = false;
  }
});

openFolderButton.addEventListener("click", async () => {
  if (!generatedFolder) return;
  const response = await fetch("/api/open-study-folder", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folder: generatedFolder }),
  });
  const payload = await response.json();
  if (!response.ok || !payload.ok) showError(payload.error || "Не удалось открыть папку.");
});

window.addEventListener("beforeunload", () => {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  paddleOcr?.dispose();
});

updateSummary();
