'use strict';
// Base SQLite (module natif node:sqlite). Toutes les tables métier portent
// company_id : chaque entreprise cliente ne voit que ses propres données.

const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  siret TEXT,
  iban_enc TEXT,
  bic TEXT,
  period_end_day INTEGER NOT NULL DEFAULT 25,
  variables_cutoff_day INTEGER NOT NULL DEFAULT 24,
  geoloc_mode TEXT NOT NULL DEFAULT 'required' CHECK (geoloc_mode IN ('required','optional','off')),
  cyclone_level TEXT NOT NULL DEFAULT 'none' CHECK (cyclone_level IN ('none','vigilance','orange','rouge')),
  ot_tier1_hours REAL NOT NULL DEFAULT 8,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  address TEXT,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  radius_m INTEGER NOT NULL DEFAULT 150
);

CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  job_title TEXT,
  department TEXT,
  site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
  contract_type TEXT NOT NULL DEFAULT 'CDI' CHECK (contract_type IN ('CDI','CDD','APPRENTISSAGE','STAGE')),
  cdd_reason TEXT,
  start_date TEXT NOT NULL,
  end_date TEXT,
  weekly_hours REAL NOT NULL DEFAULT 35,
  iban_enc TEXT,
  bic TEXT,
  medical_visit_date TEXT,
  mutuelle TEXT NOT NULL DEFAULT 'a_traiter' CHECK (mutuelle IN ('a_traiter','adherent','dispense')),
  mutuelle_proof INTEGER NOT NULL DEFAULT 0,
  sst_trained INTEGER NOT NULL DEFAULT 0,
  leave_balance_days REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','employee'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS punches (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('in','out')),
  ts TEXT NOT NULL,
  site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
  distance_m INTEGER,
  accuracy_m INTEGER,
  in_zone INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app','correction')),
  note TEXT,
  created_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_punches_emp_ts ON punches(employee_id, ts);

CREATE TABLE IF NOT EXISTS leave_requests (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('CP','RECUP','SANS_SOLDE','MALADIE','AUTRE')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  days REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','refused','cancelled')),
  comment TEXT,
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payroll_nets (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  net_cents INTEGER NOT NULL,
  PRIMARY KEY (employee_id, period)
);

CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  break_minutes INTEGER NOT NULL DEFAULT 0,
  label TEXT,
  published INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_shifts_company_date ON shifts(company_id, date);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'bulletin',
  period TEXT,
  title TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  uploaded_by INTEGER REFERENCES users(id),
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  first_viewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_documents_employee ON documents(employee_id, period);

CREATE TABLE IF NOT EXISTS doc_ai_reads (
  document_id INTEGER PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL,
  read_at TEXT NOT NULL DEFAULT (datetime('now')),
  found TEXT
);

CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id),
  pages INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('info','reunion','evenement','resultats','formation','bienvenue','petite_annonce')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
  event_at TEXT,
  location TEXT,
  ack_required INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS post_reads (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL,
  acked_at TEXT,
  PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS post_comments (
  id INTEGER PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bank_payments (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  provider_id INTEGER NOT NULL,
  bridge_id TEXT NOT NULL,
  status TEXT NOT NULL,
  count INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Demandes liées au pointage : arrivée avant le planning, départ plus tard, retard ou dépassement à justifier
CREATE TABLE IF NOT EXISTS time_requests (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('EARLY_START','EXTEND','LATE','OVERRUN')),
  minutes INTEGER,
  until_time TEXT,
  reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('to_justify','pending','approved','refused')),
  punch_id INTEGER REFERENCES punches(id) ON DELETE SET NULL,
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  decision_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_time_requests_emp ON time_requests(employee_id, date);

-- Validation du temps : par jour (mode « validation des écarts ») ou par mois (mode « planning libre »)
CREATE TABLE IF NOT EXISTS time_validations (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('day','month')),
  ref TEXT NOT NULL,
  validated_by INTEGER REFERENCES users(id),
  validated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (employee_id, scope, ref)
);

-- Ajustements manuels du compteur de repos compensateur (reprise de solde, régularisation)
CREATE TABLE IF NOT EXISTS rcc_adjustments (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  note TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Congés payés acquis chaque période de paie (calcul automatique, rejouable)
CREATE TABLE IF NOT EXISTS leave_accruals (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  days REAL NOT NULL,
  detail TEXT,
  computed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (employee_id, period)
);

-- Bulletins de paie calculés par ZotRH (brouillon tant qu'ils ne sont pas validés)
CREATE TABLE IF NOT EXISTS payslips (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validated')),
  vars TEXT NOT NULL,
  data TEXT NOT NULL,
  net_paid_cents INTEGER NOT NULL,
  engine_version TEXT,
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  computed_at TEXT NOT NULL DEFAULT (datetime('now')),
  validated_at TEXT,
  validated_by INTEGER REFERENCES users(id),
  UNIQUE (employee_id, period)
);

-- Dossier de suivi : matériel, accès aux outils, formations, entretiens, notes RH, étapes d'intégration
CREATE TABLE IF NOT EXISTS employee_records (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('equipment','access','training','interview','note','checklist')),
  title TEXT NOT NULL,
  category TEXT,
  status TEXT,
  date TEXT,
  due_date TEXT,
  details TEXT,
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_records_emp ON employee_records(employee_id, kind);

-- Groupe de sociétés (SIREN différents) et accès d'un même compte à plusieurs sociétés
CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS memberships (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','manager','employee')),
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  PRIMARY KEY (user_id, company_id)
);
-- Gérant : vue consolidée en lecture seule sur toutes les sociétés du groupe
CREATE TABLE IF NOT EXISTS group_viewers (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, group_id)
);

-- Abonnement d'agenda (iCalendar) : lien secret propre à chaque compte, révocable
CREATE TABLE IF NOT EXISTS calendar_feeds (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_enc TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT 'full' CHECK (detail IN ('full','busy')),
  include_team INTEGER NOT NULL DEFAULT 0,
  include_events INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_fetch_at TEXT,
  UNIQUE (user_id, company_id)
);

-- DSN produites par ZotRH (fichier chiffré : il contient les NIR)
CREATE TABLE IF NOT EXISTS dsn_exports (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  test INTEGER NOT NULL DEFAULT 1,
  number TEXT NOT NULL,
  source TEXT NOT NULL, -- 'validated' (bulletins validés) ou 'draft' (paie à blanc)
  text_enc TEXT NOT NULL,
  report TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Complémentaire santé : demandes d'affiliation ou de dispense signées par le salarié
CREATE TABLE IF NOT EXISTS mutuelle_requests (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('affiliation','dispense')),
  dispense_case TEXT,
  effective_date TEXT,
  coverage_until TEXT,
  formula TEXT,
  details_enc TEXT, -- ayants droit, organisme actuel, commentaire (chiffrés)
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','transmitted','cancelled')),
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  proof_document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  proof_valid_until TEXT,
  submitted_at TEXT,
  transmitted_at TEXT,
  transmitted_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mutuelle_requests_emp ON mutuelle_requests(employee_id, status);

-- Documents de l'entreprise (notice de mutuelle, affichage obligatoire, chartes…), chiffrés dans le coffre
CREATE TABLE IF NOT EXISTS company_files (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  meta TEXT,
  uploaded_by INTEGER REFERENCES users(id),
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  archived_at TEXT
);

-- Planning fixe : semaine type d'un salarié, reportée automatiquement chaque semaine (sauf exceptions)
CREATE TABLE IF NOT EXISTS planning_templates (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  break_minutes INTEGER NOT NULL DEFAULT 0,
  site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
  label TEXT
);
-- Participation aux événements de la communauté
CREATE TABLE IF NOT EXISTS post_rsvps (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer TEXT NOT NULL CHECK (answer IN ('yes','no')),
  at TEXT NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
-- Photo de profil facultative (petite image recadrée côté navigateur)
CREATE TABLE IF NOT EXISTS employee_photos (
  employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Sites supplémentaires d'un salarié (en plus de son site principal)
CREATE TABLE IF NOT EXISTS employee_sites (
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  PRIMARY KEY (employee_id, site_id)
);
-- Préparation de la paie : statut du mois, éléments saisis, vérifications, transmissions au gestionnaire
CREATE TABLE IF NOT EXISTS var_periods (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','verified','sent','received')),
  version INTEGER NOT NULL DEFAULT 0,
  verified_at TEXT, verified_by INTEGER, sent_at TEXT, sent_by INTEGER, sent_fingerprint TEXT, received_at TEXT,
  PRIMARY KEY (company_id, period)
);
CREATE TABLE IF NOT EXISTS var_items (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  value REAL,
  comment TEXT,
  after_sent INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_var_items ON var_items(company_id, period);
CREATE TABLE IF NOT EXISTS var_checks (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  checked_by INTEGER,
  checked_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (company_id, employee_id, period)
);
CREATE TABLE IF NOT EXISTS sick_leaves (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  parent_id INTEGER REFERENCES sick_leaves(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  accident_date TEXT,
  received_date TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed',
  subrogation INTEGER NOT NULL DEFAULT 0,
  ijss_daily_cents INTEGER,
  ijss_est TEXT,
  reprise_date TEXT,
  reprise_visit_date TEXT,
  dsn_signaled_at TEXT,
  reprise_signaled_at TEXT,
  at_declared_at TEXT,
  prevoyance_at TEXT,
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  leave_request_id INTEGER,
  note TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sick_leaves_emp ON sick_leaves(employee_id, start_date);
CREATE TABLE IF NOT EXISTS transfer_approvals (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  count INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  requested_by INTEGER NOT NULL,
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_by INTEGER,
  decided_at TEXT
);
CREATE TABLE IF NOT EXISTS expense_claims (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  category TEXT NOT NULL,
  label TEXT NOT NULL,
  amount_cents INTEGER,
  km REAL,
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  comment TEXT,
  decided_by INTEGER,
  decided_at TEXT,
  period TEXT,
  var_item_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_expense_claims ON expense_claims(company_id, status);
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  keys TEXT NOT NULL,
  device TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_ok_at TEXT
);
CREATE TABLE IF NOT EXISTS exits (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  exit_date TEXT NOT NULL,
  motif TEXT NOT NULL,
  data TEXT,
  created_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS var_sends (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  version INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  sent_by INTEGER,
  sent_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Dossiers du coffre-fort (arborescence commune à tous les salariés)
CREATE TABLE IF NOT EXISTS vault_folders (
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  PRIMARY KEY (company_id, path)
);
CREATE TABLE IF NOT EXISTS shift_exceptions (
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  PRIMARY KEY (employee_id, date)
);

-- Messagerie de la communauté (façon WhatsApp) : fils d'équipe et de site, groupes, messages privés
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('team','site','group','direct')),
  name TEXT,
  site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body_enc TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);

-- Invitations : lien envoyé au salarié pour qu'il choisisse lui-même son mot de passe
CREATE TABLE IF NOT EXISTS invitations (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Contrats et avenants générés par ZotRH (signés par l'employeur puis par le salarié)
CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('cdi','cdd','cdii','pec','apprentissage','professionnalisation','stage','avenant')),
  avenant_type TEXT,
  effective_date TEXT NOT NULL,
  data_enc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','signed','cancelled')),
  document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  employer_signed_by INTEGER REFERENCES users(id),
  employer_signed_at TEXT,
  signed_at TEXT,
  applied_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_contracts_emp ON contracts(employee_id, status);

-- « J'ai pris connaissance » d'un document affiché (règlement intérieur, charte…)
CREATE TABLE IF NOT EXISTS company_file_acks (
  file_id INTEGER NOT NULL REFERENCES company_files(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  ip TEXT,
  PRIMARY KEY (file_id, user_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT,
  at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

function openDb(file) {
  const target = file || process.env.ZOTRH_DB || path.join(__dirname, '..', 'data', 'zotrh.sqlite');
  if (target !== ':memory:') fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new DatabaseSync(target);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// Colonnes ajoutées après la première version : ajoutées si absentes.
function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(employees)').all().map((c) => c.name));
  if (!cols.has('matricule')) db.exec('ALTER TABLE employees ADD COLUMN matricule TEXT');
  if (!cols.has('ebulletin_optout')) db.exec('ALTER TABLE employees ADD COLUMN ebulletin_optout INTEGER NOT NULL DEFAULT 0');
  // Date à laquelle le salarié a été informé du bulletin électronique (écran de première connexion)
  if (!cols.has('ebulletin_info_at')) db.exec('ALTER TABLE employees ADD COLUMN ebulletin_info_at TEXT');
  if (!cols.has('ebulletin_choice_at')) db.exec('ALTER TABLE employees ADD COLUMN ebulletin_choice_at TEXT');
  const ccols = new Set(db.prepare('PRAGMA table_info(companies)').all().map((c) => c.name));
  if (!ccols.has('bank_provider_id')) db.exec('ALTER TABLE companies ADD COLUMN bank_provider_id INTEGER');
  if (!ccols.has('bank_provider_name')) db.exec('ALTER TABLE companies ADD COLUMN bank_provider_name TEXT');
  // Règles de temps de travail (règlement intérieur) choisies par l'administrateur RH
  const addC = (name, def) => { if (!ccols.has(name)) db.exec(`ALTER TABLE companies ADD COLUMN ${name} ${def}`); };
  addC('overtime_mode', "TEXT NOT NULL DEFAULT 'pay'"); // 'pay' = heures sup payées, 'rcc' = repos compensateur
  addC('overtime_allowed', 'INTEGER NOT NULL DEFAULT 1'); // 0 = le règlement n'autorise pas les heures sup sans accord
  addC('punch_mode', "TEXT NOT NULL DEFAULT 'free'"); // 'free' = planning libre validé en fin de mois, 'validation' = chaque écart validé
  addC('punch_tolerance_min', 'INTEGER NOT NULL DEFAULT 5');
  addC('late_warning_threshold', 'INTEGER NOT NULL DEFAULT 5');
  addC('late_alert_min', 'INTEGER NOT NULL DEFAULT 30'); // retard signalé au responsable / RH à partir de … minutes (et arrivée non badgée)
  addC('punch_remind_mins', "TEXT NOT NULL DEFAULT '5,10,15'"); // rappels d'arrivée non badgée au salarié (minutes après le début prévu)
  addC('punch_round_in', 'INTEGER NOT NULL DEFAULT 1'); // arrivée dans la tolérance : comptée à l'heure prévue
  addC('rcc_since', 'TEXT');
  addC('cp_per_month', 'REAL NOT NULL DEFAULT 2.5');
  // Règles de convention collective (IDCC) : valeurs légales par défaut
  addC('idcc', 'TEXT');
  addC('rcc_max_hours_year', 'REAL'); // heures sup remplaçables par du repos par an (vide = sans limite)
  addC('overtime_quota_hours', 'REAL NOT NULL DEFAULT 220'); // contingent annuel d'heures sup
  addC('comp_rate1', 'INTEGER NOT NULL DEFAULT 10'); // majoration des heures complémentaires jusqu'à 1/10 du contrat
  addC('cp_sick_full_paid', 'INTEGER NOT NULL DEFAULT 0'); // maladie indemnisée à taux plein = travail effectif pour les CP
  const addE = (name, def) => { if (!cols.has(name)) db.exec(`ALTER TABLE employees ADD COLUMN ${name} ${def}`); };
  addE('manager_id', 'INTEGER REFERENCES employees(id) ON DELETE SET NULL');
  addE('phone_pro', 'TEXT');
  addE('email_pro', 'TEXT');
  addE('contact_visibility', "TEXT NOT NULL DEFAULT 'all'"); // 'all', 'app' (masqué au téléchargement), 'none'
  addC('qr_mode', "TEXT NOT NULL DEFAULT 'off'"); // pointeuse QR code sur site : 'off', 'optional', 'required'
  const add = (table, name, def) => {
    if (!new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
  };
  add('sites', 'qr_secret', 'TEXT');
  // Lieu d'un créneau hors site (rendez-vous client, salon, événement) : le salarié y badge sur place
  add('shifts', 'address', 'TEXT');
  add('shifts', 'lat', 'REAL');
  add('shifts', 'lng', 'REAL');
  add('shifts', 'radius_m', 'INTEGER');
  add('shifts', 'proposed_by', 'INTEGER REFERENCES users(id)'); // créneau proposé par le salarié, à accepter
  add('punches', 'shift_id', 'INTEGER REFERENCES shifts(id) ON DELETE SET NULL');
  add('punches', 'method', 'TEXT'); // 'gps', 'qr', 'qr+gps', 'none'
  add('punches', 'place_label', 'TEXT');
  // Paie : paramètres de l'entreprise et du salarié
  add('companies', 'address', 'TEXT');
  add('companies', 'ape', 'TEXT');
  add('companies', 'health_service', 'TEXT'); // service de prévention et de santé au travail (DPAE)
  add('companies', 'at_rate', 'REAL');
  add('companies', 'lodeom_bareme', 'TEXT'); // 'compétitivité', 'compétitivité renforcée', 'innovation et croissance'
  add('companies', 'mutuelle_cents', 'INTEGER'); // cotisation mensuelle totale de la complémentaire santé
  add('companies', 'mutuelle_employer_pct', 'REAL NOT NULL DEFAULT 50');
  add('companies', 'prev_employer_pct', 'REAL NOT NULL DEFAULT 0');
  add('companies', 'prev_employee_pct', 'REAL NOT NULL DEFAULT 0');
  add('companies', 'prev_employer_pct_t2', 'REAL');
  add('companies', 'prev_employee_pct_t2', 'REAL');
  add('companies', 'prev_employee_cents', 'INTEGER'); // prévoyance en montant fixe (€ par mois), à la place du pourcentage
  add('companies', 'prev_employer_cents', 'INTEGER');
  add('companies', 'payroll_live', 'INTEGER NOT NULL DEFAULT 0'); // 0 = paie à blanc (en parallèle), 1 = ZotRH produit la paie
  add('employees', 'base_salary_cents', 'INTEGER');
  add('employees', 'cadre', 'INTEGER NOT NULL DEFAULT 0');
  add('employees', 'pas_rate', 'REAL');
  add('employees', 'classification', 'TEXT');
  // Suivi salarié (dossier RH, Qualiopi, départ)
  add('employees', 'pole', 'TEXT'); // 'pedagogie' ou 'hors_pedagogie'
  add('employees', 'birth_date', 'TEXT');
  add('employees', 'personal_contact', 'TEXT');
  // Colonnes du tableau de suivi conservées telles quelles (rémunération nette, heures sup, heures à rattraper)
  add('employees', 'net_reference', 'TEXT');
  add('employees', 'overtime_note', 'TEXT');
  add('employees', 'recover_note', 'TEXT');
  add('employees', 'benefits', 'TEXT'); // carte essence, véhicule, frais kilométriques…
  add('employees', 'image_rights', 'TEXT'); // 'ok', 'refus', 'a_discuter'
  add('employees', 'exit_date', 'TEXT');
  add('employees', 'base_salary_src', 'TEXT'); // salaire de base lu dans un document (JSON : document, mode) ; vidé quand l'administrateur le saisit ou le confirme
  add('companies', 'salary_src_marked', 'INTEGER NOT NULL DEFAULT 0'); // reprise unique : salaires déjà remplis depuis un document marqués « à vérifier »
  add('companies', 'ai_doc_reading', 'INTEGER NOT NULL DEFAULT 0'); // lecture des scans par l'IA (option RGPD, activée par l'administrateur)
  add('employees', 'exit_reason', 'TEXT');
  add('employees', 'exit_notes', 'TEXT');
  add('companies', 'tools', 'TEXT'); // outils dont on suit les accès (JSON)
  add('sites', 'siret', 'TEXT');
  add('sites', 'commune_insee', 'TEXT'); // commune de l'établissement (code INSEE) : versement mobilité
  add('sites', 'vm_rate', 'REAL'); // taux du versement mobilité en vigueur (%)
  // Multi-sociétés : groupe de sociétés, société active de la session
  add('companies', 'group_id', 'INTEGER REFERENCES groups(id) ON DELETE SET NULL');
  add('companies', 'region', 'TEXT'); // secteur de gestion (ex. Réunion, France)
  add('sessions', 'company_id', 'INTEGER');
  // Chaque compte a au moins l'accès à sa société d'origine
  db.exec(`INSERT OR IGNORE INTO memberships (user_id, company_id, role, employee_id)
    SELECT id, company_id, role, employee_id FROM users`);
  // Agenda : partage du planning et créneaux privés
  add('employees', 'planning_share', "TEXT NOT NULL DEFAULT 'none'"); // 'none', 'manager', 'department', 'company'
  add('employees', 'planning_share_with', 'TEXT');
  add('employees', 'planning_type', "TEXT NOT NULL DEFAULT 'modulable'"); // 'fixe' (semaine type reportée) ou 'modulable'
  add('shifts', 'source', 'TEXT'); // 'modele' : créneau généré depuis la semaine type
  add('employees', 'presence_status', 'TEXT'); // disponibilité choisie : disponible, occupé, en réunion, ne pas déranger (valable le jour même)
  add('employees', 'presence_note', 'TEXT');
  add('employees', 'presence_date', 'TEXT');
  add('invitations', 'separate', 'INTEGER NOT NULL DEFAULT 0'); // 1 : crée le compte personnel d'un administrateur (comptes séparés) // collègues précis avec qui le planning est partagé (JSON : identifiants)
  add('shifts', 'private', 'INTEGER NOT NULL DEFAULT 0');
  // DSN : référence (partie stable de la dernière DSN déposée, chiffrée : NIR, IBAN des organismes)
  add('companies', 'dsn_reference_enc', 'TEXT');
  add('companies', 'dsn_reference_info', 'TEXT');
  add('companies', 'mutuelle_info', 'TEXT'); // fiche de la mutuelle d'entreprise (JSON)
  add('companies', 'affichage_info', 'TEXT'); // coordonnées à afficher (inspection, médecine…), JSON
  add('employees', 'dsn_identity_enc', 'TEXT'); // identité DSN saisie dans ZotRH (NIR, naissance, adresse), chiffrée
  add('employees', 'registre_enc', 'TEXT'); // registre du personnel : nationalité, sexe, titre de travail, tuteur (chiffré)
  add('employees', 'punch_mode_override', 'TEXT'); // exception individuelle : 'free' ou 'validation' (vide = règle de l'entreprise)
  add('employees', 'overtime_mode_override', 'TEXT'); // exception individuelle : 'pay' ou 'rcc'
  add('employees', 'rcc_since', 'TEXT'); // début du repos compensateur pour une exception individuelle
  // Contrats : nouveaux types (CDI intermittent, contrat aidé, apprentissage, professionnalisation, stage)
  const ct = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'contracts'").get();
  if (ct && ct.sql.includes("kind IN ('cdi','cdd','avenant')")) {
    db.exec('BEGIN');
    try {
      db.exec(`ALTER TABLE contracts RENAME TO contracts_old`);
      db.exec(ct.sql.replace("kind IN ('cdi','cdd','avenant')", "kind IN ('cdi','cdd','cdii','pec','apprentissage','professionnalisation','stage','avenant')"));
      db.exec('INSERT INTO contracts SELECT * FROM contracts_old; DROP TABLE contracts_old;');
      db.exec('CREATE INDEX IF NOT EXISTS idx_contracts_emp ON contracts(employee_id, status)');
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  // Ancienne notice unique de mutuelle : rejoint la bibliothèque de documents de la mutuelle
  db.exec(`UPDATE company_files SET category = 'mutuelle_doc', meta = '{"type":"notice","ack":false,"visible":true}' WHERE category = 'mutuelle_notice'`);
  add('employees', 'hors_effectif', 'INTEGER NOT NULL DEFAULT 0'); // fiche du compte administrateur, ne fait pas partie de l'effectif
  add('companies', 'owner_user_id', 'INTEGER'); // créateur de l'espace : seul à pouvoir nommer des administrateurs
  db.exec(`UPDATE companies SET owner_user_id = (SELECT MIN(m.user_id) FROM memberships m WHERE m.company_id = companies.id AND m.role = 'admin')
    WHERE owner_user_id IS NULL`);
  add('companies', 'punch_other_site', "TEXT NOT NULL DEFAULT 'own'"); // badgeage hors de ses sites : 'own' refusé, 'validate' accepté et à vérifier, 'all' libre
  db.exec("UPDATE employees SET contact_visibility = 'all' WHERE contact_visibility != 'all'"); // coordonnées pro toujours visibles
  add('employees', 'punch_anysite', 'INTEGER NOT NULL DEFAULT 0'); // exception : badge librement sur tous les sites (ex. commercial)
  add('employees', 'org_level', 'TEXT'); // organigramme : 'direction', 'responsable', 'referent', 'salarie'
  add('companies', 'org_structures', 'TEXT');
  add('companies', 'sick_rules', 'TEXT'); // arrêts de travail : règle de maintien de salaire, subrogation (JSON)
  add('leave_requests', 'arret_kind', 'TEXT'); // absence créée par un arrêt de travail : nature de l'arrêt
  add('employees', 'cp_ref_start', 'TEXT'); // reprise congés payés : début de la période de référence (ex. 2025-06-01)
  add('employees', 'cp_ref_gross_cents', 'INTEGER'); // brut de cette période (bulletins du cabinet)
  add('employees', 'cp_ref_days', 'REAL'); // jours de congés acquis sur cette période
  add('employees', 'iban_changed_at', 'TEXT'); // changement de RIB : contrôle avant virement (fraude au changement de RIB)
  add('employees', 'iban_changed_by', 'INTEGER');
  add('employees', 'iban_checked_at', 'TEXT'); // RIB confirmé auprès du salarié (appel, rencontre)
  add('companies', 'iban_changed_at', 'TEXT');
  add('companies', 'bulletin_style', 'TEXT'); // modèle de bulletin (présentation)
  add('companies', 'dual_approval', 'INTEGER NOT NULL DEFAULT 0'); // virements validés par un second administrateur
  add('users', 'totp_secret_enc', 'TEXT'); // double authentification : clé de l'application (chiffrée)
  add('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
  add('users', 'totp_last_step', 'INTEGER');
  add('users', 'totp_recovery', 'TEXT'); // empreintes des codes de secours (JSON)
  add('companies', 'require_2fa', 'INTEGER NOT NULL DEFAULT 0'); // double authentification obligatoire pour les administrateurs
  add('companies', 'qualiopi', 'INTEGER'); // suivi Qualiopi : activé (1), désactivé (0), par défaut selon la convention
  add('companies', 'logo_key', 'TEXT'); // logo de l'entreprise (fichier chiffré du coffre)
  add('companies', 'logo_mime', 'TEXT');
  add('companies', 'controls', 'TEXT'); // moteurs et contrôles choisis par l'entreprise (JSON)
  add('companies', 'tva_regime', 'TEXT'); // TVA : assujetti / non (taxe sur les salaires) / partiel
  add('companies', 'tva_ratio', 'REAL'); // rapport d'assujettissement à la TVA (%) si partiel
  add('companies', 'lodeom_info', 'TEXT'); // questionnaire LODEOM : secteur, chiffre d'affaires, obligations à jour (JSON)
  add('companies', 'accounting_map', 'TEXT'); // numéros de comptes du journal de paie propres à l'entreprise (JSON)
  add('companies', 'contacts_info', 'TEXT'); // contacts utiles : services masqués et contacts de l'entreprise (JSON, chiffré)
  add('companies', 'aides_info', 'TEXT'); // aides et droits : fiches masquées et fiches ajoutées par l'entreprise (JSON)
  add('companies', 'pay_items', 'TEXT'); // éléments de paie activés, réglages et éléments créés par l'entreprise (JSON)
  add('companies', 'tr_value_cents', 'INTEGER'); // valeur d'un titre-restaurant
  add('companies', 'tr_employer_pct', 'REAL'); // part patronale des titres-restaurant (50 à 60 %)
  add('companies', 'km_rate', 'REAL'); // indemnité kilométrique de l'entreprise (€ par km)
  add('companies', 'payroll_mode', "TEXT NOT NULL DEFAULT 'zotrh'"); // paie faite : 'zotrh' (dans ZotRH), 'gestionnaire' (cabinet), 'urssaf' (TTS / TESE) // organigramme : service → structure (ex. Service commercial → Centre de formation d'apprentis), JSON
  add('employees', 'punch_site_override', 'TEXT'); // règle propre au salarié pour un autre site : 'own', 'validate', 'all'
  db.exec("UPDATE employees SET punch_site_override = 'all', punch_anysite = 0 WHERE punch_anysite = 1");
  add('punches', 'place_address', 'TEXT');
  {
    const fresh = !new Set(db.prepare('PRAGMA table_info(employees)').all().map((c) => c.name)).has('no_pro_contact');
    add('employees', 'no_pro_contact', 'INTEGER NOT NULL DEFAULT 0'); // pas de téléphone ni d'e-mail professionnels (stagiaire, poste sans outil) : rien à compléter
    // Stagiaires déjà enregistrés sans téléphone ni e-mail pro : « pas de coordonnées pro » coché d'office (une seule fois)
    if (fresh) db.exec("UPDATE employees SET no_pro_contact = 1 WHERE contract_type = 'STAGE' AND COALESCE(phone_pro, '') = '' AND COALESCE(email_pro, '') = ''");
  }
  add('companies', 'overtime_approval_only', 'INTEGER NOT NULL DEFAULT 0'); // temps hors planning compté seulement après accord (enregistré quand même pour le suivi)
  add('employees', 'org_extra', 'TEXT'); // autres postes dans l'organigramme (JSON : poste, service, niveau, responsable, site)
  add('punches', 'edited_from', 'TEXT'); // badgeage modifié par un responsable : type et heure d'origine (JSON), pour la traçabilité // adresse approximative d'un badgeage hors zone (lue une fois, au moment du badgeage)
  add('punches', 'other_site', 'INTEGER NOT NULL DEFAULT 0'); // badgeage sur un site auquel le salarié n'est pas rattaché
  // Matériel professionnel (dans le dossier de suivi) : référence, valeur, état, restitution, accusé du salarié
  add('employee_records', 'ref', 'TEXT');
  add('employee_records', 'value_cents', 'INTEGER');
  add('employee_records', 'condition', 'TEXT');
  add('employee_records', 'returned_at', 'TEXT');
  add('employee_records', 'ack_at', 'TEXT');
  add('employee_records', 'ack_ip', 'TEXT');
  add('companies', 'import_keep_tree', 'INTEGER NOT NULL DEFAULT 0'); // import : dossiers et sous-dossiers du Drive gardés à l'identique
  add('companies', 'var_share', "TEXT NOT NULL DEFAULT 'all'"); // variables : all | no_hours (sans les heures badgées) | internal (suivi interne, rien n'est transmis)
  add('companies', 'punch_both', 'INTEGER NOT NULL DEFAULT 0'); // les deux modes de pointage utilisés, répartis par salarié
  db.exec('UPDATE companies SET punch_both = 1 WHERE punch_both = 0 AND EXISTS (SELECT 1 FROM employees e WHERE e.company_id = companies.id AND e.punch_mode_override IS NOT NULL)');
  add('companies', 'overtime_both', 'INTEGER NOT NULL DEFAULT 0'); // heures sup payées pour certains, en repos pour d'autres
  db.exec('UPDATE companies SET overtime_both = 1 WHERE overtime_both = 0 AND EXISTS (SELECT 1 FROM employees e WHERE e.company_id = companies.id AND e.overtime_mode_override IS NOT NULL)');
  add('companies', 'proposal_mode', "TEXT NOT NULL DEFAULT 'approval'"); // créneau ajouté par un salarié : 'approval' (demande) ou 'inform' (information)
  add('employees', 'proposal_mode_override', 'TEXT');
  add('shifts', 'informed', 'INTEGER NOT NULL DEFAULT 0'); // créneau ajouté par le salarié en simple information
  add('shifts', 'seen_at', 'TEXT'); // information vue par un responsable
  add('posts', 'status', "TEXT NOT NULL DEFAULT 'published'"); // 'pending' : annonce d'un salarié en attente de validation
  // Annonces : nouveaux types (formation, bienvenue / félicitations, petite annonce)
  const pt = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'posts'").get();
  if (pt && pt.sql.includes("kind IN ('info','reunion','evenement','resultats')")) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(pt.sql.replace(/CREATE TABLE "?posts"?/, 'CREATE TABLE posts_new').replace("kind IN ('info','reunion','evenement','resultats')", "kind IN ('info','reunion','evenement','resultats','formation','bienvenue','petite_annonce')"));
      db.exec('INSERT INTO posts_new SELECT * FROM posts; DROP TABLE posts; ALTER TABLE posts_new RENAME TO posts;');
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; } finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
  add('companies', 'posts_policy', "TEXT NOT NULL DEFAULT 'moderated'"); // annonces des salariés : 'off', 'moderated', 'free'
  add('companies', 'rcc_equivalence', "TEXT NOT NULL DEFAULT 'majore'"); // 'majore' (1 h à 25 % = 1 h 15) ou 'simple' (1 h = 1 h, majoration payée)
  add('documents', 'folder', 'TEXT');
  add('documents', 'mime', 'TEXT'); // type du fichier déposé (PDF, Word, Excel, photo) // dossier du coffre-fort, ex. « Contrats/Avenants »
  add('documents', 'hr_only', 'INTEGER NOT NULL DEFAULT 0'); // réservé RH : invisible dans l'espace du salarié
  add('documents', 'reminded_at', 'TEXT'); // dernière relance du salarié (document à signer ou à lire)
  add('companies', 'rcc_rate', 'INTEGER NOT NULL DEFAULT 10'); // taux de majoration fixé par accord (10 % minimum)
  add('companies', 'orgchart_key', 'TEXT'); // organigramme importé (fichier chiffré)
  add('companies', 'orgchart_mime', 'TEXT');
  add('companies', 'export_mapping', 'TEXT'); // noms de colonnes de l'export vers le logiciel de paie (JSON)
  add('companies', 'rh_alerts', 'INTEGER NOT NULL DEFAULT 1'); // alertes au responsable et au service RH : retard, arrivée ou départ non badgé, dépassement
  add('companies', 'punch_reminders', 'INTEGER NOT NULL DEFAULT 1'); // rappels de badgeage aux salariés (oubli d'arrivée, de départ, retard à justifier)
  db.exec(`CREATE TABLE IF NOT EXISTS time_reminders (employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, date TEXT NOT NULL, kind TEXT NOT NULL,
    sent_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (employee_id, date, kind))`);
  const lcols = new Set(db.prepare('PRAGMA table_info(leave_requests)').all().map((c) => c.name));
  if (!lcols.has('hours')) db.exec('ALTER TABLE leave_requests ADD COLUMN hours REAL');
  const dcols = new Set(db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name));
  // Action demandée au salarié sur un document : accusé de réception ('ack') ou signature ('sign')
  if (!dcols.has('action')) db.exec("ALTER TABLE documents ADD COLUMN action TEXT CHECK (action IN ('ack','sign'))");
  if (!dcols.has('action_done_at')) db.exec('ALTER TABLE documents ADD COLUMN action_done_at TEXT');
  if (!dcols.has('action_proof')) db.exec('ALTER TABLE documents ADD COLUMN action_proof TEXT');
  // Nom d'origine du fichier (conservé tel quel, accents compris) et marque des documents repris par import
  if (!dcols.has('original_name')) db.exec('ALTER TABLE documents ADD COLUMN original_name TEXT');
  if (!dcols.has('imported')) db.exec('ALTER TABLE documents ADD COLUMN imported INTEGER NOT NULL DEFAULT 0');
}

module.exports = { openDb };
