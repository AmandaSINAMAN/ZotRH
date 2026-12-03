'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('créateur et administrateurs, compte détaché, rattachement aux sites et badgeage sur un autre site', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  }; };
  const owner = client();
  await owner('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Amanda', lastName: 'Test', email: 'o@d.re', password: 'Zt-essai-2026!', profile: 'rh' });
  const mk = async (fn, ln) => (await owner('POST', '/api/employees', { first_name: fn, last_name: ln, start_date: '2025-01-06' })).data;
  const A = await mk('Alice', 'Un'), B = await mk('Bruno', 'Deux'), C = await mk('Chloé', 'Trois');

  // Seul le créateur nomme des administrateurs, 2 au maximum
  await owner('POST', `/api/employees/${A.id}/account`, { email: 'a@d.re', password: 'motdepasse-a1', role: 'admin' });
  const alice = client(); await alice('POST', '/api/login', { email: 'a@d.re', password: 'motdepasse-a1' });
  assert.equal((await alice('POST', `/api/employees/${B.id}/invite`, { role: 'admin' })).status, 403, 'un administrateur nommé ne nomme personne');
  assert.equal((await alice('GET', '/api/admins')).data.can_grant, false);
  assert.equal((await owner('POST', `/api/employees/${B.id}/invite`, { role: 'admin' })).status, 201);
  assert.equal((await owner('POST', `/api/employees/${C.id}/invite`, { role: 'admin' })).status, 400, 'deux administrateurs au maximum');
  assert.equal((await owner('POST', `/api/employees/${C.id}/invite`, { role: 'employee' })).status, 201);
  const adm = (await owner('GET', '/api/admins')).data;
  assert.equal(adm.admins.find((x) => x.owner).name, 'Amanda Test');
  assert.equal((await alice('DELETE', `/api/admins/${adm.admins.find((x) => x.owner).id}`)).status, 403);
  const aliceId = adm.admins.find((x) => x.name === 'Alice Un').id;
  await owner('DELETE', `/api/admins/${aliceId}`);
  assert.equal((await alice('GET', '/api/employees')).status, 403, 'rôle retiré');

  // Compte personnel déjà créé sur une autre fiche : le compte d'administration se détache, le doublon sort de l'effectif
  const me0 = (await owner('GET', '/api/me')).data;
  const dup = await mk('Amanda', 'Test');
  await owner('POST', `/api/employees/${dup.id}/account`, { email: 'perso@d.re', password: 'motdepasse-p1', role: 'employee' });
  assert.equal((await owner('POST', '/api/me/detach', { employee_id: me0.employee.id })).status, 400);
  await owner('POST', '/api/me/detach', { employee_id: dup.id });
  const me1 = (await owner('GET', '/api/me')).data;
  assert.equal(me1.employee, null);
  assert.equal(me1.user.role, 'admin');
  const org = (await owner('GET', '/api/orgchart')).data;
  assert.equal(org.filter((n) => n.first_name === 'Amanda').length, 1, 'plus de doublon dans l\'organigramme');

  // Sites : rattachements multiples et badgeage sur un autre site
  const nord = (await owner('POST', '/api/sites', { name: 'Nord', lat: -20.8957, lng: 55.5492, radius_m: 150 })).data;
  const sud = (await owner('POST', '/api/sites', { name: 'Sud', lat: -21.3393, lng: 55.4781, radius_m: 150 })).data;
  await owner('PUT', `/api/sites/${nord.id}/employees`, { employee_ids: [C.id] });
  const chloe = client();
  const tok = (await owner('POST', `/api/employees/${C.id}/invite`, { role: 'employee' })).data.url.split('invitation=')[1];
  await chloe('POST', `/api/invitations/${tok}`, { password: 'motdepasse-c1', email: 'c@d.re' });
  let r = await chloe('POST', '/api/punch', { lat: -21.3393, lng: 55.4781, accuracy: 10 });
  assert.equal(r.status, 400, 'site non rattaché : refusé par défaut');
  await owner('PUT', '/api/company', { punch_other_site: 'validate' });
  r = await chloe('POST', '/api/punch', { lat: -21.3393, lng: 55.4781, accuracy: 10 });
  assert.equal(r.status, 201); assert.equal(r.data.other_site, true);
  assert.ok((await owner('GET', '/api/alerts')).data.some((a) => /autre site/.test(a.title)));
  // Deuxième site : plus de signalement
  await owner('PUT', `/api/sites/${sud.id}/employees`, { employee_ids: [C.id] });
  const att = (await owner('GET', `/api/sites/${sud.id}/employees`)).data.find((e) => e.id === C.id);
  assert.ok(att.attached && !att.main);
  await owner('PUT', '/api/company', { punch_other_site: 'own' });
  r = await chloe('POST', '/api/punch', { lat: -21.3393, lng: 55.4781, accuracy: 10 });
  assert.equal(r.status, 201); assert.equal(r.data.other_site, false);
  // Retrait du site principal : le site supplémentaire devient principal
  await owner('PUT', `/api/sites/${nord.id}/employees`, { employee_ids: [] });
  assert.equal(db.prepare('SELECT site_id FROM employees WHERE id = ?').get(C.id).site_id, sud.id);
  // Exception : la personne badge librement partout, même si la règle est « bloqué »
  await owner('PUT', `/api/sites/${sud.id}/employees`, { employee_ids: [] });
  await owner('PUT', `/api/sites/${nord.id}/employees`, { employee_ids: [C.id] });
  assert.equal((await chloe('POST', '/api/punch', { lat: -21.3393, lng: 55.4781, accuracy: 10 })).status, 400);
  await owner('PUT', '/api/time-rules/exceptions', { overtime: [], punch: [], proposal: [], anysite: [C.id] });
  r = await chloe('POST', '/api/punch', { lat: -21.3393, lng: 55.4781, accuracy: 10 });
  assert.equal(r.status, 201); assert.equal(r.data.other_site, false);
  // Règle propre au salarié : libre pour l'entreprise, mais « signalé » pour Chloé
  await owner('PUT', '/api/company', { punch_other_site: 'all' });
  await owner('PUT', '/api/time-rules/exceptions', { rows: [{ id: C.id, proposal: 'approval', site: 'validate' }] });
  r = await chloe('POST', '/api/punch', { lat: -21.3393, lng: 55.4781, accuracy: 10 });
  assert.equal(r.status, 201); assert.equal(r.data.other_site, true);
});

test("inscription d'un administrateur externe : pas de fiche salarié", async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b && JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r.json(); };
  await call('POST', '/api/signup', { companyName: 'Client', siret: '12345678900011', firstName: 'Presta', lastName: 'Taire', email: 'p@d.re', password: 'Zt-essai-2026!', profile: 'externe' });
  const me = await call('GET', '/api/me');
  assert.equal(me.user.role, 'admin'); assert.equal(me.employee, null);
  assert.equal((await call('GET', '/api/orgchart')).length, 0);
});

test('créneau ajouté par un salarié : demande ou simple information, modes de pointage répartis', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await lea('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });
  const day = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  // Par défaut : demande, non publiée
  let s = (await lea('POST', '/api/shifts/propose', { date: day, start_time: '18:00', end_time: '21:00', label: 'Salon apprentissage' })).data;
  assert.equal(s.published, 0); assert.equal(s.informed, 0);
  // Léa passe en « information » : créneau ajouté directement, responsable prévenu
  await admin('PUT', '/api/time-rules/exceptions', { overtime: [], punch: [], proposal: [L.id] });
  s = (await lea('POST', '/api/shifts/propose', { date: day, start_time: '12:00', end_time: '13:30', label: 'Déjeuner client' })).data;
  assert.equal(s.published, 1); assert.equal(s.informed, 1);
  assert.ok((await admin('GET', '/api/alerts')).data.some((a) => /pour information/.test(a.title)));
  assert.equal((await admin('GET', '/api/shifts/proposals')).data.length, 2);
  await admin('POST', `/api/shifts/${s.id}/seen`);
  assert.equal((await admin('GET', '/api/shifts/proposals')).data.length, 1);
  // Deux modes de pointage, répartis par salarié
  await admin('PUT', '/api/company', { punch_modes: ['free', 'validation'], punch_mode: 'validation' });
  await admin('PUT', '/api/time-rules/exceptions', { overtime: [], punch: [K.id], proposal: [L.id] });
  const att = (await admin('GET', '/api/attendance')).data.rows;
  assert.equal(att.find((r) => r.employee.id === K.id).punch_mode, 'free');
  assert.equal(att.find((r) => r.employee.id === L.id).punch_mode, 'validation');
  // Retour à un seul mode : les répartitions individuelles disparaissent
  await admin('PUT', '/api/company', { punch_modes: ['validation'] });
  assert.equal((await admin('GET', '/api/attendance')).data.rows.find((r) => r.employee.id === K.id).punch_mode, 'validation');
});
