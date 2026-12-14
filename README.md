# Plates: food and training log (PWA)

A fitness tracker you install on your iPhone from Safari. It works offline, and all data stays on the phone.

- **Food:** daily targets (2,400 kcal, 165 g protein, 285 g carbs, 67 g fat; edit them in Settings), five meals, search via Open Food Facts and USDA, barcode scanning, custom foods, recent and favorite foods with one-tap re-logging, and a calorie plate with macro bars.
- **Train:** sets, reps and weight for weighted and bodyweight lifts (bodyweight lifts log *added* weight, so 0 means bodyweight only, 45 means a 45 lb plate on the belt, and a negative number means assisted). Upper and Lower templates are included. Your last session shows while you log, and a rest timer starts when you check off a set.
- **Progress:** a chart per exercise (estimated max, heaviest set, volume, reps) and every session's sets.
- **Your data:** IndexedDB on the device. Back up exports one JSON file. Restore puts it back exactly.

The deployable app is the `docs/` folder: plain HTML, CSS and JavaScript, with no build step. Everything else (tests, tools, `node_modules`) is for development only.

---

## Food databases: what each one needs

| | Open Food Facts | USDA FoodData Central |
|---|---|---|
| Key | None | Free API key (optional: falls back to `DEMO_KEY`) |
| Used for | Text search and barcode lookups | Text search (generic foods first), plus a barcode fallback for US branded foods. Searches cover Foundation, SR Legacy and Branded foods: USDA's server rejects browser requests that include the Survey (FNDDS) set. |
| Limits | About 10 searches and 100 product lookups a minute per device | 1,000 requests an hour with your own key. `DEMO_KEY` allows about 10 an hour. |

**To set up USDA:**

1. Go to <https://fdc.nal.usda.gov/api-key-signup> (it's the api.data.gov sign-up form).
2. Enter your name and email. The key arrives by email within a minute.
3. In the app, open **Settings › Food search**, paste the key, and tap **Test key**.

The key is stored only on your phone, inside the app's database, and is included in your backups. It is never in the code you publish.

**When things go wrong:**

- **Offline:** search covers only foods saved on the phone, and the app tells you so.
- **No results:** each database says "No matches with nutrition data". Products with no nutrition at all are hidden.
- **Partial data:** if a product lacks some values (often calories or fat), it's marked **partial**. Missing values count as 0 until you tap **Fill in nutrition**. If only calories are missing, they're calculated from the macros, and the app says so.
- **Rate limits and bad keys:** you get a plain message naming the cause and the fix.

## Barcode scanning

iOS Safari has no `BarcodeDetector`, so the app ships its own decoder: zxing-cpp compiled to WebAssembly (`docs/vendor/`, about 1 MB). The service worker caches it, so **scanning works offline**. On browsers that do have a native detector (Chrome on Android), the app uses that instead.

There are three ways to scan, so one always works:

1. **Live camera.** This works in Safari and in Home Screen apps (iOS 13.4 and later). Hold the phone about a hand's width from the barcode; iPhone Pro cameras can't focus closer than that.
2. **Take photo.** This opens the iPhone camera app, which has its own autofocus and needs no camera permission for the page. Use it if the live view won't lock on.
3. **Type number.** Type the digits printed under the bars.

The lookup order is: foods saved on the phone, then Open Food Facts, then USDA. Each product found is saved, so scanning it again works offline. If no database has the product, you enter the label's numbers once, and every later scan finds it.

---

## Deploy for free with HTTPS: GitHub Pages

I recommend GitHub Pages over Netlify here. It's free with no usage meter, it serves the `docs/` folder directly with no build settings, and every change is versioned, so you can roll back. (Netlify's free plan now meters deploys and bandwidth with credits.) The one catch is that the repository must be public on a free account. That only exposes the app's code: your data never leaves your phone, and your USDA key isn't in the code.

### One-time setup (browser only, no command line)

1. Sign in at <https://github.com>, or create a free account.
2. Open <https://github.com/new>.
   - **Repository name:** `plates`. This becomes part of the URL.
   - Choose **Public**.
   - Leave "Add a README" unticked.
   - Click **Create repository**.
3. On the new, empty repository page, click **uploading an existing file**.
4. In File Explorer, open `C:\Users\ninja\fitness tracker`. Drag the **`docs` folder itself** onto the upload area, so the files land inside a `docs/` folder. You can also drag in `README.md`, but **don't drag `node_modules`**.
5. Scroll down and click **Commit changes**.
6. Go to the repository's **Settings › Pages**. Under **Build and deployment**:
   - **Source:** Deploy from a branch.
   - **Branch:** `main`, folder **`/docs`**.
   - Click **Save**.
7. Wait a minute and refresh that page. It shows **"Your site is live at https://YOUR-USERNAME.github.io/plates/"**. HTTPS is automatic.

**This is already done:** the app is live at <https://braeden8888.github.io/plates/>.

### Or with git (PowerShell)

Create the empty repository as in steps 1–2 above, then run:

```powershell
cd "C:\Users\ninja\fitness tracker"
```
```powershell
git init -b main
```
```powershell
git add .
```
```powershell
git commit -m "Plates fitness tracker"
```
```powershell
git remote add origin https://github.com/YOUR-USERNAME/plates.git
```
```powershell
git push -u origin main
```

A browser window asks you to sign in to GitHub the first time. Then do step 6 above.

### Install it on your iPhone

1. Open **Safari** and go to `https://YOUR-USERNAME.github.io/plates/`.
2. Tap the **Share** button (the square with an arrow), scroll down, and tap **Add to Home Screen**. If you see **Open as Web App**, leave it on. Tap **Add**.
3. Open **Plates** from the Home Screen, **while you're online**, and leave it open for a few seconds. The Home Screen app has its own storage, separate from Safari, and this first launch downloads everything it needs to run offline.
4. Check that offline works: turn on Airplane Mode, swipe the app away, and open it again. It should open with everything there.
5. Add your USDA key in **Settings › Food search**.
6. The first time you scan, allow camera access.
7. Make a first backup: **Settings › Back up › Save to Files…**, then choose iCloud Drive.

### Shipping an update later

1. Edit the files in `docs/`.
2. In `docs/sw.js`, change `const VERSION = '1.0.0'` to a new value, such as `'1.0.1'`. **If you forget this, phones keep the old version.**
3. Upload the changed files to the repository's `docs/` folder (Add file › Upload files), or `git commit` and `git push`.
4. Within about 10 minutes of the next time you open the app, a banner says **"A new version is ready."** Tap **Update**. Your data isn't touched: updates replace only the app's files, never the database.

### Netlify instead (if you prefer)

Sign in at <https://app.netlify.com/drop> and drag the `docs` folder onto the page. You get an `https://….netlify.app` address right away. To update, drag the folder onto the site's **Deploys** page again. The iPhone steps are the same.

---

## Your data and backups

- All data lives in IndexedDB on the phone. On every launch the app asks the browser to make storage persistent (`navigator.storage.persist()`), and **Settings › Your data** shows the result.
- Safari's 7-day storage cleanup applies to websites, not Home Screen apps you use. Still, **deleting the Home Screen icon deletes its data**, and iOS can clear storage if the phone runs critically low on space. That's why backups exist, and the Food tab reminds you if you haven't backed up in 14 days.
- **Back up** writes one JSON file with every store: food log, foods, favorites, workouts, templates, exercises, settings, and even a workout in progress. **Restore** checks the file first, then replaces everything in a single all-or-nothing transaction. A bad file changes nothing.
- Safari and the Home Screen app don't share data. To move data from one to the other, back up in one and restore in the other.

## iOS Safari limitations, and how the app handles them

| Limitation | What the app does |
|---|---|
| No `BarcodeDetector` in Safari | Bundles a WebAssembly zxing decoder, cached for offline use. Take photo and Type number are fallbacks. |
| Camera permission in Home Screen apps isn't always remembered between launches | iOS may ask again. If it's denied, the app explains how to fix it, and **Take photo** needs no permission. |
| JavaScript stops while the phone is locked or the app is in the background. Web apps can't schedule local notifications. | The rest timer stores the moment rest *ends*, not a countdown, so it's exact when you come back, even if iOS killed the app (tested). **Keep screen on during workouts** (Screen Wake Lock, which works in Home Screen apps from iOS 18.4) keeps the timer in view. A lock-screen alert would need a push server, so it isn't included. |
| No Vibration API on iOS | A light haptic tick through the iOS 18 switch-control behaviour, best effort. Visual cues always show. |
| Sounds can stop your music | The end-of-rest beep uses the Audio Session API in "ambient" mode where iOS supports it, so it mixes with your music. Like other ambient sounds, it's silent when the ring switch is on silent. |
| Downloads in Home Screen apps have been unreliable | Back up uses the Share sheet's **Save to Files…** first, and a plain download as a fallback. Restore uses the Files picker. |
| Home Screen apps resume without reloading, so updates could go unnoticed | The app checks for a new version on resume (at most every 10 min) and on **Settings › Check for update**. It applies the update only when you tap Update, so it never changes mid-workout. |
| No install prompt (`beforeinstallprompt`) on iOS | Settings shows "Add to Home Screen" instructions when the app isn't installed. |
| Launch screen and status bar | Generated launch images for 12 iPhone screen sizes. Translucent status bar, with safe-area padding for the notch and home indicator. |
| Keyboard covers bottom sheets. Inputs under 16 px zoom the page. | Sheets follow the visible viewport and keep their Save/Log button at the top. All inputs are 17 px. |
| IndexedDB connections can be dropped after long suspensions | The database layer reopens and retries once automatically. Writes use strict durability. |

## Development

```powershell
npm install
```
```powershell
npx playwright install chromium webkit
```
```powershell
npm run serve
```
`npm run serve` serves the app at <http://localhost:8080/plates/>, from a sub-path like GitHub Pages.

```powershell
npm test
```
`npm test` runs the unit tests, then the end-to-end suite in Chromium at iPhone size.

```powershell
node tests/e2e.mjs webkit
```
This runs the same suite in WebKit, Safari's engine. Playwright's Windows build of WebKit has no camera support, so the live-camera test is skipped there; the photo-scan test still runs the same decoder.

```powershell
node tests/live.mjs
```
This calls the real Open Food Facts and USDA APIs from a browser page, to check that they still answer and that the response formats still match.

```powershell
node tests/check-deploy.mjs https://braeden8888.github.io/plates/
```
This checks the deployed site: files served over HTTPS with the right types, the service worker installs, and the app opens with the network off. Add `webkit` at the end to run it in WebKit.

`npm run icons` regenerates every icon and launch image from `tools/make-icons.mjs`.

Third-party code: `docs/vendor/zxing-reader.js` and `zxing_reader.wasm` come from [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (MIT, wrapping zxing-cpp, Apache-2.0). See `docs/vendor/LICENSE-zxing-wasm.txt`.
