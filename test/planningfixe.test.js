'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('planning fixe : semaine type reportée, jours fériés, exceptions, retour au modulable', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-14T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  const slots = [1, 2, 3, 4, 5].map((wd) => ({ weekday: wd, start_time: '08:00', end_time: '16:00', break_minutes: 60 }));
  assert.equal((await call('PUT', `/api/planning/template/${L.id}`, { slots: [{ weekday: 1, start_time: '16:00', end_time: '08:00' }] })).status, 400);
  const r = await call('PUT', `/api/planning/template/${L.id}`, { slots });
  assert.equal(r.status, 200);
  assert.ok(r.data.generated >= 35, 'environ 8 semaines générées');
  // Semaine du 14 au 20 décembre : le 20 décembre (abolition de l'esclavage à La Réunion) tombe un dimanche ; semaine suivante : 25 décembre férié
  let w = (await call('GET', '/api/shifts?week=2026-12-21')).data;
  const lea = w.rows.find((x) => x.employee.id === L.id);
  assert.deepEqual(lea.shifts.map((s) => s.date), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'], 'pas de créneau le 25 décembre');
  assert.ok(lea.shifts.every((s) => s.published === 1 && s.source === 'modele'));
  // Exception : on supprime le mercredi, il n'est pas régénéré
  const wed = lea.shifts.find((s) => s.date === '2026-12-23');
  await call('DELETE', `/api/shifts/${wed.id}`);
  w = (await call('GET', '/api/shifts?week=2026-12-21')).data;
  assert.ok(!w.rows.find((x) => x.employee.id === L.id).shifts.some((s) => s.date === '2026-12-23'));
  // Modification d'un jour : il reste tel quel même si la semaine type change
  const tue = w.rows.find((x) => x.employee.id === L.id).shifts.find((s) => s.date === '2026-12-22');
  await call('PUT', `/api/shifts/${tue.id}`, { employee_id: L.id, date: '2026-12-22', start_time: '10:00', end_time: '18:00', break_minutes: 60 });
  await call('PUT', `/api/planning/template/${L.id}`, { slots: slots.map((s) => ({ ...s, start_time: '07:30', end_time: '15:30' })) });
  w = (await call('GET', '/api/shifts?week=2026-12-21')).data;
  const sh = w.rows.find((x) => x.employee.id === L.id).shifts;
  assert.equal(sh.find((s) => s.date === '2026-12-22').start_time, '10:00', 'modification conservée');
  assert.equal(sh.find((s) => s.date === '2026-12-21').start_time, '07:30', 'nouvelle semaine type appliquée');
  // Semaine lointaine générée à la consultation
  w = (await call('GET', '/api/shifts?week=2027-06-07')).data;
  assert.equal(w.rows.find((x) => x.employee.id === L.id).shifts.length, 5);
  // Choix multiple : retour au modulable, les créneaux futurs générés disparaissent
  const types = (await call('GET', '/api/planning/types')).data;
  assert.equal(types.find((x) => x.id === L.id).planning_type, 'fixe');
  await call('PUT', '/api/planning/types', { fixe: [] });
  w = (await call('GET', '/api/shifts?week=2026-12-28')).data;
  assert.equal(w.rows.find((x) => x.employee.id === L.id).shifts.length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shifts WHERE employee_id = ? AND date = '2026-12-22'").get(L.id).n, 1, 'jour modifié à la main conservé');
});
