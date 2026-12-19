'use strict';
// Import en masse des dates de visite médicale et des dispenses de mutuelle.
// 1. La RH télécharge un modèle déjà rempli avec les salariés concernés (ceux de « Ce qu'il me reste à faire »).
// 2. Elle complète les dates et les dispenses dans Excel, puis charge le fichier.
// 3. ZotRH montre ligne par ligne ce qui change et les erreurs (numéro de ligne, raison), puis enregistre les lignes valides.

const express = require('express');
const ExcelJS = require('exceljs');
const crypto = require('node:crypto');
const R = require('../lib/reunion');
const { toDate } = require('./importsalaries');

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const fr = (d) => (d ? d.split('-').reverse().join('/') : '—');
const MUT_LABEL = { a_traiter: 'à traiter', adherent: 'adhérent', dispense: 'dispense' };
const HEAD = ['Matricule', 'Nom', 'Prénom', 'Date de visite médicale (JJ/MM/AAAA)', 'Mutuelle (adhérent ou dispense)', 'Justificatif de dispense reçu (oui ou non)', 'Reste à faire (pour information, non importé)'];

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return cellText(v.result ?? v.text ?? (v.richText ? v.richText.map((t) => t.text).join('') : ''));
  return String(v).trim();
}

/** Découpe une ligne CSV (guillemets « "" » compris). */
function splitCsv(line, sep) {
  const out = []; let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** Lignes du fichier (.xlsx ou .csv) avec leur numéro de ligne, pour des erreurs faciles à retrouver dans Excel. */
async function readLines(buf) {
  if (buf.subarray(0, 2).toString() === 'PK') {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
    const ws = wb.worksheets.find((w) => w.actualRowCount > 1) || wb.worksheets[0];
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (r) => rows.push({ line: r.number, cells: r.values.slice(1).map(cellText) }));
    return rows;
  }
  const text = buf.toString('utf8').replace(/^﻿/, '');
  const lines = text.split(/\r?\n/);
  const first = lines.find((l) => l.trim()) || '';
  const sep = (first.match(/;/g) || []).length >= (first.match(/,/g) || []).length ? ';' : ',';
  return lines.map((l, i) => ({ line: i + 1, cells: splitCsv(l, sep) })).filter((r) => r.cells.some((c) => c));
}

/** Colonne → champ, d'après l'intitulé (modèle ZotRH ou tableau maison). */
function mapColumns(head) {
  const idx = {};
  head.forEach((raw, i) => {
    const h = norm(raw);
    if (!h || /^reste a faire/.test(h)) return;
    let f = null;
    if (/^matricule/.test(h)) f = 'matricule';
    else if (/^(nom prenom|nom et prenom|prenom nom|salarie|collaborateur)/.test(h)) f = 'full_name';
    else if (/^prenom/.test(h)) f = 'first_name';
    else if (h === 'nom' || /^nom (de famille|usuel)/.test(h)) f = 'last_name';
    else if (/justificatif|attestation de dispense|preuve/.test(h)) f = 'proof';
    else if (/visite|medecine du travail|^vip\b|^date vip/.test(h)) f = 'medical';
    else if (/^mutuelle|^dispense/.test(h)) f = 'mutuelle';
    if (f && idx[f] === undefined) idx[f] = i;
  });
  return idx;
}

function parseMutuelle(s) {
  const n = norm(s);
  if (!n) return { value: null };
  if (/^(dispens|refus|renonc|non adher|exoner)/.test(n) || n === 'non') return { value: 'dispense' };
  if (/^(adher|affili|oui|inscrit|souscri)/.test(n)) return { value: 'adherent' };
  if (/^a traiter/.test(n)) return { value: null };
  return { error: `mutuelle « ${s} » non comprise : écrivez « adhérent » ou « dispense »` };
}
function parseProof(s) {
  const n = norm(s);
  if (!n) return { value: null };
  if (/^(oui|o|x|ok|1|recu|recue|fait|vrai|yes)$/.test(n)) return { value: 1 };
  if (/^(non|n|0|manquant|absent|faux|no)$/.test(n)) return { value: 0 };
  return { error: `justificatif de dispense « ${s} » non compris : écrivez « oui » ou « non »` };
}
const realDate = (d) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return false; const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; };

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock } = ctx;
  const plans = new Map();
  const today = () => R.localDate(clock());
  const enPoste = (cid) => q.all("SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0 AND (exit_date IS NULL OR exit_date >= date('now')) ORDER BY last_name, first_name", cid);
  // Mêmes règles que « Ce qu'il me reste à faire » : pas de visite ni de mutuelle à suivre pour un stagiaire
  const todo = (e) => {
    if (e.contract_type === 'STAGE') return [];
    const t = [];
    if (!e.medical_visit_date) t.push('visite médicale');
    if (e.mutuelle === 'a_traiter') t.push('choix de mutuelle');
    if (e.mutuelle === 'dispense' && !e.mutuelle_proof) t.push('justificatif de dispense');
    return t;
  };

  // Modèle déjà rempli : un salarié par ligne, valeurs actuelles, et ce qui manque
  app.get('/api/suivi/visites-dispenses/modele.csv', auth, role('admin'), (req, res) => {
    const all = req.query.tous === '1';
    const list = enPoste(req.user.company_id).filter((e) => all || todo(e).length);
    const cell = (v) => { const s = String(v ?? ''); return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [HEAD.join(';'), ...list.map((e) => [e.matricule || '', e.last_name, e.first_name, e.medical_visit_date ? fr(e.medical_visit_date) : '',
      e.mutuelle === 'a_traiter' ? '' : MUT_LABEL[e.mutuelle], e.mutuelle === 'dispense' ? (e.mutuelle_proof ? 'oui' : 'non') : '',
      todo(e).join(', ') || (e.contract_type === 'STAGE' ? 'stagiaire : rien à suivre' : 'complet')].map(cell).join(';'))];
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="visites-et-dispenses-${today()}.csv"`)
      .send('﻿' + lines.join('\r\n') + '\r\n');
  });

  // Aperçu : rien n'est enregistré
  app.post('/api/suivi/visites-dispenses/import', auth, role('admin'), express.raw({ type: () => true, limit: '5mb' }), async (req, res, next) => {
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier vide');
      let rows;
      try { rows = await readLines(buf); } catch { throw bad('Fichier illisible : enregistrez-le en .xlsx ou en .csv'); }
      const hi = rows.findIndex((r) => { const m = mapColumns(r.cells); return (m.last_name !== undefined || m.full_name !== undefined || m.matricule !== undefined) && (m.medical !== undefined || m.mutuelle !== undefined || m.proof !== undefined); });
      if (hi < 0) throw bad('Ligne de titres introuvable : il faut une colonne « Nom » (ou « Matricule ») et au moins une colonne « Date de visite médicale », « Mutuelle » ou « Justificatif de dispense ». Partez du modèle à télécharger.');
      const idx = mapColumns(rows[hi].cells);
      const emps = q.all('SELECT * FROM employees WHERE company_id = ?', req.user.company_id);
      const active = (list) => { const a = list.filter((e) => e.active); return a.length ? a : list; };
      const byName = (first, last, full) => active(emps.filter((e) => {
        if (full) { const f = norm(full); return f === norm(`${e.last_name} ${e.first_name}`) || f === norm(`${e.first_name} ${e.last_name}`); }
        return norm(e.last_name) === norm(last) && (!first || norm(e.first_name) === norm(first));
      }));
      const now = today();
      const seen = new Map();
      const out = [];
      for (const { line, cells } of rows.slice(hi + 1)) {
        const get = (k) => (idx[k] !== undefined ? String(cells[idx[k]] ?? '').trim() : '');
        const label = get('full_name') || [get('last_name'), get('first_name')].filter(Boolean).join(' ') || (get('matricule') ? `matricule ${get('matricule')}` : '');
        const raw = { medical: get('medical'), mutuelle: get('mutuelle'), proof: get('proof') };
        if (!label && !raw.medical && !raw.mutuelle && !raw.proof) continue;
        const row = { line, employee: label || '—', employee_id: null, errors: [], warnings: [], changes: [] };
        out.push(row);
        // 1. Le salarié : matricule d'abord, sinon nom et prénom
        let e = null;
        if (get('matricule')) e = emps.find((x) => x.matricule && norm(x.matricule) === norm(get('matricule'))) || null;
        if (!e) {
          const m = label && !(get('matricule') && !get('last_name') && !get('full_name')) ? byName(get('first_name'), get('last_name'), get('full_name')) : [];
          if (m.length === 1) { e = m[0]; if (get('matricule')) row.warnings.push(`matricule « ${get('matricule')} » inconnu : salarié reconnu par son nom`); } else if (m.length > 1) row.errors.push(`${m.length} salariés portent ce nom : ajoutez le matricule pour choisir le bon`);
          else row.errors.push(get('matricule') ? `matricule « ${get('matricule')} » introuvable dans ZotRH` : 'salarié introuvable dans ZotRH : vérifiez l\'orthographe du nom et du prénom, ou ajoutez le matricule');
        }
        if (e) {
          row.employee = `${e.first_name} ${e.last_name}`; row.employee_id = e.id;
          if (seen.has(e.id)) row.errors.push(`salarié déjà présent ligne ${seen.get(e.id)} : gardez une seule ligne par salarié`);
          else seen.set(e.id, line);
          if (!e.active) row.warnings.push('salarié sorti des effectifs');
        }
        if (!raw.medical && !raw.mutuelle && !raw.proof) { row.action = row.errors.length ? 'erreur' : 'vide'; continue; }
        // 2. Les valeurs
        const data = {};
        if (raw.medical) {
          const d = toDate(raw.medical);
          if (!d || !realDate(d)) row.errors.push(`date de visite « ${raw.medical} » illisible : écrivez-la au format JJ/MM/AAAA (ex. 14/03/2025)`);
          else if (d > now) row.errors.push(`date de visite du ${fr(d)} dans le futur : indiquez la date de la visite passée (une visite à venir n'est pas encore faite)`);
          else if (d < '1980-01-01') row.errors.push(`date de visite du ${fr(d)} improbable : vérifiez l'année`);
          else data.medical_visit_date = d;
        }
        const mut = parseMutuelle(raw.mutuelle);
        if (mut.error) row.errors.push(mut.error); else if (mut.value) data.mutuelle = mut.value;
        const pr = parseProof(raw.proof);
        if (pr.error) row.errors.push(pr.error);
        else if (pr.value !== null && e) {
          const finalMut = data.mutuelle || e.mutuelle;
          if (pr.value === 1 && finalMut !== 'dispense') row.errors.push(`justificatif de dispense « oui » mais le salarié n'est pas en dispense (${MUT_LABEL[finalMut]}) : écrivez « dispense » dans la colonne Mutuelle`);
          else if (finalMut === 'dispense') data.mutuelle_proof = pr.value;
        }
        if (row.errors.length) { row.action = 'erreur'; continue; }
        // 3. Ce qui change réellement (ancienne valeur → nouvelle)
        if (data.medical_visit_date && data.medical_visit_date !== e.medical_visit_date) {
          row.changes.push({ field: 'medical_visit_date', label: 'Visite médicale', before: fr(e.medical_visit_date), after: fr(data.medical_visit_date), value: data.medical_visit_date });
          if (e.medical_visit_date) row.warnings.push(`remplace la date déjà saisie (${fr(e.medical_visit_date)})`);
        }
        if (data.mutuelle && data.mutuelle !== e.mutuelle) row.changes.push({ field: 'mutuelle', label: 'Mutuelle', before: MUT_LABEL[e.mutuelle], after: MUT_LABEL[data.mutuelle], value: data.mutuelle });
        if (data.mutuelle_proof !== undefined && data.mutuelle_proof !== (e.mutuelle_proof ? 1 : 0)) row.changes.push({ field: 'mutuelle_proof', label: 'Justificatif de dispense', before: e.mutuelle_proof ? 'reçu' : 'manquant', after: data.mutuelle_proof ? 'reçu' : 'manquant', value: data.mutuelle_proof });
        if (data.mutuelle === 'dispense' && data.mutuelle_proof === undefined && !e.mutuelle_proof) row.warnings.push('dispense sans justificatif : elle restera dans « Justificatif de dispense » à traiter');
        row.action = row.changes.length ? 'à mettre à jour' : 'inchangé';
      }
      if (!out.length) throw bad('Aucune ligne de salarié sous les titres');
      const token = crypto.randomBytes(12).toString('hex');
      for (const [k, p] of plans) if (Date.now() - p.at > 30 * 60000) plans.delete(k);
      plans.set(token, { company_id: req.user.company_id, user_id: req.user.id, at: Date.now(), rows: out.filter((r) => r.action === 'à mettre à jour') });
      const LABELS = { matricule: 'Matricule', last_name: 'Nom', first_name: 'Prénom', full_name: 'Nom et prénom', medical: 'Date de visite médicale', mutuelle: 'Mutuelle', proof: 'Justificatif de dispense' };
      const count = (a) => out.filter((r) => r.action === a).length;
      res.json({ token, columns: Object.entries(idx).map(([f, i]) => ({ field: LABELS[f], header: rows[hi].cells[i] })),
        rows: out.map((r) => ({ ...r, changes: r.changes.map(({ value, ...c }) => c) })),
        summary: { update: count('à mettre à jour'), unchanged: count('inchangé'), errors: count('erreur'), empty: count('vide') } });
    } catch (err) { next(err); }
  });

  // Enregistrement des lignes valides de l'aperçu (les lignes en erreur sont laissées de côté)
  app.post('/api/suivi/visites-dispenses/import/:token/apply', auth, role('admin'), (req, res) => {
    const p = plans.get(req.params.token);
    if (!p || p.company_id !== req.user.company_id) throw new HttpError(404, 'Aperçu expiré : rechargez le fichier');
    const FIELDS = new Set(['medical_visit_date', 'mutuelle', 'mutuelle_proof']);
    const done = { employees: 0, medical: 0, dispenses: 0, proofs: 0 };
    db.exec('BEGIN');
    try {
      for (const r of p.rows) {
        const ch = r.changes.filter((c) => FIELDS.has(c.field));
        if (!ch.length) continue;
        const x = q.run(`UPDATE employees SET ${ch.map((c) => `${c.field} = ?`).join(', ')} WHERE id = ? AND company_id = ?`, ...ch.map((c) => c.value), r.employee_id, req.user.company_id);
        if (!x.changes) continue;
        done.employees++;
        for (const c of ch) {
          if (c.field === 'medical_visit_date') done.medical++;
          if (c.field === 'mutuelle' && c.value === 'dispense') done.dispenses++;
          if (c.field === 'mutuelle_proof' && c.value) done.proofs++;
        }
        audit(req, 'employee.suivi_import', { id: r.employee_id, fields: ch.map((c) => c.field) });
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    plans.delete(req.params.token);
    res.json(done);
  });
}

module.exports = { register, mapColumns, parseMutuelle, parseProof };
