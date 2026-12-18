/* =========================================================================
 * Utilitários puros (sem dependência de DOM, exceto toast/clipboard)
 * ========================================================================= */
(() => {
  'use strict';

  const DIACRITICS = /[\u0300-\u036f]/g;
  const normalize = (s) => (s ?? '').toString().normalize('NFD').replace(DIACRITICS, '').toLowerCase();
  const compact = (s) => normalize(s).replace(/[^a-z0-9]+/g, '');
  const onlyDigits = (s) => (s ?? '').toString().replace(/\D+/g, '');

  const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const int = new Intl.NumberFormat('pt-BR');
  const dt = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const fmtBRL = (v) => brl.format(Number.isFinite(v) ? v : 0);
  const fmtInt = (v) => int.format(v || 0);
  const fmtDate = (d) => (d ? dt.format(new Date(d)) : '—');

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => (s ?? '').toString().replace(/[&<>"']/g, (c) => ESC[c]);

  /** Destaca tokens ignorando acentos/caixa, preservando o texto original. */
  function highlight(text, tokens) {
    text = (text ?? '').toString();
    if (!tokens || !tokens.length) return esc(text);
    let norm = '';
    const map = [];
    for (let i = 0; i < text.length; i++) {
      const n = normalize(text[i]);
      for (let k = 0; k < n.length; k++) { norm += n[k]; map.push(i); }
    }
    const ranges = [];
    for (const t of tokens) {
      if (!t || t.length < 1) continue;
      let from = 0, at;
      while ((at = norm.indexOf(t, from)) !== -1) {
        ranges.push([map[at], map[at + t.length - 1] + 1]);
        from = at + t.length;
      }
    }
    if (!ranges.length) return esc(text);
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [ranges[0].slice()];
    for (let i = 1; i < ranges.length; i++) {
      const last = merged[merged.length - 1];
      if (ranges[i][0] <= last[1]) last[1] = Math.max(last[1], ranges[i][1]);
      else merged.push(ranges[i].slice());
    }
    let out = '', pos = 0;
    for (const [a, b] of merged) {
      out += esc(text.slice(pos, a)) + '<mark>' + esc(text.slice(a, b)) + '</mark>';
      pos = b;
    }
    return out + esc(text.slice(pos));
  }

  function debounce(fn, ms) {
    let t;
    const d = (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
    d.flush = (...args) => { clearTimeout(t); fn(...args); };
    d.cancel = () => clearTimeout(t);
    return d;
  }

  /** FNV-1a 32 bits — hash rápido para seeds determinísticos */
  function hash32(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return h >>> 0;
  }
  /** PRNG determinístico */
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem('klg:' + key); return v == null ? fallback : JSON.parse(v); }
      catch { return fallback; }
    },
    set(key, value) { try { localStorage.setItem('klg:' + key, JSON.stringify(value)); } catch { /* quota/privado */ } }
  };

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove(); return ok;
    }
  }

  function toast(message, variant = 'dark', icon = 'info-circle') {
    const stack = document.getElementById('toastStack');
    if (!stack || !window.bootstrap) return;
    const el = document.createElement('div');
    el.className = `toast align-items-center text-bg-${variant} border-0`;
    el.setAttribute('role', 'status');
    el.innerHTML = `<div class="d-flex"><div class="toast-body"><i class="bi bi-${icon} me-2"></i>${esc(message)}</div>
      <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Fechar"></button></div>`;
    stack.appendChild(el);
    el.addEventListener('hidden.bs.toast', () => el.remove(), { once: true });
    bootstrap.Toast.getOrCreateInstance(el, { delay: 2600 }).show();
  }

  function maskDoc(v) {
    const d = onlyDigits(v).slice(0, 14);
    if (d.length <= 11) return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
    return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
      .replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d{1,2})$/, '$1-$2');
  }
  function maskPhone(v) {
    const d = onlyDigits(v).slice(0, 11);
    if (d.length <= 10) return d.replace(/^(\d{2})(\d)/, '($1) $2').replace(/(\d{4})(\d{1,4})$/, '$1-$2');
    return d.replace(/^(\d{2})(\d)/, '($1) $2').replace(/(\d{5})(\d{1,4})$/, '$1-$2');
  }

  const timeAgo = (minutes) => minutes < 1 ? 'agora' : minutes < 60 ? `há ${minutes} min` : `há ${Math.round(minutes / 60)} h`;

  window.U = Object.freeze({
    normalize, compact, onlyDigits, esc, highlight, debounce, hash32, mulberry32,
    fmtBRL, fmtInt, fmtDate, store, copy, toast, maskDoc, maskPhone, timeAgo
  });
})();
