'use strict';
process.env.ZOTRH_DATA_KEY = '3'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const TOTP = require('../src/lib/totp');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('TOTP : vecteur de test RFC 6238 et tolérance', () => {
  const secret = TOTP.base32(Buffer.from('12345678901234567890'));
  assert.equal(TOTP.hotp(secret, Math.floor(59 / 30)), '287082');
  assert.equal(TOTP.hotp(secret, Math.floor(1111111109 / 30)), '081804');
  const now = 1111111109000;
  assert.ok(TOTP.verify(secret, '081804', now) != null);
  assert.equal(TOTP.verify(secret, '081804', now + 120000), null, 'code expiré');
  const step = TOTP.verify(secret, '081804', now);
  assert.equal(TOTP.verify(secret, '081804', now, step), null, 'code déjà utilisé');
});

test('double authentification : activation, connexion en deux étapes, codes de secours, obligation', async (t) => {
  let now = new Date('2026-12-01T10:00:00Z');
  const server = createApp(openDb(':memory:'), { now: () => now }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const admin = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await admin('PUT', '/api/2fa/policy', { required: true })).status, 400, "d'abord sur son propre compte");
  const setup = (await admin('POST', '/api/2fa/setup')).data;
  assert.ok(setup.qr.startsWith('data:image/png') && setup.uri.startsWith('otpauth://totp/'));
  const secret = setup.secret.replace(/\s/g, '');
  const code = () => TOTP.hotp(secret, Math.floor(now.getTime() / 30000));
  assert.equal((await admin('POST', '/api/2fa/enable', { code: '000000' })).status, 400);
  const en = await admin('POST', '/api/2fa/enable', { code: code() });
  assert.equal(en.status, 200); assert.equal(en.data.recovery_codes.length, 8);

  // Connexion : mot de passe, puis code
  const c2 = client();
  const l1 = await c2('POST', '/api/login', { email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.equal(l1.data.need_2fa, true);
  assert.equal((await c2('GET', '/api/me')).status, 401, 'pas de session avant le code');
  now = new Date(now.getTime() + 60000);
  assert.equal((await c2('POST', '/api/login/2fa', { ticket: l1.data.ticket, code: '123456' })).status, 401);
  assert.equal((await c2('POST', '/api/login/2fa', { ticket: l1.data.ticket, code: code() })).status, 200);
  assert.equal((await c2('GET', '/api/me')).data.user.totp_enabled, true);
  // Code de secours : une seule fois
  const c3 = client(), c4 = client();
  const t3 = (await c3('POST', '/api/login', { email: 'a@d.re', password: 'Zt-essai-2026!' })).data.ticket;
  const r3 = await c3('POST', '/api/login/2fa', { ticket: t3, code: en.data.recovery_codes[0] });
  assert.equal(r3.status, 200); assert.equal(r3.data.recovery_used, true);
  const t4 = (await c4('POST', '/api/login', { email: 'a@d.re', password: 'Zt-essai-2026!' })).data.ticket;
  assert.equal((await c4('POST', '/api/login/2fa', { ticket: t4, code: en.data.recovery_codes[0] })).status, 401);

  // Obligation pour les administrateurs : un 2e administrateur sans double authentification est bloqué
  assert.equal((await admin('PUT', '/api/2fa/policy', { required: true })).data.required, true);
  const emp = (await admin('POST', '/api/employees', { first_name: 'Bob', last_name: 'B', start_date: '2025-01-06' })).data;
  await admin('POST', `/api/employees/${emp.id}/account`, { email: 'b@d.re', password: 'motdepasse-b1', role: 'admin' });
  const bob = client();
  await bob('POST', '/api/login', { email: 'b@d.re', password: 'motdepasse-b1' });
  const me = (await bob('GET', '/api/me')).data;
  assert.equal(me.user.must_setup_2fa, true);
  const blocked = await bob('GET', '/api/employees');
  assert.equal(blocked.status, 403); assert.equal(blocked.data.code, 'need_2fa_setup');
  assert.equal((await admin('POST', '/api/2fa/disable', { password: 'Zt-essai-2026!' })).status, 400, 'obligatoire : impossible de la désactiver');
});
