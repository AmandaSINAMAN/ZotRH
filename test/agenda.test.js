'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { fold } = require('../src/routes/agenda');

test('pliage des lignes iCalendar à 75 octets', () => {
  const l = fold('SUMMARY:' + 'é'.repeat(60));
  assert.ok(l.split('\r\n').every((x) => Buffer.byteLength(x) <= 75));
});

test('agenda : lien personnel, niveau de détail, révocation, partage du planning', async (t) => {
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-01T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : await r.text(), type: ct };
  }; };
  const admin = client(), lea = client(), kevin = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const site = (await admin('POST', '/api/sites', { name: 'Nord', lat: -20.9, lng: 55.5, address: '1 rue du Nord, Sainte-Marie' })).data;
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', department: 'Recrutement' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06', department: 'Recrutement' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await admin('POST', `/api/employees/${K.id}/account`, { email: 'kevin@d.re', password: 'Zt-essai-2026!' });
  const s1 = (await admin('POST', '/api/shifts', { employee_id: L.id, date: '2026-12-02', start_time: '08:00', end_time: '16:00', break_minutes: 60, site_id: site.id })).data;
  const s2 = (await admin('POST', '/api/shifts', { employee_id: L.id, date: '2026-12-03', start_time: '17:00', end_time: '22:00', label: 'Soirée MEDEF', address: 'Domaine des Palmiers', lat: -20.9, lng: 55.55 })).data;
  await admin('POST', '/api/shifts/publish', { week: '2026-12-01' });
  const lv = (await admin('POST', '/api/leaves', { employee_id: K.id, type: 'MALADIE', start_date: '2026-12-07', end_date: '2026-12-08' })).data;
  await admin('POST', `/api/leaves/${lv.id}/decide`, { status: 'approved' });
  await admin('POST', '/api/posts', { kind: 'reunion', title: 'Réunion mensuelle', body: 'Ordre du jour', event_at: '2026-12-10T14:00', location: 'Salle Nord' });
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await kevin('POST', '/api/login', { email: 'kevin@d.re', password: 'Zt-essai-2026!' });

  let f = (await lea('POST', '/api/calendar', { detail: 'full', include_team: true })).data;
  assert.ok(f.active && /\/cal\/.+\.ics$/.test(f.url) && f.google.startsWith('https://calendar.google.com/'));
  const path = new URL(f.url).pathname;
  let ics = await fetch(base + path);
  assert.match(ics.headers.get('content-type'), /text\/calendar/);
  let body = await ics.text();
  assert.match(body, /^BEGIN:VCALENDAR/);
  assert.match(body, /SUMMARY:Soirée MEDEF/);
  assert.match(body, /LOCATION:Domaine des Palmiers/);
  assert.match(body, /DTSTART:20261203T130000Z/, '17 h à La Réunion = 13 h UTC');
  assert.match(body, /SUMMARY:Absent : Kévin Payet/);
  assert.ok(!/MALADIE|maladie/i.test(body), 'motif de l\'absence jamais transmis');
  assert.match(body, /SUMMARY:Réunion : Réunion mensuelle/);
  // Mode « occupé » : ni objet ni lieu
  await lea('POST', '/api/calendar', { detail: 'busy', include_team: false });
  body = await (await fetch(base + path)).text();
  assert.ok(!/MEDEF|Palmiers|LOCATION/.test(body)); assert.match(body, /SUMMARY:Occupé/);
  assert.ok(!/Absent : Kévin/.test(body));
  // Nouveau lien : l'ancien ne marche plus ; désactivation
  f = (await lea('POST', '/api/calendar', { detail: 'full', rotate: true })).data;
  assert.equal((await fetch(base + path)).status, 404);
  assert.equal((await fetch(base + new URL(f.url).pathname)).status, 200);
  await lea('DELETE', '/api/calendar');
  assert.equal((await fetch(base + new URL(f.url).pathname)).status, 404);

  // Partage : rien par défaut, puis avec le service ; un créneau privé apparaît « Occupé »
  assert.equal((await kevin('GET', '/api/shifts/shared?week=2026-12-01')).data.rows.length, 0);
  await lea('PUT', '/api/me/planning-share', { share: 'department' });
  await lea('PUT', `/api/shifts/${s2.id}/private`, { private: true });
  assert.equal((await kevin('PUT', `/api/shifts/${s1.id}/private`, { private: true })).status, 403, 'pas sur le créneau d\'un autre');
  const sh = (await kevin('GET', '/api/shifts/shared?week=2026-12-01')).data;
  assert.equal(sh.rows.length, 1);
  const shifts = sh.rows[0].shifts;
  assert.equal(shifts.find((x) => x.id === s2.id).label, 'Occupé');
  assert.equal(shifts.find((x) => x.id === s2.id).address, undefined);
});
