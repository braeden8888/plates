// Shared app state: settings (cached from IndexedDB), first-run seed data and
// a tiny change-notification bus so tabs refresh when data they show changes.
import * as db from './db.js';

export const DEFAULT_SETTINGS = {
  targets: { kcal: 2400, protein: 165, carbs: 285, fat: 67 },
  unit: 'lb',
  bodyweight: null,
  restSec: 120,
  restSound: true,
  keepAwake: true,
  usdaKey: '',
  lastBackupAt: null,
  backupNagAt: null,
};

export let settings = structuredClone(DEFAULT_SETTINGS);

export async function loadSettings() {
  const saved = await db.kvGet('settings', null);
  settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    ...(saved || {}),
    targets: { ...DEFAULT_SETTINGS.targets, ...((saved && saved.targets) || {}) },
  };
  return settings;
}

export async function saveSettings(patch) {
  settings = { ...settings, ...patch, targets: { ...settings.targets, ...(patch.targets || {}) } };
  await db.kvSet('settings', settings);
  emit('settings');
  return settings;
}

// ---------- change bus ----------
const listeners = new Set();
export function on(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function emit(what) {
  for (const fn of listeners) {
    try {
      fn(what);
    } catch (e) {
      console.error(e);
    }
  }
}

// ---------- first run ----------
export const MEALS = [
  { id: 'breakfast', label: 'Breakfast' },
  { id: 'lunch', label: 'Lunch' },
  { id: 'dinner', label: 'Dinner' },
  { id: 'preworkout', label: 'Pre-workout' },
  { id: 'snacks', label: 'Snacks' },
];
export const mealLabel = (id) => (MEALS.find((m) => m.id === id) || MEALS[4]).label;

export function mealForNow(d = new Date()) {
  const t = d.getHours() + d.getMinutes() / 60;
  if (t < 10.5) return 'breakfast';
  if (t < 15) return 'lunch';
  if (t < 21) return 'dinner';
  return 'snacks';
}

const EX = (id, name, kind) => ({ id, name, kind, custom: false });
export const SEED_EXERCISES = [
  EX('bench-press', 'Bench Press', 'weighted'),
  EX('incline-db-press', 'Incline Dumbbell Press', 'weighted'),
  EX('overhead-press', 'Overhead Press', 'weighted'),
  EX('barbell-row', 'Barbell Row', 'weighted'),
  EX('lat-pulldown', 'Lat Pulldown', 'weighted'),
  EX('cable-row', 'Seated Cable Row', 'weighted'),
  EX('lateral-raise', 'Lateral Raise', 'weighted'),
  EX('db-curl', 'Dumbbell Curl', 'weighted'),
  EX('triceps-pushdown', 'Triceps Pushdown', 'weighted'),
  EX('face-pull', 'Face Pull', 'weighted'),
  EX('pull-up', 'Pull-up', 'bodyweight'),
  EX('chin-up', 'Chin-up', 'bodyweight'),
  EX('dip', 'Dip', 'bodyweight'),
  EX('push-up', 'Push-up', 'bodyweight'),
  EX('back-squat', 'Back Squat', 'weighted'),
  EX('front-squat', 'Front Squat', 'weighted'),
  EX('deadlift', 'Deadlift', 'weighted'),
  EX('romanian-deadlift', 'Romanian Deadlift', 'weighted'),
  EX('leg-press', 'Leg Press', 'weighted'),
  EX('bulgarian-split-squat', 'Bulgarian Split Squat', 'weighted'),
  EX('hip-thrust', 'Hip Thrust', 'weighted'),
  EX('leg-curl', 'Leg Curl', 'weighted'),
  EX('leg-extension', 'Leg Extension', 'weighted'),
  EX('calf-raise', 'Standing Calf Raise', 'weighted'),
  EX('hanging-leg-raise', 'Hanging Leg Raise', 'bodyweight'),
];

export const SEED_TEMPLATES = [
  {
    id: 'tpl-upper',
    name: 'Upper',
    order: 0,
    items: [
      { exerciseId: 'bench-press', sets: 3 },
      { exerciseId: 'pull-up', sets: 3 },
      { exerciseId: 'overhead-press', sets: 3 },
      { exerciseId: 'barbell-row', sets: 3 },
      { exerciseId: 'dip', sets: 3 },
      { exerciseId: 'db-curl', sets: 2 },
      { exerciseId: 'triceps-pushdown', sets: 2 },
    ],
  },
  {
    id: 'tpl-lower',
    name: 'Lower',
    order: 1,
    items: [
      { exerciseId: 'back-squat', sets: 3 },
      { exerciseId: 'romanian-deadlift', sets: 3 },
      { exerciseId: 'leg-press', sets: 3 },
      { exerciseId: 'leg-curl', sets: 3 },
      { exerciseId: 'calf-raise', sets: 3 },
      { exerciseId: 'hanging-leg-raise', sets: 2 },
    ],
  },
];

export async function seedIfNeeded() {
  if (await db.kvGet('seeded', false)) return false;
  const now = Date.now();
  await db.batch([
    ...SEED_EXERCISES.map((e) => ({ store: 'exercises', put: { ...e, createdAt: now } })),
    ...SEED_TEMPLATES.map((t) => ({ store: 'templates', put: { ...t, createdAt: now } })),
    { store: 'kv', put: { key: 'settings', value: structuredClone(DEFAULT_SETTINGS) } },
    { store: 'kv', put: { key: 'seeded', value: 1 } },
  ]);
  return true;
}

// Ask the browser not to evict our storage under pressure. Safari decides on
// its own (home screen apps are favoured) and never shows a prompt.
let persistAsked = false;
export async function requestPersistence() {
  try {
    if (!navigator.storage || !navigator.storage.persist) return null;
    if (await navigator.storage.persisted()) return true;
    if (persistAsked) return false;
    persistAsked = true;
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}
