'use strict';
process.env.ZOTRH_DATA_KEY = 'c3'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/lib/apprenti');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('grille apprenti : âge au 1er du mois suivant l\'anniversaire, année du contrat au prorata', () => {
  const e = { birth_date: '2008-03-15', start_date: '2025-09-08', weekly_hours: 35 };
  const smic = 12; // taux horaire fictif : 12 × 35 × 52 / 12 = 1 820 €
  // Décembre 2025 : 17 ans, 1re année → 27 %
  let g = A.forPeriod(e, '2025-12', smic);
  assert.equal(g.age, 17); assert.equal(g.annee, 1); assert.equal(g.pct, 27); assert.equal(g.cents, 49140);
  assert.deepEqual(g.next, { date: '2026-04-01', pct: 43, reason: 'age' });
  // Mars 2026 : 18 ans le 15 mars, le nouveau taux ne s'applique qu'au 1er avril
  assert.equal(A.forPeriod(e, '2026-03', smic).pct, 27);
  assert.equal(A.forPeriod(e, '2026-04', smic).pct, 43);
  // Septembre 2026 : 2e année à partir du 8 → prorata 7 jours à 43 %, 23 jours à 51 %
  g = A.forPeriod(e, '2026-09', smic);
  assert.equal(g.pct, 43); assert.equal(g.pct_end, 51);
  assert.equal(g.cents, Math.round((78260 * 7 + 92820 * 23) / 30));
  assert.equal(A.forPeriod(e, '2026-10', smic).cents, 92820);
  // 26 ans et plus : 100 % ; temps partiel au prorata des heures
  assert.equal(A.forPeriod({ birth_date: '1995-01-01', start_date: '2026-01-05', weekly_hours: 28 }, '2026-06', smic).cents, Math.round(12 * 28 * 52 / 12 * 100));
  // Contrat démarré en 2e année (ex. après une première année ailleurs)
  assert.equal(A.forPeriod(e, '2025-12', smic, { annee: 2 }).annee, 2);
  // Date de naissance manquante : pas de calcul
  assert.equal(A.forPeriod({ start_date: '2025-09-08' }, '2025-12', smic), null);
});

test('contrôle des salaires : grille légale appliquée et brut retrouvé depuis le net du suivi', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const c = r.headers.get('set-cookie'); if (c) cookie = c.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const ap = (await call('POST', '/api/employees', { first_name: 'Test', last_name: 'Apprenti', start_date: '2026-09-01', contract_type: 'APPRENTISSAGE', end_date: '2028-08-31', birth_date: '2007-05-20' })).data;
  const sal = (await call('POST', '/api/employees', { first_name: 'Test', last_name: 'Salarie', start_date: '2024-01-08' })).data;
  db.prepare('UPDATE employees SET net_reference = ? WHERE id = ?').run('1 500,00 €', sal.id);

  let r = (await call('GET', '/api/salaires/controle')).data;
  const ra = r.rows.find((x) => x.employee_id === ap.id);
  assert.equal(ra.apprenti.age, 19); assert.equal(ra.apprenti.annee, 1); assert.equal(ra.apprenti.pct, 43);
  assert.ok(ra.apprenti.cents > 70000 && ra.apprenti.cents < 90000);
  assert.equal(r.rows.find((x) => x.employee_id === sal.id).net_suivi_cents, 150000);

  // Un salarié qui n'est pas apprenti : refus
  assert.equal((await call('POST', '/api/salaires/controle', { action: 'grille_apprenti', employee_id: sal.id })).status, 400);
  assert.equal((await call('POST', '/api/salaires/controle', { action: 'grille_apprenti', employee_id: ap.id })).status, 200);
  r = (await call('GET', '/api/salaires/controle')).data;
  const rb = r.rows.find((x) => x.employee_id === ap.id);
  assert.equal(rb.current_cents, ra.apprenti.cents); assert.ok(rb.flags.includes('grille'));
  // Saisie d'un salaire plus élevé (CERFA, convention) : la grille n'est plus appliquée
  await call('POST', '/api/salaires/controle', { action: 'set', employee_id: ap.id, value: '1500' });
  assert.ok(!(await call('GET', '/api/salaires/controle')).data.rows.find((x) => x.employee_id === ap.id).flags.includes('grille'));
  // Sous le minimum : signalé
  await call('POST', '/api/salaires/controle', { action: 'set', employee_id: ap.id, value: '300' });
  assert.ok((await call('GET', '/api/salaires/controle')).data.rows.find((x) => x.employee_id === ap.id).flags.includes('sous_minimum'));

  // Brut retrouvé depuis le net : le net estimé recalculé retombe sur le net du suivi
  const n = (await call('POST', '/api/salaires/depuis-net', { employee_ids: [sal.id, ap.id] })).data;
  assert.equal(n.done.length, 1); assert.equal(n.skipped[0].employee_id, ap.id);
  const d = n.done.find((x) => x.employee_id === sal.id);
  assert.ok(d.brut > 1500 && d.brut < 2100, `brut ${d.brut}`);
  const rem = (await call('GET', '/api/remunerations')).data.find((x) => x.employee_id === sal.id);
  assert.ok(Math.abs(rem.estimate.net_before_tax - 1500) < 0.05, `net ${rem.estimate.net_before_tax}`);
  const row = (await call('GET', '/api/salaires/controle')).data.rows.find((x) => x.employee_id === sal.id);
  assert.equal(row.src.how, 'net_suivi'); assert.equal(row.src.net, 1500);

  // Matricule saisi depuis la préparation de la paie ; doublon refusé
  assert.equal((await call('PUT', `/api/employees/${sal.id}/matricule`, { matricule: ' 000035 ' })).status, 200);
  assert.equal(db.prepare('SELECT matricule FROM employees WHERE id = ?').get(sal.id).matricule, '000035');
  assert.equal((await call('PUT', `/api/employees/${ap.id}/matricule`, { matricule: '000035' })).status, 400);
  // Une ancienne valeur importée invalide (BIC) ne bloque plus l'enregistrement de la fiche
  db.prepare("UPDATE employees SET bic = 'XX', contract_type = 'CDD', end_date = NULL WHERE id = ?").run(sal.id);
  const cur = (await call('GET', `/api/employees/${sal.id}`)).data;
  const put = await call('PUT', `/api/employees/${sal.id}`, { ...cur, matricule: '000036', birth_date: '1990-04-02' });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const after = db.prepare('SELECT matricule, birth_date FROM employees WHERE id = ?').get(sal.id);
  assert.equal(after.matricule, '000036'); assert.equal(after.birth_date, '1990-04-02');
  // Mais un BIC invalide nouvellement saisi est refusé
  assert.equal((await call('PUT', `/api/employees/${sal.id}`, { ...cur, bic: 'YY' })).status, 400);
});
