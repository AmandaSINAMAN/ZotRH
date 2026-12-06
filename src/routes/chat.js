'use strict';
// Assistant RH de l'espace salarié, propulsé par Claude (API Messages d'Anthropic).
// - Les outils ne lisent que les données du salarié connecté (et des informations non sensibles de la
//   structure) : l'assistant ne peut ni consulter un collègue ni modifier quoi que ce soit.
// - La conversation n'est pas conservée par ZotRH : elle vit dans le navigateur et est renvoyée à chaque question.
// - Clé : variable d'environnement ANTHROPIC_API_KEY (ou profil `ant auth login`). Sans clé, l'assistant est désactivé.

const R = require('../lib/reunion');
const { pairPunches } = require('../lib/timesheet');

const MODEL = 'claude-sonnet-5-5'; // très bon pour l'assistant, environ 2 fois moins cher qu'Opus
const MAX_TURNS = 30, MAX_TOOL_ROUNDS = 6;

const TOOLS = [
  { name: 'mes_conges', description: 'Solde de congés payés du salarié, CP acquis récemment, demandes en cours et compteur de repos compensateur.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'mon_planning', description: 'Créneaux de travail publiés du salarié pour une semaine (lundi à dimanche).', input_schema: { type: 'object', properties: { semaine: { type: 'string', description: 'Une date de la semaine voulue, AAAA-MM-JJ. Par défaut : semaine en cours.' } }, required: [], additionalProperties: false } },
  { name: 'mon_temps', description: 'Heures badgées par le salarié sur les dernières semaines et retards ou dépassements à justifier.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'mes_documents', description: 'Documents du coffre-fort du salarié (bulletins, contrat, attestations) et ceux qui attendent sa signature ou son accusé de réception.', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'mon_bulletin', description: 'Résumé du bulletin de paie validé du salarié pour un mois : brut, cotisations, net, impôt prélevé.', input_schema: { type: 'object', properties: { mois: { type: 'string', description: 'Mois AAAA-MM' } }, required: ['mois'], additionalProperties: false } },
  { name: 'regles_entreprise', description: "Règles de l'entreprise : convention collective, heures sup (payées ou en repos), mode de pointage, tolérance de retard, acquisition des CP, jours fériés à venir.", input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'qui_est_absent', description: 'Collègues absents sur une période (noms et dates seulement, jamais le motif).', input_schema: { type: 'object', properties: { du: { type: 'string', description: 'AAAA-MM-JJ' }, au: { type: 'string', description: 'AAAA-MM-JJ' } }, required: [], additionalProperties: false } },
  { name: 'collegue_disponible', description: "Disponibilité d'un collègue aujourd'hui ou à une date : absent ou non (jamais le motif), créneaux de travail publiés, coordonnées professionnelles. Pour savoir si on peut l'appeler.", input_schema: { type: 'object', properties: { nom: { type: 'string', description: 'Prénom et/ou nom du collègue' }, date: { type: 'string', description: "AAAA-MM-JJ. Par défaut : aujourd'hui." } }, required: ['nom'], additionalProperties: false } },
  { name: 'actualites', description: "Dernières actualités RH et paie suivies par ZotRH : repères de paie (SMIC, plafond de la Sécurité sociale), convention collective, Service-Public.fr et sources choisies par l'entreprise.", input_schema: { type: 'object', properties: { theme: { type: 'string', enum: ['paie', 'contrats', 'temps', 'formation', 'sante', 'aides', 'outremer', 'declarations', 'protection', 'rupture', 'tout'], description: 'Thème. Par défaut : tout.' } }, required: [], additionalProperties: false } },
  { name: 'chiffres_entreprise', description: "Chiffres de l'entreprise (ou de chaque société du groupe) : effectif, équivalents temps plein, apprentis, effectif par établissement, contrats qui finissent dans les 45 jours, départs sur 12 mois, demandes en attente, visites médicales à prévoir, totaux de la dernière paie validée (brut, net, coût employeur), niveau d'alerte cyclonique. Réservé à l'administrateur et au gérant. Aucun nom.", input_schema: { type: 'object', properties: {}, additionalProperties: false } },
].map((t) => ({ ...t, strict: true }));
const PERSONAL = new Set(['mes_conges', 'mon_planning', 'mon_temps', 'mes_documents', 'mon_bulletin']);

const SYSTEM = `Tu es l'assistant RH de ZotRH, le logiciel RH utilisé par l'entreprise du salarié, à La Réunion.
Tu réponds en français, simplement, avec chaleur et sans jargon, en quelques phrases. Tu tutoies seulement si le salarié te tutoie.
Pour toute question sur la situation personnelle du salarié (congés, planning, heures, documents, bulletin), utilise d'abord les outils : ne devine jamais un chiffre.
Tu ne vois que les données personnelles de la personne connectée. Sur un collègue, tu peux seulement dire s'il est absent ou non (jamais pourquoi), ses créneaux de travail publiés et ses coordonnées professionnelles, avec l'outil collegue_disponible. Pour tout le reste (salaire, motif d'absence, dossier), explique poliment que tu n'y as pas accès.
L'administrateur et le gérant peuvent demander les chiffres de l'entreprise (effectif, établissements, échéances, dernière paie) : utilise l'outil chiffres_entreprise, qui ne donne que des totaux. Le gérant ne peut rien modifier : pour le détail, oriente-le vers l'administrateur.
Pour l'actualité de la paie ou des RH, utilise l'outil actualites et cite la source et la date ; ne complète jamais avec tes propres connaissances comme si c'était une nouveauté.
Tu ne peux rien modifier : pour poser un congé, badger, signer ou justifier un retard, indique l'écran de ZotRH à utiliser : Badger, Mon temps, Congés et absences, Coffre-fort (documents et signatures), Planning, Actualités, Organigramme.
Pour le droit du travail, donne les principes généraux en précisant qu'ils peuvent dépendre de la convention collective ou d'un accord d'entreprise, et oriente vers le service RH pour toute situation particulière, conflit, santé ou sanction.
N'invente jamais de règle de l'entreprise : si l'outil regles_entreprise ne répond pas, dis que l'information n'est pas disponible.`;

function register(app, ctx) {
  const { q, auth, audit, bad, HttpError, clock, anthropic } = ctx;
  let client = null;
  const getClient = () => {
    if (anthropic) return anthropic; // client injecté (tests)
    const o = require('../lib/aikey').aiClientOptions();
    if (!o) return null;
    if (!client) { const A = require('@anthropic-ai/sdk'); client = new (A.default || A)(o); }
    return client;
  };

  /** Exécute un outil pour le salarié connecté ; renvoie un objet JSON. */
  async function runTool(req, name, input) {
    const empId = req.user.employee_id, companyId = req.user.company_id;
    const today = R.localDate(clock());
    const e = q.get('SELECT * FROM employees WHERE id = ? AND company_id = ?', empId, companyId);
    if (name === 'actualites') {
      const list = req.app.locals.actualites;
      if (!list) return { erreur: 'Actualités indisponibles' };
      const r = await list(req);
      const th = input.theme && input.theme !== 'tout' ? input.theme : null;
      return { actualites: r.items.filter((x) => !th || (x.themes || []).includes(th)).slice(0, 10)
        .map((x) => ({ titre: x.title, resume: x.summary || undefined, source: x.source, date: x.date ? x.date.slice(0, 10) : undefined, lien: x.link || undefined })),
        remarque: "Toutes les actualités sont dans l'écran Actualités." };
    }
    if (name === 'chiffres_entreprise') {
      const f = req.app.locals.companyFigures && req.app.locals.companyFigures(req);
      if (!f) return { erreur: "Ces chiffres sont réservés à l'administrateur et au gérant" };
      return { date: today, societes: f.map((c) => ({ societe: c.name, effectif: c.headcount, etp: c.etp, apprentis: c.apprentices, etablissements: c.site_list.map((x) => ({ nom: x.name, siret: x.siret, effectif: x.headcount })),
        contrats_finissant_sous_45_jours: c.ending_detail, departs_12_mois: c.departures_12m, conges_en_attente: c.pending_leaves, demandes_heures_en_attente: c.pending_time,
        visites_medicales_a_prevoir: c.medical_todo, derniere_paie: c.payroll ? { mois: c.payroll.period, brut: c.payroll.gross, net: c.payroll.net, cout_employeur: c.payroll.cost } : 'aucune paie validée dans ZotRH', alerte_cyclonique: c.cyclone_level || 'aucune' })),
        remarque: "Le détail est dans Indicateurs (administrateur) ou Groupe et gérant." };
    }
    if (name === 'collegue_disponible') {
      const d = /^\d{4}-\d{2}-\d{2}$/.test(input.date || '') ? input.date : today;
      const words = String(input.nom || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[\s-]+/).filter((w) => w.length >= 2).slice(0, 4);
      if (!words.length) return { erreur: 'Indiquez un prénom ou un nom' };
      const norm = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const found = q.all('SELECT id, first_name, last_name, job_title, phone_pro, email_pro FROM employees WHERE company_id = ? AND active = 1', companyId)
        .filter((x) => { const full = norm(`${x.first_name} ${x.last_name}`).split(/[\s-]+/); return words.every((w) => full.some((f) => f.startsWith(w))); });
      if (!found.length) return { erreur: `Aucun collègue trouvé pour « ${input.nom} »` };
      if (found.length > 5) return { erreur: 'Trop de personnes correspondent : précisez le nom' };
      return { date: d, collegues: found.map((x) => {
        const leave = q.get("SELECT end_date FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ? ORDER BY end_date DESC", x.id, d, d);
        const sick = q.get("SELECT end_date FROM sick_leaves WHERE employee_id = ? AND status = 'confirmed' AND start_date <= ? AND end_date >= ? ORDER BY end_date DESC", x.id, d, d);
        const until = [leave?.end_date, sick?.end_date].filter(Boolean).sort().pop();
        const shifts = until ? [] : q.all('SELECT start_time AS debut, end_time AS fin, label AS objet FROM shifts WHERE employee_id = ? AND published = 1 AND date = ? ORDER BY start_time', x.id, d);
        return { nom: `${x.first_name} ${x.last_name}`, poste: x.job_title || undefined,
          statut: until ? `absent jusqu'au ${until} inclus` : shifts.length ? 'au travail selon le planning' : 'pas de créneau publié ce jour (planning non renseigné, ou jour non travaillé)',
          creneaux: shifts, telephone_pro: x.phone_pro || undefined, email_pro: x.email_pro || undefined };
      }) };
    }
    if (!e) return { erreur: PERSONAL.has(name) ? 'Ce compte n\'est pas rattaché à une fiche salarié : pas de données personnelles' : 'Aucun dossier salarié associé à ce compte' };
    const c = require('../lib/timepolicy').forEmployee(q.get('SELECT * FROM companies WHERE id = ?', companyId), e);
    switch (name) {
      case 'mes_conges': {
        const pending = q.all("SELECT type, start_date, end_date, days, hours FROM leave_requests WHERE employee_id = ? AND status = 'pending'", e.id);
        const acc = q.all('SELECT period, days FROM leave_accruals WHERE employee_id = ? ORDER BY period DESC LIMIT 3', e.id);
        const adj = q.get('SELECT COALESCE(SUM(minutes),0) AS m FROM rcc_adjustments WHERE employee_id = ?', e.id).m;
        return { solde_cp_jours_ouvrables: e.leave_balance_days, cp_acquis_recents: acc, demandes_en_attente: pending,
          heures_sup: c.overtime_mode === 'rcc' ? 'converties en repos compensateur' : 'payées', ajustements_compteur_repos_minutes: adj,
          remarque: 'Le compteur de repos détaillé est dans « Mon temps ».' };
      }
      case 'mon_planning': {
        const d = /^\d{4}-\d{2}-\d{2}$/.test(input.semaine || '') ? input.semaine : today;
        const dow = new Date(d + 'T00:00:00Z').getUTCDay();
        const start = R.addDays(d, dow === 0 ? -6 : 1 - dow);
        return { semaine_du: start, creneaux: q.all(`SELECT date, start_time AS debut, end_time AS fin, break_minutes AS pause_minutes, label AS objet, address AS lieu
          FROM shifts WHERE employee_id = ? AND published = 1 AND date BETWEEN ? AND ? ORDER BY date, start_time`, e.id, start, R.addDays(start, 6)) };
      }
      case 'mon_temps': {
        const from = R.addDays(today, -27);
        const punches = q.all('SELECT * FROM punches WHERE employee_id = ? AND ts >= ? ORDER BY ts', e.id, new Date(from + 'T00:00:00+04:00').toISOString());
        const { intervals } = pairPunches(punches);
        const byWeek = {};
        for (const i of intervals) { const dd = new Date(i.date + 'T00:00:00Z').getUTCDay(); const w = R.addDays(i.date, dd === 0 ? -6 : 1 - dd); byWeek[w] = (byWeek[w] || 0) + i.minutes; }
        return { contrat_heures_semaine: e.weekly_hours, heures_par_semaine: Object.fromEntries(Object.entries(byWeek).map(([w, m]) => [w, Math.round(m / 6) / 10])),
          a_justifier: q.all("SELECT date, kind AS type, minutes FROM time_requests WHERE employee_id = ? AND status = 'to_justify'", e.id) };
      }
      case 'mes_documents':
        return { documents: q.all(`SELECT title AS titre, kind AS type, period AS mois, uploaded_at AS depose_le,
          CASE WHEN action IS NULL THEN 'aucune action' WHEN action_done_at IS NULL THEN 'en attente de ' || CASE action WHEN 'sign' THEN 'signature' ELSE 'accusé de réception' END ELSE 'fait' END AS statut
          FROM documents WHERE employee_id = ? AND COALESCE(hr_only, 0) = 0 ORDER BY uploaded_at DESC LIMIT 40`, e.id) };
      case 'mon_bulletin': {
        if (!/^\d{4}-\d{2}$/.test(input.mois || '')) return { erreur: 'Mois attendu au format AAAA-MM' };
        const p = q.get("SELECT data FROM payslips WHERE employee_id = ? AND period = ? AND status = 'validated'", e.id, input.mois);
        if (!p) return { erreur: `Pas de bulletin validé par ZotRH pour ${input.mois}. Les bulletins sont aussi dans le coffre-fort.` };
        const s = JSON.parse(p.data);
        return { mois: input.mois, brut: s.brut, cotisations_salariales: s.totals.employee, net_avant_impot: s.totals.net_before_tax, impot_preleve: s.totals.pas, taux_impot: s.totals.pas_rate, net_paye: s.totals.net_paid, elements: s.gross.map((g) => `${g.label} : ${g.amount} €`) };
      }
      case 'regles_entreprise': {
        const hol = Object.entries(R.holidays(Number(today.slice(0, 4)))).concat(Object.entries(R.holidays(Number(today.slice(0, 4)) + 1))).filter(([d]) => d >= today).slice(0, 4);
        return { convention_collective: c.idcc ? `IDCC ${c.idcc}${c.idcc === '1516' ? ' (organismes de formation)' : ''}` : 'non renseignée',
          heures_sup: c.overtime_mode === 'rcc' ? `converties en repos compensateur (1 h à 25 % = 1 h 15)${c.rcc_max_hours_year ? `, dans la limite de ${c.rcc_max_hours_year} h par an` : ''}` : 'payées avec majoration',
          heures_sup_sans_accord: c.overtime_allowed ? 'autorisées' : "non autorisées : demander l'accord pour commencer avant ou finir après le planning",
          mode_pointage: c.punch_mode === 'free' ? 'planning libre, validé en fin de mois' : 'chaque écart est validé par le responsable',
          tolerance_retard_minutes: c.punch_tolerance_min, cp: `${c.cp_per_month} jours ouvrables acquis par mois, ajoutés automatiquement`,
          prochains_jours_feries: hol.map(([d, n]) => `${d} : ${n}`) };
      }
      case 'qui_est_absent': {
        const from = /^\d{4}-\d{2}-\d{2}$/.test(input.du || '') ? input.du : today;
        const to = /^\d{4}-\d{2}-\d{2}$/.test(input.au || '') ? input.au : R.addDays(from, 14);
        return { absents: q.all(`SELECT e.first_name || ' ' || e.last_name AS nom, l.start_date AS du, l.end_date AS au FROM leave_requests l JOIN employees e ON e.id = l.employee_id
          WHERE l.company_id = ? AND l.status = 'approved' AND e.active = 1 AND l.end_date >= ? AND l.start_date <= ? ORDER BY l.start_date`, companyId, from, to) };
      }
      default: return { erreur: 'Outil inconnu' };
    }
  }

  app.get('/api/chat/status', auth, (req, res) => res.json({ enabled: Boolean(getClient()), model: MODEL }));

  app.post('/api/chat', auth, async (req, res, next) => {
    try {
      const api = getClient();
      if (!api) throw new HttpError(503, "L'assistant n'est pas encore activé pour votre entreprise.");
      const history = (req.body || {}).messages;
      if (!Array.isArray(history) || !history.length || history.length > MAX_TURNS) throw bad('Conversation invalide');
      // Seuls des messages texte venant du navigateur sont acceptés
      const messages = history.map((m) => {
        if (!['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim()) throw bad('Message invalide');
        return { role: m.role, content: m.content.slice(0, 4000) };
      });
      if (messages[0].role !== 'user' || messages[messages.length - 1].role !== 'user') throw bad('La conversation doit commencer et finir par une question');
      const e = req.user.employee_id ? q.get('SELECT first_name FROM employees WHERE id = ?', req.user.employee_id) : null;
      const c = q.get('SELECT name FROM companies WHERE id = ?', req.user.company_id);
      const figures = req.app.locals.canSeeFigures ? req.app.locals.canSeeFigures(req) : false;
      const system = [
        { type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: `Personne connectée : ${e?.first_name || ''} (${{ admin: 'administrateur RH', gerant: 'gérant (lecture seule)', manager: 'responsable d\'équipe', employee: 'salarié' }[figures && req.user.role !== 'admin' ? 'gerant' : req.user.role] || 'salarié'}). Entreprise : ${c.name}. Date du jour (La Réunion) : ${R.localDate(clock())}.` },
      ];
      const tools = TOOLS.filter((t) => t.name !== 'chiffres_entreprise' || figures);
      let response, rounds = 0;
      const used = [];
      for (;;) {
        response = await api.beta.messages.create({
          model: MODEL, max_tokens: 4000, system, tools, messages,
          output_config: { effort: 'low' },
          betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        });
        if (response.stop_reason !== 'tool_use' || ++rounds > MAX_TOOL_ROUNDS) break;
        messages.push({ role: 'assistant', content: response.content });
        const results = [];
        for (const block of response.content) {
          if (block.type !== 'tool_use') continue;
          used.push(block.name);
          let out;
          try { out = await runTool(req, block.name, block.input || {}); } catch { out = { erreur: 'Lecture impossible' }; }
          results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out), ...(out.erreur ? { is_error: true } : {}) });
        }
        messages.push({ role: 'user', content: results });
      }
      let text;
      if (response.stop_reason === 'refusal') text = "Je ne peux pas répondre à cette demande. Pour toute question particulière, adressez-vous au service RH.";
      else text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || "Je n'ai pas trouvé de réponse : reformulez votre question ou contactez le service RH.";
      audit(req, 'chat.question', { tools: used, rounds });
      res.json({ reply: text, tools: used });
    } catch (err) {
      if (err && err.status && !(err instanceof HttpError)) {
        console.error('Assistant :', err.status, err.message);
        return next(new HttpError(err.status === 429 ? 429 : 502, err.status === 429 ? "L'assistant est très sollicité : réessayez dans un instant." : "L'assistant est momentanément indisponible."));
      }
      next(err);
    }
  });
}

module.exports = { register, TOOLS, SYSTEM, MODEL };
