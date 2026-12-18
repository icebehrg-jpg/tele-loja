/* =========================================================================
 * SearchEngine — busca em memória, insensível a acento/caixa
 *  • Índices O(1): código (g:id) e EAN (g:gtin, com/sem zeros à esquerda)
 *  • Busca por tokens (AND) em campos pré-normalizados
 *  • Ranking por relevância + facetas (departamento/marca)
 * ========================================================================= */
(() => {
  'use strict';
  const { normalize, compact, onlyDigits } = U;

  const MODES = {
    all: 'Tudo', id: 'Código', gtin: 'EAN', brand: 'Marca', desc: 'Descrição', mpn: 'Referência'
  };

  const stripZeros = (s) => s.replace(/^0+/, '');

  class SearchEngine {
    constructor(items) {
      this.items = items;
      this.byId = new Map();
      this.byGtin = new Map();
      this.depts = new Map();
      for (const p of items) {
        // Campos de busca pré-calculados (não enumeráveis → não poluem cache/clone)
        const n = normalize(p.name);
        const b = normalize(p.brand);
        const m = normalize(p.mpn);
        Object.defineProperties(p, {
          _n: { value: n, configurable: true }, _b: { value: b, configurable: true }, _m: { value: m, configurable: true }, _mc: { value: compact(p.mpn), configurable: true },
          _all: { value: `${p.id} ${p.gtin} ${n} ${b} ${m} ${normalize(p.type)} ${normalize(p.emb)}`, configurable: true }
        });
        this.byId.set(p.id, p);
        if (p.gtin) this.byGtin.set(stripZeros(p.gtin), p);
        this.depts.set(p.dept, (this.depts.get(p.dept) || 0) + 1);
      }
    }

    topDepartments(limit = 12) {
      return [...this.depts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
    }

    /** @returns {{items:Array, facets:Object, tokens:string[], exact:boolean, ms:number}} */
    search({ q = '', mode = 'all', filters = {}, sort = 'rel' } = {}) {
      const t0 = performance.now();
      const raw = q.trim();
      const nq = normalize(raw);
      const tokens = nq.split(/\s+/).filter(Boolean);
      const digits = onlyDigits(raw);
      const isNumeric = raw.length > 0 && digits.length === raw.replace(/\s/g, '').length;
      let matched = [];
      let exact = false;
      const scores = new Map();

      const exactCode = isNumeric ? this.byId.get(digits) || this.byId.get(stripZeros(digits)) : null;
      const exactGtin = isNumeric && digits.length >= 8 ? this.byGtin.get(stripZeros(digits)) : null;

      if (!raw) {
        matched = this.items;
      } else if (mode === 'id') {
        if (exactCode) { matched = [exactCode]; exact = true; }
        else matched = this.items.filter((p) => p.id.startsWith(digits || raw));
      } else if (mode === 'gtin') {
        if (exactGtin) { matched = [exactGtin]; exact = true; }
        else matched = digits ? this.items.filter((p) => p.gtin.includes(digits)) : [];
      } else if (mode === 'mpn') {
        const cq = compact(raw);
        matched = this.items.filter((p) => p._mc.includes(cq) || tokens.every((t) => p._m.includes(t)));
        for (const p of matched) scores.set(p, p._mc === cq ? 100 : p._mc.startsWith(cq) ? 40 : 10);
      } else {
        const field = mode === 'brand' ? '_b' : mode === 'desc' ? '_n' : '_all';
        matched = this.items.filter((p) => { const h = p[field]; for (const t of tokens) if (!h.includes(t)) return false; return true; });
        if (mode === 'all') {
          // Código/EAN exatos sobem para o topo
          for (const hit of [exactCode, exactGtin]) if (hit && !matched.includes(hit)) matched.unshift(hit);
          exact = !!(exactCode || exactGtin) && matched.length === 1;
        }
        const first = tokens[0] || '';
        for (const p of matched) {
          let s = 1;
          if (exactCode === p || exactGtin === p) s += 1000;
          if (p._mc && p._mc === compact(raw)) s += 300;
          if (p._b === nq) s += 60;
          if (p._n.startsWith(first)) s += 25;
          for (const t of tokens) if (p._n.includes(t)) s += 6;
          if (p.avail) s += 3;
          scores.set(p, s);
        }
      }

      // Facetas calculadas sobre o resultado textual (antes dos filtros de faceta)
      const facets = { brands: new Map(), depts: new Map(), inStock: 0, priceMin: Infinity, priceMax: 0 };
      for (const p of matched) {
        facets.brands.set(p.brand, (facets.brands.get(p.brand) || 0) + 1);
        facets.depts.set(p.dept, (facets.depts.get(p.dept) || 0) + 1);
        if (p.avail) facets.inStock++;
        if (p.price < facets.priceMin) facets.priceMin = p.price;
        if (p.price > facets.priceMax) facets.priceMax = p.price;
      }

      const { inStock, brands, depts, min, max } = filters;
      let items = matched;
      if (inStock || brands?.size || depts?.size || min != null || max != null) {
        items = matched.filter((p) =>
          (!inStock || p.avail) &&
          (!brands?.size || brands.has(p.brand)) &&
          (!depts?.size || depts.has(p.dept)) &&
          (min == null || p.price >= min) &&
          (max == null || p.price <= max));
      }

      const cmpName = (a, b) => a.name.localeCompare(b.name, 'pt-BR');
      const sorters = {
        rel: scores.size ? (a, b) => (scores.get(b) || 0) - (scores.get(a) || 0) || cmpName(a, b) : null,
        priceAsc: (a, b) => a.price - b.price,
        priceDesc: (a, b) => b.price - a.price,
        name: cmpName,
        stock: (a, b) => (b.qty ?? -1) - (a.qty ?? -1)
      };
      const sorter = sorters[sort];
      if (sorter) items = (items === this.items ? items.slice() : items).sort(sorter);

      return { items, facets, tokens: mode === 'id' || mode === 'gtin' ? [digits] : tokens, exact, ms: performance.now() - t0 };
    }
  }

  SearchEngine.MODES = MODES;

  /** Detecta o tipo provável de busca para dar dica na UI */
  SearchEngine.guessMode = (q) => {
    const d = onlyDigits(q);
    if (!q || d.length !== q.trim().length) return null;
    if ([8, 12, 13, 14].includes(d.length)) return 'gtin';
    if (d.length <= 7) return 'id';
    return null;
  };

  window.SearchEngine = SearchEngine;
})();
