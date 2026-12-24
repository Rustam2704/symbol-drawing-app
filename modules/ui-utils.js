export function calculateRangePercent({ min = 0, max = 100, value }) {
  const numericMin = Number(min) || 0;
  const numericMax = Number(max) || 100;
  const numericValue = Number(value);
  if (numericMax === numericMin) return 0;
  return Math.max(0, Math.min(100, ((numericValue - numericMin) / (numericMax - numericMin)) * 100));
}

const CYRILLIC_HEX_LETTERS = { а: "a", с: "c", е: "e" };

export function normalizeColor(color) {
  const text = String(color || "").trim().toLowerCase().replace(/[асе]/g, (letter) => CYRILLIC_HEX_LETTERS[letter]);
  return /^[0-9a-f]{6}$/.test(text) ? `#${text}` : text;
}

export function getErrorMessage(error, fallback = "Unexpected error.") {
  if (typeof error === "string" && error.trim()) return error;
  if (error?.message) return String(error.message);
  return fallback;
}

export function shortenMiddle(text, maxWidth, measureText) {
  if (!text || measureText(text) <= maxWidth) return text;

  let low = 2;
  let high = text.length - 1;
  let best = `${text.slice(0, 1)}...${text.slice(-1)}`;
  while (low <= high) {
    const visibleCount = Math.floor((low + high) / 2);
    const headLength = Math.max(1, Math.ceil(visibleCount * 0.45));
    const tailLength = Math.max(1, visibleCount - headLength);
    const candidate = `${text.slice(0, headLength)}...${text.slice(-tailLength)}`;
    if (measureText(candidate) <= maxWidth) {
      best = candidate;
      low = visibleCount + 1;
    } else {
      high = visibleCount - 1;
    }
  }
  return best;
}
