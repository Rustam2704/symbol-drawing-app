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

  function requireLibrary() {
    if (!pdfLibrary) {
      throw new Error("PDF support did not load. Check your internet connection and reload.");
    }
    return pdfLibrary;
  }

  async function renderPageCanvas(documentProxy, pageNumber, scale = 1) {
    const page = await documentProxy.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const canvas = documentRef.createElement("canvas");
    const context = canvas.getContext("2d");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: context, viewport }).promise;
    page.cleanup();
    return canvas;
  }

  async function renderPage(documentProxy, pageNumber) {
    const canvas = await renderPageCanvas(documentProxy, pageNumber, 2);
    return canvasToImage(canvas);
  }

  async function openDocument(buffer) {
    const loading = requireLibrary().getDocument({
      data: buffer,
      // The document must not be able to run code of its own on the page.
      isEvalSupported: false,
      // Chinese text whose font is not inside the file is unreadable without these tables.
      cMapUrl: new URL("./vendor/pdf-cmaps/", documentRef.baseURI).href,
      cMapPacked: true,
      standardFontDataUrl: new URL("./vendor/pdf-fonts/", documentRef.baseURI).href,
    });
    let cancelled = false;
    loading.onPassword = (submitPassword, reason) => {
      const password = askPassword(reason === pdfLibrary.PasswordResponses.INCORRECT_PASSWORD);
      if (password === null) {
        cancelled = true;
        loading.destroy();
      } else {
        submitPassword(password);
      }
    };
    try {
      return await loading.promise;
    } catch (error) {
      if (cancelled) error.name = "AbortError";
      throw error;
    }
  }

  async function readBuffer(buffer, wantedPage = 1) {
    const documentProxy = await openDocument(buffer);
    try {
      const pageCount = documentProxy.numPages;
      const pageNumber = Math.min(Math.max(1, wantedPage), pageCount);
      return { documentProxy, image: await renderPage(documentProxy, pageNumber), pageCount, pageNumber };
    } catch (error) {
      disposeDocument(documentProxy);
      throw error;
    }
  }

  function disposeDocument(documentProxy) {
    try {
      return documentProxy?.destroy?.();
    } catch {
      return undefined;
    }
  }

  return { disposeDocument, readBuffer, renderPage, renderPageCanvas };
}
