'use strict';
// Communauté › Discussions : messagerie interne façon WhatsApp. Chaque personne est identifiée par son nom et
// son prénom. Fil « Toute l'équipe » et un fil par site (membres automatiques), groupes et messages privés
// créés par les salariés. Les messages sont chiffrés ; personne, administrateur compris, ne lit une
// conversation dont il n'est pas membre.

const { encrypt, decrypt } = require('../lib/secret');
const R = require('../lib/reunion');

const MAX_LEN = 2000;

function register(app, ctx) {
  const { q, auth, audit, bad, HttpError, clock, push } = ctx;

  /** Nom affiché d'un utilisateur : prénom et nom de sa fiche, sinon « Service RH » pour un compte d'administration. */
  const people = (companyId) => {
    const rows = q.all(`SELECT u.id, u.role, u.email, e.first_name, e.last_name, e.job_title, e.site_id, e.active FROM users u
      LEFT JOIN employees e ON e.id = u.employee_id WHERE u.company_id = ?`, companyId);
    const map = new Map();
    for (const r of rows) {
      if (r.first_name && !r.active) continue;
      map.set(r.id, { id: r.id, name: r.first_name ? `${r.first_name} ${r.last_name}` : r.role === 'admin' ? 'Service RH' : 'Responsable',
        job: r.first_name ? r.job_title || '' : r.email.split('@')[0], site_id: r.site_id || null, staff: ['admin', 'manager'].includes(r.role) });
    }
    return map;
  };

  /** Fils automatiques : toute l'équipe et un par site. */
  function ensureDefaults(companyId) {
    if (!q.get("SELECT 1 FROM conversations WHERE company_id = ? AND kind = 'team'", companyId)) q.run("INSERT INTO conversations (company_id, kind, name) VALUES (?, 'team', 'Toute l''équipe')", companyId);
    for (const s of q.all('SELECT id, name FROM sites WHERE company_id = ?', companyId)) {
      if (!q.get("SELECT 1 FROM conversations WHERE company_id = ? AND kind = 'site' AND site_id = ?", companyId, s.id)) q.run("INSERT INTO conversations (company_id, kind, name, site_id) VALUES (?, 'site', ?, ?)", companyId, `Site ${s.name}`, s.id);
    }
  }

  /** Membres d'une conversation (identifiants d'utilisateurs). */
  function members(c, map) {
    if (c.kind === 'team') return [...map.keys()];
    if (c.kind === 'site') return [...map.values()].filter((p) => p.site_id === c.site_id || p.staff).map((p) => p.id);
    return q.all('SELECT user_id FROM conversation_members WHERE conversation_id = ?', c.id).map((m) => m.user_id).filter((id) => map.has(id));
  }
  function access(req, id) {
    const c = q.get('SELECT * FROM conversations WHERE id = ? AND company_id = ?', id, req.user.company_id);
    const map = people(req.user.company_id);
    if (!c || !members(c, map).includes(req.user.id)) throw new HttpError(404, 'Discussion introuvable');
    return { c, map };
  }
  const lastRead = (cid, uid) => q.get('SELECT last_read_id FROM conversation_members WHERE conversation_id = ? AND user_id = ?', cid, uid)?.last_read_id || 0;
  const markRead = (cid, uid, mid) => q.run(`INSERT INTO conversation_members (conversation_id, user_id, last_read_id) VALUES (?,?,?)
    ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)`, cid, uid, mid);
  const text = (m) => (m.deleted_at ? null : m.body_enc ? decrypt(m.body_enc) : '');

  function rooms(req) {
    ensureDefaults(req.user.company_id);
    const map = people(req.user.company_id);
    return q.all('SELECT * FROM conversations WHERE company_id = ?', req.user.company_id)
      .map((c) => ({ c, ids: members(c, map) })).filter((x) => x.ids.includes(req.user.id))
      .map(({ c, ids }) => {
        const last = q.get('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1', c.id);
        const read = lastRead(c.id, req.user.id);
        const other = c.kind === 'direct' ? map.get(ids.find((i) => i !== req.user.id)) : null;
        return { id: c.id, kind: c.kind, name: c.kind === 'direct' ? (other ? other.name : 'Ancien collègue') : c.name, subtitle: c.kind === 'direct' ? other?.job || '' : `${ids.length} membre(s)`,
          members: ids.length, unread: q.get('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND id > ? AND user_id IS NOT ? AND deleted_at IS NULL', c.id, read, req.user.id).n,
          last: last ? { at: last.created_at, author: last.user_id === req.user.id ? 'Vous' : map.get(last.user_id)?.name || '', text: (text(last) ?? 'Message supprimé').slice(0, 80) } : null };
      })
      .sort((a, b) => (b.last?.at || '').localeCompare(a.last?.at || '') || (a.kind === 'team' ? -1 : 1));
  }

  app.get('/api/discussions', auth, (req, res) => res.json(rooms(req)));
  app.get('/api/discussions/unread', auth, (req, res) => res.json({ unread: rooms(req).reduce((t, r) => t + r.unread, 0) }));

  /** Personnes à qui écrire (nom, prénom, poste) : jamais d'adresse e-mail. */
  app.get('/api/discussions/people', auth, (req, res) => {
    const t = String(req.query.q || '').trim().toLowerCase();
    res.json([...people(req.user.company_id).values()].filter((p) => p.id !== req.user.id && (!t || p.name.toLowerCase().includes(t)))
      .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 30).map(({ id, name, job }) => ({ id, name, job })));
  });

  app.post('/api/discussions', auth, (req, res) => {
    const b = req.body || {}, map = people(req.user.company_id);
    if (b.kind === 'direct') {
      const other = Number(b.user_id);
      if (!map.has(other) || other === req.user.id) throw bad('Personne inconnue');
      const existing = q.get(`SELECT c.id FROM conversations c WHERE c.company_id = ? AND c.kind = 'direct'
        AND EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.user_id = ?)
        AND EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.user_id = ?)`, req.user.company_id, req.user.id, other);
      if (existing) return res.json({ id: existing.id });
      const id = Number(q.run("INSERT INTO conversations (company_id, kind, created_by) VALUES (?, 'direct', ?)", req.user.company_id, req.user.id).lastInsertRowid);
      for (const u of [req.user.id, other]) markRead(id, u, 0);
      return res.status(201).json({ id });
    }
    if (b.kind === 'group') {
      const name = String(b.name || '').trim().slice(0, 60);
      if (!name) throw bad('Nom du groupe obligatoire');
      const ids = [...new Set((Array.isArray(b.user_ids) ? b.user_ids : []).map(Number))].filter((i) => map.has(i) && i !== req.user.id);
      if (!ids.length) throw bad('Ajoutez au moins une personne');
      const id = Number(q.run("INSERT INTO conversations (company_id, kind, name, created_by) VALUES (?, 'group', ?, ?)", req.user.company_id, name, req.user.id).lastInsertRowid);
      for (const u of [req.user.id, ...ids]) markRead(id, u, 0);
      audit(req, 'discussion.group', { id, members: ids.length + 1 });
      return res.status(201).json({ id });
    }
    throw bad('Type de discussion inconnu');
  });

  app.get('/api/discussions/:id', auth, (req, res) => {
    const { c, map } = access(req, req.params.id);
    const after = Number(req.query.after) || 0;
    const rows = after
      ? q.all('SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id LIMIT 200', c.id, after)
      : q.all('SELECT * FROM (SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 100) ORDER BY id', c.id);
    if (rows.length) markRead(c.id, req.user.id, rows[rows.length - 1].id);
    const ids = members(c, map);
    res.json({ id: c.id, kind: c.kind, name: c.kind === 'direct' ? map.get(ids.find((i) => i !== req.user.id))?.name || 'Ancien collègue' : c.name,
      members: c.kind === 'team' || c.kind === 'site' ? ids.length : ids.map((i) => map.get(i)?.name).filter(Boolean),
      can_add: c.kind === 'group',
      member_list: ids.map((i) => map.get(i)).filter(Boolean).map((p) => ({ name: p.name, job: p.job, me: p.id === req.user.id })).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
      messages: rows.map((m) => ({ id: m.id, at: m.created_at, mine: m.user_id === req.user.id, author: m.user_id === req.user.id ? 'Vous' : map.get(m.user_id)?.name || 'Ancien collègue',
        author_id: m.user_id, text: text(m), deleted: Boolean(m.deleted_at) })) });
  });

  app.post('/api/discussions/:id/messages', auth, (req, res) => {
    const { c, map } = access(req, req.params.id);
    const body = String((req.body || {}).text || '').trim();
    if (!body) throw bad('Message vide');
    if (body.length > MAX_LEN) throw bad(`Message trop long (${MAX_LEN} caractères maximum)`);
    const id = Number(q.run('INSERT INTO messages (conversation_id, user_id, body_enc) VALUES (?,?,?)', c.id, req.user.id, encrypt(body)).lastInsertRowid);
    markRead(c.id, req.user.id, id);
    // Notification : messages privés et groupes (pas les fils de toute l'équipe ou d'un site), sans le texte du message
    if (push && ['direct', 'group'].includes(c.kind)) {
      const from = map.get(req.user.id)?.name || 'Un collègue';
      push.toUsers(members(c, map).filter((u) => u !== req.user.id), { title: c.kind === 'direct' ? `Message de ${from}` : `${c.name} : nouveau message`, body: c.kind === 'direct' ? 'Ouvrez ZotRH pour le lire.' : `De ${from}`, url: '/#/equipe', tag: `conv-${c.id}` });
    }
    res.status(201).json({ id });
  });

  app.delete('/api/discussions/:id/messages/:mid', auth, (req, res) => {
    const { c } = access(req, req.params.id);
    const m = q.get('SELECT * FROM messages WHERE id = ? AND conversation_id = ?', req.params.mid, c.id);
    if (!m || m.user_id !== req.user.id) throw new HttpError(404, 'Message introuvable');
    q.run("UPDATE messages SET deleted_at = datetime('now'), body_enc = NULL WHERE id = ?", m.id);
    res.json({ ok: true });
  });

  // Groupe : ajouter des personnes, ou le quitter
  app.post('/api/discussions/:id/members', auth, (req, res) => {
    const { c, map } = access(req, req.params.id);
    if (c.kind !== 'group') throw bad('Seuls les groupes acceptent de nouveaux membres');
    const ids = (Array.isArray((req.body || {}).user_ids) ? req.body.user_ids : []).map(Number).filter((i) => map.has(i));
    for (const u of ids) markRead(c.id, u, 0);
    res.json({ ok: true, added: ids.length });
  });
  app.post('/api/discussions/:id/leave', auth, (req, res) => {
    const { c } = access(req, req.params.id);
    if (!['group'].includes(c.kind)) throw bad("On ne quitte pas un fil d'équipe ou une conversation privée");
    q.run('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?', c.id, req.user.id);
    res.json({ ok: true });
  });

  // ---------- Annuaire : contacts professionnels et disponibilité du moment ----------
  const MANUAL = { available: 'Disponible', busy: 'Occupé(e)', meeting: 'En réunion', dnd: 'Ne pas déranger' };
  const hhmm = (ts) => new Date(ts).toLocaleTimeString('fr-FR', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit' });
  function presence(e, now) {
    const today = R.localDate(now);
    const nowMin = Number(new Date(now.getTime() + 4 * 3600000).toISOString().slice(11, 13)) * 60 + Number(new Date(now.getTime() + 4 * 3600000).toISOString().slice(14, 16));
    const leave = q.get("SELECT end_date FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ? ORDER BY end_date DESC LIMIT 1", e.id, today, today);
    if (leave) { let back = R.addDays(leave.end_date, 1); while ([0].includes(new Date(back + 'T00:00:00Z').getUTCDay()) || R.isHoliday(back)) back = R.addDays(back, 1); return { code: 'absent', label: 'Absent(e)', detail: `de retour le ${back.split('-').reverse().join('/')}` }; }
    if (e.presence_status && e.presence_date === today && MANUAL[e.presence_status]) return { code: e.presence_status, label: MANUAL[e.presence_status], detail: e.presence_note || '' };
    const last = q.get('SELECT * FROM punches WHERE employee_id = ? AND ts >= ? ORDER BY ts DESC LIMIT 1', e.id, new Date(today + 'T00:00:00+04:00').toISOString());
    const shifts = q.all('SELECT start_time, end_time, address FROM shifts WHERE employee_id = ? AND date = ? AND published = 1 ORDER BY start_time', e.id, today);
    const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    if (last && last.type === 'in') return last.place_label ? { code: 'rdv', label: 'En rendez-vous ou en déplacement', detail: last.place_label } : { code: 'present', label: 'Disponible', detail: `arrivé(e) à ${hhmm(last.ts)}` };
    const next = shifts.find((x) => toMin(x.end_time) > nowMin);
    if (last && last.type === 'out') return next ? { code: 'pause', label: 'En pause', detail: `reprise à ${next.start_time}` } : { code: 'off', label: 'Parti(e) pour la journée', detail: '' };
    if (next && toMin(next.start_time) > nowMin) return { code: 'later', label: 'Pas encore arrivé(e)', detail: `planning à partir de ${next.start_time}` };
    if (next) return { code: 'unknown', label: 'Présence non confirmée', detail: '' };
    return { code: 'off', label: 'Hors planning', detail: '' };
  }

  app.get('/api/annuaire', auth, (req, res) => {
    const now = clock(), admin = req.user.role === 'admin';
    const users = new Map(q.all('SELECT id, employee_id FROM users WHERE company_id = ? AND employee_id IS NOT NULL', req.user.company_id).map((u) => [u.employee_id, u.id]));
    const rows = q.all(`SELECT e.*, s.name AS site_name FROM employees e LEFT JOIN sites s ON s.id = e.site_id WHERE e.company_id = ? AND e.active = 1 AND e.hors_effectif = 0 ORDER BY e.last_name, e.first_name`, req.user.company_id);
    res.json(rows.map((e) => {
      const self = e.id === req.user.employee_id;
      const show = true; // coordonnées professionnelles toujours visibles ; jamais de coordonnées personnelles
      return { id: e.id, user_id: users.get(e.id) || null, self, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, job: e.job_title || '', department: e.department || '', site: e.site_name || '',
        phone: show ? e.phone_pro : null, email: show ? e.email_pro : null, presence: presence(e, now) };
    }));
  });

  app.put('/api/me/presence', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const st = (req.body || {}).status;
    if (st && st !== 'auto' && !MANUAL[st]) throw bad('Disponibilité inconnue');
    const auto = !st || st === 'auto';
    q.run('UPDATE employees SET presence_status = ?, presence_note = ?, presence_date = ? WHERE id = ?', auto ? null : st, auto ? null : String((req.body || {}).note || '').trim().slice(0, 80) || null, auto ? null : R.localDate(clock()), req.user.employee_id);
    res.json({ ok: true });
  });
}

module.exports = { register };
