'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('planning : un salarié demande à modifier un jour, appliqué seulement après accord', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const rh = mk();
  await rh('POST', '/api/signup', { companyName: 'DEMO', siret: '12345678900011', firstName: 'Zoé', lastName: 'Admin', email: 'rh@t.re', password: 'Zt-essai-2026!' });
  const emp = (await rh('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', contract_type: 'CDI', start_date: '2026-01-01', weekly_hours: 35 })).data;
  const slots = [1, 2, 3, 4, 5].flatMap((wd) => [{ weekday: wd, start_time: '08:00', end_time: '12:00' }, { weekday: wd, start_time: '13:00', end_time: '16:00' }]);
  await rh('PUT', `/api/planning/template/${emp.id}`, { slots, from: '2026-12-14' });
  const inv = (await rh('POST', `/api/employees/${emp.id}/invite`, { email: 'paul@t.re', role: 'employee' })).data;
  const sal = mk();
  await sal('POST', `/api/invitations/${new URL(inv.url).searchParams.get('invitation')}`, { password: 'monmotdepasse1' });
  const day = '2026-12-16';
  const before = () => db.prepare('SELECT start_time, end_time FROM shifts WHERE employee_id = ? AND date = ? ORDER BY start_time').all(emp.id, day).map((x) => `${x.start_time}-${x.end_time}`);
  assert.deepEqual(before(), ['08:00-12:00', '13:00-16:00']);
  // Contrôles
  assert.equal((await sal('POST', '/api/me/planning-day', { date: '2026-12-01', slots: [{ start_time: '09:00', end_time: '12:00' }], reason: 'test' })).status, 400);
  assert.equal((await sal('POST', '/api/me/planning-day', { date: day, slots: [{ start_time: '09:00', end_time: '12:00' }] })).status, 400);
  // Demande : rien ne change avant l'accord
  assert.equal((await sal('POST', '/api/me/planning-day', { date: day, slots: [{ start_time: '10:00', end_time: '13:00' }, { start_time: '14:00', end_time: '18:00' }], reason: 'Rendez-vous médical le matin' })).status, 201);
  assert.deepEqual(before(), ['08:00-12:00', '13:00-16:00']);
  const list = (await rh('GET', '/api/planning/day-requests')).data;
  assert.equal(list.length, 1); assert.equal(list[0].current.length, 2);
  assert.equal((await sal('GET', '/api/planning/day-requests')).status, 403);
  await rh('POST', `/api/planning/day-requests/${list[0].id}/approve`, {});
  assert.deepEqual(before(), ['10:00-13:00', '14:00-18:00']);
  // Le jour n'est pas régénéré par la semaine type
  await rh('GET', `/api/shifts?week=${day}`);
  assert.deepEqual(before(), ['10:00-13:00', '14:00-18:00']);
  assert.equal((await sal('GET', '/api/me/planning-day')).data[0].status, 'approved');
  // Repos demandé puis refusé : planning inchangé
  await sal('POST', '/api/me/planning-day', { date: '2026-12-17', repos: true, reason: 'Échange avec un collègue' });
  const r2 = (await rh('GET', '/api/planning/day-requests')).data[0];
  assert.deepEqual(r2.slots, []);
  await rh('POST', `/api/planning/day-requests/${r2.id}/reject`, { note: 'Pas possible cette semaine' });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shifts WHERE employee_id = ? AND date = '2026-12-17'").get(emp.id).n, 2);
  assert.equal((await sal('GET', '/api/me/planning-day')).data.find((x) => x.date === '2026-12-17').note, 'Pas possible cette semaine');
});
