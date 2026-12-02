'use strict';
// Documents de paie pour le comptable, à partir des bulletins du mois :
//  - livre de paie (une ligne par salarié, détail des rubriques) ;
//  - récapitulatif des cotisations par organisme (ce qu'il faut payer à chacun) ;
//  - écritures comptables du journal de paie (plan comptable général), équilibrées.
// Les numéros de comptes sont ceux du plan comptable général par défaut : à valider avec l'expert-comptable.

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;

const ORGS = { urssaf: 'Urssaf', retraite: 'Retraite complémentaire (Agirc-Arrco)', mutuelle: 'Mutuelle (complémentaire santé)', prevoyance: 'Prévoyance', pas: 'Impôt : prélèvement à la source (DGFiP)', ts: 'Taxe sur les salaires (impôts, formulaire 2501)' };

const DEFAULT_ACCOUNTS = {
  salaires: { account: '641100', label: 'Salaires, appointements' },
  charges_urssaf: { account: '645100', label: 'Cotisations à l\'Urssaf' },
  charges_retraite: { account: '645300', label: 'Cotisations aux caisses de retraite' },
  charges_mutuelle: { account: '645200', label: 'Cotisations aux mutuelles' },
  charges_prevoyance: { account: '645800', label: 'Cotisations aux autres organismes sociaux (prévoyance)' },
  frais: { account: '625100', label: 'Frais remboursés aux salariés' },
  charges_ts: { account: '631100', label: 'Taxe sur les salaires' },
  ts: { account: '447000', label: 'Autres impôts, taxes : taxe sur les salaires' },
  ijss: { account: '438700', label: 'Organismes sociaux : IJSS à recevoir (subrogation)' },
  urssaf: { account: '431000', label: 'Sécurité sociale (Urssaf)' },
  retraite: { account: '437100', label: 'Caisses de retraite' },
  mutuelle: { account: '437200', label: 'Mutuelle' },
  prevoyance: { account: '437300', label: 'Prévoyance' },
  pas: { account: '442100', label: 'Prélèvement à la source' },
  net: { account: '421000', label: 'Personnel : rémunérations dues' },
  acompte: { account: '425000', label: 'Personnel : avances et acomptes' },
  aen: { account: '791000', label: 'Transferts de charges (avantages en nature)' },
  titres: { account: '648000', label: 'Titres-restaurant : part salariale' },
  ecart: { account: '658000', label: 'Écarts d\'arrondi' },
};

/** Organisme d'une ligne de cotisation du bulletin. */
function orgOf(line) {
  if (/Complémentaire santé|mutuelle/i.test(line.label)) return 'mutuelle';
  if (/prévoyance/i.test(line.label) || /prévoyance/i.test(line.group || '')) return 'prevoyance';
  if (/Agirc|APEC|retraite complémentaire/i.test(line.label)) return 'retraite';
  return 'urssaf';
}

function accountsOf(c) {
  let a = {}; try { a = JSON.parse(c.accounting_map || '{}'); } catch { a = {}; }
  return Object.fromEntries(Object.entries(DEFAULT_ACCOUNTS).map(([k, d]) => [k, { ...d, account: a[k] || d.account }]));
}

/**
 * Cotisations d'un bulletin par organisme (salarié, employeur).
 * Les réductions (réduction générale, LODEOM) sont imputées sur l'Urssaf, sauf la part retraite complémentaire
 * de la réduction générale quand le bulletin la donne.
 */
function slipByOrg(slip) {
  const out = Object.fromEntries(Object.keys(ORGS).map((k) => [k, { employee: 0, employer: 0 }]));
  for (const l of slip.lines || []) {
    if (/Exonérations|allègements/i.test(l.group || '')) {
      const rc = r2(slip.dsn?.reduction_rc || 0);
      out.retraite.employer -= rc; out.urssaf.employer += r2((l.employer || 0) + rc);
      out.urssaf.employee += l.employee || 0;
      continue;
    }
    const o = orgOf(l);
    out[o].employee += l.employee || 0; out[o].employer += l.employer || 0;
  }
  out.pas.employee = slip.totals?.pas || 0;
  out.ts.employer = slip.totals?.taxe_salaires || 0;
  for (const k of Object.keys(out)) { out[k].employee = r2(out[k].employee); out[k].employer = r2(out[k].employer); }
  return out;
}

/** Récapitulatif des cotisations du mois : détail par rubrique et total par organisme. */
function recap(slips) {
  const detail = new Map(), orgs = Object.fromEntries(Object.keys(ORGS).map((k) => [k, { employee: 0, employer: 0 }]));
  for (const { slip } of slips) {
    for (const l of slip.lines || []) {
      const key = `${l.group}|${l.label}`;
      const d = detail.get(key) || { group: l.group, label: l.label, org: /Exonérations|allègements/i.test(l.group || '') ? 'urssaf' : orgOf(l), employee: 0, employer: 0, people: 0 };
      d.employee = r2(d.employee + (l.employee || 0)); d.employer = r2(d.employer + (l.employer || 0)); d.people++;
      detail.set(key, d);
    }
    const by = slipByOrg(slip);
    for (const k of Object.keys(orgs)) { orgs[k].employee = r2(orgs[k].employee + by[k].employee); orgs[k].employer = r2(orgs[k].employer + by[k].employer); }
  }
  return { detail: [...detail.values()], orgs: Object.entries(orgs).map(([k, v]) => ({ key: k, label: ORGS[k], ...v, total: r2(v.employee + v.employer) })).filter((o) => o.employee || o.employer) };
}

/** Écritures du journal de paie (une écriture pour le mois, comptes regroupés), équilibrées. */
function entries(slips, accounts, period) {
  const A = accounts;
  const sums = { brut: 0, frais: 0, ijss: 0, net: 0, acompte: 0, aen: 0, titres: 0 };
  const org = Object.fromEntries(Object.keys(ORGS).map((k) => [k, { employee: 0, employer: 0 }]));
  for (const { slip } of slips) {
    const t = slip.totals || {};
    sums.brut += slip.brut || 0; sums.frais += t.expenses || 0; sums.ijss += t.ijss_net || 0; sums.net += t.net_paid || 0;
    sums.acompte += t.advance || 0; sums.aen += t.aen_deduction || 0; sums.titres += t.meals || 0;
    const by = slipByOrg(slip);
    for (const k of Object.keys(org)) { org[k].employee += by[k].employee; org[k].employer += by[k].employer; }
  }
  const lines = [];
  const push = (key, label, debit, credit) => {
    const d = r2(debit), c = r2(credit);
    if (!d && !c) return;
    // Montant négatif : passé dans l'autre colonne (ex. exonérations supérieures aux cotisations patronales)
    const D = d - c;
    lines.push({ account: A[key].account, account_label: A[key].label, label, debit: D > 0 ? r2(D) : 0, credit: D < 0 ? r2(-D) : 0 });
  };
  const m = period;
  push('salaires', `Salaires bruts ${m}`, sums.brut, 0);
  push('charges_urssaf', `Charges patronales Urssaf ${m}`, org.urssaf.employer, 0);
  push('charges_retraite', `Charges patronales retraite complémentaire ${m}`, org.retraite.employer, 0);
  push('charges_mutuelle', `Charges patronales mutuelle ${m}`, org.mutuelle.employer, 0);
  push('charges_prevoyance', `Charges patronales prévoyance ${m}`, org.prevoyance.employer, 0);
  push('frais', `Frais remboursés ${m}`, sums.frais, 0);
  push('charges_ts', `Taxe sur les salaires ${m}`, org.ts.employer, 0);
  push('ts', `Taxe sur les salaires ${m}`, 0, org.ts.employer);
  push('ijss', `IJSS reçues par subrogation ${m}`, sums.ijss, 0);
  push('urssaf', `Cotisations Urssaf ${m}`, 0, org.urssaf.employee + org.urssaf.employer);
  push('retraite', `Cotisations retraite complémentaire ${m}`, 0, org.retraite.employee + org.retraite.employer);
  push('mutuelle', `Cotisations mutuelle ${m}`, 0, org.mutuelle.employee + org.mutuelle.employer);
  push('prevoyance', `Cotisations prévoyance ${m}`, 0, org.prevoyance.employee + org.prevoyance.employer);
  push('pas', `Prélèvement à la source ${m}`, 0, org.pas.employee);
  push('acompte', `Acomptes déduits ${m}`, 0, sums.acompte);
  push('aen', `Avantages en nature ${m}`, 0, sums.aen);
  push('titres', `Titres-restaurant part salariale ${m}`, 0, sums.titres);
  push('net', `Salaires nets à payer ${m}`, 0, sums.net);
  const debit = r2(lines.reduce((s, l) => s + l.debit, 0)), credit = r2(lines.reduce((s, l) => s + l.credit, 0));
  const gap = r2(debit - credit);
  if (gap) push('ecart', `Écart d'arrondi ${m}`, gap < 0 ? -gap : 0, gap > 0 ? gap : 0);
  return { lines, debit: Math.max(debit, credit), credit: Math.max(debit, credit), gap };
}

module.exports = { ORGS, DEFAULT_ACCOUNTS, accountsOf, orgOf, slipByOrg, recap, entries };
