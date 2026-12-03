'use strict';
// Documents RH générés par ZotRH : comptes rendus d'entretien et courriers (rappel, avertissement…).
// Le PDF est déposé dans le coffre-fort du salarié avec une demande de signature ou d'accusé de réception.

const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');

const TEMPLATES = {
  entretien_professionnel: {
    label: 'Compte rendu d\'entretien professionnel', kind: 'entretien', action: 'sign', record: 'interview', category: 'professionnel',
    intro: (e) => `L'entretien professionnel prévu à l'article L6315-1 du Code du travail s'est tenu avec ${e.name}. Il porte sur les perspectives d'évolution professionnelle (qualifications, emploi) et ne constitue pas une évaluation du travail.`,
    sections: ['Parcours depuis le dernier entretien', 'Souhaits d\'évolution', 'Formations envisagées', 'Observations du salarié'],
    closing: 'Une copie de ce compte rendu est remise au salarié.',
  },
  bilan6: {
    label: 'État des lieux récapitulatif (6 ans)', kind: 'entretien', action: 'sign', record: 'interview', category: 'bilan6',
    intro: (e) => `État des lieux récapitulatif du parcours professionnel de ${e.name} sur les six dernières années (art. L6315-1, II).`,
    sections: ['Entretiens professionnels réalisés', 'Formations suivies', 'Certifications obtenues', 'Progression salariale ou professionnelle'],
    closing: 'Une copie de cet état des lieux est remise au salarié.',
  },
  entretien_annuel: {
    label: 'Compte rendu d\'entretien annuel', kind: 'entretien', action: 'sign', record: 'interview', category: 'annuel',
    intro: (e) => `Entretien annuel d'évaluation de ${e.name}.`,
    sections: ['Bilan de l\'année', 'Objectifs pour l\'année à venir', 'Besoins (formation, moyens)', 'Observations du salarié'],
    closing: 'Le salarié peut formuler ses observations ci-dessus avant de signer.',
  },
  entretien_suivi: {
    label: 'Compte rendu d\'entretien de suivi', kind: 'entretien', action: 'sign', record: 'interview', category: 'suivi',
    intro: (e) => `Entretien de suivi avec ${e.name}.`,
    sections: ['Intégration et conditions de travail', 'Points positifs', 'Difficultés et besoins', 'Actions convenues', 'Observations du salarié'],
    closing: 'Une copie de ce compte rendu est remise au salarié.',
  },
  rappel: {
    label: 'Courrier de rappel des règles', kind: 'courrier', action: 'ack', record: 'note', category: 'rappel',
    intro: (e) => `${e.civ} ${e.name},\n\nNous souhaitons revenir avec vous sur les faits suivants, afin de vous rappeler les règles applicables dans notre structure.`,
    sections: ['Faits constatés', 'Règles rappelées (règlement intérieur, fiche de poste…)'],
    closing: 'Ce courrier n\'est pas une sanction disciplinaire. Nous comptons sur votre engagement pour que ces faits ne se reproduisent pas.',
  },
  avertissement: {
    label: 'Notification d\'avertissement', kind: 'courrier', action: 'ack', record: 'note', category: 'avertissement',
    intro: (e) => `${e.civ} ${e.name},\n\nNous sommes contraints de vous notifier par la présente un avertissement, pour les motifs exposés ci-dessous.`,
    sections: ['Motifs (faits précis et dates)'],
    closing: 'Cet avertissement sera versé à votre dossier personnel. Nous vous demandons de veiller à ce que de tels faits ne se reproduisent pas. Vous pouvez nous faire part de vos observations.',
    legal: 'Rappel : la sanction doit être notifiée au plus tard deux mois après que l\'employeur a eu connaissance des faits (art. L1332-4) et être motivée (art. L1332-2).',
  },
  felicitations: {
    label: 'Courrier de félicitations', kind: 'courrier', action: null, record: 'note', category: 'felicitations',
    intro: (e) => `${e.civ} ${e.name},\n\nNous tenons à vous adresser nos sincères félicitations.`,
    sections: ['Motif'], closing: 'Merci pour votre engagement.',
  },
};

const safe = (t) => String(t ?? '').replace(/[  ]/g, ' ').replace(/[–—]/g, '-').replace(/[‘‛]/g, '’').replace(/[^\x0A\x20-\x7E -ÿ’€]/g, '');

/** Découpe un texte en lignes qui tiennent dans la largeur donnée. */
function wrap(text, font, size, width) {
  const out = [];
  for (const para of safe(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const w of para.split(/\s+/)) {
      const test = line ? `${line} ${w}` : w;
      if (font.widthOfTextAtSize(test, size) > width && line) { out.push(line); line = w; } else line = test;
    }
    out.push(line);
  }
  return out;
}

/**
 * @param {object} p { template, company, employee, date (YYYY-MM-DD), answers: {section: texte}, author }
 */
async function renderCourrier({ template, company, employee, date, answers = {}, author }) {
  const t = TEMPLATES[template];
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const bordeaux = rgb(0.43, 0.11, 0.17), grey = rgb(0.4, 0.37, 0.35);
  let page = pdf.addPage([595, 842]), y = 790;
  const newPage = () => { page = pdf.addPage([595, 842]); y = 790; };
  const write = (text, o = {}) => {
    for (const l of wrap(text, o.bold ? bold : font, o.size || 10, o.width || 515)) {
      if (y < 70) newPage();
      page.drawText(l, { x: o.x || 40, y, size: o.size || 10, font: o.bold ? bold : font, color: o.color || rgb(0.09, 0.07, 0.07) });
      y -= (o.size || 10) * 1.45;
    }
  };
  const e = { name: `${employee.first_name} ${String(employee.last_name).toUpperCase()}`, civ: 'Madame, Monsieur' };
  write(company.name, { bold: true, size: 12 });
  if (company.address) write(company.address, { color: grey, size: 9 });
  if (company.siret) write(`SIRET ${company.siret}`, { color: grey, size: 9 });
  y -= 6;
  write(`${employee.first_name} ${employee.last_name.toUpperCase()}`, { bold: true, x: 330, width: 225 });
  if (employee.job_title) write(employee.job_title, { x: 330, width: 225, color: grey, size: 9 });
  y -= 10;
  write(`Le ${date.split('-').reverse().join('/')}`, { x: 330, width: 225 });
  y -= 14;
  write(t.label.toUpperCase(), { bold: true, size: 13, color: bordeaux });
  y -= 6;
  write(t.intro(e));
  y -= 6;
  for (const s of t.sections) {
    write(s, { bold: true, color: bordeaux });
    write(answers[s] && String(answers[s]).trim() ? answers[s] : '-');
    y -= 6;
  }
  write(t.closing);
  if (t.legal) { y -= 4; write(t.legal, { size: 8, color: grey }); }
  y -= 16;
  if (y < 150) newPage();
  write(`Pour ${company.name}${author ? ` : ${author}` : ''}`, { x: 40, width: 240 });
  write(t.action === 'sign' ? 'Signature du salarié (électronique, via ZotRH)' : t.action === 'ack' ? 'Accusé de réception du salarié (électronique, via ZotRH)' : '', { x: 330, width: 225 });
  page.drawText(safe('Document généré par ZotRH. La preuve de signature ou de réception (date, heure, empreinte du document) est conservée dans le coffre-fort.'), { x: 40, y: 40, size: 7, font, color: grey });
  return Buffer.from(await pdf.save());
}

module.exports = { TEMPLATES, renderCourrier };
