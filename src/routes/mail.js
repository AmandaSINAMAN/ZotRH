'use strict';
// Réglages des e-mails (Brevo), test d'envoi, journal, et récapitulatif quotidien des points à traiter.

const R = require('../lib/reunion');

function register(app, ctx) {
  const { q, auth, role, audit, bad, clock, mail, dpaeMissing } = ctx;

  const view = (companyId) => {
    const c = mail.cfgOf(companyId);
    return { active: c.active, auto: c.auto, enabled: c.enabled, has_key: c.has_key, own_key: c.own_key, sender_email: c.sender_email, sender_name: c.sender_name, reply_to: c.reply_to, prefer_pro: c.prefer_pro,
      categories: c.categories, labels: Object.fromEntries(Object.entries(mail.CATEGORIES).map(([k, v]) => [k, v.label])), last_recap: c.last_recap,
      log: q.all('SELECT to_email, subject, category, status, error, created_at FROM mail_log WHERE company_id = ? ORDER BY id DESC LIMIT 20', companyId),
      sent_today: q.get("SELECT COUNT(*) AS n FROM mail_log WHERE company_id = ? AND status = 'envoye' AND created_at >= date('now')", companyId).n };
  };
  app.get('/api/mail/settings', auth, role('admin'), (req, res) => res.json(view(req.user.company_id)));
  app.put('/api/mail/settings', auth, role('admin'), (req, res) => {
    const b = req.body || {}, patch = {};
    if (b.api_key !== undefined) {
      const k = String(b.api_key || '').trim();
      if (k && !/^[A-Za-z0-9_\-.]{20,200}$/.test(k)) throw bad('Clé Brevo invalide : copiez la clé d\'API (SMTP & API › Clés API) en entier');
      patch.api_key = k;
    }
    if (b.sender_email !== undefined) {
      const e = String(b.sender_email || '').trim().toLowerCase();
      if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw bad('Adresse d\'expéditeur invalide');
      patch.sender_email = e;
    }
    if (b.sender_name !== undefined) patch.sender_name = String(b.sender_name || '').trim().slice(0, 80);
    if (b.reply_to !== undefined) {
      const e = String(b.reply_to || '').trim().toLowerCase();
      if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw bad('Adresse de réponse invalide');
      patch.reply_to = e;
    }
    if (b.prefer_pro !== undefined) patch.prefer_pro = Boolean(b.prefer_pro);
    if (b.enabled !== undefined) patch.enabled = Boolean(b.enabled);
    if (b.categories) patch.categories = Object.fromEntries(Object.keys(mail.CATEGORIES).map((k) => [k, Boolean(b.categories[k])]));
    mail.saveCfg(req.user.company_id, patch);
    audit(req, 'mail.settings', { key_changed: b.api_key !== undefined, enabled: b.enabled }); // la clé n'est jamais journalisée
    res.json(view(req.user.company_id));
  });
  app.post('/api/mail/test', auth, role('admin'), async (req, res, next) => {
   try {
    const r = await mail.send(req.user.company_id, { to: req.user.email, subject: 'Test des e-mails ZotRH', title: 'Les e-mails fonctionnent',
      lines: ['Bonjour,', 'Cet e-mail confirme que ZotRH peut envoyer des messages avec votre compte Brevo.'], url: '/', category: 'test', force: true });
    if (!r.ok) throw bad(`Envoi impossible : ${r.error}`);
    res.json({ ok: true, to: req.user.email });
   } catch (err) { next(err); }
  });

  /** Points à traiter pour le récapitulatif (sans donnée sensible : des nombres et des noms). */
  function recapLines(companyId) {
    const t = R.localDate(clock()), out = [];
    const n = (sql, ...p) => q.get(sql, ...p).n;
    const leaves = n("SELECT COUNT(*) AS n FROM leave_requests WHERE company_id = ? AND status = 'pending'", companyId);
    if (leaves) out.push(`${leaves} demande(s) de congé à valider`);
    try { const a = n("SELECT COUNT(*) AS n FROM sick_leaves WHERE company_id = ? AND status = 'pending'", companyId); if (a) out.push(`${a} arrêt(s) de travail à valider`); } catch { /* module absent */ }
    try { const f = n("SELECT COUNT(*) AS n FROM expense_claims WHERE company_id = ? AND status = 'pending'", companyId); if (f) out.push(`${f} note(s) de frais à valider`); } catch { /* module absent */ }
    try { const m = n("SELECT COUNT(*) AS n FROM mutuelle_requests WHERE company_id = ? AND status = 'submitted'", companyId); if (m) out.push(`${m} dossier(s) de mutuelle à transmettre`); } catch { /* module absent */ }
    const sign = n("SELECT COUNT(*) AS n FROM documents WHERE company_id = ? AND action IS NOT NULL AND action_done_at IS NULL AND uploaded_at <= datetime('now', '-7 days')", companyId);
    if (sign) out.push(`${sign} document(s) en attente de signature ou de lecture depuis plus de 7 jours`);
    const dp = dpaeMissing ? dpaeMissing(companyId) : [];
    if (dp.length) out.push(`DPAE à faire : ${dp.map((x) => `${x.first_name} ${x.last_name} (embauche le ${x.start_date.split('-').reverse().join('/')})`).join(', ')}`);
    const ends = q.all("SELECT first_name, last_name, end_date FROM employees WHERE company_id = ? AND active = 1 AND end_date BETWEEN ? AND ?", companyId, t, R.addDays(t, 15));
    if (ends.length) out.push(`Fin de contrat dans les 15 jours : ${ends.map((x) => `${x.first_name} ${x.last_name} (${x.end_date.split('-').reverse().join('/')})`).join(', ')}`);
    return out;
  }
  async function sendRecap(companyId, force = false) {
    const cfg = mail.cfgOf(companyId), today = R.localDate(clock());
    if (!force && (!cfg.enabled || !cfg.categories.recap || cfg.last_recap === today)) return { sent: 0, skipped: true };
    const lines = recapLines(companyId);
    mail.saveCfg(companyId, { last_recap: today });
    if (!lines.length) return { sent: 0, nothing: true };
    const admins = q.all(`SELECT DISTINCT CASE WHEN ? AND e.email_pro IS NOT NULL AND e.email_pro != '' THEN e.email_pro ELSE u.email END AS email FROM users u
      LEFT JOIN memberships m ON m.user_id = u.id LEFT JOIN employees e ON e.id = u.employee_id
      WHERE (u.company_id = ? AND u.role = 'admin') OR (m.company_id = ? AND m.role = 'admin')`, cfg.prefer_pro ? 1 : 0, companyId, companyId);
    let sent = 0;
    for (const a of admins) {
      const r = await mail.send(companyId, { to: a.email, subject: `ZotRH : ${lines.length} point(s) à traiter aujourd'hui`, title: 'Vos points à traiter aujourd\'hui', lines: ['Bonjour,', ...lines.map((l) => `• ${l}`)], url: '/#/tableau', button: 'Voir le tableau de bord', category: 'recap', force });
      if (r.ok) sent++;
    }
    return { sent, lines };
  }
  app.post('/api/mail/recap', auth, role('admin'), async (req, res, next) => {
    try { const r = await sendRecap(req.user.company_id, true); res.json({ sent: r.sent, lines: r.lines || [], nothing: Boolean(r.nothing) }); } catch (err) { next(err); }
  });

  // Récapitulatif du matin : vérifié toutes les 15 minutes, envoyé une fois par jour à partir de 7 h (heure de La Réunion)
  const tick = () => {
    const hour = Number(new Date(clock().getTime() + 4 * 3600000).toISOString().slice(11, 13));
    if (hour < 7) return;
    for (const c of q.all("SELECT id FROM companies WHERE mail_cfg LIKE '%\"enabled\":true%'")) sendRecap(c.id).catch(() => {});
  };
  if (!ctx.noTimer) { const t = setInterval(tick, 15 * 60000); t.unref(); }
  return { sendRecap, recapLines, tick };
}

module.exports = { register };
