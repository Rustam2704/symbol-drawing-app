import assert from "node:assert/strict";
import test from "node:test";

import { createPdfService } from "../modules/pdf-service.js";

function createHarness({ getPage, ...options } = {}) {
  const calls = { cleaned: 0, destroyed: 0, pages: [] };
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
    loading.destroy = () => reject(new Error("Worker was destroyed"));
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
  const { loading, pdfLibrary, service } = createHarness({ askPassword: () => null });
  const reading = service.readBuffer(new ArrayBuffer(1));
  loading.onPassword(() => {}, pdfLibrary.PasswordResponses.NEED_PASSWORD);
  await assert.rejects(reading, { name: "AbortError" });
});

test("a missing PDF library is reported", async () => {
  const service = createPdfService({ pdfLibrary: undefined, workerSrc: "worker.js" });
  await assert.rejects(service.readBuffer(new ArrayBuffer(1)), /PDF support did not load/);
});
