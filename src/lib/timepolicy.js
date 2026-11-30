'use strict';
// Règles de pointage selon le règlement intérieur, compteur de repos compensateur et
// acquisition des congés payés. Fonctions pures : aucune base de données ici.

const { workingDaysOuvrables } = require('./reunion');

const toMin = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
/** Minutes écoulées depuis minuit, heure de La Réunion (UTC+4, sans heure d'été). */
const localMinutes = (d) => { const x = new Date(new Date(d).getTime() + 4 * 3600000); return x.getUTCHours() * 60 + x.getUTCMinutes(); };
/** Horodatage ISO d'une heure locale « HH:MM » à une date donnée. */
const localIso = (date, hhmm) => new Date(`${date}T${hhmm}:00+04:00`).toISOString();

const sorted = (shifts) => [...shifts].sort((a, b) => a.start_time.localeCompare(b.start_time));
const endMin = (s) => { const e = toMin(s.end_time); return e <= toMin(s.start_time) ? e + 1440 : e; };

/**
 * Le blocage (accord préalable) ne s'applique que si le règlement n'autorise pas les heures sup
 * ET que l'entreprise a choisi la validation systématique des écarts.
 */
const isBlocking = (policy) => policy.mode === 'validation' && !policy.overtimeAllowed;

/**
 * Contrôle d'une arrivée.
 * @returns {{blocked?:string, message?:string, late:number, shift:object|null}}
 */
function checkIn({ nowMin, shifts, priorInsMin = [], policy, approvedEarly = false }) {
  const tol = policy.tolerance ?? 5;
  const list = sorted(shifts);
  const block = isBlocking(policy) && !approvedEarly;
  if (!list.length) {
    return block ? { blocked: 'NO_SHIFT', message: "Vous n'avez pas de créneau planifié aujourd'hui. Demandez l'accord de votre responsable pour badger.", late: 0, shift: null }
      : { late: 0, shift: null };
  }
  const current = list.find((s) => nowMin < endMin(s));
  if (!current) {
    return block ? { blocked: 'AFTER_SHIFT', message: "Votre journée planifiée est terminée. Demandez l'accord de votre responsable pour reprendre.", late: 0, shift: null }
      : { late: 0, shift: null };
  }
  const start = toMin(current.start_time);
  if (nowMin < start - tol && block) {
    return { blocked: 'EARLY', message: `Votre planning commence à ${current.start_time}. Pour badger avant, demandez l'accord de votre responsable.`, late: 0, shift: current };
  }
  // Retard : seulement pour la première arrivée du créneau (un retour de pause n'est pas un retard)
  const first = !priorInsMin.some((m) => m >= start - 120 && m < endMin(current));
  const late = first && nowMin > start + tol ? nowMin - start : 0;
  return { late, shift: current };
}

/** Heure (minutes) à laquelle le salarié doit être parti : fin du dernier créneau ou fin de prolongation acceptée. */
function mustLeaveMin({ shifts, extensionUntilMin = null }) {
  const list = sorted(shifts);
  if (!list.length) return extensionUntilMin;
  return Math.max(endMin(list[list.length - 1]), extensionUntilMin ?? 0);
}

/** Contrôle d'un départ : dépassement (minutes) au-delà de la fin autorisée. */
function checkOut({ nowMin, shifts, extensionUntilMin = null, policy }) {
  const tol = policy.tolerance ?? 5;
  const limit = mustLeaveMin({ shifts, extensionUntilMin });
  if (limit == null) return { overrun: 0 };
  return { overrun: nowMin > limit + tol ? nowMin - limit : 0, limit };
}

/**
 * Repos compensateur de remplacement : chaque heure sup ouvre droit à un repos majoré
 * (1 h à 25 % = 1 h 15 de repos, 1 h à 50 % = 1 h 30). Résultat en minutes.
 */
function rccCreditMinutes(week) {
  return Math.round(((week.overtime25 || 0) * 1.25 + (week.overtime50 || 0) * 1.5) * 60);
}

/**
 * Congés payés acquis sur une période de paie (jours ouvrables).
 * 2,5 j par mois de travail effectif, au prorata des jours ouvrables de présence.
 * Absence sans solde : pas d'acquisition. Arrêt maladie non professionnel : 2 j par mois
 * (loi du 22 avril 2024). Le salarié entré ou sorti en cours de mois acquiert au prorata.
 */
function cpAccrual({ start, end, empStart, empEnd = null, sansSoldeDays = 0, maladieDays = 0, perMonth = 2.5, sickPerMonth = 2 }) {
  const total = workingDaysOuvrables(start, end);
  const from = empStart > start ? empStart : start;
  const to = empEnd && empEnd < end ? empEnd : end;
  if (!total || to < from) return 0;
  const present = workingDaysOuvrables(from, to);
  const sick = Math.min(maladieDays, present);
  const worked = Math.max(0, present - sansSoldeDays - sick);
  return Math.round((perMonth * worked / total + sickPerMonth * sick / total) * 100) / 100;
}

module.exports = { toMin, toHHMM, localMinutes, localIso, checkIn, checkOut, mustLeaveMin, rccCreditMinutes, cpAccrual, isBlocking };
