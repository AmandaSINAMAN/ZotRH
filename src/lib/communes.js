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

// Taux de référence du versement mobilité (%) et date d'effet, d'après la table Urssaf reprise par OpenFisca France
// (openfisca-france 177, fichier versement_transport/taux.json). Proposés seulement : à confirmer sur urssaf.fr.
const VM_REF = {"97401": [2.0, "2015-01-01"], "97402": [1.8, "2006-07-01"], "97403": [1.8, "2015-07-01"], "97404": [2.0, "2012-02-01"], "97405": [2.0, "2012-02-01"], "97406": [1.8, "2006-07-01"], "97407": [2.0, "2012-03-01"], "97408": [2.0, "2012-03-01"], "97409": [1.8, "2006-07-01"], "97410": [1.8, "2006-07-01"], "97411": [2.0, "2012-04-01"], "97412": [1.8, "2015-07-01"], "97413": [2.0, "2012-03-01"], "97414": [2.0, "2012-02-01"], "97415": [2.0, "2012-03-01"], "97416": [2.0, "2012-02-01"], "97417": [1.8, "2015-07-01"], "97418": [2.0, "2012-04-01"], "97419": [1.8, "2006-07-01"], "97420": [2.0, "2012-04-01"], "97421": [1.8, "2006-07-01"], "97422": [1.8, "2015-07-01"], "97423": [2.0, "2012-03-01"], "97424": [2.0, "2012-02-01"]};
for (const c of COMMUNES) { const r = VM_REF[c.insee]; if (r) { c.vm_ref = r[0]; c.vm_ref_since = r[1]; } }
const VM_REF_SOURCE = 'Urssaf, repris par OpenFisca France (version 177)';

const byInsee = Object.fromEntries(COMMUNES.map((c) => [c.insee, c]));
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

/** Commune reconnue dans une adresse (« 12 rue …, 97400 Saint-Denis »). */
function fromAddress(address) {
  const a = norm(address);
  if (!a) return null;
  const found = [...COMMUNES].sort((x, y) => y.name.length - x.name.length).find((c) => a.includes(norm(c.name)));
  return found || null;
}

module.exports = { COMMUNES, AOM, byInsee, fromAddress, VM_REF_SOURCE };
