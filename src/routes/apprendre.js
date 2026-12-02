'use strict';
// Espace « Apprendre » : dictionnaire RH et paie (intégré + termes ajoutés par l'entreprise), micro-formations
// pas à pas, liens et formations courtes ajoutés par l'administrateur. Progression de lecture par utilisateur.
const G = require('../lib/glossaire');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS learn_items (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('terme', 'lien')), title TEXT NOT NULL, body TEXT, url TEXT, category TEXT, audience TEXT NOT NULL DEFAULT 'tous',
      created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS learn_progress (user_id INTEGER NOT NULL, item TEXT NOT NULL, done_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, item));`);
  const str = (v, n) => String(v ?? '').trim().slice(0, n);
  const staff = (req) => ['admin', 'manager'].includes(req.user.role);

  app.get('/api/apprendre', auth, (req, res) => {
    const own = q.all('SELECT * FROM learn_items WHERE company_id = ? ORDER BY created_at DESC', req.user.company_id)
      .filter((x) => x.audience === 'tous' || staff(req));
    const done = new Set(q.all('SELECT item FROM learn_progress WHERE user_id = ?', req.user.id).map((x) => x.item));
    res.json({
      termes: [...G.TERMES.map((t, i) => ({ id: `g${i}`, ...t, builtin: true })), ...own.filter((x) => x.kind === 'terme').map((x) => ({ id: `t${x.id}`, terme: x.title, cat: x.category || 'Entreprise', def: x.body, ref: x.url || '', own_id: x.id }))]
        .sort((a, b) => a.terme.localeCompare(b.terme, 'fr')),
      modules: G.MODULES.filter(() => staff(req)).map((m) => ({ ...m, done: done.has(`m:${m.key}`) })),
      liens: own.filter((x) => x.kind === 'lien').map((x) => ({ id: x.id, title: x.title, body: x.body, url: x.url, category: x.category, audience: x.audience, done: done.has(`l:${x.id}`) })),
      can_edit: req.user.role === 'admin',
    });
  });
  app.post('/api/apprendre', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const kind = b.kind === 'terme' ? 'terme' : 'lien';
    const title = str(b.title, 150); if (!title) throw bad(kind === 'terme' ? 'Terme obligatoire' : 'Titre obligatoire');
    const url = str(b.url, 500);
    if (url && !/^https:\/\//i.test(url) && kind === 'lien') throw bad('Le lien doit commencer par https://');
    if (kind === 'lien' && !url && !str(b.body, 10)) throw bad('Indiquez un lien ou un contenu');
    const r = q.run('INSERT INTO learn_items (company_id, kind, title, body, url, category, audience, created_by) VALUES (?,?,?,?,?,?,?,?)', req.user.company_id, kind, title,
      str(b.body, 5000) || null, url || null, str(b.category, 60) || null, b.audience === 'equipe' ? 'equipe' : 'tous', req.user.id);
    audit(req, 'apprendre.ajout', { kind });
    res.status(201).json({ id: Number(r.lastInsertRowid) });
  });
  app.delete('/api/apprendre/:id', auth, role('admin'), (req, res) => {
    const x = q.get('SELECT id FROM learn_items WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!x) throw new HttpError(404, 'Introuvable');
    q.run('DELETE FROM learn_items WHERE id = ?', x.id);
    res.json({ ok: true });
  });
  app.post('/api/apprendre/fait', auth, (req, res) => {
    const item = str(req.body?.item, 60); if (!/^(m|l):[\w-]+$/.test(item)) throw bad('Élément inconnu');
    if (req.body?.done === false) q.run('DELETE FROM learn_progress WHERE user_id = ? AND item = ?', req.user.id, item);
    else q.run('INSERT OR IGNORE INTO learn_progress (user_id, item) VALUES (?,?)', req.user.id, item);
    res.json({ ok: true });
  });
}

module.exports = { register };
