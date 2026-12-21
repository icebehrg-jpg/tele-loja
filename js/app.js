/* =========================================================================
 * App — controlador de UI
 *  • Tela única: lista compacta à esquerda, produto completo à direita
 *    (foto, preço, códigos, código de barras, descrição e estoque por loja).
 *  • Nada é listado até o Enter. O catálogo carrega em segundo plano
 *    (worker + cache IndexedDB); um Enter antecipado fica na fila.
 *  • Filtros na barra superior, aplicados sobre o resultado da busca.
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
    results: [], tokens: [], facets: null, rendered: 0, sel: -1, imgIdx: 0,
    myStore: U.store.get('myStore', '0162'),
    stockView: { onlyWith: false, text: '' },
    brandText: ''
  };

  /* ---------------- Elementos ---------------- */
  const el = {
    body: document.body,
    form: $('#searchForm'), input: $('#searchInput'), tabs: $('#modeTabs'),
    feedStatus: $('#feedStatus'), feedInfo: $('#feedInfo'), banner: $('#sourceBanner'),
    scroller: $('#resultsScroller'), results: $('#results'), sentinel: $('#sentinel'), empty: $('#emptyState'),
    filterbar: $('#filterbar'), count: $('#resultCount'), sort: $('#sortSelect'), clear: $('#clearFilters'),
    menuDept: $('#menuDept'), menuBrand: $('#menuBrand'), brandSearch: $('#brandSearch'),
    btnDept: $('#btnDept'), btnBrand: $('#btnBrand'), btnPrice: $('#btnPrice'),
    fMin: $('#fMin'), fMax: $('#fMax'), fInStock: $('#fInStock'), inStockCount: $('#inStockCount'),
    detail: $('#detail'), detailBody: $('#detailBody'), myStore: $('#myStore'),
    file: $('#feedFile'), drop: $('#dropZone')
  };

  const isWide = () => matchMedia('(min-width: 1200px)').matches;
  const selected = () => state.results[state.sel] || null;
  const imgOf = (p) => p.img || PLACEHOLDER;
  const imagesOf = (p) => (p.imgs && p.imgs.length ? p.imgs : [imgOf(p)]);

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
  const setStatus = (html) => { el.feedStatus.innerHTML = html; };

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
        <span class="banner-long">Catálogo de demonstração. O navegador não pode baixar o feed do Merchant Center direto (bloqueio CORS): rode <code>npm start</code> ou carregue o XML.</span><span class="banner-short">Catálogo de demonstração</span>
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
    el.body.classList.remove('focus-detail');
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
    const wantId = (keepSel && prevId) || state.initialId;
    state.initialId = null;
    if (wantId) { const i = state.results.findIndex((p) => p.id === wantId); if (i >= 0) idx = i; }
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
    const id = selected()?.id;
    if (id) sp.set('id', id);
    history.replaceState(null, '', `?${sp}`);
  }

  function saveRecent(q, mode) {
    const list = U.store.get('recent', []).filter((r) => !(r.q === q && r.mode === mode));
    list.unshift({ q, mode });
    U.store.set('recent', list.slice(0, 6));
  }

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
   * Lista de resultados (compacta, render incremental)
   * ===================================================================== */
  const hl = (text, on) => (on ? highlight(text, state.tokens) : esc(text));

  function rowHtml(p, i) {
    const m = state.mode, all = m === 'all';
    const st = siteStock(p);
    return `<div class="row-p${i === state.sel ? ' is-selected' : ''}" role="option" id="opt-${i}" data-idx="${i}" aria-selected="${i === state.sel}">
      <img class="thumb" src="${esc(imgOf(p))}" alt="" loading="lazy" decoding="async" width="48" height="48">
      <div class="min-w-0">
        <p class="p-name">${hl(p.name, all || m === 'desc')}</p>
        <div class="p-codes"><span>Cód. <b>${hl(p.id, all || m === 'id')}</b></span><span>EAN ${hl(p.gtin, all || m === 'gtin')}</span>${p.mpn && p.mpn !== p.id ? `<span>Ref. ${hl(p.mpn, all || m === 'mpn')}</span>` : ''}</div>
        <div class="p-meta"><b>${hl(p.brand, all || m === 'brand')}</b>${p.emb ? `<span>${esc(p.emb)}</span>` : ''}<span><span class="dot ${st.cls}"></span>${st.text}</span></div>
      </div>
      ${priceHtml(p)}
    </div>`;
  }

  function renderResults() {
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
    let html = '';
    for (let i = state.rendered; i < end; i++) html += rowHtml(state.results[i], i);
    el.results.insertAdjacentHTML('beforeend', html);
    state.rendered = end;
  }

  new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && state.rendered < state.results.length) appendBatch();
  }, { root: el.scroller, rootMargin: '600px' }).observe(el.sentinel);

  /* =====================================================================
   * Seleção → painel do produto
   * ===================================================================== */
  let detailFrame = 0;
  function select(idx, { scroll = true, open = false } = {}) {
    if (!state.results.length) return;
    idx = Math.max(0, Math.min(state.results.length - 1, idx));
    if (idx >= state.rendered) appendBatch(idx);
    const prev = document.getElementById(`opt-${state.sel}`);
    if (prev) { prev.classList.remove('is-selected'); prev.setAttribute('aria-selected', 'false'); }
    const changed = idx !== state.sel;
    state.sel = idx;
    if (changed) state.imgIdx = 0;
    const cur = document.getElementById(`opt-${idx}`);
    if (cur) { cur.classList.add('is-selected'); cur.setAttribute('aria-selected', 'true'); if (scroll) cur.scrollIntoView({ block: 'nearest' }); }
    el.input.setAttribute('aria-activedescendant', `opt-${idx}`);
    cancelAnimationFrame(detailFrame);
    detailFrame = requestAnimationFrame(() => { renderDetail(state.results[idx]); syncUrl(); });
    if (open && !isWide()) bootstrap.Offcanvas.getOrCreateInstance(el.detail).show();
  }

  function renderDetailEmpty() {
    el.detailBody.innerHTML = '<div class="empty-state"><i class="bi bi-box-seam"></i><strong>Nenhum produto selecionado</strong><span>Pesquise e escolha um item da lista: foto, preço, códigos, descrição e estoque por loja aparecem aqui.</span></div>';
  }

  const codeCell = (label, value) => `<div class="d-code"><dt>${label}</dt><dd>${value
    ? `<button class="code-copy" data-copy="${esc(value)}" title="Copiar ${label.toLowerCase()}"><span>${esc(value)}</span><i class="bi bi-copy"></i></button>`
    : '<span class="text-body-secondary">—</span>'}</dd></div>`;
  const plainCell = (label, value) => `<div class="d-code"><dt>${label}</dt><dd>${esc(value || '—')}</dd></div>`;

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
      html += /:$/.test(line) && line.length < 60 ? `<h4>${esc(line.replace(/:$/, ''))}</h4>` : `<p>${esc(line)}</p>`;
    }
    return (inList ? html + '</ul>' : html) || '<p class="text-body-secondary">O feed não traz descrição para este item.</p>';
  }

  function renderDetail(p) {
    if (!p) return renderDetailEmpty();
    const stock = StockService.forProduct(p);
    const mine = stock.rows.find((r) => r.store.code === state.myStore);
    const st = siteStock(p);
    const imgs = imagesOf(p);
    const svg = Barcode.ean13Svg(p.gtin);
    const focus = el.body.classList.contains('focus-detail');
    el.detailBody.innerHTML = `<article class="pd" data-id="${esc(p.id)}">
      <header class="pd-head">
        <div class="pd-gallery">
          <div class="pd-img" id="pdImg"><img src="${esc(imgs[Math.min(state.imgIdx, imgs.length - 1)])}" alt="${esc(p.name)}" decoding="async"></div>
          <div class="pd-barcode" title="Código de barras de venda">${svg || `<span class="no-ean">${p.gtin ? 'EAN fora do padrão EAN-13' : 'Sem EAN no feed'}</span>`}</div>
          ${imgs.length > 1 ? `<div class="pd-thumbs">${imgs.map((u, i) => `<button type="button" data-img="${i}" aria-current="${i === state.imgIdx}" aria-label="Foto ${i + 1}"><img src="${esc(u)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}
        </div>

        <div class="pd-info">
          <div class="pd-topline">
            <div class="pd-crumb" title="${esc(p.path.join(' › '))}">${esc(p.path.join(' › ') || p.dept)}</div>
            <div class="pd-tools">
              <button class="tbtn" data-nav="-1" title="Produto anterior (↑)" aria-label="Produto anterior" ${state.sel <= 0 ? 'disabled' : ''}><i class="bi bi-chevron-up"></i></button>
              <button class="tbtn" data-nav="1" title="Próximo produto (↓)" aria-label="Próximo produto" ${state.sel >= state.results.length - 1 ? 'disabled' : ''}><i class="bi bi-chevron-down"></i></button>
              <button class="tbtn d-none d-xl-inline-flex" data-act="focus" title="${focus ? 'Mostrar a lista' : 'Expandir o produto'} (Alt+W)"><i class="bi bi-${focus ? 'layout-sidebar' : 'arrows-angle-expand'}"></i></button>
              <button class="tbtn" data-copy="${esc(`${p.id} - ${p.name} - ${fmtBRL(p.price)}`)}" title="Copiar código, nome e preço"><i class="bi bi-clipboard"></i></button>
              ${p.link ? `<a class="tbtn" href="${esc(p.link)}" target="_blank" rel="noopener" title="Abrir no site"><i class="bi bi-box-arrow-up-right"></i> Site</a>` : ''}
            </div>
          </div>
          <h2 class="pd-title">${esc(p.name)}</h2>
          <div class="pd-brand"><span>Marca <b>${esc(p.brand || '—')}</b></span>${p.emb ? `<span>Embalagem <b>${esc(p.emb)}</b></span>` : ''}</div>

          <div class="pd-buy">
            ${priceHtml(p, { large: true })}
            <div class="pd-avail">
              <span><span class="dot ${st.cls}"></span>${st.text}</span>
              <span><i class="bi bi-shop me-1"></i><strong>${fmtInt(stock.total)} un</strong> em ${stock.withStock} lojas</span>
              ${mine ? `<span class="mine"><i class="bi bi-star-fill me-1 text-primary"></i>Loja ${esc(state.myStore)}: <strong>${fmtInt(mine.qty)} un</strong></span>` : ''}
            </div>
          </div>

          <dl class="pd-codes">
            ${codeCell('Código Kalunga', p.id)}${codeCell('EAN', p.gtin)}${codeCell('Referência', p.mpn)}
            ${plainCell('Embalagem', p.emb)}${plainCell('Peso para frete', p.weight)}${plainCell('Departamento', p.dept)}
          </dl>
        </div>
      </header>

      <div class="pd-body">
        <section class="card-s" aria-label="Descrição">
          <div class="card-s-head"><h3>Descrição</h3></div>
          <div class="pd-desc">${formatDescription(p.desc)}</div>
        </section>

        <section class="card-s" aria-label="Estoque nas lojas">
          <div class="card-s-head"><h3>Estoque nas lojas</h3><span>${fmtInt(stock.total)} un em ${stock.withStock} lojas</span></div>
          <div class="stock-tools">
            <input type="search" class="form-control form-control-sm" id="stockSearch" placeholder="Buscar loja" value="${esc(state.stockView.text)}" aria-label="Buscar loja">
            <div class="form-check form-switch mb-0 text-nowrap small">
              <input class="form-check-input" type="checkbox" role="switch" id="stockOnly" ${state.stockView.onlyWith ? 'checked' : ''}>
              <label class="form-check-label" for="stockOnly">Só com estoque</label>
            </div>
          </div>
          <div class="stock-row stock-head"><span>Loja</span><span>Quantidade</span></div>
          <div class="stock-list" id="stockList">${stockListHtml(stock)}</div>
        </section>
      </div>
    </article>`;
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

  function toggleFocus() {
    if (!selected()) return;
    if (!isWide()) { bootstrap.Offcanvas.getOrCreateInstance(el.detail).toggle(); return; }
    el.body.classList.toggle('focus-detail');
    renderDetail(selected());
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

    // Lista: clique seleciona e mostra o produto (em tela pequena abre o painel)
    el.results.addEventListener('click', (e) => {
      const row = e.target.closest('[data-idx]'); if (!row) return;
      select(+row.dataset.idx, { scroll: false, open: true });
    });

    // Painel do produto
    el.detailBody.addEventListener('click', (e) => {
      const nav = e.target.closest('[data-nav]');
      if (nav) return select(state.sel + +nav.dataset.nav);
      if (e.target.closest('[data-act="focus"]')) return toggleFocus();
      const t = e.target.closest('[data-img]');
      if (t) {
        state.imgIdx = +t.dataset.img;
        const p = selected(); const imgs = imagesOf(p);
        $('#pdImg img').src = imgs[state.imgIdx];
        for (const b of el.detailBody.querySelectorAll('[data-img]')) b.setAttribute('aria-current', String(+b.dataset.img === state.imgIdx));
      }
    });
    el.detailBody.addEventListener('mousemove', (e) => {
      const box = e.target.closest('#pdImg'); if (!box) return;
      const r = box.getBoundingClientRect();
      box.style.setProperty('--zx', `${((e.clientX - r.left) / r.width) * 100}%`);
      box.style.setProperty('--zy', `${((e.clientY - r.top) / r.height) * 100}%`);
    });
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
      if (document.querySelector('.modal.show')) return;

      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        const k = e.code;
        if (k === 'KeyW') { e.preventDefault(); return toggleFocus(); }
        if (k === 'KeyN') { e.preventDefault(); return newSearch(); }
        const n = /^Digit([1-6])$/.exec(k);
        if (n) { e.preventDefault(); return setMode(MODE_KEYS[+n[1] - 1]); }
      }
      if ((e.key === '/' && !typing) || e.key === 'F2') { e.preventDefault(); el.input.focus(); el.input.select(); return; }
      if (e.key === '?' && !typing) { bootstrap.Modal.getOrCreateInstance('#shortcutsModal').show(); return; }
      if (e.key === 'Escape' && el.body.classList.contains('focus-detail')) { e.preventDefault(); return toggleFocus(); }
      if (e.key === 'Escape' && inSearch && el.input.value) { e.preventDefault(); el.input.value = ''; return; }

      if (typing && !inSearch) return;
      if (!state.results.length || state.sel < 0) return;
      const nav = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 };
      if (nav[e.key] != null) { e.preventDefault(); return select(state.sel + nav[e.key]); }
      if (e.key === 'Enter' && !inSearch && !isWide()) { e.preventDefault(); bootstrap.Offcanvas.getOrCreateInstance(el.detail).show(); }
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
    state.initialId = sp.get('id'); // link compartilhado abre no mesmo produto
    if (sp.get('q')) { el.input.value = sp.get('q'); submitSearch(); }
  }

  boot();
})();
