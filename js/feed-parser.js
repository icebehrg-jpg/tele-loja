/* =========================================================================
 * Parser do feed Google Merchant Center (Atom/RSS + namespace g:)
 * - Sem DOMParser: roda tanto no main thread quanto dentro de Web Worker.
 * - Varredura única por entrada via RegExp (≈ 3 MB em poucas dezenas de ms).
 * ========================================================================= */
(function (root) {
  'use strict';

  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
  const decodeEntities = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });

  /** Decodifica conteúdo de tag: CDATA literal + entidades fora do CDATA */
  function decode(raw) {
    if (!raw) return '';
    if (raw.indexOf('<![CDATA[') === -1) return decodeEntities(raw).trim();
    let out = '', last = 0, m;
    const re = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
    while ((m = re.exec(raw))) { out += decodeEntities(raw.slice(last, m.index)) + m[1]; last = re.lastIndex; }
    return (out + decodeEntities(raw.slice(last))).trim();
  }

  const ENTRY_RE = /<(entry|item)\b[^>]*>([\s\S]*?)<\/\1>/g;
  const FIELD_RE = /<((?:g:)?[\w-]+)(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/\1>)/g;
  const money = (s) => { const n = parseFloat((s || '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };

  /** "Nome, MPN, Marca - PT 50 FL" → { name, emb } */
  function splitTitle(title) {
    const t = title.replace(/^["'\s]+|["'\s]+$/g, '');
    // Aceita "… - PT 500 FL" e "… PT 500 FL" (títulos do feed real vêm sem o traço)
    const m = /\s(?:-\s)?([A-Z]{1,3}\s\d+(?:[.,]\d+)?\s?[A-Z]{1,3})\s*$/.exec(t);
    return m ? { name: t.slice(0, m.index).trim(), emb: m[1] } : { name: t, emb: '' };
  }

  function parseEntry(block) {
    const f = {};
    let m;
    FIELD_RE.lastIndex = 0;
    while ((m = FIELD_RE.exec(block))) {
      const tag = m[1].replace(/^g:/, '');
      if (tag === 'link' && m[2] && !m[3]) {
        const href = /href="([^"]+)"/.exec(m[2]);
        if (href && !f.link) f.link = decodeEntities(href[1]);
        continue;
      }
      if (tag === 'installment') {
        const mo = /<g:months>([\s\S]*?)<\/g:months>/.exec(m[3] || '');
        const am = /<g:amount>([\s\S]*?)<\/g:amount>/.exec(m[3] || '');
        f.instMonths = mo ? parseInt(mo[1], 10) || 1 : 1;
        f.instAmount = am ? money(am[1]) : 0;
        continue;
      }
      if (tag === 'additional_image_link') { (f.extraImgs ||= []).push(decode(m[3] || '')); continue; }
      if (f[tag] === undefined) f[tag] = decode(m[3] || '');
    }
    return f;
  }

  function toProduct(f) {
    const title = (f.title || '').replace(/^["'\s]+/, '');
    const split = splitTitle(title);
    const emb = split.emb;
    // Remove o sufixo ", MPN, Marca" do nome (padrão do feed Kalunga) para exibição limpa
    let name = split.name;
    const brand = f.brand || f.manufacturer || '';
    for (const tail of [`, ${f.mpn}, ${brand}`, `, ${brand}`]) {
      if (brand && name.toLowerCase().endsWith(tail.toLowerCase()) && name.length > tail.length + 3) { name = name.slice(0, -tail.length).trim(); break; }
    }
    const type = f.product_type || '';
    const path = type ? type.split('>').map((s) => s.trim()).filter(Boolean) : [];
    const qty = parseInt(f.quantity, 10);
    const price = money(f.sale_price) || money(f.price);
    return {
      id: (f.id || '').trim(),
      title, name, emb,
      desc: f.description || '',
      link: f.link || '',
      img: f.image_link || '',
      imgs: [f.image_link, ...(f.extraImgs || [])].filter((u, i, a) => u && a.indexOf(u) === i).slice(0, 8),
      price,
      listPrice: money(f.price),
      instMonths: f.instMonths || 1,
      instAmount: f.instAmount || price,
      gtin: (f.gtin || '').replace(/\D/g, ''),
      brand,
      mpn: f.mpn || '',
      qty: Number.isFinite(qty) ? qty : null,
      avail: /^in[ _]stock$/i.test(f.availability || '') || qty > 0,
      type, path,
      dept: path[0] || 'Sem categoria',
      weight: f.shipping_weight || '',
      label: f.custom_label_0 || '',
      featured: /^(true|yes|1)$/i.test(f.featured_product || '')
    };
  }

  function parse(xml) {
    const items = [];
    const seen = new Set();
    let m;
    ENTRY_RE.lastIndex = 0;
    while ((m = ENTRY_RE.exec(xml))) {
      const p = toProduct(parseEntry(m[2]));
      if (!p.id || seen.has(p.id)) continue;
      seen.add(p.id);
      items.push(p);
    }
    return items;
  }

  function meta(xml) {
    const head = xml.slice(0, Math.min(xml.length, 4000)).split(/<entry|<item/)[0];
    const pick = (tag) => { const r = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(head); return r ? decode(r[1]) : ''; };
    return { title: pick('title'), updated: pick('updated') || pick('lastBuildDate') };
  }

  /** fetch com timeout + progresso (stream) */
  async function fetchText(url, { timeout = 30000, onProgress } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, { signal: ctrl.signal, cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const total = +res.headers.get('content-length') || 0;
      if (!res.body || !onProgress) return await res.text();
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let loaded = 0, text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        loaded += value.byteLength;
        text += decoder.decode(value, { stream: true });
        onProgress({ loaded, total });
      }
      return text + decoder.decode();
    } finally { clearTimeout(timer); }
  }

  root.FeedParser = Object.freeze({ parse, meta, fetchText, splitTitle });
})(typeof self !== 'undefined' ? self : this);
