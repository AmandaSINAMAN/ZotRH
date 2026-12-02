'use strict';
// Logo de l'entreprise sur les documents produits par ZotRH : apposé en haut à droite de chaque page,
// après génération du PDF (contrats, courriers, certificats, bulletins, fiches, modèles de l'entreprise).
// Les documents importés tels quels (PDF déposés, documents signés) ne sont jamais modifiés.

const { PDFDocument } = require('pdf-lib');

let loader = null; // (companyId) => { bytes, mime } | null, fourni par l'application
const setLoader = (fn) => { loader = fn; };

/** Type d'image accepté (PNG ou JPEG), d'après son contenu. */
function imageType(buf) {
  if (buf && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf && buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  return null;
}

/** Appose le logo sur un PDF (toutes les pages, ou la première seulement). */
async function stamp(pdfBuf, logo, { allPages = true, maxW = 110, maxH = 38 } = {}) {
  if (!logo || !logo.bytes) return pdfBuf;
  const pdf = await PDFDocument.load(pdfBuf);
  const img = logo.mime === 'image/png' ? await pdf.embedPng(logo.bytes) : await pdf.embedJpg(logo.bytes);
  const k = Math.min(maxW / img.width, maxH / img.height, 1);
  const w = img.width * k, h = img.height * k;
  const pages = pdf.getPages();
  for (const p of allPages ? pages : pages.slice(0, 1)) {
    const { width, height } = p.getSize();
    p.drawImage(img, { x: width - 40 - w, y: height - 14 - h, width: w, height: h });
  }
  return Buffer.from(await pdf.save());
}

/** Appose le logo de l'entreprise s'il existe ; en cas de problème, le document reste sans logo. */
async function apply(companyId, pdfBuf, opts) {
  try {
    const logo = loader ? loader(companyId) : null;
    return logo ? await stamp(pdfBuf, logo, opts) : pdfBuf;
  } catch { return pdfBuf; }
}

module.exports = { setLoader, imageType, stamp, apply };
