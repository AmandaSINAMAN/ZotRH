'use strict';
// Protections du compte au-delà du mot de passe et de la double authentification :
// mots de passe trop courants refusés, appareils reconnus, alerte à chaque connexion depuis un nouvel appareil,
// historique des connexions, déconnexion après inactivité.

const crypto = require('node:crypto');

// Mots de passe parmi les plus utilisés (et variantes locales évidentes) : refusés quelle que soit leur longueur
const COMMON = new Set(['123456789', '1234567890', '12345678910', 'azertyuiop', 'qwertyuiop', 'motdepasse', 'motdepasse1', 'motdepasse123',
  'password', 'password1', 'password123', 'azerty123', 'azertyuiop1', '0000000000', '1111111111', 'abcdefghij', 'iloveyou12', 'soleil1234',
  'reunion974', 'lareunion974', 'reunion1234', 'zotrh12345', 'bonjour123', 'doudou1234', 'chouchou12', '987654321', 'jetaime123', 'marseille13',
  'loulou1234', 'nicolas123', 'camille123', 'football12', 'administrateur', 'admin12345', 'changeme123', 'bienvenue1', 'bienvenue123']);

/** Message d'erreur si le mot de passe est trop faible, sinon null. */
function weakPassword(pw, email = '') {
  const p = String(pw || '');
  if (p.length < 10) return 'Mot de passe : 10 caractères minimum';
  const low = p.toLowerCase();
  if (COMMON.has(low) || /^(.)\1+$/.test(p) || /^(0123456789|1234567890|9876543210)/.test(p)) return 'Mot de passe trop courant : choisissez-en un autre (une petite phrase, par exemple)';
  const local = String(email || '').toLowerCase().split('@')[0];
  if (local.length >= 4 && low.includes(local)) return 'Le mot de passe ne doit pas contenir votre adresse e-mail';
  if (new Set(p).size < 4) return 'Mot de passe trop simple : mélangez davantage de caractères';
  return null;
}

/** Appareil décrit simplement (navigateur et système), stable d'une mise à jour du navigateur à l'autre. */
function deviceLabel(ua) {
  const u = String(ua || '');
  const browser = /Edg\//.test(u) ? 'Edge' : /OPR\/|Opera/.test(u) ? 'Opera' : /Firefox\//.test(u) ? 'Firefox' : /SamsungBrowser/.test(u) ? 'Samsung Internet'
    : /Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : 'Navigateur';
  const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Mac OS X|Macintosh/.test(u) ? 'Mac'
    : /Windows/.test(u) ? 'Windows' : /Linux/.test(u) ? 'Linux' : 'appareil inconnu';
  return `${browser} sur ${os}`;
}

// Inactivité tolérée avant déconnexion : courte pour les comptes qui voient les données de tout le personnel
const IDLE_MIN = { admin: Number(process.env.ZOTRH_IDLE_ADMIN_MIN || 30), manager: Number(process.env.ZOTRH_IDLE_ADMIN_MIN || 30), employee: Number(process.env.ZOTRH_IDLE_EMPLOYEE_MIN || 8 * 60) };

function create({ q, db }) {
  for (const [c, t] of [['created_at', 'TEXT'], ['last_seen', 'TEXT'], ['ip', 'TEXT'], ['device', 'TEXT']]) {
    try { db.exec(`ALTER TABLE sessions ADD COLUMN ${c} ${t}`); } catch { /* déjà présente */ }
  }
  // Sessions ouvertes avant cette version : l'inactivité est comptée à partir de maintenant
  try { db.prepare('UPDATE sessions SET last_seen = ? WHERE last_seen IS NULL').run(new Date().toISOString()); } catch { /* */ }
  db.exec(`CREATE TABLE IF NOT EXISTS known_devices (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, fp TEXT NOT NULL, label TEXT,
      first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT, PRIMARY KEY (user_id, fp));
    CREATE TABLE IF NOT EXISTS login_history (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, email TEXT, at TEXT NOT NULL DEFAULT (datetime('now')),
      ip TEXT, device TEXT, result TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS login_history_user ON login_history (user_id, id);`);

  const fpOf = (userId, label) => crypto.createHash('sha256').update(`${userId}|${label}`).digest('hex').slice(0, 32);

  /** Connexion réussie : appareil noté ; renvoie true si c'est un appareil jamais vu (alors qu'il en existe d'autres). */
  function onLogin(user, req) {
    const label = deviceLabel(req.get('user-agent')), fp = fpOf(user.id, label);
    q.run('INSERT INTO login_history (user_id, email, ip, device, result) VALUES (?,?,?,?,?)', user.id, user.email, req.ip || null, label, 'ok');
    const known = q.get('SELECT 1 FROM known_devices WHERE user_id = ? AND fp = ?', user.id, fp);
    const any = q.get('SELECT 1 FROM known_devices WHERE user_id = ?', user.id);
    if (known) q.run("UPDATE known_devices SET last_seen = datetime('now') WHERE user_id = ? AND fp = ?", user.id, fp);
    else q.run("INSERT INTO known_devices (user_id, fp, label, last_seen) VALUES (?,?,?, datetime('now'))", user.id, fp, label);
    q.run('DELETE FROM login_history WHERE user_id = ? AND id NOT IN (SELECT id FROM login_history WHERE user_id = ? ORDER BY id DESC LIMIT 200)', user.id, user.id);
    return { isNew: !known && Boolean(any), label };
  }
  function onFailure(email, user, req) {
    q.run('INSERT INTO login_history (user_id, email, ip, device, result) VALUES (?,?,?,?,?)', user ? user.id : null, String(email || '').slice(0, 200), req.ip || null, deviceLabel(req.get('user-agent')), 'echec');
  }
  /** Session expirée par inactivité ? (dernière activité réelle de la personne, pas les rafraîchissements automatiques) */
  function idle(row, nowMs) {
    if (!row.last_seen) return false;
    const lim = (IDLE_MIN[row.role] || IDLE_MIN.employee) * 60000;
    return nowMs - Date.parse(row.last_seen) > lim;
  }
  return { onLogin, onFailure, idle, deviceLabel, IDLE_MIN };
}

/** Mention « Lu et approuvé » recopiée par le signataire (accents, majuscules et ponctuation ignorés). */
const mentionOk = (m) => String(m || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim() === 'lu et approuve';
/** Date du jour à La Réunion, au format JJ/MM/AAAA. */
const dateRe = (d = new Date()) => d.toLocaleDateString('fr-FR', { timeZone: 'Indian/Reunion' });

module.exports = { create, weakPassword, deviceLabel, IDLE_MIN, mentionOk, dateRe };
