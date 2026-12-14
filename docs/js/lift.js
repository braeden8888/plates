// Pure lifting maths: estimated 1RM, per-session metrics, last-session lookup
// and set formatting. No DOM, no storage, so it is tested in Node.

export const KG_PER_LB = 0.45359237;

export function convert(w, from, to) {
  if (w == null || from === to) return w;
  return from === 'kg' ? w / KG_PER_LB : w * KG_PER_LB;
}

// Round for display: whole numbers stay whole, otherwise to 0.5 or 0.1.
export function roundW(w) {
  if (w == null) return null;
  const r = Math.round(w * 10) / 10;
  return Math.abs(r - Math.round(r)) < 0.05 ? Math.round(r) : r;
}

// Epley. Reps above 12 make any formula unreliable, so cap the estimate there.
export function e1rm(load, reps) {
  if (load == null || !(reps > 0) || load <= 0) return null;
  if (reps === 1) return load;
  return load * (1 + Math.min(reps, 12) / 30);
}

// The load a set moved, in the workout's unit. Bodyweight movements count
// bodyweight plus added weight (negative = assisted) when bodyweight is known.
export function setLoad(set, kind, bodyweight) {
  if (kind === 'bodyweight') return bodyweight > 0 ? bodyweight + (set.w || 0) : null;
  return set.w == null ? null : set.w;
}

export function completedSets(ex) {
  return (ex.sets || []).filter((s) => s.done && s.r > 0);
}

// Metrics for one exercise in one workout. Weights are converted to `unit`.
export function sessionMetrics(ex, { unit, fromUnit, bodyweight }) {
  const sets = completedSets(ex).map((s) => ({ ...s, w: s.w == null ? null : convert(s.w, fromUnit, unit) }));
  if (!sets.length) return null;
  const kind = ex.kind;
  let topW = null, topReps = 0, maxReps = 0, totalReps = 0, volume = 0, best = null;
  for (const s of sets) {
    totalReps += s.r;
    maxReps = Math.max(maxReps, s.r);
    const w = s.w || 0;
    if (topW === null || w > topW || (w === topW && s.r > topReps)) {
      topW = w;
      topReps = s.r;
    }
    const load = setLoad(s, kind, bodyweight);
    if (kind === 'bodyweight') volume += load != null ? load * s.r : s.r;
    else volume += w * s.r;
    const est = e1rm(load, s.r);
    if (est != null && (best == null || est > best)) best = est;
  }
  return { topW, topReps, maxReps, totalReps, volume, e1rm: best, setCount: sets.length };
}

// workouts: finished workouts in any order. Returns per-session points for one
// exercise, oldest first.
export function exerciseHistory(workouts, exerciseId, { unit, bodyweight }) {
  const out = [];
  for (const w of workouts) {
    if (!w.finishedAt) continue;
    for (const ex of w.exercises || []) {
      if (ex.exerciseId !== exerciseId) continue;
      const bw = w.bodyweight > 0 ? convert(w.bodyweight, w.unit || unit, unit) : bodyweight;
      const m = sessionMetrics(ex, { unit, fromUnit: w.unit || unit, bodyweight: bw });
      if (m) out.push({ workoutId: w.id, at: w.startedAt, kind: ex.kind, sets: completedSets(ex), fromUnit: w.unit || unit, ...m });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// Most recent finished session of this exercise before `beforeTs`.
export function lastSession(workouts, exerciseId, beforeTs = Infinity, excludeId = null) {
  let found = null;
  for (const w of workouts) {
    if (!w.finishedAt || w.id === excludeId || w.startedAt >= beforeTs) continue;
    const ex = (w.exercises || []).find((e) => e.exerciseId === exerciseId && completedSets(e).length);
    if (ex && (!found || w.startedAt > found.at)) found = { at: w.startedAt, unit: w.unit, sets: completedSets(ex), kind: ex.kind };
  }
  return found;
}

export function fmtW(w) {
  const r = roundW(w);
  return r == null ? '' : String(r);
}

// "185 × 8", "BW × 10", "BW+45 × 6", "BW−20 × 8"
export function fmtSet(set, kind) {
  const reps = set.r == null ? '–' : set.r;
  if (kind === 'bodyweight') {
    const w = roundW(set.w || 0);
    if (!w) return `BW × ${reps}`;
    return `BW${w > 0 ? '+' : '−'}${Math.abs(w)} × ${reps}`;
  }
  return `${set.w == null ? '–' : fmtW(set.w)} × ${reps}`;
}

// Did this set beat the matching set from last time?
export function beats(set, prev, kind) {
  if (!prev || !(set.r > 0)) return false;
  const w = set.w || 0, pw = prev.w || 0;
  if (kind === 'bodyweight' && !w && !pw) return set.r > prev.r;
  return w > pw || (w === pw && set.r > prev.r);
}

export function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}
