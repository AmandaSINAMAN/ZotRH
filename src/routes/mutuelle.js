'use strict';
const Logo = require('../lib/logo');
// Mutuelle d'entreprise : fiche et documents de la mutuelle (déposés par l'administrateur, avec accusé de
// réception), demande d'affiliation (couverture, option, informations et pièces demandées par l'organisme)
// ou de dispense (cas légaux, justificatif), signature électronique, dossier complet à transmettre,
// lettre de résiliation de la mutuelle personnelle et attestation d'affiliation.

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { PDFDocument } = require('pdf-lib');
const { encrypt, decrypt, encryptBuffer, decryptBuffer, sha256, verifyPassword, token } = require('../lib/secret');
const { checkNir } = require('../lib/dsngen');
const M = require('../lib/mutuelle');
const R = require('../lib/reunion');

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const str = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');
const list = (a, n, map) => (Array.isArray(a) ? a.slice(0, n).map(map).filter(Boolean) : []);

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
  const readDoc = (id) => {
    const d = q.get('SELECT storage_key, sha256 FROM documents WHERE id = ?', id);
    if (!d) return null;
    const b = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
    if (sha256(b) !== d.sha256) throw new HttpError(500, 'Intégrité du document compromise');
    return b;
  };
  const sendPdf = (res, buf, name) => res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store').set('Content-Disposition', `attachment; filename="${name}"`).send(buf);
  /** Date d'effet proposée : embauche si elle est récente, sinon le 1er du mois suivant. */
  function defaultEffective(e) {
    const t = today();
    if (e.start_date && e.start_date >= R.addDays(t, -31)) return e.start_date;
    const [y, m] = t.split('-').map(Number);
    return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  }
  /** Pièces demandées à l'adhésion selon la couverture et l'option choisies. */
  function piecesFor(info, d) {
    const ben = d.beneficiaries || [];
    return (info.pieces || []).map((p, i) => ({ ...p, index: i, required: p.when === 'toujours' || (p.when === 'ayants' && ben.length > 0)
      || (p.when === 'enfants' && ben.some((b) => b.relation === 'enfant')) || (p.when === 'conjoint' && ben.some((b) => b.relation === 'conjoint'))
      || (p.when === 'option' && Boolean(d.option)) }));
  }

  // ---------- Documents de la mutuelle (notice, garanties, DUE, bulletin, modèles…) ----------
  const docs = (companyId) => q.all("SELECT id, title, meta, uploaded_at FROM company_files WHERE company_id = ? AND category = 'mutuelle_doc' AND archived_at IS NULL ORDER BY id", companyId)
    .map((f) => ({ ...f, meta: JSON.parse(f.meta || '{}') }));
  const docOf = (req) => {
    const f = q.get("SELECT * FROM company_files WHERE id = ? AND company_id = ? AND category = 'mutuelle_doc' AND archived_at IS NULL", req.params.id, req.user.company_id);
    if (!f) throw new HttpError(404, 'Document introuvable');
    return f;
  };
  function docList(req, admin) {
    const users = q.all('SELECT u.id FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.company_id = ? AND e.active = 1', req.user.company_id).map((u) => u.id);
    return docs(req.user.company_id).filter((d) => admin || d.meta.visible !== false).map((d) => {
      const acks = q.all('SELECT user_id, at FROM company_file_acks WHERE file_id = ?', d.id);
      return { id: d.id, title: d.title, type: d.meta.type || 'autre', type_label: M.DOC_TYPES[d.meta.type] || M.DOC_TYPES.autre, ack_required: Boolean(d.meta.ack),
        visible: d.meta.visible !== false, uploaded_at: d.uploaded_at, acked_at: acks.find((a) => a.user_id === req.user.id)?.at || null,
        ...(admin ? { ack_count: acks.filter((a) => users.includes(a.user_id)).length, ack_total: users.length } : {}) };
    });
  }
  function storeCompanyFile(req, buf, title, meta) {
    const key = `${req.user.company_id}/${token()}.bin`;
    fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
    fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
    return Number(q.run("INSERT INTO company_files (company_id, category, title, storage_key, mime, size_bytes, sha256, meta, uploaded_by) VALUES (?, 'mutuelle_doc', ?, ?, 'application/pdf', ?, ?, ?, ?)",
      req.user.company_id, title, key, buf.length, sha256(buf), JSON.stringify(meta), req.user.id).lastInsertRowid);
  }

  app.get('/api/mutuelle/documents/:id', auth, (req, res) => {
    const f = docOf(req);
    if (req.user.role !== 'admin' && JSON.parse(f.meta || '{}').visible === false) throw new HttpError(404, 'Document introuvable');
    const bytes = decryptBuffer(fs.readFileSync(vaultPath(f.storage_key)));
    if (sha256(bytes) !== f.sha256) throw new HttpError(500, 'Intégrité du document compromise');
    sendPdf(res, bytes, `${f.title.replace(/[^\w .()-]/g, '_')}.pdf`);
  });
  app.post('/api/mutuelle/documents/:id/ack', auth, (req, res) => {
    const f = docOf(req);
    if (!JSON.parse(f.meta || '{}').ack) throw bad('Aucun accusé de réception demandé pour ce document');
    q.run('INSERT OR IGNORE INTO company_file_acks (file_id, user_id, at, ip) VALUES (?,?,?,?)', f.id, req.user.id, clock().toISOString(), req.ip);
    audit(req, 'mutuelle.doc_ack', { id: f.id, sha256: f.sha256 });
    res.json({ ok: true });
  });
  app.post('/api/mutuelle/documents', auth, role('admin'), express.raw({ type: 'application/pdf', limit: '20mb' }), (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString() !== '%PDF-') throw bad('Fichier PDF attendu');
    const type = M.DOC_TYPES[req.query.type] ? req.query.type : 'autre';
    const title = str(req.query.title, 150) || M.DOC_TYPES[type];
    if (req.query.replace) {
      const old = docOf({ params: { id: req.query.replace }, user: req.user });
      q.run("UPDATE company_files SET archived_at = datetime('now') WHERE id = ?", old.id);
    }
    const id = storeCompanyFile(req, buf, title, { type, ack: req.query.ack === '1', visible: req.query.visible !== '0' });
    audit(req, 'mutuelle.doc_upload', { id, type });
    res.status(201).json({ id });
  });
  app.delete('/api/mutuelle/documents/:id', auth, role('admin'), (req, res) => {
    const f = docOf(req);
    q.run("UPDATE company_files SET archived_at = datetime('now') WHERE id = ?", f.id); // archivé : les accusés de réception restent une preuve
    audit(req, 'mutuelle.doc_archive', { id: f.id });
    res.json({ ok: true });
  });
  app.get('/api/mutuelle/documents/:id/acks', auth, role('admin'), (req, res) => {
    const f = docOf(req);
    const acks = q.all('SELECT user_id, at FROM company_file_acks WHERE file_id = ?', f.id);
    res.json(q.all(`SELECT u.id, e.first_name, e.last_name FROM users u JOIN employees e ON e.id = u.employee_id WHERE u.company_id = ? AND e.active = 1 ORDER BY e.last_name`, req.user.company_id)
      .map((u) => ({ name: `${u.first_name} ${String(u.last_name).toUpperCase()}`, at: acks.find((a) => a.user_id === u.id)?.at || null })));
  });
  // Compatibilité : ancienne notice unique
  app.get('/api/mutuelle/notice', auth, (req, res) => {
    const f = docs(req.user.company_id).find((d) => d.meta.type === 'notice');
    if (!f) throw new HttpError(404, 'Aucune notice déposée');
    req.params.id = f.id;
    const row = docOf(req);
    sendPdf(res, decryptBuffer(fs.readFileSync(vaultPath(row.storage_key))), 'notice-mutuelle.pdf');
  });
  app.put('/api/mutuelle/notice', auth, role('admin'), express.raw({ type: 'application/pdf', limit: '20mb' }), (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString() !== '%PDF-') throw bad('Fichier PDF attendu');
    for (const d of docs(req.user.company_id).filter((x) => x.meta.type === 'notice')) q.run("UPDATE company_files SET archived_at = datetime('now') WHERE id = ?", d.id);
    storeCompanyFile(req, buf, str(req.query.title, 150) || "Notice d'information", { type: 'notice', ack: false, visible: true });
    res.status(201).json({ ok: true });
  });

  function publicInfo(c, req) {
    const i = infoOf(c);
    const share = M.employeeShareCents(c);
    const notice = docs(c.id).find((d) => d.meta.type === 'notice');
    return {
      organisme: i.organisme || null, contrat: i.contrat || null, garanties: i.garanties || '', contact_phone: i.contact_phone || '', contact_email: i.contact_email || '',
      site_url: /^https:\/\//.test(i.site_url || '') ? i.site_url : '', formulas: Array.isArray(i.formulas) ? i.formulas : [], options: Array.isArray(i.options) ? i.options : [],
      regles: i.regles || '', regime_start: i.regime_start || null, champs: Array.isArray(i.champs) ? i.champs : ['nir', 'adresse', 'telephone', 'email'],
      cotisation_cents: c.mutuelle_cents, employer_pct: c.mutuelle_employer_pct ?? 50, employee_share_cents: share,
      employer_share_cents: c.mutuelle_cents == null ? null : c.mutuelle_cents - share, notice: notice ? { id: notice.id, title: notice.title, uploaded_at: notice.uploaded_at } : null,
      documents: req ? docList(req, false) : [],
    };
  }

  // ---------- Espace salarié ----------
  app.get('/api/mutuelle', auth, (req, res) => {
    const e = me(req), c = company(req), info = infoOf(c);
    const cases = Object.entries(M.CASES)
      .filter(([k, x]) => !x.acte || !info.dispenses_acte || info.dispenses_acte.includes(k))
      .map(([k, x]) => ({ key: k, label: x.label, ref: x.ref, proof: x.proof, until: x.until || null, annual: Boolean(x.annual), unavailable: M.checkCase(k, e, c, info) }))
      .filter((x) => x.key !== 'evin' || !x.unavailable || info.regime_start);
    const requests = q.all(`SELECT id, kind, dispense_case, effective_date, coverage_until, formula, status, document_id, proof_document_id, proof_valid_until, submitted_at, transmitted_at
      FROM mutuelle_requests WHERE employee_id = ? AND status != 'cancelled' ORDER BY id DESC`, e.id);
    // Pré-remplissage : identité DSN (NIR, naissance, adresse) et coordonnées du compte
    let id = {}; try { id = e.dsn_identity_enc ? JSON.parse(decrypt(e.dsn_identity_enc)) : {}; } catch { /* identité illisible */ }
    res.json({ info: publicInfo(c, req), status: e.mutuelle, cases, relations: M.RELATIONS, situations: M.SITUATIONS, csp: M.CSP, champs_labels: M.CHAMPS,
      pieces: (info.pieces || []).map((p, i) => ({ ...p, index: i, when_label: M.PIECE_WHEN[p.when] })), requests, default_effective: defaultEffective(e),
      prefill: { nir: id.nir || '', birth_name: id.birth_name || e.last_name, birth_date: id.birth_date || e.birth_date || '', adresse: id.address || '', cp: id.postcode || '', ville: id.city || '',
        telephone: e.phone_pro || '', email: req.user.email },
      employee: { contract_type: e.contract_type, start_date: e.start_date, end_date: e.end_date, first_name: e.first_name, last_name: e.last_name } });
  });

  app.post('/api/mutuelle/requests', auth, (req, res) => {
    const e = me(req), c = company(req), info = infoOf(c), b = req.body || {};
    if (!['affiliation', 'dispense'].includes(b.kind)) throw bad('Choisissez : adhérer ou demander une dispense');
    const open = q.get("SELECT id FROM mutuelle_requests WHERE employee_id = ? AND status = 'submitted'", e.id);
    if (open) throw bad('Une demande est déjà en cours de traitement par le service RH');
    const d = {};
    let fields;
    if (b.kind === 'affiliation') {
      if (e.mutuelle === 'adherent') throw bad('Vous êtes déjà affilié(e) à la mutuelle');
      const eff = isDate(b.effective_date) ? b.effective_date : defaultEffective(e);
      const formulas = Array.isArray(info.formulas) ? info.formulas.map((f) => f.label) : [];
      if (b.formula && formulas.length && !formulas.includes(b.formula)) throw bad('Couverture inconnue');
      const options = Array.isArray(info.options) ? info.options.map((f) => f.label) : [];
      if (b.option && !options.includes(b.option)) throw bad('Option inconnue');
      d.option = b.option || null;
      d.beneficiaries = list(b.beneficiaries, 10, (x) => {
        if (!M.RELATIONS[x.relation] || !str(x.first_name, 60) || !str(x.last_name, 60)) throw bad('Ayant droit incomplet (lien, prénom, nom)');
        if (x.birth_date && !isDate(x.birth_date)) throw bad('Date de naissance invalide');
        const nir = x.nir ? checkNir(x.nir) : null;
        if (x.nir && !nir) throw bad(`N° de sécurité sociale invalide pour ${str(x.first_name, 60)}`);
        return { relation: x.relation, first_name: str(x.first_name, 60), last_name: str(x.last_name, 60), birth_date: x.birth_date || null, csp: M.CSP.includes(x.csp) ? x.csp : null, nir };
      });
      const champs = publicInfo(c).champs, i = b.infos || {};
      const nir = i.nir ? checkNir(i.nir) : null;
      if (i.nir && !nir) throw bad('Votre n° de sécurité sociale est invalide (13 chiffres et la clé)');
      if (champs.includes('nir') && !nir) throw bad('Votre n° de sécurité sociale est demandé par la mutuelle');
      if (champs.includes('adresse') && (!str(i.adresse, 160) || !str(i.cp, 10) || !str(i.ville, 80))) throw bad('Votre adresse complète est demandée par la mutuelle');
      if (champs.includes('situation') && !M.SITUATIONS.includes(i.situation)) throw bad('Indiquez votre situation familiale');
      if (champs.includes('csp') && !M.CSP.includes(i.csp)) throw bad('Indiquez votre catégorie socioprofessionnelle');
      d.infos = { nir, birth_name: str(i.birth_name, 80), birth_date: isDate(i.birth_date) ? i.birth_date : null, adresse: str(i.adresse, 160), cp: str(i.cp, 10), ville: str(i.ville, 80),
        telephone: str(i.telephone, 30), email: str(i.email, 120), situation: M.SITUATIONS.includes(i.situation) ? i.situation : null, csp: M.CSP.includes(i.csp) ? i.csp : null,
        enfants: i.enfants === '' || i.enfants == null ? null : Math.max(0, Math.min(20, Number(i.enfants) || 0)) };
      d.previous = e.mutuelle;
      d.pieces = {};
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
    res.status(201).json({ id: Number(r.lastInsertRowid), needs_proof: b.kind === 'dispense' && M.CASES[b.dispense_case].proof,
      pieces: b.kind === 'affiliation' ? piecesFor(info, d) : [] });
  });

  const rawFile = express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '8mb' });
  async function filePdf(req) {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Fichier attendu : PDF, JPEG ou PNG (8 Mo maximum)');
    try { return await toPdf(req.body, req.get('content-type').split(';')[0]); } catch { throw bad('Fichier illisible : envoyez un PDF, une photo JPEG ou PNG'); }
  }
  app.put('/api/mutuelle/requests/:id/proof', auth, rawFile, async (req, res, next) => {
    try {
      const r = ownRequest(req);
      if (r.status !== 'draft' || r.kind !== 'dispense') throw bad('Justificatif non attendu pour cette demande');
      const pdf = await filePdf(req);
      if (r.proof_document_id) q.run('DELETE FROM documents WHERE id = ? AND employee_id = ?', r.proof_document_id, r.employee_id);
      const id = storeDocument(req, r.employee_id, 'mutuelle', today().slice(0, 7), 'Justificatif de dispense de mutuelle', pdf);
      q.run("UPDATE documents SET first_viewed_at = datetime('now') WHERE id = ?", id);
      q.run('UPDATE mutuelle_requests SET proof_document_id = ? WHERE id = ?', id, r.id);
      res.json({ ok: true, document_id: id });
    } catch (err) { next(err); }
  });
  // Pièces demandées par la mutuelle (pièce d'identité, attestation de sécurité sociale, RIB, mandat SEPA…)
  app.put('/api/mutuelle/requests/:id/pieces/:index', auth, rawFile, async (req, res, next) => {
    try {
      const r = ownRequest(req), info = infoOf(company(req));
      if (r.status !== 'draft' || r.kind !== 'affiliation') throw bad('Pièce non attendue pour cette demande');
      const p = (info.pieces || [])[Number(req.params.index)];
      if (!p) throw bad('Pièce inconnue');
      const pdf = await filePdf(req);
      const d = details(r);
      d.pieces = d.pieces || {};
      if (d.pieces[req.params.index]) q.run('DELETE FROM documents WHERE id = ? AND employee_id = ?', d.pieces[req.params.index], r.employee_id);
      const id = storeDocument(req, r.employee_id, 'mutuelle', today().slice(0, 7), `Mutuelle - ${p.label}`.slice(0, 120), pdf);
      q.run("UPDATE documents SET first_viewed_at = datetime('now') WHERE id = ?", id);
      d.pieces[req.params.index] = id;
      q.run('UPDATE mutuelle_requests SET details_enc = ? WHERE id = ?', encrypt(JSON.stringify(d)), r.id);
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
      const { password, consent, mention } = req.body || {};
      if (!consent) throw bad('Cochez la case de consentement');
      if (!require('../lib/protection').mentionOk(mention)) throw bad('Recopiez la mention « Lu et approuvé »');
      if (!verifyPassword(password || '', req.user.password_hash)) throw new HttpError(401, 'Mot de passe incorrect');
      const k = r.dispense_case && M.CASES[r.dispense_case];
      if (k && k.proof && !r.proof_document_id) throw bad('Ajoutez votre justificatif avant de signer');
      const signedAt = new Date().toISOString();
      const d = details(r);
      const pcs = r.kind === 'affiliation' ? piecesFor(info, d) : [];
      const missing = pcs.filter((p) => p.required && !(d.pieces || {})[p.index]).map((p) => p.label);
      const buf = await Logo.apply(req.user.company_id, await M.renderRequest({ kind: r.kind, company: c, info, employee: e, signedAt, signerEmail: req.user.email,
        request: { ...r, ...d, regles: info.regles || '', pieces_list: pcs.filter((p) => (d.pieces || {})[p.index]).map((p) => p.label) } }));
      const title = r.kind === 'affiliation' ? 'Demande d\'affiliation à la mutuelle' : 'Demande de dispense de mutuelle';
      const docId = storeDocument(req, e.id, 'mutuelle', today().slice(0, 7), title, buf);
      const proof = { type: 'Signature électronique simple', at: signedAt, document_sha256: sha256(buf), document_title: title, signer_user_id: req.user.id,
        signer_email: req.user.email, ip: req.ip, user_agent: String(req.get('user-agent') || '').slice(0, 300), authentication: 'session + mot de passe ressaisi',
        mention: 'Lu et approuvé', mention_date: require('../lib/protection').dateRe(new Date(signedAt)) };
      q.run("UPDATE documents SET action = 'sign', action_done_at = ?, action_proof = ?, first_viewed_at = datetime('now') WHERE id = ?", signedAt, JSON.stringify(proof), docId);
      const validUntil = k ? (k.until ? r.coverage_until : k.annual ? R.addDays(today(), 365) : null) : null;
      d.missing = missing;
      q.run("UPDATE mutuelle_requests SET status = 'submitted', document_id = ?, submitted_at = ?, proof_valid_until = ?, details_enc = ? WHERE id = ?", docId, signedAt, validUntil, encrypt(JSON.stringify(d)), r.id);
      q.run('UPDATE employees SET mutuelle = ?, mutuelle_proof = ? WHERE id = ?', r.kind === 'affiliation' ? 'adherent' : 'dispense', r.kind === 'affiliation' || !k.proof || r.proof_document_id ? 1 : 0, e.id);
      audit(req, `mutuelle.${r.kind}`, { request: r.id, case: r.dispense_case });
      // Parcours d'embauche : le contrat en attente de la mutuelle part au salarié
      for (const h of ctx.mutuelleHooks || []) Promise.resolve().then(() => h(e)).catch(() => {});
      res.json({ ok: true, document_id: docId, missing });
    } catch (err) { next(err); }
  });

  // Dossier complet en un seul PDF : demande signée + justificatif + pièces (pour la mutuelle)
  app.get('/api/mutuelle/requests/:id/dossier.pdf', auth, async (req, res, next) => {
    try {
      const r = q.get('SELECT m.*, e.first_name, e.last_name FROM mutuelle_requests m JOIN employees e ON e.id = m.employee_id WHERE m.id = ? AND m.company_id = ?', req.params.id, req.user.company_id);
      if (!r || (req.user.role !== 'admin' && r.employee_id !== req.user.employee_id)) throw new HttpError(404, 'Demande introuvable');
      if (!r.document_id) throw bad('Demande pas encore signée');
      const d = details(r);
      const out = await PDFDocument.create();
      for (const id of [r.document_id, r.proof_document_id, ...Object.values(d.pieces || {})].filter(Boolean)) {
        const b = readDoc(id);
        if (!b) continue;
        const src = await PDFDocument.load(b, { ignoreEncryption: true });
        for (const pg of await out.copyPages(src, src.getPageIndices())) out.addPage(pg);
      }
      audit(req, 'mutuelle.dossier', { request: r.id });
      sendPdf(res, Buffer.from(await out.save()), `mutuelle-${r.last_name}-${r.first_name}.pdf`.replace(/[^\w.-]/g, '_'));
    } catch (err) { next(err); }
  });

  // Lettre de résiliation de la mutuelle personnelle (adhésion à la mutuelle collective obligatoire)
  app.post('/api/mutuelle/resiliation', auth, async (req, res, next) => {
    try {
      const e = me(req), c = company(req), info = infoOf(c), b = req.body || {};
      if (!str(b.organisme, 120)) throw bad('Nom de votre mutuelle personnelle obligatoire');
      const motif = { collective: `l'adhésion obligatoire au contrat collectif de complémentaire santé de mon employeur (${c.name}${info.organisme ? `, ${info.organisme}` : ''}) à compter du ${M.frDate(isDate(b.date_effet) ? b.date_effet : today())}. Vous trouverez ci-jointe l'attestation de mon employeur certifiant mon adhésion`,
        chatel: "l'article L221-10-1 du Code de la mutualité et L113-15-2 du Code des assurances (résiliation à tout moment après un an d'adhésion)",
        echeance: "l'expiration de la période en cours (échéance annuelle de mon contrat)" }[b.motif] || null;
      if (!motif) throw bad('Motif inconnu');
      const id = (() => { try { return e.dsn_identity_enc ? JSON.parse(decrypt(e.dsn_identity_enc)) : {}; } catch { return {}; } })();
      const adr = str(b.adresse, 200) || [id.address, `${id.postcode || ''} ${id.city || ''}`.trim()].filter(Boolean).join(', ');
      const buf = await M.renderLetter({
        head: [`${e.first_name} ${e.last_name.toUpperCase()}`, ...(adr ? [adr] : [])],
        to: [str(b.organisme, 120), ...(str(b.adresse_organisme, 200) ? [str(b.adresse_organisme, 200)] : [])],
        title: 'Demande de résiliation - lettre recommandée avec accusé de réception',
        paragraphs: [`Le ${M.frDate(today())},`, 'Madame, Monsieur,',
          `J'ai l'honneur de vous informer que je mets fin à mon contrat de complémentaire santé${str(b.contrat, 60) ? ` n° ${str(b.contrat, 60)}` : ''}, à compter du ${M.frDate(isDate(b.date_effet) ? b.date_effet : today())}, en application de ${motif}.`,
          'Je vous remercie de bien vouloir accuser réception de la présente, de me retourner un certificat de radiation et de mettre fin, à cette même date, aux prélèvements ainsi qu\'aux échanges informatiques avec ma caisse de Sécurité sociale.',
          'Je vous prie d\'agréer, Madame, Monsieur, l\'expression de mes salutations distinguées.'],
        sign: [`${e.first_name} ${e.last_name}`, 'Signature :'],
        footer: 'Lettre préparée avec ZotRH. À signer, puis à envoyer en recommandé avec accusé de réception (ou par voie électronique si votre mutuelle le propose).' });
      const docId = storeDocument(req, e.id, 'mutuelle', today().slice(0, 7), 'Lettre de résiliation de ma mutuelle personnelle', buf);
      q.run("UPDATE documents SET first_viewed_at = datetime('now') WHERE id = ?", docId);
      res.json({ ok: true, document_id: docId });
    } catch (err) { next(err); }
  });

  // Attestation d'affiliation au contrat collectif (à joindre à la résiliation)
  app.post('/api/mutuelle/attestation', auth, async (req, res, next) => {
    try {
      const e = me(req), c = company(req), info = infoOf(c);
      if (e.mutuelle !== 'adherent') throw bad("L'attestation est disponible une fois votre adhésion signée");
      const r = q.get("SELECT effective_date FROM mutuelle_requests WHERE employee_id = ? AND kind = 'affiliation' AND status IN ('submitted','transmitted') ORDER BY id DESC LIMIT 1", e.id);
      const since = r?.effective_date || info.regime_start || e.start_date;
      const buf = await M.renderLetter({
        head: [c.name, ...(c.address ? [c.address] : []), ...(c.siret ? [`SIRET ${c.siret}`] : [])],
        title: "Attestation d'affiliation à la complémentaire santé collective obligatoire",
        paragraphs: [`Nous attestons que ${e.first_name} ${e.last_name}, salarié(e) de ${c.name} depuis le ${M.frDate(e.start_date)}, est affilié(e) au contrat collectif à adhésion obligatoire de complémentaire santé souscrit par l'entreprise${info.organisme ? ` auprès de ${info.organisme}` : ''}${info.contrat ? ` (contrat n° ${info.contrat})` : ''}, à compter du ${M.frDate(since)}.`,
          'Cette attestation est délivrée pour servir et valoir ce que de droit, notamment pour la résiliation d\'un contrat de complémentaire santé individuel.'],
        sign: [`Fait le ${M.frDate(today())}`, `Pour ${c.name}, le service RH`],
        footer: "Attestation établie par l'employeur avec ZotRH." });
      const docId = storeDocument(req, e.id, 'mutuelle', today().slice(0, 7), "Attestation d'affiliation à la mutuelle d'entreprise", buf);
      q.run("UPDATE documents SET first_viewed_at = datetime('now') WHERE id = ?", docId);
      audit(req, 'mutuelle.attestation', { employee_id: e.id });
      res.json({ ok: true, document_id: docId });
    } catch (err) { next(err); }
  });

  // ---------- Service RH ----------
  app.get('/api/mutuelle/count', auth, role('admin'), (req, res) => {
    res.json({ to_transmit: q.get("SELECT COUNT(*) AS n FROM mutuelle_requests WHERE company_id = ? AND status = 'submitted'", req.user.company_id).n });
  });

  app.get('/api/mutuelle/admin', auth, role('admin'), (req, res) => {
    const c = company(req), t = today(), info = infoOf(c);
    const last = (id) => q.get(`SELECT * FROM mutuelle_requests WHERE employee_id = ? AND status IN ('submitted','transmitted') ORDER BY id DESC LIMIT 1`, id);
    const rows = q.all('SELECT id, first_name, last_name, contract_type, start_date, end_date, mutuelle, mutuelle_proof FROM employees WHERE company_id = ? AND active = 1 ORDER BY last_name, first_name', c.id)
      .map((e) => {
        const r = last(e.id);
        const alerts = [];
        if (e.mutuelle === 'a_traiter') alerts.push(e.start_date && e.start_date >= R.addDays(t, -30) ? 'Nouvel embauché : en attente de sa réponse' : 'Aucune réponse enregistrée');
        if (e.mutuelle === 'dispense' && !r) alerts.push('Dispense sans demande signée dans ZotRH : à faire signer ou à vérifier');
        if (r && r.kind === 'dispense' && r.proof_valid_until && r.proof_valid_until < R.addDays(t, 30)) alerts.push(r.proof_valid_until < t ? `Dispense expirée le ${M.frDate(r.proof_valid_until)}` : `Justificatif à renouveler avant le ${M.frDate(r.proof_valid_until)}`);
        if (e.mutuelle === 'dispense' && !e.mutuelle_proof) alerts.push('Justificatif manquant');
        if (r && r.kind === 'affiliation' && r.status === 'submitted' && (details(r).missing || []).length) alerts.push(`Pièces manquantes : ${details(r).missing.join(', ')}`);
        return { ...e, request: r ? { id: r.id, kind: r.kind, case: r.dispense_case, case_label: r.dispense_case ? M.CASES[r.dispense_case]?.label : null, status: r.status, submitted_at: r.submitted_at, transmitted_at: r.transmitted_at, document_id: r.document_id, proof_document_id: r.proof_document_id, valid_until: r.proof_valid_until } : null, alerts };
      });
    const toTransmit = q.all(`SELECT m.id, m.kind, m.dispense_case, m.effective_date, m.coverage_until, m.formula, m.submitted_at, m.document_id, m.proof_document_id, m.details_enc, e.first_name, e.last_name
      FROM mutuelle_requests m JOIN employees e ON e.id = m.employee_id WHERE m.company_id = ? AND m.status = 'submitted' ORDER BY m.submitted_at`, c.id)
      .map(({ details_enc, ...m }) => {
        const d = details_enc ? JSON.parse(decrypt(details_enc)) : {};
        return { ...m, case_label: m.dispense_case ? M.CASES[m.dispense_case]?.label : null, beneficiaries: d.beneficiaries || [], option: d.option || null, organisme_autre: d.organisme_autre || '',
          comment: d.comment || '', pieces_count: Object.keys(d.pieces || {}).length, missing: d.missing || [] };
      });
    res.json({ info: publicInfo(c), settings: { ...info, dispenses_acte: info.dispenses_acte || Object.keys(M.CASES).filter((k) => M.CASES[k].acte),
      champs: Array.isArray(info.champs) ? info.champs : ['nir', 'adresse', 'telephone', 'email'], regime_acte: info.regime_acte || 'due' },
    acte_cases: Object.entries(M.CASES).filter(([, x]) => x.acte).map(([k, x]) => ({ key: k, label: x.label })), champs_labels: M.CHAMPS, doc_types: M.DOC_TYPES, piece_when: M.PIECE_WHEN,
    documents: docList(req, true), rows, to_transmit: toTransmit,
    // Historique : toutes les demandes signées (adhésions, dispenses), y compris des salariés sortis
    history: q.all(`SELECT m.id, m.employee_id, m.kind, m.dispense_case, m.status, m.effective_date, m.formula, m.submitted_at, m.transmitted_at, m.proof_valid_until, m.document_id, e.first_name, e.last_name, e.active
      FROM mutuelle_requests m JOIN employees e ON e.id = m.employee_id WHERE m.company_id = ? AND m.submitted_at IS NOT NULL ORDER BY m.submitted_at DESC LIMIT 1000`, c.id)
      .map((m) => ({ ...m, case_label: m.dispense_case ? M.CASES[m.dispense_case]?.label : null })) });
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
    const labels = (a, n) => list(a, n, (f) => (str(f.label, 80) ? { label: str(f.label, 80), cost: str(f.cost, 80) } : null));
    const acte = Array.isArray(b.dispenses_acte) ? b.dispenses_acte.filter((k) => M.CASES[k]?.acte) : undefined;
    if (b.site_url && !/^https:\/\//.test(b.site_url)) throw bad("L'adresse du site doit commencer par https://");
    if (b.regime_start && !isDate(b.regime_start)) throw bad('Date de mise en place invalide');
    const info = { organisme: str(b.organisme, 120), contrat: str(b.contrat, 60), garanties: str(b.garanties, 4000), contact_phone: str(b.contact_phone, 40),
      contact_email: str(b.contact_email, 120), site_url: str(b.site_url, 300), transmission_email: str(b.transmission_email, 120),
      formulas: labels(b.formulas, 6), options: labels(b.options, 6), regles: str(b.regles, 1500),
      regime_start: b.regime_start || '', regime_acte: b.regime_acte === 'accord' ? 'accord' : 'due',
      champs: Array.isArray(b.champs) ? b.champs.filter((k) => M.CHAMPS[k]) : ['nir', 'adresse', 'telephone', 'email'],
      pieces: list(b.pieces, 12, (p) => (str(p.label, 120) ? { label: str(p.label, 120), when: M.PIECE_WHEN[p.when] ? p.when : 'toujours' } : null)),
      ...(acte ? { dispenses_acte: acte } : {}) };
    q.run('UPDATE companies SET mutuelle_info = ? WHERE id = ?', JSON.stringify(info), req.user.company_id);
    audit(req, 'mutuelle.settings', {});
    res.json({ ok: true });
  });
}

module.exports = { register, toPdf };
