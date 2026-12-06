'use strict';
// Changement des clés de chiffrement (ZOTRH_DATA_KEY et ZOTRH_BACKUP_KEY), par exemple après qu'elles ont été
// vues sur une capture d'écran. À lancer par deploy/rotate-keys.sh (service arrêté), jamais à la main en production.
//
// Déroulé, sans jamais afficher une clé :
//  1. sauvegarde chiffrée de sécurité avec l'ANCIENNE clé de sauvegarde ;
//  2. coffre-fort : chaque fichier est déchiffré avec l'ancienne clé et rechiffré avec la nouvelle dans un fichier
//     temporaire « .rotation » (rien n'est remplacé tant que tout n'a pas réussi) ;
//  3. base : toutes les valeurs chiffrées (« v1:… », y compris à l'intérieur de réglages JSON) rechiffrées dans
//     une seule transaction ;
//  4. remplacement des fichiers du coffre-fort, puis des clés dans le fichier de configuration
//     (copie de l'ancien fichier gardée à part, en 600, le temps de vérifier) ;
//  5. sauvegardes existantes rechiffrées avec la nouvelle clé de sauvegarde.
// En cas d'erreur avant l'étape 4, rien n'est modifié : les fichiers temporaires sont effacés et la base annulée.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

// Valeur chiffrée par lib/secret.js : « v1 » : IV de 12 octets (16 caractères) : tag de 16 octets (24 caractères) : données
const TOKEN = /v1:[A-Za-z0-9+/]{16}:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]*={0,2}/g;
const MAGIC = Buffer.from('ZRB1');

function readEnv(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const env = {};
  for (const l of lines) { const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(l); if (m) env[m[1]] = m[2].trim(); }
  return { lines, env };
}
const hexKey = (k, name) => { if (!/^[0-9a-f]{64}$/i.test(k || '')) throw new Error(`${name} absente ou invalide dans le fichier de configuration`); return Buffer.from(k, 'hex'); };

function decStr(blob, key) {
  const [, iv, tag, data] = blob.split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}
function encStr(plain, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}
function decBuf(blob, key) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}
function encBuf(buf, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]);
}
/** Sauvegarde .zrb : MAGIC + IV (12) + données chiffrées + tag (16). */
function reencryptBackup(file, oldK, newK) {
  const b = fs.readFileSync(file);
  if (!b.subarray(0, 4).equals(MAGIC)) throw new Error('format inconnu');
  const d = crypto.createDecipheriv('aes-256-gcm', oldK, b.subarray(4, 16));
  d.setAuthTag(b.subarray(b.length - 16));
  const plain = Buffer.concat([d.update(b.subarray(16, b.length - 16)), d.final()]);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', newK, iv);
  const data = Buffer.concat([c.update(plain), c.final()]);
  const tmp = `${file}.rotation`;
  fs.writeFileSync(tmp, Buffer.concat([MAGIC, iv, data, c.getAuthTag()]), { mode: 0o600 });
  keepOwner(file, tmp);
  fs.renameSync(tmp, file);
}

/** Le nouveau fichier garde le propriétaire de l'ancien (le service tourne sous l'utilisateur zotrh). */
function keepOwner(from, to) {
  try { const st = fs.statSync(from); if (process.getuid && process.getuid() === 0) fs.chownSync(to, st.uid, st.gid); } catch { /* même utilisateur */ }
}
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && !p.endsWith('.rotation')) out.push(p);
  }
  return out;
}

async function rotate({ envFile = '/etc/zotrh/zotrh.env', log = console.log, skipSafetyBackup = false } = {}) {
  const { lines, env } = readEnv(envFile);
  const oldData = hexKey(env.ZOTRH_DATA_KEY, 'ZOTRH_DATA_KEY'), oldBackup = hexKey(env.ZOTRH_BACKUP_KEY, 'ZOTRH_BACKUP_KEY');
  const dbFile = env.ZOTRH_DB, vault = env.ZOTRH_VAULT, backups = env.ZOTRH_BACKUP_DIR;
  if (!dbFile || !fs.existsSync(dbFile)) throw new Error('Base introuvable (ZOTRH_DB)');
  const newDataHex = crypto.randomBytes(32).toString('hex'), newBackupHex = crypto.randomBytes(32).toString('hex');
  const newData = Buffer.from(newDataHex, 'hex'), newBackup = Buffer.from(newBackupHex, 'hex');

  // 1. Sauvegarde de sécurité, avec l'ancienne clé
  if (!skipSafetyBackup && backups) {
    process.env.ZOTRH_BACKUP_KEY = env.ZOTRH_BACKUP_KEY;
    const out = await require('./backup').backup({ db: dbFile, vault, dir: backups, days: 3650 });
    log(`1/5 Sauvegarde de sécurité faite : ${path.basename(out)}`);
  }

  // 2. Coffre-fort : nouveaux fichiers à côté des anciens
  const files = walk(vault);
  const ready = [], skipped = [];
  try {
    for (const f of files) {
      let plain;
      try { plain = decBuf(fs.readFileSync(f), oldData); } catch { skipped.push(path.relative(vault, f)); continue; }
      fs.writeFileSync(`${f}.rotation`, encBuf(plain, newData), { mode: 0o600 });
      keepOwner(f, `${f}.rotation`);
      ready.push(f);
    }
    log(`2/5 Coffre-fort : ${ready.length} fichier(s) prêts${skipped.length ? `, ${skipped.length} non chiffré(s) laissé(s) tels quels` : ''}`);

    // 3. Base : toutes les valeurs chiffrées, dans une transaction
    const db = new DatabaseSync(dbFile);
    let values = 0, failed = 0;
    db.exec('BEGIN');
    try {
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
        const cols = db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => c.name);
        const pk = db.prepare(`PRAGMA table_info("${name}")`).all().filter((c) => c.pk).map((c) => c.name);
        const keyCols = pk.length ? pk : ['rowid'];
        for (const col of cols) {
          const rows = db.prepare(`SELECT ${keyCols.map((k) => `"${k}"`).join(', ')}, "${col}" AS v FROM "${name}" WHERE typeof("${col}") = 'text' AND "${col}" LIKE '%v1:%'`).all();
          for (const r of rows) {
            const next = String(r.v).replace(TOKEN, (tok) => { try { const p = decStr(tok, oldData); values++; return encStr(p, newData); } catch { failed++; return tok; } });
            if (next !== r.v) db.prepare(`UPDATE "${name}" SET "${col}" = ? WHERE ${keyCols.map((k) => `"${k}" = ?`).join(' AND ')}`).run(next, ...keyCols.map((k) => r[k]));
          }
        }
      }
      if (failed) throw new Error(`${failed} valeur(s) chiffrée(s) illisibles avec la clé actuelle : changement annulé`);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); db.close(); throw err; }
    db.close();
    log(`3/5 Base : ${values} valeur(s) chiffrée(s) rechiffrées`);
  } catch (err) {
    for (const f of ready) fs.rmSync(`${f}.rotation`, { force: true });
    throw err;
  }

  // 4. Remplacement des fichiers puis des clés dans la configuration (ancienne configuration gardée à part)
  for (const f of ready) fs.renameSync(`${f}.rotation`, f);
  const saved = `${envFile}.avant-changement-de-cles`;
  fs.copyFileSync(envFile, saved); fs.chmodSync(saved, 0o600);
  const next = lines.map((l) => (l.startsWith('ZOTRH_DATA_KEY=') ? `ZOTRH_DATA_KEY=${newDataHex}` : l.startsWith('ZOTRH_BACKUP_KEY=') ? `ZOTRH_BACKUP_KEY=${newBackupHex}` : l)).join('\n');
  fs.writeFileSync(`${envFile}.rotation`, next, { mode: 0o600 });
  fs.renameSync(`${envFile}.rotation`, envFile);
  log('4/5 Nouvelles clés enregistrées dans le fichier de configuration');

  // 5. Sauvegardes existantes rechiffrées avec la nouvelle clé de sauvegarde
  let ok = 0; const bad = [];
  if (backups && fs.existsSync(backups)) {
    const list = fs.readdirSync(backups).filter((x) => /\.zrb$/.test(x));
    log(`5/5 Rechiffrement des ${list.length} sauvegarde(s) en cours, cela peut prendre plusieurs minutes : ne fermez pas cette fenêtre…`);
    for (const f of list) {
      if (ok && ok % 5 === 0) log(`    ${ok} / ${list.length}…`);
      try { reencryptBackup(path.join(backups, f), oldBackup, newBackup); ok++; } catch (e) { bad.push(`${f} (${e.message})`); }
    }
  }
  log(`5/5 Sauvegardes rechiffrées : ${ok}${bad.length ? ` ; non rechiffrées : ${bad.join(', ')}` : ''}`);
  return { files: ready.length, skipped, backups: ok, saved };
}

module.exports = { rotate };

if (require.main === module) {
  rotate({ envFile: process.argv[2] || '/etc/zotrh/zotrh.env' })
    .then((r) => { console.log(`\nTerminé. Ancienne configuration gardée dans ${r.saved} : supprimez-la quand ZotRH fonctionne.`); })
    .catch((e) => { console.error(`\nÉCHEC : ${e.message}\nRien n'a été modifié dans la base ni dans les clés.`); process.exit(1); });
}
