'use strict';
// Grille de salaires minima de la convention collective (saisie par l'entreprise depuis le texte officiel)
// et calendrier des obligations de l'employeur selon l'effectif.
// Seuils : Code du travail (CSE à 11 salariés pendant 12 mois consécutifs, règlement intérieur à 50…).
// Pour les seuils de sécurité sociale, un seuil n'est franchi qu'après 5 années civiles consécutives.

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Lecture d'une grille collée (une ligne par niveau) : « Niveau ; minimum » ou « Niveau ; libellé ; minimum ».
 * Montants en euros, mensuels (ou annuels si l'unité choisie est annuelle).
 */
function parseGrid(text) {
  const rows = [], errors = [];
  for (const [i, raw] of String(text || '').split(/\r?\n/).entries()) {
    const l = raw.trim(); if (!l) continue;
    const parts = l.split(/\t|;/).map((x) => x.trim()).filter((x) => x !== '');
    if (parts.length < 2) { errors.push(`Ligne ${i + 1} : « niveau ; montant » attendu`); continue; }
    const amount = Number(parts[parts.length - 1].replace(/€|\s| | /g, '').replace(',', '.'));
    if (!(amount > 0 && amount < 1000000)) { errors.push(`Ligne ${i + 1} : montant illisible`); continue; }
    rows.push({ level: parts[0].slice(0, 40), label: parts.length > 2 ? parts.slice(1, -1).join(' ').slice(0, 120) : '', amount });
  }
  return { rows, errors };
}

/** Minimum mensuel temps plein d'une classification (grille la plus récente en vigueur à la date). */
function minimumFor(grid, classification, date, unit = 'mensuel') {
  if (!classification || !grid.length) return null;
  const c = norm(classification);
  const valid = grid.filter((g) => !g.effective_date || g.effective_date <= date).sort((a, b) => (b.effective_date || '').localeCompare(a.effective_date || ''));
  const g = valid.find((x) => norm(x.level) === c) || valid.find((x) => c.startsWith(`${norm(x.level)} `) || c.startsWith(norm(x.level) + ','));
  if (!g) return null;
  const monthly = unit === 'annuel' ? g.amount_cents / 100 / 12 : g.amount_cents / 100;
  return { level: g.level, monthly: r2(monthly), effective_date: g.effective_date };
}

/** Contrôle d'un salarié : salaire de base ramené au temps plein face au minimum conventionnel et au SMIC. */
function checkSalary({ employee, grid, unit, date, smicMonthly }) {
  const weekly = Number(employee.weekly_hours || 35);
  const base = (employee.base_salary_cents || 0) / 100;
  if (!base || ['STAGE', 'APPRENTISSAGE'].includes(employee.contract_type)) return null;
  const fullTime = r2(base * 35 / weekly);
  const min = minimumFor(grid, employee.classification, date, unit);
  const floor = Math.max(smicMonthly || 0, min ? min.monthly : 0);
  const issues = [];
  if (smicMonthly && fullTime + 0.005 < smicMonthly) issues.push(`salaire inférieur au SMIC (${r2(smicMonthly)} € pour un temps plein)`);
  if (min && fullTime + 0.005 < min.monthly) issues.push(`salaire inférieur au minimum conventionnel du niveau ${min.level} (${min.monthly} € pour un temps plein)`);
  if (!min && grid.length) issues.push(employee.classification ? `classification « ${employee.classification} » absente de la grille` : 'classification non renseignée');
  return { full_time: fullTime, minimum: min, smic: smicMonthly ? r2(smicMonthly) : null, floor: r2(floor), gap: r2(fullTime - floor), issues };
}

/**
 * Obligations de l'employeur selon l'effectif. done : dernière réalisation enregistrée (date ISO) par clé.
 * Statut : a_faire, a_jour, a_surveiller (seuil proche), non_concerne.
 */
const OBLIGATIONS = [
  { key: 'duerp', from: 1, title: "Document unique d'évaluation des risques (DUERP)", every: 12, everyFrom: 11,
    text: "Obligatoire dès le premier salarié : inventaire des risques et plan d'action. Mise à jour au moins chaque année à partir de 11 salariés, et à chaque changement important (nouveaux locaux, nouvel équipement, accident).", link: 'https://www.service-public.fr' },
  { key: 'medecine', from: 1, title: 'Adhésion à un service de prévention et de santé au travail',
    text: 'Adhésion dès le premier salarié, puis cotisation chaque année ; visites d\'information et de prévention à l\'embauche (suivies dans ZotRH). Une fois l\'adhésion notée, l\'obligation reste à jour.', link: 'https://travail-emploi.gouv.fr' },
  { key: 'affichage', from: 1, title: 'Affichage et informations obligatoires', every: 12, internal: '#/affichage',
    text: 'Coordonnées de l\'inspection du travail et de la médecine du travail, consignes, harcèlement, égalité de rémunération… (suivi dans Communauté › Affichage).' },
  { key: 'registre', from: 1, title: 'Registre unique du personnel', internal: '#/registre', auto: true,
    text: 'Tenu à jour automatiquement par ZotRH à chaque entrée et sortie.' },
  { key: 'entretiens', from: 1, title: 'Entretiens professionnels (au plus tous les 2 ans) et état des lieux à 6 ans', perEmployee: true, internal: '#/entretiens',
    text: "Pour chaque salarié : un entretien professionnel tous les 2 ans (perspectives d'évolution, formation) et un état des lieux récapitulatif tous les 6 ans. À partir de 50 salariés, abondement du compte formation si le bilan n'est pas conforme.", link: 'https://travail-emploi.gouv.fr' },
  { key: 'cse', from: 11, title: 'Élections du comité social et économique (CSE)', every: 48,
    text: "Dès 11 salariés pendant 12 mois consécutifs : organiser les élections (ou établir un procès-verbal de carence), puis tous les 4 ans. Un référent harcèlement sexuel est désigné parmi les élus.", link: 'https://travail-emploi.gouv.fr' },
  { key: 'oeth', from: 20, title: "Obligation d'emploi des travailleurs handicapés (6 %)", every: 12,
    text: "À partir de 20 salariés : 6 % de l'effectif, déclaration annuelle dans la DSN de mai ; contribution si le taux n'est pas atteint.", link: 'https://www.agefiph.fr' },
  { key: 'reglement', from: 50, title: 'Règlement intérieur', internal: '#/modeles',
    text: 'Obligatoire à partir de 50 salariés (dans les 12 mois suivant le franchissement du seuil) : avis du CSE, envoi à l\'inspection du travail, dépôt au greffe du conseil de prud\'hommes, affichage. Modèle de départ dans RH › Modèles de documents.' },
  { key: 'index', from: 50, title: "Index de l'égalité professionnelle femmes-hommes", every: 12,
    text: 'À partir de 50 salariés : calcul et publication chaque année au plus tard le 1er mars, déclaration au ministère du Travail.', link: 'https://egapro.travail.gouv.fr' },
  { key: 'bdese', from: 50, title: 'Base de données économiques, sociales et environnementales (BDESE)',
    text: 'À partir de 50 salariés : base de données mise à disposition du CSE.' },
  { key: 'participation', from: 50, title: 'Participation aux résultats',
    text: "À partir de 50 salariés (5 années consécutives) : accord de participation si l'entreprise réalise un bénéfice suffisant." },
];

function addMonths(iso, n) { const [y, m, d] = iso.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1 + n, Math.min(d, 28))); return x.toISOString().slice(0, 10); }

function calendar({ headcount, done = {}, today, entretiens = null, cse = null }) {
  return OBLIGATIONS.map((o) => {
    // CSE : seuil de 11 atteint pendant 12 mois consécutifs (effectif du Code du travail), pas un simple comptage
    const concerned = o.key === 'cse' && cse ? cse.reached : headcount >= o.from;
    const last = done[o.key]?.date || null;
    let status, due = null;
    if (!concerned) status = o.key === 'cse' && cse ? (cse.streak > 0 || cse.current >= o.from - 2 ? 'a_surveiller' : 'non_concerne') : headcount >= o.from - 2 ? 'a_surveiller' : 'non_concerne';
    else if (o.auto) status = 'a_jour';
    else if (o.perEmployee && entretiens) { status = entretiens.overdue.length ? 'a_faire' : 'a_jour'; }
    else if (!last) status = 'a_faire';
    else {
      const every = o.everyFrom && headcount < o.everyFrom ? null : o.every;
      due = every ? addMonths(last, every) : null;
      status = due && due <= today ? 'a_faire' : due && due <= addMonths(today, 2) ? 'a_surveiller' : 'a_jour';
    }
    return { ...o, concerned, last, due, status, note: done[o.key]?.note || null, ...(o.perEmployee && entretiens ? { detail: entretiens } : {}), ...(o.key === 'cse' && cse ? { threshold: cse } : {}) };
  });
}

/** Entretiens professionnels : dernier entretien connu par salarié (documents « entretien »), échéance à 2 ans. */
function entretiensStatus(employees, lastByEmployee, today) {
  const overdue = [], soon = [];
  for (const e of employees) {
    if (['STAGE'].includes(e.contract_type)) continue;
    const ref = lastByEmployee[e.id] || e.start_date;
    const due = addMonths(ref, 24);
    const row = { employee_id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, last: lastByEmployee[e.id] || null, due };
    if (due <= today) overdue.push(row); else if (due <= addMonths(today, 3)) soon.push(row);
  }
  return { overdue, soon };
}

module.exports = { parseGrid, minimumFor, checkSalary, OBLIGATIONS, calendar, entretiensStatus, addMonths };
