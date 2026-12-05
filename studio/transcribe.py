"""Speech to text on this Mac, then "which script line is this?" proposals.

The footage never leaves the machine. The model downloads once into models/.
Matches are PROPOSALS: they land on the timeline dashed, and you accept or
reject each one. Manual cutting never needs a transcript.
"""
import difflib
import re

from . import store

ROOT = store.ROOT
MODELS = ROOT / "models"
_model = None
_model_name = None


def _load(name):
    global _model, _model_name
    if _model is None or _model_name != name:
        from faster_whisper import WhisperModel
        _model = WhisperModel(name, device="cpu", compute_type="int8", download_root=str(MODELS))
        _model_name = name
    return _model


def transcribe(clip_id, progress=lambda text: None):
    doc = store.load()
    clip = doc["clips"][clip_id]
    name = doc["film"].get("speech_model", "large-v3-turbo")
    progress(f"loading the speech model ({name})")
    model = _load(name)
    progress(f"listening to {clip['name']}")
    # ffmpeg decodes the sound to 16 kHz mono. (The library's own decoder breaks on this Python.)
    import subprocess
    import numpy as np
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(ROOT / "proxies" / f"{clip_id}.mp4"),
                          "-f", "f32le", "-ac", "1", "-ar", "16000", "-"], capture_output=True, check=True).stdout
    segments, _ = model.transcribe(np.frombuffer(raw, dtype=np.float32),
                                   language=doc["film"].get("language", "he"),
                                   word_timestamps=True, vad_filter=True)
    out = []
    for seg in segments:
        words = [{"t0": round(w.start, 3), "t1": round(w.end, 3), "w": w.word.strip()} for w in (seg.words or [])]
        out.append({"t0": round(seg.start, 3), "t1": round(seg.end, 3), "text": seg.text.strip(), "words": words})

    def put(clips):
        clips[clip_id]["transcript"] = out
    store.mutate("clips", put)
    store.log("studio", f"Transcribed {clip['name']}: {sum(len(s['words']) for s in out)} words")
    return len(out)


def _norm(text):
    text = re.sub(r"[֑-ׇ]", "", text)          # Hebrew vowel points
    return re.sub(r"[^\w\s]", " ", text).lower().split()


def propose_cuts(clip_id, min_score=0.6):
    """Find where each spoken script line is said in this clip.

    For each line, slide a window of the same word count over the transcript and
    keep the best-matching stretch. A good match becomes a dashed proposal.
    """
    doc = store.snapshot()
    clip = doc["clips"][clip_id]
    words = [w for seg in (clip.get("transcript") or []) for w in seg["words"]]
    if not words:
        return 0
    heard = [(_norm(w["w"]) or [""])[0] for w in words]
    taken = {(c["clip"], c.get("line")) for c in doc["cuts"]}
    proposals = []
    for scene in doc["scenes"]:
        for line in scene["lines"]:
            target = _norm(line["text"])
            if line["kind"] != "line" or len(target) < 3 or (clip_id, line["id"]) in taken:
                continue
            best = (0.0, 0, 0)
            for size in {len(target), max(3, int(len(target) * 0.8)), int(len(target) * 1.25) + 1}:
                for i in range(0, max(1, len(heard) - size + 1)):
                    score = difflib.SequenceMatcher(None, " ".join(target), " ".join(heard[i:i + size])).ratio()
                    if score > best[0]:
                        best = (score, i, min(len(words), i + size))
            score, i, j = best
            if score >= min_score:
                proposals.append({"id": store.new_id("cut"), "clip": clip_id, "scene": scene["id"],
                                  "line": line["id"], "in": max(0.0, words[i]["t0"] - 0.15),
                                  "out": min(clip["dur"], words[j - 1]["t1"] + 0.25),
                                  "zoom": 1.0, "fx": 0.5, "fy": 0.5, "volume": 1.0,
                                  "proposed": True, "score": round(score, 2), "note": ""})
    # One stretch of speech backs one line: keep the best match, drop weaker ones that overlap it.
    kept = []
    for cand in sorted(proposals, key=lambda c: -c["score"]):
        clash = any(min(cand["out"], k["out"]) - max(cand["in"], k["in"]) > 0.5 * (cand["out"] - cand["in"]) for k in kept)
        if not clash:
            kept.append(cand)
    proposals = sorted(kept, key=lambda c: c["in"])
    if proposals:
        store.mutate("cuts", lambda cuts: cuts.extend(proposals))
        store.log("claude", f"Proposed {len(proposals)} cuts from {clip['name']}. Accept or reject them on the timeline.")
    return len(proposals)
