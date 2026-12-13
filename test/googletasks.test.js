'use strict';
process.env.ZOTRH_DATA_KEY = 'e6'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

/** Faux Google (OAuth + Tasks API) en mémoire. */
function fakeGoogle() {
  const lists = new Map(); const tasks = new Map(); let n = 0; let tick = Date.now();
  const stamp = () => new Date((tick += 5000)).toISOString();
  const calls = [];
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const f = async (url, o = {}) => {
    const u = new URL(url); const m = o.method || 'GET'; calls.push(`${m} ${u.pathname}`);
    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/token') {
      const p = new URLSearchParams(o.body);
      if (p.get('grant_type') === 'authorization_code') return p.get('code') === 'bon-code' ? json(200, { access_token: 'acc1', refresh_token: 'ref1', expires_in: 3600 }) : json(400, { error: 'invalid_grant' });
      return json(200, { access_token: 'acc2', expires_in: 3600 });
    }
    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/revoke') return json(200, {});
    assert.equal(u.host, 'tasks.googleapis.com');
    assert.match(o.headers.Authorization, /^Bearer acc/);
    const p = u.pathname.replace('/tasks/v1', '');
    const body = o.body ? JSON.parse(o.body) : null;
    let mm;
    if (p === '/users/@me/lists' && m === 'GET') return json(200, { items: [...lists.values()] });
    if (p === '/users/@me/lists' && m === 'POST') { const l = { id: `L${++n}`, title: body.title }; lists.set(l.id, l); return json(200, l); }
    if ((mm = p.match(/^\/users\/@me\/lists\/([^/]+)$/))) return lists.has(mm[1]) ? json(200, lists.get(mm[1])) : json(404, {});
    if ((mm = p.match(/^\/lists\/([^/]+)\/tasks$/))) {
      if (m === 'GET') return json(200, { items: [...tasks.values()].filter((t) => t.list === mm[1]) });
      const t = { ...body, id: `T${++n}`, list: mm[1], updated: stamp() }; tasks.set(t.id, t); return json(200, t);
    }
    if ((mm = p.match(/^\/lists\/([^/]+)\/tasks\/([^/]+)$/))) {
      const t = tasks.get(mm[2]); if (!t) return json(404, {});
      if (m === 'DELETE') { tasks.delete(mm[2]); return { ok: true, status: 204, json: async () => ({}) }; }
      Object.assign(t, body, { updated: stamp() }); return json(200, t);
    }
    throw new Error(`appel inattendu ${m} ${url}`);
  };
  return { f, lists, tasks, calls, stamp };
}

test('Google Tasks : connexion, envoi au choix, synchronisation dans les deux sens, déconnexion', async (t) => {
  process.env.GOOGLE_CLIENT_ID = 'client-test.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'secret-de-test';
  t.after(() => { delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; });
  const G = fakeGoogle();
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, fetchImpl: G.f }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, redirect: 'manual', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, headers: r.headers, data: await r.json().catch(() => null) }; }; };
  const admin = client(), anon = client(), lina = client();
  await admin('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2026-01-05', contract_type: 'CDI' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await lina('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });
  assert.equal((await lina('GET', '/api/google/status')).status, 403);

  // Avant connexion : une tâche ne peut pas partir dans Google
  const avant = (await admin('POST', '/api/taches', { title: 'Avant connexion', gsync: true })).data;
  assert.equal(avant.gsync, false);
  let st = (await admin('GET', '/api/google/status')).data;
  assert.deepEqual([st.configured, st.connected], [true, false]);
  assert.match(st.redirect_uri, /\/api\/google\/callback$/);

  // Connexion : lien Google avec état à usage unique ; un état inconnu ou un mauvais code ne connecte rien
  const { url } = (await admin('POST', '/api/google/connect')).data;
  const auth = new URL(url);
  assert.equal(auth.host, 'accounts.google.com');
  assert.equal(auth.searchParams.get('scope'), 'https://www.googleapis.com/auth/tasks');
  assert.equal(auth.searchParams.get('access_type'), 'offline');
  const state = auth.searchParams.get('state');
  assert.equal((await anon('GET', `/api/google/callback?state=faux&code=bon-code`)).status, 302);
  assert.equal((await admin('GET', '/api/google/status')).data.connected, false);
  const cb = await anon('GET', `/api/google/callback?state=${state}&code=bon-code`);
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get('location'), '/#/taches');
  assert.equal((await anon('GET', `/api/google/callback?state=${state}&code=bon-code`)).status, 302, 'état déjà utilisé');
  st = (await admin('GET', '/api/google/status')).data;
  assert.equal(st.connected, true);
  assert.equal([...G.lists.values()][0].title, 'ZotRH');
  const raw = JSON.stringify(db.prepare('SELECT * FROM google_links').all());
  assert.ok(!raw.includes('ref1') && !raw.includes('acc1'), 'jetons chiffrés');

  // Nouvelles tâches : envoyées par défaut ; on peut refuser tâche par tâche
  const a = (await admin('POST', '/api/taches', { title: 'Relancer la mutuelle', note: 'appeler', due_date: '2026-12-20' })).data;
  const b = (await admin('POST', '/api/taches', { title: 'Garder pour moi', gsync: false })).data;
  assert.equal(a.gsync, true); assert.equal(b.gsync, false);
  let s = (await admin('POST', '/api/google/sync')).data;
  assert.equal(s.pushed, 1);
  const ga = [...G.tasks.values()].find((x) => x.title === 'Relancer la mutuelle');
  assert.equal(ga.due, '2026-12-20T00:00:00.000Z');
  assert.equal(ga.notes, 'appeler');
  assert.ok(![...G.tasks.values()].some((x) => x.title === 'Garder pour moi'));
  // Rien n'a changé : pas d'appel d'écriture
  s = (await admin('POST', '/api/google/sync')).data;
  assert.deepEqual([s.pushed, s.pulled, s.imported], [0, 0, 0]);

  // Cochée dans Google -> faite dans ZotRH ; tâche créée dans Google -> ajoutée dans ZotRH
  Object.assign(ga, { status: 'completed', completed: '2026-12-13T10:00:00.000Z', updated: G.stamp() });
  G.tasks.set('X1', { id: 'X1', list: ga.list, title: 'Créée sur le téléphone', status: 'needsAction', due: '2026-12-22T00:00:00.000Z', updated: G.stamp() });
  s = (await admin('POST', '/api/google/sync')).data;
  assert.equal(s.pulled, 1); assert.equal(s.imported, 1);
  let items = (await admin('GET', '/api/taches')).data.items;
  assert.ok(items.find((x) => x.id === a.id).done_at, 'cochée depuis Google');
  const x1 = items.find((x) => x.title === 'Créée sur le téléphone');
  assert.equal(x1.due_date, '2026-12-22'); assert.equal(x1.in_google, true);

  // Modifiée dans ZotRH -> mise à jour dans Google
  await new Promise((r) => setTimeout(r, 1100));
  db.prepare('UPDATE admin_tasks SET gsynced_ms = ? WHERE id = ?').run(Date.now() - 5000, x1.id);
  db.prepare("UPDATE google_links SET expires_ms = 0").run(); // jeton expiré : renouvelé tout seul
  G.tasks.get('X1').updated = new Date(Date.now() - 60000).toISOString();
  await admin('PUT', `/api/taches/${x1.id}`, { title: 'Créée sur le téléphone (modifiée)' });
  s = (await admin('POST', '/api/google/sync')).data;
  assert.equal(s.pushed, 1);
  assert.equal(G.tasks.get('X1').title, 'Créée sur le téléphone (modifiée)');

  // Décocher « Google Tasks » retire la tâche de Google (elle reste dans ZotRH) ; supprimer dans ZotRH la supprime de Google
  await admin('PUT', `/api/taches/${x1.id}`, { gsync: false });
  assert.ok(!G.tasks.has('X1'));
  assert.ok((await admin('GET', '/api/taches')).data.items.some((x) => x.id === x1.id));
  await admin('DELETE', `/api/taches/${a.id}`);
  assert.ok(!G.tasks.has(ga.id));

  // Supprimée dans Google : la tâche reste dans ZotRH, simplement plus synchronisée
  const c = (await admin('POST', '/api/taches', { title: 'Supprimée côté Google' })).data;
  await admin('POST', '/api/google/sync');
  const gc = [...G.tasks.values()].find((x) => x.title === 'Supprimée côté Google');
  G.tasks.delete(gc.id);
  await admin('POST', '/api/google/sync');
  const cc = (await admin('GET', '/api/taches')).data.items.find((x) => x.id === c.id);
  assert.deepEqual([cc.gsync, cc.in_google], [false, false]);

  // Option : ne plus envoyer automatiquement les nouvelles tâches
  await admin('PUT', '/api/google/options', { auto_new: false });
  assert.equal((await admin('POST', '/api/taches', { title: 'Sans envoi' })).data.gsync, false);
  assert.equal((await admin('POST', '/api/taches', { title: 'Avec envoi', gsync: true })).data.gsync, true);

  // Déconnexion : jeton révoqué et supprimé, plus de lien
  await admin('DELETE', '/api/google');
  assert.ok(G.calls.includes('POST /revoke'));
  assert.equal((await admin('GET', '/api/google/status')).data.connected, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM google_links').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM admin_tasks WHERE gtask_id IS NOT NULL').get().n, 0);
});

test('Agenda : seulement les tâches choisies, ou toutes', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b && JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r.json(); };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('POST', '/api/taches', { title: 'Choisie', due_date: '2026-12-12', in_agenda: true });
  const nc = await call('POST', '/api/taches', { title: 'Pas choisie', due_date: '2026-12-13' });
  const f = await call('POST', '/api/calendar/tasks', { ensure: true });
  assert.equal(f.active, true); assert.equal(f.include_tasks, false);
  const ics = async () => (await fetch(f.url.replace(/^https?:\/\/[^/]+/, base))).text();
  let body = await ics();
  assert.match(body, /Choisie/); assert.ok(!/Pas choisie/.test(body));
  await call('PUT', `/api/taches/${nc.id}`, { in_agenda: true });
  assert.match(await ics(), /Pas choisie/);
  await call('PUT', `/api/taches/${nc.id}`, { in_agenda: false });
  await call('POST', '/api/calendar/tasks', { on: true });
  body = await ics();
  assert.match(body, /Pas choisie/, 'option « toutes mes tâches datées »');
});
