'use strict';
// Grille tarifaire de ZotRH (HT, par salarié actif et par mois, engagement annuel) et calcul d'une facture mensuelle.

const PLANS = {
  essentiel: { label: 'Essentiel', price: 5, min: 39, desc: 'Planning, badgeage géolocalisé, absences, coffre-fort, communauté, matériel, entretiens, e-mails' },
  complet: { label: 'Complet', price: 14, min: 99, desc: 'Essentiel + paie, DSN, virements, LODEOM, contrats et embauche, mutuelle, notes de frais, registre, DPAE' },
  formation: { label: 'Formation & Qualiopi', price: 17, min: 129, desc: 'Complet + Qualiopi, recrutement, plan de formation, multi-sites et multi-sociétés, assistant RH' },
};
const RULES = { reduced_pct: 50, tiers: [[100, 20], [50, 10]], monthly_pct: 20, launch_pct: 30, tva_pct: 8.5 };
const SETUP = [[10, 0], [49, 290], [Infinity, 590]];
const r2 = (x) => Math.round(x * 100) / 100;

/** Frais de mise en service selon l'effectif. */
const setupFee = (n) => SETUP.find(([max]) => n <= max)[1];

/**
 * Montant mensuel. counts : { standard, reduced } (apprentis et stagiaires à tarif réduit).
 * opts : { engagement: 'annuel' | 'mensuel', launch: bool (remise de lancement la 1re année), discount_pct (remise libre) }
 */
function monthly(planKey, counts, opts = {}) {
  const p = PLANS[planKey] || PLANS.complet;
  const n = (counts.standard || 0) + (counts.reduced || 0);
  const lines = [];
  const base = r2(p.price * (counts.standard || 0)), red = r2(p.price * (1 - RULES.reduced_pct / 100) * (counts.reduced || 0));
  lines.push({ label: `Offre ${p.label} : ${counts.standard || 0} salarié(s) × ${p.price.toFixed(2).replace('.', ',')} €`, amount: base });
  if (counts.reduced) lines.push({ label: `Apprentis et stagiaires : ${counts.reduced} × ${(p.price * (1 - RULES.reduced_pct / 100)).toFixed(2).replace('.', ',')} € (−${RULES.reduced_pct} %)`, amount: red });
  let total = r2(base + red);
  const tier = RULES.tiers.find(([from]) => n >= from);
  if (tier) { const d = -r2(total * tier[1] / 100); lines.push({ label: `Remise ${n} salariés et plus (−${tier[1]} %)`, amount: d }); total = r2(total + d); }
  if (opts.engagement === 'mensuel') { const d = r2(total * RULES.monthly_pct / 100); lines.push({ label: `Sans engagement (+${RULES.monthly_pct} %)`, amount: d }); total = r2(total + d); }
  if (opts.launch) { const d = -r2(total * RULES.launch_pct / 100); lines.push({ label: `Offre de lancement, première année (−${RULES.launch_pct} %)`, amount: d }); total = r2(total + d); }
  if (opts.discount_pct) { const d = -r2(total * Number(opts.discount_pct) / 100); lines.push({ label: `Remise commerciale (−${Number(opts.discount_pct)} %)`, amount: d }); total = r2(total + d); }
  if (total < p.min) { lines.push({ label: `Minimum de facturation de l'offre ${p.label}`, amount: r2(p.min - total) }); total = p.min; }
  const tva = r2(total * RULES.tva_pct / 100);
  return { plan: planKey, headcount: n, lines, ht: total, tva_pct: RULES.tva_pct, tva, ttc: r2(total + tva) };
}

module.exports = { PLANS, RULES, SETUP, setupFee, monthly };
