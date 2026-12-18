/* Web Worker: baixa e processa o feed fora da thread de UI. */
importScripts('feed-parser.js');

self.onmessage = async ({ data }) => {
  const { url, text, timeout } = data;
  try {
    let xml = text;
    if (!xml) {
      let last = 0;
      xml = await FeedParser.fetchText(url, {
        timeout,
        onProgress: ({ loaded, total }) => {
          const now = Date.now();
          if (now - last > 80) { last = now; self.postMessage({ type: 'progress', loaded, total }); }
        }
      });
    }
    self.postMessage({ type: 'progress', stage: 'parse' });
    const t0 = performance.now();
    const items = FeedParser.parse(xml);
    if (!items.length) throw new Error('Feed sem produtos');
    self.postMessage({ type: 'done', items, meta: FeedParser.meta(xml), parseMs: performance.now() - t0 });
  } catch (err) {
    self.postMessage({ type: 'error', message: err && err.message ? err.message : String(err) });
  }
};
