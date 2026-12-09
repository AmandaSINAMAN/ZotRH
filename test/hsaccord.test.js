'use strict';
process.env.ZOTRH_DATA_KEY = 'e9'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { weeklySummary } = require('../src/lib/timesheet');

test('weeklySummary : plafond par jour, temps au-delà non compté', () => {
  const p = [{ type: 'in', ts: '2027-03-01T03:30:00Z' }, { type: 'out', ts: '2027-03-01T13:00:00Z' }]; // 07:30 → 17:00 (9 h 30)
  const w = weeklySummary(p, 35, { capByDate: { '2027-03-01': 480 } }).weeks[0];
  assert.equal(w.hours, 8);
  assert.equal(w.uncounted_minutes, 90);
});

test('temps hors planning compté seulement après accord : suivi conservé, compteur plafonné', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2027-03-03T08:00:00Z') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const e = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2025-01-06', contract_type: 'CDI', weekly_hours: 35 })).data;
  await call('POST', '/api/shifts', { employee_id: e.id, date: '2027-03-01', start_time: '08:00', end_time: '12:00' });
  await call('POST', '/api/shifts', { employee_id: e.id, date: '2027-03-01', start_time: '13:00', end_time: '17:00' });
  await call('POST', '/api/shifts/publish', { week: '2027-03-01' });
  const ins = db.prepare("INSERT INTO punches (company_id, employee_id, type, ts, in_zone, source) VALUES (1, ?, ?, ?, 1, 'app')");
  // Arrivée 07:30, pause 12:00-13:00, départ 18:00 : 9 h 30 badgées pour 8 h prévues
  for (const [ty, h] of [['in', '07:30'], ['out', '12:00'], ['in', '13:00'], ['out', '18:00']]) ins.run(e.id, ty, new Date(`2027-03-01T${h}:00+04:00`).toISOString());
  const day = async () => (await call('GET', `/api/attendance?week=2027-03-01&employee_id=${e.id}`)).data.rows[0].days[0];
  const ts = async () => (await call('GET', `/api/timesheet?employee_id=${e.id}&from=2027-03-01&to=2027-03-07`)).data;
  let d = await day();
  assert.equal(d.actual_minutes, 570);
  assert.equal(d.uncounted_minutes, 0, 'règle désactivée : tout compte');
  assert.equal((await call('PUT', '/api/company', { overtime_approval_only: true })).status, 200);
  d = await day();
  assert.equal(d.actual_minutes, 570, 'le badgeage réel reste visible pour le suivi');
  assert.equal(d.uncounted_minutes, 90);
  let w = (await ts()).weeks.find((x) => x.week === '2027-03-01');
  assert.equal(w.hours, 8, 'seules les heures du planning comptent');
  // Accord sur le départ tardif (60 min) : il est compté
  db.prepare("INSERT INTO time_requests (company_id, employee_id, date, kind, minutes, status) VALUES (1, ?, '2027-03-01', 'OVERRUN', 60, 'approved')").run(e.id);
  w = (await ts()).weeks.find((x) => x.week === '2027-03-01');
  assert.equal(w.hours, 9);
  // Journée validée par l'administrateur : tout est compté
  db.prepare("INSERT INTO time_validations (company_id, employee_id, scope, ref, validated_by) VALUES (1, ?, 'day', '2027-03-01', 1)").run(e.id);
  w = (await ts()).weeks.find((x) => x.week === '2027-03-01');
  assert.equal(w.hours, 9.5);
});

test('retard rattrapé le soir : plus d\'écart, seul le surplus est hors planning', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2027-03-03T08:00:00Z') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('PUT', '/api/company', { overtime_approval_only: true });
  const e = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2025-01-06', contract_type: 'CDI', weekly_hours: 35 })).data;
  await call('POST', '/api/shifts', { employee_id: e.id, date: '2027-03-02', start_time: '08:00', end_time: '12:00' });
  await call('POST', '/api/shifts', { employee_id: e.id, date: '2027-03-02', start_time: '13:00', end_time: '17:00' });
  await call('POST', '/api/shifts/publish', { week: '2027-03-01' });
  const ins = db.prepare("INSERT INTO punches (company_id, employee_id, type, ts, in_zone, source) VALUES (1, ?, ?, ?, 1, 'app')");
  // Arrivée 08:14 (14 min de retard), départ 17:18 : retard rattrapé, 4 minutes en plus
  for (const [ty, h] of [['in', '08:14'], ['out', '12:00'], ['in', '13:00'], ['out', '17:18']]) ins.run(e.id, ty, new Date(`2027-03-02T${h}:00+04:00`).toISOString());
  const d = (await call('GET', `/api/attendance?week=2027-03-01&employee_id=${e.id}`)).data.rows[0].days[1];
  assert.equal(d.actual_minutes, 484);
  assert.equal(d.diff_minutes, 0, 'le retard est rattrapé');
  assert.equal(d.uncounted_minutes, 4, 'seules les 4 minutes au-delà des 8 h prévues ne comptent pas');
  const w = (await call('GET', `/api/timesheet?employee_id=${e.id}&from=2027-03-01&to=2027-03-07`)).data.weeks.find((x) => x.week === '2027-03-01');
  assert.equal(w.hours, 8);
});

test('pause prévue au planning et badgée : pas déduite deux fois', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2027-03-03T08:00:00Z') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('PUT', '/api/company', { overtime_approval_only: true });
  const e = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2025-01-06', contract_type: 'CDI', weekly_hours: 35 })).data;
  await call('POST', '/api/shifts', { employee_id: e.id, date: '2027-03-02', start_time: '08:00', end_time: '17:00', break_minutes: 60 });
  await call('POST', '/api/shifts/publish', { week: '2027-03-01' });
  const ins = db.prepare("INSERT INTO punches (company_id, employee_id, type, ts, in_zone, source) VALUES (1, ?, ?, ?, 1, 'app')");
  const day = async () => (await call('GET', `/api/attendance?week=2027-03-01&employee_id=${e.id}`)).data.rows[0].days[1];
  // Pause badgée 12:00-13:00
  for (const [ty, h] of [['in', '08:00'], ['out', '12:00'], ['in', '13:00'], ['out', '17:00']]) ins.run(e.id, ty, new Date(`2027-03-02T${h}:00+04:00`).toISOString());
  let d = await day();
  assert.equal(d.planned_minutes, 480);
  assert.equal(d.diff_minutes, 0, 'pause badgée : journée complète');
  assert.equal(d.uncounted_minutes, 0);
  // Pause non badgée : déduite une seule fois
  db.prepare('DELETE FROM punches').run();
  for (const [ty, h] of [['in', '08:00'], ['out', '17:00']]) ins.run(e.id, ty, new Date(`2027-03-02T${h}:00+04:00`).toISOString());
  d = await day();
  assert.equal(d.diff_minutes, 0, 'pause non badgée : déduite une fois');
  assert.equal(d.uncounted_minutes, 0);
});
