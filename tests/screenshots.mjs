// Renders the main screens at iPhone size from a backup file, for design review.
//   node tests/screenshots.mjs <backup.json> <outDir> [baseUrl]
import { chromium, devices } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const [backup, outDir, base = 'http://localhost:8080/plates/'] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const data = JSON.parse(fs.readFileSync(backup, 'utf8'));
const opts = { ...devices['iPhone 15 Pro'] };
delete opts.defaultBrowserType;
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...opts, serviceWorkers: 'block' });
const page = await ctx.newPage();
await page.goto(base);
await page.locator('#screen-food .plate').waitFor();
await page.evaluate(async (d) => {
  // Show the backup's entries as "today" so the Food tab has content.
  const today = new Date();
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  d.stores.entries.forEach((e) => (e.date = key));
  await window.__plates.db.importAll(d);
}, data);
await page.reload();
const shot = async (name) => {
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(outDir, name + '.png') });
};
await page.goto(base + '#food');
await page.locator('#screen-food .plate').waitFor();
await shot('1-food');
await page.getByRole('button', { name: 'Add to Lunch' }).click();
await shot('2-add-food');
await page.locator('.sheet').last().locator('.row').first().getByRole('button').first().click();
await shot('3-amount');
await page.keyboard.press('Escape');
await page.keyboard.press('Escape');
await page.goto(base + '#train');
await shot('4-train');
await page.locator('.tpl-card', { hasText: 'Upper' }).getByRole('button', { name: 'Start' }).click();
const bench = page.locator('section.ex', { hasText: 'Bench Press' });
await bench.getByLabel('Set 1 done').click();
await bench.getByLabel('Set 2 weight').fill('190');
await bench.getByLabel('Set 2 reps').fill('8');
await bench.getByLabel('Set 2 done').click();
await shot('5-workout');
await page.goto(base + '#progress');
await page.locator('#screen-progress .row', { hasText: 'Bench Press' }).getByRole('button').click();
await shot('6-progress');
await page.goto(base + '#settings');
await shot('7-settings');
await browser.close();
console.log('saved to', outDir);
