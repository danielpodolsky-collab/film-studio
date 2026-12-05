"""The project file: one JSON document, one writer.

The server is the only process that writes project.json. The browser and
Claude both change it through the HTTP API. Each top-level section has its own
revision number, so an edit to the script never collides with a clip ingest.
Every save also drops a snapshot into project/history/ (the undo of last resort).
"""
import json
import os
import shutil
import threading
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROJECT = ROOT / "project" / "project.json"
HISTORY = ROOT / "project" / "history"

# Sections the browser and Claude may replace as a whole.
SECTIONS = ("film", "scenes", "cast", "clips", "sounds", "images", "cuts", "overlays", "audio",
            "moments", "rulings", "inbox", "log", "aleph")
KEEP_SNAPSHOTS = 1500
KEEP = ROOT / "project" / "keep"            # one copy per hour of work, never removed
SNAPSHOT_EVERY_S = 20

_lock = threading.RLock()
_doc = None
_last_snapshot = 0.0


def new_id(prefix):
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


# The folders the studio reads from and writes to. They start empty and stay out of git.
FOLDERS = ("raw", "sounds", "images", "generated", "proxies", "thumbs", "sdr", "renders", "exports", "models", "assets", "project")


def blank_project():
    """A new, empty film: one empty scene, nothing else. Rename it and add scenes in the studio."""
    return {
        "film": {"title": "הסרט שלי", "fps": 30, "width": 1920, "height": 1080,
                 "language": "he", "speech_model": "large-v3-turbo", "theme": "studio"},
        "scenes": [{"id": "s1", "title": "סצנה 1", "lines": []}],
        "cast": [], "clips": {}, "sounds": {}, "images": {}, "cuts": [], "overlays": [], "audio": [],
        "moments": [], "rulings": [], "inbox": [], "log": [], "aleph": [],
    }


def load():
    """Read the project from disk once and keep it in memory. The first start writes a blank project."""
    global _doc
    with _lock:
        if _doc is None:
            for name in FOLDERS:
                (ROOT / name).mkdir(exist_ok=True)
            if not PROJECT.exists():
                PROJECT.write_text(json.dumps(blank_project(), ensure_ascii=False, indent=1), encoding="utf-8")
            _doc = json.loads(PROJECT.read_text(encoding="utf-8"))
            _doc.setdefault("revs", {})
            for name in SECTIONS:
                _doc["revs"].setdefault(name, 1)
                _doc.setdefault(name, {} if name in ("clips", "sounds", "images", "film") else [])
        return _doc


def _write():
    """Write atomically, then snapshot (at most one snapshot per 20 s)."""
    global _last_snapshot
    tmp = PROJECT.with_suffix(".tmp")
    tmp.write_text(json.dumps(_doc, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, PROJECT)
    now = time.time()
    if now - _last_snapshot >= SNAPSHOT_EVERY_S:
        _last_snapshot = now
        HISTORY.mkdir(parents=True, exist_ok=True)
        shutil.copy(PROJECT, HISTORY / time.strftime("%Y%m%d-%H%M%S.json"))
        for old in sorted(HISTORY.glob("2*.json"))[:-KEEP_SNAPSHOTS]:
            old.unlink()
        hourly = KEEP / time.strftime("%Y-%m-%d-%Hh.json")
        if not hourly.exists():
            KEEP.mkdir(parents=True, exist_ok=True)
            shutil.copy(PROJECT, hourly)


def snapshot():
    with _lock:
        return json.loads(json.dumps(load()))


def save_section(name, value, base_rev):
    """Replace one section. Refuse the save when the caller edited an old copy.

    Returns (ok, current_rev, current_value).
    """
    if name not in SECTIONS:
        raise KeyError(name)
    with _lock:
        doc = load()
        current = doc["revs"][name]
        if base_rev is not None and base_rev != current:
            return False, current, doc[name]
        doc[name] = value
        doc["revs"][name] = current + 1
        _write()
        return True, current + 1, value


def mutate(name, fn):
    """Change one section in place under the lock (server jobs use this)."""
    with _lock:
        doc = load()
        fn(doc[name])
        doc["revs"][name] += 1
        _write()
        return doc["revs"][name]


def log(who, text):
    entry = {"id": new_id("log"), "ts": time.time(), "who": who, "text": text}
    mutate("log", lambda items: (items.append(entry), items.__delitem__(slice(0, max(0, len(items) - 400)))))
    return entry
