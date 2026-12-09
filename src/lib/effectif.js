'use strict';
// Effectif de la Sécurité sociale (art. L130-1 et R130-1 du Code de la sécurité sociale, loi PACTE) :
//  - effectif annuel = moyenne des effectifs de chaque mois de l'année civile précédente (mois sans salarié exclus) ;
//  - chaque mois : salariés sous contrat le dernier jour du mois, les temps partiels au prorata de leur durée ;
//  - exclus : apprentis, contrats de professionnalisation, contrats aidés (PEC / CUI), stagiaires, mandataires non salariés ;
//  - un seuil franchi à la hausse ne s'applique qu'après avoir été atteint ou dépassé 5 années civiles consécutives ;
//    une année sous le seuil fait repartir ce délai à zéro.
// Les effectifs officiels communiqués par l'Urssaf (DSN) peuvent être saisis pour les années passées : ils priment.

const SEUILS = [11, 20, 50, 250];
const r2 = (x) => Math.round(x * 100) / 100;

const excluded = (e) => ['APPRENTISSAGE', 'STAGE'].includes(e.contract_type) || Boolean(e.hors_effectif)
  || /professionnalisation|contrat aidé|parcours emploi|\bPEC\b|\bCUI\b/i.test(e.cdd_reason || '');

/** Effectif du mois (au dernier jour) : somme des quotités de travail. */
function monthly(emps, year, month) {
  const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  let n = 0, people = 0;
  for (const e of emps) {
    if (excluded(e) || !e.start_date || e.start_date > last) continue;
    const end = e.exit_date || e.end_date;
    if (end && end < last) continue;
    if (!e.active && !end) continue; // fiche désactivée sans date de sortie : on ne sait pas, on ne compte pas
    n += Math.min(1, Number(e.weekly_hours || 35) / 35); people++;
  }
  return { effectif: r2(n), people };
}
/** Effectif annuel calculé d'une année civile (moyenne des mois où au moins un salarié est employé). */
function annual(emps, year) {
  const ms = Array.from({ length: 12 }, (_, i) => monthly(emps, year, i + 1)).filter((m) => m.people > 0);
  return ms.length ? r2(ms.reduce((s, m) => s + m.effectif, 0) / ms.length) : null;
}

/**
 * Effectif retenu pour l'année « year » (calculé sur year-1), et application des seuils (règle des 5 ans).
 * overrides : { "2024": 9.6, ... } effectifs officiels saisis.
 */
function compute(emps, year, overrides = {}) {
  const years = {};
  for (let y = year - 6; y <= year - 1; y++) {
    const off = overrides[String(y)];
    const calc = annual(emps, y);
    years[y] = { value: off != null && off !== '' ? Number(off) : calc, source: off != null && off !== '' ? 'officiel' : calc == null ? 'inconnu' : 'calcule', calc };
  }
  const prev = years[year - 1].value;
  // Première année d'activité (aucun salarié l'an dernier) : effectif du mois en cours
  const now = new Date();
  const current = prev == null ? monthly(emps, year, Math.min(12, now.getUTCFullYear() === year ? now.getUTCMonth() + 1 : 12)).effectif : null;
  const base = prev ?? current ?? 0;
  const seuils = SEUILS.map((t) => {
    let streak = 0;
    for (let y = year - 1; y >= year - 6; y--) { const v = years[y].value; if (v != null && v >= t) streak++; else break; }
    const reached = base >= t;
    return { seuil: t, reached, years_reached: streak, applies: reached && streak >= 5, from_year: reached && streak < 5 ? year + (5 - streak) : null };
  });
  // Effectif transmis au moteur de paie : plafonné juste sous le premier seuil atteint mais pas encore applicable
  let retained = base;
  for (const s of seuils) if (s.reached && !s.applies) { retained = s.seuil - 1; break; }
  return { year, base, first_year: prev == null, current_month: current, retained: Math.max(1, Math.floor(retained)), years, seuils };
}

// ---------- Effectif du Code du travail (art. L1111-2 et L1111-3) : seuil du CSE ----------
// Chaque mois : CDI à temps plein = 1 ; temps partiel au prorata des heures ; CDD au prorata de leur présence dans le mois.
// Exclus : apprentis, stagiaires, contrats aidés (PEC / CUI), contrats de professionnalisation, CDD de remplacement d'un salarié absent,
// fiches hors effectif. CSE obligatoire quand l'effectif atteint 11 pendant 12 mois consécutifs (art. L2311-2).
const laborExcluded = (e) => excluded(e) || /remplacement/i.test(e.cdd_reason || '');
function laborMonthly(emps, year, month) {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = `${year}-${String(month).padStart(2, '0')}-${days}`;
  let n = 0;
  for (const e of emps) {
    if (laborExcluded(e) || !e.start_date || e.start_date > last) continue;
    const end = e.exit_date || e.end_date;
    if (end && end < first) continue;
    if (!e.active && !end) continue;
    const from = e.start_date > first ? e.start_date : first, to = end && end < last ? end : last;
    const present = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
    n += Math.min(1, Number(e.weekly_hours || 35) / 35) * Math.min(1, present / days);
  }
  return r2(n);
}
/**
 * Seuil de 11 salariés pour le CSE : mois consécutifs au-dessus du seuil jusqu'au dernier mois terminé.
 * Renvoie { months:[{month, effectif}], streak, reached, since, missing } (missing : mois restant avant l'obligation).
 */
function cseThreshold(emps, todayIso, seuil = 11) {
  const [y0, m0] = todayIso.split('-').map(Number);
  const months = [];
  for (let i = 24; i >= 1; i--) { const d = new Date(Date.UTC(y0, m0 - 1 - i, 1)); months.push({ month: d.toISOString().slice(0, 7), effectif: laborMonthly(emps, d.getUTCFullYear(), d.getUTCMonth() + 1) }); }
  let streak = 0;
  for (let i = months.length - 1; i >= 0 && months[i].effectif >= seuil; i--) streak++;
  const reached = streak >= 12;
  const since = streak ? months[months.length - streak].month : null;
  // Mois où les 12 mois ont été atteints (date à partir de laquelle les élections doivent être organisées)
  const reachedOn = reached ? months[months.length - streak + 11].month : null;
  return { seuil, months: months.slice(-12), current: months[months.length - 1].effectif, streak, reached, since, reached_on: reachedOn, missing: reached ? 0 : streak ? 12 - streak : null };
}

module.exports = { compute, monthly, annual, SEUILS, excluded, laborMonthly, cseThreshold };
