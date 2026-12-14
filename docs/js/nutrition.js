// Pure nutrition logic: turning Open Food Facts / USDA records into one food
// shape, scaling a food to an amount, and adding up a day. No DOM, no storage,
// so it runs (and is tested) in Node too.

export const MACROS = ['kcal', 'protein', 'carbs', 'fat'];
export const MACRO_LABEL = { kcal: 'Calories', protein: 'Protein', carbs: 'Carbs', fat: 'Fat' };

export function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).trim().replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export const round1 = (n) => Math.round(n * 10) / 10;

export function kcalFromMacros(p, c, f) {
  if (p == null || c == null || f == null) return null;
  return round1(4 * p + 4 * c + 9 * f);
}

// Normalise four nutrient values. Calories come from kcal, else kJ, else the
// macros (and are then flagged as estimated). Anything still unknown stays
// null and is listed in `missing` so the UI can say so instead of showing 0.
export function completeNutr({ kcal, kj, protein, carbs, fat }) {
  let k = num(kcal);
  let estimated = false;
  const kjN = num(kj);
  if (k == null && kjN != null) k = round1(kjN / 4.184);
  const nutr = { kcal: k, protein: num(protein), carbs: num(carbs), fat: num(fat) };
  for (const m of MACROS) if (nutr[m] != null) nutr[m] = round1(Math.max(0, nutr[m]));
  if (nutr.kcal == null) {
    const e = kcalFromMacros(nutr.protein, nutr.carbs, nutr.fat);
    if (e != null) {
      nutr.kcal = e;
      estimated = true;
    }
  }
  const missing = MACROS.filter((m) => nutr[m] == null);
  return { nutr, missing, estimated };
}

const known = (n) => MACROS.filter((m) => n.nutr[m] != null).length;

export function titleCase(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/(^|[\s\-/(&,])([a-z])/g, (_, a, b) => a + b.toUpperCase());
}

function cleanText(s) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t || null;
}

// "Ferrero, Nutella" or ["xx:Chobani"] -> "Ferrero" / "Chobani"
export function cleanBrand(b) {
  const first = Array.isArray(b) ? b[0] : String(b || '').split(',')[0];
  const t = cleanText(String(first || '').replace(/^[a-z]{2}:/, ''));
  if (!t) return null;
  const shouting = t === t.toUpperCase() && t.length > 4;
  return t === t.toLowerCase() || shouting ? titleCase(t) : t;
}

const isLiquidUnit = (u) => /^(ml|mlt|cl|l|fl ?oz)$/i.test(String(u || '').trim());

// Open Food Facts product (API v2 product endpoint or search hit).
export function normalizeOFF(p) {
  if (!p) return null;
  const n = p.nutriments || {};
  const code = cleanText(p.code);
  const per100 = completeNutr({
    kcal: n['energy-kcal_100g'],
    kj: n['energy-kj_100g'] ?? n.energy_100g,
    protein: n.proteins_100g,
    carbs: n.carbohydrates_100g,
    fat: n.fat_100g,
  });
  const perServing = completeNutr({
    kcal: n['energy-kcal_serving'],
    kj: n['energy-kj_serving'] ?? n.energy_serving,
    protein: n.proteins_serving,
    carbs: n.carbohydrates_serving,
    fat: n.fat_serving,
  });
  const liquid =
    isLiquidUnit(p.serving_quantity_unit) ||
    /\d\s*(ml|cl|l)\b/i.test(String(p.serving_size || '')) && !/\d\s*g\b/i.test(String(p.serving_size || ''));
  const unit = liquid ? 'ml' : 'g';
  const servingQty = num(p.serving_quantity);
  const servingLabel = cleanText(p.serving_size);
  const serving =
    servingQty && servingQty > 0
      ? { label: servingLabel || `1 serving (${servingQty} ${unit})`, amount: round1(servingQty), unit }
      : null;

  // Prefer per-100 data; fall back to per-serving when that is all there is.
  let basis, chosen;
  if (known(per100) >= known(perServing) && known(per100) > 0) {
    basis = { amount: 100, unit };
    chosen = per100;
  } else if (known(perServing) > 0) {
    basis = { amount: 1, unit: 'serving' };
    chosen = perServing;
  } else {
    basis = { amount: 100, unit };
    chosen = per100; // everything missing; the UI asks for numbers
  }
  const name = cleanText(p.product_name || p.product_name_en || p.generic_name || p.generic_name_en);
  return {
    id: code ? `off:${code}` : `off:${Math.random().toString(36).slice(2)}`,
    source: 'off',
    sourceId: code,
    name: name || (code ? `Product ${code}` : 'Unnamed product'),
    brand: cleanBrand(p.brands),
    barcode: code || null,
    basis,
    serving: serving || (basis.unit === 'serving' ? { label: servingLabel || '1 serving', amount: null, unit } : null),
    nutr: chosen.nutr,
    missing: chosen.missing,
    estimated: chosen.estimated,
  };
}

// USDA FoodData Central search result (any data type). Search results report
// nutrients per 100 g (or 100 ml for branded liquids).
export function normalizeUSDA(f) {
  if (!f) return null;
  const byNum = {};
  for (const x of f.foodNutrients || []) {
    const key = String(x.nutrientNumber ?? x.number ?? '');
    const val = x.value ?? x.amount;
    if (key && byNum[key] == null && val != null) byNum[key] = val;
  }
  const c = completeNutr({
    kcal: byNum['208'] ?? byNum['958'] ?? byNum['957'],
    kj: byNum['268'],
    protein: byNum['203'],
    carbs: byNum['205'],
    fat: byNum['204'],
  });
  const branded = f.dataType === 'Branded';
  const sUnitRaw = String(f.servingSizeUnit || '').toLowerCase();
  const sUnit = ['ml', 'mlt'].includes(sUnitRaw) ? 'ml' : ['g', 'grm'].includes(sUnitRaw) ? 'g' : null;
  const unit = branded && sUnit === 'ml' ? 'ml' : 'g';
  let serving = null;
  const sSize = num(f.servingSize);
  if (sSize && sUnit) {
    const hh = cleanText(f.householdServingFullText);
    serving = {
      label: hh ? `${hh.toLowerCase()} (${round1(sSize)} ${sUnit})` : `${round1(sSize)} ${sUnit}`,
      amount: round1(sSize),
      unit: sUnit,
    };
  } else if (Array.isArray(f.foodMeasures)) {
    const m = f.foodMeasures.find(
      (m) => num(m.gramWeight) > 0 && m.disseminationText && !/quantity not specified/i.test(m.disseminationText),
    );
    if (m) serving = { label: `${m.disseminationText} (${round1(num(m.gramWeight))} g)`, amount: round1(num(m.gramWeight)), unit: 'g' };
  }
  const desc = cleanText(f.description) || 'Unnamed food';
  return {
    id: `usda:${f.fdcId}`,
    source: 'usda',
    sourceId: String(f.fdcId),
    name: branded || desc === desc.toUpperCase() ? titleCase(desc) : desc,
    brand: cleanBrand(f.brandName || f.brandOwner),
    barcode: cleanText(f.gtinUpc),
    basis: { amount: 100, unit },
    serving,
    nutr: c.nutr,
    missing: c.missing,
    estimated: c.estimated,
  };
}

// The unit the food can be weighed in (g or ml), if any.
export function massUnit(food) {
  if (food.basis.unit !== 'serving') return food.basis.unit;
  if (food.serving && food.serving.amount > 0) return food.serving.unit || 'g';
  return null;
}

export function unitOptions(food) {
  const opts = [];
  const servingOk = food.basis.unit === 'serving' || (food.serving && food.serving.amount > 0);
  if (servingOk) opts.push({ unit: 'serving', label: 'servings' });
  const mu = massUnit(food);
  if (mu) opts.push({ unit: mu, label: mu });
  return opts;
}

export function defaultAmount(food) {
  if (food.lastUnit && unitOptions(food).some((o) => o.unit === food.lastUnit) && food.lastQty > 0) {
    return { qty: food.lastQty, unit: food.lastUnit };
  }
  if (food.basis.unit === 'serving' || (food.serving && food.serving.amount > 0)) return { qty: 1, unit: 'serving' };
  return { qty: 100, unit: food.basis.unit };
}

// Multiplier that turns the food's basis nutrients into `qty` of `unit`.
export function factorFor(food, qty, unit) {
  const b = food.basis;
  const q = num(qty);
  if (q == null || q < 0) return null;
  if (unit === 'serving') {
    if (b.unit === 'serving') return q / (b.amount || 1);
    if (food.serving && food.serving.amount > 0) return (q * food.serving.amount) / b.amount;
    return null;
  }
  if (b.unit === 'serving') {
    if (food.serving && food.serving.amount > 0) return q / food.serving.amount / (b.amount || 1);
    return null;
  }
  return q / b.amount;
}

export function scaleNutr(nutr, factor) {
  const o = {};
  for (const m of MACROS) o[m] = nutr[m] == null || factor == null ? null : round1(nutr[m] * factor);
  return o;
}

// What a diary entry stores: the numbers for this amount plus a snapshot of
// the food, so editing or deleting the food later never rewrites history.
export function buildEntry(food, qty, unit, extra = {}) {
  const factor = factorFor(food, qty, unit);
  const n = scaleNutr(food.nutr, factor);
  return {
    ...extra,
    foodId: food.id,
    name: food.name,
    brand: food.brand || null,
    qty: num(qty),
    unit,
    kcal: n.kcal,
    protein: n.protein,
    carbs: n.carbs,
    fat: n.fat,
    missing: MACROS.filter((m) => n[m] == null),
    snap: { basis: food.basis, serving: food.serving || null, nutr: food.nutr },
  };
}

export function sumEntries(entries) {
  const t = { kcal: 0, protein: 0, carbs: 0, fat: 0, partial: 0 };
  for (const e of entries) {
    for (const m of MACROS) t[m] += e[m] || 0;
    if (e.missing && e.missing.length) t.partial++;
  }
  for (const m of MACROS) t[m] = round1(t[m]);
  return t;
}

export function amountLabel(food, qty, unit) {
  if (unit === 'serving') {
    const q = num(qty);
    const s = food.serving && food.serving.label;
    if (s) return q === 1 ? s : `${fmtQty(q)} × ${s}`;
    return `${fmtQty(q)} serving${q === 1 ? '' : 's'}`;
  }
  return `${fmtQty(qty)} ${unit}`;
}

export function fmtQty(q) {
  const n = num(q);
  if (n == null) return '';
  return String(round1(n)).replace(/\.0$/, '');
}

// EAN-8 / UPC-A / EAN-13 / GTIN-14 check digit.
export function validGTIN(code) {
  if (!/^\d+$/.test(code) || ![8, 12, 13, 14].includes(code.length)) return false;
  const digits = code.split('').map(Number);
  const check = digits.pop();
  let sum = 0;
  digits.reverse().forEach((d, i) => {
    sum += d * (i % 2 === 0 ? 3 : 1);
  });
  return (10 - (sum % 10)) % 10 === check;
}

// The same product can be printed as UPC-A (12) or EAN-13 with a leading 0.
export function barcodeVariants(code) {
  const c = String(code || '').replace(/\D/g, '');
  if (!c) return [];
  const set = new Set([c]);
  if (c.length === 12) set.add('0' + c);
  if (c.length === 13 && c.startsWith('0')) set.add(c.slice(1));
  if (c.length === 14 && c.startsWith('0')) {
    set.add(c.slice(1));
    if (c.startsWith('00')) set.add(c.slice(2));
  }
  if (c.length === 8) {
    const a = upcEtoA(c);
    if (a) {
      set.add(a);
      set.add('0' + a);
    }
  }
  return [...set];
}

// Zero-suppressed UPC-E (8 digits) to the full 12-digit UPC-A it stands for.
export function upcEtoA(e) {
  if (!/^[01]\d{7}$/.test(e)) return null;
  const ns = e[0], d = e.slice(1, 7), check = e[7], last = d[5];
  let body;
  if ('012'.includes(last)) body = d[0] + d[1] + last + '0000' + d[2] + d[3] + d[4];
  else if (last === '3') body = d[0] + d[1] + d[2] + '00000' + d[3] + d[4];
  else if (last === '4') body = d[0] + d[1] + d[2] + d[3] + '00000' + d[4];
  else body = d[0] + d[1] + d[2] + d[3] + d[4] + '0000' + last;
  const a = ns + body + check;
  return validGTIN(a) ? a : null;
}

export const stripZeros = (c) => String(c || '').replace(/^0+/, '');
