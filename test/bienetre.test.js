'use strict';
process.env.ZOTRH_DATA_KEY = 'b5'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { isoWeek } = require('../src/routes/bienetre');

test('bien-être : réponse anonyme, une par semaine, résultats à partir de 5 réponses', async (t) => {
  assert.equal(isoWeek('2026-12-03'), '2026-W49');
  assert.equal(isoWeek('2027-01-01'), '2026-W53');
  let now = new Date('2026-12-03T08:00:00+04:00');
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => now }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const admin = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });

  let r = await admin('GET', '/api/bienetre');
  assert.equal(r.data.voted, false); assert.equal(r.data.team.counts, null);
  assert.equal((await admin('POST', '/api/bienetre', { mood: 'joyeux' })).status, 400);
  r = await admin('POST', '/api/bienetre', { mood: 'fatigue' });
  assert.equal(r.status, 200);
  assert.equal(r.data.team.total, 1); assert.equal(r.data.team.counts, null, 'pas de détail sous 5 réponses');
  assert.equal((await admin('POST', '/api/bienetre', { mood: 'top' })).status, 409, 'une seule réponse par semaine');
  assert.equal((await admin('GET', '/api/bienetre')).data.voted, true);

  // Aucune réponse individuelle stockée : seulement des totaux, sans identifiant de personne ni horodatage
  const cols = db.prepare('PRAGMA table_info(wellbeing_counts)').all().map((c) => c.name);
  assert.deepEqual(cols.sort(), ['company_id', 'mood', 'n', 'week']);
  const voters = db.prepare('SELECT voter FROM wellbeing_voters').all();
  assert.equal(voters.length, 1); assert.match(voters[0].voter, /^[0-9a-f]{64}$/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'bienetre%'").get().n, 0, 'rien dans le journal');

  // 4 autres salariés répondent : la météo s'affiche
  for (let i = 0; i < 4; i++) db.prepare("INSERT INTO users (company_id, email, password_hash, role) VALUES (1, ?, 'x', 'employee')").run(`s${i}@d.re`);
  const ids = db.prepare("SELECT id FROM users WHERE role = 'employee'").all().map((u) => u.id);
  const S = require('../src/lib/secret');
  for (const [i, id] of ids.entries()) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(S.hashPassword('Zt-essai-2026!'), id);
    const c = client();
    assert.equal((await c('POST', '/api/login', { email: `s${i}@d.re`, password: 'Zt-essai-2026!' })).status, 200);
    assert.equal((await c('POST', '/api/bienetre', { mood: ['top', 'bien', 'bien', 'moyen'][i] })).status, 200);
  }
  r = await admin('GET', '/api/bienetre');
  assert.deepEqual(r.data.team.counts, { top: 1, bien: 2, moyen: 1, fatigue: 1, pasbien: 0 });
  assert.equal(r.data.team.total, 5);

  // Référent : réservé à l'administrateur, visible par tous
  const s0 = client(); await s0('POST', '/api/login', { email: 's0@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await s0('PUT', '/api/bienetre/referent', { name: 'X' })).status, 403);
  assert.equal((await s0('GET', '/api/bienetre/historique')).status, 403);
  await admin('PUT', '/api/bienetre/referent', { name: 'Dr Exemple', role: 'Médecin du travail', phone: '0262 00 00 00' });
  assert.equal((await s0('GET', '/api/bienetre')).data.referent.name, 'Dr Exemple');
  const h = (await admin('GET', '/api/bienetre/historique')).data;
  assert.equal(h.weeks.length, 12); assert.equal(h.weeks[11].total, 5);

  // Semaine suivante : on peut répondre à nouveau
  now = new Date('2026-12-08T08:00:00+04:00');
  assert.equal((await s0('POST', '/api/bienetre', { mood: 'bien' })).status, 200);
  r = await s0('GET', '/api/bienetre');
  assert.equal(r.data.team.total, 1); assert.equal(r.data.last_week.total, 5);
});
