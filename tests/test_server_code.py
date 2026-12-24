"""The server tells which version of its own code it runs."""

import io
import json
import os
import socket
import time
import unittest
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from unittest.mock import patch

import server
from server import CodeIdentity, DrawingAppHandler, DrawingAppServer, program_modules


def serve(test, http_server):
    thread = Thread(target=http_server.serve_forever, daemon=True)
    thread.start()
    test.addCleanup(thread.join, 2)
    test.addCleanup(http_server.server_close)
    test.addCleanup(http_server.shutdown)
    return http_server


def fake_program(test):
    temporary = TemporaryDirectory()
    test.addCleanup(temporary.cleanup)
    folder = Path(temporary.name).resolve()
    files = [folder / "one.py", folder / "two.py"]
    for path in files:
        path.write_bytes(b"value = 1\n")
    return folder, files


def change(path, data=b"value = 2\n"):
    """Other bytes of the same length, with a time that differs on every file system."""
    before = path.stat().st_mtime_ns
    path.write_bytes(data)
    os.utime(path, ns=(before + 10**10, before + 10**10))


class CodeIdentityTests(unittest.TestCase):
    def setUp(self):
        self.folder, self.files = fake_program(self)
        self.identity = CodeIdentity(self.files)

    def test_unchanged_and_touched_files_are_not_a_change(self):
        self.assertFalse(self.identity.is_stale())
        os.utime(self.files[0], ns=(0, 0))
        self.assertFalse(self.identity.is_stale())

    def test_changed_bytes_are_a_change(self):
        change(self.files[1])
        self.assertTrue(self.identity.is_stale())
        self.assertNotEqual(CodeIdentity(self.files).code, self.identity.code)

    def test_a_missing_file_is_a_change(self):
        self.files[0].unlink()
        self.assertTrue(self.identity.is_stale())

    def test_the_order_in_which_files_are_given_does_not_matter(self):
        self.assertEqual(CodeIdentity(reversed(self.files)).code, self.identity.code)

    def test_the_code_is_the_loaded_modules_of_the_top_folder(self):
        names = {path.name for path in program_modules()}
        self.assertLessEqual(
            {"server.py", "server_library.py", "native_file_dialogs.py", "portal_file_dialog.py"}, names
        )
        self.assertNotIn("test_server_code.py", names)
        self.assertEqual(program_modules(self.folder), set())


class ServerCodeTests(unittest.TestCase):
    def setUp(self):
        _, self.files = fake_program(self)
        with patch("server.code_identity", lambda: CodeIdentity(self.files)):
            self.server = serve(self, DrawingAppServer(("127.0.0.1", 0), DrawingAppHandler))

    def request(self, path, method="GET", headers=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        try:
            connection.request(method, path, headers=headers or {})
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def about(self):
        status, _, body = self.request("/api/server")
        self.assertEqual(status, 200)
        return json.loads(body)

    def test_the_server_names_its_code_and_process(self):
        started_with = CodeIdentity(self.files).code
        expected = {
            "ok": True,
            "code": started_with,
            "stale": False,
            "pid": os.getpid(),
            "root": str(server.ROOT),
        }
        self.assertEqual(self.about(), expected)
        change(self.files[0])
        self.assertEqual(self.about(), {**expected, "stale": True})

    def test_foreign_pages_get_no_answer(self):
        status, _, _ = self.request("/api/server", headers={"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(status, 403)

    PAGES = ("/", "/index.html", "/generate", "/generate/", "/generate.html", "/learn", "/learn/", "/learn.html")

    def test_a_fresh_server_serves_the_pages(self):
        for path in self.PAGES:
            with self.subTest(path=path):
                status, _, body = self.request(path)
                self.assertEqual(status, 200)
                self.assertNotIn(b"Restart the drawing app", body)

    def test_a_stale_server_hands_out_no_pages(self):
        change(self.files[0])
        for path in (*self.PAGES, "/index.html?x=1"):
            with self.subTest(path=path):
                status, headers, body = self.request(path)
                self.assertEqual(status, 503)
                self.assertEqual(headers["Content-Type"], "text/html; charset=utf-8")
                self.assertEqual(headers.get_all("Cache-Control"), ["no-store"])
                self.assertIn(b"<title>Restart the drawing app</title>", body)
                self.assertIn(b"kept by this browser tab", body)
                self.assertNotIn(b"<script", body)

                head_status, head_headers, head_body = self.request(path, method="HEAD")
                self.assertEqual((head_status, head_body), (503, b""))
                self.assertEqual(head_headers["Content-Length"], str(len(body)))

    def test_a_stale_server_still_serves_an_open_page(self):
        change(self.files[0])
        for path in ("/api/symbol-fonts", "/app.js", "/styles.css"):
            with self.subTest(path=path):
                self.assertEqual(self.request(path)[0], 200)


class Holder(BaseHTTPRequestHandler):
    """Whatever holds the port: answers with "answer", or 404 when there is none."""

    answer = None

    def do_GET(self):
        if self.answer is None:
            self.send_error(404)
            return
        body = json.dumps(self.answer).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


def ending_of(test):
    """Run main() to its end; return the exit code and what the log was told."""
    with patch("sys.stderr", new_callable=io.StringIO) as said, test.assertRaises(SystemExit) as ended:
        server.main()
    return ended.exception.code, said.getvalue().removesuffix("\n")


@patch("server.os.chdir")
class SecondStartTests(unittest.TestCase):
    def start_against(self, holder):
        """Run main() on the holder's port; return the exit code or message and what was printed."""
        with (
            patch("server.PORT", holder.server_port),
            patch("server.discard_unfinished_sets") as discard,
            patch.dict(os.environ, {"http_proxy": "http://127.0.0.1:9", "no_proxy": ""}),
            patch("sys.stdout", new_callable=io.StringIO) as printed,
        ):
            code, said = ending_of(self)
        discard.assert_not_called()
        self.assertEqual(code, 0 if printed.getvalue() else 1)
        return said or code, printed.getvalue().splitlines()

    def holder(self, answer):
        handler = type("FakeHolder", (Holder,), {"answer": answer})
        return serve(self, ThreadingHTTPServer(("127.0.0.1", 0), handler))

    def test_the_same_code_is_already_running(self, _chdir):
        running = serve(self, DrawingAppServer(("127.0.0.1", 0), DrawingAppHandler))
        code, printed = self.start_against(running)
        self.assertEqual(code, 0)
        self.assertEqual(
            printed, [f"The drawing app is already running: http://127.0.0.1:{running.server_port}"]
        )

    def test_other_or_stale_code_is_named_as_an_older_version(self, _chdir):
        this = server.code_identity().code
        root = str(server.ROOT)
        for answer in (
            {"ok": True, "code": "other", "stale": False, "pid": 4321, "root": root},
            {"ok": True, "code": this, "stale": True, "pid": 4321, "root": root},
        ):
            with self.subTest(answer=answer):
                holder = self.holder(answer)
                message, printed = self.start_against(holder)
                self.assertEqual(
                    message,
                    f"An older version of the drawing app (process 4321) holds port {holder.server_port}: "
                    "the program's files were changed after it was started. Stop it and start the app again.",
                )
                self.assertEqual(printed, [])

    def test_the_same_code_in_another_folder_is_another_copy(self, _chdir):
        folder, _ = fake_program(self)
        answer = {
            "ok": True,
            "code": server.code_identity().code,
            "stale": False,
            "pid": 4321,
            "root": str(folder),
        }
        holder = self.holder(answer)
        port = holder.server_port
        message, printed = self.start_against(holder)
        self.assertEqual(
            message,
            f"Another copy of the drawing app (folder {folder}, process 4321) holds port {port}. "
            f"Stop it, or start this one on another port: PORT={port + 1} ./start-app.sh",
        )
        self.assertEqual(printed, [])

    def test_another_folder_is_another_copy_whatever_its_code(self, _chdir):
        folder, _ = fake_program(self)
        for more in ({"code": "other", "stale": False}, {"code": "other", "stale": True}):
            with self.subTest(more=more):
                holder = self.holder({"ok": True, "pid": 4321, "root": str(folder), **more})
                message, _ = self.start_against(holder)
                self.assertTrue(
                    message.startswith(f"Another copy of the drawing app (folder {folder}, process 4321)"),
                    message,
                )

    def test_a_port_that_is_refused_is_not_called_taken(self, _chdir):
        refusal = PermissionError(13, "Permission denied")
        with (
            patch("server.PORT", 80),
            patch("server.DrawingAppServer", side_effect=refusal),
            patch("server.ask_port_holder", return_value=None),
        ):
            ending = ending_of(self)
        self.assertEqual(
            ending,
            (1, "Port 80 cannot be used (Permission denied). Start the app on another port: "
                "PORT=5173 ./start-app.sh"),
        )

    def test_a_refused_port_that_a_copy_holds_is_taken_by_it(self, _chdir):
        # Windows refuses a port that another program holds for itself alone.
        folder, _ = fake_program(self)
        answer = {"ok": True, "code": "other", "stale": False, "pid": 4321, "root": str(folder)}
        with (
            patch("server.DrawingAppServer", side_effect=PermissionError(13, "Permission denied")),
            patch("server.ask_port_holder", return_value=answer),
        ):
            code, said = ending_of(self)
        self.assertEqual(code, 1)
        self.assertTrue(said.startswith("Another copy of the drawing app"), said)

    def test_what_the_holder_of_the_port_tells_does_not_drive_the_terminal(self, _chdir):
        answer = {"ok": True, "code": "other", "stale": False, "pid": 4321, "root": "/x\x1b[2J\nPort 1 is free"}
        message, _ = self.start_against(self.holder(answer))
        self.assertTrue(message.startswith("Another copy of the drawing app (folder /x\\x1b[2J\n    Port 1 is free,"), message)
        # Answers of other kinds than the program's own are no answers of it.
        # A folder that is not named in full would be read from the folder of this start.
        for wrong in ({"pid": "1\x1b[2J"}, {"pid": True}, {"pid": 1.5}, {"stale": "no"}, {"code": 5}, {"root": None},
                      {"root": ["/x"]}, {"root": ""}, {"root": "."}, {"root": os.path.relpath(server.ROOT)}):
            with self.subTest(wrong=wrong):
                message, _ = self.start_against(self.holder({**answer, "root": str(server.ROOT), **wrong}))
                self.assertIn("is not free", message)
        # A folder that is no path is another folder.
        message, _ = self.start_against(self.holder({**answer, "root": "/x\x00y"}))
        self.assertTrue(message.startswith("Another copy of the drawing app (folder /x\\x00y,"), message)

    def test_what_is_no_port_is_said_before_anything_is_done(self, _chdir):
        for asked in ("abc", "-5", "70000", "65536", "0", "", " 5173", "5173 ", "+5173", "٥١٧٣", "9" * 5000):
            with (
                self.subTest(asked=asked[:10]),
                patch("server.PORT", server.read_port(asked)),
                patch("server.PORT_ASKED", asked),
                patch("server.code_identity") as identity,
            ):
                ending = ending_of(self)
            self.assertEqual(ending, (1, f"PORT must be a number from 1 to 65535, not {asked[:40]!r}."))
            identity.assert_not_called()

    def test_a_port_is_a_number_from_1_to_65535(self, _chdir):
        self.assertEqual([server.read_port(asked) for asked in ("1", "5173", "05173", "65535")], [1, 5173, 5173, 65535])
        self.assertEqual([server.another_port(port) for port in (80, 1023, 1024, 5173, 65534, 65535)],
                         [5173, 5173, 1025, 5174, 65535, 65534])

    def test_the_own_code_that_cannot_be_read_is_not_a_taken_port(self, _chdir):
        with (
            patch("server.code_identity", side_effect=PermissionError(13, "Permission denied")),
            patch("server.DrawingAppServer") as create,
            self.assertRaises(PermissionError),
        ):
            server.main()
        create.assert_not_called()

    def test_a_holder_that_does_not_tell_its_code(self, _chdir):
        without_root = {"ok": True, "code": "other", "stale": False, "pid": 4321}
        for answer in (None, {"ok": False}, ["not", "an", "object"], without_root):
            with self.subTest(answer=answer):
                holder = self.holder(answer)
                message, _ = self.start_against(holder)
                self.assertRegex(message, rf"^Port {holder.server_port} is not free \(.+\): an older copy")
                self.assertTrue(message.endswith("Stop it and start the app again."))


class PortQuestionTests(unittest.TestCase):
    def test_a_holder_that_trickles_is_left_after_the_time_limit(self):
        listener = socket.create_server(("127.0.0.1", 0))
        self.addCleanup(listener.close)
        finished = Event()

        def trickle():
            connection, _ = listener.accept()
            with connection:
                connection.recv(4096)
                answer = b"HTTP/1.0 200 OK\r\nX: " + b"x" * 40
                for byte in answer:
                    if finished.wait(0.3):
                        break
                    try:
                        connection.sendall(bytes([byte]))
                    except OSError:
                        break

        thread = Thread(target=trickle, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(finished.set)

        started = time.monotonic()
        self.assertIsNone(server.ask_port_holder(listener.getsockname()[1]))
        self.assertLess(time.monotonic() - started, 4)

    def test_an_answer_that_is_wrong_in_one_thing_only_says_nothing(self):
        perfect = {"ok": True, "code": "c", "stale": False, "pid": 1, "root": "/r"}

        def asked(answer, status=200):
            class Answering(Holder):
                def do_GET(self):
                    body = json.dumps(answer).encode()
                    self.send_response(status)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)

            holder = serve(self, ThreadingHTTPServer(("127.0.0.1", 0), Answering))
            return server.ask_port_holder(holder.server_port)

        self.assertEqual(asked(perfect), perfect)
        for status in (404, 500, 204, 301):
            with self.subTest(status=status):
                self.assertIsNone(asked(perfect, status))
        for name in perfect:
            with self.subTest(without=name):
                self.assertIsNone(asked({key: value for key, value in perfect.items() if key != name}))
        for change in ({"ok": False}, {"ok": 1}, {"ok": "yes"}, {"root": None}, {"root": 5}):
            with self.subTest(change=change):
                self.assertIsNone(asked({**perfect, **change}))

    def test_a_redirect_is_not_followed(self):
        perfect = {"ok": True, "code": "c", "stale": False, "pid": 1, "root": "/r"}
        handler = type("Perfect", (Holder,), {"answer": perfect})
        target = serve(self, ThreadingHTTPServer(("127.0.0.1", 0), handler))
        self.assertEqual(server.ask_port_holder(target.server_port), perfect)

        class Redirecting(Holder):
            def do_GET(self):
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{target.server_port}/api/server")
                self.end_headers()

        redirecting = serve(self, ThreadingHTTPServer(("127.0.0.1", 0), Redirecting))
        self.assertIsNone(server.ask_port_holder(redirecting.server_port))


if __name__ == "__main__":
    unittest.main()
