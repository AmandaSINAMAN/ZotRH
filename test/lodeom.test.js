'use strict';
process.env.ZOTRH_DATA_KEY = '1'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const LOD = require('../src/lib/lodeom');
const { computePayslip } = require('../src/lib/payroll');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const emp = (cents, extra = {}) => ({ base_salary_cents: cents, weekly_hours: 35, contract_type: 'CDI', start_date: '2020-01-01', pas_rate: 0, ...extra });

test('LODEOM : la formule recalculée retrouve le moteur officiel, salaire par salaire et barème par barème', async () => {
  for (const bareme of ['compétitivité', 'compétitivité renforcée', 'innovation et croissance']) {
    for (const cents of [180000, 230000, 280000, 350000, 420000, 600000]) {
      const s = await computePayslip({ period: '2026-11', company: { headcount: 5, at_rate: 1.2, lodeom_bareme: bareme }, employee: emp(cents), vars: {} });
      const c = LOD.checkSlip(s);
      assert.equal(c.status, 'ok', `${bareme} ${cents / 100} € : appliqué ${c.applied}, recalculé ${c.expected}`);
    }
  }
  // Temps partiel et prime : le SMIC de référence suit les heures
  const p = await computePayslip({ period: '2026-11', company: { headcount: 5, at_rate: 1.2, lodeom_bareme: 'compétitivité' }, employee: emp(120000, { weekly_hours: 24 }), vars: { bonus_cents: 20000 } });
  assert.equal(LOD.checkSlip(p).status, 'ok');
  // Au-delà du seuil de sortie : plus d'exonération
  const high = await computePayslip({ period: '2026-11', company: { headcount: 5, at_rate: 1.2, lodeom_bareme: 'compétitivité' }, employee: emp(600000), vars: {} });
  assert.equal(LOD.checkSlip(high).zone, 'nulle');
});

test("LODEOM : droit au dispositif et réduction générale à défaut", async () => {
  assert.equal(LOD.eligibility({ headcount: 8, lodeom_info: JSON.stringify({ secteur: 'non' }) }).eligible, true);
  const no = LOD.eligibility({ headcount: 15, lodeom_info: JSON.stringify({ secteur: 'non' }) });
  assert.equal(no.eligible, false); assert.ok(no.issues.some((i) => i.level === 'high'));
  const wrong = LOD.eligibility({ headcount: 15, lodeom_bareme: 'compétitivité renforcée', lodeom_info: JSON.stringify({ secteur: 'eligible', ca_50m: true }) });
  assert.ok(wrong.issues.some((i) => /renforcée choisi/.test(i.text)));
  assert.equal(LOD.eligibility({ headcount: 20, lodeom_info: JSON.stringify({ secteur: 'renforce', ca_50m: true }) }).recommended, 'compétitivité renforcée');
  assert.ok(LOD.eligibility({ headcount: 3, lodeom_info: JSON.stringify({ secteur: 'non', a_jour: false }) }).issues.some((i) => /à jour/.test(i.text)));
  // 15 salariés hors secteur éligible : réduction générale à la place de la LODEOM
  const c = { headcount: 15, at_rate: 1.2, lodeom_info: JSON.stringify({ secteur: 'non' }) };
  const s = await computePayslip({ period: '2026-11', company: c, employee: emp(200000), vars: {} });
  assert.equal(s.totals.lodeom, 0);
  assert.ok(s.lines.some((l) => l.label === 'Réduction générale des cotisations' && l.employer < 0));
});

test('LODEOM : régularisation progressive sur le cumul de l\'année', async () => {
  const company = { headcount: 5, at_rate: 1.2, lodeom_bareme: 'compétitivité' };
  const months = [];
  // Salaire stable : rien à régulariser
  for (const m of ['01', '02', '03']) months.push(await computePayslip({ period: `2026-${m}`, company, employee: emp(250000), vars: {} }));
  assert.ok(Math.abs(LOD.yearToDate(months).regul) <= 0.05);
  // Grosse prime en avril : le cumul annuel donne une réduction différente de la somme des mois
  months.push(await computePayslip({ period: '2026-04', company, employee: emp(250000), vars: { bonus_cents: 250000 } }));
  const y = LOD.yearToDate(months);
  assert.equal(y.months, 4);
  assert.ok(Math.abs(y.regul) > 1, `régularisation attendue (${y.regul})`);
});

test('LODEOM : contrôle du mois, questionnaire et deuxième avis du simulateur Urssaf', async (t) => {
  const calls = [];
  const fetchImpl = async (url, o) => {
    calls.push(url);
    if (url.includes('mon-entreprise')) { const b = JSON.parse(o.body); assert.ok(b.situation['salarié . contrat . salaire brut']); return { ok: true, json: async () => ({ evaluate: [{ nodeValue: 700 }] }) }; }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const server = createApp(openDb(':memory:'), { fetchImpl }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.ok((await call('GET', '/api/lodeom')).data.issues.some((i) => /questionnaire/.test(i.text)));
  assert.equal((await call('PUT', '/api/lodeom', { secteur: 'nimporte' })).status, 400);
  const e = await call('PUT', '/api/lodeom', { secteur: 'non', ca_50m: true, a_jour: true });
  assert.equal(e.data.eligible, true);
  await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06', base_salary: '2500', weekly_hours: 35 });
  await call('POST', '/api/paie/2026-11/run', {});
  const r = (await call('GET', '/api/lodeom/2026-11?online=1')).data;
  assert.equal(r.rows.length, 1); assert.equal(r.rows[0].status, 'ok');
  assert.ok(r.rows[0].online && typeof r.rows[0].online.diff === 'number');
  assert.ok(calls.some((u) => u.includes('mon-entreprise.urssaf.fr')));
});

test('sans barème LODEOM choisi : réduction générale, quel que soit l\'effectif', async () => {
  for (const headcount of [5, 15]) {
    const s = await computePayslip({ period: '2026-11', company: { headcount, at_rate: 1.2 }, employee: emp(200000), vars: {} });
    assert.equal(s.totals.lodeom, 0, `${headcount} salariés : pas de LODEOM sans barème`);
    assert.ok(s.lines.some((l) => l.label === 'Réduction générale des cotisations' && l.employer < 0), `${headcount} salariés : réduction générale appliquée`);
  }
});
