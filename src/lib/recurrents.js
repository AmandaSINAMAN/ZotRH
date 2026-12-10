'use strict';
// Éléments de paie récurrents (« tous les mois ») : avantage en nature véhicule, participation, prime fixe…
// Saisis une fois, ils sont reportés automatiquement dans chaque mois de la préparation de la paie, de leur
// mois de départ jusqu'à leur arrêt. Un élément retiré d'un mois précis ne revient pas ce mois-là.

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS var_recurring (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, employee_id INTEGER NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL,
    value REAL, comment TEXT, from_period TEXT NOT NULL, to_period TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS var_recurring_skips (recurring_id INTEGER NOT NULL, period TEXT NOT NULL, PRIMARY KEY (recurring_id, period));`);
  try { db.exec('ALTER TABLE var_items ADD COLUMN recurring_id INTEGER'); } catch { /* déjà là */ }
}

/** Reporte les éléments récurrents dans le mois (sans toucher un mois déjà transmis au gestionnaire). */
function materialize(q, companyId, period, employeeId = null) {
  const pr = q.get('SELECT status FROM var_periods WHERE company_id = ? AND period = ?', companyId, period);
  if (pr && (pr.status === 'sent' || pr.status === 'received')) return 0;
  const recs = q.all(`SELECT r.* FROM var_recurring r JOIN employees e ON e.id = r.employee_id
    WHERE r.company_id = ? AND r.from_period <= ? AND (r.to_period IS NULL OR r.to_period >= ?) ${employeeId ? 'AND r.employee_id = ?' : ''}
      AND (e.exit_date IS NULL OR substr(e.exit_date, 1, 7) >= ?) AND (e.start_date IS NULL OR substr(e.start_date, 1, 7) <= ?)
      AND NOT EXISTS (SELECT 1 FROM var_items i WHERE i.recurring_id = r.id AND i.period = ?)
      AND NOT EXISTS (SELECT 1 FROM var_recurring_skips s WHERE s.recurring_id = r.id AND s.period = ?)`,
  ...[companyId, period, period, ...(employeeId ? [employeeId] : []), period, period, period, period]);
  for (const r of recs) {
    q.run('INSERT INTO var_items (company_id, employee_id, period, kind, label, value, comment, created_by, recurring_id) VALUES (?,?,?,?,?,?,?,?,?)',
      companyId, r.employee_id, period, r.kind, r.label, r.value, r.comment, r.created_by, r.id);
  }
  return recs.length;
}

module.exports = { ensure, materialize };
