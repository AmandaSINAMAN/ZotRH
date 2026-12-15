'use strict';
// « Mes demandes » : toutes les demandes d'un salarié au même endroit (congés, corrections de badgeage,
// badger plus tôt / finir plus tard, retards à justifier, notes de frais, RIB, créneaux proposés), avec leur état.

const LEAVE = { CP: 'Congés payés', RECUP: 'Récupération (RCC)', SANS_SOLDE: 'Congé sans solde', MALADIE: 'Arrêt maladie', AUTRE: 'Autre absence' };
const TIME = { EARLY_START: 'Badger avant mon planning', EXTEND: 'Finir plus tard', LATE: 'Retard', OVERRUN: 'Départ après l\'heure prévue' };
const frDate = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');

const NAME = (r) => `${r.first_name} ${String(r.last_name || '').toUpperCase()}`;
const money = (c) => `${(c / 100).toFixed(2).replace('.', ',')} €`;

function register(app, { q, auth, role, bad }) {
  const safe = (fn) => { try { return fn(); } catch { return []; } }; // table pas encore créée sur une base ancienne

  /**
   * Espace « Demandes » (administrateur, responsable) : toutes les demandes des salariés au même endroit,
   * à traiter (en attente) ou traitées (30 derniers jours). Chaque ligne dit quelle décision est possible ici.
   */
  function inbox(req, done) {
    const c = req.user.company_id, admin = req.user.role === 'admin';
    const since = "datetime('now', '-30 days')";
    const out = [];
    const st = (pendingSql, doneSql) => (done ? doneSql : pendingSql);
    for (const l of q.all(`SELECT l.*, e.first_name, e.last_name, e.leave_balance_days FROM leave_requests l JOIN employees e ON e.id = l.employee_id
      WHERE l.company_id = ? AND ${st("l.status = 'pending'", `l.status IN ('approved','refused') AND COALESCE(l.decided_at, l.created_at) >= ${since}`)} ORDER BY l.start_date`, c)) {
      out.push({ type: 'conge', id: l.id, employee_id: l.employee_id, employee: NAME(l), title: LEAVE[l.type] || 'Absence',
        detail: `${l.start_date === l.end_date ? `le ${frDate(l.start_date)}` : `du ${frDate(l.start_date)} au ${frDate(l.end_date)}`}${l.hours ? ` (${String(l.hours).replace('.', ',')} h)` : l.days ? ` (${String(l.days).replace('.', ',')} j)` : ''}`,
        info: l.type === 'CP' && l.leave_balance_days != null ? `Solde de congés : ${String(Math.round(l.leave_balance_days * 100) / 100).replace('.', ',')} j` : null,
        reason: l.comment, created_at: l.created_at, decided_at: l.decided_at, status: l.status, decide: true, link: '#/conges' });
    }
    for (const r of q.all(`SELECT r.*, e.first_name, e.last_name FROM time_requests r JOIN employees e ON e.id = r.employee_id
      WHERE r.company_id = ? AND ${st("r.status IN ('pending','to_justify')", `r.status IN ('approved','refused') AND COALESCE(r.decided_at, r.created_at) >= ${since}`)} ORDER BY r.date`, c)) {
      out.push({ type: 'temps', id: r.id, employee_id: r.employee_id, employee: NAME(r), title: TIME[r.kind] || 'Badgeage',
        detail: `le ${frDate(r.date)}${r.minutes ? ` (${r.minutes} min)` : ''}${r.until_time ? ` jusqu'à ${r.until_time}` : ''}`,
        info: r.status === 'to_justify' ? 'Le salarié n\'a pas encore donné de justification' : null,
        reason: r.reason, created_at: r.created_at, decided_at: r.decided_at, status: r.status, decide: true, link: '#/temps-salaries' });
    }
    for (const f of safe(() => q.all(`SELECT f.*, e.first_name, e.last_name FROM punch_fix_requests f JOIN employees e ON e.id = f.employee_id
      WHERE f.company_id = ? AND ${st("f.status = 'pending'", `f.status IN ('approved','refused') AND COALESCE(f.decided_at, f.created_at) >= ${since}`)} ORDER BY f.ts`, c))) {
      const loc = new Date(new Date(f.ts).getTime() + 4 * 3600000).toISOString();
      out.push({ type: 'correction', id: f.id, employee_id: f.employee_id, employee: NAME(f), title: f.type === 'in' ? 'Arrivée oubliée' : 'Départ oublié',
        detail: `le ${frDate(loc)} à ${loc.slice(11, 16)}`, reason: f.reason, created_at: f.created_at, decided_at: f.decided_at, status: f.status, decide: true, link: '#/temps-salaries' });
    }
    for (const x of safe(() => q.all(`SELECT x.*, e.first_name, e.last_name FROM expense_claims x JOIN employees e ON e.id = x.employee_id
      WHERE x.company_id = ? AND ${st("x.status = 'pending'", `x.status IN ('approved','refused') AND COALESCE(x.decided_at, x.created_at) >= ${since}`)} ORDER BY x.date`, c))) {
      out.push({ type: 'frais', id: x.id, employee_id: x.employee_id, employee: NAME(x), title: 'Note de frais',
        detail: `${x.label}${x.amount_cents != null ? ` : ${money(x.amount_cents)}` : x.km ? ` : ${x.km} km` : ''} (${frDate(x.date)})`,
        info: !x.document_id && x.category !== 'km' ? 'Justificatif manquant' : null, document_id: x.document_id || null,
        reason: x.comment, created_at: x.created_at, decided_at: x.decided_at, status: x.status, decide: true, link: '#/frais' });
    }
    if (admin) {
      for (const b of safe(() => q.all(`SELECT r.*, e.first_name, e.last_name FROM iban_requests r JOIN employees e ON e.id = r.employee_id
        WHERE r.company_id = ? AND ${st("r.status = 'pending'", `r.status IN ('approved','refused') AND COALESCE(r.decided_at, r.created_at) >= ${since}`)}`, c))) {
        out.push({ type: 'rib', id: b.id, employee_id: b.employee_id, employee: NAME(b), title: 'Changement de RIB',
          detail: 'Nouveau compte pour le versement du salaire', info: 'À vérifier de vive voix avec le salarié avant de valider (risque de fraude)',
          document_id: b.document_id || null, reason: b.note, created_at: b.created_at, decided_at: b.decided_at, status: b.status, decide: true, verify: true, link: '#/salaries' });
      }
      for (const r of safe(() => q.all(`SELECT * FROM signup_requests WHERE company_id = ? AND ${st("status = 'pending'", `status IN ('approved','refused') AND COALESCE(decided_at, created_at) >= ${since}`)}`, c))) {
        out.push({ type: 'acces', id: r.id, employee_id: r.employee_id || null, employee: NAME(r), title: 'Demande d\'accès à ZotRH',
          detail: 'Le salarié veut créer son espace', created_at: r.created_at, decided_at: r.decided_at, status: r.status === 'approved' ? 'approved' : r.status, decide: false, link: '#/salaries' });
      }
    }
    for (const s of safe(() => q.all(`SELECT sh.*, e.first_name, e.last_name FROM shifts sh JOIN employees e ON e.id = sh.employee_id
      WHERE sh.company_id = ? AND sh.proposed_by IS NOT NULL AND ${st('sh.published = 0', `sh.published = 1 AND sh.updated_at >= ${since}`)} ORDER BY sh.date`, c))) {
      out.push({ type: 'creneau', id: s.id, employee_id: s.employee_id, employee: NAME(s), title: 'Créneau proposé',
        detail: `${s.label ? `${s.label}, ` : ''}le ${frDate(s.date)} de ${s.start_time} à ${s.end_time}`, created_at: s.updated_at, status: s.published ? 'approved' : 'pending', decide: true, link: '#/planning' });
    }
    for (const p of safe(() => q.all(`SELECT p.*, u.display_name, u.email, e.first_name, e.last_name FROM posts p LEFT JOIN users u ON u.id = p.author_id
      LEFT JOIN employees e ON e.id = u.employee_id WHERE p.company_id = ? AND p.status = 'pending'`, c))) {
      if (done) break;
      out.push({ type: 'annonce', id: p.id, employee_id: null, employee: p.first_name ? NAME(p) : (p.display_name || 'Salarié'), title: 'Annonce à publier',
        detail: String(p.title).slice(0, 120), created_at: p.created_at, status: 'pending', decide: true, approve_only: true, link: '#/annonces' });
    }
    out.sort((a, b) => (done ? String(b.decided_at || b.created_at).localeCompare(String(a.decided_at || a.created_at)) : String(a.created_at).localeCompare(String(b.created_at))));
    return out;
  }
  const TYPES = { conge: 'Congés et absences', temps: 'Heures et badgeage', correction: 'Oublis de badgeage', frais: 'Notes de frais', rib: 'Changements de RIB', acces: 'Accès à ZotRH', creneau: 'Créneaux proposés', annonce: 'Annonces' };
  app.get('/api/demandes', auth, role('admin', 'manager'), (req, res) => {
    const done = req.query.vue === 'traitees';
    const items = inbox(req, done);
    const pending = done ? inbox(req, false) : items;
    res.json({ types: TYPES, items, pending: pending.filter((x) => x.status === 'pending').length,
      by_type: Object.fromEntries(Object.keys(TYPES).map((k) => [k, pending.filter((x) => x.type === k && x.status === 'pending').length])) });
  });
  app.get('/api/demandes/count', auth, role('admin', 'manager'), (req, res) => {
    res.json({ pending: inbox(req, false).filter((x) => x.status === 'pending').length });
  });

  app.get('/api/me/demandes', auth, (req, res) => {
    const e = req.user.employee_id;
    if (!e) throw bad('Aucune fiche salarié liée à ce compte');
    const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
    const out = [];
    const add = (x) => out.push(x);
    for (const l of q.all('SELECT * FROM leave_requests WHERE employee_id = ? AND (status = \'pending\' OR created_at >= ?) ORDER BY created_at DESC', e, since)) {
      add({ kind: 'conge', id: l.id, title: LEAVE[l.type] || 'Absence', detail: l.start_date === l.end_date ? `le ${frDate(l.start_date)}` : `du ${frDate(l.start_date)} au ${frDate(l.end_date)}`,
        created_at: l.created_at, status: l.status, note: l.status === 'refused' ? l.comment : null, link: '#/conges', can_cancel: l.status === 'pending' });
    }
    for (const r of q.all('SELECT * FROM time_requests WHERE employee_id = ? AND (status IN (\'pending\', \'to_justify\') OR created_at >= ?) ORDER BY created_at DESC', e, since)) {
      add({ kind: 'temps', id: r.id, title: TIME[r.kind] || 'Badgeage', detail: `le ${frDate(r.date)}${r.minutes ? ` (${r.minutes} min)` : ''}${r.until_time ? ` jusqu'à ${r.until_time}` : ''}`,
        created_at: r.created_at, status: r.status, note: r.decision_note, link: '#/badger' });
    }
    try {
      for (const f of q.all('SELECT * FROM punch_fix_requests WHERE employee_id = ? AND (status = \'pending\' OR created_at >= ?) ORDER BY created_at DESC', e, since)) {
        const loc = new Date(new Date(f.ts).getTime() + 4 * 3600000).toISOString();
        add({ kind: 'correction', id: f.id, title: f.type === 'in' ? 'Arrivée oubliée' : 'Départ oublié', detail: `le ${frDate(loc)} à ${loc.slice(11, 16)}`, created_at: f.created_at, status: f.status, note: f.decision_note, link: '#/temps' });
      }
    } catch { /* table pas encore créée */ }
    for (const x of q.all('SELECT * FROM expense_claims WHERE employee_id = ? AND (status = \'pending\' OR created_at >= ?) ORDER BY created_at DESC', e, since)) {
      add({ kind: 'frais', id: x.id, title: 'Note de frais', detail: `${x.label}${x.amount_cents != null ? ` : ${(x.amount_cents / 100).toFixed(2).replace('.', ',')} €` : x.km ? ` : ${x.km} km` : ''} (${frDate(x.date)})`,
        created_at: x.created_at, status: x.status, note: x.status === 'refused' ? x.comment : null, link: '#/frais' });
    }
    try {
      for (const b of q.all("SELECT * FROM iban_requests WHERE employee_id = ? AND status != 'replaced' AND (status = 'pending' OR created_at >= ?) ORDER BY created_at DESC", e, since)) {
        add({ kind: 'rib', id: b.id, title: 'Changement de RIB', detail: '', created_at: b.created_at, status: b.status === 'cancelled' ? 'cancelled' : b.status, note: b.note, link: '#/mes-coordonnees' });
      }
    } catch { /* table pas encore créée */ }
    for (const s of q.all('SELECT * FROM shifts WHERE employee_id = ? AND proposed_by = ? AND date >= ? ORDER BY date DESC', e, req.user.id, since)) {
      add({ kind: 'creneau', id: s.id, title: 'Créneau ajouté', detail: `${s.label ? `${s.label}, ` : ''}le ${frDate(s.date)} de ${s.start_time} à ${s.end_time}`,
        created_at: s.updated_at, status: s.published ? (s.informed ? 'informed' : 'approved') : 'pending', link: '#/planning' });
    }
    out.sort((a, b) => (a.status === 'to_justify' || a.status === 'pending' ? 0 : 1) - (b.status === 'to_justify' || b.status === 'pending' ? 0 : 1) || String(b.created_at).localeCompare(String(a.created_at)));
    res.json({ items: out, pending: out.filter((x) => x.status === 'pending').length, to_do: out.filter((x) => x.status === 'to_justify').length });
  });
}

module.exports = { register };
