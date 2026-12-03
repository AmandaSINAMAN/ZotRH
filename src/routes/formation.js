'use strict';
// Plan de développement des compétences : actions de formation de l'année, participants, coûts, financements,
// besoins détectés (recyclages SST à prévoir, souhaits exprimés en entretien, salariés sans formation depuis 2 ans).
// Une action réalisée s'inscrit dans le Suivi RH de chaque participant (et donc dans Qualiopi, indicateurs 21-22).

const R = require('../lib/reunion');
const { decrypt } = require('../lib/secret');

const NATURES = { obligatoire: 'Obligatoire (sécurité, adaptation au poste)', developpement: 'Développement des compétences' };
const MODALITES = { presentiel: 'Présentiel', distanciel: 'À distance', mixte: 'Mixte', afest: 'En situation de travail (AFEST)' };
const FINANCEMENTS = { plan: 'Budget de l\'entreprise', opco: 'OPCO', cpf: 'Compte personnel de formation', fne: 'FNE-Formation / aide publique', autre: 'Autre' };
const STATUTS = { a_planifier: 'À planifier', inscrit: 'Inscriptions faites', realise: 'Réalisée', annule: 'Annulée' };
const str = (s, n) => String(s ?? '').trim().slice(0, n);
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock, insertRecord, trainings } = ctx;
  const today = () => R.localDate(clock());
  db.exec(`CREATE TABLE IF NOT EXISTS training_plan (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, year INTEGER NOT NULL,
      title TEXT NOT NULL, organisme TEXT, category TEXT, nature TEXT, modality TEXT, start_date TEXT, end_date TEXT, hours REAL, cost_cents INTEGER, funding TEXT,
      status TEXT NOT NULL DEFAULT 'a_planifier', notes TEXT, done_date TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS training_participants (plan_id INTEGER NOT NULL REFERENCES training_plan(id) ON DELETE CASCADE, employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      present INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (plan_id, employee_id));`);

  const actionOf = (req) => { const a = q.get('SELECT * FROM training_plan WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id); if (!a) throw new HttpError(404, 'Action introuvable'); return a; };
  function clean(b, cur = {}) {
    const title = str(b.title ?? cur.title, 150); if (!title) throw bad('Intitulé de la formation obligatoire');
    const pick = (k, dict, def) => { const v = b[k] ?? cur[k] ?? def; if (v && !dict[v]) throw bad(`Valeur inconnue : ${k}`); return v || null; };
    const sd = b.start_date ?? cur.start_date, ed = b.end_date ?? cur.end_date;
    if (sd && !isDate(sd)) throw bad('Date de début invalide'); if (ed && !isDate(ed)) throw bad('Date de fin invalide');
    if (sd && ed && ed < sd) throw bad('La fin est avant le début');
    const cost = b.cost === undefined ? cur.cost_cents ?? null : (b.cost === '' || b.cost == null ? null : Math.round(Number(String(b.cost).replace(',', '.')) * 100));
    if (cost != null && !(cost >= 0 && cost < 1e9)) throw bad('Coût invalide');
    return { title, organisme: str(b.organisme ?? cur.organisme, 150) || null, category: pick('category', trainings, 'autre'), nature: pick('nature', NATURES, 'developpement'),
      modality: pick('modality', MODALITES, 'presentiel'), start_date: sd || null, end_date: ed || null, hours: b.hours === undefined ? cur.hours ?? null : (Number(String(b.hours).replace(',', '.')) || null),
      cost_cents: cost, funding: pick('funding', FINANCEMENTS, 'plan'), status: pick('status', STATUTS, 'a_planifier'), notes: str(b.notes ?? cur.notes, 1500) || null };
  }
  const setParticipants = (planId, companyId, ids) => {
    if (!Array.isArray(ids)) return;
    q.run('DELETE FROM training_participants WHERE plan_id = ?', planId);
    for (const id of [...new Set(ids.map(Number))]) if (q.get('SELECT 1 FROM employees WHERE id = ? AND company_id = ?', id, companyId)) q.run('INSERT INTO training_participants (plan_id, employee_id) VALUES (?,?)', planId, id);
  };

  /** Besoins détectés à partir du dossier des salariés. */
  function besoins(companyId) {
    const t = today(), soon = R.addDays(t, 90), two = R.addDays(t, -730), out = [];
    const emps = q.all('SELECT id, first_name, last_name, job_title FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0', companyId);
    const planned = new Set(q.all(`SELECT p.employee_id, a.category FROM training_participants p JOIN training_plan a ON a.id = p.plan_id WHERE a.company_id = ? AND a.status IN ('a_planifier','inscrit')`, companyId).map((x) => `${x.employee_id}|${x.category}`));
    for (const e of emps) {
      const name = `${e.first_name} ${e.last_name}`;
      const recs = q.all("SELECT category, title, date, due_date FROM employee_records WHERE employee_id = ? AND kind = 'training' ORDER BY date", e.id);
      // Recyclage SST (validité 24 mois)
      const sst = recs.filter((r) => ['sst', 'mac_sst'].includes(r.category) && r.date).pop();
      if (sst) {
        const due = sst.due_date || R.addDays(sst.date, 730);
        if (due <= soon && !planned.has(`${e.id}|mac_sst`)) out.push({ employee_id: e.id, name, reason: due < t ? `SST expiré le ${due.split('-').reverse().join('/')}` : `SST à recycler avant le ${due.split('-').reverse().join('/')}`, title: 'MAC SST (maintien et actualisation des compétences)', category: 'mac_sst', nature: 'obligatoire', priority: due < t ? 1 : 2 });
      }
      // Aucune formation depuis 2 ans (risque pour l'état des lieux à 6 ans)
      if (!recs.some((r) => r.date && r.date >= two)) out.push({ employee_id: e.id, name, reason: 'Aucune formation enregistrée depuis 2 ans', title: '', category: 'metier', nature: 'developpement', priority: 3 });
    }
    // Souhaits exprimés dans les préparations d'entretien transmises (12 derniers mois)
    try {
      for (const p of q.all("SELECT p.employee_id, p.answers_enc, p.shared_at, e.first_name, e.last_name FROM interview_preps p JOIN employees e ON e.id = p.employee_id WHERE p.company_id = ? AND p.shared_at >= ? AND e.active = 1", companyId, R.addDays(t, -365))) {
        let a = {}; try { a = JSON.parse(decrypt(p.answers_enc)); } catch { a = {}; }
        const wish = String(a.formations || a.besoins || '').trim();
        if (wish) out.push({ employee_id: p.employee_id, name: `${p.first_name} ${String(p.last_name).toUpperCase()}`, reason: `Souhait exprimé en entretien : « ${wish.slice(0, 160)} »`, title: wish.slice(0, 120), category: 'metier', nature: 'developpement', priority: 2 });
      }
    } catch { /* module des entretiens absent */ }
    return out.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name, 'fr'));
  }

  app.get('/api/formation', auth, role('admin'), (req, res) => {
    const year = Number(req.query.year) || Number(today().slice(0, 4));
    const actions = q.all('SELECT * FROM training_plan WHERE company_id = ? AND year = ? ORDER BY COALESCE(start_date, \'9999\'), id', req.user.company_id, year).map((a) => ({
      ...a, participants: q.all('SELECT p.employee_id, p.present, e.first_name, e.last_name FROM training_participants p JOIN employees e ON e.id = p.employee_id WHERE p.plan_id = ? ORDER BY e.last_name', a.id) }));
    const live = actions.filter((a) => a.status !== 'annule');
    const sum = (list, f) => list.reduce((s, a) => s + (f(a) || 0), 0);
    const c = q.get('SELECT idcc FROM companies WHERE id = ?', req.user.company_id);
    res.json({ year, actions, besoins: besoins(req.user.company_id),
      totals: { actions: live.length, realisees: live.filter((a) => a.status === 'realise').length, cout_prevu: sum(live, (a) => a.cost_cents), cout_realise: sum(live.filter((a) => a.status === 'realise'), (a) => a.cost_cents),
        heures: sum(live, (a) => (a.hours || 0) * a.participants.length), stagiaires: new Set(live.flatMap((a) => a.participants.map((p) => p.employee_id))).size,
        effectif: q.get('SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0', req.user.company_id).n },
      dicts: { natures: NATURES, modalites: MODALITES, financements: FINANCEMENTS, statuts: STATUTS, categories: Object.fromEntries(Object.entries(trainings).map(([k, v]) => [k, v.label])) },
      opco_hint: String(c?.idcc) === '1516' ? 'Organismes de formation (IDCC 1516) : votre opérateur de compétences est en principe AKTO (à vérifier sur votre adhésion).' : null,
      employees: q.all('SELECT id, first_name, last_name FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0 ORDER BY last_name', req.user.company_id) });
  });
  app.post('/api/formation', auth, role('admin'), (req, res) => {
    const b = req.body || {}, a = clean(b);
    const year = Number(b.year) || Number((a.start_date || today()).slice(0, 4));
    const r = q.run(`INSERT INTO training_plan (company_id, year, title, organisme, category, nature, modality, start_date, end_date, hours, cost_cents, funding, status, notes, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, req.user.company_id, year, a.title, a.organisme, a.category, a.nature, a.modality, a.start_date, a.end_date, a.hours, a.cost_cents, a.funding, a.status === 'realise' ? 'inscrit' : a.status, a.notes, req.user.id);
    setParticipants(Number(r.lastInsertRowid), req.user.company_id, b.participants || []);
    audit(req, 'formation.action', { id: Number(r.lastInsertRowid) });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.put('/api/formation/:id', auth, role('admin'), (req, res) => {
    const cur = actionOf(req), b = req.body || {}, a = clean(b, cur);
    if (cur.status === 'realise' && a.status !== 'realise') throw bad('Action réalisée : elle est déjà inscrite dans le Suivi RH');
    q.run(`UPDATE training_plan SET title=?, organisme=?, category=?, nature=?, modality=?, start_date=?, end_date=?, hours=?, cost_cents=?, funding=?, status=?, notes=? WHERE id=?`,
      a.title, a.organisme, a.category, a.nature, a.modality, a.start_date, a.end_date, a.hours, a.cost_cents, a.funding, a.status === 'realise' && cur.status !== 'realise' ? cur.status : a.status, a.notes, cur.id);
    if (cur.status !== 'realise') setParticipants(cur.id, req.user.company_id, b.participants);
    res.json({ ok: true });
  });
  app.delete('/api/formation/:id', auth, role('admin'), (req, res) => {
    const a = actionOf(req);
    if (a.status === 'realise') throw bad('Action réalisée : conservez-la (preuve de formation)');
    q.run('DELETE FROM training_plan WHERE id = ?', a.id);
    res.json({ ok: true });
  });
  /** Formation réalisée : présence de chacun, puis inscription dans le Suivi RH des présents. */
  app.post('/api/formation/:id/realiser', auth, role('admin'), (req, res) => {
    const a = actionOf(req), b = req.body || {};
    if (a.status === 'realise') throw bad('Action déjà réalisée');
    const date = isDate(b.date) ? b.date : a.end_date || a.start_date;
    if (!date || date > today()) throw bad('Date de fin de formation invalide (pas dans le futur)');
    const absent = new Set((b.absents || []).map(Number));
    const parts = q.all('SELECT employee_id FROM training_participants WHERE plan_id = ?', a.id);
    if (!parts.length) throw bad('Ajoutez au moins un participant');
    let n = 0;
    for (const p of parts) {
      const present = !absent.has(p.employee_id);
      q.run('UPDATE training_participants SET present = ? WHERE plan_id = ? AND employee_id = ?', present ? 1 : 0, a.id, p.employee_id);
      if (present) { insertRecord(req.user.company_id, p.employee_id, { kind: 'training', category: a.category || 'autre', title: a.title, date, details: [a.organisme, a.hours ? `${a.hours} h` : null].filter(Boolean).join(' · ') || null }, req.user.id); n++; }
    }
    q.run("UPDATE training_plan SET status = 'realise', done_date = ? WHERE id = ?", date, a.id);
    audit(req, 'formation.realisee', { id: a.id, presents: n });
    res.json({ ok: true, presents: n });
  });
  app.get('/api/formation/export.csv', auth, role('admin'), (req, res) => {
    const year = Number(req.query.year) || Number(today().slice(0, 4));
    const cell = (x) => { const s = String(x ?? ''); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const fr = (d) => (d ? d.split('-').reverse().join('/') : '');
    const rows = q.all('SELECT * FROM training_plan WHERE company_id = ? AND year = ? ORDER BY start_date', req.user.company_id, year);
    const lines = [['Formation', 'Organisme', 'Nature', 'Modalité', 'Début', 'Fin', 'Heures', 'Participants', 'Coût (€)', 'Financement', 'Statut'].join(';'),
      ...rows.map((a) => [a.title, a.organisme, NATURES[a.nature], MODALITES[a.modality], fr(a.start_date), fr(a.end_date), a.hours, q.all('SELECT e.first_name, e.last_name FROM training_participants p JOIN employees e ON e.id = p.employee_id WHERE p.plan_id = ?', a.id).map((e) => `${e.first_name} ${e.last_name}`).join(', '),
        a.cost_cents != null ? (a.cost_cents / 100).toFixed(2).replace('.', ',') : '', FINANCEMENTS[a.funding], STATUTS[a.status]].map(cell).join(';'))];
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="plan-formation-${year}.csv"`).send('﻿' + lines.join('\r\n'));
  });
}

module.exports = { register };
