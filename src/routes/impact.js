'use strict';
// Pilotage › Impact : trois familles d'indicateurs (social et humain, sociétal et territorial, environnemental),
// calculées directement à partir de ce que ZotRH enregistre, sur les 12 derniers mois. Rien n'est saisi à part ;
// chaque chiffre est accompagné de sa méthode de calcul, pour pouvoir être repris tel quel dans un dossier.

const R = require('../lib/reunion');
const { THRESHOLD, isoWeek } = require('./bienetre');

function register(app, ctx) {
  const { q, auth, role, clock } = ctx;
  const tryAll = (sql, ...a) => { try { return q.all(sql, ...a); } catch { return []; } };
  const tryN = (sql, ...a) => { try { return q.get(sql, ...a)?.n || 0; } catch { return 0; } };

  app.get('/api/impact', auth, role('admin'), (req, res) => {
    const c = req.user.company_id, today = R.localDate(clock()), since = R.addDays(today, -365);
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', c);
    const leaves = (e) => e.exit_date || (!e.active ? e.end_date : null) || (e.end_date && e.end_date < today ? e.end_date : null);
    const presentSince = (e) => e.start_date && e.start_date <= today && (!leaves(e) || leaves(e) >= since);
    const activeNow = emps.filter((e) => e.start_date && e.start_date <= today && (!leaves(e) || leaves(e) >= today) && !e.hors_effectif);
    const age = (d) => (d ? (Date.parse(today) - Date.parse(d)) / (365.25 * 86400000) : null);

    // Social et humain : bien-être (semaines d'au moins 5 réponses), formation
    const weeks = [];
    for (let i = 0; i < 12; i++) { const d = R.addDays(today, -7 * i); weeks.push(isoWeek(d)); }
    const counts = tryAll(`SELECT week, mood, n FROM wellbeing_counts WHERE company_id = ? AND week IN (${weeks.map(() => '?').join(',')})`, c, ...weeks);
    const byWeek = new Map();
    for (const r of counts) { const w = byWeek.get(r.week) || { total: 0, pos: 0 }; w.total += r.n; if (r.mood === 'top' || r.mood === 'bien') w.pos += r.n; byWeek.set(r.week, w); }
    const valid = [...byWeek.values()].filter((w) => w.total >= THRESHOLD);
    const answers = valid.reduce((s, w) => s + w.total, 0);
    const wellbeing = valid.length ? {
      positive_pct: Math.round(valid.reduce((s, w) => s + w.pos, 0) / answers * 100),
      participation_pct: activeNow.length ? Math.min(100, Math.round(answers / valid.length / activeNow.length * 100)) : null,
      weeks: valid.length, answers,
    } : null;
    const trainings = tryAll(`SELECT p.id, p.hours, COUNT(tp.employee_id) AS n FROM training_plan p LEFT JOIN training_participants tp ON tp.plan_id = p.id AND tp.present = 1
      WHERE p.company_id = ? AND COALESCE(p.start_date, p.done_date, p.year || '-01-01') >= ? AND COALESCE(p.start_date, p.done_date, p.year || '-01-01') <= ? GROUP BY p.id`, c, since, today);
    const trainedPeople = tryN(`SELECT COUNT(DISTINCT tp.employee_id) AS n FROM training_participants tp JOIN training_plan p ON p.id = tp.plan_id
      WHERE p.company_id = ? AND tp.present = 1 AND COALESCE(p.start_date, p.done_date, p.year || '-01-01') BETWEEN ? AND ?`, c, since, today);

    // Sociétal et territorial : jeunes accueillis et formés, emplois stables, établissements
    const young = emps.filter((e) => presentSince(e) && (['APPRENTISSAGE', 'STAGE'].includes(e.contract_type)));
    const under26 = activeNow.filter((e) => { const a = age(e.birth_date); return a != null && a < 26; }).length;
    const withBirth = activeNow.filter((e) => e.birth_date).length;
    const salaried = activeNow.filter((e) => e.contract_type !== 'STAGE');
    const cdi = salaried.filter((e) => e.contract_type === 'CDI').length;
    const hires = emps.filter((e) => e.start_date >= since && e.start_date <= today && e.contract_type !== 'STAGE').length;
    const exits = emps.filter((e) => { const l = leaves(e); return l && l >= since && l <= today && e.contract_type !== 'STAGE'; }).length;
    const sites = tryN('SELECT COUNT(*) AS n FROM sites WHERE company_id = ?', c);

    // Environnemental : papier et envois évités par la dématérialisation
    const docs = tryAll(`SELECT kind, COUNT(*) AS n FROM documents WHERE company_id = ? AND COALESCE(imported, 0) = 0 AND title NOT LIKE '%(remis en papier)%'
      AND substr(uploaded_at, 1, 10) >= ? GROUP BY kind`, c, since);
    const docsTotal = docs.reduce((s, d) => s + d.n, 0), bulletins = docs.find((d) => d.kind === 'bulletin')?.n || 0;
    const signed = tryN("SELECT COUNT(*) AS n FROM contracts WHERE company_id = ? AND status = 'signed' AND substr(signed_at, 1, 10) >= ?", c, since);
    const leaveReq = tryN('SELECT COUNT(*) AS n FROM leave_requests WHERE company_id = ? AND start_date >= ?', c, since);
    const expenses = tryN('SELECT COUNT(*) AS n FROM expense_claims WHERE company_id = ? AND date >= ?', c, since);
    // Hypothèse prudente : 1 feuille par document, demande ou note de frais ; 2 par contrat signé (un exemplaire par partie)
    const sheets = docsTotal + leaveReq + expenses + signed * 2;

    res.json({
      period: { from: since, to: today }, headcount: activeNow.length,
      social: { wellbeing, training_hours: Math.round(trainings.reduce((s, t) => s + Number(t.hours || 0) * t.n, 0)), trained_people: trainedPeople, trainings: trainings.length },
      societal: { young_trained: young.length, apprentices: young.filter((e) => e.contract_type === 'APPRENTISSAGE').length, interns: young.filter((e) => e.contract_type === 'STAGE').length,
        under26, with_birth: withBirth, cdi_pct: salaried.length ? Math.round(cdi / salaried.length * 100) : null, hires, exits, net_jobs: hires - exits, sites },
      environmental: { documents: docsTotal, bulletins, signed_contracts: signed, leave_requests: leaveReq, expense_claims: expenses, sheets_avoided: sheets },
    });
  });
}

module.exports = { register };
