'use strict';
// Lecture des coordonnées personnelles d'un salarié dans ses documents (fiche d'embauche, CV, contrat, avenant).
// Prudence : on ne retient que ce qui est clairement à lui. Les coordonnées de l'entreprise, de ses collègues
// ou d'un organisme sont écartées, et un e-mail n'est retenu que s'il porte son nom (ou s'il est seul sur un CV).

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
// Messageries grand public : une adresse chez eux n'est jamais l'adresse de l'entreprise
const PUBLIC_MAIL = /^(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|icloud|me|mac|orange|wanadoo|sfr|neuf|free|laposte|bbox|aol|protonmail|proton|gmx|zeop|canl|izi|outremer-telecom|only)\./;
const GENERIC_LOCAL = /^(contact|info|infos|rh|drh|paie|compta|comptabilite|direction|accueil|admin|secretariat|recrutement|noreply|no-reply|ne-pas-repondre|service|bonjour|hello)\b/;

const domainOf = (mail) => String(mail || '').toLowerCase().split('@')[1] || '';
/** Domaines de messagerie de l'entreprise (adresses pro des salariés, comptes des administrateurs), hors messageries grand public. */
function companyDomains(mails) {
  const d = new Set();
  for (const m of mails) { const x = domainOf(m); if (x && !PUBLIC_MAIL.test(x)) d.add(x); }
  return d;
}
/** Le domaine appartient-il à l'entreprise ? Domaine déjà vu sur une adresse pro, ou qui reprend le nom de l'entreprise (disciplina.re ↔ DISCIPLINA REUNION). */
function isCompanyDomain(domain, domains, companyName) {
  const d = String(domain || '').toLowerCase();
  if (!d || PUBLIC_MAIL.test(d)) return false;
  if (domains && domains.has(d)) return true;
  const base = norm(d.split('.').slice(0, -1).join('')).replace(/[^a-z0-9]/g, '');
  const words = norm(companyName).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !/^(sarl|sas|sasu|eurl|reunion|societe|association|groupe)$/.test(w));
  return base.length >= 4 && words.some((w) => base.includes(w) || w.includes(base));
}
const digits = (p) => String(p || '').replace(/\D/g, '').replace(/^(00)?262/, '0').replace(/^33/, '0');

/**
 * @param {string} text texte du document
 * @param {object} o { first, last, kind, domains:Set, excludePhones:[], excludeText:[] }
 * @returns {{email?, phone?, address?, postal_code?, city?}}
 */
function extractPerso(text, o) {
  const out = {};
  const raw = String(text || '').replace(/ /g, ' ');
  const T = raw.replace(/\s+/g, ' ');
  const first = norm(o.first).replace(/[^a-z]/g, ''), last = norm(o.last).replace(/[^a-z]/g, '');
  const banPhones = new Set((o.excludePhones || []).map(digits).filter(Boolean));
  const domains = o.domains || new Set();

  // E-mail : porte le nom ou le prénom du salarié ; sur un CV ou une fiche de renseignements, une adresse seule suffit
  const mails = [...new Set((T.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).map((m) => m.toLowerCase().replace(/\.$/, '')))]
    .filter((m) => !isCompanyDomain(domainOf(m), domains, o.company) && !GENERIC_LOCAL.test(m.split('@')[0]) && !/urssaf|impots|gouv|ameli|caf\.|pole-emploi|francetravail|net-entreprises/.test(domainOf(m)));
  const local = (m) => norm(m.split('@')[0]).replace(/[^a-z]/g, '');
  const named = mails.filter((m) => (last.length > 2 && local(m).includes(last)) || (first.length > 2 && local(m).includes(first)));
  if (named.length) out.email = named[0];
  else if (mails.length === 1 && /cv|fiche/.test(o.kind || '')) out.email = mails[0];

  // Téléphone : portable de La Réunion ou numéro annoncé « Tél / Portable / Mobile », hors numéros de l'entreprise
  const phoneRe = /(?:\+262|00\s?262|\+33)?\s?\(?0?\)?\s?[1-9](?:[\s.-]?\d{2}){4}/g;
  const cands = [];
  for (const m of T.matchAll(phoneRe)) {
    const d = digits(m[0]);
    if (d.length !== 10 || banPhones.has(d)) continue;
    const before = norm(T.slice(Math.max(0, m.index - 40), m.index));
    if (/siret|siren|ape|naf|tva|iban|bic|securite sociale|n[o°] ss|matricule|urssaf|fax/.test(before)) continue;
    const labelled = /(tel|telephone|portable|mobile|gsm|cell)[^a-z]{0,6}$/.test(before.trim()) || /(tel|telephone|portable|mobile)\s*[:.]?\s*$/.test(before);
    const mobile = /^0(69[2-3]|6|7)/.test(d);
    cands.push({ d, labelled, mobile, pos: m.index });
  }
  // Contrat : l'entreprise y figure d'abord ; seul un portable annoncé après le nom du salarié est le sien
  const nameAt = last.length > 2 ? norm(T).indexOf(last) : -1;
  const pick = /contrat/.test(o.kind || '') ? cands.find((c) => c.labelled && c.mobile && nameAt >= 0 && c.pos > nameAt) : cands.find((c) => c.labelled && c.mobile) || cands.find((c) => c.labelled) || (/cv|fiche/.test(o.kind || '') ? cands.find((c) => c.mobile) : null);
  if (pick) out.phone = /^0(69[2-3]|26[2-3])/.test(pick.d) ? `${pick.d.slice(0, 4)} ${pick.d.slice(4, 6)} ${pick.d.slice(6, 8)} ${pick.d.slice(8)}` : pick.d.replace(/(\d{2})(?=\d)/g, '$1 ').trim();

  // Adresse : « demeurant (au) … 97400 Saint-Denis », « Adresse : … », ou ligne avec un code postal, hors adresse de l'entreprise
  const ban = (o.excludeText || []).map((s) => norm(s).replace(/[^a-z0-9]/g, '')).filter((s) => s.length > 8);
  const addrRe = [
    /(?:demeurant|domicili[ée]e?|r[ée]sidant|habitant)\s*(?:au|a|à|:)?\s*(.{5,90}?)\s*,?\s*(\d{5})\s+([A-ZÉÈa-zéèêëàâîïôûç'’ -]{2,40}?)(?=[,.;]|\s{2}|\s(?:ci-apr|ne|n[ée]e|de nationalit|immatricul|titulaire|d.une|en qualit|ci-dessous|et|le|la)\b|$)/i,
    /adresse(?: postale| personnelle| du domicile)?\s*[:\-]\s*(.{5,90}?)\s*,?\s*(\d{5})\s+([A-ZÉÈa-zéèêëàâîïôûç'’ -]{2,40}?)(?=[,.;]|\s{2}|\s(?:t[ée]l|e-?mail|mail|n[ée]|date|portable|mobile)\b|$)/i,
  ];
  let a = null;
  for (const re of addrRe) { const m = re.exec(T); if (m) { a = m; break; } }
  if (!a && /cv|fiche/.test(o.kind || '')) a = /(\d{1,4}\s*(?:bis|ter)?,?\s+(?:rue|chemin|impasse|all[ée]e|avenue|boulevard|bd|route|lotissement|r[ée]sidence|cit[ée]|ruelle|sentier|place|lot|square)\b.{3,70}?)\s*,?\s*(97\d{3})\s+([A-ZÉÈa-zéèêëàâîïôûç'’ -]{2,40}?)(?=[,.;]|\s{2}|\s(?:t[ée]l|e-?mail|mail|portable|mobile|n[ée])\b|$)/i.exec(T);
  if (a) {
    const street = a[1].replace(/^[\s,:-]+|[\s,:-]+$/g, '').trim(), cp = a[2], city = a[3].trim().replace(/\s+/g, ' ');
    const flat = norm(`${street}${cp}${city}`).replace(/[^a-z0-9]/g, '');
    if (street.length >= 4 && !ban.some((b) => flat.includes(b) || b.includes(flat))) { out.address = street.slice(0, 200); out.postal_code = cp; out.city = city.slice(0, 80); }
  }
  return out;
}

module.exports = { extractPerso, companyDomains, isCompanyDomain, domainOf, PUBLIC_MAIL };
