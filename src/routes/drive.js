'use strict';
// Documents <-> Google Drive ou OneDrive (option, au choix de chaque entreprise cliente, activée par un administrateur).
//  - Copie : chaque document du coffre-fort (types choisis) est copié dans un dossier « ZotRH » du Drive,
//    rangé par salarié puis par type. Les originaux restent dans ZotRH ; une suppression d'un côté n'efface rien de l'autre.
//  - Import : un fichier PDF du Drive entre dans le coffre-fort d'un salarié (Google : sélecteur de fichiers ;
//    OneDrive : dossier « À importer » de l'application).
//  - Reprise d'un dossier entier (import des dossiers du personnel) : sur demande, accès en LECTURE à tout le Drive
//    (Google « drive.readonly », Microsoft « Files.Read »), pour parcourir le dossier choisi et ses sous-dossiers.
// Accès de base limité : Google « drive.file » (seulement les fichiers créés par ZotRH ou choisis par l'utilisateur),
// Microsoft « Files.ReadWrite.AppFolder » (seulement le dossier Applications/ZotRH).
// Réglage serveur, une fois pour toutes : GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET (+ GOOGLE_API_KEY, GOOGLE_APP_ID
// pour le sélecteur), MS_CLIENT_ID / MS_CLIENT_SECRET, dans /etc/zotrh/zotrh.env (jamais dans le code).

const { encrypt, decrypt, sha256, token } = require('../lib/secret');

const PROVIDERS = {
  google: {
    label: 'Google Drive',
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/drive.file',
    env: () => ({ id: process.env.GOOGLE_CLIENT_ID || '', secret: process.env.GOOGLE_CLIENT_SECRET || '' }),
    read: 'https://www.googleapis.com/auth/drive.readonly',
    extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
  },
  onedrive: {
    label: 'OneDrive',
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access Files.ReadWrite.AppFolder',
    read: 'Files.Read',
    env: () => ({ id: process.env.MS_CLIENT_ID || '', secret: process.env.MS_CLIENT_SECRET || '' }),
    extra: { response_mode: 'query', prompt: 'select_account' },
  },
};
const GAPI = 'https://www.googleapis.com/drive/v3';
const GUP = 'https://www.googleapis.com/upload/drive/v3';
const MSG = 'https://graph.microsoft.com/v1.0/me/drive';
const IMPORT_DIR = 'À importer';
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_TREE_BYTES = 60 * 1024 * 1024; // reprise d'un dossier : mêmes limites que l'import des dossiers (ZIP 60 Mo)
const FOLDER = 'application/vnd.google-apps.folder';
// Fichiers Google (Docs, Sheets, Slides) : convertis au téléchargement
const GEXPORT = {
  'application/vnd.google-apps.document': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  'application/vnd.google-apps.spreadsheet': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  'application/vnd.google-apps.presentation': ['application/pdf', 'pdf'],
  'application/vnd.google-apps.drawing': ['application/pdf', 'pdf'],
};
const scopeOf = (p, readAll) => `${PROVIDERS[p].scope}${readAll ? ` ${PROVIDERS[p].read}` : ''}`;
const validId = (x) => /^[A-Za-z0-9!._-]{1,200}$/.test(String(x || ''));

/** Nom de fichier ou de dossier accepté par Google Drive et OneDrive. */
const safeName = (s) => String(s || '').replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120) || 'Sans nom';
const extOf = (buf) => (buf.subarray(0, 5).toString() === '%PDF-' ? 'pdf' : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg' : buf[0] === 0x89 && buf[1] === 0x50 ? 'png' : 'bin');
const MIME = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', bin: 'application/octet-stream' };

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, fetchImpl, noTimer, readDocument, storeDocument, ownEmployee, docKinds } = ctx;
  q.run(`CREATE TABLE IF NOT EXISTS drive_links (
    company_id INTEGER PRIMARY KEY, provider TEXT NOT NULL, refresh_enc TEXT NOT NULL, access_enc TEXT, expires_ms INTEGER,
    root_id TEXT, kinds TEXT NOT NULL, copy_existing INTEGER NOT NULL DEFAULT 1, consent_by INTEGER, consent_at TEXT NOT NULL,
    last_sync_at TEXT, last_error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  q.run(`CREATE TABLE IF NOT EXISTS drive_states (state_hash TEXT PRIMARY KEY, company_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
    provider TEXT NOT NULL, kinds TEXT NOT NULL, copy_existing INTEGER NOT NULL, expires_ms INTEGER NOT NULL)`);
  q.run(`CREATE TABLE IF NOT EXISTS drive_files (document_id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, file_id TEXT,
    origin TEXT NOT NULL DEFAULT 'copie', at TEXT NOT NULL DEFAULT (datetime('now')))`);
  q.run('CREATE TABLE IF NOT EXISTS drive_folders (company_id INTEGER NOT NULL, path TEXT NOT NULL, folder_id TEXT NOT NULL, PRIMARY KEY (company_id, path))');
  for (const sql of ['ALTER TABLE drive_links ADD COLUMN read_all INTEGER NOT NULL DEFAULT 0', 'ALTER TABLE drive_states ADD COLUMN read_all INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE drive_states ADD COLUMN back TEXT']) { try { q.run(sql); } catch { /* colonne déjà là */ } }
  q.run('CREATE TABLE IF NOT EXISTS drive_imports (company_id INTEGER NOT NULL, file_id TEXT NOT NULL, document_id INTEGER, at TEXT NOT NULL DEFAULT (datetime(\'now\')), PRIMARY KEY (company_id, file_id))');

  const configured = (p) => Boolean(PROVIDERS[p] && PROVIDERS[p].env().id && PROVIDERS[p].env().secret);
  const pickerReady = () => Boolean(process.env.GOOGLE_API_KEY && process.env.GOOGLE_APP_ID);
  const origin = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const redirectUri = (req) => `${origin(req)}/api/drive/callback`;
  const linkOf = (companyId) => q.get('SELECT * FROM drive_links WHERE company_id = ?', companyId);
  const kindsOf = (l) => { try { return JSON.parse(l.kinds); } catch { return []; } };
  const cleanKinds = (k) => (Array.isArray(k) ? [...new Set(k.filter((x) => docKinds[x]))] : Object.keys(docKinds));

  // ---------- Jetons ----------
  async function tokenCall(p, params) {
    const r = await fetchImpl(PROVIDERS[p].token, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: PROVIDERS[p].env().id, client_secret: PROVIDERS[p].env().secret, ...params }).toString(),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error_description || j.error || `Refus du fournisseur (${r.status})`); e.code = j.error; throw e; }
    return j;
  }
  async function accessToken(l) {
    if (l.access_enc && l.expires_ms > Date.now() + 60000) return decrypt(l.access_enc);
    let j;
    try {
      j = await tokenCall(l.provider, { grant_type: 'refresh_token', refresh_token: decrypt(l.refresh_enc), ...(l.provider === 'onedrive' ? { scope: scopeOf('onedrive', l.read_all) } : {}) });
    } catch (e) {
      if (e.code === 'invalid_grant') {
        q.run("UPDATE drive_links SET last_error = 'Autorisation retirée : reconnectez le Drive' WHERE company_id = ?", l.company_id);
        throw new HttpError(409, 'Le Drive a retiré l\'autorisation : reconnectez-le dans Paramètres');
      }
      throw e;
    }
    const exp = Date.now() + (Number(j.expires_in) || 3600) * 1000;
    q.run('UPDATE drive_links SET access_enc = ?, expires_ms = ?, refresh_enc = COALESCE(?, refresh_enc) WHERE company_id = ?',
      encrypt(j.access_token), exp, j.refresh_token ? encrypt(j.refresh_token) : null, l.company_id);
    Object.assign(l, { access_enc: encrypt(j.access_token), expires_ms: exp });
    return j.access_token;
  }
  async function call(l, method, url, { body, json, headers = {}, raw } = {}) {
    const r = await fetchImpl(url, {
      method, body: json ? JSON.stringify(json) : body,
      headers: { Authorization: `Bearer ${await accessToken(l)}`, ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
    });
    if (r.status === 404) return null;
    if (raw) { if (!r.ok) throw new Error(`Drive : erreur ${r.status}`); return Buffer.from(await r.arrayBuffer()); }
    const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Drive : ${j.error?.message || j.error_description || r.status}`);
    return j;
  }

  // ---------- Google Drive ----------
  async function gFolder(l, parts) {
    let parent = l.root_id, pathSoFar = '';
    if (!parent || !(await call(l, 'GET', `${GAPI}/files/${encodeURIComponent(parent)}?fields=id,trashed`))?.id) {
      const f = await call(l, 'POST', `${GAPI}/files?fields=id`, { json: { name: 'ZotRH', mimeType: 'application/vnd.google-apps.folder' } });
      parent = f.id;
      q.run('UPDATE drive_links SET root_id = ? WHERE company_id = ?', parent, l.company_id);
      q.run('DELETE FROM drive_folders WHERE company_id = ?', l.company_id);
      l.root_id = parent;
    }
    for (const name of parts) {
      pathSoFar += `/${name}`;
      const known = q.get('SELECT folder_id FROM drive_folders WHERE company_id = ? AND path = ?', l.company_id, pathSoFar);
      if (known) { parent = known.folder_id; continue; }
      const f = await call(l, 'POST', `${GAPI}/files?fields=id`, { json: { name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] } });
      q.run('INSERT OR REPLACE INTO drive_folders (company_id, path, folder_id) VALUES (?,?,?)', l.company_id, pathSoFar, f.id);
      parent = f.id;
    }
    return parent;
  }
  async function gUpload(l, parts, name, buf, mime) {
    const parent = await gFolder(l, parts);
    const b = `zotrh${token().slice(0, 16)}`;
    const body = Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parent] })}\r\n--${b}\r\nContent-Type: ${mime}\r\n\r\n`),
      buf, Buffer.from(`\r\n--${b}--`),
    ]);
    let f = await call(l, 'POST', `${GUP}/files?uploadType=multipart&fields=id`, { body, headers: { 'Content-Type': `multipart/related; boundary=${b}` } });
    if (!f) { // dossier supprimé entre-temps dans le Drive : on le recrée
      q.run('DELETE FROM drive_folders WHERE company_id = ?', l.company_id);
      f = await gUpload(l, parts, name, buf, mime);
      return f;
    }
    return f.id;
  }

  // ---------- OneDrive (dossier de l'application : Applications/ZotRH) ----------
  const msPath = (parts) => parts.map((x) => encodeURIComponent(x)).join('/');
  async function msUpload(l, parts, name, buf) {
    const p = msPath([...parts, name]);
    if (buf.length <= 4 * 1024 * 1024) {
      const f = await call(l, 'PUT', `${MSG}/special/approot:/${p}:/content?@microsoft.graph.conflictBehavior=rename`, { body: buf, headers: { 'Content-Type': 'application/octet-stream' } });
      return f.id;
    }
    const s = await call(l, 'POST', `${MSG}/special/approot:/${p}:/createUploadSession`, { json: { item: { '@microsoft.graph.conflictBehavior': 'rename' } } });
    const r = await fetchImpl(s.uploadUrl, { method: 'PUT', body: buf, headers: { 'Content-Range': `bytes 0-${buf.length - 1}/${buf.length}`, 'Content-Length': String(buf.length) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`OneDrive : ${j.error?.message || r.status}`);
    return j.id;
  }

  // ---------- Copie des documents ----------
  function pending(l, limit) {
    const kinds = kindsOf(l);
    if (!kinds.length) return [];
    return q.all(`SELECT d.*, e.first_name, e.last_name FROM documents d JOIN employees e ON e.id = d.employee_id
      LEFT JOIN drive_files f ON f.document_id = d.id
      WHERE d.company_id = ? AND f.document_id IS NULL AND d.kind IN (${kinds.map(() => '?').join(',')})
      AND (? = 1 OR d.uploaded_at >= ?) ORDER BY d.id LIMIT ?`, l.company_id, ...kinds, l.copy_existing ? 1 : 0, l.created_at, limit);
  }
  const pendingCount = (l) => {
    const kinds = kindsOf(l);
    if (!kinds.length) return 0;
    return q.get(`SELECT COUNT(*) AS n FROM documents d LEFT JOIN drive_files f ON f.document_id = d.id
      WHERE d.company_id = ? AND f.document_id IS NULL AND d.kind IN (${kinds.map(() => '?').join(',')}) AND (? = 1 OR d.uploaded_at >= ?)`,
    l.company_id, ...kinds, l.copy_existing ? 1 : 0, l.created_at).n;
  };

  const running = new Set();
  async function sync(companyId, limit = 40) {
    const l = linkOf(companyId);
    if (!l || !configured(l.provider) || running.has(companyId)) return { copied: 0, remaining: l ? pendingCount(l) : 0 };
    running.add(companyId);
    let copied = 0;
    try {
      for (const d of pending(l, limit)) {
        const buf = readDocument(d);
        const ext = extOf(buf);
        const who = safeName(`${String(d.last_name || '').toUpperCase()} ${d.first_name || ''}`);
        const parts = [who, safeName(docKinds[d.kind] || d.kind)];
        const name = `${safeName(d.title)}${d.period && !String(d.title).includes(d.period) ? ` ${d.period}` : ''}.${ext}`;
        const id = l.provider === 'google' ? await gUpload(l, parts, name, buf, MIME[ext]) : await msUpload(l, parts, name, buf);
        q.run('INSERT OR REPLACE INTO drive_files (document_id, company_id, file_id, origin) VALUES (?,?,?,\'copie\')', d.id, companyId, id);
        copied++;
      }
      q.run("UPDATE drive_links SET last_sync_at = datetime('now'), last_error = NULL WHERE company_id = ?", companyId);
    } catch (e) {
      q.run('UPDATE drive_links SET last_error = ? WHERE company_id = ?', String(e.message).slice(0, 300), companyId);
      throw e;
    } finally { running.delete(companyId); }
    return { copied, remaining: pendingCount(linkOf(companyId)) };
  }
  if (!noTimer) {
    // Toutes les 2 minutes : nouveaux documents copiés (par lots, pour ne pas surcharger)
    setInterval(async () => {
      for (const l of q.all('SELECT company_id FROM drive_links')) { try { await sync(l.company_id); } catch { /* erreur notée sur le lien */ } }
    }, 2 * 60 * 1000).unref();
  }

  // ---------- Routes ----------
  const status = (req) => {
    const l = linkOf(req.user.company_id);
    return {
      providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, p]) => [k, { label: p.label, configured: configured(k) }])),
      picker: pickerReady(), redirect_uri: redirectUri(req), kinds: docKinds,
      link: l ? {
        provider: l.provider, label: PROVIDERS[l.provider].label, kinds: kindsOf(l), copy_existing: Boolean(l.copy_existing),
        read_all: Boolean(l.read_all), consent_at: l.consent_at, created_at: l.created_at, last_sync_at: l.last_sync_at, last_error: l.last_error,
        copied: q.get("SELECT COUNT(*) AS n FROM drive_files WHERE company_id = ? AND origin = 'copie'", l.company_id).n, pending: pendingCount(l),
      } : null,
    };
  };
  app.get('/api/drive', auth, role('admin'), (req, res) => res.json(status(req)));

  // Connexion : le consentement (responsabilité des copies hors de ZotRH) est obligatoire
  app.post('/api/drive/connect', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    if (!PROVIDERS[b.provider]) throw bad('Choisissez Google Drive ou OneDrive');
    if (!configured(b.provider)) throw bad(`${PROVIDERS[b.provider].label} n'est pas encore activé sur le serveur ZotRH`);
    if (!b.consent) throw bad('Cochez la case : les copies dans le Drive sont sous la responsabilité de l\'entreprise');
    const state = token();
    q.run('DELETE FROM drive_states WHERE expires_ms < ? OR (company_id = ? AND user_id = ?)', Date.now(), req.user.company_id, req.user.id);
    // read_all : accès en lecture pour reprendre un dossier entier ; back : page où revenir (import des dossiers)
    const old = linkOf(req.user.company_id);
    const readAll = b.read_all || (old && old.provider === b.provider && old.read_all) ? 1 : 0;
    const back = /^#\/[a-z0-9-]{1,40}$/.test(String(b.back || '')) ? b.back : null;
    q.run('INSERT INTO drive_states (state_hash, company_id, user_id, provider, kinds, copy_existing, expires_ms, read_all, back) VALUES (?,?,?,?,?,?,?,?,?)',
      sha256(Buffer.from(state)), req.user.company_id, req.user.id, b.provider, JSON.stringify(cleanKinds(b.kinds)), b.copy_existing === false ? 0 : 1, Date.now() + 10 * 60000, readAll, back);
    const P = PROVIDERS[b.provider];
    const u = new URLSearchParams({ client_id: P.env().id, redirect_uri: redirectUri(req), response_type: 'code', scope: scopeOf(b.provider, readAll), state, ...P.extra });
    res.json({ url: `${P.auth}?${u}` });
  });

  // Retour du fournisseur (sans cookie de session : l'état à usage unique identifie l'entreprise et la personne)
  app.get('/api/drive/callback', async (req, res) => {
    let to = '/#/parametres';
    const back = () => res.redirect(to);
    try {
      const state = String(req.query.state || '');
      const st = state && q.get('SELECT * FROM drive_states WHERE state_hash = ?', sha256(Buffer.from(state)));
      if (st) q.run('DELETE FROM drive_states WHERE state_hash = ?', st.state_hash);
      if (st?.back) to = `/${st.back}`;
      if (!st || st.expires_ms < Date.now() || req.query.error || !req.query.code) return back();
      const j = await tokenCall(st.provider, { grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: redirectUri(req),
        ...(st.provider === 'onedrive' ? { scope: scopeOf('onedrive', st.read_all) } : {}) });
      if (!j.refresh_token) return back();
      const old = linkOf(st.company_id);
      const exp = Date.now() + (Number(j.expires_in) || 3600) * 1000;
      if (old && old.provider === st.provider && st.back) {
        // Même Drive, autorisation complétée depuis l'import : copies et réglages gardés
        q.run("UPDATE drive_links SET refresh_enc = ?, access_enc = ?, expires_ms = ?, read_all = MAX(read_all, ?), consent_by = ?, consent_at = datetime('now'), last_error = NULL WHERE company_id = ?",
          encrypt(j.refresh_token), encrypt(j.access_token), exp, st.read_all, st.user_id, st.company_id);
      } else {
        if (old) { q.run('DELETE FROM drive_folders WHERE company_id = ?', st.company_id); q.run('DELETE FROM drive_files WHERE company_id = ?', st.company_id); }
        q.run(`INSERT OR REPLACE INTO drive_links (company_id, provider, refresh_enc, access_enc, expires_ms, kinds, copy_existing, consent_by, consent_at, read_all)
          VALUES (?,?,?,?,?,?,?,?, datetime('now'), ?)`, st.company_id, st.provider, encrypt(j.refresh_token), encrypt(j.access_token),
        exp, st.kinds, st.copy_existing, st.user_id, st.read_all);
      }
      audit({ user: { id: st.user_id, company_id: st.company_id } }, 'drive.connect', { provider: st.provider, read_all: Boolean(st.read_all) });
      return back();
    } catch { return back(); }
  });

  app.put('/api/drive/options', auth, role('admin'), (req, res) => {
    if (!linkOf(req.user.company_id)) throw bad('Aucun Drive connecté');
    const b = req.body || {};
    if (b.kinds !== undefined) q.run('UPDATE drive_links SET kinds = ? WHERE company_id = ?', JSON.stringify(cleanKinds(b.kinds)), req.user.company_id);
    if (b.copy_existing !== undefined) q.run('UPDATE drive_links SET copy_existing = ? WHERE company_id = ?', b.copy_existing ? 1 : 0, req.user.company_id);
    audit(req, 'drive.options', null);
    res.json(status(req));
  });

  app.post('/api/drive/sync', auth, role('admin'), async (req, res) => {
    try { res.json(await sync(req.user.company_id)); } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
  });

  app.delete('/api/drive', auth, role('admin'), async (req, res) => {
    const l = linkOf(req.user.company_id);
    if (l) {
      if (l.provider === 'google') { try { await fetchImpl(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(decrypt(l.refresh_enc))}`, { method: 'POST' }); } catch { /* déjà révoqué */ } }
      for (const t of ['drive_links', 'drive_folders', 'drive_files', 'drive_imports']) q.run(`DELETE FROM ${t} WHERE company_id = ?`, req.user.company_id);
      audit(req, 'drive.disconnect', { provider: l.provider });
    }
    res.json(status(req));
  });

  // ---------- Import ----------
  const needLink = (req) => {
    const l = linkOf(req.user.company_id);
    if (!l) throw bad('Connectez d\'abord un Drive (Paramètres)');
    return l;
  };
  // Google : jeton court pour le sélecteur de fichiers, qui ne donne accès qu'aux fichiers choisis
  app.get('/api/drive/picker', auth, role('admin'), async (req, res, next) => {
    try {
      const l = needLink(req);
      if (l.provider !== 'google') throw bad('Réservé à Google Drive');
      if (!pickerReady()) throw bad('Le sélecteur Google n\'est pas encore activé sur le serveur ZotRH');
      res.json({ access_token: await accessToken(l), api_key: process.env.GOOGLE_API_KEY, app_id: process.env.GOOGLE_APP_ID });
    } catch (e) { next(e); }
  });
  // OneDrive : fichiers déposés dans Applications/ZotRH/À importer, pas encore importés
  app.get('/api/drive/importables', auth, role('admin'), async (req, res, next) => {
    try {
      const l = needLink(req);
      if (l.provider !== 'onedrive') return res.json({ items: [] });
      let j = await call(l, 'GET', `${MSG}/special/approot:/${encodeURIComponent(IMPORT_DIR)}:/children?$top=200&$select=id,name,size,file,lastModifiedDateTime`);
      if (!j) { // crée le dossier pour que le client le trouve dans son OneDrive
        await call(l, 'POST', `${MSG}/special/approot/children`, { json: { name: IMPORT_DIR, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' } }).catch(() => {});
        j = { value: [] };
      }
      const done = new Set(q.all('SELECT file_id FROM drive_imports WHERE company_id = ?', req.user.company_id).map((x) => x.file_id));
      res.json({ folder: `Applications/ZotRH/${IMPORT_DIR}`, items: (j.value || []).filter((x) => x.file && !done.has(x.id)).map((x) => ({ id: x.id, name: x.name, size: x.size, at: x.lastModifiedDateTime })) });
    } catch (e) { next(e); }
  });
  app.post('/api/drive/import', auth, role('admin'), async (req, res, next) => {
    try {
      const l = needLink(req);
      const b = req.body || {};
      const e = ownEmployee(req, b.employee_id);
      const kind = docKinds[b.kind] ? b.kind : 'autre';
      const ids = Array.isArray(b.file_ids) ? b.file_ids.map(String).filter((x) => /^[A-Za-z0-9!._-]{5,200}$/.test(x)).slice(0, 20) : [];
      if (!ids.length) throw bad('Aucun fichier choisi');
      const out = [];
      for (const id of ids) {
        let name, buf;
        if (l.provider === 'google') {
          const m = await call(l, 'GET', `${GAPI}/files/${encodeURIComponent(id)}?fields=name,mimeType,size`);
          if (!m) throw bad('Fichier introuvable ou non autorisé dans le Drive');
          if (Number(m.size) > MAX_BYTES) throw bad(`${m.name} : fichier trop lourd (15 Mo maximum)`);
          name = m.name; buf = await call(l, 'GET', `${GAPI}/files/${encodeURIComponent(id)}?alt=media`, { raw: true });
        } else {
          const m = await call(l, 'GET', `${MSG}/items/${encodeURIComponent(id)}?$select=name,size`);
          if (!m) throw bad('Fichier introuvable dans le dossier À importer');
          if (Number(m.size) > MAX_BYTES) throw bad(`${m.name} : fichier trop lourd (15 Mo maximum)`);
          name = m.name; buf = await call(l, 'GET', `${MSG}/items/${encodeURIComponent(id)}/content`, { raw: true });
        }
        if (!buf || buf.subarray(0, 5).toString() !== '%PDF-') throw bad(`${name} : seuls les fichiers PDF peuvent entrer dans le coffre-fort`);
        const title = String(b.title || name.replace(/\.pdf$/i, '')).slice(0, 120);
        const docId = storeDocument(req, e.id, kind, new Date().toISOString().slice(0, 7), title, buf);
        // Venu du Drive : il n'y est pas recopié
        q.run("INSERT OR REPLACE INTO drive_files (document_id, company_id, file_id, origin) VALUES (?,?,?,'import')", docId, req.user.company_id, id);
        q.run('INSERT OR REPLACE INTO drive_imports (company_id, file_id, document_id) VALUES (?,?,?)', req.user.company_id, id, docId);
        out.push({ document_id: docId, title });
      }
      audit(req, 'drive.import', { count: out.length, employee_id: e.id, kind });
      res.status(201).json({ imported: out });
    } catch (e) { next(e); }
  });

  // ---------- Reprise d'un dossier entier (dossiers du personnel) ----------
  const needRead = (req) => {
    const l = needLink(req);
    if (!l.read_all) throw bad('Autorisez d\'abord ZotRH à lire votre Drive (bouton « Autoriser la lecture »)');
    return l;
  };
  async function gList(l, parent) {
    const out = [];
    let page = '';
    do {
      const qs = new URLSearchParams({ q: `'${parent.replace(/'/g, "\\'")}' in parents and trashed = false`, pageSize: '1000',
        fields: 'nextPageToken,files(id,name,mimeType,size,shortcutDetails)', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', orderBy: 'folder,name' });
      if (page) qs.set('pageToken', page);
      const j = await call(l, 'GET', `${GAPI}/files?${qs}`);
      if (!j) break;
      for (const f of j.files || []) {
        // Raccourci : on suit le fichier ou le dossier visé
        const id = f.shortcutDetails?.targetId || f.id, mime = f.shortcutDetails?.targetMimeType || f.mimeType;
        out.push({ id, name: f.name, folder: mime === FOLDER, mime, size: Number(f.size) || 0 });
      }
      page = j.nextPageToken || '';
    } while (page);
    return out;
  }
  async function msList(l, parent) {
    const out = [];
    let url = `${MSG}/${parent === 'root' ? 'root' : `items/${encodeURIComponent(parent)}`}/children?$top=500&$select=id,name,size,file,folder,remoteItem`;
    while (url) {
      const j = await call(l, 'GET', url);
      if (!j) break;
      for (const f of j.value || []) out.push({ id: f.id, name: f.name, folder: Boolean(f.folder || f.remoteItem?.folder), mime: f.file?.mimeType || '', size: Number(f.size) || 0 });
      url = j['@odata.nextLink'] || '';
    }
    return out;
  }
  const list = (l, parent) => (l.provider === 'google' ? gList(l, parent) : msList(l, parent));

  // Sous-dossiers d'un dossier (navigation pour choisir le dossier à reprendre)
  app.get('/api/drive/dossiers', auth, role('admin'), async (req, res, next) => {
    try {
      const l = needRead(req);
      const parent = req.query.parent && validId(req.query.parent) ? String(req.query.parent) : 'root';
      const items = await list(l, parent);
      res.json({ parent, folders: items.filter((x) => x.folder).map((x) => ({ id: x.id, name: x.name })), files: items.filter((x) => !x.folder).length });
    } catch (e) { next(e); }
  });
  // Tous les fichiers du dossier choisi et de ses sous-dossiers, avec leur chemin (« Dossier/NOM Prénom/Contrats/x.pdf »)
  app.get('/api/drive/arbre', auth, role('admin'), async (req, res, next) => {
    try {
      const l = needRead(req);
      if (!validId(req.query.folder)) throw bad('Dossier inconnu');
      const rootName = safeName(String(req.query.name || 'Drive')).slice(0, 120);
      const files = [], skipped = [];
      const stack = [{ id: String(req.query.folder), path: rootName, depth: 0 }];
      const seen = new Set();
      while (stack.length) {
        const d = stack.shift();
        if (seen.has(d.id) || d.depth > 15) continue;
        seen.add(d.id);
        for (const f of await list(l, d.id)) {
          const path = `${d.path}/${f.name}`;
          if (f.folder) { stack.push({ id: f.id, path, depth: d.depth + 1 }); continue; }
          if (/^application\/vnd\.google-apps\./.test(f.mime) && !GEXPORT[f.mime]) { skipped.push({ path, reason: 'Fichier Google non convertible (formulaire, carte…)' }); continue; }
          const ex = GEXPORT[f.mime];
          const name = ex && !new RegExp(`\\.${ex[1]}$`, 'i').test(f.name) ? `${f.name}.${ex[1]}` : f.name;
          files.push({ id: f.id, name, path: ex ? `${d.path}/${name}` : path, size: ex ? 1 : f.size, google: Boolean(ex) });
          if (files.length >= 10000) break;
        }
        if (files.length >= 10000) { skipped.push({ path: rootName, reason: 'Plus de 10 000 fichiers : importez les sous-dossiers un par un' }); break; }
      }
      audit(req, 'drive.lecture_dossier', { provider: l.provider, files: files.length });
      res.json({ files, skipped });
    } catch (e) { next(e); }
  });
  // Contenu d'un fichier du Drive (pour l'envoyer ensuite à l'import des dossiers, comme un fichier de l'ordinateur)
  app.get('/api/drive/fichier/:id', auth, role('admin'), async (req, res, next) => {
    try {
      const l = needRead(req);
      if (!validId(req.params.id)) throw bad('Fichier inconnu');
      const id = encodeURIComponent(req.params.id);
      let buf;
      if (l.provider === 'google') {
        const m = await call(l, 'GET', `${GAPI}/files/${id}?fields=mimeType,size&supportsAllDrives=true`);
        if (!m) throw bad('Fichier introuvable dans le Drive');
        if (Number(m.size) > MAX_TREE_BYTES) throw bad('Fichier trop volumineux');
        const ex = GEXPORT[m.mimeType];
        buf = ex ? await call(l, 'GET', `${GAPI}/files/${id}/export?mimeType=${encodeURIComponent(ex[0])}`, { raw: true })
          : await call(l, 'GET', `${GAPI}/files/${id}?alt=media&supportsAllDrives=true`, { raw: true });
      } else {
        const m = await call(l, 'GET', `${MSG}/items/${id}?$select=size`);
        if (!m) throw bad('Fichier introuvable dans le Drive');
        if (Number(m.size) > MAX_TREE_BYTES) throw bad('Fichier trop volumineux');
        buf = await call(l, 'GET', `${MSG}/items/${id}/content`, { raw: true });
      }
      if (!buf) throw bad('Fichier introuvable dans le Drive');
      res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' }).send(buf);
    } catch (e) { next(e); }
  });

  return { sync, linkOf };
}

module.exports = { register, safeName };
