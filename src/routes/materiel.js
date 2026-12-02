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
  const { q, auth, role, audit, bad, HttpError, ownEmployee, clock } = ctx;
  const today = () => R.localDate(clock());
  const out = (r) => ({ id: r.id, employee_id: r.employee_id, title: r.title, category: r.category || 'autre', status: r.status || 'remis', date: r.date,
    ref: r.ref, value: r.value_cents != null ? r.value_cents / 100 : null, condition: r.condition, returned_at: r.returned_at, ack_at: r.ack_at,
    details: r.details, first_name: r.first_name, last_name: r.last_name, job_title: r.job_title, active: r.active, exit_date: r.exit_date || null });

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

  // ---------- Inventaire (administrateur) ----------
  app.get('/api/materiel', auth, role('admin'), (req, res) => {
    const rows = q.all(`SELECT r.*, e.first_name, e.last_name, e.job_title, e.active, e.exit_date FROM employee_records r JOIN employees e ON e.id = r.employee_id
      WHERE r.company_id = ? AND r.kind = 'equipment' ORDER BY e.last_name, e.first_name, r.date DESC`, req.user.company_id).map(out);
    res.json({ items: rows, categories: CATEGORIES, statuses: STATUS });
  });

  app.post('/api/materiel', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, (req.body || {}).employee_id);
    const m = clean({ date: today(), ...req.body });
    const r = q.run(`INSERT INTO employee_records (company_id, employee_id, kind, title, category, status, date, details, ref, value_cents, condition, created_by)
      VALUES (?,?, 'equipment', ?,?,?,?,?,?,?,?,?)`, req.user.company_id, e.id, m.title, m.category, m.status, m.date, m.details, m.ref, m.value, m.condition, req.user.id);
    audit(req, 'materiel.remise', { employee_id: e.id, title: m.title });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });

  const own = (req) => {
    const r = q.get("SELECT * FROM employee_records WHERE id = ? AND company_id = ? AND kind = 'equipment'", req.params.id, req.user.company_id);
    if (!r) throw new HttpError(404, 'Matériel introuvable');
    return r;
  };

  app.put('/api/materiel/:id', auth, role('admin'), (req, res) => {
    const cur = own(req);
    const m = clean(req.body || {}, cur);
    // Restitution : date de retour enregistrée ; nouvelle attribution à un autre salarié : nouvel accusé à recueillir
    const returned = ['restitue', 'perdu', 'hs'].includes(m.status) ? (cur.returned_at || (isDate(req.body.returned_at) ? req.body.returned_at : today())) : null;
    let employeeId = cur.employee_id, ack = cur.ack_at;
    if (req.body.employee_id && Number(req.body.employee_id) !== cur.employee_id) { employeeId = ownEmployee(req, req.body.employee_id).id; ack = null; }
    q.run(`UPDATE employee_records SET employee_id=?, title=?, category=?, status=?, date=?, details=?, ref=?, value_cents=?, condition=?, returned_at=?, ack_at=?,
      updated_at=datetime('now') WHERE id=?`, employeeId, m.title, m.category, m.status, m.date, m.details, m.ref, m.value, m.condition, returned, ack, cur.id);
    audit(req, 'materiel.update', { id: cur.id, status: m.status, employee_id: employeeId });
    res.json({ ok: true });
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
    res.json(q.all("SELECT * FROM employee_records WHERE employee_id = ? AND kind = 'equipment' ORDER BY (status IN ('restitue','perdu','hs')), date DESC", req.user.employee_id)
      .map(out).map(({ details, ...x }) => x)); // les remarques internes du service RH restent internes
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

  return { CATEGORIES, STATUS };
}

module.exports = { register, CATEGORIES, STATUS };
