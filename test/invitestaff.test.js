'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('accès par société : prénom, nom, e-mail, la personne choisit son mot de passe', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const rh = mk();
  await rh('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'rh@d.re', password: 'Zt-essai-2026!' });
  const companyId = (await rh('GET', '/api/me')).data.company.id;
  const inv = await rh('POST', '/api/group/access', { first_name: 'marie', last_name: 'Payet', email: 'Marie@D.re', role: 'admin', company_id: companyId });
  assert.equal(inv.status, 201, JSON.stringify(inv.data)); assert.equal(inv.data.invited, true);
  assert.match(inv.data.preview.text, /Bonjour marie/); assert.match(inv.data.preview.text, /administrateur RH/);
  let acc = (await rh('GET', '/api/group/access')).data;
  assert.equal(acc.pending.length, 1); assert.equal(acc.pending[0].name, 'marie PAYET'); assert.equal(acc.pending[0].role, 'admin');
  // Une invitation d'administrateur en attente compte dans la limite de 2
  await rh('POST', '/api/group/access', { first_name: 'Paul', last_name: 'Hoarau', email: 'paul@d.re', role: 'admin', company_id: companyId });
  assert.equal((await rh('POST', '/api/group/access', { first_name: 'Trop', last_name: 'Tard', email: 'trop@d.re', role: 'admin', company_id: companyId })).status, 400);
  // Annulation d'une invitation
  acc = (await rh('GET', '/api/group/access')).data;
  const paul = acc.pending.find((x) => x.email === 'paul@d.re');
  assert.equal((await rh('DELETE', `/api/group/invite/${paul.id}`)).status, 200);
  // Acceptation : la personne choisit son mot de passe et arrive en administratrice
  const tok = new URL(inv.data.url).searchParams.get('invitation');
  const m = mk();
  const info = (await m('GET', `/api/invitations/${tok}`)).data;
  assert.equal(info.staff_role, 'admin'); assert.equal(info.gerant, false); assert.equal(info.email, 'marie@d.re');
  assert.equal((await m('POST', `/api/invitations/${tok}`, { password: 'monmotdepasse1' })).status, 201);
  const me = (await m('GET', '/api/me')).data;
  assert.equal(me.user.role, 'admin'); assert.equal(me.company.id, companyId);
  acc = (await rh('GET', '/api/group/access')).data;
  assert.equal(acc.pending.length, 0);
  assert.ok(acc.rows.some((x) => x.email === 'marie@d.re' && x.name === 'marie PAYET' && x.role === 'admin'));
  // Responsable
  const r2 = await rh('POST', '/api/group/access', { first_name: 'Jo', last_name: 'Grondin', email: 'jo@d.re', role: 'manager', company_id: companyId });
  const j = mk(); const t2 = new URL(r2.data.url).searchParams.get('invitation');
  assert.equal((await j('POST', `/api/invitations/${t2}`, { password: 'monmotdepasse2' })).status, 201);
  assert.equal((await j('GET', '/api/me')).data.user.role, 'manager');
  // Compte existant : accès donné directement, sans invitation
  const r3 = await rh('POST', '/api/group/access', { first_name: 'Jo', last_name: 'Grondin', email: 'jo@d.re', role: 'admin', company_id: companyId });
  assert.equal(r3.status, 201); assert.equal(r3.data.invited, undefined);
});

test('invitation renvoyée : l\'ancien lien reste valable, le premier utilisé ferme les autres', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const rh = mk();
  await rh('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'rh@d.re', password: 'Zt-essai-2026!' });
  const companyId = (await rh('GET', '/api/me')).data.company.id;
  const body = { first_name: 'Amanda', last_name: 'Test', email: 'amanda@d.re', role: 'admin', company_id: companyId };
  const a = await rh('POST', '/api/group/access', body);
  const b = await rh('POST', '/api/group/access', body);
  assert.equal(b.status, 201, JSON.stringify(b.data));
  assert.equal((await rh('GET', '/api/group/access')).data.pending.length, 1);
  const t1 = new URL(a.data.url).searchParams.get('invitation'), t2 = new URL(b.data.url).searchParams.get('invitation');
  const m = mk();
  assert.equal((await m('GET', `/api/invitations/${t1}`)).status, 200);
  assert.equal((await m('POST', `/api/invitations/${t1}`, { password: 'monmotdepasse1' })).status, 201);
  const again = await mk()('GET', `/api/invitations/${t2}`);
  assert.equal(again.status, 404); assert.match(again.data.error, /déjà servi/);
  const unknown = await mk()('GET', '/api/invitations/abc');
  assert.match(unknown.data.error, /incomplet ou a été annulé/);
});
