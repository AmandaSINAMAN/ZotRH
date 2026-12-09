'use strict';
process.env.ZOTRH_DATA_KEY = 'd9'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('badgeage : rappels à 5, 10, 15 min ; alerte RH à 30 min ; arrivée dans la tolérance comptée à l\'heure prévue', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-br-'));
  process.env.ZOTRH_VAULT = vault;
  let now = new Date('2027-03-01T04:05:00Z'); // lundi 08:05 à La Réunion
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => now, pushSender: async () => {} }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const a = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r.json(); };
  await a('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lina = await a('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08', contract_type: 'CDI' });
  // Compte salarié (les rappels ne vont qu'aux salariés qui ont un accès)
  const uid = db.prepare("INSERT INTO users (company_id, email, password_hash, role, employee_id) VALUES ((SELECT company_id FROM employees WHERE id = ?), 'lina@d.re', 'x', 'employee', ?)").run(lina.id, lina.id).lastInsertRowid;
  assert.ok(uid);
  const c = (await a('GET', '/api/me')).company;
  assert.equal(c.late_alert_min, 30); assert.equal(c.punch_remind_mins, '5,10,15'); assert.equal(c.punch_round_in, true);
  for (const date of ['2027-03-01', '2027-03-02']) await a('POST', '/api/shifts', { employee_id: lina.id, date, start_time: '08:00', end_time: '12:00', break_minutes: 0 });
  await a('POST', '/api/shifts/publish', { week: '2027-03-01' });
  const app = server._events.request;
  const tick = () => app.locals.timeReminders(now).filter((x) => x.employee_id === lina.id).map((x) => x.kind);
  assert.deepEqual(tick(), ['in_missing_5']);
  now = new Date('2027-03-01T04:10:00Z'); assert.deepEqual(tick(), ['in_missing_10']);
  now = new Date('2027-03-01T04:15:00Z'); assert.deepEqual(tick(), ['in_missing_15']);
  now = new Date('2027-03-01T04:20:00Z'); assert.deepEqual(tick(), []);
  now = new Date('2027-03-01T04:30:00Z'); assert.deepEqual(tick(), ['rh_in_missing']);
  // Mardi : arrivée à 08:03 (tolérance 5 min) → comptée 08:00, pas de retard
  now = new Date('2027-03-03T06:00:00Z');
  await a('POST', '/api/punches/correction', { employee_id: lina.id, type: 'in', ts: '2027-03-02T08:03:00+04:00', note: 'Oubli de badgeage' });
  await a('POST', '/api/punches/correction', { employee_id: lina.id, type: 'out', ts: '2027-03-02T12:00:00+04:00', note: 'Oubli de badgeage' });
  now = new Date('2027-03-03T06:00:00Z');
  const att = await a('GET', `/api/attendance?employee_id=${lina.id}&week=2027-03-01`);
  const d = att.rows[0].days.find((x) => x.date === '2027-03-02');
  assert.equal(d.actual_minutes, 240);
  // Option désactivée : l'heure réelle compte
  await a('PUT', '/api/company', { punch_round_in: false, punch_remind_mins: '5, 15', late_alert_min: 45 });
  const d2 = (await a('GET', `/api/attendance?employee_id=${lina.id}&week=2027-03-01`)).rows[0].days.find((x) => x.date === '2027-03-02');
  assert.equal(d2.actual_minutes, 237);
  const c2 = (await a('GET', '/api/me')).company;
  assert.equal(c2.punch_remind_mins, '5,15'); assert.equal(c2.late_alert_min, 45);
});
