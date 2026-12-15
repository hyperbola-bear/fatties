"""Rebuild fatties/static/daisyui.css from the daisyUI components the app uses.

The app has no build step, so the daisyUI CSS is committed. The full daisyui.css
is 1.2 MB because every component is repeated for each screen-width prefix
(sm:, md:, lg:...). This keeps only the components listed below and drops those
width-prefixed copies, which the app never uses.

Run from the repository root after changing VERSION or the lists:

    python scripts/vendor_daisyui.py
"""

from __future__ import annotations

import re
import urllib.request
from pathlib import Path

VERSION = "5.8.3"
BASE = ["properties", "reset", "rootcolor", "svg"]
COMPONENTS = [
    "badge", "button", "card", "collapse", "dock", "fieldset", "input", "label", "list", "loading",
    "radialprogress", "range", "select", "skeleton", "status", "table", "textarea",
]
UTILITIES = ["join"]
OUT = Path(__file__).resolve().parent.parent / "fatties" / "static" / "daisyui.css"
WIDTH_MEDIA = re.compile(r"@media \(width>=[0-9.]+(?:px|rem)\)\{")


def fetch(path: str) -> str:
    url = f"https://cdn.jsdelivr.net/npm/daisyui@{VERSION}/{path}"
    with urllib.request.urlopen(url, timeout=30) as response:
        return response.read().decode("utf-8")


def drop_width_variants(css: str) -> str:
    """Remove each `@media (width>=…){…}` block, matching braces."""
    out, start = [], 0
    while match := WIDTH_MEDIA.search(css, start):
        out.append(css[start : match.start()])
        depth, i = 1, match.end()
        while depth:
            depth += {"{": 1, "}": -1}.get(css[i], 0)
            i += 1
        start = i
    out.append(css[start:])
    return "".join(out)


def strip_banner(css: str) -> str:
    return re.sub(r"^/\*!.*?\*/\s*", "", css, flags=re.S)


def main() -> None:
    parts = [f"base/{name}.css" for name in BASE]
    parts += [f"components/{name}.css" for name in COMPONENTS]
    parts += [f"utilities/{name}.css" for name in UTILITIES]
    body = "\n".join(drop_width_variants(strip_banner(fetch(part))) for part in parts)
    header = (
        f"/*! daisyUI {VERSION} - MIT License - https://daisyui.com\n"
        f"   Subset built by scripts/vendor_daisyui.py: {', '.join(BASE + COMPONENTS + UTILITIES)}. */\n"
    )
    OUT.write_text(header + body + "\n")
    print(f"wrote {OUT} ({OUT.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
