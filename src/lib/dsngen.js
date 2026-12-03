'use strict';
// Génération de la DSN mensuelle (norme NEODeS) à partir des bulletins ZotRH.
//
// Principe : la DSN contient une partie stable (émetteur, établissement, organismes, adhésions
// prévoyance/mutuelle, identité de chaque salarié avec son NIR, affiliations) et une partie variable
// (rémunérations, bases, cotisations, prélèvement à la source). La partie stable est reprise de la
// dernière DSN déposée (« DSN de référence », conservée chiffrée) ; la partie variable vient des
// bulletins calculés par ZotRH. Tant que l'entreprise est en paie à blanc, la DSN produite est
// comparée à celle du logiciel actuel pour le même mois, et doit être contrôlée avec DSN-VAL puis
// déposée en mode test sur net-entreprises avant tout dépôt réel.

const NORM = 'P26V01';
const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const amt = (x) => r2(x).toFixed(2);
const ddmmyyyy = (iso) => `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(0, 4)}`;
const isoOf = (d) => (/^\d{8}$/.test(d || '') ? `${d.slice(4)}-${d.slice(2, 4)}-${d.slice(0, 2)}` : null);
const lastDay = (period) => { const [y, m] = period.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
// Caractères admis : on retire les apostrophes (délimiteur) et les retours à la ligne
const clean = (v) => String(v ?? '').replace(/['\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
const line = (code, value) => `${code},'${clean(value)}'`;
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

function parseLines(text) {
  return String(text).replace(/^﻿/, '').split(/\r?\n/).map((l) => /^(S\d{2}\.G\d{2}\.\d{2}\.\d{3}),'(.*)'\s*$/.exec(l.trim())).filter(Boolean).map((m) => [m[1], m[2]]);
}

/** Partie stable d'une DSN déposée : en-têtes, organismes, adhésions et identité de chaque salarié. */
function extractReference(text) {
  const lines = parseLines(text);
  if (!lines.length || lines[0][0] !== 'S10.G00.00.001') throw new Error("Ce fichier n'est pas une DSN");
  const header = { s10_01: [], s10_02: [], s20_07: [], s21_06: [], s21_11: [], s21_15: [], orgs: [] };
  const people = [];
  let person = null, org = null;
  for (const [k, v] of lines) {
    const blk = k.slice(0, 10);
    if (k === 'S21.G00.30.001') { person = { s30: [], s40: {}, s70: [], s71: [] }; people.push(person); }
    if (blk === 'S90.G00.90') person = null;
    if (!person) {
      if (blk === 'S10.G00.01') header.s10_01.push([k, v]);
      else if (blk === 'S10.G00.02') header.s10_02.push([k, v]);
      else if (blk === 'S20.G00.07') header.s20_07.push([k, v]);
      else if (blk === 'S21.G00.06') header.s21_06.push([k, v]);
      else if (blk === 'S21.G00.11') header.s21_11.push([k, v]);
      else if (blk === 'S21.G00.15') header.s21_15.push([k, v]);
      else if (blk === 'S21.G00.20') {
        if (k.endsWith('.001')) { org = { id: v, fields: {} }; header.orgs.push(org); }
        org.fields[k.slice(-3)] = v;
      }
      continue;
    }
    if (blk === 'S21.G00.30') person.s30.push([k, v]);
    else if (blk === 'S21.G00.40' && !person.s40_done) person.s40[k.slice(-3)] = v;
    else if (blk === 'S21.G00.70') person.s70.push([k, v]);
    else if (blk === 'S21.G00.71') person.s71.push([k, v]);
    else if (blk === 'S21.G00.50') person.s40_done = true;
  }
  for (const p of people) {
    const f = Object.fromEntries(p.s30.map(([k, v]) => [k.slice(-3), v]));
    p.matricule = f['019'] || null; p.last_name = f['002'] || f['003'] || ''; p.first_name = f['004'] || '';
    p.has_nir = /^\d{13}$/.test(f['001'] || '');
    delete p.s40_done;
  }
  const siren = (header.s21_06.find(([k]) => k === 'S21.G00.06.001') || [])[1];
  const nic = (header.s21_11.find(([k]) => k === 'S21.G00.11.001') || [])[1];
  const month = isoOf((lines.find(([k]) => k === 'S20.G00.05.005') || [])[1])?.slice(0, 7) || null;
  return { header, people, siren, nic, month, imported_from: (lines.find(([k]) => k === 'S10.G00.00.001') || [])[1] };
}

/**
 * Contrôle d'un NIR (13 chiffres + clé de 2 chiffres) ; Corse : 2A → 19, 2B → 18 pour le calcul de la clé.
 * @returns {string|null} les 13 caractères du NIR si valide
 */
function checkNir(input) {
  const s = String(input || '').toUpperCase().replace(/\s/g, '');
  const m = /^([12378])(\d{2})(\d{2})(\d{2}|2A|2B)(\d{3})(\d{3})(\d{2})?$/.exec(s);
  if (!m) return null;
  const nir = s.slice(0, 13);
  if (m[7]) {
    const num = BigInt(nir.replace('2A', '19').replace('2B', '18'));
    if (97n - (num % 97n) !== BigInt(m[7])) return null;
  }
  return nir;
}

/** Identité saisie dans ZotRH → lignes S21.G00.30, contrat et affiliations repris d'un salarié modèle de la référence. */
function personFromIdentity(ref, e, id) {
  const appr = e.contract_type === 'APPRENTISSAGE', stage = e.contract_type === 'STAGE';
  const model = ref.people.find((p) => (stage ? p.s40['007'] === '29' : appr ? ['64', '65'].includes(p.s40['008']) : p.s40['007'] !== '29' && !['64', '65'].includes(p.s40['008'])))
    || ref.people.find((p) => p.s40['007'] !== '29') || ref.people[0];
  const iso = (d) => (d ? `${d.slice(8, 10)}${d.slice(5, 7)}${d.slice(0, 4)}` : null);
  const s30 = [
    ['S21.G00.30.001', id.nir], ['S21.G00.30.002', (id.birth_name || e.last_name).toUpperCase()],
    ...(id.usage_name ? [['S21.G00.30.003', id.usage_name.toUpperCase()]] : []),
    ['S21.G00.30.004', id.first_names || e.first_name], ['S21.G00.30.005', id.sex === 'M' ? '01' : '02'], ['S21.G00.30.006', iso(id.birth_date)],
    ['S21.G00.30.007', (id.birth_place || '').toUpperCase()], ['S21.G00.30.008', (id.address || '').toUpperCase()], ['S21.G00.30.009', id.postcode], ['S21.G00.30.010', (id.city || '').toUpperCase()],
    ...(id.country && id.country !== 'FR' ? [['S21.G00.30.011', id.country]] : []),
    ['S21.G00.30.014', id.birth_department || '99'], ['S21.G00.30.015', id.birth_country || 'FR'],
    ...(e.matricule ? [['S21.G00.30.019', e.matricule]] : []),
  ].filter(([, v]) => v !== null && v !== undefined && v !== '');
  return { s30, s40: { ...(model?.s40 || {}) }, s70: [...(model?.s70 || [])], s71: [...(model?.s71 || [])], matricule: e.matricule, last_name: e.last_name, first_name: e.first_name, has_nir: true, from_zotrh: true,
    model: model ? `${model.first_name} ${model.last_name}` : null };
}

/** Rapproche un salarié ZotRH de son identité dans la DSN de référence (matricule, puis nom et prénom). */
function findPerson(ref, e) {
  if (e.matricule) { const p = ref.people.find((x) => x.matricule && x.matricule === e.matricule); if (p) return p; }
  const a = norm(`${e.first_name} ${String(e.last_name).toUpperCase()}`);
  return ref.people.find((x) => norm(`${x.first_name} ${String(x.last_name).toUpperCase()}`) === a) || null;
}

/** Ancienneté en mois révolus à la fin de la période. */
const monthsBetween = (startIso, endIso) => {
  const [y1, m1, d1] = startIso.split('-').map(Number), [y2, m2, d2] = endIso.split('-').map(Number);
  return Math.max(0, (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0));
};

/**
 * @param {object} p
 * @param {object} p.ref DSN de référence (extractReference)
 * @param {object} p.company société ZotRH
 * @param {string} p.period 'YYYY-MM'
 * @param {Array} p.items [{ employee, slip, siret }]
 * @param {boolean} p.test fichier d'essai (true) ou réel
 * @param {string} p.contact { name, email, phone }
 * @param {string} p.number numéro d'ordre de la déclaration
 * @param {string} p.today date de constitution (ISO)
 * @param {string} p.version version de ZotRH
 */
function buildDsn({ ref, company, period, items, test = true, contact = {}, number, today, version = '1.0' }) {
  const errors = [], warnings = [];
  const out = [];
  const add = (k, v) => { if (v !== null && v !== undefined && v !== '') out.push(line(k, v)); };
  const start = `${period}-01`, end = lastDay(period);
  const D1 = ddmmyyyy(start), D2 = ddmmyyyy(end);
  const URSSAF = (ref.header.orgs.find((o) => /^\d{14}$/.test(o.id) && o.fields['005'] && ref.header.orgs.indexOf(o) === 0) || ref.header.orgs.find((o) => /^\d{14}$/.test(o.id)) || {}).id;
  if (!URSSAF) errors.push('Organisme URSSAF introuvable dans la DSN de référence');

  // ---------- Envoi et émetteur : l'entreprise déclare elle-même avec ZotRH ----------
  add('S10.G00.00.001', 'ZotRH'); add('S10.G00.00.002', 'ZotRH'); add('S10.G00.00.003', version); add('S10.G00.00.004', '0');
  add('S10.G00.00.005', test ? '01' : '02'); add('S10.G00.00.006', NORM); add('S10.G00.00.007', '01'); add('S10.G00.00.008', '01');
  const siren = ref.siren || (company.siret || '').slice(0, 9);
  const nicSiege = (ref.header.s21_06.find(([k]) => k === 'S21.G00.06.002') || [])[1] || (company.siret || '').slice(9);
  add('S10.G00.01.001', siren); add('S10.G00.01.002', nicSiege); add('S10.G00.01.003', company.name.toUpperCase());
  const addr = (ref.header.s21_06.find(([k]) => k === 'S21.G00.06.004') || [])[1];
  const cp = (ref.header.s21_06.find(([k]) => k === 'S21.G00.06.005') || [])[1];
  const city = (ref.header.s21_06.find(([k]) => k === 'S21.G00.06.006') || [])[1];
  add('S10.G00.01.004', addr); add('S10.G00.01.005', cp); add('S10.G00.01.006', city);
  add('S10.G00.02.001', '01'); add('S10.G00.02.002', contact.name); add('S10.G00.02.004', contact.email); add('S10.G00.02.005', contact.phone);
  if (!contact.email) warnings.push("Adresse e-mail du contact émetteur manquante");

  // ---------- Déclaration ----------
  add('S20.G00.05.001', '01'); add('S20.G00.05.002', '01'); add('S20.G00.05.003', '11'); add('S20.G00.05.004', number);
  add('S20.G00.05.005', D1); add('S20.G00.05.007', ddmmyyyy(today)); add('S20.G00.05.008', '01'); add('S20.G00.05.009', '0'); add('S20.G00.05.010', '01');
  for (const [k, v] of ref.header.s20_07) add(k, v);

  // ---------- Entreprise et établissement ----------
  for (const [k, v] of ref.header.s21_06) add(k, v);
  for (const [k, v] of ref.header.s21_11) add(k, k === 'S21.G00.11.022' ? (company.idcc || v) : v);
  for (const [k, v] of ref.header.s21_15) add(k, v);

  // ---------- Individus ----------
  const indiv = [];
  const agg = { plaf_sal: 0, deplaf_sal: 0, app_exempt: 0, csg: 0, fnal: 0, dialogue: 0, reduction: 0, complement: 0, chomage: 0, ags: 0, formation: 0, stage: 0,
    urssaf: 0, retraite: 0, mutuelle: 0, prevoyance: 0, pas: 0, people: 0, vm: {} };
  let warnedVm = false;
  let warnedArret = false;
  for (const { employee: e, slip, siret, identity, arrets } of items) {
    const who = `${e.first_name} ${e.last_name}`;
    let p = findPerson(ref, e);
    if (!p && identity) {
      p = personFromIdentity(ref, e, identity);
      warnings.push(`${who} : identité saisie dans ZotRH ; contrat DSN (statut, régimes, prévoyance, mutuelle, retraite) repris du modèle ${p.model || '?'} : à vérifier.`);
    }
    if (!p) { errors.push(`${who} : identité DSN absente (NIR, naissance, adresse). Nouvel embauché : complétez son identité DSN dans sa fiche.`); continue; }
    if (!p.has_nir) warnings.push(`${who} : NIR non renseigné (identifiant temporaire)`);
    const d = slip.dsn || {};
    const brut = r2(slip.brut);
    const L = [];
    const a = (k, v) => { if (v !== null && v !== undefined && v !== '') L.push(line(k, v)); };
    for (const [k, v] of p.s30) a(k, v);
    // Contrat : repris de la référence, mis à jour avec ZotRH
    const c = { ...p.s40 };
    c['001'] = ddmmyyyy(e.start_date);
    if (e.job_title) c['006'] = e.job_title;
    c['007'] = e.contract_type === 'CDI' ? '01' : e.contract_type === 'STAGE' ? '29' : '02';
    if (e.contract_type === 'APPRENTISSAGE') c['008'] = ['64', '65'].includes(c['008']) ? c['008'] : '64'; else if (c['008'] === '64' || c['008'] === '65') c['008'] = '99';
    if (e.end_date && e.contract_type !== 'CDI') c['010'] = ddmmyyyy(e.end_date); else delete c['010'];
    c['012'] = (Number(e.weekly_hours || 35) * 52 / 12).toFixed(2); c['013'] = '151.67';
    if (company.idcc) c['017'] = company.idcc;
    if (siret) c['019'] = siret;
    if (e.classification) c['041'] = e.classification;
    if (d.at_rate != null) c['043'] = amt(d.at_rate);
    for (const k of Object.keys(c).sort()) a(`S21.G00.40.${k}`, c[k]);
    // Arrêts de travail commencés ou terminés (reprise) dans le mois : bloc « Arrêt de travail »
    for (const x of arrets || []) {
      a('S21.G00.60.001', x.motif); a('S21.G00.60.002', ddmmyyyy(x.last_worked)); a('S21.G00.60.003', ddmmyyyy(x.end));
      a('S21.G00.60.004', x.subrogation ? '01' : '02');
      if (x.subrogation) { a('S21.G00.60.005', ddmmyyyy(x.start)); a('S21.G00.60.006', ddmmyyyy(x.end)); }
      if (x.reprise) { a('S21.G00.60.010', ddmmyyyy(x.reprise)); a('S21.G00.60.011', '01'); }
      if (x.accident_date) a('S21.G00.60.012', ddmmyyyy(x.accident_date));
      if (!warnedArret) { warnings.push('Bloc « arrêt de travail » ajouté : contrôlez la DSN avec DSN-VAL avant le dépôt.'); warnedArret = true; }
    }
    for (const [k, v] of p.s70) a(k, v);
    for (const [k, v] of p.s71) a(k, v);
    // Versement
    const t = slip.totals;
    a('S21.G00.50.001', D2); a('S21.G00.50.002', amt(t.net_taxable)); a('S21.G00.50.003', String(indiv.length + 1)); a('S21.G00.50.004', amt(t.net_paid));
    a('S21.G00.50.006', amt(t.pas_rate || 0)); a('S21.G00.50.007', t.pas_neutral ? '17' : '13'); a('S21.G00.50.009', amt(t.pas));
    const nonTax = r2(t.net_taxable - t.pas_base);
    if (nonTax > 0) a('S21.G00.50.011', amt(nonTax));
    a('S21.G00.50.013', amt(t.pas_base));
    // Rémunérations
    const rem = (type, v, act) => {
      a('S21.G00.51.001', D1); a('S21.G00.51.002', D2); a('S21.G00.51.010', '00001'); a('S21.G00.51.011', type); a('S21.G00.51.013', amt(v));
      for (const [qty, unit] of act || []) { a('S21.G00.53.001', '01'); a('S21.G00.53.002', amt(qty)); a('S21.G00.53.003', unit); }
    };
    const days = d.days ?? Number(end.slice(8));
    rem('001', brut, [[Math.max(0, days), '40']]);
    rem('002', brut, [[d.hours ?? 151.67, '10']].concat(d.absence_hours ? [[d.absence_hours, '10']] : []));
    rem('003', r2(brut + (d.base_salary - d.base_after_absence || 0)));
    rem('010', d.base_salary); rem('028', d.base_after_absence); rem('029', d.base_salary);
    if (d.prev_employer) { a('S21.G00.54.001', '93'); a('S21.G00.54.002', amt(d.prev_employer)); a('S21.G00.54.003', D1); a('S21.G00.54.004', D2); }
    if (d.mutuelle_employer) { a('S21.G00.54.001', '92'); a('S21.G00.54.002', amt(d.mutuelle_employer)); a('S21.G00.54.003', D1); a('S21.G00.54.004', D2); }
    a('S21.G00.58.003', '03'); a('S21.G00.58.004', amt(t.net_social));
    // Bases et cotisations
    const base = (type, v, contract) => { a('S21.G00.78.001', type); a('S21.G00.78.002', D1); a('S21.G00.78.003', D2); a('S21.G00.78.004', amt(v)); if (contract) a('S21.G00.78.005', contract); a('S21.G00.78.006', '00001'); };
    const cot = (code, b, m, rate, org = URSSAF) => { a('S21.G00.81.001', code); if (org) a('S21.G00.81.002', org); if (b != null) a('S21.G00.81.003', amt(b)); if (m != null) a('S21.G00.81.004', amt(m)); if (rate != null) a('S21.G00.81.007', amt(rate)); };
    const comp = (type, v) => { a('S21.G00.79.001', type); a('S21.G00.79.004', amt(v)); };
    if (d.stage) {
      // Stagiaire : cotisations sur la seule part de gratification au-delà de la franchise (code 022)
      const x = d.excess || 0;
      base('02', x); if (x) { cot('049', x, x * 0.001, 0.10); cot('076', x, x * 0.1545, 15.45); }
      base('03', x); cot('022', d.franchise, d.franchise, null);
      if (x) {
        if (d.at_rate != null) cot('045', x, x * d.at_rate / 100, d.at_rate);
        cot('068', x, x * 0.003, 0.30); cot('074', x, x * 0.0345, 3.45); cot('075', x, x * 0.07, 7.00); cot('076', x, x * 0.0251, 2.51); cot('907', x, x * 0.06, 6.00);
      }
      if (d.csg_base > 0) { base('04', d.csg_base); cot('072', d.csg_base, d.csg_base * 0.092, 9.20); cot('079', d.csg_base, d.csg_base * 0.005, 0.50); }
      if (x) base('10', x);
      a('S21.G00.86.001', '07'); a('S21.G00.86.002', '02'); a('S21.G00.86.003', String(monthsBetween(e.start_date, end))); a('S21.G00.86.005', '00001');
      indiv.push(L);
      agg.people++; agg.plaf_sal += x; agg.deplaf_sal += x; agg.csg += d.csg_base || 0; agg.fnal += x; agg.stage += x; agg.complement += x; agg.pas += t.pas;
      let codeNow = null, org = null;
      for (const lx of L) {
        const m = /^S21\.G00\.81\.(\d{3}),'(.*)'$/.exec(lx);
        if (!m) continue;
        if (m[1] === '001') { codeNow = m[2]; org = null; } else if (m[1] === '002') org = m[2];
        else if (m[1] === '004' && org === URSSAF && !['142', '001', '022'].includes(codeNow)) agg.urssaf += Number(m[2]);
      }
      continue;
    }
    const ex = d.exempt || 0, rest = r2(brut - ex), plaf = d.plafonnee ?? Math.min(brut, slip.parameters.pmss);
    const restPlaf = r2(Math.max(0, plaf - ex));
    // 02 : plafonnée
    base('02', plaf);
    if (ex) cot('001', ex, null, null);
    cot('049', plaf, plaf * 0.001, 0.10);
    if (ex) cot('076', ex, ex * 0.0855, 8.55);
    if (restPlaf > 0) cot('076', restPlaf, restPlaf * 0.1545, 15.45);
    const t1 = Math.min(brut, slip.parameters.pmss), t2 = Math.max(0, brut - slip.parameters.pmss);
    const rcT1 = r2(t1 * 0.0601 + Math.max(0, t1 - ex) * 0.0401);
    cot('131', null, rcT1, null, null);
    cot('142', null, t1 * 0.0601, 6.01);
    // 03 : déplafonnée
    base('03', brut);
    comp('01', d.smic_prorata); comp('91', r2(brut + (d.prev_employer || 0) + (d.mutuelle_employer || 0)));
    if (t2 > 0) cot('131', null, r2(t2 * 0.2429 + brut * 0.0035), null, null);
    if (ex) cot('001', ex, null, null);
    if (d.reduction) { cot('012', rest, -d.reduction_urssaf, null); cot('110', brut, -d.reduction_rc, null, null); }
    if (d.at_rate != null) cot('045', brut, brut * d.at_rate / 100, d.at_rate);
    // Contribution solidarité autonomie : pour un apprenti, calculée sur la part exonérée (pratique constatée)
    cot('068', brut, (d.apprentice ? ex : brut) * 0.003, 0.30);
    cot('074', brut, brut * (d.af_rate || 3.45) / 100, d.af_rate || 3.45);
    // Versement mobilité (11 salariés ou plus, établissement situé dans une intercommunalité qui l'a instauré)
    if (d.vm > 0) {
      cot('081', brut, d.vm, d.vm_rate);
      const k = d.vm_insee || '';
      agg.vm[k] = agg.vm[k] || { base: 0, rate: d.vm_rate }; agg.vm[k].base += brut;
      if (!warnedVm) { warnings.push('Versement mobilité déclaré (cotisation 081 et bordereau CTP 900 par commune) : contrôlez la DSN avec DSN-VAL avant le dépôt.'); warnedVm = true; }
    }
    cot('075', brut, brut * 0.07, 7.00);
    if (ex) cot('076', ex, ex * 0.0211, 2.11);
    if (rest > 0) cot('076', rest, rest * 0.0251, 2.51);
    cot('100', brut, brut * 0.00016, null);
    if (!d.apprentice) cot('128', brut, brut * 0.01, 1.00);
    if ((d.maladie_rate || 7) > 7) cot('907', brut, brut * 0.06, 6.00);
    // 04 : CSG/CRDS
    if (d.csg_base > 0) { base('04', d.csg_base); cot('072', d.csg_base, d.csg_base * 0.092, 9.20); cot('079', d.csg_base, d.csg_base * 0.005, 0.50); }
    // 07 : assurance chômage
    base('07', brut); cot('040', brut, brut * 0.04, 4.00); cot('048', brut, brut * 0.0025, 0.25);
    base('10', brut);
    // 31 : prévoyance et mutuelle, par contrat (références de la DSN de référence)
    const contracts = p.s70.filter(([k]) => k === 'S21.G00.70.012').map(([, v]) => v);
    const prevTotal = r2((d.prev_employer || 0) + (d.prev_employee || 0)), mutTotal = r2((d.mutuelle_employer || 0) + (d.mutuelle_employee || 0));
    const amounts = [prevTotal, mutTotal];
    contracts.forEach((ref70, i) => {
      if (!amounts[i]) return;
      base('31', 0, ref70); comp(i === 0 ? '11' : '18', i === 0 ? brut : slip.parameters.pmss); cot('059', null, amounts[i], null, null);
    });
    a('S21.G00.86.001', '07'); a('S21.G00.86.002', '02'); a('S21.G00.86.003', String(monthsBetween(e.start_date, end))); a('S21.G00.86.005', '00001');
    indiv.push(L);
    // Totaux pour les organismes et le bordereau URSSAF
    agg.people++;
    agg.plaf_sal += d.apprentice ? r2(plaf - ex) : plaf; agg.deplaf_sal += d.apprentice ? rest : brut; agg.app_exempt += ex;
    agg.csg += d.csg_base || 0; agg.fnal += plaf; agg.dialogue += brut; agg.reduction += d.reduction_urssaf || 0;
    if ((d.maladie_rate || 7) > 7) agg.complement += brut;
    agg.chomage += rest; agg.ags += brut; if (!d.apprentice) agg.formation += brut;
    agg.retraite += rcT1 + (t2 > 0 ? r2(t2 * 0.2429 + brut * 0.0035) : 0) - (d.reduction_rc || 0);
    agg.mutuelle += mutTotal; agg.prevoyance += prevTotal; agg.pas += t.pas;
    // Cotisations URSSAF de l'individu (hors retraite complémentaire)
    const urssafCodes = L.map((l) => /^S21\.G00\.81\.(\d{3}),'(.*)'$/.exec(l)).filter(Boolean);
    let codeNow = null, org = null;
    for (const lx of L) {
      const m = /^S21\.G00\.81\.(\d{3}),'(.*)'$/.exec(lx);
      if (!m) continue;
      if (m[1] === '001') { codeNow = m[2]; org = null; } else if (m[1] === '002') org = m[2];
      else if (m[1] === '004' && org === URSSAF && !['142', '001', '022'].includes(codeNow)) agg.urssaf += Number(m[2]);
    }
    void urssafCodes;
  }

  // ---------- Versements aux organismes ----------
  const ta = r2(agg.formation * 0.0068); // taxe d'apprentissage (part principale 0,59 % + solde 0,09 %)
  const urssafDue = r2(agg.urssaf + ta);
  for (const o of ref.header.orgs) {
    let amount = null;
    if (o.id === URSSAF) amount = urssafDue;
    else if (o.id === 'DGFIP') amount = r2(agg.pas);
    else if (o.fields['011'] || ref.header.s21_15.some(([k, v]) => k === 'S21.G00.15.002' && v === o.id)) amount = r2(agg.mutuelle);
    else amount = r2(agg.retraite);
    for (const k of Object.keys(o.fields).sort()) {
      let v = o.fields[k];
      if (k === '005') v = amt(amount);
      if (k === '006') v = D1;
      if (k === '007') v = D2;
      add(`S21.G00.20.${k}`, v);
    }
  }
  // Bordereau et cotisations agrégées URSSAF (bases arrondies à l'euro)
  add('S21.G00.22.001', URSSAF); add('S21.G00.22.003', D1); add('S21.G00.22.004', D2); add('S21.G00.22.005', amt(urssafDue));
  const ctp = (code, q, base, rate, montant) => {
    if (!base && !montant) return;
    add('S21.G00.23.001', code); add('S21.G00.23.002', q); if (rate != null) add('S21.G00.23.003', amt(rate));
    if (base != null) add('S21.G00.23.004', amt(Math.round(base))); if (montant != null) add('S21.G00.23.005', amt(montant));
  };
  const at = company.at_rate;
  ctp('100', '920', agg.deplaf_sal, at, null); ctp('100', '921', agg.plaf_sal, null, null);
  ctp('726', '920', agg.app_exempt, at, null); ctp('726', '921', agg.app_exempt, null, null);
  ctp('260', '920', agg.csg, null, null); ctp('332', '921', agg.fnal, null, null); ctp('027', '920', agg.dialogue, null, null);
  if (agg.reduction) ctp('462', '921', null, null, r2(agg.reduction));
  ctp('635', '920', agg.complement, null, null); ctp('423', '920', agg.app_exempt, null, null);
  for (const [insee, x] of Object.entries(agg.vm)) {
    add('S21.G00.23.001', '900'); add('S21.G00.23.002', '920'); add('S21.G00.23.003', amt(x.rate)); add('S21.G00.23.004', amt(Math.round(x.base)));
    if (insee) add('S21.G00.23.006', insee);
  }
  ctp('430', '920', agg.stage, null, null); ctp('772', '920', agg.chomage, null, null); ctp('937', '920', agg.ags, null, null); ctp('971', '920', agg.formation, null, null);

  for (const L of indiv) out.push(...L);
  const total = out.length + 2;
  out.push(line('S90.G00.90.001', String(total)), line('S90.G00.90.002', '1'));
  if (!items.length) errors.push('Aucun bulletin pour ce mois');
  return {
    text: '﻿' + out.join('\r\n') + '\r\n', errors, warnings, lines: total,
    totals: { people: agg.people, urssaf: urssafDue, retraite: r2(agg.retraite), mutuelle: r2(agg.mutuelle), prevoyance: r2(agg.prevoyance), pas: r2(agg.pas), reduction: r2(agg.reduction) },
  };
}

/** Contrôles de forme (avant DSN-VAL) : syntaxe des lignes, ordre des blocs, compteurs. */
function checkDsn(text) {
  const issues = [];
  const raw = String(text).replace(/^﻿/, '').split(/\r\n/).filter(Boolean);
  raw.forEach((l, i) => { if (!/^S\d{2}\.G\d{2}\.\d{2}\.\d{3},'[^'\r\n]*'$/.test(l)) issues.push(`Ligne ${i + 1} mal formée`); });
  const last = raw[raw.length - 2] || '';
  const declared = Number((/^S90\.G00\.90\.001,'(\d+)'$/.exec(last) || [])[1]);
  if (declared !== raw.length) issues.push(`Nombre de lignes déclaré (${declared}) différent du nombre réel (${raw.length})`);
  for (const k of ['S10.G00.00.001', 'S10.G00.01.001', 'S20.G00.05.005', 'S21.G00.06.001', 'S21.G00.11.001']) if (!raw.some((l) => l.startsWith(k + ','))) issues.push(`Rubrique obligatoire absente : ${k}`);
  return issues;
}

/**
 * Compare deux DSN du même mois (ZotRH / logiciel actuel) : montants par salarié et totaux.
 * @returns {{people: Array, totals: Array}}
 */
function compareDsn(mineText, theirsText) {
  const sum = (text) => {
    const lines = parseLines(text);
    const people = new Map(); const tot = {};
    let cur = null, b78 = null, c81 = null, org81 = null, t51 = null, ctp = null;
    for (const [k, v] of lines) {
      if (k === 'S21.G00.30.001') { cur = { nir: v, vals: {} }; }
      if (k === 'S21.G00.30.019' && cur) { cur.matricule = v; }
      if (k === 'S21.G00.30.002' && cur) cur.name = v;
      if (k === 'S21.G00.30.004' && cur) { cur.first = v; people.set(cur.matricule || `${cur.name} ${v}`, cur); }
      if (k.startsWith('S90')) cur = null;
      if (k === 'S21.G00.20.001') org81 = v;
      if (k === 'S21.G00.20.005') tot[`Versement ${org81}`] = Number(v);
      if (k === 'S21.G00.22.005') tot['Total dû URSSAF'] = Number(v);
      if (k === 'S21.G00.23.001') ctp = v;
      if (k === 'S21.G00.23.002') ctp += `/${v}`;
      if (k === 'S21.G00.23.004') tot[`Base CTP ${ctp}`] = Number(v);
      if (k === 'S21.G00.23.005') tot[`Montant CTP ${ctp}`] = Number(v);
      if (!cur) continue;
      if (k === 'S21.G00.50.002') cur.vals['Net fiscal'] = Number(v);
      if (k === 'S21.G00.50.004') cur.vals['Net versé'] = Number(v);
      if (k === 'S21.G00.50.009') cur.vals['Prélèvement à la source'] = Number(v);
      if (k === 'S21.G00.51.011') t51 = v;
      if (k === 'S21.G00.51.013' && t51 === '001') cur.vals['Brut'] = Number(v);
      if (k === 'S21.G00.78.001') b78 = v;
      if (k === 'S21.G00.78.004') cur.vals[`Base ${b78}`] = (cur.vals[`Base ${b78}`] || 0) + Number(v);
      if (k === 'S21.G00.81.001') c81 = v;
      if (k === 'S21.G00.81.004') cur.vals[`Cotisation ${c81}`] = r2((cur.vals[`Cotisation ${c81}`] || 0) + Number(v));
    }
    return { people, tot };
  };
  const A = sum(mineText), B = sum(theirsText);
  const people = [];
  for (const [key, b] of B.people) {
    const a = A.people.get(key) || [...A.people.values()].find((x) => x.nir === b.nir);
    const diffs = [];
    const keys = new Set([...Object.keys(b.vals), ...Object.keys(a?.vals || {})]);
    for (const k of keys) {
      const x = a?.vals[k] ?? null, y = b.vals[k] ?? null;
      if (x === null || y === null || Math.abs(x - y) > 0.05) diffs.push({ item: k, zotrh: x, actuel: y, ecart: x !== null && y !== null ? r2(x - y) : null });
    }
    people.push({ key, name: `${b.first || ''} ${b.name || ''}`.trim(), found: Boolean(a), diffs });
  }
  const totals = [...new Set([...Object.keys(A.tot), ...Object.keys(B.tot)])].map((k) => ({ item: k, zotrh: A.tot[k] ?? null, actuel: B.tot[k] ?? null, ecart: A.tot[k] != null && B.tot[k] != null ? r2(A.tot[k] - B.tot[k]) : null }));
  return { people, totals };
}

module.exports = { extractReference, buildDsn, checkDsn, compareDsn, findPerson, parseLines, checkNir, personFromIdentity, NORM };
