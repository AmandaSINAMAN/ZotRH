'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('reprise : colonnes Excel conservées, documents rangés qui complètent la fiche', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-rep-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, ct = 'application/json') => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': ct, Cookie: cookie }, body: b === undefined ? undefined : (ct === 'application/json' ? JSON.stringify(b) : b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const csv = 'Nom;Prénom;Date d\'entrée;Date de naissance;Téléphone personnel;Mutuelle;Droit à l\'image;Visite médicale;Permis B;Taille de tee-shirt\n'
    + 'Hoarau;Léa;06/01/2025;12/05/1998;0692 11 22 33;Dispense;Oui;Fait;Oui;M\n';
  const p = (await call('POST', '/api/employees/import', csv, 'text/csv')).data;
  assert.deepEqual(p.ignored_columns, ['Permis B', 'Taille de tee-shirt']);
  assert.equal(p.kept_in_notes, 2);
  await call('POST', `/api/employees/import/${p.token}/apply`);
  const lea = db.prepare("SELECT * FROM employees WHERE last_name = 'Hoarau'").get();
  assert.equal(lea.birth_date, '1998-05-12'); assert.equal(lea.mutuelle, 'dispense'); assert.equal(lea.image_rights, 'ok');
  assert.match(lea.personal_contact, /0692 11 22 33/);
  assert.equal(db.prepare("SELECT details FROM employee_records WHERE employee_id = ? AND kind = 'note'").get(lea.id).details, 'Permis B : Oui\nTaille de tee-shirt : M');
  // Annuaire : jamais de coordonnées personnelles
  assert.ok(!JSON.stringify((await call('GET', '/api/annuaire')).data).includes('0692 11 22 33'));
  // Attestation de visite médicale : rattachée par le nom du fichier, date lue dans le document
  const doc = await PDFDocument.create(); const f = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage().drawText('Attestation de suivi individuel de l\'etat de sante - visite du 14/03/2025', { x: 40, y: 700, size: 12, font: f });
  const pdf = Buffer.from(await doc.save());
  const r = (await call('POST', `/api/import/document?filename=${encodeURIComponent('Visite medicale HOARAU Lea.pdf')}`, pdf, 'application/pdf')).data;
  assert.equal(r.stored, true); assert.equal(r.kind, 'medecine');
  assert.match(r.filled[0], /14\/03\/2025/);
  assert.equal(db.prepare('SELECT medical_visit_date FROM employees WHERE id = ?').get(lea.id).medical_visit_date, '2025-03-14');
});
