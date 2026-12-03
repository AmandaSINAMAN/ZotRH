'use strict';
// Entretiens planifiés : règles de l'entreprise, échéancier de chaque salarié, entretiens réalisés.
// L'entretien professionnel légal et l'état des lieux à 6 ans sont enregistrés dans le Suivi RH (même historique).

const E = require('../lib/entretiens');
const R = require('../lib/reunion');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock } = ctx;
  const today = () => R.localDate(clock());
  db.exec(`CREATE TABLE IF NOT EXISTS interviews (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, rule_id TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
    done_date TEXT NOT NULL, note TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));`);
  try { db.exec('ALTER TABLE companies ADD COLUMN interview_rules TEXT'); } catch { /* déjà présente */ }

  const company = (id) => q.get('SELECT * FROM companies WHERE id = ?', id);
  const LEGAL_CAT = { pro: 'professionnel', bilan6: 'bilan6' };

  /** Entretiens réalisés d'un salarié : règles de l'entreprise + entretiens légaux du Suivi RH. */
  function doneOf(e) {
    const rows = q.all('SELECT rule_id, seq, done_date FROM interviews WHERE employee_id = ?', e.id);
    for (const r of q.all("SELECT category, date FROM employee_records WHERE employee_id = ? AND kind = 'interview' AND category IN ('professionnel','bilan6') AND date IS NOT NULL", e.id)) {
      rows.push({ rule_id: r.category === 'professionnel' ? 'pro' : 'bilan6', seq: 0, done_date: r.date });
    }
    return rows;
  }
  function scheduleOf(companyId) {
    const rules = E.rulesOf(company(companyId)), t = today();
    const out = [];
    for (const e of q.all(`SELECT e.*, s.name AS site_name FROM employees e LEFT JOIN sites s ON s.id = e.site_id
      WHERE e.company_id = ? AND e.active = 1 AND COALESCE(e.hors_effectif, 0) = 0 ORDER BY e.last_name`, companyId)) {
      for (const x of E.schedule(e, rules, doneOf(e), t)) out.push({ ...x, employee_id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, contract: E.contractOf(e), site: e.site_name || null });
    }
    return { rules, rows: out };
  }

  app.get('/api/entretiens', auth, role('admin', 'manager'), (req, res) => {
    const s = scheduleOf(req.user.company_id);
    // Responsable : seulement son équipe
    if (req.user.role === 'manager') {
      const team = new Set(q.all('SELECT id FROM employees WHERE manager_id = ?', req.user.employee_id).map((x) => x.id));
      s.rows = s.rows.filter((r) => team.has(r.employee_id));
    }
    res.json({ ...s, contracts: E.CONTRACTS });
  });

  app.get('/api/entretiens/regles', auth, role('admin'), (req, res) => res.json({ rules: E.rulesOf(company(req.user.company_id)), contracts: E.CONTRACTS }));
  app.put('/api/entretiens/regles', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const legal = {};
    for (const r of E.LEGAL) {
      const v = b.legal?.[r.id]?.every_months;
      if (v === undefined || v === '' || v === null) continue;
      const n = Number(v);
      if (!(Number.isInteger(n) && n >= 1 && n <= r.max_months)) throw bad(`${r.name} : rythme entre 1 et ${r.max_months} mois (maximum légal)`);
      legal[r.id] = { every_months: n };
    }
    let custom;
    try { custom = (Array.isArray(b.custom) ? b.custom : []).slice(0, 20).map((x, i) => E.cleanRule(x, i, today())); } catch (err) { throw bad(err.message); }
    q.run('UPDATE companies SET interview_rules = ? WHERE id = ?', JSON.stringify({ legal, custom }), req.user.company_id);
    audit(req, 'entretiens.regles', { custom: custom.length });
    res.json({ rules: E.rulesOf(company(req.user.company_id)) });
  });

  /** Entretien réalisé : légal → Suivi RH ; règle de l'entreprise → historique des entretiens. */
  app.post('/api/entretiens/fait', auth, role('admin', 'manager'), (req, res) => {
    const b = req.body || {};
    const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', Number(b.employee_id), req.user.company_id);
    if (!e) throw new HttpError(404, 'Salarié introuvable');
    if (req.user.role === 'manager' && e.manager_id !== req.user.employee_id) throw new HttpError(403, 'Accès réservé');
    const rule = E.rulesOf(company(req.user.company_id)).find((r) => r.id === b.rule_id);
    if (!rule) throw bad('Entretien inconnu');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || b.date > today()) throw bad("Date de l'entretien invalide");
    const note = b.note ? String(b.note).slice(0, 500) : null;
    if (LEGAL_CAT[rule.id]) {
      q.run(`INSERT INTO employee_records (company_id, employee_id, kind, category, title, date, details, created_by) VALUES (?,?,?,?,?,?,?,?)`,
        req.user.company_id, e.id, 'interview', LEGAL_CAT[rule.id], rule.name, b.date, note, req.user.id);
    } else {
      q.run('INSERT INTO interviews (company_id, employee_id, rule_id, seq, done_date, note, created_by) VALUES (?,?,?,?,?,?,?)',
        req.user.company_id, e.id, rule.id, Number(b.seq) || 0, b.date, note, req.user.id);
    }
    audit(req, 'entretien.fait', { employee_id: e.id, rule: rule.id, seq: Number(b.seq) || 0, date: b.date });
    res.status(201).json({ ok: true });
  });

  return { scheduleOf };
}

module.exports = { register };
