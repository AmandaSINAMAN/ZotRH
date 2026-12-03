'use strict';
process.env.ZOTRH_DATA_KEY = 'f'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDsn } = require('../src/lib/dsn');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

// DSN fictive (valeurs inventées) : un CDI, un CDD dont ZotRH croit qu'il est en CDI, un apprenti sorti, une stagiaire
const DSN = `S10.G00.00.001,'Openpaye'
S10.G00.00.006,'P26V01'
S20.G00.05.002,'01'
S20.G00.05.005,'01102026'
S21.G00.06.001,'123456789'
S21.G00.11.001,'00052'
S21.G00.11.022,'1516'
S21.G00.30.001,'1990101234567'
S21.G00.30.002,'HOARAU'
S21.G00.30.003,'HOARAU'
S21.G00.30.004,'Léa'
S21.G00.30.006,'01011990'
S21.G00.30.008,'1 rue Imaginaire'
S21.G00.30.019,'000101'
S21.G00.40.001,'05012026'
S21.G00.40.006,'Chargée de recrutement'
S21.G00.40.007,'01'
S21.G00.40.008,'99'
S21.G00.40.041,'10 207'
S21.G00.50.004,'1650.40'
S21.G00.51.011,'001'
S21.G00.51.013,'2100.00'
S21.G00.30.001,'2990101234567'
S21.G00.30.003,'GRONDIN'
S21.G00.30.004,'Ines'
S21.G00.30.019,'000103'
S21.G00.40.001,'05102026'
S21.G00.40.007,'02'
S21.G00.40.008,'99'
S21.G00.40.010,'04012027'
S21.G00.50.004,'980.00'
S21.G00.30.001,'1050101234567'
S21.G00.30.003,'PAYET'
S21.G00.30.004,'Kevin'
S21.G00.30.019,'000102'
S21.G00.40.001,'05102026'
S21.G00.40.007,'02'
S21.G00.40.008,'64'
S21.G00.40.010,'31082028'
S21.G00.62.001,'20102026'
S21.G00.62.002,'035'
S21.G00.30.001,'2060101234567'
S21.G00.30.003,'TECHER'
S21.G00.30.004,'Zoe'
S21.G00.30.019,'000104'
S21.G00.40.001,'01092026'
S21.G00.40.007,'29'
S90.G00.90.001,'50'
`;

test('lecture DSN : contrats, sorties, montants, sans données personnelles sensibles', () => {
  const r = parseDsn(DSN);
  assert.deepEqual(r.declaration, { software: 'Openpaye', norm: 'P26V01', type: 'normale', month: '2026-10', siren: '123456789', nic: '00052', idcc: '1516' });
  assert.deepEqual(r.employees.map((e) => e.contract_type), ['CDI', 'CDD', 'APPRENTISSAGE', 'STAGE']);
  assert.equal(r.employees[0].net_paid_cents, 165040);
  assert.equal(r.employees[0].gross_cents, 210000);
  assert.equal(r.employees[2].end.reason, "Fin de période d'essai à l'initiative du salarié");
  const json = JSON.stringify(r);
  assert.ok(!json.includes('1990101234567') && !json.includes('Imaginaire') && !json.includes('01011990'), 'NIR, adresse et naissance absents');
  assert.throws(() => parseDsn('bonjour'), /pas une DSN/);
});

test('contrôle DSN : écarts avec ZotRH et corrections', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type = 'application/json') => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type, Cookie: cookie }, body: b === undefined ? undefined : (type === 'application/json' ? JSON.stringify(b) : b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  };
  await call('POST', '/api/signup', { companyName: 'D', siret: '12345678900052', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lea = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2026-01-05', matricule: '000101' })).data;
  const ines = (await call('POST', '/api/employees', { first_name: 'Inès', last_name: 'Grondin', start_date: '2026-10-05' })).data;
  const kevin = (await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2026-10-05', contract_type: 'APPRENTISSAGE', end_date: '2028-08-31', matricule: '000102' })).data;

  const r = await call('POST', '/api/dsn/check', DSN, 'text/plain');
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.data.rows.map((x) => [x.name, x]));
  assert.deepEqual(by['HOARAU Léa'].issues, []);
  assert.equal(by['GRONDIN Ines'].employee_id, ines.id, 'rapprochement par nom, accents ignorés');
  assert.deepEqual(by['GRONDIN Ines'].fix, { matricule: '000103', contract_type: 'CDD', end_date: '2027-01-04' });
  assert.ok(by['PAYET Kevin'].issues.some((i) => /Sortie déclarée/.test(i)));
  assert.equal(by['TECHER Zoe'].employee_id, null);
  assert.ok(!JSON.stringify(r.data).includes('1990101234567'));

  const fixes = r.data.rows.filter((x) => x.fix).map((x) => ({ employee_id: x.employee_id, fix: x.fix }));
  const a = await call('POST', '/api/dsn/apply', { updates: fixes });
  assert.equal(a.data.updated, 2);
  const emps = (await call('GET', '/api/employees')).data;
  const i2 = emps.find((e) => e.id === ines.id), k2 = emps.find((e) => e.id === kevin.id);
  assert.equal(i2.contract_type, 'CDD'); assert.equal(i2.end_date, '2027-01-04'); assert.equal(i2.matricule, '000103');
  assert.equal(k2.active, 0, 'salarié sorti désactivé');
  assert.equal(emps.find((e) => e.id === lea.id).active, 1);
});
