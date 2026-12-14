// Checks a deployed copy of the app: files served over HTTPS with the right
// types, manifest and icons reachable, service worker installs, and the app
// opens again with the network cut off.
//
//   node tests/check-deploy.mjs https://braeden8888.github.io/plates/ [chromium|webkit]
import { chromium, webkit, devices } from 'playwright';
import assert from 'node:assert/strict';

const base = (process.argv[2] || 'https://braeden8888.github.io/plates/').replace(/\/?$/, '/');
const engine = process.argv[3] === 'webkit' ? webkit : chromium;
const checks = [];
const check = async (name, fn) => {
  try {
    const note = await fn();
    checks.push(true);
    console.log(`  PASS ${name}${note ? ' — ' + note : ''}`);
  } catch (e) {
    checks.push(false);
    console.log(`  FAIL ${name}\n       ${e.message}`);
  }
};

console.log(`Checking ${base}\n`);
await check('files served over HTTPS with correct types', async () => {
  const want = {
    '': 'text/html',
    'sw.js': 'javascript',
    'manifest.json': 'json',
    'js/app.js': 'javascript',
    'css/app.css': 'text/css',
    'vendor/zxing_reader.wasm': 'application/wasm',
    'icons/apple-touch-icon-180.png': 'image/png',
    'icons/splash/launch-1179x2556.png': 'image/png',
  };
  for (const [path, type] of Object.entries(want)) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, `${path}: HTTP ${res.status}`);
    assert.ok((res.headers.get('content-type') || '').includes(type), `${path}: ${res.headers.get('content-type')}`);
  }
  assert.ok(base.startsWith('https://'));
});

const opts = { ...devices['iPhone 15 Pro'], serviceWorkers: 'allow' };
if (engine === chromium) delete opts.defaultBrowserType;
const browser = await engine.launch();
const ctx = await browser.newContext(opts);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));

await check('app loads and draws the Food tab', async () => {
  await page.goto(base);
  await page.locator('#screen-food .plate').waitFor({ timeout: 20000 });
});

await check('service worker installs and caches the app', async () => {
  await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => true), null, { timeout: 20000 });
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 20000 });
  const keys = await page.evaluate(() => caches.keys());
  const cache = keys.find((k) => k.startsWith('plates-'));
  assert.ok(cache, 'no app cache');
  const n = await page.evaluate((k) => caches.open(k).then((c) => c.keys()).then((r) => r.length), cache);
  return `${cache}, ${n} files`;
});

if (engine === chromium) {
  await check('installable (no manifest or installability errors)', async () => {
    const cdp = await ctx.newCDPSession(page);
    const m = await cdp.send('Page.getAppManifest');
    assert.deepEqual(m.errors, []);
    const i = await cdp.send('Page.getInstallabilityErrors');
    assert.deepEqual(i.installabilityErrors, []);
  });
}

await check('opens with the network off', async () => {
  await ctx.setOffline(true);
  try {
    await page.reload();
    await page.locator('#screen-food .plate').waitFor({ timeout: 15000 });
    await page.goto(base + '#train');
    await page.locator('.tpl-card', { hasText: 'Upper' }).waitFor({ timeout: 15000 });
  } finally {
    await ctx.setOffline(false);
  }
});

await check('no page errors', async () => assert.deepEqual(errors, []));
await browser.close();
const failed = checks.filter((c) => !c).length;
console.log(`\n${checks.length - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
