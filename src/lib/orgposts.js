'use strict';
// Postes multiples dans l'organigramme : une personne peut occuper un second poste (autre service, autre responsable),
// par exemple « Chargée RH » à la holding sous le gérant et « Responsable commercial » au-dessus de l'équipe commerciale.
// Chaque poste devient une carte ; une personne rattachée à quelqu'un qui a plusieurs postes va sous la carte de son service.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const parts = (s) => norm(s).split(/\s*(?:\+|\/|,|&|\bet\b)\s*/).filter(Boolean);

function expandOrg(nodes) {
  const out = [];
  for (const n of nodes) {
    out.push({ ...n, key: String(n.id), extra_index: null });
    (n.extra || []).forEach((x, i) => out.push({ ...n, job_title: x.job_title || n.job_title, department: x.department || null,
      org_level: x.org_level || n.org_level, site_id: x.site_id ?? n.site_id, site_name: x.site_id ? x.site_name || null : n.site_name,
      manager_id: x.manager_id && x.manager_id !== n.id ? x.manager_id : null, key: `${n.id}-${i + 1}`, extra_index: i }));
  }
  const byId = new Map();
  for (const d of out) { if (!byId.has(d.id)) byId.set(d.id, []); byId.get(d.id).push(d); }
  for (const d of out) {
    const c = d.manager_id ? byId.get(d.manager_id) : null;
    if (!c) { d.parent_key = null; continue; }
    const dep = norm(d.department);
    const pick = c.length > 1 && dep ? c.find((x) => norm(x.department) === dep) || c.find((x) => parts(x.department).includes(dep)) || c.find((x) => parts(d.department).some((p) => parts(x.department).includes(p))) : null;
    d.parent_key = (pick || c[0]).key;
  }
  // Sécurité : pas de boucle (une carte ne peut pas descendre d'elle-même)
  const byKey = new Map(out.map((d) => [d.key, d]));
  for (const d of out) { const seen = new Set([d.key]); let p = d.parent_key; while (p) { if (seen.has(p)) { d.parent_key = null; break; } seen.add(p); p = byKey.get(p)?.parent_key; } }
  return out;
}

module.exports = { expandOrg, norm };
