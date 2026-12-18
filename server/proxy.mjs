/* =========================================================================
 * Servidor local (Node 18+, sem dependências)
 *  • Serve os arquivos estáticos do mockup
 *  • GET /api/feed → baixa o feed do Merchant Center no servidor (sem CORS),
 *    mantém em memória por CACHE_MIN minutos e entrega com gzip.
 *
 *   node server/proxy.mjs            → http://localhost:8080
 *   PORT=3000 CACHE_MIN=60 node server/proxy.mjs
 * ========================================================================= */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = +process.env.PORT || 8080;
const CACHE_MIN = +process.env.CACHE_MIN || 30;
const FEED_URL = process.env.FEED_URL || 'https://static.kalunga.com.br/Especial/parceiros/googlemerchant/kalunga_datafeed.xml';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8' };

let feedCache = null; // { raw: Buffer, gz: Buffer, at: number }
let inflight = null;

async function getFeed() {
  if (feedCache && Date.now() - feedCache.at < CACHE_MIN * 60_000) return feedCache;
  inflight ??= (async () => {
    const res = await fetch(FEED_URL, { headers: { 'user-agent': 'kalunga-consulta-mockup/1.0' } });
    if (!res.ok) throw new Error(`Feed HTTP ${res.status}`);
    const raw = Buffer.from(await res.arrayBuffer());
    feedCache = { raw, gz: gzipSync(raw), at: Date.now() };
    console.log(`[feed] ${(raw.length / 1048576).toFixed(1)} MB baixados`);
    return feedCache;
  })().finally(() => { inflight = null; });
  return inflight;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/feed') {
      const f = await getFeed();
      const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      res.writeHead(200, {
        'content-type': 'application/xml; charset=utf-8',
        'cache-control': `public, max-age=${CACHE_MIN * 60}`,
        'access-control-allow-origin': '*',
        ...(gz ? { 'content-encoding': 'gzip', 'content-length': f.gz.length } : { 'content-length': f.raw.length })
      });
      return res.end(gz ? f.gz : f.raw);
    }
    let path = decodeURIComponent(url.pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT) || file.includes(`${ROOT}/server`)) { res.writeHead(403); return res.end(); }
    await stat(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch (e) {
    const notFound = e.code === 'ENOENT';
    res.writeHead(notFound ? 404 : 502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(notFound ? 'Não encontrado' : `Erro: ${e.message}`);
  }
});

server.listen(PORT, () => console.log(`Consulta de Produtos → http://localhost:${PORT}`));
