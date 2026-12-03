'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const E = require('../src/lib/equipement');

test('fiches en double fusionnées ; coordonnées « OK » nettoyées ; tableau du matériel', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'Léa', lastName: 'Hoarau', email: 'rh@d.re', password: 'Zt-essai-2026!', profile: 'rh' });
  const me = (await call('GET', '/api/me')).data;
  const dup = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'HOARAU', start_date: '2024-01-08', job_title: 'Chargée RH' })).data;
  const groups = (await call('GET', '/api/employees/doublons')).data;
  assert.equal(groups.length, 1); assert.equal(groups[0].length, 2);
  // On garde la fiche reprise du tableau ; le compte administrateur y est rattaché
  const placeholder = groups[0].find((e) => e.id !== dup.id);
  await call('POST', `/api/suivi/${placeholder.id}/records`, { kind: 'note', category: 'suivi', title: 'Note sur la fiche retirée' });
  assert.equal((await call('POST', '/api/employees/fusion', { keep_id: dup.id, drop_id: placeholder.id })).status, 200);
  assert.equal((await call('GET', '/api/employees/doublons')).data.length, 0);
  assert.equal(db.prepare('SELECT employee_id FROM users WHERE id = ?').get(me.user.id).employee_id, dup.id);
  assert.ok((await call('GET', `/api/suivi/${dup.id}`)).data.records.some((r) => r.title === 'Note sur la fiche retirée'));
  // Doublon avec un prénom composé, et suppression d'une fiche vide (refusée si elle porte des données)
  const a1 = (await call('POST', '/api/employees', { first_name: 'Inès Marie', last_name: 'Grondin', start_date: '2024-01-08' })).data;
  const a2 = (await call('POST', '/api/employees', { first_name: 'Inès', last_name: 'GRONDIN', start_date: '2024-01-08' })).data;
  assert.ok((await call('GET', '/api/employees/doublons')).data.some((g) => g.some((x) => x.id === a1.id) && g.some((x) => x.id === a2.id)));
  assert.equal((await call('DELETE', `/api/employees/${a2.id}/fiche`)).status, 200);
  assert.equal((await call('DELETE', `/api/employees/${dup.id}/fiche`)).status, 400, 'fiche reliée à un compte : fusion seulement');
  // Coordonnées : « OK » refusé, numéro accepté
  assert.equal((await call('POST', '/api/employees/coordonnees', { rows: [{ id: dup.id, phone_pro: 'OK' }] })).status, 400);
  assert.equal((await call('POST', '/api/employees/coordonnees', { rows: [{ id: dup.id, phone_pro: '0262 12 34 56', email_pro: 'lea@cfa.re' }] })).data.updated, 1);
  // Matériel repris du tableau : oui / non / demandé, n° de série
  await call('POST', `/api/suivi/${dup.id}/records`, { kind: 'equipment', category: 'ordinateur', title: 'Ordinateur : OK - S4N0CX00V25714D', status: 'remis' });
  await call('POST', `/api/suivi/${dup.id}/records`, { kind: 'equipment', category: 'autre', title: 'Badge portail\nClef\nVeut souris / Tapis de bureau', status: 'remis' });
  let g = (await call('GET', '/api/materiel-tableau')).data.rows.find((r) => r.id === dup.id).items;
  assert.equal(g.ordinateur.state, 'oui'); assert.equal(g.ordinateur.ref, 'S4N0CX00V25714D');
  assert.equal(g.badge.state, 'oui'); assert.equal(g.souris.state, 'demande'); assert.equal(g.telephone.state, 'non');
  assert.equal((await call('PUT', '/api/materiel-tableau', { employee_id: dup.id, item: 'souris', state: 'oui' })).status, 200);
  g = (await call('GET', '/api/materiel-tableau')).data.rows.find((r) => r.id === dup.id).items;
  assert.equal(g.souris.state, 'oui');
  // Tableau complet du Suivi RH et export Excel
  const full = (await call('GET', '/api/suivi/tableau')).data;
  assert.equal(full.find((r) => r.id === dup.id).ordinateur.ref, 'S4N0CX00V25714D'); assert.match(full.find((r) => r.id === dup.id).contact, /0262/);
  const x = await fetch(`${base}/api/suivi/tableau.xlsx`, { headers: { Cookie: cookie } }); assert.equal(x.status, 200);
  assert.deepEqual(Object.keys(E.otherCell('à tout')).length, 6);
  // Fiche récapitulative du matériel envoyée à signer : la signature confirme tous les objets
  const f = (await call('POST', `/api/materiel/fiche/${dup.id}/envoyer`)).data;
  assert.ok(f.document_id && f.items >= 3, JSON.stringify(f));
  // Note RH mise à jour : l'ancienne version reste dans l'historique
  const note = (await call('POST', `/api/suivi/${dup.id}/records`, { kind: 'note', category: 'suivi', title: 'Suivi', details: 'Ancien texte' })).data;
  await call('PUT', `/api/suivi/records/${note.id}`, { details: 'Texte à jour' });
  const h = (await call('GET', `/api/suivi/records/${note.id}/historique`)).data;
  assert.equal(h.length, 1); assert.equal(h[0].details, 'Ancien texte');
  assert.equal((await call('GET', `/api/suivi/${dup.id}`)).data.records.find((r) => r.id === note.id).versions, 1);
  // Niveau d'organigramme déduit de l'intitulé quand il n'est pas choisi
  const { levelFromTitle } = require('../src/lib/orgread');
  assert.equal(levelFromTitle('Référente commerciale Ouest'), 'referent'); assert.equal(levelFromTitle('Assistante de direction'), 'salarie');
});
