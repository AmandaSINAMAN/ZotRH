'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const R = require('../src/lib/reunion');
const { isValidIban } = require('../src/lib/iban');
const { distanceMeters, matchSite } = require('../src/lib/geo');
const { weeklySummary } = require('../src/lib/timesheet');
const { buildSalaryTransfer } = require('../src/lib/sepa');

test('jours fériés de La Réunion 2026, dont le 20 décembre', () => {
  const h = R.holidays(2026);
  assert.equal(h['2026-12-20'], "Fèt Kaf — Abolition de l'esclavage");
  assert.equal(h['2026-04-06'], 'Lundi de Pâques'); // Pâques 2026 = 5 avril
  assert.equal(h['2026-05-14'], 'Ascension');
  assert.equal(h['2026-05-25'], 'Lundi de Pentecôte');
  assert.equal(Object.keys(h).length, 12);
});

test('heure locale Réunion = UTC+4', () => {
  assert.equal(R.localDate('2026-11-30T21:00:00Z'), '2026-12-01');
  assert.equal(R.localDate('2026-11-30T19:59:00Z'), '2026-11-30');
});

test('jours ouvrables : vendredi → samedi compté, dimanche et fériés exclus', () => {
  assert.equal(R.workingDaysOuvrables('2026-11-27', '2026-11-27'), 1);
  assert.equal(R.workingDaysOuvrables('2026-11-27', '2026-11-30'), 3); // ven, sam, lun
  assert.equal(R.workingDaysOuvrables('2026-12-14', '2026-12-26'), 11); // 12 j lun-sam, moins le 25/12 (le 20/12 tombe un dimanche)
});

test('période de paie 26 → 25', () => {
  assert.deepEqual(R.payPeriodBounds('2026-12'), { start: '2026-11-26', end: '2026-12-25' });
  assert.deepEqual(R.payPeriodBounds('2027-01'), { start: '2026-12-26', end: '2027-01-25' });
});

test('IBAN : contrôle de clé', () => {
  assert.ok(isValidIban('FR76 3000 6000 0112 3456 7890 189'));
  assert.ok(!isValidIban('FR76 3000 6000 0112 3456 7890 188'));
  assert.ok(!isValidIban('n importe quoi'));
});

test('géolocalisation : distance et zone du site', () => {
  const nord = { id: 1, name: 'Nord', lat: -20.8957, lng: 55.5492, radius_m: 150 };
  const sud = { id: 2, name: 'Sud', lat: -21.3393, lng: 55.4781, radius_m: 150 };
  assert.ok(distanceMeters(nord.lat, nord.lng, sud.lat, sud.lng) > 40000);
  const near = matchSite({ lat: -20.8962, lng: 55.5495, accuracy: 20 }, [sud, nord]);
  assert.equal(near.site.name, 'Nord');
  assert.ok(near.inZone);
  const far = matchSite({ lat: -20.90, lng: 55.56, accuracy: 20 }, [nord, sud]);
  assert.ok(!far.inZone);
});

test('heures supplémentaires : 25 % puis 50 %', () => {
  const punches = [];
  // 5 jours de 9 h 30 (lundi 23/11/2026 → vendredi 27/11) = 47,5 h
  for (let i = 0; i < 5; i++) {
    const d = R.addDays('2026-11-23', i);
    punches.push({ type: 'in', ts: `${d}T08:00:00+04:00` }, { type: 'out', ts: `${d}T17:30:00+04:00` });
  }
  const { weeks, anomalies } = weeklySummary(punches, 35);
  assert.equal(anomalies.length, 0);
  assert.equal(weeks.length, 1);
  assert.equal(weeks[0].hours, 47.5);
  assert.equal(weeks[0].overtime25, 8);
  assert.equal(weeks[0].overtime50, 4.5);
});

test('temps partiel : heures complémentaires et oubli de sortie', () => {
  const punches = [
    { type: 'in', ts: '2026-11-23T08:00:00+04:00' }, { type: 'out', ts: '2026-11-23T15:00:00+04:00' },
    { type: 'in', ts: '2026-11-24T08:00:00+04:00' }, { type: 'out', ts: '2026-11-24T15:00:00+04:00' },
    { type: 'in', ts: '2026-11-25T08:00:00+04:00' },
  ];
  const { weeks, anomalies } = weeklySummary(punches, 12);
  assert.equal(weeks[0].complementary, 2);
  assert.equal(anomalies.length, 1);
});

test('virement SEPA pain.001 des salaires', () => {
  const { xml, count, totalCents } = buildSalaryTransfer({
    debtor: { name: 'Société Test Réunion', iban: 'FR7630006000011234567890189', bic: 'AGRIFRPP' },
    payments: [
      { name: 'Élodie Payet', iban: 'FR7630006000011234567890189', amountCents: 165432, ref: 'SAL-2026-11-1' },
      { name: 'Jean Hoarau', iban: 'FR7630006000011234567890189', bic: 'BNPAFRPP', amountCents: 200000, ref: 'SAL-2026-11-2' },
    ],
    executionDate: '2026-11-30', label: 'Salaire 2026-11', messageId: 'TEST-1',
  });
  assert.equal(count, 2);
  assert.equal(totalCents, 365432);
  assert.match(xml, /<CtrlSum>3654.32<\/CtrlSum>/);
  assert.match(xml, /<Cd>SALA<\/Cd>/);
  assert.match(xml, /<Nm>Elodie Payet<\/Nm>/); // accents translittérés
  assert.match(xml, /NOTPROVIDED/);
  assert.throws(() => buildSalaryTransfer({
    debtor: { name: 'X', iban: 'FR7630006000011234567890189', bic: 'AGRIFRPP' },
    payments: [{ name: 'Y', iban: 'FR00', amountCents: 100, ref: 'r' }],
    executionDate: '2026-11-30', label: 'l', messageId: 'm',
  }), /IBAN invalide/);
});
