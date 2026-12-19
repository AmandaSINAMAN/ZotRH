'use strict';
process.env.ZOTRH_DATA_KEY = 'e7'.repeat(32);
const os = require('os'), fs = require('fs'), path = require('path');
process.env.ZOTRH_VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'zr-drive-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const PDF = (t) => Buffer.from(`%PDF-1.4\n% ${t}\n%%EOF`);
const J = (status, body) => ({ ok: status < 400, status, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
const BIN = (buf) => ({ ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) });

/** Faux Google Drive + faux OneDrive en mémoire. */
function fakeClouds() {
  const g = new Map(); const ms = new Map(); let n = 0; const calls = [];
  const f = async (url, o = {}) => {
    const u = new URL(url); const m = o.method || 'GET'; calls.push(`${m} ${u.host}${u.pathname}`);
    if (u.pathname.endsWith('/token')) {
      const p = new URLSearchParams(o.body);
      if (p.get('grant_type') === 'authorization_code' && p.get('code') !== 'bon-code') return J(400, { error: 'invalid_grant' });
      return J(200, { access_token: `acc${++n}`, refresh_token: 'jeton-rafraichi-xyz', expires_in: 3600 });
    }
    if (u.pathname === '/revoke') return J(200, {});
    if (u.host === 'www.googleapis.com') {
      assert.match(o.headers.Authorization, /^Bearer acc/);
      let mm;
      if (u.pathname === '/drive/v3/files' && m === 'POST') { const b = JSON.parse(o.body); const id = `G${++n}`; g.set(id, { ...b, id, folder: true }); return J(200, { id }); }
      if (u.pathname === '/upload/drive/v3/files') {
        const raw = o.body.toString('latin1'); const meta = JSON.parse(raw.match(/\r\n\r\n(\{.*?\})\r\n/)[1]);
        if (!g.has(meta.parents[0])) return J(404, {});
        const id = `G${++n}`; g.set(id, { ...meta, id, data: raw.slice(raw.indexOf('%PDF')) }); return J(200, { id });
      }
      const mimeOf = (x) => x.mimeType || (x.folder ? 'application/vnd.google-apps.folder' : 'application/pdf');
      if (u.pathname === '/drive/v3/files' && m === 'GET') {
        const parent = /^'(.+)' in parents/.exec(u.searchParams.get('q'))[1];
        return J(200, { files: [...g.values()].filter((x) => (x.parents || ['root'])[0] === parent).map((x) => ({ id: x.id, name: x.name, mimeType: mimeOf(x), size: x.data ? String(x.data.length) : undefined })) });
      }
      if ((mm = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)\/export$/))) return BIN(Buffer.from(`PK\x03\x04 export ${g.get(mm[1]).name}`, 'latin1'));
      if ((mm = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/))) {
        const x = g.get(mm[1]); if (!x) return J(404, {});
        if (u.searchParams.get('alt') === 'media') return BIN(Buffer.from(x.data, 'latin1'));
        return J(200, { id: x.id, name: x.name, mimeType: mimeOf(x), size: String((x.data || '').length) });
      }
    }
    if (u.host === 'graph.microsoft.com') {
      const p = decodeURIComponent(u.pathname.replace('/v1.0/me/drive', ''));
      let mm;
      if ((mm = p.match(/^\/special\/approot:\/(.+):\/content$/))) { const id = `M${++n}`; ms.set(id, { id, path: mm[1], data: o.body }); return J(201, { id }); }
      if (p === `/special/approot:/À importer:/children`) return J(200, { value: [...ms.values()].filter((x) => x.path.startsWith('À importer/')).map((x) => ({ id: x.id, name: x.path.split('/').pop(), size: x.data.length, file: {} })) });
      if ((mm = p.match(/^\/items\/([^/]+)\/content$/))) return BIN(ms.get(mm[1]).data);
      if ((mm = p.match(/^\/items\/([^/]+)$/))) { const x = ms.get(mm[1]); return x ? J(200, { name: x.path.split('/').pop(), size: x.data.length }) : J(404, {}); }
    }
    throw new Error(`appel inattendu ${m} ${url}`);
  };
  return { f, g, ms, calls };
}

async function setup(t, C) {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, fetchImpl: C.f }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, raw) => { const r = await fetch(base + u, { method: m, redirect: 'manual', headers: { 'Content-Type': raw ? 'application/pdf' : 'application/json', Cookie: cookie }, body: raw || (b === undefined ? undefined : JSON.stringify(b)) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, headers: r.headers, data: await r.json().catch(() => null) }; }; };
  const admin = client(), anon = client(), lina = client();
  await admin('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2026-01-05', contract_type: 'CDI' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await lina('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });
  return { db, admin, anon, lina, L };
}
const connect = async (admin, anon, body) => {
  const { url } = (await admin('POST', '/api/drive/connect', body)).data;
  const state = new URL(url).searchParams.get('state');
  return { url, cb: await anon('GET', `/api/drive/callback?state=${state}&code=bon-code`) };
};

test('Google Drive : consentement, copie par types, import, déconnexion', async (t) => {
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'id-test', GOOGLE_CLIENT_SECRET: 'secret-test', GOOGLE_API_KEY: 'cle-test', GOOGLE_APP_ID: '123' });
  t.after(() => { for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_API_KEY', 'GOOGLE_APP_ID']) delete process.env[k]; });
  const C = fakeClouds();
  const { db, admin, anon, lina, L } = await setup(t, C);
  assert.equal((await lina('GET', '/api/drive')).status, 403);
  // Document existant avant la connexion
  await admin('POST', `/api/documents/upload?employee_id=${L.id}&kind=contrat&title=Contrat%20CDI`, null, PDF('contrat'));
  let st = (await admin('GET', '/api/drive')).data;
  assert.deepEqual([st.providers.google.configured, st.providers.onedrive.configured, st.link], [true, false, null]);
  assert.equal((await admin('POST', '/api/drive/connect', { provider: 'onedrive', consent: true })).status, 400, 'OneDrive non activé sur le serveur');
  assert.equal((await admin('POST', '/api/drive/connect', { provider: 'google' })).status, 400, 'consentement obligatoire');
  const { url, cb } = await connect(admin, anon, { provider: 'google', consent: true });
  assert.equal(new URL(url).searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  assert.equal(cb.headers.get('location'), '/#/parametres');
  st = (await admin('GET', '/api/drive')).data;
  assert.equal(st.link.provider, 'google');
  assert.equal(st.link.kinds.length, Object.keys(st.kinds).length, 'tous les types par défaut');
  assert.equal(st.link.pending, 1);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM drive_links').all()).includes('jeton-rafraichi-xyz'), 'jetons chiffrés');

  // Copie : dossier ZotRH / salarié / type
  let s = (await admin('POST', '/api/drive/sync')).data;
  assert.deepEqual(s, { copied: 1, remaining: 0 });
  const file = [...C.g.values()].find((x) => !x.folder);
  assert.equal(file.name, 'Contrat CDI 2026-12.pdf'.replace('2026-12', new Date().toISOString().slice(0, 7)));
  const names = (id) => { const out = []; let x = C.g.get(id); while (x) { out.unshift(x.name); x = x.parents ? C.g.get(x.parents[0]) : null; } return out; };
  assert.deepEqual(names(file.id).slice(0, 3), ['ZotRH', 'TESTA Lina', 'Contrat de travail']);
  // Rien de nouveau : rien n'est recopié
  assert.equal((await admin('POST', '/api/drive/sync')).data.copied, 0);

  // Types choisis : les bulletins ne partent plus
  await admin('PUT', '/api/drive/options', { kinds: ['contrat', 'attestation'] });
  await admin('POST', `/api/documents/upload?employee_id=${L.id}&kind=bulletin&title=Bulletin`, null, PDF('bulletin'));
  await admin('POST', `/api/documents/upload?employee_id=${L.id}&kind=attestation&title=Attestation`, null, PDF('attestation'));
  s = (await admin('POST', '/api/drive/sync')).data;
  assert.equal(s.copied, 1);
  assert.ok(![...C.g.values()].some((x) => /Bulletin/.test(x.name || '')));
  // Dossier supprimé dans le Drive : recréé
  C.g.delete([...C.g.values()].find((x) => x.name === 'TESTA Lina').id);
  db.prepare("DELETE FROM drive_folders WHERE path LIKE '%Attestation%'").run();
  await admin('POST', `/api/documents/upload?employee_id=${L.id}&kind=attestation&title=Attestation 2`, null, PDF('attestation 2'));
  assert.equal((await admin('POST', '/api/drive/sync')).data.copied, 1);

  // Import (sélecteur Google) : le fichier choisi entre dans le coffre-fort, sans être recopié
  const pk = (await admin('GET', '/api/drive/picker')).data;
  assert.deepEqual([pk.api_key, pk.app_id], ['cle-test', '123']);
  C.g.set('Gperso1', { id: 'Gperso1', name: 'Diplôme.pdf', data: PDF('diplome').toString('latin1') });
  C.g.set('Gimg', { id: 'Gimg', name: 'photo.jpg', data: '\xff\xd8\xffJPEG' });
  assert.equal((await admin('POST', '/api/drive/import', { file_ids: ['Gimg'], employee_id: L.id, kind: 'diplome' })).status, 400, 'PDF seulement');
  const im = await admin('POST', '/api/drive/import', { file_ids: ['Gperso1'], employee_id: L.id, kind: 'diplome' });
  assert.equal(im.status, 201);
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(im.data.imported[0].document_id);
  assert.deepEqual([doc.kind, doc.title, doc.employee_id], ['diplome', 'Diplôme', L.id]);
  await admin('PUT', '/api/drive/options', { kinds: ['diplome'] });
  assert.equal((await admin('POST', '/api/drive/sync')).data.copied, 0, 'un document venu du Drive n\'y est pas recopié');
  assert.equal((await lina('POST', '/api/drive/import', { file_ids: ['Gperso1'], employee_id: L.id })).status, 403);

  // Déconnexion : jeton révoqué, liens effacés, documents ZotRH intacts
  const before = db.prepare('SELECT COUNT(*) AS n FROM documents').get().n;
  await admin('DELETE', '/api/drive');
  assert.ok(C.calls.includes('POST oauth2.googleapis.com/revoke'));
  assert.equal((await admin('GET', '/api/drive')).data.link, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM drive_files').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents').get().n, before);
});

test('OneDrive : copie dans le dossier de l\'application, import depuis « À importer », nouveaux documents seulement', async (t) => {
  Object.assign(process.env, { MS_CLIENT_ID: 'ms-id', MS_CLIENT_SECRET: 'ms-secret' });
  t.after(() => { delete process.env.MS_CLIENT_ID; delete process.env.MS_CLIENT_SECRET; });
  const C = fakeClouds();
  const { admin, anon, L } = await setup(t, C);
  await admin('POST', `/api/documents/upload?employee_id=${L.id}&kind=contrat&title=Ancien`, null, PDF('ancien'));
  await new Promise((r) => setTimeout(r, 1100));
  const { url } = await connect(admin, anon, { provider: 'onedrive', consent: true, copy_existing: false });
  assert.equal(new URL(url).searchParams.get('scope'), 'offline_access Files.ReadWrite.AppFolder');
  assert.equal((await admin('GET', '/api/drive')).data.link.pending, 0, 'anciens documents non copiés (choix)');
  await admin('POST', `/api/documents/upload?employee_id=${L.id}&kind=contrat&title=Nouveau`, null, PDF('nouveau'));
  assert.equal((await admin('POST', '/api/drive/sync')).data.copied, 1);
  const up = [...C.ms.values()][0];
  assert.match(up.path, /^TESTA Lina\/Contrat de travail\/Nouveau \d{4}-\d{2}\.pdf$/);
  // Fichier déposé par le client dans Applications/ZotRH/À importer
  C.ms.set('M0ABCDEF', { id: 'M0ABCDEF', path: 'À importer/Mutuelle dispense.pdf', data: PDF('dispense') });
  let list = (await admin('GET', '/api/drive/importables')).data;
  assert.deepEqual(list.items.map((x) => x.name), ['Mutuelle dispense.pdf']);
  assert.equal((await admin('POST', '/api/drive/import', { file_ids: ['M0ABCDEF'], employee_id: L.id, kind: 'mutuelle' })).status, 201);
  list = (await admin('GET', '/api/drive/importables')).data;
  assert.equal(list.items.length, 0, 'déjà importé : n\'apparaît plus');
  assert.equal((await admin('GET', '/api/drive/picker')).status, 400);
});

test('Google Drive : reprise d\'un dossier entier (lecture seule demandée à part, sous-dossiers, fichiers Google convertis)', async (t) => {
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'id-test', GOOGLE_CLIENT_SECRET: 'secret-test' });
  t.after(() => { delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; });
  const C = fakeClouds();
  const { db, admin, anon, lina, L } = await setup(t, C);
  // Connexion simple (Paramètres) : pas de lecture du Drive
  await connect(admin, anon, { provider: 'google', consent: true, kinds: ['contrat'] });
  assert.equal((await admin('GET', '/api/drive/dossiers')).status, 400, 'lecture non autorisée');
  await admin('POST', `/api/documents/upload?employee_id=${L.id}&kind=contrat&title=Contrat`, null, PDF('contrat'));
  assert.equal((await admin('POST', '/api/drive/sync')).data.copied, 1);
  // Autorisation de lecture demandée depuis l'import : retour sur la page d'import, copies et réglages gardés
  const { url, cb } = await connect(admin, anon, { provider: 'google', consent: true, read_all: true, back: '#/suivi' });
  assert.equal(new URL(url).searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly');
  assert.equal(cb.headers.get('location'), '/#/suivi');
  const st = (await admin('GET', '/api/drive')).data.link;
  assert.deepEqual([st.read_all, st.kinds, st.copied], [true, ['contrat'], 1]);
  assert.equal((await admin('POST', '/api/drive/connect', { provider: 'google', consent: true, back: 'https://ailleurs.example' })).status, 200, 'adresse de retour externe ignorée');

  // Arborescence du Drive
  const put = (id, name, parent, extra = {}) => C.g.set(id, { id, name, parents: [parent], ...extra });
  put('Frh', 'DOSSIERS RH', 'root', { folder: true });
  put('Flina', 'TESTA Lina', 'Frh', { folder: true });
  put('Fct', 'Contrats', 'Flina', { folder: true });
  put('Fpdf', 'Contrat CDI signé.pdf', 'Fct', { data: PDF('cdi lina').toString('latin1') });
  put('Fdoc', 'Entretien annuel', 'Flina', { mimeType: 'application/vnd.google-apps.document' });
  put('Fform', 'Questionnaire', 'Flina', { mimeType: 'application/vnd.google-apps.form' });
  put('Fautre', 'Autre dossier', 'root', { folder: true });
  const dir = (await admin('GET', '/api/drive/dossiers')).data;
  assert.deepEqual(dir.folders.map((x) => x.name).sort(), ['Autre dossier', 'DOSSIERS RH', 'ZotRH']);
  assert.deepEqual((await admin('GET', '/api/drive/dossiers?parent=Frh')).data.folders, [{ id: 'Flina', name: 'TESTA Lina' }]);
  const tree = (await admin('GET', '/api/drive/arbre?folder=Frh&name=DOSSIERS%20RH')).data;
  assert.deepEqual(tree.files.map((x) => x.path).sort(), ['DOSSIERS RH/TESTA Lina/Contrats/Contrat CDI signé.pdf', 'DOSSIERS RH/TESTA Lina/Entretien annuel.docx']);
  assert.deepEqual(tree.skipped.map((x) => x.path), ['DOSSIERS RH/TESTA Lina/Questionnaire']);
  assert.equal((await lina('GET', '/api/drive/arbre?folder=Frh')).status, 403);
  assert.equal((await admin('GET', '/api/drive/arbre?folder=..%2F..')).status, 400);

  // Contenu d'un fichier, puis import comme un dossier glissé : salarié reconnu par le dossier
  const dl = await admin('GET', '/api/drive/fichier/Fdoc');
  assert.deepEqual([dl.status, dl.headers.get('content-type')], [200, 'application/octet-stream']);
  assert.equal((await admin('GET', '/api/drive/fichier/Inconnu')).status, 400);
  const pdfFile = tree.files.find((x) => /pdf$/.test(x.name));
  const imp = await admin('POST', `/api/import/fichier?filename=${encodeURIComponent(pdfFile.name)}&path=${encodeURIComponent(pdfFile.path)}&batch=t1`, null, PDF('cdi lina'));
  assert.equal(imp.data.stored, true);
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(imp.data.document_id);
  assert.equal(d.employee_id, L.id);
});
