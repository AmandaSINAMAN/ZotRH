'use strict';
// Agenda : abonnement iCalendar (Google Agenda, Outlook, iPhone) au planning ZotRH de chaque salarié,
// avec niveau de détail au choix et lien révocable ; partage du planning avec des collègues.

const { encrypt, decrypt, sha256, token } = require('../lib/secret');
const R = require('../lib/reunion');

const SHARES = ['none', 'manager', 'department', 'company'];
const LEAVE_LABELS = { CP: 'Congés payés', RECUP: 'Récupération', SANS_SOLDE: 'Absence', MALADIE: 'Absence', AUTRE: 'Absence' };

// ---------- iCalendar (RFC 5545) ----------
const icsEsc = (t) => String(t ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const utc = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const dateOnly = (d) => d.replace(/-/g, '');
/** Plie les lignes à 75 octets (continuation par une espace). */
function fold(line) {
  const out = []; let cur = '', bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > 75) { out.push(cur); cur = ' '; bytes = 1; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n');
}
function buildIcs(name, events, now) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ZotRH//Planning//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEsc(name)}`, 'X-WR-TIMEZONE:Indian/Reunion', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const ev of events) {
    lines.push('BEGIN:VEVENT', `UID:${ev.uid}@zotrh`, `DTSTAMP:${utc(now)}`);
    if (ev.allDay) lines.push(`DTSTART;VALUE=DATE:${dateOnly(ev.start)}`, `DTEND;VALUE=DATE:${dateOnly(R.addDays(ev.end, 1))}`);
    else lines.push(`DTSTART:${utc(ev.start)}`, `DTEND:${utc(ev.end)}`);
    lines.push(`SUMMARY:${icsEsc(ev.summary)}`);
    if (ev.location) lines.push(`LOCATION:${icsEsc(ev.location)}`);
    if (ev.description) lines.push(`DESCRIPTION:${icsEsc(ev.description)}`);
    if (ev.geo) lines.push(`GEO:${ev.geo.lat};${ev.geo.lng}`);
    lines.push(`CLASS:${ev.private ? 'PRIVATE' : 'PUBLIC'}`, `TRANSP:${ev.free ? 'TRANSPARENT' : 'OPAQUE'}`, 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

function register(app, ctx) {
  const { q, auth, audit, bad, HttpError, clock } = ctx;
  const local = (date, hhmm) => new Date(`${date}T${hhmm}:00+04:00`);
  // Option « Mes tâches dans mon agenda » (administrateurs et responsables) : désactivée par défaut
  if (!q.all('PRAGMA table_info(calendar_feeds)').some((c) => c.name === 'include_tasks')) q.run('ALTER TABLE calendar_feeds ADD COLUMN include_tasks INTEGER NOT NULL DEFAULT 0');
  const canTasks = (role) => ['admin', 'manager'].includes(role);
  const origin = (req) => `${req.protocol}://${req.get('host')}`;

  function feedOut(req, f) {
    if (!f) return { active: false };
    const t = decrypt(f.token_enc);
    const url = `${origin(req)}/cal/${t}.ics`;
    return {
      active: true, detail: f.detail, include_team: Boolean(f.include_team), include_events: Boolean(f.include_events), include_tasks: Boolean(f.include_tasks),
      created_at: f.created_at, last_fetch_at: f.last_fetch_at, url, webcal: url.replace(/^https?:/, 'webcal:'),
      google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(url.replace(/^https?:/, 'webcal:'))}`,
    };
  }
  const myFeed = (req) => q.get('SELECT * FROM calendar_feeds WHERE user_id = ? AND company_id = ?', req.user.id, req.user.company_id);

  app.get('/api/calendar', auth, (req, res) => res.json(feedOut(req, myFeed(req))));

  // Crée le lien, ou le remplace (l'ancien lien cesse aussitôt de fonctionner) ; met à jour les options
  app.post('/api/calendar', auth, (req, res) => {
    const b = req.body || {};
    const detail = b.detail === 'busy' ? 'busy' : 'full';
    const cur = myFeed(req);
    if (cur && !b.rotate) {
      q.run('UPDATE calendar_feeds SET detail = ?, include_team = ?, include_events = ? WHERE id = ?', detail, b.include_team ? 1 : 0, b.include_events === false ? 0 : 1, cur.id);
    } else {
      const t = token();
      q.run('DELETE FROM calendar_feeds WHERE user_id = ? AND company_id = ?', req.user.id, req.user.company_id);
      q.run(`INSERT INTO calendar_feeds (company_id, user_id, employee_id, token_hash, token_enc, detail, include_team, include_events)
        VALUES (?,?,?,?,?,?,?,?)`, req.user.company_id, req.user.id, req.user.employee_id || null, sha256(Buffer.from(t)), encrypt(t), detail,
      b.include_team ? 1 : 0, b.include_events === false ? 0 : 1);
      audit(req, cur ? 'calendar.rotate' : 'calendar.create', null);
    }
    res.json(feedOut(req, myFeed(req)));
  });

  // Mes tâches (datées) dans l'agenda : crée le lien d'agenda s'il n'existe pas encore, puis active ou coupe l'option
  app.post('/api/calendar/tasks', auth, (req, res) => {
    if (!canTasks(req.user.role)) throw new HttpError(403, 'Réservé aux administrateurs et responsables');
    const b = req.body || {};
    const on = Boolean(b.on);
    let cur = myFeed(req);
    if (!cur && !on && !b.ensure) return res.json(feedOut(req, null));
    if (!cur) {
      const t = token();
      q.run(`INSERT INTO calendar_feeds (company_id, user_id, employee_id, token_hash, token_enc, detail, include_team, include_events, include_tasks)
        VALUES (?,?,?,?,?,'full',0,1,?)`, req.user.company_id, req.user.id, req.user.employee_id || null, sha256(Buffer.from(t)), encrypt(t), on ? 1 : 0);
      audit(req, 'calendar.create', { tasks: true });
      cur = myFeed(req);
    } else if (b.on !== undefined) q.run('UPDATE calendar_feeds SET include_tasks = ? WHERE id = ?', on ? 1 : 0, cur.id);
    res.json(feedOut(req, myFeed(req)));
  });

  app.delete('/api/calendar', auth, (req, res) => {
    q.run('DELETE FROM calendar_feeds WHERE user_id = ? AND company_id = ?', req.user.id, req.user.company_id);
    audit(req, 'calendar.revoke', null);
    res.json({ active: false });
  });

  // Flux lu par Google Agenda / Outlook / iPhone : accès par le seul lien secret (pas de session)
  app.get('/cal/:token.ics', (req, res) => {
    const t = String(req.params.token || '');
    if (!/^[A-Za-z0-9_-]{20,}$/.test(t)) return res.status(404).send('Agenda introuvable');
    const f = q.get('SELECT * FROM calendar_feeds WHERE token_hash = ?', sha256(Buffer.from(t)));
    if (!f) return res.status(404).send('Agenda introuvable ou lien révoqué');
    q.run("UPDATE calendar_feeds SET last_fetch_at = datetime('now') WHERE id = ?", f.id);
    const now = clock(), today = R.localDate(now);
    const from = R.addDays(today, -31), to = R.addDays(today, 180);
    const busy = f.detail === 'busy';
    const events = [];
    const c = q.get('SELECT name FROM companies WHERE id = ?', f.company_id);
    if (f.employee_id) {
      const shifts = q.all(`SELECT sh.*, s.name AS site_name, s.address AS site_address FROM shifts sh LEFT JOIN sites s ON s.id = sh.site_id
        WHERE sh.employee_id = ? AND sh.published = 1 AND sh.date BETWEEN ? AND ? ORDER BY sh.date, sh.start_time`, f.employee_id, from, to);
      for (const s of shifts) {
        let end = local(s.date, s.end_time);
        const start = local(s.date, s.start_time);
        if (end <= start) end = new Date(end.getTime() + 86400000);
        events.push({
          uid: `shift-${s.id}`, start, end,
          summary: busy ? 'Occupé' : (s.label ? s.label : `Travail${s.site_name ? ` · ${s.site_name}` : ''}`),
          location: busy ? null : (s.address || s.site_address || s.site_name),
          geo: !busy && s.lat != null ? { lat: s.lat, lng: s.lng } : null,
          description: busy ? null : [s.break_minutes ? `Pause ${s.break_minutes} min` : null, `Planning ${c.name} (ZotRH)`].filter(Boolean).join('\n'),
          private: Boolean(s.private),
        });
      }
      for (const l of q.all("SELECT * FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND end_date >= ? AND start_date <= ?", f.employee_id, from, to)) {
        events.push({ uid: `leave-${l.id}`, allDay: true, start: l.start_date, end: l.end_date, summary: busy ? 'Absent' : (LEAVE_LABELS[l.type] || 'Absence'), free: false });
      }
    }
    if (f.include_team) {
      // Absences des collègues : nom et dates seulement, jamais le motif
      for (const l of q.all(`SELECT l.id, l.start_date, l.end_date, e.first_name, e.last_name FROM leave_requests l JOIN employees e ON e.id = l.employee_id
        WHERE l.company_id = ? AND l.status = 'approved' AND e.active = 1 AND l.employee_id IS NOT ? AND l.end_date >= ? AND l.start_date <= ?`, f.company_id, f.employee_id, from, to)) {
        events.push({ uid: `team-${l.id}`, allDay: true, start: l.start_date, end: l.end_date, summary: `Absent : ${l.first_name} ${l.last_name}`, free: true });
      }
    }
    if (f.include_events) {
      const emp = f.employee_id ? q.get('SELECT site_id FROM employees WHERE id = ?', f.employee_id) : null;
      for (const p of q.all(`SELECT * FROM posts WHERE company_id = ? AND kind IN ('reunion','evenement') AND event_at IS NOT NULL AND (site_id IS NULL OR site_id IS ?)`, f.company_id, emp?.site_id ?? null)) {
        const start = new Date(p.event_at.length <= 16 ? `${p.event_at}:00+04:00` : p.event_at);
        if (Number.isNaN(start.getTime()) || R.localDate(start) < from || R.localDate(start) > to) continue;
        events.push({ uid: `post-${p.id}`, start, end: new Date(start.getTime() + 3600000), summary: busy ? 'Occupé' : `${p.kind === 'reunion' ? 'Réunion' : 'Événement'} : ${p.title}`, location: busy ? null : p.location, description: busy ? null : p.body?.slice(0, 500) });
      }
    }
    const u = q.get('SELECT role FROM users WHERE id = ?', f.user_id);
    if (u && canTasks(u.role) && q.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'admin_tasks'")) {
      // Tâches personnelles non terminées et datées : celles choisies une à une (« Agenda »), ou toutes si l'option est cochée.
      // En journée entière, jamais la note.
      const tasks = q.all(`SELECT id, title_enc, kind, due_date FROM admin_tasks WHERE company_id = ? AND user_id = ?
        AND done_at IS NULL AND due_date IS NOT NULL AND due_date BETWEEN ? AND ? AND (in_agenda = 1 OR (? = 1 AND kind != 'idee'))`,
      f.company_id, f.user_id, from, to, f.include_tasks ? 1 : 0);
      for (const t of tasks) {
        events.push({ uid: `task-${t.id}`, allDay: true, start: t.due_date, end: t.due_date, free: true, private: true,
          summary: busy ? 'Tâche ZotRH' : `${t.kind === 'rappel' ? 'Rappel' : 'À faire'} : ${decrypt(t.title_enc)}`,
          description: busy ? null : 'Tâche ZotRH (Pilotage › Mes tâches). Cochez-la dans ZotRH quand elle est faite.' });
      }
    }
    res.set('Content-Type', 'text/calendar; charset=utf-8').set('Cache-Control', 'private, max-age=900')
      .send(buildIcs(`ZotRH - ${c.name}`, events, now));
  });

  // ---------- Partage du planning avec des collègues ----------
  const sharedWith = (e) => { try { return JSON.parse(e.planning_share_with || '[]'); } catch { return []; } };
  app.put('/api/me/planning-share', auth, (req, res) => {
    const b = req.body || {};
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const me = q.get('SELECT * FROM employees WHERE id = ?', req.user.employee_id);
    const share = b.share === undefined ? me.planning_share : b.share;
    if (!SHARES.includes(share)) throw bad('Choix de partage inconnu');
    let people = sharedWith(me);
    if (Array.isArray(b.people)) {
      // Seulement des collègues actifs de la même entreprise
      people = [...new Set(b.people.map(Number))].filter((id) => id !== me.id && q.get('SELECT 1 FROM employees WHERE id = ? AND company_id = ? AND active = 1', id, req.user.company_id)).slice(0, 50);
    }
    q.run('UPDATE employees SET planning_share = ?, planning_share_with = ? WHERE id = ?', share, JSON.stringify(people), me.id);
    audit(req, 'planning.share', { share, people: people.length });
    res.json({ share, people });
  });

  /** Mes réglages de partage, avec les noms des personnes choisies. */
  app.get('/api/me/planning-share', auth, (req, res) => {
    const me = req.user.employee_id && q.get('SELECT * FROM employees WHERE id = ?', req.user.employee_id);
    if (!me) throw bad('Aucun salarié associé à ce compte');
    const ids = sharedWith(me);
    res.json({ share: me.planning_share, people: ids.map((id) => q.get('SELECT id, first_name, last_name, job_title FROM employees WHERE id = ? AND company_id = ? AND active = 1', id, req.user.company_id)).filter(Boolean) });
  });

  /** Recherche d'un collègue par nom, prénom ou adresse e-mail exacte (les adresses ne sont jamais listées). */
  app.get('/api/colleagues/search', auth, (req, res) => {
    const text = String(req.query.q || '').trim().toLowerCase();
    if (text.length < 2) return res.json([]);
    const rows = text.includes('@')
      ? q.all('SELECT e.id, e.first_name, e.last_name, e.job_title FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.company_id = ? AND e.active = 1 AND (lower(u.email) = ? OR lower(e.email_pro) = ?)', req.user.company_id, text, text)
      : q.all(`SELECT id, first_name, last_name, job_title FROM employees WHERE company_id = ? AND active = 1
          AND (lower(first_name || ' ' || last_name) LIKE ? OR lower(last_name || ' ' || first_name) LIKE ?) ORDER BY last_name LIMIT 10`, req.user.company_id, `%${text}%`, `%${text}%`);
    res.json(rows.filter((e) => e.id !== req.user.employee_id));
  });

  app.put('/api/shifts/:id/private', auth, (req, res) => {
    const s = q.get('SELECT * FROM shifts WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!s) throw new HttpError(404, 'Créneau introuvable');
    if (req.user.role === 'employee' && s.employee_id !== req.user.employee_id) throw new HttpError(403, 'Accès réservé');
    q.run('UPDATE shifts SET private = ? WHERE id = ?', (req.body || {}).private ? 1 : 0, s.id);
    res.json({ ok: true });
  });

  /** Plannings que des collègues ont choisi de partager avec moi. */
  app.get('/api/shifts/shared', auth, (req, res) => {
    const me = req.user.employee_id ? q.get('SELECT * FROM employees WHERE id = ?', req.user.employee_id) : null;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(req.query.week || '') ? req.query.week : R.localDate(clock());
    const dow = new Date(d + 'T00:00:00Z').getUTCDay();
    const start = R.addDays(d, dow === 0 ? -6 : 1 - dow), end = R.addDays(start, 6);
    const people = q.all(`SELECT id, first_name, last_name, job_title, department, manager_id, planning_share, planning_share_with FROM employees
      WHERE company_id = ? AND active = 1 AND (planning_share != 'none' OR planning_share_with LIKE '%' || ? || '%') AND id IS NOT ?`, req.user.company_id, String(me?.id ?? '-'), me?.id ?? null)
      .filter((e) => e.planning_share === 'company'
        || (e.planning_share === 'department' && me && e.department && e.department === me.department)
        || (e.planning_share === 'manager' && me && e.manager_id === me.id)
        || (me && sharedWith(e).includes(me.id)));
    res.json({
      week: start,
      rows: people.map((e) => ({
        employee: { id: e.id, first_name: e.first_name, last_name: e.last_name, job_title: e.job_title, share: e.planning_share },
        shifts: q.all('SELECT id, date, start_time, end_time, label, private, address FROM shifts WHERE employee_id = ? AND published = 1 AND date BETWEEN ? AND ? ORDER BY date, start_time', e.id, start, end)
          .map((s) => (s.private ? { id: s.id, date: s.date, start_time: s.start_time, end_time: s.end_time, label: 'Occupé', private: 1 } : s)),
      })),
    });
  });
}

module.exports = { register, buildIcs, fold };
