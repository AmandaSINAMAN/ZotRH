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

test('import en masse des visites médicales et des dispenses : modèle, aperçu, erreurs, enregistrement', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-vd-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-09T08:00:00Z'), noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, ct = 'application/json') => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': ct, Cookie: cookie }, body: b === undefined ? undefined : (ct === 'application/json' ? JSON.stringify(b) : b) });
    const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0];
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, headers: r.headers };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const cid = db.prepare('SELECT id FROM companies').get().id;
  const add = (first, last, extra = {}) => {
    const e = { matricule: null, contract_type: 'CDI', medical_visit_date: null, mutuelle: 'a_traiter', mutuelle_proof: 0, ...extra };
    return Number(db.prepare(`INSERT INTO employees (company_id, first_name, last_name, contract_type, start_date, weekly_hours, matricule, medical_visit_date, mutuelle, mutuelle_proof, active)
      VALUES (?,?,?,?, '2025-01-06', 35, ?,?,?,?, 1)`).run(cid, first, last, e.contract_type, e.matricule, e.medical_visit_date, e.mutuelle, e.mutuelle_proof).lastInsertRowid);
  };
  const lea = add('Léa', 'Hoarau', { matricule: '000020' });
  const paul = add('Paul', 'Payet', { mutuelle: 'dispense' });
  const ok = add('Marie', 'Grondin', { medical_visit_date: '2025-02-01', mutuelle: 'adherent' });
  add('Jean', 'Rivière'); add('Jeanne', 'Rivière');
  add('Tom', 'Stagiaire', { contract_type: 'STAGE' });
  const sam = add('Sam', 'Técher');

  // Modèle : déjà rempli avec les salariés qui ont quelque chose à faire (ni les fiches complètes, ni les stagiaires)
  const tpl = await call('GET', '/api/suivi/visites-dispenses/modele.csv');
  assert.equal(tpl.status, 200);
  assert.match(tpl.headers.get('content-type'), /text\/csv/);
  const lines = tpl.data.replace(/^﻿/, '').trim().split('\r\n');
  assert.match(lines[0], /^Matricule;Nom;Prénom;Date de visite médicale/);
  assert.ok(lines.some((l) => l.startsWith('000020;Hoarau;Léa;;;;visite médicale, choix de mutuelle')));
  assert.ok(lines.some((l) => l.startsWith(';Payet;Paul;;dispense;non;visite médicale, justificatif de dispense')));
  assert.ok(!lines.some((l) => /Grondin|Stagiaire/.test(l)));
  const all = (await call('GET', '/api/suivi/visites-dispenses/modele.csv?tous=1')).data;
  assert.match(all, /Grondin;Marie;01\/02\/2025;adhérent;;complet/);

  // Fichier rempli : bonnes lignes, erreurs claires avec le numéro de ligne
  const csv = [
    'Matricule;Nom;Prénom;Date de visite médicale (JJ/MM/AAAA);Mutuelle (adhérent ou dispense);Justificatif de dispense reçu (oui ou non);Reste à faire (pour information, non importé)',
    '000020;Hoarau;Léa;14/03/2025;Dispense;oui;visite médicale',
    ';Payet;Paul;2025-05-02;;Oui;',
    ';Grondin;Marie;01/02/2025;adhérent;;complet',
    ';Rivière;;10/10/2025;;;',
    ';Inconnu;Albert;10/10/2025;;;',
    ';Técher;Sam;31/02/2025;;;',
    ';Técher;Sam;45/13/2025;peut-être;;',
    ';Grondin;Marie;;;oui;',
    '',
    ';Payet;Paul;15/12/2026;;;',
    ';Rivière;Jean;;;;',
  ].join('\r\n');
  const p = await call('POST', '/api/suivi/visites-dispenses/import', csv, 'text/csv');
  assert.equal(p.status, 200, JSON.stringify(p.data));
  const row = (line) => p.data.rows.find((r) => r.line === line);
  assert.equal(row(2).action, 'à mettre à jour');
  assert.deepEqual(row(2).changes.map((c) => c.label), ['Visite médicale', 'Mutuelle', 'Justificatif de dispense']);
  assert.equal(row(3).action, 'à mettre à jour');
  assert.equal(row(4).action, 'inchangé');
  assert.match(row(5).errors[0], /2 salariés portent ce nom/);
  assert.match(row(6).errors[0], /introuvable/);
  assert.match(row(7).errors[0], /illisible/);
  assert.match(row(8).errors[0], /déjà présent ligne 7/);
  assert.ok(row(8).errors.some((x) => /mutuelle « peut-être » non comprise/.test(x)));
  assert.ok(row(8).errors.some((x) => /« 45\/13\/2025 » illisible/.test(x)));
  assert.ok(row(9).errors.some((x) => /déjà présent ligne 4/.test(x)));
  assert.match(row(11).errors.join(' '), /déjà présent ligne 3/);
  assert.ok(row(11).errors.some((x) => /futur/.test(x)));
  assert.equal(row(12).action, 'vide');
  assert.deepEqual(p.data.summary, { update: 2, unchanged: 1, errors: 6, empty: 1 });
  // Rien n'est enregistré avant la confirmation
  assert.equal(db.prepare('SELECT medical_visit_date FROM employees WHERE id = ?').get(lea).medical_visit_date, null);

  const done = (await call('POST', `/api/suivi/visites-dispenses/import/${p.data.token}/apply`)).data;
  assert.deepEqual(done, { employees: 2, medical: 2, dispenses: 1, proofs: 2 });
  const get = (id) => db.prepare('SELECT medical_visit_date, mutuelle, mutuelle_proof FROM employees WHERE id = ?').get(id);
  assert.deepEqual({ ...get(lea) }, { medical_visit_date: '2025-03-14', mutuelle: 'dispense', mutuelle_proof: 1 });
  assert.deepEqual({ ...get(paul) }, { medical_visit_date: '2025-05-02', mutuelle: 'dispense', mutuelle_proof: 1 });
  assert.deepEqual({ ...get(ok) }, { medical_visit_date: '2025-02-01', mutuelle: 'adherent', mutuelle_proof: 0 });
  assert.equal(get(sam).medical_visit_date, null);
  // Les tâches correspondantes disparaissent de « Ce qu'il me reste à faire »
  const todo = (await call('GET', '/api/employees/a-completer')).data;
  const items = (id) => (todo.employees.find((e) => e.employee_id === id)?.items || []).map((i) => i.field);
  assert.ok(!items(lea).includes('medical') && !items(lea).includes('mutuelle') && !items(lea).includes('mutuelle_proof'));
  assert.ok(!items(paul).includes('mutuelle_proof'));
  assert.ok(items(sam).includes('medical'));
  // Un aperçu ne sert qu'une fois
  assert.equal((await call('POST', `/api/suivi/visites-dispenses/import/${p.data.token}/apply`)).status, 404);
  assert.ok(db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'employee.suivi_import'").get().n >= 2);

  // Tableau Excel maison : « Nom Prénom » en une colonne, dates Excel
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Suivi');
  ws.addRow(['Suivi des visites 2025']);
  ws.addRow(['Salarié', 'Visite médicale', 'Dispense mutuelle']);
  ws.addRow(['TECHER Sam', new Date(Date.UTC(2025, 8, 3)), 'dispense']);
  const x = await call('POST', '/api/suivi/visites-dispenses/import', Buffer.from(await wb.xlsx.writeBuffer()), 'application/octet-stream');
  assert.equal(x.status, 200, JSON.stringify(x.data));
  assert.equal(x.data.rows[0].line, 3);
  assert.equal(x.data.rows[0].employee, 'Sam Técher');
  assert.match(x.data.rows[0].warnings.join(' '), /dispense sans justificatif/);
  await call('POST', `/api/suivi/visites-dispenses/import/${x.data.token}/apply`);
  assert.deepEqual({ ...get(sam) }, { medical_visit_date: '2025-09-03', mutuelle: 'dispense', mutuelle_proof: 0 });

  // Fichier sans les bonnes colonnes : message qui explique quoi faire
  const bad = await call('POST', '/api/suivi/visites-dispenses/import', 'Nom;Prénom;Poste\nHoarau;Léa;RH\n', 'text/csv');
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Ligne de titres introuvable/);
  // Réservé aux administrateurs
  cookie = '';
  assert.equal((await call('GET', '/api/suivi/visites-dispenses/modele.csv')).status, 401);
});
