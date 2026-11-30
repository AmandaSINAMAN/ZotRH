'use strict';
// Contrôle d'un planning au regard des règles du Code du travail (droit commun).
// Une convention ou un accord collectif peut prévoir d'autres limites :
// les seuils sont paramétrables via `rules`.

const { isHoliday, holidays, addDays } = require('./reunion');

const DEFAULT_RULES = {
  maxDailyMin: 10 * 60,      // L3121-18 : 10 h par jour
  maxWeeklyMin: 48 * 60,     // L3121-20 : 48 h sur une semaine
  minDailyRestMin: 11 * 60,  // L3131-1 : 11 h consécutives entre deux journées
  minWeeklyRestMin: 35 * 60, // L3132-2 : 24 h + 11 h
  breakAfterMin: 6 * 60,     // L3121-16 : pause dès 6 h de travail…
  minBreakMin: 20,           // … d'au moins 20 minutes
};

const toMin = (hhmm) => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm || '');
  if (!m) throw new Error(`Heure invalide : ${hhmm}`);
  return Number(m[1]) * 60 + Number(m[2]);
};
const dayIndex = (date) => Date.parse(date + 'T00:00:00Z') / 60000;
const fr = (d) => d.split('-').reverse().join('/');
const h = (min) => `${Math.floor(min / 60)} h${min % 60 ? String(min % 60).padStart(2, '0') : ''}`;

/** Intervalle absolu (minutes) d'un créneau ; un créneau qui finit avant son début passe minuit. */
function shiftInterval(s) {
  const base = dayIndex(s.date);
  const st = base + toMin(s.start_time);
  let en = base + toMin(s.end_time);
  if (en <= st) en += 1440;
  const worked = en - st - (s.break_minutes || 0);
  if (worked <= 0) throw new Error('Pause plus longue que le créneau');
  return { st, en, worked };
}

/**
 * Contrôle les créneaux d'UN salarié pour une semaine.
 * @param {Array} shifts créneaux du salarié (peut inclure la veille et le lendemain de la semaine pour le repos)
 * @param {object} ctx { weekStart, contractHours, leaves: [{start_date,end_date,status,type}], rules }
 * @returns {Array<{date, level:'error'|'warning'|'info', code, message}>}
 */
function checkEmployeeWeek(shifts, ctx) {
  const rules = { ...DEFAULT_RULES, ...(ctx.rules || {}) };
  const weekStart = ctx.weekStart, weekEnd = addDays(weekStart, 6);
  const inWeek = (d) => d >= weekStart && d <= weekEnd;
  const out = [];
  const add = (date, level, code, message) => { if (inWeek(date)) out.push({ date, level, code, message }); };

  const items = shifts.map((s) => ({ ...s, ...shiftInterval(s) })).sort((a, b) => a.st - b.st);

  // Chevauchements et repos quotidien
  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1], cur = items[i];
    if (cur.st < prev.en) add(cur.date, 'error', 'overlap', `Deux créneaux se chevauchent le ${fr(cur.date)}`);
    else if (cur.date !== prev.date && cur.st - prev.en < rules.minDailyRestMin) {
      add(cur.date, 'error', 'daily_rest', `Repos de ${h(cur.st - prev.en)} seulement avant le ${fr(cur.date)} (11 h minimum)`);
    }
  }

  // Par jour : durée maximale, pause, dimanche, jours fériés, congés
  const byDay = new Map();
  for (const it of items) {
    if (!byDay.has(it.date)) byDay.set(it.date, []);
    byDay.get(it.date).push(it);
  }
  for (const [date, list] of byDay) {
    const worked = list.reduce((s, x) => s + x.worked, 0);
    if (worked > rules.maxDailyMin) add(date, 'error', 'daily_max', `${h(worked)} prévues le ${fr(date)} (10 h maximum par jour)`);
    for (const x of list) {
      if (x.worked > rules.breakAfterMin && (x.break_minutes || 0) < rules.minBreakMin) {
        add(date, 'warning', 'break', `Pause d'au moins 20 min à prévoir le ${fr(date)} (plus de 6 h d'affilée)`);
      }
    }
    if (new Date(date + 'T00:00:00Z').getUTCDay() === 0) add(date, 'warning', 'sunday', `Travail le dimanche ${fr(date)} : une dérogation au repos dominical est nécessaire`);
    if (isHoliday(date)) add(date, 'info', 'holiday', `${fr(date)} est férié (${holidays(Number(date.slice(0, 4)))[date]})`);
    for (const l of ctx.leaves || []) {
      if (date >= l.start_date && date <= l.end_date && ['approved', 'pending'].includes(l.status)) {
        add(date, l.status === 'approved' ? 'error' : 'warning', 'leave',
          `Absence ${l.status === 'approved' ? 'validée' : 'demandée'} le ${fr(date)} : le salarié ne doit pas être planifié`);
      }
    }
  }

  // Semaine : durée maximale, heures au-delà du contrat, repos hebdomadaire
  const wStart = dayIndex(weekStart), wEnd = wStart + 7 * 1440;
  const weekItems = items.filter((x) => x.st < wEnd && x.en > wStart);
  const weekly = items.filter((x) => inWeek(x.date)).reduce((s, x) => s + x.worked, 0);
  if (weekly > rules.maxWeeklyMin) add(weekStart, 'error', 'weekly_max', `${h(weekly)} prévues sur la semaine (48 h maximum)`);
  const contractMin = Math.round((ctx.contractHours ?? 35) * 60);
  if (weekly > contractMin) add(weekStart, 'warning', 'over_contract', `${h(weekly - contractMin)} de plus que le contrat (${h(contractMin)}) : heures supplémentaires ou complémentaires`);
  if (weekItems.length) {
    let cursor = wStart, maxGap = 0;
    for (const x of weekItems) { maxGap = Math.max(maxGap, x.st - cursor); cursor = Math.max(cursor, x.en); }
    maxGap = Math.max(maxGap, wEnd - cursor);
    if (maxGap < rules.minWeeklyRestMin) add(weekStart, 'error', 'weekly_rest', `Repos hebdomadaire de ${h(maxGap)} seulement (35 h consécutives minimum)`);
  }
  return out;
}

module.exports = { checkEmployeeWeek, shiftInterval, toMin, DEFAULT_RULES };
