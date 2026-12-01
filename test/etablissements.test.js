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
const fetchImpl = async (url) => {
  const u = String(url);
  if (u.includes('recherche-entreprises')) { assert.ok(u.includes('q=123456789')); return { ok: true, json: async () => FAKE }; }
  if (u.includes('geocodage') || u.includes('api-adresse')) return { ok: true, json: async () => ({ features: [{ geometry: { coordinates: [55.54, -21.27] } }] }) };
  throw new Error('réseau interdit en test');
};

test('établissements retrouvés par le SIREN : même SIREN, ouverts, choix de l\'administrateur', async (t) => {
  const server = createApp(openDb(':memory:'), { fetchImpl }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b && JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'motdepasse123' });
  await call('POST', '/api/sites', { name: 'Siège', lat: -20.88, lng: 55.45, siret: '12345678900011' });
  const d = (await call('GET', '/api/sites/discover')).data;
  assert.equal(d.name, 'DEMO FORMATION');
  assert.deepEqual(d.establishments.map((e) => e.siret), ['12345678900011', '12345678900029', '12345678900045'], 'fermés et autres SIREN exclus');
  assert.equal(d.establishments[0].already, true);
  assert.equal(d.establishments[1].name, 'ANTENNE OUEST — SAINT-PAUL');
  const r = (await call('POST', '/api/sites/import', { sirets: ['12345678900029', '12345678900045', '99999999900011'] })).data;
  assert.equal(r.created, 2);
  const sites = (await call('GET', '/api/sites')).data;
  assert.equal(sites.length, 3);
  assert.equal(sites.find((s) => s.siret === '12345678900045').lat, -21.27, 'position retrouvée depuis l\'adresse');
});
