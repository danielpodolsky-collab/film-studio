// Sound layers: your own files (music, effects, a separate recording) laid over the film.
import { S, h, emit, save, post, checkpoint, uid, fmt, clamp, toast, select, findCut, speedOf, film, placeAt } from './core.js';

// When a placed sound plays: film time it starts (t0), where in the file it starts, how long.
// The same rule is in studio/render.py (sound_window), so preview and render agree.
export function soundWindow(item, items) {
  const sound = S.doc.sounds[item.sound], total = sound ? sound.dur : 3600, a = item.anchor || {};
  if (a.film) { const start = item.in || 0; return { t0: item.offset || 0, start, len: item.dur || total - start, rate: 1 }; }
  const it = items.find((x) => x.cut.id === a.cut);
  if (!it) return null;
  if (item.sync && item.sync.clip === it.cut.clip) {            // lined up with the picture: follow the cut's in-point
    const rate = speedOf(it.cut), pos = it.cut.in + item.sync.lag, late = Math.max(0, -pos) / rate;   // it plays at its cut's speed
    return { t0: it.start + late, start: Math.max(0, pos), len: Math.min(it.dur - late, (total - Math.max(0, pos)) / rate), rate };
  }
  const start = item.in || 0;
  return { t0: it.start + (item.offset || 0), start, len: item.dur || total - start, rate: 1 };
}

// ---------- loudness above 100% in the preview ----------
// A browser element stops at volume 1. Above that, the element's sound goes through a Web Audio gain node instead.
// Once an element is routed there, its level is always set on the node (the element stays at volume 1).
export const MAX_LEVEL = 5;                                   // 500%: the sliders and the render use the same top
let ctx = null;
export function setLevel(el, level) {
  level = clamp(level, 0, MAX_LEVEL);
  if (!el._gain && level <= 1) { el.volume = level; return; }
  if (!el._gain) {
    try {
      ctx = ctx || new AudioContext();
      const node = ctx.createGain();
      ctx.createMediaElementSource(el).connect(node).connect(ctx.destination);
      el._gain = node;
    } catch { el.volume = clamp(level, 0, 1); return; }      // no Web Audio: play at 100% at most
  }
  if (ctx.state === 'suspended') ctx.resume();
  el.volume = 1;
  el._gain.gain.value = level;
}

// ---------- preview: one small player per placed sound, kept in step with the film ----------
const players = new Map();
export function syncSounds(items, T, playing) {
  for (const item of S.doc.audio) {
    const w = soundWindow(item, items);
    let el = players.get(item.id);
    const active = playing && w && w.len > 0 && T >= w.t0 && T < w.t0 + w.len;
    if (!active) { if (el && !el.paused) el.pause(); continue; }
    if (!el) { el = new Audio(`/media/proxy/${item.sound}.m4a`); el.preload = 'auto'; players.set(item.id, el); }
    const target = w.start + (T - w.t0) * w.rate, into = T - w.t0, left = w.t0 + w.len - T;
    if (el.playbackRate !== w.rate) el.playbackRate = w.rate;
    let vol = clamp(item.gain ?? 1, 0, MAX_LEVEL);
    if (item.fi > 0 && into < item.fi) vol *= into / item.fi;
    if (item.fo > 0 && left < item.fo) vol *= left / item.fo;
    setLevel(el, vol);
    if (el.paused) { el.currentTime = target; el.play().catch(() => {}); }
    else if (Math.abs(el.currentTime - target) > 0.1) el.currentTime = target;     // a draft render is the judge of lip sync
  }
  for (const [id, el] of players) if (!S.doc.audio.some((a) => a.id === id)) { el.pause(); players.delete(id); }
}
export const stopSounds = () => players.forEach((el) => { if (!el.paused) el.pause(); });

// ---------- split: one sound becomes two at film time T, with nothing lost or moved ----------
// The first part ends at T. The second part starts at T and plays on from the same second of the file.
// Each part can then be moved, trimmed or deleted by itself.
export function splitSound(id, T) {
  const items = film(), item = S.doc.audio.find((a) => a.id === id);
  if (!item) return false;
  const cut = findCut(item.anchor?.cut);
  if (item.sync && cut && item.sync.clip === cut.clip) {
    toast('This sound is lined up with its clip. Split the cut instead (click the cut, then S): the sound splits with it.');
    return true;
  }
  const w = soundWindow(item, items);
  const into = w ? T - w.t0 : -1;
  if (!w || into < 0.1 || w.len - into < 0.1) {
    toast('Put the playhead inside the sound bar, away from its ends, then split.');
    return true;
  }
  checkpoint();
  const second = { ...JSON.parse(JSON.stringify(item)), id: uid('snd'), in: +(w.start + into * w.rate).toFixed(3),
    dur: +(w.len - into).toFixed(3), fi: 0 };
  item.dur = +into.toFixed(3); item.fo = 0;                // the first part keeps its fade in, the second keeps its fade out
  delete second.sync; delete second.syncBefore;
  placeAt(second, T);
  S.doc.audio.splice(S.doc.audio.indexOf(item) + 1, 0, second);
  save('audio'); select({ sound: second.id }); emit('audio');
  toast('Sound split in two. Select a part to move, trim or delete it.');
  return true;
}

// ---------- add, delete ----------
export function addSound(soundId, spot, underWholeFilm) {
  const sound = S.doc.sounds[soundId];
  if (!sound) return;
  if (!underWholeFilm && !spot) return toast('Open the film and stop where the sound should start.');
  checkpoint();
  const item = { id: uid('snd'), kind: 'sound', sound: soundId, title: sound.name, gain: 1, in: 0, dur: null, fi: 0, fo: 0,
    ...(underWholeFilm ? { anchor: { film: true }, offset: 0 } : { anchor: { cut: spot.cut.id }, offset: spot.offset }) };
  S.doc.audio.push(item); save('audio');
  select({ sound: item.id }); emit('audio');
  toast(underWholeFilm ? 'The sound runs from the start of the film.' : 'The sound starts at the playhead.');
}
export function deleteSound(id = S.sel.sound) {
  const at = S.doc.audio.findIndex((a) => a.id === id);
  if (at < 0) return;
  checkpoint(); S.doc.audio.splice(at, 1); S.sel.sound = null; save('audio'); emit('audio');
}

// ---------- the panel for the selected sound ----------
export function soundInspector(spotNow, filmTimeNow) {
  const item = S.doc.audio.find((a) => a.id === S.sel.sound);
  if (!item) return h('div', {});
  const sound = S.doc.sounds[item.sound], cut = findCut(item.anchor?.cut);
  const quiet = { onkeydown: (e) => e.stopPropagation() };
  const change = (fn) => () => { checkpoint(); fn(); save('audio'); emit('audio'); };
  const number = (label, key, hint) => h('div', { class: 'field' }, h('label', {}, label),
    h('input', { type: 'number', min: 0, step: 0.1, value: item[key] ?? '', placeholder: hint, style: { width: '84px' }, ...quiet,
      onchange: (e) => { checkpoint(); item[key] = e.target.value === '' ? null : Math.max(0, +e.target.value); save('audio'); emit('audio'); } }), 'seconds');
  const synced = item.sync && cut && item.sync.clip === cut.clip;
  const volOut = h('output', {}, `${Math.round((item.gain ?? 1) * 100)}%`);
  return h('div', { class: 'inspector soundinsp' },
    h('h3', {}, 'Sound', h('span', { dir: 'auto' }, `${item.title}${sound ? `, ${fmt(sound.dur)} long` : ', its file is missing'}`)),
    h('div', { class: 'field wide' }, h('label', {}, 'Volume'),
      h('input', { type: 'range', min: 0, max: MAX_LEVEL, step: 0.05, value: item.gain ?? 1, onpointerdown: checkpoint,
        oninput: (e) => { item.gain = +e.target.value; volOut.textContent = `${Math.round(item.gain * 100)}%`; save('audio'); } }), volOut),
    h('p', { class: 'hint', style: { gridColumn: '1/-1', margin: 0 } }, 'Drag its blue bar under the video to move it. Drag the bar\'s edges to trim it.'),
    h('div', { class: 'rowbtns' }, 'Where',
      h('button', { class: 'btn small' + (item.anchor?.film ? ' solid' : ''), onclick: change(() => { item.anchor = { film: true }; item.offset = 0; delete item.sync; }) }, 'From the start of the film'),
      h('button', { class: 'btn small', onclick: change(() => {
        const spot = spotNow();
        if (item.anchor?.film) item.offset = filmTimeNow(); else if (spot) { item.anchor = { cut: spot.cut.id }; item.offset = spot.offset; delete item.sync; }
      }) }, 'Start it at the playhead')),
    synced
      ? h('div', { class: 'rowbtns' }, `Lined up with this clip's picture (shift ${item.sync.lag > 0 ? '+' : ''}${item.sync.lag.toFixed(2)} s, match score ${item.sync.score ?? '?'}; above 6 is a clear match).`,
        h('button', { class: 'btn small', onclick: change(() => { delete item.sync; }) }, 'Unlink'),
        cut.volume > 0 && h('button', { class: 'btn small ai', onclick: () => { checkpoint(); cut.volBefore = cut.volume; cut.volume = 0; save('cuts'); emit('cuts'); } }, "Turn the clip's own sound off"))
      : cut && h('div', { class: 'rowbtns' },
        h('button', { class: 'btn small ai', title: 'For a separate recording of the same take. The studio matches the two sounds.',
          onclick: async () => { await post('/api/align-sound', { item: item.id }); toast('Listening to both sounds to line them up.'); } }, "Line it up with this clip's own sound")),
    !synced && number('Skip the first', 'in', '0'), !synced && number('Play for', 'dur', 'all'),
    number('Fade in', 'fi', '0'), number('Fade out', 'fo', '0'),
    h('div', { class: 'rowbtns' },
      h('button', { class: 'btn small', onclick: () => splitSound(item.id, filmTimeNow()) }, 'Split here', h('kbd', {}, 'S')),
      h('button', { class: 'btn small danger', onclick: () => deleteSound(item.id) }, 'Remove this sound', h('kbd', {}, '⌫'))));
}
