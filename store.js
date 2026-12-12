/* Maltmates: the bottles you scan, kept on this phone (IndexedDB). Nothing leaves the phone. */
(() => {
  "use strict";
  const DB = "maltmates", STORE = "bottles";
  let dbp = null;
  const pending = new Set();
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        const s = r.result.createObjectStore(STORE, { keyPath: "id" });
        s.createIndex("createdAt", "createdAt");
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => { dbp = null; rej(r.error); };
    });
    return dbp;
  }
  function tx(mode, fn) {
    return db().then((d) => new Promise((res, rej) => {
      const t = d.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => res(out && "result" in out ? out.result : out);
      t.onerror = t.onabort = () => rej(t.error);
    }));
  }
  const api = {
    add(rec) {
      const p = tx("readwrite", (s) => s.put(rec)).finally(() => pending.delete(p));
      pending.add(p);
      try { navigator.storage?.persist?.(); } catch {}
      return p;
    },
    all() {
      return tx("readonly", (s) => s.getAll()).then((list) => (list || []).sort((a, b) => a.createdAt - b.createdAt));
    },
    // One bottle, read fresh. On iPhones a picture read earlier can stop working once its record is saved
    // again (the cut-out does that), so pictures are read again just before they're shown.
    get(id) { return tx("readonly", (s) => s.get(id)); },
    remove(id) { return tx("readwrite", (s) => s.delete(id)); },
    // Change some fields of a saved bottle, if it is still on the shelf.
    update(id, patch) {
      return tx("readwrite", (s) => {
        const g = s.get(id);
        g.onsuccess = () => { if (g.result) s.put(Object.assign(g.result, patch)); };
        return null;
      });
    },
    // A scan being got ready to save counts as pending too, so Done waits for it.
    track(job) { const p = Promise.resolve(job).catch(() => {}).finally(() => pending.delete(p)); pending.add(p); return job; },
    // Wait for scans that are still being saved (Done can be pressed right after a capture).
    idle() { return Promise.allSettled([...pending]); }
  };
  window.MMStore = api;
})();
