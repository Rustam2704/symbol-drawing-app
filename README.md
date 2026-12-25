# Symbol Drawing App

Local browser drawing pad for tracing images and PDF pages. The application runs without a build step and is served by a small Python server.

## Run

Linux and macOS: `./start-app.sh`. Windows: `start-app.bat`. Then open <http://127.0.0.1:5173>.

- Python 3 is enough for the pad and for Learn. Pillow (`python -m pip install -r requirements.txt`, on Arch `python-pillow`) is needed only to make font pictures on Generate Symbols.
- On Linux the file dialog is the desktop's own (xdg-desktop-portal, through PyGObject); Windows and macOS use Tk. Tk is not needed on Linux.
- Learn and Generate Symbols read `references/` (see below). A clone from GitHub contains only empty links there; the data has to be copied in.
- `npm install` is not needed to run the application, only to rebuild the files in `vendor/`.

## The site

<https://signs.fanatic.space> shows the pad alone: Learn and Generate Symbols need the program's server. The site is written out and published from `site/`:

```sh
cd site
cargo run --release      # writes site/out
wrangler deploy          # publishes it (Cloudflare Worker `signs`)
```

- `site/src/main.rs` copies what the pad loads to `out/r/<release>/` and names the release by the bytes of everything in it. The page (`out/index.html`) is `index.html` with the lines of `site/head.html`: the address of the release, the note that there is no server (the pad then opens folders through the browser and hides the links to the other pages), the manifest and the service worker.
- `site/sw.js` keeps a whole release for work without a network. A newer release is fetched next to it and takes over once it is stored whole; a page that runs keeps the files of its own release and shows the newer one when it is opened the next time.
- A page always runs the files of its own release, whatever a browser or an older worker has kept. The local server never has a service worker.
- `wrangler deploy -c wrangler.staging.jsonc` publishes the same folder under a trial address.

## Verify

```powershell
npm test
```

The command runs the JavaScript unit tests and Python server tests. Browser-level checks should cover loading the library, selecting an image/PDF, crop dialogs, drawing, clear, and undo.

## Architecture

- `app.js` — application state, orchestration, drawing input, and top-level event wiring.
- `modules/history.js` — undo steps (the last 200); steps share the finished strokes, which never change.
- `modules/stroke-layer.js` — finished strokes drawn once into their own layer, so that a new stroke does not redraw them.
- `modules/picture-layout.js` — the whole place of the picture on the pad (area, fit, scale, offsets): it follows the window until something is drawn on it, and the drawing remembers it for every picture that was drawn on.
- `modules/session-store.js` — the drawing, pen colours, folder and open picture, kept across a reload and a closed tab. It decides which stored record is the newest of its tab.
- `modules/tab-identity.js` — the name of a browser tab, kept in the tab's own storage. Every page of the program (pad, Learn, Generate) calls it when it loads.
- `modules/notice-line.js` — the line with messages: what the last action said, and the states that still hold.
- `modules/range-slider.js` — a slider, the value its position stands for, and its label.
- `modules/folder-choice.js`, `modules/folder-path-field.js` — which folder is wanted, and the field that shows its path and takes another one.
- `assets/delete-trajectories-1000x1000-1000-js-wave-shift-010s.dtv` stores all 61 ready frames for 1000 deterministic motions. `assets/delete-particle-map-1000x1000-1000-wave-shift-010s.dpm` stores one precomputed `uint16` for every pixel: lower 10 bits select the motion and upper 6 bits store the final wave/time-shift delay. The browser performs no randomization, noise, trajectory generation, or delay generation; it only compacts opaque pixels, decodes their stored values, selects the current recorded frame, and draws it.
- `modules/crop-*`, `modules/auto-crop.js`, `modules/image-crop-service.js` — crop geometry, analysis, rendering, and encoding; `modules/crop-frame.js` keeps the frame of a crop dialog in pixels of the picture.
- `modules/library-*`, `web/browser-files.js` — server/browser file access, sorting, request cancellation, and DOM rendering; `modules/library-panel.js` decides whether the panel shows the folder or the pages of the open PDF.
- `modules/pdf-service.js`, `modules/media-loader.js` — image and PDF decoding.
- `modules/audio-effects.js`, `modules/sprite-animation.js` — effect resources and animations.
- `site/` — what the published site adds to the pad, and the program that writes the site out (see "The site").
- `server.py` — HTTP routes. Answers only the application's own pages (Host, Origin and Sec-Fetch-Site are checked), never files whose name begins with a dot.
- `native_file_dialogs.py`, `portal_file_dialog.py` — the system's file dialog on Windows/macOS and on Linux.
- `server_library.py` — validated filesystem and image-data helpers. A crop keeps the original under a free name in `crop-originals-signs-app`, keeps the file's date, and is refused when the file changed after it was opened.
- `file_lock.py` — a lock between threads and programs that ends with its holder; saving a crop and building a set take it.
- `generate.html`, `generate.js` — local Chinese photo OCR with PaddleOCR.js PP-OCRv5, font selection, and study-set generation at `/generate`.
- `vendor/paddleocr/` — locally bundled official PaddleOCR.js browser runtime, worker, ONNX models, and no-CDN model assets.
- `learn.html`, `learn.js` — static browser adapter for the original Make Me a Hanzi `demo` interface: handwriting input, candidate matching, character metadata, decomposition, and stroke-order animation.
- `symbol_library.py` — indexed Make Me a Hanzi lookup, font rendering, manifests, and study sets.
- `vendor/paddleocr/ort/` — ONNX Runtime 1.24.3, the version the bundled worker was built with. `vendor/jquery/`, `vendor/pdf-cmaps/`, `vendor/pdf-fonts/` — the files Learn and the PDF reader load.
- `references/` — complete local clones of Make Me a Hanzi, KNMaiyuan, and Yozai Font. Make Me a Hanzi `demo` and `tool` branches are checked out as separate worktrees; the Yozai release TTF is stored under its clone in `fonts/`.
- `symbol-libraries/` — ignored, on-demand canonical PNG cache for font glyphs.
- `study-sets/` — ignored, generated user folders. Each selected font has its own subfolder; the pictures are copies, so that editing one set leaves the others alone.
- `archive/tesseract-ocr-prototype/` — retained former Tesseract OCR runtime; it is not loaded by the application.
- `tests/` — JavaScript and Python unit tests.
- `archive/` — files retained for manual review but not used by the running app.

Static HTML, CSS, and JavaScript are served with revalidation enabled so module changes cannot be mixed with stale browser cache entries.
