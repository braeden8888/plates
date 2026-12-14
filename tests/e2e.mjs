// End-to-end tests in real browser engines (Playwright).
//
//   node tests/e2e.mjs                 Chromium, iPhone-sized, full suite
//   node tests/e2e.mjs webkit          WebKit (Safari's engine), full suite
//   node tests/live.mjs                calls the real Open Food Facts / USDA APIs
//
// The app is served from a sub-path (/plates/) like a GitHub Pages project
// site. Food APIs are mocked here so results are deterministic.
import { chromium, webkit, devices } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { barcodePNG } from './make-barcode.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const DOCS = path.join(ROOT, 'docs');
const engineName = process.argv[2] === 'webkit' ? 'webkit' : 'chromium';
const engine = engineName === 'webkit' ? webkit : chromium;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plates-e2e-'));
const results = [];
const servers = [];

// ---------- helpers ----------

function serve(port, root) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'tools', 'serve.mjs'), String(port), root], { stdio: ['ignore', 'pipe', 'inherit'] });
    servers.push(p);
    p.stdout.once('data', () => resolve(`http://localhost:${port}/plates/`));
    p.once('error', reject);
  });
}

async function test(name, fn, { skip } = {}) {
  if (skip) {
    results.push({ name, status: 'SKIP', note: skip });
    console.log(`  SKIP ${name} (${skip})`);
    return;
  }
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, status: 'PASS' });
    console.log(`  PASS ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, status: 'FAIL', note: e.message });
    if (globalThis.__shotPage) {
      const f = path.join(tmp, 'fail-' + results.length + '.png');
      await globalThis.__shotPage().screenshot({ path: f }).catch(() => {});
      console.log('       screenshot: ' + f);
    }
    console.log(`  FAIL ${name}\n       ${String(e.stack || e).split('\n').slice(0, 4).join('\n       ')}`);
  }
}

const device = engineName === 'webkit' ? devices['iPhone 15 Pro'] : { ...devices['iPhone 15 Pro'], defaultBrowserType: undefined };
const ctxOptions = { ...device, serviceWorkers: 'allow', acceptDownloads: true };
delete ctxOptions.defaultBrowserType;

const cors = { 'access-control-allow-origin': '*' };
const OFF_SEARCH = {
  hits: [
    {
      code: '0894700010335',
      product_name: 'Greek Yogurt Plain',
      brands: ['xx:chobani'],
      serving_size: '1 container (150 g)',
      serving_quantity: 150,
      nutriments: { 'energy-kcal_100g': 86.7, proteins_100g: 10, carbohydrates_100g: 4, fat_100g: 3.3 },
    },
    {
      code: '0000000000017',
      product_name: 'Mystery Protein Bar',
      brands: 'Nobrand',
      serving_size: '1 bar (60 g)',
      serving_quantity: 60,
      nutriments: { proteins_100g: 33, carbohydrates_100g: 40 },
    },
    { code: '0000000000024', product_name: 'No Data At All', nutriments: {} },
  ],
};
const USDA_SEARCH = {
  foods: [
    {
      fdcId: 171477,
      description: 'Chicken, broilers or fryers, breast, meat only, cooked, roasted',
      dataType: 'SR Legacy',
      foodNutrients: [
        { nutrientNumber: '208', value: 165 },
        { nutrientNumber: '203', value: 31 },
        { nutrientNumber: '205', value: 0 },
        { nutrientNumber: '204', value: 3.57 },
      ],
    },
  ],
};
const BARCODE = '4006381333931';
const OFF_PRODUCT = {
  status: 1,
  product: {
    code: BARCODE,
    product_name: 'Scanned Oat Bar',
    brands: 'Test Mills',
    serving_size: '1 bar (40 g)',
    serving_quantity: 40,
    nutriments: { 'energy-kcal_100g': 400, proteins_100g: 25, carbohydrates_100g: 50, fat_100g: 10 },
  },
};

// Mock state the tests can flip.
const mock = { offSearch: 'ok', usdaSearch: 'ok', offProduct: 'ok', usdaBarcode: 'empty', calls: [] };

// The fake answer for one API request, or null to let it through.
function mockAnswer(url) {
  if (url.startsWith('https://search.openfoodfacts.org/')) {
    mock.calls.push(url);
    if (mock.offSearch === 'fail') return { abort: true };
    if (mock.offSearch === 'empty') return { json: { hits: [] } };
    return { json: OFF_SEARCH };
  }
  if (url.startsWith('https://world.openfoodfacts.org/api/v2/product/')) {
    mock.calls.push(url);
    const code = url.match(/product\/(\d+)/)[1];
    if (mock.offProduct === 'ok' && code === BARCODE) return { json: OFF_PRODUCT };
    return { status: 404, json: { status: 0, status_verbose: 'product not found' } };
  }
  if (url.startsWith('https://api.nal.usda.gov/')) {
    mock.calls.push(url);
    if (url.includes('dataType=Branded') && /query=\d+/.test(url)) return { json: { foods: [] } };
    if (mock.usdaSearch === 'rate') return { status: 429, json: { error: { code: 'OVER_RATE_LIMIT' } } };
    if (mock.usdaSearch === 'flaky') {
      // What USDA's front server really does now and then: a bare HTML 400.
      mock.usdaSearch = 'ok';
      return { status: 400, contentType: 'text/html', body: '<html><body>400 Bad Request</body></html>' };
    }
    return { json: USDA_SEARCH };
  }
  return null;
}

const API_HOSTS = ['https://search.openfoodfacts.org/**', 'https://world.openfoodfacts.org/**', 'https://api.nal.usda.gov/**'];

async function installMocks(context) {
  if (engineName === 'chromium') {
    // Intercept at the network layer, so the app's real fetch + CORS path runs.
    for (const pattern of API_HOSTS) {
      await context.route(pattern, (route) => {
        const a = mockAnswer(route.request().url());
        if (!a) return route.continue();
        if (a.abort) return route.abort('failed');
        return route.fulfill({ status: a.status || 200, headers: cors, ...(a.json !== undefined ? { json: a.json } : { contentType: a.contentType, body: a.body }) });
      });
    }
    return;
  }
  // WebKit: Playwright can't intercept requests from a page a service worker
  // controls, so answer them with a fetch shim that asks the same mock.
  await context.exposeBinding('__apiMock', (_src, url) => mockAnswer(url));
  await context.addInitScript(() => {
    const realFetch = window.fetch;
    const api = /^https:\/\/(search\.openfoodfacts\.org|world\.openfoodfacts\.org|api\.nal\.usda\.gov)\//;
    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : input.url;
      if (api.test(url)) {
        const a = await window.__apiMock(url);
        if (a) {
          if (a.abort) throw new TypeError('Load failed');
          const body = a.json !== undefined ? JSON.stringify(a.json) : a.body;
          return new Response(body, { status: a.status || 200, headers: { 'content-type': a.contentType || 'application/json' } });
        }
      }
      return realFetch.call(this, input, init);
    };
  });
}

function watchErrors(page, bucket) {
  page.on('pageerror', (e) => bucket.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/Failed to load resource|ERR_INTERNET_DISCONNECTED|ERR_FAILED|net::|404|Could not connect|Load failed/i.test(t)) return;
    bucket.push('console: ' + t);
  });
}

const sheet = (page) => page.locator('.sheet-wrap.open .sheet').last();
const plateNumber = (page) => page.locator('#screen-food .plate-big').innerText();
// The Food tab redraws after the write commits; wait for the number rather than racing it.
const expectPlate = (p, v) => p.locator('#screen-food .plate-big').filter({ hasText: new RegExp('^' + v + '$') }).waitFor({ timeout: 5000 });
const toastText = (page) => page.locator('#toasts .toast').last();

async function waitForSW(page) {
  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.ready.then(() => true), null, { timeout: 15000 });
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) {
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
  }
}

async function createCustomFood(page, { meal = 'Lunch', name, servingName, servingSize, kcal, protein, carbs, fat }) {
  await page.goto(page.url().split('#')[0] + '#food');
  await page.getByRole('button', { name: `Add to ${meal}` }).click();
  await page.getByRole('button', { name: 'Create a custom food' }).click();
  const s = sheet(page);
  await s.getByLabel('Name', { exact: true }).fill(name);
  if (servingName) await s.getByLabel('Serving name').fill(servingName);
  if (servingSize) await s.getByLabel('Serving size (g)').fill(String(servingSize));
  if (kcal != null) await s.getByLabel('Calories').fill(String(kcal));
  await s.getByLabel('Protein (g)').fill(String(protein));
  await s.getByLabel('Carbs (g)').fill(String(carbs));
  await s.getByLabel('Fat (g)').fill(String(fat));
  await s.getByRole('button', { name: 'Save', exact: true }).click();
  await sheet(page).getByRole('button', { name: 'Log', exact: true }).click();
  await toastText(page).filter({ hasText: `Logged ${name}` }).waitFor();
  await sheet(page).getByRole('button', { name: 'Done' }).click();
  await page.locator('.sheet-wrap').first().waitFor({ state: 'detached' });
}

async function startWorkoutFromTemplate(page, name) {
  await page.goto(page.url().split('#')[0] + '#train');
  const card = page.locator('.tpl-card', { hasText: name });
  await card.getByRole('button', { name: 'Start' }).click();
  await page.locator('.wk-head').waitFor();
}

async function logSet(page, exercise, n, weight, reps) {
  const ex = page.locator('section.ex', { has: page.locator('.ex-name', { hasText: new RegExp(`^${exercise}$`) }) });
  if (weight != null) await ex.getByLabel(new RegExp(`^Set ${n} (added )?weight$`)).fill(String(weight));
  if (reps != null) await ex.getByLabel(`Set ${n} reps`).fill(String(reps));
  await ex.getByRole('button', { name: `Set ${n} done` }).click();
}

async function finishWorkout(page) {
  await page.locator('.wk-head').getByRole('button', { name: 'Finish' }).click();
  const confirm = sheet(page).getByRole('button', { name: 'Finish workout' });
  const saved = sheet(page).getByRole('heading', { name: 'Workout saved' });
  await confirm.or(saved).waitFor();
  if (await confirm.isVisible()) await confirm.click();
  await saved.waitFor();
}

async function exportViaUI(page, file) {
  await page.goto(page.url().split('#')[0] + '#settings');
  await page.getByRole('button', { name: 'Back up' }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), sheet(page).getByRole('button', { name: 'Download file' }).click()]);
  await dl.saveAs(file);
  await toastText(page).filter({ hasText: 'Backup downloaded' }).waitFor();
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const strip = (data) => {
  const d = structuredClone(data);
  delete d.exportedAt;
  return d;
};

// ---------- the suite ----------

async function main() {
  const base = await serve(8090, DOCS);
  console.log(`\n${engineName} — ${base}\n`);

  // Static checks (engine-independent).
  await test('service worker precaches every app file', async () => {
    const sw = fs.readFileSync(path.join(DOCS, 'sw.js'), 'utf8');
    const listed = new Set([...sw.matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]).filter(Boolean));
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
    const files = walk(DOCS)
      .map((f) => path.relative(DOCS, f).split(path.sep).join('/'))
      .filter((f) => f !== 'sw.js' && !f.startsWith('icons/splash/') && !f.endsWith('.txt') && !f.endsWith('.md') && !path.basename(f).startsWith('.'));
    const missing = files.filter((f) => !listed.has(f));
    const extra = [...listed].filter((f) => f !== 'index.html' && !files.includes(f));
    assert.deepEqual(missing, [], 'files not precached');
    assert.deepEqual(extra, [], 'precache lists files that do not exist');
  });

  await test('icons and launch images have the sizes iOS needs', async () => {
    const size = (f) => {
      const b = fs.readFileSync(path.join(DOCS, f));
      assert.equal(b.toString('ascii', 1, 4), 'PNG', f);
      assert.equal(b[25], 2, `${f} should be opaque RGB`);
      return [b.readUInt32BE(16), b.readUInt32BE(20)];
    };
    const html = fs.readFileSync(path.join(DOCS, 'index.html'), 'utf8');
    for (const m of html.matchAll(/rel="apple-touch-icon" sizes="(\d+)x\d+" href="([^"]+)"/g)) assert.deepEqual(size(m[2]), [+m[1], +m[1]]);
    for (const m of html.matchAll(/device-width: (\d+)px\) and \(device-height: (\d+)px\) and \(-webkit-device-pixel-ratio: (\d)\)[^"]*" href="([^"]+)"/g)) {
      assert.deepEqual(size(m[4]), [m[1] * m[3], m[2] * m[3]], m[4]);
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(DOCS, 'manifest.json'), 'utf8'));
    for (const i of manifest.icons) {
      const [w] = i.sizes.split('x').map(Number);
      assert.deepEqual(size(i.src), [w, w], i.src);
    }
  });

  const browser = await engine.launch();
  const context = await browser.newContext(ctxOptions);
  await installMocks(context);
  const errors = [];
  const page = await context.newPage();
  const pageRef = { page };
  const P = () => pageRef.page;
  globalThis.__shotPage = P;
  watchErrors(page, errors);
  await page.goto(base);
  await page.locator('#screen-food .plate').waitFor();

  await test('first run shows default targets and seeds Upper/Lower templates', async () => {
    await expectPlate(page, '2,400');
    assert.match(await page.locator('#screen-food .macros').innerText(), /165 g\s*to go/);
    await page.goto(base + '#train');
    await page.locator('.tpl-card', { hasText: 'Upper' }).waitFor();
    await page.locator('.tpl-card', { hasText: 'Lower' }).waitFor();
  });

  await test('service worker installs and controls the page', async () => {
    await waitForSW(page);
    const keys = await page.evaluate(() => caches.keys());
    assert.ok(keys.some((k) => k.startsWith('plates-')), 'cache created');
  });

  await test('installable: manifest parses with no installability errors', async () => {
    const res = await page.request.get(base + 'manifest.json');
    assert.equal(res.status(), 200);
    const m = await res.json();
    assert.equal(m.display, 'standalone');
    assert.equal(m.start_url, './#food');
    if (engineName === 'chromium') {
      const cdp = await context.newCDPSession(page);
      const man = await cdp.send('Page.getAppManifest');
      assert.deepEqual(man.errors, [], JSON.stringify(man.errors));
      const inst = await cdp.send('Page.getInstallabilityErrors');
      assert.deepEqual(inst.installabilityErrors, [], JSON.stringify(inst.installabilityErrors));
    }
  });

  await test('custom food: create, log, rings update', async () => {
    await createCustomFood(page, { name: 'Protein shake', servingName: '1 scoop', servingSize: 31, kcal: 120, protein: 24, carbs: 3, fat: 1.5 });
    await expectPlate(page, '2,280');
    assert.match(await page.locator('#screen-food .macros').innerText(), /141 g\s*to go/);
    const lunch = page.locator('section.meal', { hasText: 'Lunch' });
    await lunch.getByText('Protein shake').waitFor();
    assert.match(await lunch.locator('.meal-kcal').innerText(), /120 kcal/);
  });

  await test('recent foods: one-tap re-log into another meal', async () => {
    await page.getByRole('button', { name: 'Add to Breakfast' }).click();
    await sheet(page).getByRole('tab', { name: 'Recent' }).waitFor();
    await sheet(page).getByRole('button', { name: /^Log 1 scoop \(31 g\) of Protein shake$/ }).click();
    await toastText(page).filter({ hasText: 'Logged Protein shake to Breakfast' }).waitFor();
    await sheet(page).getByRole('button', { name: 'Done' }).click();
    await page.locator('section.meal', { hasText: 'Breakfast' }).getByText('Protein shake').waitFor();
    await expectPlate(page, '2,160');
  });

  await test('favorites: star a food and find it under Favorites', async () => {
    await page.locator('section.meal', { hasText: 'Breakfast' }).getByRole('button', { name: /Protein shake/ }).click();
    await sheet(page).getByRole('button', { name: 'Add to favorites' }).click();
    await sheet(page).getByRole('button', { name: 'Favorite' }).waitFor();
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Add to Snacks' }).click();
    await sheet(page).getByRole('tab', { name: 'Favorites' }).click();
    await sheet(page).locator('.row', { hasText: 'Protein shake' }).waitFor();
    await sheet(page).getByRole('tab', { name: 'My foods' }).click();
    await sheet(page).locator('.row', { hasText: 'Protein shake' }).waitFor();
    await sheet(page).getByRole('button', { name: 'Done' }).click();
  });

  await test('edit an entry amount, delete it, undo', async () => {
    const breakfast = page.locator('section.meal', { hasText: 'Breakfast' });
    await breakfast.getByRole('button', { name: /Protein shake/ }).click();
    const s = sheet(page);
    await s.getByLabel('Amount').fill('2');
    await s.getByRole('button', { name: 'Save', exact: true }).click();
    await toastText(page).filter({ hasText: 'Entry updated' }).waitFor();
    await expectPlate(page, '2,040');
    await breakfast.getByRole('button', { name: /Protein shake/ }).click();
    await sheet(page).getByRole('button', { name: 'Delete entry' }).click();
    await toastText(page).filter({ hasText: 'Deleted Protein shake' }).waitFor();
    await expectPlate(page, '2,280');
    await toastText(page).getByRole('button', { name: 'Undo' }).click();
    await expectPlate(page, '2,040');
  });

  await test('search: Open Food Facts and USDA results, log one', async () => {
    mock.offSearch = 'ok';
    mock.usdaSearch = 'ok';
    await page.getByRole('button', { name: 'Add to Dinner' }).click();
    const s = sheet(page);
    await s.getByLabel('Search foods').fill('yogurt');
    await s.getByLabel('Search foods').press('Enter');
    await s.locator('.row', { hasText: 'Greek Yogurt Plain' }).waitFor();
    await s.locator('.row', { hasText: 'Chicken, broilers or fryers' }).waitFor();
    assert.equal(await s.locator('.row', { hasText: 'No Data At All' }).count(), 0, 'products with no nutrition are hidden');
    await s.locator('.row', { hasText: 'Greek Yogurt Plain' }).getByRole('button').first().click();
    const amount = sheet(page);
    await amount.locator('.nutri.kcal .v').filter({ hasText: /^130$/ }).waitFor();
    await amount.getByRole('button', { name: 'Log', exact: true }).click();
    await toastText(page).filter({ hasText: 'Logged Greek Yogurt Plain to Dinner' }).waitFor();
    await sheet(page).getByRole('button', { name: 'Done' }).click();
    // 86.7 kcal/100 g * 150 g = 130 kcal
    await page.locator('section.meal', { hasText: 'Dinner' }).getByText('130', { exact: true }).waitFor();
  });

  await test('a transient USDA 400 is retried and results still arrive', async () => {
    mock.usdaSearch = 'flaky';
    await page.getByRole('button', { name: 'Add to Dinner' }).click();
    const s = sheet(page);
    await s.getByLabel('Search foods').fill('chicken');
    await s.getByLabel('Search foods').press('Enter');
    await s.locator('.row', { hasText: 'Chicken, broilers or fryers' }).waitFor();
    assert.equal(mock.usdaSearch, 'ok', 'the flaky response was served');
    await s.getByRole('button', { name: 'Done' }).click();
  });

  await test('partial nutrition data is flagged and can be filled in', async () => {
    await page.getByRole('button', { name: 'Add to Snacks' }).click();
    const s = sheet(page);
    await s.getByLabel('Search foods').fill('bar');
    await s.getByLabel('Search foods').press('Enter');
    const row = s.locator('.row', { hasText: 'Mystery Protein Bar' });
    await row.getByText('partial').waitFor();
    await row.getByRole('button').first().click();
    const a = sheet(page);
    await a.getByText('Incomplete data.').waitFor();
    // kcal estimated? no: fat is missing, so calories can't be computed either
    await a.getByText('no calories, fat').waitFor();
    await a.getByRole('button', { name: 'Fill in nutrition' }).click();
    const form = sheet(page);
    await form.getByLabel('Fat (g)').fill('12');
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await sheet(page).getByText('Calories were calculated from protein, carbs and fat.').waitFor();
    assert.equal(await sheet(page).getByText('Incomplete data.').count(), 0);
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
    await sheet(page).getByRole('button', { name: 'Done' }).click();
  });

  await test('search errors: network failure, USDA demo-key limit, no results', async () => {
    mock.offSearch = 'fail';
    mock.usdaSearch = 'rate';
    await page.getByRole('button', { name: 'Add to Snacks' }).click();
    const s = sheet(page);
    await s.getByLabel('Search foods').fill('rice');
    await s.getByLabel('Search foods').press('Enter');
    await s.getByText("Couldn't reach Open Food Facts.").waitFor();
    await s.getByText('USDA demo key is out of requests for now. Add your own free key in Settings.').waitFor();
    mock.offSearch = 'empty';
    mock.usdaSearch = 'ok';
    await s.getByLabel('Search foods').fill('rice cakes');
    await s.getByLabel('Search foods').press('Enter');
    await s.getByText('No matches with nutrition data.').first().waitFor();
    await s.getByRole('button', { name: 'Done' }).click();
    mock.offSearch = 'ok';
  });

  // A photo-like barcode: padded, small in frame, slightly rotated.
  const raw = await barcodePNG(BARCODE);
  const photoB64 = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = 1600;
    c.height = 1200;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#d8d4cc';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.translate(800, 600);
    ctx.rotate(-0.06);
    ctx.fillStyle = '#fff';
    ctx.fillRect(-img.width / 2 - 60, -img.height / 2 - 40, img.width + 120, img.height + 80);
    ctx.drawImage(img, -img.width / 2, -img.height / 2);
    return c.toDataURL('image/jpeg', 0.85).split(',')[1];
  }, raw.toString('base64'));
  const photo = Buffer.from(photoB64, 'base64');
  fs.writeFileSync(path.join(tmp, 'barcode-photo.jpg'), photo);

  await test('barcode by photo: decodes with bundled zxing, looks up, logs', async () => {
    mock.offProduct = 'ok';
    await page.goto(base + '#food');
    await page.getByRole('button', { name: 'Scan a barcode' }).first().click();
    await page.locator('.scanner').waitFor();
    const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Take photo' }).click()]);
    await fc.setFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo });
    const a = sheet(page);
    await a.getByRole('heading', { name: 'Scanned Oat Bar' }).waitFor({ timeout: 15000 });
    await a.getByRole('button', { name: 'Log', exact: true }).click();
    await toastText(page).filter({ hasText: 'Logged Scanned Oat Bar' }).waitFor();
  });

  await test('barcode by live camera frames (fake camera stream)', async () => {
    const cam = await context.newPage();
    watchErrors(cam, errors);
    await cam.addInitScript((b64) => {
      // Headless WebKit has no camera API at all; give it one to fake.
      if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true });
      navigator.mediaDevices.getUserMedia = async () => {
        const img = new Image();
        img.src = 'data:image/jpeg;base64,' + b64;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = 1280;
        c.height = 720;
        const ctx = c.getContext('2d');
        const draw = () => ctx.drawImage(img, 0, 0, c.width, c.height);
        draw();
        setInterval(draw, 66);
        return c.captureStream(15);
      };
    }, photoB64);
    await cam.goto(base + '#food');
    await cam.getByRole('button', { name: 'Scan a barcode' }).first().click();
    await sheet(cam).getByRole('heading', { name: 'Scanned Oat Bar' }).waitFor({ timeout: 20000 });
    await cam.close();
  },
  { skip: engineName === 'webkit' ? "Playwright's Windows WebKit has no camera or canvas.captureStream to fake a camera with; the decoder itself is covered by the photo test" : false },
  );

  await test('unknown barcode by typing: create food from label, next scan finds it', async () => {
    await page.getByRole('button', { name: 'Scan a barcode' }).first().click();
    await page.getByRole('button', { name: 'Type number' }).click();
    await page.getByLabel('Barcode number').fill('012345678905');
    await page.getByRole('button', { name: 'Look up' }).click();
    await sheet(page).getByText('Neither Open Food Facts nor USDA has a product with barcode 012345678905').waitFor();
    await sheet(page).getByRole('button', { name: 'Enter nutrition from the label' }).click();
    const form = sheet(page);
    assert.equal(await form.getByLabel('Barcode (optional)').inputValue(), '012345678905');
    await form.getByLabel('Name', { exact: true }).fill('Corner store jerky');
    await form.getByLabel('Calories').fill('80');
    await form.getByLabel('Protein (g)').fill('12');
    await form.getByLabel('Carbs (g)').fill('5');
    await form.getByLabel('Fat (g)').fill('1');
    await form.getByRole('button', { name: 'Save', exact: true }).click();
    await sheet(page).getByRole('button', { name: 'Log', exact: true }).click();
    await toastText(page).filter({ hasText: 'Logged Corner store jerky' }).waitFor();
    // Scanning it again is answered from the phone, as UPC-A or EAN-13.
    const calls = mock.calls.length;
    await page.getByRole('button', { name: 'Scan a barcode' }).first().click();
    await page.getByRole('button', { name: 'Type number' }).click();
    await page.getByLabel('Barcode number').fill('0012345678905');
    await page.getByRole('button', { name: 'Look up' }).click();
    await sheet(page).getByRole('heading', { name: 'Corner store jerky' }).waitFor();
    assert.equal(mock.calls.length, calls, 'no network lookup for a saved barcode');
    await sheet(page).getByRole('button', { name: 'Cancel' }).click();
  });

  await test('workout: log Upper with weighted and bodyweight sets, rest timer starts', async () => {
    await startWorkoutFromTemplate(page, 'Upper');
    await page.locator('section.ex', { hasText: 'Bench Press' }).getByText('First time logging this exercise.').waitFor();
    await logSet(page, 'Bench Press', 1, 185, 8);
    await page.locator('#restdock').waitFor();
    assert.match(await page.locator('#restdock .rest-time').innerText(), /^(2:00|1:59)$/);
    await logSet(page, 'Bench Press', 2, 185, 8);
    await logSet(page, 'Bench Press', 3, 185, 7);
    await logSet(page, 'Pull-up', 1, 45, 6);
    await logSet(page, 'Pull-up', 2, 45, 5);
    await logSet(page, 'Dip', 1, null, 12); // empty weight on a bodyweight move = bodyweight only
    await finishWorkout(page);
    await sheet(page).getByRole('button', { name: /Update Upper to match/ }).waitFor();
    await sheet(page).getByRole('button', { name: 'Close' }).click();
    assert.equal(await page.locator('#restdock').isHidden(), true, 'timer cleared on finish');
    await page.locator('#screen-train .row', { hasText: 'Upper' }).waitFor();
  });

  await test('workout: last session shown while logging; empty set repeats it; beating it is marked', async () => {
    await startWorkoutFromTemplate(page, 'Upper');
    const bench = page.locator('section.ex', { hasText: 'Bench Press' });
    await bench.locator('.ex-last').filter({ hasText: '185 × 8, 185 × 8, 185 × 7' }).waitFor();
    assert.equal(await bench.getByRole('button', { name: 'Use previous: 185 × 8' }).first().innerText(), '185 × 8');
    assert.equal(await bench.getByLabel('Set 1 weight').getAttribute('placeholder'), '185');
    await logSet(page, 'Bench Press', 1, null, null); // repeat last time's numbers
    assert.equal(await bench.getByLabel('Set 1 weight').inputValue(), '185');
    assert.equal(await bench.getByLabel('Set 1 reps').inputValue(), '8');
    await logSet(page, 'Bench Press', 2, 190, 8);
    await bench.getByLabel('Beat last time').waitFor();
    const pull = page.locator('section.ex', { hasText: 'Pull-up' });
    await pull.locator('.ex-last').filter({ hasText: 'BW+45 × 6, BW+45 × 5' }).waitFor();
    await logSet(page, 'Pull-up', 1, 50, 6);
    await finishWorkout(page);
    await sheet(page).getByText('Bench Press: best estimated max').waitFor();
    await sheet(page).getByRole('button', { name: 'Close' }).click();
  });

  await test('rest timer survives the app being killed (uses the end time, not ticks)', async () => {
    await startWorkoutFromTemplate(page, 'Lower');
    await logSet(page, 'Back Squat', 1, 225, 5);
    await page.locator('#restdock').waitFor();
    // A swipe-away takes far longer than this; just make sure the end time is on disk.
    await page.waitForFunction(() => window.__plates.db.kvGet('restTimer').then((v) => !!v));
    const killed = Date.now();
    await page.close();
    await new Promise((r) => setTimeout(r, 6000));
    const p2 = await context.newPage();
    pageRef.page = p2;
    watchErrors(p2, errors);
    await p2.goto(base + '#train');
    await p2.locator('#restdock').waitFor();
    const [m, s] = (await p2.locator('#restdock .rest-time').innerText()).split(':').map(Number);
    const shown = m * 60 + s;
    const expected = 120 - Math.round((Date.now() - killed) / 1000);
    assert.ok(Math.abs(shown - expected) <= 2, `shown ${shown}s, expected about ${expected}s`);
    // The workout in progress survived too.
    assert.equal(await p2.locator('section.ex', { hasText: 'Back Squat' }).getByLabel('Set 1 weight').inputValue(), '225');
    // -15 until it runs out, then it reads "Rest over".
    const minus = p2.locator('#restdock').getByRole('button', { name: 'Fifteen seconds less' });
    for (let i = 0; i < 12 && (await minus.isVisible()); i++) await minus.click();
    await p2.locator('#restdock .rest-label').filter({ hasText: 'Rest over' }).waitFor();
    await p2.locator('#restdock').getByRole('button', { name: 'Dismiss' }).click();
    await p2.locator('.wk-head').getByRole('button', { name: 'Finish' }).click();
    await sheet(p2).getByRole('button', { name: 'Finish workout' }).click();
    await sheet(p2).getByRole('button', { name: 'Close' }).click();
    pageRef.page = p2;
  });
  await test('progress: per-exercise chart and session table', async () => {
    const p = P();
    await p.goto(base + '#progress');
    await p.locator('#screen-progress .row', { hasText: 'Bench Press' }).getByRole('button').click();
    await p.locator('#screen-progress svg.chart path.series').waitFor();
    assert.equal(await p.locator('#screen-progress svg.chart circle.pt').count(), 2);
    await p.locator('.chart-readout').filter({ hasText: / lb/ }).waitFor();
    await p.getByRole('tab', { name: 'Heaviest' }).click();
    await p.locator('.chart-readout').filter({ hasText: /^190 lb/ }).waitFor();
    await p.getByRole('button', { name: 'All exercises' }).click();
    await p.locator('#screen-progress .row', { hasText: 'Pull-up' }).getByRole('button').click();
    await p.getByRole('tab', { name: 'Added weight' }).click();
    await p.locator('.chart-readout').filter({ hasText: /^50 lb/ }).waitFor();
  });

  await test('templates: create a new template and start it', async () => {
    const p = P();
    await p.goto(base + '#train');
    await p.getByRole('button', { name: 'New template' }).click();
    const s = sheet(p);
    await s.getByLabel('Template name').fill('Arms');
    await s.getByRole('button', { name: 'Add exercise' }).click();
    await sheet(p).getByLabel('Find exercise').fill('curl');
    await sheet(p).getByRole('button', { name: /Dumbbell Curl/ }).click();
    await sheet(p).getByRole('button', { name: 'Save', exact: true }).click();
    await p.locator('.tpl-card', { hasText: 'Arms' }).waitFor();
    await startWorkoutFromTemplate(p, 'Arms');
    await p.locator('section.ex', { hasText: 'Dumbbell Curl' }).waitFor();
    await p.getByRole('button', { name: 'Discard workout' }).click();
    await sheet(p).getByRole('button', { name: 'Discard workout' }).click();
    await p.locator('.tpl-card', { hasText: 'Arms' }).waitFor();
  });

  await test('history: edit a past workout, delete a set, delete the workout and undo', async () => {
    const p = P();
    await p.goto(base + '#train');
    await p.locator('#screen-train .row', { hasText: 'Upper' }).first().getByRole('button').click();
    await p.locator('.wk-head').getByRole('button', { name: 'Save' }).waitFor();
    const bench = p.locator('section.ex', { hasText: 'Bench Press' });
    await bench.getByLabel('Set 1 weight').fill('200');
    await bench.getByRole('button', { name: 'Set 2 options' }).click();
    await sheet(p).getByRole('button', { name: 'Delete set' }).click();
    await p.locator('.wk-head').getByRole('button', { name: 'Save' }).click();
    await toastText(p).filter({ hasText: 'Workout updated' }).waitFor();
    const latestUpper = () =>
      p.evaluate(async () => (await window.__plates.db.getAll('workouts')).filter((w) => w.name === 'Upper').sort((a, b) => b.startedAt - a.startedAt)[0]);
    const w = await latestUpper();
    const b = w.exercises.find((e) => e.exerciseId === 'bench-press');
    assert.equal(b.sets.length, 1);
    assert.equal(b.sets[0].w, 200);
    const before = (await p.evaluate(() => window.__plates.db.getAll('workouts'))).length;
    await p.locator('#screen-train .row', { hasText: 'Upper' }).first().getByRole('button').click();
    await p.getByRole('button', { name: 'Delete workout' }).click();
    await sheet(p).getByRole('button', { name: 'Delete workout' }).click();
    await toastText(p).filter({ hasText: 'Workout deleted' }).waitFor();
    assert.equal((await p.evaluate(() => window.__plates.db.getAll('workouts'))).length, before - 1);
    await toastText(p).getByRole('button', { name: 'Undo' }).click();
    await p.waitForFunction((n) => window.__plates.db.getAll('workouts').then((a) => a.length === n), before);
    assert.equal((await latestUpper()).id, w.id);
  });

  await test('settings: targets persist and drive the Food tab', async () => {
    const p = P();
    await p.goto(base + '#settings');
    await p.getByLabel('Calories (kcal)').fill('2500');
    await p.getByLabel('Calories (kcal)').blur();
    await p.waitForTimeout(500);
    await p.reload();
    await p.goto(base + '#settings');
    assert.equal(await p.getByLabel('Calories (kcal)').inputValue(), '2500');
    await p.getByLabel('Calories (kcal)').fill('2400');
    await p.getByLabel('Calories (kcal)').blur();
    await p.waitForTimeout(500);
  });

  await test('offline: app opens from cache, saved data shows, logging still works', async () => {
    const p = P();
    await waitForSW(p);
    await context.setOffline(true);
    try {
      await p.goto(base + '#food');
      await p.reload();
      await p.locator('#screen-food .plate').waitFor();
      await p.locator('section.meal', { hasText: 'Lunch' }).getByText('Protein shake').waitFor();
      // Online search explains itself; saved foods still match.
      await p.getByRole('button', { name: 'Add to Snacks' }).click();
      const s = sheet(p);
      await s.getByLabel('Search foods').fill('shake');
      await s.locator('.row', { hasText: 'Protein shake' }).waitFor();
      await s.getByText("You're offline, so only foods saved on this phone are searched.").waitFor();
      await s.getByRole('button', { name: /^Log .* of Protein shake$/ }).click();
      await toastText(p).filter({ hasText: 'Logged Protein shake to Snacks' }).waitFor();
      await s.getByRole('button', { name: /Search online/ }).click();
      await s.getByText("You're offline.").first().waitFor();
      await sheet(p).getByRole('button', { name: 'Done' }).click();
      // Unknown barcode offline: offer manual entry; scanner itself still loads (wasm from cache).
      await p.getByRole('button', { name: 'Scan a barcode' }).first().click();
      const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('button', { name: 'Take photo' }).click()]);
      await fc.setFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: photo });
      await sheet(p).getByRole('heading', { name: 'Scanned Oat Bar' }).waitFor({ timeout: 15000 });
      await sheet(p).getByRole('button', { name: 'Cancel' }).click();
      await p.getByRole('button', { name: 'Scan a barcode' }).first().click();
      await p.getByRole('button', { name: 'Type number' }).click();
      await p.getByLabel('Barcode number').fill('5000112637922');
      await p.getByRole('button', { name: 'Look up' }).click();
      await sheet(p).getByText("You're offline and this barcode isn't saved on this phone yet.", { exact: false }).waitFor();
      await sheet(p).getByRole('button', { name: 'Close' }).click();
      // Train tab works offline too.
      await p.goto(base + '#train');
      await p.locator('#screen-train .row', { hasText: 'Upper' }).first().waitFor();
    } finally {
      await context.setOffline(false);
    }
  });

  let firstExport = null;
  await test('backup round-trip: export, erase, restore, export again: identical', async () => {
    const p = P();
    const a = path.join(tmp, 'backup-a.json');
    const b = path.join(tmp, 'backup-b.json');
    firstExport = await exportViaUI(p, a);
    assert.ok(firstExport.stores.entries.length >= 5, 'has entries');
    assert.ok(firstExport.stores.workouts.length >= 3, 'has workouts');
    assert.ok(firstExport.stores.templates.length >= 3, 'has templates');
    // Erase everything.
    await p.getByRole('button', { name: 'Erase all data' }).click();
    await sheet(p).getByRole('button', { name: 'Erase everything' }).click();
    await p.waitForLoadState('load');
    await toastText(p).filter({ hasText: 'All data erased' }).waitFor();
    await p.goto(base + '#food');
    await p.getByText('Nothing logged yet.').waitFor();
    const wiped = await p.evaluate(() => window.__plates.db.exportAll());
    assert.equal(wiped.stores.workouts.length, 0);
    // Restore from the file.
    await p.goto(base + '#settings');
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('button', { name: 'Restore' }).click()]);
    await fc.setFiles(a);
    await sheet(p).getByRole('button', { name: 'Replace my data' }).click();
    await p.waitForLoadState('load');
    await toastText(p).filter({ hasText: 'Backup restored' }).waitFor();
    await exportViaUI(p, b);
    // Export snapshots the data before noting the backup time, so a restore
    // followed by an export must give back the same file, byte for byte,
    // apart from the exportedAt line.
    const noStamp = (f) => fs.readFileSync(f, 'utf8').replace(/\n "exportedAt": "[^"]*",/, '');
    assert.equal(noStamp(b), noStamp(a), 'second export differs from the first');
    assert.notEqual(fs.readFileSync(a, 'utf8').indexOf('"exportedAt"'), -1);
  });

  await test('backup restore rejects files that are not backups, changing nothing', async () => {
    const p = P();
    const bad = path.join(tmp, 'not-a-backup.json');
    fs.writeFileSync(bad, JSON.stringify({ hello: 'world' }));
    const before = await p.evaluate(() => window.__plates.db.exportAll());
    await p.goto(base + '#settings');
    const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('button', { name: 'Restore' }).click()]);
    await fc.setFiles(bad);
    await sheet(p).getByText('This file is not a backup from this app.').waitFor();
    await sheet(p).getByRole('button', { name: 'Close' }).click();
    const after = await p.evaluate(() => window.__plates.db.exportAll());
    assert.equal(JSON.stringify(strip(after)), JSON.stringify(strip(before)));
  });

  await test('no unexpected errors in the console', async () => {
    if (errors.length) console.log(errors.join('\n'));
    assert.deepEqual(errors, []);
  });

  await context.close();
  await browser.close();

  // ---------- Persistence across a full browser restart ----------
  await test('data persists after the browser is closed and reopened', async () => {
    const dir = path.join(tmp, 'profile');
    const opts = { ...ctxOptions };
    let ctx = await engine.launchPersistentContext(dir, opts);
    await installMocks(ctx);
    let p = ctx.pages()[0] || (await ctx.newPage());
    await p.goto(base);
    await createCustomFood(p, { name: 'Persistence oats', kcal: 150, protein: 5, carbs: 27, fat: 3 });
    await startWorkoutFromTemplate(p, 'Upper');
    await logSet(p, 'Bench Press', 1, 135, 10);
    await p.waitForTimeout(600); // debounce window for the in-progress workout
    await ctx.close();
    ctx = await engine.launchPersistentContext(dir, opts);
    p = ctx.pages()[0] || (await ctx.newPage());
    await p.goto(base + '#food');
    await p.locator('section.meal', { hasText: 'Lunch' }).getByText('Persistence oats').waitFor();
    await expectPlate(p, '2,250');
    await p.goto(base + '#train');
    assert.equal(await p.locator('section.ex', { hasText: 'Bench Press' }).getByLabel('Set 1 weight').inputValue(), '135');
    const persisted = await p.evaluate(() => navigator.storage && navigator.storage.persisted ? navigator.storage.persisted() : null);
    console.log(`       (navigator.storage.persisted() = ${persisted})`);
    await ctx.close();
  });

  // ---------- App update ----------
  await test('update: new version installs, waits, applies on tap; data untouched', async () => {
    const copy = path.join(tmp, 'site');
    fs.cpSync(DOCS, copy, { recursive: true });
    const base2 = await serve(8091, copy);
    const b2 = await engine.launch();
    const ctx = await b2.newContext(ctxOptions);
    await installMocks(ctx);
    const p = await ctx.newPage();
    await p.goto(base2);
    await waitForSW(p);
    await createCustomFood(p, { name: 'Before update', kcal: 100, protein: 10, carbs: 10, fat: 2 });
    await p.goto(base2 + '#settings');
    await p.locator('.kv-line', { hasText: 'Version' }).getByText('1.0.0').waitFor();
    // Ship a new version.
    const swPath = path.join(copy, 'sw.js');
    fs.writeFileSync(swPath, fs.readFileSync(swPath, 'utf8').replace("const VERSION = '1.0.0'", "const VERSION = '1.0.1-test'"));
    fs.appendFileSync(path.join(copy, 'css', 'app.css'), '\n#update-marker { --marker: 1; }\n');
    await p.getByRole('button', { name: 'Check for update' }).click();
    await p.locator('#banner').getByText('A new version is ready.').waitFor({ timeout: 15000 });
    // Still on the old version until the tap.
    assert.equal(await p.evaluate(() => caches.keys().then((k) => k.includes('plates-1.0.0'))), true);
    await Promise.all([p.waitForEvent('load'), p.locator('#banner').getByRole('button', { name: 'Update' }).click()]);
    await p.goto(base2 + '#settings');
    await p.locator('.kv-line', { hasText: 'Version' }).getByText('1.0.1-test').waitFor({ timeout: 10000 });
    const keys = await p.evaluate(() => caches.keys());
    assert.deepEqual(keys.filter((k) => k.startsWith('plates-')), ['plates-1.0.1-test']);
    const css = await p.evaluate(() => fetch('css/app.css').then((r) => r.text()));
    assert.ok(css.includes('#update-marker'), 'new files served after update');
    await p.goto(base2 + '#food');
    await p.locator('section.meal', { hasText: 'Lunch' }).getByText('Before update').waitFor();
    await ctx.close();
    await b2.close();
  });

}

try {
  await main();
} catch (e) {
  console.error(e);
  results.push({ name: 'suite', status: 'FAIL', note: e.message });
} finally {
  for (const s of servers) s.kill();
  const failed = results.filter((r) => r.status === 'FAIL');
  const passed = results.filter((r) => r.status === 'PASS').length;
  console.log(`\n${engineName}: ${passed} passed, ${failed.length} failed, ${results.length - passed - failed.length} skipped`);
  process.exitCode = failed.length ? 1 : 0;
}
