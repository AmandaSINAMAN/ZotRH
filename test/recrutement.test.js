'use strict';
process.env.ZOTRH_DATA_KEY = 'd0'.repeat(32);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('recrutement et plan de formation', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-recru-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00'), noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const url = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type, headers = {}) => { const r = await fetch(url + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie, ...headers }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; const ct = r.headers.get('content-type') || ''; return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; };
  const pub = async (m, u, b, type, headers = {}) => { const r = await fetch(url + u, { method: m, headers: { 'Content-Type': type || 'application/json', ...headers }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });

  // Poste, annonce
  const o = (await call('POST', '/api/recrutement/offres', { title: 'Formateur anglais', contract_type: 'CDD', start_date: '2027-01-04', hours: 24, description: 'Animer les cours', published: true })).data;
  assert.match((await call('GET', `/api/recrutement/offres/${o.id}/annonce`)).data.text, /Formateur anglais \(H\/F\)[\s\S]*CDD[\s\S]*24 h/);
  // Page Carrières : désactivée puis activée
  let d = (await call('GET', '/api/recrutement')).data;
  assert.equal(d.careers.enabled, false);
  await call('PUT', '/api/recrutement/carrieres', { enabled: true, intro: 'Centre de formation' });
  d = (await call('GET', '/api/recrutement')).data;
  const tok = d.careers.url.split('c=')[1];
  const page = (await pub('GET', `/api/public/carrieres/${tok}`)).data;
  assert.equal(page.offers.length, 1); assert.equal(page.company, 'Démo');
  assert.equal((await pub('GET', '/api/public/carrieres/inconnu1234567')).status, 404);
  // Candidature publique avec CV
  assert.equal((await pub('POST', `/api/public/carrieres/${tok}/candidature`, { first_name: 'Noé', last_name: 'T', email: 'noe@x.re' })).status, 400, 'consentement obligatoire');
  const cand = (await pub('POST', `/api/public/carrieres/${tok}/candidature`, { offer_id: o.id, first_name: 'Noé', last_name: 'Técher', email: 'noe@x.re', message: 'Motivé', consent: true, mention: 'Lu et approuvé' })).data;
  assert.equal((await pub('POST', `/api/public/carrieres/${tok}/candidature/${cand.id}/cv`, Buffer.from('%PDF-1.4 cv'), 'application/pdf', { 'X-Upload': 'faux' })).status, 403);
  assert.equal((await pub('POST', `/api/public/carrieres/${tok}/candidature/${cand.id}/cv?name=cv.pdf`, Buffer.from('%PDF-1.4 cv'), 'application/pdf', { 'X-Upload': cand.upload })).status, 200);
  // Robot (champ piège) : ignoré
  await pub('POST', `/api/public/carrieres/${tok}/candidature`, { first_name: 'Bot', last_name: 'Bot', email: 'b@b.re', consent: true, mention: 'Lu et approuvé', website: 'http://spam' });
  d = (await call('GET', '/api/recrutement')).data;
  assert.equal(d.candidates.length, 1); assert.equal(d.candidates[0].has_cv, true); assert.equal(d.candidates[0].source, 'site');
  const det = (await call('GET', `/api/recrutement/candidats/${cand.id}`)).data;
  assert.equal(det.message, 'Motivé');
  assert.equal((await call('GET', `/api/recrutement/candidats/${cand.id}/cv`)).data.toString(), '%PDF-1.4 cv');
  await call('PUT', `/api/recrutement/candidats/${cand.id}`, { stage: 'entretien', rating: 4, interview_at: '2026-12-15T10:00', notes: 'Bonne expérience' });
  // Réponse négative à un autre candidat (texte à copier sans e-mails)
  const c2 = (await call('POST', '/api/recrutement/candidats', { first_name: 'Paul', last_name: 'D', email: 'p@x.re', offer_id: o.id })).data;
  const rep = (await call('POST', `/api/recrutement/candidats/${c2.id}/reponse`, { send: true })).data;
  assert.equal(rep.emailed, false); assert.match(rep.text, /suite favorable/);
  // Embauche : fiche créée, poste pourvu
  const h = (await call('POST', `/api/recrutement/candidats/${cand.id}/embaucher`, { start_date: '2027-01-04' })).data;
  const emp = (await call('GET', '/api/employees')).data.find((e) => e.id === h.employee_id);
  assert.equal(emp.job_title, 'Formateur anglais'); assert.equal(emp.contract_type, 'CDD'); assert.equal(emp.weekly_hours, 24);
  assert.equal((await call('GET', '/api/recrutement')).data.offers[0].status, 'pourvu');
  // Effacement automatique après 2 ans
  db.prepare("UPDATE candidates SET updated_at = datetime('now', '-800 days') WHERE id = ?").run(c2.id);
  assert.ok(!(await call('GET', '/api/recrutement')).data.candidates.some((x) => x.id === c2.id));

  // Plan de formation : besoin SST détecté, action réalisée → Suivi RH
  await call('POST', `/api/suivi/${h.employee_id}/records`, { kind: 'training', category: 'sst', title: 'SST', date: '2024-12-01' });
  let f = (await call('GET', '/api/formation')).data;
  const need = f.besoins.find((b) => b.employee_id === h.employee_id && b.category === 'mac_sst');
  assert.ok(need, JSON.stringify(f.besoins)); assert.match(need.reason, /SST/);
  const a = (await call('POST', '/api/formation', { title: 'MAC SST', category: 'mac_sst', nature: 'obligatoire', start_date: '2026-12-08', end_date: '2026-12-08', hours: 7, cost: '180', funding: 'opco', participants: [h.employee_id] })).data;
  f = (await call('GET', '/api/formation')).data;
  assert.ok(!f.besoins.some((b) => b.employee_id === h.employee_id && b.category === 'mac_sst'), 'besoin couvert par une action prévue');
  assert.equal(f.totals.cout_prevu, 18000); assert.equal(f.totals.heures, 7);
  assert.equal((await call('POST', `/api/formation/${a.id}/realiser`, { date: '2099-01-01' })).status, 400);
  assert.equal((await call('POST', `/api/formation/${a.id}/realiser`, { date: '2026-12-08' })).data.presents, 1);
  const suivi = (await call('GET', `/api/suivi/${h.employee_id}`)).data;
  assert.ok(suivi.records.some((r) => r.kind === 'training' && r.category === 'mac_sst' && r.date === '2026-12-08'));
  assert.equal((await call('DELETE', `/api/formation/${a.id}`)).status, 400, 'action réalisée conservée');
  const csv = (await call('GET', '/api/formation/export.csv')).data.toString();
  assert.match(csv, /MAC SST/);
});
