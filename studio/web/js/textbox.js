// One text box. The viewer and the render page (text.html) both build it here,
// so what you place in the viewer is what the render shows.
export const FONTS = {
  plex: ['Clean', '"PlexHeb","Jakarta",sans-serif'],
  arial: ['Classic', '"Arial Hebrew","Arial",sans-serif'],
  serif: ['Serif', '"Times New Roman","David",serif'],
  impact: ['Poster', 'Impact,"Arial Hebrew","Arial Black",sans-serif'],
};
export const TEXT_DEFAULT = { text: 'טקסט', x: 0.5, y: 0.82, size: 6, color: '#ffffff', bg: '', weight: 600,
  align: 'center', font: 'plex', outline: true, width: 0.8, rotate: 0 };

// Ready-made styles. Each one only sets style fields; the words and the place stay yours.
export const TEXT_STYLES = {
  Title: { size: 9, color: '#ffffff', bg: '', weight: 700, outline: true, font: 'plex' },
  'Name tag': { size: 4.6, color: '#ffffff', bg: '#162f4c', weight: 600, outline: false, font: 'plex' },
  Caption: { size: 4.2, color: '#ffffff', bg: 'rgba(0,0,0,0.72)', weight: 500, outline: false, font: 'plex' },
  Poster: { size: 10, color: '#ffffff', bg: '', weight: 400, outline: true, font: 'impact' },
  Highlight: { size: 5.5, color: '#2b1a00', bg: '#ffb23e', weight: 700, outline: false, font: 'plex' },
};

// red, orange, yellow, green, blue, indigo, violet: bright enough to read on the dark caption box
export const RAINBOW = ['#ff3b30', '#ff9500', '#ffd60a', '#34c759', '#0a84ff', '#7b6cff', '#d05cf5'];

export function textEl(item) {
  const t = { ...TEXT_DEFAULT, ...item };
  const el = document.createElement('div');
  el.className = 'tbox';
  el.dir = 'auto';
  el.textContent = t.text;
  if (t.rainbow) {                    // each letter its own colour, in reading order (for Hebrew the first letter is on the right)
    el.textContent = '';
    let n = 0;
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(t.text)) {
      if (/\s/.test(segment)) { el.append(segment); continue; }
      const span = document.createElement('span');
      span.textContent = segment;
      span.style.color = RAINBOW[n++ % RAINBOW.length];
      el.append(span);
    }
  }
  Object.assign(el.style, {
    position: 'absolute', left: `${t.x * 100}%`, top: `${t.y * 100}%`,
    transform: `translate(-50%,-50%) rotate(${t.rotate || 0}deg)`,
    width: 'max-content', maxWidth: `${t.width * 100}cqw`,
    font: `${t.weight} ${t.size}cqh/1.25 ${(FONTS[t.font] || FONTS.plex)[1]}`,   // size = % of the frame height
    color: t.color, textAlign: t.align, whiteSpace: 'pre-wrap',
    background: t.bg || 'transparent', padding: t.bg ? '0.32em 0.7em' : '0', borderRadius: t.bg ? '0.28em' : '0',
    textShadow: t.outline && !t.bg ? '0 0 0.1em rgba(0,0,0,.95), 0 0.05em 0.22em rgba(0,0,0,.8), 0 0 0.5em rgba(0,0,0,.45)' : 'none',
  });
  return el;
}
