'use strict';
// Inscription des salariés en libre-service, avec leur identifiant personnel :
//  - l'administrateur crée UN lien d'équipe (à afficher, envoyer par SMS/WhatsApp, mettre en QR code) ;
//  - chaque salarié y crée sa demande : prénom, nom, date de naissance, e-mail et téléphone personnels,
//    adresse, contact d'urgence, et choisit son mot de passe ;
//  - l'administrateur valide en rattachant la demande à la bonne fiche (proposée d'après le nom) ou en créant
//    la fiche ; le compte est alors ouvert et l'e-mail personnel sert d'identifiant de connexion.
// Les coordonnées personnelles sont chiffrées (perso_enc) et réservées au service RH et au salarié lui-même.

const PERSO = ['email', 'phone', 'address', 'postal_code', 'city', 'emergency_name', 'emergency_phone', 'emergency_relation'];
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
const nameKey = (f, l) => `${norm(f)} ${norm(l)}`.split(' ').filter(Boolean).sort().join(' ');
const { companyDomains, isCompanyDomain, domainOf } = require('../lib/persoextract');
const isMail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || ''));
const isPhone = (v) => /^[+0-9 .()-]{6,20}$/.test(String(v || '')) && (String(v).match(/\d/g) || []).length >= 6;

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, encrypt, decrypt, hashPassword, token, sha256, mail } = ctx;
  const add = (t, c, d) => { if (!q.all(`PRAGMA table_info("${t}")`).some((x) => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`); };
  add('employees', 'perso_enc', 'TEXT');
  add('companies', 'signup_token_hash', 'TEXT');
  add('companies', 'signup_token_enc', 'TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS signup_requests (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    first_name TEXT NOT NULL, last_name TEXT NOT NULL, birth_date TEXT, email TEXT NOT NULL COLLATE NOCASE, password_hash TEXT NOT NULL, perso_enc TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','refused')), employee_id INTEGER, reason TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT, decided_by INTEGER)`);

  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  const persoOf = (enc) => { if (!enc) return {}; try { return JSON.parse(decrypt(enc)) || {}; } catch { return {}; } };
  /** Coordonnées personnelles vérifiées ; seuls les champs envoyés sont pris en compte. */
  function cleanPerso(b, base = {}) {
    const out = { ...base };
    for (const k of PERSO) if (b[k] !== undefined) out[k] = str(b[k], k === 'address' ? 200 : 120);
    if (out.email) out.email = out.email.toLowerCase();
    if (out.email && !isMail(out.email)) throw bad('E-mail personnel invalide');
    if (out.phone && !isPhone(out.phone)) throw bad('Téléphone personnel invalide');
    if (out.emergency_phone && !isPhone(out.emergency_phone)) throw bad("Téléphone du contact d'urgence invalide");
    if (out.postal_code && !/^\d{5}$/.test(out.postal_code)) throw bad('Code postal : 5 chiffres');
    for (const k of Object.keys(out)) if (!out[k]) delete out[k];
    return out;
  }
  // Reprise : l'ancienne case libre « Contact personnel » est répartie en téléphone et e-mail personnels
  for (const e of q.all("SELECT id, personal_contact, perso_enc FROM employees WHERE personal_contact IS NOT NULL AND personal_contact <> ''")) {
    const p = persoOf(e.perso_enc), txt = String(e.personal_contact);
    const mail1 = (txt.match(/[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+/) || [])[0], tel = (txt.match(/(?:\+?\d[\d .-]{5,}\d)/) || [])[0];
    if (!mail1 && !tel) continue;
    if (mail1 && !p.email) p.email = mail1.toLowerCase();
    if (tel && !p.phone && isPhone(tel.trim())) p.phone = tel.trim();
    const rest = txt.replace(mail1 || '\u0000', '').replace(tel || '\u0000', '').replace(/^[\s,;:/·|-]+|[\s,;:/·|-]+$/g, '').replace(/^(perso|personnel|tel|tél|mail|e-mail)[\s.:]*$/i, '').trim();
    q.run('UPDATE employees SET perso_enc = ?, personal_contact = ? WHERE id = ?', encrypt(JSON.stringify(p)), rest || null, e.id);
  }
  const filled = (p) => ['email', 'phone', 'address', 'city'].filter((k) => p[k]).length;
  /** Une adresse au nom de domaine de l'entreprise est professionnelle : elle va dans les coordonnées pro. */
  const notPro = (companyId, p) => {
    if (!p.email) return;
    const doms = companyDomains([...q.all('SELECT email_pro FROM employees WHERE company_id = ?', companyId).map((e) => e.email_pro),
      ...q.all('SELECT u.email FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.company_id = ?', companyId).map((u) => u.email)]);
    if (isCompanyDomain(domainOf(p.email), doms, q.get('SELECT name FROM companies WHERE id = ?', companyId)?.name)) throw bad(`${p.email} est une adresse professionnelle (@${domainOf(p.email)}) : indiquez-la dans les coordonnées pro, et mettez ici une adresse personnelle`);
  };
  const origin = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;

  // ---------- Coordonnées personnelles ----------
  app.get('/api/me/perso', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const e = q.get('SELECT perso_enc, birth_date FROM employees WHERE id = ? AND company_id = ?', req.user.employee_id, req.user.company_id);
    if (!e) throw new HttpError(404, 'Fiche introuvable');
    res.json({ ...persoOf(e.perso_enc), birth_date: e.birth_date || '' });
  });
  app.put('/api/me/perso', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const e = q.get('SELECT id, perso_enc FROM employees WHERE id = ? AND company_id = ?', req.user.employee_id, req.user.company_id);
    if (!e) throw new HttpError(404, 'Fiche introuvable');
    const p = cleanPerso(req.body || {}, persoOf(e.perso_enc));
    if ((req.body || {}).email) notPro(req.user.company_id, p);
    q.run('UPDATE employees SET perso_enc = ? WHERE id = ?', Object.keys(p).length ? encrypt(JSON.stringify(p)) : null, e.id);
    audit(req, 'employee.perso_self', { employee_id: e.id });
    res.json({ ok: true });
  });
  app.get('/api/employees/:id/perso', auth, role('admin'), (req, res) => {
    const e = q.get('SELECT perso_enc, personal_contact FROM employees WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!e) throw new HttpError(404, 'Salarié introuvable');
    res.json({ ...persoOf(e.perso_enc), note: e.personal_contact || '' });
  });
  app.put('/api/employees/:id/perso', auth, role('admin'), (req, res) => {
    const e = q.get('SELECT id, perso_enc FROM employees WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!e) throw new HttpError(404, 'Salarié introuvable');
    const p = cleanPerso(req.body || {}, persoOf(e.perso_enc));
    if ((req.body || {}).email) notPro(req.user.company_id, p);
    q.run('UPDATE employees SET perso_enc = ? WHERE id = ?', Object.keys(p).length ? encrypt(JSON.stringify(p)) : null, e.id);
    audit(req, 'employee.perso', { employee_id: e.id });
    res.json({ ok: true });
  });
  /** Tableau des salariés : coordonnées personnelles de tous (administrateur RH seulement). */
  app.get('/api/employees-perso', auth, role('admin'), (req, res) => {
    const out = {};
    for (const e of q.all('SELECT id, perso_enc FROM employees WHERE company_id = ?', req.user.company_id)) {
      const p = persoOf(e.perso_enc);
      out[e.id] = { email: p.email || '', phone: p.phone || '', city: p.city || '', emergency: Boolean(p.emergency_phone), complete: filled(p) === 4 };
    }
    res.json(out);
  });

  // ---------- Lien d'inscription de l'équipe ----------
  app.get('/api/inscription-lien', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT signup_token_enc FROM companies WHERE id = ?', req.user.company_id);
    let t = null; try { t = c.signup_token_enc ? decrypt(c.signup_token_enc) : null; } catch { t = null; }
    res.json({ enabled: Boolean(t), url: t ? `${origin(req)}/?inscription=${t}` : null,
      pending: q.get("SELECT COUNT(*) AS n FROM signup_requests WHERE company_id = ? AND status = 'pending'", req.user.company_id).n });
  });
  app.post('/api/inscription-lien', auth, role('admin'), (req, res) => {
    const on = (req.body || {}).action !== 'disable';
    const t = on ? token() : null;
    q.run('UPDATE companies SET signup_token_hash = ?, signup_token_enc = ? WHERE id = ?', t ? sha256(Buffer.from(t)) : null, t ? encrypt(t) : null, req.user.company_id);
    audit(req, on ? 'signup.link_create' : 'signup.link_disable', {});
    res.json({ enabled: on, url: t ? `${origin(req)}/?inscription=${t}` : null });
  });

  const companyOf = (t) => {
    const c = t && q.get('SELECT id, name FROM companies WHERE signup_token_hash = ?', sha256(Buffer.from(String(t))));
    if (!c) throw new HttpError(404, "Ce lien d'inscription n'est plus valable : demandez le nouveau lien à votre employeur");
    return c;
  };
  app.get('/api/inscription/:token', (req, res) => { const c = companyOf(req.params.token); res.json({ company: c.name }); });

  const tries = new Map();
  app.post('/api/inscription/:token', async (req, res, next) => {
    try {
      const ip = req.ip || 'x', a = tries.get(ip) || { n: 0, since: Date.now() };
      if (Date.now() - a.since > 3600000) { a.n = 0; a.since = Date.now(); }
      if (++a.n > 10) throw new HttpError(429, 'Trop de demandes, réessayez plus tard');
      tries.set(ip, a);
      const c = companyOf(req.params.token);
      const b = req.body || {};
      const first = str(b.first_name, 60), last = str(b.last_name, 60), email = str(b.email, 120).toLowerCase(), birth = str(b.birth_date, 10);
      if (!first || !last) throw bad('Prénom et nom obligatoires');
      if (!isMail(email)) throw bad('Adresse e-mail invalide');
      if (birth && !/^\d{4}-\d{2}-\d{2}$/.test(birth)) throw bad('Date de naissance invalide');
      { const w = require('../lib/protection').weakPassword(b.password, b.email); if (w) throw bad(w); }
      if (!b.rgpd) throw bad("Merci de cocher la case d'information sur vos données");
      const perso = cleanPerso({ ...b, email });
      if (!perso.phone) throw bad('Téléphone personnel obligatoire');
      if (q.get('SELECT 1 FROM users WHERE lower(email) = ?', email)) throw bad('Un compte existe déjà avec cette adresse : connectez-vous (ou « mot de passe oublié »)');
      if (q.get("SELECT 1 FROM signup_requests WHERE lower(email) = ? AND status = 'pending'", email)) throw bad('Une demande est déjà en attente avec cette adresse : votre employeur doit la valider');
      q.run('INSERT INTO signup_requests (company_id, first_name, last_name, birth_date, email, password_hash, perso_enc) VALUES (?,?,?,?,?,?,?)',
        c.id, first, last, birth || null, email, hashPassword(String(b.password)), encrypt(JSON.stringify(perso)));
      q.run('INSERT INTO audit_log (company_id, user_id, action, detail) VALUES (?,?,?,?)', c.id, null, 'signup.request', JSON.stringify({}));
      // Prévenir les administrateurs (notification par e-mail si activée)
      try {
        const admins = q.all("SELECT u.email FROM users u WHERE u.company_id = ? AND u.role = 'admin'", c.id);
        if (mail && mail.cfgOf(c.id).enabled) for (const u of admins) await mail.send(c.id, { to: u.email, subject: "Nouvelle demande d'accès salarié", title: "Nouvelle demande d'accès",
          lines: [`${first} ${last.toUpperCase()} a demandé à créer son espace salarié.`, 'Validez-la dans Salariés › Accès des salariés.'], url: `${origin(req)}/#/salaries`, button: 'Voir la demande', category: 'invitation' });
      } catch { /* e-mail facultatif */ }
      res.status(201).json({ ok: true, company: c.name });
    } catch (err) { next(err); }
  });

  // ---------- Validation par l'administrateur ----------
  app.get('/api/inscriptions', auth, role('admin'), (req, res) => {
    const emps = q.all(`SELECT e.id, e.first_name, e.last_name, e.birth_date, e.job_title, e.active,
        EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id) AS has_account FROM employees e WHERE e.company_id = ? AND COALESCE(e.hors_effectif, 0) = 0`, req.user.company_id);
    const rows = q.all("SELECT * FROM signup_requests WHERE company_id = ? AND (status = 'pending' OR decided_at > datetime('now', '-30 days')) ORDER BY status = 'pending' DESC, created_at DESC", req.user.company_id);
    res.json(rows.map((r) => {
      const p = persoOf(r.perso_enc);
      const k = nameKey(r.first_name, r.last_name);
      const match = emps.filter((e) => !e.has_account && e.active && (nameKey(e.first_name, e.last_name) === k || (r.birth_date && e.birth_date === r.birth_date && norm(e.last_name) === norm(r.last_name))));
      return { id: r.id, first_name: r.first_name, last_name: r.last_name, birth_date: r.birth_date, email: r.email, phone: p.phone || '', city: p.city || '',
        status: r.status, created_at: r.created_at, employee_id: r.employee_id, reason: r.reason, suggestion: match.length === 1 ? match[0].id : null };
    }));
  });

  app.post('/api/inscriptions/:id/valider', auth, role('admin'), async (req, res, next) => {
    try {
      const r = q.get("SELECT * FROM signup_requests WHERE id = ? AND company_id = ? AND status = 'pending'", req.params.id, req.user.company_id);
      if (!r) throw new HttpError(404, 'Demande introuvable ou déjà traitée');
      const b = req.body || {};
      if (q.get('SELECT 1 FROM users WHERE lower(email) = ?', r.email)) throw bad('Cette adresse sert déjà à un compte');
      const perso = persoOf(r.perso_enc);
      db.exec('BEGIN');
      let empId;
      try {
        if (b.employee_id) {
          const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', b.employee_id, req.user.company_id);
          if (!e) throw bad('Fiche introuvable');
          if (q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id)) throw bad('Ce salarié a déjà un accès');
          empId = e.id;
          // Les coordonnées que le salarié vient de saisir sont les plus récentes
          q.run('UPDATE employees SET perso_enc = ?, birth_date = COALESCE(birth_date, ?) WHERE id = ?', encrypt(JSON.stringify({ ...persoOf(e.perso_enc), ...perso })), r.birth_date, e.id);
        } else {
          const start = str(b.start_date, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw bad("Date d'entrée obligatoire pour créer la fiche");
          const ct = ['CDI', 'CDD', 'APPRENTISSAGE', 'STAGE'].includes(b.contract_type) ? b.contract_type : 'CDI';
          empId = Number(q.run('INSERT INTO employees (company_id, first_name, last_name, start_date, contract_type, job_title, birth_date, perso_enc) VALUES (?,?,?,?,?,?,?,?)',
            req.user.company_id, r.first_name, r.last_name.toUpperCase(), start, ct, str(b.job_title, 120) || null, r.birth_date, encrypt(JSON.stringify(perso))).lastInsertRowid);
        }
        const u = q.run("INSERT INTO users (company_id, employee_id, email, password_hash, role) VALUES (?,?,?,?,'employee')", req.user.company_id, empId, r.email, r.password_hash);
        q.run("INSERT INTO memberships (user_id, company_id, role, employee_id) VALUES (?,?,'employee',?)", u.lastInsertRowid, req.user.company_id, empId);
        q.run('DELETE FROM invitations WHERE employee_id = ? AND used_at IS NULL', empId);
        q.run("UPDATE signup_requests SET status = 'approved', employee_id = ?, password_hash = '', decided_at = datetime('now'), decided_by = ? WHERE id = ?", empId, req.user.id, r.id);
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }
      audit(req, 'signup.approve', { employee_id: empId, created: !b.employee_id });
      let emailed = false;
      if (mail && mail.cfgOf(req.user.company_id).enabled) {
        const s = await mail.send(req.user.company_id, { to: r.email, subject: 'Votre espace salarié est ouvert', title: `Bienvenue ${r.first_name} !`,
          lines: ['Votre employeur a validé votre demande : vous pouvez vous connecter avec votre adresse e-mail et le mot de passe que vous avez choisi.'], url: origin(req), button: 'Me connecter', category: 'invitation' }).catch(() => null);
        emailed = Boolean(s?.ok);
      }
      res.json({ ok: true, employee_id: empId, emailed });
    } catch (err) { next(err); }
  });

  app.post('/api/inscriptions/:id/refuser', auth, role('admin'), (req, res) => {
    const r = q.get("SELECT id FROM signup_requests WHERE id = ? AND company_id = ? AND status = 'pending'", req.params.id, req.user.company_id);
    if (!r) throw new HttpError(404, 'Demande introuvable ou déjà traitée');
    q.run("UPDATE signup_requests SET status = 'refused', password_hash = '', perso_enc = NULL, reason = ?, decided_at = datetime('now'), decided_by = ? WHERE id = ?", str((req.body || {}).reason, 200) || null, req.user.id, r.id);
    audit(req, 'signup.refuse', {});
    res.json({ ok: true });
  });

  /** Demande en attente : message clair à la connexion plutôt que « identifiants incorrects ». */
  function pendingFor(email) {
    return q.get("SELECT 1 FROM signup_requests WHERE lower(email) = ? AND status = 'pending'", String(email || '').toLowerCase());
  }
  return { pendingFor, persoOf };
}

module.exports = { register, PERSO };
