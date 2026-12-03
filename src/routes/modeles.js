'use strict';
// Modèles de documents de l'entreprise : rédigés dans ZotRH avec des champs, importés (Word converti en texte
// modifiable, PDF conservé tel quel), puis envoyés aux salariés à signer, à lire (accusé de lecture) ou pour information.

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const M = require('../lib/modeles');
const Rich = require('../lib/richpdf');
const Logo = require('../lib/logo');
const R = require('../lib/reunion');
const { encryptBuffer, decryptBuffer, token } = require('../lib/secret');

const ACTIONS = { sign: 'À signer', ack: 'À lire (accusé de lecture)', none: 'Pour information' };
const cleanFolder = (p) => String(p || '').split('/').map((x) => x.replace(/[\\<>:"|?*\u0000-\u001f]/g, '').trim().slice(0, 60)).filter(Boolean).slice(0, 4).join('/');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock, storeDocument, vaultPath } = ctx;
  const today = () => R.localDate(clock());
  const company = (id) => q.get('SELECT * FROM companies WHERE id = ?', id);

  db.exec(`CREATE TABLE IF NOT EXISTS doc_templates (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'texte', body TEXT, file_key TEXT, action TEXT NOT NULL DEFAULT 'ack',
    folder TEXT, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS doc_template_sends (
    id INTEGER PRIMARY KEY, template_id INTEGER NOT NULL REFERENCES doc_templates(id) ON DELETE CASCADE,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
    sent_by INTEGER, sent_at TEXT NOT NULL DEFAULT (datetime('now')));`);
  try { db.exec("ALTER TABLE doc_templates ADD COLUMN design TEXT NOT NULL DEFAULT 'classique'"); } catch { /* déjà présente */ }
  try { db.exec('ALTER TABLE doc_templates ADD COLUMN html TEXT'); } catch { /* déjà présente : mise en forme riche (éditeur visuel) */ }

  const load = (req, id) => {
    const t = q.get('SELECT * FROM doc_templates WHERE id = ? AND company_id = ?', Number(id), req.user.company_id);
    if (!t) throw new HttpError(404, 'Modèle introuvable');
    return t;
  };
  const check = (b) => {
    const title = String(b.title || '').trim().slice(0, 120);
    if (!title) throw bad('Titre du modèle manquant');
    const action = ACTIONS[b.action] ? b.action : 'ack';
    return { title, action, folder: cleanFolder(b.folder) || null, body: b.body === undefined ? undefined : String(b.body || '').slice(0, 60000), design: M.DESIGNS[b.design] ? b.design : 'classique' };
  };
  /** Contexte d'un salarié pour les champs. */
  const ctxOf = (c, e) => ({ c, e, today: today(), site: e?.site_id ? q.get('SELECT * FROM sites WHERE id = ?', e.site_id) : null,
    manager: e?.manager_id ? q.get('SELECT first_name, last_name FROM employees WHERE id = ?', e.manager_id) : null });
  async function produce(c, t, e, draft = false) {
    if (t.kind === 'fichier') return decryptBuffer(fs.readFileSync(vaultPath(t.file_key)));
    const rich = Boolean(t.html);
    const { text, missing } = M.fill(rich ? t.html : t.body, ctxOf(c, e), { html: rich });
    const buf = await Logo.apply(c.id, await M.render({ title: t.title, ...(rich ? { html: text } : { text }), company: c, draft, design: t.design }));
    return Object.assign(buf, { missing });
  }

  app.get('/api/modeles', auth, role('admin'), (req, res) => {
    const rows = q.all(`SELECT t.id, t.title, t.kind, t.action, t.folder, t.design, t.updated_at,
      (SELECT COUNT(*) FROM doc_template_sends s WHERE s.template_id = t.id) AS sent,
      (SELECT COUNT(*) FROM doc_template_sends s JOIN documents d ON d.id = s.document_id WHERE s.template_id = t.id AND d.action_done_at IS NOT NULL) AS done
      FROM doc_templates t WHERE t.company_id = ? ORDER BY t.updated_at DESC`, req.user.company_id);
    res.json({ templates: rows, fields: M.FIELDS.map(({ key, label }) => ({ key, label })), actions: ACTIONS, has_logo: Boolean(company(req.user.company_id).logo_key),
      designs: Object.fromEntries(Object.entries(M.DESIGNS).map(([k, d]) => [k, { label: d.label, desc: d.desc, accent: d.accent, header: d.header, stripe: d.stripe || null, font: d.font }])),
      galerie: Object.fromEntries(Object.entries(M.PRESETS).map(([k, x]) => [k, { title: x.title, action: x.action, design: x.design || 'classique' }])) });
  });
  app.get('/api/modeles/:id', auth, role('admin'), (req, res) => {
    const t = load(req, req.params.id);
    // L'éditeur visuel travaille en HTML : un modèle texte (ancien format ou modèle de départ) est converti à l'ouverture
    res.json({ ...t, file_key: undefined, html: t.kind === 'texte' ? (t.html ? Rich.sanitize(t.html) : Rich.fromText(t.body)) : null });
  });

  app.post('/api/modeles', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const x = check(M.PRESETS[b.preset] ? { ...M.PRESETS[b.preset], ...b } : b);
    const r = q.run('INSERT INTO doc_templates (company_id, title, kind, body, action, folder, created_by, design) VALUES (?,?,?,?,?,?,?,?)',
      req.user.company_id, x.title, 'texte', x.body || '', x.action, x.folder, req.user.id, x.design);
    audit(req, 'modele.create', { id: Number(r.lastInsertRowid), preset: b.preset || null });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.put('/api/modeles/:id', auth, role('admin'), (req, res) => {
    const t = load(req, req.params.id), x = check({ ...t, ...req.body });
    const html = t.kind === 'texte' && req.body.html !== undefined ? Rich.sanitize(String(req.body.html || '')).slice(0, 120000) : undefined;
    // Texte brut conservé à côté (recherche, compatibilité)
    const plain = html !== undefined ? html.replace(/<\/(p|h[1-3]|li|div)>|<br>/g, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim() : null;
    q.run("UPDATE doc_templates SET title = ?, action = ?, folder = ?, body = COALESCE(?, body), design = ?, html = COALESCE(?, html), updated_at = datetime('now') WHERE id = ?",
      x.title, x.action, x.folder, t.kind === 'texte' ? (plain ?? x.body ?? null) : null, x.design, html ?? null, t.id);
    audit(req, 'modele.update', { id: t.id });
    res.json({ ok: true });
  });
  app.delete('/api/modeles/:id', auth, role('admin'), (req, res) => {
    const t = load(req, req.params.id);
    if (t.file_key) fs.rmSync(vaultPath(t.file_key), { force: true });
    q.run('DELETE FROM doc_templates WHERE id = ?', t.id);
    audit(req, 'modele.delete', { id: t.id });
    res.json({ ok: true });
  });

  /** Import : un Word devient un modèle modifiable (texte), un PDF est conservé tel quel. */
  app.post('/api/modeles/import', auth, role('admin'), express.raw({ type: () => true, limit: '15mb' }), async (req, res, next) => {
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier manquant');
      const title = String(req.query.title || '').trim().slice(0, 120) || 'Document importé';
      const action = ACTIONS[req.query.action] ? req.query.action : 'ack';
      const isPdf = buf.slice(0, 5).toString() === '%PDF-', isZip = buf[0] === 0x50 && buf[1] === 0x4b;
      let id;
      if (isZip) {
        let body;
        try { body = await M.docxToText(buf); } catch { throw bad('Fichier Word (.docx) illisible. Un ancien format .doc : enregistrez-le en .docx.'); }
        id = Number(q.run('INSERT INTO doc_templates (company_id, title, kind, body, action, created_by) VALUES (?,?,?,?,?,?)', req.user.company_id, title, 'texte', body, action, req.user.id).lastInsertRowid);
      } else if (isPdf) {
        const key = `${req.user.company_id}/modele-${token()}.bin`;
        fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
        fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
        id = Number(q.run('INSERT INTO doc_templates (company_id, title, kind, file_key, action, created_by) VALUES (?,?,?,?,?,?)', req.user.company_id, title, 'fichier', key, action, req.user.id).lastInsertRowid);
      } else throw bad('Format accepté : Word (.docx) ou PDF');
      audit(req, 'modele.import', { id, kind: isPdf ? 'pdf' : 'docx' });
      res.status(201).json({ id, kind: isPdf ? 'fichier' : 'texte' });
    } catch (err) { next(err); }
  });

  /** Aperçu d'un modèle de la galerie avant de le créer (exemple de salarié fictif), dans la mise en page choisie. */
  app.get('/api/modeles/preset/:key/apercu.pdf', auth, role('admin'), async (req, res, next) => {
    try {
      const P = M.PRESETS[req.params.key];
      if (!P) throw new HttpError(404, 'Modèle inconnu');
      const c = company(req.user.company_id);
      const sample = { first_name: 'Camille', last_name: 'Exemple', job_title: 'Formatrice', department: 'Pédagogie', start_date: today(), contract_type: 'CDI', weekly_hours: 35, base_salary_cents: 200000, classification: 'B1' };
      const { text } = M.fill(P.body, { c, e: sample, today: today(), site: { name: 'Site principal', address: c.address || '' }, manager: { first_name: 'Responsable', last_name: 'Exemple' } });
      const design = M.DESIGNS[req.query.design] ? req.query.design : P.design || 'classique';
      const buf = await Logo.apply(c.id, await M.render({ title: P.title, text, company: c, draft: true, design }));
      res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store').set('Content-Disposition', `inline; filename="apercu-${req.params.key}.pdf"`).send(buf);
    } catch (err) { next(err); }
  });

  /** Aperçu pour un salarié (champs remplis) ou avec des champs d'exemple. */
  app.get('/api/modeles/:id/apercu.pdf', auth, role('admin'), async (req, res, next) => {
    try {
      const t = load(req, req.params.id), c = company(req.user.company_id);
      const e = req.query.employee_id ? q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', Number(req.query.employee_id), c.id) : null;
      const buf = await produce(c, t, e, true);
      res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store').set('X-Champs-Manquants', encodeURIComponent((buf.missing || []).join(', ')))
        .set('Content-Disposition', `inline; filename="apercu-${t.id}.pdf"`).send(buf);
    } catch (err) { next(err); }
  });

  /** Envoi : un document par salarié dans son coffre-fort, à signer, à lire ou pour information. */
  app.post('/api/modeles/:id/envoyer', auth, role('admin'), async (req, res, next) => {
    try {
      const t = load(req, req.params.id), c = company(req.user.company_id), b = req.body || {};
      let emps;
      if (b.all) emps = q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0', c.id);
      else if (b.site_id) emps = q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 AND site_id = ?', c.id, Number(b.site_id));
      else emps = (Array.isArray(b.employee_ids) ? b.employee_ids : []).map((id) => q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', Number(id), c.id)).filter(Boolean);
      if (!emps.length) throw bad('Choisissez au moins un salarié');
      if (emps.length > 500) throw bad('Envoi limité à 500 salariés à la fois');
      const action = ACTIONS[b.action] ? b.action : t.action;
      const folder = cleanFolder(b.folder || t.folder) || 'Documents de l\'entreprise';
      const out = [];
      for (const e of emps) {
        const buf = await produce(c, t, e);
        if (buf.missing && buf.missing.length && !b.force) { out.push({ employee_id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, missing: buf.missing }); continue; }
        const docId = storeDocument(req, e.id, 'modele', today().slice(0, 7), t.title, buf);
        q.run('UPDATE documents SET action = ?, folder = ? WHERE id = ?', action === 'none' ? null : action, folder, docId);
        q.run('INSERT INTO doc_template_sends (template_id, employee_id, document_id, sent_by) VALUES (?,?,?,?)', t.id, e.id, docId, req.user.id);
        out.push({ employee_id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, document_id: docId });
      }
      const blocked = out.filter((x) => x.missing);
      audit(req, 'modele.send', { id: t.id, action, sent: out.length - blocked.length, blocked: blocked.length });
      res.json({ sent: out.length - blocked.length, blocked });
    } catch (err) { next(err); }
  });

  /** Envoi d'un modèle à un salarié hors requête HTTP (parcours d'embauche). actor : { company_id, id }. */
  async function sendTo(actor, templateId, e) {
    const t = q.get('SELECT * FROM doc_templates WHERE id = ? AND company_id = ?', Number(templateId), actor.company_id);
    if (!t) return null;
    const buf = await produce(company(actor.company_id), t, e);
    const docId = storeDocument({ user: { company_id: actor.company_id, id: actor.id, employee_id: null } }, e.id, 'modele', today().slice(0, 7), t.title, buf);
    q.run('UPDATE documents SET action = ?, folder = ? WHERE id = ?', t.action === 'none' ? null : t.action, cleanFolder(t.folder) || "Documents de l'entreprise", docId);
    q.run('INSERT INTO doc_template_sends (template_id, employee_id, document_id, sent_by) VALUES (?,?,?,?)', t.id, e.id, docId, actor.id);
    return { document_id: docId, title: t.title, missing: buf.missing || [] };
  }

  /** Suivi des envois : qui a signé ou lu. */
  app.get('/api/modeles/:id/suivi', auth, role('admin'), (req, res) => {
    const t = load(req, req.params.id);
    res.json(q.all(`SELECT s.sent_at, e.first_name, e.last_name, d.action, d.action_done_at, d.first_viewed_at FROM doc_template_sends s
      JOIN employees e ON e.id = s.employee_id LEFT JOIN documents d ON d.id = s.document_id WHERE s.template_id = ? ORDER BY s.sent_at DESC, e.last_name`, t.id));
  });

  return { sendTo };
}

module.exports = { register, ACTIONS };
