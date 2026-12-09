'use strict';
// Calcul du temps de travail à partir des badgeages (entrée/sortie),
// heures supplémentaires par semaine civile (lundi → dimanche).
// Règle légale par défaut (art. L3121-36) : au-delà de 35 h, 8 premières
// heures majorées de 25 %, suivantes de 50 %. Un accord ou la convention
// collective peuvent prévoir d'autres taux : paramétrables par entreprise.

const { localDate, addDays } = require('./reunion');

/**
 * Associe les badgeages « in » / « out » en intervalles.
 * Une entrée sans sortie est signalée comme anomalie (oubli de badgeage).
 */
function pairPunches(punches) {
  const sorted = [...punches].sort((a, b) => new Date(a.ts) - new Date(b.ts));
  const intervals = [], anomalies = [];
  let open = null;
  for (const p of sorted) {
    if (p.type === 'in') {
      if (open) anomalies.push({ ts: open.ts, issue: 'Entrée sans sortie' });
      open = p;
    } else if (p.type === 'out') {
      if (!open) { anomalies.push({ ts: p.ts, issue: 'Sortie sans entrée' }); continue; }
      const minutes = Math.round((new Date(p.ts) - new Date(open.ts)) / 60000);
      if (localDate(open.ts) !== localDate(p.ts)) {
        anomalies.push({ ts: open.ts, issue: 'Badgeage sur deux jours : à vérifier' });
      }
      intervals.push({ start: open.ts, end: p.ts, minutes, date: localDate(open.ts) });
      open = null;
    }
  }
  if (open) anomalies.push({ ts: open.ts, issue: 'Entrée sans sortie' });
  return { intervals, anomalies };
}

/** Lundi (YYYY-MM-DD) de la semaine contenant la date. */
function weekStart(dateStr) {
  const dow = new Date(dateStr + 'T00:00:00Z').getUTCDay(); // 0 = dimanche
  return addDays(dateStr, dow === 0 ? -6 : 1 - dow);
}

/**
 * Synthèse hebdomadaire.
 * @param {Array} punches badgeages du salarié
 * @param {number} contractHours durée hebdomadaire du contrat
 * @param {{legal?:number, tier1Hours?:number}} rules
 */
function weeklySummary(punches, contractHours = 35, rules = {}) {
  const legal = rules.legal ?? 35, tier1Hours = rules.tier1Hours ?? 8;
  const { intervals, anomalies } = pairPunches(punches);
  const deducted = deductBreaks(intervals, rules.breakByDate || {});
  // Temps hors planning sans accord : enregistré, mais pas compté au-delà du plafond du jour
  const caps = rules.capByDate || null, used = {};
  const weeks = new Map();
  for (const it of deducted) {
    const w = weekStart(it.date);
    if (!weeks.has(w)) weeks.set(w, { week: w, minutes: 0, days: {}, uncounted: 0 });
    const wk = weeks.get(w);
    let m = it.minutes;
    if (caps && caps[it.date] != null) { const room = Math.max(0, caps[it.date] - (used[it.date] || 0)); if (m > room) { wk.uncounted += m - room; m = room; } used[it.date] = (used[it.date] || 0) + m; }
    wk.minutes += m;
    wk.days[it.date] = (wk.days[it.date] || 0) + m;
  }
  const out = [];
  for (const wk of [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week))) {
    const hours = wk.minutes / 60;
    const overLegal = Math.max(0, hours - legal);
    // Temps partiel : heures au-delà du contrat et jusqu'à 35 h = heures complémentaires.
    const complementary = Math.max(0, Math.min(hours, legal) - contractHours);
    out.push({
      week: wk.week,
      weekEnd: addDays(wk.week, 6),
      hours: round2(hours),
      days: Object.fromEntries(Object.entries(wk.days).map(([d, m]) => [d, round2(m / 60)])),
      overtime25: round2(Math.min(overLegal, tier1Hours)),
      overtime50: round2(Math.max(0, overLegal - tier1Hours)),
      complementary: round2(complementary),
      deficit: round2(Math.max(0, contractHours - hours)),
      uncounted_minutes: wk.uncounted,
    });
  }
  return { weeks: out, anomalies };
}

/**
 * Pause non badgée : si le planning prévoit une pause et que le salarié n'a pas badgé sa sortie
 * de pause, la pause prévue est déduite (le temps de pause n'est pas du travail effectif).
 * Seule la part de pause non couverte par les interruptions badgées est retirée.
 */
function deductBreaks(intervals, breakByDate) {
  const out = intervals.map((i) => ({ ...i }));
  const byDate = {};
  for (const it of out) (byDate[it.date] ||= []).push(it);
  for (const [date, list] of Object.entries(byDate)) {
    const planned = breakByDate[date] || 0;
    if (!planned) continue;
    list.sort((a, b) => new Date(a.start) - new Date(b.start));
    let gaps = 0;
    for (let i = 1; i < list.length; i++) gaps += Math.max(0, Math.round((new Date(list[i].start) - new Date(list[i - 1].end)) / 60000));
    let rest = Math.max(0, planned - gaps);
    // La pause est retirée de l'intervalle le plus long (celui qui la contient en pratique)
    const longest = list.reduce((a, b) => (b.minutes > a.minutes ? b : a));
    const cut = Math.min(rest, Math.max(0, longest.minutes - 1));
    longest.minutes -= cut; longest.break_deducted = cut; rest -= cut;
  }
  return out;
}

const round2 = (x) => Math.round(x * 100) / 100;

module.exports = { pairPunches, weeklySummary, weekStart, deductBreaks };
