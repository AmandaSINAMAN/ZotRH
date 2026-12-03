'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const H = require('../src/lib/horaires');

test('lecture des horaires : repos en demi-journée, jour de formation, variantes', () => {
  const a = H.parseSchedule('8h00 - 12h00 / 13h00 - 17h00\nRepos mardi après-midi', 'Vendredi');
  assert.equal(a.slots.filter((s) => s.weekday === 2).length, 1);
  assert.equal(a.slots.filter((s) => s.weekday === 5 && s.label === 'Formation').length, 2);
  const b = H.parseSchedule('8h00 -12h00 / 13h00 - 17h00\nRepos mercredi matin', '-');
  assert.deepEqual(b.slots.filter((s) => s.weekday === 3).map((s) => s.start_time), ['13:00']);
  const c = H.parseSchedule('7h- 12h00 / 12h30 - 15h30 / Repos vendredi après-midi', '');
  assert.deepEqual(c.slots.filter((s) => s.weekday === 5).map((s) => `${s.start_time}-${s.end_time}`), ['07:00-12:00']);
  const d = H.parseSchedule('8h30 - 12h00 / 12h30 à 16h00', 'Lundi');
  assert.equal(d.slots.length, 10);
  const e = H.parseSchedule('7h00 - 12h30 / 13h00 - 15h00\nvendredi 7h00 - 11h00\nRepos vendredi après-midi alterné', '');
  assert.deepEqual(e.slots.filter((s) => s.weekday === 5).map((s) => s.end_time), ['11:00']);
  assert.ok(e.notes.some((n) => /alterné/.test(n)));
});

test('semaine type : saisie par l\'administrateur, proposée par un salarié puis validée, import d\'un tableau', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const rh = mk();
  await rh('POST', '/api/signup', { companyName: 'CFA Test', siret: '12345678900011', firstName: 'Zoé', lastName: 'Admin', email: 'rh@t.re', password: 'Zt-essai-2026!' });
  const emp = (await rh('POST', '/api/employees', { first_name: 'Paul', last_name: 'Testeur', job_title: 'Commercial', contract_type: 'CDI', start_date: '2026-01-01', weekly_hours: 35, gross_monthly: 2000 })).data;
  const inv = (await rh('POST', `/api/employees/${emp.id}/invite`, { email: 'paul@t.re', role: 'employee' })).data;
  const sal = mk();
  await sal('POST', `/api/invitations/${new URL(inv.url).searchParams.get('invitation')}`, { password: 'monmotdepasse1' });
  const slots = [1, 2, 3, 4, 5].flatMap((wd) => [{ weekday: wd, start_time: '08:00', end_time: '12:00' }, { weekday: wd, start_time: '13:00', end_time: '16:00' }]);
  // Le salarié propose : rien n'est appliqué avant validation
  const p = await sal('PUT', '/api/me/planning-template', { slots });
  assert.equal(p.status, 201); assert.equal(p.data.applied, false);
  assert.ok((await sal('GET', '/api/me/planning-template')).data.pending);
  const reqs = (await rh('GET', '/api/planning/requests')).data;
  assert.equal(reqs.length, 1);
  const ok = await rh('POST', `/api/planning/requests/${reqs[0].id}/approve`);
  assert.equal(ok.status, 200); assert.ok(ok.data.generated > 0);
  const mine = (await sal('GET', '/api/me/planning-template')).data;
  assert.equal(mine.slots.length, 10); assert.equal(mine.pending, null); assert.equal(mine.can_edit, false);
  // Import d'un tableau collé depuis Excel (noms fictifs)
  const text = 'Équipe\tNom & Prénom\tTéléphone\tAdresse mail\tHoraires\tFormation\nCommercial\tPaul TESTEUR\t0692 00 00 01\tpaul.pro@t.re\t"7h30 - 11h30 / 12h30 - 15h30\nRepos mercredi après-midi"\tLundi\nCommercial\tInconnu PERSONNE\t0692 00 00 02\tx@t.re\t8h00 - 12h00\t-';
  const prev = (await rh('POST', '/api/planning/import-text', { text })).data;
  assert.equal(prev.rows.length, 2); assert.equal(prev.rows[0].status, 'ok'); assert.equal(prev.rows[1].status, 'introuvable'); assert.equal(prev.applied, 0);
  const app = (await rh('POST', '/api/planning/import-text', { text, apply: true, contacts: true })).data;
  assert.equal(app.applied, 1); assert.equal(app.contacts, 1);
  const after = (await sal('GET', '/api/me/planning-template')).data.slots;
  assert.equal(after.filter((s) => s.weekday === 3).length, 1);
  assert.ok(after.some((s) => s.weekday === 1 && s.label === 'Formation'));
  // Un salarié ne peut pas importer
  assert.equal((await sal('POST', '/api/planning/import-text', { text })).status, 403);
});
