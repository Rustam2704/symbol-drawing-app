import json
import os
import re
import shutil
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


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
_windows_reserved = re.compile(r"[<>:\"/\\|?*\x00-\x1f]")


def is_chinese_character(character):
    if len(character) != 1:
        return False
    codepoint = ord(character)
    return any(
        start <= codepoint <= end
        for start, end in (
            (0x3400, 0x4DBF),
            (0x4E00, 0x9FFF),
            (0xF900, 0xFAFF),
            (0x20000, 0x2FA1F),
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


def available_set_folder(raw_name):
    base = safe_set_name(raw_name)
    candidate = STUDY_SETS / base
    revision = 2
    while candidate.exists():
        candidate = STUDY_SETS / f"{base}-{revision}"
        revision += 1
    return candidate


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


def _hardlink_or_copy(source, destination):
    destination.unlink(missing_ok=True)
    try:
        os.link(source, destination)
        return "hardlink"
    except OSError:
        shutil.copy2(source, destination)
        return "copy"


def _render_font_png(font_key, character):
    source = FONT_SOURCES[font_key]
    font_path = source["path"]
    if not font_path.is_file():
        raise ValueError(f"Font file is missing for {source['label']}.")

    cache_dir = SYMBOL_CACHE / font_key
    cache_dir.mkdir(parents=True, exist_ok=True)
    output = cache_dir / f"U+{ord(character):05X}.png"
    if output.is_file():
        return output

    size = 512
    image = Image.new("RGB", (size, size), "#fffdf8")
    draw = ImageDraw.Draw(image)
    grid = "#ddd7cd"
    draw.rectangle((5, 5, size - 6, size - 6), outline="#bdb5a9", width=4)
    draw.line((size // 2, 18, size // 2, size - 18), fill=grid, width=2)
    draw.line((18, size // 2, size - 18, size // 2), fill=grid, width=2)
    draw.line((22, 22, size - 22, size - 22), fill=grid, width=2)
    draw.line((size - 22, 22, 22, size - 22), fill=grid, width=2)

    font = ImageFont.truetype(str(font_path), 390)
    bounds = draw.textbbox((0, 0), character, font=font)
    glyph_width = bounds[2] - bounds[0]
    glyph_height = bounds[3] - bounds[1]
    x = (size - glyph_width) / 2 - bounds[0]
    y = (size - glyph_height) / 2 - bounds[1] - 6
    draw.text((x, y), character, font=font, fill="#181715")

    temporary = output.with_suffix(".tmp.png")
    image.save(temporary, "PNG", optimize=True)
    os.replace(temporary, output)
    return output


def _source_for(font_key, character):
    source = FONT_SOURCES[font_key]
    if source["kind"] == "svg":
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

    STUDY_SETS.mkdir(parents=True, exist_ok=True)
    set_folder = available_set_folder(name)
    set_folder.mkdir()
    manifest = {
        "name": set_folder.name,
        "sourceName": safe_set_name(name),
        "characters": characters,
        "fonts": fonts,
        "files": {},
        "missing": {},
    }
    link_modes = set()

    try:
        for font_key in fonts:
            font_folder = set_folder / font_key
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
                destination = font_folder / filename
                link_modes.add(_hardlink_or_copy(source, destination))
                entries.append({"character": character, "name": filename})
            manifest["files"][font_key] = entries
            manifest["missing"][font_key] = missing

        manifest["storage"] = "hardlink" if link_modes == {"hardlink"} else "+".join(sorted(link_modes))
        (set_folder / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    except Exception:
        shutil.rmtree(set_folder, ignore_errors=True)
        raise

    return set_folder, manifest


def list_study_sets():
    if not STUDY_SETS.is_dir():
        return []
    sets = []
    for manifest_path in sorted(STUDY_SETS.glob("*/manifest.json"), key=lambda path: path.stat().st_mtime, reverse=True):
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        present = []
        for character in manifest.get("characters", []):
            exists = any(
                (manifest_path.parent / font / entry.get("name", "")).is_file()
                for font, entries in manifest.get("files", {}).items()
                for entry in entries
                if entry.get("character") == character
            )
            if exists:
                present.append(character)
        sets.append(
            {
                "name": manifest.get("name", manifest_path.parent.name),
                "folder": str(manifest_path.parent.resolve()),
                "characters": present,
                "fonts": manifest.get("fonts", []),
            }
        )
    return sets


def resolve_study_set_folder(raw_folder):
    folder = Path(str(raw_folder or "")).resolve()
    root = STUDY_SETS.resolve()
    if folder != root and root not in folder.parents:
        raise ValueError("Only generated study-set folders can be opened.")
    if not folder.is_dir():
        raise ValueError("Study-set folder was not found.")
    return folder
