'use strict';

function normalizeIban(iban) {
  return String(iban || '').replace(/\s+/g, '').toUpperCase();
}

/** Contrôle ISO 13616 (clé modulo 97). */
function isValidIban(iban) {
  const s = normalizeIban(iban);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const rearranged = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const digit of v) rem = (rem * 10 + Number(digit)) % 97;
  }
  return rem === 1;
}

function isValidBic(bic) {
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(String(bic || '').toUpperCase());
}

function maskIban(iban) {
  const s = normalizeIban(iban);
  return s ? `${s.slice(0, 4)} •••• ${s.slice(-4)}` : '';
}

module.exports = { normalizeIban, isValidIban, isValidBic, maskIban };
