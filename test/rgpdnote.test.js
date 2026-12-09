'use strict';
process.env.ZOTRH_DATA_KEY = 'd8'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const R = require('../src/lib/rgpd');

test('note RGPD remplie : contact, paragraphes selon les options', () => {
  const t = R.noteFor({ contact: 'Service RH, rh@demo.re', geoloc: false });
  assert.ok(!t.includes('[à compléter'));
  assert.ok(t.includes('Service RH, rh@demo.re'));
  assert.ok(!t.includes('# Le badgeage'));
  assert.ok(!t.includes("# L'assistant RH"));
  assert.ok(R.noteFor({ contact: 'x', geoloc: true, assistant: true }).includes("# L'assistant RH"));
});

test('RGPD : préparer la note exige le contact, puis remplit le modèle', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-rg-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await call('POST', '/api/rgpd/preparer-note', {})).status, 400);
  await call('PUT', '/api/rgpd/reglages', { contact: 'Service RH, rh@demo.re', geoloc_raison: 'Pas de badgeuse fixe' });
  const r = (await call('POST', '/api/rgpd/preparer-note', {})).data;
  assert.equal(r.left, false);
  const body = db.prepare('SELECT body FROM doc_templates WHERE id = ?').get(r.id).body;
  assert.ok(body.includes('rh@demo.re'));
  // Deuxième appel : même modèle réutilisé
  assert.equal((await call('POST', '/api/rgpd/preparer-note', {})).data.id, r.id);
  const g = (await call('GET', '/api/rgpd')).data;
  assert.equal(g.settings.geoloc_raison, 'Pas de badgeuse fixe');
  assert.ok(g.checks.find((c) => c.key === 'contact').ok);
});
