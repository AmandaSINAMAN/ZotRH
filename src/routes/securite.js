'use strict';
// Double authentification (application d'authentification) : activation, connexion en deux étapes,
// codes de secours, obligation pour les administrateurs d'une entreprise.

const crypto = require('node:crypto');
const QRCode = require('qrcode');
const TOTP = require('../lib/totp');
const { encrypt, decrypt, sha256, verifyPassword, token } = require('../lib/secret');

const TICKET_MIN = 5;

function create({ q, clock }) {
  const tickets = new Map(); // connexion en attente du code : jeton → { userId, exp, tries }
  const now = () => (clock ? clock().getTime() : Date.now());

  /** Première étape réussie (mot de passe) : jeton à présenter avec le code. */
  function challenge(userId) {
    for (const [k, v] of tickets) if (v.exp < now()) tickets.delete(k);
    const t = token();
    tickets.set(t, { userId, exp: now() + TICKET_MIN * 60000, tries: 0 });
    return t;
  }

  /** Vérifie un code de l'application ou un code de secours (consommé). */
  function checkCode(u, code) {
    const c = String(code || '').trim().toUpperCase();
    if (/^\d{3}\s?\d{3}$/.test(c)) {
      const step = TOTP.verify(decrypt(u.totp_secret_enc), c.replace(/\s/g, ''), now(), u.totp_last_step);
      if (step == null) return false;
      q.run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, u.id);
      return true;
    }
    let list = []; try { list = JSON.parse(u.totp_recovery || '[]'); } catch { list = []; }
    const h = sha256(Buffer.from(c.replace(/[^A-Z0-9]/g, '')));
    if (!list.includes(h)) return false;
    q.run('UPDATE users SET totp_recovery = ? WHERE id = ?', JSON.stringify(list.filter((x) => x !== h)), u.id);
    return 'recovery';
  }

  /** Deuxième étape : renvoie l'utilisateur si le code est bon. */
  function complete(ticket, code) {
    const t = tickets.get(String(ticket || ''));
    if (!t || t.exp < now()) { tickets.delete(ticket); return { error: 'Connexion expirée : saisissez à nouveau votre mot de passe' }; }
    const u = q.get('SELECT * FROM users WHERE id = ?', t.userId);
    const ok = u && u.totp_enabled && checkCode(u, code);
    if (!ok) {
      t.tries += 1;
      if (t.tries >= 5) { tickets.delete(ticket); return { error: 'Trop de codes erronés : reconnectez-vous' }; }
      return { error: 'Code incorrect' };
    }
    tickets.delete(ticket);
    return { user: u, recovery: ok === 'recovery' };
  }

  /** Administrateur d'une entreprise qui exige la double authentification, sans l'avoir activée. */
  function mustSetup(user) {
    if (user.totp_enabled) return false;
    if (![user.role, user.real_role].includes('admin')) return false;
    const c = q.get('SELECT require_2fa FROM companies WHERE id = ?', user.company_id);
    return Boolean(c && c.require_2fa);
  }

  function register(app, { auth, role, audit, bad, HttpError }) {
    app.get('/api/2fa', auth, (req, res) => {
      const u = q.get('SELECT totp_enabled, totp_recovery FROM users WHERE id = ?', req.user.id);
      let n = 0; try { n = JSON.parse(u.totp_recovery || '[]').length; } catch { n = 0; }
      const c = q.get('SELECT require_2fa FROM companies WHERE id = ?', req.user.company_id);
      res.json({ enabled: Boolean(u.totp_enabled), recovery_left: n, required: Boolean(c.require_2fa) && [req.user.role, req.user.real_role].includes('admin') });
    });

    app.post('/api/2fa/setup', auth, async (req, res, next) => {
      try {
        const u = q.get('SELECT * FROM users WHERE id = ?', req.user.id);
        if (u.totp_enabled) throw bad('La double authentification est déjà active');
        const secret = TOTP.newSecret();
        q.run('UPDATE users SET totp_secret_enc = ? WHERE id = ?', encrypt(secret), u.id);
        const uri = TOTP.uri(secret, u.email);
        res.json({ secret: secret.replace(/(.{4})/g, '$1 ').trim(), uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
      } catch (err) { next(err); }
    });

    app.post('/api/2fa/enable', auth, (req, res) => {
      const u = q.get('SELECT * FROM users WHERE id = ?', req.user.id);
      if (u.totp_enabled) throw bad('La double authentification est déjà active');
      if (!u.totp_secret_enc) throw bad("Commencez par scanner le code avec l'application");
      const step = TOTP.verify(decrypt(u.totp_secret_enc), String((req.body || {}).code || '').replace(/\s/g, ''), now());
      if (step == null) throw bad("Code incorrect : vérifiez l'heure de votre téléphone et saisissez le code affiché");
      const codes = TOTP.recoveryCodes();
      q.run('UPDATE users SET totp_enabled = 1, totp_last_step = ?, totp_recovery = ? WHERE id = ?', step,
        JSON.stringify(codes.map((c) => sha256(Buffer.from(c.replace(/[^A-Z0-9]/g, ''))))), u.id);
      audit(req, '2fa.enable', {});
      res.json({ ok: true, recovery_codes: codes });
    });

    app.post('/api/2fa/recovery', auth, (req, res) => {
      const u = q.get('SELECT * FROM users WHERE id = ?', req.user.id);
      if (!u.totp_enabled) throw bad('Double authentification non active');
      if (checkCode(u, (req.body || {}).code) !== true) throw bad("Code de l'application incorrect");
      const codes = TOTP.recoveryCodes();
      q.run('UPDATE users SET totp_recovery = ? WHERE id = ?', JSON.stringify(codes.map((c) => sha256(Buffer.from(c.replace(/[^A-Z0-9]/g, ''))))), u.id);
      audit(req, '2fa.recovery', {});
      res.json({ recovery_codes: codes });
    });

    app.post('/api/2fa/disable', auth, (req, res) => {
      const u = q.get('SELECT * FROM users WHERE id = ?', req.user.id);
      if (!u.totp_enabled) throw bad('Double authentification non active');
      if (!verifyPassword(String((req.body || {}).password || ''), u.password_hash)) throw bad('Mot de passe incorrect');
      const required = q.all("SELECT c.name FROM memberships m JOIN companies c ON c.id = m.company_id WHERE m.user_id = ? AND m.role = 'admin' AND c.require_2fa = 1", u.id);
      const home = q.get('SELECT require_2fa FROM companies WHERE id = ?', u.company_id);
      if (required.length || (u.role === 'admin' && home?.require_2fa)) throw bad('La double authentification est obligatoire pour les administrateurs de votre entreprise');
      q.run('UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_recovery = NULL, totp_last_step = NULL WHERE id = ?', u.id);
      audit(req, '2fa.disable', {});
      res.json({ ok: true });
    });

    /** Rendre la double authentification obligatoire pour tous les administrateurs de l'entreprise. */
    app.put('/api/2fa/policy', auth, role('admin'), (req, res) => {
      const on = Boolean((req.body || {}).required);
      const me = q.get('SELECT totp_enabled FROM users WHERE id = ?', req.user.id);
      if (on && !me.totp_enabled) throw bad("Activez d'abord la double authentification sur votre propre compte");
      q.run('UPDATE companies SET require_2fa = ? WHERE id = ?', on ? 1 : 0, req.user.company_id);
      audit(req, '2fa.policy', { required: on });
      const admins = q.all("SELECT u.email, u.totp_enabled FROM users u WHERE u.company_id = ? AND u.role = 'admin'", req.user.company_id);
      res.json({ required: on, admins_without: admins.filter((a) => !a.totp_enabled).length });
    });
  }

  return { challenge, complete, mustSetup, register, _tickets: tickets, _crypto: crypto };
}

module.exports = { create };
