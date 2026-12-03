'use strict';
const Logo = require('../lib/logo');
// Fin de contrat : calcul du solde de tout compte, éléments reportés sur le dernier bulletin, documents de sortie
// (certificat de travail, reçu pour solde de tout compte à signer) et liste des démarches.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const R = require('../lib/reunion');
const { MOTIFS, soldeDeToutCompte } = require('../lib/sortie');

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const fr = (d) => (d ? d.split('-').reverse().join('/') : '');
const euros = (n) => `${Number(n || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} €`;

function register(app, ctx) {
  const { q, db, auth, role, audit, bad, HttpError, ownEmployee, clock, storeDocument } = ctx;
  const today = () => R.localDate(clock());

  /** Période de paie qui contient une date (la période se termine le « jour de fin de période »). */
  const periodOf = (date, endDay) => {
    const [y, m, d] = date.split('-').map(Number);
    if (d <= (endDay || 31)) return `${y}-${String(m).padStart(2, '0')}`;
    const n = new Date(Date.UTC(y, m, 1)); return n.toISOString().slice(0, 7);
  };

  function inputs(e, exitDate) {
    const slips = q.all('SELECT period, data FROM payslips WHERE employee_id = ? ORDER BY period', e.id)
      .map((p) => { try { return { period: p.period, brut: JSON.parse(p.data).brut || 0 }; } catch { return { period: p.period, brut: 0 }; } })
      .filter((p) => p.period >= e.start_date.slice(0, 7) && p.period <= exitDate.slice(0, 7));
    const months = (Number(exitDate.slice(0, 4)) - Number(e.start_date.slice(0, 4))) * 12 + Number(exitDate.slice(5, 7)) - Number(e.start_date.slice(5, 7)) + 1;
    return { monthlyGross: slips.map((p) => p.brut), contractGross: slips.length >= months ? slips.reduce((s, p) => s + p.brut, 0) : null, known: slips.length, months };
  }

  app.get('/api/sortie/motifs', auth, role('admin'), (req, res) => res.json(Object.fromEntries(Object.entries(MOTIFS).map(([k, v]) => [k, v.label]))));

  app.post('/api/sortie/:id/preview', auth, role('admin'), (req, res) => {
    const e = ownEmployee(req, req.params.id), b = req.body || {};
    if (!isDate(b.exit_date)) throw bad('Date de fin du contrat invalide');
    if (b.exit_date < e.start_date) throw bad("La date de fin précède la date d'entrée");
    if (!MOTIFS[b.motif]) throw bad('Motif inconnu');
    const inp = inputs(e, b.exit_date);
    const s = soldeDeToutCompte({ employee: e, exit_date: b.exit_date, motif: b.motif, monthlyGross: inp.monthlyGross, contractGross: inp.contractGross,
      noticeMonthsPaid: Number(b.notice_months_paid || 0), precariteRate: b.precarite_rate === undefined || b.precarite_rate === '' ? 10 : Number(b.precarite_rate) });
    res.json({ ...s, employee: { name: `${e.first_name} ${String(e.last_name).toUpperCase()}`, start_date: e.start_date, contract_type: e.contract_type, cp_days: e.leave_balance_days },
      payslips_known: inp.known, months: inp.months });
  });

  async function pdfDoc(title, c, body) {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const safe = (t) => String(t ?? '').replace(/[–—]/g, '-').replace(/[’]/g, "'").replace(/[^\x20-\x7E -ÿ€]/g, '');
    const page = pdf.addPage([595, 842]);
    let y = 790;
    const text = (t, o = {}) => {
      const size = o.size || 10.5, f = o.bold ? bold : font, maxW = 495;
      const words = safe(t).split(' '); let line = '';
      const flush = () => { page.drawText(line, { x: o.x || 50, y, size, font: f, color: o.color || rgb(0.1, 0.1, 0.1) }); y -= size * 1.5; line = ''; };
      for (const w of words) { const t2 = line ? `${line} ${w}` : w; if (f.widthOfTextAtSize(t2, size) > maxW && line) { flush(); line = w; } else line = t2; }
      if (line) flush();
    };
    text(c.name, { bold: true, size: 12 }); if (c.address) text(c.address, { size: 9.5 }); if (c.siret) text(`SIRET ${c.siret}`, { size: 9.5 });
    y -= 20; text(title, { bold: true, size: 16, color: rgb(0.45, 0.09, 0.16) }); y -= 10;
    body(text, () => { y -= 10; });
    return Buffer.from(await pdf.save());
  }

  app.post('/api/sortie/:id/apply', auth, role('admin'), async (req, res, next) => {
    try {
      const e = ownEmployee(req, req.params.id), b = req.body || {};
      if (!isDate(b.exit_date) || b.exit_date < e.start_date) throw bad('Date de fin du contrat invalide');
      if (!MOTIFS[b.motif]) throw bad('Motif inconnu');
      const lines = (Array.isArray(b.lines) ? b.lines : []).map((l) => ({ code: String(l.code || ''), label: String(l.label || '').slice(0, 120), amount: Math.round(Number(l.amount) * 100) / 100 }))
        .filter((l) => ['icp', 'indemnite_precarite', 'indemnite_rupture', 'preavis'].includes(l.code) && Number.isFinite(l.amount) && l.amount > 0);
      const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
      const period = periodOf(b.exit_date, c.period_end_day);
      const motif = MOTIFS[b.motif].label;
      db.exec('BEGIN');
      try {
        q.run(`UPDATE employees SET exit_date = ?, exit_reason = ?, end_date = ?, leave_balance_days = 0, active = CASE WHEN ? < ? THEN 0 ELSE active END WHERE id = ?`,
          b.exit_date, motif, b.exit_date, b.exit_date, today(), e.id);
        // Matériel à récupérer, accès à fermer (comme au départ enregistré dans le Suivi RH)
        q.run("UPDATE employee_records SET status = 'a_restituer', updated_at = datetime('now') WHERE employee_id = ? AND kind = 'equipment' AND (status IS NULL OR status = 'remis')", e.id);
        q.run("UPDATE employee_records SET status = 'a_fermer', updated_at = datetime('now') WHERE employee_id = ? AND kind = 'access' AND status = 'ouvert'", e.id);
        // Sommes de fin de contrat : reportées sur le dernier bulletin (préparation de la paie du mois de sortie)
        q.run("DELETE FROM var_items WHERE employee_id = ? AND period = ? AND kind IN ('icp','indemnite_precarite','indemnite_rupture','preavis')", e.id, period);
        for (const l of lines) {
          q.run('INSERT INTO var_items (company_id, employee_id, period, kind, label, value, comment, created_by) VALUES (?,?,?,?,?,?,?,?)',
            c.id, e.id, period, l.code, l.label, l.amount, 'Fin de contrat', req.user.id);
        }
        q.run('INSERT INTO exits (company_id, employee_id, exit_date, motif, data, created_by) VALUES (?,?,?,?,?,?)', c.id, e.id, b.exit_date, b.motif, JSON.stringify({ lines }), req.user.id);
        db.exec('COMMIT');
      } catch (err) { db.exec('ROLLBACK'); throw err; }

      // Certificat de travail (art. L1234-19) et reçu pour solde de tout compte (art. L1234-20), dans le coffre-fort
      const name = `${e.first_name} ${e.last_name.toUpperCase()}`;
      const cert = await Logo.apply(c.id, await pdfDoc('Certificat de travail', c, (t, gap) => {
        t(`Je soussigné(e), représentant de la société ${c.name}, certifie que ${name} a été employé(e) du ${fr(e.start_date)} au ${fr(b.exit_date)}, en qualité de ${e.job_title || 'salarié(e)'}.`);
        gap(); t(`${e.first_name} ${e.last_name} quitte l'entreprise libre de tout engagement.`);
        gap(); t("Maintien des garanties santé et prévoyance (portabilité) : si vous êtes indemnisé(e) par France Travail, vous pouvez conserver gratuitement les garanties de la mutuelle et de la prévoyance de l'entreprise, pendant la durée de l'indemnisation et au plus 12 mois.");
        gap(); t(`Fait pour servir et valoir ce que de droit, le ${fr(today())}.`); gap(); t("Signature de l'employeur :");
      }));
      const recu = await Logo.apply(c.id, await pdfDoc('Reçu pour solde de tout compte', c, (t, gap) => {
        t(`Je soussigné(e) ${name}, reconnais avoir reçu de la société ${c.name}, pour solde de tout compte, en paiement des salaires, accessoires du salaire et indemnités de toute nature dus au titre de l'exécution et de la cessation de mon contrat de travail (fin le ${fr(b.exit_date)}, motif : ${motif}), les sommes suivantes :`);
        gap();
        t('- Salaire du dernier mois et éléments de paie : selon le dernier bulletin de paie');
        for (const l of lines) t(`- ${l.label} : ${euros(l.amount)} (montant brut)`);
        gap(); t(`Total des indemnités de fin de contrat : ${euros(lines.reduce((s, l) => s + l.amount, 0))} brut, versées avec le dernier salaire.`);
        gap(); t('Ce reçu peut être dénoncé dans les six mois qui suivent sa signature, délai au-delà duquel il devient libératoire pour l\'employeur pour les sommes qui y sont mentionnées.');
        gap(); t(`Fait le ${fr(today())}, en deux exemplaires. Signature du salarié, précédée de la mention « pour solde de tout compte » :`);
      }));
      storeDocument(req, e.id, 'fin_contrat', period, `Certificat de travail - ${e.first_name} ${e.last_name}`, cert);
      const recuId = storeDocument(req, e.id, 'fin_contrat', period, `Reçu pour solde de tout compte - ${e.first_name} ${e.last_name}`, recu);
      q.run("UPDATE documents SET action = 'sign', folder = 'Contrats et avenants/Fin de contrat' WHERE id = ?", recuId);
      q.run("UPDATE documents SET folder = 'Contrats et avenants/Fin de contrat' WHERE employee_id = ? AND kind = 'fin_contrat' AND folder IS NULL", e.id);
      audit(req, 'sortie.apply', { employee_id: e.id, motif: b.motif, exit_date: b.exit_date, total: lines.reduce((s, l) => s + l.amount, 0) });

      const held = q.get("SELECT COUNT(*) AS n FROM employee_records WHERE employee_id = ? AND kind = 'equipment' AND status = 'a_restituer'", e.id).n;
      const access = q.get("SELECT COUNT(*) AS n FROM employee_records WHERE employee_id = ? AND kind = 'access' AND status = 'a_fermer'", e.id).n;
      res.json({ period, checklist: [
        { done: true, text: `Sommes de fin de contrat reportées sur le bulletin de ${period} (Préparation de la paie)` },
        { done: true, text: 'Solde de congés payés remis à zéro (indemnité compensatrice versée)' },
        { done: true, text: 'Certificat de travail déposé dans son coffre-fort' },
        { done: false, text: 'Reçu pour solde de tout compte : à signer par le salarié dans son coffre-fort (ou en papier, en deux exemplaires)' },
        { done: false, text: 'Signalement DSN de fin de contrat : c\'est ce qui produit l\'attestation France Travail. ZotRH prépare le fichier (bouton ci-dessous), à contrôler avec DSN-VAL puis déposer sur net-entreprises dès la sortie.' },
        { done: false, text: 'Mutuelle et prévoyance : informer l\'organisme de la sortie et le salarié de la portabilité' },
        { done: false, text: held ? `Récupérer le matériel remis (${held} élément(s)) : RH › Matériel` : 'Aucun matériel remis à récupérer' },
        { done: !access, text: access ? `Fermer les accès aux outils (${access}) : Suivi RH` : 'Aucun accès à fermer' },
        { done: false, text: 'Remettre le dernier bulletin de paie avec les documents de fin de contrat' },
      ] });
    } catch (err) { next(err); }
  });
}

module.exports = { register };
