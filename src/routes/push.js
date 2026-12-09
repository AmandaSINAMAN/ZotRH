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
  const subject = () => { const u = String(process.env.PUBLIC_URL || '').trim().replace(/\/+$/, ''); return /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(:\d+)?$/i.test(u) && !/localhost/i.test(u) ? u : 'https://app.zotrh.com'; };
  /** Explication d'un refus du service de notifications (Apple, Google, Mozilla, Microsoft), en clair. */
  function explain(err) {
    const code = err?.statusCode, body = String(err?.body || err?.message || '').slice(0, 200);
    if ([404, 410].includes(code)) return { code, message: 'Abonnement expiré (application réinstallée ou notifications retirées)', hint: 'Sur cet appareil, touchez « Réinitialiser les notifications sur cet appareil ».' };
    if (code === 403 || /BadJwtToken|VapidPkHashMismatch|InvalidJwt/i.test(body)) return { code, message: `Refusé par le service de notifications (${body || code})`, hint: 'Réinitialisez les notifications sur cet appareil. Si cela persiste, vérifiez PUBLIC_URL (https://app.zotrh.com) dans la configuration du serveur.' };
    if (code === 413) return { code, message: 'Notification trop longue', hint: '' };
    if (code === 429) return { code, message: 'Trop de notifications envoyées, réessayez dans quelques minutes', hint: '' };
    if (/ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|timeout/i.test(`${err?.code || ''} ${body}`)) return { code: err?.code || 'réseau', message: 'Le serveur ne parvient pas à joindre le service de notifications', hint: 'Vérifiez que le serveur peut sortir vers Internet en HTTPS (port 443).' };
    return { code: code || 'erreur', message: body || 'Erreur inconnue', hint: '' };
  }
  const send = sender || ((sub, payload) => {
    const k = vapid();
    return webpush.sendNotification(sub, payload, {
      // Apple exige un « sujet » https:// (ou mailto:) valide ; urgence haute : livrée tout de suite même téléphone en veille (Android)
      vapidDetails: { subject: subject(), publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 24 * 3600, urgency: 'high', timeout: 10000,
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
        else console.error(`[push] envoi refusé : ${explain(err).code} ${explain(err).message}`);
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
    app.get('/api/push/status', auth, (req, res) => {
      const list = q.all('SELECT endpoint, device, last_ok_at FROM push_subscriptions WHERE user_id = ? ORDER BY id', req.user.id);
      const ep = String(req.query.endpoint || '');
      res.json({ devices: list.length, this_device: ep ? list.some((x) => x.endpoint === ep) : null,
        list: list.map((x) => ({ device: x.device, last_ok_at: x.last_ok_at, service: (() => { try { return new URL(x.endpoint).hostname; } catch { return ''; } })(), this_device: x.endpoint === ep })) });
    });
    app.post('/api/push/test', auth, async (req, res, next) => {
      // Essai détaillé, appareil par appareil : la raison d'un échec est affichée (au lieu d'un simple « 0 envoyé »)
      try {
        const subs = q.all('SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY id', req.user.id);
        const ep = String(req.body?.endpoint || '');
        const payload = JSON.stringify({ title: 'ZotRH', body: 'Les notifications fonctionnent sur cet appareil.', url: '/', tag: `test-${Date.now()}` });
        const results = await Promise.all(subs.map(async (sb) => {
          const base = { device: sb.device, this_device: sb.endpoint === ep, service: (() => { try { return new URL(sb.endpoint).hostname; } catch { return ''; } })() };
          try {
            await send({ endpoint: sb.endpoint, keys: JSON.parse(sb.keys) }, payload);
            q.run("UPDATE push_subscriptions SET last_ok_at = datetime('now') WHERE id = ?", sb.id);
            return { ...base, ok: true };
          } catch (err) {
            const x = explain(err);
            if ([404, 410].includes(err?.statusCode)) q.run('DELETE FROM push_subscriptions WHERE id = ?', sb.id);
            console.error(`[push] essai refusé (${base.service}) : ${x.code} ${x.message}`);
            return { ...base, ok: false, ...x };
          }
        }));
        res.json({ sent: results.filter((r) => r.ok).length, results });
      } catch (err) { next(err); }
    });
  }

  return { register, toUsers, toEmployee, toRh, vapid };
}

module.exports = { create };
