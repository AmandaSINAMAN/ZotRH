'use strict';
// Préparation des entretiens : envoi du questionnaire au salarié, réponses gardées privées jusqu'à ce qu'il
// les transmette, aide à la rédaction du compte rendu, validation (PDF à signer dans le coffre-fort, entretien fait).

const P = require('../lib/prepa');
const E = require('../lib/entretiens');
const R = require('../lib/reunion');
const Logo = require('../lib/logo');
const { TEMPLATES, renderCourrier } = require('../lib/courriers');
const { encrypt, decrypt } = require('../lib/secret');

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, clock, storeDocument, push, insertRecord } = ctx;
  const today = () => R.localDate(clock());
  db.exec(`CREATE TABLE IF NOT EXISTS interview_preps (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, rule_id TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL, planned TEXT, message TEXT, answers_enc TEXT, report_enc TEXT, status TEXT NOT NULL DEFAULT 'envoyee',
    shared_at TEXT, done_date TEXT, document_id INTEGER, created_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));`);
  const dec = (x) => { try { return x ? JSON.parse(decrypt(x)) : {}; } catch { return {}; } };
  const STATUS = { envoyee: 'Envoyée au salarié', partagee: 'Préparée par le salarié', redaction: 'Compte rendu en cours', termine: 'Terminé' };

  const staffPrep = (req) => {
    const p = q.get('SELECT * FROM interview_preps WHERE id = ? AND company_id = ?', Number(req.params.id), req.user.company_id);
    if (!p) throw new HttpError(404, 'Préparation introuvable');
    if (req.user.role === 'manager') { const e = q.get('SELECT manager_id FROM employees WHERE id = ?', p.employee_id); if (e.manager_id !== req.user.employee_id) throw new HttpError(403, 'Accès réservé'); }
    return p;
  };
  const ruleOf = (companyId, id) => E.rulesOf(q.get('SELECT * FROM companies WHERE id = ?', companyId)).find((r) => r.id === id);

  /** Éléments du dossier utiles au compte rendu. */
  function facts(e) {
    const recs = q.all("SELECT kind, category, title, date FROM employee_records WHERE employee_id = ? ORDER BY date", e.id);
    const pros = recs.filter((r) => r.kind === 'interview' && r.category === 'professionnel' && r.date).map((r) => r.date);
    const lastPro = pros.at(-1) || null;
    const six = R.addDays(today(), -6 * 365);
    const since = lastPro || R.addDays(today(), -2 * 365);
    return {
      name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, job: e.job_title, start: e.start_date, last_pro: lastPro,
      trainings: recs.filter((r) => r.kind === 'training' && r.date && r.date >= since).map((r) => ({ title: r.title, date: r.date })),
      trainings6: recs.filter((r) => r.kind === 'training' && r.date && r.date >= six).map((r) => ({ title: r.title, date: r.date })),
      pros: pros.filter((d) => d >= six),
      certifs: q.all("SELECT title, uploaded_at FROM documents WHERE employee_id = ? AND kind = 'diplome' AND uploaded_at >= ?", e.id, six).map((d) => `${d.title} (${d.uploaded_at.slice(0, 10).split('-').reverse().join('/')})`),
      moves: q.all("SELECT avenant_type, effective_date FROM contracts WHERE employee_id = ? AND kind = 'avenant' AND status = 'signed' AND avenant_type IN ('remuneration','poste','cdi_transfo','duree') AND effective_date >= ?", e.id, six)
        .map((c) => ({ date: c.effective_date, label: { remuneration: 'Évolution de rémunération', poste: 'Changement de poste', cdi_transfo: 'Passage en CDI', duree: 'Changement de durée du travail' }[c.avenant_type] })),
    };
  }

  // ---------- Service RH et responsables ----------
  app.post('/api/entretiens/preparations', auth, role('admin', 'manager'), (req, res) => {
    const b = req.body || {};
    const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', Number(b.employee_id), req.user.company_id);
    if (!e) throw new HttpError(404, 'Salarié introuvable');
    if (req.user.role === 'manager' && e.manager_id !== req.user.employee_id) throw new HttpError(403, 'Accès réservé');
    const rule = ruleOf(req.user.company_id, b.rule_id);
    if (!rule) throw bad('Entretien inconnu');
    const kind = P.KINDS[b.kind] ? b.kind : P.kindOf(rule);
    const seq = Number(b.seq) || 0;
    if (q.get("SELECT 1 FROM interview_preps WHERE employee_id = ? AND rule_id = ? AND seq = ? AND status != 'termine'", e.id, rule.id, seq)) throw bad('Une préparation est déjà en cours pour cet entretien');
    const planned = /^\d{4}-\d{2}-\d{2}$/.test(b.planned || '') ? b.planned : null;
    const r = q.run('INSERT INTO interview_preps (company_id, employee_id, rule_id, seq, kind, planned, message, created_by) VALUES (?,?,?,?,?,?,?,?)',
      req.user.company_id, e.id, rule.id, seq, kind, planned, String(b.message || '').slice(0, 500) || null, req.user.id);
    push.toEmployee(e.id, { title: `Préparez votre ${P.KINDS[kind].label.toLowerCase()}`, body: planned ? `Prévu le ${planned.split('-').reverse().join('/')} : quelques questions pour le préparer` : 'Quelques questions pour le préparer', url: '/#/mes-entretiens', tag: 'entretien' });
    audit(req, 'entretien.preparation', { employee_id: e.id, rule: rule.id, kind });
    res.status(201).json({ id: Number(r.lastInsertRowid), kind });
  });

  app.get('/api/entretiens/preparations', auth, role('admin', 'manager'), (req, res) => {
    let rows = q.all(`SELECT p.id, p.employee_id, p.rule_id, p.seq, p.kind, p.planned, p.status, p.shared_at, p.done_date, p.document_id, e.manager_id
      FROM interview_preps p JOIN employees e ON e.id = p.employee_id WHERE p.company_id = ? ORDER BY p.id DESC`, req.user.company_id);
    if (req.user.role === 'manager') rows = rows.filter((r) => r.manager_id === req.user.employee_id);
    res.json({ rows: rows.map(({ manager_id, ...r }) => ({ ...r, status_label: STATUS[r.status] })), statuses: STATUS, kinds: Object.fromEntries(Object.entries(P.KINDS).map(([k, x]) => [k, x.label])) });
  });

  app.get('/api/entretiens/preparations/:id', auth, role('admin', 'manager'), (req, res) => {
    const p = staffPrep(req), e = q.get('SELECT * FROM employees WHERE id = ?', p.employee_id);
    const t = TEMPLATES[P.KINDS[p.kind].template];
    const shared = Boolean(p.shared_at);
    const answers = shared ? dec(p.answers_enc) : {};
    const f = facts(e);
    const d = P.draft(p.kind, t.sections, answers, p.kind === 'bilan6' ? { ...f, trainings: f.trainings6 } : f);
    const saved = dec(p.report_enc);
    res.json({ id: p.id, kind: p.kind, kind_label: P.KINDS[p.kind].label, status: p.status, status_label: STATUS[p.status], planned: p.planned, employee: { id: e.id, name: f.name, job: e.job_title },
      shared, shared_at: p.shared_at, questions: P.QUESTIONS[p.kind].map(([id, label]) => ({ id, label, answer: answers[id] || '' })),
      sections: t.sections, draft: d.sections, report: saved.sections || null, report_date: saved.date || null, notes: d.notes,
      phrases: Object.fromEntries(t.sections.map((s) => [s, P.PHRASES[s] || []])), facts: f, document_id: p.document_id });
  });

  app.put('/api/entretiens/preparations/:id/compte-rendu', auth, role('admin', 'manager'), (req, res) => {
    const p = staffPrep(req);
    if (p.status === 'termine') throw bad('Compte rendu déjà validé');
    const t = TEMPLATES[P.KINDS[p.kind].template], b = req.body || {};
    const sections = Object.fromEntries(t.sections.map((s) => [s, String(b.sections?.[s] || '').slice(0, 4000)]));
    q.run("UPDATE interview_preps SET report_enc = ?, status = 'redaction' WHERE id = ?", encrypt(JSON.stringify({ sections, date: /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : null })), p.id);
    res.json({ ok: true });
  });

  app.post('/api/entretiens/preparations/:id/valider', auth, role('admin', 'manager'), async (req, res, next) => {
    try {
      const p = staffPrep(req);
      if (p.status === 'termine') throw bad('Compte rendu déjà validé');
      const b = req.body || {};
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || b.date > today()) throw bad("Date de l'entretien invalide (pas dans le futur)");
      const tplKey = P.KINDS[p.kind].template, t = TEMPLATES[tplKey];
      const answers = {};
      for (const s of t.sections) if (b.sections?.[s] && String(b.sections[s]).trim()) answers[s] = String(b.sections[s]).slice(0, 4000);
      if (!Object.keys(answers).length) throw bad('Complétez au moins une rubrique');
      const e = q.get('SELECT * FROM employees WHERE id = ?', p.employee_id), c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
      const author = req.user.employee_id ? q.get('SELECT first_name, last_name, job_title FROM employees WHERE id = ?', req.user.employee_id) : null;
      const buf = await Logo.apply(c.id, await renderCourrier({ template: tplKey, company: c, employee: e, date: b.date, answers, author: author ? `${author.first_name} ${author.last_name}${author.job_title ? `, ${author.job_title}` : ''}` : null }));
      const title = `${t.label} du ${b.date.split('-').reverse().join('/')}`;
      const docId = storeDocument(req, e.id, 'entretien', b.date.slice(0, 7), title, buf);
      q.run("UPDATE documents SET action = 'sign', folder = 'Entretiens' WHERE id = ?", docId);
      // Entretien fait : légal → Suivi RH (historique des entretiens professionnels) ; règle de l'entreprise → échéancier
      if (['pro', 'bilan6'].includes(p.rule_id)) {
        insertRecord(c.id, e.id, { kind: 'interview', category: p.rule_id === 'pro' ? 'professionnel' : 'bilan6', title: t.label, date: b.date, document_id: docId,
          details: Object.entries(answers).map(([k, v]) => `${k} : ${v}`).join('\n') }, req.user.id);
      } else {
        q.run('INSERT INTO interviews (company_id, employee_id, rule_id, seq, done_date, note, created_by) VALUES (?,?,?,?,?,?,?)', c.id, e.id, p.rule_id, p.seq, b.date, 'Compte rendu dans le coffre-fort', req.user.id);
        insertRecord(c.id, e.id, { kind: 'interview', category: p.kind === 'annuel' ? 'annuel' : 'suivi', title: t.label, date: b.date, document_id: docId, details: null }, req.user.id);
      }
      q.run("UPDATE interview_preps SET status = 'termine', done_date = ?, document_id = ?, report_enc = ? WHERE id = ?", b.date, docId, encrypt(JSON.stringify({ sections: answers, date: b.date })), p.id);
      audit(req, 'entretien.compte_rendu', { prep: p.id, employee_id: e.id, document_id: docId });
      res.json({ ok: true, document_id: docId });
    } catch (err) { next(err); }
  });

  // ---------- Espace salarié ----------
  app.get('/api/me/entretiens', auth, (req, res) => {
    if (!req.user.employee_id) return res.json([]);
    res.json(q.all("SELECT * FROM interview_preps WHERE employee_id = ? ORDER BY (status = 'termine'), COALESCE(planned, created_at) DESC", req.user.employee_id).map((p) => {
      const a = dec(p.answers_enc);
      return { id: p.id, kind: p.kind, kind_label: P.KINDS[p.kind].label, planned: p.planned, message: p.message, status: p.status, shared_at: p.shared_at, done_date: p.done_date, document_id: p.document_id,
        questions: P.QUESTIONS[p.kind].map(([id, label, help]) => ({ id, label, help, answer: a[id] || '' })) };
    }));
  });
  app.put('/api/me/entretiens/:id', auth, (req, res) => {
    const p = q.get('SELECT * FROM interview_preps WHERE id = ? AND employee_id = ?', Number(req.params.id), req.user.employee_id || -1);
    if (!p) throw new HttpError(404, 'Préparation introuvable');
    if (p.shared_at) throw bad('Préparation déjà transmise : vous pourrez compléter de vive voix pendant l\'entretien');
    const b = req.body || {};
    const answers = Object.fromEntries(P.QUESTIONS[p.kind].map(([id]) => [id, String(b.answers?.[id] || '').slice(0, 3000)]));
    q.run('UPDATE interview_preps SET answers_enc = ? WHERE id = ?', encrypt(JSON.stringify(answers)), p.id);
    if (b.share) {
      q.run("UPDATE interview_preps SET shared_at = datetime('now'), status = CASE WHEN status = 'envoyee' THEN 'partagee' ELSE status END WHERE id = ?", p.id);
      const e = q.get('SELECT first_name, last_name FROM employees WHERE id = ?', p.employee_id);
      push.toRh(p.company_id, p.employee_id, { title: 'Préparation d\'entretien reçue', body: `${e.first_name} ${e.last_name} a préparé son ${P.KINDS[p.kind].label.toLowerCase()}`, url: '/#/entretiens', tag: 'entretien' });
      audit(req, 'entretien.preparation.partagee', { prep: p.id });
    }
    res.json({ ok: true, shared: Boolean(b.share) });
  });
}

module.exports = { register };
