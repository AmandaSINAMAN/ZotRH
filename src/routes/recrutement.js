'use strict';
// Recrutement : postes ouverts, annonce prête à publier, page « Carrières » publique (facultative),
// suivi des candidatures par étape, réponse aux candidats, embauche (fiche créée puis contrat).
// RGPD : données des candidats non retenus effacées 2 ans après le dernier échange (recommandation de la CNIL),
// CV chiffrés, consentement demandé sur la page publique.

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const R = require('../lib/reunion');
const { encrypt, decrypt, encryptBuffer, decryptBuffer, token, sha256 } = require('../lib/secret');

const STAGES = { nouveau: 'Nouvelle candidature', preselection: 'Présélection', entretien: 'Entretien', proposition: 'Proposition', embauche: 'Embauché(e)', refuse: 'Non retenu(e)' };
const SOURCES = { site: 'Page Carrières', manuel: 'Saisie RH', france_travail: 'France Travail', indeed: 'Indeed / LinkedIn', cooptation: 'Cooptation', spontanee: 'Candidature spontanée', autre: 'Autre' };
const CONTRATS = { CDI: 'CDI', CDD: 'CDD', APPRENTISSAGE: 'Apprentissage', STAGE: 'Stage', PRO: 'Professionnalisation' };
const RETENTION_DAYS = 730;
const str = (s, n) => String(s ?? '').trim().slice(0, n);
const isEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock, push, mail, vaultPath } = ctx;
  const today = () => R.localDate(clock());
  db.exec(`CREATE TABLE IF NOT EXISTS job_offers (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      title TEXT NOT NULL, site_id INTEGER, contract_type TEXT, start_date TEXT, hours REAL, salary_text TEXT, description TEXT, profile TEXT,
      status TEXT NOT NULL DEFAULT 'ouvert', published INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), closed_at TEXT);
    CREATE TABLE IF NOT EXISTS candidates (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, offer_id INTEGER,
      first_name TEXT NOT NULL, last_name TEXT NOT NULL, email TEXT, phone TEXT, message_enc TEXT, notes_enc TEXT, cv_key TEXT, cv_mime TEXT, cv_name TEXT,
      source TEXT, stage TEXT NOT NULL DEFAULT 'nouveau', rating INTEGER, interview_at TEXT, employee_id INTEGER, upload_token TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));`);
  for (const col of ['careers_token TEXT', 'careers_enabled INTEGER NOT NULL DEFAULT 0', 'careers_intro TEXT']) { try { db.exec(`ALTER TABLE companies ADD COLUMN ${col}`); } catch { /* déjà présente */ } }

  /** Effacement des candidatures non retenues après 2 ans sans échange (CV compris). */
  function purge(companyId) {
    for (const c of q.all("SELECT id, cv_key FROM candidates WHERE company_id = ? AND stage != 'embauche' AND updated_at < datetime('now', ?)", companyId, `-${RETENTION_DAYS} days`)) {
      if (c.cv_key) fs.rmSync(vaultPath(c.cv_key), { force: true });
      q.run('DELETE FROM candidates WHERE id = ?', c.id);
    }
  }
  const offerOf = (req, id) => { const o = q.get('SELECT * FROM job_offers WHERE id = ? AND company_id = ?', Number(id), req.user.company_id); if (!o) throw new HttpError(404, 'Poste introuvable'); return o; };
  const candOf = (req) => { const c = q.get('SELECT * FROM candidates WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id); if (!c) throw new HttpError(404, 'Candidature introuvable'); return c; };
  const dec = (x) => { try { return x ? decrypt(x) : ''; } catch { return ''; } };
  const cleanOffer = (b, cur = {}) => {
    const title = str(b.title ?? cur.title, 120); if (!title) throw bad('Intitulé du poste obligatoire');
    const ct = b.contract_type ?? cur.contract_type; if (ct && !CONTRATS[ct]) throw bad('Type de contrat inconnu');
    const start = b.start_date ?? cur.start_date; if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) throw bad('Date de début invalide');
    return { title, site_id: b.site_id === undefined ? cur.site_id ?? null : (Number(b.site_id) || null), contract_type: ct || null, start_date: start || null,
      hours: b.hours === undefined ? cur.hours ?? null : (Number(b.hours) || null), salary_text: str(b.salary_text ?? cur.salary_text, 120) || null,
      description: str(b.description ?? cur.description, 6000) || null, profile: str(b.profile ?? cur.profile, 3000) || null };
  };

  // ---------- Postes ----------
  app.get('/api/recrutement', auth, role('admin'), (req, res) => {
    purge(req.user.company_id);
    const c = q.get('SELECT careers_token, careers_enabled, careers_intro FROM companies WHERE id = ?', req.user.company_id);
    const origin = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    res.json({
      offers: q.all(`SELECT o.*, s.name AS site_name, (SELECT COUNT(*) FROM candidates c WHERE c.offer_id = o.id) AS candidates,
        (SELECT COUNT(*) FROM candidates c WHERE c.offer_id = o.id AND c.stage = 'nouveau') AS fresh FROM job_offers o LEFT JOIN sites s ON s.id = o.site_id
        WHERE o.company_id = ? ORDER BY o.status = 'ouvert' DESC, o.created_at DESC`, req.user.company_id),
      candidates: q.all(`SELECT id, offer_id, first_name, last_name, email, phone, source, stage, rating, interview_at, employee_id, cv_key IS NOT NULL AS has_cv, created_at, updated_at
        FROM candidates WHERE company_id = ? ORDER BY updated_at DESC`, req.user.company_id).map((x) => ({ ...x, has_cv: Boolean(x.has_cv) })),
      stages: STAGES, sources: SOURCES, contrats: CONTRATS, retention_days: RETENTION_DAYS,
      careers: { enabled: Boolean(c.careers_enabled), url: c.careers_token ? `${origin}/carrieres.html?c=${c.careers_token}` : null, intro: c.careers_intro || '' },
      sites: q.all('SELECT id, name FROM sites WHERE company_id = ? ORDER BY name', req.user.company_id),
    });
  });
  app.post('/api/recrutement/offres', auth, role('admin'), (req, res) => {
    const o = cleanOffer(req.body || {});
    const r = q.run('INSERT INTO job_offers (company_id, title, site_id, contract_type, start_date, hours, salary_text, description, profile, published, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      req.user.company_id, o.title, o.site_id, o.contract_type, o.start_date, o.hours, o.salary_text, o.description, o.profile, (req.body || {}).published ? 1 : 0, req.user.id);
    audit(req, 'recrutement.offre', { id: Number(r.lastInsertRowid) });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.put('/api/recrutement/offres/:id', auth, role('admin'), (req, res) => {
    const cur = offerOf(req, req.params.id), b = req.body || {}, o = cleanOffer(b, cur);
    const status = ['ouvert', 'pourvu', 'ferme'].includes(b.status) ? b.status : cur.status;
    q.run(`UPDATE job_offers SET title=?, site_id=?, contract_type=?, start_date=?, hours=?, salary_text=?, description=?, profile=?, status=?, published=?, closed_at=? WHERE id=?`,
      o.title, o.site_id, o.contract_type, o.start_date, o.hours, o.salary_text, o.description, o.profile, status, b.published === undefined ? cur.published : (b.published ? 1 : 0),
      status === 'ouvert' ? null : cur.closed_at || today(), cur.id);
    res.json({ ok: true });
  });
  app.delete('/api/recrutement/offres/:id', auth, role('admin'), (req, res) => {
    const o = offerOf(req, req.params.id);
    if (q.get('SELECT 1 FROM candidates WHERE offer_id = ?', o.id)) throw bad('Des candidatures sont rattachées à ce poste : fermez-le plutôt');
    q.run('DELETE FROM job_offers WHERE id = ?', o.id);
    res.json({ ok: true });
  });
  /** Texte de l'annonce, à copier sur France Travail, Indeed, LinkedIn, le site de l'entreprise… */
  app.get('/api/recrutement/offres/:id/annonce', auth, role('admin'), (req, res) => {
    const o = offerOf(req, req.params.id), c = q.get('SELECT name, address FROM companies WHERE id = ?', req.user.company_id);
    const site = o.site_id ? q.get('SELECT name, address FROM sites WHERE id = ?', o.site_id) : null;
    const lines = [`${o.title} (H/F)`, '', `${c.name} recrute${o.contract_type ? ` en ${CONTRATS[o.contract_type]}` : ''}${site ? ` à ${site.name}` : ''}${o.start_date ? `, à partir du ${o.start_date.split('-').reverse().join('/')}` : ''}.`,
      ...(o.description ? ['', 'Vos missions', o.description] : []), ...(o.profile ? ['', 'Votre profil', o.profile] : []),
      '', 'Conditions', ...[o.contract_type && `- Contrat : ${CONTRATS[o.contract_type]}`, o.hours && `- Temps de travail : ${String(o.hours).replace('.', ',')} h par semaine`, o.salary_text && `- Rémunération : ${o.salary_text}`, (site?.address || c.address) && `- Lieu : ${site?.address || c.address}`].filter(Boolean),
      '', 'Tous nos postes sont ouverts aux personnes en situation de handicap.'];
    res.json({ text: lines.join('\n') });
  });

  // ---------- Candidatures (service RH) ----------
  app.post('/api/recrutement/candidats', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const first = str(b.first_name, 60), last = str(b.last_name, 60);
    if (!first || !last) throw bad('Prénom et nom obligatoires');
    const email = str(b.email, 120).toLowerCase(); if (email && !isEmail(email)) throw bad('Adresse e-mail invalide');
    if (b.offer_id) offerOf(req, b.offer_id);
    const r = q.run('INSERT INTO candidates (company_id, offer_id, first_name, last_name, email, phone, message_enc, source) VALUES (?,?,?,?,?,?,?,?)',
      req.user.company_id, Number(b.offer_id) || null, first, last, email || null, str(b.phone, 30) || null, b.message ? encrypt(str(b.message, 3000)) : null, SOURCES[b.source] ? b.source : 'manuel');
    audit(req, 'recrutement.candidat', { id: Number(r.lastInsertRowid) });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.get('/api/recrutement/candidats/:id', auth, role('admin'), (req, res) => {
    const c = candOf(req);
    const { message_enc, notes_enc, cv_key, upload_token, ...rest } = c;
    res.json({ ...rest, message: dec(message_enc), notes: dec(notes_enc), has_cv: Boolean(cv_key) });
  });
  app.put('/api/recrutement/candidats/:id', auth, role('admin'), (req, res) => {
    const c = candOf(req), b = req.body || {};
    if (b.stage && !STAGES[b.stage]) throw bad('Étape inconnue');
    if (b.interview_at && !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(b.interview_at)) throw bad('Date d\'entretien invalide');
    if (b.offer_id) offerOf(req, b.offer_id);
    q.run(`UPDATE candidates SET stage = ?, rating = ?, interview_at = ?, notes_enc = ?, offer_id = ?, updated_at = datetime('now') WHERE id = ?`,
      b.stage || c.stage, b.rating === undefined ? c.rating : (Math.max(0, Math.min(5, Number(b.rating) || 0)) || null), b.interview_at === undefined ? c.interview_at : (b.interview_at || null),
      b.notes === undefined ? c.notes_enc : (b.notes ? encrypt(str(b.notes, 4000)) : null), b.offer_id === undefined ? c.offer_id : (Number(b.offer_id) || null), c.id);
    res.json({ ok: true });
  });
  app.delete('/api/recrutement/candidats/:id', auth, role('admin'), (req, res) => {
    const c = candOf(req);
    if (c.cv_key) fs.rmSync(vaultPath(c.cv_key), { force: true });
    q.run('DELETE FROM candidates WHERE id = ?', c.id);
    audit(req, 'recrutement.candidat.efface', { id: c.id });
    res.json({ ok: true });
  });
  const saveCv = (c, buf, mime, name) => {
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier vide');
    const ok = buf.subarray(0, 5).toString() === '%PDF-' || (buf[0] === 0x50 && buf[1] === 0x4b) || (buf[0] === 0xd0 && buf[1] === 0xcf) || (buf[0] === 0xff && buf[1] === 0xd8) || (buf[0] === 0x89 && buf[1] === 0x50);
    if (!ok) throw bad('CV attendu : PDF, Word ou photo');
    if (c.cv_key) fs.rmSync(vaultPath(c.cv_key), { force: true });
    const key = `${c.company_id}/cv-${token()}.bin`;
    fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
    fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
    q.run("UPDATE candidates SET cv_key = ?, cv_mime = ?, cv_name = ?, upload_token = NULL, updated_at = datetime('now') WHERE id = ?", key, String(mime || '').split(';')[0].slice(0, 100), str(name, 120) || 'CV', c.id);
  };
  app.post('/api/recrutement/candidats/:id/cv', auth, role('admin'), express.raw({ type: () => true, limit: '8mb' }), (req, res) => {
    saveCv(candOf(req), req.body, req.get('content-type'), req.query.name); res.json({ ok: true });
  });
  app.get('/api/recrutement/candidats/:id/cv', auth, role('admin'), (req, res) => {
    const c = candOf(req);
    if (!c.cv_key) throw new HttpError(404, 'Pas de CV');
    audit(req, 'recrutement.cv', { id: c.id });
    res.set('Content-Type', c.cv_mime || 'application/octet-stream').set('Cache-Control', 'no-store')
      .set('Content-Disposition', `attachment; filename="${(c.cv_name || 'CV').replace(/[^\w .()-]/g, '_')}"`).send(decryptBuffer(fs.readFileSync(vaultPath(c.cv_key))));
  });
  /** Réponse au candidat non retenu : envoyée par e-mail si les e-mails sont activés, sinon texte à copier. */
  app.post('/api/recrutement/candidats/:id/reponse', auth, role('admin'), async (req, res, next) => {
    try {
      const c = candOf(req), co = q.get('SELECT name FROM companies WHERE id = ?', req.user.company_id);
      const o = c.offer_id ? q.get('SELECT title FROM job_offers WHERE id = ?', c.offer_id) : null;
      const lines = [`Bonjour ${c.first_name} ${c.last_name},`, `Nous vous remercions de l'intérêt que vous portez à ${co.name}${o ? ` et de votre candidature au poste de ${o.title}` : ''}.`,
        'Après étude attentive, nous ne sommes pas en mesure d\'y donner une suite favorable pour le moment. Nous vous souhaitons pleine réussite dans vos recherches.',
        `Vos données seront conservées au plus deux ans, puis effacées ; vous pouvez demander leur suppression à tout moment.`];
      let emailed = false, error = null;
      if ((req.body || {}).send && c.email && mail && mail.cfgOf(req.user.company_id).enabled) {
        const r = await mail.send(req.user.company_id, { to: c.email, name: `${c.first_name} ${String(c.last_name).toUpperCase()}`, subject: `Votre candidature chez ${co.name}`, title: 'Votre candidature', lines, url: '/', button: co.name, category: 'recrutement' });
        emailed = r.ok; error = r.error;
      }
      q.run("UPDATE candidates SET stage = 'refuse', updated_at = datetime('now') WHERE id = ?", c.id);
      res.json({ emailed, error, text: lines.join('\n\n') });
    } catch (err) { next(err); }
  });
  /** Embauche : fiche salarié créée avec les informations du poste, puis rédaction du contrat. */
  app.post('/api/recrutement/candidats/:id/embaucher', auth, role('admin'), (req, res) => {
    const c = candOf(req);
    if (c.employee_id) return res.json({ employee_id: c.employee_id });
    const o = c.offer_id ? q.get('SELECT * FROM job_offers WHERE id = ?', c.offer_id) : {};
    const start = /^\d{4}-\d{2}-\d{2}$/.test((req.body || {}).start_date || '') ? req.body.start_date : o.start_date || today();
    const ct = o.contract_type === 'PRO' ? 'CDD' : (o.contract_type || 'CDI');
    const r = q.run("INSERT INTO employees (company_id, first_name, last_name, job_title, site_id, contract_type, start_date, weekly_hours, mutuelle, contact_visibility) VALUES (?,?,?,?,?,?,?,?, 'a_traiter', 'all')",
      req.user.company_id, c.first_name, c.last_name, o.title || null, o.site_id || null, ct, start, o.hours || 35);
    const empId = Number(r.lastInsertRowid);
    q.run("UPDATE candidates SET stage = 'embauche', employee_id = ?, updated_at = datetime('now') WHERE id = ?", empId, c.id);
    if (o.id && !q.get("SELECT 1 FROM candidates WHERE offer_id = ? AND stage NOT IN ('embauche','refuse') AND id != ?", o.id, c.id)) q.run("UPDATE job_offers SET status = 'pourvu', closed_at = ? WHERE id = ?", today(), o.id);
    audit(req, 'recrutement.embauche', { candidate: c.id, employee_id: empId });
    res.status(201).json({ employee_id: empId, email: c.email || null });
  });

  // ---------- Page Carrières (publique, facultative) ----------
  app.put('/api/recrutement/carrieres', auth, role('admin'), (req, res) => {
    const b = req.body || {}, c = q.get('SELECT careers_token FROM companies WHERE id = ?', req.user.company_id);
    const tok = c.careers_token && !b.new_link ? c.careers_token : token().slice(0, 24);
    q.run('UPDATE companies SET careers_enabled = ?, careers_token = ?, careers_intro = ? WHERE id = ?', b.enabled ? 1 : 0, tok, str(b.intro, 1000) || null, req.user.company_id);
    audit(req, 'recrutement.carrieres', { enabled: Boolean(b.enabled) });
    res.json({ ok: true });
  });
  const pubCompany = (tok) => {
    const c = /^[A-Za-z0-9_-]{10,64}$/.test(tok || '') && q.get('SELECT id, name, careers_intro FROM companies WHERE careers_token = ? AND careers_enabled = 1', tok);
    if (!c) throw new HttpError(404, 'Page indisponible');
    return c;
  };
  app.get('/api/public/carrieres/:token', (req, res) => {
    const c = pubCompany(req.params.token);
    res.json({ company: c.name, intro: c.careers_intro || '', offers: q.all(`SELECT o.id, o.title, o.contract_type, o.start_date, o.hours, o.salary_text, o.description, o.profile, s.name AS site
      FROM job_offers o LEFT JOIN sites s ON s.id = o.site_id WHERE o.company_id = ? AND o.status = 'ouvert' AND o.published = 1 ORDER BY o.created_at DESC`, c.id), contrats: CONTRATS });
  });
  const hits = new Map();
  app.post('/api/public/carrieres/:token/candidature', (req, res) => {
    const c = pubCompany(req.params.token), b = req.body || {};
    const ip = String(req.ip), now = Date.now(), h = (hits.get(ip) || []).filter((t) => now - t < 3600000);
    if (h.length >= 5) throw new HttpError(429, 'Trop de candidatures envoyées : réessayez plus tard');
    hits.set(ip, [...h, now]);
    if (b.website) return res.status(201).json({ ok: true }); // champ piège pour les robots
    if (!b.consent) throw bad('Merci d\'accepter le traitement de vos données pour votre candidature');
    const first = str(b.first_name, 60), last = str(b.last_name, 60), email = str(b.email, 120).toLowerCase();
    if (!first || !last || !isEmail(email)) throw bad('Prénom, nom et adresse e-mail valides obligatoires');
    const offer = b.offer_id ? q.get("SELECT id, title FROM job_offers WHERE id = ? AND company_id = ? AND status = 'ouvert' AND published = 1", Number(b.offer_id), c.id) : null;
    const up = token();
    const r = q.run('INSERT INTO candidates (company_id, offer_id, first_name, last_name, email, phone, message_enc, source, upload_token) VALUES (?,?,?,?,?,?,?,?,?)',
      c.id, offer?.id || null, first, last, email, str(b.phone, 30) || null, b.message ? encrypt(str(b.message, 3000)) : null, offer ? 'site' : 'spontanee', sha256(Buffer.from(up)));
    push.toRh(c.id, null, { title: 'Nouvelle candidature', body: `${first} ${last}${offer ? ` · ${offer.title}` : ' · candidature spontanée'}`, url: '/#/recrutement', tag: 'recrutement' });
    res.status(201).json({ ok: true, id: Number(r.lastInsertRowid), upload: up });
  });
  app.post('/api/public/carrieres/:token/candidature/:id/cv', express.raw({ type: () => true, limit: '8mb' }), (req, res) => {
    const co = pubCompany(req.params.token);
    const c = q.get('SELECT * FROM candidates WHERE id = ? AND company_id = ?', Number(req.params.id), co.id);
    if (!c || !c.upload_token || c.upload_token !== sha256(Buffer.from(String(req.get('x-upload') || '')))) throw new HttpError(403, 'Envoi du CV refusé');
    saveCv(c, req.body, req.get('content-type'), req.query.name);
    res.json({ ok: true });
  });
  return { STAGES };
}

module.exports = { register };
