// Entry point: opens the database, mounts the four tabs, routes between them,
// and handles service-worker updates.
import * as db from './db.js';
import { loadSettings, seedIfNeeded, requestPersistence, emit } from './state.js';
import { h, toast, topSheet } from './ui.js';
import * as Food from './food.js';
import * as Train from './workout.js';
import * as Progress from './progress.js';
import * as Settings from './settings.js';
import * as Timer from './timer.js';

const TABS = { food: Food, train: Train, progress: Progress, settings: Settings };
let currentTab = null;

export const isStandalone = () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;

async function boot() {
  trackViewport();
  try {
    await db.openDB();
    await seedIfNeeded();
    await loadSettings();
  } catch (e) {
    return fatal(e);
  }
  // Route first, so only the visible tab draws before anything else happens.
  const tab = tabFromHash();
  for (const name of Object.keys(TABS)) document.getElementById('screen-' + name).hidden = name !== tab;
  for (const [name, mod] of Object.entries(TABS)) mod.mount(document.getElementById('screen-' + name));
  await Timer.init(document.getElementById('restdock'));
  window.addEventListener('hashchange', route);
  document.getElementById('tabbar').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-tab]');
    if (a && a.dataset.tab === currentTab) {
      // Tapping the current tab scrolls it back to the top, like iOS.
      document.getElementById('screen-' + currentTab).scrollTo({ top: 0, behavior: 'smooth' });
    }
  });
  route();
  const msg = sessionStorage.getItem('plates-toast');
  if (msg) {
    sessionStorage.removeItem('plates-toast');
    toast(msg);
  }
  registerSW();
  requestPersistence();
  document.documentElement.classList.add('ready');
}

function tabFromHash() {
  const t = (location.hash || '').replace('#', '');
  return TABS[t] ? t : 'food';
}

function route() {
  const tab = tabFromHash();
  if (tab === currentTab) return;
  currentTab = tab;
  for (const name of Object.keys(TABS)) {
    document.getElementById('screen-' + name).hidden = name !== tab;
    const link = document.querySelector(`#tabbar a[data-tab="${name}"]`);
    if (name === tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  TABS[tab].show && TABS[tab].show();
}

// Keep sheets glued to the visible area when the iOS keyboard opens, and undo
// the stray page scroll iOS leaves behind when it closes.
function trackViewport() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  if (vv) {
    const apply = () => {
      root.style.setProperty('--vv-h', `${vv.height}px`);
      root.style.setProperty('--vv-top', `${vv.offsetTop}px`);
    };
    vv.addEventListener('resize', apply);
    vv.addEventListener('scroll', apply);
    apply();
  }
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) {
        if (window.scrollY) window.scrollTo(0, 0);
      }
    }, 50);
  });
}

function fatal(e) {
  console.error(e);
  document.getElementById('screen-food').replaceChildren(
    h(
      'div',
      { class: 'notice warn', style: { marginTop: '40px' } },
      h(
        'div',
        null,
        h('b', null, 'The app couldn’t open its storage. '),
        'Private Browsing blocks storage on some browsers. Close other tabs of this app and reopen it. ',
        `(${e && e.message ? e.message : e})`,
      ),
    ),
  );
}

window.addEventListener('unhandledrejection', (e) => {
  console.error(e.reason);
  toast(`Something went wrong: ${(e.reason && e.reason.message) || e.reason}`);
});

// ---------- Service worker & updates ----------
let registration = null;
let updating = false;

async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  // A page that started without a controller is on its very first install:
  // nothing to update from, whatever the worker states look like meanwhile.
  const hadController = !!navigator.serviceWorker.controller;
  try {
    registration = await navigator.serviceWorker.register('./sw.js', { scope: './' });
  } catch (e) {
    console.warn('Service worker registration failed', e);
  }
  // Some browsers (private modes, embedded views) refuse service workers;
  // the app still works, just without offline support.
  if (!registration) return;
  const reg = registration;
  const offer = () => {
    const w = reg.waiting;
    if (w && reg.active && hadController && w !== navigator.serviceWorker.controller) showUpdateBanner(w);
  };
  offer();
  reg.addEventListener('updatefound', () => {
    const sw = reg.installing;
    if (sw) sw.addEventListener('statechange', () => sw.state === 'installed' && offer());
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Only reload when the user asked for the update, not on first install.
    if (updating) location.reload();
  });
  // Home screen apps on iOS resume without reloading, so check on resume.
  let lastCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > 10 * 60 * 1000) {
      lastCheck = Date.now();
      reg.update().catch(() => {});
    }
  });
}

function showUpdateBanner(worker) {
  const banner = document.getElementById('banner');
  banner.replaceChildren(
    h('span', null, 'A new version is ready.'),
    h('button', { class: 'btn small quiet', type: 'button', onclick: () => (banner.hidden = true) }, 'Later'),
    h('button', { class: 'btn small primary', type: 'button', onclick: () => applyUpdate(worker) }, 'Update'),
  );
  banner.hidden = false;
}

async function applyUpdate(worker) {
  updating = true;
  // Make sure the last keystrokes in a workout are on disk before reloading.
  await Train.flushPending().catch(() => {});
  worker.postMessage({ type: 'SKIP_WAITING' });
  // If the new worker is already active elsewhere, controllerchange may not
  // fire; reload anyway shortly after.
  setTimeout(() => location.reload(), 3000);
}

export async function checkForUpdate() {
  if (!registration) return toast(navigator.serviceWorker ? 'Offline support isn’t running yet.' : 'This browser can’t install updates in the background.');
  try {
    await registration.update();
  } catch {
    return toast('Couldn’t check for an update. Are you online?');
  }
  const sw = registration.installing || registration.waiting;
  if (!sw) return toast('You’re on the latest version.');
  if (registration.waiting) return showUpdateBanner(registration.waiting);
  toast('Downloading the update…');
  sw.addEventListener('statechange', () => sw.state === 'installed' && registration.waiting && showUpdateBanner(registration.waiting));
}

export function appVersion() {
  const ctl = navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!ctl) return Promise.resolve(null);
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 1500);
    ch.port1.onmessage = (e) => {
      clearTimeout(t);
      resolve(e.data && e.data.version);
    };
    ctl.postMessage({ type: 'GET_VERSION' }, [ch.port2]);
  });
}

// Close the top sheet with the Escape key (keyboards, desktop testing).
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const s = topSheet();
    if (s) s.close('escape');
  }
});

boot();
// For the test harness and debugging in the console.
window.__plates = { db, emit };
