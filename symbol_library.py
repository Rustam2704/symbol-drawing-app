import errno
import json
import os
import re
import shutil
import time
import unicodedata
import zlib
from pathlib import Path
from uuid import uuid4
from xml.etree import ElementTree

from file_lock import hold, try_hold
from folder_entries import FILE, examine_entry
from program_log import say


ROOT = Path(__file__).resolve().parent
REFERENCES = ROOT / "references"
STUDY_SETS = ROOT / "study-sets"
SYMBOL_CACHE = ROOT / "symbol-libraries"
GRAPHICS_FILE = REFERENCES / "makemeahanzi" / "graphics.txt"
DICTIONARY_FILE = REFERENCES / "makemeahanzi" / "dictionary.txt"

FONT_SOURCES = {
    "makemeahanzi": {
        "label": "Make Me a Hanzi",
        "kind": "svg",
        "path": REFERENCES / "makemeahanzi" / "svgs-still",
    },
    "knmaiyuan": {
        "label": "KNMaiyuan",
        "kind": "font",
        "path": REFERENCES / "KNMaiyuan" / "fonts" / "TTF" / "KNMaiyuan-Regular.ttf",
    },
    "yozai": {
        "label": "Yozai",
        "kind": "font",
        "path": REFERENCES / "yozai-font" / "fonts" / "Yozai-Regular.ttf",
    },
}

# Data file -> (identity it was read in, character -> where its line begins).
_indexes = {}
# The beginnings of a font file of one font (sfnt) and of a collection of them.
_SFNT_STARTS = (b"\x00\x01\x00\x00", b"OTTO", b"true", b"typ1")
_COLLECTION_START = b"ttcf"
# Font file -> (identity it was read in, what is wrong with it or None).
_checked_fonts = {}
# (font key, identity of the source) -> what that font draws for a character it lacks.
_missing_glyphs = {}
_windows_reserved = re.compile(r"[<>:\"/\\|?*\x00-\x1f]")
# In Windows these lead to a device, also with an extension: "NUL.x" is no folder.
_windows_devices = frozenset(
    ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"]
    + [port + digit for port in ("COM", "LPT") for digit in "123456789¹²³"]
)
# The name of one file or folder and never a path, on any system: "C:" leads to another drive,
# and Windows drops dots and spaces at the end of a name.
_plain_name = re.compile(r"(?![. ]*\Z)[^/\\:\x00]+")
# Systems allow 255 bytes for the name of a folder; the rest is left for the number that a name
# gets when it is taken. 80 characters of three bytes, as most Chinese ones have, still fit.
_SET_NAME_BYTES = 240
_building_prefix = ".building-"
# The record of a set: the pictures of every character in every font, and the text it was made
# from. A set of all 9574 characters in three fonts takes 2.3 MB without its text.
MANIFEST_LIMIT = 16 * 1024 * 1024
# How many objects and lists of a record may lie one in another, the record itself included; one
# that the program writes has four. As MANIFEST_LEVELS in web/browser-files.js: without a limit of
# their own, Python and the browser would each give up at another depth.
MANIFEST_LEVELS = 100

# In the folder of a font in the cache: held while a picture is written there.
_CACHE_LOCK = ".render-lock"
# Beside the pictures of a font: the identity of what they were drawn from.
_CACHE_SOURCE = ".drawn-from"
# To be raised whenever _draw_symbol draws differently: the cached pictures are then drawn anew.
_DRAWING = 1
# A cache without a record was made before the records, so its pictures were drawn in this way.
_DRAWING_BEFORE_RECORDS = 1
# The fonts of which it has been said that their cache cannot be written.
_read_only_caches = set()
_picture_name = re.compile(r"U\+[0-9A-F]{5,6}(\.c)?\.png")
_unfinished_cache_file_name = re.compile(
    rf"(\.{_picture_name.pattern}|{re.escape(_CACHE_SOURCE)})\.[0-9a-f]{{32}}\.tmp"
)
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

# What systems answer where a folder cannot be opened (Windows, a folder without the right to
# list it) or has no flush of its own (some network and foreign file systems).
_NO_FOLDER_OPEN = {errno.EACCES, errno.EPERM, errno.EISDIR}
_NO_FOLDER_FLUSH = {errno.EINVAL, errno.EBADF, errno.ENOTSUP, errno.EOPNOTSUPP, errno.ENOSYS}
# What systems answer where nothing may be written.
_NOT_WRITABLE = {errno.EACCES, errno.EPERM, errno.EROFS}


# The one definition of a Chinese character. generate.js counts by a copy of these ranges.
CHINESE_RANGES = (
    (0x3005, 0x3005),  # 々, repeats the character before it
    (0x3007, 0x3007),  # 〇, zero
    (0x3400, 0x4DBF),
    (0x4E00, 0x9FFF),
    (0xF900, 0xFAFF),
    (0x20000, 0x323AF),
)
# Han signs that are no characters of a text to practise, or are newer than the ranges above:
# no symbol is made of them, and the user is told so.
UNSUPPORTED_HAN_RANGES = (
    (0x2E80, 0x2FDF),  # radicals
    (0x3021, 0x3029),  # Suzhou numerals
    (0x3038, 0x303B),
    (0x323B0, 0x3FFFD),
)


def _is_within(character, ranges):
    return any(start <= ord(character) <= end for start, end in ranges)


def is_chinese_character(character):
    return len(character) == 1 and _is_within(character, CHINESE_RANGES)


def split_characters(text):
    """Return the Chinese characters of a text and its Han signs that are left out, each once."""
    # NFKC turns look-alikes, such as the Kangxi radical signs a PDF gives, into the characters.
    distinct = dict.fromkeys(unicodedata.normalize("NFKC", text))
    characters = [item for item in distinct if is_chinese_character(item)]
    dropped = [
        item for item in distinct
        if not is_chinese_character(item) and _is_within(item, UNSUPPORTED_HAN_RANGES)
    ]
    return characters, dropped


def safe_set_name(raw_name):
    name = _windows_reserved.sub("-", str(raw_name or "").strip()).strip(" .")
    name = re.sub(r"\s+", " ", name)
    if not name:
        raise ValueError("Enter a name for the text.")
    # On every system: a set made on one is carried to another.
    if name.partition(".")[0].rstrip(" ").upper() in _windows_devices:
        name = f"_{name}"
    # Half of a surrogate pair is only counted here: the record of the set refuses it.
    if len(name) > 80:
        raise ValueError("The text name must be 80 characters or fewer.")
    if len(name.encode("utf-8", "surrogatepass")) > _SET_NAME_BYTES:
        # How many characters would fit depends on which they are.
        raise ValueError("The text name is too long: use fewer characters.")
    return name


def flush_folder(folder):
    """Return when the names in the folder, those given and those removed, survive a power cut.

    Where a folder cannot be flushed at all there is nothing better to do than to go on: its
    names reach the disk when the system decides. An error of the disk itself is raised.
    """
    try:
        descriptor = os.open(folder, os.O_RDONLY)
    except OSError as error:
        if error.errno in _NO_FOLDER_OPEN:
            return
        raise
    try:
        os.fsync(descriptor)
    except OSError as error:
        if error.errno not in _NO_FOLDER_FLUSH:
            raise
    finally:
        os.close(descriptor)


def _flush_tree(folder):
    """Flush every file and folder that a finished build consists of."""
    for path in folder.iterdir():
        if path.is_dir():
            _flush_tree(path)
            continue
        # For writing, though nothing is written: Windows flushes no file opened for reading.
        with path.open("r+b") as file:
            os.fsync(file.fileno())
    flush_folder(folder)


def publish_set_folder(building, base):
    """Give the finished set its name; a set of the same name is never touched."""
    revision = 1
    while True:
        name = base if revision == 1 else f"{base}-{revision}"
        candidate = STUDY_SETS / name
        revision += 1
        if os.path.lexists(candidate):
            continue
        manifest_path = building / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["name"] = name
        _write_manifest(building, manifest)
        # Before the name: a power cut must not leave a set with a name and empty files.
        _flush_tree(building)
        try:
            os.rename(building, candidate)
        except OSError:
            if os.path.lexists(candidate):
                continue
            raise
        try:
            flush_folder(STUDY_SETS)
        except OSError:
            # Unfinished again, so that the builder removes it like any other set that failed.
            os.rename(candidate, building)
            raise
        return candidate, manifest


def _builder_lock(building):
    """The lock file of the program that builds this set.

    It lies beside the folder, not inside: so it can be locked before the folder exists and
    until the finished folder has its final name, and nothing of it gets into the set.
    """
    return building.with_name(f"{building.name}.lock")


def _build_line_index(handle):
    index = {}
    while True:
        offset = handle.tell()
        line = handle.readline()
        if not line:
            break
        try:
            character = json.loads(line).get("character")
        except (UnicodeDecodeError, json.JSONDecodeError):
            continue
        if character:
            index[character] = offset
    return index


def read_character_record(path, character):
    # Opened once for both: the offsets must be those of the very file the record is read from.
    with path.open("rb") as handle:
        status = os.fstat(handle.fileno())
        # Which file it is, and whether it was written since: a copy can keep the size and the
        # date of the one it replaces, but no program sets the time of the last change (ctime).
        identity = (status.st_dev, status.st_ino, status.st_size, status.st_mtime_ns, status.st_ctime_ns)
        indexed = _indexes.get(path)
        if indexed is None or indexed[0] != identity:
            indexed = _indexes[path] = (identity, _build_line_index(handle))
        offset = indexed[1].get(character)
        if offset is None:
            return None
        handle.seek(offset)
        return json.loads(handle.readline())


def get_hanzi(character):
    if not is_chinese_character(character):
        raise ValueError("Choose one Chinese character.")
    if not GRAPHICS_FILE.is_file() or not DICTIONARY_FILE.is_file():
        raise ValueError(f"The Make Me a Hanzi data is missing in {REFERENCES}.")
    graphics = read_character_record(GRAPHICS_FILE, character)
    if not graphics:
        raise ValueError("Stroke-order data is not available for this character.")
    dictionary = read_character_record(DICTIONARY_FILE, character) or {}
    return {
        "character": character,
        "strokes": graphics.get("strokes", []),
        "medians": graphics.get("medians", []),
        "pinyin": dictionary.get("pinyin", ""),
        "definition": dictionary.get("definition", ""),
    }


def _add_missing_stroke_colours(svg):
    """Make Me a Hanzi colours the first 20 strokes only; the later ones take the same colours again."""
    colours = dict(re.findall(r"\.stroke(\d+) \{fill: (#[0-9a-fA-F]+);\}", svg))
    used = set(re.findall(r'class="stroke(\d+)"', svg))
    missing = sorted(used - colours.keys(), key=int)
    if not colours or not missing:
        return svg
    rules = "".join(
        f"        .stroke{number} {{fill: {colours[str((int(number) - 1) % len(colours) + 1)]};}}\n"
        for number in missing
    )
    return svg.replace("</style>", f"{rules}    </style>", 1)


def _copy_picture(source, destination, made_at):
    # A copy, not a link: a picture edited in one set must stay as it was in the others.
    if source.suffix.lower() == ".svg":
        svg = source.read_text(encoding="utf-8")
        destination.write_text(_add_missing_stroke_colours(svg), encoding="utf-8")
    else:
        shutil.copyfile(source, destination)
    os.utime(destination, (made_at, made_at))


def _missing_source(source):
    what = "pictures of {} are" if source["kind"] == "svg" else "font file of {} is"
    return ValueError(f"The {what.format(source['label'])} missing: {source['path']}")


def _sfnt_is_whole(file, start, size):
    """Whether the header at start, its table records and every table lie within the file."""
    file.seek(start)
    header = file.read(12)
    if len(header) < 12 or header[:4] not in _SFNT_STARTS:
        return False
    length = 16 * int.from_bytes(header[4:6], "big")
    records = file.read(length)
    return len(records) == length and all(
        int.from_bytes(records[at + 8:at + 12], "big")
        + int.from_bytes(records[at + 12:at + 16], "big")
        <= size
        for at in range(0, length, 16)
    )


def _find_font_damage(font_path):
    """Say what is wrong with a font file by its own table of contents, or return None.

    Only the headers and the table records are read. The checksums of the tables are not
    verified, as that takes the whole font: a file cut short is found, a hole in the middle
    of a file is not.
    """
    not_whole = "is not whole \u2014 copy it again"
    with open(font_path, "rb") as file:
        size = os.fstat(file.fileno()).st_size
        start = file.read(4)
        if start in _SFNT_STARTS:
            return None if _sfnt_is_whole(file, 0, size) else not_whole
        if start != _COLLECTION_START:
            # A file that ends within the first four bytes of a font was cut there.
            cut = any(known.startswith(start) for known in (*_SFNT_STARTS, _COLLECTION_START))
            return not_whole if cut else "is not a font"
        header = file.read(8)
        count = int.from_bytes(header[4:8], "big")
        if len(header) < 8 or 12 + 4 * count > size:
            return not_whole
        offsets = file.read(4 * count)
        whole = all(
            _sfnt_is_whole(file, int.from_bytes(offsets[at:at + 4], "big"), size)
            for at in range(0, len(offsets), 4)
        )
        return None if whole else not_whole


def _check_source(font_key):
    """Refuse a source that cannot serve: what it lacks would pass for characters it lacks."""
    source = FONT_SOURCES[font_key]
    path = source["path"]
    if source["kind"] == "svg":
        if path.is_dir():
            with os.scandir(path) as entries:
                # One picture is enough; a folder with other things only has none.
                if any(entry.name.endswith("-still.svg") for entry in entries):
                    return
        raise _missing_source(source)
    if not path.is_file():
        raise _missing_source(source)
    identity = _source_identity(path, _DRAWING)
    checked = _checked_fonts.get(path)
    if checked is None or checked[0] != identity:
        checked = _checked_fonts[path] = (identity, _find_font_damage(path))
    if checked[1]:
        raise ValueError(f"The font file of {source['label']} {checked[1]}: {path}")


def _glyph_mask(font, character):
    mask = font.getmask(character)
    return mask.size, bytes(mask)


def _font_has_glyph(source_key, font, character):
    """A font draws the same placeholder for everything it lacks; compare with that."""
    if source_key not in _missing_glyphs:
        # U+FFFF is not a character, so no font can have a drawing for it.
        _missing_glyphs[source_key] = _glyph_mask(font, "\uffff")
    size, pixels = _glyph_mask(font, character)
    return any(pixels) and (size, pixels) != _missing_glyphs[source_key]


def _is_complete_png(path):
    """Whether the file is a PNG with all its bytes as they were written.

    The sums of all parts are compared: a file cut short or with a hole in the middle can still
    begin and end like a PNG. The pictures are small and are read whole to be copied anyway.
    """
    try:
        content = path.read_bytes()
    except OSError:
        return False
    if not content.startswith(_PNG_SIGNATURE):
        return False
    start = len(_PNG_SIGNATURE)
    while start < len(content):
        # A part: length of the data (4 bytes), type (4), data, sum of the type and the data (4).
        end = start + 8 + int.from_bytes(content[start:start + 4], "big")
        if content[end:end + 4] != zlib.crc32(content[start + 4:end]).to_bytes(4, "big"):
            return False
        if content[start + 4:start + 8] == b"IEND":
            return True
        start = end + 4
    return False


def _discard_unfinished_files(cache_dir):
    """Remove what killed servers have left in the cache; only under a lock that proves it."""
    try:
        for path in cache_dir.iterdir():
            if _unfinished_cache_file_name.fullmatch(path.name):
                path.unlink(missing_ok=True)
    except OSError as error:
        # Leftover files are no reason not to draw a symbol; the next one tries again.
        say(f"Cannot remove the unfinished files in {cache_dir}: {error}")


def _write_whole(output, write):
    """Write a file of the cache; whatever interrupts this, no part of it gets the name."""
    hidden = output.name if output.name.startswith(".") else f".{output.name}"
    temporary = output.with_name(f"{hidden}.{uuid4().hex}.tmp")
    try:
        with open(temporary, "xb") as target:
            write(target)
            target.flush()
            os.fsync(target.fileno())
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)


def _source_identity(font_path, drawing):
    """What the pictures of a font are drawn from, as the record of its cache holds it."""
    status = font_path.stat()
    return f"{status.st_size} {status.st_mtime_ns} {drawing}".encode("ascii")


def _read_record(cache_dir):
    """Return the record of a cache, None if there is none; one that cannot be read matches nothing."""
    try:
        return (cache_dir / _CACHE_SOURCE).read_bytes()
    except FileNotFoundError:
        return None
    except OSError:
        return b""


def _match_cache_to_source(cache_dir, font_path, identity):
    """Empty the cache of a font if its pictures were drawn from something else; under its lock."""
    recorded = _read_record(cache_dir)
    if recorded == identity:
        return
    # Without a record: as far as anyone can know, drawn from the font that is there now.
    drawn_from = recorded
    if drawn_from is None:
        drawn_from = _source_identity(font_path, _DRAWING_BEFORE_RECORDS)
    if drawn_from != identity:
        for path in cache_dir.iterdir():
            if _picture_name.fullmatch(path.name):
                path.unlink(missing_ok=True)
        # Before the new record: a power cut must not bring old pictures back under it.
        flush_folder(cache_dir)
    _write_whole(cache_dir / _CACHE_SOURCE, lambda target: target.write(identity))


def _use_read_only_cache(font_key, font_path, output, error, character):
    """Answer from a cache that cannot be written: its picture if it is the right one, None for a
    character that the font does not contain; raise where a picture would have to be stored."""
    identity = _source_identity(font_path, _DRAWING)
    recorded = _read_record(output.parent)
    if recorded is None:
        recorded = _source_identity(font_path, _DRAWING_BEFORE_RECORDS)
    if recorded != identity or not _is_complete_png(output):
        # That the font lacks a character is known without storing anything.
        if _font_lacks((font_key, identity), font_path, character):
            return None
        raise error
    if font_key not in _read_only_caches:
        _read_only_caches.add(font_key)
        label = FONT_SOURCES[font_key]["label"]
        say(f"The cache of {label} cannot be written: its pictures are used as they are: {error}")
    return output


def _render_font_png(font_key, character):
    """Return the character's picture, or None when the font does not contain it."""
    source = FONT_SOURCES[font_key]
    font_path = source["path"]
    if not font_path.is_file():
        raise _missing_source(source)

    # "c" marks pictures centred by their ink; files without it are of the former layout.
    output = SYMBOL_CACHE / font_key / f"U+{ord(character):05X}.c.png"
    # A picture that is there for the present source is taken without a lock and without a write.
    identity = _source_identity(font_path, _DRAWING)
    if _read_record(output.parent) == identity and _is_complete_png(output):
        return output

    try:
        output.parent.mkdir(parents=True, exist_ok=True)
        with hold(output.with_name(_CACHE_LOCK)) as lock:
            # Looked at again under the lock: an older look must not undo what a newer one stored.
            identity = _source_identity(font_path, _DRAWING)
            _match_cache_to_source(output.parent, font_path, identity)
            if not _is_complete_png(output):
                if lock.proves_death:
                    _discard_unfinished_files(output.parent)
                image = _draw_symbol((font_key, identity), font_path, character)
                if image is None:
                    return None
                _write_whole(output, lambda target: image.save(target, "PNG", optimize=True))
    except OSError as error:
        if not isinstance(error, PermissionError) and error.errno not in _NOT_WRITABLE:
            raise
        return _use_read_only_cache(font_key, font_path, output, error, character)
    return output


def _open_font(source_key, font_path):
    from PIL import ImageFont

    try:
        return ImageFont.truetype(str(font_path), 390)
    except OSError as error:
        label = FONT_SOURCES[source_key[0]]["label"]
        raise ValueError(f"The font file of {label} cannot be read: {font_path} ({error})") from error


def _font_lacks(source_key, font_path, character):
    """Whether the font has no drawing of the character."""
    return not _font_has_glyph(source_key, _open_font(source_key, font_path), character)


def _draw_symbol(source_key, font_path, character):
    from PIL import Image, ImageDraw

    font = _open_font(source_key, font_path)
    if not _font_has_glyph(source_key, font, character):
        return None

    size = 512
    glyph = Image.new("L", (size * 2, size * 2), 0)
    ImageDraw.Draw(glyph).text((size // 2, size // 2), character, font=font, fill=255)
    left, top, right, bottom = glyph.getbbox()

    image = Image.new("RGB", (size, size), "#fffdf8")
    draw = ImageDraw.Draw(image)
    grid = "#ddd7cd"
    draw.rectangle((5, 5, size - 6, size - 6), outline="#bdb5a9", width=4)
    draw.line((size // 2, 18, size // 2, size - 18), fill=grid, width=2)
    draw.line((18, size // 2, size - 18, size // 2), fill=grid, width=2)
    draw.line((22, 22, size - 22, size - 22), fill=grid, width=2)
    draw.line((size - 22, 22, 22, size - 22), fill=grid, width=2)

    ink = glyph.crop((left, top, right, bottom))
    corner = ((size - ink.width) // 2, (size - ink.height) // 2)
    image.paste(Image.new("RGB", ink.size, "#181715"), corner, ink)
    return image


def _is_whole_svg(path):
    """An empty or cut-off file (a copy that was interrupted) is no picture of the character."""
    try:
        root = ElementTree.fromstring(path.read_bytes())
    except (ElementTree.ParseError, ValueError):
        return False
    return root.tag.rpartition("}")[2] == "svg"


def _source_for(font_key, character):
    source = FONT_SOURCES[font_key]
    if source["kind"] == "svg":
        if not source["path"].is_dir():
            raise _missing_source(source)
        path = source["path"] / f"{ord(character)}-still.svg"
        return path if path.is_file() and _is_whole_svg(path) else None
    return _render_font_png(font_key, character)


def generate_study_set(name, raw_text, requested_fonts):
    characters, dropped = split_characters(str(raw_text or ""))
    if not characters:
        unsupported = f" Not supported: {' '.join(dropped)}" if dropped else ""
        raise ValueError(f"No Chinese characters were found in the recognized text.{unsupported}")
    fonts = list(dict.fromkeys(str(item) for item in requested_fonts or []))
    if not fonts or any(font not in FONT_SOURCES for font in fonts):
        raise ValueError("Choose at least one available font.")
    for font_key in fonts:
        _check_source(font_key)

    base = safe_set_name(name)
    manifest = {
        "name": base,
        "sourceName": base,
        "text": str(raw_text or ""),
        "characters": characters,
        "fonts": fonts,
        "files": {},
        "missing": {},
        "dropped": dropped,
    }
    # A name or a text that no record can hold is refused before a picture is made for it.
    _encode_manifest(manifest)

    STUDY_SETS.mkdir(parents=True, exist_ok=True)
    # Built under a hidden name: a set interrupted half-way never appears among the others.
    building = STUDY_SETS / f"{_building_prefix}{uuid4().hex}"
    with hold(_builder_lock(building)):
        return _build_study_set(building, base, manifest)


def _build_study_set(building, base, manifest):
    # One date for the whole set: sorted by date it still follows the text.
    made_at = int(time.time())

    building.mkdir()
    try:
        for font_key in manifest["fonts"]:
            font_folder = building / font_key
            font_folder.mkdir()
            entries = []
            missing = []
            # The list of a folder is sorted by name, and the names carry the order of the text.
            digits = max(3, len(str(len(manifest["characters"]))))
            for index, character in enumerate(manifest["characters"], start=1):
                source = _source_for(font_key, character)
                if source is None:
                    missing.append(character)
                    continue
                extension = source.suffix.lower()
                filename = f"{index:0{digits}d}-{character}-U+{ord(character):05X}{extension}"
                _copy_picture(source, font_folder / filename, made_at)
                entries.append({"character": character, "name": filename})
            manifest["files"][font_key] = entries
            manifest["missing"][font_key] = missing

        if not any(manifest["files"].values()):
            raise ValueError("None of the chosen fonts contains these characters.")
        _write_manifest(building, manifest)
        return publish_set_folder(building, base)
    except Exception:
        shutil.rmtree(building, ignore_errors=True)
        raise


def _symbol_picture_exists(folder, name):
    """Whether the set has this picture; ValueError when its folder cannot be entered to look."""
    # A path would lead to a picture that lies elsewhere.
    if not _plain_name.fullmatch(name):
        return False
    path = folder / name
    # A crop turns an SVG symbol into a PNG of the same name.
    return examine_entry(path) == FILE or examine_entry(path.with_suffix(".png")) == FILE


def read_study_set(folder):
    """Return the manifest of a study set made by this program, or None for any other folder.

    The rule: folder/manifest.json is an ordinary file of at most MANIFEST_LIMIT bytes, all of
    them valid UTF-8 (a byte order mark is allowed), with JSON as the standard has it: no NaN,
    no Infinity, but numbers of any length. At most MANIFEST_LEVELS objects and lists lie one in
    another. Its top value is an object, "characters" is a list of texts, "fonts" (which may
    be absent) is a list of texts, and "files" is an object (font key -> list) whose every value
    is a list of objects with the texts "character" and "name", and whose every key is the plain
    name of one folder: more than dots and spaces, without "/", "\\", ":" and NUL. The mere
    presence of a manifest.json says nothing. Nothing else of a manifest is used anywhere.
    web/browser-files.js follows the same rule.

    ValueError for a folder that cannot be entered: whether it is a set cannot be known.
    """
    path = Path(folder) / "manifest.json"
    # Anything but an ordinary file (a pipe, a device) could keep the reader waiting for ever.
    if examine_entry(path) != FILE:
        return None
    try:
        with open(path, "rb") as file:
            written = file.read(MANIFEST_LIMIT + 1)
        if len(written) > MANIFEST_LIMIT:
            return None
        manifest = json.loads(
            written.decode("utf-8-sig"), parse_constant=_refuse_constant, parse_int=_read_integer
        )
    except (OSError, ValueError, RecursionError, MemoryError):
        return None
    if not isinstance(manifest, dict) or _is_deeper_than(MANIFEST_LEVELS, manifest):
        return None
    if not _are_texts(manifest.get("characters")) or not _are_texts(manifest.get("fonts", [])):
        return None
    files = manifest.get("files")
    if not isinstance(files, dict) or not all(
        _plain_name.fullmatch(font) and _are_entries(entries) for font, entries in files.items()
    ):
        return None
    return manifest


def _refuse_constant(name):
    raise ValueError(f"{name} is no JSON")


def _read_integer(digits):
    """Python refuses to convert an integer of thousands of digits; a browser reads every number so."""
    try:
        return int(digits)
    except ValueError:
        return float(digits)


def _is_deeper_than(levels, record):
    """Whether more objects and lists than that lie one in another, the record being the first."""
    level = [record]
    for _ in range(levels):
        level = [
            inner
            for outer in level
            for inner in (outer.values() if isinstance(outer, dict) else outer)
            if isinstance(inner, (dict, list))
        ]
    return bool(level)


def _are_texts(value):
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def _are_entries(value):
    return isinstance(value, list) and all(
        isinstance(entry, dict) and isinstance(entry.get("character"), str) and isinstance(entry.get("name"), str)
        for entry in value
    )


def _encode_manifest(manifest):
    """Return the bytes of the manifest of a set; ValueError when they would make no set."""
    try:
        written = json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")
    except UnicodeEncodeError as error:
        raise ValueError(
            "The name or the text contains a broken character (half of a surrogate pair)."
        ) from error
    if len(written) > MANIFEST_LIMIT:
        raise ValueError(
            f"The text is too long for one study set: its record would take {len(written)} bytes,"
            f" and {MANIFEST_LIMIT} is the most."
        )
    return written


def _write_manifest(folder, manifest):
    (folder / "manifest.json").write_bytes(_encode_manifest(manifest))


def set_font_folders(folder, manifest):
    """Return font key -> folder with its pictures, for the folders that lie in the set itself.

    One may be deleted; a link would show, and let a crop change, pictures outside the set.
    """
    paths = {font: Path(folder) / font for font in manifest["files"]}
    return {font: path for font, path in paths.items() if path.is_dir() and not path.is_symlink()}


def discard_unfinished_sets():
    """Remove what killed servers have left of the sets they were building.

    A set whose lock is taken is being built by another server right now.
    """
    unfinished = {path.name.removesuffix(".lock") for path in STUDY_SETS.glob(f"{_building_prefix}*")}
    for name in sorted(unfinished):
        building = STUDY_SETS / name
        try:
            lock = try_hold(_builder_lock(building))
            if lock is None:
                continue
            with lock:
                if lock.proves_death and os.path.lexists(building):
                    shutil.rmtree(building)
        except OSError as error:
            # Leftover files are no reason not to start.
            say(f"Cannot remove the unfinished set {building}: {error}")


def describe_study_set(folder):
    """Return what Learn shows for a set; ValueError or OSError when it cannot be shown."""
    manifest = read_study_set(folder)
    if manifest is None:
        raise ValueError(f"Not a study set: {folder}")
    pictured = {
        entry["character"]
        for font, font_folder in set_font_folders(folder, manifest).items()
        for entry in manifest["files"][font]
        if _symbol_picture_exists(font_folder, entry["name"])
    }
    description = {
        # The folder's own name: a copied set keeps the manifest of the one it was copied from.
        "name": folder.name,
        "folder": os.path.abspath(folder),
        "characters": [character for character in manifest["characters"] if character in pictured],
        "fonts": list(manifest.get("fonts", [])),
    }
    # A name that is not valid text could not be sent and would take the whole answer with it.
    json.dumps(description, ensure_ascii=False).encode("utf-8")
    return description


def list_study_sets():
    if not STUDY_SETS.is_dir():
        return []
    dated = []
    for folder in STUDY_SETS.iterdir():
        if folder.name.startswith("."):
            continue
        # Refused here, "study-sets" itself cannot be entered: that is no list without sets.
        examine_entry(folder)
        try:
            made_at = (folder / "manifest.json").stat().st_mtime
            dated.append((made_at, describe_study_set(folder)))
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
            # Broken, just removed or not written by this program; the other sets stay available.
            say(f"The study set {folder} is left out of the list: {error!r}")
            continue
    return [description for _, description in sorted(dated, key=lambda item: item[0], reverse=True)]


def resolve_study_set_folder(raw_folder):
    # Compared as text first: merely looking at a foreign network path would contact its host.
    # A folder of the program is named by its path from the program, wherever that was started.
    folder = os.path.abspath(os.path.join(ROOT, str(raw_folder or "")))
    # "study-sets" may be a link: a set is known under it both as named and as resolved.
    roots = (os.path.abspath(STUDY_SETS), os.path.realpath(STUDY_SETS))
    parent, name = os.path.split(folder)
    # The sets lie side by side there; a hidden folder is one that is still being built.
    if name.startswith(".") or os.path.normcase(parent) not in map(os.path.normcase, roots):
        raise ValueError("Only generated study-set folders can be opened.")
    if not os.path.isdir(folder):
        raise ValueError("Study-set folder was not found.")
    return Path(folder)
