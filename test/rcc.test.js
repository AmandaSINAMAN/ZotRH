'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { splitRcc, rccCreditMinutes } = require('../src/lib/timepolicy');

test('repos compensateur : loi, taux fixé par accord, annualisation, heure pour heure avec majoration payée', () => {
  const w = { overtime25: 4, overtime50: 0 };
  assert.equal(rccCreditMinutes(w), 300); // loi : 4 h × 1,25
  assert.equal(rccCreditMinutes(w, 'accord', 10), 264); // accord à 10 % : 4 h × 1,10
  assert.equal(rccCreditMinutes(w, 'accord', 5), 264, 'jamais moins de 10 %');
  assert.equal(rccCreditMinutes(w, 'annualise'), 240);
  const weeks = [{ week: '2026-11-02', weekEnd: '2026-11-08', overtime25: 100, overtime50: 0 }];
  assert.equal(splitRcc(weeks, 90, 'majore').get('2026-11-02').converted, 90, 'plafond de conversion');
  assert.equal(splitRcc(weeks, 90, 'annualise').get('2026-11-02').converted, 100, 'annualisation : pas de plafond, contrôle annuel');
  assert.equal(splitRcc(weeks, null, 'annualise').get('2026-11-02').maj_hours, 0, 'rien à payer en annualisation');
});
