'use strict';
/**
 * Corbeille des documents du coffre-fort : un document retiré n'est pas effacé tout de suite.
 * Sa ligne est mise de côté (avec le fichier chiffré, laissé en place) pendant 30 jours ; il peut être remis
 * à l'identique pendant ce délai, puis il est effacé pour de bon.
 */
const fs = require('node:fs');

const DAYS = 30;

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS document_trash (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, document_id INTEGER, employee_id INTEGER,
    title TEXT, original_name TEXT, kind TEXT, storage_key TEXT, row_json TEXT NOT NULL, reason TEXT, deleted_by INTEGER,
    deleted_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  db.exec('CREATE INDEX IF NOT EXISTS document_trash_company ON document_trash(company_id)');
}

/** Met un document (ligne complète de « documents ») à la corbeille. Le fichier chiffré reste en place. */
function trash(q, d, userId = null, reason = null) {
  q.run(`INSERT INTO document_trash (company_id, document_id, employee_id, title, original_name, kind, storage_key, row_json, reason, deleted_by)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, d.company_id, d.id, d.employee_id ?? null, d.title ?? null, d.original_name ?? null, d.kind ?? null,
  d.storage_key ?? null, JSON.stringify(d), reason, userId);
  q.run('DELETE FROM documents WHERE id = ?', d.id);
}

function list(q, companyId) {
  return q.all(`SELECT t.id, t.document_id, t.title, t.original_name, t.kind, t.reason, t.deleted_at, t.employee_id,
      e.first_name, e.last_name, u.email AS deleted_by_email
    FROM document_trash t LEFT JOIN employees e ON e.id = t.employee_id LEFT JOIN users u ON u.id = t.deleted_by
    WHERE t.company_id = ? ORDER BY t.id DESC LIMIT 500`, companyId)
    .map((t) => ({ ...t, employee: t.first_name ? `${t.first_name} ${t.last_name}` : null,
      purge_on: new Date(Date.parse(`${t.deleted_at.replace(' ', 'T')}Z`) + DAYS * 86400000).toISOString().slice(0, 10) }));
}

/** Remet un document à sa place. Renvoie l'identifiant du document remis, ou null si introuvable / fichier absent. */
function restore(q, vaultPath, companyId, trashId) {
  const t = q.get('SELECT * FROM document_trash WHERE id = ? AND company_id = ?', trashId, companyId);
  if (!t) return null;
  if (t.storage_key && !fs.existsSync(vaultPath(t.storage_key))) return null;
  const row = JSON.parse(t.row_json);
  const cols = new Set(q.all('PRAGMA table_info(documents)').map((c) => c.name));
  // La fiche d'origine a disparu (fusion, suppression) : on ne remet pas le document sur une fiche inexistante
  if (row.employee_id && !q.get('SELECT 1 FROM employees WHERE id = ? AND company_id = ?', row.employee_id, companyId)) return null;
  if (q.get('SELECT 1 FROM documents WHERE id = ?', row.id)) delete row.id; // identifiant repris entre-temps : nouveau numéro
  const keys = Object.keys(row).filter((k) => cols.has(k));
  const r = q.run(`INSERT INTO documents (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => row[k]));
  q.run('DELETE FROM document_trash WHERE id = ?', t.id);
  return row.id || Number(r.lastInsertRowid);
}

/** Efface pour de bon ce qui est à la corbeille depuis plus de 30 jours (fichier compris, s'il ne sert plus ailleurs). */
function purge(q, vaultPath, days = DAYS) {
  let n = 0;
  for (const t of q.all(`SELECT id, storage_key FROM document_trash WHERE deleted_at < datetime('now', ?)`, `-${days} days`)) {
    if (t.storage_key && !q.get('SELECT 1 FROM documents WHERE storage_key = ?', t.storage_key)) {
      try { fs.rmSync(vaultPath(t.storage_key), { force: true }); } catch { /* déjà absent */ }
    }
    q.run('DELETE FROM document_trash WHERE id = ?', t.id); n++;
  }
  return n;
}

module.exports = { DAYS, ensure, trash, list, restore, purge };
