'use strict';
// Espace bien-être : « Comment te sens-tu cette semaine ? », une réponse par personne et par semaine.
// Confidentialité par construction : aucune réponse individuelle n'est enregistrée. On incrémente seulement
// un compteur par humeur et par semaine (sans date ni ordre), et on note à part, sous forme d'empreinte non
// réversible, qu'une personne a déjà répondu cette semaine (pour éviter les doubles votes). Il est donc
// impossible, même pour l'administrateur ou en lisant la base, de retrouver qui a répondu quoi.
// Les résultats ne sont affichés qu'à partir de 5 réponses.

const crypto = require('node:crypto');
const R = require('../lib/reunion');

const MOODS = ['top', 'bien', 'moyen', 'fatigue', 'pasbien'];
const THRESHOLD = 5;
const str = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

/** Semaine ISO (lundi) d'une date AAAA-MM-JJ : « 2026-W49 ». */
function isoWeek(d) {
  const t = new Date(d + 'T00:00:00Z');
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - y0) / 86400000 + 1) / 7)).padStart(2, '0')}`;
}

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS wellbeing_counts (company_id INTEGER NOT NULL, week TEXT NOT NULL, mood TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (company_id, week, mood)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS wellbeing_voters (company_id INTEGER NOT NULL, week TEXT NOT NULL, voter TEXT NOT NULL,
      PRIMARY KEY (company_id, week, voter)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS wellbeing_settings (company_id INTEGER PRIMARY KEY, salt TEXT NOT NULL, referent TEXT);`);

  const settings = (companyId) => {
    let s = q.get('SELECT * FROM wellbeing_settings WHERE company_id = ?', companyId);
    if (!s) { q.run('INSERT INTO wellbeing_settings (company_id, salt) VALUES (?, ?)', companyId, crypto.randomBytes(32).toString('hex')); s = q.get('SELECT * FROM wellbeing_settings WHERE company_id = ?', companyId); }
    return s;
  };
  const referentOf = (s) => { try { return JSON.parse(s.referent || 'null'); } catch { return null; } };
  const voterOf = (s, userId, week) => crypto.createHmac('sha256', s.salt).update(`${userId}|${week}`).digest('hex');
  const weekNow = () => isoWeek(R.localDate(clock()));
  const weekBefore = (w, k) => { const [y, n] = w.split('-W').map(Number); const d = new Date(Date.UTC(y, 0, 4 + (n - 1) * 7 - k * 7)); return isoWeek(d.toISOString().slice(0, 10)); };
  const results = (companyId, week) => {
    const rows = q.all('SELECT mood, n FROM wellbeing_counts WHERE company_id = ? AND week = ?', companyId, week);
    const total = rows.reduce((s, r) => s + r.n, 0);
    return { week, total, counts: total >= THRESHOLD ? Object.fromEntries(MOODS.map((m) => [m, rows.find((r) => r.mood === m)?.n || 0])) : null };
  };

  app.get('/api/bienetre', auth, (req, res) => {
    const c = req.user.company_id, s = settings(c), week = weekNow();
    res.json({
      week, threshold: THRESHOLD, moods: MOODS,
      voted: Boolean(q.get('SELECT 1 FROM wellbeing_voters WHERE company_id = ? AND week = ? AND voter = ?', c, week, voterOf(s, req.user.id, week))),
      team: results(c, week), last_week: results(c, weekBefore(week, 1)), referent: referentOf(s),
    });
  });

  app.post('/api/bienetre', auth, (req, res) => {
    const mood = String(req.body?.mood || '');
    if (!MOODS.includes(mood)) throw bad('Réponse inconnue');
    const c = req.user.company_id, s = settings(c), week = weekNow(), voter = voterOf(s, req.user.id, week);
    db.exec('BEGIN');
    try {
      if (q.get('SELECT 1 FROM wellbeing_voters WHERE company_id = ? AND week = ? AND voter = ?', c, week, voter)) throw new HttpError(409, 'Tu as déjà répondu cette semaine. Rendez-vous la semaine prochaine.');
      q.run('INSERT INTO wellbeing_voters (company_id, week, voter) VALUES (?,?,?)', c, week, voter);
      q.run(`INSERT INTO wellbeing_counts (company_id, week, mood, n) VALUES (?,?,?,1)
        ON CONFLICT (company_id, week, mood) DO UPDATE SET n = n + 1`, c, week, mood);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    // Volontairement : aucune trace dans le journal d'audit (ni la réponse, ni l'heure)
    res.json({ ok: true, team: results(c, week) });
  });

  // Administrateur : historique sur 12 semaines (mêmes règles d'affichage) et référent à contacter
  app.get('/api/bienetre/historique', auth, role('admin'), (req, res) => {
    const c = req.user.company_id, week = weekNow();
    res.json({ threshold: THRESHOLD, moods: MOODS, weeks: Array.from({ length: 12 }, (_, i) => results(c, weekBefore(week, 11 - i))), referent: referentOf(settings(c)) });
  });

  app.put('/api/bienetre/referent', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const ref = { name: str(b.name, 120), role: str(b.role, 160), phone: str(b.phone, 40), email: str(b.email, 160), note: str(b.note, 400) };
    settings(req.user.company_id);
    q.run('UPDATE wellbeing_settings SET referent = ? WHERE company_id = ?', Object.values(ref).some(Boolean) ? JSON.stringify(ref) : null, req.user.company_id);
    audit(req, 'bienetre.referent', {});
    res.json({ referent: Object.values(ref).some(Boolean) ? ref : null });
  });
}

module.exports = { register, isoWeek, MOODS, THRESHOLD };
