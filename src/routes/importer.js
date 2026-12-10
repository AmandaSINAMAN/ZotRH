'use strict';
const { isIntern } = require('../lib/stage');
// Reprise de l'historique : import d'un tableau de suivi Excel (aperçu puis application) et
// import de documents en lot (PDF rapprochés du salarié et classés d'après le nom du fichier).
// Les fichiers sont lus en mémoire et ne sont jamais conservés tels quels.

const express = require('express');
const JSZip = require('jszip');
const crypto = require('node:crypto');
const fs = require('node:fs');
const ExcelJS = require('exceljs');
const { norm, extractPages, matchPage, findPeriod, findMatricule } = require('../lib/payslips');

const PLAN_TTL_MS = 30 * 60 * 1000;

// Intitulés de colonnes reconnus (en minuscules, sans accents) → champ ZotRH
const COLS = {
  department: ['departement', 'service', 'secteur'], job_title: ['intitule de poste', 'poste', 'emploi', 'fonction'],
  name: ['nom & prenom', 'nom et prenom', 'nom prenom', 'salarie', 'collaborateur'], last_name: ['nom'], first_name: ['prenom'],
  siret: ['siret affilie', 'siret'], start_date: ["date d'embauche", 'date embauche', 'entree', "date d'entree"],
  end_date: ['fin de contrat', 'date de fin'], birth_date: ['date de naissance', 'naissance'], contact: ['telephone / mail', 'contact', 'mail'],
  phone_pro: ['telephone'], computer: ['ordinateur'], other_equipment: ['autre materiel pro', 'materiel'], overtime: ['heures supp', 'heures supplementaires'],
  medical: ['medecine du travail', 'visite medicale'], mutuelle: ['mutuel entreprise', 'mutuelle entreprise', 'mutuelle'], image: ["droit a l'image", 'droit image'],
  reglement: ['reglement interieur'], fiche: ['fiche de poste'], gerant: ['signature gerant'], discipline: ['discipline et suivi salaries', 'discipline'],
  remark: ['remarque', 'remarques', 'commentaires', 'commentaire'], contract: ['type de contrat', 'contrat'], hours: ['heures hebdomadaires', 'heures'],
  pole: ['pedagogie / hors pedagogie', 'pole'], benefits: ['bon essence/ frais kilo.', 'bon essence', 'frais kilo', 'avantages'],
  net: ['remuneration net', 'remuneration nette', 'salaire net'], recover: ['heures a rattraper', 'heures a recuperer'],
  exit_date: ["date d'effet de rupture", 'date de depart', 'date de sortie'], exit_reason: ['motif'],
};
// Intitulé en minuscules, sans accents, espaces normalisés (la ponctuation est conservée)
const key = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const TRAINING_COLS = { 'sst initial': 'sst', 'mac sst / recyclage': 'mac_sst', qualiopi: 'qualiopi', 'accueil des personnes handicapees': 'handicap', 'harcelement et discriminations': 'harcelement', autres: 'autre' };
const SKIP_ACCESS = ['departement', 'intitule de poste', 'nom & prenom', 'site', 'dossiers du drive partage', 'adresses generiques', 'agendas partages', 'groupes whatsapp'];

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if (v.text) return String(v.text);
    if (v.result !== undefined) return cellText(v.result);
    if (v.hyperlink) return String(v.text || v.hyperlink);
  }
  return String(v).trim();
}
/** Date ISO depuis une cellule Excel (date, ou texte contenant jj/mm/aaaa : on garde la dernière). */
function toDate(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const all = [...cellText(v).matchAll(/(\d{1,2})\/(\d{1,2})\/(\d{4})/g)];
  if (!all.length) return null;
  const m = all[all.length - 1];
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}
const { splitFull: splitName, capFirst } = require('../lib/noms');
const { decryptBuffer, encryptBuffer, token, encrypt, decrypt } = require('../lib/secret');
const DocEnt = require('./docentreprise');
const { grossFrom, ibanFrom } = require('../lib/fichefill');
const { maskIban } = require('../lib/iban');
const { extractPerso, companyDomains, isCompanyDomain, domainOf } = require('../lib/persoextract');

// Mois d'un bulletin de paie, lu dans le nom du fichier ou du dossier, puis dans le texte du bulletin
const MOIS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const MOIS_RE = '(janv(?:ier)?|f[eé]v(?:r(?:ier)?)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|ao[uû]t?|sept(?:embre)?|oct(?:obre)?|nov(?:embre)?|d[eé]c(?:embre)?)';
const monthNum = (w) => { const k = key(w).replace(/[^a-z]/g, ''); return k.length < 3 ? 0 : MOIS.findIndex((m) => m.startsWith(k) || k.startsWith(m)) + 1; };
const pad = (n) => String(n).padStart(2, '0');
/** « avril 2026 », « 04-2026 », « 2026-04 », « 202604 » dans un nom de fichier ou de dossier. */
function periodInName(txt) {
  const t = key(txt);
  let m = new RegExp(`(?:^|[^a-z])${MOIS_RE}[\\s._-]*(20\\d{2})(?!\\d)`).exec(t);
  if (m && monthNum(m[1])) return `${m[2]}-${pad(monthNum(m[1]))}`;
  m = /(?:^|\D)(20\d{2})[\s._-]?(0[1-9]|1[0-2])(?!\d)/.exec(t); if (m) return `${m[1]}-${m[2]}`;
  m = /(?:^|\D)(0[1-9]|1[0-2])[\s._/-](20\d{2})(?!\d)/.exec(t); if (m) return `${m[2]}-${m[1]}`;
  // Année sur 2 chiffres : « 03 - mars 26 », « mars 26 », « mars-26 » (années 2020 à 2039)
  m = new RegExp(`(?:^|[^a-z])${MOIS_RE}[\\s._-]*([23]\\d)(?!\\d)`).exec(t);
  if (m && monthNum(m[1])) return `20${m[2]}-${pad(monthNum(m[1]))}`;
  return null;
}
/** Dans le bulletin : « Période du 01/04/2026 au 30/04/2026 », « Période : avril 2026 », « Paie d'avril 2026 ». */
function periodInText(txt, strict = false) {
  const t = key(txt).replace(/\s+/g, ' ');
  let m = /p[eé]riode[^0-9a-z]{0,20}(?:du\s*)?(\d{1,2})[/.-](\d{1,2})[/.-](20\d{2})/.exec(t);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return `${m[3]}-${pad(m[2])}`;
  m = new RegExp(`(?:p[eé]riode|paie|mois|bulletin)[^0-9]{0,30}?${MOIS_RE}[\\s._-]*(20\\d{2})`).exec(t);
  if (m && monthNum(m[1])) return `${m[2]}-${pad(monthNum(m[1]))}`;
  if (strict) return null; // « novembre 2026 » seul peut être une autre date (embauche, congés…)
  m = new RegExp(`(?:^|[^a-z])${MOIS_RE}\\s+(20\\d{2})(?!\\d)`).exec(t);
  if (m && monthNum(m[1])) return `${m[2]}-${pad(monthNum(m[1]))}`;
  return null;
}
const paieTitle = (period) => `Paie ${MOIS_FR[Number(period.slice(5)) - 1]} ${period.slice(0, 4)}`;
const MOIS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const contractOf = (s) => { const k = key(s); return k.startsWith('apprenti') ? 'APPRENTISSAGE' : k.startsWith('cdd') ? 'CDD' : k.startsWith('stag') ? 'STAGE' : k.startsWith('cdi') ? 'CDI' : null; };
const okStatus = (s) => { const k = key(s); if (!k) return null; if (k.startsWith('ok') || k === 'oui' || k.startsWith('a deja')) return 'ok'; if (k.startsWith('refus') || k === 'non') return 'refus'; return 'a_discuter'; };

/** Lit les feuilles d'un classeur : en-tête = première ligne contenant au moins 3 intitulés. */
async function readWorkbook(buf) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const sheets = [];
  wb.eachSheet((ws) => {
    let header = null, headerRow = 0, orig = {};
    for (let r = 1; r <= Math.min(ws.rowCount, 12) && !header; r++) {
      const vals = ws.getRow(r).values.slice(1).map(cellText);
      if (vals.filter(Boolean).length >= 3) {
        header = vals.map(key); headerRow = r;
        orig = Object.fromEntries(vals.map((v, i) => [header[i], v.replace(/\s+/g, ' ').trim()]));
      }
    }
    if (!header) return;
    const rows = [];
    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const raw = ws.getRow(r).values.slice(1);
      if (!raw.some((v) => cellText(v))) continue;
      const o = {};
      header.forEach((h, i) => { if (h) o[h] = raw[i]; });
      rows.push(o);
    }
    sheets.push({ name: ws.name, header, rows, orig });
  });
  return sheets;
}
const pick = (row, field) => {
  const hs = Object.keys(row);
  for (const name of COLS[field]) if (hs.includes(name)) return row[name]; // intitulé exact d'abord
  for (const name of COLS[field]) for (const h of hs) if (h.startsWith(name)) return row[h];
  return undefined;
};

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, ownEmployee, storeDocument, insertRecord, tools, clock, vaultPath } = ctx;
  const plans = new Map();
  const purge = () => { const now = Date.now(); for (const [k, p] of plans) if (now - p.at > PLAN_TTL_MS) plans.delete(k); };

  function findEmployee(emps, first, last) {
    const a = norm(`${first} ${last}`), b = norm(`${last} ${first}`);
    return emps.find((e) => [norm(`${e.first_name} ${e.last_name}`), norm(`${e.last_name} ${e.first_name}`)].some((n) => n === a || n === b)) || null;
  }

  app.post('/api/import/suivi', auth, role('admin'), express.raw({ type: () => true, limit: '10mb' }), async (req, res, next) => {
    try {
      purge();
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.subarray(0, 2).toString() !== 'PK') throw bad('Fichier Excel (.xlsx) attendu');
      let sheets;
      try { sheets = await readWorkbook(buf); } catch { throw bad('Classeur illisible : enregistrez-le au format .xlsx'); }
      const companyId = req.user.company_id;
      const emps = q.all('SELECT * FROM employees WHERE company_id = ?', companyId);
      const sites = q.all('SELECT * FROM sites WHERE company_id = ?', companyId);
      const people = new Map(); // nom normalisé → personne à importer
      const person = (fullName, fl) => {
        const n = fl || splitName(fullName);
        if (!n.last_name) return null;
        const k = norm(`${n.first_name} ${n.last_name}`);
        if (!people.has(k)) {
          const existing = findEmployee(emps, n.first_name, n.last_name);
          people.set(k, { ...n, employee_id: existing?.id ?? null, fields: {}, records: [], warnings: [], sheets: new Set() });
        }
        return people.get(k);
      };
      const seen = [];
      for (const sh of sheets) {
        const hasName = sh.header.some((h) => COLS.name.some((c) => h.startsWith(c)));
        const sname = key(sh.name);
        // Grille salariale : rémunérations non importées automatiquement (à reprendre dans la paie)
        if (!hasName || sname.startsWith('grille')) continue;
        seen.push(sh.name);
        for (const row of sh.rows) {
          const full = cellText(pick(row, 'name'));
          if (!full || full.split(/\s+/).length < 2) continue;
          const p = person(full); if (!p) continue;
          p.sheets.add(sh.name);
          if (sname.startsWith('depart')) {
            const d = toDate(pick(row, 'exit_date'));
            if (d) p.fields.exit_date = d;
            const reason = cellText(pick(row, 'exit_reason')); if (reason) p.fields.exit_reason = reason;
            const com = cellText(pick(row, 'remark')); if (com) p.fields.exit_notes = com;
            if (!p.fields.department) { const dep = cellText(row['role / secteur']); if (dep) p.fields.department = dep; }
            p.departed = true;
          } else if (sname.startsWith('acces')) {
            for (const [h, v] of Object.entries(row)) {
              if (!h || SKIP_ACCESS.some((s) => h.startsWith(s))) continue;
              const st = key(cellText(v));
              if (st === 'oui' || st === 'non') p.records.push({ kind: 'access', title: sh.orig[h] || h, status: st === 'oui' ? 'ouvert' : 'non_attribue' });
            }
          } else if (sname.startsWith('actions de competences') || sname.startsWith('formation')) {
            for (const [h, v] of Object.entries(row)) {
              const cat = Object.entries(TRAINING_COLS).find(([c]) => h.startsWith(c))?.[1];
              const txt = cellText(v);
              if (cat && txt) p.records.push({ kind: 'training', category: cat, title: sh.orig[h] || h, date: toDate(v), status: 'suivie', details: txt });
            }
          } else {
            const f = p.fields;
            const dep = cellText(pick(row, 'department')); if (dep) f.department = dep;
            const job = cellText(pick(row, 'job_title')); if (job) f.job_title = job;
            const sd = toDate(pick(row, 'start_date')); if (sd) f.start_date = sd;
            const endRaw = pick(row, 'end_date');
            const ed = toDate(endRaw); if (ed) f.end_date = ed;
            const bd = toDate(pick(row, 'birth_date')); if (bd) f.birth_date = bd;
            const ct = contractOf(cellText(pick(row, 'contract'))) || contractOf(cellText(endRaw)); if (ct) f.contract_type = ct;
            const h = Number(cellText(pick(row, 'hours')).replace(',', '.')); if (h > 0 && h <= 48) f.weekly_hours = h;
            const pole = key(cellText(pick(row, 'pole'))); if (pole) f.pole = pole.startsWith('hors') ? 'hors_pedagogie' : 'pedagogie';
            // « Téléphone / Mail » : coordonnées pro (téléphone et adresse de l'entreprise) ; une adresse perso reste en contact personnel
            const contact = cellText(pick(row, 'contact'));
            if (contact) {
              let rest = contact; const ph = (/(\+?\d[\d .-]{7,}\d)/.exec(rest) || [])[1]; if (ph) rest = rest.replace(ph, ' ');
              const ml = (/[A-Za-z][^\s@;,/]*@[^\s@;,/]+\.[a-z]{2,}/i.exec(rest) || [])[0];
              if (ml && !/@(gmail|hotmail|outlook|live|yahoo|icloud|me|orange|wanadoo|free|sfr|laposte|aol|gmx|protonmail)\./i.test(ml)) { f.email_pro = ml; if (ph) f.phone_pro = ph.trim(); }
              else if (/\d{6}|@/.test(contact.replace(/\s/g, ''))) f.personal_contact = contact.slice(0, 300);
            }
            const ben = cellText(pick(row, 'benefits')); if (ben) f.benefits = ben;
            const siret = cellText(pick(row, 'siret')).replace(/\.0+$/, '').replace(/\D/g, '');
            if (siret) {
              const s14 = siret.length > 14 ? siret.slice(0, 14) : siret;
              const site = sites.find((x) => x.siret && x.siret === s14);
              if (site) f.site_id = site.id; else p.warnings.push(`SIRET ${s14} : aucun site ZotRH avec ce SIRET (renseignez-le dans Paramètres → Sites)`);
            }
            const mut = okStatus(cellText(pick(row, 'mutuelle'))); if (mut) f.mutuelle = mut === 'ok' ? 'adherent' : 'dispense';
            const img = okStatus(cellText(pick(row, 'image'))); if (img) f.image_rights = img;
            const med = okStatus(cellText(pick(row, 'medical'))); if (med) p.records.push({ kind: 'checklist', category: 'medecine', title: 'Visite médicale (repris du tableau)', status: med });
            const ri = cellText(pick(row, 'reglement')); if (ri) p.records.push({ kind: 'checklist', category: 'reglement', title: `Règlement intérieur : ${ri.replace(/\s+/g, ' ')}`, status: okStatus(ri) || 'ok' });
            const fiche = cellText(pick(row, 'fiche')); if (fiche) p.records.push({ kind: 'checklist', category: 'fiche_poste', title: `Fiche de poste : ${fiche.replace(/\s+/g, ' ').slice(0, 150)}`, status: okStatus(fiche) || 'ok' });
            const ger = cellText(pick(row, 'gerant')); if (ger) p.records.push({ kind: 'checklist', category: 'signature_gerant', title: `Signature du gérant : ${ger}`, status: okStatus(ger) || 'a_discuter' });
            const pc = cellText(pick(row, 'computer')); if (pc) p.records.push({ kind: 'equipment', category: 'ordinateur', title: `Ordinateur : ${pc.slice(0, 150)}`, status: 'remis' });
            const tel = cellText(pick(row, 'phone_pro')); if (tel) p.records.push({ kind: 'equipment', category: 'telephone', title: `Téléphone : ${tel.slice(0, 150)}`, status: 'remis' });
            const other = cellText(pick(row, 'other_equipment')); if (other) p.records.push({ kind: 'equipment', category: 'autre', title: other.slice(0, 200), status: 'remis' });
            const disc = cellText(pick(row, 'discipline')); if (disc) p.records.push({ kind: 'note', category: 'suivi', title: 'Discipline et suivi (repris du tableau)', details: disc });
            const rem = cellText(pick(row, 'remark')); if (rem) p.records.push({ kind: 'note', category: 'remarque', title: 'Remarque (reprise du tableau)', details: rem });
            const otTxt = cellText(pick(row, 'overtime')); if (otTxt) f.overtime_note = otTxt.slice(0, 200);
            const ot = Number(otTxt.replace(',', '.')); if (ot) p.overtime_hours = ot;
            const rec = cellText(pick(row, 'recover')); if (rec) f.recover_note = rec.slice(0, 200);
            const net = cellText(pick(row, 'net')); if (net) f.net_reference = net.slice(0, 60);
          }
        }
      }
      const list = [...people.values()];
      if (!list.length) throw bad('Aucune colonne « Nom & Prénom » trouvée dans le classeur');
      for (const p of list) {
        // Salarié parti sans date d'embauche dans le registre : créé pour l'historique, entrée à compléter
        if (!p.employee_id && !p.fields.start_date && p.departed && p.fields.exit_date) {
          p.fields.start_date = p.fields.exit_date; p.start_unknown = true;
          p.warnings.push("Salarié parti : date d'embauche inconnue, à compléter dans sa fiche");
        }
        if (!p.employee_id && !p.fields.start_date) p.warnings.push("Date d'embauche absente : salarié non créé (complétez le tableau ou créez-le à la main)");
        if (p.fields.contract_type && p.fields.contract_type !== 'CDI' && !p.fields.end_date && !p.employee_id) p.warnings.push('Date de fin absente pour ce contrat');
      }
      const token = crypto.randomBytes(12).toString('hex');
      plans.set(token, { at: Date.now(), company_id: companyId, user_id: req.user.id, list });
      audit(req, 'import.suivi.preview', { sheets: seen, people: list.length });
      res.json({
        token, sheets: seen,
        summary: {
          people: list.length, create: list.filter((p) => !p.employee_id && p.fields.start_date).length, update: list.filter((p) => p.employee_id).length,
          skipped: list.filter((p) => !p.employee_id && !p.fields.start_date).length, records: list.reduce((s, p) => s + p.records.length, 0),
          departures: list.filter((p) => p.departed).length,
        },
        rows: list.map((p) => ({
          name: `${p.first_name} ${String(p.last_name).toUpperCase()}`, action: p.employee_id ? 'mise à jour' : p.fields.start_date ? 'création' : 'ignoré',
          fields: Object.keys(p.fields), records: p.records.length, departed: Boolean(p.departed), sheets: [...p.sheets], warnings: p.warnings,
        })),
      });
    } catch (err) { next(err); }
  });

  app.post('/api/import/suivi/:token/apply', auth, role('admin'), (req, res) => {
    const plan = plans.get(req.params.token);
    if (!plan || plan.company_id !== req.user.company_id) throw bad('Aperçu expiré : relancez l\'import');
    plans.delete(req.params.token);
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const today = new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10);
    let created = 0, updated = 0, records = 0;
    const toolSet = new Set(tools(c.id));
    db.exec('BEGIN');
    try {
      for (const p of plan.list) {
        const f = { ...p.fields };
        let id = p.employee_id;
        if (!id) {
          if (!f.start_date) continue;
          const ct = f.contract_type || 'CDI';
          const end = f.end_date || (ct !== 'CDI' ? f.exit_date || null : null);
          const r = q.run(`INSERT INTO employees (company_id, first_name, last_name, job_title, department, site_id, contract_type, start_date, end_date, weekly_hours, mutuelle, active)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,1)`, c.id, p.first_name, p.last_name, f.job_title || null, f.department || null, f.site_id || null,
          ct === 'CDI' || end ? ct : 'CDI', f.start_date, end, f.weekly_hours || 35, f.mutuelle || 'a_traiter');
          id = Number(r.lastInsertRowid); created++;
          if (p.start_unknown) insertRecord(c.id, id, { kind: 'note', category: 'import', title: "Date d'embauche à compléter (non indiquée dans le registre des départs)", status: null, date: null, due_date: null, details: null, document_id: null }, req.user.id);
        } else updated++;
        const allowed = ['job_title', 'department', 'site_id', 'contract_type', 'start_date', 'end_date', 'weekly_hours', 'mutuelle', 'pole', 'birth_date',
          'personal_contact', 'benefits', 'image_rights', 'exit_date', 'exit_reason', 'exit_notes', 'overtime_note', 'recover_note', 'net_reference', 'phone_pro', 'email_pro'];
        const keys = allowed.filter((k) => f[k] !== undefined);
        if (keys.length) q.run(`UPDATE employees SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => f[k]), id);
        if (p.departed && f.exit_date && f.exit_date <= today) q.run('UPDATE employees SET active = 0, end_date = COALESCE(end_date, ?) WHERE id = ?', f.exit_date, id);
        // Évite les doublons si le même classeur est importé deux fois
        for (const r of p.records) {
          if (q.get('SELECT 1 FROM employee_records WHERE employee_id = ? AND kind = ? AND title = ? AND COALESCE(details, \'\') = COALESCE(?, \'\')', id, r.kind, r.title, r.details || null)) continue;
          insertRecord(c.id, id, { category: null, status: null, date: null, due_date: null, details: null, document_id: null, ...r }, req.user.id);
          if (r.kind === 'access') toolSet.add(r.title);
          records++;
        }
        if (p.overtime_hours && c.overtime_mode === 'rcc' && !q.get("SELECT 1 FROM rcc_adjustments WHERE employee_id = ? AND note LIKE 'Reprise du tableau de suivi%'", id)) {
          q.run('INSERT INTO rcc_adjustments (company_id, employee_id, date, minutes, note, created_by) VALUES (?,?,?,?,?,?)',
            c.id, id, today, Math.round(p.overtime_hours * 60), 'Reprise du tableau de suivi (heures sup)', req.user.id);
        }
      }
      q.run('UPDATE companies SET tools = ? WHERE id = ?', JSON.stringify([...toolSet]), c.id);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
    audit(req, 'import.suivi.apply', { created, updated, records });
    res.json({ created, updated, records });
  });

  // ---------- Documents en lot : un PDF par appel, rapproché d'après son nom ----------
  // Fin de contrat testée AVANT bulletin et contrat : « reçu pour solde de tout compte », « attestation France Travail »
  // ne sont pas des bulletins de paie, même quand le nom du fichier contient « paie » ou « contrat ».
  const FIN_CONTRAT = /certificat de travail|solde de tout compte|\bstc\b|france travail|pole emploi|attestation (d.)?employeur|fin de contrat|rupture conventionnelle/;
  // Arrêt de travail (avis d'arrêt, prolongation, accident du travail) : jamais un bulletin, sauf si le nom dit « bulletin »
  const ARRET = /^(?!.*(bulletin|fiche de paie)).*(\barrets?\b|accident du travail|avis d.?arret|conge (maternite|paternite)|\bit\b.*maladie)/;
  const KIND_WORDS = [
    // Documents de l'entreprise remis au salarié : reconnus avant tout le reste (une note de service peut citer la paie ou la fin de contrat)
    ['reglement', /livret d.?accueil|note de service|note d.?information|reglement interieur|\bcharte\b/],
    ['dpae', /\bdpae\b|declaration prealable a l.?embauche|accuse de reception.{0,20}embauche/], ['rib', /\brib\b|releve d.?identite bancaire|coordonnees bancaires|\biban\b/], ['fin_contrat', FIN_CONTRAT], ['arret', ARRET], ['bulletin', /bulletin|fiche de paie|paie/], ['avenant', /avenant/], ['contrat', /contrat|cdi|cdd|apprentissage/], ['medecine', /medecin|visite|aptitude|vip/],
    ['fiche_poste', /fiche de poste|fiche_poste|fdp/], ['reglement', /reglement|charte/], ['droit_image', /image/], ['cv', /\bcv\b|curriculum/],
    ['diplome', /diplome|certificat|titre pro|attestation de formation/], ['formation', /formation|sst/], ['entretien', /entretien/],
    ['mutuelle', /mutuelle|dispense|complementaire sante|refus d.?adhesion/], ['attestation', /attestation/],
  ];
  const kindOfName = (s) => KIND_WORDS.find(([, re]) => re.test(key(String(s || '').replace(/[_\-.]+/g, ' '))))?.[0] || null;
  // Lecture du contenu (quand le nom du fichier ne dit rien) : expressions précises seulement. Un mot isolé
  // (« médecine », « paie »…) apparaît dans beaucoup de documents : une DPAE cite la médecine du travail, un contrat cite la paie.
  const TEXT_WORDS = [
    ['dpae', /declaration prealable a l.?embauche|\bdpae\b/], ['rib', /releve d.?identite bancaire/],
    ['fin_contrat', /certificat de travail|solde de tout compte|attestation (d.)?employeur destinee a (france travail|pole emploi)/],
    ['arret', /avis d.?arret de travail|arret de travail (initial|de prolongation)|certificat medical d.?arret/], ['bulletin', /bulletin de (paie|salaire)/], ['avenant', /avenant (n.? ?\d+ )?au contrat/],
    ['contrat', /contrat de travail a duree|contrat d.apprentissage|contrat de professionnalisation/],
    ['medecine', /attestation de suivi (individuel )?(de l.etat de sante)?|avis d.aptitude|avis d.inaptitude|fiche d.aptitude/],
    ['mutuelle', /dispense d.adhesion|demande de dispense|refus d.adhesion|renonce a (l.)?adherer/], ['droit_image', /droit a l.image/],
  ];
  /** Dates « jj/mm/aaaa » trouvées dans un texte, de la plus récente à la plus ancienne (sans date future). */
  const datesIn = (text, todayStr) => [...String(text).matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](20\d{2})\b/g)]
    .map((m) => `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`).filter((d) => d <= todayStr && !Number.isNaN(Date.parse(d))).sort().reverse();

  /** Complète la fiche à partir d'un document importé, seulement pour les éléments encore vides. */
  async function fillFromDocument(emp, kind, buf, low) {
    const filled = [];
    let text = '';
    if (['medecine', 'mutuelle', 'droit_image'].includes(kind)) { try { text = (await extractPages(buf)).map((p) => p.text).join(' '); } catch { /* PDF scanné : pas de texte */ } }
    const t = `${low} ${key(text)}`;
    const today = new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10);
    if (kind === 'medecine' && !emp.medical_visit_date) {
      const minDate = emp.start_date ? `${Number(emp.start_date.slice(0, 4)) - 1}${emp.start_date.slice(4)}` : '1990-01-01'; // pas avant l'année qui précède l'embauche
      const d = datesIn(`${low.replace(/\s/g, '/')} ${text}`, today).find((x) => x >= minDate);
      if (d) { q.run('UPDATE employees SET medical_visit_date = ? WHERE id = ?', d, emp.id); filled.push(`visite médicale du ${d.split('-').reverse().join('/')} (lue dans le document, à vérifier)`); }
      else filled.push('visite médicale faite (document) : date à compléter dans la fiche');
    }
    if (kind === 'mutuelle' && emp.mutuelle === 'a_traiter') {
      if (/dispens|refus/.test(t)) { q.run("UPDATE employees SET mutuelle = 'dispense', mutuelle_proof = 1 WHERE id = ?", emp.id); filled.push('mutuelle : dispense, justificatif reçu'); }
      else if (/adhesion|affiliation|bulletin/.test(t)) { q.run("UPDATE employees SET mutuelle = 'adherent' WHERE id = ?", emp.id); filled.push('mutuelle : adhérent(e)'); }
    }
    if (kind === 'mutuelle' && emp.mutuelle === 'dispense' && !emp.mutuelle_proof && /dispens|refus|renonc|attestation|justificatif|conjoint|ayant.?droit|complementaire sante solidaire|\bcss\b|\bcmu\b|autre contrat|deja couvert/.test(t)) {
      q.run('UPDATE employees SET mutuelle_proof = 1 WHERE id = ?', emp.id); filled.push('mutuelle : justificatif de dispense reçu');
    }
    if (kind === 'droit_image' && !emp.image_rights) {
      const v = /refus|n autorise pas|naccepte pas/.test(t) ? 'refus' : 'ok';
      q.run('UPDATE employees SET image_rights = ? WHERE id = ?', v, emp.id); filled.push(`droit à l'image : ${v === 'ok' ? 'accord' : 'refus'} (à vérifier)`);
    }
    return filled;
  }

  app.post('/api/import/document', auth, role('admin'), express.raw({ type: 'application/pdf', limit: '15mb' }), async (req, res, next) => {
   try {
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString() !== '%PDF-') throw bad('Fichier PDF attendu');
    const filename = String(req.query.filename || '').slice(0, 200);
    const clean = filename.replace(/\.pdf$/i, '').replace(/[_\-.]+/g, ' ');
    const base = norm(clean), low = key(clean);
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', req.user.company_id);
    let emp = req.query.employee_id ? ownEmployee(req, req.query.employee_id) : null;
    let method = emp ? 'choisi' : null;
    if (!emp) { const m = matchEmployee(emps, clean); if (m) { emp = m.emp; method = m.method; } }
    if (!emp) return res.status(200).json({ stored: false, filename, reason: 'Salarié non reconnu dans le nom du fichier : choisissez-le à la main.' });
    const kind = req.query.kind || KIND_WORDS.find(([, re]) => re.test(low))?.[0] || 'autre';
    const pm = /(20\d{2})[\s-]?(0[1-9]|1[0-2])(?!\d)/.exec(low);
    const period = pm ? `${pm[1]}-${pm[2]}` : null;
    const title = filename.replace(/\.pdf$/i, '').slice(0, 120) || 'Document importé';
    const id = storeDocument(req, emp.id, kind, period, title, buf, { notify: false });
    q.run('UPDATE documents SET original_name = ?, imported = 1 WHERE id = ?', filename.normalize('NFC'), id);
    const filled = await fillFromDocument(emp, kind, buf, low);
    audit(req, 'import.document', { employee_id: emp.id, kind, method, filled: filled.length });
    res.status(201).json({ stored: true, filename, document_id: id, employee: `${capFirst(emp.first_name)} ${String(emp.last_name).toUpperCase()}`, kind, method, filled });
   } catch (err) { next(err); }
  });

  // ---------- Dossiers complets : tous formats, salarié reconnu par le dossier ou le nom du fichier ----------
  const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
  const TYPES = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    doc: 'application/msword', xls: 'application/vnd.ms-excel', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', csv: 'text/csv',
    odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    rtf: 'application/rtf', heic: 'image/heic', webp: 'image/webp', gif: 'image/gif', tif: 'image/tiff', tiff: 'image/tiff' };
  const BLOCKED = ['exe', 'bat', 'cmd', 'com', 'scr', 'msi', 'js', 'vbs', 'ps1', 'sh', 'lnk', 'jar', 'app', 'dll', 'url', 'webloc'];
  /** Type réel d'un fichier (contenu d'abord, extension ensuite pour les formats Office). */
  function detectType(buf, filename) {
    const ext = (/\.([a-z0-9]{2,5})$/i.exec(filename) || [])[1]?.toLowerCase();
    // PDF : l'en-tête peut être précédé de quelques octets (certains scanners)
    if (buf.subarray(0, 1024).includes('%PDF-')) return 'application/pdf';
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
    if (buf[0] === 0x50 && buf[1] === 0x4b && ['docx', 'xlsx', 'odt', 'ods', 'pptx'].includes(ext)) return TYPES[ext];
    if (buf.subarray(4, 8).toString() === 'ftyp' && /^(heic|heix|mif1|msf1|hevc)/.test(buf.subarray(8, 12).toString())) return TYPES.heic;
    if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return TYPES.webp;
    if (buf.subarray(0, 4).toString() === 'GIF8') return TYPES.gif;
    if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a) || (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00)) return TYPES.tif;
    if (buf.subarray(0, 5).toString() === '{\\rtf') return TYPES.rtf;
    if (buf[0] === 0xd0 && buf[1] === 0xcf && ['doc', 'xls'].includes(ext)) return TYPES[ext];
    if (ext === 'csv') return TYPES.csv;
    if (ext === 'txt') return 'text/plain';
    if (ext === 'msg') return 'application/vnd.ms-outlook';
    if (ext === 'eml') return 'message/rfc822';
    // Programmes et raccourcis : refusés. Tout autre fichier est conservé tel quel (téléchargeable).
    if (ext && BLOCKED.includes(ext)) return null;
    return 'application/octet-stream';
  }
  // Mots des dossiers de classement (jamais un nom de personne)
  const GENERIC = new Set('sources source word excel pdf fichiers fichier modeles modele documents document docs doc bulletin bulletins de du des la le les paie paies contrat contrats avenant avenants autres autre stage stages stagiaire stagiaires salaries salarie anciens ancien archives archive administratif administratifs mutuelle visite visites medicale medicales formation formations diplome diplomes entretien entretiens rh dossier dossiers personnel personnels fpa cv divers scan scans pieces piece identite et a sortis sortie sorties convention conventions attestation attestations elements element variables variable arret arrets maladie maladies certificat certificats conge conges absence absences note notes frais fiche fiches poste postes reglement interieur signe signes accident travail medecine nord sud est ouest centre siege agence antenne site sites equipe equipes service services pole poles direction comptabilite factures facture courrier courriers recrutement recrutements candidature candidatures candidat candidats embauche embauches entreprise societe association administration gerance gerant juridique dpae rib stc cdd cdi ctt cui pec solde tout compte emploi france cni carte vitale passeport titre sejour permis justificatif justificatifs domicile urssaf cpam dsn ijss lettre demission licenciement rupture conventionnelle avertissement promesse registre badge planning horaires prevoyance dispense affiliation apprentissage alternance professionnalisation copie original signee final finale version scanne recto verso'.split(' '));
  /** Dossier qui ne nomme qu'un type de document, un site ou l'entreprise (« Eléments variables », « DISCIPLINA SUD ») : jamais une personne. */
  const genericDir = (d, companyKey) => { const w = key(d).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean); return !w.length || w.every((x) => GENERIC.has(x) || x === companyKey || x.length < 2); };
  /** Dossier du chemin qui ressemble à « Prénom NOM » : 2 à 4 mots, sans chiffre, pas un dossier de classement. */
  function personDir(dirs, coKey = '') {
    for (let i = dirs.length - 1; i >= 0; i--) {
      const raw = dirs[i].replace(/[_.]+/g, ' ').trim(), words = key(raw).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
      // Le nom de l'entreprise dans le dossier (« AB RECRUTEMENT DISCIPLINA ») : dossier de l'entreprise, pas une personne
      if (words.length < 2 || words.length > 4 || /\d/.test(raw) || words.some((w) => GENERIC.has(w) || (coKey && w === coKey)) || words.some((w) => w.length < 2)) continue;
      return { depth: i, name: raw, ...splitName(raw) };
    }
    return null;
  }
  /** Salarié reconnu dans un texte (nom de dossier ou de fichier). */
  /** Écart entre deux mots : lettres remplacées, ajoutées, retirées ou inversées (« HIVANHOE » / « HIVANOHE » = 1). */
  function typoDist(a, b) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > 2) return 9;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
  }
  const MONTHS = new Set('JANVIER FEVRIER MARS AVRIL MAI JUIN JUILLET AOUT SEPTEMBRE OCTOBRE NOVEMBRE DECEMBRE JANV FEV AVR JUIL SEPT OCT NOV DEC AU DU LE PDF SCAN COPIE SIGNE SIGNEE'.split(' '));
  function matchEmployee(emps, text) {
    const words = new Set(norm(text).split(' ').filter(Boolean));
    if (!words.size) return null;
    const has = (name) => { const t = norm(name).split(' ').filter(Boolean); return t.length > 0 && t.every((w) => words.has(w)); };
    // Plusieurs fiches au même nom (fiche masquée, ancienne fiche) : la seule fiche en poste l'emporte
    const one = (arr) => { if (arr.length === 1) return arr[0]; const live = arr.filter((e) => e.active && !e.hors_effectif); return arr.length > 1 && live.length === 1 ? live[0] : null; };
    const byMat = one(emps.filter((e) => e.matricule && words.has(norm(e.matricule))));
    if (byMat) return { emp: byMat, method: 'matricule' };
    // Nom et prénom en mots entiers (évite qu'un nom très court soit trouvé dans un autre mot)
    const byName = one(emps.filter((e) => has(e.last_name) && has(e.first_name)));
    if (byName) return { emp: byName, method: 'nom et prénom' };
    // Faute de frappe (« Madelaine » pour « Madeleine », lettres inversées) : nom et prénom tous deux présents,
    // 1 lettre d'écart par mot (2 pour un mot long), 2 au total au plus, et une seule personne possible
    const nearCost = (name) => { let tot = 0; for (const t of norm(name).split(' ').filter(Boolean)) { if (words.has(t)) continue; const c = Math.min(...[...words].map((w) => typoDist(t, w))); if (c > (t.length >= 9 ? 2 : t.length >= 5 ? 1 : 0)) return Infinity; tot += c; } return tot; };
    const fuzzy = emps.filter((e) => { const c = nearCost(e.first_name) + nearCost(e.last_name); return c > 0 && c <= 2; });
    const byNear = one(fuzzy);
    if (byNear) return { emp: byNear, method: 'nom et prénom', typo: true };
    // Mots qui restent une fois retirés ceux de la personne et les mots de classement (« arrêt », dates…) :
    // s'il reste un autre nom (« Marion AUTRENOM » pour la fiche « Marion NOMFICHE »), ce n'est pas elle.
    const rest = (e, part) => [...words].filter((w) => !norm(part).split(' ').includes(w) && !GENERIC.has(w.toLowerCase()) && !MONTHS.has(w) && !/\d/.test(w) && w.length > 2);
    const firstNames = new Set(emps.map((e) => norm(e.first_name)).filter((f) => f.length > 2));
    const byLast = one(emps.filter((e) => norm(e.last_name).length > 2 && has(e.last_name)
      && !rest(e, e.last_name).some((w) => firstNames.has(w) && w !== norm(e.first_name))));
    if (byLast) return { emp: byLast, method: 'nom' };
    // Prénom seul (dossier « Amanda ») : seulement s'il n'appartient qu'à un salarié, et si aucun autre nom n'est écrit
    const byFirst = emps.filter((e) => norm(e.first_name).length > 2 && has(e.first_name));
    if (byFirst.length === 1 && emps.filter((e) => norm(e.first_name) === norm(byFirst[0].first_name)).length === 1
      && !rest(byFirst[0], byFirst[0].first_name).length) return { emp: byFirst[0], method: 'prénom' };
    return null;
  }
  // Texte déjà lu, gardé chiffré (clé = empreinte du fichier) : chaque document n'est analysé qu'une fois,
  // au lieu d'être relu à chaque redémarrage ou à chaque clic. Supprimé avec le document.
  db.exec('CREATE TABLE IF NOT EXISTS doc_text_cache (sha256 TEXT PRIMARY KEY, text_enc TEXT, ai_name_enc TEXT, ai_tried INTEGER NOT NULL DEFAULT 0)');
  const cacheGet = (h) => q.get('SELECT * FROM doc_text_cache WHERE sha256 = ?', h);
  const cacheClean = () => { try { q.run('DELETE FROM doc_text_cache WHERE sha256 NOT IN (SELECT sha256 FROM documents WHERE sha256 IS NOT NULL)'); } catch { /* base fermée */ } };
  setTimeout(cacheClean, 60000).unref(); { const t = setInterval(cacheClean, 6 * 3600000); t.unref(); }
  async function textOf(buf, mime) {
    if (mime !== 'application/pdf' && mime !== TYPES.docx) return '';
    const h = sha(buf);
    const c = cacheGet(h);
    if (c && c.text_enc != null) { try { return decrypt(c.text_enc); } catch { /* clé changée : relire */ } }
    // Laisse passer les autres demandes entre deux analyses (le serveur reste réactif pendant les traitements de fond)
    await new Promise((ok) => setImmediate(ok));
    let text = '';
    try {
      if (mime === 'application/pdf') text = (await extractPages(buf)).map((p) => p.text).join(' ').slice(0, 20000);
      else text = (await require('../lib/modeles').docxToText(buf)).slice(0, 20000);
    } catch { /* document scanné ou illisible */ }
    try { q.run('INSERT INTO doc_text_cache (sha256, text_enc) VALUES (?,?) ON CONFLICT(sha256) DO UPDATE SET text_enc = excluded.text_enc', h, encrypt(text)); } catch { /* sans cache */ }
    return text;
  }
  /** Classification lue sur un bulletin ou un contrat : « Classification : … », « Niveau … », « Coefficient … ». */
  function classificationIn(text) {
    const t = String(text).replace(/\s+/g, ' ');
    const m = /classification\s*[:\-]?\s*([A-Za-z0-9][A-Za-z0-9 .,\-]{0,30}?)(?=\s{2}|\s(?:coef|coefficient|emploi|statut|salaire|date)\b|$)/i.exec(t)
      || /\b(niveau\s*[A-I]?\d{0,3}[A-Z]?)\b/i.exec(t) || /\b(coefficient\s*\d{2,4})\b/i.exec(t);
    return m ? m[1].trim().replace(/[ ,.\-]+$/, '').slice(0, 40) : null;
  }

  /** Journal des imports : ce qui a été rangé, ignoré (doublon), refusé ou laissé à rattacher, fichier par fichier. */
  app.get('/api/import/journal', auth, role('admin'), (req, res) => {
    const where = req.query.employee_id ? ' AND l.employee_id = ?' : '';
    const args = req.query.employee_id ? [req.user.company_id, Number(req.query.employee_id)] : [req.user.company_id];
    res.json({
      batches: q.all(`SELECT batch, MIN(created_at) AS at, COUNT(*) AS n, SUM(result = 'range') AS ranges, SUM(result = 'doublon') AS doublons, SUM(result = 'a_rattacher') AS a_rattacher,
        SUM(result IN ('refuse','erreur')) AS refuses FROM import_log WHERE company_id = ? GROUP BY batch ORDER BY at DESC LIMIT 30`, req.user.company_id),
      // Où se trouve le document aujourd'hui (il a pu être déplacé, retiré, ou rester sur une fiche masquée)
      rows: q.all(`SELECT l.batch, l.filename, l.path, l.size, l.result, l.reason, l.employee_id, l.document_id, l.created_at, e.first_name, e.last_name,
          d.id AS doc_id, d.title AS doc_title, d.period AS doc_period, n.first_name AS now_first, n.last_name AS now_last, n.id AS now_id, n.active AS now_active, n.hors_effectif AS now_hidden
        FROM import_log l LEFT JOIN employees e ON e.id = l.employee_id LEFT JOIN documents d ON d.id = l.document_id AND d.company_id = l.company_id LEFT JOIN employees n ON n.id = d.employee_id
        WHERE l.company_id = ?${where} ORDER BY l.id DESC LIMIT 10000`, ...args),
    });
  });

  /**
   * Retrouver un document où qu'il soit : tous les coffres-forts de l'entreprise (fiches masquées, sorties ou en double
   * comprises), par intitulé, nom de fichier d'origine, dossier, mois ou nom du salarié ; plus le journal des imports
   * (fichiers jamais rangés, doublons et ce qu'ils doublent).
   */
  app.get('/api/documents/retrouver', auth, role('admin'), (req, res) => {
    const c = req.user.company_id;
    const words = key(req.query.q).replace(/[_\-./]+/g, ' ').split(' ').filter((w) => w.length >= 2);
    if (!words.length) throw bad('Tapez au moins un mot (nom du salarié, mois, nom du fichier)');
    const monthWords = (p) => (p ? `${MOIS_FR[Number(p.slice(5)) - 1]} ${p.slice(0, 4)} ${p.slice(5)}/${p.slice(0, 4)}` : '');
    const hit = (txt) => { const t = key(txt).replace(/[_\-./]+/g, ' '); return words.every((w) => t.includes(w)); };
    // Nom du fichier importé (tel qu'il apparaît dans le journal) : on retrouve aussi le document par ce nom
    const srcName = new Map();
    try { for (const l of q.all('SELECT document_id, path, filename FROM import_log WHERE company_id = ? AND document_id IS NOT NULL', c)) srcName.set(l.document_id, `${srcName.get(l.document_id) || ''} ${l.path || l.filename}`); } catch { /* journal absent */ }
    const docs = q.all(`SELECT d.id, d.employee_id, d.kind, d.period, d.title, d.original_name, d.folder, d.uploaded_at, d.imported,
        e.first_name, e.last_name, e.active, e.hors_effectif, e.exit_date
      FROM documents d JOIN employees e ON e.id = d.employee_id WHERE d.company_id = ? ORDER BY d.uploaded_at DESC`, c)
      .filter((d) => hit(`${d.title} ${d.original_name || ''} ${srcName.get(d.id) || ''} ${d.folder || ''} ${monthWords(d.period)} ${d.first_name} ${d.last_name} ${d.kind}`))
      .slice(0, 150)
      .map((d) => ({ ...d, hidden: !!(d.hors_effectif || !d.active), homonyms: q.get(`SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND id <> ? AND lower(first_name) = lower(?) AND lower(last_name) = lower(?)`, c, d.employee_id, d.first_name, d.last_name).n }));
    let log = [];
    try {
      log = q.all(`SELECT l.id, l.filename, l.path, l.result, l.reason, l.employee_id, l.document_id, l.created_at, e.first_name, e.last_name
        FROM import_log l LEFT JOIN employees e ON e.id = l.employee_id WHERE l.company_id = ? ORDER BY l.id DESC LIMIT 5000`, c)
        .filter((l) => hit(`${l.path || ''} ${l.filename} ${l.first_name || ''} ${l.last_name || ''}`)).slice(0, 100)
        .map((l) => ({ ...l, still_there: l.document_id ? !!q.get('SELECT 1 FROM documents WHERE id = ? AND company_id = ?', l.document_id, c) : false }));
    } catch { /* journal absent */ }
    res.json({ documents: docs, journal: log });
  });

  /** Remettre un document sur la bonne fiche (salarié de la même entreprise). */
  app.put('/api/documents/:id/salarie', auth, role('admin'), (req, res) => {
    const d = q.get('SELECT id, employee_id FROM documents WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!d) throw new HttpError(404, 'Document introuvable');
    const e = q.get('SELECT id FROM employees WHERE id = ? AND company_id = ?', Number(req.body?.employee_id), req.user.company_id);
    if (!e) throw bad('Choisissez le salarié');
    q.run('UPDATE documents SET employee_id = ?, place_ok = 1 WHERE id = ?', e.id, d.id);
    audit(req, 'document.move', { id: d.id, from: d.employee_id, to: e.id });
    res.json({ ok: true });
  });

  // ---------- Contrôle des rangements : documents peut-être chez la mauvaise personne ----------
  // Indices : titre, nom d'origine du fichier et chemin d'import (dossiers). Suspect si un indice désigne clairement
  // un autre salarié (nom et prénom, matricule), ou porte le prénom de la personne avec un autre nom en MAJUSCULES.
  try { db.exec('ALTER TABLE documents ADD COLUMN place_ok INTEGER'); } catch { /* déjà présente */ }
  function doubtful(companyId) {
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', companyId).filter((e) => !bogus(e));
    const byId = new Map(emps.map((e) => [e.id, e]));
    // Nom de l'entreprise, forme juridique et lieux : jamais pris pour un nom de famille (« Pauline DISCIPLINA »)
    const co = q.get('SELECT * FROM companies WHERE id = ?', companyId) || {};
    const notName = new Set(['SAS', 'SASU', 'SARL', 'EURL', 'SA', 'SCI', 'SCOP', 'ASSOCIATION', 'ASSO', 'REUNION', 'LA REUNION', 'DOM', 'FRANCE', 'GROUPE', 'SIEGE',
      ...String([co.name, co.legal_name, co.trade_name, co.city].filter(Boolean).join(' ')).split(/[^A-Za-zÀ-ÿ'-]+/).filter((w) => w.length >= 3).map((w) => norm(w).toUpperCase())]);
    const paths = new Map();
    // Numéro de document réutilisé après une suppression : la ligne du journal ne compte que si le nom du fichier est le même
    for (const l of q.all(`SELECT l.document_id, l.path FROM import_log l JOIN documents d ON d.id = l.document_id AND d.original_name = l.filename
      WHERE l.company_id = ? AND l.path != ''`, companyId)) paths.set(l.document_id, l.path);
    const out = [];
    for (const d of q.all('SELECT id, employee_id, title, original_name, kind FROM documents WHERE company_id = ? AND employee_id IS NOT NULL AND COALESCE(place_ok, 0) = 0', companyId)) {
      const owner = byId.get(d.employee_id); if (!owner) continue;
      const segs = [d.title, d.original_name, ...String(paths.get(d.id) || '').split('/')].filter(Boolean).map((x) => String(x).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/([a-zà-ÿ])(pdf|docx?|jpe?g|png|heic)$/i, '$1').replace(/[_\-.]+/g, ' ')); // « DAOUDpdf » : extension collée au nom
      let hit = null;
      for (const seg of [...new Set(segs)]) {
        const m = matchEmployee(emps, seg);
        if (m && m.emp.id === owner.id) continue; // ce dossier ou titre désigne bien la personne (fautes de frappe comprises)
        if (m && m.emp.id !== owner.id && ['nom et prénom', 'matricule'].includes(m.method)) { hit = { suggest_id: m.emp.id, suggest: empName(m.emp), why: `« ${seg.trim()} » désigne ${empName(m.emp)}` }; break; }
        const w = new Set(norm(seg).split(' '));
        const f = norm(owner.first_name).split(' '), l = norm(owner.last_name).split(' ');
        if (f.every((x) => w.has(x)) && !l.every((x) => w.has(x))) {
          // Autre nom écrit en majuscules à côté du prénom (« Marion AUTRENOM »)
          const caps = (String(seg).match(/\b[A-ZÀ-Ý][A-ZÀ-Ý'-]{2,}\b/g) || []).map((x) => norm(x)).filter((x) => !GENERIC.has(x.toLowerCase()) && !MONTHS.has(x) && !f.includes(x) && !notName.has(x.toUpperCase()));
          if (caps.length) {
            // Nom de famille = premier mot en majuscules (les suivants sont souvent des prénoms : « LAURET HELENE LYDIE »),
            // Particules gardées avec le nom (« DE LA ROSA », « BEN DAOUD », « AIT ALI ») ; le mot qui suit une particule est pris même en minuscules
            const PART = new Set(['DE', 'DA', 'DU', 'DES', 'DOS', 'LA', 'LE', 'VAN', 'VON', 'DI', 'MC', 'BEN', 'BENT', 'BOU', 'ABD', 'EL', 'AL', 'AIT', 'OULD', 'DEL', 'DELLA', 'SAINT', 'ST', 'MAC', 'O']);
            const tok = String(seg).split(/\s+/).filter(Boolean), up = tok.map((x) => norm(x).toUpperCase());
            let i = up.indexOf(caps[0].toUpperCase()); const lastW = [];
            while (i > 0 && PART.has(up[i - 1]) && tok[i - 1] === tok[i - 1].toUpperCase()) i--;
            for (; i >= 0 && i < tok.length && (PART.has(up[i]) || !lastW.some((x) => !PART.has(x))); i++) { if (!PART.has(up[i]) && (GENERIC.has(up[i].toLowerCase()) || MONTHS.has(up[i]))) break; lastW.push(up[i]); }
            const otherLast = (lastW.some((x) => !PART.has(x)) ? lastW : caps.slice(0, 1).map((x) => x.toUpperCase())).join(' ');
            const firstAsWritten = String(seg).split(/\s+/).filter((x) => f.includes(norm(x))).join(' ') || owner.first_name;
            const same = emps.find((e) => e.id !== owner.id && norm(e.last_name) === norm(otherLast) && norm(e.first_name).split(' ')[0] === norm(firstAsWritten).split(' ')[0]);
            hit = same
              ? { suggest_id: same.id, suggest: empName(same), why: `« ${seg.trim()} » désigne ${empName(same)}` }
              : { why: `« ${seg.trim()} » porte le prénom de ${empName(owner)} mais un autre nom (${otherLast})`, other_first: capFirst(firstAsWritten), other_last: otherLast };
            break;
          }
        }
      }
      if (hit) out.push({ id: d.id, title: d.title, employee_id: owner.id, employee: empName(owner), ...hit });
    }
    return out;
  }
  app.get('/api/documents/rangements-douteux', auth, role('admin'), (req, res) => res.json(doubtful(req.user.company_id)));
  app.put('/api/documents/:id/rangement-ok', auth, role('admin'), (req, res) => {
    const r = q.run('UPDATE documents SET place_ok = 1 WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!r.changes) throw new HttpError(404, 'Document introuvable');
    res.json({ ok: true });
  });

  // Vieux document inutile : rangé dans les documents de l'entreprise, dossier « Archives/Inutilisé » (administrateurs seulement)
  // Document du coffre d'un salarié déplacé vers les documents de l'entreprise (dossier donné, ou choisi selon `visibility`)
  function toCompanyDocs(req, folderOf) {
    const d = q.get('SELECT * FROM documents WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!d) throw new HttpError(404, 'Document introuvable');
    if (d.action === 'sign' && d.action_done_at) throw bad('Un document signé est une preuve : il reste dans le dossier du salarié');
    const buf = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
    const ext = (/\.([a-z0-9]{2,5})$/i.exec(d.original_name || '') || [])[1] || ({ 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' }[d.mime] || 'pdf');
    const folder = folderOf(d);
    const r = DocEnt.storeFile({ q, vaultPath, encryptBuffer, token }, req.user.company_id, folder, `${d.title}.${ext}`, buf, req.user.id);
    if (!r.stored && !r.duplicate) throw bad(r.reason || 'Déplacement impossible');
    fs.rmSync(vaultPath(d.storage_key), { force: true });
    q.run('DELETE FROM documents WHERE id = ?', d.id);
    return { d, folder: r.folder || folder };
  }
  app.post('/api/documents/:id/archiver', auth, role('admin'), (req, res) => {
    const { d, folder } = toCompanyDocs(req, () => 'Archives/Inutilisé');
    audit(req, 'document.archive', { id: d.id, employee_id: d.employee_id });
    res.json({ ok: true, folder });
  });
  // Document professionnel (règlement, fiche de poste, procédure…) : « admin » = administrateurs seulement, « all » = tous les salariés
  app.post('/api/documents/:id/vers-entreprise', auth, role('admin'), (req, res) => {
    const v = (req.body || {}).visibility;
    if (!['all', 'admin'].includes(v)) throw bad('Choisissez : administrateurs seulement, ou tous les salariés');
    const { d, folder } = toCompanyDocs(req, (doc) => DocEnt.folderForVisibility(q, req.user.company_id, doc.title, v));
    audit(req, 'document.vers_entreprise', { id: d.id, employee_id: d.employee_id, folder, visibility: v });
    res.json({ ok: true, folder });
  });

  /** Une seule personne dont le prénom et le nom se suivent dans le texte (« Léa PAYET » ou « PAYET Léa ») : c'est elle. */
  function nameInText(emps, text) {
    const t = ` ${norm(String(text || '').slice(0, 12000))} `;
    if (t.length < 6) return null;
    const hits = emps.filter((e) => {
      const f = norm(e.first_name), l = norm(e.last_name);
      return f.length > 1 && l.length > 1 && (t.includes(` ${f} ${l} `) || t.includes(` ${l} ${f} `));
    });
    if (hits.length === 1) return hits[0];
    const live = hits.filter((e) => e.active && !e.hors_effectif);
    return hits.length > 1 && live.length === 1 && new Set(hits.map((e) => `${norm(e.first_name)} ${norm(e.last_name)}`)).size === 1 ? live[0] : null;
  }
  /** Nom collé dans un nom de fichier : « MGOUARD » (initiale + nom), « GOUARDM », « MARIONGOUARD », « GOUARD_M ». */
  function gluedName(emps, text) {
    const toks = norm(String(text || '')).split(' ').filter((w) => w.length >= 4);
    const pairs = norm(String(text || '')).split(' ').filter(Boolean);
    const hits = emps.filter((e) => {
      const f = norm(e.first_name).replace(/ /g, ''), l = norm(e.last_name).replace(/ /g, '');
      if (f.length < 2 || l.length < 3) return false;
      const forms = [f[0] + l, l + f[0], f + l, l + f];
      if (toks.some((w) => forms.includes(w))) return true;
      // « GOUARD M » / « M GOUARD » : nom entier + initiale seule juste à côté
      return pairs.some((w, i) => w === l && ((pairs[i + 1] === f[0]) || (pairs[i - 1] === f[0])));
    });
    if (hits.length === 1) return hits[0];
    const live = hits.filter((e) => e.active && !e.hors_effectif);
    return live.length === 1 ? live[0] : null;
  }
  // Documents personnels d'un salarié : jamais dans les documents de l'entreprise (visibles par tous)
  const PERSONAL_NAME = /\b(bulletins?|fiche de paie|bulletin de salaire|bp|paie (de |d.)?[a-z]+ ?\d{4}|dpae|rib|iban|avenant|contrat de travail|cdd|cdi|stc|solde de tout compte|certificat de travail|attestation (pole emploi|france travail|employeur)|rupture conventionnelle|licenciement|demission|avertissement|mise a pied|arret de travail|arret maladie|visite medicale|aptitude|inaptitude|cni|carte (d.)?identite|titre de sejour|passeport|carte vitale|permis de conduire|justificatif de domicile|mutuelle (dispense|refus)|dispense (de )?mutuelle|refus (d.)?adhesion|entretien (annuel|professionnel)|fiche (d.)?embauche|cv)\b/;
  const PERSONAL_TEXT = /bulletin de (paie|salaire)|net a payer|salaire de base.{0,400}cotisation|declaration prealable a l.?embauche|releve d.?identite bancaire|contrat de travail a duree|contrat d.apprentissage|avenant (n.? ?\d+ )?au contrat|certificat de travail|solde de tout compte|attestation (d.)?employeur destinee|avis d.(in)?aptitude|attestation de suivi individuel|dispense d.adhesion|refus d.adhesion|rupture conventionnelle|convocation a (un )?entretien prealable|arret de travail|avis d.arret/;
  /** Raison pour laquelle un fichier est un document personnel (null si rien ne l'indique). */
  function personalReason(filename, text) {
    const n = key(String(filename || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\-.]+/g, ' '));
    const m = /\b(modele|modeles|model|template|trame|vierge|exemple|type)\b/.test(n) ? null : PERSONAL_NAME.exec(n);
    if (m) return `nom du fichier (« ${m[0]} »)`;
    const t = key(String(text || '').slice(0, 6000));
    const k = PERSONAL_TEXT.exec(t);
    if (k) return `contenu (« ${k[0].slice(0, 40)} »)`;
    // Numéro de sécurité sociale ou IBAN écrit dans le document
    if (/\b[12] ?\d{2} ?(0[1-9]|1[0-2]) ?(\d{2}|2a|2b) ?\d{3} ?\d{3} ?\d{2}\b/.test(t)) return 'numéro de sécurité sociale';
    if (/\bfr\d{2} ?(\d{4} ?){5}\d{3}\b/.test(t)) return 'IBAN';
    return null;
  }
  /** Scan ou photo sans texte : l'IA lit seulement le nom de la personne concernée (option activée par l'administrateur). */
  const AI_NAME_SCHEMA = { type: 'object', properties: { nom_et_prenom: { type: 'string' } }, required: ['nom_et_prenom'], additionalProperties: false };
  async function aiNameOf(companyId, buf, mime) {
    if (!AI_MIME[mime] || buf.length > 20 * 1024 * 1024) return null;
    if (!q.get('SELECT ai_doc_reading FROM companies WHERE id = ?', companyId)?.ai_doc_reading) return null;
    const ai = getAi(); if (!ai) return null;
    // Un scan n'est envoyé à l'IA qu'une seule fois
    const h = sha(buf), c = cacheGet(h);
    if (c?.ai_tried) { try { return c.ai_name_enc ? decrypt(c.ai_name_enc) : null; } catch { return null; } }
    const name = await aiNameRead(ai, buf, mime);
    if (name === undefined) return null;
    try { q.run('INSERT INTO doc_text_cache (sha256, ai_name_enc, ai_tried) VALUES (?,?,1) ON CONFLICT(sha256) DO UPDATE SET ai_name_enc = excluded.ai_name_enc, ai_tried = 1', h, name ? encrypt(name) : null); } catch { /* sans cache */ }
    return name;
  }
  async function aiNameRead(ai, buf, mime) {
    const kind = AI_MIME[mime];
    const block = kind === 'image' ? { type: 'image', source: { type: 'base64', media_type: mime, data: buf.toString('base64') } }
      : { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } };
    try {
      const r = await ai.messages.create({ model: AI_MODEL_NAME, max_tokens: 300, output_config: { effort: 'low', format: { type: 'json_schema', schema: AI_NAME_SCHEMA } },
        messages: [{ role: 'user', content: [block, { type: 'text', text: 'Document RH (arrêt de travail, attestation, bulletin, contrat…). Indique le prénom et le nom du salarié ou de l\'assuré concerné, tels qu\'écrits. Pas celui du médecin, de l\'employeur ni du signataire. Si tu ne le lis pas clairement : chaîne vide.' }] }] });
      if (r.stop_reason === 'refusal') return null;
      const x = JSON.parse((r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('') || '{}');
      return String(x.nom_et_prenom || '').trim().slice(0, 120) || null;
    } catch { return undefined; } // panne réseau : on réessaiera plus tard
  }
  const isSigner = (e) => /g[eé]rant|directeu|dirigeant|pr[eé]sident|responsable l[eé]gal|fondat|co-?g[eé]rant/i.test(String(e.job_title || ''));
  /** Dossiers du Drive qui regroupent des dossiers de salariés : archives, sites (« DISCIPLINA Nord », « Sud »…, noms des sites
   *  de l'entreprise). Un fichier qui s'y trouve sans salarié reconnu est à attribuer, jamais rangé dans les documents de l'entreprise. */
  function staffContainer(companyId, dirs) {
    const sites = q.all('SELECT name FROM sites WHERE company_id = ?', companyId).flatMap((x) => key(x.name).split(/[^a-z0-9]+/)).filter((w) => w.length >= 3 && !GENERIC.has(w));
    return dirs.some((d) => {
      const w = key(d).split(/[^a-z0-9]+/).filter(Boolean);
      return w.some((x) => /^archiv/.test(x) || ['nord', 'sud', 'est', 'ouest', 'centre', 'site', 'sites', 'agence', 'agences', 'antenne', 'antennes', 'anciens', 'ancien', 'sortis', 'partis'].includes(x) || sites.includes(x));
    });
  }
  /** Personne désignée par le contenu : nom et matricule d'un bulletin, nom écrit dans le texte, sinon lecture du scan par l'IA. */
  async function personInContent(companyId, emps0, buf, mime, text, { noAi = false } = {}) {
    // Le gérant ou un dirigeant signe la plupart des documents de l'entreprise (fiches de poste, livret, notes de
    // service) : son nom dans le texte ne désigne pas le propriétaire du document, sauf sur son propre bulletin
    const payslip = text && /net a payer|net paye|salaire de base|bulletin de (paie|salaire)/.test(key(text));
    const emps = payslip ? emps0 : emps0.filter((e) => !isSigner(e));
    if (text) {
      const p = matchPage(text, emps);
      if (p.employee_id && !p.ambiguous) return { emp: emps.find((x) => x.id === p.employee_id), method: 'nom lu dans le document' };
      const n = nameInText(emps, text);
      if (n) return { emp: n, method: 'nom lu dans le document' };
      return null;
    }
    const name = noAi ? null : await aiNameOf(companyId, buf, mime);
    if (!name) return null;
    const n = nameInText(emps, name) || (() => { const m = matchEmployee(emps, name); return m && m.method === 'nom et prénom' ? m.emp : null; })();
    return n ? { emp: n, method: 'nom lu sur le scan (IA)' } : null;
  }

  /** Traite un fichier (rangement, doublons, informations lues). Renvoie le résultat sans lever d'erreur métier. */
  async function processFile(req, buf, filename, relPath, opts = {}) {
      const mime = detectType(buf, filename);
      if (!mime) return ({ stored: false, filename, path: relPath, reason: 'Format refusé : programme ou raccourci (les documents de tout format sont acceptés)' });
      const emps = q.all('SELECT * FROM employees WHERE company_id = ?', req.user.company_id);
      // Dossiers du chemin, du plus profond au plus haut, puis nom du fichier
      const dirs = relPath.split('/').slice(0, -1);
      let found = opts.employee_id ? { emp: ownEmployee(req, opts.employee_id), method: 'choisi' } : null;
      let depth = -1;
      // Salarié choisi à la main : ses sous-dossiers sont ceux sous le dossier qui porte son nom (ou le dossier indiqué)
      if (found) {
        for (let i = dirs.length - 1; i >= 0 && depth < 0; i--) if (matchEmployee([found.emp], dirs[i].replace(/[_\-.]+/g, ' '))) depth = i;
        if (depth < 0 && opts.depth !== undefined && opts.depth !== '' && Number(opts.depth) >= -1) depth = Math.min(dirs.length - 1, Number(opts.depth));
        if (depth < 0 && opts.depth === undefined) depth = dirs.length - 1; // fichier rangé seul : pas de dossiers de classement repris
      }
      const coKey = key(q.get('SELECT name FROM companies WHERE id = ?', req.user.company_id)?.name || '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ')[0] || '';
      // Dossier qui ressemble à une personne sans fiche (« Prénom NOM » dans « Archive ») : retenu pour la suite
      let orphanDir = null;
      for (let i = dirs.length - 1; !found && !opts.company_folder && i >= 0; i--) {
        if (genericDir(dirs[i], coKey)) continue;
        const m = matchEmployee(emps, dirs[i].replace(/[_\-.]+/g, ' '));
        if (m) { found = { ...m, method: `dossier « ${dirs[i]} »` }; depth = i; break; }
        if (!orphanDir && personDir([dirs[i]], coKey)) orphanDir = dirs[i];
      }
      // Ce document est dans le dossier de cette personne : un autre nom lu dans le fichier ou le texte (tuteur, responsable,
      // signataire) ne le donne pas à quelqu'un d'autre, sauf si ce nom est celui du dossier (faute de frappe, nom d'usage)
      const fitsOrphan = (f) => !orphanDir || !f || Boolean(matchEmployee([f.emp], orphanDir.replace(/[_\-.]+/g, ' ')));
      const clean = filename.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\-.]+/g, ' ');
      if (!found && !opts.company_folder) { found = matchEmployee(emps, clean); if (!fitsOrphan(found)) found = null; }
      if (!found && !opts.company_folder) { const g = gluedName(emps, clean); if (g && fitsOrphan({ emp: g })) found = { emp: g, method: 'nom du fichier' }; }
      // Document de l'entreprise (livret d'accueil, charte, règlement, plan de formation, DSN…) : rangé dans « Documents de l'entreprise »
      if (!found) {
        // Prudence : un document signé ou rangé dans le dossier d'une personne reste personnel (jamais exposé à tous)
        const t0 = mime === 'application/pdf' ? await textOf(buf, mime) : '';
        // Bulletin, contrat, RIB, arrêt… : document personnel, même si son texte cite la convention collective ou le règlement
        const personal = !opts.company_folder && (personDir(dirs, coKey) || /\bsigne|\bnom du salarie|\bpour (m|mme|monsieur|madame)\b/.test(key(filename)) || personalReason(filename, t0));
        const companyFolder = opts.company_folder || (personal ? null : DocEnt.folderFor(filename, dirs.join('/'), t0));
        if (companyFolder) {
          let r;
          try { r = DocEnt.storeFile({ q, vaultPath, encryptBuffer, token }, req.user.company_id, companyFolder, filename, buf, req.user.id); } catch { r = { stored: false, reason: 'Rangement impossible dans les documents de l\'entreprise' }; }
          if (r.stored) audit(req, 'import.document_entreprise', { id: r.id, folder: r.folder });
          return { ...r, reason: r.stored ? `Documents de l'entreprise › ${r.folder}` : r.reason, filename, path: relPath, company: true, folder: r.folder || companyFolder, visibility: DocEnt.defaultVisibility(r.folder || companyFolder, q, req.user.company_id), document_id: undefined, company_doc_id: r.id };
        }
      }
      // Ni dossier ni nom de fichier : le nom écrit dans le document (ou lu sur le scan) désigne la personne
      if (!found && !opts.company_folder) {
        let t0 = ''; try { t0 = await textOf(buf, mime); } catch { t0 = ''; }
        found = await personInContent(req.user.company_id, emps, buf, mime, t0);
        if (!fitsOrphan(found)) found = null;
        if (found) depth = dirs.length - 1;
      }
      if (!found) {
        // Dossier qui ressemble à une personne (« Quentin HIVANOHE ») : proposé pour créer la fiche (stagiaire, ancien salarié…)
        const g = personDir(dirs, coKey);
        // (jamais pour un dossier qui peut contenir des documents personnels : scans, vrac, bulletins, contrats, stages…)
        const personalDir = /bulletin|paie|salaire|salari|contrat|avenant|arret|scan|vrac|divers|personnel|dossier|\brh\b|stag|apprenti|recrut|candidat|medic|mutuelle|sortie|entree|embauche|telecharg|download|bureau|desktop/.test(key(`${dirs.join(' ')} ${filename}`));
        if (!g && !opts.employee_id && dirs.length && !personalDir && !staffContainer(req.user.company_id, dirs)) {
          // Rien n'indique une personne (dossier « VEHICULES », « FICHES DE POSTE »…) : rangé dans les documents de
          // l'entreprise, dans le même dossier que dans le Drive, visible des administrateurs seulement
          let folder = dirs.map((x) => x.replace(/[\\<>:"|?*\u0000-\u001f]/g, '').trim()).filter(Boolean).join('/') || 'Import Drive';
          let r; try { folder = DocEnt.adminFolder(q, req.user.company_id, folder); r = DocEnt.storeFile({ q, vaultPath, encryptBuffer, token }, req.user.company_id, folder, filename, buf, req.user.id); } catch { r = { stored: false }; }
          if (r.stored || r.duplicate) return { ...r, reason: r.stored ? `Documents de l'entreprise › ${r.folder} (comme dans le Drive)` : r.reason, filename, path: relPath, company: true, folder: r.folder || folder, visibility: DocEnt.defaultVisibility(r.folder || folder, q, req.user.company_id) };
        }
        return ({ stored: false, filename, path: relPath, reason: 'Salarié non reconnu (ni le dossier ni le nom du fichier) : choisissez-le.', ...(g ? { person: g.name, person_depth: g.depth, person_first: g.first_name, person_last: g.last_name } : {}) });
      }
      let emp = found.emp;
      // Contrôle : le nom du fichier désigne clairement une autre personne (nom et prénom, ou matricule) que le
      // dossier où il se trouve → non rangé, à vérifier (évite un document glissé dans le dossier d'un collègue)
      if (/^dossier/.test(found.method || '')) {
        const byFile = matchEmployee(emps, clean);
        // Le nom du fichier et un dossier plus haut désignent la même personne (« Alice NATIVEL/…/Alice NATIVEL - arrêt.pdf ») : ils l'emportent
        const upper = byFile && byFile.emp.id !== emp.id ? dirs.findIndex((d) => matchEmployee([byFile.emp], d.replace(/[_\-.]+/g, ' '))) : -1;
        if (upper >= 0 && ['nom et prénom', 'matricule'].includes(byFile.method)) { found = { emp: byFile.emp, method: `dossier « ${dirs[upper]} » et nom du fichier` }; depth = upper; emp = found.emp; }
        else if (byFile && byFile.emp.id !== emp.id && ['nom et prénom', 'matricule'].includes(byFile.method)) {
          return ({ stored: false, filename, path: relPath, employee_id: byFile.emp.id, reason: `Le nom du fichier désigne ${empName(byFile.emp)} (${byFile.method}), mais il se trouve dans le dossier de ${empName(emp)} : non rangé, à vérifier puis à déposer en choisissant le bon salarié.` });
        }
      }
      const hash = sha(buf);
      const dup = q.get('SELECT id, title FROM documents WHERE employee_id = ? AND sha256 = ?', emp.id, hash);
      if (dup) return ({ stored: false, duplicate: true, filename, path: relPath, employee_id: emp.id, employee: `${capFirst(emp.first_name)} ${String(emp.last_name).toUpperCase()}`, reason: `Déjà dans son coffre-fort (« ${dup.title} »)` });
      const text = await textOf(buf, mime);
      const low = key(`${clean} ${dirs.slice(depth + 1).join(' ')}`);
      // Type : le nom du fichier d'abord, puis l'en-tête du document, et seulement en dernier le nom du dossier
      // (un livret d'accueil rangé dans « Contrats et avenants » reste un livret d'accueil)
      const kind = opts.kind || kindOfName(clean) || TEXT_WORDS.find(([, re]) => re.test(key(text.slice(0, 800))))?.[0] || kindOfName(dirs.slice(depth + 1).join(' ')) || 'autre';
      // Mois : pour un bulletin, la période écrite sur le bulletin fait foi ; sinon nom du fichier, puis dossiers
      let period = (kind === 'bulletin' && text ? findPeriod(text) : null) || periodInName(clean) || periodInName(dirs.slice(depth + 1).join(' '));
      if (!period && kind === 'bulletin' && text) period = periodInText(text);
      // Bulletin : le nom et le matricule écrits dessus font foi (évite un bulletin rangé dans le mauvais dossier)
      if (kind === 'bulletin' && text && found.method !== 'choisi') {
        const m = matchPage(text, emps);
        if (m.employee_id && !m.ambiguous && m.employee_id !== emp.id) {
          const other = emps.find((e) => e.id === m.employee_id);
          return ({ stored: false, filename, path: relPath, employee_id: other.id, reason: `Bulletin de ${empName(other)} (${m.method === 'matricule' ? 'matricule' : 'nom'} lu sur le bulletin), trouvé dans le dossier de ${empName(emp)} : non rangé, à vérifier puis à déposer en choisissant le bon salarié.` });
        }
      }
      if (kind === 'bulletin' && text) saveMatricule(req.user.company_id, emp.id, (() => { const m = matchPage(text, emps); return m.employee_id === emp.id ? m.matricule : null; })());
      // Sous-dossiers sous le dossier du salarié : conservés dans son coffre-fort
      const keepTree = keepsTree(req.user.company_id);
      let sub = driveSub(dirs, depth);
      // Bulletins : toujours dans « Bulletins de paie / année » ; un dossier d'origine qui ne fait que nommer le type
      // de document (« PAIE », « Contrats »…) n'est pas recréé, le rangement automatique par type s'en charge
      // (sauf si l'entreprise a choisi de garder exactement l'arborescence de son Drive)
      // Bulletins : toujours rassemblés dans « Bulletins de paie / année » (un seul dossier, quel que soit le nom dans le Drive)
      if (kind === 'bulletin' || (!keepTree && sub && !sub.includes('/') && KIND_WORDS.find(([, re]) => re.test(key(sub)))?.[0] === kind)) sub = null;
      // Le nom du fichier est conservé tel quel (sans l'extension pour l'intitulé)
      const original = filename.normalize('NFC');
      // Bulletin de paie dont le mois est connu : renommé « Paie avril 2026 » (le nom d'origine reste dans le journal)
      const title = kind === 'bulletin' && period ? paieTitle(period) : (original.replace(/\.[a-z0-9]{2,5}$/i, '').trim().slice(0, 200) || 'Document importé');
      const id = storeDocument(req, emp.id, kind, period, title, buf, { notify: false }); // reprise d'historique : pas de notification
      q.run('UPDATE documents SET mime = ?, folder = COALESCE(?, folder), original_name = ?, imported = 1 WHERE id = ?', mime, sub, original.slice(0, 250), id);
      const filled = mime === 'application/pdf' ? await fillFromDocument(emp, kind, buf, low) : [];
      if (CONTRACT_KINDS.includes(kind) && text) {
        saveContractRead({ id, company_id: req.user.company_id, employee_id: emp.id, kind }, readContract(text, kind), 'texte');
        filled.push(...syncContractDates(emp.id).map((x) => `${x} (lu dans le contrat, à vérifier)`));
      }
      if (text) { const sd = q.get('SELECT id, title, sha256 FROM documents WHERE id = ?', id); filled.push(...fillFiche(q.get('SELECT * FROM employees WHERE id = ?', emp.id), kind, text, low, { id, title: sd?.title, sha: sd?.sha256 })); }
      // Coordonnées personnelles vides : complétées depuis une fiche d'embauche, un CV ou un contrat
      if (text && PERSO_SRC.test(`${low} ${kind}`.replace('fiche_poste', ''))) {
        try {
          const cx = persoContext(req.user.company_id), me = cx.emps.find((x) => x.id === emp.id);
          const hk = /embauche|renseignement|fiche/.test(low) ? 'fiche' : kind === 'cv' || /\bcv\b|curriculum/.test(low) ? 'cv' : 'contrat';
          const set = me ? fillPerso(me, text, hk, cx) : [];
          if (set.length) filled.push(`coordonnées personnelles : ${set.join(', ')} (lu dans le document, à vérifier)`);
        } catch { /* lecture impossible : rien n'est modifié */ }
      }
      // Informations lues dans le contenu : classification, formation SST, entretien professionnel
      const today = new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10);
      const fresh = q.get('SELECT * FROM employees WHERE id = ?', emp.id);
      if (['bulletin', 'contrat', 'avenant'].includes(kind) && !fresh.classification) {
        const cl = classificationIn(text);
        if (cl) { q.run('UPDATE employees SET classification = ? WHERE id = ?', cl, emp.id); filled.push(`classification « ${cl} » (lue dans le document, à vérifier)`); }
      }
      const when = datesIn(`${low.replace(/\s/g, '/')} ${text}`, today)[0] || null;
      if ((kind === 'formation' || kind === 'diplome') && /\bsst\b|sauveteur secouriste/.test(`${low} ${key(text)}`)) {
        if (!fresh.sst_trained) q.run('UPDATE employees SET sst_trained = 1 WHERE id = ?', emp.id);
        if (!q.get("SELECT 1 FROM employee_records WHERE employee_id = ? AND kind = 'training' AND category IN ('sst','mac_sst') AND COALESCE(date, '') = ?", emp.id, when || '')) {
          insertRecord(req.user.company_id, emp.id, { kind: 'training', title: 'Sauveteur secouriste du travail (SST)', category: 'sst', status: 'ok', date: when, document_id: id }, req.user.id);
          filled.push(`formation SST${when ? ` du ${when.split('-').reverse().join('/')}` : ''} ajoutée au Suivi RH`);
        }
      }
      if (kind === 'entretien' && when && !q.get("SELECT 1 FROM employee_records WHERE employee_id = ? AND kind = 'interview' AND date = ?", emp.id, when)) {
        insertRecord(req.user.company_id, emp.id, { kind: 'interview', title: 'Entretien professionnel', category: 'professionnel', date: when, document_id: id }, req.user.id);
        filled.push(`entretien professionnel du ${when.split('-').reverse().join('/')} ajouté au Suivi RH (à vérifier)`);
      }
      audit(req, 'import.fichier', { employee_id: emp.id, kind, method: found.method, mime, filled: filled.length });
      if (kind === 'dpae') { try { await dpaeFromDocs(req.user.company_id, emp.id); } catch { /* lecture facultative */ } }
      return ({ stored: true, filename, path: relPath, document_id: id, employee: `${capFirst(emp.first_name)} ${String(emp.last_name).toUpperCase()}`, employee_id: emp.id, kind, folder: sub, method: found.method, filled });
  }
  try { db.exec(`CREATE TABLE IF NOT EXISTS import_log (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, batch TEXT, filename TEXT, path TEXT, size INTEGER,
    result TEXT, reason TEXT, employee_id INTEGER, document_id INTEGER, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')))`); } catch { /* déjà présente */ }
  // Numéro d'un document supprimé repris par un nouveau document : les anciennes lignes du journal sont « débranchées »
  // (numéro passé en négatif) pour ne jamais relier le nouveau document au chemin d'un autre fichier
  try { db.exec(`CREATE TRIGGER IF NOT EXISTS import_log_id_reuse AFTER INSERT ON documents BEGIN
    UPDATE import_log SET document_id = -NEW.id WHERE document_id = NEW.id; END`); } catch { /* base en lecture */ }
  const logResult = (req, batch, r, size) => q.run('INSERT INTO import_log (company_id, batch, filename, path, size, result, reason, employee_id, document_id, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
    req.user.company_id, batch, String(r.filename || '').slice(0, 200), String(r.path || '').slice(0, 500), size || null,
    r.stored ? 'range' : r.duplicate ? 'doublon' : /non reconnu/.test(r.reason || '') ? 'a_rattacher' : /Format/.test(r.reason || '') ? 'refuse' : 'erreur', r.reason || null, r.employee_id || null, r.document_id || null, req.user.id);

  /**
   * Remise à zéro des documents importés (pour recommencer une reprise) : retire du coffre-fort
   * les documents repris par import, ou tous les documents si demandé. Les documents signés
   * électroniquement sont des preuves et restent en place. Confirmation écrite obligatoire.
   */
  // Documents importés avant que l'import ne les marque : retrouvés par l'historique (même salarié, même minute)
  const markOld = (c) => q.run(`UPDATE documents SET imported = 1 WHERE company_id = ? AND imported = 0 AND (action IS NULL OR action_done_at IS NULL)
    AND EXISTS (SELECT 1 FROM audit_log a WHERE a.company_id = documents.company_id AND a.action IN ('import.fichier', 'import.document', 'payslips.import', 'payslips.deposit')
      AND (json_extract(a.detail, '$.employee_id') = documents.employee_id OR a.action LIKE 'payslips.%')
      AND ABS(julianday(a.at) - julianday(documents.uploaded_at)) * 86400 <= 120)`, c);
  app.get('/api/import/documents', auth, role('admin'), (req, res) => {
    const c = req.user.company_id;
    markOld(c);
    // Autres structures administrées par ce compte qui ont aussi des documents (suppression société par société)
    const others = q.all(`SELECT co.id, co.name, (SELECT COUNT(*) FROM documents d WHERE d.company_id = co.id) AS n FROM memberships m JOIN companies co ON co.id = m.company_id
      WHERE m.user_id = ? AND m.role = 'admin' AND co.id <> ?`, req.user.id, c).filter((x) => x.n > 0);
    res.json({ company: q.get('SELECT name FROM companies WHERE id = ?', c)?.name, others,
      imported: q.get('SELECT COUNT(*) AS n FROM documents WHERE company_id = ? AND (imported = 1 OR id IN (SELECT document_id FROM import_log WHERE company_id = ? AND document_id IS NOT NULL))', c, c).n,
      all: q.get('SELECT COUNT(*) AS n FROM documents WHERE company_id = ?', c).n,
      signed: q.get("SELECT COUNT(*) AS n FROM documents WHERE company_id = ? AND action = 'sign' AND action_done_at IS NOT NULL", c).n,
    });
  });
  app.post('/api/import/documents/supprimer', auth, role('admin'), express.json(), (req, res) => {
    const c = req.user.company_id;
    if (String(req.body?.confirm || '').trim().toUpperCase() !== 'SUPPRIMER') throw bad('Tapez SUPPRIMER pour confirmer');
    const scope = req.body?.scope === 'tous' ? 'tous' : 'importes';
    const empId = req.body?.employee_id ? Number(req.body.employee_id) : null; // un seul salarié (depuis le coffre-fort)
    if (empId && !q.get('SELECT 1 FROM employees WHERE id = ? AND company_id = ?', empId, c)) throw bad('Salarié inconnu');
    markOld(c);
    const docs = q.all(`SELECT id, storage_key, employee_id FROM documents WHERE company_id = ? AND NOT (action = 'sign' AND action_done_at IS NOT NULL)
      ${scope === 'tous' ? '' : 'AND (imported = 1 OR id IN (SELECT document_id FROM import_log WHERE company_id = ? AND document_id IS NOT NULL))'}${empId ? ' AND employee_id = ?' : ''}`,
      ...(scope === 'tous' ? [c] : [c, c]), ...(empId ? [empId] : []));
    const kept = q.get(`SELECT COUNT(*) AS n FROM documents WHERE company_id = ? AND action = 'sign' AND action_done_at IS NOT NULL${empId ? ' AND employee_id = ?' : ''}`, c, ...(empId ? [empId] : [])).n;
    db.exec('BEGIN');
    try {
      if (scope === 'tous' && !empId) { try { q.run('DELETE FROM vault_folders WHERE company_id = ?', c); } catch { /* table absente */ } }
      for (const d of docs) {
        // Lignes du Suivi RH créées par l'import à partir de ce document (SST, entretien) : retirées avec lui
        q.run("DELETE FROM employee_records WHERE document_id = ? AND ((kind = 'training' AND category = 'sst') OR (kind = 'interview' AND category = 'professionnel'))", d.id);
        q.run('DELETE FROM documents WHERE id = ?', d.id);
      }
      if (req.body?.journal !== false && !empId) q.run('DELETE FROM import_log WHERE company_id = ?', c);
      for (const d of docs) q.run('DELETE FROM doc_ai_reads WHERE document_id = ?', d.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    for (const d of docs) { try { fs.rmSync(vaultPath(d.storage_key), { force: true }); } catch { /* fichier déjà absent */ } }
    // Tout recommencer : corbeille vidée, fichiers écartés et dernier compte rendu oubliés, et sur demande les documents de l'entreprise
    let ent = 0;
    if (scope === 'tous' && !empId) {
      for (const t of q.all('SELECT id, storage_key FROM document_trash WHERE company_id = ?', c)) {
        if (t.storage_key && !q.get('SELECT 1 FROM documents WHERE storage_key = ?', t.storage_key)) { try { fs.rmSync(vaultPath(t.storage_key), { force: true }); } catch { /* déjà absent */ } }
        q.run('DELETE FROM document_trash WHERE id = ?', t.id);
      }
      q.run('DELETE FROM import_dismissed WHERE company_id = ?', c);
      q.run('DELETE FROM repair_reports WHERE company_id = ?', c);
      if (req.body?.entreprise) {
        for (const d of q.all('SELECT id, storage_key FROM company_docs WHERE company_id = ?', c)) {
          try { fs.rmSync(vaultPath(d.storage_key), { force: true }); } catch { /* déjà absent */ }
          q.run('DELETE FROM company_docs WHERE id = ?', d.id); ent++;
        }
      }
    }
    // Option : salaires remplis automatiquement à partir des documents (lecture ou IA) vidés aussi, pour repartir de zéro
    let cleared = 0, ibans = 0;
    if (req.body?.fiches && !empId) {
      // IBAN lus dans les documents et jamais vérifiés : effacés aussi (les salariés les indiquent depuis leur espace)
      ibans = Number(q.run('UPDATE employees SET iban_enc = NULL, bic = NULL, iban_changed_at = NULL WHERE company_id = ? AND iban_enc IS NOT NULL AND iban_checked_at IS NULL', c).changes);
    }
    if (req.body?.fiches) {
      cleared = Number(q.run(`UPDATE employees SET base_salary_cents = NULL, base_salary_src = NULL WHERE company_id = ? AND base_salary_src IS NOT NULL
        AND json_extract(base_salary_src, '$.how') IN ('lecture', 'ia')${empId ? ' AND id = ?' : ''}`, c, ...(empId ? [empId] : [])).changes);
    }
    audit(req, 'import.purge', { scope, employee_id: empId, deleted: docs.length, kept_signed: kept, salaries_cleared: cleared, ibans_cleared: ibans, company_docs: ent });
    res.json({ company_docs: ent, deleted: docs.length, kept_signed: kept, salaries_cleared: cleared, ibans_cleared: ibans, remaining: q.get(`SELECT COUNT(*) AS n FROM documents WHERE company_id = ?${empId ? ' AND employee_id = ?' : ''}`, c, ...(empId ? [empId] : [])).n });
  });

  // ---------- Vérification du classement des bulletins (d'après leur contenu) ----------
  const readCache = new Map(); // empreinte du fichier -> texte lu (évite de relire un PDF déjà analysé)
  async function bulletinText(d) {
    if (readCache.has(d.sha256)) return readCache.get(d.sha256);
    let text = '';
    try {
      const buf = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
      if ((d.mime || 'application/pdf') === 'application/pdf' || buf.slice(0, 4).toString() === '%PDF') text = await textOf(buf, 'application/pdf');
    } catch { text = null; }
    if (readCache.size > 3000) readCache.clear();
    readCache.set(d.sha256, text);
    return text;
  }
  /** Matricule lu enregistré sur la fiche s'il manque et n'appartient à personne d'autre. */
  function saveMatricule(companyId, empId, mat) {
    if (!mat) return false;
    const e = q.get('SELECT matricule FROM employees WHERE id = ?', empId);
    if (!e || e.matricule) return false;
    if (q.all('SELECT matricule FROM employees WHERE company_id = ? AND matricule IS NOT NULL', companyId).some((x) => norm(x.matricule) === norm(mat))) return false;
    q.run('UPDATE employees SET matricule = ? WHERE id = ?', mat, empId);
    return true;
  }
  const empName = (e) => (e ? `${capFirst(e.first_name)} ${String(e.last_name).toUpperCase()}` : '?');
  async function checkBulletins(req, fix) {
    const companyId = req.user.company_id;
    const emps = q.all('SELECT id, first_name, last_name, matricule, active, start_date, end_date, exit_date, hors_effectif FROM employees WHERE company_id = ?', companyId);
    const byId = new Map(emps.map((e) => [e.id, e]));
    const docs = q.all("SELECT id, employee_id, period, title, original_name, storage_key, sha256, mime, COALESCE(place_ok, 0) AS place_ok FROM documents WHERE company_id = ? AND kind = 'bulletin' ORDER BY employee_id, period", companyId);
    const problems = []; let fixed = 0, matricules = 0, unreadable = 0;
    for (const d of docs) {
      const text = await bulletinText(d);
      if (!text || !text.trim()) { unreadable++; continue; }
      const m = matchPage(text, emps);
      const cPeriod = findPeriod(text) || periodInText(text, !!d.period); // mois déjà connu : seule une indication claire le remplace
      const cur = byId.get(d.employee_id);
      const sure = m.employee_id && !m.ambiguous;
      const issues = [];
      if (sure && m.employee_id !== d.employee_id) issues.push({ type: 'salarie', text: `rangé chez ${empName(cur)}, mais le bulletin est celui de ${empName(byId.get(m.employee_id))} (${m.method === 'matricule' ? 'matricule' : 'nom et prénom'} lus sur le bulletin)` });
      // Choix déjà fait par l'administrateur (bulletin rangé à la main chez l'une des fiches possibles) : plus rien à signaler
      if (!m.employee_id && m.ambiguous && !(d.place_ok && (m.candidates || []).includes(d.employee_id))) issues.push({ type: 'homonyme', text: 'plusieurs fiches portent le nom lu sur ce bulletin : choisissez la bonne fiche', candidates: (m.candidates || []).map((id) => ({ id, name: empName(byId.get(id)) })) });
      if (cPeriod && cPeriod !== d.period) issues.push({ type: 'mois', text: `classé en ${d.period ? paieTitle(d.period).slice(5) : 'mois inconnu'}, mais le bulletin indique ${paieTitle(cPeriod).slice(5)}` });
      const owner = sure ? m.employee_id : d.employee_id;
      if (fix) {
        if (sure && m.employee_id !== d.employee_id) q.run('UPDATE documents SET employee_id = ? WHERE id = ?', m.employee_id, d.id);
        if (cPeriod && cPeriod !== d.period) q.run('UPDATE documents SET period = ?, title = ? WHERE id = ?', cPeriod, paieTitle(cPeriod) + (/remis en papier/.test(d.title || '') ? ' (remis en papier)' : ''), d.id);
        if (issues.some((x) => x.type !== 'homonyme')) fixed++;
        if (sure && saveMatricule(companyId, owner, m.matricule)) matricules++;
      } else if (sure && m.matricule && !byId.get(owner)?.matricule) matricules++;
      if (issues.length) problems.push({ document_id: d.id, title: d.title, employee: empName(cur), employee_id: d.employee_id, issues });
    }
    if (fix && fixed) audit(req, 'bulletins.verification', { fixed, matricules });
    // Après correction : doublons (même salarié, même mois) et mois manquants
    const after = q.all("SELECT employee_id, period, COUNT(*) AS n FROM documents WHERE company_id = ? AND kind = 'bulletin' AND period IS NOT NULL GROUP BY employee_id, period", companyId);
    // Chaque exemplaire est listé avec le nom d'origine de son fichier : un reçu pour solde de tout compte ou une
    // attestation France Travail rangés par erreur en bulletin se reconnaissent ainsi avant toute suppression
    const duplicates = after.filter((x) => x.n > 1).map((x) => ({ employee: empName(byId.get(x.employee_id)), employee_id: x.employee_id, period: x.period, label: paieTitle(x.period).slice(5), n: x.n,
      files: q.all("SELECT id, title, original_name, uploaded_at, storage_key, mime FROM documents WHERE company_id = ? AND kind = 'bulletin' AND employee_id = ? AND period = ? ORDER BY id", companyId, x.employee_id, x.period) }));
    // Même contenu lu (deux exports du même bulletin, « (1) », « 2 »…) : signalé, la copie peut être retirée sans rien perdre
    for (const g of duplicates) {
      const texts = [];
      for (const f of g.files) {
        let t = '';
        try { if ((f.mime || 'application/pdf') === 'application/pdf') t = key(await textOf(decryptBuffer(fs.readFileSync(vaultPath(f.storage_key))), 'application/pdf')).replace(/[^a-z0-9]/g, ''); } catch { /* illisible */ }
        texts.push(t); delete f.storage_key; delete f.mime;
      }
      g.same_text = texts.length > 1 && texts[0].length > 200 && texts.every((t) => t === texts[0]);
    }
    const periods = [...new Set(after.map((x) => x.period))].sort();
    const last = periods.at(-1);
    const missing = [];
    // Premier bulletin de chaque salarié : avant lui, un mois « manquant » vient presque toujours d'une date d'entrée
    // fausse sur la fiche (reprise d'un ancien contrat, d'un stage…). Ces mois ne sont pas comptés manquants mais
    // signalés à part (date d'entrée à vérifier).
    const first = new Map(); for (const x of after) if (!first.has(x.employee_id) || x.period < first.get(x.employee_id)) first.set(x.employee_id, x.period);
    const entryCheck = new Map();
    if (last) {
      const have = new Set(after.map((x) => `${x.employee_id}:${x.period}`));
      for (let i = 0; i < 6; i++) {
        const dt = new Date(Date.UTC(Number(last.slice(0, 4)), Number(last.slice(5)) - 1 - i, 1)); const p = dt.toISOString().slice(0, 7);
        if (!periods.includes(p)) continue; // mois sans aucun bulletin déposé : pas encore traité
        const absent = emps.filter((e) => !e.hors_effectif && !isIntern(e) && !bogus(e) && e.start_date && e.start_date.slice(0, 7) <= p && !((e.exit_date || (!e.active && e.end_date)) && (e.exit_date || e.end_date).slice(0, 7) < p) && !have.has(`${e.id}:${p}`));
        for (const e of absent.filter((x) => first.has(x.id) && p < first.get(x.id))) entryCheck.set(e.id, { employee_id: e.id, name: empName(e), start_date: e.start_date, first_slip: first.get(e.id), first_label: paieTitle(first.get(e.id)).slice(5) });
        const names = absent.filter((x) => !(first.has(x.id) && p < first.get(x.id))).map(empName);
        if (names.length) missing.push({ period: p, label: paieTitle(p).slice(5), names });
      }
    }
    // Fichiers de bulletins déposés à l'import mais jamais rangés (salarié non reconnu, refusé, erreur) : dernier essai de chaque fichier
    const tried = q.all(`SELECT l.filename, l.path, l.result, l.reason, l.created_at FROM import_log l WHERE l.company_id = ? AND l.id IN (SELECT MAX(id) FROM import_log WHERE company_id = ? GROUP BY filename, path)
      AND l.result NOT IN ('range', 'doublon') ORDER BY l.id DESC LIMIT 500`, companyId, companyId)
      .filter((l) => /bulletin|paie|salaire/i.test(`${l.filename} ${l.path}`))
      .filter((l) => !q.get('SELECT 1 FROM import_log WHERE company_id = ? AND filename = ? AND result IN (\'range\', \'doublon\')', companyId, l.filename))
      .map((l) => ({ filename: l.filename, path: l.path, reason: l.reason, period: periodInName(String(l.filename).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\-.]+/g, ' ')), at: l.created_at }));
    const starts = Object.fromEntries(emps.filter((e) => e.start_date).map((e) => [empName(e), e.start_date]));
    return { checked: docs.length, unreadable, problems, duplicates, missing, starts, entry_check: [...entryCheck.values()], not_filed: tried, matricules, fixed: fix ? fixed : 0 };
  }
  app.get('/api/import/bulletins/verifier', auth, role('admin'), async (req, res, next) => { try { res.json(await checkBulletins(req, false)); } catch (err) { next(err); } });
  app.post('/api/import/bulletins/verifier', auth, role('admin'), async (req, res, next) => { try { await fixFinContrat(req.user.company_id); const r = await checkBulletins(req, true); const n = await renameBulletins(req.user.company_id); res.json({ ...r, renamed: n.renamed }); } catch (err) { next(err); } });

  /**
   * Documents de fin de contrat (reçu pour solde de tout compte, certificat de travail, attestation France Travail)
   * pris à tort pour des bulletins de paie : remis en « Documents de fin de contrat » avec leur nom d'origine
   * (repris du journal des imports). Le nom du fichier fait foi ; à défaut, pour deux « bulletins » du même mois
   * chez la même personne, l'en-tête du document est lu.
   */
  async function fixFinContrat(companyId) {
    const docs = q.all("SELECT id, employee_id, period, title, original_name, folder, mime, storage_key FROM documents WHERE company_id = ? AND kind = 'bulletin'", companyId);
    const per = new Map();
    for (const d of docs) if (d.period) per.set(`${d.employee_id}|${d.period}`, (per.get(`${d.employee_id}|${d.period}`) || 0) + 1);
    const noExt = (x) => String(x).replace(/\.[a-z0-9]{2,5}$/i, '').trim();
    const fixed = [];
    for (const d of docs) {
      let logs = [];
      try { logs = q.all('SELECT filename FROM import_log WHERE company_id = ? AND document_id = ? AND filename IS NOT NULL ORDER BY id', companyId, d.id).map((l) => l.filename); } catch { /* journal absent */ }
      const names = [...logs, d.original_name, d.title].filter(Boolean);
      const nk = (nm) => key(nm).replace(/[_\-.]+/g, ' ');
      let hit = names.find((nm) => FIN_CONTRAT.test(nk(nm))), newKind = 'fin_contrat';
      if (!hit) { hit = names.find((nm) => ARRET.test(nk(nm))); if (hit) newKind = 'arret'; }
      let title = hit ? noExt(hit).slice(0, 200) : null;
      if (!title && d.period && per.get(`${d.employee_id}|${d.period}`) > 1 && (d.mime || 'application/pdf') === 'application/pdf') {
        try {
          const head = key((await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf')).slice(0, 500));
          if (!/bulletin de (paie|salaire)/.test(head)) {
            if (/solde de tout compte/.test(head)) title = 'Reçu pour solde de tout compte';
            else if (/certificat de travail/.test(head)) title = 'Certificat de travail';
            else if (/attestation (d.)?employeur|france travail|pole emploi/.test(head)) title = 'Attestation employeur France Travail';
            else if (/avis d.?arret de travail|arret de travail|certificat medical/.test(head)) { title = 'Arrêt de travail'; newKind = 'arret'; }
          }
          if (!title) {
            // Texte lisible (pas un scan) sans aucune ligne de paie : ce n'est pas un bulletin (attestation de salaire, courrier…)
            const full = key(await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf'));
            if (full.length > 300 && !/net a payer|net paye|net imposable|salaire de base|cotisations? salariales?|total brut|brut fiscal/.test(full)) {
              const orig = logs[0] || (d.original_name && !/^Paie /.test(d.original_name) ? d.original_name : null);
              const k = /attestation de salaire/.test(full) ? 'attestation' : 'autre';
              q.run('UPDATE documents SET kind = ?, period = NULL, title = ?, original_name = COALESCE(?, original_name) WHERE id = ?', k, orig ? noExt(orig).slice(0, 200) : 'Document à vérifier (pas un bulletin)', orig, d.id);
              fixed.push({ id: d.id, title: orig || 'Document à vérifier' });
              continue;
            }
          }
        } catch { /* fichier illisible */ }
      }
      if (!title) continue;
      const original = logs[0] || (d.original_name && !/^Paie /.test(d.original_name) ? d.original_name : null);
      if (logs[0] && !hit) title = noExt(logs[0]).slice(0, 200) || title; // nom d'origine du fichier, s'il est connu
      const folder = d.folder && /paie|bulletin|salaire/.test(key(d.folder)) ? null : d.folder;
      // Un arrêt garde son mois (utile pour le retrouver) ; un document de fin de contrat n'en a pas
      q.run('UPDATE documents SET kind = ?, period = ?, title = ?, original_name = COALESCE(?, original_name), folder = ? WHERE id = ?', newKind, newKind === 'arret' ? d.period : null, title, original, folder, d.id);
      fixed.push({ id: d.id, title });
    }
    return fixed;
  }
  /**
   * Documents rangés chez le gérant / un dirigeant parce que son nom (sa signature) était dans le texte, alors que
   * ni le dossier du Drive ni le nom du fichier ne le désignent : déplacés dans les documents de l'entreprise, dans
   * le même dossier que dans le Drive (administrateurs seulement). Ses propres bulletins et documents signés restent.
   */
  function rehomeSignerDocs(companyId) {
    let n = 0;
    for (const e of q.all('SELECT * FROM employees WHERE company_id = ?', companyId).filter(isSigner)) {
      for (const d of q.all(`SELECT d.*, (SELECT l.path FROM import_log l WHERE l.company_id = d.company_id AND l.document_id = d.id AND l.filename = d.original_name ORDER BY l.id DESC LIMIT 1) AS lpath
          FROM documents d WHERE d.company_id = ? AND d.employee_id = ? AND d.imported = 1 AND d.kind <> 'bulletin' AND NOT (d.action = 'sign' AND d.action_done_at IS NOT NULL)`, companyId, e.id)) {
        if (!d.lpath) continue;
        const parts = String(d.lpath).split('/'), file = parts.pop();
        if (parts.some((x) => matchEmployee([e], x.replace(/[_\-.]+/g, ' ')))) continue; // dans son dossier : c'est bien à lui
        const byName = matchEmployee([e], file.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\-.]+/g, ' '));
        if (byName && byName.method === 'nom et prénom') continue; // fichier à son nom
        let buf; try { buf = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))); } catch { continue; }
        let folder = parts.map((x) => x.replace(/[\\<>:"|?*\u0000-\u001f]/g, '').trim()).filter(Boolean).join('/') || 'Import Drive';
        let r; try { folder = DocEnt.adminFolder(q, companyId, folder); r = DocEnt.storeFile({ q, vaultPath, encryptBuffer, token }, companyId, folder, d.original_name || file, buf, null); } catch { r = { stored: false }; }
        if (!r.stored && !r.duplicate) continue;
        fs.rmSync(vaultPath(d.storage_key), { force: true });
        q.run('DELETE FROM documents WHERE id = ?', d.id); n++;
      }
    }
    return n;
  }
  /** Documents rangés dans les documents de l'entreprise faute de salarié reconnu (ou parce que le gérant les avait seulement
   *  signés), mais tombés dans un dossier ouvert aux salariés : remis en « administrateurs seulement ». */
  function secureCompanyFallback(companyId) {
    let n = 0;
    const drive = new Set(q.all("SELECT filename FROM import_log WHERE company_id = ? AND result = 'range' AND document_id IS NULL AND reason LIKE '%(comme dans le Drive)%'", companyId)
      .map((l) => String(l.filename).normalize('NFC').replace(/\.[a-z0-9]{2,5}$/i, '').trim().slice(0, 160)));
    for (const d of q.all('SELECT id, folder, title, uploaded_by FROM company_docs WHERE company_id = ?', companyId)) {
      if (d.uploaded_by != null && !drive.has(d.title)) continue;
      if (DocEnt.defaultVisibility(d.folder, q, companyId) === 'admin') continue;
      const f = DocEnt.adminFolder(q, companyId, d.folder);
      if (f !== d.folder) q.run('UPDATE company_docs SET folder = ? WHERE id = ?', f, d.id);
      n++;
    }
    return n;
  }
  /** Documents importés rangés chez une autre personne que celle du dossier du Drive (le document de « Rachelle » chez
   *  « Loïc », souvent parce que le nom du tuteur ou du responsable était écrit dedans).
   *  - Le dossier du Drive nomme un autre salarié qui a une fiche : le document y est remis tout seul.
   *  - Le dossier nomme une personne sans fiche : proposé (créer sa fiche et y ranger ses documents, ou laisser).
   *  Jamais touchés : bulletins (rangés d'après le nom écrit sur le bulletin), documents signés, choix faits à la main. */
  function wrongPerson(companyId) {
    const out = { moved: [], orphans: [] };
    const co = q.get('SELECT name FROM companies WHERE id = ?', companyId)?.name || '';
    const coKey = key(co).replace(/[^a-z0-9]+/g, ' ').trim().split(' ')[0] || '';
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', companyId).filter((e) => !bogus(e));
    const byId = new Map(emps.map((e) => [e.id, e]));
    const groups = new Map();
    const rows = q.all(`SELECT d.id, d.employee_id, d.title, d.uploaded_at,
        (SELECT l.path FROM import_log l WHERE l.company_id = d.company_id AND l.document_id = d.id AND l.filename = d.original_name ORDER BY l.id DESC LIMIT 1) AS lpath
      FROM documents d WHERE d.company_id = ? AND d.imported = 1 AND d.kind <> 'bulletin' AND COALESCE(d.place_ok, 0) = 0
        AND NOT (d.action = 'sign' AND d.action_done_at IS NOT NULL)`, companyId);
    for (const d of rows) {
      const owner = byId.get(d.employee_id);
      if (!owner || !d.lpath) continue;
      const dirs = String(d.lpath).split('/').slice(0, -1).filter((x) => !genericDir(x, coKey));
      const clean = (x) => x.replace(/[_\-.]+/g, ' ');
      if (dirs.some((x) => matchEmployee([owner], clean(x)))) continue; // dans un dossier à son nom : à sa place
      const chosen = q.get(`SELECT 1 FROM audit_log WHERE company_id = ? AND action = 'import.fichier' AND json_extract(detail, '$.employee_id') = ?
        AND json_extract(detail, '$.method') = 'choisi' AND ABS(julianday(at) - julianday(?)) * 86400 <= 120`, companyId, owner.id, d.uploaded_at);
      if (chosen) continue; // salarié choisi à la main lors de l'import
      let target = null, orphan = null;
      for (let i = dirs.length - 1; i >= 0 && !target && !orphan; i--) {
        const m = matchEmployee(emps, clean(dirs[i]));
        if (m && m.emp.id !== owner.id && m.method === 'nom et prénom') target = m.emp;
        else if (!m && personDir([dirs[i]], coKey)) orphan = dirs[i];
      }
      if (target) {
        q.run('UPDATE documents SET employee_id = ? WHERE id = ?', target.id, d.id);
        out.moved.push({ id: d.id, title: d.title, from: empName(owner), to: empName(target), folder: dirs[dirs.length - 1] });
      } else if (orphan) {
        const g = groups.get(orphan) || { folder: orphan, ...splitName(orphan.replace(/[_.]+/g, ' ').trim()), docs: [] };
        g.docs.push({ id: d.id, title: d.title, employee: empName(owner), employee_id: owner.id });
        groups.set(orphan, g);
      }
    }
    out.orphans = [...groups.values()].map((g) => ({ folder: g.folder, first: g.first_name, last: g.last_name, docs: g.docs }));
    if (out.moved.length) console.log(`[rangement] société ${companyId} : ${out.moved.length} document(s) remis dans le dossier de la personne nommée dans le Drive`);
    return out;
  }
  /** Document des « Documents de l'entreprise » remis dans le coffre-fort d'un salarié (type et mois relus). */
  async function companyDocToEmployee(companyId, d, emp, userId = null) {
    const buf = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
    const mime = d.ext === 'pdf' ? 'application/pdf' : d.ext === 'jpg' ? 'image/jpeg' : d.ext === 'png' ? 'image/png' : 'application/octet-stream';
    let text = ''; if (mime === 'application/pdf') { try { text = await textOf(buf, mime); } catch { text = ''; } }
    const label = d.title.replace(/[_\-.]+/g, ' ');
    const kind = kindOfName(label) || TEXT_WORDS.find(([, re]) => re.test(key(text.slice(0, 800))))?.[0] || 'autre';
    const period = (kind === 'bulletin' && text ? findPeriod(text) : null) || periodInName(label) || (kind === 'bulletin' && text ? periodInText(text) : null);
    const dup = q.get('SELECT id FROM documents WHERE employee_id = ? AND sha256 = ?', emp.id, d.sha256);
    let docId = dup?.id;
    if (!dup) {
      docId = storeDocument({ user: { company_id: companyId, id: userId, employee_id: null } }, emp.id, kind, period, kind === 'bulletin' && period ? paieTitle(period) : d.title, buf, { notify: false });
      q.run('UPDATE documents SET mime = ?, original_name = ?, imported = 1 WHERE id = ?', mime, `${d.title}.${d.ext}`.slice(0, 250), docId);
    }
    fs.rmSync(vaultPath(d.storage_key), { force: true });
    q.run('DELETE FROM company_docs WHERE id = ?', d.id);
    return docId;
  }
  /** Documents de salariés (dossiers « Archive », « DISCIPLINA Nord »…) rangés par erreur dans les documents de l'entreprise :
   *  remis chez le salarié nommé par le dossier ou le nom du fichier ; sinon proposés (créer la fiche, choisir le salarié). */
  async function staffDocsBack(companyId) {
    const out = { moved: [], left: [] };
    const co = q.get('SELECT name FROM companies WHERE id = ?', companyId)?.name || '';
    const coKey = key(co).replace(/[^a-z0-9]+/g, ' ').trim().split(' ')[0] || '';
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', companyId).filter((e) => !bogus(e));
    const drive = new Set(q.all("SELECT filename FROM import_log WHERE company_id = ? AND result = 'range' AND document_id IS NULL AND reason LIKE '%(comme dans le Drive)%'", companyId)
      .map((l) => String(l.filename).normalize('NFC').replace(/\.[a-z0-9]{2,5}$/i, '').trim().slice(0, 160)));
    for (const d of q.all('SELECT * FROM company_docs WHERE company_id = ?', companyId)) {
      if (d.uploaded_by != null && !drive.has(d.title)) continue;
      const dirs = d.folder.replace(/^Direction \(confidentiel\)\//, '').split('/');
      if (!staffContainer(companyId, dirs)) continue;
      let emp = null;
      for (let i = dirs.length - 1; i >= 0 && !emp; i--) { if (genericDir(dirs[i], coKey)) continue; const m = matchEmployee(emps, dirs[i].replace(/[_\-.]+/g, ' ')); if (m && m.method === 'nom et prénom') emp = m.emp; }
      if (!emp) { const m = matchEmployee(emps, d.title.replace(/[_\-.]+/g, ' ')); if (m && m.method === 'nom et prénom') emp = m.emp; }
      if (emp) {
        try { const id = await companyDocToEmployee(companyId, d, emp); out.moved.push({ id, title: d.title, employee: empName(emp) }); } catch { /* fichier illisible */ }
      } else {
        const pd = personDir(dirs, coKey);
        out.left.push({ id: d.id, title: d.title, folder: d.folder, first: pd?.first_name || null, last: pd?.last_name || null });
      }
    }
    return out;
  }
  app.post('/api/docs-entreprise/vers-salarie', auth, role('admin'), async (req, res, next) => {
    try {
      const b = req.body || {}, c = req.user.company_id;
      const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Boolean).slice(0, 500);
      if (!ids.length) throw bad('Aucun document');
      let emp = b.employee_id ? q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', Number(b.employee_id), c) : null;
      if (!emp && b.first_name && b.last_name) {
        const first = capFirst(String(b.first_name).trim().slice(0, 60)), last = String(b.last_name).trim().slice(0, 60).toUpperCase();
        emp = q.all('SELECT * FROM employees WHERE company_id = ?', c).find((x) => norm(`${x.first_name} ${x.last_name}`) === norm(`${first} ${last}`));
        if (!emp) emp = q.get('SELECT * FROM employees WHERE id = ?', createFiche(req, { first_name: first, last_name: last, statut: 'ancien' }).id);
      }
      if (!emp) throw bad('Choisissez le salarié');
      let n = 0;
      for (const id of ids) { const d = q.get('SELECT * FROM company_docs WHERE id = ? AND company_id = ?', id, c); if (d) { await companyDocToEmployee(c, d, emp, req.user.id); n++; } }
      audit(req, 'docs_entreprise.vers_salarie', { employee_id: emp.id, n });
      res.json({ employee_id: emp.id, moved: n });
    } catch (err) { next(err); }
  });
  /** Type des documents importés recalculé d'après le nom du fichier (avant : le nom du dossier passait en premier). */
  function retypeFromNames(companyId) {
    let n = 0;
    const manual = new Set(q.all("SELECT detail FROM audit_log WHERE company_id = ? AND action = 'document.rename'", companyId).map((x) => { try { return JSON.parse(x.detail).id; } catch { return null; } }));
    for (const d of q.all("SELECT id, kind, title, original_name FROM documents WHERE company_id = ? AND imported = 1 AND kind <> 'bulletin'", companyId)) {
      if (manual.has(d.id)) continue;
      const k = kindOfName(String(d.original_name || d.title || '').replace(/\.[a-z0-9]{2,5}$/i, ''));
      if (k && k !== d.kind && k !== 'bulletin') { q.run('UPDATE documents SET kind = ? WHERE id = ?', k, d.id); n++; }
    }
    return n;
  }
  /** Bulletins dont l'intitulé a été remplacé par « Paie mois année » avant que le nom d'origine soit conservé : nom d'origine repris du journal. */
  function restoreOriginalNames(companyId) {
    let n = 0;
    try {
      for (const d of q.all(`SELECT d.id, (SELECT l.filename FROM import_log l WHERE l.document_id = d.id AND l.company_id = d.company_id AND l.filename IS NOT NULL ORDER BY l.id LIMIT 1) AS filename
          FROM documents d WHERE d.company_id = ? AND d.original_name LIKE 'Paie %'`, companyId)) {
        if (d.filename && !/^Paie /.test(d.filename)) { q.run('UPDATE documents SET original_name = ? WHERE id = ?', d.filename.slice(0, 250), d.id); n++; }
      }
    } catch { /* journal absent */ }
    return n;
  }
  /** L'entreprise garde-t-elle exactement les dossiers et sous-dossiers de son Drive ? */
  const keepsTree = (companyId) => Boolean(q.get('SELECT import_keep_tree AS k FROM companies WHERE id = ?', companyId)?.k);
  /** Sous-dossiers sous le dossier du salarié, tels qu'ils sont dans le Drive. */
  const driveSub = (dirs, depth) => dirs.slice(depth + 1).map((x) => x.replace(/[\\<>:"|?*\u0000-\u001f]/g, '').trim().slice(0, 60)).filter(Boolean).slice(0, 6).join('/') || null;
  /**
   * Remet chaque document importé dans les sous-dossiers qu'il avait dans le Drive (chemin gardé dans le journal des
   * imports), sous le dossier qui porte le nom du salarié. Documents déposés à la main ou classés à la main : pas touchés.
   */
  function applyDriveTree(companyId) {
    const emps = new Map(q.all('SELECT * FROM employees WHERE company_id = ?', companyId).map((e) => [e.id, e]));
    let n = 0;
    for (const d of q.all(`SELECT d.id, d.employee_id, d.kind, d.folder, (SELECT l.path FROM import_log l WHERE l.company_id = d.company_id AND l.document_id = d.id AND l.result = 'range' ORDER BY l.id DESC LIMIT 1) AS path
        FROM documents d WHERE d.company_id = ? AND d.imported = 1`, companyId)) {
      if (!d.path) continue;
      const dirs = String(d.path).split('/').slice(0, -1);
      const emp = emps.get(d.employee_id); if (!emp) continue;
      let depth = -1;
      for (let i = dirs.length - 1; i >= 0 && depth < 0; i--) if (matchEmployee([emp], dirs[i].replace(/[_\-.]+/g, ' '))) depth = i;
      if (depth < 0) continue; // salarié reconnu au nom du fichier, pas au dossier : pas de sous-dossier sûr
      const sub = d.kind === 'bulletin' ? null : driveSub(dirs, depth); // bulletins : toujours « Bulletins de paie / année »
      if ((sub || null) !== (d.folder || null)) { q.run('UPDATE documents SET folder = ? WHERE id = ?', sub, d.id); n++; }
    }
    return n;
  }
  app.get('/api/import/arborescence', auth, role('admin'), (req, res) => res.json({ keep: keepsTree(req.user.company_id) }));
  app.post('/api/import/arborescence', auth, role('admin'), (req, res) => {
    const keep = Boolean(req.body?.keep);
    q.run('UPDATE companies SET import_keep_tree = ? WHERE id = ?', keep ? 1 : 0, req.user.company_id);
    const moved = keep ? applyDriveTree(req.user.company_id) : refileBulletins(req.user.company_id, true);
    audit(req, 'import.arborescence', { keep, moved });
    res.json({ keep, moved });
  });
  /**
   * Renommage des bulletins « Paie mois année », avec toutes les sources possibles :
   *  - documents classés « bulletin », et documents restés en « autre » / « attestation » dans un dossier de paie
   *    (« Bulletins », « Fiches de salaire », « PAIE 2025 »…) qui ont l'air d'un bulletin ;
   *  - jamais un document de fin de contrat (solde de tout compte, certificat de travail, France Travail) ni un arrêt :
   *    ceux-là gardent leur nom d'origine et sont remis dans leur type ;
   *  - mois lu dans le bulletin, sinon dans le nom d'origine, le nom du fichier importé, puis les dossiers du Drive.
   * Ce qui reste sans mois lisible est rendu avec son identifiant pour être complété à la main.
   */
  async function renameBulletins(companyId) {
    const PAYSLIP = /net a payer|net paye|net imposable|salaire de base|cotisations? salariales?|total brut|brut fiscal|bulletin de (paie|salaire)/;
    const PAYDIR = /paie|bulletin|salaire|\bbp\b/;
    const logOf = (id) => { try { return q.get("SELECT filename, path FROM import_log WHERE company_id = ? AND document_id = ? ORDER BY id DESC LIMIT 1", companyId, id) || {}; } catch { return {}; } };
    const docs = q.all(`SELECT d.id, d.kind, d.title, d.original_name, d.folder, d.period, d.mime, d.storage_key, d.employee_id, e.first_name, e.last_name
      FROM documents d LEFT JOIN employees e ON e.id = d.employee_id
      WHERE d.company_id = ? AND (d.kind = 'bulletin' OR d.kind IN ('autre', 'attestation'))`, companyId);
    let renamed = 0, made = 0; const missing = [], kept = [];
    const nk = (x) => key(x).replace(/[_\-.]+/g, ' ');
    for (const d of docs) {
      const lg = logOf(d.id);
      const names = [d.original_name, lg.filename, d.title].filter(Boolean);
      const dirs = String(lg.path || '').split('/').slice(0, -1).reverse(); // du plus profond au plus haut
      const inPayDir = PAYDIR.test(nk(d.folder || '')) || dirs.some((x) => PAYDIR.test(nk(x)));
      if (d.kind !== 'bulletin' && !inPayDir) continue;
      if (d.kind === 'bulletin' && /^Paie /.test(d.title || '') && d.period) continue; // déjà fait
      // Fin de contrat ou arrêt d'après le nom : jamais renommé, remis dans son type avec son nom d'origine
      const fin = names.find((n) => FIN_CONTRAT.test(nk(n))), arr = !fin && names.find((n) => ARRET.test(nk(n)));
      if (fin || arr) {
        if (d.kind === 'bulletin') {
          const orig = names.find((n) => !/^Paie /.test(n));
          q.run('UPDATE documents SET kind = ?, period = ?, title = COALESCE(?, title) WHERE id = ?', fin ? 'fin_contrat' : 'arret', fin ? null : d.period, orig ? orig.replace(/\.[a-z0-9]{2,5}$/i, '').slice(0, 200) : null, d.id);
        }
        kept.push({ id: d.id, name: d.original_name || d.title, why: fin ? 'fin de contrat' : 'arrêt de travail' });
        continue;
      }
      let text = '';
      if ((d.mime || 'application/pdf') === 'application/pdf') { try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf'); } catch { text = ''; } }
      const head = key(text.slice(0, 600));
      if (/solde de tout compte|certificat de travail|attestation (d.)?employeur/.test(head) && !/bulletin de (paie|salaire)/.test(head)) {
        if (d.kind === 'bulletin') q.run("UPDATE documents SET kind = 'fin_contrat', period = NULL WHERE id = ?", d.id);
        kept.push({ id: d.id, name: d.original_name || d.title, why: 'fin de contrat (lu dans le document)' });
        continue;
      }
      // Document « autre » d'un dossier de paie : bulletin seulement s'il en a l'air (contenu, ou nom avec un mois)
      if (d.kind !== 'bulletin') {
        if (/attestation de salaire|mutuelle|dispense|acompte|virement|journal de paie|livre de paie|recapitulatif/.test(`${head} ${names.map(nk).join(' ')}`)) continue;
        const looks = PAYSLIP.test(key(text)) || names.some((n) => /bulletin|fiche de paie|\bbp\b/.test(nk(n))) || (!text.trim() && names.some((n) => periodInName(nk(n))));
        if (!looks) continue;
      }
      let period = (text && (findPeriod(text) || periodInText(text, true))) || null;
      for (const n of names) if (!period && !/^Paie /.test(n)) period = periodInName(nk(n.replace(/\.[a-z0-9]{2,5}$/i, '')));
      if (!period) period = d.period;
      for (const x of dirs) if (!period) period = periodInName(nk(x));
      if (!period && text) period = periodInText(text);
      if (d.kind !== 'bulletin') { q.run("UPDATE documents SET kind = 'bulletin' WHERE id = ?", d.id); made++; }
      if (!period) { missing.push({ id: d.id, name: d.original_name || d.title, employee: d.first_name ? empName(d) : null }); continue; }
      // Seul l'intitulé change : le nom d'origine du fichier est conservé
      q.run('UPDATE documents SET period = ?, title = ? WHERE id = ?', period, paieTitle(period), d.id);
      renamed++;
    }
    return { renamed, made_bulletin: made, kept, missing };
  }
  // Au démarrage : tous les bulletins renommés « Paie mois année » et rattachés à leur mois (en arrière-plan)
  setTimeout(async () => {
    try {
      for (const c of q.all("SELECT DISTINCT company_id FROM documents WHERE kind = 'bulletin'")) { await fixFinContrat(c.company_id); restoreOriginalNames(c.company_id); }
      for (const c of q.all("SELECT DISTINCT company_id FROM documents WHERE kind = 'bulletin' AND (period IS NULL OR title NOT LIKE 'Paie %')")) await renameBulletins(c.company_id);
    } catch { /* base fermée */ }
  }, 4000).unref();
  app.post('/api/import/bulletins/renommer', auth, role('admin'), async (req, res, next) => {
    try { const r = await renameBulletins(req.user.company_id); audit(req, 'import.bulletins_renommes', { renamed: r.renamed, missing: r.missing.length }); res.json(r); } catch (err) { next(err); }
  });

  /**
   * Vérification complète des documents d'une entreprise, avec correction de tout ce qui est sûr :
   * documents restés sur une fiche masquée (vers la fiche en poste du même nom), bulletins rangés chez la mauvaise
   * personne ou au mauvais mois (le contenu du bulletin fait foi), intitulés « Paie mois année ». Ce qui demande une
   * décision (homonymes, doublons, fichiers jamais rangés) est listé. Le compte rendu est conservé pour l'affichage.
   */
  try { db.exec('CREATE TABLE IF NOT EXISTS repair_reports (company_id INTEGER PRIMARY KEY, at TEXT NOT NULL, report TEXT NOT NULL)'); } catch { /* déjà présente */ }
  // Fichiers du journal des imports que l'administrateur a écartés (inutiles, ou retirés volontairement) : plus listés
  db.exec(`CREATE TABLE IF NOT EXISTS import_dismissed (company_id INTEGER NOT NULL, filename TEXT NOT NULL, by_user INTEGER, at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (company_id, filename))`);
  require('../lib/corbeille').ensure(db);
  app.post('/api/import/ecarter', auth, role('admin'), (req, res) => {
    const names = (Array.isArray(req.body?.filenames) ? req.body.filenames : []).map((x) => String(x).slice(0, 500)).filter(Boolean).slice(0, 1000);
    if (!names.length) throw bad('Aucun fichier');
    for (const n of names) {
      if (req.body.undo) q.run('DELETE FROM import_dismissed WHERE company_id = ? AND filename = ?', req.user.company_id, n);
      else q.run('INSERT OR IGNORE INTO import_dismissed (company_id, filename, by_user) VALUES (?,?,?)', req.user.company_id, n, req.user.id);
    }
    // Compte rendu affiché mis à jour sans tout relire
    const row = q.get('SELECT report FROM repair_reports WHERE company_id = ?', req.user.company_id);
    if (row && !req.body.undo) {
      const rep = JSON.parse(row.report); const set = new Set(names);
      rep.left.never = (rep.left.never || []).filter((x) => !set.has(x.filename)); rep.left.lost = (rep.left.lost || []).filter((x) => !set.has(x.filename));
      rep.left.dismissed = (rep.left.dismissed || 0) + names.length;
      q.run('UPDATE repair_reports SET report = ? WHERE company_id = ?', JSON.stringify(rep), req.user.company_id);
    }
    audit(req, req.body.undo ? 'import.fichiers_remis' : 'import.fichiers_ecartes', { n: names.length });
    res.json({ ok: true, n: names.length });
  });
  app.get('/api/import/ecartes', auth, role('admin'), (req, res) => res.json(q.all('SELECT filename, at FROM import_dismissed WHERE company_id = ? ORDER BY at DESC', req.user.company_id)));
  /** Bulletins rangés dans un dossier repris de l'import (« PAIE », « Bulletins 2025 »…) : remis dans « Bulletins de paie / année ». */
  function refileBulletins(companyId, force = false) {
    const keep = !force && keepsTree(companyId); // arborescence du Drive gardée : seuls les bulletins sont rassemblés
    let n = 0;
    for (const d of q.all("SELECT id, kind, folder, imported FROM documents WHERE company_id = ? AND folder IS NOT NULL AND folder <> ''", companyId)) {
      const f = key(d.folder);
      if (d.kind === 'bulletin') {
        if (!d.imported && !/paie|bulletin|salaire/.test(f)) continue; // dossier choisi à la main : on n'y touche pas
      } else if (keep || !d.imported || d.folder.includes('/') || KIND_WORDS.find(([, re]) => re.test(f))?.[0] !== d.kind) continue;
      // Autres documents importés : un dossier d'origine qui ne fait que nommer leur type (« CONTRATS ») → dossier prévu
      q.run('UPDATE documents SET folder = NULL WHERE id = ?', d.id); n++;
    }
    return n;
  }
  /** DPAE classées par erreur (souvent en « médecine du travail », car l'accusé URSSAF cite le service de santé au travail) : reclassées.
   *  Si la date de visite médicale de la fiche avait été lue dans cette DPAE, elle est effacée pour être ressaisie. */
  async function fixDpae(companyId) {
    const out = { reclassed: 0, medical_cleared: [] };
    for (const d of q.all("SELECT id, employee_id, kind, title, original_name, mime, storage_key FROM documents WHERE company_id = ? AND kind IN ('medecine', 'autre', 'attestation', 'contrat')", companyId)) {
      let isDpae = /\bdpae\b|declaration prealable/.test(key(`${d.title} ${d.original_name || ''}`)), text = '';
      if ((d.mime || 'application/pdf') === 'application/pdf' && (isDpae || d.kind === 'medecine' || d.kind === 'autre')) {
        try { text = key(await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf')); } catch { /* illisible */ }
        if (!isDpae && /declaration prealable a l.?embauche/.test(text.slice(0, 3000))) isDpae = true;
      }
      if (!isDpae) continue;
      q.run("UPDATE documents SET kind = 'dpae' WHERE id = ?", d.id); out.reclassed++;
      if (d.kind !== 'medecine') continue;
      const e = q.get('SELECT id, first_name, last_name, medical_visit_date FROM employees WHERE id = ?', d.employee_id);
      const other = q.get("SELECT 1 FROM documents WHERE employee_id = ? AND kind = 'medecine'", d.employee_id);
      const dates = [...text.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](20\d{2})\b/g)].map((m) => `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`);
      if (e?.medical_visit_date && !other && dates.includes(e.medical_visit_date)) {
        q.run('UPDATE employees SET medical_visit_date = NULL WHERE id = ?', e.id);
        out.medical_cleared.push(empName(e));
      }
    }
    return out;
  }
  /** DPAE rangée dans le dossier du salarié : la DPAE est notée « faite » sur sa fiche (plus de rappel « DPAE à faire »).
   *  Date : celle lue dans le document (la plus récente avant le jour d'embauche), sinon le jour d'embauche. */
  async function dpaeFromDocs(companyId, employeeId = null) {
    const done = [];
    const rows = q.all(`SELECT d.id, d.title, d.original_name, d.mime, d.storage_key, d.kind, e.id AS emp_id, e.first_name, e.last_name, e.start_date
      FROM documents d JOIN employees e ON e.id = d.employee_id
      WHERE d.company_id = ? AND e.dpae_done_at IS NULL ${employeeId ? 'AND e.id = ?' : ''}
        AND (d.kind = 'dpae' OR lower(d.title) LIKE '%dpae%' OR lower(COALESCE(d.original_name, '')) LIKE '%dpae%')
      ORDER BY d.id DESC`, companyId, ...(employeeId ? [employeeId] : []));
    const seen = new Set();
    for (const d of rows) {
      if (seen.has(d.emp_id)) continue;
      let text = '';
      if ((d.mime || 'application/pdf') === 'application/pdf') { try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf'); } catch { text = ''; } }
      if (d.kind !== 'dpae' && !/\bdpae\b|declaration prealable/.test(key(`${d.title} ${d.original_name || ''} ${text.slice(0, 2000)}`))) continue;
      const dates = [...String(text).matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](20\d{2})\b/g)].map((m) => `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`)
        .filter((x) => !Number.isNaN(Date.parse(x)));
      const limit = d.start_date || '9999-12-31';
      // La date d'embauche est aussi écrite sur la DPAE : la déclaration est la date la plus récente avant elle (sinon le jour même)
      const before = dates.filter((x) => x < limit).sort();
      const today = new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10);
      let when = before.pop() || d.start_date || today;
      if (when > today) when = today;
      q.run('UPDATE employees SET dpae_done_at = ?, dpae_doc_id = COALESCE(dpae_doc_id, ?) WHERE id = ? AND dpae_done_at IS NULL', when, d.id, d.emp_id);
      seen.add(d.emp_id); done.push(empName(d));
    }
    return done;
  }
  ctx.dpaeFromDocs = dpaeFromDocs;
  // Au démarrage : correction en arrière-plan, notée dans le compte rendu de vérification du coffre-fort
  setTimeout(async () => {
    try {
      for (const c of q.all('SELECT id FROM companies')) {
        const r = await fixDpae(c.id);
        if (!r.reclassed) continue;
        const row = q.get('SELECT report FROM repair_reports WHERE company_id = ?', c.id);
        const rep = row ? JSON.parse(row.report) : { at: new Date().toISOString(), checked: 0, fixed: { moved_from_hidden: 0, bulletins: 0, renamed: 0, refiled: 0 }, left: { homonyms: [], duplicates: [], missing: [], hidden: [], lost: [], never: [], no_month: [], no_matricule: [] } };
        rep.fixed.dpae = (rep.fixed.dpae || 0) + r.reclassed;
        rep.medical_to_check = [...new Set([...(rep.medical_to_check || []), ...r.medical_cleared])];
        q.run('INSERT INTO repair_reports (company_id, at, report) VALUES (?,?,?) ON CONFLICT(company_id) DO UPDATE SET report = excluded.report', c.id, rep.at, JSON.stringify(rep));
      }
    } catch { /* base fermée */ }
  }, 6000).unref();
  // ---------- Coordonnées personnelles lues dans les documents (fiche d'embauche, CV, contrat, avenant) ----------
  const persoOf = (enc) => { if (!enc) return {}; try { return JSON.parse(decrypt(enc)) || {}; } catch { return {}; } };
  const PERSO_SRC = /embauche|renseignement|fiche (salarie|personnel|individuelle|signaletique)|\bcv\b|curriculum|contrat|avenant/;
  function persoContext(companyId) {
    const emps = q.all('SELECT id, first_name, last_name, email_pro, phone_pro, perso_enc FROM employees WHERE company_id = ?', companyId);
    const users = q.all('SELECT u.email FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.company_id = ?', companyId).map((u) => u.email);
    const c = q.get('SELECT * FROM companies WHERE id = ?', companyId) || {};
    return { emps, company: c.name, domains: companyDomains([...emps.map((e) => e.email_pro), ...users, c.email]), phones: [c.phone, ...emps.map((e) => e.phone_pro)].filter(Boolean), addr: [c.address].filter(Boolean) };
  }
  /** Complète les coordonnées perso vides d'un salarié à partir du texte d'un document. Rien n'est remplacé. */
  function fillPerso(emp, text, kindHint, cx) {
    const p = persoOf(emp.perso_enc);
    const got = extractPerso(text, { first: emp.first_name, last: emp.last_name, kind: kindHint, domains: cx.domains, excludePhones: cx.phones, excludeText: cx.addr, company: cx.company });
    const set = [];
    if (got.email && !p.email && !cx.emps.some((o) => o.id !== emp.id && (o.email_pro === got.email || persoOf(o.perso_enc).email === got.email))) { p.email = got.email; set.push('e-mail'); }
    if (got.phone && !p.phone) { p.phone = got.phone; set.push('téléphone'); }
    if (got.address && !p.address && !p.city) { p.address = got.address; p.postal_code = got.postal_code; p.city = got.city; set.push('adresse'); }
    if (set.length) { q.run('UPDATE employees SET perso_enc = ? WHERE id = ?', encrypt(JSON.stringify(p)), emp.id); emp.perso_enc = q.get('SELECT perso_enc FROM employees WHERE id = ?', emp.id).perso_enc; }
    return set;
  }
  /** Pour toute l'entreprise : adresses pro rangées par erreur en « perso » remises en pro, puis coordonnées perso complétées depuis les documents. */
  async function persoFromDocs(companyId, onlyEmployee = null) {
    const cx = persoContext(companyId), moved = [], filled = [];
    for (const e of cx.emps) {
      if (onlyEmployee && e.id !== onlyEmployee) continue;
      const p = persoOf(e.perso_enc);
      if (p.email && isCompanyDomain(domainOf(p.email), cx.domains, cx.company)) {
        if (!e.email_pro) q.run('UPDATE employees SET email_pro = ? WHERE id = ?', p.email, e.id);
        delete p.email;
        q.run('UPDATE employees SET perso_enc = ? WHERE id = ?', Object.keys(p).length ? encrypt(JSON.stringify(p)) : null, e.id);
        e.perso_enc = q.get('SELECT perso_enc FROM employees WHERE id = ?', e.id).perso_enc;
        moved.push(empName(e));
      }
    }
    const docs = q.all(`SELECT id, employee_id, kind, title, original_name, mime, storage_key, uploaded_at FROM documents WHERE company_id = ? ${onlyEmployee ? 'AND employee_id = ?' : ''}
      AND kind IN ('contrat', 'avenant', 'cv', 'autre', 'attestation', 'fiche_poste') ORDER BY uploaded_at DESC`, companyId, ...(onlyEmployee ? [onlyEmployee] : []));
    // Fiche de renseignements et CV d'abord (les plus sûrs), puis contrats et avenants, du plus récent au plus ancien
    const hint = (d) => { const t = key(`${d.title} ${d.original_name || ''}`); return /embauche|renseignement|fiche/.test(t) && d.kind !== 'fiche_poste' ? 'fiche' : d.kind === 'cv' || /\bcv\b|curriculum/.test(t) ? 'cv' : ['contrat', 'avenant'].includes(d.kind) || /contrat|avenant/.test(t) ? 'contrat' : null; };
    const rank = { fiche: 0, cv: 1, contrat: 2 };
    const list = docs.map((d) => ({ ...d, h: hint(d) })).filter((d) => d.h).sort((a, b) => rank[a.h] - rank[b.h]);
    for (const d of list) {
      const e = cx.emps.find((x) => x.id === d.employee_id); if (!e) continue;
      const p = persoOf(e.perso_enc); if (p.email && p.phone && p.address) continue;
      let text = '';
      try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), d.mime || 'application/pdf'); } catch { continue; }
      if (!text) continue;
      const set = fillPerso(e, text, d.h, cx);
      if (set.length) filled.push({ employee: empName(e), employee_id: e.id, fields: set, source: d.title });
    }
    return { moved, filled };
  }
  app.post('/api/employees/perso-depuis-documents', auth, role('admin'), async (req, res, next) => {
    try {
      const r = await persoFromDocs(req.user.company_id, req.body?.employee_id ? Number(req.body.employee_id) : null);
      audit(req, 'employees.perso_documents', { moved: r.moved.length, filled: r.filled.length });
      res.json(r);
    } catch (err) { next(err); }
  });
  // Au démarrage : pour chaque entreprise, en arrière-plan
  setTimeout(async () => { try { for (const c of q.all('SELECT id FROM companies')) await persoFromDocs(c.id); } catch { /* base fermée */ } }, 9000).unref();

  // ---------- Fiche salarié complétée depuis les documents : brut de base, IBAN ----------
  const companyIbans = (companyId) => { try { const c = q.get('SELECT iban_enc FROM companies WHERE id = ?', companyId); return c?.iban_enc ? [decrypt(c.iban_enc)] : []; } catch { return []; } };
  /** Remplit le brut de base et l'IBAN s'ils sont vides. L'IBAN lu est marqué « à confirmer » avant tout virement. */
  /** Même fichier dans le coffre-fort de plusieurs salariés (note, grille, modèle) : ce n'est pas un document personnel. */
  const sharedDoc = (companyId, sha) => Boolean(sha) && (q.get('SELECT COUNT(DISTINCT employee_id) AS n FROM documents WHERE company_id = ? AND sha256 = ?', companyId, sha)?.n || 0) > 1;
  const setGross = (emp, g, src) => {
    q.run('UPDATE employees SET base_salary_cents = ?, base_salary_src = ? WHERE id = ?', Math.round(g * 100), JSON.stringify(src || {}), emp.id);
    emp.base_salary_cents = Math.round(g * 100);
  };
  function fillFiche(emp, kind, text, low = '', src = null) {
    const out = [];
    if (!emp || !text) return out;
    if (emp.base_salary_cents == null && ['bulletin', 'contrat', 'avenant'].includes(kind) && !(src && sharedDoc(emp.company_id, src.sha))) {
      const g = grossFrom(text, kind);
      if (g) { setGross(emp, g, { doc_id: src?.id || null, title: src?.title || null, how: 'lecture' }); out.push(`salaire de base ${g.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € brut (lu dans le document, à vérifier)`); }
    }
    if (!emp.iban_enc && (kind === 'rib' || /\brib\b|releve d.?identite bancaire|coordonnees bancaires|\biban\b/.test(low))) {
      const iban = ibanFrom(text, companyIbans(emp.company_id));
      if (iban && !nameOnDoc(text, emp)) {
        out.push(`RIB ${maskIban(iban)} ignoré : il n'est pas au nom de ${emp.first_name} ${emp.last_name} (le salarié indiquera son compte dans son espace)`);
      } else if (iban) {
        q.run("UPDATE employees SET iban_enc = ?, iban_changed_at = datetime('now'), iban_checked_at = datetime('now') WHERE id = ?", encrypt(iban), emp.id); emp.iban_enc = 'x';
        out.push(`IBAN ${maskIban(iban)} (lu sur le RIB à son nom)`);
      }
    }
    return out;
  }
  /**
   * Toutes les fiches de l'entreprise complétées à partir des documents déjà rangés : visite médicale, mutuelle,
   * droit à l'image, brut de base (bulletin le plus récent, sinon avenant, sinon contrat), IBAN (RIB), coordonnées perso.
   * Rien n'est remplacé : seules les cases vides sont remplies.
   */
  async function ficheFromDocs(companyId) {
    const filled = [];
    const add = (e, fields, source) => { if (fields.length) filled.push({ employee: empName(e), employee_id: e.id, fields, source }); };
    const docs = q.all(`SELECT id, employee_id, kind, title, original_name, mime, storage_key, period, uploaded_at, sha256 FROM documents WHERE company_id = ?
      ORDER BY CASE kind WHEN 'bulletin' THEN 0 WHEN 'avenant' THEN 1 WHEN 'contrat' THEN 2 ELSE 3 END, COALESCE(period, '') DESC, uploaded_at DESC`, companyId);
    for (const e of q.all('SELECT * FROM employees WHERE company_id = ?', companyId)) {
      const mine = docs.filter((d) => d.employee_id === e.id);
      const kindOf = (d) => { const t = key(`${d.title} ${d.original_name || ''}`); return d.kind !== 'autre' && d.kind !== 'attestation' ? d.kind : /\brib\b|releve d.?identite bancaire|coordonnees bancaires|\biban\b/.test(t) ? 'rib' : /mutuelle|dispense|complementaire sante|refus d.?adhesion/.test(t) ? 'mutuelle' : /medecin|visite|aptitude/.test(t) ? 'medecine' : d.kind; };
      const need = () => { const x = q.get('SELECT * FROM employees WHERE id = ?', e.id); return { x, med: !x.medical_visit_date, mut: x.mutuelle === 'a_traiter' || (x.mutuelle === 'dispense' && !x.mutuelle_proof), img: !x.image_rights, gross: x.base_salary_cents == null, iban: !x.iban_enc }; };
      for (const d of mine) {
        const n = need(), k = kindOf(d);
        const useful = (k === 'medecine' && n.med) || (k === 'mutuelle' && n.mut) || (k === 'droit_image' && n.img) || (['bulletin', 'contrat', 'avenant'].includes(k) && n.gross) || (k === 'rib' && n.iban);
        if (!useful || (d.mime && d.mime !== 'application/pdf')) continue;
        let buf; try { buf = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))); } catch { continue; }
        const low = key(`${d.title} ${d.original_name || ''}`);
        const f = [];
        if (['medecine', 'mutuelle', 'droit_image'].includes(k)) f.push(...(await fillFromDocument(n.x, k, buf, low)).filter((x) => !/date à compléter/.test(x)));
        if (['bulletin', 'contrat', 'avenant', 'rib'].includes(k)) { const text = await textOf(buf, 'application/pdf'); f.push(...fillFiche(n.x, k, text, low, { id: d.id, title: d.title, sha: d.sha256 })); }
        add(e, f, d.title);
      }
    }
    filled.push(...(await contractDatesFromDocs(companyId)).filled);
    const perso = await persoFromDocs(companyId);
    for (const p of perso.filled) filled.push({ employee: p.employee, employee_id: p.employee_id, fields: p.fields.map((x) => `coordonnées perso : ${x}`), source: p.source });
    return { filled, moved: perso.moved };
  }
  app.post('/api/employees/completer-depuis-documents', auth, role('admin'), async (req, res, next) => {
    try {
      const r = await ficheFromDocs(req.user.company_id);
      audit(req, 'employees.fiche_documents', { filled: r.filled.length });
      res.json(r);
    } catch (err) { next(err); }
  });
  /**
   * Ce qu'il reste à faire sur les fiches des salariés en poste, case par case, avec la raison pour laquelle
   * ZotRH n'a pas pu la remplir seul : aucun document de ce type, document scanné (photo, sans texte lisible),
   * ou document lu mais l'information n'y figure pas. Chaque ligne dit quoi faire.
   */
  /** Un bulletin, contrat ou avenant digne de ce nom (pas un arrêt de travail ou un certificat rangé au mauvais endroit). */
  const payDoc = (d) => { const t = key(`${d.title} ${d.original_name || ''}`); return !/arret|maladie|certificat|deces|attestation|justificatif|naissance|mariage|ordonnance|cpam|ijss/.test(t) && (d.kind === 'bulletin' || /contrat|\bcdi\b|\bcdd\b|avenant|apprentissage|alternance|professionnalisation|embauche|paie|bulletin/.test(t)); };
  /** Le document porte-t-il le nom de la personne (nom de famille complet + premier prénom, majuscules et accents ignorés) ? */
  function nameOnDoc(text, e) {
    const w = new Set(norm(text).split(' '));
    const last = norm(e.last_name).split(' ').filter((x) => x.length > 1), first = norm(e.first_name).split(' ')[0];
    return last.length > 0 && last.every((x) => w.has(x)) && Boolean(first) && (w.has(first) || w.has(first[0])); // prénom ou son initiale (« L HOARAU »)
  }
  /** IBAN lus dans un document et jamais confirmés : confirmés quand le RIB du coffre-fort est au nom du salarié et porte cet IBAN. */
  async function autoIbans(companyId) {
    const { normalizeIban } = require('../lib/iban');
    let n = 0;
    for (const e of q.all('SELECT * FROM employees WHERE company_id = ? AND iban_enc IS NOT NULL AND iban_checked_at IS NULL', companyId)) {
      let iban; try { iban = normalizeIban(decrypt(e.iban_enc)); } catch { continue; }
      for (const d of q.all("SELECT id, mime, storage_key FROM documents WHERE employee_id = ? AND (kind = 'rib' OR lower(title) LIKE '%rib%' OR lower(title) LIKE '%iban%' OR lower(title) LIKE '%bancaire%')", e.id)) {
        let text = ''; try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), d.mime || 'application/pdf'); } catch { continue; }
        if (text.replace(/\s/g, '').toUpperCase().includes(iban) && nameOnDoc(text, e)) { q.run("UPDATE employees SET iban_checked_at = datetime('now') WHERE id = ?", e.id); n++; break; }
      }
    }
    return n;
  }

  // ---------- Informations demandées aux salariés (liste « À compléter » dans leur espace) ----------
  db.exec(`CREATE TABLE IF NOT EXISTS employee_requests (id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, employee_id INTEGER NOT NULL,
    field TEXT NOT NULL, requested_at TEXT NOT NULL DEFAULT (datetime('now')), sent_at TEXT, UNIQUE (employee_id, field))`);
  const ASKABLE = { medical: 'attestation de visite médicale', mutuelle: 'choix pour la mutuelle', mutuelle_proof: 'justificatif de dispense de mutuelle', iban: 'RIB', perso: 'coordonnées personnelles' };
  function askEmployee(companyId, employeeId, field) {
    if (!ASKABLE[field]) return false;
    const r = q.run('INSERT OR IGNORE INTO employee_requests (company_id, employee_id, field) VALUES (?, ?, ?)', companyId, employeeId, field);
    return r.changes > 0;
  }
  ctx.askEmployee = askEmployee;
  app.post('/api/employees/demander', auth, role('admin'), (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : [];
    let n = 0; const who = new Set();
    for (const it of items) {
      const e = q.get('SELECT id FROM employees WHERE id = ? AND company_id = ?', Number(it.employee_id), req.user.company_id);
      if (e && askEmployee(req.user.company_id, e.id, it.field)) { n++; who.add(e.id); }
    }
    for (const id of who) ctx.push?.toEmployee?.(id, { title: 'Votre dossier à compléter', body: 'Le service RH vous demande quelques informations : ouvrez ZotRH, rubrique « À compléter ».', url: '/#/accueil', tag: 'dossier' });
    audit(req, 'employees.demandes', { n });
    res.json({ asked: n, employees: who.size });
  });
  /** Ce que le salarié doit compléter lui-même. */
  app.get('/api/me/a-completer', auth, (req, res) => {
    if (!req.user.employee_id) return res.json({ items: [] });
    const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', req.user.employee_id, req.user.company_id);
    if (!e) return res.json({ items: [] });
    const asked = new Set(q.all('SELECT field FROM employee_requests WHERE employee_id = ?', e.id).map((r) => r.field));
    const sent = new Set(q.all('SELECT field FROM employee_requests WHERE employee_id = ? AND sent_at IS NOT NULL', e.id).map((r) => r.field));
    let perso = {}; try { perso = e.perso_enc ? JSON.parse(decrypt(e.perso_enc)) : {}; } catch { perso = {}; }
    let ibanPending = false; try { ibanPending = Boolean(q.get("SELECT 1 FROM iban_requests WHERE employee_id = ? AND status = 'pending'", e.id)); } catch { /* table absente */ }
    const items = [];
    if (!e.iban_enc && !ibanPending) items.push({ key: 'iban', label: 'Votre RIB', text: 'Indiquez le compte sur lequel votre salaire est versé, avec une photo ou un PDF de votre RIB.', href: '#/mes-coordonnees' });
    if (['email', 'phone', 'address', 'city'].some((k) => !perso[k]) || !e.birth_date) items.push({ key: 'perso', label: 'Vos coordonnées personnelles', text: 'Adresse, téléphone, e-mail personnel et date de naissance : utiles pour vos documents et en cas d\'urgence.', href: '#/mes-coordonnees' });
    if (e.mutuelle === 'a_traiter') items.push({ key: 'mutuelle', label: 'Votre choix pour la mutuelle', text: 'Adhérer à la mutuelle de l\'entreprise, ou demander une dispense avec un justificatif.', href: '#/mutuelle' });
    if (e.mutuelle === 'dispense' && !e.mutuelle_proof) items.push({ key: 'mutuelle_proof', label: 'Justificatif de dispense de mutuelle', text: 'Envoyez l\'attestation de votre autre mutuelle (conjoint, CSS…).', upload: 'mutuelle', sent: sent.has('mutuelle_proof') });
    if (!e.medical_visit_date && asked.has('medical')) items.push({ key: 'medical', label: 'Attestation de visite médicale', text: 'Si vous avez déjà passé la visite d\'information et de prévention (médecine du travail), envoyez l\'attestation qui vous a été remise. Sinon, le service RH organisera la visite.', upload: 'medecine', sent: sent.has('medical') });
    if (e.iban_enc && !e.iban_checked_at && !ibanPending) items.push({ key: 'iban_confirm', label: 'Confirmer votre compte bancaire', text: 'Envoyez votre RIB (photo ou PDF) pour confirmer le compte sur lequel votre salaire est versé.', href: '#/mes-coordonnees' });
    const toSign = q.all('SELECT action FROM documents WHERE employee_id = ? AND action IS NOT NULL AND action_done_at IS NULL', e.id);
    const nSign = toSign.filter((d) => d.action === 'sign').length, nRead = toSign.length - nSign;
    if (nSign) items.push({ key: 'sign', label: `${nSign} document(s) à signer`, text: 'Contrat, avenant, bon de remise de matériel, compte rendu d\'entretien… : ouvrez-les dans votre coffre-fort pour les signer.', href: '#/coffre' });
    if (nRead) items.push({ key: 'ack', label: `${nRead} document(s) à lire`, text: 'Le service RH vous demande de confirmer que vous les avez lus (accusé de lecture).', href: '#/coffre' });
    const nJust = q.get("SELECT COUNT(*) AS n FROM time_requests WHERE employee_id = ? AND status = 'to_justify'", e.id).n;
    if (nJust) items.push({ key: 'justify', label: `${nJust} badgeage(s) à expliquer`, text: 'Retard, arrivée en avance ou départ après l\'heure prévue : indiquez rapidement la raison.', href: '#/badger' });
    if (req.user.id) {
      const files = q.all('SELECT f.id, f.meta FROM company_files f WHERE f.company_id = ? AND f.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM company_file_acks a WHERE a.file_id = f.id AND a.user_id = ?)', req.user.company_id, req.user.id)
        .filter((f) => { try { return JSON.parse(f.meta || '{}').ack; } catch { return false; } });
      if (files.length) items.push({ key: 'affichage', label: `${files.length} document(s) de l'entreprise à lire`, text: 'Règlement intérieur, charte… : cliquez « J\'ai pris connaissance » après lecture.', href: '#/affichage' });
    }
    if (!e.ebulletin_optout && !e.ebulletin_info_at) items.push({ key: 'ebulletin', label: 'Vos bulletins de paie en ligne', text: 'Lisez l\'information sur le bulletin électronique et confirmez (ou choisissez le papier).', href: '#/coffre' });
    res.json({ items });
  });
  /** Justificatif envoyé par le salarié (PDF ou photo) : rangé dans son coffre-fort, lu si possible. */
  app.post('/api/me/justificatif', auth, express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '10mb' }), async (req, res, next) => {
    try {
      if (!req.user.employee_id) throw bad('Aucun salarié associé à ce compte');
      const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', req.user.employee_id, req.user.company_id);
      const type = { medecine: 'medecine', mutuelle: 'mutuelle' }[req.query.type];
      if (!e || !type) throw bad('Type de justificatif inconnu');
      const buf = req.body; const mime = String(req.headers['content-type'] || '').split(';')[0];
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier manquant (PDF, JPEG ou PNG)');
      const okType = (mime === 'application/pdf' && buf.subarray(0, 5).toString() === '%PDF-') || (mime === 'image/jpeg' && buf[0] === 0xff && buf[1] === 0xd8) || (mime === 'image/png' && buf[0] === 0x89);
      if (!okType) throw bad('Format accepté : PDF, JPEG ou PNG');
      const today = new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10);
      const title = `${type === 'medecine' ? 'Attestation de visite médicale' : 'Justificatif de mutuelle'} - envoyé par le salarié (${today.split('-').reverse().join('/')})`;
      const id = storeDocument(req, e.id, type, null, title, buf, { notify: false });
      q.run('UPDATE documents SET mime = ? WHERE id = ?', mime, id);
      const field = type === 'medecine' ? 'medical' : 'mutuelle_proof';
      q.run(`INSERT INTO employee_requests (company_id, employee_id, field, sent_at) VALUES (?, ?, ?, datetime('now'))
        ON CONFLICT(employee_id, field) DO UPDATE SET sent_at = datetime('now')`, req.user.company_id, e.id, field);
      const filled = mime === 'application/pdf' ? await fillFromDocument(e, type, buf, key(title.split(' - ')[0])) : [];
      ctx.push?.toRh?.(req.user.company_id, e.id, { title: 'Justificatif reçu', body: `${e.first_name} ${e.last_name} : ${title.split(' - ')[0]}`, url: '/#/salaries', tag: 'dossier' });
      audit(req, 'employee.justificatif', { employee_id: e.id, type });
      res.status(201).json({ ok: true, filled });
    } catch (err) { next(err); }
  });

  // Lignes « à faire » classées à la main par l'administrateur (« plus rien à faire »)
  db.exec(`CREATE TABLE IF NOT EXISTS todo_done (company_id INTEGER NOT NULL, employee_id INTEGER NOT NULL, field TEXT NOT NULL,
    done_by INTEGER, done_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (company_id, employee_id, field))`);
  async function todoFiches(companyId) {
    await ficheFromDocs(companyId);
    await autoIbans(companyId);
    const asked = new Map(q.all('SELECT employee_id, field, requested_at, sent_at FROM employee_requests WHERE company_id = ?', companyId).map((r) => [`${r.employee_id}:${r.field}`, r]));
    const doneSet = new Set(q.all('SELECT employee_id, field FROM todo_done WHERE company_id = ?', companyId).map((r) => `${r.employee_id}:${r.field}`));
    const docs = q.all(`SELECT id, employee_id, kind, title, original_name, mime, storage_key FROM documents WHERE company_id = ? ORDER BY uploaded_at DESC`, companyId);
    const kindOf = (d) => { const t = key(`${d.title} ${d.original_name || ''}`); return d.kind !== 'autre' && d.kind !== 'attestation' ? d.kind : /\brib\b|releve d.?identite bancaire|coordonnees bancaires|\biban\b/.test(t) ? 'rib' : /mutuelle|dispense|complementaire sante|refus d.?adhesion/.test(t) ? 'mutuelle' : /medecin|visite|aptitude/.test(t) ? 'medecine' : d.kind; };
    const scanned = new Map();
    const isScan = async (d) => {
      if (scanned.has(d.id)) return scanned.get(d.id);
      let r = false;
      if (/^image\//.test(d.mime || '')) r = true;
      else if (!d.mime || d.mime === 'application/pdf') { try { r = (await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf')).replace(/\s/g, '').length < 40; } catch { r = false; } }
      scanned.set(d.id, r); return r;
    };
    const why = async (mine, kinds, label, importHint) => {
      const found = mine.filter((d) => kinds.includes(kindOf(d)));
      if (!found.length) return { reason: 'none', doc: null, todo: importHint };
      for (const d of found) if (await isScan(d)) return { reason: 'scan', doc: { id: d.id, title: d.title }, todo: `Le document « ${d.title} » est un scan (une photo) : ZotRH ne peut pas lire le texte. Ouvrez-le et recopiez ${label} dans la fiche.` };
      return { reason: 'unread', doc: { id: found[0].id, title: found[0].title }, todo: `Le document « ${found[0].title} » a été lu mais ${label} n'y figure pas clairement. Vérifiez-le et saisissez l'information dans la fiche.` };
    };
    const out = [];
    for (const e of q.all("SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0 AND (exit_date IS NULL OR exit_date >= date('now')) ORDER BY last_name, first_name", companyId)) {
      const mine = docs.filter((d) => d.employee_id === e.id && !(['bulletin', 'contrat', 'avenant'].includes(d.kind) && !payDoc(d)));
      const items = [];
      const push = (field, label, r) => items.push({ field, label, ...r });
      const intern = isIntern(e); // stagiaire : ni visite médicale, ni mutuelle obligatoire, ni bulletin
      if (!e.medical_visit_date && !intern) push('medical', 'Visite médicale', await why(mine, ['medecine'], 'la date de la visite', 'Aucune attestation de visite médicale dans le coffre-fort. Importez l\'attestation de suivi ou la fiche d\'aptitude, ou saisissez la date dans la fiche. Si la visite n\'a jamais eu lieu, demandez-la à votre service de santé au travail.'));
      if (e.mutuelle === 'a_traiter' && !intern) push('mutuelle', 'Mutuelle', await why(mine, ['mutuelle'], 'le choix du salarié (adhésion ou dispense)', 'Aucun document de mutuelle. Importez le bulletin d\'adhésion ou la demande de dispense signée, ou indiquez le choix dans la fiche (onglet Mutuelle).'));
      if (e.mutuelle === 'dispense' && !e.mutuelle_proof && !intern) push('mutuelle_proof', 'Justificatif de dispense', await why(mine, ['mutuelle'], 'le justificatif de dispense', 'La dispense est notée mais aucun justificatif n\'est dans le coffre-fort. Demandez au salarié son attestation (mutuelle du conjoint, CSS, CDD court…) et importez-la. Sans justificatif, la dispense peut être refusée en cas de contrôle Urssaf.'));
      // RIB : c'est le salarié qui l'indique depuis son accueil (avec son RIB) ; rien à faire pour l'administrateur
      if (!e.iban_enc || !e.iban_checked_at) {
        const acc = q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id);
        items.push({ field: e.iban_enc ? 'iban_check' : 'iban', label: e.iban_enc ? 'IBAN à confirmer' : 'IBAN', reason: 'employee', doc: null,
          todo: acc ? (e.iban_enc ? 'Le salarié confirme son compte depuis son accueil en envoyant son RIB.' : 'Le salarié indique son compte depuis son accueil, avec son RIB.') : 'Le salarié indiquera son compte avec son RIB dès sa première connexion : invitez-le dans son espace.' });
      }
      if (e.base_salary_cents != null && e.base_salary_src) {
        let src = {}; try { src = JSON.parse(e.base_salary_src) || {}; } catch { src = {}; }
        if (src.how === 'net_suivi') { items.push({ field: 'gross_check', label: 'Brut estimé à vérifier', reason: 'estimated', doc: null, todo: `Brut de ${(e.base_salary_cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € estimé à partir du net (${String(src.net).replace('.', ',')} €). Comparez avec un bulletin, puis confirmez ou corrigez.` }); } else
        items.push({ field: 'gross_check', label: 'Salaire brut à vérifier', reason: 'check', doc: src.doc_id ? { id: src.doc_id, title: src.title || 'document' } : null, todo: `Le salaire de base (${(e.base_salary_cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} €) a été lu ${src.how === 'ia' ? 'par l\'IA ' : ''}dans ${src.title ? `« ${src.title} »` : 'un document'}. Vérifiez-le avec « Contrôler les salaires » : confirmez-le, corrigez-le ou videz-le.` });
      }
      if (e.base_salary_cents == null && !intern) push('gross', 'Salaire brut de base', await why(mine, ['bulletin', 'contrat', 'avenant'], 'le salaire de base', 'Aucun bulletin ni contrat dans le coffre-fort. Importez le dernier bulletin ou le contrat, ou saisissez le salaire dans la fiche.'));
      if (e.base_salary_cents == null && !intern) {
        const it = items[items.length - 1], nc = netCents(e.net_reference);
        if (it?.field === 'gross' && nc) { it.net_cents = nc; it.todo += ` Net connu : ${(nc / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € : « Estimer le brut à partir du net » calcule le brut correspondant (à vérifier ensuite).`; }
      }
      if (!e.ebulletin_optout && !e.ebulletin_info_at && !intern) {
        const acc = q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id);
        items.push({ field: 'ebulletin', label: 'Bulletin électronique', reason: 'employee', doc: null, todo: acc ? 'Ce n\'est pas dans un document : le salarié doit se connecter une fois à son espace et cliquer « J\'ai compris » sur l\'écran des bulletins. Relancez-le.' : 'Ce n\'est pas dans un document : invitez le salarié à créer son espace (bouton « Accès des salariés »). À sa première connexion, il sera informé et la case se remplira. S\'il préfère le papier, cochez « bulletin papier » dans sa fiche.' });
      }
      for (const i of items) {
        if (doneSet.has(`${e.id}:${i.field}`) && !['employee', 'asked'].includes(i.reason)) { i.reason = 'done'; i.todo = 'Classé : plus rien à faire. « Remettre » le fait revenir dans la liste.'; continue; }
        const a = asked.get(`${e.id}:${i.field}`);
        if (a && ['none', 'scan', 'unread'].includes(i.reason)) {
          i.reason = 'asked';
          i.todo = a.sent_at ? `Le salarié a envoyé un document le ${a.sent_at.slice(0, 10).split('-').reverse().join('/')} : ouvrez-le dans son coffre-fort et complétez la fiche si ZotRH n'a pas pu le lire.` : `Demandé au salarié le ${a.requested_at.slice(0, 10).split('-').reverse().join('/')} : il le voit dans « À compléter » sur son accueil. Rien à faire de votre côté en attendant.`;
        }
        if (ASKABLE[i.field] && ['none', 'scan', 'unread'].includes(i.reason)) i.askable = true;
      }
      if (items.length) out.push({ employee_id: e.id, employee: empName(e), items });
    }
    const count = (r) => out.reduce((n, x) => n + x.items.filter((i) => i.reason === r).length, 0);
    // « Action du salarié » et « demandé au salarié » : en attente des salariés, pas dans votre total
    const mine = out.reduce((n, x) => n + x.items.filter((i) => !['employee', 'asked', 'estimated', 'done'].includes(i.reason)).length, 0);
    return { employees: out, total: mine, by_reason: { done: count('done'), none: count('none'), scan: count('scan'), unread: count('unread'), employee: count('employee'), check: count('check'), asked: count('asked'), estimated: count('estimated') } };
  }
  // ---------- Fiches créées à partir d'un nom de dossier qui n'est pas une personne (« Eléments VARIABLES ») ----------
  const bogus = (e) => { const w = key(`${e.first_name} ${e.last_name}`).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean); return w.length > 0 && w.every((x) => GENERIC.has(x)); };
  app.get('/api/employees/fiches-suspectes', auth, role('admin'), (req, res) => {
    res.json(q.all('SELECT id, first_name, last_name FROM employees WHERE company_id = ?', req.user.company_id).filter(bogus)
      .map((e) => {
        const emps = q.all('SELECT * FROM employees WHERE company_id = ? AND id != ?', req.user.company_id, e.id).filter((x) => !bogus(x));
        const list = q.all('SELECT id, title FROM documents WHERE employee_id = ? ORDER BY title', e.id).map((d) => ({ ...d, ...suggestFor(emps, d.title) }));
        return { id: e.id, name: `${e.first_name} ${e.last_name}`, docs: list.length, documents: list };
      }));
  });
  /** Remet chaque document de la fausse fiche sur le bon salarié : d'après son titre, sinon d'après le nom
   *  (ou le matricule) écrit dans le document. La fiche est supprimée quand elle n'a plus rien. */
  /** Piste pour un titre incomplet (« Arrêt Marion », « Arrêt PAYET ») : proposée, jamais appliquée sans clic. */
  function suggestFor(emps, title) {
    const m = matchEmployee(emps, String(title).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\-.]+/g, ' '));
    return m && ['nom', 'prénom', 'nom et prénom'].includes(m.method) ? { suggest_id: m.emp.id, suggest: empName(m.emp), suggest_how: m.method } : {};
  }
  // Par lots (budget de temps) : de gros scans ne font jamais attendre la page au-delà de quelques secondes
  const AUTO_METHODS = ['nom et prénom', 'matricule', 'nom'];
  /** Rangement automatique de ce que ZotRH a trouvé avec certitude : fausses fiches et documents chez la mauvaise personne. */
  function autoPlace(companyId) {
    const out = [];
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', companyId).filter((x) => !bogus(x));
    for (const f of q.all('SELECT * FROM employees WHERE company_id = ?', companyId).filter(bogus)) {
      for (const d of q.all('SELECT id, title FROM documents WHERE employee_id = ?', f.id)) {
        const m = matchEmployee(emps, String(d.title).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\-.]+/g, ' '));
        if (m && AUTO_METHODS.includes(m.method)) { q.run('UPDATE documents SET employee_id = ? WHERE id = ?', m.emp.id, d.id); out.push({ title: d.title, employee: empName(m.emp) }); }
      }
    }
    for (const d of doubtful(companyId).filter((x) => x.suggest_id)) {
      q.run('UPDATE documents SET employee_id = ?, place_ok = 1 WHERE id = ?', d.suggest_id, d.id);
      out.push({ title: d.title, employee: d.suggest, from: d.employee });
    }
    return out;
  }
  app.post('/api/rangement/auto', auth, role('admin'), (req, res) => {
    const moved = autoPlace(req.user.company_id);
    if (moved.length) audit(req, 'document.auto_place', { n: moved.length });
    res.json({ moved });
  });
  async function redistribute(companyId, e, { afterId = 0, budgetMs = Infinity, noAi = false } = {}) {
    const emps = q.all('SELECT * FROM employees WHERE company_id = ? AND id != ?', companyId, e.id).filter((x) => !bogus(x));
    const moved = [], left = [], t0 = Date.now();
    let next = null;
    for (const d of q.all('SELECT id, title, mime, storage_key, size_bytes FROM documents WHERE employee_id = ? AND id > ? ORDER BY id', e.id, afterId)) {
      if (Date.now() - t0 > budgetMs) { next = d.id - 1; break; }
      let m = matchEmployee(emps, String(d.title).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\-.]+/g, ' '));
      // Titre : nom et prénom (fautes de frappe comprises), matricule, ou nom de famille porté par une seule personne
      // sans autre prénom écrit. Un prénom seul reste une suggestion (deux personnes peuvent le porter).
      if (!(m && AUTO_METHODS.includes(m.method))) {
        m = null;
        if (d.size_bytes <= 25 * 1024 * 1024) try {
          const buf = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key)));
          const mime = d.mime || 'application/pdf';
          m = await personInContent(companyId, emps, buf, mime, await textOf(buf, mime), { noAi });
        } catch { m = null; }
      }
      if (m?.emp) { q.run('UPDATE documents SET employee_id = ? WHERE id = ?', m.emp.id, d.id); moved.push({ title: d.title, employee: empName(m.emp), method: m.method }); } else left.push({ id: d.id, title: d.title, ...suggestFor(emps, d.title) });
    }
    let deleted = false;
    if (next == null && !q.get('SELECT 1 FROM documents WHERE employee_id = ? AND id <= ?', e.id, afterId) && !left.length && !q.get('SELECT 1 FROM users WHERE employee_id = ?', e.id) && !q.get('SELECT 1 FROM documents WHERE employee_id = ?', e.id)) {
      db.exec('BEGIN');
      try {
        for (const t of q.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'employees'")) {
          for (const c of q.all(`PRAGMA table_info("${t.name}")`)) if (/(^|_)employee_id$/.test(c.name)) q.run(`DELETE FROM "${t.name}" WHERE "${c.name}" = ?`, e.id);
        }
        q.run('UPDATE employees SET manager_id = NULL WHERE manager_id = ?', e.id);
        q.run('DELETE FROM employees WHERE id = ?', e.id);
        db.exec('COMMIT'); deleted = true;
      } catch { db.exec('ROLLBACK'); }
    }
    return { moved, left, deleted, next };
  }
  app.post('/api/employees/:id/redistribuer', auth, role('admin'), async (req, res, next) => {
    try {
      const e = ownEmployee(req, req.params.id);
      if (!bogus(e)) throw bad('Cette fiche porte un vrai nom : utilisez plutôt « Fusionner »');
      const r = await redistribute(req.user.company_id, e, { afterId: Number(req.body?.after_id) || 0, budgetMs: 15000 });
      audit(req, 'documents.redistribues', { from: e.id, moved: r.moved.length, left: r.left.length, deleted: r.deleted });
      res.json(r);
    } catch (err) { next(err); }
  });
  // Au démarrage (après une mise à jour) : les fausses fiches existantes sont nettoyées automatiquement
  setTimeout(async () => {
    try {
      for (const e of q.all('SELECT * FROM employees').filter(bogus)) {
        const r = await redistribute(e.company_id, e, { noAi: true }); // au démarrage : jamais d'appel payant à l'IA
        console.log(`[import] fiche « ${e.first_name} ${e.last_name} » : ${r.moved.length} document(s) remis, ${r.left.length} restant(s)${r.deleted ? ', fiche supprimée' : ''}`);
      }
    } catch (err) { console.error('[import] nettoyage des fausses fiches', err.message); }
  }, 3000).unref();

  // ---------- Dates de contrat lues dans les contrats, avenants et documents de fin de contrat ----------
  // Date d'entrée = début du premier contrat ; type et date de fin = dernier contrat ou avenant ; date de sortie = certificat
  // de travail ou solde de tout compte, ou fin d'un CDD passée sans bulletin après. Sert aussi aux durées de conservation.
  // Une date corrigée à la main n'est plus remplacée par un document plus ancien que la correction.
  db.exec(`CREATE TABLE IF NOT EXISTS doc_contract_reads (document_id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, employee_id INTEGER,
    kind TEXT, ctype TEXT, start TEXT, end_d TEXT, exit_d TEXT, how TEXT, read_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  try { db.exec('ALTER TABLE employees ADD COLUMN dates_manual_at TEXT'); } catch { /* déjà présente */ }
  try { db.exec('ALTER TABLE employees ADD COLUMN exit_auto INTEGER'); } catch { /* déjà présente */ }
  try { db.exec('ALTER TABLE employees ADD COLUMN exit_kept_at TEXT'); } catch { /* déjà présente */ }
  const { readContract } = require('../lib/contratdates');
  const CONTRACT_KINDS = ['contrat', 'avenant', 'fin_contrat'];
  const isoOk = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && x >= '1970-01-01' && x <= '2099-12-31' && !Number.isNaN(Date.parse(x));
  function saveContractRead(d, r, how) {
    q.run(`INSERT OR REPLACE INTO doc_contract_reads (document_id, company_id, employee_id, kind, ctype, start, end_d, exit_d, how) VALUES (?,?,?,?,?,?,?,?,?)`,
      d.id, d.company_id, d.employee_id, d.kind, r.type || null, isoOk(r.start) ? r.start : null, isoOk(r.end) ? r.end : null, isoOk(r.exit) ? r.exit : null, how);
  }
  /** Met la fiche à jour d'après les dates lues ; renvoie la liste des changements (texte). */
  function syncContractDates(empId) {
    const e = q.get('SELECT * FROM employees WHERE id = ?', empId);
    if (!e || e.hors_effectif) return [];
    const reads = q.all(`SELECT r.*, d.uploaded_at FROM doc_contract_reads r JOIN documents d ON d.id = r.document_id
      WHERE r.employee_id = ? AND d.employee_id = ? AND (r.start IS NOT NULL OR r.end_d IS NOT NULL OR r.exit_d IS NOT NULL OR r.ctype IS NOT NULL)`, e.id, e.id);
    if (!reads.length) return [];
    const manual = e.dates_manual_at;
    const fresh = (r) => !manual || r.uploaded_at > manual;
    const out = [];
    const fmt = (x) => x.split('-').reverse().join('/');
    const today = new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10);
    // Date d'entrée : début du premier contrat (jamais après une correction à la main)
    if (!manual) {
      const starts = reads.filter((r) => r.kind === 'contrat' && r.start).map((r) => r.start).sort();
      const st = starts[0] || reads.filter((r) => r.kind === 'fin_contrat' && r.start).map((r) => r.start).sort()[0];
      if (st && st !== e.start_date && st <= today) { q.run('UPDATE employees SET start_date = ? WHERE id = ?', st, e.id); out.push(`date d'entrée ${fmt(st)}${e.start_date ? ` (au lieu du ${fmt(e.start_date)})` : ''}`); }
    }
    // Type et fin : dans l'ordre des contrats et avenants
    const ev = reads.filter((r) => r.kind !== 'fin_contrat' && fresh(r)).sort((a, b) => String(a.start || a.end_d || '').localeCompare(String(b.start || b.end_d || '')));
    let type = null, end;
    for (const r of ev) {
      if (r.ctype) type = r.ctype === 'PROFESSIONNALISATION' ? 'CDD' : r.ctype;
      if (type === 'CDI') end = null;
      else if (r.end_d && (!end || r.end_d > end)) end = r.end_d;
    }
    if (type && type !== e.contract_type && (type !== 'CDI' || end === null)) {
      if (type !== 'CDI' && !end && !e.end_date) { /* type sans date de fin : on attend la date */ } else {
        q.run('UPDATE employees SET contract_type = ? WHERE id = ?', type, e.id); out.push(`contrat ${type === 'APPRENTISSAGE' ? 'd\'apprentissage' : type === 'STAGE' ? 'de stage' : type}`);
      }
    }
    const cur = q.get('SELECT contract_type, end_date FROM employees WHERE id = ?', e.id);
    if (cur.contract_type === 'CDI' && type === 'CDI' && cur.end_date && !e.exit_date) { q.run('UPDATE employees SET end_date = NULL WHERE id = ?', e.id); out.push('plus de date de fin (CDI)'); }
    else if (end && cur.contract_type !== 'CDI' && end !== cur.end_date) { q.run('UPDATE employees SET end_date = ? WHERE id = ?', end, e.id); out.push(`fin de contrat le ${fmt(end)}${cur.end_date ? ` (au lieu du ${fmt(cur.end_date)})` : ''}`); }
    // Sortie déduite d'une fin de CDD, puis contrat prolongé (avenant importé ensuite) : la personne revient en poste
    const now0 = q.get('SELECT contract_type, end_date, exit_date, exit_auto FROM employees WHERE id = ?', e.id);
    if (now0.exit_auto === 1 && now0.exit_date && (now0.contract_type === 'CDI' || (now0.end_date && now0.end_date > now0.exit_date))) {
      q.run('UPDATE employees SET exit_date = NULL, exit_reason = NULL, exit_auto = NULL, active = 1 WHERE id = ?', e.id);
      e.exit_date = null; out.push('contrat prolongé : de nouveau en poste');
    }
    // Sortie
    if (!e.exit_date) {
      const ex = reads.filter((r) => r.kind === 'fin_contrat' && r.exit_d && r.exit_d <= today && fresh(r)).map((r) => r.exit_d).sort().pop();
      const now = q.get('SELECT contract_type, end_date FROM employees WHERE id = ?', e.id);
      const lastPay = q.get("SELECT MAX(period) AS p FROM documents WHERE employee_id = ? AND kind = 'bulletin' AND period IS NOT NULL", e.id)?.p;
      const cddOver = now.contract_type !== 'CDI' && now.end_date && now.end_date < today && (!lastPay || lastPay <= now.end_date.slice(0, 7)) ? now.end_date : null;
      const exit = ex || cddOver;
      if (exit) {
        const reason = ex ? 'Fin de contrat' : now.contract_type === 'APPRENTISSAGE' ? 'Fin de contrat d\'apprentissage' : 'Fin de contrat';
        q.run('UPDATE employees SET exit_date = ?, exit_reason = COALESCE(exit_reason, ?), end_date = COALESCE(end_date, ?), active = 0, exit_auto = ? WHERE id = ?', exit, reason, exit, ex ? null : 1, e.id);
        out.push(`sortie le ${fmt(exit)} : passé(e) dans les anciens salariés (${ex ? 'lu dans le certificat de travail ou le solde de tout compte' : 'fin du contrat, aucun bulletin après'})`);
      }
    }
    return out;
  }
  /** Lit les contrats pas encore lus (texte du PDF, sans IA) puis met les fiches à jour. */
  async function contractDatesFromDocs(companyId, { budgetMs = 20000 } = {}) {
    const t0 = Date.now();
    // Certificats de travail et soldes de tout compte importés avant cette version : rangés à tort avec les diplômes
    q.run(`UPDATE documents SET kind = 'fin_contrat' WHERE company_id = ? AND kind IN ('diplome', 'attestation', 'autre')
      AND (lower(title) LIKE '%certificat%travail%' OR lower(title) LIKE '%solde%tout%compte%' OR lower(COALESCE(original_name, '')) LIKE '%certificat%travail%')`, companyId);
    const docs = q.all(`SELECT d.id, d.company_id, d.employee_id, d.kind, d.title, d.mime, d.storage_key FROM documents d
      WHERE d.company_id = ? AND d.employee_id IS NOT NULL AND d.kind IN ('contrat', 'avenant', 'fin_contrat')
      AND NOT EXISTS (SELECT 1 FROM doc_contract_reads r WHERE r.document_id = d.id)`, companyId);
    const touched = new Set();
    for (const d of docs) {
      if (Date.now() - t0 > budgetMs) break;
      let text = '';
      try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), d.mime || 'application/pdf'); } catch { /* illisible */ }
      saveContractRead(d, readContract(text, d.kind), text.replace(/\s/g, '').length < 40 ? 'scan' : 'texte');
      touched.add(d.employee_id);
    }
    const filled = [];
    for (const id of new Set([...touched, ...q.all('SELECT DISTINCT employee_id AS id FROM doc_contract_reads WHERE company_id = ?', companyId).map((r) => r.id)])) {
      const f = syncContractDates(id);
      if (f.length) { const e = q.get('SELECT first_name, last_name FROM employees WHERE id = ?', id); filled.push({ employee: empName(e), employee_id: id, fields: f.map((x) => `${x} (lu dans le contrat, à vérifier)`), source: 'contrats et avenants' }); }
    }
    return { filled, remaining: Math.max(0, docs.length - touched.size) };
  }
  app.post('/api/contrats/lire-dates', auth, role('admin'), async (req, res, next) => {
    try { const r = await contractDatesFromDocs(req.user.company_id); departsPasses(); stagiairesAuto(); audit(req, 'contrats.dates', { filled: r.filled.length }); res.json(r); } catch (err) { next(err); }
  });
  // Départ enregistré à l'avance : une fois la date passée, la personne sort de l'effectif
  const departsPasses = () => {
    const t = new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10);
    const r = q.run('UPDATE employees SET active = 0 WHERE active = 1 AND exit_date IS NOT NULL AND exit_date < ?', t);
    if (r.changes) console.log(`[départs] ${r.changes} salarié(s) passé(s) dans les anciens salariés (date de départ dépassée)`);
    return r.changes;
  };
  // Stagiaire dont la fiche est restée en CDI/CDD (import Excel, saisie rapide) : passée en « Stage » quand c'est sûr :
  // poste « Stagiaire » ou convention de stage dans son coffre-fort, aucun bulletin de paie, type jamais corrigé à la main
  const stagiairesAuto = () => {
    let n = 0;
    for (const e of q.all("SELECT * FROM employees WHERE contract_type IN ('CDI', 'CDD') AND dates_manual_at IS NULL")) {
      if (q.get("SELECT 1 FROM documents WHERE employee_id = ? AND kind = 'bulletin'", e.id)) continue;
      const conv = q.get("SELECT 1 FROM doc_contract_reads WHERE employee_id = ? AND ctype = 'STAGE'", e.id)
        || q.all('SELECT title FROM documents WHERE employee_id = ?', e.id).some((d) => /convention de stage|\bconvention stage\b/.test(key(d.title)));
      if (!conv && !isIntern({ ...e, contract_type: null })) continue;
      q.run("UPDATE employees SET contract_type = 'STAGE', no_pro_contact = CASE WHEN COALESCE(phone_pro, '') = '' AND COALESCE(email_pro, '') = '' THEN 1 ELSE no_pro_contact END WHERE id = ?", e.id); n++;
    }
    if (n) console.log(`[stagiaires] ${n} fiche(s) passée(s) en contrat « Stage »`);
    return n;
  };
  ctx.stagiairesAuto = stagiairesAuto;
  try { stagiairesAuto(); } catch { /* base en cours de création */ }
  ctx.departsPasses = departsPasses;
  try { departsPasses(); } catch { /* base en cours de création */ }
  if (!ctx.noTimer) { const tt = setInterval(() => { try { departsPasses(); stagiairesAuto(); } catch { /* */ } }, 6 * 3600 * 1000); tt.unref?.(); }
  // ---------- Documents personnels rangés à tort dans les documents de l'entreprise ----------
  // Un bulletin, un contrat, un RIB… trouvé dans un dossier de l'entreprise est remis dans le coffre-fort du salarié.
  // Salarié introuvable : le document passe dans « Direction (confidentiel) » (administrateurs seulement), jamais visible de tous.
  const CONFIDENTIAL = 'Direction (confidentiel)';
  async function rescuePersonal(companyId, { ids = null, userId = null } = {}) {
    const emps = q.all('SELECT * FROM employees WHERE company_id = ?', companyId);
    const rows = q.all('SELECT * FROM company_docs WHERE company_id = ?', companyId)
      .filter((d) => (!ids || ids.includes(d.id)) && !d.folder.startsWith(CONFIDENTIAL) && !d.folder.startsWith('Archives'));
    const moved = [];
    const fakeReq = { user: { company_id: companyId, id: userId, employee_id: null } };
    for (const d of rows) {
      let buf; try { buf = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))); } catch { continue; }
      const mime = d.ext === 'pdf' ? 'application/pdf' : d.ext === 'jpg' ? 'image/jpeg' : d.ext === 'png' ? 'image/png' : 'application/octet-stream';
      let text = ''; if (mime === 'application/pdf') { try { text = await textOf(buf, mime); } catch { text = ''; } }
      const why = personalReason(d.title, text);
      if (!why) continue;
      const vis = DocEnt.defaultVisibility(d.folder, q, companyId);
      const label = d.title.replace(/[_\-.]+/g, ' ');
      const emp = matchEmployee(emps, label)?.emp || gluedName(emps, label) || (await personInContent(companyId, emps, buf, mime, text, { noAi: true }))?.emp || null;
      // Dossier réservé aux administrateurs (livre de paie, DSN…) : déplacé seulement si une seule personne est concernée
      if (!emp && vis === 'admin') continue;
      if (emp) {
        const low = key(label);
        const kind = KIND_WORDS.find(([, re]) => re.test(low))?.[0] || TEXT_WORDS.find(([, re]) => re.test(key(text.slice(0, 3000))))?.[0] || 'autre';
        const period = (kind === 'bulletin' && text ? findPeriod(text) : null) || periodInName(label) || (kind === 'bulletin' && text ? periodInText(text) : null);
        const dup = q.get('SELECT id FROM documents WHERE employee_id = ? AND sha256 = ?', emp.id, d.sha256);
        let docId = dup?.id;
        if (!dup) {
          docId = storeDocument(fakeReq, emp.id, kind, period, kind === 'bulletin' && period ? paieTitle(period) : d.title, buf, { notify: false });
          q.run('UPDATE documents SET mime = ?, original_name = ?, imported = 1 WHERE id = ?', mime, `${d.title}.${d.ext}`.slice(0, 250), docId);
          if (CONTRACT_KINDS.includes(kind) && text) { try { saveContractRead({ id: docId, company_id: companyId, employee_id: emp.id, kind }, readContract(text, kind), 'texte'); syncContractDates(emp.id); } catch { /* lecture facultative */ } }
        }
        fs.rmSync(vaultPath(d.storage_key), { force: true });
        q.run('DELETE FROM company_docs WHERE id = ?', d.id);
        moved.push({ title: d.title, from: d.folder, employee_id: emp.id, employee: empName(emp), document_id: docId, why });
      } else {
        q.run('UPDATE company_docs SET folder = ? WHERE id = ?', CONFIDENTIAL, d.id);
        moved.push({ title: d.title, from: d.folder, to: CONFIDENTIAL, why });
      }
    }
    if (moved.length) console.log(`[documents] société ${companyId} : ${moved.length} document(s) personnel(s) retiré(s) des documents de l'entreprise`);
    return moved;
  }
  ctx.rescuePersonal = rescuePersonal;
  if (ctx.entHooks) ctx.entHooks.rescuePersonal = rescuePersonal;
  app.post('/api/docs-entreprise/verifier-personnels', auth, role('admin'), async (req, res, next) => {
    try { const moved = await rescuePersonal(req.user.company_id, { userId: req.user.id }); audit(req, 'docs_entreprise.personnels', { n: moved.length }); res.json({ moved }); } catch (err) { next(err); }
  });
  setTimeout(async () => {
    try { for (const c of q.all('SELECT id FROM companies')) await rescuePersonal(c.id); } catch (err) { console.error('[documents] vérification', err.message); }
  }, 12000).unref();
  // Au démarrage : lecture des contrats déjà importés (texte seulement, jamais d'appel payant)
  setTimeout(async () => {
    try { for (const c of q.all('SELECT id FROM companies')) { const r = await contractDatesFromDocs(c.id, { budgetMs: 60000 }); if (r.filled.length) console.log(`[contrats] société ${c.id} : ${r.filled.length} fiche(s) mise(s) à jour`); } } catch (err) { console.error('[contrats] lecture des dates', err.message); }
  }, 8000).unref();
  /**
   * Recherche des documents manquants partout : documents personnels rangés dans les documents de l'entreprise
   * (remis dans le bon coffre-fort), puis coffres-forts des autres salariés. Un document est déplacé seulement
   * s'il porte le nom de la personne et pas celui du salarié chez qui il est rangé ; sinon il est proposé.
   */
  const SEARCH_KINDS = { medical: ['medecine'], mutuelle: ['mutuelle'], mutuelle_proof: ['mutuelle'], gross: ['bulletin', 'contrat', 'avenant'] };
  async function searchMissing(companyId, userId) {
    const t0 = Date.now();
    let rescued = 0; try { rescued = (await rescuePersonal(companyId, { userId }))?.moved?.length || 0; } catch { /* rien */ }
    const todo = await todoFiches(companyId);
    const want = todo.employees.flatMap((x) => x.items.filter((i) => i.reason === 'none' && SEARCH_KINDS[i.field]).map((i) => ({ employee_id: x.employee_id, employee: x.employee, field: i.field, label: i.label })));
    const emps = new Map(q.all('SELECT * FROM employees WHERE company_id = ?', companyId).map((e) => [e.id, e]));
    const kindOf = (d) => { const t = key(`${d.title} ${d.original_name || ''}`); if (/mutuelle|dispense|complementaire sante|refus d.?adhesion/.test(t)) return 'mutuelle'; if (/medecin|visite|aptitude|sante au travail|\bvip\b/.test(t)) return 'medecine'; return d.kind; };
    const docs = q.all('SELECT id, employee_id, kind, title, original_name, mime, storage_key, size_bytes FROM documents WHERE company_id = ?', companyId);
    const texts = new Map();
    const textOfDoc = async (d) => {
      if (texts.has(d.id)) return texts.get(d.id);
      let t = '';
      if (d.size_bytes <= 15 * 1024 * 1024 && Date.now() - t0 < 40000) { try { t = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), d.mime || 'application/pdf'); } catch { t = ''; } }
      texts.set(d.id, t); return t;
    };
    const found = [], suggestions = [], notFound = [];
    for (const w of want) {
      const e = emps.get(w.employee_id);
      let hit = null;
      for (const d of docs.filter((x) => x.employee_id !== e.id && SEARCH_KINDS[w.field].includes(kindOf(x)))) {
        const owner = emps.get(d.employee_id);
        const head = `${d.title} ${d.original_name || ''}`;
        const forE = nameOnDoc(head, e) || nameOnDoc(await textOfDoc(d), e);
        if (!forE) continue;
        const forOwner = owner && (nameOnDoc(head, owner) || nameOnDoc(await textOfDoc(d), owner));
        hit = { doc_id: d.id, title: d.title, from: owner ? empName(owner) : null, sure: !forOwner };
        break;
      }
      if (hit?.sure) {
        q.run('UPDATE documents SET employee_id = ?, place_ok = 1 WHERE id = ?', e.id, hit.doc_id);
        const d = docs.find((x) => x.id === hit.doc_id); if (d) d.employee_id = e.id;
        found.push({ ...w, ...hit });
      } else if (hit) suggestions.push({ ...w, ...hit });
      else notFound.push(w);
    }
    if (found.length) { try { await ficheFromDocs(companyId); } catch { /* rien */ } }
    return { searched: want.length, rescued, found, suggestions, not_found: notFound, documents_checked: docs.length };
  }
  app.post('/api/employees/a-completer/rechercher', auth, role('admin'), async (req, res, next) => {
    try { const r = await searchMissing(req.user.company_id, req.user.id); audit(req, 'documents.recherche_manquants', { found: r.found.length, suggestions: r.suggestions.length }); res.json(r); } catch (err) { next(err); }
  });
  /** Classer des lignes « à faire » (plus rien à faire) ou les remettre dans la liste. */
  app.post('/api/employees/a-completer/classer', auth, role('admin'), (req, res, next) => {
    try {
      const list = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : [];
      const undo = !!req.body?.undo; let n = 0;
      for (const it of list) {
        const e = q.get('SELECT id FROM employees WHERE id = ? AND company_id = ?', Number(it?.employee_id), req.user.company_id);
        const field = String(it?.field || '').slice(0, 40);
        if (!e || !/^[a-z_]+$/.test(field)) continue;
        if (undo) q.run('DELETE FROM todo_done WHERE company_id = ? AND employee_id = ? AND field = ?', req.user.company_id, e.id, field);
        else q.run('INSERT OR IGNORE INTO todo_done (company_id, employee_id, field, done_by) VALUES (?, ?, ?, ?)', req.user.company_id, e.id, field, req.user.id);
        n++;
      }
      audit(req, undo ? 'a_completer.remettre' : 'a_completer.classer', { n });
      res.json({ ok: true, n });
    } catch (err) { next(err); }
  });
  /** Décision de l'administrateur sur un document proposé : le ranger chez le salarié concerné. */
  app.post('/api/employees/a-completer/ranger', auth, role('admin'), async (req, res, next) => {
    try {
      const d = q.get('SELECT id FROM documents WHERE id = ? AND company_id = ?', Number(req.body?.doc_id), req.user.company_id);
      const e = q.get('SELECT id FROM employees WHERE id = ? AND company_id = ?', Number(req.body?.employee_id), req.user.company_id);
      if (!d || !e) throw new HttpError(404, 'Document ou salarié introuvable');
      q.run('UPDATE documents SET employee_id = ?, place_ok = 1 WHERE id = ?', e.id, d.id);
      try { await ficheFromDocs(req.user.company_id); } catch { /* rien */ }
      audit(req, 'document.range', { id: d.id, employee_id: e.id });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });
  /**
   * Salaires de base lus automatiquement qui sont en fait le NET (même montant que le net du bulletin, du document source
   * ou du suivi importé) : vidés, et le net gardé comme référence pour estimer le brut. Les salaires confirmés ne sont pas touchés.
   */
  const netCents = (t) => { const m = String(t || '').replace(/\u00a0|\s/g, '').match(/(\d+(?:[.,]\d{1,2})?)/); const v = m ? Number(m[1].replace(',', '.')) : NaN; return v >= 100 && v <= 20000 ? Math.round(v * 100) : null; };
  async function dropNets(companyId) {
    const { netFrom: nf } = require('../lib/fichefill');
    const out = [];
    for (const e of q.all("SELECT * FROM employees WHERE company_id = ? AND base_salary_cents IS NOT NULL AND base_salary_src IS NOT NULL", companyId)) {
      let src = {}; try { src = JSON.parse(e.base_salary_src) || {}; } catch { src = {}; }
      if (['grille_apprenti', 'net_suivi'].includes(src.how)) continue;
      const nets = [];
      try { const r = e.pay_ref ? JSON.parse(e.pay_ref) : null; if (r?.net_cents) nets.push(r.net_cents); } catch { /* ignoré */ }
      const ref = netCents(e.net_reference); if (ref) nets.push(ref);
      if (src.doc_id) {
        const d = q.get('SELECT mime, storage_key FROM documents WHERE id = ?', src.doc_id);
        if (d && (!d.mime || d.mime === 'application/pdf')) { try { const v = nf(await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf')); if (v) nets.push(Math.round(v * 100)); } catch { /* illisible */ } }
      }
      const hit = nets.find((x) => Math.abs(x - e.base_salary_cents) <= 100);
      if (!hit) continue;
      q.run('UPDATE employees SET base_salary_cents = NULL, base_salary_src = NULL WHERE id = ?', e.id);
      if (!ref) q.run('UPDATE employees SET net_reference = ? WHERE id = ?', (hit / 100).toFixed(2).replace('.', ','), e.id);
      out.push({ employee_id: e.id, employee: empName(e), net_cents: hit });
    }
    return out;
  }
  app.post('/api/salaires/ecarter-nets', auth, role('admin'), async (req, res, next) => {
    try { const r = await dropNets(req.user.company_id); audit(req, 'salaires.ecarter_nets', { n: r.length }); res.json({ dropped: r }); } catch (err) { next(err); }
  });
  setTimeout(async () => { try { for (const c of q.all('SELECT id FROM companies')) { const r = await dropNets(c.id); if (r.length) console.log(`[salaires] société ${c.id} : ${r.length} net(s) pris pour le brut, vidés`); } } catch { /* base fermée */ } }, 30000).unref();
  app.get('/api/employees/a-completer', auth, role('admin'), async (req, res, next) => {
    try { await dropNets(req.user.company_id); res.json({ ...(await todoFiches(req.user.company_id)), vault_docs: q.get('SELECT COUNT(*) AS n FROM documents WHERE company_id = ?', req.user.company_id).n }); } catch (err) { next(err); }
  });
  // ---------- Contrôle des salaires de base ----------
  // Compare le salaire de la fiche au bulletin le plus récent du salarié (lecture stricte : base × taux = montant),
  // signale un salaire identique chez plusieurs salariés et un salaire lu dans un document commun à plusieurs salariés.
  const Apprenti = require('../lib/apprenti');
  const todayRe = () => new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10);
  const smicAt = async (date) => { try { return (await require('../lib/payroll').keyParameters(date.split('-').reverse().join('/'))).smic_hourly; } catch { return null; } };
  /** Minimum légal d'un apprenti pour le mois en cours (null si date de naissance ou d'embauche inconnue). */
  async function apprentiMin(e, smic) {
    if (e.contract_type !== 'APPRENTISSAGE' || !smic) return null;
    const g = Apprenti.forPeriod(e, todayRe().slice(0, 7), smic, Apprenti.contractOf(q, e.id));
    return g || { missing: !e.birth_date ? 'date de naissance' : 'date de début du contrat' };
  }
  /** Net lu dans le suivi importé (texte libre : « 1 450 € », « 1450,32 ») converti en centimes. */
  const netOf = (t) => { const m = String(t || '').replace(/\u00a0|\s/g, '').match(/(\d+(?:[.,]\d{1,2})?)/); const v = m ? Number(m[1].replace(',', '.')) : NaN; return v >= 100 && v <= 20000 ? Math.round(v * 100) : null; };
  async function salaryCheck(companyId) {
    const smic = await smicAt(todayRe());
    const emps = q.all("SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0 ORDER BY last_name, first_name", companyId);
    const same = new Map(); for (const e of emps) if (e.base_salary_cents != null) same.set(e.base_salary_cents, (same.get(e.base_salary_cents) || 0) + 1);
    const rows = [];
    for (const e of emps) {
      let src = null; try { src = e.base_salary_src ? JSON.parse(e.base_salary_src) : null; } catch { src = null; }
      const slips = q.all("SELECT id, title, period, mime, storage_key, sha256 FROM documents WHERE employee_id = ? AND kind = 'bulletin' ORDER BY COALESCE(period, '') DESC, uploaded_at DESC LIMIT 6", e.id);
      let read = null;
      for (const d of slips) {
        if (d.mime && d.mime !== 'application/pdf') continue;
        if (sharedDoc(companyId, d.sha256)) continue;
        let text = ''; try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf'); } catch { continue; }
        const g = grossFrom(text, 'bulletin');
        if (g) { read = { value_cents: Math.round(g * 100), doc: { id: d.id, title: d.title, period: d.period } }; break; }
        if (!read) read = { value_cents: null, doc: { id: d.id, title: d.title, period: d.period } };
      }
      const srcShared = src?.doc_id ? sharedDoc(companyId, q.get('SELECT sha256 FROM documents WHERE id = ?', src.doc_id)?.sha256) : false;
      const flags = [];
      if (e.base_salary_cents != null && (same.get(e.base_salary_cents) || 0) >= 3) flags.push('identique');
      if (srcShared) flags.push('document_commun');
      if (e.base_salary_cents != null && read?.value_cents != null && Math.abs(read.value_cents - e.base_salary_cents) > 100) flags.push('different');
      if (e.base_salary_cents != null && e.contract_type === 'APPRENTISSAGE' && e.base_salary_cents > 240000) flags.push('apprenti');
      const appr = await apprentiMin(e, smic);
      if (appr?.cents && e.base_salary_cents != null && e.base_salary_cents < appr.cents - 100) flags.push('sous_minimum');
      if (e.base_salary_cents != null && e.base_salary_cents > 1200000) flags.push('trop_eleve');
      if (src?.how === 'grille_apprenti') flags.push('grille');
      else if (src?.how === 'excel') flags.push('excel');
      else if (src) flags.push('automatique');
      else if (e.base_salary_cents != null && !(read?.value_cents != null && Math.abs(read.value_cents - e.base_salary_cents) <= 100)) flags.push('origine_inconnue');
      rows.push({ employee_id: e.id, employee: empName(e), current_cents: e.base_salary_cents, src, read, flags, same_count: e.base_salary_cents != null ? same.get(e.base_salary_cents) : 0,
        apprenti: appr, net_suivi_cents: netOf(e.net_reference), net_suivi_text: e.net_reference || null, net_suivi_same: netOf(e.net_reference) ? emps.filter((x) => netOf(x.net_reference) === netOf(e.net_reference)).length : 0 });
    }
    const SUSPECT = ['identique', 'document_commun', 'different', 'apprenti', 'trop_eleve', 'sous_minimum'];
    return { rows, suspects: rows.filter((r) => r.flags.some((f) => SUSPECT.includes(f))).length, suspect_ids: rows.filter((r) => r.flags.some((f) => SUSPECT.includes(f))).map((r) => r.employee_id) };
  }
  // ---------- Brut et net repris du dernier bulletin importé ----------
  // Le bulletin le plus récent fait foi : salaire de base (lecture stricte base × taux = montant) et net payé.
  // Les apprentis en « grille légale » gardent leur calcul automatique ; l'écart éventuel est signalé.
  try { db.exec('ALTER TABLE employees ADD COLUMN pay_ref TEXT'); } catch { /* déjà présente */ }
  const { netFrom } = require('../lib/fichefill');
  async function payFromBulletins(companyId) {
    const changes = [];
    for (const e of q.all("SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0", companyId)) {
      const slips = q.all("SELECT id, title, period, mime, storage_key, sha256 FROM documents WHERE employee_id = ? AND kind = 'bulletin' AND (mime IS NULL OR mime = 'application/pdf') ORDER BY COALESCE(period, '') DESC, uploaded_at DESC LIMIT 4", e.id);
      for (const d of slips) {
        if (sharedDoc(companyId, d.sha256)) continue;
        let text = ''; try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf'); } catch { continue; }
        const g = grossFrom(text, 'bulletin'), net = netFrom(text);
        if (!g && !net) continue;
        const ref = { period: d.period, doc_id: d.id, title: d.title, base_cents: g ? Math.round(g * 100) : null, net_cents: net ? Math.round(net * 100) : null };
        q.run('UPDATE employees SET pay_ref = ? WHERE id = ?', JSON.stringify(ref), e.id);
        let src = null; try { src = e.base_salary_src ? JSON.parse(e.base_salary_src) : null; } catch { src = null; }
        if (ref.base_cents != null && ref.base_cents !== e.base_salary_cents && src?.how !== 'grille_apprenti') {
          q.run('UPDATE employees SET base_salary_cents = ?, base_salary_src = ? WHERE id = ?', ref.base_cents,
            JSON.stringify({ doc_id: d.id, title: d.title, how: 'bulletin', period: d.period }), e.id);
          changes.push({ employee_id: e.id, employee: empName(e), from_cents: e.base_salary_cents, to_cents: ref.base_cents, period: d.period, net_cents: ref.net_cents });
        } else if (ref.base_cents != null && ref.base_cents === e.base_salary_cents && src && src.how !== 'grille_apprenti') {
          q.run('UPDATE employees SET base_salary_src = ? WHERE id = ?', JSON.stringify({ doc_id: d.id, title: d.title, how: 'bulletin', period: d.period }), e.id);
        }
        break;
      }
    }
    return changes;
  }
  app.post('/api/salaires/depuis-bulletins', auth, role('admin'), async (req, res, next) => {
    try { const changes = await payFromBulletins(req.user.company_id); audit(req, 'salaires.bulletins', { n: changes.length }); res.json({ changes }); } catch (err) { next(err); }
  });
  setTimeout(async () => {
    try { for (const c of q.all('SELECT id FROM companies')) { const ch = await payFromBulletins(c.id); if (ch.length) console.log(`[salaires] société ${c.id} : ${ch.length} salaire(s) repris du dernier bulletin`); } } catch (err) { console.error('[salaires] reprise des bulletins', err.message); }
  }, 15000).unref();

  app.get('/api/salaires/controle', auth, role('admin'), async (req, res, next) => {
    try { res.json(await salaryCheck(req.user.company_id)); } catch (err) { next(err); }
  });
  app.post('/api/salaires/controle', auth, role('admin'), async (req, res, next) => {
    try {
      const b = req.body || {};
      if (b.action === 'clear_all') {
        // Tous les salaires de base vidés (fiches en poste) : à ressaisir, bulletin ou contrat sous les yeux
        const r = q.run('UPDATE employees SET base_salary_cents = NULL, base_salary_src = NULL WHERE company_id = ? AND active = 1 AND base_salary_cents IS NOT NULL', req.user.company_id);
        audit(req, 'salaires.controle', { action: 'clear_all', n: Number(r.changes) });
        return res.json({ done: Number(r.changes) });
      }
      const ids = (Array.isArray(b.employee_ids) ? b.employee_ids : [b.employee_id]).map(Number).filter(Boolean);
      let done = 0;
      for (const id of ids) {
        const e = ownEmployee(req, id);
        if (b.action === 'confirm') q.run('UPDATE employees SET base_salary_src = NULL WHERE id = ?', e.id);
        else if (b.action === 'clear') q.run('UPDATE employees SET base_salary_cents = NULL, base_salary_src = NULL WHERE id = ?', e.id);
        else if (b.action === 'grille_apprenti') {
          // Salaire = minimum légal, recalculé automatiquement chaque mois (âge, année du contrat, SMIC)
          if (e.contract_type !== 'APPRENTISSAGE') throw bad(`${empName(e)} n'a pas de contrat d'apprentissage dans sa fiche`);
          const g = await apprentiMin(e, await smicAt(todayRe()));
          if (!g?.cents) throw bad(`${empName(e)} : ${g?.missing || 'SMIC indisponible'} à renseigner dans la fiche`);
          q.run('UPDATE employees SET base_salary_cents = ?, base_salary_src = ? WHERE id = ?', g.cents, JSON.stringify({ how: 'grille_apprenti' }), e.id);
        }
        else if (b.action === 'set') {
          const v = Number(String(b.value).replace(/\s/g, '').replace(',', '.'));
          if (!(v >= 0 && v <= 100000)) throw bad('Montant invalide');
          q.run('UPDATE employees SET base_salary_cents = ?, base_salary_src = NULL WHERE id = ?', Math.round(v * 100), e.id);
        } else throw bad('Action inconnue');
        done++;
      }
      audit(req, 'salaires.controle', { action: b.action, n: done });
      res.json({ done });
    } catch (err) { next(err); }
  });

  // ---------- Lecture des scans par l'IA (option activée par l'administrateur) ----------
  // Pour les documents qu'aucune lecture automatique n'a pu exploiter (scans, photos, mises en page inhabituelles).
  // Seul le document est envoyé, sans le nom du salarié ; seules les cases vides sont remplies, et l'IBAN reste à confirmer.
  const AI_MODEL = 'claude-sonnet-5-5'; // lecture des justificatifs (fiche) : précis, environ 2 fois moins cher qu'Opus
  const AI_MODEL_NAME = 'claude-haiku-5-5'; // lecture du seul nom sur un scan : tâche simple, modèle le moins cher
  let aiClient = null;
  const getAi = () => {
    if (ctx.anthropic) return ctx.anthropic;
    const o = require('../lib/aikey').aiClientOptions();
    if (!o) return null;
    if (!aiClient) { const A = require('@anthropic-ai/sdk'); aiClient = new (A.default || A)(o); }
    return aiClient;
  };
  const AI_SCHEMA = {
    type: 'object',
    properties: {
      type_document: { type: 'string', enum: ['rib', 'visite_medicale', 'mutuelle_adhesion', 'mutuelle_dispense', 'bulletin_paie', 'contrat_ou_avenant', 'fin_de_contrat', 'autre'] },
      iban: { type: 'string' }, titulaire_du_compte: { type: 'string' }, date_visite: { type: 'string' },
      salaire_base_mensuel_brut: { type: 'number' }, justificatif_de_dispense: { type: 'boolean' },
      type_contrat: { type: 'string', enum: ['CDI', 'CDD', 'APPRENTISSAGE', 'PROFESSIONNALISATION', 'STAGE', ''] },
      date_debut_contrat: { type: 'string' }, date_fin_contrat: { type: 'string' }, date_sortie: { type: 'string' },
    },
    required: ['type_document', 'iban', 'titulaire_du_compte', 'date_visite', 'salaire_base_mensuel_brut', 'justificatif_de_dispense', 'type_contrat', 'date_debut_contrat', 'date_fin_contrat', 'date_sortie'],
    additionalProperties: false,
  };
  const AI_PROMPT = `Document RH d'une entreprise française (souvent un scan ou une photo). Identifie son type et relève uniquement ce qui y est écrit lisiblement :
- rib : l'IBAN complet (sans espaces) et le titulaire du compte ;
- visite_medicale (attestation de suivi, fiche d'aptitude, visite d'information et de prévention) : la date de la visite, au format AAAA-MM-JJ ;
- mutuelle_adhesion / mutuelle_dispense : justificatif_de_dispense = true si le document est une demande de dispense accompagnée d'un motif ou d'un justificatif (mutuelle du conjoint, CSS, CDD court, contrat individuel…) ;
- bulletin_paie : le montant du salaire de base mensuel brut (ligne « Salaire de base », colonne montant, en euros) ;
- contrat_ou_avenant : la rémunération brute mensuelle de base en euros (pas un taux horaire, pas un montant annuel) ; le type de contrat (pour un avenant : le type après l'avenant), la date de début et, s'il y en a une, la date de fin du contrat ou du renouvellement (format AAAA-MM-JJ ; pas la date de signature ni de naissance) ;
- fin_de_contrat (certificat de travail, solde de tout compte, attestation France Travail) : date_debut_contrat = date d'entrée et date_sortie = dernier jour du contrat (AAAA-MM-JJ).
Pour tout ce qui n'est pas écrit ou pas lisible : chaîne vide "" (ou 0 pour le salaire). N'invente rien.`;
  const AI_MIME = { 'image/jpeg': 'image', 'image/png': 'image', 'image/gif': 'image', 'image/webp': 'image', 'application/pdf': 'document' };

  async function readWithAi(ai, buf, mime) {
    const kind = AI_MIME[mime];
    const block = kind === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: mime, data: buf.toString('base64') } }
      : { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } };
    let r;
    for (let attempt = 0; ; attempt++) {
      try {
        r = await ai.messages.create({
          model: AI_MODEL, max_tokens: 4000,
          output_config: { effort: 'low', format: { type: 'json_schema', schema: AI_SCHEMA } },
          messages: [{ role: 'user', content: [block, { type: 'text', text: AI_PROMPT }] }],
        });
        break;
      } catch (err) {
        // Limite par minute du compte ou service surchargé : on attend puis on réessaie (3 fois)
        if (![429, 529, 503].includes(err?.status) || attempt >= 3 || ctx.anthropic) throw err;
        const wait = Math.min(60, Number(err.headers?.get?.('retry-after') || err.headers?.['retry-after']) || 15 * (attempt + 1));
        await new Promise((ok) => setTimeout(ok, wait * 1000));
      }
    }
    if (r.stop_reason === 'refusal') return null;
    const txt = (r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    try { return JSON.parse(txt); } catch { return null; }
  }

  /** Applique ce que l'IA a lu : seulement les cases vides, avec les mêmes garde-fous que la lecture automatique. */
  function applyAi(emp, x, today, src = null) {
    const out = [];
    if (!x) return out;
    const { isValidIban, normalizeIban } = require('../lib/iban');
    const t = x.type_document;
    if (!emp.iban_enc && x.iban) {
      const iban = normalizeIban(x.iban);
      if (isValidIban(iban) && !companyIbans(emp.company_id).map(normalizeIban).includes(iban)) {
        if (nameOnDoc(x.titulaire_du_compte || '', emp)) {
          q.run("UPDATE employees SET iban_enc = ?, iban_changed_at = datetime('now'), iban_checked_at = datetime('now') WHERE id = ?", encrypt(iban), emp.id); emp.iban_enc = 'x';
          out.push(`IBAN ${maskIban(iban)} (RIB à son nom)`);
        } else {
          askEmployee(emp.company_id, emp.id, 'iban');
          out.push(`RIB ${maskIban(iban)} ignoré : titulaire ${x.titulaire_du_compte ? `« ${String(x.titulaire_du_compte).slice(0, 60)} »` : 'illisible'}, pas au nom du salarié ; le RIB lui est demandé`);
        }
      }
    }
    if (!emp.medical_visit_date && t === 'visite_medicale' && /^\d{4}-\d{2}-\d{2}$/.test(x.date_visite || '') && x.date_visite >= '2000-01-01' && x.date_visite <= today && !Number.isNaN(Date.parse(x.date_visite))) {
      q.run('UPDATE employees SET medical_visit_date = ? WHERE id = ?', x.date_visite, emp.id); emp.medical_visit_date = x.date_visite;
      out.push(`visite médicale du ${x.date_visite.split('-').reverse().join('/')}`);
    }
    if (t === 'mutuelle_adhesion' && emp.mutuelle === 'a_traiter') { q.run("UPDATE employees SET mutuelle = 'adherent' WHERE id = ?", emp.id); emp.mutuelle = 'adherent'; out.push('mutuelle : adhérent(e)'); }
    if (t === 'mutuelle_dispense' && (emp.mutuelle === 'a_traiter' || (emp.mutuelle === 'dispense' && !emp.mutuelle_proof))) {
      const proof = x.justificatif_de_dispense ? 1 : 0;
      q.run("UPDATE employees SET mutuelle = 'dispense', mutuelle_proof = MAX(mutuelle_proof, ?) WHERE id = ?", proof, emp.id);
      if (emp.mutuelle === 'a_traiter') out.push(proof ? 'mutuelle : dispense, justificatif reçu' : 'mutuelle : dispense (justificatif à demander)');
      else if (proof) out.push('mutuelle : justificatif de dispense reçu');
      emp.mutuelle = 'dispense'; emp.mutuelle_proof = emp.mutuelle_proof || proof;
    }
    if (src?.id && ['contrat_ou_avenant', 'fin_de_contrat'].includes(t)) {
      const d = q.get('SELECT id, company_id, employee_id, kind FROM documents WHERE id = ?', src.id);
      if (d && d.employee_id === emp.id) {
        const kind = t === 'fin_de_contrat' ? 'fin_contrat' : d.kind === 'avenant' ? 'avenant' : 'contrat';
        saveContractRead({ ...d, kind }, { type: x.type_contrat || null, start: x.date_debut_contrat, end: x.date_fin_contrat, exit: x.date_sortie }, 'ia');
        out.push(...syncContractDates(emp.id).map((y) => `${y} (à vérifier)`));
      }
    }
    const g = Number(x.salaire_base_mensuel_brut);
    if (emp.base_salary_cents == null && ['bulletin_paie', 'contrat_ou_avenant'].includes(t) && Number.isFinite(g) && g >= 400 && g <= 25000 && !(src && sharedDoc(emp.company_id, src.sha))) {
      setGross(emp, g, { doc_id: src?.id || null, title: src?.title || null, how: 'ia' });
      out.push(`salaire de base ${g.toLocaleString('fr-FR', { minimumFractionDigits: 2 })} € brut (à vérifier)`);
    }
    return out;
  }

  /** Documents à faire lire : ceux qui peuvent remplir une case vide et que l'IA n'a pas encore lus. */
  function aiCandidates(companyId) {
    const docs = q.all(`SELECT d.id, d.employee_id, d.kind, d.title, d.original_name, d.mime, d.storage_key, d.size_bytes, d.sha256 FROM documents d
      WHERE d.company_id = ? AND NOT EXISTS (SELECT 1 FROM doc_ai_reads r WHERE r.document_id = d.id) ORDER BY COALESCE(d.period, '') DESC, d.uploaded_at DESC`, companyId);
    const kindOf = (d) => { const t = key(`${d.title} ${d.original_name || ''}`); if (/\brib\b|releve d.?identite bancaire|coordonnees bancaires|\biban\b/.test(t)) return 'rib'; if (/mutuelle|dispense|complementaire sante/.test(t)) return 'mutuelle'; if (/medecin|visite|aptitude|sante au travail|\bvip\b/.test(t)) return 'medecine'; return d.kind; };
    const out = [];
    for (const e of q.all("SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0", companyId)) {
      const need = { rib: !e.iban_enc, medecine: !e.medical_visit_date, mutuelle: e.mutuelle === 'a_traiter' || (e.mutuelle === 'dispense' && !e.mutuelle_proof), gross: e.base_salary_cents == null };
      if (!Object.values(need).some(Boolean)) continue;
      const mine = docs.filter((d) => d.employee_id === e.id && AI_MIME[d.mime || 'application/pdf'] && (d.size_bytes || 0) < 15 * 1024 * 1024);
      const pick = [];
      for (const d of mine) {
        const k = kindOf(d);
        if ((k === 'rib' && need.rib) || (k === 'medecine' && need.medecine) || (k === 'mutuelle' && need.mutuelle)) pick.push(d);
      }
      // Le salaire : le bulletin le plus récent, sinon le dernier avenant ou contrat
      if (need.gross) { const g = mine.find((d) => d.kind === 'bulletin' && payDoc(d)) || mine.find((d) => ['avenant', 'contrat'].includes(d.kind) && payDoc(d)); if (g) pick.push(g); }
      // Documents sans type (« Scan_0012.pdf ») : peut-être le RIB ou l'attestation qui manque
      if (need.rib || need.medecine || need.mutuelle) pick.push(...mine.filter((d) => ['autre', 'attestation', 'identite'].includes(d.kind) && !pick.includes(d)).slice(0, 3));
      for (const d of [...new Set(pick)].slice(0, 5)) out.push({ ...d, emp: e });
    }
    // Contrats et documents de fin de contrat scannés : dates illisibles sans l'IA (anciens salariés compris)
    const seen = new Set(out.map((d) => d.id));
    for (const d of q.all(`SELECT d.id, d.employee_id, d.kind, d.title, d.original_name, d.mime, d.storage_key, d.size_bytes, d.sha256 FROM documents d
        JOIN doc_contract_reads r ON r.document_id = d.id WHERE d.company_id = ? AND r.how = 'scan' AND r.start IS NULL AND r.end_d IS NULL AND r.exit_d IS NULL
        AND NOT EXISTS (SELECT 1 FROM doc_ai_reads a WHERE a.document_id = d.id)`, companyId)) {
      if (seen.has(d.id) || !AI_MIME[d.mime || 'application/pdf'] || (d.size_bytes || 0) >= 15 * 1024 * 1024) continue;
      const e = q.get('SELECT * FROM employees WHERE id = ? AND COALESCE(hors_effectif, 0) = 0 AND dates_manual_at IS NULL', d.employee_id);
      if (e) out.push({ ...d, emp: e });
    }
    return out;
  }

  /** Erreur du service d'IA expliquée simplement (global = inutile d'essayer les documents suivants). */
  const explain = (err) => {
    const st = err?.status, msg = String(err?.error?.error?.message || err?.message || '').slice(0, 200);
    if (st === 401) return { global: true, text: 'La clé de l\'intelligence artificielle est refusée par Anthropic (clé invalide ou supprimée). Vérifiez ANTHROPIC_API_KEY sur le serveur.' };
    if (st === 403) return { global: true, text: 'Cette clé n\'a pas le droit d\'utiliser ce service (droits du compte Anthropic).' };
    if (st === 404) return { global: true, text: 'Le modèle d\'IA n\'est pas disponible pour cette clé.' };
    if (st === 402 || /credit|billing|balance/i.test(msg)) return { global: true, text: 'Le compte Anthropic n\'a plus de crédit : rechargez-le sur console.anthropic.com (Billing).' };
    if (st === 429) return { global: true, text: 'Le compte Anthropic a atteint sa limite de demandes par minute. Attendez une minute et relancez ; la limite augmente avec l\'usage du compte.' };
    if (st === 529 || st === 503) return { global: true, text: 'Le service d\'IA est surchargé en ce moment : relancez dans quelques minutes.' };
    if (st === 413) return { global: false, doc: true, text: 'Document trop lourd pour être lu.' };
    if (st === 400) return { global: false, doc: true, text: `Document refusé par l'IA : ${msg}` };
    if (!st) return { global: true, text: `Le serveur n'arrive pas à joindre le service d'IA (${msg || 'connexion impossible'}).` };
    return { global: false, text: `Erreur ${st} : ${msg}` };
  };
  /** Pistes sur la clé d'API quand Anthropic la refuse (jamais la clé elle-même). */
  const keyHints = (err) => {
    const d = require('../lib/aikey').aiKeyDiagnostic();
    const hints = [];
    if (err?.status === 401) {
      if (d.masked_copy) hints.push('la clé collée est la version masquée affichée dans la liste de console.anthropic.com (avec « … ») : elle ne fonctionne pas. Créez une nouvelle clé et copiez-la au moment où elle s\'affiche en entier, avec le bouton Copier');
      else if (!d.starts_ok) hints.push(`la valeur enregistrée (${d.length} caractères) ne contient pas de clé « sk-ant-… » : ce qui a été collé n'est pas une clé d'API Anthropic. Créez une clé dans console.anthropic.com › Settings › API Keys et copiez-la avec le bouton Copier`);
      else if (d.length < 90) hints.push(`la clé ne fait que ${d.length} caractères, une clé complète en fait un peu plus de 100 : elle a été coupée au collage`);
      else if (d.length > 130) hints.push(`la clé fait ${d.length} caractères, une clé complète en fait un peu plus de 100 : du texte en trop a été collé avec`);
      if (d.extracted) hints.push('du texte entourait la clé dans le fichier : ZotRH a gardé seulement le morceau « sk-ant-… »');
      if (d.auth_token_too) hints.push('une variable ANTHROPIC_AUTH_TOKEN existe aussi dans le fichier : supprimez cette ligne');
      if (!hints.length) hints.push('la clé a le bon format : elle a sans doute été désactivée ou supprimée dans console.anthropic.com, ou le compte n\'a pas de crédit ; créez-en une nouvelle');
    }
    return hints;
  };
  /** Test de connexion : une toute petite demande, sans aucune donnée de l'entreprise. */
  app.post('/api/lecture-ia/test', auth, role('admin'), async (req, res) => {
    const ai = getAi();
    if (!ai) return res.json({ ok: false, message: 'L\'intelligence artificielle n\'est pas configurée sur ce serveur : la clé ANTHROPIC_API_KEY est absente de /etc/zotrh/zotrh.env.' });
    try {
      await ai.messages.create({ model: AI_MODEL, max_tokens: 200, output_config: { effort: 'low' }, messages: [{ role: 'user', content: 'Réponds simplement : OK' }] });
      res.json({ ok: true, message: 'Connexion réussie : l\'intelligence artificielle répond.' });
    } catch (err) {
      console.error('Test IA :', err?.status || '', err?.message);
      const d = require('../lib/aikey').aiKeyDiagnostic();
      const hints = keyHints(err);
      res.json({ ok: false, message: explain(err).text, status: err?.status || null, hints, key: { length: d.length, starts_ok: d.starts_ok, cleaned: d.cleaned, extracted: d.extracted } });
    }
  });
  app.get('/api/lecture-ia', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT ai_doc_reading FROM companies WHERE id = ?', req.user.company_id);
    res.json({ enabled: Boolean(c?.ai_doc_reading), available: Boolean(getAi()), pending: c?.ai_doc_reading ? aiCandidates(req.user.company_id).length : null });
  });
  app.put('/api/lecture-ia', auth, role('admin'), (req, res) => {
    const on = req.body?.enabled ? 1 : 0;
    q.run('UPDATE companies SET ai_doc_reading = ? WHERE id = ?', on, req.user.company_id);
    audit(req, on ? 'lecture_ia.activee' : 'lecture_ia.desactivee', {});
    if (on && !ctx.anthropic) setImmediate(() => aiBackground()); // premiers documents lus tout de suite
    res.json({ enabled: Boolean(on) });
  });
  // Lecture au fil de l'eau : quand l'option est activée, les scans en attente sont lus par petits lots toutes les
  // quelques minutes (nouveaux imports compris), sans rien à lancer. Arrêt du lot à la première erreur générale.
  let aiBusy = false;
  async function aiBackground() {
    if (aiBusy) return; aiBusy = true;
    try {
      const ai = getAi(); if (!ai) return;
      for (const c of q.all('SELECT id FROM companies WHERE ai_doc_reading = 1')) {
        const today = new Date().toISOString().slice(0, 10);
        for (const d of aiCandidates(c.id).slice(0, 6)) {
          let buf; try { buf = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))); } catch { q.run('INSERT OR REPLACE INTO doc_ai_reads (document_id, company_id, found) VALUES (?, ?, ?)', d.id, c.id, 'erreur'); continue; }
          let x;
          try { x = await readWithAi(ai, buf, d.mime || 'application/pdf'); } catch (err) {
            const e = explain(err); console.error('[lecture IA auto]', err?.status || '', err?.message);
            if (e.doc) q.run('INSERT OR REPLACE INTO doc_ai_reads (document_id, company_id, found) VALUES (?, ?, ?)', d.id, c.id, 'erreur');
            if (e.global) return; continue;
          }
          const emp = q.get('SELECT * FROM employees WHERE id = ?', d.emp.id);
          const f = applyAi(emp, x, today, { id: d.id, title: d.title, sha: d.sha256 });
          q.run('INSERT OR REPLACE INTO doc_ai_reads (document_id, company_id, found) VALUES (?, ?, ?)', d.id, c.id, x?.type_document || null);
          if (f.length) console.log(`[lecture IA auto] société ${c.id} : ${f.length} information(s) complétée(s)`);
        }
      }
    } catch (err) { console.error('[lecture IA auto]', err.message); } finally { aiBusy = false; }
  }
  if (!ctx.noTimer && !ctx.anthropic) { const t = setInterval(aiBackground, 4 * 60 * 1000); t.unref?.(); }
  ctx.aiBackground = aiBackground;

  app.post('/api/lecture-ia/lancer', auth, role('admin'), async (req, res, next) => {
    try {
      const companyId = req.user.company_id;
      if (!q.get('SELECT ai_doc_reading FROM companies WHERE id = ?', companyId)?.ai_doc_reading) throw new HttpError(400, 'Activez d\'abord la lecture des scans par l\'IA.');
      const ai = getAi();
      if (!ai) throw new HttpError(400, 'L\'intelligence artificielle n\'est pas configurée sur ce serveur (même réglage que l\'Assistant RH).');
      const list = aiCandidates(companyId);
      const batch = list.slice(0, 8);
      const today = new Date().toISOString().slice(0, 10);
      const filled = []; let read = 0, errors = 0, stop = null, lastErr = null; const reasons = new Map();
      const one = async (d) => {
        let buf; try { buf = decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))); } catch { errors++; reasons.set('fichier', 'Fichier introuvable dans le coffre-fort.'); q.run('INSERT OR REPLACE INTO doc_ai_reads (document_id, company_id, found) VALUES (?, ?, ?)', d.id, companyId, 'erreur'); return; }
        let x;
        try { x = await readWithAi(ai, buf, d.mime || 'application/pdf'); } catch (err) {
          errors++; lastErr = err; const e = explain(err); reasons.set(e.text, e.text);
          console.error('Lecture IA :', err?.status || '', err?.message);
          if (e.global) stop = e.text;
          if (e.doc) q.run('INSERT OR REPLACE INTO doc_ai_reads (document_id, company_id, found) VALUES (?, ?, ?)', d.id, companyId, 'erreur'); // ne bloque pas les suivants
          return;
        }
        read++;
        const emp = q.get('SELECT * FROM employees WHERE id = ?', d.emp.id);
        const f = applyAi(emp, x, today, { id: d.id, title: d.title, sha: d.sha256 });
        q.run('INSERT OR REPLACE INTO doc_ai_reads (document_id, company_id, found) VALUES (?, ?, ?)', d.id, companyId, x?.type_document || null);
        if (f.length) filled.push({ employee: empName(emp), employee_id: emp.id, fields: f, source: d.title });
      };
      // Un document après l'autre (les scans sont lourds : respect de la limite par minute du compte) ; arrêt dès une erreur générale
      for (const d of batch) { if (stop) break; await one(d); }
      audit(req, 'lecture_ia.lancee', { read, filled: filled.length, errors });
      res.json({ read, errors, filled, stop, hints: stop && lastErr ? keyHints(lastErr) : [], reasons: [...reasons.values()].slice(0, 5), remaining: Math.max(0, aiCandidates(companyId).length) });
    } catch (err) { next(err); }
  });

  /** Reprise unique : un salaire déjà présent qui figure dans un bulletin, contrat ou avenant du salarié est marqué « à vérifier ». */
  async function markLegacySalaries(companyId) {
    const c = q.get('SELECT salary_src_marked FROM companies WHERE id = ?', companyId);
    if (!c || c.salary_src_marked) return 0;
    let n = 0;
    for (const e of q.all('SELECT id, base_salary_cents FROM employees WHERE company_id = ? AND base_salary_cents IS NOT NULL AND base_salary_src IS NULL', companyId)) {
      const docs = q.all("SELECT id, title, kind, mime, storage_key, sha256 FROM documents WHERE employee_id = ? AND kind IN ('bulletin', 'contrat', 'avenant') ORDER BY uploaded_at DESC LIMIT 12", e.id);
      for (const d of docs) {
        if (d.mime && d.mime !== 'application/pdf') continue;
        let text = ''; try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), 'application/pdf'); } catch { continue; }
        const v = e.base_salary_cents / 100;
        const forms = [v.toFixed(2).replace('.', ','), v.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\s/g, ' '), v.toFixed(2)];
        const flatText = text.replace(/[\s  ]/g, ' ');
        if (forms.some((f) => flatText.includes(f) || flatText.replace(/(\d) (?=\d{3}\b)/g, '$1').includes(f.replace(/ /g, '')))) {
          q.run('UPDATE employees SET base_salary_src = ? WHERE id = ?', JSON.stringify({ doc_id: d.id, title: d.title, how: 'lecture', reprise: 1, commun: sharedDoc(companyId, d.sha256) ? 1 : 0 }), e.id);
          n++; break;
        }
      }
    }
    q.run('UPDATE companies SET salary_src_marked = 1 WHERE id = ?', companyId);
    return n;
  }
  setTimeout(async () => { try { for (const c of q.all('SELECT id FROM companies')) await markLegacySalaries(c.id); } catch { /* base fermée */ } }, 9000).unref();
  setTimeout(async () => { try { for (const c of q.all('SELECT id FROM companies')) await ficheFromDocs(c.id); } catch { /* base fermée */ } }, 15000).unref();

  // ---------- Affichage obligatoire complété depuis les documents importés ----------
  const AFF = require('../lib/affichage');
  const { extractAffichage } = require('../lib/affichageextract');
  const AFF_MIME = { pdf: 'application/pdf', docx: TYPES.docx };
  /**
   * Remplit les rubriques vides de l'affichage (jamais ce qui est déjà saisi) : réglages de l'entreprise, contacts utiles,
   * puis documents de l'entreprise, affichages déposés, documents de médecine du travail, DPAE, bulletins et contrats récents.
   */
  async function affichageFromDocs(companyId) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', companyId);
    if (!c) return { filled: [] };
    let info = {}; try { info = JSON.parse(c.affichage_info || '{}') || {}; } catch { info = {}; }
    const filled = [];
    const fields = Object.fromEntries(AFF.ITEMS.filter((it) => it.kind === 'info').map((it) => [it.key, it.fields.map(([k, l]) => [k, l])]));
    const label = (item) => AFF.ITEMS.find((it) => it.key === item).label;
    const set = (item, field, value, source) => {
      if (!value || !fields[item]?.some(([k]) => k === field)) return;
      info[item] = info[item] || {};
      if (info[item][field]) return;
      info[item][field] = String(value).slice(0, 600);
      filled.push({ item, item_label: label(item), field, field_label: fields[item].find(([k]) => k === field)[1], value: info[item][field], source });
    };
    const missing = () => Object.entries(fields).some(([item, fs]) => item !== 'secours' && item !== 'defenseur' && fs.some(([k]) => !info[item]?.[k]));
    // Contacts utiles de l'entreprise (catégorie médecine du travail)
    try {
      const cfg = c.contacts_info ? JSON.parse(decrypt(c.contacts_info)) : {};
      const med = (cfg.own || []).find((x) => x.cat === 'medecine');
      if (med) { set('medecine', 'nom', med.name, 'Contacts utiles'); set('medecine', 'telephone', med.phone, 'Contacts utiles'); }
    } catch { /* contacts illisibles */ }
    // Documents : les plus sûrs d'abord
    const docs = [];
    try {
      for (const d of q.all('SELECT title, folder, ext, storage_key FROM company_docs WHERE company_id = ? ORDER BY uploaded_at DESC LIMIT 60', companyId)) {
        if (AFF_MIME[d.ext]) docs.push({ kind: 'entreprise', title: `${d.title} (Documents de l'entreprise)`, mime: AFF_MIME[d.ext], storage_key: d.storage_key, folder: d.folder });
      }
    } catch { /* table pas encore créée */ }
    for (const f of q.all("SELECT title, mime, storage_key FROM company_files WHERE company_id = ? AND category = 'affichage' AND archived_at IS NULL ORDER BY uploaded_at DESC LIMIT 30", companyId)) docs.push({ kind: 'affichage', title: `${f.title} (Affichage)`, mime: f.mime, storage_key: f.storage_key });
    const empDocs = (kinds, n) => q.all(`SELECT d.title, d.mime, d.storage_key, d.kind, e.first_name, e.last_name FROM documents d LEFT JOIN employees e ON e.id = d.employee_id
      WHERE d.company_id = ? AND d.kind IN (${kinds.map(() => '?').join(',')}) ORDER BY d.uploaded_at DESC LIMIT ${n}`, companyId, ...kinds);
    for (const d of empDocs(['medecine'], 12)) docs.push({ kind: 'medecine', title: `${d.title}${d.last_name ? ` (${d.first_name} ${d.last_name})` : ''}`, mime: d.mime, storage_key: d.storage_key });
    for (const d of empDocs(['dpae'], 4)) docs.push({ kind: 'dpae', title: `${d.title}${d.last_name ? ` (${d.first_name} ${d.last_name})` : ''}`, mime: d.mime, storage_key: d.storage_key });
    for (const d of empDocs(['bulletin'], 3)) docs.push({ kind: 'bulletin', title: `${d.title}${d.last_name ? ` (${d.first_name} ${d.last_name})` : ''}`, mime: d.mime, storage_key: d.storage_key });
    for (const d of empDocs(['contrat', 'avenant'], 5)) docs.push({ kind: 'contrat', title: `${d.title}${d.last_name ? ` (${d.first_name} ${d.last_name})` : ''}`, mime: d.mime, storage_key: d.storage_key });
    for (const d of docs) {
      if (!missing()) break;
      let text = '';
      try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), d.mime || 'application/pdf'); } catch { continue; }
      if (!text) continue;
      const got = extractAffichage(text, { kind: d.kind });
      for (const [item, vals] of Object.entries(got)) for (const [field, v] of Object.entries(vals)) set(item, field, v, d.title);
    }
    // Réglages : service de santé au travail (DPAE) et convention de l'entreprise
    if (c.health_service) set('medecine', 'nom', c.health_service, "Réglages de l'entreprise");
    if (c.idcc) set('convention', 'intitule', c.idcc === '1516' ? 'Convention collective nationale des organismes de formation (IDCC 1516)' : `IDCC ${c.idcc}`, "Réglages de l'entreprise");
    // Où consulter la convention : le dossier des documents de l'entreprise, s'il contient quelque chose
    try {
      const n = q.get("SELECT COUNT(*) AS n FROM company_docs WHERE company_id = ? AND folder = 'Obligations légales/Convention collective et accords'", companyId).n;
      if (n) set('convention', 'consultation', "Dans ZotRH : Documents de l'entreprise › Obligations légales › Convention collective et accords. Texte officiel sur legifrance.gouv.fr.", "Documents de l'entreprise");
    } catch { /* table pas encore créée */ }
    if (filled.length) q.run('UPDATE companies SET affichage_info = ? WHERE id = ?', JSON.stringify(info), companyId);
    const still = Object.entries(fields).filter(([item]) => item !== 'secours' && item !== 'defenseur')
      .flatMap(([item, fs]) => fs.filter(([k]) => !info[item]?.[k]).map(([, l]) => `${label(item)} : ${l}`));
    return { filled, missing: still };
  }
  app.post('/api/affichage/auto-remplir', auth, role('admin'), async (req, res, next) => {
    try {
      const r = await affichageFromDocs(req.user.company_id);
      audit(req, 'affichage.auto', { filled: r.filled.length });
      res.json(r);
    } catch (err) { next(err); }
  });
  setTimeout(async () => { try { for (const c of q.all('SELECT id FROM companies')) await affichageFromDocs(c.id); } catch { /* base fermée */ } }, 12000).unref();

  /**
   * Reprise depuis le règlement intérieur (remplace ce qui était saisi) : horaires collectifs, et congés payés s'ils y figurent.
   * Cherche le règlement dans les documents de l'entreprise, puis dans les documents mal rangés sur une fiche.
   */
  app.post('/api/affichage/depuis-reglement', auth, role('admin'), async (req, res, next) => {
    try {
      const { horairesReglement, conges, referent } = require('../lib/affichageextract');
      const companyId = req.user.company_id;
      const isRi = (x) => /r[eè]glement[\s_-]*int[eé]rieur/i.test(String(x || '').normalize('NFC'));
      const cands = [];
      try {
        for (const d of q.all('SELECT title, folder, ext, storage_key, uploaded_at FROM company_docs WHERE company_id = ? ORDER BY uploaded_at DESC', companyId)) {
          if ((isRi(d.title) || /Règlement intérieur/.test(d.folder)) && AFF_MIME[d.ext]) cands.push({ title: d.title, mime: AFF_MIME[d.ext], storage_key: d.storage_key });
        }
      } catch { /* table absente */ }
      for (const d of q.all('SELECT title, original_name, mime, storage_key FROM documents WHERE company_id = ? ORDER BY uploaded_at DESC', companyId)) {
        if (isRi(d.title) || isRi(d.original_name)) cands.push({ title: d.title, mime: d.mime || 'application/pdf', storage_key: d.storage_key });
      }
      if (!cands.length) throw bad('Aucun règlement intérieur trouvé : déposez-le dans Documents de l\'entreprise › Obligations légales › Règlement intérieur');
      const c = q.get('SELECT affichage_info FROM companies WHERE id = ?', companyId);
      let info = {}; try { info = JSON.parse(c.affichage_info || '{}') || {}; } catch { info = {}; }
      for (const d of cands) {
        let text = '';
        try { text = await textOf(decryptBuffer(fs.readFileSync(vaultPath(d.storage_key))), d.mime); } catch { continue; }
        if (!text || text.replace(/\s/g, '').length < 200) continue;
        const flatT = text.replace(/\s+/g, ' ');
        const changed = [];
        const h = horairesReglement(flatT).horaires;
        if (h) { info.horaires = { ...(info.horaires || {}), horaires: h.slice(0, 600) }; changed.push({ label: 'Horaires collectifs et repos', value: info.horaires.horaires }); }
        const cg = conges(flatT);
        for (const [k, l] of [['periode', 'Congés payés : période de prise'], ['ordre', 'Congés payés : ordre des départs']]) if (cg[k]) { info.conges = { ...(info.conges || {}), [k]: cg[k] }; changed.push({ label: l, value: cg[k] }); }
        const rf = referent(flatT);
        if (rf.nom && !info.referent?.nom) { info.referent = { ...(info.referent || {}), ...rf }; changed.push({ label: 'Référent harcèlement', value: rf.nom }); }
        if (!changed.length) continue;
        q.run('UPDATE companies SET affichage_info = ? WHERE id = ?', JSON.stringify(info), companyId);
        audit(req, 'affichage.reglement', { n: changed.length });
        return res.json({ source: d.title, changed });
      }
      res.json({ source: cands[0].title, changed: [], message: 'Le règlement intérieur a été lu, mais aucun paragraphe sur les horaires n\'y a été trouvé (ou c\'est un scan). Recopiez le passage à la main dans la case.' });
    } catch (err) { next(err); }
  });

  /** Départs jamais saisis : la fiche est restée « en poste » alors que les bulletins se sont arrêtés.
   *  Repère : le dernier bulletin de la personne a au moins 2 mois de retard sur le dernier mois de paie de l'entreprise.
   *  - Solde de tout compte, certificat de travail ou attestation France Travail dans son dossier, ou 3 mois sans bulletin
   *    (et aucun arrêt de travail depuis) : sortie enregistrée toute seule à la fin du mois du dernier bulletin (exit_auto = 2).
   *  - Sinon : proposée, un clic suffit.
   *  Un bulletin plus récent arrive ensuite : la personne revient en poste. */
  const lastDay = (p) => { const [y, m] = p.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
  const monthsBetween = (a, b) => { const [ya, ma] = a.split('-').map(Number), [yb, mb] = b.split('-').map(Number); return (yb - ya) * 12 + (mb - ma); };
  function inferDepartures(companyId) {
    const out = { done: [], suggested: [], back: [] };
    // Dernier mois de paie « réel » de l'entreprise : jamais dans le futur, et payé à assez de monde.
    // Un bulletin mal daté, ou un PDF de toute l'équipe rangé chez une seule personne, ne fait donc partir personne.
    const thisMonth = new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 7);
    const perMonth = q.all(`SELECT period AS p, COUNT(DISTINCT employee_id) AS n FROM documents WHERE company_id = ? AND kind = 'bulletin'
      AND employee_id IS NOT NULL AND period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND period <= ? GROUP BY period ORDER BY period`, companyId, thisMonth);
    if (!perMonth.length) return out;
    const peak = Math.max(...perMonth.map((x) => x.n));
    const enough = peak <= 1 ? 1 : Math.max(2, Math.ceil(peak * 0.3));
    const latest = perMonth.filter((x) => x.n >= enough).pop()?.p;
    if (!latest) return out;
    const lastOf = (id) => q.get("SELECT MAX(period) AS p FROM documents WHERE employee_id = ? AND kind = 'bulletin' AND period GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'", id)?.p;
    // Retour : sortie déduite, mais un bulletin postérieur est arrivé depuis
    for (const e of q.all('SELECT id, first_name, last_name, exit_date FROM employees WHERE company_id = ? AND exit_auto = 2 AND exit_date IS NOT NULL', companyId)) {
      const last = lastOf(e.id);
      if (last && last > e.exit_date.slice(0, 7)) {
        q.run('UPDATE employees SET exit_date = NULL, exit_reason = NULL, exit_auto = NULL, active = 1 WHERE id = ?', e.id);
        out.back.push(empName(e));
      }
    }
    const emps = q.all(`SELECT * FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0 AND exit_date IS NULL
      AND COALESCE(contract_type, '') <> 'STAGE' AND exit_kept_at IS NULL`, companyId);
    for (const e of emps) {
      if (isSigner(e)) continue;
      const last = lastOf(e.id);
      if (!last) continue;
      const gap = monthsBetween(last, latest);
      if (gap < 2) continue;
      const docs = q.all('SELECT kind, title, original_name, period FROM documents WHERE employee_id = ?', e.id);
      const fin = docs.some((d) => d.kind === 'fin_contrat' || /solde de tout compte|\bstc\b|certificat de travail|france travail|pole emploi|attestation employeur/.test(key(`${d.title} ${d.original_name || ''}`)));
      const arretSince = docs.some((d) => d.kind === 'arret' && (!d.period || d.period >= last));
      const exit = lastDay(last);
      const item = { id: e.id, employee: empName(e), last, exit, gap, fin };
      if (fin || (gap >= 3 && !arretSince)) {
        q.run("UPDATE employees SET exit_date = ?, exit_reason = COALESCE(exit_reason, 'Fin de contrat'), active = 0, exit_auto = 2 WHERE id = ?", exit, e.id);
        out.done.push(item);
      } else out.suggested.push(item);
    }
    if (out.done.length) console.log(`[départs] ${out.done.length} salarié(s) passé(s) dans les anciens salariés (plus aucun bulletin depuis 2 mois ou plus)`);
    return out;
  }
  ctx.inferDepartures = inferDepartures;
  app.post('/api/import/departs', auth, role('admin'), (req, res, next) => {
    try {
      const c = req.user.company_id, id = Number(req.body?.employee_id);
      const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', id, c);
      if (!e) throw bad('Salarié introuvable');
      if (req.body?.undo) {
        // « Toujours en poste » : la sortie déduite est annulée et ne sera plus proposée
        q.run('UPDATE employees SET exit_date = NULL, exit_reason = NULL, exit_auto = NULL, active = 1, exit_kept_at = ? WHERE id = ?', new Date().toISOString(), id);
        audit(req, 'employees.depart_annule', { id });
        return res.json({ ok: true });
      }
      const exit = String(req.body?.exit_date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(exit)) throw bad('Date de sortie invalide');
      q.run("UPDATE employees SET exit_date = ?, exit_reason = COALESCE(exit_reason, 'Fin de contrat'), active = CASE WHEN ? < date('now') THEN 0 ELSE active END, exit_auto = 2 WHERE id = ?", exit, exit, id);
      audit(req, 'employees.depart', { id, exit });
      res.json({ ok: true });
    } catch (err) { next(err); }
  });
  async function fullRepair(companyId, userId = null) {
    const req = { user: { company_id: companyId, id: userId }, ip: null, headers: {} };
    let moved = 0;
    try { moved = ctx.rehomeHidden ? ctx.rehomeHidden(companyId) : 0; } catch { /* */ }
    const fin = await fixFinContrat(companyId); restoreOriginalNames(companyId);
    let signer = 0, retyped = 0;
    let secured = 0, wrong = { moved: [], orphans: [] };
    try { wrong = wrongPerson(companyId); } catch (e) { console.error('Rangement :', e.message); }
    let back = { moved: [], left: [] };
    try { back = await staffDocsBack(companyId); } catch (e) { console.error('Rangement :', e.message); }
    try { signer = rehomeSignerDocs(companyId); retyped = retypeFromNames(companyId); secured = secureCompanyFallback(companyId); } catch (e) { console.error('Réparation :', e.message); }
    const ren0 = await renameBulletins(companyId);
    let dep = { done: [], suggested: [], back: [] };
    try { dep = inferDepartures(companyId); } catch (e) { console.error('Départs :', e.message); }
    const chk = await checkBulletins(req, true);
    // Bulletins changés de salarié ou de mois par la vérification : renommés à nouveau
    const ren = chk.fixed ? await renameBulletins(companyId) : ren0;
    if (ren !== ren0) ren.renamed += ren0.renamed;
    const refiled = refileBulletins(companyId);
    const dpae = await fixDpae(companyId);
    let dpaeDone = []; try { dpaeDone = await dpaeFromDocs(companyId); } catch (e) { console.error('DPAE :', e.message); }
    const hidden = q.all(`SELECT e.first_name, e.last_name, COUNT(d.id) AS n FROM documents d JOIN employees e ON e.id = d.employee_id
      WHERE d.company_id = ? AND COALESCE(e.hors_effectif, 0) = 1 AND e.active = 0 GROUP BY e.id`, companyId)
      .map((x) => ({ employee: empName(x), n: x.n }));
    let lost = [], never = [];
    const dismissed = new Set(q.all('SELECT filename FROM import_dismissed WHERE company_id = ?', companyId).map((x) => x.filename));
    try {
      // Fichiers rangés puis retirés depuis, sans autre exemplaire rangé
      // (un fichier rangé dans les documents de l'entreprise n'a pas de document_id : il n'est pas « retiré »)
      lost = q.all(`SELECT l.filename, l.path, l.created_at FROM import_log l WHERE l.company_id = ? AND l.result = 'range' AND l.document_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = l.document_id)
          AND NOT EXISTS (SELECT 1 FROM import_log l2 JOIN documents d2 ON d2.id = l2.document_id WHERE l2.company_id = l.company_id AND l2.filename = l.filename AND l2.result = 'range')
          AND NOT EXISTS (SELECT 1 FROM documents d3 WHERE d3.company_id = l.company_id AND d3.original_name = l.filename)
          AND NOT EXISTS (SELECT 1 FROM document_trash t WHERE t.company_id = l.company_id AND t.document_id = ABS(l.document_id))
          AND NOT EXISTS (SELECT 1 FROM company_docs c WHERE c.company_id = l.company_id AND (c.title || '.' || c.ext) = l.filename)
          GROUP BY l.filename ORDER BY l.id DESC LIMIT 500`, companyId).filter((l) => !dismissed.has(l.filename));
      // Fichiers jamais rangés (salarié non reconnu, refusé, erreur), quel que soit leur type
      never = q.all(`SELECT l.filename, l.path, l.reason, l.created_at FROM import_log l WHERE l.company_id = ? AND l.id IN (SELECT MAX(id) FROM import_log WHERE company_id = ? GROUP BY filename, path)
          AND l.result NOT IN ('range', 'doublon')
          AND NOT EXISTS (SELECT 1 FROM import_log l2 WHERE l2.company_id = l.company_id AND l2.filename = l.filename AND l2.result IN ('range', 'doublon'))
          AND NOT EXISTS (SELECT 1 FROM documents d3 WHERE d3.company_id = l.company_id AND d3.original_name = l.filename)
          ORDER BY l.id DESC LIMIT 500`, companyId, companyId).filter((l) => !dismissed.has(l.filename));
    } catch { /* journal absent */ }
    const report = {
      at: new Date().toISOString(),
      checked: q.get('SELECT COUNT(*) AS n FROM documents WHERE company_id = ?', companyId).n,
      bulletins: chk.checked, unreadable: chk.unreadable,
      fixed: { moved_from_hidden: moved, bulletins: chk.fixed, renamed: ren.renamed, matricules: chk.matricules, refiled, dpae: dpae.reclassed, fin_contrat: fin.length, signer, retyped, secured, wrong_person: wrong.moved.length, staff_back: back.moved.length, dpae_done: dpaeDone.length, departures: dep.done.length, back: dep.back.length },
      dpae_done: dpaeDone, departures: dep.done, departures_back: dep.back, wrong_person: wrong.moved.slice(0, 200),
      medical_to_check: dpae.medical_cleared,
      left: {
        homonyms: chk.problems.filter((p) => p.issues.some((i) => i.type === 'homonyme')).map((p) => ({ document_id: p.document_id, title: p.title, employee: p.employee, candidates: p.issues.find((i) => i.type === 'homonyme').candidates || [] })),
        duplicates: chk.duplicates, missing: chk.missing, starts: chk.starts, entry_check: chk.entry_check, hidden, lost, never, dismissed: dismissed.size,
        no_month: ren.missing,
        departures: dep.suggested,
        other_person: wrong.orphans,
        staff_in_company: back.left,
        no_matricule: q.all("SELECT first_name, last_name FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0 AND contract_type <> 'STAGE' AND (matricule IS NULL OR matricule = '') ORDER BY last_name", companyId).map(empName),
      },
    };
    q.run('INSERT INTO repair_reports (company_id, at, report) VALUES (?,?,?) ON CONFLICT(company_id) DO UPDATE SET at = excluded.at, report = excluded.report', companyId, report.at, JSON.stringify(report));
    const total = back.moved.length + wrong.moved.length + secured + dep.done.length + signer + retyped + fin.length + moved + chk.fixed + ren.renamed + refiled + dpae.reclassed;
    if (total) audit(req, 'documents.verification_complete', report.fixed);
    return report;
  }
  app.get('/api/documents/verification', auth, role('admin'), (req, res) => {
    const r = q.get('SELECT report FROM repair_reports WHERE company_id = ?', req.user.company_id);
    // Votre propre fiche : « Mon espace » ne montre que les documents de la fiche reliée à votre compte
    const me = req.user.employee_id ? q.get('SELECT first_name, last_name, active, hors_effectif FROM employees WHERE id = ?', req.user.employee_id) : null;
    res.json({ report: r ? JSON.parse(r.report) : null, my_fiche: me ? { name: empName(me), hidden: !!(me.hors_effectif || !me.active) } : null });
  });
  app.post('/api/documents/verification', auth, role('admin'), async (req, res, next) => {
    try { res.json(await fullRepair(req.user.company_id, req.user.id)); } catch (err) { next(err); }
  });
  /** Lancée par le serveur après chaque démarrage (donc après chaque mise à jour), pour toutes les entreprises. */
  app.locals.repairAll = async () => {
    for (const c of q.all('SELECT DISTINCT company_id FROM documents')) {
      try { const r = await fullRepair(c.company_id); const f = r.fixed; if (f.moved_from_hidden + f.bulletins + f.renamed + f.refiled + (f.fin_contrat || 0)) console.log(`Entreprise ${c.company_id} : ${f.fin_contrat || 0} document(s) de fin de contrat reclassé(s), ${f.moved_from_hidden} document(s) replacé(s), ${f.bulletins} bulletin(s) corrigé(s), ${f.renamed} renommé(s), ${f.refiled} reclassé(s)`); } catch (e) { console.error('Vérification des documents :', e.message); }
    }
  };

  /** Fiche créée depuis l'import : stagiaire (en cours ou terminé), ancien salarié, salarié actuel. */
  // Personne sans fiche repérée dans l'encadré « chez la mauvaise personne » : fiche créée (ou retrouvée) et ses documents rangés
  app.post('/api/documents/creer-fiche-et-ranger', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const ids = (Array.isArray(b.document_ids) ? b.document_ids : []).map(Number).filter(Boolean).slice(0, 2000);
    if (!ids.length) throw bad('Aucun document');
    const first = capFirst(String(b.first_name || '').trim().slice(0, 60)), last = String(b.last_name || '').trim().slice(0, 60).toUpperCase();
    let e = q.all('SELECT * FROM employees WHERE company_id = ?', req.user.company_id).find((x) => norm(`${x.first_name} ${x.last_name}`) === norm(`${first} ${last}`));
    if (!e) {
      // Date d'entrée inconnue : le plus ancien bulletin rangé, sinon aujourd'hui (à vérifier sur la fiche)
      const per = q.all(`SELECT MIN(period) AS p FROM documents WHERE company_id = ? AND period IS NOT NULL AND id IN (${ids.map(() => '?').join(',')})`, req.user.company_id, ...ids)[0]?.p;
      const start = /^\d{4}-\d{2}-\d{2}$/.test(b.start_date || '') ? b.start_date : per ? `${per}-01` : null;
      e = createFiche(req, { first_name: first, last_name: last, statut: b.statut, start_date: start || new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10), end_date: b.end_date });
    }
    let n = 0;
    for (const id of ids) n += q.run('UPDATE documents SET employee_id = ?, place_ok = 1 WHERE id = ? AND company_id = ?', e.id, id, req.user.company_id).changes;
    audit(req, 'document.move_new_fiche', { employee_id: e.id, n });
    res.json({ employee_id: e.id, moved: n });
  });

  app.post('/api/import/fiche', auth, role('admin'), (req, res) => res.status(201).json(createFiche(req, req.body || {})));
  function createFiche(req, b) {
    const first = capFirst(String(b.first_name || '').trim().slice(0, 60)), last = String(b.last_name || '').trim().slice(0, 60).toUpperCase();
    if (!first || !last) throw bad('Prénom et nom obligatoires');
    if (bogus({ first_name: first, last_name: last })) throw bad(`« ${first} ${last} » est un nom de dossier (type de document, site…), pas une personne : rangez plutôt ces fichiers dans les documents de l'entreprise ou sur la fiche du salarié`);
    const STATUTS = { stagiaire: ['STAGE', 1], stagiaire_fini: ['STAGE', 0], ancien: ['CDI', 0], actuel: ['CDI', 1] };
    const st = STATUTS[b.statut]; if (!st) throw bad('Statut inconnu');
    const d = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(String(x || '')) ? String(x) : null);
    const today = new Date(clock().getTime() + 4 * 3600000).toISOString().slice(0, 10);
    let start = d(b.start_date), end = d(b.end_date);
    if (st[1] && !start) throw bad("Date d'entrée (ou de début de stage) obligatoire pour une personne en poste");
    if (!st[1]) { end = end || today; start = start || end; }
    if (start && end && end < start) throw bad('La date de fin est avant la date de début');
    const ct = ['CDI', 'CDD', 'APPRENTISSAGE', 'STAGE'].includes(b.contract_type) ? b.contract_type : st[0];
    const dup = q.get('SELECT id FROM employees WHERE company_id = ? AND lower(first_name) = lower(?) AND lower(last_name) = lower(?)', req.user.company_id, first, last);
    if (dup) throw bad('Une fiche existe déjà à ce nom : choisissez-la dans la liste');
    const r = q.run(`INSERT INTO employees (company_id, first_name, last_name, start_date, end_date, contract_type, job_title, active, exit_date, exit_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, req.user.company_id, first, last, start, ct === 'CDI' ? null : end, ct, String(b.job_title || '').trim().slice(0, 120) || (ct === 'STAGE' ? 'Stagiaire' : null),
    st[1], st[1] ? null : end, st[1] ? null : 'Reprise des archives (import des dossiers)');
    audit(req, 'import.fiche', { employee_id: Number(r.lastInsertRowid), statut: b.statut });
    return { id: Number(r.lastInsertRowid), first_name: first, last_name: last, active: st[1], exit_date: st[1] ? null : end, contract_type: ct };
  }

  app.post('/api/import/fichier', auth, role('admin'), express.raw({ type: () => true, limit: '60mb' }), async (req, res, next) => {
    try {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw bad('Fichier vide');
      const filename = String(req.query.filename || '').normalize('NFC').slice(0, 250) || 'document';
      const relPath = String(req.query.path || '').normalize('NFC').replace(/\\/g, '/').slice(0, 1000);
      const batch = String(req.query.batch || '').slice(0, 40) || new Date().toISOString().slice(0, 16);
      const opts = { employee_id: req.query.employee_id, kind: req.query.kind, depth: req.query.depth, company_folder: typeof req.query.company_folder === 'string' && req.query.company_folder.trim() ? req.query.company_folder.trim().slice(0, 200) : undefined };
      // Archive ZIP : chaque fichier est traité comme s'il était dans un dossier
      if (buf[0] === 0x50 && buf[1] === 0x4b && /\.zip$/i.test(filename)) {
        let zip; try { zip = await JSZip.loadAsync(buf, { decodeFileName: zipName }); } catch { throw bad('Archive ZIP illisible'); }
        const base = relPath.split('/').slice(0, -1).concat(filename.replace(/\.zip$/i, '')).filter(Boolean).join('/');
        const results = [];
        for (const entry of Object.values(zip.files).slice(0, 2000)) {
          if (entry.dir || /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)/i.test(entry.name)) continue;
          const b = await entry.async('nodebuffer');
          const name = entry.name.split('/').pop().normalize('NFC');
          const r = b.length > 20 * 1024 * 1024 ? { stored: false, filename: name, path: `${base}/${entry.name}`, reason: 'Fichier trop volumineux (20 Mo maximum)' } : await processFile(req, b, name, `${base}/${entry.name}`, opts);
          logResult(req, batch, r, b.length); results.push(r);
        }
        return res.json({ zip: true, filename, results });
      }
      if (buf.length > 20 * 1024 * 1024) { const r = { stored: false, filename, path: relPath, reason: 'Fichier trop volumineux (20 Mo maximum)' }; logResult(req, batch, r, buf.length); return res.json(r); }
      const r = await processFile(req, buf, filename, relPath, opts);
      logResult(req, batch, r, buf.length);
      res.status(r.stored ? 201 : 200).json(r);
    } catch (err) { next(err); }
  });
}

/** Nom d'un fichier dans un ZIP : UTF-8 si valide, sinon page de code DOS (CP850, archives Windows). */
const CP850 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0';
function zipName(bytes) {
  const b = Buffer.from(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { /* pas de l'UTF-8 */ }
  let out = '';
  for (const x of b) out += x < 128 ? String.fromCharCode(x) : CP850[x - 128];
  return out;
}

module.exports = { register, splitName, toDate, zipName, periodInName, periodInText };
