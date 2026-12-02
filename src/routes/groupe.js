'use strict';
// Multi-sociétés. Chaque société (un SIREN) garde ses données, sa paie et sa DSN séparées.
// - Plusieurs établissements (SIRET) d'une même société : une seule gestion (sites avec SIRET).
// - Plusieurs sociétés d'un même groupe : un compte peut avoir un rôle dans chacune (ex. RH commune),
//   et passer de l'une à l'autre ; chaque secteur (Réunion, France…) peut avoir ses propres administrateurs.
// - Le gérant dispose d'une vue consolidée en lecture seule sur toutes les sociétés du groupe.

const { hashPassword } = require('../lib/secret');
const R = require('../lib/reunion');

/** Texte de l'invitation envoyée au gérant (e-mail, ou message à copier si les e-mails ne sont pas activés). */
function gerantMail(company, url) {
  return {
    subject: `Votre accès de pilotage ${company} sur ZotRH`,
    title: 'Bonjour,',
    lines: [
      `Le service RH de ${company} vous ouvre un accès gérant à ZotRH, le logiciel RH de la structure.`,
      "Vous y verrez, en lecture seule : l'effectif, les entrées et sorties, les fins de contrat à venir, les demandes en attente, les visites médicales à faire, le coût de la dernière paie, ainsi que l'annuaire, l'organigramme et les annonces.",
      'Pour créer votre accès, cliquez sur le bouton ci-dessous et choisissez votre mot de passe (10 caractères minimum). Le lien est valable 7 jours.',
      "Votre mot de passe n'est connu que de vous.",
    ],
    text: (u) => `Bonjour,\n\nLe service RH de ${company} vous ouvre un accès gérant à ZotRH, le logiciel RH de la structure.\n\nVous y verrez, en lecture seule : l'effectif, les entrées et sorties, les fins de contrat à venir, les demandes en attente, les visites médicales à faire, le coût de la dernière paie, ainsi que l'annuaire, l'organigramme et les annonces.\n\nPour créer votre accès, ouvrez ce lien et choisissez votre mot de passe (10 caractères minimum) ; il est valable 7 jours :\n${u}\n\nVotre mot de passe n'est connu que de vous.`,
  };
}

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock, assertCanGrantAdmin, mail, token, sha256 } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS group_invites (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL, email TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, used_at TEXT, created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const today = () => R.localDate(clock());

  const memberships = (userId) => q.all(`SELECT m.company_id, m.role, c.name, c.siret, c.region, c.group_id FROM memberships m
    JOIN companies c ON c.id = m.company_id WHERE m.user_id = ? ORDER BY c.region, c.name`, userId);
  const groupOf = (companyId) => q.get('SELECT g.* FROM companies c JOIN groups g ON g.id = c.group_id WHERE c.id = ?', companyId);
  const isViewer = (userId, groupId) => Boolean(groupId && q.get('SELECT 1 FROM group_viewers WHERE user_id = ? AND group_id = ?', userId, groupId));
  const adminOf = (userId, companyId) => Boolean(q.get("SELECT 1 FROM memberships WHERE user_id = ? AND company_id = ? AND role = 'admin'", userId, companyId));

  app.get('/api/companies/mine', auth, (req, res) => {
    const g = groupOf(req.user.company_id);
    res.json({
      active: req.user.company_id, group: g ? { id: g.id, name: g.name } : null,
      group_viewer: g ? isViewer(req.user.id, g.id) : false,
      companies: memberships(req.user.id).map((m) => ({ ...m, siren: m.siret ? m.siret.slice(0, 9) : null })),
    });
  });

  app.post('/api/session/company', auth, (req, res) => {
    const id = Number((req.body || {}).company_id);
    if (!q.get('SELECT 1 FROM memberships WHERE user_id = ? AND company_id = ?', req.user.id, id)) throw new HttpError(403, "Vous n'avez pas accès à cette société");
    q.run('UPDATE sessions SET company_id = ? WHERE token = ?', id, req.user.session_token);
    audit(req, 'session.company', { company_id: id });
    res.json({ ok: true });
  });

  /** Groupe de la société active, créé à la première société ajoutée. */
  function ensureGroup(companyId) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', companyId);
    if (c.group_id) return c.group_id;
    const g = q.run('INSERT INTO groups (name) VALUES (?)', `Groupe ${c.name}`);
    q.run('UPDATE companies SET group_id = ? WHERE id = ?', g.lastInsertRowid, companyId);
    return Number(g.lastInsertRowid);
  }

  // Ajouter une société au groupe (SIREN différent) : le créateur en devient administrateur
  app.post('/api/companies', auth, role('admin'), (req, res) => {
    const { name, siret, region } = req.body || {};
    if (!name || String(name).trim().length < 2) throw bad('Raison sociale obligatoire');
    const s = siret ? String(siret).replace(/\s/g, '') : null;
    if (s && !/^\d{14}$/.test(s)) throw bad('SIRET : 14 chiffres');
    const cur = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    if (s && cur.siret && s.slice(0, 9) === cur.siret.slice(0, 9)) throw bad('Même SIREN que la société actuelle : ajoutez plutôt un établissement (Paramètres → Sites, avec son SIRET).');
    db.exec('BEGIN');
    try {
      const gid = ensureGroup(req.user.company_id);
      const c = q.run(`INSERT INTO companies (name, siret, region, group_id, idcc, rcc_max_hours_year, overtime_quota_hours, comp_rate1, cp_sick_full_paid)
        SELECT ?, ?, ?, ?, idcc, rcc_max_hours_year, overtime_quota_hours, comp_rate1, cp_sick_full_paid FROM companies WHERE id = ?`,
      String(name).trim().slice(0, 120), s, region ? String(region).slice(0, 60) : null, gid, req.user.company_id);
      q.run("INSERT INTO memberships (user_id, company_id, role) VALUES (?,?, 'admin')", req.user.id, c.lastInsertRowid);
      q.run('UPDATE companies SET owner_user_id = ? WHERE id = ?', req.user.id, c.lastInsertRowid);
      // Le créateur du groupe est aussi gérant (vue consolidée) s'il n'y a encore personne
      if (!q.get('SELECT 1 FROM group_viewers WHERE group_id = ?', gid)) q.run('INSERT INTO group_viewers (user_id, group_id) VALUES (?,?)', req.user.id, gid);
      db.exec('COMMIT');
      audit(req, 'company.create', { company_id: Number(c.lastInsertRowid), group_id: gid });
      res.status(201).json({ id: Number(c.lastInsertRowid), group_id: gid });
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  });

  app.put('/api/group', auth, role('admin'), (req, res) => {
    const name = String((req.body || {}).name || '').trim();
    if (name.length < 2) throw bad('Nom du groupe obligatoire');
    const gid = ensureGroup(req.user.company_id);
    q.run('UPDATE groups SET name = ? WHERE id = ?', name.slice(0, 120), gid);
    res.json({ id: gid, name });
  });

  // Accès : donner à un compte un rôle dans une société du groupe (administrateur RH du secteur, responsable…)
  // ou le rôle de gérant (vue consolidée de tout le groupe).
  app.get('/api/group/access', auth, role('admin'), (req, res) => {
    const g = groupOf(req.user.company_id);
    const companyIds = g ? q.all('SELECT id FROM companies WHERE group_id = ?', g.id).map((c) => c.id) : [req.user.company_id];
    const mine = companyIds.filter((id) => adminOf(req.user.id, id));
    const rows = q.all(`SELECT u.id AS user_id, u.email, m.company_id, m.role, c.name AS company FROM memberships m JOIN users u ON u.id = m.user_id
      JOIN companies c ON c.id = m.company_id WHERE m.company_id IN (${mine.map(() => '?').join(',') || 'NULL'}) AND m.role IN ('admin','manager')
      ORDER BY u.email, c.name`, ...mine);
    const viewers = g ? q.all('SELECT u.id AS user_id, u.email FROM group_viewers v JOIN users u ON u.id = v.user_id WHERE v.group_id = ?', g.id) : [];
    res.json({ rows, viewers, companies: q.all(`SELECT id, name, region FROM companies WHERE id IN (${mine.map(() => '?').join(',') || 'NULL'})`, ...mine) });
  });

  app.post('/api/group/access', auth, role('admin'), async (req, res, next) => { try {
    const { email, password, company_id, role: r } = req.body || {};
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('E-mail invalide');
    if (!['admin', 'manager', 'gerant'].includes(r)) throw bad('Rôle inconnu');
    const target = Number(company_id || req.user.company_id);
    // Gérant : vue de pilotage en lecture seule, possible aussi pour une société seule (le « groupe » est alors cette société)
    if (r === 'gerant' && !groupOf(req.user.company_id)) ensureGroup(req.user.company_id);
    const g = groupOf(req.user.company_id);
    if (r === 'gerant') { /* aucun droit de gestion donné */ } else if (!adminOf(req.user.id, target)) throw new HttpError(403, "Vous n'êtes pas administrateur de cette société");
    if (r === 'admin' && !adminOf(q.get('SELECT id FROM users WHERE email = ?', email)?.id ?? -1, target)) assertCanGrantAdmin(req, target);
    let u = q.get('SELECT * FROM users WHERE email = ?', email);
    // Gérant sans compte et sans mot de passe provisoire : invitation par lien, il choisit lui-même son mot de passe
    if (r === 'gerant' && !u && !password) {
      if (!token) throw bad('Indiquez un mot de passe provisoire');
      const t = token();
      q.run('DELETE FROM group_invites WHERE email = ? AND group_id = ? AND used_at IS NULL', email.toLowerCase(), g.id);
      q.run('INSERT INTO group_invites (company_id, group_id, email, token_hash, expires_at, created_by) VALUES (?,?,?,?,?,?)', req.user.company_id, g.id, email.toLowerCase(),
        sha256(Buffer.from(t)), new Date(Date.now() + 7 * 86400000).toISOString(), req.user.id);
      const origin = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
      const url = `${origin}/?invitation=${t}`;
      const co = q.get('SELECT name FROM companies WHERE id = ?', req.user.company_id)?.name || '';
      const { text, ...invite } = gerantMail(co, url);
      let sent = null;
      if (mail && mail.cfgOf(req.user.company_id).enabled) sent = await mail.send(req.user.company_id, { to: email, ...invite, url, button: 'Créer mon accès', category: 'invitation' });
      audit(req, 'group.invite_gerant', { emailed: Boolean(sent?.ok) });
      return res.status(201).json({ ok: true, invited: true, url, emailed: Boolean(sent?.ok), email_error: sent && !sent.ok ? sent.error : null, preview: { ...invite, text: text(url) } });
    }
    db.exec('BEGIN');
    try {
      if (!u) {
        if (!password || password.length < 10) throw bad('Nouveau compte : mot de passe provisoire de 10 caractères minimum');
        // Le gérant n'a aucun pouvoir de gestion dans la société : rôle salarié, plus la vue de groupe
        const role0 = r === 'gerant' ? 'employee' : r;
        const x = q.run('INSERT INTO users (company_id, email, password_hash, role) VALUES (?,?,?,?)', target, email, hashPassword(password), role0);
        u = q.get('SELECT * FROM users WHERE id = ?', x.lastInsertRowid);
        q.run('INSERT OR IGNORE INTO memberships (user_id, company_id, role) VALUES (?,?,?)', u.id, target, role0);
      }
      if (r === 'gerant') q.run('INSERT OR IGNORE INTO group_viewers (user_id, group_id) VALUES (?,?)', u.id, g.id);
      else {
        q.run(`INSERT INTO memberships (user_id, company_id, role) VALUES (?,?,?)
          ON CONFLICT(user_id, company_id) DO UPDATE SET role = excluded.role`, u.id, target, r);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'group.access', { user_id: u.id, company_id: target, role: r });
    res.status(201).json({ ok: true });
  } catch (err) { next(err); } });

  app.delete('/api/group/access', auth, role('admin'), (req, res) => {
    const { user_id, company_id, role: r } = req.body || {};
    if (Number(user_id) === req.user.id && r !== 'gerant') throw bad('Vous ne pouvez pas retirer votre propre accès');
    if (r === 'gerant') {
      const g = groupOf(req.user.company_id);
      if (g) q.run('DELETE FROM group_viewers WHERE user_id = ? AND group_id = ?', user_id, g.id);
    } else {
      if (!adminOf(req.user.id, Number(company_id))) throw new HttpError(403, "Vous n'êtes pas administrateur de cette société");
      const u = q.get('SELECT * FROM users WHERE id = ?', user_id);
      if (u && u.company_id === Number(company_id)) throw bad("C'est la société d'origine de ce compte : désactivez plutôt le salarié");
      q.run('DELETE FROM memberships WHERE user_id = ? AND company_id = ?', user_id, company_id);
    }
    audit(req, 'group.access_remove', { user_id, company_id, role: r });
    res.json({ ok: true });
  });

  // ---------- Vue consolidée (gérant) ----------
  function companyStats(c) {
    const t = today();
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', c.id);
    const active = emps.filter((e) => e.active);
    const lastPeriod = q.get("SELECT period FROM payslips WHERE company_id = ? AND status = 'validated' ORDER BY period DESC LIMIT 1", c.id)?.period;
    const pay = lastPeriod ? q.all("SELECT data FROM payslips WHERE company_id = ? AND period = ? AND status = 'validated'", c.id, lastPeriod).map((p) => JSON.parse(p.data)) : [];
    const sinceYear = R.addDays(t, -365);
    return {
      id: c.id, name: c.name, siren: c.siret ? c.siret.slice(0, 9) : null, region: c.region, sites: q.get('SELECT COUNT(*) AS n FROM sites WHERE company_id = ?', c.id).n,
      headcount: active.length, etp: Math.round(active.reduce((s, e) => s + Number(e.weekly_hours || 35) / 35, 0) * 10) / 10,
      apprentices: active.filter((e) => e.contract_type === 'APPRENTISSAGE').length,
      cdd_ending: active.filter((e) => e.end_date && e.end_date >= t && e.end_date <= R.addDays(t, 45)).length,
      departures_12m: emps.filter((e) => (e.exit_date || (!e.active && e.end_date)) && (e.exit_date || e.end_date) >= sinceYear).length,
      pending_leaves: q.get("SELECT COUNT(*) AS n FROM leave_requests WHERE company_id = ? AND status = 'pending'", c.id).n,
      pending_time: q.get("SELECT COUNT(*) AS n FROM time_requests WHERE company_id = ? AND status = 'pending'", c.id).n,
      medical_todo: active.filter((e) => !e.medical_visit_date && e.contract_type !== 'STAGE').length,
      payroll: lastPeriod ? { period: lastPeriod, gross: Math.round(pay.reduce((s, p) => s + p.brut, 0) * 100) / 100, cost: Math.round(pay.reduce((s, p) => s + p.totals.employer_cost, 0) * 100) / 100, net: Math.round(pay.reduce((s, p) => s + p.totals.net_paid, 0) * 100) / 100 } : null,
      cyclone_level: c.cyclone_level,
    };
  }

  app.get('/api/group/overview', auth, (req, res) => {
    const g = groupOf(req.user.company_id);
    const viewer = g && isViewer(req.user.id, g.id);
    let companies;
    if (viewer) companies = q.all('SELECT * FROM companies WHERE group_id = ? ORDER BY region, name', g.id);
    else {
      companies = q.all(`SELECT c.* FROM memberships m JOIN companies c ON c.id = m.company_id WHERE m.user_id = ? AND m.role = 'admin' ORDER BY c.region, c.name`, req.user.id);
      if (!companies.length) throw new HttpError(403, 'Vue de groupe réservée au gérant et aux administrateurs de plusieurs sociétés');
    }
    const rows = companies.map(companyStats);
    const regions = {};
    for (const r of rows) {
      const k = r.region || 'Non précisé';
      regions[k] ||= { region: k, companies: 0, headcount: 0, etp: 0, cost: 0 };
      regions[k].companies++; regions[k].headcount += r.headcount; regions[k].etp = Math.round((regions[k].etp + r.etp) * 10) / 10; regions[k].cost += r.payroll?.cost || 0;
    }
    audit(req, 'group.overview', { companies: rows.length });
    res.json({
      group: g ? { id: g.id, name: g.name } : null, viewer: Boolean(viewer), companies: rows, regions: Object.values(regions),
      totals: { headcount: rows.reduce((s, r) => s + r.headcount, 0), etp: Math.round(rows.reduce((s, r) => s + r.etp, 0) * 10) / 10, apprentices: rows.reduce((s, r) => s + r.apprentices, 0), cost: Math.round(rows.reduce((s, r) => s + (r.payroll?.cost || 0), 0) * 100) / 100 },
    });
  });
}

module.exports = { register };
