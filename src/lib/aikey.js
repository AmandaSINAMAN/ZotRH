'use strict';
// Clé de l'API d'IA lue dans l'environnement, nettoyée des erreurs de copie courantes
// (guillemets, espaces, fin de ligne Windows). Le diagnostic ne révèle jamais la clé.

const clean = (v) => String(v || '').trim().replace(/^["']+|["']+$/g, '').replace(/[\s\r\n]+/g, '');

function aiClientOptions() {
  const key = clean(process.env.ANTHROPIC_API_KEY);
  if (key) return { apiKey: key, authToken: null }; // la clé d'API seule, même si un autre jeton traîne
  const tok = clean(process.env.ANTHROPIC_AUTH_TOKEN);
  return tok ? { authToken: tok, apiKey: null } : null;
}

function aiKeyDiagnostic() {
  const raw = process.env.ANTHROPIC_API_KEY;
  const key = clean(raw);
  return {
    present: Boolean(key),
    length: key.length,
    starts_ok: key.startsWith('sk-ant-'),
    cleaned: Boolean(raw) && raw !== key, // guillemets, espaces ou fin de ligne retirés
    auth_token_too: Boolean(process.env.ANTHROPIC_AUTH_TOKEN),
  };
}

module.exports = { aiClientOptions, aiKeyDiagnostic };
