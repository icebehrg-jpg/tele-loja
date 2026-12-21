/* =========================================================================
 * App — controlador de UI
 *  • Tela única: busca no topo, lista compacta à esquerda, produto completo
 *    à direita (foto, preço, códigos, descrição e estoque por loja).
 *  • A busca procura em código, EAN, marca, descrição e referência ao mesmo
 *    tempo e só roda no Enter. O catálogo carrega em segundo plano
 *    (worker + cache IndexedDB); um Enter antecipado fica na fila.
 *  • Estado único → render por template string → delegação de eventos.
 * ========================================================================= */
(() => {
  'use strict';
  const C = window.APP_CONFIG;
  const { esc, highlight, fmtBRL, fmtInt } = U;
  const $ = (s, root = document) => root.querySelector(s);

  const PLACEHOLDER = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#f1f3f6"/><path d="M18 44l9-12 7 8 5-6 7 10z" fill="#cfd5de"/><circle cx="25" cy="24" r="4" fill="#cfd5de"/></svg>');

  /* ---------------- Estado ---------------- */
  const state = {
    items: [], engine: null, ready: false, pending: false, catalogCount: 0,
    q: '', results: [], tokens: [], rendered: 0, sel: -1, imgIdx: 0, initialId: null,
    myStore: U.store.get('myStore', '0162'),
    stockView: { onlyWith: false, text: '' }
  };

  /* ---------------- Elementos ---------------- */
  const el = {
    body: document.body,
    form: $('#searchForm'), input: $('#searchInput'),
    feedInfo: $('#feedInfo'), banner: $('#sourceBanner'), count: $('#resultCount'),
    scroller: $('#resultsScroller'), results: $('#results'), sentinel: $('#sentinel'), empty: $('#emptyState'),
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
  function siteStock(p) {
    if (!p.avail || (p.qty != null && p.qty <= 0)) return { cls: 'out', text: 'Indisponível no site' };
    if (p.qty == null) return { cls: 'ok', text: 'Disponível no site' };
    return { cls: p.qty <= 5 ? 'low' : 'ok', text: `${fmtInt(p.qty)} un no site` };
  }
  const splitPrice = (v) => { const [int, dec] = v.toFixed(2).split('.'); return [fmtInt(+int), dec]; };

  /* =====================================================================
   * Contador (único elemento acima da lista)
   * ===================================================================== */
  const spin = '<span class="spinner-border spinner-border-sm me-2"></span>';
  function renderCount(html) { el.count.innerHTML = html; }

  /* =====================================================================
   * Catálogo (segundo plano)
   * ===================================================================== */
  function onProgress(p) {
    if (state.q) return; // com busca em andamento, o contador mostra a espera
    if (p.stage === 'parse') return renderCount(`${spin}Organizando produtos`);
    if (p.stage === 'fetch') return renderCount(`${spin}Baixando catálogo`);
    if (p.stage === 'read') return renderCount(`${spin}Lendo arquivo`);
    if (p.loaded) renderCount(`${spin}Baixando catálogo, ${(p.loaded / 1048576).toFixed(1).replace('.', ',')} MB`);
  }

  async function loadFeed(opts = {}) {
    state.ready = false;
    if (!state.q) renderCount(`${spin}Preparando catálogo`);
    try {
      const res = opts.file ? await FeedService.loadFile(opts.file, onProgress)
        : opts.demo ? demoCatalog()
        : await FeedService.load({ force: opts.force, onProgress });
      applyCatalog(res);
      if (opts.file || opts.demo || opts.force) U.toast(`Catálogo carregado: ${fmtInt(res.items.length)} produtos`, 'success', 'database-check');
    } catch (e) {
      console.error(e);
      renderCount('Catálogo indisponível. <a href="#" data-action="retry-feed">Tentar de novo</a>');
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
    state.catalogCount = res.items.length;
    const labels = { live: 'Catálogo atualizado', cache: 'Catálogo em cache', file: 'Catálogo do arquivo XML', demo: 'Catálogo de demonstração' };
    const when = res.meta?.updated ? U.fmtDate(res.meta.updated) : U.fmtDate(res.savedAt);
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
    else renderCount(`${fmtInt(state.catalogCount)} produtos no catálogo`);
  }

  /* =====================================================================
   * Busca (somente no Enter)
   * ===================================================================== */
  function submitSearch() {
    const q = el.input.value.trim();
    if (!q) { el.input.focus(); U.toast('Digite o que deseja pesquisar', 'secondary', 'search'); return; }
    state.q = q;
    if (!state.ready) {
      state.pending = true;
      renderCount(`${spin}Carregando catálogo`);
      el.results.innerHTML = ''; el.results.hidden = true;
      el.empty.hidden = false;
      el.empty.innerHTML = '<div class="spinner-border text-primary"></div><strong>Carregando catálogo</strong><span>Sua busca roda assim que terminar.</span>';
      return;
    }
    runSearch({ autoOpen: true });
  }

  function newSearch() {
    el.input.value = state.q = '';
    state.results = []; state.sel = -1;
    el.body.classList.remove('focus-detail');
    renderIdle();
    renderDetailEmpty();
    bootstrap.Offcanvas.getInstance(el.detail)?.hide();
    history.replaceState(null, '', location.pathname);
    el.input.focus();
  }

  function runSearch({ autoOpen = false } = {}) {
    if (!state.engine || !state.q) return;
    const res = state.engine.search({ q: state.q, mode: 'all' });
    state.results = res.items;
    state.tokens = res.tokens;
    saveRecent(state.q);

    const n = res.items.length;
    renderCount(`<strong>${fmtInt(n)}</strong> ${n === 1 ? 'produto encontrado' : 'produtos encontrados'}`);
    renderResults();

    let idx = 0;
    if (state.initialId) { const i = state.results.findIndex((p) => p.id === state.initialId); if (i >= 0) idx = i; state.initialId = null; }
    if (n) select(idx, { scroll: idx > 0 });
    else { state.sel = -1; renderDetailEmpty(); syncUrl(); }

    if (res.exact && autoOpen) {
      if (!isWide()) bootstrap.Offcanvas.getOrCreateInstance(el.detail).show();
      if (SearchEngine.guessMode(state.q) === 'gtin') el.input.select(); // pronto para o próximo bipe
    }
  }

  function syncUrl() {
    if (!state.q) return;
    const sp = new URLSearchParams({ q: state.q });
    const id = selected()?.id;
    if (id) sp.set('id', id);
    history.replaceState(null, '', `?${sp}`);
  }

  function saveRecent(q) {
    const list = U.store.get('recent', []).filter((r) => (r.q ?? r) !== q).map((r) => r.q ?? r);
    list.unshift(q);
    U.store.set('recent', list.slice(0, 6));
  }

  function renderIdle() {
    const recent = U.store.get('recent', []).map((r) => r.q ?? r);
    renderCount(state.ready ? `${fmtInt(state.catalogCount)} produtos no catálogo` : `${spin}Preparando catálogo`);
    el.results.innerHTML = ''; el.results.hidden = true;
    el.empty.hidden = false;
    el.empty.innerHTML = `<i class="bi bi-upc-scan"></i>
      <strong>Digite ou bipe o produto e pressione Enter</strong>
      <span>A busca procura em código, EAN, marca, descrição e referência.</span>
      ${recent.length ? `<div class="recent">${recent.map((q) => `<button type="button" data-q="${esc(q)}"><i class="bi bi-clock-history me-1"></i>${esc(q)}</button>`).join('')}</div>` : ''}`;
  }

  /* =====================================================================
   * Lista de resultados (compacta, render incremental)
   * ===================================================================== */
  function rowHtml(p, i) {
    const st = siteStock(p);
    const [int, dec] = splitPrice(p.price);
    const t = state.tokens;
    // Mostra o EAN/referência na linha só quando foi isso que casou com a busca
    const q = U.onlyDigits(state.q);
    const extra = q.length >= 8 && p.gtin.includes(q) ? `<span class="ms-2">EAN ${highlight(p.gtin, t)}</span>`
      : p.mpn && p.mpn !== p.id && t.some((x) => U.normalize(p.mpn).includes(x)) ? `<span class="ms-2">Ref. ${highlight(p.mpn, t)}</span>` : '';
    return `<div class="row-p${i === state.sel ? ' is-selected' : ''}" role="option" id="opt-${i}" data-idx="${i}" aria-selected="${i === state.sel}">
      <img class="thumb" src="${esc(imgOf(p))}" alt="" loading="lazy" decoding="async" width="40" height="40">
      <div class="min-w-0">
        <p class="p-name">${highlight(p.name, t)}</p>
        <div class="p-codes"><span class="dot ${st.cls}" title="${st.text}"></span>Cód. <b>${highlight(p.id, t)}</b>${extra}</div>
      </div>
      <div class="row-price"><span class="cur">R$</span>${int}<span class="dec">,${dec}</span></div>
    </div>`;
  }

  function renderResults() {
    el.results.innerHTML = '';
    state.rendered = 0;
    el.scroller.scrollTop = 0;
    el.empty.hidden = state.results.length > 0;
    el.results.hidden = !state.results.length;
    if (!state.results.length) {
      el.empty.innerHTML = `<i class="bi bi-search"></i>
        <strong>Nenhum produto encontrado para “${esc(state.q)}”</strong>
        <span>Confira a grafia ou tente uma parte do nome, o código ou o EAN.</span>`;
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
    if (idx !== state.sel) state.imgIdx = 0;
    state.sel = idx;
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

  /** Campo de código: valor grande; clique copia (os que fazem sentido copiar) */
  function field(label, value, { copy = false, wide = false } = {}) {
    const v = value ? esc(value) : '<span class="muted">—</span>';
    const inner = copy && value
      ? `<button type="button" class="fv fv-copy" data-copy="${esc(value)}" title="Clique para copiar">${v}<i class="bi bi-copy"></i></button>`
      : `<span class="fv">${v}</span>`;
    return `<div class="fld${wide ? ' fld-wide' : ''}"><dt>${label}</dt><dd>${inner}</dd></div>`;
  }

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
    const imgs = imagesOf(p);
    const [int, dec] = splitPrice(p.price);
    el.detailBody.innerHTML = `<article class="pd" data-id="${esc(p.id)}">
      <div class="pd-main">
        <header class="pd-head card-s">
          <div class="pd-gallery">
            <div class="pd-img" id="pdImg"><img src="${esc(imgs[Math.min(state.imgIdx, imgs.length - 1)])}" alt="${esc(p.name)}" decoding="async"></div>
            ${imgs.length > 1 ? `<div class="pd-thumbs">${imgs.map((u, i) => `<button type="button" data-img="${i}" aria-current="${i === state.imgIdx}" aria-label="Foto ${i + 1}"><img src="${esc(u)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}
          </div>
          <div class="pd-info">
            <div class="pd-crumb" title="${esc(p.path.join(' › '))}">${esc(p.path.join(' › ') || p.dept)}</div>
            <h2 class="pd-title">${esc(p.name)}</h2>
            <div class="pd-price" aria-label="Preço ${fmtBRL(p.price)}">
              <span class="cur">R$</span><span class="int">${int}</span><span class="dec">,${dec}</span>
              <span class="pd-inst">${installments(p)}</span>
            </div>
            <dl class="pd-fields">
              ${field('Código', p.id, { copy: true })}
              ${field('EAN', p.gtin, { copy: true })}
              ${field('Referência', p.mpn, { copy: true })}
              ${field('Marca', p.brand)}
              ${field('Embalagem', p.emb)}
              ${field('Peso', p.weight)}
            </dl>
          </div>
        </header>

        <section class="card-s pd-desc-card" aria-label="Descrição">
          <div class="card-s-head"><h3>Descrição</h3></div>
          <div class="pd-desc">${formatDescription(p.desc)}</div>
        </section>
      </div>

      <section class="card-s pd-stock" aria-label="Estoque nas lojas">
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
  }

  /* =====================================================================
   * Eventos
   * ===================================================================== */
  function bind() {
    el.form.addEventListener('submit', (e) => { e.preventDefault(); submitSearch(); });
    el.empty.addEventListener('click', (e) => {
      const b = e.target.closest('[data-q]'); if (!b) return;
      el.input.value = b.dataset.q; submitSearch();
    });

    // Lista: clique seleciona e mostra o produto (em tela pequena abre o painel)
    el.results.addEventListener('click', (e) => {
      const row = e.target.closest('[data-idx]'); if (!row) return;
      select(+row.dataset.idx, { scroll: false, open: true });
    });

    // Painel do produto
    el.detailBody.addEventListener('click', (e) => {
      const t = e.target.closest('[data-img]'); if (!t) return;
      state.imgIdx = +t.dataset.img;
      $('#pdImg img').src = imagesOf(selected())[state.imgIdx];
      for (const b of el.detailBody.querySelectorAll('[data-img]')) b.setAttribute('aria-current', String(+b.dataset.img === state.imgIdx));
    });
    el.detailBody.addEventListener('mousemove', (e) => {
      const box = e.target.closest('#pdImg'); if (!box) return;
      const r = box.getBoundingClientRect();
      box.style.setProperty('--zx', `${((e.clientX - r.left) / r.width) * 100}%`);
      box.style.setProperty('--zy', `${((e.clientY - r.top) / r.height) * 100}%`);
    });
    el.detailBody.addEventListener('input', U.debounce((e) => { if (e.target.id === 'stockSearch') { state.stockView.text = e.target.value; refreshStock(); } }, 80));
    el.detailBody.addEventListener('change', (e) => { if (e.target.id === 'stockOnly') { state.stockView.onlyWith = e.target.checked; refreshStock(); } });

    // Copiar (com confirmação visual no próprio campo) / ações gerais
    document.addEventListener('click', async (e) => {
      const c = e.target.closest('[data-copy]');
      if (c) {
        if (await U.copy(c.dataset.copy)) {
          c.classList.add('is-copied');
          setTimeout(() => c.classList.remove('is-copied'), 1200);
          U.toast(`Copiado: ${c.dataset.copy.slice(0, 60)}`, 'dark', 'clipboard-check');
        }
        return;
      }
      const a = e.target.closest('[data-action]')?.dataset.action; if (!a) return;
      e.preventDefault();
      if (a === 'retry-feed') loadFeed({ force: true });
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
        if (e.code === 'KeyW') { e.preventDefault(); return toggleFocus(); }
        if (e.code === 'KeyN') { e.preventDefault(); return newSearch(); }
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
    el.input.focus();
    const sp = new URLSearchParams(location.search);
    state.initialId = sp.get('id'); // link compartilhado abre no mesmo produto
    loadFeed();
    if (sp.get('q')) { el.input.value = sp.get('q'); submitSearch(); }
  }

  boot();
})();
