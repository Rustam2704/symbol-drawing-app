import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import symbol_library
from folder_entries import FILE, GONE, OTHER, examine_entry
from server_library import list_library_items


@unittest.skipIf(os.name == "nt" or os.geteuid() == 0, "nothing is refused here")
class FolderThatCannotBeEnteredTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def folder(self, path, *files):
        path = self.root / path
        path.mkdir(parents=True)
        for name in files:
            (path / name).write_bytes(b"<svg/>")
        return path

    def chmod(self, path, mode):
        path.chmod(mode)
        # Cleanups run backwards: the right comes back before the folder is removed.
        self.addCleanup(path.chmod, 0o700)

    def study_set(self, path, *fonts):
        folder = self.folder(path)
        for font in fonts:
            self.folder(folder / font, f"{font}.svg")
        manifest = {"characters": [], "files": {font: [] for font in fonts}}
        (folder / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        return folder

    def names(self, folder):
        return [item["name"] for item in list_library_items(folder)]

    def test_what_a_name_stands_for(self):
        folder = self.folder("plain", "a.svg")
        (folder / "broken").symlink_to(folder / "nothing")
        self.assertEqual(examine_entry(folder / "a.svg"), FILE)
        self.assertEqual(examine_entry(folder / "broken"), OTHER)
        self.assertEqual(examine_entry(folder / "nothing"), GONE)
        self.assertEqual(examine_entry(folder / "a.svg" / "below"), GONE)

    def test_a_folder_that_can_only_be_listed_is_not_an_empty_one(self):
        folder = self.folder("pictures", "a.svg", "b.svg")
        self.chmod(folder, 0o644)
        with self.assertRaisesRegex(ValueError, f"No permission to look into the folder {folder}"):
            list_library_items(folder)
        folder.chmod(0o755)
        self.assertEqual(self.names(folder), ["a.svg", "b.svg"])

    def test_a_link_into_a_closed_folder_concerns_that_one_entry(self):
        closed = self.folder("closed", "a.svg")
        folder = self.folder("pictures", "b.svg")
        (folder / "a.svg").symlink_to(closed / "a.svg")
        self.chmod(closed, 0)
        self.assertEqual(self.names(folder), ["b.svg"])

    def test_a_single_entry_that_refuses_to_be_looked_at_does_not_hide_the_others(self):
        # Some file systems refuse single entries of a folder that can be entered.
        folder = self.folder("pictures", "a.svg", "b.svg", "c.svg")
        lstat = os.lstat

        def refusing(path, *args, **kwargs):
            if os.path.basename(path) == "b.svg":
                raise PermissionError(13, "Permission denied")
            return lstat(path, *args, **kwargs)

        with patch("folder_entries.os.lstat", side_effect=refusing), patch("pathlib.Path.is_file", lambda path: path.name != "b.svg" and os.path.isfile(path)):
            self.assertEqual(examine_entry(folder / "b.svg"), OTHER)
            self.assertEqual(self.names(folder), ["a.svg", "c.svg"])

    def test_a_set_fails_only_when_no_font_of_it_can_be_read(self):
        for mode in (0, 0o644):
            with self.subTest(mode=oct(mode)):
                folder = self.study_set(f"set-{mode}", "one", "two")
                self.chmod(folder / "one", mode)
                with patch("sys.stderr"):
                    self.assertEqual(self.names(folder), ["two.svg"])
                    self.chmod(folder / "two", mode)
                    with self.assertRaisesRegex(ValueError, f"No font folder of the set {folder} "):
                        list_library_items(folder)

    def test_sets_folder_that_cannot_be_entered_is_not_a_list_without_sets(self):
        sets = self.folder("study-sets")
        self.study_set(sets / "open", "one")
        closed = self.study_set(sets / "closed", "one")
        with patch.object(symbol_library, "STUDY_SETS", sets), patch("sys.stderr"):
            self.chmod(closed, 0)
            self.assertEqual([entry["name"] for entry in symbol_library.list_study_sets()], ["open"])
            with self.assertRaisesRegex(ValueError, "No permission"):
                symbol_library.read_study_set(closed)
            self.chmod(sets, 0o644)
            with self.assertRaisesRegex(ValueError, f"No permission to look into the folder {sets}"):
                symbol_library.list_study_sets()


if __name__ == "__main__":
    unittest.main()
