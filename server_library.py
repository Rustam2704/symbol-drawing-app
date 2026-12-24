import base64
import mimetypes
import os
import re
import shutil
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4


ROOT = Path(__file__).resolve().parent
IMAGES_DIR = ROOT / "images"
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".ico", ".avif", ".gif", ".svg"}
LIBRARY_EXTENSIONS = IMAGE_EXTENSIONS | {".pdf"}
ARCHIVE_FOLDER = "crop-originals-signs-app"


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
    file_path = Path(raw_path).expanduser().resolve()
    if not file_path.is_file():
        raise ValueError("Selected file was not found.")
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
    is_study_set = (folder / "manifest.json").is_file()
    items = []
    for path in sorted(
        folder.rglob("*") if is_study_set else folder.iterdir(),
        key=lambda entry: str(entry).casefold(),
    ):
        if path.suffix.lower() not in LIBRARY_EXTENSIONS or path.parent.name == ARCHIVE_FOLDER:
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


def archive_original(folder, image_path):
    """Copy the picture under a name that never replaces an earlier copy."""
    archive_dir = folder / ARCHIVE_FOLDER
    archive_dir.mkdir(parents=True, exist_ok=True)
    while True:
        archived_path = get_available_path(archive_dir, image_path.name)
        try:
            with image_path.open("rb") as source, archived_path.open("xb") as target:
                shutil.copyfileobj(source, target)
        except FileExistsError:
            continue
        except OSError:
            archived_path.unlink(missing_ok=True)
            raise
        shutil.copystat(image_path, archived_path)
        return archived_path


def save_cropped_image(folder, image_path, cropped_mime, cropped_bytes, expected_version=None):
    if expected_version and file_version(image_path) != expected_version:
        raise ValueError(
            "The picture was changed by another program after it was opened. "
            "Press Refresh, open it again and repeat the crop."
        )

    output_path = image_path
    if image_path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"} or (
        cropped_mime == "image/png" and image_path.suffix.lower() != ".png"
    ):
        output_path = get_available_path(folder, f"{image_path.stem}.png")

    original_stat = image_path.stat()
    temporary_path = output_path.with_name(f".{output_path.name}.{uuid4().hex}.tmp")
    try:
        # The new picture is complete on disk before anything old is copied or replaced.
        temporary_path.write_bytes(cropped_bytes)
        # The date of the file is the date the symbol was added; a crop does not change it.
        os.utime(temporary_path, ns=(original_stat.st_atime_ns, original_stat.st_mtime_ns))
        archived_path = archive_original(folder, image_path)
        os.replace(temporary_path, output_path)
    finally:
        temporary_path.unlink(missing_ok=True)

    if output_path != image_path:
        try:
            image_path.unlink()
        except OSError:
            # In use by another program. The crop is saved; the caller sees the old file is left.
            pass
    return output_path, archived_path
