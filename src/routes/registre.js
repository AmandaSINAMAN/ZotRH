'use strict';
const Logo = require('../lib/logo');
// Registre unique du personnel (art. L1221-13 et R1221-26 du Code du travail), tenu automatiquement à partir des
// fiches salariés : ordre chronologique des embauches, partie distincte pour les stagiaires, conservation
// 5 ans après le départ. Données complémentaires (nationalité, titre de travail…) chiffrées.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { encrypt, decrypt } = require('../lib/secret');
const R = require('../lib/reunion');

const ZONES = { FR: 'Française', UE: 'Union européenne, EEE ou Suisse', AUTRE: 'Autre (titre de travail obligatoire)' };
const CONTRACTS = { CDI: 'CDI', CDD: 'CDD', APPRENTISSAGE: "Contrat d'apprentissage", STAGE: 'Stage' };
const frDate = (d) => (d ? d.split('-').reverse().join('/') : '');
const str = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

function register(app, ctx) {
  const { q, auth, role, audit, bad, clock, ownEmployee } = ctx;
  const today = () => R.localDate(clock());
  const reg = (e) => (e.registre_enc ? JSON.parse(decrypt(e.registre_enc)) : {});
  const dsnId = (e) => { try { return e.dsn_identity_enc ? JSON.parse(decrypt(e.dsn_identity_enc)) : {}; } catch { return {}; } };

  function rows(companyId) {
    const t = today(), limit = R.addDays(t, -5 * 365 - 1);
    const sites = Object.fromEntries(q.all('SELECT id, name FROM sites WHERE company_id = ?', companyId).map((s) => [s.id, s.name]));
    const emps = q.all('SELECT * FROM employees WHERE company_id = ? ORDER BY start_date, id', companyId)
      .filter((e) => { const out = e.exit_date || (!e.active ? e.end_date : null); return !out || out >= limit; });
    const all = emps.map((e) => {
      const r = reg(e), id = dsnId(e);
      const exit = e.exit_date || (!e.active || (e.end_date && e.end_date < t) ? e.end_date : null);
      const sexe = r.sexe || (id.sex === 'M' ? 'Homme' : id.sex === 'F' ? 'Femme' : '');
      const row = {
        id: e.id, nom: id.birth_name || e.last_name, nom_usage: id.usage_name || '', prenoms: id.first_names || e.first_name,
        nationalite: r.nationalite || (r.zone === 'FR' ? 'Française' : ''), zone: r.zone || '', naissance: e.birth_date || id.birth_date || '', sexe,
        emploi: e.job_title || '', qualification: e.classification || '', entree: e.start_date, sortie: exit || '',
        contrat: `${CONTRACTS[e.contract_type] || e.contract_type}${e.weekly_hours < 35 && e.contract_type !== 'STAGE' ? ', temps partiel' : ''}${e.contract_type === 'CDD' && e.end_date ? ` jusqu'au ${frDate(e.end_date)}` : ''}`,
        mise_a_disposition: r.mise_a_disposition || '', titre: r.zone === 'AUTRE' ? [r.titre_type, r.titre_numero].filter(Boolean).join(' n° ') : '',
        titre_expire: r.zone === 'AUTRE' ? r.titre_expire || '' : '', stage: e.contract_type === 'STAGE', tuteur: r.tuteur || '', lieu: sites[e.site_id] || '',
        active: Boolean(e.active) && !exit,
      };
      const missing = [];
      if (!row.nationalite) missing.push('nationalité');
      if (!row.naissance) missing.push('date de naissance');
      if (!row.sexe) missing.push('sexe');
      if (!row.emploi) missing.push('emploi');
      if (!row.qualification && !row.stage) missing.push('qualification');
      if (row.zone === 'AUTRE' && !row.titre) missing.push('titre de travail');
      if (row.stage && !row.tuteur) missing.push('tuteur');
      const alerts = [];
      if (row.titre_expire && row.active) {
        if (row.titre_expire < t) alerts.push(`Titre de travail expiré le ${frDate(row.titre_expire)}`);
        else if (row.titre_expire <= R.addDays(t, 60)) alerts.push(`Titre de travail à renouveler avant le ${frDate(row.titre_expire)}`);
      }
      return { ...row, missing, alerts };
    });
    const salaries = all.filter((r) => !r.stage).map((r, i) => ({ ordre: i + 1, ...r }));
    const stagiaires = all.filter((r) => r.stage).map((r, i) => ({ ordre: i + 1, ...r }));
    return { salaries, stagiaires };
  }

  app.get('/api/registre', auth, role('admin'), async (req, res, next) => {
    try {
      const { salaries, stagiaires } = rows(req.user.company_id);
      const c = q.get('SELECT name, siret, address FROM companies WHERE id = ?', req.user.company_id);
      audit(req, 'registre.view', { format: req.query.format || 'json' });
      if (req.query.format === 'csv') {
        const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const head = ['Partie', 'N° d\'ordre', 'Nom', 'Nom d\'usage', 'Prénoms', 'Nationalité', 'Date de naissance', 'Sexe', 'Emploi', 'Qualification', 'Date d\'entrée', 'Date de sortie', 'Type de contrat', 'Entreprise de travail temporaire / mise à disposition', 'Titre de travail', 'Expiration du titre', 'Tuteur', 'Lieu'];
        const line = (p, r) => [p, r.ordre, r.nom, r.nom_usage, r.prenoms, r.nationalite, frDate(r.naissance), r.sexe, r.emploi, r.qualification, frDate(r.entree), frDate(r.sortie), r.contrat, r.mise_a_disposition, r.titre, frDate(r.titre_expire), r.tuteur, r.lieu].map(cell).join(';');
        const csv = '﻿' + [head.map(cell).join(';'), ...salaries.map((r) => line('Salariés', r)), ...stagiaires.map((r) => line('Stagiaires', r))].join('\r\n');
        return res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="registre-du-personnel.csv"').send(csv);
      }
      if (req.query.format === 'pdf') {
        const buf = await Logo.apply(c.id, await renderPdf(c, salaries, stagiaires, today()));
        return res.set('Content-Type', 'application/pdf').set('Content-Disposition', 'attachment; filename="registre-du-personnel.pdf"').send(buf);
      }
      res.json({ salaries, stagiaires, zones: ZONES, missing: [...salaries, ...stagiaires].filter((r) => r.missing.length).length });
    } catch (err) { next(err); }
  });

  app.get('/api/employees/:id/registre', auth, role('admin'), (req, res) => res.json(reg(ownEmployee(req, req.params.id))));

  app.put('/api/employees/:id/registre', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id), b = req.body || {};
    if (b.zone && !ZONES[b.zone]) throw bad('Nationalité : zone inconnue');
    if (b.titre_expire && !/^\d{4}-\d{2}-\d{2}$/.test(b.titre_expire)) throw bad("Date d'expiration invalide");
    if (b.sexe && !['Femme', 'Homme'].includes(b.sexe)) throw bad('Sexe : Femme ou Homme');
    const d = { zone: b.zone || '', nationalite: str(b.nationalite, 60) || (b.zone === 'FR' ? 'Française' : ''), sexe: b.sexe || '', titre_type: str(b.titre_type, 80),
      titre_numero: str(b.titre_numero, 40), titre_expire: b.titre_expire || '', mise_a_disposition: str(b.mise_a_disposition, 120), tuteur: str(b.tuteur, 120) };
    if (d.zone === 'AUTRE' && (!d.titre_type || !d.titre_numero)) throw bad('Salarié étranger hors UE : type et numéro du titre de travail obligatoires');
    q.run('UPDATE employees SET registre_enc = ? WHERE id = ?', encrypt(JSON.stringify(d)), e.id);
    if (str(b.birth_date, 10) && /^\d{4}-\d{2}-\d{2}$/.test(b.birth_date)) q.run('UPDATE employees SET birth_date = ? WHERE id = ?', b.birth_date, e.id);
    audit(req, 'registre.update', { employee_id: e.id });
    res.json({ ok: true });
  });

}

const safe = (t) => String(t ?? '').replace(/[  ]/g, ' ').replace(/[–—]/g, '-').replace(/[^\x0A\x20-\x7E -ÿ’€]/g, '');

async function renderPdf(company, salaries, stagiaires, date) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const bordeaux = rgb(0.43, 0.11, 0.17), grey = rgb(0.4, 0.37, 0.35), line = rgb(0.85, 0.8, 0.76);
  let page, y;
  const fit = (t, w, f, s) => { let x = safe(t); while (x && f.widthOfTextAtSize(x, s) > w) x = x.slice(0, -2) + '…'; return safe(x); };
  const newPage = (title) => {
    page = pdf.addPage([842, 595]); y = 555;
    page.drawText(safe(`REGISTRE UNIQUE DU PERSONNEL - ${company.name}`), { x: 30, y, size: 12, font: bold, color: bordeaux });
    page.drawText(safe(`${company.siret ? `SIRET ${company.siret} - ` : ''}édité le ${frDate(date)} - ${title}`), { x: 30, y: y - 14, size: 8, font, color: grey });
    y -= 34;
  };
  const table = (title, cols, data) => {
    newPage(title);
    const header = () => { let x = 30; for (const [h, w] of cols) { page.drawText(fit(h, w - 4, bold, 7), { x, y, size: 7, font: bold }); x += w; } y -= 4; page.drawLine({ start: { x: 30, y }, end: { x: 812, y }, thickness: 0.6, color: bordeaux }); y -= 11; };
    header();
    for (const r of data) {
      if (y < 40) { newPage(title); header(); }
      let x = 30;
      for (const [, w, get] of cols) { page.drawText(fit(get(r), w - 4, font, 7), { x, y, size: 7, font }); x += w; }
      y -= 5; page.drawLine({ start: { x: 30, y }, end: { x: 812, y }, thickness: 0.3, color: line }); y -= 10;
    }
    if (!data.length) page.drawText('Aucune inscription.', { x: 30, y, size: 8, font, color: grey });
  };
  table('Salariés (ordre chronologique des embauches)', [
    ['N°', 22, (r) => r.ordre], ['Nom', 70, (r) => r.nom + (r.nom_usage ? ` (${r.nom_usage})` : '')], ['Prénoms', 60, (r) => r.prenoms], ['Nationalité', 55, (r) => r.nationalite],
    ['Naissance', 46, (r) => frDate(r.naissance)], ['Sexe', 32, (r) => r.sexe], ['Emploi', 90, (r) => r.emploi], ['Qualification', 80, (r) => r.qualification],
    ['Entrée', 46, (r) => frDate(r.entree)], ['Sortie', 46, (r) => frDate(r.sortie)], ['Contrat', 105, (r) => r.contrat], ['Mise à disposition', 60, (r) => r.mise_a_disposition],
    ['Titre de travail', 70, (r) => r.titre + (r.titre_expire ? ` (fin ${frDate(r.titre_expire)})` : '')],
  ], salaries);
  table('Stagiaires (ordre chronologique des arrivées)', [
    ['N°', 22, (r) => r.ordre], ['Nom', 90, (r) => r.nom], ['Prénoms', 80, (r) => r.prenoms], ['Nationalité', 60, (r) => r.nationalite], ['Naissance', 50, (r) => frDate(r.naissance)],
    ['Sexe', 35, (r) => r.sexe], ['Début', 50, (r) => frDate(r.entree)], ['Fin', 50, (r) => frDate(r.sortie)], ['Tuteur', 120, (r) => r.tuteur], ['Lieu du stage', 120, (r) => r.lieu], ['Missions', 105, (r) => r.emploi],
  ], stagiaires);
  pdf.getPages().forEach((p, i, a) => p.drawText(safe(`Art. L1221-13 et R1221-26 du Code du travail - mentions conservées 5 ans après le départ - page ${i + 1}/${a.length}`), { x: 30, y: 18, size: 6.5, font, color: grey }));
  return Buffer.from(await pdf.save());
}

module.exports = { register, ZONES };
