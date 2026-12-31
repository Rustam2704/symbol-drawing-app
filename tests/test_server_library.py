import base64
import errno
import io
import json
import os
import socket
import stat
import sys
import tempfile
import unittest
from contextlib import closing, nullcontext
from email.utils import formatdate
from http.client import HTTPConnection, RemoteDisconnected
from pathlib import Path
from threading import Event, Thread
from unittest.mock import Mock, patch
from urllib.parse import quote

import file_lock
import server
import server_library
import symbol_library
from native_file_dialogs import DialogAbandoned
from server import DrawingAppHandler, DrawingAppServer
from server_library import (
    ARCHIVE_FOLDER,
    decode_image_data_url,
    file_version,
    folder_name,
    list_library_items,
    make_item,
    resolve_folder,
    resolve_named_file,
    resolve_selected_library_file,
    save_cropped_image,
)


def names_in(folder):
    return sorted(path.name for path in folder.iterdir())


def program_at(root):
    """Let the program lie in this folder."""
    return patch.multiple(server_library, ROOT=root, IMAGES_DIR=root / "images")


def run_overlapping(first, second):
    """Start the second crop while the first is in the middle; tell whether it had to wait."""
    inside, release = Event(), Event()
    move = server_library.move_to_free_name
    results = [None, None]

    def held_move(*args):
        if not inside.is_set():
            inside.set()
            release.wait(5)
        return move(*args)

    def run(index, crop):
        try:
            results[index] = crop()
        except Exception as error:
            results[index] = error

    with patch("server_library.move_to_free_name", side_effect=held_move):
        threads = [Thread(target=run, args=job) for job in ((0, first), (1, second))]
        threads[0].start()
        inside.wait(5)
        threads[1].start()
        threads[1].join(0.3)
        waited = threads[1].is_alive()
        release.set()
        for thread in threads:
            thread.join(5)
    return (*results, waited)


class ServerLibraryTests(unittest.TestCase):
    def test_a_name_at_the_limit_gives_way_to_the_number_of_a_second_file(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            limit = os.pathconf(folder, "PC_NAME_MAX")
            stem = "学" * ((limit - 4) // 3 - 1) + "ab"
            name = f"{stem}.png"
            (folder / name).write_bytes(b"first")

            second = server_library.get_available_path(folder, name)
            second.write_bytes(b"second")
            third = server_library.get_available_path(folder, name)
            third.write_bytes(b"third")

            self.assertLessEqual(len(os.fsencode(second.name)), limit)
            self.assertTrue(second.name.endswith(".2.png"))
            self.assertTrue(third.name.endswith(".3.png"))
            self.assertTrue(second.name.startswith("学学"))
            self.assertEqual((folder / name).read_bytes(), b"first")

    def test_a_long_name_keeps_to_the_units_of_fat_whatever_bytes_the_system_reports(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            name = f"{'a' * 251}.png"
            (folder / name).write_bytes(b"first")

            # What vfat answers for PC_NAME_MAX.
            with patch.object(server_library, "_name_limit", return_value=1530):
                second = server_library.get_available_path(folder, name)

            self.assertEqual(len(second.name), 255)
            self.assertTrue(second.name.endswith(".2.png"))

    def test_type_of_a_file_comes_from_its_extension_whatever_the_name_looks_like(self):
        for name in ("trad: 龍 #2.svg", "data:x.SVG", "a?b=c.svg", "http://x/y.svg"):
            self.assertEqual(server_library.type_of(name), "image/svg+xml", name)
        self.assertEqual(server_library.type_of("page 1.PDF"), "application/pdf")
        self.assertEqual(server_library.type_of("a.avif"), "image/avif")
        self.assertEqual(server_library.type_of("a.ico"), "image/vnd.microsoft.icon")
        self.assertEqual(server_library.type_of("notes.txt"), "application/octet-stream")
        self.assertEqual(server_library.type_of(".png"), "application/octet-stream")
        self.assertEqual(set(server_library.FILE_TYPES), server_library.LIBRARY_EXTENSIONS)

    def test_make_item_describes_images_and_pdfs(self):
        with tempfile.TemporaryDirectory() as directory:
            image = Path(directory) / "你 好.png"
            image.write_bytes(b"png")
            item = make_item(image)
            self.assertEqual(item["type"], "image")
            self.assertEqual(item["size"], 3)
            self.assertEqual(item["version"], file_version(image))
            self.assertIn("%E4%BD%A0", item["url"])

    def test_a_listed_link_is_an_item_of_the_folder_that_lists_it(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory).resolve() / "shown"
            elsewhere = Path(directory).resolve() / "elsewhere"
            folder.mkdir()
            elsewhere.mkdir()
            (elsewhere / "far.png").write_bytes(b"png")
            (folder / "near.png").write_bytes(b"png")
            try:
                (folder / "link.png").symlink_to(elsewhere / "far.png")
            except OSError:
                self.skipTest("links cannot be made here")
            items = list_library_items(folder)
            self.assertEqual([item["name"] for item in items], ["link.png", "near.png"])
            for item in items:
                self.assertEqual((item["folder"], item["folderPath"]), (str(folder), str(folder)))
                self.assertEqual(item, make_item(folder / item["name"]))

    def test_every_folder_has_one_name_that_leads_back_to_it(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve() / "program"
            outside = Path(directory).resolve() / "мои картинки 你"
            neighbour = Path(directory).resolve() / "program-2"
            font = root / "study-sets" / "你好 урок 1" / "kaiti"
            for folder in (root / "images", root / "~old", font, outside / "deeper", neighbour):
                folder.mkdir(parents=True)
            (root / "study-sets" / "link").symlink_to(outside)
            (outside / "back").symlink_to(font)

            with program_at(root):
                for folder, name in (
                    (resolve_folder(""), "images"),
                    (font, "study-sets/你好 урок 1/kaiti"),
                    (outside / "back", "study-sets/你好 урок 1/kaiti"),
                    (root, "."),
                    (outside, str(outside)),
                    (neighbour, str(neighbour)),
                    (root / "study-sets" / "link", str(outside)),
                    (root / "study-sets" / "link" / "deeper", str(outside / "deeper")),
                    # At the beginning of a name this sign means a home folder.
                    (root / "~old", str(root / "~old")),
                ):
                    with self.subTest(folder=folder):
                        self.assertEqual(folder_name(folder), name)
                        self.assertEqual(resolve_folder(name), folder.resolve())

    def test_program_reached_through_a_link_names_its_folders_the_same(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve() / "program"
            (root / "images").mkdir(parents=True)
            link = root.with_name("link")
            link.symlink_to(root)
            with program_at(link):
                for folder in (root / "images", link / "images", resolve_folder("")):
                    self.assertEqual(folder_name(folder), "images")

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

            # A manifest of some other program says nothing about the folders below.
            manifest = folder / "manifest.json"
            manifest.write_text("{}", encoding="utf-8")
            self.assertEqual([item["name"] for item in list_library_items(folder)], ["symbol.png"])

            # A generated set keeps its pictures in a folder for every font it names.
            (folder / "other").mkdir()
            (folder / "other" / "b.svg").write_bytes(b"content")
            files = {"font": [{"character": "一", "name": "a.svg"}], "deleted": []}
            manifest.write_text(json.dumps({"characters": ["一"], "files": files}), encoding="utf-8")
            self.assertEqual([item["name"] for item in list_library_items(folder)], ["a.svg"])

    def test_archive_named_as_a_font_is_not_listed(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            for name in ("font", ARCHIVE_FOLDER):
                (folder / name).mkdir()
                (folder / name / f"{name}.svg").write_bytes(b"content")
            files = {"font": [], ARCHIVE_FOLDER: []}
            (folder / "manifest.json").write_text(
                json.dumps({"characters": [], "files": files}), encoding="utf-8"
            )
            self.assertEqual([item["name"] for item in list_library_items(folder)], ["font.svg"])

    @unittest.skipIf(os.name == "nt", "links and such rights are different on Windows")
    def test_set_lists_only_its_own_font_folders_that_can_be_read(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory) / "set"
            for path in (folder / "font", folder / "locked", Path(directory) / "outside"):
                path.mkdir(parents=True)
                (path / f"{path.name}.svg").write_bytes(b"content")
            (folder / "linked").symlink_to(Path(directory) / "outside")
            files = {name: [] for name in ("font", "linked", "locked")}
            (folder / "manifest.json").write_text(
                json.dumps({"characters": [], "files": files}), encoding="utf-8"
            )
            self.assertEqual(
                [item["name"] for item in list_library_items(folder)], ["font.svg", "locked.svg"]
            )

            if os.geteuid() == 0:
                self.skipTest("nothing is unreadable for root")
            (folder / "locked").chmod(0)
            with patch("sys.stderr"):
                self.assertEqual([item["name"] for item in list_library_items(folder)], ["font.svg"])
                # A folder that is no set has nothing else to show and says why.
                with self.assertRaisesRegex(ValueError, "No permission to look into the folder"):
                    list_library_items(folder / "locked")
            (folder / "locked").chmod(0o700)

    def test_an_entry_that_is_gone_makes_the_names_be_read_again(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "font").mkdir()
            manifest = {"characters": [], "files": {"font": []}}
            for where, pictures in (("plain", folder), ("study set", folder / "font")):
                with self.subTest(where):
                    if where == "study set":
                        (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
                    (pictures / "x.gif").write_bytes(b"content")
                    make_item = server_library.make_item

                    def cropped(path, place=None):
                        if path.name == "x.gif":
                            path.rename(path.with_suffix(".png"))
                        return make_item(path, place)

                    with patch("server_library.make_item", side_effect=cropped):
                        self.assertEqual([item["name"] for item in list_library_items(folder)], ["x.png"])
                    (pictures / "x.png").unlink()

    @unittest.skipIf(os.name == "nt", "links are different on Windows")
    def test_names_are_read_once_for_a_broken_link_or_an_unreadable_entry(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "broken.png").symlink_to(folder / "nowhere")
            (folder / "locked.png").write_bytes(b"content")
            with (
                patch("server_library.make_item", side_effect=PermissionError),
                patch.object(Path, "iterdir", autospec=True, side_effect=Path.iterdir) as readings,
            ):
                self.assertEqual(list_library_items(folder), [])
            self.assertEqual(readings.call_count, 1)

    def test_an_entry_that_is_gone_at_every_reading_ends_the_list_after_five(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "stays.png").write_bytes(b"content")
            make_item = server_library.make_item
            readings = []

            def names(_folder):
                (folder / "gone.png").write_bytes(b"content")
                readings.append(None)
                return iter([folder / "gone.png", folder / "stays.png"])

            def vanishing(path, place=None):
                if path.name == "gone.png":
                    path.unlink()
                return make_item(path, place)

            with (
                patch.object(Path, "iterdir", autospec=True, side_effect=names),
                patch("server_library.make_item", side_effect=vanishing),
            ):
                self.assertEqual([item["name"] for item in list_library_items(folder)], ["stays.png"])
            self.assertEqual(len(readings), 5)

    def test_archive_folder_opened_itself_lists_its_files(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / ARCHIVE_FOLDER
            archive.mkdir()
            (archive / "symbol.png").write_bytes(b"original")
            self.assertEqual([item["name"] for item in list_library_items(archive)], ["symbol.png"])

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

    @unittest.skipIf(os.name == "nt", "links need special rights on Windows")
    def test_selected_link_stays_itself(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            for name in ("originals", "links"):
                (root / name).mkdir()
            (root / "originals" / "scan.jpg").write_bytes(b"image")
            link = root / "links" / "symbol.png"
            link.symlink_to(root / "originals" / "scan.jpg")
            (root / "shortcut").symlink_to(root / "links")

            self.assertEqual(resolve_selected_library_file(link), link)
            # The folder is resolved, as it is for every listed file.
            self.assertEqual(resolve_selected_library_file(root / "shortcut" / "symbol.png"), link)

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
            with patch("server_library.move_to_free_name", side_effect=OSError("the disk is full")):
                with self.assertRaisesRegex(OSError, "the disk is full"):
                    save_cropped_image(folder, image, "image/png", b"cropped")
            self.assertEqual(image.read_bytes(), b"original")
            self.assertEqual([path.name for path in folder.iterdir()], ["symbol.png"])

    def test_crop_is_refused_when_the_file_changes_while_it_is_made(self):
        for name in ("symbol.png", "symbol.gif"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                image = folder / name
                image.write_bytes(b"original")

                def save_meanwhile(flushed):
                    # The last thing a crop does before it touches the original.
                    if flushed == folder:
                        image.write_bytes(b"saved by another program")

                with patch("server_library.flush_folder", side_effect=save_meanwhile):
                    with self.assertRaisesRegex(ValueError, "changed by another program"):
                        save_cropped_image(folder, image, "image/png", b"cropped", file_version(image))
                self.assertEqual(image.read_bytes(), b"saved by another program")
                self.assertEqual(names_in(folder), [name])

    def test_original_is_touched_only_when_its_copy_is_on_the_disk(self):
        for name, last_step in (("symbol.png", "replace"), ("symbol.gif", "unlink")):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                archive = folder / ARCHIVE_FOLDER
                image = folder / name
                image.write_bytes(b"original")
                steps = []
                flushed_sizes = {}

                def noted(step, call):
                    def run(*args, **options):
                        result = call(*args, **options)
                        if step == "fsync":
                            flushed = os.fstat(args[0])
                            flushed_sizes[flushed.st_ino] = flushed.st_size
                        steps.append((step, flushed.st_ino if step == "fsync" else Path(args[-1])))
                        return result
                    return run

                with (
                    patch("os.fsync", noted("fsync", os.fsync)),
                    patch("os.link", noted("link", os.link)),
                    patch("os.replace", noted("replace", os.replace)),
                    patch("os.unlink", noted("unlink", os.unlink)),
                ):
                    output, archived = save_cropped_image(folder, image, "image/png", b"cropped")

                before = steps[:steps.index((last_step, image))]
                contents = [("fsync", path.stat().st_ino) for path in (archived, output)]
                names = [("fsync", path.stat().st_ino) for path in (archive, folder)]
                # What was flushed is the whole file, not a part still held back by the program.
                self.assertEqual(flushed_sizes[archived.stat().st_ino], len(b"original"))
                self.assertEqual(flushed_sizes[output.stat().st_ino], len(b"cropped"))
                archived_at = before.index(("link", archived))
                self.assertIn(contents[0], before[:archived_at])
                self.assertIn(contents[1], before)
                for flushed in names:
                    self.assertIn(flushed, before[archived_at:])
                if output != image:
                    named_at = before.index(("link", output))
                    self.assertIn(contents[1], before[:named_at])
                    self.assertIn(names[1], before[named_at:])

    def test_crop_that_cannot_be_flushed_changes_nothing(self):
        fsync = os.fsync
        # The new picture, the copy of the original, the archive folder, the folder.
        for name in ("symbol.png", "symbol.gif"):
            for failing in range(4):
                with self.subTest(name=name, failing=failing), tempfile.TemporaryDirectory() as directory:
                    folder = Path(directory)
                    image = folder / name
                    image.write_bytes(b"original")
                    answers = [fsync] * 4
                    answers[failing] = Mock(side_effect=OSError(errno.EIO, "Input/output error"))
                    answers = iter(answers)
                    with patch("os.fsync", side_effect=lambda descriptor: next(answers)(descriptor)):
                        with self.assertRaisesRegex(OSError, "Input/output error"):
                            save_cropped_image(folder, image, "image/png", b"cropped")
                    self.assertEqual(image.read_bytes(), b"original")
                    self.assertEqual(names_in(folder), [name])

    def test_crop_goes_on_where_a_folder_cannot_be_flushed(self):
        fsync, open_file = os.fsync, os.open

        def flush_files_only(descriptor):
            if stat.S_ISDIR(os.fstat(descriptor).st_mode):
                raise OSError(errno.EINVAL, "Invalid argument")
            fsync(descriptor)

        def open_as_windows(path, *args, **options):
            if os.path.isdir(path):
                raise PermissionError(errno.EACCES, "Permission denied")
            return open_file(path, *args, **options)

        for refusal in (patch("os.fsync", flush_files_only), patch("os.open", open_as_windows)):
            with tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                image = folder / "symbol.gif"
                image.write_bytes(b"original")
                with refusal:
                    output, archived = save_cropped_image(folder, image, "image/png", b"cropped")
                self.assertEqual(output.read_bytes(), b"cropped")
                self.assertEqual(archived.read_bytes(), b"original")
                self.assertFalse(image.exists())

    def test_crop_without_a_lock_file_removes_only_an_archive_folder_of_its_own(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            with patch("server_library.hold", side_effect=PermissionError("no lock file")):
                with self.assertRaisesRegex(PermissionError, "no lock file"):
                    save_cropped_image(folder, image, "image/png", b"cropped")
                self.assertEqual(names_in(folder), ["symbol.png"])

                (folder / ARCHIVE_FOLDER).mkdir()
                with self.assertRaisesRegex(PermissionError, "no lock file"):
                    save_cropped_image(folder, image, "image/png", b"cropped")
                self.assertEqual(names_in(folder), [ARCHIVE_FOLDER, "symbol.png"])
            self.assertEqual(image.read_bytes(), b"original")

    def test_crop_that_cannot_be_put_in_place_leaves_no_copies(self):
        for name, call in (("symbol.png", os.replace), ("symbol.svg", os.link)):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                image = folder / name
                image.write_bytes(b"original")
                archive = folder / ARCHIVE_FOLDER
                archive.mkdir()
                (archive / name).write_bytes(b"an earlier original")

                def refuse(source, target):
                    if Path(target) == folder / "symbol.png":
                        raise PermissionError("in use")
                    return call(source, target)

                with patch(f"server_library.os.{call.__name__}", side_effect=refuse):
                    for _ in range(2):
                        with self.assertRaisesRegex(PermissionError, "in use"):
                            save_cropped_image(folder, image, "image/png", b"cropped")

                self.assertEqual(image.read_bytes(), b"original")
                self.assertEqual(names_in(folder), sorted([ARCHIVE_FOLDER, name]))
                self.assertEqual(names_in(archive), [name])
                self.assertEqual((archive / name).read_bytes(), b"an earlier original")

    def test_overlapping_crops_of_two_pictures_keep_both(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            for name in ("x.svg", "x.gif"):
                (folder / name).write_bytes(name.encode())
            first, second, waited = run_overlapping(
                lambda: save_cropped_image(folder, folder / "x.svg", "image/png", b"cropped svg"),
                lambda: save_cropped_image(folder, folder / "x.gif", "image/png", b"cropped gif"),
            )
            self.assertTrue(waited)
            self.assertEqual([path.name for path in first], ["x.png", "x.svg"])
            self.assertEqual([path.name for path in second], ["x.2.png", "x.gif"])
            self.assertEqual((folder / "x.png").read_bytes(), b"cropped svg")
            self.assertEqual((folder / "x.2.png").read_bytes(), b"cropped gif")
            for name in ("x.svg", "x.gif"):
                self.assertEqual((folder / ARCHIVE_FOLDER / name).read_bytes(), name.encode())

    def test_overlapping_crops_of_one_picture_do_not_replace_each_other(self):
        for name in ("y.png", "y.gif"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                image = folder / name
                image.write_bytes(b"original")
                version = file_version(image)
                first, second, waited = run_overlapping(
                    lambda: save_cropped_image(folder, image, "image/png", b"first", version),
                    lambda: save_cropped_image(folder, image, "image/png", b"second", version),
                )
                self.assertTrue(waited)
                self.assertEqual(first[0].read_bytes(), b"first")
                self.assertIsInstance(second, ValueError)
                self.assertIn("was changed", str(second))
                self.assertEqual(names_in(folder), sorted([ARCHIVE_FOLDER, "y.png"]))
                self.assertEqual(names_in(folder / ARCHIVE_FOLDER), [name])
                self.assertEqual((folder / ARCHIVE_FOLDER / name).read_bytes(), b"original")

    def test_new_name_taken_in_the_last_moment_is_left_alone(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source = folder / "finished.tmp"
            source.write_bytes(b"cropped")
            taken = folder / "symbol.png"
            taken.write_bytes(b"somebody else's")
            free = folder / "symbol.2.png"
            with patch("server_library.get_available_path", side_effect=[taken, free]):
                self.assertEqual(server_library.move_to_free_name(source, folder, "symbol.png"), free)
            self.assertEqual(taken.read_bytes(), b"somebody else's")
            self.assertEqual(free.read_bytes(), b"cropped")

    def test_crop_accepts_a_name_of_eighty_chinese_characters(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            for suffix in (".png", ".svg"):
                image = folder / f"{'字' * 80}{suffix}"
                image.write_bytes(b"original")
                output, archived = save_cropped_image(folder, image, "image/png", b"cropped")
                self.assertEqual(output.read_bytes(), b"cropped")
                self.assertEqual(archived.name, image.name)

    @unittest.skipIf(os.name == "nt", "Windows has no such rights")
    def test_crop_keeps_the_rights_of_the_file(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            for name, mode in (("private.png", 0o600), ("shared.jpg", 0o664)):
                image = folder / name
                image.write_bytes(b"original")
                image.chmod(mode)
                output, archived = save_cropped_image(folder, image, "image/png", b"cropped")
                self.assertEqual(output.stat().st_mode & 0o777, mode)
                self.assertEqual(archived.stat().st_mode & 0o777, mode)

    def test_next_crop_removes_what_a_killed_server_left(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            archive = folder / ARCHIVE_FOLDER
            archive.mkdir()
            (archive / f".crop-{'0' * 32}.tmp").write_bytes(b"half a pic")
            (archive / ".crop-lock").write_bytes(b"")
            (folder / f".cropped-{'0' * 32}.tmp").write_bytes(b"half a pic")
            for place in (folder, archive):
                (place / ".mine.tmp").write_bytes(b"not made by a crop")
            save_cropped_image(folder, image, "image/png", b"cropped")
            self.assertEqual(names_in(archive), [".mine.tmp", "symbol.png"])
            self.assertEqual(names_in(folder), [".mine.tmp", ARCHIVE_FOLDER, "symbol.png"])

    def test_crop_in_an_archive_leaves_the_unfinished_copies_of_the_folder_above(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / ARCHIVE_FOLDER
            archive.mkdir()
            (archive / "symbol.png").write_bytes(b"original")
            # Belongs to the lock in this folder, which a crop of its own pictures does not take.
            copy = archive / f".crop-{'0' * 32}.tmp"
            copy.write_bytes(b"half an original")
            save_cropped_image(archive, archive / "symbol.png", "image/png", b"cropped")
            self.assertTrue(copy.exists())

    @unittest.skipIf(file_lock.fcntl is None, "the system has no flock")
    def test_crop_waits_for_another_program_and_keeps_its_unfinished_files(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            archive = folder / ARCHIVE_FOLDER
            archive.mkdir()
            unfinished = (archive / f".crop-{'0' * 32}.tmp", folder / f".cropped-{'0' * 32}.tmp")
            for path in unfinished:
                path.write_bytes(b"being written")

            crop = Thread(target=save_cropped_image, args=(folder, image, "image/png", b"cropped"))
            with open(archive / ".crop-lock", "wb") as other_program:
                file_lock.fcntl.flock(other_program, file_lock.fcntl.LOCK_EX)
                crop.start()
                crop.join(0.3)
                self.assertTrue(crop.is_alive())
                self.assertEqual([path.exists() for path in unfinished], [True, True])
                self.assertEqual(image.read_bytes(), b"original")
                for path in unfinished:
                    path.unlink()
            crop.join(5)
            self.assertEqual(image.read_bytes(), b"cropped")

            # Where the system has no locks, nobody can tell whether the other program is alive.
            for path in unfinished:
                path.write_bytes(b"being written")
            refused = OSError(errno.ENOLCK, "No locks available")
            with patch("file_lock.fcntl.flock", side_effect=refused):
                save_cropped_image(folder, image, "image/png", b"cropped again")
            self.assertEqual(image.read_bytes(), b"cropped again")
            self.assertEqual([path.exists() for path in unfinished], [True, True])

    def test_original_stays_in_the_archive_unless_it_is_surely_in_its_place(self):
        replace = os.replace

        def replaced(source, target):
            replace(source, target)
            raise OSError(errno.EIO, "Input/output error")

        def lost(_source, target):
            os.unlink(target)
            raise OSError(errno.EIO, "Input/output error")

        for answer, left in ((replaced, [ARCHIVE_FOLDER, "symbol.png"]), (lost, [ARCHIVE_FOLDER])):
            with self.subTest(answer=answer.__name__), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                image = folder / "symbol.png"
                image.write_bytes(b"original")
                with patch("server_library.os.replace", side_effect=answer):
                    with self.assertRaisesRegex(OSError, "Input/output error"):
                        save_cropped_image(folder, image, "image/png", b"replaced")
                self.assertEqual(names_in(folder), left)
                self.assertEqual(names_in(folder / ARCHIVE_FOLDER), ["symbol.png"])
                self.assertEqual((folder / ARCHIVE_FOLDER / "symbol.png").read_bytes(), b"original")

    @unittest.skipIf(os.name == "nt", "links need special rights on Windows")
    def test_archive_may_lie_on_another_disk(self):
        other_disk = "/dev/shm" if os.access("/dev/shm", os.W_OK) else None

        def within_one_folder(call):
            # The same refusal where there is no other disk to try it on.
            def run(source, target):
                if Path(source).parent != Path(target).parent:
                    raise OSError(errno.EXDEV, "Invalid cross-device link")
                return call(source, target)
            return run

        for name in ("symbol.png", "symbol.svg"):
            with (
                self.subTest(name=name),
                tempfile.TemporaryDirectory() as directory,
                tempfile.TemporaryDirectory(dir=other_disk) as elsewhere,
                patch("server_library.os.link", within_one_folder(os.link)),
                patch("server_library.os.replace", within_one_folder(os.replace)),
            ):
                folder, archive = Path(directory), Path(elsewhere)
                (folder / ARCHIVE_FOLDER).symlink_to(archive)
                (folder / name).write_bytes(b"original")
                output, archived = save_cropped_image(folder, folder / name, "image/png", b"cropped")
                self.assertEqual(output.read_bytes(), b"cropped")
                self.assertEqual(archived.read_bytes(), b"original")
                self.assertEqual(names_in(folder), [ARCHIVE_FOLDER, "symbol.png"])
                self.assertEqual(names_in(archive), [name])

    def test_no_name_the_user_sees_ever_belongs_to_an_empty_file(self):
        for name in ("symbol.png", "symbol.svg"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                (folder / name).write_bytes(b"original")
                empty = []

                def look():
                    # What a server killed at this moment would leave.
                    for place in (folder, folder / ARCHIVE_FOLDER):
                        empty.extend(
                            path.name for path in place.glob("[!.]*")
                            if path.is_file() and not path.stat().st_size
                        )

                def watched(call):
                    def run(*args, **kwargs):
                        look()
                        try:
                            return call(*args, **kwargs)
                        finally:
                            look()
                    return run

                with (
                    patch("os.link", watched(os.link)),
                    patch("os.replace", watched(os.replace)),
                    patch("os.unlink", watched(os.unlink)),
                ):
                    save_cropped_image(folder, folder / name, "image/png", b"cropped")
                self.assertEqual(empty, [])

    def test_new_names_without_hard_links_and_with_a_false_answer(self):
        link = os.link

        def refuse(_source, _target):
            raise OSError(errno.EPERM, "Operation not permitted")

        def linked_but(error):
            def run(source, target):
                link(source, target)
                raise error
            return run

        answers = (
            refuse,
            linked_but(FileExistsError(errno.EEXIST, "File exists")),
            linked_but(OSError(errno.EIO, "Input/output error")),
        )
        for answer in answers:
            with self.subTest(answer=answer), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                (folder / "symbol.svg").write_bytes(b"original")
                (folder / "symbol.png").write_bytes(b"neighbour")
                with patch("server_library.os.link", side_effect=answer):
                    output, archived = save_cropped_image(
                        folder, folder / "symbol.svg", "image/png", b"cropped"
                    )
                self.assertEqual((output.name, output.read_bytes()), ("symbol.2.png", b"cropped"))
                self.assertEqual(archived.read_bytes(), b"original")
                self.assertEqual((folder / "symbol.png").read_bytes(), b"neighbour")
                self.assertEqual(names_in(folder), [ARCHIVE_FOLDER, "symbol.2.png", "symbol.png"])
                self.assertEqual(names_in(folder / ARCHIVE_FOLDER), ["symbol.svg"])

    def test_crop_of_a_read_only_picture_leaves_no_unfinished_files(self):
        unlink = os.unlink

        def unlink_as_windows(path, *args, **kwargs):
            if not os.stat(path).st_mode & stat.S_IWRITE:
                raise PermissionError(errno.EACCES, "Access is denied", str(path))
            return unlink(path, *args, **kwargs)

        busy = PermissionError("in use")
        for name, left, broken in (
            ("symbol.svg", ["symbol.png", "symbol.svg"], nullcontext()),
            ("symbol.png", ["symbol.png"], patch("server_library.os.replace", side_effect=busy)),
        ):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                image = folder / name
                image.write_bytes(b"original")
                image.chmod(0o444)
                with patch("os.unlink", side_effect=unlink_as_windows), broken:
                    if name == "symbol.png":
                        with self.assertRaisesRegex(PermissionError, "in use"):
                            save_cropped_image(folder, image, "image/png", b"cropped")
                    else:
                        saved = save_cropped_image(folder, image, "image/png", b"cropped")
                        left = [ARCHIVE_FOLDER, *left]
                        self.assertEqual([path.stat().st_mode & 0o222 for path in saved], [0, 0])
                self.assertEqual(names_in(folder), left)
                self.assertEqual(image.read_bytes(), b"original")
                for path in folder.rglob("*"):
                    # The real Windows would not let the folder of the test be removed either.
                    path.chmod(0o700)

    @unittest.skipIf(os.name == "nt", "Windows has no such rights")
    def test_unfinished_copy_of_a_private_picture_is_never_readable_by_others(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            image.chmod(0o600)
            fsync = os.fsync
            seen = []

            def look(descriptor):
                status = os.fstat(descriptor)
                if stat.S_ISREG(status.st_mode):
                    seen.append(status.st_mode & 0o077)
                fsync(descriptor)

            old = os.umask(0o022)
            try:
                with patch("os.fsync", look):
                    save_cropped_image(folder, image, "image/png", b"cropped")
            finally:
                os.umask(old)
            self.assertEqual(seen, [0, 0])

    def test_capital_letters_of_the_name_stay(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "Symbol.PNG"
            image.write_bytes(b"original")
            output, archived = save_cropped_image(folder, image, "image/png", b"cropped")
            self.assertEqual(names_in(folder), ["Symbol.PNG", ARCHIVE_FOLDER])
            self.assertEqual(output.read_bytes(), b"cropped")
            self.assertEqual(names_in(folder / ARCHIVE_FOLDER), ["Symbol.PNG"])

    @unittest.skipIf(os.name == "nt", "links need special rights on Windows")
    def test_a_dangling_link_holds_its_name(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            # Never a crop here: taking a held name for a free one would try for ever.
            (folder / "symbol.png").symlink_to(folder / "gone")
            self.assertEqual(server_library.get_available_path(folder, "symbol.png").name, "symbol.2.png")
            (folder / "symbol.2.png").symlink_to(folder / "gone")
            self.assertEqual(server_library.get_available_path(folder, "symbol.png").name, "symbol.3.png")

    def test_without_hard_links_a_name_taken_meanwhile_is_not_replaced(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source = folder / "finished.tmp"
            source.write_bytes(b"cropped")
            taken = folder / "symbol.png"
            taken.write_bytes(b"somebody else's")
            refused = OSError(errno.EPERM, "Operation not permitted")
            with patch("server_library.os.link", side_effect=refused):
                with self.assertRaises(FileExistsError):
                    server_library.take_name(source, taken)
            self.assertEqual(taken.read_bytes(), b"somebody else's")
            self.assertEqual(source.read_bytes(), b"cropped")

    def test_equal_file_numbers_do_not_make_a_second_name(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source = folder / "finished.tmp"
            source.write_bytes(b"cropped")
            taken = folder / "symbol.png"
            taken.write_bytes(b"somebody else's")
            refused = OSError(errno.EPERM, "Operation not permitted")
            # A file system without hard links that gives every file the same number.
            with patch("server_library.os.link", side_effect=refused), \
                    patch("os.path.samestat", return_value=True):
                with self.assertRaises(FileExistsError):
                    server_library.take_name(source, taken)
            self.assertEqual(taken.read_bytes(), b"somebody else's")
            self.assertEqual(source.read_bytes(), b"cropped")

    def test_without_hard_links_a_failed_rename_leaves_no_empty_file(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.svg"
            image.write_bytes(b"original")
            refused = OSError(errno.EPERM, "Operation not permitted")
            broken = OSError(errno.EIO, "Input/output error")
            with patch("server_library.os.link", side_effect=refused), \
                    patch("server_library.os.replace", side_effect=broken):
                with self.assertRaisesRegex(OSError, "Input/output error"):
                    save_cropped_image(folder, image, "image/png", b"cropped")
            self.assertEqual(names_in(folder), ["symbol.svg"])
            self.assertEqual(image.read_bytes(), b"original")

    def test_next_crop_removes_only_names_that_a_crop_makes(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            archive = folder / ARCHIVE_FOLDER
            archive.mkdir()
            mine = [
                folder / ".cropped-notes.tmp",
                folder / f".cropped-{'0' * 32}.tmp.png",
                archive / ".crop-notes.tmp",
                archive / f".crop-{'0' * 32}.tmp.png",
            ]
            for path in mine:
                path.write_bytes(b"not made by a crop")
            save_cropped_image(folder, image, "image/png", b"cropped")
            self.assertEqual([path.exists() for path in mine], [True] * 4)

    def test_failed_crop_keeps_an_empty_archive_folder_that_was_there(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            (folder / ARCHIVE_FOLDER).mkdir()
            with self.assertRaisesRegex(ValueError, "changed by another program"):
                save_cropped_image(folder, image, "image/png", b"cropped", "0-0-0")
            self.assertEqual(names_in(folder), [ARCHIVE_FOLDER, "symbol.png"])

    def test_crop_goes_on_when_the_archive_folder_vanishes_before_the_lock(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            hold = server_library.hold
            calls = []

            def vanishing(path, place=None):
                calls.append(path)
                if len(calls) == 1:
                    # Another crop has failed and removed the folder it had made.
                    path.parent.rmdir()
                return hold(path)

            with patch("server_library.hold", side_effect=vanishing):
                output, archived = save_cropped_image(folder, image, "image/png", b"cropped")
            self.assertEqual(output.read_bytes(), b"cropped")
            self.assertEqual(archived.read_bytes(), b"original")

    def test_gif_becomes_png_whatever_the_crop_calls_itself(self):
        for name in ("symbol.gif", "symbol.svg"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                image = folder / name
                image.write_bytes(b"original")
                output, _ = save_cropped_image(folder, image, "image/jpeg", b"cropped")
                self.assertEqual(output.name, "symbol.png")
                self.assertFalse(image.exists())

    def test_file_that_vanishes_while_listed_does_not_hide_the_others(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            for name in ("gone.png", "symbol.png"):
                (folder / name).write_bytes(b"content")
            make_item = server_library.make_item

            def vanishing(path, place=None):
                if path.name == "gone.png":
                    path.unlink()
                return make_item(path, place)

            with patch("server_library.make_item", side_effect=vanishing):
                self.assertEqual([item["name"] for item in list_library_items(folder)], ["symbol.png"])

    @unittest.skipUnless(sys.platform == "linux", "other systems refuse such a name")
    def test_name_that_is_not_text_does_not_hide_the_others(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / os.fsdecode(b"\xff.png")).write_bytes(b"content")
            (folder / "symbol.png").write_bytes(b"content")
            self.assertEqual([item["name"] for item in list_library_items(folder)], ["symbol.png"])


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
        connection = HTTPConnection(*self.server.server_address, timeout=10)
        try:
            connection.request(method, path, body=body, headers=headers)
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def sent_bytes(self, path, method):
        """Everything before and after the end of the headers: http.client reads no body of a HEAD answer."""
        address = self.server.server_address
        with socket.create_connection(address, timeout=10) as connection:
            connection.sendall(f"{method} {path} HTTP/1.0\r\nHost: 127.0.0.1:{address[1]}\r\n\r\n".encode("ascii"))
            with connection.makefile("rb") as answer:
                return answer.read().partition(b"\r\n\r\n")[::2]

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
            {
                "Sec-Fetch-Site": "cross-site",
                "Sec-Fetch-Mode": "navigate",
                "Sec-Fetch-Dest": "document",
            },
        ]
        for headers in own:
            with self.subTest(headers=headers):
                self.assertEqual(self.request("/index.html", headers=headers)[0], 200)

    def test_a_host_without_a_port_is_this_server_only_on_the_port_of_http(self):
        port = self.server.server_port
        bare = [
            {"Host": "127.0.0.1"},
            {"Host": "localhost"},
            {"Host": "127.0.0.1", "Origin": "http://127.0.0.1", "Sec-Fetch-Site": "same-origin"},
        ]
        foreign = [
            {"Host": "pad.example"},
            {"Host": f"127.0.0.1:{port}"},
            {"Host": "127.0.0.1", "Origin": "http://pad.example"},
            {"Host": "127.0.0.1", "Origin": "https://127.0.0.1"},
            {"Host": "127.0.0.1", "Sec-Fetch-Site": "cross-site"},
        ]
        for headers in (*bare, {"Host": f"127.0.0.1:{port}", "Origin": "http://127.0.0.1"}):
            with self.subTest(port=port, headers=headers):
                self.assertEqual(self.request("/api/server", headers=headers)[0], 403)
        with patch.object(self.server, "server_port", 80):
            for headers in (*bare, {"Host": "127.0.0.1:80"}):
                with self.subTest(port=80, headers=headers):
                    self.assertEqual(self.request("/api/server", headers=headers)[0], 200)
            for headers in foreign:
                with self.subTest(port=80, headers=headers):
                    self.assertEqual(self.request("/api/server", headers=headers)[0], 403)

    def test_other_sites_cannot_put_a_page_into_a_frame(self):
        for destination in ("iframe", "frame", "embed", "object", None):
            headers = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate"}
            if destination:
                headers["Sec-Fetch-Dest"] = destination
            with self.subTest(destination=destination):
                self.assertEqual(self.request("/", headers=headers)[0], 403)

    def test_the_gate_the_handlers_and_the_files_read_one_address(self):
        # Read as "/" with parameters, these would pass for the pad and open a folder.
        targets = ["/;%2f..%2fimages%2f", "/;%2f..%2fimages", "/learn;x", "/api/server;x"]
        link = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}
        for target in targets:
            for headers in ({}, link):
                with self.subTest(target=target, headers=headers):
                    status, received, body = self.request(target, headers=headers)
                    self.assertEqual(status, 403 if headers and target.startswith("/api/") else 404)
                    self.assertNotIn("Location", received)
                    self.assertNotIn(b"Directory listing", body)
        # The query is no part of what is looked for.
        self.assertEqual(self.request("/app.js?a;b")[0], 200)

    def test_a_target_that_is_no_address_of_this_server_is_refused_unread(self):
        port = self.server.server_port
        targets = [
            "//modules/", "//api/server", "http://example.org/api/server", f"http://127.0.0.1:{port}/api/server",
            f"http://127.0.0.1:{port}/api/select-folder", "x://..%2fimages/", "http://[", "images/", "?", "*",
        ]
        for target in targets:
            for method in ("GET", "HEAD", "POST"):
                with (
                    self.subTest(target=target, method=method),
                    patch("server.DrawingAppHandler.is_own_request") as gate,
                    patch("server.DrawingAppHandler.translate_path") as looked_for,
                    patch("server.DrawingAppHandler.log_message"),
                ):
                    self.assertEqual(self.request(target, method, {"Host": f"127.0.0.1:{port}"})[0], 400)
                    gate.assert_not_called()
                    looked_for.assert_not_called()

    def test_unforeseen_error_of_a_head_request_is_answered_without_a_body(self):
        port = self.server.server_port
        with (
            patch("server.DrawingAppHandler.send_head", side_effect=RuntimeError("broken")),
            patch("server.DrawingAppHandler.log_message") as log,
            socket.create_connection(("127.0.0.1", port), timeout=10) as connection,
        ):
            connection.sendall(f"HEAD / HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\n\r\n".encode("ascii"))
            with connection.makefile("rb") as answer:
                head, separator, body = answer.read().partition(b"\r\n\r\n")
        self.assertEqual((head.split()[1:2], separator, body), ([b"500"], b"\r\n\r\n", b""))
        log.assert_called_once()

    @unittest.skipIf(sys.platform == "win32", "links need special rights there")
    def test_a_link_named_like_a_picture_gives_no_file_of_another_kind(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory).resolve() / "shared"
            folder.mkdir()
            private = Path(directory).resolve() / "key"
            private.write_bytes(b"private")
            picture = Path(directory).resolve() / "elsewhere.jpg"
            picture.write_bytes(b"picture")
            for name, target in (("key.png", private), ("again.pdf", folder / "key.png"), ("photo.png", picture)):
                (folder / name).symlink_to(target)
            address = f"/api/file?dir={quote(str(folder))}&name="

            listed = json.loads(self.request(f"/api/images?dir={quote(str(folder))}")[2])["items"]
            self.assertEqual([item["name"] for item in listed], ["photo.png"])
            self.assertEqual(self.request(f"{address}photo.png")[::2], (200, b"picture"))
            for name in ("key.png", "again.pdf"):
                with self.subTest(name=name):
                    status, _, body = self.request(f"{address}{name}")
                    self.assertEqual((status, b"private" in body), (404, False))
                    with self.assertRaises(ValueError):
                        resolve_selected_library_file(str(folder / name))

            # The original that a crop keeps would be a plain copy, open to everyone.
            crop = {"folder": str(folder), "name": "key.png", "dataUrl": "data:image/png;base64,cG5n"}
            self.assertEqual(self.request("/api/crop-image", "POST", payload=crop)[0], 400)
            self.assertEqual(names_in(folder), ["again.pdf", "key.png", "photo.png"])

            # The link takes the place of a picture after that one was looked at.
            with patch("server_library.real_library_file", side_effect=lambda path: path):
                self.assertEqual(self.request(f"{address}key.png")[0], 404)
                self.assertEqual(self.request("/api/crop-image", "POST", payload=crop)[0], 400)
            self.assertEqual(names_in(folder), ["again.pdf", "key.png", "photo.png"])

    @unittest.skipIf(sys.platform == "win32", "no pipes there, and links need special rights")
    def test_a_link_is_listed_and_served_only_when_it_leads_to_a_file(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory).resolve()
            (folder / "b.PNG").write_bytes(b"picture")
            (folder / "d.png").mkdir()
            os.mkfifo(folder / "p")
            nowhere = {"loop.png": "loop.png", "gone.png": "none.png", "dir.png": "d.png", "pipe.png": "p",
                       "long.png": "x" * 300 + ".png"}
            for name, target in {**nowhere, "mid.png": "b.PNG", "two.png": "mid.png"}.items():
                (folder / name).symlink_to(target)
            before = names_in(folder)
            address = f"/api/file?dir={quote(str(folder))}&name="
            items = json.loads(self.request(f"/api/images?dir={quote(str(folder))}")[2])["items"]
            self.assertEqual(sorted(item["name"] for item in items), ["b.PNG", "mid.png", "two.png"])
            for item in items:
                self.assertEqual(self.request(item["url"])[::2], (200, b"picture"))
            for name in nowhere:
                crop = {"folder": str(folder), "name": name, "dataUrl": "data:image/png;base64,cG5n"}
                with self.subTest(name=name):
                    self.assertEqual(self.request(address + name)[0], 404)
                    self.assertEqual(self.request("/api/crop-image", "POST", payload=crop)[0], 400)
                    self.assertEqual(names_in(folder), before)

    @unittest.skipIf(sys.platform == "win32", "links need special rights there")
    def test_a_name_stands_for_the_same_file_at_both_of_its_addresses(self):
        with tempfile.TemporaryDirectory() as directory:
            root, outside = (Path(directory).resolve() / name for name in ("pad", "outside"))
            for folder in (root / "images", root / "assets", outside / "references"):
                folder.mkdir(parents=True)
            contents = {
                outside / "key": b"private",
                outside / "far.jpg": b"far picture",
                outside / "references" / "x.svg": b"<svg/>",
                root / "assets" / "icon.png": b"icon",
                root / "images" / "own.png": b"picture",
                root / "images" / "own.pdf": b"document",
            }
            for path, content in contents.items():
                path.write_bytes(content)
            (root / "references").symlink_to(outside / "references")
            (root / "images" / "notes.txt").symlink_to(outside / "key")
            links = {
                "far.png": (outside / "far.jpg", b"far picture"),
                "near.webp": ("own.png", b"picture"),
                "twice.png": ("far.png", b"far picture"),
                "same.PDF": ("own.pdf", b"document"),
                "key.png": (outside / "key", None),
                "key.pdf": (outside / "key", None),
                "document.png": ("own.pdf", None),
                "picture.pdf": ("own.png", None),
                "gone.png": ("none.png", None),
            }
            for name, (target, _) in links.items():
                (root / "images" / name).symlink_to(target)
            shown = {"own.png": b"picture", "own.pdf": b"document"}
            shown |= {name: content for name, (_, content) in links.items() if content}
            before = names_in(root / "images")

            with patch("server.ROOT", root), program_at(root):
                for name in (*shown, *links):
                    status = 200 if name in shown else 404
                    for address in (f"/images/{name}", f"/api/file?dir=images&name={name}"):
                        with self.subTest(address=address):
                            answered, _, body = self.request(address)
                            self.assertEqual(answered, status)
                            if name in shown:
                                self.assertEqual(body, shown[name])
                            self.assertEqual(self.request(address, "HEAD")[0], status)
                listed = json.loads(self.request("/api/images")[2])["items"]
                self.assertEqual({item["name"] for item in listed}, set(shown))

                crop = {"folder": "images", "name": "document.png", "dataUrl": "data:image/png;base64,cG5n"}
                self.assertEqual(self.request("/api/crop-image", "POST", payload=crop)[0], 400)
                self.assertEqual(names_in(root / "images"), before)
                with self.assertRaisesRegex(ValueError, "not supported"):
                    resolve_selected_library_file(root / "images" / "document.png")

                # Only the last name of an address is judged, and only what is named like a picture or a PDF.
                for address, content in (
                    ("/assets/icon.png", b"icon"), ("/references/x.svg", b"<svg/>"), ("/images/notes.txt", b"private"),
                ):
                    with self.subTest(address=address):
                        self.assertEqual(self.request(address)[::2], (200, content))
                        self.assertEqual(self.request(address, "HEAD")[0], 200)

    @unittest.skipIf(sys.platform == "win32", "links need special rights there")
    def test_a_link_whose_way_is_too_long_to_tell_stands_for_no_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root, outside = (Path(directory).resolve() / name for name in ("pad", "outside"))
            images = root / "images"
            for folder in (images, root / ".hidden", outside):
                folder.mkdir(parents=True)
            (outside / "key").write_bytes(b"private")
            (outside / "far.jpg").write_bytes(b"far picture")
            (root / ".hidden" / "access").write_bytes(b"private")
            (images / "own.png").write_bytes(b"picture")
            # Each way is short enough for the system, both together are not.
            for link, letter in ((images / "m", "a"), (images / "m" / "n", "b")):
                way = "/".join([letter * 200] * 12)
                (link.parent / way).mkdir(parents=True)
                link.symlink_to(way)
            links = {"deep.png": outside / "key", "deep.jpg": outside / "far.jpg", "deep.txt": root / ".hidden/access"}
            for name, target in links.items():
                (images / "m" / "n" / name).symlink_to(target)
                (images / name).symlink_to(f"m/n/{name}")
                self.assertEqual((images / name).read_bytes(), target.read_bytes())
            before = names_in(images)

            with patch("server.ROOT", root), program_at(root):
                for name in links:
                    for address in (f"/images/{name}", f"/images/m/n/{name}", f"/api/file?dir=images&name={name}"):
                        for method in ("GET", "HEAD"):
                            with self.subTest(address=address, method=method):
                                self.assertEqual(self.request(address, method)[0], 404)
                    crop = {"folder": "images", "name": name, "dataUrl": "data:image/png;base64,cG5n"}
                    self.assertEqual(self.request("/api/crop-image", "POST", payload=crop)[0], 400)
                    self.assertEqual(names_in(images), before)
                listed = json.loads(self.request("/api/images")[2])["items"]
                self.assertEqual([item["name"] for item in listed], ["own.png"])

    @unittest.skipIf(sys.platform == "win32", "links need special rights there")
    def test_a_missing_file_is_answered_by_the_names_it_is_asked_by(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / "images").mkdir()
            for name in ("gone.txt", "ring.txt"):
                (root / "images" / name).symlink_to("ring.txt" if name == "ring.txt" else "none.txt")
            with patch("server.ROOT", root), patch.object(DrawingAppServer, "is_stale", return_value=True):
                for path, explained in (
                    ("/none.js", b"File not found"), ("/none.html", b"File not found"),
                    ("/images/none.png", b"File not found"), ("/images/gone.txt", b"File not found"),
                    ("/images/ring.txt", b"File not found"), ("/.git/none", b"Not Found"),
                ):
                    with self.subTest(path=path):
                        status, _, body = self.request(path)
                        self.assertEqual((status, explained in body), (404, True))

    @unittest.skipIf(sys.platform == "win32", "links need special rights there")
    def test_a_link_that_is_gone_when_it_is_followed_makes_the_names_be_read_again(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory).resolve()
            (folder / "kept.gif").write_bytes(b"gif")
            (folder / "a.gif").symlink_to("kept.gif")
            follow = os.path.realpath

            def follow_late(path, **options):
                if Path(path) == folder / "a.gif" and os.path.lexists(path):
                    # What a crop does with a picture that becomes a PNG.
                    (folder / "a.png").write_bytes(b"png")
                    os.unlink(path)
                return follow(path, **options)

            with patch("os.path.realpath", side_effect=follow_late):
                names = [item["name"] for item in list_library_items(folder)]
            self.assertEqual(names, ["a.png", "kept.gif"])

    def test_an_address_that_no_file_can_have_is_not_found(self):
        for path in (
            "/%00", "/app.js%00", "/images/%00.png", "/modules%00/", "/learn%00",
            "/%ed%a0%80", "/images/%ed%a0%80.png", "/%ed%a0%80/", "/learn%ed%a0%80",
        ):
            for method in ("GET", "HEAD"):
                with (
                    self.subTest(path=path, method=method),
                    patch("server.DrawingAppHandler.log_message") as log,
                ):
                    self.assertEqual(self.request(path, method)[0], 404)
                    self.assertNotIn("failed", str(log.call_args_list))

    def test_head_is_answered_like_get_without_the_body(self):
        def without_date(head):
            return [line for line in head.split(b"\r\n") if not line.startswith(b"Date:")]

        with tempfile.TemporaryDirectory() as directory:
            (Path(directory) / "symbol.png").write_bytes(b"picture")
            place = f"dir={quote(directory)}"
            for path, status in (
                ("/", 200),
                ("/app.js", 200),
                ("/learn", 200),
                ("/generate", 200),
                ("/api/server", 200),
                ("/api/symbol-fonts", 200),
                (f"/api/images?{place}", 200),
                (f"/api/images?{place}/gone", 400),
                (f"/api/file?{place}&name=symbol.png", 200),
                (f"/api/file?{place}&name=symbol.png&v=1", 409),
                (f"/api/file?{place}&name=gone.png", 404),
                ("/api/select-file", 404),
            ):
                with self.subTest(path=path), patch("server.DrawingAppHandler.log_message"):
                    head, body = self.sent_bytes(path, "GET")
                    self.assertEqual(int(head.split()[1]), status)
                    self.assertIn(b"Content-Length: %d" % len(body), without_date(head))
                    head_only, rest = self.sent_bytes(path, "HEAD")
                    self.assertEqual(without_date(head_only), without_date(head))
                    self.assertEqual(rest, b"")

    def test_a_head_request_leaves_nothing_in_a_connection_that_stays_open(self):
        with (
            tempfile.TemporaryDirectory() as directory,
            # The server speaks HTTP/1.0 and closes the connection itself; then nothing left in it would show.
            patch.object(DrawingAppHandler, "protocol_version", "HTTP/1.1"),
            closing(HTTPConnection(*self.server.server_address, timeout=10)) as connection,
        ):
            (Path(directory) / "symbol.png").write_bytes(b"picture")
            connection.connect()
            line = connection.sock
            for path in ("/learn", "/api/server", f"/api/file?dir={quote(directory)}&name=symbol.png", "/app.js"):
                for method in ("HEAD", "GET"):
                    with self.subTest(path=path, method=method):
                        connection.request(method, path)
                        response = connection.getresponse()
                        length = int(response.headers["Content-Length"])
                        self.assertEqual(response.status, 200)
                        self.assertEqual(len(response.read()), length if method == "GET" else 0)
                        self.assertIs(connection.sock, line)

    def test_a_head_request_passes_the_same_gate(self):
        link = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}
        other = {"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors"}
        for target, sent, status in (("/app.js", link, 200), ("/api/server", link, 403), ("/app.js", other, 403)):
            with self.subTest(target=target, headers=sent):
                self.assertEqual(self.request(target, "HEAD", sent)[0], status)

    def test_nothing_sent_behind_a_refused_target_is_run(self):
        address = ("127.0.0.1", self.server.server_port)
        rest = f" HTTP/1.1\r\nHost: 127.0.0.1:{address[1]}\r\nConnection: keep-alive\r\n\r\n"
        with patch("server.DrawingAppHandler.log_message"), socket.create_connection(address, 10) as line:
            line.sendall(f"GET //x{rest}GET /api/server{rest}".encode("ascii"))
            with line.makefile("rb") as answers:
                received = answers.read()
        self.assertEqual((received.split()[1], received.count(b"HTTP/1.")), (b"400", 1))

    def test_every_answer_forbids_framing(self):
        with tempfile.TemporaryDirectory() as directory:
            picture = Path(directory) / "symbol.svg"
            picture.write_bytes(b"<svg/>")
            modified = formatdate(int((server.ROOT / "index.html").stat().st_mtime), usegmt=True)
            answers = [
                ("/", {}, 200),
                ("/", {"If-Modified-Since": modified}, 304),
                ("/generate", {}, 200),
                ("/learn", {}, 200),
                ("/app.js", {}, 200),
                ("/api/symbol-fonts", {}, 200),
                (f"/api/file?dir={quote(directory)}&name=symbol.svg", {}, 200),
                ("/api/file?name=missing.png", {}, 404),
                ("/missing", {}, 404),
                ("/", {"Host": "pad.example"}, 403),
            ]
            for path, headers, expected in answers:
                with self.subTest(path=path, expected=expected):
                    status, received, _ = self.request(path, headers=headers)
                    self.assertEqual(status, expected)
                    self.assertEqual(received.get_all("X-Frame-Options"), ["DENY"])
                    policies = received.get_all("Content-Security-Policy")
                    self.assertEqual(len(policies), 1)
                    self.assertIn("frame-ancestors 'none'", policies[0])

    def test_only_the_programs_own_files_have_the_rights_of_a_page(self):
        own = ("index.html", "app.js", "styles.css", "modules/a.js", "web/a.js", "vendor/a.js",
               "assets/a.svg", "references/a.html")
        foreign = ("images/a.svg", "images/a.html", "study-sets/set/font/a.svg",
                   "symbol-libraries/a.svg", "anything/a.html", "a.svg")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            with patch("server.ROOT", root):
                for name in (*own, *foreign):
                    path = root / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b"content")
                    for method in ("GET", "HEAD"):
                        with self.subTest(name=name, method=method):
                            status, headers, _ = self.request(f"/{name}", method)
                            policy = headers.get("Content-Security-Policy")
                            self.assertEqual(status, 200)
                            self.assertEqual("sandbox; default-src 'none'" in policy, name in foreign)

    def test_unforeseen_error_is_answered_and_logged(self):
        cases = (
            ("/api/symbol-sets", "GET", "server.list_study_sets"),
            ("/api/open-study-folder", "POST", "server.DrawingAppHandler.open_study_folder"),
        )
        for path, method, broken in cases:
            with (
                self.subTest(path=path),
                patch(broken, side_effect=RuntimeError("broken \udcff")),
                patch("server.DrawingAppHandler.log_message") as log,
            ):
                status, headers, body = self.request(path, method)
                self.assertEqual(status, 500)
                self.assertIn("application/json", headers.get("Content-Type"))
                self.assertEqual(json.loads(body), {"ok": False, "error": "broken \\udcff"})
                log.assert_called_once()

    def test_answer_that_is_no_json_is_never_sent(self):
        with (
            patch("server.list_study_sets", return_value=[{"fonts": [float("nan")]}]),
            patch("server.DrawingAppHandler.log_message"),
        ):
            status, _, body = self.request("/api/symbol-sets")
        self.assertEqual(status, 500)
        self.assertFalse(json.loads(body)["ok"])

    @unittest.skipUnless(sys.platform == "linux", "other systems do not allow such a name")
    def test_folder_whose_name_is_not_text_gets_an_answer(self):
        with tempfile.TemporaryDirectory() as directory:
            os.mkdir(os.fsencode(directory) + b"/\xff")
            os.symlink(b"\xff", os.fsencode(directory) + b"/link")
            for name in ("\udcff/symbol.png", "\udcfe.png"):
                Path(directory, name).write_bytes(b"png")
            for path, dialog, selected in (
                (f"/api/images?dir={quote(directory)}/link", "select_image_folder", ""),
                ("/api/select-folder", "select_image_folder", f"{directory}/\udcff"),
                ("/api/select-file", "select_image_or_pdf", f"{directory}/\udcff/symbol.png"),
                ("/api/select-file", "select_image_or_pdf", f"{directory}/\udcfe.png"),
            ):
                asked = {} if path.startswith("/api/select-") else None
                with self.subTest(path=path), patch(f"server.{dialog}", return_value=selected):
                    status, _, body = self.request(path, "POST" if asked is not None else "GET", payload=asked)
                    self.assertEqual(status, 400)
                    self.assertRegex(json.loads(body)["error"], r'"\?(\.png)?" cannot be read as text.*Rename')

    def test_error_in_the_middle_of_an_answer_adds_nothing_to_it(self):
        def half_an_answer(handler):
            handler.send_response(200)
            handler.end_headers()
            handler.wfile.write(b"half")
            raise RuntimeError("broken")

        with (
            patch("server.DrawingAppHandler.send_hanzi", half_an_answer),
            patch("server.DrawingAppHandler.log_message"),
        ):
            status, _, body = self.request("/api/hanzi")
        self.assertEqual((status, body), (200, b"half"))

    def test_dialog_belongs_to_the_connection_that_opened_it(self):
        with tempfile.TemporaryDirectory() as directory:
            picture = Path(directory).resolve() / "symbol.png"
            picture.write_bytes(b"png")
            ports = []

            def select(*_args, client):
                ports.append(client.getsockname()[1])
                return str(picture)

            with patch("server.select_image_or_pdf", side_effect=select):
                _, _, body = self.request("/api/select-file", "POST", payload={})
            self.assertEqual(json.loads(body)["item"]["name"], "symbol.png")
            self.assertEqual(ports, [self.server.server_port])

        for path, dialog in (
            ("/api/select-file", "server.select_image_or_pdf"),
            ("/api/select-folder", "server.select_image_folder"),
        ):
            with (
                self.subTest(path=path),
                patch(dialog, side_effect=DialogAbandoned("gone")),
                patch("server.DrawingAppHandler.log_message") as log,
                self.assertRaises(RemoteDisconnected),
            ):
                self.request(path, "POST", payload={})
            log.assert_called_once()

    def test_a_window_is_shown_only_for_what_no_link_and_no_form_can_send(self):
        for path, dialog in (
            ("/api/select-file", "server.select_image_or_pdf"),
            ("/api/select-folder", "server.select_image_folder"),
        ):
            with self.subTest(path=path), patch(dialog, return_value="") as shown:
                # A link, wherever it is opened from.
                link = {"Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}
                for headers in ({}, link):
                    self.assertEqual(self.request(f"{path}?dir=/&x=5&y=5", headers=headers)[0], 404)
                # A form of another page in a browser that does not say where a request comes from.
                form = {"Content-Type": "application/x-www-form-urlencoded", "Content-Length": "9"}
                connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
                self.addCleanup(connection.close)
                connection.request("POST", path, body=b"dir=%2F&x", headers=form)
                self.assertEqual(connection.getresponse().status, 400)
                shown.assert_not_called()
                # The page itself: where the window opens is in the request.
                status, _, body = self.request(path, "POST", payload={"dir": "", "x": 31.7, "y": "12"})
                self.assertEqual((status, json.loads(body)["ok"]), (200, True))
                self.assertEqual(shown.call_args.args[1:], (31, 12))

    def test_folders_of_the_program_are_named_the_same_wherever_it_lies(self):
        with tempfile.TemporaryDirectory() as directory:
            former = Path(directory).resolve() / "former"
            moved = Path(directory).resolve() / "moved"
            font = former / "study-sets" / "你好 1" / "kaiti"
            for folder, content in ((former / "images", b"image"), (font, b"set")):
                folder.mkdir(parents=True)
                (folder / "你 好.png").write_bytes(content)

            with program_at(former):
                by_default = json.loads(self.request("/api/images")[2])
                of_the_set = json.loads(self.request(f"/api/images?dir={quote('study-sets/你好 1/kaiti')}")[2])
            for listed, name, folder in (
                (by_default, "images", former / "images"), (of_the_set, "study-sets/你好 1/kaiti", font),
            ):
                self.assertEqual((listed["folder"], listed["folderPath"]), (name, str(folder)))
                item = listed["items"][0]
                self.assertEqual((item["folder"], item["folderPath"]), (name, str(folder)))
                self.assertNotIn("former", item["url"])

            former.rename(moved)
            with program_at(moved):
                for listed, content in ((by_default, b"image"), (of_the_set, b"set")):
                    status, _, body = self.request(listed["items"][0]["url"])
                    self.assertEqual((status, body), (200, content))
                again = json.loads(self.request(f"/api/images?dir={quote(by_default['folder'])}")[2])
                self.assertEqual((again["folder"], again["folderPath"]), ("images", str(moved / "images")))

    def test_a_link_names_a_set_by_its_place_in_the_program(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / "study-sets" / "Lesson").mkdir(parents=True)
            (root / "images").mkdir()
            sets = patch.multiple(symbol_library, ROOT=root, STUDY_SETS=root / "study-sets")
            with program_at(root), sets:
                status, _, body = self.request("/api/images?dir=study-sets/Lesson&from=link")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body)["folder"], "study-sets/Lesson")
                self.assertEqual(self.request("/api/images?dir=images&from=link")[0], 400)

    def test_chosen_and_cropped_files_name_their_folder(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            image = root / "images" / "symbol.png"
            image.parent.mkdir()
            image.write_bytes(b"original")
            with program_at(root):
                with patch("server.select_image_folder", return_value=str(image.parent)):
                    chosen = json.loads(self.request("/api/select-folder", "POST", payload={})[2])
                    self.assertEqual(chosen["folder"], "images")
                with patch("server.select_image_or_pdf", return_value=str(image)):
                    chosen = json.loads(self.request("/api/select-file", "POST", payload={})[2])
                self.assertEqual((chosen["folder"], chosen["item"]["folder"]), ("images", "images"))
                self.assertEqual(chosen["item"]["folderPath"], str(image.parent))

                status, _, body = self.request("/api/crop-image", "POST", payload={
                    "folder": chosen["item"]["folder"],
                    "name": image.name,
                    "version": chosen["item"]["version"],
                    "dataUrl": f"data:image/png;base64,{base64.b64encode(b'cropped').decode('ascii')}",
                })
                cropped = json.loads(body)
                self.assertEqual((status, cropped["folder"]), (200, "images"))
                self.assertEqual(cropped["url"], chosen["item"]["url"])
                self.assertEqual(self.request(cropped["url"])[2], b"cropped")

    def test_generated_set_is_described_as_learn_shows_it(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory).resolve() / "text"
            (folder / "font").mkdir(parents=True)
            (folder / "font" / "2.svg").write_bytes(b"<svg/>")
            manifest = {
                "characters": ["〇", "一"],
                "fonts": ["font"],
                "files": {"font": [{"character": "一", "name": "2.svg"}]},
            }
            (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with program_at(folder.parent), patch("server.generate_study_set", return_value=(folder, manifest)):
                status, _, body = self.request("/api/generate-symbol-set", "POST", payload={"name": "text"})
            answer = json.loads(body)
            self.assertEqual(status, 200)
            self.assertEqual(answer["set"]["characters"], ["一"])
            self.assertEqual([item["name"] for item in answer["items"]], ["2.svg"])
            self.assertEqual((answer["folder"], answer["folderPath"]), ("text", str(folder)))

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

    def test_the_real_name_of_a_place_decides_whether_it_is_hidden(self):
        root = Path("/pad")
        for typed, real, hidden in (
            ("/pad/DEPLOY~1/access", "/pad/.deploy/access", True),
            ("/pad/.git/config", "/pad/.git/config", True),
            ("/pad/web/a.js", "/pad/web/a.js", False),
            ("/pad/images/a.png", "/home/.pictures/a.png", False),
            ("/pad", "/pad", False),
            ("/elsewhere/a", "/elsewhere/a", True),
        ):
            with self.subTest(typed=typed, real=real):
                self.assertEqual(server.is_hidden(Path(typed), Path(real), root, root), hidden)

    def test_nothing_is_found_while_nobody_can_tell_where_the_program_lies(self):
        def real_place(path):
            return None if path == server.ROOT else server_library.real_place(path)

        with patch("server.real_place", side_effect=real_place), patch("server.DrawingAppHandler.log_message"):
            for path in ("/", "/app.js", "/missing"):
                with self.subTest(path=path):
                    self.assertEqual(self.request(path)[0], 404)

    def test_the_top_folder_is_answered_by_its_index_html_or_not_at_all(self):
        with tempfile.TemporaryDirectory() as directory, patch("server.ROOT", Path(directory)):
            root = Path(directory)

            def assert_not_found(case):
                for path in ("/", "/?x=1"):
                    for method in ("GET", "HEAD"):
                        with self.subTest(case=case, path=path, method=method):
                            self.assertEqual(self.request(path, method)[0], 404)

            with patch("server.DrawingAppHandler.log_message"):
                assert_not_found("an empty folder")
                (root / "index.htm").write_bytes(b"another page")
                assert_not_found("another index page")
                (root / "index.html").mkdir()
                assert_not_found("a folder of that name")
            (root / "index.html").rmdir()
            (root / "index.html").write_bytes(b"the pad")
            for path in ("/", "/?x=1"):
                with self.subTest(path=path):
                    self.assertEqual(self.request(path)[::2], (200, b"the pad"))

    @unittest.skipIf(os.name == "nt", "links need rights of their own on Windows")
    def test_a_link_into_a_hidden_folder_is_not_served(self):
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as outside:
            root = Path(directory)
            (root / ".hidden").mkdir()
            (root / ".hidden" / "access").write_bytes(b"secret")
            (root / "shown").symlink_to(".hidden")
            (root / "one.js").symlink_to(".hidden/access")
            (Path(outside) / "a.png").write_bytes(b"png")
            (root / "images").symlink_to(outside)
            with patch("server.ROOT", root):
                for path, expected in (("/shown/access", 404), ("/one.js", 404), ("/images/a.png", 200)):
                    for method in ("GET", "HEAD"):
                        with self.subTest(path=path, method=method):
                            self.assertEqual(self.request(path, method)[0], expected)

    def test_folder_list_belongs_to_the_requested_folder(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory).resolve()
            (folder / "symbol.png").write_bytes(b"png")
            address = f"/api/images?dir={quote(str(folder))}"

            status, _, body = self.request(address)
            listed = json.loads(body)
            self.assertEqual(status, 200)
            self.assertEqual((listed["folder"], listed["folderPath"]), (str(folder), str(folder)))
            self.assertEqual(
                [(item["folder"], item["name"]) for item in listed["items"]],
                [(str(folder), "symbol.png")],
            )

            # Anybody can write a link, so a link opens only the program's own sets.
            self.assertEqual(self.request(f"{address}&from=link")[0], 400)

    def test_file_is_sent_only_under_its_own_version(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory).resolve()
            image = folder / "symbol.png"
            image.write_bytes(b"listed")
            listed = json.loads(self.request(f"/api/images?dir={quote(str(folder))}")[2])["items"][0]
            address = f"{listed['url']}&v={quote(listed['version'])}"

            status, headers, body = self.request(address)
            self.assertEqual((status, body), (200, b"listed"))
            self.assertIn("max-age", headers.get("Cache-Control"))

            # Another program saves the picture: under a new file, as most do, and with the old date.
            replacement = folder / "symbol.tmp"
            replacement.write_bytes(b"edited")
            os.utime(replacement, ns=(image.stat().st_atime_ns, image.stat().st_mtime_ns))
            os.replace(replacement, image)
            status, headers, body = self.request(address)
            refusal = json.loads(body)
            self.assertEqual(status, 409)
            self.assertEqual(headers.get("Cache-Control"), "no-store")
            self.assertEqual((refusal["ok"], refusal["changed"]), (False, True))
            self.assertIn("changed after the list was read", refusal["error"])

            status, headers, body = self.request(listed["url"])
            self.assertEqual((status, body), (200, b"edited"))
            self.assertEqual(headers.get("Cache-Control"), "no-cache")
            status, headers, body = self.request(f"{listed['url']}&v={quote(file_version(image))}")
            self.assertEqual((status, body), (200, b"edited"))
            self.assertIn("max-age", headers.get("Cache-Control"))

    def test_pictures_are_served_without_the_rights_of_a_page(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "symbol.svg").write_bytes(b"<svg/>")
            (folder / "notes.txt").write_bytes(b"notes")
            address = f"/api/file?dir={quote(str(folder))}"

            status, headers, body = self.request(f"{address}&name=symbol.svg")
            self.assertEqual((status, body), (200, b"<svg/>"))
            self.assertIn("sandbox", headers.get("Content-Security-Policy"))
            self.assertEqual(self.request(f"{address}&name=notes.txt")[0], 404)

    def test_crop_request_names_the_state_it_was_made_from(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            image = folder / "symbol.png"
            image.write_bytes(b"original")
            # The name is taken in the archive, so the copy of the original gets another one.
            archive = folder / ARCHIVE_FOLDER
            archive.mkdir()
            (archive / image.name).write_bytes(b"an earlier original")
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
            # Folder and name apart: on Linux a backslash in the path text may belong to a name.
            self.assertEqual((saved["archivedFolder"], saved["archivedName"]), (ARCHIVE_FOLDER, "symbol.2.png"))
            self.assertEqual((archive / saved["archivedName"]).read_bytes(), b"original")
            self.assertEqual((archive / image.name).read_bytes(), b"an earlier original")

            # The same request again still speaks of the picture that has been replaced.
            status, _, body = self.request("/api/crop-image", "POST", payload=crop)
            self.assertEqual(status, 400)
            self.assertIn("changed by another program", json.loads(body)["error"])
            self.assertEqual(image.read_bytes(), b"cropped")
            self.assertEqual(sorted(path.name for path in archive.iterdir()), ["symbol.2.png", "symbol.png"])


class ServerStartTests(unittest.TestCase):
    @patch("builtins.print")
    @patch("server.os.chdir")
    def test_unfinished_sets_are_removed_only_by_the_server_that_has_the_port(self, _chdir, _print):
        calls = Mock()
        with (
            patch("server.discard_unfinished_sets", calls.discard),
            patch("server.DrawingAppServer") as create,
        ):
            create.return_value.__enter__.return_value = create.return_value
            create.return_value.serve_forever = calls.serve
            server.main()
            self.assertEqual([call[0] for call in calls.mock_calls], ["discard", "serve"])

            calls.reset_mock()
            create.side_effect = OSError(98, "Address already in use")
            # What holds the port is asked over the network: never the real port from a test.
            with patch("server.ask_port_holder", return_value=None) as ask:
                with patch("sys.stderr", new_callable=io.StringIO) as said, self.assertRaises(SystemExit):
                    server.main()
                self.assertIn("is not free", said.getvalue())
            ask.assert_called_once_with(server.PORT)
            self.assertIsInstance(create.call_args.kwargs["identity"], server.CodeIdentity)
            self.assertEqual(calls.mock_calls, [])


if __name__ == "__main__":
    unittest.main()
