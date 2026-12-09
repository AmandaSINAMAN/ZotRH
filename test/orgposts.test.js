'use strict';
process.env.ZOTRH_DATA_KEY = 'd8'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { expandOrg } = require('../src/lib/orgposts');

test('organigramme : une personne à deux postes, l\'équipe sous la carte de son service', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: r.headers.get('content-type')?.includes('json') ? await r.json() : null }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const mk = async (f, l, job, dep) => (await call('POST', '/api/employees', { first_name: f, last_name: l, start_date: '2024-01-08', contract_type: 'CDI', job_title: job, department: dep })).data;
  const boss = await mk('Paul', 'Exemplo', 'Gérant', 'Holding');
  const lina = await mk('Lina', 'Testa', 'Chargée RH', 'Holding');
  const c1 = await mk('Rosaline', 'Bertoliano', 'Commercial', 'Commercial');
  const c2 = await mk('Demo', 'Zorbane', 'Commercial', 'Commercial');
  await call('PUT', `/api/orgchart/${boss.id}`, { org_level: 'direction' });
  let r = await call('PUT', `/api/orgchart/${lina.id}`, { manager_id: boss.id, extra: [{ job_title: 'Responsable commercial', department: 'Commercial', org_level: 'responsable', manager_id: boss.id }, { job_title: '', department: '' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await call('PUT', `/api/orgchart/${lina.id}`, { extra: [{ job_title: 'X', manager_id: lina.id }] })).status, 400, 'pas son propre responsable');
  for (const c of [c1, c2]) await call('PUT', `/api/orgchart/${c.id}`, { manager_id: lina.id });
  const nodes = (await call('GET', '/api/orgchart')).data;
  assert.equal(nodes.filter((n) => n.id === lina.id).length, 1, 'une seule personne, même avec deux postes');
  const L = nodes.find((n) => n.id === lina.id);
  assert.equal(L.extra.length, 1);
  const disp = expandOrg(nodes);
  const cards = disp.filter((d) => d.id === lina.id);
  assert.equal(cards.length, 2);
  const com = cards.find((d) => d.department === 'Commercial');
  assert.equal(disp.find((d) => d.id === c1.id).parent_key, com.key, 'commerciaux sous la carte « Commercial »');
  assert.equal(cards.find((d) => d.department === 'Holding').parent_key, String(boss.id));
  // Service « Commercial + Holding » encore sur le poste principal : l'équipe va sur la carte qui correspond le mieux
  const d2 = expandOrg([{ id: 1, department: 'Commercial + Holding', extra: [{ department: 'Formation' }] }, { id: 2, department: 'Formation', manager_id: 1 }]);
  assert.equal(d2.find((d) => d.id === 2).parent_key, '1-1');
  const pdf = await fetch(base + '/api/orgchart.pdf', { headers: { Cookie: cookie } });
  assert.equal(pdf.status, 200);
  // Retirer le second poste
  await call('PUT', `/api/orgchart/${lina.id}`, { extra: [] });
  assert.equal((await call('GET', '/api/orgchart')).data.find((n) => n.id === lina.id).extra.length, 0);
});
