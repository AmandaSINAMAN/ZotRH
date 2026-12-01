'use strict';
// Arrêts de travail : carence, indemnités journalières de la Sécurité sociale (IJSS), maintien de salaire
// par l'employeur (règle légale ou convention collective, la plus favorable), découpage par mois de paie.
//
// Références :
//  - IJSS maladie : 3 jours de carence, 50 % du salaire journalier de base (3 derniers salaires bruts / 91,25),
//    salaires retenus dans la limite de 1,4 SMIC mensuel (arrêts commençant depuis le 1er avril 2025).
//  - IJSS accident du travail, maladie professionnelle, accident de trajet : pas de carence, 60 % du salaire
//    journalier (dernier salaire brut / 30,42) les 28 premiers jours, 80 % ensuite ; salaire journalier
//    retenu dans la limite de 0,834 % du plafond annuel de la Sécurité sociale.
//  - Maintien légal (art. L1226-1 et D1226-1 à D1226-8 du Code du travail) : 1 an d'ancienneté, 7 jours de
//    carence (sauf accident du travail et maladie professionnelle), 30 jours à 90 % puis 30 jours à 66,66 %,
//    durées augmentées de 10 jours par période entière de 5 ans d'ancienneté au-delà de la 1re année
//    (90 jours au plus chacune), appréciées sur 12 mois glissants. IJSS déduites.
//  - Convention 1516 (organismes de formation), art. 12 : jours payés à 100 % sur 12 mois selon l'ancienneté.
// Les estimations d'IJSS sont remplacées par le montant réel dès qu'il est connu (relevé ameli).

const R = require('./reunion');
const T = require('./timepolicy');

const KINDS = {
  maladie: { label: 'Maladie', dsn: '01', secuCarence: 3, regime: 'maladie', employerCarence: true, maintien: true },
  accident_travail: { label: 'Accident du travail', dsn: '06', secuCarence: 0, regime: 'at', employerCarence: false, maintien: true },
  accident_trajet: { label: 'Accident de trajet', dsn: '07', secuCarence: 0, regime: 'at', employerCarence: true, maintien: true },
  maladie_pro: { label: 'Maladie professionnelle', dsn: '05', secuCarence: 0, regime: 'at', employerCarence: false, maintien: true },
  maternite: { label: 'Congé maternité', dsn: '02', secuCarence: 0, regime: 'maternite', employerCarence: false, maintien: false },
  paternite: { label: "Congé de paternité et d'accueil de l'enfant", dsn: '03', secuCarence: 0, regime: 'maternite', employerCarence: false, maintien: false },
};

const IJ_NET_RATE = 0.067; // CSG 6,2 % + CRDS 0,5 % prélevées sur les IJSS

const r2 = (x) => Math.round(x * 100) / 100;
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const isOuvrable = (d) => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0 && !R.isHoliday(d);

/** Ancienneté en années entières à une date. */
function seniorityYears(startDate, at) {
  if (!startDate || at < startDate) return 0;
  const [y1, m1, d1] = startDate.split('-').map(Number), [y2, m2, d2] = at.split('-').map(Number);
  return y2 - y1 - (m2 < m1 || (m2 === m1 && d2 < d1) ? 1 : 0);
}
function seniorityMonths(startDate, at) {
  if (!startDate || at < startDate) return 0;
  const [y1, m1, d1] = startDate.split('-').map(Number), [y2, m2, d2] = at.split('-').map(Number);
  return (y2 - y1) * 12 + m2 - m1 - (d2 < d1 ? 1 : 0);
}

/** Règle légale de maintien : phases selon l'ancienneté. */
function legalRule(years) {
  const each = Math.min(90, 30 + 10 * Math.floor(Math.max(0, years - 1) / 5));
  return { key: 'legal', label: 'Code du travail', minMonths: 12, carence: 7, phases: [{ days: each, pct: 90 }, { days: each, pct: 66.66 }] };
}

/** Règle de l'entreprise (convention ou règle saisie), ou null si seule la règle légale s'applique. */
function companyRule(c, years) {
  let s = {}; try { s = JSON.parse(c.sick_rules || '{}'); } catch { s = {}; }
  const mode = s.mode || (String(c.idcc) === '1516' ? 'ccn1516' : 'legal');
  if (mode === 'ccn1516') {
    return { key: 'ccn', label: 'Convention 1516, art. 12', minMonths: s.min_months ?? 12, carence: s.carence_days ?? 0, phases: [{ days: T.sickFullPayDays(years), pct: 100 }] };
  }
  if (mode === 'custom' && Array.isArray(s.phases) && s.phases.length) {
    return { key: 'ccn', label: s.label || "Règle de l'entreprise", minMonths: s.min_months ?? 12, carence: s.carence_days ?? 0,
      phases: s.phases.map((p) => ({ days: Number(p.days) || 0, pct: Number(p.pct) || 0 })).filter((p) => p.days > 0 && p.pct > 0) };
  }
  return null;
}

function settingsOf(c) {
  let s = {}; try { s = JSON.parse(c.sick_rules || '{}'); } catch { s = {}; }
  return { mode: s.mode || (String(c.idcc) === '1516' ? 'ccn1516' : 'legal'), carence_days: s.carence_days ?? (String(c.idcc) === '1516' ? 0 : null),
    min_months: s.min_months ?? 12, phases: s.phases || [], label: s.label || '', subrogation: Boolean(s.subrogation) };
}

/**
 * Jour par jour, pour une chaîne d'arrêts (arrêt initial et prolongations) :
 *  - Sécurité sociale : carence ou indemnisé (avec le taux pour les accidents du travail) ;
 *  - employeur : pourcentage de maintien selon chaque règle, puis la règle la plus favorable.
 * @param used  jours de maintien déjà indemnisés sur les 12 mois précédents, par règle { legal, ccn }
 */
function chainSchedule({ kind, start, end, employeeStart, company, used = { legal: 0, ccn: 0 } }) {
  const K = KINDS[kind] || KINDS.maladie;
  const years = seniorityYears(employeeStart, start), months = seniorityMonths(employeeStart, start);
  const rules = [legalRule(years), companyRule(company, years)].filter(Boolean);
  const days = [];
  const n = daysBetween(start, end) + 1;
  const perRule = {};
  for (const rule of rules) {
    const eligible = K.maintien && months >= rule.minMonths;
    const carence = K.employerCarence ? rule.carence : 0;
    let skip = used[rule.key] || 0; // phases déjà consommées sur 12 mois
    const left = rule.phases.map((p) => { const take = Math.min(p.days, skip); skip -= take; return { pct: p.pct, left: p.days - take }; });
    const pcts = [];
    for (let i = 0; i < n; i++) {
      if (!eligible || i < carence) { pcts.push(0); continue; }
      const ph = left.find((p) => p.left > 0);
      if (!ph) { pcts.push(0); continue; }
      ph.left -= 1; pcts.push(ph.pct);
    }
    perRule[rule.key] = { rule, pcts, eligible, total: pcts.reduce((s, p) => s + p, 0), paidDays: pcts.filter((p) => p > 0).length };
  }
  // Règle la plus favorable : celle qui verse le plus sur l'ensemble de l'arrêt (comparaison globale)
  const best = Object.values(perRule).sort((a, b) => b.total - a.total)[0];
  for (let i = 0; i < n; i++) {
    const date = R.addDays(start, i);
    const secu = i < K.secuCarence ? 'carence' : 'ij';
    const ijRate = K.regime === 'at' ? (i < 28 ? 0.6 : 0.8) : K.regime === 'maladie' ? 0.5 : 1;
    days.push({ date, i, secu, ijRate, pct: best ? best.pcts[i] : 0 });
  }
  return { days, rule: best ? best.rule : null, eligible: best ? best.eligible : false, years, months,
    paid: Object.fromEntries(Object.entries(perRule).map(([k, v]) => [k, v.paidDays])), alternatives: Object.values(perRule).map((v) => ({ label: v.rule.label, total: v.total, paidDays: v.paidDays })) };
}

/**
 * Salaire journalier et IJSS journalière brute estimée.
 * @param prevGross  salaires bruts des mois précédant l'arrêt, du plus récent au plus ancien
 */
function ijssDaily({ kind, prevGross, smicHourly, pmss }) {
  const K = KINDS[kind] || KINDS.maladie;
  const g = prevGross.filter((x) => x > 0);
  if (!g.length) return { base: null, daily: null, note: 'Aucun salaire connu avant l\'arrêt : saisissez le montant des IJSS indiqué par la CGSS.' };
  if (K.regime === 'maladie') {
    const smicM = smicHourly * 151.67;
    const three = g.slice(0, 3);
    const total = Math.min(three.reduce((s, x) => s + x, 0) * (3 / three.length), 3 * 1.4 * smicM);
    const base = total / 91.25;
    return { base: r2(base), daily: r2(base * 0.5), note: `50 % du salaire journalier (3 derniers salaires bruts ÷ 91,25, dans la limite de 1,4 SMIC)${three.length < 3 ? ' ; moins de 3 mois connus : estimation sur les mois disponibles' : ''}` };
  }
  if (K.regime === 'at') {
    const base = Math.min(g[0] / 30.42, pmss ? pmss * 12 * 0.00834 : Infinity);
    return { base: r2(base), daily: r2(base * 0.6), daily80: r2(base * 0.8), note: '60 % du salaire journalier (dernier salaire brut ÷ 30,42) les 28 premiers jours, puis 80 %' };
  }
  return { base: null, daily: null, note: 'Congé maternité ou paternité : saisissez le montant des indemnités indiqué par la CGSS.' };
}

/** Montant de l'IJSS d'un jour (accident du travail : 60 % puis 80 %). */
function ijOfDay(d, ij, overrideDaily) {
  if (d.secu !== 'ij') return 0;
  if (overrideDaily != null) return overrideDaily;
  if (ij.daily == null) return 0;
  return d.ijRate === 0.8 && ij.daily80 != null ? ij.daily80 : ij.daily;
}

/**
 * Chiffres d'un arrêt pour une période de paie : heures maintenues par pourcentage, IJSS (brutes et nettes).
 * @param perDay  heures d'une journée ouvrable (horaire hebdomadaire / 6)
 */
function periodFigures({ days, from, to, perDay, ij, overrideDaily }) {
  const inP = days.filter((d) => d.date >= from && d.date <= to);
  const byPct = {};
  for (const d of inP) if (d.pct > 0 && isOuvrable(d.date)) byPct[d.pct] = (byPct[d.pct] || 0) + 1;
  const ijDays = inP.filter((d) => d.secu === 'ij').length;
  const ijGross = r2(inP.reduce((s, d) => s + ijOfDay(d, ij, overrideDaily), 0));
  return {
    days: inP.length, ouvrables: inP.filter((d) => isOuvrable(d.date)).length,
    phases: Object.entries(byPct).map(([pct, n]) => ({ pct: Number(pct), days: n, hours: r2(n * perDay) })).sort((a, b) => b.pct - a.pct),
    carence_secu: inP.filter((d) => d.secu === 'carence').length, unpaid_employer: inP.filter((d) => !d.pct && isOuvrable(d.date)).length,
    ij_days: ijDays, ij_gross: ijGross, ij_net: r2(ijGross * (1 - IJ_NET_RATE)),
  };
}

/** Démarches de l'employeur, avec leur échéance et leur état. */
function checklist(a, chain, today) {
  const K = KINDS[a.kind] || KINDS.maladie;
  const out = [];
  const recv = a.received_date || a.start_date;
  const total = daysBetween(chain.start, chain.end) + 1;
  out.push({ key: 'avis', done: Boolean(a.document_id || a.received_date), text: "Avis d'arrêt de travail reçu (volet employeur), à envoyer par le salarié sous 48 heures" });
  if (K.regime === 'at') {
    out.push({ key: 'dat', done: Boolean(a.at_declared_at), due: R.addDays(a.accident_date || a.start_date, 2),
      text: "Déclarer l'accident à la CGSS (assurance maladie) sous 48 heures (hors dimanches et jours fériés), en ligne sur net-entreprises.fr, et remettre au salarié la feuille d'accident" });
  }
  out.push({ key: 'dsn', done: Boolean(a.dsn_signaled_at), due: R.addDays(recv, 5),
    text: `Signalement d'arrêt de travail en DSN dans les 5 jours : c'est ce qui permet à la CGSS de verser les indemnités${a.subrogation ? ' (indiquez la subrogation : les IJSS vous seront versées)' : ''}` });
  if (chain.eligible) out.push({ key: 'contre', done: true, info: true, text: "Vous maintenez le salaire : vous pouvez demander une contre-visite médicale (facultatif)" });
  if (total > 30) out.push({ key: 'liaison', done: true, info: true, text: "Arrêt de plus de 30 jours : rendez-vous de liaison possible, et visite de pré-reprise auprès de la médecine du travail" });
  const needReprise = a.kind === 'maladie_pro' || K.regime === 'maternite' || (K.regime === 'at' && a.kind !== 'accident_trajet' && total >= 30) || total >= 60;
  if (needReprise && a.kind !== 'paternite') {
    const rep = a.reprise_date || R.addDays(chain.end, 1);
    out.push({ key: 'reprise', done: Boolean(a.reprise_visit_date), due: R.addDays(rep, 8), text: 'Visite de reprise obligatoire avec la médecine du travail, au plus tard 8 jours après le retour' });
  }
  if (a.reprise_date && a.reprise_date <= chain.end) out.push({ key: 'reprise_dsn', done: Boolean(a.reprise_signaled_at), due: R.addDays(a.reprise_date, 5), text: 'Reprise avant la date prévue : signalez la reprise anticipée en DSN' });
  if (total > 90) out.push({ key: 'prev', done: Boolean(a.prevoyance_at), text: "Arrêt long : déclarez-le à votre organisme de prévoyance (au-delà de la franchise de votre contrat, souvent 90 jours)" });
  for (const x of out) if (x.due && !x.done) x.late = x.due < today;
  return out;
}

module.exports = { KINDS, IJ_NET_RATE, seniorityYears, seniorityMonths, legalRule, companyRule, settingsOf, chainSchedule, ijssDaily, periodFigures, checklist, daysBetween, isOuvrable };
