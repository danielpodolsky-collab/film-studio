// The script panel: scenes and lines, edited in place. Click a line to jump to its cut.
import { S, h, on, save, checkpoint, uid, select, cutsOfLine, sceneColor, sceneProgress, findLine, toast } from './core.js';
import { showCut, askAbout } from './stage.js';

const root = document.getElementById('script');
const KINDS = ['line', 'action', 'screen', 'note'];
const KIND_NAME = { line: 'Spoken line', action: 'Stage direction', screen: 'On the screen', note: 'Note' };

function editable(el, get, set) {
  el.contentEditable = 'plaintext-only';
  el.spellcheck = false;
  el.addEventListener('blur', () => {
    const text = el.innerText.replace(/\n+$/, '');
    if (text !== get()) { checkpoint(); set(text); save('scenes'); }
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { el.innerText = get(); el.blur(); }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); el.blur(); }
    e.stopPropagation();                       // typing never triggers editor shortcuts
  });
}

function lineRow(scene, line) {
  const cuts = cutsOfLine(line.id).length;
  const moments = S.doc.moments.filter((m) => m.line === line.id);
  const spk = h('div', { class: 'spk' }, line.kind === 'line' ? line.speaker : '');
  const txt = h('div', { class: 'txt' }, line.text);
  if (line.kind === 'line') editable(spk, () => line.speaker, (v) => { line.speaker = v; });
  editable(txt, () => line.text, (v) => { line.text = v; });

  const change = (fn) => (e) => { e.stopPropagation(); checkpoint(); fn(); save('scenes'); render(); };
  const at = scene.lines.indexOf(line);
  const tools = h('span', { class: 'tools' },
    h('button', { title: 'Add a line below', onclick: change(() => {
      const fresh = { id: uid(scene.id + '-l'), kind: 'line', speaker: line.speaker, text: '', check: false };
      scene.lines.splice(at + 1, 0, fresh); S.sel.line = fresh.id;
    }) }, '+ line'),
    h('button', { title: 'Change what kind of line this is', onclick: change(() => {
      line.kind = KINDS[(KINDS.indexOf(line.kind) + 1) % KINDS.length];
    }) }, KIND_NAME[line.kind]),
    h('button', { title: 'Move up', onclick: change(() => { if (at > 0) scene.lines.splice(at - 1, 0, scene.lines.splice(at, 1)[0]); }) }, '↑'),
    h('button', { title: 'Move down', onclick: change(() => { scene.lines.splice(at + 1, 0, scene.lines.splice(at, 1)[0]); }) }, '↓'),
    h('button', { title: 'Ask Claude about this line', onclick: (e) => { e.stopPropagation(); select({ line: line.id }); askAbout(); } }, 'Ask Claude'),
    h('button', { title: 'Delete this line', onclick: change(() => {
      if (cuts) return toast('This line has cuts. Delete or re-link the cuts first.');
      scene.lines.splice(at, 1);
    }) }, 'Delete'));

  const meta = h('div', { class: 'meta' }, tools,
    line.check && h('button', { class: 'pill chk', title: 'The PDF was unclear here. Click when the wording is right.',
      onclick: change(() => { line.check = false; }) }, 'Check the wording'),
    moments.map((m) => h('span', { class: 'pill ai', title: m.title }, 'AI moment')),
    (line.kind === 'line' || cuts > 0) && h('span', { class: 'pill' + (cuts ? ' has' : '') }, cuts ? `${cuts} cut${cuts > 1 ? 's' : ''}` : 'No cut yet'));

  return h('div', {
    class: `line kind-${line.kind}` + (S.sel.line === line.id ? ' sel' : ''), 'data-line': line.id,
    onmousedown: (e) => { if (S.sel.line !== line.id && e.target.isContentEditable) e.preventDefault(); },  // first click selects, second click edits
    onclick: (e) => {
      if (e.target.isContentEditable && S.sel.line === line.id) return;   // a second click edits
      const first = cutsOfLine(line.id)[0];
      select({ line: line.id, cut: first ? first.id : S.sel.cut });
      if (first) showCut(first.id);
    },
  }, spk, txt, meta);
}

function sceneBlock(scene) {
  const p = sceneProgress(scene);
  const title = h('h2', {}, scene.title);
  editable(title, () => scene.title, (v) => { scene.title = v; });
  return h('div', { class: 'scene', 'data-scene': scene.id },
    h('div', { class: 'scenehead' },
      h('span', { class: 'band', style: { background: sceneColor(scene.id) } }), title,
      h('span', { class: 'prog' }, `${p.done} of ${p.total} cut`)),
    scene.lines.map((line) => lineRow(scene, line)),
    !scene.lines.length && h('div', { class: 'line' }, h('span'), h('button', { class: 'btn small', onclick: () => {
      checkpoint(); scene.lines.push({ id: uid(scene.id + '-l'), kind: 'line', speaker: '', text: '', check: false });
      save('scenes'); render();
    } }, 'Add the first line')));
}

export function render() {
  if (root.contains(document.activeElement) && document.activeElement.isContentEditable) return; // never under the caret
  const top = root.scrollTop;
  root.replaceChildren(
    ...S.doc.scenes.map(sceneBlock),
    h('button', { class: 'btn addscene', onclick: () => {
      checkpoint();
      S.doc.scenes.push({ id: uid('s'), title: 'סצנה חדשה', lines: [] });
      save('scenes'); render();
    } }, 'Add a scene'));
  root.scrollTop = top;
}

export function scrollToScene(id) {
  root.querySelector(`[data-scene="${id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// Mark the line the film is playing right now, and keep it in view.
let playing = null;
export function markPlaying(lineId) {
  if (lineId === playing) return;
  playing = lineId;
  root.querySelectorAll('.line.playing').forEach((el) => el.classList.remove('playing'));
  const el = lineId && root.querySelector(`[data-line="${lineId}"]`);
  if (el) { el.classList.add('playing'); el.scrollIntoView({ block: 'nearest' }); }
}

on((what) => {
  if (['all', 'scenes', 'cuts', 'moments'].includes(what)) render();
  if (what === 'sel') {
    root.querySelectorAll('.line.sel').forEach((el) => el.classList.remove('sel'));
    const el = S.sel.line && root.querySelector(`[data-line="${S.sel.line}"]`);
    if (el) { el.classList.add('sel'); el.scrollIntoView({ block: 'nearest' }); }
  }
});
export const lineText = (id) => { const f = findLine(id); return f ? `${f.line.speaker ? f.line.speaker + ': ' : ''}${f.line.text}` : ''; };
