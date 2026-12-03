'use strict';
// Arrêts de travail : déclaration (par le service RH ou par le salarié avec son avis d'arrêt), prolongations,
// calcul de la carence, des IJSS et du maintien de salaire, démarches à faire, reprise.

const express = require('express');
const R = require('../lib/reunion');
const A = require('../lib/arrets');
const { keyParameters } = require('../lib/payroll');

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const r2 = (x) => Math.round(x * 100) / 100;
const DOC_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];

/** Chaînes d'arrêts confirmés d'un salarié (arrêt initial + prolongations), avec leur calendrier jour par jour. */
function employeeChains(q, e, c) {
  const rows = q.all("SELECT * FROM sick_leaves WHERE employee_id = ? AND status = 'confirmed' ORDER BY start_date, id", e.id);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  const rootOf = (r) => { let x = r, guard = 0; while (x.parent_id && byId[x.parent_id] && guard++ < 50) x = byId[x.parent_id]; return x; };
  const chains = new Map();
  for (const r of rows) {
    const root = rootOf(r);
    if (!chains.has(root.id)) chains.set(root.id, { root, items: [] });
    chains.get(root.id).items.push(r);
  }
  const list = [...chains.values()].map((ch) => ({ ...ch, start: ch.items.reduce((m, x) => (x.start_date < m ? x.start_date : m), ch.root.start_date),
    end: ch.items.reduce((m, x) => (x.end_date > m ? x.end_date : m), ch.root.end_date) })).sort((a, b) => (a.start < b.start ? -1 : 1));
  const done = [];
  for (const ch of list) {
    // Jours de maintien déjà indemnisés sur les 12 mois qui précèdent (arrêts précédents)
    const from = R.addDays(ch.start, -365);
    const usedDays = done.reduce((s, d) => s + d.schedule.days.filter((x) => x.pct > 0 && x.date >= from && x.date < ch.start).length, 0);
    ch.schedule = A.chainSchedule({ kind: ch.root.kind, start: ch.start, end: ch.end, employeeStart: e.start_date, company: c, used: { legal: usedDays, ccn: usedDays } });
    ch.used = usedDays;
    let est = null; try { est = JSON.parse(ch.root.ijss_est || 'null'); } catch { est = null; }
    ch.ij = est || { daily: null };
    ch.override = ch.root.ijss_daily_cents != null ? ch.root.ijss_daily_cents / 100 : null;
    done.push(ch);
  }
  return done;
}

/** Variables de paie issues des arrêts pour une période : heures maintenues par taux, IJSS, subrogation. */
function payrollFigures(q, e, c, from, to) {
  const perDay = Number(e.weekly_hours || 35) / 6;
  const out = { phases: {}, ij_gross: 0, ij_net: 0, ij_days: 0, subrogation: false, arrets: [] };
  for (const ch of employeeChains(q, e, c)) {
    if (ch.end < from || ch.start > to) continue;
    const f = A.periodFigures({ days: ch.schedule.days, from, to, perDay, ij: ch.ij, overrideDaily: ch.override });
    for (const p of f.phases) out.phases[p.pct] = r2((out.phases[p.pct] || 0) + p.hours);
    out.ij_gross = r2(out.ij_gross + f.ij_gross); out.ij_net = r2(out.ij_net + f.ij_net); out.ij_days += f.ij_days;
    if (ch.items.some((x) => x.subrogation)) out.subrogation = true;
    out.arrets.push({ kind: ch.root.kind, start: ch.start, end: ch.end, rule: ch.schedule.rule?.label || null, ...f });
  }
  out.phases = Object.entries(out.phases).map(([pct, hours]) => ({ pct: Number(pct), hours })).sort((a, b) => b.pct - a.pct);
  return out;
}

/** Périodes de la chaîne regroupées : carence, maintien à x %, sans maintien. */
function segments(days) {
  const out = [];
  for (const d of days) {
    const key = `${d.secu}|${d.pct}|${d.ijRate}`;
    const last = out[out.length - 1];
    if (last && last.key === key) { last.end = d.date; last.days++; } else out.push({ key, start: d.date, end: d.date, days: 1, secu: d.secu, pct: d.pct, ijRate: d.ijRate });
  }
  return out.map(({ key, ...x }) => x);
}

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument, push } = ctx;
  const today = () => R.localDate(clock());
  const company = (id) => q.get('SELECT * FROM companies WHERE id = ?', id);
  const isAdmin = (req) => req.user.role === 'admin';
  const isStaff = (req) => ['admin', 'manager'].includes(req.user.role);

  function load(req, id) {
    const a = q.get('SELECT * FROM sick_leaves WHERE id = ? AND company_id = ?', Number(id), req.user.company_id);
    if (!a) throw new HttpError(404, 'Arrêt introuvable');
    if (!isStaff(req) && a.employee_id !== req.user.employee_id) throw new HttpError(404, 'Arrêt introuvable');
    return a;
  }

  /** Absence « arrêt » dans les congés et absences : calendrier, compteurs, préparation de la paie. */
  function syncLeave(a) {
    if (a.status !== 'confirmed') {
      if (a.leave_request_id) q.run('DELETE FROM leave_requests WHERE id = ?', a.leave_request_id);
      q.run('UPDATE sick_leaves SET leave_request_id = NULL WHERE id = ?', a.id);
      return;
    }
    const days = R.workingDaysOuvrables(a.start_date, a.end_date);
    const ex = a.leave_request_id && q.get('SELECT id FROM leave_requests WHERE id = ?', a.leave_request_id);
    if (ex) {
      q.run("UPDATE leave_requests SET start_date = ?, end_date = ?, days = ?, arret_kind = ?, status = 'approved' WHERE id = ?", a.start_date, a.end_date, days, a.kind, ex.id);
    } else {
      const r = q.run(`INSERT INTO leave_requests (company_id, employee_id, type, start_date, end_date, days, status, comment, arret_kind, decided_at)
        VALUES (?,?,'MALADIE',?,?,?,'approved',?,?,datetime('now'))`, a.company_id, a.employee_id, a.start_date, a.end_date, days, `Arrêt de travail : ${A.KINDS[a.kind].label}`, a.kind);
      q.run('UPDATE sick_leaves SET leave_request_id = ? WHERE id = ?', Number(r.lastInsertRowid), a.id);
    }
  }

  /** Estimation des IJSS à partir des salaires des mois précédant l'arrêt (bulletins ZotRH, sinon salaire de base). */
  async function estimate(a) {
    const e = q.get('SELECT * FROM employees WHERE id = ?', a.employee_id);
    const startMonth = a.start_date.slice(0, 7);
    const slips = q.all('SELECT period, data FROM payslips WHERE employee_id = ? AND period < ? ORDER BY period DESC LIMIT 3', e.id, startMonth)
      .map((p) => { try { return JSON.parse(p.data).brut || 0; } catch { return 0; } });
    const fallback = (e.base_salary_cents || 0) / 100;
    const prev = slips.length ? slips : (fallback ? [fallback, fallback, fallback] : []);
    let params = {}; try { params = await keyParameters(`01/${a.start_date.slice(5, 7)}/${a.start_date.slice(0, 4)}`); } catch { params = {}; }
    const ij = A.ijssDaily({ kind: a.kind, prevGross: prev, smicHourly: params.smic_hourly || 0, pmss: params.pmss || 0 });
    ij.source = slips.length ? `${slips.length} bulletin(s) ZotRH` : 'salaire de base de la fiche';
    q.run('UPDATE sick_leaves SET ijss_est = ? WHERE id = ?', JSON.stringify(ij), a.id);
  }

  function view(req, a, chains) {
    const e = q.get('SELECT id, first_name, last_name, start_date, weekly_hours FROM employees WHERE id = ?', a.employee_id);
    const ch = chains.find((x) => x.items.some((i) => i.id === a.id));
    const base = { ...a, kind_label: A.KINDS[a.kind]?.label || a.kind, employee: `${e.first_name} ${e.last_name}`, prolongation: Boolean(a.parent_id), days: A.daysBetween(a.start_date, a.end_date) + 1 };
    delete base.ijss_est;
    if (!ch) return base;
    const mine = ch.schedule.days.filter((d) => d.date >= a.start_date && d.date <= a.end_date);
    const staff = isStaff(req);
    return { ...base,
      chain: { start: ch.start, end: ch.end, days: A.daysBetween(ch.start, ch.end) + 1, count: ch.items.length },
      rule: ch.schedule.rule?.label || null, eligible: ch.schedule.eligible, seniority_years: ch.schedule.years, used_before: ch.used,
      alternatives: staff ? ch.schedule.alternatives : undefined,
      segments: segments(mine),
      ij: { daily: ch.override ?? ch.ij.daily, daily80: ch.override == null ? ch.ij.daily80 ?? null : null, estimated: ch.override == null, note: ch.ij.note, source: ch.ij.source, net_rate: A.IJ_NET_RATE },
      checklist: staff ? A.checklist(a, ch, today()) : undefined };
  }

  // ---------- Réglages : règle de maintien, subrogation par défaut ----------
  app.get('/api/arrets-settings', auth, role('admin'), (req, res) => {
    const c = company(req.user.company_id);
    const s = A.settingsOf(c);
    res.json({ ...s, idcc: c.idcc, legal: A.legalRule(1), kinds: Object.fromEntries(Object.entries(A.KINDS).map(([k, v]) => [k, v.label])) });
  });
  app.put('/api/arrets-settings', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    if (!['legal', 'ccn1516', 'custom'].includes(b.mode)) throw bad('Règle inconnue');
    const n = (x, max, label) => { if (x === '' || x == null) return null; const v = Number(x); if (!(Number.isInteger(v) && v >= 0 && v <= max)) throw bad(`${label} invalide`); return v; };
    const s = { mode: b.mode, carence_days: n(b.carence_days, 30, 'Carence'), min_months: n(b.min_months, 120, 'Ancienneté') ?? 12, subrogation: Boolean(b.subrogation), label: String(b.label || '').slice(0, 80) };
    if (b.mode === 'custom') {
      s.phases = (Array.isArray(b.phases) ? b.phases : []).slice(0, 4).map((p) => ({ days: n(p.days, 365, 'Durée'), pct: Number(p.pct) }))
        .filter((p) => p.days > 0);
      if (!s.phases.length) throw bad('Indiquez au moins une période de maintien (durée et pourcentage)');
      if (s.phases.some((p) => !(p.pct > 0 && p.pct <= 100))) throw bad('Pourcentage de maintien invalide');
    }
    q.run('UPDATE companies SET sick_rules = ? WHERE id = ?', JSON.stringify(s), req.user.company_id);
    audit(req, 'arrets.settings', { mode: s.mode });
    res.json(A.settingsOf(company(req.user.company_id)));
  });

  // ---------- Liste et détail ----------
  app.get('/api/arrets', auth, (req, res) => {
    const c = company(req.user.company_id);
    const staff = isStaff(req);
    const empId = staff ? (req.query.employee_id ? Number(req.query.employee_id) : null) : req.user.employee_id;
    if (!staff && !empId) return res.json({ arrets: [] });
    const rows = q.all(`SELECT * FROM sick_leaves WHERE company_id = ? AND status != 'cancelled' ${empId ? 'AND employee_id = ?' : ''} ORDER BY start_date DESC, id DESC LIMIT 300`,
      ...[c.id, empId].filter((x) => x != null));
    const chainsBy = {};
    const out = rows.map((a) => {
      if (!chainsBy[a.employee_id]) chainsBy[a.employee_id] = employeeChains(q, q.get('SELECT * FROM employees WHERE id = ?', a.employee_id), c);
      const v = view(req, a, chainsBy[a.employee_id]);
      if (v.checklist) { v.todo = v.checklist.filter((x) => !x.done && !x.info).length; v.late = v.checklist.filter((x) => x.late).length; delete v.checklist; }
      delete v.segments; delete v.alternatives;
      return v;
    });
    res.json({ arrets: out, settings: staff ? A.settingsOf(c) : undefined, kinds: Object.fromEntries(Object.entries(A.KINDS).map(([k, v]) => [k, v.label])) });
  });

  app.get('/api/arrets/:id', auth, (req, res) => {
    const a = load(req, req.params.id);
    const c = company(req.user.company_id);
    const e = q.get('SELECT * FROM employees WHERE id = ?', a.employee_id);
    const chains = employeeChains(q, e, c);
    const v = view(req, a, chains);
    if (isStaff(req) && a.status === 'confirmed') {
      // Effet sur la paie, mois par mois
      const months = [];
      for (let m = a.start_date.slice(0, 7); m <= a.end_date.slice(0, 7);) {
        const [y, mo] = m.split('-').map(Number);
        const from = `${m}-01`, to = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
        months.push({ period: m, ...payrollFigures(q, e, c, from > a.start_date ? from : a.start_date, to < a.end_date ? to : a.end_date) });
        m = new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7);
      }
      v.months = months.map((x) => ({ period: x.period, phases: x.phases, ij_days: x.ij_days, ij_gross: x.ij_gross, ij_net: x.ij_net, subrogation: x.subrogation }));
    }
    v.prolongations = q.all("SELECT id, start_date, end_date FROM sick_leaves WHERE parent_id = ? AND status != 'cancelled' ORDER BY start_date", a.id);
    res.json(v);
  });

  // ---------- Déclaration ----------
  app.post('/api/arrets', auth, async (req, res, next) => {
    try {
      const b = req.body || {};
      const staff = isAdmin(req);
      const empId = staff ? Number(b.employee_id) : req.user.employee_id;
      if (!empId) throw bad('Salarié manquant');
      const e = ownEmployee(req, empId);
      if (!A.KINDS[b.kind]) throw bad("Nature de l'arrêt inconnue");
      if (!isDate(b.start_date) || !isDate(b.end_date) || b.end_date < b.start_date) throw bad('Dates invalides');
      if (A.daysBetween(b.start_date, b.end_date) > 400) throw bad('Arrêt trop long : vérifiez les dates');
      let parent = null;
      if (b.parent_id) {
        parent = q.get("SELECT * FROM sick_leaves WHERE id = ? AND employee_id = ? AND status != 'cancelled'", Number(b.parent_id), e.id);
        if (!parent) throw bad('Arrêt initial introuvable');
        const lastEnd = q.get("SELECT MAX(end_date) AS d FROM sick_leaves WHERE (id = ? OR parent_id = ?) AND status != 'cancelled'", parent.id, parent.id).d;
        if (b.start_date <= parent.start_date) throw bad("La prolongation doit commencer après le début de l'arrêt initial");
        if (A.daysBetween(lastEnd, b.start_date) > 3) throw bad("Une prolongation suit l'arrêt précédent : s'il y a eu une reprise, déclarez un nouvel arrêt");
      }
      const overlap = q.get(`SELECT id FROM sick_leaves WHERE employee_id = ? AND status != 'cancelled' AND start_date <= ? AND end_date >= ?`, e.id, b.end_date, b.start_date);
      if (overlap) throw bad('Un arrêt est déjà déclaré sur ces dates (pour une prolongation, choisissez « prolongation »)');
      if (b.accident_date && !isDate(b.accident_date)) throw bad("Date de l'accident invalide");
      if (b.received_date && !isDate(b.received_date)) throw bad('Date de réception invalide');
      const c = company(req.user.company_id);
      const kind = parent ? parent.kind : b.kind;
      const subrogation = b.subrogation === undefined ? (parent ? parent.subrogation : A.settingsOf(c).subrogation ? 1 : 0) : (b.subrogation ? 1 : 0);
      const r = q.run(`INSERT INTO sick_leaves (company_id, employee_id, parent_id, kind, start_date, end_date, accident_date, received_date, status, subrogation, note, created_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, c.id, e.id, parent ? parent.id : null, kind, b.start_date, b.end_date, b.accident_date || null,
        b.received_date || (staff ? null : today()), staff ? 'confirmed' : 'pending', subrogation, b.note ? String(b.note).slice(0, 500) : null, req.user.id);
      const a = q.get('SELECT * FROM sick_leaves WHERE id = ?', r.lastInsertRowid);
      if (!parent) await estimate(a);
      syncLeave(a);
      audit(req, 'arret.create', { id: a.id, employee_id: e.id, kind, start: a.start_date, end: a.end_date, by_employee: !staff });
      if (!staff) push?.toRh(c.id, e.id, { title: 'Arrêt de travail déclaré', body: `${e.first_name} ${e.last_name} : à valider`, url: '/#/arrets', tag: 'arrets' });
      res.status(201).json({ id: a.id, status: a.status });
    } catch (err) { next(err); }
  });

  /** Avis d'arrêt (volet employeur) ou attestation : déposé dans le coffre-fort du salarié. */
  // Relance en un clic : rappel des règles de transmission de l'arrêt de travail (une fois par jour et par salarié)
  const RAPPEL = "Rappel : en cas d'arrêt de travail, transmettez votre avis d'arrêt (volet 3, pour l'employeur) dans les 48 heures, et envoyez les volets 1 et 2 à votre caisse (CGSS), sauf si votre médecin l'a fait en ligne. Déposez-le dans ZotRH : Absences, Déclarer un arrêt de travail. Pour une prolongation, même délai.";
  const lastRelance = new Map();
  app.post('/api/arrets/relance', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const e = ownEmployee(req, b.employee_id);
    const key = `${e.id}`, prev = lastRelance.get(key) || 0;
    if (Date.now() - prev < 86400000) throw bad('Ce salarié a déjà été relancé il y a moins de 24 heures');
    lastRelance.set(key, Date.now());
    const extra = String(b.message || '').trim().slice(0, 400);
    push.toEmployee(e.id, { title: 'Arrêt de travail : merci de transmettre votre avis', body: `${extra ? `${extra} ` : ''}${RAPPEL}`, url: '/#/conges', tag: 'arrets' });
    audit(req, 'arret.relance', { employee_id: e.id });
    res.json({ ok: true, rappel: RAPPEL });
  });

  app.post('/api/arrets/:id/document', auth, express.raw({ type: DOC_TYPES, limit: '10mb' }), (req, res) => {
    const a = load(req, req.params.id);
    if (!isAdmin(req) && a.employee_id !== req.user.employee_id) throw new HttpError(403, 'Accès refusé');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Fichier manquant (PDF, PNG ou JPEG)');
    const e = q.get('SELECT first_name, last_name FROM employees WHERE id = ?', a.employee_id);
    const id = storeDocument(req, a.employee_id, 'arret', a.start_date.slice(0, 7), `Avis d'arrêt de travail du ${a.start_date.split('-').reverse().join('/')} - ${e.first_name} ${e.last_name}`, req.body);
    q.run("UPDATE documents SET folder = 'Arrêts de travail' WHERE id = ?", id);
    q.run('UPDATE sick_leaves SET document_id = ?, received_date = COALESCE(received_date, ?) WHERE id = ?', id, today(), a.id);
    audit(req, 'arret.document', { id: a.id });
    res.status(201).json({ document_id: id });
  });

  // ---------- Suivi par le service RH ----------
  const FLAGS = ['dsn_signaled_at', 'at_declared_at', 'reprise_visit_date', 'reprise_signaled_at', 'prevoyance_at', 'received_date', 'accident_date', 'reprise_date'];
  app.put('/api/arrets/:id', auth, role('admin'), async (req, res, next) => {
    try {
      const a = load(req, req.params.id), b = req.body || {};
      const set = {};
      for (const k of FLAGS) if (b[k] !== undefined) { if (b[k] !== null && b[k] !== '' && !isDate(b[k])) throw bad('Date invalide'); set[k] = b[k] || null; }
      if (b.end_date !== undefined) {
        if (!isDate(b.end_date) || b.end_date < a.start_date) throw bad('Date de fin invalide');
        const overlap = q.get(`SELECT id FROM sick_leaves WHERE employee_id = ? AND id != ? AND status != 'cancelled' AND start_date <= ? AND start_date > ? AND COALESCE(parent_id, 0) != ?`, a.employee_id, a.id, b.end_date, a.start_date, a.id);
        if (overlap) throw bad('La nouvelle date de fin chevauche un autre arrêt');
        set.end_date = b.end_date;
      }
      // Reprise anticipée : l'arrêt se termine la veille du retour
      if (set.reprise_date && set.reprise_date <= (set.end_date || a.end_date)) {
        if (set.reprise_date <= a.start_date) throw bad("La reprise doit être postérieure au début de l'arrêt");
        set.end_date = R.addDays(set.reprise_date, -1);
      }
      if (b.subrogation !== undefined) set.subrogation = b.subrogation ? 1 : 0;
      if (b.ijss_daily !== undefined) {
        if (b.ijss_daily === '' || b.ijss_daily === null) set.ijss_daily_cents = null;
        else { const v = Number(String(b.ijss_daily).replace(',', '.')); if (!(v >= 0 && v < 1000)) throw bad('Montant des IJSS invalide'); set.ijss_daily_cents = Math.round(v * 100); }
      }
      if (b.note !== undefined) set.note = b.note ? String(b.note).slice(0, 500) : null;
      if (b.kind !== undefined && !a.parent_id) { if (!A.KINDS[b.kind]) throw bad("Nature de l'arrêt inconnue"); set.kind = b.kind; }
      const keys = Object.keys(set);
      if (keys.length) q.run(`UPDATE sick_leaves SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => set[k]), a.id);
      if (set.kind) q.run('UPDATE sick_leaves SET kind = ? WHERE parent_id = ?', set.kind, a.id);
      const fresh = q.get('SELECT * FROM sick_leaves WHERE id = ?', a.id);
      if (set.kind && !a.parent_id) await estimate(fresh);
      syncLeave(fresh);
      audit(req, 'arret.update', { id: a.id, fields: keys });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  app.post('/api/arrets/:id/confirm', auth, role('admin'), async (req, res, next) => {
    try {
      const a = load(req, req.params.id);
      if (a.status !== 'pending') throw bad('Arrêt déjà validé');
      q.run("UPDATE sick_leaves SET status = 'confirmed' WHERE id = ?", a.id);
      const fresh = q.get('SELECT * FROM sick_leaves WHERE id = ?', a.id);
      if (!fresh.ijss_est && !fresh.parent_id) await estimate(fresh);
      syncLeave(fresh);
      audit(req, 'arret.confirm', { id: a.id });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });

  app.delete('/api/arrets/:id', auth, role('admin'), (req, res) => {
    const a = load(req, req.params.id);
    const ids = [a.id, ...q.all("SELECT id FROM sick_leaves WHERE parent_id = ? AND status != 'cancelled'", a.id).map((x) => x.id)];
    for (const id of ids) {
      q.run("UPDATE sick_leaves SET status = 'cancelled' WHERE id = ?", id);
      syncLeave(q.get('SELECT * FROM sick_leaves WHERE id = ?', id));
    }
    audit(req, 'arret.cancel', { id: a.id, with_prolongations: ids.length - 1 });
    res.json({ ok: true, cancelled: ids.length });
  });

  return { pendingCount: (companyId) => q.get("SELECT COUNT(*) AS n FROM sick_leaves WHERE company_id = ? AND status = 'pending'", companyId).n,
    lateTasks: (c) => {
      const out = [];
      const emps = q.all("SELECT DISTINCT e.* FROM sick_leaves s JOIN employees e ON e.id = s.employee_id WHERE s.company_id = ? AND s.status = 'confirmed' AND s.end_date >= ?", c.id, R.addDays(today(), -90));
      for (const e of emps) {
        for (const ch of employeeChains(q, e, c)) {
          for (const a of ch.items) {
            if (a.end_date < R.addDays(today(), -90)) continue;
            for (const t of A.checklist(a, ch, today())) if (t.late) out.push({ name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, employee_id: e.id, text: t.text, key: t.key });
          }
        }
      }
      return out;
    } };
}

module.exports = { register, employeeChains, payrollFigures };
