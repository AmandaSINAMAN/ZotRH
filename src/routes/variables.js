'use strict';
// Préparation de la paie : suivi mensuel des éléments variables.
// 1. Contrôler (calcul automatique depuis badgeage, planning et congés, points bloquants, écart avec le mois précédent)
// 2. Compléter (primes, acompte, frais, titres-restaurant, avantages, heures particulières, commentaires)
// 3. Valider (chaque salarié vérifié, puis le mois)
// 4. Transmettre au gestionnaire de paie (fichier Excel conservé, mois figé ; une correction ensuite = rectificatif)

const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { encryptBuffer, decryptBuffer, sha256, token } = require('../lib/secret');
const R = require('../lib/reunion');
const PI = require('../lib/payitems');
const Recurrents = require('../lib/recurrents');

const KINDS = {
  prime: { label: 'Prime', unit: '€' },
  acompte: { label: 'Acompte versé', unit: '€' },
  frais: { label: 'Frais professionnels', unit: '€' },
  km: { label: 'Frais kilométriques', unit: 'km' },
  repas: { label: 'Titres-restaurant / paniers repas', unit: 'nb' },
  avantage: { label: 'Avantage en nature', unit: '€' },
  heures: { label: 'Heures particulières (formation, jury…)', unit: 'h' },
  absence: { label: 'Absence à signaler', unit: 'j' },
  autre: { label: 'Autre élément', unit: '€' },
  commentaire: { label: 'Commentaire pour le gestionnaire', unit: null },
};
const STATUS = { open: 'En cours', verified: 'Vérifié', sent: 'Transmis', received: 'Bulletins reçus' };
const AUTO = [['hours_worked', 'Heures travaillées'], ['overtime_25', 'HS 25 %'], ['overtime_50', 'HS 50 %'], ['complementary_1', 'H. compl. 1er palier'],
  ['complementary_2', 'H. compl. 25 %'], ['holiday_hours', 'Férié travaillé (h)'], ['rcc_credit_hours', 'Repos acquis (h)'], ['recup_hours', 'Récupération prise (h)'],
  ['cp_days', 'CP pris (j)'], ['sans_solde_days', 'Sans solde (j)'], ['maladie_days', 'Maladie (j)'], ['autre_days', 'Autre absence (j)']];
const AUTO_ALL = AUTO;
/** Unité affichée dans les exports (l'abonnement transport : prix saisi et pourcentage pris en charge). */
const unitText = (k) => (!k || !k.unit ? '' : k.unit === 'abo' ? `€ d'abonnement, pris en charge à ${k.rate_pct ?? 50} %` : k.unit);
const isPeriod = (p) => typeof p === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
const prevPeriod = (p) => { const [y, m] = p.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return d.toISOString().slice(0, 7); };

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, ownEmployee, clock, variablesFor, vaultPath } = ctx;
  Recurrents.ensure(db);
  const today = () => R.localDate(clock());
  const checkPeriod = (p) => { if (!isPeriod(p)) throw bad('Période invalide'); return p; };
  const periodRow = (companyId, period) => q.get('SELECT * FROM var_periods WHERE company_id = ? AND period = ?', companyId, period)
    || { status: 'open', version: 0, period };
  const itemsOf = (companyId, period) => q.all(`SELECT i.*, e.first_name, e.last_name FROM var_items i JOIN employees e ON e.id = i.employee_id
    WHERE i.company_id = ? AND i.period = ? ORDER BY e.last_name, i.id`, companyId, period);

  /** Empreinte de ce qui part chez le gestionnaire : sert à détecter une modification après transmission. */
  function fingerprint(v, items) {
    const keep = v.rows.map((r) => [r.employee_id, ...AUTO.map(([k]) => r[k] || 0)]);
    return sha256(Buffer.from(JSON.stringify([keep, items.map((i) => [i.employee_id, i.kind, i.label, i.value, i.comment])])));
  }

  function build(companyId, period) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', companyId);
    Recurrents.materialize(q, companyId, period);
    const v = variablesFor(companyId, period);
    const recs = q.all('SELECT * FROM var_recurring WHERE company_id = ? AND from_period <= ? AND (to_period IS NULL OR to_period >= ?) ORDER BY id', companyId, period, period);
    const prev = Object.fromEntries(variablesFor(companyId, prevPeriod(period)).rows.map((r) => [r.employee_id, r]));
    const items = itemsOf(companyId, period);
    const checks = new Set(q.all('SELECT employee_id FROM var_checks WHERE company_id = ? AND period = ?', companyId, period).map((x) => x.employee_id));
    const emps = Object.fromEntries(q.all('SELECT id, matricule, first_name, last_name, contract_type FROM employees WHERE company_id = ?', companyId).map((e) => [e.id, e]));
    const rows = v.rows.map((r) => {
      const e = emps[r.employee_id];
      const blockers = [];
      if (r.anomalies) blockers.push({ level: 'bad', text: `${r.anomalies} anomalie(s) de badgeage`, fix: 'temps' });
      const toJustify = q.get("SELECT COUNT(*) AS n FROM time_requests WHERE employee_id = ? AND status = 'to_justify' AND date BETWEEN ? AND ?", r.employee_id, v.start, v.end).n;
      if (toJustify) blockers.push({ level: 'bad', text: `${toJustify} écart(s) à justifier`, fix: 'temps' });
      const pendingLeaves = q.get("SELECT COUNT(*) AS n FROM leave_requests WHERE employee_id = ? AND status = 'pending' AND end_date >= ? AND start_date <= ?", r.employee_id, v.start, v.end).n;
      if (pendingLeaves) blockers.push({ level: 'bad', text: `${pendingLeaves} absence(s) non validée(s)`, fix: 'conges' });
      if (r.out_of_zone) blockers.push({ level: 'warn', text: `${r.out_of_zone} badgeage(s) hors zone (pour info)`, fix: 'temps', info: 'Badgé loin du site : vérifiez que les heures sont justes. Les heures comptent quand même ; cette information n\'est jamais transmise au gestionnaire.' });
      if (!e.matricule && c.var_share !== 'internal') blockers.push({ level: 'warn', text: 'matricule de paie manquant', fix: 'matricule' });
      const p = prev[r.employee_id];
      const delta = p ? Math.round((r.hours_worked - p.hours_worked) * 100) / 100 : null;
      return { ...r, matricule: e.matricule, checked: checks.has(r.employee_id), blockers, prev_hours: p ? p.hours_worked : null, delta_hours: delta,
        items: items.filter((i) => i.employee_id === r.employee_id), recurring: recs.filter((x) => x.employee_id === r.employee_id) };
    });
    return { c, v, rows, items };
  }

  app.get('/api/varsuivi/:period', auth, role('admin'), (req, res) => {
    const period = checkPeriod(req.params.period);
    const { c, v, rows, items } = build(req.user.company_id, period);
    const pr = periodRow(c.id, period);
    const history = q.all('SELECT period, status, version, sent_at FROM var_periods WHERE company_id = ? ORDER BY period DESC LIMIT 12', c.id);
    res.json({ period, payroll_mode: c.payroll_mode || 'zotrh', var_share: c.var_share || 'all', start: v.start, end: v.end, cutoff_day: c.variables_cutoff_day, status: pr.status, status_label: STATUS[pr.status], version: pr.version || 0,
      verified_at: pr.verified_at || null, sent_at: pr.sent_at || null, received_at: pr.received_at || null,
      changed_since_sent: Boolean(pr.sent_fingerprint) && pr.sent_fingerprint !== fingerprint(v, items),
      overtime_mode: c.overtime_mode, kinds: Object.fromEntries(PI.companyItems(c).all.filter((x) => x.enabled).map((x) => [x.code, x])),
      others: PI.companyItems(c).all.filter((x) => !x.enabled).map((x) => ({ code: x.code, label: x.label, cat: x.cat, unit: x.unit })), categories: PI.CATEGORIES, statuses: STATUS, rows, history });
  });

  // Historique des éléments saisis (primes, frais, acomptes…) sur 24 mois, pour retrouver ce qui a été versé
  app.get('/api/varsuivi/historique/elements', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const [y, m] = R.localDate(clock()).slice(0, 7).split('-').map(Number);
    const from = new Date(Date.UTC(y, m - 25, 1)).toISOString().slice(0, 7);
    const cat = PI.companyItems(c).byCode;
    res.json(q.all(`SELECT i.id, i.employee_id, i.period, i.kind, i.label, i.value, i.comment, e.first_name, e.last_name, e.active FROM var_items i JOIN employees e ON e.id = i.employee_id
      WHERE i.company_id = ? AND i.period >= ? AND i.kind != 'commentaire' ORDER BY i.period DESC, e.last_name`, c.id, from)
      .map((i) => ({ ...i, kind_label: cat[i.kind]?.label || i.kind, unit: cat[i.kind]?.unit || null, treatment: cat[i.kind]?.treatment || null })));
  });

  // ---------- Éléments saisis à la main ----------
  /** Contrôle d'un élément saisi ; un élément du catalogue pas encore activé l'est dès qu'on l'utilise. */
  function cleanItem(c, b) {
    let cat = PI.companyItems(c).byCode;
    let k = cat[b.kind];
    if (k && !k.enabled && !k.custom) {
      q.run('UPDATE companies SET pay_items = ? WHERE id = ?', PI.enableItem(c, k.code), c.id);
      c.pay_items = q.get('SELECT pay_items FROM companies WHERE id = ?', c.id).pay_items;
      k = PI.companyItems(c).byCode[b.kind];
    }
    if (!k || !k.enabled) throw bad("Élément de paie inconnu ou non activé pour l'entreprise");
    const value = k.unit ? Number(String(b.value ?? '').replace(/\s/g, '').replace(',', '.')) : null;
    if (k.unit && !(Number.isFinite(value) && value !== 0 && Math.abs(value) < 1e7)) throw bad(`${k.label} : montant ou quantité invalide`);
    const label = String(b.label || k.label).trim().slice(0, 120);
    const comment = String(b.comment || '').trim().slice(0, 500) || null;
    if (b.kind === 'commentaire' && !comment) throw bad('Commentaire vide');
    return { kind: b.kind, label, value, comment, recurring: Boolean(b.recurring) && b.kind !== 'commentaire' };
  }
  function addItems(req, period, employeeId, list) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    const e = ownEmployee(req, employeeId);
    const clean = list.map((b) => cleanItem(c, b || {}));
    const st = periodRow(c.id, period).status;
    const sent = st === 'sent' || st === 'received';
    const ids = [];
    for (const it of clean) {
      const rec = it.recurring ? Number(q.run('INSERT INTO var_recurring (company_id, employee_id, kind, label, value, comment, from_period, created_by) VALUES (?,?,?,?,?,?,?,?)',
        c.id, e.id, it.kind, it.label, it.value, it.comment, period, req.user.id).lastInsertRowid) : null;
      ids.push(Number(q.run(`INSERT INTO var_items (company_id, employee_id, period, kind, label, value, comment, after_sent, created_by, recurring_id) VALUES (?,?,?,?,?,?,?,?,?,?)`,
        c.id, e.id, period, it.kind, it.label, it.value, it.comment, sent ? 1 : 0, req.user.id, rec).lastInsertRowid));
      audit(req, 'variables.item_add', { period, employee_id: e.id, kind: it.kind, value: it.value, recurring: it.recurring || undefined });
    }
    q.run('DELETE FROM var_checks WHERE company_id = ? AND employee_id = ? AND period = ?', c.id, e.id, period); // à revérifier
    return ids;
  }

  app.post('/api/varsuivi/:period/items', auth, role('admin'), (req, res) => {
    const period = checkPeriod(req.params.period);
    const b = req.body || {};
    const [id] = addItems(req, period, b.employee_id, [b]);
    res.status(201).json({ id });
  });

  // Saisie de plusieurs éléments d'un coup (tout ou rien)
  app.post('/api/varsuivi/:period/items/batch', auth, role('admin'), (req, res) => {
    const period = checkPeriod(req.params.period);
    const b = req.body || {};
    const list = Array.isArray(b.items) ? b.items.filter((x) => x && x.kind) : [];
    if (!list.length) throw bad('Aucun élément à ajouter');
    if (list.length > 50) throw bad('50 éléments au plus à la fois');
    // Saisie groupée : les mêmes éléments pour plusieurs salariés d'un coup (tout ou rien)
    const targets = Array.isArray(b.employee_ids) && b.employee_ids.length ? [...new Set(b.employee_ids.map(Number))] : [b.employee_id];
    if (targets.length > 300) throw bad('300 salariés au plus à la fois');
    db.exec('BEGIN');
    try {
      const ids = []; for (const id of targets) ids.push(...addItems(req, period, id, list));
      db.exec('COMMIT'); res.status(201).json({ ids, employees: targets.length });
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  });

  // Arrêter un élément « tous les mois » à partir d'un mois (ce mois-là et les suivants non transmis sont retirés)
  app.post('/api/varsuivi/recurrents/:id/stop', auth, role('admin'), (req, res) => {
    const r = q.get('SELECT * FROM var_recurring WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!r) throw new HttpError(404, 'Élément introuvable');
    const period = checkPeriod((req.body || {}).period);
    const last = prevPeriod(period);
    if (last < r.from_period) q.run('DELETE FROM var_recurring WHERE id = ?', r.id);
    else q.run('UPDATE var_recurring SET to_period = ? WHERE id = ?', last, r.id);
    const sentP = new Set(q.all("SELECT period FROM var_periods WHERE company_id = ? AND status IN ('sent','received')", r.company_id).map((x) => x.period));
    for (const it of q.all('SELECT id, period FROM var_items WHERE recurring_id = ? AND period >= ?', r.id, period)) {
      if (!sentP.has(it.period)) q.run('DELETE FROM var_items WHERE id = ?', it.id);
    }
    if (last < r.from_period) q.run('UPDATE var_items SET recurring_id = NULL WHERE recurring_id = ?', r.id);
    q.run('DELETE FROM var_checks WHERE company_id = ? AND employee_id = ? AND period >= ?', r.company_id, r.employee_id, period);
    audit(req, 'variables.recurring_stop', { employee_id: r.employee_id, kind: r.kind, from: period });
    res.json({ ok: true });
  });

  app.delete('/api/varsuivi/items/:id', auth, role('admin'), (req, res) => {
    const it = q.get('SELECT * FROM var_items WHERE id = ? AND company_id = ?', req.params.id, req.user.company_id);
    if (!it) throw new HttpError(404, 'Élément introuvable');
    q.run('DELETE FROM var_items WHERE id = ?', it.id);
    if (it.recurring_id) q.run('INSERT OR IGNORE INTO var_recurring_skips (recurring_id, period) VALUES (?, ?)', it.recurring_id, it.period); // retiré ce mois-ci seulement
    q.run('DELETE FROM var_checks WHERE company_id = ? AND employee_id = ? AND period = ?', req.user.company_id, it.employee_id, it.period);
    audit(req, 'variables.item_delete', { period: it.period, employee_id: it.employee_id, kind: it.kind, value: it.value });
    res.json({ ok: true });
  });

  // ---------- Vérification par salarié et statut du mois ----------
  app.put('/api/varsuivi/:period/check', auth, role('admin'), (req, res) => {
    const period = checkPeriod(req.params.period);
    const e = ownEmployee(req, (req.body || {}).employee_id);
    if ((req.body || {}).checked) {
      q.run(`INSERT INTO var_checks (company_id, employee_id, period, checked_by) VALUES (?,?,?,?) ON CONFLICT(company_id, employee_id, period) DO NOTHING`,
        req.user.company_id, e.id, period, req.user.id);
    } else q.run('DELETE FROM var_checks WHERE company_id = ? AND employee_id = ? AND period = ?', req.user.company_id, e.id, period);
    res.json({ ok: true });
  });

  const upsertPeriod = (companyId, period, fields) => {
    q.run('INSERT INTO var_periods (company_id, period) VALUES (?,?) ON CONFLICT(company_id, period) DO NOTHING', companyId, period);
    const keys = Object.keys(fields);
    q.run(`UPDATE var_periods SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE company_id = ? AND period = ?`, ...keys.map((k) => fields[k]), companyId, period);
  };

  app.post('/api/varsuivi/:period/status', auth, role('admin'), (req, res) => {
    const period = checkPeriod(req.params.period);
    const s = (req.body || {}).status;
    const cur = periodRow(req.user.company_id, period);
    if (s === 'verified') {
      if (cur.status === 'sent' || cur.status === 'received') throw bad('Mois déjà transmis');
      upsertPeriod(req.user.company_id, period, { status: 'verified', verified_at: new Date().toISOString(), verified_by: req.user.id });
    } else if (s === 'open') {
      if (cur.status !== 'verified') throw bad('Seul un mois vérifié (pas encore transmis) peut être rouvert');
      upsertPeriod(req.user.company_id, period, { status: 'open' });
    } else if (s === 'received') {
      if (cur.status !== 'sent') throw bad("Transmettez d'abord les variables");
      upsertPeriod(req.user.company_id, period, { status: 'received', received_at: new Date().toISOString() });
    } else throw bad('Statut inconnu');
    audit(req, 'variables.status', { period, status: s });
    res.json({ ok: true });
  });

  // ---------- Transmission au gestionnaire de paie : fichier Excel conservé et chiffré ----------
  async function workbook(c, period, version, rows, items) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Variables');
    const cat = PI.companyItems(c);
    const KINDS = cat.byCode;
    const kinds = cat.all.filter((x) => x.code !== 'commentaire' && (x.enabled || items.some((i) => i.kind === x.code))).map((x) => [x.code, x]);
    ws.addRow([`${c.name} — éléments variables de paie ${period}${version > 1 ? ` — RECTIFICATIF n°${version - 1}` : ''}`]).font = { bold: true, size: 13 };
    ws.addRow([`Transmis le ${today().split('-').reverse().join('/')} depuis ZotRH`]);
    ws.addRow([]);
    // « Sans les heures badgées » : seules les absences partent chez le gestionnaire, avec les éléments saisis
    const AUTO = c.var_share === 'no_hours' ? AUTO_ALL.filter(([k]) => /_days$/.test(k)) : AUTO_ALL;
    const head = ws.addRow(['Matricule', 'Nom', 'Prénom', 'Contrat', ...AUTO.map(([, l]) => l), ...kinds.map(([, k]) => `${k.label}${k.unit ? ` (${unitText(k)})` : ''}`), 'Commentaires']);
    head.font = { bold: true }; head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8E9EC' } };
    for (const r of rows) {
      const mine = items.filter((i) => i.employee_id === r.employee_id);
      const sumKind = (k) => { const x = mine.filter((i) => i.kind === k); return x.length ? Math.round(x.reduce((a, i) => a + i.value, 0) * 100) / 100 : null; };
      ws.addRow([r.matricule || '', r.name.split(' ')[0], r.name.split(' ').slice(1).join(' '), r.contract_type, ...AUTO.map(([k]) => r[k] || null), ...kinds.map(([k]) => sumKind(k)),
        mine.filter((i) => i.comment || i.kind === 'autre' || i.kind === 'absence' || i.kind === 'heures').map((i) => `${i.label}${i.comment ? ` : ${i.comment}` : ''}`).join(' | ')]);
    }
    ws.columns.forEach((col, i) => { col.width = i < 4 ? 16 : i === ws.columns.length - 1 ? 50 : 13; });
    const d = wb.addWorksheet('Détail des éléments');
    d.addRow(['Salarié', 'Élément', 'Libellé', 'Valeur', 'Unité', 'Commentaire', 'Ajouté après transmission']).font = { bold: true };
    for (const i of items) d.addRow([`${i.first_name} ${String(i.last_name).toUpperCase()}`, KINDS[i.kind]?.label || i.kind, i.label, i.value, unitText(KINDS[i.kind]), i.comment || '', i.after_sent ? 'oui' : '']);
    d.columns.forEach((col) => { col.width = 24; });
    // Paie par l'Urssaf (TTS / TESE) : une fiche par salarié, dans l'ordre de la saisie mensuelle
    if (c.payroll_mode === 'urssaf') {
      const { start, end } = R.payPeriodBounds(period, c.period_end_day);
      for (const r of rows) {
        const ws2 = wb.addWorksheet(r.name.slice(0, 28).replace(/[\\/?*[\]:]/g, ' '));
        const mine = items.filter((i) => i.employee_id === r.employee_id);
        const leaves = q.all(`SELECT type, start_date, end_date, hours FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND end_date >= ? AND start_date <= ? ORDER BY start_date`, r.employee_id, start, end);
        const fr = (x) => x.split('-').reverse().join('/');
        const LT = { CP: 'Congés payés', RECUP: 'Récupération', MALADIE: 'Arrêt maladie', SANS_SOLDE: 'Absence non rémunérée', AUTRE: 'Autre absence' };
        const lines = [[`Récapitulatif à saisir dans le TTS / TESE — ${r.name}`], [`Période du ${fr(start)} au ${fr(end)}`], [],
          ...(c.var_share === 'no_hours' ? [] : [['Heures travaillées', r.hours_worked || 0], ['Heures supplémentaires à 25 %', r.overtime_25 || 0], ['Heures supplémentaires à 50 %', r.overtime_50 || 0],
            ['Heures complémentaires (1er palier)', r.complementary_1 || 0], ['Heures complémentaires à 25 %', r.complementary_2 || 0], ['Heures travaillées un jour férié', r.holiday_hours || 0], []]),
          ['Absences et congés du mois'], ...(leaves.length ? leaves.map((l) => [`${LT[l.type] || l.type}`, `du ${fr(l.start_date)} au ${fr(l.end_date)}${l.hours ? ` (${l.hours} h)` : ''}`]) : [['Aucune']]), [],
          ['Éléments à ajouter'], ...(mine.length ? mine.map((i) => [i.label, KINDS[i.kind]?.unit ? `${i.value} ${unitText(KINDS[i.kind])}` : (i.comment || '')]) : [['Aucun']])];
        for (const l of lines) ws2.addRow(l);
        ws2.getRow(1).font = { bold: true, size: 13 }; ws2.getColumn(1).width = 42; ws2.getColumn(2).width = 40;
      }
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  app.post('/api/varsuivi/:period/send', auth, role('admin'), async (req, res, next) => {
    try {
      const period = checkPeriod(req.params.period);
      const { c, v, rows, items } = build(req.user.company_id, period);
      if (c.var_share === 'internal') throw bad('Suivi interne : rien n\'est transmis. Changez le réglage « Transmission » pour envoyer un fichier au gestionnaire.');
      const cur = periodRow(c.id, period);
      const fp = fingerprint(v, items);
      if ((cur.status === 'sent' || cur.status === 'received') && cur.sent_fingerprint === fp) throw bad('Rien n\'a changé depuis la dernière transmission');
      const version = (cur.version || 0) + 1;
      const buf = await workbook(c, period, version, rows, items);
      const key = `${c.id}/${token()}.bin`;
      fs.mkdirSync(path.dirname(vaultPath(key)), { recursive: true });
      fs.writeFileSync(vaultPath(key), encryptBuffer(buf), { mode: 0o600 });
      q.run('INSERT INTO var_sends (company_id, period, version, storage_key, sha256, sent_by) VALUES (?,?,?,?,?,?)', c.id, period, version, key, sha256(buf), req.user.id);
      upsertPeriod(c.id, period, { status: 'sent', version, sent_at: new Date().toISOString(), sent_by: req.user.id, sent_fingerprint: fp });
      q.run('UPDATE var_items SET after_sent = 0 WHERE company_id = ? AND period = ?', c.id, period);
      audit(req, 'variables.send', { period, version });
      res.json({ ok: true, version, rectificatif: version > 1 });
    } catch (err) { next(err); }
  });

  app.get('/api/varsuivi/:period/file', auth, role('admin'), (req, res) => {
    const period = checkPeriod(req.params.period);
    const s = req.query.version
      ? q.get('SELECT * FROM var_sends WHERE company_id = ? AND period = ? AND version = ?', req.user.company_id, period, Number(req.query.version))
      : q.get('SELECT * FROM var_sends WHERE company_id = ? AND period = ? ORDER BY version DESC LIMIT 1', req.user.company_id, period);
    if (!s) throw new HttpError(404, 'Aucune transmission pour ce mois');
    const name = `variables-${period}${s.version > 1 ? `-rectificatif-${s.version - 1}` : ''}.xlsx`;
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Cache-Control', 'no-store')
      .set('Content-Disposition', `attachment; filename="${name}"`).send(decryptBuffer(fs.readFileSync(vaultPath(s.storage_key))));
  });

  /** Éléments manuels d'un salarié pour un mois : repris par la paie à blanc (prime, frais). */
  function itemsTotals(employeeId, period) {
    const e = q.get('SELECT * FROM employees WHERE id = ?', employeeId);
    const c = q.get('SELECT * FROM companies WHERE id = ?', e.company_id);
    const cat = PI.companyItems(c).byCode, hourly = e.base_salary_cents ? e.base_salary_cents / 100 / (Number(e.weekly_hours || 35) * 52 / 12) : 0;
    let prime = 0, frais = 0;
    for (const i of q.all('SELECT kind, value FROM var_items WHERE employee_id = ? AND period = ?', employeeId, period)) {
      const it = cat[i.kind]; if (!it) continue;
      const a = PI.amountOf(it, i.value, hourly, e.weekly_hours);
      if (it.treatment === 'brut' && a != null) prime += a;
      if (it.treatment === 'frais' && a != null) frais += a;
      if (it.treatment === 'km') frais += i.value * Number(c.km_rate || 0);
    }
    return { prime: Math.round(prime * 100) / 100, frais: Math.round(frais * 100) / 100 };
  }

  // ---------- Éléments de paie de l'entreprise (catalogue) ----------
  app.get('/api/payitems', auth, role('admin'), (req, res) => {
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    res.json({ items: PI.companyItems(c).all, treatments: PI.TREATMENTS, categories: PI.CATEGORIES });
  });
  app.put('/api/payitems', auth, role('admin'), (req, res) => {
    const b = req.body || {};
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    let cur = {}; try { cur = JSON.parse(c.pay_items || '{}'); } catch { cur = {}; }
    const custom = Array.isArray(b.custom) ? b.custom : (cur.custom || []);
    const catOf = (t) => (['retenue_net', 'retenue_brut', 'tr'].includes(t) ? 'retenues' : t === 'aen' ? 'aen' : t === 'brut' ? 'gains' : t === 'info' ? 'info' : 'frais');
    const cleanCustom = custom.slice(0, 50).map((x, i) => {
      const label = String(x.label || '').trim().slice(0, 80);
      if (!label) throw bad("Nom de l'élément manquant");
      if (!PI.TREATMENTS[x.treatment]) throw bad(`Traitement inconnu pour « ${label} »`);
      const unit = ['€', 'h', 'nb', 'km', 'j'].includes(x.unit) ? x.unit : '€';
      const code = /^perso_[a-z0-9]{4,16}$/.test(x.code || '') ? x.code : `perso_${Date.now().toString(36)}${i}`;
      return { code, label, treatment: x.treatment, unit, cat: catOf(x.treatment) };
    });
    const known = new Set([...PI.CATALOG.map((x) => x.code), ...cleanCustom.map((x) => x.code)]);
    const fresh = cleanCustom.filter((x, i) => x.code !== custom[i].code).map((x) => x.code); // éléments tout juste créés : activés d'office
    const base = Array.isArray(b.enabled) ? b.enabled : (cur.enabled || PI.companyItems(c).all.filter((x) => x.enabled).map((x) => x.code));
    const enabled = [...new Set([...base, ...fresh])].filter((x) => known.has(x));
    const params = {};
    for (const [code, p] of Object.entries(b.params || cur.params || {})) {
      if (!known.has(code)) continue;
      const o = {};
      if (p.rate_pct !== undefined && p.rate_pct !== '' && p.rate_pct !== null) {
        const n = Number(p.rate_pct); if (!(n >= 0 && n <= 300)) throw bad('Pourcentage invalide');
        if (code === 'transport' && !(n >= 50 && n <= 100)) throw bad("La prise en charge de l'abonnement de transport doit être comprise entre 50 et 100 %");
        o.rate_pct = n;
      }
      if (p.unit_value !== undefined && p.unit_value !== '' && p.unit_value !== null) { const n = Number(String(p.unit_value).replace(',', '.')); if (!(n >= 0 && n <= 10000)) throw bad('Montant unitaire invalide'); o.unit_value = n; }
      params[code] = o;
    }
    q.run('UPDATE companies SET pay_items = ? WHERE id = ?', JSON.stringify({ enabled, params, custom: cleanCustom }), c.id);
    audit(req, 'payitems.update', { enabled: enabled ? enabled.length : null, custom: cleanCustom.length });
    res.json({ items: PI.companyItems(q.get('SELECT * FROM companies WHERE id = ?', c.id)).all });
  });

  /** Alerte quelques jours avant la date limite d'envoi au gestionnaire. */
  function cutoffAlert(c) {
    const t = today(), day = Number(t.slice(8));
    if (!c.variables_cutoff_day || day > c.variables_cutoff_day || c.variables_cutoff_day - day > 3) return null;
    // Mois civil : la date limite tombe au début du mois suivant, pour le mois qui vient de se terminer
    const prev = new Date(Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
    const period = c.period_end_day >= 31 && c.variables_cutoff_day <= 15 ? prev : t.slice(0, 7);
    const pr = periodRow(c.id, period);
    if (pr.status === 'sent' || pr.status === 'received') return null;
    return `Variables de paie de ${period} à transmettre avant le ${c.variables_cutoff_day} (statut : ${STATUS[pr.status].toLowerCase()})`;
  }

  return { itemsTotals, cutoffAlert };
}

module.exports = { register, KINDS, STATUS };
