'use strict';
// Espace fournisseur (éditrice de ZotRH) : abonnements des structures clientes, salariés actifs du mois,
// montant selon la grille, factures PDF numérotées ; côté client, « Mon abonnement ». Page publique des tarifs.
// Accès fournisseur : adresses listées dans ZOTRH_OPERATOR_EMAILS (séparées par des virgules) ;
// à défaut, le créateur du premier espace du serveur.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const R = require('../lib/reunion');
const T = require('../lib/tarifs');

const STATUTS = { essai: 'Essai', actif: 'Actif', suspendu: 'Suspendu', resilie: 'Résilié', pilote: 'Client pilote (gratuit)' };
const REDUCED = ['APPRENTISSAGE', 'STAGE'];
const fr = (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const eur = (x) => `${Number(x).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} €`;

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock } = ctx;
  const today = () => R.localDate(clock());
  db.exec(`CREATE TABLE IF NOT EXISTS subscriptions (company_id INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE, plan TEXT NOT NULL DEFAULT 'complet',
      engagement TEXT NOT NULL DEFAULT 'annuel', status TEXT NOT NULL DEFAULT 'essai', start_date TEXT, launch_until TEXT, discount_pct REAL, billing_email TEXT, notes TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE, period TEXT,
      issued_at TEXT NOT NULL, due_at TEXT, data TEXT NOT NULL, ht_cents INTEGER NOT NULL, tva_cents INTEGER NOT NULL, ttc_cents INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'emise', paid_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));`);

  const isOperator = (user) => process.env.ZOTRH_COMMERCE === '1' && isPublisher(user);
  /** Éditrice de ZotRH sur ce serveur : adresses de ZOTRH_OPERATOR_EMAILS, sinon créatrice du premier espace. */
  const isPublisher = (user) => {
    const list = String(process.env.ZOTRH_OPERATOR_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (list.length) return list.includes(String(user.email || '').toLowerCase());
    const first = q.get('SELECT owner_user_id FROM companies ORDER BY id LIMIT 1');
    return Boolean(first && first.owner_user_id === user.id);
  };
  const operatorOnly = (req, res, next) => (isOperator(req.user) ? next() : next(new HttpError(403, 'Espace réservé à l\'éditrice de ZotRH')));
  const seller = () => { try { return JSON.parse(q.get("SELECT value FROM app_settings WHERE key = 'operator'")?.value || '{}'); } catch { return {}; } };

  /** Salariés actifs sur le mois (au moins un jour), hors fiches « hors effectif » ; apprentis et stagiaires à part. */
  function counts(companyId, period) {
    const start = `${period}-01`, end = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const rows = q.all(`SELECT contract_type FROM employees WHERE company_id = ? AND COALESCE(hors_effectif, 0) = 0 AND start_date <= ?
      AND COALESCE(exit_date, end_date, '9999-12-31') >= ? AND (active = 1 OR COALESCE(exit_date, end_date) IS NOT NULL)`, companyId, end, start);
    return { standard: rows.filter((r) => !REDUCED.includes(r.contract_type)).length, reduced: rows.filter((r) => REDUCED.includes(r.contract_type)).length };
  }
  const subOf = (companyId) => q.get('SELECT * FROM subscriptions WHERE company_id = ?', companyId) || { company_id: companyId, plan: 'complet', engagement: 'annuel', status: 'essai' };
  function estimate(companyId, period) {
    const s = subOf(companyId), n = counts(companyId, period);
    const m = T.monthly(s.plan, n, { engagement: s.engagement, launch: Boolean(s.launch_until && `${period}-01` <= s.launch_until), discount_pct: s.discount_pct });
    if (seller().franchise) { m.tva = 0; m.tva_pct = 0; m.ttc = m.ht; }
    if (s.status === 'pilote') { m.lines.push({ label: 'Client pilote : gratuit', amount: -m.ht }); m.ht = 0; m.tva = 0; m.ttc = 0; }
    return { sub: s, counts: n, ...m };
  }
  const periodOf = (p) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(p || '') ? p : today().slice(0, 7));

  // ---------- Public : grille tarifaire ----------
  app.get('/api/public/tarifs', (req, res) => res.json({ plans: T.PLANS, rules: T.RULES, setup: T.SETUP.map(([max, fee]) => ({ max: max === Infinity ? null : max, fee })), statuts: STATUTS }));

  // ---------- Fournisseur ----------
  app.get('/api/fournisseur', auth, operatorOnly, (req, res) => {
    const period = periodOf(req.query.period);
    const rows = q.all('SELECT id, name, siret, created_at FROM companies ORDER BY name').map((c) => {
      const e = estimate(c.id, period);
      const inv = q.get('SELECT id, number, status FROM invoices WHERE company_id = ? AND period = ?', c.id, period);
      return { ...c, sub: e.sub, counts: e.counts, ht: e.ht, ttc: e.ttc, invoice: inv || null, setup_fee: T.setupFee(e.counts.standard + e.counts.reduced) };
    });
    const billable = rows.filter((r) => ['actif', 'essai'].includes(r.sub.status));
    res.json({ period, rows, plans: T.PLANS, statuts: STATUTS, seller: seller(), mrr: Math.round(rows.filter((r) => r.sub.status === 'actif').reduce((s, r) => s + r.ht, 0) * 100) / 100, billable: billable.length,
      operator_env: Boolean(String(process.env.ZOTRH_OPERATOR_EMAILS || '').trim()) });
  });
  app.put('/api/fournisseur/abonnements/:companyId', auth, operatorOnly, (req, res) => {
    const c = q.get('SELECT id FROM companies WHERE id = ?', Number(req.params.companyId));
    if (!c) throw new HttpError(404, 'Structure introuvable');
    const b = req.body || {};
    if (b.plan && !T.PLANS[b.plan]) throw bad('Offre inconnue');
    if (b.status && !STATUTS[b.status]) throw bad('Statut inconnu');
    const date = (x) => (x === '' || x == null ? null : /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : (() => { throw bad('Date invalide'); })());
    const cur = subOf(c.id);
    q.run(`INSERT INTO subscriptions (company_id, plan, engagement, status, start_date, launch_until, discount_pct, billing_email, notes) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(company_id) DO UPDATE SET plan=excluded.plan, engagement=excluded.engagement, status=excluded.status, start_date=excluded.start_date, launch_until=excluded.launch_until,
      discount_pct=excluded.discount_pct, billing_email=excluded.billing_email, notes=excluded.notes, updated_at=datetime('now')`,
    c.id, b.plan || cur.plan, b.engagement === 'mensuel' ? 'mensuel' : b.engagement === 'annuel' ? 'annuel' : cur.engagement, b.status || cur.status,
    b.start_date === undefined ? cur.start_date || null : date(b.start_date), b.launch_until === undefined ? cur.launch_until || null : date(b.launch_until),
    b.discount_pct === undefined ? cur.discount_pct ?? null : (b.discount_pct === '' ? null : Math.max(0, Math.min(100, Number(String(b.discount_pct).replace(',', '.')) || 0))),
    b.billing_email === undefined ? cur.billing_email || null : String(b.billing_email || '').trim().slice(0, 120) || null, b.notes === undefined ? cur.notes || null : String(b.notes || '').slice(0, 1000) || null);
    audit(req, 'fournisseur.abonnement', { company_id: c.id });
    res.json({ ok: true });
  });
  app.get('/api/fournisseur/vendeur', auth, operatorOnly, (req, res) => res.json(seller()));
  app.put('/api/fournisseur/vendeur', auth, operatorOnly, (req, res) => {
    const b = req.body || {}, s = (k, n) => String(b[k] || '').trim().slice(0, n);
    const v = { name: s('name', 120), siret: s('siret', 20), address: s('address', 300), tva_number: s('tva_number', 30), email: s('email', 120), iban: s('iban', 40), bic: s('bic', 15), mentions: s('mentions', 500), franchise: Boolean(b.franchise) };
    q.run("INSERT INTO app_settings (key, value) VALUES ('operator', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(v));
    res.json(v);
  });

  /** Facture du mois pour une structure (une seule par mois). */
  function createInvoice(companyId, period) {
    if (q.get('SELECT 1 FROM invoices WHERE company_id = ? AND period = ?', companyId, period)) throw bad('Facture déjà émise pour ce mois');
    const e = estimate(companyId, period), v = seller(), co = q.get('SELECT * FROM companies WHERE id = ?', companyId);
    if (!v.name || !v.siret || !v.address) throw bad('Renseignez d\'abord vos informations de facturation (raison sociale, SIRET, adresse)');
    const year = today().slice(0, 4);
    const n = (q.get("SELECT COUNT(*) AS n FROM invoices WHERE number LIKE ?", `F-${year}-%`).n || 0) + 1;
    const number = `F-${year}-${String(n).padStart(4, '0')}`;
    const issued = today(), due = R.addDays(issued, 30);
    const data = { seller: v, client: { name: co.name, siret: co.siret, address: co.address, email: e.sub.billing_email || null }, period, plan: e.plan, counts: e.counts, lines: e.lines, tva_pct: e.tva_pct };
    const r = q.run('INSERT INTO invoices (number, company_id, period, issued_at, due_at, data, ht_cents, tva_cents, ttc_cents) VALUES (?,?,?,?,?,?,?,?,?)',
      number, companyId, period, issued, due, JSON.stringify(data), Math.round(e.ht * 100), Math.round(e.tva * 100), Math.round(e.ttc * 100));
    return Number(r.lastInsertRowid);
  }
  app.post('/api/fournisseur/factures', auth, operatorOnly, (req, res) => {
    const b = req.body || {}, period = periodOf(b.period);
    if (b.all) {
      const out = [];
      for (const c of q.all("SELECT company_id FROM subscriptions WHERE status = 'actif'")) {
        try { out.push(createInvoice(c.company_id, period)); } catch { /* déjà émise ou vendeur incomplet */ }
      }
      audit(req, 'fournisseur.factures', { period, count: out.length });
      return res.status(201).json({ created: out.length });
    }
    const id = createInvoice(Number(b.company_id), period);
    audit(req, 'fournisseur.facture', { id });
    res.status(201).json({ id });
  });
  app.get('/api/fournisseur/factures', auth, operatorOnly, (req, res) => {
    res.json(q.all('SELECT i.id, i.number, i.company_id, i.period, i.issued_at, i.due_at, i.ht_cents, i.tva_cents, i.ttc_cents, i.status, i.paid_at, c.name FROM invoices i JOIN companies c ON c.id = i.company_id ORDER BY i.id DESC LIMIT 500'));
  });
  app.put('/api/fournisseur/factures/:id', auth, operatorOnly, (req, res) => {
    const i = q.get('SELECT * FROM invoices WHERE id = ?', Number(req.params.id));
    if (!i) throw new HttpError(404, 'Facture introuvable');
    const paid = (req.body || {}).status === 'payee';
    q.run('UPDATE invoices SET status = ?, paid_at = ? WHERE id = ?', paid ? 'payee' : 'emise', paid ? today() : null, i.id);
    res.json({ ok: true });
  });
  app.get('/api/fournisseur/factures.csv', auth, operatorOnly, (req, res) => {
    const cell = (x) => { const s = String(x ?? ''); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = q.all('SELECT i.*, c.name FROM invoices i JOIN companies c ON c.id = i.company_id ORDER BY i.id');
    const lines = [['Numéro', 'Client', 'Mois', 'Émise le', 'Échéance', 'HT', 'TVA', 'TTC', 'Statut', 'Payée le'].join(';'),
      ...rows.map((i) => [i.number, i.name, i.period, fr(i.issued_at), fr(i.due_at), (i.ht_cents / 100).toFixed(2).replace('.', ','), (i.tva_cents / 100).toFixed(2).replace('.', ','), (i.ttc_cents / 100).toFixed(2).replace('.', ','), i.status === 'payee' ? 'payée' : 'émise', fr(i.paid_at)].map(cell).join(';'))];
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="factures-zotrh.csv"').send('﻿' + lines.join('\r\n'));
  });

  async function renderInvoice(i) {
    const d = JSON.parse(i.data), v = d.seller, c = d.client;
    const pdf = await PDFDocument.create(), page = pdf.addPage([595, 842]);
    const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const safe = (t) => String(t ?? '').replace(/[‘’]/g, "'").replace(/[–—]/g, '-').replace(/[^\x20-\x7E -ÿ€]/g, '');
    const bord = rgb(0.43, 0.11, 0.17), grey = rgb(0.4, 0.37, 0.35);
    const t = (s, x, y, o = {}) => page.drawText(safe(s), { x, y, size: o.size || 10, font: o.bold ? bold : font, color: o.color || rgb(0.1, 0.08, 0.08) });
    const right = (s, xr, y, o = {}) => t(s, xr - (o.bold ? bold : font).widthOfTextAtSize(safe(s), o.size || 10), y, o);
    let y = 790;
    t(v.name, 50, y, { bold: true, size: 13, color: bord }); y -= 15;
    for (const l of [v.address, `SIRET ${v.siret}`, v.tva_number ? `TVA ${v.tva_number}` : '', v.email].filter(Boolean)) { t(l, 50, y, { size: 9, color: grey }); y -= 12; }
    t(`FACTURE ${i.number}`, 360, 790, { bold: true, size: 14 });
    t(`Date : ${fr(i.issued_at)}`, 360, 772); t(`Échéance : ${fr(i.due_at)}`, 360, 758); t(`Période : ${i.period.slice(5)}/${i.period.slice(0, 4)}`, 360, 744);
    y = 690; t('Facturé à', 360, y, { bold: true }); y -= 14;
    for (const l of [c.name, c.address, c.siret ? `SIRET ${c.siret}` : ''].filter(Boolean)) { t(l, 360, y, { size: 9.5 }); y -= 12; }
    y = 610;
    page.drawRectangle({ x: 50, y: y - 4, width: 495, height: 18, color: rgb(0.97, 0.92, 0.93) });
    t('Désignation', 56, y, { bold: true }); right('Montant HT', 539, y, { bold: true }); y -= 22;
    t(`Abonnement ZotRH - ${T.PLANS[d.plan]?.label || d.plan} - ${i.period.slice(5)}/${i.period.slice(0, 4)}`, 56, y, { bold: true }); y -= 16;
    for (const l of d.lines) { t(l.label, 64, y, { size: 9.5 }); right(eur(l.amount), 539, y, { size: 9.5 }); y -= 14; }
    y -= 8; page.drawLine({ start: { x: 330, y }, end: { x: 545, y }, thickness: 0.6, color: grey }); y -= 16;
    right('Total HT', 460, y); right(eur(i.ht_cents / 100), 539, y); y -= 15;
    right(v.franchise ? 'TVA non applicable' : `TVA ${String(d.tva_pct).replace('.', ',')} % (La Réunion)`, 460, y); right(eur(i.tva_cents / 100), 539, y); y -= 17;
    right('Total TTC', 460, y, { bold: true }); right(eur(i.ttc_cents / 100), 539, y, { bold: true }); y -= 40;
    const notes = [v.franchise ? 'TVA non applicable, article 293 B du Code général des impôts.' : '',
      `Paiement à réception, au plus tard le ${fr(i.due_at)}, par virement${v.iban ? ` : IBAN ${v.iban}${v.bic ? ` - BIC ${v.bic}` : ''}` : ''}.`,
      'En cas de retard : pénalités au taux de trois fois le taux d\'intérêt légal et indemnité forfaitaire pour frais de recouvrement de 40 € (art. L441-10 du Code de commerce).',
      'Pas d\'escompte pour paiement anticipé.', v.mentions || ''].filter(Boolean);
    for (const n of notes) {
      let line = '';
      for (const w of safe(n).split(' ')) { if (font.widthOfTextAtSize(`${line} ${w}`, 8.5) > 495) { t(line, 50, y, { size: 8.5, color: grey }); y -= 11; line = w; } else line = line ? `${line} ${w}` : w; }
      if (line) { t(line, 50, y, { size: 8.5, color: grey }); y -= 13; }
    }
    if (i.status === 'payee') t(`PAYÉE LE ${fr(i.paid_at)}`, 360, 540, { bold: true, size: 13, color: rgb(0.12, 0.45, 0.25) });
    return Buffer.from(await pdf.save());
  }
  app.get('/api/fournisseur/factures/:id.pdf', auth, operatorOnly, async (req, res, next) => {
    try {
      const i = q.get('SELECT * FROM invoices WHERE id = ?', Number(req.params.id));
      if (!i) throw new HttpError(404, 'Facture introuvable');
      res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store').set('Content-Disposition', `attachment; filename="${i.number}.pdf"`).send(await renderInvoice(i));
    } catch (err) { next(err); }
  });

  // ---------- Côté client : mon abonnement ----------
  app.get('/api/abonnement', auth, role('admin'), (req, res) => {
    const period = today().slice(0, 7), e = estimate(req.user.company_id, period);
    res.json({ period, plan: e.plan, plan_label: T.PLANS[e.plan]?.label, status: e.sub.status, status_label: STATUTS[e.sub.status], engagement: e.sub.engagement, counts: e.counts, lines: e.lines, ht: e.ht, ttc: e.ttc, tva_pct: e.tva_pct,
      invoices: q.all('SELECT id, number, period, issued_at, ttc_cents, status FROM invoices WHERE company_id = ? ORDER BY id DESC', req.user.company_id) });
  });
  app.get('/api/abonnement/factures/:id.pdf', auth, role('admin'), async (req, res, next) => {
    try {
      const i = q.get('SELECT * FROM invoices WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
      if (!i) throw new HttpError(404, 'Facture introuvable');
      res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store').set('Content-Disposition', `attachment; filename="${i.number}.pdf"`).send(await renderInvoice(i));
    } catch (err) { next(err); }
  });

  // ---------- Mentions légales du site (obligatoires pour un site professionnel, loi pour la confiance dans
  // l'économie numérique, art. 6 III). Seuls les champs remplis par l'éditrice sont publiés : rien n'est repris
  // automatiquement des informations de facturation (adresse personnelle, IBAN…).
  const LEGAL_FIELDS = ['brand', 'publisher', 'status', 'siren', 'registry', 'tva', 'address', 'email', 'phone', 'director', 'host_name', 'host_address', 'host_phone', 'dpo'];
  const HOST_DEFAULT = { host_name: 'OVH SAS', host_address: '2 rue Kellermann, 59100 Roubaix, France', host_phone: '1007' };
  const legal = () => { try { return { ...HOST_DEFAULT, ...JSON.parse(q.get("SELECT value FROM app_settings WHERE key = 'legal'")?.value || '{}') }; } catch { return { ...HOST_DEFAULT }; } };
  const publisherOnly = (req, res, next) => (isPublisher(req.user) ? next() : next(new HttpError(403, 'Réservé à l\'éditrice de ZotRH')));
  app.get('/api/editeur/mentions', auth, publisherOnly, (req, res) => res.json(legal()));
  app.put('/api/editeur/mentions', auth, publisherOnly, (req, res) => {
    const b = req.body || {}, v = {};
    for (const k of LEGAL_FIELDS) v[k] = String(b[k] ?? '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 300);
    if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) throw bad('Adresse e-mail invalide');
    q.run("INSERT INTO app_settings (key, value) VALUES ('legal', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(v));
    audit(req, 'editeur.mentions', {});
    res.json(legal());
  });
  app.get(['/mentions-legales', '/mentions-legales.html'], (req, res) => {
    const L = legal(), h = (x) => String(x || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const line = (label, val) => (val ? `<p><strong>${label} :</strong> ${h(val)}</p>` : '');
    const brand = L.brand || 'ZotRH';
    res.set('Cache-Control', 'no-cache').type('html').send(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mentions légales · ${h(brand)}</title><link rel="icon" href="/logo.svg" type="image/svg+xml"><link rel="stylesheet" href="/style.css">
<style>body{background:var(--bg,#f6f3f0)} .ml{max-width:760px;margin:0 auto;padding:32px 16px 64px} .ml h2{margin-top:28px;font-size:1.15rem} .ml p{margin:6px 0;line-height:1.55}</style></head>
<body><main class="ml"><p><a href="/">‹ Retour à ${h(brand)}</a></p><h1>Mentions légales</h1>
<h2>Éditeur du site</h2>${line('Nom commercial', brand)}${line('Éditeur', L.publisher)}${line('Statut', L.status)}${line('SIREN / SIRET', L.siren)}${line('Immatriculation', L.registry)}${line('N° de TVA', L.tva)}${line('Adresse', L.address)}${line('Contact', L.email)}${line('Téléphone', L.phone)}${line('Directrice ou directeur de la publication', L.director || L.publisher)}
${L.publisher || L.address || L.email ? '' : '<p class="muted">Informations de l\'éditeur en cours de mise à jour.</p>'}
<h2>Hébergement</h2>${line('Hébergeur', L.host_name)}${line('Adresse', L.host_address)}${line('Téléphone', L.host_phone)}<p>Les données sont hébergées en France.</p>
<h2>Données personnelles</h2><p>Les données des salariés sont traitées pour le compte de chaque employeur utilisateur, qui en est responsable. ${h(brand)} agit comme sous-traitant au sens du RGPD : hébergement en France, chiffrement des documents, accès limité selon le rôle, journal des accès.</p>
<p>Pour exercer vos droits (accès, rectification, effacement…), adressez-vous d'abord à votre employeur${L.dpo || L.email ? `, ou écrivez à ${h(L.dpo || L.email)}` : ''}. Vous pouvez aussi saisir la CNIL (cnil.fr).</p>
<h2>Cookies</h2><p>Le site n'utilise qu'un cookie technique de session, nécessaire à la connexion. Aucun cookie publicitaire ni de mesure d'audience.</p>
<h2>Propriété intellectuelle</h2><p>Le logiciel ${h(brand)}, sa marque, ses textes et ses visuels sont protégés. Toute reproduction sans autorisation est interdite.</p>
</main></body></html>`);
  });

  return { isOperator, isPublisher };
}

module.exports = { register };
