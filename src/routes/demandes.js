'use strict';
// « Mes demandes » : toutes les demandes d'un salarié au même endroit (congés, corrections de badgeage,
// badger plus tôt / finir plus tard, retards à justifier, notes de frais, RIB, créneaux proposés), avec leur état.

const LEAVE = { CP: 'Congés payés', RECUP: 'Récupération (RCC)', SANS_SOLDE: 'Congé sans solde', MALADIE: 'Arrêt maladie', AUTRE: 'Autre absence' };
const TIME = { EARLY_START: 'Badger avant mon planning', EXTEND: 'Finir plus tard', LATE: 'Retard', OVERRUN: 'Départ après l\'heure prévue' };
const frDate = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');

function register(app, { q, auth, bad }) {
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
