'use strict';
process.env.ZOTRH_DATA_KEY = 'e5'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('Mes tâches dans l\'agenda : option, flux iCalendar, confidentialité', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const admin = client(), lina = client();
  await admin('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2026-01-05', contract_type: 'CDI' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await lina('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });

  await admin('POST', '/api/taches', { title: 'Relancer la mutuelle', note: 'note secrète', due_date: '2026-12-12' });
  await admin('POST', '/api/taches', { title: 'Rappel visite', kind: 'rappel', due_date: '2026-12-15' });
  await admin('POST', '/api/taches', { title: 'Idée sortie', kind: 'idee', due_date: '2026-12-15' });
  await admin('POST', '/api/taches', { title: 'Sans date' });
  const done = (await admin('POST', '/api/taches', { title: 'Déjà faite', due_date: '2026-12-11' })).data;
  await admin('PUT', `/api/taches/${done.id}`, { done: true });

  // Un salarié ne peut pas activer l'option
  assert.equal((await lina('POST', '/api/calendar/tasks', { on: true })).status, 403);
  // Couper sans lien : rien n'est créé
  assert.equal((await admin('POST', '/api/calendar/tasks', { on: false })).data.active, false);
  // Activer : le lien d'agenda est créé avec l'option
  const f = (await admin('POST', '/api/calendar/tasks', { on: true })).data;
  assert.equal(f.active, true);
  assert.equal(f.include_tasks, true);
  assert.match(f.google, /calendar\.google\.com/);
  const ics = async () => (await fetch(f.url.replace(/^https?:\/\/[^/]+/, base))).text();
  let body = await ics();
  assert.match(body, /SUMMARY:À faire : Relancer la mutuelle/);
  assert.match(body, /DTSTART;VALUE=DATE:20261212/);
  assert.match(body, /SUMMARY:Rappel : Rappel visite/);
  assert.ok(!/Idée sortie|Sans date|Déjà faite|note secrète/.test(body), 'ni réflexion, ni tâche sans date, ni tâche faite, ni note');

  // Les options du planning n'effacent pas l'option tâches
  await admin('POST', '/api/calendar', { detail: 'busy', include_events: true, include_team: false });
  body = await ics();
  assert.match(body, /SUMMARY:Tâche ZotRH/);
  assert.ok(!/Relancer/.test(body), 'mode « occupé » : pas de titre');
  // Couper l'option : les tâches disparaissent, le lien reste
  const off = (await admin('POST', '/api/calendar/tasks', { on: false })).data;
  assert.equal(off.active, true);
  assert.equal(off.include_tasks, false);
  assert.ok(!/Tâche ZotRH/.test(await ics()));
});
