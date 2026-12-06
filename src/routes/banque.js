'use strict';
// Coordonnées bancaires dans l'espace salarié : le salarié saisit lui-même son IBAN, appliqué tout de suite.
// Protections contre la fraude au changement de RIB (souvent par piratage de compte) : mot de passe retapé,
// clé de contrôle de l'IBAN vérifiée, IBAN de l'entreprise refusé, 2 changements au plus par 30 jours,
// e-mail de confirmation au salarié et information du service RH, historique conservé.

const express = require('express');

const DOC_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, encrypt, decrypt, normalizeIban, isValidIban, isValidBic, maskIban, storeDocument, push, mail, adminEmails, ibanChanged, verifyPassword } = ctx;

  ctx.db.exec(`CREATE TABLE IF NOT EXISTS iban_requests (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    iban_enc TEXT NOT NULL,
    bic TEXT,
    document_id INTEGER,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    decided_at TEXT,
    decided_by INTEGER,
    note TEXT
  )`);

  const myEmp = (req) => {
    if (!req.user.employee_id) throw bad('Aucune fiche salarié liée à ce compte');
    return q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', req.user.employee_id, req.user.company_id);
  };
  const pendingOf = (empId) => q.get("SELECT * FROM iban_requests WHERE employee_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", empId);
  const companyIban = (companyId) => { try { const c = q.get('SELECT iban_enc FROM companies WHERE id = ?', companyId); return c?.iban_enc ? normalizeIban(decrypt(c.iban_enc)) : null; } catch { return null; } };
  const mask = (enc) => { try { return enc ? maskIban(decrypt(enc)) : null; } catch { return null; } };

  app.get('/api/me/banque', auth, (req, res) => {
    const e = myEmp(req);
    const p = pendingOf(e.id);
    const last = q.get("SELECT status, decided_at, note FROM iban_requests WHERE employee_id = ? AND status != 'pending' ORDER BY id DESC LIMIT 1", e.id);
    res.json({
      iban_masked: mask(e.iban_enc), has_iban: Boolean(e.iban_enc), bic: e.bic || null,
      checked: Boolean(e.iban_enc && e.iban_checked_at), changed_at: e.iban_changed_at || null,
      pending: p ? { id: p.id, iban_masked: mask(p.iban_enc), created_at: p.created_at, has_document: Boolean(p.document_id) } : null,
      last: last || null,
    });
  });

  /** Le salarié enregistre son IBAN : appliqué immédiatement, après contrôle du mot de passe. */
  app.post('/api/me/banque', auth, (req, res) => {
    const e = myEmp(req);
    const b = req.body || {};
    if (!verifyPassword(String(b.password || ''), req.user.password_hash)) throw new HttpError(401, 'Mot de passe incorrect : par sécurité, retapez le mot de passe de votre espace');
    const iban = normalizeIban(b.iban || '');
    const bic = String(b.bic || '').replace(/\s/g, '').toUpperCase() || null;
    if (!isValidIban(iban)) throw bad('IBAN invalide : vérifiez les chiffres (la clé de contrôle ne correspond pas)');
    if (bic && !isValidBic(bic)) throw bad('BIC invalide');
    if (iban === companyIban(req.user.company_id)) throw bad('Cet IBAN est celui de l\'entreprise');
    let old = null; try { old = e.iban_enc ? normalizeIban(decrypt(e.iban_enc)) : null; } catch { old = null; }
    if (old === iban) throw bad('C\'est déjà le compte enregistré');
    const recent = q.get("SELECT COUNT(*) AS n FROM iban_requests WHERE employee_id = ? AND status = 'approved' AND decided_by = ? AND created_at >= datetime('now', '-30 days')", e.id, req.user.id).n;
    if (recent >= 2) throw bad('Vous avez déjà changé de compte deux fois ce mois-ci : par sécurité, contactez le service RH');
    q.run("UPDATE iban_requests SET status = 'replaced', decided_at = datetime('now') WHERE employee_id = ? AND status = 'pending'", e.id);
    const r = q.run("INSERT INTO iban_requests (company_id, employee_id, iban_enc, bic, status, decided_at, decided_by) VALUES (?, ?, ?, ?, 'approved', datetime('now'), ?)", req.user.company_id, e.id, encrypt(iban), bic, req.user.id);
    q.run('UPDATE employees SET iban_enc = ?, bic = ? WHERE id = ?', encrypt(iban), bic, e.id);
    ibanChanged(req, e.id, old, iban, true);
    audit(req, 'banque.saisie_salarie', { employee_id: e.id, iban: maskIban(iban) });
    push?.toRh(req.user.company_id, e.id, { title: 'RIB enregistré', body: `${e.first_name} ${e.last_name} : ${maskIban(iban)}`, url: '/#/salaries', tag: 'securite' });
    res.status(201).json({ id: Number(r.lastInsertRowid), iban_masked: maskIban(iban) });
  });

  /** Le RIB (PDF ou photo) joint à la demande : rangé dans le coffre-fort du salarié. */
  app.post('/api/me/banque/:id/rib', auth, express.raw({ type: DOC_TYPES, limit: '10mb' }), (req, res) => {
    const e = myEmp(req);
    const p = q.get("SELECT * FROM iban_requests WHERE id = ? AND employee_id = ? AND status IN ('pending', 'approved') AND document_id IS NULL", Number(req.params.id), e.id);
    if (!p) throw new HttpError(404, 'Demande introuvable');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Fichier manquant (PDF, PNG ou JPEG)');
    const d = new Date().toISOString().slice(0, 10);
    const id = storeDocument(req, e.id, 'rib', null, `RIB - ${e.first_name} ${e.last_name} (${d.split('-').reverse().join('/')})`, req.body, { notify: false });
    q.run("UPDATE documents SET folder = 'Coordonnées bancaires', mime = ? WHERE id = ?", String(req.headers['content-type'] || 'application/pdf').split(';')[0], id);
    q.run('UPDATE iban_requests SET document_id = ? WHERE id = ?', id, p.id);
    res.status(201).json({ document_id: id });
  });
  app.delete('/api/me/banque/demande', auth, (req, res) => {
    const e = myEmp(req);
    q.run("UPDATE iban_requests SET status = 'cancelled', decided_at = datetime('now') WHERE employee_id = ? AND status = 'pending'", e.id);
    audit(req, 'banque.demande_annulee', { employee_id: e.id });
    res.json({ ok: true });
  });

  // ---------- Côté service RH ----------
  /** IBAN lus automatiquement et jamais vérifiés : effacés, et demandés aux salariés (qui les saisissent avec leur RIB). */
  app.post('/api/banque/iban-a-demander', auth, role('admin'), (req, res) => {
    const emps = q.all('SELECT id, first_name FROM employees WHERE company_id = ? AND active = 1 AND iban_enc IS NOT NULL AND iban_checked_at IS NULL', req.user.company_id);
    let removed = 0;
    for (const e of emps) {
      q.run('UPDATE employees SET iban_enc = NULL, bic = NULL, iban_changed_at = NULL WHERE id = ?', e.id);
      // RIB importés qui n'ont pas permis de confirmer le compte (pas au nom du salarié, ou illisibles) : supprimés.
      // Ceux que le salarié a envoyés lui-même avec sa demande sont gardés.
      for (const d of q.all(`SELECT id, storage_key FROM documents WHERE employee_id = ? AND kind = 'rib' AND (action IS NULL OR action_done_at IS NULL)
          AND id NOT IN (SELECT document_id FROM iban_requests WHERE document_id IS NOT NULL)`, e.id)) {
        try { require('node:fs').rmSync(ctx.vaultPath(d.storage_key), { force: true }); } catch { /* déjà absent */ }
        q.run('DELETE FROM documents WHERE id = ?', d.id); removed++;
      }
      try { q.run("INSERT OR IGNORE INTO employee_requests (company_id, employee_id, field) VALUES (?, ?, 'iban')", req.user.company_id, e.id); } catch { /* table créée au démarrage */ }
      push?.toEmployee(e.id, { title: 'Votre RIB', body: 'Indiquez le compte sur lequel votre salaire doit être versé (Mes coordonnées), avec votre RIB.', url: '/#/mes-coordonnees', tag: 'securite' });
    }
    audit(req, 'banque.iban_demandes', { n: emps.length, rib_supprimes: removed });
    res.json({ cleared: emps.length, removed });
  });

  app.get('/api/banque/demandes', auth, role('admin'), (req, res) => {
    res.json(q.all(`SELECT r.id, r.employee_id, r.iban_enc, r.bic, r.document_id, r.created_at, e.first_name, e.last_name, e.iban_enc AS cur_enc
      FROM iban_requests r JOIN employees e ON e.id = r.employee_id WHERE r.company_id = ? AND r.status = 'pending' ORDER BY r.created_at`, req.user.company_id)
      .map((r) => ({ id: r.id, employee_id: r.employee_id, employee: `${r.first_name} ${String(r.last_name).toUpperCase()}`, iban: (() => { try { return decrypt(r.iban_enc); } catch { return null; } })(),
        bic: r.bic, document_id: r.document_id, created_at: r.created_at, current_masked: mask(r.cur_enc) })));
  });
  app.post('/api/banque/demandes/:id', auth, role('admin'), (req, res) => {
    const p = q.get("SELECT * FROM iban_requests WHERE id = ? AND company_id = ? AND status = 'pending'", Number(req.params.id), req.user.company_id);
    if (!p) throw new HttpError(404, 'Demande introuvable ou déjà traitée');
    const b = req.body || {};
    const e = q.get('SELECT * FROM employees WHERE id = ?', p.employee_id);
    if (b.decision === 'approve') {
      if (!b.verified) throw bad('Confirmez d\'abord que vous avez vérifié la demande avec le salarié');
      const iban = decrypt(p.iban_enc), old = e.iban_enc ? decrypt(e.iban_enc) : null;
      q.run('UPDATE employees SET iban_enc = ?, bic = COALESCE(?, bic) WHERE id = ?', p.iban_enc, p.bic, e.id);
      ibanChanged(req, e.id, old, iban);
      q.run("UPDATE employees SET iban_checked_at = datetime('now') WHERE id = ?", e.id); // vérifié avec le salarié avant validation
      q.run("UPDATE iban_requests SET status = 'approved', decided_at = datetime('now'), decided_by = ? WHERE id = ?", req.user.id, p.id);
      audit(req, 'banque.demande_validee', { employee_id: e.id, iban: maskIban(iban) });
      push?.toEmployee(e.id, { title: 'RIB mis à jour', body: `Votre salaire sera versé sur le compte ${maskIban(iban)}.`, url: '/#/mes-coordonnees', tag: 'securite' });
    } else if (b.decision === 'refuse') {
      q.run("UPDATE iban_requests SET status = 'refused', decided_at = datetime('now'), decided_by = ?, note = ? WHERE id = ?", req.user.id, String(b.note || '').slice(0, 300) || null, p.id);
      audit(req, 'banque.demande_refusee', { employee_id: e.id });
      push?.toEmployee(e.id, { title: 'Changement de RIB non validé', body: b.note ? String(b.note).slice(0, 120) : 'Contactez le service RH.', url: '/#/mes-coordonnees', tag: 'securite' });
    } else throw bad('Décision inconnue');
    res.json({ ok: true });
  });
}

module.exports = { register };
