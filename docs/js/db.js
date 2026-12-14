// IndexedDB storage. Everything the app knows lives here, on the device.
//
// Schema changes: bump DB_VERSION and add an `if (oldVersion < N)` block to
// upgrade(). Never delete a store or index that holds user data; app updates
// only ever add to the schema, so an update cannot wipe anything.

export const DB_NAME = 'plates';
export const DB_VERSION = 1;
export const STORES = ['kv', 'foods', 'entries', 'exercises', 'templates', 'workouts'];
export const BACKUP_APP = 'plates-fitness';
export const BACKUP_FORMAT = 1;

function upgrade(db, oldVersion) {
  if (oldVersion < 1) {
    db.createObjectStore('kv', { keyPath: 'key' });
    const foods = db.createObjectStore('foods', { keyPath: 'id' });
    foods.createIndex('barcode', 'barcode');
    foods.createIndex('lastUsed', 'lastUsed');
    const entries = db.createObjectStore('entries', { keyPath: 'id' });
    entries.createIndex('date', 'date');
    db.createObjectStore('exercises', { keyPath: 'id' });
    db.createObjectStore('templates', { keyPath: 'id' });
    const workouts = db.createObjectStore('workouts', { keyPath: 'id' });
    workouts.createIndex('startedAt', 'startedAt');
  }
}

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      dbPromise = null;
      return reject(e);
    }
    req.onupgradeneeded = (e) => upgrade(req.result, e.oldVersion);
    req.onsuccess = () => {
      const db = req.result;
      // Another tab (or a newer version of the app) wants to upgrade: let it.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      // iOS can drop the connection while the app is in the background.
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
    req.onblocked = () => console.warn('IndexedDB upgrade blocked by another open tab');
  });
  return dbPromise;
}

function reqP(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// Run `fn(tx)` in a transaction and resolve with its result once the
// transaction has committed (so a resolved write is on disk). Retries once on
// a stale connection, which iOS produces after long suspensions.
async function run(stores, mode, fn) {
  for (let attempt = 0; ; attempt++) {
    const db = await openDB();
    try {
      return await new Promise((resolve, reject) => {
        const tx = mode === 'readwrite' ? db.transaction(stores, mode, { durability: 'strict' }) : db.transaction(stores, mode);
        let value, failed = null;
        tx.oncomplete = () => (failed ? reject(failed) : resolve(value));
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(failed || tx.error || new DOMException('Transaction aborted', 'AbortError'));
        let out;
        try {
          out = fn(tx); // synchronously, while the transaction is active
        } catch (err) {
          out = Promise.reject(err);
        }
        Promise.resolve(out).then(
            (v) => (value = v),
            (err) => {
              failed = err;
              try {
                tx.abort();
              } catch {}
            },
          );
      });
    } catch (e) {
      const stale = e && (e.name === 'InvalidStateError' || e.name === 'UnknownError');
      if (stale && attempt === 0) {
        dbPromise = null;
        continue;
      }
      throw e;
    }
  }
}

// All helpers below issue their requests synchronously inside fn(tx).

export const get = (store, key) => run([store], 'readonly', (tx) => reqP(tx.objectStore(store).get(key)));
export const getAll = (store) => run([store], 'readonly', (tx) => reqP(tx.objectStore(store).getAll()));
export const getAllByIndex = (store, index, query) =>
  run([store], 'readonly', (tx) => reqP(tx.objectStore(store).index(index).getAll(query)));
export const put = (store, value) => run([store], 'readwrite', (tx) => reqP(tx.objectStore(store).put(value)));
export const del = (store, key) => run([store], 'readwrite', (tx) => reqP(tx.objectStore(store).delete(key)));
export const putMany = (store, values) =>
  run([store], 'readwrite', (tx) => {
    const s = tx.objectStore(store);
    return Promise.all(values.map((v) => reqP(s.put(v))));
  });

// Several writes across stores, all-or-nothing. ops: [{store, put}|{store, del}]
export const batch = (ops) =>
  run([...new Set(ops.map((o) => o.store))], 'readwrite', (tx) =>
    Promise.all(ops.map((o) => reqP(o.del !== undefined ? tx.objectStore(o.store).delete(o.del) : tx.objectStore(o.store).put(o.put)))),
  );

export async function kvGet(key, fallback = null) {
  const row = await get('kv', key);
  return row ? row.value : fallback;
}
export const kvSet = (key, value) => put('kv', { key, value });
export const kvDel = (key) => del('kv', key);

// ---------- Backup ----------

// One consistent snapshot of every store. Records come back in key order, so
// exporting the same data twice gives identical output.
export async function exportAll() {
  const stores = await run(STORES, 'readonly', (tx) =>
    Promise.all(STORES.map((s) => reqP(tx.objectStore(s).getAll()))).then((lists) =>
      Object.fromEntries(STORES.map((s, i) => [s, lists[i]])),
    ),
  );
  return { app: BACKUP_APP, format: BACKUP_FORMAT, dbVersion: DB_VERSION, exportedAt: new Date().toISOString(), stores };
}

export function validateBackup(data) {
  if (!data || typeof data !== 'object') throw new Error('This file is not a backup from this app.');
  if (data.app !== BACKUP_APP) throw new Error('This file is not a backup from this app.');
  if (!(data.format >= 1)) throw new Error('This backup is missing its format version.');
  if (data.format > BACKUP_FORMAT) throw new Error('This backup was made by a newer version of the app. Update the app, then import again.');
  if (!data.stores || typeof data.stores !== 'object') throw new Error('This backup has no data in it.');
  const keyPath = { kv: 'key' };
  for (const s of STORES) {
    const rows = data.stores[s] ?? [];
    if (!Array.isArray(rows)) throw new Error(`The backup's "${s}" section is damaged.`);
    const kp = keyPath[s] || 'id';
    for (const r of rows) {
      if (!r || typeof r !== 'object' || r[kp] == null) throw new Error(`The backup's "${s}" section has a record without an ${kp}.`);
    }
  }
  return true;
}

// Replace everything with the backup's contents in one transaction: if any
// record fails, nothing on the device changes.
export async function importAll(data) {
  validateBackup(data);
  await run(STORES, 'readwrite', (tx) => {
    const reqs = [];
    for (const s of STORES) {
      const os = tx.objectStore(s);
      reqs.push(reqP(os.clear()));
      for (const r of data.stores[s] || []) reqs.push(reqP(os.put(r)));
    }
    return Promise.all(reqs);
  });
}

export const wipeAll = () =>
  run(STORES, 'readwrite', (tx) => Promise.all(STORES.map((s) => reqP(tx.objectStore(s).clear()))));

export function counts(data) {
  const s = data.stores || {};
  return {
    entries: (s.entries || []).length,
    foods: (s.foods || []).length,
    workouts: (s.workouts || []).filter((w) => w.finishedAt).length,
    templates: (s.templates || []).length,
  };
}

// ---------- IDs ----------
export function uid() {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}
