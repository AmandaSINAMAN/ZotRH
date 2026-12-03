'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const ExcelJS = require('exceljs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('RGPD : registre pré-rempli, note d\'information ; coffre-fort vidé salarié par salarié', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-rgpd-')); process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:'), { noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r; };
  await call('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'rh@d.re', password: 'Zt-essai-2026!' });
  const r = await call('GET', '/api/rgpd/registre.xlsx');
  assert.equal(r.status, 200);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await r.arrayBuffer()));
  const ws = wb.getWorksheet('Registre des traitements');
  const names = []; ws.eachRow((row, n) => { if (n > 4) names.push(row.getCell(1).value); });
  assert.ok(names.includes('Paie et déclarations sociales') && names.includes('Temps de travail, badgeage et planning'));
  assert.ok(!names.includes('Recrutement') && !names.includes('Assistant RH (intelligence artificielle)'), 'options non utilisées absentes');
  // Note d'information dans la galerie, remplie avec la structure
  const pdf = await call('GET', '/api/modeles/preset/info_rgpd/apercu.pdf');
  assert.equal(pdf.status, 200); assert.match(pdf.headers.get('content-type'), /pdf/);
  // Point de conformité, demandes, violations
  let st = await (await call('GET', '/api/rgpd')).json();
  assert.ok(st.checks.find((c) => c.key === 'registre').ok, 'registre téléchargé');
  assert.ok(!st.checks.find((c) => c.key === 'contact').ok);
  await call('PUT', '/api/rgpd/reglages', { contact: 'Service RH, rh@d.re' });
  assert.equal((await call('POST', '/api/rgpd/items', { kind: 'demande', date: '2026-12-01', personne: 'Léa Hoarau', type: 'acces' })).status, 201);
  assert.equal((await call('POST', '/api/rgpd/items', { kind: 'violation', date: '2026-12-01', nature: 'E-mail mal adressé' })).status, 201);
  st = await (await call('GET', '/api/rgpd')).json();
  assert.ok(st.checks.find((c) => c.key === 'contact').ok); assert.equal(st.items.length, 2);
  // Suppression des documents d'un seul salarié
  const L = await (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2024-01-08' })).json();
  const K = await (await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2024-01-08' })).json();
  for (const [e, n] of [[L, 'a'], [L, 'b'], [K, 'c']]) await call('POST', `/api/import/fichier?filename=${n}.pdf&path=${encodeURIComponent(`${e.last_name} ${e.first_name}/${n}.pdf`)}`, Buffer.from(`%PDF-1.4 ${n}`), 'application/octet-stream');
  const p = await (await call('POST', '/api/import/documents/supprimer', { scope: 'tous', confirm: 'SUPPRIMER', employee_id: L.id })).json();
  assert.equal(p.deleted, 2); assert.equal(p.remaining, 0);
  const left = await (await call('GET', '/api/documents?scope=all')).json();
  assert.deepEqual(left.map((d) => d.employee_id), [K.id]);
  // Export des données d'un salarié (droit d'accès) : archive avec ses données et ses documents
  const z = await call('GET', `/api/rgpd/export/${K.id}`);
  assert.equal(z.status, 200);
  const JSZip = require('jszip'); const zip = await JSZip.loadAsync(Buffer.from(await z.arrayBuffer()));
  const data = JSON.parse(await zip.file('donnees.json').async('string'));
  assert.equal(data.fiche.last_name, 'Payet'); assert.equal(data.documents.length, 1);
  assert.equal(Object.keys(zip.files).filter((n) => n.startsWith('documents/') && !n.endsWith('/')).length, 1);
});
