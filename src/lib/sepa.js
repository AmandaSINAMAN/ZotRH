'use strict';
// Génération d'un ordre de virement SEPA (pain.001.001.03) pour les salaires,
// à déposer dans l'espace bancaire de l'entreprise (virement groupé, catégorie SALA).

const { normalizeIban, isValidIban, isValidBic } = require('./iban');

/** Jeu de caractères SEPA : latin de base, accents translittérés. */
function sepaText(s, max = 70) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = (cents) => (cents / 100).toFixed(2);

/**
 * @param {object} p
 * @param {{name:string, iban:string, bic:string}} p.debtor
 * @param {Array<{name:string, iban:string, bic?:string, amountCents:number, ref:string}>} p.payments
 * @param {string} p.executionDate YYYY-MM-DD
 * @param {string} p.label ex. "Salaire 2026-11"
 * @param {string} p.messageId identifiant unique
 * @returns {{xml:string, count:number, totalCents:number}}
 */
function buildSalaryTransfer({ debtor, payments, executionDate, label, messageId, now = new Date() }) {
  if (!isValidIban(debtor.iban)) throw new Error("IBAN de l'entreprise invalide");
  if (!isValidBic(debtor.bic)) throw new Error("BIC de l'entreprise invalide");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(executionDate)) throw new Error("Date d'exécution invalide");
  const lines = payments.filter((p) => p.amountCents > 0);
  if (!lines.length) throw new Error('Aucun montant à virer');
  for (const p of lines) {
    if (!isValidIban(p.iban)) throw new Error(`IBAN invalide pour ${p.name}`);
    if (!Number.isInteger(p.amountCents)) throw new Error(`Montant invalide pour ${p.name}`);
  }
  const total = lines.reduce((s, p) => s + p.amountCents, 0);
  const msgId = sepaText(messageId, 35);
  const tx = lines.map((p) => `
      <CdtTrfTxInf>
        <PmtId><EndToEndId>${esc(sepaText(p.ref, 35))}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">${money(p.amountCents)}</InstdAmt></Amt>
        <CdtrAgt><FinInstnId>${p.bic && isValidBic(p.bic)
          ? `<BIC>${esc(p.bic.toUpperCase())}</BIC>`
          : '<Othr><Id>NOTPROVIDED</Id></Othr>'}</FinInstnId></CdtrAgt>
        <Cdtr><Nm>${esc(sepaText(p.name))}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${normalizeIban(p.iban)}</IBAN></Id></CdtrAcct>
        <Purp><Cd>SALA</Cd></Purp>
        <RmtInf><Ustrd>${esc(sepaText(label, 140))}</Ustrd></RmtInf>
      </CdtTrfTxInf>`).join('');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.03" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${esc(msgId)}</MsgId>
      <CreDtTm>${now.toISOString().slice(0, 19)}</CreDtTm>
      <NbOfTxs>${lines.length}</NbOfTxs>
      <CtrlSum>${money(total)}</CtrlSum>
      <InitgPty><Nm>${esc(sepaText(debtor.name))}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${esc(msgId)}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>${lines.length}</NbOfTxs>
      <CtrlSum>${money(total)}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl><CtgyPurp><Cd>SALA</Cd></CtgyPurp></PmtTpInf>
      <ReqdExctnDt>${executionDate}</ReqdExctnDt>
      <Dbtr><Nm>${esc(sepaText(debtor.name))}</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>${normalizeIban(debtor.iban)}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId><BIC>${esc(debtor.bic.toUpperCase())}</BIC></FinInstnId></DbtrAgt>
      <ChrgBr>SLEV</ChrgBr>${tx}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>
`;
  return { xml, count: lines.length, totalCents: total };
}

module.exports = { buildSalaryTransfer, sepaText };
