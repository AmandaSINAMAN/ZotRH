'use strict';
// Page publique « Carrières » : postes ouverts et formulaire de candidature (CV en pièce jointe).
(async () => {
  const app = document.getElementById('app');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tok = new URLSearchParams(location.search).get('c') || '';
  let d;
  try { const r = await fetch(`/api/public/carrieres/${encodeURIComponent(tok)}`); if (!r.ok) throw new Error(); d = await r.json(); } catch { app.innerHTML = '<div class="card"><h1>Page indisponible</h1><p>Cette page d\'offres d\'emploi n\'existe pas ou n\'est plus active.</p></div>'; return; }
  document.title = `${d.company} recrute`;
  const fr = (x) => (x ? x.split('-').reverse().join('/') : '');
  app.innerHTML = `<header class="card"><h1>${esc(d.company)} recrute</h1>${d.intro ? `<p>${esc(d.intro)}</p>` : ''}</header>
    ${d.offers.map((o) => `<article class="card offer"><h2>${esc(o.title)} (H/F)</h2>
      <p class="small muted">${esc([d.contrats[o.contract_type], o.site, o.start_date ? `à partir du ${fr(o.start_date)}` : '', o.hours ? `${String(o.hours).replace('.', ',')} h / semaine` : '', o.salary_text].filter(Boolean).join(' · '))}</p>
      ${o.description ? `<h3>Missions</h3><p>${esc(o.description)}</p>` : ''}${o.profile ? `<h3>Profil</h3><p>${esc(o.profile)}</p>` : ''}
      <button type="button" data-apply="${o.id}">Postuler</button></article>`).join('') || '<div class="card"><p>Aucune offre en ce moment.</p></div>'}
    <div class="card"><h2 id="ftitle">Candidature spontanée</h2>
      <form id="cf"><input type="hidden" name="offer_id" value="">
        <div class="grid"><label>Prénom<input name="first_name" required maxlength="60" autocomplete="given-name"></label><label>Nom<input name="last_name" required maxlength="60" autocomplete="family-name"></label>
          <label>E-mail<input type="email" name="email" required maxlength="120" autocomplete="email"></label><label>Téléphone<input name="phone" maxlength="30" autocomplete="tel"></label></div>
        <label>Message (facultatif)<textarea name="message" rows="4" maxlength="3000"></textarea></label>
        <label>CV (PDF, Word ou photo, 8 Mo maximum)<input type="file" name="cv" accept=".pdf,.doc,.docx,image/*"></label>
        <label class="hp">Site web<input name="website" tabindex="-1" autocomplete="off"></label>
        <label class="row small" style="align-items:flex-start"><input type="checkbox" name="consent" required style="width:auto;margin-top:3px">
          <span>J'accepte que ${esc(d.company)} utilise ces informations pour étudier ma candidature. Elles sont conservées au plus 2 ans puis effacées ; je peux demander leur suppression à tout moment.</span></label>
        <button type="submit">Envoyer ma candidature</button></form><div id="res"></div></div>`;
  const f = document.getElementById('cf');
  app.querySelectorAll('[data-apply]').forEach((b) => b.addEventListener('click', () => {
    f.offer_id.value = b.dataset.apply;
    document.getElementById('ftitle').textContent = `Candidature : ${d.offers.find((o) => String(o.id) === b.dataset.apply).title}`;
    f.scrollIntoView({ behavior: 'smooth' }); f.first_name.focus();
  }));
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
    const res = document.getElementById('res');
    try {
      const body = { offer_id: f.offer_id.value || null, first_name: f.first_name.value, last_name: f.last_name.value, email: f.email.value, phone: f.phone.value, message: f.message.value, website: f.website.value, consent: f.consent.checked };
      const r = await fetch(`/api/public/carrieres/${encodeURIComponent(tok)}/candidature`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Envoi impossible');
      const file = f.cv.files[0];
      if (file && j.id) {
        const u = await fetch(`/api/public/carrieres/${encodeURIComponent(tok)}/candidature/${j.id}/cv?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Upload': j.upload }, body: file });
        if (!u.ok) throw new Error(`Candidature reçue, mais le CV n'a pas pu être envoyé : ${(await u.json()).error || ''}`);
      }
      f.reset(); res.innerHTML = '<div class="alert info">Merci ! Votre candidature a bien été envoyée.</div>';
    } catch (e) { res.innerHTML = `<div class="alert high">${esc(e.message)}</div>`; } finally { btn.disabled = false; }
  });
})();
