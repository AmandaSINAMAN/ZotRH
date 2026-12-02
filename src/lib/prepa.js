'use strict';
// Préparation des entretiens : questionnaire rempli par le salarié, puis aide à la rédaction du compte rendu
// (brouillon pré-rempli à partir de ses réponses et de son dossier, banque de formulations).

const KINDS = {
  pro: { label: 'Entretien professionnel', template: 'entretien_professionnel' },
  bilan6: { label: 'État des lieux à 6 ans', template: 'bilan6' },
  annuel: { label: 'Entretien annuel', template: 'entretien_annuel' },
  suivi: { label: 'Entretien de suivi', template: 'entretien_suivi' },
  apprenti: { label: 'Entretien de suivi de l\'apprenti', template: 'entretien_suivi' },
};

const QUESTIONS = {
  pro: [
    ['parcours', 'Depuis votre dernier entretien (ou votre arrivée), qu\'est-ce qui a changé dans votre poste ?', 'Nouvelles missions, responsabilités, outils, projets…'],
    ['competences', 'Quelles compétences avez-vous développées ? Lesquelles aimeriez-vous renforcer ?', ''],
    ['evolution', 'Comment voyez-vous votre évolution professionnelle dans les 2 à 3 ans ?', 'Évoluer dans votre poste, changer de poste, prendre des responsabilités…'],
    ['formations', 'Quelles formations ou certifications souhaiteriez-vous suivre ?', 'Pensez à votre compte personnel de formation (moncompteformation.gouv.fr) et à la VAE.'],
    ['mobilite', 'Êtes-vous ouvert(e) à une mobilité (autre site, autre service) ?', ''],
    ['remarques', 'Autres points que vous souhaitez aborder', ''],
  ],
  bilan6: [
    ['parcours', 'Comment résumeriez-vous votre parcours dans l\'entreprise ces six dernières années ?', ''],
    ['formations', 'Formations, certifications ou VAE que vous avez suivies (y compris hors de l\'entreprise)', ''],
    ['evolution', 'Vos souhaits pour la suite de votre parcours', ''],
    ['remarques', 'Autres points', ''],
  ],
  annuel: [
    ['bilan', 'Quel bilan faites-vous de l\'année écoulée ? Vos réussites ?', ''],
    ['difficultes', 'Quelles difficultés avez-vous rencontrées ?', ''],
    ['objectifs', 'Quels objectifs proposez-vous pour l\'année à venir ?', ''],
    ['besoins', 'De quoi auriez-vous besoin (formation, moyens, accompagnement) ?', ''],
    ['conditions', 'Charge de travail, organisation, équilibre vie professionnelle et personnelle : comment ça va ?', ''],
    ['remarques', 'Autres points', ''],
  ],
  suivi: [
    ['integration', 'Comment se passe votre intégration (équipe, accueil, outils) ?', ''],
    ['positif', 'Ce qui se passe bien', ''],
    ['difficultes', 'Difficultés ou questions', ''],
    ['besoins', 'De quoi auriez-vous besoin ?', ''],
    ['remarques', 'Autres points', ''],
  ],
  apprenti: [
    ['integration', 'Comment se passe votre intégration dans l\'entreprise ?', ''],
    ['missions', 'Les missions confiées correspondent-elles à votre formation ?', ''],
    ['cfa', 'Comment se passent les cours au centre de formation ? (rythme, résultats)', ''],
    ['difficultes', 'Difficultés ou questions (y compris transport, logement, organisation)', ''],
    ['remarques', 'Autres points', ''],
  ],
};

// Banque de formulations par rubrique du compte rendu (à insérer puis adapter)
const PHRASES = {
  'Parcours depuis le dernier entretien': ['Le salarié a pris en charge de nouvelles missions : …', 'Le poste a évolué avec l\'arrivée de …', 'Aucune évolution notable du poste depuis le dernier entretien.'],
  'Souhaits d\'évolution': ['Le salarié souhaite développer ses compétences dans son poste actuel.', 'Le salarié souhaite évoluer vers un poste de … à moyen terme.', 'Le salarié ne souhaite pas d\'évolution particulière pour le moment.'],
  'Formations envisagées': ['Une formation … est envisagée en …, prise en charge par l\'entreprise.', 'Le salarié envisage de mobiliser son compte personnel de formation pour …', 'Une validation des acquis de l\'expérience (VAE) pourrait être étudiée.',
    'Le salarié a été informé de la VAE, de son compte personnel de formation, des abondements possibles et du conseil en évolution professionnelle.'],
  'Observations du salarié': ['Le salarié n\'a pas formulé d\'observation.', 'Le salarié souhaite ajouter : …'],
  'Bilan de l\'année': ['Les objectifs fixés ont été atteints.', 'Les objectifs ont été partiellement atteints, en raison de …', 'Points forts relevés : …'],
  'Objectifs pour l\'année à venir': ['Objectif 1 : … (indicateur : …, échéance : …)', 'Objectif 2 : …'],
  'Besoins (formation, moyens)': ['Une formation sur … sera proposée.', 'Mise à disposition de … pour faciliter le travail.'],
  'Intégration et conditions de travail': ['L\'intégration se déroule bien ; le salarié a pris ses repères.', 'Quelques difficultés d\'intégration ont été évoquées : …'],
  'Points positifs': ['Bonne implication et ponctualité.', 'Bonne relation avec l\'équipe et le public accueilli.'],
  'Difficultés et besoins': ['Besoin d\'accompagnement sur …', 'Aucune difficulté particulière.'],
  'Actions convenues': ['Point d\'étape prévu le …', 'Accompagnement par … sur …'],
  'Entretiens professionnels réalisés': ['Les entretiens professionnels ont été réalisés tous les deux ans.'],
  'Formations suivies': ['Au moins une formation non obligatoire a été suivie sur la période.'],
  'Certifications obtenues': ['Aucune certification obtenue sur la période.', 'Certification obtenue : … (date).'],
  'Progression salariale ou professionnelle': ['Évolution de rémunération le … ', 'Évolution de poste le …', 'Pas de progression salariale ou professionnelle sur la période.'],
};

const fr = (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const list = (arr) => arr.join(' ; ');

/**
 * Brouillon du compte rendu. kind, sections (rubriques du modèle), answers (réponses partagées par le salarié),
 * facts : { name, job, start, last_pro, trainings:[{title,date}], pros:[dates], certifs:[titre], moves:[{date,label}], since }
 * Renvoie { sections: {rubrique: texte}, notes: [rappels pour le rédacteur] }.
 */
function draft(kind, sections, answers = {}, f = {}) {
  const a = (k) => String(answers[k] || '').trim();
  const out = {}, notes = [];
  const trainings = (f.trainings || []).map((t) => `${t.title}${t.date ? ` (${fr(t.date)})` : ''}`);
  const set = (rub, parts) => { if (sections.includes(rub)) out[rub] = parts.filter(Boolean).join('\n\n'); };
  if (kind === 'pro') {
    set('Parcours depuis le dernier entretien', [
      `${f.name} occupe le poste de ${f.job || '…'} depuis le ${fr(f.start)}.${f.last_pro ? ` Dernier entretien professionnel : ${fr(f.last_pro)}.` : ' Premier entretien professionnel.'}`,
      trainings.length ? `Formations suivies depuis : ${list(trainings)}.` : 'Aucune formation enregistrée depuis le dernier entretien.',
      a('parcours') && `Selon le salarié : ${a('parcours')}`, a('competences') && `Compétences : ${a('competences')}`]);
    set('Souhaits d\'évolution', [a('evolution'), a('mobilite') && `Mobilité : ${a('mobilite')}`]);
    set('Formations envisagées', [a('formations'), 'Le salarié a été informé de la validation des acquis de l\'expérience (VAE), de l\'activation de son compte personnel de formation, des abondements que l\'employeur peut y apporter et du conseil en évolution professionnelle.']);
    set('Observations du salarié', [a('remarques')]);
    notes.push('L\'entretien professionnel porte sur les perspectives d\'évolution : n\'y mettez pas d\'évaluation du travail (art. L6315-1).');
  } else if (kind === 'bilan6') {
    set('Entretiens professionnels réalisés', [(f.pros || []).length ? `Entretiens professionnels réalisés : ${list(f.pros.map(fr))}.` : 'Aucun entretien professionnel enregistré dans ZotRH sur la période : à compléter.']);
    set('Formations suivies', [trainings.length ? list(trainings) : 'Aucune formation enregistrée dans ZotRH sur la période : à compléter.', a('formations') && `Selon le salarié : ${a('formations')}`]);
    set('Certifications obtenues', [(f.certifs || []).length ? list(f.certifs) : '']);
    set('Progression salariale ou professionnelle', [(f.moves || []).length ? list(f.moves.map((m) => `${m.label} (${fr(m.date)})`)) : '']);
    notes.push('Vérifiez sur les 6 ans : un entretien professionnel tous les 2 ans et au moins une formation non obligatoire. À défaut, dans les entreprises d\'au moins 50 salariés, l\'employeur abonde le compte personnel de formation de 3 000 € (art. L6323-13).');
  } else if (kind === 'annuel') {
    set('Bilan de l\'année', [a('bilan'), a('difficultes') && `Difficultés évoquées : ${a('difficultes')}`]);
    set('Objectifs pour l\'année à venir', [a('objectifs')]);
    set('Besoins (formation, moyens)', [a('besoins'), a('conditions') && `Charge et organisation : ${a('conditions')}`]);
    set('Observations du salarié', [a('remarques')]);
    notes.push('Les objectifs doivent être réalistes, mesurables et connus à l\'avance. Les critères d\'évaluation doivent avoir été portés à la connaissance du salarié (art. L1222-3).');
  } else {
    set('Intégration et conditions de travail', [a('integration'), a('missions') && `Missions : ${a('missions')}`, a('cfa') && `Centre de formation : ${a('cfa')}`]);
    set('Points positifs', [a('positif')]);
    set('Difficultés et besoins', [a('difficultes'), a('besoins')]);
    set('Actions convenues', ['']);
    set('Observations du salarié', [a('remarques')]);
    if (kind === 'apprenti') notes.push('Pensez à faire le lien avec le centre de formation (livret d\'apprentissage, résultats, rythme de l\'alternance).');
  }
  return { sections: out, notes };
}

/** Type de questionnaire d'après l'entretien prévu. */
function kindOf(rule) {
  if (!rule) return 'suivi';
  if (rule.id === 'pro') return 'pro';
  if (rule.id === 'bilan6') return 'bilan6';
  if (/apprenti|alternan/i.test(rule.name)) return 'apprenti';
  if (/annuel|évaluation|evaluation/i.test(rule.name)) return 'annuel';
  return 'suivi';
}

module.exports = { KINDS, QUESTIONS, PHRASES, draft, kindOf };
