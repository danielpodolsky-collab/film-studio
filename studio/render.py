"""The cut list -> one film, with ffmpeg.

Step 1: each cut becomes its own small file (cached, so a re-render only redoes
        the cuts that changed).
Step 2: the small files are joined in timeline order.
Step 3: overlays (name tags, screen inserts) and sounds (music, effects, the
        voice line) are laid on top at the time of the cut or line they follow.
"""
import hashlib
import json
import subprocess
from pathlib import Path

from . import store
from . import media
from .media import run
from .textpng import text_png

ROOT = store.ROOT
RENDERS = ROOT / "renders"
CACHE = RENDERS / "cache"
QUALITY = {
    "draft": {"w": 960, "h": 540, "crf": "26", "preset": "veryfast", "source": "proxy"},
    "final": {"w": 1920, "h": 1080, "crf": "17", "preset": "medium", "source": "original"},
}


def speed_of(cut):
    """How fast a cut plays: 2.0 is twice as fast. The same rule is in web/js/core.js."""
    return min(8.0, max(0.25, float(cut.get("speed") or 1.0)))


def tempo_filters(speed):
    """atempo changes speed without changing the pitch of voices. One step must stay between 0.5 and 2, so chain them."""
    steps, left = [], speed
    while left > 2.0:
        steps.append("atempo=2.0"); left /= 2.0
    while left < 0.5:
        steps.append("atempo=0.5"); left /= 0.5
    if abs(left - 1.0) > 1e-4:
        steps.append(f"atempo={left:.5f}")
    return steps


def timeline(doc, scene=None):
    """Accepted cuts in order, each with its start time on the film clock."""
    out, t = [], 0.0
    fps = int(doc["film"].get("fps", 30))
    for cut in doc["cuts"]:
        if cut.get("proposed") or (scene and cut.get("scene") != scene):
            continue
        dur = float(cut["freeze"]) if cut.get("freeze") else max(0.0, cut["out"] - cut["in"]) / speed_of(cut)   # a freeze lasts its own seconds
        dur = round(dur * fps) / fps                                   # a whole number of frames: the same rule as web/js/core.js
        if dur <= 0 or cut["clip"] not in doc["clips"]:
            continue
        out.append({**cut, "start": t, "dur": dur})
        t += dur
    return out, t


def grade_filters(g):
    """The colour look as ffmpeg filters. The numbers come from the browser (web/js/looks.js),
    so the preview and the render use one set of maths:
    1. mix the channels (white balance and saturation)
    2. per channel: contrast and brightness, then gamma, then lifted blacks
    3. an optional dark edge (vignette)
    """
    if not g:
        return []
    names = ["rr", "rg", "rb", "gr", "gg", "gb", "br", "bg", "bb"]
    out = ["format=gbrp", "colorchannelmixer=" + ":".join(f"{n}={v:.5f}" for n, v in zip(names, g["m"]))]
    curves = []
    for i, ch in enumerate("rgb"):
        curves.append(f"{ch}='255*clip({g['amp'][i]:.5f}*pow(clip({g['slope'][i]:.5f}*val/255+({g['icpt'][i]:.5f}),0,1),"
                      f"{g['exp'][i]:.5f})+({g['off'][i]:.5f}),0,1)'")
    out.append("lutrgb=" + ":".join(curves))
    if g.get("vig", 0) > 0.01:
        out.append(f"vignette=a={0.2 + 0.75 * g['vig']:.3f}")
    return out


def cut_command(cut, clip, q, dest, fps, grade=None):
    """Build the ffmpeg command that turns ONE cut into a file.

    It seeks to the cut's in-point, takes `dur` seconds, converts HDR to normal
    colour, applies the punch-in zoom, fits the frame to the film size, and
    forces constant frame rate and 48 kHz stereo so every piece joins cleanly.
    """
    use_proxy = q["source"] == "proxy"
    src = ROOT / "proxies" / f"{clip['id']}.mp4" if use_proxy else media.source_file(clip)
    w, h = q["w"], q["h"]
    zoom = max(1.0, float(cut.get("zoom", 1.0)))
    fx, fy = float(cut.get("fx", 0.5)), float(cut.get("fy", 0.5))

    speed = speed_of(cut)
    freeze = float(cut.get("freeze") or 0)
    source_len = 0.5 if freeze else cut["out"] - cut["in"]        # seconds of the raw clip this cut uses
    vf = [] if use_proxy else media.source_filters(clip)
    if freeze:                                                     # one frame, held for the freeze's length
        vf += ["trim=end_frame=1", "setpts=PTS-STARTPTS", f"tpad=stop_mode=clone:stop_duration={freeze + 0.2:.4f}"]
    elif abs(speed - 1.0) > 1e-4:
        vf.append(f"setpts=(PTS-STARTPTS)/{speed:.5f}")            # play the frames faster or slower
    vf.append(f"fps={fps}")
    if zoom > 1.001:
        vf.append(f"crop=iw/{zoom}:ih/{zoom}:(iw-iw/{zoom})*{fx}:(ih-ih/{zoom})*{fy}")
    vf.append(f"scale={w}:{h}:force_original_aspect_ratio=decrease")
    vf += grade_filters(grade)                      # the look goes on before the black bars
    vf += [f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black", "setsar=1", "format=yuv420p",
           "tpad=stop_mode=clone:stop_duration=0.5"]          # a cut that ends on a clip's last frame still gets its full frame count

    frames = max(1, round(cut["dur"] * fps))
    samples = frames * 48000 // fps                                # the sound piece is exactly as long as the picture piece
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
           "-ss", f"{cut['in']:.4f}", "-t", f"{source_len + 0.5:.4f}", "-i", str(src)]
    if clip.get("has_audio") and not freeze:                       # a freeze is silent; music under the film plays on
        vol = float(cut.get('volume', 1.0))
        af = [f"volume={vol}", *tempo_filters(speed), "aresample=48000", *loud_guard(vol)]
        sound = "0:a:0"
    else:
        cmd += ["-f", "lavfi", "-t", f"{cut['dur'] + 1:.4f}", "-i", "anullsrc=r=48000:cl=stereo"]
        af, sound = [], "1:a:0"
    af += ["apad", f"atrim=end_sample={samples}", "asetpts=PTS-STARTPTS"]
    cmd += ["-map", "0:v:0", "-vf", ",".join(vf), "-frames:v", str(frames), "-an",
            "-c:v", "libx264", "-preset", q["preset"], "-crf", q["crf"], "-g", str(fps), "-bf", "0",
            "-video_track_timescale", "15360", str(dest)]
    cmd += ["-map", sound, "-af", ",".join(af), "-vn", "-c:a", "pcm_s16le", "-ac", "2", "-ar", "48000", str(dest.with_suffix(".wav"))]
    return cmd


def _anchor_time(anchor, cuts):
    """Where an overlay or a sound starts: at its cut, or at its line's first cut."""
    for cut in cuts:
        if anchor.get("cut") == cut["id"] or (anchor.get("line") and anchor["line"] == cut.get("line")):
            return cut["start"], cut["dur"]
    return None, None


def sound_window(item, cuts, sound_dur):
    """When a placed sound plays: (film time it starts, where in the file it starts, how long).

    - "film" anchor: it starts `offset` seconds into the film.
    - cut anchor: it starts `offset` seconds into that cut.
    - synced: it follows the cut's own picture. The start in the file is the cut's in-point plus the lag.
    The same rule is in web/js/sound.js for the preview.
    """
    anchor = item.get("anchor", {})
    cut = next((c for c in cuts if c["id"] == anchor.get("cut")), None)
    if anchor.get("film"):
        t0, start = float(item.get("offset", 0)), float(item.get("in", 0))
        return t0, start, float(item.get("dur") or sound_dur - start), 1.0
    if cut is None:
        return None
    sync = item.get("sync")
    if sync and sync.get("clip") == cut["clip"]:
        rate = speed_of(cut)                                          # it plays at its cut's speed, so the lips still match
        pos = cut["in"] + sync["lag"]
        late = max(0.0, -pos) / rate
        return cut["start"] + late, max(0.0, pos), min(cut["dur"] - late, (sound_dur - max(0.0, pos)) / rate), rate
    start = float(item.get("in", 0))
    return cut["start"] + float(item.get("offset", 0)), start, float(item.get("dur") or sound_dur - start), 1.0


# Volume above 100% (up to 500%) lifts a quiet microphone. The loud peaks would then pass full scale and crackle.
# A limiter holds them just under it and leaves everything quieter untouched (level=0: it never raises the sound).
LIMITER = "alimiter=limit=0.95:attack=5:release=50:level=0:latency=1"   # latency=1: no 5 ms delay


def loud_guard(level):
    return [LIMITER] if float(level) > 1 else []


def render(quality="draft", scene=None, progress=lambda text: None):
    doc = store.snapshot()
    q = QUALITY[quality]
    fps = int(doc["film"].get("fps", 30))
    cuts, total = timeline(doc, scene)
    if not cuts:
        raise RuntimeError("no cuts on the timeline yet")
    CACHE.mkdir(parents=True, exist_ok=True)

    parts = []
    for i, cut in enumerate(cuts):
        clip = doc["clips"][cut["clip"]]
        grade = cut.get("grade") or doc["film"].get("grade")
        src = ROOT / "proxies" / f"{clip['id']}.mp4" if q["source"] == "proxy" else media.source_file(clip)
        key = json.dumps(["frame-exact", str(src), src.stat().st_mtime, cut["in"], cut["dur"], speed_of(cut), cut.get("freeze"), cut.get("zoom", 1), cut.get("fx", .5),
                          cut.get("fy", .5), cut.get("volume", 1), quality, fps, grade] + (["limiter-1"] if cut.get("volume", 1) > 1 else []), sort_keys=True)
        part = CACHE / (hashlib.sha1(key.encode()).hexdigest()[:16] + ".mp4")
        # A cached piece must still have exactly its frames. Pieces cached before the end-padding fix came out one frame short
        # when a cut ended on its clip's last frame, and every layer after them sat 2 frames late (found 2026-12-02).
        if not part.exists() or not part.with_suffix(".wav").exists() or _frame_count(part) != max(1, round(cut["dur"] * fps)):
            progress(f"cut {i + 1} of {len(cuts)}")
            run(cut_command(cut, clip, q, part, fps, grade))
        parts.append(part)

    name = f"{'scene-' + scene if scene else 'film'}-{quality}"
    joined = RENDERS / f"{name}-joined.mp4"
    listing = RENDERS / f"{name}.txt"
    sound_list = RENDERS / f"{name}-sound.txt"
    listing.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
    sound_list.write_text("".join(f"file '{p.with_suffix('.wav').as_posix()}'\n" for p in parts), encoding="utf-8")
    progress("joining the cuts")
    picture, sound = RENDERS / f"{name}-picture.mp4", RENDERS / f"{name}-sound.wav"
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(listing), "-c", "copy", str(picture)])
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(sound_list), "-c", "copy", str(sound)])
    run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(picture), "-i", str(sound), "-map", "0:v:0", "-map", "1:a:0",
         "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(joined)])

    final = RENDERS / f"{name}.mp4"
    layers = _layers(doc, cuts, total)
    if not layers["video"] and not layers["audio"]:
        joined.replace(final)
    else:
        progress("adding overlays and sound")
        run(_layer_command(joined, final, layers, q, fps))
        joined.unlink(missing_ok=True)
    store.log("studio", f"Rendered {final.name}: {len(cuts)} cuts, {total:.1f} s")
    return final.relative_to(ROOT).as_posix()


def _layers(doc, cuts, total):
    video, audio = [], []
    for item in doc["overlays"]:
        start, cut_dur = _anchor_time(item.get("anchor", {}), cuts)
        if start is None:                              # never drop a text without a word
            if item.get("kind") == "text":
                store.log("studio", f"Skipped the text «{item.get('text', '')[:30]}»: its cut is not on the timeline.")
            continue
        if item.get("kind") == "text":
            path = text_png(item)
        else:
            path = ROOT / item["file"] if item.get("file") else None
        if not path or not path.exists():
            continue
        offset = float(item.get("offset", 0))
        t0 = start + offset
        layer = {"path": path, "t0": t0, "t1": min(total, t0 + float(item.get("dur") or cut_dur - offset)),
                 "x": 0.5, "y": 0.5, "w": 1.0, "radius": 0.0, "shadow": False, "in": 0.0}
        if item.get("kind") != "text":                 # a text picture is full frame already: its x and y are used INSIDE it
            layer.update({"x": float(item.get("x", 0.5)), "y": float(item.get("y", 0.5)), "w": float(item.get("w", 1.0)),
                          "radius": float(item.get("radius", 0)), "shadow": bool(item.get("shadow")), "in": float(item.get("in", 0))})
        if item.get("fade") is not None:               # seconds; 0 = a hard cut in and out (a fix that must not fade away)
            layer["fade"] = float(item["fade"])
        if item.get("graded"):                         # a patch of the film itself: it takes its cut's look, or it shows lighter
            cut = next((c for c in doc["cuts"] if c["id"] == item.get("anchor", {}).get("cut")), {})
            layer["grade"] = cut.get("grade") or doc["film"].get("grade")
        video.append(layer)
    for item in doc["audio"]:
        sound = doc["sounds"].get(item.get("sound") or "")
        path = ROOT / (sound["file"] if sound else item.get("file") or "")
        if not path.is_file():                         # a silent hole in the film is worse than a stopped render
            raise RuntimeError(f"The sound «{item.get('title', '')}» has no file. Put the file back and scan, or remove the sound.")
        window = sound_window(item, cuts, sound["dur"] if sound else 3600)
        if window is None or window[2] <= 0.02 or window[0] >= total:
            continue
        t0, start, length, rate = window
        audio.append({"path": path, "t0": max(0.0, t0), "start": start, "len": min(length, total - t0), "rate": rate,
                      "gain": float(item.get("gain", 1.0)), "fi": float(item.get("fi", 0)), "fo": float(item.get("fo", 0))})
    return {"video": video, "audio": audio}


def _frame_count(path):
    """How many pictures a video file really holds (counted, not estimated from its length)."""
    out = run(["ffprobe", "-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets",
               "-of", "csv=p=0", str(path)])
    return int(out.strip().strip(",") or 0)


def _aspect(path):
    """Width divided by height of a picture or a video."""
    info = json.loads(run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                           "-of", "json", str(path)]))["streams"][0]
    return info["width"] / info["height"]


def _mask_png(w, h, radius):
    """A white rounded rectangle on black: where the picture stays visible."""
    from PIL import Image, ImageDraw
    dest = CACHE / f"mask-{w}x{h}-{radius}.png"
    if not dest.exists():
        img = Image.new("L", (w, h), 0)
        ImageDraw.Draw(img).rounded_rectangle((0, 0, w - 1, h - 1), radius, fill=255)
        img.save(dest)
    return dest


def _shadow_png(w, h, radius, pad):
    """A soft dark rounded rectangle, a bit larger than the picture, to sit under it."""
    from PIL import Image, ImageDraw, ImageFilter
    dest = CACHE / f"shadow-{w}x{h}-{radius}-{pad}.png"
    if not dest.exists():
        img = Image.new("RGBA", (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
        ImageDraw.Draw(img).rounded_rectangle((pad, pad, pad + w, pad + h), radius, fill=(0, 0, 0, 125))
        img.filter(ImageFilter.GaussianBlur(pad / 2.6)).save(dest)
    return dest


def _layer_command(base, dest, layers, q, fps):
    cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(base)]
    graph, last_v, n = [], "0:v", 1
    W, H = q["w"], q["h"]
    for item in layers["video"]:
        # A picture or a video on top of the film: its centre (x, y) and its width (w) are fractions of the frame.
        still = item["path"].suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")
        aspect = _aspect(item["path"])
        ow = max(2, int(round(item["w"] * W / 2)) * 2)
        oh = max(2, int(round(ow / aspect / 2)) * 2)
        x0, y0 = int(round(item["x"] * W - ow / 2)), int(round(item["y"] * H - oh / 2))
        fade = min(item.get("fade", 0.2), (item["t1"] - item["t0"]) / 3)
        timing = f"setpts=PTS+{item['t0']:.4f}/TB"   # from the layer's own clock: a dropped first frame can no longer slide it late
        if fade > 0:
            timing += (f",fade=t=in:st={item['t0']:.4f}:d={fade:.3f}:alpha=1,"
                       f"fade=t=out:st={item['t1'] - fade:.4f}:d={fade:.3f}:alpha=1")
        # between() includes its end: a layer that ends on a cut would show on the next shot's first frame. Stop half a frame early.
        show = f"enable='between(t,{item['t0']:.4f},{item['t1'] - 0.5 / fps:.4f})'"
        length = item["t1"] - item["t0"] + 0.1                      # read each input only for its own seconds on screen
        loop = ["-loop", "1", "-framerate", str(fps), "-t", f"{length:.4f}"]
        radius = int(round(item["radius"] * W / 1920))
        if item["shadow"]:
            pad = int(round(46 * W / 1920))
            cmd += [*loop, "-i", str(_shadow_png(ow, oh, radius, pad))]
            graph.append(f"[{n}:v]format=rgba,{timing}[s{n}]")
            graph.append(f"[{last_v}][s{n}]overlay={x0 - pad}:{y0 - pad + pad // 3}:eof_action=pass:{show}[v{n}]")
            last_v, n = f"v{n}", n + 1
        webm = item["path"].suffix.lower() == ".webm"                # a see-through video: read its alpha with libvpx
        cmd += (loop if still else ["-ss", f"{item['in']:.4f}"]) + (["-c:v", "libvpx-vp9"] if webm else []) + ["-i", str(item["path"])]
        hold = "" if still else f"tpad=stop_mode=clone:stop_duration={length:.4f},trim=duration={length:.4f},"   # a short video holds its last frame
        if radius > 0:
            cmd += [*loop, "-i", str(_mask_png(ow, oh, radius))]
            graph.append(f"[{n}:v]fps={fps},{hold}scale={ow}:{oh}:threads=1,format=rgba[p{n}]")
            graph.append(f"[{n + 1}:v]format=gray[m{n}]")
            graph.append(f"[p{n}][m{n}]alphamerge,{timing}[o{n}]")
            source, n = n, n + 1
        else:
            look = ""
            if item.get("grade"):                      # the look works on colour only: split the alpha off, grade, merge it back
                look = (f"split[gc{n}][ga{n}];[gc{n}]{','.join(grade_filters(item['grade']))},format=rgba[gg{n}];"
                        f"[ga{n}]alphaextract[gl{n}];[gg{n}][gl{n}]alphamerge,")
            graph.append(f"[{n}:v]fps={fps},{hold}scale={ow}:{oh}:threads=1,format=rgba,{look}{timing}[o{n}]")
            source = n
        graph.append(f"[{last_v}][o{source}]overlay={x0}:{y0}:eof_action=pass:{show}[v{n}]")
        last_v, n = f"v{n}", n + 1
    mix = ["[0:a]"]
    for item in layers["audio"]:
        cmd += ["-i", str(item["path"])]
        ms = int(item["t0"] * 1000)
        fades = (f",afade=t=in:d={item['fi']:.3f}" if item["fi"] > 0 else "") + \
                (f",afade=t=out:st={max(0.0, item['len'] - item['fo']):.3f}:d={item['fo']:.3f}" if item["fo"] > 0 else "")
        tempo = "".join(f",{t}" for t in tempo_filters(item["rate"]))
        graph.append(f"[{n}:a]atrim=start={item['start']:.4f}:duration={item['len'] * item['rate']:.4f},asetpts=PTS-STARTPTS{tempo},"
                     f"aresample=48000,aformat=channel_layouts=stereo,volume={item['gain']}{''.join(',' + g for g in loud_guard(item['gain']))}{fades},adelay={ms}:all=1[a{n}]")
        mix.append(f"[a{n}]")
        n += 1
    if len(mix) > 1:
        graph.append(f"{''.join(mix)}amix=inputs={len(mix)}:duration=first:normalize=0,{LIMITER}[aout]")   # the whole mix never clips
    # Threads: with 100+ layers ffmpeg started 2,000+ threads (a decoder pool per input, a thread pool per filter).
    # Near the Mac's limits that fails: libx264 cannot start, or a colour conversion drops a layer's first frames and the
    # layer then plays late (the duck at 4:55 came 1.8 s late, 2026-12-02). One decoder thread per layer and a one-thread
    # filter graph keep the whole film near 600 threads. Measured: no failures, the duck on time; it takes about 2x longer.
    base_args, layer_args = cmd[:7], []
    for arg in cmd[7:]:
        if arg == "-i":
            layer_args += ["-threads", "1"]
        layer_args.append(arg)
    cmd = base_args + ["-filter_complex_threads", "1"] + layer_args
    cmd += ["-filter_complex", ";".join(graph) if graph else "null"]
    cmd += ["-map", f"[{last_v}]" if layers["video"] else "0:v",
            "-map", "[aout]" if len(mix) > 1 else "0:a",
            "-c:v", "libx264", "-preset", q["preset"], "-crf", q["crf"], "-r", str(fps),
            "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", str(dest)]
    return cmd
