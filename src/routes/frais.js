'use strict';
// Notes de frais : le salarié déclare sa dépense avec la photo du justificatif, le service RH (ou son responsable)
// valide ou refuse ; une note validée part sur le bulletin du mois (remboursement non soumis, ajouté au net).

const express = require('express');
const R = require('../lib/reunion');

const CATEGORIES = {
  repas: 'Repas (déplacement professionnel)', transport: 'Transport (taxi, bus, avion, parking, péage)', km: 'Kilomètres avec mon véhicule',
  hebergement: 'Hébergement', fournitures: 'Fournitures et petit matériel', telephone: 'Téléphone, internet', formation: 'Formation, documentation', autre: 'Autre',
};
const STATUS = { pending: 'En attente', approved: 'Validée', refused: 'Refusée' };
const DOC_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument, readDocument, push } = ctx;
  const today = () => R.localDate(clock());
  const company = (id) => q.get('SELECT * FROM companies WHERE id = ?', id);
  const staff = (req) => ['admin', 'manager'].includes(req.user.role);

  /** Le responsable ne voit que les notes de son équipe (salariés dont il est le responsable). */
  function canManage(req, empId) {
    if (req.user.role === 'admin') return true;
    if (req.user.role !== 'manager') return false;
    return Boolean(q.get('SELECT 1 FROM employees WHERE id = ? AND manager_id = ?', empId, req.user.employee_id));
  }
  function load(req, id) {
    const x = q.get('SELECT * FROM expense_claims WHERE id = ? AND company_id = ?', Number(id), req.user.company_id);
    if (!x || (x.employee_id !== req.user.employee_id && !canManage(req, x.employee_id))) throw new HttpError(404, 'Note de frais introuvable');
    return x;
  }

  /** Mois de paie où la note est remboursée : la période en cours, ou la suivante si les variables sont déjà transmises. */
  function payPeriod(c) {
    const t = today(), [y, m, d] = t.split('-').map(Number);
    const end = c.period_end_day || 31;
    let p = d <= end ? `${y}-${String(m).padStart(2, '0')}` : new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
    const st = q.get('SELECT status FROM var_periods WHERE company_id = ? AND period = ?', c.id, p);
    if (st && ['sent', 'received'].includes(st.status)) { const [py, pm] = p.split('-').map(Number); p = new Date(Date.UTC(py, pm, 1)).toISOString().slice(0, 7); }
    return p;
  }

  const out = (x, c) => ({ ...x, amount: x.amount_cents != null ? x.amount_cents / 100 : x.km != null && c.km_rate ? Math.round(x.km * Number(c.km_rate) * 100) / 100 : null,
    category_label: CATEGORIES[x.category] || x.category, status_label: STATUS[x.status] });

  app.get('/api/frais', auth, (req, res) => {
    const c = company(req.user.company_id);
    const all = staff(req) && req.query.scope !== 'mine';
    let rows;
    if (all) {
      rows = q.all(`SELECT x.*, e.first_name, e.last_name, e.manager_id FROM expense_claims x JOIN employees e ON e.id = x.employee_id
        WHERE x.company_id = ? AND (x.status = 'pending' OR x.date >= ?) ORDER BY CASE x.status WHEN 'pending' THEN 0 ELSE 1 END, x.date DESC LIMIT 500`, c.id, R.addDays(today(), -180))
        .filter((x) => req.user.role === 'admin' || x.manager_id === req.user.employee_id);
    } else {
      rows = req.user.employee_id ? q.all('SELECT * FROM expense_claims WHERE employee_id = ? ORDER BY date DESC LIMIT 200', req.user.employee_id) : [];
    }
    res.json({ claims: rows.map((x) => out(x, c)), categories: CATEGORIES, km_rate: c.km_rate || null });
  });

  app.post('/api/frais', auth, (req, res) => {
    const b = req.body || {};
    if (!req.user.employee_id) throw bad('Compte sans fiche salarié');
    const e = ownEmployee(req, req.user.employee_id);
    if (!CATEGORIES[b.category]) throw bad('Catégorie inconnue');
    if (!isDate(b.date) || b.date > today()) throw bad('Date de la dépense invalide');
    if (b.date < R.addDays(today(), -365 * 3)) throw bad('Dépense de plus de 3 ans');
    const label = String(b.label || '').trim().slice(0, 150);
    if (!label) throw bad('Décrivez la dépense (objet, lieu, client…)');
    let amount = null, km = null;
    if (b.category === 'km') {
      km = Number(String(b.km ?? '').replace(',', '.'));
      if (!(km > 0 && km <= 5000)) throw bad('Nombre de kilomètres invalide');
    } else {
      const a = Number(String(b.amount ?? '').replace(',', '.').replace(/\s/g, ''));
      if (!(a > 0 && a <= 10000)) throw bad('Montant invalide');
      amount = Math.round(a * 100);
    }
    const r = q.run('INSERT INTO expense_claims (company_id, employee_id, date, category, label, amount_cents, km, comment) VALUES (?,?,?,?,?,?,?,?)',
      req.user.company_id, e.id, b.date, b.category, label, amount, km, b.comment ? String(b.comment).slice(0, 300) : null);
    audit(req, 'frais.create', { id: Number(r.lastInsertRowid), category: b.category });
    push?.toRh(req.user.company_id, e.id, { title: 'Note de frais à valider', body: `${e.first_name} ${e.last_name} : ${label}`.slice(0, 160), url: '/#/frais', tag: 'frais' });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });

  /** Justificatif (photo ou PDF) : rangé dans le coffre-fort du salarié, dossier « Notes de frais ». */
  app.post('/api/frais/:id/justificatif', auth, express.raw({ type: DOC_TYPES, limit: '10mb' }), (req, res) => {
    const x = load(req, req.params.id);
    if (x.employee_id !== req.user.employee_id && req.user.role !== 'admin') throw new HttpError(403, 'Accès refusé');
    if (x.status !== 'pending') throw bad('Note déjà traitée');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Fichier manquant (PDF, PNG ou JPEG)');
    const id = storeDocument(req, x.employee_id, 'frais', x.date.slice(0, 7), `Justificatif de frais du ${x.date.split('-').reverse().join('/')} - ${x.label}`.slice(0, 180), req.body);
    q.run("UPDATE documents SET folder = 'Notes de frais' WHERE id = ?", id);
    q.run('UPDATE expense_claims SET document_id = ? WHERE id = ?', id, x.id);
    res.status(201).json({ document_id: id });
  });

  /** Justificatif d'une note : son auteur, le service RH, ou le responsable qui la valide. */
  app.get('/api/frais/:id/justificatif', auth, (req, res) => {
    const x = load(req, req.params.id);
    const d = x.document_id && q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', x.document_id, req.user.company_id);
    if (!d) throw new HttpError(404, 'Pas de justificatif');
    const f = readDocument(d);
    audit(req, 'frais.justificatif', { id: x.id });
    res.set('Content-Type', f.mime).set('Cache-Control', 'no-store').set('Content-Disposition', `inline; filename="justificatif-${x.id}.${f.ext}"`).send(f.bytes);
  });

  app.delete('/api/frais/:id', auth, (req, res) => {
    const x = load(req, req.params.id);
    if (x.employee_id !== req.user.employee_id || x.status !== 'pending') throw bad('Seule une note en attente peut être retirée par son auteur');
    q.run('DELETE FROM expense_claims WHERE id = ?', x.id);
    res.json({ ok: true });
  });

  /** Validation : la note part dans la préparation de la paie (frais ou kilomètres). Refus : motif obligatoire. */
  app.post('/api/frais/:id/decide', auth, role('admin', 'manager'), (req, res) => {
    const x = load(req, req.params.id), b = req.body || {};
    if (!canManage(req, x.employee_id)) throw new HttpError(403, 'Accès réservé');
    if (x.employee_id === req.user.employee_id && req.user.role !== 'admin') throw bad('Vous ne pouvez pas valider votre propre note');
    const c = company(req.user.company_id);
    if (b.status === 'approved') {
      if (x.status === 'approved') throw bad('Note déjà validée');
      if (!x.document_id && x.category !== 'km') throw bad('Justificatif manquant : demandez-le au salarié avant de valider');
      if (x.category === 'km' && !c.km_rate) throw bad('Renseignez le tarif au kilomètre dans les paramètres de paie');
      const period = payPeriod(c);
      const vi = q.run('INSERT INTO var_items (company_id, employee_id, period, kind, label, value, comment, created_by) VALUES (?,?,?,?,?,?,?,?)',
        c.id, x.employee_id, period, x.category === 'km' ? 'km' : 'frais', `Note de frais : ${x.label}`.slice(0, 120),
        x.category === 'km' ? x.km : x.amount_cents / 100, `Dépense du ${x.date.split('-').reverse().join('/')}`, req.user.id);
      q.run("UPDATE expense_claims SET status = 'approved', decided_by = ?, decided_at = datetime('now'), period = ?, var_item_id = ?, comment = COALESCE(?, comment) WHERE id = ?",
        req.user.id, period, Number(vi.lastInsertRowid), b.comment || null, x.id);
      audit(req, 'frais.approve', { id: x.id, period });
      push?.toEmployee(x.employee_id, { title: 'Note de frais validée', body: `${x.label} : remboursée avec votre salaire`.slice(0, 160), url: '/#/frais', tag: `frais-${x.id}` });
      return res.json({ ok: true, period });
    }
    if (b.status === 'refused') {
      const why = String(b.comment || '').trim();
      if (!why) throw bad('Indiquez le motif du refus');
      if (x.var_item_id) {
        const st = q.get('SELECT status FROM var_periods WHERE company_id = ? AND period = ?', c.id, x.period);
        if (st && ['sent', 'received'].includes(st.status)) throw bad('Note déjà transmise pour la paie : corrigez sur le bulletin suivant');
        q.run('DELETE FROM var_items WHERE id = ?', x.var_item_id);
      }
      q.run("UPDATE expense_claims SET status = 'refused', decided_by = ?, decided_at = datetime('now'), comment = ?, period = NULL, var_item_id = NULL WHERE id = ?", req.user.id, why.slice(0, 300), x.id);
      audit(req, 'frais.refuse', { id: x.id });
      push?.toEmployee(x.employee_id, { title: 'Note de frais refusée', body: x.label.slice(0, 160), url: '/#/frais', tag: `frais-${x.id}` });
      return res.json({ ok: true });
    }
    throw bad('Décision inconnue');
  });

  return { pendingCount: (companyId) => q.get("SELECT COUNT(*) AS n FROM expense_claims WHERE company_id = ? AND status = 'pending'", companyId).n };
}

module.exports = { register, CATEGORIES };
