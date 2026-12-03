'use strict';
// Tableaux de bord RH : effectif et ETP mois par mois, entrées et sorties, rotation du personnel, absentéisme,
// masse salariale (bulletins), répartitions, ancienneté et âge moyens. Tout est calculé à partir des fiches,
// des arrêts et des bulletins de ZotRH : rien n'est saisi à part.

function register(app, ctx) {
  const { q, auth, role, clock } = ctx;
  const iso = (d) => d.toISOString().slice(0, 10);
  const r1 = (x) => Math.round(x * 10) / 10, r2 = (x) => Math.round(x * 100) / 100;

  app.get('/api/indicateurs', auth, role('admin'), (req, res) => {
    const c = req.user.company_id;
    const now = clock();
    // 12 derniers mois, du plus ancien au mois en cours
    const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1)); return iso(d).slice(0, 7); });
    const emps = q.all('SELECT * FROM employees WHERE company_id = ? AND COALESCE(hors_effectif, 0) = 0', c);
    const endOf = (p) => iso(new Date(Date.UTC(Number(p.slice(0, 4)), Number(p.slice(5)), 0)));
    const leaves = (e) => e.exit_date || (!e.active ? e.end_date : null) || (e.end_date && e.end_date < iso(now) ? e.end_date : null);
    const presentAt = (e, d) => e.start_date && e.start_date <= d && (!leaves(e) || leaves(e) >= d) && (e.active || leaves(e));
    let sick = []; try { sick = q.all('SELECT employee_id, start_date, end_date FROM sick_leaves WHERE company_id = ?', c); } catch { /* module absent */ }
    let absences = []; try { absences = q.all("SELECT employee_id, start_date, end_date FROM leave_requests WHERE company_id = ? AND status = 'approved' AND type IN ('MALADIE','SANS_SOLDE','AUTRE')", c); } catch { /* */ }
    const slips = q.all('SELECT period, data FROM payslips WHERE company_id = ? AND period >= ? ORDER BY period', c, months[0]);

    const series = months.map((p) => {
      const from = `${p}-01`, to = endOf(p);
      const present = emps.filter((e) => presentAt(e, to));
      const etp = present.reduce((s, e) => s + Math.min(1, Number(e.weekly_hours || 35) / 35), 0);
      const entries = emps.filter((e) => e.start_date >= from && e.start_date <= to).length;
      const exits = emps.filter((e) => { const l = leaves(e); return l && l >= from && l <= to; }).length;
      const dim = Number(to.slice(8));
      const ids = new Set(emps.filter((e) => e.start_date <= to && (!leaves(e) || leaves(e) >= from)).map((e) => e.id));
      // Jours d'absence (arrêts et absences validées), un même jour n'est compté qu'une fois par salarié
      const covered = new Set();
      for (const a of [...sick, ...absences]) {
        if (!ids.has(a.employee_id) || a.start_date > to || (a.end_date || a.start_date) < from) continue;
        const d0 = Date.parse(a.start_date > from ? a.start_date : from), d1 = Date.parse((a.end_date || a.start_date) < to ? (a.end_date || a.start_date) : to);
        for (let t = d0; t <= d1; t += 86400000) covered.add(`${a.employee_id}|${t}`);
      }
      const absDays = covered.size;
      const theory = present.length * dim;
      const ps = slips.filter((s) => s.period === p).map((s) => JSON.parse(s.data));
      const sum = (k) => r2(ps.reduce((s, x) => s + Number(x.totals?.[k] ?? (k === 'brut' ? x.brut : 0) ?? 0), 0));
      return {
        period: p, headcount: present.length, etp: r1(etp), entries, exits, absence_days: absDays,
        absenteeism: theory ? r1(absDays / theory * 100) : 0,
        payroll: ps.length ? { slips: ps.length, brut: r2(ps.reduce((s, x) => s + Number(x.brut || 0), 0)), employer_cost: sum('employer_cost'), net_paid: sum('net_paid') } : null,
      };
    });
    const cur = series[series.length - 1];
    const avgHead = series.reduce((s, m) => s + m.headcount, 0) / series.length || 0;
    const entries12 = series.reduce((s, m) => s + m.entries, 0), exits12 = series.reduce((s, m) => s + m.exits, 0);
    const active = emps.filter((e) => presentAt(e, iso(now)));
    const years = (d) => (d ? (Date.parse(iso(now)) - Date.parse(d)) / (365.25 * 86400000) : null);
    const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? r1(v.reduce((s, x) => s + x, 0) / v.length) : null; };
    const groupBy = (f) => { const m = new Map(); for (const e of active) { const k = f(e) || 'Non renseigné'; m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n); };
    const sites = new Map(q.all('SELECT id, name FROM sites WHERE company_id = ?', c).map((s) => [s.id, s.name]));
    const CONTRATS = { CDI: 'CDI', CDD: 'CDD', APPRENTISSAGE: 'Apprentissage', STAGE: 'Stage' };
    // Répartition par contrat : on y montre aussi les stagiaires en cours, même s'ils ne comptent pas dans
    // l'effectif légal (fiche « hors effectif », date de début manquante). Chaque ligne liste les noms, pour
    // repérer d'un coup d'œil une fiche dont le type de contrat est mal renseigné.
    const today = iso(now);
    const interns = q.all("SELECT * FROM employees WHERE company_id = ? AND contract_type = 'STAGE' AND active = 1", c)
      .filter((e) => !active.some((a) => a.id === e.id) && !(leaves(e) && leaves(e) < today) && (!e.start_date || e.start_date <= today));
    const byContract = new Map();
    for (const e of [...active, ...interns]) {
      const k = CONTRATS[e.contract_type] || e.contract_type || 'Non renseigné';
      if (!byContract.has(k)) byContract.set(k, { label: k, n: 0, names: [] });
      const g = byContract.get(k); g.n++; g.names.push(`${e.first_name} ${e.last_name}`.trim());
    }
    const payMonths = series.filter((m) => m.payroll);
    res.json({
      months: series,
      kpis: {
        headcount: cur.headcount, etp: cur.etp, entries12, exits12,
        turnover: avgHead ? r1(((entries12 + exits12) / 2) / avgHead * 100) : 0,
        absenteeism12: (() => { const d = series.reduce((s, m) => s + m.absence_days, 0), t = series.reduce((s, m) => s + m.headcount * Number(endOf(m.period).slice(8)), 0); return t ? r1(d / t * 100) : 0; })(),
        seniority: avg(active.map((e) => years(e.start_date))), age: avg(active.map((e) => years(e.birth_date))),
        // Détail pour lire l'ancienneté : hors apprentis et stagiaires (contrats courts par nature), et entrées de moins d'un an
        seniority_permanent: avg(active.filter((e) => !['APPRENTISSAGE', 'STAGE'].includes(e.contract_type)).map((e) => years(e.start_date))),
        under_one_year: active.filter((e) => e.start_date && years(e.start_date) < 1).length,
        payroll12: payMonths.length ? { months: payMonths.length, brut: r2(payMonths.reduce((s, m) => s + m.payroll.brut, 0)), employer_cost: r2(payMonths.reduce((s, m) => s + m.payroll.employer_cost, 0)) } : null,
      },
      by_contract: [...byContract.values()].map((g) => ({ ...g, names: g.names.sort((a, b) => a.localeCompare(b, 'fr')) })).sort((a, b) => b.n - a.n),
      interns_outside: interns.length,
      by_site: groupBy((e) => sites.get(e.site_id)),
      by_department: groupBy((e) => e.department),
    });
  });
}

module.exports = { register };
