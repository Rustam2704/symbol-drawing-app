from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse
import json
import mimetypes
import os
import shutil
import subprocess
import sys
from email.utils import formatdate
from pathlib import Path

from native_file_dialogs import DialogAbandoned, select_image_folder, select_image_or_pdf

from server_library import (
    IMAGE_EXTENSIONS,
    IMAGES_DIR,
    LIBRARY_EXTENSIONS,
    ROOT,
    decode_image_data_url,
    file_url,
    file_version,
    list_library_items,
    make_item,
    resolve_folder,
    resolve_named_file,
    resolve_selected_library_file,
    save_cropped_image,
    version_of,
)
from symbol_library import (
    FONT_SOURCES,
    STUDY_SETS,
    describe_study_set,
    discard_unfinished_sets,
    generate_study_set,
    get_hanzi,
    list_study_sets,
    resolve_study_set_folder,
)

PORT = int(os.environ.get("PORT", "5173"))
JSON_LIMIT = 30 * 1024 * 1024
CROP_LIMIT = 256 * 1024 * 1024

# The program itself: its pages, styles and scripts in the top folder, and these folders.
PROGRAM_FILE_TYPES = {".html", ".css", ".js"}
PROGRAM_FOLDERS = {"modules", "web", "vendor", "assets", "references"}
USER_FILE_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'"


def file_policy(path):
    """The Content-Security-Policy of a file, whatever address it is asked for by.

    A picture of the user opened on its own must not run scripts as a page of this server.
    """
    try:
        parts = path.relative_to(ROOT).parts
    except ValueError:
        return USER_FILE_POLICY
    if len(parts) == 1:
        is_program = path.suffix.lower() in PROGRAM_FILE_TYPES
    else:
        is_program = parts[0] in PROGRAM_FOLDERS
    return "" if is_program else USER_FILE_POLICY


def open_in_file_manager(folder):
    if sys.platform == "win32":
        os.startfile(folder)
        return
    opener = "open" if sys.platform == "darwin" else "xdg-open"
    if not shutil.which(opener):
        raise RuntimeError(f"Open this folder by hand: {folder}")
    subprocess.Popen(
        [opener, str(folder)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        start_new_session=True,
    )


class DrawingAppHandler(SimpleHTTPRequestHandler):
    # Fixed here because Windows takes these types from its registry, where other programs
    # change them; a module with a wrong type is refused by the browser.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".txt": "text/plain; charset=utf-8",
        ".svg": "image/svg+xml",
        ".wasm": "application/wasm",
    }

    def __init__(self, *args, **kwargs):
        self.cache_control_sent = False
        self.content_policy = ""
        self.answer_started = False
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_request(self, code="-", size="-"):
        # One line per request says nothing to the user, and a console window that is held
        # by a text selection would block every answer.
        pass

    def send_response(self, code, message=None):
        self.answer_started = True
        super().send_response(code, message)

    def send_header(self, keyword, value):
        if keyword.lower() == "cache-control":
            self.cache_control_sent = True
        super().send_header(keyword, value)

    def end_headers(self):
        if not self.cache_control_sent:
            self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        # Another site must not lay a page of the pad invisibly under its own buttons.
        policies = [policy for policy in (self.content_policy, "frame-ancestors 'none'") if policy]
        self.send_header("Content-Security-Policy", "; ".join(policies))
        self.send_header("X-Frame-Options", "DENY")
        super().end_headers()

    def is_own_request(self):
        """True only for the pad's own pages: other sites in the same browser get no answer."""
        host = (self.headers.get("Host") or "").lower()
        own_hosts = {f"{name}:{self.server.server_port}" for name in ("127.0.0.1", "localhost")}
        if host not in own_hosts:
            return False
        origin = self.headers.get("Origin")
        if origin and origin.lower() not in {f"http://{name}" for name in own_hosts}:
            return False
        site = self.headers.get("Sec-Fetch-Site")
        if site in {None, "same-origin", "none"}:
            return True
        # A link on another site may open a page in a tab, but neither put it into a frame
        # nor call the API behind it.
        return (
            self.command in {"GET", "HEAD"}
            and self.headers.get("Sec-Fetch-Mode") == "navigate"
            and self.headers.get("Sec-Fetch-Dest") == "document"
            and not urlparse(self.path).path.startswith("/api/")
        )

    def send_head(self):
        relative = urlparse(self.path).path
        path = Path(self.translate_path(self.path))
        try:
            segments = path.relative_to(ROOT).parts
        except ValueError:
            segments = (".",)
        if any(segment.startswith(".") for segment in segments):
            # .git, .deploy and the like are not part of the site.
            self.send_error(404)
            return None
        if path.is_dir() and relative != "/":
            self.send_error(404)
            return None
        if path.is_dir():
            path = path / "index.html"
        self.content_policy = file_policy(path)
        if "If-Modified-Since" in self.headers and path.is_file():
            # The base class answers "not modified" for every OLDER file as well, so a file
            # that was put back to an earlier state would never reach the browser.
            current = formatdate(int(path.stat().st_mtime), usegmt=True)
            if self.headers["If-Modified-Since"] != current:
                del self.headers["If-Modified-Since"]
        return super().send_head()

    def do_HEAD(self):
        if not self.is_own_request():
            self.send_error(403)
            return
        super().do_HEAD()

    def do_GET(self):
        self.answer(self.route_get)

    def do_POST(self):
        self.answer(self.route_post)

    def answer(self, route):
        """Run the handler of a request; what it did not foresee is answered here."""
        try:
            if self.is_own_request():
                route()
            else:
                self.send_error(403)
        except Exception as error:
            self.log_error("%s %s failed: %r", self.command, self.path, error)
            if self.answer_started:
                # A second answer would become part of the first one.
                self.close_connection = True
                return
            # A path that is not valid text may be part of the message, and could not be sent.
            message = (str(error) or type(error).__name__).encode("utf-8", "backslashreplace")
            self.send_json(500, {"ok": False, "error": message.decode("utf-8")})

    def route_get(self):
        parsed = urlparse(self.path)
        if parsed.path in {"/generate", "/generate/"}:
            self.send_page("generate.html")
            return

        if parsed.path in {"/learn", "/learn/"}:
            self.send_page("learn.html")
            return

        if parsed.path == "/api/images":
            self.send_images()
            return

        if parsed.path == "/api/file":
            self.send_file()
            return

        if parsed.path == "/api/select-folder":
            self.select_folder()
            return

        if parsed.path == "/api/select-file":
            self.select_file()
            return

        if parsed.path == "/api/hanzi":
            self.send_hanzi()
            return

        if parsed.path == "/api/symbol-sets":
            self.send_json(200, {"ok": True, "sets": list_study_sets()})
            return

        if parsed.path == "/api/symbol-fonts":
            fonts = [{"id": key, "label": value["label"]} for key, value in FONT_SOURCES.items()]
            self.send_json(200, {"ok": True, "fonts": fonts})
            return

        super().do_GET()

    def route_post(self):
        path = urlparse(self.path).path
        if path == "/api/crop-image":
            self.crop_image()
            return

        if path == "/api/generate-symbol-set":
            self.generate_symbol_set()
            return

        if path == "/api/open-study-folder":
            self.open_study_folder()
            return

        self.send_error(404)

    def send_images(self):
        try:
            query = parse_qs(urlparse(self.path).query)
            raw_folder = query.get("dir", [""])[0]
            # A folder named in the address of the page can come from anybody's link,
            # so only the program's own study sets are accepted from there.
            if query.get("from", [""])[0] == "link":
                folder = resolve_study_set_folder(raw_folder)
            else:
                folder = resolve_folder(raw_folder)
            payload = {"folder": str(folder), "items": list_library_items(folder)}
        except Exception as error:
            self.send_json(400, {"ok": False, "items": [], "error": str(error)})
            return
        self.send_json(200, payload)

    def send_page(self, name):
        page = (ROOT / name).resolve()
        if not page.is_file():
            self.send_error(404)
            return
        body = page.read_bytes()
        self.content_policy = file_policy(page)
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_hanzi(self):
        try:
            query = parse_qs(urlparse(self.path).query)
            character = query.get("character", [""])[0]
            self.send_json(200, {"ok": True, "hanzi": get_hanzi(character)})
        except Exception as error:
            self.send_json(400, {"ok": False, "error": str(error)})

    def generate_symbol_set(self):
        try:
            payload = self.read_json()
            folder, manifest = generate_study_set(
                payload.get("name"), payload.get("text"), payload.get("fonts")
            )
            items = list_library_items(folder)
            self.send_json(
                200,
                {
                    "ok": True,
                    "folder": str(folder.resolve()),
                    "manifest": manifest,
                    # What Learn shows for this set: without the characters no font had.
                    "set": describe_study_set(folder),
                    "items": items,
                },
            )
        except Exception as error:
            self.send_json(400, {"ok": False, "error": str(error)})

    def open_study_folder(self):
        try:
            folder = resolve_study_set_folder(self.read_json().get("folder"))
            open_in_file_manager(folder)
            self.send_json(200, {"ok": True})
        except Exception as error:
            self.send_json(400, {"ok": False, "error": str(error)})

    def send_file(self):
        query = parse_qs(urlparse(self.path).query)
        try:
            folder = resolve_folder(query.get("dir", [""])[0])
            file_path = resolve_named_file(folder, query.get("name", [""])[0])
            if file_path.suffix.lower() not in LIBRARY_EXTENSIONS:
                raise ValueError("Only pictures and PDF files are served.")
            handle = file_path.open("rb")
        except Exception as error:
            self.send_json(404, {"ok": False, "error": str(error)})
            return

        with handle:
            # Of the open file: the name may belong to another one by now.
            status = os.fstat(handle.fileno())
            # The address of a listed file carries its version. The page takes the answer for that
            # version and keeps it, so other bytes are never sent under it.
            version = query.get("v", [""])[0]
            if version and version != version_of(status):
                message = "The file was changed after the list was read. Press Refresh and open it again."
                self.send_json(409, {"ok": False, "changed": True, "error": message})
                return
            self.content_policy = file_policy(file_path)
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(file_path.name)[0] or "application/octet-stream")
            self.send_header("Cache-Control", "private, max-age=31536000" if version else "no-cache")
            self.send_header("Content-Length", str(status.st_size))
            self.end_headers()
            try:
                shutil.copyfileobj(handle, self.wfile)
            except OSError:
                # The headers are out: a second answer would become part of the picture.
                self.close_connection = True

    def dialog_options(self):
        query = parse_qs(urlparse(self.path).query)
        try:
            # Only where the dialog opens: a folder that is gone must not prevent it.
            initial_dir = resolve_folder(query.get("dir", [""])[0])
        except (OSError, ValueError):
            initial_dir = IMAGES_DIR.resolve()
        x, y = (int(float(query.get(name, ["120"])[0])) for name in ("x", "y"))
        return str(initial_dir), x, y

    def select_folder(self):
        try:
            selected = select_image_folder(*self.dialog_options(), client=self.connection)
            folder = str(resolve_folder(selected)) if selected else ""
            self.send_json(200, {"ok": True, "folder": folder})
        except DialogAbandoned as gone:
            self.log_error("%s", gone)
        except Exception as error:
            self.send_json(400, {"ok": False, "error": str(error)})

    def select_file(self):
        try:
            selected = select_image_or_pdf(*self.dialog_options(), client=self.connection)
            if not selected:
                self.send_json(200, {"ok": True, "item": None, "folder": ""})
                return

            file_path = resolve_selected_library_file(selected)
            self.send_json(200, {"ok": True, "folder": str(file_path.parent), "item": make_item(file_path)})
        except DialogAbandoned as gone:
            self.log_error("%s", gone)
        except Exception as error:
            self.send_json(400, {"ok": False, "error": str(error)})

    def send_json(self, status, payload):
        # NaN and Infinity are no JSON: the page could not read any of the answer.
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self, limit=JSON_LIMIT):
        if self.headers.get_content_type() != "application/json":
            raise ValueError("Only JSON requests are accepted.")
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0:
            raise ValueError("The request is empty.")
        if length > limit:
            raise ValueError(f"The request is larger than {limit // (1024 * 1024)} MB.")

        return json.loads(self.rfile.read(length).decode("utf-8"))

    def crop_image(self):
        try:
            payload = self.read_json(CROP_LIMIT)
            folder = resolve_folder(str(payload.get("folder") or ""))
            name = str(payload.get("name") or "")
            data_url = str(payload.get("dataUrl") or "")
            image_path = resolve_named_file(folder, name)

            if image_path.suffix.lower() not in IMAGE_EXTENSIONS:
                raise ValueError("Only image files can be cropped.")

            cropped_mime, cropped_bytes = decode_image_data_url(data_url)

            output_path, archived_path = save_cropped_image(
                folder,
                image_path,
                cropped_mime,
                cropped_bytes,
                expected_version=str(payload.get("version") or ""),
            )
            stat = output_path.stat()
            self.send_json(
                200,
                {
                    "ok": True,
                    "folder": str(folder),
                    "name": output_path.name,
                    "archivedPath": str(archived_path),
                    "leftover": image_path.name
                    if output_path != image_path and image_path.exists()
                    else "",
                    "mtime": stat.st_mtime,
                    "size": stat.st_size,
                    "version": file_version(output_path),
                    "url": file_url(folder, output_path.name),
                },
            )
        except Exception as error:
            self.send_json(400, {"ok": False, "error": str(error)})


class DrawingAppServer(ThreadingHTTPServer):
    # On Windows this option lets two servers share one port, and either of them answers.
    allow_reuse_address = os.name != "nt"
    daemon_threads = True


def main():
    os.chdir(ROOT)
    try:
        server = DrawingAppServer(("127.0.0.1", PORT), DrawingAppHandler)
    except OSError as error:
        sys.exit(
            f"Port {PORT} is not free ({error.strerror}). "
            f"The drawing app is probably running already: http://127.0.0.1:{PORT}"
        )
    with server:
        # Before anything is served. A set that another server is building right now is safe:
        # its builder holds the lock of its folder.
        discard_unfinished_sets()
        print(f"Drawing app server: http://127.0.0.1:{PORT}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nDrawing app server stopped.")


if __name__ == "__main__":
    main()
