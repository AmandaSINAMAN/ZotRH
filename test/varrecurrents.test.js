'use strict';
process.env.ZOTRH_DATA_KEY = '7a'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('préparation de la paie : plusieurs éléments d\'un coup, éléments « tous les mois », participation', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2025-01-06', base_salary: '2500', weekly_hours: 35 })).data;
  // Entreprise ayant déjà choisi ses éléments : la participation n'y figure pas, mais reste proposée et s'active à l'usage
  db.prepare('UPDATE companies SET pay_items = ?').run(JSON.stringify({ enabled: ['prime', 'acompte', 'avantage', 'commentaire', 'frais', 'absence'] }));
  let d = (await call('GET', '/api/varsuivi/2026-11')).data;
  assert.ok(!d.kinds.participation_aen && d.others.some((x) => x.code === 'participation_aen' && x.cat === 'retenues'));

  // Tout ou rien : une ligne invalide n'enregistre rien
  assert.equal((await call('POST', '/api/varsuivi/2026-11/items/batch', { employee_id: L.id, items: [{ kind: 'prime', value: '100' }, { kind: 'prime', value: 'abc' }] })).status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM var_items').get().n, 0);
  const ok = await call('POST', '/api/varsuivi/2026-11/items/batch', { employee_id: L.id, items: [
    { kind: 'aen_vehicule', value: '300', recurring: true },
    { kind: 'participation_aen', value: '200,50', recurring: true },
    { kind: 'prime', value: '100' },
    { kind: 'commentaire', comment: 'Véhicule de service' },
  ] });
  assert.equal(ok.status, 201); assert.equal(ok.data.ids.length, 4);
  d = (await call('GET', '/api/varsuivi/2026-11')).data;
  assert.ok(d.kinds.participation_aen && d.kinds.aen_vehicule, 'éléments activés à l\'usage');
  const row = d.rows.find((r) => r.employee_id === L.id);
  assert.equal(row.items.length, 4); assert.equal(row.recurring.length, 2);

  // Mois suivant : véhicule et participation reportés tout seuls, pas la prime
  d = (await call('GET', '/api/varsuivi/2026-12')).data;
  let dec = d.rows.find((r) => r.employee_id === L.id).items;
  assert.deepEqual(dec.map((i) => i.kind).sort(), ['aen_vehicule', 'participation_aen']);
  assert.equal(dec.find((i) => i.kind === 'participation_aen').value, 200.5);
  // Recalcul : pas de doublon
  d = (await call('GET', '/api/varsuivi/2026-12')).data;
  assert.equal(d.rows.find((r) => r.employee_id === L.id).items.length, 2);

  // Bulletin de décembre : avantage dans le brut puis déduit, participation retenue sur le net
  await call('POST', '/api/paie/2026-12/run', {});
  const slip = db.prepare('SELECT * FROM payslips WHERE employee_id = ? AND period = ?').get(L.id, '2026-12');
  const vars = JSON.parse(slip.vars);
  assert.ok(vars.items.some((i) => i.code === 'aen_vehicule' && i.value === 300) && vars.items.some((i) => i.code === 'participation_aen' && i.treatment === 'retenue_net'));

  // Retirer de ce mois seulement : ne revient pas ce mois-là, revient le mois d'après
  const part = dec.find((i) => i.kind === 'participation_aen');
  await call('DELETE', `/api/varsuivi/items/${part.id}`);
  d = (await call('GET', '/api/varsuivi/2026-12')).data;
  assert.ok(!d.rows.find((r) => r.employee_id === L.id).items.some((i) => i.kind === 'participation_aen'));
  d = (await call('GET', '/api/varsuivi/2027-01')).data;
  assert.equal(d.rows.find((r) => r.employee_id === L.id).items.length, 2);

  // Arrêter le véhicule à partir de janvier : retiré de janvier, gardé en novembre et décembre
  const veh = row.recurring.find((x) => x.kind === 'aen_vehicule');
  assert.equal((await call('POST', `/api/varsuivi/recurrents/${veh.id}/stop`, { period: '2027-01' })).status, 200);
  d = (await call('GET', '/api/varsuivi/2027-01')).data;
  assert.deepEqual(d.rows.find((r) => r.employee_id === L.id).items.map((i) => i.kind), ['participation_aen']);
  d = (await call('GET', '/api/varsuivi/2027-02')).data;
  assert.deepEqual(d.rows.find((r) => r.employee_id === L.id).items.map((i) => i.kind), ['participation_aen']);
  d = (await call('GET', '/api/varsuivi/2026-12')).data;
  assert.ok(d.rows.find((r) => r.employee_id === L.id).items.some((i) => i.kind === 'aen_vehicule'));
});

test('bulletins de paie : les anciens salariés ne sont plus proposés', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const mk = async (first, last) => (await call('POST', '/api/employees', { first_name: first, last_name: last, start_date: '2025-01-06', base_salary: '2000', weekly_hours: 35 })).data;
  const A = await mk('Lina', 'Testa'), B = await mk('Paul', 'Exemplo'), C = await mk('Rosaline', 'Bertoliano'), D = await mk('Nina', 'Zorkal');
  db.prepare("UPDATE employees SET exit_date = '2026-08-31', active = 0 WHERE id = ?").run(B.id); // sorti en août
  db.prepare('UPDATE employees SET active = 0 WHERE id = ?').run(C.id); // archivé sans date
  db.prepare("UPDATE employees SET exit_date = '2026-12-15' WHERE id = ?").run(D.id); // part en cours de mois : encore payé
  const names = async (p) => (await call('GET', `/api/paie/${p}`)).data.rows.map((r) => r.employee_id);
  const dec = await names('2026-12');
  assert.ok(dec.includes(A.id) && dec.includes(D.id) && !dec.includes(B.id) && !dec.includes(C.id), JSON.stringify(dec));
  assert.ok((await names('2026-08')).includes(B.id), 'encore payé le mois de sa sortie');
  // Calcul pour un seul salarié, puis pour tous
  assert.equal((await call('POST', '/api/paie/2026-12/run', { employee_ids: [A.id] })).data.computed, 1);
  assert.deepEqual(db.prepare("SELECT employee_id FROM payslips WHERE period = '2026-12'").all().map((x) => x.employee_id), [A.id]);
  await call('POST', '/api/paie/2026-12/run', {});
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM payslips WHERE period = '2026-12' AND employee_id IN (?, ?)").get(B.id, C.id).n, 0);
  // Validation de quelques-uns seulement
  db.prepare('UPDATE companies SET payroll_live = 1').run();
  assert.equal((await call('POST', '/api/paie/2026-12/validate', { employee_ids: [D.id] })).data.validated, 1);
  assert.equal(db.prepare("SELECT status FROM payslips WHERE period = '2026-12' AND employee_id = ?").get(A.id).status, 'draft');
});
