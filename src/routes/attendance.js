'use strict';
// Temps de travail : règles de pointage (règlement intérieur), demandes au responsable,
// prévu / réalisé, compteur de repos compensateur, acquisition des congés payés,
// absences de l'équipe et organigramme.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { weeklySummary, pairPunches, weekStart, deductBreaks } = require('../lib/timesheet');
const T = require('../lib/timepolicy');
const R = require('../lib/reunion');
const { expandOrg } = require('../lib/orgposts');

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

const KIND_LABELS = {
  EARLY_START: 'Arrivée avant le planning', EXTEND: 'Finir plus tard', LATE: 'Retard', OVERRUN: 'Départ après l\'heure prévue',
};

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, ownEmployee, canSeeEmployee, punchesBetween, breaksBetween, capsBetween, clock, isDate, isPeriod, push, noTimer } = ctx;
  const company = (id) => q.get('SELECT * FROM companies WHERE id = ?', id);
  const policyOf = (c) => ({ mode: c.punch_mode, overtimeAllowed: Boolean(c.overtime_allowed), tolerance: c.punch_tolerance_min });
  const publishedShifts = (empId, date) => q.all('SELECT * FROM shifts WHERE employee_id = ? AND date = ? AND published = 1 ORDER BY start_time', empId, date);
  const approved = (empId, date, kind) => q.all("SELECT * FROM time_requests WHERE employee_id = ? AND date = ? AND kind = ? AND status = 'approved'", empId, date, kind);
  const extensionUntil = (empId, date) => {
    const ext = approved(empId, date, 'EXTEND').map((r) => T.toMin(r.until_time));
    return ext.length ? Math.max(...ext) : null;
  };
  /** Congés validés et arrêts de travail (validés ou déclarés en attente) sur une période. */
  const absencesOf = (empId, from, to) => {
    const l = q.all("SELECT start_date, end_date, type FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND end_date >= ? AND start_date <= ?", empId, from, to);
    let s = [];
    try { s = q.all("SELECT start_date, end_date, status FROM sick_leaves WHERE employee_id = ? AND status IN ('confirmed', 'pending') AND end_date >= ? AND start_date <= ?", empId, from, to); } catch { /* module absent */ }
    return [...l, ...s.map((x) => ({ start_date: x.start_date, end_date: x.end_date, type: 'MALADIE', pending: x.status === 'pending' }))];
  };
  const monthLates = (empId, date) => q.get("SELECT COUNT(*) AS n FROM time_requests WHERE employee_id = ? AND kind = 'LATE' AND substr(date,1,7) = ?", empId, date.slice(0, 7)).n;

  // ---------- Contrôles appelés par la badgeuse ----------
  function beforePunch(emp, c, type, now) {
    c = T.forEmployee(c, emp);
    const date = R.localDate(now), nowMin = T.localMinutes(now), policy = policyOf(c);
    const shifts = publishedShifts(emp.id, date);
    if (type === 'in') {
      const priorInsMin = punchesBetween(emp.id, date, date).filter((p) => p.type === 'in').map((p) => T.localMinutes(p.ts));
      const r = T.checkIn({ nowMin, shifts, priorInsMin, policy, approvedEarly: approved(emp.id, date, 'EARLY_START').length > 0 });
      if (r.blocked) {
        const err = new HttpError(409, r.message); err.code = 'NEEDS_APPROVAL'; err.extra = { reason_code: r.blocked }; throw err;
      }
      // Arrivée en avance (première arrivée du créneau) : enregistrée pour le suivi quand le temps hors planning demande un accord
      let early = 0;
      if (c.overtime_approval_only && r.shift && !approved(emp.id, date, 'EARLY_START').length) {
        const start = T.toMin(r.shift.start_time), tol = c.punch_tolerance_min ?? 5;
        const first = !priorInsMin.some((m) => m >= start - 120 && m < start + 720);
        if (first && nowMin < start - tol) early = start - nowMin;
      }
      return { late: r.late, shift: r.shift, early };
    }
    const r = T.checkOut({ nowMin, shifts, extensionUntilMin: extensionUntil(emp.id, date), policy });
    return { overrun: r.overrun };
  }

  function afterPunch(emp, c, punch, info) {
    c = T.forEmployee(c, emp);
    const date = R.localDate(punch.ts), out = {};
    if (info.late) {
      const r = q.run(`INSERT INTO time_requests (company_id, employee_id, date, kind, minutes, status, punch_id)
        VALUES (?,?,?,'LATE',?,'to_justify',?)`, c.id, emp.id, date, info.late, punch.id);
      out.late = { minutes: info.late, request_id: Number(r.lastInsertRowid), planned: info.shift?.start_time };
      const n = monthLates(emp.id, date);
      out.late.count_month = n;
      if (rhAlerts(c.id) && n < c.late_warning_threshold && info.late >= (c.late_alert_min ?? 30)) {
        push?.toRh(c.id, emp.id, { title: 'Retard', body: `${emp.first_name} ${emp.last_name} : arrivée ${T.toHHMM(T.localMinutes(punch.ts))}${info.shift?.start_time ? ` (prévu ${info.shift.start_time})` : ''}, ${info.late} min de retard`, url: '/#/temps-salaries', tag: 'badgeage' });
      }
      if (n >= c.late_warning_threshold) {
        if (n === c.late_warning_threshold) push?.toRh(c.id, emp.id, { title: 'Retards répétés', body: `${emp.first_name} ${emp.last_name} : ${n}e retard ce mois-ci`, url: '/#/ecarts', tag: 'badgeage' });
        out.late.warning = `Attention : c'est votre ${n}e retard ce mois-ci. Les retards répétés peuvent faire l'objet d'un rappel à l'ordre ou d'une sanction prévue au règlement intérieur.`;
      }
    }
    if (info.early) {
      const r = q.run(`INSERT INTO time_requests (company_id, employee_id, date, kind, minutes, status, punch_id)
        VALUES (?,?,?,'EARLY_START',?,'to_justify',?)`, c.id, emp.id, date, info.early, punch.id);
      out.early = { minutes: info.early, request_id: Number(r.lastInsertRowid), planned: info.shift?.start_time };
    }
    // Dépassement sans accord : à justifier si le règlement n'autorise pas les heures sup, ou si le temps hors planning demande un accord
    if (info.overrun && (!c.overtime_allowed || c.overtime_approval_only)) {
      const r = q.run(`INSERT INTO time_requests (company_id, employee_id, date, kind, minutes, status, punch_id)
        VALUES (?,?,?,'OVERRUN',?,'to_justify',?)`, c.id, emp.id, date, info.overrun, punch.id);
      out.overrun = { minutes: info.overrun, request_id: Number(r.lastInsertRowid) };
      if (rhAlerts(c.id)) push?.toRh(c.id, emp.id, { title: 'Départ après l\'heure prévue', body: `${emp.first_name} ${emp.last_name} : départ ${T.toHHMM(T.localMinutes(punch.ts))}, ${info.overrun} min après la fin prévue, sans accord`, url: '/#/temps-salaries', tag: 'badgeage' });
    }
    return out;
  }

  // Informations pour la badgeuse et le rappel « allez vous reposer »
  function statusInfo(emp, c, now) {
    c = T.forEmployee(c, emp);
    const date = R.localDate(now), ws = weekStart(date);
    const shifts = publishedShifts(emp.id, date);
    const ext = extensionUntil(emp.id, date);
    const leave = T.mustLeaveMin({ shifts, extensionUntilMin: ext });
    const open = q.get('SELECT * FROM punches WHERE employee_id = ? ORDER BY ts DESC LIMIT 1', emp.id);
    // Temps de la semaine jusqu'à maintenant (session en cours comprise), pauses prévues non badgées déduites
    const wp = pairPunches(punchesBetween(emp.id, ws, date));
    const live = open && open.type === 'in' && R.localDate(open.ts) === date
      ? [{ start: open.ts, end: new Date(now).toISOString(), date, minutes: Math.max(0, Math.round((new Date(now) - new Date(open.ts)) / 60000)) }] : [];
    const week = { intervals: deductBreaks([...wp.intervals, ...live], breaksBetween(emp.id, ws, date)) };
    return {
      shifts_today: shifts.map((s) => ({ start_time: s.start_time, end_time: s.end_time, break_minutes: s.break_minutes, label: s.label, address: s.address, lat: s.lat, lng: s.lng })),
      qr_mode: c.qr_mode,
      extension_until: ext != null ? T.toHHMM(ext) : null,
      must_leave_at: leave != null && leave < 1440 ? T.localIso(date, T.toHHMM(leave)) : null,
      week_worked_minutes_now: week.intervals.reduce((s, i) => s + i.minutes, 0),
      open_since: open && open.type === 'in' ? open.ts : null,
      contract_minutes: Math.round(emp.weekly_hours * 60),
      overtime_allowed: Boolean(c.overtime_allowed), punch_mode: c.punch_mode, overtime_mode: c.overtime_mode,
      requests_today: q.all('SELECT * FROM time_requests WHERE employee_id = ? AND date = ? ORDER BY id', emp.id, date),
      to_justify: q.all("SELECT * FROM time_requests WHERE employee_id = ? AND status = 'to_justify' ORDER BY date DESC", emp.id),
      lates_month: monthLates(emp.id, date), late_warning_threshold: c.late_warning_threshold,
    };
  }

  // ---------- Demandes ----------
  app.get('/api/time-requests', auth, (req, res) => {
    const params = [req.user.company_id];
    let where = 'r.company_id = ?';
    if (req.user.role === 'employee' || req.query.mine) { where += ' AND r.employee_id = ?'; params.push(req.user.employee_id); }
    if (req.query.status) { where += ' AND r.status = ?'; params.push(req.query.status); }
    res.json(q.all(`SELECT r.*, e.first_name, e.last_name FROM time_requests r JOIN employees e ON e.id = r.employee_id
      WHERE ${where} ORDER BY r.date DESC, r.id DESC LIMIT 300`, ...params).map((r) => ({ ...r, label: KIND_LABELS[r.kind] })));
  });

  app.post('/api/time-requests', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const { kind, until_time, reason } = req.body || {};
    if (!['EARLY_START', 'EXTEND'].includes(kind)) throw bad('Type de demande inconnu');
    if (!reason || String(reason).trim().length < 3) throw bad('Indiquez rapidement la raison de votre demande');
    const now = clock(), date = R.localDate(now);
    if (kind === 'EXTEND') {
      if (!/^\d{2}:\d{2}$/.test(until_time || '')) throw bad('Heure de fin souhaitée invalide');
      if (T.toMin(until_time) <= T.localMinutes(now)) throw bad("L'heure de fin souhaitée est déjà passée");
    }
    q.run("DELETE FROM time_requests WHERE employee_id = ? AND date = ? AND kind = ? AND status = 'pending'", req.user.employee_id, date, kind);
    const r = q.run(`INSERT INTO time_requests (company_id, employee_id, date, kind, until_time, reason, status)
      VALUES (?,?,?,?,?,?,'pending')`, req.user.company_id, req.user.employee_id, date, kind, kind === 'EXTEND' ? until_time : null, String(reason).trim().slice(0, 300));
    res.status(201).json(q.get('SELECT * FROM time_requests WHERE id = ?', r.lastInsertRowid));
  });

  app.post('/api/time-requests/:id/justify', auth, (req, res) => {
    const r = q.get('SELECT * FROM time_requests WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!r || r.employee_id !== req.user.employee_id) throw new HttpError(404, 'Demande introuvable');
    if (r.status !== 'to_justify') throw bad('Déjà justifié');
    const reason = String((req.body || {}).reason || '').trim();
    if (reason.length < 3) throw bad('La justification est obligatoire');
    const c = T.forEmployee(company(req.user.company_id), q.get('SELECT * FROM employees WHERE id = ?', r.employee_id));
    // Planning libre : la justification suffit (le mois sera validé en bloc). Validation : le responsable décide.
    // Temps hors planning soumis à accord : la justification ne suffit pas, l'administrateur décide
    const status = c.punch_mode === 'free' && !(c.overtime_approval_only && ['OVERRUN', 'EARLY_START'].includes(r.kind)) ? 'approved' : 'pending';
    q.run('UPDATE time_requests SET reason = ?, status = ? WHERE id = ?', reason.slice(0, 300), status, r.id);
    res.json(q.get('SELECT * FROM time_requests WHERE id = ?', r.id));
  });

  app.post('/api/time-requests/:id/decide', auth, role('admin', 'manager'), (req, res) => {
    const { status, note } = req.body || {};
    if (!['approved', 'refused'].includes(status)) throw bad('Décision inconnue');
    const r = q.get('SELECT * FROM time_requests WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!r) throw new HttpError(404, 'Demande introuvable');
    if (!['pending', 'to_justify'].includes(r.status)) throw bad('Demande déjà traitée');
    q.run("UPDATE time_requests SET status = ?, decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?",
      status, req.user.id, note ? String(note).slice(0, 300) : null, r.id);
    audit(req, 'time_request.decide', { id: r.id, kind: r.kind, status });
    res.json(q.get('SELECT * FROM time_requests WHERE id = ?', r.id));
  });

  app.get('/api/time-requests/count', auth, role('admin', 'manager'), (req, res) => {
    res.json({ pending: q.get("SELECT COUNT(*) AS n FROM time_requests WHERE company_id = ? AND status = 'pending'", req.user.company_id).n
      + q.get("SELECT COUNT(*) AS n FROM punch_fix_requests WHERE company_id = ? AND status = 'pending'", req.user.company_id).n });
  });

  // ---------- Oubli de badgeage : le salarié demande la correction, le responsable l'accepte ----------
  db.exec(`CREATE TABLE IF NOT EXISTS punch_fix_requests (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('in','out')), ts TEXT NOT NULL, reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','refused')),
    punch_id INTEGER, decided_by INTEGER, decided_at TEXT, decision_note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const FIX_LABEL = { in: 'Arrivée oubliée', out: 'Départ oublié' };
  app.post('/api/punch-fix', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const b = req.body || {};
    if (!['in', 'out'].includes(b.type)) throw bad('Indiquez s\'il s\'agit de l\'arrivée ou du départ');
    if (!isDate(b.date) || !/^\d{2}:\d{2}$/.test(b.time || '')) throw bad('Jour ou heure invalide');
    const ts = new Date(`${b.date}T${b.time}:00+04:00`);
    if (Number.isNaN(ts.getTime()) || ts > clock()) throw bad('L\'heure indiquée est dans le futur');
    if (b.date < R.addDays(R.localDate(clock()), -62)) throw bad('Oubli trop ancien : voyez directement avec le service RH');
    const reason = String(b.reason || '').trim();
    if (reason.length < 3) throw bad('Indiquez rapidement ce qui s\'est passé');
    q.run("DELETE FROM punch_fix_requests WHERE employee_id = ? AND status = 'pending' AND type = ? AND substr(ts, 1, 10) = substr(?, 1, 10)", req.user.employee_id, b.type, ts.toISOString());
    const r = q.run('INSERT INTO punch_fix_requests (company_id, employee_id, type, ts, reason) VALUES (?,?,?,?,?)', req.user.company_id, req.user.employee_id, b.type, ts.toISOString(), reason.slice(0, 300));
    const e = q.get('SELECT first_name, last_name FROM employees WHERE id = ?', req.user.employee_id);
    push?.toRh?.(req.user.company_id, req.user.employee_id, { title: 'Oubli de badgeage à corriger', body: `${e.first_name} ${e.last_name} : ${FIX_LABEL[b.type].toLowerCase()} le ${b.date.split('-').reverse().join('/')} à ${b.time}`, url: '/#/temps-salaries', tag: 'badgeage' });
    audit(req, 'punch_fix.request', { id: Number(r.lastInsertRowid), type: b.type, ts: ts.toISOString() });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.get('/api/punch-fix', auth, (req, res) => {
    const mine = req.user.role === 'employee' || req.query.mine;
    if (mine && !req.user.employee_id) return res.json([]);
    const rows = q.all(`SELECT f.*, e.first_name, e.last_name FROM punch_fix_requests f JOIN employees e ON e.id = f.employee_id
      WHERE f.company_id = ? ${mine ? 'AND f.employee_id = ?' : ''} ${req.query.status ? 'AND f.status = ?' : ''} ORDER BY f.ts DESC LIMIT 200`,
    req.user.company_id, ...(mine ? [req.user.employee_id] : []), ...(req.query.status ? [String(req.query.status)] : []));
    res.json(rows.map((r) => ({ ...r, label: FIX_LABEL[r.type] })));
  });
  app.post('/api/punch-fix/:id/decide', auth, role('admin', 'manager'), (req, res) => {
    const { status, note } = req.body || {};
    if (!['approved', 'refused'].includes(status)) throw bad('Décision inconnue');
    const f = q.get("SELECT * FROM punch_fix_requests WHERE id = ? AND company_id = ? AND status = 'pending'", Number(req.params.id), req.user.company_id);
    if (!f) throw new HttpError(404, 'Demande introuvable ou déjà traitée');
    let punchId = null;
    if (status === 'approved') {
      punchId = Number(q.run(`INSERT INTO punches (company_id, employee_id, type, ts, in_zone, source, note, created_by) VALUES (?,?,?,?,1,'correction',?,?)`,
        f.company_id, f.employee_id, f.type, f.ts, `Oubli signalé par le salarié : ${f.reason}`.slice(0, 300), req.user.id).lastInsertRowid);
    }
    q.run("UPDATE punch_fix_requests SET status = ?, punch_id = ?, decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?",
      status, punchId, req.user.id, note ? String(note).slice(0, 300) : null, f.id);
    push?.toEmployee(f.employee_id, { title: status === 'approved' ? 'Badgeage corrigé' : 'Correction de badgeage refusée', body: status === 'approved' ? `${FIX_LABEL[f.type]} ajouté à vos heures.` : (note ? String(note).slice(0, 120) : 'Voyez avec votre responsable.'), url: '/#/temps', tag: 'badgeage' });
    audit(req, 'punch_fix.decide', { id: f.id, status });
    res.json({ ok: true });
  });

  // ---------- Prévu / réalisé ----------
  function attendanceRow(emp, c, from, to) {
    c = T.forEmployee(c, emp);
    const tol = c.punch_tolerance_min;
    const shifts = q.all('SELECT * FROM shifts WHERE employee_id = ? AND published = 1 AND date BETWEEN ? AND ? ORDER BY date, start_time', emp.id, from, to);
    const paired = pairPunches(punchesBetween(emp.id, from, to));
    const anomalies = paired.anomalies;
    const intervals = deductBreaks(paired.intervals, breaksBetween(emp.id, from, to));
    const reqs = q.all('SELECT * FROM time_requests WHERE employee_id = ? AND date BETWEEN ? AND ? ORDER BY id', emp.id, from, to);
    const leaves = absencesOf(emp.id, from, to);
    // Journée en cours : arrivée badgée sans départ encore, ce n'est pas un oubli
    const todayL = R.localDate(clock());
    const last = q.get('SELECT * FROM punches WHERE employee_id = ? ORDER BY ts DESC LIMIT 1', emp.id);
    const live = last && last.type === 'in' && R.localDate(last.ts) === todayL && todayL >= from && todayL <= to ? last : null;
    if (live) {
      const i = anomalies.findIndex((a) => a.ts === live.ts && a.issue === 'Entrée sans sortie');
      if (i >= 0) anomalies.splice(i, 1);
    }
    const vals = new Set(q.all("SELECT ref FROM time_validations WHERE employee_id = ? AND scope = 'day' AND ref BETWEEN ? AND ?", emp.id, from, to).map((v) => v.ref));
    const days = [];
    const caps = capsBetween(emp.id, from, to) || {};
    for (let d = from; d <= to; d = R.addDays(d, 1)) {
      const sh = shifts.filter((s) => s.date === d);
      const iv = intervals.filter((i) => i.date === d);
      const leave = leaves.find((l) => d >= l.start_date && d <= l.end_date);
      const shiftMin = sh.reduce((s, x) => s + (T.toMin(x.end_time) - T.toMin(x.start_time) - x.break_minutes), 0);
      const liveMin = live && d === todayL ? Math.max(0, Math.round((clock() - new Date(live.ts)) / 60000)) : 0;
      const actual = iv.reduce((s, i) => s + i.minutes, 0) + liveMin;
      // Congé ou arrêt sur un jour planifié : les heures prévues sont couvertes par l'absence, pas un écart
      const absent = leave && !actual;
      const planned = absent ? 0 : shiftMin;
      const breakDeducted = iv.reduce((s, i) => s + (i.break_deducted || 0), 0);
      const rq = reqs.filter((r) => r.date === d);
      const anomaly = anomalies.some((a) => R.localDate(a.ts) === d);
      const todayStr = todayL;
      // Journée d'aujourd'hui terminée (départ badgé, fin du planning passée) : traitée comme un jour passé
      const nowMin = T.localMinutes(clock());
      const lastEnd = sh.length ? Math.max(...sh.map((x) => T.toMin(x.end_time))) : 0;
      const doneToday = d === todayStr && !liveMin && iv.length > 0 && nowMin >= lastEnd;
      const past = d < todayStr || doneToday;
      // Règle « hors planning compté seulement après accord » : l'écart se calcule sur le temps compté
      const counted = caps[d] != null ? Math.min(actual, caps[d]) : actual;
      const diff = !past || absent ? null : counted - planned; // jour à venir, en cours ou d'absence : pas d'écart
      // Retard ou départ anticipé justifié et accepté : ce n'est plus un écart à traiter
      const excused = rq.filter((r) => r.status === 'approved' && r.kind === 'LATE').reduce((s, r) => s + (r.minutes || 0), 0);
      const open = rq.filter((r) => r.status === 'to_justify' || r.status === 'pending' || r.status === 'refused');
      const weekend = [0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay());
      let status = 'ok';
      if (absent) status = sh.length || !weekend ? 'absence' : 'repos';
      else if (!sh.length && !iv.length && !liveMin) status = 'repos';
      else if (open.some((r) => r.status === 'to_justify')) status = 'a_justifier';
      else if (vals.has(d)) status = 'valide';
      else if (d > todayStr) status = 'a_venir';
      else if (d === todayStr && !doneToday) status = 'en_cours';
      else if (Math.abs((diff ?? 0) + (diff < 0 ? Math.min(excused, -diff) : 0)) > tol || anomaly || open.length) status = 'ecart';
      days.push({
        date: d, planned_minutes: planned, actual_minutes: actual, diff_minutes: diff, status, anomaly,
        uncounted_minutes: caps[d] != null && past ? Math.max(0, actual - caps[d]) : 0, counted_minutes: counted,
        leave: leave ? leave.type : null, leave_pending: Boolean(leave?.pending), absence_minutes: absent ? shiftMin : 0, validated: vals.has(d), break_deducted: breakDeducted,
        planned: sh.map((s) => `${s.start_time}–${s.end_time}`), live_since: liveMin ? T.toHHMM(T.localMinutes(live.ts)) : null,
        actual: iv.map((i) => `${T.toHHMM(T.localMinutes(i.start))}–${T.toHHMM(T.localMinutes(i.end))}`),
        requests: rq.map((r) => ({ id: r.id, kind: r.kind, label: KIND_LABELS[r.kind], minutes: r.minutes, until_time: r.until_time, reason: r.reason, status: r.status })),
      });
    }
    return {
      employee: { id: emp.id, first_name: emp.first_name, last_name: emp.last_name, site_id: emp.site_id, weekly_hours: emp.weekly_hours },
      days,
      draft_shifts: q.get('SELECT COUNT(*) AS n FROM shifts WHERE employee_id = ? AND published = 0 AND date BETWEEN ? AND ?', emp.id, from, to).n,
      planned_minutes: days.reduce((s, d) => s + d.planned_minutes, 0),
      actual_minutes: days.reduce((s, d) => s + d.actual_minutes, 0),
      absence_minutes: days.reduce((s, d) => s + d.absence_minutes, 0),
      to_validate: days.filter((d) => d.status === 'ecart').length,
      to_justify: days.filter((d) => d.status === 'a_justifier').length,
      uncounted_minutes: days.reduce((s, d) => s + d.uncounted_minutes, 0),
    };
  }

  app.get('/api/attendance', auth, (req, res) => {
    const c = company(req.user.company_id);
    const mgr = req.user.role !== 'employee';
    const ws = weekStart(isDate(req.query.week) ? req.query.week : R.localDate(clock()));
    const we = R.addDays(ws, 6);
    let emps;
    if (!mgr) emps = [ownEmployee(req, req.user.employee_id)];
    else if (req.query.employee_id) emps = [canSeeEmployee(req, req.query.employee_id)];
    else emps = q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 ORDER BY last_name', c.id);
    const month = we.slice(0, 7);
    res.json({
      week: ws, punch_mode: c.punch_mode, overtime_mode: c.overtime_mode, tolerance: c.punch_tolerance_min,
      rows: emps.map((e) => ({
        ...attendanceRow(e, c, ws, we),
        rcc_balance_minutes: T.forEmployee(c, e).overtime_mode === 'rcc' ? rccBalance(e, c).balance_minutes : null,
        overtime_mode: T.forEmployee(c, e).overtime_mode, punch_mode: T.forEmployee(c, e).punch_mode,
        month, month_validated: Boolean(q.get("SELECT 1 FROM time_validations WHERE employee_id = ? AND scope = 'month' AND ref = ?", e.id, month)),
      })),
    });
  });

  app.post('/api/attendance/validate', auth, role('admin', 'manager'), (req, res) => {
    const items = (req.body || {}).items;
    if (!Array.isArray(items) || !items.length) throw bad('Rien à valider');
    let n = 0;
    db.exec('BEGIN');
    try {
      for (const it of items) {
        ownEmployee(req, it.employee_id);
        if (!['day', 'month'].includes(it.scope)) throw bad('Portée inconnue');
        if (it.scope === 'day' ? !isDate(it.ref) : !isPeriod(it.ref)) throw bad('Référence invalide');
        const open = it.scope === 'day'
          ? q.get("SELECT COUNT(*) AS n FROM time_requests WHERE employee_id = ? AND date = ? AND status = 'to_justify'", it.employee_id, it.ref).n
          : q.get("SELECT COUNT(*) AS n FROM time_requests WHERE employee_id = ? AND substr(date,1,7) = ? AND status = 'to_justify'", it.employee_id, it.ref).n;
        if (open) throw bad('Un retard ou un dépassement attend encore la justification du salarié');
        // Valider une journée accepte aussi les demandes en attente de ce jour
        if (it.scope === 'day') {
          q.run("UPDATE time_requests SET status = 'approved', decided_by = ?, decided_at = datetime('now') WHERE employee_id = ? AND date = ? AND status = 'pending'", req.user.id, it.employee_id, it.ref);
        }
        q.run('INSERT OR IGNORE INTO time_validations (company_id, employee_id, scope, ref, validated_by) VALUES (?,?,?,?,?)',
          req.user.company_id, it.employee_id, it.scope, it.ref, req.user.id);
        n++;
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'time.validate', { count: n });
    res.json({ validated: n });
  });

  // ---------- Compteur de repos compensateur ----------
  function recupHours(emp, l) {
    if (l.hours != null) return l.hours;
    return Math.round(R.workingDaysOuvrables(l.start_date, l.end_date) * emp.weekly_hours / 5 * 100) / 100;
  }

  function rccBalance(emp, c, now = clock()) {
    c = T.forEmployee(c, emp);
    const today = R.localDate(now);
    const since = [c.rcc_since || emp.start_date, emp.start_date].sort().pop();
    const fromWeek = weekStart(since);
    const weeks = weeklySummary(punchesBetween(emp.id, fromWeek, today), emp.weekly_hours, { tier1Hours: c.ot_tier1_hours, breakByDate: breaksBetween(emp.id, fromWeek, today), capByDate: capsBetween(emp.id, fromWeek, today) }).weeks
      .filter((w) => w.week >= fromWeek && w.weekEnd < today);
    // Plafond annuel d'heures remplaçables par du repos (convention) : au-delà, les heures sont payées
    const split = T.splitRcc(weeks, c.rcc_max_hours_year, c.rcc_equivalence, c.rcc_rate);
    const credits = weeks.map((w) => ({ week: w.week, overtime25: w.overtime25, overtime50: w.overtime50, ...split.get(w.week), minutes: split.get(w.week).rcc_minutes }))
      .filter((w) => w.minutes || w.paid25 || w.paid50);
    const year = today.slice(0, 4);
    const convertedYear = credits.filter((w) => R.addDays(w.week, 6).startsWith(year)).reduce((s, w) => s + w.converted, 0);
    const taken = q.all("SELECT * FROM leave_requests WHERE employee_id = ? AND type = 'RECUP' AND status = 'approved' AND start_date >= ?", emp.id, since)
      .map((l) => ({ id: l.id, start_date: l.start_date, end_date: l.end_date, minutes: Math.round(recupHours(emp, l) * 60) }));
    const pending = q.all("SELECT * FROM leave_requests WHERE employee_id = ? AND type = 'RECUP' AND status = 'pending'", emp.id)
      .reduce((s, l) => s + Math.round(recupHours(emp, l) * 60), 0);
    const adjustments = q.all('SELECT * FROM rcc_adjustments WHERE employee_id = ? ORDER BY date', emp.id);
    const balance = credits.reduce((s, w) => s + w.minutes, 0) - taken.reduce((s, t) => s + t.minutes, 0) + adjustments.reduce((s, a) => s + a.minutes, 0);
    return { since, credits, taken, adjustments, pending_minutes: pending, balance_minutes: balance,
      cap_hours: c.rcc_equivalence === 'annualise' ? null : c.rcc_max_hours_year, equivalence: c.rcc_equivalence || 'majore', rate: c.rcc_rate, converted_year_hours: Math.round(convertedYear * 100) / 100 };
  }

  // ---------- Exceptions individuelles aux règles de temps ----------
  // Ex. : heures sup en repos compensateur pour tous, sauf certains salariés payés ; planning libre pour quelques-uns.
  app.get('/api/time-rules/exceptions', auth, role('admin'), (req, res) => {
    const c = company(req.user.company_id);
    // Une exception identique à la règle générale n'en est plus une
    q.run('UPDATE employees SET overtime_mode_override = NULL WHERE company_id = ? AND overtime_mode_override = ?', c.id, c.overtime_mode);
    q.run('UPDATE employees SET punch_mode_override = NULL WHERE company_id = ? AND punch_mode_override = ?', c.id, c.punch_mode);
    q.run('UPDATE employees SET proposal_mode_override = NULL WHERE company_id = ? AND proposal_mode_override = ?', c.id, c.proposal_mode);
    res.json({ overtime_mode: c.overtime_mode, punch_mode: c.punch_mode, punch_both: Boolean(c.punch_both), overtime_both: Boolean(c.overtime_both), proposal_mode: c.proposal_mode, punch_other_site: c.punch_other_site,
      employees: q.all(`SELECT id, first_name, last_name, job_title, overtime_mode_override, punch_mode_override, proposal_mode_override, punch_anysite, punch_site_override FROM employees
        WHERE company_id = ? AND active = 1 ORDER BY last_name, first_name`, c.id) });
  });

  app.put('/api/time-rules/exceptions', auth, role('admin'), (req, res) => {
    const c = company(req.user.company_id), b = req.body || {};
    // Nouveau format : la règle de chaque salarié, écrite en clair ({ id, overtime, punch, proposal, anysite })
    if (Array.isArray(b.rows)) {
      const pick = (v, ok) => (ok.includes(v) ? v : null);
      b.overtime = []; b.punch = []; b.proposal = []; b.anysite = [];
      for (const r of b.rows) {
        if (pick(r.overtime, ['pay', 'rcc']) && r.overtime !== c.overtime_mode) b.overtime.push(r.id);
        if (pick(r.punch, ['free', 'validation']) && r.punch !== c.punch_mode) b.punch.push(r.id);
        if (pick(r.proposal, ['approval', 'inform']) && r.proposal !== c.proposal_mode) b.proposal.push(r.id);
        if (r.anysite) b.anysite.push(r.id);
        if (['own', 'validate', 'all'].includes(r.site)) (b.site = b.site || {})[r.id] = r.site === c.punch_other_site ? null : r.site;
      }
    }
    if (!c.overtime_both) b.overtime = [];
    const ids = (x) => new Set((Array.isArray(x) ? x : []).map(Number));
    const ot = ids(b.overtime), pm = c.punch_both ? ids(b.punch) : new Set(), pr = ids(b.proposal);
    const prOther = c.proposal_mode === 'inform' ? 'approval' : 'inform';
    const any = ids(b.anysite);
    const otOther = c.overtime_mode === 'rcc' ? 'pay' : 'rcc', pmOther = c.punch_mode === 'free' ? 'validation' : 'free';
    const today = R.localDate(clock());
    for (const e of q.all('SELECT id, overtime_mode_override, rcc_since FROM employees WHERE company_id = ? AND active = 1', c.id)) {
      const newOt = ot.has(e.id) ? otOther : null;
      const since = newOt === 'rcc' ? (e.overtime_mode_override === 'rcc' && e.rcc_since ? e.rcc_since : today) : null;
      q.run('UPDATE employees SET overtime_mode_override = ?, punch_mode_override = ?, rcc_since = ?, proposal_mode_override = ?, punch_anysite = ? WHERE id = ?',
        newOt, pm.has(e.id) ? pmOther : null, since, pr.has(e.id) ? prOther : null, any.has(e.id) ? 1 : 0, e.id);
    }
    if (b.site) for (const [id, v] of Object.entries(b.site)) q.run('UPDATE employees SET punch_site_override = ?, punch_anysite = 0 WHERE id = ? AND company_id = ?', v, Number(id), c.id);
    q.run('UPDATE employees SET punch_site_override = NULL WHERE company_id = ? AND punch_site_override = ?', c.id, c.punch_other_site);
    audit(req, 'time_rules.exceptions', { overtime: [...ot], punch: [...pm], proposal: [...pr], anysite: [...any], site: b.site || null });
    res.json({ ok: true });
  });

  app.get('/api/rcc', auth, (req, res) => {
    const emp = canSeeEmployee(req, req.query.employee_id || req.user.employee_id);
    const c = T.forEmployee(company(req.user.company_id), emp);
    res.json({ overtime_mode: c.overtime_mode, ...rccBalance(emp, c) });
  });

  app.post('/api/rcc/adjust', auth, role('admin'), (req, res) => {
    const { employee_id, minutes, note } = req.body || {};
    const emp = ownEmployee(req, employee_id);
    if (!Number.isInteger(minutes) || !minutes || Math.abs(minutes) > 100 * 60) throw bad('Ajustement invalide (en minutes)');
    if (!note || String(note).trim().length < 3) throw bad("Motif de l'ajustement obligatoire");
    q.run('INSERT INTO rcc_adjustments (company_id, employee_id, date, minutes, note, created_by) VALUES (?,?,?,?,?,?)',
      req.user.company_id, emp.id, R.localDate(clock()), minutes, String(note).trim().slice(0, 200), req.user.id);
    audit(req, 'rcc.adjust', { employee_id: emp.id, minutes });
    res.status(201).json(rccBalance(emp, company(req.user.company_id)));
  });

  // Annuler un ajustement du compteur (erreur de saisie) : la trace reste dans le journal d'audit
  app.delete('/api/rcc/adjust/:id', auth, role('admin'), (req, res) => {
    const a = q.get('SELECT * FROM rcc_adjustments WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!a) throw new HttpError(404, 'Ajustement introuvable');
    q.run('DELETE FROM rcc_adjustments WHERE id = ?', a.id);
    audit(req, 'rcc.adjust_cancel', { employee_id: a.employee_id, minutes: a.minutes, note: a.note });
    const emp = ownEmployee(req, a.employee_id);
    res.json(rccBalance(emp, company(req.user.company_id)));
  });

  // ---------- Acquisition des congés payés ----------
  function accrualFor(emp, c, period) {
    const { start, end } = R.payPeriodBounds(period, c.period_end_day);
    if (emp.contract_type === 'STAGE' || emp.start_date > end || (emp.end_date && emp.end_date < start)) return null;
    const leaves = q.all("SELECT * FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND type IN ('SANS_SOLDE','MALADIE') AND end_date >= ? AND start_date <= ?", emp.id, start, end);
    // Accident du travail, maladie professionnelle, accident de trajet, maternité, paternité : assimilés à du travail effectif pour les CP
    const asWork = ['accident_travail', 'maladie_pro', 'accident_trajet', 'maternite', 'paternite'];
    const days = (type) => leaves.filter((l) => l.type === type && !(type === 'MALADIE' && asWork.includes(l.arret_kind)))
      .reduce((s, l) => s + R.workingDaysOuvrables(l.start_date < start ? start : l.start_date, l.end_date > end ? end : l.end_date), 0);
    const ss = days('SANS_SOLDE'), mal = days('MALADIE');
    // Convention (ex. 1516, art. 12) : la maladie indemnisée à taux plein compte comme du travail effectif pour les CP
    let fullPaid = 0;
    if (c.cp_sick_full_paid && mal) {
      const calOverlap = (a, b) => q.all("SELECT start_date, end_date FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND type = 'MALADIE' AND COALESCE(arret_kind, 'maladie') = 'maladie' AND end_date >= ? AND start_date <= ?", emp.id, a, b)
        .reduce((n, l) => n + Math.max(0, daysBetween(l.start_date < a ? a : l.start_date, l.end_date > b ? b : l.end_date) + 1), 0);
      const seniority = daysBetween(emp.start_date, start) / 365.25;
      const remaining = Math.max(0, T.sickFullPayDays(seniority) - calOverlap(R.addDays(start, -365), R.addDays(start, -1)));
      const calPeriod = calOverlap(start, end);
      fullPaid = calPeriod ? Math.round(mal * Math.min(calPeriod, remaining) / calPeriod * 100) / 100 : 0;
    }
    return { days: T.cpAccrual({ start, end, empStart: emp.start_date, empEnd: emp.end_date, sansSoldeDays: ss, maladieDays: mal - fullPaid, perMonth: c.cp_per_month }), sans_solde: ss, maladie: mal, maladie_plein_tarif: fullPaid };
  }

  /** Enregistre (ou recalcule) l'acquisition d'une période ; le solde est ajusté de la différence. */
  function applyAccruals(companyId, period) {
    const c = company(companyId);
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', companyId);
    let changed = 0;
    db.exec('BEGIN');
    try {
      for (const e of emps) {
        const a = accrualFor(e, c, period);
        const prev = q.get('SELECT days FROM leave_accruals WHERE employee_id = ? AND period = ?', e.id, period);
        if (!a) continue;
        const delta = Math.round((a.days - (prev?.days || 0)) * 100) / 100;
        if (prev && !delta) continue;
        q.run(`INSERT INTO leave_accruals (company_id, employee_id, period, days, detail) VALUES (?,?,?,?,?)
          ON CONFLICT(employee_id, period) DO UPDATE SET days = excluded.days, detail = excluded.detail, computed_at = datetime('now')`,
        companyId, e.id, period, a.days, JSON.stringify({ sans_solde: a.sans_solde, maladie: a.maladie }));
        if (delta) q.run('UPDATE employees SET leave_balance_days = round(leave_balance_days + ?, 2) WHERE id = ?', delta, e.id);
        changed++;
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    return changed;
  }

  /** Dernière période de paie close à la date du jour. */
  function lastClosedPeriod(c, now = clock()) {
    const d = R.localDate(now);
    let [y, m] = d.split('-').map(Number);
    if (Number(d.slice(8)) <= c.period_end_day) { m -= 1; if (!m) { m = 12; y -= 1; } }
    return `${y}-${String(m).padStart(2, '0')}`;
  }

  /** Acquisition automatique : la dernière période close est enregistrée (et recalculée si besoin). */
  function syncAccruals(companyId) {
    return applyAccruals(companyId, lastClosedPeriod(company(companyId)));
  }

  app.get('/api/leave-accruals/:period', auth, role('admin', 'manager'), (req, res) => {
    if (!isPeriod(req.params.period)) throw bad('Période invalide');
    const c = company(req.user.company_id);
    const emps = q.all('SELECT * FROM employees WHERE company_id = ? ORDER BY last_name', c.id);
    res.json(emps.map((e) => {
      const a = accrualFor(e, c, req.params.period);
      const rec = q.get('SELECT days, computed_at FROM leave_accruals WHERE employee_id = ? AND period = ?', e.id, req.params.period);
      return a && { employee_id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, computed: a.days, recorded: rec?.days ?? null, recorded_at: rec?.computed_at ?? null };
    }).filter(Boolean));
  });

  app.post('/api/leave-accruals/:period', auth, role('admin'), (req, res) => {
    if (!isPeriod(req.params.period)) throw bad('Période invalide');
    const n = applyAccruals(req.user.company_id, req.params.period);
    audit(req, 'leave.accrual', { period: req.params.period, changed: n });
    res.json({ changed: n });
  });

  app.get('/api/my-accruals', auth, (req, res) => {
    if (!req.user.employee_id) return res.json([]);
    res.json(q.all('SELECT period, days FROM leave_accruals WHERE employee_id = ? ORDER BY period DESC LIMIT 12', req.user.employee_id));
  });

  // ---------- Absences de l'équipe (sans le motif : donnée potentiellement médicale) ----------
  app.get('/api/absences/team', auth, (req, res) => {
    const from = isDate(req.query.from) ? req.query.from : R.localDate(clock());
    const to = isDate(req.query.to) ? req.query.to : R.addDays(from, 30);
    const mgr = req.user.role !== 'employee';
    const rows = q.all(`SELECT l.employee_id, l.start_date, l.end_date, l.type, e.first_name, e.last_name, e.job_title, s.name AS site_name
      FROM leave_requests l JOIN employees e ON e.id = l.employee_id LEFT JOIN sites s ON s.id = e.site_id
      WHERE l.company_id = ? AND l.status = 'approved' AND e.active = 1 AND e.hors_effectif = 0 AND l.end_date >= ? AND l.start_date <= ?
      ORDER BY l.start_date, e.last_name`, req.user.company_id, from, to);
    res.json(rows.map(({ type, ...r }) => (mgr ? { ...r, type } : r)));
  });

  // ---------- Agenda d'équipe (vue mois façon agenda) ----------
  // Absences de tous (sans motif pour les salariés), jours fériés, événements de la communauté, et ses propres créneaux.
  app.get('/api/team-calendar', auth, (req, res) => {
    const from = isDate(req.query.from) ? req.query.from : R.localDate(clock()).slice(0, 8) + '01';
    let to = isDate(req.query.to) ? req.query.to : R.addDays(from, 41);
    if (to < from) throw bad('Période invalide');
    if (R.addDays(from, 62) < to) to = R.addDays(from, 62);
    const mgr = req.user.role !== 'employee';
    const absences = q.all(`SELECT l.id, l.employee_id, l.start_date, l.end_date, l.type, l.status, e.first_name, e.last_name, e.site_id
      FROM leave_requests l JOIN employees e ON e.id = l.employee_id
      WHERE l.company_id = ? AND e.active = 1 AND e.hors_effectif = 0 AND l.end_date >= ? AND l.start_date <= ?
        AND (l.status = 'approved' OR (l.status = 'pending' AND (? OR l.employee_id = ?)))
      ORDER BY l.start_date, e.last_name`, req.user.company_id, from, to, mgr ? 1 : 0, req.user.employee_id || -1)
      .map(({ type, ...a }) => (mgr || a.employee_id === req.user.employee_id ? { ...a, type } : a));
    const holidays = [];
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
      for (const [date, name] of Object.entries(R.holidays(y))) if (date >= from && date <= to) holidays.push({ date, name });
    }
    const site = q.get('SELECT site_id FROM employees WHERE id = ?', req.user.employee_id || -1)?.site_id;
    const events = q.all(`SELECT p.id, p.title, p.event_at, p.location, p.kind, p.site_id, r.answer AS rsvp FROM posts p
      LEFT JOIN post_rsvps r ON r.post_id = p.id AND r.user_id = ?
      WHERE p.company_id = ? AND p.status = 'published' AND p.event_at IS NOT NULL AND substr(p.event_at, 1, 10) BETWEEN ? AND ?
      ORDER BY p.event_at`, req.user.id, req.user.company_id, from, to).filter((p) => mgr || !p.site_id || p.site_id === site);
    const shifts = req.user.employee_id ? q.all(`SELECT id, date, start_time, end_time, label, published FROM shifts
      WHERE employee_id = ? AND date BETWEEN ? AND ? AND (published = 1 OR proposed_by = ?) ORDER BY date, start_time`, req.user.employee_id, from, to, req.user.id) : [];
    res.json({ from, to, absences, holidays: holidays.sort((a, b) => a.date.localeCompare(b.date)), events, shifts });
  });

  // ---------- Organigramme ----------
  const levelFromTitle = require('../lib/orgread').levelFromTitle;
  /** Autres postes d'une personne dans l'organigramme (responsable et site vérifiés). */
  function orgExtra(json, ids, sites) {
    let a = []; try { a = JSON.parse(json || '[]'); } catch { /* vide */ }
    return (Array.isArray(a) ? a : []).map((x) => ({ job_title: x.job_title || null, department: x.department || null, org_level: x.org_level || null,
      manager_id: ids.has(x.manager_id) ? x.manager_id : null, site_id: sites.has(x.site_id) ? x.site_id : null, site_name: sites.get(x.site_id) || null }));
  }
  function orgNodes(req, forDownload) {
    const admin = req.user.role === 'admin';
    const rows = q.all(`SELECT e.id, e.first_name, e.last_name, e.job_title, e.department, e.manager_id, e.phone_pro, e.email_pro,
      e.contact_visibility, e.site_id, e.org_level, e.org_extra, s.name AS site_name FROM employees e LEFT JOIN sites s ON s.id = e.site_id
      WHERE e.company_id = ? AND e.active = 1 AND (e.hors_effectif = 0 OR e.org_level = 'direction') ORDER BY e.last_name`, req.user.company_id);
    const ids = new Set(rows.map((r) => r.id));
    const sites = new Map(q.all('SELECT id, name FROM sites WHERE company_id = ?', req.user.company_id).map((x) => [x.id, x.name]));
    return rows.map((r) => {
      const self = r.id === req.user.employee_id;
      // Coordonnées professionnelles : toujours visibles des collègues (jamais de coordonnées personnelles)
      const show = true;
      return {
        id: r.id, first_name: r.first_name, last_name: r.last_name, job_title: r.job_title, department: r.department,
        site_id: r.site_id, site_name: r.site_name, org_level: r.org_level || levelFromTitle(r.job_title), level_guessed: !r.org_level, manager_id: ids.has(r.manager_id) ? r.manager_id : null,
        phone: show ? r.phone_pro : null, email: show ? r.email_pro : null, extra: orgExtra(r.org_extra, ids, sites),
      };
    });
  }

  app.get('/api/orgchart', auth, (req, res) => res.json(orgNodes(req, false)));
  // Regroupement des services en structures (ex. CFA, organisme de formation) et liste des sites, pour la vue « services × sites »
  app.get('/api/orgchart-layout', auth, (req, res) => {
    const c = company(req.user.company_id);
    let structures = {}; try { structures = JSON.parse(c.org_structures || '{}'); } catch { /* vide */ }
    res.json({ structures, sites: q.all('SELECT id, name, siret FROM sites WHERE company_id = ? ORDER BY name', c.id), company_siret: c.siret || null, views: orgViews(c) });
  });
  /** Vues de l'organigramme montrées à l'équipe, et vue par défaut (choix de l'administrateur). */
  const ORG_VIEWS = ['officiel', 'grid', 'etab']; // la vue « Hiérarchie » a été retirée
  try { q.run('ALTER TABLE companies ADD COLUMN org_views TEXT'); } catch { /* déjà présente */ }
  function orgViews(c) {
    let v = {}; try { v = JSON.parse(c.org_views || '{}'); } catch { v = {}; }
    const visible = (Array.isArray(v.visible) ? v.visible : ORG_VIEWS).filter((x) => ORG_VIEWS.includes(x) && (x !== 'officiel' || c.orgchart_key));
    const list = visible.length ? visible : ['grid'];
    return { visible: list, default: list.includes(v.default) ? v.default : list[0] };
  }
  app.put('/api/orgchart-views', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const visible = (Array.isArray(b.visible) ? b.visible : []).filter((x) => ORG_VIEWS.includes(x));
    if (!visible.length) throw bad('Gardez au moins une vue visible');
    q.run('UPDATE companies SET org_views = ? WHERE id = ?', JSON.stringify({ visible, default: visible.includes(b.default) ? b.default : visible[0] }), req.user.company_id);
    audit(req, 'orgchart.views', { visible });
    res.json(orgViews(company(req.user.company_id)));
  });
  app.put('/api/orgchart-layout', auth, role('admin'), (req, res) => {
    const b = (req.body || {}).structures || {};
    const out = {};
    for (const [svc, st] of Object.entries(b).slice(0, 60)) { const k = String(svc).trim().slice(0, 80), v = String(st || '').trim().slice(0, 80); if (k && v) out[k] = v; }
    q.run('UPDATE companies SET org_structures = ? WHERE id = ?', JSON.stringify(out), req.user.company_id);
    audit(req, 'orgchart.layout', { services: Object.keys(out).length });
    res.json({ structures: out });
  });

  app.put('/api/me/contact', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const { phone_pro, email_pro } = req.body || {};
    if (phone_pro && !/^[+0-9 .()-]{6,20}$/.test(phone_pro)) throw bad('Numéro de téléphone invalide');
    if (email_pro && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email_pro)) throw bad('Adresse e-mail invalide');
    const e = ownEmployee(req, req.user.employee_id);
    q.run("UPDATE employees SET phone_pro = ?, email_pro = ?, contact_visibility = 'all' WHERE id = ?",
      phone_pro !== undefined ? (phone_pro || null) : e.phone_pro, email_pro !== undefined ? (String(email_pro || '').trim().slice(0, 120) || null) : e.email_pro,
      e.id);
    res.json({ ok: true });
  });

  app.get('/api/orgchart.pdf', auth, async (req, res, next) => {
    try {
      const nodes = orgNodes(req, true);
      const c = company(req.user.company_id);
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
      // Les polices standard PDF ne connaissent que l'alphabet latin courant
      const safe = (t) => String(t ?? '').replace(/[–—]/g, '-').replace(/[^\x20-\x7E -ÿ’€]/g, '');
      const bordeaux = rgb(0.45, 0.09, 0.16), brown = rgb(0.42, 0.29, 0.2), grey = rgb(0.35, 0.35, 0.35);
      let page, y;
      const newPage = () => {
        page = pdf.addPage([595, 842]); y = 790;
        page.drawText(safe(`${c.name} - Organigramme`), { x: 40, y: 805, size: 16, font: bold, color: bordeaux });
        page.drawText(safe(`Édité le ${R.localDate(clock()).split('-').reverse().join('/')}`), { x: 40, y: 790, size: 9, font, color: grey });
        y = 765;
      };
      newPage();
      const disp = expandOrg(nodes);
      const children = (key) => disp.filter((n) => n.parent_key === key);
      const draw = (n, depth) => {
        if (y < 60) newPage();
        const x = 40 + depth * 22;
        if (depth) page.drawLine({ start: { x: x - 12, y: y + 4 }, end: { x: x - 3, y: y + 4 }, thickness: 0.8, color: brown });
        page.drawText(safe(`${n.first_name} ${n.last_name.toUpperCase()}`), { x, y, size: 11, font: bold });
        const sub = [n.job_title, n.extra?.length ? n.department : null, n.site_name].filter(Boolean).join(' · ');
        if (sub) page.drawText(safe(sub), { x, y: y - 12, size: 9, font, color: brown });
        const contact = [n.phone, n.email].filter(Boolean).join('   ');
        if (contact) page.drawText(safe(contact), { x, y: y - 23, size: 8.5, font, color: grey });
        y -= contact ? 36 : 26;
        for (const ch of children(n.key)) draw(ch, depth + 1);
      };
      for (const root of children(null)) draw(root, 0);
      audit(req, 'orgchart.download', null);
      res.set('Content-Type', 'application/pdf').set('Content-Disposition', 'attachment; filename="organigramme.pdf"').send(Buffer.from(await pdf.save()));
    } catch (err) { next(err); }
  });

  // ---------- Régularisation des badgeages, jour par jour, avec la correction proposée ----------
  // Pour chaque jour à problème : ce qui était prévu, ce qui a été badgé, et la correction la plus probable
  // (heure du planning pour un badgeage oublié, « entrée » à changer en « départ » quand deux entrées se suivent).
  const hhmmOf = (ts) => T.toHHMM(T.localMinutes(new Date(ts)));
  function dayIssues(emp, date, now) {
    const today = R.localDate(now), nowMin = T.localMinutes(now);
    if (date > today) return null;
    const shifts = publishedShifts(emp.id, date).filter((x) => T.toMin(x.end_time) > T.toMin(x.start_time));
    const punches = punchesBetween(emp.id, date, date);
    const lastEnd = shifts.length ? Math.max(...shifts.map((x) => T.toMin(x.end_time))) : null;
    const dayOver = date < today || (lastEnd != null && nowMin > lastEnd + 30) || (lastEnd == null && nowMin > 20 * 60);
    const startNear = (m) => shifts.map((x) => T.toMin(x.start_time)).filter((s0) => s0 <= m + 90).pop() ?? (shifts[0] ? T.toMin(shifts[0].start_time) : null);
    const endAfter = (m) => shifts.map((x) => T.toMin(x.end_time)).find((e0) => e0 > m) ?? lastEnd;
    const nearer = (m) => { // la minute est-elle plus proche d'un début ou d'une fin prévus ?
      let best = null;
      for (const x of shifts) for (const [k, v] of [['in', T.toMin(x.start_time)], ['out', T.toMin(x.end_time)]]) { const d0 = Math.abs(v - m); if (!best || d0 < best.d) best = { k, d: d0 }; }
      return best?.k || null;
    };
    const issues = [];
    let open = null;
    punches.forEach((p, i) => {
      const m = T.localMinutes(new Date(p.ts));
      if (p.type === 'in') {
        if (open) {
          // Deux entrées de suite : la seconde est sans doute un départ (proche d'une fin prévue, ou en fin de journée)
          const asOut = nearer(m) === 'out' || (!shifts.length && m - T.localMinutes(new Date(open.ts)) >= 120);
          if (asOut) { issues.push({ issue: `Deux arrivées de suite (${hhmmOf(open.ts)} et ${hhmmOf(p.ts)})`, fix: [{ kind: 'retype', punch_id: p.id, type: 'out', label: `Le badgeage de ${hhmmOf(p.ts)} était un départ` }] }); open = null; return; }
          const t0 = endAfter(T.localMinutes(new Date(open.ts)));
          issues.push({ issue: `Départ manquant après l'arrivée de ${hhmmOf(open.ts)}`, fix: [{ kind: 'add', type: 'out', time: t0 != null && t0 < m ? T.toHHMM(t0) : '', label: 'Ajouter le départ' }] });
        }
        open = p;
      } else {
        if (!open) {
          const asIn = punches[i + 1]?.type === 'out' && nearer(m) === 'in';
          if (asIn) { issues.push({ issue: `Deux départs de suite (${hhmmOf(p.ts)} et ${hhmmOf(punches[i + 1].ts)})`, fix: [{ kind: 'retype', punch_id: p.id, type: 'in', label: `Le badgeage de ${hhmmOf(p.ts)} était une arrivée` }] }); open = { ...p, type: 'in' }; return; }
          const s0 = startNear(m);
          issues.push({ issue: `Arrivée manquante avant le départ de ${hhmmOf(p.ts)}`, fix: [{ kind: 'add', type: 'in', time: s0 != null && s0 < m ? T.toHHMM(s0) : '', label: 'Ajouter l\'arrivée' }] });
        }
        open = null;
      }
    });
    if (open && dayOver) {
      // Dernière arrivée sans départ : fin du créneau en cours, puis les créneaux suivants du planning (retour de pause compris)
      const m0 = T.localMinutes(new Date(open.ts)), t0 = endAfter(m0);
      const fix = [{ kind: 'add', type: 'out', time: t0 != null ? T.toHHMM(t0) : '', label: 'Départ' }];
      if (t0 != null) for (const x of shifts.filter((y) => T.toMin(y.start_time) >= t0)) fix.push({ kind: 'add', type: 'in', time: x.start_time, label: 'Retour' }, { kind: 'add', type: 'out', time: x.end_time, label: 'Départ' });
      issues.push({ issue: `Départ manquant après l'arrivée de ${hhmmOf(open.ts)}`, fix });
    }
    // Aucun badgeage un jour travaillé (sans congé ni arrêt) : présent selon le planning ?
    if (!punches.length && shifts.length && dayOver && !absencesOf(emp.id, date, date).length) {
      issues.push({ issue: 'Aucun badgeage alors qu\'un horaire était prévu', none: true,
        fix: shifts.flatMap((x) => [{ kind: 'add', type: 'in', time: x.start_time, label: 'Arrivée' }, { kind: 'add', type: 'out', time: x.end_time, label: 'Départ' }]) });
    }
    if (!issues.length) return null;
    return { date, planned: shifts.map((x) => ({ start: x.start_time, end: x.end_time })), punches: punches.map((p) => ({ id: p.id, type: p.type, time: hhmmOf(p.ts), source: p.source, in_zone: p.in_zone, edited: Boolean(p.edited_from) })), issues };
  }
  app.get('/api/regularisations', auth, (req, res) => {
    const empId = Number(req.query.employee_id || req.user.employee_id);
    const emp = canSeeEmployee(req, empId);
    const now = clock(), today = R.localDate(now);
    const to = isDate(req.query.to) && req.query.to < today ? req.query.to : today;
    const from = isDate(req.query.from) ? req.query.from : R.addDays(to, -30);
    const days = [];
    for (let d = to; d >= from && days.length < 62; d = R.addDays(d, -1)) { const x = dayIssues(emp, d, now); if (x) days.push(x); }
    res.json({ employee_id: emp.id, days, can_fix: ['admin', 'manager'].includes(req.user.role) && emp.id !== req.user.employee_id });
  });
  /** Applique des corrections : badgeages ajoutés à l'heure indiquée, ou type changé (entrée ↔ départ). Toujours tracé. */
  app.post('/api/regularisations/appliquer', auth, role('admin', 'manager'), (req, res) => {
    const b = req.body || {};
    const emp = ownEmployee(req, Number(b.employee_id));
    if (emp.id === req.user.employee_id) throw new HttpError(403, 'Vos propres badgeages sont corrigés par un autre responsable');
    const note = String(b.note || '').trim().slice(0, 300) || 'Oubli de badgeage';
    const acts = Array.isArray(b.actions) ? b.actions.slice(0, 40) : [];
    if (!acts.length) throw bad('Aucune correction');
    let done = 0;
    db.exec('BEGIN');
    try {
      for (const a of acts) {
        if (a.kind === 'add') {
          if (!['in', 'out'].includes(a.type) || !isDate(a.date) || !/^\d{2}:\d{2}$/.test(a.time || '')) throw bad('Heure à indiquer pour chaque badgeage ajouté');
          const ts = new Date(`${a.date}T${a.time}:00+04:00`);
          if (ts > clock()) throw bad('Heure dans le futur');
          q.run("INSERT INTO punches (company_id, employee_id, type, ts, in_zone, source, note, created_by) VALUES (?,?,?,?,1,'correction',?,?)", emp.company_id, emp.id, a.type, ts.toISOString(), note, req.user.id);
          done++;
        } else if (a.kind === 'retype') {
          const p = q.get('SELECT * FROM punches WHERE id = ? AND employee_id = ?', Number(a.punch_id), emp.id);
          if (!p || !['in', 'out'].includes(a.type)) throw bad('Badgeage introuvable');
          q.run("UPDATE punches SET type = ?, edited_from = COALESCE(edited_from, ?), note = ? WHERE id = ?", a.type, JSON.stringify({ type: p.type, ts: p.ts, by: req.user.id }), `${note} (${p.type === 'in' ? 'arrivée' : 'départ'} changé(e) en ${a.type === 'in' ? 'arrivée' : 'départ'})`, p.id);
          done++;
        }
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'punch.regularisation', { employee_id: emp.id, n: done, note });
    res.json({ done });
  });
  /** Modifier un badgeage (heure, arrivée/départ) ou le supprimer (doublon) : responsable seulement, motif obligatoire, origine conservée. */
  app.put('/api/punches/:id', auth, role('admin', 'manager'), (req, res) => {
    const p = q.get('SELECT * FROM punches WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!p) throw new HttpError(404, 'Badgeage introuvable');
    if (p.employee_id === req.user.employee_id) throw new HttpError(403, 'Vos propres badgeages sont corrigés par un autre responsable');
    const b = req.body || {};
    const note = String(b.note || '').trim();
    if (note.length < 3) throw bad('Motif obligatoire');
    const type = ['in', 'out'].includes(b.type) ? b.type : p.type;
    let ts = p.ts;
    if (b.time) {
      if (!/^\d{2}:\d{2}$/.test(b.time)) throw bad('Heure invalide');
      ts = new Date(`${R.localDate(new Date(p.ts))}T${b.time}:00+04:00`).toISOString();
      if (new Date(ts) > clock()) throw bad('Heure dans le futur');
    }
    q.run('UPDATE punches SET type = ?, ts = ?, note = ?, edited_from = COALESCE(edited_from, ?) WHERE id = ?', type, ts, note.slice(0, 300), JSON.stringify({ type: p.type, ts: p.ts, by: req.user.id }), p.id);
    audit(req, 'punch.modification', { id: p.id, from: { type: p.type, ts: p.ts }, to: { type, ts }, note });
    res.json(q.get('SELECT * FROM punches WHERE id = ?', p.id));
  });
  app.delete('/api/punches/:id', auth, role('admin', 'manager'), (req, res) => {
    const p = q.get('SELECT * FROM punches WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!p) throw new HttpError(404, 'Badgeage introuvable');
    if (p.employee_id === req.user.employee_id) throw new HttpError(403, 'Vos propres badgeages sont corrigés par un autre responsable');
    const note = String((req.body || {}).note || '').trim();
    if (note.length < 3) throw bad('Motif obligatoire');
    q.run('DELETE FROM punches WHERE id = ?', p.id);
    audit(req, 'punch.suppression', { id: p.id, employee_id: p.employee_id, type: p.type, ts: p.ts, note });
    res.json({ ok: true });
  });

  // ---------- Badgeage en direct (administrateur, responsable) ----------
  // Qui est là, qui n'est pas encore arrivé, qui a badgé hors zone : la journée en cours, salarié par salarié.
  app.get('/api/badgeage/direct', auth, role('admin', 'manager'), (req, res) => {
    const now = clock(), date = R.localDate(now), nowMin = T.localMinutes(now);
    const c0 = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const sites = q.all('SELECT id, name FROM sites WHERE company_id = ? ORDER BY name', c0.id);
    const siteName = Object.fromEntries(sites.map((x) => [x.id, x.name]));
    let emps = q.all(`SELECT e.*, (SELECT GROUP_CONCAT(site_id) FROM employee_sites es WHERE es.employee_id = e.id) AS more_sites
      FROM employees e WHERE e.company_id = ? AND e.active = 1 AND COALESCE(e.hors_effectif, 0) = 0 ORDER BY e.last_name, e.first_name`, c0.id);
    // Un responsable voit son équipe (les personnes dont il est le responsable) ; l'administrateur voit tout le monde
    if (req.user.role === 'manager' && req.user.employee_id) {
      const team = emps.filter((e) => e.manager_id === req.user.employee_id);
      if (team.length) emps = team;
    }
    const rows = emps.map((e) => {
      const c = T.forEmployee(c0, e);
      const shifts = publishedShifts(e.id, date).map((x) => ({ start: x.start_time, end: x.end_time, label: x.label || null }));
      const abs = absencesOf(e.id, date, date)[0] || null;
      const punches = q.all(`SELECT p.id, p.type, p.ts, p.in_zone, p.distance_m, p.place_label, p.place_address, p.source, p.other_site, p.method, s.name AS site_name
        FROM punches p LEFT JOIN sites s ON s.id = p.site_id WHERE p.employee_id = ? AND p.ts >= ? AND p.ts < ? ORDER BY p.ts`, e.id,
      new Date(date + 'T00:00:00+04:00').toISOString(), new Date(R.addDays(date, 1) + 'T00:00:00+04:00').toISOString());
      const last = punches[punches.length - 1] || null;
      const first = shifts[0] ? T.toMin(shifts[0].start) : null;
      const end = shifts.length ? Math.max(...shifts.map((x) => T.toMin(x.end))) : null;
      const tol = Math.max(5, c.punch_tolerance_min || 0);
      let status;
      if (last?.type === 'in') status = last.in_zone ? 'present' : 'hors_zone';
      else if (last?.type === 'out') status = end != null && nowMin < end - tol && shifts.some((x) => T.toMin(x.start) > T.localMinutes(new Date(last.ts))) ? 'pause' : 'parti';
      else if (abs) status = 'absent';
      else if (first == null) status = 'repos';
      else if (nowMin >= first + tol) status = 'non_arrive';
      else status = 'attendu';
      // Minutes travaillées aujourd'hui (journée en cours comprise)
      let worked = 0, open = null;
      for (const p of punches) { if (p.type === 'in') open = new Date(p.ts); else if (open) { worked += (new Date(p.ts) - open) / 60000; open = null; } }
      if (open) worked += (now - open) / 60000;
      const mySites = [e.site_id, ...String(e.more_sites || '').split(',').map(Number)].filter(Boolean);
      return { employee_id: e.id, name: `${e.first_name} ${e.last_name}`, first_name: e.first_name, last_name: e.last_name, job_title: e.job_title,
        site_ids: [...new Set(mySites)], site_name: siteName[e.site_id] || null, shifts, absence: abs ? { type: abs.type, pending: Boolean(abs.pending) } : null,
        punches, status, worked_minutes: Math.round(worked), late_minutes: status === 'non_arrive' ? nowMin - first : null };
    });
    const counts = rows.reduce((a, r) => { a[r.status] = (a[r.status] || 0) + 1; return a; }, {});
    // Hors zone des 7 derniers jours (adresse approximative)
    const recent = q.all(`SELECT p.id, p.type, p.ts, p.distance_m, p.place_address, e.first_name, e.last_name, e.id AS employee_id FROM punches p JOIN employees e ON e.id = p.employee_id
      WHERE p.company_id = ? AND p.in_zone = 0 AND p.source = 'app' AND p.ts >= ? ORDER BY p.ts DESC LIMIT 50`, c0.id, new Date(now.getTime() - 7 * 86400000).toISOString())
      .filter((p) => rows.some((r) => r.employee_id === p.employee_id) || req.user.role === 'admin');
    res.json({ date, now: now.toISOString(), sites, rows, counts, recent_out_of_zone: recent, reminders: c0.punch_reminders !== 0, rh_alerts: c0.rh_alerts !== 0 });
  });

  // ---------- Rappels de badgeage (notification sur le téléphone du salarié) ----------
  // Oubli d'arrivée (15 min après le début prévu), oubli de départ (30 min après la fin prévue), retard ou dépassement
  // encore à justifier (en fin de journée). Jamais pendant un congé ou un arrêt, une seule fois par jour et par type.
  const rhAlerts = (companyId) => q.get('SELECT rh_alerts FROM companies WHERE id = ?', companyId)?.rh_alerts !== 0;
  const once = (empId, date, kind) => q.run('INSERT OR IGNORE INTO time_reminders (employee_id, date, kind) VALUES (?,?,?)', empId, date, kind).changes > 0;
  function reminders(now = clock()) {
    if (!push) return [];
    const date = R.localDate(now), nowMin = T.localMinutes(now), sent = [];
    for (const c0 of q.all('SELECT * FROM companies WHERE punch_reminders = 1 OR rh_alerts = 1')) {
      const emps = q.all(`SELECT e.* FROM employees e WHERE e.company_id = ? AND e.active = 1 AND COALESCE(e.hors_effectif, 0) = 0
        AND EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id UNION SELECT 1 FROM memberships m WHERE m.employee_id = e.id)`, c0.id);
      for (const e of emps) {
        const c = T.forEmployee(c0, e);
        if (absencesOf(e.id, date, date).length) continue;
        const sh = publishedShifts(e.id, date).filter((s) => T.toMin(s.end_time) > T.toMin(s.start_time));
        const today = punchesBetween(e.id, date, date);
        const toRh = (kind, title, body) => { if (c0.rh_alerts !== 0 && once(e.id, date, kind)) { push.toRh(c0.id, e.id, { title, body, url: '/#/temps-salaries', tag: 'badgeage' }); sent.push({ employee_id: e.id, kind }); } };
        const name = `${e.first_name} ${e.last_name}`;
        const send = (kind, title, body) => { if (c0.punch_reminders !== 0 && once(e.id, date, kind)) { push.toEmployee(e.id, { title, body, url: '/#/badger', tag: 'badgeage' }); sent.push({ employee_id: e.id, kind }); } };
        if (!sh.length) {
          // Pas de planning publié ce jour-là : arrivée badgée sans départ en soirée, rappel quand même
          const last = today[today.length - 1];
          if (last && last.type === 'in' && nowMin >= 19 * 60 && nowMin < 23 * 60) {
            send('out_missing', 'Badgeage de départ manquant', 'Vous avez badgé votre arrivée mais pas votre départ aujourd\'hui. En cas d\'oubli, demandez la correction dans « Mon temps ».');
          }
        }
        if (sh.length) {
          const start = T.toMin(sh[0].start_time), end = Math.max(...sh.map((s) => T.toMin(s.end_time)));
          // Juste avant le début : « pensez à badger en arrivant »
          if (!today.some((p) => p.type === 'in') && nowMin >= start - 10 && nowMin < start) {
            send('in_soon', 'Votre journée commence bientôt', `Début prévu à ${sh[0].start_time} : pensez à badger votre arrivée.`);
          }
          // Journée coupée : retour de pause (créneau suivant commencé, dernier badgeage = départ)
          sh.slice(1).forEach((x, i) => {
            const st = T.toMin(x.start_time), lastP = today[today.length - 1];
            if (lastP && lastP.type === 'out' && T.localMinutes(new Date(lastP.ts)) <= st && nowMin >= st + 5 && nowMin < st + 120) {
              send(`back_${i + 1}`, 'Retour de pause', `Votre créneau reprenait à ${x.start_time} : pensez à badger votre retour.`);
            }
          });
          // Rappels d'arrivée non badgée : à chaque palier réglé (ex. 5, 10 et 15 min après le début prévu)
          const steps = String(c0.punch_remind_mins || '5,10,15').split(',').map(Number).filter((x) => x > 0);
          const due = steps.filter((x) => nowMin >= start + x).pop();
          if (!today.some((p) => p.type === 'in') && due != null && nowMin < Math.min(end, start + 240)) {
            send(`in_missing_${due}`, 'Badgeage d\'arrivée manquant', `Votre planning commençait à ${sh[0].start_time} : pensez à badger votre arrivée. Si vous êtes absent(e), prévenez votre responsable.${due === steps[steps.length - 1] ? ' Tout retard devra être justifié.' : ''}`);
          }
          const rhWait = Math.max(5, c0.late_alert_min ?? 30);
          if (!today.some((p) => p.type === 'in') && nowMin >= start + rhWait && nowMin < Math.min(end, start + rhWait + 240)) {
            toRh('rh_in_missing', 'Arrivée non badgée', `${name} devait commencer à ${sh[0].start_time} et n'a pas badgé (ni absence déclarée).`);
          }
          const last = today[today.length - 1];
          if (last && last.type === 'in' && nowMin >= end + 15 && nowMin < end + 360) {
            send('out_missing', 'Badgeage de départ manquant', `Votre journée devait finir à ${T.toHHMM(end)} : pensez à badger votre départ. En cas d'oubli, demandez la correction dans « Mon temps ».`);
          }
          if (last && last.type === 'in' && nowMin >= end + 90 && nowMin < end + 360) {
            toRh('rh_out_missing', 'Départ non badgé', `${name} devait finir à ${T.toHHMM(end)} et n'a pas badgé son départ.`);
          }
        }
        if (nowMin >= 17 * 60) {
          const n = q.get("SELECT COUNT(*) AS n FROM time_requests WHERE employee_id = ? AND status = 'to_justify'", e.id).n;
          if (n) send('justify', 'Badgeage à justifier', `${n} retard(s) ou dépassement(s) attendent votre explication dans « Badger ».`);
        }
      }
    }
    q.run("DELETE FROM time_reminders WHERE date < date('now', '-60 days')");
    return sent;
  }
  if (!noTimer && push) { const t = setInterval(() => { try { reminders(); } catch { /* base fermée */ } }, 60000); t.unref(); }

  return { beforePunch, afterPunch, statusInfo, rccBalance, recupHours, syncAccruals, accrualFor, lastClosedPeriod, reminders };
}

module.exports = { register, KIND_LABELS };
