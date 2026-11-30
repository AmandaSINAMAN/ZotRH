'use strict';
// Mutuelle d'entreprise : fiche d'information, demande d'affiliation ou de dispense par le salarié
// (avec justificatif), signature électronique, puis dossier prêt à transmettre à l'organisme par le service RH.

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { PDFDocument } = require('pdf-lib');
const { encrypt, decrypt, encryptBuffer, decryptBuffer, sha256, verifyPassword, token } = require('../lib/secret');
const M = require('../lib/mutuelle');
const R = require('../lib/reunion');

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const str = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

/** Convertit un justificatif (PDF, JPEG ou PNG) en PDF. */
async function toPdf(buf, type) {
  if (type === 'application/pdf') {
    if (buf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Fichier PDF invalide');
    return buf;
  }
  const pdf = await PDFDocument.create();
  const img = type === 'image/png' ? await pdf.embedPng(buf) : await pdf.embedJpg(buf);
  const scale = Math.min(555 / img.width, 802 / img.height, 1);
  const page = pdf.addPage([595, 842]);
  page.drawImage(img, { x: (595 - img.width * scale) / 2, y: 842 - 20 - img.height * scale, width: img.width * scale, height: img.height * scale });
  return Buffer.from(await pdf.save());
}

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, clock, storeDocument, vaultPath } = ctx;
  const today = () => R.localDate(clock());
  const infoOf = (c) => { try { return JSON.parse(c.mutuelle_info || '{}'); } catch { return {}; } };
  const company = (req) => q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
  const notice = (companyId) => q.get("SELECT id, title, uploaded_at FROM company_files WHERE company_id = ? AND category = 'mutuelle_notice' AND archived_at IS NULL ORDER BY id DESC LIMIT 1", companyId);
  const me = (req) => {
    const e = req.user.employee_id && q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', req.user.employee_id, req.user.company_id);
    if (!e) throw bad('Réservé aux comptes rattachés à un salarié');
    return e;
  };
  const ownRequest = (req) => {
    const r = q.get('SELECT * FROM mutuelle_requests WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!r || r.employee_id !== req.user.employee_id) throw new HttpError(404, 'Demande introuvable');
    return r;
  };
  const details = (r) => (r.details_enc ? JSON.parse(decrypt(r.details_enc)) : {});
  /** Date d'effet proposée : embauche si elle est récente, sinon le 1er du mois suivant. */
  function defaultEffective(e) {
    const t = today();
    if (e.start_date && e.start_date >= R.addDays(t, -31)) return e.start_date;
    const [y, m] = t.split('-').map(Number);
    return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  }
  function publicInfo(c) {
    const i = infoOf(c);
    const share = M.employeeShareCents(c);
    return {
      organisme: i.organisme || null, contrat: i.contrat || null, garanties: i.garanties || '', contact_phone: i.contact_phone || '', contact_email: i.contact_email || '',
      site_url: /^https:\/\//.test(i.site_url || '') ? i.site_url : '', formulas: Array.isArray(i.formulas) ? i.formulas : [],
      cotisation_cents: c.mutuelle_cents, employer_pct: c.mutuelle_employer_pct ?? 50, employee_share_cents: share,
      employer_share_cents: c.mutuelle_cents == null ? null : c.mutuelle_cents - share, notice: notice(c.id) || null,
    };
  }

  // ---------- Espace salarié ----------
  app.get('/api/mutuelle', auth, (req, res) => {
    const e = me(req), c = company(req), info = infoOf(c);
    const cases = Object.entries(M.CASES)
      .filter(([k, x]) => !x.acte || !info.dispenses_acte || info.dispenses_acte.includes(k))
      .map(([k, x]) => ({ key: k, label: x.label, ref: x.ref, proof: x.proof, until: x.until || null, annual: Boolean(x.annual), unavailable: M.checkCase(k, e, c, info) }));
    const requests = q.all(`SELECT id, kind, dispense_case, effective_date, coverage_until, formula, status, document_id, proof_document_id, proof_valid_until, submitted_at, transmitted_at
      FROM mutuelle_requests WHERE employee_id = ? AND status != 'cancelled' ORDER BY id DESC`, e.id);
    res.json({ info: publicInfo(c), status: e.mutuelle, cases, relations: M.RELATIONS, requests, default_effective: defaultEffective(e),
      employee: { contract_type: e.contract_type, start_date: e.start_date, end_date: e.end_date } });
  });

  app.get('/api/mutuelle/notice', auth, (req, res) => {
    const f = q.get("SELECT * FROM company_files WHERE company_id = ? AND category = 'mutuelle_notice' AND archived_at IS NULL ORDER BY id DESC LIMIT 1", req.user.company_id);
    if (!f) throw new HttpError(404, 'Aucune notice déposée');
    const bytes = decryptBuffer(fs.readFileSync(vaultPath(f.storage_key)));
    if (sha256(bytes) !== f.sha256) throw new HttpError(500, 'Intégrité du document compromise');
    res.set('Content-Type', f.mime).set('Cache-Control', 'no-store').set('Content-Disposition', `attachment; filename="${f.title.replace(/[^\w .()-]/g, '_')}.pdf"`).send(bytes);
  });

  app.post('/api/mutuelle/requests', auth, (req, res) => {
    const e = me(req), c = company(req), info = infoOf(c), b = req.body || {};
    if (!['affiliation', 'dispense'].includes(b.kind)) throw bad('Choisissez : adhérer ou demander une dispense');
    const open = q.get("SELECT id FROM mutuelle_requests WHERE employee_id = ? AND status = 'submitted'", e.id);
    if (open) throw bad("Une demande est déjà en cours de traitement par le service RH");
    const d = {};
    let fields;
    if (b.kind === 'affiliation') {
      if (e.mutuelle === 'adherent') throw bad('Vous êtes déjà affilié(e) à la mutuelle');
      const eff = isDate(b.effective_date) ? b.effective_date : defaultEffective(e);
      const formulas = Array.isArray(info.formulas) ? info.formulas.map((f) => f.label) : [];
      if (b.formula && formulas.length && !formulas.includes(b.formula)) throw bad('Formule inconnue');
      const ben = Array.isArray(b.beneficiaries) ? b.beneficiaries.slice(0, 10) : [];
      d.beneficiaries = ben.map((x) => {
        if (!M.RELATIONS[x.relation] || !str(x.first_name, 60) || !str(x.last_name, 60)) throw bad('Ayant droit incomplet (lien, prénom, nom)');
        if (x.birth_date && !isDate(x.birth_date)) throw bad('Date de naissance invalide');
        return { relation: x.relation, first_name: str(x.first_name, 60), last_name: str(x.last_name, 60), birth_date: x.birth_date || null };
      });
      d.previous = e.mutuelle;
      fields = { effective_date: eff, formula: str(b.formula, 80) || null, dispense_case: null, coverage_until: null };
    } else {
      const err = M.checkCase(b.dispense_case, e, c, info);
      if (err) throw bad(err);
      const k = M.CASES[b.dispense_case];
      if (k.until && !isDate(b.coverage_until)) throw bad(`Indiquez la date : ${k.until.toLowerCase()}`);
      if (b.coverage_until && b.coverage_until < today()) throw bad('Cette date est déjà passée');
      d.organisme_autre = str(b.organisme_autre, 120);
      fields = { effective_date: today(), formula: null, dispense_case: b.dispense_case, coverage_until: k.until ? b.coverage_until : null };
    }
    d.comment = str(b.comment, 500);
    q.run("UPDATE mutuelle_requests SET status = 'cancelled' WHERE employee_id = ? AND status = 'draft'", e.id);
    const r = q.run(`INSERT INTO mutuelle_requests (company_id, employee_id, kind, dispense_case, effective_date, coverage_until, formula, details_enc)
      VALUES (?,?,?,?,?,?,?,?)`, c.id, e.id, b.kind, fields.dispense_case, fields.effective_date, fields.coverage_until, fields.formula, encrypt(JSON.stringify(d)));
    res.status(201).json({ id: Number(r.lastInsertRowid), needs_proof: b.kind === 'dispense' && M.CASES[b.dispense_case].proof });
  });

  app.put('/api/mutuelle/requests/:id/proof', auth, express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '8mb' }), async (req, res, next) => {
    try {
      const r = ownRequest(req);
      if (r.status !== 'draft' || r.kind !== 'dispense') throw bad('Justificatif non attendu pour cette demande');
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Fichier attendu : PDF, JPEG ou PNG (8 Mo maximum)');
      let pdf;
      try { pdf = await toPdf(req.body, req.get('content-type').split(';')[0]); } catch { throw bad('Fichier illisible : envoyez un PDF, une photo JPEG ou PNG'); }
      if (r.proof_document_id) q.run('DELETE FROM documents WHERE id = ? AND employee_id = ?', r.proof_document_id, r.employee_id);
      const id = storeDocument(req, r.employee_id, 'mutuelle', today().slice(0, 7), 'Justificatif de dispense de mutuelle', pdf);
      q.run("UPDATE documents SET first_viewed_at = datetime('now') WHERE id = ?", id);
      q.run('UPDATE mutuelle_requests SET proof_document_id = ? WHERE id = ?', id, r.id);
      res.json({ ok: true, document_id: id });
    } catch (err) { next(err); }
  });

  app.delete('/api/mutuelle/requests/:id', auth, (req, res) => {
    const r = ownRequest(req);
    if (r.status !== 'draft') throw bad('Une demande signée ne peut plus être annulée : contactez le service RH');
    q.run("UPDATE mutuelle_requests SET status = 'cancelled' WHERE id = ?", r.id);
    res.json({ ok: true });
  });

  app.post('/api/mutuelle/requests/:id/sign', auth, async (req, res, next) => {
    try {
      const r = ownRequest(req), e = me(req), c = company(req), info = infoOf(c);
      if (r.status !== 'draft') throw bad('Demande déjà signée');
      const { password, consent } = req.body || {};
      if (!consent) throw bad('Cochez la case de consentement');
      if (!verifyPassword(password || '', req.user.password_hash)) throw new HttpError(401, 'Mot de passe incorrect');
      const k = r.dispense_case && M.CASES[r.dispense_case];
      if (k && k.proof && !r.proof_document_id) throw bad('Ajoutez votre justificatif avant de signer');
      const signedAt = new Date().toISOString();
      const d = details(r);
      const buf = await M.renderRequest({ kind: r.kind, company: c, info, employee: e, request: { ...r, ...d }, signedAt, signerEmail: req.user.email });
      const title = r.kind === 'affiliation' ? 'Demande d\'affiliation à la mutuelle' : 'Demande de dispense de mutuelle';
      const docId = storeDocument(req, e.id, 'mutuelle', today().slice(0, 7), title, buf);
      const proof = { type: 'Signature électronique simple', at: signedAt, document_sha256: sha256(buf), document_title: title, signer_user_id: req.user.id,
        signer_email: req.user.email, ip: req.ip, user_agent: String(req.get('user-agent') || '').slice(0, 300), authentication: 'session + mot de passe ressaisi' };
      q.run("UPDATE documents SET action = 'sign', action_done_at = ?, action_proof = ?, first_viewed_at = datetime('now') WHERE id = ?", signedAt, JSON.stringify(proof), docId);
      const validUntil = k ? (k.until ? r.coverage_until : k.annual ? R.addDays(today(), 365) : null) : null;
      q.run("UPDATE mutuelle_requests SET status = 'submitted', document_id = ?, submitted_at = ?, proof_valid_until = ? WHERE id = ?", docId, signedAt, validUntil, r.id);
      q.run('UPDATE employees SET mutuelle = ?, mutuelle_proof = ? WHERE id = ?', r.kind === 'affiliation' ? 'adherent' : 'dispense', r.kind === 'affiliation' || !k.proof || r.proof_document_id ? 1 : 0, e.id);
      audit(req, `mutuelle.${r.kind}`, { request: r.id, case: r.dispense_case });
      res.json({ ok: true, document_id: docId });
    } catch (err) { next(err); }
  });

  // ---------- Service RH ----------
  app.get('/api/mutuelle/count', auth, role('admin'), (req, res) => {
    res.json({ to_transmit: q.get("SELECT COUNT(*) AS n FROM mutuelle_requests WHERE company_id = ? AND status = 'submitted'", req.user.company_id).n });
  });

  app.get('/api/mutuelle/admin', auth, role('admin'), (req, res) => {
    const c = company(req), t = today();
    const last = { get: (id) => q.get(`SELECT * FROM mutuelle_requests WHERE employee_id = ? AND status IN ('submitted','transmitted') ORDER BY id DESC LIMIT 1`, id) };
    const rows = q.all("SELECT id, first_name, last_name, contract_type, start_date, end_date, mutuelle, mutuelle_proof FROM employees WHERE company_id = ? AND active = 1 ORDER BY last_name, first_name", c.id)
      .map((e) => {
        const r = last.get(e.id);
        const alerts = [];
        if (e.mutuelle === 'a_traiter') alerts.push(e.start_date && e.start_date >= R.addDays(t, -30) ? 'Nouvel embauché : en attente de sa réponse' : 'Aucune réponse enregistrée');
        if (e.mutuelle === 'dispense' && !r) alerts.push('Dispense sans demande signée dans ZotRH : à faire signer ou à vérifier');
        if (r && r.kind === 'dispense' && r.proof_valid_until && r.proof_valid_until < R.addDays(t, 30)) alerts.push(r.proof_valid_until < t ? `Dispense expirée le ${r.proof_valid_until.split('-').reverse().join('/')}` : `Justificatif à renouveler avant le ${r.proof_valid_until.split('-').reverse().join('/')}`);
        if (e.mutuelle === 'dispense' && !e.mutuelle_proof) alerts.push('Justificatif manquant');
        return { ...e, request: r ? { id: r.id, kind: r.kind, case: r.dispense_case, case_label: r.dispense_case ? M.CASES[r.dispense_case]?.label : null, status: r.status, submitted_at: r.submitted_at, transmitted_at: r.transmitted_at, document_id: r.document_id, proof_document_id: r.proof_document_id, valid_until: r.proof_valid_until } : null, alerts };
      });
    const toTransmit = q.all(`SELECT m.id, m.kind, m.dispense_case, m.effective_date, m.coverage_until, m.formula, m.submitted_at, m.document_id, m.proof_document_id, m.details_enc, e.first_name, e.last_name
      FROM mutuelle_requests m JOIN employees e ON e.id = m.employee_id WHERE m.company_id = ? AND m.status = 'submitted' ORDER BY m.submitted_at`, c.id)
      .map(({ details_enc, ...m }) => { const d = details_enc ? JSON.parse(decrypt(details_enc)) : {}; return { ...m, case_label: m.dispense_case ? M.CASES[m.dispense_case]?.label : null, beneficiaries: d.beneficiaries || [], organisme_autre: d.organisme_autre || '', comment: d.comment || '' }; });
    const info = infoOf(c);
    res.json({ info: publicInfo(c), settings: { ...info, dispenses_acte: info.dispenses_acte || Object.keys(M.CASES).filter((k) => M.CASES[k].acte) },
      acte_cases: Object.entries(M.CASES).filter(([, x]) => x.acte).map(([k, x]) => ({ key: k, label: x.label })), rows, to_transmit: toTransmit });
  });

  app.post('/api/mutuelle/requests/:id/transmitted', auth, role('admin'), (req, res) => {
    const r = q.get("SELECT * FROM mutuelle_requests WHERE id = ? AND company_id = ? AND status = 'submitted'", req.params.id, req.user.company_id);
    if (!r) throw new HttpError(404, 'Demande introuvable ou déjà transmise');
    q.run("UPDATE mutuelle_requests SET status = 'transmitted', transmitted_at = datetime('now'), transmitted_by = ? WHERE id = ?", req.user.id, r.id);
    audit(req, 'mutuelle.transmitted', { request: r.id });
    res.json({ ok: true });
  });

  app.put('/api/mutuelle/settings', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const formulas = (Array.isArray(b.formulas) ? b.formulas : []).slice(0, 6)
      .map((f) => ({ label: str(f.label, 80), cost: str(f.cost, 80) })).filter((f) => f.label);
    const acte = Array.isArray(b.dispenses_acte) ? b.dispenses_acte.filter((k) => M.CASES[k]?.acte) : undefined;
    if (b.site_url && !/^https:\/\//.test(b.site_url)) throw bad("L'adresse du site doit commencer par https://");
    const info = { organisme: str(b.organisme, 120), contrat: str(b.contrat, 60), garanties: str(b.garanties, 3000), contact_phone: str(b.contact_phone, 40),
      contact_email: str(b.contact_email, 120), site_url: str(b.site_url, 300), transmission_email: str(b.transmission_email, 120), formulas, ...(acte ? { dispenses_acte: acte } : {}) };
    q.run('UPDATE companies SET mutuelle_info = ? WHERE id = ?', JSON.stringify(info), req.user.company_id);
    audit(req, 'mutuelle.settings', {});
    res.json({ ok: true });
  });

  app.put('/api/mutuelle/notice', auth, role('admin'), express.raw({ type: 'application/pdf', limit: '15mb' }), (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString() !== '%PDF-') throw bad('Fichier PDF attendu');
    const key = `${req.user.company_id}/${token()}.bin`;
    fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
    fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
    q.run("UPDATE company_files SET archived_at = datetime('now') WHERE company_id = ? AND category = 'mutuelle_notice' AND archived_at IS NULL", req.user.company_id);
    q.run("INSERT INTO company_files (company_id, category, title, storage_key, mime, size_bytes, sha256, uploaded_by) VALUES (?, 'mutuelle_notice', ?, ?, 'application/pdf', ?, ?, ?)",
      req.user.company_id, str(req.query.title, 120) || 'Notice de la mutuelle', key, buf.length, sha256(buf), req.user.id);
    audit(req, 'mutuelle.notice', { size: buf.length });
    res.status(201).json({ ok: true });
  });
}

module.exports = { register, toPdf };
