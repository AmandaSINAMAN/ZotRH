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
  // Informations personnelles et suivi (réservées au service RH)
  ['personal_phone', ['telephone personnel', 'telephone perso', 'tel perso', 'portable personnel', 'portable perso']],
  ['personal_email', ['e mail personnel', 'email personnel', 'mail personnel', 'mail perso', 'e mail perso']],
  ['address', ['adresse', 'adresse postale', 'adresse personnelle', 'domicile']],
  ['birth_date', ['date de naissance', 'naissance', 'ne le', 'nee le']],
  ['medical_visit_date', ['visite medicale', 'date visite medicale', 'medecine du travail', 'date de visite medicale', 'vip']],
  ['mutuelle', ['mutuelle', 'mutuelle entreprise']], ['classification', ['classification', 'coefficient', 'niveau conventionnel']],
  ['cadre', ['cadre', 'statut cadre']], ['pole', ['pole pedagogique', 'pedagogie hors pedagogie']],
  ['benefits', ['avantages', 'avantages en nature', 'bon essence', 'frais kilometriques']], ['image_rights', ['droit a l image', 'droit image']],
  ['nir', ['numero de securite sociale', 'n de securite sociale', 'securite sociale', 'nir', 'n ss', 'numero ss']],
];
const FIELD_LABEL = { job_title: 'Poste', department: 'Service', site_id: 'Site', contract_type: 'Contrat', start_date: "Date d'entrée", end_date: 'Date de fin',
  weekly_hours: 'Heures par semaine', base_salary_cents: 'Salaire brut', matricule: 'Matricule', phone_pro: 'Téléphone pro', email_pro: 'E-mail pro', cdd_reason: 'Motif du CDD',
  birth_date: 'Date de naissance', medical_visit_date: 'Visite médicale', mutuelle: 'Mutuelle', classification: 'Classification', cadre: 'Statut cadre', pole: 'Pôle',
  benefits: 'Avantages', image_rights: "Droit à l'image" };
/** Valeur lisible pour l'aperçu des changements. */
function show(k, v, sites = []) {
  if (v === null || v === undefined || v === '') return '—';
  if (/_date$/.test(k) && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split('-').reverse().join('/');
  if (k === 'base_salary_cents') return `${(v / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €`;
  if (k === 'weekly_hours') return `${String(v).replace('.', ',')} h`;
  if (k === 'site_id') return sites.find((s) => s.id === v)?.name || String(v);
  if (k === 'cadre') return v ? 'cadre' : 'non cadre';
  return String(v);
}
const TEMPLATE = ['Nom', 'Prénom', 'Poste', 'Service', 'Site', 'Contrat', "Date d'entrée", 'Date de fin', 'Heures par semaine', 'Salaire brut', 'Matricule', 'Téléphone pro', 'E-mail pro', 'Motif du CDD'];

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return cellText(v.result ?? v.text ?? (v.richText ? v.richText.map((t) => t.text).join('') : ''));
  return String(v).trim();
}
const MONTHS = { janvier: 1, fevrier: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12 };
function toDate(s) {
  s = String(s || '').trim();
  const t = norm(s).split(' ');
  if (t.length === 3 && MONTHS[t[1]] && /^\d{1,2}$/.test(t[0]) && /^\d{4}$/.test(t[2])) return `${t[2]}-${String(MONTHS[t[1]]).padStart(2, '0')}-${t[0].padStart(2, '0')}`;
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
      // Intitulé exact d'abord, puis intitulé qui commence par un nom connu (ex. « Date de fin de contrat »)
      for (const pass of [(h, n) => h === n, (h, n) => n.length > 3 && h.startsWith(`${n} `)]) {
        for (const [field, names] of COLS) {
          if (idx[field] !== undefined) continue;
          // Salaire : jamais une colonne de coût, de charges, d'annuel, d'horaire, de net ou de total
          const okCol = (h) => field !== 'base_salary' || !/annuel|an\b|charge|cout|net|horaire|heure|total|employeur|patronal|prime|aide|opco|smic/.test(h);
          const i = head.findIndex((h, k) => !Object.values(idx).includes(k) && okCol(h) && names.some((n) => pass(h, n)));
          if (i >= 0) idx[field] = i;
        }
      }
      if (idx.last_name === undefined && idx.full_name === undefined) throw bad('Colonne « Nom » introuvable');
      const emps = q.all('SELECT * FROM employees WHERE company_id = ?', req.user.company_id);
      const sites = q.all('SELECT id, name FROM sites WHERE company_id = ?', req.user.company_id);
      const find = (f, l) => emps.find((e) => norm(e.first_name) === norm(f) && norm(e.last_name) === norm(l));
      const out = [];
      for (const r of rows.slice(hi + 1)) {
        const get = (k) => (idx[k] !== undefined ? String(r[idx[k]] ?? '').trim() : '');
        let first = get('first_name'), last = get('last_name');
        if (!last && get('full_name')) ({ first_name: first, last_name: last } = require('../lib/noms').splitFull(get('full_name')));
        first = require('../lib/noms').capFirst(first);
        if (!last && !first) continue;
        const errors = [], warnings = [];
        if (!first) errors.push('prénom manquant');
        // Salarié déjà présent : reconnu par le matricule s'il est dans le fichier, sinon par le nom et le prénom.
        // Pour une mise à jour, seules les colonnes remplies comptent : rien n'est exigé, rien n'est remis par défaut.
        const existing = (get('matricule') && emps.find((e) => e.matricule && norm(e.matricule) === norm(get('matricule')))) || find(first, last);
        const start = toDate(get('start_date'));
        if (!start && (!existing || get('start_date'))) (existing ? warnings : errors).push(get('start_date') ? `date d'entrée « ${get('start_date')} » illisible${existing ? ' (ignorée)' : ''}` : "date d'entrée manquante");
        const contract = toContract(get('contract_type'));
        if (!contract && (!existing || get('contract_type'))) (existing ? warnings : errors).push(`contrat « ${get('contract_type')} » non reconnu (CDI, CDD, apprentissage, stage)${existing ? ' : ignoré' : ''}`);
        const rawEnd = get('end_date');
        let end = rawEnd ? toDate(rawEnd) : null;
        if (contract === 'CDI') end = null; // un CDI n'a pas de date de fin (« CDI », « - », « indéterminée »… sont ignorés)
        else if (rawEnd && !end) warnings.push(`date de fin « ${rawEnd} » illisible : à compléter dans la fiche`);
        else if (contract && !end) warnings.push('date de fin à compléter dans la fiche');
        const hm = /(\d+(?:[.,]\d+)?)/.exec(get('weekly_hours'));
        let hours = hm ? Number(hm[1].replace(',', '.')) : (existing ? null : 35);
        if (hours !== null && !(hours > 0 && hours <= 48)) { warnings.push(`heures « ${get('weekly_hours')} » non comprises : ${existing ? 'ignorées' : '35 h retenues'}`); hours = existing ? null : 35; }
        const salary = get('base_salary') ? Math.round(Number(get('base_salary').replace(/\s|€/g, '').replace(',', '.')) * 100) : null;
        if (get('base_salary') && !Number.isFinite(salary)) warnings.push('salaire illisible (ignoré)');
        let siteId = null;
        if (get('site')) { const s = sites.find((x) => norm(x.name).includes(norm(get('site')))); if (s) siteId = s.id; else warnings.push(`site « ${get('site')} » inconnu (à rattacher ensuite)`); }
        // Colonnes « Téléphone », « Téléphone / Mail » : on ne garde qu'un vrai numéro et une vraie adresse (« OK » est ignoré)
        const both = `${get('phone_pro')} ${get('email_pro')}`;
        const phone = (/(\+?\d[\d .-]{6,}\d)/.exec(both) || [])[1]?.trim() || null;
        const email = (/[^\s@;,/]+@[^\s@;,/]+\.[a-z]{2,}/i.exec(both) || [])[0] || '';
        if (get('email_pro') && !email && /@/.test(get('email_pro'))) warnings.push('e-mail pro invalide (ignoré)');
        // Informations complémentaires (dossier RH) et colonnes non reconnues : rien n'est perdu
        const personal = [get('personal_phone') && `Téléphone personnel : ${get('personal_phone')}`, get('personal_email') && `E-mail personnel : ${get('personal_email')}`,
          get('address') && `Adresse : ${get('address')}`].filter(Boolean).join('\n') || null;
        const med = get('medical_visit_date') ? toDate(get('medical_visit_date')) : null;
        if (get('medical_visit_date') && !med && !/^(oui|ok|fait|faite|x)$/i.test(get('medical_visit_date'))) warnings.push(`visite médicale « ${get('medical_visit_date')} » : date non comprise`);
        const mutTxt = norm(get('mutuelle'));
        const mutuelle = !mutTxt ? null : mutTxt.includes('dispens') ? 'dispense' : /adher|oui|affili|ok/.test(mutTxt) ? 'adherent' : null;
        const imgTxt = norm(get('image_rights'));
        const image = !imgTxt ? null : /refus|non/.test(imgTxt) ? 'refus' : /oui|ok|accord|signe/.test(imgTxt) ? 'ok' : 'a_discuter';
        const cadreTxt = norm(get('cadre'));
        const cadre = cadreTxt ? (/^(oui|cadre|x|1)/.test(cadreTxt) ? 1 : /non|etam|employe|agent/.test(cadreTxt) ? 0 : null) : null;
        if (get('nir')) warnings.push('n° de sécurité sociale non importé : à saisir dans « Identité pour la DSN » (enregistré chiffré)');
        const used = new Set(Object.values(idx));
        const extra = rows[hi].map((h, i) => (!used.has(i) && h && String(r[i] ?? '').trim() ? `${h} : ${String(r[i]).trim()}` : null)).filter(Boolean);
        const row = { extra, personal, first_name: existing?.first_name || first, last_name: existing?.last_name || last, existing_id: existing?.id || null, action: errors.length ? 'ignoré' : existing ? 'mis à jour' : 'créé', errors, warnings,
          data: { job_title: get('job_title') || null, department: get('department') || null, site_id: siteId, contract_type: contract, start_date: start, end_date: end,
            weekly_hours: hours, base_salary_cents: Number.isFinite(salary) ? salary : null, matricule: get('matricule') || null, phone_pro: phone,
            email_pro: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null, cdd_reason: get('cdd_reason') || null,
            birth_date: get('birth_date') ? toDate(get('birth_date')) : null, medical_visit_date: med, mutuelle, classification: get('classification') || null, cadre,
            pole: get('pole') || null, benefits: get('benefits') || null, image_rights: image } };
        // Ce qui change réellement sur la fiche existante (ancienne valeur → nouvelle)
        if (existing && !errors.length) {
          row.changes = [];
          for (const [k, v] of Object.entries(row.data)) {
            if (v === null || v === undefined || String(v) === String(existing[k] ?? '')) continue;
            row.changes.push({ field: k, label: FIELD_LABEL[k] || k, before: show(k, existing[k], sites), after: show(k, v, sites), value: v });
          }
          if (row.data.contract_type === 'CDI' && existing.end_date) row.changes.push({ field: 'end_date', label: 'Date de fin', before: show('end_date', existing.end_date), after: '(aucune : CDI)', value: null });
          if (personal && personal !== existing.personal_contact) row.changes.push({ field: 'personal_contact', label: 'Coordonnées personnelles', before: existing.personal_contact ? 'renseignées' : '—', after: 'mises à jour', value: personal });
          if (!row.changes.length) row.action = 'inchangé';
        }
        out.push(row);
      }
      if (!out.length) throw bad('Aucune ligne de salarié trouvée sous les titres');
      const token = require('node:crypto').randomBytes(12).toString('hex');
      plans.set(token, { company_id: req.user.company_id, rows: out, at: Date.now() });
      for (const [k, p] of plans) if (Date.now() - p.at > 30 * 60000) plans.delete(k);
      const LABEL = { personal_phone: 'Téléphone personnel', personal_email: 'E-mail personnel', address: 'Adresse', birth_date: 'Date de naissance', medical_visit_date: 'Visite médicale',
        mutuelle: 'Mutuelle', classification: 'Classification', cadre: 'Statut cadre', pole: 'Pôle', benefits: 'Avantages', image_rights: "Droit à l'image", nir: 'N° de sécurité sociale (non importé)',
        last_name: 'Nom', first_name: 'Prénom', full_name: 'Nom et prénom', job_title: 'Poste', department: 'Service', site: 'Site', contract_type: 'Contrat', start_date: "Date d'entrée",
        end_date: 'Date de fin', weekly_hours: 'Heures par semaine', base_salary: 'Salaire brut', matricule: 'Matricule', phone_pro: 'Téléphone pro', email_pro: 'E-mail pro', cdd_reason: 'Motif du CDD' };
      const used = new Set(Object.values(idx));
      const kept = out.reduce((a, x) => a + x.extra.length, 0);
      res.json({ token, kept_in_notes: kept, columns: Object.entries(idx).map(([f, i]) => ({ field: LABEL[f], header: rows[hi][i] })),
        ignored_columns: rows[hi].filter((h, i) => h && !used.has(i)), rows: out.map(({ data, ...x }) => ({ ...x, changes: (x.changes || []).map(({ value, ...c }) => c), job_title: data.job_title, contract_type: data.contract_type, start_date: data.start_date })),
        summary: { create: out.filter((x) => x.action === 'créé').length, update: out.filter((x) => x.action === 'mis à jour').length, unchanged: out.filter((x) => x.action === 'inchangé').length, skipped: out.filter((x) => x.action === 'ignoré').length } });
    } catch (err) { next(err); }
  });

  app.post('/api/employees/import/:token/apply', auth, role('admin'), (req, res) => {
    const p = plans.get(req.params.token);
    if (!p || p.company_id !== req.user.company_id) throw new HttpError(404, 'Aperçu expiré : rechargez le fichier');
    let created = 0, updated = 0;
    db.exec('BEGIN');
    try {
      for (const r of p.rows.filter((x) => x.action === 'créé' || x.action === 'mis à jour')) {
        const d = { ...r.data };
        if (r.personal) d.personal_contact = r.personal;
        let id = r.existing_id;
        if (r.existing_id) {
          // Seuls les champs qui changent sont modifiés ; la liste est gardée au journal
          const ch = r.changes || [];
          if (ch.length) q.run(`UPDATE employees SET ${ch.map((c) => `${c.field} = ?`).join(', ')} WHERE id = ? AND company_id = ?`, ...ch.map((c) => c.value), r.existing_id, req.user.company_id);
          if (ch.some((c) => c.field === 'base_salary_cents' && c.value != null)) q.run('UPDATE employees SET base_salary_src = ? WHERE id = ?', JSON.stringify({ how: 'excel', title: 'Import Excel' }), r.existing_id);
          audit(req, 'employee.import_update', { id: r.existing_id, fields: ch.map((c) => c.field) });
          updated++;
        } else {
          const x = q.run(`INSERT INTO employees (company_id, first_name, last_name, job_title, department, site_id, contract_type, cdd_reason, start_date, end_date, weekly_hours,
            base_salary_cents, matricule, phone_pro, email_pro, mutuelle, active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'a_traiter', 1)`,
          req.user.company_id, r.first_name, r.last_name, d.job_title, d.department, d.site_id, d.contract_type, d.cdd_reason, d.start_date, d.end_date, d.weekly_hours,
          d.base_salary_cents, d.matricule, d.phone_pro, d.email_pro);
          id = Number(x.lastInsertRowid);
          if (d.base_salary_cents != null) q.run('UPDATE employees SET base_salary_src = ? WHERE id = ?', JSON.stringify({ how: 'excel', title: 'Import Excel' }), id);
          const more = ['birth_date', 'medical_visit_date', 'mutuelle', 'classification', 'cadre', 'pole', 'benefits', 'image_rights', 'personal_contact'].filter((k) => d[k] !== null && d[k] !== undefined);
          if (more.length) q.run(`UPDATE employees SET ${more.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...more.map((k) => d[k]), id);
          created++;
        }
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    // Colonnes non reconnues : conservées dans une note du dossier de suivi (Suivi RH), sans doublon
    for (const r of p.rows.filter((x) => x.action !== 'ignoré' && x.extra.length)) {
      const e = q.get('SELECT id FROM employees WHERE company_id = ? AND lower(first_name) = lower(?) AND lower(last_name) = lower(?)', req.user.company_id, r.first_name, r.last_name);
      const details = r.extra.join('\n').slice(0, 4000);
      if (e && !q.get("SELECT 1 FROM employee_records WHERE employee_id = ? AND kind = 'note' AND details = ?", e.id, details)) {
        q.run("INSERT INTO employee_records (company_id, employee_id, kind, title, category, details, created_by) VALUES (?,?, 'note', 'Reprise de l''import Excel', 'import', ?, ?)",
          req.user.company_id, e.id, details, req.user.id);
      }
    }
    plans.delete(req.params.token);
    audit(req, 'employees.import', { created, updated });
    res.json({ created, updated });
  });
}

module.exports = { register, toDate, toContract };
