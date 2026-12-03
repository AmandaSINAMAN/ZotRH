'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { weakPassword, mentionOk } = require('../src/lib/protection');

test('mots de passe trop faibles refusés', () => {
  assert.match(weakPassword('court'), /10 caractères/);
  assert.match(weakPassword('azertyuiop'), /trop courant/);
  assert.match(weakPassword('aaaaaaaaaaaa'), /trop courant/);
  assert.match(weakPassword('camille.dupont1', 'camille.dupont@x.re'), /adresse e-mail/);
  assert.equal(weakPassword('Mon chat aime 3 mangues'), null);
});

test('mention « Lu et approuvé » : accents, majuscules et ponctuation ignorés', () => {
  for (const ok of ['Lu et approuvé', 'lu et approuve', 'LU ET APPROUVÉ.', ' Lu, et approuvé ']) assert.equal(mentionOk(ok), true, ok);
  for (const ko of ['', 'lu', 'approuvé', 'lu et vu']) assert.equal(mentionOk(ko), false, ko);
});

test('sécurité du compte : sessions, inactivité, nouvel appareil, changement et oubli du mot de passe', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b, h = {}) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...h }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json().catch(() => null) }; }; };
  const A = mk(), B = mk();
  assert.equal((await A('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'azertyuiop' })).status, 400);
  assert.equal((await A('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' })).status, 201);
  // Deuxième appareil : connexion depuis un autre navigateur, noté dans l'historique
  assert.equal((await B('POST', '/api/login', { email: 'a@d.re', password: 'faux-mot-de-passe' })).status, 401);
  assert.equal((await B('POST', '/api/login', { email: 'a@d.re', password: 'Zt-essai-2026!' }, { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1' })).status, 200);
  let sec = (await A('GET', '/api/me/securite')).data;
  assert.equal(sec.sessions.length, 2); assert.equal(sec.sessions.filter((x) => x.current).length, 1);
  assert.ok(sec.sessions.some((x) => x.device === 'Safari sur iPhone'));
  assert.equal(sec.failures_30d, 1); assert.equal(sec.idle_minutes, 30);
  // Le premier appareil connu est celui de la connexion par mot de passe : le deuxième déclenche une alerte (e-mail si configuré)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM known_devices').get().n, 1);
  // Déconnecter les autres appareils
  assert.equal((await A('POST', '/api/me/sessions/autres')).data.closed, 1);
  assert.equal((await B('GET', '/api/me')).status, 401);
  // Inactivité : session d'administration inactive depuis 31 minutes → déconnectée
  db.prepare('UPDATE sessions SET last_seen = ?').run(new Date(Date.now() - 31 * 60000).toISOString());
  const idle = await A('GET', '/api/me');
  assert.equal(idle.status, 401); assert.equal(idle.data.code, 'idle');
  // Reconnexion ; l'activité réelle prolonge la session, les requêtes automatiques non
  await A('POST', '/api/login', { email: 'a@d.re', password: 'Zt-essai-2026!' });
  db.prepare('UPDATE sessions SET last_seen = ?').run(new Date(Date.now() - 5 * 60000).toISOString());
  const old = db.prepare('SELECT last_seen FROM sessions').get().last_seen;
  await A('GET', '/api/me');
  assert.equal(db.prepare('SELECT last_seen FROM sessions').get().last_seen, old);
  await A('GET', '/api/me', undefined, { 'X-ZotRH-Active': '1' });
  assert.ok(db.prepare('SELECT last_seen FROM sessions').get().last_seen > old);
  // Changement du mot de passe
  assert.equal((await A('PUT', '/api/me/password', { current: 'mauvais', password: 'Une autre phrase 42' })).status, 401);
  assert.equal((await A('PUT', '/api/me/password', { current: 'Zt-essai-2026!', password: 'password123' })).status, 400);
  assert.equal((await A('PUT', '/api/me/password', { current: 'Zt-essai-2026!', password: 'Une autre phrase 42' })).status, 200);
  assert.equal((await B('POST', '/api/login', { email: 'a@d.re', password: 'Une autre phrase 42' })).status, 200);
  // Mot de passe oublié : même réponse que l'adresse existe ou non ; lien à usage unique
  const r1 = (await B('POST', '/api/password/forgot', { email: 'inconnu@d.re' })).data, r2 = (await B('POST', '/api/password/forgot', { email: 'a@d.re' })).data;
  assert.equal(r1.message, r2.message);
  const tok = 'jeton-de-test-123';
  db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?,?,?)').run(crypto.createHash('sha256').update(tok).digest('hex'), 1, new Date(Date.now() + 600000).toISOString());
  assert.equal((await B('POST', '/api/password/reset', { token: tok, password: 'Encore une phrase 7' })).status, 200);
  assert.equal((await B('POST', '/api/password/reset', { token: tok, password: 'Encore une phrase 8' })).status, 400);
  assert.equal((await A('GET', '/api/me')).status, 401); // tous les appareils déconnectés
  assert.equal((await A('POST', '/api/login', { email: 'a@d.re', password: 'Encore une phrase 7' })).status, 200);
});
