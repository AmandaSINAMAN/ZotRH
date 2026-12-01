'use strict';
// Aides et droits dont peuvent bénéficier les salariés : informations générales et liens vers les sites officiels.
// Les montants et les conditions évoluent : ZotRH ne donne pas de montant, il oriente vers la source officielle
// et vers le simulateur public des droits sociaux.

const THEMES = {
  revenus: 'Revenus', logement: 'Logement', transport: 'Transport et trajets', sante: 'Santé', jeunes: 'Jeunes et alternants',
  formation: 'Formation', famille: 'Famille et énergie', local: 'À La Réunion',
};

const AIDES = [
  { id: 'prime_activite', theme: 'revenus', title: "Prime d'activité", who: 'Salariés aux revenus modestes, dès 18 ans (apprentis et étudiants salariés sous conditions de salaire)',
    text: "Complément de revenus versé chaque mois par la CAF. La demande se fait en ligne ; un simulateur indique si vous y avez droit.", link: 'https://www.caf.fr', source: 'caf.fr' },
  { id: 'logement_caf', theme: 'logement', title: 'Aides au logement (APL, ALS, ALF)', who: 'Locataires ou colocataires, selon les ressources',
    text: "Aide de la CAF pour payer le loyer. Simulation et demande en ligne.", link: 'https://www.caf.fr', source: 'caf.fr' },
  { id: 'action_logement', theme: 'logement', title: 'Action Logement : caution, dépôt de garantie, aides aux jeunes',
    who: "Salariés d'entreprises du secteur privé, alternants",
    text: "Garantie Visale (caution gratuite pour le propriétaire), avance du dépôt de garantie, aide au loyer pour les alternants de moins de 30 ans (Mobili-Jeune), aides en cas de mobilité professionnelle.", link: 'https://www.actionlogement.fr', source: 'actionlogement.fr' },
  { id: 'frais_reels', theme: 'transport', title: 'Frais réels de trajet (impôt sur le revenu)', who: 'Salariés qui font beaucoup de kilomètres pour aller travailler',
    text: "Au lieu de l'abattement forfaitaire de 10 %, vous pouvez déduire vos frais réels de trajet domicile-travail (barème kilométrique) dans votre déclaration de revenus. Intéressant pour les grands rouleurs.", link: 'https://www.impots.gouv.fr', source: 'impots.gouv.fr' },
  { id: 'carburant', theme: 'transport', title: 'Aides au carburant pour les « grands rouleurs »', who: 'Selon les dispositifs en vigueur',
    text: "L'État met parfois en place des aides ponctuelles (indemnité carburant, aides aux grands rouleurs). Elles varient d'une année à l'autre : vérifiez ce qui existe en ce moment.", link: 'https://www.service-public.fr', source: 'service-public.fr' },
  { id: 'transport_employeur', theme: 'transport', title: 'Abonnement de bus ou de car : 50 % payés par l\'employeur', who: 'Salariés qui utilisent un abonnement de transport en commun (Car Jaune, réseaux de bus…) pour venir travailler',
    text: "C'est obligatoire : l'employeur rembourse au moins la moitié de l'abonnement, sur justificatif (gardez votre abonnement ou votre facture). Si vous travaillez moins d'un mi-temps, le remboursement est calculé au prorata de vos heures. Il apparaît sur votre bulletin de paie et n'est pas imposable. Si vous venez en voiture, cette règle ne s'applique pas.", link: 'https://www.service-public.fr', source: 'service-public.fr' },
  { id: 'prime_transport', theme: 'transport', title: 'Prime de transport et forfait mobilités durables', who: 'Salariés qui viennent en voiture, en vélo, en covoiturage…, selon ce que prévoit l\'entreprise',
    text: "Ces aides sont facultatives : l'employeur choisit de les verser ou non, avec les mêmes règles pour tous. Elles ne sont pas soumises aux cotisations ni à l'impôt jusqu'à un plafond annuel. Demandez au service RH ce que prévoit votre entreprise.", link: 'https://www.urssaf.fr', source: 'urssaf.fr' },
  { id: 'css', theme: 'sante', title: 'Complémentaire santé solidaire (CSS)', who: 'Personnes aux ressources modestes',
    text: "Complémentaire santé gratuite ou à faible coût selon les ressources. Elle permet aussi d'être dispensé de la mutuelle d'entreprise.", link: 'https://www.ameli.fr', source: 'ameli.fr' },
  { id: 'permis_apprentis', theme: 'jeunes', title: 'Aide au permis de conduire pour les apprentis', who: 'Apprentis majeurs préparant le permis B',
    text: "Aide de l'État pour financer le permis de conduire. La demande passe par le CFA.", link: 'https://www.service-public.fr', source: 'service-public.fr' },
  { id: '1jeune1solution', theme: 'jeunes', title: '1 jeune, 1 solution : aides pour les moins de 30 ans', who: 'Jeunes de moins de 30 ans',
    text: "Toutes les aides pour les jeunes au même endroit (logement, transport, santé, permis…), avec un simulateur.", link: 'https://www.1jeune1solution.gouv.fr', source: '1jeune1solution.gouv.fr' },
  { id: 'cpf', theme: 'formation', title: 'Mon compte formation (CPF)', who: 'Tous les salariés',
    text: "Vos droits à la formation se cumulent chaque année. Consultez votre solde et les formations finançables.", link: 'https://www.moncompteformation.gouv.fr', source: 'moncompteformation.gouv.fr' },
  { id: 'famille_caf', theme: 'famille', title: 'Allocations familiales et aides à la naissance', who: 'Parents',
    text: "Allocations, prime de naissance, aide à la garde d'enfants : simulation et demande à la CAF.", link: 'https://www.caf.fr', source: 'caf.fr' },
  { id: 'cheque_energie', theme: 'famille', title: 'Chèque énergie', who: 'Foyers aux revenus modestes',
    text: "Aide pour payer les factures d'énergie, envoyée automatiquement selon la déclaration de revenus.", link: 'https://chequeenergie.gouv.fr', source: 'chequeenergie.gouv.fr' },
  { id: 'region_reunion', theme: 'local', title: 'Aides de la Région et du Département', who: 'Habitants de La Réunion',
    text: "La Région Réunion et le Département proposent des aides (transport, formation, mobilité, permis…) qui changent selon les années. Consultez leurs sites pour les dispositifs en cours.", link: 'https://regionreunion.com', source: 'regionreunion.com' },
];

module.exports = { THEMES, AIDES, SIMULATEUR: 'https://www.mesdroitssociaux.gouv.fr' };
