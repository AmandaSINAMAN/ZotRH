'use strict';
// Planning fixe ou modulable, au choix pour chaque salarié. Fixe : une semaine type, reportée automatiquement
// (créneaux publiés, jours fériés exclus) ; une modification ou une suppression ponctuelle devient une exception
// qui n'est plus écrasée. Modulable : planning construit semaine par semaine.

const R = require('../lib/reunion');
const H = require('../lib/horaires');

const HORIZON_DAYS = 56; // 8 semaines générées à l'avance
const isTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '');
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const weekday = (d) => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, clock, authHooks, ownEmployee, push } = ctx;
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

  /** Contrôle des créneaux d'une semaine type (heures, pause, site de l'entreprise). */
  function parseSlots(companyId, raw) {
    return (Array.isArray(raw) ? raw : []).slice(0, 21).map((x) => {
      const wd = Number(x.weekday);
      if (!(wd >= 1 && wd <= 7) || !isTime(x.start_time) || !isTime(x.end_time) || mins(x.end_time) <= mins(x.start_time)) throw bad('Créneau invalide : heure de fin après l\'heure de début');
      const br = Math.max(0, Math.min(240, Number(x.break_minutes) || 0));
      if (br >= mins(x.end_time) - mins(x.start_time)) throw bad('Pause plus longue que le créneau');
      const site = x.site_id ? Number(x.site_id) : null;
      if (site && !q.get('SELECT 1 FROM sites WHERE id = ? AND company_id = ?', site, companyId)) throw bad('Site inconnu');
      return { wd, start: x.start_time, end: x.end_time, br, site, label: String(x.label || '').trim().slice(0, 80) || null };
    });
  }
  /** Enregistre la semaine type (planning fixe) et replanifie les 8 prochaines semaines. */
  function applyTemplate(companyId, employeeId, slots, fromRaw) {
    db.exec('BEGIN');
    try {
      q.run('DELETE FROM planning_templates WHERE employee_id = ?', employeeId);
      for (const s of slots) q.run('INSERT INTO planning_templates (company_id, employee_id, weekday, start_time, end_time, break_minutes, site_id, label) VALUES (?,?,?,?,?,?,?,?)', companyId, employeeId, s.wd, s.start, s.end, s.br, s.site, s.label);
      q.run("UPDATE employees SET planning_type = 'fixe' WHERE id = ?", employeeId);
      // Nouvelle semaine type : on remplace les créneaux futurs générés (les exceptions et modifications restent)
      const from = fromRaw && /^\d{4}-\d{2}-\d{2}$/.test(fromRaw) && fromRaw > today() ? fromRaw : today();
      q.run("DELETE FROM shifts WHERE employee_id = ? AND source = 'modele' AND date >= ?", employeeId, from);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return ensureFixed(companyId, today(), R.addDays(today(), HORIZON_DAYS), employeeId);
  }
  const slotsOut = (employeeId) => q.all('SELECT weekday, start_time, end_time, break_minutes, site_id, label FROM planning_templates WHERE employee_id = ? ORDER BY weekday, start_time', employeeId);
  const toInput = (sl) => sl.map((x) => ({ weekday: x.wd, start_time: x.start, end_time: x.end, break_minutes: x.br, site_id: x.site, label: x.label }));

  app.put('/api/planning/template/:id', auth, role('admin', 'manager'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const slots = parseSlots(req.user.company_id, (req.body || {}).slots);
    const n = applyTemplate(req.user.company_id, e.id, slots, (req.body || {}).from);
    q.run("UPDATE planning_template_requests SET status = 'replaced' WHERE employee_id = ? AND status = 'pending'", e.id);
    audit(req, 'planning.template', { employee_id: e.id, slots: slots.length });
    res.json({ ok: true, generated: n });
  });

  // ---------- Ma semaine type (Mon espace) ----------
  db.exec(`CREATE TABLE IF NOT EXISTS planning_template_requests (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
    slots TEXT NOT NULL, from_date TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_by INTEGER, decided_at TEXT)`);
  const canManage = (u) => ['admin', 'manager'].includes(u.real_role || u.role);
  app.get('/api/me/planning-template', auth, (req, res) => {
    if (!req.user.employee_id) return res.json({ slots: [], can_edit: false, pending: null, none: true });
    const e = q.get('SELECT planning_type FROM employees WHERE id = ?', req.user.employee_id);
    const p = q.get("SELECT id, slots, from_date, created_at FROM planning_template_requests WHERE employee_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", req.user.employee_id);
    res.json({ planning_type: e?.planning_type, slots: slotsOut(req.user.employee_id), can_edit: canManage(req.user), pending: p ? { ...p, slots: JSON.parse(p.slots) } : null });
  });
  // Administrateur ou responsable : enregistré directement. Salarié : proposé, puis validé par l'administration
  app.put('/api/me/planning-template', auth, (req, res) => {
    if (!req.user.employee_id) throw bad("Votre compte n'est rattaché à aucune fiche salarié");
    const slots = parseSlots(req.user.company_id, (req.body || {}).slots);
    if (!slots.length) throw bad('Indiquez au moins un créneau');
    if (canManage(req.user)) {
      const n = applyTemplate(req.user.company_id, req.user.employee_id, slots, (req.body || {}).from);
      audit(req, 'planning.template_self', { slots: slots.length });
      return res.json({ ok: true, applied: true, generated: n });
    }
    q.run("UPDATE planning_template_requests SET status = 'replaced' WHERE employee_id = ? AND status = 'pending'", req.user.employee_id);
    q.run('INSERT INTO planning_template_requests (company_id, employee_id, slots, from_date) VALUES (?,?,?,?)', req.user.company_id, req.user.employee_id, JSON.stringify(toInput(slots)), (req.body || {}).from || null);
    audit(req, 'planning.template_request', { slots: slots.length });
    res.status(201).json({ ok: true, applied: false });
  });
  app.get('/api/planning/requests', auth, role('admin', 'manager'), (req, res) => {
    res.json(q.all(`SELECT r.id, r.employee_id, r.slots, r.from_date, r.created_at, e.first_name, e.last_name FROM planning_template_requests r JOIN employees e ON e.id = r.employee_id
      WHERE r.company_id = ? AND r.status = 'pending' ORDER BY r.created_at`, req.user.company_id).map((r) => ({ ...r, slots: JSON.parse(r.slots) })));
  });
  app.post('/api/planning/requests/:id/:action', auth, role('admin', 'manager'), (req, res) => {
    const r = q.get("SELECT * FROM planning_template_requests WHERE id = ? AND company_id = ? AND status = 'pending'", req.params.id, req.user.company_id);
    if (!r) throw bad('Demande introuvable ou déjà traitée');
    if (!['approve', 'reject'].includes(req.params.action)) throw bad('Action inconnue');
    let n = 0;
    if (req.params.action === 'approve') n = applyTemplate(req.user.company_id, r.employee_id, parseSlots(req.user.company_id, JSON.parse(r.slots)), r.from_date);
    q.run("UPDATE planning_template_requests SET status = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?", req.params.action === 'approve' ? 'approved' : 'rejected', req.user.id, r.id);
    audit(req, `planning.template_${req.params.action}`, { employee_id: r.employee_id });
    res.json({ ok: true, generated: n });
  });

  // ---------- Import des horaires d'équipe (tableau collé depuis Excel) ----------
  app.post('/api/planning/import-text', auth, role('admin'), (req, res) => {
    const { text, apply, contacts, from } = req.body || {};
    if (!text || String(text).length > 200000) throw bad('Collez le tableau des horaires (copié depuis Excel)');
    const people = H.parseTable(text);
    if (!people.length) throw bad('Aucune ligne reconnue : copiez le tableau avec sa ligne d\'en-tête (« Nom & Prénom », « Horaires »…)');
    const emps = q.all('SELECT id, first_name, last_name, phone_pro, email_pro FROM employees WHERE company_id = ? AND active = 1', req.user.company_id);
    const key = (a, b) => H.nrm(`${a} ${b}`).replace(/[^a-z ]/g, '');
    const find = (name) => { const k = H.nrm(name).replace(/[^a-z ]/g, ''); return emps.filter((e) => key(e.first_name, e.last_name) === k || key(e.last_name, e.first_name) === k); };
    const seen = new Set();
    const rows = people.map((p) => {
      const m = find(p.name);
      const emp = m.length === 1 ? m[0] : null;
      const dup = emp && seen.has(emp.id); if (emp) seen.add(emp.id);
      return { name: p.name, job: p.job, hours: p.hours, formation: p.formation, slots: p.slots, notes: p.notes, phone: p.phone, email: p.email,
        employee_id: emp && !dup ? emp.id : null, status: !m.length ? 'introuvable' : m.length > 1 ? 'homonymes' : dup ? 'en double' : p.slots.length ? 'ok' : 'sans horaire' };
    });
    let done = 0, contactsDone = 0;
    if (apply) {
      for (const r of rows.filter((x) => x.status === 'ok')) {
        applyTemplate(req.user.company_id, r.employee_id, parseSlots(req.user.company_id, r.slots), from); done++;
        if (contacts) {
          const e = emps.find((x) => x.id === r.employee_id);
          const ph = r.phone && /\d{6,}/.test(r.phone.replace(/\s/g, '')) ? r.phone.replace(/\s+/g, ' ').trim() : null;
          const em = r.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email) ? r.email.toLowerCase() : null;
          if ((ph && ph !== e.phone_pro) || (em && em !== e.email_pro)) { q.run('UPDATE employees SET phone_pro = COALESCE(?, phone_pro), email_pro = COALESCE(?, email_pro) WHERE id = ?', ph, em, e.id); contactsDone++; }
        }
      }
      audit(req, 'planning.import_text', { templates: done, contacts: contactsDone });
    }
    res.json({ rows, applied: done, contacts: contactsDone });
  });

  // ---------- Modification d'un jour du planning, demandée par le salarié, appliquée après accord ----------
  db.exec(`CREATE TABLE IF NOT EXISTS planning_day_requests (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
    date TEXT NOT NULL, slots TEXT NOT NULL, reason TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')),
    decided_by INTEGER, decided_at TEXT, note TEXT)`);
  const fmtD = (d) => d.split('-').reverse().join('/');
  const daySlots = (raw) => {
    const out = [];
    for (const x of Array.isArray(raw) ? raw.slice(0, 3) : []) {
      if (!x || (!x.start_time && !x.end_time)) continue;
      if (!isTime(x.start_time) || !isTime(x.end_time)) throw bad('Heure invalide (format 08:30)');
      if (mins(x.end_time) <= mins(x.start_time)) throw bad('L\'heure de fin doit être après l\'heure de début');
      const br = Math.max(0, Math.min(240, Number(x.break_minutes) || 0));
      out.push({ start_time: x.start_time, end_time: x.end_time, break_minutes: br });
    }
    out.sort((a, b) => a.start_time.localeCompare(b.start_time));
    for (let i = 1; i < out.length; i++) if (out[i].start_time < out[i - 1].end_time) throw bad('Deux créneaux se chevauchent');
    return out;
  };
  const currentDay = (employeeId, date) => q.all('SELECT start_time, end_time, break_minutes, label FROM shifts WHERE employee_id = ? AND date = ? AND published = 1 ORDER BY start_time', employeeId, date);
  /** Remplace les créneaux du jour (le jour devient une exception du planning fixe, non régénérée). */
  function applyDay(companyId, employeeId, date, slots, userId) {
    const e = q.get('SELECT site_id FROM employees WHERE id = ?', employeeId);
    const old = q.all('SELECT * FROM shifts WHERE employee_id = ? AND date = ?', employeeId, date);
    const site = old.find((x) => x.site_id)?.site_id || e?.site_id || null;
    q.run('DELETE FROM shifts WHERE employee_id = ? AND date = ?', employeeId, date);
    q.run('INSERT OR IGNORE INTO shift_exceptions (employee_id, date) VALUES (?,?)', employeeId, date);
    for (const x of slots) {
      q.run(`INSERT INTO shifts (company_id, employee_id, site_id, date, start_time, end_time, break_minutes, label, published, created_by)
        VALUES (?,?,?,?,?,?,?,?,1,?)`, companyId, employeeId, site, date, x.start_time, x.end_time, x.break_minutes, 'Modifié sur demande', userId);
    }
  }
  app.get('/api/me/planning-day', auth, (req, res) => {
    if (!req.user.employee_id) return res.json([]);
    res.json(q.all("SELECT id, date, slots, reason, status, note, created_at, decided_at FROM planning_day_requests WHERE employee_id = ? AND date >= ? AND (status = 'pending' OR decided_at >= datetime('now', '-14 days')) ORDER BY date",
      req.user.employee_id, today()).map((r) => ({ ...r, slots: JSON.parse(r.slots) })));
  });
  app.post('/api/me/planning-day', auth, (req, res) => {
    if (!req.user.employee_id) throw bad("Votre compte n'est rattaché à aucune fiche salarié");
    const b = req.body || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) throw bad('Date invalide');
    if (b.date < today()) throw bad('Impossible de modifier un jour passé : demandez une régularisation de badgeage');
    const slots = b.repos ? [] : daySlots(b.slots);
    if (!b.repos && !slots.length) throw bad('Indiquez au moins un créneau, ou cochez « Repos ce jour-là »');
    const reason = String(b.reason || '').trim().slice(0, 300);
    if (reason.length < 3) throw bad('Indiquez la raison de la modification');
    q.run("UPDATE planning_day_requests SET status = 'replaced' WHERE employee_id = ? AND date = ? AND status = 'pending'", req.user.employee_id, b.date);
    const r = q.run('INSERT INTO planning_day_requests (company_id, employee_id, date, slots, reason) VALUES (?,?,?,?,?)', req.user.company_id, req.user.employee_id, b.date, JSON.stringify(slots), reason);
    audit(req, 'planning.day_request', { date: b.date, slots: slots.length });
    const emp = q.get('SELECT first_name, last_name FROM employees WHERE id = ?', req.user.employee_id);
    try { push?.toRh(req.user.company_id, req.user.employee_id, { title: 'Modification de planning à valider', body: `${emp.first_name} ${emp.last_name} : ${fmtD(b.date)} ${slots.length ? slots.map((x) => `${x.start_time}-${x.end_time}`).join(' / ') : 'repos'}`, url: '/#/planning', tag: 'planning-day' }); } catch { /* notification facultative */ }
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.delete('/api/me/planning-day/:id', auth, (req, res) => {
    const r = q.run("UPDATE planning_day_requests SET status = 'cancelled' WHERE id = ? AND employee_id = ? AND status = 'pending'", Number(req.params.id), req.user.employee_id || 0);
    if (!r.changes) throw bad('Demande introuvable ou déjà traitée');
    res.json({ ok: true });
  });
  app.get('/api/planning/day-requests', auth, role('admin', 'manager'), (req, res) => {
    res.json(q.all(`SELECT r.*, e.first_name, e.last_name FROM planning_day_requests r JOIN employees e ON e.id = r.employee_id
      WHERE r.company_id = ? AND r.status = 'pending' ORDER BY r.date`, req.user.company_id)
      .map((r) => ({ ...r, slots: JSON.parse(r.slots), current: currentDay(r.employee_id, r.date), past: r.date < today() })));
  });
  app.post('/api/planning/day-requests/:id/:action', auth, role('admin', 'manager'), (req, res) => {
    const r = q.get("SELECT * FROM planning_day_requests WHERE id = ? AND company_id = ? AND status = 'pending'", Number(req.params.id), req.user.company_id);
    if (!r) throw bad('Demande introuvable ou déjà traitée');
    if (!['approve', 'reject'].includes(req.params.action)) throw bad('Action inconnue');
    const ok = req.params.action === 'approve';
    if (ok) applyDay(r.company_id, r.employee_id, r.date, JSON.parse(r.slots), req.user.id);
    const note = String((req.body || {}).note || '').trim().slice(0, 300) || null;
    q.run("UPDATE planning_day_requests SET status = ?, decided_by = ?, decided_at = datetime('now'), note = ? WHERE id = ?", ok ? 'approved' : 'rejected', req.user.id, note, r.id);
    audit(req, `planning.day_${req.params.action}`, { employee_id: r.employee_id, date: r.date });
    try { push?.toEmployee(r.employee_id, { title: ok ? 'Modification de planning acceptée' : 'Modification de planning refusée', body: `${fmtD(r.date)}${note ? ` : ${note}` : ''}`, url: '/#/planning', tag: `planning-day-${r.id}` }); } catch { /* notification facultative */ }
    res.json({ ok: true });
  });

  /** Supprimer ou modifier un créneau généré : le jour devient une exception, non régénérée. */
  function markException(shift) {
    if (shift && shift.source === 'modele') q.run('INSERT OR IGNORE INTO shift_exceptions (employee_id, date) VALUES (?,?)', shift.employee_id, shift.date);
  }

  return { ensureFixed, markException, HORIZON_DAYS };
}

module.exports = { register };
