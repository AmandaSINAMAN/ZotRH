'use strict';
process.env.ZOTRH_DATA_KEY = 'd'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('QR code de site + position, badgeage sur le lieu d\'un événement proposé et accepté (6 pointages)', async (t) => {
  let NOW = new Date('2026-12-01T07:58:00+04:00');
  const fakeGeo = async (url) => ({ ok: true, json: async () => ({ features: [{ properties: { label: 'Domaine des Palmiers, Sainte-Marie', context: '974, La Réunion' }, geometry: { coordinates: [55.55, -20.90] } }] }), url });
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => NOW, fetchImpl: fakeGeo }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (m, u, b) => {
      const r = await fetch(base + u, { method: m, redirect: 'manual', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
      const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      const type = r.headers.get('content-type') || '';
      return { status: r.status, data: type.includes('json') ? await r.json() : await r.text(), headers: r.headers };
    };
  };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'D', siret: '12345678900052', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await admin('PUT', '/api/company', { geoloc_mode: 'required', qr_mode: 'required' });
  const site = (await admin('POST', '/api/sites', { name: 'Nord', lat: -20.8957, lng: 55.5492, radius_m: 150 })).data;
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'H', start_date: '2026-01-05' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await admin('POST', '/api/shifts', { employee_id: L.id, date: '2026-12-01', start_time: '08:00', end_time: '15:00', break_minutes: 60, site_id: site.id });
  await admin('POST', '/api/shifts/publish', { week: '2026-12-01' });
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });

  // Affiche : réservée à l'administrateur
  let r = await admin('GET', `/api/sites/${site.id}/qr-poster`);
  assert.equal(r.status, 200); assert.match(r.data, /<svg/); assert.match(r.data, /Pointeuse/);
  assert.equal((await lea('GET', `/api/sites/${site.id}/qr-poster`)).status, 403);
  const sec = db.prepare('SELECT qr_secret FROM sites WHERE id = ?').get(site.id).qr_secret;
  const token = `${site.id}.${crypto.createHmac('sha256', sec).update(`zotrh-site:${site.id}`).digest('base64url').slice(0, 22)}`;
  r = await lea('GET', `/q/${token}`);
  assert.equal(r.status, 302); assert.match(r.headers.get('location'), /\?qr=.*#\/badger/);

  const onSite = { lat: -20.8958, lng: 55.5493, accuracy: 10 };
  r = await lea('POST', '/api/punch', onSite);
  assert.equal(r.status, 400, 'QR obligatoire sur site'); assert.match(r.data.error, /QR code/);
  r = await lea('POST', '/api/punch', { lat: -21.3393, lng: 55.4781, accuracy: 10, qr: token });
  assert.equal(r.status, 400, 'photo du QR utilisée ailleurs'); assert.match(r.data.error, /scanné à/);
  r = await lea('POST', '/api/punch', { ...onSite, qr: 'x' });
  assert.equal(r.status, 400);
  r = await lea('POST', '/api/punch', { ...onSite, qr: token });
  assert.equal(r.status, 201); assert.equal(r.data.method, 'qr+gps'); assert.equal(r.data.punch.site_id, site.id);
  for (const hm of ['12:00', '13:00', '15:00']) { NOW = new Date(`2026-12-01T${hm}:00+04:00`); r = await lea('POST', '/api/punch', { ...onSite, qr: token }); assert.equal(r.status, 201); }

  // Événement professionnel proposé par la salariée, lieu trouvé par la recherche d'adresse
  const geo = (await lea('GET', '/api/geocode?q=Domaine des Palmiers')).data;
  assert.equal(geo[0].label, 'Domaine des Palmiers, Sainte-Marie');
  r = await lea('POST', '/api/shifts/propose', { date: '2026-12-01', start_time: '17:00', end_time: '22:00', label: 'Soirée MEDEF', address: geo[0].label, lat: geo[0].lat, lng: geo[0].lng });
  assert.equal(r.status, 201); assert.equal(r.data.published, 0);
  const prop = r.data;
  assert.ok((await lea('GET', '/api/shifts?week=2026-12-01')).data.rows[0].shifts.some((s) => s.id === prop.id), 'la salariée voit sa proposition');
  NOW = new Date('2026-12-01T17:03:00+04:00');
  r = await lea('POST', '/api/punch', { lat: -20.9001, lng: 55.5502, accuracy: 15 });
  assert.equal(r.status, 400, 'pas encore accepté : pas de badgeage hors site');
  assert.equal((await admin('GET', '/api/shifts/proposals')).data.length, 1);
  await admin('POST', `/api/shifts/${prop.id}/approve`);
  assert.equal((await lea('DELETE', `/api/shifts/${prop.id}`)).status, 403, 'accepté : la salariée ne peut plus le retirer');
  r = await lea('POST', '/api/punch', { lat: -20.9001, lng: 55.5502, accuracy: 15 });
  assert.equal(r.status, 201); assert.equal(r.data.punch.place_label, 'Soirée MEDEF'); assert.equal(r.data.punch.shift_id, prop.id);
  NOW = new Date('2026-12-01T22:01:00+04:00');
  r = await lea('POST', '/api/punch', { lat: -20.9001, lng: 55.5502, accuracy: 15 });
  assert.equal(r.status, 201); assert.equal(r.data.punch.type, 'out');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM punches WHERE employee_id = ?').get(L.id).n, 6);
  const day = (await lea('GET', '/api/attendance?week=2026-12-01')).data.rows[0].days[1];
  assert.equal(day.planned_minutes, 360 + 300);

  // Régénérer le QR code rend l'ancienne affiche inutilisable
  await admin('POST', `/api/sites/${site.id}/qr/rotate`);
  NOW = new Date('2026-12-02T08:00:00+04:00');
  r = await lea('POST', '/api/punch', { ...onSite, qr: token });
  assert.equal(r.status, 400);
});
