'use strict';
const Logo = require('../lib/logo');
// Paie : calcul des bulletins (moteur officiel Urssaf), paie à blanc et comparaison avec les bulletins
// actuels, validation, dépôt au coffre-fort, montants pour le virement, veille réglementaire.

const express = require('express');
const { computePayslip, keyParameters } = require('../lib/payroll');
const Apprenti = require('../lib/apprenti');
const Eff = require('../lib/effectif');
const { renderBulletin, MODELS, styleOf } = require('../lib/bulletin');
const { extractPages, matchPage } = require('../lib/payslips');
const R = require('../lib/reunion');
const PI = require('../lib/payitems');
const Recurrents = require('../lib/recurrents');
const CP = require('../lib/conges');
const LOD = require('../lib/lodeom');
const TS = require('../lib/taxesalaires');
const OF = require('../lib/openfisca');
const Obl = require('../lib/obligations');
const Communes = require('../lib/communes');
const arrets = require('./arrets');
const { IJ_NET_RATE } = require('../lib/arrets');

const VARS = ['cp_days', 'overtime_25', 'overtime_50', 'complementary', 'absence_hours_unpaid', 'sick_hours', 'sick_maintain_pct',
  'ijss_cents', 'bonus_cents', 'holiday_hours', 'entry_exit_hours', 'pas_rate', 'expenses_cents', 'stage_hours', 'rcc_maj_hours', 'aen_cents', 'advance_cents', 'meal_count', 'km'];
const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, ownEmployee, clock, fetchImpl, isPeriod, variablesFor, storeDocument } = ctx;
  const company = (id) => q.get('SELECT * FROM companies WHERE id = ?', id);
  const checkPeriod = (p) => { if (!isPeriod(p)) throw bad('Période invalide'); return p; };
  const monthBounds = (period) => {
    const [y, m] = period.split('-').map(Number);
    return { start: `${period}-01`, end: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) };
  };

  /** Brut et jours acquis de la période de référence des congés pris en « period ». */
  function cpReference(e, period) {
    const ref = CP.refPeriod(period);
    const label = `du ${ref.start.split('-').reverse().join('/')} au ${ref.end.split('-').reverse().join('/')}`;
    if (e.cp_ref_start === ref.start && e.cp_ref_gross_cents != null) {
      return { gross: e.cp_ref_gross_cents / 100, days: Number(e.cp_ref_days || 0), complete: true, months: 12, label, source: 'reprise' };
    }
    const slips = q.all('SELECT data FROM payslips WHERE employee_id = ? AND period BETWEEN ? AND ?', e.id, ref.firstPeriod, ref.lastPeriod)
      .map((p) => { try { return JSON.parse(p.data).brut || 0; } catch { return 0; } });
    const days = q.get('SELECT COALESCE(SUM(days), 0) AS d FROM leave_accruals WHERE employee_id = ? AND period BETWEEN ? AND ?', e.id, ref.firstPeriod, ref.lastPeriod).d;
    const expected = e.start_date > ref.start ? Math.max(1, (Number(ref.lastPeriod.slice(0, 4)) - Number(e.start_date.slice(0, 4))) * 12 + Number(ref.lastPeriod.slice(5)) - Number(e.start_date.slice(5, 7)) + 1) : 12;
    if (!slips.length) return { gross: null, days: 0, complete: false, months: 0, label };
    return { gross: Math.round(slips.reduce((a, x) => a + x, 0) * 100) / 100, days, complete: slips.length >= expected, months: slips.length, label, source: 'zotrh' };
  }

  /** Variables proposées par ZotRH pour un salarié, à partir du temps, des absences et du contrat. */
  function suggestedVars(c, e, period, varRow) {
    const { start, end } = monthBounds(period);
    const weekly = Number(e.weekly_hours || 35), monthly = weekly * 52 / 12, perDay = weekly / 6;
    const v = {};
    if (varRow) {
      // Heures sup à payer (en repos compensateur : seulement au-delà du plafond annuel)
      v.overtime_25 = varRow.overtime_25; v.overtime_50 = varRow.overtime_50;
      v.complementary = r2((varRow.complementary_1 || 0) + (varRow.complementary_2 || 0));
      if (varRow.rcc_maj_hours) v.rcc_maj_hours = varRow.rcc_maj_hours;
      v.absence_hours_unpaid = r2((varRow.sans_solde_days || 0) * perDay);
      v.sick_hours = r2((varRow.maladie_days || 0) * perDay);
      v.holiday_hours = varRow.holiday_hours || 0;
    }
    // Éléments saisis dans la préparation de la paie : primes et frais professionnels du mois
    // Éléments de paie saisis dans la préparation : chacun avec son traitement (catalogue de l'entreprise)
    const cat = PI.companyItems(c).byCode;
    const items = [];
    Recurrents.materialize(q, c.id, period, e.id); // éléments « tous les mois » (véhicule, participation…)
    for (const r of q.all('SELECT kind, label, value, comment FROM var_items WHERE employee_id = ? AND period = ? ORDER BY id', e.id, period)) {
      const it = cat[r.kind]; if (!it || it.treatment === 'info') continue;
      items.push({ code: it.code, label: r.label || it.label, treatment: it.treatment, unit: it.unit, value: r.value, rate_pct: it.rate_pct ?? null, unit_value: it.unit_value ?? null });
    }
    if (items.length) v.items = items;
    // Congés payés pris : base de la dernière période de référence close (bulletins ZotRH, sinon reprise de la fiche)
    if (varRow && varRow.cp_days) { v.cp_days = varRow.cp_days; v.cp_ref = cpReference(e, period); }
    // Arrêts de travail déclarés : maintien de salaire par taux (règle la plus favorable), IJSS, subrogation
    const af = arrets.payrollFigures(q, e, c, start, end);
    if (af.arrets.length) {
      if (!v.sick_hours) v.sick_hours = r2(af.arrets.reduce((s, x) => s + x.ouvrables, 0) * perDay);
      v.sick_phases = af.phases; v.ijss_cents = Math.round(af.ij_gross * 100); v.ijss_net_cents = Math.round(af.ij_net * 100);
      v.ij_days = af.ij_days; if (af.subrogation) v.subrogation = 1;
      if (af.arrets.every((x) => ['accident_travail', 'maladie_pro', 'accident_trajet'].includes(x.kind))) v.ij_taxable_pct = 50;
    } else if (v.sick_hours) {
      // Absence maladie saisie sans arrêt déclaré : maintien à 100 % après 1 an d'ancienneté (convention 1516)
      v.sick_maintain_pct = daysBetween(e.start_date, start) >= 365 ? 100 : 0;
    }
    // Entrée ou sortie en cours de mois : heures non travaillées au prorata des jours ouvrables
    const total = R.workingDaysOuvrables(start, end);
    const from = e.start_date > start ? e.start_date : start, to = e.end_date && e.end_date < end ? e.end_date : end;
    const worked = to >= from ? R.workingDaysOuvrables(from, to) : 0;
    if (worked < total) v.entry_exit_hours = r2(monthly * (total - worked) / total);
    return v;
  }

  /** Effectif retenu pour les cotisations et la LODEOM (Sécurité sociale, loi PACTE) : moyenne de l'année précédente,
   *  seuils appliqués après 5 années civiles consécutives ; effectifs officiels saisis prioritaires. */
  try { q.run('ALTER TABLE companies ADD COLUMN effectifs TEXT'); } catch { /* déjà présente */ }
  const effectifOf = (companyId, year = Number(R.localDate(clock()).slice(0, 4))) => {
    const c = q.get('SELECT effectifs FROM companies WHERE id = ?', companyId);
    let ov = {}; try { ov = JSON.parse(c?.effectifs || '{}'); } catch { ov = {}; }
    const emps = q.all('SELECT start_date, end_date, exit_date, contract_type, cdd_reason, weekly_hours, hors_effectif, active FROM employees WHERE company_id = ?', companyId);
    return Eff.compute(emps, year, ov);
  };
  // Effectif retenu pour l'année du bulletin (et non l'année en cours : un bulletin de décembre refait en janvier garde son effectif)
  const headcountOf = (companyId, year) => effectifOf(companyId, year || undefined).retained;
  const withHeadcount = (c) => ({ ...c, headcount: headcountOf(c.id) });

  /** Moteurs et contrôles choisis par l'entreprise. */
  const controlsOf = (c) => { let x = {}; try { x = JSON.parse(c.controls || '{}'); } catch { x = {}; } return { urssaf_online: x.urssaf_online !== false, openfisca_url: x.openfisca_url || '', vm_ref: x.vm_ref !== false }; };

  /** Établissement du salarié pour le versement mobilité : son site, sinon le seul site de l'entreprise.
   *  Taux non saisi : taux de référence de la commune si l'entreprise l'a choisi. */
  function vmSite(c, e) {
    let s = e.site_id && q.get('SELECT commune_insee, vm_rate FROM sites WHERE id = ?', e.site_id);
    if (!s) { const all = q.all('SELECT commune_insee, vm_rate FROM sites WHERE company_id = ?', c.id); s = all.length === 1 ? all[0] : null; }
    if (s && s.vm_rate == null && s.commune_insee && controlsOf(c).vm_ref) {
      const ref = Communes.byInsee[s.commune_insee];
      if (ref?.vm_ref != null) return { ...s, vm_rate: ref.vm_ref, vm_from_ref: true };
    }
    return s;
  }

  async function compute(c, e, period, vars) {
    const headcount = headcountOf(c.id, Number(String(period).slice(0, 4)));
    const site = vmSite(c, e);
    const employee = { ...e, pas_rate: vars.pas_rate ?? e.pas_rate, vm_rate: site?.vm_rate ?? null, vm_insee: site?.commune_insee ?? null };
    // Apprenti payé à la grille légale : salaire du mois recalculé (âge, année d'exécution, SMIC en vigueur)
    if (Apprenti.isGrille(e)) {
      const g = Apprenti.forPeriod(e, period, (await keyParameters(`01/${period.slice(5)}/${period.slice(0, 4)}`)).smic_hourly, Apprenti.contractOf(q, e.id));
      if (g) employee.base_salary_cents = g.cents;
    }
    const slip = await computePayslip({ period, company: { ...c, headcount }, employee, vars });
    // 11 salariés ou plus : le versement mobilité est dû ; taux non renseigné = oubli probable
    // Salaire de base face au minimum conventionnel (grille de l'entreprise) et au SMIC, ramené au temps plein
    try {
      const grid = q.all('SELECT * FROM salary_grid WHERE company_id = ?', c.id);
      const [py, pm] = period.split('-').map(Number);
      const chk = Obl.checkSalary({ employee: e, grid, unit: c.grid_unit || 'mensuel', date: new Date(Date.UTC(py, pm, 0)).toISOString().slice(0, 10), smicMonthly: (slip.parameters?.smic_hourly || 0) * 151.67 });
      for (const i of chk?.issues || []) slip.warnings.push(`Salaire minimum : ${i}.`);
    } catch { /* grille indisponible : pas de contrôle */ }
    // Taxe sur les salaires (employeur sans TVA ou partiellement) : provision du mois, comptée dans le coût employeur
    const ts = TS.monthly(c, slip, e);
    if (ts) { slip.totals.taxe_salaires = ts.amount; slip.totals.employer_cost = Math.round((slip.totals.employer_cost + ts.amount) * 100) / 100; slip.taxe_salaires = ts; }
    if (!c.tva_regime) slip.warnings.push("Taxe sur les salaires : indiquez si l'entreprise facture de la TVA (Bulletins de paie › Paramètres de paie). Un organisme de formation exonéré de TVA y est en principe soumis.");
    if (headcount >= 11 && site?.vm_from_ref) slip.warnings.push(`Versement mobilité : taux de référence de la commune (${site.vm_rate} %) utilisé faute de taux saisi : confirmez-le sur urssaf.fr et enregistrez-le dans Paramètres › Sites.`);
    if (headcount >= 11 && (site?.vm_rate == null)) slip.warnings.push("Versement mobilité : 11 salariés ou plus, taux de l'établissement non renseigné (Paramètres › Sites). Presque toute La Réunion est concernée.");
    return slip;
  }

  async function upsert(c, e, period, vars) {
    const slip = await compute(c, e, period, vars);
    q.run(`INSERT INTO payslips (company_id, employee_id, period, vars, data, net_paid_cents, engine_version) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(employee_id, period) DO UPDATE SET vars = excluded.vars, data = excluded.data, net_paid_cents = excluded.net_paid_cents,
      engine_version = excluded.engine_version, computed_at = datetime('now') WHERE payslips.status = 'draft'`,
    c.id, e.id, period, JSON.stringify(vars), JSON.stringify(slip), Math.round(slip.totals.net_paid * 100), slip.engine.version);
    return slip;
  }

  const rowOut = (p, e) => {
    const data = JSON.parse(p.data);
    return {
      id: p.id, employee_id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, matricule: e.matricule, contract_type: e.contract_type,
      status: p.status, vars: JSON.parse(p.vars), brut: data.brut, totals: data.totals, warnings: data.warnings, regime: data.regime,
      lines: data.lines, gross: data.gross, engine_version: p.engine_version, computed_at: p.computed_at, validated_at: p.validated_at,
    };
  };

  // ---------- Paramètres de paie de l'entreprise ----------
  app.put('/api/paie/settings', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const c = company(req.user.company_id);
    const num = (k, min, max) => {
      if (b[k] === undefined) return c[k];
      if (b[k] === null || b[k] === '') return null;
      const n = Number(String(b[k]).replace(',', '.').replace('%', '').replace(/\s/g, ''));
      // Titres-restaurant non utilisés : 0 = pas de réglage (au lieu de bloquer tout le formulaire)
      if (k === 'tr_employer_pct' && n === 0) return null;
      if (!(n >= min && n <= max)) throw bad(`${SETTING_LABELS[k] || k} : la valeur doit être comprise entre ${String(min).replace('.', ',')} et ${String(max).replace('.', ',')}.`);
      return n;
    };
    if (b.lodeom_bareme !== undefined && b.lodeom_bareme && !['compétitivité', 'compétitivité renforcée', 'innovation et croissance'].includes(b.lodeom_bareme)) throw bad('Barème LODEOM inconnu');
    const mut = b.mutuelle_euros !== undefined ? (b.mutuelle_euros === '' || b.mutuelle_euros === null ? null : Math.round(Number(b.mutuelle_euros) * 100)) : c.mutuelle_cents;
    if (mut != null && !(mut >= 0 && mut <= 100000)) throw bad('Cotisation mutuelle invalide');
    q.run(`UPDATE companies SET address=?, ape=?, at_rate=?, lodeom_bareme=?, mutuelle_cents=?, mutuelle_employer_pct=?, prev_employer_pct=?,
      prev_employee_pct=?, prev_employer_pct_t2=?, prev_employee_pct_t2=?, payroll_live=? WHERE id=?`,
    b.address !== undefined ? String(b.address || '').slice(0, 200) || null : c.address, b.ape !== undefined ? String(b.ape || '').slice(0, 10) || null : c.ape,
    num('at_rate', 0, 20), b.lodeom_bareme !== undefined ? b.lodeom_bareme || null : c.lodeom_bareme, mut,
    num('mutuelle_employer_pct', 50, 100) ?? 50, num('prev_employer_pct', 0, 10) ?? 0, num('prev_employee_pct', 0, 10) ?? 0,
    num('prev_employer_pct_t2', 0, 10), num('prev_employee_pct_t2', 0, 10),
    b.payroll_live === undefined ? c.payroll_live : (b.payroll_live ? 1 : 0), c.id);
    const trv = b.tr_value_euros !== undefined ? (b.tr_value_euros === '' || b.tr_value_euros === null ? null : Math.round(Number(String(b.tr_value_euros).replace(',', '.')) * 100)) : c.tr_value_cents;
    if (trv != null && !(trv > 0 && trv <= 5000)) throw bad('Valeur du titre-restaurant invalide');
    // Prévoyance en montant fixe (€ par mois) : remplace le pourcentage quand elle est renseignée
    const cents = (k, cur) => { if (b[k] === undefined) return cur; if (b[k] === '' || b[k] === null) return null; const n = Number(String(b[k]).replace(/\s/g, '').replace(',', '.')); if (!(n >= 0 && n <= 5000)) throw bad('Montant de prévoyance invalide'); return Math.round(n * 100); };
    q.run('UPDATE companies SET prev_employee_cents = ?, prev_employer_cents = ? WHERE id = ?', cents('prev_employee_euros', c.prev_employee_cents), cents('prev_employer_euros', c.prev_employer_cents), c.id);
    q.run('UPDATE companies SET tr_value_cents = ?, tr_employer_pct = ?, km_rate = ? WHERE id = ?', trv, num('tr_employer_pct', 50, 60), num('km_rate', 0, 5), c.id);
    if (b.tva_regime !== undefined) {
      if (b.tva_regime && !['assujetti', 'non', 'partiel'].includes(b.tva_regime)) throw bad('Régime de TVA inconnu');
      q.run('UPDATE companies SET tva_regime = ?, tva_ratio = ? WHERE id = ?', b.tva_regime || null, b.tva_regime === 'partiel' ? num('tva_ratio', 0, 100) : null, c.id);
    }
    audit(req, 'paie.settings', { payroll_live: b.payroll_live });
    res.json(settingsOut(company(c.id)));
  });
  const settingsOut = (c) => ({
    address: c.address, ape: c.ape, at_rate: c.at_rate, lodeom_bareme: c.lodeom_bareme, mutuelle_euros: c.mutuelle_cents != null ? c.mutuelle_cents / 100 : null,
    mutuelle_employer_pct: c.mutuelle_employer_pct, prev_employer_pct: c.prev_employer_pct, prev_employee_pct: c.prev_employee_pct,
    prev_employer_pct_t2: c.prev_employer_pct_t2, prev_employee_pct_t2: c.prev_employee_pct_t2,
    prev_employee_euros: c.prev_employee_cents != null ? c.prev_employee_cents / 100 : null, prev_employer_euros: c.prev_employer_cents != null ? c.prev_employer_cents / 100 : null, payroll_live: Boolean(c.payroll_live), idcc: c.idcc,
    tr_value_euros: c.tr_value_cents != null ? c.tr_value_cents / 100 : null, tr_employer_pct: c.tr_employer_pct, km_rate: c.km_rate,
    tva_regime: c.tva_regime || null, tva_ratio: c.tva_ratio ?? null,
  });
  // ---------- Modèle de bulletin (présentation uniquement : les mentions légales restent identiques) ----------
  const cleanStyle = (b) => {
    const o = {};
    if (b.model !== undefined) { if (!MODELS[b.model]) throw bad('Modèle inconnu'); o.model = b.model; }
    if (b.color !== undefined) { if (!/^#[0-9a-f]{6}$/i.test(b.color)) throw bad('Couleur invalide'); o.color = b.color; }
    for (const k of ['show_cost', 'show_leave', 'show_engine']) if (b[k] !== undefined) o[k] = Boolean(b[k]);
    return o;
  };
  app.get('/api/paie/bulletin-style', auth, role('admin'), (req, res) => res.json({ style: styleOf(company(req.user.company_id)), models: MODELS }));
  app.put('/api/paie/bulletin-style', auth, role('admin'), (req, res) => {
    const c = company(req.user.company_id);
    const st = { ...styleOf(c), ...cleanStyle(req.body || {}) };
    q.run('UPDATE companies SET bulletin_style = ? WHERE id = ?', JSON.stringify(st), c.id);
    audit(req, 'paie.bulletin_style', { model: st.model });
    res.json({ style: st });
  });
  /** Aperçu avec des données fictives (aucun salarié réel). */
  app.get('/api/paie/bulletin-apercu', auth, role('admin'), async (req, res, next) => {
    try {
      const c = company(req.user.company_id);
      const st = { ...styleOf(c), ...cleanStyle({ model: req.query.model, color: req.query.color, show_cost: req.query.show_cost === undefined ? undefined : req.query.show_cost === '1', show_leave: req.query.show_leave === undefined ? undefined : req.query.show_leave === '1', show_engine: req.query.show_engine === undefined ? undefined : req.query.show_engine === '1' }) };
      const p = new Date().toISOString().slice(0, 7);
      const slip = { period: p, parameters: { monthly_hours: 151.67 }, brut: 2000, regime: null, engine: { version: 'exemple' },
        gross: [{ label: 'Salaire de base', base: 151.67, rate: 13.1866, amount: 2000 }],
        lines: [
          { group: 'Santé', label: 'Sécurité sociale - maladie, maternité, invalidité, décès', employee: 0, employer: 140 },
          { group: 'Santé', label: 'Complémentaire santé', employee: 30, employer: 30 },
          { group: 'Retraite', label: 'Sécurité sociale plafonnée', employee: 138, employer: 171 },
          { group: 'Retraite', label: 'Complémentaire tranche 1', employee: 80.6, employer: 120.8 },
          { group: 'Famille', label: 'Allocations familiales', employee: 0, employer: 66.5 },
          { group: 'Assurance chômage', label: 'Chômage', employee: 0, employer: 81 },
          { group: 'CSG / CRDS', label: 'CSG déductible de l\'impôt sur le revenu', employee: 133.7, employer: 0 },
          { group: 'CSG / CRDS', label: 'CSG/CRDS non déductible', employee: 59, employer: 0 },
          { group: 'Allègements', label: 'Réduction de cotisations patronales', employee: 0, employer: -310 },
        ],
        totals: { employee: 441.3, employer: 299.3, net_social: 1570, net_before_tax: 1558.7, pas_base: 1617.7, pas_rate: 2.5, pas_neutral: false, pas: 40.44,
          net_taxable: 1617.7, expenses: 0, expense_lines: [], ijss_net: 0, aen_deduction: 0, meals: 0, advance: 0, net_paid: 1518.26, employer_cost: 2299.3, exonerations: 310 } };
      const emp = { first_name: 'Camille', last_name: 'Exemple', matricule: '000001', job_title: 'Assistante administrative', contract_type: 'CDI', cadre: 0, start_date: '2024-01-08' };
      const buf = await Logo.apply(c.id, await renderBulletin({ company: { ...c, bulletin_style: JSON.stringify(st) }, employee: emp, slip, draft: false, leaveBalance: 12.5 }), { allPages: false });
      res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store').set('Content-Disposition', 'inline; filename="apercu-bulletin.pdf"').send(buf);
    } catch (err) { next(err); }
  });
  app.get('/api/paie/settings', auth, role('admin'), (req, res) => res.json(settingsOut(company(req.user.company_id))));

  // ---------- Calcul ----------
  // Rémunération de chaque salarié pour la liste « Salariés » : brut du contrat, net estimé d'un mois complet
  // (moteur officiel, sans heures sup ni absence), et dernier bulletin calculé dans ZotRH.
  const netCache = new Map();
  /** Met à jour le salaire de la fiche d'un apprenti « grille légale » pour le mois indiqué. */
  async function syncGrille(e, period) {
    try {
      const g = Apprenti.forPeriod(e, period, (await keyParameters(`01/${period.slice(5)}/${period.slice(0, 4)}`)).smic_hourly, Apprenti.contractOf(q, e.id));
      if (g && g.cents !== e.base_salary_cents) { q.run('UPDATE employees SET base_salary_cents = ? WHERE id = ?', g.cents, e.id); e.base_salary_cents = g.cents; }
    } catch { /* barème indisponible : on garde le montant enregistré */ }
  }
  // Brut retrouvé à partir du net noté dans le suivi importé (net avant impôt, mois complet) : estimation à vérifier
  app.post('/api/salaires/depuis-net', auth, role('admin'), async (req, res, next) => {
    try {
      const c = company(req.user.company_id);
      const period = R.localDate(clock()).slice(0, 7);
      const ids = (Array.isArray(req.body?.employee_ids) ? req.body.employee_ids : [req.body?.employee_id]).map(Number).filter(Boolean);
      const done = [], skipped = [];
      const netOf = (t) => { const m = String(t || '').replace(/\u00a0|\s/g, '').match(/(\d+(?:[.,]\d{1,2})?)/); return m ? Number(m[1].replace(',', '.')) : NaN; };
      // Même net chez 3 salariés ou plus : la colonne lue n'est sans doute pas leur net (total, montant commun…)
      const freq = new Map(); for (const x of q.all('SELECT net_reference FROM employees WHERE company_id = ? AND active = 1', c.id)) { const v = netOf(x.net_reference); if (v > 0) freq.set(v, (freq.get(v) || 0) + 1); }
      for (const id of ids) {
        const e = ownEmployee(req, id);
        const net = netOf(e.net_reference);
        if (!(net >= 100 && net <= 20000)) { skipped.push({ employee_id: e.id, reason: 'pas de net lisible dans le suivi' }); continue; }
        if ((freq.get(net) || 0) >= 3 && !req.body?.force) { skipped.push({ employee_id: e.id, same_net: true, reason: `même net (${net} €) chez ${freq.get(net)} salariés : à vérifier dans le suivi` }); continue; }
        if (e.contract_type === 'STAGE') { skipped.push({ employee_id: e.id, reason: 'stagiaire : la gratification n\'a pas de cotisations, saisissez-la' }); continue; }
        let lo = net, hi = net * 1.6, brut = null;
        try {
          for (let i = 0; i < 22 && hi - lo > 0.005; i++) {
            const mid = (lo + hi) / 2;
            const slip = await compute(c, { ...e, base_salary_cents: Math.round(mid * 100), base_salary_src: null }, period, {});
            if (slip.totals.net_before_tax < net) lo = mid; else hi = mid;
            brut = hi;
          }
        } catch (err) { skipped.push({ employee_id: e.id, reason: `calcul impossible (${String(err.message || err).slice(0, 120)}) : saisissez le brut dans la fiche` }); continue; }
        if (!brut) { skipped.push({ employee_id: e.id, reason: 'calcul impossible : saisissez le brut dans la fiche' }); continue; }
        const cents = Math.round(brut * 100);
        q.run('UPDATE employees SET base_salary_cents = ?, base_salary_src = ? WHERE id = ?', cents, JSON.stringify({ how: 'net_suivi', net }), e.id);
        done.push({ employee_id: e.id, net, brut: cents / 100 });
      }
      audit(req, 'salaires.depuis_net', { n: done.length });
      res.json({ done, skipped });
    } catch (err) { next(err); }
  });
  app.get('/api/remunerations', auth, role('admin'), async (req, res, next) => {
    try {
      const c = company(req.user.company_id);
      const period = R.localDate(clock()).slice(0, 7);
      const emps = q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0', c.id);
      const out = [];
      for (const e of emps) {
        if (Apprenti.isGrille(e)) await syncGrille(e, period);
        const last = q.get('SELECT period, data, net_paid_cents FROM payslips WHERE employee_id = ? ORDER BY period DESC LIMIT 1', e.id);
        let estimate = null;
        if (e.base_salary_cents) {
          const key = [e.id, period, e.base_salary_cents, e.weekly_hours, e.contract_type, e.cadre, e.pas_rate, e.mutuelle, c.mutuelle_cents, emps.length].join('|');
          if (!netCache.has(key)) {
            try {
              const slip = await compute(c, e, period, {});
              netCache.set(key, { brut: slip.brut, net_before_tax: slip.totals.net_before_tax, net_paid: slip.totals.net_paid });
            } catch { netCache.set(key, null); }
          }
          estimate = netCache.get(key);
        }
        let lastOut = null;
        if (last) { try { const d = JSON.parse(last.data); lastOut = { period: last.period, brut: d.brut, net_paid: last.net_paid_cents / 100 }; } catch { /* bulletin illisible */ } }
        let doc = null; try { const r = e.pay_ref ? JSON.parse(e.pay_ref) : null; if (r) doc = { period: r.period, base: r.base_cents != null ? r.base_cents / 100 : null, net: r.net_cents != null ? r.net_cents / 100 : null }; } catch { doc = null; }
        out.push({ employee_id: e.id, base_brut: e.base_salary_cents != null ? e.base_salary_cents / 100 : null, estimate, last: lastOut, doc });
      }
      res.json(out);
    } catch (err) { next(err); }
  });

  const SETTING_LABELS = { at_rate: 'Taux accidents du travail', mutuelle_employer_pct: "Part de l'employeur dans la mutuelle", prev_employer_pct: 'Prévoyance tranche 1 : employeur',
    prev_employee_pct: 'Prévoyance tranche 1 : salarié', prev_employer_pct_t2: 'Prévoyance tranche 2 : employeur', prev_employee_pct_t2: 'Prévoyance tranche 2 : salarié',
    tr_employer_pct: 'Part patronale des titres-restaurant (laissez vide si vous n\'en donnez pas)', km_rate: 'Indemnité kilométrique' };

  /** Salarié à payer sur le mois : entré avant la fin du mois, pas sorti avant son début, ni administrateur hors effectif.
   *  Une fiche archivée sans date de sortie n'est plus proposée (sortie probablement non saisie). */
  const inPayroll = (e, start, end) => {
    if (!e.start_date || e.start_date > end || e.hors_effectif) return false;
    const left = e.exit_date || e.end_date;
    if (left) return left >= start;
    return e.active !== 0;
  };

  app.get('/api/paie/:period', auth, role('admin'), (req, res) => {
    const period = checkPeriod(req.params.period);
    const c = company(req.user.company_id);
    const emps = q.all('SELECT * FROM employees WHERE company_id = ? ORDER BY last_name', c.id);
    const slips = q.all('SELECT * FROM payslips WHERE company_id = ? AND period = ?', c.id, period);
    const { start, end } = monthBounds(period);
    const rows = emps.filter((e) => slips.some((s) => s.employee_id === e.id && s.status !== 'draft') || inPayroll(e, start, end)).map((e) => {
      const p = slips.find((s) => s.employee_id === e.id);
      if (p) return rowOut(p, e);
      return { employee_id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, matricule: e.matricule, contract_type: e.contract_type, status: 'todo',
        warnings: e.base_salary_cents ? [] : [e.contract_type === 'STAGE' ? 'Montant de la gratification à renseigner dans la fiche.' : 'Salaire de base à renseigner dans la fiche.'] };
    });
    res.json({ period, payroll_live: Boolean(c.payroll_live), rows });
  });

  app.post('/api/paie/:period/run', auth, role('admin'), async (req, res, next) => {
    try {
      const period = checkPeriod(req.params.period);
      const c = company(req.user.company_id);
      const vars = variablesFor(c.id, period);
      const { start, end } = monthBounds(period);
      const all = q.all('SELECT * FROM employees WHERE company_id = ?', c.id);
      // Sélection facultative : un salarié, quelques-uns ou tous (liste vide ou absente = tous)
      const only = Array.isArray((req.body || {}).employee_ids) && req.body.employee_ids.length ? new Set(req.body.employee_ids.map(Number)) : null;
      const emps = all.filter((e) => inPayroll(e, start, end) && (!only || only.has(e.id)));
      // Brouillons restés pour des personnes parties entre-temps : retirés (un bulletin validé n'est jamais touché)
      for (const e of all.filter((x) => !inPayroll(x, start, end))) q.run("DELETE FROM payslips WHERE employee_id = ? AND period = ? AND status = 'draft'", e.id, period);
      let n = 0;
      for (const e of emps) {
        const existing = q.get('SELECT * FROM payslips WHERE employee_id = ? AND period = ?', e.id, period);
        if (existing?.status === 'validated') continue;
        // Une saisie manuelle de la RH sur le brouillon est conservée lors d'un nouveau calcul
        const v = existing ? JSON.parse(existing.vars) : suggestedVars(c, e, period, vars.rows.find((r) => r.employee_id === e.id));
        await upsert(c, e, period, v);
        n++;
      }
      audit(req, 'paie.run', { period, count: n });
      res.json({ computed: n });
    } catch (err) { next(err); }
  });

  // Remise à zéro : efface les bulletins NON validés (un mois, ou tous les mois ; tous les salariés ou seulement les cochés).
  // Un bulletin validé est un document légal publié au coffre-fort : il n'est jamais effacé ici.
  app.post('/api/paie/:period/clear', auth, role('admin'), (req, res, next) => {
    try {
      const period = checkPeriod(req.params.period);
      const c = company(req.user.company_id);
      const b = req.body || {};
      const allPeriods = b.all_periods === true;
      const only = Array.isArray(b.employee_ids) && b.employee_ids.length ? new Set(b.employee_ids.map(Number)) : null;
      const rows = q.all(`SELECT id, employee_id, status FROM payslips WHERE company_id = ?${allPeriods ? '' : ' AND period = ?'}`, ...(allPeriods ? [c.id] : [c.id, period]))
        .filter((p) => !only || only.has(p.employee_id));
      const drafts = rows.filter((p) => p.status !== 'validated');
      for (const p of drafts) q.run("DELETE FROM payslips WHERE id = ? AND status != 'validated'", p.id);
      audit(req, 'paie.clear', { period: allPeriods ? 'tous' : period, count: drafts.length });
      res.json({ deleted: drafts.length, kept_validated: rows.length - drafts.length });
    } catch (err) { next(err); }
  });

  app.put('/api/paie/:period/:employeeId', auth, role('admin'), async (req, res, next) => {
    try {
      const period = checkPeriod(req.params.period);
      const c = company(req.user.company_id);
      const e = ownEmployee(req, req.params.employeeId);
      const cur = q.get('SELECT * FROM payslips WHERE employee_id = ? AND period = ?', e.id, period);
      if (cur?.status === 'validated') throw bad('Bulletin déjà validé');
      const b = (req.body || {}).vars || {};
      const v = {};
      for (const k of VARS) {
        if (b[k] === undefined || b[k] === null || b[k] === '') continue;
        const n = Number(b[k]); if (!Number.isFinite(n) || n < 0 || n > 100000) throw bad(`Valeur invalide : ${k}`);
        v[k] = n;
      }
      if (b.reset) Object.assign(v, suggestedVars(c, e, period, variablesFor(c.id, period).rows.find((r) => r.employee_id === e.id)));
      else if (cur) {
        try {
          const old = JSON.parse(cur.vars);
          if (old.items) v.items = old.items;
          // Arrêts de travail : calendrier de maintien et subrogation conservés ; IJSS nettes recalculées si l'on corrige les IJSS
          for (const k of ['sick_phases', 'subrogation', 'ij_days', 'ijss_net_cents', 'ij_taxable_pct', 'cp_ref']) if (old[k] !== undefined) v[k] = old[k];
          if (v.ijss_cents !== undefined && v.ijss_cents !== old.ijss_cents) v.ijss_net_cents = Math.round(v.ijss_cents * (1 - IJ_NET_RATE));
        } catch { /* anciennes variables illisibles */ }
      }
      await upsert(c, e, period, v);
      res.json(rowOut(q.get('SELECT * FROM payslips WHERE employee_id = ? AND period = ?', e.id, period), e));
    } catch (err) { next(err); }
  });

  app.get('/api/paie/:period/:employeeId/pdf', auth, role('admin'), async (req, res, next) => {
    try {
      const period = checkPeriod(req.params.period);
      const e = ownEmployee(req, req.params.employeeId);
      const p = q.get('SELECT * FROM payslips WHERE employee_id = ? AND period = ?', e.id, period);
      if (!p) throw new HttpError(404, 'Bulletin non calculé');
      const c = company(req.user.company_id);
      const buf = await Logo.apply(c.id, await renderBulletin({ company: c, employee: e, slip: JSON.parse(p.data), draft: p.status !== 'validated', leaveBalance: e.leave_balance_days }), { allPages: false });
      res.set('Content-Type', 'application/pdf').set('Content-Disposition', `inline; filename="bulletin-${period}-${e.matricule || e.id}.pdf"`).send(buf);
    } catch (err) { next(err); }
  });

  // Validation : bulletin publié au coffre-fort du salarié, net à payer transmis au virement
  app.post('/api/paie/:period/validate', auth, role('admin'), async (req, res, next) => {
    try {
      const period = checkPeriod(req.params.period);
      const c = company(req.user.company_id);
      if (!c.payroll_live) throw bad('Mode paie à blanc : comparez d\'abord avec vos bulletins actuels, puis passez en production dans les paramètres de paie.');
      const only = Array.isArray((req.body || {}).employee_ids) && req.body.employee_ids.length ? new Set(req.body.employee_ids.map(Number)) : null;
      const drafts = q.all("SELECT * FROM payslips WHERE company_id = ? AND period = ? AND status = 'draft'", c.id, period).filter((p) => !only || only.has(p.employee_id));
      if (!drafts.length) throw bad(only ? 'Aucun bulletin calculé à valider pour les salariés cochés' : 'Aucun bulletin à valider');
      let n = 0;
      for (const p of drafts) {
        const e = q.get('SELECT * FROM employees WHERE id = ?', p.employee_id);
        const slip = JSON.parse(p.data);
        const buf = await Logo.apply(c.id, await renderBulletin({ company: c, employee: e, slip, draft: false, leaveBalance: e.leave_balance_days }), { allPages: false });
        const docId = storeDocument(req, e.id, 'bulletin', period, `Bulletin de paie ${period}`, buf);
        db.exec('BEGIN');
        try {
          q.run("UPDATE payslips SET status = 'validated', validated_at = datetime('now'), validated_by = ?, document_id = ? WHERE id = ?", req.user.id, docId, p.id);
          q.run(`INSERT INTO payroll_nets (company_id, employee_id, period, net_cents) VALUES (?,?,?,?)
            ON CONFLICT(employee_id, period) DO UPDATE SET net_cents = excluded.net_cents`, c.id, e.id, period, p.net_paid_cents);
          db.exec('COMMIT');
        } catch (err) { db.exec('ROLLBACK'); throw err; }
        n++;
      }
      audit(req, 'paie.validate', { period, count: n });
      res.json({ validated: n });
    } catch (err) { next(err); }
  });

  // ---------- Paie à blanc : comparaison avec les bulletins actuels (PDF multi-salariés) ----------
  // Le fichier est lu en mémoire puis oublié : rien n'est conservé.
  app.post('/api/paie/:period/compare', auth, role('admin'), express.raw({ type: 'application/pdf', limit: '25mb' }), async (req, res, next) => {
    try {
      const period = checkPeriod(req.params.period);
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString() !== '%PDF-') throw bad('Fichier PDF attendu');
      const pages = await extractPages(buf);
      const emps = q.all('SELECT * FROM employees WHERE company_id = ?', req.user.company_id);
      const num = (re, t) => { const m = re.exec(t); return m ? Number(m[1].replace(/\s/g, '').replace(',', '.')) : null; };
      const rows = [];
      for (const [i, text] of pages.entries()) {
        const brut = num(/Salaire\s+Brut\s+(-?[\d\s]+[.,]\d{2})/i, text);
        const net = num(/Net\s+à\s+payer\s+avant\s+impôt\s+sur\s+le\s+revenu\s+(-?[\d\s]+[.,]\d{2})/i, text);
        if (brut == null && net == null) continue;
        const m = matchPage(text, emps);
        const e = m.employee_id ? emps.find((x) => x.id === m.employee_id) : null;
        const p = e && q.get('SELECT * FROM payslips WHERE employee_id = ? AND period = ?', e.id, period);
        const z = p && JSON.parse(p.data);
        rows.push({
          page: i + 1, employee_id: e?.id ?? null, name: e ? `${e.first_name} ${String(e.last_name).toUpperCase()}` : null,
          actual: { brut, net_before_tax: net, net_taxable: num(/Net\s+Imposable\s*:?\s+(-?[\d\s]+[.,]\d{2})/i, text) },
          // « Net à payer avant impôt » : avantage en nature et retenues déjà déduits, comme sur le bulletin comparé
          zotrh: z ? { brut: z.brut, net_before_tax: r2(z.totals.net_paid + z.totals.pas), net_taxable: z.totals.net_taxable } : null,
          diff: z && net != null ? r2(z.totals.net_paid + z.totals.pas - net) : null,
        });
      }
      const compared = rows.filter((r) => r.diff != null);
      audit(req, 'paie.compare', { period, pages: pages.length, compared: compared.length });
      res.json({ period, rows, compared: compared.length, matching: compared.filter((r) => Math.abs(r.diff) <= 0.05).length });
    } catch (err) { next(err); }
  });

  // ---------- Veille réglementaire ----------
  const SOURCES = [
    { id: 'urssaf', name: 'Moteur de cotisations officiel Urssaf / beta.gouv (« modèle social »)', how: 'Automatique : nouvelle version détectée, testée sur des bulletins de référence, puis appliquée par l\'équipe ZotRH.', url: 'https://github.com/betagouv/mon-entreprise' },
    { id: 'pas', name: 'Taux de prélèvement à la source (DGFiP)', how: 'Compte rendu mensuel de la DSN sur net-entreprises : import du fichier (prochaine étape).', url: 'https://www.net-entreprises.fr' },
    { id: 'kali', name: 'Convention collective et avenants (Légifrance, base KALI)', how: 'API Légifrance (PISTE) : compte développeur gratuit à créer.', url: 'https://piste.gouv.fr' },
    { id: 'dsn', name: 'Cahier technique de la DSN (NEODeS)', how: 'Veille annuelle sur dsn-info.fr : rappel chaque automne.', url: 'https://www.dsn-info.fr' },
    { id: 'feries', name: 'Jours fériés de La Réunion (Etalab)', how: 'Calendrier intégré à ZotRH, vérifiable sur l\'API officielle.', url: 'https://calendrier.api.gouv.fr/jours-feries/la-reunion.json' },
  ];
  // ---------- Effectif (Sécurité sociale, loi PACTE) ----------
  app.get('/api/effectif', auth, role('admin'), (req, res) => {
    const year = Number(req.query.year) || Number(R.localDate(clock()).slice(0, 4));
    const eff = effectifOf(req.user.company_id, year);
    // Contribution à la formation professionnelle : taux appliqué et raison, en clair
    const s11 = eff.seuils.find((x) => x.seuil === 11);
    const official = Object.values(eff.years).filter((y) => y.source === 'officiel').length;
    eff.cfp = {
      rate: eff.retained >= 11 ? 1 : 0.55,
      reason: !s11.reached ? `effectif ${eff.year - 1} inférieur à 11 : taux réduit de 0,55 %`
        : s11.applies ? `11 salariés ou plus pendant 5 années civiles consécutives (${eff.year - 5} à ${eff.year - 1}) : taux de 1 %`
          : `seuil de 11 atteint, mais depuis ${s11.years_reached} année(s) seulement : la loi PACTE garde le taux de 0,55 % jusqu'à fin ${s11.from_year - 1} (1 % à partir de ${s11.from_year})`,
      estimated: official === 0,
      apprentices: 'Sous 11 salariés, les salaires des apprentis sont exonérés de CFP.',
    };
    res.json(eff);
  });
  app.put('/api/effectif', auth, role('admin'), (req, res) => {
    const b = (req.body || {}).years || {}, out = {};
    for (const [y, v] of Object.entries(b)) {
      if (!/^\d{4}$/.test(y)) continue;
      if (v === '' || v == null) continue;
      const n = Number(String(v).replace(',', '.'));
      if (!(n >= 0 && n < 100000)) throw bad(`Effectif ${y} invalide`);
      out[y] = Math.round(n * 100) / 100;
    }
    q.run('UPDATE companies SET effectifs = ? WHERE id = ?', JSON.stringify(out), req.user.company_id);
    audit(req, 'effectif.officiel', { years: Object.keys(out) });
    res.json(effectifOf(req.user.company_id));
  });

  /** Résultat de la dernière mise à jour automatique (écrit par deploy/auto-update.sh). */
  function autoUpdateStatus() {
    try { return JSON.parse(require('node:fs').readFileSync(process.env.ZOTRH_UPDATE_STATUS || '/var/lib/zotrh/maj-auto.json', 'utf8')); } catch { return null; }
  }

  /** Taxe sur les salaires de l'année : provisions mois par mois, franchise et décote. */
  app.get('/api/taxe-salaires/:year', auth, role('admin'), (req, res) => {
    const y = String(req.params.year);
    if (!/^\d{4}$/.test(y)) throw bad('Année invalide');
    const c = company(req.user.company_id);
    const months = q.all("SELECT period, data FROM payslips WHERE company_id = ? AND period BETWEEN ? AND ? ORDER BY period", c.id, `${y}-01`, `${y}-12`)
      .reduce((acc, p) => { const d = JSON.parse(p.data); acc[p.period] = Math.round(((acc[p.period] || 0) + (d.totals?.taxe_salaires || 0)) * 100) / 100; return acc; }, {});
    const total = Object.values(months).reduce((a, b) => a + b, 0);
    const prev = q.all("SELECT data FROM payslips WHERE company_id = ? AND period BETWEEN ? AND ?", c.id, `${Number(y) - 1}-01`, `${Number(y) - 1}-12`)
      .reduce((a, p) => a + (JSON.parse(p.data).totals?.taxe_salaires || 0), 0);
    res.json({ year: y, regime: c.tva_regime || null, ratio: TS.ratioOf(c), rate: TS.RATE_DOM, months, ...TS.annual(total), rhythm: TS.rhythm(prev), prev_year: Math.round(prev * 100) / 100 });
  });

  // ---------- Moteurs et contrôles (au choix de l'entreprise) ----------
  app.get('/api/controles', auth, role('admin'), (req, res) => res.json({ ...controlsOf(company(req.user.company_id)), vm_ref_source: Communes.VM_REF_SOURCE }));
  app.put('/api/controles', auth, role('admin'), (req, res) => {
    const b = req.body || {}, c = company(req.user.company_id), cur = controlsOf(c);
    const url = b.openfisca_url === undefined ? cur.openfisca_url : String(b.openfisca_url || '').trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\/[^\s]+$/.test(url)) throw bad("Adresse du service OpenFisca invalide (ex. http://127.0.0.1:5055)");
    if (url && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url) && !/^https:\/\//.test(url)) throw bad('Service OpenFisca distant : adresse https:// obligatoire (les salaires ne doivent pas circuler en clair)');
    const next = { urssaf_online: b.urssaf_online === undefined ? cur.urssaf_online : Boolean(b.urssaf_online), openfisca_url: url, vm_ref: b.vm_ref === undefined ? cur.vm_ref : Boolean(b.vm_ref) };
    q.run('UPDATE companies SET controls = ? WHERE id = ?', JSON.stringify(next), c.id);
    audit(req, 'controles.update', next);
    res.json(next);
  });
  async function openfiscaCall(url, path, body, ms = 60000) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetchImpl(`${url}${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal } : { signal: ctl.signal });
      if (!r.ok) throw new Error(`OpenFisca a répondu ${r.status}`);
      return await r.json();
    } finally { clearTimeout(t); }
  }
  app.post('/api/controles/openfisca/test', auth, role('admin'), async (req, res) => {
    const url = controlsOf(company(req.user.company_id)).openfisca_url;
    if (!url) throw bad("Indiquez d'abord l'adresse du service OpenFisca");
    try { const spec = await openfiscaCall(url, '/spec', null, 20000); res.json({ ok: true, version: spec?.info?.version || null }); } catch (err) { res.json({ ok: false, error: err.name === 'AbortError' ? 'pas de réponse' : err.message || 'injoignable' }); }
  });
  /** Double calcul OpenFisca des bulletins d'un mois. */
  app.get('/api/openfisca/:period', auth, role('admin'), async (req, res, next) => {
    try {
      const period = checkPeriod(req.params.period);
      const c = company(req.user.company_id);
      const url = controlsOf(c).openfisca_url;
      if (!url) throw bad('Double calcul OpenFisca non activé (Paramètres › Moteurs et contrôles)');
      const headcount = headcountOf(c.id);
      const rows = [];
      for (const p of q.all('SELECT p.data, e.* FROM payslips p JOIN employees e ON e.id = p.employee_id WHERE p.company_id = ? AND p.period = ? ORDER BY e.last_name', c.id, period)) {
        const slip = JSON.parse(p.data), name = `${p.first_name} ${String(p.last_name).toUpperCase()}`;
        const why = OF.comparable(slip, p);
        if (why) { rows.push({ name, status: 'skip', note: why }); continue; }
        const site = vmSite(c, p);
        try {
          const result = await openfiscaCall(url, '/calculate', OF.buildCase(slip, p, { period, headcount, insee: site?.commune_insee }));
          rows.push({ name, ...OF.compare(slip, result, { period, vmRate: headcount >= 11 ? site?.vm_rate ?? null : null }) });
        } catch (err) { rows.push({ name, status: 'error', note: err.name === 'AbortError' ? 'OpenFisca ne répond pas' : err.message }); }
      }
      audit(req, 'openfisca.check', { period, rows: rows.length, gaps: rows.filter((r) => r.status === 'gap').length });
      res.json({ period, rows, gaps: rows.filter((r) => r.status === 'gap').length });
    } catch (err) { next(err); }
  });

  // ---------- Contrôle LODEOM ----------
  const URSSAF_API = 'https://mon-entreprise.urssaf.fr/api/v1/evaluate';
  app.get('/api/lodeom', auth, role('admin'), (req, res) => res.json(LOD.eligibility(withHeadcount(company(req.user.company_id)))));
  app.put('/api/lodeom', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    if (!LOD.SECTEURS[b.secteur]) throw bad('Secteur : choisissez une réponse');
    const info = { secteur: b.secteur, ca_50m: b.ca_50m === undefined ? null : Boolean(b.ca_50m), a_jour: b.a_jour === undefined ? null : Boolean(b.a_jour), answered_at: R.localDate(clock()) };
    q.run('UPDATE companies SET lodeom_info = ? WHERE id = ?', JSON.stringify(info), req.user.company_id);
    audit(req, 'lodeom.questionnaire', info);
    res.json(LOD.eligibility(withHeadcount(company(req.user.company_id))));
  });
  /** Deuxième avis : simulateur public de l'Urssaf (même règles, version en ligne la plus récente). */
  async function onlineLodeom(situation) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
      const r = await fetchImpl(URSSAF_API, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, signal: ctl.signal,
        body: JSON.stringify({ situation, expressions: ['salarié . cotisations . exonérations . lodeom . montant'] }) });
      clearTimeout(t);
      if (!r.ok) return { error: `simulateur indisponible (${r.status})` };
      const j = await r.json();
      const v = j?.evaluate?.[0]?.nodeValue;
      return typeof v === 'number' || v === null ? { amount: v == null ? 0 : Math.round(v * 100) / 100 } : { error: 'réponse inattendue du simulateur' };
    } catch { return { error: 'simulateur injoignable' }; }
  }
  app.get('/api/lodeom/:period', auth, role('admin'), async (req, res, next) => {
    try {
      const period = checkPeriod(req.params.period);
      const c = withHeadcount(company(req.user.company_id));
      const slips = q.all(`SELECT p.employee_id, p.period, p.data, p.status, e.first_name, e.last_name FROM payslips p JOIN employees e ON e.id = p.employee_id
        WHERE p.company_id = ? AND p.period = ? ORDER BY e.last_name`, c.id, period);
      const online = req.query.online === '1';
      if (online && !controlsOf(c).urssaf_online) throw bad("Deuxième avis du simulateur Urssaf désactivé (Paramètres › Moteurs et contrôles)");
      const rows = [];
      for (const p of slips) {
        const slip = JSON.parse(p.data);
        if (slip.regime === 'stage') continue;
        const year = q.all('SELECT data FROM payslips WHERE employee_id = ? AND period BETWEEN ? AND ? ORDER BY period', p.employee_id, `${period.slice(0, 4)}-01`, period).map((x) => JSON.parse(x.data));
        const row = { employee_id: p.employee_id, name: `${p.first_name} ${String(p.last_name).toUpperCase()}`, status: p.status, ...LOD.checkSlip(slip), year: LOD.yearToDate(year) };
        if (online && row.status !== 'info') {
          const o = await onlineLodeom(LOD.apiSituation(slip, period, c));
          row.online = o.error ? { error: o.error } : { amount: o.amount, diff: Math.round((row.applied - o.amount) * 100) / 100 };
        }
        rows.push(row);
      }
      const elig = LOD.eligibility(c);
      const summary = { gaps: rows.filter((r) => r.status === 'gap').length, regul: Math.round(rows.reduce((s2, r) => s2 + (r.year?.regul || 0), 0) * 100) / 100,
        online_gaps: rows.filter((r) => r.online && !r.online.error && Math.abs(r.online.diff) > 1).length };
      audit(req, 'lodeom.check', { period, online, gaps: summary.gaps });
      res.json({ period, eligibility: elig, rows, summary, note: online ? 'Simulateur Urssaf interrogé avec le salaire brut du mois : un écart peut venir d\'un mois incomplet (entrée, absence) ou d\'heures supplémentaires.' : null });
    } catch (err) { next(err); }
  });

  app.get('/api/veille', auth, role('admin'), async (req, res, next) => {
    try {
      const now = clock();
      const today = R.localDate(now);
      const [y, m] = today.split('-');
      const current = await keyParameters(`01/${m}/${y}`);
      const nextYear = await keyParameters(`01/01/${Number(y) + 1}`);
      let latest = null, error = null;
      try {
        const r = await fetchImpl('https://registry.npmjs.org/modele-social/latest', { headers: { Accept: 'application/json' } });
        if (r.ok) latest = (await r.json()).version; else error = `registre indisponible (${r.status})`;
      } catch { error = 'registre injoignable'; }
      const alerts = [];
      if (latest && latest !== current.version) alerts.push({ level: 'medium', title: `Mise à jour réglementaire disponible : moteur ${latest} (installé : ${current.version})`, detail: 'Elle est installée automatiquement la nuit suivante, après passage de tous les tests de paie. Les bulletins déjà validés ne changent pas.' });
      if (Number(m) >= 11) alerts.push({ level: 'info', title: `Préparer le 1er janvier ${Number(y) + 1}`, detail: 'Nouveau SMIC, plafond de la Sécurité sociale, taux : vérifiez que le moteur intègre les valeurs publiées avant la paie de janvier.' });
      const c = company(req.user.company_id);
      if (!c.at_rate) alerts.push({ level: 'medium', title: 'Taux accidents du travail non renseigné', detail: 'Il figure sur votre compte AT/MP (net-entreprises) et change chaque année.' });
      if (ctx.ccnAlerts) { try { alerts.unshift(...ctx.ccnAlerts(req.user.company_id)); } catch { /* veille indisponible */ } }
      const auto = autoUpdateStatus();
      if (auto && auto.result === 'echec') alerts.unshift({ level: 'high', title: 'Échec de la dernière mise à jour automatique', detail: auto.message });
      else if (auto && Date.now() - Date.parse(auto.date) > 3 * 86400000) alerts.push({ level: 'medium', title: 'Mise à jour automatique : pas de passage depuis plus de 3 jours', detail: 'Vérifiez le minuteur sur le serveur : systemctl status zotrh-update.timer' });
      res.json({ engine: { installed: current.version, latest, error }, parameters: { current, next_year: nextYear }, sources: SOURCES, alerts, auto_update: auto });
    } catch (err) { next(err); }
  });

  // ---------- Simulateur d'embauche : brut ↔ net, coût employeur, avec les réglages réels de l'entreprise ----------
  // Grille légale de l'apprenti (% du SMIC selon l'âge et l'année d'exécution du contrat ; 26 ans et plus : 100 %)
  const APPRENTI = { 1: [27, 43, 53, 100], 2: [39, 51, 61, 100], 3: [55, 67, 78, 100] };
  const apprentiPct = (age, year) => { const row = APPRENTI[Math.min(3, Math.max(1, Number(year) || 1))]; const a = Number(age) || 18; return a < 18 ? row[0] : a <= 20 ? row[1] : a <= 25 ? row[2] : row[3]; };
  // Réglages de paie qui changent le résultat : affichés avant le calcul, pour comprendre un écart avec un bulletin
  /** Versement mobilité : dû à partir de 11 salariés, taux de l'établissement (saisi ou taux de référence de la commune). */
  function vmCheck(c) {
    const hc = headcountOf(c.id);
    const sites = q.all('SELECT name, commune_insee, vm_rate FROM sites WHERE company_id = ?', c.id);
    const rateOf = (s) => (s.vm_rate != null ? Number(s.vm_rate) : s.commune_insee && controlsOf(c).vm_ref ? Communes.byInsee[s.commune_insee]?.vm_ref ?? null : null);
    if (hc < 11) return { key: 'vm', label: 'Versement mobilité', ok: true, value: `non dû (moins de 11 salariés : ${hc})`, hint: 'Ligne « Versement mobilité » dans les autres contributions de l\'employeur.' };
    const missing = sites.filter((s) => rateOf(s) == null);
    const rates = [...new Set(sites.map(rateOf).filter((x) => x != null))];
    return { key: 'vm', label: 'Versement mobilité', ok: sites.length > 0 && !missing.length,
      value: !sites.length ? 'aucun site : ajoutez votre établissement (Paramètres › Sites)' : missing.length ? `commune à indiquer pour ${missing.map((s) => s.name).join(', ')} (Paramètres › Sites)` : `${rates.map((r) => `${String(r).replace('.', ',')} %`).join(', ')} (commune de l'établissement)`,
      hint: 'Dû à partir de 11 salariés ; le taux dépend de la commune (Sainte-Marie, Saint-Denis : 2 %).', fix: 'sites' };
  }
  /** Taux de prélèvement à la source : salariés sans taux = taux neutre (souvent trop élevé ou trop bas). */
  function pasCheck(c) {
    const today = R.localDate(clock());
    const emps = q.all('SELECT first_name, last_name, pas_rate, start_date, end_date, exit_date, active, hors_effectif FROM employees WHERE company_id = ?', c.id)
      .filter((e) => !e.hors_effectif && e.active !== 0 && (!e.start_date || e.start_date <= today) && !((e.exit_date || e.end_date) && (e.exit_date || e.end_date) < today));
    const none = emps.filter((e) => e.pas_rate == null);
    return { key: 'pas', label: "Taux d'impôt (prélèvement à la source)", ok: !none.length,
      value: none.length ? `manquant pour ${none.length} salarié(s) : ${none.slice(0, 4).map((e) => `${e.first_name} ${String(e.last_name || '').toUpperCase()}`).join(', ')}${none.length > 4 ? '…' : ''}` : 'renseigné pour tous les salariés',
      hint: 'À saisir sur la fiche du salarié, ou automatiquement avec l\'import des comptes rendus net-entreprises.', fix: 'pas' };
  }

  app.get('/api/simulateur/reglages', auth, role('admin'), (req, res) => {
    const c = company(req.user.company_id);
    const eur = (cents) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;
    const mut = c.mutuelle_cents != null && c.mutuelle_cents > 0;
    const mutEmp = mut ? Math.round(c.mutuelle_cents * (c.mutuelle_employer_pct ?? 50) / 100) / 100 : 0; // en euros
    const prevFixed = c.prev_employee_cents != null || c.prev_employer_cents != null;
    const prevPct = Number(c.prev_employee_pct || 0) > 0 || Number(c.prev_employer_pct || 0) > 0;
    res.json([
      { key: 'lodeom', label: 'Exonération LODEOM (Outre-mer)', ok: Boolean(c.lodeom_bareme), value: c.lodeom_bareme ? `barème ${c.lodeom_bareme}` : 'non choisie : réduction générale appliquée à la place', hint: 'Figure sur le bulletin : « Exonérations, écrêtements et allégements ».' },
      { key: 'at', label: 'Taux accidents du travail', ok: c.at_rate != null, value: c.at_rate != null ? `${String(c.at_rate).replace('.', ',')} %` : 'non renseigné : taux moyen utilisé', hint: 'Ligne « Accidents du travail » du bulletin (ex. 1,25 %).' },
      { key: 'mutuelle', label: 'Mutuelle', ok: mut, value: mut ? `salarié ${eur(c.mutuelle_cents - mutEmp * 100)}, employeur ${eur(mutEmp * 100)}` : 'non renseignée', hint: 'Ligne « Complémentaire santé » du bulletin.' },
      vmCheck(c),
      pasCheck(c),
      { key: 'prevoyance', label: 'Prévoyance', ok: prevFixed || prevPct, value: prevFixed ? `salarié ${eur(c.prev_employee_cents || 0)}, employeur ${eur(c.prev_employer_cents || 0)}` : prevPct ? `salarié ${String(c.prev_employee_pct).replace('.', ',')} %, employeur ${String(c.prev_employer_pct).replace('.', ',')} %` : 'non renseignée', hint: 'Ligne « Complémentaire incapacité-invalidité-décès » du bulletin.' },
    ]);
  });

  app.post('/api/simulateur', auth, role('admin'), async (req, res, next) => {
    try {
      const b = req.body || {}, c = company(req.user.company_id);
      const contract = ['CDI', 'CDD', 'APPRENTISSAGE'].includes(b.contract_type) ? b.contract_type : 'CDI';
      const weekly = Math.min(48, Math.max(1, Number(String(b.weekly_hours || 35).replace(',', '.')) || 35));
      const today = R.localDate(clock()), period = today.slice(0, 7);
      const site = b.site_id ? q.get('SELECT id FROM sites WHERE id = ? AND company_id = ?', Number(b.site_id), c.id) : q.get('SELECT id FROM sites WHERE company_id = ? ORDER BY id LIMIT 1', c.id);
      const kp = await require('../lib/payroll').keyParameters(`01/${period.slice(5)}/${period.slice(0, 4)}`);
      const smicMonth = Math.round(kp.smic_hourly * 151.67 * Math.min(1, weekly / 35) * 100) / 100;
      let pct = null;
      if (contract === 'APPRENTISSAGE') pct = apprentiPct(b.age, b.apprentice_year);
      const emp = (brut) => ({ id: 0, company_id: c.id, first_name: 'Simulation', last_name: '', contract_type: contract, weekly_hours: weekly, cadre: b.cadre ? 1 : 0,
        start_date: `${period}-01`, end_date: contract === 'CDD' ? `${period}-28` : null, base_salary_cents: Math.round(brut * 100), mutuelle: 'adherent', site_id: site?.id || null, pas_rate: 0 });
      // Éléments facultatifs : prime, avantage en nature (soumis puis déduit du net), retenue sur le net (participation du salarié), taux de prélèvement à la source
      const money = (x) => { const n = Number(String(x ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0; };
      const extra = { bonus_cents: money(b.prime), aen_cents: money(b.aen), advance_cents: money(b.retenue_net) };
      const pasIn = String(b.pas_rate ?? '').replace(',', '.').trim();
      const pasRate = pasIn === '' ? 0 : Number(pasIn);
      if (!Number.isFinite(pasRate) || pasRate < 0 || pasRate > 60) throw bad('Taux de prélèvement à la source invalide');
      const run = async (brut) => compute(c, emp(brut), period, { pas_rate: pasRate, ...extra });
      let brut = Number(String(b.amount || '').replace(/\s/g, '').replace(',', '.'));
      if (b.mode === 'apprenti_min' && pct) brut = Math.round(smicMonth * pct) / 100;
      if (!(brut > 0)) throw bad('Indiquez un montant');
      let slip;
      if (b.mode === 'net') {
        // Recherche du salaire de base qui donne le net voulu (net avant impôt, avantage en nature et retenues déduits)
        const netOf = (s) => s.totals.net_before_tax - (s.totals.aen_deduction || 0) - (s.totals.advance || 0);
        let lo = brut * 0.5, hi = brut * 2.5;
        for (let i = 0; i < 22; i++) { const mid = (lo + hi) / 2; const s = await run(mid); if (netOf(s) < brut) lo = mid; else hi = mid; }
        brut = Math.round(hi * 100) / 100; slip = await run(brut);
      } else slip = await run(brut);
      const t = slip.totals;
      const annual = (x) => Math.round(x * 12 * 100) / 100;
      res.json({
        brut: slip.brut, base: Math.round(slip.brut * 100 - extra.bonus_cents - extra.aen_cents) / 100, prime: extra.bonus_cents / 100, aen: t.aen_deduction || 0, retenue_net: t.advance || 0,
        net_before_tax: t.net_before_tax, net_social: t.net_social, net_taxable: t.net_taxable, pas_rate: pasRate, pas: t.pas || 0, net_paid: t.net_paid,
        net_before_pas: Math.round((t.net_before_tax - (t.aen_deduction || 0) - (t.advance || 0)) * 100) / 100, employee_contrib: t.employee, employer_contrib: t.employer, employer_cost: t.employer_cost,
        // Coût réellement décaissé, comme le « coût global » des bulletins : sans l'avantage déjà fourni en nature ni la participation payée par le salarié
        employer_cash_cost: Math.round((t.employer_cost - (t.aen_deduction || 0) - (t.advance || 0)) * 100) / 100,
        reductions: Math.round((t.exonerations || 0) * 100) / 100, // la LODEOM est déjà comprise dans les exonérations employeur
        annual: { brut: annual(slip.brut), employer_cost: annual(t.employer_cost), net_before_tax: annual(t.net_before_tax) },
        cdd_end: contract === 'CDD' ? { precarite_pct: 10, note: "En fin de CDD : indemnité de précarité de 10 % du brut total (sauf exceptions) et indemnité de congés payés de 10 %, si les congés n'ont pas été pris." } : null,
        apprentice: contract === 'APPRENTISSAGE' ? { pct, min_brut: Math.round(smicMonth * pct) / 100, note: 'Minimum légal ; la convention collective peut prévoir plus.' } : null,
        smic_month: smicMonth, below_smic: contract !== 'APPRENTISSAGE' && slip.brut < smicMonth - 0.01,
        lines: slip.lines.filter((l) => l.employee || l.employer).map((l) => ({ label: l.label, employee: l.employee || 0, employer: l.employer || 0 })),
        warnings: slip.warnings.filter((w) => !/prélèvement à la source|taux neutre/i.test(w)), period,
      });
    } catch (err) { next(err); }
  });

  return { suggestedVars };
}

module.exports = { register };
