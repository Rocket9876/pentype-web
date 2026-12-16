/* ============================================================
   store.js — Persistenz in IndexedDB.

   Zwei Stores:
     sets  — Handschrift-Sets   { id, name, groups, custom, glyphs, createdAt, updatedAt }
     docs  — Dokumente          { id, title, text, settings, annotations, seed, ... }

   glyphs: { "a": [ {strokes, advance, lsb}, … ] }   (mehrere Varianten je Zeichen)
   ============================================================ */

const DB_NAME = 'pentype';
const DB_VERSION = 1;

/*
 * Die App hieß in ihrer ersten Fassung anders. Wer damals schon Zeichen
 * geschrieben hat, hätte sie beim Umbenennen verloren, weil IndexedDB
 * nach Namen getrennt speichert. Deshalb wird die alte Datenbank beim
 * ersten Start einmalig übernommen — und nur dann, wenn die neue leer ist.
 */
const LEGACY_DB = 'tinte';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sets')) db.createObjectStore('sets', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise.then(async (db) => { await adoptLegacy(db); return db; });
}

/** Einmalige Übernahme aus der Datenbank unter dem alten Namen. */
async function adoptLegacy(db) {
  try {
    const already = await new Promise((res) => {
      const t = db.transaction('sets', 'readonly').objectStore('sets').count();
      t.onsuccess = () => res(t.result > 0);
      t.onerror = () => res(true);
    });
    if (already) return;

    // Nur öffnen, wenn es die alte Datenbank überhaupt gibt.
    if (indexedDB.databases) {
      const list = await indexedDB.databases().catch(() => []);
      if (!list.some((d) => d.name === LEGACY_DB)) return;
    }

    const old = await new Promise((res) => {
      const q = indexedDB.open(LEGACY_DB);
      // Ein open() auf einen unbekannten Namen LEGT die Datenbank AN. Wo
      // browserseitig nicht vorab geprüft werden kann, brechen wir hier ab,
      // statt eine leere Altlast zu hinterlassen.
      q.onupgradeneeded = () => { try { q.transaction.abort(); } catch { /* egal */ } };
      q.onsuccess = () => res(q.result);
      q.onerror = () => res(null);
      q.onblocked = () => res(null);
    });
    if (!old) return;

    for (const store of ['sets', 'docs']) {
      if (!old.objectStoreNames.contains(store)) continue;
      const rows = await new Promise((res) => {
        const q = old.transaction(store, 'readonly').objectStore(store).getAll();
        q.onsuccess = () => res(q.result || []);
        q.onerror = () => res([]);
      });
      if (!rows.length) continue;
      await new Promise((res) => {
        const t = db.transaction(store, 'readwrite');
        const os = t.objectStore(store);
        for (const row of rows) os.put(row);
        t.oncomplete = () => res();
        t.onerror = () => res();
      });
    }
    old.close();
  } catch { /* im Zweifel lieber ohne Übernahme starten als gar nicht */ }
}

async function tx(store, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const os = t.objectStore(store);
    let result;
    try { result = fn(os); } catch (e) { reject(e); return; }
    t.oncomplete = () => resolve(result && result.__req ? result.__req.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const wrap = (req) => ({ __req: req });

export const db = {
  async all(store) {
    return tx(store, 'readonly', (os) => wrap(os.getAll()));
  },
  async get(store, id) {
    return tx(store, 'readonly', (os) => wrap(os.get(id)));
  },
  async put(store, value) {
    await tx(store, 'readwrite', (os) => os.put(value));
    return value;
  },
  async del(store, id) {
    return tx(store, 'readwrite', (os) => os.delete(id));
  },
};

/* ---------- Kleinkram ---------- */

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** Aktives Set / letztes Dokument merken (klein genug für localStorage). */
export const prefs = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem('pentype:' + key)
        ?? localStorage.getItem('tinte:' + key);   // alter Name
      return v === null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('pentype:' + key, JSON.stringify(value)); } catch { /* voll oder privat */ }
  },
  /*
   * Wirklich entfernen, nicht auf null setzen.
   *
   * set(key, null) hinterlässt die Zeichenkette "null" im Speicher. Zum
   * Lesen macht das keinen Unterschied, beim Nachsehen von außen aber
   * sehr wohl — ein abgelaufenes Zugangs-Token soll weg sein und nicht
   * als Leiche herumliegen.
   */
  weg(key) {
    try {
      localStorage.removeItem('pentype:' + key);
      localStorage.removeItem('tinte:' + key);
    } catch { /* privat */ }
  },
};
