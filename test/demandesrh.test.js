'use strict';
process.env.ZOTRH_DATA_KEY = 'e8'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { encrypt } = require('../src/lib/secret');

test('Demandes : toutes les demandes au même endroit, décision sur la ligne, droits', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json().catch(() => null) }; }; };
  const admin = client(), chef = client(), lina = client();
  await admin('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2025-01-06', contract_type: 'CDI' })).data;
  const P = (await admin('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2025-01-06', contract_type: 'CDI' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await admin('POST', `/api/employees/${P.id}/account`, { email: 'p@d.re', password: 'motdepasse-p1', role: 'manager' });
  await lina('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });
  await chef('POST', '/api/login', { email: 'p@d.re', password: 'motdepasse-p1' });
  assert.equal((await lina('GET', '/api/demandes')).status, 403);
  assert.equal((await admin('GET', '/api/demandes')).data.pending, 0);

  // Le salarié fait plusieurs demandes
  const conge = (await lina('POST', '/api/leaves', { type: 'SANS_SOLDE', start_date: '2027-02-01', end_date: '2027-02-03', comment: 'Mariage de ma sœur' })).data;
  const fix = (await lina('POST', '/api/punch-fix', { type: 'in', date: new Date(Date.now() - 86400000).toISOString().slice(0, 10), time: '08:00', reason: 'Téléphone déchargé' })).data;
  const c = L.company_id || db.prepare('SELECT company_id FROM employees WHERE id = ?').get(L.id).company_id;
  const fr = db.prepare("INSERT INTO expense_claims (company_id, employee_id, date, category, label, amount_cents) VALUES (?,?, '2026-12-10', 'repas', 'Repas formation', 1850)").run(c, L.id).lastInsertRowid;
  const tr = db.prepare("INSERT INTO time_requests (company_id, employee_id, date, kind, minutes, reason, status) VALUES (?,?, '2026-12-11', 'EXTEND', 30, 'Fin de session', 'pending')").run(c, L.id).lastInsertRowid;
  const rib = db.prepare("INSERT INTO iban_requests (company_id, employee_id, iban_enc) VALUES (?,?,?)").run(c, L.id, encrypt('FR7630006000011234567890189')).lastInsertRowid;

  let d = (await admin('GET', '/api/demandes')).data;
  assert.equal(d.pending, 5);
  assert.deepEqual([d.by_type.conge, d.by_type.correction, d.by_type.frais, d.by_type.temps, d.by_type.rib], [1, 1, 1, 1, 1]);
  const cg = d.items.find((x) => x.type === 'conge');
  assert.equal(cg.employee, 'Lina TESTA');
  assert.equal(cg.reason, 'Mariage de ma sœur');
  assert.match(cg.detail, /du 01\/02\/2027 au 03\/02\/2027/);
  assert.equal(d.items.find((x) => x.type === 'frais').info, 'Justificatif manquant');
  assert.ok(!JSON.stringify(d).includes('FR7630006000011234567890189'), 'l\'IBAN n\'est pas montré dans la liste');

  // Le responsable voit les demandes, sauf le RIB (réservé à l'administrateur)
  const dc = (await chef('GET', '/api/demandes')).data;
  assert.equal(dc.pending, 4);
  assert.ok(!dc.items.some((x) => x.type === 'rib'));
  assert.equal((await chef('GET', '/api/demandes/count')).data.pending, 4);

  // Décisions avec les actions existantes : la liste se vide
  assert.equal((await admin('POST', `/api/leaves/${conge.id}/decide`, { status: 'approved' })).status, 200);
  assert.equal((await admin('POST', `/api/punch-fix/${fix.id}/decide`, { status: 'refused', note: 'Voir avec moi' })).status, 200);
  assert.equal((await admin('POST', `/api/time-requests/${tr}/decide`, { status: 'approved' })).status, 200);
  assert.equal((await admin('POST', `/api/frais/${fr}/decide`, { status: 'refused', comment: 'Pas de justificatif' })).status, 200);
  assert.equal((await admin('POST', `/api/banque/demandes/${rib}`, { decision: 'refuse', note: 'Appelez-moi' })).status, 200);
  d = (await admin('GET', '/api/demandes')).data;
  assert.equal(d.pending, 0);
  assert.equal((await admin('GET', '/api/demandes/count')).data.pending, 0);
  // Traitées (30 jours) : tout y est, avec la décision
  const done = (await admin('GET', '/api/demandes?vue=traitees')).data.items;
  assert.equal(done.length, 5);
  assert.equal(done.find((x) => x.type === 'conge').status, 'approved');
  assert.equal(done.find((x) => x.type === 'frais').status, 'refused');
});
