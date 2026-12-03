'use strict';
process.env.ZOTRH_DATA_KEY = 'f6'.repeat(32);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('relance de signature et règles de rattachement de l\'organigramme', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-ref-'));
  process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const url = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(url + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const s1 = (await call('POST', '/api/sites', { name: 'Nord', lat: -20.9, lng: 55.4 })).data, s2 = (await call('POST', '/api/sites', { name: 'Sud', lat: -21.3, lng: 55.5 })).data;
  const mk = async (first_name, last_name, extra) => (await call('POST', '/api/employees', { first_name, last_name, start_date: '2024-01-08', ...extra })).data;
  const dir = await mk('Diane', 'Direction', {}), rN = await mk('Rémi', 'Resp', { department: 'Pédagogie', site_id: s1.id });
  const ref = await mk('Rita', 'Ref', { department: 'Pédagogie', site_id: s2.id }), a = await mk('Alan', 'Nord', { department: 'Pédagogie', site_id: s1.id });
  const b = await mk('Béa', 'Sud', { department: 'Pédagogie', site_id: s2.id }), c = await mk('Cléo', 'Compta', { department: 'Comptabilité', site_id: s1.id });
  for (const [e, lvl] of [[dir, 'direction'], [rN, 'responsable'], [ref, 'referent']]) await call('PUT', `/api/orgchart/${e.id}`, { org_level: lvl });

  // Aperçu, puis application
  let r = (await call('POST', '/api/orgchart/auto', {})).data;
  const to = Object.fromEntries(r.changes.map((x) => [x.id, x.manager_id]));
  assert.equal(to[rN.id], dir.id, 'responsable → direction');
  assert.equal(to[ref.id], rN.id, 'référent → responsable du service');
  assert.equal(to[a.id], rN.id, 'salarié sans référent sur son site → responsable');
  assert.equal(to[b.id], ref.id, 'salarié → référent de son service sur son site');
  assert.equal(to[c.id], dir.id, 'service sans responsable → direction');
  assert.equal(r.applied, false);
  assert.equal((await call('GET', '/api/orgchart')).data.find((n) => n.id === b.id).manager_id, null, 'rien de changé avant application');
  r = (await call('POST', '/api/orgchart/auto', { apply: true })).data;
  assert.equal((await call('GET', '/api/orgchart')).data.find((n) => n.id === b.id).manager_id, ref.id);
  assert.equal((await call('POST', '/api/orgchart/auto', {})).data.changes.length, 0, 'déjà conforme');
  assert.ok((await call('GET', '/api/orgchart-layout')).data.sites.every((x) => 'siret' in x));

  // Relance d'un document à signer : une fois par jour
  const { PDFDocument } = require('pdf-lib');
  const d = await PDFDocument.create(); d.addPage();
  const up = await call('POST', `/api/documents/upload?employee_id=${a.id}&kind=autre&title=Charte&action=sign`, Buffer.from(await d.save()), 'application/pdf');
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const doc = (await call('GET', '/api/documents?scope=all')).data.find((x) => x.title === 'Charte');
  assert.equal((await call('POST', `/api/documents/${doc.id}/remind`)).status, 200);
  assert.match((await call('POST', `/api/documents/${doc.id}/remind`)).data.error, /24 heures/);
  assert.ok((await call('GET', '/api/documents?scope=all')).data.find((x) => x.id === doc.id).reminded_at);
});
