'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.ZOTRH_VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-aff-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('affichage : liste selon l\'effectif, documents, prise de connaissance, panneau PDF', async (t) => {
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-01T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, type) => {
    const raw = Buffer.isBuffer(b);
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : raw ? b : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await admin('PUT', '/api/company', { apply_ccn: '1516' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });

  let a = (await admin('GET', '/api/affichage')).data;
  assert.equal(a.headcount, 2);
  const it = (k) => a.items.find((x) => x.key === k);
  assert.equal(it('inspection').status, 'manquant');
  assert.equal(it('secours').status, 'ok', 'numéros d\'urgence préremplis');
  assert.match(it('convention').values.intitule, /IDCC 1516/);
  assert.equal(it('reglement').status, 'non_concerne', 'règlement intérieur obligatoire à partir de 50 salariés');
  assert.equal(it('referent').status, 'non_concerne');
  const missing = a.missing;

  assert.equal((await lea('PUT', '/api/affichage/info', { inspection: { nom: 'X' } })).status, 403);
  await admin('PUT', '/api/affichage/info', { inspection: { nom: 'M. Fictif', adresse: '112 rue de la Démo, Saint-Denis', telephone: '0262 00 00 02' }, inconnu: { a: 1 } });
  a = (await admin('GET', '/api/affichage')).data;
  assert.equal(it('inspection').status, 'ok');
  assert.equal(a.missing, missing - 1);

  const doc = await PDFDocument.create(); doc.addPage();
  const pdf = Buffer.from(await doc.save());
  assert.equal((await lea('POST', '/api/affichage/files?title=X', pdf, 'application/pdf')).status, 403);
  assert.equal((await admin('POST', '/api/affichage/files?title=DUERP', Buffer.from('nope'), 'application/pdf')).status, 400);
  const duerp = (await admin('POST', '/api/affichage/files?title=Document%20unique%202026&item=duerp&ack=1', pdf, 'application/pdf')).data;
  const charte = (await admin('POST', '/api/affichage/files?title=Charte%20informatique&ack=1', pdf, 'application/pdf')).data;

  // Salarié : seuls les éléments renseignés, documents à lire et à confirmer
  let l = (await lea('GET', '/api/affichage')).data;
  assert.ok(l.items.every((x) => (x.kind === 'info' ? Object.values(x.values).some(Boolean) : x.docs.length)), 'rien de vide côté salarié');
  assert.ok(!l.items.some((x) => x.key === 'tabac'), 'document non déposé : masqué');
  assert.ok(!('missing' in l) || typeof l.missing === 'number');
  assert.equal(l.to_ack, 2);
  assert.deepEqual(l.others.map((d) => d.title), ['Charte informatique']);
  assert.equal((await lea('GET', `/api/affichage/files/${duerp.id}`)).status, 200);
  assert.equal((await lea('POST', `/api/affichage/files/${duerp.id}/ack`)).status, 200);
  l = (await lea('GET', '/api/affichage')).data;
  assert.equal(l.to_ack, 1);
  assert.ok(l.items.find((x) => x.key === 'duerp').docs[0].acked_at);
  assert.equal((await lea('GET', `/api/affichage/files/${duerp.id}/acks`)).status, 403);
  const acks = (await admin('GET', `/api/affichage/files/${duerp.id}/acks`)).data;
  assert.deepEqual(acks.map((x) => [x.name, Boolean(x.at)]), [['A B', false], ['Léa HOARAU', true]]);
  a = (await admin('GET', '/api/affichage')).data;
  assert.deepEqual([it('duerp').docs[0].ack_count, it('duerp').docs[0].ack_total], [1, 2]);

  // Remplacement : l'ancienne version est archivée
  await admin('POST', `/api/affichage/files?title=Charte%20informatique%20v2&replace=${charte.id}`, pdf, 'application/pdf');
  a = (await admin('GET', '/api/affichage')).data;
  assert.deepEqual(a.others.map((d) => d.title), ['Charte informatique v2']);
  assert.equal((await lea('GET', `/api/affichage/files/${charte.id}`)).status, 404);

  const p = await lea('GET', '/api/affichage/panneau.pdf');
  assert.equal(p.status, 200);
  const text = p.data.toString('latin1');
  assert.equal(p.data.subarray(0, 5).toString(), '%PDF-');
  assert.ok(p.data.length > 1500, text.length);
});
