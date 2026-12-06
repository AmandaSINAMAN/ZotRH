'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

/** Faux client Anthropic : rejoue un scénario et garde les requêtes reçues. */
function mockClient(script) {
  const calls = [];
  return { calls, beta: { messages: { create: async (params) => {
    calls.push(JSON.parse(JSON.stringify(params)));
    const step = script[calls.length - 1];
    if (step instanceof Error) throw step;
    return step(params);
  } } } };
}

async function setup(t, anthropic) {
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-01T09:00:00+04:00'), anthropic }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await admin('POST', '/api/shifts', { employee_id: L.id, date: '2026-12-02', start_time: '08:00', end_time: '16:00', break_minutes: 60 });
  await admin('POST', '/api/shifts', { employee_id: K.id, date: '2026-12-02', start_time: '09:00', end_time: '17:00' });
  await admin('POST', '/api/shifts/publish', { week: '2026-12-01' });
  const lv = (await admin('POST', '/api/leaves', { employee_id: K.id, type: 'MALADIE', start_date: '2026-12-07', end_date: '2026-12-08' })).data;
  await admin('POST', `/api/leaves/${lv.id}/decide`, { status: 'approved' });
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  return { admin, lea };
}

test('assistant : désactivé sans clé', async (t) => {
  delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_AUTH_TOKEN;
  const { lea } = await setup(t, undefined);
  assert.equal((await lea('GET', '/api/chat/status')).data.enabled, false);
  const r = await lea('POST', '/api/chat', { messages: [{ role: 'user', content: 'Bonjour' }] });
  assert.equal(r.status, 503);
});

test('assistant : outils limités au salarié connecté, sans motif d\'absence', async (t) => {
  const api = mockClient([
    () => ({ stop_reason: 'tool_use', content: [
      { type: 'text', text: 'Je regarde.' },
      { type: 'tool_use', id: 't1', name: 'mon_planning', input: { semaine: '2026-12-02' } },
      { type: 'tool_use', id: 't2', name: 'qui_est_absent', input: { du: '2026-12-01', au: '2026-12-31' } },
      { type: 'tool_use', id: 't3', name: 'mon_bulletin', input: { mois: '2026-11' } },
    ] }),
    () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Mercredi tu travailles de 8 h à 16 h.' }] }),
  ]);
  const { admin, lea } = await setup(t, api);
  assert.equal((await lea('GET', '/api/chat/status')).data.enabled, true);
  const r = await lea('POST', '/api/chat', { messages: [{ role: 'user', content: 'Quand je travaille cette semaine ?' }] });
  assert.equal(r.status, 200);
  assert.equal(r.data.reply, 'Mercredi tu travailles de 8 h à 16 h.');
  assert.deepEqual(r.data.tools, ['mon_planning', 'qui_est_absent', 'mon_bulletin']);
  const [first, second] = api.calls;
  assert.equal(first.model, 'claude-sonnet-5-5');
  assert.equal(first.fallbacks, 'default');
  assert.deepEqual(first.output_config, { effort: 'low' });
  assert.match(first.system[1].text, /Léa/);
  const results = second.messages.at(-1).content;
  const planning = JSON.parse(results[0].content);
  assert.equal(planning.creneaux.length, 1, 'uniquement le planning de Léa');
  assert.equal(planning.creneaux[0].debut, '08:00');
  const absents = JSON.parse(results[1].content);
  assert.deepEqual(absents.absents.map((a) => a.nom), ['Kévin Payet']);
  assert.ok(!results[1].content.includes('MALADIE'), 'motif jamais transmis');
  assert.ok(!first.tools.some((x) => x.name === 'chiffres_entreprise'), 'chiffres réservés à l\'administrateur et au gérant');
  assert.equal(results[2].is_error, true, 'pas de bulletin validé');
});

test('assistant : validation des messages, refus et erreurs API', async (t) => {
  const err = Object.assign(new Error('surcharge'), { status: 529 });
  const api = mockClient([
    () => ({ stop_reason: 'refusal', content: [] }),
    err,
  ]);
  const { lea } = await setup(t, api);
  assert.equal((await lea('POST', '/api/chat', { messages: [] })).status, 400);
  assert.equal((await lea('POST', '/api/chat', { messages: [{ role: 'assistant', content: 'x' }] })).status, 400);
  assert.equal((await lea('POST', '/api/chat', { messages: [{ role: 'user', content: [{ type: 'tool_result' }] }] })).status, 400);
  let r = await lea('POST', '/api/chat', { messages: [{ role: 'user', content: 'Question' }] });
  assert.match(r.data.reply, /service RH/);
  r = await lea('POST', '/api/chat', { messages: [{ role: 'user', content: 'Question' }] });
  assert.equal(r.status, 502);
});

test('assistant : disponibilité d\'un collègue, actualités, compte administrateur', async (t) => {
  const feed = '<rss><channel><item><title>Hausse du SMIC au 1er janvier</title><link>https://exemple.fr/a</link><pubDate>Mon, 30 Nov 2026 08:00:00 GMT</pubDate><description>Nouveau taux horaire</description></item></channel></rss>';
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => feed, headers: { get: () => 'application/rss+xml' } });
  const api = mockClient([
    () => ({ stop_reason: 'tool_use', content: [
      { type: 'tool_use', id: 'a', name: 'collegue_disponible', input: { nom: 'kevin', date: '2026-12-07' } },
      { type: 'tool_use', id: 'b', name: 'collegue_disponible', input: { nom: 'Kévin Payet', date: '2026-12-02' } },
      { type: 'tool_use', id: 'c', name: 'actualites', input: { theme: 'paie' } },
      { type: 'tool_use', id: 'd', name: 'mes_conges', input: {} },
      { type: 'tool_use', id: 'e', name: 'chiffres_entreprise', input: {} },
    ] }),
    () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Kévin est absent.' }] }),
  ]);
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-01T09:00:00+04:00'), anthropic: api, fetchImpl }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const admin = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06' })).data;
  await admin('PUT', `/api/employees/${K.id}`, { phone_pro: '0262 00 00 00' });
  await admin('POST', '/api/shifts', { employee_id: K.id, date: '2026-12-02', start_time: '09:00', end_time: '17:00' });
  await admin('POST', '/api/shifts/publish', { week: '2026-12-01' });
  const lv = (await admin('POST', '/api/leaves', { employee_id: K.id, type: 'MALADIE', start_date: '2026-12-07', end_date: '2026-12-08' })).data;
  await admin('POST', `/api/leaves/${lv.id}/decide`, { status: 'approved' });

  const me = (await admin('GET', '/api/me')).data;
  assert.equal((await admin('GET', '/api/chat/status')).data.enabled, true, 'ouvert aussi aux comptes RH');
  const r = await admin('POST', '/api/chat', { messages: [{ role: 'user', content: 'Kévin est-il dispo ?' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const res = api.calls[1].messages.at(-1).content;
  const absent = JSON.parse(res[0].content).collegues[0];
  assert.match(absent.statut, /absent jusqu'au 2026-12-08/);
  assert.ok(!res[0].content.includes('MALADIE'), 'jamais le motif');
  const present = JSON.parse(res[1].content).collegues[0];
  assert.equal(present.creneaux[0].debut, '09:00');
  const actus = JSON.parse(res[2].content).actualites;
  assert.ok(actus.some((a) => /SMIC/.test(a.titre)));
  const fig = JSON.parse(res[4].content).societes[0];
  assert.equal(fig.effectif >= 1, true); assert.ok(!res[4].content.includes('Kévin'), 'aucun nom');
  if (!me.employee) assert.equal(res[3].is_error, true, 'pas de données personnelles sans fiche salarié');
});
