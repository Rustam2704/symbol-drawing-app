from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit
import errno
import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import traceback
from email.utils import formatdate
from io import BytesIO
from pathlib import Path

from native_file_dialogs import DialogAbandoned, select_image_folder, select_image_or_pdf
from program_log import ESCAPES as LOG_ESCAPES, say

from server_library import (
    IMAGE_EXTENSIONS,
    IMAGES_DIR,
    ROOT,
    decode_image_data_url,
    file_url,
    file_version,
    folder_name,
    kind_of,
    list_library_items,
    make_item,
    open_library_file,
    real_library_file,
    real_place,
    refuse_unreadable_name,
    resolve_folder,
    resolve_named_file,
    resolve_selected_library_file,
    save_cropped_image,
    type_of,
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

LAST_PORT = 65535


def read_port(asked):
    """Return the number of the port that the text names, 0 for anything else."""
    is_number = asked.isascii() and asked.isdigit() and len(asked) <= len(str(LAST_PORT))
    return int(asked) if is_number and int(asked) <= LAST_PORT else 0


def another_port(port):
    """A port to advise in place of one that cannot be had: not one of the system's."""
    return 5173 if port < 1024 else port - 1 if port == LAST_PORT else port + 1


# main() says what is wrong with a port that is none; an import of this file goes on.
PORT_ASKED = os.environ.get("PORT", "5173")
PORT = read_port(PORT_ASKED)
# For the whole question to whatever holds the port, and for all of its answer.
HOLDER_SECONDS = 2
HOLDER_BYTES = 64 * 1024
JSON_LIMIT = 30 * 1024 * 1024
CROP_LIMIT = 256 * 1024 * 1024

# The program itself: its pages, styles and scripts in the top folder, and these folders.
PROGRAM_FILE_TYPES = {".html", ".css", ".js"}
PROGRAM_FOLDERS = {"modules", "web", "vendor", "assets", "references"}
PAGES = {
    "/generate": "generate.html",
    "/generate/": "generate.html",
    "/learn": "learn.html",
    "/learn/": "learn.html",
}
USER_FILE_POLICY = "sandbox; default-src 'none'; style-src 'unsafe-inline'"

STALE_PAGE = b"""<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Restart the drawing app</title>
<h1>Restart the drawing app</h1>
<p>The program's files were changed after this server was started, so the pages on disk and
the running server no longer fit each other. Stop the server (Ctrl+C in its terminal, or close
its window) and start the app again. A drawing that was on the pad is kept by this browser tab.</p>
</html>
"""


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


def program_modules(folder=ROOT):
    """The files of the loaded modules that lie directly in the folder, the main script included."""
    folder = Path(folder).resolve()
    files = set()
    for module in list(sys.modules.values()):
        name = getattr(module, "__file__", None)
        if name:
            path = Path(name).resolve()
            if path.parent == folder:
                files.add(path)
    return files


class CodeIdentity:
    """Which version of some files was on disk when this object was made."""

    def __init__(self, files):
        self.files = sorted(files, key=lambda path: path.name)
        # The identity is what is on disk now. A file that changed between the loading of the
        # modules and this moment is not noticed. The stamps are taken before the bytes only so
        # that a change during the reading shows as stale later.
        self.stamps = self.read_stamps()
        self.code = self.read_digest()

    def read_stamps(self):
        return [(status.st_size, status.st_mtime_ns) for status in (path.stat() for path in self.files)]

    def read_digest(self):
        digest = hashlib.sha256()
        for path in self.files:
            data = path.read_bytes()
            digest.update(os.fsencode(path.name) + b"\0%d\0" % len(data))
            digest.update(data)
        return digest.hexdigest()

    def is_stale(self):
        try:
            if self.read_stamps() == self.stamps:
                return False
            # A file that was only touched is not a change.
            return self.read_digest() != self.code
        except OSError:
            return True


def code_identity():
    """The code of this process."""
    return CodeIdentity(program_modules())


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


def own_hosts(port):
    """The names by which a browser calls the server on this port."""
    names = {"127.0.0.1", "localhost"}
    hosts = {f"{name}:{port}" for name in names}
    # The port that "http" means by itself is left out of the address.
    return hosts | names if port == 80 else hosts


def can_name_a_file(path):
    """Whether the system takes the text as a path at all: only then can it be asked about it."""
    try:
        return b"\0" not in os.fsencode(path)
    except UnicodeEncodeError:
        # Half of a surrogate pair, which an address can carry.
        return False


def is_hidden(typed_path, real_path, root, real_root):
    """Whether an address of the program leads to a file or folder whose name begins with a dot.

    The typed names alone do not tell: Windows also calls ".deploy" "DEPLOY~1", and a link may
    lead into a hidden folder. A real place outside the program is where the user put a folder
    of theirs, and is not judged by its names. Without a real place (None) the typed names are
    all there is to judge. Without the real place of the program (its folder was just renamed)
    nothing can be shown to lie in it or outside it, and everything counts as hidden.
    """
    if real_root is None:
        return True
    try:
        typed = typed_path.relative_to(root).parts
    except ValueError:
        return True
    try:
        real = real_path.relative_to(real_root).parts if real_path else ()
    except ValueError:
        real = ()
    return any(name.startswith(".") for name in (*typed, *real))


# What a request says is one line, and reads back as what was sent.
_LOG_ESCAPES = str.maketrans(LOG_ESCAPES | {ord("\n"): "\\x0a", ord("\\"): "\\\\"})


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

    def log_message(self, format, *args):
        message = (format % args).translate(_LOG_ESCAPES)
        say(f"{self.address_string()} - - [{self.log_date_time_string()}] {message}")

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

    def parse_request(self):
        """Read what is asked for, once: the gate, the handlers and the files all go by this reading."""
        if not super().parse_request():
            return False
        # As it was sent: the base class shortens "//" at the beginning. What follows "//" is the
        # name of a host, as in "http://...", which is what a proxy is asked for, not this server.
        self.path = self.requestline.split()[1]
        if not self.path.startswith("/") or self.path.startswith("//"):
            self.send_error(400)
            return False
        # No parameters after ";" are split off: for the files they are a part of the name.
        self.target = urlsplit(self.path)
        return True

    def is_own_request(self):
        """True only for the pad's own pages: other sites in the same browser get no answer."""
        host = (self.headers.get("Host") or "").lower()
        hosts = own_hosts(self.server.server_port)
        if host not in hosts:
            return False
        origin = self.headers.get("Origin")
        if origin and origin.lower() not in {f"http://{name}" for name in hosts}:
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
            and not self.target.path.startswith("/api/")
        )

    def translate_path(self, path):
        """The file an address stands for: for the program's folder its index.html, there or not.

        The base class asks here too. Given the folder, it would look for a page in it by itself
        and send one that send_head has not judged, or a list of the folder.
        """
        return super().translate_path("/index.html" if self.target.path == "/" else path)

    def send_head(self):
        path = Path(self.translate_path(self.target.path))
        if not can_name_a_file(path) or path.is_dir():
            self.send_error(404)
            return None
        real_path = real_place(path)
        has_untold_place = real_path is None and path.is_file()
        if has_untold_place or is_hidden(path, real_path, ROOT, real_place(ROOT)):
            # .git, .deploy and the like are not part of the site, and a file that opens although
            # nobody can tell where it lies may be one of them.
            self.send_error(404)
            return None
        if kind_of(path) and not real_library_file(path):
            # The same answer as at the other address of the file, /api/file.
            self.send_error(404)
            return None
        if self.refuses_page(path):
            return None
        self.content_policy = file_policy(path)
        if "If-Modified-Since" in self.headers and path.is_file():
            # The base class answers "not modified" for every OLDER file as well, so a file
            # that was put back to an earlier state would never reach the browser.
            current = formatdate(int(path.stat().st_mtime), usegmt=True)
            if self.headers["If-Modified-Since"] != current:
                del self.headers["If-Modified-Since"]
        return super().send_head()

    def refuses_page(self, path):
        """Answer in place of a page of the program when the files are no longer the server's.

        New pages and scripts do not fit the old code that serves them. What a page that is
        already open asks for is served as before.
        """
        is_page = (
            path.is_file()
            and not file_policy(path)
            and self.guess_type(str(path)).startswith("text/html")
        )
        if not is_page or not self.server.is_stale():
            return False
        self.send_response(503)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(STALE_PAGE)))
        self.end_headers()
        self.send_body(BytesIO(STALE_PAGE))
        return True

    def send_body(self, source):
        """Send what follows the headers. The answer to HEAD is the one to GET without it."""
        if self.command != "HEAD":
            shutil.copyfileobj(source, self.wfile)

    def do_HEAD(self):
        self.answer(self.route_get)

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
        # A link in a letter or on another site may lead here: nothing that is asked for with
        # GET changes a file or shows a window.
        path = self.target.path
        if path in PAGES:
            self.send_page(PAGES[path])
            return

        if path == "/api/server":
            self.send_json(
                200,
                {
                    "ok": True,
                    "code": self.server.code,
                    "stale": self.server.is_stale(),
                    "pid": os.getpid(),
                    "root": str(ROOT),
                },
            )
            return

        if path == "/api/images":
            self.send_images()
            return

        if path == "/api/file":
            self.send_file()
            return

        if path == "/api/hanzi":
            self.send_hanzi()
            return

        if path == "/api/symbol-sets":
            self.send_json(200, {"ok": True, "sets": list_study_sets()})
            return

        if path == "/api/symbol-fonts":
            fonts = [{"id": key, "label": value["label"]} for key, value in FONT_SOURCES.items()]
            self.send_json(200, {"ok": True, "fonts": fonts})
            return

        if self.command == "HEAD":
            super().do_HEAD()
        else:
            super().do_GET()

    def route_post(self):
        path = self.target.path
        if path == "/api/crop-image":
            self.crop_image()
            return

        if path == "/api/generate-symbol-set":
            self.generate_symbol_set()
            return

        if path == "/api/open-study-folder":
            self.open_study_folder()
            return

        if path == "/api/select-folder":
            self.select_folder()
            return

        if path == "/api/select-file":
            self.select_file()
            return

        self.send_error(404)

    def send_images(self):
        try:
            query = parse_qs(self.target.query)
            raw_folder = query.get("dir", [""])[0]
            # A folder named in the address of the page can come from anybody's link,
            # so only the program's own study sets are accepted from there.
            if query.get("from", [""])[0] == "link":
                folder = resolve_study_set_folder(raw_folder)
            else:
                folder = resolve_folder(raw_folder)
            payload = {
                "folder": folder_name(folder),
                "folderPath": str(folder),
                "items": list_library_items(folder),
            }
        except Exception as error:
            self.send_json(400, {"ok": False, "items": [], "error": str(error)})
            return
        self.send_json(200, payload)

    def send_page(self, name):
        page = (ROOT / name).resolve()
        if not page.is_file():
            self.send_error(404)
            return
        if self.refuses_page(page):
            return
        body = page.read_bytes()
        self.content_policy = file_policy(page)
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.send_body(BytesIO(body))

    def send_hanzi(self):
        try:
            query = parse_qs(self.target.query)
            character = query.get("character", [""])[0]
            self.send_json(200, {"ok": True, "hanzi": get_hanzi(character)})
        except Exception as error:
            self.send_json(400, {"ok": False, "error": str(error)})

    def generate_symbol_set(self):
        try:
            payload = self.read_json()
            # A set that cannot be named to the page is not made. The answer names it both as
            # it lies in the program's folder and as resolved, should "study-sets" be a link.
            refuse_unreadable_name(STUDY_SETS)
            refuse_unreadable_name(STUDY_SETS.resolve())
            folder, manifest = generate_study_set(
                payload.get("name"), payload.get("text"), payload.get("fonts")
            )
            items = list_library_items(folder)
            self.send_json(
                200,
                {
                    "ok": True,
                    "folder": folder_name(folder),
                    "folderPath": str(folder.resolve()),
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
        query = parse_qs(self.target.query)
        try:
            folder = resolve_folder(query.get("dir", [""])[0])
            file_path = resolve_named_file(folder, query.get("name", [""])[0])
            handle = open_library_file(file_path)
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
            self.send_header("Content-Type", type_of(file_path.name))
            self.send_header("Cache-Control", "private, max-age=31536000" if version else "no-cache")
            self.send_header("Content-Length", str(status.st_size))
            self.end_headers()
            try:
                self.send_body(handle)
            except OSError:
                # The headers are out: a second answer would become part of the picture.
                self.close_connection = True

    def dialog_options(self):
        payload = self.read_json()
        try:
            # Only where the dialog opens: a folder that is gone must not prevent it.
            initial_dir = resolve_folder(str(payload.get("dir") or ""))
        except (OSError, ValueError):
            initial_dir = IMAGES_DIR.resolve()
        x, y = (int(float(payload.get(name, 120))) for name in ("x", "y"))
        return str(initial_dir), x, y

    def select_folder(self):
        try:
            selected = select_image_folder(*self.dialog_options(), client=self.connection)
            folder = folder_name(resolve_folder(selected)) if selected else ""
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
            item = make_item(file_path)
            self.send_json(200, {"ok": True, "folder": item["folder"], "item": item})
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
        self.send_body(BytesIO(body))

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
            named = folder_name(folder)
            self.send_json(
                200,
                {
                    "ok": True,
                    "folder": named,
                    "name": output_path.name,
                    "archivedPath": str(archived_path),
                    # The page must not cut the path text itself: on Linux a backslash is
                    # part of a name.
                    "archivedFolder": archived_path.parent.name,
                    "archivedName": archived_path.name,
                    "leftover": image_path.name
                    if output_path != image_path and image_path.exists()
                    else "",
                    "mtime": stat.st_mtime,
                    "size": stat.st_size,
                    "version": file_version(output_path),
                    "url": file_url(named, output_path.name),
                },
            )
        except Exception as error:
            self.send_json(400, {"ok": False, "error": str(error)})


class DrawingAppServer(ThreadingHTTPServer):
    # On Windows this option lets two servers share one port, and either of them answers.
    allow_reuse_address = os.name != "nt"
    daemon_threads = True

    def __init__(self, *args, identity=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.identity = identity or code_identity()

    @property
    def code(self):
        return self.identity.code

    def is_stale(self):
        return self.identity.is_stale()

    def handle_error(self, request, client_address):
        # The base class prints here itself: without a log that would end the thread of the
        # request in the middle of its clean-up.
        say(f"The request from {client_address} failed:\n{traceback.format_exc().rstrip()}")


def ask_port_holder(port):
    """What the server on the port says about itself, or None if it does not say it.

    A plain socket: the question stays on this port whatever the answer says, and one
    deadline covers all of it, however slowly the bytes arrive.
    """
    deadline = time.monotonic() + HOLDER_SECONDS

    def time_left():
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise TimeoutError
        return seconds

    received = bytearray()
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as connection:
            connection.settimeout(time_left())
            connection.connect(("127.0.0.1", port))
            connection.settimeout(time_left())
            request = f"GET /api/server HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n"
            connection.sendall(request.encode("ascii"))
            while True:
                connection.settimeout(time_left())
                data = connection.recv(4096)
                if not data:
                    break
                received += data
                if len(received) > HOLDER_BYTES:
                    return None
        head, separator, body = bytes(received).partition(b"\r\n\r\n")
        status = head.split(b"\r\n", 1)[0].split()
        if not separator or status[:2] not in ([b"HTTP/1.0", b"200"], [b"HTTP/1.1", b"200"]):
            return None
        answer = json.loads(body)
    except (OSError, ValueError, RecursionError):
        # Every one of these means the same here: it does not say.
        return None
    if not isinstance(answer, dict) or answer.get("ok") is not True:
        return None
    # Of the kinds that the program itself answers with: what is told of them is shown to the user.
    kinds = {"code": str, "stale": bool, "pid": int, "root": str}
    if any(type(answer.get(name)) is not kind for name, kind in kinds.items()):
        return None
    # The program names its folder in full: any other name would be read from the folder of this
    # start, and an empty one would be this folder itself.
    if not os.path.isabs(answer["root"]):
        return None
    return answer


def leave(message):
    """End a start that cannot go on, telling the log why."""
    # Through the log like everything else: the message may name a folder, and the answer of
    # whatever holds the port is not the program's own text.
    say(message)
    sys.exit(1)


def is_this_program(root):
    """Whether a server that names this folder as its own is a copy of the program in this folder."""
    try:
        return Path(root).resolve() == ROOT.resolve()
    except (OSError, ValueError, RuntimeError):
        # No path at all, or one that leads nowhere.
        return False


def leave_taken_port(error, identity):
    """End a start that did not get the port, saying what holds it."""
    holder = ask_port_holder(PORT)
    if holder is None and error.errno != errno.EADDRINUSE:
        # Not taken, as far as anyone can tell: forbidden (a port below 1024) or no such address.
        leave(
            f"Port {PORT} cannot be used ({error.strerror}). Start the app on another port: "
            f"PORT={another_port(PORT)} ./start-app.sh"
        )
    if holder is None:
        leave(
            f"Port {PORT} is not free ({error.strerror}): an older copy of the drawing app "
            "or another program holds it. Stop it and start the app again."
        )
    # First of all: the program in another folder has other pictures and other sets, and its
    # code is its own business.
    if not is_this_program(holder["root"]):
        leave(
            f"Another copy of the drawing app (folder {holder['root']}, process {holder['pid']}) "
            f"holds port {PORT}. Stop it, or start this one on another port: "
            f"PORT={another_port(PORT)} ./start-app.sh"
        )
    if holder["stale"] or holder["code"] != identity.code:
        leave(
            f"An older version of the drawing app (process {holder['pid']}) holds port {PORT}: "
            "the program's files were changed after it was started. Stop it and start the app again."
        )
    say(f"The drawing app is already running: http://127.0.0.1:{PORT}", sys.stdout)
    sys.exit(0)


def main():
    if not 0 < PORT <= LAST_PORT:
        leave(f"PORT must be a number from 1 to {LAST_PORT}, not {PORT_ASKED[:40]!r}.")
    os.chdir(ROOT)
    # Read before the port is asked for: a file of the program that cannot be read is an
    # error of its own, not a taken port.
    identity = code_identity()
    try:
        server = DrawingAppServer(("127.0.0.1", PORT), DrawingAppHandler, identity=identity)
    except OSError as error:
        leave_taken_port(error, identity)
    with server:
        # Before anything is served. A set that another server is building right now is safe:
        # its builder holds the lock of its folder.
        discard_unfinished_sets()
        say(f"Drawing app server: http://127.0.0.1:{PORT}", sys.stdout)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            # After the "^C" that the terminal shows.
            say("", sys.stdout)
            say("Drawing app server stopped.", sys.stdout)


if __name__ == "__main__":
    main()
