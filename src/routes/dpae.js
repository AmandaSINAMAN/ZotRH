'use strict';
const { isIntern } = require('../lib/stage');
// Déclaration préalable à l'embauche (DPAE) : ZotRH ne peut pas la transmettre à l'Urssaf à votre place
// (service réservé aux comptes net-entreprises / urssaf.fr). Il prépare toutes les informations à recopier,
// ouvre le site officiel, puis garde la date, le numéro et l'accusé de réception.
// À faire au plus tôt 8 jours avant l'embauche et au plus tard juste avant la prise de poste (art. L1221-10 et R1221-5).

const R = require('../lib/reunion');
const { decrypt } = require('../lib/secret');

const LINKS = [
  { label: 'net-entreprises.fr (rubrique DPAE)', url: 'https://www.net-entreprises.fr/' },
  { label: 'urssaf.fr (espace employeur)', url: 'https://www.urssaf.fr/' },
];
const CT = { CDI: 'Contrat à durée indéterminée (CDI)', CDD: 'Contrat à durée déterminée (CDD)', APPRENTISSAGE: "Contrat d'apprentissage", STAGE: 'Stage (pas de DPAE)' };
const fr = (d) => (d ? d.split('-').reverse().join('/') : '');

function register(app, ctx) {
  const { q, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument } = ctx;
  for (const col of ['dpae_done_at TEXT', 'dpae_ref TEXT', 'dpae_doc_id INTEGER', 'dpae_hour TEXT']) { try { q.run(`ALTER TABLE employees ADD COLUMN ${col}`); } catch { /* déjà présente */ } }
  const today = () => R.localDate(clock());

  function prepare(req, e) {
    const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
    let id = {}; try { id = e.dsn_identity_enc ? JSON.parse(decrypt(e.dsn_identity_enc)) : {}; } catch { id = {}; }
    const ct = q.get("SELECT data_enc, kind FROM contracts WHERE employee_id = ? AND kind != 'avenant' AND status != 'cancelled' ORDER BY id DESC LIMIT 1", e.id);
    let d = {}; try { d = ct ? JSON.parse(decrypt(ct.data_enc)) : {}; } catch { d = {}; }
    const site = e.site_id ? q.get('SELECT * FROM sites WHERE id = ?', e.site_id) : null;
    const essai = d.essai ? `${d.essai} ${d.essai_unite || 'mois'}` : '';
    const f = (group, label, value, hint) => ({ group, label, value: value == null ? '' : String(value), missing: value == null || value === '', hint: hint || null });
    const fields = [
      f('Employeur', 'Raison sociale', c.name), f('Employeur', 'SIRET de l\'établissement', site?.siret || c.siret), f('Employeur', 'Code APE (NAF)', c.ape, 'Paie › Paramètres de paie'),
      f('Employeur', 'Adresse de l\'établissement', site?.address || c.address),
      f('Salarié', 'Nom de naissance', id.birth_name || e.last_name), f('Salarié', 'Nom d\'usage', id.usage_name || ''), f('Salarié', 'Prénoms', id.first_names || e.first_name),
      f('Salarié', 'Sexe', id.sex || (d.civilite === 'Mme' ? 'F' : d.civilite === 'M' ? 'M' : ''), 'Identité DSN du salarié'),
      f('Salarié', 'N° de sécurité sociale', id.nir ? `${id.nir.slice(0, 1)} ${id.nir.slice(1, 3)} ${id.nir.slice(3, 5)} ${id.nir.slice(5, 7)} ${id.nir.slice(7, 10)} ${id.nir.slice(10, 13)} ${id.nir.slice(13)}` : '', 'facultatif s\'il n\'est pas connu ; Paie › DSN › identité'),
      f('Salarié', 'Date de naissance', fr(id.birth_date || e.birth_date || d.naissance)), f('Salarié', 'Lieu de naissance', id.birth_place || d.lieu_naissance, 'commune (département)'),
      f('Salarié', 'Nationalité', d.nationalite || ''),
      f('Embauche', 'Date d\'embauche', fr(e.start_date)), f('Embauche', 'Heure d\'embauche', e.dpae_hour || '', 'heure de prise de poste du premier jour'),
      f('Embauche', 'Nature du contrat', CT[e.contract_type] || e.contract_type), f('Embauche', 'Date de fin (CDD)', e.contract_type === 'CDD' || e.contract_type === 'APPRENTISSAGE' ? fr(e.end_date) : 'sans objet'),
      f('Embauche', 'Durée de la période d\'essai', essai || '', 'selon le contrat'), f('Embauche', 'Emploi', e.job_title),
      f('Embauche', 'Service de prévention et de santé au travail', c.health_service || '', 'votre service de santé au travail interentreprises'),
    ];
    const due = e.start_date;
    return { fields, links: LINKS, due, earliest: R.addDays(e.start_date, -8), stagiaire: e.contract_type === 'STAGE',
      status: { done_at: e.dpae_done_at || null, reference: e.dpae_ref || null, document_id: e.dpae_doc_id || null },
      late: !e.dpae_done_at && !isIntern(e) && e.start_date <= today() };
  }

  app.get('/api/employees/:id/dpae', auth, role('admin'), (req, res) => res.json(prepare(req, ownEmployee(req, req.params.id))));
  app.put('/api/employees/:id/dpae', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id), b = req.body || {};
    if (b.hour !== undefined) {
      if (b.hour && !/^\d{2}:\d{2}$/.test(b.hour)) throw bad('Heure invalide (HH:MM)');
      q.run('UPDATE employees SET dpae_hour = ? WHERE id = ?', b.hour || null, e.id);
    }
    if (b.health_service !== undefined) q.run('UPDATE companies SET health_service = ? WHERE id = ?', String(b.health_service || '').slice(0, 160) || null, req.user.company_id);
    if (b.done_at !== undefined) {
      if (b.done_at && !/^\d{4}-\d{2}-\d{2}$/.test(b.done_at)) throw bad('Date de la DPAE invalide');
      if (b.done_at && b.done_at > today()) throw bad('La date de la DPAE ne peut pas être dans le futur');
      q.run('UPDATE employees SET dpae_done_at = ?, dpae_ref = ? WHERE id = ?', b.done_at || null, b.done_at ? String(b.reference || '').slice(0, 40) || null : null, e.id);
      audit(req, 'dpae.done', { employee_id: e.id, date: b.done_at || null });
    }
    res.json(prepare(req, ownEmployee(req, e.id)));
  });
  // Accusé de réception de la DPAE (PDF ou photo) : rangé dans le coffre-fort, dossier « Embauche »
  app.post('/api/employees/:id/dpae/accuse', auth, role('admin'), require('express').raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: '10mb' }), async (req, res, next) => {
    try {
      const e = ownEmployee(req, req.params.id);
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Fichier attendu : PDF ou photo');
      let pdf; try { pdf = await require('./mutuelle').toPdf(req.body, req.get('content-type').split(';')[0]); } catch { throw bad('Fichier illisible'); }
      const docId = storeDocument(req, e.id, 'attestation', (e.start_date || today()).slice(0, 7), `Accusé de réception DPAE - ${e.first_name} ${e.last_name}`, pdf, { notify: false });
      q.run("UPDATE documents SET folder = 'Embauche', first_viewed_at = datetime('now') WHERE id = ?", docId);
      q.run('UPDATE employees SET dpae_doc_id = ?, dpae_done_at = COALESCE(dpae_done_at, ?) WHERE id = ?', docId, today(), e.id);
      audit(req, 'dpae.accuse', { employee_id: e.id, document_id: docId });
      res.json(prepare(req, ownEmployee(req, e.id)));
    } catch (err) { next(err); }
  });

  /** Embauches imminentes ou récentes sans DPAE enregistrée ni rangée dans le dossier du salarié (hors fiche du créateur du compte, datée du jour de l'inscription). */
  function missing(companyId) {
    const t = today();
    return q.all(`SELECT id, first_name, last_name, start_date FROM employees WHERE company_id = ? AND active = 1 AND COALESCE(hors_effectif, 0) = 0
      AND dpae_done_at IS NULL AND contract_type != 'STAGE' AND start_date BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.employee_id = employees.id AND (d.kind = 'dpae' OR lower(d.title) LIKE '%dpae%' OR lower(COALESCE(d.original_name, '')) LIKE '%dpae%'))
      AND id NOT IN (SELECT u.employee_id FROM users u JOIN companies c ON c.owner_user_id = u.id WHERE c.id = ? AND u.employee_id IS NOT NULL)
      ORDER BY start_date`, companyId, R.addDays(t, -30), R.addDays(t, 8), companyId);
  }
  return { missing };
}

module.exports = { register };
