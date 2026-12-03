'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('mentions légales : publiées par l\'éditrice, seuls les champs remplis apparaissent', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json().catch(() => null) }; };
  let page = await (await fetch(base + '/mentions-legales')).text();
  assert.match(page, /OVH SAS/); assert.match(page, /en cours de mise à jour/);
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await call('GET', '/api/me')).data.publisher, true);
  assert.equal((await call('PUT', '/api/editeur/mentions', { email: 'pas-un-mail' })).status, 400);
  await call('PUT', '/api/editeur/mentions', { publisher: 'Test Éditeur EI', email: 'contact@exemple.re', address: 'Domiciliation <b>1</b>' });
  page = await (await fetch(base + '/mentions-legales')).text();
  assert.match(page, /Test Éditeur EI/); assert.match(page, /contact@exemple\.re/);
  assert.doesNotMatch(page, /Téléphone :<\/strong> *</); assert.doesNotMatch(page, /<b>1<\/b>/);
  // Un autre espace (pas l'éditrice) ne peut pas modifier
  cookie = '';
  await call('POST', '/api/signup', { companyName: 'Autre', siret: '98765432100011', firstName: 'B', lastName: 'B', email: 'b@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await call('PUT', '/api/editeur/mentions', { publisher: 'X' })).status, 403);
});
