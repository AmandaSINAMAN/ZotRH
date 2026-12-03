'use strict';
// Lecture d'un tableau d'horaires collé depuis Excel (colonnes séparées par des tabulations, cellules
// multi-lignes entre guillemets) : « 8h00 - 12h00 / 13h00 - 17h00 », « Repos mardi après-midi »,
// « vendredi 7h00 - 11h00 », jour de formation (école)… On en tire une semaine type par personne.

const DAYS = { lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6, dimanche: 7 };
const nrm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Découpe un texte TSV en lignes de cellules, en respectant les cellules entre guillemets (retours à la ligne). */
function parseTsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  const s = String(text || '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && cell.trim() === '') { quoted = true; cell = ''; } else if (c === '\t') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  row.push(cell); rows.push(row);
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some(Boolean));
}

const hm = (h, m) => `${String(Number(h)).padStart(2, '0')}:${String(Number(m || 0)).padStart(2, '0')}`;
const RANGE = /(\d{1,2})\s*h\s*(\d{2})?\s*(?:-|–|à|a)\s*(\d{1,2})\s*h\s*(\d{2})?/gi;
const ranges = (s) => [...String(s).matchAll(RANGE)].map((m) => ({ start: hm(m[1], m[2]), end: hm(m[3], m[4]) })).filter((r) => r.end > r.start);
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

/**
 * Horaires d'une personne -> créneaux de la semaine type (lundi à vendredi par défaut).
 * formation : jour d'école (alternance), noté « Formation » sur la semaine type (temps de travail).
 */
function parseSchedule(text, formation) {
  const notes = [];
  const lines = String(text || '').split(/\n|(?<=\d)\s*\/\s*(?=repos)/i).map((l) => l.trim()).filter(Boolean);
  let base = []; const perDay = {}; const restAm = new Set(), restPm = new Set(), restDay = new Set();
  for (const line of lines) {
    const n = nrm(line);
    if (/\bou\b/.test(n) && ranges(line).length) notes.push('plusieurs horaires possibles (« ou ») : le premier est retenu, à vérifier');
    if (/altern/.test(n)) notes.push('repos alterné une semaine sur deux : non reporté, à ajuster semaine par semaine');
    const rest = /repos\s+(?:le\s+)?(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s*(apres[- ]?midi|matin)?/.exec(n);
    if (rest && !/altern/.test(n)) {
      const d = DAYS[rest[1]];
      if (!rest[2]) restDay.add(d); else if (rest[2].startsWith('matin')) restAm.add(d); else restPm.add(d);
    }
    const dayHead = /^(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/.exec(n);
    // « 7h - 12h00 ou 7h30 - 12h00 / 12h30 - 15h30 » : on garde la première variante avant « ou »
    let r = ranges(line.replace(/\bou\b\s*\d{1,2}\s*h\s*\d{0,2}\s*(?:-|–|à)\s*\d{1,2}\s*h\s*\d{0,2}/i, ''));
    if (!r.length || (rest && !/\d\s*h/.test(n.replace(/repos.*/, '')))) continue;
    if (dayHead) perDay[DAYS[dayHead[1]]] = r;
    else if (!base.length) base = r;
    else if (r.length) notes.push(`ligne non reprise : « ${line} »`);
  }
  // Une ligne « 8h30 - 12h30 » seule après la ligne principale (sans jour) : on la signale plutôt que de deviner
  const slots = [];
  const f = formation ? DAYS[nrm(formation)] : null;
  if (formation && formation !== '-' && !f) notes.push(`jour de formation non reconnu : « ${formation} »`);
  for (let d = 1; d <= 5; d++) {
    if (restDay.has(d)) continue;
    let r = perDay[d] || base;
    if (!r.length) continue;
    if (restPm.has(d)) r = r.filter((x) => mins(x.start) < 12 * 60 + 30).slice(0, 1);
    if (restAm.has(d)) r = r.filter((x) => mins(x.end) > 12 * 60 + 30).slice(-1);
    for (const x of r.slice(0, 2)) slots.push({ weekday: d, start_time: x.start, end_time: x.end, break_minutes: 0, label: d === f ? 'Formation' : null });
  }
  if (!base.length && !Object.keys(perDay).length) notes.push('aucun horaire reconnu');
  return { slots, notes: [...new Set(notes)] };
}

/** Repère les en-têtes (Nom & Prénom, Horaires, Formation, Téléphone, Adresse mail) et lit chaque personne. */
function parseTable(text) {
  const rows = parseTsv(text);
  const out = []; let cols = null;
  for (const r of rows) {
    const low = r.map(nrm);
    const iName = low.findIndex((x) => /^nom( & | et | )prenom$|^prenom( & | et | )nom$|^nom$/.test(x));
    if (iName >= 0 && low.some((x) => x.startsWith('horaire'))) {
      cols = { name: iName, hours: low.findIndex((x) => x.startsWith('horaire')), formation: low.findIndex((x) => x.startsWith('formation')), phone: low.findIndex((x) => x.startsWith('telephone')), email: low.findIndex((x) => /mail/.test(x)), job: 0, service: r[0] };
      continue;
    }
    if (!cols || !r[cols.name] || !r[cols.hours]) continue;
    const parsed = parseSchedule(r[cols.hours], cols.formation >= 0 ? r[cols.formation] : null);
    out.push({ name: r[cols.name], job: r[cols.job] || null, service: cols.service || null, hours: r[cols.hours], formation: cols.formation >= 0 ? (r[cols.formation] || null) : null,
      phone: cols.phone >= 0 ? (r[cols.phone] || null) : null, email: cols.email >= 0 ? (r[cols.email] || null) : null, ...parsed });
  }
  return out;
}

module.exports = { parseTsv, parseSchedule, parseTable, nrm };
