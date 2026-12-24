function abortError() {
  return new DOMException("The PDF is not wanted any more.", "AbortError");
}

// pdf.js leaves some requests to a document that was destroyed without any answer, so a wait
// that is given up ends here and not there.
function unlessAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const giveUp = () => reject(abortError());
    if (signal.aborted) giveUp();
    signal.addEventListener("abort", giveUp, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", giveUp));
  });
}

export function createPdfService({
  pdfLibrary,
  workerSrc,
  canvasToImage,
  askPassword = () => null,
  documentRef = globalThis.document,
}) {
  if (pdfLibrary && workerSrc) {
    pdfLibrary.GlobalWorkerOptions.workerSrc = workerSrc;
  }

  // Nobody waits for the end of the release, and its failure must not hide why it was needed.
  async function release(loadingOrDocument) {
    try {
      await loadingOrDocument.destroy();
    } catch (error) {
      console.warn("A PDF could not be released.", error);
    }
  }

  function requireLibrary() {
    if (!pdfLibrary) {
      throw new Error("PDF support did not load. Check your internet connection and reload.");
    }
    return pdfLibrary;
  }

  async function renderPageCanvas(documentProxy, pageNumber, scale = 1, { signal } = {}) {
    const page = await unlessAborted(documentProxy.getPage(pageNumber), signal);
    const viewport = page.getViewport({ scale });
    const canvas = documentRef.createElement("canvas");
    const context = canvas.getContext("2d");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const rendering = page.render({ canvasContext: context, viewport });
    try {
      await unlessAborted(rendering.promise, signal);
    } finally {
      if (signal?.aborted) rendering.cancel();
      page.cleanup();
    }
    return canvas;
  }

  async function renderPage(documentProxy, pageNumber, { signal } = {}) {
    const canvas = await renderPageCanvas(documentProxy, pageNumber, 2, { signal });
    return canvasToImage(canvas);
  }

  // The document belongs to the caller once it is open. Until then its loading belongs here and
  // ends here: with an error, with a closed password question or when `signal` gives it up.
  async function openDocument(buffer, signal) {
    const loading = requireLibrary().getDocument({
      data: buffer,
      // The document must not be able to run code of its own on the page.
      isEvalSupported: false,
      // Chinese text whose font is not inside the file is unreadable without these tables.
      cMapUrl: new URL("./vendor/pdf-cmaps/", documentRef.baseURI).href,
      cMapPacked: true,
      standardFontDataUrl: new URL("./vendor/pdf-fonts/", documentRef.baseURI).href,
    });
    const refusal = new Promise((_, reject) => {
      loading.onPassword = (submitPassword, reason) => {
        if (signal?.aborted) return;
        const password = askPassword(reason === pdfLibrary.PasswordResponses.INCORRECT_PASSWORD);
        if (password === null) reject(abortError());
        else submitPassword(password);
      };
    });
    try {
      return await unlessAborted(Promise.race([loading.promise, refusal]), signal);
    } catch (error) {
      release(loading);
      throw error;
    }
  }

  async function readBuffer(buffer, wantedPage = 1, { signal } = {}) {
    const documentProxy = await openDocument(buffer, signal);
    try {
      const pageCount = documentProxy.numPages;
      const pageNumber = Math.min(Math.max(1, wantedPage), pageCount);
      const image = await renderPage(documentProxy, pageNumber, { signal });
      return { documentProxy, image, pageCount, pageNumber };
    } catch (error) {
      release(documentProxy);
      throw error;
    }
  }

  return { disposeDocument: release, readBuffer, renderPage, renderPageCanvas };
}
