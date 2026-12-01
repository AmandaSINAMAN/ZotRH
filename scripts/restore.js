'use strict';
// Restauration d'une sauvegarde ZotRH : déchiffre et extrait dans un dossier vide, sans toucher aux données en place.
// Usage : node scripts/restore.js /chemin/zotrh-AAAA-MM-JJ-HH-MM.zrb /dossier/vide
// Ensuite (service arrêté) : remplacer la base et le coffre-fort par ceux extraits (voir docs/MISE-EN-LIGNE.md).

const { restore } = require('./backup');

const [file, target] = process.argv.slice(2);
if (!file || !target) {
  console.error('Usage : node scripts/restore.js <sauvegarde.zrb> <dossier vide>');
  process.exit(1);
}
restore(file, target)
  .then((r) => console.log(`Sauvegarde vérifiée et extraite :\n  base : ${r.db}\n  coffre-fort : ${r.vault}`))
  .catch((e) => { console.error(`Échec de la restauration : ${e.message}`); process.exit(1); });
