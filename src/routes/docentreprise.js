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
  { path: 'Vie de l\'entreprise', visibility: 'all' },
  { path: 'Vie de l\'entreprise/Livret d\'accueil', visibility: 'all' },
  { path: 'Vie de l\'entreprise/Chartes et politiques internes', visibility: 'all' },
  { path: 'Vie de l\'entreprise/Organigramme', visibility: 'all' },
  { path: 'Santé et sécurité', visibility: 'staff' },
  { path: 'Formation', visibility: 'staff' },
  { path: 'Formation/Plan de développement des compétences', visibility: 'staff' },
  { path: 'Social et paie', visibility: 'admin' },
  { path: 'Social et paie/DSN et accusés de réception', visibility: 'admin' },
  { path: 'Social et paie/URSSAF et attestations', visibility: 'admin' },
  { path: 'Social et paie/Retraite, prévoyance, mutuelle', visibility: 'admin' },
  { path: 'Contrôles et contentieux', visibility: 'admin' },
  { path: 'Juridique et assurances', visibility: 'admin' },
  { path: 'Direction (confidentiel)', visibility: 'admin' },
  { path: 'Processus de la structure', visibility: 'admin' },
  { path: 'Procédures et modèles', visibility: 'staff' },
  { path: 'Procédures et modèles/Modèles de mails et courriers', visibility: 'staff' },
  { path: 'Procédures et modèles/Fiches de poste', visibility: 'staff' },
];

/**
 * Document de l'entreprise reconnu à son nom (ou à son dossier d'origine) : dossier où le ranger.
 * Les documents confidentiels (paie, contrôle, juridique, direction) vont dans des dossiers réservés aux administrateurs.
 */
const RULES = [
  [/\b(dsn|declaration sociale nominative|accuse de reception dsn|crm dsn)\b/, 'Social et paie/DSN et accusés de réception'],
  [/urssaf|attestation de vigilance|bordereau de cotisations|attestation de regularite/, 'Social et paie/URSSAF et attestations'],
  [/retraite complementaire|prevoyance|contrat (de )?mutuelle|agirc|arrco|klesia|humanis|malakoff/, 'Social et paie/Retraite, prévoyance, mutuelle'],
  [/controle urssaf|inspection du travail.{0,20}(courrier|mise en demeure)|prud.?hom|contentieux|mise en demeure|redressement/, 'Contrôles et contentieux'],
  [/\b(kbis|statuts|assurance|responsabilite civile|bail|pv d.?assemblee|ag ordinaire|bilan|liasse|comptes annuels)\b/, 'Juridique et assurances'],
  [/\bduerp\b|document unique|evaluation des risques/, 'Obligations légales/Document unique (DUERP)'],
  [/reglement interieur/, 'Obligations légales/Règlement intérieur'],
  [/affichage obligatoire|affichages obligatoires|affiche.{0,30}harcelement|harcelement.{0,30}affiche/, 'Obligations légales/Affichages obligatoires'],
  [/convention collective|accord d.?entreprise|\bidcc\b|accord collectif|\bnao\b|accord (de )?(teletravail|interessement|participation)/, 'Obligations légales/Convention collective et accords'],
  [/\bcse\b.{0,40}(pv|proces.verbal|compte rendu|reunion)|(\bpv\b|proces.verbal|compte rendu).{0,40}\bcse\b/, 'Représentants du personnel (CSE)/Procès-verbaux'],
  [/elections? (professionnelles?|du cse)|protocole d.?accord preelectoral/, 'Représentants du personnel (CSE)/Élections'],
  [/plan (de )?developpement (des )?competences|plan de formation/, 'Formation/Plan de développement des compétences'],
  [/livret (d.?)?accueil|guide (d.?)?accueil|welcome/, 'Vie de l\'entreprise/Livret d\'accueil'],
  [/\bcharte\b|politique (interne|rgpd|de confidentialite|informatique)|code de (conduite|deontologie|bonne conduite)/, 'Vie de l\'entreprise/Chartes et politiques internes'],
  [/organigramme/, 'Vie de l\'entreprise/Organigramme'],
  [/note de service|note d.?information|note interne/, 'Notes de service'],
  [/consignes? (de securite|incendie)|plan d.?evacuation|registre (de securite|des accidents)|\bsst\b.{0,20}liste/, 'Santé et sécurité'],
  [/mails? types?|modeles? (de |d.)?(mails?|e ?mails?|courriers?|lettres?)|bibliotheque.{0,20}(mails?|courriers?|modeles?)|courriers? types?|lettres? types?/, 'Procédures et modèles/Modèles de mails et courriers'],
  [/fiches? de poste|description de poste|referentiel (de )?(competences|metiers?)/, 'Procédures et modèles/Fiches de poste'],
  [/\bprocedures?\b|\bprocessus\b|\bprocess\b|mode operatoire|logigramme|workflow|check ?list/, 'Procédures et modèles'],
];
/** Arborescence de processus numérotée (« 01_Direction », « 07_Social/Paie ») : recréée telle quelle. */
const NUMBERED = /^\s*\d{1,3}\s*[_. )-]+\s*[A-Za-zÀ-ÿ]/;
function processTree(relPath) {
  const dirs = String(relPath || '').split('/').filter(Boolean);
  const i = dirs.findIndex((d) => NUMBERED.test(d));
  if (i < 0) return null;
  const clean = (d) => d.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return ['Processus de la structure', ...dirs.slice(i).map(clean)].join('/');
}
const nrm = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ');
/** Dossier des documents de l'entreprise pour ce nom de fichier et ce chemin, ou null. */
function folderFor(filename, relPath, text = '') {
  // Arborescence de la structure (dossiers numérotés) : ses dossiers sont repris tels quels
  const tree = processTree(relPath);
  if (tree) return tree;
  const name = nrm(`${relPath || ''} ${filename || ''}`);
  for (const [re, folder] of RULES) if (re.test(name)) return folder;
  // Titre lu en tête du document (première page)
  const head = nrm(String(text).slice(0, 400));
  for (const [re, folder] of RULES.filter(([, f]) => /DUERP|Règlement|Convention|Livret|Chartes|Plan de dév/.test(f))) if (re.test(head)) return folder;
  // Dossier d'origine « Direction », « Confidentiel », « Administratif »… : réservé aux administrateurs
  if (/\b(direction|confidentiel|reserve admin|administrateurs?)\b/.test(nrm(relPath))) return 'Direction (confidentiel)';
  return null;
}

/** Range un fichier dans les documents de l'entreprise (doublon exact ignoré). */
function storeFile({ q, vaultPath, encryptBuffer, token }, companyId, folder, filename, buf, userId) {
  const ext = kindOf(buf, filename);
  if (!ext) return { stored: false, reason: 'Format non accepté dans les documents de l\'entreprise (PDF, Word, Excel, PowerPoint, photo)' };
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  const dup = q.get('SELECT id, folder, title FROM company_docs WHERE company_id = ? AND sha256 = ?', companyId, hash);
  if (dup) return { stored: false, duplicate: true, folder: dup.folder, reason: `Déjà dans les documents de l'entreprise (« ${dup.title} », ${dup.folder})` };
  const title = String(filename || 'Document').normalize('NFC').replace(/\.[a-z0-9]{2,5}$/i, '').trim().slice(0, 160) || 'Document';
  const key = `${companyId}/ent-${token()}.bin`;
  fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
  fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
  const r = q.run('INSERT INTO company_docs (company_id, folder, title, ext, storage_key, size_bytes, sha256, uploaded_by) VALUES (?,?,?,?,?,?,?,?)',
    companyId, cleanPath(folder), title, ext, key, buf.length, hash, userId || null);
  return { stored: true, id: Number(r.lastInsertRowid), title, folder: cleanPath(folder) };
}
const DEF = Object.fromEntries(DEFAULTS.map((d) => [d.path, d]));
/**
 * Dossier où ranger un document de l'entreprise selon qui doit le voir (« all » : tous les salariés, « admin » : administrateurs).
 * Le dossier reconnu au titre est gardé s'il a le bon niveau d'accès ; sinon un sous-dossier du même nom est créé
 * sous « Vie de l'entreprise » (tous) ou « Direction (confidentiel) » (administrateurs).
 */
function folderForVisibility(q, companyId, title, visibility) {
  const match = folderFor(title, '');
  if (match && defaultVisibility(match, q, companyId) === visibility) return match;
  const base = visibility === 'all' ? 'Vie de l\'entreprise' : 'Direction (confidentiel)';
  const leaf = match ? match.split('/').pop() : (visibility === 'all' ? 'Documents partagés' : 'Documents RH');
  const p = `${base}/${leaf}`;
  if (defaultVisibility(p, q, companyId) !== visibility) {
    q.run(`INSERT INTO company_doc_folders (company_id, path, visibility) VALUES (?,?,?)
      ON CONFLICT(company_id, path) DO UPDATE SET visibility = excluded.visibility`, companyId, p, visibility);
  }
  return p;
}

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


// ---------- Versions : plusieurs fichiers du même document (« Règlement intérieur 2022 », « … 2025 », « … v3 ») ----------
// Même dossier + même nom une fois retirés les dates, numéros de version et mots du type « final », « mise à jour » :
// le plus récent est « en vigueur », les autres sont d'anciennes versions (visibles des administrateurs seulement).
const MOIS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const MOIS_RE = '(janv(?:ier)?|fevr?(?:ier)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|aout|sept?(?:embre)?|oct(?:obre)?|nov(?:embre)?|dec(?:embre)?)';
const flat = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[_\-.,;()[\]{}'’"]+/g, ' ').replace(/\s+/g, ' ').trim();
function docDate(title) {
  const s = flat(title);
  let m = s.match(/\b(\d{1,2}) (\d{1,2}) ((?:19|20)\d{2})\b/); if (m && +m[2] <= 12) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = s.match(/\b((?:19|20)\d{2}) (\d{1,2}) (\d{1,2})\b/); if (m && +m[2] <= 12) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/\b(\d{2})(\d{2})((?:19|20)\d{2})\b/); if (m && +m[2] <= 12 && +m[1] <= 31) return `${m[3]}-${m[2]}-${m[1]}`;
  m = s.match(/\b((?:19|20)\d{2})(\d{2})(\d{2})\b/); if (m && +m[2] <= 12 && +m[3] <= 31) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(new RegExp(`\\b${MOIS_RE} ((?:19|20)\\d{2})\\b`)); if (m) return `${m[2]}-${String(MOIS.findIndex((x) => x.startsWith(m[1].slice(0, 3))) + 1).padStart(2, '0')}`;
  m = s.match(/\b(\d{1,2}) ((?:19|20)\d{2})\b/); if (m && +m[1] >= 1 && +m[1] <= 12) return `${m[2]}-${m[1].padStart(2, '0')}`;
  m = s.match(/\b((?:19|20)\d{2}) (\d{1,2})\b/); if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2].padStart(2, '0')}`;
  m = s.match(/\b((?:19|20)\d{2})\b/); if (m) return m[1];
  return '';
}
function docVersion(title) { const m = flat(title).match(/\b(?:v|version|vers|ver|rev|indice)\s?(\d{1,3})\b/); return m ? Number(m[1]) : 0; }
function familyKey(title) {
  return flat(title)
    .replace(/\b(?:v|version|vers|ver|rev|indice)\s?\d{1,3}\b/g, ' ')
    .replace(/\b\d{1,2} \d{1,2} (?:19|20)\d{2}\b|\b(?:19|20)\d{2} \d{1,2} \d{1,2}\b|\b\d{8}\b/g, ' ')
    .replace(new RegExp(`\\b${MOIS_RE}\\b`, 'g'), ' ')
    .replace(/\b(?:19|20)\d{2} \d{1,2}\b|\b\d{1,2} (?:19|20)\d{2}\b/g, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ')
    .replace(/\b(?:final|finale|definitif|definitive|def|maj|mise a jour|mis a jour|a jour|actualise|actualisee|update|updated|nouveau|nouvelle|new|ancien|ancienne|old|copie|copy|bis|ter|signe|signee|scan|valide|validee|vf|projet|draft)\b/g, ' ')
    .split(' ').filter((w) => w && !['d', 'l', 'de', 'du', 'des', 'la', 'le', 'les', 'en', 'au', 'aux', 'et', 'a'].includes(w)).join(' ');
}
/** Marque chaque document : old (ancienne version), versions (nombre de fichiers du même document), doc_date. Tri : plus récent d'abord. */
// Documents qui s'additionnent (chaque PV, note de service, DSN… compte) : jamais traités comme des versions
const SERIES_FOLDER = /proc[eè]s.verbaux|notes? de service|dsn|[ée]lections|contr[oô]les|contentieux|archives?|accus[ée]s/i;
const SERIES_TITLE = /\b(pv|proces verbal|proces verbaux|compte rendu|cr|note de service|note d information|convocation|ordre du jour|dsn|accuse|bordereau|facture|avis|courrier|lettre|mail)\b/;
function withVersions(docs) {
  const rank = (d) => [d.doc_date || '', d.doc_version || 0, d.uploaded_at || '', d.id];
  const cmp = (a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) { if (x[i] > y[i]) return -1; if (x[i] < y[i]) return 1; } return 0; };
  const fam = new Map();
  for (const d of docs) {
    d.doc_date = docDate(d.title); d.doc_version = docVersion(d.title);
    const series = SERIES_FOLDER.test(d.folder) || SERIES_TITLE.test(flat(d.title));
    const k = series ? `id\u0000${d.id}` : `${d.folder}\u0000${familyKey(d.title) || flat(d.title)}`;
    if (!fam.has(k)) fam.set(k, []);
    fam.get(k).push(d);
  }
  for (const list of fam.values()) {
    list.sort(cmp);
    const forced = list.filter((d) => d.version_state === 'current');
    const cur = forced[0] || list.find((d) => d.version_state !== 'old') || null;
    for (const d of list) { d.old = d !== cur && (forced.length ? !forced.includes(d) || d.version_state === 'old' : true); d.versions = list.length; }
    if (cur) cur.old = false;
  }
  return docs.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : (a.old - b.old) || cmp(a, b)));
}

const cleanPath = (p) => String(p || '').split('/').map((s) => s.replace(/[\\<>:"|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80))
  .filter((s) => s && s !== '.' && s !== '..').slice(0, 6).join('/');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, vaultPath, encryptBuffer, decryptBuffer, token, express } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS company_doc_folders (company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      path TEXT NOT NULL, visibility TEXT NOT NULL, PRIMARY KEY (company_id, path));
    CREATE TABLE IF NOT EXISTS company_docs (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      folder TEXT NOT NULL, title TEXT NOT NULL, ext TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE, size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL,
      expires_on TEXT, uploaded_by INTEGER, uploaded_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_company_docs ON company_docs(company_id, folder);`);
  try { db.exec('ALTER TABLE company_docs ADD COLUMN version_state TEXT'); } catch { /* déjà présente */ }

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
    const admin = req.user.role === 'admin';
    // Les salariés et responsables ne voient que la version en vigueur de chaque document
    const docs = withVersions(q.all('SELECT id, folder, title, ext, size_bytes, expires_on, uploaded_at, version_state FROM company_docs WHERE company_id = ?', req.user.company_id))
      .filter((d) => ok.has(d.folder) && (admin || !d.old));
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
    const out = { id: Number(r.lastInsertRowid), title, ext, folder };
    // Bulletin, contrat, RIB… déposé ici par erreur : remis dans le coffre-fort du salarié (ou mis en lieu confidentiel)
    const rescue = ctx.hooks?.rescuePersonal;
    if (!rescue) return res.status(201).json(out);
    rescue(req.user.company_id, { ids: [out.id], userId: req.user.id })
      .then((moved) => res.status(201).json(moved.length ? { ...out, personal: moved[0] } : out))
      .catch(() => res.status(201).json(out));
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
    if (req.user.role !== 'admin') {
      const same = withVersions(q.all('SELECT id, folder, title, uploaded_at, version_state FROM company_docs WHERE company_id = ? AND folder = ?', req.user.company_id, d.folder));
      if (same.find((x) => x.id === d.id)?.old) throw new HttpError(404, 'Document introuvable');
    }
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
    const vs = b.version_state === undefined ? d.version_state : (['old', 'current'].includes(b.version_state) ? b.version_state : null);
    if (vs === 'current') q.run("UPDATE company_docs SET version_state = NULL WHERE company_id = ? AND folder = ? AND version_state = 'current'", d.company_id, folder);
    q.run('UPDATE company_docs SET folder = ?, title = ?, expires_on = ?, version_state = ? WHERE id = ?', folder, title, expires, vs, d.id);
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

/** Niveau d'accès par défaut d'un dossier (le sien, sinon celui de son parent). */
function defaultVisibility(folder, q, companyId) {
  for (let p = folder; p; p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '') {
    const own = q && q.get('SELECT visibility FROM company_doc_folders WHERE company_id = ? AND path = ?', companyId, p);
    if (own) return own.visibility;
    if (DEF[p]) return DEF[p].visibility;
  }
  return 'admin';
}

/**
 * Dossier sûr pour un document dont on ne sait pas qui doit le voir (import du Drive sans salarié reconnu, document
 * signé par le gérant) : toujours réservé aux administrateurs. Le chemin du Drive est gardé ; si ce chemin tombe dans
 * un dossier ouvert aux salariés (« Formation », « Notes de service »…), il est placé sous « Direction (confidentiel) ».
 */
function adminFolder(q, companyId, folder) {
  const f = cleanPath(folder) || 'Import Drive';
  if (defaultVisibility(f, q, companyId) === 'admin') return f;
  if (DEF[f] || q.get('SELECT 1 FROM company_doc_folders WHERE company_id = ? AND path = ?', companyId, f)) return `Direction (confidentiel)/${f}`;
  q.run(`INSERT INTO company_doc_folders (company_id, path, visibility) VALUES (?,?,'admin')
    ON CONFLICT(company_id, path) DO UPDATE SET visibility = 'admin'`, companyId, f);
  return f;
}
module.exports = { register, adminFolder, DEFAULTS, LEVELS, folderFor, folderForVisibility, storeFile, defaultVisibility, familyKey, docDate, withVersions };
