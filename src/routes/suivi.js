'use strict';
const { isIntern } = require('../lib/stage');
const Logo = require('../lib/logo');
// Espace « Suivi salarié » du service RH : dossier complet (intégration, matériel, accès aux outils,
// formations, entretiens, notes RH), synthèse pour l'audit Qualiopi, départs et bilan.

const R = require('../lib/reunion');
const { TEMPLATES, renderCourrier } = require('../lib/courriers');

const KINDS = ['equipment', 'access', 'training', 'interview', 'note', 'checklist'];
const TRAININGS = {
  sst: { label: 'SST initial', validity_months: 24 }, mac_sst: { label: 'MAC SST (recyclage)', validity_months: 24 },
  qualiopi: { label: 'Qualiopi', validity_months: null }, handicap: { label: 'Accueil des personnes en situation de handicap', validity_months: null },
  harcelement: { label: 'Harcèlement et discriminations', validity_months: null }, metier: { label: 'Formation métier / pédagogique', validity_months: null },
  autre: { label: 'Autre', validity_months: null },
};
const INTERVIEWS = { professionnel: 'Entretien professionnel (tous les 2 ans)', bilan6: 'État des lieux à 6 ans', annuel: "Entretien individuel / annuel", autre: 'Autre entretien' };
const CHECKLIST = {
  contrat: 'Contrat de travail signé', medecine: 'Visite médicale (VIP)', mutuelle: 'Mutuelle : adhésion ou dispense',
  droit_image: "Droit à l'image", reglement: 'Règlement intérieur remis', fiche_poste: 'Fiche de poste signée',
  signature_gerant: 'Signature du gérant', ebulletin: 'Information bulletin électronique',
};
const DEFAULT_TOOLS = ['Messagerie / Google', 'Agendas et groupes', 'Drive partagé', 'CRM', 'Logiciel de formation', 'France Travail', 'Groupes WhatsApp'];
const EXIT_REASONS = ['Fin de contrat', "Rupture durant la période d'essai", 'Démission', 'Rupture conventionnelle', 'Licenciement', 'Fin de contrat d\'apprentissage', 'Départ à la retraite', 'Autre'];

const addMonths = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument } = ctx;
  const today = () => R.localDate(clock());

  const tools = (companyId) => {
    const c = q.get('SELECT tools FROM companies WHERE id = ?', companyId);
    try { const t = JSON.parse(c.tools || 'null'); return Array.isArray(t) && t.length ? t : DEFAULT_TOOLS; } catch { return DEFAULT_TOOLS; }
  };

  /** Étapes d'intégration et de conformité, calculées à partir des données et documents existants. */
  function checklist(e, records, docs) {
    const rec = (k) => records.find((r) => r.kind === 'checklist' && r.category === k);
    const doc = (kind, done) => docs.find((d) => d.kind === kind && (!done || !d.action || d.action_done_at));
    const items = {
      contrat: doc('contrat', true) ? 'ok' : rec('contrat')?.status || 'a_faire',
      medecine: e.medical_visit_date || doc('medecine') ? 'ok' : isIntern(e) ? 'non_concerne' : rec('medecine')?.status || 'a_faire',
      mutuelle: e.mutuelle === 'adherent' ? 'ok' : e.mutuelle === 'dispense' ? (e.mutuelle_proof ? 'dispense' : 'justificatif') : 'a_faire',
      droit_image: e.image_rights || rec('droit_image')?.status || (doc('droit_image') ? 'ok' : 'a_faire'),
      reglement: doc('reglement', true) ? 'ok' : rec('reglement')?.status || 'a_faire',
      fiche_poste: doc('fiche_poste', true) ? 'ok' : rec('fiche_poste')?.status || 'a_faire',
      signature_gerant: rec('signature_gerant')?.status || 'a_faire',
      ebulletin: e.ebulletin_optout ? 'papier' : e.ebulletin_info_at ? 'ok' : 'a_faire',
    };
    const DONE = ['ok', 'dispense', 'papier', 'refus', 'non_concerne'];
    return { items, done: Object.values(items).filter((s) => DONE.includes(s)).length, total: Object.keys(items).length };
  }

  /** Échéances d'entretiens : professionnel tous les 2 ans, état des lieux à 6 ans (art. L6315-1). */
  function interviewStatus(e, records) {
    // Entretiens professionnels : Suivi RH et module Entretiens (mêmes dates, une seule échéance)
    let fromModule = [];
    try { fromModule = q.all("SELECT done_date FROM interviews WHERE employee_id = ? AND rule_id IN ('pro', 'bilan6') AND done_date IS NOT NULL", e.id).map((x) => x.done_date); } catch { /* module absent */ }
    const pro = [...records.filter((r) => r.kind === 'interview' && ['professionnel', 'bilan6'].includes(r.category) && r.date).map((r) => r.date), ...fromModule].filter((d) => d <= today()).sort();
    const last = pro[pro.length - 1] || null;
    const next = addMonths(last || e.start_date, 24);
    const bilan = addMonths(e.start_date, 72);
    const hasBilan = records.some((r) => r.kind === 'interview' && r.category === 'bilan6' && r.date >= addMonths(e.start_date, 60));
    return { last, next, overdue: next < today(), bilan6_due: !hasBilan && bilan <= addMonths(today(), 6) ? bilan : null };
  }

  const loadRecords = (empId) => q.all('SELECT * FROM employee_records WHERE employee_id = ? ORDER BY date DESC, id DESC', empId);
  const loadDocs = (empId) => q.all('SELECT id, kind, title, period, uploaded_at, action, action_done_at FROM documents WHERE employee_id = ? ORDER BY uploaded_at DESC', empId);
  const etp = (e) => Math.round((Number(e.weekly_hours || 35) / 35) * 100) / 100;

  function trainingState(r) {
    const t = TRAININGS[r.category];
    const due = r.due_date || (t?.validity_months && r.date ? addMonths(r.date, t.validity_months) : null);
    return { due, expired: due ? due < today() : false, soon: due ? due >= today() && due <= addMonths(today(), 3) : false };
  }

  // ---------- Liste ----------
  app.get('/api/suivi', auth, role('admin'), (req, res) => {
    const all = req.query.all === '1';
    const emps = q.all(`SELECT e.*, s.name AS site_name FROM employees e LEFT JOIN sites s ON s.id = e.site_id
      WHERE e.company_id = ? ${all ? '' : 'AND e.active = 1 AND COALESCE(e.hors_effectif, 0) = 0'} ORDER BY e.department, e.last_name`, req.user.company_id);
    res.json({
      tools: tools(req.user.company_id),
      rows: emps.map((e) => {
        const records = loadRecords(e.id), docs = loadDocs(e.id);
        const cl = checklist(e, records, docs), iv = interviewStatus(e, records);
        const trainings = records.filter((r) => r.kind === 'training').map((r) => ({ ...r, ...trainingState(r) }));
        return {
          id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, first_name: e.first_name, last_name: e.last_name, department: e.department, pole: e.pole,
          job_title: e.job_title, contract_type: e.contract_type, site_name: e.site_name, etp: etp(e), start_date: e.start_date, end_date: e.end_date,
          active: e.active, checklist: cl, interview: iv,
          equipment: records.filter((r) => r.kind === 'equipment' && !['restitue', 'perdu', 'hs'].includes(r.status)).length,
          access: records.filter((r) => r.kind === 'access' && r.status === 'ouvert').length,
          trainings: trainings.length, trainings_expired: trainings.filter((x) => x.expired).length,
          notes: records.filter((r) => r.kind === 'note').length,
        };
      }),
    });
  });

  /** Tableau complet, colonnes du tableau de suivi habituel (une ligne par salarié). */
  app.get('/api/suivi/tableau', auth, role('admin'), (req, res) => res.json(tableauRows(req)));
  app.get('/api/suivi/tableau.xlsx', auth, role('admin'), async (req, res, next) => {
    try {
      const ExcelJS = require('exceljs'), rows = tableauRows(req);
      const ST = { ok: 'OK', a_faire: 'À faire', dispense: 'Dispense', justificatif: 'Justificatif à fournir', a_discuter: 'À discuter', refus: 'Refus', non_concerne: 'Non concerné', papier: 'Papier' };
      const EQ = (x) => (!x ? '' : `${({ oui: 'Oui', non: 'Non', demande: 'Demandé', perso: 'Perso' })[x.state] || x.note || x.state}${x.ref ? ` - ${x.ref}` : ''}`);
      const fr = (d) => (d ? d.split('-').reverse().join('/') : '');
      const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Suivi des salariés');
      ws.addRow(['Département', 'Intitulé de poste', 'Nom & Prénom', 'SIRET Affilié', 'Rémunération net', 'Bon essence / Frais kilo.', "Date d'embauche", 'Fin de contrat', 'Date de naissance', 'Téléphone / Mail', 'Téléphone', 'Ordinateur', 'Autre matériel pro', 'Heures supp', 'Heures à rattraper', 'Médecine du travail', 'Mutuelle entreprise', "Droit à l'image", 'Règlement intérieur', 'Fiche de poste', 'Signature Gérant', 'Discipline et suivi', 'Remarque', 'Type de contrat', 'Heures hebdomadaires', 'ETP', 'Pédagogie / Hors pédagogie', 'Dernier entretien pro.', 'Prochain entretien pro.']).font = { bold: true };
      for (const r of rows) ws.addRow([r.department, r.job_title, r.name, r.siret, r.net ? (r.net.amount ?? r.net.text) : '', r.benefits, fr(r.start_date), fr(r.end_date), fr(r.birth_date), r.contact, EQ(r.telephone), EQ(r.ordinateur), r.autre, r.overtime, r.recover,
        ST[r.checklist.medecine] || r.checklist.medecine, r.mutuelle === 'adherent' ? 'OK' : r.mutuelle === 'dispense' ? 'Dispense' : 'À faire', ST[r.checklist.droit_image] || r.checklist.droit_image, ST[r.checklist.reglement] || r.checklist.reglement,
        ST[r.checklist.fiche_poste] || r.checklist.fiche_poste, ST[r.checklist.signature_gerant] || r.checklist.signature_gerant, r.discipline, r.remark, r.contract_type, r.weekly_hours, r.etp,
        r.pole === 'hors_pedagogie' ? 'Hors pédagogie' : r.pole === 'pedagogie' ? 'Pédagogie' : '', fr(r.interview.last), fr(r.interview.next)]);
      ws.columns.forEach((c) => { c.width = 18; });
      res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', 'attachment; filename="suivi-salaries.xlsx"').send(Buffer.from(await wb.xlsx.writeBuffer()));
    } catch (e) { next(e); }
  });
  function tableauRows(req) {
    const E = require('../lib/equipement');
    const emps = q.all(`SELECT e.*, s.name AS site_name, s.siret AS site_siret FROM employees e LEFT JOIN sites s ON s.id = e.site_id
      WHERE e.company_id = ? AND e.active = 1 AND COALESCE(e.hors_effectif, 0) = 0 ORDER BY e.department, e.last_name`, req.user.company_id);
    let IT = E.ITEMS; try { IT = E.itemsOf(JSON.parse(q.get('SELECT equipment_items FROM companies WHERE id = ?', req.user.company_id)?.equipment_items || 'null')); } catch { /* défaut */ }
    let grid = []; try { grid = q.all('SELECT g.* FROM equipment_grid g JOIN employees e ON e.id = g.employee_id WHERE e.company_id = ?', req.user.company_id); } catch { /* */ }
    const lastNote = (records, cat) => records.filter((r) => r.kind === 'note' && r.category === cat).map((r) => r.details || r.title).join(' — ') || null;
    return emps.map((e) => {
      const records = loadRecords(e.id), docs = loadDocs(e.id), cl = checklist(e, records, docs), iv = interviewStatus(e, records);
      const eq = E.fromRecords(records.filter((r) => r.kind === 'equipment'), IT);
      for (const g of grid.filter((x) => x.employee_id === e.id)) eq[g.item] = { state: g.state, ref: g.ref, note: g.note };
      const net = q.get('SELECT period, net_cents FROM payroll_nets WHERE employee_id = ? ORDER BY period DESC LIMIT 1', e.id);
      const acc = IT.filter((x) => !E.MAIN.includes(x.key));
      const others = acc.filter((x) => eq[x.key]?.state === 'oui').map((x) => x.label);
      const wants = acc.filter((x) => eq[x.key]?.state === 'demande').map((x) => x.label);
      return {
        id: e.id, department: e.department, job_title: e.job_title, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, siret: e.site_siret || null, site: e.site_name || null,
        net: net ? { amount: net.net_cents / 100, period: net.period } : e.net_reference ? { text: e.net_reference } : null, benefits: e.benefits,
        start_date: e.start_date, end_date: e.end_date, birth_date: e.birth_date,
        contact: [e.phone_pro, e.email_pro].filter(Boolean).join(' · ') || e.personal_contact || null,
        telephone: eq.telephone || null, ordinateur: eq.ordinateur || null, autre: [others.join(', '), wants.length ? `demandé : ${wants.join(', ')}` : ''].filter(Boolean).join(' ; ') || null,
        overtime: e.overtime_note, recover: e.recover_note,
        checklist: cl.items, mutuelle: e.mutuelle, image_rights: e.image_rights,
        discipline: lastNote(records, 'suivi'), remark: lastNote(records, 'remarque'),
        contract_type: e.contract_type, weekly_hours: e.weekly_hours, etp: etp(e), pole: e.pole,
        interview: iv,
      };
    });
  }

  // ---------- Dossier ----------
  app.get('/api/suivi/:id', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const records = loadRecords(e.id), docs = loadDocs(e.id);
    const site = e.site_id ? q.get('SELECT name, siret FROM sites WHERE id = ?', e.site_id) : null;
    const manager = e.manager_id ? q.get('SELECT first_name, last_name FROM employees WHERE id = ?', e.manager_id) : null;
    const { iban_enc, dsn_identity_enc, ...safe } = e; // eslint-disable-line no-unused-vars
    res.json({
      employee: { ...safe, etp: etp(e), site_name: site?.name, site_siret: site?.siret, manager: manager ? `${manager.first_name} ${manager.last_name}` : null },
      checklist: checklist(e, records, docs), interview: interviewStatus(e, records),
      records: (() => { const vc = new Map(); try { for (const x of q.all('SELECT record_id, COUNT(*) AS n FROM employee_record_versions WHERE record_id IN (SELECT id FROM employee_records WHERE employee_id = ?) GROUP BY record_id', e.id)) vc.set(x.record_id, x.n); } catch { /* table pas encore créée */ }
        return records.map((r) => ({ ...(r.kind === 'training' ? { ...r, ...trainingState(r) } : r), versions: vc.get(r.id) || 0 })); })(),
      documents: docs, tools: tools(req.user.company_id), templates: Object.fromEntries(Object.entries(TEMPLATES).map(([k, t]) => [k, { label: t.label, sections: t.sections, action: t.action, legal: t.legal || null }])),
      labels: { trainings: TRAININGS, interviews: INTERVIEWS, checklist: CHECKLIST, exit_reasons: EXIT_REASONS },
      module_interviews: moduleInterviews(e.id), history: historyOf(e, records, docs),
    });
  });

  /** Entretiens enregistrés dans le module Entretiens (individuels, de suivi, professionnels). */
  function moduleInterviews(empId) {
    try {
      const c = q.get('SELECT interview_rules FROM companies c JOIN employees e ON e.company_id = c.id WHERE e.id = ?', empId);
      let custom = []; try { custom = JSON.parse(c?.interview_rules || '{}').custom || []; } catch { /* */ }
      const name = (id) => ({ pro: 'Entretien professionnel', bilan6: 'État des lieux à 6 ans' })[id] || custom.find((x) => String(x.id) === String(id))?.name || 'Entretien';
      return q.all('SELECT rule_id, seq, done_date, note FROM interviews WHERE employee_id = ? ORDER BY done_date DESC', empId).map((x) => ({ ...x, name: name(x.rule_id) }));
    } catch { return []; }
  }
  /** Historique du salarié : tout ce qui s'est passé, du plus récent au plus ancien. */
  function historyOf(e, records, docs) {
    const KIND = { equipment: 'Matériel', access: 'Accès', training: 'Formation', interview: 'Entretien', note: 'Note RH', checklist: 'Intégration' };
    const ev = [];
    if (e.start_date) ev.push({ date: e.start_date, type: 'Embauche', text: `Entrée en ${e.contract_type || 'contrat'}${e.job_title ? ` comme ${e.job_title}` : ''}` });
    if (e.exit_date) ev.push({ date: e.exit_date, type: 'Départ', text: e.exit_reason || 'Départ' });
    for (const r of records) ev.push({ date: r.date || String(r.created_at || '').slice(0, 10), type: KIND[r.kind] || r.kind, text: r.title, details: r.details || null, record_id: r.id });
    for (const d of docs) ev.push({ date: String(d.uploaded_at || '').slice(0, 10), type: 'Document', text: d.title, details: d.action ? (d.action_done_at ? 'signé' : 'en attente de signature') : null });
    for (const i of moduleInterviews(e.id)) ev.push({ date: i.done_date, type: 'Entretien', text: i.name, details: i.note || null });
    try { for (const l of q.all("SELECT start_date, end_date, type, status FROM leave_requests WHERE employee_id = ? AND status = 'approved' ORDER BY start_date DESC LIMIT 50", e.id)) ev.push({ date: l.start_date, type: 'Absence', text: `${l.type} du ${l.start_date.split('-').reverse().join('/')} au ${l.end_date.split('-').reverse().join('/')}` }); } catch { /* */ }
    try { for (const a of q.all('SELECT start_date, end_date FROM sick_leaves WHERE employee_id = ? ORDER BY start_date DESC LIMIT 50', e.id)) ev.push({ date: a.start_date, type: 'Arrêt', text: `Arrêt de travail jusqu'au ${a.end_date.split('-').reverse().join('/')}` }); } catch { /* */ }
    return ev.filter((x) => x.date).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 300);
  }

  const SUIVI_FIELDS = ['department', 'pole', 'birth_date', 'personal_contact', 'phone_pro', 'email_pro', 'benefits', 'image_rights', 'exit_date', 'exit_reason', 'exit_notes', 'medical_visit_date'];
  app.put('/api/suivi/:id', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const b = req.body || {};
    const v = {};
    for (const f of SUIVI_FIELDS) if (b[f] !== undefined) v[f] = b[f] === '' ? null : String(b[f]).slice(0, 500);
    for (const f of ['birth_date', 'exit_date', 'medical_visit_date']) if (v[f] && !isDate(v[f])) throw bad('Date invalide');
    if (v.pole && !['pedagogie', 'hors_pedagogie'].includes(v.pole)) throw bad('Pôle inconnu');
    if (v.image_rights && !['ok', 'refus', 'a_discuter'].includes(v.image_rights)) throw bad("Droit à l'image : valeur inconnue");
    const keys = Object.keys(v);
    if (keys.length) q.run(`UPDATE employees SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => v[k]), e.id);
    audit(req, 'suivi.update', { employee_id: e.id, fields: keys });
    res.json({ ok: true });
  });

  function validRecord(b) {
    if (!KINDS.includes(b.kind)) throw bad('Type de suivi inconnu');
    const title = String(b.title || '').trim();
    if (!title) throw bad('Intitulé obligatoire');
    for (const f of ['date', 'due_date']) if (b[f] && !isDate(b[f])) throw bad('Date invalide');
    return {
      kind: b.kind, title: title.slice(0, 200), category: b.category ? String(b.category).slice(0, 40) : null, status: b.status ? String(b.status).slice(0, 40) : null,
      date: b.date || null, due_date: b.due_date || null, details: b.details ? String(b.details).slice(0, 4000) : null,
      document_id: b.document_id ? Number(b.document_id) : null,
    };
  }

  function insertRecord(companyId, employeeId, rec, userId) {
    const r = { category: null, status: null, date: null, due_date: null, details: null, document_id: null, ...rec };
    const x = q.run(`INSERT INTO employee_records (company_id, employee_id, kind, title, category, status, date, due_date, details, document_id, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, companyId, employeeId, r.kind, r.title, r.category, r.status, r.date, r.due_date, r.details, r.document_id, userId);
    return Number(x.lastInsertRowid);
  }

  app.post('/api/suivi/:id/records', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const r = validRecord(req.body || {});
    if (r.document_id && !q.get('SELECT 1 FROM documents WHERE id = ? AND employee_id = ?', r.document_id, e.id)) throw bad('Document inconnu');
    const id = insertRecord(req.user.company_id, e.id, r, req.user.id);
    audit(req, 'suivi.record', { employee_id: e.id, kind: r.kind });
    res.status(201).json(q.get('SELECT * FROM employee_records WHERE id = ?', id));
  });

  const ownRecord = (req) => {
    const r = q.get('SELECT * FROM employee_records WHERE id = ? AND company_id = ?', req.params.rid, req.user.company_id);
    if (!r) throw new HttpError(404, 'Élément introuvable');
    return r;
  };
  // Historique des versions d'une note (mise à jour sans perdre l'ancien texte)
  db.exec(`CREATE TABLE IF NOT EXISTS employee_record_versions (id INTEGER PRIMARY KEY, record_id INTEGER NOT NULL REFERENCES employee_records(id) ON DELETE CASCADE,
    title TEXT, details TEXT, status TEXT, date TEXT, changed_by INTEGER, changed_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  app.get('/api/suivi/records/:rid/historique', auth, role('admin'), (req, res) => {
    const cur = ownRecord(req);
    res.json(q.all(`SELECT v.title, v.details, v.status, v.date, v.changed_at, u.email AS changed_by FROM employee_record_versions v LEFT JOIN users u ON u.id = v.changed_by
      WHERE v.record_id = ? ORDER BY v.id DESC`, cur.id));
  });
  app.put('/api/suivi/records/:rid', auth, role('admin'), (req, res) => {
    const cur = ownRecord(req);
    const r = validRecord({ ...cur, ...req.body, kind: cur.kind });
    if ((cur.title || '') !== (r.title || '') || (cur.details || '') !== (r.details || '') || (cur.status || '') !== (r.status || '') || (cur.date || '') !== (r.date || ''))
      q.run('INSERT INTO employee_record_versions (record_id, title, details, status, date, changed_by) VALUES (?,?,?,?,?,?)', cur.id, cur.title, cur.details, cur.status, cur.date, req.user.id);
    q.run(`UPDATE employee_records SET title=?, category=?, status=?, date=?, due_date=?, details=?, document_id=?, updated_at=datetime('now') WHERE id=?`,
      r.title, r.category, r.status, r.date, r.due_date, r.details, r.document_id, cur.id);
    res.json(q.get('SELECT * FROM employee_records WHERE id = ?', cur.id));
  });
  app.delete('/api/suivi/records/:rid', auth, role('admin'), (req, res) => {
    const cur = ownRecord(req);
    q.run('DELETE FROM employee_records WHERE id = ?', cur.id);
    audit(req, 'suivi.record_delete', { id: cur.id, kind: cur.kind });
    res.json({ ok: true });
  });

  // ---------- Documents générés : compte rendu d'entretien, courrier (rappel, avertissement…) ----------
  app.get('/api/suivi-templates', auth, role('admin'), (req, res) => {
    res.json(Object.fromEntries(Object.entries(TEMPLATES).map(([k, t]) => [k, { label: t.label, sections: t.sections, action: t.action, legal: t.legal || null }])));
  });

  app.post('/api/suivi/:id/generate', auth, role('admin'), async (req, res, next) => {
    try {
      const e = ownEmployee(req, req.params.id);
      const { template, date, answers } = req.body || {};
      const t = TEMPLATES[template];
      if (!t) throw bad('Modèle inconnu');
      if (!isDate(date)) throw bad('Date invalide');
      const clean = {};
      for (const sec of t.sections) if (answers && answers[sec]) clean[sec] = String(answers[sec]).slice(0, 4000);
      if (!Object.keys(clean).length) throw bad('Complétez au moins une rubrique');
      const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
      const author = req.user.employee_id ? q.get('SELECT first_name, last_name, job_title FROM employees WHERE id = ?', req.user.employee_id) : null;
      const buf = await Logo.apply(req.user.company_id, await renderCourrier({ template, company: c, employee: e, date, answers: clean, author: author ? `${author.first_name} ${author.last_name}${author.job_title ? `, ${author.job_title}` : ''}` : null }));
      const title = `${t.label} du ${date.split('-').reverse().join('/')}`;
      const docId = storeDocument(req, e.id, t.kind, date.slice(0, 7), title, buf);
      if (t.action) q.run('UPDATE documents SET action = ? WHERE id = ?', t.action, docId);
      const rid = insertRecord(req.user.company_id, e.id, {
        kind: t.record, category: t.category, title: t.label, date, document_id: docId,
        details: Object.entries(clean).map(([k, v]) => `${k} : ${v}`).join('\n'),
      }, req.user.id);
      audit(req, 'suivi.generate', { employee_id: e.id, template, document_id: docId });
      res.status(201).json({ document_id: docId, record_id: rid, action: t.action, title });
    } catch (err) { next(err); }
  });

  app.put('/api/suivi-tools', auth, role('admin'), (req, res) => {
    const list = (req.body || {}).tools;
    if (!Array.isArray(list) || list.length > 40) throw bad('Liste d\'outils invalide');
    const clean = [...new Set(list.map((t) => String(t).trim().slice(0, 60)).filter(Boolean))];
    q.run('UPDATE companies SET tools = ? WHERE id = ?', JSON.stringify(clean), req.user.company_id);
    res.json({ tools: clean });
  });

  // ---------- Départ : sortie du salarié et liste de restitution ----------
  app.post('/api/suivi/:id/depart', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const { exit_date, exit_reason, exit_notes } = req.body || {};
    if (!isDate(exit_date)) throw bad('Date de départ invalide');
    if (!exit_reason) throw bad('Motif du départ obligatoire');
    db.exec('BEGIN');
    try {
      q.run('UPDATE employees SET exit_date = ?, exit_reason = ?, exit_notes = ?, end_date = COALESCE(end_date, ?), active = CASE WHEN ? <= ? THEN 0 ELSE active END WHERE id = ?',
        exit_date, String(exit_reason).slice(0, 120), exit_notes ? String(exit_notes).slice(0, 2000) : null, exit_date, exit_date, today(), e.id);
      // Matériel encore remis : à restituer ; accès encore ouverts : à fermer
      q.run("UPDATE employee_records SET status = 'a_restituer', updated_at = datetime('now') WHERE employee_id = ? AND kind = 'equipment' AND (status IS NULL OR status = 'remis')", e.id);
      q.run("UPDATE employee_records SET status = 'a_fermer', updated_at = datetime('now') WHERE employee_id = ? AND kind = 'access' AND status = 'ouvert'", e.id);
      for (const t of ['Certificat de travail', 'Attestation France Travail', 'Reçu pour solde de tout compte']) {
        insertRecord(req.user.company_id, e.id, { kind: 'checklist', title: t, category: 'fin_contrat', status: 'a_faire', date: exit_date }, req.user.id);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'suivi.depart', { employee_id: e.id, exit_reason });
    res.json({ ok: true });
  });

  app.get('/api/departs', auth, role('admin'), (req, res) => {
    const since = R.addDays(today(), -365);
    const rows = q.all(`SELECT * FROM employees WHERE company_id = ? AND (exit_date IS NOT NULL OR active = 0) ORDER BY COALESCE(exit_date, end_date) DESC`, req.user.company_id)
      .map((e) => {
        const recs = loadRecords(e.id);
        return {
          id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, job_title: e.job_title, department: e.department, contract_type: e.contract_type,
          start_date: e.start_date, exit_date: e.exit_date || e.end_date, exit_reason: e.exit_reason, exit_notes: e.exit_notes,
          to_return: recs.filter((r) => r.kind === 'equipment' && r.status === 'a_restituer').map((r) => r.title),
          to_close: recs.filter((r) => r.kind === 'access' && r.status === 'a_fermer').map((r) => r.title),
          docs_todo: recs.filter((r) => r.kind === 'checklist' && r.category === 'fin_contrat' && r.status !== 'ok').map((r) => r.title),
        };
      });
    const last12 = rows.filter((r) => r.exit_date && r.exit_date >= since);
    const headcount = q.get('SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND active = 1', req.user.company_id).n;
    const byReason = {};
    for (const r of last12) byReason[r.exit_reason || 'Non renseigné'] = (byReason[r.exit_reason || 'Non renseigné'] || 0) + 1;
    res.json({ rows, summary: { last12: last12.length, headcount, turnover_pct: headcount ? Math.round(last12.length / (headcount + last12.length / 2) * 1000) / 10 : 0, by_reason: byReason } });
  });

  // ---------- Synthèse Qualiopi ----------
  function qualiopi(companyId) {
    const emps = q.all(`SELECT e.*, s.name AS site_name FROM employees e LEFT JOIN sites s ON s.id = e.site_id WHERE e.company_id = ? AND e.active = 1`, companyId);
    const byDept = {};
    let pedago = 0, horsPedago = 0;
    const people = emps.map((e) => {
      const records = loadRecords(e.id), docs = loadDocs(e.id);
      const d = e.department || 'Non renseigné';
      byDept[d] ||= { department: d, headcount: 0, etp: 0, apprentices: 0 };
      byDept[d].headcount++; byDept[d].etp = Math.round((byDept[d].etp + etp(e)) * 100) / 100;
      if (e.contract_type === 'APPRENTISSAGE') byDept[d].apprentices++;
      if (e.pole === 'pedagogie') pedago++; else if (e.pole === 'hors_pedagogie') horsPedago++;
      const tr = records.filter((r) => r.kind === 'training').map((r) => ({ ...r, ...trainingState(r) }));
      const iv = interviewStatus(e, records);
      return {
        id: e.id, name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, department: d, job_title: e.job_title, pole: e.pole, site_name: e.site_name, contract_type: e.contract_type,
        start_date: e.start_date,
        trainings: tr.map((t) => ({ category: t.category, title: t.title, date: t.date, due: t.due, expired: t.expired })),
        sst_valid: tr.some((t) => ['sst', 'mac_sst'].includes(t.category) && !t.expired) || Boolean(e.sst_trained),
        cv: docs.some((x) => x.kind === 'cv'), diploma: docs.some((x) => x.kind === 'diplome'),
        interview_last: iv.last, interview_next: iv.next, interview_overdue: iv.overdue,
      };
    });
    const coverage = Object.fromEntries(Object.entries(TRAININGS).map(([k, t]) => [k, { label: t.label, count: people.filter((p) => p.trainings.some((x) => x.category === k && !x.expired)).length }]));
    const sites = {};
    for (const p of people) { const s = p.site_name || 'Sans site'; sites[s] ||= { site: s, headcount: 0, sst: 0 }; sites[s].headcount++; if (p.sst_valid) sites[s].sst++; }
    const trainers = people.filter((p) => p.pole === 'pedagogie');
    return {
      generated_at: today(), headcount: emps.length, etp: Math.round(emps.reduce((s, e) => s + etp(e), 0) * 100) / 100,
      apprentices: emps.filter((e) => e.contract_type === 'APPRENTISSAGE').length, pedagogie: pedago, hors_pedagogie: horsPedago,
      departments: Object.values(byDept).sort((a, b) => b.headcount - a.headcount), coverage, sites: Object.values(sites), people,
      trainers: { count: trainers.length, with_cv: trainers.filter((p) => p.cv).length, with_diploma: trainers.filter((p) => p.diploma).length },
      interviews_overdue: people.filter((p) => p.interview_overdue).length,
    };
  }

  app.get('/api/qualiopi', auth, role('admin'), (req, res) => {
    const data = qualiopi(req.user.company_id);
    if (req.query.format !== 'csv') return res.json(data);
    const cell = (x) => { const s = String(x ?? ''); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const fr = (d) => (d ? d.split('-').reverse().join('/') : '');
    const head = ['Salarié', 'Service', 'Poste', 'Pôle', 'Site', 'Contrat', 'Entrée', 'SST valide', 'Formations suivies', 'CV', 'Diplôme', 'Dernier entretien professionnel', 'Prochain entretien'];
    const lines = data.people.map((p) => [p.name, p.department, p.job_title, p.pole === 'pedagogie' ? 'Pédagogie' : p.pole === 'hors_pedagogie' ? 'Hors pédagogie' : '', p.site_name,
      p.contract_type, fr(p.start_date), p.sst_valid ? 'Oui' : 'Non', p.trainings.map((t) => `${t.title} (${fr(t.date)})`).join(' ; '), p.cv ? 'Oui' : 'Non', p.diploma ? 'Oui' : 'Non',
      fr(p.interview_last), fr(p.interview_next)].map(cell).join(';'));
    audit(req, 'qualiopi.export', null);
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="registre-competences-qualiopi.csv"')
      .send('﻿' + [head.join(';'), ...lines].join('\r\n'));
  });

  return { insertRecord, tools, TRAININGS, DEFAULT_TOOLS, qualiopi };
}

module.exports = { register, TRAININGS, INTERVIEWS, CHECKLIST, EXIT_REASONS };
