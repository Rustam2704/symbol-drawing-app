import base64
import mimetypes
import os
import re
import shutil
from io import BytesIO
from pathlib import Path
from threading import Lock
from urllib.parse import quote
from uuid import uuid4

from symbol_library import read_study_set


ROOT = Path(__file__).resolve().parent
IMAGES_DIR = ROOT / "images"
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".ico", ".avif", ".gif", ".svg"}
LIBRARY_EXTENSIONS = IMAGE_EXTENSIONS | {".pdf"}
ARCHIVE_FOLDER = "crop-originals-signs-app"

# One crop at a time: it checks, chooses names and replaces files as a single action.
_crop_lock = Lock()
_temporary_name = re.compile(r"\.crop-[0-9a-f]{32}\.tmp")


def resolve_folder(raw_folder=""):
    if raw_folder:
        folder = Path(raw_folder).expanduser()
        if folder.drive and not folder.root:
            # "D:" means the current folder of that drive, not its top.
            folder = Path(f"{folder.drive}{os.sep}")
        folder = folder.resolve() if folder.is_absolute() else (ROOT / folder).resolve()
    else:
        folder = IMAGES_DIR.resolve()
    if not folder.exists() or not folder.is_dir():
        raise ValueError("Folder was not found.")
    return folder


def resolve_named_file(folder, name):
    if not name or name in {".", ".."} or name != Path(name).name:
        raise ValueError("Invalid file name.")
    # The entry itself, not the target of a link: a crop belongs to the name the user sees.
    file_path = folder.resolve() / name
    if not file_path.is_file():
        raise ValueError("File was not found.")
    return file_path


def resolve_selected_library_file(raw_path):
    chosen = Path(raw_path).expanduser()
    file_path = resolve_named_file(chosen.parent, chosen.name)
    if file_path.suffix.lower() not in LIBRARY_EXTENSIONS:
        raise ValueError("Selected file type is not supported.")
    return file_path


def file_version(path):
    """Changes whenever the bytes under this name may have changed, even if the date is kept."""
    stat = path.stat()
    return f"{stat.st_mtime_ns:x}-{stat.st_size:x}-{stat.st_ino:x}"


def file_url(folder, name):
    return f"/api/file?dir={quote(str(folder))}&name={quote(name)}"


def make_item(path):
    folder = path.parent.resolve()
    stat = path.stat()
    mime_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    return {
        "name": path.name,
        "folder": str(folder),
        "url": file_url(folder, path.name),
        "type": "pdf" if path.suffix.lower() == ".pdf" else "image",
        "mime": mime_type,
        "mtime": stat.st_mtime,
        "ctime": stat.st_ctime,
        "size": stat.st_size,
        "version": file_version(path),
    }


def list_library_items(folder):
    study_set = read_study_set(folder)
    if study_set is None:
        folders = [folder]
    else:
        # A generated set keeps its pictures in a folder for every font; one may be deleted.
        folders = [path for path in (folder / font for font in study_set["files"]) if path.is_dir()]

    items = []
    for path in sorted(
        (entry for source in folders for entry in source.iterdir()),
        key=lambda entry: str(entry).casefold(),
    ):
        if path.suffix.lower() not in LIBRARY_EXTENSIONS:
            continue
        try:
            if path.is_file():
                items.append(make_item(path))
        except (OSError, UnicodeEncodeError):
            # One unreadable entry or a name that is not valid text must not hide the others.
            continue
    return items


def decode_image_data_url(data_url):
    match = re.fullmatch(r"data:(image/[^;]+);base64,(.+)", data_url, re.DOTALL)
    if not match:
        raise ValueError("Invalid cropped image data.")
    try:
        content = base64.b64decode(match.group(2), validate=True)
    except (ValueError, base64.binascii.Error) as error:
        raise ValueError("Invalid cropped image data.") from error
    if not content:
        raise ValueError("Cropped image is empty.")
    return match.group(1).lower(), content


def get_available_path(folder, file_name):
    preferred_path = folder / file_name
    if not os.path.lexists(preferred_path):
        return preferred_path

    source = Path(file_name)
    revision = 2
    while True:
        candidate = folder / f"{source.stem}.{revision}{source.suffix}"
        if not os.path.lexists(candidate):
            return candidate
        revision += 1


def write_like(path, content, picture):
    """Write a complete new file with the date and the rights of the picture."""
    # Readable by nobody else until it has the rights of the picture.
    with open(path, "xb", opener=lambda name, flags: os.open(name, flags, 0o600)) as target:
        shutil.copyfileobj(content, target)
    # The date of the file is the date the symbol was added; a crop does not change it.
    shutil.copystat(picture, path)


def move_to_free_name(source, folder, file_name):
    """Give a finished file a name that nobody has; an existing file is never replaced."""
    while True:
        path = get_available_path(folder, file_name)
        try:
            # Taken by an empty file first: unlike a hard link, every file system can do this.
            path.open("xb").close()
        except FileExistsError:
            continue
        try:
            os.replace(source, path)
        except BaseException:
            path.unlink(missing_ok=True)
            raise
        return path


def discard_unfinished_crops(archive_dir):
    """Remove what a server killed in the middle of a crop has left behind."""
    for path in archive_dir.iterdir():
        if _temporary_name.fullmatch(path.name):
            path.unlink(missing_ok=True)


def save_cropped_image(folder, image_path, cropped_mime, cropped_bytes, expected_version=None):
    """Keep the original in the archive folder and put the cropped picture in its place.

    A crop that fails leaves the folder as it was.
    """
    with _crop_lock:
        if not image_path.is_file() or (
            expected_version and file_version(image_path) != expected_version
        ):
            raise ValueError(
                "The picture was changed by another program after it was opened. "
                "Press Refresh, open it again and repeat the crop."
            )

        archive_dir = folder / ARCHIVE_FOLDER
        archive_is_new = not archive_dir.exists()
        archive_dir.mkdir(exist_ok=True)
        discard_unfinished_crops(archive_dir)

        new_picture, original_copy = (
            archive_dir / f".crop-{uuid4().hex}.tmp" for _ in range(2)
        )
        created = [new_picture, original_copy]
        try:
            # Both files are complete on disk before anything the user knows is touched.
            write_like(new_picture, BytesIO(cropped_bytes), image_path)
            with image_path.open("rb") as original:
                write_like(original_copy, original, image_path)

            archived_path = move_to_free_name(original_copy, archive_dir, image_path.name)
            created.append(archived_path)
            if image_path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"} or (
                cropped_mime == "image/png" and image_path.suffix.lower() != ".png"
            ):
                output_path = move_to_free_name(new_picture, folder, f"{image_path.stem}.png")
            else:
                output_path = image_path
                os.replace(new_picture, output_path)
        except BaseException:
            for path in created:
                path.unlink(missing_ok=True)
            if archive_is_new and not any(archive_dir.iterdir()):
                archive_dir.rmdir()
            raise

        if output_path != image_path:
            try:
                image_path.unlink()
            except OSError:
                # In use by another program. The crop is saved; the caller sees the old file is left.
                pass
        return output_path, archived_path
