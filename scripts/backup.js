'use strict';
// Sauvegarde chiffrée de ZotRH : copie cohérente de la base (sans arrêter le service) + coffre-fort,
// archivées puis chiffrées (AES-256-GCM) avec ZOTRH_BACKUP_KEY, distincte de la clé des données.
// Usage : node scripts/backup.js            (variables lues dans l'environnement, voir deploy/zotrh.env.exemple)
// Garde les ZOTRH_BACKUP_DAYS derniers jours (30 par défaut).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const MAGIC = Buffer.from('ZRB1');

function key() {
  const k = process.env.ZOTRH_BACKUP_KEY || '';
  if (!/^[0-9a-f]{64}$/i.test(k)) throw new Error('ZOTRH_BACKUP_KEY manquante (64 caractères hexadécimaux)');
  return Buffer.from(k, 'hex');
}

function listBackups(dir) {
  return fs.readdirSync(dir).filter((f) => /^zotrh-.*\.zrb$/.test(f))
    .map((f) => { const st = fs.statSync(path.join(dir, f)); return { f, size: st.size, mtime: st.mtimeMs }; })
    .sort((a, b) => a.mtime - b.mtime);
}

/** Fait de la place avant la sauvegarde : supprime les sauvegardes trop vieilles, puis, si le disque est trop plein
 *  pour la nouvelle, les plus anciennes (on en garde toujours au moins 2). Sinon un disque plein bloquerait tout. */
function makeRoom(dir, days, db) {
  const limit = Date.now() - days * 86400000;
  let list = listBackups(dir);
  for (const b of list) if (b.mtime < limit && list.length > 2) { fs.rmSync(path.join(dir, b.f)); list = list.filter((x) => x !== b); }
  if (typeof fs.statfsSync !== 'function') return;
  const need = () => Math.max(list.length ? list[list.length - 1].size : 0, 0) * 1.3 + (fs.existsSync(db) ? fs.statSync(db).size * 2 : 0) + 200 * 1024 * 1024;
  const free = () => { const s = fs.statfsSync(dir); return s.bavail * s.bsize; };
  while (free() < need() && list.length > 2) {
    const old = list.shift();
    fs.rmSync(path.join(dir, old.f));
    console.log(`Place libérée : ancienne sauvegarde ${old.f} supprimée`);
  }
  if (free() < need()) throw new Error(`Disque presque plein : ${Math.round(free() / 1048576)} Mo libres, il en faut environ ${Math.round(need() / 1048576)}`);
}

async function backup({ db = process.env.ZOTRH_DB, vault = process.env.ZOTRH_VAULT, dir = process.env.ZOTRH_BACKUP_DIR, days = Number(process.env.ZOTRH_BACKUP_DAYS || 30) } = {}) {
  if (!db || !vault || !dir) throw new Error('ZOTRH_DB, ZOTRH_VAULT et ZOTRH_BACKUP_DIR sont obligatoires');
  const k = key();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  makeRoom(dir, days, db);
  // Préparation dans le dossier des sauvegardes (même disque, seul dossier modifiable par le service durci)
  const stage = fs.mkdtempSync(path.join(dir, '.preparation-'));
  try {
    // Copie cohérente de la base, même pendant l'utilisation
    const src = new DatabaseSync(db);
    src.exec(`VACUUM INTO '${path.join(stage, 'zotrh.sqlite').replace(/'/g, "''")}'`);
    src.close();
    fs.mkdirSync(vault, { recursive: true });
    fs.symlinkSync(path.resolve(vault), path.join(stage, 'vault'));
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
    const out = path.join(dir, `zotrh-${stamp}.zrb`);
    const tmp = `${out}.partiel`;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', k, iv);
    const file = fs.createWriteStream(tmp, { mode: 0o600 });
    file.write(Buffer.concat([MAGIC, iv]));
    await new Promise((resolve, reject) => {
      const tar = spawn('tar', ['-czhf', '-', '-C', stage, 'zotrh.sqlite', 'vault'], { stdio: ['ignore', 'pipe', 'inherit'] });
      tar.on('error', reject);
      tar.stdout.pipe(cipher).pipe(file, { end: false });
      cipher.on('end', () => { file.end(cipher.getAuthTag()); });
      file.on('finish', resolve).on('error', reject);
      tar.on('close', (code) => { if (code !== 0) reject(new Error(`tar a échoué (code ${code})`)); });
    });
    fs.renameSync(tmp, out);
    // Rotation
    const limit = Date.now() - days * 86400000;
    for (const f of fs.readdirSync(dir)) {
      if (/^zotrh-.*\.zrb$/.test(f) && fs.statSync(path.join(dir, f)).mtimeMs < limit) fs.rmSync(path.join(dir, f));
    }
    return out;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

/** Déchiffre une sauvegarde et extrait zotrh.sqlite et vault/ dans `target` (qui doit être vide ou absent). */
async function restore(file, target) {
  const k = key();
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(16), tag = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  fs.readSync(fd, tag, 0, 16, size - 16);
  fs.closeSync(fd);
  if (!head.subarray(0, 4).equals(MAGIC)) throw new Error("Ce fichier n'est pas une sauvegarde ZotRH");
  if (fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`Le dossier ${target} n'est pas vide`);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  const decipher = crypto.createDecipheriv('aes-256-gcm', k, head.subarray(4, 16));
  decipher.setAuthTag(tag);
  // On déchiffre d'abord dans un fichier temporaire : l'archive n'est extraite que si son intégrité est vérifiée.
  const plain = path.join(target, '.archive.tar.gz');
  await new Promise((resolve, reject) => {
    fs.createReadStream(file, { start: 16, end: size - 17 }).pipe(decipher).on('error', () => reject(new Error('Clé de sauvegarde incorrecte ou fichier abîmé')))
      .pipe(fs.createWriteStream(plain, { mode: 0o600 })).on('finish', resolve).on('error', reject);
  });
  await new Promise((resolve, reject) => {
    const tar = spawn('tar', ['-xzf', plain, '-C', target], { stdio: 'inherit' });
    tar.on('error', reject).on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar a échoué (code ${code})`))));
  });
  fs.rmSync(plain);
  return { db: path.join(target, 'zotrh.sqlite'), vault: path.join(target, 'vault') };
}

if (require.main === module) {
  backup().then((f) => console.log(`Sauvegarde créée : ${f}`)).catch((e) => { console.error(`Échec de la sauvegarde : ${e.message}`); process.exit(1); });
}

module.exports = { backup, restore };
