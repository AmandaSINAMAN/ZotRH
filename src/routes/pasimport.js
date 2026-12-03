'use strict';
// Taux de prélèvement à la source (PAS) transmis par l'administration fiscale après chaque DSN : le « compte rendu
// métier » (CRM) nominatif, téléchargé sur net-entreprises. ZotRH le lit, rapproche chaque salarié (par son n° de
// sécurité sociale, sinon nom et prénom), montre l'ancien et le nouveau taux, puis met à jour les fiches.
// Le fichier n'est pas conservé ; aucun n° de sécurité sociale n'est renvoyé au navigateur.

const express = require('express');
const ExcelJS = require('exceljs');
const { decrypt } = require('../lib/secret');
const { parseLines, findPerson } = require('../lib/dsngen');

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const nirKey = (s) => String(s || '').replace(/\s/g, '').toUpperCase().slice(0, 13); // sans la clé
const rate = (v) => { const n = Number(String(v ?? '').replace(',', '.').replace('%', '').trim()); return Number.isFinite(n) && n >= 0 && n <= 60 ? Math.round(n * 100) / 100 : null; };

/** Format normé (lignes « Sxx.Gxx.xx.xxx,'valeur' », comme une DSN) : un bloc par individu. */
function fromNormed(text) {
  const lines = parseLines(text);
  if (!lines.length) return null;
  const out = [];
  let cur = null;
  for (const [k, v] of lines) {
    if (k.endsWith('G00.30.001')) { cur = { nir: v }; out.push(cur); continue; }
    if (!cur) continue;
    if (k.endsWith('G00.30.002')) cur.last_name = v;
    else if (k.endsWith('G00.30.004')) cur.first_name = v;
    else if (k.endsWith('G00.30.019')) cur.matricule = v;
    // Taux : rubrique « taux de prélèvement » du versement (S21.G00.50.006) ou rubrique de taux du retour fiscal
    // (un code ou un numéro n'a pas de décimales : seule une valeur « 7.50 » est prise pour un taux hors S21.G00.50.006)
    else if (cur.rate == null && (k === 'S21.G00.50.006' ? /^\d{1,2}([.,]\d{1,2})?$/.test(v) : /G00\.(5\d|8\d|9\d)\.\d{3}$/.test(k) && /^\d{1,2}[.,]\d{2}$/.test(v)) && rate(v) != null) cur.rate = rate(v);
  }
  return out.filter((p) => p.rate != null);
}

/** XML : balises contenant « nir », « nom », « prenom » et « taux ». */
function fromXml(text) {
  if (!/^\s*</.test(text)) return null;
  const out = [];
  const blocks = text.split(/<(?:individu|salarie|personne|beneficiaire)[\s>]/i).slice(1);
  for (const b of blocks) {
    const tag = (re) => (new RegExp(`<[^>]*${re}[^>]*>([^<]+)<`, 'i').exec(b) || [])[1];
    const p = { nir: tag('nir'), last_name: tag('nom(?!_?usage)'), first_name: tag('prenom'), rate: rate(tag('taux')) };
    if (p.rate != null) out.push(p);
  }
  return out;
}

/** Tableau (Excel ou CSV) : colonnes NIR / Nom / Prénom / Taux. */
async function fromTable(buf) {
  let rows;
  if (buf.subarray(0, 2).toString() === 'PK') {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
    rows = []; wb.worksheets[0].eachRow((r) => rows.push(r.values.slice(1).map((c) => String(c?.result ?? c?.text ?? c ?? '').trim())));
  } else {
    const text = buf.toString('utf8').replace(/^﻿/, '');
    const sep = (text.split('\n')[0].match(/;/g) || []).length >= (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
    rows = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split(sep).map((c) => c.replace(/^"|"$/g, '').trim()));
  }
  const hi = rows.findIndex((r) => r.some((c) => /taux/i.test(c)));
  if (hi < 0) return null;
  const h = rows[hi].map(norm);
  const col = (...n) => h.findIndex((x) => n.some((y) => x.includes(y)));
  const cNir = col('nir', 'securite sociale', 'numero ss'), cNom = h.findIndex((x) => x === 'nom' || x.startsWith('nom de famille') || x === 'nom usuel'), cPre = col('prenom'), cTaux = col('taux');
  return rows.slice(hi + 1).map((r) => ({ nir: cNir >= 0 ? r[cNir] : null, last_name: cNom >= 0 ? r[cNom] : null, first_name: cPre >= 0 ? r[cPre] : null, rate: rate(r[cTaux]) }))
    .filter((p) => p.rate != null && (p.nir || p.last_name));
}

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError } = ctx;
  const plans = new Map();

  app.post('/api/pas/import', auth, role('admin'), express.raw({ type: () => true, limit: '5mb' }), async (req, res, next) => {
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier vide');
      const utf = buf.toString('utf8');
      const text = buf.subarray(0, 2).toString() === 'PK' ? '' : utf.includes('\ufffd') ? buf.toString('latin1') : utf; // fichiers DSN souvent en ISO-8859-1
      let people = (text && (fromNormed(text) || fromXml(text))) || null;
      if (!people || !people.length) people = await fromTable(buf);
      if (!people || !people.length) throw bad("Aucun taux trouvé dans ce fichier. Utilisez le compte rendu nominatif des taux (CRM) téléchargé sur net-entreprises, ou un tableau avec les colonnes Nom, Prénom et Taux.");
      const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
      let ref = null; try { ref = c.dsn_reference_enc ? JSON.parse(decrypt(c.dsn_reference_enc)) : null; } catch { /* référence illisible */ }
      const emps = q.all('SELECT * FROM employees WHERE company_id = ? AND active = 1', c.id);
      const nirOf = (e) => {
        try { const id = e.dsn_identity_enc ? JSON.parse(decrypt(e.dsn_identity_enc)) : null; if (id?.nir) return nirKey(id.nir); } catch { /* identité illisible */ }
        const p = ref ? findPerson(ref, e) : null;
        const v = p?.s30?.find?.(([k]) => k === 'S21.G00.30.001')?.[1] || p?.nir;
        return v ? nirKey(v) : null;
      };
      const byNir = new Map(emps.map((e) => [nirOf(e), e]).filter(([k]) => k));
      const rows = [];
      for (const p of people) {
        let e = p.nir ? byNir.get(nirKey(p.nir)) : null, how = e ? 'n° de sécurité sociale' : null;
        if (!e && p.matricule) { e = emps.find((x) => x.matricule && x.matricule === p.matricule); if (e) how = 'matricule'; }
        if (!e && p.last_name) {
          const m = emps.filter((x) => norm(x.last_name) === norm(p.last_name) && (!p.first_name || norm(x.first_name) === norm(p.first_name)));
          if (m.length === 1) { e = m[0]; how = 'nom et prénom'; }
        }
        rows.push({ employee_id: e?.id || null, name: e ? `${e.first_name} ${String(e.last_name).toUpperCase()}` : `${p.last_name || ''} ${p.first_name || ''}`.trim() || 'Salarié non identifié',
          found: Boolean(e), how, old_rate: e ? e.pas_rate : null, new_rate: p.rate });
      }
      const token = require('node:crypto').randomBytes(12).toString('hex');
      plans.set(token, { company_id: c.id, rows: rows.filter((r) => r.found), at: Date.now() });
      for (const [k, x] of plans) if (Date.now() - x.at > 30 * 60000) plans.delete(k);
      res.json({ token, rows, changes: rows.filter((r) => r.found && r.old_rate !== r.new_rate).length, unmatched: rows.filter((r) => !r.found).length });
    } catch (err) { next(err); }
  });

  app.post('/api/pas/import/:token/apply', auth, role('admin'), (req, res) => {
    const p = plans.get(req.params.token);
    if (!p || p.company_id !== req.user.company_id) throw new HttpError(404, 'Aperçu expiré : rechargez le fichier');
    let n = 0;
    for (const r of p.rows) {
      if (r.old_rate === r.new_rate) continue;
      q.run('UPDATE employees SET pas_rate = ? WHERE id = ? AND company_id = ?', r.new_rate, r.employee_id, req.user.company_id);
      n++;
    }
    plans.delete(req.params.token);
    audit(req, 'pas.import', { updated: n });
    res.json({ updated: n });
  });
}

module.exports = { register, fromNormed, fromXml };
