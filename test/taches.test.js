'use strict';
process.env.ZOTRH_DATA_KEY = 'e4'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('Mes tâches : liste personnelle, chiffrée, invisible des autres comptes', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const admin = client(), chef = client(), lina = client(), other = client();
  await admin('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2026-01-05', contract_type: 'CDI' })).data;
  const M = (await admin('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2026-01-05', contract_type: 'CDI' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await admin('POST', `/api/employees/${M.id}/account`, { email: 'm@d.re', password: 'motdepasse-m1', role: 'manager' });
  await lina('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });
  await chef('POST', '/api/login', { email: 'm@d.re', password: 'motdepasse-m1' });
  await other('POST', '/api/signup', { companyName: 'DEMO Autre', siret: '98765432100019', firstName: 'B', lastName: 'Z', email: 'z@d.re', password: 'Zt-essai-2026!' });

  // Ajout : tâche datée d'hier liée à un salarié, réflexion sans date, tâche sans date
  const a = await admin('POST', '/api/taches', { title: 'Relancer la visite médicale', note: 'Appeler le service de santé au travail', due_date: '2026-12-09', employee_id: L.id });
  assert.equal(a.status, 201);
  assert.equal(a.data.employee, 'Lina Testa');
  const idee = (await admin('POST', '/api/taches', { title: 'Idée : petit-déjeuner d\'équipe', kind: 'idee', due_date: '2026-12-01' })).data;
  await admin('POST', '/api/taches', { title: 'Commander des badges' });
  assert.equal((await admin('POST', '/api/taches', { title: '   ' })).status, 400);
  assert.equal((await admin('POST', '/api/taches', { title: 'x', kind: 'autre' })).status, 400);
  assert.equal((await admin('POST', '/api/taches', { title: 'x', due_date: '10/12/2026' })).status, 400);

  // Chiffré en base : le texte n'apparaît nulle part en clair
  const raw = db.prepare('SELECT * FROM admin_tasks').all();
  assert.equal(raw.length, 3);
  assert.ok(!JSON.stringify(raw).includes('visite'), 'titre et note chiffrés');

  // Compteur : seulement la tâche en retard (une réflexion ne compte pas)
  assert.equal((await admin('GET', '/api/taches/count')).data.due, 1);
  const al = (await admin('GET', '/api/alerts')).data.find((x) => /^Mes tâches/.test(x.title));
  assert.ok(al && !/visite/i.test(JSON.stringify(al)), 'rappel au tableau de bord, sans le contenu');

  // Personne d'autre ne voit la liste : manager, salarié, autre entreprise
  assert.equal((await chef('GET', '/api/taches')).data.items.length, 0);
  assert.equal((await chef('GET', '/api/taches/count')).data.due, 0);
  assert.ok(!(await chef('GET', '/api/alerts')).data.some((x) => /^Mes tâches/.test(x.title)));
  assert.equal((await chef('PUT', `/api/taches/${a.data.id}`, { done: true })).status, 404);
  assert.equal((await chef('DELETE', `/api/taches/${a.data.id}`)).status, 404);
  assert.equal((await lina('GET', '/api/taches')).status, 403);
  assert.equal((await other('GET', '/api/taches')).data.items.length, 0);
  assert.equal((await other('PUT', `/api/taches/${a.data.id}`, { title: 'pirate' })).status, 404);
  assert.equal((await other('POST', '/api/taches', { title: 'lien', employee_id: L.id })).status, 404, 'pas de lien vers un salarié d\'une autre entreprise');
  // Le manager a sa propre liste
  await chef('POST', '/api/taches', { title: 'Préparer le planning', due_date: '2026-12-10' });
  assert.equal((await chef('GET', '/api/taches/count')).data.due, 1);
  assert.equal((await admin('GET', '/api/taches')).data.items.length, 3);

  // Modifier, marquer fait, étoile, supprimer
  const up = (await admin('PUT', `/api/taches/${a.data.id}`, { done: true, starred: true, note: '' })).data;
  assert.ok(up.done_at); assert.equal(up.starred, true); assert.equal(up.note, ''); assert.equal(up.title, 'Relancer la visite médicale');
  assert.equal((await admin('GET', '/api/taches/count')).data.due, 0);
  assert.equal((await admin('PUT', `/api/taches/${a.data.id}`, { done: false })).data.done_at, null);
  assert.equal((await admin('PUT', `/api/taches/${idee.id}`, { employee_id: null, kind: 'todo' })).data.kind, 'todo');
  assert.equal((await admin('DELETE', `/api/taches/${idee.id}`)).status, 200);
  const list = (await admin('GET', '/api/taches')).data;
  assert.equal(list.items.length, 2);
  assert.equal(list.today, '2026-12-10');
});
