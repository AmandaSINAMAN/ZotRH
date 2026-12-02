'use strict';
const { employeeChains } = require('./arrets');
const { KINDS } = require('../lib/arrets');
const FCTU = require('../lib/fctu');
// DSN mensuelle produite par ZotRH : référence, génération, contrôles, historique, comparaison.

const express = require('express');
const { encrypt, decrypt } = require('../lib/secret');
const { extractReference, buildDsn, checkDsn, compareDsn, findPerson, checkNir } = require('../lib/dsngen');
const R = require('../lib/reunion');

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, clock, isPeriod, ownEmployee } = ctx;
  const identityOf = (e) => { if (!e.dsn_identity_enc) return null; try { return JSON.parse(decrypt(e.dsn_identity_enc)); } catch { return null; } };
  const company = (id) => q.get('SELECT * FROM companies WHERE id = ?', id);
  const loadRef = (c) => { if (!c.dsn_reference_enc) return null; try { return JSON.parse(decrypt(c.dsn_reference_enc)); } catch { return null; } };

  function refSummary(c) {
    const ref = loadRef(c);
    if (!ref) return { present: false };
    const info = JSON.parse(c.dsn_reference_info || '{}');
    const emps = q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0', c.id);
    const missing = emps.filter((e) => !findPerson(ref, e) && !identityOf(e)).map((e) => `${e.first_name} ${e.last_name}`);
    return { present: true, ...info, matched: emps.length - missing.length, missing };
  }

  app.get('/api/dsn/reference', auth, role('admin'), (req, res) => res.json(refSummary(company(req.user.company_id))));

  // Import de la dernière DSN déposée par le logiciel actuel : seule la partie stable est conservée, chiffrée
  app.post('/api/dsn/reference', auth, role('admin'), express.text({ type: () => true, limit: '5mb' }), (req, res) => {
    let ref;
    try { ref = extractReference(String(req.body || '')); } catch (e) { throw bad(e.message); }
    const c = company(req.user.company_id);
    if (c.siret && ref.siren && c.siret.slice(0, 9) !== ref.siren) throw bad(`Cette DSN concerne le SIREN ${ref.siren}, pas celui de la société (${c.siret.slice(0, 9)})`);
    if (!ref.people.length) throw bad('DSN « néant » : importez une DSN qui déclare des salariés');
    const info = { month: ref.month, siren: ref.siren, nic: ref.nic, people: ref.people.length, from: ref.imported_from, imported_at: new Date().toISOString() };
    q.run('UPDATE companies SET dsn_reference_enc = ?, dsn_reference_info = ? WHERE id = ?', encrypt(JSON.stringify(ref)), JSON.stringify(info), c.id);
    audit(req, 'dsn.reference', { month: ref.month, people: ref.people.length });
    res.json(refSummary(company(c.id)));
  });

  // ---------- Identité DSN d'un salarié (nouvel embauché) ----------
  app.get('/api/employees/:id/dsn-identity', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const c = company(req.user.company_id);
    const ref = loadRef(c);
    const inRef = ref ? findPerson(ref, e) : null;
    const id = identityOf(e);
    res.json({ source: id ? 'zotrh' : inRef ? 'reference' : null, identity: id, reference: inRef ? { matricule: inRef.matricule, has_nir: inRef.has_nir } : null });
  });

  app.put('/api/employees/:id/dsn-identity', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id);
    const b = req.body || {};
    const nir = checkNir(b.nir);
    if (!nir) throw bad('NIR invalide : 13 chiffres suivis de la clé (2 chiffres), par exemple 2 95 01 97 411 001 23');
    if (!['M', 'F'].includes(b.sex)) throw bad('Sexe : M ou F, tel qu\'inscrit au NIR');
    if (nir[0] !== (b.sex === 'M' ? '1' : '2') && ['1', '2'].includes(nir[0])) throw bad('Le premier chiffre du NIR ne correspond pas au sexe indiqué');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.birth_date || '')) throw bad('Date de naissance invalide');
    if (nir.slice(1, 3) !== b.birth_date.slice(2, 4)) throw bad("L'année de naissance ne correspond pas au NIR");
    for (const f of ['birth_place', 'address', 'postcode', 'city']) if (!b[f] || !String(b[f]).trim()) throw bad('Lieu de naissance et adresse complète obligatoires');
    const clean = (x, n = 80) => String(x || '').replace(/['\r\n]/g, ' ').trim().slice(0, n);
    const id = {
      nir, sex: b.sex, birth_name: clean(b.birth_name || e.last_name), usage_name: clean(b.usage_name), first_names: clean(b.first_names || e.first_name),
      birth_date: b.birth_date, birth_place: clean(b.birth_place), birth_department: clean(b.birth_department || (['97', '98'].includes(nir.slice(5, 7)) ? nir.slice(5, 8) : nir.slice(5, 7)), 3), birth_country: clean(b.birth_country || 'FR', 2).toUpperCase(),
      address: clean(b.address, 120), postcode: clean(b.postcode, 10), city: clean(b.city), country: clean(b.country || 'FR', 2).toUpperCase(),
    };
    q.run('UPDATE employees SET dsn_identity_enc = ?, birth_date = COALESCE(birth_date, ?) WHERE id = ?', encrypt(JSON.stringify(id)), id.birth_date, e.id);
    audit(req, 'dsn.identity', { employee_id: e.id });
    res.json({ ok: true, source: 'zotrh' });
  });

  // ---------- Signalement de fin de contrat (FCTU) ----------
  const isD = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
  /** Données du signalement : sortie enregistrée, motif proposé, salaires des 12 derniers mois. */
  function fctuData(req, employeeId) {
    const e = ownEmployee(req, employeeId);
    const x = q.get('SELECT * FROM exits WHERE employee_id = ? ORDER BY id DESC LIMIT 1', e.id);
    const exitDate = x?.exit_date || e.exit_date || e.end_date;
    if (!exitDate) throw bad("Enregistrez d'abord la fin de contrat (bouton « Fin de contrat » dans la fiche du salarié)");
    const from = (() => { const [y, m] = exitDate.split('-').map(Number); return new Date(Date.UTC(y, m - 12, 1)).toISOString().slice(0, 7); })();
    const months = q.all('SELECT period, data FROM payslips WHERE employee_id = ? AND period BETWEEN ? AND ? ORDER BY period', e.id, from, exitDate.slice(0, 7))
      .map((p) => { const d = JSON.parse(p.data); return { period: p.period, brut: d.brut || 0, hours: d.dsn?.hours ?? null }; });
    return { e, x, exitDate, months, motif: x?.motif || null, motif_code: x ? FCTU.MOTIF_CODES[x.motif] || '099' : '' };
  }
  app.get('/api/dsn/fctu/:employeeId', auth, role('admin'), (req, res) => {
    const d = fctuData(req, req.params.employeeId);
    const c = company(req.user.company_id);
    res.json({ employee: `${d.e.first_name} ${d.e.last_name}`, exit_date: d.exitDate, motif: d.motif, motif_code: d.motif_code, notice_types: FCTU.NOTICE_TYPES,
      months: d.months.map(({ period, brut, hours }) => ({ period, brut, hours })), has_reference: Boolean(c.dsn_reference_enc), has_identity: Boolean(d.e.dsn_identity_enc) });
  });
  app.post('/api/dsn/fctu/:employeeId', auth, role('admin'), (req, res) => {
    const d = fctuData(req, req.params.employeeId), b = req.body || {};
    const c = company(req.user.company_id);
    const ref = loadRef(c);
    if (!ref) throw bad("Importez d'abord votre dernière DSN (DSN de référence), dans Paie › DSN");
    const test = b.test !== false;
    if (!test && !c.payroll_live) throw bad('Mode paie à blanc : seul un fichier de test peut être produit');
    for (const k of ['notification_date', 'last_worked', 'notice_start', 'notice_end']) if (b[k] && !isD(b[k])) throw bad('Date invalide');
    if (b.notice_type && !FCTU.NOTICE_TYPES[b.notice_type]) throw bad('Type de préavis inconnu');
    const me = req.user.employee_id ? q.get('SELECT first_name, last_name, phone_pro FROM employees WHERE id = ?', req.user.employee_id) : null;
    const r = FCTU.buildFctu({ ref, company: c, employee: d.e, identity: identityOf(d.e), months: d.months, test, number: String(Date.now()).slice(-8), today: R.localDate(clock()),
      contact: { name: me ? `${me.first_name} ${me.last_name}` : c.name, email: req.user.email, phone: me?.phone_pro || '' },
      exit: { exit_date: d.exitDate, motif_code: String(b.motif_code || d.motif_code || ''), notification_date: b.notification_date || null, last_worked: b.last_worked || null,
        notice_type: b.notice_type || '90', notice_start: b.notice_start || null, notice_end: b.notice_end || null, portability: d.motif !== 'faute_grave' } });
    if (r.errors.length) throw bad(r.errors.join(' ; '));
    const form = checkDsn(r.text);
    audit(req, 'dsn.fctu', { employee_id: d.e.id, test, exit_date: d.exitDate });
    res.json({ text: r.text, warnings: r.warnings, form, filename: `fin-de-contrat-${d.e.last_name.toLowerCase().replace(/[^a-z]/g, '')}-${d.exitDate}${test ? '-test' : ''}.dsn` });
  });

  app.post('/api/dsn/:period/build', auth, role('admin'), (req, res) => {
    const period = req.params.period;
    if (!isPeriod(period)) throw bad('Période invalide');
    const c = company(req.user.company_id);
    const ref = loadRef(c);
    if (!ref) throw bad("Importez d'abord votre dernière DSN (DSN de référence)");
    const test = (req.body || {}).test !== false;
    if (!test && !c.payroll_live) throw bad('Mode paie à blanc : seule une DSN de test peut être produite');
    const slips = q.all(`SELECT p.*, e.* , p.id AS payslip_id, p.status AS slip_status FROM payslips p JOIN employees e ON e.id = p.employee_id
      WHERE p.company_id = ? AND p.period = ? ${test ? '' : "AND p.status = 'validated'"}`, c.id, period);
    if (!slips.length) throw bad('Aucun bulletin calculé pour ce mois : lancez d\'abord le calcul de la paie');
    const sites = Object.fromEntries(q.all('SELECT id, siret FROM sites WHERE company_id = ?', c.id).map((s) => [s.id, s.siret]));
    const [py, pm] = period.split('-').map(Number);
    const pStart = `${period}-01`, pEnd = new Date(Date.UTC(py, pm, 0)).toISOString().slice(0, 10);
    const arretsOf = (s) => employeeChains(q, q.get('SELECT * FROM employees WHERE id = ?', s.employee_id), c)
      .map((ch) => ({ ch, reprise: ch.items.map((i) => i.reprise_date).find(Boolean) || null }))
      .filter(({ ch, reprise }) => (ch.start >= pStart && ch.start <= pEnd) || (reprise && reprise >= pStart && reprise <= pEnd))
      .map(({ ch, reprise }) => ({ motif: KINDS[ch.root.kind].dsn, start: ch.start, end: ch.end, last_worked: R.addDays(ch.start, -1),
        subrogation: ch.items.some((i) => i.subrogation), reprise, accident_date: ch.root.accident_date }));
    const items = slips.map((s) => ({ employee: s, slip: JSON.parse(s.data), siret: sites[s.site_id] || null, identity: identityOf(s), arrets: arretsOf(s) }));
    const me = req.user.employee_id ? q.get('SELECT first_name, last_name, phone_pro FROM employees WHERE id = ?', req.user.employee_id) : null;
    const number = String(Date.now()).slice(-8);
    const r = buildDsn({
      ref, company: c, period, items, test, number, today: R.localDate(clock()), version: '1.0',
      contact: { name: me ? `${me.first_name} ${me.last_name}` : c.name, email: req.user.email, phone: me?.phone_pro || '' },
    });
    const form = checkDsn(r.text);
    if (!test && (r.errors.length || form.length)) throw bad(`DSN réelle impossible : ${[...r.errors, ...form].slice(0, 3).join(' ; ')}`);
    const source = slips.every((s) => s.slip_status === 'validated') ? 'validated' : 'draft';
    if (source === 'draft') r.warnings.unshift('Bulletins non validés (paie à blanc) : DSN à utiliser pour test et comparaison uniquement.');
    const report = { errors: r.errors, warnings: r.warnings, form, totals: r.totals, lines: r.lines };
    const x = q.run('INSERT INTO dsn_exports (company_id, period, test, number, source, text_enc, report, created_by) VALUES (?,?,?,?,?,?,?,?)',
      c.id, period, test ? 1 : 0, number, source, encrypt(r.text), JSON.stringify(report), req.user.id);
    audit(req, 'dsn.build', { period, test, people: r.totals.people, errors: r.errors.length });
    res.status(201).json({ id: Number(x.lastInsertRowid), period, test, number, source, ...report });
  });

  app.get('/api/dsn/exports', auth, role('admin'), (req, res) => {
    res.json(q.all('SELECT id, period, test, number, source, report, created_at FROM dsn_exports WHERE company_id = ? ORDER BY id DESC LIMIT 24', req.user.company_id)
      .map((x) => ({ ...x, report: JSON.parse(x.report) })));
  });

  const ownExport = (req) => {
    const x = q.get('SELECT * FROM dsn_exports WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!x) throw new HttpError(404, 'DSN introuvable');
    return x;
  };
  app.get('/api/dsn/exports/:id/file', auth, role('admin'), (req, res) => {
    const x = ownExport(req);
    const c = company(req.user.company_id);
    audit(req, 'dsn.download', { id: x.id, period: x.period });
    res.set('Content-Type', 'text/plain; charset=utf-8')
      .set('Content-Disposition', `attachment; filename="DSN_${(c.siret || '').slice(0, 9)}_${x.period.replace('-', '')}_${x.test ? 'TEST' : 'REEL'}_${x.number}.txt"`)
      .send(decrypt(x.text_enc));
  });

  // Paie à blanc : comparaison avec la DSN du logiciel actuel pour le même mois (fichier lu puis oublié)
  app.post('/api/dsn/exports/:id/compare', auth, role('admin'), express.text({ type: () => true, limit: '5mb' }), (req, res) => {
    const x = ownExport(req);
    const theirs = String(req.body || '');
    if (!theirs.includes("S10.G00.00.001,'")) throw bad("Ce fichier n'est pas une DSN");
    const r = compareDsn(decrypt(x.text_enc), theirs);
    audit(req, 'dsn.compare', { id: x.id });
    res.json({
      period: x.period, totals: r.totals,
      people: r.people.map((p) => ({ name: p.name, found: p.found, diffs: p.diffs })),
      identical: r.people.filter((p) => !p.diffs.length).length, compared: r.people.length,
    });
  });
}

module.exports = { register };
