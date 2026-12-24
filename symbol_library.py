import json
import os
import re
import shutil
import time
from pathlib import Path
from uuid import uuid4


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

_indexes = {}
_missing_glyphs = {}
_windows_reserved = re.compile(r"[<>:\"/\\|?*\x00-\x1f]")


def is_chinese_character(character):
    if len(character) != 1:
        return False
    codepoint = ord(character)
    return any(
        start <= codepoint <= end
        for start, end in (
            (0x3005, 0x3005),  # 々, repeats the character before it
            (0x3007, 0x3007),  # 〇, zero
            (0x3400, 0x4DBF),
            (0x4E00, 0x9FFF),
            (0xF900, 0xFAFF),
            (0x20000, 0x323AF),
        )
    )


def unique_chinese_characters(text):
    seen = set()
    result = []
    for character in text:
        if is_chinese_character(character) and character not in seen:
            seen.add(character)
            result.append(character)
    return result


def safe_set_name(raw_name):
    name = _windows_reserved.sub("-", str(raw_name or "").strip()).strip(" .")
    name = re.sub(r"\s+", " ", name)
    if not name:
        raise ValueError("Enter a name for the text.")
    if len(name) > 80:
        raise ValueError("The text name must be 80 characters or fewer.")
    return name


def publish_set_folder(building, base):
    """Give the finished set its name; a set of the same name is never touched."""
    revision = 1
    while True:
        name = base if revision == 1 else f"{base}-{revision}"
        candidate = STUDY_SETS / name
        revision += 1
        if candidate.exists():
            continue
        manifest_path = building / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["name"] = name
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.rename(building, candidate)
        except OSError:
            if candidate.exists():
                continue
            raise
        return candidate, manifest


def _build_line_index(path):
    index = {}
    with path.open("rb") as handle:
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
    resolved = path.resolve()
    index = _indexes.get(resolved)
    if index is None:
        index = _build_line_index(resolved)
        _indexes[resolved] = index
    offset = index.get(character)
    if offset is None:
        return None
    with resolved.open("rb") as handle:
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


def _glyph_mask(font, character):
    mask = font.getmask(character)
    return mask.size, bytes(mask)


def _font_has_glyph(font_key, font, character):
    """A font draws the same placeholder for everything it lacks; compare with that."""
    if font_key not in _missing_glyphs:
        # U+FFFF is not a character, so no font can have a drawing for it.
        _missing_glyphs[font_key] = _glyph_mask(font, "\uffff")
    size, pixels = _glyph_mask(font, character)
    return any(pixels) and (size, pixels) != _missing_glyphs[font_key]


def _render_font_png(font_key, character):
    """Return the character's picture, or None when the font does not contain it."""
    source = FONT_SOURCES[font_key]
    font_path = source["path"]
    if not font_path.is_file():
        raise ValueError(f"The font file of {source['label']} is missing: {font_path}")

    cache_dir = SYMBOL_CACHE / font_key
    # "c" marks pictures centred by their ink; files without it are of the former layout.
    output = cache_dir / f"U+{ord(character):05X}.c.png"
    if output.is_file():
        return output

    from PIL import Image, ImageDraw, ImageFont

    font = ImageFont.truetype(str(font_path), 390)
    if not _font_has_glyph(font_key, font, character):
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

    cache_dir.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(f".{output.name}.{uuid4().hex}.tmp")
    try:
        image.save(temporary, "PNG", optimize=True)
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)
    return output


def _source_for(font_key, character):
    source = FONT_SOURCES[font_key]
    if source["kind"] == "svg":
        if not source["path"].is_dir():
            raise ValueError(f"The pictures of {source['label']} are missing: {source['path']}")
        path = source["path"] / f"{ord(character)}-still.svg"
        return path if path.is_file() else None
    return _render_font_png(font_key, character)


def generate_study_set(name, raw_text, requested_fonts):
    characters = unique_chinese_characters(str(raw_text or ""))
    if not characters:
        raise ValueError("No Chinese characters were found in the recognized text.")
    fonts = list(dict.fromkeys(str(item) for item in requested_fonts or []))
    if not fonts or any(font not in FONT_SOURCES for font in fonts):
        raise ValueError("Choose at least one available font.")

    base = safe_set_name(name)
    STUDY_SETS.mkdir(parents=True, exist_ok=True)
    # Built under a hidden name: a set interrupted half-way never appears among the others.
    building = STUDY_SETS / f".building-{uuid4().hex}"
    building.mkdir()
    manifest = {
        "name": base,
        "sourceName": base,
        "text": str(raw_text or ""),
        "characters": characters,
        "fonts": fonts,
        "files": {},
        "missing": {},
    }

    # One date for the whole set: sorted by date it still follows the text.
    made_at = int(time.time())

    try:
        for font_key in fonts:
            font_folder = building / font_key
            font_folder.mkdir()
            entries = []
            missing = []
            for index, character in enumerate(characters, start=1):
                source = _source_for(font_key, character)
                if source is None:
                    missing.append(character)
                    continue
                extension = source.suffix.lower()
                filename = f"{index:03d}-{character}-U+{ord(character):05X}{extension}"
                _copy_picture(source, font_folder / filename, made_at)
                entries.append({"character": character, "name": filename})
            manifest["files"][font_key] = entries
            manifest["missing"][font_key] = missing

        if not any(manifest["files"].values()):
            raise ValueError("None of the chosen fonts contains these characters.")
        (building / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return publish_set_folder(building, base)
    except Exception:
        shutil.rmtree(building, ignore_errors=True)
        raise


def _symbol_picture_exists(folder, name):
    path = folder / name
    # A crop turns an SVG symbol into a PNG of the same name.
    return bool(name) and (path.is_file() or path.with_suffix(".png").is_file())


def _describe_set(manifest_path):
    folder = manifest_path.parent
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    pictured = {
        entry["character"]
        for font, entries in manifest["files"].items()
        for entry in entries
        if _symbol_picture_exists(folder / font, entry["name"])
    }
    return {
        # The folder's own name: a copied set keeps the manifest of the one it was copied from.
        "name": folder.name,
        "folder": str(folder.resolve()),
        "characters": [character for character in manifest["characters"] if character in pictured],
        "fonts": list(manifest.get("fonts", [])),
    }


def list_study_sets():
    if not STUDY_SETS.is_dir():
        return []
    manifests = [
        path for path in STUDY_SETS.glob("*/manifest.json") if not path.parent.name.startswith(".")
    ]
    sets = []
    for manifest_path in sorted(manifests, key=lambda path: path.stat().st_mtime, reverse=True):
        try:
            sets.append(_describe_set(manifest_path))
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            # A manifest this program did not write; the other sets stay available.
            continue
    return sets


def resolve_study_set_folder(raw_folder):
    # Compared as text first: merely looking at a foreign network path would contact its host.
    root = os.path.abspath(STUDY_SETS)
    folder = os.path.abspath(str(raw_folder or ""))
    if not os.path.normcase(folder + os.sep).startswith(os.path.normcase(root + os.sep)):
        raise ValueError("Only generated study-set folders can be opened.")
    if not os.path.isdir(folder):
        raise ValueError("Study-set folder was not found.")
    return Path(folder)
