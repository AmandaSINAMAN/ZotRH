'use strict';
// Grand import fictif : 60 salariés sur deux sites, une arborescence de Drive réaliste et tous les types de documents.
// Chaque fichier doit être rangé chez la bonne personne, avec le bon type, et seuls les bulletins sont renommés.
process.env.ZOTRH_DATA_KEY = 'da'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const PRENOMS = ['Lina', 'Paul', 'Rosaline', 'Hugo', 'Maëlle', 'Kévin', 'Inès', 'Théo', 'Chloé', 'Noé', 'Anaïs', 'Yanis'];
const NOMS = ['TESTA', 'EXEMPLO', 'BERTOLIANO', 'ZORBANE', 'ZORKAL', 'DEMOVILLE', 'FICTIVO', 'ESSAIRA', 'MODELLI', 'SAMPLON'];
const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];

test('grand import fictif (60 salariés) : bon salarié, bon type, noms d\'origine gardés', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-gi-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const people = [];
  for (let i = 0; i < 60; i++) {
    const first = PRENOMS[i % PRENOMS.length], last = `${NOMS[Math.floor(i / PRENOMS.length) % NOMS.length]}${i >= 120 ? i : ''}`;
    const e = (await call('POST', '/api/employees', { first_name: first, last_name: last, start_date: '2024-01-08' })).data;
    people.push({ ...e, first, last });
  }
  let n = 0;
  const expect = [];
  for (const [i, p] of people.entries()) {
    const site = i % 2 ? 'DEMO OUEST' : 'DEMO NORD';
    const dir = `SALARIÉS/${site}/${p.first} ${i % 3 ? p.last : p.last.charAt(0) + p.last.slice(1).toLowerCase()}`;
    const m = (i % 12) + 1, mm = String(m).padStart(2, '0');
    const files = [
      [`Bulletins/Bulletin de paie - ${mm} - ${MOIS[m - 1]} 2026 - ${p.first} ${p.last}.pdf`, 'bulletin'],
      [`Arrêts/Arrêt maladie ${mm}_2026 - ${p.first} ${p.last}.pdf`, 'arret'],
      [`${p.last} ${p.first} - arret ${MOIS[m - 1].toLowerCase()} 2026.pdf`, 'arret'],
      [`Contrats/Contrat CDI - ${p.first} ${p.last}.pdf`, 'contrat'],
      [`Avenant n°1 - ${p.first} ${p.last}.pdf`, 'avenant'],
      [`Sortie/Paie ${MOIS[m - 1].toLowerCase()} - Reçu pour solde de tout compte.pdf`, 'fin_contrat'],
      [`Sortie/Attestation France Travail - ${p.last}.pdf`, 'fin_contrat'],
      [`Visite médicale ${p.first}.pdf`, 'medecine'],
      [`Mutuelle - dispense d'adhésion.pdf`, 'mutuelle'],
      [`RIB ${p.last}.pdf`, 'rib'],
    ];
    for (const [rel, kind] of files) {
      const fp = `${dir}/${rel}`, name = fp.split('/').pop();
      // Contenu propre à chaque fichier (sinon tous identiques = doublons)
      const buf = Buffer.from(`%PDF-1.4\n%${fp}\n`);
      const r = (await call('POST', `/api/import/fichier?filename=${encodeURIComponent(name)}&path=${encodeURIComponent(fp)}`, buf, 'application/octet-stream')).data;
      expect.push({ fp, name, kind, emp: p.id, r }); n++;
    }
  }
  const bad = [];
  for (const x of expect) {
    if (!x.r.stored) { bad.push(`${x.fp} : non rangé (${x.r.reason})`); continue; }
    const d = { ...db.prepare('SELECT employee_id, kind, title, original_name FROM documents WHERE id = ?').get(x.r.document_id) };
    if (d.employee_id !== x.emp) bad.push(`${x.fp} : mauvais salarié`);
    if (d.kind !== x.kind) bad.push(`${x.fp} : type ${d.kind} au lieu de ${x.kind}`);
    if (d.original_name !== x.name) bad.push(`${x.fp} : nom d'origine perdu (${d.original_name})`);
    if (x.kind !== 'bulletin' && d.title !== x.name.replace(/\.pdf$/, '')) bad.push(`${x.fp} : renommé en « ${d.title} »`);
    if (x.kind === 'bulletin' && !/^Paie /.test(d.title)) bad.push(`${x.fp} : bulletin non renommé (${d.title})`);
  }
  assert.equal(n, 600);
  assert.deepEqual(bad, []);
  // Vérification complète : aucun faux doublon de bulletin, rien de jamais rangé
  const rep = (await call('POST', '/api/documents/verification')).data;
  assert.equal(rep.left.duplicates.length, 0, JSON.stringify(rep.left.duplicates.slice(0, 3)));
  assert.equal(rep.left.never.length, 0);
  // Arborescence du Drive gardée à l'identique sur demande
  const k = (await call('POST', '/api/import/arborescence', { keep: true })).data;
  assert.equal(k.keep, true);
  const one = expect.find((x) => x.kind === 'bulletin');
  // Sauf les bulletins : tous regroupés dans le seul dossier « Bulletins de paie », par année (jamais deux dossiers)
  assert.equal(db.prepare('SELECT folder FROM documents WHERE id = ?').get(one.r.document_id).folder, null);
  const other = expect.find((x) => x.kind !== 'bulletin' && x.fp.split('/').length > 2);
  if (other) assert.ok(db.prepare('SELECT folder FROM documents WHERE id = ?').get(other.r.document_id).folder);
});
