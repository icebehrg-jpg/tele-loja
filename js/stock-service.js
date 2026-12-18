/* =========================================================================
 * StockService — estoque nas lojas (SIMULADO, determinístico)
 * Troque `forProduct` por uma chamada à API real de estoque quando houver:
 *   async forProduct(p) { return fetch(`/api/estoque/${p.id}`).then(r => r.json()) }
 * O formato de retorno abaixo é o contrato esperado pela UI.
 * ========================================================================= */
(() => {
  'use strict';
  const cache = new Map();
  const MAX = 300;

  function capacityFor(price) {
    if (price < 10) return 160;
    if (price < 30) return 80;
    if (price < 100) return 36;
    if (price < 400) return 12;
    return 5;
  }

  function forProduct(p) {
    if (cache.has(p.id)) return cache.get(p.id);
    const seed = U.hash32('stk:' + p.id);
    const rnd = U.mulberry32(seed);
    const zeroChance = p.avail ? 0.32 : 0.9;
    const cap = capacityFor(p.price);
    const popularity = 0.35 + rnd() * 0.9;

    let total = 0, withStock = 0, transit = 0;
    const ufMap = new Map();
    const rows = Stores.list.map((s) => {
      const r = U.mulberry32(seed ^ U.hash32(s.code));
      let qty = 0;
      if (r() >= zeroChance) qty = Math.max(1, Math.round(Math.pow(r(), 2.1) * cap * popularity));
      const tr = r() < 0.1 ? Math.max(1, Math.round(r() * cap * 0.25)) : 0;
      total += qty; transit += tr;
      if (qty > 0) withStock++;
      const u = ufMap.get(s.uf) || { uf: s.uf, region: s.region, qty: 0, stores: 0, withStock: 0 };
      u.qty += qty; u.stores++; if (qty > 0) u.withStock++;
      ufMap.set(s.uf, u);
      return { store: s, qty, transit: tr, status: qty === 0 ? 'out' : qty <= 3 ? 'low' : 'ok' };
    });

    const result = Object.freeze({
      rows,
      total, withStock, transit,
      stores: rows.length,
      byUf: [...ufMap.values()].sort((a, b) => b.qty - a.qty),
      updatedMinutesAgo: 1 + (seed % 47),
      simulated: true
    });
    cache.set(p.id, result);
    if (cache.size > MAX) cache.delete(cache.keys().next().value);
    return result;
  }

  window.StockService = Object.freeze({ forProduct });
})();
