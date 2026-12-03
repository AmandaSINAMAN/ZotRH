'use strict';
process.env.ZOTRH_DATA_KEY = 'a1'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/lib/entretiens');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('entretiens : délais après l\'entrée, rythme régulier, règle légale rapprochée', () => {
  assert.deepEqual(E.parseOffsets('5 semaines, 10 semaines'), [{ n: 5, unit: 'semaine' }, { n: 10, unit: 'semaine' }]);
  assert.deepEqual(E.parseOffsets('1, 2 et 3 mois'), [{ n: 1, unit: 'mois' }, { n: 2, unit: 'mois' }, { n: 3, unit: 'mois' }]);
  assert.throws(() => E.parseOffsets('bientôt'));
  const c = { interview_rules: JSON.stringify({ legal: { pro: { every_months: 12 } }, custom: [
    { id: 'r_suivi1', name: 'Suivi du contrat', mode: 'entree', offsets: [{ n: 1, unit: 'mois' }, { n: 2, unit: 'mois' }, { n: 3, unit: 'mois' }], contracts: ['CDI', 'CDD'] },
    { id: 'r_appr1', name: "Suivi de l'apprenti", mode: 'entree', offsets: [{ n: 5, unit: 'semaine' }, { n: 10, unit: 'semaine' }], contracts: ['APPRENTISSAGE'] }] }) };
  const rules = E.rulesOf(c);
  assert.equal(rules.find((r) => r.id === 'pro').every_months, 12, 'entretien professionnel rapproché à 1 an');
  const cdi = E.schedule({ start_date: '2026-10-05', contract_type: 'CDI' }, rules, [{ rule_id: 'r_suivi1', seq: 0, done_date: '2026-11-04' }], '2026-12-10');
  const suivi = cdi.filter((x) => x.rule_id === 'r_suivi1');
  assert.deepEqual(suivi.map((x) => [x.planned, x.status]), [['2026-11-05', 'fait'], ['2026-12-05', 'en_retard'], ['2027-01-05', 'bientot']]);
  assert.equal(cdi.find((x) => x.rule_id === 'pro').planned, '2027-10-05');
  assert.ok(!cdi.some((x) => x.rule_id === 'r_appr1'), 'règle des apprentis non appliquée à un CDI');
  const appr = E.schedule({ start_date: '2026-09-01', contract_type: 'APPRENTISSAGE', end_date: '2028-08-31' }, rules, [], '2026-12-10');
  assert.deepEqual(appr.filter((x) => x.rule_id === 'r_appr1').map((x) => x.planned), ['2026-10-06', '2026-11-10']);
  // CDD court : pas d'entretien prévu après la fin du contrat
  const cdd = E.schedule({ start_date: '2026-11-02', contract_type: 'CDD', end_date: '2026-12-20' }, rules, [], '2026-11-10');
  assert.equal(cdd.filter((x) => x.rule_id === 'r_suivi1').length, 1);
  assert.throws(() => E.cleanRule({ name: 'X', mode: 'entree', offsets_text: '', contracts: ['CDI'] }, 0));
  // Règle mise en place aujourd'hui : pas d'entretiens rétroactifs pour les salariés entrés il y a longtemps
  const r = E.cleanRule({ name: 'Suivi', mode: 'entree', offsets_text: '1 mois', contracts: ['CDI'] }, 0, '2026-12-10');
  assert.equal(r.from_date, '2026-09-10');
  assert.equal(E.schedule({ start_date: '2023-01-02', contract_type: 'CDI' }, [r], [], '2026-12-10').length, 0);
});

test('entretiens : réglages, échéancier, entretien fait, option Qualiopi', async (t) => {
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await call('GET', '/api/me')).data.company.qualiopi, false, 'sans convention 1516 : Qualiopi désactivé par défaut');
  await call('PUT', '/api/company', { qualiopi: true });
  assert.equal((await call('GET', '/api/me')).data.company.qualiopi, true);
  assert.equal((await call('PUT', '/api/entretiens/regles', { legal: { pro: { every_months: 30 } } })).status, 400, 'au-delà du maximum légal');
  await call('PUT', '/api/entretiens/regles', { legal: { pro: { every_months: 12 } }, custom: [{ name: 'Suivi du contrat', mode: 'entree', offsets_text: '1, 2, 3 mois', contracts: ['CDI', 'CDD'], from_date: '2026-01-01' }, { name: "Suivi de l'apprenti", mode: 'entree', offsets_text: '5 semaines, 10 semaines', contracts: ['APPRENTISSAGE'], from_date: '2026-01-01' }] });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2026-10-05' })).data;
  await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2026-09-01', end_date: '2028-08-31', contract_type: 'APPRENTISSAGE' });
  let d = (await call('GET', '/api/entretiens')).data;
  const lea = d.rows.filter((r) => r.employee_id === L.id && r.rule === 'Suivi du contrat');
  assert.equal(lea.length, 3); assert.equal(lea[0].status, 'en_retard');
  assert.equal(d.rows.filter((r) => r.rule === "Suivi de l'apprenti").length, 2);
  await call('POST', '/api/entretiens/fait', { employee_id: L.id, rule_id: lea[0].rule_id, seq: 0, date: '2026-11-06' });
  d = (await call('GET', '/api/entretiens')).data;
  assert.equal(d.rows.find((r) => r.employee_id === L.id && r.rule_id === lea[0].rule_id && r.seq === 0).status, 'fait');
  // Entretien professionnel : enregistré dans le Suivi RH
  await call('POST', '/api/entretiens/fait', { employee_id: L.id, rule_id: 'pro', date: '2026-12-01' });
  d = (await call('GET', '/api/entretiens')).data;
  assert.equal(d.rows.find((r) => r.employee_id === L.id && r.rule_id === 'pro').planned, '2027-12-01');
  assert.equal((await call('POST', '/api/entretiens/fait', { employee_id: L.id, rule_id: 'pro', date: '2099-01-01' })).status, 400);
});
