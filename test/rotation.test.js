'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const ROOT = path.join(__dirname, '..');

// Chaque étape tourne dans un processus séparé, avec la clé de son fichier de configuration (comme le vrai service)
const run = (env, code) => {
  const r = spawnSync(process.execPath, ['-e', code], { cwd: ROOT, env: { ...process.env, ...env, NODE_NO_WARNINGS: '1' }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout);
  return r.stdout.trim();
};

test('changement des clés : base, réglages JSON, coffre-fort et sauvegardes rechiffrés ; ancienne clé inutilisable', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-rot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ZOTRH_DB: path.join(dir, 'z.sqlite'), ZOTRH_VAULT: path.join(dir, 'vault'), ZOTRH_BACKUP_DIR: path.join(dir, 'bk'),
    ZOTRH_DATA_KEY: crypto.randomBytes(32).toString('hex'), ZOTRH_BACKUP_KEY: crypto.randomBytes(32).toString('hex') };
  const envFile = path.join(dir, 'zotrh.env');
  fs.writeFileSync(envFile, `PORT=3000\n# commentaire\n${Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n')}\nBREVO_API_KEY=xkeysib-test\n`);

  // Données de départ (ancienne clé) : IBAN chiffré, clé Brevo dans un réglage JSON, document au coffre-fort
  const ids = JSON.parse(run(env, `
    const { openDb } = require('./src/db'); const { createApp } = require('./src/app'); const { PDFDocument } = require('pdf-lib');
    (async () => {
      const server = createApp(openDb(process.env.ZOTRH_DB), { noTimers: true }).listen(0); const base = 'http://127.0.0.1:' + server.address().port;
      let cookie = ''; const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r.json(); };
      await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
      const e = await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2024-01-08', iban: 'FR7630006000011234567890189' });
      await call('PUT', '/api/mail/settings', { api_key: 'xkeysib-${'a'.repeat(40)}', enabled: true });
      const d = await PDFDocument.create(); d.addPage();
      const up = await call('POST', '/api/documents/upload?employee_id=' + e.id + '&kind=autre&title=Contrat', Buffer.from(await d.save()), 'application/pdf');
      console.log(JSON.stringify({ emp: e.id, doc: up.id || up.ids?.[0] || up.document_id }));
      server.close(); process.exit(0);
    })();`));
  const { backup } = require('../scripts/backup');
  process.env.ZOTRH_BACKUP_KEY = env.ZOTRH_BACKUP_KEY;
  await backup({ db: env.ZOTRH_DB, vault: env.ZOTRH_VAULT, dir: env.ZOTRH_BACKUP_DIR });
  delete process.env.ZOTRH_BACKUP_KEY;
  // (une sauvegarde par minute : on renomme celle-ci pour qu'elle ne soit pas remplacée par la sauvegarde de sécurité)
  for (const f of fs.readdirSync(env.ZOTRH_BACKUP_DIR).filter((x) => x.endsWith('.zrb'))) fs.renameSync(path.join(env.ZOTRH_BACKUP_DIR, f), path.join(env.ZOTRH_BACKUP_DIR, `ancienne-${f}`));

  const { rotate } = require('../scripts/rotate-keys');
  const r = await rotate({ envFile, log: () => {} });
  assert.ok(r.files >= 1); assert.equal(r.backups, 2, 'sauvegarde existante + sauvegarde de sécurité');

  // Nouvelle configuration : clés changées, le reste du fichier intact
  const after = Object.fromEntries(fs.readFileSync(envFile, 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  assert.notEqual(after.ZOTRH_DATA_KEY, env.ZOTRH_DATA_KEY); assert.notEqual(after.ZOTRH_BACKUP_KEY, env.ZOTRH_BACKUP_KEY);
  assert.equal(after.BREVO_API_KEY, 'xkeysib-test'); assert.match(fs.readFileSync(envFile, 'utf8'), /# commentaire/);
  assert.ok(fs.existsSync(`${envFile}.avant-changement-de-cles`));

  // Tout se relit avec la nouvelle clé
  const check = `
    const { DatabaseSync } = require('node:sqlite'); const fs = require('node:fs'); const path = require('node:path'); const S = require('./src/lib/secret');
    const db = new DatabaseSync(process.env.ZOTRH_DB);
    const iban = S.decrypt(db.prepare('SELECT iban_enc FROM employees WHERE id = ?').get(${ids.emp}).iban_enc);
    const mail = JSON.parse(db.prepare('SELECT mail_cfg FROM companies LIMIT 1').get().mail_cfg); const key = S.decrypt(mail.key_enc);
    const d = db.prepare('SELECT storage_key, sha256 FROM documents LIMIT 1').get();
    const bytes = S.decryptBuffer(fs.readFileSync(path.join(process.env.ZOTRH_VAULT, d.storage_key)));
    console.log(JSON.stringify({ iban, key, doc_ok: S.sha256(bytes) === d.sha256 }));`;
  const ok = JSON.parse(run({ ...env, ZOTRH_DATA_KEY: after.ZOTRH_DATA_KEY }, check));
  assert.equal(ok.iban, 'FR7630006000011234567890189'); assert.equal(ok.key, `xkeysib-${'a'.repeat(40)}`); assert.equal(ok.doc_ok, true);
  assert.throws(() => run(env, check), 'l\'ancienne clé ne déchiffre plus rien');

  // Sauvegardes : restaurables avec la nouvelle clé de sauvegarde seulement
  const bks = fs.readdirSync(env.ZOTRH_BACKUP_DIR).filter((f) => f.endsWith('.zrb'));
  const restoreCode = (f) => `require('./scripts/backup').restore(${JSON.stringify(path.join(env.ZOTRH_BACKUP_DIR, f))}, ${JSON.stringify(path.join(dir, 'restaure-' + f))}).then(() => console.log('ok'))`;
  for (const f of bks) assert.equal(run({ ZOTRH_BACKUP_KEY: after.ZOTRH_BACKUP_KEY }, restoreCode(f)), 'ok');
  assert.throws(() => run({ ZOTRH_BACKUP_KEY: env.ZOTRH_BACKUP_KEY }, restoreCode(bks[0])));
});
