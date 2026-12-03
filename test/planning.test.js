'use strict';
process.env.ZOTRH_DATA_KEY = 'b'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkEmployeeWeek, shiftInterval } = require('../src/lib/planning');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const WEEK = '2026-12-14'; // lundi
const shift = (date, start_time, end_time, break_minutes = 60) => ({ date, start_time, end_time, break_minutes });
const codes = (v) => v.map((x) => x.code).sort();

test('créneau de nuit : passe minuit', () => {
  assert.equal(shiftInterval(shift('2026-12-14', '22:00', '06:00', 30)).worked, 450);
});

test('semaine conforme : aucune alerte', () => {
  const s = ['14', '15', '16', '17', '18'].map((d) => shift(`2026-12-${d}`, '08:00', '16:00'));
  assert.deepEqual(checkEmployeeWeek(s, { weekStart: WEEK, contractHours: 35 }), []);
});

test('repos quotidien, 10 h par jour et pause', () => {
  const v = checkEmployeeWeek([
    shift('2026-12-14', '08:00', '20:00', 0), // 12 h sans pause
    shift('2026-12-15', '05:00', '12:00', 30), // 9 h de repos seulement
  ], { weekStart: WEEK, contractHours: 35 });
  assert.deepEqual(codes(v), ['break', 'daily_max', 'daily_rest']);
});

test('48 h, repos hebdomadaire, dimanche, férié et congé', () => {
  const s = ['14', '15', '16', '17', '18', '19', '20'].map((d) => shift(`2026-12-${d}`, '07:00', '15:00', 30));
  const v = checkEmployeeWeek(s, {
    weekStart: WEEK, contractHours: 35,
    leaves: [{ start_date: '2026-12-18', end_date: '2026-12-18', status: 'approved', type: 'CP' }],
  });
  const c = codes(v);
  for (const code of ['weekly_max', 'weekly_rest', 'sunday', 'holiday', 'leave', 'over_contract']) assert.ok(c.includes(code), code);
});

test('chevauchement', () => {
  const v = checkEmployeeWeek([shift(WEEK, '08:00', '12:00', 0), shift(WEEK, '11:00', '15:00', 0)], { weekStart: WEEK });
  assert.ok(codes(v).includes('overlap'));
});

test('API planning : création, contrôle, publication, visibilité salarié, copie', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b && JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  }; };
  const admin = mk(), emp = mk();
  await admin('POST', '/api/signup', { companyName: 'P', firstName: 'A', lastName: 'B', email: 'p@p.re', password: 'Zt-essai-2026!' });
  const e = (await admin('POST', '/api/employees', { first_name: 'Sam', last_name: 'Técher', start_date: '2026-01-05' })).data;
  await admin('POST', `/api/employees/${e.id}/account`, { email: 'sam@p.re', password: 'Zt-essai-2026!' });
  await emp('POST', '/api/login', { email: 'sam@p.re', password: 'Zt-essai-2026!' });

  let r = await admin('POST', '/api/shifts', { employee_id: e.id, date: '2026-12-14', start_time: '08:00', end_time: '20:00', break_minutes: 0 });
  assert.equal(r.status, 201);
  r = await admin('POST', '/api/shifts', { employee_id: e.id, date: '2026-12-14', start_time: '25:00', end_time: '20:00' });
  assert.equal(r.status, 400);
  r = await admin('POST', '/api/shifts', { employee_id: e.id, date: '2026-12-14', start_time: '19:00', end_time: '22:00' });
  assert.equal(r.status, 409, 'chevauchement refusé');

  r = await admin('GET', `/api/shifts?week=2026-12-16`);
  assert.equal(r.data.week, '2026-12-14');
  const row = r.data.rows.find((x) => x.employee.id === e.id);
  assert.ok(row.violations.some((v) => v.code === 'daily_max'));
  assert.equal(r.data.unpublished, 1);

  r = await emp('GET', '/api/shifts?week=2026-12-14');
  assert.equal(r.data.rows.length, 1);
  assert.equal(r.data.rows[0].shifts.length, 0, 'brouillon invisible pour le salarié');

  await admin('POST', '/api/shifts/publish', { week: '2026-12-14' });
  r = await emp('GET', '/api/shifts?week=2026-12-14');
  assert.equal(r.data.rows[0].shifts.length, 1);
  assert.deepEqual(r.data.rows[0].violations, []);
  r = await emp('POST', '/api/shifts', { employee_id: e.id, date: '2026-12-15', start_time: '08:00', end_time: '12:00' });
  assert.equal(r.status, 403);

  r = await admin('POST', '/api/shifts/copy-week', { from: '2026-12-14', to: '2026-12-21' });
  assert.equal(r.data.copied, 1);
  r = await admin('GET', '/api/shifts?week=2026-12-21');
  assert.equal(r.data.rows.find((x) => x.employee.id === e.id).shifts[0].date, '2026-12-21');
});
