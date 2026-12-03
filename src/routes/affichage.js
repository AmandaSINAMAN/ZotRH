'use strict';
const Logo = require('../lib/logo');
// Communauté › Affichage : informations et documents que l'employeur doit porter à la connaissance des salariés,
// consultables par tous dans ZotRH, avec « J'ai pris connaissance » et panneau imprimable pour les locaux.

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { encryptBuffer, decryptBuffer, sha256, token } = require('../lib/secret');
const A = require('../lib/affichage');
const R = require('../lib/reunion');

const str = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, clock, vaultPath } = ctx;
  const infoOf = (c) => { try { return JSON.parse(c.affichage_info || '{}'); } catch { return {}; } };
  const headcount = (companyId) => q.get('SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND active = 1', companyId).n;
  const usersOf = (companyId) => q.all(`SELECT u.id, e.first_name, e.last_name FROM users u JOIN employees e ON e.id = u.employee_id
    WHERE u.company_id = ? AND e.active = 1 ORDER BY e.last_name, e.first_name`, companyId);
  const files = (companyId) => q.all("SELECT id, title, meta, uploaded_at, size_bytes FROM company_files WHERE company_id = ? AND category = 'affichage' AND archived_at IS NULL ORDER BY uploaded_at DESC", companyId)
    .map((f) => ({ ...f, meta: JSON.parse(f.meta || '{}') }));
  const fileOf = (req) => {
    const f = q.get("SELECT * FROM company_files WHERE id = ? AND company_id = ? AND category = 'affichage' AND archived_at IS NULL", req.params.id, req.user.company_id);
    if (!f) throw new HttpError(404, 'Document introuvable');
    return f;
  };

  function build(req) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const info = infoOf(c), n = headcount(c.id), admin = req.user.role === 'admin';
    const all = files(c.id), users = usersOf(c.id);
    const acks = q.all(`SELECT a.file_id, a.user_id, a.at FROM company_file_acks a JOIN company_files f ON f.id = a.file_id WHERE f.company_id = ?`, c.id);
    const decorate = (f) => {
      const mine = acks.find((a) => a.file_id === f.id && a.user_id === req.user.id);
      const done = acks.filter((a) => a.file_id === f.id && users.some((u) => u.id === a.user_id)).length;
      return { id: f.id, title: f.title, uploaded_at: f.uploaded_at, ack_required: Boolean(f.meta.ack), acked_at: mine?.at || null, ...(admin ? { ack_count: done, ack_total: users.length } : {}) };
    };
    const defaultsFor = (it) => {
      const d = { ...(it.defaults || {}) };
      if (it.key === 'convention' && c.idcc) d.intitule = c.idcc === '1516' ? 'Convention collective nationale des organismes de formation (IDCC 1516)' : `IDCC ${c.idcc}`;
      return d;
    };
    const items = A.ITEMS.map((it) => {
      const applies = n >= it.min;
      const values = it.kind === 'info' ? { ...defaultsFor(it), ...(info[it.key] || {}) } : undefined;
      const docs = it.kind === 'document' ? all.filter((f) => f.meta.item === it.key).map(decorate) : undefined;
      const ok = it.kind === 'info' ? it.fields.every(([k]) => values[k]) : docs.length > 0;
      return { key: it.key, kind: it.kind, label: it.label, content: it.content, ref: it.ref, min: it.min, mode: it.mode, note: it.note || null, verify: Boolean(it.verify),
        fields: it.fields, values, docs, applies, status: ok ? 'ok' : applies ? 'manquant' : 'non_concerne' };
    });
    const others = all.filter((f) => !f.meta.item || !A.ITEMS.some((it) => it.key === f.meta.item)).map(decorate);
    return { c, headcount: n, items, others, official: A.OFFICIAL };
  }

  app.get('/api/affichage', auth, (req, res) => {
    const { headcount: n, items, others, official } = build(req);
    const admin = req.user.role === 'admin';
    // Les salariés ne voient que ce qui est renseigné ; l'administrateur voit aussi ce qui manque.
    const visible = admin ? items : items.filter((it) => (it.kind === 'info' ? Object.values(it.values).some(Boolean) : it.docs.length)).map(({ verify, min, ...it }) => it); // eslint-disable-line no-unused-vars
    res.json({ headcount: n, items: visible, others, official, ...(admin ? { missing: items.filter((it) => it.status === 'manquant').length } : {}),
      to_ack: [...items.flatMap((it) => it.docs || []), ...others].filter((d) => d.ack_required && !d.acked_at).length });
  });

  app.put('/api/affichage/info', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT affichage_info FROM companies WHERE id = ?', req.user.company_id);
    const info = infoOf(c), b = req.body || {};
    for (const it of A.ITEMS.filter((x) => x.kind === 'info')) {
      if (!b[it.key] || typeof b[it.key] !== 'object') continue;
      info[it.key] = Object.fromEntries(it.fields.map(([k]) => [k, str(b[it.key][k], 600)]));
    }
    q.run('UPDATE companies SET affichage_info = ? WHERE id = ?', JSON.stringify(info), req.user.company_id);
    audit(req, 'affichage.info', { keys: Object.keys(b) });
    res.json({ ok: true });
  });

  app.post('/api/affichage/files', auth, role('admin'), express.raw({ type: 'application/pdf', limit: '15mb' }), (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString() !== '%PDF-') throw bad('Fichier PDF attendu');
    const title = str(req.query.title, 150);
    if (!title) throw bad('Titre obligatoire');
    const item = req.query.item && A.ITEMS.some((it) => it.key === req.query.item && it.kind === 'document') ? req.query.item : null;
    const replace = req.query.replace ? fileOf({ params: { id: req.query.replace }, user: req.user }) : null;
    const key = `${req.user.company_id}/${token()}.bin`;
    fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
    fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
    if (replace) q.run("UPDATE company_files SET archived_at = datetime('now') WHERE id = ?", replace.id);
    const r = q.run("INSERT INTO company_files (company_id, category, title, storage_key, mime, size_bytes, sha256, meta, uploaded_by) VALUES (?, 'affichage', ?, ?, 'application/pdf', ?, ?, ?, ?)",
      req.user.company_id, title, key, buf.length, sha256(buf), JSON.stringify({ item, ack: req.query.ack === '1' }), req.user.id);
    audit(req, 'affichage.upload', { id: Number(r.lastInsertRowid), item, replaced: replace?.id || null });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });

  app.get('/api/affichage/files/:id', auth, (req, res) => {
    const f = fileOf(req);
    const bytes = decryptBuffer(fs.readFileSync(vaultPath(f.storage_key)));
    if (sha256(bytes) !== f.sha256) throw new HttpError(500, 'Intégrité du document compromise');
    res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store')
      .set('Content-Disposition', `attachment; filename="${f.title.replace(/[^\w .()-]/g, '_')}.pdf"`).send(bytes);
  });

  app.delete('/api/affichage/files/:id', auth, role('admin'), (req, res) => {
    const f = fileOf(req);
    // Archivé, pas supprimé : les prises de connaissance restent une preuve.
    q.run("UPDATE company_files SET archived_at = datetime('now') WHERE id = ?", f.id);
    audit(req, 'affichage.archive', { id: f.id });
    res.json({ ok: true });
  });

  app.post('/api/affichage/files/:id/ack', auth, (req, res) => {
    const f = fileOf(req);
    if (!JSON.parse(f.meta || '{}').ack) throw bad('Aucune prise de connaissance demandée pour ce document');
    q.run('INSERT OR IGNORE INTO company_file_acks (file_id, user_id, at, ip) VALUES (?,?,?,?)', f.id, req.user.id, clock().toISOString(), req.ip);
    audit(req, 'affichage.ack', { id: f.id, sha256: f.sha256 });
    res.json({ ok: true });
  });

  app.get('/api/affichage/files/:id/acks', auth, role('admin'), (req, res) => {
    const f = fileOf(req);
    const acks = q.all('SELECT user_id, at FROM company_file_acks WHERE file_id = ?', f.id);
    res.json(usersOf(req.user.company_id).map((u) => ({ name: `${u.first_name} ${String(u.last_name).toUpperCase()}`, at: acks.find((a) => a.user_id === u.id)?.at || null })));
  });

  app.get('/api/affichage/panneau.pdf', auth, async (req, res, next) => {
    try {
      const { c, items, others } = build(req);
      const docs = [...items.filter((it) => it.kind === 'document').flatMap((it) => it.docs.map((d) => d.title)), ...others.map((d) => d.title)];
      const buf = await Logo.apply(c.id, await A.renderPanneau({ company: c, items: items.filter((it) => it.kind === 'info'), docs, date: R.localDate(clock()) }));
      res.set('Content-Type', 'application/pdf').set('Content-Disposition', 'attachment; filename="affichage-obligatoire.pdf"').send(buf);
    } catch (err) { next(err); }
  });
}

module.exports = { register };
