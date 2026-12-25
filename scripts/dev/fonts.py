#!/usr/bin/env -S uv run --script
# /// script
# dependencies = ["fonttools[woff]"]
# ///
"""Cuts PaperUI's variable fonts into the fixed weights the app draws with, since GPUI doesn't set
a variable font's axes. Run it after the fonts in packages/paperui change."""
from pathlib import Path

from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

PACKAGES = Path(__file__).parents[2] / "packages"
SOURCE = PACKAGES / "paperui/src/font"
STYLES = {400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold", 800: "ExtraBold"}


def cut(source: str, family: str, weight: int, **axes: float) -> None:
    font = TTFont(SOURCE / f"{source}.woff2")
    pinned = {axis.axisTag: axes.get(axis.axisTag, axis.defaultValue) for axis in font["fvar"].axes}
    instantiateVariableFont(font, pinned, inplace=True)
    font.flavor = None
    font["OS/2"].usWeightClass = weight
    style = STYLES[weight]
    if source.endswith("Italic"):
        style = f"{style} Italic".removeprefix("Regular ")
    postscript = f"{family}-{style}".replace(" ", "")
    names = {1: family, 2: "Regular", 3: postscript, 4: f"{family} {style}", 6: postscript, 16: family, 17: style}
    for name_id, text in names.items():
        font["name"].removeNames(nameID=name_id)
        font["name"].setName(text, name_id, 3, 1, 0x409)
    font.save(PACKAGES / "paperui-native/fonts" / f"{postscript}.ttf")


for weight in STYLES:
    cut("NunitoSans", "Nunito Sans", weight, wght=weight)
for weight in (400, 700):
    cut("NunitoSansItalic", "Nunito Sans", weight, wght=weight)
for weight in (500, 700):
    cut("Nunito", "Nunito", weight, wght=weight)
for weight in (400, 500, 600, 700):
    cut("SuseMono", "SUSE Mono", weight, wght=weight)
cut("SUSEMonoItalic", "SUSE Mono", 500, wght=500)
cut("MaterialSymbolsRounded.instanced", "Material Symbols Rounded", 400, FILL=1)
