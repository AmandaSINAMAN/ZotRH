'use strict';
// Règles propres à La Réunion : fuseau UTC+4 sans heure d'été, jours fériés
// (dont le 20 décembre, abolition de l'esclavage), jours ouvrables.

const TZ_OFFSET_MIN = 240; // Indian/Reunion = UTC+4, pas de changement d'heure

/** Date locale Réunion (YYYY-MM-DD) d'un instant ISO/Date. */
function localDate(instant) {
  const d = new Date(new Date(instant).getTime() + TZ_OFFSET_MIN * 60000);
  return d.toISOString().slice(0, 10);
}

/** Dimanche de Pâques (algorithme grégorien anonyme). */
function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Jours fériés légaux à La Réunion pour une année : { 'YYYY-MM-DD': libellé }. */
function holidays(year) {
  const easter = easterSunday(year).toISOString().slice(0, 10);
  const y = String(year);
  return {
    [`${y}-01-01`]: "Jour de l'an",
    [addDays(easter, 1)]: 'Lundi de Pâques',
    [`${y}-05-01`]: 'Fête du Travail',
    [`${y}-05-08`]: 'Victoire 1945',
    [addDays(easter, 39)]: 'Ascension',
    [addDays(easter, 50)]: 'Lundi de Pentecôte',
    [`${y}-07-14`]: 'Fête nationale',
    [`${y}-08-15`]: 'Assomption',
    [`${y}-11-01`]: 'Toussaint',
    [`${y}-11-11`]: 'Armistice 1918',
    [`${y}-12-20`]: "Fèt Kaf — Abolition de l'esclavage",
    [`${y}-12-25`]: 'Noël',
  };
}

function isHoliday(dateStr) {
  return Boolean(holidays(Number(dateStr.slice(0, 4)))[dateStr]);
}

/**
 * Nombre de jours ouvrables (lundi au samedi, hors jours fériés) entre deux
 * dates incluses : décompte des congés payés en jours ouvrables.
 */
function workingDaysOuvrables(start, end) {
  if (end < start) return 0;
  let n = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const dow = new Date(d + 'T00:00:00Z').getUTCDay();
    if (dow !== 0 && !isHoliday(d)) n++;
  }
  return n;
}

/**
 * Période de paie « YYYY-MM » : du (finDePériode+1) du mois précédent au
 * finDePériode du mois. Par défaut 26 → 25.
 */
function payPeriodBounds(period, endDay = 25) {
  const [y, m] = period.split('-').map(Number);
  // Mois civil (fin de période « 31 ») : du 1er au dernier jour du mois
  if (endDay >= 31) return { start: `${period}-01`, end: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) };
  const end = new Date(Date.UTC(y, m - 1, endDay));
  const start = new Date(Date.UTC(y, m - 2, endDay + 1));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

module.exports = {
  TZ_OFFSET_MIN, localDate, easterSunday, holidays, isHoliday,
  workingDaysOuvrables, payPeriodBounds, addDays,
};
