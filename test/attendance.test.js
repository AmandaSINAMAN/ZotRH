'use strict';
process.env.ZOTRH_DATA_KEY = 'e'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/lib/timepolicy');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const strict = { mode: 'validation', overtimeAllowed: false, tolerance: 5 };
const shift = { start_time: '08:00', end_time: '16:00', break_minutes: 60 };

test('règles de pointage : arrivée anticipée, retard, retour de pause, dépassement', () => {
  assert.equal(T.checkIn({ nowMin: 7 * 60 + 30, shifts: [shift], policy: strict }).blocked, 'EARLY');
  assert.equal(T.checkIn({ nowMin: 7 * 60 + 30, shifts: [shift], policy: strict, approvedEarly: true }).blocked, undefined);
  assert.equal(T.checkIn({ nowMin: 7 * 60 + 30, shifts: [shift], policy: { ...strict, mode: 'free' } }).blocked, undefined, 'planning libre : jamais bloqué');
  assert.equal(T.checkIn({ nowMin: 7 * 60 + 30, shifts: [shift], policy: { ...strict, overtimeAllowed: true } }).blocked, undefined, 'heures sup autorisées');
  assert.equal(T.checkIn({ nowMin: 8 * 60 + 4, shifts: [shift], policy: strict }).late, 0, 'dans la tolérance');
  assert.equal(T.checkIn({ nowMin: 8 * 60 + 20, shifts: [shift], policy: strict }).late, 20);
  assert.equal(T.checkIn({ nowMin: 13 * 60 + 10, shifts: [shift], priorInsMin: [8 * 60], policy: strict }).late, 0, 'retour de pause');
  assert.equal(T.checkIn({ nowMin: 9 * 60, shifts: [], policy: strict }).blocked, 'NO_SHIFT');
  assert.equal(T.checkOut({ nowMin: 16 * 60 + 30, shifts: [shift], policy: strict }).overrun, 30);
  assert.equal(T.checkOut({ nowMin: 16 * 60 + 30, shifts: [shift], extensionUntilMin: 17 * 60, policy: strict }).overrun, 0);
});

test('pause prévue non badgée déduite, pause badgée non déduite deux fois', () => {
  const { deductBreaks } = require('../src/lib/timesheet');
  const one = [{ date: '2026-12-01', start: '2026-12-01T04:00:00Z', end: '2026-12-01T12:00:00Z', minutes: 480 }];
  assert.equal(deductBreaks(one, { '2026-12-01': 60 })[0].minutes, 420);
  const two = [{ date: '2026-12-01', start: '2026-12-01T04:00:00Z', end: '2026-12-01T08:00:00Z', minutes: 240 },
    { date: '2026-12-01', start: '2026-12-01T08:45:00Z', end: '2026-12-01T12:00:00Z', minutes: 195 }];
  assert.deepEqual(deductBreaks(two, { '2026-12-01': 60 }).map((i) => i.minutes), [225, 195], '45 min badgées : 15 min restantes déduites');
});

test('repos compensateur et acquisition des congés payés', () => {
  assert.equal(T.rccCreditMinutes({ overtime25: 2, overtime50: 0 }), 150, '2 h à 25 % = 2 h 30 de repos');
  assert.equal(T.rccCreditMinutes({ overtime25: 8, overtime50: 1 }), 690);
  const p = { start: '2026-10-26', end: '2026-11-25' };
  assert.equal(T.cpAccrual({ ...p, empStart: '2020-01-01' }), 2.5);
  assert.equal(T.cpAccrual({ ...p, empStart: '2026-12-01' }), 0, 'pas encore entré');
  const half = T.cpAccrual({ ...p, empStart: '2026-11-11' });
  assert.ok(half > 1 && half < 1.5, `entrée en cours de période : ${half}`);
  assert.ok(T.cpAccrual({ ...p, empStart: '2020-01-01', sansSoldeDays: 5 }) < 2.5);
  const sick = T.cpAccrual({ ...p, empStart: '2020-01-01', maladieDays: 26 });
  assert.equal(sick, 2, 'maladie toute la période : 2 j');
});

test('parcours : accord préalable, prolongation, retard justifié, validation, compteur, organigramme', async (t) => {
  let NOW = new Date('2026-12-01T07:30:00+04:00');
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => NOW }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (m, u, b) => {
      const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
      const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      const type = r.headers.get('content-type') || '';
      return { status: r.status, data: type.includes('json') ? await r.json() : await r.arrayBuffer(), type };
    };
  };
  const admin = client(), lea = client(), kevin = client();
  await admin('POST', '/api/signup', { companyName: 'D', siret: '12345678900052', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  let r = await admin('PUT', '/api/company', { geoloc_mode: 'off', punch_mode: 'validation', overtime_allowed: false, overtime_mode: 'rcc', late_warning_threshold: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.data.overtime_mode, 'rcc');
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2026-01-05', phone_pro: '0692 00 00 01', contact_visibility: 'none' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2026-01-05', manager_id: L.id })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await admin('POST', `/api/employees/${K.id}/account`, { email: 'kevin@d.re', password: 'Zt-essai-2026!' });
  r = await admin('PUT', `/api/employees/${L.id}`, { manager_id: K.id });
  assert.equal(r.status, 400, 'boucle dans l\'organigramme refusée');
  for (const date of ['2026-12-01', '2026-12-02']) {
    await admin('POST', '/api/shifts', { employee_id: L.id, date, start_time: '08:00', end_time: '16:00', break_minutes: 60 });
  }
  await admin('POST', '/api/shifts/publish', { week: '2026-11-30' });
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await kevin('POST', '/api/login', { email: 'kevin@d.re', password: 'Zt-essai-2026!' });

  // Jour 1 : badger à 7 h 30 sans accord est refusé ; demande, accord, badgeage
  r = await lea('POST', '/api/punch', {});
  assert.equal(r.status, 409);
  assert.equal(r.data.code, 'NEEDS_APPROVAL');
  r = await lea('POST', '/api/time-requests', { kind: 'EARLY_START', reason: 'Préparer la salle du jury' });
  assert.equal(r.status, 201);
  assert.equal((await admin('GET', '/api/time-requests/count')).data.pending, 1);
  await admin('POST', `/api/time-requests/${r.data.id}/decide`, { status: 'approved' });
  r = await lea('POST', '/api/punch', {});
  assert.equal(r.status, 201);
  assert.equal(r.data.late, undefined);

  NOW = new Date('2026-12-01T15:30:00+04:00');
  r = await lea('GET', '/api/punch/status');
  assert.equal(r.data.must_leave_at, new Date('2026-12-01T16:00:00+04:00').toISOString(), 'heure de départ connue pour le rappel');
  r = await lea('POST', '/api/time-requests', { kind: 'EXTEND', until_time: '17:00', reason: 'Fin du jury' });
  await admin('POST', `/api/time-requests/${r.data.id}/decide`, { status: 'approved' });
  assert.equal((await lea('GET', '/api/punch/status')).data.must_leave_at, new Date('2026-12-01T17:00:00+04:00').toISOString());
  NOW = new Date('2026-12-01T16:55:00+04:00');
  r = await lea('POST', '/api/punch', {});
  assert.equal(r.data.overrun, undefined, 'prolongation acceptée : pas de dépassement');

  // Jour 2 : retard de 20 min, à justifier ; mise en garde ; départ tardif non autorisé
  NOW = new Date('2026-12-02T08:20:00+04:00');
  r = await lea('POST', '/api/punch', {});
  assert.equal(r.data.late.minutes, 20);
  assert.match(r.data.late.warning, /retard/);
  const lateId = r.data.late.request_id;
  NOW = new Date('2026-12-02T17:30:00+04:00');
  r = await lea('POST', '/api/punch', {});
  assert.equal(r.data.overrun.minutes, 90);
  let a = (await admin('GET', '/api/attendance?week=2026-12-02')).data;
  const day2 = a.rows.find((x) => x.employee.id === L.id).days.find((d) => d.date === '2026-12-02');
  assert.equal(day2.status, 'a_justifier');
  assert.equal(day2.planned_minutes, 420);
  r = await admin('POST', '/api/attendance/validate', { items: [{ employee_id: L.id, scope: 'day', ref: '2026-12-02' }] });
  assert.equal(r.status, 400, 'impossible de valider sans justification');
  r = await lea('POST', `/api/time-requests/${lateId}/justify`, { reason: 'Route du littoral fermée' });
  assert.equal(r.data.status, 'pending');
  await lea('POST', `/api/time-requests/${day2.requests.find((x) => x.kind === 'OVERRUN').id}/justify`, { reason: 'Appel parent' });
  r = await admin('POST', '/api/attendance/validate', { items: [{ employee_id: L.id, scope: 'day', ref: '2026-12-02' }] });
  assert.equal(r.data.validated, 1);
  a = (await lea('GET', '/api/attendance?week=2026-12-02')).data;
  assert.equal(a.rows.length, 1, 'le salarié ne voit que lui');
  assert.equal(a.rows[0].days.find((d) => d.date === '2026-12-02').status, 'valide');

  // Compteur de repos : reprise de solde, récupération contrôlée
  r = await admin('POST', '/api/rcc/adjust', { employee_id: L.id, minutes: 240, note: 'Reprise du solde au 30/11' });
  assert.equal(r.data.balance_minutes, 240);
  r = await lea('POST', '/api/leaves', { type: 'RECUP', start_date: '2026-12-04', end_date: '2026-12-04', hours: 5 });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Compteur insuffisant/);
  r = await lea('POST', '/api/leaves', { type: 'RECUP', start_date: '2026-12-04', end_date: '2026-12-04', hours: 3 });
  assert.equal(r.status, 201);
  await admin('POST', `/api/leaves/${r.data.id}/decide`, { status: 'approved' });
  assert.equal((await lea('GET', '/api/rcc')).data.balance_minutes, 60);

  // Absences visibles de tous, sans le motif
  r = await kevin('GET', '/api/absences/team?from=2026-12-01');
  assert.equal(r.data.length, 1);
  assert.equal(r.data[0].type, undefined);
  assert.equal((await admin('GET', '/api/absences/team?from=2026-12-01')).data[0].type, 'RECUP');
  // Planning : Kévin ne voit pas celui de Léa
  r = await kevin('GET', '/api/shifts?week=2026-12-01');
  assert.ok(r.data.rows.every((x) => x.employee.id === K.id));

  // Organigramme : coordonnées professionnelles toujours visibles des collègues
  r = await kevin('GET', '/api/orgchart');
  assert.equal(r.data.find((n) => n.id === L.id).phone, '0692 00 00 01');
  assert.equal(r.data.find((n) => n.id === K.id).manager_id, L.id);
  assert.equal((await admin('GET', '/api/orgchart')).data.find((n) => n.id === L.id).phone, '0692 00 00 01');
  r = await kevin('GET', '/api/orgchart.pdf');
  assert.equal(r.status, 200);
  assert.match(r.type, /pdf/);

  // Planning libre : plus de blocage avant l'heure
  await admin('PUT', '/api/company', { punch_mode: 'free' });
  NOW = new Date('2026-12-03T06:45:00+04:00');
  r = await lea('POST', '/api/punch', {});
  assert.equal(r.status, 201);
});

test('convention 1516 : plafond de 90 h converties en repos, maladie à taux plein pour les CP', async (t) => {
  // 12 semaines à 43 h (8 h sup à 25 %) = 96 h sup : 90 h en repos, 6 h payées
  const weeks = Array.from({ length: 12 }, (_, i) => ({ week: `2026-0${1 + Math.floor(i / 4)}-0${1 + (i % 4)}`, weekEnd: '2026-06-01', overtime25: 8, overtime50: 0 }));
  const split = [...T.splitRcc(weeks, 90).values()];
  assert.equal(split.reduce((s, x) => s + x.converted, 0), 90);
  assert.equal(split.reduce((s, x) => s + x.paid25, 0), 6);
  assert.equal(split[11].converted, 2);
  assert.equal(T.splitRcc(weeks, null).get(weeks[11].week).paid25, 0, 'sans plafond : tout en repos');
  assert.equal(T.sickFullPayDays(0.5), 0);
  assert.equal(T.sickFullPayDays(3), 30);
  assert.equal(T.sickFullPayDays(25), 90);

  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  };
  await call('POST', '/api/signup', { companyName: 'D', siret: '12345678900052', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  let r = await call('PUT', '/api/company', { apply_ccn: '1516' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.idcc, r.data.rcc_max_hours_year, r.data.overtime_quota_hours, r.data.comp_rate1, r.data.cp_sick_full_paid], ['1516', 90, 145, 20, true]);
  // Salariée de 3 ans d'ancienneté, 10 jours d'arrêt maladie : indemnisés à 100 %, donc 2,5 j de CP acquis
  const e = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'H', start_date: '2023-01-02' })).data;
  const l = (await call('POST', '/api/leaves', { employee_id: e.id, type: 'MALADIE', start_date: '2026-11-02', end_date: '2026-11-11' })).data;
  await call('POST', `/api/leaves/${l.id}/decide`, { status: 'approved' });
  const acc = (await call('GET', '/api/leave-accruals/2026-11')).data.find((x) => x.employee_id === e.id);
  assert.equal(acc.computed, 2.5);
  await call('PUT', '/api/company', { cp_sick_full_paid: false });
  const acc2 = (await call('GET', '/api/leave-accruals/2026-11')).data.find((x) => x.employee_id === e.id);
  assert.ok(acc2.computed < 2.5, 'règle légale : 2 j/mois pendant la maladie');
  r = await call('PUT', '/api/company', { apply_ccn: '9999' });
  assert.equal(r.status, 400);
});
