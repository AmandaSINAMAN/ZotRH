'use strict';
process.env.ZOTRH_DATA_KEY = 'd6'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { grossFrom } = require('../src/lib/fichefill');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('lecture du brut : le net n\'est jamais pris pour le salaire de base', () => {
  assert.equal(grossFrom('Salaire de base 1 456,27 Cotisations ... Net à payer avant impôt sur le revenu 1 456,27', 'bulletin'), null);
  assert.equal(grossFrom('Salaire de base 151,67 12,0000 1 820,04 Total brut 1 820,04 Net à payer avant impôt sur le revenu 1 421,10', 'bulletin'), 1820.04);
  assert.equal(grossFrom('Le salarié percevra un salaire mensuel net de 1 456,27 € pour 35 heures', 'contrat'), null);
  assert.equal(grossFrom('Le salarié percevra une rémunération brute mensuelle de 1 850,00 € pour 35 heures', 'contrat'), 1850);
});

test('salaires lus qui sont des nets : vidés, net gardé, brut estimable ; « tout confirmer »', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-bn-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08', contract_type: 'CDI' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2024-01-08', contract_type: 'CDI' })).data;
  // Lina : « salaire » lu = son net du suivi ; Paul : brut lu différent du net (reste à confirmer)
  db.prepare("UPDATE employees SET base_salary_cents = 145627, base_salary_src = '{\"how\":\"lecture\"}', net_reference = '1456,27' WHERE id = ?").run(A.id);
  db.prepare("UPDATE employees SET base_salary_cents = 182004, base_salary_src = '{\"how\":\"lecture\"}', pay_ref = '{\"net_cents\":142110}' WHERE id = ?").run(B.id);
  const r = (await call('GET', '/api/employees/a-completer')).data;
  assert.equal(db.prepare('SELECT base_salary_cents FROM employees WHERE id = ?').get(A.id).base_salary_cents, null);
  const la = r.employees.find((e) => e.employee_id === A.id).items.find((i) => i.field === 'gross');
  assert.equal(la.net_cents, 145627);
  assert.ok(r.employees.find((e) => e.employee_id === B.id).items.some((i) => i.field === 'gross_check'));
  // Brut estimé à partir du net : plus élevé que le net, marqué « à vérifier »
  const est = (await call('POST', '/api/salaires/depuis-net', { employee_ids: [A.id] })).data;
  assert.equal(est.done.length, 1);
  assert.ok(est.done[0].brut > 1456.27);
  const r2 = (await call('GET', '/api/employees/a-completer')).data;
  const it2 = r2.employees.find((e) => e.employee_id === A.id).items.find((i) => i.field === 'gross_check');
  assert.equal(it2.label, 'Brut estimé à vérifier'); assert.equal(it2.reason, 'estimated');
  assert.equal(r2.total, r.total - 1); // l'estimation retire la tâche du total
  // Tout confirmer
  assert.equal((await call('POST', '/api/salaires/controle', { action: 'confirm', employee_ids: [A.id, B.id] })).data.done, 2);
  const r3 = (await call('GET', '/api/employees/a-completer')).data;
  assert.ok(!r3.employees.some((e) => e.items.some((i) => i.field === 'gross_check')));
});

test('« Tout traiter » : brut estimé depuis le net, demandes aux salariés, jamais de confirmation automatique', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-tt-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08', contract_type: 'CDI' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2024-01-08', contract_type: 'CDI' })).data;
  const C = (await call('POST', '/api/employees', { first_name: 'Rose', last_name: 'Essai', start_date: '2024-01-08', contract_type: 'CDI' })).data;
  db.prepare("UPDATE employees SET net_reference = '1456,27' WHERE id = ?").run(A.id); // brut estimable
  db.prepare("UPDATE employees SET base_salary_cents = 182004, base_salary_src = '{\"how\":\"lecture\"}', pay_ref = '{\"net_cents\":142110}' WHERE id = ?").run(B.id); // à confirmer
  const r0 = (await call('GET', '/api/employees/a-completer')).data;
  const askable0 = r0.employees.flatMap((e) => e.items.filter((i) => i.askable)).length;
  assert.ok(askable0 > 0);
  // Sans les demandes : seul le brut est estimé
  const x1 = (await call('POST', '/api/employees/a-completer/tout-traiter', { ask: false })).data;
  assert.deepEqual(x1.estimated.done.map((d) => d.employee_id), [A.id]);
  assert.equal(x1.estimated.done[0].employee, 'Lina TESTA');
  assert.equal(x1.asked.items, 0);
  assert.equal(x1.after, x1.before - 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM employee_requests').get().n, 0);
  // Avec les demandes : tout ce qui peut être demandé l'est, et sort du total
  const x2 = (await call('POST', '/api/employees/a-completer/tout-traiter', {})).data;
  assert.equal(x2.estimated.done.length, 0); // déjà fait : rien de recalculé
  assert.equal(x2.asked.items, askable0);
  assert.ok(x2.asked.employees >= 1);
  assert.equal(x2.after, x2.before - askable0);
  const r2 = (await call('GET', '/api/employees/a-completer')).data;
  assert.ok(!r2.employees.some((e) => e.items.some((i) => i.askable)));
  // Le salaire de Paul reste « à confirmer » : jamais validé à la place de l'administrateur
  assert.ok(r2.employees.find((e) => e.employee_id === B.id).items.some((i) => i.field === 'gross_check' && i.reason === 'check'));
  assert.ok(r2.employees.some((e) => e.employee_id === C.id));
  // Réservé aux administrateurs
  cookie = '';
  assert.equal((await call('POST', '/api/employees/a-completer/tout-traiter', {})).status, 401);
});
