'use strict';
process.env.ZOTRH_DATA_KEY = 'a7'.repeat(32);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const V = require('../src/lib/veilleccn');
const A = require('../src/routes/actualites');
const M = require('../src/lib/modeles');

const page = (extra = '') => `<html><body><a>Accord du 8 juillet 2022 relatif à l&#x27;insertion professionnelle des salarié(e)s en situation de handicap</a>
  <p>Avenant du 14 novembre 2025 à l'accord du 3 juillet 1992 relatif à la mise en place d'un régime de prévoyance</p> KALIARTI000046532333 ${extra}</body></html>`;

test('veille conventionnelle : textes, empreinte, nouveaux avenants', () => {
  const p = V.parsePage(page());
  assert.equal(p.texts.length, 2); assert.ok(p.texts[0].startsWith('Accord du 8 juillet 2022')); assert.match(p.texts[0], /l'insertion/);
  const a = { idcc: '1516', texts: p.texts, article_ids: p.articles, fingerprint: 'x' };
  const p2 = V.parsePage(page('Avenant du 20 novembre 2026 relatif aux salaires minima conventionnels annuels bruts de l\'année 2027 KALIARTI000099999999'));
  const c = V.compare(a, { idcc: '1516', texts: p2.texts, article_ids: p2.articles, fingerprint: 'y' });
  assert.equal(c.added.length, 1); assert.match(c.salaires, /salaires minima/); assert.equal(c.new_articles, 1);
  assert.equal(V.compare(null, { idcc: '1516', fingerprint: 'y' }), null, 'première vérification : pas d\'alerte');
});

test('actualités : lecture d\'un flux RSS', () => {
  const items = A.parseFeed(`<rss><channel><item><title><![CDATA[Le SMIC augmente]]></title><link>https://www.service-public.fr/a/1</link><pubDate>Mon, 01 Dec 2026 08:00:00 GMT</pubDate><description>&lt;p&gt;Nouveau montant&lt;/p&gt;</description></item>
    <item><title>Sans lien</title></item></channel></rss>`, 'SP');
  assert.equal(items.length, 1); assert.equal(items[0].title, 'Le SMIC augmente'); assert.equal(items[0].summary, 'Nouveau montant'); assert.equal(items[0].date.slice(0, 10), '2026-12-01');
});

test('mises en page des modèles : chaque design produit un PDF', async () => {
  for (const d of Object.keys(M.DESIGNS)) {
    const b = await M.render({ title: 'Note', text: '# Titre\n- point\n**gras**', company: { name: 'Démo', address: '1 rue' }, design: d });
    assert.equal(b.subarray(0, 5).toString(), '%PDF-', d);
  }
  assert.ok(M.PRESETS.bienvenue && M.PRESETS.attestation_employeur && M.PRESETS.note_service);
});

test('veille, actualités, DPAE, Qualiopi et galerie de modèles (API)', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-cont-'));
  process.env.ZOTRH_VAULT = vault;
  let html = page();
  const fetchImpl = async (url) => {
    if (url.includes('/api/idcc')) return { ok: true, json: async () => ({ hits: { hits: [{ _source: { num: 1516, slug: '1516-organismes-de-formation', title: 'Convention collective nationale des organismes de formation', url: 'https://www.legifrance.gouv.fr/x' } }] } }) };
    if (url.includes('/convention-collective/')) return { ok: true, text: async () => html };
    if (url.includes('.rss')) return { ok: true, text: async () => '<rss><item><title>Actu officielle</title><link>https://www.service-public.fr/a</link><pubDate>Tue, 02 Dec 2026 06:00:00 GMT</pubDate></item></rss>' };
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00'), fetchImpl }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const url = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(url + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; const ct = r.headers.get('content-type') || ''; return { status: r.status, data: ct.includes('json') ? await r.json() : await r.text() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('PUT', '/api/company', { apply_ccn: '1516' });

  // Veille : référence puis nouveauté détectée
  let v = (await call('POST', '/api/veille/convention/check')).data;
  assert.equal(v.idcc, '1516'); assert.equal(v.texts.length, 2); assert.equal(v.changes.length, 0);
  html = page('Avenant du 20 novembre 2026 relatif aux salaires minima conventionnels annuels bruts de l\'année 2027');
  v = (await call('POST', '/api/veille/convention/check')).data;
  assert.equal(v.changes.length, 1); assert.match(v.changes[0].salaires, /salaires minima/);
  const veille = (await call('GET', '/api/veille')).data;
  assert.ok(veille.alerts.some((a) => /salaires minima/.test(a.title)));
  // Actualités : flux officiel + repères ZotRH + convention
  const act = (await call('GET', '/api/actualites')).data;
  assert.ok(act.items.some((x) => x.title === 'Actu officielle'));
  assert.ok(act.items.some((x) => /SMIC horaire/.test(x.title)));
  assert.ok(act.items.some((x) => x.source === 'Convention collective'));
  await call('POST', '/api/veille/convention/vu');
  assert.equal((await call('GET', '/api/veille/convention')).data.changes.filter((x) => !x.seen).length, 0);

  // DPAE : informations préparées, alerte, enregistrement
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2026-12-14', job_title: 'Formatrice' })).data;
  let d = (await call('GET', `/api/employees/${L.id}/dpae`)).data;
  assert.equal(d.earliest, '2026-12-06'); assert.equal(d.status.done_at, null);
  assert.equal(d.fields.find((x) => x.label === 'Date d\'embauche').value, '14/12/2026');
  assert.ok(d.fields.find((x) => x.label === 'N° de sécurité sociale').missing);
  assert.ok((await call('GET', '/api/alerts')).data.some((a) => /DPAE/.test(a.title)));
  assert.equal((await call('PUT', `/api/employees/${L.id}/dpae`, { done_at: '2099-01-01' })).status, 400);
  d = (await call('PUT', `/api/employees/${L.id}/dpae`, { done_at: '2026-12-09', reference: 'DPAE-123', hour: '08:00', health_service: 'SST Fictif' })).data;
  assert.equal(d.status.reference, 'DPAE-123'); assert.equal(d.fields.find((x) => x.label === 'Heure d\'embauche').value, '08:00');
  { const al = (await call('GET', '/api/alerts')).data.filter((a) => /DPAE/.test(a.title)); assert.equal(al.length, 0, JSON.stringify(al)); }

  // Qualiopi : 32 indicateurs, activités, indicateurs automatiques, statut et preuves
  let qd = (await call('GET', '/api/qualiopi/referentiel')).data;
  assert.equal(qd.items.length, 32);
  assert.equal(qd.items.find((i) => i.n === 13).status, 'non_concerne', 'indicateur CFA hors champ par défaut');
  assert.ok(qd.items.find((i) => i.n === 23).auto.evidence.some((x) => /Convention collective vérifiée/.test(x)), 'veille reprise automatiquement');
  qd = (await call('PUT', '/api/qualiopi/config', { scopes: { cfa: true }, referents: { handicap: L.id } })).data;
  assert.equal(qd.items.find((i) => i.n === 13).applicable, true);
  assert.match(qd.items.find((i) => i.n === 26).auto.evidence[0], /Léa Hoarau/);
  await call('PUT', '/api/qualiopi/indicateurs/1', { status: 'conforme', owner: 'Camille', note: 'Site internet à jour' });
  const pr = await call('POST', `/api/qualiopi/indicateurs/1/preuves?title=${encodeURIComponent('Catalogue 2027')}`, Buffer.from('%PDF-1.4 test'), 'application/pdf');
  assert.equal(pr.status, 201);
  qd = (await call('GET', '/api/qualiopi/referentiel')).data;
  const i1 = qd.items.find((i) => i.n === 1);
  assert.equal(i1.status, 'conforme'); assert.equal(i1.proofs[0].title, 'Catalogue 2027'); assert.equal(i1.proofs[0].has_file, true);
  assert.equal((await call('GET', `/api/qualiopi/preuves/${i1.proofs[0].id}/file`)).data, '%PDF-1.4 test');
  assert.match((await call('GET', '/api/qualiopi/referentiel.csv')).data, /Catalogue 2027/);

  // Galerie de modèles : mise en page conservée
  const mid = (await call('POST', '/api/modeles', { preset: 'bienvenue' })).data.id;
  assert.equal((await call('GET', `/api/modeles/${mid}`)).data.design, 'lagon');
  await call('PUT', `/api/modeles/${mid}`, { title: 'Bienvenue', action: 'ack', design: 'elegant' });
  assert.equal((await call('GET', `/api/modeles/${mid}`)).data.design, 'elegant');
  const ap = await fetch(`${url}/api/modeles/${mid}/apercu.pdf?employee_id=${L.id}`, { headers: { Cookie: cookie } });
  assert.equal(ap.status, 200);
  assert.ok((await call('GET', '/api/modeles')).data.galerie.convocation_ep);
});
