/* =========================================================================
 * App — controlador de UI
 *  • Abre direto na tela de consulta. Nada é listado até o Enter.
 *  • O catálogo carrega em segundo plano (worker + cache IndexedDB); se o
 *    Enter vier antes, a busca espera e roda assim que terminar.
 *  • Filtros em barra superior, aplicados sobre o resultado da busca.
 *  • Estado único → render por template string → delegação de eventos.
 * ========================================================================= */
(() => {
  'use strict';
  const C = window.APP_CONFIG;
  const { esc, highlight, fmtBRL, fmtInt } = U;
  const $ = (s, root = document) => root.querySelector(s);

  const PLACEHOLDER = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#f1f3f6"/><path d="M18 44l9-12 7 8 5-6 7 10z" fill="#cfd5de"/><circle cx="25" cy="24" r="4" fill="#cfd5de"/></svg>');

  const MODE_KEYS = ['all', 'id', 'gtin', 'brand', 'desc', 'mpn'];
  const PLACEHOLDERS = {
    all: 'Código, EAN, marca, descrição ou referência',
    id: 'Código Kalunga, ex.: 389620',
    gtin: 'EAN ou código de barras, ex.: 7891360660695',
    brand: 'Marca, ex.: Faber-Castell',
    desc: 'Descrição, ex.: papel couché A4',
    mpn: 'Referência do fabricante, ex.: T296420BR'
  };

  /* ---------------- Estado ---------------- */
  const state = {
    items: [], engine: null, ready: false, pending: false,
    q: '', mode: 'all', lastRun: null,
    filters: { inStock: false, brands: new Set(), depts: new Set(), min: null, max: null },
    sort: 'rel',
    view: U.store.get('view', 'list'),
    results: [], tokens: [], facets: null, rendered: 0, sel: -1,
    myStore: U.store.get('myStore', '0162'),
    stockView: { onlyWith: false, text: '' },
    brandText: ''
  };

  /* ---------------- Elementos ---------------- */
  const el = {
    form: $('#searchForm'), input: $('#searchInput'), tabs: $('#modeTabs'),
    feedStatus: $('#feedStatus'), feedInfo: $('#feedInfo'), banner: $('#sourceBanner'),
    scroller: $('#resultsScroller'), results: $('#results'), sentinel: $('#sentinel'), empty: $('#emptyState'),
    filterbar: $('#filterbar'), count: $('#resultCount'), sort: $('#sortSelect'), clear: $('#clearFilters'),
    menuDept: $('#menuDept'), menuBrand: $('#menuBrand'), brandSearch: $('#brandSearch'),
    btnDept: $('#btnDept'), btnBrand: $('#btnBrand'), btnPrice: $('#btnPrice'),
    fMin: $('#fMin'), fMax: $('#fMax'), fInStock: $('#fInStock'), inStockCount: $('#inStockCount'),
    detail: $('#detail'), detailBody: $('#detailBody'), myStore: $('#myStore'),
    quickModal: $('#quickModal'), quickBody: $('#quickBody'), quickTitle: $('#quickTitle'),
    file: $('#feedFile'), drop: $('#dropZone')
  };

  const isWide = () => matchMedia('(min-width: 1400px)').matches;
  const selected = () => state.results[state.sel] || null;
  const imgOf = (p) => p.img || PLACEHOLDER;

  /* =====================================================================
   * Preço e disponibilidade
   * ===================================================================== */
  function installments(p) {
    if (p.instMonths > 1) return `${p.instMonths}x de ${fmtBRL(p.instAmount)}`;
    const n = Math.min(C.maxInstallments, Math.floor(p.price / C.minInstallmentValue));
    return n >= 2 ? `${n}x de ${fmtBRL(p.price / n)} sem juros` : 'à vista';
  }
  function priceHtml(p, { large = false } = {}) {
    const [int, dec] = p.price.toFixed(2).split('.');
    return `<div class="price${large ? ' is-lg' : ''}" aria-label="Preço ${fmtBRL(p.price)}">
      <div class="price-val"><span class="cur">R$</span><span class="int">${fmtInt(+int)}</span><span class="dec">,${dec}</span></div>
      <div class="price-sub">${installments(p)}</div>
    </div>`;
  }
  function siteStock(p) {
    if (!p.avail || (p.qty != null && p.qty <= 0)) return { cls: 'out', text: 'Indisponível no site' };
    if (p.qty == null) return { cls: 'ok', text: 'Disponível no site' };
    return { cls: p.qty <= 5 ? 'low' : 'ok', text: `${fmtInt(p.qty)} un no site` };
  }

  /* =====================================================================
   * Catálogo (segundo plano)
   * ===================================================================== */
  const spin = '<span class="spinner-border spinner-border-sm"></span>';
  function setStatus(html) { el.feedStatus.innerHTML = html; }

  function onProgress(p) {
    if (p.stage === 'parse') return setStatus(`${spin} Organizando produtos`);
    if (p.stage === 'fetch') return setStatus(`${spin} Baixando catálogo`);
    if (p.stage === 'read') return setStatus(`${spin} Lendo arquivo`);
    if (p.loaded) {
      const mb = (p.loaded / 1048576).toFixed(1).replace('.', ',');
      setStatus(`${spin} Baixando catálogo, ${mb} MB${p.total ? ` (${Math.round((p.loaded / p.total) * 100)}%)` : ''}`);
    }
  }

  async function loadFeed(opts = {}) {
    state.ready = false;
    setStatus(`${spin} Preparando catálogo`);
    try {
      const res = opts.file ? await FeedService.loadFile(opts.file, onProgress)
        : opts.demo ? demoCatalog()
        : await FeedService.load({ force: opts.force, onProgress });
      applyCatalog(res);
      if (opts.file || opts.demo || opts.force) U.toast(`Catálogo carregado: ${fmtInt(res.items.length)} produtos`, 'success', 'database-check');
    } catch (e) {
      console.error(e);
      setStatus('<span class="dot out"></span> Catálogo indisponível <a href="#" data-action="retry-feed">tentar de novo</a>');
    }
  }

  function demoCatalog() {
    return { items: FeedParser.parse(window.SAMPLE_FEED_XML), meta: FeedParser.meta(window.SAMPLE_FEED_XML), source: 'demo', origin: 'demo', savedAt: Date.now() };
  }

  function applyCatalog(res) {
    const t0 = performance.now();
    state.items = res.items;
    state.engine = new SearchEngine(res.items);
    state.ready = true;
    const labels = { live: 'Catálogo atualizado', cache: 'Catálogo em cache', file: 'Catálogo do arquivo XML', demo: 'Catálogo de demonstração' };
    const when = res.meta?.updated ? U.fmtDate(res.meta.updated) : U.fmtDate(res.savedAt);
    setStatus(`<span class="dot ${res.source === 'demo' ? 'low' : 'ok'}"></span> ${fmtInt(res.items.length)} produtos no catálogo`);
    el.feedInfo.innerHTML = `<div class="fw-semibold">${labels[res.source]}</div>
      <div class="text-body-secondary">${fmtInt(res.items.length)} produtos</div>
      <div class="text-body-secondary">Feed gerado em ${esc(when)}</div>
      <div class="text-body-secondary">Sincronizado em ${U.fmtDate(res.savedAt)}</div>
      ${res.parseMs ? `<div class="text-body-secondary">Leitura em ${Math.round(res.parseMs)} ms, índice em ${Math.round(performance.now() - t0)} ms</div>` : ''}`;

    el.banner.hidden = res.source !== 'demo';
    if (res.source === 'demo') {
      el.banner.innerHTML = `<i class="bi bi-info-circle-fill"></i>
        <span class="banner-long">Catálogo de demonstração. O navegador não pode baixar o feed do Merchant Center direto (bloqueio CORS): rode <code>node server/proxy.mjs</code> ou carregue o XML.</span><span class="banner-short">Catálogo de demonstração</span>
        <span class="ms-auto d-flex gap-2">
          <label for="feedFile" class="btn btn-sm btn-primary mb-0"><i class="bi bi-upload"></i> Carregar XML</label>
          <button class="btn btn-sm btn-outline-secondary" type="button" data-action="retry-feed">Tentar de novo</button>
        </span>`;
    }
    if (state.pending || state.q) { state.pending = false; runSearch({ autoOpen: true }); }
  }

  /* =====================================================================
   * Busca (somente no Enter)
   * ===================================================================== */
  const hasFilters = () => { const f = state.filters; return f.inStock || f.brands.size || f.depts.size || f.min != null || f.max != null; };

  function submitSearch() {
    const q = el.input.value.trim();
    if (!q) { el.input.focus(); U.toast('Digite o que deseja pesquisar', 'secondary', 'search'); return; }
    if (`${state.mode}|${q}` === state.lastRun && state.results.length) return openQuick();
    state.q = q;
    resetFilters(); // marcas e departamentos dependem do novo resultado
    if (!state.ready) {
      state.pending = true;
      el.results.innerHTML = ''; el.results.hidden = true;
      el.empty.hidden = false;
      el.empty.innerHTML = '<div class="spinner-border text-primary"></div><strong>Carregando catálogo</strong><span>Sua busca roda assim que terminar.</span>';
      return;
    }
    runSearch({ autoOpen: true });
  }

  function newSearch() {
    el.input.value = state.q = '';
    state.results = []; state.sel = -1; state.lastRun = null; state.facets = null;
    resetFilters();
    renderIdle();
    renderDetailEmpty();
    bootstrap.Offcanvas.getInstance(el.detail)?.hide();
    history.replaceState(null, '', location.pathname);
    el.input.focus();
  }

  function runSearch({ keepSel = false, autoOpen = false } = {}) {
    if (!state.engine || !state.q) return;
    const prevId = selected()?.id;
    const res = state.engine.search({ q: state.q, mode: state.mode, filters: state.filters, sort: state.sort });
    state.results = res.items;
    state.tokens = res.tokens;
    state.facets = res.facets;
    state.lastRun = `${state.mode}|${state.q}`;

    el.filterbar.classList.remove('is-idle');
    renderFilters();
    syncUrl();
    saveRecent(state.q, state.mode);

    el.count.innerHTML = `<strong>${fmtInt(res.items.length)}</strong> ${res.items.length === 1 ? 'produto' : 'produtos'}`;
    renderResults();

    let idx = 0;
    if (keepSel && prevId) { const i = state.results.findIndex((p) => p.id === prevId); if (i >= 0) idx = i; }
    if (state.results.length) select(idx, { scroll: false });
    else { state.sel = -1; renderDetailEmpty(); }

    if (res.exact && autoOpen) {
      if (!isWide()) bootstrap.Offcanvas.getOrCreateInstance(el.detail).show();
      if (SearchEngine.guessMode(state.q) === 'gtin') el.input.select(); // pronto para o próximo bipe
    }
  }

  function setMode(mode, { rerun = true, focus = true } = {}) {
    state.mode = mode;
    for (const b of el.tabs.querySelectorAll('[data-mode]')) b.setAttribute('aria-selected', String(b.dataset.mode === mode));
    el.input.placeholder = PLACEHOLDERS[mode];
    if (focus) el.input.focus();
    if (rerun && state.q) runSearch();
  }

  function syncUrl() {
    const sp = new URLSearchParams({ q: state.q });
    if (state.mode !== 'all') sp.set('modo', state.mode);
    history.replaceState(null, '', `?${sp}`);
  }

  function saveRecent(q, mode) {
    const list = U.store.get('recent', []).filter((r) => !(r.q === q && r.mode === mode));
    list.unshift({ q, mode });
    U.store.set('recent', list.slice(0, 6));
  }

  /** Estado antes da primeira busca: orientação + pesquisas recentes */
  function renderIdle() {
    const recent = U.store.get('recent', []);
    el.filterbar.classList.add('is-idle');
    el.count.textContent = '';
    el.results.innerHTML = ''; el.results.hidden = true;
    el.empty.hidden = false;
    el.empty.innerHTML = `<i class="bi bi-upc-scan"></i>
      <strong>Digite ou bipe o produto e pressione Enter</strong>
      <span>Use as abas para limitar a pesquisa a código, EAN, marca, descrição ou referência.</span>
      ${recent.length ? `<div class="recent">${recent.map((r) => `<button type="button" data-q="${esc(r.q)}" data-mode="${r.mode}"><i class="bi bi-clock-history me-1"></i>${esc(r.q)}${r.mode !== 'all' ? `<span>${SearchEngine.MODES[r.mode]}</span>` : ''}</button>`).join('')}</div>` : ''}`;
  }

  /* =====================================================================
   * Filtros (barra superior)
   * ===================================================================== */
  function resetFilters() {
    state.filters = { inStock: false, brands: new Set(), depts: new Set(), min: null, max: null };
    state.brandText = '';
    el.fInStock.checked = false; el.fMin.value = ''; el.fMax.value = ''; el.brandSearch.value = '';
    for (const b of [el.btnDept, el.btnBrand, el.btnPrice]) setBtnCount(b, 0);
    el.clear.hidden = true;
  }

  function optionList(kind, map, set, text = '') {
    const nt = U.normalize(text);
    const entries = [...map.entries()].sort((a, b) => b[1] - a[1]);
    for (const s of set) if (!map.has(s)) entries.unshift([s, 0]);
    const list = entries.filter(([n]) => !nt || U.normalize(n).includes(nt));
    if (!list.length) return '<div class="small text-body-secondary p-2">Nada encontrado.</div>';
    return list.map(([name, n]) => `<label class="fopt"><input class="form-check-input" type="checkbox" data-facet="${kind}" value="${esc(name)}" ${set.has(name) ? 'checked' : ''}><span class="lbl" title="${esc(name)}">${esc(name || 'Sem nome')}</span><span class="cnt">${fmtInt(n)}</span></label>`).join('');
  }

  function setBtnCount(btn, n, text) {
    const c = btn.querySelector('.fcount');
    c.hidden = !n; c.textContent = n ? (text || n) : '';
    btn.classList.toggle('is-active', !!n);
  }

  function renderFilters() {
    const f = state.facets; if (!f) return;
    const { filters } = state;
    el.menuDept.innerHTML = optionList('dept', f.depts, filters.depts);
    el.menuBrand.innerHTML = optionList('brand', f.brands, filters.brands, state.brandText);
    el.inStockCount.textContent = fmtInt(f.inStock);
    setBtnCount(el.btnDept, filters.depts.size);
    setBtnCount(el.btnBrand, filters.brands.size);
    const hasPrice = filters.min != null || filters.max != null;
    const priceText = filters.min != null && filters.max != null ? `${fmtBRL(filters.min)} a ${fmtBRL(filters.max)}`
      : filters.min != null ? `a partir de ${fmtBRL(filters.min)}` : `até ${fmtBRL(filters.max)}`;
    setBtnCount(el.btnPrice, hasPrice ? 1 : 0, priceText);
    for (const b of document.querySelectorAll('.fpreset')) {
      b.classList.toggle('is-active', String(filters.min ?? '') === b.dataset.min && String(filters.max ?? '') === b.dataset.max);
    }
    el.clear.hidden = !hasFilters();
  }

  function applyPrice(min, max) {
    state.filters.min = min === '' || min == null ? null : +min;
    state.filters.max = max === '' || max == null ? null : +max;
    el.fMin.value = state.filters.min ?? ''; el.fMax.value = state.filters.max ?? '';
    runSearch({ keepSel: true });
  }

  /* =====================================================================
   * Resultados (render incremental)
   * ===================================================================== */
  const hl = (text, on) => (on ? highlight(text, state.tokens) : esc(text));

  function rowHtml(p, i) {
    const m = state.mode, all = m === 'all';
    const st = siteStock(p);
    return `<div class="row-p${i === state.sel ? ' is-selected' : ''}" role="option" id="opt-${i}" data-idx="${i}" aria-selected="${i === state.sel}" title="Abrir resumo">
      <img class="thumb" src="${esc(imgOf(p))}" alt="" loading="lazy" decoding="async" width="64" height="64">
      <div class="p-info min-w-0">
        <p class="p-name">${hl(p.name, all || m === 'desc')}</p>
        <div class="p-sub"><span><b>${hl(p.brand, all || m === 'brand')}</b></span><span>${esc(p.emb)}</span><span>${esc(p.dept)}</span></div>
        <div class="p-codes"><span>Cód. <b>${hl(p.id, all || m === 'id')}</b></span><span>EAN ${hl(p.gtin, all || m === 'gtin')}</span><span>Ref. ${hl(p.mpn, all || m === 'mpn')}</span></div>
      </div>
      <div class="p-stock"><span class="dot ${st.cls}"></span>${st.text}</div>
      ${priceHtml(p)}
      <i class="bi bi-chevron-right p-go" aria-hidden="true"></i>
    </div>`;
  }

  function cardHtml(p, i) {
    const all = state.mode === 'all';
    return `<div class="card-p${i === state.sel ? ' is-selected' : ''}" role="option" id="opt-${i}" data-idx="${i}" aria-selected="${i === state.sel}">
      ${!p.avail ? '<span class="badge-out">Indisponível no site</span>' : ''}
      <div class="img-wrap"><img src="${esc(imgOf(p))}" alt="" loading="lazy" decoding="async"></div>
      <p class="p-name">${hl(p.name, all || state.mode === 'desc')}</p>
      <div class="p-codes"><span>Cód. <b>${hl(p.id, all || state.mode === 'id')}</b></span><span>${esc(p.brand)}</span></div>
      ${priceHtml(p)}
    </div>`;
  }

  function renderResults() {
    el.results.className = `results ${state.view === 'grid' ? 'is-grid' : 'is-list'}`;
    el.results.innerHTML = '';
    state.rendered = 0;
    el.scroller.scrollTop = 0;
    el.empty.hidden = state.results.length > 0;
    el.results.hidden = !state.results.length;
    if (!state.results.length) {
      const hint = SearchEngine.guessMode(state.q);
      el.empty.innerHTML = `<i class="bi bi-search"></i>
        <strong>Nenhum produto encontrado para “${esc(state.q)}”</strong>
        <span>Confira a grafia, troque o tipo de pesquisa ou remova filtros.</span>
        <div class="d-flex gap-2 mt-2 flex-wrap justify-content-center">
          ${state.mode !== 'all' ? '<button class="btn btn-sm btn-primary" data-action="mode-all">Pesquisar em Tudo</button>' : ''}
          ${hint && hint !== state.mode ? `<button class="btn btn-sm btn-outline-primary" data-action="mode-${hint}">Pesquisar como ${SearchEngine.MODES[hint]}</button>` : ''}
          ${hasFilters() ? '<button class="btn btn-sm btn-outline-secondary" data-action="clear-filters">Limpar filtros</button>' : ''}
        </div>`;
      return;
    }
    appendBatch();
  }

  function appendBatch(upTo = 0) {
    const end = Math.min(state.results.length, Math.max(state.rendered + C.pageSize, upTo + 1));
    if (end <= state.rendered) return;
    const tpl = state.view === 'grid' ? cardHtml : rowHtml;
    let html = '';
    for (let i = state.rendered; i < end; i++) html += tpl(state.results[i], i);
    el.results.insertAdjacentHTML('beforeend', html);
    state.rendered = end;
  }

  new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && state.rendered < state.results.length) appendBatch();
  }, { root: el.scroller, rootMargin: '600px' }).observe(el.sentinel);

  /* =====================================================================
   * Seleção
   * ===================================================================== */
  let detailFrame = 0;
  function select(idx, { scroll = true, open = false } = {}) {
    if (!state.results.length) return;
    idx = Math.max(0, Math.min(state.results.length - 1, idx));
    if (idx >= state.rendered) appendBatch(idx);
    const prev = document.getElementById(`opt-${state.sel}`);
    if (prev) { prev.classList.remove('is-selected'); prev.setAttribute('aria-selected', 'false'); }
    state.sel = idx;
    const cur = document.getElementById(`opt-${idx}`);
    if (cur) { cur.classList.add('is-selected'); cur.setAttribute('aria-selected', 'true'); if (scroll) cur.scrollIntoView({ block: 'nearest' }); }
    el.input.setAttribute('aria-activedescendant', `opt-${idx}`);
    cancelAnimationFrame(detailFrame);
    detailFrame = requestAnimationFrame(() => renderDetail(state.results[idx]));
    if (open && !isWide()) bootstrap.Offcanvas.getOrCreateInstance(el.detail).show();
  }

  /* =====================================================================
   * Detalhe + estoque nas lojas (loja e quantidade)
   * ===================================================================== */
  function renderDetailEmpty() {
    el.detailBody.innerHTML = '<div class="empty-state"><i class="bi bi-box-seam"></i><span>Os detalhes e o estoque nas lojas aparecem aqui quando você seleciona um produto.</span></div>';
  }

  const codeCell = (label, value) => `<div class="d-code"><dt>${label}</dt><dd>${value
    ? `<button class="code-copy" data-copy="${esc(value)}" title="Copiar ${label.toLowerCase()}"><span>${esc(value)}</span><i class="bi bi-copy"></i></button>`
    : '<span class="text-body-secondary">—</span>'}</dd></div>`;

  function renderDetail(p) {
    if (!p) return renderDetailEmpty();
    const stock = StockService.forProduct(p);
    const st = siteStock(p);
    el.detailBody.innerHTML = `<div class="d-wrap" data-id="${esc(p.id)}">
      <header class="d-head">
        <div class="d-top">
          <button class="d-img" data-act="quick" title="Abrir resumo (Alt+W)" aria-label="Abrir resumo"><img src="${esc(imgOf(p))}" alt="" decoding="async"></button>
          <div class="min-w-0">
            <div class="d-crumb">${esc(p.path.join(' › ') || p.dept)}</div>
            <h2 class="d-title">${esc(p.name)}</h2>
            <div class="d-brand"><b>${esc(p.brand)}</b>, ${esc(p.emb)}</div>
          </div>
        </div>
        <div class="d-price">
          ${priceHtml(p, { large: true })}
          <div class="d-side">
            <div class="d-site"><span class="dot ${st.cls}"></span>${st.text}</div>
            <div class="d-actions">
              <button class="btn btn-sm btn-primary" data-act="quick" title="Alt+W"><i class="bi bi-card-text"></i> Resumo</button>
              ${p.link ? `<a class="btn btn-sm btn-outline-secondary" href="${esc(p.link)}" target="_blank" rel="noopener" title="Abrir no site" aria-label="Abrir no site"><i class="bi bi-box-arrow-up-right"></i></a>` : ''}
            </div>
          </div>
        </div>
        <dl class="d-codes">${codeCell('Código', p.id)}${codeCell('EAN', p.gtin)}${codeCell('Referência', p.mpn)}${codeCell('Embalagem', p.emb)}</dl>
      </header>

      <section class="d-stock" aria-label="Estoque nas lojas">
        <div class="d-stock-top">
          <div class="d-section-head"><h3>Estoque nas lojas</h3><span>${fmtInt(stock.total)} un em ${stock.withStock} lojas</span></div>
          <div class="stock-tools">
            <input type="search" class="form-control form-control-sm" id="stockSearch" placeholder="Buscar loja" value="${esc(state.stockView.text)}" aria-label="Buscar loja">
            <div class="form-check form-switch mb-0 text-nowrap small">
              <input class="form-check-input" type="checkbox" role="switch" id="stockOnly" ${state.stockView.onlyWith ? 'checked' : ''}>
              <label class="form-check-label" for="stockOnly">Só com estoque</label>
            </div>
          </div>
          <div class="stock-row stock-head"><span>Loja</span><span>Quantidade</span></div>
        </div>
        <div class="stock-list" id="stockList">${stockListHtml(stock)}</div>
      </section>
    </div>`;
  }

  function stockListHtml(stock) {
    const { onlyWith, text } = state.stockView;
    const nt = U.normalize(text.trim());
    const rows = stock.rows
      .filter((r) => (!onlyWith || r.qty > 0) && (!nt || r.store._s.includes(nt)))
      .sort((a, b) => (b.store.code === state.myStore) - (a.store.code === state.myStore) || b.qty - a.qty || a.store.code.localeCompare(b.store.code));
    if (!rows.length) return '<div class="p-3 small text-body-secondary text-center">Nenhuma loja encontrada.</div>';
    return rows.map((r) => {
      const mine = r.store.code === state.myStore;
      return `<div class="stock-row${mine ? ' mine' : ''}${r.qty ? '' : ' is-zero'}" title="${esc(r.store.full)}">
        <span class="st-name"><b>${r.store.code}</b>${esc(r.store.uf)}-${esc(r.store.cc)}-${esc(r.store.label)}${mine ? ' <i class="bi bi-star-fill text-primary ms-1" title="Minha loja"></i>' : ''}</span>
        <span class="st-qty"><span class="dot ${r.status}"></span>${fmtInt(r.qty)}</span></div>`;
    }).join('');
  }

  function refreshStock() {
    const p = selected(); if (!p) return;
    const list = $('#stockList'); if (list) list.innerHTML = stockListHtml(StockService.forProduct(p));
  }

  /* =====================================================================
   * Resumo (Alt+W)
   * ===================================================================== */
  function formatDescription(text) {
    const plain = (text || '')
      .replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|div|h\d)>/gi, '\n').replace(/<li[^>]*>/gi, '\n- ')
      .replace(/<hr[^>]*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');
    const lines = plain.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let html = '', inList = false;
    for (const line of lines) {
      const bullet = /^[-•*·]\s*(.+)$/.exec(line);
      if (bullet) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${esc(bullet[1])}</li>`; continue; }
      if (inList) { html += '</ul>'; inList = false; }
      html += /:$/.test(line) && line.length < 60 ? `<h3>${esc(line.replace(/:$/, ''))}</h3>` : `<p>${esc(line)}</p>`;
    }
    return (inList ? html + '</ul>' : html) || '<p class="text-body-secondary">O feed não traz descrição para este item.</p>';
  }

  function openQuick(p = selected()) {
    if (!p) return U.toast('Selecione um produto primeiro', 'secondary');
    const stock = StockService.forProduct(p);
    const mine = stock.rows.find((r) => r.store.code === state.myStore);
    const st = siteStock(p);
    const svg = Barcode.ean13Svg(p.gtin);
    el.quickTitle.textContent = p.name;
    el.quickBody.innerHTML = `<div class="qv-grid">
      <aside class="qv-media">
        <div class="qv-img" id="qvImg"><img src="${esc(imgOf(p))}" alt="${esc(p.name)}"></div>
        <div class="barcode-box"><div class="small mb-1" style="color:#555"><i class="bi bi-upc"></i> Código de barras de venda</div>${svg || `<div class="fs-5 fw-semibold">${esc(p.gtin || 'Sem EAN no feed')}</div>`}</div>
      </aside>
      <div class="qv-main">
        <div class="qv-fixed">
          <div class="d-crumb">${esc(p.path.join(' › '))}</div>
          <div class="qv-price">${priceHtml(p, { large: true })}
            <div class="qv-stock"><div><span class="dot ${st.cls}"></span>${st.text}</div>
              <div>${fmtInt(stock.total)} un em ${stock.withStock} lojas${mine ? `, <strong>${fmtInt(mine.qty)} na loja ${esc(state.myStore)}</strong>` : ''}</div></div>
          </div>
          <dl class="qv-codes">
            ${codeCell('Código Kalunga', p.id)}${codeCell('EAN', p.gtin)}${codeCell('Referência', p.mpn)}
            <div class="d-code"><dt>Marca</dt><dd>${esc(p.brand)}</dd></div>
            <div class="d-code"><dt>Embalagem</dt><dd>${esc(p.emb || '—')}</dd></div>
            <div class="d-code"><dt>Peso para frete</dt><dd>${esc(p.weight || '—')}</dd></div>
          </dl>
          <div class="d-flex gap-2 flex-wrap">
            <button class="btn btn-outline-secondary btn-sm" data-copy="${esc(`${p.id} - ${p.name} - ${fmtBRL(p.price)}`)}"><i class="bi bi-copy"></i> Copiar resumo</button>
            ${p.link ? `<a class="btn btn-outline-secondary btn-sm" href="${esc(p.link)}" target="_blank" rel="noopener"><i class="bi bi-box-arrow-up-right"></i> Abrir no site</a>` : ''}
            <button class="btn btn-outline-primary btn-sm d-xxl-none" data-act="stock"><i class="bi bi-shop"></i> Estoque nas lojas</button>
          </div>
        </div>
        <h3 class="qv-desc-title">Descrição</h3>
        <div class="qv-desc">${formatDescription(p.desc)}</div>
      </div>
    </div>`;
    bootstrap.Modal.getOrCreateInstance(el.quickModal).show();
  }

  /* =====================================================================
   * Eventos
   * ===================================================================== */
  function bind() {
    // Busca
    el.form.addEventListener('submit', (e) => { e.preventDefault(); submitSearch(); });
    el.tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); });
    el.empty.addEventListener('click', (e) => {
      const b = e.target.closest('[data-q]'); if (!b) return;
      el.input.value = b.dataset.q; setMode(b.dataset.mode, { rerun: false, focus: false }); submitSearch();
    });

    // Filtros
    el.sort.addEventListener('change', () => { state.sort = el.sort.value; runSearch({ keepSel: true }); });
    el.fInStock.addEventListener('change', () => { state.filters.inStock = el.fInStock.checked; runSearch({ keepSel: true }); });
    el.filterbar.addEventListener('change', (e) => {
      const kind = e.target.dataset.facet; if (!kind) return;
      const set = kind === 'dept' ? state.filters.depts : state.filters.brands;
      e.target.checked ? set.add(e.target.value) : set.delete(e.target.value);
      runSearch({ keepSel: true });
    });
    el.brandSearch.addEventListener('input', U.debounce(() => {
      state.brandText = el.brandSearch.value;
      if (state.facets) el.menuBrand.innerHTML = optionList('brand', state.facets.brands, state.filters.brands, state.brandText);
    }, 80));
    $('#pricePresets').addEventListener('click', (e) => { const b = e.target.closest('.fpreset'); if (b) applyPrice(b.dataset.min, b.dataset.max); });
    $('#priceApply').addEventListener('click', () => { applyPrice(el.fMin.value, el.fMax.value); bootstrap.Dropdown.getInstance(el.btnPrice)?.hide(); });
    $('#priceClear').addEventListener('click', () => applyPrice(null, null));
    for (const inp of [el.fMin, el.fMax]) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#priceApply').click(); } });
    el.clear.addEventListener('click', () => { resetFilters(); runSearch({ keepSel: true }); });

    for (const r of document.querySelectorAll('input[name="view"]')) {
      r.checked = r.value === state.view;
      r.addEventListener('change', () => { state.view = r.value; U.store.set('view', state.view); if (!state.results.length) return; const s = state.sel; renderResults(); if (s >= 0) select(s); });
    }

    // Resultados
    // Clique em qualquer ponto da linha/card: seleciona e abre o resumo
    el.results.addEventListener('click', (e) => {
      const row = e.target.closest('[data-idx]'); if (!row) return;
      const idx = +row.dataset.idx;
      select(idx, { scroll: false });
      openQuick(state.results[idx]);
    });

    // Detalhe
    el.detailBody.addEventListener('click', (e) => { if (e.target.closest('[data-act="quick"]')) openQuick(); });
    el.detailBody.addEventListener('input', U.debounce((e) => { if (e.target.id === 'stockSearch') { state.stockView.text = e.target.value; refreshStock(); } }, 80));
    el.detailBody.addEventListener('change', (e) => { if (e.target.id === 'stockOnly') { state.stockView.onlyWith = e.target.checked; refreshStock(); } });

    // Copiar / ações gerais
    document.addEventListener('click', async (e) => {
      const c = e.target.closest('[data-copy]');
      if (c) { if (await U.copy(c.dataset.copy)) U.toast(`Copiado: ${c.dataset.copy.slice(0, 60)}`, 'dark', 'clipboard-check'); return; }
      const a = e.target.closest('[data-action]')?.dataset.action; if (!a) return;
      e.preventDefault();
      if (a === 'retry-feed') loadFeed({ force: true });
      if (a === 'clear-filters') { resetFilters(); runSearch(); }
      if (a.startsWith('mode-')) setMode(a.slice(5));
    });

    // Resumo: atalho para o painel de estoque em telas menores
    el.quickBody.addEventListener('click', (e) => {
      if (!e.target.closest('[data-act="stock"]')) return;
      bootstrap.Modal.getInstance(el.quickModal)?.hide();
      bootstrap.Offcanvas.getOrCreateInstance(el.detail).show();
    });
    el.quickBody.addEventListener('mousemove', (e) => {
      const box = e.target.closest('#qvImg'); if (!box) return;
      const r = box.getBoundingClientRect();
      box.style.setProperty('--zx', `${((e.clientX - r.left) / r.width) * 100}%`);
      box.style.setProperty('--zy', `${((e.clientY - r.top) / r.height) * 100}%`);
    });
    const step = (d) => { if (state.sel < 0) return; select(state.sel + d); openQuick(); };
    $('#quickPrev').addEventListener('click', () => step(-1));
    $('#quickNext').addEventListener('click', () => step(1));
    el.quickModal.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') step(-1); if (e.key === 'ArrowRight') step(1); });
    el.quickModal.addEventListener('hidden.bs.modal', () => el.input.focus());

    // Catálogo
    $('#reloadFeed').addEventListener('click', () => loadFeed({ force: true }));
    $('#loadDemo').addEventListener('click', () => loadFeed({ demo: true }));
    el.file.addEventListener('change', () => { const f = el.file.files[0]; if (f) loadFeed({ file: f }); el.file.value = ''; });
    let depth = 0;
    addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { depth++; el.drop.hidden = false; } });
    addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; el.drop.hidden = true; } });
    addEventListener('dragover', (e) => e.preventDefault());
    addEventListener('drop', (e) => { e.preventDefault(); depth = 0; el.drop.hidden = true; const f = e.dataTransfer.files[0]; if (f) loadFeed({ file: f }); });

    // Minha loja
    if (!Stores.byCode.has(state.myStore)) state.myStore = Stores.list[0].code;
    el.myStore.innerHTML = Stores.ufs.map((uf) => `<optgroup label="${uf}">${Stores.list.filter((s) => s.uf === uf).map((s) => `<option value="${s.code}">${s.code} - ${esc(s.uf)}-${esc(s.cc)}-${esc(s.label)}</option>`).join('')}</optgroup>`).join('');
    el.myStore.value = state.myStore;
    el.myStore.addEventListener('change', () => {
      state.myStore = el.myStore.value; U.store.set('myStore', state.myStore);
      if (selected()) renderDetail(selected());
    });

    // Tema
    const themeBtn = $('#themeToggle');
    const paint = () => { themeBtn.innerHTML = `<i class="bi bi-${document.documentElement.dataset.bsTheme === 'dark' ? 'sun' : 'moon-stars'}"></i>`; };
    themeBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.bsTheme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.bsTheme = next; U.store.set('theme', next); paint();
    });
    paint();

    // Imagem quebrada → placeholder
    document.addEventListener('error', (e) => {
      const img = e.target;
      if (img.tagName === 'IMG' && img.src !== PLACEHOLDER && !img.closest('.brand')) img.src = PLACEHOLDER;
    }, true);

    bindKeyboard();
  }

  function bindKeyboard() {
    document.addEventListener('keydown', (e) => {
      const tgt = e.target;
      const typing = tgt.matches('input, textarea, select, [contenteditable]');
      const inSearch = tgt === el.input;
      const modalOpen = document.querySelector('.modal.show');

      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const k = e.code;
        if (k === 'KeyW') { e.preventDefault(); return modalOpen ? bootstrap.Modal.getInstance(el.quickModal)?.hide() : openQuick(); }
        if (k === 'KeyN') { e.preventDefault(); return newSearch(); }
        const n = /^Digit([1-6])$/.exec(k);
        if (n) { e.preventDefault(); return setMode(MODE_KEYS[+n[1] - 1]); }
      }
      if (modalOpen) return;
      if ((e.key === '/' && !typing) || e.key === 'F2') { e.preventDefault(); el.input.focus(); el.input.select(); return; }
      if (e.key === '?' && !typing) { bootstrap.Modal.getOrCreateInstance('#shortcutsModal').show(); return; }
      if (e.key === 'Escape' && inSearch && el.input.value) { e.preventDefault(); el.input.value = ''; return; }

      if (typing && !inSearch) return;
      if (!state.results.length || state.sel < 0) return;
      const nav = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
      if (state.view === 'grid' && !inSearch) { nav.ArrowRight = 1; nav.ArrowLeft = -1; }
      if (nav[e.key] != null) { e.preventDefault(); return select(state.sel + nav[e.key]); }
      if (e.key === 'Enter' && !inSearch) { e.preventDefault(); return openQuick(); }
    });
  }

  /* =====================================================================
   * Início
   * ===================================================================== */
  function boot() {
    bind();
    renderIdle();
    renderDetailEmpty();
    const sp = new URLSearchParams(location.search);
    const modo = sp.get('modo');
    setMode(modo && SearchEngine.MODES[modo] ? modo : 'all', { rerun: false, focus: true });
    loadFeed();
    if (sp.get('q')) { el.input.value = sp.get('q'); submitSearch(); }
  }

  boot();
})();
