'use strict';
// Modèles de documents de l'entreprise : texte avec des champs remplis automatiquement pour chaque salarié
// ({{prenom}}, {{poste}}…), mise en page PDF (titres, listes, paragraphes), import d'un fichier Word,
// et un modèle de départ pour le règlement intérieur.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const JSZip = require('jszip');
const Rich = require('./richpdf');

const frDate = (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const euros = (cents) => (cents == null ? '' : `${(cents / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} €`);
const CONTRATS = { CDI: 'contrat à durée indéterminée', CDD: 'contrat à durée déterminée', APPRENTISSAGE: "contrat d'apprentissage", STAGE: 'convention de stage' };

/** Champs disponibles : clé, libellé, valeur pour un salarié. */
const FIELDS = [
  ['prenom', 'Prénom', (x) => x.e?.first_name],
  ['nom', 'Nom', (x) => x.e?.last_name?.toUpperCase()],
  ['poste', 'Poste', (x) => x.e?.job_title],
  ['service', 'Service', (x) => x.e?.department],
  ['matricule', 'Matricule', (x) => x.e?.matricule],
  ['date_entree', "Date d'entrée", (x) => frDate(x.e?.start_date)],
  ['date_fin_contrat', 'Date de fin du contrat', (x) => frDate(x.e?.end_date)],
  ['type_contrat', 'Type de contrat', (x) => CONTRATS[x.e?.contract_type]],
  ['horaire_hebdo', 'Horaire hebdomadaire', (x) => (x.e?.weekly_hours ? `${String(x.e.weekly_hours).replace('.', ',')} heures` : '')],
  ['salaire_brut', 'Salaire brut mensuel', (x) => euros(x.e?.base_salary_cents)],
  ['classification', 'Classification', (x) => x.e?.classification],
  ['site', 'Site', (x) => x.site?.name],
  ['adresse_site', 'Adresse du site', (x) => x.site?.address],
  ['responsable', 'Responsable', (x) => (x.manager ? `${x.manager.first_name} ${x.manager.last_name}` : '')],
  ['entreprise', 'Entreprise', (x) => x.c?.name],
  ['siret', 'SIRET', (x) => x.c?.siret],
  ['adresse_entreprise', "Adresse de l'entreprise", (x) => x.c?.address],
  ['convention', 'Convention collective', (x) => (x.c?.idcc ? `IDCC ${x.c.idcc}` : '')],
  ['date_du_jour', 'Date du jour', (x) => frDate(x.today)],
].map(([key, label, get]) => ({ key, label, get }));

/** Remplace les champs {{cle}} ; un champ vide reste visible ([à compléter]) pour ne rien envoyer d'incomplet. */
function fill(body, ctx, { html = false } = {}) {
  const missing = new Set();
  const out = String(body || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => {
    const f = FIELDS.find((x) => x.key === k);
    if (!f) return m;
    const v = f.get(ctx);
    if (v == null || v === '') { missing.add(f.label); return '[à compléter]'; }
    return html ? String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') : String(v);
  });
  return { text: out, missing: [...missing] };
}

// Caractères absents des polices standard du PDF : remplacés
const safe = (t) => String(t ?? '').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/[–—]/g, '-')
  .replace(/ | /g, ' ').replace(/[^\x20-\x7e -ÿœŒ€]/g, '');

/** Mises en page proposées (façon modèles prêts à l'emploi) : police, couleur, en-tête, titres. */
const DESIGNS = {
  classique: { label: 'Classique', desc: 'Sobre, nom de l\'entreprise en haut à gauche', font: 'helv', accent: [0.43, 0.11, 0.17], header: 'plain', margin: 50 },
  moderne: { label: 'Moderne', desc: 'Bandeau de couleur, titres soulignés d\'un trait', font: 'helv', accent: [0.43, 0.11, 0.17], header: 'band', margin: 50 },
  elegant: { label: 'Élégant', desc: 'Police à empattements, titre centré, filets fins', font: 'times', accent: [0.42, 0.33, 0.18], header: 'center', margin: 60 },
  epure: { label: 'Épuré', desc: 'Grandes marges, peu de couleur', font: 'helv', accent: [0.2, 0.2, 0.2], header: 'minimal', margin: 72 },
  lagon: { label: 'Lagon', desc: 'Couleurs de l\'île : bleu lagon et bande corail', font: 'helv', accent: [0.05, 0.42, 0.5], header: 'stripe', margin: 58, stripe: [0.93, 0.45, 0.36] },
};

/**
 * PDF d'un modèle rempli. Mise en forme simple : « # » titre, « ## » sous-titre, « - » liste,
 * ligne entre ** ** en gras, ligne vide = nouveau paragraphe. design : clé de DESIGNS.
 */
async function render({ title, text, html = null, company, draft = false, design = 'classique' }) {
  const D = DESIGNS[design] || DESIGNS.classique;
  const pdf = await PDFDocument.create();
  const times = D.font === 'times';
  const font = await pdf.embedFont(times ? StandardFonts.TimesRoman : StandardFonts.Helvetica);
  const bold = await pdf.embedFont(times ? StandardFonts.TimesRomanBold : StandardFonts.HelveticaBold);
  const accent = rgb(...D.accent), grey = rgb(0.4, 0.37, 0.35), ink = rgb(0.09, 0.07, 0.07), white = rgb(1, 1, 1);
  const L = D.margin, R = 595 - D.margin;
  let page, y;
  const decorate = () => {
    if (D.header === 'stripe') page.drawRectangle({ x: 0, y: 0, width: 14, height: 842, color: rgb(...D.stripe) });
    if (draft) page.drawText('APERCU', { x: 160, y: 380, size: 90, font: bold, color: rgb(0.85, 0.8, 0.8), opacity: 0.3, rotate: { type: 'degrees', angle: 35 } });
  };
  const newPage = () => { page = pdf.addPage([595, 842]); y = 780; decorate(); };
  newPage();
  const width = (t, f, size) => f.widthOfTextAtSize(safe(t), size);
  const write = (t, o = {}) => {
    const f = o.bold ? bold : font, size = o.size || (times ? 11 : 10), x = o.x || L, w = R - x;
    let line = '';
    const flush = () => {
      if (y < 70) newPage();
      const lx = o.center ? (595 - f.widthOfTextAtSize(line, size)) / 2 : x;
      page.drawText(line, { x: lx, y, size, font: f, color: o.color || ink }); y -= size * 1.45; line = '';
    };
    for (const wd of safe(t).split(/\s+/).filter(Boolean)) { const tt = line ? `${line} ${wd}` : wd; if (f.widthOfTextAtSize(tt, size) > w && line) { flush(); line = wd; } else line = tt; }
    if (line) flush();
  };
  const rule = (thick = 0.6, color = accent) => { page.drawLine({ start: { x: L, y: y + 4 }, end: { x: R, y: y + 4 }, thickness: thick, color }); y -= 6; };
  // En-tête selon la mise en page
  if (D.header === 'band') {
    page.drawRectangle({ x: 0, y: 842 - 78, width: 595, height: 78, color: accent });
    page.drawText(safe(company?.name || ''), { x: L, y: 842 - 40, size: 14, font: bold, color: white });
    if (company?.address) page.drawText(safe(company.address).slice(0, 95), { x: L, y: 842 - 58, size: 8.5, font, color: white });
    y = 842 - 112;
    write(title, { bold: true, size: 17, color: accent }); y -= 4;
  } else if (D.header === 'center') {
    write(company?.name || '', { bold: true, size: 12, center: true });
    if (company?.address) write(company.address, { size: 9, color: grey, center: true });
    y -= 6; rule(0.4); y -= 2; rule(0.4); y -= 10;
    write(title, { bold: true, size: 18, color: accent, center: true }); y -= 8;
  } else if (D.header === 'minimal') {
    write(String(company?.name || '').toUpperCase(), { size: 8.5, color: grey });
    y -= 26;
    write(title, { bold: true, size: 20 }); rule(0.5, rgb(0.75, 0.75, 0.75)); y -= 6;
  } else if (D.header === 'stripe') {
    write(company?.name || '', { bold: true, size: 12, color: accent });
    if (company?.address) write(company.address, { size: 8.5, color: grey });
    y -= 16;
    write(title, { bold: true, size: 17, color: accent });
    page.drawRectangle({ x: L, y: y + 6, width: 60, height: 3, color: rgb(...D.stripe) }); y -= 8;
  } else {
    write(company?.name || '', { bold: true, size: 11 });
    if (company?.address) write(company.address, { size: 8.5, color: grey });
    y -= 14;
    write(title, { bold: true, size: 15, color: accent }); y -= 6;
  }
  // Mise en forme riche (éditeur visuel) : polices, couleurs, surligneur, alignement
  if (html) {
    y = await Rich.draw(Rich.toBlocks(Rich.sanitize(html)), { pdf, page: () => page, newPage, top: 780, y, L, R, accent, ink, safe, baseSize: times ? 11 : 10, baseFam: times ? 'serif' : 'sans' });
  }
  for (const raw of html ? [] : String(text || '').split('\n')) {
    const l = raw.trimEnd();
    if (!l.trim()) { y -= 6; continue; }
    if (/^#\s+/.test(l)) {
      y -= 8; if (y < 90) newPage();
      const h = l.replace(/^#\s+/, '');
      if (D.header === 'band') { page.drawRectangle({ x: L, y: y - 2, width: 3, height: 13, color: accent }); write(h, { bold: true, size: 12.5, color: accent, x: L + 9 }); }
      else if (D.header === 'center') write(h, { bold: true, size: 13, color: accent, center: true });
      else if (D.header === 'minimal') { write(h.toUpperCase(), { bold: true, size: 10.5 }); }
      else write(h, { bold: true, size: 12.5, color: accent });
      y -= 2; continue;
    }
    if (/^##\s+/.test(l)) { y -= 2; write(l.replace(/^##\s+/, ''), { bold: true, size: 11 }); continue; }
    if (/^\s*[-•*]\s+/.test(l)) {
      if (y < 70) newPage();
      page.drawText(D.header === 'band' || D.header === 'stripe' ? '•' : '-', { x: L + 6, y, size: 10, font, color: D.header === 'stripe' ? rgb(...D.stripe) : accent });
      write(l.replace(/^\s*[-•*]\s+/, ''), { x: L + 16 }); continue;
    }
    const m = /^\*\*(.+)\*\*$/.exec(l.trim());
    write(m ? m[1] : l, { bold: Boolean(m) });
  }
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    const t = safe(`${company?.name || ''} - ${title} - page ${i + 1}/${pages.length}`);
    p.drawText(t, { x: D.header === 'center' ? (595 - width(t, font, 7)) / 2 : L, y: 30, size: 7, font, color: grey });
  });
  return Buffer.from(await pdf.save());
}

/** Texte d'un document Word (.docx) : titres, listes et paragraphes, prêt à compléter avec des champs. */
async function docxToText(buf) {
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('Fichier Word illisible');
  const dec = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const out = [];
  for (const p of xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []) {
    const text = dec((p.match(/<w:t[^>]*>[\s\S]*?<\/w:t>|<w:tab\/>|<w:br\/>/g) || []).map((t) => (t === '<w:tab/>' ? ' ' : t === '<w:br/>' ? '\n' : t.replace(/<[^>]+>/g, ''))).join('')).trim();
    const style = (/<w:pStyle w:val="([^"]+)"/.exec(p) || [])[1] || '';
    if (!text) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    if (/^(Heading|Titre)1$|^Title$|^Titre$/i.test(style)) out.push('', `# ${text}`);
    else if (/^(Heading|Titre)[2-9]$/i.test(style)) out.push(`## ${text}`);
    else if (/<w:numPr>/.test(p)) out.push(`- ${text}`);
    else out.push(text);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Modèle de départ du règlement intérieur (art. L1321-1 et suivants du Code du travail). */
const REGLEMENT_INTERIEUR = `Règlement intérieur de {{entreprise}}, établi en application des articles L1321-1 et suivants du Code du travail. Il s'applique à toute personne travaillant dans l'entreprise, y compris les intérimaires et les stagiaires pour les règles d'hygiène, de sécurité et de discipline.

# 1. Santé et sécurité
- Chacun respecte les consignes de sécurité, porte les équipements de protection fournis et signale sans délai tout danger ou accident.
- L'introduction et la consommation d'alcool ou de drogues sur le lieu de travail sont interdites [à adapter : restrictions éventuelles, justifiées et proportionnées].
- Il est interdit de fumer et de vapoter dans les locaux.
- Visites médicales : les salariés se présentent aux visites organisées par le service de prévention et de santé au travail.
- Alerte cyclonique : les consignes de la Direction et de la préfecture s'appliquent (confinement, fermeture des sites).

# 2. Discipline générale
- Horaires : chacun respecte les horaires de son planning et enregistre ses heures dans ZotRH.
- Absences : toute absence est justifiée dans les 48 heures (arrêt de travail transmis sous 48 heures).
- Utilisation du matériel : le matériel remis est réservé à un usage professionnel [à adapter].

# 3. Sanctions disciplinaires
Selon la gravité des faits, les sanctions possibles sont :
- l'avertissement ;
- la mise à pied disciplinaire, d'une durée maximale de [à compléter] jours ;
- la mutation ou la rétrogradation disciplinaire ;
- le licenciement pour faute.
Aucune amende ni sanction pécuniaire ne peut être infligée.

# 4. Droits de la défense
Toute sanction autre qu'un avertissement est précédée d'une convocation à un entretien préalable. Le salarié peut se faire assister par une personne de l'entreprise. La sanction est notifiée par écrit et motivée, au moins deux jours ouvrables et au plus un mois après l'entretien.

# 5. Harcèlement et agissements sexistes
Aucun salarié ne doit subir des agissements répétés de harcèlement moral, ni des faits de harcèlement sexuel, ni des agissements sexistes (articles L1152-1, L1153-1 et L1142-2-1 du Code du travail). Toute personne qui en est victime ou témoin peut le signaler à la Direction [et au référent harcèlement s'il existe]. Les textes et les recours sont affichés dans l'entreprise.

# 6. Lanceurs d'alerte
Les salariés peuvent signaler des faits répréhensibles selon la procédure prévue par la loi du 9 décembre 2016 modifiée ; ils bénéficient de la protection légale des lanceurs d'alerte.

# 7. Entrée en vigueur
Le présent règlement entre en vigueur le [à compléter], au moins un mois après son dépôt et sa publicité. Il a été soumis à l'avis du comité social et économique [s'il existe], communiqué à l'inspection du travail, déposé au greffe du conseil de prud'hommes et porté à la connaissance de chaque salarié.

Fait à [à compléter], le {{date_du_jour}}, pour {{entreprise}}.`;


/** Modèle de départ de la charte informatique (usage du matériel, des accès et de la messagerie). */
const CHARTE_INFORMATIQUE = `Charte d'utilisation des outils numériques de {{entreprise}}. Elle s'applique à {{prenom}} {{nom}}, {{poste}}, et à toute personne utilisant le matériel, les comptes ou les réseaux de l'entreprise.

# 1. Matériel et accès
- Le matériel (ordinateur, téléphone, badge…) et les comptes sont remis pour un usage professionnel. Un usage personnel ponctuel et raisonnable est toléré s'il ne nuit pas au travail ni à la sécurité.
- Les identifiants et mots de passe sont personnels et confidentiels : ne les communiquez à personne. Activez la double authentification quand elle est proposée.
- Verrouillez votre poste en quittant votre bureau. Signalez sans délai toute perte, tout vol ou tout message suspect.

# 2. Logiciels et données
- N'installez pas de logiciel non autorisé par [à compléter : responsable informatique].
- Les données des apprenants, des clients et des salariés sont confidentielles et protégées (RGPD) : ne les copiez pas sur un support ou un service personnel.
- Les documents de travail sont enregistrés sur les espaces prévus par l'entreprise [à compléter].

# 3. Messagerie et internet
- La messagerie professionnelle sert au travail. Les messages identifiés « personnel » dans leur objet ne sont pas ouverts par l'employeur hors de la présence du salarié.
- Sont interdits : la consultation de sites illicites, le téléchargement illégal, les propos injurieux, diffamatoires ou discriminatoires.
- Réseaux sociaux : chacun reste tenu à la discrétion sur la vie interne de l'entreprise.

# 4. Contrôles
Des contrôles techniques (sécurité, volumes, journaux de connexion) peuvent être réalisés de façon proportionnée, après information des salariés et du CSE s'il existe. Aucune surveillance permanente et individuelle n'est mise en place.

# 5. Départ de l'entreprise
À son départ, le salarié restitue le matériel et ses accès sont désactivés. Il peut récupérer ses fichiers personnels avant sa sortie.

# 6. Sanctions
Le non-respect de la charte peut entraîner une sanction disciplinaire selon le règlement intérieur.

Fait le {{date_du_jour}}. Lu et approuvé par {{prenom}} {{nom}}.`;

/** Modèle de départ de l'autorisation de droit à l'image (article 9 du Code civil, RGPD). */
const DROIT_IMAGE = `Autorisation d'utilisation de l'image de {{prenom}} {{nom}}, {{poste}} chez {{entreprise}}.

# Ce que j'autorise
J'autorise {{entreprise}} à photographier ou filmer mon image dans le cadre de mon activité professionnelle, et à l'utiliser gratuitement pour :
- la communication interne (affichage, intranet, ZotRH) ;
- la communication externe : site internet, réseaux sociaux, plaquettes, salons [à adapter].

# Conditions
- Durée : pendant mon contrat de travail et [à compléter, ex. 1 an] après mon départ, puis les supports ne sont plus diffusés.
- Aucune utilisation ne portera atteinte à ma dignité ou à ma réputation, et aucune image ne sera cédée à un tiers à des fins commerciales.
- Je peux retirer cette autorisation à tout moment, par simple demande au service RH ; elle cesse alors pour les nouvelles diffusions.
- Cette autorisation est facultative : la refuser n'a aucune conséquence sur mon contrat ni sur ma carrière. Si je ne souhaite pas donner mon accord, je ne signe pas ce document et je le signale au service RH.

# Mes données
Mes images sont des données personnelles. Je peux y accéder, demander leur effacement ou m'opposer à leur utilisation auprès de [à compléter : contact RGPD].

Fait le {{date_du_jour}}.`;


/** Autres modèles prêts à l'emploi de la galerie. */
const GALERIE = {
  note_service: { title: 'Note de service', action: 'ack', folder: 'Règlement et notes de service', design: 'moderne', body: `Le {{date_du_jour}}

**Objet : [à compléter]**

À l'attention de : [à compléter : tous les salariés, le site de {{site}}…]

# Ce qui change
[à compléter : décrivez la nouvelle règle ou l'information, en quelques phrases simples.]

# À partir de quand
À compter du [à compléter].

# Pour toute question
Contactez [à compléter : nom, téléphone ou e-mail].

Pour {{entreprise}}, la Direction.` },
  attestation_employeur: { title: 'Attestation employeur', action: 'none', folder: 'Attestations', design: 'elegant', body: `Je soussigné(e), [à compléter : nom et fonction du signataire], agissant pour le compte de {{entreprise}}, SIRET {{siret}}, dont le siège est situé {{adresse_entreprise}},

atteste que {{prenom}} {{nom}} est employé(e) dans l'entreprise depuis le {{date_entree}} en qualité de {{poste}}, dans le cadre d'un {{type_contrat}}, pour une durée hebdomadaire de {{horaire_hebdo}}.

Cette attestation est délivrée à la demande de l'intéressé(e) pour servir et valoir ce que de droit.

Fait le {{date_du_jour}}.` },
  bienvenue: { title: 'Lettre de bienvenue', action: 'ack', folder: 'Embauche', design: 'lagon', body: `Bonjour {{prenom}},

Toute l'équipe de {{entreprise}} est heureuse de vous accueillir comme {{poste}} à partir du {{date_entree}}.

# Votre premier jour
- Lieu : {{site}}, {{adresse_site}}
- Heure d'arrivée : [à compléter]
- Votre contact : {{responsable}}

# Vos outils
Votre espace ZotRH vous permet de badger, de consulter votre planning, de demander vos congés et de retrouver vos documents (bulletins de paie, contrat) dans votre coffre-fort.

# À apporter
- [à compléter : pièce d'identité, RIB, carte Vitale…]

Nous vous souhaitons une belle réussite parmi nous !

La Direction de {{entreprise}}` },
  convocation_ep: { title: 'Convocation à l\'entretien professionnel', action: 'ack', folder: 'Entretiens', design: 'classique', body: `Bonjour {{prenom}},

Conformément à l'article L6315-1 du Code du travail, vous êtes invité(e) à votre entretien professionnel :

- Date et heure : [à compléter]
- Lieu : [à compléter]
- Avec : {{responsable}}

# À quoi sert cet entretien
Il est consacré à vos perspectives d'évolution professionnelle (qualifications, emploi) et à vos besoins de formation. Ce n'est pas une évaluation de votre travail.

# Pour le préparer
- vos réussites et difficultés depuis le dernier entretien ;
- les compétences que vous souhaitez développer ;
- vos souhaits d'évolution et de formation (y compris votre compte personnel de formation).

Un compte rendu écrit vous sera remis.

Pour {{entreprise}}, le {{date_du_jour}}.` },
  autorisation_absence: { title: 'Autorisation d\'absence', action: 'sign', folder: 'Courriers RH', design: 'epure', body: `{{prenom}} {{nom}}, {{poste}}, est autorisé(e) à s'absenter :

- le [à compléter : date], de [à compléter] à [à compléter] ;
- motif : [à compléter : rendez-vous médical, démarche administrative, événement familial…].

Cette absence est [à compléter : rémunérée / non rémunérée / à récupérer].

Fait le {{date_du_jour}}, pour {{entreprise}}.` },
};

/** Modèles de départ proposés dans ZotRH. */
const PRESETS = {
  reglement: { title: 'Règlement intérieur', action: 'ack', folder: 'Règlement et notes de service', body: REGLEMENT_INTERIEUR },
  charte: { title: 'Charte informatique', action: 'sign', folder: 'Règlement et notes de service', body: CHARTE_INFORMATIQUE },
  droit_image: { title: "Autorisation de droit à l'image", action: 'sign', folder: 'Autorisations', body: DROIT_IMAGE },
  ...GALERIE,
  info_rgpd: { title: 'Information des salariés sur leurs données (RGPD)', action: 'ack', folder: 'Règlement et notes de service', design: 'epure', body: require('./rgpd').NOTE_RGPD },
};

module.exports = { FIELDS, DESIGNS, fill, render, docxToText, REGLEMENT_INTERIEUR, CHARTE_INFORMATIQUE, DROIT_IMAGE, PRESETS, safe };
