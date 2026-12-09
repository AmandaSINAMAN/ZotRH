'use strict';
// Grille de salaires minima conventionnels (saisie par l'entreprise) et calendrier des obligations de l'employeur.

const O = require('../lib/obligations');
const { cseThreshold } = require('../lib/effectif');
const R = require('../lib/reunion');
const { keyParameters } = require('../lib/payroll');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, clock, interviews, push, noTimer } = ctx;
  const today = () => R.localDate(clock());
  db.exec(`CREATE TABLE IF NOT EXISTS salary_grid (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    level TEXT NOT NULL, label TEXT, amount_cents INTEGER NOT NULL, effective_date TEXT);
  CREATE TABLE IF NOT EXISTS company_obligations (
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, key TEXT NOT NULL, done_date TEXT NOT NULL, note TEXT,
    updated_by INTEGER, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (company_id, key));`);
  try { db.exec("ALTER TABLE companies ADD COLUMN grid_unit TEXT"); } catch { /* colonne déjà présente */ }

  const gridOf = (companyId) => q.all('SELECT * FROM salary_grid WHERE company_id = ? ORDER BY effective_date DESC, id', companyId);
  const unitOf = (companyId) => q.get('SELECT grid_unit FROM companies WHERE id = ?', companyId)?.grid_unit || 'mensuel';
  const headcountOf = (companyId) => q.get(`SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND active = 1
    AND COALESCE(hors_effectif, 0) = 0 AND contract_type NOT IN ('APPRENTISSAGE', 'STAGE')`, companyId).n;

  // ---------- Grille de salaires ----------
  app.get('/api/grille', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT idcc FROM companies WHERE id = ?', req.user.company_id);
    res.json({ unit: unitOf(req.user.company_id), idcc: c.idcc, rows: gridOf(req.user.company_id).map((g) => ({ ...g, amount: g.amount_cents / 100 })) });
  });
  app.put('/api/grille', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const unit = b.unit === 'annuel' ? 'annuel' : 'mensuel';
    if (b.effective_date && !/^\d{4}-\d{2}-\d{2}$/.test(b.effective_date)) throw bad("Date d'effet invalide");
    const { rows, errors } = O.parseGrid(b.text);
    if (errors.length) throw bad(errors.slice(0, 3).join(' ; '));
    if (!rows.length && b.text) throw bad('Aucune ligne lisible');
    db.exec('BEGIN');
    try {
      if (b.replace !== false) q.run('DELETE FROM salary_grid WHERE company_id = ? AND COALESCE(effective_date, \'\') = ?', req.user.company_id, b.effective_date || '');
      for (const r of rows) q.run('INSERT INTO salary_grid (company_id, level, label, amount_cents, effective_date) VALUES (?,?,?,?,?)', req.user.company_id, r.level, r.label || null, Math.round(r.amount * 100), b.effective_date || null);
      q.run('UPDATE companies SET grid_unit = ? WHERE id = ?', unit, req.user.company_id);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'grille.update', { rows: rows.length, effective_date: b.effective_date || null, unit });
    res.json({ rows: rows.length });
  });

  /** Contrôle des salaires de base : minimum conventionnel et SMIC, ramenés au temps plein. */
  async function salaryChecks(companyId) {
    const t = today(), [y, m] = t.split('-');
    let smic = null; try { smic = (await keyParameters(`01/${m}/${y}`)).smic_hourly * 151.67; } catch { smic = null; }
    const grid = gridOf(companyId), unit = unitOf(companyId);
    return q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0 ORDER BY last_name', companyId)
      .map((e) => ({ employee_id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, classification: e.classification, weekly_hours: e.weekly_hours, ...O.checkSalary({ employee: e, grid, unit, date: t, smicMonthly: smic }) }))
      .filter((x) => x.full_time != null);
  }
  app.get('/api/grille/controle', auth, role('admin'), async (req, res, next) => {
    try { res.json(await salaryChecks(req.user.company_id)); } catch (err) { next(err); }
  });

  // ---------- Obligations ----------
  function calendarOf(companyId) {
    const n = headcountOf(companyId);
    const done = Object.fromEntries(q.all('SELECT key, done_date, note FROM company_obligations WHERE company_id = ?', companyId).map((r) => [r.key, { date: r.done_date, note: r.note }]));
    // Entretiens : échéancier des entretiens obligatoires (professionnel et état des lieux), selon les règles de l'entreprise
    const sched = interviews ? interviews.scheduleOf(companyId).rows.filter((r) => ['pro', 'bilan6'].includes(r.rule_id)) : [];
    const pick = (st) => sched.filter((r) => r.status === st).map((r) => ({ employee_id: r.employee_id, name: r.name, last: r.last_done, due: r.planned, rule: r.rule }));
    // Service de santé au travail : des attestations de visite dans les coffres-forts prouvent l'adhésion
    if (!done.medecine) {
      const med = q.get("SELECT MAX(uploaded_at) AS d FROM documents WHERE company_id = ? AND kind = 'medecine'", companyId)?.d;
      if (med) done.medecine = { date: String(med).slice(0, 10), note: 'adhésion prouvée par les attestations de visite médicale des coffres-forts', auto: true };
    }
    const cse = cseThreshold(q.all('SELECT * FROM employees WHERE company_id = ?', companyId), today());
    return { headcount: n, cse, items: O.calendar({ headcount: n, done, today: today(), cse, entretiens: { overdue: pick('en_retard'), soon: pick('bientot') } }) };
  }
  app.get('/api/obligations', auth, role('admin'), (req, res) => res.json(calendarOf(req.user.company_id)));
  app.put('/api/obligations/:key', auth, role('admin'), (req, res) => {
    const o = O.OBLIGATIONS.find((x) => x.key === req.params.key);
    if (!o) throw bad('Obligation inconnue');
    const b = req.body || {};
    if (b.date === null) { q.run('DELETE FROM company_obligations WHERE company_id = ? AND key = ?', req.user.company_id, o.key); return res.json({ ok: true }); }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || b.date > today()) throw bad('Date de réalisation invalide');
    q.run(`INSERT INTO company_obligations (company_id, key, done_date, note, updated_by) VALUES (?,?,?,?,?)
      ON CONFLICT(company_id, key) DO UPDATE SET done_date = excluded.done_date, note = excluded.note, updated_by = excluded.updated_by, updated_at = datetime('now')`,
    req.user.company_id, o.key, b.date, b.note ? String(b.note).slice(0, 300) : null, req.user.id);
    audit(req, 'obligation.done', { key: o.key, date: b.date });
    res.json({ ok: true });
  });

  // ---------- Seuil du CSE : notification aux administrateurs (une fois par étape) ----------
  db.exec('CREATE TABLE IF NOT EXISTS obligation_notices (company_id INTEGER NOT NULL, key TEXT NOT NULL, sent_at TEXT NOT NULL DEFAULT (datetime(\'now\')), PRIMARY KEY (company_id, key))');
  const once = (cid, k) => q.run('INSERT OR IGNORE INTO obligation_notices (company_id, key) VALUES (?, ?)', cid, k).changes > 0;
  function cseNotices() {
    const sent = [];
    for (const c of q.all('SELECT id FROM companies')) {
      const cal = calendarOf(c.id), t = cal.cse, item = cal.items.find((x) => x.key === 'cse');
      if (!t || !t.streak || item?.last) continue;
      const fr = (m) => m.split('-').reverse().join('/');
      if (t.reached && once(c.id, `cse_reached_${t.since}`)) {
        push?.toRh?.(c.id, null, { title: 'Élections du CSE obligatoires', body: `Effectif de 11 salariés atteint pendant 12 mois consécutifs (depuis ${fr(t.since)}) : organisez les élections ou établissez un procès-verbal de carence.`, url: '/#/obligations', tag: 'obligations' });
        sent.push({ company_id: c.id, kind: 'reached' });
      } else if (!t.reached && once(c.id, `cse_watch_${t.since}`)) {
        push?.toRh?.(c.id, null, { title: 'Effectif de 11 salariés atteint', body: `Depuis ${fr(t.since)}. S'il reste à 11 ou plus pendant 12 mois consécutifs, les élections du CSE deviendront obligatoires (encore ${t.missing} mois).`, url: '/#/obligations', tag: 'obligations' });
        sent.push({ company_id: c.id, kind: 'watch' });
      }
    }
    return sent;
  }
  if (!noTimer) { setTimeout(() => { try { cseNotices(); } catch { /* */ } }, 30000).unref(); const t = setInterval(() => { try { cseNotices(); } catch { /* */ } }, 12 * 3600000); t.unref(); }

  return { calendarOf, gridOf, unitOf, cseNotices };
}

module.exports = { register };
