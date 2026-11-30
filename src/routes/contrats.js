'use strict';
// Contrats et avenants : rédaction pré-remplie, contrôles légaux, signature de l'employeur (mot de passe),
// dépôt dans le coffre-fort du salarié pour signature, puis mise à jour de sa fiche à la date d'effet.

const { encrypt, decrypt, verifyPassword, sha256 } = require('../lib/secret');
const C = require('../lib/contrats');
const R = require('../lib/reunion');

const num = (x) => (x === '' || x == null ? null : Number(x));
const str = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

/** Nettoie les données saisies (seuls les champs connus sont gardés). */
function clean(kind, b) {
  const d = {
    civilite: str(b.civilite, 10), naissance: /^\d{4}-\d{2}-\d{2}$/.test(b.naissance || '') ? b.naissance : '', lieu_naissance: str(b.lieu_naissance, 80),
    nationalite: str(b.nationalite, 60), adresse: str(b.adresse, 200), signataire: str(b.signataire, 120),
  };
  if (kind === 'avenant') {
    Object.assign(d, { avenant_type: b.avenant_type, date_effet: b.date_effet, motif_libre: str(b.motif_libre, 300), salaire_cents: b.salaire != null && b.salaire !== '' ? Math.round(Number(b.salaire) * 100) : null,
      heures: num(b.heures), heures_ref: num(b.heures_ref), repartition: str(b.repartition, 400), cas_modification: str(b.cas_modification, 300),
      poste: str(b.poste, 120), classification: str(b.classification, 120), categorie: C.CATEGORIES[b.categorie] ? b.categorie : '',
      lieu: str(b.lieu, 200), site_id: num(b.site_id), date_fin: b.date_fin, renouvellements_precedents: num(b.renouvellements_precedents) || 0 });
    return d;
  }
  Object.assign(d, {
    date_debut: b.date_debut, poste: str(b.poste, 120), classification: str(b.classification, 120), categorie: b.categorie, missions: str(b.missions, 1500),
    heures: num(b.heures), repartition: str(b.repartition, 400), cas_modification: str(b.cas_modification, 300), heures_comp_pct: [10, 33].includes(num(b.heures_comp_pct)) ? num(b.heures_comp_pct) : 10,
    salaire_cents: b.salaire != null && b.salaire !== '' ? Math.round(Number(b.salaire) * 100) : null, avantages: str(b.avantages, 400),
    essai: num(b.essai), essai_unite: ['jours', 'semaines', 'mois'].includes(b.essai_unite) ? b.essai_unite : 'mois', essai_renouvelable: Boolean(b.essai_renouvelable),
    lieu: str(b.lieu, 200), site_id: num(b.site_id), mobilite: str(b.mobilite, 200), retraite: str(b.retraite, 200), prevoyance: str(b.prevoyance, 200),
    confidentialite: Boolean(b.confidentialite), exclusivite: Boolean(b.exclusivite),
  });
  if (kind === 'cdd') Object.assign(d, { motif: b.motif, motif_precision: str(b.motif_precision, 300), remplace_nom: str(b.remplace_nom, 120), remplace_qualification: str(b.remplace_qualification, 120),
    terme: b.terme, date_fin: b.date_fin, duree_min: str(b.duree_min, 60), renouvelable: Boolean(b.renouvelable) });
  return d;
}

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, clock, storeDocument, signHooks } = ctx;
  const today = () => R.localDate(clock());
  let smic = null; // SMIC horaire du moteur officiel, chargé une fois
  const smicHourly = async () => {
    if (smic === null) { try { smic = (await require('../lib/payroll').keyParameters(`01/${today().slice(5, 7)}/${today().slice(0, 4)}`)).smic_hourly || 0; } catch { smic = 0; } }
    return smic || null;
  };
  const employeeOf = (req, id) => {
    const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', id, req.user.company_id);
    if (!e) throw new HttpError(404, 'Salarié introuvable');
    return e;
  };
  const contractOf = (req) => {
    const c = q.get('SELECT * FROM contracts WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!c) throw new HttpError(404, 'Contrat introuvable');
    return c;
  };
  const dataOf = (c) => JSON.parse(decrypt(c.data_enc));
  const ctxFor = (companyId, e, d, extra = {}) => {
    const company = q.get('SELECT * FROM companies WHERE id = ?', companyId);
    let mut = null; try { mut = JSON.parse(company.mutuelle_info || '{}').organisme || null; } catch { /* fiche absente */ }
    return { company, employee: e, mutuelle: mut, signatory: d.signataire || null, ...extra };
  };
  const titleOf = (c, d, e) => (c.kind === 'avenant' ? `Avenant - ${C.AVENANTS[d.avenant_type].toLowerCase()}` : c.kind === 'cdi' ? 'Contrat de travail (CDI)' : 'Contrat de travail (CDD)') + ` - ${e.first_name} ${e.last_name}`;

  /** Reporte sur la fiche salarié les contrats signés dont la date d'effet est arrivée. */
  function applyDue(companyId) {
    for (const c of q.all("SELECT * FROM contracts WHERE company_id = ? AND status = 'signed' AND applied_at IS NULL AND effective_date <= ?", companyId, today())) {
      const d = dataOf(c), set = {};
      const sal = d.salaire_cents, cat = d.categorie;
      if (c.kind !== 'avenant') {
        Object.assign(set, { contract_type: c.kind.toUpperCase(), start_date: d.date_debut, end_date: c.kind === 'cdd' && d.terme === 'precis' ? d.date_fin : null,
          cdd_reason: c.kind === 'cdd' ? `${C.MOTIFS[d.motif]}${d.motif === 'remplacement' ? ` : ${d.remplace_nom}` : ''}`.slice(0, 200) : null,
          job_title: d.poste, weekly_hours: d.heures, base_salary_cents: sal, classification: d.classification || null, cadre: cat === 'cadre' ? 1 : 0 });
        if (d.site_id) set.site_id = d.site_id;
      } else if (d.avenant_type === 'remuneration') set.base_salary_cents = sal;
      else if (d.avenant_type === 'duree') { set.weekly_hours = d.heures; if (sal) set.base_salary_cents = sal; }
      else if (d.avenant_type === 'poste') { set.job_title = d.poste; if (d.classification) set.classification = d.classification; if (cat) set.cadre = cat === 'cadre' ? 1 : 0; if (sal) set.base_salary_cents = sal; }
      else if (d.avenant_type === 'lieu') { if (d.site_id) set.site_id = d.site_id; }
      else if (d.avenant_type === 'renouvellement') set.end_date = d.date_fin;
      const keys = Object.keys(set);
      if (keys.length) q.run(`UPDATE employees SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND company_id = ?`, ...keys.map((k) => set[k]), c.employee_id, companyId);
      q.run("UPDATE contracts SET applied_at = datetime('now') WHERE id = ?", c.id);
    }
  }

  // Signature du salarié dans son coffre-fort → contrat signé, fiche mise à jour à la date d'effet
  signHooks.push((doc) => {
    const c = q.get("SELECT * FROM contracts WHERE document_id = ? AND status = 'sent'", doc.id);
    if (!c) return;
    q.run("UPDATE contracts SET status = 'signed', signed_at = datetime('now') WHERE id = ?", c.id);
    applyDue(c.company_id);
  });
  // Les avenants à effet futur sont appliqués au premier passage après leur date
  const lastRun = new Map();
  ctx.authHooks.push((user) => {
    const cid = user.company_id;
    if (Date.now() - (lastRun.get(cid) || 0) > 60000) { lastRun.set(cid, Date.now()); applyDue(cid); }
  });

  app.get('/api/contrats/options', auth, role('admin'), async (req, res, next) => {
    try {
      const e = req.query.employee_id ? employeeOf(req, req.query.employee_id) : null;
      const site = e?.site_id ? q.get('SELECT name, address FROM sites WHERE id = ?', e.site_id) : null;
      const co = q.get('SELECT name, address, idcc FROM companies WHERE id = ?', req.user.company_id);
      const renewals = e ? q.get("SELECT COUNT(*) AS n FROM contracts WHERE employee_id = ? AND kind = 'avenant' AND avenant_type = 'renouvellement' AND status != 'cancelled'", e.id).n : 0;
      res.json({ categories: C.CATEGORIES, motifs: C.MOTIFS, avenants: C.AVENANTS, essai_cdi: C.ESSAI_CDI, smic_hourly: await smicHourly(), idcc: co.idcc,
        sites: q.all('SELECT id, name, address FROM sites WHERE company_id = ? ORDER BY name', req.user.company_id),
        employees: q.all('SELECT id, first_name, last_name, contract_type, start_date, end_date FROM employees WHERE company_id = ? AND active = 1 ORDER BY last_name, first_name', req.user.company_id),
        prefill: e ? { poste: e.job_title || '', classification: e.classification || '', categorie: e.cadre ? 'cadre' : 'employe', heures: e.weekly_hours, salaire: e.base_salary_cents != null ? e.base_salary_cents / 100 : '',
          date_debut: e.start_date, date_fin: e.end_date || '', site_id: e.site_id, lieu: site ? `${site.name}${site.address ? `, ${site.address}` : ''}` : co.address || '', naissance: e.birth_date || '',
          contract_type: e.contract_type, renouvellements_precedents: renewals } : null });
    } catch (err) { next(err); }
  });

  app.get('/api/contrats', auth, role('admin'), (req, res) => {
    applyDue(req.user.company_id);
    const rows = q.all(`SELECT c.id, c.employee_id, c.kind, c.avenant_type, c.effective_date, c.status, c.document_id, c.created_at, c.employer_signed_at, c.signed_at, c.applied_at,
        e.first_name, e.last_name, d.first_viewed_at FROM contracts c JOIN employees e ON e.id = c.employee_id LEFT JOIN documents d ON d.id = c.document_id
      WHERE c.company_id = ? AND c.status != 'cancelled' ORDER BY c.id DESC`, req.user.company_id);
    const t = today();
    res.json(rows.map((c) => {
      const alerts = [];
      // CDD : transmis au salarié au plus tard dans les deux jours ouvrables suivant l'embauche (art. L1242-13)
      if (c.kind === 'cdd' && c.status !== 'signed') {
        let lim = c.effective_date, n = 0;
        while (n < 2) { lim = R.addDays(lim, 1); const dow = new Date(lim + 'T00:00:00Z').getUTCDay(); if (dow !== 0 && !R.isHoliday(lim)) n++; }
        if (c.status === 'draft') alerts.push(`À transmettre au salarié au plus tard le ${lim.split('-').reverse().join('/')} (2 jours ouvrables après l'embauche)`);
      }
      if (c.status === 'sent' && c.effective_date <= t) alerts.push('Pas encore signé par le salarié alors que la date d\'effet est passée');
      return { ...c, label: c.kind === 'avenant' ? C.AVENANTS[c.avenant_type] : c.kind === 'cdi' ? 'Contrat à durée indéterminée' : 'Contrat à durée déterminée', alerts };
    }));
  });

  async function validate(req, kind, body, employee) {
    if (!['cdi', 'cdd', 'avenant'].includes(kind)) throw bad('Type de contrat inconnu');
    const d = clean(kind, body || {});
    if (kind === 'avenant' && d.avenant_type === 'renouvellement') {
      d.renouvellements_precedents = q.get("SELECT COUNT(*) AS n FROM contracts WHERE employee_id = ? AND kind = 'avenant' AND avenant_type = 'renouvellement' AND status != 'cancelled'", employee.id).n;
    }
    if (kind === 'avenant' && d.avenant_type === 'remuneration' && !d.heures_ref) d.heures_ref = employee.weekly_hours;
    const r = C.check(kind, d, { smicHourly: await smicHourly(), employee });
    if (r.errors.length) { const err = bad(r.errors.join(' · ')); err.code = 'CONTRAT_INVALIDE'; err.extra = { errors: r.errors, warnings: r.warnings }; throw err; }
    return { d, warnings: r.warnings };
  }

  app.post('/api/contrats', auth, role('admin'), async (req, res, next) => {
    try {
      const b = req.body || {};
      const e = employeeOf(req, b.employee_id);
      const { d, warnings } = await validate(req, b.kind, b.data, e);
      const eff = b.kind === 'avenant' ? d.date_effet : d.date_debut;
      const r = q.run('INSERT INTO contracts (company_id, employee_id, kind, avenant_type, effective_date, data_enc, created_by) VALUES (?,?,?,?,?,?,?)',
        req.user.company_id, e.id, b.kind, b.kind === 'avenant' ? d.avenant_type : null, eff, encrypt(JSON.stringify(d)), req.user.id);
      audit(req, 'contrat.draft', { id: Number(r.lastInsertRowid), kind: b.kind, employee_id: e.id });
      res.status(201).json({ id: Number(r.lastInsertRowid), warnings });
    } catch (err) { next(err); }
  });

  app.get('/api/contrats/:id', auth, role('admin'), (req, res) => {
    const c = contractOf(req);
    res.json({ id: c.id, kind: c.kind, employee_id: c.employee_id, status: c.status, data: dataOf(c) });
  });

  app.put('/api/contrats/:id', auth, role('admin'), async (req, res, next) => {
    try {
      const c = contractOf(req);
      if (c.status !== 'draft') throw bad('Seul un projet peut être modifié');
      const { d, warnings } = await validate(req, c.kind, (req.body || {}).data, employeeOf(req, c.employee_id));
      q.run('UPDATE contracts SET data_enc = ?, effective_date = ?, avenant_type = ? WHERE id = ?', encrypt(JSON.stringify(d)), c.kind === 'avenant' ? d.date_effet : d.date_debut, c.kind === 'avenant' ? d.avenant_type : null, c.id);
      res.json({ ok: true, warnings });
    } catch (err) { next(err); }
  });

  app.get('/api/contrats/:id/preview.pdf', auth, role('admin'), async (req, res, next) => {
    try {
      const c = contractOf(req), d = dataOf(c), e = employeeOf(req, c.employee_id);
      const buf = await C.render(c.kind, d, ctxFor(req.user.company_id, e, d, { draft: true, title: c.kind === 'avenant' ? C.AVENANTS[d.avenant_type] : '' }));
      res.set('Content-Type', 'application/pdf').set('Content-Disposition', 'attachment; filename="projet-contrat.pdf"').send(buf);
    } catch (err) { next(err); }
  });

  // Signature de l'employeur (mot de passe ressaisi) puis dépôt au coffre-fort du salarié, avec demande de signature
  app.post('/api/contrats/:id/send', auth, role('admin'), async (req, res, next) => {
    try {
      const c = contractOf(req);
      if (c.status !== 'draft') throw bad('Contrat déjà envoyé');
      if (!verifyPassword((req.body || {}).password || '', req.user.password_hash)) throw new HttpError(401, 'Mot de passe incorrect');
      const d = dataOf(c), e = employeeOf(req, c.employee_id);
      const me = q.get('SELECT first_name, last_name FROM employees WHERE id = ?', req.user.employee_id || -1);
      const signer = d.signataire || (me ? `${me.first_name} ${me.last_name}` : req.user.email);
      const at = new Date().toISOString();
      const buf = await C.render(c.kind, d, ctxFor(req.user.company_id, e, d, { employerSigned: { name: signer, at }, title: c.kind === 'avenant' ? C.AVENANTS[d.avenant_type] : '', signatory: signer }));
      const docId = storeDocument(req, e.id, c.kind === 'avenant' ? 'avenant' : 'contrat', c.effective_date.slice(0, 7), titleOf(c, d, e), buf);
      q.run("UPDATE documents SET action = 'sign' WHERE id = ?", docId);
      q.run("UPDATE contracts SET status = 'sent', document_id = ?, employer_signed_by = ?, employer_signed_at = ? WHERE id = ?", docId, req.user.id, at, c.id);
      audit(req, 'contrat.employer_sign', { id: c.id, document_id: docId, sha256: sha256(buf) });
      res.json({ ok: true, document_id: docId });
    } catch (err) { next(err); }
  });

  app.delete('/api/contrats/:id', auth, role('admin'), (req, res) => {
    const c = contractOf(req);
    if (c.status === 'signed') throw bad('Un contrat signé ne peut pas être annulé : faites un avenant');
    if (c.document_id) q.run('DELETE FROM documents WHERE id = ? AND action_done_at IS NULL', c.document_id);
    q.run("UPDATE contracts SET status = 'cancelled' WHERE id = ?", c.id);
    audit(req, 'contrat.cancel', { id: c.id });
    res.json({ ok: true });
  });
}

module.exports = { register, clean };
