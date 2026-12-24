import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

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


if __name__ == "__main__":
    unittest.main()
