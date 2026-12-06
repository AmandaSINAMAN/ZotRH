'use strict';

const { openDb } = require('./db');
const { createApp } = require('./app');

// Vérifie la clé de chiffrement dès le démarrage (en production, pas de clé = pas de démarrage).
try { require('./lib/secret').encrypt('vérification'); } catch (e) { console.error(e.message); process.exit(1); }
if (process.env.NODE_ENV === 'production' && !/^[0-9a-f]{64}$/i.test(process.env.ZOTRH_DATA_KEY || '')) {
  console.error('ZOTRH_DATA_KEY doit contenir 64 caractères hexadécimaux'); process.exit(1);
}

const port = Number(process.env.PORT || 3000);
// En production, ZotRH n'écoute que sur la machine elle-même : le serveur HTTPS (Caddy) fait l'intermédiaire.
const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0');
const db = openDb();
const app = createApp(db);
const server = app.listen(port, host, () => console.log(`ZotRH en écoute sur http://${host}:${port}`));
// Après chaque démarrage (donc chaque mise à jour) : vérification complète des documents, en arrière-plan
setTimeout(() => { app.locals.repairAll?.().catch(() => {}); }, 8000).unref();

// Une erreur imprévue dans une tâche de fond (lecture d'un PDF abîmé…) est notée sans arrêter le serveur
process.on('unhandledRejection', (err) => console.error('[erreur non gérée]', err?.message || err));

// Arrêt propre (mise à jour, redémarrage du serveur) : on finit les requêtes en cours puis on ferme la base.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => { try { db.close(); } catch { /* déjà fermée */ } process.exit(0); });
    setTimeout(() => process.exit(0), 10000).unref();
  });
}
