// Single-series line chart in SVG, drawn at the container's real pixel size.
// Tap or drag across it to read any session; the readout sits below the plot
// so nothing jumps around while you scrub.
import { h } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

export function niceTicks(min, max, count = 4) {
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const span = max - min;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return ticks;
}

// points: [{ x: timestamp, y: number, pr?: bool, detail?: string }]
export function lineChart({ points, yFormat = (v) => String(Math.round(v)), xFormat, unitLabel = '' }) {
  const wrap = h('div', { class: 'chart-wrap' });
  const readout = h('div', { class: 'chart-readout', 'aria-live': 'polite' });
  const svg = svgEl('svg', { class: 'chart', role: 'img' });
  wrap.append(svg, readout);
  let sel = points.length - 1;
  let geom = null;

  function draw() {
    const W = Math.max(240, Math.round(wrap.clientWidth || 320));
    const H = 220;
    const m = { l: 44, r: 14, t: 12, b: 26 };
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.replaceChildren();
    const ys = points.map((p) => p.y);
    const ticks = niceTicks(Math.min(...ys), Math.max(...ys), 4);
    const y0 = ticks[0], y1 = ticks[ticks.length - 1];
    const x0 = points[0].x, x1 = points[points.length - 1].x;
    const px = (x) => (x1 === x0 ? (m.l + W - m.r) / 2 : m.l + ((x - x0) / (x1 - x0)) * (W - m.l - m.r));
    const py = (y) => m.t + (1 - (y - y0) / (y1 - y0 || 1)) * (H - m.t - m.b);
    geom = { px, py, m, W, H };

    const grid = svgEl('g', { class: 'grid' });
    const axis = svgEl('g', { class: 'axis' });
    for (const t of ticks) {
      grid.append(svgEl('line', { x1: m.l, x2: W - m.r, y1: py(t), y2: py(t) }));
      const label = svgEl('text', { x: m.l - 8, y: py(t) + 4, 'text-anchor': 'end' });
      label.textContent = yFormat(t);
      axis.append(label);
    }
    const xl = (p, anchor) => {
      const t = svgEl('text', { x: px(p.x), y: H - 6, 'text-anchor': anchor });
      t.textContent = xFormat(p.x);
      axis.append(t);
    };
    xl(points[0], points.length === 1 ? 'middle' : 'start');
    if (points.length > 1) xl(points[points.length - 1], 'end');
    svg.append(grid, axis);

    if (points.length > 1) {
      const d = points.map((p, i) => `${i ? 'L' : 'M'}${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join('');
      svg.append(svgEl('path', { class: 'series', d }));
    }
    const selLine = svgEl('line', { class: 'sel-line', y1: m.t, y2: H - m.b });
    svg.append(selLine);
    const dots = points.map((p) => {
      const c = svgEl('circle', { class: 'pt' + (p.pr ? ' pr' : ''), cx: px(p.x), cy: py(p.y), r: 4 });
      svg.append(c);
      return c;
    });
    geom.dots = dots;
    geom.selLine = selLine;
    select(sel);
    svg.setAttribute('aria-label', `${points.length} sessions, from ${yFormat(points[0].y)} to ${yFormat(points[points.length - 1].y)}${unitLabel}`);
  }

  function select(i) {
    sel = Math.max(0, Math.min(points.length - 1, i));
    if (!geom) return;
    const p = points[sel];
    geom.dots.forEach((d, j) => d.setAttribute('r', j === sel ? 6 : 4));
    geom.selLine.setAttribute('x1', geom.px(p.x));
    geom.selLine.setAttribute('x2', geom.px(p.x));
    readout.replaceChildren(h('b', null, yFormat(p.y) + unitLabel), xFormat(p.x, true), p.detail ? ` · ${p.detail}` : '');
  }

  function pick(ev) {
    if (!geom) return;
    const rect = svg.getBoundingClientRect();
    const x = ((ev.clientX - rect.left) / rect.width) * geom.W;
    let best = 0, bd = Infinity;
    points.forEach((p, i) => {
      const d = Math.abs(geom.px(p.x) - x);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    select(best);
  }
  svg.addEventListener('pointerdown', pick);
  svg.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' || e.buttons) pick(e);
  });

  const ro = new ResizeObserver(() => {
    if (wrap.isConnected && wrap.clientWidth) draw();
  });
  ro.observe(wrap);
  requestAnimationFrame(draw);
  return wrap;
}
