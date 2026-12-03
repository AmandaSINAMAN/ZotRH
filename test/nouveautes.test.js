'use strict';
process.env.ZOTRH_DATA_KEY = '6'.repeat(64);
process.env.ZOTRH_VAULT = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'zotrh-nouv-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

function setup(t) {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (m, u, b, raw) => {
      const headers = { Cookie: cookie };
      if (!raw) headers['Content-Type'] = 'application/json';
      const r = await fetch(base + u, { method: m, headers, body: raw || (b === undefined ? undefined : JSON.stringify(b)) });
      const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      return r;
    };
  };
  return client;
}

test('modèle de bulletin : choix, couleur, options et aperçu fictif', async (t) => {
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  let r = await (await a('GET', '/api/paie/bulletin-style')).json();
  assert.equal(r.style.model, 'classique');
  assert.ok(r.models.moderne && r.models.compact && r.models.sobre);
  assert.equal((await a('PUT', '/api/paie/bulletin-style', { model: 'inconnu' })).status, 400);
  assert.equal((await a('PUT', '/api/paie/bulletin-style', { color: 'red' })).status, 400);
  r = await (await a('PUT', '/api/paie/bulletin-style', { model: 'moderne', color: '#1f5f8b', show_cost: false })).json();
  assert.equal(r.style.model, 'moderne'); assert.equal(r.style.show_cost, false); assert.equal(r.style.show_leave, true);
  for (const m of ['classique', 'moderne', 'sobre', 'compact']) {
    const p = await a('GET', `/api/paie/bulletin-apercu?model=${m}&color=%232b7a4b&show_engine=0`);
    assert.equal(p.status, 200);
    assert.equal(Buffer.from(await p.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  }
});

test('modèles d\'entretien de l\'entreprise : dépôt, visibilité salariés, formats refusés', async (t) => {
  const client = setup(t); const a = client(), s = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const e = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  await a('POST', `/api/employees/${e.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!', role: 'employee' });
  const pdf = Buffer.from('%PDF-1.4\n% modèle fictif\n%%EOF\n');
  assert.equal((await a('POST', '/api/entretiens/modeles?name=x.exe', null, Buffer.from('MZ....'))).status, 400);
  assert.equal((await a('POST', '/api/entretiens/modeles?name=faux.pdf', null, Buffer.from('pas un pdf'))).status, 400);
  let r = await a('POST', '/api/entretiens/modeles?name=Entretien%20annuel.pdf&shared=1', null, pdf);
  assert.equal(r.status, 201);
  const pub = await r.json(); assert.equal(pub.title, 'Entretien annuel');
  r = await a('POST', '/api/entretiens/modeles?name=grille.pdf&title=Grille%20manager&shared=0', null, pdf);
  const priv = await r.json();
  assert.equal((await (await a('GET', '/api/entretiens/modeles')).json()).length, 2);
  await s('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  const seen = await (await s('GET', '/api/entretiens/modeles')).json();
  assert.deepEqual(seen.map((x) => x.id), [pub.id], 'le salarié ne voit que les modèles partagés');
  assert.equal((await s('GET', `/api/entretiens/modeles/${priv.id}/file`)).status, 404);
  const f = await s('GET', `/api/entretiens/modeles/${pub.id}/file`);
  assert.equal(f.status, 200); assert.ok(Buffer.from(await f.arrayBuffer()).equals(pdf));
  assert.equal((await s('POST', '/api/entretiens/modeles?name=a.pdf', null, pdf)).status, 403);
  await a('PUT', `/api/entretiens/modeles/${priv.id}`, { shared: true });
  assert.equal((await (await s('GET', '/api/entretiens/modeles')).json()).length, 2);
  assert.equal((await a('DELETE', `/api/entretiens/modeles/${priv.id}`)).status, 200);
  assert.equal((await (await a('GET', '/api/entretiens/modeles')).json()).length, 1);
});

test('gérant qui gère aussi : vue groupe et droits d\'administrateur', async (t) => {
  const client = setup(t); const a = client(), g = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const me = await (await a('GET', '/api/me')).json();
  const r = await a('POST', '/api/group/access', { email: 'gerant@d.re', password: 'motdepasse-g', role: 'gerant_admin', company_id: me.company.id });
  assert.equal(r.status, 201, await r.clone().text());
  await g('POST', '/api/login', { email: 'gerant@d.re', password: 'motdepasse-g' });
  const gm = await (await g('GET', '/api/me')).json();
  assert.equal(gm.user.role, 'admin');
  assert.equal((await g('GET', '/api/employees')).status, 200, 'il gère les salariés');
  assert.equal((await g('GET', '/api/group/overview')).status, 200, 'il garde la vue de pilotage');
});
