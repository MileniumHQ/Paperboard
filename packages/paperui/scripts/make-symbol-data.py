"""Write the symbol picker's data: every Material symbol the bundled font
draws, with Google Fonts' tags and categories, and the emoji every platform
Paperboard runs on draws in color, with their names and keywords in each
language Paperboard is written in. Run it again when the font or the emoji
data changes; it writes src/symbols/data/.

    python3 -m venv /tmp/fonttools && /tmp/fonttools/bin/pip install fonttools brotli
    curl -o icons.json 'https://fonts.google.com/metadata/icons?incomplete=1&key=material_symbols'
    npm pack emojibase-data@18.0.0 && tar xzf emojibase-data-18.0.0.tgz
    /tmp/fonttools/bin/python packages/paperui/scripts/make-symbol-data.py icons.json package

Emoji stop at EMOJI_VERSION, the newest every supported system's emoji font
draws: Windows 10's Segoe UI Emoji ends at Emoji 12.0. Country and
subdivision flags are left out because Segoe UI Emoji draws none of them,
only their two letters.

The licenses of the font, Google's tags and emojibase's names ship from
src/symbols/licenses/.
"""

import json
import re
import sys
from collections import Counter
from pathlib import Path

from fontTools.ttLib import TTFont

PACKAGE = Path(__file__).resolve().parent.parent
FONT = PACKAGE / "src/font/MaterialSymbolsRounded.instanced.woff2"
OUT = PACKAGE / "src/symbols/data"

EMOJI_VERSION = 12.0
# Paperboard's language -> the emojibase locale written for it
EMOJI_LOCALES = {"en": "en", "es-419": "es-mx", "fr-CA": "fr"}
# emojibase's subgroups that Segoe UI Emoji draws as letters
LETTER_FLAGS = {"country-flag", "subdivision-flag"}
# a tag this many icons share narrows nothing ("symbol", "data", "control")
COMMON_TAG = 400

ICON_CATEGORIES = {
    "Actions": "actions",
    "Activities": "activities",
    "Android": "android",
    "Audio&Video": "audio-video",
    "Business": "business",
    "Communicate": "communicate",
    "Hardware": "hardware",
    "Home": "home",
    "Household": "household",
    "Images": "images",
    "Maps": "maps",
    "Privacy": "privacy",
    "Social": "social",
    "Text": "text",
    "Transit": "transit",
    "Travel": "travel",
    "UI actions": "ui-actions",
}


def font_names():
    """Every ligature the font turns into an icon, lowercased: its names."""
    font = TTFont(FONT)
    char_of = {}
    for code, glyph in font.getBestCmap().items():
        char_of.setdefault(glyph, chr(code).lower())
    names = set()
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for table in lookup.SubTable:
            if lookup.LookupType == 7:
                table = table.ExtSubTable
            if table.LookupType != 4:
                continue
            for first, ligatures in table.ligatures.items():
                for ligature in ligatures:
                    glyphs = [first, *ligature.Component]
                    if all(glyph in char_of for glyph in glyphs):
                        names.add("".join(char_of[glyph] for glyph in glyphs))
    if not names:
        raise SystemExit(f"{FONT} has no ligatures: is it the Material Symbols font?")
    return names


def icons(metadata_path):
    text = Path(metadata_path).read_text()
    # Google prefixes the JSON with )]}' to stop it running as a script
    metadata = json.loads(text[text.index("{"):])
    drawn = font_names()
    listed = [
        icon for icon in metadata["icons"]
        if "Material Symbols Rounded" not in icon["unsupported_families"] and icon["name"] in drawn
    ]
    # Google Fonts' order: the most used first
    listed.sort(key=lambda icon: (-icon["popularity"], icon["name"]))
    words = []
    for icon in listed:
        own = set(icon["name"].split("_"))
        found = set()
        for tag in icon["tags"]:
            found |= {word for word in re.split(r"[^a-z0-9&]+", tag.lower()) if len(word) > 1}
        words.append(found - own)
    shared = Counter(word for found in words for word in found)
    rows = []
    for icon, found in zip(listed, words):
        unknown = set(icon["categories"]) - ICON_CATEGORIES.keys()
        if unknown:
            raise SystemExit(f"{icon['name']} is in a category this script doesn't know: {sorted(unknown)}")
        tags = " ".join(sorted(word for word in found if shared[word] <= COMMON_TAG))
        rows.append([icon["name"], tags, [ICON_CATEGORIES[name] for name in icon["categories"]]])
    return rows


def emoji(emojibase, locale):
    groups = json.loads((emojibase / "meta/groups.json").read_text())
    group_of = {int(key): name for key, name in groups["groups"].items()}
    subgroup_of = {int(key): name for key, name in groups["subgroups"].items()}
    out = {}
    for entry in sorted(json.loads((emojibase / locale / "data.json").read_text()), key=lambda e: e.get("order", 0)):
        group = group_of.get(entry.get("group"))
        if group in (None, "component") or entry["version"] > EMOJI_VERSION:
            continue
        if subgroup_of[entry["subgroup"]] in LETTER_FLAGS:
            continue
        row = [entry["emoji"], entry["label"], " ".join(sorted({tag.lower() for tag in entry.get("tags", [])}))]
        # the five tones of one person; mixed tones and newer ones aren't drawn everywhere
        tones = [skin["emoji"] for skin in entry.get("skins", []) if isinstance(skin.get("tone"), int) and skin["version"] <= EMOJI_VERSION]
        if len(tones) == 5:
            row.append(tones)
        out.setdefault(group, []).append(row)
    return [{"id": group, "emoji": rows} for group, rows in out.items()]


def write(name, data):
    (OUT / name).write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n")


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    OUT.mkdir(parents=True, exist_ok=True)
    write("icons.json", icons(sys.argv[1]))
    emojibase = Path(sys.argv[2])
    for language, locale in EMOJI_LOCALES.items():
        write(f"emoji.{language}.json", emoji(emojibase, locale))


main()
