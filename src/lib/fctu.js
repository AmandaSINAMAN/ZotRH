'use strict';
// Signalement « fin du contrat de travail unique » (FCTU) en DSN : c'est lui qui produit l'attestation
// employeur destinée à France Travail. Fichier construit à partir de la DSN de référence (partie stable :
// émetteur, établissement, identité du salarié, contrat) et des bulletins des 12 derniers mois.
// Les codes (nature, motif de rupture, préavis) suivent le cahier technique DSN ; le fichier doit être
// contrôlé avec DSN-VAL puis déposé en test sur net-entreprises avant tout dépôt réel.

const { findPerson, personFromIdentity, NORM } = require('./dsngen');

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const amt = (x) => r2(x).toFixed(2);
const ddmmyyyy = (iso) => `${iso.slice(8, 10)}${iso.slice(5, 7)}${iso.slice(0, 4)}`;
const clean = (v) => String(v ?? '').replace(/['\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
const line = (code, value) => `${code},'${clean(value)}'`;
const lastDay = (period) => { const [y, m] = period.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

/** Motif de rupture (rubrique S21.G00.62.002) proposé pour chaque motif de sortie ZotRH : modifiable avant génération. */
const MOTIF_CODES = {
  fin_cdd: '031', rupture_cdd_salarie: '032', refus_cdi: '031', cdi_suite: '031', fin_apprentissage: '031',
  essai_employeur: '034', essai_salarie: '035', demission: '059', rupture_conventionnelle: '043',
  licenciement_personnel: '020', licenciement_economique: '014', licenciement_inaptitude: '015', faute_grave: '017',
  retraite: '038', autre: '099',
};
const NOTICE_TYPES = { '01': 'Préavis effectué et payé', '02': 'Préavis non effectué et payé', '03': 'Préavis non effectué et non payé', '90': 'Pas de préavis' };

/**
 * @param p.months  [{ period, brut, hours }] du plus ancien au plus récent (12 derniers mois au plus)
 * @param p.exit    { exit_date, motif_code, notification_date, last_worked, notice_type, notice_start, notice_end, portability }
 */
function buildFctu({ ref, company, employee: e, identity, months, exit, test = true, number, today, contact = {} }) {
  const errors = [], warnings = [];
  const out = [];
  const add = (k, v) => { if (v !== null && v !== undefined && v !== '') out.push(line(k, v)); };
  // Envoi
  add('S10.G00.00.001', 'ZotRH'); add('S10.G00.00.002', 'ZotRH'); add('S10.G00.00.003', '1.0'); add('S10.G00.00.004', '0');
  add('S10.G00.00.005', test ? '01' : '02'); add('S10.G00.00.006', NORM); add('S10.G00.00.007', '01'); add('S10.G00.00.008', '01');
  const siren = ref.siren || (company.siret || '').slice(0, 9);
  const s06 = (k) => (ref.header.s21_06.find(([x]) => x === k) || [])[1];
  add('S10.G00.01.001', siren); add('S10.G00.01.002', s06('S21.G00.06.002') || (company.siret || '').slice(9)); add('S10.G00.01.003', company.name.toUpperCase());
  add('S10.G00.01.004', s06('S21.G00.06.004')); add('S10.G00.01.005', s06('S21.G00.06.005')); add('S10.G00.01.006', s06('S21.G00.06.006'));
  add('S10.G00.02.001', '01'); add('S10.G00.02.002', contact.name); add('S10.G00.02.004', contact.email); add('S10.G00.02.005', contact.phone);
  // Déclaration : nature 07 = signalement fin du contrat de travail unique
  add('S20.G00.05.001', '07'); add('S20.G00.05.002', '01'); add('S20.G00.05.003', '11'); add('S20.G00.05.004', number);
  add('S20.G00.05.005', `01${exit.exit_date.slice(5, 7)}${exit.exit_date.slice(0, 4)}`); add('S20.G00.05.007', ddmmyyyy(today)); add('S20.G00.05.008', '01'); add('S20.G00.05.009', '0'); add('S20.G00.05.010', '01');
  for (const [k, v] of ref.header.s20_07) add(k, v);
  for (const [k, v] of ref.header.s21_06) add(k, v);
  for (const [k, v] of ref.header.s21_11) add(k, k === 'S21.G00.11.022' ? (company.idcc || v) : v);

  // Individu et contrat
  let p = findPerson(ref, e);
  if (!p && identity) { p = personFromIdentity(ref, e, identity); warnings.push('Identité saisie dans ZotRH ; contrat repris du modèle de la DSN de référence : à vérifier.'); }
  if (!p) { errors.push('Identité DSN du salarié absente (NIR, naissance, adresse) : complétez « Identité pour la DSN » dans sa fiche.'); return { text: '', errors, warnings }; }
  if (!p.has_nir) warnings.push('NIR non renseigné');
  for (const [k, v] of p.s30) add(k, v);
  const c = { ...p.s40 };
  c['001'] = ddmmyyyy(e.start_date);
  c['007'] = e.contract_type === 'CDI' ? '01' : '02';
  if (e.contract_type !== 'CDI' && e.end_date) c['010'] = ddmmyyyy(e.end_date); else delete c['010'];
  if (company.idcc) c['017'] = company.idcc;
  for (const k of Object.keys(c).sort()) add(`S21.G00.40.${k}`, c[k]);

  // Rémunérations des 12 derniers mois (attestation employeur)
  if (months.length < 12 && months.length < Math.max(1, monthsSince(e.start_date, exit.exit_date))) warnings.push(`Seulement ${months.length} mois de bulletins dans ZotRH : complétez les salaires manquants sur net-entreprises ou avec votre ancien logiciel.`);
  for (const m of months) {
    const from = m.period === e.start_date.slice(0, 7) && e.start_date > `${m.period}-01` ? e.start_date : `${m.period}-01`;
    const to = m.period === exit.exit_date.slice(0, 7) ? exit.exit_date : lastDay(m.period);
    add('S21.G00.51.001', ddmmyyyy(from)); add('S21.G00.51.002', ddmmyyyy(to)); add('S21.G00.51.010', '00001'); add('S21.G00.51.011', '001'); add('S21.G00.51.013', amt(m.brut));
    if (m.hours) { add('S21.G00.53.001', '01'); add('S21.G00.53.002', amt(m.hours)); add('S21.G00.53.003', '10'); }
  }

  // Fin du contrat
  if (!/^\d{3}$/.test(exit.motif_code || '')) errors.push('Code du motif de rupture manquant (3 chiffres)');
  add('S21.G00.62.001', ddmmyyyy(exit.exit_date)); add('S21.G00.62.002', exit.motif_code);
  if (exit.notification_date) add('S21.G00.62.003', ddmmyyyy(exit.notification_date));
  add('S21.G00.62.006', ddmmyyyy(exit.last_worked || exit.exit_date));
  add('S21.G00.62.008', '02'); // pas de transaction en cours
  add('S21.G00.62.009', exit.portability === false ? '02' : '01'); // portabilité santé et prévoyance
  if (exit.notice_type && exit.notice_type !== '90') {
    add('S21.G00.63.001', exit.notice_type);
    if (exit.notice_start) add('S21.G00.63.002', ddmmyyyy(exit.notice_start));
    if (exit.notice_end) add('S21.G00.63.003', ddmmyyyy(exit.notice_end));
  }
  warnings.push('Signalement de fin de contrat : contrôlez le fichier avec DSN-VAL, puis déposez-le en test avant le dépôt réel.');
  const total = out.length + 2;
  out.push(line('S90.G00.90.001', String(total)), line('S90.G00.90.002', '1'));
  return { text: `﻿${out.join('\r\n')}\r\n`, errors, warnings, lines: total };
}

function monthsSince(a, b) {
  const [y1, m1] = a.split('-').map(Number), [y2, m2] = b.split('-').map(Number);
  return (y2 - y1) * 12 + m2 - m1 + 1;
}

module.exports = { buildFctu, MOTIF_CODES, NOTICE_TYPES };
