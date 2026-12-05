// Colour looks. A look is a preset plus fine-tune sliders. resolve() turns it into plain
// numbers (a "grade"). The viewer applies those numbers as an SVG filter; the render applies
// the same numbers with ffmpeg (studio/render.py, grade_filters). One set of maths, two places.
import { S, h, on, emit, save, toast, findCut, clamp } from './core.js';

// gain = red/green/blue balance, sat = colour strength, con = contrast, bri = brightness,
// gam = midtones per channel (below 1 lifts), lift = raised blacks per channel, vig = dark edge.
const P = (name, o = {}) => ({ name, gain: [1, 1, 1], sat: 1, con: 1, bri: 0, gam: [1, 1, 1], lift: [0, 0, 0], vig: 0, ...o });
export const PRESETS = {
  none: P('Original'),
  clean: P('Clean daylight', { gain: [0.95, 1, 1.10], sat: 1.05, con: 1.06 }),
  crisp: P('Crisp office', { gain: [0.93, 1, 1.13], con: 1.14, bri: -0.01 }),
  airy: P('Bright and airy', { gain: [0.98, 1, 1.04], sat: 1.04, con: 0.95, bri: 0.045, lift: [0.02, 0.02, 0.02] }),
  sitcom: P('Sitcom punch', { gain: [0.98, 1, 1.04], sat: 1.25, con: 1.12, bri: 0.015 }),
  mock: P('Mockumentary', { gain: [0.97, 1, 1.03], sat: 0.78, con: 1.08, bri: -0.01, lift: [0.015, 0.015, 0.015] }),
  film: P('Soft film', { sat: 0.9, con: 0.94, gam: [1, 1, 0.97], lift: [0.045, 0.045, 0.05] }),
  warm: P('Candle warm', { gain: [1.07, 1, 0.90], sat: 1.08, con: 1.04, lift: [0.01, 0.01, 0.01] }),
  teal: P('Teal and orange', { gain: [1.06, 1, 0.96], sat: 1.12, con: 1.1, gam: [0.96, 1, 1.06], lift: [0, 0.02, 0.045] }),
  cinema: P('Cinema night', { gain: [0.97, 1, 1.06], sat: 0.92, con: 1.2, bri: -0.035, vig: 0.4 }),
  seventies: P('Seventies', { gain: [1.08, 1, 0.86], sat: 0.82, con: 0.95, lift: [0.05, 0.04, 0.03], vig: 0.25 }),
  bw: P('Black and white', { sat: 0, con: 1.12 }),
  noir: P('Noir', { sat: 0, con: 1.35, bri: -0.03, vig: 0.5 }),
  hacked: P('Hacked green', { gain: [0.85, 1.08, 0.9], sat: 0.8, con: 1.2, lift: [0, 0.03, 0], vig: 0.35 }),
};
export const LOOK_DEFAULT = { preset: 'none', amount: 1, warmth: 0, tint: 0, bright: 0, contrast: 0, sat: 0, fade: 0, vignette: 0, wb: null };
const LUMA = [0.2126, 0.7152, 0.0722];
const r5 = (v) => Math.round(v * 1e5) / 1e5;

export function resolve(lookIn) {
  if (!lookIn) return null;
  const look = { ...LOOK_DEFAULT, ...lookIn }, p = PRESETS[look.preset] || PRESETS.none, a = look.amount;
  const mix = (identity, v) => identity + (v - identity) * a;          // amount blends the preset in
  let gain = p.gain.map((g) => mix(1, g));
  gain = [gain[0] * (1 + 0.18 * look.warmth), gain[1] * (1 - 0.12 * look.tint), gain[2] * (1 - 0.18 * look.warmth)];
  if (look.wb) gain = gain.map((g, i) => g * look.wb[i]);
  const lum = LUMA[0] * gain[0] + LUMA[1] * gain[1] + LUMA[2] * gain[2];
  gain = gain.map((g) => g / lum);                                     // a colour shift must not change brightness
  const sat = Math.max(0, mix(1, p.sat) * (1 + look.sat));
  const con = mix(1, p.con) * (1 + look.contrast), bri = mix(0, p.bri) + look.bright * 0.25;
  const lift = p.lift.map((l) => clamp(mix(0, l) + look.fade * 0.12, 0, 0.5));
  const m = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m.push(r5((LUMA[j] * (1 - sat) + (i === j ? sat : 0)) * gain[j]));
  return { m, slope: [con, con, con].map(r5), icpt: [0, 0, 0].map(() => r5(0.5 * (1 - con) + bri)),
    exp: p.gam.map((g) => r5(mix(1, g))), amp: lift.map((l) => r5(1 - l)), off: lift.map(r5),
    vig: r5(clamp(mix(0, p.vig) + look.vignette, 0, 1)) };
}

// ---------- the SVG filter the viewer uses ----------
const NS = 'http://www.w3.org/2000/svg';
let host = null;
export function setFilter(id, g) {
  if (!host) { host = document.createElementNS(NS, 'svg'); host.setAttribute('style', 'position:absolute;width:0;height:0'); document.body.append(host); }
  host.querySelector(`#${id}`)?.remove();
  if (!g) return;
  const fn = (kind, a, b, c) => 'RGB'.split('').map((ch, i) => kind === 'linear'
    ? `<feFunc${ch} type="linear" slope="${a[i]}" intercept="${b[i]}"/>`
    : `<feFunc${ch} type="gamma" amplitude="${a[i]}" exponent="${b[i]}" offset="${c[i]}"/>`).join('');
  const m = g.m;
  const holder = document.createElementNS(NS, 'svg');
  holder.innerHTML = `<filter id="${id}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
    <feColorMatrix type="matrix" values="${m[0]} ${m[1]} ${m[2]} 0 0  ${m[3]} ${m[4]} ${m[5]} 0 0  ${m[6]} ${m[7]} ${m[8]} 0 0  0 0 0 1 0"/>
    <feComponentTransfer>${fn('linear', g.slope, g.icpt)}</feComponentTransfer>
    <feComponentTransfer>${fn('gamma', g.amp, g.exp, g.off)}</feComponentTransfer></filter>`;
  host.append(holder.firstElementChild);
}
export const gradeFor = (cut) => cut?.grade || S.doc.film.grade || null;
// Put the look of a cut (or the film look) on one of the two video elements. Returns the vignette amount.
export function applyLook(video, index, cut) {
  const g = gradeFor(cut);
  setFilter(`live${index}`, g);
  video.style.filter = g ? `url(#live${index})` : '';
  return g?.vig || 0;
}

// ---------- white balance from a click ----------
// Read the colour under the pointer from the video frame and make it neutral grey.
export function whiteFromClick(video, e) {
  const r = video.getBoundingClientRect();
  const x = clamp((e.clientX - r.left) / r.width, 0, 1) * video.videoWidth, y = clamp((e.clientY - r.top) / r.height, 0, 1) * video.videoHeight;
  const c = document.createElement('canvas'); c.width = c.height = 9;
  const ctx = c.getContext('2d'); ctx.drawImage(video, x - 4, y - 4, 9, 9, 0, 0, 9, 9);
  const d = ctx.getImageData(0, 0, 9, 9).data; let s = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) { s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; }
  const avg = (s[0] + s[1] + s[2]) / 3;
  if (avg < 40 * 81) return toast('That spot is too dark. Click something white or light grey.');
  editLook((look) => { look.wb = s.map((v) => r5(clamp(avg / v, 0.6, 1.7))); });
  toast('White balance set from that spot.');
}

// ---------- the Look panel (right side) ----------
let scope = 'film';
function target() {
  const cut = scope === 'cut' ? findCut(S.sel.cut) : null;
  return cut || S.doc.film;
}
function editLook(fn) {
  const t = target();
  t.look = { ...LOOK_DEFAULT, ...(t.look || (t !== S.doc.film ? S.doc.film.look : null) || {}) };
  fn(t.look);
  t.grade = resolve(t.look);
  save(t === S.doc.film ? 'film' : 'cuts');
  emit('look');
}
function thumbs() {                     // one small filter per preset, for the picture on each button
  const base = { ...LOOK_DEFAULT, wb: (target().look || S.doc.film.look || {}).wb || null };
  for (const id of Object.keys(PRESETS)) setFilter(`pre-${id}`, resolve({ ...base, preset: id }));
}
export function lookPanel() {
  const cut = findCut(S.sel.cut);
  if (scope === 'cut' && !cut) scope = 'film';
  const t = target(), look = { ...LOOK_DEFAULT, ...(t.look || (scope === 'cut' ? S.doc.film.look : null) || {}) };
  const own = scope === 'cut' && !!cut?.look;
  thumbs();
  const clipId = cut?.clip || S.sel.clip || Object.keys(S.doc.clips)[0];
  const slider = (label, key, min, max, step) => {
    const out = h('output', {}, (+look[key]).toFixed(2));
    return h('div', { class: 'field' }, h('label', {}, label),
      h('input', { type: 'range', min, max, step, value: look[key],
        oninput: (e) => { out.textContent = (+e.target.value).toFixed(2); editLook((l) => { l[key] = +e.target.value; }); } }), out);
  };
  return [
    h('div', { class: 'row' },
      h('button', { class: 'btn small' + (scope === 'film' ? ' solid' : ''), onclick: () => { scope = 'film'; emit('look'); } }, 'Whole film'),
      h('button', { class: 'btn small' + (scope === 'cut' ? ' solid' : ''), disabled: !cut, onclick: () => { scope = 'cut'; emit('look'); } }, 'This cut only'),
      own && h('button', { class: 'btn small', onclick: () => { delete cut.look; delete cut.grade; save('cuts'); emit('look'); } }, 'Back to the film look')),
    h('p', { class: 'hint' }, scope === 'film' ? 'Every cut gets this look, unless a cut has its own.'
      : own ? 'This cut has its own look.' : 'This cut follows the film look. Change anything here to give it its own.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn small ai', onclick: () => { S.pickWhite = true; toast('Now click something white in the picture, such as the wall.'); } }, 'Fix the colour cast: pick something white'),
      look.wb && h('button', { class: 'btn small', onclick: () => editLook((l) => { l.wb = null; }) }, 'Clear the white pick')),
    h('div', { class: 'looks' }, Object.entries(PRESETS).map(([id, p]) =>
      h('button', { class: 'lookbtn' + (look.preset === id ? ' on' : ''), onclick: () => editLook((l) => { l.preset = id; }) },
        h('span', { class: 'pic', style: { backgroundImage: clipId ? `url(/media/thumb/${clipId}.jpg)` : 'none', filter: `url(#pre-${id})` } }), p.name))),
    slider('Amount', 'amount', 0, 1.5, 0.05), slider('Warmth', 'warmth', -1, 1, 0.02), slider('Green–pink', 'tint', -1, 1, 0.02),
    slider('Brightness', 'bright', -1, 1, 0.02), slider('Contrast', 'contrast', -0.5, 0.5, 0.01), slider('Colour', 'sat', -1, 1, 0.02),
    slider('Fade', 'fade', 0, 1, 0.02), slider('Dark edge', 'vignette', 0, 1, 0.02),
    h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => editLook((l) => { Object.assign(l, LOOK_DEFAULT); }) }, 'Reset this look')),
    h('p', { class: 'hint' }, 'The dark edge is close in the preview and exact in a render.'),
  ];
}
export function handlePick(video, e) {
  if (!S.pickWhite) return false;
  S.pickWhite = false;
  whiteFromClick(video, e);
  return true;
}
