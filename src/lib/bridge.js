'use strict';
// Client Bridge (open banking) : liste des banques et initiation de virements groupés.
// L'éditeur ZotRH a UN compte Bridge (BRIDGE_CLIENT_ID / BRIDGE_CLIENT_SECRET) ; chaque entreprise
// cliente valide ses virements dans sa propre banque. L'argent ne transite jamais par ZotRH.
// Documentation : https://docs.bridgeapi.io/docs/initiate-your-first-payment-1

const BASE = process.env.BRIDGE_API_URL || 'https://api.bridgeapi.io';
const VERSION = '2025-01-15';

function configured() {
  return Boolean(process.env.BRIDGE_CLIENT_ID && process.env.BRIDGE_CLIENT_SECRET);
}

async function call(method, path, body, fetchImpl = fetch) {
  if (!configured()) throw Object.assign(new Error('Connexion bancaire non configurée sur ce serveur'), { status: 503 });
  const res = await fetchImpl(BASE + path, {
    method,
    headers: {
      'Bridge-Version': VERSION,
      'Client-Id': process.env.BRIDGE_CLIENT_ID,
      'Client-Secret': process.env.BRIDGE_CLIENT_SECRET,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.errors?.[0];
    const msg = e?.code === 'forbidden'
      ? "Bridge refuse l'accès au paiement : activez « Bank payment » (et le paiement groupé) sur l'application Bridge"
      : `Bridge : ${e?.message || res.status}`;
    throw Object.assign(new Error(msg), { status: 502, bridge: data });
  }
  return data;
}

let providersCache = null;
/** Banques françaises compatibles avec le paiement groupé (mise en cache 12 h). */
async function bulkProviders(fetchImpl) {
  if (providersCache && providersCache.at > Date.now() - 12 * 3600000) return providersCache.list;
  const list = [];
  let path = '/v3/providers?limit=500&country_code=FR';
  for (let i = 0; path && i < 10; i++) {
    const page = await call('GET', path, null, fetchImpl);
    for (const p of page.resources || []) {
      if ((p.capabilities || []).includes('bulk_payment')) {
        list.push({ id: p.id, name: p.name, max_transactions: p.payment_metadata?.nb_max_transactions ?? null,
          sandbox: (p.payment_metadata?.provider_environments || []).includes('sandbox') });
      }
    }
    path = page.pagination?.next_uri || null;
  }
  list.sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  providersCache = { at: Date.now(), list };
  return list;
}

/**
 * Prépare la demande de paiement groupé des salaires.
 * @returns {{id:string, consent_url:string, status:string}}
 */
async function createSalaryPayment({ company, providerId, callbackUrl, period, payments, executionDate }, fetchImpl) {
  const body = {
    callback_url: callbackUrl,
    provider_id: providerId,
    client_reference: `ZOTRH-${company.id}-${period}`,
    user: { company_name: company.name.slice(0, 100), external_reference: `zotrh-company-${company.id}` },
    transactions: payments.map((p) => ({
      amount: p.amountCents / 100,
      currency: 'EUR',
      label: `Salaire ${period}`,
      beneficiary: { first_name: p.firstName.slice(0, 50), last_name: p.lastName.slice(0, 50), iban: p.iban },
      client_reference: p.ref,
      end_to_end_id: p.ref,
      ...(executionDate ? { execution_date: executionDate } : {}),
    })),
  };
  return call('POST', '/v3/payment/payment-requests', body, fetchImpl);
}

async function getPaymentRequest(id, fetchImpl) {
  return call('GET', `/v3/payment/payment-requests/${encodeURIComponent(id)}`, null, fetchImpl);
}

// Statuts Bridge (ISO 20022 simplifié) traduits pour l'écran.
const STATUS_LABELS = {
  CREA: 'Créé, en attente de validation dans la banque', ACTC: 'Créé dans la banque, en attente de validation',
  PDNG: 'Validé par la banque, exécution en cours', ACSC: 'Exécuté par la banque', PART: 'Partiellement exécuté : voir le détail',
  RJCT: 'Refusé par la banque', CANC: 'Annulé',
};

module.exports = { configured, bulkProviders, createSalaryPayment, getPaymentRequest, STATUS_LABELS };
