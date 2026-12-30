import base64
import errno
import os
import re
import shutil
import stat
from contextlib import suppress
from io import BytesIO
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

from file_lock import hold
from folder_entries import GONE, examine_entry
from program_log import say
from symbol_library import flush_folder, read_study_set, set_font_folders


ROOT = Path(__file__).resolve().parent
IMAGES_DIR = ROOT / "images"
# What a browser is told about each kind of file a list may hold. Fixed here for two reasons: a file
# name is not an address (`mimetypes.guess_type` reads "trad: 龍 #2.svg" as one and finds no type), and
# Windows takes its types from the registry, where other programs change them.
FILE_TYPES = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/vnd.microsoft.icon",
    ".avif": "image/avif",
    ".gif": "image/gif",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
}
LIBRARY_EXTENSIONS = set(FILE_TYPES)
IMAGE_EXTENSIONS = LIBRARY_EXTENSIONS - {".pdf"}
ARCHIVE_FOLDER = "crop-originals-signs-app"

# In the archive folder. One crop at a time for each archive, whatever program makes it: a crop
# checks, chooses names and replaces files as a single action.
CROP_LOCK = ".crop-lock"

# Unfinished files of a crop, each in the folder and so on the disk of its final name. The two
# names differ because an archive may be opened as a folder of pictures itself: what lies there
# under the first name belongs to the lock in it, under the second to the lock one level deeper.
_original_copy_name = re.compile(r"\.crop-[0-9a-f]{32}\.tmp")
_new_picture_name = re.compile(r"\.cropped-[0-9a-f]{32}\.tmp")

# What systems answer where files cannot have a second name (EINVAL: Windows).
_NO_HARD_LINKS = {
    errno.EPERM, errno.EACCES, errno.EOPNOTSUPP, errno.ENOTSUP, errno.ENOSYS, errno.EINVAL, errno.EXDEV,
}

_PICTURE_CHANGED = (
    "The picture was changed by another program after it was opened. "
    "Press Refresh, open it again and repeat the crop."
)


def refuse_unreadable_name(path):
    """Refuse a path that is not valid text: no address and no answer to the page can carry it."""
    for part in path.parts:
        try:
            part.encode("utf-8")
        except UnicodeEncodeError:
            shown = part.encode("utf-8", "replace").decode("utf-8")
            raise ValueError(
                f"The name \"{shown}\" cannot be read as text: it was probably unpacked from an old "
                "archive. Rename this file or folder and open it again."
            ) from None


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
    refuse_unreadable_name(folder)
    return folder


def folder_name(folder):
    """Return the name of a folder: the only thing the page keeps of it and sends back.

    A folder inside the program is named by its path from there, so the name means the same in
    another copy of the program and after the program was moved; any other folder by its full path.
    `resolve_folder` takes both. Where the folder lies today is a separate answer, `folderPath`,
    and is only shown.

    The page's records of earlier versions hold full paths instead. Two things are left as they are.
    In a second copy of the program such a path still leads to the first one: nothing tells it from
    a folder the user has chosen, and the path field shows it. And an earlier version of the program
    does not know a picture by the new name until it is opened again; the strokes stay.
    """
    return folder_place(folder)[0]


def folder_place(folder):
    """Return the name of a folder and where it lies today, the full path."""
    folder = folder.resolve()
    program = ROOT.resolve()
    if not folder.is_relative_to(program):
        return str(folder), str(folder)
    name = folder.relative_to(program).as_posix()
    # `resolve_folder` reads "~" at the beginning as a home folder.
    return (str(folder) if name.startswith("~") else name), str(folder)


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
    if not real_library_file(file_path):
        raise ValueError("Selected file type is not supported.")
    refuse_unreadable_name(file_path)
    return file_path


def kind_of(path):
    """Return "image" or "pdf", as the ending of the name says; "" for every other file."""
    ending = path.suffix.lower()
    if ending in IMAGE_EXTENSIONS:
        return "image"
    return "pdf" if ending in LIBRARY_EXTENSIONS else ""


def real_place(path):
    """Return where a path leads, every link followed to its end; None if that cannot be told.

    Nothing may be there, or the links may go in a ring. Or the full way is longer than the system
    takes in one piece: it still opens the file by the short path, link after link, so a way that
    was followed only in part must never pass for the place of the file.
    """
    try:
        return Path(os.path.realpath(path, strict=True))
    except OSError:
        return None


def real_library_file(path):
    """Return the file that a name in a folder stands for; None if it is no picture or PDF.

    A link must lead to a file of the kind that its own name says, not only be called like one:
    the page is told the kind by that name. Whoever may write into a folder can put a link there,
    and the server reads with the rights of its user, not with theirs.
    """
    kind = kind_of(path)
    if not kind:
        return None
    if not path.is_symlink():
        return path
    real = real_place(path)
    return real if real and kind_of(real) == kind else None


def open_library_file(path):
    """Open a picture or PDF for reading: what a page is sent, and what a crop keeps as the original."""
    real = real_library_file(path)
    if not real:
        raise ValueError("Only pictures and PDF files are served.")
    # A link that has taken the place of the file since then is not followed.
    no_link = getattr(os, "O_NOFOLLOW", 0)
    return open(real, "rb", opener=lambda name, flags: os.open(name, flags | no_link))


def version_of(status):
    """The version in the answer of a stat call, for a name or for an open file."""
    return f"{status.st_mtime_ns:x}-{status.st_size:x}-{status.st_ino:x}"


def file_version(path):
    """Changes whenever the bytes under this name may have changed, even if the date is kept."""
    return version_of(path.stat())


def file_url(named, name):
    """Return the address of a file; `named` is the name of its folder, as `folder_name` gives it."""
    return f"/api/file?dir={quote(named)}&name={quote(name)}"


def type_of(name):
    return FILE_TYPES.get(Path(name).suffix.lower(), "application/octet-stream")


def make_item(path, place=None):
    """Describe a file; `place` is what `folder_place` says of its folder, where the caller knows it."""
    named, folder_path = place or folder_place(path.parent)
    stat = path.stat()
    return {
        "name": path.name,
        "folder": named,
        "folderPath": folder_path,
        "url": file_url(named, path.name),
        "type": kind_of(path),
        "mime": type_of(path.name),
        "mtime": stat.st_mtime,
        "ctime": stat.st_ctime,
        "size": stat.st_size,
        "version": file_version(path),
    }


# How often the names are read while entries keep disappearing from under the list. The list is
# read without the lock of the crops: taking it makes the lock file, and reading a folder must
# change nothing in it. One crop is over before the second reading; where names still disappear in
# the last one, another program is at work in the folder, and no reading would be the last word.
_LIST_READINGS = 5


def list_library_items(folder):
    """Return the items of the folder as it was at one moment.

    An entry that is gone when it is looked at proves that the names are out of date: a crop may
    have given the picture another name meanwhile. Then the names are read again.
    """
    for _ in range(_LIST_READINGS):
        items, is_outdated = _read_library_items(folder)
        if not is_outdated:
            break
    return items


def _is_gone(path):
    """Whether nothing has this name any more; a broken link or an unreadable entry still has it.

    ValueError when the folder cannot be entered: then none of its pictures can be seen.
    """
    return examine_entry(path) == GONE


def _read_library_items(folder):
    """Return the items by one reading of the names, and whether a name disappeared since."""
    study_set = read_study_set(folder)
    if study_set is None:
        found, is_outdated = _read_folder_items(folder)
    else:
        found, is_outdated = _read_set_items(folder, study_set)
    found.sort(key=lambda pair: str(pair[0]).casefold())
    return [item for _, item in found], is_outdated


def _read_set_items(folder, study_set):
    """Do what _read_folder_items does for a generated set, which has a folder for every font."""
    found = []
    is_outdated = False
    has_read_a_font = False
    refusals = []
    for font, font_folder in set_font_folders(folder, study_set).items():
        if font == ARCHIVE_FOLDER:
            # The originals kept from crops are never pictures of a set.
            continue
        try:
            pictures, has_lost_a_name = _read_folder_items(font_folder)
        except (OSError, ValueError) as error:
            # One font that cannot be read must not hide the others.
            say(f"The pictures in {font_folder} are left out of the list: {error}")
            refusals.append(error)
            continue
        has_read_a_font = True
        found.extend(pictures)
        is_outdated = is_outdated or has_lost_a_name
    if refusals and not has_read_a_font:
        # With every font left out, an empty list would say that the set has no pictures.
        raise ValueError(f"No font folder of the set {folder} can be read: {refusals[0]}")
    return found, is_outdated


def _read_folder_items(folder):
    """Return (path, item) for the pictures in the folder, and whether a name disappeared."""
    found = []
    is_outdated = False
    # One for all: every entry lies in this folder.
    place = None
    for path in folder.iterdir():
        if not kind_of(path):
            continue
        try:
            if real_library_file(path) and path.is_file():
                place = place or folder_place(folder)
                found.append((path, make_item(path, place)))
                continue
        except (OSError, UnicodeEncodeError):
            # One unreadable entry or a name that is not valid text must not hide the others.
            pass
        is_outdated = is_outdated or _is_gone(path)
    return found, is_outdated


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


def _name_limit(folder):
    try:
        return os.pathconf(folder, "PC_NAME_MAX")
    except (AttributeError, OSError, ValueError):
        return 255


# FAT and NTFS count a name in units of UTF-16, whatever number of bytes the system reports for them.
_NAME_UNITS = 255


def _fits(name, limit):
    units = len(name.encode("utf-16-le", "surrogatepass")) // 2
    return len(os.fsencode(name)) <= limit and units <= _NAME_UNITS


def get_available_path(folder, file_name):
    preferred_path = folder / file_name
    if not os.path.lexists(preferred_path):
        return preferred_path

    source = Path(file_name)
    limit = _name_limit(folder)
    revision = 2
    while True:
        ending = f".{revision}{source.suffix}"
        # A name at the limit of the file system leaves no room for the number: the stem gives way.
        stem = source.stem
        while stem and not _fits(f"{stem}{ending}", limit):
            stem = stem[:-1]
        candidate = folder / f"{stem}{ending}"
        if not os.path.lexists(candidate):
            return candidate
        revision += 1


def write_like(path, content, picture):
    """Write a complete new file with the date and the rights of the picture.

    On return its bytes are on the disk itself, not only in the memory of the system. Its name
    is not: whoever gives it the final one flushes the folder. A power cut before that can cost
    the date and the rights, never the bytes.
    """
    # Readable by nobody else until it has the rights of the picture.
    with open(path, "xb", opener=lambda name, flags: os.open(name, flags, 0o600)) as target:
        shutil.copyfileobj(content, target)
        target.flush()
        os.fsync(target.fileno())
    # The date of the file is the date the symbol was added; a crop does not change it.
    shutil.copystat(picture, path)


def remove_own_file(path, kept_as=None):
    """Remove a file that a crop has made, or one name of it if it is kept under another.

    One that cannot be removed is left to the next crop: it changes nothing for this one.
    """
    try:
        try:
            path.unlink(missing_ok=True)
        except PermissionError:
            # Windows removes no read-only file, and a crop has the rights of the user's picture.
            rights = stat.S_IMODE(path.stat().st_mode)
            path.chmod(rights | stat.S_IWRITE)
            try:
                path.unlink(missing_ok=True)
            finally:
                if kept_as:
                    # Both names are the same file with the same rights.
                    kept_as.chmod(rights)
    except OSError as error:
        say(f"Cannot remove the unfinished file {path}: {error}")


def is_second_name(path, source):
    try:
        known, found = source.stat(), path.lstat()
    except OSError:
        return False
    # The count as well: some file systems without hard links give every file the same number.
    return known.st_nlink > 1 and os.path.samestat(known, found)


def take_name(source, path):
    """Rename a finished file in its folder; FileExistsError when the name is taken."""
    try:
        os.link(source, path)
    except OSError as error:
        # A network disk can answer with an error, "exists" included, after it has made the link.
        if not is_second_name(path, source):
            if error.errno not in _NO_HARD_LINKS:
                raise
            take_name_without_links(source, path)
            return
    remove_own_file(source, kept_as=path)


def take_name_without_links(source, path):
    """The same for a file system without hard links, such as FAT.

    An empty file takes the name first, so nobody's file is replaced. A server killed between the
    two steps leaves that empty file: such a file system has nothing that does both at once.
    """
    path.open("xb").close()
    try:
        os.replace(source, path)
    except BaseException:
        remove_own_file(path)
        raise


def move_to_free_name(source, folder, file_name):
    """Give a finished file of this folder a name that nobody has; no file is ever replaced."""
    while True:
        path = get_available_path(folder, file_name)
        try:
            take_name(source, path)
        except FileExistsError:
            continue
        return path


def hold_archive(folder):
    """Return the archive folder, its lock taken by this crop, and whether the folder is new."""
    archive_dir = folder / ARCHIVE_FOLDER
    while True:
        is_new = not archive_dir.is_dir()
        archive_dir.mkdir(exist_ok=True)
        try:
            return archive_dir, hold(archive_dir / CROP_LOCK), is_new
        except FileNotFoundError:
            # Another crop has failed meanwhile and removed the folder it had made.
            continue
        except BaseException:
            if is_new:
                # Not removed if anybody has put something there meanwhile.
                with suppress(OSError):
                    archive_dir.rmdir()
            raise


def discard_unfinished_crops(folder, archive_dir):
    """Remove what killed servers have left of their crops; only under a lock that proves it."""
    for place, name in ((folder, _new_picture_name), (archive_dir, _original_copy_name)):
        try:
            leftovers = [path for path in place.iterdir() if name.fullmatch(path.name)]
        except OSError as error:
            say(f"Cannot look for unfinished files in {place}: {error}")
            continue
        for path in leftovers:
            remove_own_file(path)


def is_unchanged(path, version):
    try:
        return file_version(path) == version
    except OSError:
        return False


def save_cropped_image(folder, image_path, cropped_mime, cropped_bytes, expected_version=None):
    """Keep the original in the archive folder and put the cropped picture in its place.

    A crop that fails leaves the folder as it was. If its last step fails and the disk does not
    confirm that the original is still in its place, the copy in the archive stays: it may be the
    only one. At every moment, a power cut included, the original is whole under one of its two
    names.
    """
    archive_dir, lock, archive_is_new = hold_archive(folder)
    try:
        with lock:
            if lock.proves_death:
                discard_unfinished_crops(folder, archive_dir)
            return _replace_with_crop(
                folder, archive_dir, image_path, cropped_mime, cropped_bytes, expected_version
            )
    except BaseException:
        if archive_is_new:
            # Refused by the system when anything is in it, such as the original or another crop.
            with suppress(OSError):
                archive_dir.rmdir()
        raise


def _replace_with_crop(folder, archive_dir, image_path, cropped_mime, cropped_bytes, expected_version):
    version = file_version(image_path) if image_path.is_file() else None
    if version is None or (expected_version and version != expected_version):
        raise ValueError(_PICTURE_CHANGED)

    becomes_png = image_path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"} or (
        cropped_mime == "image/png" and image_path.suffix.lower() != ".png"
    )
    new_picture = folder / f".cropped-{uuid4().hex}.tmp"
    original_copy = archive_dir / f".crop-{uuid4().hex}.tmp"
    archived_path = new_path = None
    original_touched = False
    try:
        write_like(new_picture, BytesIO(cropped_bytes), image_path)
        with open_library_file(image_path) as original:
            write_like(original_copy, original, image_path)

        archived_path = move_to_free_name(original_copy, archive_dir, image_path.name)
        flush_folder(archive_dir)
        if becomes_png:
            new_path = move_to_free_name(new_picture, folder, f"{image_path.stem}.png")
        # For the name of the new PNG, and for that of the archive folder, which may be new too.
        flush_folder(folder)

        # Both files and their names are on the disk; only now is the original touched. Another
        # program may have saved the picture meanwhile, and that version is in no archive.
        if not is_unchanged(image_path, version):
            raise ValueError(_PICTURE_CHANGED)
        original_touched = True
        if becomes_png:
            try:
                image_path.unlink()
            except OSError:
                # In use by another program. The crop is saved; the caller sees the old file is left.
                pass
        else:
            os.replace(new_picture, image_path)
    except BaseException:
        # An error of the last step does not say whether the step was carried out.
        if not original_touched or is_unchanged(image_path, version):
            for made in (new_path, archived_path):
                if made:
                    remove_own_file(made)
        raise
    finally:
        remove_own_file(new_picture)
        remove_own_file(original_copy)
    return new_path or image_path, archived_path
