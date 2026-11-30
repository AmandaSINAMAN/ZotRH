'use strict';
// Lecture d'une DSN (norme NEODeS, fichier texte « Sxx.Gxx.xx.xxx,'valeur' »).
// Seules les données utiles au contrôle RH sont extraites. Le NIR, la date et le lieu de
// naissance et l'adresse des salariés ne sont JAMAIS conservés ni renvoyés.

const DECL_TYPES = { '01': 'normale', '02': 'néant', '03': 'annule et remplace', '04': 'annule et remplace néant', '05': 'annulation' };
// Fin de contrat (S21.G00.62.002) : libellés des motifs les plus courants
const END_REASONS = {
  '011': 'Licenciement (autre motif)', '020': 'Licenciement pour faute grave', '031': 'Fin de CDD', '034': "Fin de période d'essai à l'initiative de l'employeur",
  '035': "Fin de période d'essai à l'initiative du salarié", '036': 'Fin de mission', '043': 'Rupture conventionnelle', '058': 'Démission', '059': 'Démission',
  '070': "Fin de contrat d'apprentissage", '099': 'Fin de relation avec l’employeur',
};

const toIso = (d) => (/^\d{8}$/.test(d || '') ? `${d.slice(4)}-${d.slice(2, 4)}-${d.slice(0, 2)}` : null);
const cents = (v) => (v == null || v === '' ? null : Math.round(Number(v) * 100));

function parseLines(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const m = /^(S\d{2}\.G\d{2}\.\d{2}\.\d{3}),'(.*)'\s*$/.exec(raw.trim());
    if (m) out.push([m[1], m[2]]);
  }
  return out;
}

function parseDsn(text) {
  const lines = parseLines(text);
  if (!lines.length || !lines.some(([k]) => k.startsWith('S10.'))) throw new Error("Ce fichier n'est pas une DSN lisible");
  const decl = {};
  const employees = [];
  let cur = null, contract = null;
  for (const [k, v] of lines) {
    switch (k) {
      case 'S10.G00.00.001': decl.software = v; break;
      case 'S10.G00.00.006': decl.norm = v; break;
      case 'S20.G00.05.002': decl.type = DECL_TYPES[v] || v; break;
      case 'S20.G00.05.005': decl.month = toIso(v)?.slice(0, 7) || null; break;
      case 'S21.G00.06.001': decl.siren = v; break;
      case 'S21.G00.11.001': decl.nic = v; break;
      case 'S21.G00.11.022': decl.idcc = v; break;
      case 'S21.G00.30.001': // début d'un individu (NIR : non conservé)
        cur = { matricule: null, last_name: null, first_name: null, contracts: [], end: null, net_paid_cents: 0, gross_cents: 0 };
        employees.push(cur); contract = null; break;
      case 'S21.G00.30.002': if (cur) cur.birth_name = v; break;
      case 'S21.G00.30.003': if (cur) cur.last_name = v; break;
      case 'S21.G00.30.004': if (cur) cur.first_name = v; break;
      case 'S21.G00.30.019': if (cur) cur.matricule = v; break;
      case 'S21.G00.40.001': if (cur) { contract = { start: toIso(v) }; cur.contracts.push(contract); } break;
      case 'S21.G00.40.006': if (contract) contract.title = v; break;
      case 'S21.G00.40.007': if (contract) contract.nature = v; break;
      case 'S21.G00.40.008': if (contract) contract.scheme = v; break;
      case 'S21.G00.40.010': if (contract) contract.planned_end = toIso(v); break;
      case 'S21.G00.40.017': if (contract) contract.idcc = v; break;
      case 'S21.G00.40.019': if (contract) contract.siret = v; break;
      case 'S21.G00.40.041': if (contract) contract.classification = v; break;
      case 'S21.G00.40.043': if (contract) contract.at_rate = v; break;
      case 'S21.G00.62.001': if (cur) cur.end = { date: toIso(v) }; break;
      case 'S21.G00.62.002': if (cur?.end) { cur.end.reason_code = v; cur.end.reason = END_REASONS[v] || `Motif ${v}`; } break;
      case 'S21.G00.50.004': if (cur) cur.net_paid_cents += cents(v) || 0; break;
      default:
        break;
    }
  }
  // Brut : rémunération brute non plafonnée (S21.G00.51.011 = 001), sommée sur l'individu
  let who = -1, kind = null;
  for (const [k, v] of lines) {
    if (k === 'S21.G00.30.001') who++;
    else if (k === 'S21.G00.51.011') kind = v;
    else if (k === 'S21.G00.51.013' && kind === '001' && who >= 0) { employees[who].gross_cents += cents(v) || 0; kind = null; }
  }
  for (const e of employees) {
    const c = e.contracts[e.contracts.length - 1] || {};
    // 64/65 = contrat d'apprentissage (dispositif de politique publique) ; sinon 01 = CDI, 02 = CDD, 29 = convention de stage
    e.contract_type = ['64', '65'].includes(c.scheme) ? 'APPRENTISSAGE'
      : c.nature === '01' ? 'CDI' : c.nature === '02' ? 'CDD' : c.nature === '29' ? 'STAGE' : 'AUTRE';
    e.start_date = c.start || null;
    e.end_date = e.end?.date || c.planned_end || null;
    e.job_title = c.title || null;
  }
  return { declaration: decl, employees };
}

module.exports = { parseDsn, END_REASONS };
