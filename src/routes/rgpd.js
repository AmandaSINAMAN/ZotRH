'use strict';
// RGPD : registre des traitements pré-rempli (Excel) et durées de conservation appliquées chaque jour.
const ExcelJS = require('exceljs');
const R = require('../lib/rgpd');

function register(app, ctx) {
  const { q, auth, role, audit, noTimer } = ctx;
  const has = (sql, ...a) => { try { return Boolean(q.get(sql, ...a)); } catch { return false; } };

  app.get('/api/rgpd/registre.xlsx', auth, role('admin'), async (req, res, next) => {
    try {
      const c = q.get('SELECT * FROM companies WHERE id = ?', req.user.company_id);
      const rows = R.registre({
        assistant: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
        recrutement: has('SELECT 1 FROM job_offers WHERE company_id = ?', c.id) || has('SELECT 1 FROM candidates WHERE company_id = ?', c.id),
      });
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Registre des traitements');
      ws.addRow([`Registre des activités de traitement (article 30 du RGPD) — ${c.name}`]).font = { bold: true, size: 14 };
      ws.addRow([`Responsable du traitement : ${c.name}${c.siret ? `, SIRET ${c.siret}` : ''}${c.address ? `, ${c.address}` : ''}. Contact RGPD : [à compléter]. Établi le ${new Date().toLocaleDateString('fr-FR')} à partir de ZotRH : à relire et compléter.`]);
      ws.addRow([]);
      const head = ws.addRow(['Traitement', 'Finalités', 'Base légale', 'Personnes concernées', 'Données', 'Destinataires', 'Transferts hors UE', 'Durée de conservation', 'Mesures de sécurité']);
      head.font = { bold: true }; head.eachCell((x) => { x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFE7E9' } }; });
      for (const t of rows) ws.addRow([t.nom, t.finalite, t.base, t.personnes, t.donnees, t.destinataires, t.transfert, t.duree, t.securite]);
      ws.columns.forEach((col, i) => { col.width = [28, 40, 34, 24, 46, 40, 30, 40, 46][i]; });
      ws.eachRow((r, n) => { if (n > 3) r.alignment = { wrapText: true, vertical: 'top' }; });
      const st = wb.addWorksheet('Sous-traitants');
      st.addRow(['Sous-traitant', 'Rôle', 'Localisation', 'Garanties']).font = { bold: true };
      st.addRow(['OVH', 'Hébergement du serveur ZotRH', 'France', 'Contrat d\'hébergement et accord de traitement OVH']);
      st.addRow(['Brevo', 'Envoi des e-mails automatiques (si activé)', 'France / UE', 'Accord de traitement Brevo']);
      if (rows.some((t) => t.when === 'assistant')) st.addRow(['Anthropic', 'Assistant RH à intelligence artificielle', 'États-Unis', 'Accord de traitement Anthropic (clauses contractuelles types) — à joindre']);
      st.addRow(['[à compléter]', 'Expert-comptable, mutuelle, prévoyance, médecine du travail…', '', '']);
      st.columns.forEach((col, i) => { col.width = [22, 50, 18, 55][i]; });
      audit(req, 'rgpd.registre', {});
      res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .set('Content-Disposition', 'attachment; filename="registre-des-traitements.xlsx"').send(Buffer.from(await wb.xlsx.writeBuffer()));
    } catch (e) { next(e); }
  });

  /** Durées de conservation appliquées automatiquement : journaux techniques après 1 an. */
  function retention() {
    try { q.run("DELETE FROM audit_log WHERE at < datetime('now', '-1 year')"); } catch { /* table absente */ }
    try { q.run("DELETE FROM mail_log WHERE created_at < datetime('now', '-1 year')"); } catch { /* table absente */ }
    try { q.run("DELETE FROM import_log WHERE created_at < datetime('now', '-1 year')"); } catch { /* table absente */ }
  }
  if (!noTimer) { retention(); const t = setInterval(retention, 24 * 3600000); t.unref(); }
  return { retention };
}

module.exports = { register };
