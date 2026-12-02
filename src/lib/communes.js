'use strict';
// Communes de La Réunion (code INSEE) et intercommunalité organisatrice des transports, qui fixe le taux
// du versement mobilité. Les taux changent par délibération : l'entreprise saisit le taux en vigueur
// (urssaf.fr › Versement mobilité, recherche par commune), ZotRH ne l'invente pas.

const AOM = {
  CINOR: 'CINOR (Nord)', TCO: 'TCO (Ouest)', CIVIS: 'CIVIS (Sud)', CASUD: 'CASUD (Sud)', CIREST: 'CIREST (Est)',
};

const COMMUNES = [
  ['97401', 'Les Avirons', 'CIVIS'], ['97402', 'Bras-Panon', 'CIREST'], ['97403', 'Entre-Deux', 'CASUD'], ['97404', "L'Étang-Salé", 'CIVIS'],
  ['97405', 'Petite-Île', 'CIVIS'], ['97406', 'La Plaine-des-Palmistes', 'CIREST'], ['97407', 'Le Port', 'TCO'], ['97408', 'La Possession', 'TCO'],
  ['97409', 'Saint-André', 'CIREST'], ['97410', 'Saint-Benoît', 'CIREST'], ['97411', 'Saint-Denis', 'CINOR'], ['97412', 'Saint-Joseph', 'CASUD'],
  ['97413', 'Saint-Leu', 'TCO'], ['97414', 'Saint-Louis', 'CIVIS'], ['97415', 'Saint-Paul', 'TCO'], ['97416', 'Saint-Pierre', 'CIVIS'],
  ['97417', 'Saint-Philippe', 'CASUD'], ['97418', 'Sainte-Marie', 'CINOR'], ['97419', 'Sainte-Rose', 'CIREST'], ['97420', 'Sainte-Suzanne', 'CINOR'],
  ['97421', 'Salazie', 'CIREST'], ['97422', 'Le Tampon', 'CASUD'], ['97423', 'Les Trois-Bassins', 'TCO'], ['97424', 'Cilaos', 'CIVIS'],
].map(([insee, name, aom]) => ({ insee, name, aom, aom_label: AOM[aom] }));

const byInsee = Object.fromEntries(COMMUNES.map((c) => [c.insee, c]));
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

/** Commune reconnue dans une adresse (« 12 rue …, 97400 Saint-Denis »). */
function fromAddress(address) {
  const a = norm(address);
  if (!a) return null;
  const found = [...COMMUNES].sort((x, y) => y.name.length - x.name.length).find((c) => a.includes(norm(c.name)));
  return found || null;
}

module.exports = { COMMUNES, AOM, byInsee, fromAddress };
