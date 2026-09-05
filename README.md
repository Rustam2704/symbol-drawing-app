# Symbol Drawing App

Local browser drawing pad for tracing images and PDF pages. The application runs without a build step and is served by a small Python server.

## Run

```powershell
python -m pip install -r requirements.txt
npm install
python server.py
```

Open <http://127.0.0.1:5173>. On Windows, `start-app.bat` starts the same server.

## Verify

```powershell
npm test
```

The command runs the JavaScript unit tests and Python server tests. Browser-level checks should cover loading the library, selecting an image/PDF, crop dialogs, drawing, clear, and undo.

## Architecture

- `app.js` — application state, orchestration, drawing input, and top-level event wiring.
- `modules/history.js` — bounded 20-action history with snapshot sharing.
- `assets/delete-trajectories-1000x1000-1000-js-wave-shift-010s.dtv` stores all 61 ready frames for 1000 deterministic motions. `assets/delete-particle-map-1000x1000-1000-wave-shift-010s.dpm` stores one precomputed `uint16` for every pixel: lower 10 bits select the motion and upper 6 bits store the final wave/time-shift delay. The browser performs no randomization, noise, trajectory generation, or delay generation; it only compacts opaque pixels, decodes their stored values, selects the current recorded frame, and draws it.
- `modules/crop-*`, `modules/auto-crop.js`, `modules/image-crop-service.js` — crop geometry, analysis, rendering, and encoding.
- `modules/library-*`, `web/browser-files.js` — server/browser file access, sorting, request cancellation, and DOM rendering.
- `modules/pdf-service.js`, `modules/media-loader.js` — image and PDF decoding.
- `modules/audio-effects.js`, `modules/sprite-animation.js` — effect resources and animations.
- `server.py` — HTTP routes and file-dialog integration.
- `server_library.py` — validated filesystem and image-data helpers.
- `generate.html`, `generate.js` — local Chinese photo OCR with PaddleOCR.js PP-OCRv5, font selection, and study-set generation at `/generate`.
- `vendor/paddleocr/` — locally bundled official PaddleOCR.js browser runtime, worker, ONNX models, and no-CDN model assets.
- `learn.html`, `learn.js` — static browser adapter for the original Make Me a Hanzi `demo` interface: handwriting input, candidate matching, character metadata, decomposition, and stroke-order animation.
- `symbol_library.py` — indexed Make Me a Hanzi lookup, font rendering, manifests, and hard-linked study-set storage.
- `references/` — complete local clones of Make Me a Hanzi, KNMaiyuan, and Yozai Font. Make Me a Hanzi `demo` and `tool` branches are checked out as separate worktrees; the Yozai release TTF is stored under its clone in `fonts/`.
- `symbol-libraries/` — ignored, on-demand canonical PNG cache for font glyphs.
- `study-sets/` — ignored, generated user folders. Each selected font has its own subfolder; image files are NTFS hard links when supported.
- `archive/tesseract-ocr-prototype/` — retained former Tesseract OCR runtime; it is not loaded by the application.
- `tests/` — JavaScript and Python unit tests.
- `archive/` — files retained for manual review but not used by the running app.

Static HTML, CSS, and JavaScript are served with revalidation enabled so module changes cannot be mixed with stale browser cache entries.
