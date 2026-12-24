import errno
import json
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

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
        sources = {"makemeahanzi": {"label": "Test pictures", "kind": "svg", "path": pictures}}
        for patcher in (
            patch.object(symbol_library, "STUDY_SETS", self.sets),
            patch.dict(symbol_library.FONT_SOURCES, sources),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def generate(self, text):
        return symbol_library.generate_study_set("Lesson", text, ["makemeahanzi"])

    def test_set_of_the_same_name_gets_a_number(self):
        first, _ = self.generate("你好, 你")
        second, manifest = self.generate("你")
        self.assertEqual((first.name, second.name), ("Lesson", "Lesson-2"))
        self.assertEqual(manifest["name"], "Lesson-2")
        self.assertEqual(sorted(path.name for path in self.sets.iterdir()), ["Lesson", "Lesson-2"])
        self.assertEqual((first / "makemeahanzi" / "001-你-U+04F60.svg").read_bytes(), b"<svg/>")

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
        for foreign in (neighbour, self.sets / ".." / "pictures", ""):
            with self.subTest(folder=foreign), self.assertRaisesRegex(ValueError, "Only generated"):
                symbol_library.resolve_study_set_folder(str(foreign))

    def test_only_a_manifest_of_this_program_makes_a_set(self):
        folder, manifest = self.generate("你")
        self.assertEqual(symbol_library.read_study_set(folder), manifest)
        for foreign in (b"{}", b'{"name": "x"}', b"[]", b'{"characters": [], "files": []}',
                        b'{"characters": [], "files": {"a": 1}}', b"not json", b"\xff", None):
            with self.subTest(manifest=foreign):
                path = folder / "manifest.json"
                path.unlink(missing_ok=True)
                if foreign is not None:
                    path.write_bytes(foreign)
                self.assertIsNone(symbol_library.read_study_set(folder))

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


if __name__ == "__main__":
    unittest.main()
