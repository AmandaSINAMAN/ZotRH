'use strict';
const os = require('node:os'), fs = require('node:fs'), path = require('node:path');
process.env.ZOTRH_DATA_KEY = 'c'.repeat(64);
process.env.ZOTRH_VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-vault-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function payrollPdf(lines) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const l of lines) { const pg = doc.addPage(); String(l).split(' | ').forEach((part, i) => pg.drawText(part, { x: 30, y: 700 - i * 14, size: 10, font })); }
  return Buffer.from(await doc.save());
}

test('coffre-fort : dépôt global, répartition, confidentialité', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => { server.close(); fs.rmSync(process.env.ZOTRH_VAULT, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b, type = 'application/json') => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type, Cookie: cookie }, body: b === undefined ? undefined : (type === 'application/json' ? JSON.stringify(b) : b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  }; };
  const admin = mk(), lea = mk(), noe = mk(), boss = mk();
  await admin('POST', '/api/signup', { companyName: 'V', firstName: 'Ada', lastName: 'RH', email: 'rh@v.re', password: 'Zt-essai-2026!' });
  const mkEmp = async (first_name, last_name, extra = {}) => (await admin('POST', '/api/employees', { first_name, last_name, start_date: '2026-01-05', ...extra })).data;
  const eLea = await mkEmp('Léa', 'Hoarau', { matricule: '000020' });
  const eNoe = await mkEmp('Noé', 'Técher');
  const eMgr = await mkEmp('Max', 'Manager');
  const ePap = await mkEmp('Paul', 'Papier', { ebulletin_optout: true });
  await admin('POST', `/api/employees/${eLea.id}/account`, { email: 'lea@v.re', password: 'Zt-essai-2026!' });
  await admin('POST', `/api/employees/${eNoe.id}/account`, { email: 'noe@v.re', password: 'Zt-essai-2026!' });
  await admin('POST', `/api/employees/${eMgr.id}/account`, { email: 'max@v.re', password: 'Zt-essai-2026!', role: 'manager' });
  await lea('POST', '/api/login', { email: 'lea@v.re', password: 'Zt-essai-2026!' });
  await noe('POST', '/api/login', { email: 'noe@v.re', password: 'Zt-essai-2026!' });
  await boss('POST', '/api/login', { email: 'max@v.re', password: 'Zt-essai-2026!' });

  const pdf = await payrollPdf([
    'BULLETIN DE PAIE Periode du 01/11/2026 au 30/11/2026 Matricule 000020 Madame HOARAU | Net a payer avant impot sur le revenu 1 950,00 NET A PAYER 1 812,45',
    'BULLETIN DE PAIE Periode du 01/11/2026 au 30/11/2026 Matricule 000099 Monsieur Noé TÉCHER | Net payé en euros : 2 104,10',
    'BULLETIN DE PAIE Periode du 01/11/2026 au 30/11/2026 Monsieur Paul PAPIER',
    'Page sans nom',
  ]);
  let r = await lea('POST', '/api/payslips/import', pdf, 'application/pdf');
  assert.equal(r.status, 403, 'un salarié ne dépose pas de bulletins');
  r = await admin('POST', '/api/payslips/import', pdf, 'application/pdf');
  assert.equal(r.status, 200);
  assert.equal(r.data.period, '2026-11');
  assert.deepEqual(r.data.pages.map((p) => [p.employee_id, p.method]),
    [[eLea.id, 'matricule'], [eNoe.id, 'nom'], [ePap.id, 'nom'], [null, null]]);

  r = await admin('POST', `/api/payslips/import/${r.data.import_id}/confirm`, { period: '2026-11', assignments: r.data.pages.map((p) => ({ page: p.page, employee_id: p.employee_id })) });
  assert.equal(r.status, 200);
  assert.equal(r.data.created, 3, 'le bulletin papier est aussi archivé dans ZotRH');
  assert.deepEqual(r.data.paper_required, ['Paul Papier']);
  assert.equal(r.data.unassigned_pages, 1);
  assert.equal(r.data.nets, 2, 'nets lus sur les bulletins');
  let nets = (await admin('GET', '/api/payroll/2026-11')).data;
  assert.equal(nets.find((x) => x.employee_id === eLea.id).net_cents, 181245);
  assert.equal(nets.find((x) => x.employee_id === eNoe.id).net_cents, 210410);
  await admin('PUT', '/api/payroll/2026-11', { items: [{ employee_id: eLea.id, net: null }] });
  assert.equal((await admin('POST', '/api/payroll/2026-11/reprendre')).data.filled, 2, 'relecture des bulletins du coffre-fort');
  nets = (await admin('GET', '/api/payroll/2026-11')).data;
  assert.equal(nets.find((x) => x.employee_id === eLea.id).net_cents, 181245);

  const leaDocs = (await lea('GET', '/api/documents')).data;
  const noeDocs = (await noe('GET', '/api/documents')).data;
  assert.equal(leaDocs.length, 1); assert.equal(noeDocs.length, 1);
  assert.notEqual(leaDocs[0].id, noeDocs[0].id);

  r = await lea('GET', `/api/documents/${leaDocs[0].id}/file`);
  assert.equal(r.status, 200);
  assert.equal(r.data.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await PDFDocument.load(r.data)).getPageCount(), 1);

  r = await noe('GET', `/api/documents/${leaDocs[0].id}/file`);
  assert.equal(r.status, 404, "un salarié n'accède pas au bulletin d'un autre");
  r = await boss('GET', '/api/documents');
  assert.deepEqual(r.data, [], 'un responsable ne voit que son propre coffre-fort');
  r = await boss('GET', '/api/documents?scope=all');
  assert.equal(r.status, 403, 'un responsable ne voit pas les coffres des autres');
  r = await boss('GET', `/api/documents/${leaDocs[0].id}/file`);
  assert.equal(r.status, 404);

  // Information et choix du bulletin électronique, date enregistrée, alerte RH
  let me = (await noe('GET', '/api/me')).data;
  assert.equal(me.employee.ebulletin_info_at, null);
  let alerts = (await admin('GET', '/api/alerts')).data.map((a) => a.title + ' ' + a.detail).join(' | ');
  assert.match(alerts, /Pas encore informé\(e\) du bulletin électronique Noé Técher/);
  r = await noe('POST', '/api/me/ebulletin', { choice: 'paper' });
  assert.equal(r.data.ebulletin_optout, 1);
  assert.ok(r.data.ebulletin_info_at && r.data.ebulletin_choice_at);
  const firstInfo = r.data.ebulletin_info_at;
  r = await noe('POST', '/api/me/ebulletin', { choice: 'electronic' });
  assert.equal(r.data.ebulletin_optout, 0);
  assert.equal(r.data.ebulletin_info_at, firstInfo, "la date d'information initiale est conservée");
  r = await boss('POST', '/api/me/ebulletin', { choice: 'maybe' });
  assert.equal(r.status, 400);

  const all = (await admin('GET', '/api/documents?scope=all')).data;
  assert.equal(all.find((d) => d.id === leaDocs[0].id).first_viewed_at !== null, true, 'consultation tracée');

  // Les fichiers sont chiffrés sur le disque
  const files = fs.readdirSync(process.env.ZOTRH_VAULT, { recursive: true }).filter((f) => f.endsWith('.bin'));
  assert.equal(files.length, 3, 'deux bulletins numériques + la copie archivée du bulletin papier');
  for (const f of files) assert.notEqual(fs.readFileSync(path.join(process.env.ZOTRH_VAULT, f)).subarray(0, 5).toString(), '%PDF-');
});
