// Progress tab: every exercise you've logged, and a chart per exercise.
import * as db from './db.js';
import { settings, on } from './state.js';
import { h, icon, segmented, fmtDay, fmtWeekday, relDays } from './ui.js';
import { exerciseHistory, fmtSet, fmtW, convert } from './lift.js';
import { lineChart } from './chart.js';

let root;
let current = null; // exercise id being viewed
let metric = null;
let workouts = [];
let exercises = new Map();

export function mount(el) {
  root = el;
  on((what) => {
    if (['workouts', 'exercises', 'import', 'settings'].includes(what)) refresh();
  });
}

export function show() {
  refresh();
}

export function openExercise(id) {
  current = id;
  metric = null;
  refresh();
  if (root) root.scrollTop = 0;
}

async function refresh() {
  if (!root || root.hidden) return;
  const [ws, ex] = await Promise.all([db.getAll('workouts'), db.getAll('exercises')]);
  workouts = ws.filter((w) => w.finishedAt);
  exercises = new Map(ex.map((e) => [e.id, e]));
  if (current) renderDetail();
  else renderList();
}

function opts() {
  return { unit: settings.unit, bodyweight: settings.bodyweight > 0 ? settings.bodyweight : null };
}

function renderList() {
  const byEx = new Map();
  for (const w of workouts) {
    for (const e of w.exercises) {
      const cur = byEx.get(e.exerciseId) || { id: e.exerciseId, name: e.name, kind: e.kind, sessions: 0, last: 0 };
      cur.sessions++;
      if (w.startedAt > cur.last) {
        cur.last = w.startedAt;
        cur.name = (exercises.get(e.exerciseId) || e).name;
      }
      byEx.set(e.exerciseId, cur);
    }
  }
  const list = [...byEx.values()].sort((a, b) => b.last - a.last);
  const parts = [h('header', { class: 'screen-head' }, h('h1', { class: 'screen-title' }, 'Progress'))];
  if (!list.length) {
    parts.push(h('div', { class: 'notice' }, h('div', null, 'Finish a workout and each exercise gets its own chart here.')));
  } else {
    parts.push(
      h(
        'ul',
        { class: 'rows' },
        list.map((x) => {
          const hist = exerciseHistory(workouts, x.id, opts());
          const lastPt = hist[hist.length - 1];
          return h(
            'li',
            { class: 'row' },
            h(
              'button',
              { class: 'row-main', type: 'button', onclick: () => openExercise(x.id) },
              h('div', { class: 'row-title' }, x.name),
              h('div', { class: 'row-sub' }, `${x.sessions} ${x.sessions === 1 ? 'session' : 'sessions'} · last ${relDays(x.last)}`),
            ),
            lastPt ? h('div', { class: 'row-end' }, h('div', { class: 'hist-sets' }, bestLine(lastPt))) : null,
            h('span', { class: 'icon', style: { color: 'var(--dim)' } }, icon('next')),
          );
        }),
      ),
    );
  }
  root.replaceChildren(...parts);
}

function bestLine(p) {
  const top = p.sets.reduce((a, s) => (!a || (s.w || 0) > (a.w || 0) || ((s.w || 0) === (a.w || 0) && s.r > a.r) ? s : a), null);
  return top ? fmtSet({ ...top, w: top.w == null ? null : convert(top.w, p.fromUnit, settings.unit) }, p.kind) : '';
}

function metricsFor(kind, hasBW) {
  const u = settings.unit;
  if (kind === 'bodyweight') {
    const m = [
      { id: 'maxReps', label: 'Best reps', fmt: (v) => String(Math.round(v)), unit: ' reps' },
      { id: 'topW', label: 'Added weight', fmt: fmtW, unit: ' ' + u },
      { id: 'totalReps', label: 'Total reps', fmt: (v) => String(Math.round(v)), unit: ' reps' },
    ];
    if (hasBW) m.unshift({ id: 'e1rm', label: 'Est. max', fmt: fmtW, unit: ' ' + u });
    return m;
  }
  return [
    { id: 'e1rm', label: 'Est. max', fmt: fmtW, unit: ' ' + u },
    { id: 'topW', label: 'Heaviest', fmt: fmtW, unit: ' ' + u },
    { id: 'volume', label: 'Volume', fmt: (v) => Math.round(v).toLocaleString(), unit: ' ' + u },
  ];
}

function renderDetail() {
  const ex = exercises.get(current);
  const hist = exerciseHistory(workouts, current, opts());
  const kind = ex ? ex.kind : hist[0] && hist[0].kind;
  const name = ex ? ex.name : (workouts.flatMap((w) => w.exercises).find((e) => e.exerciseId === current) || {}).name || 'Exercise';
  const back = h(
    'header',
    { class: 'screen-head' },
    h('button', { class: 'head-btn ghost', type: 'button', 'aria-label': 'All exercises', onclick: () => ((current = null), refresh()) }, icon('back')),
    h('h1', { class: 'screen-title', style: { fontSize: '24px' } }, name),
  );
  if (!hist.length) {
    root.replaceChildren(back, h('p', { class: 'result-msg' }, 'No finished sessions for this exercise yet.'));
    return;
  }
  const ms = metricsFor(kind, !!opts().bodyweight);
  if (!metric || !ms.some((m) => m.id === metric)) metric = ms[0].id;
  const M = ms.find((m) => m.id === metric);
  const pts = hist.filter((p) => p[metric] != null);
  let best = -Infinity;
  const points = pts.map((p) => {
    const pr = p[metric] > best + 1e-9;
    if (pr) best = p[metric];
    return { x: p.at, y: p[metric], pr, detail: p.sets.map((s) => fmtSet({ ...s, w: s.w == null ? null : convert(s.w, p.fromUnit, settings.unit) }, kind)).join(', ') };
  });
  const chartBox = h('div', { style: { marginTop: '14px' } });
  if (points.length) {
    chartBox.append(lineChart({ points, yFormat: M.fmt, unitLabel: M.unit, xFormat: (x, long) => (long ? ' ' + fmtWeekday(x) : fmtDay(x)) }));
  } else {
    chartBox.append(h('p', { class: 'result-msg' }, 'Nothing to chart for this measure yet.'));
  }
  const allBest = (k) => Math.max(...hist.map((p) => p[k] || 0));
  const stats = h(
    'div',
    { class: 'stats' },
    stat(String(hist.length), 'Sessions'),
    kind === 'bodyweight' ? stat(String(allBest('maxReps')), 'Best reps') : stat(fmtW(allBest('topW')) + ' ' + settings.unit, 'Heaviest'),
    opts().bodyweight || kind !== 'bodyweight' ? stat(fmtW(allBest('e1rm')) + ' ' + settings.unit, 'Best est. max') : stat(fmtW(allBest('topW')) + ' ' + settings.unit, 'Most added'),
  );
  const parts = [
    back,
    segmented(
      ms.map((m) => ({ value: m.id, label: m.label })),
      metric,
      (v) => {
        metric = v;
        renderDetail();
      },
    ),
    chartBox,
    stats,
  ];
  if (kind === 'bodyweight' && !opts().bodyweight) {
    parts.push(h('p', { class: 'help' }, 'Add your bodyweight in Settings to see an estimated max that counts your bodyweight plus the added weight.'));
  }
  parts.push(
    h('h2', { class: 'section-title' }, 'Sessions'),
    h(
      'ul',
      { class: 'rows' },
      [...hist].reverse().map((p) =>
        h(
          'li',
          { class: 'row' },
          h(
            'div',
            { class: 'row-main' },
            h('div', { class: 'row-title' }, fmtWeekday(p.at)),
            h('div', { class: 'hist-sets' }, p.sets.map((s) => fmtSet({ ...s, w: s.w == null ? null : convert(s.w, p.fromUnit, settings.unit) }, kind)).join(', ')),
          ),
          p.e1rm ? h('div', { class: 'row-end' }, h('div', { class: 'row-kcal' }, fmtW(p.e1rm)), h('div', { class: 'row-macros' }, 'est. max')) : null,
        ),
      ),
    ),
  );
  root.replaceChildren(...parts);
}

const stat = (v, k) => h('div', { class: 'stat' }, h('span', { class: 'v' }, v), h('span', { class: 'k' }, k));
