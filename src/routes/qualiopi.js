'use strict';
// Qualiopi complet : les 32 indicateurs du référentiel national qualité, avec statut, responsable, notes et preuves.
// Les indicateurs liés au personnel et à la veille (17, 20, 21, 22, 23, 26) sont recalculés à chaque ouverture
// à partir des données de ZotRH (Suivi RH, entretiens, veille) : ils se mettent à jour tout seuls.

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const Q = require('../lib/qualiopi');
const R = require('../lib/reunion');
const { encryptBuffer, decryptBuffer, token } = require('../lib/secret');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock, synthese, ccnState, vaultPath } = ctx;
  const today = () => R.localDate(clock());
  db.exec(`CREATE TABLE IF NOT EXISTS qualiopi_items (
      company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, indicator INTEGER NOT NULL,
      status TEXT, owner TEXT, note TEXT, updated_by INTEGER, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (company_id, indicator));
    CREATE TABLE IF NOT EXISTS qualiopi_proofs (
      id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, indicator INTEGER NOT NULL,
      title TEXT NOT NULL, url TEXT, file_key TEXT, mime TEXT, size_bytes INTEGER, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));`);
  try { db.exec('ALTER TABLE companies ADD COLUMN qualiopi_cfg TEXT'); } catch { /* déjà présente */ }
  const cfgOf = (c) => { let x = {}; try { x = JSON.parse(c.qualiopi_cfg || '{}'); } catch { x = {}; } return { scopes: x.scopes || {}, referents: x.referents || {}, audit_date: x.audit_date || null }; };
  const company = (id) => q.get('SELECT * FROM companies WHERE id = ?', id);

  function build(companyId) {
    const c = company(companyId), cfg = cfgOf(c);
    const name = (id) => { const e = id && q.get('SELECT first_name, last_name FROM employees WHERE id = ? AND company_id = ?', Number(id), companyId); return e ? `${e.first_name} ${e.last_name}` : null; };
    const referents = Object.fromEntries(Object.keys(Q.REFERENTS).map((k) => [k, name(cfg.referents[k])]));
    let upd = null; try { upd = JSON.parse(fs.readFileSync(process.env.ZOTRH_UPDATE_STATUS || '/var/lib/zotrh/maj-auto.json', 'utf8')); } catch { upd = null; }
    const conv = ccnState ? ccnState(companyId) : null;
    const auto = Q.autoEval({ synthese: synthese(companyId), referents,
      veille: { convention_checked_at: conv?.error ? null : conv?.checked_at || null, engine_ok: Boolean(upd && upd.result !== 'echec' && Date.now() - Date.parse(upd.date) < 3 * 86400000) } }, today());
    const saved = Object.fromEntries(q.all('SELECT * FROM qualiopi_items WHERE company_id = ?', companyId).map((r) => [r.indicator, r]));
    const proofs = q.all('SELECT id, indicator, title, url, file_key IS NOT NULL AS has_file, mime, created_at FROM qualiopi_proofs WHERE company_id = ? ORDER BY id', companyId);
    const items = Q.INDICATEURS.map((i) => {
      const s = saved[i.n], applicable = !i.scope || Boolean(cfg.scopes[i.scope]);
      const a = auto[i.n];
      // Statut : choix de l'administrateur, sinon proposition automatique ; hors champ d'activité : non concerné
      const status = !applicable ? 'non_concerne' : s?.status || a?.status || 'a_faire';
      return { ...i, applicable, status, manual: Boolean(s?.status), auto: a || null, owner: s?.owner || '', note: s?.note || '', updated_at: s?.updated_at || null,
        proofs: proofs.filter((p) => p.indicator === i.n).map((p) => ({ ...p, has_file: Boolean(p.has_file) })) };
    });
    const app_ = items.filter((x) => x.applicable);
    return { criteres: Q.CRITERES, scopes: Q.SCOPES, statuts: Q.STATUTS, referents_labels: Q.REFERENTS, cfg, referents, items,
      summary: { applicable: app_.length, conforme: app_.filter((x) => x.status === 'conforme').length, en_cours: app_.filter((x) => x.status === 'en_cours').length, a_faire: app_.filter((x) => x.status === 'a_faire').length },
      employees: q.all('SELECT id, first_name, last_name FROM employees WHERE company_id = ? AND active = 1 ORDER BY last_name', companyId) };
  }

  app.get('/api/qualiopi/referentiel', auth, role('admin'), (req, res) => res.json(build(req.user.company_id)));
  app.put('/api/qualiopi/config', auth, role('admin'), (req, res) => {
    const b = req.body || {}, c = company(req.user.company_id), cur = cfgOf(c);
    const scopes = Object.fromEntries(Object.keys(Q.SCOPES).map((k) => [k, Boolean(b.scopes?.[k] ?? cur.scopes[k])]));
    const referents = Object.fromEntries(Object.keys(Q.REFERENTS).map((k) => {
      const v = b.referents?.[k] === undefined ? cur.referents[k] : b.referents[k];
      return [k, v && q.get('SELECT 1 FROM employees WHERE id = ? AND company_id = ?', Number(v), c.id) ? Number(v) : null];
    }));
    const auditDate = b.audit_date === undefined ? cur.audit_date : (/^\d{4}-\d{2}-\d{2}$/.test(b.audit_date || '') ? b.audit_date : null);
    q.run('UPDATE companies SET qualiopi_cfg = ? WHERE id = ?', JSON.stringify({ scopes, referents, audit_date: auditDate }), c.id);
    audit(req, 'qualiopi.config', null);
    res.json(build(c.id));
  });
  app.put('/api/qualiopi/indicateurs/:n', auth, role('admin'), (req, res) => {
    const n = Number(req.params.n), b = req.body || {};
    if (!Q.INDICATEURS.some((i) => i.n === n)) throw new HttpError(404, 'Indicateur inconnu');
    if (b.status && !Q.STATUTS[b.status]) throw bad('Statut inconnu');
    q.run(`INSERT INTO qualiopi_items (company_id, indicator, status, owner, note, updated_by) VALUES (?,?,?,?,?,?)
      ON CONFLICT(company_id, indicator) DO UPDATE SET status = excluded.status, owner = excluded.owner, note = excluded.note, updated_by = excluded.updated_by, updated_at = datetime('now')`,
    req.user.company_id, n, b.status || null, String(b.owner || '').slice(0, 80) || null, String(b.note || '').slice(0, 2000) || null, req.user.id);
    audit(req, 'qualiopi.indicateur', { n, status: b.status || 'auto' });
    res.json({ ok: true });
  });
  // Preuve : lien (URL ou emplacement) ou fichier (PDF, image, Word, Excel)
  app.post('/api/qualiopi/indicateurs/:n/preuves', auth, role('admin'), express.raw({ type: () => true, limit: '15mb' }), (req, res) => {
    const n = Number(req.params.n);
    if (!Q.INDICATEURS.some((i) => i.n === n)) throw new HttpError(404, 'Indicateur inconnu');
    const title = String(req.query.title || '').trim().slice(0, 160);
    if (!title) throw bad('Titre de la preuve manquant');
    const url = String(req.query.url || '').trim().slice(0, 500) || null;
    let key = null, mime = null, size = null;
    if (Buffer.isBuffer(req.body) && req.body.length) {
      key = `${req.user.company_id}/qualiopi-${token()}.bin`;
      fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
      fs.writeFileSync(vaultPath(key), encryptBuffer(req.body), { mode: 0o600 });
      mime = String(req.get('content-type') || 'application/octet-stream').split(';')[0].slice(0, 100); size = req.body.length;
    } else if (!url) throw bad('Ajoutez un fichier ou un lien');
    const r = q.run('INSERT INTO qualiopi_proofs (company_id, indicator, title, url, file_key, mime, size_bytes, created_by) VALUES (?,?,?,?,?,?,?,?)', req.user.company_id, n, title, url, key, mime, size, req.user.id);
    audit(req, 'qualiopi.preuve', { n, id: Number(r.lastInsertRowid) });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  const proofOf = (req) => { const p = q.get('SELECT * FROM qualiopi_proofs WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id); if (!p) throw new HttpError(404, 'Preuve introuvable'); return p; };
  app.get('/api/qualiopi/preuves/:id/file', auth, role('admin'), (req, res) => {
    const p = proofOf(req);
    if (!p.file_key) throw new HttpError(404, 'Pas de fichier pour cette preuve');
    res.set('Content-Type', p.mime || 'application/octet-stream').set('Cache-Control', 'no-store')
      .set('Content-Disposition', `attachment; filename="${p.title.replace(/[^\w .()-]/g, '_')}"`).send(decryptBuffer(fs.readFileSync(vaultPath(p.file_key))));
  });
  app.delete('/api/qualiopi/preuves/:id', auth, role('admin'), (req, res) => {
    const p = proofOf(req);
    if (p.file_key) fs.rmSync(vaultPath(p.file_key), { force: true });
    q.run('DELETE FROM qualiopi_proofs WHERE id = ?', p.id);
    audit(req, 'qualiopi.preuve.delete', { id: p.id });
    res.json({ ok: true });
  });
  // Tableau de bord exportable (CSV) pour préparer l'audit
  app.get('/api/qualiopi/referentiel.csv', auth, role('admin'), (req, res) => {
    const d = build(req.user.company_id);
    const cell = (x) => { const s = String(x ?? ''); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [['Critère', 'Indicateur', 'Libellé', 'Statut', 'Responsable', 'Notes', 'Éléments ZotRH', 'Preuves'].join(';'),
      ...d.items.map((i) => [i.critere, i.n, i.label, Q.STATUTS[i.status], i.owner, i.note, (i.auto?.evidence || []).join(' | '), i.proofs.map((p) => p.title).join(' | ')].map(cell).join(';'))];
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="qualiopi-indicateurs.csv"').send('﻿' + lines.join('\r\n'));
  });
}

module.exports = { register };
