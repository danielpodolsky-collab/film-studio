// Shared state, the server calls, and small helpers. Every panel imports from here.

export const S = {
  doc: null,            // the whole project, as the server holds it
  revs: {},             // revision per section, to detect a newer copy
  sel: { line: null, cut: null, clip: null, text: null, sound: null },
  mode: 'source',       // 'source' = one raw clip, 'film' = the timeline
  mark: { in: null, out: null },
  jobs: [], offline: false, pps: 70,
};

export const SCENE_COLORS = ['#ffb23e', '#7bdc9c', '#6fb7ff', '#f0707f', '#c79bff', '#ffd86b', '#5fd6d0', '#ff9a62'];
export const FPS = 30;

const subs = [];
export const on = (fn) => subs.push(fn);
export const emit = (what = 'all') => subs.forEach((fn) => fn(what));

// h('div', {class:'x', onclick: fn}, child, 'text') -> element
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k.startsWith('data-') || k.startsWith('aria-') || k === 'for') el.setAttribute(k, v);
    else el[k] = v;
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function toast(text) {
  const el = h('div', { class: 'toast' }, text);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), 5000);
}

export const uid = (p) => `${p}_${Math.random().toString(16).slice(2, 10)}`;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export function fmt(t) {
  if (t == null || isNaN(t)) return '–';
  const m = Math.floor(t / 60), s = Math.floor(t % 60), f = Math.round((t % 1) * FPS) % FPS;
  return `${m}:${String(s).padStart(2, '0')}.${String(f).padStart(2, '0')}`;
}

// ---------- server ----------
const timers = {}, pending = new Set();

export async function boot() {
  S.doc = await (await fetch('/api/project')).json();
  S.revs = { ...S.doc.revs };
}

// Save one section a moment after the last change.
export const unsaved = () => pending.size > 0;
export function save(name) {
  pending.add(name); emit('saved');
  clearTimeout(timers[name]);
  timers[name] = setTimeout(() => flush(name), 350);
}

async function flush(name) {
  timers[name] = null;
  let body;
  try {
    const res = await fetch('/api/section/' + name, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rev: S.revs[name], value: S.doc[name] }),
    });
    body = await res.json();
  } catch {                             // the studio is not running: keep the change here and try again
    S.saveFailed = true; emit('saved');
    if (!timers[name]) timers[name] = setTimeout(() => flush(name), 3000);
    return;
  }
  S.saveFailed = false; S.lastSaved = Date.now();
  S.revs[name] = body.rev;
  if (!timers[name]) pending.delete(name);
  emit('saved');
  if (!body.ok) {                       // Claude or another tab saved first
    S.doc[name] = body.value;
    toast('This part changed elsewhere. The newer version is loaded.');
    emit(name);
  }
}

// Ask the server what changed. Reload only sections with no unsaved edit here.
export async function poll() {
  try {
    const body = await (await fetch('/api/revs')).json();
    S.jobs = body.jobs; S.offline = false;
    for (const [name, rev] of Object.entries(body.revs)) {
      if (rev !== S.revs[name] && !pending.has(name)) {
        const sec = await (await fetch('/api/section/' + name)).json();
        S.doc[name] = sec.value; S.revs[name] = sec.rev;
        emit(name);
      }
    }
  } catch { S.offline = true; }
  emit('jobs');
}

export const post = (url, body = {}) => fetch(url, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then((r) => r.json());

// ---------- undo (script and cuts) ----------
const undo = [];
export function checkpoint() {
  undo.push(JSON.stringify({ scenes: S.doc.scenes, cuts: S.doc.cuts, overlays: S.doc.overlays, audio: S.doc.audio }));
  if (undo.length > 80) undo.shift();
}
export function undoLast() {
  const last = undo.pop();
  if (!last) return toast('Nothing to undo.');
  Object.assign(S.doc, JSON.parse(last));
  save('scenes'); save('cuts'); save('overlays'); save('audio'); emit('all');
}

// ---------- lookups ----------
export function findLine(id) {
  for (const scene of S.doc.scenes) {
    const line = scene.lines.find((l) => l.id === id);
    if (line) return { line, scene };
  }
  return null;
}
export function lineOrder() {
  const order = new Map(); let i = 0;
  for (const scene of S.doc.scenes) for (const line of scene.lines) order.set(line.id, i++);
  return order;
}
export const sceneColor = (sceneId) =>
  SCENE_COLORS[Math.max(0, S.doc.scenes.findIndex((s) => s.id === sceneId)) % SCENE_COLORS.length];
export const cutsOfLine = (lineId) => S.doc.cuts.filter((c) => c.line === lineId && !c.proposed);
export const findCut = (id) => S.doc.cuts.find((c) => c.id === id);

// How fast a cut plays: 2 is twice as fast. The same rule is in studio/render.py (speed_of).
export const speedOf = (cut) => Math.min(8, Math.max(0.25, +(cut?.speed) || 1));

// The film: accepted cuts in order, each with its start on the film clock.
export function film() {
  let t = 0;
  return S.doc.cuts.filter((c) => !c.proposed && S.doc.clips[c.clip] && c.out > c.in).map((cut) => {
    const raw = cut.freeze ? +cut.freeze : (cut.out - cut.in) / speedOf(cut);   // a freeze frame lasts its own seconds
    const item = { cut, start: t, dur: Math.round(raw * FPS) / FPS };           // a whole number of frames, like the render
    t += item.dur;
    return item;
  });
}
export const filmLength = () => film().reduce((a, b) => a + b.dur, 0);

// Put a cut where the script says it belongs: after the last cut of an earlier or equal line.
export function placeCut(cut) {
  const order = lineOrder();
  const mine = order.has(cut.line) ? order.get(cut.line) : Infinity;
  let at = -1;
  S.doc.cuts.forEach((c, i) => {
    if (c !== cut && !c.proposed && (order.has(c.line) ? order.get(c.line) : -1) <= mine) at = i;
  });
  const old = S.doc.cuts.indexOf(cut);
  if (old >= 0) { S.doc.cuts.splice(old, 1); if (old <= at) at -= 1; }
  S.doc.cuts.splice(at + 1, 0, cut);
}

// How far a scene is: spoken lines that already have a cut.
export function sceneProgress(scene) {
  const spoken = scene.lines.filter((l) => l.kind === 'line');
  if (!spoken.length) {
    const any = S.doc.cuts.some((c) => c.scene === scene.id && !c.proposed);
    return { done: any ? 1 : 0, total: 1 };
  }
  return { done: spoken.filter((l) => cutsOfLine(l.id).length).length, total: spoken.length };
}

// Start a text, a picture or a sound at film time T. It joins the cut that plays at T,
// so it keeps following that cut when the edit changes.
export function placeAt(item, T) {
  const items = film();
  if (!items.length) return;
  T = Math.max(0, T);
  if (item.anchor?.film) { item.offset = +T.toFixed(3); return; }
  const it = items.find((x) => T < x.start + x.dur) || items[items.length - 1];
  item.anchor = { cut: it.cut.id };
  item.offset = Math.max(0, +(T - it.start).toFixed(3));
}

export function select(part) {
  if (!('text' in part)) S.sel.text = null;          // choosing a line, cut or clip lets go of the text box
  if (!('sound' in part)) S.sel.sound = null;
  Object.assign(S.sel, part);
  emit('sel');
}
