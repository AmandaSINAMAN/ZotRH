'use strict';
// Planification des entretiens, paramétrée par l'entreprise :
//  - entretiens après l'entrée : à des délais donnés (ex. 1, 2 et 3 mois pour un contrat ; 5 et 10 semaines pour un apprenti) ;
//  - entretiens réguliers : tous les N mois (ex. entretien annuel, ou tous les 6 mois).
// L'entretien professionnel légal (au plus tous les 2 ans, art. L6315-1) et l'état des lieux à 6 ans restent
// toujours suivis ; l'entreprise peut seulement les rapprocher (ex. tous les ans).

const CONTRACTS = { CDI: 'CDI', CDD: 'CDD', APPRENTISSAGE: 'Apprentissage', PRO: 'Professionnalisation', STAGE: 'Stage' };
const LEGAL = [
  { id: 'pro', name: 'Entretien professionnel', legal: true, mode: 'recurrent', every_months: 24, max_months: 24, contracts: ['CDI', 'CDD', 'APPRENTISSAGE', 'PRO'],
    help: 'Obligatoire : au plus tous les 2 ans (perspectives d\'évolution, formation). Vous pouvez le rapprocher.' },
  { id: 'bilan6', name: 'État des lieux à 6 ans', legal: true, mode: 'recurrent', every_months: 72, max_months: 72, contracts: ['CDI', 'CDD', 'APPRENTISSAGE', 'PRO'],
    help: 'Obligatoire tous les 6 ans : récapitulatif du parcours professionnel.' },
];

const pad = (n) => String(n).padStart(2, '0');
function addMonths(iso, n) { const [y, m, d] = iso.split('-').map(Number); const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate(); const x = new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))); return x.toISOString().slice(0, 10); }
function addWeeks(iso, n) { const x = new Date(`${iso}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 7 * n); return x.toISOString().slice(0, 10); }
const shift = (iso, o) => (o.unit === 'semaine' ? addWeeks(iso, o.n) : o.unit === 'jour' ? (() => { const x = new Date(`${iso}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + o.n); return x.toISOString().slice(0, 10); })() : addMonths(iso, o.n));
const offsetLabel = (o) => `${o.n} ${o.unit === 'semaine' ? (o.n > 1 ? 'semaines' : 'semaine') : o.unit === 'jour' ? (o.n > 1 ? 'jours' : 'jour') : 'mois'}`;

/** « 5 semaines, 10 semaines » ou « 1, 2, 3 mois » → délais. */
function parseOffsets(text) {
  const out = [];
  let lastUnit = 'mois';
  const parts = String(text || '').toLowerCase().split(/[,;]|\bet\b/).map((x) => x.trim()).filter(Boolean).reverse();
  for (const p of parts) {
    const m = /^(\d{1,3})\s*(semaines?|sem\.?|s|mois|m|jours?|j)?$/.exec(p);
    if (!m) throw new Error(`Délai illisible : « ${p} » (ex. « 5 semaines, 10 semaines » ou « 1, 2, 3 mois »)`);
    const unit = !m[2] ? lastUnit : /^s/.test(m[2]) ? 'semaine' : /^j/.test(m[2]) ? 'jour' : 'mois';
    lastUnit = unit;
    out.push({ n: Number(m[1]), unit });
  }
  return out.reverse().filter((o) => o.n > 0);
}

/** Règles de l'entreprise : règles légales (avec rythme éventuellement rapproché) + règles ajoutées. */
function rulesOf(c) {
  let cfg = {}; try { cfg = JSON.parse(c.interview_rules || '{}'); } catch { cfg = {}; }
  const legal = LEGAL.map((r) => ({ ...r, every_months: Math.min(r.max_months, Number(cfg.legal?.[r.id]?.every_months) || r.every_months) }));
  return [...legal, ...(cfg.custom || [])];
}

/** Type de contrat d'un salarié pour les règles (contrat de professionnalisation repéré par le motif). */
const contractOf = (e) => (e.contract_type === 'CDD' && /professionnalisation/i.test(e.cdd_reason || '') ? 'PRO' : e.contract_type || 'CDI');

/**
 * Échéancier d'un salarié. done : entretiens réalisés [{ rule_id, seq, done_date }].
 * Statut : fait, en_retard, bientot (30 jours), a_venir.
 */
function schedule(e, rules, done, today) {
  const rows = [];
  const ct = contractOf(e);
  for (const r of rules) {
    if (!r.contracts.includes(ct)) continue;
    const mine = done.filter((d) => d.rule_id === r.id);
    if (r.mode === 'entree') {
      if (r.from_date && e.start_date < r.from_date) continue; // salariés entrés avant la mise en place de la règle
      (r.offsets || []).forEach((o, i) => {
        const planned = shift(e.start_date, o);
        if (e.end_date && planned > e.end_date) return;
        const d = mine.find((x) => x.seq === i);
        rows.push({ rule_id: r.id, rule: r.name, seq: i, label: `${r.name} (${offsetLabel(o)})`, planned, done_date: d?.done_date || null });
      });
    } else {
      const last = mine.map((x) => x.done_date).sort().pop() || null;
      const planned = addMonths(last || e.start_date, r.every_months);
      if (e.end_date && planned > e.end_date && !last) continue;
      rows.push({ rule_id: r.id, rule: r.name, seq: mine.length, label: r.name, planned, done_date: null, last_done: last, legal: Boolean(r.legal) });
    }
  }
  const soon = (() => { const x = new Date(`${today}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + 30); return x.toISOString().slice(0, 10); })();
  for (const x of rows) x.status = x.done_date ? 'fait' : x.planned < today ? 'en_retard' : x.planned <= soon ? 'bientot' : 'a_venir';
  return rows.sort((a, b) => a.planned.localeCompare(b.planned));
}

/** Validation d'une règle ajoutée par l'entreprise. */
function cleanRule(x, i, today) {
  const name = String(x.name || '').trim().slice(0, 80);
  if (!name) throw new Error("Nom de l'entretien manquant");
  const contracts = (Array.isArray(x.contracts) ? x.contracts : []).filter((k) => CONTRACTS[k]);
  if (!contracts.length) throw new Error(`« ${name} » : choisissez au moins un type de contrat`);
  const id = /^r_[a-z0-9]{3,20}$/.test(x.id || '') ? x.id : `r_${Date.now().toString(36)}${i}`;
  if (x.mode === 'recurrent') {
    const every = Number(x.every_months);
    if (!(Number.isInteger(every) && every >= 1 && every <= 120)) throw new Error(`« ${name} » : rythme en mois entre 1 et 120`);
    return { id, name, mode: 'recurrent', every_months: every, contracts };
  }
  const offsets = Array.isArray(x.offsets) ? x.offsets.map((o) => ({ n: Number(o.n), unit: ['semaine', 'mois', 'jour'].includes(o.unit) ? o.unit : 'mois' })).filter((o) => o.n > 0 && o.n <= 400) : parseOffsets(x.offsets_text);
  if (!offsets.length) throw new Error(`« ${name} » : indiquez au moins un délai après l'entrée`);
  // Date d'application : salariés entrés à partir de cette date (par défaut, 3 mois avant la création de la règle)
  let from = /^\d{4}-\d{2}-\d{2}$/.test(x.from_date || '') ? x.from_date : null;
  if (!from && x.from_date === undefined && today) from = addMonths(today, -3);
  return { id, name, mode: 'entree', offsets: offsets.slice(0, 12), contracts, from_date: from };
}

module.exports = { CONTRACTS, LEGAL, rulesOf, schedule, parseOffsets, cleanRule, offsetLabel, addMonths, contractOf, pad };
