'use strict';
// Mes tâches <-> Google Tasks : synchronisation dans les deux sens avec une liste « ZotRH » du compte Google
// de l'utilisateur (administrateur ou responsable). Seules les tâches que l'utilisateur choisit sont envoyées.
// Il faut une fois pour toutes un « client OAuth » Google : GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET dans
// /etc/zotrh/zotrh.env (jamais dans le code). Le jeton Google est chiffré en base et révocable.

const { encrypt, decrypt, sha256, token } = require('../lib/secret');

const SCOPE = 'https://www.googleapis.com/auth/tasks';
const API = 'https://tasks.googleapis.com/tasks/v1';
const LIST_TITLE = 'ZotRH';

function register(app, ctx) {
  const { q, auth, audit, bad, HttpError, fetchImpl, noTimer } = ctx;
  q.run(`CREATE TABLE IF NOT EXISTS google_links (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    refresh_enc TEXT NOT NULL, access_enc TEXT, expires_ms INTEGER, tasklist_id TEXT, auto_new INTEGER NOT NULL DEFAULT 1,
    last_sync_at TEXT, last_error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE (user_id, company_id))`);
  q.run(`CREATE TABLE IF NOT EXISTS google_oauth_states (
    state_hash TEXT PRIMARY KEY, company_id INTEGER NOT NULL, user_id INTEGER NOT NULL, expires_ms INTEGER NOT NULL)`);

  const cfg = () => ({ id: process.env.GOOGLE_CLIENT_ID || '', secret: process.env.GOOGLE_CLIENT_SECRET || '' });
  const configured = () => Boolean(cfg().id && cfg().secret);
  const origin = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const redirectUri = (req) => `${origin(req)}/api/google/callback`;
  const linkOf = (companyId, userId) => q.get('SELECT * FROM google_links WHERE company_id = ? AND user_id = ?', companyId, userId);
  const allowed = (req) => { if (!['admin', 'manager'].includes(req.user.role)) throw new HttpError(403, 'Réservé aux administrateurs et responsables'); };

  async function tokenCall(params) {
    const r = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg().id, client_secret: cfg().secret, ...params }).toString(),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error_description || j.error || `Google a refusé (${r.status})`); e.google = j.error; throw e; }
    return j;
  }

  async function accessToken(link) {
    if (link.access_enc && link.expires_ms > Date.now() + 60000) return decrypt(link.access_enc);
    let j;
    try { j = await tokenCall({ grant_type: 'refresh_token', refresh_token: decrypt(link.refresh_enc) }); } catch (e) {
      if (e.google === 'invalid_grant') {
        q.run('DELETE FROM google_links WHERE id = ?', link.id);
        throw new HttpError(409, 'Google a retiré l\'autorisation : reconnectez votre compte Google');
      }
      throw e;
    }
    const exp = Date.now() + (Number(j.expires_in) || 3600) * 1000;
    q.run('UPDATE google_links SET access_enc = ?, expires_ms = ? WHERE id = ?', encrypt(j.access_token), exp, link.id);
    link.access_enc = encrypt(j.access_token); link.expires_ms = exp;
    return j.access_token;
  }

  async function gapi(link, method, path, body) {
    const r = await fetchImpl(API + path, {
      method, headers: { Authorization: `Bearer ${await accessToken(link)}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 404 || r.status === 410) return null;
    if (r.status === 204) return {};
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Google Tasks : ${j.error?.message || r.status}`);
    return j;
  }

  async function ensureList(link) {
    if (link.tasklist_id && await gapi(link, 'GET', `/users/@me/lists/${encodeURIComponent(link.tasklist_id)}`)) return link.tasklist_id;
    const lists = (await gapi(link, 'GET', '/users/@me/lists?maxResults=100'))?.items || [];
    const l = lists.find((x) => x.title === LIST_TITLE) || await gapi(link, 'POST', '/users/@me/lists', { title: LIST_TITLE });
    q.run('UPDATE google_links SET tasklist_id = ? WHERE id = ?', l.id, link.id);
    link.tasklist_id = l.id;
    return l.id;
  }

  const ms = (sqlUtc) => (sqlUtc ? Date.parse(`${sqlUtc.replace(' ', 'T')}Z`) : 0);
  const remoteBody = (t) => ({
    title: decrypt(t.title_enc), notes: t.note_enc ? decrypt(t.note_enc) : '',
    due: t.due_date ? `${t.due_date}T00:00:00.000Z` : null,
    status: t.done_at ? 'completed' : 'needsAction', ...(t.done_at ? {} : { completed: null }),
  });

  /** Synchronisation complète d'un utilisateur. Renvoie le nombre de changements de chaque côté. */
  async function sync(companyId, userId) {
    const link = linkOf(companyId, userId);
    if (!link || !configured()) return { pulled: 0, pushed: 0, imported: 0 };
    const out = { pulled: 0, pushed: 0, imported: 0 };
    try {
      const listId = encodeURIComponent(await ensureList(link));
      const remote = new Map();
      let page = '';
      for (let i = 0; i < 20; i++) {
        const j = await gapi(link, 'GET', `/lists/${listId}/tasks?showCompleted=true&showHidden=true&showDeleted=true&maxResults=100${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
        for (const t of j?.items || []) remote.set(t.id, t);
        if (!j?.nextPageToken) break;
        page = j.nextPageToken;
      }
      const locals = q.all('SELECT * FROM admin_tasks WHERE company_id = ? AND user_id = ? AND (gsync = 1 OR gtask_id IS NOT NULL)', companyId, userId);
      const mark = (id, gid, stamp) => q.run('UPDATE admin_tasks SET gtask_id = ?, gsynced_ms = ? WHERE id = ?', gid, stamp, id);
      for (const t of locals) {
        if (!t.gsync) continue; // tâche retirée de Google Tasks : traitée à part (suppression distante)
        if (!t.gtask_id) {
          if (t.done_at) continue;
          const r = await gapi(link, 'POST', `/lists/${listId}/tasks`, remoteBody(t));
          mark(t.id, r.id, Math.max(Date.now(), Date.parse(r.updated) || 0) + 1000); out.pushed++;
          continue;
        }
        const r = remote.get(t.gtask_id);
        if (!r || r.deleted) { // supprimée dans Google : la tâche reste dans ZotRH, simplement plus synchronisée
          q.run('UPDATE admin_tasks SET gtask_id = NULL, gsync = 0, gsynced_ms = NULL WHERE id = ?', t.id); continue;
        }
        const since = t.gsynced_ms || 0, rChanged = (Date.parse(r.updated) || 0) > since, lChanged = ms(t.updated_at) > since;
        if (rChanged) {
          const title = String(r.title || '').trim().slice(0, 300) || decrypt(t.title_enc);
          const note = String(r.notes || '').trim().slice(0, 5000);
          const due = r.due ? r.due.slice(0, 10) : null;
          const doneAt = r.status === 'completed' ? (t.done_at || r.completed || new Date().toISOString()) : null;
          q.run(`UPDATE admin_tasks SET title_enc = ?, note_enc = ?, due_date = ?, done_at = ?, updated_at = datetime('now') WHERE id = ?`,
            encrypt(title), note ? encrypt(note) : null, due, doneAt, t.id);
          mark(t.id, t.gtask_id, Math.max(Date.now(), Date.parse(r.updated) || 0) + 1000); out.pulled++;
        } else if (lChanged) {
          const u = await gapi(link, 'PATCH', `/lists/${listId}/tasks/${encodeURIComponent(t.gtask_id)}`, remoteBody(t));
          mark(t.id, t.gtask_id, Math.max(Date.now(), Date.parse(u?.updated) || 0) + 1000); out.pushed++;
        }
      }
      // Tâches créées directement dans Google (liste « ZotRH ») : ajoutées dans ZotRH
      const known = new Set(q.all('SELECT gtask_id FROM admin_tasks WHERE company_id = ? AND user_id = ? AND gtask_id IS NOT NULL', companyId, userId).map((x) => x.gtask_id));
      for (const r of remote.values()) {
        if (known.has(r.id) || r.deleted || r.status === 'completed' || !String(r.title || '').trim()) continue;
        const note = String(r.notes || '').trim().slice(0, 5000);
        q.run(`INSERT INTO admin_tasks (company_id, user_id, title_enc, note_enc, kind, due_date, gsync, gtask_id, gsynced_ms)
          VALUES (?,?,?,?, 'todo', ?, 1, ?, ?)`, companyId, userId, encrypt(String(r.title).trim().slice(0, 300)), note ? encrypt(note) : null,
        r.due ? r.due.slice(0, 10) : null, r.id, Math.max(Date.now(), Date.parse(r.updated) || 0) + 1000);
        out.imported++;
      }
      q.run("UPDATE google_links SET last_sync_at = datetime('now'), last_error = NULL WHERE id = ?", link.id);
    } catch (e) {
      if (linkOf(companyId, userId)) q.run('UPDATE google_links SET last_error = ? WHERE id = ?', String(e.message).slice(0, 300), link.id);
      throw e;
    }
    return out;
  }

  /** Retire une tâche de Google Tasks (suppression dans ZotRH, ou case « Google Tasks » décochée). */
  async function removeRemote(companyId, userId, gtaskId) {
    const link = linkOf(companyId, userId);
    if (!link || !configured() || !gtaskId || !link.tasklist_id) return;
    await gapi(link, 'DELETE', `/lists/${encodeURIComponent(link.tasklist_id)}/tasks/${encodeURIComponent(gtaskId)}`);
  }

  // Après un changement dans ZotRH : synchronisation en arrière-plan, quelques secondes plus tard
  const timers = new Map();
  function schedule(companyId, userId) {
    if (noTimer || !configured() || !linkOf(companyId, userId)) return;
    const k = `${companyId}:${userId}`;
    clearTimeout(timers.get(k));
    const t = setTimeout(() => { timers.delete(k); sync(companyId, userId).catch(() => {}); }, 2000);
    t.unref?.();
    timers.set(k, t);
  }

  app.get('/api/google/status', auth, (req, res) => {
    allowed(req);
    const l = linkOf(req.user.company_id, req.user.id);
    res.json({ configured: configured(), connected: Boolean(l), auto_new: l ? Boolean(l.auto_new) : true,
      last_sync_at: l?.last_sync_at || null, last_error: l?.last_error || null, redirect_uri: redirectUri(req) });
  });

  // Étape 1 : ZotRH envoie l'utilisateur sur la page d'autorisation de Google
  app.post('/api/google/connect', auth, (req, res) => {
    allowed(req);
    if (!configured()) throw bad('La connexion Google n\'est pas encore activée sur le serveur (voir le guide dans Mes tâches)');
    const state = token();
    q.run('DELETE FROM google_oauth_states WHERE expires_ms < ? OR user_id = ?', Date.now(), req.user.id);
    q.run('INSERT INTO google_oauth_states (state_hash, company_id, user_id, expires_ms) VALUES (?,?,?,?)',
      sha256(Buffer.from(state)), req.user.company_id, req.user.id, Date.now() + 10 * 60000);
    const u = new URLSearchParams({ client_id: cfg().id, redirect_uri: redirectUri(req), response_type: 'code', scope: SCOPE,
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state });
    res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${u}` });
  });

  // Étape 2 : Google renvoie ici (le cookie de session n'est pas envoyé : l'état à usage unique identifie le compte)
  app.get('/api/google/callback', async (req, res) => {
    const back = () => res.redirect('/#/taches');
    try {
      const state = String(req.query.state || '');
      const st = state && q.get('SELECT * FROM google_oauth_states WHERE state_hash = ?', sha256(Buffer.from(state)));
      if (st) q.run('DELETE FROM google_oauth_states WHERE state_hash = ?', st.state_hash);
      if (!st || st.expires_ms < Date.now() || req.query.error || !req.query.code) return back();
      const j = await tokenCall({ grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri(req) });
      if (!j.refresh_token) return back();
      q.run('DELETE FROM google_links WHERE company_id = ? AND user_id = ?', st.company_id, st.user_id);
      q.run('INSERT INTO google_links (company_id, user_id, refresh_enc, access_enc, expires_ms) VALUES (?,?,?,?,?)',
        st.company_id, st.user_id, encrypt(j.refresh_token), encrypt(j.access_token), Date.now() + (Number(j.expires_in) || 3600) * 1000);
      audit({ user: { id: st.user_id, company_id: st.company_id } }, 'google.connect', null);
      await sync(st.company_id, st.user_id).catch(() => {});
      return back();
    } catch { return back(); }
  });

  app.post('/api/google/sync', auth, async (req, res) => {
    try {
      allowed(req);
      if (!linkOf(req.user.company_id, req.user.id)) return res.json({ connected: false });
      res.json({ connected: true, ...(await sync(req.user.company_id, req.user.id)) });
    } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
  });

  app.put('/api/google/options', auth, (req, res) => {
    allowed(req);
    q.run('UPDATE google_links SET auto_new = ? WHERE company_id = ? AND user_id = ?', (req.body || {}).auto_new ? 1 : 0, req.user.company_id, req.user.id);
    res.json({ ok: true });
  });

  app.delete('/api/google', auth, async (req, res) => {
    allowed(req);
    const l = linkOf(req.user.company_id, req.user.id);
    if (l) {
      try { await fetchImpl(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(decrypt(l.refresh_enc))}`, { method: 'POST' }); } catch { /* déjà révoqué */ }
      q.run('DELETE FROM google_links WHERE id = ?', l.id);
      q.run('UPDATE admin_tasks SET gtask_id = NULL, gsynced_ms = NULL WHERE company_id = ? AND user_id = ?', req.user.company_id, req.user.id);
      audit(req, 'google.disconnect', null);
    }
    res.json({ connected: false });
  });

  return { sync, schedule, removeRemote, linkOf, configured };
}

module.exports = { register };
