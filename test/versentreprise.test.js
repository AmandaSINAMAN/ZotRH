'use strict';
process.env.ZOTRH_DATA_KEY = 'd5'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function pdf(lines) {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const p = d.addPage();
  lines.forEach((l, i) => p.drawText(l, { x: 40, y: 780 - i * 16, size: 11, font: f }));
  return Buffer.from(await d.save());
}

test('fausse fiche : document professionnel rangé dans les documents de l\'entreprise, admin seulement ou tous les salariés', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-ent-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08' });
  const bog = (await call('POST', '/api/employees', { first_name: 'Sources', last_name: 'WORD', start_date: '2024-01-08' })).data;
  const coId = db.prepare("SELECT company_id FROM users WHERE email = 'a@d.re'").get().company_id;
  // Documents posés directement sur la fausse fiche (comme un ancien import)
  const put = async (title) => {
    const buf = await pdf([title]);
    const r = await call('POST', `/api/import/fichier?filename=${encodeURIComponent(`${title}.pdf`)}&path=${encodeURIComponent(`x/${title}.pdf`)}&employee_id=${bog.id}`, buf, 'application/octet-stream');
    let d = db.prepare('SELECT id FROM documents WHERE title = ?').get(title);
    if (!d) { // l'import a pu le ranger ailleurs : on le recrée sur la fiche pour le test
      db.prepare('DELETE FROM company_docs WHERE title = ?').run(title);
      const key = `${coId}/t-${title.length}-${Date.now()}.bin`;
      fs.mkdirSync(path.join(vault, String(coId)), { recursive: true });
      const { encryptBuffer } = require('../src/lib/secret');
      fs.writeFileSync(path.join(vault, key), encryptBuffer(buf));
      d = { id: Number(db.prepare("INSERT INTO documents (company_id, employee_id, kind, title, storage_key, size_bytes, sha256, mime) VALUES (?,?,?,?,?,?,?, 'application/pdf')")
        .run(coId, bog.id, 'autre', title, key, buf.length, require('node:crypto').createHash('sha256').update(buf).digest('hex')).lastInsertRowid) };
    }
    assert.ok(r.status < 500);
    return d.id;
  };
  const a = await put('Fiche_de_poste_Assistant_DEMO_v1');
  const b = await put('Charte_IA_DEMO_v7');
  const c = await put('Note_Interne_DEMO_v2');

  assert.equal((await call('POST', `/api/documents/${a}/vers-entreprise`, { visibility: 'x' })).status, 400);
  // Fiche de poste « tous les salariés » : le dossier Fiches de poste est réservé aux responsables, donc sous-dossier visible par tous
  let r = (await call('POST', `/api/documents/${a}/vers-entreprise`, { visibility: 'all' })).data;
  assert.equal(r.folder, "Vie de l'entreprise/Fiches de poste");
  // Charte « tous » : son dossier reconnu est déjà visible par tous
  r = (await call('POST', `/api/documents/${b}/vers-entreprise`, { visibility: 'all' })).data;
  assert.equal(r.folder, "Vie de l'entreprise/Chartes et politiques internes");
  // Note interne « administrateurs seulement »
  r = (await call('POST', `/api/documents/${c}/vers-entreprise`, { visibility: 'admin' })).data;
  assert.equal(r.folder, 'Direction (confidentiel)/Notes de service');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents WHERE id IN (?,?,?)').get(a, b, c).n, 0);

  const list = (await call('GET', '/api/docs-entreprise')).data;
  const vis = (p) => list.folders.find((f) => f.path === p)?.visibility;
  assert.equal(vis("Vie de l'entreprise/Fiches de poste"), 'all');
  assert.equal(vis('Direction (confidentiel)/Notes de service'), 'admin');
  assert.equal(list.docs.filter((d) => /DEMO/.test(d.title)).length, 3);
});
