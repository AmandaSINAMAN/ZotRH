'use strict';
// Pilotage › Mes tâches : liste personnelle de choses à faire, de réflexions et de rappels.
// Strictement privée : chaque compte (administrateur ou manager) ne voit que ses propres notes, même au sein
// de la même entreprise. Le titre et la note sont chiffrés en base, car ils contiennent souvent des informations
// sensibles sur des salariés. Rien n'est envoyé par e-mail.

const R = require('../lib/reunion');

const KINDS = ['todo', 'idee', 'rappel'];
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

function register(app, ctx) {
  const { q, db, auth, role, bad, HttpError, clock, encrypt, decrypt, ownEmployee, google } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS admin_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    title_enc TEXT NOT NULL, note_enc TEXT, kind TEXT NOT NULL DEFAULT 'todo', due_date TEXT, starred INTEGER NOT NULL DEFAULT 0,
    employee_id INTEGER, done_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT);
    CREATE INDEX IF NOT EXISTS admin_tasks_owner ON admin_tasks (company_id, user_id);`);
  // Choix par tâche : dans l'agenda (abonnement iCalendar) et/ou dans Google Tasks
  const cols = new Set(q.all('PRAGMA table_info(admin_tasks)').map((c) => c.name));
  if (!cols.has('in_agenda')) db.exec('ALTER TABLE admin_tasks ADD COLUMN in_agenda INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('gsync')) db.exec('ALTER TABLE admin_tasks ADD COLUMN gsync INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('gtask_id')) db.exec('ALTER TABLE admin_tasks ADD COLUMN gtask_id TEXT');
  if (!cols.has('gsynced_ms')) db.exec('ALTER TABLE admin_tasks ADD COLUMN gsynced_ms INTEGER');

  const today = () => R.localDate(clock());
  const mine = (req, id) => {
    const t = q.get('SELECT * FROM admin_tasks WHERE id = ? AND company_id = ? AND user_id = ?', Number(id), req.user.company_id, req.user.id);
    if (!t) throw new HttpError(404, 'Tâche introuvable');
    return t;
  };
  const show = (t) => {
    const e = t.employee_id ? q.get('SELECT id, first_name, last_name FROM employees WHERE id = ? AND company_id = ?', t.employee_id, t.company_id) : null;
    return {
      id: t.id, title: decrypt(t.title_enc), note: decrypt(t.note_enc), kind: t.kind, due_date: t.due_date, starred: Boolean(t.starred),
      done_at: t.done_at, created_at: t.created_at, employee_id: e ? e.id : null, employee: e ? `${e.first_name} ${e.last_name}` : null,
      in_agenda: Boolean(t.in_agenda), gsync: Boolean(t.gsync), in_google: Boolean(t.gtask_id),
    };
  };
  const clean = (req, b, prev) => {
    const out = {};
    if (b.title !== undefined || !prev) {
      const title = String(b.title ?? '').trim();
      if (!title) throw bad('Écrivez au moins quelques mots');
      if (title.length > 300) throw bad('Titre trop long (300 caractères au plus) : mettez le détail dans la note');
      out.title_enc = encrypt(title);
    }
    if (b.note !== undefined) {
      const note = String(b.note ?? '').trim();
      if (note.length > 5000) throw bad('Note trop longue (5 000 caractères au plus)');
      out.note_enc = note ? encrypt(note) : null;
    }
    if (b.kind !== undefined) { if (!KINDS.includes(b.kind)) throw bad('Type inconnu'); out.kind = b.kind; }
    if (b.due_date !== undefined) { if (b.due_date && !isDate(b.due_date)) throw bad('Date invalide'); out.due_date = b.due_date || null; }
    if (b.starred !== undefined) out.starred = b.starred ? 1 : 0;
    if (b.in_agenda !== undefined) out.in_agenda = b.in_agenda ? 1 : 0;
    if (b.gsync !== undefined) out.gsync = b.gsync ? 1 : 0;
    if (b.employee_id !== undefined) out.employee_id = b.employee_id ? ownEmployee(req, b.employee_id).id : null;
    if (b.done !== undefined) out.done_at = b.done ? (prev?.done_at || new Date(clock()).toISOString()) : null;
    return out;
  };

  /** Nombre de tâches en retard ou pour aujourd'hui (pastille du menu et tableau de bord). */
  const dueCount = (companyId, userId) => q.get(`SELECT COUNT(*) AS n FROM admin_tasks WHERE company_id = ? AND user_id = ?
    AND done_at IS NULL AND kind != 'idee' AND due_date IS NOT NULL AND due_date <= ?`, companyId, userId, today()).n;

  app.get('/api/taches', auth, role('admin', 'manager'), (req, res) => {
    const rows = q.all(`SELECT * FROM admin_tasks WHERE company_id = ? AND user_id = ?
      ORDER BY done_at IS NOT NULL, done_at DESC, due_date IS NULL, due_date, starred DESC, id DESC`, req.user.company_id, req.user.id);
    res.json({ today: today(), items: rows.map(show) });
  });

  app.get('/api/taches/count', auth, role('admin', 'manager'), (req, res) => {
    res.json({ due: dueCount(req.user.company_id, req.user.id) });
  });

  const linked = (req) => Boolean(google?.linkOf(req.user.company_id, req.user.id));
  app.post('/api/taches', auth, role('admin', 'manager'), (req, res) => {
    const b = req.body || {};
    const v = clean(req, b);
    // Google Tasks connecté : les nouvelles tâches y partent par défaut (option « automatique »), sauf choix contraire
    if (v.gsync === undefined) v.gsync = linked(req) && google.linkOf(req.user.company_id, req.user.id).auto_new ? 1 : 0;
    if (!linked(req)) v.gsync = 0;
    const r = q.run(`INSERT INTO admin_tasks (company_id, user_id, title_enc, note_enc, kind, due_date, starred, employee_id, in_agenda, gsync)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, req.user.company_id, req.user.id, v.title_enc, v.note_enc || null, v.kind || 'todo', v.due_date || null, v.starred || 0, v.employee_id || null, v.in_agenda || 0, v.gsync);
    if (v.gsync) google.schedule(req.user.company_id, req.user.id);
    res.status(201).json(show(mine(req, r.lastInsertRowid)));
  });

  app.put('/api/taches/:id', auth, role('admin', 'manager'), async (req, res, next) => {
    try {
      const t = mine(req, req.params.id);
      const v = clean(req, req.body || {}, t);
      if (v.gsync && !linked(req)) throw bad('Connectez d\'abord votre compte Google (en haut de Mes tâches)');
      // Case « Google Tasks » décochée : la tâche est retirée de Google, elle reste dans ZotRH
      if (v.gsync === 0 && t.gtask_id) {
        try { await google.removeRemote(req.user.company_id, req.user.id, t.gtask_id); } catch { /* retirée plus tard à la main dans Google */ }
        v.gtask_id = null; v.gsynced_ms = null;
      }
      const keys = Object.keys(v);
      if (keys.length) q.run(`UPDATE admin_tasks SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => v[k]), t.id);
      const after = mine(req, t.id);
      if (after.gsync) google.schedule(req.user.company_id, req.user.id);
      res.json(show(after));
    } catch (e) { next(e); }
  });

  app.delete('/api/taches/:id', auth, role('admin', 'manager'), async (req, res, next) => {
    try {
      const t = mine(req, req.params.id);
      if (t.gtask_id) { try { await google.removeRemote(req.user.company_id, req.user.id, t.gtask_id); } catch { /* déjà supprimée */ } }
      q.run('DELETE FROM admin_tasks WHERE id = ?', t.id);
      res.json({ ok: true });
    } catch (e) { next(e); }
  });

  return { dueCount };
}

module.exports = { register };
