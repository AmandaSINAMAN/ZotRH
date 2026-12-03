'use strict';
process.env.ZOTRH_DATA_KEY = 'e'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');
const { PDFDocument } = require('pdf-lib');
const M = require('../src/lib/modeles');
const Logo = require('../src/lib/logo');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

// Petite image PNG (1×1) pour le logo
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function docx(paragraphs) {
  const zip = new JSZip();
  const body = paragraphs.map(([style, text]) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`).join('');
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  zip.file('[Content_Types].xml', '<Types/>');
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('modèles : champs, mise en page, Word, logo', async () => {
  const f = M.fill('Bonjour {{prenom}} {{nom}}, poste {{poste}}, entrée le {{date_entree}} chez {{entreprise}}. {{inconnu}}', { e: { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' }, c: { name: 'Démo' }, today: '2026-12-02' });
  assert.equal(f.text, 'Bonjour Léa HOARAU, poste [à compléter], entrée le 06/01/2025 chez Démo. {{inconnu}}');
  assert.deepEqual(f.missing, ['Poste']);
  const pdf = await M.render({ title: 'Note de service', text: '# Objet\n**Important**\n- point un\n- point deux\n\nTexte avec l’apostrophe et œuvre à 10 €.', company: { name: 'Démo' } });
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1);
  const long = await M.render({ title: 'Règlement intérieur', text: M.REGLEMENT_INTERIEUR.repeat(3), company: { name: 'Démo' } });
  assert.ok((await PDFDocument.load(long)).getPageCount() >= 3);
  const text = await M.docxToText(await docx([['Heading1', 'Charte informatique'], [null, 'Le salarié {{prenom}} utilise le matériel.'], ['Heading2', 'Messagerie'], [null, 'Usage professionnel.']]));
  assert.equal(text, '# Charte informatique\nLe salarié {{prenom}} utilise le matériel.\n## Messagerie\nUsage professionnel.');
  assert.equal(Logo.imageType(PNG), 'image/png'); assert.equal(Logo.imageType(Buffer.from('GIF89a')), null);
  const stamped = await Logo.stamp(pdf, { bytes: PNG, mime: 'image/png' });
  assert.ok(stamped.length > pdf.length && stamped.includes(Buffer.from('/Image')));
});

test('modèles : règlement intérieur, envoi à signer, champs manquants, suivi, import, logo sur les documents', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-mod-'));
  process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; const ct = r.headers.get('content-type') || ''; return { status: r.status, headers: r.headers, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', job_title: 'Formatrice' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-03-03' })).data; // sans poste
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await lea('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });

  // Logo : refusé si ce n'est pas une image, puis enregistré
  assert.equal((await admin('POST', '/api/company/logo', Buffer.from('pas une image'), 'image/png')).status, 400);
  assert.equal((await admin('POST', '/api/company/logo', PNG, 'image/png')).status, 201);
  assert.equal((await admin('GET', '/api/company/logo')).headers.get('content-type'), 'image/png');
  assert.equal((await lea('GET', '/api/modeles')).status, 403);

  // Règlement intérieur depuis le modèle de départ
  const ri = (await admin('POST', '/api/modeles', { preset: 'reglement' })).data;
  let list = (await admin('GET', '/api/modeles')).data;
  assert.equal(list.templates[0].title, 'Règlement intérieur'); assert.equal(list.has_logo, true);
  assert.ok(list.fields.some((f) => f.key === 'prenom'));
  // Note de service avec un champ « poste » : Kévin n'a pas de poste, son envoi est bloqué
  const ns = (await admin('POST', '/api/modeles', { title: 'Note de service', action: 'sign', body: 'Je soussigné(e) {{prenom}} {{nom}}, {{poste}}, atteste avoir pris connaissance.' })).data;
  const ap = await admin('GET', `/api/modeles/${ns.id}/apercu.pdf?employee_id=${K.id}`);
  assert.equal(ap.status, 200); assert.equal(decodeURIComponent(ap.headers.get('x-champs-manquants')), 'Poste');
  assert.ok(ap.data.includes(Buffer.from('/Image')), 'logo sur le document');
  let sent = (await admin('POST', `/api/modeles/${ns.id}/envoyer`, { all: true })).data;
  assert.equal(sent.blocked.length, 1); assert.equal(sent.blocked[0].employee_id, K.id); assert.equal(sent.blocked[0].missing[0], 'Poste');
  sent = (await admin('POST', `/api/modeles/${ns.id}/envoyer`, { employee_ids: [K.id], force: true })).data;
  assert.equal(sent.sent, 1);
  // Le document arrive à signer dans le coffre-fort de Léa
  const docs = (await lea('GET', '/api/documents')).data;
  const doc = (docs.documents || docs).find((x) => x.title === 'Note de service');
  assert.ok(doc && doc.action === 'sign');
  // Règlement intérieur à lire, suivi
  await admin('POST', `/api/modeles/${ri.id}/envoyer`, { employee_ids: [L.id] });
  const suivi = (await admin('GET', `/api/modeles/${ri.id}/suivi`)).data;
  assert.equal(suivi.length, 1); assert.equal(suivi[0].action, 'ack'); assert.equal(suivi[0].action_done_at, null);
  // Import : Word modifiable, PDF tel quel, autre format refusé
  const w = (await admin('POST', '/api/modeles/import?title=Charte', await docx([['Heading1', 'Charte'], [null, 'Texte']]), 'application/octet-stream')).data;
  assert.equal(w.kind, 'texte'); assert.equal((await admin('GET', `/api/modeles/${w.id}`)).data.body, '# Charte\nTexte');
  const pdfBuf = Buffer.from(await (await PDFDocument.create()).addPage() && await (async () => { const d = await PDFDocument.create(); d.addPage(); return d.save(); })());
  const pf = (await admin('POST', '/api/modeles/import?title=Plan%20de%20formation', pdfBuf, 'application/octet-stream')).data;
  assert.equal(pf.kind, 'fichier');
  assert.equal((await admin('POST', '/api/modeles/import?title=x', Buffer.from('bonjour'), 'application/octet-stream')).status, 400);
  // Retirer un modèle n'efface pas les documents envoyés
  await admin('DELETE', `/api/modeles/${ns.id}`);
  const after = (await lea('GET', '/api/documents')).data;
  assert.ok((after.documents || after).some((x) => x.title === 'Note de service'));
});
