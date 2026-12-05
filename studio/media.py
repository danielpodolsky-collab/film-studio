"""Raw clips in, browser-safe proxies out.

Phone footage is often HEVC, 10-bit HDR and variable frame rate. A browser
cannot seek that reliably, so each clip gets a small H.264 / 8-bit / constant
30 fps proxy. Cut times are always seconds of the ORIGINAL clip. The proxy keeps
the same clock, so a time in the preview is the same time in the final render.
"""
import hashlib
import json
import os
import subprocess
from pathlib import Path

from . import store

ROOT = store.ROOT
RAW = ROOT / "raw"
PROXIES = ROOT / "proxies"
THUMBS = ROOT / "thumbs"
VIDEO_EXT = {".mov", ".mp4", ".m4v", ".mkv", ".avi", ".mts", ".webm"}
HDR_TRANSFERS = {"arib-std-b67", "smpte2084"}


def run(cmd):
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip().splitlines()[-1] if proc.stderr.strip() else "command failed")
    return proc.stdout


def probe(path):
    """Ask ffprobe what the file is: size, length, frame rate, HDR, audio."""
    out = run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)])
    info = json.loads(out)
    video = next((s for s in info["streams"] if s["codec_type"] == "video"), None)
    audio = [s for s in info["streams"] if s["codec_type"] == "audio"]
    if video is None:
        raise RuntimeError("no video stream")
    width, height = video["width"], video["height"]
    rotation = 0
    for side in video.get("side_data_list", []):
        if "rotation" in side:
            rotation = int(side["rotation"])
    if abs(rotation) in (90, 270):
        width, height = height, width
    num, den = (video.get("avg_frame_rate") or "30/1").split("/")
    fps = float(num) / float(den) if float(den) else 30.0
    return {
        "dur": float(info["format"]["duration"]),
        "w": width, "h": height, "fps": round(fps, 3),
        "vcodec": video["codec_name"],
        "hdr": video.get("color_transfer") in HDR_TRANSFERS or video.get("color_primaries") == "bt2020",
        "has_audio": bool(audio), "audio_streams": len(audio),
    }


def sdr_filters(hdr):
    """Filters that turn HDR phone video into normal 8-bit colour."""
    if not hdr:
        return ["format=yuv420p"]
    return ["colorspace=all=bt709:iall=bt2020:itrc=bt2020-10:format=yuv420p"]


GENERATED = ROOT / "generated"
SDR = ROOT / "sdr"


def make_sdr(path, cid, info, progress=lambda text: None):
    """HDR phone clip -> normal colour, with Apple's own converter.

    Apple's result is the look the phone itself shows. Our ffmpeg chain came out
    brighter and flatter on real footage (measured 2026-11-29), so it is only the fallback.
    """
    SDR.mkdir(exist_ok=True)
    dest = SDR / f"{cid}.mov"
    progress(f"converting HDR colour for {path.name}")
    proc = subprocess.run(["avconvert", "--preset", "Preset1920x1080", "--source", str(path),
                           "--output", str(dest), "--replace"], capture_output=True, text=True)
    try:
        ok = proc.returncode == 0 and abs(probe(dest)["dur"] - info["dur"]) < 0.1
    except Exception:
        ok = False
    return dest.relative_to(ROOT).as_posix() if ok else None


def source_file(clip):
    """The file a render reads: the colour-converted copy when one exists, else the original."""
    sdr = clip.get("sdr")
    return ROOT / sdr if sdr and (ROOT / sdr).exists() else ROOT / clip["file"]


def source_filters(clip):
    converted = clip.get("sdr") and (ROOT / clip["sdr"]).exists()
    return ["format=yuv420p"] if converted else sdr_filters(clip.get("hdr"))


def mark_missing():
    """Flag every clip whose file is gone (moved, renamed or deleted)."""
    def flag(clips):
        for clip in clips.values():
            clip["missing"] = not (ROOT / clip["file"]).exists()
    store.mutate("clips", flag)


def clip_id_for(path):
    """c-... for a raw clip, g-... for a generated one (an AI shot or a built screen)."""
    base, prefix = (GENERATED, "g") if GENERATED in path.parents else (RAW, "c")
    rel = path.relative_to(base).as_posix()
    safe = "".join(ch if ch.isalnum() else "-" for ch in rel.rsplit(".", 1)[0]).strip("-").lower()
    cid = f"{prefix}-{safe}"
    if len(cid) > 60:                      # a long folder name must not cut off the file's own name
        cid = f"{cid[:51]}-{hashlib.sha1(rel.encode()).hexdigest()[:8]}"
    return cid


def find_new_clips():
    """New video files. A file that only moved is re-linked to its clip, never ingested twice."""
    clips = store.load()["clips"]
    known = {c["file"] for c in clips.values()} | {s["file"] for s in store.load()["sounds"].values()}
    lost = [c for c in clips.values() if not (ROOT / c["file"]).exists()]
    found = []
    for path in sorted(RAW.rglob("*")) + sorted(GENERATED.rglob("*")):
        base = GENERATED if GENERATED in path.parents else RAW
        skipped = any(part.startswith(("_", ".")) for part in path.relative_to(base).parts)   # _test, .DS_Store
        if path.suffix.lower() in VIDEO_EXT and not skipped:
            rel = path.relative_to(ROOT).as_posix()
            if rel in known:
                continue
            twin = next((c for c in lost if pathlib_name(c["file"]) == path.name
                         and c.get("size") in (None, path.stat().st_size)), None)
            if twin:                                   # same file, new folder: keep the clip and its cuts
                lost.remove(twin)
                folder = path.parent.relative_to(base).as_posix()
                store.mutate("clips", lambda cs, t=twin["id"], r=rel, f=folder: cs[t].update(
                    {"file": r, "folder": "" if f == "." else f, "missing": False}))
                store.log("studio", f"{path.name} moved. Its clip and cuts follow it.")
            else:
                found.append(path)
    mark_missing()
    return found


def pathlib_name(rel):
    return Path(rel).name


def ingest(path, progress=lambda text: None):
    """One raw clip -> probe, proxy, thumbnail, waveform, project entry."""
    cid = clip_id_for(path)
    rel = path.relative_to(ROOT).as_posix()
    return prepare(cid, path, progress)


def prepare(cid, path, progress=lambda text: None):
    """Probe a clip and (re)build its colour copy, proxy, thumbnail and waveform. Keeps its transcript."""
    rel = path.relative_to(ROOT).as_posix()
    info = probe(path)
    old = store.load()["clips"].get(cid) or {}
    folder = path.parent.relative_to(GENERATED if GENERATED in path.parents else RAW).as_posix()
    entry = {"id": cid, "file": rel, "name": path.stem, "folder": "" if folder == "." else folder,
             "status": "ingesting", **info, "transcript": old.get("transcript"), "size": path.stat().st_size,
             "generated": GENERATED in path.parents, "missing": False, "sdr": None}
    if info["hdr"]:
        entry["sdr"] = make_sdr(path, cid, info, progress)
    store.mutate("clips", lambda clips: clips.__setitem__(cid, entry))

    PROXIES.mkdir(exist_ok=True)
    THUMBS.mkdir(exist_ok=True)
    proxy = PROXIES / f"{cid}.mp4"
    progress(f"proxy for {path.name}")
    vf = source_filters(entry) + ["scale=-2:540", "fps=30"]
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(source_file(entry)),
           "-map", "0:v:0", "-vf", ",".join(vf),
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "25", "-g", "15", "-bf", "0"]
    if info["has_audio"]:
        cmd += ["-map", "0:a:0", "-c:a", "aac", "-ac", "2", "-ar", "48000", "-b:a", "128k"]
    cmd += ["-movflags", "+faststart", str(proxy)]
    run(cmd)

    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", str(min(1.0, info["dur"] / 2)),
         "-i", str(proxy), "-frames:v", "1", "-vf", "scale=384:-2", str(THUMBS / f"{cid}.jpg")])
    if info["has_audio"]:
        run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(proxy), "-filter_complex",
             "aformat=channel_layouts=mono,showwavespic=s=1600x120:colors=0xffb23e", "-frames:v", "1",
             str(THUMBS / f"{cid}-wave.png")])

    def done(clips):
        clips[cid]["status"] = "ready"
    store.mutate("clips", done)
    store.log("studio", f"Clip ready: {path.name} ({info['dur']:.1f} s{', HDR converted' if info['hdr'] else ''})")
    return cid


EXPORTS = ROOT / "exports"
ALEPH_MIN_S, ALEPH_MAX_S = 2.0, 30.0     # Runway's input rule for Aleph 2.0 (docs read 2026-11-29)


def aleph_window(cut, clip):
    """The stretch of the raw clip that goes to Aleph: (start, length). Runway takes 2 to 30 s.
    A shorter cut sends 2 s centred on it; only the cut's own part of the result comes back onto the film."""
    if cut.get("freeze"):
        raise RuntimeError("A freeze frame cannot go to Aleph. Send the cut it was frozen from.")
    dur = cut["out"] - cut["in"]
    if dur > ALEPH_MAX_S:
        raise RuntimeError(f"Aleph takes at most 30 seconds. This cut is {dur:.1f} s. Split it first.")
    if dur >= ALEPH_MIN_S:
        return cut["in"], dur
    if clip["dur"] < ALEPH_MIN_S:
        raise RuntimeError(f"The raw clip itself is only {clip['dur']:.1f} s, and Aleph needs at least 2 s.")
    start = min(max(0.0, cut["in"] - (ALEPH_MIN_S - dur) / 2), clip["dur"] - ALEPH_MIN_S)
    return round(start, 3), ALEPH_MIN_S


def export_for_aleph(cut_id, progress=lambda text: None, reveal=True):
    """Write one cut as a file Aleph 2.0 accepts: 2-30 s, 30 fps, at most 1080p, H.264, normal colour."""
    doc = store.snapshot()
    cut = next(c for c in doc["cuts"] if c["id"] == cut_id)
    clip = doc["clips"][cut["clip"]]
    start, dur = aleph_window(cut, clip)
    store.mutate("cuts", lambda cuts: [c.__setitem__("alephWindow", {"start": start, "length": dur}) for c in cuts if c["id"] == cut_id])
    EXPORTS.mkdir(exist_ok=True)
    dest = EXPORTS / f"{cut.get('scene') or 'cut'}-{cut_id}.mp4"
    progress(f"exporting {dest.name}")
    vf = source_filters(clip) + ["fps=30", "scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"]
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", f"{start:.4f}", "-t", f"{dur:.4f}",
           "-i", str(source_file(clip)), "-map", "0:v:0", "-vf", ",".join(vf),
           "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p"]
    if clip.get("has_audio"):
        cmd += ["-map", "0:a:0", "-c:a", "aac", "-b:a", "192k"]
    run(cmd + ["-movflags", "+faststart", str(dest)])
    if reveal and not os.environ.get("STUDIO_NO_FINDER"):
        subprocess.run(["open", "-R", str(dest)])                # show the file in Finder
    store.log("studio", f"Exported {dest.name} for Aleph ({dur:.1f} s). Edit it in Runway, then save the result in generated/.")
    return dest.relative_to(ROOT).as_posix()


def adopt_edit(cut_id, edited_id, progress=lambda text: None):
    """Swap a cut's picture for its edited version, and keep the ORIGINAL sound under it.

    An AI edit may come back silent or with changed sound. So the original sound of
    the same stretch is laid under the edited picture, and the cut then points at that file.
    """
    doc = store.snapshot()
    cut = next(c for c in doc["cuts"] if c["id"] == cut_id)
    before = cut.get("before") or {"clip": cut["clip"], "in": cut["in"], "out": cut["out"]}
    original, edited = doc["clips"][before["clip"]], doc["clips"][edited_id]
    window = cut.get("alephWindow") or {}
    # A short cut was sent with extra time around it. Keep only the cut's own part of the edit.
    lead = before["in"] - window["start"] if window and abs(edited["dur"] - window["length"]) < 0.35 else 0.0
    lead = max(0.0, lead)
    dur = min(edited["dur"] - lead, before["out"] - before["in"])
    dest = GENERATED / "with-sound" / f"{cut_id}-{edited['name']}.mp4"
    dest.parent.mkdir(parents=True, exist_ok=True)
    progress("laying the original sound under the edited picture")
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-ss", f"{lead:.4f}", "-t", f"{dur:.4f}", "-i", str(ROOT / edited["file"])]
    if original.get("has_audio"):
        cmd += ["-ss", f"{before['in']:.4f}", "-t", f"{dur:.4f}", "-i", str(source_file(original)),
                "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "192k"]
    else:
        cmd += ["-map", "0:v:0"]
    run(cmd + ["-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(dest)])   # re-encode: a cut that starts mid-file must start on its exact frame
    new_id = ingest(dest, progress)

    def swap(cuts):
        for c in cuts:
            if c["id"] == cut_id:
                c.update({"before": before, "clip": new_id, "in": 0.0, "out": dur})
    store.mutate("cuts", swap)

    def resync(items):
        # The edited file starts at the old in-point. So second t of it is second before.in + t of the original.
        for a in items:
            sync = a.get("sync")
            if a.get("anchor", {}).get("cut") == cut_id and sync and sync.get("clip") == before["clip"]:
                a["syncBefore"] = sync
                a["sync"] = {**sync, "clip": new_id, "lag": round(before["in"] + sync["lag"], 3)}
    store.mutate("audio", resync)
    store.log("studio", f"The cut now shows {edited['name']} with the original sound.")
    return new_id


# ---------- sound files (music, effects, a separate recording) ----------
SOUNDS = ROOT / "sounds"
AUDIO_EXT = {".wav", ".mp3", ".m4a", ".aac", ".aif", ".aiff", ".flac", ".ogg", ".caf", ".opus", ".wma", ".amr"}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".heic", ".heif"}
QUIET_EXT = {".json", ".txt", ".md", ".srt", ".pdf"}   # not media to ingest, no need to report


def sound_id_for(path):
    rel = path.relative_to(ROOT).as_posix()
    safe = "".join(ch if ch.isalnum() else "-" for ch in rel.rsplit(".", 1)[0]).strip("-").lower()
    sid = f"a-{safe}"
    return sid if len(sid) <= 60 else f"{sid[:51]}-{hashlib.sha1(rel.encode()).hexdigest()[:8]}"


def find_new_sounds():
    """New sound files. A sound that only moved is re-linked, so its place on the timeline survives."""
    sounds = store.load()["sounds"]
    known = {s["file"] for s in sounds.values()}
    lost = [s for s in sounds.values() if not (ROOT / s["file"]).exists()]
    found = []
    for base in (SOUNDS, RAW, GENERATED):
        for path in sorted(base.rglob("*")) if base.exists() else []:
            skipped = any(part.startswith(("_", ".")) for part in path.relative_to(base).parts)
            rel = path.relative_to(ROOT).as_posix()
            if path.suffix.lower() not in AUDIO_EXT or skipped or rel in known:
                continue
            twin = next((s for s in lost if Path(s["file"]).name == path.name and s.get("size") in (None, path.stat().st_size)), None)
            if twin:
                lost.remove(twin)
                store.mutate("sounds", lambda ss, t=twin["id"], r=rel, p=path: ss[t].update(
                    {"file": r, "folder": p.parent.relative_to(ROOT).as_posix(), "missing": False}))
                store.log("studio", f"{path.name} moved. Its place on the timeline follows it.")
            else:
                found.append(path)
    store.mutate("sounds", lambda ss: [s.__setitem__("missing", not (ROOT / s["file"]).exists()) for s in ss.values()])
    return found


def unknown_files():
    """Files in the media folders that the studio cannot use. A scan names them, so nothing is ignored silently."""
    out = []
    for base in (SOUNDS, RAW, GENERATED, IMAGES):
        for path in sorted(base.rglob("*")) if base.exists() else []:
            hidden = any(part.startswith(("_", ".")) for part in path.relative_to(base).parts)
            if path.is_file() and not hidden and path.suffix.lower() not in VIDEO_EXT | AUDIO_EXT | IMAGE_EXT | QUIET_EXT:
                out.append(path.relative_to(ROOT).as_posix())
    return out


def ingest_sound(path, progress=lambda text: None):
    """One sound file -> length, a small copy the browser can play, a waveform picture."""
    sid = sound_id_for(path)
    info = json.loads(run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", str(path)]))
    PROXIES.mkdir(exist_ok=True)
    THUMBS.mkdir(exist_ok=True)
    progress(f"preparing {path.name}")
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(path), "-vn", "-c:a", "aac", "-ac", "2",
         "-ar", "48000", "-b:a", "160k", str(PROXIES / f"{sid}.m4a")])
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(path), "-filter_complex",
         "aformat=channel_layouts=mono,showwavespic=s=1600x120:colors=0x6fb7ff", "-frames:v", "1", str(THUMBS / f"{sid}-wave.png")])
    folder = path.parent.relative_to(ROOT).as_posix()
    entry = {"id": sid, "file": path.relative_to(ROOT).as_posix(), "name": path.stem, "folder": folder,
             "dur": float(info["format"]["duration"]), "size": path.stat().st_size, "missing": False}
    store.mutate("sounds", lambda sounds: sounds.__setitem__(sid, entry))
    store.log("studio", f"Sound ready: {path.name} ({entry['dur']:.1f} s)")
    return sid


def _envelope(path, rate=200, limit_s=900):
    """How loud a file is over time, 200 values per second. Two microphones hear the
    same claps and words at the same moments, so their loudness curves line up."""
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-t", str(limit_s), "-i", str(path), "-vn", "-f", "f32le",
                          "-ac", "1", "-ar", "8000", "-"], capture_output=True, check=True).stdout
    x = np.abs(np.frombuffer(raw, dtype=np.float32))
    step = 8000 // rate
    env = x[: len(x) // step * step].reshape(-1, step).mean(axis=1)
    env = np.log1p(env * 50)
    return (env - env.mean()) / (env.std() + 1e-9), rate


def find_lag(clip_path, sound_path):
    """Where does the sound file match the clip's own sound?

    Returns (lag, score). lag is in seconds: a moment at second t of the clip is at
    second t + lag of the sound file. score above about 6 means a clear match.
    """
    import numpy as np
    a, rate = _envelope(clip_path)
    b, _ = _envelope(sound_path)
    n = 1 << int(np.ceil(np.log2(len(a) + len(b))))
    corr = np.fft.irfft(np.fft.rfft(b, n) * np.conj(np.fft.rfft(a, n)), n)     # slide one curve over the other
    k = int(np.argmax(corr))
    score = float((corr[k] - corr.mean()) / (corr.std() + 1e-9))
    lag = (k if k < n // 2 else k - n) / rate
    return round(lag, 3), round(score, 1)


def align_sound(item_id, progress=lambda text: None):
    """Line a placed sound up with the own sound of the cut it sits on."""
    doc = store.snapshot()
    item = next(a for a in doc["audio"] if a["id"] == item_id)
    cut = next(c for c in doc["cuts"] if c["id"] == item.get("anchor", {}).get("cut"))
    clip, sound = doc["clips"][cut["clip"]], doc["sounds"][item["sound"]]
    if not clip.get("has_audio"):
        raise RuntimeError("This clip has no sound of its own, so there is nothing to line up with.")
    progress(f"listening to {clip['name']} and {sound['name']}")
    lag, score = find_lag(source_file(clip), ROOT / sound["file"])
    if score < 6:
        raise RuntimeError(f"No clear match between this sound and the clip (score {score}). Place it by hand.")

    def put(items):
        for a in items:
            if a["id"] == item_id:
                a["sync"] = {"clip": clip["id"], "lag": lag, "score": score}
    store.mutate("audio", put)
    store.log("studio", f"{sound['name']} is lined up with {clip['name']} (shift {lag:+.2f} s, match score {score}).")
    return lag


# ---------- images (a logo, a photo, a screenshot) to lay on the film ----------
IMAGES = ROOT / "images"
IMAGE_COPIES = GENERATED / "_images"          # the copy the film uses: upright, at most 3840 px, PNG keeps transparency


def image_id_for(path):
    rel = path.relative_to(ROOT).as_posix()
    safe = "".join(ch if ch.isalnum() else "-" for ch in rel.rsplit(".", 1)[0]).strip("-").lower()
    iid = f"i-{safe}"
    return iid if len(iid) <= 60 else f"{iid[:51]}-{hashlib.sha1(rel.encode()).hexdigest()[:8]}"


def find_new_images():
    known = {i["file"] for i in store.load()["images"].values()}
    found = []
    for base in (IMAGES, RAW):
        for path in sorted(base.rglob("*")) if base.exists() else []:
            hidden = any(part.startswith(("_", ".")) for part in path.relative_to(base).parts)
            if path.suffix.lower() in IMAGE_EXT and not hidden and path.relative_to(ROOT).as_posix() not in known:
                found.append(path)
    return found


def ingest_image(path, progress=lambda text: None):
    """One image -> an upright copy the browser and ffmpeg both read the same way, and a project entry."""
    from PIL import Image, ImageOps
    iid = image_id_for(path)
    IMAGE_COPIES.mkdir(parents=True, exist_ok=True)
    progress(f"preparing {path.name}")
    src = path
    if path.suffix.lower() in (".heic", ".heif"):                   # iPhone photos: let macOS turn them into PNG first
        src = IMAGE_COPIES / f"{iid}-from-heic.png"
        run(["sips", "-s", "format", "png", str(path), "--out", str(src)])
    img = ImageOps.exif_transpose(Image.open(src))                  # a phone photo stays upright in the render too
    img.thumbnail((3840, 3840))
    alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
    dest = IMAGE_COPIES / (f"{iid}.png" if alpha or path.suffix.lower() == ".png" else f"{iid}.jpg")
    (img.convert("RGBA") if dest.suffix == ".png" else img.convert("RGB")).save(dest, **({} if dest.suffix == ".png" else {"quality": 92}))
    if src != path:
        src.unlink()
    entry = {"id": iid, "file": path.relative_to(ROOT).as_posix(), "copy": dest.relative_to(ROOT).as_posix(), "name": path.stem,
             "folder": path.parent.relative_to(ROOT).as_posix(), "w": img.width, "h": img.height}
    store.mutate("images", lambda images: images.__setitem__(iid, entry))
    store.log("studio", f"Image ready: {path.name} ({img.width} x {img.height})")
    return iid


# ---------- extract the sound of a video ----------
def extract_sound(clip_id, progress=lambda text: None):
    """The whole sound of one clip as its own file in sounds/extracted/ (WAV, no quality lost). Returns the sound id.
    The clip's original file is read; it is never changed. A second call reuses the same file."""
    doc = store.snapshot()
    clip = doc["clips"][clip_id]
    if not clip.get("has_audio"):
        raise RuntimeError(f"{clip['name']} has no sound to extract.")
    folder = (clip.get("folder") or "").replace("/", "-")
    dest = SOUNDS / "extracted" / f"{(folder + ' ') if folder else ''}{clip['name']}.wav"
    sid = sound_id_for(dest)
    if sid in doc["sounds"] and dest.exists():
        return sid
    dest.parent.mkdir(parents=True, exist_ok=True)
    progress(f"extracting the sound of {clip['name']}")
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(ROOT / clip["file"]), "-map", "0:a:0", "-vn",
         "-c:a", "pcm_s16le", "-ar", "48000", str(dest)])
    return ingest_sound(dest, progress)


def detach_sound(cut_id, progress=lambda text: None):
    """Lay a cut's own sound under it as a separate bar, on the same frames, and turn the clip's own sound off."""
    doc = store.snapshot()
    cut = next(c for c in doc["cuts"] if c["id"] == cut_id)
    if cut.get("freeze"):
        raise RuntimeError("A freeze frame has no sound to detach.")
    sid = extract_sound(cut["clip"], progress)
    speed = float(cut.get("speed") or 1)
    gain = float(cut.get("volume", 1) or 1)
    item = {"id": store.new_id("snd"), "kind": "sound", "sound": sid, "title": f"{doc['clips'][cut['clip']]['name']} (detached)",
            "gain": gain, "fi": 0, "fo": 0, "anchor": {"cut": cut_id}, "offset": 0}
    if abs(speed - 1.0) < 1e-6:
        item.update({"in": round(cut["in"], 3), "dur": round(cut["out"] - cut["in"], 3)})     # a free bar: split, move, trim it
    else:
        item.update({"in": 0, "dur": None, "sync": {"clip": cut["clip"], "lag": 0.0, "score": None}})   # follows the cut's speed
    store.mutate("audio", lambda items: items.append(item))

    def mute(cuts):
        for c in cuts:
            if c["id"] == cut_id:
                c["volBefore"] = c.get("volume", 1) or 1
                c["volume"] = 0
    store.mutate("cuts", mute)
    store.log("studio", f"Detached the sound of a cut: it is now the blue bar «{item['title']}».")
    return item["id"]
