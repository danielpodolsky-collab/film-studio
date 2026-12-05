"""Send one cut to Runway's Aleph 2.0 and bring the result back.

This is the one place where the studio spends money. So:
- The key lives in .secrets/runway.key and is sent ONLY to Runway's API host.
  The upload link and the result link never get it.
- Every send is one explicit click. Nothing retries by itself.
- The Runway task id is written to disk the moment Runway returns it. A restart
  resumes the wait, so a paid result is never lost.
- The result is downloaded at once (Runway's links expire) into generated/aleph/.

API contract read from Runway's OpenAPI file on 2026-11-29:
POST /v1/uploads -> POST /v1/video_to_video (model "aleph2") -> GET /v1/tasks/{id}.
"""
import json
import math
import mimetypes
import os
import threading
import time
import urllib.error
import urllib.request
import uuid

from . import media, store

ROOT = store.ROOT
KEY_FILE = ROOT / ".secrets" / "runway.key"
API = os.environ.get("RUNWAY_API", "https://api.dev.runwayml.com")
VERSION = "2024-11-06"
CREDITS_PER_SECOND, MIN_CREDITS, USD_PER_CREDIT = 28, 56, 0.01      # Runway's pricing page, read 2026-11-29
OUT = ROOT / "generated" / "aleph"
POLL_S = 6
_balance = {"at": 0.0, "value": None, "error": None}


def has_key():
    return KEY_FILE.is_file()


def estimate(seconds):
    credits = max(MIN_CREDITS, math.ceil(seconds * CREDITS_PER_SECOND))
    return {"credits": credits, "usd": round(credits * USD_PER_CREDIT, 2)}


def _api(method, path, body=None, timeout=60):
    """One call to Runway's API host, with the key. Returns parsed JSON (or None for an empty answer)."""
    key = KEY_FILE.read_text().strip()
    req = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Bearer " + key, "X-Runway-Version": VERSION,
                                          "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            raw = res.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", "replace")[:2000]
        try:
            body = json.loads(detail)
            detail = body.get("error", detail) + (f" {json.dumps(body['issues'], ensure_ascii=False)[:300]}" if body.get("issues") else "")   # Runway's own reason
        except Exception:
            pass
        raise RuntimeError(f"Runway said no ({err.code}): {detail}") from None
    except urllib.error.URLError:
        raise RuntimeError("Could not reach Runway. Check the internet connection.") from None


def balance():
    """Credits left in the Runway account. Asked at most once a minute."""
    if time.time() - _balance["at"] > 60:
        _balance["at"] = time.time()
        try:
            _balance.update(value=_api("GET", "/v1/organization")["creditBalance"], error=None)
        except Exception as err:
            _balance.update(value=None, error=str(err))
    return {"credits": _balance["value"], "error": _balance["error"], "hasKey": has_key()}


def _upload(path):
    """Give Runway the file. Step 1 asks the API for an upload link. Step 2 posts the file to that link, WITHOUT the key."""
    ticket = _api("POST", "/v1/uploads", {"filename": path.name, "type": "ephemeral"})
    boundary = "----studio" + uuid.uuid4().hex
    parts = []
    for name, value in ticket["fields"].items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{path.name}"\r\n'
                 f'Content-Type: {mimetypes.guess_type(path.name)[0] or "application/octet-stream"}\r\n\r\n'.encode() + path.read_bytes() + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    req = urllib.request.Request(ticket["uploadUrl"], method="POST", data=b"".join(parts),
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    try:
        urllib.request.urlopen(req, timeout=600).read()
    except urllib.error.HTTPError as err:
        raise RuntimeError(f"The upload to Runway failed ({err.code}).") from None
    return ticket["runwayUri"]


def _probe_seconds(path):
    return float(media.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)]).strip())


def _update(job_id, **fields):
    def put(jobs):
        for job in jobs:
            if job["id"] == job_id:
                job.update(fields)
    store.mutate("aleph", put)


def send(cut_id, prompt):
    """Start one Aleph edit of one cut. Returns the job at once; the work runs on its own thread."""
    if not has_key():
        raise RuntimeError("No Runway key is saved yet.")
    prompt = (prompt or "").strip()
    if not prompt:
        raise RuntimeError("Write what Aleph should change first.")
    if len(prompt) > 1000:
        raise RuntimeError("The prompt is over Runway's limit of 1000 characters.")
    doc = store.snapshot()
    cut = next(c for c in doc["cuts"] if c["id"] == cut_id)
    _, seconds = media.aleph_window(cut, doc["clips"][cut["clip"]])    # what is sent: at least 2 s (Runway's minimum)
    job = {"id": store.new_id("aleph"), "cut": cut_id, "prompt": prompt, "seconds": round(seconds, 2),
           "estimate": estimate(seconds), "status": "preparing", "task": None, "progress": 0, "credits": None,
           "file": None, "clip": None, "error": None, "ts": time.time()}
    store.mutate("aleph", lambda jobs: jobs.append(job))
    threading.Thread(target=_run, args=(job["id"], cut_id, prompt), daemon=True).start()
    return job


def _run(job_id, cut_id, prompt):
    try:
        export = ROOT / media.export_for_aleph(cut_id, reveal=False)
        _update(job_id, status="uploading")
        uri = _upload(export)
        body = {"model": "aleph2", "videoUri": uri, "promptText": prompt}
        cut = next(c for c in store.snapshot()["cuts"] if c["id"] == cut_id)
        if cut.get("alephPublicFigures") == "low":                        # Runway's documented setting: less strict about
            body["contentModeration"] = {"publicFigureThreshold": "low"}  # recognizable people. Set per cut, only on the owner's word.
        frames = [k for k in cut.get("alephKeyframes") or [] if (ROOT / k["file"]).is_file()][:5]
        if frames:                                                        # pictures of the wanted edit, at given seconds
            _update(job_id, status="uploading the keyframes")
            whole = math.floor(_probe_seconds(export))                   # Runway: a keyframe may sit at most at the input's whole seconds
            body["keyframes"] = [{"uri": _upload(ROOT / k["file"]), "seconds": round(min(float(k["seconds"]), whole), 3)} for k in frames]
        task = _api("POST", "/v1/video_to_video", body)
        _update(job_id, status="running", task=task["id"])            # on disk before anything else: this id is the paid work
        store.log("studio", f"Aleph is working on a {export.name} edit. Runway task {task['id'][:8]}.")
        _wait(job_id, task["id"])
    except Exception as err:
        _update(job_id, status="failed", error=str(err))
        store.log("studio", f"The Aleph edit did not start: {err}")


def _wait(job_id, task_id):
    """Ask Runway every few seconds until the task ends, then download the result."""
    misses = 0
    while True:
        time.sleep(POLL_S)
        try:
            task = _api("GET", f"/v1/tasks/{task_id}")
            misses = 0
        except Exception as err:
            misses += 1
            if misses >= 20:
                _update(job_id, status="failed", error=f"Lost contact with Runway: {err}. The task id is kept; restart the studio to try again.")
                return
            continue
        status = task["status"]
        if status in ("PENDING", "THROTTLED", "RUNNING"):
            _update(job_id, progress=round(float(task.get("progress") or 0), 2), status="waiting in Runway's queue" if status != "RUNNING" else "running")
        elif status == "SUCCEEDED":
            try:
                OUT.mkdir(parents=True, exist_ok=True)
                dest = OUT / f"{job_id}.mp4"
                with urllib.request.urlopen(task["output"][0], timeout=600) as res:       # the result link: no key
                    dest.write_bytes(res.read())
                clip = media.ingest(dest)
                _update(job_id, status="done", progress=1, credits=(task.get("cost") or {}).get("credits"),
                        file=dest.relative_to(ROOT).as_posix(), clip=clip)
                store.log("studio", "An Aleph edit is back. Select its cut and choose «Use an edited version».")
            except Exception as err:
                _update(job_id, status="failed", error=f"Runway finished, but the download failed: {err}. Restart the studio to fetch it again.")
            return
        else:                                                                             # FAILED or CANCELLED
            _update(job_id, status="failed" if status == "FAILED" else "cancelled",
                    error=task.get("failure") or task.get("failureCode") or status, credits=(task.get("cost") or {}).get("credits"))
            return


def cancel(job_id):
    job = next(j for j in store.load()["aleph"] if j["id"] == job_id)
    if job.get("task") and job["status"] not in ("done", "failed", "cancelled"):
        _api("DELETE", f"/v1/tasks/{job['task']}")
        _update(job_id, status="cancelled", error="Cancelled by you. Runway does not refund a task that was already running.")


def resume():
    """After a restart: pick up every edit that Runway may still be working on, or whose download failed."""
    if not has_key():
        return
    for job in store.load()["aleph"]:
        unfinished = job["status"] in ("running", "waiting in Runway's queue") or (job["status"] == "failed" and "Restart the studio" in (job.get("error") or ""))
        if job.get("task") and unfinished:
            _update(job["id"], status="running", error=None)
            threading.Thread(target=_wait, args=(job["id"], job["task"]), daemon=True).start()
