'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { soldeDeToutCompte, legalNotice } = require('../src/lib/sortie');

test('solde de tout compte : congés payés, fin de CDD, licenciement, préavis', () => {
  const cdd = { start_date: '2026-01-01', base_salary_cents: 200000, contract_type: 'CDD', leave_balance_days: 10 };
  const s = soldeDeToutCompte({ employee: cdd, exit_date: '2026-06-30', motif: 'fin_cdd', monthlyGross: [2000, 2000, 2000, 2000, 2000, 2000] });
  const icp = s.lines.find((l) => l.code === 'icp'), prec = s.lines.find((l) => l.code === 'indemnite_precarite');
  // maintien 2000/26×10 = 769,23 ; dixième 12000 × 10 % × 10/15 = 800 → 800
  assert.equal(icp.amount, 800);
  assert.equal(prec.amount, 1200); // 10 % de 12 000
  assert.ok(!soldeDeToutCompte({ employee: cdd, exit_date: '2026-06-30', motif: 'cdi_suite', monthlyGross: [2000] }).lines.some((l) => l.code === 'indemnite_precarite'));

  const cdi = { start_date: '2020-01-01', base_salary_cents: 300000, contract_type: 'CDI', leave_balance_days: 0 };
  const lic = soldeDeToutCompte({ employee: cdi, exit_date: '2025-12-31', motif: 'licenciement_personnel', monthlyGross: Array(12).fill(3000), noticeMonthsPaid: 2 });
  const ind = lic.lines.find((l) => l.code === 'indemnite_rupture');
  assert.ok(Math.abs(ind.amount - 4500) < 1, `6 ans × 1/4 × 3 000 € = 4 500 € (obtenu ${ind.amount})`);
  assert.equal(lic.lines.find((l) => l.code === 'preavis').amount, 6000);
  assert.equal(lic.legal_notice_months, 2);
  assert.ok(!soldeDeToutCompte({ employee: cdi, exit_date: '2025-12-31', motif: 'faute_grave', monthlyGross: [3000] }).lines.some((l) => l.code === 'indemnite_rupture'));
  assert.equal(legalNotice(3), 0); assert.equal(legalNotice(12), 1); assert.equal(legalNotice(30), 2);
});

test('fin de contrat : indemnités sur le dernier bulletin, documents dans le coffre-fort, démarches', async (t) => {
  process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
  const os = require('node:os'), fs = require('node:fs'), path = require('node:path');
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-out-'));
  process.env.ZOTRH_VAULT = vault;
  const { openDb } = require('../src/db');
  const { createApp } = require('../src/app');
  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2026-01-05', end_date: '2026-06-30', contract_type: 'CDD', cdd_reason: 'Accroissement', base_salary: '2000', leave_balance_days: 5 })).data;
  const pv = (await call('POST', `/api/sortie/${L.id}/preview`, { exit_date: '2026-06-30', motif: 'fin_cdd' })).data;
  assert.ok(pv.lines.some((l) => l.code === 'icp') && pv.lines.some((l) => l.code === 'indemnite_precarite'));
  const lines = pv.lines.map((l) => (l.code === 'indemnite_precarite' ? { ...l, amount: 1234.5 } : l));
  const r = (await call('POST', `/api/sortie/${L.id}/apply`, { exit_date: '2026-06-30', motif: 'fin_cdd', lines })).data;
  assert.equal(r.period, '2026-07'); // période de paie du 26/06 au 25/07 (fin de période le 25)
  assert.ok(r.checklist.some((c) => /DSN/.test(c.text)));
  const items = db.prepare("SELECT kind, value FROM var_items WHERE employee_id = ? AND period = '2026-07'").all(L.id);
  assert.equal(items.find((i) => i.kind === 'indemnite_precarite').value, 1234.5);
  const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(L.id);
  assert.equal(emp.leave_balance_days, 0); assert.equal(emp.exit_date, '2026-06-30');
  const docs = db.prepare("SELECT title, action FROM documents WHERE employee_id = ? AND kind = 'fin_contrat'").all(L.id);
  assert.equal(docs.length, 2);
  assert.equal(docs.find((d) => /Reçu/.test(d.title)).action, 'sign');
});
