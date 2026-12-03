'use strict';
const Logo = require('../lib/logo');
// Contrats et avenants : rédaction pré-remplie, contrôles légaux, signature de l'employeur (mot de passe),
// dépôt dans le coffre-fort du salarié pour signature, puis mise à jour de sa fiche à la date d'effet.

const { encrypt, decrypt, verifyPassword, sha256, token } = require('../lib/secret');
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
      lieu: str(b.lieu, 200), site_id: num(b.site_id), date_fin: b.date_fin, renouvellements_precedents: num(b.renouvellements_precedents) || 0,
      jours_teletravail: str(b.jours_teletravail, 120), lieu_teletravail: str(b.lieu_teletravail, 160) });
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
  if (kind === 'cdii') Object.assign(d, { duree_annuelle: num(b.duree_annuelle), periodes: str(b.periodes, 600) });
  if (kind === 'pec') Object.assign(d, { pec_nature: b.pec_nature === 'cdd' ? 'cdd' : 'cdi', date_fin: b.date_fin, prescripteur: b.prescripteur, convention_num: str(b.convention_num, 40), tuteur: str(b.tuteur, 120), actions: str(b.actions, 600) });
  if (['apprentissage', 'professionnalisation', 'stage'].includes(kind)) Object.assign(d, {
    date_fin: b.date_fin, organisme: str(b.organisme, 160), uai: str(b.uai, 12), diplome: str(b.diplome, 160), niveau: str(b.niveau, 20), heures_formation: num(b.heures_formation),
    formation_debut: b.formation_debut || '', formation_fin: b.formation_fin || '', tuteur: str(b.tuteur, 120), tuteur_fonction: str(b.tuteur_fonction, 120), annee: num(b.annee) || 1,
    bac_pro: Boolean(b.bac_pro), pro_nature: b.pro_nature === 'cdi' ? 'cdi' : 'cdd', ecole: str(b.ecole, 160), formation: str(b.formation, 160), referent: str(b.referent, 120),
    gratif_horaire: b.gratif_horaire === '' || b.gratif_horaire == null ? null : Number(String(b.gratif_horaire).replace(',', '.')) });
  if (kind === 'cdd') Object.assign(d, { motif: b.motif, motif_precision: str(b.motif_precision, 300), remplace_nom: str(b.remplace_nom, 120), remplace_qualification: str(b.remplace_qualification, 120),
    terme: b.terme, date_fin: b.date_fin, duree_min: str(b.duree_min, 60), renouvelable: Boolean(b.renouvelable) });
  return d;
}

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, clock, storeDocument, signHooks, sendTemplate } = ctx;
  for (const sql of ['ALTER TABLE contracts ADD COLUMN parcours TEXT', 'ALTER TABLE companies ADD COLUMN onboarding_cfg TEXT']) { try { q.run(sql); } catch { /* déjà présente */ } }
  const today = () => R.localDate(clock());
  let params = null; // SMIC horaire et plafond horaire de la Sécurité sociale (moteur officiel), chargés une fois
  const loadParams = async () => {
    if (params === null) { try { params = await require('../lib/payroll').keyParameters(`01/${today().slice(5, 7)}/${today().slice(0, 4)}`); } catch { params = {}; } }
    return params;
  };
  const smicHourly = async () => (await loadParams()).smic_hourly || null;
  const hourlyCap = async () => (await loadParams()).hourly_cap || null;
  const OFFICIEL = ['apprentissage', 'professionnalisation', 'stage'];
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
  const titleOf = (c, d, e) => (c.kind === 'avenant' ? `Avenant - ${C.AVENANTS[d.avenant_type].toLowerCase()}`
    : { cdi: 'Contrat de travail (CDI)', cdd: 'Contrat de travail (CDD)', cdii: 'Contrat de travail intermittent (CDI)', pec: 'Contrat aidé (PEC)',
      apprentissage: "Contrat d'apprentissage (Cerfa signé)", professionnalisation: 'Contrat de professionnalisation (Cerfa signé)', stage: 'Convention de stage signée' }[c.kind]) + ` - ${e.first_name} ${e.last_name}`;

  /** Champs de la fiche salarié tirés d'un contrat (embauche). */
  function ficheOf(kind, d) {
    const set = {}, sal = d.salaire_cents, cat = d.categorie;
    const c = { kind };
    const fixedTerm = (c.kind === 'cdd' && d.terme === 'precis') || (c.kind === 'pec' && d.pec_nature === 'cdd') || c.kind === 'apprentissage' || c.kind === 'stage' || (c.kind === 'professionnalisation' && d.pro_nature === 'cdd');
    const type = { cdi: 'CDI', cdii: 'CDI', cdd: 'CDD', pec: d.pec_nature === 'cdd' ? 'CDD' : 'CDI', apprentissage: 'APPRENTISSAGE', stage: 'STAGE', professionnalisation: d.pro_nature === 'cdi' ? 'CDI' : 'CDD' }[c.kind];
    const reason = { cdd: `${C.MOTIFS[d.motif]}${d.motif === 'remplacement' ? ` : ${d.remplace_nom}` : ''}`, pec: 'Contrat aidé (parcours emploi compétences)', professionnalisation: 'Contrat de professionnalisation' }[c.kind];
    const monthlyGratif = c.kind === 'stage' && d.gratif_horaire ? Math.round(d.gratif_horaire * (d.heures || 35) * 52 / 12 * 100) : null;
    Object.assign(set, { contract_type: type, start_date: d.date_debut, end_date: fixedTerm ? d.date_fin : null, cdd_reason: reason ? reason.slice(0, 200) : null,
      job_title: d.poste, weekly_hours: d.heures || 35, base_salary_cents: c.kind === 'stage' ? monthlyGratif : sal, classification: d.classification || null, cadre: cat === 'cadre' ? 1 : 0 });
    if (d.site_id) set.site_id = d.site_id;
    return set;
  }

  /** Reporte sur la fiche salarié les contrats signés dont la date d'effet est arrivée. */
  function applyDue(companyId) {
    for (const c of q.all("SELECT * FROM contracts WHERE company_id = ? AND status = 'signed' AND applied_at IS NULL AND effective_date <= ?", companyId, today())) {
      const d = dataOf(c), set = {};
      const sal = d.salaire_cents, cat = d.categorie;
      if (c.kind !== 'avenant') Object.assign(set, ficheOf(c.kind, d));
      else if (d.avenant_type === 'cdi_transfo') { set.contract_type = 'CDI'; set.end_date = null; set.cdd_reason = null; if (sal) set.base_salary_cents = sal; } else if (d.avenant_type === 'remuneration') set.base_salary_cents = sal;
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
    sendAfter(c.id).catch(() => {});
  });
  // Les avenants à effet futur sont appliqués au premier passage après leur date
  const lastRun = new Map();
  ctx.authHooks.push((user) => {
    const cid = user.company_id;
    if (Date.now() - (lastRun.get(cid) || 0) > 60000) { lastRun.set(cid, Date.now()); applyDue(cid); releaseReady(cid).catch(() => {}); }
  });


  // ---------- Parcours d'embauche : accès salarié → mutuelle → contrat → documents ----------
  const ALTERNANCE = ['apprentissage', 'professionnalisation'];
  const cfgOf = (companyId) => { let x = {}; try { x = JSON.parse(q.get('SELECT onboarding_cfg FROM companies WHERE id = ?', companyId).onboarding_cfg || '{}'); } catch { x = {}; }
    return { mutuelle_avant: x.mutuelle_avant !== false, docs: Array.isArray(x.docs) ? x.docs.map(Number).filter(Boolean) : [] }; };
  const parcoursOf = (c) => { try { return JSON.parse(c.parcours || 'null'); } catch { return null; } };
  const mutuelleDone = (e) => ['adherent', 'dispense'].includes(e.mutuelle);
  /** Règle du parcours fixée à la création du contrat. */
  // « Mutuelle d'abord » pour une embauche : salarié qui commence au plus tôt il y a 30 jours (pas un salarié déjà en poste)
  function newParcours(companyId, kind, startDate) {
    if (kind === 'avenant') return null;
    const cfg = cfgOf(companyId);
    const embauche = !startDate || startDate >= R.addDays(today(), -30);
    return { mutuelle: kind === 'stage' ? 'aucune' : ALTERNANCE.includes(kind) || !embauche ? 'facultative' : cfg.mutuelle_avant ? 'avant' : 'facultative', docs: kind === 'stage' ? [] : cfg.docs, sent: [], waiting: false };
  }
  const saveParcours = (id, p) => q.run('UPDATE contracts SET parcours = ? WHERE id = ?', JSON.stringify(p), id);
  const actorOf = (companyId, userId) => ({ user: { company_id: companyId, id: userId, employee_id: null } });

  /** Contrat signé par l'employeur → coffre-fort du salarié, à signer. */
  async function release(c, signer, at, actorReq) {
    const d = dataOf(c), e = q.get('SELECT * FROM employees WHERE id = ?', c.employee_id);
    const buf = await Logo.apply(c.company_id, await C.render(c.kind, d, ctxFor(c.company_id, e, d, { employerSigned: { name: signer, at }, title: c.kind === 'avenant' ? C.AVENANTS[d.avenant_type] : '', signatory: signer })));
    const docId = storeDocument(actorReq, e.id, c.kind === 'avenant' ? 'avenant' : 'contrat', c.effective_date.slice(0, 7), titleOf(c, d, e), buf);
    q.run("UPDATE documents SET action = 'sign' WHERE id = ?", docId);
    q.run("UPDATE contracts SET status = 'sent', document_id = ?, employer_signed_by = ?, employer_signed_at = ? WHERE id = ?", docId, actorReq.user.id, at, c.id);
    const p = parcoursOf(c);
    if (p) saveParcours(c.id, { ...p, waiting: false });
    return { docId, buf };
  }
  /** Contrats qui attendaient la mutuelle : envoyés dès que l'adhésion ou la dispense est faite. */
  const releasing = new Set();
  async function releaseReady(companyId, employeeId = null) {
    const rows = q.all(`SELECT c.* FROM contracts c JOIN employees e ON e.id = c.employee_id WHERE c.company_id = ? AND c.status = 'draft' AND c.parcours LIKE '%"waiting":true%'
      AND e.mutuelle IN ('adherent','dispense')${employeeId ? ' AND c.employee_id = ?' : ''}`, ...(employeeId ? [companyId, employeeId] : [companyId]));
    for (const c of rows) {
      if (releasing.has(c.id)) continue;
      releasing.add(c.id);
      try { const p = parcoursOf(c); await release(c, p.signer, c.employer_signed_at, actorOf(companyId, c.employer_signed_by)); } finally { releasing.delete(c.id); }
    }
  }
  /** Contrat signé → documents d'après (règlement intérieur, charte, droit à l'image…). */
  async function sendAfter(contractId) {
    const c = q.get('SELECT * FROM contracts WHERE id = ?', contractId), p = c && parcoursOf(c);
    if (!p || !sendTemplate) return;
    const e = q.get('SELECT * FROM employees WHERE id = ?', c.employee_id);
    for (const id of p.docs) {
      if (p.sent.some((x) => x.template_id === id)) continue;
      const r = await sendTemplate({ company_id: c.company_id, id: c.created_by }, id, e);
      if (r) p.sent.push({ template_id: id, document_id: r.document_id, title: r.title });
    }
    saveParcours(c.id, p);
  }
  (ctx.mutuelleHooks || []).push((e) => releaseReady(e.company_id, e.id));

  /** Étapes du parcours pour l'affichage. */
  function stepsOf(c, p) {
    const e = q.get('SELECT * FROM employees WHERE id = ?', c.employee_id);
    const account = q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id);
    const invited = !account && q.get('SELECT 1 FROM invitations WHERE employee_id = ? AND used_at IS NULL AND expires_at > ?', e.id, new Date().toISOString());
    const steps = [{ key: 'acces', label: 'Accès salarié', state: account ? 'fait' : invited ? 'attente' : 'a_faire', detail: account ? 'compte créé' : invited ? 'invitation envoyée, pas encore acceptée' : 'à inviter (Salariés › Accès)' }];
    if (c.kind !== 'stage' && e.contract_type !== 'STAGE') {
      steps.push({ key: 'dpae', label: 'DPAE', state: e.dpae_done_at ? 'fait' : 'a_faire', detail: e.dpae_done_at ? `faite le ${e.dpae_done_at.split('-').reverse().join('/')}` : `avant le ${(e.start_date || '').split('-').reverse().join('/')} (net-entreprises)` });
    }
    if (p.mutuelle !== 'aucune') {
      steps.push({ key: 'mutuelle', label: p.mutuelle === 'avant' ? 'Mutuelle (avant le contrat)' : 'Mutuelle (facultative)',
        state: mutuelleDone(e) ? 'fait' : p.mutuelle === 'avant' ? 'attente' : 'facultatif', detail: e.mutuelle === 'adherent' ? 'adhésion signée' : e.mutuelle === 'dispense' ? 'dispense signée' : 'adhésion ou dispense à faire par le salarié' });
    }
    if (ALTERNANCE.includes(c.kind)) steps.push({ key: 'cfa', label: 'Convention de formation (CFA)', state: p.cfa_document_id ? 'fait' : 'a_faire', detail: p.cfa_document_id ? 'déposée' : 'à déposer' });
    steps.push({ key: 'contrat', label: 'Contrat', state: c.status === 'signed' ? 'fait' : c.status === 'sent' || p.waiting ? 'attente' : 'a_faire',
      detail: c.status === 'signed' ? 'signé' : c.status === 'sent' ? 'à signer par le salarié' : p.waiting ? 'signé par vous, envoyé dès que la mutuelle est faite' : 'à signer par vous' });
    for (const id of p.docs) {
      const s = p.sent.find((x) => x.template_id === id);
      const t = q.get('SELECT title FROM doc_templates WHERE id = ?', id);
      const d = s && q.get('SELECT action, action_done_at FROM documents WHERE id = ?', s.document_id);
      steps.push({ key: `doc${id}`, label: s?.title || t?.title || 'Document', state: !s ? 'apres' : !d?.action || d.action_done_at ? 'fait' : 'attente',
        detail: !s ? 'envoyé après la signature du contrat' : !d?.action ? 'remis' : d.action_done_at ? (d.action === 'sign' ? 'signé' : 'lu') : d.action === 'sign' ? 'à signer' : 'à lire' });
    }
    return steps;
  }

  app.get('/api/contrats/parcours', auth, role('admin'), (req, res) => {
    const P = require('../lib/modeles').PRESETS;
    const templates = q.all('SELECT id, title, action, kind FROM doc_templates WHERE company_id = ? ORDER BY title', req.user.company_id);
    // Modèles de départ pas encore créés : proposés aussi (créés à la première sélection)
    const presets = Object.entries(P).filter(([, x]) => !templates.some((t) => t.title === x.title)).map(([key, x]) => ({ key, title: x.title, action: x.action }));
    res.json({ ...cfgOf(req.user.company_id), templates, presets });
  });
  app.put('/api/contrats/parcours', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const docs = (Array.isArray(b.docs) ? b.docs : []).map(Number).filter((id) => q.get('SELECT 1 FROM doc_templates WHERE id = ? AND company_id = ?', id, req.user.company_id)).slice(0, 10);
    q.run('UPDATE companies SET onboarding_cfg = ? WHERE id = ?', JSON.stringify({ mutuelle_avant: b.mutuelle_avant !== false, docs }), req.user.company_id);
    audit(req, 'contrats.parcours', { docs: docs.length });
    res.json(cfgOf(req.user.company_id));
  });

  /** Espace salarié : contrat en attente de son choix de mutuelle. */
  app.get('/api/me/parcours', auth, (req, res) => {
    if (!req.user.employee_id) return res.json({ waiting_mutuelle: false });
    const c = q.get(`SELECT kind FROM contracts WHERE employee_id = ? AND status = 'draft' AND parcours LIKE '%"waiting":true%'`, req.user.employee_id);
    res.json({ waiting_mutuelle: Boolean(c), contract: c ? C.KINDS[c.kind].label : null });
  });

  // Convention de formation du CFA (alternance) : rangée dans « Alternance »
  app.post('/api/contrats/:id/cfa', auth, role('admin'), require('express').raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '15mb' }), async (req, res, next) => {
    try {
      const c = contractOf(req), p = parcoursOf(c);
      if (!ALTERNANCE.includes(c.kind) || !p) throw bad("Réservé aux contrats d'alternance");
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Fichier attendu : PDF ou photo');
      let pdf;
      try { pdf = await require('./mutuelle').toPdf(req.body, req.get('content-type').split(';')[0]); } catch { throw bad('Fichier illisible'); }
      const e = employeeOf(req, c.employee_id);
      const docId = storeDocument(req, e.id, 'formation', c.effective_date.slice(0, 7), `Convention de formation (CFA) - ${e.first_name} ${e.last_name}`, pdf);
      q.run("UPDATE documents SET folder = 'Alternance' WHERE id = ?", docId);
      saveParcours(c.id, { ...p, cfa_document_id: docId });
      audit(req, 'contrat.cfa', { id: c.id });
      res.json({ ok: true, document_id: docId });
    } catch (err) { next(err); }
  });

  app.get('/api/contrats/options', auth, role('admin'), async (req, res, next) => {
    try {
      const e = req.query.employee_id ? employeeOf(req, req.query.employee_id) : null;
      const site = e?.site_id ? q.get('SELECT name, address FROM sites WHERE id = ?', e.site_id) : null;
      const co = q.get('SELECT name, address, idcc FROM companies WHERE id = ?', req.user.company_id);
      const renewals = e ? q.get("SELECT COUNT(*) AS n FROM contracts WHERE employee_id = ? AND kind = 'avenant' AND avenant_type = 'renouvellement' AND status != 'cancelled'", e.id).n : 0;
      res.json({ kinds: C.KINDS, prescripteurs: C.PRESCRIPTEURS, categories: C.CATEGORIES, motifs: C.MOTIFS, avenants: C.AVENANTS, essai_cdi: C.ESSAI_CDI, smic_hourly: await smicHourly(), hourly_cap: await hourlyCap(), idcc: co.idcc,
        sites: q.all('SELECT id, name, address FROM sites WHERE company_id = ? ORDER BY name', req.user.company_id),
        employees: q.all('SELECT id, first_name, last_name, contract_type, start_date, end_date FROM employees WHERE company_id = ? AND active = 1 ORDER BY last_name, first_name', req.user.company_id),
        prefill: e ? { poste: e.job_title || '', classification: e.classification || '', categorie: e.cadre ? 'cadre' : 'employe', heures: e.weekly_hours, salaire: e.base_salary_cents != null ? e.base_salary_cents / 100 : '',
          date_debut: e.start_date, date_fin: e.end_date || '', site_id: e.site_id, lieu: site ? `${site.name}${site.address ? `, ${site.address}` : ''}` : co.address || '', naissance: e.birth_date || '',
          contract_type: e.contract_type, renouvellements_precedents: renewals } : null });
    } catch (err) { next(err); }
  });

  app.get('/api/contrats', auth, role('admin'), async (req, res, next) => {
   try {
    applyDue(req.user.company_id);
    await releaseReady(req.user.company_id);
    const rows = q.all(`SELECT c.id, c.employee_id, c.kind, c.avenant_type, c.effective_date, c.status, c.document_id, c.created_at, c.employer_signed_at, c.signed_at, c.applied_at, c.parcours, c.company_id,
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
      const p = parcoursOf(c);
      if (p?.waiting) alerts.push('Contrat signé par vous : il part au salarié dès son choix de mutuelle (adhésion ou dispense)');
      const { parcours, company_id, ...rest } = c;
      return { ...rest, label: c.kind === 'avenant' ? C.AVENANTS[c.avenant_type] : C.KINDS[c.kind].label, officiel: Boolean(C.KINDS[c.kind]?.officiel), alerts,
        waiting_mutuelle: Boolean(p?.waiting), alternance: ALTERNANCE.includes(c.kind), steps: p ? stepsOf(c, p) : null };
    }));
   } catch (err) { next(err); }
  });

  async function validate(req, kind, body, employee) {
    if (!C.KINDS[kind]) throw bad('Type de contrat inconnu');
    const d = clean(kind, body || {});
    if (kind === 'avenant' && d.avenant_type === 'renouvellement') {
      d.renouvellements_precedents = q.get("SELECT COUNT(*) AS n FROM contracts WHERE employee_id = ? AND kind = 'avenant' AND avenant_type = 'renouvellement' AND status != 'cancelled'", employee.id).n;
    }
    if (kind === 'avenant' && d.avenant_type === 'remuneration' && !d.heures_ref) d.heures_ref = employee.weekly_hours;
    const r = C.check(kind, d, { smicHourly: await smicHourly(), hourlyCap: await hourlyCap(), employee });
    if (r.errors.length) { const err = bad(r.errors.join(' · ')); err.code = 'CONTRAT_INVALIDE'; err.extra = { errors: r.errors, warnings: r.warnings }; throw err; }
    return { d, warnings: r.warnings, info: r.info || null };
  }

  app.post('/api/contrats', auth, role('admin'), async (req, res, next) => {
    try {
      const b = req.body || {};
      const ne = b.new_employee;
      let e, invite = null, pending = null, emailed = false;
      if (ne) {
        // Nouvel embauché : sa fiche est créée à partir du contrat
        if (b.kind === 'avenant') throw bad('Un avenant concerne un salarié déjà présent');
        const first = str(ne.first_name, 60), last = str(ne.last_name, 60), email = str(ne.email, 120).toLowerCase();
        if (!first || !last) throw bad('Prénom et nom du nouveau salarié obligatoires');
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Adresse e-mail invalide');
        if (email && q.get('SELECT 1 FROM users WHERE lower(email) = ?', email)) throw bad('Adresse déjà utilisée par un autre compte');
        e = { id: null, first_name: first, last_name: last, contract_type: 'CDI', weekly_hours: 35 };
        pending = { first, last, email };
      } else e = employeeOf(req, b.employee_id);
      const v = await validate(req, b.kind, b.data, e);
      const { d, warnings } = v;
      if (ne) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date_debut || '')) throw bad("Date d'embauche obligatoire");
        const set = ficheOf(b.kind, d);
        if (d.naissance) set.birth_date = d.naissance;
        if (set.site_id && !q.get('SELECT 1 FROM sites WHERE id = ? AND company_id = ?', set.site_id, req.user.company_id)) delete set.site_id;
        const id = Number(q.run("INSERT INTO employees (company_id, first_name, last_name, start_date, contract_type, weekly_hours, mutuelle, contact_visibility) VALUES (?,?,?,?,?,?, 'a_traiter', 'all')",
          req.user.company_id, pending.first, pending.last, d.date_debut, set.contract_type || 'CDI', set.weekly_hours || 35).lastInsertRowid);
        const keys = Object.keys(set);
        if (keys.length) q.run(`UPDATE employees SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => set[k]), id);
        e = employeeOf(req, id);
        audit(req, 'employee.create', { id, from: 'contrat' });
        // Invitation : le salarié crée son accès pour faire sa mutuelle et signer son contrat
        const t = token();
        q.run('INSERT INTO invitations (company_id, employee_id, token_hash, email, role, expires_at, created_by) VALUES (?,?,?,?,?,?,?)',
          req.user.company_id, id, sha256(Buffer.from(t)), pending.email, 'employee', new Date(Date.now() + 7 * 86400000).toISOString(), req.user.id);
        invite = `${process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`}/?invitation=${t}`;
        if (pending.email && ctx.mail && ctx.mail.cfgOf(req.user.company_id).enabled) {
          const r = await ctx.mail.send(req.user.company_id, { to: pending.email, name: `${pending.first} ${pending.last}`, subject: 'Bienvenue : créez votre espace salarié', title: `Bienvenue ${pending.first} !`,
            lines: ['Votre employeur vous invite à créer votre espace salarié ZotRH. Vous y ferez votre choix de mutuelle, puis vous signerez votre contrat dans votre coffre-fort.', 'Le lien est valable 7 jours.'], url: invite, button: 'Créer mon espace', category: 'invitation' });
          emailed = r.ok;
        }
      }
      const eff = b.kind === 'avenant' ? d.date_effet : d.date_debut;
      const p = newParcours(req.user.company_id, b.kind, e.start_date);
      const r = q.run('INSERT INTO contracts (company_id, employee_id, kind, avenant_type, effective_date, data_enc, created_by, parcours) VALUES (?,?,?,?,?,?,?,?)',
        req.user.company_id, e.id, b.kind, b.kind === 'avenant' ? d.avenant_type : null, eff, encrypt(JSON.stringify(d)), req.user.id, p ? JSON.stringify(p) : null);
      audit(req, 'contrat.draft', { id: Number(r.lastInsertRowid), kind: b.kind, employee_id: e.id });
      res.status(201).json({ id: Number(r.lastInsertRowid), employee_id: e.id, invite_url: invite, invite_emailed: emailed, warnings, info: v.info });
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
      const off = OFFICIEL.includes(c.kind);
      const info = off ? C.checkOfficiel(c.kind, d, { smicHourly: await smicHourly(), hourlyCap: await hourlyCap(), employee: e, errors: [], warnings: [] }).info : null;
      const buf = await Logo.apply(req.user.company_id, await C.render(c.kind, d, ctxFor(req.user.company_id, e, d, { draft: !off, fiche: off, info, title: c.kind === 'avenant' ? C.AVENANTS[d.avenant_type] : '' })));
      res.set('Content-Type', 'application/pdf').set('Content-Disposition', 'attachment; filename="projet-contrat.pdf"').send(buf);
    } catch (err) { next(err); }
  });

  // Signature de l'employeur (mot de passe ressaisi) puis dépôt au coffre-fort du salarié, avec demande de signature
  app.post('/api/contrats/:id/send', auth, role('admin'), async (req, res, next) => {
    try {
      const c = contractOf(req);
      if (c.status !== 'draft') throw bad('Contrat déjà envoyé');
      if (parcoursOf(c)?.waiting && !(req.body || {}).sans_mutuelle) throw bad('Contrat déjà signé : il attend le choix de mutuelle du salarié');
      if (OFFICIEL.includes(c.kind)) throw bad('Ce contrat se signe sur le formulaire officiel : déposez le document signé');
      // Première signature de l'employeur : mention « Lu et approuvé » recopiée (l'envoi forcé d'un contrat déjà signé ne la redemande pas)
      if (!c.employer_signed_at && !require('../lib/protection').mentionOk((req.body || {}).mention)) throw bad('Recopiez la mention « Lu et approuvé »');
      if (!verifyPassword((req.body || {}).password || '', req.user.password_hash)) throw new HttpError(401, 'Mot de passe incorrect');
      const d = dataOf(c), e = employeeOf(req, c.employee_id);
      const me = q.get('SELECT first_name, last_name FROM employees WHERE id = ?', req.user.employee_id || -1);
      const signer = d.signataire || (me ? `${me.first_name} ${me.last_name}` : req.user.email);
      const at = new Date().toISOString();
      const p = parcoursOf(c);
      // Mutuelle avant le contrat : le contrat signé par l'employeur attend l'adhésion ou la dispense du salarié
      if (p && p.mutuelle === 'avant' && !mutuelleDone(e) && !(req.body || {}).sans_mutuelle) {
        q.run('UPDATE contracts SET employer_signed_by = ?, employer_signed_at = ?, parcours = ? WHERE id = ?', req.user.id, at, JSON.stringify({ ...p, waiting: true, signer }), c.id);
        audit(req, 'contrat.employer_sign', { id: c.id, waiting_mutuelle: true });
        return res.json({ ok: true, waiting_mutuelle: true, has_account: Boolean(q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id)) });
      }
      const { docId, buf } = await release(c, signer, at, req);
      audit(req, 'contrat.employer_sign', { id: c.id, document_id: docId, sha256: sha256(buf) });
      res.json({ ok: true, document_id: docId });
    } catch (err) { next(err); }
  });

  // Dépôt du formulaire officiel signé (Cerfa d'apprentissage ou de professionnalisation, convention de stage)
  app.post('/api/contrats/:id/officiel', auth, role('admin'), require('express').raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '15mb' }), async (req, res, next) => {
    try {
      const c = contractOf(req);
      if (!OFFICIEL.includes(c.kind)) throw bad('Ce contrat se signe dans ZotRH');
      if (c.status !== 'draft') throw bad('Document déjà déposé');
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Fichier attendu : PDF ou photo');
      let pdf;
      try { pdf = await require('./mutuelle').toPdf(req.body, req.get('content-type').split(';')[0]); } catch { throw bad('Fichier illisible'); }
      const d = dataOf(c), e = employeeOf(req, c.employee_id);
      const docId = storeDocument(req, e.id, 'contrat', c.effective_date.slice(0, 7), titleOf(c, d, e), pdf);
      q.run("UPDATE contracts SET status = 'signed', document_id = ?, employer_signed_by = ?, employer_signed_at = datetime('now'), signed_at = datetime('now') WHERE id = ?", docId, req.user.id, c.id);
      if (ALTERNANCE.includes(c.kind)) q.run("UPDATE documents SET folder = 'Alternance' WHERE id = ?", docId);
      applyDue(req.user.company_id);
      await sendAfter(c.id);
      audit(req, 'contrat.officiel', { id: c.id, kind: c.kind, sha256: sha256(pdf) });
      res.json({ ok: true, document_id: docId });
    } catch (err) { next(err); }
  });

  // Attestation de stage, à remettre au stagiaire à la fin du stage
  app.post('/api/contrats/:id/attestation-stage', auth, role('admin'), async (req, res, next) => {
    try {
      const c = contractOf(req);
      if (c.kind !== 'stage' || c.status !== 'signed') throw bad("L'attestation se fait sur une convention de stage déposée");
      const d = { ...dataOf(c), heures_effectives: num((req.body || {}).heures_effectives) };
      if (!(d.heures_effectives > 0)) throw bad('Indiquez la durée effective du stage en heures');
      const gt = (req.body || {}).gratification_totale;
      const gratifTotal = gt === '' || gt == null ? null : Math.round(Number(String(gt).replace(',', '.')) * 100);
      const e = employeeOf(req, c.employee_id), company = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
      const buf = await Logo.apply(req.user.company_id, await C.render('stage', d, { company, employee: e, attestation: { company, employee: e, d, gratifTotal, date: today() } }));
      const docId = storeDocument(req, e.id, 'attestation', today().slice(0, 7), `Attestation de stage - ${e.first_name} ${e.last_name}`, buf);
      audit(req, 'contrat.attestation_stage', { id: c.id });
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
