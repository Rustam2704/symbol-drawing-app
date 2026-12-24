import sys
import unittest
from unittest.mock import Mock, patch

import native_file_dialogs
import portal_file_dialog


class NativeFileDialogTests(unittest.TestCase):
    @patch("native_file_dialogs._create_dialog_root")
    def test_dialog_root_is_destroyed_after_selection(self, create_root):
        root = create_root.return_value
        dialog = Mock(return_value="selected.png")

        selected = native_file_dialogs._show_dialog(
            dialog,
            initial_dir="images",
            dialog_x=20,
            dialog_y=30,
            title="Choose",
        )

        self.assertEqual(selected, "selected.png")
        dialog.assert_called_once_with(parent=root, initialdir="images", title="Choose")
        root.destroy.assert_called_once_with()

    @patch("native_file_dialogs._create_dialog_root")
    def test_dialog_root_is_destroyed_after_failure(self, create_root):
        root = create_root.return_value
        dialog = Mock(side_effect=RuntimeError("dialog failed"))

        with self.assertRaisesRegex(RuntimeError, "dialog failed"):
            native_file_dialogs._show_dialog(
                dialog,
                initial_dir="images",
                dialog_x=20,
                dialog_y=30,
            )

        root.destroy.assert_called_once_with()

    @patch("native_file_dialogs._uses_portal", return_value=True)
    @patch("portal_file_dialog.choose_path", return_value="/images/symbol.png")
    def test_linux_uses_the_dialog_of_the_desktop(self, choose_path, _uses_portal):
        self.assertEqual(native_file_dialogs.select_image_or_pdf("/images", 20, 30), "/images/symbol.png")
        choose_path.assert_called_once_with(title="Choose image or PDF", initial_dir="/images")

        native_file_dialogs.select_image_folder("/images", 20, 30)
        choose_path.assert_called_with(title="Select image folder", initial_dir="/images", directory=True)

    @patch("native_file_dialogs._uses_portal", return_value=True)
    @patch("portal_file_dialog.choose_path")
    def test_second_dialog_is_refused_until_the_first_one_closes(self, choose_path, _uses_portal):
        choose_path.side_effect = lambda **_: native_file_dialogs.select_image_folder("/images", 20, 30)
        with self.assertRaisesRegex(RuntimeError, "already open"):
            native_file_dialogs.select_image_or_pdf("/images", 20, 30)

        choose_path.side_effect = None
        choose_path.return_value = "/images"
        self.assertEqual(native_file_dialogs.select_image_folder("/images", 20, 30), "/images")

    def test_missing_system_package_is_named(self):
        with patch.dict(sys.modules, {"gi": None, "gi.repository": None}):
            with self.assertRaisesRegex(RuntimeError, "python-gobject"):
                portal_file_dialog.choose_path(title="Choose", initial_dir="/images")


if __name__ == "__main__":
    unittest.main()
