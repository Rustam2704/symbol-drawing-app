import ast
import socket
import subprocess
import sys
import unittest
from fnmatch import fnmatchcase
from pathlib import Path
from unittest.mock import Mock, patch

import native_file_dialogs
import portal_file_dialog
from server_library import IMAGE_EXTENSIONS, LIBRARY_EXTENSIONS

try:
    from gi.repository import Gio, GLib
except ImportError:
    Gio = GLib = None

PROGRAM = Path(__file__).resolve().parents[1]


class ProgramImportTests(unittest.TestCase):
    def test_the_portal_dialog_is_loaded_together_with_the_dialogs(self):
        # A process of its own: this one has imported both already.
        script = "import native_file_dialogs, sys; print('portal_file_dialog' in sys.modules)"
        output = subprocess.run(
            [sys.executable, "-B", "-c", script],
            cwd=PROGRAM,
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        ).stdout
        self.assertEqual(output.strip(), "True")

    def test_an_abandoned_dialog_is_one_class_under_both_names(self):
        self.assertIs(native_file_dialogs.DialogAbandoned, portal_file_dialog.DialogAbandoned)

    def test_no_module_of_the_program_is_imported_inside_a_function(self):
        sources = sorted(PROGRAM.glob("*.py"))
        own = {path.stem for path in sources}
        late = []
        for path in sources:
            for function in ast.walk(ast.parse(path.read_bytes())):
                if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue
                for node in ast.walk(function):
                    if isinstance(node, ast.Import):
                        names = [alias.name for alias in node.names]
                    elif isinstance(node, ast.ImportFrom):
                        names = [node.module or "."]
                    else:
                        continue
                    late += [
                        f"{path.name}:{node.lineno} {name}"
                        for name in names
                        if name == "." or name.split(".")[0] in own
                    ]
        self.assertEqual(late, [])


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
        client = Mock()
        self.assertEqual(
            native_file_dialogs.select_image_or_pdf("/images", 20, 30, client=client),
            "/images/symbol.png",
        )
        choose_path.assert_called_once_with(
            title="Choose image or PDF", initial_dir="/images", client=client
        )

        native_file_dialogs.select_image_folder("/images", 20, 30, client=client)
        choose_path.assert_called_with(
            title="Select image folder", initial_dir="/images", directory=True, client=client
        )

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

    def test_dialog_offers_exactly_what_the_server_accepts(self):
        accepted = {
            "Images and PDF": LIBRARY_EXTENSIONS,
            "Images": IMAGE_EXTENSIONS,
            "PDF": {".pdf"},
        }
        offered = {
            label: [pattern for _, pattern in patterns]
            for label, patterns in portal_file_dialog._FILTERS
        }
        self.assertEqual(offered.keys(), accepted.keys())
        for label, patterns in offered.items():
            for extension in LIBRARY_EXTENSIONS | {".jfif", ".jpe", ".txt"}:
                for name in (f"a{extension}", f"A{extension.upper()}"):
                    with self.subTest(label=label, name=name):
                        self.assertEqual(
                            any(fnmatchcase(name, pattern) for pattern in patterns),
                            extension in accepted[label],
                        )

    @patch("native_file_dialogs._create_dialog_root")
    @patch("native_file_dialogs._uses_portal", return_value=False)
    def test_the_dialog_of_tk_offers_the_same_kinds_in_the_same_order(self, _uses_portal, _create_dialog_root):
        tkinter = Mock()
        with patch.dict(sys.modules, {"tkinter": tkinter}):
            native_file_dialogs.select_image_or_pdf("/images", 20, 30)
        offered = tkinter.filedialog.askopenfilename.call_args.kwargs["filetypes"]
        self.assertEqual(
            [(label, set(patterns.split())) for label, patterns in offered],
            [
                ("Images and PDF", {f"*{extension}" for extension in LIBRARY_EXTENSIONS}),
                ("Images", {f"*{extension}" for extension in IMAGE_EXTENSIONS}),
                ("PDF", {"*.pdf"}),
            ],
        )
        self.assertEqual([label for label, _ in offered], [label for label, _ in portal_file_dialog._FILTERS])


class FakeBus:
    """The desktop's side of the dialog: on_open plays what happens while it is shown."""

    def __init__(self, on_open, close_error=None):
        self.on_open = on_open
        self.close_error = close_error
        self.calls = []

    def get_unique_name(self):
        return ":1.5"

    def signal_subscribe(self, *args):
        self.request_path = args[3]
        self.on_response = args[-1]
        return 1

    def signal_unsubscribe(self, _subscription):
        self.on_response = None

    def call_sync(self, _name, path, _interface, method, *_rest):
        self.calls.append((method, path))
        if method == "OpenFile":
            self.on_open(self)
        elif self.close_error:
            raise self.close_error

    def answer(self, uri):
        """The answer arrives as an event in the loop of the thread that waits for it."""
        results = {"uris": GLib.Variant("as", [uri])}

        def deliver(*_):
            self.on_response(None, "", "", "", "", GLib.Variant("(ua{sv})", (0, results)))
            return False

        source = GLib.idle_source_new()
        source.set_callback(deliver)
        source.attach(GLib.MainContext.get_thread_default())


@unittest.skipUnless(GLib, "needs python-gobject")
class PortalDialogTests(unittest.TestCase):
    def setUp(self):
        self.client, self.page = socket.socketpair()
        self.addCleanup(self.client.close)
        self.addCleanup(self.page.close)
        for patcher in (
            patch("native_file_dialogs._uses_portal", return_value=True),
            patch.object(Gio, "bus_watch_name_on_connection", return_value=1),
            patch.object(Gio, "bus_unwatch_name"),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def select(self, bus):
        with patch.object(Gio, "bus_get_sync", return_value=bus):
            return native_file_dialogs.select_image_or_pdf("/images", 20, 30, client=self.client)

    def test_dialog_closes_together_with_its_page(self):
        bus = FakeBus(lambda _bus: self.page.close())
        with self.assertRaises(native_file_dialogs.DialogAbandoned):
            self.select(bus)
        self.assertEqual([method for method, _ in bus.calls], ["OpenFile", "Close"])
        self.assertEqual(bus.calls[1][1], bus.request_path)
        self.assertFalse(native_file_dialogs._dialog_lock.locked())

    def test_dialog_of_a_page_that_stays_returns_the_choice(self):
        def on_open(bus):
            # More bytes from the page are not its farewell.
            self.page.sendall(b"\r\n")
            bus.answer("file:///images/%E4%B8%80.png")

        bus = FakeBus(on_open)
        self.assertEqual(self.select(bus), "/images/一.png")
        self.assertEqual([method for method, _ in bus.calls], ["OpenFile"])

    def test_dialog_that_cannot_be_closed_is_named(self):
        bus = FakeBus(lambda _bus: self.page.close(), close_error=GLib.Error("no such request"))
        with self.assertRaisesRegex(native_file_dialogs.DialogAbandoned, "no such request"):
            self.select(bus)
        self.assertFalse(native_file_dialogs._dialog_lock.locked())


if __name__ == "__main__":
    unittest.main()
