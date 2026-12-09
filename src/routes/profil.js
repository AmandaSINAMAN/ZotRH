'use strict';
// Photo de profil facultative, dossiers du coffre-fort, organigramme modifiable et importable.

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const ExcelJS = require('exceljs');
const { encryptBuffer, decryptBuffer, encrypt, decrypt, token } = require('../lib/secret');
const CONTACTS = require('../lib/contacts');
const AIDES = require('../lib/aides');

const IMG = { 'image/jpeg': [0xff, 0xd8], 'image/png': [0x89, 0x50], 'image/webp': [0x52, 0x49] };
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
const cleanFolder = (p) => String(p || '').split('/').map((x) => x.replace(/[\\<>:"|?*\u0000-\u001f]/g, '').trim().slice(0, 60)).filter(Boolean).slice(0, 4).join('/');

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, ownEmployee, checkManager, vaultPath } = ctx;

  // ---------- Photo de profil ----------
  app.get('/api/photos', auth, (req, res) => {
    res.json(q.all(`SELECT p.employee_id, p.updated_at FROM employee_photos p JOIN employees e ON e.id = p.employee_id
      WHERE e.company_id = ? AND e.active = 1`, req.user.company_id));
  });

  app.get('/api/photos/:id', auth, (req, res) => {
    const p = q.get(`SELECT p.* FROM employee_photos p JOIN employees e ON e.id = p.employee_id WHERE p.employee_id = ? AND e.company_id = ?`,
      req.params.id, req.user.company_id);
    if (!p) throw new HttpError(404, 'Pas de photo');
    res.set('Content-Type', p.mime).set('Cache-Control', 'private, max-age=86400').set('X-Content-Type-Options', 'nosniff').send(Buffer.from(p.data));
  });

  const savePhoto = (employeeId, req) => {
    const buf = req.body, mime = req.get('content-type');
    if (!Buffer.isBuffer(buf) || !IMG[mime] || buf[0] !== IMG[mime][0] || buf[1] !== IMG[mime][1]) throw bad('Image JPEG, PNG ou WebP attendue');
    if (buf.length > 400 * 1024) throw bad('Image trop lourde (400 Ko maximum)');
    q.run(`INSERT INTO employee_photos (employee_id, mime, data, updated_at) VALUES (?,?,?,datetime('now'))
      ON CONFLICT(employee_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`, employeeId, mime, buf);
  };
  const raw = express.raw({ type: Object.keys(IMG), limit: '500kb' });

  app.put('/api/me/photo', auth, raw, (req, res) => {
    if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
    savePhoto(req.user.employee_id, req);
    res.json({ ok: true });
  });
  app.delete('/api/me/photo', auth, (req, res) => {
    q.run('DELETE FROM employee_photos WHERE employee_id = ?', req.user.employee_id || -1);
    res.json({ ok: true });
  });
  // L'administrateur peut retirer une photo inappropriée (pas en déposer une à la place du salarié)
  app.delete('/api/employees/:id/photo', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    q.run('DELETE FROM employee_photos WHERE employee_id = ?', e.id);
    audit(req, 'photo.remove', { employee_id: e.id });
    res.json({ ok: true });
  });

  // ---------- Dossiers du coffre-fort ----------
  // Arborescence commune : l'administrateur la crée une fois, chaque salarié voit ses documents rangés dedans.
  app.get('/api/vault/folders', auth, role('admin'), (req, res) => {
    const set = new Set(q.all('SELECT path FROM vault_folders WHERE company_id = ?', req.user.company_id).map((r) => r.path));
    res.json([...set].sort((a, b) => a.localeCompare(b, 'fr')));
  });
  app.post('/api/vault/folders', auth, role('admin'), (req, res) => {
    const p = cleanFolder((req.body || {}).path);
    if (!p) throw bad('Nom de dossier manquant');
    // Les dossiers parents sont créés avec leurs sous-dossiers
    const parts = p.split('/');
    for (let i = 1; i <= parts.length; i++) q.run('INSERT OR IGNORE INTO vault_folders (company_id, path) VALUES (?,?)', req.user.company_id, parts.slice(0, i).join('/'));
    audit(req, 'vault.folder_create', { path: p });
    res.status(201).json({ path: p });
  });
  app.delete('/api/vault/folders', auth, role('admin'), (req, res) => {
    const p = cleanFolder((req.body || {}).path);
    const used = q.get('SELECT COUNT(*) AS n FROM documents WHERE company_id = ? AND (folder = ? OR folder LIKE ?)', req.user.company_id, p, `${p}/%`).n;
    if (used) throw bad(`Ce dossier contient ${used} document(s) : déplacez-les d'abord`);
    q.run('DELETE FROM vault_folders WHERE company_id = ? AND (path = ? OR path LIKE ?)', req.user.company_id, p, `${p}/%`);
    res.json({ ok: true });
  });
  /** Renommer un document (intitulé et nom du fichier téléchargé), corriger son type et son mois. */
  app.put('/api/documents/:id/titre', auth, role('admin'), (req, res) => {
    const d = q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!d) throw new HttpError(404, 'Document introuvable');
    const b = req.body || {};
    const title = String(b.title || '').replace(/[\\/<>:"|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!title) throw bad('Nom obligatoire');
    const period = b.period === undefined ? d.period : (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(b.period)) ? String(b.period) : null);
    const kind = b.kind && /^[a-z_]{2,30}$/.test(b.kind) ? b.kind : d.kind;
    if (kind === 'bulletin' && !period) throw bad('Un bulletin de paie doit avoir son mois');
    // Le fichier téléchargé prend le nouveau nom, avec son extension d'origine
    const ext = (/\.([a-z0-9]{2,5})$/i.exec(d.original_name || '') || [])[1] || (d.mime === 'application/pdf' ? 'pdf' : null);
    // Bulletin : le nom d'origine du fichier reste connu (il est téléchargé sous « Paie mois année » de toute façon)
    q.run('UPDATE documents SET title = ?, period = ?, kind = ?, original_name = ? WHERE id = ?', title, period, kind, kind === 'bulletin' ? d.original_name : (ext ? `${title}.${ext}` : null), d.id);
    audit(req, 'document.rename', { id: d.id });
    res.json({ ok: true, title, period, kind });
  });
  app.put('/api/documents/:id/folder', auth, role('admin'), (req, res) => {
    const d = q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!d) throw new HttpError(404, 'Document introuvable');
    const p = cleanFolder((req.body || {}).folder) || null;
    if (p) q.run('INSERT OR IGNORE INTO vault_folders (company_id, path) VALUES (?,?)', req.user.company_id, p);
    q.run('UPDATE documents SET folder = ? WHERE id = ?', p, d.id);
    res.json({ ok: true, folder: p });
  });

  // ---------- Aides et droits des salariés (Communauté) ----------
  const aidesCfg = (companyId) => { try { return JSON.parse(q.get('SELECT aides_info FROM companies WHERE id = ?', companyId).aides_info || '{}'); } catch { return {}; } };
  app.get('/api/aides', auth, (req, res) => {
    const cfg = aidesCfg(req.user.company_id), hidden = new Set(cfg.hidden || []);
    const admin = req.user.role === 'admin';
    const list = [...AIDES.AIDES.map((a) => ({ ...a, hidden: hidden.has(a.id) })), ...(cfg.custom || []).map((a) => ({ ...a, custom: true, theme: a.theme || 'entreprise' }))]
      .filter((a) => admin || !a.hidden);
    res.json({ themes: { entreprise: "Dans l'entreprise", ...AIDES.THEMES }, simulateur: AIDES.SIMULATEUR, aides: list });
  });
  app.put('/api/aides', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const known = new Set(AIDES.AIDES.map((a) => a.id));
    const hidden = (Array.isArray(b.hidden) ? b.hidden : []).filter((x) => known.has(x));
    const custom = (Array.isArray(b.custom) ? b.custom : []).slice(0, 30).map((a, i) => {
      const title = String(a.title || '').trim().slice(0, 100);
      if (!title) throw bad("Titre de l'aide manquant");
      const link = String(a.link || '').trim();
      if (link && !/^https:\/\/[^\s]+$/.test(link)) throw bad('Lien : adresse commençant par https://');
      return { id: /^perso_\w{3,20}$/.test(a.id || '') ? a.id : `perso_${Date.now().toString(36)}${i}`, theme: AIDES.THEMES[a.theme] ? a.theme : 'entreprise', title,
        who: String(a.who || '').slice(0, 200), text: String(a.text || '').slice(0, 800), link: link || null, source: link ? new URL(link).hostname : null };
    });
    q.run('UPDATE companies SET aides_info = ? WHERE id = ?', JSON.stringify({ hidden, custom }), req.user.company_id);
    audit(req, 'aides.update', { hidden: hidden.length, custom: custom.length });
    res.json({ ok: true });
  });

  // ---------- Contacts utiles (administrateurs) ----------
  const contactsCfg = (companyId) => {
    const raw = q.get('SELECT contacts_info FROM companies WHERE id = ?', companyId).contacts_info;
    try { return raw ? JSON.parse(decrypt(raw)) : {}; } catch { return {}; }
  };
  app.get('/api/contacts', auth, role('admin'), (req, res) => {
    const cfg = contactsCfg(req.user.company_id), hidden = new Set(cfg.hidden || []);
    res.json({ categories: CONTACTS.CATEGORIES, own_categories: CONTACTS.OWN,
      official: CONTACTS.OFFICIAL.map((x) => ({ ...x, hidden: hidden.has(x.id) })), own: cfg.own || [] });
  });
  app.put('/api/contacts', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const known = new Set(CONTACTS.OFFICIAL.map((x) => x.id));
    const hidden = (Array.isArray(b.hidden) ? b.hidden : []).filter((x) => known.has(x));
    const txt = (x, n) => String(x ?? '').trim().slice(0, n);
    const own = (Array.isArray(b.own) ? b.own : []).slice(0, 60).map((x, i) => {
      const name = txt(x.name, 100);
      if (!name) throw bad('Nom du contact manquant');
      const email = txt(x.email, 120), phone = txt(x.phone, 30), link = txt(x.link, 300);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad(`Adresse e-mail invalide pour « ${name} »`);
      if (phone && !/^[0-9+().\s-]{6,30}$/.test(phone)) throw bad(`Téléphone invalide pour « ${name} »`);
      if (link && !/^https:\/\/[^\s]+$/.test(link)) throw bad('Site : adresse commençant par https://');
      return { id: /^c_\w{3,20}$/.test(x.id || '') ? x.id : `c_${Date.now().toString(36)}${i}`, cat: CONTACTS.OWN[x.cat] ? x.cat : 'autre', name,
        person: txt(x.person, 100), phone, email, link, note: txt(x.note, 500) };
    });
    q.run('UPDATE companies SET contacts_info = ? WHERE id = ?', encrypt(JSON.stringify({ hidden, own })), req.user.company_id);
    audit(req, 'contacts.update', { hidden: hidden.length, own: own.length });
    res.json({ ok: true });
  });

  // ---------- Organigramme ----------
  // Déplacer une personne (changer son responsable) directement sur l'organigramme
  app.put('/api/orgchart/:id', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const b = req.body || {};
    const manager = b.manager_id === undefined ? e.manager_id : checkManager(req, b.manager_id || null, e.id);
    const job = b.job_title === undefined ? e.job_title : String(b.job_title || '').slice(0, 80) || null;
    const dep = b.department === undefined ? e.department : String(b.department || '').slice(0, 80) || null;
    const lvl = b.org_level === undefined ? e.org_level : (['direction', 'responsable', 'referent', 'salarie'].includes(b.org_level) ? b.org_level : null);
    let site = e.site_id;
    if (b.site_id !== undefined) {
      site = b.site_id ? Number(b.site_id) : null;
      if (site && !q.get('SELECT 1 FROM sites WHERE id = ? AND company_id = ?', site, req.user.company_id)) throw bad('Site inconnu');
    }
    q.run('UPDATE employees SET manager_id = ?, job_title = ?, department = ?, org_level = ?, site_id = ? WHERE id = ?', manager, job, dep, lvl, site, e.id);
    // Autres postes (ex. responsable commercial en plus d'un poste à la holding) : 3 au plus, lignes vides ignorées
    if (Array.isArray(b.extra)) {
      const extra = b.extra.slice(0, 3).map((x) => {
        const job2 = String(x?.job_title || '').trim().slice(0, 80), dep2 = String(x?.department || '').trim().slice(0, 80);
        if (!job2 && !dep2) return null;
        const m = Number(x.manager_id) || null, s2 = Number(x.site_id) || null;
        if (m && (m === e.id || !q.get('SELECT 1 FROM employees WHERE id = ? AND company_id = ?', m, req.user.company_id))) throw bad('Responsable du second poste invalide');
        if (s2 && !q.get('SELECT 1 FROM sites WHERE id = ? AND company_id = ?', s2, req.user.company_id)) throw bad('Site inconnu');
        return { job_title: job2 || null, department: dep2 || null, org_level: ['direction', 'responsable', 'referent', 'salarie'].includes(x.org_level) ? x.org_level : null, manager_id: m, site_id: s2 };
      }).filter(Boolean);
      q.run('UPDATE employees SET org_extra = ? WHERE id = ?', extra.length ? JSON.stringify(extra) : null, e.id);
    }
    audit(req, 'orgchart.move', { employee_id: e.id, manager_id: manager });
    res.json({ ok: true });
  });

  // Règles de rattachement automatique, d'après le niveau, le service et le site de chacun :
  //   salarié → référent de son service sur son site, sinon responsable de son service (même site d'abord) ;
  //   référent → responsable de son service ; responsable → direction ; direction : en haut.
  // Aperçu d'abord (apply absent), puis application. Les personnes sans règle applicable ne bougent pas.
  app.post('/api/orgchart/auto', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const emps = q.all("SELECT id, first_name, last_name, department, site_id, org_level, manager_id, job_title FROM employees WHERE company_id = ? AND active = 1 AND (hors_effectif = 0 OR org_level = 'direction')", req.user.company_id);
    const fromTitle = require('../lib/orgread').levelFromTitle;
    const lvl = (e) => e.org_level || fromTitle(e.job_title);
    const same = (a, x) => (a.department || '') === (x.department || '');
    const pick = (list, e) => list.find((x) => x.site_id === e.site_id) || (list.length === 1 ? list[0] : null);
    const direction = emps.filter((x) => lvl(x) === 'direction');
    const changes = [];
    for (const e of emps) {
      let to;
      if (lvl(e) === 'direction') to = null;
      else if (lvl(e) === 'responsable') to = direction.length === 1 ? direction[0].id : undefined;
      else {
        const resp = emps.filter((x) => x.id !== e.id && lvl(x) === 'responsable' && same(x, e));
        const ref = lvl(e) === 'salarie' ? emps.filter((x) => x.id !== e.id && lvl(x) === 'referent' && same(x, e) && x.site_id === e.site_id) : [];
        const m = ref[0] || pick(resp, e) || (direction.length === 1 && !resp.length ? direction[0] : null);
        to = m ? m.id : undefined;
      }
      if (to === undefined || to === e.manager_id) continue;
      const name = (id) => { const x = emps.find((y) => y.id === id); return x ? `${x.first_name} ${x.last_name}` : 'personne (en haut)'; };
      changes.push({ id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, from: e.manager_id ? name(e.manager_id) : 'personne', to: name(to), manager_id: to });
    }
    if (b.apply) {
      for (const c of changes) q.run('UPDATE employees SET manager_id = ? WHERE id = ? AND company_id = ?', c.manager_id, c.id, req.user.company_id);
      audit(req, 'orgchart.auto', { changes: changes.length });
    }
    res.json({ changes, applied: Boolean(b.apply) });
  });

  // Import d'un organigramme existant sous forme de tableau (Excel ou CSV) : Nom, Prénom, Poste, Service, Responsable
  app.post('/api/orgchart/import', auth, role('admin'), express.raw({ type: () => true, limit: '5mb' }), async (req, res, next) => {
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier vide');
      let rows;
      if (buf[0] === 0x50 && buf[1] === 0x4b) { // Excel (.xlsx)
        const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
        const ws = wb.worksheets[0]; rows = [];
        ws.eachRow((r) => rows.push(r.values.slice(1).map((c) => (c && typeof c === 'object' ? (c.text || c.result || '') : c ?? '')).map(String)));
      } else {
        const text = buf.toString('utf8').replace(/^﻿/, '');
        const sep = (text.split('\n')[0].match(/;/g) || []).length >= (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
        rows = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(sep).map((c) => c.replace(/^"|"$/g, '').trim()));
      }
      if (rows.length < 2) throw bad('Le fichier doit contenir une ligne de titres puis une ligne par personne');
      const head = rows[0].map(norm);
      const col = (...names) => head.findIndex((h) => names.some((n) => h.includes(n)));
      const cNom = col('nom'), cPre = col('prenom'), cPoste = col('poste', 'fonction', 'intitule'), cServ = col('service', 'departement', 'pole'), cResp = col('responsable', 'manager', 'superieur', 'n1');
      const cSite = col('site', 'etablissement', 'antenne'), cNiv = col('niveau', 'role', 'statut'), cStruct = col('structure', 'entite');
      const sites = q.all('SELECT id, name FROM sites WHERE company_id = ?', req.user.company_id);
      const LEVELS = { direction: 'direction', gerant: 'direction', dirigeant: 'direction', responsable: 'responsable', referent: 'referent', referente: 'referent', salarie: 'salarie' };
      const structures = {};
      // « nom » est aussi contenu dans « prénom » : on prend la colonne « nom » exacte si elle existe
      const nomExact = head.findIndex((h) => h === 'nom');
      const iNom = nomExact >= 0 ? nomExact : cNom;
      if (iNom < 0 || cPre < 0) throw bad('Colonnes « Nom » et « Prénom » introuvables');
      const emps = q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1', req.user.company_id);
      const byName = new Map();
      for (const e of emps) {
        for (const k of [norm(e.first_name + e.last_name), norm(e.last_name + e.first_name)]) byName.set(k, byName.has(k) && byName.get(k).id !== e.id ? null : e);
      }
      const find = (s) => { const k = norm(s); return k ? byName.get(k) : undefined; };
      const report = { updated: 0, not_found: [], manager_not_found: [], loops: [] };
      const plan = [];
      for (const r of rows.slice(1)) {
        const who = `${r[cPre] || ''} ${r[iNom] || ''}`.trim();
        if (!who) continue;
        const e = find(who);
        if (!e) { report.not_found.push(who); continue; }
        let manager;
        if (cResp >= 0 && r[cResp]) { const m = find(r[cResp]); if (m) manager = m.id; else report.manager_not_found.push(`${who} → ${r[cResp]}`); }
        const siteTxt = cSite >= 0 ? norm(r[cSite]) : '';
        const site = siteTxt ? sites.find((s) => norm(s.name).includes(siteTxt) || siteTxt.includes(norm(s.name))) : null;
        const lvlKey = cNiv >= 0 ? Object.keys(LEVELS).find((k) => norm(r[cNiv]).startsWith(k)) : null;
        if (cStruct >= 0 && cServ >= 0 && r[cServ] && r[cStruct]) structures[String(r[cServ]).trim()] = String(r[cStruct]).trim();
        plan.push({ e, manager, job: cPoste >= 0 ? r[cPoste] : undefined, dep: cServ >= 0 ? r[cServ] : undefined, site: site?.id, level: lvlKey ? LEVELS[lvlKey] : undefined });
      }
      for (const p of plan) {
        let manager = p.e.manager_id;
        if (p.manager !== undefined) {
          try { manager = checkManager(req, p.manager, p.e.id); } catch { report.loops.push(`${p.e.first_name} ${p.e.last_name}`); }
        }
        q.run('UPDATE employees SET manager_id = ?, job_title = COALESCE(?, job_title), department = COALESCE(?, department), site_id = COALESCE(?, site_id), org_level = COALESCE(?, org_level) WHERE id = ?',
          manager, p.job ? p.job.slice(0, 80) : null, p.dep ? p.dep.slice(0, 80) : null, p.site || null, p.level || null, p.e.id);
        p.e.manager_id = manager;
        report.updated++;
      }
      if (Object.keys(structures).length) {
        let cur = {}; try { cur = JSON.parse(q.get('SELECT org_structures FROM companies WHERE id = ?', req.user.company_id).org_structures || '{}'); } catch { /* vide */ }
        q.run('UPDATE companies SET org_structures = ? WHERE id = ?', JSON.stringify({ ...cur, ...structures }), req.user.company_id);
      }
      audit(req, 'orgchart.import', { updated: report.updated });
      res.json(report);
    } catch (err) { next(err); }
  });

  // Organigramme déjà réalisé (PDF ou image) : affiché tel quel à toute l'équipe
  app.post('/api/orgchart/file', auth, role('admin'), express.raw({ type: ['application/pdf', 'image/png', 'image/jpeg'], limit: '10mb' }), (req, res) => {
    const buf = req.body, mime = req.get('content-type');
    const ok = Buffer.isBuffer(buf) && ((mime === 'application/pdf' && buf.subarray(0, 5).toString() === '%PDF-') || (IMG[mime] && buf[0] === IMG[mime][0]));
    if (!ok) throw bad('PDF, PNG ou JPEG attendu');
    const c = q.get('SELECT orgchart_key FROM companies WHERE id = ?', req.user.company_id);
    const key = `${req.user.company_id}/${token()}.bin`;
    fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
    fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
    if (c.orgchart_key) fs.rmSync(vaultPath(c.orgchart_key), { force: true });
    q.run('UPDATE companies SET orgchart_key = ?, orgchart_mime = ? WHERE id = ?', key, mime, req.user.company_id);
    audit(req, 'orgchart.file', { mime });
    res.status(201).json({ ok: true });
  });
  app.get('/api/orgchart/file', auth, (req, res) => {
    const c = q.get('SELECT orgchart_key, orgchart_mime FROM companies WHERE id = ?', req.user.company_id);
    if (!c.orgchart_key) throw new HttpError(404, 'Aucun organigramme importé');
    res.set('Content-Type', c.orgchart_mime).set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff')
      .set('Content-Disposition', `inline; filename="organigramme.${c.orgchart_mime === 'application/pdf' ? 'pdf' : c.orgchart_mime.split('/')[1]}"`)
      .send(decryptBuffer(fs.readFileSync(vaultPath(c.orgchart_key))));
  });
  /** Propositions de rattachement lues dans l'organigramme officiel (PDF). Rien n'est modifié ici. */
  app.post('/api/orgchart/lire', auth, role('admin'), async (req, res, next) => {
    try {
      const c = q.get('SELECT orgchart_key, orgchart_mime FROM companies WHERE id = ?', req.user.company_id);
      if (!c.orgchart_key) throw bad("Déposez d'abord votre organigramme officiel (PDF)");
      if (c.orgchart_mime !== 'application/pdf') throw bad("Seul un organigramme en PDF peut être lu (une image ne contient pas de texte) : déposez la version PDF, ou utilisez l'import par tableau");
      const emps = q.all("SELECT id, first_name, last_name FROM employees WHERE company_id = ? AND active = 1 AND (hors_effectif = 0 OR org_level = 'direction')", req.user.company_id);
      const r = await require('../lib/orgread').readOrgchart(decryptBuffer(fs.readFileSync(vaultPath(c.orgchart_key))), emps);
      res.json(r);
    } catch (err) { next(err); }
  });
  /** Application en une fois (proposition relue, ou éditeur) : responsable et niveau de plusieurs personnes. */
  app.post('/api/orgchart/batch', auth, role('admin'), (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 2000) : [];
    let updated = 0; const errors = [];
    // Niveaux d'abord, puis rattachements (le contrôle des boucles se fait sur l'état en cours)
    for (const r of rows) {
      const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', Number(r.id), req.user.company_id); if (!e) continue;
      if (r.org_level !== undefined && ['direction', 'responsable', 'referent', 'salarie'].includes(r.org_level)) q.run('UPDATE employees SET org_level = ? WHERE id = ?', r.org_level, e.id);
    }
    for (const r of rows) {
      const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', Number(r.id), req.user.company_id); if (!e || r.manager_id === undefined) continue;
      try { q.run('UPDATE employees SET manager_id = ? WHERE id = ?', checkManager(req, r.manager_id ? Number(r.manager_id) : null, e.id), e.id); updated++; } catch (err) { errors.push(`${e.first_name} ${e.last_name} : ${err.message}`); }
    }
    audit(req, 'orgchart.batch', { updated });
    res.json({ updated, errors });
  });
  /** Gérant ou autre personne de la direction qui n'est pas salariée : fiche hors effectif, visible dans l'organigramme. */
  app.post('/api/orgchart/direction', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const first = String(b.first_name || '').trim().slice(0, 60), last = String(b.last_name || '').trim().slice(0, 60);
    if (!first || !last) throw bad('Nom et prénom obligatoires');
    const r = q.run(`INSERT INTO employees (company_id, first_name, last_name, job_title, start_date, active, hors_effectif, org_level, phone_pro, email_pro)
      VALUES (?,?,?,?,?,1,1,'direction',?,?)`, req.user.company_id, first, last, String(b.job_title || 'Gérant').slice(0, 80), new Date().toISOString().slice(0, 10),
      String(b.phone_pro || '').slice(0, 30) || null, /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email_pro || '') ? b.email_pro : null);
    // Les responsables sans supérieur passent sous la direction
    if (b.attach) q.run("UPDATE employees SET manager_id = ? WHERE company_id = ? AND active = 1 AND manager_id IS NULL AND org_level = 'responsable' AND id <> ?", r.lastInsertRowid, req.user.company_id, r.lastInsertRowid);
    audit(req, 'orgchart.direction', { id: Number(r.lastInsertRowid) });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.delete('/api/orgchart/file', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT orgchart_key FROM companies WHERE id = ?', req.user.company_id);
    if (c.orgchart_key) fs.rmSync(vaultPath(c.orgchart_key), { force: true });
    q.run('UPDATE companies SET orgchart_key = NULL, orgchart_mime = NULL WHERE id = ?', req.user.company_id);
    res.json({ ok: true });
  });
}

module.exports = { register, cleanFolder };
