"""File and folder dialogs of the operating system, opened for the page.

Linux uses the desktop portal (the same dialog every other program of the desktop shows),
Windows and macOS use Tk. A backend is imported only when a dialog is really opened, so
the server itself never depends on either of them.
"""

import sys
from threading import Lock

# One dialog at a time: a second request must not open a second window behind the first.
_dialog_lock = Lock()

IMAGE_PATTERNS = "*.png *.jpg *.jpeg *.webp *.ico *.avif *.gif *.svg"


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


def select_image_folder(initial_dir, dialog_x, dialog_y):
    title = "Select image folder"

    def show():
        if _uses_portal():
            from portal_file_dialog import choose_path

            return choose_path(title=title, initial_dir=initial_dir, directory=True)
        from tkinter import filedialog

        return _show_dialog(
            filedialog.askdirectory,
            initial_dir=initial_dir,
            dialog_x=dialog_x,
            dialog_y=dialog_y,
            title=title,
        )

    return _open(show)


def select_image_or_pdf(initial_dir, dialog_x, dialog_y):
    title = "Choose image or PDF"

    def show():
        if _uses_portal():
            from portal_file_dialog import choose_path

            return choose_path(title=title, initial_dir=initial_dir)
        from tkinter import filedialog

        return _show_dialog(
            filedialog.askopenfilename,
            initial_dir=initial_dir,
            dialog_x=dialog_x,
            dialog_y=dialog_y,
            title=title,
            filetypes=[
                ("Images and PDF", f"{IMAGE_PATTERNS} *.pdf"),
                ("Images", IMAGE_PATTERNS),
                ("PDF", "*.pdf"),
            ],
        )

    return _open(show)
