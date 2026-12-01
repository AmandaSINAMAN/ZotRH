'use strict';
// Planning fixe ou modulable, au choix pour chaque salarié. Fixe : une semaine type, reportée automatiquement
// (créneaux publiés, jours fériés exclus) ; une modification ou une suppression ponctuelle devient une exception
// qui n'est plus écrasée. Modulable : planning construit semaine par semaine.

const R = require('../lib/reunion');

const HORIZON_DAYS = 56; // 8 semaines générées à l'avance
const isTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '');
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const weekday = (d) => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, clock, authHooks, ownEmployee } = ctx;
  const today = () => R.localDate(clock());

  /** Crée les créneaux des salariés en planning fixe sur la période, sans toucher aux jours déjà renseignés ni aux exceptions. */
  function ensureFixed(companyId, from, to, onlyEmployee) {
    const emps = q.all(`SELECT id, start_date, end_date, exit_date FROM employees WHERE company_id = ? AND active = 1 AND planning_type = 'fixe'${onlyEmployee ? ' AND id = ?' : ''}`, ...[companyId, ...(onlyEmployee ? [onlyEmployee] : [])]);
    let n = 0;
    for (const e of emps) {
      const tpl = q.all('SELECT * FROM planning_templates WHERE employee_id = ?', e.id);
      if (!tpl.length) continue;
      const last = [to, e.end_date, e.exit_date].filter(Boolean).sort()[0];
      for (let d = from > e.start_date ? from : e.start_date; d <= last; d = R.addDays(d, 1)) {
        if (R.isHoliday(d)) continue;
        const slots = tpl.filter((t) => t.weekday === weekday(d));
        if (!slots.length) continue;
        if (q.get('SELECT 1 FROM shifts WHERE employee_id = ? AND date = ? LIMIT 1', e.id, d) || q.get('SELECT 1 FROM shift_exceptions WHERE employee_id = ? AND date = ?', e.id, d)) continue;
        for (const t of slots) {
          q.run(`INSERT INTO shifts (company_id, employee_id, site_id, date, start_time, end_time, break_minutes, label, published, source)
            VALUES (?,?,?,?,?,?,?,?,1,'modele')`, companyId, e.id, t.site_id, d, t.start_time, t.end_time, t.break_minutes, t.label);
          n++;
        }
      }
    }
    return n;
  }

  // Une fois par jour et par entreprise : on prolonge l'horizon de 8 semaines
  const lastRun = new Map();
  authHooks.push((user) => {
    const key = `${user.company_id}:${today()}`;
    if (lastRun.get(user.company_id) === key) return;
    lastRun.set(user.company_id, key);
    ensureFixed(user.company_id, today(), R.addDays(today(), HORIZON_DAYS));
  });

  app.get('/api/planning/types', auth, role('admin', 'manager'), (req, res) => {
    res.json(q.all(`SELECT e.id, e.first_name, e.last_name, e.job_title, e.planning_type, (SELECT COUNT(*) FROM planning_templates t WHERE t.employee_id = e.id) AS template_slots
      FROM employees e WHERE e.company_id = ? AND e.active = 1 ORDER BY e.last_name, e.first_name`, req.user.company_id));
  });

  // Choix multiple : les salariés cochés passent en planning fixe, les autres en modulable
  app.put('/api/planning/types', auth, role('admin', 'manager'), (req, res) => {
    const fixe = new Set((Array.isArray((req.body || {}).fixe) ? req.body.fixe : []).map(Number));
    for (const e of q.all('SELECT id, planning_type FROM employees WHERE company_id = ? AND active = 1', req.user.company_id)) {
      const t = fixe.has(e.id) ? 'fixe' : 'modulable';
      if (t === e.planning_type) continue;
      q.run('UPDATE employees SET planning_type = ? WHERE id = ?', t, e.id);
      // Retour au modulable : les créneaux futurs générés et non modifiés sont retirés
      if (t === 'modulable') q.run("DELETE FROM shifts WHERE employee_id = ? AND source = 'modele' AND date >= ?", e.id, today());
      else ensureFixed(req.user.company_id, today(), R.addDays(today(), HORIZON_DAYS), e.id);
    }
    audit(req, 'planning.types', { fixe: fixe.size });
    res.json({ ok: true });
  });

  app.get('/api/planning/template/:id', auth, role('admin', 'manager'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    res.json({ planning_type: e.planning_type, slots: q.all('SELECT weekday, start_time, end_time, break_minutes, site_id, label FROM planning_templates WHERE employee_id = ? ORDER BY weekday, start_time', e.id) });
  });

  app.put('/api/planning/template/:id', auth, role('admin', 'manager'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const slots = (Array.isArray((req.body || {}).slots) ? req.body.slots : []).slice(0, 21).map((x) => {
      const wd = Number(x.weekday);
      if (!(wd >= 1 && wd <= 7) || !isTime(x.start_time) || !isTime(x.end_time) || mins(x.end_time) <= mins(x.start_time)) throw bad('Créneau invalide : heure de fin après l\'heure de début');
      const br = Math.max(0, Math.min(240, Number(x.break_minutes) || 0));
      if (br >= mins(x.end_time) - mins(x.start_time)) throw bad('Pause plus longue que le créneau');
      const site = x.site_id ? Number(x.site_id) : null;
      if (site && !q.get('SELECT 1 FROM sites WHERE id = ? AND company_id = ?', site, req.user.company_id)) throw bad('Site inconnu');
      return { wd, start: x.start_time, end: x.end_time, br, site, label: String(x.label || '').trim().slice(0, 80) || null };
    });
    db.exec('BEGIN');
    try {
      q.run('DELETE FROM planning_templates WHERE employee_id = ?', e.id);
      for (const s of slots) q.run('INSERT INTO planning_templates (company_id, employee_id, weekday, start_time, end_time, break_minutes, site_id, label) VALUES (?,?,?,?,?,?,?,?)', req.user.company_id, e.id, s.wd, s.start, s.end, s.br, s.site, s.label);
      q.run("UPDATE employees SET planning_type = 'fixe' WHERE id = ?", e.id);
      // Nouvelle semaine type : on remplace les créneaux futurs générés (les exceptions et modifications restent)
      const from = (req.body || {}).from && /^\d{4}-\d{2}-\d{2}$/.test(req.body.from) && req.body.from > today() ? req.body.from : today();
      q.run("DELETE FROM shifts WHERE employee_id = ? AND source = 'modele' AND date >= ?", e.id, from);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    const n = ensureFixed(req.user.company_id, today(), R.addDays(today(), HORIZON_DAYS), e.id);
    audit(req, 'planning.template', { employee_id: e.id, slots: slots.length });
    res.json({ ok: true, generated: n });
  });

  /** Supprimer ou modifier un créneau généré : le jour devient une exception, non régénérée. */
  function markException(shift) {
    if (shift && shift.source === 'modele') q.run('INSERT OR IGNORE INTO shift_exceptions (employee_id, date) VALUES (?,?)', shift.employee_id, shift.date);
  }

  return { ensureFixed, markException, HORIZON_DAYS };
}

module.exports = { register };
