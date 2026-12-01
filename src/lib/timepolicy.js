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
function rccCreditMinutes(week, equivalence = 'majore', rate = 10) {
  const h = (week.overtime25 || 0) + (week.overtime50 || 0);
  // « heure pour heure » avec majoration payée (accord), ou annualisation du temps de travail (accord) : 1 h = 1 h
  if (equivalence === 'simple' || equivalence === 'annualise') return Math.round(h * 60);
  // Accord d'entreprise ou de branche : taux de majoration unique, au moins 10 % (art. L3121-33)
  if (equivalence === 'accord') return Math.round(h * (1 + Math.max(10, Number(rate) || 10) / 100) * 60);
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

/**
 * Répartit les heures sup entre repos compensateur et paiement, avec un plafond annuel d'heures
 * remplaçables par du repos (ex. 90 h pour la convention 1516). Au-delà, les heures sont payées.
 * @param {Array} weeks semaines triées (weeklySummary)
 * @param {number|null} capHours plafond par année civile (null = illimité)
 * @returns {Map<string,{rcc_minutes:number, paid25:number, paid50:number, converted:number}>}
 */
function splitRcc(weeks, capHours = null, equivalence = 'majore', rate = 10) {
  if (equivalence === 'annualise') capHours = null; // annualisation : pas de plafond de conversion, contrôle sur l'année
  const out = new Map();
  let year = null, used = 0;
  for (const w of weeks) {
    const y = w.weekEnd.slice(0, 4);
    if (y !== year) { year = y; used = 0; }
    const ot = (w.overtime25 || 0) + (w.overtime50 || 0);
    const room = capHours == null ? ot : Math.max(0, capHours - used);
    const conv = Math.min(ot, room);
    used += conv;
    // Les heures à 25 % sont converties en premier, le reste (50 %) ensuite
    const c25 = Math.min(conv, w.overtime25 || 0), c50 = conv - c25;
    out.set(w.week, {
      converted: round2(conv), rcc_minutes: rccCreditMinutes({ overtime25: c25, overtime50: c50 }, equivalence, rate),
      // Majoration restant due en « heure pour heure », exprimée en heures payées au taux normal
      maj_hours: equivalence === 'simple' ? round2(c25 * 0.25 + c50 * 0.5) : 0,
      paid25: round2((w.overtime25 || 0) - c25), paid50: round2((w.overtime50 || 0) - c50),
    });
  }
  return out;
}

/** Jours d'arrêt maladie indemnisés à 100 % sur 12 mois selon l'ancienneté (convention 1516, art. 12). */
function sickFullPayDays(seniorityYears) {
  if (seniorityYears < 1) return 0;
  if (seniorityYears < 6) return 30;
  if (seniorityYears < 11) return 45;
  if (seniorityYears < 16) return 60;
  if (seniorityYears < 21) return 75;
  return 90;
}

const round2 = (x) => Math.round(x * 100) / 100;

/**
 * Règles de temps applicables à un salarié : celles de l'entreprise, sauf exception individuelle
 * (heures sup payées ou en repos, planning libre ou validation). Sans effet si appelée deux fois.
 */
function forEmployee(c, e) {
  if (!e || (!e.punch_mode_override && !e.overtime_mode_override)) return c;
  const ot = e.overtime_mode_override || c.overtime_mode;
  return { ...c, punch_mode: e.punch_mode_override || c.punch_mode, overtime_mode: ot,
    rcc_since: e.overtime_mode_override === 'rcc' && c.overtime_mode !== 'rcc' ? e.rcc_since || c.rcc_since : c.rcc_since };
}

module.exports = { forEmployee, splitRcc, sickFullPayDays, toMin, toHHMM, localMinutes, localIso, checkIn, checkOut, mustLeaveMin, rccCreditMinutes, cpAccrual, isBlocking };
