'use strict';
// E-mails automatiques par Brevo (offre gratuite : 300 e-mails par jour). La clé d'API est saisie par
// l'administrateur dans ZotRH, conservée chiffrée et jamais réaffichée (ou fournie au serveur par BREVO_API_KEY).
// Contenu sobre : un titre, une phrase et un lien vers ZotRH ; jamais de montant, de motif médical ni de document joint.

const { encrypt, decrypt } = require('./secret');

const API = process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email';
// Catégories (selon l'étiquette de la notification) et réglage par défaut
const CATEGORIES = {
  documents: { label: 'Documents déposés, à signer ou à lire, bulletins de paie', on: true, tags: ['coffre'] },
  conges: { label: 'Demandes de congé et réponses', on: true, tags: ['conges', 'leave'] },
  arrets: { label: 'Arrêts de travail déclarés (sans motif médical)', on: true, tags: ['arrets'] },
  frais: { label: 'Notes de frais', on: true, tags: ['frais'] },
  entretiens: { label: 'Préparation des entretiens (questionnaire envoyé, préparation reçue)', on: true, tags: ['entretien'] },
  recrutement: { label: 'Nouvelles candidatures (administrateurs)', on: true, tags: ['recrutement'] },
  annonces: { label: 'Annonces à valider', on: false, tags: ['posts'] },
  messages: { label: 'Messages des discussions', on: false, tags: ['chat', 'discussions', 'conv'] },
  badgeage: { label: 'Rappels de badgeage (oubli d\'arrivée ou de départ, retard à justifier)', on: false, tags: ['badgeage'] },
  recap: { label: 'Récapitulatif quotidien des points à traiter (administrateurs, 7 h)', on: true, tags: [] },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Mise en page d'un e-mail : titre, texte, bouton vers ZotRH. */
function layout({ company, title, lines = [], url, button = 'Ouvrir ZotRH' }) {
  const base = process.env.PUBLIC_URL || 'https://app.zotrh.com';
  const link = url ? (/^https?:\/\//.test(url) ? url : `${base}${url.startsWith('/') ? '' : '/'}${url}`) : base;
  const html = `<!doctype html><html lang="fr"><body style="margin:0;background:#f4f1ee;font-family:Arial,Helvetica,sans-serif;color:#231c1c">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:12px;overflow:hidden">
  <tr><td style="background:#6e1c2b;color:#fff;padding:16px 24px;font-size:16px;font-weight:bold">${esc(company || 'ZotRH')}</td></tr>
  <tr><td style="padding:24px"><h1 style="font-size:19px;margin:0 0 12px;color:#6e1c2b">${esc(title)}</h1>
  ${lines.map((l) => `<p style="font-size:15px;line-height:1.5;margin:0 0 10px">${esc(l)}</p>`).join('')}
  <p style="margin:20px 0 6px"><a href="${esc(link)}" style="display:inline-block;background:#6e1c2b;color:#fff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:bold">${esc(button)}</a></p>
  </td></tr><tr><td style="padding:14px 24px;font-size:12px;color:#7a706a;border-top:1px solid #eee">E-mail envoyé automatiquement par ZotRH pour ${esc(company || 'votre employeur')}. Ne répondez pas à ce message : contactez votre service RH.</td></tr>
  </table></td></tr></table></body></html>`;
  const text = `${title}\n\n${lines.join('\n')}\n\n${button} : ${link}\n\n--\nE-mail envoyé automatiquement par ZotRH pour ${company || 'votre employeur'}.`;
  return { html, text };
}

function create({ q, fetchImpl }) {
  q.run(`CREATE TABLE IF NOT EXISTS mail_log (id INTEGER PRIMARY KEY, company_id INTEGER, to_email TEXT, subject TEXT, category TEXT,
    status TEXT, error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  try { q.run('ALTER TABLE companies ADD COLUMN mail_cfg TEXT'); } catch { /* déjà présente */ }
  try { q.run('ALTER TABLE users ADD COLUMN mail_pref TEXT'); } catch { /* déjà présente */ }

  const cfgOf = (companyId) => {
    const c = companyId && q.get('SELECT name, mail_cfg, owner_user_id FROM companies WHERE id = ?', companyId);
    let x = {}; try { x = JSON.parse(c?.mail_cfg || '{}'); } catch { x = {}; }
    let key = null; try { key = x.key_enc ? decrypt(x.key_enc) : null; } catch { key = null; }
    key = key || process.env.BREVO_API_KEY || null;
    const categories = Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, x.categories?.[k] ?? v.on]));
    // Clé du serveur (BREVO_API_KEY) : e-mails actifs d'office pour chaque structure, sauf si elle les a coupés
    const on = x.enabled !== undefined ? Boolean(x.enabled) : Boolean(process.env.BREVO_API_KEY);
    // Réponses : à l'adresse choisie par la structure, sinon à son administrateur principal
    let owner = ''; try { owner = c?.owner_user_id ? q.get('SELECT email FROM users WHERE id = ?', c.owner_user_id)?.email || '' : ''; } catch { owner = ''; }
    return { company: c?.name || '', enabled: on && Boolean(key), active: on, auto: x.enabled === undefined && Boolean(process.env.BREVO_API_KEY), key, has_key: Boolean(key), own_key: Boolean(x.key_enc),
      sender_email: x.sender_email || process.env.MAIL_FROM || '', sender_name: x.sender_name || c?.name || 'ZotRH', reply_to: x.reply_to || owner, prefer_pro: Boolean(x.prefer_pro), categories, last_recap: x.last_recap || null, raw: x };
  };
  function saveCfg(companyId, patch) {
    const c = q.get('SELECT mail_cfg FROM companies WHERE id = ?', companyId);
    let x = {}; try { x = JSON.parse(c?.mail_cfg || '{}'); } catch { x = {}; }
    if (patch.api_key !== undefined) { if (patch.api_key) x.key_enc = encrypt(String(patch.api_key).trim()); else delete x.key_enc; }
    for (const k of ['enabled', 'sender_email', 'sender_name', 'reply_to', 'prefer_pro', 'categories', 'last_recap']) if (patch[k] !== undefined) x[k] = patch[k];
    q.run('UPDATE companies SET mail_cfg = ? WHERE id = ?', JSON.stringify(x), companyId);
  }

  /** Envoi d'un e-mail (journalisé). Ne lève jamais d'erreur : renvoie { ok, error }. */
  async function send(companyId, { to, name, subject, title, lines, url, button, category = 'autre', force = false }) {
    const cfg = cfgOf(companyId);
    if (!force && !cfg.enabled) return { ok: false, error: 'e-mails désactivés' };
    if (!cfg.key) return { ok: false, error: 'clé Brevo manquante' };
    if (!cfg.sender_email) return { ok: false, error: 'adresse d\'expéditeur manquante' };
    if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return { ok: false, error: 'adresse du destinataire invalide' };
    const { html, text } = layout({ company: cfg.company, title: title || subject, lines, url, button });
    let ok = false, error = null;
    try {
      const r = await fetchImpl(API, { method: 'POST', headers: { 'api-key': cfg.key, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: { name: cfg.sender_name, email: cfg.sender_email }, ...(cfg.reply_to ? { replyTo: { email: cfg.reply_to } } : {}), to: [{ email: to, ...(name ? { name } : {}) }], subject: String(subject).slice(0, 150), htmlContent: html, textContent: text, tags: [category] }) });
      ok = r.ok;
      if (!ok) { let j = {}; try { j = await r.json(); } catch { /* réponse vide */ } error = `Brevo ${r.status}${j.message ? ` : ${j.message}` : ''}`.slice(0, 300); }
    } catch (err) { error = `Brevo injoignable (${err.message})`.slice(0, 300); }
    q.run('INSERT INTO mail_log (company_id, to_email, subject, category, status, error) VALUES (?,?,?,?,?,?)', companyId, to, String(subject).slice(0, 150), category, ok ? 'envoye' : 'echec', error);
    return { ok, error };
  }

  const prefOf = (raw) => { try { const x = JSON.parse(raw || '{}'); return { to: ['auto', 'login', 'pro', 'perso'].includes(x.to) ? x.to : 'auto', off: Array.isArray(x.off) ? x.off.filter((k) => CATEGORIES[k]) : [], none: Boolean(x.none) }; } catch { return { to: 'auto', off: [], none: false }; } };
  const persoEmail = (enc) => { try { return enc ? JSON.parse(decrypt(enc)).email || '' : ''; } catch { return ''; } };
  /** Adresse où envoyer : choix du salarié, sinon réglage de l'entreprise (adresse pro ou de connexion). */
  function addressOf(u, cfg) {
    const p = prefOf(u.mail_pref), pro = u.email_pro || '', perso = persoEmail(u.perso_enc);
    if (p.to === 'pro' && pro) return pro;
    if (p.to === 'perso' && perso) return perso;
    if (p.to === 'login') return u.email;
    return cfg.prefer_pro && pro ? pro : u.email;
  }
  const categoryOf = (tag) => Object.entries(CATEGORIES).find(([, v]) => v.tags.some((x) => tag === x || String(tag || '').startsWith(`${x}-`)))?.[0] || null;
  /** Doublon des notifications : chaque compte concerné reçoit aussi un e-mail, selon les catégories choisies. */
  function notifyUsers(userIds, n) {
    const cat = categoryOf(n.tag);
    if (!cat) return;
    for (const id of [...new Set(userIds)]) {
      const u = q.get('SELECT u.email, u.company_id, u.mail_pref, e.first_name, e.email_pro, e.perso_enc FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?', id);
      if (!u || !u.email) continue;
      const companyId = n.company_id || u.company_id, cfg = cfgOf(companyId);
      if (!cfg.enabled || !cfg.categories[cat]) continue;
      // Choix de la personne : aucune e-mail, ou pas cette catégorie
      const pref = prefOf(u.mail_pref);
      if (pref.none || pref.off.includes(cat)) continue;
      send(companyId, { to: addressOf(u, cfg), subject: n.title, title: n.title, lines: [u.first_name ? `Bonjour ${u.first_name},` : 'Bonjour,', n.body || ''].filter(Boolean), url: n.url, category: cat }).catch(() => {});
    }
  }

  return { CATEGORIES, cfgOf, saveCfg, send, notifyUsers, layout, prefOf, persoEmail, addressOf };
}

module.exports = { create, CATEGORIES, layout };
