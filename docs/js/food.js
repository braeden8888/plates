// Food tab: the day's plate, meals, and the sheets for finding, scanning,
// logging and creating foods.
import * as db from './db.js';
import { settings, saveSettings, requestPersistence, on, emit, MEALS, mealLabel, mealForNow } from './state.js';
import {
  h, icon, openSheet, toast, confirmSheet, stepper, segmented, haptic,
  fmtInt, fmtG, dateKey, addDays, dayLabel, debounce,
} from './ui.js';
import {
  MACROS, MACRO_LABEL, sumEntries, buildEntry, unitOptions, defaultAmount, factorFor, scaleNutr,
  amountLabel, completeNutr, barcodeVariants, num, fmtQty,
} from './nutrition.js';
import { searchOFF, searchUSDA, offByBarcode, usdaByBarcode, usdaKey } from './api.js';
import { openScanner } from './scanner.js';

let root;
let date = dateKey();
let entries = [];

export function mount(el) {
  root = el;
  on((what) => {
    if (['entries', 'settings', 'foods', 'import'].includes(what)) refresh();
  });
  document.addEventListener('visibilitychange', () => {
    // Left open overnight: "Today" should mean today when you come back.
    if (document.visibilityState === 'visible' && date !== dateKey() && date === lastToday) {
      date = dateKey();
      refresh();
    }
  });
  refresh();
}
let lastToday = dateKey();

export function show() {
  refresh();
}

async function refresh() {
  lastToday = dateKey();
  entries = await db.getAllByIndex('entries', 'date', date);
  entries.sort((a, b) => a.createdAt - b.createdAt);
  render();
}

function setDate(d) {
  date = d;
  refresh();
}

// ---------- Diary ----------

function render() {
  const totals = sumEntries(entries);
  const T = settings.targets;
  const head = h(
    'header',
    { class: 'screen-head' },
    h(
      'div',
      { class: 'daynav' },
      h('button', { class: 'head-btn ghost', type: 'button', 'aria-label': 'Previous day', onclick: () => setDate(addDays(date, -1)) }, icon('back')),
      h('button', { class: 'day', type: 'button', onclick: () => setDate(dateKey()), 'aria-label': 'Go to today' }, dayLabel(date)),
      h('button', { class: 'head-btn ghost', type: 'button', 'aria-label': 'Next day', onclick: () => setDate(addDays(date, 1)) }, icon('next')),
    ),
    h('button', { class: 'head-btn', type: 'button', 'aria-label': 'Scan a barcode', onclick: () => scanToLog(defaultMeal()) }, icon('scan')),
    h('button', { class: 'head-btn', type: 'button', 'aria-label': 'Add food', onclick: () => openAddFood({ meal: defaultMeal() }) }, icon('plus')),
  );

  const parts = [head, hero(totals, T)];
  if (totals.partial) {
    parts.push(
      h('p', { class: 'partial-note' }, `${totals.partial} ${totals.partial === 1 ? 'entry is' : 'entries are'} missing some nutrition data and count as 0 for it.`),
    );
  }
  const nag = backupNag();
  if (nag) parts.push(nag);
  if (!entries.length) {
    parts.push(h('div', { class: 'notice' }, h('div', null, 'Nothing logged yet. Tap + next to a meal, or scan a barcode.')));
  }
  for (const m of MEALS) parts.push(mealSection(m, entries.filter((e) => e.meal === m.id)));
  root.replaceChildren(...parts);
}

const defaultMeal = () => (date === dateKey() ? mealForNow() : 'snacks');

function hero(t, T) {
  const left = Math.round(T.kcal - t.kcal);
  const over = left < 0;
  return h(
    'section',
    { class: 'hero', 'aria-label': 'Today so far' },
    plateSVG(t, T, over ? -left : left, over),
    h(
      'div',
      { class: 'macros' },
      macroRow('protein', t.protein, T.protein, true),
      macroRow('carbs', t.carbs, T.carbs),
      macroRow('fat', t.fat, T.fat),
      h('p', { class: 'eaten-line' }, h('b', null, fmtInt(t.kcal)), ` of ${fmtInt(T.kcal)} kcal eaten`),
    ),
  );
}

// The plate: one ring for calories, coloured by where the calories came from.
function plateSVG(t, T, big, over) {
  const R = 70, SW = 18, C = 2 * Math.PI * R;
  const fill = Math.min(1, T.kcal > 0 ? t.kcal / T.kcal : 0);
  const mk = { protein: t.protein * 4, carbs: t.carbs * 4, fat: t.fat * 9 };
  const mkSum = mk.protein + mk.carbs + mk.fat;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 168 168');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${fmtInt(t.kcal)} of ${fmtInt(T.kcal)} calories eaten`);
  const circle = (attrs) => {
    const c = document.createElementNS(NS, 'circle');
    for (const [k, v] of Object.entries({ cx: 84, cy: 84, r: R, fill: 'none', ...attrs })) c.setAttribute(k, v);
    svg.append(c);
    return c;
  };
  circle({ stroke: 'var(--ink-3)', 'stroke-width': SW });
  circle({ r: R - SW / 2 - 1, fill: 'var(--ink-2)', stroke: 'none' });
  const arcs = [];
  if (mkSum > 0) {
    for (const m of ['protein', 'carbs', 'fat']) arcs.push([C * fill * (mk[m] / mkSum), `var(--${m})`]);
  } else if (fill > 0) {
    arcs.push([C * fill, 'var(--kcal)']);
  }
  let start = 0;
  const gap = arcs.filter((a) => a[0] > 0).length > 1 ? 2 : 0;
  for (const [len, color] of arcs) {
    if (len <= 0.5) continue;
    const seg = Math.max(0.5, len - gap);
    circle({
      stroke: color,
      'stroke-width': SW,
      'stroke-dasharray': `${seg} ${C}`,
      'stroke-dashoffset': String(-start),
      transform: 'rotate(-90 84 84)',
    });
    start += len;
  }
  if (over) {
    const frac = Math.min(1, (t.kcal - T.kcal) / T.kcal);
    const r2 = R - SW / 2 - 6;
    circle({
      r: r2,
      stroke: 'var(--over)',
      'stroke-width': 4,
      'stroke-linecap': 'round',
      'stroke-dasharray': `${2 * Math.PI * r2 * frac} ${2 * Math.PI * r2}`,
      transform: 'rotate(-90 84 84)',
    });
  }
  return h(
    'div',
    { class: 'plate' },
    svg,
    h(
      'div',
      { class: 'plate-center' },
      h('span', { class: 'plate-big' }, fmtInt(big)),
      h('span', { class: 'plate-small' }, over ? 'kcal over' : 'kcal left'),
    ),
  );
}

// Protein is a floor (going over is the goal); carbs and fat are ceilings.
function macroRow(m, eaten, target, isFloor = false) {
  const left = target - eaten;
  const pct = target > 0 ? Math.min(100, (eaten / target) * 100) : 0;
  const overCeiling = !isFloor && left < 0;
  let status;
  if (left >= 0.5) status = h('span', { class: 'macro-left' }, h('b', null, fmtG(left) + ' g'), isFloor ? ' to go' : ' left');
  else if (isFloor) status = h('span', { class: 'macro-left goal-met' }, icon('check'), h('b', null, 'Goal met'), left < -0.5 ? ` +${fmtG(-left)} g` : '');
  else if (overCeiling && left <= -0.5) status = h('span', { class: 'macro-left over-text' }, h('b', { class: 'over-text' }, fmtG(-left) + ' g'), ' over');
  else status = h('span', { class: 'macro-left' }, h('b', null, '0 g'), ' left');
  return h(
    'div',
    { class: 'macro-row' },
    h('div', { class: 'macro-line' }, h('span', { class: 'macro-name' }, h('span', { class: `swatch c-${m}` }), MACRO_LABEL[m]), status),
    h(
      'div',
      { class: 'bar', role: 'progressbar', 'aria-label': MACRO_LABEL[m], 'aria-valuenow': String(Math.round(eaten)), 'aria-valuemax': String(target) },
      h('span', { class: `c-${m}${overCeiling ? ' over' : ''}`, style: { width: pct + '%' } }),
    ),
  );
}

function macroText(n) {
  return h(
    'span',
    { class: 'row-macros' },
    h('span', { class: 'p' }, 'P ', fmtG(n.protein)),
    '  ',
    h('span', { class: 'c' }, 'C ', fmtG(n.carbs)),
    '  ',
    h('span', { class: 'f' }, 'F ', fmtG(n.fat)),
  );
}

function mealSection(meal, list) {
  const kcal = list.reduce((s, e) => s + (e.kcal || 0), 0);
  return h(
    'section',
    { class: 'meal', 'aria-label': meal.label },
    h(
      'div',
      { class: 'meal-head' },
      h('h2', { class: 'meal-name' }, meal.label),
      list.length ? h('span', { class: 'meal-kcal' }, `${fmtInt(kcal)} kcal`) : null,
      h('button', { class: 'add-btn', type: 'button', 'aria-label': `Add to ${meal.label}`, onclick: () => openAddFood({ meal: meal.id }) }, icon('plus')),
    ),
    list.length
      ? h(
          'ul',
          { class: 'rows' },
          list.map((e) =>
            h(
              'li',
              { class: 'row' },
              h(
                'button',
                { class: 'row-main', type: 'button', onclick: () => editEntry(e) },
                h('div', { class: 'row-title' }, e.name, e.missing && e.missing.length ? h('span', { class: 'badge warn' }, 'partial') : null),
                h('div', { class: 'row-sub' }, [entryAmountLabel(e), e.brand].filter(Boolean).join(' · ')),
              ),
              h('div', { class: 'row-end' }, h('div', { class: 'row-kcal' }, e.kcal == null ? '–' : fmtInt(e.kcal)), macroText(e)),
            ),
          ),
        )
      : null,
  );
}

function entryAmountLabel(e) {
  return amountLabel({ serving: e.snap && e.snap.serving }, e.qty, e.unit);
}

function backupNag() {
  const hasData = entries.length > 0;
  const last = settings.lastBackupAt;
  const DAY = 86400000;
  const stale = !last || Date.now() - last > 14 * DAY;
  const snoozed = settings.backupNagAt && Date.now() - settings.backupNagAt < 7 * DAY;
  if (!hasData || !stale || snoozed) return null;
  return h(
    'div',
    { class: 'notice warn' },
    h(
      'div',
      null,
      h('b', null, last ? 'No backup in two weeks.' : 'No backup yet.'),
      ' Your log lives only on this phone. Save a backup file to Files or iCloud Drive.',
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn small primary', type: 'button', onclick: () => (location.hash = '#settings') }, 'Back up now'),
        h(
          'button',
          {
            class: 'btn small quiet',
            type: 'button',
            onclick: () => saveSettings({ backupNagAt: Date.now() }),
          },
          'Remind me later',
        ),
      ),
    ),
  );
}

// ---------- Logging ----------

async function getFoodForEntry(e) {
  const f = e.foodId ? await db.get('foods', e.foodId) : null;
  if (f) return f;
  // The food was deleted: rebuild it from the snapshot stored on the entry.
  return { id: e.foodId || 'snap:' + e.id, source: 'snapshot', name: e.name, brand: e.brand, missing: e.missing || [], ...e.snap };
}

async function editEntry(e) {
  const food = await getFoodForEntry(e);
  openAmount({ food, meal: e.meal, entry: e });
}

async function logFood(food, { qty, unit, meal, entryDate = date }) {
  const entry = buildEntry(food, qty, unit, { id: db.uid(), date: entryDate, meal, createdAt: Date.now() });
  const updatedFood = { ...food, lastUsed: Date.now(), useCount: (food.useCount || 0) + 1, lastQty: num(qty), lastUnit: unit };
  if (!updatedFood.createdAt) updatedFood.createdAt = Date.now();
  await db.batch([
    { store: 'entries', put: entry },
    { store: 'foods', put: updatedFood },
  ]);
  haptic();
  emit('entries');
  emit('foods');
  requestPersistence();
  toast(`Logged ${food.name} to ${mealLabel(meal)}`, {
    action: 'Undo',
    onAction: async () => {
      await db.del('entries', entry.id);
      emit('entries');
    },
  });
  return { entry, food: updatedFood };
}

// ---------- Add food sheet ----------

export function openAddFood({ meal = defaultMeal(), query = '' } = {}) {
  const logDate = date;
  let tab = 'recent';
  let foods = [];
  let online = { query: '', off: null, usda: null };
  const listEl = h('div', { class: 'add-list' });
  const input = h('input', {
    class: 'search-input',
    type: 'search',
    placeholder: 'Search foods',
    autocomplete: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
    value: query,
    'aria-label': 'Search foods',
  });
  const form = h('form', { role: 'search', onsubmit: (e) => (e.preventDefault(), runOnline()) }, input);
  const chips = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': 'Meal' });
  const renderChips = () => {
    chips.replaceChildren(
      ...MEALS.map((m) =>
        h(
          'button',
          {
            class: 'chip' + (m.id === meal ? ' on' : ''),
            type: 'button',
            role: 'radio',
            'aria-checked': String(m.id === meal),
            onclick: () => {
              meal = m.id;
              sheet.setTitle(`Add to ${mealLabel(meal)}`);
              renderChips();
            },
          },
          m.label,
        ),
      ),
    );
  };

  const sheet = openSheet({
    title: `Add to ${mealLabel(meal)}`,
    left: 'Done',
    tall: true,
    body: (b) => {
      b.append(
        h(
          'div',
          { class: 'searchbar' },
          form,
          h(
            'button',
            {
              class: 'head-btn',
              type: 'button',
              'aria-label': 'Scan a barcode',
              onclick: () => scanToLog(meal, logDate),
            },
            icon('scan'),
          ),
        ),
        chips,
        listEl,
      );
    },
  });
  renderChips();

  const unsub = on((what) => {
    if (sheet.closed) return unsub();
    if (what === 'foods' || what === 'entries') loadFoods();
  });

  input.addEventListener('input', debounce(() => renderList(), 120));

  async function loadFoods() {
    foods = await db.getAll('foods');
    renderList();
  }

  function localMatches(q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return foods
      .filter((f) => {
        const hay = `${f.name} ${f.brand || ''}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => (b.useCount || 0) - (a.useCount || 0) || (b.lastUsed || 0) - (a.lastUsed || 0))
      .slice(0, 25);
  }

  function renderList() {
    const q = input.value.trim();
    const parts = [];
    if (!q) {
      parts.push(
        segmented(
          [
            { value: 'recent', label: 'Recent' },
            { value: 'favorites', label: 'Favorites' },
            { value: 'mine', label: 'My foods' },
          ],
          tab,
          (v) => {
            tab = v;
            renderList();
          },
        ),
      );
      let list;
      if (tab === 'recent') list = foods.filter((f) => f.lastUsed).sort((a, b) => b.lastUsed - a.lastUsed).slice(0, 40);
      else if (tab === 'favorites') list = foods.filter((f) => f.favorite).sort((a, b) => a.name.localeCompare(b.name));
      else list = foods.filter((f) => f.source === 'custom' || f.edited).sort((a, b) => a.name.localeCompare(b.name));
      if (!list.length) {
        const msg = {
          recent: 'Foods you log show up here for one-tap re-logging.',
          favorites: 'Star a food when you log it to keep it here.',
          mine: 'Foods you create or correct show up here.',
        }[tab];
        parts.push(h('p', { class: 'result-msg' }, msg));
      } else {
        parts.push(h('ul', { class: 'rows' }, list.map((f) => foodRow(f, true))));
      }
    } else {
      const local = localMatches(q);
      if (local.length) {
        parts.push(h('div', { class: 'result-head' }, 'Saved on this phone'), h('ul', { class: 'rows' }, local.map((f) => foodRow(f, true))));
      }
      if (online.query === q && (online.off || online.usda)) {
        parts.push(onlineGroup('Open Food Facts', online.off), onlineGroup('USDA FoodData Central', online.usda));
      } else {
        parts.push(
          h(
            'button',
            { class: 'btn block', type: 'button', style: { marginTop: '14px' }, onclick: runOnline },
            icon('search'),
            `Search online for “${q}”`,
          ),
        );
        if (navigator.onLine === false) parts.push(h('p', { class: 'result-msg' }, "You're offline, so only foods saved on this phone are searched."));
      }
    }
    parts.push(
      h(
        'button',
        {
          class: 'btn block quiet',
          type: 'button',
          style: { marginTop: '18px' },
          onclick: () => openFoodForm({ name: input.value.trim(), onSave: (f) => openAmount({ food: f, meal, logDate, closeOnLog: false }) }),
        },
        icon('plus'),
        'Create a custom food',
      ),
    );
    listEl.replaceChildren(...parts);
  }

  function onlineGroup(label, state) {
    const g = h('div', { class: 'result-group' });
    const head = h('div', { class: 'result-head' }, label);
    g.append(head);
    if (!state || state.status === 'loading') {
      head.append(h('span', { class: 'spinner', role: 'status', 'aria-label': 'Searching' }));
    } else if (state.status === 'error') {
      g.append(h('p', { class: 'result-msg error' }, state.error));
    } else if (!state.items.length) {
      g.append(h('p', { class: 'result-msg' }, 'No matches with nutrition data.'));
    } else {
      g.append(h('ul', { class: 'rows' }, state.items.map((f) => foodRow(f, false))));
    }
    return g;
  }

  async function runOnline() {
    const q = input.value.trim();
    if (!q) return;
    input.blur();
    online = { query: q, off: { status: 'loading' }, usda: { status: 'loading' } };
    renderList();
    const run = async (key, fn) => {
      try {
        const items = await fn(q);
        if (online.query === q) online[key] = { status: 'done', items };
      } catch (e) {
        if (online.query === q) online[key] = { status: 'error', error: e.message || 'Search failed.' };
      }
      if (!sheet.closed && input.value.trim() === q) renderList();
    };
    await Promise.all([
      run('off', searchOFF),
      run('usda', async (qq) => {
        try {
          return await searchUSDA(qq);
        } catch (e) {
          if (e.kind === 'rate' && usdaKey() === 'DEMO_KEY') {
            e.message = 'USDA demo key is out of requests for now. Add your own free key in Settings.';
          }
          throw e;
        }
      }),
    ]);
  }

  function foodRow(f, saved) {
    const def = defaultAmount(f);
    const n = scaleNutr(f.nutr, factorFor(f, def.qty, def.unit));
    const per = amountLabel(f, def.qty, def.unit);
    return h(
      'li',
      { class: 'row' },
      h(
        'button',
        { class: 'row-main', type: 'button', onclick: () => openAmount({ food: f, meal, logDate, closeOnLog: false }) },
        h(
          'div',
          { class: 'row-title' },
          f.name,
          f.favorite ? h('span', { class: 'badge' }, '★') : null,
          f.missing && f.missing.length ? h('span', { class: 'badge warn' }, 'partial') : null,
        ),
        h('div', { class: 'row-sub' }, [f.brand, per].filter(Boolean).join(' · ')),
      ),
      h('div', { class: 'row-end' }, h('div', { class: 'row-kcal' }, n.kcal == null ? '–' : fmtInt(n.kcal)), macroText(n)),
      saved
        ? h(
            'button',
            {
              class: 'quick-add',
              type: 'button',
              'aria-label': `Log ${per} of ${f.name}`,
              onclick: () => logFood(f, { qty: def.qty, unit: def.unit, meal, entryDate: logDate }),
            },
            icon('plus'),
          )
        : null,
    );
  }

  loadFoods();
  if (query) runOnline();
  return sheet;
}

// ---------- Amount sheet ----------

export function openAmount({ food, meal = defaultMeal(), entry = null, logDate = date }) {
  let f = food;
  let { qty, unit } = entry ? { qty: entry.qty, unit: entry.unit } : defaultAmount(f);
  if (!unitOptions(f).some((o) => o.unit === unit)) ({ qty, unit } = defaultAmount({ ...f, lastUnit: null }));
  const content = h('div');
  const sheet = openSheet({
    title: entry ? 'Edit entry' : 'Log food',
    right: entry ? 'Save' : 'Log',
    onRight: save,
    body: content,
  });

  function render() {
    const opts = unitOptions(f);
    const st = stepper({
      value: fmtQty(qty),
      step: unit === 'serving' ? 0.5 : unit === 'ml' || unit === 'g' ? 10 : 1,
      label: 'Amount',
      onInput: (v) => {
        qty = v;
        updateNumbers();
        sheet.setRight(entry ? 'Save' : 'Log', !(qty > 0));
      },
    });
    const numbers = h('div', { class: 'nutri-grid' });
    const basis = h('p', { class: 'basis-line' });
    function updateNumbers() {
      const n = scaleNutr(f.nutr, factorFor(f, qty, unit));
      numbers.replaceChildren(
        ...MACROS.map((m) =>
          h(
            'div',
            { class: 'nutri ' + m },
            h('span', { class: 'v' + (n[m] == null ? ' unknown' : '') }, n[m] == null ? '?' : m === 'kcal' ? fmtInt(n[m]) : fmtG(n[m])),
            h('span', { class: 'k' }, m === 'kcal' ? 'kcal' : MACRO_LABEL[m]),
          ),
        ),
      );
      const b = f.basis.unit === 'serving' ? (f.serving && f.serving.label) || '1 serving' : `${f.basis.amount} ${f.basis.unit}`;
      const bn = f.nutr;
      basis.textContent = `Per ${b}: ${bn.kcal == null ? '?' : fmtInt(bn.kcal)} kcal · P ${fmtG(bn.protein)} · C ${fmtG(bn.carbs)} · F ${fmtG(bn.fat)}`;
    }
    updateNumbers();

    const missing = (f.missing || []).filter((m) => f.nutr[m] == null);
    const parts = [
      h('h3', { style: { fontSize: '22px', fontWeight: 750, letterSpacing: '-0.01em', marginTop: '4px' } }, f.name),
      h('p', { class: 'food-brand' }, [f.brand, sourceLabel(f)].filter(Boolean).join(' · ')),
    ];
    if (missing.length) {
      parts.push(
        h(
          'div',
          { class: 'notice warn', style: { margin: '0 0 12px' } },
          h(
            'div',
            null,
            h('b', null, 'Incomplete data. '),
            `The database has no ${missing.map((m) => MACRO_LABEL[m].toLowerCase()).join(', ')} for this food, so ${missing.length === 1 ? 'it counts' : 'they count'} as 0. Check the label and fill ${missing.length === 1 ? 'it' : 'them'} in.`,
            h('div', null, h('button', { class: 'btn small', type: 'button', onclick: editNutrition }, 'Fill in nutrition')),
          ),
        ),
      );
    } else if (f.estimated) {
      parts.push(h('p', { class: 'field-hint', style: { marginBottom: '10px' } }, 'Calories were calculated from protein, carbs and fat.'));
    }
    parts.push(st.el);
    if (opts.length > 1) {
      parts.push(
        h(
          'div',
          { style: { marginTop: '10px' } },
          segmented(
            opts.map((o) => ({ value: o.unit, label: o.unit === 'serving' ? f.serving && f.serving.label ? `× ${shortServing(f.serving.label)}` : 'servings' : o.label })),
            unit,
            (u) => {
              // Keep the same amount of food when switching units.
              const factorNow = factorFor(f, qty, unit);
              unit = u;
              const one = factorFor(f, 1, unit);
              if (factorNow != null && one) qty = Math.round((factorNow / one) * (unit === 'serving' ? 100 : 1)) / (unit === 'serving' ? 100 : 1);
              render();
            },
          ),
        ),
      );
    } else {
      parts.push(h('p', { class: 'field-hint', style: { textAlign: 'center' } }, unit === 'serving' ? (f.serving && f.serving.label) || 'servings' : unit));
    }
    parts.push(numbers, basis);
    const mealChips = h(
      'div',
      { class: 'chips', role: 'radiogroup', 'aria-label': 'Meal' },
      MEALS.map((m) =>
        h(
          'button',
          {
            class: 'chip' + (m.id === meal ? ' on' : ''),
            type: 'button',
            role: 'radio',
            'aria-checked': String(m.id === meal),
            onclick: () => {
              meal = m.id;
              render();
            },
          },
          m.label,
        ),
      ),
    );
    parts.push(h('div', { class: 'field-label', style: { marginTop: '14px' } }, 'Meal'), mealChips);
    const fav = h(
      'button',
      { class: 'btn star-btn' + (f.favorite ? ' on' : ''), type: 'button', onclick: toggleFavorite },
      icon('star'),
      f.favorite ? 'Favorite' : 'Add to favorites',
    );
    const row = h('div', { class: 'btn-row' }, fav);
    if (f.source !== 'snapshot') row.append(h('button', { class: 'btn', type: 'button', onclick: editNutrition }, icon('edit'), 'Edit food'));
    parts.push(row);
    if (entry) {
      parts.push(
        h(
          'button',
          { class: 'btn block danger', type: 'button', style: { marginTop: '22px' }, onclick: deleteEntry },
          icon('trash'),
          'Delete entry',
        ),
      );
    }
    content.replaceChildren(...parts);
  }

  async function toggleFavorite() {
    f = { ...f, favorite: !f.favorite, createdAt: f.createdAt || Date.now() };
    if (f.source !== 'snapshot') {
      await db.put('foods', f);
      emit('foods');
    }
    haptic();
    render();
  }

  function editNutrition() {
    openFoodForm({
      food: f,
      onSave: (updated) => {
        f = updated;
        render();
      },
    });
  }

  async function deleteEntry() {
    await db.del('entries', entry.id);
    emit('entries');
    sheet.close('deleted');
    toast(`Deleted ${entry.name}`, {
      action: 'Undo',
      onAction: async () => {
        await db.put('entries', entry);
        emit('entries');
      },
    });
  }

  async function save() {
    if (!(qty > 0)) return;
    if (entry) {
      const updated = buildEntry(f, qty, unit, { id: entry.id, date: entry.date, meal, createdAt: entry.createdAt, editedAt: Date.now() });
      await db.put('entries', updated);
      if (f.source !== 'snapshot') await db.put('foods', { ...f, lastQty: num(qty), lastUnit: unit });
      emit('entries');
      emit('foods');
      sheet.close('saved');
      toast('Entry updated');
    } else {
      await logFood(f, { qty, unit, meal, entryDate: logDate });
      sheet.close('logged');
    }
  }

  render();
  return sheet;
}

const shortServing = (label) => label.replace(/^1\s+/, '').replace(/\s*\(.*\)\s*$/, '') || label;

function sourceLabel(f) {
  if (f.source === 'off') return 'Open Food Facts' + (f.edited ? ' (edited)' : '');
  if (f.source === 'usda') return 'USDA' + (f.edited ? ' (edited)' : '');
  if (f.source === 'custom') return 'My food';
  return null;
}

// ---------- Custom food form ----------

export function openFoodForm({ food = null, name = '', barcode = '', onSave } = {}) {
  const isNew = !food;
  const perServing = food ? food.basis.unit === 'serving' : true;
  const unit = food ? (food.basis.unit === 'serving' ? (food.serving && food.serving.unit) || 'g' : food.basis.unit) : 'g';
  let basisMode = perServing ? 'serving' : '100';
  const fld = (label, value, attrs = {}) => {
    const input = h('input', { class: 'field-input', type: 'text', value: value ?? '', autocomplete: 'off', ...attrs });
    return { input, el: h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input) };
  };
  const nameF = fld('Name', food ? food.name : name, { enterkeyhint: 'next' });
  const brandF = fld('Brand (optional)', food ? food.brand : '', { enterkeyhint: 'next' });
  const codeF = fld('Barcode (optional)', food ? food.barcode : barcode, { inputmode: 'numeric', pattern: '[0-9]*' });
  const servLabelF = fld('Serving name', food && food.serving ? food.serving.label.replace(/\s*\([^)]*\)\s*$/, '') : '', { placeholder: '1 scoop, 1 bar, 1 cup' });
  const servAmtF = fld(`Serving size (${unit})`, food && food.serving ? food.serving.amount : '', { inputmode: 'decimal', placeholder: 'optional' });
  const n = food ? food.nutr : {};
  const kcalF = fld('Calories', n.kcal, { inputmode: 'decimal', placeholder: 'kcal' });
  const pF = fld('Protein (g)', n.protein, { inputmode: 'decimal' });
  const cF = fld('Carbs (g)', n.carbs, { inputmode: 'decimal' });
  const fF = fld('Fat (g)', n.fat, { inputmode: 'decimal' });
  const err = h('p', { class: 'result-msg error', role: 'alert' });
  const basisHint = h('p', { class: 'field-hint' });
  const updateHint = () => {
    basisHint.textContent = basisMode === 'serving' ? 'Enter the numbers for one serving, as printed on the label.' : `Enter the numbers for 100 ${unit}.`;
  };
  updateHint();

  const sheet = openSheet({
    title: isNew ? 'New food' : 'Edit food',
    right: 'Save',
    tall: true,
    onRight: save,
    body: (b) => {
      b.append(
        ...[
        nameF.el,
        brandF.el,
        h('div', { class: 'field-label', style: { marginTop: '16px' } }, 'Nutrition is per'),
        segmented(
          [
            { value: 'serving', label: 'Serving' },
            { value: '100', label: `100 ${unit}` },
          ],
          basisMode,
          (v) => {
            basisMode = v;
            updateHint();
          },
        ),
        basisHint,
        h('div', { class: 'grid-2' }, servLabelF.el, servAmtF.el),
        h('div', { class: 'grid-2' }, kcalF.el, pF.el, cF.el, fF.el),
        h('p', { class: 'field-hint' }, 'Leave calories empty to calculate them from protein, carbs and fat.'),
        codeF.el,
        err,
        !isNew && food.source === 'custom'
          ? h('button', { class: 'btn block danger', type: 'button', style: { marginTop: '18px' }, onclick: remove }, icon('trash'), 'Delete food')
          : null,
        ].filter(Boolean),
      );
    },
  });
  if (isNew) setTimeout(() => nameF.input.focus(), 60);

  async function save() {
    const nm = nameF.input.value.trim();
    if (!nm) return (err.textContent = 'Give the food a name.');
    const c = completeNutr({ kcal: kcalF.input.value, protein: pF.input.value, carbs: cF.input.value, fat: fF.input.value });
    if (c.missing.length === 4) return (err.textContent = 'Enter at least calories or the macros.');
    const sAmt = num(servAmtF.input.value);
    const sLabelRaw = servLabelF.input.value.trim();
    const serving =
      sAmt > 0
        ? { label: `${sLabelRaw || '1 serving'} (${fmtQty(sAmt)} ${unit})`, amount: sAmt, unit }
        : basisMode === 'serving'
          ? { label: sLabelRaw || '1 serving', amount: null, unit }
          : null;
    const code = codeF.input.value.replace(/\D/g, '') || null;
    const base = food || { id: `custom:${db.uid()}`, source: 'custom', createdAt: Date.now() };
    const updated = {
      ...base,
      name: nm,
      brand: brandF.input.value.trim() || null,
      barcode: code,
      basis: basisMode === 'serving' ? { amount: 1, unit: 'serving' } : { amount: 100, unit },
      serving,
      nutr: c.nutr,
      missing: c.missing,
      estimated: c.estimated,
      edited: base.source !== 'custom' ? true : undefined,
      updatedAt: Date.now(),
    };
    if (updated.edited === undefined) delete updated.edited;
    if (!updated.createdAt) updated.createdAt = Date.now();
    await db.put('foods', updated);
    emit('foods');
    sheet.close('saved');
    onSave && onSave(updated);
  }

  async function remove() {
    const ok = await confirmSheet({
      title: 'Delete food?',
      message: `“${food.name}” will be removed from your foods. Entries you already logged keep their numbers.`,
      confirm: 'Delete food',
      danger: true,
    });
    if (!ok) return;
    await db.del('foods', food.id);
    emit('foods');
    sheet.close('deleted');
  }
  return sheet;
}

// ---------- Barcode flow ----------

export async function scanToLog(meal = defaultMeal(), logDate = date) {
  const code = await openScanner();
  if (code) await lookupBarcode(code, { meal, logDate });
}

async function findLocal(code) {
  for (const v of barcodeVariants(code)) {
    const hits = await db.getAllByIndex('foods', 'barcode', v);
    if (hits.length) return hits.sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))[0];
  }
  return null;
}

export async function lookupBarcode(code, { meal = defaultMeal(), logDate = date } = {}) {
  const local = await findLocal(code);
  if (local) return openAmount({ food: local, meal, logDate });

  const body = h('div');
  const sheet = openSheet({ title: 'Barcode ' + code, left: 'Close', body });
  const say = (...nodes) => body.replaceChildren(...nodes);
  const manual = () =>
    h(
      'button',
      {
        class: 'btn block primary',
        type: 'button',
        onclick: () => {
          sheet.close('manual');
          openFoodForm({ barcode: code, onSave: (f) => openAmount({ food: f, meal, logDate }) });
        },
      },
      'Enter nutrition from the label',
    );

  if (navigator.onLine === false) {
    say(
      h('p', { class: 'sheet-text' }, "You're offline and this barcode isn't saved on this phone yet. Enter the label's numbers now; next time the scan will find it, even offline."),
      manual(),
    );
    return;
  }

  say(h('p', { class: 'sheet-text', style: { display: 'flex', gap: '10px', alignItems: 'center' } }, h('span', { class: 'spinner' }), 'Looking up in Open Food Facts…'));
  let food = null, problem = null;
  try {
    food = await offByBarcode(code);
  } catch (e) {
    problem = e;
  }
  if (!food && !sheet.closed) {
    say(h('p', { class: 'sheet-text', style: { display: 'flex', gap: '10px', alignItems: 'center' } }, h('span', { class: 'spinner' }), 'Checking USDA…'));
    try {
      food = await usdaByBarcode(code);
    } catch (e) {
      problem = problem || e;
    }
  }
  if (sheet.closed) return;
  if (food) {
    food = { ...food, createdAt: Date.now() };
    await db.put('foods', food); // keep it so the next scan works offline
    emit('foods');
    sheet.close('found');
    return openAmount({ food, meal, logDate });
  }
  if (problem && problem.kind !== 'rate' && problem.kind !== 'auth') {
    say(
      h('p', { class: 'sheet-text' }, `${problem.message} The barcode wasn't looked up.`),
      h('button', { class: 'btn block', type: 'button', onclick: () => (sheet.close('retry'), lookupBarcode(code, { meal, logDate })) }, 'Try again'),
      h('div', { style: { height: '10px' } }),
      manual(),
    );
    return;
  }
  say(
    h('p', { class: 'sheet-text' }, `Neither Open Food Facts nor USDA has a product with barcode ${code}. Add it once from the label and scans will find it from then on.`),
    manual(),
  );
}
