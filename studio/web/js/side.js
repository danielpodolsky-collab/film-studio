// The right panel: raw clips, AI moments, the inbox for Claude, and the open rulings.
import { S, h, on, emit, save, post, uid, fmt, select, findLine, toast, checkpoint, film } from './core.js';
import { openClip, currentSpot, showText } from './stage.js';
import { addSound } from './sound.js';
import { lineText } from './script.js';
import { lookPanel } from './looks.js';

const root = document.getElementById('side');
let tab = 'clips';
const MADE = { code: 'Built in code', 'ai-image': 'AI picture', 'ai-video': 'AI video', 'ai-voice': 'AI voice or sound', edit: 'Done in the edit' };
const STATUS = { todo: 'Not started', draft: 'Draft to review', approved: 'Approved' };
const quiet = { onkeydown: (e) => e.stopPropagation() };
// A button that opens one of the studio's folders in Finder.
const openFolder = (name) => h('button', { class: 'btn small folderbtn', onclick: () => post('/api/open-folder', { name }) }, `Open the ${name} folder`);

function clips() {
  const list = Object.values(S.doc.clips);
  const busy = S.jobs.filter((j) => j.status === 'waiting' || j.status === 'running');
  const byFolder = new Map();
  for (const c of list) { const key = c.generated ? `Generated${c.folder ? ' / ' + c.folder : ''}` : (c.folder || ''); byFolder.set(key, [...(byFolder.get(key) || []), c]); }
  const folders = [...byFolder.entries()];
  const needText = list.filter((c) => c.status === 'ready' && !c.transcript).length;
  return [
    h('div', { class: 'card' },
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: async () => { const r = await post('/api/ingest'); toast(r.queued || r.sounds || r.images ? `${r.queued} new clips, ${r.sounds || 0} new sounds and ${r.images || 0} new images are being prepared.` : 'No new files.');
          if (r.skipped?.length) toast(`The studio cannot use ${r.skipped.length} file${r.skipped.length > 1 ? 's' : ''}: ${r.skipped.slice(0, 4).join(', ')}`); } }, 'Scan the raw folder'),
        h('button', { class: 'btn ai', disabled: !needText, title: 'Runs on this Mac. The first run downloads the speech model.',
          onclick: async () => { const r = await post('/api/transcribe', {}); toast(`${r.queued} clips queued for speech to text. Claude proposes cuts after each one.`); } },
          needText ? `Find the script lines in ${needText} clips` : list.length ? 'Every clip has its text' : 'Find the script lines')),
      h('p', { class: 'hint' }, 'Put your video files in the ', h('code', {}, 'raw'), ' folder, then press “Scan the raw folder”. The originals are never changed.', openFolder('raw')),
      busy.map((j) => h('p', { class: 'hint', style: { color: 'var(--ai)' } }, `${j.label}: ${j.progress || j.status}`))),
    ...folders.flatMap(([folder, group]) => [folder && h('h4', { style: { margin: '6px 0 0' }, dir: 'auto' }, folder), h('div', { class: 'clips' }, group.map((c) => {
      const used = S.doc.cuts.filter((x) => x.clip === c.id && !x.proposed).length;
      return h('button', { class: 'clip' + (S.sel.clip === c.id ? ' sel' : ''), onclick: () => c.status === 'ready' && openClip(c.id) },
        h('img', { src: c.status === 'ready' ? `/media/thumb/${c.id}.jpg` : '', alt: '' }),
        h('div', { class: 'cap' }, h('b', {}, c.name),
          h('span', {}, c.missing ? 'The file is missing. Put it back, then scan.' : c.status !== 'ready' ? 'Preparing…' : `${c.generated ? 'Generated, ' : ''}${fmt(c.dur).slice(0, -3)}, used ${used}×${c.transcript ? ', has text' : ''}${c.hdr ? ', HDR converted' : ''}`),
          c.status === 'ready' && c.has_audio && h('span', { class: 'btn small extractbtn', role: 'button', title: 'Make a sound file of this whole clip. It appears under Sounds.',
            onclick: async (e) => { e.stopPropagation(); await post('/api/extract-sound', { clip: c.id }); toast('Extracting the sound. It appears under «Sounds».'); } }, 'Extract sound')));
    }))]),
    !list.length && h('p', { class: 'hint' }, 'No clips yet.'),
    h('h4', { style: { margin: '10px 0 0' } }, 'Images'),
    h('p', { class: 'hint' }, 'PNG, JPG, WEBP or iPhone HEIC. Put them in the ', h('code', {}, 'images'), ' folder or in any raw folder. Then scan.', openFolder('images')),
    h('div', { class: 'clips' }, Object.values(S.doc.images || {}).map((im) => h('div', { class: 'clip imgcard' },
      h('img', { src: `/media/generated/${im.copy.replace('generated/', '')}`, alt: '', style: { objectFit: 'contain', background: 'var(--night)' } }),
      h('div', { class: 'cap' }, h('b', { dir: 'auto' }, im.name), h('span', {}, `${im.w} × ${im.h}`)),
      h('button', { class: 'btn small', style: { margin: '0 8px 8px' }, onclick: () => addImage(im) }, 'Add at the playhead')))),
    h('h4', { style: { margin: '10px 0 0' } }, 'Sounds'),
    h('p', { class: 'hint' }, 'Music, effects and separate recordings go in the ', h('code', {}, 'sounds'), ' folder or next to their video. Then scan.', openFolder('sounds')),
    ...Object.values(S.doc.sounds).map((s) => h('div', { class: 'card' },
      h('h4', { dir: 'auto' }, s.name, h('span', { class: 'made' }, s.missing ? 'The file is missing' : fmt(s.dur).slice(0, -3))),
      h('audio', { src: `/media/proxy/${s.id}.m4a`, controls: true, preload: 'none', style: { width: '100%', height: '32px' } }),
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: () => addSound(s.id, currentSpot(), false) }, 'Add at the playhead'),
        h('button', { class: 'btn small', onclick: () => addSound(s.id, null, true) }, 'Add under the whole film')))),
  ];
}

// Lay an image on the film at the playhead: 3 s, in the middle, 40% of the frame wide. Then drag it and its corner.
function addImage(im) {
  const spot = currentSpot();
  if (!spot || !film().length) return toast('Open the film and stop where the image should appear.');
  checkpoint();
  const o = { id: uid('ovl'), kind: 'screen', title: im.name, file: im.copy, anchor: { cut: spot.cut.id }, offset: spot.offset, dur: 3,
    x: 0.5, y: 0.5, w: 0.4, radius: 0, shadow: false, in: 0 };
  S.doc.overlays.push(o); save('overlays'); emit('overlays');
  showText(o.id);
  toast('Image added for 3 s. Drag it to move it, drag its corner to resize it, drag its green bar to retime it.');
}

function moments() {
  const change = (m, key) => (e) => { m[key] = e.target.value; save('moments'); if (key === 'status' || key === 'made') render(); };
  return [
    h('button', { class: 'btn ai', onclick: () => {
      const f = S.sel.line && findLine(S.sel.line);
      S.doc.moments.unshift({ id: uid('m'), title: 'New AI moment', scene: f?.scene.id || null, line: f?.line.id || null, made: 'ai-image',
        status: 'todo', what: '', prompt: '', notes: '', files: [], cost: 0 });
      save('moments'); emit('moments');
    } }, S.sel.line ? 'Add an AI moment for the selected line' : 'Add an AI moment'),
    ...S.doc.moments.map((m) => h('div', { class: 'card' + (m.line && m.line === S.sel.line ? ' sel' : '') },
      h('h4', {}, h('input', { type: 'text', value: m.title, ...quiet, onchange: change(m, 'title'), style: { fontWeight: 600, border: 0, background: 'transparent', padding: 0 } }),
        h('span', { class: 'made' + (m.made.startsWith('ai') ? ' ai' : '') }, MADE[m.made])),
      m.what && h('p', { dir: 'auto' }, m.what),
      m.line && h('button', { class: 'lineref', onclick: () => select({ line: m.line }) }, lineText(m.line).slice(0, 90)),
      h('textarea', { rows: 2, placeholder: 'The prompt or the brief. You and Claude both edit it here.', value: m.prompt, dir: 'auto', ...quiet, onchange: change(m, 'prompt') }),
      (m.files || []).map((f) => /\.(png|jpe?g|webp)$/i.test(f) ? h('img', { src: `/media/${f}`, alt: '' })
        : /\.(mp4|mov|webm)$/i.test(f) ? h('video', { src: `/media/${f}`, controls: true })
        : h('audio', { src: `/media/${f}`, controls: true })),
      h('div', { class: 'row' },
        h('select', { onchange: change(m, 'status') }, Object.entries(STATUS).map(([k, v]) => h('option', { value: k, selected: m.status === k }, v))),
        h('select', { onchange: change(m, 'made') }, Object.entries(MADE).map(([k, v]) => h('option', { value: k, selected: m.made === k }, v))),
        m.cost ? h('span', { class: 'hint' }, `$${m.cost.toFixed(2)} spent`) : null,
        h('button', { class: 'btn small ai', onclick: async () => {
          await post('/api/inbox', { text: `Make this: ${m.title}${m.prompt ? '. Brief: ' + m.prompt : ''}`, about: { moment: m.id } });
          toast('In the inbox. Tell Claude in the chat to check it.');
        } }, 'Ask Claude to make this')))),
  ];
}

function inbox() {
  const open = S.doc.inbox.filter((a) => a.status !== 'done').length;
  return [
    h('p', { class: 'hint' }, 'Requests wait here on disk. Claude cannot see them until you write “check the inbox” in the chat. ',
      open ? `${open} waiting.` : 'Nothing is waiting.'),
    ...S.doc.inbox.slice().reverse().map((a) => h('div', { class: 'ask-item' + (a.status === 'done' ? ' done' : '') },
      h('div', { dir: 'auto' }, a.text),
      h('small', {}, `${new Date(a.ts * 1000).toLocaleString()}, ${a.status === 'done' ? 'done' : 'waiting'}`,
        a.about?.line ? `, about: ${lineText(a.about.line).slice(0, 40)}` : ''),
      a.reply && h('div', { class: 'reply', dir: 'auto' }, a.reply))),
    h('h4', { style: { margin: '10px 0 0' } }, 'What happened'),
    ...S.doc.log.slice(-40).reverse().map((l) => h('div', { class: 'logrow ' + l.who },
      h('b', {}, l.who === 'claude' ? 'Claude' : l.who === 'studio' ? 'Studio' : 'You'), ' ', l.text, ' ',
      h('small', {}, new Date(l.ts * 1000).toLocaleTimeString()))),
  ];
}

function rulings() {
  const pick = (r, v) => () => { r.answer = r.answer === v ? null : v; save('rulings'); render(); };
  return [
    h('p', { class: 'hint' }, 'Open questions about the film. Your answer is saved for Claude.'),
    ...S.doc.rulings.map((r) => h('div', { class: 'card' },
      h('h4', { dir: 'auto' }, r.q), h('p', {}, r.detail),
      r.options.map((o) => h('button', { class: 'opt' + (r.answer === o ? ' on' : ''), onclick: pick(r, o) }, o)),
      h('input', { type: 'text', placeholder: 'Or write your own ruling', ...quiet,
        value: r.answer && !r.options.includes(r.answer) ? r.answer : '',
        onchange: (e) => { r.answer = e.target.value || null; save('rulings'); render(); } }))),
    h('h4', { style: { margin: '10px 0 0' } }, 'The plan'),
    ...(S.doc.film.schedule || []).map((d) => h('div', { class: 'logrow' }, h('b', {}, d.day), ' ', d.what)),
  ];
}

const TABS = { clips: ['Clips', clips], look: ['Look', lookPanel], moments: ['AI moments', moments], inbox: ['Inbox', inbox], rulings: ['Rulings', rulings] };
const count = { look: () => 0, clips: () => Object.keys(S.doc.clips).length, moments: () => S.doc.moments.filter((m) => m.status !== 'approved').length,
  inbox: () => S.doc.inbox.filter((a) => a.status !== 'done').length, rulings: () => S.doc.rulings.filter((r) => !r.answer).length };

export function render() {
  if (root.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  const top = root.scrollTop;
  root.replaceChildren(
    h('div', { class: 'sidetabs' }, Object.entries(TABS).map(([key, [name]]) =>
      h('button', { class: 'tab' + (tab === key ? ' on' : ''), onclick: () => { tab = key; render(); } }, name, h('span', { class: 'n' }, count[key]() || '')))),
    h('div', { class: 'sidebody' }, TABS[tab][1]()));
  root.scrollTop = top;
}
export const showTab = (key) => { tab = key; render(); };

let jobsKey = '';
on((what) => {
  if (what === 'jobs') { const key = JSON.stringify(S.jobs.map((j) => [j.id, j.status, j.progress])); if (key === jobsKey) return; jobsKey = key; }
  if (what === 'sel' && !['clips', 'moments', 'look'].includes(tab)) return;
  if (what === 'look' && tab !== 'look') return;
  render();
});
