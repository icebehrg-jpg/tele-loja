/* =========================================================================
 * Barcode — gera SVG EAN-13 (aceita UPC-A de 12 dígitos) sem dependências
 * ========================================================================= */
(() => {
  'use strict';
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
  const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
  const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

  const checksumOk = (d) => {
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += +d[i] * (i % 2 ? 3 : 1);
    return (10 - (sum % 10)) % 10 === +d[12];
  };

  function normalizeEan(code) {
    let d = (code || '').replace(/\D/g, '');
    if (d.length === 12) d = '0' + d;
    if (d.length === 14 && d[0] === '0') d = d.slice(1);
    return d.length === 13 && checksumOk(d) ? d : null;
  }

  function ean13Svg(code, { height = 56, module = 2 } = {}) {
    const d = normalizeEan(code);
    if (!d) return null;
    const parity = PARITY[+d[0]];
    let bits = '101';
    for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === 'L' ? L : G)[+d[i]];
    bits += '01010';
    for (let i = 7; i <= 12; i++) bits += R[+d[i]];
    bits += '101';

    const quiet = 9 * module;
    const w = bits.length * module + quiet * 2;
    const guard = new Set([0, 1, 2, 45, 46, 47, 48, 49, 92, 93, 94]);
    let rects = '';
    for (let i = 0; i < bits.length; i++) {
      if (bits[i] !== '1') continue;
      const h = guard.has(i) ? height + 8 : height;
      rects += `<rect x="${quiet + i * module}" y="0" width="${module}" height="${h}"/>`;
    }
    const ty = height + 20;
    const txt = (x, s) => `<text x="${x}" y="${ty}" text-anchor="middle">${s}</text>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${height + 24}" class="barcode" role="img" aria-label="EAN ${d}">
      <rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g>
      <g font-family="ui-monospace,monospace" font-size="${module * 7}" fill="#000">
        ${txt(quiet - module * 5, d[0])}${txt(quiet + 24 * module, d.slice(1, 7))}${txt(quiet + 71 * module, d.slice(7))}
      </g></svg>`;
  }

  window.Barcode = Object.freeze({ ean13Svg, normalizeEan });
})();
