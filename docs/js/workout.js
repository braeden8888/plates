// Train tab: templates, the live workout logger, and history.
import * as db from './db.js';
import { settings, on, emit, requestPersistence } from './state.js';
import { h, icon, openSheet, toast, confirmSheet, promptSheet, segmented, haptic, fmtWeekday, relDays, debounce } from './ui.js';
import { lastSession, fmtSet, fmtW, convert, roundW, beats, fmtDuration, sessionMetrics, exerciseHistory } from './lift.js';
import * as Timer from './timer.js';

let root;
let exercises = new Map();
let templates = [];
let history = []; // finished workouts, newest first
let active = null; // the workout being logged (persisted in kv 'activeWorkout')
let editing = null; // a finished workout opened for editing
let clock = null;

export function mount(el) {
  root = el;
  on((what) => {
    if (['templates', 'exercises', 'import', 'settings'].includes(what)) refresh();
    if (what === 'workouts' && !active && !editing) refresh();
  });
  // iOS may kill a backgrounded app without warning: save typing right away.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && persistActive.flush());
  window.addEventListener('pagehide', () => persistActive.flush());
  refresh();
}

export function show() {
  refresh();
}

export async function flushPending() {
  await persistActive.flush();
}

async function refresh() {
  const [ex, tpls, ws, act] = await Promise.all([
    db.getAll('exercises'),
    db.getAll('templates'),
    db.getAll('workouts'),
    db.kvGet('activeWorkout', null),
  ]);
  exercises = new Map(ex.map((e) => [e.id, e]));
  templates = tpls.sort((a, b) => (a.order ?? 99) - (b.order ?? 99) || a.name.localeCompare(b.name));
  history = ws.filter((w) => w.finishedAt).sort((a, b) => b.startedAt - a.startedAt);
  // Don't replace the in-memory workout mid-edit; it is the newest copy.
  if (!active || !act || act.id !== active.id) active = act;
  Timer.keepAwake(!!active);
  liveDot();
  render();
}

function liveDot() {
  const a = document.querySelector('#tabbar a[data-tab=train]');
  if (a) a.classList.toggle('live', !!active);
}

function render() {
  clearInterval(clock);
  clock = null;
  if (editing) return renderEditor(editing, 'edit');
  if (active) return renderEditor(active, 'active');
  renderHome();
}

// ---------- Home: templates and history ----------

function renderHome() {
  const parts = [h('header', { class: 'screen-head' }, h('h1', { class: 'screen-title' }, 'Train'))];
  for (const t of templates) {
    const last = history.find((w) => w.templateId === t.id);
    const names = t.items.map((i) => (exercises.get(i.exerciseId) || {}).name).filter(Boolean);
    parts.push(
      h(
        'div',
        { class: 'card tpl-card' },
        h(
          'button',
          { class: 'tpl-info', type: 'button', onclick: () => startWorkout(t) },
          h('div', { class: 'tpl-name' }, t.name),
          h('div', { class: 'tpl-list' }, names.join(', ') || 'No exercises yet'),
          h('div', { class: 'tpl-when' }, last ? `Last done ${relDays(last.startedAt)}` : 'Not done yet'),
        ),
        h('button', { class: 'head-btn', type: 'button', 'aria-label': `${t.name} options`, onclick: () => templateMenu(t) }, icon('more')),
        h('button', { class: 'btn primary small', type: 'button', onclick: () => startWorkout(t) }, 'Start'),
      ),
    );
  }
  parts.push(
    h(
      'div',
      { class: 'btn-row' },
      h('button', { class: 'btn', type: 'button', onclick: () => startWorkout(null) }, 'Empty workout'),
      h('button', { class: 'btn', type: 'button', onclick: () => editTemplate(null) }, icon('plus'), 'New template'),
    ),
  );
  parts.push(h('h2', { class: 'section-title' }, 'History', history.length ? h('span', { class: 'aside' }, `${history.length} workouts`) : null));
  if (!history.length) {
    parts.push(h('p', { class: 'result-msg' }, 'Finished workouts show up here.'));
  } else {
    parts.push(
      h(
        'ul',
        { class: 'rows' },
        history.slice(0, 60).map((w) => {
          const sets = w.exercises.reduce((s, e) => s + e.sets.length, 0);
          return h(
            'li',
            { class: 'row' },
            h(
              'button',
              { class: 'row-main', type: 'button', onclick: () => openPast(w) },
              h('div', { class: 'row-title' }, w.name),
              h('div', { class: 'row-sub' }, `${fmtWeekday(w.startedAt)} · ${fmtDuration(w.finishedAt - w.startedAt)} · ${sets} sets`),
            ),
            h('span', { class: 'icon', style: { color: 'var(--dim)' } }, icon('next')),
          );
        }),
      ),
    );
  }
  root.replaceChildren(...parts);
}

async function startWorkout(tpl) {
  if (active) {
    toast('Finish or discard the current workout first.');
    return render();
  }
  const now = Date.now();
  const w = {
    id: db.uid(),
    name: tpl ? tpl.name : 'Workout',
    templateId: tpl ? tpl.id : null,
    startedAt: now,
    finishedAt: null,
    unit: settings.unit,
    bodyweight: settings.bodyweight || null,
    exercises: [],
  };
  if (tpl) {
    for (const item of tpl.items) {
      const ex = exercises.get(item.exerciseId);
      if (ex) w.exercises.push(newExerciseEntry(ex, item.sets));
    }
  }
  active = w;
  await db.kvSet('activeWorkout', w);
  requestPersistence();
  Timer.keepAwake(true);
  liveDot();
  render();
  root.scrollTop = 0;
}

function newExerciseEntry(ex, setCount) {
  const prev = lastSession(history, ex.id);
  const n = setCount || (prev ? prev.sets.length : 3) || 3;
  return {
    uid: db.uid(),
    exerciseId: ex.id,
    name: ex.name,
    kind: ex.kind,
    sets: Array.from({ length: n }, () => ({ w: null, r: null, done: false })),
  };
}

function openPast(w) {
  editing = structuredClone(w);
  render();
  root.scrollTop = 0;
}

// ---------- Editor (live workout or a past one) ----------

const persistActive = debounce(async () => {
  if (active) await db.kvSet('activeWorkout', active);
}, 250);

// Typing is saved after a short pause; taps that change structure (checking
// off a set, adding or removing things) are saved immediately.
function changed(w, now = false) {
  if (w !== active) return;
  if (now) {
    persistActive.cancel();
    db.kvSet('activeWorkout', active);
  } else persistActive();
}

function renderEditor(w, mode) {
  const isActive = mode === 'active';
  const before = isActive ? Infinity : w.startedAt;
  const nameBtn = h(
    'button',
    { class: 'wk-title', type: 'button', onclick: () => rename(w) },
    h('span', { class: 'name' }, w.name),
    h('span', { class: 'clock' }, isActive ? fmtDuration(Date.now() - w.startedAt) : `${fmtWeekday(w.startedAt)} · ${fmtDuration(w.finishedAt - w.startedAt)}`),
  );
  const head = h(
    'header',
    { class: 'wk-head' },
    !isActive ? h('button', { class: 'btn small quiet', type: 'button', onclick: closePast }, 'Cancel') : null,
    nameBtn,
    isActive
      ? h('button', { class: 'btn primary small', type: 'button', onclick: finish }, 'Finish')
      : h('button', { class: 'btn primary small', type: 'button', onclick: savePast }, 'Save'),
  );
  const list = h('div', { class: 'ex-list' });
  w.exercises.forEach((ex, i) => list.append(exerciseBlock(w, ex, i, before, isActive)));
  if (!w.exercises.length) list.append(h('p', { class: 'result-msg' }, 'Add your first exercise.'));
  const foot = h(
    'div',
    { class: 'wk-foot' },
    h('button', { class: 'btn block', type: 'button', onclick: () => addExercise(w) }, icon('plus'), 'Add exercise'),
    isActive
      ? h('button', { class: 'btn block danger', type: 'button', onclick: discard }, 'Discard workout')
      : h('button', { class: 'btn block danger', type: 'button', onclick: deletePast }, icon('trash'), 'Delete workout'),
  );
  root.replaceChildren(head, list, foot);
  if (isActive) {
    const c = nameBtn.querySelector('.clock');
    clock = setInterval(() => {
      if (document.visibilityState === 'visible') c.textContent = fmtDuration(Date.now() - w.startedAt);
    }, 1000);
  }
}

function rerenderBlock(w, i) {
  const old = root.querySelector(`.ex[data-i="${i}"]`);
  if (!old) return render();
  const isActive = w === active;
  old.replaceWith(exerciseBlock(w, w.exercises[i], i, isActive ? Infinity : w.startedAt, isActive));
}

function exerciseBlock(w, ex, i, before, isActive) {
  const prev = lastSession(history, ex.exerciseId, before, w.id);
  const prevSets = prev ? prev.sets.map((s) => ({ ...s, w: s.w == null ? null : roundW(convert(s.w, prev.unit || w.unit, w.unit)) })) : [];
  const bw = ex.kind === 'bodyweight';
  const unitLabel = (bw ? '+' : '') + w.unit;
  const block = h('section', { class: 'ex', dataset: { i: String(i) }, 'aria-label': ex.name });
  block.append(
    h(
      'div',
      { class: 'ex-head' },
      h('button', { class: 'ex-name', type: 'button', onclick: () => exerciseMenu(w, i) }, ex.name),
      h('button', { class: 'head-btn ghost', type: 'button', 'aria-label': `${ex.name} options`, onclick: () => exerciseMenu(w, i) }, icon('more')),
    ),
    prev
      ? h('p', { class: 'ex-last' }, `Last time, ${relDays(prev.at)}: `, h('b', null, prevSets.map((s) => fmtSet(s, ex.kind)).join(', ')))
      : h('p', { class: 'ex-last' }, 'First time logging this exercise.'),
  );
  const grid = h(
    'div',
    { class: 'sets', role: 'table', 'aria-label': `${ex.name} sets` },
    h('span', { class: 'hd' }, 'Set'),
    h('span', { class: 'hd prev' }, 'Previous'),
    h('span', { class: 'hd' }, unitLabel),
    h('span', { class: 'hd' }, 'Reps'),
    h('span', { class: 'hd' }, '✓'),
  );
  ex.sets.forEach((s, si) => grid.append(setRow(w, ex, i, s, si, prevSets[si] || null, isActive)));
  block.append(
    grid,
    h(
      'button',
      {
        class: 'btn small block add-set',
        type: 'button',
        onclick: () => {
          const lastSet = ex.sets[ex.sets.length - 1];
          ex.sets.push({ w: lastSet ? lastSet.w : null, r: null, done: !isActive ? true : false });
          changed(w, true);
          rerenderBlock(w, i);
        },
      },
      icon('plus'),
      'Add set',
    ),
  );
  return block;
}

function setRow(w, ex, i, s, si, prevSet, isActive) {
  const bw = ex.kind === 'bodyweight';
  // iOS's decimal keypad has no minus key; bodyweight lifts need one for
  // assistance, so they get a number field (the "123" keyboard, with minus).
  const wIn = h('input', {
    class: 'set-in',
    type: bw ? 'number' : 'text',
    step: bw ? 'any' : undefined,
    inputmode: bw ? undefined : 'decimal',
    autocomplete: 'off',
    enterkeyhint: 'next',
    'aria-label': `Set ${si + 1} ${bw ? 'added weight' : 'weight'}`,
    placeholder: prevSet ? (bw ? fmtW(prevSet.w || 0) : fmtW(prevSet.w)) : bw ? '0' : '',
    value: s.w == null ? '' : fmtW(s.w),
  });
  const rIn = h('input', {
    class: 'set-in',
    type: 'text',
    inputmode: 'numeric',
    pattern: '[0-9]*',
    autocomplete: 'off',
    enterkeyhint: 'done',
    'aria-label': `Set ${si + 1} reps`,
    placeholder: prevSet && prevSet.r ? String(prevSet.r) : '',
    value: s.r == null ? '' : String(s.r),
  });
  const parseW = (v) => {
    const t = String(v).trim().replace(',', '.');
    if (t === '' || t === '-' || t === '+') return null;
    const n = parseFloat(t);
    return Number.isFinite(n) ? n : null;
  };
  const prevBtn = h(
    'button',
    {
      class: 'set-prev',
      type: 'button',
      'aria-label': prevSet ? `Use previous: ${fmtSet(prevSet, ex.kind)}` : 'No previous set',
      onclick: () => {
        if (!prevSet) return;
        s.w = prevSet.w == null ? (bw ? 0 : null) : prevSet.w;
        s.r = prevSet.r;
        wIn.value = s.w == null ? '' : fmtW(s.w);
        rIn.value = s.r == null ? '' : String(s.r);
        changed(w);
        updateBeat();
      },
    },
    prevSet ? fmtSet(prevSet, ex.kind) : '—',
  );
  const beat = h('span', { class: 'set-beat', 'aria-label': 'Beat last time' }, icon('up'));
  const updateBeat = () => {
    const show = s.done && beats(s, prevSet, ex.kind);
    if (show && !beat.isConnected) prevBtn.append(beat);
    if (!show && beat.isConnected) beat.remove();
  };
  wIn.addEventListener('input', () => {
    s.w = parseW(wIn.value);
    changed(w);
    updateBeat();
  });
  rIn.addEventListener('input', () => {
    const n = parseInt(rIn.value, 10);
    s.r = Number.isFinite(n) && n >= 0 ? n : null;
    changed(w);
    updateBeat();
  });
  const doneBtn = h(
    'button',
    { class: 'set-done', type: 'button', 'aria-label': `Set ${si + 1} done`, 'aria-pressed': String(!!s.done) },
    icon('check'),
  );
  const noBtn = h(
    'button',
    { class: 'set-no', type: 'button', 'aria-label': `Set ${si + 1} options`, onclick: () => setMenu(w, i, si) },
    String(si + 1),
  );
  // display: contents, so the five cells still sit in the parent grid.
  const row = h('div', { class: 'set-row', role: 'row' }, noBtn, prevBtn, wIn, rIn, doneBtn);
  const mark = () => {
    row.classList.toggle('done', !!s.done);
    doneBtn.setAttribute('aria-pressed', String(!!s.done));
    updateBeat();
  };
  doneBtn.addEventListener('click', () => {
    if (!s.done) {
      // Empty fields mean "same as last time".
      if (s.r == null && prevSet && prevSet.r) s.r = prevSet.r;
      if (s.w == null && prevSet) s.w = prevSet.w == null ? (bw ? 0 : null) : prevSet.w;
      if (s.w == null && bw) s.w = 0;
      if (!(s.r > 0)) {
        rIn.focus();
        toast('Enter the reps for this set.');
        return;
      }
      wIn.value = s.w == null ? '' : fmtW(s.w);
      rIn.value = String(s.r);
      s.done = true;
      s.doneAt = Date.now();
      haptic();
      if (isActive) Timer.start(settings.restSec);
    } else {
      s.done = false;
      delete s.doneAt;
    }
    changed(w, true);
    mark();
    if (document.activeElement && row.contains(document.activeElement)) document.activeElement.blur();
  });
  mark();
  return row;
}

async function setMenu(w, i, si) {
  const ex = w.exercises[i];
  const sheet = openSheet({
    title: `${ex.name}, set ${si + 1}`,
    body: (b, api) => {
      b.append(
        h(
          'button',
          {
            class: 'btn block danger',
            type: 'button',
            onclick: () => {
              ex.sets.splice(si, 1);
              changed(w, true);
              api.close('ok');
              rerenderBlock(w, i);
            },
          },
          icon('trash'),
          'Delete set',
        ),
      );
    },
  });
  return sheet;
}

function exerciseMenu(w, i) {
  const ex = w.exercises[i];
  openSheet({
    title: ex.name,
    body: (b, api) => {
      const act = (label, fn, cls = '') =>
        h(
          'button',
          {
            class: 'btn block ' + cls,
            type: 'button',
            style: { marginBottom: '10px' },
            onclick: () => {
              api.close('ok');
              fn();
            },
          },
          label,
        );
      if (i > 0)
        b.append(
          act('Move up', () => {
            [w.exercises[i - 1], w.exercises[i]] = [w.exercises[i], w.exercises[i - 1]];
            changed(w, true);
            render();
          }),
        );
      if (i < w.exercises.length - 1)
        b.append(
          act('Move down', () => {
            [w.exercises[i + 1], w.exercises[i]] = [w.exercises[i], w.exercises[i + 1]];
            changed(w, true);
            render();
          }),
        );
      b.append(
        act('Progress chart', () => {
          location.hash = '#progress';
          import('./progress.js').then((p) => p.openExercise(ex.exerciseId));
        }),
        act('Rename or change type', () => editExercise(exercises.get(ex.exerciseId) || { id: ex.exerciseId, name: ex.name, kind: ex.kind }, w, i)),
        act(
          'Remove from workout',
          () => {
            w.exercises.splice(i, 1);
            changed(w, true);
            render();
          },
          'danger',
        ),
      );
    },
  });
}

async function rename(w) {
  const name = await promptSheet({ title: 'Workout name', label: 'Name', value: w.name });
  if (name) {
    w.name = name;
    changed(w);
    render();
  }
}

// ---------- Exercise picker ----------

function pickExercise({ title = 'Add exercise' } = {}) {
  return new Promise((resolve) => {
    let picked = null;
    const input = h('input', { class: 'search-input', type: 'search', placeholder: 'Find exercise', autocomplete: 'off', enterkeyhint: 'search', 'aria-label': 'Find exercise' });
    const list = h('ul', { class: 'rows' });
    const renderList = () => {
      const q = input.value.trim().toLowerCase();
      const all = [...exercises.values()].sort((a, b) => a.name.localeCompare(b.name));
      const matches = all.filter((e) => !q || e.name.toLowerCase().includes(q));
      list.replaceChildren(
        ...matches.map((e) =>
          h(
            'li',
            { class: 'row' },
            h(
              'button',
              {
                class: 'row-main',
                type: 'button',
                onclick: () => {
                  picked = e;
                  sheet.close('ok');
                },
              },
              h('div', { class: 'row-title' }, e.name),
              h('div', { class: 'row-sub' }, e.kind === 'bodyweight' ? 'Bodyweight, optional added weight' : 'Weighted'),
            ),
          ),
        ),
      );
      if (q && !matches.some((e) => e.name.toLowerCase() === q)) {
        list.append(
          h(
            'li',
            null,
            h(
              'button',
              {
                class: 'btn block',
                type: 'button',
                style: { marginTop: '12px' },
                onclick: async () => {
                  const ex = await editExercise({ name: input.value.trim(), kind: 'weighted' });
                  if (ex) {
                    picked = ex;
                    sheet.close('ok');
                  }
                },
              },
              icon('plus'),
              `Create “${input.value.trim()}”`,
            ),
          ),
        );
      }
    };
    input.addEventListener('input', renderList);
    const sheet = openSheet({
      title,
      tall: true,
      body: (b) => {
        b.append(h('div', { class: 'searchbar' }, h('form', { onsubmit: (e) => e.preventDefault() }, input)), list);
        b.append(
          h(
            'button',
            {
              class: 'btn block quiet',
              type: 'button',
              style: { marginTop: '14px' },
              onclick: async () => {
                const ex = await editExercise({ name: input.value.trim(), kind: 'weighted' });
                if (ex) {
                  picked = ex;
                  sheet.close('ok');
                }
              },
            },
            icon('plus'),
            'New exercise',
          ),
        );
      },
      onClose: () => resolve(picked),
    });
    renderList();
  });
}

async function addExercise(w) {
  const ex = await pickExercise();
  if (!ex) return;
  const entry = newExerciseEntry(ex);
  if (w !== active) entry.sets.forEach((s) => (s.done = true));
  w.exercises.push(entry);
  changed(w, true);
  render();
  const blocks = root.querySelectorAll('.ex');
  blocks[blocks.length - 1] && blocks[blocks.length - 1].scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// Create (no id) or edit an exercise. Resolves with the saved exercise.
function editExercise(ex, w = null, i = null) {
  return new Promise((resolve) => {
    let kind = ex.kind || 'weighted';
    let saved = null;
    const name = h('input', { class: 'field-input', type: 'text', value: ex.name || '', autocomplete: 'off', 'aria-label': 'Exercise name' });
    const err = h('p', { class: 'result-msg error' });
    openSheet({
      title: ex.id ? 'Edit exercise' : 'New exercise',
      right: 'Save',
      onRight: async (api) => {
        const nm = name.value.trim();
        if (!nm) return (err.textContent = 'Give the exercise a name.');
        const clash = [...exercises.values()].find((e) => e.name.toLowerCase() === nm.toLowerCase() && e.id !== ex.id);
        if (clash) return (err.textContent = `“${clash.name}” already exists.`);
        saved = { ...ex, id: ex.id || 'ex-' + db.uid(), name: nm, kind, custom: ex.custom ?? true, createdAt: ex.createdAt || Date.now() };
        await db.put('exercises', saved);
        exercises.set(saved.id, saved);
        if (w && i != null) {
          // Rename in this workout too; past workouts keep the name they had.
          w.exercises[i].name = saved.name;
          w.exercises[i].kind = saved.kind;
          changed(w);
          render();
        }
        emit('exercises');
        api.close('ok');
      },
      body: (b) =>
        b.append(
          h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Name'), name),
          h('div', { class: 'field-label', style: { marginTop: '14px' } }, 'Type'),
          segmented(
            [
              { value: 'weighted', label: 'Weighted' },
              { value: 'bodyweight', label: 'Bodyweight' },
            ],
            kind,
            (v) => (kind = v),
          ),
          h(
            'p',
            { class: 'field-hint' },
            'Bodyweight moves (pull-ups, dips) log added weight: 0 for none, 45 for a 45 plate on the belt, negative for assistance.',
          ),
          err,
        ),
      onClose: () => resolve(saved),
    });
    if (!ex.name) setTimeout(() => name.focus(), 60);
  });
}

// ---------- Finish / discard ----------

async function finish() {
  const w = active;
  const done = w.exercises.reduce((n, e) => n + e.sets.filter((s) => s.done && s.r > 0).length, 0);
  const open = w.exercises.reduce((n, e) => n + e.sets.filter((s) => !s.done).length, 0);
  if (!done) {
    const ok = await confirmSheet({
      title: 'No sets checked off',
      message: 'Only sets marked with ✓ are saved. Discard this workout?',
      confirm: 'Discard workout',
      danger: true,
    });
    if (ok) await clearActive();
    return;
  }
  if (open) {
    const ok = await confirmSheet({
      title: 'Finish workout?',
      message: `${open} ${open === 1 ? 'set isn’t' : 'sets aren’t'} checked off and won’t be saved.`,
      confirm: 'Finish workout',
    });
    if (!ok) return;
  }
  const finished = {
    ...structuredClone(w),
    finishedAt: Date.now(),
    exercises: w.exercises
      .map((e) => ({ ...structuredClone(e), sets: e.sets.filter((s) => s.done && s.r > 0) }))
      .filter((e) => e.sets.length),
  };
  const prevHistory = history;
  persistActive.cancel();
  await db.batch([
    { store: 'workouts', put: finished },
    { store: 'kv', del: 'activeWorkout' },
  ]);
  active = null;
  await Timer.stop();
  Timer.keepAwake(false);
  emit('workouts');
  await refresh();
  summary(finished, prevHistory);
}

async function clearActive() {
  persistActive.cancel();
  await db.kvDel('activeWorkout');
  active = null;
  await Timer.stop();
  Timer.keepAwake(false);
  await refresh();
}

async function discard() {
  const ok = await confirmSheet({
    title: 'Discard workout?',
    message: 'Everything logged in this workout will be thrown away.',
    confirm: 'Discard workout',
    danger: true,
  });
  if (ok) await clearActive();
}

function summary(w, prevHistory) {
  const sets = w.exercises.reduce((n, e) => n + e.sets.length, 0);
  const prs = [];
  for (const e of w.exercises) {
    const cur = sessionMetrics(e, { unit: w.unit, fromUnit: w.unit, bodyweight: w.bodyweight });
    const past = exerciseHistory(prevHistory, e.exerciseId, { unit: w.unit, bodyweight: w.bodyweight });
    if (!cur || !past.length) continue;
    const bestE = Math.max(...past.map((p) => p.e1rm || 0));
    const bestW = Math.max(...past.map((p) => p.topW || 0));
    const bestR = Math.max(...past.map((p) => p.maxReps || 0));
    if (cur.e1rm && bestE && cur.e1rm > bestE + 0.01) prs.push(`${e.name}: best estimated max, ${fmtW(cur.e1rm)} ${w.unit}`);
    else if (cur.topW > bestW) prs.push(`${e.name}: heaviest set, ${fmtW(cur.topW)} ${w.unit}`);
    else if (e.kind === 'bodyweight' && !cur.topW && cur.maxReps > bestR) prs.push(`${e.name}: most reps, ${cur.maxReps}`);
  }
  const tpl = templates.find((t) => t.id === w.templateId);
  const sameAsTpl = tpl && tpl.items.map((x) => x.exerciseId).join() === w.exercises.map((x) => x.exerciseId).join();
  openSheet({
    title: 'Workout saved',
    left: 'Close',
    body: (b, api) => {
      b.append(
        h(
          'div',
          { class: 'stats' },
          stat(fmtDuration(w.finishedAt - w.startedAt), 'Duration'),
          stat(String(sets), 'Sets'),
          stat(String(w.exercises.length), 'Exercises'),
        ),
      );
      if (prs.length) {
        b.append(h('h3', { class: 'section-title', style: { marginTop: '8px' } }, 'New bests'), h('ul', { class: 'rows' }, prs.map((p) => h('li', { class: 'row' }, h('span', { class: 'icon', style: { color: 'var(--done)' } }, icon('up')), p))));
      }
      if (!tpl) {
        b.append(
          h(
            'button',
            {
              class: 'btn block',
              type: 'button',
              style: { marginTop: '18px' },
              onclick: async () => {
                const name = await promptSheet({ title: 'Save as template', label: 'Template name', value: w.name === 'Workout' ? '' : w.name });
                if (!name) return;
                await db.put('templates', templateFrom(w, { id: 'tpl-' + db.uid(), name, order: templates.length }));
                emit('templates');
                api.close('ok');
                toast(`Saved template ${name}`);
              },
            },
            'Save as template',
          ),
        );
      } else if (!sameAsTpl) {
        b.append(
          h(
            'button',
            {
              class: 'btn block',
              type: 'button',
              style: { marginTop: '18px' },
              onclick: async () => {
                await db.put('templates', templateFrom(w, tpl));
                emit('templates');
                api.close('ok');
                toast(`Updated ${tpl.name}`);
              },
            },
            `Update ${tpl.name} to match this workout`,
          ),
        );
      }
    },
  });
}

const stat = (v, k) => h('div', { class: 'stat' }, h('span', { class: 'v' }, v), h('span', { class: 'k' }, k));

function templateFrom(w, base) {
  return { ...base, items: w.exercises.map((e) => ({ exerciseId: e.exerciseId, sets: e.sets.length || 3 })), createdAt: base.createdAt || Date.now() };
}

// ---------- Past workouts ----------

function closePast() {
  editing = null;
  render();
}

async function savePast() {
  const w = editing;
  w.exercises = w.exercises.map((e) => ({ ...e, sets: e.sets.filter((s) => s.r > 0).map((s) => ({ ...s, done: true })) })).filter((e) => e.sets.length);
  await db.put('workouts', w);
  editing = null;
  emit('workouts');
  await refresh();
  toast('Workout updated');
}

async function deletePast() {
  const w = editing;
  const ok = await confirmSheet({ title: 'Delete workout?', message: `${w.name} on ${fmtWeekday(w.startedAt)} will be deleted.`, confirm: 'Delete workout', danger: true });
  if (!ok) return;
  await db.del('workouts', w.id);
  editing = null;
  emit('workouts');
  await refresh();
  toast('Workout deleted', {
    action: 'Undo',
    onAction: async () => {
      await db.put('workouts', w);
      emit('workouts');
      refresh();
    },
  });
}

// ---------- Templates ----------

function templateMenu(t) {
  openSheet({
    title: t.name,
    body: (b, api) => {
      b.append(
        h('button', { class: 'btn block', type: 'button', style: { marginBottom: '10px' }, onclick: () => (api.close('ok'), editTemplate(t)) }, icon('edit'), 'Edit template'),
        h(
          'button',
          {
            class: 'btn block danger',
            type: 'button',
            onclick: async () => {
              api.close('ok');
              const ok = await confirmSheet({ title: `Delete ${t.name}?`, message: 'Workouts you already logged from it stay in your history.', confirm: 'Delete template', danger: true });
              if (!ok) return;
              await db.del('templates', t.id);
              emit('templates');
            },
          },
          icon('trash'),
          'Delete template',
        ),
      );
    },
  });
}

function editTemplate(t) {
  const draft = t ? structuredClone(t) : { id: 'tpl-' + db.uid(), name: '', order: templates.length, items: [], createdAt: Date.now() };
  const name = h('input', { class: 'field-input', type: 'text', value: draft.name, placeholder: 'Push, Legs, Upper A…', autocomplete: 'off', 'aria-label': 'Template name' });
  const list = h('div');
  const err = h('p', { class: 'result-msg error' });
  const renderItems = () => {
    list.replaceChildren(
      ...draft.items.map((it, idx) => {
        const ex = exercises.get(it.exerciseId);
        return h(
          'div',
          { class: 'row' },
          h('div', { class: 'row-main' }, h('div', { class: 'row-title' }, ex ? ex.name : 'Missing exercise'), h('div', { class: 'row-sub' }, `${it.sets} ${it.sets === 1 ? 'set' : 'sets'}`)),
          h('button', { class: 'quick-add', type: 'button', 'aria-label': 'Fewer sets', onclick: () => ((it.sets = Math.max(1, it.sets - 1)), renderItems()) }, icon('minus')),
          h('button', { class: 'quick-add', type: 'button', 'aria-label': 'More sets', onclick: () => ((it.sets = Math.min(12, it.sets + 1)), renderItems()) }, icon('plus')),
          h(
            'button',
            { class: 'quick-add', type: 'button', 'aria-label': 'Move up', disabled: idx === 0, onclick: () => (([draft.items[idx - 1], draft.items[idx]] = [draft.items[idx], draft.items[idx - 1]]), renderItems()) },
            icon('up'),
          ),
          h('button', { class: 'quick-add', type: 'button', 'aria-label': 'Remove', onclick: () => (draft.items.splice(idx, 1), renderItems()) }, icon('close')),
        );
      }),
    );
  };
  openSheet({
    title: t ? 'Edit template' : 'New template',
    right: 'Save',
    tall: true,
    onRight: async (api) => {
      draft.name = name.value.trim();
      if (!draft.name) return (err.textContent = 'Give the template a name.');
      if (!draft.items.length) return (err.textContent = 'Add at least one exercise.');
      await db.put('templates', draft);
      emit('templates');
      api.close('ok');
    },
    body: (b) => {
      b.append(
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Name'), name),
        h('div', { class: 'field-label', style: { marginTop: '16px' } }, 'Exercises'),
        list,
        h(
          'button',
          {
            class: 'btn block',
            type: 'button',
            style: { marginTop: '12px' },
            onclick: async () => {
              const ex = await pickExercise();
              if (ex) {
                draft.items.push({ exerciseId: ex.id, sets: 3 });
                renderItems();
              }
            },
          },
          icon('plus'),
          'Add exercise',
        ),
        err,
      );
    },
  });
  renderItems();
}
