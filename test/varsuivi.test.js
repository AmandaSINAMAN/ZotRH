'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('préparation de la paie : éléments, vérification, transmission, rectificatif, reprise dans la paie', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-vs-'));
  process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, data: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', base_salary: '2000', matricule: '000020' })).data;
  const P = '2026-11';
  let d = (await call('GET', `/api/varsuivi/${P}`)).data;
  assert.equal(d.status, 'open'); assert.equal(d.rows.length, 2);
  assert.ok(d.rows.find((r) => r.employee_id !== L.id).blockers.some((b) => /matricule/.test(b.text)));
  assert.equal((await call('POST', `/api/varsuivi/${P}/items`, { employee_id: L.id, kind: 'prime', value: '' })).status, 400);
  await call('POST', `/api/varsuivi/${P}/items`, { employee_id: L.id, kind: 'prime', label: 'Prime exceptionnelle', value: '150,50' });
  await call('POST', `/api/varsuivi/${P}/items`, { employee_id: L.id, kind: 'commentaire', comment: 'Mutuelle à arrêter fin du mois' });
  await call('PUT', `/api/varsuivi/${P}/check`, { employee_id: L.id, checked: true });
  d = (await call('GET', `/api/varsuivi/${P}`)).data;
  const lea = d.rows.find((r) => r.employee_id === L.id);
  assert.equal(lea.checked, true); assert.equal(lea.items.length, 2);
  // Repris dans la paie à blanc
  const slip = (await call('PUT', `/api/paie/${P}/${L.id}`, { vars: { reset: true } })).data;
  assert.deepEqual(slip.vars.items.map((i) => [i.code, i.treatment, i.value]), [['prime', 'brut', 150.5]]);
  // Transmission : fichier Excel, mois figé
  assert.equal((await call('POST', `/api/varsuivi/${P}/status`, { status: 'received' })).status, 400);
  await call('POST', `/api/varsuivi/${P}/status`, { status: 'verified' });
  const s1 = (await call('POST', `/api/varsuivi/${P}/send`)).data;
  assert.equal(s1.version, 1); assert.equal(s1.rectificatif, false);
  const f = await call('GET', `/api/varsuivi/${P}/file`);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(f.data);
  const txt = JSON.stringify(wb.worksheets[0].getSheetValues());
  assert.ok(txt.includes('000020') && txt.includes('150.5') && txt.includes('Mutuelle à arrêter'));
  assert.equal((await call('POST', `/api/varsuivi/${P}/send`)).status, 400, 'rien de changé');
  // Correction après transmission : rectificatif
  await call('POST', `/api/varsuivi/${P}/items`, { employee_id: L.id, kind: 'frais', value: 42 });
  d = (await call('GET', `/api/varsuivi/${P}`)).data;
  assert.equal(d.changed_since_sent, true);
  assert.equal(d.rows.find((r) => r.employee_id === L.id).items.find((i) => i.kind === 'frais').after_sent, 1);
  const s2 = (await call('POST', `/api/varsuivi/${P}/send`)).data;
  assert.equal(s2.rectificatif, true);
  await call('POST', `/api/varsuivi/${P}/status`, { status: 'received' });
  d = (await call('GET', `/api/varsuivi/${P}`)).data;
  assert.equal(d.status, 'received'); assert.equal(d.history[0].version, 2);
});

test('paie par l\'Urssaf (TTS / TESE) : une fiche par salarié dans le récapitulatif', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-vs2-'));
  process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, data: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await call('PUT', '/api/company', { payroll_mode: 'autre' })).status, 400);
  await call('PUT', '/api/company', { payroll_mode: 'urssaf' });
  assert.equal((await call('GET', '/api/me')).data.company.payroll_mode, 'urssaf');
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  await call('POST', '/api/varsuivi/2026-11/items', { employee_id: L.id, kind: 'prime', label: 'Prime de Noël', value: 100 });
  await call('POST', '/api/varsuivi/2026-11/status', { status: 'verified' });
  await call('POST', '/api/varsuivi/2026-11/send');
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await call('GET', '/api/varsuivi/2026-11/file')).data);
  const sheet = wb.worksheets.find((w) => w.name.includes('HOARAU'));
  assert.ok(sheet, 'fiche du salarié');
  assert.ok(JSON.stringify(sheet.getSheetValues()).includes('Prime de Noël'));
});

test('catalogue des éléments de paie de l\'entreprise : activer, régler, créer', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', base_salary: '2000' })).data;
  let cat = (await call('GET', '/api/payitems')).data.items;
  assert.ok(cat.find((x) => x.code === 'prime_objectifs').enabled);
  assert.ok(!cat.find((x) => x.code === 'treizieme').enabled);
  assert.equal((await call('POST', '/api/varsuivi/2026-11/items', { employee_id: L.id, kind: 'inexistant', value: 2000 })).status, 400, 'élément inconnu');
  const enabled = [...cat.filter((x) => x.enabled).map((x) => x.code), 'treizieme', 'panier'];
  cat = (await call('PUT', '/api/payitems', { enabled, params: { panier: { unit_value: '7,30' } }, custom: [{ label: 'Prime de jury CCN 1516', treatment: 'brut', unit: '€' }] })).data.items;
  const perso = cat.find((x) => x.custom);
  assert.ok(perso.enabled && perso.code.startsWith('perso_'));
  assert.equal(cat.find((x) => x.code === 'panier').unit_value, 7.3);
  await call('POST', '/api/varsuivi/2026-11/items', { employee_id: L.id, kind: 'treizieme', value: 2000 });
  await call('POST', '/api/varsuivi/2026-11/items', { employee_id: L.id, kind: perso.code, value: 80 });
  await call('POST', '/api/varsuivi/2026-11/items', { employee_id: L.id, kind: 'panier', value: 10 });
  const slip = (await call('PUT', `/api/paie/2026-11/${L.id}`, { vars: { reset: true } })).data;
  const gross = slip.gross.map((g) => g.label);
  assert.ok(gross.includes('Treizième mois') && gross.includes('Prime de jury CCN 1516'));
  assert.equal(slip.totals.expenses, 73);
});

test('variables : transmettre sans les heures badgées, ou suivi interne sans transmission', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-vs3-'));
  process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, data: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2025-01-06', base_salary: '2000', matricule: '000021' });
  const P = '2026-10';
  // Suivi interne : pas de transmission, pas d'alerte « matricule manquant »
  assert.equal((await call('PUT', '/api/company', { var_share: 'internal' })).status, 200);
  const d = (await call('GET', `/api/varsuivi/${P}`)).data;
  assert.equal(d.var_share, 'internal');
  assert.ok(!d.rows.some((r) => r.blockers.some((b) => /matricule/.test(b.text))));
  assert.equal((await call('POST', `/api/varsuivi/${P}/status`, { status: 'verified' })).status, 200);
  assert.equal((await call('POST', `/api/varsuivi/${P}/send`)).status, 400);
  // Sans les heures : le fichier n'a plus la colonne « Heures travaillées »
  await call('PUT', '/api/company', { var_share: 'no_hours' });
  assert.equal((await call('POST', `/api/varsuivi/${P}/send`)).status, 200);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await call('GET', `/api/varsuivi/${P}/file`)).data);
  const head = wb.getWorksheet('Variables').getRow(4).values.join('|');
  assert.ok(!/Heures travaillées|HS 25/.test(head));
  assert.ok(/CP pris/.test(head));
});
