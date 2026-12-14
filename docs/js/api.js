// Food database clients: Open Food Facts (no key) and USDA FoodData Central
// (free API key; DEMO_KEY works but allows only a few requests an hour).
// Every failure becomes an ApiError with a `kind` the UI can explain.
import { normalizeOFF, normalizeUSDA, barcodeVariants, stripZeros } from './nutrition.js';
import { settings } from './state.js';

const OFF_FIELDS = [
  'code',
  'product_name',
  'product_name_en',
  'generic_name',
  'brands',
  'nutriments',
  'serving_size',
  'serving_quantity',
  'serving_quantity_unit',
  'quantity',
].join(',');

export class ApiError extends Error {
  // kind: offline | network | timeout | auth | rate | server
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

export const usdaKey = () => (settings.usdaKey || '').trim() || 'DEMO_KEY';

// One GET with a timeout. Transient failures (a dropped connection, a 5xx, or
// the bare HTML "400 Bad Request" USDA's front server sometimes returns) are
// retried once before giving up.
async function getJSON(url, source, timeout = 10000) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await getJSONOnce(url, source, timeout);
    } catch (e) {
      if (!(e instanceof ApiError) || !e.transient || attempt >= 1 || navigator.onLine === false) throw e;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
}

async function getJSONOnce(url, source, timeout) {
  if (navigator.onLine === false) throw new ApiError('offline', "You're offline.");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let res;
  try {
    res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
  } catch (e) {
    if (e.name === 'AbortError') throw new ApiError('timeout', `${source} took too long to answer.`);
    if (navigator.onLine === false) throw new ApiError('offline', "You're offline.");
    throw transient(new ApiError('network', `Couldn't reach ${source}.`));
  } finally {
    clearTimeout(timer);
  }
  let body = null;
  try {
    body = await res.json();
  } catch {}
  if (res.status === 404) return { status: 404, body };
  if (res.status === 429) throw new ApiError('rate', `${source} is limiting requests right now. Try again in a little while.`);
  if (res.status === 401 || res.status === 403) {
    throw new ApiError('auth', source === 'USDA' ? 'USDA rejected the API key. Check it in Settings.' : `${source} refused the request.`);
  }
  if (!res.ok) {
    const err = new ApiError('server', `${source} had a problem (error ${res.status}).`);
    throw res.status >= 500 || (res.status === 400 && body == null) ? transient(err) : err;
  }
  if (body == null) throw transient(new ApiError('server', `${source} sent a response the app couldn't read.`));
  return { status: res.status, body };
}

function transient(err) {
  err.transient = true;
  return err;
}

const hasAnyNutrition = (f) => f && f.missing.length < 4;

// ---------- Search ----------

export async function searchOFF(query) {
  const url = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(query)}&page_size=24&langs=en&fields=${OFF_FIELDS}`;
  const { body } = await getJSON(url, 'Open Food Facts');
  const hits = (body && body.hits) || [];
  return hits.map(normalizeOFF).filter(hasAnyNutrition);
}

export async function searchUSDA(query) {
  // "Survey (FNDDS)" is left out on purpose: USDA's front server answers a
  // bare 400 to browser requests that include it (curl gets through).
  const types = encodeURIComponent('Foundation,SR Legacy,Branded');
  const url = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(usdaKey())}&query=${encodeURIComponent(query)}&pageSize=25&dataType=${types}`;
  const { body } = await getJSON(url, 'USDA');
  const foods = ((body && body.foods) || []).map(normalizeUSDA).filter(hasAnyNutrition);
  // Generic foods (chicken breast, raw) before branded products.
  const generic = foods.filter((f) => !f.brand);
  const branded = foods.filter((f) => f.brand);
  return [...generic, ...branded];
}

// ---------- Barcode ----------

export async function offByBarcode(code) {
  for (const v of barcodeVariants(code)) {
    const { status, body } = await getJSON(
      `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(v)}.json?fields=${OFF_FIELDS}`,
      'Open Food Facts',
    );
    if (status !== 404 && body && body.status === 1 && body.product) {
      const food = normalizeOFF({ ...body.product, code: body.product.code || v });
      food.barcode = code;
      return food;
    }
  }
  return null;
}

export async function usdaByBarcode(code) {
  const url = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(usdaKey())}&query=${encodeURIComponent(code)}&pageSize=10&dataType=Branded`;
  const { body } = await getJSON(url, 'USDA');
  const want = stripZeros(code);
  const hit = ((body && body.foods) || []).find((f) => stripZeros(f.gtinUpc) === want);
  if (!hit) return null;
  const food = normalizeUSDA(hit);
  food.barcode = code;
  return food;
}

// Checks a USDA key with one small request. Resolves true, or throws ApiError.
export async function testUSDAKey(key) {
  const url = `https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(key)}&query=apple&pageSize=1`;
  await getJSON(url, 'USDA');
  return true;
}
