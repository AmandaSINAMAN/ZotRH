'use strict';
// Import des salariés depuis un tableau Excel (.xlsx) ou CSV : une ligne par personne.
// Aperçu d'abord (ce qui sera créé, mis à jour ou ignoré, et pourquoi), puis application.

const express = require('express');
const ExcelJS = require('exceljs');

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Colonnes reconnues (intitulés courants) → champ
const COLS = [
  ['last_name', ['nom', 'nom de famille', 'nom usuel']], ['first_name', ['prenom', 'prenoms']], ['full_name', ['nom prenom', 'nom et prenom', 'salarie', 'collaborateur']],
  ['job_title', ['poste', 'intitule de poste', 'fonction', 'emploi']], ['department', ['service', 'departement', 'pole']], ['site', ['site', 'etablissement', 'lieu de travail']],
  ['contract_type', ['contrat', 'type de contrat']], ['start_date', ['date d entree', 'date entree', 'entree', 'date d embauche', 'embauche']],
  ['end_date', ['date de fin', 'fin de contrat', 'fin']], ['weekly_hours', ['heures hebdomadaires', 'heures par semaine', 'heures semaine', 'heures', 'duree hebdomadaire']],
  ['base_salary', ['salaire brut', 'salaire de base', 'brut mensuel', 'salaire']], ['matricule', ['matricule', 'matricule de paie']],
  ['phone_pro', ['telephone pro', 'telephone professionnel', 'telephone', 'tel']], ['email_pro', ['e mail pro', 'email pro', 'mail pro', 'e mail professionnel', 'email', 'e mail']],
  ['cdd_reason', ['motif du cdd', 'motif cdd', 'motif']],
];
const TEMPLATE = ['Nom', 'Prénom', 'Poste', 'Service', 'Site', 'Contrat', "Date d'entrée", 'Date de fin', 'Heures par semaine', 'Salaire brut', 'Matricule', 'Téléphone pro', 'E-mail pro', 'Motif du CDD'];

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return cellText(v.result ?? v.text ?? (v.richText ? v.richText.map((t) => t.text).join('') : ''));
  return String(v).trim();
}
function toDate(s) {
  s = String(s || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(s);
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  if (/^\d{5}$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000).toISOString().slice(0, 10); // date Excel brute
  return null;
}
function toContract(s) {
  const n = norm(s);
  if (!n) return 'CDI';
  if (n.includes('appren') || n.includes('alternan') || n.includes('profession')) return 'APPRENTISSAGE';
  if (n.includes('stag')) return 'STAGE';
  if (n.includes('cdd') || n.includes('determinee')) return 'CDD';
  if (n.includes('cdi') || n.includes('indetermin')) return 'CDI';
  return null;
}

async function readRows(buf) {
  if (buf.subarray(0, 2).toString() === 'PK') {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
    const ws = wb.worksheets.find((w) => w.actualRowCount > 1) || wb.worksheets[0];
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (r) => rows.push(r.values.slice(1).map(cellText)));
    return rows;
  }
  const text = buf.toString('utf8').replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0] || '';
  const sep = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
  return text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(sep).map((c) => c.replace(/^"|"$/g, '').trim()));
}

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError } = ctx;
  const plans = new Map();

  app.get('/api/employees/import/template.csv', auth, role('admin'), (req, res) => {
    const ex = ['Hoarau', 'Léa', 'Chargée de recrutement', 'Recrutement', 'Nord', 'CDI', '06/01/2025', '', '35', '2100', '000020', '0692 00 00 01', 'lea.hoarau@entreprise.re', ''];
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="modele-import-salaries.csv"')
      .send('﻿' + [TEMPLATE.join(';'), ex.join(';')].join('\r\n') + '\r\n');
  });

  app.post('/api/employees/import', auth, role('admin'), express.raw({ type: () => true, limit: '5mb' }), async (req, res, next) => {
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier vide');
      let rows;
      try { rows = await readRows(buf); } catch { throw bad('Fichier illisible : enregistrez-le en .xlsx ou .csv'); }
      // Ligne de titres : la première qui contient « nom »
      const hi = rows.findIndex((r) => r.some((c) => ['nom', 'nom prenom', 'nom et prenom', 'salarie'].includes(norm(c))));
      if (hi < 0) throw bad('Ligne de titres introuvable : il faut au moins une colonne « Nom » (et « Prénom »)');
      const head = rows[hi].map(norm);
      const idx = {};
      for (const [field, names] of COLS) { const i = head.findIndex((h) => names.includes(h)); if (i >= 0) idx[field] = i; }
      if (idx.last_name === undefined && idx.full_name === undefined) throw bad('Colonne « Nom » introuvable');
      const emps = q.all('SELECT id, first_name, last_name FROM employees WHERE company_id = ?', req.user.company_id);
      const sites = q.all('SELECT id, name FROM sites WHERE company_id = ?', req.user.company_id);
      const find = (f, l) => emps.find((e) => norm(e.first_name) === norm(f) && norm(e.last_name) === norm(l));
      const out = [];
      for (const r of rows.slice(hi + 1)) {
        const get = (k) => (idx[k] !== undefined ? String(r[idx[k]] ?? '').trim() : '');
        let first = get('first_name'), last = get('last_name');
        if (!last && get('full_name')) { const parts = get('full_name').split(/\s+/); last = parts.shift(); first = parts.join(' '); }
        if (!last && !first) continue;
        const errors = [], warnings = [];
        if (!first) errors.push('prénom manquant');
        const start = toDate(get('start_date')); if (!start) errors.push("date d'entrée manquante ou illisible");
        const contract = toContract(get('contract_type')); if (!contract) errors.push(`contrat « ${get('contract_type')} » non reconnu (CDI, CDD, apprentissage, stage)`);
        const end = get('end_date') ? toDate(get('end_date')) : null;
        if (get('end_date') && !end) errors.push('date de fin illisible');
        if (contract && contract !== 'CDI' && !end) errors.push('date de fin obligatoire pour ce contrat');
        const hours = get('weekly_hours') ? Number(get('weekly_hours').replace(',', '.')) : 35;
        if (!(hours > 0 && hours <= 48)) errors.push('heures par semaine invalides');
        const salary = get('base_salary') ? Math.round(Number(get('base_salary').replace(/\s|€/g, '').replace(',', '.')) * 100) : null;
        if (get('base_salary') && !Number.isFinite(salary)) warnings.push('salaire illisible (ignoré)');
        let siteId = null;
        if (get('site')) { const s = sites.find((x) => norm(x.name).includes(norm(get('site')))); if (s) siteId = s.id; else warnings.push(`site « ${get('site')} » inconnu (à rattacher ensuite)`); }
        const email = get('email_pro'); if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) warnings.push('e-mail pro invalide (ignoré)');
        const existing = find(first, last);
        out.push({ first_name: first, last_name: last, existing_id: existing?.id || null, action: errors.length ? 'ignoré' : existing ? 'mis à jour' : 'créé', errors, warnings,
          data: { job_title: get('job_title') || null, department: get('department') || null, site_id: siteId, contract_type: contract, start_date: start, end_date: end,
            weekly_hours: hours, base_salary_cents: Number.isFinite(salary) ? salary : null, matricule: get('matricule') || null, phone_pro: get('phone_pro') || null,
            email_pro: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null, cdd_reason: get('cdd_reason') || null } });
      }
      if (!out.length) throw bad('Aucune ligne de salarié trouvée sous les titres');
      const token = require('node:crypto').randomBytes(12).toString('hex');
      plans.set(token, { company_id: req.user.company_id, rows: out, at: Date.now() });
      for (const [k, p] of plans) if (Date.now() - p.at > 30 * 60000) plans.delete(k);
      res.json({ token, columns: Object.keys(idx), rows: out.map(({ data, ...x }) => ({ ...x, job_title: data.job_title, contract_type: data.contract_type, start_date: data.start_date })),
        summary: { create: out.filter((x) => x.action === 'créé').length, update: out.filter((x) => x.action === 'mis à jour').length, skipped: out.filter((x) => x.action === 'ignoré').length } });
    } catch (err) { next(err); }
  });

  app.post('/api/employees/import/:token/apply', auth, role('admin'), (req, res) => {
    const p = plans.get(req.params.token);
    if (!p || p.company_id !== req.user.company_id) throw new HttpError(404, 'Aperçu expiré : rechargez le fichier');
    let created = 0, updated = 0;
    db.exec('BEGIN');
    try {
      for (const r of p.rows.filter((x) => x.action !== 'ignoré')) {
        const d = r.data;
        if (r.existing_id) {
          const keys = Object.keys(d).filter((k) => d[k] !== null && d[k] !== undefined);
          q.run(`UPDATE employees SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND company_id = ?`, ...keys.map((k) => d[k]), r.existing_id, req.user.company_id);
          updated++;
        } else {
          q.run(`INSERT INTO employees (company_id, first_name, last_name, job_title, department, site_id, contract_type, cdd_reason, start_date, end_date, weekly_hours,
            base_salary_cents, matricule, phone_pro, email_pro, mutuelle, active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'a_traiter', 1)`,
          req.user.company_id, r.first_name, r.last_name, d.job_title, d.department, d.site_id, d.contract_type, d.cdd_reason, d.start_date, d.end_date, d.weekly_hours,
          d.base_salary_cents, d.matricule, d.phone_pro, d.email_pro);
          created++;
        }
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    plans.delete(req.params.token);
    audit(req, 'employees.import', { created, updated });
    res.json({ created, updated });
  });
}

module.exports = { register, toDate, toContract };
