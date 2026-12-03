'use strict';
process.env.ZOTRH_DATA_KEY = 'f2'.repeat(32);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const Rich = require('../src/lib/richpdf');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { extractPages } = require('../src/lib/payslips');

test('mise en forme riche : nettoyage et blocs', () => {
  const h = Rich.sanitize('<p style="text-align:center;position:fixed">A <b>B</b><img src=x onerror=alert(1)><script>alert(1)</script></p><font color="#1565c0" face="Times New Roman" size="5">C</font>');
  assert.ok(!/script|img|onerror|position/.test(h), h);
  assert.match(h, /text-align:center/); assert.match(h, /font-family:serif;font-size:16pt/);
  const b = Rich.toBlocks(h);
  assert.equal(b[0].align, 'center'); assert.ok(b[0].runs.some((r) => r.b && r.text === 'B'));
  assert.equal(Rich.fromText('# Titre\n- un\n**gras**'), '<h2>Titre</h2><ul><li>un</li></ul><p><b>gras</b></p>');
});

test('éditeur de modèles : HTML enregistré, champs remplis et échappés, aperçu de la galerie', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-cv-'));
  process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00'), noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const url = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(url + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; const ct = r.headers.get('content-type') || ''; return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa <b>', last_name: 'Hoarau', start_date: '2024-01-08' })).data;
  // Aperçu d'un modèle de la galerie avant création, dans une autre mise en page
  const ap = await call('GET', '/api/modeles/preset/note_service/apercu.pdf?design=lagon');
  assert.equal(ap.status, 200); assert.equal(ap.data.subarray(0, 5).toString(), '%PDF-');
  // Modèle texte ouvert dans l'éditeur : converti en HTML
  const id = (await call('POST', '/api/modeles', { preset: 'bienvenue', design: 'elegant' })).data.id;
  let m = (await call('GET', `/api/modeles/${id}`)).data;
  assert.equal(m.design, 'elegant'); assert.match(m.html, /<h2>Votre premier jour<\/h2>/);
  // Enregistrement HTML (balises dangereuses retirées), rendu PDF avec le champ rempli
  await call('PUT', `/api/modeles/${id}`, { title: 'Bienvenue', action: 'ack', design: 'moderne', html: '<h2 style="color:#1565c0">Bienvenue {{prenom}}</h2><p><span style="background-color:#fff176">Important</span> <script>x()</script></p>' });
  m = (await call('GET', `/api/modeles/${id}`)).data;
  assert.ok(!/script/.test(m.html)); assert.match(m.body, /Bienvenue \{\{prenom\}\}/, 'texte brut conservé');
  const pdf = await call('GET', `/api/modeles/${id}/apercu.pdf?employee_id=${L.id}`);
  const text = (await extractPages(pdf.data)).map((p) => p.text).join(' ');
  assert.match(text, /Bienvenue\s+Léa\s+<b>/, 'valeur insérée telle quelle, sans être interprétée');
  assert.match(text, /Important/);
});
