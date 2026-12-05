// The timeline: the accepted cuts in film order, plus Claude's proposals waiting above it.
import { S, h, on, emit, save, checkpoint, fmt, clamp, film, filmLength, findLine, placeCut, placeAt, sceneColor, select, toast, speedOf } from './core.js';
import { seekFilm, showCut, openClip, showText, filmTime } from './stage.js';
import { lineText } from './script.js';
import { soundWindow } from './sound.js';

const root = document.getElementById('timeline');
let track = null, head = null, dragId = null;

export function setPlayhead(T) {
  if (head) head.style.left = `${T * S.pps}px`;
}

function proposals() {
  const list = S.doc.cuts.filter((c) => c.proposed);
  if (!list.length) return null;
  const decide = (cut, yes) => () => {
    checkpoint();
    if (yes) { cut.proposed = false; placeCut(cut); S.sel.cut = cut.id; }
    else S.doc.cuts.splice(S.doc.cuts.indexOf(cut), 1);
    save('cuts'); emit('cuts');
  };
  return h('div', { class: 'props' }, h('b', { style: { color: 'var(--ai)' } }, `Claude proposes ${list.length}:`),
    list.slice(0, 6).map((cut) => h('span', { class: 'prop' },
      h('span', { class: 'he', title: 'Click to look at this stretch of the raw clip',
        onclick: () => { select({ line: cut.line }); openClip(cut.clip, { in: cut.in, out: cut.out }); } },
        lineText(cut.line).slice(0, 40)),
      cut.score && `${Math.round(cut.score * 100)}%`,
      h('button', { class: 'btn small ai', onclick: decide(cut, true) }, 'Accept'),
      h('button', { class: 'btn small danger', onclick: decide(cut, false) }, 'Reject'))),
    list.length > 6 && `and ${list.length - 6} more`);
}

function ruler(length) {
  const every = S.pps >= 60 ? 1 : S.pps >= 25 ? 5 : 10, marks = [];
  for (let t = 0; t <= length + every; t += every) marks.push(h('i', { style: { left: `${t * S.pps}px` } }, fmt(t).slice(0, -3)));
  return h('div', { class: 'ruler' }, marks);
}

function block(item) {
  const { cut, start, dur } = item;
  const found = cut.line && findLine(cut.line);
  const label = found ? `${found.line.speaker ? found.line.speaker + ': ' : ''}${found.line.text}` : (S.doc.clips[cut.clip]?.name || '');
  return h('button', {
    class: 'cut' + (S.sel.cut === cut.id ? ' sel' : '') + (cut.freeze ? ' freeze' : ''), draggable: true, title: label,
    style: { left: `${start * S.pps}px`, width: `${Math.max(10, dur * S.pps - 2)}px`,
      backgroundImage: `url(/media/thumb/${cut.clip}.jpg)`, '--band': sceneColor(cut.scene) },
    onclick: (e) => { e.stopPropagation(); select({ cut: cut.id, line: cut.line || S.sel.line }); showCut(cut.id); },
    ondragstart: (e) => { if (trimming) return e.preventDefault(); dragId = cut.id; e.dataTransfer.effectAllowed = 'move'; },
  }, h('i', { class: 'edge l', title: 'Drag to change where this cut starts', onclick: (e) => e.stopPropagation(), onpointerdown: (e) => trim(e, item, 'left') }),
  h('span', { class: 'dur' }, `${dur.toFixed(1)} s`, cut.freeze ? h('b', { class: 'speedtag' }, 'Freeze') : speedOf(cut) !== 1 && h('b', { class: 'speedtag' }, `${speedOf(cut)}×`)), h('span', { class: 'lab' }, cut.freeze ? '' : label),
  h('i', { class: 'edge r', title: 'Drag to change where this cut ends', onclick: (e) => e.stopPropagation(), onpointerdown: (e) => trim(e, item, 'right') }));
}

// Drag an edge of a cut to make it shorter or longer. The viewer shows the frame at that edge while you drag.
// Right edge: the cut ends earlier or later. Left edge: it starts on an earlier or a later frame.
// A cut can grow only as far as its raw clip goes. The cuts after it slide along.
let trimming = false;
function trim(e, item, side) {
  const cut = item.cut, clip = S.doc.clips[cut.clip], in0 = cut.in, out0 = cut.out, sp = speedOf(cut);
  if (!clip) return;
  // Texts, pictures and sounds on this cut: when the start moves, they stay on the same moment of the picture.
  const tied = [...S.doc.overlays, ...S.doc.audio].filter((x) => x.anchor?.cut === cut.id && !x.sync).map((x) => [x, x.offset || 0]);
  const snap = snapTo(film());
  trimming = true;
  const f0 = +cut.freeze || 0;
  gesture(e, (dt) => {
    if (S.mode !== 'film') { S.mode = 'film'; emit('mode'); }
    if (f0) {                                                                 // a freeze frame: an edge changes how long it holds
      cut.freeze = +clamp(side === 'right' ? snap(item.start + f0 + dt) - item.start : f0 - dt, 0.2, 30).toFixed(3);
      barDrag = false; render(); barDrag = true;
      showTip(item.start, cut.freeze);
      seekFilm(item.start + 0.01);
      return;
    }
    if (side === 'right') {
      const end = snap(item.start + (out0 - in0) / sp + dt);                  // film time of the new end
      cut.out = +clamp(in0 + (end - item.start) * sp, in0 + 2 * FRAME, clip.dur).toFixed(3);
    } else {
      cut.in = +clamp(Math.round((in0 + dt * sp) / FRAME) * FRAME, 0, out0 - 2 * FRAME).toFixed(3);
      for (const [x, off0] of tied) x.offset = Math.max(0, +(off0 - (cut.in - in0) / sp).toFixed(3));
    }
    barDrag = false; render(); barDrag = true;                                // redraw now: the cuts after this one slide
    showTip(item.start, (cut.out - cut.in) / sp);
    seekFilm(side === 'right' ? item.start + (cut.out - cut.in) / sp - FRAME : item.start + 0.001);
  }, () => {
    trimming = false;
    save('cuts'); if (side === 'left' && tied.length) { save('overlays'); save('audio'); }
    select({ cut: cut.id, line: cut.line || S.sel.line }); emit('cuts');
  }, () => { trimming = false; select({ cut: cut.id, line: cut.line || S.sel.line }); showCut(cut.id); });
}

function drop(e) {
  e.preventDefault();
  const cut = S.doc.cuts.find((c) => c.id === dragId);
  dragId = null;
  if (!cut) return;
  const x = e.clientX - track.getBoundingClientRect().left;
  const items = film().filter((it) => it.cut !== cut);
  const before = items.find((it) => x < (it.start + it.dur / 2) * S.pps);   // drop before the first block whose middle is right of the pointer
  checkpoint();
  S.doc.cuts.splice(S.doc.cuts.indexOf(cut), 1);
  S.doc.cuts.splice(before ? S.doc.cuts.indexOf(before.cut) : S.doc.cuts.length, 0, cut);
  save('cuts'); emit('cuts');
}

// ---------- text, picture and sound bars ----------
// Drag a bar to move it in time. Drag an edge to change where it starts or ends.
// A bar snaps to cut edges and to the playhead, and otherwise lands on a whole frame.
let barDrag = false, tip = null, trackHeight = 132;
const FRAME = 1 / 30, MIN_LEN = 0.2;

function overlayWindow(o, items) {
  const it = items.find((x) => x.cut.id === o.anchor?.cut);
  if (!it) return null;
  const offset = o.offset || 0;
  return { t0: it.start + offset, len: o.dur || Math.max(MIN_LEN, it.dur - offset) };
}
function laneOf(ends, w) {               // the first row where this bar does not overlap an earlier one
  let lane = ends.findIndex((end) => end <= w.t0 + 1e-6);
  if (lane < 0) lane = ends.length;
  ends[lane] = w.t0 + w.len;
  return Math.min(lane, 3);
}
function snapTo(items) {
  const marks = [0, ...items.map((it) => it.start + it.dur), filmTime()];
  return (T) => marks.find((m) => Math.abs(m - T) * S.pps < 7) ?? Math.round(T / FRAME) * FRAME;
}
// One pointer gesture on a bar: a small movement is a click, a larger one is a drag.
function gesture(e, onDrag, onDone, onClick) {
  e.preventDefault(); e.stopPropagation();
  const x0 = e.clientX; let moved = false;
  const move = (ev) => {
    if (!moved && Math.abs(ev.clientX - x0) < 3) return;
    if (!moved) { checkpoint(); moved = true; barDrag = true; }
    onDrag((ev.clientX - x0) / S.pps);
  };
  const up = () => {
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
    barDrag = false; if (tip) tip.hidden = true;
    moved ? onDone() : onClick();
  };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
}
function showTip(t0, len) {
  if (!tip) return;
  tip.hidden = false; tip.style.left = `${t0 * S.pps}px`;
  tip.textContent = `${fmt(t0)} to ${fmt(t0 + len)}`;
}
function bar(cls, label, title, w, top, handlers) {
  const el = h('span', { class: `marker ${cls}`, title, onclick: (e) => e.stopPropagation(),
    style: { left: `${w.t0 * S.pps}px`, width: `${Math.max(10, w.len * S.pps)}px`, top: `${top}px` } },
    h('i', { class: 'edge l', onpointerdown: (e) => handlers('left', e, el) }), label, h('i', { class: 'edge r', onpointerdown: (e) => handlers('right', e, el) }));
  el.addEventListener('pointerdown', (e) => handlers('move', e, el));
  return el;
}
const paintBar = (el, t0, len) => { el.style.left = `${t0 * S.pps}px`; el.style.width = `${Math.max(10, len * S.pps)}px`; showTip(t0, len); };

function markers(items) {
  const length = filmLength(), snap = snapTo(items), dots = [], ovEnds = [], auEnds = [];
  const overlays = S.doc.overlays.map((o) => ({ o, w: overlayWindow(o, items) })).filter((x) => x.w).sort((a, b) => a.w.t0 - b.w.t0);
  for (const { o, w } of overlays) {
    const top = 80 + laneOf(ovEnds, w) * 16;
    dots.push(bar('ov' + (o.id === S.sel.text ? ' sel' : ''), o.kind === 'text' ? o.text : (o.title || 'picture'),
      'Drag to move. Drag an edge to change the length.', w, top, (mode, e, el) => {
        const in0 = o.in || 0;
        gesture(e, (dt) => {
          if (mode === 'right') { o.dur = +(Math.max(w.t0 + MIN_LEN, snap(w.t0 + w.len + dt)) - w.t0).toFixed(3); return paintBar(el, w.t0, o.dur); }
          const end = w.t0 + w.len;
          const T = mode === 'move' ? snap(Math.min(Math.max(0, w.t0 + dt), length - MIN_LEN)) : snap(Math.min(Math.max(0, w.t0 + dt), end - MIN_LEN));
          o.dur = +(mode === 'move' ? w.len : end - T).toFixed(3);
          if (mode === 'left' && o.kind !== 'text') o.in = Math.max(0, +(in0 + T - w.t0).toFixed(3));     // a video picture keeps its own timing
          placeAt(o, T); paintBar(el, T, o.dur);
        }, () => { save('overlays'); emit('overlays'); const now = overlayWindow(o, film()); showText(o.id); if (mode === 'right' && now) seekFilm(now.t0 + now.len - 0.04); },
        () => showText(o.id));
      }));
  }
  const sounds = S.doc.audio.map((a) => ({ a, w: soundWindow(a, items) })).filter((x) => x.w && x.w.len > 0 && x.w.t0 < length).sort((a, b) => a.w.t0 - b.w.t0);
  const base = 82 + Math.max(1, ovEnds.length) * 16;
  for (const { a, w } of sounds) {
    const shown = { t0: w.t0, len: Math.min(w.len, length - w.t0) };
    const top = base + laneOf(auEnds, shown) * 16, total = S.doc.sounds[a.sound]?.dur ?? 3600;
    dots.push(bar('au' + (a.id === S.sel.sound ? ' sel' : ''), a.title, 'Drag to move. Drag an edge to trim.', shown, top, (mode, e, el) => {
      const synced = a.sync && items.some((it) => it.cut.id === a.anchor?.cut && it.cut.clip === a.sync.clip);
      gesture(e, (dt) => {
        if (synced) return;                                         // lined up with its clip: it must not slide
        if (mode === 'right') { a.dur = +Math.min(Math.max(MIN_LEN, snap(w.t0 + shown.len + dt) - w.t0), total - w.start).toFixed(3); return paintBar(el, w.t0, a.dur); }
        const end = w.t0 + shown.len;
        if (mode === 'move') { const T = snap(Math.min(Math.max(0, w.t0 + dt), length - MIN_LEN)); placeAt(a, T); return paintBar(el, T, shown.len); }
        const T = snap(Math.min(Math.max(Math.max(0, w.t0 - w.start), w.t0 + dt), end - MIN_LEN));   // the left edge cannot go before the file's first second
        a.in = +(w.start + T - w.t0).toFixed(3); a.dur = +(end - T).toFixed(3);
        placeAt(a, T); paintBar(el, T, a.dur);
      }, () => { if (synced) toast('This sound is lined up with its clip. Press «Unlink» in its panel to move it freely.'); save('audio'); select({ sound: a.id }); emit('audio'); },
      () => select({ sound: a.id }));
    }));
  }
  trackHeight = Math.max(132, base + Math.max(1, auEnds.length) * 16 + 8);
  tip = h('span', { class: 'bartip', hidden: true });
  dots.push(tip);
  return dots;
}

export function render() {
  if (barDrag) return;                       // never rebuild the bars under the pointer
  const items = film(), length = filmLength();
  head = h('div', { class: 'playhead' });
  track = h('div', { class: 'track', style: { width: `${Math.max(200, (length + 2) * S.pps)}px` },
    ondragover: (e) => e.preventDefault(), ondrop: drop,
    onclick: (e) => { if (items.length) { S.mode = 'film'; emit('mode'); seekFilm((e.clientX - track.getBoundingClientRect().left) / S.pps); } } },
    items.length ? [ruler(length), ...items.map(block), ...markers(items), head]
      : h('div', { class: 'emptytl' }, 'Cuts land here in script order. Drag a cut to move it.'));
  track.style.height = `${items.length ? trackHeight : 132}px`;
  const scroll = root.querySelector('.tlscroll')?.scrollLeft || 0;
  root.replaceChildren(
    h('div', { class: 'tlhead' }, h('b', {}, 'Timeline'), `${items.length} cuts, ${fmt(length)}`,
      proposals(), h('span', { class: 'grow' }),
      'Zoom', h('input', { type: 'range', min: 12, max: 200, value: S.pps, oninput: (e) => { S.pps = +e.target.value; render(); } })),
    h('div', { class: 'tlscroll' }, track));
  root.querySelector('.tlscroll').scrollLeft = scroll;
}

on((what) => { if (['all', 'cuts', 'clips', 'sel', 'scenes', 'overlays', 'audio', 'sounds'].includes(what)) render(); });
