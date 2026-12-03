'use strict';
// Prénoms et noms : mise en forme « Prénom NOM » et repérage des fiches où les deux sont inversés
// (tableaux écrits tout en majuscules « LEBON EMILE », où le nom de famille vient en premier).

const strip = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
// Prénoms courants (France, La Réunion) : sert seulement à proposer le bon ordre, l'administrateur décide
const PRENOMS = new Set(`adam adele adrien agathe agnes alain alexandra alexandre alexandrine alexia alexis alice aline alix amandine amanda amaury ambre amelie anais andre andrea andy angelique angele anna anne annabelle annie anthony antoine antonin arnaud arthur audrey aurelie aurelien axel axelle baptiste barbara bastien beatrice benedicte benjamin benoit bernard bertrand blandine brigitte bruno camille capucine carine carla carole caroline catherine cecile cedric celia celine chantal charles charlie charline charlotte chloe christelle christian christine christophe claire clara clarisse claude claudia clement clemence coline coralie corinne cyril cyrille damien daniel danielle david delphine denis denise didier dimitri dominique dylan eddy edith edouard elena eliane elisa elisabeth elise ella elodie eloise eloi emile emilie emma emmanuel emmanuelle enzo eric estelle esteban ethan etienne eva evan eve evelyne fabien fabienne fabrice fanny florence florent florian francis francine franck francois francoise frederic gabin gabriel gabrielle gael gaelle gaetan gerald gerard geraldine gilbert gilles ginette gisele gregory guillaume guy gwenaelle gwendoline hannah helene henri herve hugo hugues ibrahim ines irene isabelle jacqueline jacques jade james jean jeanne jennifer jeremie jeremy jerome jessica joel joelle johan johanna jonathan jordan jose josephine josiane julia julie julien juliette justine karine karen kevin killian laetitia lara laura laure laurence laurent lea leana leo leon leonie lilou lina lisa loic lola lou louis louise luc luca lucas lucie lucien lucile ludivine ludovic lydie lyna madeleine maelle maeva maeva manon marc marcel margaux margot maria marie marine marion martin martine mathieu mathilde matheo mathis maud maurice maxence maxime melanie melissa michael michel micheline mickael mireille monique morgane muriel myriam nadia nadine nathalie nathan nicolas nicole noah noe noemie oceane odile olivia olivier oscar pascal pascale patrice patricia patrick paul paule pauline perrine philippe pierre quentin rachel rachelle raphael raphaelle regine remi renaud rene richard robert robin rodrigue roger romain romane rose roxane sabine sabrina sacha samuel sandra sandrine sarah sebastien serge severine simon simone solene sophie stephane stephanie steve suzanne sylvain sylvie tatiana teddy theo theophile thibault thierry thomas timothee tom tony valentin valentine valerie vanessa victor victoria vincent virginie xavier yann yannick yasmine yoann yves yvette yvonne zoe`.split(/\s+/));
const isPrenom = (w) => String(w || '').split(/[\s-]+/).filter(Boolean).some((x) => PRENOMS.has(strip(x)));

/** « EMILE » ou « jean-pierre » → « Emile », « Jean-Pierre » ; un prénom déjà écrit normalement ne change pas. */
function capFirst(s) {
  const t = String(s || '').trim();
  if (!t || (t !== t.toUpperCase() && t !== t.toLowerCase())) return t;
  return t.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
}
const allCaps = (s) => { const t = String(s || '').trim(); return t.length > 1 && t === t.toUpperCase() && /\p{L}/u.test(t); };

/**
 * Nom complet d'une seule case : « Prénom NOM » ou « NOM Prénom » → les mots en majuscules forment le nom.
 * Tout en majuscules (« LEBON EMILE ») : usage des tableaux RH, le nom vient d'abord ; si le premier mot est un
 * prénom connu et pas le dernier (« EMILE LEBON »), on garde l'ordre prénom puis nom.
 */
function splitFull(full) {
  const t = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (t.length < 2) return { first_name: capFirst(t[0] || ''), last_name: (t[0] || '').toUpperCase() };
  const up = t.map((w) => allCaps(w));
  if (up.some(Boolean) && !up.every(Boolean)) return { last_name: t.filter((_, i) => up[i]).join(' '), first_name: t.filter((_, i) => !up[i]).join(' ') };
  if (up.every(Boolean)) {
    if (isPrenom(t[0]) && !isPrenom(t[t.length - 1])) return { first_name: capFirst(t[0]), last_name: t.slice(1).join(' ') };
    return { last_name: t[0], first_name: capFirst(t.slice(1).join(' ')) };
  }
  return { first_name: t[0], last_name: t.slice(1).join(' ').toUpperCase() };
}

/**
 * Fiche à vérifier : prénom écrit tout en majuscules. Proposition : inverser si le « prénom » actuel n'est pas un
 * prénom connu alors que le nom en est un (ou si aucun des deux n'est connu, l'inversion reste proposée mais non cochée).
 */
function proposal(e) {
  if (!allCaps(e.first_name)) return null;
  const curFirst = isPrenom(e.first_name), curLast = isPrenom(e.last_name);
  const swapped = !curFirst && curLast;
  const keep = { first_name: capFirst(e.first_name), last_name: String(e.last_name || '').toUpperCase() };
  const swap = { first_name: capFirst(e.last_name), last_name: String(e.first_name || '').toUpperCase() };
  // Doute : les tableaux RH écrits en majuscules mettent le nom en premier, c'est l'inversion qui est proposée
  return { keep, swap, suggested: curFirst && !curLast ? 'keep' : 'swap', sure: swapped || (curFirst && !curLast) };
}

module.exports = { capFirst, splitFull, proposal, isPrenom, allCaps };
