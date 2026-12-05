"""The studio server. Run:  .venv/bin/python -m studio.server

It listens on this Mac only (127.0.0.1). It serves the web app, the media
(with byte ranges, so the player can seek), and the project API.
Long work (ingest, speech to text, render) runs on one worker thread.
"""
import os
import queue
import subprocess
import threading
import time
import traceback
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file, send_from_directory

from . import aleph, media, render, store, transcribe

ROOT = store.ROOT
WEB = Path(__file__).resolve().parent / "web"
PORT = int(os.environ.get("STUDIO_PORT", 4747))
app = Flask(__name__, static_folder=None)

jobs = {}                      # id -> {id, kind, label, status, progress, result, error}
work = queue.Queue()


def submit(kind, label, fn):
    job = {"id": store.new_id("job"), "kind": kind, "label": label, "status": "waiting",
           "progress": "", "result": None, "error": None, "ts": time.time()}
    jobs[job["id"]] = job
    work.put((job, fn))
    return job


def worker():
    while True:
        job, fn = work.get()
        job["status"] = "running"
        try:
            job["result"] = fn(lambda text: job.__setitem__("progress", text))
            job["status"] = "done"
        except Exception as err:  # a failed job must never stop the queue
            traceback.print_exc()
            job["status"], job["error"] = "failed", str(err)
            store.log("studio", f"{job['label']} failed: {err}")


# ---------- project API ----------

@app.get("/api/project")
def get_project():
    return jsonify(store.snapshot())


@app.get("/api/revs")
def get_revs():
    live = [j for j in jobs.values() if j["status"] in ("waiting", "running") or time.time() - j["ts"] < 600]
    return jsonify({"revs": store.load()["revs"], "jobs": sorted(live, key=lambda j: j["ts"])})


@app.get("/api/section/<name>")
def get_section(name):
    doc = store.snapshot()
    if name not in store.SECTIONS:
        abort(404)
    return jsonify({"rev": doc["revs"][name], "value": doc[name]})


@app.put("/api/section/<name>")
def put_section(name):
    if name not in store.SECTIONS:
        abort(404)
    body = request.get_json()
    ok, rev, value = store.save_section(name, body["value"], body.get("rev"))
    return (jsonify({"ok": ok, "rev": rev, "value": None if ok else value}), 200 if ok else 409)


@app.post("/api/inbox")
def post_inbox():
    """A request for Claude. It waits on disk until you say "check the inbox" to Claude Code."""
    body = request.get_json()
    entry = {"id": store.new_id("ask"), "ts": time.time(), "who": body.get("who", "you"),
             "about": body.get("about") or {}, "text": body["text"].strip(), "status": "open", "reply": ""}
    store.mutate("inbox", lambda items: items.append(entry))
    return jsonify(entry)


@app.post("/api/open-folder")
def post_open_folder():
    """Show one of the studio's own folders in Finder. Only names from the fixed list work."""
    name = (request.get_json() or {}).get("name")
    if name not in ("raw", "sounds", "images", "renders", "exports", "generated"):
        abort(404)
    (ROOT / name).mkdir(exist_ok=True)
    subprocess.run(["open", str(ROOT / name)])
    return jsonify({"ok": True})


@app.post("/api/log")
def post_log():
    body = request.get_json()
    return jsonify(store.log(body.get("who", "claude"), body["text"]))


# ---------- jobs ----------

@app.post("/api/ingest")
def post_ingest():
    found = media.find_new_clips()
    def clip_or_sound(progress, path):
        try:
            return media.ingest(path, progress)
        except RuntimeError as err:                    # a .mov or .mp4 that holds only sound
            if "no video stream" not in str(err):
                raise
            return media.ingest_sound(path, progress)
    for path in found:
        submit("ingest", f"Ingest {path.name}", lambda progress, p=path: clip_or_sound(progress, p))
    sounds = media.find_new_sounds()
    for path in sounds:
        submit("ingest", f"Sound {path.name}", lambda progress, p=path: media.ingest_sound(p, progress))
    images = media.find_new_images()
    for path in images:
        submit("ingest", f"Image {path.name}", lambda progress, p=path: media.ingest_image(p, progress))
    return jsonify({"queued": len(found), "sounds": len(sounds), "images": len(images), "skipped": media.unknown_files()})


@app.post("/api/extract-sound")
def post_extract_sound():
    clip = request.get_json()["clip"]
    return jsonify(submit("extract", "Extract the sound", lambda progress: media.extract_sound(clip, progress)))


@app.post("/api/detach-sound")
def post_detach_sound():
    cut = request.get_json()["cut"]
    return jsonify(submit("extract", "Detach the sound", lambda progress: media.detach_sound(cut, progress)))


@app.post("/api/align-sound")
def post_align_sound():
    item = request.get_json()["item"]
    return jsonify(submit("align", "Line up the sound", lambda progress: media.align_sound(item, progress)))


@app.post("/api/transcribe")
def post_transcribe():
    body = request.get_json()
    doc = store.load()
    ids = [body["clip"]] if body.get("clip") else [c for c, v in doc["clips"].items() if not v.get("transcript")]

    def task(progress, cid):
        transcribe.transcribe(cid, progress)
        return transcribe.propose_cuts(cid) if body.get("propose", True) else 0
    for cid in ids:
        submit("transcribe", f"Transcribe {doc['clips'][cid]['name']}", lambda progress, c=cid: task(progress, c))
    return jsonify({"queued": len(ids)})


@app.post("/api/render")
def post_render():
    body = request.get_json()
    quality, scene = body.get("quality", "draft"), body.get("scene")
    job = submit("render", f"Render {quality}", lambda progress: render.render(quality, scene, progress))
    return jsonify(job)


@app.post("/api/reprocess")
def post_reprocess():
    """Rebuild colour copy, proxy and thumbnail for clips (all, or the HDR ones that lack a colour copy)."""
    body = request.get_json(silent=True) or {}
    doc = store.load()
    todo = [c for c in doc["clips"].values() if (ROOT / c["file"]).exists()
            and (body.get("all") or (c.get("hdr") and not c.get("sdr")))]
    for clip in todo:
        submit("ingest", f"Improve colour of {clip['name']}",
               lambda progress, c=clip: media.prepare(c["id"], ROOT / c["file"], progress))
    return jsonify({"queued": len(todo)})


@app.get("/api/aleph/balance")
def get_aleph_balance():
    return jsonify({**aleph.balance(), "perSecond": aleph.CREDITS_PER_SECOND, "minimum": aleph.MIN_CREDITS, "usdPerCredit": aleph.USD_PER_CREDIT})


@app.post("/api/aleph/send")
def post_aleph_send():
    """Spends Runway credits. One call is one edit; nothing here retries."""
    body = request.get_json()
    try:
        return jsonify(aleph.send(body["cut"], body.get("prompt", "")))
    except RuntimeError as err:
        return jsonify({"error": str(err)}), 400


@app.post("/api/aleph/cancel")
def post_aleph_cancel():
    try:
        aleph.cancel(request.get_json()["id"])
        return jsonify({"ok": True})
    except RuntimeError as err:
        return jsonify({"error": str(err)}), 400


@app.post("/api/export-cut")
def post_export_cut():
    cut = request.get_json()["cut"]
    return jsonify(submit("export", "Export for Aleph", lambda progress: media.export_for_aleph(cut, progress)))


@app.post("/api/adopt-edit")
def post_adopt_edit():
    body = request.get_json()
    return jsonify(submit("adopt", "Use the edited version", lambda progress: media.adopt_edit(body["cut"], body["clip"], progress)))


# ---------- media and the web app ----------

def _inside(base, name):
    path = (base / name).resolve()
    if base.resolve() not in path.parents or not path.is_file():
        abort(404)
    return path


@app.get("/media/<kind>/<path:name>")
def get_media(kind, name):
    bases = {"proxy": ROOT / "proxies", "thumb": ROOT / "thumbs", "render": ROOT / "renders",
             "generated": ROOT / "generated", "assets": ROOT / "assets"}
    if kind not in bases:
        abort(404)
    return send_file(_inside(bases[kind], name), conditional=True, max_age=0)


@app.get("/")
def index():
    return send_from_directory(WEB, "index.html", max_age=0)


@app.get("/<path:name>")
def static_files(name):
    return send_from_directory(WEB, name, max_age=0)


def main():
    store.load()
    media.mark_missing()
    aleph.resume()                                  # an edit Runway was working on before a restart
    threading.Thread(target=worker, daemon=True).start()
    print(f"\n  The film studio is running:  http://127.0.0.1:{PORT}\n  Stop it with Ctrl+C.\n")
    app.run(host="127.0.0.1", port=PORT, threaded=True, debug=False)


if __name__ == "__main__":
    main()
