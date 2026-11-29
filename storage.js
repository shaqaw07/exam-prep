'use strict';
/* Exam Prep v2.2.1 Mobile: storage in IndexedDB with an in-memory copy, so the page keeps the same synchronous
   load/save calls as the desktop app. Every save starts its IndexedDB write immediately (nothing is delayed),
   which matters on iPhone where a page can be closed without warning. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MobileStore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DB_NAME = 'examprep-mobile';
  const STORE = 'kv';
  const ROTATE_MS = 6 * 3600 * 1000; // an automatic snapshot of the previous data at most every 6 hours
  const SNAPSHOTS = ['bak1', 'bak2', 'bak3'];
  const KEEP_RAW = 5;

  function openDb(idb) {
    return new Promise((resolve, reject) => {
      const r = idb.open(DB_NAME, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('Could not open storage'));
      r.onblocked = () => reject(new Error('Storage is blocked by another tab'));
    });
  }
  function readAll(db) {
    return new Promise((resolve, reject) => {
      const out = {};
      const c = db.transaction(STORE, 'readonly').objectStore(STORE).openCursor();
      c.onsuccess = () => { const cur = c.result; if (cur) { out[cur.key] = cur.value; cur.continue(); } else resolve(out); };
      c.onerror = () => reject(c.error || new Error('Could not read storage'));
    });
  }
  function validText(t) {
    if (typeof t !== 'string') return false;
    try { const d = JSON.parse(t); return !!d && typeof d === 'object'; } catch (e) { return false; }
  }

  // Resolves to a store, or null when IndexedDB is not available (the page then uses its own localStorage fallback).
  async function init(opts) {
    const o = opts || {};
    const idb = o.indexedDB || (typeof indexedDB !== 'undefined' ? indexedDB : null);
    if (!idb) return null;
    const db = await openDb(idb);
    const data = await readAll(db);
    return makeStore(db, data, o, idb);
  }

  function makeStore(initialDb, data, o, idb) {
    let db = initialDb;
    const now = o.now || (() => Date.now());
    const nav = o.navigator || (typeof navigator !== 'undefined' ? navigator : null);
    const cache = { db: data.db == null ? null : data.db, meta: data.meta && typeof data.meta === 'object' ? data.meta : {} };
    SNAPSHOTS.forEach((k) => { cache[k] = data[k] == null ? null : data[k]; });
    let rawKeys = Object.keys(data).filter((k) => k.indexOf('raw:') === 0).sort();
    let lastError = null;
    const inflight = new Set();

    function reopen() { if (idb) openDb(idb).then((d) => { db = d; }).catch(() => {}); }
    function write(ops) {
      try {
        const tx = db.transaction(STORE, 'readwrite');
        const st = tx.objectStore(STORE);
        ops.forEach((op) => { if (op[0] === 'put') st.put(op[2], op[1]); else st.delete(op[1]); });
        const p = new Promise((resolve) => {
          tx.oncomplete = () => { lastError = null; resolve(true); };
          tx.onerror = () => { lastError = tx.error || new Error('write failed'); resolve(false); };
          tx.onabort = () => { lastError = tx.error || new Error('write aborted'); resolve(false); };
        });
        inflight.add(p); p.then(() => inflight.delete(p));
      } catch (e) { lastError = e; reopen(); }
    }

    const store = {
      kind: 'idb',
      loadSync() {
        const t = cache.db;
        if (t == null) {
          for (const k of SNAPSHOTS) if (validText(cache[k])) return { status: 'recovered', text: cache[k], recoveredFrom: k, mainFileExisted: false };
          return { status: 'empty', text: null };
        }
        if (validText(t)) return { status: 'ok', text: t };
        for (const k of SNAPSHOTS) if (validText(cache[k])) return { status: 'recovered', text: cache[k], recoveredFrom: k, mainFileExisted: true };
        return { status: 'corrupt', text: null };
      },
      saveSync(text) {
        if (typeof text !== 'string' || !text) return { ok: false, error: 'Nothing to save' };
        const ops = [];
        const t = now();
        const old = cache.db;
        if (old && old !== text && validText(old) && t - (cache.meta.lastRotateAt || 0) >= ROTATE_MS) {
          cache.bak3 = cache.bak2; cache.bak2 = cache.bak1; cache.bak1 = old;
          SNAPSHOTS.forEach((k) => { if (cache[k] != null) ops.push(['put', k, cache[k]]); });
          cache.meta = Object.assign({}, cache.meta, { lastRotateAt: t });
          ops.push(['put', 'meta', cache.meta]);
        }
        cache.db = text;
        ops.push(['put', 'db', text]);
        const previous = lastError;
        write(ops);
        return previous ? { ok: false, error: String(previous && previous.message || previous) } : { ok: true };
      },
      backupRawSync(name, text) {
        const key = 'raw:' + String(t0(now())).padStart(15, '0') + ':' + name;
        const ops = [['put', key, text]];
        rawKeys.push(key);
        while (rawKeys.length > KEEP_RAW) ops.push(['del', rawKeys.shift()]);
        write(ops);
        return lastError ? { ok: false, error: String(lastError.message || lastError) } : { ok: true };
      },
      getMeta() { return Object.assign({}, cache.meta); },
      setMeta(patch) { cache.meta = Object.assign({}, cache.meta, patch); write([['put', 'meta', cache.meta]]); },
      snapshotCount() { return SNAPSHOTS.filter((k) => validText(cache[k])).length; },
      flush() { return Promise.all(Array.from(inflight)); },
      async usage() {
        try { if (nav && nav.storage && nav.storage.estimate) return await nav.storage.estimate(); } catch (e) { /* ignore */ }
        return null;
      },
      async isPersistent() {
        try { if (nav && nav.storage && nav.storage.persisted) return await nav.storage.persisted(); } catch (e) { /* ignore */ }
        return null;
      },
      async requestPersist() {
        try { if (nav && nav.storage && nav.storage.persist) return await nav.storage.persist(); } catch (e) { /* ignore */ }
        return null;
      }
    };
    function t0(n) { return Math.floor(n); }
    return store;
  }

  return { init, validText };
});
