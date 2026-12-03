'use strict';
// Documents pour le comptable : livre de paie, récapitulatif des cotisations, écritures comptables (CSV et Excel).

const ExcelJS = require('exceljs');
const C = require('../lib/compta');

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const monthLabel = (p) => `${MONTHS[Number(p.slice(5)) - 1]} ${p.slice(0, 4)}`;
const EUR = '#,##0.00 €';

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, isPeriod } = ctx;
  const company = (id) => q.get('SELECT * FROM companies WHERE id = ?', id);

  function slipsOf(c, period) {
    if (!isPeriod(period)) throw bad('Période invalide');
    const rows = q.all(`SELECT p.status, p.data, e.id AS employee_id, e.first_name, e.last_name, e.matricule, e.contract_type, e.job_title
      FROM payslips p JOIN employees e ON e.id = p.employee_id WHERE p.company_id = ? AND p.period = ? ORDER BY e.last_name, e.first_name`, c.id, period);
    if (!rows.length) throw new HttpError(404, 'Aucun bulletin pour ce mois : lancez d\'abord le calcul de la paie');
    return rows.map((r) => ({ ...r, slip: JSON.parse(r.data) }));
  }

  const head = (ws, title, c, period, drafts) => {
    ws.addRow([`${title} — ${c.name} — ${monthLabel(period)}`]).font = { bold: true, size: 13 };
    ws.addRow([drafts ? 'Attention : bulletins non validés (paie à blanc) inclus' : 'Bulletins validés']).font = { italic: true, color: { argb: drafts ? 'FFB00020' : 'FF555555' } };
    ws.addRow([]);
  };
  const styleHeader = (row) => { row.font = { bold: true, color: { argb: 'FFFFFFFF' } }; row.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7A1F35' } }; }); };
  const send = async (res, wb, name) => {
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Cache-Control', 'no-store')
      .set('Content-Disposition', `attachment; filename="${name}"`).send(Buffer.from(await wb.xlsx.writeBuffer()));
  };

  // ---------- Livre de paie ----------
  app.get('/api/compta/:period/livre.xlsx', auth, role('admin'), async (req, res, next) => {
    try {
      const c = company(req.user.company_id), period = req.params.period;
      const slips = slipsOf(c, period), drafts = slips.some((s) => s.status !== 'validated');
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Livre de paie');
      head(ws, 'Livre de paie', c, period, drafts);
      const cols = ['Matricule', 'Nom', 'Prénom', 'Contrat', 'Emploi', 'Salaire de base', 'Autres éléments bruts', 'Salaire brut', 'Cotisations salariales', 'Net avant impôt',
        'Net imposable', 'Prélèvement à la source', 'Remboursements et frais', 'Retenues sur le net', 'IJSS nettes (subrogation)', 'Net payé', 'Cotisations patronales', 'Exonérations', 'Coût employeur', 'Statut'];
      styleHeader(ws.addRow(cols));
      const tot = new Array(cols.length).fill(0);
      for (const s of slips) {
        const t = s.slip.totals || {}, base = (s.slip.gross || []).find((g) => g.label === 'Salaire de base')?.amount || 0;
        const vals = [s.matricule || '', s.last_name, s.first_name, s.contract_type, s.job_title || '', base, (s.slip.brut || 0) - base, s.slip.brut, t.employee, t.net_before_tax,
          t.net_taxable, t.pas, t.expenses, (t.advance || 0) + (t.meals || 0) + (t.aen_deduction || 0), t.ijss_net || 0, t.net_paid, t.employer, t.exonerations || 0, t.employer_cost,
          s.status === 'validated' ? 'validé' : 'brouillon'];
        ws.addRow(vals);
        vals.forEach((v, i) => { if (i >= 5 && i <= 18) tot[i] += Number(v) || 0; });
      }
      const tr = ws.addRow(tot.map((v, i) => (i === 1 ? 'TOTAL' : i >= 5 && i <= 18 ? Math.round(v * 100) / 100 : '')));
      tr.font = { bold: true };
      for (let i = 6; i <= 19; i++) ws.getColumn(i).numFmt = EUR;
      ws.columns.forEach((col, i) => { col.width = i < 5 ? 16 : 15; });
      ws.views = [{ state: 'frozen', ySplit: 4, xSplit: 3 }];

      // Détail : chaque rubrique de chaque bulletin
      const wd = wb.addWorksheet('Détail des bulletins');
      head(wd, 'Détail des bulletins', c, period, drafts);
      styleHeader(wd.addRow(['Nom', 'Prénom', 'Partie', 'Rubrique', 'Base', 'Montant salarié', 'Montant employeur']));
      for (const s of slips) {
        for (const g of s.slip.gross || []) wd.addRow([s.last_name, s.first_name, 'Brut', g.label, g.base ?? '', g.amount, '']);
        for (const l of s.slip.lines || []) wd.addRow([s.last_name, s.first_name, l.group, l.label, '', l.employee || 0, l.employer || 0]);
        const t = s.slip.totals || {};
        for (const [lab, v] of [['Prélèvement à la source', t.pas], ['Frais remboursés', t.expenses], ['Net payé', t.net_paid]]) wd.addRow([s.last_name, s.first_name, 'Net', lab, '', v || 0, '']);
      }
      wd.getColumn(6).numFmt = EUR; wd.getColumn(7).numFmt = EUR;
      [16, 16, 28, 52, 10, 16, 16].forEach((w, i) => { wd.getColumn(i + 1).width = w; });
      audit(req, 'compta.livre', { period });
      await send(res, wb, `livre-de-paie-${period}.xlsx`);
    } catch (err) { next(err); }
  });

  // ---------- Récapitulatif des cotisations ----------
  app.get('/api/compta/:period/cotisations.xlsx', auth, role('admin'), async (req, res, next) => {
    try {
      const c = company(req.user.company_id), period = req.params.period;
      const slips = slipsOf(c, period), drafts = slips.some((s) => s.status !== 'validated');
      const r = C.recap(slips);
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Par organisme');
      head(ws, 'Récapitulatif des cotisations', c, period, drafts);
      styleHeader(ws.addRow(['Organisme', 'Part salariale', 'Part patronale', 'Total à payer']));
      for (const o of r.orgs) ws.addRow([o.label, o.employee, o.employer, o.total]);
      const tr = ws.addRow(['TOTAL', ...['employee', 'employer', 'total'].map((k) => Math.round(r.orgs.reduce((s, o) => s + o[k], 0) * 100) / 100)]);
      tr.font = { bold: true };
      ws.addRow([]); ws.addRow(["Urssaf : payée avec la DSN (prélèvement). Retraite complémentaire, mutuelle, prévoyance : selon les modalités de chaque organisme. Prélèvement à la source : reversé avec la DSN."]).font = { italic: true, color: { argb: 'FF555555' } };
      [42, 16, 16, 16].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
      for (let i = 2; i <= 4; i++) ws.getColumn(i).numFmt = EUR;
      const wd = wb.addWorksheet('Par rubrique');
      head(wd, 'Cotisations par rubrique', c, period, drafts);
      styleHeader(wd.addRow(['Rubrique', 'Détail', 'Organisme', 'Salariés concernés', 'Part salariale', 'Part patronale']));
      for (const d of r.detail) wd.addRow([d.group, d.label, C.ORGS[d.org], d.people, d.employee, d.employer]);
      [34, 52, 34, 12, 16, 16].forEach((w, i) => { wd.getColumn(i + 1).width = w; });
      wd.getColumn(5).numFmt = EUR; wd.getColumn(6).numFmt = EUR;
      audit(req, 'compta.cotisations', { period });
      await send(res, wb, `cotisations-${period}.xlsx`);
    } catch (err) { next(err); }
  });

  // ---------- Écritures comptables ----------
  const journal = (c, period) => {
    const slips = slipsOf(c, period);
    const e = C.entries(slips, C.accountsOf(c), period);
    const [y, m] = period.split('-').map(Number);
    const date = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return { ...e, date, drafts: slips.some((s) => s.status !== 'validated') };
  };
  app.get('/api/compta/:period/ecritures', auth, role('admin'), (req, res) => {
    const c = company(req.user.company_id);
    res.json(journal(c, req.params.period));
  });
  app.get('/api/compta/:period/ecritures.csv', auth, role('admin'), (req, res) => {
    const c = company(req.user.company_id), period = req.params.period;
    const j = journal(c, period);
    const d = j.date.split('-').reverse().join('/');
    const num = (x) => (x ? x.toFixed(2).replace('.', ',') : '');
    const cell = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
    const rows = [['Journal', 'Date', 'Compte', 'Intitulé du compte', 'Libellé', 'Débit', 'Crédit'],
      ...j.lines.map((l) => ['PAIE', d, l.account, l.account_label, l.label, num(l.debit), num(l.credit)])];
    audit(req, 'compta.ecritures', { period });
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Cache-Control', 'no-store').set('Content-Disposition', `attachment; filename="ecritures-paie-${period}.csv"`)
      .send(`﻿${rows.map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`);
  });

  // ---------- Export pour logiciel comptable (format FEC, article A47 A-1 du LPF) ----------
  // Une écriture par mois (journal PAIE), bulletins validés uniquement. Importable dans la plupart des
  // logiciels comptables (Sage, EBP, Cegid, Quadra, Pennylane…), séparateur tabulation.
  app.get('/api/compta/fec', auth, role('admin'), (req, res) => {
    const c = company(req.user.company_id);
    const from = String(req.query.from || ''), to = String(req.query.to || from);
    if (!isPeriod(from) || !isPeriod(to) || to < from) throw bad('Période invalide');
    const periods = q.all("SELECT DISTINCT period FROM payslips WHERE company_id = ? AND status = 'validated' AND period BETWEEN ? AND ? ORDER BY period", c.id, from, to).map((r) => r.period);
    if (!periods.length) throw new HttpError(404, 'Aucun bulletin validé sur cette période');
    const amt = (x) => (x ? x.toFixed(2).replace('.', ',') : '0,00');
    const clean = (x) => String(x ?? '').replace(/[\t\r\n|]/g, ' ');
    const head = ['JournalCode', 'JournalLib', 'EcritureNum', 'EcritureDate', 'CompteNum', 'CompteLib', 'CompAuxNum', 'CompAuxLib', 'PieceRef', 'PieceDate', 'EcritureLib', 'Debit', 'Credit', 'EcritureLet', 'DateLet', 'ValidDate', 'Montantdevise', 'Idevise'];
    const out = [head.join('\t')];
    let n = 0, debit = 0, credit = 0;
    for (const period of periods) {
      const slips = slipsOf(c, period).filter((x) => x.status === 'validated');
      const e = C.entries(slips, C.accountsOf(c), period);
      const [y, m] = period.split('-').map(Number);
      const date = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10).replace(/-/g, '');
      n++;
      for (const l of e.lines) {
        out.push(['PAIE', 'Journal de paie', `PAIE${period.replace('-', '')}`, date, l.account, clean(l.account_label), '', '', `PAIE-${period}`, date, clean(l.label), amt(l.debit), amt(l.credit), '', '', date, '', ''].join('\t'));
        debit += l.debit; credit += l.credit;
      }
    }
    audit(req, 'compta.fec', { from, to, periods: periods.length });
    res.set('Content-Type', 'text/plain; charset=utf-8').set('Cache-Control', 'no-store')
      .set('Content-Disposition', `attachment; filename="ecritures-paie-${from}${to !== from ? `-${to}` : ''}.txt"`)
      .set('X-Entries', String(n)).set('X-Balanced', String(Math.abs(debit - credit) < 0.005))
      .send(`${out.join('\r\n')}\r\n`);
  });

  // ---------- Plan de comptes de l'entreprise ----------
  app.get('/api/compta/comptes', auth, role('admin'), (req, res) => res.json(C.accountsOf(company(req.user.company_id))));
  app.put('/api/compta/comptes', auth, role('admin'), (req, res) => {
    const b = req.body || {}, out = {};
    for (const k of Object.keys(C.DEFAULT_ACCOUNTS)) {
      if (b[k] === undefined || b[k] === '' || b[k] === null) continue;
      const v = String(b[k]).trim();
      if (!/^[0-9A-Z]{3,12}$/i.test(v)) throw bad(`Numéro de compte invalide : ${v}`);
      if (v !== C.DEFAULT_ACCOUNTS[k].account) out[k] = v.toUpperCase();
    }
    q.run('UPDATE companies SET accounting_map = ? WHERE id = ?', JSON.stringify(out), req.user.company_id);
    audit(req, 'compta.comptes', { changed: Object.keys(out).length });
    res.json(C.accountsOf(company(req.user.company_id)));
  });
}

module.exports = { register };
