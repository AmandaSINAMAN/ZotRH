'use strict';
const { isIntern } = require('./lib/stage');

const express = require('express');
const cookieParser = require('cookie-parser');
const path = require('node:path');

const { encrypt, decrypt, hashPassword, verifyPassword, token } = require('./lib/secret');
const { normalizeIban, isValidIban, isValidBic, maskIban } = require('./lib/iban');
const Corbeille = require('./lib/corbeille');
const { matchSite, reverseGeocode } = require('./lib/geo');
const { weeklySummary, pairPunches, weekStart: weekStartOf, deductBreaks } = require('./lib/timesheet');
const { splitRcc, forEmployee } = require('./lib/timepolicy');
const { buildSalaryTransfer } = require('./lib/sepa');
const { checkEmployeeWeek, shiftInterval } = require('./lib/planning');
const { extractPages, findPeriod, findNetPaid, matchPage, splitByEmployee, norm } = require('./lib/payslips');
const { encryptBuffer, decryptBuffer, sha256 } = require('./lib/secret');
const fs = require('node:fs');
const bridge = require('./lib/bridge');
const { parseDsn } = require('./lib/dsn');
const R = require('./lib/reunion');
const attendance = require('./routes/attendance');
const field = require('./routes/field');
const paie = require('./routes/paie');
const veilleccn = require('./routes/veilleccn');
const actualites = require('./routes/actualites');
const dpae = require('./routes/dpae');
const qualiopiRoutes = require('./routes/qualiopi');
const prepa = require('./routes/prepa');
const recrutement = require('./routes/recrutement');
const formation = require('./routes/formation');
const fournisseur = require('./routes/fournisseur');
const suivi = require('./routes/suivi');
const importer = require('./routes/importer');
const groupe = require('./routes/groupe');
const agenda = require('./routes/agenda');
const dsnRoutes = require('./routes/dsn');
const chat = require('./routes/chat');
const mutuelle = require('./routes/mutuelle');
const affichage = require('./routes/affichage');
const contrats = require('./routes/contrats');
const registre = require('./routes/registre');
const discussions = require('./routes/discussions');
const planningFixe = require('./routes/planningfixe');
const profil = require('./routes/profil');
const materiel = require('./routes/materiel');
const varsuivi = require('./routes/variables');
const etablissements = require('./routes/etablissements');
const importSalaries = require('./routes/importsalaries');
const pasImport = require('./routes/pasimport');
const sortie = require('./routes/sortie');
const arrets = require('./routes/arrets');
const compta = require('./routes/compta');
const securite = require('./routes/securite');
const protection = require('./lib/protection');
const Communes = require('./lib/communes');
const Logo = require('./lib/logo');
const frais = require('./routes/frais');
const modeles = require('./routes/modeles');
const obligations = require('./routes/obligations');
const entretiens = require('./routes/entretiens');
const docEntreprise = require('./routes/docentreprise');
const banque = require('./routes/banque');
const demandes = require('./routes/demandes');
const pushRoutes = require('./routes/push');
const mailer = require('./lib/mailer');
const mailRoutes = require('./routes/mail');
const rgpdRoutes = require('./routes/rgpd');
const doublons = require('./routes/doublons');
const fichiersDoubles = require('./routes/fichiersdoubles');
const inscription = require('./routes/inscription');
const apprendre = require('./routes/apprendre');
const indicateurs = require('./routes/indicateurs');
const bienetre = require('./routes/bienetre');
const impact = require('./routes/impact');
const taches = require('./routes/taches');
const googleTasks = require('./routes/googletasks');
const { distanceMeters } = require('./lib/geo');

const SESSION_DAYS = 7;

// Préréglages de conventions collectives (à faire vérifier par le gestionnaire de paie)
const CCN_PRESETS = {
  // Organismes de formation, IDCC 1516 : art. 10-1 (contingent 145 h, repos compensateur dans la limite
  // de 90 h, majorations légales), art. 10-6 (heures complémentaires 20 % jusqu'à 1/10), art. 12 (maladie à taux plein
  // assimilée à du travail effectif pour les congés payés)
  1516: { idcc: '1516', rcc_max_hours_year: 90, overtime_quota_hours: 145, comp_rate1: 20, cp_sick_full_paid: 1, ot_tier1_hours: 8 },
};
const AUTO_OUT_HOURS = 16; // au-delà, un nouveau badgeage repart sur une entrée

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isPeriod = (s) => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

function createApp(db, opts = {}) {
  const commerce = () => process.env.ZOTRH_COMMERCE === '1';
  const fetchImpl = opts.fetchImpl || fetch;
  const clock = opts.now || (() => new Date());
  const app = express();
  app.disable('x-powered-by');
  const production = process.env.NODE_ENV === 'production';
  // Derrière le serveur HTTPS (Caddy) de la même machine : vraie adresse IP et protocole du visiteur
  if (process.env.TRUST_PROXY) app.set('trust proxy', 'loopback');
  // Création d'espace entreprise : libre en développement ; en production, seulement pour le premier compte
  // (installation dédiée à une structure), sauf si ZOTRH_OPEN_SIGNUP=1 (offre commerciale).
  const signupOpen = () => opts.openSignup ?? (!production || process.env.ZOTRH_OPEN_SIGNUP === '1' || !db.prepare('SELECT 1 FROM companies LIMIT 1').get());
  app.use(express.json({ limit: '200kb' }));
  app.use(cookieParser());
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
      // Pas de plugins, pas d'intégration dans un cadre d'un autre site (anti-clickjacking), formulaires envoyés seulement à ZotRH
      'Content-Security-Policy': "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'",
      'Cross-Origin-Opener-Policy': 'same-origin',
      ...(production ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    });
    next();
  });

  const q = {
    get: (sql, ...a) => db.prepare(sql).get(...a),
    all: (sql, ...a) => db.prepare(sql).all(...a),
    run: (sql, ...a) => db.prepare(sql).run(...a),
  };
  const audit = (req, action, detail) =>
    q.run('INSERT INTO audit_log (company_id, user_id, action, detail) VALUES (?,?,?,?)',
      req.user.company_id, req.user.id, action, detail ? JSON.stringify(detail) : null);

  // ---------- Authentification ----------
  const loginAttempts = new Map();
  let inscriptionApi = null;
  const sec = securite.create({ q, clock });
  const mail = mailer.create({ q, fetchImpl });
  const push = pushRoutes.create({ q, sender: opts.pushSender, also: (ids, n) => mail.notifyUsers(ids, n) });

  const prot = protection.create({ q, db });
  const loginIps = new Map(); // échecs de connexion par adresse IP (toutes adresses e-mail confondues)
  function startSession(res, userId, req) {
    const t = token();
    const exp = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString(), nowIso = new Date().toISOString();
    q.run('INSERT INTO sessions (token, user_id, expires_at, created_at, last_seen, ip, device) VALUES (?,?,?,?,?,?,?)', t, userId, exp, nowIso, nowIso,
      req?.ip || null, req ? prot.deviceLabel(req.get('user-agent')) : null);
    res.cookie('zotrh_session', t, {
      httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production',
      maxAge: SESSION_DAYS * 86400000,
    });
  }

  function auth(req, res, next) {
    const t = req.cookies.zotrh_session;
    const row = t && q.get(`SELECT u.*, s.expires_at, s.last_seen, s.company_id AS active_company FROM sessions s JOIN users u ON u.id = s.user_id
                             WHERE s.token = ?`, t);
    if (!row || row.expires_at < new Date().toISOString()) return next(new HttpError(401, 'Non connecté'));
    // Déconnexion après inactivité (30 min pour les comptes RH) : seule l'activité réelle de la personne compte
    if (prot.idle(row, Date.now())) {
      q.run('DELETE FROM sessions WHERE token = ?', t);
      const err = new HttpError(401, 'Déconnecté après une période d\'inactivité, par sécurité'); err.code = 'idle'; return next(err);
    }
    if (req.get('x-zotrh-active') === '1' && (!row.last_seen || Date.now() - Date.parse(row.last_seen) > 60000)) q.run('UPDATE sessions SET last_seen = ? WHERE token = ?', new Date().toISOString(), t);
    // Société active (compte ayant accès à plusieurs sociétés) : rôle et fiche salarié propres à cette société
    if (row.active_company && row.active_company !== row.company_id) {
      const m = q.get('SELECT * FROM memberships WHERE user_id = ? AND company_id = ?', row.id, row.active_company);
      if (m) { row.home_company_id = row.company_id; row.company_id = m.company_id; row.role = m.role; row.employee_id = m.employee_id; }
    }
    row.session_token = t;
    // Vue « Mon espace salarié » d'un administrateur ou responsable : le serveur répond exactement comme à un salarié
    if (req.get('x-zotrh-view') === 'perso' && row.employee_id && ['admin', 'manager'].includes(row.role)) { row.real_role = row.role; row.role = 'employee'; }
    req.user = row;
    // Administrateur sans double authentification alors que l'entreprise l'exige : seulement l'activer
    if (sec.mustSetup(row) && !/^\/api\/(me|2fa|logout)(\/|$|\?)/.test(req.originalUrl)) {
      const err = new HttpError(403, 'Activez la double authentification pour continuer'); err.code = 'need_2fa_setup'; return next(err);
    }
    for (const h of authHooks) { try { h(row); } catch { /* sans effet sur la requête */ } }
    next();
  }
  /** Fonctions appelées à chaque requête authentifiée (ex. avenants arrivés à leur date d'effet). */
  const authHooks = [];
  const role = (...roles) => (req, res, next) =>
    roles.includes(req.user.role) ? next() : next(new HttpError(403, 'Accès réservé'));

  app.get('/api/config', (req, res) => res.json({ signup: signupOpen() }));
  app.get('/healthz', (req, res) => { db.prepare('SELECT 1').get(); res.json({ ok: true }); });

  app.post('/api/signup', (req, res) => {
    if (!signupOpen()) throw new HttpError(403, "La création d'un nouvel espace est fermée sur ce serveur. Demandez un accès à votre service RH.");
    const { companyName, siret, firstName, lastName, email, password, profile } = req.body || {};
    if (!companyName || !firstName || !lastName || !email) throw bad('Champs obligatoires manquants');
    { const w = protection.weakPassword(password, email); if (w) throw bad(w); }
    if (q.get('SELECT 1 FROM users WHERE email = ?', email)) throw bad('Adresse déjà utilisée');
    db.exec('BEGIN');
    try {
      const c = q.run('INSERT INTO companies (name, siret) VALUES (?,?)', companyName, siret || null);
      // Prestataire ou gestionnaire externe : compte d'administration seul, sans fiche salarié (hors effectif)
      const e = profile === 'externe' ? { lastInsertRowid: null } : q.run(`INSERT INTO employees (company_id, first_name, last_name, job_title, start_date)
                       VALUES (?,?,?,?,?)`, c.lastInsertRowid, firstName, lastName, profile === 'gerant' ? 'Gérant(e)' : profile === 'rh' ? 'Responsable RH' : 'Administrateur',
        R.localDate(new Date()));
      const u = q.run(`INSERT INTO users (company_id, employee_id, email, password_hash, role)
                       VALUES (?,?,?,?, 'admin')`, c.lastInsertRowid, e.lastInsertRowid, email, hashPassword(password));
      q.run("INSERT INTO memberships (user_id, company_id, role, employee_id) VALUES (?,?, 'admin', ?)", u.lastInsertRowid, c.lastInsertRowid, e.lastInsertRowid);
      q.run('UPDATE companies SET owner_user_id = ? WHERE id = ?', u.lastInsertRowid, c.lastInsertRowid);
      db.exec('COMMIT');
      startSession(res, u.lastInsertRowid, req);
      res.status(201).json({ ok: true });
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  });

  app.post('/api/login', (req, res) => {
    const { email, password } = req.body || {};
    const key = String(email || '').toLowerCase();
    const a = loginAttempts.get(key) || { n: 0, until: 0 };
    if (a.until > Date.now()) throw new HttpError(429, 'Trop de tentatives, réessayez dans quelques minutes');
    const ipKey = req.ip || '?', ia = loginIps.get(ipKey) || { n: 0, since: Date.now() };
    if (Date.now() - ia.since > 15 * 60000) { ia.n = 0; ia.since = Date.now(); }
    if (ia.n >= 30) throw new HttpError(429, 'Trop de tentatives depuis cette connexion, réessayez dans quelques minutes');
    const u = q.get('SELECT * FROM users WHERE email = ?', email || '');
    if (!u || !verifyPassword(password || '', u.password_hash)) {
      ia.n += 1; loginIps.set(ipKey, ia); if (loginIps.size > 5000) loginIps.clear();
      try { prot.onFailure(key, u, req); } catch { /* journal indisponible */ }
      a.n += 1;
      if (a.n >= 5) { a.until = Date.now() + 10 * 60000; a.n = 0; }
      loginAttempts.set(key, a);
      if (!u && inscriptionApi?.pendingFor(key)) throw new HttpError(401, "Votre demande d'accès est en attente : votre employeur doit la valider. Vous recevrez un e-mail dès que c'est fait.");
      throw new HttpError(401, 'Identifiants incorrects');
    }
    loginAttempts.delete(key);
    // Double authentification active : la session n'est ouverte qu'après le code de l'application
    if (u.totp_enabled) return res.json({ need_2fa: true, ticket: sec.challenge(u.id) });
    loginDone(res, u, req);
    res.json({ ok: true });
  });
  /** Connexion réussie : session, appareil noté, alerte par e-mail si l'appareil est nouveau. */
  function loginDone(res, u, req) {
    startSession(res, u.id, req);
    let r = { isNew: false };
    try { r = prot.onLogin(u, req); } catch { /* journal indisponible */ }
    if (r.isNew) {
      const when = new Date().toLocaleString('fr-FR', { timeZone: 'Indian/Reunion', dateStyle: 'long', timeStyle: 'short' });
      mail.send(u.company_id, { to: u.email, subject: 'Nouvelle connexion à votre compte ZotRH', title: 'Nouvelle connexion à votre compte', category: 'securite', force: true,
        lines: ['Bonjour,', `Votre compte ZotRH vient d'être utilisé depuis un appareil inhabituel : ${r.label}, le ${when} (heure de La Réunion).`,
          'Si c\'est vous, il n\'y a rien à faire.', 'Si ce n\'est pas vous : connectez-vous, changez votre mot de passe (Paramètres › Sécurité de mon compte) et cliquez sur « Déconnecter tous mes autres appareils ». Prévenez votre service RH.'] }).catch(() => {});
    }
  }
  app.post('/api/login/2fa', (req, res) => {
    const r = sec.complete((req.body || {}).ticket, (req.body || {}).code);
    if (r.error) throw new HttpError(401, r.error);
    loginDone(res, r.user, req);
    res.json({ ok: true, recovery_used: r.recovery });
  });

  // ---------- Sécurité de mon compte : mot de passe, appareils connectés, historique ----------
  db.exec('CREATE TABLE IF NOT EXISTS password_resets (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL, used_at TEXT)');
  const sid = (t) => sha256(Buffer.from(String(t))).slice(0, 16);
  app.put('/api/me/password', auth, (req, res) => {
    const { current, password } = req.body || {};
    if (!verifyPassword(current || '', req.user.password_hash)) throw new HttpError(401, 'Mot de passe actuel incorrect');
    const w = protection.weakPassword(password, req.user.email); if (w) throw bad(w);
    if (verifyPassword(password, req.user.password_hash)) throw bad('Choisissez un mot de passe différent de l\'actuel');
    q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), req.user.id);
    // Les autres appareils sont déconnectés : seul celui-ci reste connecté
    q.run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', req.user.id, req.user.session_token);
    audit(req, 'user.password_change', {});
    res.json({ ok: true });
  });
  /** Mes e-mails : à quelle adresse, et quoi (dans ce que l'entreprise a activé). */
  app.get('/api/me/mail-prefs', auth, (req, res) => {
    const u = q.get('SELECT u.email, u.mail_pref, e.email_pro, e.perso_enc FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?', req.user.id);
    const cfg = mail.cfgOf(req.user.company_id), p = mail.prefOf(u.mail_pref);
    const cats = Object.entries(mail.CATEGORIES).filter(([k]) => cfg.categories[k] && (k !== 'recap' || req.user.role === 'admin') && (k !== 'recrutement' || req.user.role === 'admin'))
      .map(([k, v]) => ({ key: k, label: v.label, on: !p.off.includes(k) }));
    res.json({ enabled: cfg.enabled, to: p.to, none: p.none, categories: cats, addresses: { login: u.email, pro: u.email_pro || '', perso: mail.persoEmail(u.perso_enc) },
      current: mail.addressOf(u, cfg), company_prefers_pro: cfg.prefer_pro });
  });
  app.put('/api/me/mail-prefs', auth, (req, res) => {
    const b = req.body || {};
    const to = ['auto', 'login', 'pro', 'perso'].includes(b.to) ? b.to : 'auto';
    const off = Array.isArray(b.off) ? b.off.filter((k) => mail.CATEGORIES[k]).slice(0, 20) : [];
    q.run('UPDATE users SET mail_pref = ? WHERE id = ?', JSON.stringify({ to, off, none: Boolean(b.none) }), req.user.id);
    audit(req, 'me.mail_prefs', { to, none: Boolean(b.none), off: off.length });
    res.json({ ok: true });
  });
  app.get('/api/me/securite', auth, (req, res) => {
    const sessions = q.all('SELECT token, created_at, last_seen, ip, device FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY COALESCE(last_seen, created_at) DESC', req.user.id, new Date().toISOString())
      .map((x) => ({ id: sid(x.token), created_at: x.created_at, last_seen: x.last_seen, ip: x.ip, device: x.device || 'Appareil', current: x.token === req.user.session_token }));
    const history = q.all('SELECT at, ip, device, result FROM login_history WHERE user_id = ? ORDER BY id DESC LIMIT 15', req.user.id);
    const failures = q.get("SELECT COUNT(*) AS n FROM login_history WHERE user_id = ? AND result = 'echec' AND at >= datetime('now', '-30 days')", req.user.id).n;
    res.json({ sessions, history, failures_30d: failures, idle_minutes: protection.IDLE_MIN[req.user.real_role || req.user.role] || protection.IDLE_MIN.employee, totp: Boolean(req.user.totp_enabled) });
  });
  app.delete('/api/me/sessions/:id', auth, (req, res) => {
    const s = q.all('SELECT token FROM sessions WHERE user_id = ?', req.user.id).find((x) => sid(x.token) === req.params.id);
    if (!s) throw new HttpError(404, 'Session introuvable');
    q.run('DELETE FROM sessions WHERE token = ?', s.token);
    audit(req, 'user.session_revoke', {});
    res.json({ ok: true });
  });
  app.post('/api/me/sessions/autres', auth, (req, res) => {
    const n = q.run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', req.user.id, req.user.session_token).changes;
    audit(req, 'user.sessions_revoke_all', { n });
    res.json({ ok: true, closed: Number(n || 0) });
  });
  // Mot de passe oublié : lien valable 30 minutes envoyé par e-mail ; la réponse est la même que l'adresse existe ou non
  const resetAsks = new Map();
  app.post('/api/password/forgot', async (req, res) => {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const k = `${email}|${req.ip}`, a = resetAsks.get(k) || [];
    const recent = a.filter((t) => Date.now() - t < 3600000);
    const msg = { ok: true, message: 'Si un compte existe avec cette adresse, un lien de réinitialisation vient d\'être envoyé. Il est valable 30 minutes.' };
    if (recent.length >= 3) return res.json(msg);
    resetAsks.set(k, [...recent, Date.now()]); if (resetAsks.size > 5000) resetAsks.clear();
    const u = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && q.get('SELECT id, email, company_id FROM users WHERE lower(email) = ?', email);
    if (u) {
      const t = token();
      q.run('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?,?,?)', sha256(Buffer.from(t)), u.id, new Date(Date.now() + 30 * 60000).toISOString());
      const origin = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
      await mail.send(u.company_id, { to: u.email, subject: 'Réinitialiser votre mot de passe ZotRH', title: 'Réinitialiser votre mot de passe', category: 'securite', force: true,
        lines: ['Bonjour,', 'Une réinitialisation du mot de passe de votre compte ZotRH a été demandée. Le lien ci-dessous est valable 30 minutes et ne sert qu\'une fois.', 'Si vous n\'êtes pas à l\'origine de cette demande, ignorez ce message : votre mot de passe actuel reste valable.'],
        url: `${origin}/?reinit=${t}`, button: 'Choisir un nouveau mot de passe' }).catch(() => {});
      audit({ user: { company_id: u.company_id, id: u.id } }, 'user.password_reset_asked', {});
    }
    res.json(msg);
  });
  app.post('/api/password/reset', (req, res) => {
    const { token: t, password } = req.body || {};
    const r = t && q.get('SELECT * FROM password_resets WHERE token_hash = ?', sha256(Buffer.from(String(t))));
    if (!r || r.used_at || r.expires_at < new Date().toISOString()) throw bad('Lien expiré ou déjà utilisé : refaites une demande');
    const u = q.get('SELECT * FROM users WHERE id = ?', r.user_id);
    const w = protection.weakPassword(password, u.email); if (w) throw bad(w);
    q.run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), u.id);
    q.run("UPDATE password_resets SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL", u.id);
    q.run('DELETE FROM sessions WHERE user_id = ?', u.id); // tous les appareils sont déconnectés
    audit({ user: { company_id: u.company_id, id: u.id } }, 'user.password_reset', {});
    res.json({ ok: true });
  });

  app.post('/api/logout', auth, (req, res) => {
    q.run('DELETE FROM sessions WHERE token = ?', req.cookies.zotrh_session);
    res.clearCookie('zotrh_session');
    res.json({ ok: true });
  });

  app.get('/api/me', auth, (req, res) => {
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const e = req.user.employee_id && q.get('SELECT * FROM employees WHERE id = ?', req.user.employee_id);
    res.json({
      user: { id: req.user.id, email: req.user.email, role: req.user.role, totp_enabled: Boolean(req.user.totp_enabled), must_setup_2fa: sec.mustSetup(req.user) },
      employee: e ? publicEmployee(e, false) : null,
      company: publicCompany(c, req.user.role === 'admin'),
      companies: q.all('SELECT m.company_id, m.role, co.name, co.region FROM memberships m JOIN companies co ON co.id = m.company_id WHERE m.user_id = ? ORDER BY co.region, co.name', req.user.id),
      group_viewer: Boolean(c.group_id && q.get('SELECT 1 FROM group_viewers WHERE user_id = ? AND group_id = ?', req.user.id, c.group_id)),
      operator: Boolean(fz && commerce() && fz.isOperator(req.user)), commerce: commerce(), publisher: Boolean(fz && fz.isPublisher(req.user)),
    });
  });

  // Information sur le bulletin électronique (art. D3243-7) : le salarié est informé, la date est
  // enregistrée, et il peut choisir le papier à tout moment.
  app.post('/api/me/ebulletin', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const choice = (req.body || {}).choice;
    if (!['electronic', 'paper'].includes(choice)) throw bad('Choix inconnu');
    const now = new Date().toISOString();
    q.run(`UPDATE employees SET ebulletin_info_at = COALESCE(ebulletin_info_at, ?), ebulletin_optout = ?,
      ebulletin_choice_at = ? WHERE id = ?`, now, choice === 'paper' ? 1 : 0, now, req.user.employee_id);
    audit(req, 'ebulletin.choice', { employee_id: req.user.employee_id, choice });
    res.json(publicEmployee(ownEmployee(req, req.user.employee_id), false));
  });

  // ---------- Entreprise ----------
  function publicCompany(c, full) {
    const out = {
      id: c.id, name: c.name, siret: c.siret, geoloc_mode: c.geoloc_mode, require_2fa: Boolean(c.require_2fa),
      qualiopi: c.qualiopi == null ? String(c.idcc) === '1516' : Boolean(c.qualiopi),
      cyclone_level: c.cyclone_level, period_end_day: c.period_end_day,
      variables_cutoff_day: c.variables_cutoff_day, ot_tier1_hours: c.ot_tier1_hours,
      overtime_mode: c.overtime_mode, overtime_allowed: Boolean(c.overtime_allowed), overtime_approval_only: Boolean(c.overtime_approval_only), punch_mode: c.punch_mode,
      punch_tolerance_min: c.punch_tolerance_min, late_warning_threshold: c.late_warning_threshold, late_alert_min: c.late_alert_min, punch_remind_mins: c.punch_remind_mins, punch_round_in: Boolean(c.punch_round_in), cp_per_month: c.cp_per_month,
      qr_mode: c.qr_mode, region: c.region, group_id: c.group_id, idcc: c.idcc, rcc_max_hours_year: c.rcc_max_hours_year, overtime_quota_hours: c.overtime_quota_hours,
      comp_rate1: c.comp_rate1, cp_sick_full_paid: Boolean(c.cp_sick_full_paid),
      posts_policy: c.posts_policy, rcc_equivalence: c.rcc_equivalence, rcc_rate: c.rcc_rate, punch_other_site: c.punch_other_site, punch_both: Boolean(c.punch_both), overtime_both: Boolean(c.overtime_both), payroll_mode: c.payroll_mode || 'zotrh', var_share: c.var_share || 'all', proposal_mode: c.proposal_mode, orgchart_file: Boolean(c.orgchart_key),
    };
    if (full) {
      out.iban_masked = maskIban(decrypt(c.iban_enc)); out.bic = c.bic; out.dual_approval = Boolean(c.dual_approval);
      out.bank_provider_id = c.bank_provider_id; out.bank_provider_name = c.bank_provider_name; out.bank_connect_available = bridge.configured();
    }
    return out;
  }

  app.put('/api/company', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    if (b.qualiopi !== undefined) q.run('UPDATE companies SET qualiopi = ? WHERE id = ?', b.qualiopi ? 1 : 0, c.id);
    let ibanEnc = c.iban_enc;
    if (b.iban) {
      if (!isValidIban(b.iban)) throw bad('IBAN invalide');
      const before = c.iban_enc ? decrypt(c.iban_enc) : null, after = normalizeIban(b.iban);
      if (before !== after) {
        ibanEnc = encrypt(after);
        q.run("UPDATE companies SET iban_changed_at = datetime('now') WHERE id = ?", c.id);
        audit(req, 'company.iban_change', { avant: before ? maskIban(before) : null, apres: maskIban(after) });
        for (const to of adminEmails(c.id)) {
          mail.send(c.id, { to, subject: 'Compte bancaire de l\'entreprise modifié', title: 'Compte bancaire de l\'entreprise modifié', category: 'securite', force: true,
            lines: [`Le compte qui paie les salaires a été modifié par ${whoIs(req)}, le ${nowRe()} (nouveau compte : ${maskIban(after)}).`, 'Si vous n\'êtes pas à l\'origine de ce changement, vérifiez-le sans attendre.'] }).catch(() => {});
        }
      }
    }
    if (b.bic && !isValidBic(b.bic)) throw bad('BIC invalide');
    if (b.geoloc_mode && !['required', 'optional', 'off'].includes(b.geoloc_mode)) throw bad('Mode de géolocalisation inconnu');
    const endDay = b.period_end_day ?? c.period_end_day;
    if (!((endDay >= 1 && endDay <= 28) || endDay === 31)) throw bad('Fin de période : jour entre 1 et 28, ou mois civil');
    if (b.region !== undefined) q.run('UPDATE companies SET region = ? WHERE id = ?', b.region ? String(b.region).slice(0, 60) : null, c.id);
    q.run(`UPDATE companies SET name=?, siret=?, iban_enc=?, bic=?, period_end_day=?, variables_cutoff_day=?,
           geoloc_mode=?, ot_tier1_hours=? WHERE id=?`,
      b.name || c.name, b.siret ?? c.siret, ibanEnc, (b.bic || c.bic || '').toUpperCase() || null,
      endDay, b.variables_cutoff_day ?? c.variables_cutoff_day, b.geoloc_mode || c.geoloc_mode,
      b.ot_tier1_hours ?? c.ot_tier1_hours, c.id);
    // Règles de temps de travail : choix réservés à l'administrateur RH
    if (b.overtime_mode !== undefined && !['pay', 'rcc'].includes(b.overtime_mode)) throw bad('Mode des heures supplémentaires inconnu');
    if (b.punch_mode !== undefined && !['free', 'validation'].includes(b.punch_mode)) throw bad('Mode de pointage inconnu');
    if (b.qr_mode !== undefined && !['off', 'optional', 'required'].includes(b.qr_mode)) throw bad('Mode QR code inconnu');
    if (b.qr_mode) q.run('UPDATE companies SET qr_mode = ? WHERE id = ?', b.qr_mode, c.id);
    if (b.punch_reminders !== undefined) q.run('UPDATE companies SET punch_reminders = ? WHERE id = ?', b.punch_reminders ? 1 : 0, c.id);
    if (b.punch_round_in !== undefined) q.run('UPDATE companies SET punch_round_in = ? WHERE id = ?', b.punch_round_in ? 1 : 0, c.id);
    if (b.late_alert_min !== undefined) {
      const v = Number(b.late_alert_min);
      if (!(Number.isInteger(v) && v >= 0 && v <= 240)) throw bad('Alerte de retard : entre 0 et 240 minutes');
      q.run('UPDATE companies SET late_alert_min = ? WHERE id = ?', v, c.id);
    }
    if (b.punch_remind_mins !== undefined) {
      const list = [...new Set(String(b.punch_remind_mins).split(/[^0-9]+/).filter(Boolean).map(Number))].filter((x) => x >= 1 && x <= 180).sort((a, x) => a - x).slice(0, 6);
      if (!list.length) throw bad('Rappels : indiquez au moins une durée en minutes (ex. 5, 10, 15)');
      q.run('UPDATE companies SET punch_remind_mins = ? WHERE id = ?', list.join(','), c.id);
    }
    if (b.rh_alerts !== undefined) q.run('UPDATE companies SET rh_alerts = ? WHERE id = ?', b.rh_alerts ? 1 : 0, c.id);
    if (b.overtime_approval_only !== undefined) q.run('UPDATE companies SET overtime_approval_only = ? WHERE id = ?', b.overtime_approval_only ? 1 : 0, c.id);
    const tol = b.punch_tolerance_min ?? c.punch_tolerance_min, lateMax = b.late_warning_threshold ?? c.late_warning_threshold;
    const cpm = b.cp_per_month ?? c.cp_per_month;
    if (!(Number.isInteger(tol) && tol >= 0 && tol <= 30)) throw bad('Tolérance : entre 0 et 30 minutes');
    if (!(Number.isInteger(lateMax) && lateMax >= 1 && lateMax <= 31)) throw bad('Seuil de retards invalide');
    if (!(cpm >= 0 && cpm <= 5)) throw bad('Acquisition mensuelle des CP invalide');
    const otMode = b.overtime_mode || c.overtime_mode;
    const rccSince = otMode === 'rcc' && c.overtime_mode !== 'rcc' ? R.localDate(clock()) : c.rcc_since;
    q.run(`UPDATE companies SET overtime_mode=?, overtime_allowed=?, punch_mode=?, punch_tolerance_min=?, late_warning_threshold=?,
      cp_per_month=?, rcc_since=? WHERE id=?`, otMode, b.overtime_allowed === undefined ? c.overtime_allowed : (b.overtime_allowed ? 1 : 0),
    b.punch_mode || c.punch_mode, tol, lateMax, cpm, rccSince, c.id);
    // Convention collective : un préréglage, puis chaque valeur reste modifiable
    const preset = b.apply_ccn ? CCN_PRESETS[b.apply_ccn] : null;
    if (b.apply_ccn && !preset) throw bad('Convention collective non prise en charge');
    const cc = { idcc: c.idcc, rcc_max_hours_year: c.rcc_max_hours_year, overtime_quota_hours: c.overtime_quota_hours, comp_rate1: c.comp_rate1, cp_sick_full_paid: c.cp_sick_full_paid, ot_tier1_hours: null, ...(preset || {}) };
    for (const k of ['idcc', 'rcc_max_hours_year', 'overtime_quota_hours', 'comp_rate1']) if (b[k] !== undefined) cc[k] = b[k] === '' ? null : b[k];
    if (b.cp_sick_full_paid !== undefined) cc.cp_sick_full_paid = b.cp_sick_full_paid ? 1 : 0;
    if (cc.rcc_max_hours_year != null && !(cc.rcc_max_hours_year >= 0 && cc.rcc_max_hours_year <= 500)) throw bad('Plafond de conversion en repos invalide');
    if (!(cc.overtime_quota_hours > 0 && cc.overtime_quota_hours <= 1000)) throw bad("Contingent d'heures supplémentaires invalide");
    if (!(Number.isInteger(cc.comp_rate1) && cc.comp_rate1 >= 10 && cc.comp_rate1 <= 100)) throw bad('Majoration des heures complémentaires : au moins 10 %');
    q.run('UPDATE companies SET idcc=?, rcc_max_hours_year=?, overtime_quota_hours=?, comp_rate1=?, cp_sick_full_paid=? WHERE id=?',
      cc.idcc, cc.rcc_max_hours_year, cc.overtime_quota_hours, cc.comp_rate1, cc.cp_sick_full_paid ? 1 : 0, c.id);
    if (preset?.ot_tier1_hours) q.run('UPDATE companies SET ot_tier1_hours=? WHERE id=?', preset.ot_tier1_hours, c.id);
    if (Array.isArray(b.overtime_modes)) {
      const modes = [...new Set(b.overtime_modes)].filter((m) => ['pay', 'rcc'].includes(m));
      if (!modes.length) throw bad('Choisissez au moins un traitement des heures supplémentaires');
      if (modes.length === 1) {
        // Un seul traitement pour tous : plus d'exception individuelle (le mode général est enregistré plus haut)
        q.run('UPDATE companies SET overtime_both = 0 WHERE id = ?', c.id);
        q.run('UPDATE employees SET overtime_mode_override = NULL, rcc_since = NULL WHERE company_id = ?', c.id);
      } else q.run('UPDATE companies SET overtime_both = 1 WHERE id = ?', c.id);
    }
    if (Array.isArray(b.punch_modes)) {
      const modes = [...new Set(b.punch_modes)].filter((m) => ['free', 'validation'].includes(m));
      if (!modes.length) throw bad('Choisissez au moins un mode de pointage');
      if (modes.length === 1) {
        // Un seul mode pour tous : plus d'exception individuelle de pointage
        q.run('UPDATE companies SET punch_mode = ?, punch_both = 0 WHERE id = ?', modes[0], c.id);
        q.run('UPDATE employees SET punch_mode_override = NULL WHERE company_id = ?', c.id);
      } else q.run('UPDATE companies SET punch_both = 1 WHERE id = ?', c.id);
    }
    if (b.proposal_mode !== undefined) {
      if (!['approval', 'inform'].includes(b.proposal_mode)) throw bad('Choix inconnu pour les créneaux ajoutés');
      q.run('UPDATE companies SET proposal_mode = ? WHERE id = ?', b.proposal_mode, c.id);
    }
    if (b.var_share !== undefined) {
      if (!['all', 'no_hours', 'internal'].includes(b.var_share)) throw bad('Choix de transmission inconnu');
      q.run('UPDATE companies SET var_share = ? WHERE id = ?', b.var_share, c.id);
    }
    if (b.payroll_mode !== undefined) {
      if (!['zotrh', 'gestionnaire', 'urssaf'].includes(b.payroll_mode)) throw bad('Mode de paie inconnu');
      q.run('UPDATE companies SET payroll_mode = ? WHERE id = ?', b.payroll_mode, c.id);
    }
    if (b.punch_other_site !== undefined) {
      if (!['own', 'validate', 'all'].includes(b.punch_other_site)) throw bad('Réglage des autres sites inconnu');
      q.run('UPDATE companies SET punch_other_site = ? WHERE id = ?', b.punch_other_site, c.id);
    }
    if (b.rcc_equivalence !== undefined) {
      if (!['majore', 'accord', 'simple', 'annualise'].includes(b.rcc_equivalence)) throw bad('Équivalence du repos compensateur inconnue');
      q.run('UPDATE companies SET rcc_equivalence = ? WHERE id = ?', b.rcc_equivalence, c.id);
    }
    if (b.rcc_rate !== undefined && b.rcc_rate !== '') {
      const r = Number(b.rcc_rate);
      if (!(Number.isInteger(r) && r >= 10 && r <= 50)) throw bad('Taux fixé par accord : entre 10 et 50 %');
      q.run('UPDATE companies SET rcc_rate = ? WHERE id = ?', r, c.id);
    }
    audit(req, 'company.update', { iban_changed: Boolean(b.iban), overtime_mode: otMode, punch_mode: b.punch_mode || c.punch_mode, ccn: b.apply_ccn || null });
    res.json(publicCompany(q.get('SELECT * FROM companies WHERE id = ?', c.id), true));
  });

  app.put('/api/company/cyclone', auth, role('admin', 'manager'), (req, res) => {
    const level = (req.body || {}).level;
    if (!['none', 'vigilance', 'orange', 'rouge'].includes(level)) throw bad('Niveau inconnu');
    q.run('UPDATE companies SET cyclone_level = ? WHERE id = ?', level, req.user.company_id);
    audit(req, 'cyclone.set', { level });
    res.json({ cyclone_level: level });
  });

  // ---------- Sites ----------
  app.get('/api/sites', auth, (req, res) => {
    // La clé de signature des QR codes ne quitte jamais le serveur (sinon on pourrait fabriquer un faux QR de pointeuse)
    res.json(q.all('SELECT * FROM sites WHERE company_id = ? ORDER BY name', req.user.company_id).map(({ qr_secret, ...x }) => ({ ...x, qr_enabled: Boolean(qr_secret),
      commune: x.commune_insee ? Communes.byInsee[x.commune_insee]?.name : null, aom: x.commune_insee ? Communes.byInsee[x.commune_insee]?.aom_label : null,
      commune_suggest: x.commune_insee ? null : (Communes.fromAddress(x.address) || Communes.fromAddress(x.name))?.insee || null })));
  });
  app.get('/api/communes', auth, (req, res) => res.json(Communes.COMMUNES));
  /** Commune de l'établissement et taux du versement mobilité en vigueur. */
  app.put('/api/sites/:id/vm', auth, role('admin'), (req, res) => {
    const site = q.get('SELECT * FROM sites WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!site) throw new HttpError(404, 'Site introuvable');
    const b = req.body || {};
    const insee = b.commune_insee ? String(b.commune_insee) : null;
    if (insee && !Communes.byInsee[insee]) throw bad('Commune inconnue');
    const vm = b.vm_rate === undefined || b.vm_rate === '' || b.vm_rate === null ? null : Number(String(b.vm_rate).replace(',', '.'));
    if (vm != null && !(vm >= 0 && vm <= 3.2)) throw bad('Taux du versement mobilité : entre 0 et 3,2 %');
    q.run('UPDATE sites SET commune_insee = ?, vm_rate = ? WHERE id = ?', insee, vm, site.id);
    audit(req, 'site.vm', { id: site.id, insee, vm });
    res.json({ ok: true });
  });

  function validateSite(b) {
    if (!b.name) throw bad('Nom du site obligatoire');
    const lat = Number(b.lat), lng = Number(b.lng), r = Number(b.radius_m ?? 150);
    if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) throw bad('Coordonnées invalides');
    if (!(r >= 30 && r <= 2000)) throw bad('Rayon entre 30 et 2000 m');
    const siret = b.siret ? String(b.siret).replace(/\s/g, '') : null;
    if (siret && !/^\d{14}$/.test(siret)) throw bad('SIRET de l\'établissement : 14 chiffres');
    const insee = b.commune_insee ? String(b.commune_insee) : (Communes.fromAddress(b.address)?.insee || null);
    if (insee && !Communes.byInsee[insee]) throw bad('Commune inconnue');
    let vm = b.vm_rate === undefined || b.vm_rate === '' || b.vm_rate === null ? null : Number(String(b.vm_rate).replace(',', '.'));
    if (vm != null && !(vm >= 0 && vm <= 3.2)) throw bad('Taux du versement mobilité : entre 0 et 3,2 %');
    return { name: b.name, address: b.address || null, lat, lng, r, siret, insee, vm };
  }

  app.post('/api/sites', auth, role('admin'), (req, res) => {
    const s = validateSite(req.body || {});
    const r = q.run('INSERT INTO sites (company_id, name, address, lat, lng, radius_m, siret, commune_insee, vm_rate) VALUES (?,?,?,?,?,?,?,?,?)',
      req.user.company_id, s.name, s.address, s.lat, s.lng, s.r, s.siret, s.insee, s.vm);
    res.status(201).json(q.get('SELECT * FROM sites WHERE id = ?', r.lastInsertRowid));
  });

  app.put('/api/sites/:id', auth, role('admin'), (req, res) => {
    const s = validateSite(req.body || {});
    const r = q.run('UPDATE sites SET name=?, address=?, lat=?, lng=?, radius_m=?, siret=?, commune_insee=?, vm_rate=? WHERE id=? AND company_id=?',
      s.name, s.address, s.lat, s.lng, s.r, s.siret, s.insee, s.vm, req.params.id, req.user.company_id);
    if (!r.changes) throw new HttpError(404, 'Site introuvable');
    res.json(q.get('SELECT * FROM sites WHERE id = ?', req.params.id));
  });

  // Salariés rattachés à un site : site principal ou site supplémentaire
  const siteIdsOf = (emp) => [emp.site_id, ...q.all('SELECT site_id FROM employee_sites WHERE employee_id = ?', emp.id).map((r) => r.site_id)].filter(Boolean);
  app.get('/api/sites/:id/employees', auth, role('admin'), (req, res) => {
    const site = q.get('SELECT id FROM sites WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!site) throw new HttpError(404, 'Site introuvable');
    res.json(q.all(`SELECT e.id, e.first_name, e.last_name, e.job_title, e.site_id, s.name AS main_site,
        EXISTS (SELECT 1 FROM employee_sites x WHERE x.employee_id = e.id AND x.site_id = ?) AS extra
      FROM employees e LEFT JOIN sites s ON s.id = e.site_id WHERE e.company_id = ? AND e.active = 1 AND e.hors_effectif = 0 ORDER BY e.last_name, e.first_name`, site.id, req.user.company_id)
      .map((e) => ({ ...e, attached: e.site_id === site.id || Boolean(e.extra), main: e.site_id === site.id })));
  });
  app.put('/api/sites/:id/employees', auth, role('admin'), (req, res) => {
    const site = q.get('SELECT id FROM sites WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!site) throw new HttpError(404, 'Site introuvable');
    const want = new Set((Array.isArray((req.body || {}).employee_ids) ? req.body.employee_ids : []).map(Number));
    db.exec('BEGIN');
    try {
      for (const e of q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0', req.user.company_id)) {
        const has = e.site_id === site.id || Boolean(q.get('SELECT 1 FROM employee_sites WHERE employee_id = ? AND site_id = ?', e.id, site.id));
        if (want.has(e.id) && !has) {
          if (!e.site_id) q.run('UPDATE employees SET site_id = ? WHERE id = ?', site.id, e.id);
          else q.run('INSERT OR IGNORE INTO employee_sites (employee_id, site_id) VALUES (?,?)', e.id, site.id);
        } else if (!want.has(e.id) && has) {
          if (e.site_id === site.id) {
            // Le site principal retiré : un site supplémentaire prend sa place, s'il y en a un
            const next = q.get('SELECT site_id FROM employee_sites WHERE employee_id = ? ORDER BY site_id LIMIT 1', e.id)?.site_id || null;
            q.run('UPDATE employees SET site_id = ? WHERE id = ?', next, e.id);
            if (next) q.run('DELETE FROM employee_sites WHERE employee_id = ? AND site_id = ?', e.id, next);
          } else q.run('DELETE FROM employee_sites WHERE employee_id = ? AND site_id = ?', e.id, site.id);
        }
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'site.employees', { site_id: site.id, count: want.size });
    res.json({ ok: true });
  });

  app.delete('/api/sites/:id', auth, role('admin'), (req, res) => {
    q.run('DELETE FROM sites WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    res.json({ ok: true });
  });

  // ---------- Salariés ----------
  function publicEmployee(e, withBank) {
    const { iban_enc, dsn_identity_enc, registre_enc, perso_enc, ...rest } = e; // eslint-disable-line no-unused-vars
    const out = { ...rest, iban_masked: maskIban(decrypt(iban_enc)), has_iban: Boolean(iban_enc) };
    // Salaire et taux d'imposition : réservés à l'administrateur RH (pas aux responsables)
    if (!withBank) { delete out.birth_date; delete out.bic; delete out.base_salary_cents; delete out.base_salary_src; delete out.pas_rate; delete out.cp_ref_gross_cents; }
    return out;
  }

  function ownEmployee(req, id) {
    const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', id, req.user.company_id);
    if (!e) throw new HttpError(404, 'Salarié introuvable');
    return e;
  }

  const EMP_FIELDS = ['first_name', 'last_name', 'job_title', 'department', 'site_id', 'contract_type',
    'cdd_reason', 'start_date', 'end_date', 'weekly_hours', 'bic', 'medical_visit_date', 'mutuelle',
    'mutuelle_proof', 'sst_trained', 'leave_balance_days', 'active', 'matricule', 'ebulletin_optout',
    'manager_id', 'phone_pro', 'email_pro', 'contact_visibility', 'cadre', 'pas_rate', 'classification', 'base_salary_cents', 'cp_ref_start', 'cp_ref_days', 'cp_ref_gross_cents'];

  function validateEmployee(b, current = {}) {
    const e = { ...current };
    for (const f of EMP_FIELDS) if (b[f] !== undefined) e[f] = b[f] === '' ? null : b[f];
    if (!e.first_name || !e.last_name) throw bad('Nom et prénom obligatoires');
    if (!isDate(e.start_date)) throw bad("Date d'entrée invalide");
    if (b.birth_date && (!isDate(b.birth_date) || b.birth_date < '1930-01-01')) throw bad('Date de naissance invalide');
    if (e.end_date && !isDate(e.end_date)) throw bad('Date de fin invalide');
    if (e.medical_visit_date && !isDate(e.medical_visit_date) && !same('medical_visit_date')) throw bad('Date de visite médicale invalide');
    if (!['CDI', 'CDD', 'APPRENTISSAGE', 'STAGE'].includes(e.contract_type || 'CDI')) throw bad('Type de contrat inconnu');
    // Une valeur déjà en fiche (souvent venue d'un import) et non modifiée ne bloque pas l'enregistrement du reste
    const same = (f) => current.id && (e[f] ?? null) === (current[f] ?? null);
    if (e.contract_type !== 'CDI' && !e.end_date && !(same('contract_type') && same('end_date'))) throw bad('Date de fin obligatoire pour ce type de contrat (CDD, apprentissage, stage)');
    if (e.bic && !isValidBic(e.bic) && !same('bic')) throw bad('BIC invalide');
    const wh = Number(e.weekly_hours ?? 35);
    if (!(wh > 0 && wh <= 48)) throw bad('Durée hebdomadaire invalide');
    e.weekly_hours = wh;
    if (b.base_salary !== undefined) e.base_salary_cents = b.base_salary === '' || b.base_salary === null ? null : Math.round(Number(b.base_salary) * 100);
    if (e.base_salary_cents != null && !(e.base_salary_cents >= 0 && e.base_salary_cents <= 10000000)) throw bad('Salaire de base invalide');
    if (e.pas_rate != null && e.pas_rate !== '' && !(Number(e.pas_rate) >= 0 && Number(e.pas_rate) <= 43)) throw bad('Taux de prélèvement à la source invalide');
    // Reprise des congés payés : brut et jours acquis de la dernière période de référence (bulletins du cabinet)
    if (b.cp_ref_gross !== undefined) e.cp_ref_gross_cents = b.cp_ref_gross === '' || b.cp_ref_gross === null ? null : Math.round(Number(String(b.cp_ref_gross).replace(',', '.')) * 100);
    if (e.cp_ref_gross_cents != null && !(e.cp_ref_gross_cents >= 0 && e.cp_ref_gross_cents <= 100000000)) throw bad('Brut de la période de référence invalide');
    if (e.cp_ref_start && !/^\d{4}-\d{2}-01$/.test(e.cp_ref_start)) throw bad('Début de la période de référence : 1er jour du mois');
    if (e.cp_ref_days != null && e.cp_ref_days !== '' && !(Number(e.cp_ref_days) >= 0 && Number(e.cp_ref_days) <= 60)) throw bad('Jours de congés acquis invalides');
    if (e.contact_visibility && !['all', 'app', 'none'].includes(e.contact_visibility)) throw bad('Visibilité des coordonnées inconnue');
    if (e.email_pro && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.email_pro) && !same('email_pro')) throw bad('E-mail professionnel invalide');
    if (e.matricule != null) e.matricule = String(e.matricule).trim().slice(0, 20) || null;
    if (b.iban !== undefined) {
      if (b.iban && !isValidIban(b.iban)) throw bad('IBAN invalide');
      e.iban_enc = b.iban ? encrypt(normalizeIban(b.iban)) : null;
    }
    return e;
  }

  /** Responsable hiérarchique : même entreprise, pas soi-même, pas de boucle. */
  function checkManager(req, managerId, selfId) {
    if (!managerId) return null;
    const id = Number(managerId);
    if (id === selfId) throw bad('Un salarié ne peut pas être son propre responsable');
    let cur = ownEmployee(req, id), guard = 0;
    while (cur.manager_id && guard++ < 50) {
      if (cur.manager_id === selfId) throw bad('Ce choix créerait une boucle dans l\'organigramme');
      cur = q.get('SELECT * FROM employees WHERE id = ?', cur.manager_id) || {};
    }
    return id;
  }

  importSalaries.register(app, { q, db, auth, role, audit, bad, HttpError });
  pasImport.register(app, { q, auth, role, audit, bad, HttpError });
  app.get('/api/employees', auth, role('admin', 'manager'), (req, res) => {
    // L'adresse de connexion (souvent personnelle) n'est jamais transmise : seulement l'existence d'un accès
    const rows = q.all(`SELECT e.*, s.name AS site_name, EXISTS (SELECT 1 FROM users u WHERE u.employee_id = e.id) AS has_account,
        EXISTS (SELECT 1 FROM invitations i WHERE i.employee_id = e.id AND i.used_at IS NULL AND i.expires_at > ?) AS invited
      FROM employees e LEFT JOIN sites s ON s.id = e.site_id
      WHERE e.company_id = ? ORDER BY e.active DESC, e.last_name`, new Date().toISOString(), req.user.company_id);
    res.json(rows.map((e) => publicEmployee(e, req.user.role === 'admin')));
  });

  // ---------- Protection des RIB (fraude au changement de coordonnées bancaires) ----------
  // Tout changement de RIB est daté, tracé, signalé par e-mail aux administrateurs (et au salarié),
  // et doit être confirmé auprès du salarié avant le prochain virement.
  const adminEmails = (companyId) => [...new Set([
    ...q.all("SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = ? AND m.role = 'admin'", companyId).map((x) => x.email),
    ...q.all("SELECT email FROM users WHERE company_id = ? AND role = 'admin'", companyId).map((x) => x.email),
  ].filter(Boolean).map((x) => x.toLowerCase()))];
  const whoIs = (req) => { const e = req.user.employee_id ? q.get('SELECT first_name, last_name FROM employees WHERE id = ?', req.user.employee_id) : null; return e ? `${e.first_name} ${e.last_name}` : req.user.email; };
  const nowRe = () => new Date().toLocaleString('fr-FR', { timeZone: 'Indian/Reunion', dateStyle: 'long', timeStyle: 'short' });
  // self = saisi par le salarié lui-même dans son espace, après avoir retapé son mot de passe : appliqué tout de suite
  function ibanChanged(req, empId, oldIban, newIban, self = false) {
    if ((oldIban || null) === (newIban || null)) return;
    q.run(`UPDATE employees SET iban_changed_at = datetime('now'), iban_changed_by = ?, iban_checked_at = ${self ? "datetime('now')" : 'NULL'} WHERE id = ?`, req.user.id, empId);
    const e = q.get('SELECT first_name, last_name FROM employees WHERE id = ?', empId);
    audit(req, 'employee.iban_change', { id: empId, avant: oldIban ? maskIban(oldIban) : null, apres: newIban ? maskIban(newIban) : null });
    const who = whoIs(req), name = `${e.first_name} ${e.last_name}`;
    for (const to of adminEmails(req.user.company_id)) {
      mail.send(req.user.company_id, { to, subject: `RIB modifié : ${name}`, title: 'Coordonnées bancaires modifiées', category: 'securite', force: true,
        lines: self ? [`${name} a ${oldIban ? 'modifié' : 'indiqué'} son RIB depuis son espace salarié, le ${nowRe()}, après avoir saisi son mot de passe.`, `Nouveau compte : ${maskIban(newIban)}. Il est utilisé dès le prochain virement.`,
          'Le salarié a reçu un e-mail de confirmation. Rien à faire de votre côté, sauf si ce changement vous paraît anormal.'] : [`Le RIB de ${name} a été ${oldIban ? 'modifié' : 'ajouté'} par ${who}, le ${nowRe()}.`, `Nouveau compte : ${newIban ? maskIban(newIban) : 'supprimé'}.`,
          'Avant le prochain virement, confirmez ce changement directement auprès du salarié (de vive voix ou au numéro que vous connaissez déjà, jamais à un numéro donné dans un e-mail).',
          'Si vous n\'êtes pas à l\'origine de ce changement, vérifiez-le sans attendre : la fraude au changement de RIB est fréquente.'] }).catch(() => {});
    }
    const u = q.get('SELECT email FROM users WHERE employee_id = ? AND company_id = ?', empId, req.user.company_id);
    if (u && (oldIban || self)) {
      mail.send(req.user.company_id, { to: u.email, subject: 'Votre RIB a été modifié dans ZotRH', title: 'Vos coordonnées bancaires ont changé', category: 'securite', force: true,
        lines: [`Bonjour ${e.first_name},`, `Le compte sur lequel votre salaire est versé a été modifié le ${nowRe()} (nouveau compte : ${newIban ? maskIban(newIban) : 'supprimé'}).`,
          'Si vous êtes à l\'origine de cette demande, il n\'y a rien à faire.', 'Sinon, prévenez immédiatement votre service RH.'] }).catch(() => {});
    }
  }
  app.post('/api/employees/:id/iban-confirme', auth, role('admin'), (req, res) => {
    const cur = ownEmployee(req, req.params.id);
    if (!cur.iban_enc) throw bad('Aucun RIB enregistré');
    q.run("UPDATE employees SET iban_checked_at = datetime('now') WHERE id = ?", cur.id);
    audit(req, 'employee.iban_confirm', { id: cur.id, iban: maskIban(decrypt(cur.iban_enc)), how: String((req.body || {}).how || '').slice(0, 100) });
    res.json({ ok: true });
  });

  /** Date de naissance (calcul du salaire minimum des apprentis, âge) : vide = inchangée. */
  const setBirth = (id, v) => {
    if (v === undefined || v === null || v === '') return;
    if (!isDate(v) || v > new Date().toISOString().slice(0, 10) || v < '1930-01-01') throw bad('Date de naissance invalide');
    q.run('UPDATE employees SET birth_date = ? WHERE id = ?', v, id);
  };
  app.post('/api/employees', auth, role('admin'), (req, res) => {
    const e = validateEmployee(req.body || {}, { contract_type: 'CDI', weekly_hours: 35, mutuelle: 'a_traiter' });
    if (e.site_id && !q.get('SELECT 1 FROM sites WHERE id=? AND company_id=?', e.site_id, req.user.company_id)) throw bad('Site inconnu');
    const r = q.run(`INSERT INTO employees (company_id, first_name, last_name, job_title, department, site_id,
      contract_type, cdd_reason, start_date, end_date, weekly_hours, iban_enc, bic, medical_visit_date, mutuelle,
      mutuelle_proof, sst_trained, leave_balance_days, matricule, ebulletin_optout, manager_id, phone_pro, email_pro, contact_visibility,
      cadre, pas_rate, classification, base_salary_cents)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    req.user.company_id, e.first_name, e.last_name, e.job_title || null, e.department || null, e.site_id || null,
    e.contract_type, e.cdd_reason || null, e.start_date, e.end_date || null, e.weekly_hours, e.iban_enc || null,
    e.bic || null, e.medical_visit_date || null, e.mutuelle || 'a_traiter', e.mutuelle_proof ? 1 : 0,
    e.sst_trained ? 1 : 0, Number(e.leave_balance_days || 0), e.matricule || null, e.ebulletin_optout ? 1 : 0,
    checkManager(req, e.manager_id, null), e.phone_pro || null, e.email_pro || null, 'all',
    e.cadre ? 1 : 0, e.pas_rate === '' || e.pas_rate == null ? null : Number(e.pas_rate), e.classification || null, e.base_salary_cents ?? null);
    setBirth(Number(r.lastInsertRowid), req.body.birth_date);
    // Stagiaire : par défaut, pas de coordonnées professionnelles à compléter
    if ([true, 1, '1', 'on', 'true'].includes(req.body.no_pro_contact) || (req.body.no_pro_contact === undefined && e.contract_type === 'STAGE' && !e.phone_pro && !e.email_pro)) q.run('UPDATE employees SET no_pro_contact = 1 WHERE id = ?', Number(r.lastInsertRowid));
    audit(req, 'employee.create', { id: Number(r.lastInsertRowid) });
    if (e.iban_enc) ibanChanged(req, Number(r.lastInsertRowid), null, decrypt(e.iban_enc));
    res.status(201).json(publicEmployee(ownEmployee(req, r.lastInsertRowid), true));
  });

  // Matricule de paie saisi directement depuis une liste (préparation de la paie), sans ouvrir la fiche
  app.put('/api/employees/:id/matricule', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const m = String(req.body?.matricule ?? '').trim().slice(0, 20);
    if (!m) throw bad('Indiquez le matricule');
    const other = q.get('SELECT first_name, last_name FROM employees WHERE company_id = ? AND id != ? AND matricule = ?', req.user.company_id, e.id, m);
    if (other) throw bad(`Ce matricule est déjà celui de ${other.first_name} ${other.last_name}`);
    q.run('UPDATE employees SET matricule = ? WHERE id = ?', m, e.id);
    audit(req, 'employee.matricule', { id: e.id });
    res.json({ ok: true, matricule: m });
  });

  app.put('/api/employees/:id', auth, role('admin'), (req, res) => {
    const cur = ownEmployee(req, req.params.id);
    const e = validateEmployee(req.body || {}, cur);
    q.run(`UPDATE employees SET first_name=?, last_name=?, job_title=?, department=?, site_id=?, contract_type=?,
      cdd_reason=?, start_date=?, end_date=?, weekly_hours=?, iban_enc=?, bic=?, medical_visit_date=?, mutuelle=?,
      mutuelle_proof=?, sst_trained=?, leave_balance_days=?, active=?, matricule=?, ebulletin_optout=?, manager_id=?, phone_pro=?,
      email_pro=?, contact_visibility=?, cadre=?, pas_rate=?, classification=?, base_salary_cents=? WHERE id=? AND company_id=?`,
    e.first_name, e.last_name, e.job_title, e.department, e.site_id, e.contract_type, e.cdd_reason, e.start_date,
    e.end_date, e.weekly_hours, e.iban_enc, e.bic, e.medical_visit_date, e.mutuelle, e.mutuelle_proof ? 1 : 0,
    e.sst_trained ? 1 : 0, Number(e.leave_balance_days || 0), e.active ? 1 : 0, e.matricule || null,
    e.ebulletin_optout ? 1 : 0, checkManager(req, e.manager_id, cur.id), e.phone_pro || null, e.email_pro || null,
    'all', e.cadre ? 1 : 0, e.pas_rate === '' || e.pas_rate == null ? null : Number(e.pas_rate),
    e.classification || null, e.base_salary_cents ?? null, cur.id, req.user.company_id);
    if ((e.base_salary_cents ?? null) !== (cur.base_salary_cents ?? null)) q.run('UPDATE employees SET base_salary_src = NULL WHERE id = ?', cur.id); // saisi à la main
    // Dates de contrat corrigées à la main : les documents plus anciens ne les remplacent plus
    if (e.start_date !== cur.start_date || (e.end_date || null) !== (cur.end_date || null) || e.contract_type !== cur.contract_type) {
      try { q.run("UPDATE employees SET dates_manual_at = datetime('now') WHERE id = ?", cur.id); } catch { /* colonne créée au démarrage */ }
    }
    if (req.body.hors_effectif !== undefined) q.run('UPDATE employees SET hors_effectif = ? WHERE id = ?', req.body.hors_effectif ? 1 : 0, cur.id);
    if (req.body.no_pro_contact !== undefined) q.run('UPDATE employees SET no_pro_contact = ? WHERE id = ?', [true, 1, '1', 'on', 'true'].includes(req.body.no_pro_contact) ? 1 : 0, cur.id);
    setBirth(cur.id, req.body.birth_date);
    q.run('UPDATE employees SET cp_ref_start = ?, cp_ref_gross_cents = ?, cp_ref_days = ? WHERE id = ?', e.cp_ref_start || null, e.cp_ref_gross_cents ?? null,
      e.cp_ref_days === '' || e.cp_ref_days == null ? null : Number(e.cp_ref_days), cur.id);
    audit(req, 'employee.update', { id: cur.id });
    if (req.body.iban !== undefined) ibanChanged(req, cur.id, cur.iban_enc ? decrypt(cur.iban_enc) : null, e.iban_enc ? decrypt(e.iban_enc) : null);
    res.json(publicEmployee(ownEmployee(req, cur.id), true));
  });

  // ---------- Administrateurs : nommés par le créateur de l'espace, 2 au maximum en plus de lui ----------
  const MAX_ADMINS = 2;
  const ownerOf = (companyId) => q.get('SELECT owner_user_id FROM companies WHERE id = ?', companyId)?.owner_user_id;
  function adminsOf(companyId) {
    const owner = ownerOf(companyId);
    return q.all(`SELECT u.id, m.role, e.first_name, e.last_name, e.job_title, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id
      LEFT JOIN employees e ON e.id = m.employee_id WHERE m.company_id = ? AND m.role = 'admin' ORDER BY u.id`, companyId)
      .map((a) => ({ id: a.id, owner: a.id === owner, name: a.first_name ? `${a.first_name} ${a.last_name}` : a.display_name || `Compte d'administration n°${a.id}`, job: a.job_title || '' }));
  }
  // Invitations d'administrateur en attente (une par personne ; un renvoi à la même personne ne compte pas en plus)
  const pendingStaffAdmins = (companyId, except = '') => {
    try { return q.get("SELECT COUNT(DISTINCT lower(email)) AS n FROM group_invites WHERE target_company_id = ? AND role = 'admin' AND used_at IS NULL AND expires_at > ? AND lower(email) <> lower(?)", companyId, new Date().toISOString(), except || '').n; } catch { return 0; }
  };
  function assertCanGrantAdmin(req, companyId = req.user.company_id, inviteEmail = '') {
    if (ownerOf(companyId) !== req.user.id) throw new HttpError(403, "Seul le créateur de l'espace peut nommer un administrateur");
    const named = adminsOf(companyId).filter((a) => !a.owner).length
      + q.get("SELECT COUNT(*) AS n FROM invitations WHERE company_id = ? AND role = 'admin' AND used_at IS NULL AND expires_at > ?", companyId, new Date().toISOString()).n
      + pendingStaffAdmins(companyId, inviteEmail);
    if (named >= MAX_ADMINS) throw bad(`${MAX_ADMINS} administrateurs au maximum en plus du créateur : retirez d'abord un administrateur`);
  }
  app.get('/api/admins', auth, role('admin'), (req, res) => {
    res.json({ admins: adminsOf(req.user.company_id), can_grant: ownerOf(req.user.company_id) === req.user.id, max: MAX_ADMINS });
  });
  // Retirer le rôle d'administrateur (le créateur seulement, jamais à lui-même)
  app.delete('/api/admins/:userId', auth, role('admin'), (req, res) => {
    const owner = ownerOf(req.user.company_id), uid = Number(req.params.userId);
    if (owner !== req.user.id) throw new HttpError(403, "Seul le créateur de l'espace peut retirer un administrateur");
    if (uid === owner) throw bad('Le créateur reste administrateur');
    const m = q.get("SELECT * FROM memberships WHERE user_id = ? AND company_id = ? AND role = 'admin'", uid, req.user.company_id);
    if (!m) throw new HttpError(404, 'Administrateur introuvable');
    const to = m.employee_id ? 'employee' : null;
    if (to) {
      q.run("UPDATE memberships SET role = 'employee' WHERE user_id = ? AND company_id = ?", uid, req.user.company_id);
      q.run("UPDATE users SET role = 'employee' WHERE id = ? AND company_id = ?", uid, req.user.company_id);
    } else {
      // Compte d'administration sans fiche salarié : il n'a plus d'usage, ses sessions sont fermées
      q.run('DELETE FROM memberships WHERE user_id = ? AND company_id = ?', uid, req.user.company_id);
      q.run("UPDATE users SET role = 'employee' WHERE id = ? AND company_id = ?", uid, req.user.company_id);
      q.run('DELETE FROM sessions WHERE user_id = ?', uid);
    }
    audit(req, 'admin.revoke', { user_id: uid });
    res.json({ ok: true });
  });

  app.post('/api/employees/:id/account', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const { email, password, role: r = 'employee' } = req.body || {};
    if (!['admin', 'manager', 'employee'].includes(r)) throw bad('Rôle inconnu');
    if (r === 'admin') assertCanGrantAdmin(req);
    if (!email || !password || password.length < 10) throw bad('E-mail et mot de passe (10 caractères min.) obligatoires');
    if (q.get('SELECT 1 FROM users WHERE email = ?', email)) throw bad('Adresse déjà utilisée');
    if (q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id)) throw bad('Ce salarié a déjà un compte');
    const nu = q.run('INSERT INTO users (company_id, employee_id, email, password_hash, role) VALUES (?,?,?,?,?)',
      req.user.company_id, e.id, email, hashPassword(password), r);
    q.run('INSERT INTO memberships (user_id, company_id, role, employee_id) VALUES (?,?,?,?)', nu.lastInsertRowid, req.user.company_id, r, e.id);
    audit(req, 'account.create', { employee_id: e.id, role: r });
    res.status(201).json({ ok: true });
  });

  // ---------- Invitations : le salarié choisit lui-même son mot de passe ----------
  const INVITE_DAYS = 7;
  app.post('/api/employees/:id/invite', auth, role('admin'), async (req, res, next) => {
   try {
    const e = ownEmployee(req, req.params.id);
    const email = String((req.body || {}).email || '').trim().toLowerCase(), r = (req.body || {}).role || 'employee';
    if (!['admin', 'manager', 'employee'].includes(r)) throw bad('Rôle inconnu');
    if (r === 'admin') assertCanGrantAdmin(req);
    // E-mail facultatif : sans lui, le salarié choisit son adresse en créant son compte, et personne ne la voit
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Adresse e-mail invalide');
    if (q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id)) throw bad('Ce salarié a déjà un accès');
    if (email && q.get('SELECT 1 FROM users WHERE lower(email) = ?', email)) throw bad('Adresse déjà utilisée par un autre compte');
    // Les liens déjà envoyés restent valables jusqu'à leur échéance : le premier utilisé ferme les autres
    const t = token();
    q.run('INSERT INTO invitations (company_id, employee_id, token_hash, email, role, expires_at, created_by) VALUES (?,?,?,?,?,?,?)',
      req.user.company_id, e.id, sha256(Buffer.from(t)), email, r, new Date(Date.now() + INVITE_DAYS * 86400000).toISOString(), req.user.id);
    audit(req, 'invitation.create', { employee_id: e.id, role: r });
    const origin = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    const url = `${origin}/?invitation=${t}`;
    // Avec les e-mails activés (Brevo), l'invitation part directement à l'adresse indiquée
    const sent = email && mail.cfgOf(req.user.company_id).enabled
      ? await mail.send(req.user.company_id, { to: email, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, subject: 'Votre espace salarié ZotRH', title: `Bienvenue ${e.first_name} !`,
        lines: [`Votre employeur vous invite à créer votre espace salarié ZotRH : planning, badgeage, congés, coffre-fort de vos documents.`, `Le lien est valable ${INVITE_DAYS} jours. Vous choisirez vous-même votre mot de passe.`], url, button: 'Créer mon espace', category: 'invitation' })
      : null;
    res.status(201).json({ url, expires_days: INVITE_DAYS, email: email || null, first_name: e.first_name, emailed: Boolean(sent?.ok), email_error: sent && !sent.ok ? sent.error : null });
   } catch (err) { next(err); }
  });

  // Envoi (ou renvoi) par e-mail d'un lien d'invitation déjà créé : le lien doit correspondre à une invitation en cours de ce salarié
  app.post('/api/employees/:id/invite/email', auth, role('admin'), async (req, res, next) => {
   try {
    const e = ownEmployee(req, req.params.id);
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Adresse e-mail invalide');
    const t = (/[?&]invitation=([A-Za-z0-9_-]+)/.exec(String((req.body || {}).url || '')) || [])[1];
    const inv = t && q.get('SELECT * FROM invitations WHERE token_hash = ? AND employee_id = ? AND used_at IS NULL AND expires_at > ?', sha256(Buffer.from(t)), e.id, new Date().toISOString());
    if (!inv) throw bad('Lien expiré ou déjà utilisé : créez un nouveau lien');
    if (!mail.cfgOf(req.user.company_id).enabled) throw bad('Les e-mails ne sont pas activés (Paramètres › E-mails) : utilisez « Copier » ou SMS / WhatsApp');
    const origin = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    const sent = await mail.send(req.user.company_id, { to: email, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, subject: 'Votre espace salarié ZotRH', title: `Bienvenue ${e.first_name} !`,
      lines: ['Votre employeur vous invite à créer votre espace salarié ZotRH : planning, badgeage, congés, coffre-fort de vos documents.', 'Vous choisirez vous-même votre mot de passe.'], url: `${origin}/?invitation=${t}`, button: 'Créer mon espace', category: 'invitation' });
    if (!sent.ok) throw bad(`E-mail non envoyé : ${sent.error || 'erreur inconnue'}`);
    audit(req, 'invitation.email', { employee_id: e.id });
    res.json({ ok: true, email });
   } catch (err) { next(err); }
  });

  // Comptes séparés : l'administrateur (compte pro) crée son compte salarié personnel, avec une adresse que personne ne verra
  app.post('/api/me/separate', auth, role('admin', 'manager'), (req, res) => {
    if (!req.user.employee_id) throw bad('Votre compte n\'est rattaché à aucune fiche salarié');
    const t = token();
    q.run("INSERT INTO invitations (company_id, employee_id, token_hash, email, role, expires_at, created_by, separate) VALUES (?,?,?,'','employee',?,?,1)",
      req.user.company_id, req.user.employee_id, sha256(Buffer.from(t)), new Date(Date.now() + INVITE_DAYS * 86400000).toISOString(), req.user.id);
    audit(req, 'account.separate_start', { employee_id: req.user.employee_id });
    const origin = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    res.status(201).json({ url: `${origin}/?invitation=${t}`, expires_days: INVITE_DAYS });
  });
  // Compte personnel déjà créé à part (autre fiche) : le compte d'administration se détache de sa fiche,
  // qui passe hors effectif (doublon) au lieu d'apparaître deux fois dans l'organigramme et l'annuaire.
  app.post('/api/me/detach', auth, role('admin', 'manager'), (req, res) => {
    if (!req.user.employee_id) throw bad('Votre compte est déjà un compte d\'administration seul');
    const target = ownEmployee(req, (req.body || {}).employee_id);
    if (target.id === req.user.employee_id) throw bad('Choisissez la fiche de votre compte personnel');
    if (!q.get('SELECT 1 FROM users WHERE employee_id = ? AND id != ?', target.id, req.user.id)) throw bad("Cette fiche n'a pas encore de compte personnel");
    const old = req.user.employee_id;
    q.run('UPDATE users SET employee_id = NULL WHERE id = ?', req.user.id);
    q.run('UPDATE memberships SET employee_id = NULL WHERE user_id = ? AND company_id = ?', req.user.id, req.user.company_id);
    if (!q.get('SELECT 1 FROM users WHERE employee_id = ?', old)) q.run('UPDATE employees SET hors_effectif = 1 WHERE id = ?', old);
    audit(req, 'account.detach', { from_employee_id: old, personal_employee_id: target.id });
    res.json({ ok: true });
  });
  // Message précis selon la raison : déjà utilisé, expiré, ou lien inconnu (incomplet, annulé)
  const inviteError = (row, who) => {
    if (!row) return new HttpError(404, `Ce lien d'invitation est incomplet ou a été annulé. Vérifiez qu'il a été ouvert en entier depuis l'e-mail, ou demandez-en un nouveau ${who}.`);
    if (row.used_at) return new HttpError(404, "Ce lien a déjà servi : l'accès est créé. Connectez-vous avec votre adresse e-mail et votre mot de passe (« Mot de passe oublié » si besoin).");
    return new HttpError(404, `Ce lien a expiré. Demandez-en un nouveau ${who}.`);
  };
  const invitationOf = (t) => {
    const i = q.get(`SELECT i.*, e.first_name, e.last_name, c.name AS company FROM invitations i JOIN employees e ON e.id = i.employee_id JOIN companies c ON c.id = i.company_id
      WHERE i.token_hash = ?`, sha256(Buffer.from(String(t || ''))));
    if (!i || i.used_at || i.expires_at < new Date().toISOString()) throw inviteError(i, 'à votre service RH');
    return i;
  };
  // Invitation d'un gérant (vue de pilotage en lecture seule, sans fiche salarié)
  const gerantInvite = (t) => {
    let g = null;
    try { g = q.get('SELECT gi.*, c.name AS company FROM group_invites gi JOIN companies c ON c.id = gi.company_id WHERE gi.token_hash = ?', sha256(Buffer.from(String(t || '')))); } catch { /* table absente */ }
    if (g && (g.used_at || g.expires_at < new Date().toISOString())) throw inviteError(g, 'au service RH');
    return g;
  };
  app.get('/api/invitations/:token', (req, res, next) => {
    const g = gerantInvite(req.params.token);
    if (g) {
      const role = g.role || 'gerant', co = g.target_company_id ? q.get('SELECT name FROM companies WHERE id = ?', g.target_company_id)?.name : g.company;
      return res.json({ first_name: String(g.display_name || '').split(' ')[0] || '', last_name: '', company: co, email: g.email, gerant: role === 'gerant', staff_role: role === 'gerant' ? null : role });
    }
    next();
  });
  app.post('/api/invitations/:token', (req, res, next) => {
    const g = gerantInvite(req.params.token);
    if (!g) return next();
    const { password } = req.body || {};
    { const w = protection.weakPassword(password, g.email); if (w) throw bad(w); }
    if (q.get('SELECT 1 FROM users WHERE lower(email) = ?', g.email)) throw bad('Un accès existe déjà avec cette adresse : connectez-vous');
    db.exec('BEGIN');
    let nu;
    try {
      const role = g.role || 'gerant';
      if (role === 'gerant') {
        nu = q.run("INSERT INTO users (company_id, email, password_hash, role, display_name) VALUES (?,?,?,'employee',?)", g.company_id, g.email, hashPassword(password), g.display_name || null);
        q.run("INSERT OR IGNORE INTO memberships (user_id, company_id, role) VALUES (?,?,'employee')", nu.lastInsertRowid, g.company_id);
        q.run('INSERT OR IGNORE INTO group_viewers (user_id, group_id) VALUES (?,?)', nu.lastInsertRowid, g.group_id);
      } else {
        // Administrateur RH ou responsable : compte de gestion dans la société visée (sans fiche salarié)
        const tgt = g.target_company_id || g.company_id, r0 = role === 'gerant_admin' ? 'admin' : role;
        nu = q.run('INSERT INTO users (company_id, email, password_hash, role, display_name) VALUES (?,?,?,?,?)', tgt, g.email, hashPassword(password), r0, g.display_name || null);
        q.run('INSERT OR IGNORE INTO memberships (user_id, company_id, role) VALUES (?,?,?)', nu.lastInsertRowid, tgt, r0);
        // Gérant qui gère aussi : vue de pilotage du groupe en plus
        if (role === 'gerant_admin' && g.group_id) q.run('INSERT OR IGNORE INTO group_viewers (user_id, group_id) VALUES (?,?)', nu.lastInsertRowid, g.group_id);
      }
      q.run("UPDATE group_invites SET used_at = datetime('now') WHERE id = ? OR (lower(email) = lower(?) AND used_at IS NULL)", g.id, g.email);
      q.run('INSERT INTO audit_log (company_id, user_id, action, detail) VALUES (?,?,?,?)', g.company_id, nu.lastInsertRowid, role === 'gerant' ? 'invitation.gerant_accept' : 'invitation.staff_accept', JSON.stringify({ role }));
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    startSession(res, nu.lastInsertRowid, req);
    res.status(201).json({ ok: true });
  });
  app.get('/api/invitations/:token', (req, res) => {
    const i = invitationOf(req.params.token);
    res.json({ first_name: i.first_name, last_name: i.last_name, company: i.company, email: i.email || null, separate: Boolean(i.separate) });
  });
  app.post('/api/invitations/:token', (req, res) => {
    const i = invitationOf(req.params.token);
    const { password } = req.body || {};
    const email = i.email || String((req.body || {}).email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Adresse e-mail invalide');
    { const w = protection.weakPassword(password, email); if (w) throw bad(w); }
    if (q.get('SELECT 1 FROM users WHERE lower(email) = ?', email)) throw bad(i.separate ? 'Cette adresse sert déjà à un compte : choisissez votre adresse personnelle' : 'Un accès existe déjà avec cette adresse : connectez-vous');
    db.exec('BEGIN');
    try {
      if (i.separate) {
        // Le compte administrateur n'est plus rattaché à la fiche salarié : il devient un compte purement professionnel
        q.run("UPDATE users SET employee_id = NULL WHERE employee_id = ? AND role IN ('admin','manager')", i.employee_id);
        q.run("UPDATE memberships SET employee_id = NULL WHERE employee_id = ? AND role IN ('admin','manager')", i.employee_id);
      } else if (q.get('SELECT 1 FROM users WHERE employee_id = ?', i.employee_id)) throw bad('Un accès existe déjà : connectez-vous');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    let nu;
    try {
      nu = q.run('INSERT INTO users (company_id, employee_id, email, password_hash, role) VALUES (?,?,?,?,?)', i.company_id, i.employee_id, email, hashPassword(password), i.role);
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    q.run('INSERT INTO memberships (user_id, company_id, role, employee_id) VALUES (?,?,?,?)', nu.lastInsertRowid, i.company_id, i.role, i.employee_id);
    q.run("UPDATE invitations SET used_at = datetime('now') WHERE id = ? OR (employee_id = ? AND separate IS ? AND used_at IS NULL)", i.id, i.employee_id, i.separate);
    q.run('INSERT INTO audit_log (company_id, user_id, action, detail) VALUES (?,?,?,?)', i.company_id, nu.lastInsertRowid, i.separate ? 'account.separate_done' : 'invitation.accept', JSON.stringify({ employee_id: i.employee_id }));
    db.exec('COMMIT');
    startSession(res, nu.lastInsertRowid, req);
    res.status(201).json({ ok: true });
  });

  // ---------- Premiers pas (administrateur) ----------
  app.get('/api/onboarding', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id), id = c.id;
    const n = (sql) => q.get(sql, id).n;
    let mut = {}, aff = {}; try { mut = JSON.parse(c.mutuelle_info || '{}'); aff = JSON.parse(c.affichage_info || '{}'); } catch { /* fiche absente */ }
    const emps = n('SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0');
    res.json({ steps: [
      { key: 'entreprise', label: 'Entreprise et sites (adresse, position, SIRET)', done: n('SELECT COUNT(*) AS n FROM sites WHERE company_id = ?') > 0, href: '#/parametres' },
      { key: 'regles', label: 'Règles de temps de travail et convention collective', done: Boolean(c.idcc), href: '#/parametres' },
      { key: 'salaries', label: 'Ajouter les salariés (un par un ou import Excel)', done: emps > 1, href: '#/salaries' },
      { key: 'acces', label: 'Inviter les salariés à créer leur accès', done: n('SELECT COUNT(*) AS n FROM users WHERE company_id = ?') > 1 || n('SELECT COUNT(*) AS n FROM invitations WHERE company_id = ?') > 0, href: '#/salaries' },
      { key: 'paie', label: 'Paramètres de paie (adresse, taux AT, mutuelle, prévoyance)', done: Boolean(c.address && c.at_rate != null), href: '#/paie' },
      // Fiches des salariés (adhésion ou dispense) reprises à l'import : l'étape compte comme faite
      { key: 'mutuelle', label: 'Fiche et documents de la mutuelle', done: Boolean(mut.organisme) || n("SELECT COUNT(*) AS n FROM documents WHERE company_id = ? AND kind = 'mutuelle'") > 0 || n("SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND active = 1 AND mutuelle IN ('adherent','dispense')") > 0, href: '#/mutuelle-rh' },
      { key: 'affichage', label: 'Affichage obligatoire et documents internes', done: Boolean(aff.inspection), href: '#/affichage' },
    ] });
  });

  // ---------- Badgeage ----------
  function lastPunch(employeeId) {
    return q.get('SELECT * FROM punches WHERE employee_id = ? ORDER BY ts DESC LIMIT 1', employeeId);
  }
  function nextPunchType(employeeId, now = new Date()) {
    const last = lastPunch(employeeId);
    if (last && last.type === 'in' && now - new Date(last.ts) < AUTO_OUT_HOURS * 3600000) return 'out';
    return 'in';
  }

  app.get('/api/punch/status', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const c = q.get('SELECT cyclone_level, geoloc_mode FROM companies WHERE id = ?', req.user.company_id);
    const now = clock();
    const today = R.localDate(now);
    const punches = q.all('SELECT * FROM punches WHERE employee_id = ? AND ts >= ? ORDER BY ts',
      req.user.employee_id, new Date(now.getTime() - 36 * 3600000).toISOString())
      .filter((p) => R.localDate(p.ts) === today);
    const { intervals } = pairPunches(punches);
    res.json({
      ...att.statusInfo(ownEmployee(req, req.user.employee_id), q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id), now),
      next: nextPunchType(req.user.employee_id, now), punches_today: punches,
      worked_minutes_today: intervals.reduce((s, i) => s + i.minutes, 0),
      cyclone_level: c.cyclone_level, geoloc_mode: c.geoloc_mode,
      holiday: R.holidays(Number(today.slice(0, 4)))[today] || null,
    });
  });

  app.post('/api/punch', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    if (c.cyclone_level === 'rouge') {
      throw new HttpError(409, 'Alerte rouge cyclonique : les sites sont fermés, le badgeage est suspendu.');
    }
    const b = req.body || {};
    const hasPos = typeof b.lat === 'number' && typeof b.lng === 'number';
    if (c.geoloc_mode === 'required' && !hasPos) {
      throw bad('Position nécessaire pour badger. Autorisez la localisation, ou demandez une correction à votre responsable.');
    }
    const emp = ownEmployee(req, req.user.employee_id);
    const now = clock();
    // Lieux reconnus : les sites de l'entreprise et, pour les salariés de terrain, le lieu des
    // rendez-vous planifiés ce jour-là (salon, client, événement…)
    const sites = q.all('SELECT * FROM sites WHERE company_id = ?', c.id);
    const places = [...sites, ...fld.fieldPlaces(emp.id, R.localDate(now))];
    let m = c.geoloc_mode !== 'off' && hasPos
      ? matchSite({ lat: b.lat, lng: b.lng, accuracy: b.accuracy }, places)
      : { site: null, distance: null, inZone: c.geoloc_mode === 'off' };
    // QR code du site : la position doit confirmer qu'on est bien devant l'affiche
    const qrSite = b.qr ? fld.siteFromQr(c.id, b.qr) : null;
    if (qrSite) {
      if (hasPos && c.geoloc_mode !== 'off') {
        const d = Math.round(distanceMeters(b.lat, b.lng, qrSite.lat, qrSite.lng));
        if (d > qrSite.radius_m + Math.min(b.accuracy || 0, 100)) {
          throw bad(`QR code du site « ${qrSite.name} » scanné à ${d} m du site : badgeage refusé.`);
        }
        m = { site: qrSite, distance: d, inZone: true };
      } else {
        m = { site: qrSite, distance: null, inZone: true };
      }
    } else if (c.qr_mode === 'required' && !m.site?.shift_id) {
      throw bad("Sur site, scannez le QR code de la pointeuse pour badger. Hors site, votre rendez-vous doit figurer dans votre planning, avec son adresse.");
    }
    // Badgeage sur un site auquel le salarié n'est pas rattaché : selon le réglage de l'administrateur
    let otherSite = 0;
    const mine = siteIdsOf(emp);
    const siteRule = emp.punch_site_override || (emp.punch_anysite ? 'all' : c.punch_other_site);
    if (m.site && !m.site.shift_id && m.inZone && mine.length && !mine.includes(m.site.id) && siteRule !== 'all') {
      if (siteRule !== 'validate') {
        throw bad(`Vous n'êtes pas rattaché(e) au site « ${m.site.name} » : badgeage refusé. Demandez à votre responsable de vous y rattacher, ou une correction de badgeage.`);
      }
      otherSite = 1;
    }
    const type = nextPunchType(emp.id, now);
    const check = att.beforePunch(emp, c, type, now); // peut refuser : accord préalable nécessaire
    const method = qrSite ? (hasPos ? 'qr+gps' : 'qr') : hasPos ? 'gps' : 'none';
    // Seuls le lieu reconnu, la distance et la précision sont conservés : pas les coordonnées brutes.
    const r = q.run(`INSERT INTO punches (company_id, employee_id, type, ts, site_id, distance_m, accuracy_m, in_zone, created_by, shift_id, method, place_label)
                     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, c.id, emp.id, type, now.toISOString(), m.site?.shift_id ? null : (m.site?.id ?? null),
    m.distance, hasPos ? Math.round(b.accuracy || 0) : null, m.inZone ? 1 : 0, req.user.id, m.site?.shift_id ?? null, method,
    m.site?.shift_id ? m.site.name : null);
    if (otherSite) q.run('UPDATE punches SET other_site = 1 WHERE id = ?', r.lastInsertRowid);
    const punch = q.get('SELECT * FROM punches WHERE id = ?', r.lastInsertRowid);
    // Hors zone : adresse approximative lue une seule fois (jamais les coordonnées), puis RH prévenus
    if (!m.inZone && hasPos && c.geoloc_mode !== 'off') {
      const pid = punch.id, who = `${emp.first_name} ${emp.last_name}`, at = new Date(now.getTime() + 4 * 3600000).toISOString().slice(11, 16);
      const geo = opts.reverseGeocode || (opts.noTimers ? null : reverseGeocode);
      Promise.resolve(geo ? geo(b.lat, b.lng) : null).catch(() => null).then((addr) => {
        try {
          if (addr) q.run('UPDATE punches SET place_address = ? WHERE id = ?', addr, pid);
          push.toRh(c.id, emp.id, { title: `Badgeage hors zone : ${who}`, body: `${type === 'in' ? 'Arrivée' : 'Départ'} à ${at}${addr ? ` · ${addr}` : m.distance != null ? ` · à ${m.distance} m du site le plus proche` : ''}`, url: '/#/badgeage-direct', tag: 'horszone' });
        } catch { /* base fermée */ }
      });
    }
    res.status(201).json({
      punch, site_name: m.site?.name || null, in_zone: m.inZone, distance_m: m.distance, method, other_site: Boolean(otherSite),
      ...att.afterPunch(emp, c, punch, check),
    });
  });

  // Correction de badgeage par un responsable (oubli, panne) : toujours tracée et motivée.
  app.post('/api/punches/correction', auth, role('admin', 'manager'), (req, res) => {
    const { employee_id, type, ts, note } = req.body || {};
    ownEmployee(req, employee_id);
    if (!['in', 'out'].includes(type)) throw bad('Type inconnu');
    if (!ts || Number.isNaN(Date.parse(ts))) throw bad('Horodatage invalide');
    if (!note || note.length < 5) throw bad('Motif de la correction obligatoire');
    const r = q.run(`INSERT INTO punches (company_id, employee_id, type, ts, in_zone, source, note, created_by)
                     VALUES (?,?,?,?,1,'correction',?,?)`, req.user.company_id, employee_id, type,
    new Date(ts).toISOString(), note, req.user.id);
    audit(req, 'punch.correction', { employee_id, type, ts, note });
    res.status(201).json(q.get('SELECT * FROM punches WHERE id = ?', r.lastInsertRowid));
  });

  function canSeeEmployee(req, id) {
    if (req.user.role === 'employee' && Number(id) !== req.user.employee_id) throw new HttpError(403, 'Accès réservé');
    return ownEmployee(req, id);
  }

  app.get('/api/punches', auth, (req, res) => {
    const empId = req.query.employee_id || req.user.employee_id;
    canSeeEmployee(req, empId);
    const from = isDate(req.query.from) ? req.query.from : R.addDays(R.localDate(clock()), -30);
    const to = isDate(req.query.to) ? req.query.to : R.localDate(clock());
    const rows = q.all(`SELECT p.*, s.name AS site_name FROM punches p LEFT JOIN sites s ON s.id = p.site_id
      WHERE p.employee_id = ? AND p.ts >= ? AND p.ts < ? ORDER BY p.ts`, empId,
    new Date(from + 'T00:00:00+04:00').toISOString(), new Date(R.addDays(to, 1) + 'T00:00:00+04:00').toISOString());
    res.json(rows);
  });

  function punchesBetween(employeeId, from, to) {
    const rows = q.all('SELECT * FROM punches WHERE employee_id = ? AND ts >= ? AND ts < ? ORDER BY ts', employeeId,
      new Date(from + 'T00:00:00+04:00').toISOString(), new Date(R.addDays(to, 1) + 'T00:00:00+04:00').toISOString());
    // Arrivée dans la tolérance (ex. 8 h 03 pour 8 h 00) : comptée à l'heure prévue. Le badgeage d'origine reste enregistré (raw_ts).
    const c = q.get('SELECT c.punch_round_in, c.punch_tolerance_min FROM employees e JOIN companies c ON c.id = e.company_id WHERE e.id = ?', employeeId);
    if (!c?.punch_round_in || !(c.punch_tolerance_min > 0) || !rows.some((p) => p.type === 'in')) return rows;
    const TPm = require('./lib/timepolicy');
    const starts = {};
    for (const s of q.all('SELECT date, start_time FROM shifts WHERE employee_id = ? AND published = 1 AND date BETWEEN ? AND ?', employeeId, R.addDays(from, -1), to)) (starts[s.date] ||= []).push(TPm.toMin(s.start_time));
    return rows.map((p, i) => {
      if (p.type !== 'in') return p;
      const d = R.localDate(p.ts), m = TPm.localMinutes(p.ts);
      const st = (starts[d] || []).find((x) => m > x && m <= x + c.punch_tolerance_min);
      if (st == null) return p;
      const prev = rows[i - 1];
      if (prev && prev.type === 'out' && R.localDate(prev.ts) === d && TPm.localMinutes(prev.ts) > st) return p; // retour de pause
      return { ...p, raw_ts: p.ts, ts: new Date(`${d}T${TPm.toHHMM(st)}:00+04:00`).toISOString() };
    });
  }

  /** Pauses prévues au planning publié, par date : déduites si le salarié ne badge pas sa pause. */
  function breaksBetween(employeeId, from, to) {
    const out = {};
    for (const r of q.all('SELECT date, SUM(break_minutes) AS b FROM shifts WHERE employee_id = ? AND published = 1 AND date BETWEEN ? AND ? GROUP BY date', employeeId, from, to)) out[r.date] = r.b;
    return out;
  }

  /**
   * Règle « temps hors planning compté seulement après accord » : plafond de minutes comptées par jour
   * = temps planifié + dépassements / arrivées en avance acceptés. Aucun plafond si la règle est désactivée,
   * si la journée a été validée, si une arrivée anticipée a été autorisée sans durée, ou si la semaine n'a aucun planning publié.
   */
  function capsBetween(employeeId, from, to) {
    const e = q.get('SELECT company_id FROM employees WHERE id = ?', employeeId);
    const c = e && q.get('SELECT overtime_approval_only FROM companies WHERE id = ?', e.company_id);
    if (!c?.overtime_approval_only) return null;
    const shifts = q.all('SELECT date, start_time, end_time, break_minutes FROM shifts WHERE employee_id = ? AND published = 1 AND date BETWEEN ? AND ?', employeeId, R.addDays(from, -7), R.addDays(to, 7));
    const reqs = q.all("SELECT date, kind, minutes, until_time FROM time_requests WHERE employee_id = ? AND status = 'approved' AND date BETWEEN ? AND ?", employeeId, from, to);
    const vals = new Set(q.all("SELECT ref FROM time_validations WHERE employee_id = ? AND scope = 'day' AND ref BETWEEN ? AND ?", employeeId, from, to).map((v) => v.ref));
    const wk = (d) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };
    const plannedWeeks = new Set(shifts.map((x) => wk(x.date)));
    // Temps badgé à l'intérieur des créneaux prévus (le reste est hors planning : compté seulement avec un accord)
    const ivs = deductBreaks(pairPunches(punchesBetween(employeeId, from, to)).intervals, breaksBetween(employeeId, from, to));
    const out = {};
    for (let d = from; d <= to; d = R.addDays(d, 1)) {
      if (vals.has(d) || !plannedWeeks.has(wk(d))) continue;
      const sh = shifts.filter((x) => x.date === d);
      const rq = reqs.filter((r) => r.date === d);
      if (rq.some((r) => r.kind === 'EARLY_START' && !r.minutes)) continue;
      const toM = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
      const planned = sh.reduce((sum, x) => { let len = toM(x.end_time) - toM(x.start_time); if (len <= 0) len += 1440; return sum + len - (x.break_minutes || 0); }, 0);
      const lastEnd = sh.length ? Math.max(...sh.map((x) => toM(x.end_time))) : null;
      const extra = rq.reduce((sum, r) => sum + (['OVERRUN', 'EARLY_START'].includes(r.kind) ? r.minutes || 0 : 0)
        + (r.kind === 'EXTEND' && r.until_time && lastEnd != null ? Math.max(0, toM(r.until_time) - lastEnd) : 0), 0);
      // Temps hors créneaux sans accord : il sert d'abord à rattraper un retard ou une sortie anticipée du jour
      // (arrivée 8 h 14, départ 17 h 18 : les 14 minutes sont rattrapées). Il ne crée jamais d'heures en plus du planning.
      // Pause : déduite seulement si elle n'a pas été badgée (même règle que le temps réalisé)
      const total = ivs.filter((i) => i.date === d).reduce((sum, i) => sum + i.minutes, 0);
      out[d] = Math.min(planned, Math.max(0, total)) + extra;
    }
    return out;
  }

  app.get('/api/timesheet', auth, (req, res) => {
    const emp = canSeeEmployee(req, req.query.employee_id || req.user.employee_id);
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const to = isDate(req.query.to) ? req.query.to : R.localDate(clock());
    const from = isDate(req.query.from) ? req.query.from : R.addDays(to, -27);
    const out = weeklySummary(punchesBetween(emp.id, from, to), emp.weekly_hours, { tier1Hours: c.ot_tier1_hours, breakByDate: breaksBetween(emp.id, from, to), capByDate: capsBetween(emp.id, from, to) });
    // Arrivée badgée aujourd'hui sans départ : journée en cours, pas un oubli
    const todayL = R.localDate(clock());
    const last = q.get('SELECT ts, type FROM punches WHERE employee_id = ? ORDER BY ts DESC LIMIT 1', emp.id);
    if (last && last.type === 'in' && R.localDate(last.ts) === todayL) {
      out.anomalies = out.anomalies.filter((a) => !(a.ts === last.ts && a.issue === 'Entrée sans sortie'));
      out.open_since = last.ts;
    }
    res.json(out);
  });

  // ---------- Congés et absences ----------
  app.get('/api/leaves', auth, (req, res) => {
    const params = [req.user.company_id];
    let where = 'l.company_id = ?';
    if (req.user.role === 'employee') { where += ' AND l.employee_id = ?'; params.push(req.user.employee_id); }
    if (req.query.status) { where += ' AND l.status = ?'; params.push(req.query.status); }
    res.json(q.all(`SELECT l.*, e.first_name, e.last_name FROM leave_requests l
      JOIN employees e ON e.id = l.employee_id WHERE ${where} ORDER BY l.start_date DESC LIMIT 500`, ...params));
  });

  app.post('/api/leaves', auth, (req, res) => {
    const b = req.body || {};
    const empId = req.user.role === 'employee' ? req.user.employee_id : (b.employee_id || req.user.employee_id);
    const emp = canSeeEmployee(req, empId);
    if (!['CP', 'RECUP', 'SANS_SOLDE', 'MALADIE', 'AUTRE'].includes(b.type)) throw bad("Type d'absence inconnu");
    if (!isDate(b.start_date) || !isDate(b.end_date) || b.end_date < b.start_date) throw bad('Dates invalides');
    const days = R.workingDaysOuvrables(b.start_date, b.end_date);
    if (!days) throw bad('Aucun jour ouvrable sur cette période');
    if (b.type === 'CP') {
      const pending = q.get(`SELECT COALESCE(SUM(days),0) AS d FROM leave_requests
        WHERE employee_id = ? AND type = 'CP' AND status = 'pending'`, emp.id).d;
      if (days + pending > emp.leave_balance_days) {
        throw bad(`Solde insuffisant : ${emp.leave_balance_days} j disponibles, ${pending} j déjà demandés, ${days} j demandés`);
      }
    }
    let hours = null;
    if (b.type === 'RECUP') {
      // Récupération décomptée en heures : saisie, sinon heures planifiées sur la période, sinon durée moyenne d'une journée
      const planned = q.get(`SELECT COALESCE(SUM((CAST(substr(end_time,1,2) AS INT)*60 + CAST(substr(end_time,4,2) AS INT))
        - (CAST(substr(start_time,1,2) AS INT)*60 + CAST(substr(start_time,4,2) AS INT)) - break_minutes), 0) AS m
        FROM shifts WHERE employee_id = ? AND published = 1 AND date BETWEEN ? AND ?`, emp.id, b.start_date, b.end_date).m;
      hours = b.hours != null && b.hours !== '' ? Number(b.hours) : planned ? Math.round(planned / 60 * 100) / 100 : att.recupHours(emp, { start_date: b.start_date, end_date: b.end_date });
      if (!(hours > 0 && hours <= 200)) throw bad('Nombre d\'heures de récupération invalide');
      const c = forEmployee(q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id), emp);
      if (c.overtime_mode === 'rcc') {
        const bal = att.rccBalance(emp, c);
        const avail = bal.balance_minutes - bal.pending_minutes;
        if (hours * 60 > avail) throw bad(`Compteur insuffisant : ${Math.floor(avail / 60)} h ${String(Math.max(0, avail) % 60).padStart(2, '0')} disponibles, ${String(hours).replace('.', ',')} h demandées`);
      }
    }
    const r = q.run(`INSERT INTO leave_requests (company_id, employee_id, type, start_date, end_date, days, comment, hours)
      VALUES (?,?,?,?,?,?,?,?)`, req.user.company_id, emp.id, b.type, b.start_date, b.end_date, days, b.comment || null, hours);
    push.toRh(req.user.company_id, emp.id, { title: 'Demande de congé', body: `${emp.first_name} ${emp.last_name} : du ${b.start_date.split('-').reverse().join('/')} au ${b.end_date.split('-').reverse().join('/')}`, url: '/#/conges', tag: 'conges' });
    res.status(201).json(q.get('SELECT * FROM leave_requests WHERE id = ?', r.lastInsertRowid));
  });

  app.post('/api/leaves/:id/decide', auth, role('admin', 'manager'), (req, res) => {
    const { status, comment } = req.body || {};
    if (!['approved', 'refused'].includes(status)) throw bad('Décision inconnue');
    const l = q.get('SELECT * FROM leave_requests WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!l) throw new HttpError(404, 'Demande introuvable');
    if (l.status !== 'pending') throw bad('Demande déjà traitée');
    db.exec('BEGIN');
    try {
      q.run(`UPDATE leave_requests SET status=?, decided_by=?, decided_at=datetime('now'),
             comment=COALESCE(?, comment) WHERE id=?`, status, req.user.id, comment || null, l.id);
      if (status === 'approved' && l.type === 'CP') {
        q.run('UPDATE employees SET leave_balance_days = leave_balance_days - ? WHERE id = ?', l.days, l.employee_id);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'leave.decide', { id: l.id, status });
    push.toEmployee(l.employee_id, { title: status === 'approved' ? 'Congé accepté' : 'Demande de congé refusée', body: `Du ${l.start_date.split('-').reverse().join('/')} au ${l.end_date.split('-').reverse().join('/')}`, url: '/#/conges', tag: `leave-${l.id}` });
    res.json(q.get('SELECT * FROM leave_requests WHERE id = ?', l.id));
  });

  app.post('/api/leaves/:id/cancel', auth, (req, res) => {
    const l = q.get('SELECT * FROM leave_requests WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!l) throw new HttpError(404, 'Demande introuvable');
    if (req.user.role === 'employee' && l.employee_id !== req.user.employee_id) throw new HttpError(403, 'Accès réservé');
    if (l.status !== 'pending') throw bad('Seule une demande en attente peut être annulée');
    q.run("UPDATE leave_requests SET status='cancelled' WHERE id=?", l.id);
    res.json({ ok: true });
  });

  // ---------- Éléments variables de paie ----------
  function variablesFor(companyId, period) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', companyId);
    const { start, end } = R.payPeriodBounds(period, c.period_end_day);
    const emps = q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0 ORDER BY last_name', companyId);
    return {
      period, start, end, cutoff_day: c.variables_cutoff_day,
      rows: emps.map((e) => {
        const ce = forEmployee(c, e); // exception individuelle (heures sup payées ou en repos)
        // Semaines rattachées à la période selon leur dimanche.
        const ts = weeklySummary(punchesBetween(e.id, R.addDays(start, -6), end), e.weekly_hours,
          { tier1Hours: c.ot_tier1_hours, breakByDate: breaksBetween(e.id, R.addDays(start, -6), end), capByDate: capsBetween(e.id, R.addDays(start, -6), end) });
        const weeks = ts.weeks.filter((w) => w.weekEnd >= start && w.weekEnd <= end);
        const sum = (k) => Math.round(weeks.reduce((s, w) => s + w[k], 0) * 100) / 100;
        const leaves = q.all(`SELECT * FROM leave_requests WHERE employee_id = ? AND status = 'approved'
          AND end_date >= ? AND start_date <= ?`, e.id, start, end);
        const abs = {};
        for (const l of leaves) {
          const d = R.workingDaysOuvrables(l.start_date < start ? start : l.start_date, l.end_date > end ? end : l.end_date);
          abs[l.type] = (abs[l.type] || 0) + d;
        }
        const punches = punchesBetween(e.id, start, end);
        const rcc = ce.overtime_mode === 'rcc';
        // Repos acquis : seulement les semaines depuis l'activation du repos compensateur (comme le compteur)
        const rccFrom = weekStartOf([ce.rcc_since || e.start_date, e.start_date].sort().pop());
        // Plafond annuel de conversion : on rejoue l'année civile depuis le 1er janvier (ou l'activation du repos)
        let rccCredit = 0, paid25 = 0, paid50 = 0, majHours = 0;
        if (rcc) {
          const yearFrom = [rccFrom, weekStartOf(`${start.slice(0, 4)}-01-01`)].sort().pop();
          const yearWeeks = weeklySummary(punchesBetween(e.id, yearFrom, end), e.weekly_hours,
            { tier1Hours: c.ot_tier1_hours, breakByDate: breaksBetween(e.id, yearFrom, end), capByDate: capsBetween(e.id, yearFrom, end) }).weeks.filter((w) => w.week >= rccFrom);
          const split = splitRcc(yearWeeks, c.rcc_max_hours_year, c.rcc_equivalence, c.rcc_rate);
          for (const w of weeks) {
            const x = split.get(w.week);
            if (x) { rccCredit += x.rcc_minutes / 60; paid25 += x.paid25; paid50 += x.paid50; majHours += x.maj_hours; } else { paid25 += w.overtime25; paid50 += w.overtime50; }
          }
          rccCredit = Math.round(rccCredit * 100) / 100;
        }
        // Heures complémentaires (temps partiel) : 1er palier jusqu'à 1/10 du contrat, puis 25 %
        let comp1 = 0, comp2 = 0;
        for (const w of weeks) { const lim = e.weekly_hours / 10; comp1 += Math.min(w.complementary, lim); comp2 += Math.max(0, w.complementary - lim); }
        // Heures travaillées un jour férié (majoration ou jour de repos selon la convention)
        const holidayHours = weeks.reduce((s, w) => s + Object.entries(w.days).filter(([d]) => d >= start && d <= end && R.isHoliday(d)).reduce((t, [, h]) => t + h, 0), 0);
        const recupHours = leaves.filter((l) => l.type === 'RECUP').reduce((s, l) => s + att.recupHours(e, l), 0);
        const acc = att.accrualFor(e, c, period);
        const rec = q.get('SELECT days FROM leave_accruals WHERE employee_id = ? AND period = ?', e.id, period);
        return {
          overtime_mode: ce.overtime_mode, rcc_credit_hours: rccCredit, rcc_maj_hours: Math.round(majHours * 100) / 100, recup_hours: Math.round(recupHours * 100) / 100,
          cp_acquired: rec ? rec.days : (acc ? acc.days : 0), cp_acquired_recorded: Boolean(rec),
          employee_id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, contract_type: e.contract_type,
          // En repos compensateur, les heures sup ne sont pas payées : elles alimentent le compteur
          // Au-delà du plafond annuel de conversion, les heures sup redeviennent payées
          hours_worked: sum('hours'), overtime_25: rcc ? Math.round(paid25 * 100) / 100 : sum('overtime25'), overtime_50: rcc ? Math.round(paid50 * 100) / 100 : sum('overtime50'),
          complementary: sum('complementary'), complementary_1: Math.round(comp1 * 100) / 100, complementary_2: Math.round(comp2 * 100) / 100,
          comp_rate1: c.comp_rate1, holiday_hours: Math.round(holidayHours * 100) / 100,
          cp_days: abs.CP || 0, recup_days: abs.RECUP || 0, sans_solde_days: abs.SANS_SOLDE || 0,
          maladie_days: abs.MALADIE || 0, autre_days: abs.AUTRE || 0,
          out_of_zone: punches.filter((p) => !p.in_zone).length,
          corrections: punches.filter((p) => p.source === 'correction').length,
          anomalies: ts.anomalies.filter((a) => R.localDate(a.ts) >= start && R.localDate(a.ts) <= end && !(a.issue === 'Entrée sans sortie' && R.localDate(a.ts) === R.localDate(clock()))).length,
        };
      }),
    };
  }

  // ---------- Export des variables vers Openpaye (fichier extractpayroll_AAAA-MM.csv) ----------
  // Une ligne par salarié, identifié par son matricule ; Openpaye associe les colonnes à l'import,
  // quel que soit leur ordre. Les intitulés sont modifiables pour reprendre ceux du modèle Openpaye.
  const EXPORT_FIELDS = [
    ['matricule', 'Matricule'], ['last_name', 'Nom'], ['first_name', 'Prénom'],
    ['hours_worked', 'Heures travaillées'], ['overtime_25', 'Heures supplémentaires 25%'], ['overtime_50', 'Heures supplémentaires 50%'],
    ['complementary_1', 'Heures complémentaires 1er palier'], ['complementary_2', 'Heures complémentaires 25%'], ['holiday_hours', 'Heures jour férié'],
    ['bonus', 'Prime'], ['expenses', 'Frais professionnels'],
    ['cp_days', 'CP'], ['recup_days', 'RECUP'], ['sans_solde_days', 'ABS_NR'], ['maladie_days', 'MAL'], ['autre_days', 'ABS_AUT'],
    ['rcc_credit_hours', 'Repos compensateur acquis'], ['cp_acquired', 'CP acquis'],
  ];
  const exportMapping = (c) => { try { return { ...Object.fromEntries(EXPORT_FIELDS), ...JSON.parse(c.export_mapping || '{}') }; } catch { return Object.fromEntries(EXPORT_FIELDS); } };

  app.get('/api/export-mapping', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const m = exportMapping(c);
    res.json(EXPORT_FIELDS.map(([k, def]) => ({ key: k, default: def, column: m[k] })));
  });
  app.put('/api/export-mapping', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const out = {};
    for (const [k] of EXPORT_FIELDS) if (b[k] !== undefined) out[k] = String(b[k]).replace(/[;\r\n"]/g, ' ').trim().slice(0, 60);
    q.run('UPDATE companies SET export_mapping = ? WHERE id = ?', JSON.stringify(out), req.user.company_id);
    res.json({ ok: true });
  });

  app.get('/api/variables/openpaye', auth, role('admin', 'manager'), (req, res) => {
    const period = isPeriod(req.query.period) ? req.query.period : R.localDate(clock()).slice(0, 7);
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const v = variablesFor(c.id, period);
    const m = exportMapping(c);
    const emps = Object.fromEntries(q.all('SELECT id, matricule, first_name, last_name FROM employees WHERE company_id = ?', c.id).map((e) => [e.id, e]));
    const slips = Object.fromEntries(q.all('SELECT employee_id, vars FROM payslips WHERE company_id = ? AND period = ?', c.id, period).map((p) => [p.employee_id, JSON.parse(p.vars)]));
    const missing = [];
    const cell = (x) => { const s = typeof x === 'number' ? (x ? String(x).replace('.', ',') : '') : String(x ?? ''); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = v.rows.map((r) => {
      const e = emps[r.employee_id], sv = slips[r.employee_id] || {};
      if (!e.matricule) missing.push(`${e.first_name} ${e.last_name}`);
      const it = vs.itemsTotals(r.employee_id, period);
      const noHours = c.var_share === 'no_hours' ? { hours_worked: 0, overtime_25: 0, overtime_50: 0, complementary_1: 0, complementary_2: 0, holiday_hours: 0, rcc_credit_hours: 0 } : {};
      const val = { ...r, ...noHours, matricule: e.matricule || '', last_name: e.last_name, first_name: e.first_name,
        bonus: sv.bonus_cents ? sv.bonus_cents / 100 : (it.prime || 0), expenses: sv.expenses_cents ? sv.expenses_cents / 100 : (it.frais || 0) };
      return EXPORT_FIELDS.map(([k]) => cell(val[k])).join(';');
    });
    if (req.query.check) return res.json({ period, rows: rows.length, missing_matricule: missing, filename: `extractpayroll_${period}.csv` });
    audit(req, 'variables.export_openpaye', { period, rows: rows.length });
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="extractpayroll_${period}.csv"`)
      .send('\uFEFF' + [EXPORT_FIELDS.map(([k]) => cell(m[k])).join(';'), ...rows].join('\r\n') + '\r\n');
  });

  app.get('/api/variables', auth, role('admin', 'manager'), (req, res) => {
    const period = isPeriod(req.query.period) ? req.query.period : R.localDate(new Date()).slice(0, 7);
    const v = variablesFor(req.user.company_id, period);
    if (req.query.format !== 'csv') return res.json({ ...v, overtime_mode: q.get('SELECT overtime_mode FROM companies WHERE id = ?', req.user.company_id).overtime_mode });
    const cols = [['name', 'Salarié'], ['contract_type', 'Contrat'], ['hours_worked', 'Heures travaillées'],
      ['overtime_25', 'HS 25 % à payer'], ['overtime_50', 'HS 50 % à payer'], ['complementary_1', `H. complémentaires ${q.get('SELECT comp_rate1 FROM companies WHERE id = ?', req.user.company_id).comp_rate1} %`],
      ['complementary_2', 'H. complémentaires 25 %'], ['holiday_hours', 'Heures travaillées un jour férié'],
      ['rcc_credit_hours', 'Repos compensateur acquis (h)'], ['recup_hours', 'Récupération prise (h)'], ['cp_acquired', 'CP acquis (j)'],
      ['cp_days', 'CP pris (j ouvrables)'], ['recup_days', 'Récupération (j)'], ['sans_solde_days', 'Sans solde (j)'],
      ['maladie_days', 'Maladie (j)'], ['autre_days', 'Autre absence (j)'], ['anomalies', 'Anomalies de badgeage'],
      ['corrections', 'Corrections'], ['out_of_zone', 'Badgeages hors zone']];
    const cell = (x) => {
      const s = typeof x === 'number' ? String(x).replace('.', ',') : String(x ?? '');
      return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = '﻿' + [cols.map((c) => c[1]).join(';'),
      ...v.rows.map((r) => cols.map((c) => cell(r[c[0]])).join(';'))].join('\r\n');
    audit(req, 'variables.export', { period });
    res.set('Content-Type', 'text/csv; charset=utf-8')
      .set('Content-Disposition', `attachment; filename="variables-${period}.csv"`).send(csv);
  });

  // ---------- Virements des salaires ----------
  app.get('/api/payroll/:period', auth, role('admin'), (req, res) => {
    if (!isPeriod(req.params.period)) throw bad('Période invalide');
    const rows = q.all(`SELECT e.id AS employee_id, e.first_name, e.last_name, e.iban_enc, e.bic, p.net_cents
      FROM employees e LEFT JOIN payroll_nets p ON p.employee_id = e.id AND p.period = ?
      WHERE e.company_id = ? AND e.active = 1 ORDER BY e.last_name`, req.params.period, req.user.company_id);
    res.json(rows.map(({ iban_enc, ...r }) => ({ ...r, iban_masked: maskIban(decrypt(iban_enc)), has_iban: Boolean(iban_enc) })));
  });

  app.put('/api/payroll/:period', auth, role('admin'), (req, res) => {
    if (!isPeriod(req.params.period)) throw bad('Période invalide');
    const items = (req.body || {}).items;
    if (!Array.isArray(items)) throw bad('Liste des montants attendue');
    db.exec('BEGIN');
    try {
      for (const it of items) {
        ownEmployee(req, it.employee_id);
        if (it.net === null || it.net === '') {
          q.run('DELETE FROM payroll_nets WHERE employee_id = ? AND period = ?', it.employee_id, req.params.period);
          continue;
        }
        const cents = Math.round(Number(String(it.net).replace(',', '.')) * 100);
        if (!Number.isFinite(cents) || cents < 0 || cents > 10000000) throw bad('Montant invalide');
        q.run(`INSERT INTO payroll_nets (company_id, employee_id, period, net_cents) VALUES (?,?,?,?)
          ON CONFLICT(employee_id, period) DO UPDATE SET net_cents = excluded.net_cents`,
        req.user.company_id, it.employee_id, req.params.period, cents);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'payroll.nets', { period: req.params.period, count: items.length });
    res.json({ ok: true });
  });

  /** Reprend le net payé des bulletins du mois : bulletins ZotRH validés, sinon bulletins déposés au coffre-fort (PDF du gestionnaire). */
  app.post('/api/payroll/:period/reprendre', auth, role('admin'), async (req, res, next) => {
    try {
      const period = req.params.period;
      if (!isPeriod(period)) throw bad('Période invalide');
      const emps = q.all('SELECT id FROM employees WHERE company_id = ? AND active = 1', req.user.company_id);
      let filled = 0; const missing = [];
      for (const e of emps) {
        let net = q.get("SELECT net_paid_cents FROM payslips WHERE employee_id = ? AND period = ? AND status = 'validated'", e.id, period)?.net_paid_cents ?? null;
        if (net == null) {
          const d = q.get("SELECT storage_key FROM documents WHERE employee_id = ? AND period = ? AND kind = 'bulletin' ORDER BY id DESC LIMIT 1", e.id, period);
          if (d) {
            try { const pages = await extractPages(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)))); net = pages.map((p) => findNetPaid(p.text)).filter((x) => x != null).pop() ?? null; } catch { net = null; }
          }
        }
        if (net == null) { missing.push(e.id); continue; }
        q.run(`INSERT INTO payroll_nets (company_id, employee_id, period, net_cents) VALUES (?,?,?,?)
          ON CONFLICT(employee_id, period) DO UPDATE SET net_cents = excluded.net_cents`, req.user.company_id, e.id, period, net);
        filled++;
      }
      audit(req, 'payroll.reprendre', { period, filled });
      res.json({ filled, missing: missing.length });
    } catch (err) { next(err); }
  });

  /** Contrôles avant virement : RIB récemment modifiés, RIB partagés, écarts de net, compte de l'entreprise. */
  function transferChecks(companyId, period) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', companyId);
    const rows = q.all(`SELECT e.id, e.first_name, e.last_name, e.iban_enc, e.iban_changed_at, e.iban_checked_at, p.net_cents
      FROM payroll_nets p JOIN employees e ON e.id = p.employee_id WHERE p.company_id = ? AND p.period = ? AND p.net_cents > 0 ORDER BY e.last_name`, companyId, period);
    const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 19).replace('T', ' ');
    const name = (r) => `${r.first_name} ${r.last_name}`;
    const to_confirm = rows.filter((r) => r.iban_enc && r.iban_changed_at && r.iban_changed_at >= since && !(r.iban_checked_at && r.iban_checked_at >= r.iban_changed_at))
      .map((r) => ({ employee_id: r.id, name: name(r), iban_masked: maskIban(decrypt(r.iban_enc)), changed_at: r.iban_changed_at }));
    const byIban = {};
    for (const r of rows) if (r.iban_enc) (byIban[decrypt(r.iban_enc)] ||= []).push(name(r));
    const shared = Object.entries(byIban).filter(([, n]) => n.length > 1).map(([iban, names]) => ({ iban_masked: maskIban(iban), names }));
    const prev = (() => { const [y, m] = period.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return d.toISOString().slice(0, 7); })();
    const variations = [], mismatches = [];
    for (const r of rows) {
      const before = q.get('SELECT net_cents FROM payroll_nets WHERE employee_id = ? AND period = ?', r.id, prev)?.net_cents;
      if (before > 0 && Math.abs(r.net_cents - before) > 15000 && Math.abs(r.net_cents - before) / before > 0.3) variations.push({ name: name(r), before, now: r.net_cents });
      const slip = q.get("SELECT net_paid_cents FROM payslips WHERE employee_id = ? AND period = ? AND status = 'validated'", r.id, period)?.net_paid_cents;
      if (slip != null && slip !== r.net_cents) mismatches.push({ name: name(r), bulletin: slip, virement: r.net_cents });
    }
    const company_iban_recent = Boolean(c.iban_changed_at && c.iban_changed_at >= since);
    return { count: rows.length, total_cents: rows.reduce((t, r) => t + r.net_cents, 0), to_confirm, shared, variations, mismatches, company_iban_recent,
      warnings: shared.length + variations.length + mismatches.length + (company_iban_recent ? 1 : 0) };
  }
  app.get('/api/payroll/:period/controle', auth, role('admin'), (req, res) => {
    if (!isPeriod(req.params.period)) throw bad('Période invalide');
    res.json({ ...transferChecks(req.user.company_id, req.params.period), dual: dualState(req.user.company_id, req.params.period), me: req.user.id });
  });
  /** Empreinte de l'ordre : salariés, montants et IBAN. Toute modification après validation l'invalide. */
  function transferSnapshot(companyId, period) {
    const rows = q.all(`SELECT e.id, e.iban_enc, p.net_cents FROM payroll_nets p JOIN employees e ON e.id = p.employee_id
      WHERE p.company_id = ? AND p.period = ? AND p.net_cents > 0 ORDER BY e.id`, companyId, period);
    return require('node:crypto').createHash('sha256').update(JSON.stringify(rows.map((r) => [r.id, r.net_cents, r.iban_enc ? decrypt(r.iban_enc) : null]))).digest('hex');
  }
  const userName = (id) => { const u = q.get('SELECT u.email, u.display_name, e.first_name, e.last_name FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?', id); return u ? (u.first_name ? `${u.first_name} ${u.last_name}` : u.display_name || u.email) : 'un administrateur'; };
  function dualState(companyId, period) {
    const c = q.get('SELECT dual_approval FROM companies WHERE id = ?', companyId);
    const r = q.get("SELECT * FROM transfer_approvals WHERE company_id = ? AND period = ? AND status IN ('pending','approved') ORDER BY id DESC LIMIT 1", companyId, period);
    const snap = transferSnapshot(companyId, period);
    return { enabled: Boolean(c.dual_approval), admins: adminsOf(companyId).length,
      request: r ? { id: r.id, status: r.status, count: r.count, total_cents: r.total_cents, requested_by: r.requested_by, requested_by_name: userName(r.requested_by), requested_at: r.requested_at,
        decided_by_name: r.decided_by ? userName(r.decided_by) : null, decided_at: r.decided_at, stale: r.snapshot !== snap } : null };
  }
  /** Avant tout ordre de virement : mot de passe ressaisi, RIB modifiés confirmés, points signalés relus, double validation si activée. */
  function guardTransfer(req, period, { approval = false } = {}) {
    const b = req.body || {};
    if (!verifyPassword(String(b.password || ''), req.user.password_hash)) throw new HttpError(401, 'Mot de passe incorrect : il est demandé avant chaque virement');
    const ck = transferChecks(req.user.company_id, period);
    if (ck.to_confirm.length) throw bad(`RIB modifié récemment, à confirmer auprès du salarié avant de payer : ${ck.to_confirm.map((x) => x.name).join(', ')}`);
    if (ck.warnings && b.reviewed !== true) throw bad('Des points sont signalés dans le contrôle avant virement : relisez-les et cochez la case de vérification');
    if (!approval) {
      const d = dualState(req.user.company_id, period);
      if (d.enabled) {
        if (!d.request || d.request.status !== 'approved') throw bad('Double validation activée : le virement doit d\'abord être validé par un second administrateur');
        if (d.request.stale) throw bad('Les montants ou les RIB ont changé depuis la validation : demandez une nouvelle validation');
      }
    }
    return ck;
  }
  app.put('/api/payroll-dual', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    if (!verifyPassword(String(b.password || ''), req.user.password_hash)) throw new HttpError(401, 'Mot de passe incorrect');
    const on = Boolean(b.enabled);
    if (on && adminsOf(req.user.company_id).length < 2) throw bad('Il faut au moins deux administrateurs pour activer la double validation');
    q.run('UPDATE companies SET dual_approval = ? WHERE id = ?', on ? 1 : 0, req.user.company_id);
    audit(req, 'payroll.dual', { enabled: on });
    for (const to of adminEmails(req.user.company_id)) {
      mail.send(req.user.company_id, { to, subject: `Double validation des virements ${on ? 'activée' : 'désactivée'}`, title: `Double validation des virements ${on ? 'activée' : 'désactivée'}`, category: 'securite', force: true,
        lines: [`La double validation des virements a été ${on ? 'activée' : 'désactivée'} par ${whoIs(req)}, le ${nowRe()}.`, on ? 'Chaque virement des salaires devra désormais être validé par un second administrateur.' : 'Si vous n\'êtes pas au courant, vérifiez sans attendre.'] }).catch(() => {});
    }
    res.json({ enabled: on });
  });
  app.post('/api/payroll/:period/approval', auth, role('admin'), (req, res) => {
    const period = req.params.period;
    if (!isPeriod(period)) throw bad('Période invalide');
    const ck = guardTransfer(req, period, { approval: true });
    if (!ck.count) throw bad('Aucun net à payer enregistré pour ce mois');
    q.run("UPDATE transfer_approvals SET status = 'cancelled' WHERE company_id = ? AND period = ? AND status IN ('pending','approved')", req.user.company_id, period);
    const r = q.run('INSERT INTO transfer_approvals (company_id, period, snapshot, count, total_cents, requested_by) VALUES (?,?,?,?,?,?)',
      req.user.company_id, period, transferSnapshot(req.user.company_id, period), ck.count, ck.total_cents, req.user.id);
    audit(req, 'payroll.approval_request', { period, count: ck.count, total_cents: ck.total_cents });
    const me = q.get('SELECT email FROM users WHERE id = ?', req.user.id)?.email?.toLowerCase();
    for (const to of adminEmails(req.user.company_id).filter((x) => x !== me)) {
      mail.send(req.user.company_id, { to, subject: `Virement des salaires ${period} à valider`, title: 'Un virement attend votre validation', category: 'securite', force: true,
        lines: [`${whoIs(req)} a préparé le virement des salaires de ${period} : ${ck.count} salarié(s), total ${(ck.total_cents / 100).toFixed(2).replace('.', ',')} €.`, 'Connectez-vous à ZotRH (Paie › Virements) pour le vérifier et le valider.'] }).catch(() => {});
    }
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.post('/api/payroll/:period/approval/:id/:decision', auth, role('admin'), (req, res) => {
    const { period, id, decision } = req.params;
    if (!['approve', 'reject'].includes(decision)) throw bad('Décision inconnue');
    if (!verifyPassword(String((req.body || {}).password || ''), req.user.password_hash)) throw new HttpError(401, 'Mot de passe incorrect');
    const r = q.get("SELECT * FROM transfer_approvals WHERE id = ? AND company_id = ? AND period = ? AND status = 'pending'", Number(id), req.user.company_id, period);
    if (!r) throw bad('Demande de validation introuvable ou déjà traitée');
    if (r.requested_by === req.user.id) throw new HttpError(403, 'La validation doit être faite par un autre administrateur que celui qui a préparé le virement');
    if (decision === 'approve' && r.snapshot !== transferSnapshot(req.user.company_id, period)) throw bad('Les montants ou les RIB ont changé depuis la préparation : une nouvelle demande est nécessaire');
    q.run("UPDATE transfer_approvals SET status = ?, decided_by = ?, decided_at = datetime('now') WHERE id = ?", decision === 'approve' ? 'approved' : 'cancelled', req.user.id, r.id);
    audit(req, `payroll.approval_${decision}`, { period, id: r.id });
    const asker = q.get('SELECT email FROM users WHERE id = ?', r.requested_by)?.email;
    if (asker) mail.send(req.user.company_id, { to: asker, subject: `Virement ${period} ${decision === 'approve' ? 'validé' : 'refusé'}`, title: `Virement ${decision === 'approve' ? 'validé' : 'refusé'}`, category: 'securite', force: true,
      lines: [`${whoIs(req)} a ${decision === 'approve' ? 'validé' : 'refusé'} le virement des salaires de ${period}.`, decision === 'approve' ? 'Vous pouvez maintenant le payer depuis Paie › Virements.' : 'Vérifiez les montants avec lui avant de refaire une demande.'] }).catch(() => {});
    res.json({ ok: true });
  });
  function transferMail(req, what, ck, period) {
    for (const to of adminEmails(req.user.company_id)) {
      mail.send(req.user.company_id, { to, subject: `Virement des salaires ${period} préparé`, title: 'Virement des salaires préparé', category: 'securite', force: true,
        lines: [`${what} pour ${ck.count} salarié(s), total ${(ck.total_cents / 100).toFixed(2).replace('.', ',')} €, par ${whoIs(req)} le ${nowRe()}.`, 'Si vous n\'êtes pas au courant, vérifiez avant que la banque ne l\'exécute.'] }).catch(() => {});
    }
  }

  app.post('/api/payroll/:period/sepa', auth, role('admin'), (req, res) => {
    const period = req.params.period;
    if (!isPeriod(period)) throw bad('Période invalide');
    const ck = guardTransfer(req, period);
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const rows = q.all(`SELECT e.*, p.net_cents FROM payroll_nets p JOIN employees e ON e.id = p.employee_id
      WHERE p.company_id = ? AND p.period = ? AND p.net_cents > 0`, c.id, period);
    const missing = rows.filter((r) => !r.iban_enc).map((r) => `${r.first_name} ${r.last_name}`);
    if (missing.length) throw bad(`IBAN manquant : ${missing.join(', ')}`);
    const exec = (req.body || {}).executionDate;
    const { xml, count, totalCents } = buildSalaryTransfer({
      debtor: { name: c.name, iban: decrypt(c.iban_enc), bic: c.bic || '' },
      payments: rows.map((r) => ({
        name: `${r.first_name} ${String(r.last_name).toUpperCase()}`, iban: decrypt(r.iban_enc), bic: r.bic,
        amountCents: r.net_cents, ref: `SAL-${period}-${r.id}`,
      })),
      executionDate: exec, label: `Salaire ${period}`, messageId: `ZOTRH-${c.id}-${period}-${Date.now()}`,
    });
    audit(req, 'payroll.sepa', { period, count, totalCents, executionDate: exec });
    transferMail(req, 'Un fichier de virement SEPA a été généré', ck, period);
    res.set('Content-Type', 'application/xml; charset=utf-8')
      .set('Content-Disposition', `attachment; filename="virements-salaires-${period}.xml"`)
      .set('X-Transfer-Count', String(count)).set('X-Transfer-Total', (totalCents / 100).toFixed(2))
      .send(xml);
  });

  // ---------- Planning ----------
  const mondayOf = (d) => {
    const dow = new Date(d + 'T00:00:00Z').getUTCDay();
    return R.addDays(d, dow === 0 ? -6 : 1 - dow);
  };

  function validateShift(req, b, cur = {}) {
    const s = { ...cur };
    for (const f of ['employee_id', 'site_id', 'date', 'start_time', 'end_time', 'break_minutes', 'label', 'address', 'lat', 'lng', 'radius_m']) {
      if (b[f] !== undefined) s[f] = b[f] === '' ? null : b[f];
    }
    // Lieu hors site : coordonnées obligatoires pour pouvoir y badger
    if (s.lat != null || s.lng != null) {
      s.lat = Number(s.lat); s.lng = Number(s.lng);
      if (!(s.lat >= -90 && s.lat <= 90 && s.lng >= -180 && s.lng <= 180)) throw bad('Coordonnées du lieu invalides');
      s.radius_m = s.radius_m ? Number(s.radius_m) : null;
      if (s.radius_m != null && !(s.radius_m >= 50 && s.radius_m <= 2000)) throw bad('Rayon du lieu : entre 50 et 2000 m');
    }
    if (s.address) s.address = String(s.address).slice(0, 200);
    ownEmployee(req, s.employee_id);
    if (s.site_id && !q.get('SELECT 1 FROM sites WHERE id = ? AND company_id = ?', s.site_id, req.user.company_id)) throw bad('Site inconnu');
    if (!isDate(s.date)) throw bad('Date invalide');
    s.break_minutes = Number(s.break_minutes || 0);
    if (!(s.break_minutes >= 0 && s.break_minutes <= 240)) throw bad('Pause invalide');
    let iv;
    try { iv = shiftInterval(s); } catch (e) { throw bad(e.message); }
    const near = q.all(`SELECT * FROM shifts WHERE employee_id = ? AND date BETWEEN ? AND ? AND id IS NOT ?`,
      s.employee_id, R.addDays(s.date, -1), R.addDays(s.date, 1), s.id ?? null);
    for (const o of near) {
      const x = shiftInterval(o);
      if (iv.st < x.en && x.st < iv.en) {
        throw new HttpError(409, `Ce salarié a déjà un créneau ${o.start_time}–${o.end_time} le ${o.date.split('-').reverse().join('/')}`);
      }
    }
    return s;
  }

  const fixe = planningFixe.register(app, { q, db, auth, role, audit, bad, clock, authHooks, ownEmployee, push });
  app.get('/api/shifts', auth, (req, res) => {
    const weekStart = mondayOf(isDate(req.query.week) ? req.query.week : R.localDate(new Date()));
    const weekEnd = R.addDays(weekStart, 6);
    const mgr = req.user.role !== 'employee';
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    // Planning fixe : semaine consultée au-delà de l'horizon déjà généré
    if (weekStart >= R.localDate(clock())) fixe.ensureFixed(c.id, weekStart, weekEnd);
    const emps = mgr
      ? q.all(`SELECT e.id, e.first_name, e.last_name, e.job_title, e.weekly_hours, e.site_id, e.planning_type, s.name AS site_name
               FROM employees e LEFT JOIN sites s ON s.id = e.site_id
               WHERE e.company_id = ? AND e.active = 1 AND e.hors_effectif = 0 ORDER BY s.name, e.last_name`, c.id)
      : q.all('SELECT id, first_name, last_name, job_title, weekly_hours, site_id FROM employees WHERE id = ?', req.user.employee_id);
    // La veille et le lendemain servent au contrôle du repos entre deux semaines.
    const all = q.all(`SELECT sh.*, s.name AS site_name FROM shifts sh LEFT JOIN sites s ON s.id = sh.site_id
      WHERE sh.company_id = ? AND sh.date BETWEEN ? AND ? ORDER BY sh.date, sh.start_time`,
    c.id, R.addDays(weekStart, -1), R.addDays(weekEnd, 1));
    const rows = emps.map((e) => {
      const mine = all.filter((s) => s.employee_id === e.id && (mgr || s.published || s.proposed_by === req.user.id));
      const week = mine.filter((s) => s.date >= weekStart && s.date <= weekEnd);
      const leaves = q.all(`SELECT start_date, end_date, status, type FROM leave_requests
        WHERE employee_id = ? AND status IN ('approved','pending') AND end_date >= ? AND start_date <= ?`, e.id, weekStart, weekEnd);
      const actual = weeklySummary(punchesBetween(e.id, weekStart, weekEnd), e.weekly_hours, { tier1Hours: c.ot_tier1_hours, breakByDate: breaksBetween(e.id, weekStart, weekEnd), capByDate: capsBetween(e.id, weekStart, weekEnd) });
      return {
        employee: e,
        shifts: week.map((s) => ({ ...s, worked_minutes: shiftInterval(s).worked })),
        planned_minutes: week.reduce((sum, s) => sum + shiftInterval(s).worked, 0),
        actual_hours_by_day: actual.weeks.find((w) => w.week === weekStart)?.days || {},
        leaves,
        violations: mgr ? checkEmployeeWeek(mine, { weekStart, contractHours: e.weekly_hours, leaves }) : [],
      };
    });
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = R.addDays(weekStart, i);
      return { date: d, holiday: R.holidays(Number(d.slice(0, 4)))[d] || null };
    });
    res.json({
      week: weekStart, days, rows,
      unpublished: mgr ? all.filter((s) => s.date >= weekStart && s.date <= weekEnd && !s.published).length : 0,
    });
  });

  app.post('/api/shifts', auth, role('admin', 'manager'), (req, res) => {
    const s = validateShift(req, req.body || {});
    res.status(201).json(insertShift(req, s, null));
  });

  function insertShift(req, s, proposedBy) {
    const r = q.run(`INSERT INTO shifts (company_id, employee_id, site_id, date, start_time, end_time, break_minutes, label, created_by,
      address, lat, lng, radius_m, proposed_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, req.user.company_id, s.employee_id, s.site_id || null, s.date, s.start_time,
    s.end_time, s.break_minutes, s.label || null, req.user.id, s.address || null, s.lat ?? null, s.lng ?? null, s.radius_m ?? null, proposedBy);
    return q.get('SELECT * FROM shifts WHERE id = ?', r.lastInsertRowid);
  }

  // Le salarié propose un créneau (ex. événement professionnel en soirée) : il compte comme
  // temps de travail une fois accepté par son responsable.
  app.post('/api/shifts/propose', auth, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    const b = req.body || {};
    if (!b.label || String(b.label).trim().length < 3) throw bad('Indiquez l\'objet du créneau (rendez-vous, salon, événement…)');
    const s = validateShift(req, { ...b, employee_id: req.user.employee_id, site_id: null });
    if (s.date < R.localDate(clock())) throw bad('Impossible de proposer un créneau dans le passé');
    const sh = insertShift(req, s, req.user.id);
    // Selon l'entreprise (ou la personne) : demande d'accord, ou simple information du responsable
    const c = q.get('SELECT proposal_mode FROM companies WHERE id = ?', req.user.company_id);
    const mode = q.get('SELECT proposal_mode_override FROM employees WHERE id = ?', req.user.employee_id).proposal_mode_override || c.proposal_mode;
    if (mode === 'inform') q.run('UPDATE shifts SET published = 1, informed = 1 WHERE id = ?', sh.id);
    audit(req, mode === 'inform' ? 'shift.inform' : 'shift.propose', { id: sh.id, date: sh.date });
    res.status(201).json(q.get('SELECT * FROM shifts WHERE id = ?', sh.id));
  });

  function ownShift(req, id) {
    const s = q.get('SELECT * FROM shifts WHERE id = ? AND company_id = ?', id, req.user.company_id);
    if (!s) throw new HttpError(404, 'Créneau introuvable');
    return s;
  }

  app.put('/api/shifts/:id', auth, role('admin', 'manager'), (req, res) => {
    const before = ownShift(req, req.params.id);
    const s = validateShift(req, req.body || {}, before);
    fixe.markException(before); // jour de planning fixe modifié : exception conservée
    // Toute modification repasse le créneau en brouillon : il faudra republier.
    q.run(`UPDATE shifts SET employee_id=?, site_id=?, date=?, start_time=?, end_time=?, break_minutes=?, label=?,
      address=?, lat=?, lng=?, radius_m=?, published=0, source=NULL, updated_at=datetime('now') WHERE id=?`, s.employee_id, s.site_id || null, s.date, s.start_time,
    s.end_time, s.break_minutes, s.label || null, s.address || null, s.lat ?? null, s.lng ?? null, s.radius_m ?? null, s.id);
    res.json(q.get('SELECT * FROM shifts WHERE id = ?', s.id));
  });

  app.delete('/api/shifts/:id', auth, (req, res) => {
    const s = ownShift(req, req.params.id);
    // Un salarié peut retirer sa propre proposition tant qu'elle n'est pas acceptée
    if (req.user.role === 'employee' && !(s.proposed_by === req.user.id && !s.published)) throw new HttpError(403, 'Accès réservé');
    fixe.markException(s);
    q.run('DELETE FROM shifts WHERE id = ?', s.id);
    if (s.published) audit(req, 'shift.delete_published', { id: s.id, employee_id: s.employee_id, date: s.date });
    res.json({ ok: true });
  });

  app.post('/api/shifts/copy-week', auth, role('admin', 'manager'), (req, res) => {
    const { from, to } = req.body || {};
    if (!isDate(from) || !isDate(to)) throw bad('Semaines invalides');
    const src = mondayOf(from), dst = mondayOf(to);
    if (src === dst) throw bad('Choisissez deux semaines différentes');
    const shift = daysBetween(src, dst);
    const rows = q.all('SELECT * FROM shifts WHERE company_id = ? AND date BETWEEN ? AND ?', req.user.company_id, src, R.addDays(src, 6));
    db.exec('BEGIN');
    try {
      for (const s of rows) {
        q.run(`INSERT INTO shifts (company_id, employee_id, site_id, date, start_time, end_time, break_minutes, label, created_by)
          VALUES (?,?,?,?,?,?,?,?,?)`, s.company_id, s.employee_id, s.site_id, R.addDays(s.date, shift), s.start_time,
        s.end_time, s.break_minutes, s.label, req.user.id);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    res.json({ copied: rows.length });
  });

  app.post('/api/shifts/publish', auth, role('admin', 'manager'), (req, res) => {
    const week = (req.body || {}).week;
    if (!isDate(week)) throw bad('Semaine invalide');
    const start = mondayOf(week);
    const r = q.run(`UPDATE shifts SET published = 1 WHERE company_id = ? AND date BETWEEN ? AND ? AND published = 0`,
      req.user.company_id, start, R.addDays(start, 6));
    audit(req, 'planning.publish', { week: start, count: Number(r.changes) });
    res.json({ published: Number(r.changes) });
  });

  // ---------- Coffre-fort salarié ----------
  // Chaque document est chiffré sur le disque. Accès : le salarié concerné, et l'administrateur RH
  // de son entreprise (l'employeur conserve légalement un double), toujours tracé. Jamais les responsables
  // ni les autres salariés.
  const VAULT = process.env.ZOTRH_VAULT || path.join(__dirname, '..', 'data', 'vault');
  /** Fonctions appelées après la signature d'un document par le salarié (ex. contrat : mise à jour de sa fiche). */
  const signHooks = [];
  const vaultPath = (k) => path.join(VAULT, k);
  fs.mkdirSync(path.join(VAULT, 'imports'), { recursive: true });

  function purgeOldImports() {
    for (const imp of q.all("SELECT id FROM imports WHERE created_at < datetime('now', '-1 day')")) {
      fs.rmSync(vaultPath(`imports/${imp.id}.bin`), { force: true });
      q.run('DELETE FROM imports WHERE id = ?', imp.id);
    }
  }

  app.post('/api/payslips/import', auth, role('admin'), express.raw({ type: 'application/pdf', limit: '25mb' }), async (req, res, next) => {
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString() !== '%PDF-') throw bad('Fichier PDF attendu');
      purgeOldImports();
      let pages;
      try { pages = await extractPages(buf); } catch { throw bad('PDF illisible'); }
      if (pages.length > 500) throw bad('500 pages maximum par dépôt');
      const emps = q.all(`SELECT id, first_name, last_name, matricule, ebulletin_optout, ebulletin_info_at, start_date, active, hors_effectif, exit_date
        FROM employees WHERE company_id = ? AND active = 1`, req.user.company_id);
      const id = token();
      fs.writeFileSync(vaultPath(`imports/${id}.bin`), encryptBuffer(buf), { mode: 0o600 });
      q.run('INSERT INTO imports (id, company_id, created_by, pages) VALUES (?,?,?,?)', id, req.user.company_id, req.user.id, pages.length);
      const periods = pages.map((p) => findPeriod(p.text)).filter(Boolean);
      audit(req, 'payslips.import', { pages: pages.length });
      res.json({
        import_id: id,
        period: periods[0] || null,
        pages: pages.map((p) => ({ page: p.page, ...matchPage(p.text, emps), period: findPeriod(p.text), net_cents: findNetPaid(p.text) })),
        employees: emps.map((e) => ({ id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, matricule: e.matricule,
          ebulletin_optout: e.ebulletin_optout, ebulletin_info_at: e.ebulletin_info_at, ebulletin_ready_from: ebulletinReadyFrom(e) })),
      });
    } catch (err) { next(err); }
  });

  app.post('/api/payslips/import/:id/confirm', auth, role('admin'), async (req, res, next) => {
    try {
      const imp = q.get('SELECT * FROM imports WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
      if (!imp) throw new HttpError(404, 'Dépôt introuvable ou expiré : recommencez');
      const { period, assignments } = req.body || {};
      if (!isPeriod(period)) throw bad('Mois de paie invalide');
      if (!Array.isArray(assignments)) throw bad('Répartition des pages attendue');
      const valid = [], optout = new Set();
      for (const a of assignments) {
        if (!a.employee_id) continue;
        if (!(a.page >= 1 && a.page <= imp.pages)) throw bad('Page inconnue');
        const e = ownEmployee(req, a.employee_id);
        // Bulletin papier choisi : la copie reste archivée côté RH (sans notification), le papier est remis en main propre
        if (e.ebulletin_optout) optout.add(`${e.first_name} ${e.last_name}`);
        valid.push({ page: a.page, employee_id: e.id, paper: Boolean(e.ebulletin_optout) });
      }
      if (!valid.length) throw bad('Aucune page attribuée');
      const buf = decryptBuffer(fs.readFileSync(vaultPath(`imports/${imp.id}.bin`)));
      const groups = await splitByEmployee(buf, valid);
      // Net payé lu sur chaque bulletin : repris dans « Virement des salaires »
      let texts = [];
      try { texts = await extractPages(buf); } catch { texts = []; }
      const netOf = (pages) => pages.map((n) => findNetPaid(texts[n - 1]?.text)).filter((x) => x != null).pop() ?? null;
      const paperIds = new Set(valid.filter((x) => x.paper).map((x) => x.employee_id));
      // Matricule lu sur le bulletin : enregistré sur la fiche s'il manque (rattachement plus sûr les mois suivants)
      const allEmps = q.all('SELECT id, first_name, last_name, matricule FROM employees WHERE company_id = ?', req.user.company_id);
      let matricules = 0;
      let nets = 0;
      const created = [];
      for (const g of groups) {
        const existing = q.get("SELECT COUNT(*) AS n FROM documents WHERE employee_id = ? AND period = ? AND kind = 'bulletin'", g.employee_id, period).n;
        const key = `${req.user.company_id}/${token()}.bin`;
        fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
        fs.writeFileSync(vaultPath(key), encryptBuffer(g.bytes), { mode: 0o600 });
        const title = `Bulletin de paie ${period}${existing ? ' (rectificatif)' : ''}${paperIds.has(g.employee_id) ? ' (remis en papier)' : ''}`;
        const mt = matchPage(texts[g.pages[0] - 1]?.text || '', allEmps);
        if (mt.employee_id === g.employee_id && mt.matricule && !allEmps.find((x) => x.id === g.employee_id).matricule && !allEmps.some((x) => x.matricule && norm(x.matricule) === norm(mt.matricule))) {
          q.run('UPDATE employees SET matricule = ? WHERE id = ?', mt.matricule, g.employee_id); allEmps.find((x) => x.id === g.employee_id).matricule = mt.matricule; matricules++;
        }
        q.run(`INSERT INTO documents (company_id, employee_id, kind, period, title, storage_key, size_bytes, sha256, uploaded_by)
          VALUES (?,?, 'bulletin', ?,?,?,?,?,?)`, req.user.company_id, g.employee_id, period, title, key, g.bytes.length, sha256(g.bytes), req.user.id);
        created.push({ employee_id: g.employee_id, pages: g.pages });
        if (!paperIds.has(g.employee_id)) push.toEmployee(g.employee_id, { title: 'Votre bulletin de paie est disponible', body: title, url: '/#/coffre', tag: 'coffre' });
        const net = netOf(g.pages);
        if (net != null) {
          q.run(`INSERT INTO payroll_nets (company_id, employee_id, period, net_cents) VALUES (?,?,?,?)
            ON CONFLICT(employee_id, period) DO UPDATE SET net_cents = excluded.net_cents`, req.user.company_id, g.employee_id, period, net);
          nets++;
        }
      }
      fs.rmSync(vaultPath(`imports/${imp.id}.bin`), { force: true });
      q.run('DELETE FROM imports WHERE id = ?', imp.id);
      audit(req, 'payslips.deposit', { period, documents: created.length });
      res.json({ created: created.length, nets, matricules, unassigned_pages: imp.pages - assignments.filter((a) => a.employee_id).length, paper_required: [...optout] });
    } catch (err) { next(err); }
  });

  const DOC_KINDS = {
    bulletin: 'Bulletin de paie', contrat: 'Contrat de travail', avenant: 'Avenant', dpae: 'DPAE (déclaration préalable à l\'embauche)', medecine: 'Médecine du travail (attestation de suivi)',
    reglement: 'Règlement intérieur / chartes', attestation: 'Attestation', formation: 'Formation', autre: 'Autre document',
    fiche_poste: 'Fiche de poste', cv: 'CV', diplome: 'Diplôme / certification', droit_image: "Autorisation de droit à l'image",
    entretien: 'Entretien professionnel / annuel', courrier: 'Courrier RH (rappel, avertissement…)', fin_contrat: 'Documents de fin de contrat', mutuelle: 'Mutuelle (adhésion ou dispense)',
    modele: "Document de l'entreprise (note de service, charte…)", rib: 'RIB (coordonnées bancaires)', arret: 'Arrêt de travail', frais: 'Justificatif de note de frais', materiel: 'Matériel (remise / restitution)',
  };
  const DOC_COLS = `d.id, d.employee_id, d.kind, d.period, d.title, d.size_bytes, d.uploaded_at, d.first_viewed_at,
    d.action, d.action_done_at, d.sha256, d.folder, d.reminded_at, COALESCE(d.hr_only, 0) AS hr_only`;

  app.get('/api/documents', auth, (req, res) => {
    if (req.user.role === 'manager' && req.query.scope === 'all') throw new HttpError(403, 'Coffre-fort réservé au salarié et au service RH');
    const rows = req.user.role === 'admin' && req.query.scope === 'all'
      ? q.all(`SELECT ${DOC_COLS}, e.first_name, e.last_name FROM documents d JOIN employees e ON e.id = d.employee_id
          WHERE d.company_id = ? ORDER BY COALESCE(d.period, substr(d.uploaded_at, 1, 7)) DESC, d.uploaded_at DESC, e.last_name`, req.user.company_id)
      : q.all(`SELECT ${DOC_COLS} FROM documents d WHERE d.employee_id = ? AND COALESCE(d.hr_only, 0) = 0 ORDER BY COALESCE(d.period, substr(d.uploaded_at, 1, 7)) DESC, d.uploaded_at DESC, d.id DESC`, req.user.employee_id || -1);
    res.json(rows);
  });

  app.get('/api/document-kinds', auth, (req, res) => res.json(DOC_KINDS));

  // Dépôt d'un document pour un salarié, ou pour tous (ex. règlement intérieur à signer par chacun)
  app.post('/api/documents/upload', auth, role('admin'), express.raw({ type: 'application/pdf', limit: '15mb' }), (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString() !== '%PDF-') throw bad('Fichier PDF attendu');
    const { employee_id, kind = 'autre', title, action } = req.query;
    const folder = profil.cleanFolder(req.query.folder) || null;
    if (folder) q.run('INSERT OR IGNORE INTO vault_folders (company_id, path) VALUES (?,?)', req.user.company_id, folder);
    if (!DOC_KINDS[kind]) throw bad('Type de document inconnu');
    if (action && !['ack', 'sign'].includes(action)) throw bad('Action inconnue');
    const hrOnly = req.query.hr_only === '1' ? 1 : 0;
    if (hrOnly && action) throw bad('Un document réservé RH n\'est pas visible du salarié : il ne peut pas lui demander de signature ni d\'accusé de réception');
    if (hrOnly && employee_id === 'all') throw bad('Un document réservé RH se dépose salarié par salarié');
    const docTitle = String(title || DOC_KINDS[kind]).slice(0, 120);
    const targets = employee_id === 'all'
      ? q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0', req.user.company_id)
      : [ownEmployee(req, employee_id)];
    const hash = sha256(buf);
    for (const e of targets) {
      const key = `${req.user.company_id}/${token()}.bin`;
      fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
      fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
      q.run(`INSERT INTO documents (company_id, employee_id, kind, period, title, storage_key, size_bytes, sha256, uploaded_by, action, folder, hr_only)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, req.user.company_id, e.id, kind, R.localDate(new Date()).slice(0, 7), docTitle, key,
      buf.length, hash, req.user.id, action || null, folder, hrOnly);
    }
    audit(req, 'document.upload', { kind, title: docTitle, count: targets.length, action: action || null });
    res.status(201).json({ created: targets.length });
  });

  // Accusé de réception ou signature électronique simple par le salarié lui-même.
  // La signature exige le mot de passe (nouvelle authentification) ; la preuve conserve l'empreinte
  // du document signé, l'horodatage, l'adresse IP et le navigateur.
  app.post('/api/documents/:id/action', auth, (req, res) => {
    const d = q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!d || d.employee_id !== req.user.employee_id || d.hr_only) throw new HttpError(404, 'Document introuvable');
    if (!d.action) throw bad('Aucune action demandée sur ce document');
    if (d.action_done_at) throw bad('Déjà fait le ' + d.action_done_at);
    if (!d.first_viewed_at) throw bad("Ouvrez d'abord le document pour le lire");
    if (d.action === 'sign') {
      const { password, consent, mention } = req.body || {};
      if (!consent) throw bad('Cochez la case de consentement');
      if (!protection.mentionOk(mention)) throw bad('Recopiez la mention « Lu et approuvé »');
      if (!verifyPassword(password || '', req.user.password_hash)) throw new HttpError(401, 'Mot de passe incorrect');
    }
    const bytes = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
    if (sha256(bytes) !== d.sha256) throw new HttpError(500, 'Intégrité du document compromise');
    const now = new Date().toISOString();
    const proof = {
      type: d.action === 'sign' ? 'Signature électronique simple' : 'Accusé de réception', at: now,
      document_sha256: d.sha256, document_title: d.title, signer_user_id: req.user.id, signer_email: req.user.email,
      ip: req.ip, user_agent: String(req.get('user-agent') || '').slice(0, 300),
      authentication: d.action === 'sign' ? 'session + mot de passe ressaisi' : 'session',
      ...(d.action === 'sign' ? { mention: 'Lu et approuvé', mention_date: protection.dateRe(new Date(now)) } : {}),
    };
    q.run('UPDATE documents SET action_done_at = ?, action_proof = ? WHERE id = ?', now, JSON.stringify(proof), d.id);
    audit(req, d.action === 'sign' ? 'document.sign' : 'document.ack', { id: d.id, sha256: d.sha256 });
    for (const h of signHooks) h(d, req);
    res.json({ ok: true, proof });
  });

  // Réservé RH : le document reste dans le dossier du salarié mais il ne le voit pas dans son espace
  app.put('/api/documents/:id/reserve-rh', auth, role('admin'), (req, res) => {
    const d = q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!d) throw new HttpError(404, 'Document introuvable');
    const on = Boolean((req.body || {}).hr_only);
    if (on && d.action) throw bad('Ce document attend (ou a reçu) une signature ou un accusé de réception du salarié : il doit rester visible pour lui');
    if (on && d.kind === 'bulletin') throw bad('Un bulletin de paie doit rester accessible au salarié');
    q.run('UPDATE documents SET hr_only = ? WHERE id = ?', on ? 1 : 0, d.id);
    audit(req, 'document.reserve_rh', { id: d.id, hr_only: on });
    res.json({ ok: true, hr_only: on });
  });

  app.get('/api/documents/:id/proof', auth, (req, res) => {
    const d = q.get(`SELECT d.*, e.first_name, e.last_name FROM documents d JOIN employees e ON e.id = d.employee_id
      WHERE d.id = ? AND d.company_id = ?`, req.params.id, req.user.company_id);
    if (!d || (d.employee_id !== req.user.employee_id && req.user.role !== 'admin')) throw new HttpError(404, 'Document introuvable');
    if (!d.action_proof) throw new HttpError(404, 'Aucune preuve : action pas encore réalisée');
    res.json({ employee: `${d.first_name} ${d.last_name}`, ...JSON.parse(d.action_proof) });
  });

  app.get('/api/documents/:id/file', auth, (req, res) => {
    const d = q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    const own = d && d.employee_id === req.user.employee_id;
    // Un document d'un autre salarié est « introuvable » : on ne révèle pas son existence.
    // Document « réservé RH » : invisible pour le salarié concerné (sauf s'il est lui-même administrateur)
    if (!d || (!own && req.user.role !== 'admin') || (d.hr_only && req.user.role !== 'admin')) throw new HttpError(404, 'Document introuvable');
    const bytes = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
    if (sha256(bytes) !== d.sha256) throw new HttpError(500, 'Intégrité du document compromise');
    if (own && !d.first_viewed_at) q.run("UPDATE documents SET first_viewed_at = datetime('now') WHERE id = ?", d.id);
    audit(req, own ? 'document.open_own' : 'document.open_by_rh', { id: d.id, employee_id: d.employee_id });
    const t = d.mime ? { mime: d.mime, ext: MIME_EXT[d.mime] || 'bin' } : fileType(bytes);
    // Bulletin de paie : téléchargé sous son intitulé (« Paie mois année » ou celui choisi à la main). Autres documents : nom d'origine du fichier
    // (accents compris) ; à défaut, intitulé + extension
    const name = d.kind === 'bulletin' && d.title ? `${d.title}.${t.ext}` : d.original_name || `${d.title}.${t.ext}`;
    const ascii = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w .()-]/g, '_');
    res.set('Content-Type', t.mime).set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff')
      .set('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`).send(bytes);
  });

  // Relance d'un salarié pour un document à signer ou à lire (une fois par jour au plus)
  app.post('/api/documents/:id/remind', auth, role('admin'), (req, res) => {
    const d = q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!d) throw new HttpError(404, 'Document introuvable');
    if (!d.action || d.action_done_at) throw bad('Rien à relancer : aucune action en attente sur ce document');
    if (d.reminded_at && Date.now() - Date.parse(d.reminded_at + 'Z') < 86400000) throw bad('Relance déjà envoyée il y a moins de 24 heures');
    q.run("UPDATE documents SET reminded_at = datetime('now') WHERE id = ?", d.id);
    push.toEmployee(d.employee_id, { title: d.action === 'sign' ? 'Document à signer' : 'Document à lire', body: String(d.title).slice(0, 120), url: '/#/coffre', tag: 'coffre' });
    audit(req, 'document.remind', { id: d.id, employee_id: d.employee_id });
    res.json({ ok: true });
  });

  app.delete('/api/documents/:id', auth, role('admin'), (req, res) => {
    const d = q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!d) throw new HttpError(404, 'Document introuvable');
    if (d.action === 'sign' && d.action_done_at) throw bad('Un document signé est une preuve : il ne peut pas être retiré');
    Corbeille.trash(q, d, req.user.id, 'retiré à la main');
    audit(req, 'document.delete', { id: d.id, employee_id: d.employee_id, period: d.period, corbeille: true });
    res.json({ ok: true, trash: true });
  });
  // Corbeille : documents retirés depuis moins de 30 jours, remis à l'identique sur demande
  Corbeille.ensure(db);
  app.get('/api/documents-corbeille', auth, role('admin'), (req, res) => res.json({ days: Corbeille.DAYS, items: Corbeille.list(q, req.user.company_id) }));
  app.post('/api/documents-corbeille/:id/remettre', auth, role('admin'), (req, res) => {
    const id = Corbeille.restore(q, vaultPath, req.user.company_id, Number(req.params.id));
    if (!id) throw bad('Ce document ne peut pas être remis (fiche du salarié supprimée ou fichier effacé)');
    audit(req, 'document.restore', { id });
    res.json({ ok: true, id });
  });
  setTimeout(() => { try { Corbeille.purge(q, vaultPath); } catch { /* base fermée */ } }, 6000).unref();
  setInterval(() => { try { Corbeille.purge(q, vaultPath); } catch { /* base fermée */ } }, 24 * 3600 * 1000).unref();

  // ---------- Espace Équipe ----------
  // Informations, réunions, événements et résultats, avec traçabilité de lecture et
  // « j'ai pris connaissance » pour les informations importantes.
  const POST_KINDS = ['info', 'reunion', 'evenement', 'resultats', 'formation', 'bienvenue', 'petite_annonce'];
  const RSVP_KINDS = ['reunion', 'evenement', 'formation'];

  function audienceUsers(companyId, siteId) {
    return q.all(`SELECT u.id, u.role, e.first_name, e.last_name, e.site_id FROM users u LEFT JOIN employees e ON e.id = u.employee_id
      WHERE u.company_id = ? AND (e.id IS NULL OR e.active = 1)`, companyId)
      .filter((u) => !siteId || u.role !== 'employee' || u.site_id === siteId);
  }
  function userSite(req) {
    return req.user.employee_id ? q.get('SELECT site_id FROM employees WHERE id = ?', req.user.employee_id)?.site_id : null;
  }
  function visiblePost(req, id) {
    const p = q.get('SELECT * FROM posts WHERE id = ? AND company_id = ?', id, req.user.company_id);
    if (!p || (p.site_id && req.user.role === 'employee' && p.site_id !== userSite(req))) throw new HttpError(404, 'Publication introuvable');
    return p;
  }

  app.get('/api/posts', auth, (req, res) => {
    const mgr = req.user.role !== 'employee';
    const site = userSite(req);
    const posts = q.all(`SELECT p.*, s.name AS site_name, ea.first_name AS author_first, ea.last_name AS author_last, ea.id AS author_emp,
        r.read_at, r.acked_at, (SELECT COUNT(*) FROM post_comments c WHERE c.post_id = p.id) AS comments
      FROM posts p LEFT JOIN sites s ON s.id = p.site_id
      LEFT JOIN users ua ON ua.id = p.author_id LEFT JOIN employees ea ON ea.id = ua.employee_id
      LEFT JOIN post_reads r ON r.post_id = p.id AND r.user_id = ?
      WHERE p.company_id = ? ORDER BY p.pinned DESC, p.created_at DESC LIMIT 200`, req.user.id, req.user.company_id)
      .filter((p) => mgr || !p.site_id || p.site_id === site)
      // Annonce en attente de validation : visible de son auteur et des responsables seulement
      .filter((p) => p.status === 'published' || mgr || p.author_id === req.user.id);
    for (const p of posts) {
      p.mine = p.author_id === req.user.id;
      if (RSVP_KINDS.includes(p.kind)) {
        const rs = q.all(`SELECT r.user_id, r.answer, e.first_name, e.last_name FROM post_rsvps r JOIN users u ON u.id = r.user_id
          LEFT JOIN employees e ON e.id = u.employee_id WHERE r.post_id = ? ORDER BY e.last_name`, p.id);
        p.rsvp = { mine: rs.find((r) => r.user_id === req.user.id)?.answer || null,
          yes: rs.filter((r) => r.answer === 'yes').map((r) => `${r.first_name || ''} ${r.last_name || ''}`.trim()),
          no: rs.filter((r) => r.answer === 'no').length };
      }
    }
    // Affichées = lues (l'information « nouveau » renvoyée reste celle d'avant cet affichage).
    const now = new Date().toISOString();
    for (const p of posts.filter((x) => !x.read_at)) {
      q.run('INSERT INTO post_reads (post_id, user_id, read_at) VALUES (?,?,?) ON CONFLICT(post_id, user_id) DO NOTHING', p.id, req.user.id, now);
    }
    if (mgr) {
      for (const p of posts) {
        const aud = audienceUsers(req.user.company_id, p.site_id);
        const reads = q.all('SELECT user_id, acked_at FROM post_reads WHERE post_id = ?', p.id);
        const ids = new Set(aud.map((u) => u.id));
        p.audience = aud.length;
        p.read_count = reads.filter((r) => ids.has(r.user_id)).length;
        p.ack_count = reads.filter((r) => ids.has(r.user_id) && r.acked_at).length;
      }
    }
    res.json(posts);
  });

  app.post('/api/posts', auth, (req, res) => {
    const b = req.body || {};
    const emp = req.user.role === 'employee';
    const policy = q.get('SELECT posts_policy FROM companies WHERE id = ?', req.user.company_id).posts_policy;
    if (emp) {
      if (policy === 'off') throw new HttpError(403, "Les annonces des salariés ne sont pas activées dans l'entreprise");
      // Un salarié ne peut ni épingler, ni exiger un accusé de lecture, ni viser un autre site que le sien
      b.pinned = false; b.ack_required = false;
      if (b.site_id && Number(b.site_id) !== userSite(req)) throw bad('Vous pouvez viser toute l\'équipe ou votre site');
    }
    if (!POST_KINDS.includes(b.kind)) throw bad('Type de publication inconnu');
    if (!b.title || !b.body) throw bad('Titre et texte obligatoires');
    if (String(b.body).length > 5000) throw bad('Texte trop long (5000 caractères maximum)');
    if (b.site_id && !q.get('SELECT 1 FROM sites WHERE id = ? AND company_id = ?', b.site_id, req.user.company_id)) throw bad('Site inconnu');
    if (b.event_at && Number.isNaN(Date.parse(b.event_at))) throw bad("Date de l'événement invalide");
    const status = emp && policy === 'moderated' ? 'pending' : 'published';
    const r = q.run(`INSERT INTO posts (company_id, author_id, kind, title, body, site_id, event_at, location, ack_required, pinned, status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, req.user.company_id, req.user.id, b.kind, String(b.title).slice(0, 150), b.body,
    b.site_id || null, b.event_at || null, b.location ? String(b.location).slice(0, 150) : null, b.ack_required ? 1 : 0, b.pinned ? 1 : 0, status);
    audit(req, 'post.create', { id: Number(r.lastInsertRowid), kind: b.kind, ack_required: Boolean(b.ack_required), status });
    if (status === 'pending') push.toRh(req.user.company_id, null, { title: 'Annonce à valider', body: String(b.title).slice(0, 100), url: '/#/annonces', tag: 'posts' });
    res.status(201).json(q.get('SELECT * FROM posts WHERE id = ?', r.lastInsertRowid));
  });

  // Validation d'une annonce de salarié
  app.post('/api/posts/:id/approve', auth, role('admin', 'manager'), (req, res) => {
    const p = visiblePost(req, req.params.id);
    q.run("UPDATE posts SET status = 'published', created_at = datetime('now') WHERE id = ?", p.id);
    audit(req, 'post.approve', { id: p.id });
    res.json({ ok: true });
  });

  app.get('/api/posts/settings', auth, (req, res) => {
    res.json({ posts_policy: q.get('SELECT posts_policy FROM companies WHERE id = ?', req.user.company_id).posts_policy });
  });
  app.put('/api/posts/settings', auth, role('admin'), (req, res) => {
    const v = (req.body || {}).posts_policy;
    if (!['off', 'moderated', 'free'].includes(v)) throw bad('Choix inconnu');
    q.run('UPDATE companies SET posts_policy = ? WHERE id = ?', v, req.user.company_id);
    audit(req, 'posts.policy', { posts_policy: v });
    res.json({ posts_policy: v });
  });

  // Participation à un événement ou une réunion
  app.post('/api/posts/:id/rsvp', auth, (req, res) => {
    const p = visiblePost(req, req.params.id);
    if (!RSVP_KINDS.includes(p.kind) || p.status !== 'published') throw bad('Cette publication n\'est pas un événement');
    const a = (req.body || {}).answer;
    if (a === null || a === '') q.run('DELETE FROM post_rsvps WHERE post_id = ? AND user_id = ?', p.id, req.user.id);
    else if (['yes', 'no'].includes(a)) {
      q.run(`INSERT INTO post_rsvps (post_id, user_id, answer, at) VALUES (?,?,?,?)
        ON CONFLICT(post_id, user_id) DO UPDATE SET answer = excluded.answer, at = excluded.at`, p.id, req.user.id, a, new Date().toISOString());
    } else throw bad('Réponse inconnue');
    res.json({ ok: true });
  });

  // Fichier agenda (.ics) d'un événement : à ouvrir dans Google Agenda, Outlook ou l'iPhone
  app.get('/api/posts/:id/event.ics', auth, (req, res) => {
    const p = visiblePost(req, req.params.id);
    if (!p.event_at || p.status !== 'published') throw new HttpError(404, 'Aucune date pour cette publication');
    // event_at est une heure locale de La Réunion (UTC+4, sans heure d'été)
    const start = new Date(`${p.event_at.slice(0, 16)}:00+04:00`);
    if (Number.isNaN(start.getTime())) throw bad('Date invalide');
    const end = new Date(start.getTime() + 2 * 3600 * 1000);
    const f = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const t = (x) => String(x || '').replace(/\\/g, '\\\\').replace(/([,;])/g, '\\$1').replace(/\r?\n/g, '\\n');
    const body = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ZotRH//Communaute//FR', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
      `UID:post-${p.id}@zotrh`, `DTSTAMP:${f(new Date())}`, `DTSTART:${f(start)}`, `DTEND:${f(end)}`, `SUMMARY:${t(p.title)}`,
      p.location ? `LOCATION:${t(p.location)}` : null, `DESCRIPTION:${t(p.body.slice(0, 1000))}`, 'END:VEVENT', 'END:VCALENDAR'].filter(Boolean).join('\r\n');
    res.set('Content-Type', 'text/calendar; charset=utf-8').set('Content-Disposition', `attachment; filename="evenement-${p.id}.ics"`).send(body);
  });

  app.post('/api/posts/:id/read', auth, (req, res) => {
    const p = visiblePost(req, req.params.id);
    q.run(`INSERT INTO post_reads (post_id, user_id, read_at) VALUES (?,?,?) ON CONFLICT(post_id, user_id) DO NOTHING`,
      p.id, req.user.id, new Date().toISOString());
    res.json({ ok: true });
  });

  app.post('/api/posts/:id/ack', auth, (req, res) => {
    const p = visiblePost(req, req.params.id);
    if (!p.ack_required) throw bad("Cette publication ne demande pas d'accusé");
    const now = new Date().toISOString();
    q.run(`INSERT INTO post_reads (post_id, user_id, read_at, acked_at) VALUES (?,?,?,?)
      ON CONFLICT(post_id, user_id) DO UPDATE SET acked_at = COALESCE(post_reads.acked_at, excluded.acked_at)`, p.id, req.user.id, now, now);
    audit(req, 'post.ack', { id: p.id });
    res.json({ ok: true, acked_at: now });
  });

  app.get('/api/posts/:id/reads', auth, role('admin', 'manager'), (req, res) => {
    const p = visiblePost(req, req.params.id);
    const reads = new Map(q.all('SELECT * FROM post_reads WHERE post_id = ?', p.id).map((r) => [r.user_id, r]));
    res.json(audienceUsers(req.user.company_id, p.site_id).map((u) => ({
      name: u.first_name ? `${u.first_name} ${String(u.last_name).toUpperCase()}` : `Compte ${u.id}`,
      read_at: reads.get(u.id)?.read_at || null, acked_at: reads.get(u.id)?.acked_at || null,
    })));
  });

  app.get('/api/posts/:id/comments', auth, (req, res) => {
    const p = visiblePost(req, req.params.id);
    res.json(q.all(`SELECT c.id, c.body, c.created_at, c.user_id, e.first_name, e.last_name FROM post_comments c
      LEFT JOIN users u ON u.id = c.user_id LEFT JOIN employees e ON e.id = u.employee_id WHERE c.post_id = ? ORDER BY c.created_at`, p.id));
  });

  app.post('/api/posts/:id/comments', auth, (req, res) => {
    const p = visiblePost(req, req.params.id);
    const body = String((req.body || {}).body || '').trim();
    if (!body || body.length > 1000) throw bad('Commentaire vide ou trop long (1000 caractères maximum)');
    q.run('INSERT INTO post_comments (post_id, user_id, body) VALUES (?,?,?)', p.id, req.user.id, body);
    res.status(201).json({ ok: true });
  });

  app.delete('/api/posts/:id', auth, (req, res) => {
    const p = visiblePost(req, req.params.id);
    if (req.user.role === 'employee' && p.author_id !== req.user.id) throw new HttpError(403, 'Seul l\'auteur peut supprimer son annonce');
    if (req.user.role !== 'admin' && p.author_id !== req.user.id) throw new HttpError(403, "Seul l'auteur ou l'administrateur peut supprimer");
    q.run('DELETE FROM posts WHERE id = ?', p.id);
    audit(req, 'post.delete', { id: p.id, title: p.title });
    res.json({ ok: true });
  });

  app.delete('/api/posts/:pid/comments/:cid', auth, (req, res) => {
    visiblePost(req, req.params.pid);
    const c = q.get('SELECT * FROM post_comments WHERE id = ? AND post_id = ?', req.params.cid, req.params.pid);
    if (!c) throw new HttpError(404, 'Commentaire introuvable');
    if (c.user_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'Action réservée');
    q.run('DELETE FROM post_comments WHERE id = ?', c.id);
    if (c.user_id !== req.user.id) audit(req, 'comment.moderate', { id: c.id });
    res.json({ ok: true });
  });

  // ---------- Banque connectée (Bridge) ----------
  app.get('/api/bank/providers', auth, role('admin'), async (req, res, next) => {
    try { res.json(await bridge.bulkProviders(fetchImpl)); } catch (err) { next(err); }
  });

  app.put('/api/bank/provider', auth, role('admin'), async (req, res, next) => {
    try {
      const id = Number((req.body || {}).provider_id);
      if (!id) {
        q.run('UPDATE companies SET bank_provider_id = NULL, bank_provider_name = NULL WHERE id = ?', req.user.company_id);
        return res.json({ ok: true });
      }
      const p = (await bridge.bulkProviders(fetchImpl)).find((x) => x.id === id);
      if (!p) throw bad("Cette banque ne permet pas le virement groupé via Bridge : utilisez le fichier SEPA");
      q.run('UPDATE companies SET bank_provider_id = ?, bank_provider_name = ? WHERE id = ?', p.id, p.name, req.user.company_id);
      audit(req, 'bank.provider', { id: p.id, name: p.name });
      res.json({ ok: true, provider: p });
    } catch (err) { next(err); }
  });

  app.post('/api/payroll/:period/bank-payment', auth, role('admin'), async (req, res, next) => {
    try {
      const period = req.params.period;
      if (!isPeriod(period)) throw bad('Période invalide');
      const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
      if (!c.bank_provider_id) throw bad('Choisissez d’abord votre banque dans les paramètres');
      const ck = guardTransfer(req, period);
      const exec = (req.body || {}).executionDate;
      if (exec && !isDate(exec)) throw bad("Date d'exécution invalide");
      const rows = q.all(`SELECT e.*, p.net_cents FROM payroll_nets p JOIN employees e ON e.id = p.employee_id
        WHERE p.company_id = ? AND p.period = ? AND p.net_cents > 0 ORDER BY e.last_name`, c.id, period);
      if (!rows.length) throw bad('Aucun net à payer enregistré pour ce mois');
      const missing = rows.filter((r) => !r.iban_enc).map((r) => `${r.first_name} ${r.last_name}`);
      if (missing.length) throw bad(`IBAN manquant : ${missing.join(', ')}`);
      const max = (await bridge.bulkProviders(fetchImpl)).find((x) => x.id === c.bank_provider_id)?.max_transactions;
      if (max && rows.length > max) throw bad(`Votre banque accepte ${max} virements par ordre : utilisez le fichier SEPA`);
      const pending = q.get(`SELECT * FROM bank_payments WHERE company_id = ? AND period = ? AND status NOT IN ('RJCT','CANC')`, c.id, period);
      if (pending) throw bad(`Un paiement des salaires de ce mois existe déjà (statut ${pending.status})`);
      const origin = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
      const pr = await bridge.createSalaryPayment({
        company: c, providerId: c.bank_provider_id, callbackUrl: `${origin}/bridge/retour`, period, executionDate: exec,
        payments: rows.map((r) => ({ firstName: r.first_name, lastName: r.last_name, iban: decrypt(r.iban_enc),
          amountCents: r.net_cents, ref: `SAL-${period}-${r.id}` })),
      }, fetchImpl);
      const total = rows.reduce((s, r) => s + r.net_cents, 0);
      q.run(`INSERT INTO bank_payments (company_id, period, provider_id, bridge_id, status, count, total_cents, created_by)
        VALUES (?,?,?,?,?,?,?,?)`, c.id, period, c.bank_provider_id, String(pr.id), pr.status || 'CREA', rows.length, total, req.user.id);
      audit(req, 'bank.payment.create', { period, count: rows.length, total_cents: total, bridge_id: String(pr.id) });
      transferMail(req, 'Un paiement des salaires a été préparé dans votre banque', ck, period);
      res.status(201).json({ consent_url: pr.consent_url, count: rows.length, total_cents: total });
    } catch (err) { next(err); }
  });

  app.get('/api/payroll/:period/bank-payments', auth, role('admin'), async (req, res, next) => {
    try {
      const list = q.all('SELECT * FROM bank_payments WHERE company_id = ? AND period = ? ORDER BY id DESC', req.user.company_id, req.params.period);
      for (const bp of list.filter((x) => !['ACSC', 'RJCT', 'CANC'].includes(x.status))) {
        try {
          const pr = await bridge.getPaymentRequest(bp.bridge_id, fetchImpl);
          if (pr.status && pr.status !== bp.status) {
            q.run("UPDATE bank_payments SET status = ?, updated_at = datetime('now') WHERE id = ?", pr.status, bp.id);
            bp.status = pr.status;
          }
          bp.transactions = (pr.transactions || []).map((t) => ({ ref: t.client_reference, status: t.status, amount: t.amount }));
        } catch { /* statut conservé ; nouvel essai au prochain affichage */ }
      }
      res.json(list.map((bp) => ({ ...bp, status_label: bridge.STATUS_LABELS[bp.status] || bp.status })));
    } catch (err) { next(err); }
  });

  // Retour depuis la banque : ce n'est pas une preuve de paiement, le statut est relu chez Bridge.
  app.get('/bridge/retour', (req, res) => res.redirect('/#/virements'));

  // ---------- Contrôle DSN ----------
  // La DSN déposée par le gestionnaire de paie est comparée aux fiches ZotRH. Le fichier n'est pas
  // conservé ; seules des données de contrat sont renvoyées (jamais NIR, naissance ni adresse).
  const normName = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z]/g, '');

  app.post('/api/dsn/check', auth, role('admin'), express.text({ type: () => true, limit: '5mb' }), (req, res) => {
    let parsed;
    try { parsed = parseDsn(req.body); } catch (e) { throw bad(e.message); }
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const d = parsed.declaration;
    const warnings = [];
    if (c.siret && d.siren && c.siret.slice(0, 9) !== d.siren) warnings.push(`Cette DSN concerne le SIREN ${d.siren}, différent de celui de l'entreprise (${c.siret.slice(0, 9)})`);
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', c.id);
    const rows = parsed.employees.map((x) => {
      const byMat = x.matricule && emps.filter((e) => e.matricule && e.matricule === x.matricule);
      const byName = emps.filter((e) => normName(e.last_name) === normName(x.last_name) && normName(e.first_name) === normName(x.first_name));
      const e = byMat?.length === 1 ? byMat[0] : byName.length === 1 ? byName[0] : null;
      const issues = [], fix = {};
      if (!e) issues.push('Salarié présent dans la DSN mais absent de ZotRH');
      else {
        if (!e.matricule && x.matricule) { issues.push(`Matricule à renseigner : ${x.matricule}`); fix.matricule = x.matricule; }
        if (x.contract_type !== 'AUTRE' && e.contract_type !== x.contract_type) {
          issues.push(`Contrat : ${e.contract_type} dans ZotRH, ${x.contract_type} dans la DSN`); fix.contract_type = x.contract_type;
        }
        if (x.start_date && e.start_date !== x.start_date) { issues.push(`Début du contrat : ${e.start_date} dans ZotRH, ${x.start_date} dans la DSN`); fix.start_date = x.start_date; }
        if ((x.end_date || null) !== (e.end_date || null) && x.contract_type !== 'CDI') {
          issues.push(`Fin de contrat : ${e.end_date || 'aucune'} dans ZotRH, ${x.end_date || 'aucune'} dans la DSN`); if (x.end_date) fix.end_date = x.end_date;
        }
        if (x.end) issues.push(`Sortie déclarée le ${x.end.date} (${x.end.reason})${e.active ? ' : salarié encore actif dans ZotRH' : ''}`);
        if (x.end && e.active) fix.active = 0;
      }
      return {
        name: `${x.last_name || x.birth_name || ''} ${x.first_name || ''}`.trim(), matricule: x.matricule, employee_id: e?.id || null,
        dsn: { contract_type: x.contract_type, start_date: x.start_date, end_date: x.end_date, job_title: x.job_title,
          classification: x.contracts.at(-1)?.classification || null, gross_cents: x.gross_cents, net_paid_cents: x.net_paid_cents },
        issues, fix: Object.keys(fix).length ? fix : null,
      };
    });
    audit(req, 'dsn.check', { month: d.month, nic: d.nic, type: d.type, employees: rows.length, issues: rows.filter((r) => r.issues.length).length });
    res.json({ declaration: d, warnings, rows });
  });

  app.post('/api/dsn/apply', auth, role('admin'), (req, res) => {
    const updates = (req.body || {}).updates;
    if (!Array.isArray(updates)) throw bad('Corrections attendues');
    const allowed = ['matricule', 'contract_type', 'start_date', 'end_date', 'active'];
    let n = 0;
    db.exec('BEGIN');
    try {
      for (const u of updates) {
        const cur = ownEmployee(req, u.employee_id);
        const patch = Object.fromEntries(Object.entries(u.fix || {}).filter(([k]) => allowed.includes(k)));
        if (!Object.keys(patch).length) continue;
        const e = validateEmployee(patch, cur);
        q.run('UPDATE employees SET matricule=?, contract_type=?, start_date=?, end_date=?, active=? WHERE id=?',
          e.matricule ?? null, e.contract_type, e.start_date, e.end_date ?? null, e.active ? 1 : 0, cur.id);
        n++;
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'dsn.apply', { updated: n });
    res.json({ updated: n });
  });

  // ---------- Temps de travail, demandes, compteur, CP, organigramme ----------
  /** Dépose un PDF chiffré dans le coffre-fort d'un salarié ; renvoie l'identifiant du document. */
  // ---------- Logo de l'entreprise ----------
  Logo.setLoader((companyId) => {
    const c = q.get('SELECT logo_key, logo_mime FROM companies WHERE id = ?', companyId);
    if (!c || !c.logo_key) return null;
    try { return { bytes: decryptBuffer(fs.readFileSync(vaultPath(c.logo_key))), mime: c.logo_mime }; } catch { return null; }
  });
  app.post('/api/company/logo', auth, role('admin'), express.raw({ type: ['image/png', 'image/jpeg'], limit: '3mb' }), (req, res) => {
    const buf = req.body;
    const mime = Buffer.isBuffer(buf) ? Logo.imageType(buf) : null;
    if (!mime) throw bad('Logo : image PNG ou JPEG de 3 Mo maximum');
    const c = q.get('SELECT logo_key FROM companies WHERE id = ?', req.user.company_id);
    const key = `${req.user.company_id}/logo-${token()}.bin`;
    fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
    fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
    q.run('UPDATE companies SET logo_key = ?, logo_mime = ? WHERE id = ?', key, mime, req.user.company_id);
    if (c.logo_key) fs.rmSync(vaultPath(c.logo_key), { force: true });
    audit(req, 'company.logo', { size: buf.length });
    res.status(201).json({ ok: true });
  });
  app.get('/api/company/logo', auth, (req, res) => {
    const l = q.get('SELECT logo_key, logo_mime FROM companies WHERE id = ?', req.user.company_id);
    if (!l.logo_key) throw new HttpError(404, 'Pas de logo');
    res.set('Content-Type', l.logo_mime).set('Cache-Control', 'private, max-age=300').send(decryptBuffer(fs.readFileSync(vaultPath(l.logo_key))));
  });
  app.delete('/api/company/logo', auth, role('admin'), (req, res) => {
    const l = q.get('SELECT logo_key FROM companies WHERE id = ?', req.user.company_id);
    if (l.logo_key) fs.rmSync(vaultPath(l.logo_key), { force: true });
    q.run('UPDATE companies SET logo_key = NULL, logo_mime = NULL WHERE id = ?', req.user.company_id);
    audit(req, 'company.logo_delete', {});
    res.json({ ok: true });
  });

  /** Type réel d'un document du coffre-fort (PDF, ou photo d'un justificatif). */
  const MIME_EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.ms-excel': 'xls', 'text/csv': 'csv', 'application/vnd.oasis.opendocument.text': 'odt', 'application/vnd.oasis.opendocument.spreadsheet': 'ods',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx', 'application/rtf': 'rtf', 'image/heic': 'heic', 'image/webp': 'webp',
    'image/gif': 'gif', 'image/tiff': 'tif', 'text/plain': 'txt', 'application/vnd.ms-outlook': 'msg', 'message/rfc822': 'eml', 'application/octet-stream': 'bin' };
  function fileType(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return { mime: 'image/jpeg', ext: 'jpg' };
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return { mime: 'image/png', ext: 'png' };
    return { mime: 'application/pdf', ext: 'pdf' };
  }
  // ---------- Modèles d'entretien de l'entreprise (Word, PDF…) : rangés au même endroit, téléchargeables ----------
  db.exec(`CREATE TABLE IF NOT EXISTS interview_templates (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    title TEXT NOT NULL, rule_id TEXT, ext TEXT NOT NULL, storage_key TEXT NOT NULL, size_bytes INTEGER, shared INTEGER NOT NULL DEFAULT 1,
    uploaded_by INTEGER, uploaded_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  const TPL_EXT = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    odt: 'application/vnd.oasis.opendocument.text', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ods: 'application/vnd.oasis.opendocument.spreadsheet' };
  const tplKind = (buf, name) => {
    const ext = String(name || '').toLowerCase().split('.').pop();
    if (buf.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
    if (buf[0] === 0x50 && buf[1] === 0x4b && ['docx', 'odt', 'xlsx', 'ods'].includes(ext)) return ext;
    if (buf[0] === 0xd0 && buf[1] === 0xcf && ['doc', 'xls'].includes(ext)) return ext;
    return null;
  };
  app.get('/api/entretiens/modeles', auth, (req, res) => {
    const staff = ['admin', 'manager'].includes(req.user.role);
    res.json(q.all(`SELECT id, title, rule_id, ext, size_bytes, shared, uploaded_at FROM interview_templates WHERE company_id = ? ${staff ? '' : 'AND shared = 1'} ORDER BY title`, req.user.company_id));
  });
  app.post('/api/entretiens/modeles', auth, role('admin', 'manager'), express.raw({ type: () => true, limit: '10mb' }), (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier vide');
    const ext = tplKind(buf, req.query.name);
    if (!ext) throw bad('Format accepté : PDF, Word (.doc, .docx), LibreOffice (.odt) ou Excel');
    const title = String(req.query.title || req.query.name || 'Modèle d\'entretien').replace(/\.[a-z0-9]+$/i, '').trim().slice(0, 120) || 'Modèle d\'entretien';
    const key = `${req.user.company_id}/tpl-${token()}.bin`;
    fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
    fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
    const r = q.run('INSERT INTO interview_templates (company_id, title, rule_id, ext, storage_key, size_bytes, shared, uploaded_by) VALUES (?,?,?,?,?,?,?,?)',
      req.user.company_id, title, req.query.rule_id ? String(req.query.rule_id).slice(0, 60) : null, ext, key, buf.length, req.query.shared === '0' ? 0 : 1, req.user.id);
    audit(req, 'entretiens.modele_ajout', { id: Number(r.lastInsertRowid), ext });
    res.status(201).json({ id: Number(r.lastInsertRowid), title, ext });
  });
  app.get('/api/entretiens/modeles/:id/file', auth, (req, res) => {
    const staff = ['admin', 'manager'].includes(req.user.role);
    const t = q.get(`SELECT * FROM interview_templates WHERE id = ? AND company_id = ? ${staff ? '' : 'AND shared = 1'}`, Number(req.params.id), req.user.company_id);
    if (!t) throw new HttpError(404, 'Modèle introuvable');
    const name = `${t.title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-')}.${t.ext}`;
    res.set('Content-Type', TPL_EXT[t.ext]).set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff')
      .set('Content-Disposition', `${t.ext === 'pdf' ? 'inline' : 'attachment'}; filename="${name}"`).send(decryptBuffer(fs.readFileSync(vaultPath(t.storage_key))));
  });
  app.put('/api/entretiens/modeles/:id', auth, role('admin', 'manager'), (req, res) => {
    const t = q.get('SELECT * FROM interview_templates WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!t) throw new HttpError(404, 'Modèle introuvable');
    const b = req.body || {};
    q.run('UPDATE interview_templates SET title = ?, rule_id = ?, shared = ? WHERE id = ?', String(b.title ?? t.title).trim().slice(0, 120) || t.title,
      b.rule_id === undefined ? t.rule_id : (b.rule_id || null), b.shared === undefined ? t.shared : (b.shared ? 1 : 0), t.id);
    res.json({ ok: true });
  });
  app.delete('/api/entretiens/modeles/:id', auth, role('admin', 'manager'), (req, res) => {
    const t = q.get('SELECT * FROM interview_templates WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!t) throw new HttpError(404, 'Modèle introuvable');
    fs.rmSync(vaultPath(t.storage_key), { force: true });
    q.run('DELETE FROM interview_templates WHERE id = ?', t.id);
    audit(req, 'entretiens.modele_retrait', { id: t.id });
    res.json({ ok: true });
  });

  function storeDocument(req, employeeId, kind, period, title, buf, { notify = true } = {}) {
    const key = `${req.user.company_id}/${token()}.bin`;
    fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
    fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
    const r = q.run(`INSERT INTO documents (company_id, employee_id, kind, period, title, storage_key, size_bytes, sha256, uploaded_by)
      VALUES (?,?,?,?,?,?,?,?,?)`, req.user.company_id, employeeId, kind, period, title, key, buf.length, sha256(buf), req.user.id);
    // Document déposé par le service RH : le salarié est prévenu (pas pour ses propres dépôts)
    if (notify && req.user.employee_id !== employeeId) push.toEmployee(employeeId, { title: 'Nouveau document dans votre coffre-fort', body: String(title).slice(0, 120), url: '/#/coffre', tag: 'coffre' });
    return Number(r.lastInsertRowid);
  }
  const sv = suivi.register(app, { q, db, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument });
  sortie.register(app, { q, db, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument });
  compta.register(app, { q, auth, role, audit, bad, HttpError, isPeriod });
  const mutuelleHooks = [];
  const mdl = modeles.register(app, { q, db, auth, role, audit, bad, HttpError, clock, storeDocument, vaultPath });
  const ent = entretiens.register(app, { q, db, auth, role, audit, bad, HttpError, clock });
  const entHooks = {}; // l'import (enregistré plus bas) y ajoute la vérification des documents personnels
  docEntreprise.register(app, { q, db, auth, role, audit, bad, HttpError, vaultPath, encryptBuffer, decryptBuffer, token, express, hooks: entHooks });
  fichiersDoubles.register(app, { q, auth, role, audit, vaultPath, decryptBuffer });
  demandes.register(app, { q, auth, bad });
  banque.register(app, { q, db, auth, role, audit, bad, HttpError, encrypt, decrypt, normalizeIban, isValidIban, isValidBic, maskIban, storeDocument, push, mail, adminEmails, ibanChanged, verifyPassword, vaultPath });
  prepa.register(app, { q, db, auth, role, audit, bad, HttpError, clock, storeDocument, push, insertRecord: sv.insertRecord });
  recrutement.register(app, { q, db, auth, role, audit, bad, HttpError, clock, push, mail, vaultPath });
  formation.register(app, { q, db, auth, role, audit, bad, HttpError, clock, insertRecord: sv.insertRecord, trainings: sv.TRAININGS });
  const fz = fournisseur.register(app, { q, db, auth, role, audit, bad, HttpError, clock });
  const obl = obligations.register(app, { q, db, auth, role, audit, bad, clock, interviews: ent, push, noTimer: Boolean(opts.noTimers) });
  app.locals.cseNotices = obl.cseNotices; // tests
  sec.register(app, { auth, role, audit, bad, HttpError });
  const fr8 = frais.register(app, { q, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument, push, readDocument: (d) => {
    const bytes = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
    if (sha256(bytes) !== d.sha256) throw new HttpError(500, 'Intégrité du document compromise');
    return { bytes, ...fileType(bytes) };
  } });
  const arr = arrets.register(app, { q, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument, push });
  dsnRoutes.register(app, { q, auth, role, audit, bad, HttpError, clock, isPeriod, ownEmployee });
  agenda.register(app, { q, auth, audit, bad, HttpError, clock });
  discussions.register(app, { q, auth, audit, bad, HttpError, clock, push });
  push.register(app, { auth, bad });
  registre.register(app, { q, auth, role, audit, bad, HttpError, clock, ownEmployee });
  const vs = varsuivi.register(app, { q, db, auth, role, audit, bad, HttpError, ownEmployee, clock, variablesFor, vaultPath });
  materiel.register(app, { q, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument, signHooks });
  profil.register(app, { q, auth, role, audit, bad, HttpError, ownEmployee, checkManager, vaultPath });
  contrats.register(app, { q, auth, role, audit, bad, HttpError, clock, storeDocument, signHooks, authHooks, mutuelleHooks, sendTemplate: mdl.sendTo, mail });
  affichage.register(app, { q, auth, role, audit, bad, HttpError, clock, vaultPath });
  mutuelle.register(app, { q, auth, role, audit, bad, HttpError, clock, storeDocument, vaultPath, mutuelleHooks });
  chat.register(app, { q, auth, audit, bad, HttpError, clock, anthropic: opts.anthropic });
  groupe.register(app, { q, db, auth, role, audit, bad, HttpError, clock, assertCanGrantAdmin, mail, token, sha256 });
  importer.register(app, { q, db, auth, role, audit, bad, HttpError, ownEmployee, storeDocument, insertRecord: sv.insertRecord, tools: sv.tools, clock, vaultPath, anthropic: opts.anthropic, push, noTimer: Boolean(opts.noTimers), entHooks });
  const dp = dpae.register(app, { q, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument });
  mailRoutes.register(app, { q, auth, role, audit, bad, clock, mail, dpaeMissing: dp.missing, noTimer: Boolean(opts.noTimers) });
  // RGPD : registre des traitements (Excel pré-rempli) et durées de conservation appliquées automatiquement
  rgpdRoutes.register(app, { q, db, auth, role, audit, bad, HttpError, push, noTimer: Boolean(opts.noTimers), readDocument: (d) => {
    const bytes = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
    return { bytes, ext: (d.mime && MIME_EXT[d.mime]) || fileType(bytes).ext };
  } });
  doublons.register(app, { q, db, auth, role, audit, bad, HttpError });
  inscriptionApi = inscription.register(app, { q, db, auth, role, audit, bad, HttpError, encrypt, decrypt, hashPassword, token, sha256, mail });
  apprendre.register(app, { q, db, auth, role, audit, bad, HttpError });
  indicateurs.register(app, { q, auth, role, clock });
  bienetre.register(app, { q, db, auth, role, audit, bad, HttpError, clock });
  impact.register(app, { q, auth, role, clock });
  const google = googleTasks.register(app, { q, auth, audit, bad, HttpError, fetchImpl, noTimer: Boolean(opts.noTimers) });
  const tch = taches.register(app, { q, db, auth, role, bad, HttpError, clock, encrypt, decrypt, ownEmployee, google });
  const ccn = veilleccn.register(app, { q, auth, role, audit, bad, clock, fetchImpl });
  actualites.register(app, { q, role, bad, audit, auth, clock, fetchImpl, ccn, keyParameters: require('./lib/payroll').keyParameters });
  qualiopiRoutes.register(app, { q, db, auth, role, audit, bad, HttpError, clock, synthese: sv.qualiopi, ccnState: ccn.stateFor, vaultPath });
  paie.register(app, { q, db, auth, role, audit, bad, HttpError, ownEmployee, clock, fetchImpl, isPeriod, variablesFor, storeDocument, ccnAlerts: ccn.alertsFor });

  etablissements.register(app, { q, auth, role, audit, bad, HttpError, fetchImpl });
  const fld = field.register(app, { q, auth, role, audit, bad, HttpError, ownEmployee, clock, fetchImpl });
  const att = attendance.register(app, { q, db, auth, role, audit, bad, HttpError, ownEmployee, canSeeEmployee, punchesBetween, breaksBetween, capsBetween, clock, isDate, isPeriod, push, noTimer: Boolean(opts.noTimers) });

  // ---------- Alertes RH ----------
  app.get('/api/alerts', auth, role('admin', 'manager'), (req, res) => {
    att.syncAccruals(req.user.company_id); // acquisition automatique des CP de la dernière période close
    const today = R.localDate(clock());
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const alerts = [];
    const push = (level, title, detail, employee_id) => alerts.push({ level, title, detail, employee_id });
    const myDue = tch.dueCount(c.id, req.user.id); // liste personnelle : seulement les tâches du compte connecté, sans leur contenu
    if (myDue) push('medium', `Mes tâches : ${myDue} à faire aujourd'hui ou en retard`, 'Pilotage › Mes tâches');
    if (c.cyclone_level !== 'none') push('high', `Alerte cyclonique : ${c.cyclone_level}`, 'Organisation du travail à adapter ; badgeage suspendu en alerte rouge.');
    const emps = q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0', c.id);
    const sites = q.all('SELECT id FROM sites WHERE company_id = ?', c.id);
    // Seuil de 11 proche ou franchi sans effectif officiel saisi : le taux de CFP (0,55 % ou 1 %) repose sur une estimation
    if (req.user.role === 'admin' && !Object.keys((() => { try { return JSON.parse(c.effectifs || '{}'); } catch { return {}; } })()).length
      && emps.filter((e) => !['APPRENTISSAGE', 'STAGE'].includes(e.contract_type)).length >= 8) {
      push('low', 'Effectif officiel à saisir', "Le taux de formation professionnelle (0,55 % ou 1 %) et d'autres cotisations dépendent de l'effectif des années passées (loi PACTE). Saisissez les effectifs communiqués par l'Urssaf dans Paramètres › Effectif et seuils.");
    }
    const otherPunches = q.all(`SELECT DISTINCT e.first_name, e.last_name FROM punches p JOIN employees e ON e.id = p.employee_id
      WHERE p.company_id = ? AND p.other_site = 1 AND p.ts >= ?`, c.id, new Date(Date.now() - 7 * 86400000).toISOString());
    if (otherPunches.length) push('medium', 'Badgeages sur un autre site que le site de rattachement (7 derniers jours)', otherPunches.map((x) => `${x.first_name} ${x.last_name}`).join(', '));
    const toReturn = q.all(`SELECT e.first_name, e.last_name, COUNT(*) AS n FROM employee_records r JOIN employees e ON e.id = r.employee_id
      WHERE r.company_id = ? AND r.kind = 'equipment' AND (r.status IS NULL OR r.status IN ('remis','a_restituer'))
        AND (e.active = 0 OR (COALESCE(e.exit_date, e.end_date) IS NOT NULL AND COALESCE(e.exit_date, e.end_date) <= ?)) GROUP BY e.id`, c.id, R.addDays(today, 30));
    if (toReturn.length) push('medium', 'Matériel à récupérer (départ passé ou dans les 30 jours)', toReturn.map((x) => `${x.first_name} ${x.last_name} (${x.n})`).join(', '));
    const informed = q.get('SELECT COUNT(*) AS n FROM shifts WHERE company_id = ? AND informed = 1 AND seen_at IS NULL', c.id).n;
    if (informed) push('low', `${informed} créneau(x) ajouté(s) par des salariés (pour information)`, 'Équipe › Prévu / réalisé');
    const noDpae = dp.missing(c.id);
    if (noDpae.length) push(noDpae.some((x) => x.start_date <= today) ? 'high' : 'medium', 'DPAE à faire avant l\'embauche', `${noDpae.map((x) => `${x.first_name} ${x.last_name} (embauche le ${x.start_date.split('-').reverse().join('/')})`).join(', ')} · fiche du salarié › DPAE`);
    const cut = vs.cutoffAlert(c);
    if (cut) push('high', cut, 'Paie › Préparation de la paie');
    const calO = obl.calendarOf(c.id);
    // CSE : prévenir dès que l'effectif atteint 11, avec le nombre de mois restant avant l'obligation
    const cseT = calO.cse;
    if (cseT && !cseT.reached && cseT.streak > 0) push(cseT.missing <= 3 ? 'medium' : 'low', `Effectif de 11 salariés atteint depuis ${cseT.streak} mois`, `Si l'effectif reste à 11 ou plus encore ${cseT.missing} mois, les élections du CSE deviendront obligatoires — RH › Obligations`);
    for (const o of calO.items.filter((x) => x.status === 'a_faire')) {
      push(o.key === 'entretiens' ? 'medium' : 'high', `Obligation : ${o.title}`, o.key === 'entretiens' ? `${o.detail.overdue.length} entretien(s) professionnel(s) en retard` : o.key === 'cse' && o.threshold && !o.last ? `effectif de 11 salariés atteint pendant 12 mois consécutifs (depuis ${o.threshold.since.split('-').reverse().join('/')}) : organiser les élections ou établir un procès-verbal de carence — RH › Obligations` : (o.last ? `dernière fois le ${fr(o.last)}, à renouveler` : 'à réaliser') + ' — RH › Obligations');
    }
    const pendingFrais = fr8.pendingCount(c.id);
    if (pendingFrais) push('medium', `${pendingFrais} note(s) de frais à valider`, 'RH › Notes de frais');
    const pendingArrets = arr.pendingCount(c.id);
    if (pendingArrets) push('high', `${pendingArrets} arrêt(s) de travail déclaré(s) par des salariés à valider`, 'RH › Arrêts de travail');
    for (const t of arr.lateTasks(c)) push('high', `Arrêt de travail : démarche en retard`, `${t.name} — ${t.text}`, t.employee_id);
    const pendingPosts = q.get("SELECT COUNT(*) AS n FROM posts WHERE company_id = ? AND status = 'pending'", c.id).n;
    if (pendingPosts) push('medium', `${pendingPosts} annonce(s) de salarié à valider`, 'Communauté › Annonces');
    if (!sites.length) push('medium', 'Aucun site paramétré', 'Ajoutez vos sites pour activer le contrôle de zone au badgeage.');
    for (const e of emps) {
      const name = `${e.first_name} ${e.last_name}`;
      if (e.end_date) {
        const left = daysBetween(today, e.end_date);
        if (left >= 0 && left <= 45) push(left <= 15 ? 'high' : 'medium', `Fin de contrat (${e.contract_type}) dans ${left} j`, `${name} — le ${fr(e.end_date)}`, e.id);
      }
      if (e.contract_type === 'CDD' && !e.cdd_reason) push('medium', 'CDD sans motif renseigné', name, e.id);
      const medDoc = !e.medical_visit_date && q.get("SELECT 1 FROM documents WHERE employee_id = ? AND kind = 'medecine'", e.id);
      if (medDoc) push('low', 'Date de visite médicale à compléter', `${name} — l'attestation est dans le coffre-fort`, e.id);
      else if (!e.medical_visit_date && !isIntern(e) && !q.get("SELECT 1 FROM employee_records WHERE employee_id = ? AND kind = 'checklist' AND category = 'medecine' AND status IN ('ok', 'non_concerne')", e.id)) {
        const months = e.contract_type === 'APPRENTISSAGE' ? 2 : 3;
        const deadline = addMonths(e.start_date, months);
        const left = daysBetween(today, deadline);
        if (left <= 30) push(left < 0 ? 'high' : 'medium',
          left < 0 ? 'Visite médicale en retard' : `Visite médicale à faire sous ${left} j`,
          `${name} — échéance ${fr(deadline)} (${months} mois après l'entrée)`, e.id);
      }
      if (e.mutuelle === 'a_traiter' && !isIntern(e)) push('medium', 'Mutuelle : adhésion ou dispense à traiter', name, e.id);
      if (e.mutuelle === 'dispense' && !e.mutuelle_proof) push('medium', 'Dispense de mutuelle sans justificatif', name, e.id);
      if (!e.iban_enc && !isIntern(e)) push('low', 'IBAN manquant (virement impossible)', name, e.id);
      const pend = q.get(`SELECT COUNT(*) AS n FROM documents WHERE employee_id = ? AND action IS NOT NULL
        AND action_done_at IS NULL AND uploaded_at < datetime('now', '-7 days')`, e.id).n;
      if (pend) push('medium', `${pend} document(s) en attente de signature ou d'accusé de réception depuis plus de 7 jours`, name, e.id);
      if (e.ebulletin_optout) push('info', 'Bulletin de paie à remettre en papier', `${name} a choisi le papier`, e.id);
      else if (!e.ebulletin_info_at && q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id)) {
        push('low', 'Pas encore informé(e) du bulletin électronique', `${name} — l'information s'affichera à sa prochaine connexion`, e.id);
      }
      if (c.overtime_quota_hours) {
        const y = today.slice(0, 4);
        const ot = weeklySummary(punchesBetween(e.id, `${y}-01-01`, today), e.weekly_hours, { tier1Hours: c.ot_tier1_hours, breakByDate: breaksBetween(e.id, `${y}-01-01`, today), capByDate: capsBetween(e.id, `${y}-01-01`, today) })
          .weeks.filter((w) => w.weekEnd.startsWith(y)).reduce((s, w) => s + w.overtime25 + w.overtime50, 0);
        if (ot > c.overtime_quota_hours) push('high', `Contingent d'heures sup dépassé : ${Math.round(ot)} h / ${c.overtime_quota_hours} h`, `${name} — au-delà : accord écrit du salarié et contrepartie obligatoire en repos`, e.id);
        else if (ot >= c.overtime_quota_hours * 0.85) push('medium', `Contingent d'heures sup bientôt atteint : ${Math.round(ot)} h / ${c.overtime_quota_hours} h`, name, e.id);
      }
      if (forEmployee(c, e).overtime_mode === 'rcc' && c.rcc_equivalence === 'annualise') {
        // Annualisation : au-delà de 1 607 h par an (au prorata du contrat), les heures sont des heures sup à payer majorées
        const y = today.slice(0, 4), cap = Math.round(1607 * (e.weekly_hours || 35) / 35);
        const worked = weeklySummary(punchesBetween(e.id, `${y}-01-01`, today), e.weekly_hours, { breakByDate: breaksBetween(e.id, `${y}-01-01`, today), capByDate: capsBetween(e.id, `${y}-01-01`, today) })
          .weeks.filter((w) => w.weekEnd.startsWith(y)).reduce((s, w) => s + w.hours, 0);
        if (worked > cap) push('high', `Seuil annuel dépassé : ${Math.round(worked)} h / ${cap} h`, `${name} — les heures au-delà sont des heures supplémentaires à payer avec majoration`, e.id);
        else if (worked > cap * 0.92) push('medium', `Seuil annuel bientôt atteint : ${Math.round(worked)} h / ${cap} h`, name, e.id);
      } else if (forEmployee(c, e).overtime_mode === 'rcc' && c.rcc_max_hours_year) {
        const b = att.rccBalance(e, c);
        if (b.converted_year_hours >= c.rcc_max_hours_year) push('medium', `Plafond de ${c.rcc_max_hours_year} h converties en repos atteint`, `${name} — les heures sup suivantes de l'année seront payées`, e.id);
      }
      const lates = q.get("SELECT COUNT(*) AS n FROM time_requests WHERE employee_id = ? AND kind = 'LATE' AND substr(date,1,7) = ?", e.id, today.slice(0, 7)).n;
      if (lates >= c.late_warning_threshold) push('high', `${lates} retards ce mois-ci`, `${name} — seuil de mise en garde : ${c.late_warning_threshold}`, e.id);
      const unjust = q.get("SELECT COUNT(*) AS n FROM time_requests WHERE employee_id = ? AND status = 'to_justify' AND date < ?", e.id, today).n;
      if (unjust) push('medium', `${unjust} retard(s) ou dépassement(s) non justifié(s)`, `${name} — pointage non validé tant que ce n'est pas justifié`, e.id);
      const recent = punchesBetween(e.id, R.addDays(today, -14), R.addDays(today, -1));
      const an = pairPunches(recent).anomalies.length;
      if (an) push('medium', `${an} anomalie(s) de badgeage sur 14 jours`, name, e.id);
    }
    const sst = emps.filter((e) => e.sst_trained).length;
    if (emps.length >= 20 && sst === 0) push('medium', 'Aucun sauveteur secouriste du travail (SST) renseigné', 'Vérifiez la couverture SST par site.');
    const pending = q.get("SELECT COUNT(*) AS n FROM leave_requests WHERE company_id = ? AND status = 'pending'", c.id).n;
    if (pending) push('low', `${pending} demande(s) de congé en attente`, 'À valider ou refuser.');
    const treq = q.get("SELECT COUNT(*) AS n FROM time_requests WHERE company_id = ? AND status = 'pending'", c.id).n;
    if (treq) push('medium', `${treq} demande(s) de pointage en attente`, 'Arrivée anticipée, fin plus tardive ou retard justifié : voir « Prévu / réalisé ».');
    for (let i = 0; i <= 14; i++) {
      const d = R.addDays(today, i), h = R.holidays(Number(d.slice(0, 4)))[d];
      if (h) push('info', `Jour férié le ${fr(d)}`, h);
    }
    const order = { high: 0, medium: 1, low: 2, info: 3 };
    res.json(alerts.sort((a, b) => order[a.level] - order[b.level]));
  });

  app.get('/api/holidays/:year', (req, res) => res.json(R.holidays(Number(req.params.year))));

  // ---------- Fichiers statiques et erreurs ----------
  // Police de l'interface, servie par ZotRH lui-même (aucun appel à un service tiers)
  // Afficheur PDF dans le navigateur (aperçus lisibles partout, y compris sur téléphone)
  app.use('/vendor/pdfjs', express.static(path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'legacy', 'build'), { maxAge: '30d' }));
  app.use('/fonts', express.static(path.join(__dirname, '..', 'node_modules', '@fontsource-variable', 'plus-jakarta-sans', 'files'), { maxAge: '30d', immutable: true }));
  // Service worker (application installable) : sa version suit le contenu de l'application,
  // une mise à jour du serveur est donc reçue automatiquement par les téléphones et ordinateurs.
  const pub = (f) => path.join(__dirname, '..', 'public', f);
  const swVersion = (() => { try { return sha256(Buffer.concat(['app.js', 'style.css', 'index.html', 'manifest.webmanifest'].map((f) => fs.readFileSync(pub(f))))).slice(0, 12); } catch { return String(Date.now()); } })();
  const swBody = fs.readFileSync(path.join(__dirname, 'sw-template.js'), 'utf8').replace('__VERSION__', swVersion);
  app.get('/sw.js', (req, res) => res.set('Content-Type', 'application/javascript; charset=utf-8').set('Cache-Control', 'no-cache').set('Service-Worker-Allowed', '/').send(swBody));
  app.get('/api/version', (req, res) => res.json({ version: swVersion }));
  // Partie commerciale (page Tarifs, Espace fournisseur, Mon abonnement) : masquée tant que ZotRH n'est pas vendu
  app.get(['/tarifs.html', '/tarifs.js'], (req, res, next) => (commerce() ? next() : res.redirect('/')));
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', setHeaders: (res, file) => { if (/\.(html|js|css|webmanifest)$/.test(file)) res.set('Cache-Control', 'no-cache'); } }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Ressource inconnue' }));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Erreur interne' : err.message, ...(err.code ? { code: err.code, ...err.extra } : {}) });
  });
  app.locals.timeReminders = att.reminders; // rappels de badgeage (tests)
  return app;
}

/**
 * Date à partir de laquelle le bulletin peut être remis électroniquement : immédiatement si le salarié
 * a été informé à son embauche (dans les 7 jours), sinon un mois après l'information (art. D3243-7).
 */
function ebulletinReadyFrom(e) {
  if (!e.ebulletin_info_at) return null;
  const info = e.ebulletin_info_at.slice(0, 10);
  return daysBetween(e.start_date, info) <= 7 ? info : addMonths(info, 1);
}

function daysBetween(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
function addMonths(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}
const fr = (d) => d.split('-').reverse().join('/');

module.exports = { createApp };
