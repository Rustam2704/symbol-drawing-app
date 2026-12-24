import assert from "node:assert/strict";
import test from "node:test";

import { createPdfService } from "../modules/pdf-service.js";

function createHarness({ getPage, ...options } = {}) {
  const calls = { cleaned: 0, destroyed: 0, loadingDestroyed: 0, pages: [] };
  const documentProxy = {
    numPages: 2,
    getPage: getPage || (async (pageNumber) => {
      calls.pages.push(pageNumber);
      return {
        getViewport: ({ scale }) => ({ width: 100 * scale, height: 50 * scale }),
        render: () => ({ promise: Promise.resolve() }),
        cleanup() { calls.cleaned += 1; },
      };
    }),
    destroy() { calls.destroyed += 1; },
  };
  const loading = {};
  loading.promise = new Promise((resolve, reject) => {
    loading.resolve = () => resolve(documentProxy);
    loading.fail = reject;
    // As the real one: a loading that is destroyed may leave its promise without an answer.
    loading.destroy = async () => { calls.loadingDestroyed += 1; };
  });
  const pdfLibrary = {
    GlobalWorkerOptions: {},
    PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
    getDocument(parameters) {
      calls.parameters = parameters;
      return loading;
    },
  };
  const service = createPdfService({
    pdfLibrary,
    workerSrc: "worker.js",
    canvasToImage: async (canvas) => ({ width: canvas.width, height: canvas.height }),
    documentRef: {
      baseURI: "http://localhost:5173/",
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({}),
      }),
    },
    ...options,
  });
  return { calls, documentProxy, loading, pdfLibrary, service };
}

test("PDF service loads, renders, and disposes documents", async () => {
  const { calls, documentProxy, loading, pdfLibrary, service } = createHarness();
  loading.resolve();
  const result = await service.readBuffer(new ArrayBuffer(1));
  assert.equal(pdfLibrary.GlobalWorkerOptions.workerSrc, "worker.js");
  assert.equal(calls.parameters.isEvalSupported, false);
  assert.equal(calls.parameters.cMapUrl, "http://localhost:5173/vendor/pdf-cmaps/");
  assert.equal(result.pageCount, 2);
  assert.equal(result.pageNumber, 1);
  assert.deepEqual(result.image, { width: 200, height: 100 });
  assert.equal(calls.cleaned, 1);
  assert.equal(calls.destroyed, 0);
  service.disposeDocument(documentProxy);
  assert.equal(calls.destroyed, 1);
});

test("a page beyond the end of the document opens the last one", async () => {
  const { calls, loading, service } = createHarness();
  loading.resolve();
  assert.equal((await service.readBuffer(new ArrayBuffer(1), 9)).pageNumber, 2);
  assert.deepEqual(calls.pages, [2]);
});

test("a document whose page cannot be shown is released", async () => {
  const { calls, loading, service } = createHarness({
    getPage: async () => {
      throw new Error("broken page");
    },
  });
  loading.resolve();
  await assert.rejects(service.readBuffer(new ArrayBuffer(1)), /broken page/);
  assert.equal(calls.destroyed, 1);
});

test("a protected document asks for the password again until it fits", async () => {
  const questions = [];
  const { loading, pdfLibrary, service } = createHarness({
    askPassword(wasWrong) {
      questions.push(wasWrong);
      return wasWrong ? "right" : "wrong";
    },
  });
  const submitted = [];
  const reading = service.readBuffer(new ArrayBuffer(1));
  loading.onPassword((password) => submitted.push(password), pdfLibrary.PasswordResponses.NEED_PASSWORD);
  loading.onPassword((password) => submitted.push(password), pdfLibrary.PasswordResponses.INCORRECT_PASSWORD);
  loading.resolve();
  await reading;
  assert.deepEqual(questions, [false, true]);
  assert.deepEqual(submitted, ["wrong", "right"]);
});

test("closing the password question cancels the opening", async () => {
  const { calls, loading, pdfLibrary, service } = createHarness({ askPassword: () => null });
  const reading = service.readBuffer(new ArrayBuffer(1));
  loading.onPassword(() => {}, pdfLibrary.PasswordResponses.NEED_PASSWORD);
  await assert.rejects(reading, { name: "AbortError" });
  assert.equal(calls.loadingDestroyed, 1);
});

test("a damaged document is released and its error is reported", async () => {
  const { calls, loading, service } = createHarness();
  const reading = service.readBuffer(new ArrayBuffer(1));
  loading.fail(new Error("Invalid PDF structure."));
  await assert.rejects(reading, /Invalid PDF structure/);
  assert.equal(calls.loadingDestroyed, 1);
});

test("an opening that was given up is released and asks no password", async () => {
  let questions = 0;
  const { calls, loading, pdfLibrary, service } = createHarness({
    askPassword() {
      questions += 1;
      return "password";
    },
  });
  const controller = new AbortController();
  const reading = service.readBuffer(new ArrayBuffer(1), 1, { signal: controller.signal });
  controller.abort();
  loading.onPassword(() => {}, pdfLibrary.PasswordResponses.NEED_PASSWORD);
  await assert.rejects(reading, { name: "AbortError" });
  assert.equal(questions, 0);
  assert.equal(calls.loadingDestroyed, 1);
});

test("a page that is not wanted any more stops being drawn", async () => {
  let cancelled = 0;
  const { calls, documentProxy, service } = createHarness({
    getPage: async () => ({
      getViewport: () => ({ width: 1, height: 1 }),
      render: () => ({ promise: new Promise(() => {}), cancel() { cancelled += 1; } }),
      cleanup() { calls.cleaned += 1; },
    }),
  });
  const controller = new AbortController();
  const drawing = service.renderPageCanvas(documentProxy, 1, 1, { signal: controller.signal });
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  controller.abort();
  await assert.rejects(drawing, { name: "AbortError" });
  assert.equal(cancelled, 1);
  assert.equal(calls.cleaned, 1);
});

test("a page that the document never answers for does not hold up its caller", async () => {
  const { documentProxy, service } = createHarness({ getPage: () => new Promise(() => {}) });
  const controller = new AbortController();
  const drawing = service.renderPageCanvas(documentProxy, 1, 1, { signal: controller.signal });
  controller.abort();
  await assert.rejects(drawing, { name: "AbortError" });
});

test("a missing PDF library is reported", async () => {
  const service = createPdfService({ pdfLibrary: undefined, workerSrc: "worker.js" });
  await assert.rejects(service.readBuffer(new ArrayBuffer(1)), /PDF support did not load/);
});

test("a page asked for with a signal already given up is not waited for", async () => {
  const service = createPdfService({ pdfLibrary: undefined });
  const controller = new AbortController();
  controller.abort();
  const drawing = service.renderPageCanvas({ getPage: () => new Promise(() => {}) }, 1, 1, { signal: controller.signal });
  const late = new Promise((resolve) => { setTimeout(resolve, 100, "still waiting"); });
  const outcome = await Promise.race([drawing.then(() => "drawn", (error) => error.name), late]);
  assert.equal(outcome, "AbortError");
});

test("a page before the first one opens the first", async () => {
  const pages = [];
  const documentProxy = {
    numPages: 2,
    getPage: async (number) => {
      pages.push(number);
      return { getViewport: () => ({}), render: () => ({ promise: Promise.resolve() }), cleanup() {} };
    },
  };
  const service = createPdfService({
    pdfLibrary: { getDocument: () => ({ promise: Promise.resolve(documentProxy) }) },
    canvasToImage: async () => null,
    documentRef: { baseURI: "http://localhost/", createElement: () => ({ getContext: () => ({}) }) },
  });
  assert.equal((await service.readBuffer(new ArrayBuffer(1), 0)).pageNumber, 1);
  assert.deepEqual(pages, [1]);
});
