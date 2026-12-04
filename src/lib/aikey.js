'use strict';
// Clé de l'API d'IA lue dans l'environnement, nettoyée des erreurs de copie courantes
// (guillemets, espaces, fin de ligne Windows). Le diagnostic ne révèle jamais la clé.

const basic = (v) => String(v || '').trim().replace(/^["']+|["']+$/g, '').replace(/[\s\r\n]+/g, '');
/** La clé seule : si du texte a été collé avec (nom de la clé, date…), on garde le morceau « sk-ant-… ». */
const clean = (v) => {
  const m = String(v || '').match(/sk-ant-[A-Za-z0-9_-]{20,}/);
  return m ? m[0] : basic(v);
};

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
    masked_copy: /sk-ant-[A-Za-z0-9_-]*(\.\.\.|…|\*{3,})/.test(String(raw || '')), // copie de la version masquée de la liste
    extracted: Boolean(raw) && /sk-ant-/.test(String(raw)) && !basic(raw).startsWith('sk-ant-'),
    present: Boolean(key),
    length: key.length,
    starts_ok: key.startsWith('sk-ant-'),
    cleaned: Boolean(raw) && raw !== key, // guillemets, espaces ou fin de ligne retirés
    auth_token_too: Boolean(process.env.ANTHROPIC_AUTH_TOKEN),
  };
}

module.exports = { aiClientOptions, aiKeyDiagnostic };
