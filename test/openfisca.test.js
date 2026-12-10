'use strict';
process.env.ZOTRH_DATA_KEY = 'd'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const OF = require('../src/lib/openfisca');
const { computePayslip } = require('../src/lib/payroll');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

// Service OpenFisca réel (facultatif) : ZOTRH_OPENFISCA_URL=http://127.0.0.1:5055 npm test
const REAL = process.env.ZOTRH_OPENFISCA_URL;

test('double calcul OpenFisca : cas comparables, situation transmise, écarts', async () => {
  const company = { headcount: 15, at_rate: 1.2, lodeom_bareme: 'compétitivité' };
  const e = { base_salary_cents: 250000, weekly_hours: 35, contract_type: 'CDI', start_date: '2020-01-01', pas_rate: 0 };
  const slip = await computePayslip({ period: '2026-11', company, employee: e, vars: {} });
  assert.equal(OF.comparable(slip, e), null);
  assert.equal(OF.comparable(slip, { ...e, contract_type: 'APPRENTISSAGE' }), 'apprenti ou stagiaire');
  assert.equal(OF.comparable(slip, { ...e, weekly_hours: 24 }), 'temps partiel');
  const c = OF.buildCase(slip, e, { period: '2026-11', headcount: 15, insee: '97411' });
  assert.equal(c.individus.s.salaire_de_base['2026-11'], 2500);
  assert.equal(c.individus.s.depcom_entreprise['2026-11'], '97411');
  // Réponse identique à ZotRH : conforme ; réponse décalée : écart signalé
  const legal = (slip.lines || []).filter((l) => /plafonnée|déplafonnée|Agirc|APEC|chômage/.test(l.label)).reduce((a, l) => a + l.employee, 0);
  const ok = OF.compare(slip, { individus: { s: { cotisations_salariales: { '2026-11': -legal }, salaire_net: { '2026-11': slip.totals.net_before_tax }, taux_versement_transport: { '2026-11': 0.02 } } } }, { period: '2026-11', vmRate: 2 });
  assert.equal(ok.status, 'ok');
  const ko = OF.compare(slip, { individus: { s: { cotisations_salariales: { '2026-11': -(legal + 12) }, salaire_net: { '2026-11': slip.totals.net_before_tax }, taux_versement_transport: { '2026-11': 0.018 } } } }, { period: '2026-11', vmRate: 2 });
  assert.equal(ko.status, 'gap'); assert.equal(ko.gaps.length, 2);
});

test('réglages des moteurs et contrôles : au choix, adresse locale ou https', async (t) => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/spec')) return { ok: true, json: async () => ({ info: { version: '177.1.6' } }) };
    if (url.endsWith('/calculate')) return { ok: true, json: async () => ({ individus: { s: { cotisations_salariales: { '2026-11': -200 }, salaire_net: { '2026-11': 1600 } } } }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const server = createApp(openDb(':memory:'), { fetchImpl }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  let ctl = (await call('GET', '/api/controles')).data;
  assert.equal(ctl.urssaf_online, true); assert.equal(ctl.openfisca_url, ''); assert.equal(ctl.vm_ref, true); // taux de référence de la commune utilisé par défaut (avec avertissement)
  assert.equal((await call('GET', '/api/openfisca/2026-11')).status, 400, 'non activé');
  assert.equal((await call('PUT', '/api/controles', { openfisca_url: 'http://exemple.fr:5055' })).status, 400, 'pas de salaires en clair sur internet');
  ctl = (await call('PUT', '/api/controles', { openfisca_url: 'http://127.0.0.1:5055/', urssaf_online: false, vm_ref: true })).data;
  assert.equal(ctl.openfisca_url, 'http://127.0.0.1:5055');
  assert.equal((await call('POST', '/api/controles/openfisca/test')).data.version, '177.1.6');
  assert.equal((await call('GET', '/api/lodeom/2026-11?online=1')).status, 400, 'deuxième avis Urssaf désactivé');
  // Taux de référence du versement mobilité utilisé si choisi et non saisi
  const site = (await call('POST', '/api/sites', { name: 'Sud', address: 'Le Tampon', lat: -21.27, lng: 55.51 })).data;
  for (let i = 0; i < 11; i++) await call('POST', '/api/employees', { first_name: `P${i}`, last_name: 'T', start_date: '2020-01-06', base_salary: '2000', weekly_hours: 35, site_id: site.id });
  await call('POST', '/api/paie/2026-11/run', {});
  const row = (await call('GET', '/api/paie/2026-11')).data.rows[0];
  assert.ok(row.lines.some((l) => l.label === 'Versement mobilité (1,8 %)'));
  assert.ok(row.warnings.some((w) => /taux de référence de la commune/.test(w)));
  const of = (await call('GET', '/api/openfisca/2026-11')).data;
  assert.equal(of.rows.length, 11); assert.ok(of.rows.every((r) => r.status === 'gap' || r.status === 'ok'));
});

test('double calcul avec un vrai service OpenFisca', { skip: !REAL && 'ZOTRH_OPENFISCA_URL non défini' }, async () => {
  const cases = [
    [{ headcount: 15, at_rate: 1.2, lodeom_bareme: 'compétitivité' }, { base_salary_cents: 180000 }, {}],
    [{ headcount: 15, at_rate: 1.2, lodeom_bareme: 'compétitivité' }, { base_salary_cents: 250000 }, { bonus_cents: 30000 }],
    [{ headcount: 15, at_rate: 1.2 }, { base_salary_cents: 420000, cadre: 1 }, {}],
    [{ headcount: 5, at_rate: 1.2 }, { base_salary_cents: 650000, cadre: 1 }, {}],
  ];
  for (const [company, ex, vars] of cases) {
    const e = { weekly_hours: 35, contract_type: 'CDI', start_date: '2020-01-01', pas_rate: 0, ...ex };
    const slip = await computePayslip({ period: '2026-11', company, employee: e, vars });
    const r = await fetch(`${REAL}/calculate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(OF.buildCase(slip, e, { period: '2026-11', headcount: company.headcount, insee: '97411' })) });
    const cmp = OF.compare(slip, await r.json(), { period: '2026-11', vmRate: company.headcount >= 11 ? 2 : null });
    console.log(`# ${ex.base_salary_cents / 100} € ${ex.cadre ? 'cadre' : 'non cadre'} : ${JSON.stringify({ legal: cmp.legal, net: cmp.net, vm: cmp.vm })}`);
    assert.equal(cmp.status, 'ok', cmp.gaps.join(' ; '));
  }
});
