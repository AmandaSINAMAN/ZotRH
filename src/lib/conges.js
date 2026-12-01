'use strict';
// Indemnité de congés payés (art. L3141-24 du Code du travail) : la plus favorable des deux méthodes
//  - maintien de salaire : ce que le salarié aurait gagné s'il avait travaillé ;
//  - règle du dixième : 10 % de la rémunération brute de la période de référence, au prorata des jours pris
//    sur les jours acquis pendant cette période.
// Période de référence : du 1er juin au 31 mai (sauf accord ou convention prévoyant une autre date).

const r2 = (x) => Math.round(x * 100) / 100;

/** Dernière période de référence close à la date d'une période de paie (les congés pris sont ceux qu'elle a ouverts). */
function refPeriod(period, startMonth = 6) {
  const [y, m] = period.split('-').map(Number);
  const startYear = m >= startMonth ? y - 1 : y - 2;
  const pad = (n) => String(n).padStart(2, '0');
  const endMonth = startMonth === 1 ? 12 : startMonth - 1, endYear = startMonth === 1 ? startYear : startYear + 1;
  const last = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  return { start: `${startYear}-${pad(startMonth)}-01`, end: `${endYear}-${pad(endMonth)}-${last}`,
    firstPeriod: `${startYear}-${pad(startMonth)}`, lastPeriod: `${endYear}-${pad(endMonth)}` };
}

/**
 * @param cpDays    jours ouvrables de congés pris dans le mois
 * @param hourly    taux horaire du salaire de base
 * @param weekly    horaire hebdomadaire (une journée ouvrable = horaire / 6)
 * @param refGross  rémunération brute de la période de référence (null si inconnue)
 * @param refDays   jours de congés acquis sur cette période
 */
function indemnity({ cpDays, hourly, weekly, refGross, refDays }) {
  const hours = r2(cpDays * weekly / 6);
  const maintien = r2(hours * hourly);
  const dixieme = refGross != null && refDays > 0 ? r2(refGross * 0.1 * cpDays / refDays) : null;
  const useDixieme = dixieme != null && dixieme > maintien;
  return { hours, maintien, dixieme, amount: useDixieme ? dixieme : maintien, method: useDixieme ? 'dixieme' : 'maintien' };
}

module.exports = { refPeriod, indemnity };
