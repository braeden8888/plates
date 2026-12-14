// Calls the real Open Food Facts and USDA APIs from the app's own code, in a
// real browser page served from localhost: proves the requests work from a
// web page on another origin (CORS) and that the live response shapes still
// match the normalisers. Sends only generic food words and public barcodes.
//
//   node tests/live.mjs [chromium|webkit]
import { chromium, webkit } from 'playwright';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const engine = process.argv[2] === 'webkit' ? webkit : chromium;
const server = spawn(process.execPath, [path.join(here, '..', 'tools', 'serve.mjs'), '8092', path.join(here, '..', 'docs')], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.once('data', r));
const browser = await engine.launch();
let failed = false;
try {
  const page = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
  await page.goto('http://localhost:8092/plates/');
  const r = await page.evaluate(async () => {
    const api = await import('./js/api.js');
    const run = async (fn) => {
      try {
        return await fn();
      } catch (e) {
        return `ERROR (${e.kind}): ${e.message}`;
      }
    };
    const brief = (f) => f && `${f.name}${f.brand ? ' / ' + f.brand : ''}: ${f.nutr.kcal} kcal, P ${f.nutr.protein}, C ${f.nutr.carbs}, F ${f.nutr.fat} per ${f.basis.amount} ${f.basis.unit}${f.missing.length ? ' (missing ' + f.missing.join(', ') + ')' : ''}`;
    return {
      offSearch: await run(async () => (await api.searchOFF('greek yogurt')).slice(0, 3).map(brief)),
      offBarcode: await run(async () => brief(await api.offByBarcode('3017624010701'))),
      offUnknown: await run(async () => (await api.offByBarcode('0000000000000')) === null ? 'not found (handled)' : 'unexpected hit'),
      usdaSearch: await run(async () => (await api.searchUSDA('banana raw')).slice(0, 3).map(brief)),
    };
  });
  for (const [k, v] of Object.entries(r)) {
    console.log(`${k}:`, Array.isArray(v) ? '\n  ' + v.join('\n  ') : v);
    if (typeof v === 'string' && v.startsWith('ERROR') && !v.includes('(rate)')) failed = true;
  }
} finally {
  await browser.close();
  server.kill();
}
process.exitCode = failed ? 1 : 0;
