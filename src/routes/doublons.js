'use strict';
// Fiches salarié en double (ex. la fiche créée à l'inscription de l'administrateur et celle reprise d'un
// tableau) : détection par nom et prénom, puis fusion. Tout ce qui est rattaché à la fiche retirée
// (documents, pointages, congés, suivi RH, comptes…) passe sur la fiche conservée ; les champs vides de
// la fiche conservée sont complétés.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
const nameKey = (e) => `${norm(e.first_name)} ${norm(e.last_name)}`.split(' ').filter(Boolean).sort().join(' ');

/** Un vrai numéro (au moins 6 chiffres) : « OK » ou « Perso » venus d'un tableau ne sont pas des numéros. */
const isPhone = (v) => (String(v || '').match(/\d/g) || []).length >= 6;
const isMail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || ''));

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError } = ctx;
  const nk = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
  /**
   * Fiche masquée (compte d'administration retiré des salariés : hors effectif et inactive, sans compte relié) qui
   * porte le même nom qu'une seule fiche en poste : c'est la même personne. Ses documents et bulletins sont replacés
   * sur la fiche en poste, sinon ils restent invisibles dans le coffre-fort.
   */
  function rehomeHidden(companyId) {
    const all = q.all(`SELECT id, company_id, first_name, last_name, active, hors_effectif FROM employees${companyId ? ' WHERE company_id = ?' : ''}`, ...(companyId ? [companyId] : []));
    let moved = 0;
    for (const h of all.filter((e) => e.hors_effectif && !e.active)) {
      if (q.get('SELECT 1 FROM users WHERE employee_id = ?', h.id)) continue;
      try { if (q.get('SELECT 1 FROM memberships WHERE employee_id = ?', h.id)) continue; } catch { /* table absente */ }
      const live = all.filter((e) => e.company_id === h.company_id && e.id !== h.id && e.active && !e.hors_effectif && nk(e.first_name) === nk(h.first_name) && nk(e.last_name) === nk(h.last_name));
      if (live.length !== 1) continue;
      moved += Number(q.run('UPDATE documents SET employee_id = ? WHERE employee_id = ?', live[0].id, h.id).changes || 0);
      try { moved += Number(q.run('UPDATE OR IGNORE payslips SET employee_id = ? WHERE employee_id = ?', live[0].id, h.id).changes || 0); } catch { /* */ }
    }
    return moved;
  }
  ctx.rehomeHidden = rehomeHidden;
  try { const n = rehomeHidden(); if (n) console.log(`${n} document(s) replacé(s) depuis des fiches masquées vers la fiche en poste`); } catch { /* base en cours de création */ }

  /** Tables et colonnes qui désignent un salarié (relu à chaque fusion : les modules ajoutent leurs tables). */
  function refs() {
    const out = [];
    for (const t of q.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")) {
      for (const c of q.all(`PRAGMA table_info("${t.name}")`)) {
        if (t.name === 'employees' && c.name === 'manager_id') out.push([t.name, c.name]);
        else if (t.name !== 'employees' && /(^|_)employee_id$/.test(c.name)) out.push([t.name, c.name]);
      }
    }
    return out;
  }

  // Nettoyage : « OK » repris d'une colonne de matériel n'est pas un numéro de téléphone
  for (const e of q.all("SELECT id, phone_pro, email_pro FROM employees WHERE (phone_pro IS NOT NULL AND phone_pro <> '') OR (email_pro IS NOT NULL AND email_pro <> '')")) {
    if (e.phone_pro && !isPhone(e.phone_pro)) q.run('UPDATE employees SET phone_pro = NULL WHERE id = ?', e.id);
    if (e.email_pro && !isMail(e.email_pro)) q.run('UPDATE employees SET email_pro = NULL WHERE id = ?', e.id);
  }

  // Colonne « Téléphone / Mail » d'un tableau de suivi rangée dans « Contact personnel » : ce sont en général les
  // coordonnées pro (adresse @entreprise). On les déplace vers le téléphone et l'e-mail pro quand ceux-ci sont vides.
  const PUBLIC_MAIL = /@(gmail|hotmail|outlook|live|yahoo|icloud|me|orange|wanadoo|free|sfr|laposte|aol|gmx|protonmail)\./i;
  for (const e of q.all("SELECT id, personal_contact, phone_pro, email_pro FROM employees WHERE personal_contact IS NOT NULL AND personal_contact <> ''")) {
    let rest = String(e.personal_contact);
    const phone = (/(\+?\d[\d .-]{7,}\d)/.exec(rest) || [])[1];
    if (phone) rest = rest.replace(phone, ' ');
    const mail = (/[A-Za-z][^\s@;,/]*@[^\s@;,/]+\.[a-z]{2,}/i.exec(rest) || [])[0];
    if (!mail || PUBLIC_MAIL.test(mail)) continue; // adresse personnelle : on ne touche à rien
    const upd = {};
    if (!e.email_pro) upd.email_pro = mail;
    if (phone && !e.phone_pro) upd.phone_pro = phone.trim();
    if (!Object.keys(upd).length) continue;
    const left = rest.replace(mail, ' ').replace(/[\s·/;,-]+/g, ' ').trim();
    q.run(`UPDATE employees SET ${Object.keys(upd).map((k) => `${k} = ?`).join(', ')}, personal_contact = ? WHERE id = ?`, ...Object.values(upd), left || null, e.id);
  }

  /** Saisie rapide des coordonnées professionnelles (annuaire). */
  // ---------- Prénom et nom inversés ou écrits en majuscules ----------
  const N = require('../lib/noms');
  app.get('/api/employees/noms-a-verifier', auth, role('admin'), (req, res) => {
    const rows = q.all('SELECT id, first_name, last_name, job_title, active FROM employees WHERE company_id = ? ORDER BY active DESC, last_name', req.user.company_id);
    res.json(rows.map((e) => { const p = N.proposal(e); return p && { id: e.id, first_name: e.first_name, last_name: e.last_name, job_title: e.job_title, active: e.active, ...p }; }).filter(Boolean));
  });
  app.post('/api/employees/noms', auth, role('admin'), (req, res) => {
    const rows = Array.isArray((req.body || {}).rows) ? req.body.rows.slice(0, 2000) : [];
    let updated = 0;
    db.exec('BEGIN');
    try {
      for (const r of rows) {
        const first = String(r.first_name || '').trim().slice(0, 80), last = String(r.last_name || '').trim().slice(0, 80);
        if (!first || !last) throw bad('Prénom et nom obligatoires');
        updated += Number(q.run('UPDATE employees SET first_name = ?, last_name = ? WHERE id = ? AND company_id = ?', N.capFirst(first), last.toUpperCase(), r.id, req.user.company_id).changes);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'employee.noms', { updated });
    res.json({ updated });
  });

  app.post('/api/employees/coordonnees', auth, role('admin'), (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 1000) : [];
    let updated = 0;
    for (const r of rows) {
      const phone = String(r.phone_pro || '').trim().slice(0, 30), mail = String(r.email_pro || '').trim().slice(0, 120);
      if (phone && !isPhone(phone)) throw bad(`Numéro invalide : « ${phone} »`);
      if (mail && !isMail(mail)) throw bad(`E-mail invalide : « ${mail} »`);
      updated += q.run('UPDATE employees SET phone_pro = ?, email_pro = ?, no_pro_contact = ? WHERE id = ? AND company_id = ?', phone || null, mail || null, r.no_pro && !phone && !mail ? 1 : 0, Number(r.id), req.user.company_id).changes;
    }
    audit(req, 'employee.coordonnees', { updated });
    res.json({ updated });
  });

  app.get('/api/employees/doublons', auth, role('admin'), (req, res) => {
    const emps = q.all('SELECT id, first_name, last_name, job_title, start_date, active, hors_effectif FROM employees WHERE company_id = ?', req.user.company_id);
    // Même personne : mêmes mots (ordre et accents ignorés), ou même nom et même premier prénom
    const parent = new Map(emps.map((e) => [e.id, e.id]));
    const find = (x) => (parent.get(x) === x ? x : find(parent.get(x)));
    const union = (a, b) => parent.set(find(a), find(b));
    const keys = new Map();
    for (const e of emps) {
      const first = norm(e.first_name).split(' ')[0], last = norm(e.last_name);
      for (const k of [nameKey(e), first && last ? `${last}|${first}` : '', first && last ? `${first}|${last}` : ''].filter(Boolean)) {
        if (keys.has(k)) union(e.id, keys.get(k)); else keys.set(k, e.id);
      }
    }
    // Nom et prénom inversés (« SINAMAN Amanda » saisi prénom = SINAMAN) : déjà couverts par nameKey
    const groups = new Map();
    for (const e of emps) { const r = find(e.id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(e); }
    const count = (id) => ['documents', 'punches', 'leave_requests', 'employee_records'].reduce((s, t) => { try { return s + q.get(`SELECT COUNT(*) AS n FROM ${t} WHERE employee_id = ?`, id).n; } catch { return s; } }, 0);
    const linked = (id) => Boolean(q.get('SELECT 1 FROM users WHERE employee_id = ?', id) || q.get('SELECT 1 FROM memberships WHERE employee_id = ?', id));
    res.json([...groups.values()].filter((g) => g.length > 1).map((g) => g.map((e) => ({ ...e, items: count(e.id), account: linked(e.id) }))));
  });

  /** Supprimer une fiche vide (créée par erreur) : refusé si elle porte des données (bulletins, documents, pointages…). */
  app.delete('/api/employees/:id/fiche', auth, role('admin'), (req, res) => {
    const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!e) throw new HttpError(404, 'Fiche introuvable');
    if (q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id) || q.get('SELECT 1 FROM memberships WHERE employee_id = ?', e.id)) throw bad("Cette fiche est reliée à un compte de connexion : utilisez plutôt « Fusionner » avec la bonne fiche");
    const used = ['payslips', 'documents', 'punches', 'leave_requests', 'employee_records', 'contracts', 'sick_leaves', 'expense_claims'].filter((t) => { try { return q.get(`SELECT 1 FROM ${t} WHERE employee_id = ? LIMIT 1`, e.id); } catch { return false; } });
    if (used.length) throw bad("Cette fiche contient déjà des données (bulletins, documents, pointages…) : utilisez « Fusionner » pour les garder sur la bonne fiche");
    db.exec('BEGIN');
    try { for (const [t, c] of refs()) if (t !== 'employees') q.run(`DELETE FROM "${t}" WHERE "${c}" = ?`, e.id); q.run('UPDATE employees SET manager_id = NULL WHERE manager_id = ?', e.id); q.run('DELETE FROM employees WHERE id = ?', e.id); db.exec('COMMIT'); }
    catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'employee.delete_empty', { id: e.id });
    res.json({ ok: true });
  });

  /**
   * Compte d'administration retiré des salariés : le compte (administrateur ou responsable) n'est plus relié à cette
   * fiche, qui disparaît si elle est vide (sinon elle passe hors effectif et inactive). Le compte reste un compte de
   * gestion ; la personne garde, si elle est salariée, sa vraie fiche (avec son propre espace salarié sur invitation).
   */
  app.post('/api/employees/:id/retirer-admin', auth, role('admin'), (req, res) => {
    const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!e) throw new HttpError(404, 'Fiche introuvable');
    const accounts = q.all("SELECT id, role FROM users WHERE employee_id = ?", e.id);
    const mem = q.all("SELECT user_id, role FROM memberships WHERE employee_id = ? AND company_id = ?", e.id, req.user.company_id);
    if (![...accounts, ...mem].some((x) => ['admin', 'manager'].includes(x.role))) throw bad("Cette fiche n'est pas reliée à un compte d'administration");
    if ([...accounts, ...mem].some((x) => x.role === 'employee')) throw bad('Cette fiche est aussi le compte salarié de quelqu\'un : utilisez « Fusionner »');
    const used = ['payslips', 'documents', 'punches', 'leave_requests', 'employee_records', 'contracts', 'sick_leaves', 'expense_claims'].some((t) => { try { return q.get(`SELECT 1 FROM ${t} WHERE employee_id = ? LIMIT 1`, e.id); } catch { return false; } });
    db.exec('BEGIN');
    try {
      q.run("UPDATE users SET employee_id = NULL WHERE employee_id = ? AND role IN ('admin','manager')", e.id);
      q.run("UPDATE memberships SET employee_id = NULL WHERE employee_id = ? AND role IN ('admin','manager')", e.id);
      if (used) { q.run('UPDATE employees SET hors_effectif = 1, active = 0 WHERE id = ?', e.id); rehomeHidden(req.user.company_id); }
      else {
        for (const [t, c] of refs()) if (t !== 'employees') q.run(`DELETE FROM "${t}" WHERE "${c}" = ?`, e.id);
        q.run('UPDATE employees SET manager_id = NULL WHERE manager_id = ?', e.id);
        q.run('DELETE FROM employees WHERE id = ?', e.id);
      }
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'employee.retirer_admin', { id: e.id, kept: used });
    res.json({ ok: true, removed: !used });
  });

  app.post('/api/employees/fusion', auth, role('admin'), (req, res) => {
    const keep = Number(req.body?.keep_id), drop = Number(req.body?.drop_id);
    if (!keep || !drop || keep === drop) throw bad('Choisissez la fiche à garder et celle à retirer');
    const K = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', keep, req.user.company_id);
    const D = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', drop, req.user.company_id);
    if (!K || !D) throw new HttpError(404, 'Fiche introuvable');
    db.exec('BEGIN');
    try {
      // Champs vides de la fiche conservée complétés par l'autre fiche
      const cols = q.all('PRAGMA table_info(employees)').map((c) => c.name).filter((c) => !['id', 'company_id'].includes(c));
      const fill = cols.filter((c) => (K[c] === null || K[c] === '') && D[c] !== null && D[c] !== '');
      if (fill.length) q.run(`UPDATE employees SET ${fill.map((c) => `"${c}" = ?`).join(', ')} WHERE id = ?`, ...fill.map((c) => D[c]), keep);
      for (const [t, c] of refs()) {
        // Les lignes en conflit (même mois, même date…) restent sur la fiche retirée et partent avec elle
        q.run(`UPDATE OR IGNORE "${t}" SET "${c}" = ? WHERE "${c}" = ?`, keep, drop);
        if (t !== 'employees') q.run(`DELETE FROM "${t}" WHERE "${c}" = ?`, drop);
      }
      if (!D.hors_effectif) q.run('UPDATE employees SET hors_effectif = 0 WHERE id = ?', keep); // une vraie fiche salarié reste dans l'effectif
      q.run('DELETE FROM employees WHERE id = ?', drop);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    audit(req, 'employee.merge', { keep_id: keep, drop_id: drop });
    res.json({ ok: true });
  });
}

module.exports = { register, nameKey, isPhone };
