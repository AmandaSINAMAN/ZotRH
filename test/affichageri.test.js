'use strict';
process.env.ZOTRH_DATA_KEY = 'd7'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function pdf(lines) {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const p = d.addPage();
  lines.forEach((l, i) => p.drawText(l, { x: 40, y: 780 - i * 16, size: 10, font: f }));
  return Buffer.from(await d.save());
}

test('affichage : horaires collectifs repris du règlement intérieur (remplace la saisie)', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-ri-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00'), noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await call('POST', '/api/affichage/depuis-reglement', {})).status, 400);
  await call('PUT', '/api/affichage/info', { horaires: { horaires: 'Du lundi au vendredi, de 8 h à 12 h' } });
  const buf = await pdf(['REGLEMENT INTERIEUR DEMO', 'Le present reglement s\'applique a tous les salaries de l\'entreprise, quel que soit leur contrat.', 'Il fixe les regles d\'hygiene, de securite et de discipline.',
    'Article 4 - Horaires de travail', 'Les salaries respectent l\'horaire collectif : du lundi au jeudi de 8 h 30 a 12 h 30', 'et de 13 h 30 a 17 h, le vendredi de 8 h 30 a 12 h.',
    'Article 5 - Absences', 'Toute absence doit etre justifiee dans les 48 heures.']);
  const up = await call('POST', `/api/docs-entreprise?folder=${encodeURIComponent('Obligations légales/Règlement intérieur')}&name=${encodeURIComponent('Reglement_Interieur_DEMO_v10.pdf')}`, buf, 'application/octet-stream');
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const r = (await call('POST', '/api/affichage/depuis-reglement', {})).data;
  assert.match(r.changed[0].value, /lundi au jeudi de 8 h 30/);
  const a = (await call('GET', '/api/affichage')).data;
  assert.match(a.items.find((x) => x.key === 'horaires').values.horaires, /vendredi de 8 h 30 a 12 h/);
});
