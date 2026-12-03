'use strict';
const os = require('node:os'), fs = require('node:fs'), path = require('node:path');
process.env.ZOTRH_DATA_KEY = 'd'.repeat(64);
process.env.ZOTRH_VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-team-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function setup(t) {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b, type = 'application/json') => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type, Cookie: cookie }, body: b === undefined ? undefined : (type === 'application/json' ? JSON.stringify(b) : b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  }; };
  const admin = mk();
  await admin('POST', '/api/signup', { companyName: 'T', firstName: 'Ada', lastName: 'RH', email: 'rh@t.re', password: 'Zt-essai-2026!' });
  const nord = (await admin('POST', '/api/sites', { name: 'Nord', lat: -20.9, lng: 55.5 })).data;
  const sud = (await admin('POST', '/api/sites', { name: 'Sud', lat: -21.3, lng: 55.5 })).data;
  const users = {};
  for (const [key, first, site, role] of [['lea', 'Léa', nord.id, 'employee'], ['noe', 'Noé', sud.id, 'employee'], ['max', 'Max', nord.id, 'manager']]) {
    const e = (await admin('POST', '/api/employees', { first_name: first, last_name: 'Test', start_date: '2026-01-05', site_id: site })).data;
    await admin('POST', `/api/employees/${e.id}/account`, { email: `${key}@t.re`, password: 'Zt-essai-2026!', role });
    const c = mk(); await c('POST', '/api/login', { email: `${key}@t.re`, password: 'Zt-essai-2026!' });
    users[key] = { c, e };
  }
  return { admin, users, nord, sud };
}

test('documents : dépôt, accusé de réception, signature avec mot de passe, preuve', async (t) => {
  t.after(() => fs.rmSync(process.env.ZOTRH_VAULT, { recursive: true, force: true }));
  const { admin, users } = await setup(t);
  const d = await PDFDocument.create(); d.addPage();
  const pdf = Buffer.from(await d.save());
  const { lea, noe } = users;

  let r = await admin('POST', `/api/documents/upload?employee_id=${lea.e.id}&kind=contrat&title=Contrat%20CDI&action=sign`, pdf, 'application/pdf');
  assert.equal(r.status, 201);
  r = await admin('POST', '/api/documents/upload?employee_id=all&kind=reglement&title=R%C3%A8glement%20int%C3%A9rieur&action=ack', pdf, 'application/pdf');
  assert.equal(r.data.created, 4, 'un exemplaire par salarié actif');
  r = await lea.c('POST', '/api/documents/upload?employee_id=all&kind=autre', pdf, 'application/pdf');
  assert.equal(r.status, 403);

  const docs = (await lea.c('GET', '/api/documents')).data;
  const contrat = docs.find((x) => x.kind === 'contrat');
  const reglement = docs.find((x) => x.kind === 'reglement');
  assert.equal(docs.length, 2);

  r = await lea.c('POST', `/api/documents/${contrat.id}/action`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' });
  assert.equal(r.status, 400, 'il faut ouvrir le document avant de signer');
  await lea.c('GET', `/api/documents/${contrat.id}/file`);
  r = await lea.c('POST', `/api/documents/${contrat.id}/action`, { password: 'mauvais', consent: true, mention: 'Lu et approuvé' });
  assert.equal(r.status, 401);
  r = await lea.c('POST', `/api/documents/${contrat.id}/action`, { password: 'Zt-essai-2026!', consent: true, mention: 'ok' });
  assert.equal(r.status, 400, 'mention « Lu et approuvé » obligatoire');
  r = await lea.c('POST', `/api/documents/${contrat.id}/action`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' });
  assert.equal(r.status, 200);
  assert.equal(r.data.proof.type, 'Signature électronique simple');
  assert.equal(r.data.proof.mention, 'Lu et approuvé'); assert.match(r.data.proof.mention_date, /^\d{2}\/\d{2}\/\d{4}$/);
  assert.equal(r.data.proof.document_sha256, contrat.sha256);
  r = await noe.c('POST', `/api/documents/${contrat.id}/action`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' });
  assert.equal(r.status, 404, 'personne ne signe à la place du salarié');

  await lea.c('GET', `/api/documents/${reglement.id}/file`);
  r = await lea.c('POST', `/api/documents/${reglement.id}/action`, {});
  assert.equal(r.data.proof.type, 'Accusé de réception');

  r = await admin('GET', `/api/documents/${contrat.id}/proof`);
  assert.equal(r.data.employee, 'Léa Test');
  r = await admin('DELETE', `/api/documents/${contrat.id}`);
  assert.equal(r.status, 400, 'un document signé ne peut pas être retiré');
});

test('espace Équipe : publication par site, lecture, accusé, commentaires', async (t) => {
  const { admin, users, sud } = await setup(t);
  const { lea, noe, max } = users;
  let r = await lea.c('POST', '/api/posts', { kind: 'info', title: 'x', body: 'y' });
  assert.equal(r.data.status, 'pending', 'annonce d\'un salarié : validée par un responsable avant publication');
  assert.equal((await lea.c('DELETE', `/api/posts/${r.data.id}`)).status, 200, 'son auteur peut la retirer');
  r = await max.c('POST', '/api/posts', { kind: 'resultats', title: 'Résultats de novembre', body: '42 contrats signés', ack_required: true });
  assert.equal(r.status, 201);
  const pAll = r.data.id;
  r = await admin('POST', '/api/posts', { kind: 'reunion', title: 'Réunion Sud', body: 'Mercredi 9 h', site_id: sud.id, event_at: '2026-12-16T09:00' });
  const pSud = r.data.id;

  assert.deepEqual((await lea.c('GET', '/api/posts')).data.map((p) => p.id), [pAll], 'Léa (Nord) ne voit pas la réunion du Sud');
  assert.equal((await noe.c('GET', '/api/posts')).data.length, 2);
  r = await lea.c('GET', `/api/posts/${pSud}/comments`);
  assert.equal(r.status, 404);

  await lea.c('POST', `/api/posts/${pAll}/read`);
  r = await lea.c('POST', `/api/posts/${pAll}/ack`);
  assert.ok(r.data.acked_at);
  r = await lea.c('POST', `/api/posts/${pSud}/ack`);
  assert.equal(r.status, 404);

  const stats = (await admin('GET', '/api/posts')).data.find((p) => p.id === pAll);
  assert.equal(stats.audience, 4);
  assert.equal(stats.read_count, 3, 'Léa, Noé et la RH ont affiché la publication');
  assert.equal(stats.ack_count, 1);
  r = await admin('GET', `/api/posts/${pAll}/reads`);
  assert.equal(r.data.filter((u) => u.acked_at).length, 1);
  assert.equal((await lea.c('GET', `/api/posts/${pAll}/reads`)).status, 403);

  await noe.c('POST', `/api/posts/${pAll}/comments`, { body: 'Bravo à toute l’équipe !' });
  const comments = (await lea.c('GET', `/api/posts/${pAll}/comments`)).data;
  assert.equal(comments.length, 1);
  r = await lea.c('DELETE', `/api/posts/${pAll}/comments/${comments[0].id}`);
  assert.equal(r.status, 403, "on ne supprime pas le commentaire d'un autre");
  r = await admin('DELETE', `/api/posts/${pAll}/comments/${comments[0].id}`);
  assert.equal(r.status, 200, "l'administrateur peut modérer");
});
