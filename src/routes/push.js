'use strict';
// Notifications sur téléphone et ordinateur (Web Push, standard ouvert et gratuit) : l'application installée
// reçoit une alerte même fermée. Les clés du serveur (VAPID) sont créées une fois et conservées chiffrées.
// Le contenu d'une notification reste sobre : jamais de montant, de motif médical ou de donnée sensible.

const webpush = require('web-push');
const { encrypt, decrypt } = require('../lib/secret');

function create({ q, sender, also }) {
  let keys = null;
  function vapid() {
    if (keys) return keys;
    const row = q.get("SELECT value FROM app_settings WHERE key = 'vapid'");
    if (row) keys = JSON.parse(decrypt(row.value));
    else {
      keys = webpush.generateVAPIDKeys();
      q.run("INSERT INTO app_settings (key, value) VALUES ('vapid', ?)", encrypt(JSON.stringify(keys)));
    }
    return keys;
  }
  const send = sender || ((sub, payload) => {
    const k = vapid();
    return webpush.sendNotification(sub, payload, {
      vapidDetails: { subject: process.env.PUBLIC_URL || 'https://app.zotrh.com', publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 24 * 3600,
    });
  });

  /** Envoie une notification à des comptes (tous leurs appareils). Sans effet si aucun appareil n'est abonné. */
  function toUsers(userIds, n) {
    const ids = [...new Set((userIds || []).filter(Boolean))];
    if (!ids.length) return Promise.resolve(0);
    if (also) { try { also(ids, n); } catch { /* e-mail facultatif */ } } // e-mail en complément (catégories choisies)
    const subs = q.all(`SELECT * FROM push_subscriptions WHERE user_id IN (${ids.map(() => '?').join(',')})`, ...ids);
    const payload = JSON.stringify({ title: String(n.title || 'ZotRH').slice(0, 80), body: String(n.body || '').slice(0, 180), url: n.url || '/', tag: n.tag || undefined });
    return Promise.all(subs.map(async (s) => {
      try {
        await send({ endpoint: s.endpoint, keys: JSON.parse(s.keys) }, payload);
        q.run("UPDATE push_subscriptions SET last_ok_at = datetime('now') WHERE id = ?", s.id);
        return 1;
      } catch (err) {
        // Abonnement expiré ou retiré par l'appareil : on l'oublie
        if (err && [404, 410].includes(err.statusCode)) q.run('DELETE FROM push_subscriptions WHERE id = ?', s.id);
        return 0;
      }
    })).then((r) => r.reduce((a, b) => a + b, 0)).catch(() => 0);
  }
  const usersOfEmployee = (employeeId) => q.all('SELECT id FROM users WHERE employee_id = ?', employeeId).map((u) => u.id)
    .concat(q.all('SELECT user_id AS id FROM memberships WHERE employee_id = ?', employeeId).map((u) => u.id));
  const admins = (companyId) => q.all("SELECT id FROM users WHERE company_id = ? AND role = 'admin'", companyId).map((u) => u.id)
    .concat(q.all("SELECT user_id AS id FROM memberships WHERE company_id = ? AND role = 'admin'", companyId).map((u) => u.id));
  /** Salarié concerné. */
  const toEmployee = (employeeId, n) => toUsers(usersOfEmployee(employeeId), n);
  /** Service RH de l'entreprise, et responsable du salarié le cas échéant. */
  function toRh(companyId, employeeId, n) {
    const e = employeeId && q.get('SELECT manager_id FROM employees WHERE id = ?', employeeId);
    const mgr = e && e.manager_id ? usersOfEmployee(e.manager_id) : [];
    const self = employeeId ? usersOfEmployee(employeeId) : [];
    return toUsers([...admins(companyId), ...mgr].filter((id) => !self.includes(id)), n);
  }

  function register(app, { auth, bad }) {
    app.get('/api/push/key', auth, (req, res) => res.json({ publicKey: vapid().publicKey }));
    app.post('/api/push/subscribe', auth, (req, res) => {
      const s = (req.body || {}).subscription || {};
      if (typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || s.endpoint.length > 1000) throw bad('Abonnement invalide');
      if (!s.keys || typeof s.keys.p256dh !== 'string' || typeof s.keys.auth !== 'string') throw bad('Abonnement invalide');
      const device = String((req.body || {}).device || req.get('user-agent') || '').slice(0, 120);
      q.run(`INSERT INTO push_subscriptions (user_id, endpoint, keys, device) VALUES (?,?,?,?)
        ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys = excluded.keys, device = excluded.device`, req.user.id, s.endpoint, JSON.stringify({ p256dh: s.keys.p256dh, auth: s.keys.auth }), device);
      res.status(201).json({ ok: true });
    });
    app.post('/api/push/unsubscribe', auth, (req, res) => {
      q.run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', String((req.body || {}).endpoint || ''), req.user.id);
      res.json({ ok: true });
    });
    app.get('/api/push/status', auth, (req, res) => res.json({ devices: q.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', req.user.id).n }));
    app.post('/api/push/test', auth, async (req, res, next) => {
      try { res.json({ sent: await toUsers([req.user.id], { title: 'ZotRH', body: 'Les notifications fonctionnent sur cet appareil.', url: '/', tag: 'test' }) }); } catch (err) { next(err); }
    });
  }

  return { register, toUsers, toEmployee, toRh, vapid };
}

module.exports = { create };
