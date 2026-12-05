"""One text box -> one transparent 1920x1080 picture.

This ffmpeg has no text filter. So Chrome draws the text, with the same page code
the preview uses (web/text.html + web/js/textbox.js). What you place in the viewer
is what the render shows, Hebrew included.
"""
import hashlib
import json
import os
import subprocess
import urllib.parse

from . import store

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
CACHE = store.ROOT / "renders" / "cache"
STYLE_KEYS = ("text", "x", "y", "size", "color", "bg", "weight", "align", "font", "outline", "width", "rotate", "rainbow")


def text_png(item):
    style = {k: item.get(k) for k in STYLE_KEYS if k != "rainbow" or item.get(k)}   # old texts keep their cached pictures
    key = hashlib.sha1(json.dumps(style, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]
    dest = CACHE / f"text-{key}.png"
    if dest.exists():
        return dest
    CACHE.mkdir(parents=True, exist_ok=True)
    port = os.environ.get("STUDIO_PORT", "4747")
    url = f"http://127.0.0.1:{port}/text.html#" + urllib.parse.quote(json.dumps(style, ensure_ascii=False))
    subprocess.run([CHROME, "--headless=new", "--hide-scrollbars", "--window-size=1920,1080",
                    "--force-device-scale-factor=1", "--default-background-color=00000000",
                    f"--user-data-dir={CACHE / 'chrome-text'}", "--virtual-time-budget=2500",
                    f"--screenshot={dest}", url], capture_output=True, timeout=60)
    if not dest.exists():
        raise RuntimeError("could not draw a text box (is Google Chrome installed?)")
    return dest
