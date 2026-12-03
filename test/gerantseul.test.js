'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('gérant : vue de pilotage en lecture seule, aussi pour une société seule', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const rh = mk();
  await rh('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'rh@d.re', password: 'Zt-essai-2026!' });
  await rh('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2024-01-08' });
  assert.equal((await rh('GET', '/api/group/overview')).status, 200);
  const acc = await rh('GET', '/api/group/access');
  assert.equal(acc.status, 200, JSON.stringify(acc.data));
  const r = await rh('POST', '/api/group/access', { email: 'gerant@d.re', password: 'provisoire123', role: 'gerant' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const g = mk();
  assert.equal((await g('POST', '/api/login', { email: 'gerant@d.re', password: 'provisoire123' })).status, 200);
  const me = (await g('GET', '/api/me')).data;
  assert.equal(me.group_viewer, true); assert.equal(me.user.role, 'employee');
  const ov = await g('GET', '/api/group/overview');
  assert.equal(ov.status, 200, JSON.stringify(ov.data)); assert.equal(ov.data.totals.headcount >= 1, true);
  // Aucun pouvoir de gestion : ni salariés, ni paie
  assert.equal((await g('GET', '/api/employees/1')).status >= 403, true);
  assert.equal((await g('POST', '/api/employees', { first_name: 'X', last_name: 'Y' })).status, 403);
  // Invitation par lien (sans mot de passe provisoire) : le gérant choisit son mot de passe
  const inv = await rh('POST', '/api/group/access', { email: 'direction@d.re', role: 'gerant' });
  assert.equal(inv.status, 201, JSON.stringify(inv.data)); assert.equal(inv.data.invited, true); assert.match(inv.data.preview.text, /lecture seule/);
  const tok = new URL(inv.data.url).searchParams.get('invitation');
  const g2 = mk();
  assert.equal((await g2('GET', `/api/invitations/${tok}`)).data.gerant, true);
  assert.equal((await g2('POST', `/api/invitations/${tok}`, { password: 'monmotdepasse1' })).status, 201);
  assert.equal((await g2('GET', '/api/me')).data.group_viewer, true);
  assert.equal((await g2('POST', `/api/invitations/${tok}`, { password: 'monmotdepasse1' })).status, 404, 'lien à usage unique');
  // Retrait de l'accès
  assert.equal((await rh('DELETE', '/api/group/access', { user_id: me.user.id, role: 'gerant' })).status, 200);
  assert.equal((await g('GET', '/api/me')).data.group_viewer, false);
});
