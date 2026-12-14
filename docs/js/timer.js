// Rest timer and screen wake lock.
//
// The timer never counts ticks. It stores the moment rest ends (endsAt) in
// IndexedDB and every redraw computes endsAt - now, so locking the phone,
// switching apps, or iOS freezing/killing the page cannot make it drift:
// when you come back it shows the right time instantly.
import * as db from './db.js';
import { settings, on } from './state.js';
import { h, haptic } from './ui.js';
import { fmtDuration } from './lift.js';

let dock = null;
let state = null; // { endsAt, duration, startedAt }
let loop = null;
let alerted = null; // endsAt we already alerted for
const OVERTIME_HIDE_MS = 10 * 60 * 1000;

export async function init(el) {
  dock = el;
  state = await db.kvGet('restTimer', null);
  if (state) alerted = state.endsAt <= Date.now() ? state.endsAt : null;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') tick();
    applyWake();
  });
  on(async (what) => {
    if (what === 'import') {
      state = await db.kvGet('restTimer', null);
      alerted = state ? state.endsAt : null;
      render();
    }
  });
  render();
}

export const running = () => !!state;

// Call from a tap handler: it also unlocks audio on iOS for the end-of-rest beep.
export async function start(sec) {
  primeAudio();
  const now = Date.now();
  state = { endsAt: now + sec * 1000, duration: sec, startedAt: now };
  alerted = null;
  render();
  await db.kvSet('restTimer', state);
}

export async function adjust(deltaSec) {
  if (!state) return;
  const now = Date.now();
  const base = Math.max(state.endsAt, now);
  state = { ...state, endsAt: Math.max(now, (state.endsAt > now ? state.endsAt : base) + deltaSec * 1000) };
  state.duration = Math.max(1, Math.round((state.endsAt - state.startedAt) / 1000));
  if (state.endsAt > now) alerted = null;
  render();
  await db.kvSet('restTimer', state);
}

export async function stop() {
  state = null;
  render();
  await db.kvDel('restTimer');
}

function render() {
  if (!dock) return;
  if (!state) {
    dock.hidden = true;
    dock.replaceChildren();
    clearInterval(loop);
    loop = null;
    return;
  }
  dock.hidden = false;
  if (!dock.firstChild) {
    dock.append(
      h('div', { class: 'rest-progress' }),
      h('div', { class: 'rest-info' }, h('div', { class: 'rest-label' }, 'Rest'), h('div', { class: 'rest-time', role: 'timer', 'aria-live': 'off' }, '')),
      h('button', { class: 'btn', type: 'button', dataset: { act: 'minus' }, onclick: () => adjust(-15), 'aria-label': 'Fifteen seconds less' }, '−15'),
      h('button', { class: 'btn', type: 'button', dataset: { act: 'plus' }, onclick: () => adjust(15), 'aria-label': 'Fifteen seconds more' }, '+15'),
      h('button', { class: 'btn', type: 'button', dataset: { act: 'skip' }, onclick: () => stop() }, 'Skip'),
    );
  }
  if (!loop) loop = setInterval(tick, 250);
  tick();
}

function tick() {
  if (!state || !dock) return;
  const now = Date.now();
  const remaining = state.endsAt - now;
  const time = dock.querySelector('.rest-time');
  const label = dock.querySelector('.rest-label');
  const bar = dock.querySelector('.rest-progress');
  const done = remaining <= 0;
  dock.classList.toggle('done', done);
  if (!done) {
    time.textContent = fmtDuration(Math.ceil(remaining / 1000) * 1000);
    label.textContent = 'Rest';
    bar.style.width = `${Math.min(100, (1 - remaining / (state.duration * 1000)) * 100)}%`;
    dock.querySelector('[data-act=skip]').textContent = 'Skip';
    dock.querySelector('[data-act=minus]').hidden = false;
  } else {
    time.textContent = '+' + fmtDuration(-remaining);
    label.textContent = 'Rest over';
    bar.style.width = '100%';
    dock.querySelector('[data-act=skip]').textContent = 'Dismiss';
    dock.querySelector('[data-act=minus]').hidden = true;
    if (alerted !== state.endsAt) {
      alerted = state.endsAt;
      // Only make noise if we were on screen when it ended, not minutes later.
      if (-remaining < 3000 && document.visibilityState === 'visible') alertEnd();
    }
    if (-remaining > OVERTIME_HIDE_MS) stop();
  }
}

// ---------- Sound ----------
let audioCtx = null;
function primeAudio() {
  if (!settings.restSound) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) {
      // 'ambient' mixes the beep into whatever music is playing instead of
      // stopping it. It follows the ring/silent switch.
      if (navigator.audioSession) navigator.audioSession.type = 'ambient';
      audioCtx = new AC();
    }
    if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
  } catch {}
}

function alertEnd() {
  haptic();
  if (!settings.restSound || !audioCtx) return;
  try {
    if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
    const t0 = audioCtx.currentTime + 0.02;
    for (let i = 0; i < 3; i++) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = i === 2 ? 1175 : 880;
      const t = t0 + i * 0.22;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.5, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t);
      osc.stop(t + 0.18);
    }
  } catch {}
}

// ---------- Keep the screen on during a workout ----------
let wakeWanted = false;
let sentinel = null;

export function keepAwake(want) {
  wakeWanted = want;
  applyWake();
}

async function applyWake() {
  if (!('wakeLock' in navigator)) return;
  const want = wakeWanted && settings.keepAwake && document.visibilityState === 'visible';
  if (want && !sentinel) {
    try {
      sentinel = await navigator.wakeLock.request('screen');
      sentinel.addEventListener('release', () => {
        sentinel = null;
      });
    } catch {
      sentinel = null;
    }
  } else if (!want && sentinel) {
    const s = sentinel;
    sentinel = null;
    try {
      await s.release();
    } catch {}
  }
}

export const wakeLockSupported = () => 'wakeLock' in navigator;
