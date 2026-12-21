/* =========================================================================
 * FeedService — obtém o catálogo com estratégia em camadas:
 *   1) cache IndexedDB (instantâneo, TTL configurável)
 *   2) fontes configuradas (proxy → direto → demo), processadas em Web Worker
 *   3) arquivo XML enviado pelo usuário (drag & drop / input)
 * ========================================================================= */
(() => {
  'use strict';
  const C = window.APP_CONFIG;

  /* ---------- IndexedDB key/value mínimo ---------- */
  const idb = (() => {
    let dbp;
    const open = () => dbp ??= new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) return reject(new Error('IndexedDB indisponível'));
      const req = indexedDB.open('kalunga-consulta', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = async (mode, fn) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const t = db.transaction('kv', mode);
        const r = fn(t.objectStore('kv'));
        t.oncomplete = () => resolve(r?.result);
        t.onerror = () => reject(t.error);
      });
    };
    return {
      get: (k) => tx('readonly', (s) => s.get(k)).catch(() => undefined),
      set: (k, v) => tx('readwrite', (s) => s.put(v, k)).catch(() => undefined),
      del: (k) => tx('readwrite', (s) => s.delete(k)).catch(() => undefined)
    };
  })();

  const CACHE_KEY = 'feed:v2'; // v2: embalagem sem traço + galeria de imagens
  const canWorker = 'Worker' in window && /^https?:$/.test(location.protocol);

  /** Processa XML (de URL ou texto) no worker; fallback no main thread. */
  function process({ url, text }, onProgress) {
    if (canWorker) {
      return new Promise((resolve, reject) => {
        let w;
        try { w = new Worker('js/feed.worker.js'); } catch (e) { return resolve(processMain({ url, text }, onProgress)); }
        w.onmessage = ({ data }) => {
          if (data.type === 'progress') onProgress?.(data);
          else { w.terminate(); data.type === 'done' ? resolve(data) : reject(new Error(data.message)); }
        };
        w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'Falha no worker')); };
        w.postMessage({ url, text, timeout: C.fetchTimeoutMs });
      });
    }
    return processMain({ url, text }, onProgress);
  }

  async function processMain({ url, text }, onProgress) {
    const xml = text ?? await FeedParser.fetchText(url, { timeout: C.fetchTimeoutMs, onProgress });
    onProgress?.({ stage: 'parse' });
    await new Promise((r) => setTimeout(r, 0)); // deixa a UI pintar o estado "processando"
    const t0 = performance.now();
    const items = FeedParser.parse(xml);
    if (!items.length) throw new Error('Feed sem produtos');
    return { items, meta: FeedParser.meta(xml), parseMs: performance.now() - t0 };
  }

  const sourceUrl = (kind) => {
    if (kind === 'proxy') return /^https?:$/.test(location.protocol) ? new URL(C.proxyUrl, location.href).href : null;
    if (kind === 'direct') return C.feedUrl;
    return null;
  };

  async function load({ force = false, onProgress } = {}) {
    if (!force) {
      const cached = await idb.get(CACHE_KEY);
      if (cached && Date.now() - cached.savedAt < C.cacheTtlMs && cached.items?.length) {
        return { ...cached, source: 'cache', origin: cached.origin };
      }
    }
    const errors = [];
    for (const kind of C.feedSources) {
      try {
        let res;
        if (kind === 'demo') {
          if (!window.SAMPLE_FEED_XML) continue;
          res = await processMain({ text: window.SAMPLE_FEED_XML });
          return { ...res, source: 'demo', origin: 'demo', savedAt: Date.now(), errors };
        }
        const url = sourceUrl(kind);
        if (!url) continue;
        onProgress?.({ stage: 'fetch', kind });
        res = await process({ url }, onProgress);
        const payload = { items: res.items, meta: res.meta, savedAt: Date.now(), origin: kind };
        idb.set(CACHE_KEY, payload);
        return { ...payload, parseMs: res.parseMs, source: 'live' };
      } catch (e) {
        errors.push(`${kind}: ${e.message}`);
      }
    }
    throw new Error('Nenhuma fonte disponível. ' + errors.join(' | '));
  }

  async function loadFile(file, onProgress) {
    onProgress?.({ stage: 'read' });
    const text = await file.text();
    const res = await process({ text }, onProgress);
    const payload = { items: res.items, meta: { ...res.meta, file: file.name }, savedAt: Date.now(), origin: 'file' };
    idb.set(CACHE_KEY, payload);
    return { ...payload, parseMs: res.parseMs, source: 'file' };
  }

  const clearCache = () => idb.del(CACHE_KEY);

  window.FeedService = Object.freeze({ load, loadFile, clearCache });
})();
