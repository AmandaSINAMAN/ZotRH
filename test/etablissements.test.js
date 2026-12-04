'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

// Réponse simulée de l'annuaire des entreprises (format de recherche-entreprises.api.gouv.fr), données fictives
const FAKE = {
  results: [{
    siren: '123456789', nom_complet: 'DEMO FORMATION', nombre_etablissements_ouverts: 3,
    siege: { siret: '12345678900011', adresse: '1 RUE DE PARIS 97400 SAINT-DENIS', latitude: '-20.88', longitude: '55.45', etat_administratif: 'A', libelle_commune: 'SAINT-DENIS' },
    matching_etablissements: [
      { siret: '12345678900011', adresse: '1 RUE DE PARIS 97400 SAINT-DENIS', latitude: '-20.88', longitude: '55.45', est_siege: true, etat_administratif: 'A', libelle_commune: 'SAINT-DENIS' },
      { siret: '12345678900029', adresse: '2 RUE DU PORT 97460 SAINT-PAUL', latitude: '-21.01', longitude: '55.27', est_siege: false, etat_administratif: 'A', liste_enseignes: ['ANTENNE OUEST'], libelle_commune: 'SAINT-PAUL' },
      { siret: '12345678900037', adresse: '3 RUE FERMEE 97410 SAINT-PIERRE', etat_administratif: 'F', libelle_commune: 'SAINT-PIERRE' },
      { siret: '99999999900011', adresse: 'AUTRE SOCIETE', etat_administratif: 'A' },
      { siret: '12345678900045', adresse: '4 RUE SANS GPS 97430 LE TAMPON', est_siege: false, etat_administratif: 'A', libelle_commune: 'LE TAMPON' },
    ],
  }],
};
// Comme l'annuaire réel : avec le SIREN, seul le siège « correspond » ; avec le nom, tous les établissements
// dont le nom correspond ; avec un SIRET, cet établissement seulement.
const ALL = FAKE.results[0].matching_etablissements;
const fetchImpl = async (url) => {
  const u = new URL(String(url));
  if (u.hostname.includes('recherche-entreprises')) {
    const text = u.searchParams.get('q');
    const r = { ...FAKE.results[0] };
    if (text === '123456789') r.matching_etablissements = [ALL[0]];
    else if (text === 'DEMO FORMATION') r.matching_etablissements = ALL.filter((e) => e.siret !== '12345678900045');
    else if (/^\d{14}$/.test(text)) r.matching_etablissements = ALL.filter((e) => e.siret === text);
    else return { ok: true, json: async () => ({ results: [] }) };
    return { ok: true, json: async () => ({ results: [r] }) };
  }
  if (u.hostname.includes('geopf') || u.hostname.includes('api-adresse')) return { ok: true, json: async () => ({ features: [{ geometry: { coordinates: [55.54, -21.27] } }] }) };
  throw new Error('réseau interdit en test');
};

test('établissements retrouvés par le SIREN : même SIREN, ouverts, choix de l\'administrateur', async (t) => {
  const server = createApp(openDb(':memory:'), { fetchImpl }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b && JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('POST', '/api/sites', { name: 'Siège', lat: -20.88, lng: 55.45, siret: '12345678900011' });
  const d = (await call('GET', '/api/sites/discover')).data;
  assert.equal(d.name, 'DEMO FORMATION');
  assert.deepEqual(d.establishments.map((e) => e.siret), ['12345678900011', '12345678900029'], 'recherche par le nom ; fermés et autres SIREN exclus');
  const d2 = (await call('GET', '/api/sites/discover?sirets=12345678900045,12345678900099')).data;
  assert.ok(d2.establishments.some((e) => e.siret === '12345678900045'), 'SIRET collé retrouvé');
  assert.deepEqual(d2.not_found, ['12345678900099']);
  assert.equal(d.establishments[0].already, true);
  assert.equal(d.establishments[1].name, 'ANTENNE OUEST — SAINT-PAUL');
  const r = (await call('POST', '/api/sites/import', { sirets: ['12345678900029', '12345678900045', '99999999900011'] })).data;
  assert.equal(r.created, 2);
  const sites = (await call('GET', '/api/sites')).data;
  assert.equal(sites.length, 3);
  assert.equal(sites.find((s) => s.siret === '12345678900045').lat, -21.27, 'position retrouvée depuis l\'adresse');
});

test('import des salariés depuis un tableau : aperçu, erreurs expliquées, création et mise à jour', async (t) => {
  const server = createApp(openDb(':memory:'), { fetchImpl }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, ct = 'application/json') => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': ct, Cookie: cookie }, body: b === undefined ? undefined : (ct === 'application/json' ? JSON.stringify(b) : b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.match((await call('GET', '/api/employees/import/template.csv')).data, /Nom;Prénom;Poste/);
  const csv = '﻿Nom;Prénom;Poste;Type de contrat;Date d\'entrée;Date de fin de contrat;Heures hebdomadaires;Salaire brut;E-mail pro;Remarques\n'
    + 'Hoarau;Léa;Chargée RH;CDI;06/01/2025;CDI;35h;2 100,50;lea@pro.re;x\n'
    + 'Payet;Kévin;Commercial;Apprentissage;2025-09-01;31 août 2027;35;1150;;\n'
    + 'Grondin;Inès;Accueil;CDD;01/02/2026;;35;;;\n'
    + 'Sans;Date;Accueil;CDI;;;35;;;\n'
    + 'A;C;Responsable RH;CDI;01/01/2024;;35;;;\n';
  const p = (await call('POST', '/api/employees/import', csv, 'text/csv')).data;
  assert.deepEqual(p.summary, { create: 3, update: 1, unchanged: 0, skipped: 1 });
  assert.ok(p.columns.some((c) => c.field === 'Date de fin' && c.header === 'Date de fin de contrat'));
  assert.deepEqual(p.ignored_columns, ['Remarques']);
  assert.match(p.rows.find((r) => r.last_name === 'Grondin').warnings[0], /date de fin à compléter/);
  assert.match(p.rows.find((r) => r.last_name === 'Sans').errors[0], /date d'entrée/);
  const r = (await call('POST', `/api/employees/import/${p.token}/apply`)).data;
  assert.deepEqual(r, { created: 3, updated: 1 });
  const emps = (await call('GET', '/api/employees')).data;
  const lea = emps.find((e) => e.last_name === 'Hoarau');
  assert.equal(lea.base_salary_cents, 210050); assert.equal(lea.start_date, '2025-01-06'); assert.equal(lea.email_pro, 'lea@pro.re');
  assert.equal(emps.find((e) => e.last_name === 'Payet').contract_type, 'APPRENTISSAGE');
  assert.equal(emps.find((e) => e.last_name === 'Payet').end_date, '2027-08-31');
  assert.equal(lea.end_date, null); assert.equal(lea.weekly_hours, 35);
  assert.equal(emps.length, 4, 'pas de doublon pour la fiche existante');
});
