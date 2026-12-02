'use strict';
// Veille de la convention collective de l'entreprise (vérification hebdomadaire, ou à la demande).

const V = require('../lib/veilleccn');

const WEEK = 7 * 86400000;

function register(app, ctx) {
  const { q, auth, role, audit, bad, clock, fetchImpl } = ctx;
  try { q.run('ALTER TABLE companies ADD COLUMN ccn_veille TEXT'); } catch { /* déjà présente */ }
  const stateOf = (c) => { try { return JSON.parse(c.ccn_veille || 'null'); } catch { return null; } };
  const running = new Set();

  /** Vérifie la convention et garde l'historique des changements (les 20 derniers). */
  async function check(companyId) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', companyId);
    if (!c.idcc) throw bad('Convention collective non renseignée (Paramètres de l\'entreprise)');
    const prev = stateOf(c);
    const cur = await V.snapshot(c.idcc, fetchImpl);
    const change = V.compare(prev?.snapshot, cur);
    const changes = [...(change ? [{ ...change, date: clock().toISOString(), seen: false }] : []), ...((prev?.idcc === String(c.idcc) && prev?.changes) || [])].slice(0, 20);
    const state = { idcc: String(c.idcc), checked_at: clock().toISOString(), error: null, snapshot: cur, changes };
    q.run('UPDATE companies SET ccn_veille = ? WHERE id = ?', JSON.stringify(state), companyId);
    return state;
  }
  function background(companyId) {
    if (running.has(companyId)) return;
    running.add(companyId);
    check(companyId).catch((err) => {
      const c = q.get('SELECT * FROM companies WHERE id = ?', companyId), s = stateOf(c) || {};
      q.run('UPDATE companies SET ccn_veille = ? WHERE id = ?', JSON.stringify({ ...s, error: err.message, checked_at: clock().toISOString() }), companyId);
    }).finally(() => running.delete(companyId));
  }
  const view = (s) => (s ? { idcc: s.idcc, checked_at: s.checked_at, error: s.error || null, title: s.snapshot?.title || null, url: s.snapshot?.url || null,
    legifrance: s.snapshot?.legifrance || null, texts: s.snapshot?.texts || [], articles: s.snapshot?.articles || 0, changes: s.changes || [] } : null);

  /** État de la veille ; relance une vérification en arrière-plan si la dernière date de plus d'une semaine. */
  function stateFor(companyId) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', companyId);
    const s = stateOf(c);
    if (c.idcc && (!s || s.idcc !== String(c.idcc) || clock().getTime() - Date.parse(s.checked_at) > WEEK)) background(companyId);
    return view(s && s.idcc === String(c.idcc) ? s : null);
  }

  app.get('/api/veille/convention', auth, role('admin'), (req, res) => res.json(stateFor(req.user.company_id)));
  app.post('/api/veille/convention/check', auth, role('admin'), async (req, res, next) => {
    try { const s = await check(req.user.company_id); audit(req, 'veille.convention', { changes: s.changes.filter((x) => !x.seen).length }); res.json(view(s)); } catch (err) { next(err.status ? err : bad(`Vérification impossible : ${err.message}`)); }
  });
  app.post('/api/veille/convention/vu', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id), s = stateOf(c);
    if (s) { s.changes = (s.changes || []).map((x) => ({ ...x, seen: true })); q.run('UPDATE companies SET ccn_veille = ? WHERE id = ?', JSON.stringify(s), c.id); }
    res.json({ ok: true });
  });

  /** Alertes pour la page Veille et les actualités. */
  function alertsFor(companyId) {
    const s = stateFor(companyId);
    return (s?.changes || []).filter((x) => !x.seen).map((x) => ({
      level: x.salaires ? 'high' : 'medium',
      title: x.salaires ? `Convention ${s.idcc} : nouvel avenant sur les salaires minima` : `Convention ${s.idcc} : ${x.added.length ? `${x.added.length} nouveau(x) texte(s)` : 'textes modifiés'}`,
      detail: x.salaires ? `« ${x.salaires} ». Vérifiez la date d'entrée en vigueur (extension) et mettez à jour la grille dans Obligations et conformité.`
        : x.added.length ? x.added.slice(0, 3).map((t) => `« ${t} »`).join(' · ') : `${x.new_articles} article(s) nouveau(x) ou modifié(s) : consultez la convention.`,
      date: x.date,
    }));
  }
  return { alertsFor, stateFor };
}

module.exports = { register };
