// Small DOM toolkit: element builder, icons, bottom sheets, toasts, dates.

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------- Icons (24px, stroked) ----------
const ICONS = {
  plate: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/>',
  dumbbell: '<path d="M6.5 7v10M17.5 7v10M3.5 9.5v5M20.5 9.5v5M6.5 12h11"/>',
  chart: '<path d="M4 19.5h16M5 15l4.5-4.5 3 3L19 7"/>',
  sliders: '<path d="M4 7h9M17 7h3M15 5v4M4 17h3M11 17h9M9 15v4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  scan: '<path d="M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M8 9v6M11 9v6M14 9v6M16.5 9v6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  star: '<path d="M12 4.2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 9.9l5.4-.8z"/>',
  back: '<path d="M15 5.5L8.5 12l6.5 6.5"/>',
  next: '<path d="M9 5.5l6.5 6.5L9 18.5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  more: '<circle cx="6" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18" cy="12" r="1.3" fill="currentColor"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>',
  camera: '<path d="M4 8h3.2l1.8-2.2h6L16.8 8H20v11H4z"/><circle cx="12" cy="13.2" r="3.3"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4.3l2.8 1.8"/>',
  up: '<path d="M12 18.5v-13M6.5 11L12 5.5l5.5 5.5"/>',
  edit: '<path d="M5 19h3.5L18 9.5 14.5 6 5 15.5zM13 7.5l3.5 3.5"/>',
  torch: '<path d="M8 3h8v4l-2 3v11h-4V10L8 7z"/><path d="M12 13v2"/>',
  keypad: '<rect x="4" y="6" width="16" height="12" rx="2"/><path d="M8 10h0M12 10h0M16 10h0M8 14h8"/>',
  download: '<path d="M12 4.5v11M7 11l5 5 5-5M5 19.5h14"/>',
  upload: '<path d="M12 16V5M7 9.5l5-5 5 5M5 19.5h14"/>',
};

export function icon(name, cls = '') {
  const span = document.createElement('span');
  span.className = 'icon ' + cls;
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  return span;
}

// ---------- Bottom sheets ----------
// Sheets live in a layer sized to the *visual* viewport, so when the iOS
// keyboard opens the sheet sits on top of it instead of underneath it.
const layer = () => document.getElementById('sheets');
const stack = [];

export function openSheet({ title, body, left = 'Cancel', right, onRight, onClose, tall = false, className = '' }) {
  const backdrop = h('div', { class: 'sheet-backdrop' });
  const rightBtn = right
    ? h('button', { class: 'sheet-action primary', type: 'button' }, right)
    : h('span', { class: 'sheet-action spacer' });
  const leftBtn = h('button', { class: 'sheet-action', type: 'button' }, left);
  const titleEl = h('h2', { class: 'sheet-title' }, title || '');
  const bodyEl = h('div', { class: 'sheet-body' });
  const panel = h(
    'section',
    { class: `sheet ${tall ? 'tall' : ''} ${className}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Sheet' },
    h('div', { class: 'sheet-grabber' }),
    h('header', { class: 'sheet-head' }, leftBtn, titleEl, rightBtn),
    bodyEl,
  );
  const wrap = h('div', { class: 'sheet-wrap' }, backdrop, panel);
  layer().append(wrap);
  document.body.classList.add('sheet-open');
  const api = {
    el: panel,
    body: bodyEl,
    titleEl,
    rightBtn,
    closed: false,
    setTitle(t) {
      titleEl.textContent = t;
    },
    setRight(label, disabled = false) {
      if (rightBtn.tagName === 'BUTTON') {
        rightBtn.textContent = label;
        rightBtn.disabled = disabled;
      }
    },
    close(reason) {
      if (api.closed) return;
      api.closed = true;
      const i = stack.indexOf(api);
      if (i >= 0) stack.splice(i, 1);
      wrap.classList.remove('open');
      document.activeElement && document.activeElement.blur && panel.contains(document.activeElement) && document.activeElement.blur();
      setTimeout(() => wrap.remove(), 260);
      if (!stack.length) document.body.classList.remove('sheet-open');
      onClose && onClose(reason);
    },
  };
  leftBtn.addEventListener('click', () => api.close('cancel'));
  backdrop.addEventListener('click', () => api.close('cancel'));
  if (right && onRight) rightBtn.addEventListener('click', () => onRight(api));
  if (typeof body === 'function') body(bodyEl, api);
  else if (body) append(bodyEl, [body]);
  stack.push(api);
  requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add('open')));
  return api;
}

export const topSheet = () => stack[stack.length - 1];
export function closeAllSheets() {
  [...stack].reverse().forEach((s) => s.close('dismiss'));
}

export function confirmSheet({ title, message, confirm = 'OK', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    openSheet({
      title,
      left: 'Cancel',
      body: (b, api) => {
        b.append(
          h('p', { class: 'sheet-text' }, message),
          h(
            'button',
            {
              class: `btn block ${danger ? 'danger' : 'primary'}`,
              type: 'button',
              onclick: () => {
                done = true;
                api.close('ok');
                resolve(true);
              },
            },
            confirm,
          ),
        );
      },
      onClose: () => !done && resolve(false),
    });
  });
}

export function promptSheet({ title, label, value = '', placeholder = '', save = 'Save', inputmode }) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input', { class: 'field-input', type: 'text', value, placeholder, inputmode, autocomplete: 'off', enterkeyhint: 'done' });
    const s = openSheet({
      title,
      right: save,
      onRight: (api) => {
        result = input.value.trim();
        api.close('ok');
      },
      body: h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), input),
      onClose: () => resolve(result),
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        result = input.value.trim();
        s.close('ok');
      }
    });
    setTimeout(() => input.focus(), 50);
  });
}

// ---------- Toasts ----------
let toastTimer = null;
export function toast(message, { action, onAction, duration = 3200 } = {}) {
  const host = document.getElementById('toasts');
  host.innerHTML = '';
  const t = h('div', { class: 'toast', role: 'status' }, h('span', null, message));
  if (action) {
    t.append(
      h(
        'button',
        {
          class: 'toast-action',
          type: 'button',
          onclick: () => {
            t.remove();
            onAction && onAction();
          },
        },
        action,
      ),
    );
  }
  host.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 250);
  }, duration);
}

// ---------- Haptics ----------
// iOS 18+ gives a tap of haptic feedback when a switch-style checkbox toggles;
// elsewhere fall back to the Vibration API where it exists.
let hapticLabel = null;
export function haptic() {
  try {
    if (navigator.vibrate) {
      navigator.vibrate(12);
      return;
    }
    if (!hapticLabel) {
      const input = h('input', { type: 'checkbox', switch: true, tabindex: '-1', 'aria-hidden': 'true' });
      hapticLabel = h('label', { class: 'haptic', 'aria-hidden': 'true' }, input);
      document.body.append(hapticLabel);
    }
    hapticLabel.click();
  } catch {}
}

// ---------- Numbers & dates ----------
const intFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
export const fmtInt = (n) => intFmt.format(Math.round(n || 0));
export function fmtG(n) {
  if (n == null) return '–';
  const a = Math.abs(n);
  if (a > 0 && a < 10 && Math.round(n) !== n) return (Math.round(n * 10) / 10).toString();
  return intFmt.format(Math.round(n));
}

export function dateKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function keyToDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(key, n) {
  const d = keyToDate(key);
  d.setDate(d.getDate() + n);
  return dateKey(d);
}
export function dayLabel(key) {
  const today = dateKey();
  if (key === today) return 'Today';
  if (key === addDays(today, -1)) return 'Yesterday';
  if (key === addDays(today, 1)) return 'Tomorrow';
  return keyToDate(key).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
export function fmtDay(ts, withYear = false) {
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: withYear || !sameYear ? 'numeric' : undefined });
}
export function fmtWeekday(ts) {
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
export function relDays(ts) {
  const d = Math.round((keyToDate(dateKey()) - keyToDate(dateKey(new Date(ts)))) / 86400000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d} days ago`;
  return fmtDay(ts);
}

// Delays fn until calls stop for `ms`. flush() runs a pending call now.
export function debounce(fn, ms) {
  let t = null;
  let last = [];
  const d = (...a) => {
    last = a;
    clearTimeout(t);
    t = setTimeout(() => {
      t = null;
      fn(...last);
    }, ms);
  };
  d.flush = () => {
    if (t === null) return undefined;
    clearTimeout(t);
    t = null;
    return fn(...last);
  };
  d.cancel = () => {
    clearTimeout(t);
    t = null;
  };
  return d;
}

export function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Big numeric field with − / + steppers.
export function stepper({ value, step = 1, min = 0, inputmode = 'decimal', onInput, label }) {
  const input = h('input', {
    class: 'stepper-input',
    type: 'text',
    inputmode,
    value: value ?? '',
    autocomplete: 'off',
    'aria-label': label || 'Amount',
    enterkeyhint: 'done',
  });
  const set = (v) => {
    const n = Math.max(min, Math.round(v * 100) / 100);
    input.value = String(n);
    onInput && onInput(n);
  };
  const cur = () => parseFloat(String(input.value).replace(',', '.')) || 0;
  input.addEventListener('input', () => onInput && onInput(parseFloat(String(input.value).replace(',', '.'))));
  input.addEventListener('focus', () => setTimeout(() => input.select(), 0));
  const el = h(
    'div',
    { class: 'stepper' },
    h('button', { class: 'stepper-btn', type: 'button', 'aria-label': 'Less', onclick: () => set(cur() - step) }, icon('minus')),
    input,
    h('button', { class: 'stepper-btn', type: 'button', 'aria-label': 'More', onclick: () => set(cur() + step) }, icon('plus')),
  );
  return { el, input, set };
}

export function segmented(options, value, onChange, cls = '') {
  const el = h('div', { class: 'segmented ' + cls, role: 'tablist' });
  const render = (v) => {
    el.innerHTML = '';
    for (const o of options) {
      el.append(
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            'aria-selected': String(o.value === v),
            class: o.value === v ? 'on' : '',
            onclick: () => {
              render(o.value);
              onChange(o.value);
            },
          },
          o.label,
        ),
      );
    }
  };
  render(value);
  return el;
}

export function toggle(checked, onChange, label) {
  const input = h('input', { type: 'checkbox', switch: true, class: 'toggle-input', checked, 'aria-label': label });
  input.addEventListener('change', () => onChange(input.checked));
  return input;
}
