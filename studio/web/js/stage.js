// The viewer. Two modes: one raw clip (mark in and out, add a cut), or the film (the timeline, played in order).
import { S, h, on, emit, save, checkpoint, uid, fmt, clamp, FPS, film, filmLength, findCut, findLine, placeCut, placeAt, select, toast, post, speedOf } from './core.js';
import { markPlaying, lineText } from './script.js';
import { setPlayhead } from './timeline.js';
import { textEl, TEXT_DEFAULT, TEXT_STYLES, FONTS } from './textbox.js';
import { applyLook, gradeFor, handlePick } from './looks.js';
import { syncSounds, stopSounds, soundInspector, soundWindow, setLevel, MAX_LEVEL } from './sound.js';

const root = document.getElementById('stage');
const F = 1 / FPS;
const vids = [h('video', { playsInline: true, preload: 'auto' }), h('video', { playsInline: true, preload: 'auto' })];
let live = 0;                         // which of the two video elements is on screen
let P = { i: 0, playing: false };     // film playback: index of the cut on screen
let retrim = null;
const FZ = { base: 0, at: 0 };                   // freeze clock: seconds into the freeze, and when play started
const fzNow = () => (P.playing ? FZ.base + (performance.now() - FZ.at) / 1000 : FZ.base);                    // id of a cut being re-trimmed in the raw clip
const el = {};

const V = () => vids[live];
const proxy = (clipId) => `/media/proxy/${clipId}.mp4`;

function setSrc(video, clipId) {
  const url = proxy(clipId);
  if (video.dataset.clip !== clipId) { video.dataset.clip = clipId; video.src = url; }
}
function dress(video, cut) {          // show the punch-in zoom and the volume of a cut
  const z = cut ? Math.max(1, cut.zoom || 1) : 1;
  video.style.transform = z > 1 ? `scale(${z})` : '';
  video.style.transformOrigin = cut ? `${(cut.fx ?? .5) * 100}% ${(cut.fy ?? .5) * 100}%` : '';
  setLevel(video, cut ? (cut.volume ?? 1) : 1);
  video.playbackRate = speedOf(cut);                 // the browser keeps voices at their normal pitch, like the render
  applyLook(video, vids.indexOf(video), cut);        // the colour look of this cut, or the film look
}
function show(index) {
  live = index;
  vids[index].style.visibility = 'visible';
  vids[1 - index].style.visibility = 'hidden';
  vids[1 - index].pause();
}

// ---------- raw clip mode ----------
export function openClip(clipId, marks) {
  S.mode = 'source'; P.playing = false;
  vids.forEach((v) => v.pause());
  show(0); setSrc(vids[0], clipId); dress(vids[0], null);
  S.mark = marks || { in: null, out: null };
  if (marks?.in != null) vids[0].currentTime = marks.in;
  select({ clip: clipId });
  emit('mode');
}
export function markIn() { if (S.mode !== 'source') return; S.mark.in = V().currentTime; if (S.mark.out != null && S.mark.out <= S.mark.in) S.mark.out = null; paint(); }
export function markOut() { if (S.mode !== 'source') return; S.mark.out = V().currentTime; if (S.mark.in != null && S.mark.in >= S.mark.out) S.mark.in = null; paint(); }

export function addCut() {
  const clip = S.doc.clips[S.sel.clip];
  if (S.mode !== 'source' || !clip) return;
  const a = S.mark.in ?? 0, b = S.mark.out ?? clip.dur;
  if (b - a < 2 * F) return toast('Mark an in point and an out point first. Keys: I and O.');
  checkpoint();
  if (retrim && findCut(retrim)) {
    Object.assign(findCut(retrim), { in: a, out: b, clip: clip.id });
    save('cuts'); const id = retrim; retrim = null; emit('cuts'); return showCut(id);
  }
  const found = S.sel.line && findLine(S.sel.line);
  const cut = { id: uid('cut'), clip: clip.id, scene: found?.scene.id || null, line: found?.line.id || null,
    in: a, out: b, zoom: 1, fx: .5, fy: .5, volume: 1, proposed: false, note: '' };
  placeCut(cut);
  save('cuts'); S.sel.cut = cut.id; S.mark = { in: null, out: null };
  emit('cuts');
  toast(found ? 'Cut added and linked to the selected line.' : 'Cut added at the end. Select a script line first to link it.');
}

// ---------- film mode ----------
export function seekFilm(T, play = false) {
  const items = film();
  if (!items.length) { P.playing = false; return paint(); }
  T = clamp(T, 0, filmLength() - F);
  let i = items.findIndex((it) => T < it.start + it.dur);
  if (i < 0) i = items.length - 1;
  const it = items[i];
  P.i = i; P.playing = play;
  vids.forEach((v) => v.pause());
  const v = vids[live];
  setSrc(v, it.cut.clip); dress(v, it.cut);
  v.currentTime = it.cut.freeze ? it.cut.in : it.cut.in + (T - it.start) * speedOf(it.cut);
  if (it.cut.freeze) { FZ.base = T - it.start; FZ.at = performance.now(); }
  show(live); cue(items, i + 1);
  if (play && !it.cut.freeze) v.play().catch(() => {});
  paint();
}
function cue(items, next) {            // get the following cut ready in the hidden player
  const it = items[next], v = vids[1 - live];
  if (!it) return;
  setSrc(v, it.cut.clip); dress(v, it.cut);
  v.currentTime = it.cut.in;
}
export function showCut(cutId) {
  const it = film().find((x) => x.cut.id === cutId);
  if (!it) return;
  S.mode = 'film'; select({ cut: cutId });
  emit('mode'); seekFilm(it.start);
}
export function filmTime() {
  const it = film()[P.i];
  if (it?.cut.freeze) return it.start + clamp(fzNow(), 0, it.dur);
  return it ? it.start + clamp((V().currentTime - it.cut.in) / speedOf(it.cut), 0, it.dur) : 0;
}
function advance(items) {
  const next = items[P.i + 1];
  if (!next) { P.playing = false; V().pause(); return; }
  P.i += 1;
  const v = vids[1 - live];
  if (v.dataset.clip !== next.cut.clip || Math.abs(v.currentTime - next.cut.in) > 0.2) { setSrc(v, next.cut.clip); v.currentTime = next.cut.in; }
  dress(v, next.cut);
  show(1 - live);
  if (next.cut.freeze) { v.pause(); v.currentTime = next.cut.in; FZ.base = 0; FZ.at = performance.now(); }
  else if (P.playing) v.play().catch(() => {});
  cue(items, P.i + 1);
}

// ---------- shared controls ----------
export function togglePlay() {
  if (S.mode === 'film') {
    if (!film().length) return;
    if (!P.playing && filmTime() >= filmLength() - 2 * F) return seekFilm(0, true);
    if (film()[P.i]?.cut.freeze) {                // a freeze plays on the film's clock, not the video's
      if (P.playing) { FZ.base = fzNow(); P.playing = false; } else { FZ.at = performance.now(); P.playing = true; }
      return;
    }
    P.playing = !P.playing;
  }
  V().paused ? V().play().catch(() => {}) : V().pause();
}
export function step(frames) {
  if (S.mode === 'film') return seekFilm(filmTime() + frames * F);
  V().pause(); V().currentTime = clamp(V().currentTime + frames * F, 0, V().duration || 0);
}
export function setMode(mode) {
  if (mode === 'film') { S.mode = 'film'; emit('mode'); seekFilm(S.sel.cut ? (film().find((x) => x.cut.id === S.sel.cut)?.start ?? 0) : 0); }
  else if (S.sel.clip || Object.keys(S.doc.clips)[0]) openClip(S.sel.clip || Object.keys(S.doc.clips)[0]);
  else { S.mode = 'source'; emit('mode'); }
}
export function splitCut(quiet = false) {
  const it = film()[P.i];
  if (S.mode !== 'film' || !it) return toast('Open the film and stop on the frame where you want the split.');
  if (it.cut.freeze) return toast('A freeze frame is not split. Drag its right edge to change its length.');
  const at = V().currentTime;
  if (at - it.cut.in < 2 * F || it.cut.out - at < 2 * F) return;
  if (!quiet) checkpoint();
  const second = { ...it.cut, id: uid('cut'), in: at };
  const firstLen = (at - it.cut.in) / speedOf(it.cut);           // film seconds before the split
  for (const o of [...S.doc.overlays]) {
    if (o.anchor?.cut !== it.cut.id) continue;
    const off = o.offset || 0;
    if (off >= firstLen) { o.anchor = { cut: second.id }; o.offset = off - firstLen; }
    else if (o.kind !== 'text' && (!o.dur || off + o.dur > firstLen)) {          // it runs across the split: carry on in the second half
      S.doc.overlays.push({ ...o, id: uid('ovl'), anchor: { cut: second.id }, offset: 0, dur: o.dur ? off + o.dur - firstLen : null, in: (o.in || 0) + firstLen - off });
      if (o.dur) o.dur = firstLen - off;
    }
  }
  save('overlays');
  for (const a of [...S.doc.audio]) {
    if (a.anchor?.cut !== it.cut.id) continue;
    if (a.sync) S.doc.audio.push({ ...a, id: uid('snd'), anchor: { cut: second.id } });       // a lined-up recording covers both halves
    else if ((a.offset || 0) >= firstLen) { a.anchor = { cut: second.id }; a.offset -= firstLen; }
  }
  save('audio');
  it.cut.out = at;
  S.doc.cuts.splice(S.doc.cuts.indexOf(it.cut) + 1, 0, second);
  save('cuts'); emit('cuts');
  return second;
}

// ---------- freeze frame ----------
// The frame under the playhead holds still for `seconds`, as its own block. The cut is split there and the
// freeze sits between the halves. The freeze is silent; music placed under the film plays on through it.
export function freezeFrame(seconds = 2) {
  const it = film()[P.i];
  if (S.mode !== 'film' || !it) return toast('Open the film and stop on the frame you want to freeze.');
  if (it.cut.freeze) return toast('This is already a freeze frame. Drag its right edge to make it longer.');
  const T = filmTime(), into = T - it.start;
  const at = +(it.cut.in + into * speedOf(it.cut)).toFixed(3);          // the raw second of the frame on screen
  checkpoint();
  const frz = { ...JSON.parse(JSON.stringify(it.cut)), id: uid('cut'), in: at, out: +(at + F).toFixed(3), freeze: seconds,
    volume: 0, note: '' };
  delete frz.speed; delete frz.before; delete frz.alephPrompt;
  let after = it.cut;
  if (into < 2 * F) after = null;                                       // at the very start: freeze before the cut
  else if (it.dur - into >= 2 * F) { V().currentTime = at; splitCut(true); }
  const idx = after ? S.doc.cuts.indexOf(after) + 1 : S.doc.cuts.indexOf(it.cut);
  S.doc.cuts.splice(idx, 0, frz);
  save('cuts'); emit('cuts');
  showCut(frz.id);
  toast(`Frozen for ${seconds} s. Drag the freeze block's right edge to change its length.`);
}
function freezeInspector(cut) {
  const set = (s) => () => { checkpoint(); cut.freeze = s; save('cuts'); emit('cuts'); showCut(cut.id); };
  return h('div', { class: 'inspector' },
    h('h3', {}, `Freeze frame, ${(+cut.freeze).toFixed(1)} s`, h('span', {}, 'The picture holds still. Music under the film keeps playing.')),
    h('div', { class: 'field wide' }, h('label', {}, 'Hold for'),
      [1, 1.5, 2, 3, 4].map((s) => h('button', { class: 'btn small' + (Math.abs(s - cut.freeze) < 1e-6 ? ' solid' : ''), onclick: set(s) }, `${s} s`)),
      h('span', { class: 'hint' }, 'or drag the block\'s right edge on the timeline.')),
    slider('Punch in', cut, 'zoom', 1, 2.2, 0.05, (v) => `${(+v).toFixed(2)}×`),
    (cut.zoom || 1) > 1 && slider('Aim left–right', cut, 'fx', 0, 1, 0.02, (v) => `${Math.round(v * 100)}%`),
    (cut.zoom || 1) > 1 && slider('Aim up–down', cut, 'fy', 0, 1, 0.02, (v) => `${Math.round(v * 100)}%`),
    h('div', { class: 'rowbtns' },
      h('button', { class: 'btn small danger', onclick: () => deleteCut(cut.id) }, 'Remove the freeze', h('kbd', {}, '⌫'))));
}
export function deleteCut(id = S.sel.cut) {
  const cut = findCut(id);
  if (!cut) return;
  checkpoint(); const T = filmTime();
  S.doc.cuts.splice(S.doc.cuts.indexOf(cut), 1);
  const texts = S.doc.overlays.filter((o) => o.anchor?.cut === cut.id);
  if (texts.length) {                                // a text never outlives its cut silently
    S.doc.overlays = S.doc.overlays.filter((o) => o.anchor?.cut !== cut.id);
    save('overlays'); toast(`${texts.length} text${texts.length > 1 ? 's' : ''} on this cut went with it. Undo brings them back.`);
  }
  const sounds = S.doc.audio.filter((a) => a.anchor?.cut === cut.id);
  if (sounds.length) {
    S.doc.audio = S.doc.audio.filter((a) => a.anchor?.cut !== cut.id);
    save('audio'); toast(`${sounds.length} sound${sounds.length > 1 ? 's' : ''} on this cut went with it. Undo brings them back.`);
  }
  S.sel.cut = null; save('cuts'); emit('cuts');
  if (S.mode === 'film') seekFilm(T);
}
export function askAbout() { document.getElementById('askText').focus(); emit('sel'); }

// ---------- drawing ----------
function build() {
  el.tabs = h('div', { class: 'modes' },
    el.tSrc = h('button', { class: 'tab', onclick: () => setMode('source') }, 'Raw clip'),
    el.tFilm = h('button', { class: 'tab', onclick: () => setMode('film') }, 'The film'),
    el.what = h('span', { class: 'what', dir: 'auto' }));
  el.frame = h('div', { class: 'frame' }, vids, el.vig = h('div', { class: 'vig' }), el.empty = h('div', { class: 'empty' }),
    el.caption = h('div', { class: 'caption', dir: 'rtl' }), el.texts = h('div', { class: 'texts' }));
  el.frame.addEventListener('click', (e) => { handlePick(V(), e); });
  el.scrub = h('div', { class: 'scrub' }, el.range = h('div', { class: 'range' }), el.head = h('div', { class: 'head' }));
  const seekAt = (e) => {
    const r = el.scrub.getBoundingClientRect(), x = clamp((e.clientX - r.left) / r.width, 0, 1);
    if (S.mode === 'film') seekFilm(x * filmLength()); else V().currentTime = x * (V().duration || 0);
  };
  el.scrub.addEventListener('pointerdown', (e) => {
    seekAt(e); el.scrub.setPointerCapture(e.pointerId);
    el.scrub.onpointermove = seekAt;
    el.scrub.onpointerup = () => { el.scrub.onpointermove = null; };
  });
  el.transport = h('div', { class: 'transport' });
  el.textInsp = h('div', {});
  el.soundInsp = h('div', {});
  el.inspector = h('div', {});
  el.words = h('div', {});
  root.replaceChildren(el.tabs, el.frame, el.scrub, el.transport, h('div', { class: 'below' }, el.textInsp, el.soundInsp, el.inspector, el.words));
  vids.forEach((v) => v.addEventListener('loadedmetadata', paint));
  requestAnimationFrame(tick);
}

function tick() {
  requestAnimationFrame(tick);
  if (!S.doc) return;
  const v = V();
  if (S.mode === 'film') {
    const items = film(), it = items[P.i];
    if (!it) return;
    const ended = it.cut.freeze ? P.playing && fzNow() >= it.dur : v.currentTime >= it.cut.out - F / 2 && (P.playing || !v.paused);
    if (ended) advance(items);
    const T = filmTime(), len = filmLength() || 1;
    el.head.style.insetInlineStart = `${(T / len) * 100}%`;
    if (el.time) el.time.textContent = `${fmt(T)} / ${fmt(len)}`;
    setPlayhead(T);
    const now = film()[P.i];
    drawTexts(items, T);
    syncSounds(items, T, P.playing);
    el.vig.style.opacity = gradeFor(now?.cut)?.vig || 0;
    markPlaying(P.playing ? now?.cut.line : null);
    el.caption.textContent = now?.cut.line ? (findLine(now.cut.line)?.line.kind === 'line' ? findLine(now.cut.line).line.text : '') : '';
  } else if (v.duration) {
    drawTexts([], 0);
    stopSounds();
    el.vig.style.opacity = gradeFor(null)?.vig || 0;
    el.head.style.insetInlineStart = `${(v.currentTime / v.duration) * 100}%`;
    if (el.time) el.time.textContent = `${fmt(v.currentTime)} / ${fmt(v.duration)}`;
  }
  if (el.play) el.play.firstChild.textContent = (S.mode === 'film' ? P.playing : !v.paused) ? 'Pause' : 'Play';
}

function nudger(label, cut, key) {
  const move = (frames) => () => {
    checkpoint();
    const clip = S.doc.clips[cut.clip];
    cut[key] = clamp(cut[key] + frames * F, key === 'in' ? 0 : cut.in + 2 * F, key === 'in' ? cut.out - 2 * F : clip.dur);
    save('cuts'); emit('cuts');
    const it = film().find((x) => x.cut.id === cut.id);
    if (it && S.mode === 'film') seekFilm(key === 'in' ? it.start : it.start + it.dur - F);
  };
  return h('div', { class: 'field' }, h('label', {}, label),
    h('button', { class: 'btn small', onclick: move(-5) }, '−5'), h('button', { class: 'btn small', onclick: move(-1) }, '−1'),
    h('span', { class: 'num' }, fmt(cut[key])),
    h('button', { class: 'btn small', onclick: move(1) }, '+1'), h('button', { class: 'btn small', onclick: move(5) }, '+5'));
}
function slider(label, cut, key, min, max, stepSize, show) {
  const out = h('output', {}, show(cut[key] ?? 1));
  return h('div', { class: 'field' }, h('label', {}, label),
    h('input', { type: 'range', min, max, step: stepSize, value: cut[key] ?? 1, onpointerdown: checkpoint,
      oninput: (e) => { cut[key] = +e.target.value; out.textContent = show(cut[key]); dress(V(), cut); save('cuts'); },
      onchange: () => emit('cuts') }), out);
}

function inspector() {
  const cut = findCut(S.sel.cut);
  if (!cut || cut.proposed) return h('div', {});
  if (cut.freeze) return freezeInspector(cut);
  const clip = S.doc.clips[cut.clip];
  const edited = Object.values(S.doc.clips).filter((c) => c.generated && c.status === 'ready' && !c.file.includes('/with-sound/'));
  const note = h('input', { type: 'text', value: cut.note || '', placeholder: 'A note about this cut', onkeydown: (e) => e.stopPropagation(),
    onchange: (e) => { cut.note = e.target.value; save('cuts'); } });
  return h('div', { class: 'inspector' },
    h('h3', {}, `Selected cut, ${((cut.out - cut.in) / speedOf(cut)).toFixed(2)} s${speedOf(cut) !== 1 ? ` at ${speedOf(cut)}×` : ''}`, h('span', { dir: 'rtl' }, cut.line ? lineText(cut.line).slice(0, 70) : 'not linked to a line')),
    nudger('In point', cut, 'in'), nudger('Out point', cut, 'out'),
    speedPicker(cut),
    slider('Punch in', cut, 'zoom', 1, 2.2, 0.05, (v) => `${(+v).toFixed(2)}×`),
    slider('Volume', cut, 'volume', 0, MAX_LEVEL, 0.05, (v) => `${Math.round(v * 100)}%`),
    (cut.zoom || 1) > 1 && slider('Aim left–right', cut, 'fx', 0, 1, 0.02, (v) => `${Math.round(v * 100)}%`),
    (cut.zoom || 1) > 1 && slider('Aim up–down', cut, 'fy', 0, 1, 0.02, (v) => `${Math.round(v * 100)}%`),
    h('div', { class: 'field wide' }, h('label', {}, 'Note'), note),
    h('div', { class: 'rowbtns' },
      h('button', { class: 'btn small', onclick: () => { checkpoint(); const f = S.sel.line && findLine(S.sel.line); if (!f) return toast('Select a script line first.');
        cut.line = f.line.id; cut.scene = f.scene.id; save('cuts'); emit('cuts'); } }, 'Link to the selected line'),
      h('button', { class: 'btn small', onclick: () => { retrim = cut.id; openClip(clip.id, { in: cut.in, out: cut.out }); } }, 'Re-trim in the raw clip'),
      h('button', { class: 'btn small', title: 'The sound recorded with this clip', onclick: () => { checkpoint();
        if ((cut.volume ?? 1) > 0) { cut.volBefore = cut.volume ?? 1; cut.volume = 0; } else cut.volume = cut.volBefore || 1;
        save('cuts'); dress(V(), cut); emit('cuts'); } }, (cut.volume ?? 1) > 0 ? "Turn this clip's own sound off" : "Turn this clip's own sound on"),
      clip?.has_audio && h('button', { class: 'btn small', title: 'Lay this cut\'s own sound under it as a blue bar you can cut and move apart from the picture',
        onclick: async () => { checkpoint(); await post('/api/detach-sound', { cut: cut.id }); toast('Detaching the sound. A blue bar appears under this cut, and the clip\'s own sound turns off.'); } }, 'Detach the sound'),
      h('button', { class: 'btn small', onclick: splitCut }, 'Split here', h('kbd', {}, 'S')),
      alephPanel(cut),
      h('button', { class: 'btn small ai', title: 'Writes this cut as a file Aleph accepts and shows it in Finder',
        onclick: async () => { await post('/api/export-cut', { cut: cut.id }); toast('Exporting this cut for Aleph. Finder opens on the file.'); } }, 'Export for Aleph'),
      edited.length > 0 && h('select', { class: 'btn small ai', title: 'Swap the picture for an edited version. The original sound stays.',
        onchange: async (e) => { if (!e.target.value) return; await post('/api/adopt-edit', { cut: cut.id, clip: e.target.value }); toast('Swapping the picture. The original sound stays.'); } },
        h('option', { value: '' }, 'Use an edited version…'), edited.map((c) => h('option', { value: c.id }, c.name))),
      cut.before && h('button', { class: 'btn small', onclick: () => { checkpoint(); Object.assign(cut, cut.before); delete cut.before;
        for (const a of S.doc.audio) if (a.anchor?.cut === cut.id && a.syncBefore) { a.sync = a.syncBefore; delete a.syncBefore; }   // the recording lines up with the original again
        save('audio'); save('cuts'); emit('cuts'); } }, 'Back to the original'),
      h('button', { class: 'btn small', onclick: () => { checkpoint(); const copy = { ...cut, id: uid('cut') };
        S.doc.cuts.splice(S.doc.cuts.indexOf(cut) + 1, 0, copy);
        for (const a of [...S.doc.audio]) if (a.anchor?.cut === cut.id && a.sync) S.doc.audio.push({ ...a, id: uid('snd'), anchor: { cut: copy.id } });   // its lined-up recording comes along
        save('audio'); save('cuts'); emit('cuts'); } }, 'Duplicate'),
      h('button', { class: 'btn small ai', onclick: askAbout }, 'Ask Claude about this cut'),
      h('button', { class: 'btn small danger', onclick: () => deleteCut(cut.id) }, 'Delete', h('kbd', {}, '⌫'))));
}

// Speed: the cut plays faster or slower. Its texts and sounds stay on the same moment of the picture.
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
function setSpeed(cut, next) {
  const old = speedOf(cut);
  next = Math.min(8, Math.max(0.25, +next || 1));
  if (Math.abs(next - old) < 1e-6) return;
  checkpoint();
  for (const x of [...S.doc.overlays, ...S.doc.audio]) {           // a text at second 4 of a 1x cut sits at second 2 of the same cut at 2x
    if (x.anchor?.cut === cut.id && !x.sync && x.offset) x.offset = +(x.offset * old / next).toFixed(3);
  }
  cut.speed = next === 1 ? undefined : next;
  save('cuts'); save('overlays'); save('audio');
  emit('cuts'); emit('overlays'); emit('audio');
  const it = film().find((x) => x.cut.id === cut.id);
  if (it && S.mode === 'film') seekFilm(it.start);
}
function speedPicker(cut) {
  const now = speedOf(cut);
  const custom = h('input', { type: 'number', min: 0.25, max: 8, step: 0.05, value: now, style: { width: '64px' },
    onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') e.target.blur(); }, onchange: (e) => setSpeed(cut, e.target.value) });
  return h('div', { class: 'field wide speedrow' }, h('label', {}, 'Speed'),
    SPEEDS.map((sp) => h('button', { class: 'btn small' + (Math.abs(sp - now) < 1e-6 ? ' solid' : ''), onclick: () => setSpeed(cut, sp) }, `${sp}×`)),
    custom, '×',
    h('span', { class: 'hint' }, `${(cut.out - cut.in).toFixed(1)} s of the clip play in ${((cut.out - cut.in) / now).toFixed(1)} s`));
}

function words() {
  const clip = S.doc.clips[S.sel.clip];
  if (S.mode !== 'source' || !clip?.transcript?.length) return h('div', {});
  const a = S.mark.in ?? -1, b = S.mark.out ?? -1;
  return h('div', { class: 'words', dir: 'rtl', title: 'Click a word to jump there. Then press I or O.' },
    clip.transcript.flatMap((seg) => seg.words.map((w) =>
      h('span', { class: w.t0 >= a && w.t1 <= b ? 'in' : '', onclick: () => { V().currentTime = w.t0; } }, w.w + ' '))));
}

export function paint() {
  if (!el.tabs) return;
  const clip = S.doc.clips[S.sel.clip], isFilm = S.mode === 'film', items = film();
  el.tSrc.classList.toggle('on', !isFilm); el.tFilm.classList.toggle('on', isFilm);
  el.what.textContent = isFilm ? `${items.length} cuts, ${fmt(filmLength())}` : (clip ? clip.name : '');
  const empty = isFilm ? !items.length : !clip;
  el.empty.hidden = !empty; vids.forEach((v) => { v.hidden = empty; });
  el.empty.replaceChildren(...(isFilm
    ? [h('div', {}, h('b', {}, 'The film is empty'), 'Open a raw clip, mark an in and an out point, and add the cut.')]
    : [h('div', {}, h('b', {}, 'No clip is open'), 'Put the raw files in the raw folder, then press “Scan the raw folder” on the right.')]));
  if (!isFilm) el.caption.textContent = '';
  el.scrub.style.backgroundImage = !isFilm && clip?.has_audio ? `url(/media/thumb/${clip.id}-wave.png)` : 'none';
  const dur = isFilm ? 0 : (V().duration || clip?.dur || 0);
  const a = S.mark.in, b = S.mark.out;
  el.range.hidden = isFilm || (a == null && b == null) || !dur;
  if (!el.range.hidden) {
    el.range.style.insetInlineStart = `${((a ?? 0) / dur) * 100}%`;
    el.range.style.width = `${(((b ?? dur) - (a ?? 0)) / dur) * 100}%`;
  }
  const target = S.sel.line ? lineText(S.sel.line).slice(0, 46) : '';
  el.transport.replaceChildren(
    el.play = h('button', { class: 'btn', onclick: togglePlay }, 'Play', h('kbd', {}, 'Space')),
    h('button', { class: 'btn small ghost', title: 'One frame back', onclick: () => step(-1) }, '◀ frame'),
    h('button', { class: 'btn small ghost', title: 'One frame forward', onclick: () => step(1) }, 'frame ▶'),
    ...(isFilm ? [                              // replaceChildren prints a bare false as text, so spread a list instead
      h('button', { class: 'btn small', title: 'Add a text box at this moment', onclick: addText }, 'Add text', h('kbd', {}, 'T')),
      h('button', { class: 'btn small', title: 'Hold the frame under the playhead still for 2 seconds', onclick: () => freezeFrame() }, 'Freeze frame', h('kbd', {}, 'F'))] : []),
    el.time = h('span', { class: 'time' }),
    h('span', { class: 'grow' }),
    ...(isFilm ? [] : [
      h('button', { class: 'btn small', onclick: markIn }, `In ${fmt(a)}`, h('kbd', {}, 'I')),
      h('button', { class: 'btn small', onclick: markOut }, `Out ${fmt(b)}`, h('kbd', {}, 'O')),
      h('button', { class: 'btn solid', disabled: !clip, onclick: addCut, dir: 'auto' },
        retrim ? 'Update the cut' : (target ? `Add the cut to «${target}»` : 'Add the cut'), h('kbd', {}, 'Enter'))]));
  if (!(el.textInsp.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) el.textInsp.replaceWith(el.textInsp = textInspector());
  if (!(el.soundInsp.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName))) el.soundInsp.replaceWith(el.soundInsp = soundInspector(currentSpot, filmTime));
  el.inspector.replaceWith(el.inspector = inspector());
  el.words.replaceWith(el.words = words());
}

on((what) => {
  if (what === 'look') { vids.forEach((v, i) => applyLook(v, i, i === live ? film()[P.i]?.cut : film()[P.i + 1]?.cut)); if (S.mode !== 'film') applyLook(V(), live, null); }
  if (what === 'overlays') textKey = '';
  if (what === 'cuts' && S.mode === 'film') { const T = filmTime(); if (!P.playing) seekFilm(T); }
  if (['all', 'mode', 'sel', 'cuts', 'clips', 'scenes', 'overlays', 'audio', 'sounds', 'aleph'].includes(what)) paint();
});
// ---------- Aleph 2.0: send this cut to Runway ----------
let wallet = { at: 0, data: null };
async function refreshWallet() {
  if (Date.now() - wallet.at < 60000) return;
  wallet.at = Date.now();
  try { wallet.data = await (await fetch('/api/aleph/balance')).json(); emit('aleph'); } catch { /* the panel shows no balance */ }
}
function alephPanel(cut) {
  refreshWallet();
  const w = wallet.data, own = cut.out - cut.in, seconds = Math.max(2, own);   // a short cut sends 2 s, Runway's minimum
  const credits = w ? Math.max(w.minimum, Math.ceil(seconds * w.perSecond)) : null;
  const jobs = (S.doc.aleph || []).filter((j) => j.cut === cut.id).slice(-3).reverse();
  const tooLong = own > 30 || !!cut.freeze;
  const prompt = h('textarea', { rows: 2, dir: 'auto', placeholder: 'What should Aleph change? For example: make the sky behind them a sunset.',
    value: cut.alephPrompt || '', onkeydown: (e) => e.stopPropagation(), onchange: (e) => { cut.alephPrompt = e.target.value; save('cuts'); } });
  const send = async () => {
    const text = prompt.value.trim();
    if (!text) return toast('Write what Aleph should change first.');
    const price = `about ${credits} credits ($${(credits * w.usdPerCredit).toFixed(2)})`;
    if (!confirm(`Send this ${seconds.toFixed(1)} s cut to Runway Aleph 2.0? It costs ${price}. Your balance: ${w.credits ?? 'unknown'} credits. The picture of this cut is uploaded to Runway.`)) return;
    cut.alephPrompt = text; save('cuts');
    const res = await post('/api/aleph/send', { cut: cut.id, prompt: text });
    toast(res.error ? res.error : 'Sent. Runway is working. The result lands under «Generated».');
    wallet.at = 0;
  };
  const line = !w ? 'Checking the Runway account…' : !w.hasKey ? 'No Runway key is saved yet. See “AI video edits” in the README.'
    : w.error ? w.error : `This cut is ${seconds.toFixed(1)} s: about ${credits} credits ($${(credits * w.usdPerCredit).toFixed(2)}). Balance: ${w.credits} credits.`;
  return h('div', { class: 'alephbox' },
    h('b', {}, 'Aleph 2.0 edit'), prompt,
    h('div', { class: 'row' },
      h('button', { class: 'btn small ai', disabled: !w || !w.hasKey || tooLong, onclick: send }, 'Send to Aleph 2'),
      h('span', { class: 'hint' }, cut.freeze ? 'A freeze frame cannot go to Aleph. Send the cut it was frozen from.'
        : tooLong ? 'Aleph takes at most 30 seconds. Split this cut first.'
        : own < 2 ? `${line} This cut is ${own.toFixed(1)} s: 2 s around it are sent, and only your part comes back.` : line)),
    (cut.alephKeyframes || []).map((k, i) => h('div', { class: 'hint keyframe' },
      h('img', { src: `/media/${k.file}`, alt: '' }), `Keyframe at ${(+k.seconds).toFixed(2)} s: Aleph matches this picture there.`,
      h('button', { class: 'btn small', style: { marginInlineStart: '8px' }, onclick: () => { checkpoint(); cut.alephKeyframes.splice(i, 1); save('cuts'); emit('cuts'); } }, 'Remove'))),
    jobs.map((j) => h('div', { class: 'hint alephjob ' + j.status },
      j.status === 'done' ? `Done${j.credits != null ? `, ${j.credits} credits` : ''}. Choose it under «Use an edited version».`
        : j.status === 'failed' || j.status === 'cancelled' ? `${j.status === 'failed' ? 'Failed' : 'Cancelled'}: ${j.error}`
        : `${j.status[0].toUpperCase()}${j.status.slice(1)}${j.progress ? `, ${Math.round(j.progress * 100)}%` : '…'}`,
      !['done', 'failed', 'cancelled'].includes(j.status) && j.task && h('button', { class: 'btn small', style: { marginInlineStart: '8px' },
        onclick: async () => { if (confirm('Cancel this edit? Runway does not refund a task that is already running.')) await post('/api/aleph/cancel', { id: j.id }); } }, 'Cancel'))));
}

// ---------- text boxes ----------
const startOf = (items, o) => { const it = items.find((x) => x.cut.id === o.anchor?.cut); return it ? it.start + (o.offset || 0) : null; };
let textKey = '', dragging = false;
// A picture or a video on top of the film. Drag it to move it; drag its corner to resize it.
function pictureEl(o, t0) {
  const isVideo = /\.(mp4|mov|webm)$/i.test(o.file);
  const media = isVideo ? h('video', { src: `/media/${o.file}`, muted: true, playsInline: true, preload: 'auto' }) : h('img', { src: `/media/${o.file}`, alt: '', draggable: false });
  Object.assign(media.style, { display: 'block', width: '100%', borderRadius: `${(o.radius || 0) / 19.2}cqw`, boxShadow: o.shadow ? '0 0.8cqw 2.6cqw rgba(0,0,0,.5)' : 'none' });
  const handle = h('span', { class: 'pichandle' });
  const box = h('div', { class: 'picbox' + (o.id === S.sel.text ? ' sel' : '') }, media, handle);
  box.dataset.t0 = t0; box.dataset.in = o.in || 0;
  Object.assign(box.style, { left: `${(o.x ?? 0.5) * 100}%`, top: `${(o.y ?? 0.5) * 100}%`, width: `${(o.w ?? 1) * 100}%` });
  const drag = (resize) => (e) => {
    e.preventDefault(); e.stopPropagation();
    if (S.sel.text !== o.id) return select({ text: o.id });       // the first press selects, the next one moves
    const frame = el.texts.getBoundingClientRect(); let moved = false;
    const grabX = (e.clientX - frame.left) / frame.width - (o.x ?? 0.5), grabY = (e.clientY - frame.top) / frame.height - (o.y ?? 0.5);
    const move = (ev) => {
      if (!moved) { checkpoint(); moved = true; dragging = true; }
      const px = (ev.clientX - frame.left) / frame.width, py = (ev.clientY - frame.top) / frame.height;
      if (resize) o.w = clamp(2 * Math.abs(px - (o.x ?? 0.5)), 0.06, 1.6);
      else { o.x = clamp(px - grabX, -0.3, 1.3); o.y = clamp(py - grabY, -0.3, 1.3); }
      Object.assign(box.style, { left: `${o.x * 100}%`, top: `${o.y * 100}%`, width: `${o.w * 100}%` });
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); dragging = false; if (moved) { save('overlays'); emit('overlays'); } };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  box.addEventListener('pointerdown', drag(false));
  handle.addEventListener('pointerdown', drag(true));
  return box;
}
// Keep each video picture on the frame the film is on.
function syncPictures(T) {
  for (const box of el.texts.querySelectorAll('.picbox')) {
    const v = box.querySelector('video');
    if (!v) continue;
    const target = Math.max(0, T - +box.dataset.t0 + +box.dataset.in);
    const held = v.duration ? Math.min(target, v.duration - 0.04) : target;       // past its end it holds the last frame
    if (P.playing && held === target) { if (v.paused) { v.currentTime = target; v.play().catch(() => {}); } else if (Math.abs(v.currentTime - target) > 0.15) v.currentTime = target; }
    else { if (!v.paused) v.pause(); if (Math.abs(v.currentTime - held) > 0.03) v.currentTime = held; }
  }
}
// Show the text boxes that are on screen at film time T. The selected one always shows while paused, so it can be edited.
function drawTexts(items, T) {
  const shown = S.doc.overlays.filter((o) => {
    if (o.kind !== 'text' && !/\.(png|jpe?g|webp|mp4|mov|webm)$/i.test(o.file || '')) return false;
    const t0 = startOf(items, o);
    const len = o.dur || (items.find((x) => x.cut.id === o.anchor?.cut)?.dur || 0) - (o.offset || 0);
    return t0 != null && ((T >= t0 && T < t0 + len) || (o.id === S.sel.text && !P.playing));
  });
  syncPictures(T);
  const key = JSON.stringify(shown) + S.sel.text;
  if (key === textKey || dragging) return;
  textKey = key;
  el.texts.replaceChildren(...shown.map((o) => {
    if (o.kind !== 'text') return pictureEl(o, startOf(items, o));
    const box = textEl(o);
    if (o.id === S.sel.text) box.classList.add('sel');
    box.addEventListener('pointerdown', (e) => {       // press to select, drag to move
      e.preventDefault(); e.stopPropagation();
      if (S.sel.text !== o.id) select({ text: o.id });
      const frame = el.texts.getBoundingClientRect(); let moved = false;
      const move = (ev) => {
        if (!moved) { checkpoint(); moved = true; }
        o.x = clamp((ev.clientX - frame.left) / frame.width, 0, 1); o.y = clamp((ev.clientY - frame.top) / frame.height, 0, 1);
        box.style.left = `${o.x * 100}%`; box.style.top = `${o.y * 100}%`;
      };
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (moved) { save('overlays'); textKey = ''; } };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    return box;
  }));
}
// Where the playhead is: the cut on screen and the seconds into it.
export function currentSpot() {
  const it = film()[P.i];
  return S.mode === 'film' && it ? { cut: it.cut, offset: Math.max(0, +(filmTime() - it.start).toFixed(2)) } : null;
}
// ---------- copy, paste and nudge the selected text, picture or sound ----------
let clipboard = null;
export function copySelected() {
  const o = S.doc.overlays.find((x) => x.id === S.sel.text), a = S.doc.audio.find((x) => x.id === S.sel.sound);
  const cut = !o && !a ? findCut(S.sel.cut) : null;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  if (cut) {                                               // a cut is copied with everything that sits on it
    clipboard = { section: 'cuts', data: clone(cut),
      layers: { overlays: clone(S.doc.overlays.filter((x) => x.anchor?.cut === cut.id)), audio: clone(S.doc.audio.filter((x) => x.anchor?.cut === cut.id)) } };
    return toast('Cut copied. Move the playhead and press ⌘V. It lands after the cut at the playhead.');
  }
  if (!o && !a) return toast('Select a cut, a text, a picture or a sound first, then copy.');
  clipboard = o ? { section: 'overlays', data: clone(o) } : { section: 'audio', data: clone(a) };
  toast(`Copied. Move the playhead and press ⌘V.`);
}
export function pasteAtPlayhead() {
  if (!clipboard) return toast('Nothing is copied yet. Select a cut or a text and press ⌘C.');
  if (clipboard.section === 'cuts') return pasteCut();
  if (S.mode !== 'film' || !film().length) return toast('Open the film to paste.');
  checkpoint();
  const copy = { ...JSON.parse(JSON.stringify(clipboard.data)), id: uid(clipboard.section === 'audio' ? 'snd' : (clipboard.data.kind === 'text' ? 'txt' : 'ovl')) };
  delete copy.sync; delete copy.syncBefore;                // a pasted sound is free, not tied to another clip's picture
  placeAt(copy, filmTime());
  S.doc[clipboard.section].push(copy); save(clipboard.section);
  select(clipboard.section === 'audio' ? { sound: copy.id } : { text: copy.id });
  emit(clipboard.section);
}
// Paste a copied cut right after the cut at the playhead. Its texts, pictures and sounds come with it.
function pasteCut() {
  checkpoint();
  const here = S.mode === 'film' ? film()[P.i]?.cut : findCut(S.sel.cut);
  const copy = { ...JSON.parse(JSON.stringify(clipboard.data)), id: uid('cut') };
  const at = here ? S.doc.cuts.indexOf(here) + 1 : S.doc.cuts.length;
  S.doc.cuts.splice(at, 0, copy);
  let layers = 0;
  for (const section of ['overlays', 'audio']) {
    for (const item of clipboard.layers[section]) {
      S.doc[section].push({ ...JSON.parse(JSON.stringify(item)), id: uid(section === 'audio' ? 'snd' : (item.kind === 'text' ? 'txt' : 'ovl')), anchor: { cut: copy.id } });
      layers += 1;
    }
    save(section);
  }
  save('cuts'); emit('cuts'); showCut(copy.id);
  toast(`Pasted after the cut at the playhead${layers ? `, with ${layers} text${layers > 1 ? 's and sounds' : ' or sound'} on it` : ''}. Drag it to move it.`);
}
// Move the selected text, picture or sound by whole frames (Option + arrow keys).
export function nudgeSelected(frames) {
  const items = film(), o = S.doc.overlays.find((x) => x.id === S.sel.text), a = S.doc.audio.find((x) => x.id === S.sel.sound);
  if (o) { const t0 = startOf(items, o); if (t0 == null) return false; checkpoint(); placeAt(o, t0 + frames * F); save('overlays'); emit('overlays'); return true; }
  if (a) {
    const w = soundWindow(a, items);
    if (!w) return false;
    if (a.sync) { toast('This sound is lined up with its clip. Unlink it to move it.'); return true; }
    checkpoint(); placeAt(a, w.t0 + frames * F); save('audio'); emit('audio'); return true;
  }
  return false;
}
export function addText() {
  const it = film()[P.i];
  if (S.mode !== 'film' || !it) return toast('Open the film and stop on the moment where the text should appear.');
  checkpoint();
  const o = { id: uid('txt'), kind: 'text', anchor: { cut: it.cut.id }, offset: Math.max(0, +(filmTime() - it.start).toFixed(2)), dur: 3, ...TEXT_DEFAULT };
  S.doc.overlays.push(o); save('overlays'); P.playing = false; V().pause();
  select({ text: o.id }); emit('overlays');
}
export function deleteText(id = S.sel.text) {
  const at = S.doc.overlays.findIndex((o) => o.id === id);
  if (at < 0) return;
  checkpoint(); S.doc.overlays.splice(at, 1); S.sel.text = null; save('overlays'); emit('overlays');
}
export function showText(id) {
  const o = S.doc.overlays.find((x) => x.id === id), t0 = o && startOf(film(), o);
  if (t0 == null) return;
  S.mode = 'film'; emit('mode'); seekFilm(t0 + 0.02); select({ text: id });
}
function textInspector() {
  const o = S.doc.overlays.find((x) => x.id === S.sel.text);
  if (!o) return h('div', {});
  if (o.kind !== 'text') {                              // a built picture, such as the calendar: timing and removal only
    const cutItem = film().find((x) => x.cut.id === o.anchor?.cut);
    const spot = () => clamp(+(filmTime() - (cutItem?.start || 0)).toFixed(2), 0, cutItem?.dur || 0);
    const change = (fn) => () => { checkpoint(); fn(); save('overlays'); emit('overlays'); };
    return h('div', { class: 'inspector textinsp' },
      h('h3', {}, 'Picture on the film', h('span', {}, o.title || o.file)),
      h('div', { class: 'field wide' }, h('label', {}, 'On screen'),
        o.dur ? `from ${fmt(o.offset || 0)} into the cut, for ${(+o.dur).toFixed(1)} seconds` : (o.offset ? `from ${fmt(o.offset)} into the cut, to its end` : 'for the whole cut'),
        h('button', { class: 'btn small', onclick: change(() => { const end = (o.offset || 0) + (o.dur || cutItem?.dur || 0); o.offset = spot(); o.dur = Math.max(0.2, +(end - o.offset).toFixed(2)); }) }, 'Start here'),
        h('button', { class: 'btn small', onclick: change(() => { o.dur = Math.max(0.2, +(spot() - (o.offset || 0)).toFixed(2)); }) }, 'End here'),
        h('button', { class: 'btn small', onclick: change(() => { o.offset = 0; o.dur = null; }) }, 'Whole cut')),
      h('div', { class: 'field' }, h('label', {}, 'Size'), h('input', { type: 'range', min: 0.1, max: 1.3, step: 0.01, value: o.w ?? 1, onpointerdown: checkpoint,
        oninput: (e) => { o.w = +e.target.value; save('overlays'); textKey = ''; } })),
      h('div', { class: 'field' }, h('label', {}, 'Corners'), h('input', { type: 'range', min: 0, max: 80, step: 1, value: o.radius || 0, onpointerdown: checkpoint,
        oninput: (e) => { o.radius = +e.target.value; save('overlays'); textKey = ''; } }),
        h('label', { style: { flex: 'none' } }, h('input', { type: 'checkbox', checked: !!o.shadow, onchange: (e) => { o.shadow = e.target.checked; save('overlays'); emit('overlays'); } }), ' Shadow')),
      h('div', { class: 'rowbtns' }, 'Place',
        [['Right half', { x: 0.735, y: 0.5, w: 0.5 }], ['Left half', { x: 0.265, y: 0.5, w: 0.5 }], ['Fill the frame', { x: 0.5, y: 0.5, w: 1 }], ['Corner', { x: 0.8, y: 0.26, w: 0.36 }]]
          .map(([name, place]) => h('button', { class: 'btn small', onclick: change(() => Object.assign(o, place)) }, name))),
      h('p', { class: 'hint', style: { gridColumn: '1/-1' } }, 'Drag the picture to move it. Drag its corner to resize it. To change what it shows, ask Claude. The file is ', h('code', {}, o.file), '.'),
      h('div', { class: 'rowbtns' }, h('button', { class: 'btn small danger', onclick: () => deleteText(o.id) }, 'Remove from the film', h('kbd', {}, '⌫'))));
  }
  const quiet = { onkeydown: (e) => e.stopPropagation() };
  const set = (key, cast = (v) => v) => (e) => { o[key] = cast(e.target.value); save('overlays'); textKey = ''; };
  const it = film().find((x) => x.cut.id === o.anchor?.cut);
  const num = (label, key, min, max, stepSize) => h('div', { class: 'field' }, h('label', {}, label),
    h('input', { type: 'range', min, max, step: stepSize, value: o[key] ?? TEXT_DEFAULT[key], onpointerdown: checkpoint, oninput: set(key, Number) }));
  const here = () => clamp(+(filmTime() - (it?.start || 0)).toFixed(2), 0, it?.dur || 0);
  return h('div', { class: 'inspector textinsp' },
    h('h3', {}, 'Text box', h('span', {}, 'Drag it on the picture to move it.')),
    h('div', { class: 'field wide' }, h('textarea', { rows: 2, dir: 'auto', value: o.text, ...quiet, onfocus: checkpoint, oninput: set('text') })),
    h('div', { class: 'rowbtns' }, 'Style', Object.entries(TEXT_STYLES).map(([name, style]) =>
      h('button', { class: 'btn small', onclick: () => { checkpoint(); Object.assign(o, style); save('overlays'); emit('overlays'); } }, name))),
    num('Size', 'size', 2, 22, 0.2), num('Width', 'width', 0.15, 1, 0.01), num('Tilt', 'rotate', -20, 20, 0.5),
    h('div', { class: 'field' }, h('label', {}, 'Colour'),
      h('input', { type: 'color', value: /^#/.test(o.color) ? o.color : '#ffffff', oninput: set('color') }),
      h('label', { style: { flex: 'none' } }, 'Box'),
      h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(o.bg) ? o.bg : '#162f4c', oninput: set('bg') }),
      h('button', { class: 'btn small', onclick: () => { o.bg = ''; save('overlays'); emit('overlays'); } }, 'No box')),
    h('div', { class: 'field' }, h('label', {}, 'Letters'),
      h('select', { onchange: (e) => { set('font')(e); emit('overlays'); } }, Object.entries(FONTS).map(([k, [name]]) => h('option', { value: k, selected: o.font === k }, name))),
      h('select', { onchange: (e) => { set('weight', Number)(e); emit('overlays'); } }, [[400, 'Regular'], [600, 'Bold'], [700, 'Heavy']].map(([w, name]) => h('option', { value: w, selected: +o.weight === w }, name))),
      h('select', { onchange: (e) => { set('align')(e); emit('overlays'); } }, ['center', 'right', 'left'].map((a) => h('option', { value: a, selected: o.align === a }, a))),
      h('label', { style: { flex: 'none' } }, h('input', { type: 'checkbox', checked: !!o.outline, onchange: (e) => { o.outline = e.target.checked; save('overlays'); emit('overlays'); } }), ' Shadow'),
      h('label', { style: { flex: 'none' } }, h('input', { type: 'checkbox', checked: !!o.rainbow, onchange: (e) => { checkpoint(); o.rainbow = e.target.checked; save('overlays'); emit('overlays'); } }), ' Rainbow')),
    h('div', { class: 'field wide' }, h('label', {}, 'On screen'),
      `${fmt((it?.start || 0) + o.offset)} to ${fmt((it?.start || 0) + o.offset + o.dur)}. Drag its green bar under the video, or the bar's edges.`,
      h('button', { class: 'btn small', onclick: () => { checkpoint(); o.offset = here(); save('overlays'); emit('overlays'); } }, 'Start here'),
      h('button', { class: 'btn small', onclick: () => { checkpoint(); o.dur = Math.max(0.2, +(here() - o.offset).toFixed(2)); save('overlays'); emit('overlays'); } }, 'End here')),
    h('div', { class: 'rowbtns' },
      h('button', { class: 'btn small', onclick: () => { checkpoint(); const copy = { ...o, id: uid('txt'), y: clamp(o.y + 0.08, 0, 1) }; S.doc.overlays.push(copy); save('overlays'); select({ text: copy.id }); emit('overlays'); } }, 'Duplicate'),
      h('button', { class: 'btn small danger', onclick: () => deleteText(o.id) }, 'Delete the text', h('kbd', {}, '⌫'))));
}
build();
