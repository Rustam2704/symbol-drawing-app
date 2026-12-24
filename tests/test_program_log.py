import io
import json
import os
import sys
import tempfile
import unittest
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread
from unittest.mock import patch

import symbol_library
from program_log import say
from server import DrawingAppHandler, DrawingAppServer


class RefusingStream(io.StringIO):
    def write(self, _text):
        raise OSError("No space left on device")


class SayTests(unittest.TestCase):
    def test_a_line_and_its_end_arrive(self):
        stream = io.StringIO()
        with patch("sys.stderr", stream):
            say("first")
        say("second", stream)
        self.assertEqual(stream.getvalue(), "first\nsecond\n")

    def test_nothing_in_a_message_drives_the_terminal_or_passes_for_another_line(self):
        stream = io.StringIO()
        say("The pictures in /sets/a\x1b]0;title\x07\x1b[2Jb\nThe drawing app is fine\r\x9b1m\u202e\u2028 are left out", stream)
        say("Traceback:\n  File \"x\"\nValueError: é龍 C:\\dir\ttab", stream)
        say(f"The folder {os.fsdecode(b'/sets/' + bytes((0xff,)))} is no text", stream)
        self.assertEqual(stream.getvalue().split("\n"), [
            "The pictures in /sets/a\\x1b]0;title\\x07\\x1b[2Jb",
            "    The drawing app is fine\\x0d\\x9b1m\\u202e\\u2028 are left out",
            "Traceback:",
            "      File \"x\"",
            "    ValueError: é龍 C:\\dir\\x09tab",
            "The folder /sets/\\udcff is no text",
            "",
        ])
        # A stream that takes no such name gets the same line.
        narrow = io.TextIOWrapper(io.BytesIO(), encoding="utf-8", errors="strict")
        say(f"The folder {os.fsdecode(b'/sets/' + bytes((0xff,)))} is no text", narrow)
        narrow.seek(0)
        self.assertEqual(narrow.read(), "The folder /sets/\\udcff is no text\n")

    def test_a_log_that_is_missing_closed_or_refuses_is_no_error(self):
        closed = io.StringIO()
        closed.close()
        for log in (None, closed, RefusingStream()):
            with self.subTest(log=log), patch("sys.stderr", log):
                say("nobody hears this")

    @unittest.skipUnless(os.path.exists("/dev/full"), "needs /dev/full")
    def test_a_full_disk_is_no_error(self):
        full = open("/dev/full", "w", encoding="utf-8")
        try:
            say("x" * 100_000, full)
            say("short", full)
        finally:
            # Closing writes what is still held back, and the disk is as full as before.
            try:
                full.close()
            except OSError:
                pass


class ServedTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = DrawingAppServer(("127.0.0.1", 0), DrawingAppHandler)
        thread = Thread(target=cls.server.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(thread.join, 2)
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(cls.server.shutdown)

    def request(self, path, headers=None, payload=None):
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        try:
            if payload is None:
                connection.request("GET", path, headers=headers or {})
            else:
                connection.request("POST", path, body=json.dumps(payload),
                                   headers={"Content-Type": "application/json"})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()


class AnswersWithoutALogTests(ServedTestCase):
    def setUp(self):
        patcher = patch.object(sys, "stderr", RefusingStream())
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_refusals_and_failures_are_answered(self):
        self.assertEqual(self.request("/no-such-file")[0], 404)
        self.assertEqual(self.request("/api/server", {"Host": "elsewhere.example"})[0], 403)
        with patch("server.list_study_sets", side_effect=RuntimeError("broken")):
            status, body = self.request("/api/symbol-sets")
        self.assertEqual(status, 500)
        self.assertEqual(json.loads(body)["error"], "broken")

    def test_a_broken_set_does_not_hide_the_others(self):
        with tempfile.TemporaryDirectory() as directory:
            sets = Path(directory)
            (sets / "broken").mkdir()
            (sets / "good").mkdir()
            (sets / "good" / "manifest.json").write_text('{"characters": [], "files": {}}', encoding="utf-8")
            with patch.object(symbol_library, "STUDY_SETS", sets):
                status, body = self.request("/api/symbol-sets")
        self.assertEqual(status, 200)
        self.assertEqual([entry["name"] for entry in json.loads(body)["sets"]], ["good"])


class UnnameableSetTests(ServedTestCase):
    @unittest.skipUnless(sys.platform.startswith("linux"), "needs a name that is not valid text")
    def test_a_set_that_cannot_be_named_is_not_made(self):
        with tempfile.TemporaryDirectory() as directory:
            unnameable = Path(directory) / os.fsdecode(b"sets-\xff")
            unnameable.mkdir()
            link = Path(directory) / "study-sets"
            link.symlink_to(unnameable)
            payload = {"name": "w", "text": "你", "fonts": ["makemeahanzi"]}
            for sets in (unnameable, link):
                with self.subTest(is_link=sets.is_symlink()), \
                        patch("server.STUDY_SETS", sets), \
                        patch.object(symbol_library, "STUDY_SETS", sets):
                    status, body = self.request("/api/generate-symbol-set", payload=payload)
                    self.assertEqual(status, 400)
                    self.assertIn("cannot be read as text", json.loads(body)["error"])
                    self.assertEqual(list(unnameable.iterdir()), [])


class LogLineTests(unittest.TestCase):
    def test_control_characters_of_a_request_do_not_reach_the_terminal(self):
        handler = DrawingAppHandler.__new__(DrawingAppHandler)
        handler.client_address = ("127.0.0.1", 1)
        log = io.StringIO()
        with patch("sys.stderr", log):
            handler.log_message("%s", "a\x1b[2J\\b")
            handler.log_message("%s %s", "\x7f\x9f\x00\n", "é龍\xa0")
        first, second = log.getvalue().splitlines()
        self.assertRegex(first, r"^127\.0\.0\.1 - - \[[^\]]+\] a\\x1b\[2J\\\\b$")
        # The controls of both halves; text of any language stays.
        self.assertTrue(second.endswith("] \\x7f\\x9f\\x00\\x0a é龍\xa0"), second)


class ServerErrorLogTests(unittest.TestCase):
    """What the server itself reports of a request goes the same way."""

    def report(self, log):
        try:
            raise ConnectionResetError("gone")
        except ConnectionResetError:
            with patch("sys.stderr", log):
                DrawingAppServer.handle_error(None, None, ("127.0.0.1", 5))

    def test_a_request_that_failed_outside_its_handler_is_told_to_the_log(self):
        log = io.StringIO()
        self.report(log)
        self.assertIn("ConnectionResetError: gone", log.getvalue())
        self.assertIn("127.0.0.1", log.getvalue())

    def test_without_a_log_it_goes_on(self):
        self.report(None)
        self.report(RefusingStream())


if __name__ == "__main__":
    unittest.main()
