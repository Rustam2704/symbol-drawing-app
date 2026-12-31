import errno
import importlib.util
import json
import os
import re
import shutil
import tempfile
import time
import unittest
import zlib
from itertools import count
from pathlib import Path
from threading import Thread
from unittest.mock import Mock, patch

import file_lock
import symbol_library


class StudySetTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.sets = Path(directory.name) / "study-sets"
        pictures = Path(directory.name) / "pictures"
        pictures.mkdir()
        # The library has a picture of the first character only.
        (pictures / f"{ord('你')}-still.svg").write_bytes(b"<svg/>")
        self.pictures = pictures
        sources = {"makemeahanzi": {"label": "Test pictures", "kind": "svg", "path": pictures}}
        for patcher in (
            patch.object(symbol_library, "STUDY_SETS", self.sets),
            patch.dict(symbol_library.FONT_SOURCES, sources),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def generate(self, text, name="Lesson"):
        return symbol_library.generate_study_set(name, text, ["makemeahanzi"])

    def test_set_of_the_same_name_gets_a_number(self):
        first, _ = self.generate("你好, 你")
        second, manifest = self.generate("你")
        self.assertEqual((first.name, second.name), ("Lesson", "Lesson-2"))
        self.assertEqual(manifest["name"], "Lesson-2")
        self.assertEqual(sorted(path.name for path in self.sets.iterdir()), ["Lesson", "Lesson-2"])
        self.assertEqual((first / "makemeahanzi" / "001-你-U+04F60.svg").read_bytes(), b"<svg/>")

    def test_pictures_of_a_long_text_sort_by_name_in_the_order_of_the_text(self):
        characters = [chr(0x4E00 + offset) for offset in range(1001)]
        for character in characters:
            (self.pictures / f"{ord(character)}-still.svg").write_bytes(b"<svg/>")
        folder, manifest = self.generate("".join(characters))
        names = [entry["name"] for entry in manifest["files"]["makemeahanzi"]]
        self.assertEqual(names[0], "0001-一-U+04E00.svg")
        self.assertEqual(names[-1], f"1001-{characters[-1]}-U+{ord(characters[-1]):05X}.svg")
        self.assertEqual(sorted(names, key=str.casefold), names)
        self.assertEqual(sorted(path.name for path in (folder / "makemeahanzi").iterdir()), names)

    def test_characters_without_a_picture_are_reported_and_not_listed(self):
        _, manifest = self.generate("你好, 你")
        self.assertEqual(manifest["characters"], ["你", "好"])
        self.assertEqual(manifest["missing"], {"makemeahanzi": ["好"]})
        self.assertEqual([entry["characters"] for entry in symbol_library.list_study_sets()], [["你"]])

    def test_pictures_are_separate_copies_with_one_date(self):
        first, _ = self.generate("你")
        second, _ = self.generate("你")
        name = Path("makemeahanzi") / "001-你-U+04F60.svg"
        (first / name).write_bytes(b"edited")
        self.assertEqual((second / name).read_bytes(), b"<svg/>")
        third, _ = symbol_library.generate_study_set("Dates", "你", ["makemeahanzi"])
        self.assertEqual((third / name).stat().st_mtime % 1, 0)

    def test_strokes_beyond_the_coloured_ones_get_colours(self):
        style = "<style>.stroke1 {fill: #111111;}\n.stroke2 {fill: #222222;}\n</style>"
        paths = "".join(f'<path class="stroke{number}"/>' for number in range(1, 5))
        completed = symbol_library._add_missing_stroke_colours(f"<svg>{style}{paths}</svg>")
        self.assertIn(".stroke3 {fill: #111111;}", completed)
        self.assertIn(".stroke4 {fill: #222222;}", completed)
        self.assertEqual(symbol_library._add_missing_stroke_colours(completed), completed)

    def test_set_without_any_picture_leaves_nothing_behind(self):
        with self.assertRaisesRegex(ValueError, "None of the chosen fonts"):
            self.generate("好")
        self.assertEqual(list(self.sets.iterdir()), [])

    def test_only_folders_of_generated_sets_are_opened(self):
        folder, _ = self.generate("你")
        self.assertEqual(symbol_library.resolve_study_set_folder(str(folder)), folder)
        neighbour = self.sets.with_name("study-sets-other")
        neighbour.mkdir()
        unfinished = self.sets / ".building-aaa"
        unfinished.mkdir()
        for foreign in (neighbour, self.sets / ".." / "pictures", "",
                        self.sets, unfinished, folder / "makemeahanzi"):
            with self.subTest(folder=foreign), self.assertRaisesRegex(ValueError, "Only generated"):
                symbol_library.resolve_study_set_folder(str(foreign))

    def test_a_link_that_leads_nowhere_takes_its_name(self):
        self.sets.mkdir()
        (self.sets / "Lesson").symlink_to("nowhere")
        folder, manifest = self.generate("你")
        self.assertEqual((folder.name, manifest["name"]), ("Lesson-2", "Lesson-2"))
        self.assertTrue((self.sets / "Lesson").is_symlink())

    def test_a_name_or_a_text_that_cannot_be_stored_is_refused_before_anything_is_built(self):
        for name, text, message in (
            ("𠀀" * 61, "你", "^The text name is too long: use fewer characters\\.$"),
            ("x" * 81, "你", "^The text name must be 80 characters or fewer\\.$"),
            ("Lesson \ud83d", "你", "broken character"),
            ("Lesson", "你\ud83d", "broken character"),
        ):
            with (
                self.subTest(name=name, text=text),
                patch.object(symbol_library, "_copy_picture") as copy,
                self.assertRaisesRegex(ValueError, message),
            ):
                self.generate(text, name)
            copy.assert_not_called()
            self.assertFalse(self.sets.exists())

    def test_the_longest_names_leave_room_for_a_number(self):
        for name in ("你" * 80, "𠀀" * 60):
            with self.subTest(name=name):
                self.assertEqual(self.generate("你", name)[0].name, name)
                self.assertEqual(self.generate("你", name)[0].name, f"{name}-2")

    def test_a_picture_outside_the_set_is_no_picture_of_it(self):
        folder, manifest = self.generate("你")
        entry = manifest["files"]["makemeahanzi"][0]
        outside = self.pictures / f"{ord('你')}-still.svg"
        beside = folder / "beside.svg"
        beside.write_bytes(b"<svg/>")
        for name in (str(outside), f"../../../pictures/{outside.name}", "../beside.svg", f"./{entry['name']}"):
            changed = {**manifest, "files": {"makemeahanzi": [{**entry, "name": name}]}}
            (folder / "manifest.json").write_text(json.dumps(changed), encoding="utf-8")
            with self.subTest(name=name):
                self.assertEqual(symbol_library.describe_study_set(folder)["characters"], [])

    def test_a_set_is_opened_by_its_place_in_the_program_wherever_that_was_started(self):
        folder, _ = self.generate("你")
        self.sets.with_name("study-sets-other").mkdir()
        elsewhere = tempfile.TemporaryDirectory()
        self.addCleanup(elsewhere.cleanup)
        (Path(elsewhere.name) / "study-sets" / "Foreign").mkdir(parents=True)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(elsewhere.name)
        with patch.object(symbol_library, "ROOT", self.sets.parent):
            self.assertEqual(symbol_library.resolve_study_set_folder("study-sets/Lesson"), folder)
            for foreign in ("pictures", "study-sets-other", "study-sets/../pictures", ".", ""):
                with self.subTest(folder=foreign), self.assertRaisesRegex(ValueError, "Only generated"):
                    symbol_library.resolve_study_set_folder(foreign)
            with self.assertRaisesRegex(ValueError, "was not found"):
                symbol_library.resolve_study_set_folder("study-sets/Foreign")

    def test_only_a_manifest_of_this_program_makes_a_set(self):
        folder, manifest = self.generate("你")
        self.assertEqual(symbol_library.read_study_set(folder), manifest)
        deep = b"[" * 30000 + b"]" * 30000
        for foreign in (b"{}", b'{"name": "x"}', b"[]", b'{"characters": [], "files": []}',
                        b'{"characters": [], "files": {"a": 1}}', b"not json", b"\xff", None,
                        b'{"characters": [1], "files": {}}', b'{"characters": [["x"]], "files": {}}',
                        b'{"characters": [], "fonts": "x", "files": {}}',
                        b'{"characters": [], "fonts": [1.5], "files": {}}',
                        b'{"characters": [], "fonts": ' + deep + b', "files": {}}',
                        b'{"characters": [], "files": {"a": [1]}}',
                        b'{"characters": [], "files": {"a": [{"character": "x"}]}}',
                        b'{"characters": [], "files": {"a": [{"character": "x", "name": 1}]}}',
                        b'{"characters": [], "files": {"a": [{"character": ' + deep + b', "name": "x"}]}}'):
            with self.subTest(manifest=foreign if foreign is None else foreign[:70]):
                path = folder / "manifest.json"
                path.unlink(missing_ok=True)
                if foreign is not None:
                    path.write_bytes(foreign)
                self.assertIsNone(symbol_library.read_study_set(folder))

    def test_a_record_of_a_set_has_a_largest_size_for_the_reader_and_the_writer(self):
        folder, manifest = self.generate("你")
        path = folder / "manifest.json"
        size = path.stat().st_size
        with patch.object(symbol_library, "MANIFEST_LIMIT", size + 5):
            path.write_bytes(path.read_bytes() + b" " * 5)
            self.assertEqual(symbol_library.read_study_set(folder), manifest)
            path.write_bytes(path.read_bytes() + b" ")
            # Not read at all: the file may be larger than the memory.
            with patch("json.loads") as loads:
                self.assertIsNone(symbol_library.read_study_set(folder))
            loads.assert_not_called()
            self.assertEqual(symbol_library.list_study_sets(), [])
        # Within the size, but more than the memory holds once it is read: no set either.
        with patch("json.loads", side_effect=MemoryError):
            self.assertIsNone(symbol_library.read_study_set(folder))
        self.assertEqual(symbol_library.read_study_set(folder), manifest)
        # What the program writes, it can read: a text that would not fit makes no set.
        before = sorted(path.name for path in self.sets.iterdir())
        with patch.object(symbol_library, "MANIFEST_LIMIT", size - 1):
            with self.assertRaisesRegex(ValueError, "The text is too long for one study set"):
                self.generate("你")
        self.assertEqual(sorted(path.name for path in self.sets.iterdir()), before)

    def test_a_manifest_that_names_paths_makes_no_set(self):
        folder = self.sets / "Lesson"
        folder.mkdir(parents=True)
        for font, is_set in (
            ("font", True), ("my.font 2", True),
            ("../x", False), ("..", False), ("/abs", False), ("a/b", False), ("a\\b", False),
            (".", False), ("", False), ("C:", False), (".. ", False),
        ):
            with self.subTest(font=font):
                manifest = {"characters": [], "files": {"other": [], font: []}}
                (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
                self.assertEqual(symbol_library.read_study_set(folder), manifest if is_set else None)

    def test_pictures_behind_a_link_do_not_belong_to_the_set(self):
        folder, _ = self.generate("你")
        outside = self.sets.with_name("outside")
        (folder / "makemeahanzi").rename(outside)
        (folder / "makemeahanzi").symlink_to(outside)
        self.assertEqual(symbol_library.describe_study_set(folder)["characters"], [])

    def test_broken_sets_do_not_hide_the_others(self):
        folder, _ = self.generate("你")
        (self.sets / "dangling").mkdir()
        (self.sets / "dangling" / "manifest.json").symlink_to(self.sets / "nowhere")
        foreign = self.sets / "foreign"
        foreign.mkdir()
        (foreign / "manifest.json").write_text('{"name": "x"}', encoding="utf-8")
        shutil.copytree(folder, self.sets / "bad-\udcff")
        for number in ("NaN", "Infinity"):
            # Python reads and writes them, but the page could not read an answer with one.
            shutil.copytree(folder, self.sets / number)
            manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
            manifest["fonts"] = [float(number)]
            (self.sets / number / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        # Values inside each other, deeper than can be written again.
        for depth in (1000, 30000, 200000):
            shutil.copytree(folder, self.sets / f"deep-{depth}")
            manifest["fonts"] = "DEEP"
            written = json.dumps(manifest).replace('"DEEP"', "[" * depth + "]" * depth)
            (self.sets / f"deep-{depth}" / "manifest.json").write_text(written, encoding="utf-8")
        self.assertEqual(symbol_library.list_study_sets(), [symbol_library.describe_study_set(folder)])

    def test_unfinished_sets_are_discarded_and_finished_ones_stay(self):
        symbol_library.discard_unfinished_sets()
        self.generate("你")
        (self.sets / ".building-abc" / "makemeahanzi").mkdir(parents=True)
        (self.sets / ".building-abc.lock").write_bytes(b"")
        # Killed before the folder was made or after the finished set got its name.
        (self.sets / ".building-def.lock").write_bytes(b"")
        symbol_library.discard_unfinished_sets()
        symbol_library.discard_unfinished_sets()
        self.assertEqual([path.name for path in self.sets.iterdir()], ["Lesson"])

    @unittest.skipIf(file_lock.fcntl is None, "the system has no flock")
    def test_set_that_another_program_is_building_is_not_discarded(self):
        picture = self.sets / ".building-abc" / "makemeahanzi" / "001.svg"
        picture.parent.mkdir(parents=True)
        picture.write_bytes(b"<svg/>")
        with open(self.sets / ".building-abc.lock", "wb") as other_program:
            file_lock.fcntl.flock(other_program, file_lock.fcntl.LOCK_EX)
            symbol_library.discard_unfinished_sets()
            self.assertTrue(picture.exists())

        # Where the system has no locks, nobody can tell whether the other program is alive.
        refused = OSError(errno.ENOLCK, "No locks available")
        with patch("file_lock.fcntl.flock", side_effect=refused):
            symbol_library.discard_unfinished_sets()
        self.assertTrue(picture.exists())

        symbol_library.discard_unfinished_sets()
        self.assertEqual(list(self.sets.iterdir()), [])

    def test_builder_holds_the_lock_until_the_set_has_its_name(self):
        steps = []

        def during(step):
            def run(*args):
                symbol_library.discard_unfinished_sets()
                steps.append(step.__name__)
                return step(*args)
            return run

        with (
            patch("symbol_library._copy_picture", during(symbol_library._copy_picture)),
            patch("symbol_library.publish_set_folder", during(symbol_library.publish_set_folder)),
        ):
            folder, _ = self.generate("你")
        self.assertEqual(steps, ["_copy_picture", "publish_set_folder"])
        self.assertTrue((folder / "makemeahanzi" / "001-你-U+04F60.svg").is_file())
        self.assertEqual([path.name for path in self.sets.iterdir()], ["Lesson"])

    def test_set_gets_its_name_only_when_its_files_are_on_the_disk(self):
        steps = []
        fsync, rename = os.fsync, os.rename

        def flush(descriptor):
            fsync(descriptor)
            steps.append(os.fstat(descriptor).st_ino)

        def publish(source, target):
            rename(source, target)
            steps.append("rename")

        with patch("os.fsync", side_effect=flush), patch("os.rename", side_effect=publish):
            folder, _ = self.generate("你")
        named = steps.index("rename")
        for path in (folder, *folder.rglob("*")):
            with self.subTest(path=path.name):
                self.assertIn(path.stat().st_ino, steps[:named])
        self.assertEqual(steps[named + 1:], [self.sets.stat().st_ino])

    def test_set_that_cannot_be_flushed_leaves_nothing_behind(self):
        fsync = os.fsync
        # A picture, the folder of the font, the manifest, the folder of the set, all the sets.
        for failing in range(5):
            answers = [fsync] * 5
            answers[failing] = Mock(side_effect=OSError(errno.EIO, "Input/output error"))
            answers = iter(answers)
            with (
                self.subTest(failing=failing),
                patch("os.fsync", side_effect=lambda descriptor: next(answers)(descriptor)),
                self.assertRaisesRegex(OSError, "Input/output error"),
            ):
                self.generate("你")
            self.assertEqual(list(self.sets.iterdir()), [])

    def test_sets_behind_a_link_are_opened_by_either_path(self):
        target = self.sets.with_name("elsewhere")
        target.mkdir()
        self.sets.symlink_to(target)
        folder, _ = self.generate("你")
        listed = symbol_library.list_study_sets()[0]["folder"]
        for path in (listed, str(folder.resolve())):
            with self.subTest(path=path):
                self.assertEqual(str(symbol_library.resolve_study_set_folder(path)), path)

    def test_radical_signs_become_characters_and_dropped_signs_are_reported(self):
        _, manifest = symbol_library.generate_study_set("Radicals", "\u2f00\u2f08 你 \u2e80\u3021", ["makemeahanzi"])
        self.assertEqual(manifest["characters"], ["一", "人", "你"])
        self.assertEqual(manifest["dropped"], ["\u2e80", "\u3021"])
        with self.assertRaisesRegex(ValueError, "Not supported: \u3021"):
            self.generate("\u3021")

    def test_the_page_counts_the_characters_the_server_takes(self):
        script = (Path(__file__).resolve().parents[1] / "generate.js").read_text(encoding="utf-8")
        body = re.search(r"const chineseCharacter = /\[(.*?)\]/u;", script).group(1)
        code = r"\\u(?:\{([0-9A-F]+)\}|([0-9A-F]{4}))"
        ranges = []
        for part in re.finditer(f"{code}(?:-{code})?", body):
            first, last = part.group(1) or part.group(2), part.group(3) or part.group(4)
            ranges.append((int(first, 16), int(last or first, 16)))
        self.assertEqual(tuple(ranges), symbol_library.CHINESE_RANGES)
        self.assertIn('normalize("NFKC")', script)

    def test_set_that_takes_the_name_just_before_the_rename_is_not_touched(self):
        rename = os.rename

        def taken_first(source, target):
            if Path(target).name == "Lesson" and not Path(target).exists():
                Path(target).mkdir()
                (Path(target) / "theirs").write_bytes(b"of another server")
            rename(source, target)

        with patch("os.rename", side_effect=taken_first):
            folder, manifest = self.generate("你")
        self.assertEqual((folder.name, manifest["name"]), ("Lesson-2", "Lesson-2"))
        self.assertEqual([path.name for path in (self.sets / "Lesson").iterdir()], ["theirs"])

    def test_one_unfinished_set_that_cannot_be_removed_does_not_stop_the_others(self):
        for name in (".building-aaa", ".building-bbb"):
            (self.sets / name).mkdir(parents=True)
        rmtree = shutil.rmtree

        def refuse_the_first(path, *args, **kwargs):
            if Path(path).name == ".building-aaa":
                raise PermissionError("Permission denied")
            rmtree(path, *args, **kwargs)

        with patch("shutil.rmtree", side_effect=refuse_the_first):
            symbol_library.discard_unfinished_sets()
        self.assertEqual([path.name for path in self.sets.iterdir()], [".building-aaa"])

    def test_characters_that_are_no_list_make_no_set(self):
        folder, _ = self.generate("你")
        (folder / "manifest.json").write_text('{"characters": "ni", "files": {}}', encoding="utf-8")
        self.assertIsNone(symbol_library.read_study_set(folder))

    def test_manifest_with_a_byte_order_mark_is_read(self):
        folder, manifest = self.generate("你")
        path = folder / "manifest.json"
        path.write_bytes(b"\xef\xbb\xbf" + path.read_bytes())
        self.assertEqual(symbol_library.read_study_set(folder), manifest)

    def test_only_json_of_the_standard_makes_a_set(self):
        folder, _ = self.generate("你")
        path = folder / "manifest.json"
        written = path.read_bytes()
        for value, is_set in (
            (b"1", True), (b"NaN", False), (b"Infinity", False), (b"-Infinity", False), (b'"\xff"', False),
            (b'"NaN"', True), (b"nan", False), (b"1e999", True), (b'"\\ud800"', True),
            (b'"\xc0\x80"', False), (b'"\xed\xa0\x80"', False),
        ):
            with self.subTest(value=value):
                path.write_bytes(written.replace(b"{", b'{"note": [' + value + b"], ", 1))
                self.assertEqual(symbol_library.read_study_set(folder) is not None, is_set)
        empty = b'{"characters": [], "files": {}}'
        for content, is_set in (
            (b"\xef\xbb\xbf" * 2 + empty, False), (empty.decode().encode("utf-16"), False),
            (empty + b"\xe4\xba", False), (b"", False),
            (b'{"characters": [], "files": {"a\\n": []}}', True), (b'{"characters": [], "files": {". .": []}}', False),
        ):
            with self.subTest(content=content):
                path.write_bytes(content)
                self.assertEqual(symbol_library.read_study_set(folder) is not None, is_set)

    def test_an_integer_of_any_length_is_a_number(self):
        folder, _ = self.generate("你")
        path = folder / "manifest.json"
        written = path.read_bytes()
        for sign in (b"", b"-"):
            with self.subTest(sign=sign):
                path.write_bytes(written.replace(b"{", b'{"note": ' + sign + b"1" * 5000 + b", ", 1))
                self.assertIsNotNone(symbol_library.read_study_set(folder))

    def test_a_record_of_more_than_a_hundred_levels_is_no_set(self):
        folder, _ = self.generate("你")
        path = folder / "manifest.json"
        written = path.read_bytes()
        # The record itself is the first level.
        for levels, is_set in ((100, True), (101, False), (100_000, False)):
            lists = levels - 1
            objects = lists // 2
            for value in (
                b"[" * lists + b"]" * lists,
                b'{"a": [' * objects + b"[" * (lists % 2) + b"]" * (lists % 2) + b"]}" * objects,
            ):
                with self.subTest(levels=levels, value=value[:8]):
                    path.write_bytes(written.replace(b"{", b'{"note": ' + value + b", ", 1))
                    self.assertEqual(symbol_library.read_study_set(folder) is not None, is_set)

    def test_a_file_that_is_no_svg_counts_as_missing(self):
        (self.pictures / f"{ord('好')}-still.svg").write_bytes(b"<html><body>404</body></html>")
        _, manifest = self.generate("你好")
        self.assertEqual(manifest["missing"], {"makemeahanzi": ["好"]})

    def test_all_pictures_of_a_set_have_one_date(self):
        (self.pictures / f"{ord('好')}-still.svg").write_bytes(b"<svg/>")
        with patch("symbol_library.time.time", side_effect=count(1_000_000, 100)):
            folder, _ = self.generate("你好")
        dates = {path.stat().st_mtime for path in (folder / "makemeahanzi").iterdir()}
        self.assertEqual(len(dates), 1)

    def test_newest_set_is_listed_first(self):
        for name, made_at in (("b-old", 1000), ("a-new", 3000), ("c-middle", 2000)):
            folder, _ = self.generate("你", name)
            os.utime(folder / "manifest.json", (made_at, made_at))
        names = [entry["name"] for entry in symbol_library.list_study_sets()]
        self.assertEqual(names, ["a-new", "c-middle", "b-old"])

    def test_copied_set_is_listed_under_the_name_of_its_folder(self):
        folder, _ = self.generate("你")
        shutil.copytree(folder, self.sets / "Copy")
        names = sorted(entry["name"] for entry in symbol_library.list_study_sets())
        self.assertEqual(names, ["Copy", "Lesson"])

    def test_cropped_symbol_stays_in_the_set(self):
        folder, manifest = self.generate("你")
        picture = folder / "makemeahanzi" / manifest["files"]["makemeahanzi"][0]["name"]
        picture.rename(picture.with_suffix(".png"))
        self.assertEqual(symbol_library.describe_study_set(folder)["characters"], ["你"])

    def test_a_deleted_picture_takes_only_its_character_from_the_set(self):
        (self.pictures / f"{ord('好')}-still.svg").write_bytes(b"<svg/>")
        folder, manifest = self.generate("你好")
        (folder / "makemeahanzi" / manifest["files"]["makemeahanzi"][1]["name"]).unlink()
        self.assertEqual([entry["characters"] for entry in symbol_library.list_study_sets()], [["你"]])

    @unittest.skipIf(getattr(os, "geteuid", lambda: 0)() == 0, "no folder is closed to this user")
    def test_a_set_with_a_closed_font_folder_is_left_out_and_not_shown_as_empty(self):
        self.generate("你", "Open")
        folder, manifest = self.generate("你", "Closed")
        # A second font with the same pictures.
        shutil.copytree(folder / "makemeahanzi", folder / "second")
        manifest["files"]["second"] = manifest["files"]["makemeahanzi"]
        (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        for fonts in (["makemeahanzi", "second"], ["makemeahanzi"], ["second"]):
            closed = [folder / font for font in fonts]
            for path in closed:
                self.addCleanup(path.chmod, 0o700)
                path.chmod(0)
            with self.subTest(closed=fonts):
                reason = f"No permission to look into the folder {closed[0]}"
                with self.assertRaisesRegex(ValueError, re.escape(reason)):
                    symbol_library.describe_study_set(folder)
                with patch("symbol_library.say") as say:
                    listed = [entry["name"] for entry in symbol_library.list_study_sets()]
                self.assertEqual(listed, ["Open"])
                self.assertIn(reason, say.call_args.args[0])
            for path in closed:
                path.chmod(0o700)
        self.assertEqual(symbol_library.describe_study_set(folder)["characters"], ["你"])

    @unittest.skipIf(getattr(os, "geteuid", lambda: 0)() == 0, "no folder is closed to this user")
    def test_a_font_folder_is_closed_when_its_entries_cannot_be_reached(self):
        folder, _ = self.generate("你")
        font = folder / "makemeahanzi"
        self.addCleanup(font.chmod, 0o700)
        font.chmod(0o400)  # the names can be listed, the entries not reached
        with self.assertRaisesRegex(ValueError, "No permission"):
            symbol_library.describe_study_set(folder)
        font.chmod(0o100)  # the other way round
        self.assertEqual(symbol_library.describe_study_set(folder)["characters"], ["你"])

    def test_a_picture_name_that_leads_nowhere_does_not_stop_the_list(self):
        folder, manifest = self.generate("你")
        for name, listed in (("a\0.svg", [[]]), ("a" * 300, [[]]), ("..", [[]]), ("/", [[]])):
            manifest["files"]["makemeahanzi"][0]["name"] = name
            (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with self.subTest(name=name), patch("symbol_library.say"):
                self.assertEqual([entry["characters"] for entry in symbol_library.list_study_sets()], listed)

    def test_name_that_begins_with_a_dot_does_not_make_a_hidden_set(self):
        folder, _ = self.generate("你", ".building-notes")
        symbol_library.discard_unfinished_sets()
        self.assertTrue(folder.is_dir())
        self.assertEqual([entry["name"] for entry in symbol_library.list_study_sets()], ["building-notes"])


class PlaceholderTests(unittest.TestCase):
    def test_the_placeholder_of_a_font_is_no_picture_of_the_character(self):
        class Mask(bytes):
            size = (1, 2)

        class Font:
            def getmask(self, character):
                return Mask(b"\1\2" if character == "一" else b"\3\3")

        with patch.dict(symbol_library._missing_glyphs, clear=True):
            found = [symbol_library._font_has_glyph("fake", Font(), character) for character in "一二"]
            with patch.object(symbol_library, "_open_font", return_value=Font()) as opened:
                lacking = [symbol_library._font_lacks(("fake", b""), Path("font.ttf"), character) for character in "一二"]
        self.assertEqual(found, [True, False])
        self.assertEqual(lacking, [False, True])
        opened.assert_called_with(("fake", b""), Path("font.ttf"))


class CharacterRecordTests(unittest.TestCase):
    def test_each_file_gives_the_record_of_exactly_the_asked_character(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(symbol_library._indexes, clear=True):
            for name, order in (("graphics.txt", "一二三"), ("dictionary.txt", "三二一")):
                path = Path(directory) / name
                lines = [json.dumps({"character": item, "file": name}) for item in order]
                path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            for name in ("graphics.txt", "dictionary.txt"):
                for character in "一二三":
                    with self.subTest(file=name, character=character):
                        record = symbol_library.read_character_record(Path(directory) / name, character)
                        self.assertEqual(record, {"character": character, "file": name})

    def test_a_file_that_was_replaced_is_read_anew_and_an_unchanged_one_is_not(self):
        def write(target, records):
            lines = [json.dumps({"character": item, "note": note}) for item, note in records]
            target.write_text("\n".join(lines) + "\n", encoding="utf-8")

        with tempfile.TemporaryDirectory() as directory, patch.dict(symbol_library._indexes, clear=True):
            path = Path(directory) / "graphics.txt"
            write(path, [("一", "old"), ("二", "old")])
            with patch.object(
                symbol_library, "_build_line_index", wraps=symbol_library._build_line_index
            ) as build:
                for character in "一二三":
                    symbol_library.read_character_record(path, character)
                self.assertEqual(build.call_count, 1)
                newer = Path(directory) / "newer.txt"
                write(newer, [("三", "a longer line than before"), ("二", "new")])
                os.replace(newer, path)
                notes = {
                    character: (symbol_library.read_character_record(path, character) or {}).get("note")
                    for character in "一二三"
                }
                self.assertEqual(notes, {"一": None, "二": "new", "三": "a longer line than before"})
                self.assertEqual(build.call_count, 2)

    def check_other_records_of_the_same_size_and_date(self, put):
        def write(target, characters):
            lines = [json.dumps({"character": item}) for item in characters]
            target.write_text("\n".join(lines) + "\n", encoding="utf-8")
            os.utime(target, (1_700_000_000, 1_700_000_000))

        with tempfile.TemporaryDirectory() as directory, patch.dict(symbol_library._indexes, clear=True):
            path = Path(directory) / "graphics.txt"
            write(path, "一二")
            before = path.stat()
            self.assertEqual(symbol_library.read_character_record(path, "一"), {"character": "一"})
            put(path, lambda target: write(target, "二一"))
            after = path.stat()
            self.assertEqual((after.st_size, after.st_mtime_ns), (before.st_size, before.st_mtime_ns))
            self.assertEqual(symbol_library.read_character_record(path, "一"), {"character": "一"})

    def test_a_file_replaced_by_one_of_the_same_size_and_date_is_read_anew(self):
        def replace(path, write):
            newer = path.with_name("newer.txt")
            write(newer)
            os.replace(newer, path)

        self.check_other_records_of_the_same_size_and_date(replace)

    @unittest.skipIf(os.name == "nt", "the system tells no time of the last change there")
    def test_a_file_written_over_with_the_same_size_and_date_is_read_anew(self):
        def write_over(path, write):
            # Past one tick of the clock that the time of a change is taken from.
            time.sleep(0.05)
            write(path)

        self.check_other_records_of_the_same_size_and_date(write_over)


def png_part(kind, data):
    return len(data).to_bytes(4, "big") + kind + data + zlib.crc32(kind + data).to_bytes(4, "big")


def sfnt(tables=(b"x" * 100, b"y" * 100), start=b"\x00\x01\x00\x00", at=0):
    """A font file as far as its table of contents goes; at is where it lies in its file."""
    offset = at + 12 + 16 * len(tables)
    records = b""
    for table in tables:
        records += b"glyf" + bytes(4) + offset.to_bytes(4, "big") + len(table).to_bytes(4, "big")
        offset += len(table)
    return start + len(tables).to_bytes(2, "big") + bytes(6) + records + b"".join(tables)


def collection(fonts=2):
    data = b""
    offsets = []
    for _ in range(fonts):
        offsets.append(12 + 4 * fonts + len(data))
        data += sfnt(at=offsets[-1])
    header = b"ttcf\x00\x01\x00\x00" + fonts.to_bytes(4, "big")
    return header + b"".join(offset.to_bytes(4, "big") for offset in offsets) + data


class FontSourceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        folder = Path(directory.name)
        self.font = folder / "font.ttf"
        self.good = folder / "good.ttf"
        self.good.write_bytes(sfnt())
        self.pictures = folder / "pictures"
        self.pictures.mkdir()
        self.sets = folder / "study-sets"
        picture = folder / "picture.c.png"
        picture.write_bytes(b"picture")
        sources = {
            "font": {"label": "Cut font", "kind": "font", "path": self.font},
            "good": {"label": "Good font", "kind": "font", "path": self.good},
            "svg": {"label": "Strokes", "kind": "svg", "path": self.pictures},
        }
        for patcher in (
            patch.object(symbol_library, "STUDY_SETS", self.sets),
            patch.object(symbol_library, "FONT_SOURCES", sources),
            patch.object(symbol_library, "_render_font_png", return_value=picture),
            patch.dict(symbol_library._checked_fonts, clear=True),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def refusal(self, data):
        self.font.write_bytes(data)
        symbol_library._checked_fonts.clear()
        with self.assertRaises(ValueError) as caught:
            symbol_library._check_source("font")
        message = str(caught.exception)
        self.assertIn("Cut font", message)
        self.assertIn(str(self.font), message)
        return message

    def test_a_whole_font_and_a_whole_collection_pass(self):
        for data in (sfnt(), sfnt(start=b"OTTO"), collection()):
            self.font.write_bytes(data)
            symbol_library._checked_fonts.clear()
            symbol_library._check_source("font")

    def test_a_file_cut_short_is_not_whole(self):
        data = sfnt()
        for length in (0, 2, 10, 20, len(data) // 2, len(data) * 9 // 10, len(data) - 1):
            with self.subTest(length=length):
                self.assertIn("is not whole", self.refusal(data[:length]))
        data = collection()
        for length in (6, 14, len(data) // 2, len(data) - 1):
            with self.subTest(collection=length):
                self.assertIn("is not whole", self.refusal(data[:length]))

    def test_another_file_is_not_a_font(self):
        self.assertIn("is not a font", self.refusal(b"version https://git-lfs.github.com/spec/v1\n"))

    def test_an_unchanged_font_is_read_once(self):
        self.font.write_bytes(sfnt())
        text = "".join(chr(0x4E00 + offset) for offset in range(20))
        read = symbol_library._find_font_damage
        with patch.object(symbol_library, "_find_font_damage", side_effect=read) as reader:
            for _ in range(2):
                symbol_library.generate_study_set("Lesson", text, ["font"])
            self.assertEqual(reader.call_count, 1)
            self.font.write_bytes(sfnt()[:-1])
            with self.assertRaisesRegex(ValueError, "is not whole"):
                symbol_library.generate_study_set("Lesson", text, ["font"])
            self.assertEqual(reader.call_count, 2)

    def test_a_cut_font_refuses_the_set_before_anything_is_built(self):
        self.font.write_bytes(sfnt()[:100])
        with self.assertRaisesRegex(ValueError, "Cut font is not whole"):
            symbol_library.generate_study_set("Lesson", "一", ["good", "font"])
        self.assertFalse(self.sets.exists())

    def test_a_folder_without_one_picture_of_strokes_is_missing(self):
        (self.pictures / ".DS_Store").write_bytes(b"")
        (self.pictures / "notes.txt").write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "pictures of Strokes are missing"):
            symbol_library._check_source("svg")
        (self.pictures / "19968-still.svg").write_bytes(b"<svg/>")
        symbol_library._check_source("svg")

    def test_an_empty_folder_of_pictures_is_missing(self):
        with self.assertRaisesRegex(ValueError, "pictures of Strokes are missing"):
            symbol_library.generate_study_set("Lesson", "一", ["svg"])
        self.assertFalse(self.sets.exists())

    @unittest.skipUnless(importlib.util.find_spec("PIL"), "Pillow is not installed")
    def test_a_font_that_cannot_be_parsed_is_named(self):
        self.font.write_bytes(b"not a font")
        with self.assertRaisesRegex(ValueError, "Cut font cannot be read: .*font.ttf .*unknown file format"):
            symbol_library._draw_symbol(("font", b""), self.font, "一")


class SetNameTests(unittest.TestCase):
    def test_a_name_of_a_windows_device_gets_a_mark(self):
        devices = ["NUL", "con", "Prn", "AUX", "COM1", "com9", "LPT1", "LPT9", "COM¹", "lpt²", "LPT³",
                   "CONIN$", "conout$", "NUL.x", "nul .txt", "CON.a.b"]
        for name in devices:
            with self.subTest(name=name):
                self.assertEqual(symbol_library.safe_set_name(name), f"_{name}")

    def test_names_that_only_look_like_devices_stay(self):
        for name in ("NULL", "COM10", "COM0", "LPT", "console", "x.NUL", "NUL-2", "a CON"):
            with self.subTest(name=name):
                self.assertEqual(symbol_library.safe_set_name(name), name)

    def test_the_length_is_that_of_the_final_name(self):
        self.assertEqual(len(symbol_library.safe_set_name("NUL." + "x" * 75)), 80)
        with self.assertRaisesRegex(ValueError, "80 characters"):
            symbol_library.safe_set_name("NUL." + "x" * 76)


class StrokePictureTests(unittest.TestCase):
    def test_an_empty_or_cut_off_picture_of_strokes_counts_as_missing(self):
        with tempfile.TemporaryDirectory() as directory:
            pictures = Path(directory)
            whole = "<svg><style>\n</style><path/></svg>\n"
            (pictures / f"{ord('一')}-still.svg").write_text(whole, encoding="utf-8")
            (pictures / f"{ord('二')}-still.svg").write_bytes(b"")
            (pictures / f"{ord('三')}-still.svg").write_text(whole[:20], encoding="utf-8")
            sources = {"makemeahanzi": {"label": "Strokes", "kind": "svg", "path": pictures}}

            with patch.object(symbol_library, "FONT_SOURCES", sources):
                found = [symbol_library._source_for("makemeahanzi", character) for character in "一二三四"]

            self.assertEqual(found, [pictures / f"{ord('一')}-still.svg", None, None, None])


class SymbolCacheTests(unittest.TestCase):
    header = png_part(b"IHDR", bytes((0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0)))
    png = b"\x89PNG\r\n\x1a\n" + header + png_part(b"IDAT", zlib.compress(b"\0\0")) + png_part(b"IEND", b"")

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.font = font = Path(directory.name) / "font.ttf"
        font.write_bytes(sfnt())
        self.folder = Path(directory.name) / "cache" / "font"
        self.folder.mkdir(parents=True)
        self.picture = self.folder / "U+04F60.c.png"
        self.leftover = self.folder / f".U+04F60.c.png.{'0' * 32}.tmp"
        self.draw = Mock()
        self.draw.return_value.save = lambda target, *_args, **_options: target.write(self.png)
        for patcher in (
            patch.object(symbol_library, "SYMBOL_CACHE", self.folder.parent),
            patch.dict(symbol_library.FONT_SOURCES, {"font": {"label": "Font", "kind": "font", "path": font}}),
            patch.object(symbol_library, "_draw_symbol", self.draw),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def render(self):
        return symbol_library._render_font_png("font", "你")

    def names(self):
        # Without the record of the font, which every used cache has.
        return sorted(path.name for path in self.folder.iterdir() if path.name != ".drawn-from")

    def test_only_a_complete_picture_is_taken_from_the_cache(self):
        with_a_hole = self.png[:45] + bytes(4) + self.png[49:]
        for damaged in (None, b"", b"not a picture", self.png[:8], self.png[:-12], self.png[:-1], with_a_hole):
            with self.subTest(damaged=damaged):
                self.picture.unlink(missing_ok=True)
                if damaged is not None:
                    self.picture.write_bytes(damaged)
                self.draw.reset_mock()
                for _ in range(2):
                    self.assertEqual(self.render(), self.picture)
                self.draw.assert_called_once()
                self.assertEqual(self.picture.read_bytes(), self.png)
                self.assertEqual(self.names(), [self.picture.name])

    def test_picture_is_flushed_before_it_gets_its_name(self):
        fsync = os.fsync
        flushed = []

        def flush_to_disk(descriptor):
            # What the system has of the file by now: bytes still held by Python are not in it.
            status = os.fstat(descriptor)
            flushed.append((status.st_ino, status.st_size))
            fsync(descriptor)

        steps = Mock()
        steps.fsync.side_effect, steps.replace.side_effect = flush_to_disk, os.replace
        with patch("os.fsync", steps.fsync), patch("os.replace", steps.replace):
            self.render()
        # The record of the font, then the picture.
        self.assertEqual([call[0] for call in steps.mock_calls], ["fsync", "replace"] * 2)
        written = [(self.folder / ".drawn-from").stat(), self.picture.stat()]
        self.assertEqual(flushed, [(status.st_ino, status.st_size) for status in written])

        self.picture.unlink()
        with patch("os.fsync", side_effect=OSError(errno.ENOSPC, "No space left")):
            with self.assertRaisesRegex(OSError, "No space left"):
                self.render()
        self.assertEqual(self.names(), [])

    @unittest.skipIf(os.name == "nt", "such rights are different on Windows")
    def test_a_font_without_a_cache_folder_that_cannot_be_made_still_tells_what_it_lacks(self):
        if os.geteuid() == 0:
            self.skipTest("everything is writable for root")
        self.folder.rmdir()
        self.folder.parent.chmod(0o500)
        self.addCleanup(self.folder.parent.chmod, 0o700)
        with patch.object(symbol_library, "_font_lacks", return_value=True):
            self.assertIsNone(self.render())
        with patch.object(symbol_library, "_font_lacks", return_value=False):
            with self.assertRaises(PermissionError):
                self.render()
        self.draw.assert_not_called()

    def test_next_picture_removes_what_a_killed_server_left(self):
        self.leftover.write_bytes(b"half a picture")
        (self.folder / ".mine.tmp").write_bytes(b"not made here")
        self.render()
        self.assertEqual(self.names(), [".mine.tmp", self.picture.name])

    @unittest.skipIf(file_lock.fcntl is None, "the system has no flock")
    def test_picture_that_another_program_is_writing_is_not_removed(self):
        self.leftover.write_bytes(b"being written")
        render = Thread(target=self.render)
        with open(self.folder / ".render-lock", "wb") as other_program:
            file_lock.fcntl.flock(other_program, file_lock.fcntl.LOCK_EX)
            render.start()
            render.join(0.3)
            self.assertTrue(render.is_alive())
            self.assertTrue(self.leftover.exists())
        render.join(5)
        self.assertEqual(self.names(), [self.picture.name])

        # Where the system has no locks, nobody can tell whether the other program is alive.
        self.leftover.write_bytes(b"being written")
        self.picture.unlink()
        with patch("file_lock.fcntl.flock", side_effect=OSError(errno.ENOLCK, "No locks available")):
            self.render()
        self.assertTrue(self.leftover.exists())
        self.assertEqual(self.picture.read_bytes(), self.png)

    def test_a_picture_edited_in_a_set_stays_as_it_was_in_the_cache(self):
        with patch.object(symbol_library, "STUDY_SETS", self.folder.parent.with_name("study-sets")):
            folder, manifest = symbol_library.generate_study_set("Lesson", "你", ["font"])
        with open(folder / "font" / manifest["files"]["font"][0]["name"], "r+b") as picture:
            picture.write(b"edited")
        self.assertEqual(self.picture.read_bytes(), self.png)

    def test_a_replaced_font_empties_its_own_cache_only(self):
        other = self.folder.parent / "other"
        for name, path in (("another size", b"newer font"), ("another time", None)):
            with self.subTest(name):
                self.render()
                former_layout = self.folder / "U+04E00.png"
                former_layout.write_bytes(self.png)
                gone = self.folder / "U+04E8C.c.png"
                gone.write_bytes(self.png)
                other.mkdir(exist_ok=True)
                (other / gone.name).write_bytes(self.png)
                if path is None:
                    status = self.font.stat()
                    os.utime(self.font, ns=(status.st_atime_ns, status.st_mtime_ns + 1))
                else:
                    self.font.write_bytes(path)
                self.draw.reset_mock()
                self.assertEqual(self.render(), self.picture)
                self.draw.assert_called_once()
                self.assertEqual(self.names(), [self.picture.name])
                self.assertEqual([path.name for path in other.iterdir()], [gone.name])

    def test_a_cache_without_the_record_of_its_font_is_kept(self):
        self.picture.write_bytes(self.png)
        self.assertEqual(self.render(), self.picture)
        self.draw.assert_not_called()
        self.assertTrue((self.folder / ".drawn-from").is_file())

    def test_an_unchanged_font_rewrites_nothing(self):
        self.render()
        files = [self.picture, self.folder / ".drawn-from"]
        for path in files:
            os.utime(path, (1, 1))
        self.render()
        self.assertEqual([path.stat().st_mtime for path in files], [1, 1])
        self.draw.assert_called_once()

    def test_a_replaced_font_gets_a_new_sample_of_a_missing_character(self):
        class Mask(bytes):
            size = (1, 2)

        class Font:
            def __init__(self, path, _size):
                self.placeholder = Path(path).read_bytes()

            def getmask(self, character):
                return Mask(self.placeholder if character in "\uffff二" else b"\1\2")

        def draw(source_key, font_path, character):
            found = symbol_library._font_has_glyph(source_key, Font(font_path, 0), character)
            return self.draw.return_value if found else None

        self.draw.side_effect = draw
        with patch.dict(symbol_library._missing_glyphs, clear=True):
            for placeholder in (b"\3\3", b"\4\4\4"):
                self.font.write_bytes(placeholder)
                self.assertIsNone(symbol_library._render_font_png("font", "二"))

    def test_a_picture_that_is_there_is_taken_without_a_lock_a_write_or_a_listing(self):
        self.render()
        refused = AssertionError("not for a picture that is there")
        with (
            patch.object(symbol_library, "hold", side_effect=refused),
            patch.object(symbol_library, "_write_whole", side_effect=refused),
            patch.object(Path, "iterdir", side_effect=refused),
            patch("os.scandir", side_effect=refused),
            patch("os.listdir", side_effect=refused),
        ):
            self.assertEqual(self.render(), self.picture)
        self.draw.assert_called_once()

    def test_a_missing_picture_removes_leftovers_of_pictures_and_of_the_record(self):
        self.render()
        self.picture.unlink()
        self.leftover.write_bytes(b"half a picture")
        (self.folder / f".drawn-from.{'0' * 32}.tmp").write_bytes(b"half a record")
        self.render()
        self.assertEqual(
            sorted(path.name for path in self.folder.iterdir()), [".drawn-from", self.picture.name]
        )

    def test_another_way_of_drawing_empties_the_cache_with_and_without_a_record(self):
        other = self.folder / "U+04E8C.c.png"
        for recorded in (True, False):
            with self.subTest(recorded=recorded):
                self.render()
                other.write_bytes(self.png)
                if not recorded:
                    (self.folder / ".drawn-from").unlink()
                self.draw.reset_mock()
                with patch.object(symbol_library, "_DRAWING", symbol_library._DRAWING + 1 + recorded):
                    self.render()
                self.draw.assert_called_once()
                self.assertEqual(self.names(), [self.picture.name])
                (self.folder / ".drawn-from").unlink()

    @unittest.skipIf(os.name == "nt", "such rights are different on Windows")
    def test_a_record_that_cannot_be_read_is_that_of_another_source(self):
        if os.geteuid() == 0:
            self.skipTest("nothing is unreadable for root")
        self.render()
        (self.folder / ".drawn-from").chmod(0)
        self.draw.reset_mock()
        self.render()
        self.draw.assert_called_once()
        self.assertTrue((self.folder / ".drawn-from").read_bytes())

    @unittest.skipIf(os.name == "nt", "such rights are different on Windows")
    def test_a_cache_that_cannot_be_written_gives_the_pictures_it_has(self):
        if os.geteuid() == 0:
            self.skipTest("everything is writable for root")
        record = self.folder / ".drawn-from"
        sets = self.folder.parent.with_name("study-sets")
        for recorded in (False, True):
            with self.subTest(recorded=recorded):
                self.render()
                if not recorded:
                    record.unlink()
                self.folder.chmod(0o500)
                self.addCleanup(self.folder.chmod, 0o700)
                with (
                    patch.object(symbol_library, "STUDY_SETS", sets),
                    patch.object(symbol_library, "_read_only_caches", set()),
                    # The font of the test has every character but this one.
                    patch.object(symbol_library, "_font_lacks", lambda _key, _path, character: character == "龘"),
                    patch("sys.stderr") as log,
                ):
                    folder, manifest = symbol_library.generate_study_set("Lesson", "你", ["font"])
                    self.render()
                    self.assertEqual(len(manifest["files"]["font"]), 1)
                    said = "".join(call.args[0] for call in log.write.call_args_list)
                    self.assertEqual(said.count("cannot be written"), 0 if recorded else 1)
                    # A character that the font lacks needs no picture: the set is made without it.
                    folder, manifest = symbol_library.generate_study_set("Lesson", "你龘", ["font"])
                    self.assertEqual(len(manifest["files"]["font"]), 1)
                    self.assertEqual(manifest["missing"], {"font": ["龘"]})
                    with self.assertRaises(PermissionError):
                        symbol_library.generate_study_set("Lesson", "好", ["font"])
                    with patch.object(symbol_library, "_DRAWING", symbol_library._DRAWING + 1):
                        with self.assertRaises(PermissionError):
                            self.render()
                self.folder.chmod(0o700)


if __name__ == "__main__":
    unittest.main()
