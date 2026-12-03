'use strict';
// Lecture d'un organigramme déjà mis en page (PDF) : on retrouve chaque salarié par son nom, sa
// position sur la page, puis on propose « qui dépend de qui » d'après la mise en page :
//   - les cartes sont rangées en lignes (de haut en bas) : la ligne du haut est la direction ;
//   - chaque personne dépend de la personne la plus proche horizontalement dans la ligne au-dessus ;
//   - une colonne de cartes empilées sous une même carte (liste verticale) dépend de cette carte de tête.
// C'est une proposition : l'administrateur la relit et la corrige avant de l'appliquer.

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();

async function textItems(buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
  const page = await doc.getPage(1); // organigramme : première page
  const vp = page.getViewport({ scale: 1 });
  const items = (await page.getTextContent()).items.filter((it) => it.str && it.str.trim())
    .map((it) => ({ s: it.str, n: norm(it.str), x: it.transform[4] + (it.width || 0) / 2, y: vp.height - it.transform[5], h: Math.abs(it.transform[3]) || 10 }));
  await doc.destroy();
  return { items, width: vp.width, height: vp.height };
}

/** Position de chaque salarié trouvé sur la page (nom et prénom dans le même bloc de texte). */
function locate(items, emps) {
  const found = [];
  for (const e of emps) {
    const last = norm(e.last_name).split(' ').filter((w) => w.length > 1), first = norm(e.first_name).split(' ').filter((w) => w.length > 1);
    if (!last.length || !first.length) continue;
    const has = (txt, words) => words.every((w) => ` ${txt} `.includes(` ${w} `));
    let best = null;
    for (const it of items) {
      if (!has(it.n, last) && !has(it.n, first)) continue;
      if (has(it.n, last) && has(it.n, first)) { best = { x: it.x, y: it.y }; break; }
      // Nom et prénom sur deux lignes voisines de la même carte
      const other = items.find((o) => o !== it && Math.abs(o.x - it.x) < 120 && Math.abs(o.y - it.y) < it.h * 3 && has(o.n, has(it.n, last) ? first : last));
      if (other) { best = { x: (it.x + other.x) / 2, y: Math.min(it.y, other.y) }; break; }
    }
    if (best) found.push({ id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, ...best });
  }
  // Un même bloc attribué à deux fiches (homonymes) : on n'en garde aucune
  return found.filter((f) => found.filter((g) => Math.abs(g.x - f.x) < 2 && Math.abs(g.y - f.y) < 2).length === 1);
}

/** Lignes de cartes, puis rattachements proposés. */
function propose(found, width) {
  if (!found.length) return [];
  const ys = found.map((f) => f.y).sort((a, b) => a - b);
  // Seuil de ligne : une fraction de l'écart typique entre deux cartes
  const gaps = ys.slice(1).map((y, i) => y - ys[i]).filter((g) => g > 10).sort((a, b) => a - b); // les petits décalages d'une même ligne ne comptent pas
  const tol = Math.max(6, (gaps[0] || 30) * 0.45); // moitié du plus petit écart entre deux cartes
  const rows = [];
  for (const f of [...found].sort((a, b) => a.y - b.y)) {
    const r = rows.find((x) => Math.abs(x.y - f.y) <= tol);
    if (r) r.items.push(f); else rows.push({ y: f.y, items: [f] });
  }
  rows.forEach((r, i) => r.items.forEach((f) => { f.row = i; }));
  const colTol = Math.max(30, width / 40);
  // Écart « entre deux niveaux » : le plus grand écart entre lignes ; un écart nettement plus petit dans une
  // même colonne signale une liste verticale de collègues (même responsable que la carte du dessus)
  const rowGaps = rows.slice(1).map((r, i) => r.y - rows[i].y);
  const levelGap = Math.max(0, ...rowGaps);
  const mgr = new Map();
  const out = [];
  for (const f of [...found].sort((a, b) => a.row - b.row || a.x - b.x)) {
    let manager = null;
    if (f.row > 0) {
      const up = found.filter((g) => g.row < f.row && Math.abs(g.x - f.x) <= colTol).sort((a, b) => b.row - a.row)[0];
      if (up && f.y - up.y < levelGap * 0.75) manager = mgr.get(up.id) || null;
      else {
        for (let r = f.row - 1; r >= 0 && !manager; r--) {
          const near = rows[r].items.reduce((b, g) => (!b || Math.abs(g.x - f.x) < Math.abs(b.x - f.x) ? g : b), null);
          if (near && Math.abs(near.x - f.x) <= width / 3) manager = near;
        }
      }
    }
    mgr.set(f.id, manager);
    out.push({ id: f.id, name: f.name, row: f.row, manager_id: manager ? manager.id : null, manager: manager ? manager.name : null });
  }
  // Niveau proposé : ligne du haut = direction ; personne qui a des rattachés = responsable ; sinon salarié
  for (const o of out) o.org_level = o.row === 0 ? 'direction' : out.some((x) => x.manager_id === o.id) ? 'responsable' : 'salarie';
  return out.sort((a, b) => a.row - b.row || a.name.localeCompare(b.name, 'fr'));
}

async function readOrgchart(buffer, emps) {
  const { items, width } = await textItems(buffer);
  const found = locate(items, emps);
  return { proposals: propose(found, width), not_found: emps.filter((e) => !found.some((f) => f.id === e.id)).map((e) => `${e.first_name} ${String(e.last_name).toUpperCase()}`) };
}

/** Niveau déduit de l'intitulé de poste quand il n'a pas été choisi (couleurs de la légende). */
function levelFromTitle(t) {
  const x = String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/\b(gerant|gerante|directeur|directrice|president|presidente|dirigeant|dirigeante|co-?gerant)\b/.test(x)) return 'direction';
  if (/\b(responsable|manager|chef)\b/.test(x)) return 'responsable';
  if (/\breferent/.test(x)) return 'referent';
  return 'salarie';
}

module.exports = { readOrgchart, locate, propose, levelFromTitle };
