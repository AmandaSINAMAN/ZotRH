'use strict';
process.env.ZOTRH_DATA_KEY = 'a'.repeat(64);

const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

function client(base) {
  let cookie = '';
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method, headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: type.includes('json') ? await res.json() : await res.text() };
  };
}

test('parcours complet : entreprise, site, salarié, badgeage, congés, variables, virement', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const admin = client(base);

  let r = await admin('POST', '/api/signup', {
    companyName: 'Entreprise Démo', firstName: 'Ada', lastName: 'Admin', email: 'admin@demo.re', password: 'Zt-essai-2026!',
  });
  assert.equal(r.status, 201);

  r = await admin('PUT', '/api/company', { iban: 'FR7630006000011234567890189', bic: 'AGRIFRPP' });
  assert.equal(r.status, 200);
  assert.equal(r.data.iban_masked, 'FR76 •••• 0189');

  r = await admin('POST', '/api/sites', { name: 'Site Nord', lat: -20.8957, lng: 55.5492, radius_m: 150 });
  assert.equal(r.status, 201);

  r = await admin('POST', '/api/employees', {
    first_name: 'Noé', last_name: 'Grondin', contract_type: 'CDD', start_date: '2026-11-02',
    end_date: '2026-12-20', weekly_hours: 35, iban: 'FR7630006000011234567890189', leave_balance_days: 5,
  });
  assert.equal(r.status, 201);
  const empId = r.data.id;
  assert.equal(r.data.iban_enc, undefined, "l'IBAN chiffré ne sort jamais de l'API");

  r = await admin('POST', `/api/employees/${empId}/account`, { email: 'noe@demo.re', password: 'motdepasse456' });
  assert.equal(r.status, 201);

  // Alertes : CDD sans motif, fin de contrat proche, visite médicale à programmer
  r = await admin('GET', '/api/alerts');
  const titles = r.data.map((a) => a.title).join(' | ');
  assert.match(titles, /CDD sans motif/);
  assert.match(titles, /Fin de contrat/);

  // Badgeage du salarié, sur site puis hors zone
  const emp = client(base);
  r = await emp('POST', '/api/login', { email: 'noe@demo.re', password: 'motdepasse456' });
  assert.equal(r.status, 200);
  r = await emp('POST', '/api/punch', {});
  assert.equal(r.status, 400, 'position obligatoire par défaut');
  r = await emp('POST', '/api/punch', { lat: -20.8960, lng: 55.5494, accuracy: 15 });
  assert.equal(r.status, 201);
  assert.equal(r.data.punch.type, 'in');
  assert.equal(r.data.in_zone, true);
  r = await emp('POST', '/api/punch', { lat: -21.0, lng: 55.3, accuracy: 15 });
  assert.equal(r.data.punch.type, 'out');
  assert.equal(r.data.in_zone, false);
  assert.ok(!('lat' in r.data.punch), 'les coordonnées brutes ne sont pas conservées');

  // Un salarié ne voit pas la liste des salariés
  r = await emp('GET', '/api/employees');
  assert.equal(r.status, 403);

  // Alerte rouge : badgeage suspendu
  await admin('PUT', '/api/company/cyclone', { level: 'rouge' });
  r = await emp('POST', '/api/punch', { lat: -20.8960, lng: 55.5494, accuracy: 15 });
  assert.equal(r.status, 409);
  await admin('PUT', '/api/company/cyclone', { level: 'none' });

  // Correction motivée par l'administrateur
  r = await admin('POST', '/api/punches/correction', {
    employee_id: empId, type: 'in', ts: '2026-11-24T08:00:00+04:00', note: 'Oubli de badgeage signalé',
  });
  assert.equal(r.status, 201);

  // Congés : solde contrôlé, validation décompte le solde
  r = await emp('POST', '/api/leaves', { type: 'CP', start_date: '2026-12-07', end_date: '2026-12-14' });
  assert.equal(r.status, 400, 'solde insuffisant (7 j ouvrables pour 5 j de solde)');
  r = await emp('POST', '/api/leaves', { type: 'CP', start_date: '2026-12-07', end_date: '2026-12-09' });
  assert.equal(r.status, 201);
  assert.equal(r.data.days, 3);
  r = await admin('POST', `/api/leaves/${r.data.id}/decide`, { status: 'approved' });
  assert.equal(r.data.status, 'approved');
  // Solde = 5 j saisis + CP acquis automatiquement sur les périodes closes − 3 j posés
  const acquired = db.prepare('SELECT COALESCE(SUM(days),0) AS d FROM leave_accruals WHERE employee_id = ?').get(empId).d;
  r = await admin('GET', '/api/employees');
  assert.equal(r.data.find((e) => e.id === empId).leave_balance_days, Math.round((2 + acquired) * 100) / 100);

  // Éléments variables (CSV) de décembre
  r = await admin('GET', '/api/variables?period=2026-12&format=csv');
  assert.equal(r.status, 200);
  assert.match(r.data, /CP pris \(j ouvrables\)/);
  assert.match(r.data, /Noé GRONDIN;CDD;[^\n]*;3;/);

  // Virement des salaires
  r = await admin('PUT', '/api/payroll/2026-11', { items: [{ employee_id: empId, net: '1520,45' }] });
  assert.equal(r.status, 200);
  const pw = { executionDate: '2026-11-30', password: 'Zt-essai-2026!' };
  r = await admin('POST', '/api/payroll/2026-11/sepa', { executionDate: '2026-11-30' });
  assert.equal(r.status, 401, 'mot de passe redemandé');
  r = await admin('POST', '/api/payroll/2026-11/sepa', pw);
  assert.equal(r.status, 400, 'RIB nouveau à confirmer');
  await admin('POST', `/api/employees/${empId}/iban-confirme`, {});
  r = await admin('POST', '/api/payroll/2026-11/sepa', pw);
  assert.equal(r.status, 400, 'compte de l\'entreprise modifié récemment : case de vérification');
  r = await admin('POST', '/api/payroll/2026-11/sepa', { ...pw, reviewed: true });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-transfer-total'), '1520.45');
  assert.match(r.data, /pain\.001\.001\.03/);
  r = await emp('POST', '/api/payroll/2026-11/sepa', { ...pw, reviewed: true });
  assert.equal(r.status, 403, 'virement réservé à l’administrateur');
});

test("isolation entre entreprises clientes", async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const a = client(base), b = client(base);
  await a('POST', '/api/signup', { companyName: 'A', firstName: 'A', lastName: 'A', email: 'a@a.re', password: 'Zt-essai-2026!' });
  await b('POST', '/api/signup', { companyName: 'B', firstName: 'B', lastName: 'B', email: 'b@b.re', password: 'Zt-essai-2026!' });
  const created = await a('POST', '/api/employees', { first_name: 'X', last_name: 'Y', start_date: '2026-01-05' });
  const r = await b('PUT', `/api/employees/${created.data.id}`, { first_name: 'Pirate' });
  assert.equal(r.status, 404);
  const list = await b('GET', '/api/employees');
  assert.ok(list.data.every((e) => e.first_name !== 'X'));
});
