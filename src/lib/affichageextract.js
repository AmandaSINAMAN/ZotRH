'use strict';
// Lecture, dans les documents importés, des informations de l'affichage obligatoire : médecine du travail,
// inspection du travail, référent harcèlement, convention collective, horaires collectifs, congés payés.
// Prudence : on ne retient que ce qui est annoncé clairement (« Inspection du travail : … », « IDCC 1516 »…).

const flat = (s) => String(s || '').replace(/[  ]/g, ' ').replace(/\s+/g, ' ').trim();
const cut = (s, n) => { const t = flat(s).replace(/^[\s,:;.\-–]+|[\s,;:\-–]+$/g, ''); return t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : t; };
const digits = (p) => String(p || '').replace(/\D/g, '').replace(/^(00)?262/, '0').replace(/^33/, '0');
const fmtPhone = (d) => (/^0(69[2-3]|26[2-3])/.test(d) ? `${d.slice(0, 4)} ${d.slice(4, 6)} ${d.slice(6, 8)} ${d.slice(8)}` : d.replace(/(\d{2})(?=\d)/g, '$1 ').trim());
const CITY = "[A-ZÉÈ][A-Za-zÉÈéèêëàâîïôûç'’ -]{1,35}?";
const STOP = "(?=[,.;]|\\s(?:t[ée]l|t[ée]l[ée]phone|fax|e-?mail|mail|courriel|www|site|cedex|bp|horaires?|ouvert|du lundi|le |la |les |m\\.|mme|madame|monsieur|inspect|n[°o])\\b|$)";

/** Adresse (rue … 97xxx Ville) dans un extrait. */
function addressIn(t) {
  const m = new RegExp(`((?:\\d{1,4}\\s*(?:bis|ter)?,?\\s+)?(?:rue|chemin|impasse|all[ée]e|avenue|av\\.|boulevard|bd|route|rte|place|lotissement|r[ée]sidence|immeuble|zac|za|zi|parc|centre|quai|cit[ée])\\b[^@]{3,80}?)\\s*,?\\s*(97\\d{3}|\\d{5})\\s+(${CITY})(?:\\s+cedex(?:\\s*\\d{0,2})?)?${STOP}`, 'i').exec(t);
  if (!m) return null;
  return cut(`${m[1]}, ${m[2]} ${m[3]}${/cedex/i.test(m[0]) ? ' Cedex' : ''}`, 160);
}
/** Téléphone fixe ou standard (annoncé « Tél » de préférence). */
function phoneIn(t) {
  const re = /(?:\+262|00\s?262|\+33)?\s?\(?0?\)?\s?[1-9](?:[\s.-]?\d{2}){4}/g;
  let first = null;
  for (const m of t.matchAll(re)) {
    const d = digits(m[0]); if (d.length !== 10) continue;
    const before = t.slice(Math.max(0, m.index - 25), m.index).toLowerCase();
    if (/siret|siren|fax|iban|bic|urssaf|matricule|n[°o] ?ss/.test(before)) continue;
    if (/t[ée]l|t[ée]l[ée]phone|standard|accueil|joindre|appel/.test(before)) return fmtPhone(d);
    first = first || fmtPhone(d);
  }
  return first;
}
const emailIn = (t) => (t.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i) || [])[0]?.toLowerCase().replace(/\.$/, '') || null;
const PERSON = "((?:M\\.|Mme|Mlle|Madame|Monsieur)\\s+[A-ZÉÈ][A-Za-zÉÈéèêëàâîïôûç'’-]+(?:\\s+[A-ZÉÈ][A-Za-zÉÈéèêëàâîïôûç'’-]+){0,2})";

/** Service de prévention et de santé au travail : nom, adresse, téléphone (attestation de suivi, fiche d'aptitude, DPAE, règlement). */
function medecine(t) {
  const out = {};
  const named = new RegExp(`(?:service (?:de |interentreprises de )?(?:pr[ée]vention et de )?sant[ée] au travail|m[ée]decine du travail|SPSTI?)\\s*(?:\\(SPSTI?\\))?\\s*[:\\-–]\\s*([A-Z0-9][A-Za-z0-9ÉÈéèêëàâîïôûç'’&. -]{1,60}?)${STOP}`, 'i').exec(t)
    || /\b([A-Z][A-Z0-9&'’-]{1,12}(?:\s+(?:R[ée]union|R[EÉ]UNION|974|OI|Sud|Nord|Est|Ouest))?)\s*(?:[-–,(]\s*)?service (?:de |interentreprises de )?(?:pr[ée]vention et de )?sant[ée] au travail/.exec(t);
  const anchor = named || /service (?:de |interentreprises de )?(?:pr[ée]vention et de )?sant[ée] au travail|m[ée]decine du travail/i.exec(t);
  if (!anchor) return out;
  if (named) { const n = cut(named[1], 80); if (n.length >= 2 && !/^(le|la|les|un|une|du|de|des|votre|son|sa)\b/i.test(n)) out.nom = n; }
  const win = t.slice(anchor.index, anchor.index + 420);
  const a = addressIn(win); if (a) out.adresse = a;
  const p = phoneIn(win); if (p) out.telephone = p;
  return out;
}

/** Inspection du travail (DEETS, unité de contrôle) : inspecteur, adresse, téléphone — souvent dans le règlement intérieur ou un affichage existant. */
function inspection(t) {
  const out = {};
  const anchor = /inspection du travail|\bDEETS\b|unit[ée] de contr[ôo]le|section d'inspection/i.exec(t);
  if (!anchor) return out;
  const win = t.slice(Math.max(0, anchor.index - 40), anchor.index + 480);
  const who = new RegExp(`inspect(?:eur|rice)(?: du travail)?(?: comp[ée]tente?)?\\s*[:\\-–]?\\s*${PERSON}`, 'i').exec(win);
  if (who) out.nom = cut(who[1], 80);
  const a = addressIn(win); if (a) out.adresse = a;
  const p = phoneIn(win); if (p) out.telephone = p;
  return out;
}

/** Référent(e) harcèlement sexuel et agissements sexistes. */
function referent(t) {
  const out = {};
  const m = new RegExp(`r[ée]f[ée]rent(?:e|s|es)?\\s*(?:\\(e\\)\\s*)?(?:CSE\\s*)?(?:en mati[èe]re de |de lutte contre (?:le )?|contre (?:le )?)?harc[èe]lement[^:]{0,80}?(?:est|:|–|-)\\s*${PERSON}`, 'i').exec(t);
  if (!m) return out;
  out.nom = cut(m[1], 80);
  const win = t.slice(m.index + m[0].length, m.index + m[0].length + 200);
  const c = [emailIn(win), phoneIn(win)].filter(Boolean);
  if (c.length) out.contact = c.join(' · ');
  return out;
}

/** Convention collective : intitulé et IDCC (bulletins, contrats, règlement). */
function convention(t) {
  const m = /convention collective(?: nationale)?(?: de travail)?(?: applicable)?\s*[:\-–]?\s*((?:des|de la|du|de l['’]|de)\s+[^():;]{4,110}?)\s*[(,\-–]?\s*(?:IDCC|brochure)\s*(?:n[°o]\s*)?:?\s*(\d{3,4})/i.exec(t)
    || /convention collective\s*[:\-–]\s*([A-Za-zÉÈéèêëàâîïôûç'’ ,-]{4,110}?)\s*[(,\-–]?\s*IDCC\s*(?:n[°o]\s*)?:?\s*(\d{3,4})/i.exec(t);
  if (m) return { intitule: cut(`Convention collective ${/^(des|de|du)\b/i.test(m[1].trim()) ? 'nationale ' : ''}${m[1].trim()} (IDCC ${m[2]})`, 200), idcc: m[2] };
  const i = /\bIDCC\s*(?:n[°o]\s*)?:?\s*(\d{3,4})\b/i.exec(t);
  return i ? { idcc: i[1] } : {};
}

/** Horaires collectifs et repos (règlement intérieur, note de service, affichage existant). */
function horaires(t) {
  const parts = [];
  const h = /((?:du|le|les)\s+lundis?\s+au\s+(?:vendredi|samedi|jeudi|dimanche)s?[^.;]{0,40}?\d{1,2}\s*[h:]\s*\d{0,2}[^.;]{0,160})/i.exec(t)
    || /horaires? (?:collectifs?|de travail|d'ouverture)[^:.]{0,30}[:\-–]\s*([^.;]{10,220})/i.exec(t);
  if (h) parts.push(cut(h[1], 240));
  const pause = /(pause (?:d[ée]jeuner|m[ée]ridienne|repas)?[^.;]{0,30}?(?:\d{1,2}\s*(?:h|min|minutes)|de\s+\d{1,2}\s*h)[^.;]{0,80})/i.exec(t);
  if (pause && parts.length) parts.push(cut(pause[1], 140));
  const repos = /(repos hebdomadaire[^.;]{0,20}?(?:[:\-–]|est|le)\s*[^.;]{3,80})/i.exec(t);
  if (repos) parts.push(cut(repos[1], 120));
  return parts.length ? { horaires: parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('. ').slice(0, 600) } : {};
}

/**
 * Horaires tels qu'écrits dans le règlement intérieur : le paragraphe sous l'intitulé « Horaires (de travail) »
 * ou « Durée du travail », jusqu'à l'article suivant. À défaut, la lecture générale (« du lundi au vendredi… »).
 */
function horairesReglement(t) {
  const head = /(?:article\s*\d+[a-z]?\s*[-–:.]?\s*)?(?:les\s+)?(?:horaires?(?:\s+(?:de\s+travail|collectifs?|d['’]ouverture))?|dur[ée]e(?:\s+et\s+horaires?)?\s+du\s+travail)\s*[:.\-–]?\s*/gi;
  let best = null;
  for (const m of t.matchAll(head)) {
    const start = m.index + m[0].length;
    let body = t.slice(start, start + 900);
    const end = body.search(/\b(?:article|chapitre|titre)\s+(?:\d|[IVX]+\b)|\bsection\s+\d/i);
    if (end > 0) body = body.slice(0, end);
    body = cut(body, 700);
    // Un vrai paragraphe : au moins une phrase, et qui parle d'heures, de jours ou de l'horaire
    if (body.length < 25 || !/\d{1,2}\s*[h:]|\bheures?\b|lundi|horaire|affich|repos|pause/i.test(body)) continue;
    const score = (/\d{1,2}\s*[h:]\s*\d{0,2}/.test(body) ? 2 : 0) + (/lundi|vendredi|samedi/i.test(body) ? 1 : 0) + (/^article/i.test(m[0]) ? 1 : 0);
    if (!best || score > best.score) best = { score, text: body };
  }
  if (best) return { horaires: best.text.charAt(0).toUpperCase() + best.text.slice(1) };
  return horaires(t);
}

/** Congés payés : période de prise et ordre des départs. */
function conges(t) {
  const out = {};
  const MOIS = '(?:janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)';
  const p = new RegExp(`p[ée]riode (?:de prise |l[ée]gale |des |de )?(?:des )?cong[ée]s(?: pay[ée]s)?[^.;]{0,60}?(du\\s+1(?:er)?\\s+${MOIS}\\s+au\\s+\\d{1,2}\\s+${MOIS})`, 'i').exec(t)
    || new RegExp(`cong[ée]s pay[ée]s[^.;]{0,80}?(du\\s+1(?:er)?\\s+${MOIS}\\s+au\\s+\\d{1,2}\\s+${MOIS})`, 'i').exec(t);
  if (p) out.periode = cut(p[1].charAt(0).toUpperCase() + p[1].slice(1), 120);
  const o = /(ordre des d[ée]parts[^.]{10,280})/i.exec(t);
  if (o) out.ordre = cut(o[1].charAt(0).toUpperCase() + o[1].slice(1), 300);
  return out;
}

/** Tout ce qu'on peut lire dans un texte, par rubrique de l'affichage. */
function extractAffichage(text, { kind } = {}) {
  const t = flat(text);
  if (!t) return {};
  const r = {};
  const put = (k, v) => { if (v && Object.keys(v).length) r[k] = v; };
  // Médecine du travail : documents de suivi, DPAE, règlement, affichages
  if (kind !== 'bulletin') put('medecine', medecine(t));
  if (kind !== 'bulletin' && kind !== 'medecine') put('inspection', inspection(t));
  put('convention', convention(t));
  if (['entreprise', 'affichage'].includes(kind)) { put('referent', referent(t)); put('horaires', horaires(t)); put('conges', conges(t)); }
  return r;
}

module.exports = { extractAffichage, medecine, inspection, referent, convention, horaires, horairesReglement, conges, addressIn, phoneIn };
