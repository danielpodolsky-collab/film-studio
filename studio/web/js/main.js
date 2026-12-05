// Start-up, the top bar (the progress row and the theme menu), the ask bar and the keyboard.
import { S, h, on, emit, boot, poll, post, save, toast, undoLast, sceneProgress, findCut, fmt, filmLength, unsaved } from './core.js';
import { THEMES, applyTheme, themeOf, shapeSvg } from './themes.js';
import { render as renderScript, scrollToScene, lineText } from './script.js';
import { togglePlay, step, markIn, markOut, addCut, splitCut, deleteCut, setMode, addText, deleteText, copySelected, pasteAtPlayhead, nudgeSelected, filmTime, freezeFrame } from './stage.js';
import './timeline.js';
import { showTab } from './side.js';
import { deleteSound, splitSound } from './sound.js';

const $ = (id) => document.getElementById(id);

// The progress row: one light per scene, right to left like the script. The big middle light is the final render.
// Hanukkah draws it as a menorah. The other themes draw it as a row of shapes.
function progress() {
  const theme = themeOf(S.doc.film.theme);
  const scenes = S.doc.scenes, n = scenes.length, gap = 26, w = (n + 1) * gap + 20;
  const slots = [...Array(n + 1).keys()], mid = Math.floor((n + 1) / 2);
  const finalDone = S.jobs.some((j) => j.kind === 'render' && j.status === 'done' && String(j.result).includes('final'));
  let s = 0;
  const parts = slots.map((slot) => {
    const x = w - 20 - slot * gap, tall = slot === mid;
    const scene = tall ? null : scenes[s++];
    const p = scene ? sceneProgress(scene) : null;
    const state = tall ? (finalDone ? 'lit' : '') : (p.done >= p.total ? 'lit' : p.done ? 'part' : '');
    const title = tall ? 'The final render' : `${scene.title}: ${p.done} of ${p.total} cut`;
    const tag = `data-scene="${scene ? scene.id : ''}"><title>${esc(title)}</title>`;
    if (theme.shape !== 'candle') return `<g class="light ${state}" ${tag}${shapeSvg(theme.shape, x, tall ? 24 : 30, tall)}</g>`;
    const top = tall ? 14 : 24;
    return `<g class="candle ${state}" ${tag}
      <path class="flame" d="M${x} ${top - 12} q5 6 0 11 q-5 -5 0 -11z"/>
      <rect class="wax" x="${x - 3}" y="${top}" width="6" height="${44 - top}" rx="2"/></g>`;
  }).join('');
  const base = theme.shape === 'candle' ? `<path class="base" d="M14 46 H${w - 14} M${w / 2} 46 V52 M${w / 2 - 16} 52 H${w / 2 + 16}"/>` : '';
  $('progress').innerHTML = `<svg viewBox="0 0 ${w} 54" role="img">${parts}${base}</svg>`;
  $('progress').querySelectorAll('[data-scene]').forEach((g) => g.addEventListener('click', () => g.dataset.scene && scrollToScene(g.dataset.scene)));
}
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The theme menu in the top bar. The choice is saved with the project.
function themePicker() {
  const pick = $('themePick');
  pick.replaceChildren(...THEMES.map((t) => h('option', { value: t.id }, t.name)));
  pick.value = applyTheme(S.doc.film.theme).id;
  pick.onchange = () => { S.doc.film.theme = pick.value; applyTheme(pick.value); save('film'); progress(); };
}

// The film title: click it to rename the film.
function titleEditing() {
  const el = $('filmTitle');
  el.contentEditable = 'plaintext-only';
  el.spellcheck = false;
  el.title = 'Click to rename the film';
  el.addEventListener('blur', () => {
    const text = el.innerText.trim();
    if (text && text !== S.doc.film.title) { S.doc.film.title = text; save('film'); } else el.textContent = S.doc.film.title;
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { el.textContent = S.doc.film.title; el.blur(); }
    if (e.key === 'Enter') { e.preventDefault(); el.blur(); }
    e.stopPropagation();
  });
}

function topBar() {
  if (document.activeElement !== $('filmTitle')) $('filmTitle').textContent = S.doc.film.title;
  const done = S.doc.scenes.filter((sc) => { const p = sceneProgress(sc); return p.done >= p.total; }).length;
  $('filmMeta').textContent = `${done} of ${S.doc.scenes.length} scenes cut, film length ${fmt(filmLength())}` + (S.offline ? '. The studio server is not running.' : '');
  $('themePick').value = applyTheme(S.doc.film.theme).id;
  progress();
  const live = S.jobs.find((j) => j.status === 'running') || S.jobs.find((j) => j.status === 'waiting');
  const failed = S.jobs.filter((j) => j.status === 'failed').pop();
  const chip = $('jobChip');
  chip.hidden = !live && !failed;
  chip.className = 'jobchip' + (!live && failed ? ' bad' : '');
  chip.textContent = live ? `${live.label}: ${live.progress || 'waiting'}` : failed ? `${failed.label} failed: ${failed.error}` : '';
  const last = S.jobs.filter((j) => j.kind === 'render' && j.status === 'done').pop();
  $('lastRender').hidden = !last;
  if (last) $('lastRender').href = `/media/render/${String(last.result).replace('renders/', '')}?t=${Math.round(last.ts)}`;
}

// The save line under the title: saved, saving, or NOT saved.
function saveLine() {
  const el = $('saveState'), bad = S.saveFailed || (S.offline && unsaved());
  el.className = 'savestate ' + (bad ? 'bad' : unsaved() ? 'busy' : 'ok');
  el.textContent = bad ? 'NOT saved. The studio is not running. Start it again and leave this tab open: your changes wait here.'
    : unsaved() ? 'Saving…'
    : `All changes are saved${S.lastSaved ? ' (' + new Date(S.lastSaved).toLocaleTimeString() + ')' : ''}.`;
}

function askBar() {
  const cut = findCut(S.sel.cut);
  $('askAbout').textContent = S.sel.line ? `about: ${lineText(S.sel.line).slice(0, 50)}` : cut ? 'about the selected cut' : 'about the whole film';
}
async function sendAsk() {
  const text = $('askText').value.trim();
  if (!text) return;
  await post('/api/inbox', { text, about: { line: S.sel.line, cut: S.sel.cut } });
  $('askText').value = '';
  toast('In the inbox. Tell Claude in the chat to check it.');
  showTab('inbox');
}

function keys(e) {
  const t = e.target;
  if (t.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return;
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); return undoLast(); }
  if ((e.metaKey || e.ctrlKey) && k === 'k') { e.preventDefault(); return $('askText').focus(); }
  const marked = String(window.getSelection() || '');                       // words marked on the page: let the normal copy work
  if ((e.metaKey || e.ctrlKey) && k === 'c' && !marked && (S.sel.text || S.sel.sound || S.sel.cut)) { e.preventDefault(); return copySelected(); }
  if ((e.metaKey || e.ctrlKey) && k === 'v') { e.preventDefault(); return pasteAtPlayhead(); }
  if (e.altKey && (k === 'arrowleft' || k === 'arrowright')) { e.preventDefault(); return nudgeSelected((k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 10 : 1)); }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const map = {
    ' ': togglePlay, arrowleft: () => step(e.shiftKey ? -FPS_STEP : -1), arrowright: () => step(e.shiftKey ? FPS_STEP : 1),
    f: () => freezeFrame(), i: markIn, o: markOut, enter: addCut, s: () => (S.sel.sound ? splitSound(S.sel.sound, filmTime()) : splitCut()), t: addText,
    backspace: removeSelected, delete: removeSelected,
    tab: () => setMode(S.mode === 'film' ? 'source' : 'film'),
  };
  if (map[k]) { e.preventDefault(); map[k](); }
}
const FPS_STEP = 30;
// Backspace removes the most specific thing selected: a text, else a sound, else the cut.
function removeSelected() { if (S.sel.text) deleteText(); else if (S.sel.sound) deleteSound(); else deleteCut(); }

async function start() {
  await boot();
  themePicker();
  titleEditing();
  $('btnDraft').onclick = async () => { await post('/api/render', { quality: 'draft' }); toast('Rendering a draft.'); poll(); };
  $('btnFinal').onclick = async () => { await post('/api/render', { quality: 'final' }); toast('Rendering the final from the original files.'); poll(); };
  $('askSend').onclick = sendAsk;
  $('askText').addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') sendAsk(); });
  document.addEventListener('keydown', keys);
  on((what) => { if (['all', 'scenes', 'cuts', 'jobs', 'film'].includes(what)) topBar(); if (['all', 'sel', 'cuts'].includes(what)) askBar(); if (['all', 'saved', 'jobs'].includes(what)) saveLine(); });
  window.addEventListener('beforeunload', (e) => { if (unsaved()) { e.preventDefault(); e.returnValue = ''; } });   // ask before leaving with unsaved work
  emit('all');
  renderScript();
  if (Object.keys(S.doc.clips).length) setMode('source');
  await poll();
  setInterval(poll, 1500);
}
start();
