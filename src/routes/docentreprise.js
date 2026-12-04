'use strict';
// Documents administratifs, sociaux et RH de l'entreprise (DUERP, règlement intérieur, PV du CSE, DSN, URSSAF…).
// Rangés par dossiers ; chaque dossier a son niveau d'accès : tous les salariés, responsables, ou administrateurs seuls.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { all: 'Tous les salariés', staff: 'Responsables et administrateurs', admin: 'Administrateurs uniquement' };
const RANK = { all: 0, staff: 1, admin: 2 };

// Dossiers proposés d'emblée. « legal » : rappel affiché quand la loi impose que les salariés puissent consulter.
const DEFAULTS = [
  { path: 'Obligations légales', visibility: 'all' },
  { path: 'Obligations légales/Document unique (DUERP)', visibility: 'all', legal: 'Le document unique doit être tenu à la disposition des salariés.' },
  { path: 'Obligations légales/Règlement intérieur', visibility: 'all', legal: 'Le règlement intérieur doit être porté à la connaissance de tous les salariés.' },
  { path: 'Obligations légales/Affichages obligatoires', visibility: 'all', legal: 'Ces informations doivent être accessibles à tous les salariés.' },
  { path: 'Obligations légales/Convention collective et accords', visibility: 'all', legal: 'Les salariés doivent pouvoir consulter la convention collective et les accords applicables.' },
  { path: 'Notes de service', visibility: 'all' },
  { path: 'Représentants du personnel (CSE)', visibility: 'all' },
  { path: 'Représentants du personnel (CSE)/Procès-verbaux', visibility: 'all' },
  { path: 'Représentants du personnel (CSE)/Élections', visibility: 'all' },
  { path: 'Santé et sécurité', visibility: 'staff' },
  { path: 'Formation', visibility: 'staff' },
  { path: 'Formation/Plan de développement des compétences', visibility: 'staff' },
  { path: 'Social et paie', visibility: 'admin' },
  { path: 'Social et paie/DSN et accusés de réception', visibility: 'admin' },
  { path: 'Social et paie/URSSAF et attestations', visibility: 'admin' },
  { path: 'Social et paie/Retraite, prévoyance, mutuelle', visibility: 'admin' },
  { path: 'Contrôles et contentieux', visibility: 'admin' },
  { path: 'Juridique et assurances', visibility: 'admin' },
];
const DEF = Object.fromEntries(DEFAULTS.map((d) => [d.path, d]));

const MIME = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  jpg: 'image/jpeg', png: 'image/png' };

/** Type réel du fichier (contenu vérifié, pas seulement l'extension). */
function kindOf(buf, name) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (buf.subarray(0, 4).toString('latin1') === '%PDF') return 'pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('latin1') === 'PNG') return 'png';
  if (buf[0] === 0x50 && buf[1] === 0x4b && ['docx', 'odt', 'xlsx', 'ods', 'pptx'].includes(ext)) return ext;
  if (buf[0] === 0xd0 && buf[1] === 0xcf && ['doc', 'xls'].includes(ext)) return ext;
  return null;
}

const cleanPath = (p) => String(p || '').split('/').map((s) => s.replace(/[\\<>:"|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80))
  .filter((s) => s && s !== '.' && s !== '..').slice(0, 4).join('/');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, vaultPath, encryptBuffer, decryptBuffer, token, express } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS company_doc_folders (company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      path TEXT NOT NULL, visibility TEXT NOT NULL, PRIMARY KEY (company_id, path));
    CREATE TABLE IF NOT EXISTS company_docs (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      folder TEXT NOT NULL, title TEXT NOT NULL, ext TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE, size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL,
      expires_on TEXT, uploaded_by INTEGER, uploaded_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_company_docs ON company_docs(company_id, folder);`);

  const level = (req) => (req.user.role === 'admin' ? 2 : req.user.role === 'manager' ? 1 : 0);
  /** Tous les dossiers de l'entreprise avec leur accès effectif (réglage propre, sinon proposé, sinon celui du dossier parent). */
  function folders(companyId) {
    const own = Object.fromEntries(q.all('SELECT path, visibility FROM company_doc_folders WHERE company_id = ?', companyId).map((r) => [r.path, r.visibility]));
    const used = q.all('SELECT folder, COUNT(*) AS n FROM company_docs WHERE company_id = ? GROUP BY folder', companyId);
    const count = Object.fromEntries(used.map((r) => [r.folder, r.n]));
    const all = new Set([...DEFAULTS.map((d) => d.path), ...Object.keys(own), ...used.map((r) => r.folder)]);
    for (const p of [...all]) { const parts = p.split('/'); for (let i = 1; i < parts.length; i++) all.add(parts.slice(0, i).join('/')); }
    const vis = (p) => own[p] || DEF[p]?.visibility || (p.includes('/') ? vis(p.slice(0, p.lastIndexOf('/'))) : 'admin');
    const order = (p) => { const i = DEFAULTS.findIndex((d) => d.path === p); return i < 0 ? 999 : i; };
    const key = (p) => { const top = p.split('/')[0]; return [order(top), top, p.includes('/') ? 1 : 0, order(p), p]; };
    const cmp = (a, b) => { const x = key(a), y = key(b); for (let i = 0; i < x.length; i++) { if (x[i] < y[i]) return -1; if (x[i] > y[i]) return 1; } return 0; };
    return [...all].sort(cmp).map((p) => ({ path: p, visibility: vis(p), legal: DEF[p]?.legal || null, preset: Boolean(DEF[p]), count: count[p] || 0 }));
  }
  const visibleTo = (req) => {
    const lv = level(req);
    return folders(req.user.company_id).filter((f) => RANK[f.visibility] <= lv);
  };

  app.get('/api/docs-entreprise', auth, (req, res) => {
    const fl = visibleTo(req), ok = new Set(fl.map((f) => f.path));
    const docs = q.all('SELECT id, folder, title, ext, size_bytes, expires_on, uploaded_at FROM company_docs WHERE company_id = ? ORDER BY title', req.user.company_id)
      .filter((d) => ok.has(d.folder));
    // Un salarié ne voit que les dossiers qui contiennent quelque chose
    const show = req.user.role === 'admin' ? fl : fl.filter((f) => docs.some((d) => d.folder === f.path || d.folder.startsWith(`${f.path}/`)));
    res.json({ folders: show, docs, levels: LEVELS });
  });

  app.post('/api/docs-entreprise', auth, role('admin'), express.raw({ type: () => true, limit: '20mb' }), (req, res) => {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier vide');
    const ext = kindOf(buf, req.query.name);
    if (!ext) throw bad('Format accepté : PDF, Word, LibreOffice, Excel, PowerPoint, ou photo (JPEG, PNG)');
    const folder = cleanPath(req.query.folder);
    if (!folder) throw bad('Choisissez un dossier');
    const title = String(req.query.title || req.query.name || 'Document').replace(/\.[a-z0-9]{2,5}$/i, '').trim().slice(0, 160) || 'Document';
    const expires = /^\d{4}-\d{2}-\d{2}$/.test(req.query.expires_on || '') ? req.query.expires_on : null;
    const key = `${req.user.company_id}/ent-${token()}.bin`;
    fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
    fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
    const r = q.run('INSERT INTO company_docs (company_id, folder, title, ext, storage_key, size_bytes, sha256, expires_on, uploaded_by) VALUES (?,?,?,?,?,?,?,?,?)',
      req.user.company_id, folder, title, ext, key, buf.length, crypto.createHash('sha256').update(buf).digest('hex'), expires, req.user.id);
    audit(req, 'docs_entreprise.ajout', { id: Number(r.lastInsertRowid), folder });
    res.status(201).json({ id: Number(r.lastInsertRowid), title, ext, folder });
  });

  const own = (req) => {
    const d = q.get('SELECT * FROM company_docs WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!d) throw new HttpError(404, 'Document introuvable');
    return d;
  };
  app.get('/api/docs-entreprise/:id/file', auth, (req, res) => {
    const d = own(req);
    // Dossier non autorisé : « introuvable », sans révéler que le document existe
    if (!visibleTo(req).some((f) => f.path === d.folder)) throw new HttpError(404, 'Document introuvable');
    const bytes = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== d.sha256) throw new HttpError(500, 'Intégrité du document compromise');
    audit(req, 'docs_entreprise.ouverture', { id: d.id });
    const name = `${d.title}.${d.ext}`, ascii = name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w .()-]/g, '_');
    res.set('Content-Type', MIME[d.ext] || 'application/octet-stream').set('Cache-Control', 'no-store').set('X-Content-Type-Options', 'nosniff')
      .set('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`).send(bytes);
  });
  app.put('/api/docs-entreprise/:id', auth, role('admin'), (req, res) => {
    const d = own(req), b = req.body || {};
    const folder = b.folder === undefined ? d.folder : cleanPath(b.folder);
    if (!folder) throw bad('Choisissez un dossier');
    const title = b.title === undefined ? d.title : String(b.title).trim().slice(0, 160) || d.title;
    const expires = b.expires_on === undefined ? d.expires_on : (/^\d{4}-\d{2}-\d{2}$/.test(b.expires_on || '') ? b.expires_on : null);
    q.run('UPDATE company_docs SET folder = ?, title = ?, expires_on = ? WHERE id = ?', folder, title, expires, d.id);
    audit(req, 'docs_entreprise.modification', { id: d.id, folder });
    res.json({ ok: true });
  });
  app.delete('/api/docs-entreprise/:id', auth, role('admin'), (req, res) => {
    const d = own(req);
    fs.rmSync(vaultPath(d.storage_key), { force: true });
    q.run('DELETE FROM company_docs WHERE id = ?', d.id);
    audit(req, 'docs_entreprise.retrait', { id: d.id, title: d.title });
    res.json({ ok: true });
  });

  // Création d'un dossier ou changement de son niveau d'accès
  app.put('/api/docs-entreprise-dossiers', auth, role('admin'), (req, res) => {
    const p = cleanPath((req.body || {}).path), v = (req.body || {}).visibility;
    if (!p) throw bad('Nom de dossier attendu');
    if (!LEVELS[v]) throw bad('Niveau d\'accès inconnu');
    q.run(`INSERT INTO company_doc_folders (company_id, path, visibility) VALUES (?,?,?)
      ON CONFLICT(company_id, path) DO UPDATE SET visibility = excluded.visibility`, req.user.company_id, p, v);
    audit(req, 'docs_entreprise.dossier', { path: p, visibility: v });
    res.json({ path: p, visibility: v, warning: DEF[p]?.legal && v !== 'all' ? `Attention : ${DEF[p].legal}` : null });
  });
  app.delete('/api/docs-entreprise-dossiers', auth, role('admin'), (req, res) => {
    const p = cleanPath((req.body || {}).path);
    if (DEF[p]) throw bad('Ce dossier fait partie des dossiers proposés : il reste, même vide');
    if (q.get('SELECT 1 FROM company_docs WHERE company_id = ? AND (folder = ? OR folder LIKE ?)', req.user.company_id, p, `${p}/%`)) throw bad('Dossier non vide : déplacez ou retirez d\'abord ses documents');
    q.run('DELETE FROM company_doc_folders WHERE company_id = ? AND (path = ? OR path LIKE ?)', req.user.company_id, p, `${p}/%`);
    res.json({ ok: true });
  });
}

module.exports = { register, DEFAULTS, LEVELS };
