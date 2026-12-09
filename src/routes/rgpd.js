'use strict';
// RGPD : registre des traitements pré-rempli (Excel) et durées de conservation appliquées chaque jour.
const ExcelJS = require('exceljs');
const R = require('../lib/rgpd');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, noTimer, readDocument, push } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS rgpd_items (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('demande', 'violation')), data TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ouvert', created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), closed_at TEXT)`);
  try { db.exec('ALTER TABLE companies ADD COLUMN rgpd_settings TEXT'); } catch { /* déjà présente */ }
  const settingsOf = (cid) => { try { return JSON.parse(q.get('SELECT rgpd_settings FROM companies WHERE id = ?', cid)?.rgpd_settings || '{}'); } catch { return {}; } };
  const DEMANDES = { acces: "Droit d'accès (copie des données)", rectification: 'Rectification', effacement: 'Effacement', limitation: 'Limitation', opposition: 'Opposition', portabilite: 'Portabilité' };
  const str = (v, n) => String(v ?? '').trim().slice(0, n);

  /** Point de conformité : ce qui est fait, ce qui reste à faire, calculé à partir des données. */
  app.get('/api/rgpd', auth, role('admin'), (req, res) => {
    const c = req.user.company_id, st = settingsOf(c);
    const n = (sql, ...a) => { try { return q.get(sql, ...a)?.n || 0; } catch { return 0; } };
    const staff = n("SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0", c);
    const noteSent = n(`SELECT COUNT(DISTINCT employee_id) AS n FROM documents WHERE company_id = ? AND title LIKE 'Information des salariés sur leurs données%'`, c);
    const noteAck = n(`SELECT COUNT(DISTINCT employee_id) AS n FROM documents WHERE company_id = ? AND title LIKE 'Information des salariés sur leurs données%' AND action_done_at IS NOT NULL`, c);
    const admins = n("SELECT COUNT(*) AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = ? AND m.role = 'admin'", c);
    const admins2fa = n("SELECT COUNT(*) AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.company_id = ? AND m.role = 'admin' AND u.totp_enabled = 1", c);
    const geoloc = n('SELECT COUNT(*) AS n FROM sites WHERE company_id = ? AND lat IS NOT NULL', c) > 0;
    let no2fa = [];
    try { no2fa = q.all("SELECT u.email, e.first_name, e.last_name FROM memberships m JOIN users u ON u.id = m.user_id LEFT JOIN employees e ON e.id = u.employee_id WHERE m.company_id = ? AND m.role = 'admin' AND COALESCE(u.totp_enabled, 0) = 0", c).map((x) => (x.first_name ? `${x.first_name} ${x.last_name}` : x.email)); } catch { /* rien */ }
    const assistant = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
    const lectureIa = Boolean(q.get('SELECT ai_doc_reading FROM companies WHERE id = ?', c)?.ai_doc_reading);
    const items = q.all('SELECT * FROM rgpd_items WHERE company_id = ? ORDER BY created_at DESC', c).map((x) => ({ ...x, data: JSON.parse(x.data) }));
    const checks = [
      { key: 'registre', label: 'Registre des traitements tenu à jour', ok: n("SELECT COUNT(*) AS n FROM audit_log WHERE company_id = ? AND action = 'rgpd.registre'", c) > 0, help: 'Téléchargez le registre pré-rempli, relisez-le et complétez les mentions « à compléter ».' },
      { key: 'contact', label: 'Contact RGPD désigné (personne à qui écrire)', ok: Boolean(st.contact), help: 'Indiquez ci-dessous le nom ou le service et l\'e-mail ; il figure dans la note d\'information.' },
      { key: 'note', label: `Note d'information remise aux salariés (${noteAck}/${staff} accusés de lecture)`, ok: staff > 0 && noteAck >= staff, partial: noteSent > 0, help: 'Galerie de modèles : « Information des salariés sur leurs données (RGPD) », envoyée à tous avec accusé de lecture.' },
      { key: '2fa', label: `Double authentification des administrateurs (${admins2fa}/${admins})`, ok: admins > 0 && admins2fa >= admins, help: admins2fa < admins ? `Reste à activer : ${no2fa.join(', ') || 'un administrateur'}. Cochez ci-dessous « Obligatoire pour tous les administrateurs » : l'activation lui sera demandée à sa prochaine connexion.` : 'Paramètres › Double authentification : protège l\'accès aux données de tout le personnel.' },
      { key: 'geoloc', label: geoloc ? 'Badgeage avec position : justifié et annoncé aux salariés' : 'Badgeage sans géolocalisation', ok: !geoloc || Boolean(st.geoloc_ok) || Boolean(st.geoloc_raison && noteSent > 0), help: !geoloc ? 'Aucun site n\'a de position : rien à faire.' : 'La CNIL n\'admet la position pour le temps de travail que si aucun autre moyen n\'est possible. ZotRH n\'enregistre que la distance au site. Notez la raison ci-dessous ; la note d\'information prévient les salariés.' },
      { key: 'ia', label: assistant ? 'Assistant IA : accord de traitement Anthropic conservé, salariés informés' : 'Assistant IA désactivé (aucune donnée envoyée hors de l\'UE)', ok: !assistant || Boolean(st.ia_ok), help: assistant ? 'Joignez l\'accord de traitement d\'Anthropic au registre (onglet Sous-traitants) et mentionnez l\'assistant dans la note d\'information.' : 'Rien à faire tant que l\'assistant n\'est pas activé sur le serveur.' },
      ...(lectureIa ? [{ key: 'lecture_ia', label: 'Lecture des scans par l\'IA : salariés informés (note d\'information à jour), accord Anthropic conservé', ok: Boolean(st.ia_ok), help: 'L\'option est activée (Salariés › Ce qu\'il me reste à faire). Renvoyez la note d\'information : elle contient désormais un paragraphe sur cette lecture. Le registre des traitements la mentionne.' }] : []),
      { key: 'soustraitants', label: 'Contrats des sous-traitants conservés (OVH, Brevo, expert-comptable, mutuelle…)', ok: Boolean(st.dpa_ok), help: 'Chaque prestataire qui traite des données du personnel doit avoir un contrat avec clause RGPD (article 28).' },
      { key: 'durees', label: 'Durées de conservation appliquées', ok: true, help: 'Automatique : journaux après 1 an, candidatures après 2 ans ; les dossiers des salariés partis restent consultables pendant les délais légaux.' },
      { key: 'securite', label: 'Données hébergées en France, chiffrées, accès par rôle et journal des accès', ok: true, help: 'Assuré par ZotRH.' },
    ];
    res.json({ checks, settings: st, demandes: DEMANDES, items, staff });
  });
  app.put('/api/rgpd/reglages', auth, role('admin'), (req, res) => {
    const b = req.body || {}, st = settingsOf(req.user.company_id);
    for (const k of ['contact']) if (b[k] !== undefined) st[k] = str(b[k], 200);
    if (b.geoloc_raison !== undefined) st.geoloc_raison = str(b.geoloc_raison, 600);
    for (const k of ['geoloc_ok', 'ia_ok', 'dpa_ok']) if (b[k] !== undefined) st[k] = Boolean(b[k]);
    q.run('UPDATE companies SET rgpd_settings = ? WHERE id = ?', JSON.stringify(st), req.user.company_id);
    audit(req, 'rgpd.reglages', {});
    res.json(st);
  });
  /** Prépare la note d'information remplie (contact, options activées) dans la galerie et renvoie son identifiant. */
  app.post('/api/rgpd/preparer-note', auth, role('admin'), (req, res) => {
    const c = req.user.company_id, st = settingsOf(c);
    if (!st.contact) throw bad('Indiquez d\'abord le contact RGPD (nom ou service, et e-mail) : il figure dans la note.');
    const M = require('../lib/modeles');
    const preset = M.PRESETS.info_rgpd;
    const body = R.noteFor({ contact: st.contact, geoloc: (q.get('SELECT COUNT(*) AS n FROM sites WHERE company_id = ? AND lat IS NOT NULL', c)?.n || 0) > 0,
      assistant: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN), lectureIa: Boolean(q.get('SELECT ai_doc_reading FROM companies WHERE id = ?', c)?.ai_doc_reading) });
    const t = q.get('SELECT id, body, html FROM doc_templates WHERE company_id = ? AND title = ? ORDER BY id DESC LIMIT 1', c, preset.title);
    let id;
    if (!t) id = Number(q.run('INSERT INTO doc_templates (company_id, title, kind, body, action, folder, created_by, design) VALUES (?,?,?,?,?,?,?,?)', c, preset.title, 'texte', body, preset.action, preset.folder, req.user.id, preset.design).lastInsertRowid);
    else {
      id = t.id;
      // Modèle jamais retouché à la main : on le remplace par la version remplie
      if (!t.html && String(t.body || '').includes('[à compléter')) q.run("UPDATE doc_templates SET body = ?, updated_at = datetime('now') WHERE id = ?", body, id);
    }
    audit(req, 'rgpd.note_preparee', { id });
    res.json({ id, left: (q.get('SELECT body FROM doc_templates WHERE id = ?', id).body || '').includes('[à compléter') });
  });
  /** Relance (notification) des salariés qui n'ont pas encore accusé lecture de la note d'information. */
  app.post('/api/rgpd/relancer-note', auth, role('admin'), (req, res) => {
    const rows = q.all(`SELECT DISTINCT employee_id FROM documents WHERE company_id = ? AND title LIKE 'Information des salariés sur leurs données%' AND action_done_at IS NULL AND employee_id IS NOT NULL`, req.user.company_id);
    for (const r of rows) { try { push?.toEmployee(r.employee_id, { title: 'Document à lire', body: 'Information sur vos données personnelles : merci d\'en accuser lecture', url: '/#/coffre', tag: 'coffre' }); } catch { /* rien */ } }
    audit(req, 'rgpd.note_relance', { n: rows.length });
    res.json({ n: rows.length });
  });
  /** Registre des demandes d'exercice des droits (réponse sous 1 mois) et registre des violations (CNIL sous 72 h). */
  app.post('/api/rgpd/items', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    if (!['demande', 'violation'].includes(b.kind)) throw bad('Type inconnu');
    const data = b.kind === 'demande'
      ? { date: str(b.date, 10), personne: str(b.personne, 120), type: DEMANDES[b.type] ? b.type : 'acces', detail: str(b.detail, 2000) }
      : { date: str(b.date, 10), nature: str(b.nature, 500), personnes: str(b.personnes, 300), consequences: str(b.consequences, 1000), mesures: str(b.mesures, 1000), cnil: Boolean(b.cnil), info_personnes: Boolean(b.info_personnes) };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.date)) throw bad('Date obligatoire');
    if (b.kind === 'demande' && !data.personne) throw bad('Personne concernée obligatoire');
    if (b.kind === 'violation' && !data.nature) throw bad('Décrivez la violation');
    const r = q.run('INSERT INTO rgpd_items (company_id, kind, data, created_by) VALUES (?,?,?,?)', req.user.company_id, b.kind, JSON.stringify(data), req.user.id);
    audit(req, `rgpd.${b.kind}`, { id: Number(r.lastInsertRowid) });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.put('/api/rgpd/items/:id', auth, role('admin'), (req, res) => {
    const it = q.get('SELECT * FROM rgpd_items WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!it) throw new HttpError(404, 'Introuvable');
    const data = { ...JSON.parse(it.data), reponse: str(req.body?.reponse, 2000) || JSON.parse(it.data).reponse };
    const closed = req.body?.status === 'clos';
    q.run(`UPDATE rgpd_items SET data = ?, status = ?, closed_at = ${closed ? "datetime('now')" : 'NULL'} WHERE id = ?`, JSON.stringify(data), closed ? 'clos' : 'ouvert', it.id);
    res.json({ ok: true });
  });
  /** Droit d'accès / portabilité : toutes les données d'un salarié et ses documents, en une archive. */
  app.get('/api/rgpd/export/:employeeId', auth, role('admin'), async (req, res, next) => {
    try {
      const JSZip = require('jszip');
      const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', req.params.employeeId, req.user.company_id);
      if (!e) throw new HttpError(404, 'Salarié introuvable');
      const { iban_enc, dsn_identity_enc, perso_enc, ...fiche } = e; // eslint-disable-line no-unused-vars
      try { if (perso_enc) fiche.coordonnees_personnelles = JSON.parse(require('../lib/secret').decrypt(perso_enc)); } catch { /* illisible */ }
      const all = (sql) => { try { return q.all(sql, e.id); } catch { return []; } };
      const zip = new JSZip();
      const data = {
        fiche, suivi: all('SELECT kind, category, title, status, date, details FROM employee_records WHERE employee_id = ?'),
        conges: all('SELECT type, start_date, end_date, status, comment FROM leave_requests WHERE employee_id = ?'),
        pointages: all('SELECT type, ts, in_zone, distance_m, source, note FROM punches WHERE employee_id = ?'),
        arrets: all('SELECT start_date, end_date FROM sick_leaves WHERE employee_id = ?'),
        frais: all('SELECT * FROM expense_claims WHERE employee_id = ?'),
        entretiens: all('SELECT rule_id, done_date, note FROM interviews WHERE employee_id = ?'),
        documents: all('SELECT id, kind, title, period, uploaded_at, action, action_done_at FROM documents WHERE employee_id = ?'),
      };
      zip.file('donnees.json', JSON.stringify(data, null, 2));
      zip.file('LISEZ-MOI.txt', `Données personnelles de ${e.first_name} ${e.last_name}, extraites de ZotRH le ${new Date().toLocaleDateString('fr-FR')}.\nLe fichier donnees.json contient la fiche, le suivi RH, les congés, les pointages, les arrêts, les notes de frais et les entretiens. Le dossier documents contient les fichiers du coffre-fort.\n`);
      for (const d of q.all('SELECT * FROM documents WHERE employee_id = ?', e.id)) {
        try { const f = readDocument(d); zip.file(`documents/${d.id}-${String(d.original_name || `${d.title}.${f.ext}`).replace(/[\\/:*?"<>|]/g, '_')}`, f.bytes); } catch { /* fichier absent */ }
      }
      audit(req, 'rgpd.export', { employee_id: e.id });
      res.set('Content-Type', 'application/zip').set('Content-Disposition', `attachment; filename="${`donnees-${e.last_name}-${e.first_name}`.normalize('NFD').replace(/[^\w.-]/g, '_')}.zip"`).send(await zip.generateAsync({ type: 'nodebuffer' }));
    } catch (err) { next(err); }
  });
  const has = (sql, ...a) => { try { return Boolean(q.get(sql, ...a)); } catch { return false; } };

  app.get('/api/rgpd/registre.xlsx', auth, role('admin'), async (req, res, next) => {
    try {
      const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
      const rows = R.registre({
        assistant: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
        lectureIa: Boolean(c.ai_doc_reading),
        recrutement: has('SELECT 1 FROM job_offers WHERE company_id = ?', c.id) || has('SELECT 1 FROM candidates WHERE company_id = ?', c.id),
      });
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Registre des traitements');
      ws.addRow([`Registre des activités de traitement (article 30 du RGPD) — ${c.name}`]).font = { bold: true, size: 14 };
      ws.addRow([`Responsable du traitement : ${c.name}${c.siret ? `, SIRET ${c.siret}` : ''}${c.address ? `, ${c.address}` : ''}. Contact RGPD : [à compléter]. Établi le ${new Date().toLocaleDateString('fr-FR')} à partir de ZotRH : à relire et compléter.`]);
      ws.addRow([]);
      const head = ws.addRow(['Traitement', 'Finalités', 'Base légale', 'Personnes concernées', 'Données', 'Destinataires', 'Transferts hors UE', 'Durée de conservation', 'Mesures de sécurité']);
      head.font = { bold: true }; head.eachCell((x) => { x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFE7E9' } }; });
      for (const t of rows) ws.addRow([t.nom, t.finalite, t.base, t.personnes, t.donnees, t.destinataires, t.transfert, t.duree, t.securite]);
      ws.columns.forEach((col, i) => { col.width = [28, 40, 34, 24, 46, 40, 30, 40, 46][i]; });
      ws.eachRow((r, n) => { if (n > 3) r.alignment = { wrapText: true, vertical: 'top' }; });
      const st = wb.addWorksheet('Sous-traitants');
      st.addRow(['Sous-traitant', 'Rôle', 'Localisation', 'Garanties']).font = { bold: true };
      st.addRow(['OVH', 'Hébergement du serveur ZotRH', 'France', 'Contrat d\'hébergement et accord de traitement OVH']);
      st.addRow(['Brevo', 'Envoi des e-mails automatiques (si activé)', 'France / UE', 'Accord de traitement Brevo']);
      if (rows.some((t) => t.when === 'assistant')) st.addRow(['Anthropic', 'Assistant RH à intelligence artificielle', 'États-Unis', 'Accord de traitement Anthropic (clauses contractuelles types) — à joindre']);
      st.addRow(['[à compléter]', 'Expert-comptable, mutuelle, prévoyance, médecine du travail…', '', '']);
      st.columns.forEach((col, i) => { col.width = [22, 50, 18, 55][i]; });
      audit(req, 'rgpd.registre', {});
      res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .set('Content-Disposition', 'attachment; filename="registre-des-traitements.xlsx"').send(Buffer.from(await wb.xlsx.writeBuffer()));
    } catch (e) { next(e); }
  });

  /** Durées de conservation appliquées automatiquement : journaux techniques après 1 an. */
  function retention() {
    try { q.run("DELETE FROM audit_log WHERE at < datetime('now', '-1 year')"); } catch { /* table absente */ }
    try { q.run("DELETE FROM mail_log WHERE created_at < datetime('now', '-1 year')"); } catch { /* table absente */ }
    try { q.run("DELETE FROM import_log WHERE created_at < datetime('now', '-1 year')"); } catch { /* table absente */ }
  }
  if (!noTimer) { retention(); const t = setInterval(retention, 24 * 3600000); t.unref(); }
  return { retention };
}

module.exports = { register };
