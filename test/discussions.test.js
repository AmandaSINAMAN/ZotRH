'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('discussions : fil d\'équipe, fil de site, messages privés, groupes, confidentialité', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  }; };
  const admin = client(), lea = client(), kev = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Camille', lastName: 'RH', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const nord = (await admin('POST', '/api/sites', { name: 'Nord', lat: -20.9, lng: 55.5 })).data;
  const sud = (await admin('POST', '/api/sites', { name: 'Sud', lat: -21.3, lng: 55.4 })).data;
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', site_id: nord.id })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06', site_id: sud.id })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await admin('POST', `/api/employees/${K.id}/account`, { email: 'kev@d.re', password: 'Zt-essai-2026!' });
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await kev('POST', '/api/login', { email: 'kev@d.re', password: 'Zt-essai-2026!' });

  let rooms = (await lea('GET', '/api/discussions')).data;
  assert.deepEqual(rooms.map((r) => r.name).sort(), ["Site Nord", "Toute l'équipe"], 'Léa ne voit pas le fil du site Sud');
  const team = rooms.find((r) => r.kind === 'team');
  assert.equal((await lea('POST', `/api/discussions/${team.id}/messages`, { text: 'Bonjour à tous !' })).status, 201);
  rooms = (await kev('GET', '/api/discussions')).data;
  assert.equal(rooms.find((r) => r.kind === 'team').unread, 1);
  assert.equal(rooms.find((r) => r.kind === 'team').last.author, 'Léa Hoarau');
  const msgs = (await kev('GET', `/api/discussions/${team.id}`)).data;
  assert.ok(msgs.member_list.length >= 2 && msgs.member_list.every((m) => m.name), 'liste des membres visible');
  assert.deepEqual(msgs.messages.map((m) => [m.author, m.text]), [['Léa Hoarau', 'Bonjour à tous !']]);
  assert.equal((await kev('GET', '/api/discussions/unread')).data.unread, 0, 'lu');
  const raw = db.prepare('SELECT body_enc FROM messages').get().body_enc;
  assert.ok(!raw.includes('Bonjour'), 'chiffré');

  // Message privé Léa → Kévin : invisible pour le service RH
  const ppl = (await lea('GET', '/api/discussions/people?q=kév')).data;
  assert.deepEqual(ppl.map((p) => p.name), ['Kévin Payet']);
  assert.ok(!('email' in ppl[0]));
  const dm = (await lea('POST', '/api/discussions', { kind: 'direct', user_id: ppl[0].id })).data;
  assert.equal((await lea('POST', '/api/discussions', { kind: 'direct', user_id: ppl[0].id })).data.id, dm.id, 'même conversation');
  await lea('POST', `/api/discussions/${dm.id}/messages`, { text: 'On déjeune ensemble ?' });
  assert.equal((await kev('GET', `/api/discussions/${dm.id}`)).data.name, 'Léa Hoarau');
  assert.equal((await admin('GET', `/api/discussions/${dm.id}`)).status, 404, 'l\'administrateur ne lit pas les messages privés');
  assert.ok(!(await admin('GET', '/api/discussions')).data.some((r) => r.id === dm.id));

  // Groupe créé par Kévin, suppression de son propre message seulement
  const g = (await kev('POST', '/api/discussions', { kind: 'group', name: 'Commerciaux', user_ids: [ppl[0].id === 0 ? 0 : (await kev('GET', '/api/discussions/people?q=léa')).data[0].id] })).data;
  const m = (await kev('POST', `/api/discussions/${g.id}/messages`, { text: 'Réunion demain 9 h' })).data;
  assert.equal((await lea('DELETE', `/api/discussions/${g.id}/messages/${m.id}`)).status, 404);
  assert.equal((await kev('DELETE', `/api/discussions/${g.id}/messages/${m.id}`)).status, 200);
  assert.equal((await lea('GET', `/api/discussions/${g.id}`)).data.messages[0].deleted, true);
  assert.equal((await lea('POST', `/api/discussions/${g.id}/leave`)).status, 200);
  assert.equal((await lea('GET', `/api/discussions/${g.id}`)).status, 404);
  assert.equal((await lea('POST', `/api/discussions/${team.id}/messages`, { text: 'x'.repeat(2001) })).status, 400);
});

test('annuaire : coordonnées pro selon la visibilité, disponibilité automatique et choisie', async (t) => {
  const db = openDb(':memory:');
  let NOW = new Date('2026-12-02T10:00:00+04:00');
  const server = createApp(db, { now: () => NOW }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Camille', lastName: 'RH', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', phone_pro: '0262 11 22 33', email_pro: 'lea@pro.re', contact_visibility: 'none' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06', phone_pro: '0692 00 00 00', contact_visibility: 'app' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await admin('POST', '/api/shifts', { employee_id: K.id, date: '2026-12-02', start_time: '13:00', end_time: '17:00' });
  await admin('POST', '/api/shifts/publish', { week: '2026-12-02' });
  const lv = (await admin('POST', '/api/leaves', { employee_id: L.id, type: 'MALADIE', start_date: '2026-12-01', end_date: '2026-12-04' })).data;
  await admin('POST', `/api/leaves/${lv.id}/decide`, { status: 'approved' });

  let a = (await lea('GET', '/api/annuaire')).data;
  const who = (n) => a.find((x) => x.name.startsWith(n));
  assert.equal(who('Kévin').phone, '0692 00 00 00');
  assert.equal(who('Léa').phone, '0262 11 22 33', 'ses propres coordonnées');
  assert.equal(who('Léa').presence.label, 'Absent(e)');
  assert.equal(who('Léa').presence.detail, 'de retour le 05/12/2026');
  assert.ok(!JSON.stringify(a).includes('MALADIE'), 'jamais le motif');
  assert.equal(who('Kévin').presence.code, 'later');
  const forAdmin = (await admin('GET', '/api/annuaire')).data;
  assert.equal(forAdmin.find((x) => x.name.startsWith('Léa')).email, 'lea@pro.re');
  // Coordonnées professionnelles : toujours visibles, même si un ancien réglage tentait de les masquer
  const camille = (await admin('GET', '/api/employees')).data.find((x) => x.first_name === 'Camille');
  await admin('PUT', `/api/employees/${camille.id}`, { ...camille, phone_pro: '0262 99 99 99', contact_visibility: 'none' });
  a = (await lea('GET', '/api/annuaire')).data;
  assert.equal(a.find((x) => x.name.startsWith('Camille')).phone, '0262 99 99 99');
  assert.ok(a.every((x) => !('personal_contact' in x) && !('birth_date' in x)), 'jamais de coordonnées personnelles');
  // Disponibilité choisie, valable le jour même
  assert.equal((await admin('PUT', '/api/me/presence', { status: 'meeting', note: 'jusqu\'à 11 h' })).status, 200);
  a = (await lea('GET', '/api/annuaire')).data;
  assert.deepEqual([who('Camille').presence.label, who('Camille').presence.detail], ['En réunion', "jusqu'à 11 h"]);
  NOW = new Date('2026-12-03T10:00:00+04:00');
  a = (await lea('GET', '/api/annuaire')).data;
  assert.notEqual(who('Camille').presence.code, 'meeting', 'remise à zéro le lendemain');
});
