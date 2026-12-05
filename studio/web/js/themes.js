// Editor themes. A theme changes the colours of the editor and the shape of the progress row.
// It never changes the film: renders draw text from text.html, which loads no theme.
// The colours live in app.css (:root[data-theme="..."]). The choice is saved in the project (film.theme).

export const THEMES = [
  { id: 'studio', name: 'Studio (dark)', shape: 'dot' },
  { id: 'daylight', name: 'Daylight (light)', shape: 'dot' },
  { id: 'hanukkah', name: 'Hanukkah', shape: 'candle' },
  { id: 'roshhashanah', name: 'Rosh Hashanah', shape: 'seed' },
  { id: 'purim', name: 'Purim', shape: 'diamond' },
  { id: 'independence', name: 'Independence Day', shape: 'star' },
];
export const DEFAULT_THEME = 'studio';

export const themeOf = (id) => THEMES.find((t) => t.id === id) || THEMES.find((t) => t.id === DEFAULT_THEME);

export function applyTheme(id) {
  const t = themeOf(id);
  document.documentElement.dataset.theme = t.id;
  return t;
}

// One shape at centre (x, y). `big` is the final-render light in the middle of the row.
export function shapeSvg(shape, x, y, big) {
  const r = big ? 8 : 6;
  if (shape === 'star') {                                        // a six-point star: two triangles
    const up = [0, 120, 240].map((a) => pt(x, y, r + 2, a - 90)).join(' ');
    const down = [60, 180, 300].map((a) => pt(x, y, r + 2, a - 90)).join(' ');
    return `<polygon class="shape" points="${up}"/><polygon class="shape" points="${down}"/>`;
  }
  if (shape === 'diamond') return `<polygon class="shape" points="${x},${y - r - 2} ${x + r},${y} ${x},${y + r + 2} ${x - r},${y}"/>`;
  if (shape === 'seed') return `<ellipse class="shape" cx="${x}" cy="${y}" rx="${r - 1}" ry="${r + 2}"/>`;
  return `<circle class="shape" cx="${x}" cy="${y}" r="${r}"/>`;
}
const pt = (x, y, r, deg) => `${(x + r * Math.cos(deg * Math.PI / 180)).toFixed(1)},${(y + r * Math.sin(deg * Math.PI / 180)).toFixed(1)}`;
