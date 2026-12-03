'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const A = require('../src/routes/actualites');

const RSS = `<rss><channel><item><title>Plan de recrutement 2027 : méthode</title><link>https://culture-rh.com/plan/</link>
  <pubDate>Wed, 03 Dec 2026 05:00:00 +0000</pubDate><category><![CDATA[Recrutement]]></category>
  <description><![CDATA[<p>Les étapes clés.</p>]]></description><enclosure url="https://culture-rh.com/img/plan.webp" type="image/webp" /></item></channel></rss>`;

test('actualités : vignette et rubrique des articles, image servie par ZotRH', async (t) => {
  const it = A.parseFeed(RSS, 'Culture RH')[0];
  assert.equal(it.image, 'https://culture-rh.com/img/plan.webp'); assert.equal(it.category, 'Recrutement'); assert.equal(it.summary, 'Les étapes clés.');
  let imgCalls = 0;
  const fetchImpl = async (url) => {
    if (url === 'https://culture-rh.com/feed/') return { ok: true, text: async () => RSS };
    if (url === 'https://culture-rh.com/img/plan.webp') { imgCalls++; return { ok: true, headers: { get: () => 'image/webp' }, arrayBuffer: async () => new Uint8Array([82, 73, 70, 70]).buffer }; }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  const server = createApp(openDb(':memory:'), { fetchImpl }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const act = await (await call('GET', '/api/actualites')).json();
  const x = act.items.find((i) => i.source === 'Culture RH');
  assert.ok(x, JSON.stringify(act.errors)); assert.equal(x.category, 'Recrutement'); assert.ok(x.themes.includes('contrats'));
  assert.ok(act.sources.includes('Culture RH'));
  const img = await call('GET', `/api/actualites/image?u=${encodeURIComponent(x.image)}`);
  assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/webp');
  await call('GET', `/api/actualites/image?u=${encodeURIComponent(x.image)}`);
  assert.equal(imgCalls, 1, 'image gardée en cache');
  // Une adresse qui ne vient pas d'un flux est refusée (pas de relais vers n'importe quel site)
  assert.equal((await call('GET', `/api/actualites/image?u=${encodeURIComponent('http://127.0.0.1/secret')}`)).status, 400);
});
