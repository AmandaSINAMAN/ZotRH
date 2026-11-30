'use strict';
// Crée une entreprise de démonstration (données fictives) : node scripts/demo.js
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

(async () => {
  const server = createApp(openDb()).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: body && JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const d = await r.json(); if (!r.ok) throw new Error(`${url} : ${d.error}`); return d;
  };
  await call('POST', '/api/signup', { companyName: 'Démo Réunion SARL', siret: '00000000000000', firstName: 'Camille', lastName: 'Admin', email: 'admin@demo.re', password: 'demo-zotrh-2026' });
  await call('PUT', '/api/company', { iban: 'FR7630006000011234567890189', bic: 'AGRIFRPP' });
  await call('PUT', '/api/company', { region: 'Réunion', siret: '00000000000011' });
  const nord = await call('POST', '/api/sites', { name: 'Nord — Sainte-Marie', lat: -20.8957, lng: 55.5492, radius_m: 150, siret: '00000000000011' });
  const ouest = await call('POST', '/api/sites', { name: 'Ouest — Saint-Paul', lat: -21.0096, lng: 55.2707, radius_m: 150, siret: '00000000000029' });
  await call('POST', '/api/sites', { name: 'Sud — Saint-Pierre', lat: -21.3393, lng: 55.4781, radius_m: 150, siret: '00000000000045' });
  const people = [
    ['Léa', 'Hoarau', 'Chargée de recrutement', 'CDI', null, nord.id, 'FR7630006000011234567890189'],
    ['Kévin', 'Payet', 'Commercial', 'APPRENTISSAGE', '2028-08-31', ouest.id, 'FR7630006000011234567890189'],
    ['Inès', 'Grondin', 'Chargée de relation apprenants', 'CDD', '2026-12-31', ouest.id, null],
  ];
  // Règles de l'exemple : heures sup en repos compensateur, pas d'heures sup sans accord, chaque écart validé
  await call('PUT', '/api/company', { overtime_mode: 'rcc', overtime_allowed: false, punch_mode: 'validation', apply_ccn: '1516' });
  const adminEmp = (await call('GET', '/api/employees'))[0];
  await call('PUT', `/api/employees/${adminEmp.id}`, { job_title: 'Responsable RH', start_date: '2023-01-02', cadre: true, phone_pro: '0262 00 00 00', email_pro: 'rh@demo.re', base_salary: '2800', pas_rate: 3.1, matricule: '000100' });
  // Paramètres de paie (fictifs, proches d'un organisme de formation réunionnais)
  await call('PUT', '/api/paie/settings', { address: '1 rue de la Démo, 97438 Sainte-Marie', ape: '8559A', at_rate: 1.25, lodeom_bareme: 'compétitivité',
    mutuelle_euros: 55.54, mutuelle_employer_pct: 50, prev_employer_pct: 0.97, prev_employee_pct: 0.97 });
  // Affichage obligatoire (coordonnées fictives) et un document interne
  await call('PUT', '/api/affichage/info', {
    inspection: { nom: 'Inspection fictive, section 3', adresse: '1 rue de la Démo, 97400 Saint-Denis', telephone: '0262 00 00 02' },
    medecine: { nom: 'Service de santé au travail (démo)', adresse: '2 rue de la Démo, 97490 Sainte-Clotilde', telephone: '0262 00 00 03' },
    horaires: { horaires: 'Du lundi au vendredi, 8 h - 12 h et 13 h - 16 h. Repos hebdomadaire : samedi et dimanche.' },
    conges: { periode: 'Du 1er mai au 31 octobre pour le congé principal', ordre: 'Selon la situation de famille et l\'ancienneté, communiqué un mois avant les départs' },
  });
  {
    const { PDFDocument, StandardFonts } = require('pdf-lib');
    const doc = await PDFDocument.create(); const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage().drawText('Charte informatique (document de démonstration)', { x: 50, y: 780, size: 14, font });
    const r = await fetch(base + '/api/affichage/files?title=Charte%20informatique&ack=1', { method: 'POST', headers: { 'Content-Type': 'application/pdf', Cookie: cookie }, body: Buffer.from(await doc.save()) });
    if (!r.ok) throw new Error('affichage : ' + r.status);
  }
  await call('PUT', '/api/mutuelle/settings', { organisme: 'Mutuelle Démo Océan Indien', contrat: 'CS-2026-001', contact_phone: '0262 00 00 01', contact_email: 'adherents@mutuelle-demo.re',
    transmission_email: 'entreprises@mutuelle-demo.re', garanties: 'Hospitalisation : 100 % des frais réels\nOptique : 150 € tous les 2 ans\nDentaire : 200 % de la base de remboursement\nMédecine douce : 4 séances de 40 € par an',
    formulas: [{ label: 'Salarié seul' }, { label: 'Famille', cost: '+28 € par mois à votre charge' }] });
  const ids = [];
  for (const [i, [first_name, last_name, job_title, contract_type, end_date, site_id, iban]] of people.entries()) {
    const e = await call('POST', '/api/employees', { first_name, last_name, job_title, contract_type, end_date, site_id,
      start_date: '2026-10-05', weekly_hours: 35, leave_balance_days: 12, ...(iban ? { iban } : {}), matricule: `00010${i + 1}`,
      base_salary: ['2092.47', '1150', '1900'][i], pas_rate: [0, null, 1.2][i], mutuelle: i === 1 ? 'a_traiter' : 'adherent',
      manager_id: i === 2 ? ids[0] : adminEmp.id, phone_pro: `0692 00 00 0${i + 1}`, contact_visibility: i === 1 ? 'app' : 'all' });
    ids.push(e.id);
    await call('POST', `/api/employees/${e.id}/account`, { email: `${first_name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')}@demo.re`, password: 'demo-zotrh-2026' });
  }
  // Planning publié : semaine dernière et semaine en cours, du lundi au vendredi, 8 h – 16 h
  const local = new Date(Date.now() + 4 * 3600000);
  const monday = new Date(local); monday.setUTCDate(local.getUTCDate() - ((local.getUTCDay() + 6) % 7) - 7);
  for (let d = 0; d < 12; d++) {
    const day = new Date(monday); day.setUTCDate(monday.getUTCDate() + d);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    const date = day.toISOString().slice(0, 10);
    for (const id of ids) await call('POST', '/api/shifts', { employee_id: id, date, start_time: '08:00', end_time: '16:00', break_minutes: 60 });
  }
  for (const w of [0, 7]) {
    const d = new Date(monday); d.setUTCDate(monday.getUTCDate() + w);
    await call('POST', '/api/shifts/publish', { week: d.toISOString().slice(0, 10) });
  }
  // Rendez-vous hors site du commercial (lieu fictif), visible et badgeable sur place
  const today = new Date(Date.now() + 4 * 3600000).toISOString().slice(0, 10);
  await call('POST', '/api/shifts', { employee_id: ids[1], date: today, start_time: '17:00', end_time: '20:00', break_minutes: 0,
    label: "Salon de l'apprentissage", address: 'Parc des expositions, Saint-Denis', lat: -20.8823, lng: 55.4504 });
  await call('POST', '/api/shifts/publish', { week: today });
  await call('PUT', '/api/company', { qr_mode: 'optional' });
  // Suivi RH (fictif)
  const depts = [['Recrutement', 'hors_pedagogie'], ['Commercial', 'hors_pedagogie'], ['Pédagogie', 'pedagogie']];
  for (const [i, id] of ids.entries()) await call('PUT', `/api/suivi/${id}`, { department: depts[i][0], pole: depts[i][1], image_rights: i === 1 ? 'refus' : 'ok', benefits: i === 1 ? 'Carte essence 100 €/mois' : '' });
  await call('PUT', `/api/suivi/${adminEmp.id}`, { department: 'Direction', pole: 'hors_pedagogie', image_rights: 'ok', medical_visit_date: '2026-03-12' });
  const rec = (id, r) => call('POST', `/api/suivi/${id}/records`, r);
  await rec(ids[0], { kind: 'equipment', title: 'Ordinateur portable n°12', status: 'remis', date: '2026-10-05' });
  await rec(ids[0], { kind: 'equipment', title: 'Téléphone professionnel', status: 'remis', date: '2026-10-05' });
  await rec(ids[0], { kind: 'training', category: 'sst', title: 'SST initial', date: '2026-08-20', details: 'Organisme fictif' });
  await rec(ids[0], { kind: 'training', category: 'handicap', title: 'Accueil des personnes en situation de handicap', date: '2026-11-04' });
  await rec(ids[0], { kind: 'interview', category: 'professionnel', title: 'Entretien', date: '2026-11-20', details: 'Souhaite se former au sourcing sur les réseaux sociaux.' });
  await rec(ids[0], { kind: 'checklist', category: 'reglement', title: 'Règlement intérieur remis', status: 'ok', date: '2026-10-05' });
  await rec(ids[2], { kind: 'training', category: 'qualiopi', title: 'Sensibilisation Qualiopi', date: '2026-10-15' });
  await rec(ids[1], { kind: 'equipment', title: 'Ordinateur portable n°7', status: 'remis', date: '2026-10-05' });
  for (const [i, id] of ids.entries()) for (const t of ['Messagerie / Google', 'CRM', 'Drive partagé']) await rec(id, { kind: 'access', title: t, status: i === 2 && t === 'CRM' ? 'non_attribue' : 'ouvert' });
  // Deuxième société du groupe (autre SIREN), gérée par la même RH, et un compte gérant
  const fr = await call('POST', '/api/companies', { name: 'Démo France SAS', siret: '00000000100012', region: 'France' });
  await call('PUT', '/api/group', { name: 'Groupe Démo' });
  await call('POST', '/api/session/company', { company_id: fr.id });
  await call('POST', '/api/sites', { name: 'Lyon', lat: 45.764, lng: 4.8357, radius_m: 150, siret: '00000000100012' });
  for (const [f, l, j] of [['Paul', 'Martin', 'Formateur'], ['Julie', 'Bernard', 'Assistante administrative']]) {
    await call('POST', '/api/employees', { first_name: f, last_name: l, job_title: j, start_date: '2025-09-01', department: j === 'Formateur' ? 'Pédagogie' : 'Gestion', base_salary: '2300' });
  }
  await call('POST', '/api/group/access', { email: 'gerant@demo.re', password: 'demo-zotrh-2026', role: 'gerant' });
  console.log('Démo prête. Admin : admin@demo.re / demo-zotrh-2026 — salariés : lea@demo.re, kevin@demo.re, ines@demo.re (même mot de passe)');
  server.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
