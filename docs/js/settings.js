// Settings tab: targets, training preferences, food search key, backups.
import * as db from './db.js';
import { settings, saveSettings, on, requestPersistence } from './state.js';
import { h, icon, openSheet, toast, confirmSheet, segmented, toggle, debounce, dateKey, fmtDay } from './ui.js';
import { testUSDAKey } from './api.js';
import { wakeLockSupported } from './timer.js';
import { appVersion, checkForUpdate, isStandalone } from './app.js';

let root;

export function mount(el) {
  root = el;
  on((what) => {
    if (what === 'import') render();
  });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && flushSave.flush());
  render();
}

export function show() {
  render();
}

// Field edits are merged and saved together shortly after typing stops, on
// blur, and when the app goes to the background.
let pendingPatch = {};
const flushSave = debounce(() => {
  const p = pendingPatch;
  pendingPatch = {};
  return saveSettings(p);
}, 400);
const saveLater = (patch) => {
  pendingPatch = { ...pendingPatch, ...patch };
  flushSave();
};

function numField(label, value, onChange, { suffix = '', step, inputmode = 'numeric' } = {}) {
  const input = h('input', { class: 'field-input', type: 'text', inputmode, value: value ?? '', autocomplete: 'off', enterkeyhint: 'done', step });
  input.addEventListener('input', () => {
    const v = parseFloat(input.value.replace(',', '.'));
    onChange(Number.isFinite(v) ? v : null);
  });
  input.addEventListener('blur', () => flushSave.flush());
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label + (suffix ? ` (${suffix})` : '')), input);
}

function render() {
  const T = settings.targets;
  const macroKcal = h('p', { class: 'field-hint' });
  const updateMacroKcal = () => {
    const t = settings.targets;
    const k = Math.round(4 * (t.protein || 0) + 4 * (t.carbs || 0) + 9 * (t.fat || 0));
    const diff = k - (t.kcal || 0);
    macroKcal.textContent = `Your macro targets add up to ${k.toLocaleString()} kcal${Math.abs(diff) > 50 ? `, ${Math.abs(diff)} ${diff > 0 ? 'over' : 'under'} your calorie target` : ''}.`;
  };
  const setTarget = (k) => (v) => {
    if (v == null || v < 0) return;
    settings.targets[k] = v;
    saveLater({ targets: { ...settings.targets } });
    updateMacroKcal();
  };
  updateMacroKcal();

  const restLabel = h('span', { class: 'num' }, fmtRest(settings.restSec));
  const restRow = h(
    'div',
    { class: 'toggle-row' },
    h('div', { class: 'label' }, 'Rest between sets', h('small', null, 'Starts when you check off a set')),
    h('button', { class: 'quick-add', type: 'button', 'aria-label': '15 seconds less', onclick: () => changeRest(-15) }, icon('minus')),
    restLabel,
    h('button', { class: 'quick-add', type: 'button', 'aria-label': '15 seconds more', onclick: () => changeRest(15) }, icon('plus')),
  );
  function changeRest(d) {
    const v = Math.max(15, Math.min(600, settings.restSec + d));
    restLabel.textContent = fmtRest(v);
    saveSettings({ restSec: v });
  }

  const keyInput = h('input', {
    class: 'field-input',
    type: 'text',
    value: settings.usdaKey || '',
    placeholder: 'Uses DEMO_KEY if empty',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    'aria-label': 'USDA API key',
  });
  const keyMsg = h('p', { class: 'field-hint', role: 'status' });
  keyInput.addEventListener('input', () => saveLater({ usdaKey: keyInput.value.trim() }));
  keyInput.addEventListener('blur', () => flushSave.flush());

  const storageBox = h('div');
  fillStorage(storageBox);
  const versionLine = h('span', null, '…');
  appVersion().then((v) => (versionLine.textContent = v || 'not installed yet'));

  const parts = [
    h('header', { class: 'screen-head' }, h('h1', { class: 'screen-title' }, 'Settings')),

    h('h2', { class: 'section-title' }, 'Daily targets'),
    h(
      'div',
      { class: 'group' },
      numField('Calories', T.kcal, setTarget('kcal'), { suffix: 'kcal' }),
      h(
        'div',
        { class: 'grid-2', style: { gridTemplateColumns: '1fr 1fr 1fr' } },
        numField('Protein', T.protein, setTarget('protein'), { suffix: 'g' }),
        numField('Carbs', T.carbs, setTarget('carbs'), { suffix: 'g' }),
        numField('Fat', T.fat, setTarget('fat'), { suffix: 'g' }),
      ),
      macroKcal,
    ),

    h('h2', { class: 'section-title' }, 'Training'),
    h(
      'div',
      { class: 'group' },
      h('div', { class: 'field-label' }, 'Weight unit'),
      segmented(
        [
          { value: 'lb', label: 'Pounds (lb)' },
          { value: 'kg', label: 'Kilograms (kg)' },
        ],
        settings.unit,
        (v) => saveSettings({ unit: v }),
      ),
      h('p', { class: 'field-hint' }, 'Past workouts keep the unit they were logged in and are converted for display.'),
      numField(
        'Bodyweight',
        settings.bodyweight,
        (v) => saveLater({ bodyweight: v && v > 0 ? v : null }),
        { suffix: settings.unit, inputmode: 'decimal' },
      ),
      h('p', { class: 'field-hint' }, 'Optional. Used to estimate your max on pull-ups, dips and other bodyweight lifts.'),
      restRow,
      h(
        'label',
        { class: 'toggle-row' },
        h('span', { class: 'label' }, 'Beep when rest is over', h('small', null, 'Mixes with your music; silent when the phone is on silent')),
        toggle(settings.restSound, (v) => saveSettings({ restSound: v }), 'Beep when rest is over'),
      ),
      h(
        'label',
        { class: 'toggle-row' },
        h(
          'span',
          { class: 'label' },
          'Keep screen on during workouts',
          h('small', null, wakeLockSupported() ? 'So the rest timer stays in view' : 'Not supported on this device'),
        ),
        toggle(settings.keepAwake, (v) => saveSettings({ keepAwake: v }), 'Keep screen on during workouts'),
      ),
    ),

    h('h2', { class: 'section-title' }, 'Food search'),
    h(
      'div',
      { class: 'group' },
      h('p', { class: 'help' }, 'Open Food Facts needs no key. USDA FoodData Central needs a free API key; without one the shared DEMO_KEY allows only a handful of searches an hour.'),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'USDA API key'), keyInput),
      h(
        'div',
        { class: 'btn-row' },
        h(
          'button',
          {
            class: 'btn small',
            type: 'button',
            onclick: async () => {
              const k = keyInput.value.trim() || 'DEMO_KEY';
              keyMsg.textContent = 'Checking…';
              await saveSettings({ usdaKey: keyInput.value.trim() });
              try {
                await testUSDAKey(k);
                keyMsg.textContent = k === 'DEMO_KEY' ? 'DEMO_KEY works for now, but runs out fast.' : 'Key works.';
              } catch (e) {
                keyMsg.textContent = e.message;
              }
            },
          },
          'Test key',
        ),
        h('a', { class: 'btn small quiet', href: 'https://fdc.nal.usda.gov/api-key-signup', target: '_blank', rel: 'noopener' }, 'Get a free key'),
      ),
      keyMsg,
    ),

    h('h2', { class: 'section-title' }, 'Your data'),
    h(
      'div',
      { class: 'group' },
      storageBox,
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: 'btn primary', type: 'button', onclick: exportBackup }, icon('download'), 'Back up'),
        h('button', { class: 'btn', type: 'button', onclick: importBackup }, icon('upload'), 'Restore'),
      ),
      h(
        'p',
        { class: 'help' },
        'Back up saves one file with everything: food log, foods, workouts, templates and settings. Keep it in Files or iCloud Drive. Restore replaces what is on this phone with the file’s contents.',
      ),
    ),

    h('h2', { class: 'section-title' }, 'App'),
    h('div', { class: 'group' }, h('div', { class: 'kv-line' }, h('span', null, 'Version'), versionLine)),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn', type: 'button', onclick: checkForUpdate }, 'Check for update')),
    !isStandalone()
      ? h(
          'div',
          { class: 'notice' },
          h(
            'div',
            null,
            h('b', null, 'Install it. '),
            'On iPhone, open this page in Safari, tap Share, then Add to Home Screen. The installed app keeps its own data, separate from Safari.',
          ),
        )
      : null,
    h('button', { class: 'btn block danger', type: 'button', style: { marginTop: '34px' }, onclick: eraseAll }, 'Erase all data'),
  ];
  root.replaceChildren(...parts.filter(Boolean));
}

const fmtRest = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

async function fillStorage(box) {
  const lines = [];
  let persisted = null, usage = null;
  try {
    if (navigator.storage && navigator.storage.persisted) persisted = await navigator.storage.persisted();
    if (!persisted) persisted = (await requestPersistence()) || persisted;
    if (navigator.storage && navigator.storage.estimate) usage = (await navigator.storage.estimate()).usage;
  } catch {}
  lines.push(
    h(
      'div',
      { class: 'kv-line' },
      h('span', null, 'Storage'),
      h('span', null, persisted === true ? 'Persistent' : persisted === false ? 'Best effort' : 'Unknown'),
    ),
  );
  if (usage != null) lines.push(h('div', { class: 'kv-line' }, h('span', null, 'Space used'), h('span', null, fmtBytes(usage))));
  lines.push(
    h(
      'div',
      { class: 'kv-line' },
      h('span', null, 'Last backup'),
      h('span', null, settings.lastBackupAt ? fmtDay(settings.lastBackupAt, true) : 'Never'),
    ),
  );
  const note =
    persisted === true
      ? 'The browser has agreed not to clear this data to free up space.'
      : 'iOS keeps an installed app’s data while you use it, but deleting the app from the Home Screen deletes its data, and the system may clear it if the phone runs very low on space. Back up now and then.';
  lines.push(h('p', { class: 'help' }, note));
  box.replaceChildren(...lines);
}

function fmtBytes(b) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}

// ---------- Backup ----------

export async function exportBackup() {
  const data = await db.exportAll();
  const json = JSON.stringify(data, null, 1);
  const name = `plates-backup-${dateKey()}.json`;
  const blob = new Blob([json], { type: 'application/json' });
  const file = typeof File === 'function' ? new File([blob], name, { type: 'application/json' }) : null;
  const c = db.counts(data);
  const canShare = !!(file && navigator.canShare && navigator.canShare({ files: [file] }));
  const markDone = async () => {
    await saveSettings({ lastBackupAt: Date.now() });
    render();
  };
  openSheet({
    title: 'Backup ready',
    left: 'Close',
    body: (b, api) => {
      b.append(
        h(
          'p',
          { class: 'sheet-text' },
          `${c.entries} food entries, ${c.foods} foods, ${c.workouts} workouts and ${c.templates} templates, ${fmtBytes(blob.size)}.`,
        ),
      );
      if (canShare) {
        b.append(
          h(
            'button',
            {
              class: 'btn block primary',
              type: 'button',
              onclick: async () => {
                try {
                  await navigator.share({ files: [file], title: name });
                  await markDone();
                  api.close('ok');
                  toast('Backup saved');
                } catch (e) {
                  if (e.name !== 'AbortError') toast(`Couldn't share the file: ${e.message}`);
                }
              },
            },
            icon('download'),
            'Save to Files…',
          ),
          h('div', { style: { height: '10px' } }),
        );
      }
      b.append(
        h(
          'button',
          {
            class: 'btn block' + (canShare ? '' : ' primary'),
            type: 'button',
            onclick: async () => {
              const url = URL.createObjectURL(blob);
              const a = h('a', { href: url, download: name, style: { display: 'none' } });
              document.body.append(a);
              a.click();
              a.remove();
              setTimeout(() => URL.revokeObjectURL(url), 60000);
              await markDone();
              api.close('ok');
              toast('Backup downloaded');
            },
          },
          'Download file',
        ),
        h('p', { class: 'help' }, 'On iPhone, “Save to Files…” lets you pick iCloud Drive or On My iPhone.'),
      );
    },
  });
}

function importBackup() {
  const input = h('input', { type: 'file', accept: '.json,application/json,text/plain', style: { display: 'none' } });
  document.body.append(input);
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    input.remove();
    if (!file) return;
    let data;
    try {
      data = JSON.parse(await file.text());
      db.validateBackup(data);
    } catch (e) {
      openSheet({ title: 'Can’t restore that file', left: 'Close', body: h('p', { class: 'sheet-text' }, e instanceof SyntaxError ? 'That file isn’t a backup: it isn’t valid JSON.' : e.message) });
      return;
    }
    const c = db.counts(data);
    const when = data.exportedAt ? new Date(data.exportedAt).toLocaleString() : 'an unknown date';
    const ok = await confirmSheet({
      title: 'Restore this backup?',
      message: `From ${when}: ${c.entries} food entries, ${c.foods} foods, ${c.workouts} workouts, ${c.templates} templates. Everything currently on this phone will be replaced. Back up first if you want to keep it.`,
      confirm: 'Replace my data',
      danger: true,
    });
    if (!ok) return;
    try {
      await db.importAll(data);
    } catch (e) {
      openSheet({ title: 'Restore failed', left: 'Close', body: h('p', { class: 'sheet-text' }, `Nothing was changed. ${e.message || ''}`) });
      return;
    }
    sessionStorage.setItem('plates-toast', 'Backup restored');
    location.reload();
  });
  input.click();
}

async function eraseAll() {
  const ok = await confirmSheet({
    title: 'Erase all data?',
    message: 'Your food log, foods, workouts, templates and settings will be deleted from this phone. This can’t be undone unless you have a backup.',
    confirm: 'Erase everything',
    danger: true,
  });
  if (!ok) return;
  await db.wipeAll();
  sessionStorage.setItem('plates-toast', 'All data erased');
  location.reload();
}
