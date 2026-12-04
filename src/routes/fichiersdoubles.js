'use strict';
// Fichiers en double : copies identiques (même contenu) dans le coffre-fort d'un salarié, le même fichier chez deux
// salariés (souvent un document glissé dans le mauvais dossier), copies dans les documents de l'entreprise, bulletins
// du même mois, et noms très proches (« Contrat (1) », « copie de… ») qui sont peut-être deux versions.
// Seules les copies au contenu strictement identique peuvent être retirées en un clic ; un document signé n'est jamais retiré.

const crypto = require('node:crypto');
const fs = require('node:fs');

const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const baseName = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\.[a-z0-9]{2,5}$/, '').replace(/\(\d+\)|\bcopie( de)?\b|\bcopy( of)?\b|\bv\d+(\.\d+)*\b|\bversion \d+\b|\bfinal(e)?\b|\bdef(initif|initive)?\b/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ').trim();

function register(app, ctx) {
  const { q, auth, role, audit, vaultPath, decryptBuffer } = ctx;

  /** Empreinte des documents anciens qui n'en ont pas (calculée une fois, sur le fichier déchiffré). */
  function fillHashes(companyId) {
    for (const d of q.all('SELECT id, storage_key FROM documents WHERE company_id = ? AND (sha256 IS NULL OR sha256 = \'\') LIMIT 3000', companyId)) {
      try { q.run('UPDATE documents SET sha256 = ? WHERE id = ?', crypto.createHash('sha256').update(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)))).digest('hex'), d.id); } catch { /* fichier absent */ }
    }
  }

  function scan(companyId) {
    fillHashes(companyId);
    const docs = q.all(`SELECT d.id, d.employee_id, d.kind, d.title, d.period, d.folder, d.sha256, d.size_bytes, d.uploaded_at, d.action, d.action_done_at,
        e.first_name, e.last_name FROM documents d JOIN employees e ON e.id = d.employee_id WHERE d.company_id = ? ORDER BY d.uploaded_at, d.id`, companyId);
    const who = (d) => `${d.first_name} ${String(d.last_name || '').toUpperCase()}`;
    const brief = (d) => ({ id: d.id, title: d.title, employee: who(d), employee_id: d.employee_id, folder: d.folder, uploaded_at: d.uploaded_at, signed: Boolean(d.action === 'sign' && d.action_done_at), size: d.size_bytes });
    const by = (list, k) => { const m = new Map(); for (const x of list) { const v = k(x); if (!v) continue; if (!m.has(v)) m.set(v, []); m.get(v).push(x); } return [...m.values()].filter((g) => g.length > 1); };
    // Le document à garder : signé d'abord, puis avec une action demandée, puis le plus ancien
    const keepFirst = (g) => [...g].sort((a, b) => (Number(Boolean(b.action_done_at)) - Number(Boolean(a.action_done_at))) || (Number(Boolean(b.action)) - Number(Boolean(a.action))) || (a.id - b.id));

    // 1. Copies identiques chez le même salarié
    const same = by(docs, (d) => d.sha256 && `${d.employee_id}|${d.sha256}`).map((g) => { const s = keepFirst(g); return { keep: brief(s[0]), copies: s.slice(1).map(brief) }; });
    // 2. Même fichier chez plusieurs salariés (hors envoi groupé : même fichier déposé à tous, au même moment)
    const groupSent = new Set(by(docs, (d) => d.sha256 && `${d.sha256}|${String(d.uploaded_at).slice(0, 16)}`).filter((g) => new Set(g.map((x) => x.employee_id)).size >= 3).flat().map((d) => d.id));
    const across = by(docs.filter((d) => !groupSent.has(d.id)), (d) => d.sha256).filter((g) => new Set(g.map((x) => x.employee_id)).size > 1 && new Set(g.map((x) => x.employee_id)).size <= 3)
      .map((g) => ({ title: g[0].title, files: g.map(brief) }));
    // 3. Bulletins du même mois en plusieurs exemplaires (contenus différents : à vérifier)
    const pay = by(docs.filter((d) => d.kind === 'bulletin' && d.period), (d) => `${d.employee_id}|${d.period}`)
      .filter((g) => new Set(g.map((x) => x.sha256)).size > 1)
      .map((g) => ({ employee: who(g[0]), period: g[0].period, label: `${MOIS[Number(g[0].period.slice(5)) - 1]} ${g[0].period.slice(0, 4)}`, files: g.map(brief) }));
    // 4. Noms très proches chez le même salarié, contenus différents (versions possibles)
    const near = by(docs.filter((d) => d.kind !== 'bulletin'), (d) => baseName(d.title).length >= 4 && `${d.employee_id}|${baseName(d.title)}`)
      .filter((g) => new Set(g.map((x) => x.sha256)).size > 1).map((g) => ({ employee: who(g[0]), files: g.map(brief) }));
    // 5. Documents de l'entreprise : copies identiques
    let company = [];
    try {
      const cd = q.all('SELECT id, folder, title, sha256, size_bytes, uploaded_at FROM company_docs WHERE company_id = ? ORDER BY id', companyId);
      company = by(cd, (d) => d.sha256).map((g) => ({ keep: { id: g[0].id, title: g[0].title, folder: g[0].folder }, copies: g.slice(1).map((d) => ({ id: d.id, title: d.title, folder: d.folder, uploaded_at: d.uploaded_at })) }));
    } catch { /* module absent */ }
    const removable = same.reduce((n, g) => n + g.copies.filter((c) => !c.signed).length, 0) + company.reduce((n, g) => n + g.copies.length, 0);
    const bytes = same.reduce((n, g) => n + g.copies.filter((c) => !c.signed).reduce((s, c) => s + (c.size || 0), 0), 0);
    return { checked: docs.length, same, across, payslips: pay, near, company, removable, bytes };
  }

  app.get('/api/documents/doublons', auth, role('admin'), (req, res) => res.json(scan(req.user.company_id)));

  /** Retire les copies strictement identiques (même salarié, ou documents de l'entreprise). L'original est gardé. */
  app.post('/api/documents/doublons/nettoyer', auth, role('admin'), (req, res) => {
    const r = scan(req.user.company_id);
    let removed = 0;
    for (const g of r.same) {
      for (const c of g.copies.filter((x) => !x.signed)) {
        const d = q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', c.id, req.user.company_id);
        if (!d || (d.action === 'sign' && d.action_done_at)) continue;
        // Une copie qui attend une action du salarié : l'action passe sur l'exemplaire gardé s'il n'en a pas
        if (d.action && !d.action_done_at) q.run('UPDATE documents SET action = COALESCE(action, ?) WHERE id = ?', d.action, g.keep.id);
        fs.rmSync(vaultPath(d.storage_key), { force: true });
        q.run('DELETE FROM documents WHERE id = ?', d.id); removed++;
      }
    }
    for (const g of r.company) {
      for (const c of g.copies) {
        const d = q.get('SELECT * FROM company_docs WHERE id = ? AND company_id = ?', c.id, req.user.company_id);
        if (!d) continue;
        fs.rmSync(vaultPath(d.storage_key), { force: true });
        q.run('DELETE FROM company_docs WHERE id = ?', d.id); removed++;
      }
    }
    audit(req, 'documents.doublons_nettoyes', { removed });
    res.json({ removed });
  });

  return { scan };
}

module.exports = { register, baseName };
