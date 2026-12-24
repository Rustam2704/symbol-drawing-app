"""File and folder dialogs of the operating system, opened for the page.

Linux uses the desktop portal (the same dialog every other program of the desktop shows),
Windows and macOS use Tk. The system libraries behind them (gi, tkinter) are imported only
when a dialog is really opened, so the server itself never depends on either of them. The
modules of the program are all imported at the start: a running server must not meet a file
that was changed on disk after it was started.
"""

import sys
from threading import Lock

import portal_file_dialog
from server_library import IMAGE_EXTENSIONS, LIBRARY_EXTENSIONS

# One dialog at a time: a second request must not open a second window behind the first.
_dialog_lock = Lock()

DialogAbandoned = portal_file_dialog.DialogAbandoned


def _patterns(extensions):
    return " ".join(f"*{extension}" for extension in sorted(extensions))


def _create_dialog_root(dialog_x, dialog_y):
    import tkinter as tk

    root = tk.Tk()
    root.geometry(f"1x1+{dialog_x}+{dialog_y}")
    root.attributes("-topmost", True)
    root.attributes("-alpha", 0.01)
    root.update_idletasks()
    root.lift()
    root.focus_force()
    return root


def _show_dialog(dialog, *, initial_dir, dialog_x, dialog_y, **options):
    root = _create_dialog_root(dialog_x, dialog_y)
    try:
        return dialog(parent=root, initialdir=initial_dir, **options)
    finally:
        root.destroy()


def _uses_portal():
    return sys.platform not in {"win32", "darwin"}


def _open(show):
    if not _dialog_lock.acquire(blocking=False):
        raise RuntimeError("A file dialog is already open.")
    try:
        return show()
    finally:
        _dialog_lock.release()


def select_image_folder(initial_dir, dialog_x, dialog_y, client=None):
    """Return the chosen folder; "client" is the socket of the page that asks for it.

    Only the portal dialog closes together with its page. A Tk dialog has no loop of ours
    to listen in, so there the user closes the window.
    """
    title = "Select image folder"

    def show():
        if _uses_portal():
            return portal_file_dialog.choose_path(
                title=title, initial_dir=initial_dir, directory=True, client=client
            )
        from tkinter import filedialog

        return _show_dialog(
            filedialog.askdirectory,
            initial_dir=initial_dir,
            dialog_x=dialog_x,
            dialog_y=dialog_y,
            title=title,
        )

    return _open(show)


def select_image_or_pdf(initial_dir, dialog_x, dialog_y, client=None):
    """Return the chosen file; "client" as in select_image_folder."""
    title = "Choose image or PDF"

    def show():
        if _uses_portal():
            return portal_file_dialog.choose_path(title=title, initial_dir=initial_dir, client=client)
        from tkinter import filedialog

        return _show_dialog(
            filedialog.askopenfilename,
            initial_dir=initial_dir,
            dialog_x=dialog_x,
            dialog_y=dialog_y,
            title=title,
            filetypes=[
                ("Images and PDF", _patterns(LIBRARY_EXTENSIONS)),
                ("Images", _patterns(IMAGE_EXTENSIONS)),
                ("PDF", _patterns(LIBRARY_EXTENSIONS - IMAGE_EXTENSIONS)),
            ],
        )

    return _open(show)
