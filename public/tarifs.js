'use strict';
// Page publique des tarifs : offres, règles et simulateur (même calcul que la facturation).
(async () => {
  const app = document.getElementById('app');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = (x) => `${Number(x).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} €`;
  let d; try { d = await (await fetch('/api/public/tarifs')).json(); } catch { app.innerHTML = '<p>Tarifs indisponibles pour le moment.</p>'; return; }
  const R = d.rules;
  const calc = (plan, std, red, monthly) => {
    const p = d.plans[plan]; const n = std + red;
    let t = p.price * std + p.price * (1 - R.reduced_pct / 100) * red;
    const tier = R.tiers.find(([from]) => n >= from); if (tier) t *= 1 - tier[1] / 100;
    if (monthly) t *= 1 + R.monthly_pct / 100;
    t = Math.max(p.min, Math.round(t * 100) / 100);
    const setup = d.setup.find((s) => s.max === null || n <= s.max).fee;
    return { ht: t, ttc: Math.round(t * (1 + R.tva_pct / 100) * 100) / 100, setup };
  };
  app.innerHTML = `<header class="hero"><img src="/logo.svg" alt="" width="56" height="56"><h1>ZotRH : tout centraliser pour simplifier votre vie</h1>
      <p>Le logiciel RH et paie conçu pour La Réunion : LODEOM, versement mobilité, CGSS, jours fériés de l'île, DSN, Qualiopi.</p></header>
    <div class="plans">${Object.entries(d.plans).map(([k, p]) => `<div class="card plan ${k === 'complet' ? 'star' : ''}">${k === 'complet' ? '<span class="pill ok pill-star">Le plus choisi</span>' : ''}
      <h2 style="margin:0">${esc(p.label)}</h2><div class="price">${eur(p.price)} <small>HT par salarié et par mois</small></div>
      <p class="small">${esc(p.desc)}</p><p class="small muted">Minimum ${eur(p.min)} HT par mois</p></div>`).join('')}</div>
    <div class="card"><h2>Ce qui est compris</h2><ul class="feat small">
      <li><strong>Apprentis et stagiaires à −${R.reduced_pct} %</strong></li>
      <li>Remise selon la taille : ${R.tiers.slice().reverse().map(([from, pct]) => `−${pct} % à partir de ${from} salariés`).join(', ')}</li>
      <li>Engagement annuel ; sans engagement : +${R.monthly_pct} %</li>
      <li>Mise en service : ${d.setup.map((s, i) => `${s.fee ? eur(s.fee) : 'offerte'} ${s.max ? `jusqu'à ${s.max} salariés` : `au-delà de ${d.setup[i - 1].max}`}`).join(', ')} (import des dossiers, paramétrage de la paie, reprise de la DSN, formation à distance)</li>
      <li>Mises à jour légales automatiques, hébergement en France, données chiffrées, assistance</li>
      <li>Prix HT ; TVA ${String(R.tva_pct).replace('.', ',')} % à La Réunion</li></ul></div>
    <div class="card sim"><h2>Simulez votre tarif</h2><form id="sf" class="grid">
      <label>Offre<select name="plan">${Object.entries(d.plans).map(([k, p]) => `<option value="${k}" ${k === 'complet' ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label>
      <label>Salariés (hors apprentis et stagiaires)<input type="number" name="std" min="0" value="25"></label>
      <label>Apprentis et stagiaires<input type="number" name="red" min="0" value="5"></label>
      <label class="row small" style="align-self:end"><input type="checkbox" name="monthly" style="width:auto"> Sans engagement</label></form>
      <div id="so"></div></div>`;
  const f = document.getElementById('sf');
  const show = () => {
    const r = calc(f.plan.value, Math.max(0, Number(f.std.value) || 0), Math.max(0, Number(f.red.value) || 0), f.monthly.checked);
    document.getElementById('so').innerHTML = `<p><span class="sim-out">${eur(r.ht)} HT par mois</span> <span class="muted">(${eur(r.ttc)} TTC)</span></p>
      <p class="small">Mise en service : ${r.setup ? `${eur(r.setup)} HT, une seule fois` : 'offerte'}. Pour comparaison, un cabinet facture en général 20 à 30 € par bulletin à La Réunion, hors outil de planning et de badgeage.</p>`;
  };
  f.addEventListener('input', show); show();
})();
