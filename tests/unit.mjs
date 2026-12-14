// Unit tests for the pure modules. Run: node tests/unit.mjs
import assert from 'node:assert/strict';
import * as N from '../docs/js/nutrition.js';
import * as L from '../docs/js/lift.js';

let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed++;
  } catch (e) {
    console.error('FAIL', name);
    throw e;
  }
};

test('OFF product with per-100g data', () => {
  const f = N.normalizeOFF({
    code: '3017624010701',
    product_name: 'Nutella',
    brands: 'Ferrero, Nutella',
    serving_size: '15 g',
    serving_quantity: 15,
    nutriments: { 'energy-kcal_100g': 539, proteins_100g: 6.3, carbohydrates_100g: 57.5, fat_100g: 30.9 },
  });
  assert.equal(f.id, 'off:3017624010701');
  assert.equal(f.brand, 'Ferrero');
  assert.deepEqual(f.basis, { amount: 100, unit: 'g' });
  assert.deepEqual(f.nutr, { kcal: 539, protein: 6.3, carbs: 57.5, fat: 30.9 });
  assert.deepEqual(f.missing, []);
  assert.equal(f.serving.amount, 15);
  const e = N.buildEntry(f, 2, 'serving');
  assert.equal(e.kcal, 161.7); // 30 g
  assert.equal(e.protein, 1.9);
});

test('OFF search hit with xx: brand and kJ only', () => {
  const f = N.normalizeOFF({
    code: '1',
    product_name: 'Greek Yogurt',
    brands: ['xx:chobani'],
    nutriments: { 'energy-kj_100g': 360.5, proteins_100g: 8.6, carbohydrates_100g: 3.9, fat_100g: 4 },
  });
  assert.equal(f.brand, 'Chobani');
  assert.equal(f.nutr.kcal, 86.2);
  assert.equal(f.estimated, false);
  assert.equal(f.serving, null);
  assert.deepEqual(N.unitOptions(f), [{ unit: 'g', label: 'g' }]);
  assert.deepEqual(N.defaultAmount(f), { qty: 100, unit: 'g' });
});

test('OFF partial data: calories estimated from macros, missing listed', () => {
  const f = N.normalizeOFF({ code: '2', product_name: 'Bar', nutriments: { proteins_100g: 20, carbohydrates_100g: 40, fat_100g: 10 } });
  assert.equal(f.nutr.kcal, 330);
  assert.equal(f.estimated, true);
  const g = N.normalizeOFF({ code: '3', product_name: 'Mystery', nutriments: { proteins_100g: 20 } });
  assert.deepEqual(g.missing, ['kcal', 'carbs', 'fat']);
  const e = N.buildEntry(g, 50, 'g');
  assert.equal(e.protein, 10);
  assert.equal(e.kcal, null);
  assert.deepEqual(e.missing, ['kcal', 'carbs', 'fat']);
  const none = N.normalizeOFF({ code: '4', nutriments: {} });
  assert.equal(none.name, 'Product 4');
  assert.equal(none.missing.length, 4);
});

test('OFF per-serving only and liquids', () => {
  const f = N.normalizeOFF({
    code: '5',
    product_name: 'Shake',
    serving_size: '330 ml',
    serving_quantity: 330,
    serving_quantity_unit: 'ml',
    nutriments: { 'energy-kcal_serving': 160, proteins_serving: 30, carbohydrates_serving: 6, fat_serving: 2 },
  });
  assert.deepEqual(f.basis, { amount: 1, unit: 'serving' });
  assert.equal(f.serving.unit, 'ml');
  assert.equal(N.massUnit(f), 'ml');
  assert.equal(N.buildEntry(f, 165, 'ml').protein, 15);
  assert.equal(N.buildEntry(f, 2, 'serving').kcal, 320);
});

test('USDA branded and SR Legacy', () => {
  const b = N.normalizeUSDA({
    fdcId: 2187885,
    description: 'CHICKEN BREAST',
    dataType: 'Branded',
    gtinUpc: '030034086411',
    brandName: 'GIANT EAGLE',
    servingSize: 284,
    servingSizeUnit: 'g',
    householdServingFullText: '1 CHICKEN BREAST',
    foodNutrients: [
      { nutrientNumber: '203', value: 20.4 },
      { nutrientNumber: '204', value: 8.1 },
      { nutrientNumber: '205', value: 1.06 },
      { nutrientNumber: '208', unitName: 'KCAL', value: 165 },
    ],
  });
  assert.equal(b.name, 'Chicken Breast');
  assert.equal(b.brand, 'Giant Eagle');
  assert.equal(b.serving.label, '1 chicken breast (284 g)');
  assert.equal(N.buildEntry(b, 1, 'serving').kcal, 468.6);
  const s = N.normalizeUSDA({
    fdcId: 173944,
    description: 'Bananas, raw',
    dataType: 'SR Legacy',
    foodNutrients: [
      { nutrientNumber: '268', value: 371 },
      { nutrientNumber: '205', value: 22.8 },
      { nutrientNumber: '203', value: 1.09 },
      { nutrientNumber: '204', value: 0.33 },
    ],
  });
  assert.equal(s.name, 'Bananas, raw');
  assert.equal(s.nutr.kcal, 88.7); // from kJ
});

test('custom food per serving with gram weight', () => {
  const f = { basis: { amount: 1, unit: 'serving' }, serving: { label: '1 scoop (31 g)', amount: 31, unit: 'g' }, nutr: { kcal: 120, protein: 24, carbs: 3, fat: 1.5 } };
  assert.deepEqual(N.unitOptions(f).map((o) => o.unit), ['serving', 'g']);
  assert.equal(N.buildEntry(f, 62, 'g').protein, 48);
  assert.equal(N.amountLabel(f, 2, 'serving'), '2 × 1 scoop (31 g)');
});

test('sum entries treats unknown as 0 and counts partial', () => {
  const t = N.sumEntries([
    { kcal: 100, protein: 10, carbs: 5, fat: 2, missing: [] },
    { kcal: null, protein: 20, carbs: null, fat: null, missing: ['kcal', 'carbs', 'fat'] },
  ]);
  assert.deepEqual(t, { kcal: 100, protein: 30, carbs: 5, fat: 2, partial: 1 });
});

test('barcodes', () => {
  assert.equal(N.validGTIN('3017624010701'), true);
  assert.equal(N.validGTIN('030034086411'), true);
  assert.equal(N.validGTIN('030034086412'), false);
  assert.equal(N.validGTIN('96385074'), true);
  assert.deepEqual(N.barcodeVariants('030034086411'), ['030034086411', '0030034086411']);
  assert.deepEqual(N.barcodeVariants('0030034086411'), ['0030034086411', '030034086411']);
  // UPC-E 04252614 expands to UPC-A 042100005264
  assert.equal(N.upcEtoA('04252614'), '042100005264');
  assert.deepEqual(N.barcodeVariants('04252614'), ['04252614', '042100005264', '0042100005264']);
});

test('e1RM, loads and formatting', () => {
  assert.equal(L.e1rm(100, 1), 100);
  assert.equal(Math.round(L.e1rm(185, 8)), 234);
  assert.equal(L.e1rm(0, 5), null);
  assert.equal(L.setLoad({ w: 45, r: 6 }, 'bodyweight', 180), 225);
  assert.equal(L.setLoad({ w: null, r: 10 }, 'bodyweight', null), null);
  assert.equal(L.fmtSet({ w: 45, r: 6 }, 'bodyweight'), 'BW+45 × 6');
  assert.equal(L.fmtSet({ w: -20, r: 8 }, 'bodyweight'), 'BW−20 × 8');
  assert.equal(L.fmtSet({ w: null, r: 12 }, 'bodyweight'), 'BW × 12');
  assert.equal(L.fmtSet({ w: 185, r: 8 }, 'weighted'), '185 × 8');
  assert.equal(L.roundW(L.convert(100, 'kg', 'lb')), 220.5);
  assert.equal(L.beats({ w: 185, r: 9 }, { w: 185, r: 8 }, 'weighted'), true);
  assert.equal(L.beats({ w: 180, r: 12 }, { w: 185, r: 8 }, 'weighted'), false);
  assert.equal(L.beats({ w: 0, r: 12 }, { w: 0, r: 10 }, 'bodyweight'), true);
  assert.equal(L.fmtDuration(3725000), '1:02:05');
});

test('history and last session', () => {
  const ws = [
    { id: 'a', startedAt: 1, finishedAt: 2, unit: 'lb', exercises: [{ exerciseId: 'dip', kind: 'bodyweight', sets: [{ w: 25, r: 8, done: true }, { w: 25, r: 7, done: true }] }] },
    { id: 'b', startedAt: 10, finishedAt: 11, unit: 'lb', exercises: [{ exerciseId: 'dip', kind: 'bodyweight', sets: [{ w: 35, r: 6, done: true }, { w: 45, r: 3, done: false }] }] },
    { id: 'c', startedAt: 20, finishedAt: null, unit: 'lb', exercises: [{ exerciseId: 'dip', kind: 'bodyweight', sets: [{ w: 90, r: 9, done: true }] }] },
  ];
  const last = L.lastSession(ws, 'dip', 15);
  assert.equal(last.at, 10);
  assert.deepEqual(last.sets, [{ w: 35, r: 6, done: true }]);
  assert.equal(L.lastSession(ws, 'dip', 5).at, 1);
  assert.equal(L.lastSession(ws, 'dip', 15, 'b').at, 1);
  const h = L.exerciseHistory(ws, 'dip', { unit: 'lb', bodyweight: 180 });
  assert.equal(h.length, 2);
  assert.equal(h[0].topW, 25);
  assert.equal(h[1].totalReps, 6);
  assert.ok(Array.isArray(h[1].sets) && h[1].sets.length === 1, 'history keeps the set list');
  assert.equal(h[1].setCount, 1);
  assert.equal(Math.round(h[1].e1rm), Math.round(215 * 1.2));
  const kg = L.exerciseHistory(ws, 'dip', { unit: 'kg', bodyweight: null });
  assert.equal(L.roundW(kg[1].topW), 15.9);
  assert.equal(kg[1].e1rm, null);
  assert.equal(kg[1].volume, 6); // reps only without bodyweight
});

console.log(`unit: ${passed} passed`);
