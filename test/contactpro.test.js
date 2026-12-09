'use strict';
process.env.ZOTRH_DATA_KEY = 'c7'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('coordonnées pro : « non, pas de coordonnées pro » (stagiaire par défaut, modifiable, grille)', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const st = (await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Essai', start_date: '2026-11-03', end_date: '2027-01-30', contract_type: 'STAGE' })).data;
  const cdi = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2024-01-08', contract_type: 'CDI' })).data;
  assert.equal(st.no_pro_contact, 1, 'stagiaire sans coordonnées : coché d\'office');
  assert.equal(cdi.no_pro_contact, 0);
  // Choix « Oui » puis « Non » depuis la fiche (boutons radio : valeurs '0' / '1')
  let r = await call('PUT', `/api/employees/${st.id}`, { ...st, no_pro_contact: '0' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(db.prepare('SELECT no_pro_contact FROM employees WHERE id = ?').get(st.id).no_pro_contact, 0);
  await call('PUT', `/api/employees/${cdi.id}`, { ...cdi, no_pro_contact: '1' });
  assert.equal(db.prepare('SELECT no_pro_contact FROM employees WHERE id = ?').get(cdi.id).no_pro_contact, 1);
  // Grille de saisie rapide : la case « Aucune » est ignorée si un numéro est saisi
  r = await call('POST', '/api/employees/coordonnees', { rows: [{ id: st.id, phone_pro: '', email_pro: '', no_pro: true }, { id: cdi.id, phone_pro: '0262 12 34 56', email_pro: '', no_pro: true }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(db.prepare('SELECT no_pro_contact FROM employees WHERE id = ?').get(st.id).no_pro_contact, 1);
  assert.equal(db.prepare('SELECT no_pro_contact FROM employees WHERE id = ?').get(cdi.id).no_pro_contact, 0);
});
