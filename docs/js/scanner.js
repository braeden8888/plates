// Barcode scanner.
//
// iOS Safari has no BarcodeDetector, so the app ships zxing-cpp compiled to
// WebAssembly (vendor/) and decodes camera frames itself; it is cached by the
// service worker, so scanning works offline. Where the browser does have a
// native BarcodeDetector (Chrome on Android) that is used instead.
//
// Three ways in, best first:
//   1. Live camera (getUserMedia; works in Safari and in home screen apps
//      since iOS 13.4).
//   2. "Take photo": the system camera via <input capture>, which has the
//      phone's own autofocus and needs no camera permission for the page.
//   3. Typing the number printed under the barcode.
import { h, icon } from './ui.js';

const NATIVE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
const ZX_FORMATS = ['EAN13', 'EAN8', 'UPCA', 'UPCE'];

let zxingPromise = null;
function loadZXing() {
  if (zxingPromise) return zxingPromise;
  zxingPromise = new Promise((resolve, reject) => {
    if (window.ZXingWASM) return resolve(window.ZXingWASM);
    const s = document.createElement('script');
    s.src = new URL('../vendor/zxing-reader.js', import.meta.url).href;
    s.onload = () => (window.ZXingWASM ? resolve(window.ZXingWASM) : reject(new Error('Barcode reader did not load.')));
    s.onerror = () => reject(new Error('Barcode reader did not load.'));
    document.head.append(s);
  })
    .then(async (Z) => {
      await Z.prepareZXingModule({
        overrides: {
          locateFile: (path, prefix) => (path.endsWith('.wasm') ? new URL('../vendor/' + path, import.meta.url).href : prefix + path),
        },
        fireImmediately: true,
      });
      return Z;
    })
    .catch((e) => {
      zxingPromise = null;
      throw e;
    });
  return zxingPromise;
}

let decoderPromise = null;
// Returns async (ImageData) => string | null
export function getDecoder() {
  if (decoderPromise) return decoderPromise;
  decoderPromise = (async () => {
    if ('BarcodeDetector' in window) {
      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const formats = NATIVE_FORMATS.filter((f) => supported.includes(f));
        if (formats.length) {
          const det = new window.BarcodeDetector({ formats });
          return async (img) => {
            const r = await det.detect(img);
            return r && r[0] ? r[0].rawValue : null;
          };
        }
      } catch {}
    }
    const Z = await loadZXing();
    return async (img) => {
      const r = await Z.readBarcodes(img, { formats: ZX_FORMATS, tryHarder: true, maxNumberOfSymbols: 1 });
      const hit = r.find((x) => x.isValid && x.text);
      return hit ? hit.text : null;
    };
  })().catch((e) => {
    decoderPromise = null;
    throw e;
  });
  return decoderPromise;
}

const plausible = (code) => /^\d{8,14}$/.test(code || '');

async function imageDataFromFile(file, maxSide = 2000) {
  let src, w, hgt, cleanup = () => {};
  if (window.createImageBitmap) {
    src = await createImageBitmap(file);
    w = src.width;
    hgt = src.height;
    cleanup = () => src.close && src.close();
  } else {
    const url = URL.createObjectURL(file);
    src = await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('Could not open that photo.'));
      im.src = url;
    });
    w = src.naturalWidth;
    hgt = src.naturalHeight;
    cleanup = () => URL.revokeObjectURL(url);
  }
  const scale = Math.min(1, maxSide / Math.max(w, hgt));
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale);
  c.height = Math.round(hgt * scale);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, c.width, c.height);
  cleanup();
  return ctx.getImageData(0, 0, c.width, c.height);
}

export async function decodeFile(file) {
  const decode = await getDecoder();
  const img = await imageDataFromFile(file);
  const code = await decode(img);
  return plausible(code) ? code : null;
}

// Opens the full-screen scanner. Resolves with the barcode digits, or null if
// the user closes it.
export function openScanner() {
  return new Promise((resolve) => {
    let stream = null, running = false, finished = false, torchOn = false, track = null;
    const video = h('video', { playsinline: true, muted: true, autoplay: true });
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.muted = true;
    const frame = h('div', { class: 'scan-frame' });
    const status = h('p', { class: 'scan-status' }, 'Starting camera…');
    const torchBtn = h('button', { class: 'scan-btn', type: 'button', hidden: true, 'aria-label': 'Flashlight', onclick: toggleTorch }, icon('torch'));
    const fileInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
    const manualInput = h('input', {
      class: 'field-input',
      type: 'text',
      inputmode: 'numeric',
      pattern: '[0-9]*',
      placeholder: 'Barcode number',
      autocomplete: 'off',
      enterkeyhint: 'search',
      'aria-label': 'Barcode number',
    });
    const manualForm = h(
      'form',
      { class: 'scan-actions', hidden: true, onsubmit: (e) => (e.preventDefault(), submitManual()) },
      manualInput,
      h('button', { class: 'btn primary', type: 'submit', style: { flex: '0 0 auto' } }, 'Look up'),
    );
    const overlay = h(
      'div',
      { class: 'scanner', role: 'dialog', 'aria-label': 'Scan barcode' },
      video,
      frame,
      h(
        'div',
        { class: 'scan-top' },
        h('button', { class: 'scan-btn', type: 'button', 'aria-label': 'Close scanner', onclick: () => finish(null) }, icon('close')),
        h('div', { class: 'scan-title' }, 'Scan barcode'),
        torchBtn,
      ),
      h(
        'div',
        { class: 'scan-bottom' },
        status,
        manualForm,
        h(
          'div',
          { class: 'scan-actions' },
          h('button', { class: 'btn', type: 'button', onclick: () => fileInput.click() }, icon('camera'), 'Take photo'),
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onclick: () => {
                manualForm.hidden = false;
                manualInput.focus();
              },
            },
            icon('keypad'),
            'Type number',
          ),
        ),
        fileInput,
      ),
    );
    document.body.append(overlay);

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      setStatus('Reading photo…');
      try {
        const code = await decodeFile(file);
        if (code) return hit(code);
        setStatus('No barcode found in that photo. Fill the frame with the barcode and try again, or type the number.', true);
      } catch (e) {
        setStatus(e.message || 'Could not read that photo.', true);
      }
    });

    function submitManual() {
      const code = manualInput.value.replace(/\D/g, '');
      if (!plausible(code)) return setStatus('Barcodes are 8 to 14 digits. Check the number under the bars.', true);
      finish(code);
    }

    function setStatus(text, error = false) {
      status.textContent = text;
      status.classList.toggle('error', error);
    }

    function stopCamera() {
      running = false;
      if (stream) stream.getTracks().forEach((t) => t.stop());
      stream = null;
      track = null;
      video.srcObject = null;
    }

    function finish(code) {
      if (finished) return;
      finished = true;
      stopCamera();
      document.removeEventListener('visibilitychange', onVis);
      overlay.remove();
      resolve(code);
    }

    function hit(code) {
      frame.classList.add('hit');
      setStatus(code);
      setTimeout(() => finish(code), 180);
    }

    async function toggleTorch() {
      if (!track) return;
      torchOn = !torchOn;
      try {
        await track.applyConstraints({ advanced: [{ torch: torchOn }] });
        torchBtn.classList.toggle('on', torchOn);
      } catch {
        torchBtn.hidden = true;
      }
    }

    function onVis() {
      // iOS stops the camera when the app goes to the background.
      if (document.visibilityState === 'hidden') stopCamera();
      else if (!finished && !stream) startCamera();
    }
    document.addEventListener('visibilitychange', onVis);

    async function startCamera() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setStatus("The live camera isn't available here. Take a photo of the barcode or type the number.", true);
        return;
      }
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          });
        } catch (e) {
          if (e.name !== 'OverconstrainedError' && e.name !== 'NotFoundError') throw e;
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        }
        if (finished) return stopCamera();
        track = stream.getVideoTracks()[0];
        video.srcObject = stream;
        await video.play().catch(() => {});
        const caps = (track.getCapabilities && track.getCapabilities()) || {};
        if (caps.torch) torchBtn.hidden = false;
        if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
          track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
        }
        setStatus('Point at the barcode, about a hand-width away.');
        scanLoop();
      } catch (e) {
        stopCamera();
        const msg =
          e.name === 'NotAllowedError' || e.name === 'SecurityError'
            ? 'Camera access is off for this app. Allow it when asked (close and reopen the app to be asked again), or take a photo instead.'
            : e.name === 'NotReadableError'
              ? 'Another app is using the camera. Close it, or take a photo instead.'
              : e.name === 'NotFoundError'
                ? 'No camera found. Take a photo or type the number.'
                : "Couldn't start the camera. Take a photo or type the number.";
        setStatus(msg, true);
      }
    }

    async function scanLoop() {
      running = true;
      let decode;
      try {
        decode = await getDecoder();
      } catch (e) {
        setStatus('The barcode reader failed to load. Type the number instead.', true);
        return;
      }
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      while (running && !finished) {
        const t0 = performance.now();
        const vw = video.videoWidth, vh = video.videoHeight;
        if (vw && vh && video.readyState >= 2) {
          // Decode the middle band of the frame, where the guide box is.
          const cw = Math.round(vw * 0.92);
          const ch = Math.round(Math.min(vh * 0.6, cw * 0.65));
          const scale = Math.min(1, 1280 / cw);
          canvas.width = Math.round(cw * scale);
          canvas.height = Math.round(ch * scale);
          ctx.drawImage(video, (vw - cw) / 2, (vh - ch) / 2, cw, ch, 0, 0, canvas.width, canvas.height);
          try {
            const code = await decode(ctx.getImageData(0, 0, canvas.width, canvas.height));
            if (plausible(code) && running) return hit(code);
          } catch {}
        }
        // ~8 decodes a second is plenty and keeps the phone cool.
        const wait = Math.max(16, 120 - (performance.now() - t0));
        await new Promise((r) => setTimeout(r, wait));
      }
    }

    // Warm up the decoder while the camera starts.
    getDecoder().catch(() => {});
    startCamera();
  });
}
