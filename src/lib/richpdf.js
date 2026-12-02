'use strict';
// Mise en forme riche des modèles (éditeur visuel façon Canva) : HTML limité à quelques balises sûres,
// converti en blocs puis dessiné dans le PDF (polices, tailles, gras, italique, souligné, couleur, surligneur, alignement).

const { StandardFonts, rgb } = require('pdf-lib');

const BLOCKS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'li', 'ul', 'ol', 'hr', 'br', 'blockquote']);
const INLINE = new Set(['b', 'strong', 'i', 'em', 'u', 'span', 'font', 's', 'strike', 'sub', 'sup', 'mark']);
const FONTS = { sans: 'Helvetica', serif: 'Times', mono: 'Courier' };
const SIZES = { 1: 8, 2: 9.5, 3: 11, 4: 13, 5: 16, 6: 20, 7: 26 }; // <font size> d'execCommand

const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const encode = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Couleur CSS (#rgb, #rrggbb, rgb()) → [r,g,b] entre 0 et 1, ou null. */
function color(v) {
  if (!v) return null;
  v = String(v).trim().toLowerCase();
  const named = { black: '#000000', white: '#ffffff', red: '#d32f2f', blue: '#1565c0', green: '#2e7d32', yellow: '#fff176', orange: '#ef6c00', purple: '#6a1b9a', gray: '#757575', grey: '#757575' };
  if (named[v]) v = named[v];
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) return m[1].split('').map((c) => parseInt(c + c, 16) / 255);
  m = /^#([0-9a-f]{6})$/.exec(v);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(v);
  if (m) return [m[1], m[2], m[3]].map((x) => Math.min(255, Number(x)) / 255);
  return null;
}
const hex = (c) => `#${c.map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('')}`;
const famOf = (v) => { v = String(v || '').toLowerCase(); return /courier|mono/.test(v) ? 'mono' : /times|georgia|serif|garamond/.test(v) && !/sans/.test(v) ? 'serif' : /helvetica|arial|sans|inter|jakarta|verdana/.test(v) ? 'sans' : null; };
const sizeOf = (v) => { const m = /([\d.]+)\s*(px|pt|em|rem)?/.exec(String(v || '')); if (!m) return null; const n = Number(m[1]); const pt = m[2] === 'px' ? n * 0.75 : m[2] === 'em' || m[2] === 'rem' ? n * 11 : n; return pt >= 6 && pt <= 48 ? pt : null; };
const styleMap = (st) => Object.fromEntries(String(st || '').split(';').map((x) => x.split(':').map((y) => y.trim().toLowerCase())).filter((x) => x.length === 2 && x[0]));

/**
 * HTML de l'éditeur → HTML sûr (seules les balises et propriétés utiles sont gardées).
 * Sert aussi à nettoyer ce qui est renvoyé au navigateur.
 */
function sanitize(html) {
  const out = [];
  const re = /<\/?([a-z0-9]+)([^>]*)>|([^<]+)/gi;
  let m;
  const stack = [];
  html = String(html || '').slice(0, 200000).replace(/<(script|style|iframe|object|svg|math)[\s\S]*?<\/\1>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  while ((m = re.exec(html))) {
    if (m[3] !== undefined) { out.push(encode(decode(m[3]))); continue; }
    const tag = m[1].toLowerCase(), closing = m[0][1] === '/';
    if (!BLOCKS.has(tag) && !INLINE.has(tag)) continue;
    if (closing) { if (!['br', 'hr'].includes(tag)) { const i = stack.lastIndexOf(tag === 'font' ? 'span' : tag); if (i >= 0) { while (stack.length > i) out.push(`</${stack.pop()}>`); } } continue; }
    if (tag === 'br' || tag === 'hr') { out.push(`<${tag}>`); continue; }
    const attrs = m[2] || '';
    const st = styleMap((/style\s*=\s*"([^"]*)"/i.exec(attrs) || /style\s*=\s*'([^']*)'/i.exec(attrs) || [])[1]);
    const keep = [];
    const c = color(st.color) || (tag === 'font' && color((/color\s*=\s*"?([#\w(),\s]+?)"?(\s|$)/i.exec(attrs) || [])[1]));
    const bg = color(st['background-color'] || st.background);
    const fam = famOf(st['font-family']) || (tag === 'font' && famOf((/face\s*=\s*"([^"]*)"/i.exec(attrs) || [])[1]));
    const sz = sizeOf(st['font-size']) || (tag === 'font' && SIZES[(/size\s*=\s*"?(\d)/i.exec(attrs) || [])[1]]);
    const al = (st['text-align'] || (/align\s*=\s*"?(\w+)/i.exec(attrs) || [])[1] || '').toLowerCase();
    if (c) keep.push(`color:${hex(c)}`);
    if (bg && bg.some((x) => x < 0.99)) keep.push(`background-color:${hex(bg)}`);
    if (fam) keep.push(`font-family:${fam}`);
    if (sz) keep.push(`font-size:${sz}pt`);
    if (['center', 'right', 'justify', 'left'].includes(al) && BLOCKS.has(tag)) keep.push(`text-align:${al}`);
    if (/font-weight\s*:\s*(bold|[6-9]00)/.test(Object.entries(st).map(([k, v]) => `${k}:${v}`).join(';'))) keep.push('font-weight:bold');
    if (st['font-style'] === 'italic') keep.push('font-style:italic');
    if (/underline/.test(st['text-decoration'] || st['text-decoration-line'] || '')) keep.push('text-decoration:underline');
    const t = tag === 'font' ? 'span' : tag;
    out.push(`<${t}${keep.length ? ` style="${keep.join(';')}"` : ''}>`);
    stack.push(t);
  }
  while (stack.length) out.push(`</${stack.pop()}>`);
  return out.join('');
}

/** HTML sûr → blocs { type, align, list, index, runs:[{ text, b, i, u, color, bg, fam, size }] }. */
function toBlocks(html) {
  const blocks = [];
  let cur = null;
  const st = [{}];
  const lists = [];
  const newBlock = (type, align) => { cur = { type, align: align || st[st.length - 1].align || 'left', runs: [] }; if (type === 'li') { const l = lists[lists.length - 1] || { kind: 'ul', n: 0 }; l.n++; cur.list = l.kind; cur.index = l.n; cur.depth = lists.length; } blocks.push(cur); };
  const re = /<(\/?)([a-z0-9]+)(?:\s+style="([^"]*)")?>|([^<]+)/gi;
  let m;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) {
      const text = decode(m[4]);
      if (!text.trim() && !cur) continue;
      if (!cur) newBlock('p');
      const s = st[st.length - 1];
      cur.runs.push({ text, b: s.b, i: s.i, u: s.u, color: s.color, bg: s.bg, fam: s.fam, size: s.size });
      continue;
    }
    const close = m[1] === '/', tag = m[2].toLowerCase(), css = styleMap(m[3]);
    if (tag === 'br') { if (cur) cur.runs.push({ text: '\n' }); else newBlock('p'); continue; }
    if (tag === 'hr') { blocks.push({ type: 'hr' }); cur = null; continue; }
    if (close) {
      if (['ul', 'ol'].includes(tag)) lists.pop();
      if (BLOCKS.has(tag)) cur = null;
      if (st.length > 1) st.pop();
      continue;
    }
    const parent = st[st.length - 1];
    const s = { ...parent };
    if (['b', 'strong', 'h1', 'h2', 'h3'].includes(tag) || css['font-weight'] === 'bold') s.b = true;
    if (['i', 'em'].includes(tag) || css['font-style'] === 'italic') s.i = true;
    if (tag === 'u' || /underline/.test(css['text-decoration'] || '')) s.u = true;
    if (css.color) s.color = color(css.color);
    if (css['background-color']) s.bg = color(css['background-color']);
    if (tag === 'mark' && !s.bg) s.bg = color('#fff176');
    if (css['font-family']) s.fam = css['font-family'];
    if (css['font-size']) s.size = sizeOf(css['font-size']);
    if (tag === 'h1') s.size = s.size || 18; if (tag === 'h2') s.size = s.size || 14.5; if (tag === 'h3') s.size = s.size || 12.5;
    if (css['text-align']) s.align = css['text-align'];
    st.push(s);
    if (['ul', 'ol'].includes(tag)) { lists.push({ kind: tag, n: 0 }); cur = null; continue; }
    if (['p', 'div', 'h1', 'h2', 'h3', 'li', 'blockquote'].includes(tag)) newBlock(tag === 'div' || tag === 'blockquote' ? 'p' : tag, s.align);
  }
  return blocks.filter((b) => b.type === 'hr' || b.runs.some((r) => r.text.trim()) || b.runs.length);
}

/**
 * Dessine les blocs dans le PDF à partir de la position y ; renvoie la nouvelle position.
 * ctx : { pdf, page, newPage(), L, R, accent, ink, safe, heading(blockType, text) facultatif }
 */
async function draw(blocks, ctx) {
  const cache = {};
  const font = async (fam, b, i) => {
    const F = FONTS[fam] || FONTS[ctx.baseFam] || 'Helvetica';
    const name = F === 'Times' ? (b && i ? 'TimesRomanBoldItalic' : b ? 'TimesRomanBold' : i ? 'TimesRomanItalic' : 'TimesRoman')
      : F === 'Courier' ? (b && i ? 'CourierBoldOblique' : b ? 'CourierBold' : i ? 'CourierOblique' : 'Courier')
        : (b && i ? 'HelveticaBoldOblique' : b ? 'HelveticaBold' : i ? 'HelveticaOblique' : 'Helvetica');
    cache[name] = cache[name] || await ctx.pdf.embedFont(StandardFonts[name]);
    return cache[name];
  };
  const { L, R } = ctx;
  let y = ctx.y;
  const ensure = (h) => { if (y - h < 60) { ctx.newPage(); y = ctx.top; } };
  for (const bl of blocks) {
    if (bl.type === 'hr') { ensure(14); ctx.page().drawLine({ start: { x: L, y: y - 4 }, end: { x: R, y: y - 4 }, thickness: 0.6, color: rgb(0.75, 0.72, 0.7) }); y -= 14; continue; }
    const indent = bl.type === 'li' ? 16 * (bl.depth || 1) : 0;
    const x0 = L + indent, width = R - x0;
    const defSize = bl.type === 'h1' ? 18 : bl.type === 'h2' ? 14.5 : bl.type === 'h3' ? 12.5 : ctx.baseSize;
    if (['h1', 'h2', 'h3'].includes(bl.type)) y -= 6;
    // Mots avec leur style (les retours à la ligne forcés sont gardés)
    const words = [];
    for (const r of bl.runs) {
      const size = r.size || defSize, f = await font(famOf(r.fam) || r.fam, r.b || ['h1', 'h2', 'h3'].includes(bl.type), r.i);
      const col = r.color ? rgb(...r.color) : ['h1', 'h2'].includes(bl.type) ? ctx.accent : ctx.ink;
      const parts = ctx.safe(r.text).split(/(\n| )/);
      for (const p of parts) {
        if (p === '\n') words.push({ br: true });
        else if (p === ' ') words.push({ space: true, f, size, w: f.widthOfTextAtSize(' ', size), bg: r.bg, u: r.u, col });
        else if (p) words.push({ text: p, f, size, w: f.widthOfTextAtSize(p, size), bg: r.bg, u: r.u, col });
      }
    }
    // Lignes
    const lines = [];
    let line = [], lw = 0;
    const push = (forced) => { while (line.length && line[line.length - 1].space) { lw -= line.pop().w; } lines.push({ items: line, w: lw, forced }); line = []; lw = 0; };
    for (const w of words) {
      if (w.br) { push(true); continue; }
      if (w.space && !line.length) continue;
      if (!w.space && lw + w.w > width && line.length) push(false);
      line.push(w); lw += w.w;
    }
    if (line.length || !lines.length) push(true);
    lines.forEach((ln, idx) => {
      const lh = Math.max(ctx.baseSize, ...ln.items.map((w) => w.size || 0)) * 1.42;
      ensure(lh);
      const base = y - lh * 0.78;
      let x = x0, gap = 0;
      const spaces = ln.items.filter((w) => w.space).length;
      if (bl.align === 'center') x = x0 + (width - ln.w) / 2;
      else if (bl.align === 'right') x = x0 + width - ln.w;
      else if (bl.align === 'justify' && !ln.forced && idx < lines.length - 1 && spaces) gap = (width - ln.w) / spaces;
      if (idx === 0 && bl.type === 'li') {
        const f0 = ln.items.find((w) => w.f)?.f, s0 = ln.items.find((w) => w.size)?.size || ctx.baseSize;
        if (f0) ctx.page().drawText(bl.list === 'ol' ? `${bl.index}.` : '•', { x: x0 - 12, y: base, size: s0, font: f0, color: ctx.accent });
      }
      for (const w of ln.items) {
        const ww = w.w + (w.space ? gap : 0);
        if (w.bg) ctx.page().drawRectangle({ x: x - 0.5, y: base - w.size * 0.25, width: ww + 1, height: w.size * 1.18, color: rgb(...w.bg) });
        if (!w.space) ctx.page().drawText(w.text, { x, y: base, size: w.size, font: w.f, color: w.col });
        if (w.u) ctx.page().drawLine({ start: { x, y: base - 1.5 }, end: { x: x + ww, y: base - 1.5 }, thickness: 0.6, color: w.col });
        x += ww;
      }
      y -= lh;
    });
    y -= bl.type === 'li' ? 2 : 6;
  }
  return y;
}

/** Texte simple des modèles (« # titre », « - liste », **gras**) → HTML de l'éditeur. */
function fromText(text) {
  const out = []; let list = false;
  for (const raw of String(text || '').split('\n')) {
    const l = raw.trimEnd();
    const inline = (s) => encode(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    if (/^\s*[-•*]\s+/.test(l)) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(l.replace(/^\s*[-•*]\s+/, ''))}</li>`); continue; }
    if (list) { out.push('</ul>'); list = false; }
    if (!l.trim()) continue;
    if (/^##\s+/.test(l)) out.push(`<h3>${inline(l.replace(/^##\s+/, ''))}</h3>`);
    else if (/^#\s+/.test(l)) out.push(`<h2>${inline(l.replace(/^#\s+/, ''))}</h2>`);
    else out.push(`<p>${inline(l)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('');
}

module.exports = { sanitize, toBlocks, draw, fromText, encode };
