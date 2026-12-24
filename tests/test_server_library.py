import base64
import json
import os
import tempfile
import unittest
from email.utils import formatdate
from http.client import HTTPConnection
from pathlib import Path
from threading import Thread
from unittest.mock import patch
from urllib.parse import quote

from server import DrawingAppHandler, DrawingAppServer
from server_library import (
    ARCHIVE_FOLDER,
    decode_image_data_url,
    file_version,
    list_library_items,
    make_item,
    resolve_named_file,
    resolve_selected_library_file,
    save_cropped_image,
)


class ServerLibraryTests(unittest.TestCase):
    def test_make_item_describes_images_and_pdfs(self):
        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory) / "你 好.png"
            image.write_bytes(b"png")
            item = make_item(image)
            self.assertEqual(item["type"], "image")
            self.assertEqual(item["size"], 3)
            self.assertEqual(item["version"], file_version(image))
            self.assertIn("%E4%BD%A0", item["url"])

    def test_resolve_named_file_rejects_traversal(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "ok.png").write_bytes(b"ok")
            self.assertEqual(resolve_named_file(folder, "ok.png"), (folder / "ok.png").resolve())
            for name in ("../outside.png", "..", ".", ""):
                with self.subTest(name=name), self.assertRaisesRegex(ValueError, "Invalid file name"):
                    resolve_named_file(folder, name)

    def test_decode_image_data_url(self):
        payload = base64.b64encode(b"image").decode("ascii")
        mime, content = decode_image_data_url(f"data:image/png;base64,{payload}")
        self.assertEqual(mime, "image/png")
        self.assertEqual(content, b"image")
        for data_url in ("not-data", "data:,", "data:image/png;base64,", "data:image/png;base64,%%%"):
            with self.subTest(data_url=data_url), self.assertRaisesRegex(ValueError, "Invalid cropped image data"):
                decode_image_data_url(data_url)

    def test_folder_list_skips_archives_and_foreign_files(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            for name in ("symbol.png", "notes.txt", "font/a.svg", f"font/{ARCHIVE_FOLDER}/a.svg"):
                path = folder / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"content")
            self.assertEqual([item["name"] for item in list_library_items(folder)], ["symbol.png"])

            # A generated set keeps its pictures in a folder for every font.
            (folder / "manifest.json").write_text("{}", encoding="utf-8")
            self.assertEqual([item["name"] for item in list_library_items(folder)], ["a.svg", "symbol.png"])

    def test_selected_library_file_is_resolved_and_validated(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image_path = folder / "symbol.PNG"
            image_path.write_bytes(b"image")
            unsupported_path = folder / "notes.txt"
            unsupported_path.write_text("notes", encoding="utf-8")

            self.assertEqual(resolve_selected_library_file(image_path), image_path.resolve())
            with self.assertRaisesRegex(ValueError, "not supported"):
                resolve_selected_library_file(unsupported_path)
            with self.assertRaisesRegex(ValueError, "not found"):
                resolve_selected_library_file(folder / "missing.png")

    def test_crop_save_replaces_png_atomically_and_archives_original(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            output, archived = save_cropped_image(folder, image, "image/png", b"cropped")
            self.assertEqual(output, image)
            self.assertEqual(output.read_bytes(), b"cropped")
            self.assertEqual(archived.read_bytes(), b"original")
            self.assertEqual(archived.parent.name, "crop-originals-signs-app")
            self.assertEqual(list(folder.glob(".*.tmp")), [])

    def test_crop_save_changes_jpeg_to_png_after_successful_write(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.jpg"
            image.write_bytes(b"jpeg")
            output, archived = save_cropped_image(folder, image, "image/png", b"png")
            self.assertEqual(output.name, "symbol.png")
            self.assertEqual(output.read_bytes(), b"png")
            self.assertFalse(image.exists())
            self.assertEqual(archived.read_bytes(), b"jpeg")

    def test_crop_that_becomes_png_never_replaces_another_picture(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.svg"
            image.write_bytes(b"svg")
            neighbour = folder / "symbol.png"
            neighbour.write_bytes(b"neighbour")
            output, _ = save_cropped_image(folder, image, "image/png", b"cropped")
            self.assertEqual(output.name, "symbol.2.png")
            self.assertEqual(output.read_bytes(), b"cropped")
            self.assertEqual(neighbour.read_bytes(), b"neighbour")

    def test_repeated_crop_preserves_every_archived_revision(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")

            _, first_archive = save_cropped_image(folder, image, "image/png", b"first crop")
            _, second_archive = save_cropped_image(folder, image, "image/png", b"second crop")

            self.assertEqual(first_archive.name, "symbol.png")
            self.assertEqual(first_archive.read_bytes(), b"original")
            self.assertEqual(second_archive.name, "symbol.2.png")
            self.assertEqual(second_archive.read_bytes(), b"first crop")
            self.assertEqual(image.read_bytes(), b"second crop")

    def test_crop_keeps_the_date_but_not_the_version(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            os.utime(image, (1_700_000_000, 1_700_000_000))
            version = file_version(image)

            output, archived = save_cropped_image(folder, image, "image/png", b"replaced")

            self.assertEqual(output.stat().st_mtime, 1_700_000_000)
            self.assertEqual(archived.stat().st_mtime, 1_700_000_000)
            # The size is the same as well, and still the browser must fetch the new picture.
            self.assertNotEqual(file_version(output), version)

    def test_crop_is_refused_when_the_file_has_changed(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            version = file_version(image)
            image.write_bytes(b"changed by another program")

            with self.assertRaisesRegex(ValueError, "changed by another program"):
                save_cropped_image(folder, image, "image/png", b"cropped", expected_version=version)
            self.assertEqual(image.read_bytes(), b"changed by another program")
            self.assertEqual([path.name for path in folder.iterdir()], ["symbol.png"])

    def test_crop_without_a_saved_original_changes_nothing(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            with patch("server_library.archive_original", side_effect=OSError("the disk is full")):
                with self.assertRaisesRegex(OSError, "the disk is full"):
                    save_cropped_image(folder, image, "image/png", b"cropped")
            self.assertEqual(image.read_bytes(), b"original")
            self.assertEqual([path.name for path in folder.iterdir()], ["symbol.png"])


class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = DrawingAppServer(("127.0.0.1", 0), DrawingAppHandler)
        thread = Thread(target=cls.server.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(thread.join, 2)
        cls.addClassCleanup(cls.server.server_close)
        cls.addClassCleanup(cls.server.shutdown)

    def request(self, path, method="GET", headers=None, payload=None):
        headers = dict(headers or {})
        body = None
        if payload is not None:
            body = json.dumps(payload)
            headers["Content-Type"] = "application/json"
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        try:
            connection.request(method, path, body=body, headers=headers)
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def test_server_uses_daemon_threads_and_never_shares_its_port_on_windows(self):
        self.assertTrue(DrawingAppServer.daemon_threads)
        self.assertEqual(DrawingAppServer.allow_reuse_address, os.name != "nt")

    def test_static_source_files_require_revalidation(self):
        status, headers, _ = self.request("/app.js")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Cache-Control"), "no-cache")
        self.assertEqual(headers.get("Content-Type"), "text/javascript; charset=utf-8")

    def test_file_put_back_to_an_earlier_state_is_sent_again(self):
        with tempfile.TemporaryDirectory() as directory, patch("server.ROOT", Path(directory)):
            source = Path(directory) / "app.js"
            source.write_bytes(b"earlier")
            os.utime(source, (1_700_000_000, 1_700_000_000))
            known = {"If-Modified-Since": formatdate(1_700_000_000, usegmt=True)}
            self.assertEqual(self.request("/app.js", headers=known)[0], 304)
            newer = {"If-Modified-Since": formatdate(1_700_003_600, usegmt=True)}
            status, _, body = self.request("/app.js", headers=newer)
            self.assertEqual((status, body), (200, b"earlier"))

            page = Path(directory) / "index.html"
            page.write_bytes(b"page")
            os.utime(page, (1_700_000_000, 1_700_000_000))
            self.assertEqual(self.request("/", headers=known)[0], 304)
            self.assertEqual(self.request("/", headers=newer)[0], 200)

    def test_other_sites_get_no_answer(self):
        port = self.server.server_port
        foreign = [
            {"Host": "pad.example"},
            {"Host": f"pad.example:{port}"},
            {"Origin": "https://pad.example"},
            {"Origin": "null"},
            {"Sec-Fetch-Site": "cross-site"},
            {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate"},
        ]
        for headers in foreign:
            for method, path in (("GET", "/api/images"), ("POST", "/api/crop-image")):
                with self.subTest(headers=headers, method=method):
                    self.assertEqual(self.request(path, method, headers)[0], 403)

    def test_own_pages_and_links_to_them_are_answered(self):
        port = self.server.server_port
        own = [
            {},
            {"Host": f"localhost:{port}"},
            {"Origin": f"http://127.0.0.1:{port}", "Sec-Fetch-Site": "same-origin"},
            {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate"},
        ]
        for headers in own:
            with self.subTest(headers=headers):
                self.assertEqual(self.request("/index.html", headers=headers)[0], 200)

    def test_hidden_files_and_folder_lists_are_not_served(self):
        with tempfile.TemporaryDirectory() as directory, patch("server.ROOT", Path(directory)):
            for name in ("app.js", ".git/config", "web/.secret.txt"):
                path = Path(directory) / name
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(b"content")
            self.assertEqual(self.request("/app.js")[0], 200)
            for path in ("/.git/config", "/%2egit/config", "/web/.secret.txt", "/.git/", "/web/", "/web"):
                with self.subTest(path=path):
                    self.assertEqual(self.request(path)[0], 404)

    def test_folder_list_belongs_to_the_requested_folder(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory).resolve()
            (folder / "symbol.png").write_bytes(b"png")
            address = f"/api/images?dir={quote(str(folder))}"

            status, _, body = self.request(address)
            listed = json.loads(body)
            self.assertEqual(status, 200)
            self.assertEqual(listed["folder"], str(folder))
            self.assertEqual(
                [(item["folder"], item["name"]) for item in listed["items"]],
                [(str(folder), "symbol.png")],
            )

            # Anybody can write a link, so a link opens only the program's own sets.
            self.assertEqual(self.request(f"{address}&from=link")[0], 400)

    def test_pictures_are_served_without_the_rights_of_a_page(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "symbol.svg").write_bytes(b"<svg/>")
            (folder / "notes.txt").write_bytes(b"notes")
            address = f"/api/file?dir={quote(str(folder))}"

            status, headers, body = self.request(f"{address}&name=symbol.svg")
            self.assertEqual((status, body), (200, b"<svg/>"))
            self.assertIn("sandbox", headers.get("Content-Security-Policy"))
            self.assertEqual(headers.get("Cache-Control"), "no-cache")
            _, headers, _ = self.request(f"{address}&name=symbol.svg&v=1f-3-a")
            self.assertIn("max-age", headers.get("Cache-Control"))
            self.assertEqual(self.request(f"{address}&name=notes.txt")[0], 404)

    def test_crop_request_names_the_state_it_was_made_from(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            crop = {
                "folder": str(folder),
                "name": image.name,
                "version": file_version(image),
                "dataUrl": f"data:image/png;base64,{base64.b64encode(b'cropped').decode('ascii')}",
            }
            status, _, body = self.request("/api/crop-image", "POST", payload=crop)
            saved = json.loads(body)
            self.assertEqual(status, 200)
            self.assertEqual((saved["name"], saved["leftover"]), ("symbol.png", ""))
            self.assertEqual(saved["version"], file_version(image))

            # The same request again still speaks of the picture that has been replaced.
            status, _, body = self.request("/api/crop-image", "POST", payload=crop)
            self.assertEqual(status, 400)
            self.assertIn("changed by another program", json.loads(body)["error"])
            self.assertEqual(image.read_bytes(), b"cropped")
            self.assertEqual([path.name for path in (folder / ARCHIVE_FOLDER).iterdir()], ["symbol.png"])


if __name__ == "__main__":
    unittest.main()
