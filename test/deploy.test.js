'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { backup, restore } = require('../scripts/backup');

test('sauvegarde chiffrée puis restauration vérifiée', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-bk-'));
  const dbFile = path.join(root, 'zotrh.sqlite'), vault = path.join(root, 'vault'), dir = path.join(root, 'sauvegardes');
  const db = openDb(dbFile);
  db.prepare("INSERT INTO companies (name, siret) VALUES ('Démo sauvegarde', '12345678900011')").run();
  fs.mkdirSync(path.join(vault, '1'), { recursive: true });
  fs.writeFileSync(path.join(vault, '1', 'doc.bin'), 'contenu chiffré');
  process.env.ZOTRH_BACKUP_KEY = 'a'.repeat(64);
  const file = await backup({ db: dbFile, vault, dir });
  const bytes = fs.readFileSync(file);
  assert.ok(!bytes.includes(Buffer.from('Démo sauvegarde')), 'archive chiffrée');
  const r = await restore(file, path.join(root, 'restaure'));
  assert.equal(new DatabaseSync(r.db).prepare('SELECT name FROM companies').get().name, 'Démo sauvegarde');
  assert.equal(fs.readFileSync(path.join(r.vault, '1', 'doc.bin'), 'utf8'), 'contenu chiffré');
  process.env.ZOTRH_BACKUP_KEY = 'b'.repeat(64);
  await assert.rejects(restore(file, path.join(root, 'autre')), /Clé de sauvegarde incorrecte/);
  assert.ok(!fs.existsSync(path.join(root, 'autre', 'zotrh.sqlite')), 'rien d\'extrait sans vérification');
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('production : création d\'espace fermée après le premier compte, santé du service', async (t) => {
  const server = createApp(openDb(':memory:'), { openSignup: false }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await (await fetch(base + '/api/config')).json(), { signup: false });
  const r = await fetch(base + '/api/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ companyName: 'X', firstName: 'A', lastName: 'B', email: 'x@y.re', password: 'Zt-essai-2026!' }) });
  assert.equal(r.status, 403);
  assert.deepEqual(await (await fetch(base + '/healthz')).json(), { ok: true });
});
