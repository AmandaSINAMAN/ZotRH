'use strict';
const Logo = require('../lib/logo');
// Matériel professionnel : inventaire de tout ce qui est remis aux salariés (ordinateur, téléphone, badge, clés,
// véhicule…), accusé de réception par le salarié, fiche de remise signée, restitution au départ.
// Le matériel est rangé dans le dossier de suivi (employee_records, kind = 'equipment').

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const R = require('../lib/reunion');

const CATEGORIES = {
  ordinateur: 'Ordinateur', telephone: 'Téléphone', tablette: 'Tablette', ecran: 'Écran / accessoires', badge: 'Badge / clés',
  vehicule: 'Véhicule', carburant: 'Carte carburant / péage', tenue: 'Tenue / EPI', logiciel: 'Licence / abonnement', autre: 'Autre',
};
const STATUS = { remis: 'Remis', a_restituer: 'À restituer', restitue: 'Restitué', perdu: 'Perdu / volé', hs: 'Hors service' };
const frDate = (d) => (d ? d.split('-').reverse().join('/') : '');
const str = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument, signHooks } = ctx;
  for (const col of ['remise_doc_id', 'restit_doc_id']) { try { q.run(`ALTER TABLE employee_records ADD COLUMN ${col} INTEGER`); } catch { /* déjà présente */ } }
  const today = () => R.localDate(clock());
  const out = (r) => ({ id: r.id, employee_id: r.employee_id, title: r.title, category: r.category || 'autre', status: r.status || 'remis', date: r.date,
    ref: r.ref, value: r.value_cents != null ? r.value_cents / 100 : null, condition: r.condition, returned_at: r.returned_at, ack_at: r.ack_at,
    details: r.details, bon: Boolean(r.remise_doc_id), first_name: r.first_name, last_name: r.last_name, job_title: r.job_title, active: r.active, exit_date: r.exit_date || null });

  function clean(b, cur = {}) {
    const title = str(b.title ?? cur.title, 150);
    if (!title) throw bad('Désignation du matériel obligatoire');
    const category = b.category ?? cur.category ?? 'autre';
    if (!CATEGORIES[category]) throw bad('Catégorie inconnue');
    const status = b.status ?? cur.status ?? 'remis';
    if (!STATUS[status]) throw bad('Statut inconnu');
    const date = b.date === undefined ? cur.date : (b.date || null);
    if (date && !isDate(date)) throw bad('Date de remise invalide');
    let value = b.value === undefined ? (cur.value_cents ?? null) : (b.value === '' || b.value == null ? null : Math.round(Number(String(b.value).replace(',', '.')) * 100));
    if (value != null && !(value >= 0 && value < 1e9)) throw bad('Valeur invalide');
    if (Number.isNaN(value)) value = null;
    const keep = (k, n) => (b[k] === undefined ? (cur[k] ?? null) : str(String(b[k] ?? ''), n) || null);
    return { title, category, status, date: date ?? null, value, ref: keep('ref', 80), condition: keep('condition', 200), details: keep('details', 1000) };
  }


  // ---------- Bons de remise et de restitution : PDF à signer dans le coffre-fort (dossier « Matériel ») ----------
  const BON = {
    remise: { title: 'Bon de remise', text: [
      'Le matériel ci-dessus est mis à disposition pour un usage professionnel. Le/la salarié(e) en prend soin, signale',
      'sans délai toute panne, perte ou vol, et le restitue en bon état à la fin de son contrat ou sur demande de l\'employeur.',
      'Aucune retenue sur salaire ne peut être pratiquée pour du matériel endommagé, sauf faute lourde.',
      'En signant ce bon dans son coffre-fort, le/la salarié(e) confirme avoir reçu ce matériel dans l\'état indiqué.'] },
    restitue: { title: 'Bon de restitution', text: ['Le matériel ci-dessus a été restitué à l\'employeur à la date indiquée, dans l\'état décrit.',
      'En signant ce bon, le/la salarié(e) et l\'employeur constatent la restitution.'] },
    perdu: { title: 'Déclaration de perte ou de vol', text: ['Le matériel ci-dessus est déclaré perdu ou volé à la date indiquée.',
      'En cas de vol, joindre si possible le récépissé de dépôt de plainte. Aucune retenue sur salaire ne peut être pratiquée, sauf faute lourde.'] },
    hs: { title: 'Constat de matériel hors service', text: ['Le matériel ci-dessus est constaté hors service à la date indiquée et sorti de l\'inventaire du salarié.'] },
  };
  async function renderBon(kind, companyId, e, items, date) {
    const c = q.get('SELECT name FROM companies WHERE id = ?', companyId), B = BON[kind];
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const safe = (t) => String(t ?? '').replace(/[–—]/g, '-').replace(/[’]/g, "'").replace(/[^\x20-\x7E -ÿ€]/g, '');
    const bordeaux = rgb(0.45, 0.09, 0.16), grey = rgb(0.35, 0.35, 0.35);
    const page = pdf.addPage([595, 842]); let y = 790;
    const text = (t, o = {}) => { page.drawText(safe(t), { x: o.x ?? 50, y, size: o.size ?? 10, font: o.bold ? bold : font, color: o.color }); };
    text(`${c.name} - ${B.title} de matériel professionnel`, { size: 15, bold: true, color: bordeaux }); y -= 22;
    text(`Salarié(e) : ${e.first_name} ${e.last_name}${e.job_title ? ` - ${e.job_title}` : ''}`, { size: 11 }); y -= 16;
    text(`${kind === 'remise' ? 'Remis' : kind === 'restitue' ? 'Restitué' : 'Constaté'} le ${frDate(date)}`, { size: 10 }); y -= 26;
    text('Matériel', { bold: true }); text('Référence / n° de série', { bold: true, x: 250 }); text('Catégorie', { bold: true, x: 400 }); text('Valeur', { bold: true, x: 490 }); y -= 6;
    page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 0.6, color: grey }); y -= 14;
    for (const r of items) {
      text(String(r.title).slice(0, 40)); text(r.ref || '-', { x: 250 }); text(CATEGORIES[r.category] || '-', { x: 400 });
      text(r.value_cents != null ? `${(r.value_cents / 100).toFixed(2).replace('.', ',')} €` : '-', { x: 490 }); y -= 13;
      if (r.condition) { text(`État : ${r.condition}`.slice(0, 90), { size: 8, color: grey, x: 60 }); y -= 12; }
    }
    y -= 16;
    for (const line of B.text) { text(line, { size: 9 }); y -= 12; }
    y -= 24;
    text("Pour l'employeur", { size: 10 }); text('Le/la salarié(e) : signature électronique dans ZotRH', { size: 10, x: 300 });
    return Logo.apply(companyId, Buffer.from(await pdf.save()));
  }
  async function sendBon(req, kind, item, date) {
    const e = q.get('SELECT * FROM employees WHERE id = ?', item.employee_id);
    const buf = await renderBon(kind, req.user.company_id, e, [item], date);
    const docId = storeDocument(req, e.id, 'materiel', date.slice(0, 7), `${BON[kind].title} - ${item.title}`.slice(0, 120), buf);
    q.run("UPDATE documents SET action = 'sign', folder = 'Matériel' WHERE id = ?", docId);
    q.run(`UPDATE employee_records SET ${kind === 'remise' ? 'remise_doc_id' : 'restit_doc_id'} = ? WHERE id = ?`, docId, item.id);
    return docId;
  }
  // Signature du bon de remise par le salarié : vaut accusé de réception
  if (signHooks) signHooks.push((doc) => {
    // Un bon peut couvrir plusieurs objets (fiche récapitulative) : chacun est confirmé
    q.run("UPDATE employee_records SET ack_at = ? WHERE remise_doc_id = ? AND kind = 'equipment' AND ack_at IS NULL", new Date().toISOString(), doc.id);
  });

  // ---------- Reprise d'un inventaire existant (Excel ou CSV) ----------
  const nrm = (x) => String(x ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const CAT_WORDS = [['ordinateur', /ordi|pc|portable|laptop|macbook|unite centrale/], ['telephone', /tel|phone|smartphone|iphone|samsung|mobile/], ['tablette', /tablette|ipad/],
    ['ecran', /ecran|clavier|souris|casque|chargeur|station|dock/], ['badge', /badge|cle|bip|carte d acces/], ['vehicule', /vehicule|voiture|camion|scooter|velo/],
    ['carburant', /carburant|peage|essence|total|carte card/], ['tenue', /tenue|epi|chaussure|gilet|uniforme|casque de chantier/], ['logiciel', /licence|abonnement|logiciel|office/]];
  const toIso = (v) => {
    if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(String(v ?? '').trim());
    if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
    return isDate(String(v ?? '').trim()) ? String(v).trim() : null;
  };
  app.post('/api/materiel/import', auth, role('admin'), require('express').raw({ type: () => true, limit: '10mb' }), async (req, res, next) => {
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier manquant');
      const ExcelJS = require('exceljs');
      const wb = new ExcelJS.Workbook();
      let rows = [];
      if (buf[0] === 0x50 && buf[1] === 0x4b) {
        await wb.xlsx.load(buf);
        const ws = wb.worksheets[0];
        ws.eachRow((row) => rows.push(row.values.slice(1).map((c) => (c && typeof c === 'object' && !(c instanceof Date) ? c.text ?? c.result ?? '' : c))));
      } else {
        const text = buf.toString('utf8').replace(/^\ufeff/, '');
        const sep = (text.split('\n')[0].match(/;/g) || []).length >= (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
        rows = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(sep).map((c) => c.replace(/^"|"$/g, '').trim()));
      }
      // Ligne d'en-têtes : la première qui nomme un salarié et un matériel
      const hi = rows.findIndex((r) => r.some((c) => /salari|nom|collaborat|agent/.test(nrm(c))) && r.some((c) => /materiel|designation|equipement|objet|article/.test(nrm(c))));
      if (hi < 0) throw bad('En-têtes introuvables : il faut au moins une colonne « Salarié » (ou « Nom ») et une colonne « Matériel » (ou « Désignation »)');
      const H = rows[hi].map(nrm);
      const col = (re) => H.findIndex((h) => re.test(h));
      const C = { who: col(/salari|collaborat|agent|nom et prenom|nom prenom/), last: col(/^nom$/), first: col(/^prenom$/), title: col(/materiel|designation|equipement|objet|article/),
        cat: col(/categorie|type/), ref: col(/ref|serie|numero|imei|immatric/), date: col(/date de remise|remis le|date remise|^date$/), value: col(/valeur|prix|montant/),
        cond: col(/etat|condition/), status: col(/statut|situation/), ret: col(/restitu|rendu|retour/) };
      const emps = q.all('SELECT * FROM employees WHERE company_id = ?', req.user.company_id);
      const find = (text) => {
        const words = new Set(nrm(text).split(' ').filter(Boolean));
        const has = (n) => { const t = nrm(n).split(' ').filter(Boolean); return t.length > 0 && t.every((w) => words.has(w)); };
        const m = emps.filter((e) => has(e.last_name) && has(e.first_name));
        return m.length === 1 ? m[0] : null;
      };
      let created = 0; const skipped = [];
      for (const r of rows.slice(hi + 1)) {
        const name = C.who >= 0 ? r[C.who] : `${r[C.last] ?? ''} ${r[C.first] ?? ''}`;
        const title = String(r[C.title] ?? '').trim();
        if (!title && !String(name).trim()) continue;
        const e = find(name);
        if (!e) { skipped.push(`${String(name).trim() || '(sans nom)'} : salarié non reconnu`); continue; }
        if (!title) { skipped.push(`${e.first_name} ${e.last_name} : désignation vide`); continue; }
        const catText = nrm(`${C.cat >= 0 ? r[C.cat] : ''} ${title}`);
        const category = CAT_WORDS.find(([, re]) => re.test(catText))?.[0] || 'autre';
        const ret = C.ret >= 0 ? toIso(r[C.ret]) : null;
        const st = nrm(C.status >= 0 ? r[C.status] : '');
        const status = ret || /restitu|rendu/.test(st) ? 'restitue' : /perdu|vol/.test(st) ? 'perdu' : /hs|hors service|casse/.test(st) ? 'hs' : 'remis';
        const ref = C.ref >= 0 ? String(r[C.ref] ?? '').trim() : '';
        if (q.get("SELECT 1 FROM employee_records WHERE employee_id = ? AND kind = 'equipment' AND title = ? AND COALESCE(ref, '') = ?", e.id, title.slice(0, 150), ref.slice(0, 80))) { skipped.push(`${e.first_name} ${e.last_name} : « ${title} » déjà dans l'inventaire`); continue; }
        const m = clean({ title, category, status, date: C.date >= 0 ? toIso(r[C.date]) : null, ref, value: C.value >= 0 ? String(r[C.value] ?? '').replace(/[€\s]/g, '') : null, condition: C.cond >= 0 ? String(r[C.cond] ?? '') : '' });
        q.run(`INSERT INTO employee_records (company_id, employee_id, kind, title, category, status, date, details, ref, value_cents, condition, returned_at, created_by)
          VALUES (?,?, 'equipment', ?,?,?,?,?,?,?,?,?,?)`, req.user.company_id, e.id, m.title, m.category, m.status, m.date, 'Repris de l\'inventaire existant', m.ref, Number.isFinite(m.value) ? m.value : null, m.condition, ret, req.user.id);
        created++;
      }
      audit(req, 'materiel.import', { created, skipped: skipped.length });
      res.json({ created, skipped });
    } catch (err) { next(err); }
  });

  // ---------- Inventaire (administrateur) ----------
  app.get('/api/materiel', auth, role('admin'), (req, res) => {
    const rows = q.all(`SELECT r.*, e.first_name, e.last_name, e.job_title, e.active, e.exit_date FROM employee_records r JOIN employees e ON e.id = r.employee_id
      WHERE r.company_id = ? AND r.kind = 'equipment' ORDER BY e.last_name, e.first_name, r.date DESC`, req.user.company_id).map(out);
    res.json({ items: rows, categories: CATEGORIES, statuses: STATUS });
  });

  app.post('/api/materiel', auth, role('admin'), async (req, res, next) => {
    try {
      const e = ownEmployee(req, (req.body || {}).employee_id);
      const m = clean({ date: today(), ...req.body });
      const r = q.run(`INSERT INTO employee_records (company_id, employee_id, kind, title, category, status, date, details, ref, value_cents, condition, created_by)
        VALUES (?,?, 'equipment', ?,?,?,?,?,?,?,?,?)`, req.user.company_id, e.id, m.title, m.category, m.status, m.date, m.details, m.ref, m.value, m.condition, req.user.id);
      const id = Number(r.lastInsertRowid);
      const docId = (req.body || {}).bon === false ? null : await sendBon(req, 'remise', q.get('SELECT * FROM employee_records WHERE id = ?', id), m.date || today());
      audit(req, 'materiel.remise', { employee_id: e.id, title: m.title, document_id: docId });
      res.status(201).json({ id, document_id: docId });
    } catch (err) { next(err); }
  });

  // Fiche récapitulative de tout le matériel détenu, envoyée à signer : le salarié atteste avoir ce matériel
  app.post('/api/materiel/fiche/:employeeId/envoyer', auth, role('admin'), async (req, res, next) => {
    try {
      const e = ownEmployee(req, req.params.employeeId);
      const items = q.all("SELECT * FROM employee_records WHERE employee_id = ? AND kind = 'equipment' AND (status IS NULL OR status IN ('remis','a_restituer')) ORDER BY date, id", e.id);
      if (!items.length) throw bad("Aucun matériel enregistré pour ce salarié : complétez d'abord « Qui a quoi » ou l'inventaire");
      const date = today();
      const buf = await renderBon('remise', req.user.company_id, e, items, date);
      const docId = storeDocument(req, e.id, 'materiel', date.slice(0, 7), `Fiche de remise du matériel (${items.length} objet${items.length > 1 ? 's' : ''})`, buf);
      q.run("UPDATE documents SET action = 'sign', folder = 'Matériel' WHERE id = ?", docId);
      q.run(`UPDATE employee_records SET remise_doc_id = ? WHERE id IN (${items.map(() => '?').join(',')}) AND ack_at IS NULL`, docId, ...items.map((i) => i.id));
      audit(req, 'materiel.fiche_envoyee', { employee_id: e.id, items: items.length, document_id: docId });
      res.status(201).json({ document_id: docId, items: items.length });
    } catch (err) { next(err); }
  });

  // Bon de remise pour du matériel déjà enregistré (ex. repris d'un tableau) : envoyé à signer dans le coffre-fort
  app.post('/api/materiel/:id/bon', auth, role('admin'), async (req, res, next) => {
    try {
      const r = q.get("SELECT * FROM employee_records WHERE id = ? AND company_id = ? AND kind = 'equipment'", req.params.id, req.user.company_id);
      if (!r) throw new HttpError(404, 'Matériel introuvable');
      if (r.ack_at) throw bad('Réception déjà confirmée');
      const docId = await sendBon(req, 'remise', r, r.date || today());
      audit(req, 'materiel.bon', { id: r.id, document_id: docId });
      res.status(201).json({ document_id: docId });
    } catch (err) { next(err); }
  });

  const own = (req) => {
    const r = q.get("SELECT * FROM employee_records WHERE id = ? AND company_id = ? AND kind = 'equipment'", req.params.id, req.user.company_id);
    if (!r) throw new HttpError(404, 'Matériel introuvable');
    return r;
  };

  app.put('/api/materiel/:id', auth, role('admin'), async (req, res, next) => {
   try {
    const cur = own(req);
    const m = clean(req.body || {}, cur);
    // Restitution : date de retour enregistrée ; nouvelle attribution à un autre salarié : nouvel accusé à recueillir
    const returned = ['restitue', 'perdu', 'hs'].includes(m.status) ? (cur.returned_at || (isDate(req.body.returned_at) ? req.body.returned_at : today())) : null;
    let employeeId = cur.employee_id, ack = cur.ack_at;
    if (req.body.employee_id && Number(req.body.employee_id) !== cur.employee_id) { employeeId = ownEmployee(req, req.body.employee_id).id; ack = null; }
    q.run(`UPDATE employee_records SET employee_id=?, title=?, category=?, status=?, date=?, details=?, ref=?, value_cents=?, condition=?, returned_at=?, ack_at=?,
      updated_at=datetime('now') WHERE id=?`, employeeId, m.title, m.category, m.status, m.date, m.details, m.ref, m.value, m.condition, returned, ack, cur.id);
    // Bons : restitution (ou perte, panne) d'un matériel détenu ; remise à un nouveau détenteur
    const wasHeld = ['remis', 'a_restituer'].includes(cur.status || 'remis');
    const item = q.get('SELECT * FROM employee_records WHERE id = ?', cur.id);
    let docId = null;
    if (req.body.bon !== false) {
      if (wasHeld && ['restitue', 'perdu', 'hs'].includes(m.status)) docId = await sendBon(req, m.status, { ...item, employee_id: cur.employee_id }, returned || today());
      else if (employeeId !== cur.employee_id) docId = await sendBon(req, 'remise', item, m.date || today());
    }
    audit(req, 'materiel.update', { id: cur.id, status: m.status, employee_id: employeeId, document_id: docId });
    res.json({ ok: true, document_id: docId });
   } catch (err) { next(err); }
  });

  app.delete('/api/materiel/:id', auth, role('admin'), (req, res) => {
    const cur = own(req);
    q.run('DELETE FROM employee_records WHERE id = ?', cur.id);
    audit(req, 'materiel.delete', { id: cur.id, title: cur.title });
    res.json({ ok: true });
  });

  // ---------- Côté salarié : mon matériel et accusé de réception ----------
  app.get('/api/me/materiel', auth, (req, res) => {
    if (!req.user.employee_id) return res.json([]);
    try { dedupe(req.user.company_id); } catch { /* données atypiques */ }
    res.json(q.all("SELECT * FROM employee_records WHERE employee_id = ? AND kind = 'equipment' ORDER BY (status IN ('restitue','perdu','hs')), date DESC", req.user.employee_id)
      .map(out).map(({ details, ...x }) => x)); // les remarques internes du service RH restent internes
  });

  // Le salarié demande lui-même sa fiche de remise à signer : elle arrive dans son coffre-fort (dossier Matériel)
  app.post('/api/me/materiel/fiche', auth, async (req, res, next) => {
    try {
      if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
      const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', req.user.employee_id, req.user.company_id);
      const items = q.all("SELECT * FROM employee_records WHERE employee_id = ? AND kind = 'equipment' AND (status IS NULL OR status IN ('remis','a_restituer')) ORDER BY date, id", e.id);
      if (!items.length) throw bad('Aucun matériel en votre possession');
      // Fiche déjà envoyée et pas encore signée, pour exactement ce matériel : on la réutilise
      const open = q.get(`SELECT d.id FROM documents d WHERE d.employee_id = ? AND d.kind = 'materiel' AND d.action = 'sign' AND d.action_done_at IS NULL
        AND d.id IN (SELECT remise_doc_id FROM employee_records WHERE employee_id = ? AND kind = 'equipment') ORDER BY d.id DESC LIMIT 1`, e.id, e.id);
      const covered = open && items.every((i) => i.remise_doc_id === open.id || i.ack_at);
      if (covered) return res.json({ document_id: open.id, existing: true });
      const date = today();
      const buf = await renderBon('remise', req.user.company_id, e, items, date);
      const docId = storeDocument(req, e.id, 'materiel', date.slice(0, 7), `Fiche de remise du matériel (${items.length} objet${items.length > 1 ? 's' : ''})`, buf, { notify: false });
      q.run("UPDATE documents SET action = 'sign', folder = 'Matériel' WHERE id = ?", docId);
      q.run(`UPDATE employee_records SET remise_doc_id = ? WHERE id IN (${items.map(() => '?').join(',')})`, docId, ...items.map((i) => i.id));
      audit(req, 'materiel.fiche_demandee', { employee_id: e.id, items: items.length, document_id: docId });
      res.status(201).json({ document_id: docId, items: items.length });
    } catch (err) { next(err); }
  });

  app.post('/api/me/materiel/:id/ack', auth, (req, res) => {
    const r = q.get("SELECT * FROM employee_records WHERE id = ? AND kind = 'equipment' AND employee_id = ?", req.params.id, req.user.employee_id || -1);
    if (!r) throw new HttpError(404, 'Matériel introuvable');
    if (r.ack_at) throw bad('Réception déjà confirmée');
    const now = new Date().toISOString();
    q.run('UPDATE employee_records SET ack_at = ?, ack_ip = ? WHERE id = ?', now, req.ip, r.id);
    audit(req, 'materiel.ack', { id: r.id, title: r.title });
    res.json({ ok: true, ack_at: now });
  });

  // ---------- Fiche de remise (PDF) : matériel détenu, conditions d'utilisation, signatures ----------
  app.get('/api/materiel/fiche/:employeeId.pdf', auth, async (req, res, next) => {
    try {
      const self = Number(req.params.employeeId) === req.user.employee_id;
      if (!self && req.user.role !== 'admin') throw new HttpError(403, 'Accès réservé');
      const e = ownEmployee(req, req.params.employeeId);
      const c = q.get('SELECT name FROM companies WHERE id = ?', req.user.company_id);
      const items = q.all("SELECT * FROM employee_records WHERE employee_id = ? AND kind = 'equipment' AND (status IS NULL OR status IN ('remis','a_restituer')) ORDER BY date", e.id);
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
      const safe = (t) => String(t ?? '').replace(/[–—]/g, '-').replace(/[’]/g, "'").replace(/[^\x20-\x7E -ÿ€]/g, '');
      const bordeaux = rgb(0.45, 0.09, 0.16), grey = rgb(0.35, 0.35, 0.35);
      let page = pdf.addPage([595, 842]), y = 790;
      const text = (t, o = {}) => { page.drawText(safe(t), { x: o.x ?? 50, y, size: o.size ?? 10, font: o.bold ? bold : font, color: o.color }); };
      text(`${c.name} - Fiche de remise de matériel professionnel`, { size: 15, bold: true, color: bordeaux }); y -= 22;
      text(`Salarié(e) : ${e.first_name} ${e.last_name}${e.job_title ? ` - ${e.job_title}` : ''}`, { size: 11 }); y -= 16;
      text(`Édité le ${frDate(today())}`, { size: 9, color: grey }); y -= 26;
      text('Matériel', { bold: true }); text('Référence / n° de série', { bold: true, x: 250 }); text('Remis le', { bold: true, x: 400 }); text('Valeur', { bold: true, x: 480 }); y -= 6;
      page.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 0.6, color: grey }); y -= 14;
      for (const r of items) {
        if (y < 220) { page = pdf.addPage([595, 842]); y = 790; }
        text(`${r.title}`.slice(0, 40)); text(r.ref || '-', { x: 250 }); text(frDate(r.date) || '-', { x: 400 });
        text(r.value_cents != null ? `${(r.value_cents / 100).toFixed(2).replace('.', ',')} €` : '-', { x: 480 }); y -= 13;
        if (r.condition) { text(`État à la remise : ${r.condition}`.slice(0, 90), { size: 8, color: grey, x: 60 }); y -= 12; }
        if (r.ack_at) { text(`Réception confirmée dans ZotRH le ${frDate(r.ack_at.slice(0, 10))}`, { size: 8, color: grey, x: 60 }); y -= 12; }
      }
      if (!items.length) { text('Aucun matériel actuellement remis.', { color: grey }); y -= 14; }
      y -= 16;
      for (const line of [
        'Le matériel ci-dessus est mis à disposition pour un usage professionnel. Le/la salarié(e) en prend soin, signale',
        'sans délai toute panne, perte ou vol, et le restitue en bon état à la fin de son contrat ou sur demande de l\'employeur.',
        'Aucune retenue sur salaire ne peut être pratiquée pour du matériel endommagé, sauf faute lourde (jurisprudence constante).',
      ]) { text(line, { size: 9 }); y -= 12; }
      y -= 30;
      text("Pour l'employeur (date et signature)", { size: 10 }); text('Le/la salarié(e) (date et signature)', { size: 10, x: 320 });
      res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store')
        .set('Content-Disposition', `attachment; filename="remise-materiel-${safe(e.last_name).replace(/[^\w-]/g, '_')}.pdf"`).send(await Logo.apply(req.user.company_id, Buffer.from(await pdf.save())));
    } catch (err) { next(err); }
  });

  // ---------- Tableau « oui / non » par salarié (téléphone, ordinateur, accessoires) ----------
  const E = require('../lib/equipement');
  q.run(`CREATE TABLE IF NOT EXISTS equipment_grid (employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, item TEXT NOT NULL,
    state TEXT NOT NULL, ref TEXT, note TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (employee_id, item))`);
  try { q.run('ALTER TABLE companies ADD COLUMN equipment_items TEXT'); } catch { /* déjà présente */ }
  const itemsFor = (cid) => { try { return E.itemsOf(JSON.parse(q.get('SELECT equipment_items FROM companies WHERE id = ?', cid)?.equipment_items || 'null')); } catch { return E.ITEMS; } };
  /** Colonnes du tableau « Qui a quoi » : ajout, retrait, renommage, ordre. */
  app.put('/api/materiel-colonnes', auth, role('admin'), (req, res) => {
    const list = (Array.isArray(req.body?.items) ? req.body.items : []).map((x) => ({ key: str(String(x.key || ''), 30), label: str(String(x.label || ''), 40) })).filter((x) => x.label).slice(0, 20);
    if (!list.length) throw bad('Gardez au moins une colonne');
    const items = E.itemsOf(list);
    if (new Set(items.map((i) => i.key)).size !== items.length) throw bad('Deux colonnes portent le même nom');
    q.run('UPDATE companies SET equipment_items = ? WHERE id = ?', JSON.stringify(items.map((i) => ({ key: i.key, label: i.label }))), req.user.company_id);
    audit(req, 'materiel.colonnes', { n: items.length });
    res.json({ items: items.map(({ key, label }) => ({ key, label })) });
  });

  // Matériel repris d'un tableau de suivi (« Ordinateur : OK - S4N0… », « Badge portail / Clef / Veut souris ») :
  // remis en ordre une fois pour toutes, une ligne par objet avec sa référence ; « Perso » et « Veut … »
  // ne sont pas du matériel remis et passent dans le tableau « Qui a quoi ».
  function tidyImported(companyId) {
    const CAT = { souris: 'ecran', rehausseur: 'ecran', tapis: 'ecran', pochette: 'ecran', badge: 'badge', cle: 'badge', telephone: 'telephone', ordinateur: 'ordinateur' };
    const gridSet = (empId, item, st) => q.run(`INSERT INTO equipment_grid (employee_id, item, state, ref, note) VALUES (?,?,?,?,?)
      ON CONFLICT(employee_id, item) DO NOTHING`, empId, item, st.state, st.ref || null, st.note || null);
    let n = 0;
    for (const r of q.all("SELECT * FROM employee_records WHERE company_id = ? AND kind = 'equipment' AND remise_doc_id IS NULL AND ack_at IS NULL", companyId)) {
      const t = String(r.title || '');
      const main = /^(t[eé]l[eé]phone|ordinateur)\s*:\s*(.*)$/is.exec(t);
      if (main) {
        const item = /^ordi/i.test(main[1]) ? 'ordinateur' : 'telephone', c = E.mainCell(main[2]);
        if (!c || c.state === 'perso' || c.state === 'non' || c.state === 'autre') { if (c) gridSet(r.employee_id, item, c); q.run('DELETE FROM employee_records WHERE id = ?', r.id); n++; continue; }
        q.run('UPDATE employee_records SET title = ?, category = ?, ref = COALESCE(ref, ?), condition = COALESCE(condition, ?) WHERE id = ?', item === 'ordinateur' ? 'Ordinateur' : 'Téléphone', item, c.ref || null, c.note || null, r.id);
        n++; continue;
      }
      if (r.category === 'autre' && /[\n/]|\bveut\b|\ba tout\b|à tout/i.test(t)) {
        const parts = E.otherCell(t);
        for (const [k, st] of Object.entries(parts)) {
          const it = E.ITEMS.find((x) => x.key === k);
          if (st.state === 'oui') q.run(`INSERT INTO employee_records (company_id, employee_id, kind, category, title, status, date, details, created_by) VALUES (?,?,'equipment',?,?,?,?,?,?)`,
            companyId, r.employee_id, CAT[k] || 'autre', it.label, r.status || 'remis', r.date, st.note ? `(${st.note})` : null, r.created_by);
          else gridSet(r.employee_id, k, st);
        }
        if (Object.keys(parts).length) { q.run('DELETE FROM employee_records WHERE id = ?', r.id); n++; }
      }
    }
    return n;
  }
  /**
   * Doublons (ex. après la fusion de deux fiches du même salarié) : même objet, sans numéro de série, remis le même jour
   * ou sans date, chez le même salarié. On garde celui dont la réception est confirmée (ou le plus ancien).
   */
  function dedupe(companyId) {
    const rows = q.all(`SELECT id, employee_id, title, category, ref, date, ack_at, remise_doc_id FROM employee_records
      WHERE company_id = ? AND kind = 'equipment' AND (status IS NULL OR status IN ('remis','a_restituer')) AND (ref IS NULL OR ref = '') ORDER BY (ack_at IS NULL), id`, companyId);
    const seen = new Map(); let n = 0;
    for (const r of rows) {
      const k = `${r.employee_id}|${String(r.title).trim().toLowerCase()}|${r.category || ''}`;
      const keep = seen.get(k);
      if (!keep) { seen.set(k, r); continue; }
      if (keep.date && r.date && keep.date !== r.date) continue;
      if (!keep.date && r.date) q.run('UPDATE employee_records SET date = ? WHERE id = ?', r.date, keep.id);
      q.run('DELETE FROM employee_records WHERE id = ?', r.id); n++;
    }
    return n;
  }
  for (const c of q.all('SELECT id FROM companies')) { try { tidyImported(c.id); dedupe(c.id); } catch { /* données atypiques : laissées telles quelles */ } }

  app.get('/api/materiel-tableau', auth, role('admin'), (req, res) => {
    tidyImported(req.user.company_id); dedupe(req.user.company_id);
    const ITEMS = itemsFor(req.user.company_id);
    const emps = q.all(`SELECT e.id, e.first_name, e.last_name, e.job_title, e.contract_type, s.name AS site FROM employees e LEFT JOIN sites s ON s.id = e.site_id
      WHERE e.company_id = ? AND e.active = 1 AND COALESCE(e.hors_effectif, 0) = 0 ORDER BY e.last_name, e.first_name`, req.user.company_id);
    const recs = q.all("SELECT employee_id, title, category, status, ref FROM employee_records WHERE company_id = ? AND kind = 'equipment'", req.user.company_id);
    const grid = q.all('SELECT g.* FROM equipment_grid g JOIN employees e ON e.id = g.employee_id WHERE e.company_id = ?', req.user.company_id);
    res.json({ items: ITEMS.map(({ key, label, custom }) => ({ key, label, custom: Boolean(custom) })), defaults: E.ITEMS.map(({ key, label }) => ({ key, label })), states: E.STATES,
      rows: emps.map((e) => {
        const st = E.fromRecords(recs.filter((r) => r.employee_id === e.id), ITEMS);
        for (const g of grid.filter((x) => x.employee_id === e.id)) st[g.item] = { state: g.state, ref: g.ref || st[g.item]?.ref, note: g.note, manual: true };
        return { ...e, items: Object.fromEntries(ITEMS.map((it) => [it.key, st[it.key] || { state: 'non' }])) };
      }) });
  });
  app.put('/api/materiel-tableau', auth, role('admin'), (req, res) => {
    const { employee_id, item, state, ref, note } = req.body || {};
    if (!itemsFor(req.user.company_id).some((x) => x.key === item)) throw bad('Matériel inconnu');
    if (!E.STATES[state]) throw bad('État inconnu');
    if (!ownEmployee(req, employee_id)) throw new HttpError(404, 'Salarié introuvable');
    q.run(`INSERT INTO equipment_grid (employee_id, item, state, ref, note) VALUES (?,?,?,?,?)
      ON CONFLICT(employee_id, item) DO UPDATE SET state = excluded.state, ref = COALESCE(excluded.ref, equipment_grid.ref), note = COALESCE(excluded.note, equipment_grid.note), updated_at = datetime('now')`,
      Number(employee_id), item, state, str(ref || '', 80) || null, str(note || '', 200) || null);
    // « Oui » : l'objet entre dans l'inventaire du salarié (pour la fiche de remise à signer)
    if (state === 'oui') {
      const it = itemsFor(req.user.company_id).find((x) => x.key === item);
      const held = q.all("SELECT title, category FROM employee_records WHERE employee_id = ? AND kind = 'equipment' AND (status IS NULL OR status IN ('remis','a_restituer'))", Number(employee_id));
      const has = Object.keys(E.fromRecords(held, [it])).includes(item) && E.fromRecords(held, [it])[item]?.state === 'oui';
      const CAT = { souris: 'ecran', rehausseur: 'ecran', tapis: 'ecran', pochette: 'ecran', badge: 'badge', cle: 'badge', telephone: 'telephone', ordinateur: 'ordinateur' };
      if (!has) q.run("INSERT INTO employee_records (company_id, employee_id, kind, category, title, status, date, created_by) VALUES (?,?,'equipment',?,?,'remis',?,?)",
        req.user.company_id, Number(employee_id), CAT[item] || 'autre', it.label, today(), req.user.id);
    }
    audit(req, 'materiel.tableau', { employee_id, item, state });
    res.json({ ok: true });
  });

  return { CATEGORIES, STATUS };
}

module.exports = { register, CATEGORIES, STATUS };
