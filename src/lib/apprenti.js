'use strict';
// Salaire minimum légal de l'apprenti, calculé automatiquement (art. D6222-26 à D6222-34 du Code du travail) :
// % du SMIC selon l'âge et l'année d'exécution du contrat. Le nouveau taux lié à l'âge s'applique le 1er jour du mois
// qui suit l'anniversaire ; celui lié à l'année d'exécution, à la date anniversaire du contrat (mois partagé au prorata).
// À partir de 21 ans, le minimum conventionnel de l'emploi occupé peut être plus favorable : la RH peut alors saisir
// un montant plus élevé (CERFA, convention collective), qui n'est plus recalculé.
const { apprentiPct, ageAt } = require('./contrats');
const { decrypt } = require('./secret');

const pad = (n) => String(n).padStart(2, '0');
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const lastDayPrevMonth = (date) => { const [y, m] = date.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1, 0)); return d.toISOString().slice(0, 10); };
const daysIn = (period) => { const [y, m] = period.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };

/** Données du contrat d'apprentissage le plus récent (année d'exécution de départ, date de début, CERFA). */
function contractOf(q, employeeId) {
  const ct = q.get("SELECT data_enc FROM contracts WHERE employee_id = ? AND kind = 'apprentissage' AND status != 'cancelled' ORDER BY id DESC LIMIT 1", employeeId);
  if (!ct) return {};
  try { return JSON.parse(decrypt(ct.data_enc)) || {}; } catch { return {}; }
}

/** Taux et montant applicables à une date donnée. Retourne null s'il manque la date de naissance ou de début. */
function rateAt(e, date, smicHourly, ct = {}) {
  const start = isDate(ct.date_debut) ? ct.date_debut : e.start_date;
  if (!isDate(e.birth_date) || !isDate(start) || !smicHourly) return null;
  const age = ageAt(e.birth_date, lastDayPrevMonth(date));
  const annee = Math.min(3, (Number(ct.annee) || 1) + Math.max(0, ageAt(start, date) || 0));
  const pct = apprentiPct(age, annee);
  const hours = Number(e.weekly_hours) || 35;
  const cents = Math.round(smicHourly * hours * 52 / 12 * pct);
  return { age, annee, pct, cents, start };
}

/** Montant du mois (prorata si l'année d'exécution change en cours de mois) et détail affiché à la RH. */
function forPeriod(e, period, smicHourly, ct = {}) {
  const first = `${period}-01`, last = `${period}-${pad(daysIn(period))}`;
  const a = rateAt(e, first, smicHourly, ct);
  if (!a) return null;
  const b = rateAt(e, last, smicHourly, ct);
  let cents = a.cents;
  if (b && b.pct !== a.pct) {
    const day = Number(a.start.slice(8, 10)); // la nouvelle année commence à la date anniversaire
    const n = daysIn(period), before = Math.min(n, Math.max(0, day - 1));
    cents = Math.round((a.cents * before + b.cents * (n - before)) / n);
  }
  return { cents, age: a.age, annee: a.annee, pct: a.pct, pct_end: b?.pct ?? a.pct, smic_hourly: smicHourly, weekly_hours: Number(e.weekly_hours) || 35, next: nextChange(e, period, smicHourly, ct) };
}

/** Prochain changement de taux (anniversaire de l'apprenti ou du contrat), dans les 3 ans. */
function nextChange(e, period, smicHourly, ct) {
  const cur = rateAt(e, `${period}-01`, smicHourly, ct);
  if (!cur) return null;
  let [y, m] = period.split('-').map(Number);
  for (let i = 0; i < 40; i++) {
    m++; if (m > 12) { m = 1; y++; }
    const p = `${y}-${pad(m)}`;
    for (const d of [`${p}-01`, `${p}-${pad(daysIn(p))}`]) {
      const r = rateAt(e, d, smicHourly, ct);
      if (r && r.pct !== cur.pct) {
        const when = r.annee !== cur.annee ? `${y}-${pad(m)}-${cur.start.slice(8, 10)}` : `${p}-01`;
        return { date: when > `${p}-${pad(daysIn(p))}` ? `${p}-${pad(daysIn(p))}` : when, pct: r.pct, reason: r.annee !== cur.annee ? 'annee' : 'age' };
      }
    }
  }
  return null;
}

const isGrille = (e) => { try { return e.contract_type === 'APPRENTISSAGE' && JSON.parse(e.base_salary_src || 'null')?.how === 'grille_apprenti'; } catch { return false; } };

module.exports = { rateAt, forPeriod, contractOf, isGrille, lastDayPrevMonth };
