'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('inscription avec profil, invitation du salarié, premiers pas', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Lorenzo', lastName: 'Gérant', email: 'g@d.re', password: 'motdepasse123', profile: 'gerant' });
  const me = (await admin('GET', '/api/me')).data;
  assert.equal(me.user.role, 'admin');
  assert.equal(me.employee.job_title, 'Gérant(e)');
  let o = (await admin('GET', '/api/onboarding')).data;
  assert.equal(o.steps.find((s) => s.key === 'acces').done, false);

  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  assert.equal((await admin('POST', `/api/employees/${L.id}/invite`, { email: 'pas-un-email' })).status, 400);
  const inv = (await admin('POST', `/api/employees/${L.id}/invite`, { email: 'Lea@D.re' })).data;
  const tok = new URL(inv.url).searchParams.get('invitation');
  assert.ok(tok && inv.expires_days === 7);
  assert.ok(!db.prepare('SELECT token_hash FROM invitations').get().token_hash.includes(tok), 'seule l\'empreinte du lien est conservée');
  assert.deepEqual((await lea('GET', `/api/invitations/${tok}`)).data, { first_name: 'Léa', last_name: 'Hoarau', company: 'Démo', email: 'lea@d.re' });
  assert.equal((await lea('POST', `/api/invitations/${tok}`, { password: 'court' })).status, 400);
  assert.equal((await lea('POST', `/api/invitations/${tok}`, { password: 'mon-mot-de-passe' })).status, 201);
  const meL = (await lea('GET', '/api/me')).data;
  assert.equal(meL.user.role, 'employee');
  assert.equal(meL.employee.id, L.id);
  assert.equal((await lea('GET', `/api/invitations/${tok}`)).status, 404, 'lien à usage unique');
  assert.equal((await admin('POST', `/api/employees/${L.id}/invite`, { email: 'autre@d.re' })).status, 400, 'accès déjà créé');
  o = (await admin('GET', '/api/onboarding')).data;
  assert.equal(o.steps.find((s) => s.key === 'acces').done, true);
  assert.equal((await lea('GET', '/api/onboarding')).status, 403);
  // Lien expiré
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06' })).data;
  const inv2 = (await admin('POST', `/api/employees/${K.id}/invite`, { email: 'k@d.re' })).data;
  db.prepare("UPDATE invitations SET expires_at = '2000-01-01T00:00:00Z' WHERE employee_id = ?").run(K.id);
  assert.equal((await client()('GET', `/api/invitations/${new URL(inv2.url).searchParams.get('invitation')}`)).status, 404);
});
