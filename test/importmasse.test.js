'use strict';
process.env.ZOTRH_DATA_KEY = 'b2'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');
const ExcelJS = require('exceljs');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function pdf(lines) {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const p = d.addPage();
  lines.forEach((l, i) => p.drawText(l, { x: 40, y: 780 - i * 16, size: 11, font: f }));
  return Buffer.from(await d.save());
}
async function docx(text) {
  const z = new JSZip();
  z.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`);
  return z.generateAsync({ type: 'nodebuffer' });
}

test('import de dossiers : salarié reconnu par le dossier, sous-dossiers, formats, doublons, fiche complétée ; inventaire du matériel', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-imp-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, filename, p, extra = '') => call('POST', `/api/import/fichier?filename=${encodeURIComponent(filename)}&path=${encodeURIComponent(p)}${extra}`, buf, 'application/octet-stream');
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2024-01-08' })).data;
  const K = (await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-03-03' })).data;

  // Bulletin dans « Dossiers/HOARAU Léa/Paie » : salarié reconnu par le dossier, classification lue, sous-dossier conservé
  const slip = await pdf(['BULLETIN DE PAIE - novembre 2025', 'Emploi : Formatrice', 'Classification : B1  Coefficient 250']);
  let r = (await up(slip, 'scan_0012.pdf', 'Dossiers/HOARAU Léa/Paie/scan_0012.pdf')).data;
  assert.equal(r.stored, true); assert.equal(r.employee_id, L.id); assert.match(r.method, /dossier/); assert.equal(r.kind, 'bulletin'); assert.equal(r.folder, null); // bulletins : rangement automatique « Bulletins de paie / année »
  assert.ok(r.filled.some((f) => /classification « B1 »/.test(f)));
  // Même fichier déposé une seconde fois (mêmes octets) : doublon
  r = (await up(slip, 'scan_0012.pdf', 'Dossiers/HOARAU Léa/Paie/scan_0012.pdf')).data;
  assert.equal(r.duplicate, true);
  // Attestation SST en Word, visite médicale en PDF : Suivi RH et fiche complétés
  r = (await up(await docx('Attestation de formation Sauveteur Secouriste du Travail (SST) du 12/03/2025'), 'attestation SST.docx', 'Dossiers/Payet Kévin/Formations/attestation SST.docx')).data;
  assert.equal(r.stored, true); assert.equal(r.employee_id, K.id); assert.equal(r.kind, 'formation');
  assert.ok(r.filled.some((f) => /formation SST du 12\/03\/2025/.test(f)), JSON.stringify(r));
  r = (await up(await pdf(['Attestation de suivi individuel', 'Visite du 15/04/2025']), 'visite medicale.pdf', 'Dossiers/Payet Kévin/visite medicale.pdf')).data;
  assert.ok(r.filled.some((f) => /visite médicale du 15\/04\/2025/.test(f)));
  // DPAE au nom anonyme : le contenu cite la médecine du travail, mais c'est bien une DPAE (pas de date de visite inventée)
  const dpaeTxt = ['URSSAF - Accusé de réception', 'Déclaration préalable à l\'embauche', 'Service de médecine du travail informé', 'Embauche du 08/01/2024'];
  r = (await up(await pdf(dpaeTxt), 'scan_0099.pdf', 'Dossiers/HOARAU Léa/scan_0099.pdf')).data;
  assert.equal(r.kind, 'dpae', JSON.stringify(r));
  assert.ok(!(r.filled || []).some((f) => /visite médicale/.test(f)));
  // DPAE déjà rangée à tort en « médecine du travail », avec une date de visite lue dedans : reclassée, date effacée
  const bad = await pdf(dpaeTxt);
  await call('POST', `/api/documents/upload?employee_id=${L.id}&kind=medecine&title=DPAE%20-%20exemple`, bad, 'application/pdf');
  await call('PUT', `/api/employees/${L.id}`, { medical_visit_date: '2024-01-08' });
  const rep = (await call('POST', '/api/documents/verification')).data;
  assert.ok(rep.fixed.dpae >= 1, JSON.stringify(rep.fixed));
  assert.deepEqual(rep.medical_to_check, ['Léa HOARAU']);
  assert.equal((await call('GET', '/api/employees')).data.find((x) => x.id === L.id).medical_visit_date, null);
  // Photo rattachée par le nom du fichier ; fichier non reconnu puis rangé à la main ; format refusé
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 1, 2, 3]);
  r = (await up(jpg, 'piece identite PAYET Kevin.jpg', 'piece identite PAYET Kevin.jpg')).data;
  assert.equal(r.employee_id, K.id);
  r = (await up(await pdf(['Document divers']), 'divers.pdf', 'Vrac/divers.pdf')).data;
  assert.equal(r.stored, false); assert.match(r.reason, /non reconnu/);
  r = (await up(await pdf(['Document divers']), 'divers.pdf', 'Vrac/divers.pdf', `&employee_id=${L.id}`)).data;
  assert.equal(r.stored, true);
  // Tout document est conservé (texte compris) ; seuls les programmes sont refusés
  assert.equal((await up(Buffer.from('bonjour'), 'notes.txt', 'Dossiers/HOARAU Léa/notes.txt')).data.stored, true);
  assert.match((await up(Buffer.from('MZ...'), 'setup.exe', 'Dossiers/HOARAU Léa/setup.exe')).data.reason, /refusé/);
  // Fiches et Suivi RH à jour
  const emps = (await call('GET', '/api/employees')).data;
  assert.equal(emps.find((e) => e.id === L.id).classification, 'B1');
  assert.equal(emps.find((e) => e.id === K.id).medical_visit_date, '2025-04-15');
  const suivi = (await call('GET', `/api/suivi/${K.id}`)).data;
  assert.ok(suivi.records.some((x) => x.kind === 'training' && x.category === 'sst' && x.date === '2025-03-12'));
  // La photo se télécharge comme une image
  const photoId = suivi.documents.find((d) => /identite/.test(d.title)).id;
  const dl = await fetch(`${base}/api/documents/${photoId}/file`, { headers: { Cookie: cookie } });
  assert.equal(dl.headers.get('content-type'), 'image/jpeg');

  // Archive ZIP : dossiers à l'intérieur, formats supplémentaires (HEIC, ODT) ; journal des imports
  const z = new JSZip();
  z.file('Dossiers/HOARAU Léa/Mutuelle/attestation mutuelle.pdf', await pdf(['Attestation de mutuelle']));
  z.file('Dossiers/HOARAU Léa/photo identite.heic', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(16)]));
  z.file('Dossiers/HOARAU Léa/notes.odt', Buffer.concat([Buffer.from('PK'), Buffer.alloc(30)]));
  z.file('Dossiers/Inconnu Personne/cv.pdf', await pdf(['CV']));
  z.file('__MACOSX/._x', 'ignored');
  const zr = (await up(await z.generateAsync({ type: 'nodebuffer' }), 'export.zip', 'export.zip', '&batch=test1')).data;
  assert.equal(zr.zip, true); assert.equal(zr.results.length, 4);
  assert.equal(zr.results.filter((x) => x.stored).length, 3, JSON.stringify(zr.results));
  assert.match(zr.results.find((x) => !x.stored).reason, /non reconnu/);
  const j = (await call('GET', '/api/import/journal')).data;
  const b = j.batches.find((x) => x.batch === 'test1');
  assert.equal(b.n, 4); assert.equal(b.ranges, 3); assert.equal(b.a_rattacher, 1);
  assert.ok(j.rows.some((x) => x.result === 'doublon'), 'doublon du début journalisé');

  // Nom d'origine conservé tel quel (tirets bas, accents) et rendu au téléchargement
  r = (await up(await pdf(['Avenant']), 'Avenant_n°2-2024 été.pdf', 'Dossiers/HOARAU Léa/Avenant_n°2-2024 été.pdf')).data;
  const doc = (await call('GET', `/api/suivi/${L.id}`)).data.documents.find((d) => d.id === r.document_id);
  assert.equal(doc.title, 'Avenant_n°2-2024 été');
  const dl2 = await fetch(`${base}/api/documents/${r.document_id}/file`, { headers: { Cookie: cookie } });
  assert.match(dl2.headers.get('content-disposition'), new RegExp(`filename\\*=UTF-8''${encodeURIComponent('Avenant_n°2-2024 été.pdf').replace(/[()*]/g, '\\$&')}`));
  // ZIP créé sous Windows (noms en page de code DOS) : accents rétablis ; dossier au prénom seul
  const zw = new JSZip();
  zw.file('Kévin/Visite médicale.pdf', await pdf(['Visite']), { createFolders: false });
  const zwb = await zw.generateAsync({ type: 'nodebuffer', encodeFileName: (n) => Buffer.from(n.replace(/é/g, '\x82'), 'latin1') });
  const zwr = (await up(zwb, 'win.zip', 'win.zip')).data;
  assert.equal(zwr.results[0].stored, true, JSON.stringify(zwr.results)); assert.equal(zwr.results[0].employee_id, K.id);
  assert.equal(zwr.results[0].filename, 'Visite médicale.pdf');

  // Remise à zéro : documents importés retirés (fichiers chiffrés compris), journal vidé, confirmation exigée
  // Documents importés avec une ancienne version (pas encore marqués) : retrouvés par l'historique
  db.prepare('UPDATE documents SET imported = 0').run();
  db.exec('DELETE FROM import_log');
  const before = (await call('GET', '/api/import/documents')).data;
  assert.ok(before.imported >= 8, JSON.stringify(before));
  assert.equal((await call('POST', '/api/import/documents/supprimer', { scope: 'importes', confirm: 'oui' })).status, 400);
  const purged = (await call('POST', '/api/import/documents/supprimer', { scope: 'importes', confirm: 'supprimer' })).data;
  assert.equal(purged.deleted, before.imported);
  const after = (await call('GET', '/api/import/documents')).data;
  assert.equal(after.imported, 0); assert.equal(after.all, before.all - before.imported);
  assert.equal((await call('GET', '/api/import/journal')).data.rows.length, 0);
  assert.ok(!(await call('GET', `/api/suivi/${K.id}`)).data.records.some((x) => x.category === 'sst'), 'SST repris du document retiré');
  // « Tous les documents » + option fiches : salaire lu automatiquement vidé, salaire saisi à la main gardé
  db.prepare("UPDATE employees SET base_salary_cents = 199900, base_salary_src = ? WHERE id = ?").run(JSON.stringify({ how: 'lecture' }), K.id);
  const manual = db.prepare('SELECT id FROM employees WHERE id != ? LIMIT 1').get(K.id);
  if (manual) db.prepare('UPDATE employees SET base_salary_cents = 210000, base_salary_src = NULL WHERE id = ?').run(manual.id);
  const all = (await call('POST', '/api/import/documents/supprimer', { scope: 'tous', confirm: 'SUPPRIMER', fiches: true })).data;
  assert.equal(all.salaries_cleared, 1);
  assert.equal(typeof all.ibans_cleared, 'number');
  assert.equal(db.prepare('SELECT base_salary_cents AS v FROM employees WHERE id = ?').get(K.id).v, null);
  if (manual) assert.equal(db.prepare('SELECT base_salary_cents AS v FROM employees WHERE id = ?').get(manual.id).v, 210000);
  assert.equal((await call('GET', '/api/import/documents')).data.all, 0);
  // Réimport possible (plus de doublon)
  assert.equal((await up(slip, 'scan_0012.pdf', 'Dossiers/HOARAU Léa/Paie/scan_0012.pdf')).data.stored, true);

  // Inventaire du matériel existant (Excel)
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Matériel');
  ws.addRow(['Suivi du matériel']); ws.addRow(['Salarié', 'Matériel', 'N° de série', 'Remis le', 'Valeur', 'Restitué le']);
  ws.addRow(['HOARAU Léa', 'Ordinateur portable Dell', 'SN123', '08/01/2024', '850', '']);
  ws.addRow(['Payet Kévin', 'Téléphone Samsung', 'IMEI9', new Date(Date.UTC(2025, 2, 3)), '', '15/11/2026']);
  ws.addRow(['Inconnu Jean', 'Badge', '', '', '', '']);
  const m = (await call('POST', '/api/materiel/import', Buffer.from(await wb.xlsx.writeBuffer()), 'application/octet-stream')).data;
  assert.equal(m.created, 2); assert.equal(m.skipped.length, 1);
  const inv = (await call('GET', '/api/materiel')).data.items;
  const pc = inv.find((x) => x.ref === 'SN123'), tel = inv.find((x) => x.ref === 'IMEI9');
  assert.equal(pc.category, 'ordinateur'); assert.equal(pc.value, 850); assert.equal(pc.date, '2024-01-08'); assert.equal(pc.status, 'remis');
  assert.equal(tel.category, 'telephone'); assert.equal(tel.status, 'restitue'); assert.equal(tel.returned_at, '2026-11-15');
  assert.equal((await call('POST', '/api/materiel/import', Buffer.from(await wb.xlsx.writeBuffer()), 'application/octet-stream')).data.created, 0, 'pas de doublon');
});
