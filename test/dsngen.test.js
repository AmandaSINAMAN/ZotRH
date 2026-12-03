'use strict';
process.env.ZOTRH_DATA_KEY = '6'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { extractReference, checkDsn } = require('../src/lib/dsngen');

// DSN de référence fictive (logiciel précédent) : en-têtes, organismes, deux salariés
const REF = [
  "S10.G00.00.001,'AncienLogiciel'", "S10.G00.00.006,'P26V01'", "S10.G00.01.001,'999999999'", "S10.G00.01.002,'00012'",
  "S20.G00.05.001,'01'", "S20.G00.05.005,'01102026'", "S20.G00.07.001,'Contact Fictif'", "S20.G00.07.004,'01'",
  "S21.G00.06.001,'123456789'", "S21.G00.06.002,'00011'", "S21.G00.06.003,'8559A'", "S21.G00.06.004,'1 RUE FICTIVE'", "S21.G00.06.005,'97400'", "S21.G00.06.006,'SAINT DENIS'",
  "S21.G00.11.001,'00011'", "S21.G00.11.002,'8559A'", "S21.G00.11.022,'1516'",
  "S21.G00.15.001,'CONTRAT-PREV'", "S21.G00.15.002,'P0000'", "S21.G00.15.004,'01'", "S21.G00.15.005,'100'",
  "S21.G00.15.001,'CONTRAT-SANTE'", "S21.G00.15.002,'111111111'", "S21.G00.15.004,'01'", "S21.G00.15.005,'101'",
  "S21.G00.20.001,'22222222200014'", "S21.G00.20.003,'BICFICTIF'", "S21.G00.20.004,'FR7600000000000000000000000'", "S21.G00.20.005,'1000.00'", "S21.G00.20.006,'01102026'", "S21.G00.20.007,'31102026'", "S21.G00.20.010,'05'",
  "S21.G00.20.001,'33333333300011'", "S21.G00.20.003,'BICFICTIF'", "S21.G00.20.005,'300.00'", "S21.G00.20.010,'05'",
  "S21.G00.20.001,'111111111'", "S21.G00.20.003,'BICFICTIF'", "S21.G00.20.005,'55.54'", "S21.G00.20.010,'05'", "S21.G00.20.011,'30102026'",
  "S21.G00.20.001,'DGFIP'", "S21.G00.20.002,'DGFIP_PAS'", "S21.G00.20.005,'20.00'", "S21.G00.20.010,'05'",
  "S21.G00.22.001,'22222222200014'", "S21.G00.22.005,'1000.00'",
  "S21.G00.30.001,'2950101234567'", "S21.G00.30.002,'HOARAU'", "S21.G00.30.004,'Lea'", "S21.G00.30.005,'02'", "S21.G00.30.006,'01011995'", "S21.G00.30.019,'000101'",
  "S21.G00.40.001,'05012026'", "S21.G00.40.002,'04'", "S21.G00.40.003,'04'", "S21.G00.40.007,'01'", "S21.G00.40.008,'99'", "S21.G00.40.016,'99'", "S21.G00.40.017,'1516'", "S21.G00.40.019,'12345678900011'",
  "S21.G00.70.012,'100'", "S21.G00.70.013,'100'", "S21.G00.70.004,'ANIOEM'", "S21.G00.70.012,'101'", "S21.G00.70.013,'101'", "S21.G00.71.002,'RUAA'",
  "S21.G00.50.001,'31102026'", "S21.G00.50.004,'1600.00'",
  "S21.G00.30.001,'1050101234567'", "S21.G00.30.002,'PAYET'", "S21.G00.30.004,'Kevin'", "S21.G00.30.005,'01'", "S21.G00.30.019,'000102'",
  "S21.G00.40.001,'01092025'", "S21.G00.40.007,'02'", "S21.G00.40.008,'64'", "S21.G00.40.010,'31082027'", "S21.G00.40.017,'1516'",
  "S21.G00.70.012,'100'", "S21.G00.70.013,'100'", "S21.G00.71.002,'RUAA'", "S21.G00.50.004,'900.00'",
  "S90.G00.90.001,'80'", "S90.G00.90.002,'1'",
].join('\r\n');

test('lecture de la DSN de référence : partie stable uniquement', () => {
  const r = extractReference(REF);
  assert.equal(r.siren, '123456789'); assert.equal(r.month, '2026-10');
  assert.equal(r.people.length, 2); assert.equal(r.people[0].matricule, '000101'); assert.ok(r.people[0].has_nir);
  assert.equal(r.people[1].s40['008'], '64');
  assert.ok(!JSON.stringify(r).includes('1600.00'), 'les montants du mois ne sont pas repris');
});

test('DSN mensuelle : génération à partir des bulletins, contrôles, téléchargement, comparaison', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-02T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type = 'application/json') => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type, Cookie: cookie }, body: b === undefined ? undefined : (type === 'application/json' ? JSON.stringify(b) : b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : await r.text() };
  };
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'Camille', lastName: 'RH', email: 'rh@d.re', password: 'Zt-essai-2026!' });
  await call('PUT', '/api/company', { apply_ccn: '1516' });
  await call('PUT', '/api/paie/settings', { at_rate: 1.25, lodeom_bareme: 'compétitivité', mutuelle_euros: 55.54, prev_employer_pct: 0.97, prev_employee_pct: 0.97 });
  const site = (await call('POST', '/api/sites', { name: 'Nord', lat: -20.9, lng: 55.5, siret: '12345678900011' })).data;
  await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', matricule: '000101', start_date: '2026-01-05', base_salary: '2100', site_id: site.id, mutuelle: 'adherent', pas_rate: 1.5 });
  await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', matricule: '000102', start_date: '2025-09-01', end_date: '2027-08-31', contract_type: 'APPRENTISSAGE', base_salary: '1100', site_id: site.id });
  const nouvelle = (await call('POST', '/api/employees', { first_name: 'Inès', last_name: 'Grondin', start_date: '2026-11-02', base_salary: '1900' })).data;

  let r = await call('POST', '/api/dsn/2026-11/build', { test: true });
  assert.equal(r.status, 400, 'pas de référence');
  r = await call('POST', '/api/dsn/reference', REF, 'text/plain');
  assert.equal(r.status, 200); assert.equal(r.data.people, 2);
  assert.deepEqual(r.data.missing, ['Camille RH', 'Inès Grondin'], 'nouveaux salariés sans identité DSN signalés');
  await call('POST', '/api/paie/2026-11/run');
  r = await call('POST', '/api/dsn/2026-11/build', { test: true });
  assert.equal(r.status, 201);
  assert.deepEqual(r.data.form, [], 'contrôles de forme');
  assert.ok(r.data.errors.some((e) => /Inès Grondin/.test(e)), 'identité manquante = erreur bloquante');
  assert.ok(r.data.warnings.some((w) => /paie à blanc/.test(w)));
  assert.equal(r.data.totals.people, 2);
  assert.ok(r.data.totals.urssaf > 0 && r.data.totals.reduction > 0, 'cotisations URSSAF et LODEOM');
  const id = r.data.id;
  const file = (await call('GET', `/api/dsn/exports/${id}/file`)).data;
  assert.deepEqual(checkDsn(file), []);
  assert.match(file, /S10\.G00\.00\.001,'ZotRH'/); assert.match(file, /S10\.G00\.00\.005,'01'/, "fichier d'essai");
  assert.match(file, /S20\.G00\.05\.005,'01112026'/);
  assert.match(file, /S21\.G00\.30\.001,'2950101234567'/, 'identité reprise de la référence');
  assert.match(file, /S21\.G00\.81\.001,'012'/, 'réduction LODEOM déclarée');
  assert.match(file, /S21\.G00\.81\.001,'001'/, 'part exonérée de l\'apprenti');
  assert.match(file, /S21\.G00\.23\.001,'462'/);
  assert.ok(!/AncienLogiciel/.test(file));
  // Comparaison avec elle-même : aucun écart
  r = await call('POST', `/api/dsn/exports/${id}/compare`, file, 'text/plain');
  assert.equal(r.data.identical, r.data.compared);
  // DSN réelle refusée en paie à blanc
  assert.equal((await call('POST', '/api/dsn/2026-11/build', { test: false })).status, 400);
  assert.equal((await call('GET', '/api/dsn/exports')).data.length, 1);
  // Identité DSN saisie dans ZotRH pour la nouvelle embauchée
  const n13 = 2990197411042n, key = String(97n - (n13 % 97n)).padStart(2, '0');
  r = await call('PUT', `/api/employees/${nouvelle.id}/dsn-identity`, { nir: '2990197411042' + '00', sex: 'F', birth_date: '1999-01-05', birth_place: 'Saint-Denis', address: '2 rue Fictive', postcode: '97400', city: 'Saint-Denis' });
  assert.equal(r.status, 400, 'clé du NIR fausse');
  r = await call('PUT', `/api/employees/${nouvelle.id}/dsn-identity`, { nir: `2990197411042${key}`, sex: 'M', birth_date: '1999-01-05', birth_place: 'Saint-Denis', address: '2 rue Fictive', postcode: '97400', city: 'Saint-Denis' });
  assert.equal(r.status, 400, 'sexe incohérent avec le NIR');
  r = await call('PUT', `/api/employees/${nouvelle.id}/dsn-identity`, { nir: `2 99 01 97 411 042 ${key}`, sex: 'F', birth_date: '1999-01-05', birth_place: 'Saint-Denis', address: '2 rue Fictive', postcode: '97400', city: 'Saint-Denis' });
  assert.equal(r.status, 200);
  assert.equal((await call('GET', `/api/employees/${nouvelle.id}/dsn-identity`)).data.identity.birth_department, '974');
  assert.ok(!JSON.stringify((await call('GET', '/api/employees')).data).includes('2990197411042'), 'NIR jamais renvoyé dans la liste');
  assert.deepEqual((await call('GET', '/api/dsn/reference')).data.missing, ['Camille RH']);
  r = await call('POST', '/api/dsn/2026-11/build', { test: true });
  assert.ok(!r.data.errors.some((x) => /Inès/.test(x)));
  assert.ok(r.data.warnings.some((x) => /Inès Grondin : identité saisie dans ZotRH/.test(x)));
  const file2 = (await call('GET', `/api/dsn/exports/${r.data.id}/file`)).data;
  assert.match(file2, /S21\.G00\.30\.001,'2990197411042'/);
  assert.match(file2, /S21\.G00\.30\.014,'974'/);
  assert.deepEqual(checkDsn(file2), []);
});

test('signalement de fin de contrat (FCTU) : fichier de test à partir de la sortie et des bulletins', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-02T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type = 'application/json') => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type, Cookie: cookie }, body: b === undefined ? undefined : (type === 'application/json' ? JSON.stringify(b) : b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  };
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'Camille', lastName: 'RH', email: 'rh@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', matricule: '000101', start_date: '2026-01-05', base_salary: '2100' })).data;
  assert.equal((await call('GET', `/api/dsn/fctu/${L.id}`)).status, 400, 'fin de contrat non enregistrée');
  for (const p of ['2026-09', '2026-10', '2026-11']) await call('POST', `/api/paie/${p}/run`, {});
  await call('POST', `/api/sortie/${L.id}/apply`, { exit_date: '2026-11-30', motif: 'demission', lines: [] });
  const d = (await call('GET', `/api/dsn/fctu/${L.id}`)).data;
  assert.equal(d.motif_code, '059'); assert.equal(d.months.length, 3); assert.equal(d.has_reference, false);
  assert.equal((await call('POST', `/api/dsn/fctu/${L.id}`, {})).status, 400, 'DSN de référence nécessaire');
  await call('POST', '/api/dsn/reference', REF, 'text/plain');
  const r = await call('POST', `/api/dsn/fctu/${L.id}`, { motif_code: '059', notice_type: '01', notice_start: '2026-11-01', notice_end: '2026-11-30', notification_date: '2026-10-31' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const txt = r.data.text;
  assert.match(txt, /S20\.G00\.05\.001,'07'/); assert.match(txt, /S21\.G00\.62\.001,'30112026'/); assert.match(txt, /S21\.G00\.62\.002,'059'/);
  assert.match(txt, /S21\.G00\.63\.001,'01'/); assert.equal((txt.match(/S21\.G00\.51\.001/g) || []).length, 3);
  assert.match(txt, /S21\.G00\.30\.001,'2950101234567'/, 'identité reprise de la DSN de référence');
  assert.deepEqual(checkDsn(txt), []);
  assert.ok(r.data.warnings.some((w) => /DSN-VAL/.test(w)));
  assert.equal((await call('POST', `/api/dsn/fctu/${L.id}`, { test: false })).status, 400, 'paie à blanc : test seulement');
});
