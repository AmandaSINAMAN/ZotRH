'use strict';
/* ZotRH — interface (sans framework). Tout texte venant du serveur passe par esc(). */

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fr = (d) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');
const time = (ts) => new Date(ts).toLocaleTimeString('fr-FR', { timeZone: 'Indian/Reunion', hour: '2-digit', minute: '2-digit' });
const dateTime = (ts) => new Date(ts).toLocaleString('fr-FR', { timeZone: 'Indian/Reunion', dateStyle: 'short', timeStyle: 'short' });
const today = () => new Date(Date.now() + 4 * 3600000).toISOString().slice(0, 10);
const R_addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const R_weekStart = (d) => { const dow = new Date(d + 'T12:00:00Z').getUTCDay(); return R_addDays(d, dow === 0 ? -6 : 1 - dow); };
const hm = (min) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
const num = (x) => (x ? String(x).replace('.', ',') : '0');
const euros = (c) => (c / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

let ME = null;
// QR code de pointeuse scanné avec l'appareil photo : https://…/q/<code> → /?qr=<code>#/badger
let QR_TOKEN = new URLSearchParams(location.search).get('qr');
if (QR_TOKEN) history.replaceState(null, '', '/' + (location.hash || '#/badger'));
// Lien d'invitation reçu par le salarié : /?invitation=<code>
// Seuls les caractères du code comptent : un point ou une parenthèse collés au lien (WhatsApp, e-mail) sont ignorés
let INVITE_TOKEN = (/^[A-Za-z0-9_-]+/.exec(new URLSearchParams(location.search).get('invitation') || '') || [])[0] || null;
// Lien d'inscription de l'équipe : /?inscription=<code>
let SIGNUP_TOKEN = new URLSearchParams(location.search).get('inscription');
if (SIGNUP_TOKEN) history.replaceState(null, '', '/#/demande-acces');
if (INVITE_TOKEN) history.replaceState(null, '', '/#/invitation');
// Lien « mot de passe oublié » : /?reinit=<code>
let RESET_TOKEN = (/^[A-Za-z0-9_-]+/.exec(new URLSearchParams(location.search).get('reinit') || '') || [])[0] || null;
if (RESET_TOKEN) history.replaceState(null, '', '/#/nouveau-mot-de-passe');
// Activité réelle de la personne (clic, touche, défilement) : seule elle prolonge la session ; les rafraîchissements
// automatiques (badges, discussions) ne la prolongent pas, d'où la déconnexion après inactivité
let LAST_ACT = Date.now();
for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel']) addEventListener(ev, () => { LAST_ACT = Date.now(); }, { passive: true, capture: true });

const wazeUrl = (lat, lng) => `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`;
const mapsUrl = (lat, lng) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
/** Lien de guidage vers le lieu d'un créneau hors site. */
const goLinks = (x) => (x.lat != null ? `<span class="go"><a href="${wazeUrl(x.lat, x.lng)}" target="_blank" rel="noopener">Y aller avec Waze</a> · <a href="${mapsUrl(x.lat, x.lng)}" target="_blank" rel="noopener">Google Maps</a></span>` : '');
const placeOf = (p) => (p.place_label ? `<span class="pill">${ICO.pin} ${esc(p.place_label)}</span>` : '') + (p.method && p.method.startsWith('qr') ? ' <span class="pill ok">QR</span>' : '');

async function api(method, url, body) {
  const headers = { 'Content-Type': 'application/json' };
  // En vue « Mon espace salarié », l'administrateur reçoit exactement ce que reçoit un salarié (sauf pour /api/me)
  if (NAV_ROLE === 'employee' && ME && ME.user.role !== 'employee' && url !== '/api/me') headers['X-ZotRH-View'] = 'perso';
  if (Date.now() - LAST_ACT < 120000) headers['X-ZotRH-Active'] = '1';
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401 && !/^\/api\/(me|login|password)/.test(url)) {
    const j = await res.json().catch(() => ({}));
    if (j.code === 'idle') { try { sessionStorage.setItem('zotrh-bye', j.error); } catch { /* */ } }
    ME = null; location.hash = '#/connexion'; router(); throw new Error(j.error || 'Session expirée');
  }
  if (res.status === 401 && url === '/api/me') { const j = await res.clone().json().catch(() => ({})); if (j.code === 'idle') { try { sessionStorage.setItem('zotrh-bye', j.error); } catch { /* */ } } }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.text();
  if (!res.ok) { const err = new Error(data.error || 'Erreur'); err.code = data.code; err.reason = data.reason_code; throw err; }
  return data;
}

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 4000);
}

// Petites icônes au trait (même style que le menu), à la place des émojis
const ICO = Object.fromEntries(Object.entries({
  pin: '<path d="M12 21s-6-5.6-6-11a6 6 0 1 1 12 0c0 5.4-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 3-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.2.6 3.5 2.8 3.5 6"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  clip: '<path d="M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7"/>',
  tag: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4"/>',
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  news: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 8h10M7 12h10M7 16h6"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>',
  wait: '<path d="M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  send: '<path d="M4 12l16-8-6 16-2-6z"/>',
  doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M9 12h6M9 16h6"/>',
  pinned: '<path d="M9 3h6l-1 6 4 4H6l4-4z"/><path d="M12 13v8"/>',
}).map(([k, d]) => [k, `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`]));

function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; }
    else if (el.value !== '' || el.dataset.allowEmpty) o[el.name] = el.type === 'number' ? Number(el.value) : el.value;
  }
  return o;
}

function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    if (btn) btn.disabled = true;
    try { await fn(formData(form)); } catch (err) { toast(err.message); } finally { if (btn) btn.disabled = false; }
  });
}

// ---------------- Navigation ----------------
// Rubriques du menu : un salarié garde un menu simple ; RH et responsables ont des menus déroulants.
const ROUTES = {
  '#/accueil': { label: 'Accueil', section: 'Accueil', roles: ['admin', 'manager', 'employee'], view: viewHome, nav: false },
  '#/badger': { label: 'Badger', perso: true, section: 'Mon espace', roles: ['admin', 'manager', 'employee'], view: viewPunch },
  '#/temps': { label: 'Mon temps', perso: true, section: 'Mon espace', roles: ['admin', 'manager', 'employee'], view: viewMyTime },
  '#/conges': { label: 'Absences', section: (r) => (r === 'employee' ? 'Mon espace' : 'Paie'), roles: ['admin', 'manager', 'employee'], view: viewLeaves, nav: () => NAV_ROLE === 'employee', parent: () => (NAV_ROLE === 'employee' ? null : '#/variables') },
  '#/frais': { label: 'Notes de frais', section: (r) => (r === 'employee' ? 'Mon espace' : 'Paie'), roles: ['admin', 'manager', 'employee'], view: viewFrais, show: () => Boolean(ME.employee) || ME.user.role !== 'employee' },
  '#/coffre': { group: 'Documents', label: 'Coffre-fort', section: (r) => (r === 'employee' ? 'Mon espace' : 'RH'), roles: ['admin', 'manager', 'employee'], view: viewVault },
  '#/mes-coordonnees': { label: 'Mes coordonnées', perso: true, section: 'Mon espace', roles: ['admin', 'manager', 'employee'], view: viewMesCoordonnees, show: () => Boolean(ME.employee) },
  '#/mes-entretiens': { label: 'Mes entretiens', perso: true, section: 'Mon espace', roles: ['admin', 'manager', 'employee'], view: viewMesEntretiens, show: () => Boolean(ME.employee) },
  '#/bien-etre': { label: 'Bien-être', perso: true, section: 'Mon espace', roles: ['admin', 'manager', 'employee'], view: viewBienEtre },
  '#/mutuelle': { label: 'Ma mutuelle', perso: true, section: 'Mon espace', roles: ['admin', 'manager', 'employee'], view: viewMutuelle, show: () => Boolean(ME.employee) },
  '#/planning': { label: 'Planning', section: (r) => (r === 'employee' ? 'Mon espace' : 'Équipe'), roles: ['admin', 'manager', 'employee'], view: viewPlanning },
  '#/equipe': { label: 'Communauté', section: 'Équipe', roles: ['admin', 'manager', 'employee'], view: (v) => viewDiscussions(v), badge: 'nb-comm' },
  '#/annuaire': { label: 'Annuaire', section: 'Équipe', roles: ['admin', 'manager', 'employee'], view: viewAnnuaire, nav: false, parent: '#/equipe' },
  '#/actualites': { label: 'Actualités', section: 'Équipe', roles: ['admin', 'manager', 'employee'], view: viewActualites, nav: false, parent: '#/equipe' },
  '#/aides': { label: 'Aides et droits', section: 'Équipe', roles: ['admin', 'manager', 'employee'], view: viewAides, nav: false, parent: '#/equipe' },
  '#/annonces': { label: 'Annonces', section: 'Équipe', roles: ['admin', 'manager', 'employee'], view: viewTeam, nav: false, parent: '#/equipe' },
  '#/affichage': { label: 'Affichage', section: 'Équipe', roles: ['admin', 'manager', 'employee'], view: viewAffichage, nav: false, parent: '#/equipe' },
  '#/organigramme': { label: 'Organigramme', section: 'Équipe', roles: ['admin', 'manager', 'employee'], view: viewOrg },
  '#/temps-salaries': { label: 'Temps des salariés', section: 'Équipe', roles: ['admin', 'manager'], view: (v) => viewTeamTime(v), badge: 'nb-ecarts' },
  '#/ecarts': { label: 'Prévu / réalisé', section: 'Équipe', roles: ['admin', 'manager'], view: viewAttendance, nav: false, parent: '#/temps-salaries' },
  '#/tableau': { group: 'Pilotage', label: 'Tableau de bord', section: 'RH', roles: ['admin', 'manager'], view: viewDashboard },
  '#/indicateurs': { group: 'Pilotage', label: 'Indicateurs', section: 'RH', roles: ['admin'], view: viewIndicateurs },
  '#/salaries': { group: 'Salariés et dossiers', label: 'Salariés', section: 'RH', roles: ['admin', 'manager'], view: viewEmployees },
  '#/suivi': { group: 'Salariés et dossiers', label: 'Suivi RH', section: 'RH', roles: ['admin'], view: viewSuivi },
  '#/arrets': { label: 'Arrêts de travail', section: 'Paie', roles: ['admin', 'manager'], view: viewArrets, nav: false, parent: '#/variables' },
  '#/materiel': { group: 'Salariés et dossiers', label: 'Matériel', section: 'RH', roles: ['admin'], view: viewMateriel },
  '#/contrats': { group: 'Documents', label: 'Contrats et avenants', section: 'RH', roles: ['admin'], view: viewContrats },
  '#/documents-entreprise': { group: 'Documents', label: "Documents de l'entreprise", section: (r) => (r === 'employee' ? 'Mon espace' : 'RH'), roles: ['admin', 'manager', 'employee'], view: viewDocsEntreprise },
  '#/modeles': { group: 'Documents', label: 'Modèles de documents', section: 'RH', roles: ['admin'], view: viewModeles },
  '#/registre': { group: 'Pilotage', label: 'Registre du personnel', section: 'RH', roles: ['admin'], view: viewRegistre },
  '#/mutuelle-rh': { group: 'Salariés et dossiers', label: 'Mutuelle', section: 'RH', roles: ['admin'], view: viewMutuelleRh, badge: 'nb-mut' },
  '#/recrutement': { group: 'Recruter et former', label: 'Recrutement', section: 'RH', roles: ['admin'], view: viewRecrutement, badge: 'nb-recru' },
  '#/formation': { group: 'Recruter et former', label: 'Plan de formation', section: 'RH', roles: ['admin'], view: viewFormation },
  '#/entretiens': { group: 'Recruter et former', label: 'Entretiens', section: 'RH', roles: ['admin', 'manager'], view: viewEntretiens },
  '#/obligations': { group: 'Pilotage', label: 'Obligations et conformité', section: 'RH', roles: ['admin'], view: viewObligations },
  '#/impact': { group: 'Pilotage', label: 'Impact', section: 'RH', roles: ['admin'], view: viewImpact },
  '#/meteo': { group: 'Pilotage', label: "Météo de l'équipe", section: 'RH', roles: ['admin'], view: viewMeteoRh },
  '#/contacts': { group: 'Pilotage', label: 'Contacts utiles', section: 'RH', roles: ['admin'], view: viewContacts },
  '#/variables': { label: 'Absences et variables', section: 'Paie', roles: ['admin', 'manager'], view: viewVariables },
  '#/paie': { label: 'Bulletins de paie', section: 'Paie', roles: ['admin'], view: viewPaie, show: () => (ME.company.payroll_mode || 'zotrh') === 'zotrh' },
  '#/simulateur': { group: 'Recruter et former', label: "Simulateur d'embauche", section: 'RH', roles: ['admin'], view: viewSimulateur },
  '#/virements': { label: 'Virements', section: 'Paie', roles: ['admin'], view: viewPayroll },
  '#/guide': { label: "Guide d'utilisation", section: 'Accueil', roles: ['admin', 'manager', 'employee'], view: viewGuide, nav: false },
  '#/apprendre': { label: 'Apprendre', section: 'Équipe', roles: ['admin', 'manager', 'employee'], view: viewApprendre },
  '#/groupe': { label: 'Groupe et gérant', section: 'Paramètres', roles: ['admin', 'manager', 'employee'], view: viewGroupe, show: () => ME.group_viewer || ME.companies.some((c) => c.role === 'admin') },
  '#/appli': { label: 'Application et notifications', section: (r) => (r === 'employee' ? 'Mon espace' : 'Paramètres'), roles: ['admin', 'manager', 'employee'], view: viewAppli },
  '#/securite': { label: 'Sécurité de mon compte', section: (r) => (r === 'employee' ? 'Mon espace' : 'Paramètres'), roles: ['admin', 'manager', 'employee'], view: viewSecurite },
  '#/mentions-site': { label: 'Mentions légales du site', section: 'Paramètres', roles: ['admin'], view: viewMentionsSite, show: () => Boolean(ME.publisher) },
  '#/fournisseur': { label: 'Espace fournisseur', section: 'Paramètres', roles: ['admin'], view: viewFournisseur, show: () => Boolean(ME.operator) },
  '#/rgpd': { label: 'RGPD', section: 'Paramètres', roles: ['admin'], view: viewRgpd },
  '#/parametres': { label: 'Paramètres', section: 'Paramètres', roles: ['admin'], view: viewSettings },
};
const SECTIONS = ['Mon espace', 'Équipe', 'RH', 'Paie', 'Apprendre', 'Groupe', 'Paramètres'];
// Un administrateur ou responsable qui est aussi salarié bascule entre « Administration » et « Mon espace salarié »
let VIEW = (() => { try { return localStorage.getItem('zotrh-view') || 'admin'; } catch { return 'admin'; } })();
let NAV_ROLE = null; // rôle utilisé pour composer le menu (celui du compte, ou « salarié » en vue Mon espace)
const sectionOf = (r) => (typeof r.section === 'function' ? r.section(NAV_ROLE || ME.user.role) : r.section);

async function router() {
  document.body.classList.remove('lp-on');
  if (!ME) {
    try { ME = await api('GET', '/api/me'); } catch (err) {
      ME = null;
      // Pas de réseau (et non une session expirée) : on ne renvoie pas vers la connexion
      if (err instanceof TypeError || !navigator.onLine) {
        $('#topbar').hidden = true;
        $('#view').innerHTML = `<div class="card" style="max-width:480px;margin:60px auto;text-align:center"><img src="/logo.svg" alt="" width="56" height="56"><h1>Pas de connexion</h1>
          <p class="muted">ZotRH a besoin d'internet pour afficher vos données à jour. Vérifiez le réseau, puis réessayez.</p><button type="button" id="offretry">Réessayer</button></div>`;
        $('#offretry').addEventListener('click', () => router());
        window.addEventListener('online', () => router(), { once: true });
        return;
      }
    }
  }
  // Lien d'invitation ouvert dans un navigateur déjà connecté (ex. compte personnel de l'administrateur) : on l'affiche quand même
  if (ME && INVITE_TOKEN && location.hash === '#/invitation') { $('#topbar').hidden = true; if ($('#pagebar')) $('#pagebar').hidden = true; document.body.classList.remove('home-on'); return viewInvitation(); }
  if (ME && (!PHOTOS || PHOTOS.co !== ME.company?.id)) await loadPhotos();
  if (!ME) { $('#topbar').hidden = true; $('#cyclone').hidden = true; if ($('#pagebar')) $('#pagebar').hidden = true; return RESET_TOKEN ? viewResetPassword() : INVITE_TOKEN ? viewInvitation() : SIGNUP_TOKEN ? viewSelfSignup() : viewAuth(); }
  if (ME.user.must_setup_2fa) { $('#topbar').hidden = true; $('#cyclone').hidden = true; return view2faForced($('#view')); }
  // Gérant en lecture seule (compte sans dossier salarié) : vue groupe, actualités, organigramme
  const viewerOnly = ME.user.role === 'employee' && !ME.employee;
  const VIEWER = ['#/guide', '#/groupe', '#/apprendre', '#/equipe', '#/annuaire', '#/annonces', '#/aides', '#/actualites', '#/affichage', '#/organigramme'];
  const dual = Boolean(ME.employee) && ['admin', 'manager'].includes(ME.user.role);
  const can = (r, h) => r.roles.includes(ME.user.role) && (!r.show || r.show()) && (!viewerOnly || VIEWER.includes(h));
  // Arrivée sur un écran de l'autre espace (lien direct) : on bascule
  if (dual && ROUTES[location.hash]) {
    const r = ROUTES[location.hash];
    if (VIEW === 'admin' && r.perso) VIEW = 'perso';
    else if (VIEW === 'perso' && !r.roles.includes('employee')) VIEW = 'admin';
  }
  NAV_ROLE = dual && VIEW === 'perso' ? 'employee' : ME.user.role;
  // Compte d'administration sans fiche salarié : pas d'écrans personnels (badger, mon temps) — on badge avec son compte salarié
  const inView = (r) => (!dual ? !(r.perso && ['admin', 'manager'].includes(ME.user.role)) : VIEW === 'perso' ? r.roles.includes('employee') && r.view !== viewGroupe : !r.perso);
  const def = '#/accueil';
  const hash = ROUTES[location.hash] && can(ROUTES[location.hash], location.hash) ? location.hash : def;
  if (hash !== location.hash) { location.hash = hash; return; }
  try { localStorage.setItem('zotrh-view', VIEW); } catch { /* stockage indisponible */ }
  $('#topbar').hidden = false;
  const vb = $('#viewbtn');
  vb.hidden = !dual;
  if (dual) {
    vb.className = `viewbtn ${VIEW}`;
    vb.innerHTML = `<span class="vb-o ${VIEW === 'perso' ? '' : 'on'}">${ME.user.role === 'admin' ? 'Administration' : 'Responsable'}</span><span class="vb-o ${VIEW === 'perso' ? 'on' : ''}">Mon espace</span>`;
    vb.setAttribute('aria-label', VIEW === 'perso' ? 'Passer à l\'administration' : 'Passer à mon espace salarié');
    vb.onclick = () => { VIEW = VIEW === 'perso' ? 'admin' : 'perso'; try { localStorage.setItem('zotrh-view', VIEW); } catch { /* */ } location.hash = '#/accueil'; router(); };
  }
  // Sélecteur de société (compte ayant accès à plusieurs sociétés)
  const cs = $('#cosel');
  cs.hidden = (ME.companies || []).length < 2;
  if (!cs.hidden) {
    cs.innerHTML = ME.companies.map((c) => `<option value="${c.company_id}" ${c.company_id === ME.company.id ? 'selected' : ''}>${esc(c.name)}${c.region ? ` · ${esc(c.region)}` : ''}</option>`).join('');
    cs.onchange = async () => { try { await api('POST', '/api/session/company', { company_id: Number(cs.value) }); ME = null; location.hash = ''; router(); } catch (e) { toast(e.message); } };
  }
  const navOk = (r) => (typeof r.nav === 'function' ? r.nav() : r.nav !== false);
  const parentOf = (r) => (typeof r.parent === 'function' ? r.parent() : r.parent);
  NAV_ENTRIES = Object.entries(ROUTES).filter(([h, r]) => can(r, h) && navOk(r) && inView(r));
  const home = hash === '#/accueil';
  document.body.classList.toggle('home-on', home);
  $('#topbar').hidden = home;
  const active = parentOf(ROUTES[hash]) || hash;
  // Dans une rubrique, le menu ne montre que ses pages (et le retour à l'accueil)
  CUR_DOMAIN = home ? null : domainOf(ROUTES[active] || ROUTES[hash]);
  const few = NAV_ENTRIES.length <= 8;
  if (few && !home) CUR_DOMAIN = null;
  if (CUR_DOMAIN === 'Accueil') CUR_DOMAIN = null; // page rattachée à l'accueil (guide) : seulement le retour à l'accueil
  renderNav(few ? NAV_ENTRIES : CUR_DOMAIN ? NAV_ENTRIES.filter(([, r]) => domainOf(r) === CUR_DOMAIN) : [], active);
  refreshCommBadge();
  shellChrome(hash);
  if (NAV_ROLE !== 'employee') {
    api('GET', '/api/time-requests/count').then((c) => setBadge('nb-ecarts', c.pending)).catch(() => {});
    if (ME.user.role === 'admin') api('GET', '/api/mutuelle/count').then((c) => setBadge('nb-mut', c.to_transmit)).catch(() => {});
  }
  startRestWatcher();
  setupChat();
  const lvl = ME.company.cyclone_level;
  $('#cyclone').hidden = lvl === 'none';
  $('#cyclone').textContent = { vigilance: 'Vigilance cyclonique : restez informés des consignes de la Direction.',
    orange: 'Alerte orange cyclonique : déplacements limités, suivez les consignes de la Direction.',
    rouge: 'ALERTE ROUGE CYCLONIQUE : confinement obligatoire, sites fermés, badgeage suspendu.' }[lvl] || '';
  if (ME.employee && !ME.employee.ebulletin_info_at) return viewEbulletinInfo($('#view'));
  try { await ROUTES[hash].view($('#view')); } catch (err) { $('#view').innerHTML = `<div class="card">${esc(err.message)}</div>`; }
}
window.addEventListener('hashchange', router);

/** Page d'accueil : une grande tuile par rubrique, sans menu. */
const DOMAIN_ORDER = ['Mon espace', 'Salariés et dossiers', 'Équipe', 'Paie', 'Documents', 'Recruter et former', 'Pilotage', 'Paramètres'];
const DOMAIN_PREF = { Pilotage: '#/tableau', RH: '#/tableau', 'Équipe': '#/planning', 'Mon espace': '#/badger', Paie: '#/variables', 'Salariés et dossiers': '#/salaries', Documents: '#/coffre' };
const DOMAIN_TONE = ['bdx', 'bleu', 'vert', 'or'];
async function viewHome(v) {
  const e = ME.employee || {};
  const dual = Boolean(ME.employee) && ['admin', 'manager'].includes(ME.user.role);
  const name = e.first_name ? `${e.first_name} ${String(e.last_name || '').toUpperCase()}` : (ME.user.display_name || ME.user.email || '');
  const doms = [];
  const few = NAV_ENTRIES.length <= 8;
  for (const [h, r] of NAV_ENTRIES) {
    const d = few ? r.label : domainOf(r); let x = doms.find((y) => y.name === d);
    if (!x) { x = { name: d, items: [] }; doms.push(x); }
    x.items.push([h, r]);
  }
  if (!few) doms.sort((a, b) => ((DOMAIN_ORDER.indexOf(a.name) + 99) % 99) - ((DOMAIN_ORDER.indexOf(b.name) + 99) % 99));
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Indian/Reunion', hour: '2-digit', hour12: false }));
  v.innerHTML = `<div class="home-bg" aria-hidden="true"><img src="/logo.svg" alt=""></div><div class="home">
    <header class="home-top"><div class="brand"><img class="logo" src="/logo.svg" alt="">Zot<b>RH</b></div>
      <div class="home-top-r">
        ${dual ? `<div class="hswitch" role="group" aria-label="Espace"><button type="button" class="${VIEW === 'perso' ? '' : 'on adm'}" data-vw="admin">${ME.user.role === 'admin' ? 'Administration' : 'Responsable'}</button><button type="button" class="${VIEW === 'perso' ? 'on per' : ''}" data-vw="perso">Mon espace</button></div>` : ''}
        ${(ME.companies || []).length > 1 ? `<select id="hcosel" aria-label="Société">${ME.companies.map((c) => `<option value="${c.company_id}" ${c.company_id === ME.company.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>` : ''}
        ${aiBtn()}<span class="home-user">${avatar(name || '?', null, e.id)}<span class="home-user-t"><strong>${esc(name)}</strong><small>${esc(ME.company.name)}</small></span></span>
        <button type="button" class="ghost small" id="hlogout" title="Se déconnecter"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5"/><path d="M5 12h11"/></svg></button>
      </div></header>
    <section class="home-hello"><h1>${hour < 12 ? 'Bonjour' : hour < 18 ? 'Bon après-midi' : 'Bonsoir'}${e.first_name ? ` ${esc(e.first_name)}` : ''}</h1>
      <p class="muted">Que souhaitez-vous faire ?</p></section>
    <div class="home-tiles">${doms.map((d, i) => {
      const go = d.items.find(([h]) => h === DOMAIN_PREF[d.name])?.[0] || d.items[0][0];
      const sub = few ? (SECTIONS.includes(sectionOf(d.items[0][1])) ? sectionOf(d.items[0][1]) : '') : d.items.slice(0, 3).map(([, r]) => r.label).join(' · ') + (d.items.length > 3 ? '…' : '');
      return `<a class="htile t-${DOMAIN_TONE[i % DOMAIN_TONE.length]}" href="${go}"><span class="htile-i">${navIcon(go)}</span><strong>${esc(d.name)}</strong><small>${esc(sub)}</small><span class="htile-go" aria-hidden="true">›</span></a>`;
    }).join('')}</div>
    <a class="home-guide" href="#/guide"><span class="htile-i">${navIcon('#/apprendre')}</span><span><strong>Catalogue et mode d'emploi</strong><small>Tout ce que vous pouvez faire dans ZotRH, pas à pas</small></span><span class="htile-go" aria-hidden="true">›</span></a>
  </div>`;
  v.querySelectorAll('[data-vw]').forEach((b) => b.addEventListener('click', () => { if (VIEW === b.dataset.vw) return; VIEW = b.dataset.vw; try { localStorage.setItem('zotrh-view', VIEW); } catch { /* */ } router(); }));
  $('#hcosel')?.addEventListener('change', async (ev) => { try { await api('POST', '/api/session/company', { company_id: Number(ev.target.value) }); ME = null; location.hash = '#/accueil'; router(); } catch (err) { toast(err.message); } });
  $('#hlogout').addEventListener('click', () => $('#logout').click());
}

/** Carte de l'utilisateur (bas du menu) et fil d'Ariane en haut de page. */
function shellChrome(hash) {
  const e = ME.employee || {};
  const name = e.first_name ? `${e.first_name} ${String(e.last_name || '').toUpperCase()}` : (ME.user.display_name || ME.user.email || '');
  const av = avatar(name || '?', null, e.id);
  const roleL = { admin: 'Administrateur', manager: 'Responsable', employee: ME.employee ? 'Salarié' : 'Gérant' }[ME.user.role] || '';
  const uc = $('#usercard');
  if (uc) uc.innerHTML = `<span class="uc-av">${av}</span><span class="uc-t"><strong>${esc(name)}</strong><small>${esc(roleL)} · ${esc(ME.company.name)}</small></span>`;
  const r = ROUTES[hash] || {};
  const sec = typeof r.section === 'function' ? r.section(NAV_ROLE || ME.user.role) : r.section;
  const crumbs = [sec, r.group && r.group !== sec ? r.group : null, r.label].filter(Boolean);
  const pb = $('#pagebar');
  if (pb && hash === '#/accueil') pb.hidden = true;
  else if (pb) {
    pb.hidden = false;
    pb.innerHTML = `<nav class="crumbs" aria-label="Vous êtes ici">${crumbs.map((c, i) => `<span class="${i === crumbs.length - 1 ? 'cur' : ''}">${esc(c)}</span>`).join('<span class="sep">›</span>')}</nav>
      <span class="pb-r"><span class="pb-date">${esc(new Date().toLocaleDateString('fr-FR', { timeZone: 'Indian/Reunion', weekday: 'long', day: 'numeric', month: 'long' }))}</span>${aiBtn()}<a class="pb-help" href="#/apprendre" title="Apprendre : dictionnaire et micro-formations">?</a><span class="uc-av sm">${av}</span></span>`;
  }
}
// Fond blanc par défaut ; « automatique » suit le réglage clair/sombre de l'appareil
$('#themebtn')?.addEventListener('click', () => {
  const auto = document.documentElement.hasAttribute('data-theme');
  if (auto) document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', 'light');
  try { localStorage.setItem('zotrh-theme', auto ? 'auto' : 'light'); } catch { /* stockage indisponible */ }
  toast(auto ? 'Fond automatique (suit le réglage clair/sombre de votre appareil)' : 'Fond blanc');
});

/* Assistant RH : bulle flottante. La conversation reste dans le navigateur (onglet), jamais stockée par ZotRH. */
let CHAT = null;
/* Bouton « Assistant RH » bien visible en haut à droite de chaque écran (à côté du « ? »).
   Visible par tous quand l'assistant est activé ; sinon seulement par l'administrateur, pour savoir comment l'activer. */
let chatToggle = null;
function aiBtn() {
  return `<button type="button" class="aibtn ${ME?.user?.role === 'admin' ? '' : 'ai-opt'}" data-aiopen title="Poser une question à l'assistant RH">${ICO.chat}<span>Assistant RH</span></button>`;
}
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('[data-aiopen]')) return;
  if (CHAT && chatToggle) { chatToggle(); return; }
  if (CHAT === null) { toast('Un instant, l\'assistant se prépare…'); return; }
  const box = document.createElement('div'); box.className = 'overlay';
  box.innerHTML = `<div class="card dialog"><h2>Activer l'assistant RH</h2>
    <p class="small">L'assistant répond aux questions de chacun (congés, bulletins, actualité de la paie, disponibilité d'un collègue, chiffres pour le gérant). Il fonctionne avec une <strong>clé d'accès Anthropic</strong> que vous créez vous-même, une seule fois.</p>
    <ol class="small"><li>Créez une clé sur <strong>console.anthropic.com</strong> (rubrique API Keys).</li>
      <li>Sur le serveur, ouvrez le fichier <code>/etc/zotrh/zotrh.env</code> et ajoutez la ligne <code>ANTHROPIC_API_KEY=</code> suivie de votre clé.</li>
      <li>Redémarrez ZotRH : <code>systemctl restart zotrh</code>. Le bouton ouvre alors la discussion, pour tout le monde.</li></ol>
    <p class="small muted">Ne communiquez jamais cette clé, à personne (ni par e-mail, ni en capture d'écran) : c'est l'équivalent d'un mot de passe.</p>
    <div class="row"><button type="button" data-x>J'ai compris</button></div></div>`;
  document.body.appendChild(box);
  box.querySelector('[data-x]').onclick = () => box.remove();
  box.addEventListener('click', (e) => { if (e.target === box) box.remove(); });
});

async function setupChat() {
  if (CHAT !== null) { $('#chatbtn') && ($('#chatbtn').hidden = !CHAT); return; }
  CHAT = false;
  try { CHAT = (await api('GET', '/api/chat/status')).enabled; } catch { return; }
  document.documentElement.dataset.ai = CHAT ? 'on' : 'off';
  const mob = $('#aimob'); if (mob) { mob.hidden = false; mob.classList.toggle('ai-opt', ME.user.role !== 'admin'); }
  if (!CHAT) return;
  const msgs = [];
  const btn = document.createElement('button');
  btn.id = 'chatbtn'; btn.className = 'chatbtn'; btn.type = 'button'; btn.title = 'Assistant RH (intelligence artificielle)'; btn.setAttribute('aria-label', 'Ouvrir l\'assistant RH');
  btn.innerHTML = ICO.chat;
  const box = document.createElement('section');
  box.className = 'chatbox card'; box.hidden = true; box.setAttribute('aria-label', 'Assistant RH');
  box.innerHTML = `<header><strong>Assistant RH</strong><button type="button" class="ghost" data-x aria-label="Fermer">✕</button></header>
    <div class="chatlog" aria-live="polite"><p class="bot">Bonjour ${esc(ME.employee?.first_name || '')} ! Je peux vous renseigner sur ${ME.employee ? 'vos congés, votre planning, vos documents, ' : ''}la disponibilité d'un collègue, l'actualité de la paie ou les règles de l'entreprise.</p>
    <div class="chips">${(ME.employee ? ['Mon dernier bulletin est-il arrivé ?', 'Combien me reste-t-il de congés ?', 'Quelle est la dernière actualité de la paie ?', 'Qui est absent cette semaine ?'] : ['Quel est notre effectif aujourd\'hui ?', 'Des contrats se terminent-ils bientôt ?', 'Quelle est la dernière actualité de la paie ?', 'Qui est absent cette semaine ?']).map((x) => `<button type="button" class="pill" data-s>${x}</button>`).join('')}</div></div>
    <form><input name="q" maxlength="1000" autocomplete="off" placeholder="Votre question…" required><button>Envoyer</button></form>
    <p class="muted small">Vous échangez avec une <strong>intelligence artificielle</strong> (Claude, d'Anthropic), pas avec une personne. Ses réponses peuvent contenir des erreurs : pour toute décision, vérifiez auprès du service RH. Vos questions ne sont pas conservées par ZotRH ; l'assistant ne voit que vos propres données et ne modifie rien.</p>`;
  document.body.append(btn, box);
  const log = box.querySelector('.chatlog'), form = box.querySelector('form');
  const add = (cls, text) => { const p = document.createElement('p'); p.className = cls; p.textContent = text; log.append(p); log.scrollTop = log.scrollHeight; return p; };
  const ask = async (text) => {
    box.querySelector('.chips')?.remove();
    add('me', text); msgs.push({ role: 'user', content: text });
    if (msgs.length > 28) msgs.splice(0, msgs.length - 28);
    while (msgs[0].role !== 'user') msgs.shift();
    const wait = add('bot wait', '…'); form.q.disabled = true;
    try { const r = await api('POST', '/api/chat', { messages: msgs }); wait.remove(); add('bot', r.reply); msgs.push({ role: 'assistant', content: r.reply }); }
    catch (e) { wait.remove(); add('bot err', e.message); msgs.pop(); }
    finally { form.q.disabled = false; form.q.focus(); }
  };
  btn.onclick = () => { box.hidden = !box.hidden; if (!box.hidden) form.q.focus(); };
  chatToggle = btn.onclick;
  box.querySelector('[data-x]').onclick = () => { box.hidden = true; };
  box.querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', () => ask(b.textContent)));
  form.addEventListener('submit', (ev) => { ev.preventDefault(); const t = form.q.value.trim(); if (t) { form.q.value = ''; ask(t); } });
}

/** Pastille de compteur d'une entrée du menu, reportée sur sa rubrique. */
function setBadge(id, n) {
  const b = $('#' + id); if (b) { b.textContent = n || ''; b.hidden = !n; }
  document.querySelectorAll('[data-secbadge]').forEach((x) => {
    const tot = x.dataset.secbadge.split(',').reduce((a, i) => a + (Number($('#' + i)?.textContent) || 0), 0);
    x.textContent = tot || ''; x.hidden = !tot;
  });
}

/** Menu : liste simple s'il y a peu d'entrées, sinon rubriques déroulantes (au survol, au clic ou au clavier). */
// Icônes du menu (traits simples, 24 × 24)
const ICON_PATHS = {
  '#/badger': '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  '#/temps': '<path d="M4 20V11M10 20V5M16 20v-6M2 20h20"/>',
  '#/conges': '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18M9 15l2 2 4-4"/>',
  '#/coffre': '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  '#/bien-etre': '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  '#/impact': '<path d="M12 21c-4-3-7-6.5-7-10.5A7 7 0 0 1 12 3a7 7 0 0 1 7 7.5c0 4-3 7.5-7 10.5z"/><path d="M12 7v8M9 10l3-3 3 3"/>',
  '#/meteo': '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  '#/mutuelle': '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  '#/mutuelle-rh': '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  '#/temps-salaries': '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  '#/planning': '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18M7 14h3M14 14h3M7 17h3"/>',
  '#/equipe': '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1.1-4.4A8 8 0 1 1 21 12z"/>',
  '#/organigramme': '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-4h12v4"/>',
  '#/ecarts': '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/>',
  '#/tableau': '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  '#/salaries': '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.6a5 5 0 0 1 5.5 5.4"/>',
  '#/suivi': '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 3h6v3H9zM9 11h6M9 15h4"/>',
  '#/mes-entretiens': '<path d="M4 5h11v8H8l-4 3z"/><path d="M8 9h4"/>',
  '#/recrutement': '<circle cx="10" cy="8" r="4"/><path d="M3 20c0-4 3-6 7-6"/><circle cx="17" cy="16" r="3"/><path d="M19.5 18.5L22 21"/>',
  '#/formation': '<path d="M3 8l9-4 9 4-9 4z"/><path d="M7 10v5c3 2 7 2 10 0v-5"/>',
  '#/entretiens': '<path d="M4 5h11v8H8l-4 3z"/><path d="M15 9h5v8l-3-2h-6v-2"/>',
  '#/obligations': '<path d="M9 11l2 2 4-4"/><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/>',
  '#/documents-entreprise': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M8 13h8M8 16h5"/>',
  '#/modeles': '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 12h7M9 16h7M9 8h3"/>',
  '#/appli': '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
  '#/frais': '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  '#/contacts': '<path d="M4 5h13a2 2 0 0 1 2 2v12H6a2 2 0 0 1-2-2z"/><circle cx="11.5" cy="10.5" r="2.2"/><path d="M8 16c.8-1.6 2-2.4 3.5-2.4S14.2 14.4 15 16M19 8h2M19 12h2"/>',
  '#/arrets': '<path d="M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z"/><path d="M12 9v5M9.5 11.5h5"/>',
  '#/materiel': '<rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/>',
  '#/contrats': '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  '#/registre': '<path d="M5 19V5a2 2 0 0 1 2-2h12v15H7a2 2 0 0 0-2 2 2 2 0 0 0 2 2h12"/><path d="M9 7h6"/>',
  '#/variables': '<path d="M4 6h16M4 12h10M4 18h6"/><circle cx="18" cy="16" r="3"/>',
  '#/paie': '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 9.5v5M18 9.5v5"/>',
  '#/virements': '<path d="M4 8h13l-3-3M20 16H7l3 3"/>',
  '#/mes-coordonnees': '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2.5"/><path d="M5.5 16.5c.8-1.6 2-2.5 3.5-2.5s2.7.9 3.5 2.5M14 10h5M14 13.5h4"/>',
  '#/indicateurs': '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  '#/simulateur': '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 11h2M12 11h2M16 11h0M8 15h2M12 15h2M8 18h8"/>',
  '#/apprendre': '<path d="M3 6l9-3 9 3-9 3z"/><path d="M7 8v5c0 1.5 2.2 3 5 3s5-1.5 5-3V8M21 6v6"/>',
  '#/groupe': '<rect x="4" y="3" width="10" height="18" rx="1"/><path d="M14 9h6v12h-6M7 7h4M7 11h4M7 15h4"/>',
  '#/fournisseur': '<path d="M3 21h18M5 21V8l7-5 7 5v13"/><path d="M9 21v-6h6v6"/>',
  '#/parametres': '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
};
const navIcon = (h) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[h] || '<circle cx="12" cy="12" r="8"/>'}</svg>`;

/** Sous-dossiers d'une rubrique : liens sans groupe d'abord, puis un dossier repliable par groupe (ouvert s'il contient l'écran affiché). */
function navGroups(items, link, hash, sec) {
  if ((NAV_ROLE || ME.user.role) === 'employee' || !items.some(([, r]) => r.group)) return items.map(link).join('');
  let open = []; try { open = JSON.parse(localStorage.getItem('zotrh-nav-open') || '[]'); } catch { /* */ }
  const loose = items.filter(([, r]) => !r.group), groups = [...new Set(items.filter(([, r]) => r.group).map(([, r]) => r.group))];
  return loose.map(link).join('') + groups.map((g) => {
    const list = items.filter(([, r]) => r.group === g), key = `${sec}/${g}`;
    const isOpen = list.some(([h]) => h === hash) || open.includes(key);
    return `<div class="nav-grp ${isOpen ? 'open' : ''}" data-grp="${esc(key)}"><button type="button" class="nav-grp-btn" aria-expanded="${isOpen}">${esc(g)}${list.some(([, r]) => r.badge) ? `<span class="nbadge" data-secbadge="${list.filter(([, r]) => r.badge).map(([, r]) => r.badge).join(',')}" hidden></span>` : ''}</button><div class="nav-grp-items">${list.map(link).join('')}</div></div>`;
  }).join('');
}
/** Rubrique d'une page : sous-groupe (Documents, Paie…) ou section ; un salarié a ses grandes sections. */
let NAV_ENTRIES = [], CUR_DOMAIN = null;
const domainOf = (r) => (!r ? null : (NAV_ROLE || ME.user.role) === 'employee' ? sectionOf(r) : (r.group || sectionOf(r)));
function renderNav(entries, hash) {
  const nav = $('#nav');
  const back = `<a href="#/accueil" class="nav-home"><svg class="ic" viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg><span class="lbl">Accueil</span></a>${CUR_DOMAIN ? `<div class="nav-dom">${esc(CUR_DOMAIN)}</div>` : ''}`;
  nav.classList.remove('grouped'); document.body.classList.remove('nav-grouped'); document.body.classList.add('nav-flat');
  const link0 = ([h, r]) => `<a href="${h}" class="${h === hash ? 'active' : ''}">${navIcon(h)}<span class="lbl">${esc(r.label)}</span>${r.badge ? `<span class="nbadge" id="${r.badge}" hidden></span>` : ''}</a>`;
  nav.innerHTML = back + entries.map(link0).join('');
  return;
  const link = ([h, r]) => `<a href="${h}" class="${h === hash ? 'active' : ''}">${navIcon(h)}<span class="lbl">${esc(r.label)}</span>${r.badge ? `<span class="nbadge" id="${r.badge}" hidden></span>` : ''}</a>`;
  nav.classList.toggle('grouped', entries.length > 8);
  document.body.classList.toggle('nav-grouped', entries.length > 8);
  document.body.classList.toggle('nav-flat', entries.length > 3 && entries.length <= 8);
  if (entries.length <= 8) { nav.innerHTML = entries.map(link).join(''); return; }
  nav.innerHTML = SECTIONS.map((sec) => {
    const items = entries.filter(([, r]) => sectionOf(r) === sec);
    if (!items.length) return '';
    const active = items.some(([h]) => h === hash);
    if (items.length === 1) return `<div class="nav-sec single">${link(items[0]).replace('class="', `class="nav-top `)}</div>`;
    return `<div class="nav-sec ${active ? 'active' : ''}"><button type="button" class="nav-btn" aria-expanded="false">${esc(sec)}${items.some(([, r]) => r.badge) ? `<span class="nbadge" data-secbadge="${items.filter(([, r]) => r.badge).map(([, r]) => r.badge).join(',')}" hidden></span>` : ''}</button>
      <div class="nav-menu">${navGroups(items, link, hash, sec)}</div></div>`;
  }).join('');
  nav.querySelectorAll('.nav-grp-btn').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const g = b.parentElement, isOpen = g.classList.toggle('open'); b.setAttribute('aria-expanded', String(isOpen));
    try { const k = g.dataset.grp; let o = JSON.parse(localStorage.getItem('zotrh-nav-open') || '[]'); o = isOpen ? [...new Set([...o, k])] : o.filter((x) => x !== k); localStorage.setItem('zotrh-nav-open', JSON.stringify(o)); } catch { /* */ }
  }));
  nav.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const sec = b.parentElement, open = !sec.classList.contains('open');
    nav.querySelectorAll('.nav-sec.open').forEach((x) => { x.classList.remove('open'); x.querySelector('.nav-btn')?.setAttribute('aria-expanded', 'false'); });
    sec.classList.toggle('open', open); b.setAttribute('aria-expanded', String(open));
  }));
}
document.addEventListener('click', () => $('#nav').querySelectorAll('.nav-sec.open').forEach((x) => x.classList.remove('open')));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#nav').querySelectorAll('.nav-sec.open').forEach((x) => x.classList.remove('open')); });
$('#menubtn').addEventListener('click', (e) => {
  e.stopPropagation();
  const open = !document.body.classList.contains('menu-open');
  document.body.classList.toggle('menu-open', open); $('#menubtn').setAttribute('aria-expanded', String(open));
});
window.addEventListener('hashchange', () => { document.body.classList.remove('menu-open'); $('#menubtn').setAttribute('aria-expanded', 'false'); });
$('#logout').addEventListener('click', async () => { await api('POST', '/api/logout'); ME = null; location.hash = '#/connexion'; router(); });

// ---------------- Invitation d'un salarié ----------------
async function viewInvitation() {
  const v = $('#view');
  let inv;
  try { inv = await api('GET', `/api/invitations/${encodeURIComponent(INVITE_TOKEN)}`); }
  catch (e) { v.innerHTML = `<div class="card auth-single"><h1>Lien invalide</h1><p>${esc(e.message)}</p><p><a href="#/connexion" id="tologin">Se connecter</a></p></div>`; $('#tologin').addEventListener('click', () => { INVITE_TOKEN = null; }); return; }
  v.innerHTML = `<div class="card auth-single"><div class="brand"><img class="logo" src="/logo.svg" alt="">Zot<b>RH</b></div>
    ${inv.staff_role ? `<h1>Bienvenue${inv.first_name ? ` ${esc(inv.first_name)}` : ''} !</h1><p>${esc(inv.company)} vous ouvre un <strong>accès ${inv.staff_role === 'admin' ? 'administrateur RH' : 'responsable'}</strong> à ZotRH. Choisissez votre mot de passe pour l'activer.</p>`
      : inv.gerant ? `<h1>Bienvenue${inv.first_name ? ` ${esc(inv.first_name)}` : ''} !</h1><p>${esc(inv.company)} vous ouvre un <strong>accès gérant</strong> : vue de pilotage en lecture seule (effectif, entrées et sorties, fins de contrat, coût de la paie), annuaire et organigramme.</p>` : `<h1>Bienvenue ${esc(inv.first_name)} !</h1><p>${esc(inv.company)} vous invite à créer votre espace salarié : badgeage, planning, congés, coffre-fort, mutuelle…</p>`}
    ${inv.separate ? '<p class="alert info small">Vous créez votre <strong>compte personnel de salarié(e)</strong>. Utilisez votre adresse personnelle : elle ne sera visible de personne. Votre compte actuel restera votre compte professionnel d\'administration.</p>' : ''}
    <form id="ivacc">${inv.email ? `<label>Votre identifiant<input value="${esc(inv.email)}" disabled></label>` : '<label>Votre adresse e-mail de connexion <small class="muted">(personne d\'autre ne la verra)</small><input type="email" name="email" required autocomplete="email"></label>'}
      <label>Choisissez votre mot de passe (10 caractères minimum)<input type="password" name="password" minlength="10" required autocomplete="new-password"></label>
      <label>Confirmez-le<input type="password" name="password2" minlength="10" required autocomplete="new-password"></label>
      <div id="iverr" class="alert high" role="alert" hidden></div>
      <button type="submit">Créer mon espace</button></form>
    <p class="small muted">Votre mot de passe n'est connu que de vous. Votre employeur ne peut pas le voir.</p></div>`;
  // Les erreurs s'affichent dans la page, bien visibles, et non dans un bandeau qui disparaît
  const form = $('#ivacc'), err = $('#iverr'), btn = form.querySelector('button[type=submit]');
  form.noValidate = true;
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const d = formData(form);
    const fail = (m, login) => { err.innerHTML = `${esc(m)}${login ? ' <a href="#/connexion" id="iv2login">Aller à la connexion</a>' : ''}`; err.hidden = false; $('#iv2login')?.addEventListener('click', () => { INVITE_TOKEN = null; }); err.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
    err.hidden = true;
    if (!inv.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(d.email || '').trim())) return fail('Indiquez une adresse e-mail valide.');
    if (String(d.password || '').length < 10) return fail(`Le mot de passe doit faire au moins 10 caractères (il en fait ${String(d.password || '').length}).`);
    if (d.password !== d.password2) return fail('Les deux mots de passe sont différents : retapez-les à l\'identique.');
    btn.disabled = true; btn.textContent = 'Création en cours…';
    try {
      await api('POST', `/api/invitations/${encodeURIComponent(INVITE_TOKEN)}`, { password: d.password, email: d.email });
    } catch (e) {
      btn.disabled = false; btn.textContent = 'Créer mon espace';
      return fail(e.message || 'La création a échoué : réessayez dans un instant.', /existe déjà|déjà servi/.test(e.message || ''));
    }
    INVITE_TOKEN = null; ME = null; location.hash = ''; toast('Votre accès est créé.'); router();
  });
}

/** Champs des coordonnées personnelles (inscription, espace salarié, fiche RH). */
function persoFields(p = {}, { email = true } = {}) {
  const f = (name, label, attrs = '') => `<label>${label}<input name="${name}" value="${esc(p[name] || '')}" data-allow-empty="1" ${attrs}></label>`;
  return `${email ? f('email', 'E-mail personnel', 'type="email" autocomplete="email"') : ''}${f('phone', 'Téléphone personnel', 'inputmode="tel" autocomplete="tel" placeholder="0692 …"')}
    ${f('address', 'Adresse', 'autocomplete="street-address" placeholder="n° et rue"')}${f('postal_code', 'Code postal', 'inputmode="numeric" maxlength="5" autocomplete="postal-code" placeholder="974…"')}${f('city', 'Commune', 'autocomplete="address-level2"')}
    ${f('emergency_name', "Personne à prévenir en cas d'urgence", 'placeholder="Prénom NOM"')}${f('emergency_relation', 'Lien (conjoint, parent…)')}${f('emergency_phone', 'Son téléphone', 'inputmode="tel"')}`;
}
// ---------------- Inscription d'un salarié par le lien de l'équipe ----------------
async function viewSelfSignup() {
  const v = $('#view');
  let inv;
  try { inv = await api('GET', `/api/inscription/${encodeURIComponent(SIGNUP_TOKEN)}`); }
  catch (e) { v.innerHTML = `<div class="card auth-single"><h1>Lien invalide</h1><p>${esc(e.message)}</p><p><a href="#/connexion" id="tologin">Se connecter</a></p></div>`; $('#tologin').addEventListener('click', () => { SIGNUP_TOKEN = null; }); return; }
  v.innerHTML = `<div class="card auth-single" style="max-width:640px"><div class="brand"><img class="logo" src="/logo.svg" alt="">Zot<b>RH</b></div>
    <h1>Créer mon espace salarié</h1><p>${esc(inv.company)} utilise ZotRH : planning, badgeage, congés, bulletins et documents dans votre coffre-fort.</p>
    <p class="small muted">Votre employeur valide votre demande, puis vous vous connectez avec <strong>votre adresse e-mail personnelle</strong> et le mot de passe choisi ici.</p>
    <form id="ssf"><fieldset class="efs"><legend>Qui êtes-vous ?</legend><div class="grid">
      <label>Prénom<input name="first_name" required autocomplete="given-name"></label><label>Nom<input name="last_name" required autocomplete="family-name"></label>
      <label>Date de naissance<input type="date" name="birth_date" required></label></div></fieldset>
      <fieldset class="efs"><legend>Mes coordonnées personnelles <small>visibles uniquement du service RH</small></legend><div class="grid">${persoFields({})}</div></fieldset>
      <fieldset class="efs"><legend>Mon identifiant</legend><div class="grid">
        <label>Mot de passe (10 caractères minimum)<input type="password" name="password" minlength="10" required autocomplete="new-password"></label>
        <label>Confirmez-le<input type="password" name="password2" minlength="10" required autocomplete="new-password"></label></div>
        <p class="small muted">Identifiant de connexion : votre e-mail personnel ci-dessus. Votre employeur ne voit jamais votre mot de passe.</p></fieldset>
      <label class="row small" style="flex-wrap:nowrap;align-items:flex-start"><input type="checkbox" name="rgpd" required style="width:auto;margin-top:3px"> <span>J'ai compris que ces informations servent à la gestion de mon contrat de travail (paie, planning, contact en cas d'urgence), qu'elles sont réservées au service RH de ${esc(inv.company)} et que je peux les consulter et les corriger à tout moment depuis mon espace.</span></label>
      <button type="submit">Envoyer ma demande</button></form></div>`;
  const f = $('#ssf'); f.email.required = true; f.phone.required = true;
  onSubmit(f, async (d) => {
    if (d.password !== d.password2) throw new Error('Les deux mots de passe sont différents');
    const r = await api('POST', `/api/inscription/${encodeURIComponent(SIGNUP_TOKEN)}`, { ...d, rgpd: Boolean(d.rgpd) });
    v.innerHTML = `<div class="card auth-single"><div class="brand"><img class="logo" src="/logo.svg" alt="">Zot<b>RH</b></div><h1>Demande envoyée</h1>
      <p>Merci ${esc(d.first_name)} ! ${esc(r.company)} doit maintenant valider votre demande. ${''}Vous recevrez un e-mail dès que votre espace est ouvert.</p>
      <p>Ensuite, connectez-vous avec <strong>${esc(d.email)}</strong> et votre mot de passe.</p><p><a href="#/connexion" id="tologin">Aller à la connexion</a></p></div>`;
    $('#tologin').addEventListener('click', () => { SIGNUP_TOKEN = null; });
  });
}
// ---------------- Mes coordonnées (espace salarié) ----------------
async function viewMesCoordonnees(v) {
  const p = await api('GET', '/api/me/perso');
  const e = ME.employee || {};
  v.innerHTML = `<h1>Mes coordonnées</h1>
    <div class="card"><h2>Coordonnées personnelles</h2><p class="small muted">Visibles uniquement du service RH : jamais de vos collègues. Pensez à les mettre à jour si vous déménagez ou changez de numéro.</p>
      <form id="mpf" class="grid">${persoFields(p)}<div><button type="submit">Enregistrer</button></div></form></div>
    <div class="card"><h2>Coordonnées professionnelles</h2><p class="small muted">Visibles de vos collègues (annuaire et organigramme).</p>
      <form id="mprof" class="grid"><label>Téléphone professionnel<input name="phone_pro" data-allow-empty="1" value="${esc(e.phone_pro || '')}" placeholder="0692 …"></label>
      <label>E-mail professionnel<input type="email" name="email_pro" data-allow-empty="1" value="${esc(e.email_pro || '')}"></label><div><button type="submit">Enregistrer</button></div></form></div>
    <p class="small muted">Votre identifiant de connexion se change dans le menu de votre compte. Votre n° de sécurité sociale et votre IBAN sont gérés par le service RH.</p>`;
  onSubmit($('#mpf'), async (d) => { await api('PUT', '/api/me/perso', d); toast('Coordonnées personnelles enregistrées'); });
  onSubmit($('#mprof'), async (d) => { await api('PUT', '/api/me/contact', d); ME = null; toast('Coordonnées professionnelles enregistrées'); });
}

// ---------------- Connexion / création d'entreprise ----------------
function viewAuth() {
  const v = $('#view');
  const signup = location.hash === '#/inscription';
  document.body.classList.add('lp-on');
  const ck = (t) => `<li><span class="lp-ck"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 10.5l3.2 3L15 6.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span>${t}</span></li>`;
  const feat = (id, tag, title, text, items, mock, rev) => `<section class="lp-row${rev ? ' rev' : ''}" ${id ? `id="${id}"` : ''}><div class="lp-in lp-row-grid">
    <div class="lp-row-txt"><span class="lp-badge">${tag}</span><h2>${title}</h2><p class="lp-sub">${text}</p><ul class="lp-check">${items.map(ck).join('')}</ul>
      <button type="button" class="lp-btn" data-goto="lp-login">Accéder à mon espace</button></div>
    <div class="lp-mock" aria-hidden="true">${mock}</div></div></section>`;
  v.innerHTML = `<div class="lp">
  <header class="lp-nav"><div class="lp-in">
    <div class="brand"><img class="logo" src="/logo.svg" alt="">Zot<b>RH</b></div>
    <nav class="lp-links"><button type="button" data-goto="lp-f">Fonctionnalités</button><button type="button" data-goto="lp-run">La Réunion</button><button type="button" data-goto="lp-faq">Questions</button></nav>
    <button type="button" class="lp-btn small" data-goto="lp-login">Se connecter</button>
  </div></header>

  <section class="lp-hero"><div class="lp-in lp-hero-grid">
    <div class="lp-hero-txt">
      <span class="lp-badge">RH et paie · La Réunion</span>
      <h1>Le logiciel RH et paie <em>pour les débutants</em></h1>
      <p class="lp-sub">Badgeage, congés, coffre-fort, préparation de la paie et DSN : tout est réuni au même endroit, avec un mode d'emploi à chaque étape.</p>
      <ul class="lp-check lp-hero-ck">${['Badgeage sur téléphone, contrôlé sur vos sites', 'Congés, heures supplémentaires et alertes RH', 'Bulletins et documents dans un coffre-fort chiffré', 'Variables de paie et DSN prêtes à envoyer'].map(ck).join('')}</ul>
      <div class="hero-cards" aria-hidden="true">
        <div class="hc hc1"><span class="hc-dot ok"></span><div><strong>Arrivée enregistrée</strong><small>08:02 · Site Nord</small></div></div>
        <div class="hc hc2"><span class="hc-dot blue"></span><div><strong>Congés acceptés</strong><small>du 21 au 31 décembre</small></div></div>
        <div class="hc hc3"><span class="hc-dot bdx"></span><div><strong>Bulletins déposés</strong><small>12 coffres-forts mis à jour</small></div></div>
      </div>
    </div>
    <div class="lp-login card" id="lp-login">
    ${signup ? `<h2 class="lp-formt">Créer votre espace</h2><form id="f" method="post" action="/" autocomplete="on">
      <fieldset class="profil"><legend>Vous créez l'espace en tant que</legend>
        <p class="small muted" style="margin:0 0 6px">Seul un gérant ou un administrateur crée l'espace. Vous inviterez ensuite chaque salarié depuis « Salariés » ; un salarié ne peut pas créer d'espace ni devenir administrateur de lui-même.</p>
        <label class="mcase"><input type="radio" name="profile" value="gerant" required><span><strong>Gérant(e) ou dirigeant(e)</strong><small class="muted">Vous dirigez la structure et gérez vous-même le personnel, ou le confierez à votre service RH.</small></span></label>
        <label class="mcase"><input type="radio" name="profile" value="rh" required><span><strong>Administrateur(trice)</strong><small class="muted">Vous gérez le personnel, les plannings et la paie, et vous faites partie de l'effectif.</small></span></label>
        <label class="mcase"><input type="radio" name="profile" value="externe" required><span><strong>Administrateur(trice) externe (prestataire)</strong><small class="muted">Vous administrez ZotRH pour cette structure sans en être salarié(e) : vous n'apparaîtrez ni dans l'organigramme, ni dans l'annuaire, ni dans le planning.</small></span></label></fieldset>
      <p class="small muted">Vous serez administrateur de l'espace. Vous créerez ensuite l'accès de chaque salarié, avec un espace personnel limité à ce qui le concerne.</p>
      <label>Nom de l'entreprise<input name="companyName" required></label>
      <label>SIRET<input name="siret" inputmode="numeric" pattern="\\d{14}" title="14 chiffres"></label>
      <div class="grid"><label>Prénom<input name="firstName" required></label><label>Nom<input name="lastName" required></label></div>
      <label>E-mail professionnel<input name="email" type="email" required autocomplete="username"></label>
      <label>Mot de passe (10 caractères min.)<input name="password" type="password" minlength="10" required autocomplete="new-password"></label>
      <button type="submit">Créer mon espace entreprise</button>
      <p class="small"><a href="#/connexion">J'ai déjà un compte</a></p></form>`
    : `<h2 class="lp-formt">Se connecter</h2><p class="small muted" style="margin-top:-4px">Accès réservé aux équipes déjà inscrites.</p><form id="f" method="post" action="/" autocomplete="on">
      <label>E-mail<input name="email" type="email" required autocomplete="username"></label>
      <label>Mot de passe<input name="password" type="password" required autocomplete="current-password"></label>
      <button type="submit">Se connecter</button>
      <p class="small"><a href="#" id="forgot">Mot de passe oublié ?</a></p>
      <p class="small" data-signup><a href="#/inscription">Créer un espace pour mon entreprise</a></p></form>`}
    </div>
  </div></section>

  <section class="lp-strip"><div class="lp-in">
    ${[['Heure de La Réunion', 'planning et badgeage à l\'heure locale'], ['20 décembre férié', 'et jours fériés locaux intégrés'], ['LODEOM contrôlée', 'allègements DOM vérifiés'], ['Données chiffrées', 'documents et informations sensibles']].map(([a, b]) => `<div><strong>${a}</strong><small>${b}</small></div>`).join('')}
  </div></section>

  ${feat('lp-f', 'Temps de travail', 'Un badgeage simple, des heures justes', 'Vos salariés pointent en deux gestes depuis leur téléphone. Vous voyez le prévu et le réalisé, et les heures supplémentaires se calculent seules.',
    ['Badgeage contrôlé par site, même en équipes mobiles', 'Oublis de pointage signalés automatiquement', 'Compteurs d\'heures, RCC et majorations paramétrables', 'Planning partagé avec chaque salarié'],
    `<div class="mk"><div class="mk-h"><strong>Aujourd'hui</strong><span class="pill ok">4 présents</span></div>
      ${[['LH', 'Léa H.', '08:02', '—', 'ok'], ['KP', 'Kévin P.', '07:55', '12:01', 'ok'], ['IG', 'Inès G.', '—', '—', 'warn']].map(([i, n, a, d, st]) => `<div class="mk-r"><span class="mk-av">${i}</span><span class="mk-n">${n}</span><span class="mk-t">${a}</span><span class="mk-t">${d}</span><span class="pill ${st}">${st === 'ok' ? 'pointé' : 'oubli ?'}</span></div>`).join('')}
      <div class="mk-bar"><span style="width:72%"></span></div><small class="muted">Heures de la semaine : 128 h sur 175 h prévues</small></div>`)}
  ${feat('', 'Documents', 'Un coffre-fort pour chaque salarié', 'Déposez les bulletins et les contrats en une fois : ZotRH les range, les renomme et prévient chaque salarié. Signature et accusé de lecture inclus.',
    ['Import en masse par glisser-déposer', 'Bulletins renommés « Paie juillet 2026 » automatiquement', 'Signature électronique avec preuve', 'Chaque salarié ne voit que ses documents'],
    `<div class="mk">${[['Paie juillet 2026', 'Bulletin de paie', 'lu'], ['Contrat de travail', 'Contrat', 'signé'], ['Attestation mutuelle', 'Mutuelle', 'nouveau']].map(([t, k, st]) => `<div class="mk-doc"><span class="mk-file"></span><span><strong>${t}</strong><small>${k}</small></span><span class="pill ${st === 'nouveau' ? 'warn' : 'ok'}">${st}</span><span class="mk-dots">⋯</span></div>`).join('')}</div>`, true)}
  ${feat('', 'Paie', 'La paie préparée, sans mauvaise surprise', 'Absences, primes et variables du mois sont rassemblées pour vous. Les bulletins, la DSN et les virements suivent, avec les règles de La Réunion déjà en place.',
    ['Variables de paie prêtes pour votre gestionnaire', 'DSN mensuelle et signalements de fin de contrat', 'Tous les salaires virés en une seule fois', 'Simulateur de coût d\'embauche'],
    `<div class="mk"><div class="mk-h"><strong>Paie de juillet</strong><span class="pill ok">prête</span></div>
      ${[['Salaires bruts', '48 320 €'], ['Allègements LODEOM', '− 6 140 €'], ['Net à payer', '37 905 €']].map(([a, b]) => `<div class="mk-kv"><span>${a}</span><strong>${b}</strong></div>`).join('')}
      <div class="mk-steps"><span class="on">Variables</span><span class="on">Bulletins</span><span class="on">DSN</span><span>Virements</span></div></div>`)}

  <section class="lp-run" id="lp-run"><div class="lp-in">
    <span class="lp-badge">Fait à La Réunion</span><h2>Pensé pour les structures réunionnaises</h2>
    <div class="lp-cards">${[['Règles locales', 'Heure de La Réunion, 20 décembre férié, alerte cyclonique dans l\'application.'], ['Allègements DOM', 'LODEOM vérifiée salarié par salarié, avec les mises à jour légales.'], ['Conventions collectives', 'Grilles de salaires et règles de votre convention, prêtes à l\'emploi.'], ['Vos données protégées', 'Chiffrement, double authentification, export RGPD pour chaque salarié.']].map(([a, b]) => `<div class="lp-card"><strong>${a}</strong><p>${b}</p></div>`).join('')}</div>
  </div></section>

  <section class="lp-faq" id="lp-faq"><div class="lp-in lp-narrow">
    <h2>Questions / réponses</h2>
    ${[['Je débute en RH : est-ce fait pour moi ?', 'Oui. Chaque écran a un mode d\'emploi en quelques étapes, et l\'espace Apprendre explique les notions de paie et de droit du travail avec des mots simples.'],
      ['Comment mes salariés accèdent-ils à leur espace ?', 'Vous les invitez depuis « Salariés » : chacun reçoit un lien par e-mail et choisit lui-même son mot de passe. Personne d\'autre ne le connaît.'],
      ['Mes données sont-elles en sécurité ?', 'Plusieurs protections se cumulent : documents et informations sensibles chiffrés et hébergés en France ; double authentification pour les administrateurs ; mots de passe trop simples refusés ; nombre d\'essais de connexion limité ; déconnexion automatique après 30 minutes d\'inactivité pour les comptes RH ; e-mail d\'alerte à chaque connexion depuis un nouvel appareil ; liste des appareils connectés, que l\'on peut déconnecter à distance ; journal des actions et sauvegardes chiffrées. Chaque salarié ne voit que ce qui le concerne. Aucun système n\'est infaillible, mais ces mesures réduisent fortement le risque.'],
      ['Les virements des salaires sont-ils protégés ?', 'Oui. Les IBAN sont vérifiés, chiffrés et masqués. Tout changement de RIB est signalé par e-mail aux administrateurs et au salarié, et doit être confirmé de vive voix avant le prochain virement : c\'est la parade à la fraude au changement de RIB. Votre mot de passe est redemandé et chaque virement préparé est notifié à tous les administrateurs. L\'argent ne passe jamais par ZotRH : vous validez dans votre banque, directement ou via Bridge, prestataire agréé par la Banque de France.'],
      ['Comment fonctionne la signature électronique ?', 'Elle est intégrée à ZotRH, sans service extérieur. Le salarié ouvre d\'abord le document, coche son accord, écrit « Lu et approuvé » (la date est ajoutée automatiquement) et confirme avec son mot de passe. ZotRH conserve une preuve : empreinte numérique du document, date et heure, appareil et adresse IP. C\'est une signature électronique simple au sens du règlement européen eIDAS, adaptée à la plupart des documents RH.'],
      ['Qui voit quels documents ?', 'Chaque salarié ne voit que ses propres documents dans son coffre-fort ; un document peut même y être « réservé RH ». Les documents de l\'entreprise sont rangés par dossier, et vous choisissez pour chaque dossier qui peut le voir : tous les salariés, les responsables, ou les administrateurs seuls.'],
      ['Le gérant peut-il tout gérer lui-même ?', 'Oui. Il peut être invité en simple lecture (vue de pilotage), ou comme « gérant qui gère aussi », avec les droits d\'administrateur : salariés, paie, virements, paramètres.'],
      ['Faut-il installer quelque chose ?', 'Non. ZotRH s\'ouvre dans le navigateur, sur ordinateur comme sur téléphone, et peut s\'ajouter à l\'écran d\'accueil comme une application.']].map(([q, a]) => `<details class="lp-q"><summary>${q}</summary><p>${a}</p></details>`).join('')}
  </div></section>

  <section class="lp-cta"><div class="lp-in">
    <h2>Prêt à simplifier votre RH ?</h2><p>Connectez-vous à votre espace, ou créez celui de votre structure.</p>
    <div class="lp-cta-b"><button type="button" class="lp-btn light" data-goto="lp-login">Se connecter</button><a class="lp-btn outline" href="#/inscription" data-signup>Créer mon espace</a></div>
  </div></section>
  <footer class="lp-foot"><div class="lp-in"><div class="brand"><img class="logo" src="/logo.svg" alt="">Zot<b>RH</b></div><small>Logiciel RH et paie pour les débutants · La Réunion · <a href="/mentions-legales">Mentions légales</a></small></div></footer>
  </div>`;
  v.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => {
    const t = document.getElementById(b.dataset.goto); t?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (b.dataset.goto === 'lp-login') setTimeout(() => t?.querySelector('input')?.focus({ preventScroll: true }), 450);
  }));
  api('GET', '/api/config').then((c) => {
    if (c.signup) return;
    v.querySelectorAll('[data-signup]').forEach((x) => x.remove());
    if (signup) $('#f').outerHTML = '<p>La création d\'un nouvel espace est fermée sur ce serveur. Demandez un accès à votre service RH.</p><p class="small"><a href="#/connexion">Se connecter</a></p>';
  }).catch(() => {});
  const bye = (() => { try { const m = sessionStorage.getItem('zotrh-bye'); sessionStorage.removeItem('zotrh-bye'); return m; } catch { return null; } })();
  if (bye && $('#f')) $('#f').insertAdjacentHTML('afterbegin', `<p class="alert info small">${esc(bye)}. Reconnectez-vous pour continuer.</p>`);
  $('#forgot')?.addEventListener('click', (ev) => {
    ev.preventDefault();
    const mailv = $('#f [name=email]')?.value || '';
    $('#f').outerHTML = `<form id="ff"><h2 class="lp-formt">Mot de passe oublié</h2><p class="small muted">Indiquez l'adresse de votre compte : vous recevrez un lien pour choisir un nouveau mot de passe (valable 30 minutes).</p>
      <label>E-mail<input name="email" type="email" required autocomplete="username" value="${esc(mailv)}"></label><button type="submit">Recevoir le lien</button>
      <p class="small"><a href="#/connexion" id="ffback">Retour à la connexion</a></p></form>`;
    $('#ffback').addEventListener('click', (e2) => { e2.preventDefault(); viewAuth(); });
    onSubmit($('#ff'), async (d) => { const r = await api('POST', '/api/password/forgot', d); $('#ff').innerHTML = `<h2 class="lp-formt">Vérifiez vos e-mails</h2><p>${esc(r.message)}</p><p class="small muted">Rien reçu ? Regardez les courriers indésirables, ou demandez à votre service RH de vérifier votre adresse.</p><p class="small"><a href="#/connexion" id="ffback2">Retour à la connexion</a></p>`; $('#ffback2').addEventListener('click', (e2) => { e2.preventDefault(); viewAuth(); }); });
  });
  onSubmit($('#f'), async (d) => {
    const r = await api('POST', signup ? '/api/signup' : '/api/login', d);
    if (r && r.need_2fa) {
      // Deuxième étape : code de l'application d'authentification (ou code de secours)
      $('#f').outerHTML = `<form id="f2"><h2 style="margin-top:0">Code de vérification</h2>
        <p class="small">Saisissez le code à 6 chiffres affiché par votre application d'authentification.</p>
        <label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" required maxlength="11" autofocus></label>
        <button type="submit">Valider</button><p class="small muted">Téléphone perdu ? Saisissez l'un de vos codes de secours (format XXXXX-XXXXX).</p></form>`;
      $('#f2 input').focus();
      onSubmit($('#f2'), async (x) => {
        const k = await api('POST', '/api/login/2fa', { ticket: r.ticket, code: x.code });
        if (k.recovery_used) toast('Code de secours utilisé : pensez à en générer de nouveaux (Paramètres)');
        ME = null; location.hash = ''; router();
      });
      return;
    }
    ME = null; location.hash = ''; router();
  });
}

/** Nouveau mot de passe depuis le lien reçu par e-mail. */
function viewResetPassword() {
  const v = $('#view');
  v.innerHTML = `<div class="card auth-single"><img src="/logo.svg" alt="" width="48" height="48"><h1>Nouveau mot de passe</h1>
    <form id="rp"><label>Nouveau mot de passe (10 caractères minimum)<input name="password" type="password" minlength="10" required autocomplete="new-password"></label>
    <label>Confirmez-le<input name="password2" type="password" minlength="10" required autocomplete="new-password"></label>
    <p class="small muted">Conseil : une petite phrase facile à retenir pour vous, difficile à deviner pour les autres. Tous vos appareils seront déconnectés.</p>
    <button type="submit">Enregistrer</button></form></div>`;
  onSubmit($('#rp'), async (d) => {
    if (d.password !== d.password2) throw new Error('Les deux mots de passe sont différents');
    await api('POST', '/api/password/reset', { token: RESET_TOKEN, password: d.password });
    RESET_TOKEN = null; toast('Mot de passe enregistré : connectez-vous'); location.hash = '#/connexion'; router();
  });
}

/** Sécurité de mon compte : mot de passe, double authentification, appareils connectés, dernières connexions. */
async function viewSecurite(v) {
  const s = await api('GET', '/api/me/securite');
  v.innerHTML = `<h1>Sécurité de mon compte</h1>
    ${modeEmploi('securite', [`Par sécurité, vous êtes déconnecté après <strong>${s.idle_minutes >= 60 ? `${Math.round(s.idle_minutes / 60)} h` : `${s.idle_minutes} minutes`}</strong> sans activité.`,
      'À chaque connexion depuis un <strong>appareil inhabituel</strong>, un e-mail vous prévient. Si ce n\'est pas vous : changez votre mot de passe et déconnectez les autres appareils.',
      'Activez la <strong>double authentification</strong> : même avec votre mot de passe, personne ne peut entrer sans votre téléphone.'])}
    ${s.failures_30d ? `<div class="alert warn small">${s.failures_30d} tentative(s) de connexion échouée(s) sur votre compte ces 30 derniers jours. Si ce n'était pas vous, changez votre mot de passe.</div>` : ''}
    <div class="grid2">
      <div class="card"><h2>Changer mon mot de passe</h2><form id="pwf" class="rg-form">
        <label>Mot de passe actuel<input name="current" type="password" required autocomplete="current-password"></label>
        <label>Nouveau mot de passe (10 caractères minimum)<input name="password" type="password" minlength="10" required autocomplete="new-password"></label>
        <label>Confirmez-le<input name="password2" type="password" minlength="10" required autocomplete="new-password"></label>
        <div><button type="submit">Changer le mot de passe</button></div><p class="small muted">Vos autres appareils seront déconnectés.</p></form></div>
      <div class="card" id="sec2fa2"></div>
    </div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Appareils connectés (${s.sessions.length})</h2>${s.sessions.length > 1 ? '<button type="button" class="ghost small" id="secall">Déconnecter tous mes autres appareils</button>' : ''}</div>
      <div class="table-wrap"><table><thead><tr><th>Appareil</th><th>Connexion</th><th>Dernière activité</th><th></th></tr></thead><tbody>
      ${s.sessions.map((x) => `<tr><td>${esc(x.device === 'Appareil' ? 'Appareil (connexion antérieure)' : x.device)}${x.current ? ' <span class="pill ok">cet appareil</span>' : ''}</td><td>${x.created_at ? dateTime(x.created_at) : '—'}</td><td>${x.last_seen ? dateTime(x.last_seen) : '—'}</td><td>${x.current ? '' : `<button type="button" class="ghost small" data-sx="${x.id}">Déconnecter</button>`}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="card"><h2>Dernières connexions</h2><div class="table-wrap"><table><thead><tr><th>Date</th><th>Appareil</th><th>Résultat</th></tr></thead><tbody>
      ${s.history.map((h) => `<tr><td>${dateTime(h.at.replace(' ', 'T') + 'Z')}</td><td>${esc(h.device || '')}</td><td>${h.result === 'ok' ? '<span class="pill ok">réussie</span>' : '<span class="pill warn">mot de passe incorrect</span>'}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Aucune connexion enregistrée pour le moment.</td></tr>'}</tbody></table></div></div>`;
  twoFaCard($('#sec2fa2')).catch(() => { $('#sec2fa2').remove(); });
  onSubmit($('#pwf'), async (d) => {
    if (d.password !== d.password2) throw new Error('Les deux nouveaux mots de passe sont différents');
    await api('PUT', '/api/me/password', { current: d.current, password: d.password }); toast('Mot de passe changé'); viewSecurite(v);
  });
  $('#secall')?.addEventListener('click', async () => { if (!confirm('Déconnecter tous vos autres appareils ?')) return; const r = await api('POST', '/api/me/sessions/autres'); toast(`${r.closed} appareil(s) déconnecté(s)`); viewSecurite(v); });
  v.querySelectorAll('[data-sx]').forEach((b) => b.addEventListener('click', async () => { await api('DELETE', `/api/me/sessions/${b.dataset.sx}`); toast('Appareil déconnecté'); viewSecurite(v); }));
}

// ---------------- Double authentification ----------------
/** Codes de secours affichés une seule fois : à télécharger ou noter. */
function showRecoveryCodes(box, codes, done) {
  box.innerHTML = `<h2>Vos codes de secours</h2>
    <p class="small">Chaque code permet de vous connecter <strong>une seule fois</strong> si vous n'avez plus votre téléphone. Conservez-les en lieu sûr (papier, gestionnaire de mots de passe) : ils ne seront plus affichés.</p>
    <div class="codes2fa">${codes.map((c) => `<code>${esc(c)}</code>`).join('')}</div>
    <div class="row"><button type="button" class="ghost" id="rcdl">Télécharger (.txt)</button><button type="button" id="rcok">J'ai conservé mes codes</button></div>`;
  box.querySelector('#rcdl').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`Codes de secours ZotRH (${ME?.user?.email || ''})\r\nChaque code ne sert qu'une fois.\r\n\r\n${codes.join('\r\n')}\r\n`], { type: 'text/plain' }));
    a.download = 'zotrh-codes-de-secours.txt'; a.click();
  });
  box.querySelector('#rcok').addEventListener('click', done);
}

/** Activation : QR code à scanner avec l'application, puis code de vérification. */
async function twoFaSetup(box, done) {
  const s = await api('POST', '/api/2fa/setup');
  box.innerHTML = `<h2>Activer la double authentification</h2>
    <ol class="small steps2fa">
      <li>Installez une application d'authentification gratuite sur votre téléphone : Google Authenticator, Microsoft Authenticator ou FreeOTP.</li>
      <li>Dans l'application, ajoutez un compte en scannant ce code :</li></ol>
    <div class="qr2fa"><img src="${s.qr}" alt="QR code à scanner avec l'application d'authentification" width="200" height="200">
      <p class="small muted">Impossible de scanner ? Saisissez cette clé dans l'application :<br><code>${esc(s.secret)}</code></p></div>
    <form id="tfa" class="row"><label style="flex:1">3. Code à 6 chiffres affiché par l'application<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required></label><button type="submit">Activer</button></form>`;
  onSubmit(box.querySelector('#tfa'), async (d) => {
    const r = await api('POST', '/api/2fa/enable', { code: d.code });
    toast('Double authentification activée');
    showRecoveryCodes(box, r.recovery_codes, done);
  });
}

/** Carte des paramètres : état, codes de secours, désactivation, obligation pour les administrateurs. */
async function twoFaCard(box) {
  const st = await api('GET', '/api/2fa');
  const admin = ME.user.role === 'admin';
  box.innerHTML = `<h2>Double authentification</h2>
    ${st.enabled ? `<p><span class="pill ok">active</span> À chaque connexion, un code de votre application d'authentification est demandé après le mot de passe. Codes de secours restants : <strong>${st.recovery_left}</strong>.</p>
      <div class="row"><button type="button" class="ghost" id="tfnew">Nouveaux codes de secours</button>${st.required ? '' : '<button type="button" class="ghost" id="tfoff">Désactiver</button>'}</div>`
    : `<p class="small">Protégez l'accès aux salaires, IBAN et données des salariés : en plus du mot de passe, un code à 6 chiffres de votre téléphone est demandé à la connexion. Gratuit, sans SMS.</p>
      <button type="button" id="tfon">Activer la double authentification</button>`}
    ${admin ? `<label class="rg-check small" style="margin-top:12px"><input type="checkbox" id="tfpol" ${ME.company.require_2fa ? 'checked' : ''}><span>Obligatoire pour tous les administrateurs de l'entreprise (recommandé)</span></label>` : ''}`;
  box.querySelector('#tfon')?.addEventListener('click', () => twoFaSetup(box, () => twoFaCard(box)).catch((e) => toast(e.message)));
  box.querySelector('#tfnew')?.addEventListener('click', async () => {
    const code = prompt("Code à 6 chiffres de votre application d'authentification :"); if (!code) return;
    try { const r = await api('POST', '/api/2fa/recovery', { code }); showRecoveryCodes(box, r.recovery_codes, () => twoFaCard(box)); } catch (e) { toast(e.message); }
  });
  box.querySelector('#tfoff')?.addEventListener('click', async () => {
    const password = prompt('Pour désactiver, saisissez votre mot de passe :'); if (!password) return;
    try { await api('POST', '/api/2fa/disable', { password }); toast('Double authentification désactivée'); twoFaCard(box); } catch (e) { toast(e.message); }
  });
  box.querySelector('#tfpol')?.addEventListener('change', async (ev) => {
    try {
      const r = await api('PUT', '/api/2fa/policy', { required: ev.target.checked });
      ME.company.require_2fa = r.required;
      toast(r.required ? `Obligatoire pour les administrateurs${r.admins_without ? ` : ${r.admins_without} devra l'activer à sa prochaine connexion` : ''}` : "La double authentification n'est plus obligatoire");
    } catch (e) { ev.target.checked = !ev.target.checked; toast(e.message); }
  });
}

/** Administrateur à qui l'entreprise impose la double authentification : écran d'activation avant tout le reste. */
async function view2faForced(v) {
  v.innerHTML = `<div class="auth-wrap"><section class="card" id="tfforced" style="max-width:560px;margin:40px auto"></section></div>`;
  const box = $('#tfforced');
  box.innerHTML = `<h1>Sécurisez votre compte</h1><p>Votre entreprise demande à ses administrateurs d'activer la double authentification avant d'accéder à ZotRH.</p>
    <div class="row"><button type="button" id="tfgo">Commencer</button><button type="button" class="ghost" id="tfout">Se déconnecter</button></div>`;
  box.querySelector('#tfout').addEventListener('click', async () => { await api('POST', '/api/logout').catch(() => {}); ME = null; location.hash = '#/connexion'; router(); });
  box.querySelector('#tfgo').addEventListener('click', () => twoFaSetup(box, () => { ME = null; location.hash = ''; router(); }).catch((e) => toast(e.message)));
}

// ---------------- Badgeuse ----------------
const REQ_STATUS = { to_justify: '<span class="pill bad">à justifier</span>', pending: '<span class="pill warn">en attente</span>',
  approved: '<span class="pill ok">accepté</span>', refused: '<span class="pill bad">refusé</span>' };
const hmSigned = (m) => `${m < 0 ? '−' : '+'}${hhmm(Math.abs(m))}`;

async function doPunch(s) {
  const pos = s.geoloc_mode === 'off' ? null : await locate(s.geoloc_mode === 'required');
  const body = pos ? { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy } : {};
  if (QR_TOKEN) body.qr = QR_TOKEN;
  const r = await api('POST', '/api/punch', body);
  QR_TOKEN = null; // un scan = un badgeage
  return r;
}

/** Nouvel embauché : son contrat attend son choix de mutuelle. Avis affiché en haut de ses pages. */
async function parcoursBanner(v, onMutuelle = false) {
  if (!ME.employee) return;
  let r; try { r = await api('GET', '/api/me/parcours'); } catch { return; }
  if (!r.waiting_mutuelle) return;
  for (let i = 0; i < 40 && !v.querySelector('h1'); i++) await new Promise((ok) => setTimeout(ok, 50));
  const h1 = v.querySelector('h1'); if (!h1 || v.querySelector('.pbanner')) return;
  h1.insertAdjacentHTML('afterend', `<div class="alert high pbanner"><strong>Avant de recevoir votre contrat : faites votre choix de mutuelle</strong>
    <small>Votre ${esc((r.contract || 'contrat').toLowerCase())} est prêt et déjà signé par l'employeur. Il arrivera dans votre coffre-fort dès que vous aurez adhéré à la mutuelle de l'entreprise ou demandé une dispense${onMutuelle ? ' (ci-dessous)' : ''}.</small>
    ${onMutuelle ? '' : '<a class="btnlike" href="#/mutuelle">Faire mon choix de mutuelle</a>'}</div>`);
}

async function viewPunch(v) {
  parcoursBanner(v);
  const s = await api('GET', '/api/punch/status');
  const isIn = s.next === 'in';
  const pendingEarly = s.requests_today.find((r) => r.kind === 'EARLY_START' && r.status === 'pending');
  const ext = s.requests_today.filter((r) => r.kind === 'EXTEND');
  const canAskLater = !isIn && !s.overtime_allowed;
  const tiles = [['#/conges', 'Absences', 'Poser un congé'], ['#/coffre', 'Coffre-fort', 'Mes documents'], ['#/temps', 'Mon temps', 'Heures et compteurs'], ['#/planning', 'Planning', 'Mes horaires']]
    .filter(([h]) => ROUTES[h] && ROUTES[h].roles.includes(ME.user.role) && (!ROUTES[h].show || ROUTES[h].show()));
  v.innerHTML = `<div class="home-grid"><div class="card punch">
    <h1>Bonjour ${esc(ME.employee?.first_name || '')}</h1>
    <p class="muted">${new Date().toLocaleDateString('fr-FR', { timeZone: 'Indian/Reunion', weekday: 'long', day: 'numeric', month: 'long' })}
      ${s.holiday ? ` — <strong>jour férié : ${esc(s.holiday)}</strong>` : ''}</p>
    ${QR_TOKEN ? '<div class="alert info">QR code de la pointeuse scanné : appuyez sur le bouton pour badger.</div>' : s.qr_mode === 'required' ? '<p class="small muted">Sur site : scannez le QR code de la pointeuse avec l\'appareil photo. En rendez-vous : badgez ici, sur le lieu prévu au planning.</p>' : ''}
    <p class="plan-today">${s.shifts_today.length ? `Votre planning : <strong>${s.shifts_today.map((x) => `${x.start_time}–${x.end_time}`).join(', ')}</strong>` : '<span class="muted">Pas de créneau planifié aujourd\'hui</span>'}
      ${s.extension_until ? ` · fin plus tardive acceptée jusqu'à <strong>${esc(s.extension_until)}</strong>` : ''}</p>
    <button id="pbtn" class="punch-btn ${isIn ? '' : 'out'}" ${s.cyclone_level === 'rouge' ? 'disabled' : ''}>
      ${isIn ? 'Arrivée' : 'Départ'}</button>
    <p id="pmsg" class="muted">${isIn ? '' : `Présent depuis <strong>${time(s.punches_today[s.punches_today.length - 1]?.ts || Date.now())}</strong> — `}Temps badgé terminé aujourd'hui : <strong>${hm(s.worked_minutes_today)}</strong></p>
    ${s.shifts_today.filter((x) => x.lat != null).map((x) => `<div class="alert low place">${ICO.pin} <strong>${esc(x.label || 'Rendez-vous')}</strong> ${x.start_time}–${x.end_time}<small>${esc(x.address || '')}</small>${goLinks(x)}</div>`).join('')}
    <div id="pask"></div>
    ${pendingEarly ? `<div class="alert low">Demande pour badger avant votre planning envoyée : en attente de l'accord de votre responsable.<small>${esc(pendingEarly.reason)}</small></div>` : ''}
    ${ext.map((r) => `<div class="alert ${r.status === 'approved' ? 'info' : r.status === 'refused' ? 'high' : 'low'}">Finir à ${esc(r.until_time)} : ${REQ_STATUS[r.status]}${r.decision_note ? `<small>${esc(r.decision_note)}</small>` : ''}</div>`).join('')}
    ${canAskLater ? '<button class="ghost" id="later">Demander à finir plus tard</button>' : ''}
    ${s.lates_month >= s.late_warning_threshold ? `<div class="alert high">Vous avez ${s.lates_month} retards ce mois-ci. Les retards répétés peuvent faire l'objet d'un rappel à l'ordre prévu au règlement intérieur.</div>` : ''}
    ${s.to_justify.length ? `<div class="card-inner"><h2>À justifier</h2>${s.to_justify.map((r) => justifyRow(r)).join('')}
      <p class="small muted">Sans justification, le pointage de la journée n'est pas validé.</p></div>` : ''}
    <div class="table-wrap"><table><tbody>${s.punches_today.map((p) => `<tr><td>${p.type === 'in' ? 'Arrivée' : 'Départ'}</td>
      <td>${time(p.ts)}</td><td>${p.source === 'correction' ? '<span class="pill">corrigé</span>'
        : p.in_zone ? (p.place_label ? placeOf(p) : `<span class="pill ok">sur site</span>${placeOf(p)}`) : '<span class="pill warn">hors zone</span>'}</td></tr>`).join('')}</tbody></table></div>
    ${!s.overtime_allowed && 'Notification' in window && Notification.permission === 'default' ? '<button class="ghost small" id="notif">Activer les rappels de fin de journée</button>' : ''}
    <p class="notice">${s.geoloc_mode === 'off' ? 'Badgeage sans géolocalisation.'
      : "Votre position est lue <strong>une seule fois, au moment où vous badgez</strong>, pour vérifier que vous êtes sur un site. Elle n'est jamais suivie en continu et seules la distance au site et la précision sont enregistrées."}</p>
  </div>
  <aside class="home-side">${tiles.length ? `<div class="card"><h2>Raccourcis</h2><div class="tiles">${tiles.map(([h, l, sub]) => `<a class="tile" href="${h}"><span class="qa-i"><svg class="ic" viewBox="0 0 24 24">${ICON_PATHS[h] || ''}</svg></span><span><strong>${l}</strong><small>${sub}</small></span></a>`).join('')}</div></div>` : ''}
    <div class="card" id="hnews"><h2>Actualités RH</h2><p class="small muted">Chargement…</p></div></aside></div>`;
  newsWidget($('#hnews'), 3);
  bindJustify(v);
  $('#notif')?.addEventListener('click', async () => { await Notification.requestPermission(); viewPunch(v); });
  $('#later')?.addEventListener('click', () => askForm('EXTEND'));
  function askForm(kind, after = false) {
    $('#pask').innerHTML = `<form id="askf" class="card-inner"><h2>${kind === 'EXTEND' ? 'Finir plus tard' : after ? 'Reprendre après ma journée' : 'Badger avant mon planning'}</h2>
      ${kind === 'EXTEND' ? `<label>Je souhaite finir à<input type="time" name="until_time" required value="${esc(s.shifts_today.at(-1)?.end_time || '17:00')}"></label>` : ''}
      <label>Raison (rapide)<input name="reason" required minlength="3" maxlength="300" placeholder="${kind === 'EXTEND' || after ? 'Fin de jury, rendez-vous client…' : 'Préparer la salle, ouverture du site…'}"></label>
      <div class="row"><button type="submit">Envoyer ma demande</button><button type="button" class="ghost" id="askno">Annuler</button></div></form>`;
    $('#askno').addEventListener('click', () => { $('#pask').innerHTML = ''; });
    onSubmit($('#askf'), async (d) => { await api('POST', '/api/time-requests', { kind, ...d }); toast('Demande envoyée à votre responsable'); viewPunch(v); });
  }
  $('#pbtn').addEventListener('click', async () => {
    const btn = $('#pbtn'); btn.disabled = true; $('#pmsg').textContent = 'Localisation en cours…';
    try {
      const r = await doPunch(s);
      toast(`${r.punch.type === 'in' ? 'Arrivée enregistrée' : 'Départ enregistré'} à ${time(r.punch.ts)}${r.site_name ? ` — ${r.site_name}` : ''}${r.in_zone ? '' : ' (hors zone : votre responsable sera informé)'}${r.other_site ? ' (site autre que le vôtre : votre responsable vérifiera)' : ''}`);
      if (r.punch.type === 'out') hideRestAlarm();
      if (r.late?.warning) alert(r.late.warning);
      await viewPunch(v);
      if (r.late || r.overrun) $('.justify input')?.focus();
    } catch (err) {
      btn.disabled = false; $('#pmsg').textContent = '';
      if (err.code === 'NEEDS_APPROVAL') { toast(err.message); askForm('EARLY_START', err.reason === 'AFTER_SHIFT'); } else toast(err.message);
    }
  });
}

function justifyRow(r) {
  const what = r.kind === 'LATE' ? `Retard de ${hhmm(r.minutes)}` : r.kind === 'OVERRUN' ? `Départ ${hhmm(r.minutes)} après l'heure prévue` : esc(r.label || r.kind);
  return `<form class="justify alert medium" data-j="${r.id}"><div><strong>${what}</strong> — ${fr(r.date)}</div>
    <div class="row"><input name="reason" required minlength="3" maxlength="300" placeholder="Justification (bouchons, rendez-vous médical, demande du client…)"><button type="submit">Justifier</button></div></form>`;
}
function bindJustify(v) {
  v.querySelectorAll('form[data-j]').forEach((f) => onSubmit(f, async (d) => {
    const r = await api('POST', `/api/time-requests/${f.dataset.j}/justify`, d);
    toast(r.status === 'approved' ? 'Justification enregistrée' : 'Justification envoyée à votre responsable'); router();
  }));
}

// ---------------- Rappel « allez vous reposer » ----------------
// Vérifie toutes les minutes, tant que l'appli est ouverte, si le salarié badgé a dépassé l'heure de fin
// prévue (ou ses heures de la semaine) alors que le règlement n'autorise pas les heures sup sans accord.
let REST_TIMER = null;
function startRestWatcher() {
  if (REST_TIMER || !ME?.employee) return;
  const check = async () => {
    if (!ME?.employee) { clearInterval(REST_TIMER); REST_TIMER = null; return; }
    let s; try { s = await api('GET', '/api/punch/status'); } catch { return; }
    if (s.next !== 'out' || s.overtime_allowed) return hideRestAlarm();
    const now = Date.now();
    const week = s.week_worked_minutes_now;
    let reason = null;
    if (s.punch_mode === 'validation' && s.must_leave_at && now > Date.parse(s.must_leave_at)) reason = `day-${s.must_leave_at}`;
    else if (week >= s.contract_minutes) reason = `week-${today()}`;
    if (!reason) return;
    let snooze = 0; try { snooze = Number(sessionStorage.getItem('zotrh-rest-' + reason) || 0); } catch { /* stockage indisponible */ }
    if (now < snooze) return;
    showRestAlarm(reason, s, reason.startsWith('week') ? `Vous avez atteint vos ${hhmm(s.contract_minutes)} de la semaine.` : `Votre journée devait se terminer à ${time(s.must_leave_at)}.`);
  };
  check();
  REST_TIMER = setInterval(check, 60000);
}

function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      const t = ctx.currentTime + i * 0.35;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.25, t + 0.04); g.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
      o.start(t); o.stop(t + 1);
    });
  } catch { /* son indisponible */ }
}

function showRestAlarm(reason, s, why) {
  if ($('#rest')) return;
  chime();
  if ('vibrate' in navigator) navigator.vibrate([300, 150, 300]);
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification("C'est l'heure de rentrer", { body: `${why} Badgez votre départ et allez vous reposer !`, icon: '/logo.svg', tag: 'zotrh-rest' }); } catch { /* notification refusée */ }
  }
  document.body.insertAdjacentHTML('beforeend', `<div class="overlay" id="rest"><div class="card dialog rest-dialog" role="alertdialog" aria-labelledby="rest-t">
    <div class="moon" aria-hidden="true">${ICO.moon}</div>
    <h2 id="rest-t">C'est l'heure de rentrer !</h2>
    <p>${esc(why)} Votre temps personnel compte : badgez votre départ et allez vous reposer.</p>
    <div class="row" style="justify-content:center"><button id="rest-out">Badger mon départ</button>
      <button class="ghost" id="rest-ask">Demander à finir plus tard</button></div>
    <p class="small muted"><a href="#" id="rest-snooze">Me le rappeler dans 15 minutes</a></p></div></div>`);
  const snooze = (min) => { try { sessionStorage.setItem('zotrh-rest-' + reason, String(Date.now() + min * 60000)); } catch { /* ignoré */ } hideRestAlarm(); };
  $('#rest-snooze').addEventListener('click', (e) => { e.preventDefault(); snooze(15); });
  $('#rest-ask').addEventListener('click', () => { snooze(15); location.hash = '#/badger'; setTimeout(() => $('#later')?.click(), 400); });
  $('#rest-out').addEventListener('click', async () => {
    try { const r = await doPunch(s); toast(`Départ enregistré à ${time(r.punch.ts)}. Bonne soirée !`); hideRestAlarm(); router(); } catch (e) { toast(e.message); }
  });
}
function hideRestAlarm() { $('#rest')?.remove(); }

function locate(required) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return required ? reject(new Error("Ce navigateur ne permet pas la localisation")) : resolve(null);
    navigator.geolocation.getCurrentPosition(resolve,
      (e) => (required ? reject(new Error(e.code === 1 ? 'Localisation refusée : autorisez-la pour badger.' : 'Position indisponible, réessayez.')) : resolve(null)),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}

// ---------------- Planning ----------------
let PLAN_WEEK = null;
const DAYS = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'];
const hhmm = (min) => `${Math.floor(min / 60)} h${min % 60 ? String(min % 60).padStart(2, '0') : ''}`;
const addDaysStr = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const LEVEL = { error: 'high', warning: 'medium', info: 'info' };

let PLAN_SITE = '', PLAN_Q = '';
const SITE_COLORS = ['#1f6f8b', '#8a5a2b', '#2e7d4f', '#7a3e8a', '#b5523b', '#3f5aa8', '#6b7d1f', '#a83f6b'];
const weekNumber = (d) => { const t = new Date(d + 'T12:00:00Z'); const day = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - day + 3); const first = new Date(Date.UTC(t.getUTCFullYear(), 0, 4)); return 1 + Math.round(((t - first) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7); };
const longDate = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

let PLAN_MODE = (() => { try { return localStorage.getItem('zotrh-plan-mode') || 'semaine'; } catch { return 'semaine'; } })();
let CAL_MONTH = null;
const modeToggle = () => `<div class="seg" role="group" aria-label="Affichage"><button type="button" class="${PLAN_MODE === 'semaine' ? '' : 'ghost'} small" data-pmode="semaine">Semaine</button><button type="button" class="${PLAN_MODE === 'mois' ? '' : 'ghost'} small" data-pmode="mois">Mois</button></div>`;
const bindMode = (v) => v.querySelectorAll('[data-pmode]').forEach((b) => b.addEventListener('click', () => {
  PLAN_MODE = b.dataset.pmode; try { localStorage.setItem('zotrh-plan-mode', PLAN_MODE); } catch { /* */ }
  if (PLAN_MODE === 'mois') CAL_MONTH = (PLAN_WEEK ? (R_weekStart(today()) === PLAN_WEEK ? today() : addDaysStr(PLAN_WEEK, 3)) : today()).slice(0, 7); else if (CAL_MONTH) PLAN_WEEK = `${CAL_MONTH}-01`;
  viewPlanning(v);
}));
const frLong = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const absText = (a) => {
  const n = `${a.first_name} ${a.last_name}`, s0 = a.start_date, e0 = a.end_date;
  if (s0 === e0) return `${n} absent(e) le ${frLong(s0)}`;
  const d = (x, o) => new Date(x + 'T12:00:00Z').toLocaleDateString('fr-FR', o);
  const from = s0.slice(0, 7) === e0.slice(0, 7) ? d(s0, { day: 'numeric' }) : s0.slice(0, 4) === e0.slice(0, 4) ? d(s0, { day: 'numeric', month: 'long' }) : frLong(s0);
  return `${n} absent(e) du ${from} au ${frLong(e0)}`;
};

/** Agenda du mois, façon agenda en ligne : absences en bandeaux sur plusieurs jours, fériés, événements, mes créneaux. */
async function viewMonth(v, mgr) {
  if (!CAL_MONTH) CAL_MONTH = today().slice(0, 7);
  const first = `${CAL_MONTH}-01`, gridStart = R_weekStart(first);
  const [y, m] = CAL_MONTH.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const gridEnd = addDaysStr(R_weekStart(last), 6);
  const cal = await api('GET', `/api/team-calendar?from=${gridStart}&to=${gridEnd}`);
  const hol = new Map(cal.holidays.map((h) => [h.date, h.name]));
  const leaveName = (a) => (a.type ? ({ CP: 'congés payés', RECUP: 'récupération', MALADIE: 'arrêt', SANS_SOLDE: 'sans solde', AUTRE: 'absence' }[a.type] || 'absence') : 'absent(e)');
  const weeks = [];
  for (let w = gridStart; w <= gridEnd; w = addDaysStr(w, 7)) weeks.push(w);
  const MAXL = 4;
  const weekHtml = (w) => {
    const wEnd = addDaysStr(w, 6), col = (d) => Math.round((Date.parse(d) - Date.parse(w)) / 86400000) + 1;
    const items = [
      ...cal.absences.filter((a) => a.end_date >= w && a.start_date <= wEnd).map((a) => {
        const s0 = a.start_date < w ? w : a.start_date, e0 = a.end_date > wEnd ? wEnd : a.end_date;
        const self = a.employee_id === ME.employee?.id;
        return { c: col(s0), span: col(e0) - col(s0) + 1, cls: `ev-abs ${a.status === 'pending' ? 'pending' : ''} ${self ? 'self' : ''}`,
          html: `${a.start_date < w ? '‹ ' : ''}<strong>${pn(a)}</strong> · ${a.status === 'pending' ? 'demande en attente' : esc(leaveName(a))}${a.end_date > wEnd ? ' ›' : ''}`, title: absText(a) };
      }),
      ...cal.events.filter((e) => e.event_at.slice(0, 10) >= w && e.event_at.slice(0, 10) <= wEnd).map((e) => ({ c: col(e.event_at.slice(0, 10)), span: 1, cls: `ev-post ${e.rsvp === 'yes' ? 'going' : ''}`, href: '#/annonces',
        html: `${e.rsvp === 'yes' ? '✓ ' : ''}${e.event_at.slice(11, 16)} ${esc(e.title)}`, title: `${e.title}${e.location ? ` — ${e.location}` : ''}${e.rsvp === 'yes' ? ' (vous participez)' : ''}` })),
      ...(!mgr ? cal.shifts.filter((x) => x.date >= w && x.date <= wEnd).map((x) => ({ c: col(x.date), span: 1, cls: `ev-shift ${x.published ? '' : 'pending'}`, html: `${x.start_time}–${x.end_time}${x.label ? ` ${esc(x.label)}` : ''}`, title: x.label || 'Créneau de travail' })) : []),
    ].sort((a, b) => a.c - b.c || b.span - a.span);
    const lanes = [], hidden = {};
    for (const it of items) {
      let l = 0; while (lanes[l] && lanes[l].some((o) => it.c < o.c + o.span && o.c < it.c + it.span)) l++;
      if (l >= MAXL) { for (let k = it.c; k < it.c + it.span; k++) hidden[k] = (hidden[k] || 0) + 1; continue; }
      (lanes[l] = lanes[l] || []).push(it); it.lane = l;
    }
    const days = [0, 1, 2, 3, 4, 5, 6].map((k) => addDaysStr(w, k));
    return `<div class="mweek">${days.map((d, k) => `<div class="mday ${d.slice(0, 7) !== CAL_MONTH ? 'out' : ''} ${d === today() ? 'today' : ''} ${hol.has(d) ? 'hol' : ''} ${k > 4 ? 'we' : ''}" style="grid-column:${k + 1};grid-row:1 / span ${MAXL + 2}" data-day="${d}">
        <span class="mnum">${Number(d.slice(8))}</span>${hol.has(d) ? `<small class="mhol">${esc(hol.get(d))}</small>` : ''}${hidden[k + 1] ? `<small class="mmore" style="grid-row:${MAXL + 2}">+${hidden[k + 1]} autre(s)</small>` : ''}</div>`).join('')}
      ${items.filter((it) => it.lane !== undefined).map((it) => `<${it.href ? `a href="${it.href}"` : 'div'} class="ev ${it.cls}" style="grid-column:${it.c} / span ${it.span};grid-row:${it.lane + 2}" title="${esc(it.title)}">${it.html}</${it.href ? 'a' : 'div'}>`).join('')}</div>`;
  };
  const monthAbs = cal.absences.filter((a) => a.end_date >= first && a.start_date <= last && a.status === 'approved');
  const title = new Date(first + 'T12:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  v.innerHTML = `<h1>${mgr ? "Planning d'équipe" : 'Mon planning'}</h1>
    <div class="card plan-bar"><div class="plan-nav"><button class="ghost" id="mprev" aria-label="Mois précédent">‹</button>
      <div class="plan-week"><strong style="text-transform:capitalize">${esc(title)}</strong><small>agenda de l'équipe</small></div>
      <button class="ghost" id="mnext" aria-label="Mois suivant">›</button>${CAL_MONTH !== today().slice(0, 7) ? '<button class="ghost small" id="mnow">Aujourd\'hui</button>' : ''}</div>${modeToggle()}</div>
    <div class="card cal-card"><div class="mhead">${DAYS.map((d) => `<span>${d}</span>`).join('')}</div>${weeks.map(weekHtml).join('')}
      <div class="plan-legend"><span><i class="lg-abs"></i>Absence${mgr ? '' : ' (sans motif pour les collègues)'}</span><span><i class="lg-abs pend"></i>Demande en attente</span><span><i class="lg-post"></i>Événement (cliquer pour répondre)</span>${mgr ? '' : '<span><i class="lg-shift"></i>Mes créneaux</span>'}<span><i class="lg-hol"></i>Jour férié</span></div></div>
    <div class="card"><h2>Absences du mois</h2>${monthAbs.map((a) => `<div class="absent mabs">${avatar(`${a.first_name} ${a.last_name}`, null, a.employee_id)}<span>${esc(absText(a))}${a.type && mgr ? ` <span class="pill">${esc(leaveName(a))}</span>` : ''}</span></div>`).join('') || '<p class="muted">Personne n\'est absent ce mois-ci.</p>'}
      <p class="small muted">Chacun voit qui est absent pour savoir qui contacter. Le motif n'est visible que des responsables (et de la personne elle-même).</p></div>`;
  const go = (mo) => { CAL_MONTH = mo; viewPlanning(v); };
  const shift = (n) => { const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  $('#mprev').addEventListener('click', () => go(shift(-1)));
  $('#mnext').addEventListener('click', () => go(shift(1)));
  $('#mnow')?.addEventListener('click', () => go(today().slice(0, 7)));
  bindMode(v);
  v.querySelectorAll('.mday').forEach((c) => c.addEventListener('dblclick', () => { PLAN_MODE = 'semaine'; PLAN_WEEK = c.dataset.day; viewPlanning(v); }));
}

async function viewPlanning(v) {
  const mgr = (NAV_ROLE || ME.user.role) !== 'employee'; // en vue « Mon espace salarié » : planning personnel
  if (PLAN_MODE === 'mois') return viewMonth(v, mgr);
  const [data, sites] = await Promise.all([api('GET', `/api/shifts?week=${PLAN_WEEK || today()}`), mgr ? api('GET', '/api/sites') : []]);
  PLAN_WEEK = data.week;
  const end = addDaysStr(data.week, 6);
  const color = (siteId) => { const k = sites.findIndex((x) => x.id === siteId); return k < 0 ? '#6a5f58' : SITE_COLORS[k % SITE_COLORS.length]; };
  const nav = `<div class="plan-nav"><button class="ghost" id="prev" aria-label="Semaine précédente">‹</button>
      <div class="plan-week"><strong>Semaine ${weekNumber(data.week)}</strong><small>${longDate(data.week)} – ${longDate(end)} ${end.slice(0, 4)}</small></div>
      <button class="ghost" id="next" aria-label="Semaine suivante">›</button>${data.week !== R_weekStart(today()) ? '<button class="ghost small" id="now">Aujourd\'hui</button>' : ''}</div>`;
  const leaveLabel = (l) => (l.status === 'approved' ? (mgr ? ({ CP: 'Congés payés', RECUP: 'Récupération', MALADIE: 'Arrêt', SANS_SOLDE: 'Sans solde' }[l.type] || 'Absent') : 'Absent') : 'Absence demandée');

  if (!mgr) {
    const r = data.rows[0] || { shifts: [], leaves: [], actual_hours_by_day: {}, planned_minutes: 0 };
    const cal = await api('GET', `/api/team-calendar?from=${data.week}&to=${end}`).catch(() => ({ absences: [], events: [] }));
    const others = cal.absences.filter((a) => a.employee_id !== ME.employee?.id && a.status === 'approved');
    const inform = (ME.employee?.proposal_mode_override || ME.company.proposal_mode) === 'inform';
    const badged = Object.values(r.actual_hours_by_day).reduce((a, x) => a + x, 0);
    v.innerHTML = `<h1>Mon planning</h1>
      <div class="card plan-bar">${nav}${modeToggle()}<div class="plan-sum"><span><small class="muted">Prévu</small><strong>${hhmm(r.planned_minutes)}</strong></span>${badged ? `<span><small class="muted">Badgé</small><strong>${num(Math.round(badged * 100) / 100)} h</strong></span>` : ''}</div></div>
      ${others.length || cal.events.length ? `<div class="card week-team">${others.length ? `<div><strong>Absents cette semaine</strong>${others.map((a) => `<span class="wt-item">${avatar(`${a.first_name} ${a.last_name}`, null, a.employee_id)}${esc(absText(a))}</span>`).join('')}</div>` : ''}
        ${cal.events.length ? `<div><strong>Événements</strong>${cal.events.map((e) => `<a class="wt-item" href="#/annonces">${ICO.cal} ${new Date(e.event_at).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric' })} ${e.event_at.slice(11, 16)} · ${esc(e.title)}${e.rsvp === 'yes' ? ' ✓' : ''}</a>`).join('')}</div>` : ''}</div>` : ''}
      <div class="week-cards">${data.days.map((d, k) => {
        const shifts = r.shifts.filter((x) => x.date === d.date);
        const leave = r.leaves.find((l) => d.date >= l.start_date && d.date <= l.end_date);
        const actual = r.actual_hours_by_day[d.date];
        return `<div class="day-card ${d.date === today() ? 'today' : ''} ${d.holiday ? 'hol' : ''}"><div class="dc-head"><span>${DAYS[k]}</span><strong>${Number(d.date.slice(8))}</strong></div>
          ${d.holiday ? `<div class="dc-tag">Férié · ${esc(d.holiday)}</div>` : ''}${leave ? `<div class="dc-leave ${leave.status === 'approved' ? '' : 'pending'}">${leaveLabel(leave)}</div>` : ''}
          ${shifts.map((x) => `<div class="pshift ${x.published ? '' : 'draft'}"><strong>${x.start_time} – ${x.end_time}</strong>${x.break_minutes ? `<small>pause ${x.break_minutes} min</small>` : ''}${x.label ? `<small>${esc(x.label)}</small>` : ''}${x.site_name ? `<small>${esc(x.site_name)}</small>` : ''}
            ${x.address ? `<small>${ICO.pin} ${esc(x.address)}</small>${goLinks(x)}` : ''}${x.published ? '' : `<small class="warn-t">proposé, en attente</small><button type="button" class="linkbtn" data-unprop="${x.id}">Retirer</button>`}
            <button type="button" class="linkbtn" data-priv="${x.id}" data-v="${x.private ? 0 : 1}" title="Un créneau privé apparaît « Occupé » pour vos collègues">${x.private ? `${ICO.lock} privé` : 'rendre privé'}</button></div>`).join('')
            || (leave || d.holiday ? '' : '<div class="dc-rest">Repos</div>')}
          ${actual ? `<small class="real">badgé ${num(actual)} h</small>` : ''}</div>`;
      }).join('')}</div>
      <div class="card" id="mytpl"></div>
      <div class="card"><details><summary><strong>Ajouter un créneau</strong> <small class="muted">rendez-vous, salon, événement en soirée…</small></summary>
        <p class="muted small">${inform ? 'Le créneau est ajouté directement à votre planning et votre responsable en est informé. Il compte comme temps de travail et vous pourrez badger sur place.' : 'Votre responsable reçoit votre demande ; une fois acceptée, le créneau compte comme temps de travail et vous pourrez badger sur place.'}</p>
        <form id="propf"><div class="grid"><label>Objet<input name="label" required minlength="3" maxlength="80" placeholder="Soirée MEDEF, salon de l'apprentissage…"></label>
          <label>Date<input type="date" name="date" required min="${today()}" value="${today()}"></label><label>Début<input type="time" name="start_time" required value="17:00"></label>
          <label>Fin<input type="time" name="end_time" required value="22:00"></label><label>Pause (minutes)<input type="number" name="break_minutes" min="0" max="240" step="5" value="0"></label></div>
          ${placeFields({})}<button type="submit">${inform ? 'Ajouter et informer mon responsable' : 'Envoyer ma demande'}</button></form></details></div>
      <div class="card plan-share"><details><summary><strong>Partage de mon planning</strong> <small class="muted">qui peut voir mes créneaux</small></summary><div id="shared"></div></details></div>
      <div class="card"><details><summary><strong>Mon planning dans mon agenda</strong> <small class="muted">Google, Outlook, iPhone</small></summary><div id="agenda"></div></details></div>`;
    sharedPlannings($('#shared'), data.week);
    agendaCard($('#agenda'));
    myWeekTemplate($('#mytpl'), v);
    const go = (w) => { PLAN_WEEK = w; viewPlanning(v); };
    $('#prev').addEventListener('click', () => go(addDaysStr(data.week, -7)));
    $('#next').addEventListener('click', () => go(addDaysStr(data.week, 7)));
    $('#now')?.addEventListener('click', () => go(today()));
    bindMode(v);
    bindPlace($('#propf'));
    onSubmit($('#propf'), async (d) => { const r = await api('POST', '/api/shifts/propose', placeData(d)); toast(r.informed ? 'Créneau ajouté : votre responsable est informé' : 'Demande envoyée à votre responsable'); viewPlanning(v); });
    v.querySelectorAll('[data-unprop]').forEach((b) => b.addEventListener('click', async () => { try { await api('DELETE', `/api/shifts/${b.dataset.unprop}`); viewPlanning(v); } catch (e) { toast(e.message); } }));
    v.querySelectorAll('[data-priv]').forEach((b) => b.addEventListener('click', async () => { try { await api('PUT', `/api/shifts/${b.dataset.priv}/private`, { private: b.dataset.v === '1' }); viewPlanning(v); } catch (e) { toast(e.message); } }));
    return;
  }

  const violations = data.rows.flatMap((r) => r.violations.map((x) => ({ ...x, who: `${r.employee.first_name} ${r.employee.last_name}` })));
  const nbErr = violations.filter((x) => x.level === 'error').length;
  // Filtres : site (rattachement principal ou créneau sur ce site cette semaine), nom tapé (sans accents, plusieurs mots)
  const nrmTxt = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const onSite = (r, id) => String(r.employee.site_id) === id || r.shifts.some((x) => String(x.site_id) === id);
  const words = nrmTxt(PLAN_Q).split(/\s+/).filter(Boolean);
  const rows = data.rows.filter((r) => (!PLAN_SITE || onSite(r, PLAN_SITE)) && words.every((w) => nrmTxt(`${r.employee.first_name} ${r.employee.last_name} ${r.employee.job_title || ''}`).includes(w)));
  // Sans filtre de site (et plusieurs sites) : salariés regroupés par site de rattachement
  const grouped = !PLAN_SITE && sites.length > 1;
  const siteName = (id) => sites.find((x) => x.id === id)?.name || 'Sans site';
  if (grouped) rows.sort((a, b) => siteName(a.employee.site_id).localeCompare(siteName(b.employee.site_id), 'fr') || 0);
  v.innerHTML = `<h1>Planning d'équipe</h1>
    <div class="card plan-bar">${nav}
      <div class="plan-tools">${modeToggle()}${sites.length ? `<select id="psite" aria-label="Site"><option value="">Tous les sites</option>${sites.map((x) => `<option value="${x.id}" ${String(x.id) === PLAN_SITE ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}
        <input id="pq" type="search" list="pqlist" placeholder="Tapez un nom…" value="${esc(PLAN_Q)}" aria-label="Rechercher un salarié" autocomplete="off">
        <datalist id="pqlist">${data.rows.map((r) => `<option value="${esc(`${r.employee.first_name} ${r.employee.last_name}`)}">`).join('')}</datalist>
        <button class="ghost small" id="copy" title="Copier les créneaux de la semaine précédente">Copier sem. préc.</button>
        <button class="ghost small" id="ptypebtn">Semaines types</button>
        <button id="pub" class="small" ${data.unpublished ? '' : 'disabled'}>${data.unpublished ? `Publier (${data.unpublished})` : 'Tout est publié'}</button></div></div>
    ${violations.length ? `<details class="card plan-check ${nbErr ? 'err' : ''}"><summary>Code du travail : <strong>${nbErr} blocage(s)</strong>, ${violations.length - nbErr} point(s) d'attention <small class="muted">(détails)</small></summary>
      ${violations.map((x) => `<div class="alert ${LEVEL[x.level]}">${esc(x.message)}<small>${esc(x.who)}</small></div>`).join('')}</details>` : ''}
    <div id="tplreq"></div><div id="shf"></div><div id="ptypes" hidden></div>
    <div class="card plan-card"><div class="plan-grid" style="--cols:7">
      <div class="pg-h pg-who">Salarié <small class="muted">prévu / contrat</small></div>
      ${data.days.map((d, k) => `<div class="pg-h ${d.date === today() ? 'today' : ''} ${d.holiday ? 'hol' : ''} ${k > 4 ? 'we' : ''}" title="${esc(d.holiday || '')}"><span>${DAYS[k]}</span><strong>${Number(d.date.slice(8))}</strong>${d.holiday ? '<small>férié</small>' : ''}</div>`).join('')}
      ${rows.map((r, idx) => {
        const head = grouped && (idx === 0 || rows[idx - 1].employee.site_id !== r.employee.site_id)
          ? `<div class="pg-group" style="--sc:${color(r.employee.site_id)}"><i></i>${esc(siteName(r.employee.site_id))} <small class="muted">${rows.filter((x) => x.employee.site_id === r.employee.site_id).length} salarié(s)</small></div>` : '';
        const e = r.employee, contract = Math.round(e.weekly_hours * 60), pct = contract ? Math.min(130, Math.round(r.planned_minutes / contract * 100)) : 0;
        return `${head}<div class="pg-who"><div class="who-line">${avatar(`${e.first_name} ${e.last_name}`, null, e.id)}<span><strong>${pn(e)}</strong>${e.planning_type === 'fixe' ? ' <span class="tag-fixe" title="Planning fixe : semaine type reportée">fixe</span>' : ''}<small>${esc(e.job_title || '')}</small></span></div>
            <div class="hours ${r.planned_minutes > contract ? 'over' : r.planned_minutes < contract ? 'under' : ''}"><span style="width:${Math.min(100, pct)}%"></span></div><small class="${r.planned_minutes > contract ? 'warn-t' : 'muted'}">${hhmm(r.planned_minutes)} / ${hhmm(contract)}</small></div>
          ${data.days.map((d, k) => {
            const shifts = r.shifts.filter((x) => x.date === d.date);
            const leave = r.leaves.find((l) => d.date >= l.start_date && d.date <= l.end_date);
            const actual = r.actual_hours_by_day[d.date];
            return `<div class="pg-c ${d.date === today() ? 'today' : ''} ${d.holiday ? 'hol' : ''} ${k > 4 ? 'we' : ''}" data-emp="${e.id}" data-date="${d.date}">
              ${leave ? `<div class="pg-leave ${leave.status === 'approved' ? '' : 'pending'}">${leaveLabel(leave)}</div>` : ''}
              ${shifts.map((x) => `<button type="button" class="pg-shift ${x.published ? '' : 'draft'}" style="--sc:${color(x.site_id || e.site_id)}" data-sid="${x.id}" title="${esc([x.site_name, x.label, x.address].filter(Boolean).join(' · '))}">
                <strong>${x.start_time}–${x.end_time}</strong>${x.label ? `<small>${esc(x.label)}</small>` : x.site_name && sites.length > 1 ? `<small>${esc(x.site_name)}</small>` : ''}${x.address ? `<small>${ICO.pin} hors site</small>` : ''}${x.published ? '' : `<small class="warn-t">${x.proposed_by ? 'proposé' : 'brouillon'}</small>`}</button>`).join('')}
              ${actual ? `<small class="real">badgé ${num(actual)} h</small>` : ''}<span class="pg-add" aria-hidden="true">+</span></div>`;
          }).join('')}`;
      }).join('') || '<div class="pg-empty muted">Aucun salarié pour ce filtre.</div>'}
    </div>
    <div class="plan-legend">${sites.map((x) => `<span><i style="background:${color(x.id)}"></i>${esc(x.name)}</span>`).join('')}<span><i class="lg-draft"></i>Brouillon (pas encore visible des salariés)</span><span><i class="lg-leave"></i>Absence</span><span><span class="tag-fixe">fixe</span> semaine type reportée</span></div>
    <p class="notice">Cliquez sur une case vide pour ajouter un créneau, sur un créneau pour le modifier. Toute modification d'un créneau publié le repasse en brouillon : pensez à publier.</p></div>`;
  const go = (w) => { PLAN_WEEK = w; viewPlanning(v); };
  $('#prev').addEventListener('click', () => go(addDaysStr(data.week, -7)));
  $('#next').addEventListener('click', () => go(addDaysStr(data.week, 7)));
  $('#now')?.addEventListener('click', () => go(today()));
  bindMode(v);
  $('#psite')?.addEventListener('change', (ev) => { PLAN_SITE = ev.target.value; viewPlanning(v); });
  let t; $('#pq').addEventListener('input', (ev) => { clearTimeout(t); t = setTimeout(() => { PLAN_Q = ev.target.value.trim(); viewPlanning(v).then(() => { const q2 = $('#pq'); q2.focus(); q2.setSelectionRange(q2.value.length, q2.value.length); }); }, 300); });
  tplRequests($('#tplreq'), v);
  $('#ptypebtn').addEventListener('click', () => { const b = $('#ptypes'); b.hidden = !b.hidden; if (!b.hidden) { planningTypes(b, v); b.scrollIntoView({ behavior: 'smooth' }); } });
  $('#pub').addEventListener('click', async () => { const r2 = await api('POST', '/api/shifts/publish', { week: data.week }); toast(`${r2.published} créneau(x) publié(s) : les salariés les voient maintenant`); viewPlanning(v); });
  $('#copy').addEventListener('click', async () => {
    if (!confirm('Copier tous les créneaux de la semaine précédente sur cette semaine ? (ils seront en brouillon)')) return;
    const r2 = await api('POST', '/api/shifts/copy-week', { from: addDaysStr(data.week, -7), to: data.week });
    toast(`${r2.copied} créneau(x) copié(s), en brouillon`); viewPlanning(v);
  });
  const all = data.rows.flatMap((r) => r.shifts);
  v.querySelectorAll('[data-sid]').forEach((b) => b.addEventListener('click', (ev) => { ev.stopPropagation(); shiftForm(v, data, sites, all.find((x) => x.id === Number(b.dataset.sid))); }));
  v.querySelectorAll('.pg-c').forEach((c) => c.addEventListener('click', () => {
    const emp = data.rows.find((r) => r.employee.id === Number(c.dataset.emp)).employee;
    shiftForm(v, data, sites, { employee_id: emp.id, date: c.dataset.date, start_time: '08:00', end_time: '16:00', break_minutes: 60, site_id: emp.site_id });
  }));
}

// ---------------- Lieu d'un créneau hors site ----------------
function placeFields(s) {
  return `<fieldset class="place-f"><legend>Lieu hors site (facultatif) — pour badger sur place et lancer le guidage</legend>
    <div class="row"><input name="address" maxlength="200" placeholder="Adresse ou lieu : Domaine des Palmiers, Sainte-Marie…" value="${esc(s.address || '')}" style="flex:1;min-width:200px" data-allow-empty="1">
      <button type="button" class="ghost" data-geo>Rechercher</button><button type="button" class="ghost" data-here>Ma position</button></div>
    <div class="geo-res"></div>
    <input type="hidden" name="lat" value="${s.lat ?? ''}" data-allow-empty="1"><input type="hidden" name="lng" value="${s.lng ?? ''}" data-allow-empty="1">
    <p class="small muted geo-cur">${s.lat != null ? `Position enregistrée (${Number(s.lat).toFixed(5)}, ${Number(s.lng).toFixed(5)}) ${goLinks(s)}` : 'Aucune position : le badgeage se fera sur un site de l\'entreprise.'}</p>
    <p class="small muted">Astuce : vous pouvez aussi coller des coordonnées copiées depuis Google Maps (ex. -20.9012, 55.5487) puis « Rechercher ».</p></fieldset>`;
}
function bindPlace(form) {
  if (!form) return;
  const set = (lat, lng, label) => {
    form.elements.lat.value = lat; form.elements.lng.value = lng;
    if (label) form.elements.address.value = label;
    form.querySelector('.geo-cur').innerHTML = `Position retenue (${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}) ${goLinks({ lat, lng })}`;
    form.querySelector('.geo-res').innerHTML = '';
  };
  form.querySelector('[data-geo]').addEventListener('click', async () => {
    const text = form.elements.address.value.trim();
    const m = /^\s*(-?\d{1,2}\.\d+)\s*[,; ]\s*(-?\d{1,3}\.\d+)\s*$/.exec(text);
    if (m) return set(Number(m[1]), Number(m[2]));
    try {
      const list = await api('GET', `/api/geocode?q=${encodeURIComponent(text)}`);
      form.querySelector('.geo-res').innerHTML = list.map((x, i) => `<button type="button" class="ghost small" data-pick="${i}">${esc(x.label)}</button>`).join(' ') || '<span class="small muted">Aucun résultat : essayez avec la commune, ou « Ma position ».</span>';
      form.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => { const x = list[Number(b.dataset.pick)]; set(x.lat, x.lng, x.label); }));
    } catch (e) { toast(e.message); }
  });
  form.querySelector('[data-here]').addEventListener('click', async () => {
    try { const p = await locate(true); set(p.coords.latitude, p.coords.longitude); } catch (e) { toast(e.message); }
  });
}
function placeData(d) {
  const out = { ...d };
  out.lat = d.lat === '' || d.lat == null ? null : Number(d.lat);
  out.lng = d.lng === '' || d.lng == null ? null : Number(d.lng);
  if (out.lat == null) { out.lat = null; out.lng = null; }
  if (!d.address) out.address = null;
  return out;
}

// ---------------- Agenda : abonnement et partage ----------------
async function agendaCard(box) {
  const f = await api('GET', '/api/calendar');
  box.innerHTML = `<div class="card"><h2>Mon planning dans mon agenda (Google, Outlook, iPhone)</h2>
    <p class="muted small">ZotRH vous donne un lien personnel et secret : ajoutez-le une fois dans votre agenda, vos créneaux, congés et réunions s'y mettent à jour tout seuls (Google Agenda actualise toutes les quelques heures).</p>
    <form id="calf" class="grid">
      <label>Niveau de détail<select name="detail"><option value="full" ${f.detail !== 'busy' ? 'selected' : ''}>Tout : objet, lieu, pause</option><option value="busy" ${f.detail === 'busy' ? 'selected' : ''}>Seulement « Occupé » (sans détail)</option></select></label>
      <label class="small" style="align-self:end"><input type="checkbox" name="include_events" ${f.active ? (f.include_events ? 'checked' : '') : 'checked'} style="width:auto"> Réunions et événements de l'équipe</label>
      <label class="small" style="align-self:end"><input type="checkbox" name="include_team" ${f.include_team ? 'checked' : ''} style="width:auto"> Absences de mes collègues (sans le motif)</label>
      <div><button type="submit">${f.active ? 'Enregistrer les options' : 'Créer mon lien d\'agenda'}</button></div></form>
    ${f.active ? `<div class="calurl"><input readonly value="${esc(f.url)}" id="calurl"><button type="button" class="ghost" id="calcopy">Copier</button></div>
      <div class="row"><a href="${esc(f.google)}" target="_blank" rel="noopener"><button type="button">Ajouter à Google Agenda</button></a>
        <a href="${esc(f.webcal)}"><button type="button" class="ghost">Ouvrir dans Outlook / iPhone</button></a>
        <button type="button" class="ghost" id="calrot">Nouveau lien</button><button type="button" class="ghost danger" id="calrev">Désactiver</button></div>
      <p class="small muted">Lien créé le ${fr(f.created_at)}${f.last_fetch_at ? `, dernière lecture par votre agenda le ${dateTime(f.last_fetch_at + 'Z')}` : ', pas encore lu par un agenda'}. Ne le partagez pas : quiconque a ce lien voit votre planning. « Nouveau lien » rend l'ancien inutilisable.</p>` : ''}</div>`;
  onSubmit($('#calf'), async (d) => { await api('POST', '/api/calendar', d); toast('Agenda mis à jour'); agendaCard(box); });
  $('#calcopy')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#calurl').value); toast('Lien copié'); } catch { $('#calurl').select(); } });
  $('#calrot')?.addEventListener('click', async () => { if (!confirm('Créer un nouveau lien ? L\'ancien cessera de fonctionner : il faudra ré-ajouter l\'agenda.')) return; await api('POST', '/api/calendar', { ...formData($('#calf')), rotate: true }); agendaCard(box); });
  $('#calrev')?.addEventListener('click', async () => { if (!confirm('Désactiver le lien ? Votre agenda ne recevra plus le planning.')) return; await api('DELETE', '/api/calendar'); agendaCard(box); });
}

async function sharedPlannings(box, week) {
  const d = await api('GET', `/api/shifts/shared?week=${week}`);
  const share = ME.employee.planning_share || 'none';
  box.innerHTML = `<div class="card"><h2>Partage de mon planning</h2>
    <div class="row"><label style="margin:0">Mes collègues peuvent voir mon planning :<select id="pshare">${[['none', 'Seulement moi et l\'administrateur'], ['manager', 'Les personnes que j\'encadre'], ['department', 'Mon service'], ['company', 'Toute la structure']].map(([k, l]) => `<option value="${k}" ${k === share ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <p class="small muted">L'administrateur voit toujours votre planning pour l'organiser, comme un responsable d'équipe s'il y en a un. Les créneaux marqués « privé » apparaissent « Occupé », sans objet ni lieu. Vos absences restent visibles de tous sans motif, dans l'agenda de l'équipe.</p>
    ${d.rows.length ? `<h2>Plannings partagés avec moi — semaine du ${fr(d.week)}</h2>${d.rows.map((r) => `<div class="absent"><strong>${pn(r.employee)}</strong>
      <span class="small">${r.shifts.map((s) => `${DAYS[(new Date(s.date + 'T00:00:00Z').getUTCDay() + 6) % 7]} ${s.start_time}–${s.end_time}${s.label ? ` <span class="muted">${esc(s.label)}</span>` : ''}`).join(' · ') || '<span class="muted">aucun créneau</span>'}</span></div>`).join('')}` : ''}</div>`;
  $('#pshare').addEventListener('change', async (e) => { try { await api('PUT', '/api/me/planning-share', { share: e.target.value }); ME.employee.planning_share = e.target.value; toast('Partage enregistré'); } catch (err) { toast(err.message); } });
  // Partage avec des personnes précises (recherche par nom, prénom ou e-mail)
  const holder = document.createElement('div');
  box.querySelector('.card p.small.muted').before(holder);
  const conf = await api('GET', '/api/me/planning-share');
  let people = conf.people;
  const draw = () => {
    holder.innerHTML = `<div class="pshare-people"><label style="margin:0">Partager aussi avec des personnes précises<span class="row" style="flex-wrap:nowrap"><input id="psq" placeholder="Nom, prénom ou adresse e-mail" autocomplete="off" style="flex:1"></span></label>
      <div id="psres" class="row small"></div>
      <div class="row">${people.map((x) => `<span class="pill chip">${pn(x)} <button type="button" class="linkbtn" data-psdel="${x.id}" aria-label="Retirer ${esc(x.first_name)}">✕</button></span>`).join('') || '<span class="small muted">Aucune personne ajoutée.</span>'}</div></div>`;
    const save = async () => { try { const r = await api('PUT', '/api/me/planning-share', { people: people.map((x) => x.id) }); toast(r.people.length ? `Planning partagé avec ${r.people.length} personne(s)` : 'Partage individuel retiré'); draw(); } catch (e) { toast(e.message); } };
    holder.querySelectorAll('[data-psdel]').forEach((b) => b.addEventListener('click', () => { people = people.filter((x) => String(x.id) !== b.dataset.psdel); save(); }));
    let timer;
    $('#psq').addEventListener('input', (ev) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const list = (await api('GET', `/api/colleagues/search?q=${encodeURIComponent(ev.target.value)}`)).filter((x) => !people.some((p) => p.id === x.id));
        $('#psres').innerHTML = list.map((x) => `<button type="button" class="ghost small" data-psadd="${x.id}">+ ${pn(x)}${x.job_title ? ` · ${esc(x.job_title)}` : ''}</button>`).join('')
          || (ev.target.value.trim().length >= 2 ? '<span class="muted">Personne trouvée. Pour une adresse e-mail, tapez-la en entier.</span>' : '');
        $('#psres').querySelectorAll('[data-psadd]').forEach((b) => b.addEventListener('click', () => { people.push(list.find((x) => String(x.id) === b.dataset.psadd)); save(); }));
      }, 250);
    });
  };
  draw();
}

function shiftForm(v, data, sites, s) {
  const f = $('#shf');
  f.innerHTML = `<div class="card"><h2>${s.id ? 'Modifier le créneau' : 'Nouveau créneau'}</h2><form id="sform"><div class="grid">
    <label>Salarié<select name="employee_id">${data.rows.map((r) => `<option value="${r.employee.id}" ${r.employee.id === s.employee_id ? 'selected' : ''}>${pn(r.employee)}</option>`).join('')}</select></label>
    <label>Date<input type="date" name="date" required value="${esc(s.date)}"></label>
    <label>Début<input type="time" name="start_time" required value="${esc(s.start_time)}"></label>
    <label>Fin<input type="time" name="end_time" required value="${esc(s.end_time)}"></label>
    <label>Pause (minutes)<input type="number" name="break_minutes" min="0" max="240" step="5" value="${esc(s.break_minutes ?? 0)}"></label>
    <label>Site<select name="site_id" data-allow-empty="1"><option value="">—</option>${sites.map((x) => `<option value="${x.id}" ${x.id === s.site_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
    <label>Mission / note<input name="label" maxlength="80" value="${esc(s.label)}" placeholder="Salon, accueil, JPO…"></label>
  </div>${placeFields(s)}<div class="row"><button type="submit">Enregistrer</button>
    ${s.id ? '<button type="button" class="ghost" id="sdel">Supprimer</button>' : ''}
    <button type="button" class="ghost" id="sclose">Fermer</button></div></form></div>`;
  f.scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#sclose').addEventListener('click', () => { f.innerHTML = ''; });
  bindPlace($('#sform'));
  onSubmit($('#sform'), async (d) => {
    d = placeData(d);
    d.employee_id = Number(d.employee_id); d.site_id = d.site_id ? Number(d.site_id) : null;
    await api(s.id ? 'PUT' : 'POST', s.id ? `/api/shifts/${s.id}` : '/api/shifts', d);
    toast('Créneau enregistré (brouillon)'); viewPlanning(v);
  });
  if (s.id) $('#sdel').addEventListener('click', async () => {
    if (!confirm('Supprimer ce créneau ?')) return;
    await api('DELETE', `/api/shifts/${s.id}`); toast('Créneau supprimé'); viewPlanning(v);
  });
}

// ---------------- Information bulletin électronique (première connexion) ----------------
function viewEbulletinInfo(v) {
  $('#nav').innerHTML = '';
  v.innerHTML = `<div class="card" style="max-width:640px;margin:24px auto">
    <h1>Vos bulletins de paie</h1>
    <p><strong>${esc(ME.company.name)}</strong> vous remet vos bulletins de paie <strong>sous forme électronique</strong>, dans votre coffre-fort personnel ZotRH.</p>
    <ul class="small" style="line-height:1.7">
      <li>Vous seul(e) y avez accès, en plus du service RH qui les dépose. Vos bulletins sont chiffrés.</li>
      <li>Vous pouvez les télécharger à tout moment. Ils restent disponibles 50 ans, ou jusqu'à vos 75 ans.</li>
      <li><strong>Vous pouvez refuser</strong> et recevoir vos bulletins en papier, maintenant ou à tout moment, depuis l'onglet « Coffre-fort ».</li>
    </ul>
    <p class="muted small">Information prévue par l'article D3243-7 du Code du travail. La date de votre choix est enregistrée.</p>
    <div class="row"><button id="eb-ok" class="secondary">J'ai compris, je reçois mes bulletins dans ZotRH</button>
      <button id="eb-paper" class="ghost">Je préfère le papier</button></div></div>`;
  const choose = async (choice) => {
    try { ME.employee = await api('POST', '/api/me/ebulletin', { choice }); toast(choice === 'paper' ? 'Noté : vos bulletins vous seront remis en papier.' : 'Merci, votre choix est enregistré.'); router(); }
    catch (e) { toast(e.message); }
  };
  $('#eb-ok').addEventListener('click', () => choose('electronic'));
  $('#eb-paper').addEventListener('click', () => choose('paper'));
}

// ---------------- Coffre-fort ----------------
/** Affiche un PDF (Blob) page par page dans un conteneur, avec pdf.js (repli : lecteur du navigateur). */
let PDFJS = null;
async function renderPdfInto(container, blob, title = 'Document') {
  try {
    if (!PDFJS) { PDFJS = await import('/vendor/pdfjs/pdf.min.mjs'); PDFJS.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs'; }
    const doc = await PDFJS.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise;
    container.innerHTML = '<div class="pdfpages"></div>';
    const wrap = container.firstChild;
    const width = Math.min(container.clientWidth || 800, 900) - 24;
    for (let i = 1; i <= Math.min(doc.numPages, 40); i++) {
      const page = await doc.getPage(i);
      const vp1 = page.getViewport({ scale: 1 }), scale = (width / vp1.width) * (window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; c.style.width = `${width}px`; c.setAttribute('aria-label', `${title}, page ${i}`);
      wrap.appendChild(c);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    }
    if (doc.numPages > 40) wrap.insertAdjacentHTML('beforeend', `<p class="small muted">${doc.numPages - 40} page(s) de plus : téléchargez le document pour tout voir.</p>`);
  } catch {
    container.innerHTML = `<iframe src="${URL.createObjectURL(blob)}" title="${esc(title)}"></iframe>`;
  }
}
/** Aperçu d'un document dans ZotRH (PDF, image), sans le télécharger ; bouton de téléchargement disponible. */
/** Nom de fichier annoncé par le serveur (version UTF-8 en priorité, accents compris). */
function dispName(h) {
  const u = /filename\*=UTF-8''([^;]+)/i.exec(h || '')?.[1];
  if (u) { try { return decodeURIComponent(u); } catch { /* mal encodé */ } }
  return /filename="([^"]+)"/.exec(h || '')?.[1] || null;
}
/** Suppression en masse depuis le coffre-fort (tous les documents ou ceux d'un salarié), confirmation écrite. */
async function purgeVault(employeeId, label) {
  const typed = prompt(`${label}\n\nLes documents signés électroniquement sont conservés (preuves). Suppression définitive.\n\nTapez SUPPRIMER pour confirmer :`);
  if (typed === null) return false;
  try {
    const r = await api('POST', '/api/import/documents/supprimer', { scope: 'tous', confirm: typed, ...(employeeId ? { employee_id: employeeId } : {}) });
    toast(`${r.deleted} document(s) supprimé(s)${r.remaining ? ` ; ${r.remaining} conservé(s) car signé(s)` : ''}`);
    return true;
  } catch (e) { toast(e.message); return false; }
}
async function previewDoc(url, title = 'Document', opts = {}) {
  const box = document.createElement('div'); box.className = 'overlay viewer';
  box.innerHTML = `<div class="card dialog viewer-d"><div class="row" style="justify-content:space-between"><strong>${esc(title)}</strong>
    <span class="row">${opts.action ? `<button type="button" class="small" id="pvact">${esc(opts.action.label)}</button>` : ''}<button type="button" class="ghost small" id="pvdl">Télécharger</button><button type="button" class="ghost small" id="pvx">Fermer</button></span></div><div class="viewer-body"><p class="muted small">Chargement…</p></div></div>`;
  document.body.appendChild(box);
  let objUrl = null, name = title;
  const close = () => { box.remove(); if (objUrl) URL.revokeObjectURL(objUrl); };
  box.querySelector('#pvx').addEventListener('click', close);
  box.addEventListener('click', (ev) => { if (ev.target === box) close(); });
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Aperçu impossible');
    name = dispName(r.headers.get('Content-Disposition')) || title;
    const blob = await r.blob(); objUrl = URL.createObjectURL(blob);
    const body = box.querySelector('.viewer-body');
    if (/pdf/.test(blob.type)) await renderPdfInto(body, blob, title);
    else if (/^image\//.test(blob.type)) body.innerHTML = `<img src="${objUrl}" alt="${esc(title)}">`;
    else body.innerHTML = '<p class="small">Ce type de fichier (Word, Excel…) ne s\'affiche pas dans le navigateur : téléchargez-le pour l\'ouvrir.</p>';
  } catch (e) { box.querySelector('.viewer-body').innerHTML = `<p class="small">${esc(e.message)}</p>`; }
  box.querySelector('#pvact')?.addEventListener('click', () => { close(); opts.action.fn(); });
  box.querySelector('#pvdl').addEventListener('click', () => { if (!objUrl) return; const a = document.createElement('a'); a.href = objUrl; a.download = name; a.click(); });
  return true;
}
function download(url, fallbackName) {
  return fetch(url).then(async (res) => {
    if (!res.ok) throw new Error((await res.json()).error);
    const name = dispName(res.headers.get('Content-Disposition')) || fallbackName;
    const a = document.createElement('a'); a.href = URL.createObjectURL(await res.blob()); a.download = name; a.click();
  });
}
const monthLabel = (p) => (p ? new Date(p + '-01T00:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');

let KINDS = {};
let VAULT_FOLDERS = [];
// Dossier d'un document : celui choisi par le RH, sinon un rangement automatique selon le type
const DEFAULT_FOLDER = { rib: 'Coordonnées bancaires', bulletin: 'Bulletins de paie', dpae: 'Embauche', contrat: 'Contrats et avenants', avenant: 'Contrats et avenants', fin_contrat: 'Contrats et avenants',
  medecine: 'Santé au travail', reglement: 'Règlement et chartes', formation: 'Formation', diplome: 'Formation', attestation: 'Attestations', mutuelle: 'Mutuelle',
  entretien: 'Entretiens', courrier: 'Courriers RH', fiche_poste: 'Poste', cv: 'Poste', droit_image: 'Autorisations', materiel: 'Matériel', autre: 'Autres documents' };
const folderOf = (d) => d.folder || (d.kind === 'bulletin' && d.period ? `Bulletins de paie/${d.period.slice(0, 4)}` : DEFAULT_FOLDER[d.kind] || 'Autres documents');
/** Arborescence repliable : dossiers, sous-dossiers, puis documents. */
function folderTree(docs, render, extraFolders = []) {
  const root = { sub: new Map(), docs: [] };
  const node = (path) => path.split('/').reduce((n, part) => { if (!n.sub.has(part)) n.sub.set(part, { sub: new Map(), docs: [] }); return n.sub.get(part); }, root);
  for (const f of extraFolders) node(f);
  for (const d of docs) node(folderOf(d)).docs.push(d);
  const count = (n) => n.docs.length + [...n.sub.values()].reduce((a, x) => a + count(x), 0);
  const fresh = (n) => n.docs.some((d) => !d.first_viewed_at || (d.action && !d.action_done_at)) || [...n.sub.values()].some(fresh);
  const draw = (n, depth) => [...n.sub.entries()].sort(([a], [b]) => b.localeCompare(a, 'fr', { numeric: true }) * (/^\d{4}$/.test(a) ? 1 : -1))
    .map(([name, x]) => `<details class="folder" ${depth === 0 && fresh(x) ? 'open' : ''}><summary>${ICO.folder} ${esc(name)} <small class="muted">${count(x)}</small>${fresh(x) ? ' <span class="pill ok">nouveau</span>' : ''}</summary>
      <div class="folder-in">${draw(x, depth + 1)}${x.docs.map(render).join('')}${!count(x) ? '<p class="muted small">Dossier vide</p>' : ''}</div></details>`).join('');
  return draw(root, 0);
}

// Coffre-fort administrateur : état d'un document, ligne d'un document dans la vue « par salarié »
let VAULT_TAB = 'salaries', VAULT_EMP = null, VAULT_EMP_Q = '';
const DOC_STATES = { a_faire: 'En attente du salarié', fait: 'Signé ou lu', non_ouvert: 'Pas encore ouvert', ouvert: 'Ouvert' };
const docState = (d) => (d.action ? (d.action_done_at ? 'fait' : 'a_faire') : d.first_viewed_at ? 'ouvert' : 'non_ouvert');
/** Menu « ⋯ » : les actions secondaires sont rangées dans une petite liste déroulante (les boutons gardent leurs attributs). */
const KEBAB_ICO = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
const kebab = (items) => (String(items).trim() ? `<details class="kebab"><summary title="Plus d'actions" aria-label="Plus d'actions">${KEBAB_ICO}</summary><div class="kebab-menu">${items}</div></details>` : '');
// Le menu s'affiche au-dessus de tout (même dans un tableau qui défile), et s'ouvre vers le haut s'il manque de place en bas
document.addEventListener('toggle', (ev) => {
  const k = ev.target;
  if (!(k instanceof HTMLDetailsElement) || !k.classList.contains('kebab') || !k.open) return;
  const m = k.querySelector('.kebab-menu'), r = k.querySelector('summary').getBoundingClientRect();
  m.style.position = 'fixed'; m.style.right = 'auto';
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(r.right - w, innerWidth - w - 8)) + 'px';
  m.style.top = (r.bottom + 6 + h > innerHeight - 8 && r.top - 6 - h > 8 ? r.top - 6 - h : r.bottom + 6) + 'px';
}, true);
const closeKebabs = () => document.querySelectorAll('details.kebab[open]').forEach((k) => { k.open = false; });
addEventListener('scroll', closeKebabs, true); addEventListener('resize', closeKebabs);
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeKebabs(); });
document.addEventListener('click', (ev) => {
  // Un seul menu ouvert à la fois ; il se ferme au clic ailleurs ou sur une action
  document.querySelectorAll('details.kebab[open]').forEach((k) => { if (!k.contains(ev.target) || ev.target.closest('.kebab-menu button, .kebab-menu a')) k.open = false; });
});
/** Nom affiché d'un document : son intitulé (nom d'origine ou renommé) ; à défaut, « Bulletin de paie — mois ». */
// Bulletin dont le mois est connu : toujours « Paie mois année », pour une liste homogène
const docName = (d) => (d.kind === 'bulletin' && d.period ? `Paie ${monthLabel(d.period)}${/remis en papier/.test(d.title || '') ? ' (remis en papier)' : ''}` : d.title || (d.kind === 'bulletin' ? 'Bulletin de paie' : 'Document'));
const adminDocRow = (d) => `<div class="doc${d.hr_only ? ' hronly' : ''}"><div><strong>${esc(docName(d))}</strong>
    ${d.hr_only ? '<span class="pill warn" title="Le salarié ne voit pas ce document dans son espace">réservé RH</span>' : ''}
    ${d.kind !== 'bulletin' ? `<span class="pill">${esc(KINDS[d.kind] || d.kind)}</span>` : ''}
    ${d.action && !d.action_done_at ? `<span class="pill bad">${d.action === 'sign' ? 'signature attendue' : 'lecture attendue'}</span>` : ''}
    ${d.action_done_at ? `<span class="pill ok">${d.action === 'sign' ? 'signé' : 'lu'} le ${fr(d.action_done_at)}</span>` : ''}
    <small class="muted">Déposé le ${fr(d.uploaded_at)} · ${d.first_viewed_at ? `ouvert par le salarié le ${fr(d.first_viewed_at)}` : 'pas encore ouvert'}</small></div>
  <div class="vacts"><button type="button" class="ghost small" data-vview="${d.id}" data-t="${esc(docName(d))}">Voir</button>
    ${d.action && !d.action_done_at ? `<button type="button" class="ghost small" data-vrem="${d.id}">Relancer</button>` : ''}
    ${kebab(`<button type="button" data-vdl="${d.id}">Télécharger</button>
    ${d.action_done_at ? `<button type="button" data-vproof="${d.id}">Preuve de signature</button>` : ''}
    <button type="button" data-vren="${d.id}" data-name="${esc(d.title || '')}" data-kind="${esc(d.kind)}" data-period="${esc(d.period || '')}">Renommer</button>
    <button type="button" data-vmv="${d.id}" data-f="${esc(folderOf(d))}">Déplacer</button>
    ${d.kind === 'bulletin' || d.action ? '' : `<button type="button" data-vhr="${d.id}" data-on="${d.hr_only ? 0 : 1}">${d.hr_only ? 'Rendre visible au salarié' : 'Réserver au service RH'}</button>`}
    ${d.action === 'sign' && d.action_done_at ? '' : `<button type="button" class="danger-t" data-vdel="${d.id}">Retirer</button>`}`)}</div></div>`;

/** Vérification du classement des bulletins : chaque bulletin est relu (nom, matricule, période) et comparé à son rangement. */
function bulletinCheck(box) {
  if (!box) return;
  box.innerHTML = `<h2>Vérifier le classement des bulletins</h2>
    <p class="muted small">ZotRH relit chaque bulletin déjà rangé (nom, matricule et période écrits dessus) et vérifie qu'il est chez le bon salarié et au bon mois. Il signale aussi les mois manquants et les doublons. Rien n'est modifié avant votre accord.</p>
    <button type="button" id="bcgo">Lancer la vérification</button><div id="bcres"></div>`;
  const show = (r, done) => {
    const nb = r.problems.length;
    $('#bcres').innerHTML = `${done ? `<div class="alert info">${r.fixed} bulletin(s) corrigé(s)${r.renamed ? `, ${r.renamed} renommé(s) « Paie mois année »` : ''}${r.matricules ? `, ${r.matricules} matricule(s) enregistré(s) sur les fiches` : ''}.</div>` : ''}
      <p class="small"><strong>${r.checked}</strong> bulletin(s) relu(s)${r.unreadable ? ` · ${r.unreadable} illisible(s) (scan sans texte : non vérifiable)` : ''}.</p>
      ${nb ? `<h3>${nb} bulletin(s) mal rangé(s)</h3><div class="table-wrap"><table><thead><tr><th>Bulletin</th><th>Problème</th></tr></thead><tbody>
        ${r.problems.map((p) => `<tr><td><strong>${esc(p.title || 'Bulletin')}</strong><small class="muted" style="display:block">${esc(p.employee)}</small></td><td class="small">${p.issues.map((i) => esc(i.text)).join('<br>')}</td></tr>`).join('')}</tbody></table></div>` : '<div class="alert info">Aucun bulletin mal rangé : chacun est chez le bon salarié et au bon mois.</div>'}
      ${r.duplicates.length ? `<h3>Doublons</h3><ul class="small">${r.duplicates.map((d) => `<li>${esc(d.employee)} : ${d.n} bulletins pour ${esc(d.label)} (rectificatif, ou même bulletin déposé deux fois)</li>`).join('')}</ul>` : ''}
      ${r.not_filed?.length ? `<h3>${r.not_filed.length} fichier(s) de bulletin importé(s) mais jamais rangé(s)</h3><div class="table-wrap"><table><thead><tr><th>Fichier</th><th>Raison</th></tr></thead><tbody>
        ${r.not_filed.map((f) => `<tr><td><strong>${esc(f.filename)}</strong>${f.period ? ` <span class="pill">${esc(monthLabel(f.period))}</span>` : ''}<small class="muted" style="display:block">${esc(f.path || '')}</small></td><td class="small">${esc(f.reason || '')}</td></tr>`).join('')}</tbody></table></div>
        <p class="small muted">Redéposez ces fichiers ci-dessous en choisissant le salarié : ils seront rangés au bon mois.</p>` : ''}
      ${r.missing.length ? `<h3>Bulletins manquants</h3><ul class="small">${r.missing.map((m) => `<li><strong>${esc(m.label)}</strong> : ${m.names.map(esc).join(', ')}</li>`).join('')}</ul>
        <p class="small muted">Un salarié peut manquer parce que sa page n'a pas été attribuée au dépôt, que son bulletin est rangé sur une autre fiche (fiche en double), ou qu'il est payé par une autre société du groupe.</p>` : ''}
      ${!done ? `<button type="button" id="bcfix">Corriger automatiquement${r.matricules ? ` et enregistrer ${r.matricules} matricule(s)` : ''}</button>` : ''}`;
    $('#bcfix')?.addEventListener('click', async (ev) => {
      if (!confirm('Ranger chaque bulletin chez le salarié et au mois écrits dessus ?')) return;
      ev.target.disabled = true;
      try { show(await api('POST', '/api/import/bulletins/verifier'), true); } catch (e) { toast(e.message); ev.target.disabled = false; }
    });
  };
  $('#bcgo').addEventListener('click', async (ev) => {
    ev.target.disabled = true; ev.target.textContent = 'Lecture des bulletins…';
    try { show(await api('GET', '/api/import/bulletins/verifier'), false); } catch (e) { toast(e.message); }
    ev.target.disabled = false; ev.target.textContent = 'Relancer la vérification';
  });
}

/** Vérification complète des documents (faite par ZotRH après chaque mise à jour) : ce qui a été corrigé, ce qui reste. */
/** Fichiers en double dans les coffres-forts et les documents de l'entreprise. */
async function dupFiles(box) {
  box.innerHTML = '<p class="muted small">Recherche dans tous les documents…</p>';
  const r = await api('GET', '/api/documents/doublons');
  const open = (id, t) => `<button type="button" class="linkbtn" data-dupv="${id}" data-t="${esc(t)}">${esc(t)}</button>`;
  const meta = (f) => `<small class="muted"> · ${esc(f.employee)}${f.folder ? ` · ${esc(f.folder)}` : ''} · déposé le ${fr(String(f.uploaded_at).slice(0, 10))}${f.signed ? ' · <strong>signé</strong>' : ''}</small>`;
  const mo = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} Mo` : `${Math.max(1, Math.round(b / 1024))} Ko`);
  const sec = (title, help, body) => `<h3 style="margin-top:14px">${title}</h3><p class="small muted">${help}</p>${body}`;
  const none = !r.same.length && !r.across.length && !r.payslips.length && !r.near.length && !r.company.length;
  box.innerHTML = `<p class="small">${r.checked} document(s) vérifié(s). ${none ? '<span class="pill ok">Aucun doublon trouvé</span>' : ''}</p>
    ${r.removable ? `<div class="alert info row" style="justify-content:space-between"><span><strong>${r.removable} copie(s) identique(s)</strong> peuvent être retirées sans rien perdre${r.bytes ? ` (${mo(r.bytes)})` : ''} : l'original est gardé, un document signé n'est jamais retiré.</span><button type="button" id="dupclean">Retirer les copies identiques</button></div>` : ''}
    ${r.same.length ? sec(`Copies identiques chez le même salarié (${r.same.length})`, 'Même contenu, déposé plusieurs fois. Le premier est gardé.',
      r.same.map((g) => `<div class="absent" style="display:block"><div>Gardé : ${open(g.keep.id, g.keep.title)}${meta(g.keep)}</div>${g.copies.map((c) => `<div class="small">Copie : ${open(c.id, c.title)}${meta(c)}</div>`).join('')}</div>`).join('')) : ''}
    ${r.across.length ? sec(`Même fichier chez plusieurs salariés (${r.across.length})`, 'Souvent un document glissé dans le mauvais dossier. Ouvrez-le pour voir à qui il appartient, puis retirez l\'autre exemplaire (ou déplacez-le avec « Retrouver un document »).',
      r.across.map((g) => `<div class="absent" style="display:block">${g.files.map((f) => `<div class="small">${open(f.id, f.title)}${meta(f)} <button type="button" class="ghost small" data-dupdel="${f.id}" ${f.signed ? 'disabled' : ''}>Retirer celui-ci</button></div>`).join('')}</div>`).join('')) : ''}
    ${r.payslips.length ? sec(`Bulletins du même mois en plusieurs exemplaires (${r.payslips.length})`, 'Contenus différents : un bulletin rectificatif, ou le bulletin d\'un autre mois mal daté. Ouvrez-les et retirez celui qui est faux.',
      r.payslips.map((g) => `<div class="absent" style="display:block"><strong>${esc(g.employee)} · ${esc(g.label)}</strong>${g.files.map((f) => `<div class="small">${open(f.id, f.title)}${meta(f)} <button type="button" class="ghost small" data-dupdel="${f.id}" ${f.signed ? 'disabled' : ''}>Retirer</button></div>`).join('')}</div>`).join('')) : ''}
    ${r.near.length ? sec(`Noms très proches (${r.near.length})`, 'Contenus différents : probablement deux versions du même document (« (1) », « copie », « v2 »…). À vérifier, rien n\'est retiré automatiquement.',
      r.near.map((g) => `<div class="absent" style="display:block"><strong>${esc(g.employee)}</strong>${g.files.map((f) => `<div class="small">${open(f.id, f.title)}${meta(f)} <button type="button" class="ghost small" data-dupdel="${f.id}" ${f.signed ? 'disabled' : ''}>Retirer</button></div>`).join('')}</div>`).join('')) : ''}
    ${r.company.length ? sec(`Documents de l'entreprise en double (${r.company.length})`, 'Même contenu déposé plusieurs fois.',
      r.company.map((g) => `<div class="absent" style="display:block"><div>Gardé : <strong>${esc(g.keep.title)}</strong> <small class="muted">${esc(g.keep.folder)}</small></div>${g.copies.map((c) => `<div class="small">Copie : ${esc(c.title)} <small class="muted">${esc(c.folder)}</small></div>`).join('')}</div>`).join('')) : ''}`;
  box.querySelectorAll('[data-dupv]').forEach((b) => b.addEventListener('click', () => previewDoc(`/api/documents/${b.dataset.dupv}/file`, b.dataset.t)));
  box.querySelectorAll('[data-dupdel]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Retirer ce document ? Il sera supprimé du coffre-fort.')) return;
    try { await api('DELETE', `/api/documents/${b.dataset.dupdel}`); toast('Document retiré'); dupFiles(box); } catch (e) { toast(e.message); }
  }));
  box.querySelector('#dupclean')?.addEventListener('click', async () => {
    if (!confirm(`Retirer ${r.removable} copie(s) identique(s) ? L'original de chaque document est gardé.`)) return;
    try { const x = await api('POST', '/api/documents/doublons/nettoyer'); toast(`${x.removed} copie(s) retirée(s)`); dupFiles(box); } catch (e) { toast(e.message); }
  });
}

async function vaultCheck(v, data) {
  const box = $('#vcheck'); if (!box) return;
  const { report: r, my_fiche: me } = data || await api('GET', '/api/documents/verification');
  const li = (arr, fmt) => `<ul class="small">${arr.slice(0, 30).map((x) => `<li>${fmt(x)}</li>`).join('')}${arr.length > 30 ? `<li class="muted">… et ${arr.length - 30} autre(s)</li>` : ''}</ul>`;
  if (!r) { box.innerHTML = `<div class="row" style="justify-content:space-between"><h2 style="margin:0">Vérification complète des documents</h2><button type="button" id="vcrun">Tout vérifier et ranger</button></div><p class="small muted">Pas encore faite : elle se lance aussi seule après chaque mise à jour.</p>`; }
  else {
    const f = r.fixed, L = r.left, nFix = f.moved_from_hidden + f.bulletins + f.renamed + (f.refiled || 0) + (f.dpae || 0);
    const todo = [
      L.lost.length && [`${L.lost.length} fichier(s) importé(s) puis retiré(s) du coffre-fort : à redéposer`, li(L.lost, (x) => esc(x.path || x.filename))],
      L.never.length && [`${L.never.length} fichier(s) jamais rangé(s) : à redéposer en choisissant le salarié (onglet Déposer)`, li(L.never, (x) => `${esc(x.path || x.filename)}${x.reason ? ` <span class="muted">· ${esc(x.reason)}</span>` : ''}`)],
      L.homonyms.length && [`${L.homonyms.length} bulletin(s) au nom de plusieurs fiches : fusionnez les fiches en double (Salariés › Fiches en double)`, li(L.homonyms, (x) => `${esc(x.title)} · ${esc(x.employee)}`)],
      L.hidden.length && [`Documents restés sur une fiche masquée (aucune fiche en poste du même nom, ou plusieurs) : utilisez « Retrouver un document » puis « Déplacer vers… »`, li(L.hidden, (x) => `${esc(x.employee)} : ${x.n} document(s)`)],
      L.duplicates.length && [`${L.duplicates.length} mois avec deux bulletins différents pour la même personne : gardez le bon`, li(L.duplicates, (x) => `${esc(x.employee)} · ${esc(x.label)} (${x.n})`)],
      L.missing.length && ['Bulletins manquants (salarié présent ce mois-là, aucun bulletin)', li(L.missing, (x) => `<strong>${esc(x.label)}</strong> : ${x.names.map(esc).join(', ')}`)],
      L.no_matricule?.length && [`${L.no_matricule.length} salarié(s) sans matricule de paie : aucun bulletin lisible ne l'indique encore ; à saisir sur leur fiche (Salariés › fiche › Matricule de paie)`, li(L.no_matricule, esc)],
      L.no_month.length && [`${L.no_month.length} bulletin(s) dont le mois est illisible : corrigez le mois avec « Retrouver un document »`, li(L.no_month, esc)],
    ].filter(Boolean);
    box.innerHTML = `<div class="row" style="justify-content:space-between"><h2 style="margin:0">Vérification complète des documents</h2><button type="button" class="ghost small" id="vcrun">Tout revérifier maintenant</button></div>
      <p class="small muted">Faite par ZotRH le ${dateTime(r.at)} : ${r.checked} document(s) dont ${r.bulletins} bulletin(s) relus un par un.</p>
      <p>${nFix ? `<span class="pill ok">corrigé</span> ${[f.moved_from_hidden && `${f.moved_from_hidden} document(s) replacé(s) sur la bonne fiche`, f.bulletins && `${f.bulletins} bulletin(s) remis chez le bon salarié ou au bon mois`, f.renamed && `${f.renamed} bulletin(s) renommé(s)`, f.refiled && `${f.refiled} document(s) reclassé(s) dans leur dossier (« Bulletins de paie », « Contrats et avenants »…)`, f.dpae && `${f.dpae} DPAE remise(s) dans le bon type (elles étaient classées en « médecine du travail » ou « autre »)`].filter(Boolean).join(' · ')}${(r.medical_to_check || []).length ? `<br><span class="pill warn">à vérifier</span> Date de visite médicale effacée car lue par erreur dans une DPAE : ${r.medical_to_check.map(esc).join(', ')}. Ressaisissez la vraie date dans la fiche.` : ''}` : '<span class="pill ok">rien à corriger</span> Tous les documents sont rangés chez le bon salarié et au bon mois.'}</p>
      ${todo.length ? `<h3 style="margin:12px 0 4px">Ce qui demande votre décision</h3>${todo.map(([t, body]) => `<details class="small"><summary>${t}</summary>${body}</details>`).join('')}` : ''}
      ${me && me.hidden ? `<p class="alert warn small">Votre compte est relié à une fiche masquée (${esc(me.name)}) : « Mon espace » n'affiche donc pas vos documents. Utilisez Salariés › Fiches en double pour la fusionner avec votre fiche en poste.</p>` : ''}
      ${!me ? '<p class="small muted">Votre compte administrateur n\'est relié à aucune fiche salarié : vos propres bulletins se consultent ici, dans « Par salarié », pas dans « Mon espace ».</p>' : ''}`;
  }
  box.querySelector('#vcrun')?.addEventListener('click', async (ev) => {
    ev.target.disabled = true; ev.target.textContent = 'Vérification en cours (quelques minutes possibles)…';
    try { await api('POST', '/api/documents/verification'); toast('Vérification terminée'); viewVault(v); } catch (e) { toast(e.message); ev.target.disabled = false; }
  });
}

/** « Retrouver un document » (admin) : résultats de recherche avec déplacement vers la bonne fiche et correction du mois. */
async function vaultFinder(v) {
  const form = $('#vfindf'); if (!form) return;
  const emps = (await api('GET', '/api/employees')).filter((e) => e.active !== 0 && !e.hors_effectif);
  const opts = emps.map((e) => `<option value="${e.id}">${pn(e)}</option>`).join('');
  const RES = { range: 'rangé', doublon: 'déjà présent (identique)', a_rattacher: 'salarié non reconnu', refuse: 'format refusé', erreur: 'erreur' };
  const run = async (qs) => {
    const box = $('#vfindres'); box.innerHTML = '<p class="muted small">Recherche…</p>';
    let r; try { r = await api('GET', `/api/documents/retrouver?q=${encodeURIComponent(qs)}`); } catch (e) { box.innerHTML = `<p class="alert warn">${esc(e.message)}</p>`; return; }
    const docRow = (d) => `<li class="vf-item"><div><strong>${esc(docName(d))}</strong> <small class="muted">${esc(KINDS[d.kind] || d.kind)}${d.folder ? ` · ${esc(d.folder)}` : ''} · déposé le ${fr(d.uploaded_at)}</small>
        <small style="display:block">Rangé chez <strong>${pn(d)}</strong>${d.hidden ? ' <span class="pill warn">fiche masquée ou sortie : invisible dans « Par salarié »</span>' : ''}${d.homonyms ? ` <span class="pill warn">${d.homonyms + 1} fiches à ce nom</span>` : ''}</small>
        ${d.original_name && d.original_name !== d.title ? `<small class="muted" style="display:block">Fichier d'origine : ${esc(d.original_name)}</small>` : ''}</div>
      <div class="row vf-act"><button type="button" class="ghost small" data-fv="${d.id}" data-t="${esc(d.title)}">Voir</button>
        <select data-fe="${d.id}"><option value="">Déplacer vers…</option>${opts}</select>
        ${d.kind === 'bulletin' ? `<input type="month" data-fp="${d.id}" value="${esc(d.period || '')}" title="Mois du bulletin" aria-label="Mois du bulletin">` : ''}</div></li>`;
    const logRow = (l) => `<li class="vf-item"><div><strong>${esc(l.path || l.filename)}</strong> <small class="muted">importé le ${dateTime(l.created_at + 'Z')}</small>
        <small style="display:block"><span class="pill ${l.result === 'range' ? 'ok' : l.result === 'doublon' ? '' : 'warn'}">${esc(RES[l.result] || l.result)}</span>${l.employee_id ? ` pour ${pn(l)}` : ''}
        ${l.result === 'range' && !l.still_there ? ' <span class="pill bad">retiré du coffre-fort depuis : à redéposer</span>' : ''}${l.result !== 'range' && l.reason ? ` · ${esc(l.reason)}` : ''}</small></div></li>`;
    box.innerHTML = `<h3 style="margin:14px 0 6px">Dans les coffres-forts (${r.documents.length})</h3>
      ${r.documents.length ? `<ul class="vf-list">${r.documents.map(docRow).join('')}</ul>` : '<p class="muted small">Aucun document ne correspond. Essayez moins de mots (par exemple seulement le nom).</p>'}
      <h3 style="margin:14px 0 6px">Dans le journal des imports (${r.journal.length})</h3>
      ${r.journal.length ? `<ul class="vf-list">${r.journal.map(logRow).join('')}</ul>` : '<p class="muted small">Aucun fichier importé ne correspond.</p>'}
      <p class="small muted">Un fichier « retiré du coffre-fort depuis », « non reconnu » ou « refusé » n'est nulle part : redéposez-le (onglet Déposer, en choisissant le salarié).</p>`;
    box.querySelectorAll('[data-fv]').forEach((b) => b.addEventListener('click', () => previewDoc(`/api/documents/${b.dataset.fv}/file`, b.dataset.t)));
    box.querySelectorAll('[data-fe]').forEach((sel) => sel.addEventListener('change', async () => {
      if (!sel.value) return;
      if (!confirm(`Déplacer ce document dans le coffre-fort de ${sel.selectedOptions[0].textContent} ?`)) { sel.value = ''; return; }
      try { await api('PUT', `/api/documents/${sel.dataset.fe}/salarie`, { employee_id: Number(sel.value) }); toast('Document déplacé'); run(qs); } catch (e) { toast(e.message); }
    }));
    box.querySelectorAll('[data-fp]').forEach((inp) => inp.addEventListener('change', async () => {
      if (!/^\d{4}-\d{2}$/.test(inp.value)) return;
      try { await api('PUT', `/api/documents/${inp.dataset.fp}/titre`, { title: `Paie ${monthLabel(inp.value)}`, period: inp.value, kind: 'bulletin' }); toast('Mois corrigé'); run(qs); } catch (e) { toast(e.message); }
    }));
  };
  form.addEventListener('submit', (ev) => { ev.preventDefault(); const qs = new FormData(form).get('q'); if (qs) run(String(qs)); });
}

async function viewVault(v) {
  parcoursBanner(v);
  const admin = (NAV_ROLE || ME.user.role) === 'admin';
  const [mine, kinds] = await Promise.all([ME.employee ? api('GET', '/api/documents') : [], api('GET', '/api/document-kinds')]);
  KINDS = kinds;
  v.innerHTML = `<h1>Coffre-fort</h1>
    ${admin ? `<div class="card vcheck" id="vcheck"><p class="muted small">Vérification des documents…</p></div>
    <details class="card" id="vdup"><summary><strong>Fichiers en double</strong> <small class="muted">copies identiques, même fichier chez deux salariés, bulletins du même mois, versions d'un même document</small></summary><div id="vdupbox" style="margin-top:10px"><p class="muted small">Recherche…</p></div></details>
    <details class="card vfind" id="vfind"><summary><strong>Retrouver un document</strong> <small class="muted">cherche partout, y compris sur les fiches masquées, sorties ou en double, et dans le journal des imports</small></summary>
      <form id="vfindf" class="row" style="margin-top:10px"><input type="search" name="q" placeholder="ex. Amanda novembre 2026" style="flex:1;min-width:200px" required><button type="submit">Chercher</button></form><div id="vfindres"></div></details>
    <div class="tabs vtabs">${[['salaries', `${ICO.users} Par salarié`], ['signatures', `${ICO.pen} Signatures en attente <span class="nbadge" id="vsigc" hidden></span>`], ['deposer', `${ICO.upload} Déposer`], ['tous', `${ICO.file} Tous les documents`]].map(([k, l]) => `<button type="button" class="btnlike small ${VAULT_TAB === k ? '' : 'ghost'}" data-vt="${k}">${l}</button>`).join('')}</div>
      <div class="vpane" data-vp="salaries" ${VAULT_TAB === 'salaries' ? '' : 'hidden'}><div class="card" id="vsal"><p class="muted small">Chargement…</p></div></div>
      <div class="vpane" data-vp="signatures" ${VAULT_TAB === 'signatures' ? '' : 'hidden'}><div class="card" id="vsig"><p class="muted small">Chargement…</p></div></div>
      <div class="vpane" data-vp="deposer" ${VAULT_TAB === 'deposer' ? '' : 'hidden'}>
      <div class="card" id="bulcheck"></div>
      <div class="card"><h2>Déposer les bulletins du mois</h2>
      <p class="muted small">Déposez le PDF complet fourni par votre gestionnaire de paie. ZotRH reconnaît chaque bulletin (par le matricule, sinon par le nom et le prénom), vous montre la répartition, puis le range dans le coffre-fort de chaque salarié. Chaque salarié ne voit que ses propres bulletins.</p>
      <div class="row"><input type="file" id="pdf" accept="application/pdf" style="max-width:420px"><button id="read">Lire le fichier</button></div>
      <div id="preview"></div></div>
      <div class="card"><h2>Déposer un autre document</h2>
      <p class="muted small">Contrat, avenant, attestation de suivi de la médecine du travail, règlement intérieur, charte… pour un salarié ou pour tous. Vous pouvez demander un accusé de réception ou une signature.</p>
      <form id="up" class="grid">
        <label>Salarié<select name="employee_id" required><option value="">— Choisir —</option><option value="all">Tous les salariés actifs</option></select></label>
        <label>Type<select name="kind">${Object.entries(KINDS).filter(([k]) => k !== 'bulletin').map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
        <label>Titre<input name="title" maxlength="120" placeholder="ex. Avenant n°2 — changement de site"></label>
        <label>Demander au salarié<select name="action"><option value="">Rien (simple dépôt)</option><option value="ack">Un accusé de réception</option><option value="sign">Une signature</option></select></label>
        <label>Dossier (facultatif)<input name="folder" list="vfolders" maxlength="200" placeholder="Rangement automatique selon le type"><datalist id="vfolders"></datalist></label>
        <label>Fichier PDF<input type="file" name="file" accept="application/pdf" required></label>
        <label class="check" style="grid-column:1/-1"><input type="checkbox" name="hr_only"> <span><strong>Réservé RH</strong> : le document est rangé dans le dossier du salarié mais <strong>il ne le voit pas</strong> dans son espace (ex. préparation d'un entretien disciplinaire, échanges avec l'inspection du travail). Pas de signature possible dans ce cas.</span></label>
        <div><button type="submit">Déposer</button></div>
      </form>
      <p class="notice">Ne déposez jamais d'information médicale : pour la médecine du travail, seule l'attestation de suivi ou l'avis d'aptitude remis par le service de santé au travail a sa place ici.</p></div>
      <div class="card"><h2>Dossiers du coffre-fort</h2>
        <p class="muted small">Les mêmes dossiers apparaissent dans le coffre-fort de chaque salarié, qui n'y voit que ses propres documents. Sans dossier choisi, ZotRH range automatiquement (Bulletins de paie › 2026, Contrats et avenants…). Pour un sous-dossier, utilisez « / » : <em>Formation/Attestations</em>.</p>
        <form id="vff" class="row"><input name="path" required maxlength="200" placeholder="Nouveau dossier, ex. Formation/Attestations" style="flex:1;min-width:220px"><button type="submit">Créer</button></form>
        <div id="vflist" class="small"></div></div>
      </div>
      <div class="vpane" data-vp="tous" ${VAULT_TAB === 'tous' ? '' : 'hidden'}><div class="card"><div class="row" style="justify-content:space-between"><h2>Tous les documents déposés</h2><button type="button" class="ghost small danger-t" id="vpurgeall">Supprimer tous les documents</button></div><div id="alldocs" class="muted small">Chargement…</div></div></div>` : ''}
    ${ME.employee ? `<div class="card"><h2>${admin ? 'Mes propres documents' : 'Mes documents'}</h2>
      <p class="muted small">Votre coffre-fort est personnel : vos bulletins sont chiffrés et vous seul(e) y avez accès, en plus du service RH qui les dépose. Les responsables et les autres salariés n'y ont pas accès.</p>
      <div class="alert ${ME.employee.ebulletin_optout ? 'medium' : 'info'} row" style="justify-content:space-between">
        <div>${ME.employee.ebulletin_optout ? 'Vous avez choisi de recevoir vos bulletins <strong>en papier</strong>.' : 'Vous recevez vos bulletins <strong>dans ZotRH</strong>.'}
          <small>Choix enregistré le ${dateTime(ME.employee.ebulletin_choice_at || ME.employee.ebulletin_info_at)}</small></div>
        <button class="ghost" id="eb-switch">${ME.employee.ebulletin_optout ? 'Revenir au bulletin électronique' : 'Je préfère le papier'}</button></div>
      ${mine.length ? folderTree(mine, (d) => `<div class="doc"><div><strong>${esc(docName(d))}${d.kind === 'bulletin' && d.period ? ` <span class="pill">${esc(monthLabel(d.period))}</span>` : ''}</strong>
          ${d.kind !== 'bulletin' ? `<span class="pill">${esc(KINDS[d.kind] || d.kind)}</span>` : ''}
          ${/rectificatif/.test(d.title) ? '<span class="pill warn">rectificatif</span>' : ''}${d.first_viewed_at ? '' : '<span class="pill ok">nouveau</span>'}
          ${d.action && !d.action_done_at ? `<span class="pill bad">${d.action === 'sign' ? 'à signer' : 'accusé de réception demandé'}</span>` : ''}
          ${d.action_done_at ? `<span class="pill ok">${d.action === 'sign' ? 'signé' : 'reçu'} le ${fr(d.action_done_at)}</span>` : ''}
          <small class="muted">Déposé le ${fr(d.uploaded_at)}</small></div>
        <div class="vacts"><button class="ghost small" data-view="${d.id}" data-t="${esc(docName(d))}">${d.action && !d.first_viewed_at ? 'Lire' : 'Voir'}</button>
          ${d.action && !d.action_done_at && d.first_viewed_at ? `<button class="small" data-act="${d.id}" data-kind="${d.action}">${d.action === 'sign' ? 'Signer' : "J'accuse réception"}</button>` : ''}
          ${kebab(`<button data-dl="${d.id}">Télécharger</button>${d.action_done_at ? `<button data-proof="${d.id}">Preuve</button>` : ''}`)}</div></div>`) : '<p class="muted">Aucun document pour le moment. Le service RH dépose ici vos bulletins de paie, contrats, attestations… : vous pourrez les ouvrir et les télécharger à tout moment.</p>'}
      </div><div class="card" id="mymat"></div>` : ''}`;
  if ($('#mymat')) myMaterielCard($('#mymat'), () => viewVault(v));
  $('#eb-switch')?.addEventListener('click', async () => {
    const paper = !ME.employee.ebulletin_optout;
    if (paper && !confirm('Recevoir désormais vos bulletins de paie en papier ?')) return;
    ME.employee = await api('POST', '/api/me/ebulletin', { choice: paper ? 'paper' : 'electronic' });
    toast('Choix enregistré'); viewVault(v);
  });
  v.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => actionDialog(v, Number(b.dataset.act), b.dataset.kind, mine)));
  v.querySelectorAll('[data-proof]').forEach((b) => b.addEventListener('click', () => showProof(b.dataset.proof)));
  v.querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', () => download(`/api/documents/${b.dataset.dl}/file`, 'document.pdf').then(() => viewVault(v)).catch((e) => toast(e.message))));
  v.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', async () => {
    // Document à signer ou à accuser réception : le bouton est dans l'aperçu, une fois le document ouvert
    const d = mine.find((x) => x.id === Number(b.dataset.view));
    const act = d && d.action && !d.action_done_at
      ? { label: d.action === 'sign' ? 'Signer' : "J'accuse réception", fn: () => actionDialog(v, d.id, d.action, mine.map((x) => (x.id === d.id ? { ...x, first_viewed_at: x.first_viewed_at || new Date().toISOString() } : x))) } : null;
    await previewDoc(`/api/documents/${b.dataset.view}/file`, b.dataset.t, { action: act });
    if (b.textContent === 'Lire' && !act) setTimeout(() => viewVault(v), 600);
  }));
  // Document à ouvrir tout de suite (ex. fiche de remise du matériel demandée par le salarié)
  if (DOC_FOCUS) {
    const b = v.querySelector(`[data-view="${DOC_FOCUS}"]`); DOC_FOCUS = null;
    if (b) { for (let p = b.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true; b.closest('.doc')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); b.click(); }
  }
  if (!admin) return;
  v.querySelectorAll('[data-vt]').forEach((b) => b.addEventListener('click', () => {
    VAULT_TAB = b.dataset.vt;
    v.querySelectorAll('[data-vt]').forEach((x) => x.classList.toggle('ghost', x !== b));
    v.querySelectorAll('[data-vp]').forEach((x) => { x.hidden = x.dataset.vp !== VAULT_TAB; });
  }));
  const empsP = api('GET', '/api/employees');
  loadAllDocs();
  vaultFinder(v).catch(() => {});
  vaultCheck(v).catch(() => {});
  $('#vdup')?.addEventListener('toggle', (ev) => { if (ev.target.open) dupFiles($('#vdupbox')); });
  const loadFolders = async () => {
    const fl = await api('GET', '/api/vault/folders');
    VAULT_FOLDERS = [...new Set([...Object.values(DEFAULT_FOLDER), ...fl])].sort((a, b) => a.localeCompare(b, 'fr'));
    $('#vfolders').innerHTML = VAULT_FOLDERS.map((f) => `<option value="${esc(f)}">`).join('');
    $('#vflist').innerHTML = fl.length ? fl.map((f) => `<span class="pill">${ICO.folder} ${esc(f)} <button type="button" class="linkbtn" data-vfdel="${esc(f)}" title="Supprimer ce dossier">✕</button></span>`).join(' ') : '<span class="muted">Aucun dossier personnalisé : rangement automatique.</span>';
    $('#vflist').querySelectorAll('[data-vfdel]').forEach((b) => b.addEventListener('click', async () => {
      try { await api('DELETE', '/api/vault/folders', { path: b.dataset.vfdel }); loadFolders(); } catch (e) { toast(e.message); }
    }));
  };
  loadFolders();
  onSubmit($('#vff'), async (d) => { await api('POST', '/api/vault/folders', d); toast('Dossier créé'); $('#vff').reset(); loadFolders(); });
  api('GET', '/api/employees').then((emps) => {
    $('#up').elements.employee_id.insertAdjacentHTML('beforeend', emps.filter((e) => e.active).map((e) => `<option value="${e.id}">${pn(e)}</option>`).join(''));
  });
  $('#up').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    // form.title et form.action sont des attributs du formulaire : on passe par elements.
    const f = ev.target, el = f.elements, file = el.file.files[0];
    if (!file) return toast('Choisissez un PDF');
    if (el.employee_id.value === 'all' && !confirm('Déposer ce document dans le coffre-fort de TOUS les salariés ?')) return;
    const qs = new URLSearchParams({ employee_id: el.employee_id.value, kind: el.kind.value, title: el.title.value || '', action: el.action.value, folder: el.folder.value || '' });
    if (!el.action.value) qs.delete('action');
    if (el.hr_only.checked) qs.set('hr_only', '1');
    try {
      const res = await fetch(`/api/documents/upload?${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file });
      const data = await res.json(); if (!res.ok) throw new Error(data.error);
      toast(`${data.created} document(s) déposé(s)`); f.reset(); loadAllDocs();
    } catch (e) { toast(e.message); }
  });
  bulletinCheck($("#bulcheck"));
  $('#read').addEventListener('click', async () => {
    const f = $('#pdf').files[0];
    if (!f) return toast('Choisissez le PDF des bulletins');
    $('#read').disabled = true; $('#preview').innerHTML = '<p class="muted">Lecture du fichier…</p>';
    try {
      const res = await fetch('/api/payslips/import', { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: f });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      showPreview(data);
    } catch (e) { toast(e.message); $('#preview').innerHTML = ''; } finally { $('#read').disabled = false; }
  });

  function showPreview(data) {
    const opts = (sel) => `<option value="">— Ne pas distribuer —</option>${data.employees.map((e) => `<option value="${e.id}" ${e.id === sel ? 'selected' : ''}>${esc(e.name)}${e.matricule ? ` (${esc(e.matricule)})` : ''}${e.ebulletin_optout ? ' — papier' : ''}</option>`).join('')}`;
    const ok = data.pages.filter((p) => p.employee_id).length;
    $('#preview').innerHTML = `<h2>Vérifiez la répartition (${ok}/${data.pages.length} pages reconnues)</h2>
      <form id="dep"><label style="max-width:260px">Mois de paie<input type="month" name="period" required value="${esc(data.period || '')}"></label>
      <div class="table-wrap"><table><thead><tr><th>Page</th><th>Salarié</th><th>Reconnu par</th></tr></thead><tbody>
      ${data.pages.map((p) => `<tr><td>${p.page}</td><td><select name="p${p.page}">${opts(p.employee_id)}</select></td>
        <td>${p.method === 'matricule' ? '<span class="pill ok">matricule</span>' : p.method === 'nom' ? '<span class="pill ok">nom et prénom</span>'
          : `<span class="pill warn">${p.ambiguous ? 'plusieurs homonymes' : 'non reconnu'} : à choisir</span>`}
          ${(() => { const e = data.employees.find((x) => x.id === p.employee_id); if (!e) return '';
            if (e.ebulletin_optout) return ' <span class="pill bad">papier</span>';
            if (!e.ebulletin_info_at) return ' <span class="pill warn">pas encore informé(e)</span>';
            if (e.ebulletin_ready_from > today()) return ` <span class="pill warn">électronique possible à partir du ${fr(e.ebulletin_ready_from)}</span>`;
            return ''; })()}</td></tr>`).join('')}
      </tbody></table></div>
      <p class="notice">Les salariés qui ont refusé le bulletin électronique (« papier ») ne recevront rien dans le coffre-fort : remettez-leur un bulletin papier. Le fichier déposé est effacé du serveur après la répartition.</p>
      <button type="submit">Distribuer dans les coffres-forts</button></form>`;
    onSubmit($('#dep'), async (d) => {
      const assignments = data.pages.map((p) => ({ page: p.page, employee_id: d[`p${p.page}`] ? Number(d[`p${p.page}`]) : null }));
      const r = await api('POST', `/api/payslips/import/${data.import_id}/confirm`, { period: d.period, assignments });
      $('#preview').innerHTML = `<div class="alert info">${r.created} bulletin(s) distribué(s).${r.nets ? ` ${r.nets} net(s) à payer repris dans « Virement des salaires ».` : ''}${r.unassigned_pages ? ` ${r.unassigned_pages} page(s) non distribuée(s).` : ''}
        ${r.paper_required.length ? `<small>Bulletin papier choisi (copie archivée dans ZotRH, à remettre aussi en main propre) : ${r.paper_required.map(esc).join(', ')}</small>` : ''}</div>`;
      $('#pdf').value = ''; loadAllDocs();
    });
  }

  async function loadAllDocs() {
    const [all, emps] = await Promise.all([api('GET', '/api/documents?scope=all'), empsP]);
    renderSalaries(all, emps); renderSignatures(all);
    $('#alldocs').innerHTML = all.length ? `<div class="table-wrap"><table id="vall"><thead><tr><th>Salarié</th><th>Document</th><th>Dossier</th><th>Déposé le</th><th>Consulté</th><th>Action demandée</th><th></th></tr></thead><tbody>
      ${all.map((d) => `<tr data-emp="${d.employee_id}" data-type="${esc(d.kind)}" data-status="${docState(d)}" data-from="${(d.uploaded_at || '').slice(0, 10)}" data-name="${esc(`${d.last_name} ${d.first_name} ${d.title}`)}"><td>${pn(d)}</td><td>${esc(d.title)}</td><td><button type="button" class="linkbtn" data-mv="${d.id}" data-f="${esc(folderOf(d))}" title="Changer de dossier">${ICO.folder} ${esc(folderOf(d))}</button></td><td>${dateTime(d.uploaded_at + 'Z')}</td>
        <td>${d.first_viewed_at ? '<span class="pill ok">oui</span>' : '<span class="pill">pas encore</span>'}</td>
        <td>${!d.action ? '—' : d.action_done_at ? `<span class="pill ok">${d.action === 'sign' ? 'signé' : 'reçu'} le ${fr(d.action_done_at)}</span>` : `<span class="pill warn">${d.action === 'sign' ? 'signature' : 'accusé'} en attente</span>`}</td>
        <td class="row">${d.action_done_at ? `<button class="ghost" data-proof="${d.id}">Preuve</button>` : ''}${d.action === 'sign' && d.action_done_at ? '' : `<button class="ghost" data-del="${d.id}">Retirer</button>`}</td></tr>`).join('')}</tbody></table></div>
      <p class="notice">Retirer un bulletin sert à corriger une erreur de dépôt. Chaque dépôt, consultation et retrait est enregistré dans le journal d'audit.</p>`
      : '<p class="muted">Aucun document déposé.</p>';
    if ($('#vall')) tableFilters($('#vall'), { name: 'coffre', types: KINDS, statuses: DOC_STATES });
    $('#alldocs').querySelectorAll('[data-mv]').forEach((b) => b.addEventListener('click', async () => {
      const f = prompt(`Ranger ce document dans quel dossier ?\n(sous-dossier avec « / », vide = rangement automatique)\n\nDossiers existants : ${VAULT_FOLDERS.join(', ')}`, b.dataset.f);
      if (f === null) return;
      try { await api('PUT', `/api/documents/${b.dataset.mv}/folder`, { folder: f }); toast('Document déplacé'); loadAllDocs(); } catch (e) { toast(e.message); }
    }));
    $('#alldocs').querySelectorAll('[data-proof]').forEach((b) => b.addEventListener('click', () => showProof(b.dataset.proof)));
    if ($('#vpurgeall')) { $('#vpurgeall').hidden = !all.length; $('#vpurgeall').onclick = async () => { if (await purgeVault(null, `Supprimer tous les documents du coffre-fort (${all.length}) ?`)) viewVault(v); }; }
    $('#alldocs').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Retirer ce bulletin du coffre-fort du salarié ?')) return;
      await api('DELETE', `/api/documents/${b.dataset.del}`); toast('Bulletin retiré'); loadAllDocs();
    }));
  }

  /** Vue « par salarié » : liste à gauche, dossiers et documents du salarié à droite. */
  function renderSalaries(all, emps) {
    const box = $('#vsal'); if (!box) return;
    const active = emps.filter((e) => e.active || all.some((d) => d.employee_id === e.id));
    if (!VAULT_EMP || !active.some((e) => e.id === VAULT_EMP)) VAULT_EMP = active[0]?.id || null;
    const sites = [...new Map(active.filter((e) => e.site_id).map((e) => [e.site_id, e.site_name])).entries()];
    const stats = (id) => { const d = all.filter((x) => x.employee_id === id); return { n: d.length, todo: d.filter((x) => x.action && !x.action_done_at).length, fresh: d.filter((x) => !x.first_viewed_at).length }; };
    const e = active.find((x) => x.id === VAULT_EMP);
    const docs = all.filter((d) => d.employee_id === VAULT_EMP);
    box.innerHTML = `<div class="vsplit">
      <aside class="vlist"><input type="search" id="vsq" placeholder="Rechercher un salarié…" autocomplete="off">
        ${sites.length > 1 ? `<select id="vss"><option value="">Tous les sites</option>${sites.map(([id, n]) => `<option value="${id}">${esc(n || '')}</option>`).join('')}</select>` : ''}
        <div class="vemps">${(() => { const one = (x) => { const st = stats(x.id); return `<button type="button" class="vemp ${x.id === VAULT_EMP ? 'on' : ''}" data-ve="${x.id}" data-site="${x.site_id || ''}" data-n="${esc(`${x.last_name} ${x.first_name}`.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase())}">
          ${avatar(`${x.first_name} ${x.last_name}`, null, x.id)}<span><strong>${pn(x)}</strong><small class="muted">${esc(x.job_title || '')}${x.active ? '' : ' · sorti(e)'}</small></span>
          <span class="vcount">${st.todo ? `<span class="pill bad" title="à signer ou à lire">${st.todo}</span>` : ''}<small class="muted">${st.n}</small></span></button>`; };
          const grp = [['Salariés en poste', active.filter((x) => x.active && x.contract_type !== 'STAGE')], ['Stagiaires', active.filter((x) => x.contract_type === 'STAGE')], ['Anciens salariés', active.filter((x) => !x.active && x.contract_type !== 'STAGE')]].filter(([, l]) => l.length);
          return grp.map(([t, l]) => `<div class="vgrp"><small class="vgrp-t">${t} (${l.length})</small>${l.map(one).join('')}</div>`).join('') || '<p class="muted small">Aucun salarié.</p>'; })()}</div></aside>
      <section class="vdetail">${e ? `<div class="vhead">${avatar(`${e.first_name} ${e.last_name}`, null, e.id)}<div><h2 style="margin:0">${pn(e)}</h2>
          <small class="muted">${esc([e.job_title, e.site_name, CONTRACTS[e.contract_type]].filter(Boolean).join(' · '))}</small></div>
          <span class="vkpis"><span><strong>${docs.length}</strong><small>documents</small></span><span><strong>${docs.filter((d) => d.action && !d.action_done_at).length}</strong><small>en attente</small></span><span><strong>${docs.filter((d) => d.action === 'sign' && d.action_done_at).length}</strong><small>signés</small></span></span></div>
        ${docs.length ? `<div class="row" style="justify-content:flex-end;margin:-4px 0 6px"><button type="button" class="ghost small danger-t" id="vpurgeemp">Retirer tous ses documents (${docs.length})</button></div>` : ''}
        <details class="vup"><summary><strong>＋ Déposer un document pour ${esc(e.first_name)}</strong></summary>
          <form id="vupf" class="grid"><label>Type<select name="kind">${Object.entries(KINDS).filter(([k]) => k !== 'bulletin').map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
            <label>Titre<input name="title" maxlength="120"></label>
            <label>Demander<select name="action"><option value="">Rien (simple dépôt)</option><option value="ack">Un accusé de réception</option><option value="sign">Une signature</option></select></label>
            <label>Dossier<input name="folder" list="vfolders" maxlength="200" placeholder="automatique selon le type"></label>
            <label>Fichier PDF<input type="file" name="file" accept="application/pdf" required></label><div><button type="submit">Déposer</button></div></form></details>
        ${docs.length ? folderTree(docs, adminDocRow, VAULT_FOLDERS.filter((f) => !Object.values(DEFAULT_FOLDER).includes(f))) : '<p class="muted">Aucun document pour ce salarié.</p>'}` : '<p class="muted">Choisissez un salarié.</p>'}</section></div>`;
    const filt = () => {
      const w = ($('#vsq').value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/\s+/).filter(Boolean), site = $('#vss')?.value || '';
      box.querySelectorAll('.vemp').forEach((b) => { b.hidden = !w.every((x) => b.dataset.n.includes(x)) || (site && b.dataset.site !== site); });
      box.querySelectorAll('.vgrp').forEach((g) => { g.hidden = ![...g.querySelectorAll('.vemp')].some((b) => !b.hidden); });
    };
    $('#vsq').value = VAULT_EMP_Q; $('#vsq').addEventListener('input', () => { VAULT_EMP_Q = $('#vsq').value; filt(); }); $('#vss')?.addEventListener('change', filt); filt();
    box.querySelectorAll('[data-ve]').forEach((b) => b.addEventListener('click', () => { VAULT_EMP = Number(b.dataset.ve); renderSalaries(all, emps); }));
    box.querySelector('#vpurgeemp')?.addEventListener('click', async () => { if (await purgeVault(e.id, `Retirer tous les documents de ${e.first_name} ${e.last_name} (${docs.length}) ?`)) viewVault(v); });
    bindDocActions(box);
    const f = $('#vupf');
    if (f) f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const el = f.elements, file = el.file.files[0]; if (!file) return toast('Choisissez un PDF');
      const qs = new URLSearchParams({ employee_id: String(VAULT_EMP), kind: el.kind.value, title: el.title.value || '', folder: el.folder.value || '' });
      if (el.action.value) qs.set('action', el.action.value);
      try { const res = await fetch(`/api/documents/upload?${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file }); const data = await res.json(); if (!res.ok) throw new Error(data.error); toast('Document déposé'); loadAllDocs(); } catch (e2) { toast(e2.message); }
    });
  }
  /** Signatures et accusés de réception en attente, avec relance. */
  function renderSignatures(all) {
    const box = $('#vsig'); if (!box) return;
    const wait = all.filter((d) => d.action && !d.action_done_at).sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at));
    setBadge('vsigc', wait.length);
    const age = (d) => Math.floor((Date.now() - Date.parse(d.uploaded_at.replace(' ', 'T') + 'Z')) / 86400000);
    box.innerHTML = `<h2>En attente du salarié (${wait.length})</h2>
      ${wait.length ? `<div class="table-wrap"><table id="vsigt"><thead><tr><th>Salarié</th><th>Document</th><th>Demande</th><th>Déposé</th><th>Ouvert</th><th></th></tr></thead><tbody>
        ${wait.map((d) => `<tr data-emp="${d.employee_id}" data-type="${d.action}" data-from="${d.uploaded_at.slice(0, 10)}" data-name="${esc(`${d.last_name} ${d.first_name} ${d.title}`)}"><td>${pn(d)}</td><td>${esc(d.title)}</td>
          <td>${d.action === 'sign' ? '<span class="pill warn">signature</span>' : '<span class="pill">lecture</span>'}</td>
          <td>${fr(d.uploaded_at)} <small class="${age(d) > 7 ? 'warn-t' : 'muted'}">(${age(d)} j)</small></td><td>${d.first_viewed_at ? '<span class="pill ok">oui</span>' : '<span class="pill">non</span>'}</td>
          <td class="row"><button type="button" class="ghost small" data-rem="${d.id}" ${d.reminded_at && Date.now() - Date.parse(d.reminded_at.replace(' ', 'T') + 'Z') < 86400000 ? 'disabled title="Relancé il y a moins de 24 h"' : ''}>Relancer</button></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">Tout est signé ou lu.</p>'}
      <p class="small muted">La relance envoie une notification au salarié (application installée). Une relance par document et par jour au maximum.</p>`;
    if ($('#vsigt')) tableFilters($('#vsigt'), { name: 'coffre-signatures', types: { sign: 'Signatures', ack: 'Lectures' }, typeLabel: 'Signatures et lectures' });
    box.querySelectorAll('[data-rem]').forEach((b) => b.addEventListener('click', async () => { try { await api('POST', `/api/documents/${b.dataset.rem}/remind`); toast('Relance envoyée'); b.disabled = true; } catch (e) { toast(e.message); } }));
  }
  function bindDocActions(box) {
    box.querySelectorAll('[data-vdl]').forEach((b) => b.addEventListener('click', () => download(`/api/documents/${b.dataset.vdl}/file`, 'document').catch((e) => toast(e.message))));
    box.querySelectorAll('[data-vview]').forEach((b) => b.addEventListener('click', () => previewDoc(`/api/documents/${b.dataset.vview}/file`, b.dataset.t)));
    box.querySelectorAll('[data-vproof]').forEach((b) => b.addEventListener('click', () => showProof(b.dataset.vproof)));
    box.querySelectorAll('[data-vrem]').forEach((b) => b.addEventListener('click', async () => { try { await api('POST', `/api/documents/${b.dataset.vrem}/remind`); toast('Relance envoyée'); b.disabled = true; } catch (e) { toast(e.message); } }));
    box.querySelectorAll('[data-vren]').forEach((b) => b.addEventListener('click', () => {
      const row = b.closest('.doc'); if (row.nextElementSibling?.classList.contains('renf')) { row.nextElementSibling.remove(); return; }
      row.insertAdjacentHTML('afterend', `<form class="renf grid card" style="margin:4px 0 10px;padding:12px">
        <label style="grid-column:1/-1">Nouveau nom<input name="title" required maxlength="200" value="${esc(b.dataset.name)}"></label>
        <label>Type<select name="kind">${Object.entries(KINDS).map(([k, l]) => `<option value="${k}" ${k === b.dataset.kind ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>Mois concerné <small class="muted">(bulletins : pour les classer)</small><input type="month" name="period" value="${esc(b.dataset.period)}" data-allow-empty="1"></label>
        <div class="row"><button type="submit" class="small">Enregistrer</button><button type="button" class="ghost small" data-rx>Annuler</button></div></form>`);
      const f = row.nextElementSibling; f.title.focus(); f.title.select();
      f.querySelector('[data-rx]').addEventListener('click', () => f.remove());
      onSubmit(f, async (x) => { await api('PUT', `/api/documents/${b.dataset.vren}/titre`, x); toast('Document renommé'); loadAllDocs(); });
    }));
    box.querySelectorAll('[data-vmv]').forEach((b) => b.addEventListener('click', async () => {
      const f = prompt(`Ranger ce document dans quel dossier ?\n(sous-dossier avec « / », vide = rangement automatique)\n\nDossiers existants : ${VAULT_FOLDERS.join(', ')}`, b.dataset.f);
      if (f === null) return;
      try { await api('PUT', `/api/documents/${b.dataset.vmv}/folder`, { folder: f }); toast('Document déplacé'); loadAllDocs(); } catch (e) { toast(e.message); }
    }));
    box.querySelectorAll('[data-vhr]').forEach((b) => b.addEventListener('click', async () => {
      const on = b.dataset.on === '1';
      if (!confirm(on ? 'Réserver ce document au service RH ? Le salarié ne le verra plus dans son espace.' : 'Rendre ce document visible au salarié dans son coffre-fort ?')) return;
      try { await api('PUT', `/api/documents/${b.dataset.vhr}/reserve-rh`, { hr_only: on }); toast(on ? 'Document réservé au service RH' : 'Document visible par le salarié'); loadAllDocs(); } catch (e) { toast(e.message); }
    }));
    box.querySelectorAll('[data-vdel]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Retirer ce document du coffre-fort du salarié ?')) return;
      try { await api('DELETE', `/api/documents/${b.dataset.vdel}`); toast('Document retiré'); loadAllDocs(); } catch (e) { toast(e.message); }
    }));
  }
}

function actionDialog(v, id, kind, docs) {
  const d = docs.find((x) => x.id === id);
  const box = document.createElement('div');
  box.className = 'overlay';
  box.innerHTML = `<div class="card dialog"><h2>${kind === 'sign' ? 'Signer le document' : 'Accuser réception'}</h2>
    <p><strong>${esc(d.title)}</strong></p>
    ${kind === 'sign' ? `<form id="sg"><label class="row small" style="align-items:flex-start"><input type="checkbox" name="consent" required style="width:auto;margin-top:3px">
        <span>J'ai lu ce document et je le signe électroniquement. Je sais que cette signature a la même valeur que ma signature manuscrite pour ce document.</span></label>
<label>Recopiez « Lu et approuvé »<input name="mention" required autocomplete="off" placeholder="Lu et approuvé" spellcheck="false"></label>
      <p class="small muted">Fait le <strong>${new Date().toLocaleDateString('fr-FR', { timeZone: 'Indian/Reunion' })}</strong> : la date est ajoutée automatiquement.</p>
            <label>Mon mot de passe ZotRH (pour confirmer que c'est bien moi)<input type="password" name="password" required autocomplete="current-password"></label>
      <div class="row"><button type="submit">Signer</button><button type="button" class="ghost" id="cx">Annuler</button></div></form>`
      : `<p class="small">En cliquant, vous confirmez avoir reçu ce document. La date et l'heure sont enregistrées.</p>
      <div class="row"><button id="ok">J'accuse réception</button><button type="button" class="ghost" id="cx">Annuler</button></div>`}</div>`;
  document.body.appendChild(box);
  const close = () => box.remove();
  box.querySelector('#cx').addEventListener('click', close);
  const done = async (body) => {
    try { await api('POST', `/api/documents/${id}/action`, body); close(); toast(kind === 'sign' ? 'Document signé' : 'Réception confirmée'); viewVault(v); }
    catch (e) { toast(e.message); }
  };
  if (kind === 'sign') box.querySelector('#sg').addEventListener('submit', (e) => { e.preventDefault(); done({ consent: e.target.consent.checked, mention: e.target.mention.value, password: e.target.password.value }); });
  else box.querySelector('#ok').addEventListener('click', () => done({}));
}

async function showProof(id) {
  try {
    const p = await api('GET', `/api/documents/${id}/proof`);
    const box = document.createElement('div');
    box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Preuve — ${esc(p.type)}</h2><table><tbody>
      <tr><th>Document</th><td style="white-space:normal">${esc(p.document_title)}</td></tr>
      <tr><th>Salarié</th><td>${esc(p.employee)} (${esc(p.signer_email)})</td></tr>
      <tr><th>Date et heure</th><td>${dateTime(p.at)} (heure de La Réunion)</td></tr>
      ${p.mention ? `<tr><th>Mention</th><td>« ${esc(p.mention)} », le ${esc(p.mention_date || '')}</td></tr>` : ''}
      <tr><th>Authentification</th><td>${esc(p.authentication)}</td></tr>
      <tr><th>Adresse IP</th><td>${esc(p.ip)}</td></tr>
      <tr><th>Empreinte du document</th><td style="white-space:normal;word-break:break-all;font-family:monospace;font-size:.75rem">${esc(p.document_sha256)}</td></tr>
    </tbody></table><p class="notice">L'empreinte (SHA-256) prouve que le document signé n'a pas été modifié : le moindre changement donnerait une empreinte différente.</p>
    <button class="ghost" id="cx">Fermer</button></div>`;
    document.body.appendChild(box);
    box.querySelector('#cx').addEventListener('click', () => box.remove());
  } catch (e) { toast(e.message); }
}

// ---------------- Espace Équipe ----------------
const POST_KINDS = { info: 'Information', reunion: 'Réunion', evenement: 'Événement', formation: 'Formation / atelier', resultats: 'Résultats', bienvenue: 'Bienvenue / félicitations', petite_annonce: 'Petite annonce' };
const nl2br = (t) => esc(t).replace(/\n/g, '<br>');

async function viewTeam(v) {
  const mgr = (NAV_ROLE || ME.user.role) !== 'employee';
  const admin = (NAV_ROLE || ME.user.role) === 'admin';
  const [posts, sites, st] = await Promise.all([api('GET', '/api/posts'), mgr ? api('GET', '/api/sites') : [], api('GET', '/api/posts/settings')]);
  const canPost = mgr || st.posts_policy !== 'off';
  const kinds = POST_KINDS;
  const pending = posts.filter((p) => p.status === 'pending');
  v.innerHTML = `${commTabs('fil')}
    ${admin ? `<div class="card row" style="justify-content:space-between"><span class="small">Annonces des salariés :</span>
      <select id="ppol" style="width:auto;margin:0">${[['moderated', 'autorisées, validées par un responsable avant publication'], ['free', 'autorisées, publiées directement'], ['off', 'désactivées (seuls les responsables publient)']]
        .map(([k, l]) => `<option value="${k}" ${st.posts_policy === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>` : ''}
    ${canPost ? `<div class="card"><details ${mgr ? '' : ''}><summary><strong>${mgr ? 'Nouvelle publication' : 'Publier une annonce'}</strong> <small class="muted">${Object.values(POST_KINDS).join(', ').toLowerCase()}${!mgr && st.posts_policy === 'moderated' ? ' — publiée après validation d\'un responsable' : ''}</small></summary>
      <form id="pf2"><div class="grid">
      <label>Type<select name="kind">${Object.entries(kinds).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <label>Titre<input name="title" required maxlength="150" placeholder="Pot de départ, covoiturage, sortie d'équipe…"></label>
      ${mgr ? `<label>Pour<select name="site_id" data-allow-empty="1"><option value="">Toute l'équipe</option>${sites.map((x) => `<option value="${x.id}">Site ${esc(x.name)}</option>`).join('')}</select></label>` : ''}
      <label>Date et heure (réunion, événement)<input type="datetime-local" name="event_at"></label>
      <label>Lieu<input name="location" maxlength="150"></label></div>
      <label>Message<textarea name="body" rows="4" required maxlength="5000"></textarea></label>
      ${mgr ? `<div class="row small"><label><input type="checkbox" name="ack_required" style="width:auto"> Information importante : demander « J'ai pris connaissance »</label>
        <label><input type="checkbox" name="pinned" style="width:auto"> Épingler en haut</label></div>` : ''}
      <button type="submit">${mgr || st.posts_policy === 'free' ? 'Publier' : 'Envoyer pour validation'}</button></form></details></div>` : ''}
    ${mgr && pending.length ? `<h2>À valider (${pending.length})</h2>${pending.map((p) => postCard(p, mgr)).join('')}<h2>Publiées</h2>` : ''}
    <div id="feed">${posts.filter((p) => !(mgr && p.status === 'pending')).map((p) => postCard(p, mgr)).join('') || '<div class="card muted">Aucune publication pour le moment.</div>'}</div>`;
  $('#ppol')?.addEventListener('change', async (ev) => { await api('PUT', '/api/posts/settings', { posts_policy: ev.target.value }); toast('Choix enregistré'); });
  if (canPost) onSubmit($('#pf2'), async (d) => {
    d.site_id = d.site_id ? Number(d.site_id) : null;
    const r = await api('POST', '/api/posts', d);
    toast(r.status === 'pending' ? 'Annonce envoyée : elle sera visible après validation' : 'Publié'); viewTeam(v);
  });
  v.querySelectorAll('[data-ack]').forEach((b) => b.addEventListener('click', async () => { await api('POST', `/api/posts/${b.dataset.ack}/ack`); toast('Merci, c\'est noté'); viewTeam(v); }));
  v.querySelectorAll('[data-approve]').forEach((b) => b.addEventListener('click', async () => { await api('POST', `/api/posts/${b.dataset.approve}/approve`); toast('Annonce publiée'); viewTeam(v); }));
  v.querySelectorAll('[data-rsvp]').forEach((b) => b.addEventListener('click', async () => {
    await api('POST', `/api/posts/${b.dataset.rsvp}/rsvp`, { answer: b.dataset.a || null });
    toast(b.dataset.a === 'yes' ? 'Vous participez : pensez à l\'ajouter à votre agenda' : b.dataset.a === 'no' ? 'Réponse enregistrée' : 'Réponse retirée'); viewTeam(v);
  }));
  v.querySelectorAll('[data-ics]').forEach((b) => b.addEventListener('click', () => download(`/api/posts/${b.dataset.ics}/event.ics`, 'evenement.ics').catch((e) => toast(e.message))));
  v.querySelectorAll('[data-reads]').forEach((b) => b.addEventListener('click', async () => {
    const list = await api('GET', `/api/posts/${b.dataset.reads}/reads`);
    const box = b.closest('.post').querySelector('.reads');
    box.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Personne</th><th>Lu</th><th>Pris connaissance</th></tr></thead><tbody>
      ${list.map((u) => `<tr><td>${esc(u.name)}</td><td>${u.read_at ? dateTime(u.read_at) : '<span class="pill warn">non</span>'}</td>
        <td>${u.acked_at ? dateTime(u.acked_at) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
  }));
  v.querySelectorAll('[data-com]').forEach((b) => b.addEventListener('click', () => loadComments(v, b.closest('.post'), Number(b.dataset.com))));
  v.querySelectorAll('[data-pdel]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Supprimer cette publication ?')) return; await api('DELETE', `/api/posts/${b.dataset.pdel}`); viewTeam(v);
  }));
}

function postCard(p, mgr) {
  const author = p.author_first ? `${p.author_first} ${p.author_last}` : 'Direction';
  const isEvent = ['evenement', 'reunion', 'formation'].includes(p.kind) && p.status === 'published';
  const r = p.rsvp || { yes: [], no: 0, mine: null };
  return `<div class="card post ${p.pinned ? 'pinned' : ''} ${p.status === 'pending' ? 'pending' : ''}">
    <div class="row" style="justify-content:space-between"><div class="row">
      <span class="pill kind-${p.kind}">${POST_KINDS[p.kind]}</span>${p.pinned ? '<span class="pill">épinglé</span>' : ''}
      ${p.status === 'pending' ? '<span class="pill warn">en attente de validation</span>' : ''}
      ${p.site_name ? `<span class="pill">Site ${esc(p.site_name)}</span>` : ''}${p.ack_required ? '<span class="pill bad">important</span>' : ''}
      ${!p.read_at ? '<span class="pill ok">nouveau</span>' : ''}</div>
      <small class="muted row">${p.author_emp ? avatar(author, null, p.author_emp) : ''}${esc(author)} · ${dateTime(p.created_at + 'Z')}</small></div>
    <h2 style="margin:10px 0 6px;color:var(--text)">${esc(p.title)}</h2>
    ${p.event_at || p.location ? `<p class="small" style="margin:0 0 8px">${ICO.cal} <strong>${p.event_at ? new Date(p.event_at).toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short' }) : ''}</strong>${p.location ? ` — ${ICO.pin} ${esc(p.location)}` : ''}</p>` : ''}
    <p style="margin:0">${nl2br(p.body)}</p>
    ${isEvent ? `<div class="rsvp"><span class="small"><strong>Vous participez ?</strong></span>
      <button type="button" class="small ${r.mine === 'yes' ? '' : 'ghost'}" data-rsvp="${p.id}" data-a="${r.mine === 'yes' ? '' : 'yes'}">✓ Je participe</button>
      <button type="button" class="small ${r.mine === 'no' ? '' : 'ghost'}" data-rsvp="${p.id}" data-a="${r.mine === 'no' ? '' : 'no'}">✗ Je ne participe pas</button>
      ${p.event_at ? `<button type="button" class="small ghost" data-ics="${p.id}" title="Fichier à ouvrir avec Google Agenda, Outlook ou l'iPhone">${ICO.cal} Ajouter à mon agenda</button>` : ''}
      <small class="muted">${r.yes.length} participant(s)${r.yes.length ? ` : ${esc(r.yes.slice(0, 8).join(', '))}${r.yes.length > 8 ? '…' : ''}` : ''}${r.no ? ` · ${r.no} ne participe(nt) pas` : ''}</small></div>` : ''}
    <div class="row" style="margin-top:12px;justify-content:space-between"><div class="row">
      ${p.ack_required && !p.acked_at ? `<button data-ack="${p.id}">J'ai pris connaissance</button>` : ''}
      ${p.ack_required && p.acked_at ? `<span class="pill ok">pris connaissance le ${dateTime(p.acked_at)}</span>` : ''}
      ${p.status === 'published' ? `<button class="ghost" data-com="${p.id}">Commentaires (${p.comments})</button>` : ''}</div>
      <div class="row">${mgr && p.status === 'pending' ? `<button data-approve="${p.id}">Valider et publier</button>` : ''}
        ${mgr && p.status === 'published' ? `<button class="ghost" data-reads="${p.id}">Lu par ${p.read_count}/${p.audience}${p.ack_required ? ` · pris connaissance ${p.ack_count}/${p.audience}` : ''}</button>` : ''}
        ${mgr || p.mine ? `<button class="ghost" data-pdel="${p.id}">${mgr && p.status === 'pending' && !p.mine ? 'Refuser' : 'Supprimer'}</button>` : ''}</div></div>
    <div class="reads"></div><div class="comments"></div></div>`;
}

async function loadComments(v, card, id) {
  const list = await api('GET', `/api/posts/${id}/comments`);
  const box = card.querySelector('.comments');
  box.innerHTML = `${list.map((c) => `<div class="comment"><strong>${esc(c.first_name || '')} ${esc(c.last_name || '')}</strong>
      <small class="muted">${dateTime(c.created_at + 'Z')}</small>${c.user_id === ME.user.id || (NAV_ROLE || ME.user.role) === 'admin' ? ` <button class="ghost tiny" data-cdel="${c.id}">supprimer</button>` : ''}
      <div>${nl2br(c.body)}</div></div>`).join('')}
    <form class="row cform"><input name="body" maxlength="1000" placeholder="Écrire un commentaire…" required style="flex:1"><button type="submit">Envoyer</button></form>`;
  onSubmit(box.querySelector('.cform'), async (d) => { await api('POST', `/api/posts/${id}/comments`, d); loadComments(v, card, id); });
  box.querySelectorAll('[data-cdel]').forEach((b) => b.addEventListener('click', async () => { await api('DELETE', `/api/posts/${id}/comments/${b.dataset.cdel}`); loadComments(v, card, id); }));
}

// ---------------- Mon temps ----------------
let MT = { key: null, week: null, month: null }; // semaine et mois affichés dans « Mon temps »
// ---------------- Temps des salariés (administration) : séparé de « Mon temps », qui reste personnel ----------------
let TT_PERIOD = null;
async function viewTeamTime(v, period = TT_PERIOD || currentPeriod()) {
  TT_PERIOD = period;
  const d = await api('GET', `/api/variables?period=${period}`);
  const rcc = d.overtime_mode === 'rcc';
  const abs = (r) => [['cp_days', 'CP'], ['maladie_days', 'maladie'], ['sans_solde_days', 'sans solde'], ['recup_days', 'récup.'], ['autre_days', 'autre']].filter(([k]) => r[k]).map(([k, l]) => `${num(r[k])} j ${l}`).join(', ');
  const total = (k) => Math.round(d.rows.reduce((a, r) => a + (r[k] || 0), 0) * 100) / 100;
  v.innerHTML = `<h1>Temps des salariés</h1>${timeTabs('temps')}
    <div class="card row" style="justify-content:space-between"><label style="margin:0">Mois de paie<input type="month" id="ttper" value="${period}" style="width:auto"></label>
      <span class="small muted">Période du ${fr(d.start)} au ${fr(d.end)}. Votre propre temps reste dans « Mon espace salarié › Mon temps ».</span></div>
    <div class="grid att-kpis">
      <div class="card"><div class="muted small">Heures travaillées</div><div class="kpi">${num(total('hours_worked'))} h</div></div>
      <div class="card"><div class="muted small">${rcc ? 'Repos compensateur acquis' : 'Heures supplémentaires'}</div><div class="kpi">${rcc ? `${num(total('rcc_credit_hours'))} h` : `${num(total('overtime_25') + total('overtime_50'))} h`}</div>${rcc ? '' : `<div class="small muted">${num(total('overtime_25'))} h à 25 % · ${num(total('overtime_50'))} h à 50 %</div>`}</div>
      <div class="card"><div class="muted small">Heures complémentaires</div><div class="kpi">${num(total('complementary_1') + total('complementary_2'))} h</div></div>
      <div class="card"><div class="muted small">Anomalies de badgeage</div><div class="kpi" style="color:${total('anomalies') ? 'var(--danger)' : 'var(--ok)'}">${total('anomalies')}</div></div>
    </div>
    <div class="card"><div class="table-wrap"><table id="ttt"><thead><tr><th>Salarié</th><th>Contrat</th><th class="num">Heures</th><th class="num">${rcc ? 'Repos acquis' : 'HS 25 / 50 %'}</th><th class="num">H. compl.</th><th>Absences</th><th class="num">Anomalies</th><th></th></tr></thead><tbody>
      ${d.rows.map((r) => `<tr data-emp="${r.employee_id}" data-type="${esc(r.contract_type || '')}" data-status="${r.anomalies ? 'anomalie' : 'ok'}" data-name="${esc(r.name)}">
        <td><strong>${esc(r.name)}</strong></td><td>${esc(CONTRACTS[r.contract_type] || r.contract_type || '')}</td><td class="num">${num(r.hours_worked)} h</td>
        <td class="num">${rcc ? `${num(r.rcc_credit_hours)} h` : `${num(r.overtime_25)} / ${num(r.overtime_50)}`}</td><td class="num">${num((r.complementary_1 || 0) + (r.complementary_2 || 0))}</td>
        <td class="small">${abs(r) || '—'}</td><td class="num">${r.anomalies ? `<span class="pill bad">${r.anomalies}</span>` : '—'}</td>
        <td><button type="button" class="ghost small" data-ttd="${r.employee_id}">Détail</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted">Aucun salarié.</td></tr>'}</tbody></table></div>
      <p class="small muted">Calculé à partir du badgeage, du planning et des absences validées. « Détail » ouvre les semaines, les badgeages et, pour l'administrateur, l'ajustement du compteur de repos.</p></div>`;
  $('#ttper').addEventListener('change', (ev) => viewTeamTime(v, ev.target.value));
  tableFilters($('#ttt'), { name: 'temps-salaries', types: CONTRACTS, typeLabel: 'Tous les contrats', statuses: { anomalie: 'Avec anomalies', ok: 'Sans anomalie' }, period: false });
  v.querySelectorAll('[data-ttd]').forEach((b) => b.addEventListener('click', () => { viewMyTime(v, b.dataset.ttd); window.scrollTo(0, 0); }));
}

async function viewMyTime(v, employeeId) {
  const key = String(employeeId || 'moi');
  if (MT.key !== key) MT = { key, week: today(), month: today().slice(0, 7) };
  const qs = employeeId ? `employee_id=${employeeId}&` : '';
  const mStart = `${MT.month}-01`, mEnd = (() => { const [y, m] = MT.month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); })();
  const mTo = mEnd > today() ? today() : mEnd;
  const [ts, punches, rcc, att] = await Promise.all([api('GET', `/api/timesheet?${qs}from=${mStart}&to=${mTo}`), api('GET', `/api/punches?${qs}from=${mStart}&to=${mTo}`),
    api('GET', `/api/rcc?${qs}`), api('GET', `/api/attendance?${qs}week=${MT.week}`)]);
  const row = att.rows[0];
  const monthLabel2 = new Date(mStart + 'T12:00:00Z').toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  const tot = (k) => Math.round(ts.weeks.reduce((a, w) => a + (w[k] || 0), 0) * 100) / 100;
  const canFix = Boolean(employeeId) && ['admin', 'manager'].includes(ME.user.role);
  v.innerHTML = `${employeeId ? `<p><a href="${location.hash === '#/ecarts' ? '#/ecarts' : '#/temps-salaries'}" class="small" data-ttback="1">‹ Retour</a></p>` : ''}<h1>${employeeId ? `Temps de ${esc(row?.employee.first_name || '')} ${esc(row?.employee.last_name || '')}` : 'Mon temps de travail'}</h1>
    <div class="grid">
      ${rcc.overtime_mode === 'rcc' ? `<div class="card"><div class="muted small">Compteur repos compensateur</div>
        <div class="kpi" style="color:${rcc.balance_minutes < 0 ? 'var(--danger)' : 'var(--ok)'}">${rcc.balance_minutes < 0 ? '−' : ''}${hhmm(Math.abs(rcc.balance_minutes))}</div>
        <div class="small muted">${rcc.pending_minutes ? `dont ${hhmm(rcc.pending_minutes)} demandées en récupération · ` : ''}Le compteur se cumule semaine après semaine, moins les récupérations prises${rcc.cap_hours ? `, dans la limite de ${num(rcc.cap_hours)} h converties par an (<strong>${num(rcc.converted_year_hours)} h</strong> cette année, les suivantes seront payées)` : ''}.</div>
        <details class="small"><summary>Comment est-il calculé ?</summary>${rcc.equivalence === 'simple'
          ? '<p>Accord d\'entreprise « heure pour heure » : 1 heure supplémentaire = 1 heure de repos. La majoration (25 % ou 50 %) n\'est pas perdue : elle est payée sur le bulletin.</p>'
          : rcc.equivalence === 'annualise' ? '<p>Temps de travail annualisé (accord d\'entreprise) : chaque heure au-delà de votre horaire de la semaine se récupère heure pour heure. Au-delà de 1 607 h dans l\'année (au prorata de votre contrat), les heures deviennent des heures supplémentaires payées.</p>'
          : rcc.equivalence === 'accord' ? `<p>Accord d'entreprise : chaque heure supplémentaire donne 1 h de repos majorée de ${rcc.rate} %, soit ${hhmm(Math.round(60 * (1 + rcc.rate / 100)))} de repos.</p>`
          : '<p>Chaque heure au-delà de 35 h dans la semaine est une heure supplémentaire. La loi la majore de 25 % (de la 36<sup>e</sup> à la 43<sup>e</sup> heure) puis de 50 %. Quand elle est remplacée par du repos au lieu d\'être payée, le repos doit valoir autant que le paiement majoré : 1 h à 25 % = 1 h 15 de repos, 1 h à 50 % = 1 h 30 (article L3121-28 du Code du travail).</p>'}
          ${rcc.adjustments.length ? `<p>Ajustements du service RH :</p>${rcc.adjustments.map((a) => `<div>${fr(a.date)} : ${hmSigned(a.minutes)} — ${esc(a.note)}</div>`).join('')}` : ''}</details>
        ${!employeeId && rcc.balance_minutes - (rcc.pending_minutes || 0) > 0 ? '<button type="button" id="askrcc" style="margin-top:12px">Poser une récupération</button>' : ''}</div>` : ''}
      ${row ? `<div class="card"><div class="muted small">Cette semaine</div><div class="kpi">${hhmm(row.actual_minutes)}</div>
        <div class="small muted">prévu ${hhmm(row.planned_minutes)}${row.absence_minutes ? ` · absences ${hhmm(row.absence_minutes)}` : ''} · contrat ${hhmm(Math.round(row.employee.weekly_hours * 60))}${row.days.some((d) => d.live_since) ? ' · journée en cours' : ''}</div></div>` : ''}
      <div class="card"><div class="muted small">${esc(monthLabel2.charAt(0).toUpperCase() + monthLabel2.slice(1))}</div><div class="kpi">${num(tot('hours'))} h</div>
        <div class="small muted">${tot('overtime25') || tot('overtime50') ? `heures sup : ${num(tot('overtime25'))} h à 25 %, ${num(tot('overtime50'))} h à 50 %` : tot('complementary') ? `heures complémentaires : ${num(tot('complementary'))} h` : 'aucune heure supplémentaire'}</div></div>
    </div>
    ${ts.anomalies.length ? `<div class="card"><h2>À régulariser (${ts.anomalies.length})</h2>${ts.anomalies.map((a) => `<div class="alert medium row" style="justify-content:space-between"><span>${esc(a.issue)}<small>${dateTime(a.ts)}</small></span>${canFix ? `<button type="button" class="ghost small" data-fix="${esc(a.ts)}" data-fixtype="${/sans sortie/.test(a.issue) ? 'out' : 'in'}">Corriger</button>` : ''}</div>`).join('')}
      <p class="small muted">${canFix ? '« Corriger » ajoute le badgeage oublié (heure et motif). La correction est tracée et visible du salarié.' : 'Un oubli de badgeage se régularise auprès de votre responsable ou du service RH.'}</p></div>` : ''}
    ${canFix ? `<details class="card" id="fixbox"><summary><strong>Ajouter un badgeage oublié</strong></summary><form id="fixf" class="grid" style="margin-top:12px">
      <label>Jour<input type="date" name="date" required max="${today()}" value="${today()}"></label>
      <label>Heure<input type="time" name="time" required></label>
      <label>Type<select name="type"><option value="in">Arrivée</option><option value="out">Départ</option></select></label>
      <label>Motif<input name="note" required minlength="5" placeholder="Oubli de badgeage signalé par le salarié"></label>
      <div><button type="submit">Ajouter</button></div></form></details>` : ''}
    ${row ? `<div class="card"><div class="row" style="justify-content:space-between"><h2>Prévu / réalisé — semaine du ${fr(att.week)}</h2>
      <span class="row"><button type="button" class="ghost small" id="wkprev">‹ Semaine précédente</button>${att.week < R_weekStart(today()) ? '<button type="button" class="ghost small" id="wknow">Cette semaine</button><button type="button" class="ghost small" id="wknext">Semaine suivante ›</button>' : ''}</span></div>${row.days.every((d) => !d.planned.length) ? '<p class="small muted">Aucun planning publié pour cette semaine : les heures badgées sont comparées au contrat.</p>' : ''}${attendanceDays(row, false)}
      ${row.days.flatMap((d) => d.requests).filter((r) => r.status === 'to_justify').length && !employeeId ? '<p class="small">Des retards ou dépassements attendent votre justification : rendez-vous sur « Badger ».</p>' : ''}</div>` : ''}
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Historique : ${esc(monthLabel2)}</h2>
      <span class="row"><input type="month" id="mtmonth" value="${MT.month}" max="${today().slice(0, 7)}" style="width:auto"><button type="button" class="ghost small" id="mtcsv">Exporter le mois (CSV)</button></span></div>
      <p class="small muted">Semaines rattachées au mois selon leur dimanche.</p>
      <div class="table-wrap"><table>
      <thead><tr><th>Semaine du</th><th class="num">Heures</th><th class="num">HS 25 %</th><th class="num">HS 50 %</th><th class="num">H. complémentaires</th></tr></thead>
      <tbody>${ts.weeks.map((w) => `<tr><td>${fr(w.week)}</td><td class="num">${num(w.hours)}</td><td class="num">${num(w.overtime25)}</td>
        <td class="num">${num(w.overtime50)}</td><td class="num">${num(w.complementary)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Aucun badgeage</td></tr>'}</tbody>
    </table></div>
    <details style="margin-top:12px"${punches.length && punches.length <= 6 ? ' open' : ''}><summary><strong>Badgeages du mois (${punches.length})</strong></summary><div class="table-wrap"><table>
      <thead><tr><th>Date</th><th>Type</th><th>Site</th><th>Contrôle</th></tr></thead>
      <tbody>${punches.slice().reverse().map((p) => `<tr><td>${dateTime(p.ts)}</td><td>${p.type === 'in' ? 'Arrivée' : 'Départ'}</td>
        <td>${esc(p.site_name || '—')}</td><td>${p.source === 'correction' ? `<span class="pill">corrigé</span> <span class="small muted">${esc(p.note)}</span>`
          : p.in_zone ? (p.place_label ? placeOf(p) : `<span class="pill ok">sur site</span>${placeOf(p)}${p.other_site ? ' <span class="pill warn">autre site</span>' : ''}`) : `<span class="pill warn">hors zone${p.distance_m != null ? ` (${p.distance_m} m)` : ''}</span>`}</td></tr>`).join('')}</tbody>
    </table></div></details></div>
    ${employeeId && ME.user.role === 'admin' && rcc.overtime_mode === 'rcc' ? `<details class="card"><summary><strong>Ajuster le compteur</strong> <span class="small muted">${rcc.adjustments.length ? `${rcc.adjustments.length} ajustement(s)` : 'reprise de solde, régularisation'}</span></summary><form id="adj" class="grid" style="margin-top:12px">
      <label>Minutes (négatif pour retirer)<input type="number" name="minutes" required step="1"></label>
      <label>Motif<input name="note" required minlength="3" placeholder="Reprise du solde, régularisation…"></label><div><button type="submit">Enregistrer</button></div></form>
      <p class="small muted">Ajoutez des heures (reprise d'un solde, jour offert prévu par un accord), retirez-en (heures déjà payées) ou annulez un ajustement saisi par erreur. Chaque opération est tracée.</p>
      ${rcc.adjustments.map((a) => `<div class="small row">${fr(a.date)} : <strong>${hmSigned(a.minutes)}</strong> — ${esc(a.note)} <button type="button" class="linkbtn" data-adjdel="${a.id}">annuler</button></div>`).join('')}</details>` : ''}`;
  const go = (w) => { MT.week = w; viewMyTime(v, employeeId); };
  v.querySelectorAll('[data-fix]').forEach((b) => b.addEventListener('click', () => {
    const f = $('#fixf'), d = new Date(b.dataset.fix);
    const loc = new Date(d.getTime() + 4 * 3600000).toISOString(); // heure de La Réunion
    f.date.value = loc.slice(0, 10); f.type.value = b.dataset.fixtype; f.time.value = '';
    $('#fixbox').open = true; f.time.focus(); $('#fixbox').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));
  if ($('#fixf')) onSubmit($('#fixf'), async (d) => {
    await api('POST', '/api/punches/correction', { employee_id: Number(employeeId), type: d.type, ts: `${d.date}T${d.time}:00+04:00`, note: d.note });
    toast('Badgeage ajouté'); viewMyTime(v, employeeId);
  });
  $('#wkprev')?.addEventListener('click', () => go(R_addDays(att.week, -7)));
  $('#wknext')?.addEventListener('click', () => go(R_addDays(att.week, 7)));
  $('#wknow')?.addEventListener('click', () => go(today()));
  v.querySelector('[data-ttback]')?.addEventListener('click', (ev) => { if (location.hash === ev.target.getAttribute('href')) { ev.preventDefault(); router(); } });
  $('#askrcc')?.addEventListener('click', () => { LEAVE_PRESET = 'RECUP'; location.hash = '#/conges'; });
  $('#mtmonth').addEventListener('change', (ev) => { if (ev.target.value) { MT.month = ev.target.value; viewMyTime(v, employeeId); } });
  $('#mtcsv').addEventListener('click', () => {
    const cell = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
    const lines = [['Semaine du', 'Heures', 'HS 25 %', 'HS 50 %', 'Heures complémentaires'].map(cell).join(';'),
      ...ts.weeks.map((w) => [fr(w.week), num(w.hours), num(w.overtime25), num(w.overtime50), num(w.complementary)].map(cell).join(';')), '',
      ['Date et heure', 'Type', 'Site', 'Contrôle'].map(cell).join(';'),
      ...punches.map((p) => [dateTime(p.ts), p.type === 'in' ? 'Arrivée' : 'Départ', p.site_name || p.place_label || '', p.source === 'correction' ? `corrigé : ${p.note || ''}` : p.in_zone ? 'sur site' : 'hors zone'].map(cell).join(';'))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `temps-${MT.month}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  v.querySelectorAll('[data-adjdel]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Annuler cet ajustement du compteur ?')) return;
    await api('DELETE', `/api/rcc/adjust/${b.dataset.adjdel}`); toast('Ajustement annulé'); viewMyTime(v, employeeId);
  }));
  if ($('#adj')) onSubmit($('#adj'), async (d) => { await api('POST', '/api/rcc/adjust', { employee_id: Number(employeeId), minutes: Math.round(d.minutes), note: d.note }); toast('Compteur ajusté'); viewMyTime(v, employeeId); });
}

const ATT_STATUS = { ok: '<span class="pill ok">conforme</span>', valide: '<span class="pill ok">validé</span>', ecart: '<span class="pill warn">écart</span>',
  a_justifier: '<span class="pill bad">à justifier</span>', repos: '', absence: '<span class="pill">absence</span>',
  a_venir: '<span class="muted small">à venir</span>', en_cours: '<span class="pill">en cours</span>' };

/** Détail jour par jour : prévu, réalisé, écart. */
function attendanceDays(row, mgr) {
  return `<div class="table-wrap"><table class="att"><thead><tr><th>Jour</th><th>Prévu</th><th>Réalisé</th><th class="num">Écart</th><th>Statut</th><th>Demandes</th></tr></thead><tbody>
    ${row.days.filter((d) => d.status !== 'repos' || d.date <= today()).map((d, i) => `<tr class="${d.date === today() ? 'today' : ''}">
      <td>${DAYS[(new Date(d.date + 'T00:00:00Z').getUTCDay() + 6) % 7]} ${d.date.slice(8)}</td>
      <td>${d.status === 'absence' ? `<strong>${esc(LEAVE_TYPES[d.leave] || 'Absence')}</strong>${d.leave_pending ? ' <small class="muted">(déclaré, à valider)</small>' : ''}${d.planned.length ? `<br><small class="muted">prévu ${d.planned.join(', ')}</small>` : ''}`
        : d.planned.join('<br>') || '<span class="muted">—</span>'}</td>
      <td>${[...d.actual, ...(d.live_since ? [`${d.live_since}–<em>en cours</em>`] : [])].join('<br>') || (d.status === 'absence' ? '' : '<span class="muted">—</span>')}${d.break_deducted ? `<br><small class="muted">pause non badgée : −${d.break_deducted} min</small>` : ''}${d.anomaly ? ' <span class="pill warn">oubli ?</span>' : ''}</td>
      <td class="num">${d.diff_minutes != null && (d.planned_minutes || d.actual_minutes) ? `<span class="${Math.abs(d.diff_minutes) > 5 ? (d.diff_minutes > 0 ? 'warn-t' : 'bad-t') : ''}">${hmSigned(d.diff_minutes)}</span>` : ''}</td>
      <td>${ATT_STATUS[d.status]}</td>
      <td style="white-space:normal">${d.requests.map((r) => `<div class="small">${esc(r.label)}${r.minutes ? ` (${hhmm(r.minutes)})` : ''}${r.until_time ? ` jusqu'à ${esc(r.until_time)}` : ''} ${REQ_STATUS[r.status]}${r.reason ? `<br><span class="muted">« ${esc(r.reason)} »</span>` : ''}</div>`).join('')}</td></tr>`).join('')}
  </tbody></table></div>`;
}

// ---------------- Prévu / réalisé (responsables) ----------------
let ATT_WEEK = null;
async function viewAttendance(v) {
  const [data, reqs, props] = await Promise.all([api('GET', `/api/attendance?week=${ATT_WEEK || today()}`), api('GET', '/api/time-requests?status=pending'), api('GET', '/api/shifts/proposals')]);
  ATT_WEEK = data.week;
  const free = data.punch_mode === 'free';
  const monthLbl = monthLabel(data.rows[0]?.month);
  // Samedi et dimanche affichés seulement s'ils sont travaillés
  const shown = [0, 1, 2, 3, 4, 5, 6].filter((i) => i < 5 || data.rows.some((r) => r.days[i].planned_minutes || r.days[i].actual_minutes));
  // Synthèse de la semaine et état de chaque salarié (pour les filtres)
  const stateOf = (r) => (r.to_justify ? 'a_justifier' : r.to_validate ? 'a_valider' : (r.punch_mode || data.punch_mode) === 'free' && !r.month_validated ? 'a_valider_mois' : 'a_jour');
  const sum = (k) => data.rows.reduce((a, r) => a + (r[k] || 0), 0);
  const nbState = (st) => data.rows.filter((r) => stateOf(r) === st).length;
  const gap = sum('actual_minutes') - sum('planned_minutes');
  v.innerHTML = `<h1>Temps des salariés</h1>${timeTabs('ecarts')}
    <div class="card"><h2>Demandes en attente (${reqs.length})</h2>
      ${reqs.map((r) => `<div class="alert low row" style="justify-content:space-between"><div><strong>${pn(r)}</strong> — ${esc(r.label)}
        ${r.minutes ? `(${hhmm(r.minutes)})` : ''}${r.until_time ? ` jusqu'à ${esc(r.until_time)}` : ''}, le ${fr(r.date)}<small>« ${esc(r.reason || '')} »</small></div>
        <div class="row"><button data-rq="${r.id}" data-s="approved">Accepter</button><button class="ghost" data-rq="${r.id}" data-s="refused">Refuser</button></div></div>`).join('') || '<p class="muted">Aucune demande.</p>'}
      <p class="small muted">Refuser une fin plus tardive déclenche le rappel « allez vous reposer » sur le téléphone du salarié à l'heure prévue.</p></div>
    ${props.length ? `<div class="card"><h2>Créneaux ajoutés par les salariés (${props.length})</h2>
      ${props.map((p) => `<div class="alert low row" style="justify-content:space-between"><div><strong>${pn(p)}</strong> ${p.informed ? '<span class="pill">pour information</span>' : '<span class="pill warn">demande</span>'} — ${esc(p.label || '')}, le ${fr(p.date)} de ${p.start_time} à ${p.end_time}
        <small>${p.address ? `${ICO.pin} ${esc(p.address)} ` : ''}${goLinks(p)}</small></div>
        <div class="row">${p.informed ? `<button data-seen="${p.id}">Vu</button><button class="ghost" data-pr="${p.id}">Retirer du planning</button>` : `<button data-pa="${p.id}">Accepter</button><button class="ghost" data-pr="${p.id}">Refuser</button>`}</div></div>`).join('')}
      <p class="small muted">Accepté, le créneau compte comme temps de travail ; le salarié badge sur le lieu indiqué. Vérifiez le planning : au-delà de 10 h dans la journée, un accord collectif est nécessaire.</p></div>` : ''}
    <div class="card row" style="justify-content:space-between">
      <div class="row"><button class="ghost" id="prev" aria-label="Semaine précédente">◀</button><strong>Semaine du ${fr(data.week)} au ${fr(addDaysStr(data.week, 6))}</strong>
        <button class="ghost" id="next" aria-label="Semaine suivante">▶</button><button class="ghost" id="now">Aujourd'hui</button></div>
      <span class="small muted">Mode : <strong>${ME.company.punch_both ? 'selon le salarié (planning libre ou validation)' : free ? 'planning libre, validé en fin de mois' : 'validation de chaque écart'}</strong> · tolérance ${data.tolerance} min · heures sup ${data.overtime_mode === 'rcc' ? 'en repos compensateur' : 'payées'}</span></div>
    <div class="grid att-kpis">
      <div class="card"><div class="muted small">Prévu cette semaine</div><div class="kpi">${hhmm(sum('planned_minutes'))}</div></div>
      <div class="card"><div class="muted small">Réalisé (badgé)</div><div class="kpi">${hhmm(sum('actual_minutes'))}</div><div class="small ${Math.abs(gap) >= 60 ? 'warn-t' : 'muted'}">écart ${hmSigned(gap)}</div></div>
      <div class="card"><div class="muted small">À valider</div><div class="kpi" style="color:${nbState('a_valider') ? 'var(--danger)' : 'var(--ok)'}">${nbState('a_valider')}</div><div class="small muted">salarié(s) avec des écarts</div></div>
      <div class="card"><div class="muted small">En attente de justification</div><div class="kpi">${nbState('a_justifier')}</div><div class="small muted">par le salarié</div></div>
    </div>
    <div class="card"><div class="att-legend small"><span class="attc ok">à l'heure</span><span class="attc ecart">écart à valider</span><span class="attc a_justifier">à justifier</span><span class="attc absence">absent</span><span class="attc valide">validé</span></div>
      <div class="table-wrap"><table class="att-grid" id="attt"><thead><tr><th>Salarié</th>
      ${shown.map((i) => `<th>${DAYS[i]} ${addDaysStr(data.week, i).slice(8)}</th>`).join('')}<th class="num">Semaine</th>${data.overtime_mode === 'rcc' ? '<th class="num">Compteur</th>' : ''}<th></th></tr></thead>
      <tbody>${data.rows.map((r) => `<tr data-emp="${r.employee.id}" data-status="${stateOf(r)}" data-name="${esc(`${r.employee.last_name} ${r.employee.first_name}`)}"><td class="who"><a href="#" data-emp="${r.employee.id}"><strong>${pn(r.employee)}</strong></a></td>
        ${r.days.filter((d, i) => shown.includes(i)).map((d) => `<td class="attc ${d.status}">${d.planned.length ? `<small>P ${d.planned.join(', ')}</small>` : ''}${d.actual.length ? `<small>R ${d.actual.join(', ')}</small>` : ''}${d.break_deducted ? `<small>pause −${d.break_deducted} min</small>` : ''}
          ${d.leave ? '<small>absent</small>' : ''}${d.diff_minutes != null && (d.planned_minutes || d.actual_minutes) ? `<b>${hmSigned(d.diff_minutes)}</b>` : ''}${d.status === 'a_justifier' ? '<small class="bad-t">à justifier</small>' : ''}</td>`).join('')}
        <td class="num">${hhmm(r.actual_minutes)}<small class="muted" style="display:block">/ ${hhmm(r.planned_minutes)}</small></td>
        ${data.overtime_mode === 'rcc' ? `<td class="num">${r.rcc_balance_minutes < 0 ? '−' : ''}${hhmm(Math.abs(r.rcc_balance_minutes || 0))}</td>` : ''}
        <td>${(r.punch_mode || data.punch_mode) === 'free' ? (r.month_validated ? `<span class="pill ok">${esc(monthLbl)} validé</span>` : `<button class="ghost small" data-vm="${r.employee.id}" data-ref="${r.month}" title="Valider ${esc(monthLbl)}">Valider le mois</button>`)
          : r.to_validate ? `<button class="ghost small" data-vd="${r.employee.id}">Valider (${r.to_validate})</button>` : r.to_justify ? '<span class="pill bad">attend justification</span>' : '<span class="pill ok">à jour</span>'}</td></tr>`).join('')}</tbody>
    </table></div><p class="notice">P = prévu au planning publié, R = réalisé (badgé). L'écart compare les heures travaillées aux heures prévues, pauses déduites. Un retard ou un départ tardif sans accord doit être justifié par le salarié avant validation.</p></div>`;
  tableFilters($('#attt'), { name: 'prevu-realise', statuses: { a_valider: 'Écarts à valider', a_justifier: 'À justifier par le salarié', a_valider_mois: 'Mois à valider (planning libre)', a_jour: 'À jour' }, period: false });
  const go = (w) => { ATT_WEEK = w; viewAttendance(v); };
  $('#prev').addEventListener('click', () => go(addDaysStr(data.week, -7)));
  $('#next').addEventListener('click', () => go(addDaysStr(data.week, 7)));
  $('#now').addEventListener('click', () => go(today()));
  v.querySelectorAll('a[data-emp]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); viewMyTime(v, a.dataset.emp); }));
  v.querySelectorAll('[data-rq]').forEach((b) => b.addEventListener('click', async () => {
    const note = b.dataset.s === 'refused' ? prompt('Motif du refus (facultatif)') : null;
    try { await api('POST', `/api/time-requests/${b.dataset.rq}/decide`, { status: b.dataset.s, note }); router(); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-pa]').forEach((b) => b.addEventListener('click', async () => { try { await api('POST', `/api/shifts/${b.dataset.pa}/approve`); toast('Créneau accepté'); router(); } catch (e) { toast(e.message); } }));
  v.querySelectorAll('[data-seen]').forEach((b) => b.addEventListener('click', async () => { try { await api('POST', `/api/shifts/${b.dataset.seen}/seen`); router(); } catch (e) { toast(e.message); } }));
  v.querySelectorAll('[data-pr]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Refuser et supprimer ce créneau proposé ?')) return; try { await api('DELETE', `/api/shifts/${b.dataset.pr}`); router(); } catch (e) { toast(e.message); } }));
  const validate = async (items) => { try { const r = await api('POST', '/api/attendance/validate', { items }); toast(`${r.validated} validation(s) enregistrée(s)`); router(); } catch (e) { toast(e.message); } };
  v.querySelectorAll('[data-vd]').forEach((b) => b.addEventListener('click', () => {
    const r = data.rows.find((x) => x.employee.id === Number(b.dataset.vd));
    validate(r.days.filter((d) => d.status === 'ecart').map((d) => ({ employee_id: r.employee.id, scope: 'day', ref: d.date })));
  }));
  v.querySelectorAll('[data-vm]').forEach((b) => b.addEventListener('click', () => {
    if (confirm(`Valider tout le temps de ${b.closest('tr').querySelector('.who').textContent.trim()} pour ${monthLbl} ?`)) validate([{ employee_id: Number(b.dataset.vm), scope: 'month', ref: b.dataset.ref }]);
  }));
}

// ---------------- Organigramme ----------------
let ORG_EDIT = false;
let ORG_VIEW = (() => { try { return localStorage.getItem('zotrh-org-view') || 'grid'; } catch { return 'grid'; } })();
const ORG_LEVELS = { direction: 'Direction', responsable: 'Responsable', referent: 'Référent(e)', salarie: 'Salarié(e)' };
/** Vue « services × sites » : structures et services en colonnes, sites en lignes, niveau en couleur. */
function orgGrid(nodes, layout, edit) {
  const dir = nodes.filter((n) => n.org_level === 'direction');
  const rest = nodes.filter((n) => n.org_level !== 'direction');
  const S = layout.structures || {};
  const svcs = [...new Set(rest.map((n) => n.department || 'Autres'))]
    .sort((a, b) => (S[a] || '~').localeCompare(S[b] || '~', 'fr') || (a === 'Autres') - (b === 'Autres') || a.localeCompare(b, 'fr'));
  const sites = [...layout.sites.filter((s) => rest.some((n) => n.site_id === s.id)), ...(rest.some((n) => !n.site_id) ? [{ id: null, name: 'Sans site' }] : [])];
  const order = { responsable: 0, referent: 1, salarie: 2 };
  const card = (n) => `<div class="og-card lvl-${n.org_level}" data-oid="${n.id}" ${edit ? 'role="button" tabindex="0"' : ''} title="${esc([n.job_title, n.phone, n.email].filter(Boolean).join(' · '))}">
    <strong>${pn(n)}</strong><span>${esc(n.job_title || '')}</span></div>`;
  const groups = []; for (const s of svcs) { const st = S[s] || ''; if (groups.length && groups.at(-1).st === st) groups.at(-1).n++; else groups.push({ st, n: 1 }); }
  let col = 2;
  return `<div class="og-wrap"><div class="og" style="grid-template-columns: 130px repeat(${svcs.length}, minmax(175px, 1fr))">
    ${dir.length ? `<div class="og-dir" style="grid-column: 2 / span ${svcs.length}">${dir.map((n) => `<div class="og-card lvl-direction" data-oid="${n.id}">${`<strong>${pn(n)}</strong><span>${esc(n.job_title || 'Direction')}</span>`}</div>`).join('')}</div>` : ''}
    ${groups.some((g) => g.st) ? groups.map((g) => { const html = `<div class="og-struct ${g.st ? '' : 'empty'}" style="grid-column: ${col} / span ${g.n}">${esc(g.st)}</div>`; col += g.n; return html; }).join('') : ''}
    <div class="og-corner"></div>${svcs.map((s) => `<div class="og-svc">${esc(s)}</div>`).join('')}
    ${sites.map((st) => `<div class="og-site">${esc(st.name)}${st.siret ? `<small>SIRET ${esc(String(st.siret).replace(/(\d{3})(\d{3})(\d{3})(\d{5})/, '$1 $2 $3 $4'))}</small>` : ''}</div>${svcs.map((s) => `<div class="og-cell">${rest.filter((n) => (n.site_id || null) === st.id && (n.department || 'Autres') === s)
      .sort((a, b) => order[a.org_level] - order[b.org_level] || a.last_name.localeCompare(b.last_name, 'fr')).map(card).join('')}</div>`).join('')}`).join('')}
  </div></div>
  <div class="og-legend"><span><i class="lvl-responsable"></i>Responsable</span><span><i class="lvl-referent"></i>Référent(e)</span><span><i class="lvl-salarie"></i>Salarié(e)</span><span><i class="lvl-direction"></i>Direction</span>
    <small class="muted">Service, site et niveau se règlent pour chaque personne${edit ? ' en cliquant sur sa carte' : ' (administrateur)'}.</small></div>`;
}

/** Vue « par établissement » : un bloc par site (avec son SIRET), les personnes rangées par niveau, côte à côte. */
function orgEtab(all, layout, edit) {
  // Direction sans site (gérant) : en tête, au-dessus des établissements
  const top = all.filter((n) => n.org_level === 'direction' && !n.site_id), nodes = all.filter((n) => !top.includes(n));
  const fmt = (x) => String(x || '').replace(/(\d{3})(\d{3})(\d{3})(\d{5})/, '$1 $2 $3 $4');
  const sites = [...layout.sites.filter((s) => nodes.some((n) => n.site_id === s.id)), ...(nodes.some((n) => !n.site_id) ? [{ id: null, name: 'Sans site', siret: null }] : [])];
  const mgr = (n) => all.find((x) => x.id === n.manager_id);
  const card = (n) => `<div class="oe-card ol-${n.org_level}" data-oid="${n.id}" ${edit ? 'role="button" tabindex="0"' : ''}>${avatar(`${n.first_name} ${n.last_name}`, null, n.id)}
    <span><strong>${pn(n)}</strong><small>${esc(n.job_title || '')}${n.department ? ` · ${esc(n.department)}` : ''}</small>${mgr(n) ? `<small class="muted">↳ ${pn(mgr(n))}</small>` : ''}</span></div>`;
  return (top.length ? `<section class="oe-site"><h3>Direction</h3><div class="oe-row">${top.map((n) => card(n)).join('')}</div></section>` : '') + sites.map((st) => {
    const here = nodes.filter((n) => (n.site_id || null) === st.id);
    return `<section class="oe-site"><h3>${ICO.pin} ${esc(st.name)} <small class="muted">${here.length} personne(s)${st.siret ? ` · SIRET ${esc(fmt(st.siret))}` : ''}</small></h3>
      ${(() => { const dir = here.filter((n) => n.org_level === 'direction'); const rest = here.filter((n) => n.org_level !== 'direction');
        const svcs = [...new Set(rest.map((n) => n.department || 'Autres'))].sort((a, b) => (a === 'Autres') - (b === 'Autres') || a.localeCompare(b, 'fr'));
        return `${dir.length ? `<div class="oe-level"><div class="oe-lab">Direction</div><div class="oe-row">${dir.map(card).join('')}</div></div>` : ''}
        <div class="oe-svcs">${svcs.map((sv) => `<div class="oe-svc"><h4>${esc(sv)}</h4><div class="oe-row">${rest.filter((n) => (n.department || 'Autres') === sv).sort((a, b) => LV_ORDER[a.org_level] - LV_ORDER[b.org_level] || a.last_name.localeCompare(b.last_name, 'fr')).map(card).join('')}</div></div>`).join('')}</div>`; })()}</section>`;
  }).join('') || '<p class="muted">Aucun salarié</p>';
}

const LV_ORDER = { direction: 0, responsable: 1, referent: 2, salarie: 3 };
const OV_LABEL = { officiel: 'Organigramme officiel', tree: 'Hiérarchie', grid: 'Services × sites', etab: 'Par établissement' };
let ORG_ZOOM = 1;
async function viewOrg(v) {
  const admin = (NAV_ROLE || ME.user.role) === 'admin';
  const [nodes, layout] = await Promise.all([api('GET', '/api/orgchart'), api('GET', '/api/orgchart-layout')]);
  // Vues proposées : toutes pour l'administrateur (les masquées sont signalées), celles choisies pour l'équipe
  const views = (admin ? ['officiel', 'grid', 'etab'] : layout.views.visible).filter((k) => k !== 'officiel' || ME.company.orgchart_file);
  if (!views.includes(ORG_VIEW)) ORG_VIEW = views.includes(layout.views.default) ? layout.views.default : views[0];
  if (ORG_VIEW === 'officiel' && ORG_EDIT) ORG_EDIT = false;
  const me = nodes.find((n) => n.id === ME.employee?.id);
  const kids = (id) => nodes.filter((n) => n.manager_id === id);
  const edit = admin && ORG_EDIT;
  // Haut de l'arbre : la direction et les personnes qui ont une équipe ; les autres sans responsable sont « à placer »
  const roots = nodes.filter((n) => !n.manager_id && (n.org_level === 'direction' || kids(n.id).length)).sort((a, b) => LV_ORDER[a.org_level] - LV_ORDER[b.org_level]);
  const unplaced = nodes.filter((n) => !n.manager_id && !roots.includes(n));
  // Hiérarchie de haut en bas : les personnes de même niveau côte à côte ; une équipe nombreuse sans sous-équipe est présentée en bloc
  const box = (n) => `<div class="org-card ${n.id === me?.id ? 'me' : ''} ${edit ? 'editable' : ''} ol-${n.org_level}" data-oid="${n.id}" ${edit ? 'draggable="true"' : ''} title="${esc([n.phone, n.email].filter(Boolean).join(' · '))}">
    ${avatar(`${n.first_name} ${n.last_name}`, null, n.id)}<strong>${pn(n)}</strong>
    ${n.job_title ? `<span>${esc(n.job_title)}</span>` : ''}${n.department || n.site_name ? `<small>${esc([n.department, n.site_name].filter(Boolean).join(' · '))}</small>` : ''}</div>`;
  const branch = (n) => { const k = kids(n.id); const leaves = k.length > 4 && k.every((x) => !kids(x.id).length);
    return `<li>${box(n)}${k.length ? `<ul>${leaves ? `<li class="org-leafli"><div class="org-leaves">${k.map(box).join('')}</div></li>` : k.map(branch).join('')}</ul>` : ''}</li>`; };
  const pb = me ? photoBlock(`${me.first_name} ${me.last_name}`, () => viewOrg(v)) : null;
  v.innerHTML = `<h1>Organigramme</h1>
    <div class="card row" style="justify-content:space-between"><span class="muted small">${nodes.length} personne(s) en poste. ${admin ? 'Les recrutements apparaissent dès la création de la fiche, les départs disparaissent à la sortie.' : ''}</span>
      <span class="row"><div class="seg">${views.map((k) => `<button type="button" class="small ${ORG_VIEW === k ? '' : 'ghost'}" data-ov="${k}">${OV_LABEL[k]}${admin && !layout.views.visible.includes(k) ? ' <small>(masqué)</small>' : ''}</button>`).join('')}</div>${admin ? '<button type="button" class="ghost small" id="oviews">Vues visibles…</button>' : ''}
      ${admin ? `<button class="${edit ? '' : 'ghost'}" id="oedit">${edit ? 'Terminer la modification' : 'Modifier l\'organigramme'}</button>` : ''}
<button class="ghost" id="dl">Télécharger (PDF)</button></span></div>
    <div id="orgstage" class="orgstage"><div class="orgtools row"><button type="button" class="ghost small" data-oz="-1" title="Réduire">−</button><span class="small muted" id="ozlbl">${Math.round(ORG_ZOOM * 100)} %</span><button type="button" class="ghost small" data-oz="1" title="Agrandir">+</button><button type="button" class="ghost small" data-oz="0">Taille normale</button><button type="button" class="ghost small" id="ofull">Plein écran</button></div>
    <div class="orgzoom" style="--orgz:${ORG_ZOOM}">
    ${ORG_VIEW === 'officiel' ? '<div class="card"><div id="oofficial" class="muted small">Chargement de l\'organigramme officiel…</div></div>' : ''}
    ${ORG_VIEW === 'officiel' ? '' : ORG_VIEW === 'etab' ? `<div class="card">${orgEtab(nodes, layout, edit)}</div>` : ORG_VIEW === 'grid' ? `${edit ? '<div class="alert info">Cliquez sur une carte pour changer le service, le site, le niveau (responsable, référent, salarié) ou le poste de la personne.</div>' : ''}
      <div class="card">${nodes.length ? orgGrid(nodes, layout, edit) : '<p class="muted">Aucun salarié</p>'}</div>
      ${edit ? `<div class="card"><details><summary><strong>Regrouper les services par structure</strong> <small class="muted">ex. Service commercial → Centre de formation d'apprentis</small></summary>
        <form id="ostf" class="grid">${[...new Set(nodes.map((n) => n.department).filter(Boolean))].sort().map((s) => `<label>${esc(s)}<input name="${esc(s)}" value="${esc(layout.structures[s] || '')}" placeholder="Structure (facultatif)" data-allow-empty="1"></label>`).join('') || '<p class="muted small">Renseignez d\'abord le service de chaque personne.</p>'}
        <div><button type="submit">Enregistrer</button></div></form></details></div>` : ''}`
    : `${edit ? `<div class="alert info"><strong>Construire l'organigramme</strong> : 1. ajoutez le gérant s'il n'a pas de fiche ; 2. pour chaque personne de la liste « À placer », choisissez son niveau et la personne dont elle dépend (ou glissez sa carte sur cette personne) ; elle rejoint aussitôt sa branche. ${ME.company.orgchart_file ? 'Vous pouvez aussi partir de votre organigramme officiel : « Lire mon organigramme officiel ».' : ''}
        <div class="row" style="margin-top:8px"><button type="button" class="small" id="oaddir">Ajouter le gérant (hors effectif)</button>${ME.company.orgchart_file ? '<button type="button" class="small ghost" id="oread">Lire mon organigramme officiel</button>' : ''}</div><div id="oreadres"></div></div>` : ''}
    <div class="${edit ? 'org-editor' : ''}">
      ${edit ? `<aside class="card org-todo"><h3>À placer (${unplaced.length})</h3>${unplaced.map((n) => `<div class="org-todo-item" data-oid="${n.id}" draggable="true"><strong>${pn(n)}</strong><small class="muted">${esc([n.job_title, n.department, n.site_name].filter(Boolean).join(' · '))}</small>
          <div class="row"><select data-olvl="${n.id}" style="width:auto">${Object.entries(ORG_LEVELS).map(([k, l]) => `<option value="${k}" ${k === n.org_level ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <select data-omgr="${n.id}" style="width:auto;flex:1"><option value="">dépend de…</option>${nodes.filter((x) => x.id !== n.id).sort((a, b) => (LV_ORDER[a.org_level] - LV_ORDER[b.org_level]) || a.last_name.localeCompare(b.last_name, 'fr')).map((x) => `<option value="${x.id}">${pn(x)}${x.job_title ? ` — ${esc(x.job_title)}` : ''}</option>`).join('')}</select></div></div>`).join('') || '<p class="muted small">Tout le monde est placé.</p>'}</aside>` : ''}
      <div class="card org-wrap">${edit ? '<div class="org-root" data-oroot="1">Haut de l\'organigramme (direction) : déposez ici</div>' : ''}<ul class="org org-h">${roots.map(branch).join('') || `<li class="muted">${edit ? 'Commencez par ajouter le gérant ou placer la direction.' : 'Organigramme pas encore construit.'}</li>`}</ul>
        ${!edit && unplaced.length ? `<div class="org-unplaced"><small class="muted">Pas encore rattaché(e)s (${unplaced.length})</small><div class="org-leaves">${unplaced.map(box).join('')}</div></div>` : ''}
        <div class="og-legend"><span><i class="lvl-direction"></i>Direction</span><span><i class="lvl-responsable"></i>Responsable</span><span><i class="lvl-referent"></i>Référent(e)</span><span><i class="lvl-salarie"></i>Salarié(e)</span></div></div>
    </div>`}
    </div></div>
    ${edit ? `<div class="card"><h2>Règles de rattachement</h2>
      <p class="small">ZotRH peut rattacher chacun automatiquement d'après son <strong>niveau</strong>, son <strong>service</strong> et son <strong>site</strong> :</p>
      <ul class="small"><li>un salarié dépend du référent de son service sur son site, sinon du responsable de son service (celui de son site d'abord) ;</li>
        <li>un référent dépend du responsable de son service ;</li><li>un responsable dépend de la direction ;</li><li>la direction est en haut.</li></ul>
      <p class="small muted">Renseignez d'abord le niveau, le service et le site de chacun (vue « Services × sites », clic sur une carte). Vous voyez les changements avant de les appliquer ; les cas sans règle claire ne bougent pas.</p>
      <button type="button" id="oauto">Voir les rattachements proposés</button><div id="oautores"></div></div>` : ''}
    ${admin ? `<div class="card"><details><summary><strong>Importer un organigramme existant</strong> <small class="muted">tableau Excel ou CSV, ou document PDF / image</small></summary>
      <h3>1. Depuis un tableau (recommandé)</h3>
      <p class="small muted">Une ligne par personne avec les colonnes <strong>Nom</strong>, <strong>Prénom</strong>, <strong>Responsable</strong> (prénom et nom), et si vous voulez <strong>Poste</strong> et <strong>Service</strong>. ZotRH retrouve chaque salarié déjà créé et refait les rattachements : l'organigramme reste ensuite modifiable ici.</p>
      <div class="row"><input type="file" id="oimp" accept=".xlsx,.csv,text/csv" style="max-width:360px"><button type="button" id="oimpgo">Importer</button><button type="button" class="ghost small" id="omodel">Modèle à remplir (CSV)</button></div><div id="oimpres"></div>
      <h3>2. Le document tel quel</h3>
      <p class="small muted">Votre organigramme déjà mis en page (PDF, PNG ou JPEG) est proposé à toute l'équipe avec le bouton « Organigramme officiel ». Il ne se met pas à jour tout seul : préférez le tableau pour suivre les recrutements et départs.</p>
      <div class="row"><input type="file" id="ofup" accept="application/pdf,image/png,image/jpeg" style="max-width:360px"><button type="button" id="ofupgo">Déposer</button>${ME.company.orgchart_file ? '<button type="button" class="ghost small" id="ofdel">Retirer le document</button>' : ''}</div></details></div>` : ''}
    ${me ? `<div class="card"><h2>Mes coordonnées professionnelles</h2>${pb.html}<p class="small muted">Vos coordonnées professionnelles sont visibles de vos collègues (annuaire et organigramme). Votre adresse de connexion et vos coordonnées personnelles ne sont jamais affichées.</p><form id="mc" class="grid">
      <label>Téléphone professionnel<input name="phone_pro" data-allow-empty="1" value="${esc(me.phone || '')}" placeholder="0692 …"></label>
      <label>E-mail professionnel<input type="email" name="email_pro" data-allow-empty="1" value="${esc(me.email || '')}" placeholder="prenom.nom@entreprise.re"></label>

      <div><button type="submit">Enregistrer</button></div></form></div>` : ''}`;
  $('#dl').addEventListener('click', () => download('/api/orgchart.pdf', 'organigramme.pdf'));
  // Organigramme officiel affiché dans la page (PDF ou image), à la taille de l'écran
  if (ORG_VIEW === 'officiel' && $('#oofficial')) (async () => {
    const box = $('#oofficial');
    try {
      const r = await fetch('/api/orgchart/file'); if (!r.ok) throw new Error((await r.json()).error);
      const blob = await r.blob();
      if (/pdf/.test(blob.type)) { box.innerHTML = ''; box.classList.remove('muted', 'small'); await renderPdfInto(box, blob, 'Organigramme'); }
      else box.innerHTML = `<img src="${URL.createObjectURL(blob)}" alt="Organigramme officiel" style="max-width:100%;display:block;margin:auto">`;
    } catch (e) { box.textContent = e.message; }
  })();
  // Zoom et plein écran
  const applyZoom = () => { const z = v.querySelector('.orgzoom'); if (z) z.style.setProperty('--orgz', ORG_ZOOM); const l = $('#ozlbl'); if (l) l.textContent = `${Math.round(ORG_ZOOM * 100)} %`; };
  v.querySelectorAll('[data-oz]').forEach((b) => b.addEventListener('click', () => { const d = Number(b.dataset.oz); ORG_ZOOM = d === 0 ? 1 : Math.min(2.5, Math.max(0.4, Math.round((ORG_ZOOM + d * 0.15) * 100) / 100)); applyZoom(); }));
  $('#ofull')?.addEventListener('click', () => {
    const st = $('#orgstage'), on = !st.classList.contains('org-full');
    st.classList.toggle('org-full', on); $('#ofull').textContent = on ? 'Fermer le plein écran' : 'Plein écran';
    document.body.classList.toggle('noscroll', on);
  });
  $('#oviews')?.addEventListener('click', () => {
    const box = document.createElement('div'); box.className = 'overlay';
    const all = ['officiel', 'grid', 'etab'].filter((k) => k !== 'officiel' || ME.company.orgchart_file);
    box.innerHTML = `<div class="card dialog"><h2>Vues de l'organigramme</h2><p class="small muted">Choisissez ce que voit l'équipe. Les vues masquées restent accessibles aux administrateurs pour travailler.</p>
      ${all.map((k) => `<label class="row small" style="gap:6px"><input type="checkbox" data-vv="${k}" ${layout.views.visible.includes(k) ? 'checked' : ''} style="width:auto"> ${OV_LABEL[k]}</label>`).join('')}
      <label>Vue affichée en premier<select id="ovdef">${all.map((k) => `<option value="${k}" ${layout.views.default === k ? 'selected' : ''}>${OV_LABEL[k]}</option>`).join('')}</select></label>
      ${ME.company.orgchart_file ? '' : '<p class="small muted">Pour proposer votre organigramme officiel, déposez-le d\'abord (bas de page : « Importer un organigramme existant »).</p>'}
      <div class="row"><button type="button" id="ovsave">Enregistrer</button><button type="button" class="ghost" id="ovx">Annuler</button></div></div>`;
    document.body.appendChild(box);
    box.querySelector('#ovx').addEventListener('click', () => box.remove());
    box.querySelector('#ovsave').addEventListener('click', async () => {
      const visible = [...box.querySelectorAll('[data-vv]:checked')].map((x) => x.dataset.vv);
      try { await api('PUT', '/api/orgchart-views', { visible, default: box.querySelector('#ovdef').value }); box.remove(); toast('Vues enregistrées'); viewOrg(v); } catch (e) { toast(e.message); }
    });
  });
  $('#ofile')?.addEventListener('click', async () => {
    try { const r = await fetch('/api/orgchart/file'); if (!r.ok) throw new Error((await r.json()).error); window.open(URL.createObjectURL(await r.blob()), '_blank'); } catch (e) { toast(e.message); }
  });
  if (pb) pb.bind();
  if ($('#mc')) onSubmit($('#mc'), async (d) => { await api('PUT', '/api/me/contact', d); toast('Coordonnées enregistrées'); viewOrg(v); });
  v.querySelectorAll('[data-ov]').forEach((b) => b.addEventListener('click', () => { ORG_VIEW = b.dataset.ov; try { localStorage.setItem('zotrh-org-view', ORG_VIEW); } catch { /* */ } viewOrg(v); }));
  if (!admin) return;
  $('#oedit').addEventListener('click', () => { ORG_EDIT = !ORG_EDIT; if (ORG_EDIT && ORG_VIEW === 'officiel') ORG_VIEW = 'grid'; viewOrg(v); });
  $('#oauto')?.addEventListener('click', async () => {
    const r = await api('POST', '/api/orgchart/auto', {});
    $('#oautores').innerHTML = r.changes.length ? `<div class="table-wrap"><table><thead><tr><th>Personne</th><th>Dépend aujourd'hui de</th><th>Dépendra de</th></tr></thead><tbody>
      ${r.changes.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.from)}</td><td><strong>${esc(c.to)}</strong></td></tr>`).join('')}</tbody></table></div>
      <button type="button" id="oautogo">Appliquer ces ${r.changes.length} rattachement(s)</button>` : '<p class="small">Tout est déjà rattaché selon les règles.</p>';
    $('#oautogo')?.addEventListener('click', async () => { const x = await api('POST', '/api/orgchart/auto', { apply: true }); toast(`${x.changes.length} rattachement(s) mis à jour`); viewOrg(v); });
  });
  if (edit && ORG_VIEW === 'etab') v.querySelectorAll('.oe-card[data-oid]').forEach((c) => c.addEventListener('click', () => orgDialog(v, nodes.find((n) => n.id === Number(c.dataset.oid)), nodes, null, layout)));
  if (edit && ORG_VIEW === 'grid') {
    v.querySelectorAll('.og-card[data-oid]').forEach((c) => c.addEventListener('click', () => orgDialog(v, nodes.find((n) => n.id === Number(c.dataset.oid)), nodes, null, layout)));
    if ($('#ostf')) onSubmit($('#ostf'), async (d) => { await api('PUT', '/api/orgchart-layout', { structures: d }); toast('Structures enregistrées'); viewOrg(v); });
  }
  const move = async (id, managerId) => { try { await api('PUT', `/api/orgchart/${id}`, { manager_id: managerId }); toast('Rattachement mis à jour'); viewOrg(v); } catch (e) { toast(e.message); } };
  v.querySelectorAll('[data-olvl]').forEach((sel) => sel.addEventListener('change', async () => { try { await api('PUT', `/api/orgchart/${sel.dataset.olvl}`, { org_level: sel.value }); toast('Niveau enregistré'); if (sel.value === 'direction') viewOrg(v); } catch (e) { toast(e.message); } }));
  v.querySelectorAll('[data-omgr]').forEach((sel) => sel.addEventListener('change', () => { if (sel.value) move(Number(sel.dataset.omgr), Number(sel.value)); }));
  $('#oaddir')?.addEventListener('click', () => {
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Ajouter le gérant</h2><p class="small muted">Pour une personne de la direction qui n'est pas salariée (gérant, président…). Elle apparaît en haut de l'organigramme et dans l'annuaire, mais n'est comptée ni dans l'effectif ni dans la paie.</p>
      <form id="odirf" class="grid"><label>Prénom<input name="first_name" required></label><label>Nom<input name="last_name" required></label><label>Fonction<input name="job_title" value="Gérant"></label>
      <label>Téléphone pro<input name="phone_pro" data-allow-empty="1"></label><label>E-mail pro<input type="email" name="email_pro" data-allow-empty="1"></label>
      <label class="row small" style="grid-column:1/-1"><input type="checkbox" name="attach" checked style="width:auto"> Placer sous lui les responsables qui n'ont pas encore de supérieur</label>
      <div class="row"><button type="submit">Ajouter</button><button type="button" class="ghost" id="odirx">Annuler</button></div></form></div>`;
    document.body.appendChild(box);
    box.querySelector('#odirx').addEventListener('click', () => box.remove());
    onSubmit(box.querySelector('#odirf'), async (d) => { await api('POST', '/api/orgchart/direction', { ...d, attach: Boolean(d.attach) }); box.remove(); toast('Gérant ajouté'); DIR = null; viewOrg(v); });
  });
  $('#oread')?.addEventListener('click', async () => {
    const out = $('#oreadres'); out.innerHTML = '<p class="small muted">Lecture de votre organigramme…</p>';
    try {
      const r = await api('POST', '/api/orgchart/lire', {});
      if (!r.proposals.length) { out.innerHTML = '<p class="small">Aucun nom de salarié trouvé dans le document. Vérifiez que les noms sont écrits comme dans les fiches, ou utilisez l\'import par tableau.</p>'; return; }
      const opts = (sel) => `<option value="">— personne (en haut) —</option>${nodes.map((x) => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${pn(x)}</option>`).join('')}`;
      out.innerHTML = `<p class="small"><strong>${r.proposals.length} personne(s) retrouvée(s)</strong> dans votre organigramme. Voici les rattachements déduits de la mise en page : corrigez si besoin, puis appliquez.${r.not_found.length ? ` Non trouvées dans le document : ${esc(r.not_found.join(', '))}.` : ''}</p>
        <div class="table-wrap"><table><thead><tr><th>Personne</th><th>Niveau</th><th>Dépend de</th></tr></thead><tbody>${r.proposals.map((p) => `<tr><td>${esc(p.name)}</td>
          <td><select data-prl="${p.id}" style="width:auto">${Object.entries(ORG_LEVELS).map(([k, l]) => `<option value="${k}" ${k === p.org_level ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
          <td><select data-prm="${p.id}">${opts(p.manager_id)}</select></td></tr>`).join('')}</tbody></table></div>
        <button type="button" id="oreadgo">Appliquer ces rattachements</button>`;
      $('#oreadgo').addEventListener('click', async () => {
        const rows = r.proposals.map((p) => ({ id: p.id, org_level: out.querySelector(`[data-prl="${p.id}"]`).value, manager_id: out.querySelector(`[data-prm="${p.id}"]`).value ? Number(out.querySelector(`[data-prm="${p.id}"]`).value) : null }));
        const x = await api('POST', '/api/orgchart/batch', { rows }); toast(`${x.updated} rattachement(s) appliqué(s)${x.errors.length ? ` ; ${x.errors.length} ignoré(s)` : ''}`); viewOrg(v);
      });
    } catch (e) { out.innerHTML = `<p class="small bad-t">${esc(e.message)}</p>`; }
  });
  if (edit) {
    let dragged = null;
    v.querySelectorAll('.org-todo-item[draggable]').forEach((c) => c.addEventListener('dragstart', (ev) => { dragged = Number(c.dataset.oid); ev.dataTransfer.effectAllowed = 'move'; }));
    v.querySelectorAll('.org-card[draggable]').forEach((c) => {
      c.addEventListener('dragstart', (ev) => { dragged = Number(c.dataset.oid); ev.dataTransfer.effectAllowed = 'move'; c.classList.add('dragging'); });
      c.addEventListener('dragend', () => c.classList.remove('dragging'));
      c.addEventListener('click', () => orgDialog(v, nodes.find((n) => n.id === Number(c.dataset.oid)), nodes, move));
    });
    v.querySelectorAll('.org-card[draggable], [data-oroot]').forEach((t) => {
      t.addEventListener('dragover', (ev) => { ev.preventDefault(); t.classList.add('drop'); });
      t.addEventListener('dragleave', () => t.classList.remove('drop'));
      t.addEventListener('drop', (ev) => { ev.preventDefault(); t.classList.remove('drop'); const to = t.dataset.oroot ? null : Number(t.dataset.oid); if (dragged && dragged !== to) move(dragged, to); });
    });
  }
  $('#omodel').addEventListener('click', () => {
    const rows = [['Nom', 'Prénom', 'Poste', 'Service', 'Responsable'], ...nodes.map((n) => { const m = nodes.find((x) => x.id === n.manager_id); return [n.last_name, n.first_name, n.job_title || '', n.department || '', m ? `${m.first_name} ${m.last_name}` : '']; })];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')).join('\r\n')], { type: 'text/csv' }));
    a.download = 'organigramme.csv'; a.click();
  });
  $('#oimpgo').addEventListener('click', async () => {
    const f = $('#oimp').files[0]; if (!f) return toast('Choisissez un fichier');
    try {
      const r = await fetch('/api/orgchart/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      toast(`${d.updated} personne(s) mise(s) à jour`);
      await viewOrg(v);
      const issues = [...d.not_found.map((x) => `Salarié introuvable dans ZotRH : ${x}`), ...d.manager_not_found.map((x) => `Responsable introuvable : ${x}`), ...d.loops.map((x) => `Rattachement ignoré (boucle) : ${x}`)];
      if (issues.length) $('#oimpres').innerHTML = `<div class="alert medium">${issues.map(esc).join('<br>')}<small>Créez d'abord les fiches manquantes, ou corrigez l'orthographe dans le fichier.</small></div>`;
    } catch (e) { toast(e.message); }
  });
  $('#ofupgo').addEventListener('click', async () => {
    const f = $('#ofup').files[0]; if (!f) return toast('Choisissez un fichier');
    try { const r = await fetch('/api/orgchart/file', { method: 'POST', headers: { 'Content-Type': f.type }, body: f }); if (!r.ok) throw new Error((await r.json()).error); ME = null; toast('Organigramme déposé'); router(); } catch (e) { toast(e.message); }
  });
  $('#ofdel')?.addEventListener('click', async () => { await api('DELETE', '/api/orgchart/file'); ME = null; router(); });
}

function orgDialog(v, n, nodes, move, layout) {
  const box = document.createElement('div'); box.className = 'overlay';
  box.innerHTML = `<div class="card dialog"><h2>${pn(n)}</h2><form id="odf">
    <label>Poste<input name="job_title" value="${esc(n.job_title || '')}" maxlength="80" data-allow-empty="1"></label>
    <label>Service<input name="department" value="${esc(n.department || '')}" maxlength="80" data-allow-empty="1" list="osvcs"><datalist id="osvcs">${[...new Set(nodes.map((x) => x.department).filter(Boolean))].map((s) => `<option value="${esc(s)}">`).join('')}</datalist></label>
    ${layout ? `<label>Site<select name="site_id" data-allow-empty="1"><option value="">— Aucun —</option>${layout.sites.map((s) => `<option value="${s.id}" ${s.id === n.site_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>` : ''}
    <label>Niveau dans l'organigramme<select name="org_level">${Object.entries(ORG_LEVELS).map(([k, l]) => `<option value="${k}" ${k === n.org_level ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Responsable<select name="manager_id" data-allow-empty="1"><option value="">— Aucun (haut de l'organigramme) —</option>
      ${nodes.filter((x) => x.id !== n.id).map((x) => `<option value="${x.id}" ${x.id === n.manager_id ? 'selected' : ''}>${pn(x)}${x.job_title ? ` — ${esc(x.job_title)}` : ''}</option>`).join('')}</select></label>
    <div class="row"><button type="submit">Enregistrer</button><button type="button" class="ghost" id="odx">Fermer</button></div></form></div>`;
  document.body.appendChild(box);
  box.querySelector('#odx').addEventListener('click', () => box.remove());
  onSubmit(box.querySelector('#odf'), async (d) => {
    await api('PUT', `/api/orgchart/${n.id}`, { job_title: d.job_title || '', department: d.department || '', manager_id: d.manager_id ? Number(d.manager_id) : null, org_level: d.org_level,
      ...(layout ? { site_id: d.site_id ? Number(d.site_id) : null } : {}) });
    box.remove(); toast('Enregistré'); viewOrg(v);
  });
}

// ---------------- Matériel professionnel ----------------
let MAT_FILTER = { status: 'held', q: '' }, MAT_TAB = 'qui';
/** Colonnes du tableau « Qui a quoi » : ajouter, renommer, retirer, réordonner. */
async function matColumns(box, done) {
  if (box.innerHTML) { box.innerHTML = ''; return; }
  const d = await api('GET', '/api/materiel-tableau');
  let cols = d.items.map((x) => ({ key: x.custom ? '' : x.key, label: x.label }));
  const render = () => {
    box.innerHTML = `<div class="mcols"><p class="small muted">Renommez, réordonnez ou retirez une colonne, ou ajoutez la vôtre (casque, véhicule, carte carburant…). Une colonne ajoutée reconnaît les mots de son nom dans votre tableau de suivi.</p>
      ${cols.map((c, i) => `<div class="row mcol"><input data-mcl="${i}" value="${esc(c.label)}" maxlength="40"><button type="button" class="ghost small" data-mup="${i}" ${i ? '' : 'disabled'} title="Monter">↑</button><button type="button" class="ghost small" data-mrm="${i}">Retirer</button></div>`).join('')}
      <div class="row"><input id="mcnew" placeholder="Nouvelle colonne (ex. Casque)" maxlength="40"><button type="button" class="ghost small" id="mcadd">Ajouter</button></div>
      ${d.defaults.filter((x) => !cols.some((c) => c.key === x.key)).length ? `<p class="small">Remettre : ${d.defaults.filter((x) => !cols.some((c) => c.key === x.key)).map((x) => `<button type="button" class="ghost small" data-mre="${x.key}">${esc(x.label)}</button>`).join(' ')}</p>` : ''}
      <div class="row"><button type="button" id="mcsave">Enregistrer les colonnes</button><button type="button" class="ghost" id="mcx">Annuler</button></div></div>`;
    const read = () => { cols = cols.map((c, i) => ({ ...c, label: box.querySelector(`[data-mcl="${i}"]`).value.trim() })); };
    box.querySelectorAll('[data-mrm]').forEach((b) => b.addEventListener('click', () => { read(); cols.splice(Number(b.dataset.mrm), 1); render(); }));
    box.querySelectorAll('[data-mup]').forEach((b) => b.addEventListener('click', () => { read(); const i = Number(b.dataset.mup); [cols[i - 1], cols[i]] = [cols[i], cols[i - 1]]; render(); }));
    box.querySelectorAll('[data-mre]').forEach((b) => b.addEventListener('click', () => { read(); cols.push({ ...d.defaults.find((x) => x.key === b.dataset.mre) }); render(); }));
    box.querySelector('#mcadd').addEventListener('click', () => { read(); const l = box.querySelector('#mcnew').value.trim(); if (l) { cols.push({ key: '', label: l }); render(); } });
    box.querySelector('#mcx').addEventListener('click', () => { box.innerHTML = ''; });
    box.querySelector('#mcsave').addEventListener('click', async () => { read(); try { await api('PUT', '/api/materiel-colonnes', { items: cols.filter((c) => c.label) }); toast('Colonnes enregistrées'); done(); } catch (e) { toast(e.message); } });
  };
  render();
}
async function matGrid(box) {
  const d = await api('GET', '/api/materiel-tableau');
  const cls = { oui: 'ok', non: '', demande: 'warn', perso: '', autre: '' };
  const uniq = (k) => [...new Set(d.rows.map((r) => r[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
  const sites = uniq('site'), jobs = uniq('job_title');
  let F = {}; try { F = JSON.parse(sessionStorage.getItem('zotrh-f-materiel') || '{}'); } catch { F = {}; }
  const opt = (list, cur) => list.map(([k, l]) => `<option value="${esc(k)}" ${cur === k ? 'selected' : ''}>${esc(l)}</option>`).join('');
  box.innerHTML = `<div class="fbar">
      <input type="search" data-mf="q" placeholder="Rechercher un salarié…" value="${esc(F.q || '')}">
      ${sites.length > 1 ? `<select data-mf="site"><option value="">Tous les sites</option>${opt(sites.map((x) => [x, x]), F.site)}</select>` : ''}
      ${jobs.length > 1 ? `<select data-mf="job"><option value="">Tous les postes</option>${opt(jobs.map((x) => [x, x]), F.job)}</select>` : ''}
      <select data-mf="item"><option value="">Tout le matériel</option>${opt(d.items.map((i) => [i.key, i.label]), F.item)}</select>
      <select data-mf="state"><option value="">Tous les états</option>${opt(Object.entries(d.states), F.state)}</select>
      <span class="fcount small muted"></span><button type="button" class="ghost small" data-mf="reset">Effacer</button><button type="button" class="ghost small" data-mf="csv">Exporter (Excel)</button></div>
    <div class="table-wrap"><table id="mgrid" class="mgrid"><thead><tr><th>Salarié</th>${d.items.map((i) => `<th data-col="${esc(i.key)}">${esc(i.label)}</th>`).join('')}</tr></thead><tbody>
    ${d.rows.map((r) => `<tr data-id="${r.id}" data-name="${esc(`${r.last_name} ${r.first_name}`)}" data-site="${esc(r.site || '')}" data-job="${esc(r.job_title || '')}"><td>${pn(r)}<small class="muted" style="display:block">${esc([r.job_title, r.site].filter(Boolean).join(' · '))}</small></td>
      ${d.items.map((i) => { const c = r.items[i.key]; return `<td><select class="mcell ${cls[c.state] || ''}" data-me="${r.id}" data-mi="${i.key}" title="${esc([c.ref, c.note].filter(Boolean).join(' · '))}">${Object.entries(d.states).map(([k, l]) => `<option value="${k}" ${k === c.state ? 'selected' : ''}>${l}</option>`).join('')}</select>${c.ref ? `<small class="muted" style="display:block">${esc(c.ref)}</small>` : c.note && c.state !== 'oui' ? `<small class="muted" style="display:block">${esc(c.note.slice(0, 40))}</small>` : ''}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>
    <p class="small muted">${d.rows.length} salarié(s) · Demandé = matériel souhaité, à commander ou remettre. Choisir un matériel seul n'affiche que sa colonne ; avec un état (ex. Ordinateur + Demandé), seulement les salariés concernés.</p>`;
  const rowsEl = [...box.querySelectorAll('#mgrid tbody tr')];
  const val = (k) => box.querySelector(`[data-mf="${k}"]`)?.value || '';
  const nrm = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const stateOf = (tr, key) => tr.querySelector(`select[data-mi="${CSS.escape(key)}"]`)?.value;
  const apply = () => {
    F = { q: val('q'), site: val('site'), job: val('job'), item: val('item'), state: val('state') };
    try { sessionStorage.setItem('zotrh-f-materiel', JSON.stringify(F)); } catch { /* stockage indisponible */ }
    const words = nrm(F.q).split(/\s+/).filter(Boolean);
    let n = 0;
    for (const tr of rowsEl) {
      const ok = words.every((w) => nrm(`${tr.dataset.name} ${tr.dataset.site} ${tr.dataset.job}`).includes(w))
        && (!F.site || tr.dataset.site === F.site) && (!F.job || tr.dataset.job === F.job)
        && (!F.state || (F.item ? stateOf(tr, F.item) === F.state : d.items.some((i) => stateOf(tr, i.key) === F.state)));
      tr.hidden = !ok; if (ok) n++;
    }
    // Un matériel choisi : seule sa colonne reste affichée
    const keys = d.items.map((i) => i.key);
    box.querySelectorAll('#mgrid th[data-col]').forEach((th) => { th.hidden = Boolean(F.item) && th.dataset.col !== F.item; });
    rowsEl.forEach((tr) => [...tr.cells].slice(1).forEach((td, i) => { td.hidden = Boolean(F.item) && keys[i] !== F.item; }));
    box.querySelector('.fcount').textContent = `${n} / ${rowsEl.length} salarié${rowsEl.length > 1 ? 's' : ''}`;
  };
  box.querySelectorAll('[data-mf]').forEach((x) => x.addEventListener(x.tagName === 'BUTTON' ? 'click' : 'input', () => {
    if (x.dataset.mf === 'reset') { box.querySelectorAll('input[data-mf], select[data-mf]').forEach((y) => { y.value = ''; }); apply(); return; }
    if (x.dataset.mf === 'csv') {
      const cell = (y) => `"${String(y ?? '').replace(/"/g, '""')}"`;
      const cols = d.items.filter((i) => !F.item || i.key === F.item);
      const lines = [['Salarié', 'Site', 'Poste', ...cols.map((i) => i.label)].map(cell).join(';'),
        ...rowsEl.filter((tr) => !tr.hidden).map((tr) => { const r = d.rows.find((y) => String(y.id) === tr.dataset.id);
          return [`${r.last_name} ${r.first_name}`, r.site, r.job_title, ...cols.map((i) => d.states[stateOf(tr, i.key)] || '')].map(cell).join(';'); })];
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
      a.download = `materiel-${today()}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      return;
    }
    apply();
  }));
  apply();
  box.querySelectorAll('.mcell').forEach((sel) => sel.addEventListener('change', async () => {
    try { await api('PUT', '/api/materiel-tableau', { employee_id: Number(sel.dataset.me), item: sel.dataset.mi, state: sel.value }); sel.className = `mcell ${cls[sel.value] || ''}`; toast('Enregistré'); } catch (e) { toast(e.message); }
  }));
}
async function viewMateriel(v) {
  const [inv, emps] = await Promise.all([api('GET', '/api/materiel'), api('GET', '/api/employees')]);
  const C = inv.categories, S = inv.statuses;
  const held = (m) => ['remis', 'a_restituer'].includes(m.status);
  const list = inv.items.filter((m) => MAT_FILTER.status === 'all' || (MAT_FILTER.status === 'held' ? held(m) : m.status === MAT_FILTER.status));
  const toReturn = inv.items.filter((m) => held(m) && (m.status === 'a_restituer' || !m.active || (m.exit_date && m.exit_date <= addDaysStr(today(), 30))));
  const unsigned = inv.items.filter((m) => held(m) && m.bon && !m.ack_at);
  const empOpts = (sel) => emps.filter((e) => e.active).map((e) => `<option value="${e.id}" ${e.id === sel ? 'selected' : ''}>${pn(e)}</option>`).join('');
  const tab = (k, l) => `<button type="button" class="btnlike small ${MAT_TAB === k ? '' : 'ghost'}" data-mtab="${k}">${l}</button>`;
  const reception = (m) => (m.ack_at ? `<span class="pill ok">signé le ${fr(m.ack_at.slice(0, 10))}</span>`
    : !held(m) ? '—' : m.bon ? '<span class="pill warn" title="Le bon de remise attend la signature du salarié dans son coffre-fort">bon à signer</span>'
      : `<button type="button" class="ghost small" data-mbon="${m.id}" title="Envoyer au salarié le bon de remise à signer dans son coffre-fort">Envoyer le bon</button>`);
  v.innerHTML = `<h1>Matériel professionnel</h1>
    ${modeEmploi('materiel', ['<strong>Qui a quoi</strong> : une ligne par salarié, une colonne par matériel (Oui, Non, Demandé, Perso). Ajoutez, renommez ou retirez des colonnes avec « Gérer les colonnes ». C\'est la vue rapide, reprise de votre tableau de suivi.',
      '<strong>Inventaire détaillé</strong> : chaque objet remis avec sa référence (n° de série), sa date, sa valeur et son état. Changez le statut à la restitution, en cas de perte ou de panne.',
      '<strong>Bon de remise</strong> : en remettant un matériel, ZotRH envoie un bon à signer dans le coffre-fort du salarié ; sa signature vaut accusé de réception. Pour le matériel repris de votre tableau, cliquez sur « Envoyer le bon » si vous voulez cette preuve.',
      'Au départ d\'un salarié, son matériel passe « à récupérer » et apparaît dans les alertes.'])}
    <div class="grid">
      <div class="card"><div class="muted small">Matériel remis</div><div class="kpi">${inv.items.filter(held).length}</div><div class="small muted">objets chez les salariés</div></div>
      <div class="card"><div class="muted small">Bons à faire signer</div><div class="kpi">${unsigned.length}</div><div class="small muted">en attente dans le coffre-fort</div></div>
      <div class="card"><div class="muted small">À récupérer</div><div class="kpi" style="color:${toReturn.length ? 'var(--danger)' : 'var(--ok)'}">${toReturn.length}</div><div class="small muted">départs passés ou dans les 30 jours</div></div>
    </div>
    <div class="tabs">${tab('qui', 'Qui a quoi')}${tab('inv', `Inventaire détaillé (${inv.items.filter(held).length})`)}${tab('remettre', 'Remettre du matériel')}${tab('importer', 'Importer')}</div>
    ${MAT_TAB === 'qui' ? `<div class="card"><div class="row" style="justify-content:space-between"><h2>Qui a quoi</h2><button type="button" class="ghost small" id="mcols">Gérer les colonnes</button></div><div id="mcolsbox"></div><div id="matgrid" class="muted small">Chargement…</div></div>` : ''}
    ${MAT_TAB === 'remettre' ? `<div class="card"><h2>Remettre du matériel</h2>
      <form id="matf"><div class="grid">
        <label>Salarié<select name="employee_id" required><option value="">— Choisir —</option>${empOpts()}</select></label>
        <label>Catégorie<select name="category">${Object.entries(C).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
        <label>Désignation<input name="title" required maxlength="150" placeholder="Ordinateur portable Dell Latitude, iPhone 13…"></label>
        <label>Référence / n° de série<input name="ref" maxlength="80" data-allow-empty="1"></label>
        <label>Remis le<input type="date" name="date" value="${today()}"></label>
        <label>Valeur (€)<input name="value" inputmode="decimal" data-allow-empty="1" placeholder="ex. 850"></label>
        <label style="grid-column:1/-1">État à la remise<input name="condition" maxlength="200" data-allow-empty="1" placeholder="Neuf, rayure sur le capot…"></label>
      </div><label class="row small"><input type="checkbox" name="bon" checked style="width:auto"> Envoyer le bon de remise à signer dans le coffre-fort du salarié</label>
      <button type="submit">Enregistrer la remise</button></form>
      <p class="small muted">Le bon de remise (PDF à votre logo) arrive dans le coffre-fort du salarié, dossier « Matériel » : sa signature vaut accusé de réception.</p></div>` : ''}
    ${MAT_TAB === 'importer' ? `<div class="card"><h2>Importer un inventaire existant</h2><p class="small">Excel ou CSV avec les colonnes « Salarié », « Matériel », et si possible « Catégorie », « Référence », « Date de remise », « Valeur », « État », « Restitué le ». Le matériel de votre tableau de suivi RH (colonnes Téléphone, Ordinateur, Autre matériel pro) est déjà repris automatiquement.</p>
      <label class="ghost-file"><input type="file" id="matimp" accept=".xlsx,.csv" hidden><span class="btnlike ghost">Choisir le fichier</span></label><div id="matimpres"></div></div>` : ''}
    ${MAT_TAB === 'inv' ? `<div class="card"><div class="row">${[['held', 'Remis'], ['restitue', 'Restitués'], ['perdu', 'Perdus / volés'], ['hs', 'Hors service'], ['all', 'Tout']].map(([k, l]) => `<button type="button" class="small ${MAT_FILTER.status === k ? '' : 'ghost'}" data-mf="${k}">${l}</button>`).join('')}</div>
      <div class="table-wrap"><table id="mhist"><thead><tr><th>Salarié</th><th>Matériel</th><th>N° de série</th><th>Remis le</th><th class="num">Valeur</th><th title="Signature du bon de remise par le salarié">Bon de remise</th><th>Statut</th><th></th></tr></thead><tbody>
      ${list.map((m) => `<tr data-emp="${m.employee_id}" data-type="${m.category}" data-from="${m.date || ''}" data-to="${m.returned_at || ''}" data-name="${esc(`${m.last_name} ${m.first_name} ${m.title} ${m.ref || ''}`)}"><td>${pn(m)}${!m.active ? ' <span class="pill bad">sorti</span>' : m.exit_date ? ` <span class="pill warn">départ ${fr(m.exit_date)}</span>` : ''}</td>
        <td><strong>${esc(m.title)}</strong><small class="muted" style="display:block">${esc(C[m.category] || '')}${m.condition ? ` · ${esc(m.condition)}` : ''}</small></td>
        <td>${esc(m.ref || '—')}</td><td>${fr(m.date) || '—'}</td><td class="num">${m.value != null ? `${num(m.value)} €` : '—'}</td>
        <td>${reception(m)}</td>
        <td><select data-mst="${m.id}" style="width:auto">${Object.entries(S).map(([k, l]) => `<option value="${k}" ${k === m.status ? 'selected' : ''}>${l}</option>`).join('')}</select>${m.returned_at ? `<small class="muted" style="display:block">le ${fr(m.returned_at)}</small>` : ''}</td>
        <td><div class="vacts"><button type="button" class="ghost small" data-medit="${m.id}">Modifier</button><button type="button" class="ghost small" data-mmove="${m.id}">Réattribuer</button><button type="button" class="ghost small" data-mdel="${m.id}">Supprimer</button></div></td></tr>`).join('') || '<tr><td colspan="8" class="muted">Aucun matériel</td></tr>'}</tbody></table></div>
      <div class="row"><button type="button" class="ghost small" data-mfiche-all="1">Fiche de remise d'un salarié (PDF)</button></div>
      <p class="notice">Aucune retenue sur salaire n'est possible pour du matériel abîmé, sauf faute lourde.</p></div>` : ''}`;
  v.querySelectorAll('[data-mtab]').forEach((b) => b.addEventListener('click', () => { MAT_TAB = b.dataset.mtab; viewMateriel(v); }));
  if (MAT_TAB === 'qui') {
    matGrid($('#matgrid')).catch((e) => { $('#matgrid').textContent = e.message; });
    $('#mcols').addEventListener('click', () => matColumns($('#mcolsbox'), () => viewMateriel(v)));
  }
  v.querySelectorAll('[data-mbon]').forEach((b) => b.addEventListener('click', async () => { try { await api('POST', `/api/materiel/${b.dataset.mbon}/bon`); toast('Bon de remise envoyé à signer'); viewMateriel(v); } catch (e) { toast(e.message); } }));
  v.querySelectorAll('[data-medit]').forEach((b) => b.addEventListener('click', () => {
    const m = inv.items.find((x) => x.id === Number(b.dataset.medit));
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>${esc(m.title)}</h2><form id="mef" class="grid"><label>Désignation<input name="title" value="${esc(m.title)}" required></label>
      <label>Catégorie<select name="category">${Object.entries(C).map(([k, l]) => `<option value="${k}" ${k === m.category ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>N° de série<input name="ref" value="${esc(m.ref || '')}" data-allow-empty="1"></label><label>Remis le<input type="date" name="date" value="${m.date || ''}" data-allow-empty="1"></label>
      <label>Valeur (€)<input name="value" value="${m.value ?? ''}" data-allow-empty="1"></label><label>État<input name="condition" value="${esc(m.condition || '')}" data-allow-empty="1"></label>
      <div class="row"><button type="submit">Enregistrer</button><button type="button" class="ghost" id="mex">Annuler</button></div></form></div>`;
    document.body.appendChild(box);
    box.querySelector('#mex').addEventListener('click', () => box.remove());
    onSubmit(box.querySelector('#mef'), async (d) => { await api('PUT', `/api/materiel/${m.id}`, d); box.remove(); toast('Enregistré'); viewMateriel(v); });
  }));
  $('[data-mfiche-all]')?.addEventListener('click', () => {
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Fiche de remise</h2><label>Salarié<select id="mfsel">${empOpts()}</select></label><div class="row"><button type="button" id="mfgo">Télécharger</button><button type="button" class="ghost" id="mfx">Fermer</button></div></div>`;
    document.body.appendChild(box);
    box.querySelector('#mfx').addEventListener('click', () => box.remove());
    box.querySelector('#mfgo').addEventListener('click', () => download(`/api/materiel/fiche/${box.querySelector('#mfsel').value}.pdf`, 'remise-materiel.pdf').catch((e) => toast(e.message)));
  });
  v.querySelectorAll('[data-mf]').forEach((b) => b.addEventListener('click', () => { MAT_FILTER.status = b.dataset.mf; viewMateriel(v); }));
  if ($('#mhist')) tableFilters($('#mhist'), { name: 'materiel', types: C, typeLabel: 'Toutes les catégories' });
  if ($('#matf')) onSubmit($('#matf'), async (d) => { d.employee_id = Number(d.employee_id); d.bon = Boolean(d.bon); const r = await api('POST', '/api/materiel', d); toast(r.document_id ? 'Remise enregistrée : bon de remise envoyé pour signature' : 'Remise enregistrée'); viewMateriel(v); });
  $('#matimp')?.addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    const res = await fetch('/api/materiel/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) { toast(r.error || 'Import impossible'); return; }
    await viewMateriel(v);
    $('#matimpres').innerHTML = `<div class="alert ${r.skipped.length ? 'medium' : 'info'}">${r.created} matériel(s) repris.${r.skipped.length ? `<small>Non repris : ${r.skipped.slice(0, 15).map(esc).join(' · ')}${r.skipped.length > 15 ? '…' : ''}</small>` : ''}</div>`;
  });
  v.querySelectorAll('[data-mst]').forEach((s) => s.addEventListener('change', async () => { try { const r = await api('PUT', `/api/materiel/${s.dataset.mst}`, { status: s.value }); toast(r.document_id ? 'Statut mis à jour : bon de restitution envoyé au salarié' : 'Statut mis à jour'); viewMateriel(v); } catch (e) { toast(e.message); } }));
  v.querySelectorAll('[data-mdel]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Supprimer cette ligne de l\'inventaire ? (pour une restitution, changez plutôt le statut)')) return; await api('DELETE', `/api/materiel/${b.dataset.mdel}`); viewMateriel(v); }));
  v.querySelectorAll('[data-mmove]').forEach((b) => b.addEventListener('click', () => {
    const m = inv.items.find((x) => x.id === Number(b.dataset.mmove));
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Réattribuer « ${esc(m.title)} »</h2><form id="mmf"><label>Nouveau détenteur<select name="employee_id" required>${empOpts(m.employee_id)}</select></label>
      <label>Remis le<input type="date" name="date" value="${today()}"></label><label>État<input name="condition" value="${esc(m.condition || '')}" data-allow-empty="1"></label>
      <div class="row"><button type="submit">Réattribuer</button><button type="button" class="ghost" id="mmx">Annuler</button></div></form>
      <p class="small muted">Le nouveau détenteur devra confirmer la réception.</p></div>`;
    document.body.appendChild(box);
    box.querySelector('#mmx').addEventListener('click', () => box.remove());
    onSubmit(box.querySelector('#mmf'), async (d) => { await api('PUT', `/api/materiel/${m.id}`, { ...d, employee_id: Number(d.employee_id), status: 'remis' }); box.remove(); toast('Matériel réattribué'); viewMateriel(v); });
  }));
}

var DOC_FOCUS = null; // eslint-disable-line no-var -- document du coffre-fort à ouvrir au prochain affichage
/** Bloc « Mon matériel » du salarié : ce qui lui est remis, confirmation de réception, fiche à télécharger. */
async function myMaterielCard(box, reload) {
  const list = await api('GET', '/api/me/materiel').catch(() => []);
  if (!list.length) { box.remove(); return; }
  const held = list.filter((m) => ['remis', 'a_restituer'].includes(m.status));
  box.innerHTML = `<h2>Mon matériel professionnel</h2>
    ${held.map((m) => `<div class="doc"><div><strong>${esc(m.title)}</strong>${m.ref ? ` <small class="muted">n° ${esc(m.ref)}</small>` : ''}
        ${m.status === 'a_restituer' ? '<span class="pill bad">à restituer</span>' : ''}${m.ack_at ? `<span class="pill ok">reçu, confirmé le ${fr(m.ack_at.slice(0, 10))}</span>` : '<span class="pill warn">réception à confirmer</span>'}
        <small class="muted">${[m.date ? `Remis le ${fr(m.date)}` : '', m.condition ? `état : ${esc(m.condition)}` : ''].filter(Boolean).join(' · ')}</small></div>
      ${m.ack_at ? '' : `<button type="button" data-mack="${m.id}">J'ai bien reçu ce matériel</button>`}</div>`).join('') || '<p class="muted small">Aucun matériel en votre possession.</p>'}
    ${list.length > held.length ? `<details class="small"><summary>Matériel restitué (${list.length - held.length})</summary>${list.filter((m) => !held.includes(m)).map((m) => `<div>${esc(m.title)} — rendu le ${fr(m.returned_at)}</div>`).join('')}</details>` : ''}
    ${held.length ? `<div class="row" style="margin-top:8px"><button type="button" class="small" id="mfsign">Signer ma fiche de remise</button><button type="button" class="ghost small" id="mfme">Télécharger (PDF)</button></div>
      <p class="small muted">La fiche liste tout votre matériel. Elle s'ouvre pour lecture, puis le bouton « Signer » apparaît à côté d'elle, dans le dossier Matériel de votre coffre-fort.</p>` : ''}`;
  box.querySelectorAll('[data-mack]').forEach((b) => b.addEventListener('click', async () => { await api('POST', `/api/me/materiel/${b.dataset.mack}/ack`); toast('Merci, réception confirmée'); reload(); }));
  box.querySelector('#mfme')?.addEventListener('click', () => download(`/api/materiel/fiche/${ME.employee.id}.pdf`, 'remise-materiel.pdf').catch((e) => toast(e.message)));
  box.querySelector('#mfsign')?.addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try {
      const r = await api('POST', '/api/me/materiel/fiche');
      toast(r.existing ? 'Votre fiche vous attend : lisez-la, puis cliquez sur « Signer »' : 'Fiche ajoutée à votre coffre-fort : lisez-la, puis cliquez sur « Signer »');
      DOC_FOCUS = r.document_id; if (location.hash === '#/coffre') reload(); else location.hash = '#/coffre';
    } catch (e) { toast(e.message); ev.target.disabled = false; }
  });
}

// ---------------- Congés ----------------
let LEAVE_PRESET = null; // type présélectionné en arrivant sur « Absences » (ex. bouton du compteur RCC)
const LEAVE_TYPES = { CP: 'Congés payés', RECUP: 'Récupération (RCC)', SANS_SOLDE: 'Sans solde', MALADIE: 'Arrêt maladie', AUTRE: 'Autre absence' };
const STATUS = { pending: '<span class="pill warn">en attente</span>', approved: '<span class="pill ok">accepté</span>',
  refused: '<span class="pill bad">refusé</span>', cancelled: '<span class="pill">annulé</span>' };

// ---------------- Historique et filtres (composant commun) ----------------
let DIR = null, DIR_AT = 0;
/** Salariés (site de rattachement) et sites, gardés une minute. */
async function directory() {
  if (!DIR || Date.now() - DIR_AT > 60000) {
    const [emps, sites] = await Promise.all([api('GET', '/api/employees').catch(() => []), api('GET', '/api/sites').catch(() => [])]);
    DIR = { emps, site: new Map(emps.map((e) => [e.id, e.site_id])), sites }; DIR_AT = Date.now();
  }
  return DIR;
}
/**
 * Barre de filtres sur un tableau déjà affiché. Chaque ligne filtrable porte data-emp (salarié),
 * et selon le cas data-type, data-status, data-from / data-to (dates AAAA-MM-JJ).
 * opts : { name, types: {clé: libellé}, typeLabel, statuses, period (défaut true) }.
 */
async function tableFilters(table, opts = {}) {
  if (!table || table.dataset.filtered) return;
  table.dataset.filtered = '1';
  const d = await directory();
  const key = `zotrh-f-${opts.name || 'table'}`;
  let saved = {}; try { saved = JSON.parse(sessionStorage.getItem(key) || '{}'); } catch { saved = {}; }
  const sel = (f, label, o) => `<select data-f="${f}"><option value="">${label}</option>${Object.entries(o).map(([k, l]) => `<option value="${esc(k)}" ${saved[f] === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const bar = document.createElement('div'); bar.className = 'fbar';
  bar.innerHTML = `<input type="search" data-f="q" placeholder="${esc(opts.searchLabel || 'Rechercher un salarié…')}" value="${esc(saved.q || '')}">
    ${d.sites.length > 1 ? sel('site', 'Tous les sites', Object.fromEntries(d.sites.map((x) => [String(x.id), x.name]))) : ''}
    ${opts.types ? sel('type', opts.typeLabel || 'Tous les types', opts.types) : ''}${opts.statuses ? sel('status', 'Tous les statuts', opts.statuses) : ''}
    ${opts.period === false ? '' : `<label>Du <input type="date" data-f="from" value="${esc(saved.from || '')}"></label><label>au <input type="date" data-f="to" value="${esc(saved.to || '')}"></label>`}
    <span class="fcount small muted"></span><button type="button" class="ghost small" data-f="reset">Effacer</button><button type="button" class="ghost small" data-f="csv">Exporter (Excel)</button>`;
  (table.closest('.table-wrap') || table).before(bar);
  const rows = [...table.querySelectorAll('tbody tr')].filter((r) => r.dataset.emp !== undefined);
  const val = (f) => bar.querySelector(`[data-f="${f}"]`)?.value || '';
  const nrm = (x) => String(x || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const apply = () => {
    const f = { q: val('q'), site: val('site'), type: val('type'), status: val('status'), from: val('from'), to: val('to') };
    try { sessionStorage.setItem(key, JSON.stringify(f)); } catch { /* stockage indisponible */ }
    const words = nrm(f.q).split(/\s+/).filter(Boolean);
    let n = 0;
    for (const r of rows) {
      const name = nrm(r.dataset.name || r.cells[0]?.textContent);
      const from = r.dataset.from || '', to = r.dataset.to || from;
      const ok = words.every((w) => name.includes(w))
        && (!f.site || String(d.site.get(Number(r.dataset.emp)) ?? '') === f.site)
        && (!f.type || r.dataset.type === f.type) && (!f.status || r.dataset.status === f.status)
        && (!f.from || !to || to >= f.from) && (!f.to || !from || from <= f.to);
      r.hidden = !ok; if (ok) n++;
    }
    bar.querySelector('.fcount').textContent = `${n} / ${rows.length} ligne${rows.length > 1 ? 's' : ''}`;
  };
  bar.addEventListener('input', apply); bar.addEventListener('change', apply);
  bar.querySelector('[data-f="reset"]').addEventListener('click', () => { bar.querySelectorAll('input, select').forEach((x) => { x.value = ''; }); apply(); });
  bar.querySelector('[data-f="csv"]').addEventListener('click', () => {
    const cell = (x) => `"${String(x ?? '').replace(/\s+/g, ' ').trim().replace(/"/g, '""')}"`;
    const head = [...table.querySelectorAll('thead th')].map((th) => th.textContent);
    const lines = [head, ...rows.filter((r) => !r.hidden).map((r) => [...r.cells].map((c) => c.textContent))].map((r) => r.map(cell).join(';'));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    a.download = `${opts.name || 'historique'}-${today()}.csv`; a.click();
  });
  apply();
}

const timeTabs = (active) => `<div class="tabs">${[['#/temps-salaries', 'temps', 'Heures et compteurs'], ['#/ecarts', 'ecarts', 'Prévu / réalisé']].map(([h, k, l]) => `<a class="btnlike small ${active === k ? '' : 'ghost'}" href="${h}">${l}</a>`).join('')}</div>`;
const absTabs = (active) => ((NAV_ROLE || ME.user.role) === 'employee' ? '' : `<div class="tabs">${[['#/variables', 'variables', 'Éléments variables du mois'], ['#/conges', 'conges', 'Congés et absences'], ['#/arrets', 'arrets', 'Arrêts de travail']].map(([h, k, l]) => `<a class="btnlike small ${active === k ? '' : 'ghost'}" href="${h}">${l}</a>`).join('')}</div>`);
async function viewLeaves(v) {
  const mgr = (NAV_ROLE || ME.user.role) !== 'employee';
  const [leaves, me, rcc, accr] = await Promise.all([api('GET', '/api/leaves'), api('GET', '/api/me'),
    ME.employee ? api('GET', '/api/rcc') : null, api('GET', '/api/my-accruals')]);
  ME = me;
  const mine = leaves.filter((l) => l.employee_id === ME.employee?.id);
  // Vue Administration : on valide ; les propres demandes se font depuis « Mon espace salarié »
  const pending = mgr ? leaves.filter((l) => l.status === 'pending') : [];
  const history = mgr ? [...leaves].sort((a, b) => b.start_date.localeCompare(a.start_date)) : [];
  v.innerHTML = `<h1>${(NAV_ROLE || ME.user.role) === 'employee' ? 'Absences' : 'Absences et variables de paie'}</h1>${absTabs('conges')}
    ${mgr ? `<div class="card"><h2>À valider (${pending.length})</h2>${pending.map((l) => `<div class="alert low row" style="justify-content:space-between">
      <div><strong>${pn(l)}</strong>${l.employee_id === ME.employee?.id ? ' <span class="pill">votre demande</span>' : ''} — ${LEAVE_TYPES[l.type]}, du ${fr(l.start_date)} au ${fr(l.end_date)} (${l.hours ? `${num(l.hours)} h` : `${num(l.days)} j ouvrables`})
      ${l.comment ? `<small>${esc(l.comment)}</small>` : ''}</div>
      <div class="row"><button data-d="${l.id}" data-s="approved">Accepter</button><button class="ghost" data-d="${l.id}" data-s="refused">Refuser</button></div></div>`).join('') || '<p class="muted">Rien à valider.</p>'}
      <p class="small muted">${ME.employee ? 'Vos propres congés se demandent depuis « Mon espace salarié » (bouton en haut à gauche), comme pour tout salarié.' : 'Vos propres congés se demandent depuis votre compte personnel de salarié.'}</p></div>
    <div class="card"><h2>Historique des absences</h2><div class="table-wrap"><table id="lhist"><thead><tr><th>Salarié</th><th>Type</th><th>Période</th><th class="num">Durée</th><th>Statut</th></tr></thead><tbody>
      ${history.map((l) => `<tr data-emp="${l.employee_id}" data-type="${l.type}" data-status="${l.status}" data-from="${l.start_date}" data-to="${l.end_date}"><td>${pn(l)}</td><td>${LEAVE_TYPES[l.type]}</td><td>${fr(l.start_date)} → ${fr(l.end_date)}</td><td class="num">${l.hours ? `${num(l.hours)} h` : `${num(l.days)} j`}</td><td>${STATUS[l.status]}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Aucune absence sur les 60 derniers jours ni à venir.</td></tr>'}</tbody></table></div></div>` : ''}
    ${!mgr ? `<div class="card"><h2>Nouvelle demande</h2>
      <p class="muted small">Solde de congés payés : <strong>${num(ME.employee?.leave_balance_days)} j ouvrables</strong>${accr[0] ? ` (dont ${num(accr[0].days)} j acquis en ${monthLabel(accr[0].period)}, ajoutés automatiquement)` : ''}. Décompte du lundi au samedi, hors jours fériés (dont le 20 décembre).
      ${rcc?.overtime_mode === 'rcc' ? `<br>Compteur repos compensateur : <strong>${hhmm(Math.max(0, rcc.balance_minutes - rcc.pending_minutes))}</strong> disponibles pour une récupération.` : ''}</p>
      <form id="lf" class="grid">
        <label>Type<select name="type">${Object.entries(LEAVE_TYPES).filter(([k]) => k !== 'MALADIE').map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
        <div style="grid-column:1/-1">${rangeField({ label: 'Absence', min: today() })}</div>
        <label id="hrs" hidden>Heures de récupération (vide = heures planifiées)<input type="number" name="hours" step="0.25" min="0.25"></label>
        <label>Commentaire<input name="comment" maxlength="300"></label>
        <div><button type="submit">Envoyer la demande</button></div>
      </form></div>
    <div class="card" id="myarr"></div>` : ''}
    <div class="card row" style="justify-content:space-between"><span><strong>Qui est absent ?</strong> <span class="small muted">Les absences de l'équipe s'affichent dans l'agenda du Planning (vue Mois), en bandeaux sur les jours concernés.</span></span>
      <button type="button" class="ghost" id="toagenda">Voir l'agenda de l'équipe</button></div>
    ${!mgr ? `<div class="card"><h2>Mes demandes</h2><div class="table-wrap"><table>
      <thead><tr><th>Type</th><th>Période</th><th class="num">Jours</th><th>Statut</th><th></th></tr></thead>
      <tbody>${mine.map((l) => `<tr><td>${LEAVE_TYPES[l.type]}</td><td>${fr(l.start_date)} → ${fr(l.end_date)}</td><td class="num">${l.hours ? `${num(l.hours)} h` : num(l.days)}</td>
        <td>${STATUS[l.status]}</td><td>${l.status === 'pending' ? `<button class="ghost" data-c="${l.id}">Annuler</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Aucune demande</td></tr>'}</tbody>
    </table></div></div>` : ''}`;
  if ($('#myarr')) myArretsCard($('#myarr'), () => viewLeaves(v));
  if ($('#lhist')) tableFilters($('#lhist'), { name: 'conges', types: LEAVE_TYPES, statuses: { pending: 'En attente', approved: 'Acceptée', refused: 'Refusée', cancelled: 'Annulée' } });
  $('#toagenda').addEventListener('click', () => { PLAN_MODE = 'mois'; CAL_MONTH = today().slice(0, 7); location.hash = '#/planning'; });
  if ($('#lf')) { bindRange($('#lf')); $('#lf').type.addEventListener('change', (e) => { $('#hrs').hidden = e.target.value !== 'RECUP'; }); }
  if ($('#lf') && LEAVE_PRESET) { $('#lf').type.value = LEAVE_PRESET; $('#hrs').hidden = LEAVE_PRESET !== 'RECUP'; LEAVE_PRESET = null; $('#lf').scrollIntoView({ block: 'center' }); }
  if ($('#lf')) onSubmit($('#lf'), async (d) => { const r = await api('POST', '/api/leaves', d); toast(`Demande envoyée : ${r.hours ? `${num(r.hours)} h` : `${num(r.days)} j ouvrables`}`); router(); });
  v.querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', async () => {
    try { await api('POST', `/api/leaves/${b.dataset.d}/decide`, { status: b.dataset.s }); toast(b.dataset.s === 'approved' ? 'Congé accepté : le salarié est prévenu' : 'Demande refusée'); router(); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', async () => {
    try { await api('POST', `/api/leaves/${b.dataset.c}/cancel`); router(); } catch (e) { toast(e.message); }
  }));
}

// ---------------- Arrêts de travail ----------------
const ARRET_SECU = { carence: 'Carence Sécurité sociale', ij: 'IJSS' };
/** Envoi d'un avis d'arrêt (PDF ou photo) pour un arrêt. */
async function uploadArretDoc(id, file) {
  const headers = { 'Content-Type': file.type || 'application/pdf' };
  if (NAV_ROLE === 'employee' && ME && ME.user.role !== 'employee') headers['X-ZotRH-View'] = 'perso';
  const r = await fetch(`/api/arrets/${id}/document`, { method: 'POST', headers, body: file });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Envoi de l'avis impossible");
}
const arretFileOk = (f) => !f || (['application/pdf', 'image/png', 'image/jpeg'].includes(f.type) && f.size <= 10 * 1024 * 1024);

/** Carte du salarié : déclarer son arrêt avec la photo ou le PDF de l'avis, voir ses arrêts. */
/**
 * Période « du … au … » sur une seule ligne, avec un calendrier : premier clic = début, second clic = fin.
 * Les deux champs restent des champs de formulaire (names : start / end).
 */
function rangeField({ start = 'start_date', end = 'end_date', label = 'Période', min = '', startVal = '', endVal = '', required = true } = {}) {
  return `<div class="rangef" data-range data-min="${esc(min)}"><span class="rangef-l">${esc(label)}</span>
    <div class="rangef-in"><span>du</span><input type="date" name="${start}" value="${esc(startVal)}" ${min ? `min="${esc(min)}"` : ''} ${required ? 'required' : ''}><span>au</span><input type="date" name="${end}" value="${esc(endVal)}" ${min ? `min="${esc(min)}"` : ''} ${required ? 'required' : ''}>
      <button type="button" class="ghost small rangef-btn" aria-label="Choisir sur le calendrier">${ICO.cal}</button><small class="muted rangef-n"></small></div><div class="rangef-cal" hidden></div></div>`;
}
function bindRange(root) {
  root.querySelectorAll('[data-range]').forEach((w) => {
    if (w.dataset.bound) return; w.dataset.bound = '1';
    const [a, b] = w.querySelectorAll('input[type=date]'), cal = w.querySelector('.rangef-cal'), n = w.querySelector('.rangef-n');
    let month = (a.value || today()).slice(0, 7), picking = 'start';
    const count = () => { if (a.value && b.value && b.value >= a.value) { const d = Math.round((Date.parse(b.value) - Date.parse(a.value)) / 86400000) + 1; n.textContent = `${d} jour${d > 1 ? 's' : ''}`; } else n.textContent = ''; };
    const draw = () => {
      const [y, m] = month.split('-').map(Number), first = new Date(Date.UTC(y, m - 1, 1)), days = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const lead = (first.getUTCDay() + 6) % 7, min = w.dataset.min || '';
      const cells = [...Array(lead).fill(''), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
      cal.innerHTML = `<div class="rc-head"><button type="button" class="ghost small" data-rm="-1">‹</button><strong>${new Date(first).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</strong><button type="button" class="ghost small" data-rm="1">›</button></div>
        <div class="rc-grid">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((x) => `<span class="rc-dow">${x}</span>`).join('')}${cells.map((d) => (d ? `<button type="button" class="rc-day ${d === a.value || d === b.value ? 'sel' : ''} ${a.value && b.value && d > a.value && d < b.value ? 'in' : ''} ${d === today() ? 'today' : ''}" data-rd="${d}" ${min && d < min ? 'disabled' : ''}>${Number(d.slice(8))}</button>` : '<span></span>')).join('')}</div>
        <p class="small muted" style="margin:6px 0 0">${picking === 'start' ? 'Cliquez sur le premier jour' : 'Cliquez sur le dernier jour (inclus)'}</p>`;
      cal.querySelectorAll('[data-rm]').forEach((x) => x.addEventListener('click', () => { const d = new Date(Date.UTC(y, m - 1 + Number(x.dataset.rm), 1)); month = d.toISOString().slice(0, 7); draw(); }));
      cal.querySelectorAll('[data-rd]').forEach((x) => x.addEventListener('click', () => {
        const d = x.dataset.rd;
        if (picking === 'start' || (a.value && d < a.value)) { a.value = d; b.value = ''; picking = 'end'; } else { b.value = d; picking = 'start'; cal.hidden = true; }
        a.dispatchEvent(new Event('change', { bubbles: true })); b.dispatchEvent(new Event('change', { bubbles: true })); count(); if (!cal.hidden) draw();
      }));
    };
    const open = () => { month = (a.value || today()).slice(0, 7); picking = a.value && !b.value ? 'end' : 'start'; cal.hidden = false; draw(); };
    w.querySelector('.rangef-btn').addEventListener('click', () => (cal.hidden ? open() : (cal.hidden = true)));
    [a, b].forEach((x) => x.addEventListener('change', count));
    document.addEventListener('click', (ev) => { if (!w.contains(ev.target)) cal.hidden = true; });
    count();
  });
}

async function myArretsCard(box, reload) {
  const r = await api('GET', '/api/arrets').catch(() => ({ arrets: [], kinds: {} }));
  const K = r.kinds || {};
  box.innerHTML = `<h2>Arrêt de travail</h2>
    <details ${r.arrets.length ? '' : ''}><summary><strong>Déclarer un arrêt de travail</strong> <small class="muted">envoyez votre avis d'arrêt (volet employeur) sous 48 heures</small></summary>
    <form id="maf" class="grid">
      <label>Nature<select name="kind">${Object.entries(K).filter(([k]) => ['maladie', 'accident_travail', 'accident_trajet', 'maladie_pro'].includes(k)).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
      <fieldset class="efs arr-prol" style="grid-column:1/-1"><legend>S'agit-il d'une prolongation ?</legend><label class="row small"><input type="radio" name="prol" value="non" checked style="width:auto"> Non, c'est un nouvel arrêt</label>
        <label class="row small"><input type="radio" name="prol" value="oui" style="width:auto" ${r.arrets.some((a) => !a.parent_id) ? '' : 'disabled'}> Oui, prolongation d'un arrêt précédent${r.arrets.some((a) => !a.parent_id) ? '' : ' <small class="muted">(aucun arrêt précédent)</small>'}</label>
        <select name="parent_id" hidden><option value="">— Choisir l'arrêt prolongé —</option>${r.arrets.filter((a) => !a.parent_id).map((a) => `<option value="${a.id}">Arrêt du ${fr(a.start_date)} au ${fr(a.end_date)}</option>`).join('')}</select></fieldset>
      <div style="grid-column:1/-1">${rangeField({ label: 'Arrêt' })}</div>
      <label style="grid-column:1/-1">Avis d'arrêt (photo ou PDF)<input type="file" name="file" accept="application/pdf,image/png,image/jpeg"></label>
      <div><button type="submit">Envoyer</button></div>
    </form>
    <p class="small muted">Le service RH reçoit votre déclaration et la valide. Envoyez aussi les volets 1 et 2 à votre caisse d'assurance maladie (CGSS), sauf si votre médecin l'a fait en ligne.</p></details>
    ${r.arrets.length ? `<div class="table-wrap"><table><thead><tr><th>Arrêt</th><th>Période</th><th>Statut</th><th>Avis</th></tr></thead><tbody>
      ${r.arrets.map((a) => `<tr><td>${esc(a.kind_label)}${a.prolongation ? ' <span class="pill">prolongation</span>' : ''}</td><td>${fr(a.start_date)} → ${fr(a.end_date)}</td>
        <td>${a.status === 'pending' ? '<span class="pill warn">en attente de validation</span>' : '<span class="pill ok">enregistré</span>'}</td>
        <td>${a.document_id ? '<span class="pill ok">reçu</span>' : `<label class="ghost small linkbtn">Joindre<input type="file" hidden accept="application/pdf,image/png,image/jpeg" data-madoc="${a.id}"></label>`}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  const f = box.querySelector('#maf');
  bindRange(f);
  f.querySelectorAll('[name=prol]').forEach((rd) => rd.addEventListener('change', () => { const yes = f.prol.value === 'oui'; f.parent_id.hidden = !yes; f.parent_id.required = yes; if (!yes) f.parent_id.value = ''; f.kind.disabled = yes && Boolean(f.parent_id.value); }));
  f.parent_id.addEventListener('change', () => { f.kind.disabled = Boolean(f.parent_id.value); });
  onSubmit(f, async (d) => {
    const file = f.file.files[0];
    if (!arretFileOk(file)) throw new Error('Avis : PDF, PNG ou JPEG de 10 Mo maximum');
    const body = { kind: d.kind, start_date: d.start_date, end_date: d.end_date };
    if (d.parent_id) body.parent_id = Number(d.parent_id);
    const x = await api('POST', '/api/arrets', body);
    if (file) await uploadArretDoc(x.id, file);
    toast('Arrêt envoyé au service RH'); reload();
  });
  box.querySelectorAll('[data-madoc]').forEach((i) => i.addEventListener('change', async () => {
    const file = i.files[0]; if (!file) return;
    try { if (!arretFileOk(file)) throw new Error('PDF, PNG ou JPEG de 10 Mo maximum'); await uploadArretDoc(i.dataset.madoc, file); toast('Avis envoyé'); reload(); } catch (e) { toast(e.message); }
  }));
}

let ARRET_FILTER = 'current';
async function viewArrets(v) {
  const admin = ME.user.role === 'admin';
  const [r, emps] = await Promise.all([api('GET', '/api/arrets'), api('GET', '/api/employees')]);
  const K = r.kinds, t = today();
  const list = r.arrets.filter((a) => ARRET_FILTER === 'all' || (ARRET_FILTER === 'current' ? a.status === 'pending' || a.end_date >= addDaysStr(t, -45) || a.todo : a.status === 'pending'));
  const current = r.arrets.filter((a) => a.status === 'confirmed' && a.start_date <= t && a.end_date >= t);
  const late = r.arrets.reduce((s, a) => s + (a.late || 0), 0);
  const s = r.settings || {};
  const empOpts = emps.filter((e) => e.active).map((e) => `<option value="${e.id}">${pn(e)}</option>`).join('');
  v.innerHTML = `<h1>Absences et variables de paie</h1>${absTabs('arrets')}
    <div class="grid">
      <div class="card"><div class="muted small">Salariés en arrêt aujourd'hui</div><div class="kpi">${current.length}</div><div class="small muted">${current.map((a) => esc(a.employee)).join(', ') || '—'}</div></div>
      <div class="card"><div class="muted small">À valider</div><div class="kpi" style="color:${r.arrets.some((a) => a.status === 'pending') ? 'var(--danger)' : 'var(--ok)'}">${r.arrets.filter((a) => a.status === 'pending').length}</div><div class="small muted">déclarés par les salariés</div></div>
      <div class="card"><div class="muted small">Démarches en retard</div><div class="kpi" style="color:${late ? 'var(--danger)' : 'var(--ok)'}">${late}</div><div class="small muted">signalement DSN, déclaration d'accident, visite de reprise…</div></div>
    </div>
    ${admin ? `<div class="card"><details ${r.arrets.length ? '' : 'open'}><summary><strong>Enregistrer un arrêt</strong> <small class="muted">ou une prolongation</small></summary>
      <form id="arf"><div class="grid">
        <label>Salarié<select name="employee_id" required><option value="">— Choisir —</option>${empOpts}</select></label>
        <label>Nature<select name="kind">${Object.entries(K).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
        <fieldset class="efs arr-prol" style="grid-column:1/-1"><legend>S'agit-il d'une prolongation ?</legend>
          <label class="row small"><input type="radio" name="prol" value="non" checked style="width:auto"> Non, c'est un nouvel arrêt</label>
          <label class="row small"><input type="radio" name="prol" value="oui" style="width:auto"> Oui, prolongation d'un arrêt précédent</label>
          <select name="parent_id" hidden><option value="">— Choisissez d'abord le salarié —</option></select><small class="muted" id="arpno" hidden>Aucun arrêt précédent pour ce salarié : enregistrez un nouvel arrêt.</small></fieldset>
        <div style="grid-column:1/-1">${rangeField({ label: 'Arrêt' })}</div>
        <label id="aracc" hidden>Date de l'accident<input type="date" name="accident_date"></label>
        <label>Avis reçu le<input type="date" name="received_date" value="${t}"></label>
        <label class="check"><input type="checkbox" name="subrogation" ${s.subrogation ? 'checked' : ''}> Subrogation (l'entreprise perçoit les IJSS)</label>
        <label style="grid-column:1/-1">Avis d'arrêt (facultatif)<input type="file" name="file" accept="application/pdf,image/png,image/jpeg"></label>
      </div><button type="submit">Enregistrer</button></form></details></div>
    <div class="card"><details><summary><strong>Relancer un salarié</strong> <small class="muted">avis d'arrêt pas encore transmis : rappel de la règle en un clic</small></summary>
      <form id="arrl" class="grid"><label>Salarié<select name="employee_id" required><option value="">— Choisir —</option>${empOpts}</select></label>
        <label style="grid-column:span 2">Message (facultatif)<input name="message" maxlength="400" placeholder="ex. Nous n'avons pas reçu votre avis d'arrêt pour votre absence d'hier."></label>
        <div><button type="submit" class="ghost">Envoyer le rappel</button></div></form>
      <p class="small muted">Le salarié reçoit une notification et un e-mail (si activés) : « Transmettez votre avis d'arrêt (volet 3, pour l'employeur) dans les 48 heures, et envoyez les volets 1 et 2 à votre caisse (CGSS), sauf si votre médecin l'a fait en ligne. Déposez-le dans ZotRH. » Une relance par jour au maximum.</p></details></div>` : ''}
    <div class="card"><div class="row" style="justify-content:space-between">
      <div class="row">${[['current', 'En cours et récents'], ['pending', 'À valider'], ['all', 'Tous']].map(([k, l]) => `<button type="button" class="small ${ARRET_FILTER === k ? '' : 'ghost'}" data-af="${k}">${l}</button>`).join('')}</div></div>
      <div class="table-wrap"><table id="ahist"><thead><tr><th>Salarié</th><th>Nature</th><th>Période</th><th class="num">Jours</th><th>Maintien</th><th>Démarches</th><th></th></tr></thead><tbody>
      ${list.map((a) => `<tr data-emp="${a.employee_id}" data-type="${esc(a.kind)}" data-status="${esc(a.status)}" data-from="${a.start_date}" data-to="${a.end_date}"><td>${esc(a.employee)}</td><td>${esc(a.kind_label)}${a.prolongation ? ' <span class="pill">prolongation</span>' : ''}</td>
        <td>${fr(a.start_date)} → ${fr(a.end_date)}${a.reprise_date ? `<small class="muted" style="display:block">reprise le ${fr(a.reprise_date)}</small>` : ''}</td><td class="num">${a.days}</td>
        <td>${a.status === 'pending' ? '<span class="pill warn">à valider</span>' : a.eligible ? `<span class="small">${esc(a.rule || '')}</span>` : '<span class="small muted">pas de maintien</span>'}${a.subrogation ? ' <span class="pill">subrogation</span>' : ''}</td>
        <td>${a.late ? `<span class="pill bad">${a.late} en retard</span>` : a.todo ? `<span class="pill warn">${a.todo} à faire</span>` : a.status === 'confirmed' ? '<span class="pill ok">à jour</span>' : '—'}</td>
        <td><div class="acts"><button type="button" class="ghost small" data-ad="${a.id}">Ouvrir</button>${admin && !a.document_id ? `<button type="button" class="ghost small" data-arel="${a.employee_id}" title="Rappeler au salarié de transmettre son avis d'arrêt">Relancer</button>` : ''}</div></td></tr>`).join('') || '<tr><td colspan="7" class="muted">Aucun arrêt pour ce filtre.</td></tr>'}</tbody></table></div>
      <p class="notice">ZotRH calcule la carence, les indemnités journalières (estimation à remplacer par le montant réel de la CGSS) et le maintien de salaire, et les reporte sur le bulletin. Le signalement en DSN et la déclaration d'accident se font sur net-entreprises.fr.</p></div>
    ${admin ? `<div class="card"><details><summary><strong>Règle de maintien de salaire</strong> <small class="muted">${s.mode === 'ccn1516' ? 'convention 1516' : s.mode === 'custom' ? 'règle de l\'entreprise' : 'Code du travail'}</small></summary>
      <form id="asf"><div class="grid">
        <label>Règle<select name="mode"><option value="legal" ${s.mode === 'legal' ? 'selected' : ''}>Code du travail uniquement</option><option value="ccn1516" ${s.mode === 'ccn1516' ? 'selected' : ''}>Convention 1516 (organismes de formation), art. 12</option><option value="custom" ${s.mode === 'custom' ? 'selected' : ''}>Autre convention ou accord (à saisir)</option></select></label>
        <label>Jours de carence employeur (maladie)<input type="number" name="carence_days" min="0" max="30" value="${s.carence_days ?? ''}" data-allow-empty="1" placeholder="0"></label>
        <label>Ancienneté minimale (mois)<input type="number" name="min_months" min="0" max="120" value="${s.min_months ?? 12}"></label>
        <label class="check"><input type="checkbox" name="subrogation" ${s.subrogation ? 'checked' : ''}> Subrogation par défaut</label>
      </div>
      <div id="asph" ${s.mode === 'custom' ? '' : 'hidden'}><p class="small">Périodes de maintien (sur 12 mois glissants) :</p><div class="grid">
        ${[0, 1, 2].map((i) => `<label>Période ${i + 1} : jours<input type="number" name="d${i}" min="0" max="365" value="${s.phases?.[i]?.days ?? ''}" data-allow-empty="1"></label><label>à (%)<input type="number" name="p${i}" min="0" max="100" step="0.01" value="${s.phases?.[i]?.pct ?? ''}" data-allow-empty="1"></label>`).join('')}</div></div>
      <button type="submit">Enregistrer</button></form>
      <p class="small muted">ZotRH compare toujours avec le Code du travail (1 an d'ancienneté, 7 jours de carence sauf accident du travail, 30 jours à 90 % puis 30 jours à 66,66 %, plus 10 jours par tranche de 5 ans) et applique la règle la plus favorable au salarié. Convention 1516 : jours à 100 % selon l'ancienneté (30 à 90 jours). <strong>Vérifiez le nombre de jours de carence prévu par votre convention</strong> et ajustez-le ici.</p></details></div>` : ''}`;
  v.querySelectorAll('[data-af]').forEach((b) => b.addEventListener('click', () => { ARRET_FILTER = b.dataset.af; viewArrets(v); }));
  tableFilters($('#ahist'), { name: 'arrets', types: K, typeLabel: 'Toutes les natures', statuses: { pending: 'À valider', confirmed: 'Validé' } });
  v.querySelectorAll('[data-ad]').forEach((b) => b.addEventListener('click', () => arretDialog(Number(b.dataset.ad), () => viewArrets(v))));
  const relance = async (employee_id, message = '') => { try { await api('POST', '/api/arrets/relance', { employee_id: Number(employee_id), message }); toast('Rappel envoyé au salarié'); } catch (e) { toast(e.message); } };
  v.querySelectorAll('[data-arel]').forEach((b) => b.addEventListener('click', () => relance(b.dataset.arel, 'Nous n\'avons pas encore reçu votre avis d\'arrêt.')));
  if ($('#arrl')) onSubmit($('#arrl'), async (d) => { await relance(d.employee_id, d.message || ''); $('#arrl').reset(); });
  const f = $('#arf');
  if (f) {
    bindRange(f);
    const prolUi = () => {
      const yes = f.prol.value === 'oui', has = f.parent_id.options.length > 1;
      f.parent_id.hidden = !yes || !has; f.parent_id.required = yes && has; $('#arpno').hidden = !yes || has || !f.employee_id.value;
      if (!yes) f.parent_id.value = '';
      f.kind.disabled = Boolean(f.parent_id.value); acc();
    };
    f.querySelectorAll('[name=prol]').forEach((rd) => rd.addEventListener('change', prolUi));
    const parents = () => {
      const empId = Number(f.employee_id.value);
      f.parent_id.innerHTML = '<option value="">— Choisir l\'arrêt prolongé —</option>' + r.arrets.filter((a) => a.employee_id === empId && !a.parent_id && a.status !== 'cancelled').map((a) => `<option value="${a.id}">Arrêt du ${fr(a.start_date)} (${esc(a.kind_label)})</option>`).join('');
    };
    f.employee_id.addEventListener('change', () => { parents(); prolUi(); });
    const acc = () => { $('#aracc').hidden = !['accident_travail', 'accident_trajet'].includes(f.kind.value) || Boolean(f.parent_id.value); };
    f.kind.addEventListener('change', acc); f.parent_id.addEventListener('change', () => { f.kind.disabled = Boolean(f.parent_id.value); acc(); });
    onSubmit(f, async (d) => {
      const file = f.file.files[0];
      if (!arretFileOk(file)) throw new Error('Avis : PDF, PNG ou JPEG de 10 Mo maximum');
      const body = { employee_id: Number(d.employee_id), kind: d.kind, start_date: d.start_date, end_date: d.end_date, received_date: d.received_date, subrogation: d.subrogation };
      if (d.parent_id) body.parent_id = Number(d.parent_id);
      if (d.accident_date) body.accident_date = d.accident_date;
      const x = await api('POST', '/api/arrets', body);
      if (file) await uploadArretDoc(x.id, file);
      toast('Arrêt enregistré'); arretDialog(x.id, () => viewArrets(v));
    });
  }
  const sf = $('#asf');
  if (sf) {
    sf.mode.addEventListener('change', () => { $('#asph').hidden = sf.mode.value !== 'custom'; });
    onSubmit(sf, async (d) => {
      const phases = [0, 1, 2].map((i) => ({ days: d[`d${i}`], pct: d[`p${i}`] })).filter((p) => p.days);
      await api('PUT', '/api/arrets-settings', { mode: d.mode, carence_days: d.carence_days, min_months: d.min_months, subrogation: d.subrogation, phases });
      toast('Règle enregistrée'); viewArrets(v);
    });
  }
}

/** Détail d'un arrêt : calcul jour par jour, effet sur la paie, démarches, reprise. */
async function arretDialog(id, reload) {
  const a = await api('GET', `/api/arrets/${id}`);
  const admin = ME.user.role === 'admin';
  const box = document.createElement('div'); box.className = 'overlay';
  const seg = (x) => `<tr><td>${fr(x.start)} → ${fr(x.end)}</td><td class="num">${x.days}</td><td>${x.secu === 'carence' ? '<span class="pill warn">carence</span>' : `IJSS${x.ijRate && x.ijRate !== 0.5 && x.ijRate !== 1 ? ` (${Math.round(x.ijRate * 100)} %)` : ''}`}</td><td>${x.pct ? `<strong>${num(x.pct)} %</strong>` : '<span class="muted">non maintenu</span>'}</td></tr>`;
  const FLAG = { avis: 'received_date', dsn: 'dsn_signaled_at', dat: 'at_declared_at', reprise: 'reprise_visit_date', reprise_dsn: 'reprise_signaled_at', prev: 'prevoyance_at' };
  box.innerHTML = `<div class="card dialog wide"><div class="row" style="justify-content:space-between"><h2>${esc(a.employee)} — ${esc(a.kind_label)}</h2><button type="button" class="ghost small" id="adx">Fermer</button></div>
    <p>${a.prolongation ? '<span class="pill">prolongation</span> ' : ''}Du <strong>${fr(a.start_date)}</strong> au <strong>${fr(a.end_date)}</strong> (${a.days} jours)${a.chain && a.chain.count > 1 ? ` · arrêt complet du ${fr(a.chain.start)} au ${fr(a.chain.end)} (${a.chain.days} jours, ${a.chain.count} avis)` : ''}
      ${a.status === 'pending' ? '<br><span class="pill warn">déclaré par le salarié, à valider</span>' : ''}${a.document_id ? ' <span class="pill ok">avis reçu (coffre-fort › Arrêts de travail)</span>' : ' <span class="pill warn">avis non reçu</span>'}</p>
    ${a.status === 'confirmed' ? `<h3>Calcul</h3>
    <p class="small">${a.eligible ? `Maintien de salaire selon <strong>${esc(a.rule)}</strong> (règle la plus favorable)` : `Pas de maintien de salaire par l'employeur${a.seniority_years < 1 ? " (moins d'un an d'ancienneté)" : ''}`} · ancienneté ${a.seniority_years} an(s)${a.used_before ? ` · ${a.used_before} jour(s) déjà indemnisé(s) sur les 12 mois précédents` : ''}</p>
    <div class="table-wrap"><table><thead><tr><th>Période</th><th class="num">Jours</th><th>Sécurité sociale</th><th>Employeur</th></tr></thead><tbody>${(a.segments || []).map(seg).join('')}</tbody></table></div>
    <p class="small">IJSS : <strong>${a.ij.daily != null ? `${num(a.ij.daily.toFixed(2))} € brut par jour${a.ij.daily80 ? ` (puis ${num(a.ij.daily80.toFixed(2))} € après 28 jours)` : ''}` : 'montant inconnu'}</strong>
      ${a.ij.estimated ? `<span class="pill warn">estimation</span> <small class="muted">${esc(a.ij.note || '')}${a.ij.source ? `, d'après ${esc(a.ij.source)}` : ''}</small>` : '<span class="pill ok">montant réel</span>'}</p>
    ${(a.months || []).length ? `<h3>Sur les bulletins</h3><div class="table-wrap"><table><thead><tr><th>Mois</th><th>Heures maintenues</th><th class="num">IJSS brutes</th><th class="num">IJSS nettes</th></tr></thead><tbody>
      ${a.months.map((m) => `<tr><td>${monthLabel(m.period)}</td><td>${m.phases.map((p) => `${num(p.hours)} h à ${num(p.pct)} %`).join(', ') || '—'}</td><td class="num">${m.ij_days} j · ${euros(Math.round(m.ij_gross * 100))}</td><td class="num">${euros(Math.round(m.ij_net * 100))}${m.subrogation ? ' <small class="muted">versées par vous</small>' : ''}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted">${a.subrogation ? "Subrogation : vous versez le salaire maintenu et recevez les IJSS de la CGSS ; le bulletin déduit les IJSS brutes et ajoute les IJSS nettes." : "Sans subrogation : la CGSS verse les IJSS au salarié, le bulletin ne porte que le complément employeur."} Dans Bulletins de paie, utilisez « Recalculer depuis le temps » pour reprendre l'arrêt.</p>` : ''}
    ${a.checklist ? `<h3>Démarches</h3><div class="arr-tasks">${a.checklist.map((x) => `<div class="arr-task ${x.done ? 'done' : ''} ${x.late ? 'late' : ''}">
      ${x.info ? '<span class="pill">info</span>' : admin && FLAG[x.key] ? `<label class="check"><input type="checkbox" data-flag="${FLAG[x.key]}" ${x.done ? 'checked' : ''}> </label>` : x.done ? '✓' : '•'}
      <span>${esc(x.text)}${x.due && !x.done ? ` <small class="${x.late ? 'bad' : 'muted'}">— avant le ${fr(x.due)}${x.late ? ' (en retard)' : ''}</small>` : ''}</span></div>`).join('')}</div>
      <p class="small"><a href="https://www.net-entreprises.fr" target="_blank" rel="noopener">net-entreprises.fr</a> : signalement d'arrêt en DSN, déclaration d'accident du travail.</p>` : ''}` : ''}
    ${admin ? `<h3>Mettre à jour</h3><form id="aduf"><div class="grid">
      <label>Fin de l'arrêt<input type="date" name="end_date" value="${a.end_date}"></label>
      <label>Reprise anticipée le<input type="date" name="reprise_date" value="${a.reprise_date || ''}" data-allow-empty="1"></label>
      <label>IJSS réelles (€ brut / jour)<input name="ijss_daily" inputmode="decimal" value="${a.ij && !a.ij.estimated && a.ij.daily != null ? num(a.ij.daily) : ''}" data-allow-empty="1" placeholder="relevé CGSS / ameli"></label>
      <label class="check"><input type="checkbox" name="subrogation" ${a.subrogation ? 'checked' : ''}> Subrogation</label>
      <label style="grid-column:1/-1">Avis d'arrêt<input type="file" name="file" accept="application/pdf,image/png,image/jpeg"></label>
    </div><div class="row"><button type="submit">Enregistrer</button>${a.status === 'pending' ? '<button type="button" id="adok">Valider l\'arrêt</button>' : ''}<button type="button" class="ghost" id="addel">Annuler cet arrêt${a.prolongations.length ? ' et ses prolongations' : ''}</button></div></form>` : ''}</div>`;
  document.body.appendChild(box);
  const close = () => { box.remove(); reload(); };
  box.querySelector('#adx').addEventListener('click', close);
  box.querySelectorAll('[data-flag]').forEach((c) => c.addEventListener('change', async () => {
    try { await api('PUT', `/api/arrets/${id}`, { [c.dataset.flag]: c.checked ? today() : null }); box.remove(); arretDialog(id, reload); } catch (e) { toast(e.message); }
  }));
  const uf = box.querySelector('#aduf');
  if (uf) {
    onSubmit(uf, async (d) => {
      const file = uf.file.files[0];
      if (!arretFileOk(file)) throw new Error('Avis : PDF, PNG ou JPEG de 10 Mo maximum');
      await api('PUT', `/api/arrets/${id}`, { end_date: d.end_date, reprise_date: d.reprise_date || null, ijss_daily: d.ijss_daily ?? '', subrogation: d.subrogation });
      if (file) await uploadArretDoc(id, file);
      toast('Arrêt mis à jour'); box.remove(); arretDialog(id, reload);
    });
    box.querySelector('#adok')?.addEventListener('click', async () => { try { await api('POST', `/api/arrets/${id}/confirm`); toast('Arrêt validé'); box.remove(); arretDialog(id, reload); } catch (e) { toast(e.message); } });
    box.querySelector('#addel').addEventListener('click', async () => { if (!confirm("Annuler cet arrêt ? L'absence sera retirée du planning et de la paie.")) return; try { await api('DELETE', `/api/arrets/${id}`); toast('Arrêt annulé'); close(); } catch (e) { toast(e.message); } });
  }
}

// ---------------- Notes de frais ----------------
const FRAIS_PILL = { pending: '<span class="pill warn">en attente</span>', approved: '<span class="pill ok">validée</span>', refused: '<span class="pill bad">refusée</span>' };
async function uploadFraisDoc(id, file) {
  const headers = { 'Content-Type': file.type || 'image/jpeg' };
  if (NAV_ROLE === 'employee' && ME && ME.user.role !== 'employee') headers['X-ZotRH-View'] = 'perso';
  const r = await fetch(`/api/frais/${id}/justificatif`, { method: 'POST', headers, body: file });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Envoi du justificatif impossible');
}
/** Photo du ticket : réduite à 1600 px en JPEG avant l'envoi (plus léger, sans métadonnées de position). */
function shrinkReceipt(file) {
  if (!file || file.type === 'application/pdf' || !file.type.startsWith('image/')) return Promise.resolve(file);
  return new Promise((resolve) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      c.toBlob((b) => resolve(b ? new File([b], 'justificatif.jpg', { type: 'image/jpeg' }) : file), 'image/jpeg', 0.85);
    };
    img.onerror = () => resolve(file);
    img.src = url;
  });
}

async function viewFrais(v) {
  const mgr = (NAV_ROLE || ME.user.role) !== 'employee';
  const d = await api('GET', '/api/frais');
  const money = (x) => (x.amount != null ? euros(Math.round(x.amount * 100)) : x.km != null ? 'tarif au km à définir' : '—');
  if (mgr) {
    const pending = d.claims.filter((x) => x.status === 'pending');
    v.innerHTML = `<h1>Notes de frais</h1>
      <div class="card"><h2>À valider (${pending.length})</h2>${pending.map((x) => `<div class="alert low row" style="justify-content:space-between;align-items:flex-start">
        <div><strong>${pn(x)}</strong> — ${esc(x.category_label)} du ${fr(x.date)} : <strong>${money(x)}</strong>${x.km != null ? ` (${num(x.km)} km)` : ''}
          <small>${esc(x.label)}${x.comment ? ` · ${esc(x.comment)}` : ''}</small>
          ${x.document_id ? `<button type="button" class="linkbtn small" data-fdoc="${x.id}">Voir le justificatif</button>` : x.category === 'km' ? '' : '<small class="warn-t">justificatif manquant</small>'}</div>
        <div class="row"><button type="button" data-fok="${x.id}">Valider</button><button type="button" class="ghost" data-fno="${x.id}">Refuser</button></div></div>`).join('') || '<p class="muted">Rien à valider.</p>'}
        <p class="small muted">Une note validée est ajoutée à la Préparation de la paie du mois en cours (remboursement non soumis, ajouté au net). Kilomètres : tarif au km des paramètres de paie${d.km_rate ? ` (${num(d.km_rate)} €/km)` : ' (non renseigné)'}.</p></div>
      <div class="card"><h2>Historique (6 derniers mois)</h2><div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Date</th><th>Dépense</th><th class="num">Montant</th><th>Statut</th><th>Paie</th></tr></thead><tbody>
        ${d.claims.filter((x) => x.status !== 'pending').map((x) => `<tr><td>${pn(x)}</td><td>${fr(x.date)}</td><td>${esc(x.category_label)}<small class="muted" style="display:block">${esc(x.label)}</small></td>
          <td class="num">${money(x)}</td><td>${FRAIS_PILL[x.status]}${x.status === 'refused' && x.comment ? `<small class="muted" style="display:block">${esc(x.comment)}</small>` : ''}</td><td>${x.period ? monthLabel(x.period) : '—'}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Aucune note traitée.</td></tr>'}</tbody></table></div></div>
      <p class="notice">Justificatifs conservés dans le coffre-fort de chaque salarié (dossier « Notes de frais »). Repas, nuitées : l'Urssaf fixe des limites d'exonération ; au-delà, le remboursement peut être soumis à cotisations.</p>`;
    v.querySelectorAll('[data-fdoc]').forEach((b) => b.addEventListener('click', () => window.open(`/api/frais/${b.dataset.fdoc}/justificatif`, '_blank')));
    v.querySelectorAll('[data-fok]').forEach((b) => b.addEventListener('click', async () => {
      try { const r = await api('POST', `/api/frais/${b.dataset.fok}/decide`, { status: 'approved' }); toast(`Note validée : remboursée sur la paie de ${monthLabel(r.period)}`); viewFrais(v); } catch (e) { toast(e.message); }
    }));
    v.querySelectorAll('[data-fno]').forEach((b) => b.addEventListener('click', async () => {
      const comment = prompt('Motif du refus (le salarié le verra) :'); if (!comment) return;
      try { await api('POST', `/api/frais/${b.dataset.fno}/decide`, { status: 'refused', comment }); toast('Note refusée'); viewFrais(v); } catch (e) { toast(e.message); }
    }));
    return;
  }
  v.innerHTML = `<h1>Mes notes de frais</h1>
    <div class="card"><h2>Nouvelle note</h2><form id="nff"><div class="grid">
      <label>Type de dépense<select name="category">${Object.entries(d.categories).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
      <label>Date<input type="date" name="date" required max="${today()}" value="${today()}"></label>
      <label id="nfamt">Montant TTC (€)<input name="amount" inputmode="decimal" placeholder="ex. 18,50"></label>
      <label id="nfkm" hidden>Kilomètres<input name="km" inputmode="decimal" placeholder="aller et retour"></label>
      <label style="grid-column:1/-1">Objet<input name="label" required maxlength="150" placeholder="ex. Déjeuner client Saint-Pierre, parking aéroport…"></label>
      <label style="grid-column:1/-1" id="nfdoc">Justificatif (photo du ticket ou PDF)<input type="file" name="file" accept="image/*,application/pdf" capture="environment"></label>
    </div><button type="submit">Envoyer</button></form>
    <p class="small muted">Votre responsable ou le service RH valide la note ; elle est remboursée avec votre salaire${d.km_rate ? `. Kilomètres : ${num(d.km_rate)} € par km` : ''}.</p></div>
    <div class="card"><h2>Mes notes</h2><div class="frais-list">
      ${d.claims.map((x) => `<div class="frais-item"><div class="row" style="justify-content:space-between;align-items:flex-start;gap:8px">
          <span><strong>${esc(x.label)}</strong><small class="muted" style="display:block">${fr(x.date)} · ${esc(x.category_label)}${x.km != null ? ` · ${num(x.km)} km` : ''}</small></span>
          <strong style="white-space:nowrap">${money(x)}</strong></div>
        <div class="row" style="justify-content:space-between;gap:8px;margin-top:6px"><span>${FRAIS_PILL[x.status]}${x.status === 'approved' && x.period ? ` <small class="muted">remboursée sur la paie de ${monthLabel(x.period)}</small>` : ''}${x.status === 'refused' && x.comment ? ` <small class="muted">${esc(x.comment)}</small>` : ''}</span>
          ${x.status === 'pending' ? `<span class="row" style="gap:6px">${!x.document_id && x.category !== 'km' ? `<label class="linkbtn small">Joindre le justificatif<input type="file" hidden accept="image/*,application/pdf" data-fj="${x.id}"></label>` : ''}<button type="button" class="ghost small" data-fdel="${x.id}">Retirer</button></span>` : ''}</div></div>`).join('') || '<p class="muted">Aucune note.</p>'}</div></div>`;
  const f = $('#nff');
  const sync = () => { const km = f.category.value === 'km'; $('#nfkm').hidden = !km; $('#nfamt').hidden = km; $('#nfdoc').hidden = km; };
  f.category.addEventListener('change', sync); sync();
  onSubmit(f, async (x) => {
    const file = f.file.files[0];
    if (x.category !== 'km' && !file) throw new Error('Ajoutez la photo du justificatif');
    if (file && file.size > 15 * 1024 * 1024) throw new Error('Fichier trop lourd (15 Mo maximum)');
    const r = await api('POST', '/api/frais', { category: x.category, date: x.date, label: x.label, amount: x.amount, km: x.km });
    if (file && x.category !== 'km') await uploadFraisDoc(r.id, await shrinkReceipt(file));
    toast('Note envoyée'); viewFrais(v);
  });
  v.querySelectorAll('[data-fj]').forEach((i) => i.addEventListener('change', async () => {
    try { await uploadFraisDoc(i.dataset.fj, await shrinkReceipt(i.files[0])); toast('Justificatif ajouté'); viewFrais(v); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-fdel]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Retirer cette note ?')) return; try { await api('DELETE', `/api/frais/${b.dataset.fdel}`); viewFrais(v); } catch (e) { toast(e.message); } }));
}

// ---------------- Application installable, mises à jour et notifications ----------------
let INSTALL_PROMPT = null;
const IS_STANDALONE = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const IS_IOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); INSTALL_PROMPT = e; document.querySelectorAll('[data-install]').forEach((b) => { b.hidden = false; }); });
window.addEventListener('appinstalled', () => { INSTALL_PROMPT = null; toast('ZotRH est installée sur cet appareil'); });

/** Mise à jour de l'application : la nouvelle version s'installe en arrière-plan, un bandeau propose de l'ouvrir. */
function showUpdateBanner(reg) {
  if ($('#updbar')) return;
  const bar = document.createElement('div'); bar.id = 'updbar'; bar.className = 'updbar';
  bar.innerHTML = '<span>Une nouvelle version de ZotRH est disponible.</span><button type="button">Mettre à jour</button>';
  bar.querySelector('button').addEventListener('click', () => { reg.waiting?.postMessage('skipWaiting'); bar.remove(); });
  document.body.appendChild(bar);
  // Application en arrière-plan : la mise à jour s'applique sans rien demander
  const silent = () => { if (document.hidden && reg.waiting) reg.waiting.postMessage('skipWaiting'); };
  document.addEventListener('visibilitychange', silent);
}
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // Rechargement seulement lors d'une mise à jour (pas à la première installation, pendant qu'on saisit son mot de passe)
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloading) { reloading = true; location.reload(); } });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      if (reg.waiting && navigator.serviceWorker.controller) showUpdateBanner(reg);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(reg); });
      });
      // Vérifie les nouvelles versions à chaque retour sur l'application, et toutes les heures
      document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
      setInterval(() => reg.update().catch(() => {}), 3600 * 1000);
    }).catch(() => {});
  });
}

const b64ToBytes = (b) => { const p = '='.repeat((4 - (b.length % 4)) % 4); const s = atob((b + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...s].map((c) => c.charCodeAt(0))); };
async function pushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function enablePush() {
  if (!('Notification' in window) || !('PushManager' in window)) throw new Error(IS_IOS() && !IS_STANDALONE() ? "Sur iPhone, installez d'abord ZotRH sur l'écran d'accueil, puis ouvrez-la depuis l'icône." : 'Cet appareil ou ce navigateur ne permet pas les notifications.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications refusées : autorisez-les dans les réglages du navigateur pour ZotRH.');
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await api('GET', '/api/push/key');
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  await api('POST', '/api/push/subscribe', { subscription: sub.toJSON(), device: `${IS_IOS() ? 'iPhone/iPad' : /android/i.test(navigator.userAgent) ? 'Android' : 'Ordinateur'}${IS_STANDALONE() ? ' (application)' : ''}` });
}
async function disablePush() {
  const sub = await pushSubscription();
  if (sub) { await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
}

async function viewAppli(v) {
  const [sub, st, ver] = await Promise.all([pushSubscription().catch(() => null), api('GET', '/api/push/status').catch(() => ({ devices: 0 })), api('GET', '/api/version').catch(() => ({}))]);
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const mgr = (NAV_ROLE || ME.user.role) !== 'employee';
  v.innerHTML = `<h1>Application et notifications</h1>
    <div class="card"><h2>Installer ZotRH sur cet appareil</h2>
      ${IS_STANDALONE() ? '<p><span class="pill ok">installée</span> Vous utilisez l\'application ZotRH.</p>'
      : IS_IOS() ? `<ol class="small steps2fa"><li>Dans Safari, touchez le bouton <strong>Partager</strong> (carré avec une flèche vers le haut).</li><li>Choisissez <strong>« Sur l'écran d'accueil »</strong>, puis <strong>Ajouter</strong>.</li><li>Ouvrez ZotRH depuis la nouvelle icône : elle s'ouvre en plein écran, comme une application.</li></ol>`
      : `<p class="small">ZotRH s'installe comme une application, gratuitement et sans passer par un magasin d'applications : une icône sur l'écran d'accueil, l'ouverture en plein écran, les notifications.</p>
        <button type="button" data-install ${INSTALL_PROMPT ? '' : 'hidden'}>Installer l'application</button>
        <p class="small muted" ${INSTALL_PROMPT ? 'hidden' : ''}>Si le bouton n'apparaît pas : menu du navigateur (⋮) › « Installer l'application » ou « Ajouter à l'écran d'accueil ».</p>`}
      <p class="small muted">Mises à jour automatiques : à chaque nouvelle version de ZotRH, l'application installée se met à jour toute seule (un bandeau « Mettre à jour » apparaît si elle est ouverte). Rien à télécharger.${ver.version ? ` Version : ${esc(ver.version)}.` : ''}</p></div>
    <div class="card"><h2>Notifications</h2>
      <p class="small">${mgr ? 'Demandes de congé, notes de frais et arrêts à valider, annonces à valider, messages privés.' : 'Réponse à vos demandes de congé et notes de frais, nouveau document dans votre coffre-fort (bulletin, document à signer), messages privés.'} Le contenu reste discret : ni montant, ni motif.</p>
      ${!supported ? `<p class="small warn-t">${IS_IOS() && !IS_STANDALONE() ? "Sur iPhone et iPad, les notifications fonctionnent une fois ZotRH installée sur l'écran d'accueil (iOS 16.4 ou plus récent)." : 'Ce navigateur ne permet pas les notifications.'}</p>`
      : sub ? `<p><span class="pill ok">activées sur cet appareil</span>${st.devices > 1 ? ` <small class="muted">${st.devices} appareils au total</small>` : ''}</p><div class="row"><button type="button" class="ghost" id="pushtest">Envoyer une notification d'essai</button><button type="button" class="ghost" id="pushoff">Désactiver sur cet appareil</button></div>`
      : `<button type="button" id="pushon">Activer les notifications sur cet appareil</button>${st.devices ? ` <small class="muted">déjà activées sur ${st.devices} autre(s) appareil(s)</small>` : ''}`}</div>`;
  v.querySelectorAll('[data-install]').forEach((b) => b.addEventListener('click', async () => { if (!INSTALL_PROMPT) return; INSTALL_PROMPT.prompt(); await INSTALL_PROMPT.userChoice.catch(() => {}); INSTALL_PROMPT = null; viewAppli(v); }));
  $('#pushon')?.addEventListener('click', async () => { try { await enablePush(); toast('Notifications activées'); viewAppli(v); } catch (e) { toast(e.message); } });
  $('#pushoff')?.addEventListener('click', async () => { await disablePush(); toast('Notifications désactivées sur cet appareil'); viewAppli(v); });
  $('#pushtest')?.addEventListener('click', async () => { const r = await api('POST', '/api/push/test').catch((e) => { toast(e.message); return null; }); if (r) toast(r.sent ? 'Notification envoyée' : "Aucun appareil n'a reçu la notification : désactivez puis réactivez"); });
}

// ---------------- Logo et modèles de documents ----------------
/** E-mails automatiques (Brevo) : clé saisie une fois, jamais réaffichée ; catégories ; test ; journal. */
async function mailCard(box) {
  if (!box) return;
  const m = await api('GET', '/api/mail/settings');
  box.innerHTML = `<h2>E-mails automatiques (Brevo)</h2>
    <p class="small">ZotRH envoie un e-mail en plus des notifications de l'application : invitations, documents à signer, bulletins, congés, et un récapitulatif chaque matin pour les administrateurs. Le contenu reste sobre (aucun montant, aucun motif médical, aucun document joint) : le salarié se connecte pour voir le détail.</p>
    ${m.has_key && !m.own_key ? `<div class="alert info small">E-mails fournis par ZotRH : rien à configurer. ${m.active ? 'Ils sont <strong>activés</strong> pour votre structure' : 'Ils sont <strong>désactivés</strong> pour votre structure'} ; les réponses des salariés arrivent à ${esc(m.reply_to || 'votre adresse')}. Vous pouvez choisir les catégories ci-dessous, ou utiliser votre propre compte Brevo (facultatif).</div>` : ''}
    <details class="small"><summary><strong>${m.has_key && !m.own_key ? 'Utiliser mon propre compte Brevo (facultatif)' : 'Comment obtenir la clé Brevo (gratuit, 300 e-mails par jour)'}</strong></summary><ol>
      <li>Créez un compte gratuit sur brevo.com.</li><li>Dans Brevo : <em>Expéditeurs, domaines et IP dédiées › Expéditeurs</em>, ajoutez l'adresse qui enverra les e-mails (ex. rh@votre-domaine.re) et validez-la avec le lien reçu.</li>
      <li>Pour éviter les indésirables, authentifiez votre domaine dans <em>Domaines</em> (Brevo indique les enregistrements à ajouter chez votre hébergeur, par exemple OVH).</li>
      <li>Dans <em>SMTP & API › Clés API</em>, créez une clé et collez-la ci-dessous. Elle est chiffrée et ne s'affichera plus jamais, même pour vous.</li></ol></details>
    <form id="mlf"><div class="grid">
      <label>Clé d'API Brevo<input type="password" name="api_key" autocomplete="off" placeholder="${m.has_key ? '•••••••• (enregistrée — laissez vide pour la garder)' : 'xkeysib-…'}" data-allow-empty="1"></label>
      <label>Adresse d'expéditeur (validée dans Brevo)<input type="email" name="sender_email" value="${esc(m.sender_email)}" data-allow-empty="1" placeholder="rh@votre-domaine.re"></label>
      <label>Nom affiché<input name="sender_name" value="${esc(m.sender_name)}" maxlength="80" data-allow-empty="1"></label>
      <label>Les réponses arrivent à (facultatif)<input type="email" name="reply_to" value="${esc(m.reply_to || '')}" data-allow-empty="1" placeholder="ex. votre adresse pro : rh@votre-domaine.re"></label></div>
      <label class="row small"><input type="checkbox" name="prefer_pro" ${m.prefer_pro ? 'checked' : ''} style="width:auto"> Envoyer à l'adresse e-mail <strong>professionnelle</strong> de la fiche (salariés et administrateurs) quand elle est renseignée, plutôt qu'à l'adresse de connexion</label>
      <label class="row small"><input type="checkbox" name="enabled" ${m.active ? 'checked' : ''} style="width:auto"> <strong>Activer les e-mails automatiques</strong></label>
      <fieldset class="efs"><legend>Ce qui part par e-mail</legend>${Object.entries(m.labels).map(([k, l]) => `<label class="row small"><input type="checkbox" name="c_${k}" ${m.categories[k] ? 'checked' : ''} style="width:auto"> ${esc(l)}</label>`).join('')}</fieldset>
      <div class="row"><button type="submit">Enregistrer</button>${m.has_key ? '<button type="button" class="ghost" id="mltest">M\'envoyer un e-mail de test</button><button type="button" class="ghost" id="mlrecap">Envoyer le récapitulatif maintenant</button>' : ''}
        ${m.own_key ? '<button type="button" class="ghost small" id="mldel">Supprimer la clé</button>' : ''}</div></form>
    <p class="small muted">État : ${m.enabled ? `<span class="pill ok">actifs</span> · ${m.sent_today} e-mail(s) envoyé(s) aujourd'hui` : m.has_key ? '<span class="pill warn">clé enregistrée, e-mails désactivés</span>' : '<span class="pill">non configurés</span>'}</p>
    ${m.log.length ? `<details class="small"><summary>Derniers envois (${m.log.length})</summary><div class="table-wrap"><table><thead><tr><th>Date</th><th>Destinataire</th><th>Objet</th><th>État</th></tr></thead><tbody>
      ${m.log.map((x) => `<tr><td>${dateTime(x.created_at + 'Z')}</td><td>${esc(x.to_email)}</td><td>${esc(x.subject)}</td><td>${x.status === 'envoye' ? '<span class="pill ok">envoyé</span>' : `<span class="pill bad" title="${esc(x.error || '')}">échec</span><small class="muted" style="display:block">${esc(x.error || '')}</small>`}</td></tr>`).join('')}</tbody></table></div></details>` : ''}`;
  onSubmit(box.querySelector('#mlf'), async (x) => {
    const body = { sender_email: x.sender_email || '', sender_name: x.sender_name || '', reply_to: x.reply_to || '', prefer_pro: Boolean(x.prefer_pro), enabled: Boolean(x.enabled), categories: Object.fromEntries(Object.keys(m.labels).map((k) => [k, Boolean(x[`c_${k}`])])) };
    if (x.api_key) body.api_key = x.api_key;
    await api('PUT', '/api/mail/settings', body); toast('Réglages des e-mails enregistrés'); mailCard(box);
  });
  box.querySelector('#mltest')?.addEventListener('click', async (ev) => { ev.target.disabled = true; try { const r = await api('POST', '/api/mail/test'); toast(`E-mail de test envoyé à ${r.to}`); } catch (e) { toast(e.message); } mailCard(box); });
  box.querySelector('#mlrecap')?.addEventListener('click', async () => { try { const r = await api('POST', '/api/mail/recap'); toast(r.nothing ? 'Rien à signaler aujourd\'hui : pas d\'e-mail envoyé' : `Récapitulatif envoyé (${r.sent})`); } catch (e) { toast(e.message); } mailCard(box); });
  box.querySelector('#mldel')?.addEventListener('click', async () => { if (!confirm('Supprimer la clé Brevo ? Les e-mails ne partiront plus.')) return; await api('PUT', '/api/mail/settings', { api_key: '', enabled: false }); mailCard(box); });
}

/** Mon abonnement ZotRH (côté structure cliente) : offre, salariés du mois, montant estimé, factures. */
async function aboCard(box) {
  if (!box) return;
  const a = await api('GET', '/api/abonnement');
  box.innerHTML = `<h2>Mon abonnement ZotRH</h2>
    <div class="grid"><div><div class="muted small">Offre</div><div class="kpi" style="font-size:1.4rem">${esc(a.plan_label)}</div><div class="small muted">${esc(a.status_label)} · engagement ${esc(a.engagement)}</div></div>
      <div><div class="muted small">Salariés actifs en ${monthLabel(a.period)}</div><div class="kpi" style="font-size:1.4rem">${a.counts.standard + a.counts.reduced}</div><div class="small muted">dont ${a.counts.reduced} apprenti(s) ou stagiaire(s) à tarif réduit</div></div>
      <div><div class="muted small">Montant estimé du mois</div><div class="kpi" style="font-size:1.4rem">${euros(Math.round(a.ht * 100))} HT</div><div class="small muted">${euros(Math.round(a.ttc * 100))} TTC</div></div></div>
    <details class="small"><summary>Détail du calcul</summary>${a.lines.map((l) => `<div class="absent"><span>${esc(l.label)}</span><span>${euros(Math.round(l.amount * 100))}</span></div>`).join('')}</details>
    ${a.invoices.length ? `<h3>Factures</h3>${a.invoices.map((i) => `<div class="absent"><span>${esc(i.number)} · ${monthLabel(i.period)} · ${euros(i.ttc_cents)} TTC ${i.status === 'payee' ? '<span class="pill ok">payée</span>' : '<span class="pill warn">à régler</span>'}</span><button type="button" class="ghost small" data-abf="${i.id}">Voir</button></div>`).join('')}` : ''}
    <p class="small muted">Sont comptés les salariés présents au moins un jour dans le mois (les fiches « hors effectif » ne sont pas comptées). <a href="/tarifs.html" target="_blank" rel="noopener">Voir la grille tarifaire</a></p>`;
  box.querySelectorAll('[data-abf]').forEach((b) => b.addEventListener('click', () => previewDoc(`/api/abonnement/factures/${b.dataset.abf}.pdf`, 'Facture')));
}

// ---------------- Espace fournisseur (éditrice de ZotRH) ----------------
let FZ_PERIOD = null;
async function viewFournisseur(v) {
  const d = await api('GET', `/api/fournisseur${FZ_PERIOD ? `?period=${FZ_PERIOD}` : ''}`);
  FZ_PERIOD = d.period;
  const inv = await api('GET', '/api/fournisseur/factures');
  const sv = d.seller || {};
  v.innerHTML = `<h1>Espace fournisseur</h1>
    <div class="grid">
      <div class="card"><div class="muted small">Structures clientes</div><div class="kpi">${d.rows.length}</div><div class="small muted">${d.rows.filter((r) => r.sub.status === 'actif').length} active(s), ${d.rows.filter((r) => r.sub.status === 'essai').length} en essai</div></div>
      <div class="card"><div class="muted small">Revenu mensuel (abonnements actifs)</div><div class="kpi">${euros(Math.round(d.mrr * 100))}</div><div class="small muted">HT, ${monthLabel(d.period)}</div></div>
      <div class="card"><div class="muted small">Factures à encaisser</div><div class="kpi">${inv.filter((i) => i.status !== 'payee').length}</div><div class="small muted">${euros(inv.filter((i) => i.status !== 'payee').reduce((s, i) => s + i.ttc_cents, 0))} TTC</div></div></div>
    <div class="card"><div class="row" style="justify-content:space-between"><label style="margin:0">Mois<input type="month" id="fzper" value="${d.period}" style="width:auto"></label>
      <span class="row"><button type="button" id="fzall">Émettre les factures du mois (abonnements actifs)</button><a class="btnlike ghost" href="/api/fournisseur/factures.csv">Exporter les factures</a><a class="btnlike ghost" href="/tarifs.html" target="_blank" rel="noopener">Page Tarifs</a></span></div>
      <div class="table-wrap"><table id="fztab"><thead><tr><th>Structure</th><th>Offre</th><th>Statut</th><th class="num">Salariés</th><th class="num">Montant HT</th><th>Facture du mois</th><th></th></tr></thead><tbody>
        ${d.rows.map((r) => `<tr data-emp="" data-type="${r.sub.plan}" data-status="${r.sub.status}" data-name="${esc(`${r.name} ${r.siret || ''}`)}"><td><strong>${esc(r.name)}</strong><small class="muted" style="display:block">${esc(r.siret || '')} · depuis le ${fr(r.created_at.slice(0, 10))}</small></td>
          <td>${esc(d.plans[r.sub.plan]?.label || r.sub.plan)}<small class="muted" style="display:block">${esc(r.sub.engagement)}${r.sub.launch_until ? ` · lancement jusqu'au ${fr(r.sub.launch_until)}` : ''}${r.sub.discount_pct ? ` · remise ${num(r.sub.discount_pct)} %` : ''}</small></td>
          <td><span class="pill ${r.sub.status === 'actif' ? 'ok' : r.sub.status === 'essai' ? 'warn' : ''}">${esc(d.statuts[r.sub.status])}</span></td>
          <td class="num">${r.counts.standard + r.counts.reduced}${r.counts.reduced ? `<small class="muted" style="display:block">dont ${r.counts.reduced} réduit(s)</small>` : ''}</td><td class="num">${euros(Math.round(r.ht * 100))}</td>
          <td>${r.invoice ? `${esc(r.invoice.number)} ${r.invoice.status === 'payee' ? '<span class="pill ok">payée</span>' : '<span class="pill warn">émise</span>'}` : '—'}</td>
          <td><div class="vacts"><button type="button" class="ghost small" data-fzed="${r.id}">Abonnement</button>${r.invoice ? '' : `<button type="button" class="ghost small" data-fzinv="${r.id}">Facturer</button>`}</div></td></tr>`).join('')}</tbody></table></div>
      <p class="small muted">Comptés : salariés présents au moins un jour dans le mois, hors fiches « hors effectif » ; apprentis et stagiaires à moitié prix. Mise en service à facturer à part : offerte jusqu'à 10 salariés, 290 € jusqu'à 49, 590 € au-delà.</p></div>
    <div class="card"><h2>Factures</h2><div class="table-wrap"><table><thead><tr><th>Numéro</th><th>Structure</th><th>Mois</th><th>Émise le</th><th class="num">TTC</th><th>Statut</th><th></th></tr></thead><tbody>
      ${inv.map((i) => `<tr><td>${esc(i.number)}</td><td>${esc(i.name)}</td><td>${monthLabel(i.period)}</td><td>${fr(i.issued_at)}</td><td class="num">${euros(i.ttc_cents)}</td>
        <td>${i.status === 'payee' ? `<span class="pill ok">payée le ${fr(i.paid_at)}</span>` : `<span class="pill warn">à encaisser (échéance ${fr(i.due_at)})</span>`}</td>
        <td><div class="acts"><button type="button" class="ghost small" data-fzpdf="${i.id}">Voir</button><button type="button" class="ghost small" data-fzpaid="${i.id}" data-v="${i.status === 'payee' ? 'emise' : 'payee'}">${i.status === 'payee' ? 'Annuler le paiement' : 'Marquer payée'}</button></div></td></tr>`).join('') || '<tr><td colspan="7" class="muted">Aucune facture.</td></tr>'}</tbody></table></div></div>
    <div class="card"><details ${sv.name ? '' : 'open'}><summary><strong>Mes informations de facturation</strong> <small class="muted">apparaissent sur les factures</small></summary>
      <form id="fzsv" class="grid"><label>Raison sociale ou nom<input name="name" value="${esc(sv.name || '')}" required maxlength="120"></label><label>SIRET<input name="siret" value="${esc(sv.siret || '')}" required maxlength="20"></label>
        <label style="grid-column:span 2">Adresse<input name="address" value="${esc(sv.address || '')}" required maxlength="300"></label><label>N° de TVA intracommunautaire<input name="tva_number" value="${esc(sv.tva_number || '')}" data-allow-empty="1"></label>
        <label>E-mail<input type="email" name="email" value="${esc(sv.email || '')}" data-allow-empty="1"></label><label>IBAN (paiement par virement)<input name="iban" value="${esc(sv.iban || '')}" data-allow-empty="1"></label><label>BIC<input name="bic" value="${esc(sv.bic || '')}" data-allow-empty="1"></label>
        <label style="grid-column:1/-1">Mentions complémentaires<input name="mentions" value="${esc(sv.mentions || '')}" maxlength="500" data-allow-empty="1" placeholder="ex. Micro-entreprise, dispensée d'immatriculation au RCS"></label>
        <label class="row small" style="grid-column:1/-1"><input type="checkbox" name="franchise" ${sv.franchise ? 'checked' : ''} style="width:auto"> Franchise en base de TVA (micro-entreprise sous les seuils) : « TVA non applicable, article 293 B du CGI »</label>
        <div><button type="submit">Enregistrer</button></div></form></details></div>
    ${d.operator_env ? '' : '<p class="small muted">Accès à cet espace : le créateur du premier espace du serveur. Pour le donner à d\'autres adresses, ajoutez ZOTRH_OPERATOR_EMAILS dans la configuration du serveur.</p>'}`;
  const reload = () => viewFournisseur(v);
  $('#fzper').addEventListener('change', (ev) => { FZ_PERIOD = ev.target.value; reload(); });
  tableFilters($('#fztab'), { name: 'fournisseur', types: Object.fromEntries(Object.entries(d.plans).map(([k, p]) => [k, p.label])), typeLabel: 'Toutes les offres', statuses: d.statuts, period: false, searchLabel: 'Rechercher une structure…' });
  $('#fzall').addEventListener('click', async () => { if (!confirm(`Émettre les factures de ${monthLabel(d.period)} pour tous les abonnements actifs ?`)) return; try { const r = await api('POST', '/api/fournisseur/factures', { all: true, period: d.period }); toast(`${r.created} facture(s) émise(s)`); reload(); } catch (e) { toast(e.message); } });
  v.querySelectorAll('[data-fzinv]').forEach((b) => b.addEventListener('click', async () => { try { await api('POST', '/api/fournisseur/factures', { company_id: Number(b.dataset.fzinv), period: d.period }); toast('Facture émise'); reload(); } catch (e) { toast(e.message); } }));
  v.querySelectorAll('[data-fzpdf]').forEach((b) => b.addEventListener('click', () => previewDoc(`/api/fournisseur/factures/${b.dataset.fzpdf}.pdf`, 'Facture')));
  v.querySelectorAll('[data-fzpaid]').forEach((b) => b.addEventListener('click', async () => { await api('PUT', `/api/fournisseur/factures/${b.dataset.fzpaid}`, { status: b.dataset.v }); reload(); }));
  onSubmit($('#fzsv'), async (x) => { x.franchise = Boolean(x.franchise); await api('PUT', '/api/fournisseur/vendeur', x); toast('Informations de facturation enregistrées'); reload(); });
  v.querySelectorAll('[data-fzed]').forEach((b) => b.addEventListener('click', () => {
    const r = d.rows.find((x) => x.id === Number(b.dataset.fzed)), s2 = r.sub;
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Abonnement : ${esc(r.name)}</h2><form id="fzf" class="grid">
      <label>Offre<select name="plan">${Object.entries(d.plans).map(([k, p]) => `<option value="${k}" ${s2.plan === k ? 'selected' : ''}>${esc(p.label)} (${p.price} € / salarié)</option>`).join('')}</select></label>
      <label>Statut<select name="status">${Object.entries(d.statuts).map(([k, l]) => `<option value="${k}" ${s2.status === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label>Engagement<select name="engagement"><option value="annuel" ${s2.engagement !== 'mensuel' ? 'selected' : ''}>Annuel</option><option value="mensuel" ${s2.engagement === 'mensuel' ? 'selected' : ''}>Sans engagement (+20 %)</option></select></label>
      <label>Début<input type="date" name="start_date" value="${esc(s2.start_date || '')}" data-allow-empty="1"></label>
      <label>Offre de lancement (−30 %) jusqu'au<input type="date" name="launch_until" value="${esc(s2.launch_until || '')}" data-allow-empty="1"></label>
      <label>Remise commerciale (%)<input name="discount_pct" inputmode="decimal" value="${s2.discount_pct ?? ''}" data-allow-empty="1"></label>
      <label>E-mail de facturation<input type="email" name="billing_email" value="${esc(s2.billing_email || '')}" data-allow-empty="1"></label>
      <label style="grid-column:1/-1">Notes<input name="notes" value="${esc(s2.notes || '')}" maxlength="1000" data-allow-empty="1"></label>
      <div class="row"><button type="submit">Enregistrer</button><button type="button" class="ghost" id="fzx">Annuler</button></div></form></div>`;
    document.body.appendChild(box);
    box.querySelector('#fzx').addEventListener('click', () => box.remove());
    onSubmit(box.querySelector('#fzf'), async (x) => { await api('PUT', `/api/fournisseur/abonnements/${r.id}`, { start_date: '', launch_until: '', discount_pct: '', billing_email: '', notes: '', ...x }); box.remove(); toast('Abonnement enregistré'); reload(); });
  }));
}

/** Logo de l'entreprise : apposé sur tous les documents produits par ZotRH.
 * Tout format d'image lisible par le navigateur (PNG, JPEG, WebP, SVG, GIF…), par fichier, glisser-déposer ou copier-coller ;
 * retrait du fond uni (blanc ou couleur) dans le navigateur, puis envoi en PNG transparent. */
async function logoCard(box) {
  const has = await fetch('/api/company/logo', { method: 'HEAD' }).then((r) => r.ok).catch(() => false);
  box.innerHTML = `<h2>Logo de l'entreprise</h2>
    <p class="small muted" style="margin-top:0">Il apparaît en haut à droite des contrats, courriers, certificats, bulletins, fiches et de vos modèles.</p>
    <div class="row" style="align-items:flex-start;gap:16px;flex-wrap:wrap">
      <div>${has ? `<img src="/api/company/logo?t=${Date.now()}" alt="Logo actuel" class="logoprev checker">` : '<div class="logoprev empty">Pas de logo</div>'}
        ${has ? '<div><button type="button" class="ghost small" id="logodel">Retirer le logo</button></div>' : ''}</div>
      <div class="logodrop" id="logodrop" tabindex="0" role="button" aria-label="Choisir une image">
        <strong>${has ? 'Remplacer le logo' : 'Ajouter le logo'}</strong>
        <span class="small muted">Cliquez pour choisir un fichier, glissez-le ici, ou copiez l'image puis faites Cmd + V (Ctrl + V sur PC).<br>PNG, JPEG, WebP, SVG, GIF… tous formats d'image.</span>
        <input type="file" id="logof" accept="image/*,.svg" hidden></div></div>
    <div id="logoedit" hidden></div>`;
  const drop = box.querySelector('#logodrop'), input = box.querySelector('#logof');
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) edit(f); });
  input.addEventListener('change', () => { if (input.files[0]) edit(input.files[0]); });
  const onPaste = (e) => { if (!document.body.contains(box)) { document.removeEventListener('paste', onPaste); return; }
    const it = [...(e.clipboardData?.items || [])].find((x) => x.type.startsWith('image/')); if (it) { e.preventDefault(); edit(it.getAsFile()); } };
  document.addEventListener('paste', onPaste);
  box.querySelector('#logodel')?.addEventListener('click', async () => { if (!confirm('Retirer le logo des documents ?')) return; await api('DELETE', '/api/company/logo'); logoCard(box); });

  async function edit(file) {
    if (!file.type.startsWith('image/') && !/\.svg$/i.test(file.name || '')) { toast('Ce fichier n\'est pas une image'); return; }
    if (file.size > 15 * 1024 * 1024) { toast('Image trop lourde (15 Mo maximum)'); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    try { await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; }); } catch { toast('Image illisible'); return; }
    // Taille de travail : 900 px au plus sur le grand côté (net à l'impression, léger à l'envoi)
    const W0 = img.naturalWidth || 600, H0 = img.naturalHeight || 300, k = Math.min(1, 900 / Math.max(W0, H0));
    const W = Math.max(1, Math.round(W0 * k)), H = Math.max(1, Math.round(H0 * k));
    const src = document.createElement('canvas'); src.width = W; src.height = H;
    src.getContext('2d').drawImage(img, 0, 0, W, H); URL.revokeObjectURL(url);
    const base = src.getContext('2d').getImageData(0, 0, W, H);
    // Couleur du fond : la plus fréquente parmi les coins
    const px = (x, y) => { const i = (y * W + x) * 4; return [base.data[i], base.data[i + 1], base.data[i + 2], base.data[i + 3]]; };
    const corners = [px(0, 0), px(W - 1, 0), px(0, H - 1), px(W - 1, H - 1)];
    const bg = corners.sort((a, b) => corners.filter((c) => Math.abs(c[0] - b[0]) + Math.abs(c[1] - b[1]) + Math.abs(c[2] - b[2]) < 30).length - corners.filter((c) => Math.abs(c[0] - a[0]) + Math.abs(c[1] - a[1]) + Math.abs(c[2] - a[2]) < 30).length)[0];
    const hasAlpha = corners.some((c) => c[3] < 250);
    const ed = box.querySelector('#logoedit'); ed.hidden = false;
    ed.innerHTML = `<div class="logoed">
      <div><div class="small muted">Aperçu sur fond transparent</div><canvas id="lgc" class="logoprev checker big"></canvas></div>
      <div><div class="small muted">Aperçu sur un document</div><div class="logodoc"><canvas id="lgd"></canvas><div class="ld-l"></div><div class="ld-l s"></div><div class="ld-l"></div></div></div>
      <div class="logoopts">
        <label class="check"><input type="checkbox" id="lgbg" ${hasAlpha ? '' : 'checked'}> Retirer le fond <span class="swatch" style="background:rgb(${bg[0]},${bg[1]},${bg[2]})"></span></label>
        <label>Précision du détourage<input type="range" id="lgtol" min="5" max="120" value="40"></label>
        <label class="check"><input type="checkbox" id="lgtrim" checked> Rogner les marges vides</label>
        <div class="row"><button type="button" id="lgsave">Enregistrer ce logo</button><button type="button" class="ghost" id="lgcancel">Annuler</button></div>
        <p class="small muted">Le détourage retire la couleur du fond (souvent le blanc) tout autour et à l'intérieur du logo. Si une partie du logo disparaît, baissez la précision.</p></div></div>`;
    let out = null;
    const render = () => {
      const tol = Number(ed.querySelector('#lgtol').value), rm = ed.querySelector('#lgbg').checked, trim = ed.querySelector('#lgtrim').checked;
      const d = new ImageData(new Uint8ClampedArray(base.data), W, H);
      if (rm) for (let i = 0; i < d.data.length; i += 4) {
        const dist = Math.abs(d.data[i] - bg[0]) + Math.abs(d.data[i + 1] - bg[1]) + Math.abs(d.data[i + 2] - bg[2]);
        if (dist <= tol) d.data[i + 3] = 0;
        else if (dist <= tol * 1.6) d.data[i + 3] = Math.min(d.data[i + 3], Math.round(255 * (dist - tol) / (tol * 0.6))); // bord adouci
      }
      let x0 = 0, y0 = 0, x1 = W - 1, y1 = H - 1;
      if (trim) {
        const solid = (x, y) => d.data[(y * W + x) * 4 + 3] > 12;
        x0 = W; y0 = H; x1 = -1; y1 = -1;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (solid(x, y)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (x1 < 0) { x0 = 0; y0 = 0; x1 = W - 1; y1 = H - 1; }
      }
      const c = document.createElement('canvas'); c.width = x1 - x0 + 1; c.height = y1 - y0 + 1;
      const tmp = document.createElement('canvas'); tmp.width = W; tmp.height = H; tmp.getContext('2d').putImageData(d, 0, 0);
      c.getContext('2d').drawImage(tmp, x0, y0, c.width, c.height, 0, 0, c.width, c.height);
      out = c;
      for (const [sel, max] of [['#lgc', 260], ['#lgd', 110]]) {
        const v = ed.querySelector(sel), kk = Math.min(max / c.width, (sel === '#lgd' ? 38 : 130) / c.height, 2);
        v.width = Math.round(c.width * kk); v.height = Math.round(c.height * kk);
        v.getContext('2d').drawImage(c, 0, 0, v.width, v.height);
      }
    };
    ['#lgbg', '#lgtol', '#lgtrim'].forEach((s2) => ed.querySelector(s2).addEventListener('input', render));
    render();
    ed.querySelector('#lgcancel').addEventListener('click', () => { ed.hidden = true; ed.innerHTML = ''; });
    ed.querySelector('#lgsave').addEventListener('click', async (ev) => {
      ev.target.disabled = true;
      try {
        const blob = await new Promise((ok) => out.toBlob(ok, 'image/png'));
        const r = await fetch('/api/company/logo', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: blob });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Envoi impossible');
        toast('Logo enregistré'); logoCard(box);
      } catch (e) { toast(e.message); ev.target.disabled = false; }
    });
  }
}

/** Modèle de bulletin : présentation au choix (comme les modèles de documents), aperçu avec des données fictives. */
async function bulletinStyleCard(box) {
  const { style, models } = await api('GET', '/api/paie/bulletin-style');
  let st = { ...style };
  const COLORS = ['#6e1c2b', '#1f4e79', '#1f6b4f', '#7a4b1f', '#5b2a86', '#c0392b', '#0f766e', '#333333'];
  const thumb = (m) => `<span class="bthumb bt-${m}" style="--c:${st.color}"><i></i><b></b><b></b><b></b><u></u></span>`;
  const draw = () => {
    box.innerHTML = `<h2>Modèle de bulletin</h2>
      <p class="small muted" style="margin-top:0">Choisissez la présentation de vos bulletins. Seule l'apparence change : les mentions obligatoires (format clarifié) sont toujours présentes. Votre logo est ajouté automatiquement.</p>
      <div class="bmodels">${Object.entries(models).map(([k, l]) => `<button type="button" class="bmodel ${st.model === k ? 'on' : ''}" data-m="${k}" aria-pressed="${st.model === k}">${thumb(k)}<strong>${esc(l.split(' : ')[0])}</strong><span class="small muted">${esc(l.split(' : ')[1] || '')}</span></button>`).join('')}</div>
      <div class="row" style="margin-top:10px;align-items:center;flex-wrap:wrap">${st.model === 'sobre' ? '<span class="small muted">Modèle noir et blanc : pas de couleur.</span>' : `<span class="small">Couleur</span>${COLORS.map((c) => `<button type="button" class="bcol ${st.color === c ? 'on' : ''}" data-c="${c}" style="background:${c}" aria-label="Couleur ${c}"></button>`).join('')}
        <label class="small" style="margin:0">Autre<input type="color" id="bcolor" value="${st.color}" style="width:42px;height:28px;padding:0"></label>`}</div>
      <div class="row" style="margin-top:8px;flex-wrap:wrap">
        <label class="check"><input type="checkbox" data-o="show_cost" ${st.show_cost ? 'checked' : ''}> Afficher le coût total employeur</label>
        <label class="check"><input type="checkbox" data-o="show_leave" ${st.show_leave ? 'checked' : ''}> Afficher le solde de congés</label>
        <label class="check"><input type="checkbox" data-o="show_engine" ${st.show_engine ? 'checked' : ''}> Mentionner le moteur de calcul</label></div>
      <div class="row" style="margin-top:10px"><button type="button" id="bsave">Enregistrer ce modèle</button><button type="button" class="ghost" id="bprev">Voir l'aperçu</button></div>
      <div id="bprevbox"></div>`;
    box.querySelectorAll('[data-m]').forEach((b) => b.addEventListener('click', () => { st.model = b.dataset.m; draw(); preview(); }));
    box.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => { st.color = b.dataset.c; draw(); preview(); }));
    box.querySelector('#bcolor')?.addEventListener('change', (e) => { st.color = e.target.value; draw(); preview(); });
    box.querySelectorAll('[data-o]').forEach((b) => b.addEventListener('change', () => { st[b.dataset.o] = b.checked; preview(); }));
    box.querySelector('#bprev').addEventListener('click', () => preview(true));
    box.querySelector('#bsave').addEventListener('click', async () => { await api('PUT', '/api/paie/bulletin-style', st); toast('Modèle de bulletin enregistré : il s\'applique aux prochains bulletins'); });
  };
  let shown = false;
  const preview = (force) => {
    if (!shown && !force) return; shown = true;
    const q = new URLSearchParams({ model: st.model, color: st.color, show_cost: st.show_cost ? 1 : 0, show_leave: st.show_leave ? 1 : 0, show_engine: st.show_engine ? 1 : 0 });
    box.querySelector('#bprevbox').innerHTML = `<p class="small muted">Aperçu avec un salarié fictif.</p><iframe class="bprev" title="Aperçu du bulletin" src="/api/paie/bulletin-apercu?${q}#toolbar=0&view=FitH"></iframe>`;
  };
  draw();
}

async function openPdf(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Aperçu impossible');
  const missing = decodeURIComponent(r.headers.get('X-Champs-Manquants') || '');
  if (missing) toast(`Champs vides pour ce salarié : ${missing}`);
  return previewDoc(url, 'Aperçu');
}

/** Vignette d'une mise en page (aperçu miniature du haut de la page). */
function designThumb(dz, title) {
  if (!dz) return '';
  const c = `rgb(${dz.accent.map((x) => Math.round(x * 255)).join(',')})`, st = dz.stripe ? `rgb(${dz.stripe.map((x) => Math.round(x * 255)).join(',')})` : null;
  const serif = dz.font === 'times' ? 'font-family:Georgia,serif;' : '';
  const head = { band: `<i class="dt-band" style="background:${c}"></i><b style="color:${c};${serif}">${esc(title)}</b>`,
    center: `<i class="dt-co" style="margin:0 auto"></i><i class="dt-rule" style="border-color:${c}"></i><b style="color:${c};text-align:center;${serif}">${esc(title)}</b>`,
    minimal: `<i class="dt-co" style="width:30%;opacity:.5"></i><b style="color:#222;font-size:9px">${esc(title)}</b><i class="dt-rule" style="border-color:#ccc"></i>`,
    stripe: `<i class="dt-co" style="background:${c}"></i><b style="color:${c}">${esc(title)}</b><i class="dt-mini" style="background:${st}"></i>`,
    plain: `<i class="dt-co"></i><b style="color:${c}">${esc(title)}</b>` }[dz.header] || '';
  return `<span class="dthumb" style="${st ? `border-left:5px solid ${st};` : ''}">${head}<i class="dt-l"></i><i class="dt-l"></i><i class="dt-l" style="width:70%"></i><i class="dt-h" style="background:${dz.header === 'minimal' ? '#333' : c}"></i><i class="dt-l"></i><i class="dt-l" style="width:80%"></i></span>`;
}

/** Documents administratifs, sociaux et RH de l'entreprise, rangés par dossiers ; accès réglé dossier par dossier. */
async function viewDocsEntreprise(v) {
  const admin = (NAV_ROLE || ME.user.role) === 'admin' && ME.user.role === 'admin';
  const d = await api('GET', '/api/docs-entreprise');
  const LV = { all: ['ok', 'Tous les salariés'], staff: ['warn', 'Responsables + admin'], admin: ['bad', 'Administrateurs'] };
  const today = new Date().toISOString().slice(0, 10);
  const docsIn = (p) => d.docs.filter((x) => x.folder === p);
  const depth = (p) => p.split('/').length - 1;
  const leaf = (p) => p.split('/').pop();
  const docRow = (x) => `<div class="doc"><div><strong>${esc(x.title)}</strong> <span class="pill">${esc(x.ext.toUpperCase())}</span>
      ${x.expires_on ? `<span class="pill ${x.expires_on < today ? 'bad' : 'ok'}">${x.expires_on < today ? 'expiré le' : 'valable jusqu\'au'} ${fr(x.expires_on)}</span>` : ''}
      <small class="muted">Ajouté le ${fr(x.uploaded_at)} · ${Math.max(1, Math.round(x.size_bytes / 1024))} Ko</small></div>
    <div class="vacts">${x.ext === 'pdf' || x.ext === 'jpg' || x.ext === 'png' ? `<button type="button" class="ghost small" data-dview="${x.id}" data-t="${esc(x.title)}">Voir</button>` : ''}
      <button type="button" class="ghost small" data-ddl="${x.id}" data-n="${esc(`${x.title}.${x.ext}`)}">Télécharger</button>
      ${admin ? kebab(`<button type="button" data-dren="${x.id}" data-t="${esc(x.title)}" data-f="${esc(x.folder)}" data-e="${esc(x.expires_on || '')}">Renommer, déplacer, date de validité</button><button type="button" class="danger-t" data-ddel="${x.id}">Retirer</button>`) : ''}</div></div>`;
  const opts = d.folders.map((f) => `<option value="${esc(f.path)}">${'  '.repeat(depth(f.path))}${esc(leaf(f.path))}</option>`).join('');
  v.innerHTML = `<h1>Documents de l'entreprise</h1>
    ${admin ? `<details class="card howto"><summary><strong>Mode d'emploi</strong> <span class="muted small">où ranger quoi, et qui voit quoi</span></summary>
      <ol class="small"><li>Les documents de <strong>l'entreprise</strong> (DUERP, règlement intérieur, PV du CSE, DSN, attestations URSSAF, contrôles…) se rangent <strong>ici</strong>, par dossier.</li>
        <li>Les documents <strong>d'un salarié</strong> (contrat, bulletins, avenants, courriers) restent dans son <strong>Coffre-fort</strong>. Une option « Réservé RH » y cache un document au salarié.</li>
        <li>Chaque dossier a son <strong>niveau d'accès</strong> : <span class="pill ok">Tous les salariés</span> <span class="pill warn">Responsables + admin</span> <span class="pill bad">Administrateurs</span>. Un salarié ne voit jamais un dossier qui ne lui est pas ouvert, ni même son nom.</li>
        <li>Les fichiers sont chiffrés ; chaque ouverture est inscrite au journal.</li></ol></details>
    <div class="card"><h2>Ajouter un document</h2>
      <form id="def" class="grid"><label>Dossier<select name="folder" required>${opts}</select></label>
        <label>Nom affiché<input name="title" maxlength="160" placeholder="ex. DUERP mise à jour 2026"></label>
        <label>Valable jusqu'au <small class="muted">(facultatif : attestation, Kbis…)</small><input type="date" name="expires_on" data-allow-empty="1"></label>
        <label>Fichier<input type="file" name="file" accept=".pdf,.doc,.docx,.odt,.xls,.xlsx,.ods,.pptx,image/jpeg,image/png" required></label>
        <div><button type="submit">Ajouter</button></div></form>
      <p class="small muted">PDF, Word, LibreOffice, Excel, PowerPoint ou photo, 20 Mo maximum.</p></div>` : `<p class="muted">Documents de l'entreprise mis à votre disposition par le service RH${ME.user.role === 'manager' ? ' (y compris ceux réservés aux responsables)' : ''}.</p>`}
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Dossiers</h2>${admin ? '<button type="button" class="ghost small" id="dnewf">Nouveau dossier</button>' : ''}</div>
      ${d.folders.length ? d.folders.map((f) => `<section class="dfold" style="margin-left:${depth(f.path) * 18}px">
        <div class="dfold-h"><span>${ICO.folder} <strong>${esc(leaf(f.path))}</strong> <small class="muted">${f.count || ''}</small></span>
          ${admin ? `<span class="row"><select class="dvis" data-vis="${esc(f.path)}" aria-label="Qui peut voir ce dossier">${Object.entries(LV).map(([k, [, l]]) => `<option value="${k}" ${f.visibility === k ? 'selected' : ''}>${l}</option>`).join('')}</select>${f.preset || f.count ? '' : `<button type="button" class="linkbtn" data-fdel="${esc(f.path)}" title="Supprimer ce dossier vide">✕</button>`}</span>` : ''}</div>
        ${admin && f.legal ? `<p class="small ${f.visibility === 'all' ? 'muted' : 'warn-t'}">${f.visibility === 'all' ? '' : 'Attention : '}${esc(f.legal)}</p>` : ''}
        ${docsIn(f.path).map(docRow).join('')}</section>`).join('') : '<p class="muted">Aucun document pour le moment.</p>'}</div>`;
  v.querySelectorAll('[data-dview]').forEach((b) => b.addEventListener('click', () => previewDoc(`/api/docs-entreprise/${b.dataset.dview}/file`, b.dataset.t)));
  v.querySelectorAll('[data-ddl]').forEach((b) => b.addEventListener('click', () => download(`/api/docs-entreprise/${b.dataset.ddl}/file`, b.dataset.n).catch((e) => toast(e.message))));
  if (!admin) return;
  v.querySelectorAll('[data-vis]').forEach((sel) => sel.addEventListener('change', async () => {
    try { const r = await api('PUT', '/api/docs-entreprise-dossiers', { path: sel.dataset.vis, visibility: sel.value }); toast(r.warning || 'Accès du dossier modifié'); viewDocsEntreprise(v); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-fdel]').forEach((b) => b.addEventListener('click', async () => {
    try { await api('DELETE', '/api/docs-entreprise-dossiers', { path: b.dataset.fdel }); viewDocsEntreprise(v); } catch (e) { toast(e.message); }
  }));
  $('#dnewf').addEventListener('click', async () => {
    const p = prompt('Nom du nouveau dossier\n(sous-dossier avec « / », ex. Social et paie/Prud\'hommes)'); if (!p) return;
    const vis = confirm('Ce dossier doit-il être visible par TOUS les salariés ?\n\nOK = tous les salariés · Annuler = administrateurs uniquement (modifiable ensuite)') ? 'all' : 'admin';
    try { await api('PUT', '/api/docs-entreprise-dossiers', { path: p, visibility: vis }); toast('Dossier créé'); viewDocsEntreprise(v); } catch (e) { toast(e.message); }
  });
  $('#def').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const el = ev.target.elements, file = el.file.files[0]; if (!file) return;
    const qs = new URLSearchParams({ folder: el.folder.value, name: file.name, title: el.title.value || file.name });
    if (el.expires_on.value) qs.set('expires_on', el.expires_on.value);
    try { const r = await fetch(`/api/docs-entreprise?${qs}`, { method: 'POST', body: file }); const x = await r.json(); if (!r.ok) throw new Error(x.error); toast('Document ajouté'); viewDocsEntreprise(v); } catch (e) { toast(e.message); }
  });
  v.querySelectorAll('[data-ddel]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Retirer définitivement ce document ?')) return;
    try { await api('DELETE', `/api/docs-entreprise/${b.dataset.ddel}`); toast('Document retiré'); viewDocsEntreprise(v); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-dren]').forEach((b) => b.addEventListener('click', () => {
    const row = b.closest('.doc'); if (row.nextElementSibling?.classList.contains('renf')) { row.nextElementSibling.remove(); return; }
    row.insertAdjacentHTML('afterend', `<form class="renf grid card" style="margin:4px 0 10px;padding:12px">
      <label>Nom<input name="title" required maxlength="160" value="${esc(b.dataset.t)}"></label>
      <label>Dossier<select name="folder">${opts}</select></label>
      <label>Valable jusqu'au<input type="date" name="expires_on" value="${esc(b.dataset.e)}" data-allow-empty="1"></label>
      <div class="row"><button type="submit" class="small">Enregistrer</button><button type="button" class="ghost small" data-rx>Annuler</button></div></form>`);
    const f = row.nextElementSibling; f.folder.value = b.dataset.f;
    f.querySelector('[data-rx]').addEventListener('click', () => f.remove());
    onSubmit(f, async (x) => { await api('PUT', `/api/docs-entreprise/${b.dataset.dren}`, { ...x, expires_on: x.expires_on || null }); toast('Document modifié'); viewDocsEntreprise(v); });
  }));
}

async function viewModeles(v) {
  const [d, emps, sites] = await Promise.all([api('GET', '/api/modeles'), api('GET', '/api/employees'), api('GET', '/api/sites').catch(() => [])]);
  const active = emps.filter((e) => e.active && !e.hors_effectif);
  v.innerHTML = `<h1>Modèles de documents</h1>
    ${d.has_logo ? '' : '<div class="alert low">Ajoutez le logo de l\'entreprise (Paramètres › Logo) pour qu\'il apparaisse sur vos documents.</div>'}
    <div class="card"><div class="row"><button type="button" id="mnew">Nouveau modèle</button><button type="button" class="ghost" id="mri">Règlement intérieur (modèle de départ)</button><button type="button" class="ghost" data-mpre="charte">Charte informatique (modèle de départ)</button><button type="button" class="ghost" data-mpre="droit_image">Droit à l'image (modèle de départ)</button>
      <label class="ghost-file"><input type="file" id="mimp" accept=".docx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden><span class="btnlike ghost">Importer un Word ou un PDF</span></label></div>
      <p class="small muted">Un modèle se remplit automatiquement pour chaque salarié (nom, poste, date d'entrée…) et part dans son coffre-fort : à signer, à lire avec accusé de lecture, ou pour information. Un Word importé devient un modèle modifiable ; un PDF est envoyé tel quel.</p></div>
    <div class="card"><h2>Galerie de modèles prêts à l'emploi</h2><p class="small muted">Choisissez un modèle : il est créé avec sa mise en page, vous le relisez puis vous l'envoyez. Vous pouvez changer la mise en page à tout moment.</p>
      <div class="mgal">${Object.entries(d.galerie).map(([k, g]) => `<button type="button" class="mtile" data-mgal="${k}">${designThumb(d.designs[g.design], g.title)}<strong>${esc(g.title)}</strong><small class="muted">${esc(d.designs[g.design]?.label || '')} · ${esc(d.actions[g.action])}</small></button>`).join('')}</div></div>
    <div class="card"><div class="table-wrap"><table><thead><tr><th>Modèle</th><th>Type</th><th>Envoi</th><th class="num">Envoyés</th><th class="num">Signés / lus</th><th></th></tr></thead><tbody>
      ${d.templates.map((t) => `<tr><td><strong>${esc(t.title)}</strong>${t.folder ? `<small class="muted" style="display:block">dossier : ${esc(t.folder)}</small>` : ''}</td><td>${t.kind === 'fichier' ? 'PDF importé' : 'Texte avec champs'}</td>
        <td>${esc(d.actions[t.action])}</td><td class="num">${t.sent}</td><td class="num">${t.action === 'none' ? '—' : `${t.done}/${t.sent}`}</td>
        <td><div class="acts">${t.kind === 'texte' ? `<button type="button" class="ghost small" data-med="${t.id}">Modifier</button>` : ''}<button type="button" class="ghost small" data-map="${t.id}">Aperçu</button><button type="button" class="small" data-msend="${t.id}">Envoyer</button>${t.sent ? `<button type="button" class="ghost small" data-msui="${t.id}">Suivi</button>` : ''}<button type="button" class="ghost small" data-mdel="${t.id}">Supprimer</button></div></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Aucun modèle pour le moment.</td></tr>'}</tbody></table></div></div>`;
  const re = () => viewModeles(v);
  const editor = async (id) => {
    const t = id ? await api('GET', `/api/modeles/${id}`) : { title: '', action: 'ack', folder: '', html: '', design: 'moderne' };
    const box = document.createElement('div'); box.className = 'overlay';
    const PAL = ['#1f1a1a', '#6e1c2b', '#d32f2f', '#ef6c00', '#2e7d32', '#1565c0', '#6a1b9a', '#757575'];
    const FLUO = ['#fff176', '#b9f6ca', '#ff80ab', '#80d8ff', '#ffd180'];
    const tb = (cmd, label, title, val = '') => `<button type="button" class="tbtn" data-cmd="${cmd}" data-val="${esc(val)}" title="${esc(title)}">${label}</button>`;
    box.innerHTML = `<div class="card dialog cv-dialog"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${id ? 'Modifier le modèle' : 'Nouveau modèle'}</h2>
        <span class="row"><button type="button" class="ghost" id="meap">Aperçu PDF</button><button type="button" id="mesave">Enregistrer</button><button type="button" class="ghost small" id="mex">Fermer</button></span></div>
      <form id="mef" class="cv-meta"><div class="grid">
        <label>Titre<input name="title" required maxlength="120" value="${esc(t.title)}" placeholder="ex. Note de service"></label>
        <label>Envoi<select name="action">${Object.entries(d.actions).map(([k, l]) => `<option value="${k}" ${k === t.action ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>Dossier du coffre-fort<input name="folder" value="${esc(t.folder || '')}" placeholder="ex. Règlement et notes de service" data-allow-empty="1"></label></div>
        <div class="cv-designs">${Object.entries(d.designs).map(([k, dz]) => `<label class="mdesign small"><input type="radio" name="design" value="${k}" ${(t.design || 'classique') === k ? 'checked' : ''}>${designThumb(dz, '')}<span>${esc(dz.label)}</span></label>`).join('')}</div></form>
      <div class="cv-toolbar" role="toolbar" aria-label="Mise en forme">
        <select id="cvblock" title="Style de paragraphe"><option value="P">Paragraphe</option><option value="H2">Titre</option><option value="H3">Sous-titre</option></select>
        <select id="cvfont" title="Police"><option value="">Police</option><option value="Helvetica">Sans (Helvetica)</option><option value="Times New Roman">Serif (Times)</option><option value="Courier New">Machine (Courier)</option></select>
        <select id="cvsize" title="Taille"><option value="">Taille</option><option value="2">Petit</option><option value="3">Normal</option><option value="4">Moyen</option><option value="5">Grand</option><option value="6">Très grand</option><option value="7">Énorme</option></select>
        <span class="tsep"></span>${tb('bold', '<b>G</b>', 'Gras (Ctrl+B)')}${tb('italic', '<i>I</i>', 'Italique (Ctrl+I)')}${tb('underline', '<u>S</u>', 'Souligné (Ctrl+U)')}
        <span class="tsep"></span><span class="tgroup" title="Couleur du texte"><span class="tlab">A</span>${PAL.map((c) => `<button type="button" class="tswatch" data-cmd="foreColor" data-val="${c}" style="background:${c}" title="Couleur du texte"></button>`).join('')}<input type="color" id="cvcolor" value="#6e1c2b" title="Autre couleur"></span>
        <span class="tgroup" title="Surligneur"><span class="tlab hl">ab</span>${FLUO.map((c) => `<button type="button" class="tswatch" data-cmd="hiliteColor" data-val="${c}" style="background:${c}" title="Surligner"></button>`).join('')}<button type="button" class="tbtn" data-cmd="hiliteColor" data-val="transparent" title="Retirer le surlignage">×</button></span>
        <span class="tsep"></span>${tb('justifyLeft', '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 10h10M4 14h16M4 18h10"/></svg>', 'Aligner à gauche')}${tb('justifyCenter', '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 10h10M4 14h16M7 18h10"/></svg>', 'Centrer')}${tb('justifyRight', '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M10 10h10M4 14h16M10 18h10"/></svg>', 'Aligner à droite')}${tb('justifyFull', '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 10h16M4 14h16M4 18h16"/></svg>', 'Justifier')}
        <span class="tsep"></span>${tb('insertUnorderedList', '• Liste', 'Liste à puces')}${tb('insertOrderedList', '1. Liste', 'Liste numérotée')}${tb('insertHorizontalRule', '—', 'Ligne de séparation')}
        <span class="tsep"></span>${tb('undo', 'Annuler', 'Annuler (Ctrl+Z)')}${tb('redo', 'Rétablir', 'Rétablir')}${tb('removeFormat', 'Effacer', 'Effacer la mise en forme')}
      </div>
      <div class="cv-fields small">Insérer un champ rempli pour chaque salarié : ${d.fields.map((f) => `<button type="button" class="chip" data-fld="${f.key}">${esc(f.label)}</button>`).join(' ')}</div>
      <div class="cv-stage"><div class="cv-page" id="cvpage"><div class="cv-head" id="cvhead"></div><div class="cv-title" id="cvtitle"></div>
        <div class="cv-body" id="cvbody" contenteditable="true" spellcheck="true">${t.html || '<p>Rédigez votre document…</p>'}</div></div></div>
      <p class="small muted">Écrivez directement sur la page. Les champs comme {{prenom}} sont remplacés par les informations de chaque salarié à l'envoi ; un champ vide est signalé avant l'envoi. Le PDF reprend exactement cette mise en forme (polices, couleurs, surligneur, alignement).</p></div>`;
    document.body.appendChild(box);
    const body = box.querySelector('#cvbody'), form = box.querySelector('#mef');
    try { document.execCommand('styleWithCSS', false, true); document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* navigateur ancien */ }
    const company = ME.company?.name || 'Entreprise';
    const paint = () => {
      const k = form.querySelector('[name=design]:checked')?.value || 'classique', dz = d.designs[k];
      const c = `rgb(${dz.accent.map((x) => Math.round(x * 255)).join(',')})`;
      const page = box.querySelector('#cvpage');
      page.className = `cv-page cvd-${dz.header}${dz.font === 'times' ? ' cv-serif' : ''}`;
      page.style.setProperty('--cv-accent', c);
      page.style.setProperty('--cv-stripe', dz.stripe ? `rgb(${dz.stripe.map((x) => Math.round(x * 255)).join(',')})` : 'transparent');
      box.querySelector('#cvhead').innerHTML = dz.header === 'minimal' ? `<small>${esc(company.toUpperCase())}</small>` : `<strong>${esc(company)}</strong>`;
      box.querySelector('#cvtitle').textContent = form.title.value || 'Titre du document';
    };
    paint();
    form.addEventListener('input', paint); form.addEventListener('change', paint);
    let saved = null;
    const keep = () => { const sel = window.getSelection(); if (sel.rangeCount && body.contains(sel.anchorNode)) saved = sel.getRangeAt(0).cloneRange(); };
    const restore = () => { body.focus(); if (saved) { const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(saved); } };
    body.addEventListener('keyup', keep); body.addEventListener('mouseup', keep); body.addEventListener('input', keep);
    const exec = (cmd, val) => { restore(); try { document.execCommand(cmd, false, val || null); } catch { /* commande non prise en charge */ } keep(); };
    box.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('mousedown', (ev) => { ev.preventDefault(); exec(b.dataset.cmd, b.dataset.val); }));
    box.querySelector('#cvblock').addEventListener('change', (ev) => { exec('formatBlock', ev.target.value); });
    box.querySelector('#cvfont').addEventListener('change', (ev) => { if (ev.target.value) exec('fontName', ev.target.value); ev.target.value = ''; });
    box.querySelector('#cvsize').addEventListener('change', (ev) => { if (ev.target.value) exec('fontSize', ev.target.value); ev.target.value = ''; });
    box.querySelector('#cvcolor').addEventListener('input', (ev) => exec('foreColor', ev.target.value));
    box.querySelectorAll('[data-fld]').forEach((b) => b.addEventListener('mousedown', (ev) => { ev.preventDefault(); exec('insertText', `{{${b.dataset.fld}}}`); }));
    body.addEventListener('paste', (ev) => { ev.preventDefault(); const txt = (ev.clipboardData || window.clipboardData).getData('text/plain'); document.execCommand('insertText', false, txt); });
    box.querySelector('#mex').addEventListener('click', () => { box.remove(); re(); });
    const save = async () => {
      if (!form.title.value.trim()) throw new Error('Donnez un titre au modèle');
      const x = { ...formData(form), html: body.innerHTML };
      if (!id) id = (await api('POST', '/api/modeles', { title: x.title, action: x.action, folder: x.folder, design: x.design, body: '' })).id;
      await api('PUT', `/api/modeles/${id}`, x);
      return id;
    };
    box.querySelector('#mesave').addEventListener('click', async () => { try { await save(); toast('Modèle enregistré'); } catch (e) { toast(e.message); } });
    box.querySelector('#meap').addEventListener('click', async () => { try { await save(); await openPdf(`/api/modeles/${id}/apercu.pdf`); } catch (e) { toast(e.message); } });
  };
  /** Galerie : aperçu d'un modèle avant de le créer, dans la mise en page choisie. */
  const galleryPreview = (key) => {
    const g = d.galerie[key];
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog cv-dialog"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(g.title)}</h2>
        <span class="row"><button type="button" id="gpuse">Utiliser ce modèle</button><button type="button" class="ghost small" id="gpx">Fermer</button></span></div>
      <p class="small muted">Choisissez une mise en page : l'aperçu se met à jour. Après « Utiliser ce modèle », vous pourrez tout modifier (texte, couleurs, polices…).</p>
      <div class="cv-designs">${Object.entries(d.designs).map(([k, dz]) => `<label class="mdesign small"><input type="radio" name="gpd" value="${k}" ${g.design === k ? 'checked' : ''}>${designThumb(dz, '')}<span>${esc(dz.label)}</span></label>`).join('')}</div>
      <div class="viewer-body gp-body"><p class="muted small">Chargement de l'aperçu…</p></div></div>`;
    document.body.appendChild(box);
    let url = null;
    const show = async () => {
      const dz = box.querySelector('[name=gpd]:checked').value;
      try { const r = await fetch(`/api/modeles/preset/${key}/apercu.pdf?design=${dz}`); if (!r.ok) throw new Error('Aperçu impossible');
        await renderPdfInto(box.querySelector('.gp-body'), await r.blob(), g.title); } catch (e) { box.querySelector('.gp-body').innerHTML = `<p class="small">${esc(e.message)}</p>`; }
    };
    box.querySelectorAll('[name=gpd]').forEach((r) => r.addEventListener('change', show));
    box.querySelector('#gpx').addEventListener('click', () => { box.remove(); if (url) URL.revokeObjectURL(url); });
    box.querySelector('#gpuse').addEventListener('click', async () => {
      const r = await api('POST', '/api/modeles', { preset: key, design: box.querySelector('[name=gpd]:checked').value });
      box.remove(); toast('Modèle créé : personnalisez-le puis enregistrez'); editor(r.id);
    });
    show();
  };
  const sender = (t) => {
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog wide"><div class="row" style="justify-content:space-between"><h2>Envoyer « ${esc(t.title)} »</h2><button type="button" class="ghost small" id="msx">Fermer</button></div>
      <form id="msf"><div class="grid"><label>Destinataires<select name="target" id="mstg"><option value="all">Tous les salariés (${active.length})</option>${sites.map((s) => `<option value="site:${s.id}">Site ${esc(s.name)}</option>`).join('')}<option value="choix">Choisir…</option></select></label>
        <label>Envoi<select name="action">${Object.entries(d.actions).map(([k, l]) => `<option value="${k}" ${k === t.action ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>Aperçu pour<select id="msap"><option value="">— Choisir un salarié —</option>${active.map((e) => `<option value="${e.id}">${pn(e)}</option>`).join('')}</select></label></div>
        <div id="mspick" class="mspick" hidden>${active.map((e) => `<label class="row small"><input type="checkbox" value="${e.id}" style="width:auto"> ${pn(e)}</label>`).join('')}</div>
        <div class="row"><button type="submit">Envoyer</button></div></form><div id="msres"></div>
      <p class="small muted">Chaque salarié reçoit le document dans son coffre-fort, avec une notification s'il les a activées. Signature : électronique simple, avec mot de passe ressaisi et preuve horodatée.</p></div>`;
    document.body.appendChild(box);
    box.querySelector('#msx').addEventListener('click', () => { box.remove(); re(); });
    box.querySelector('#mstg').addEventListener('change', (ev) => { box.querySelector('#mspick').hidden = ev.target.value !== 'choix'; });
    box.querySelector('#msap').addEventListener('change', (ev) => { if (ev.target.value) openPdf(`/api/modeles/${t.id}/apercu.pdf?employee_id=${ev.target.value}`).catch((e) => toast(e.message)); });
    const send = async (x, force) => {
      const body = { action: x.action, force };
      if (x.target === 'all') body.all = true; else if (x.target.startsWith('site:')) body.site_id = Number(x.target.slice(5));
      else body.employee_ids = [...box.querySelectorAll('#mspick input:checked')].map((c) => Number(c.value));
      const r = await api('POST', `/api/modeles/${t.id}/envoyer`, body);
      box.querySelector('#msres').innerHTML = `<div class="alert info">${r.sent} document(s) envoyé(s).</div>${r.blocked.length ? `<div class="alert medium">Non envoyés, champs vides : ${r.blocked.map((b) => `<div class="small">${esc(b.name)} : ${esc(b.missing.join(', '))}</div>`).join('')}
        <p class="small">Complétez la fiche de ces salariés, ou envoyez quand même (le texte portera « [à compléter] »).</p><button type="button" class="ghost small" id="msforce">Envoyer quand même</button></div>` : ''}`;
      box.querySelector('#msforce')?.addEventListener('click', () => {
        const ids = r.blocked.map((b) => b.employee_id);
        api('POST', `/api/modeles/${t.id}/envoyer`, { action: x.action, employee_ids: ids, force: true }).then((r2) => { toast(`${r2.sent} document(s) envoyé(s)`); box.remove(); re(); }).catch((e) => toast(e.message));
      });
    };
    onSubmit(box.querySelector('#msf'), (x) => send(x, false));
  };
  $('#mnew').addEventListener('click', () => editor(null));
  if (MOD_OPEN) { const id = MOD_OPEN; MOD_OPEN = null; editor(id); }
  v.querySelectorAll('[data-mgal]').forEach((b) => b.addEventListener('click', () => galleryPreview(b.dataset.mgal)));
  v.querySelectorAll('[data-mpre]').forEach((b) => b.addEventListener('click', async () => { const r = await api('POST', '/api/modeles', { preset: b.dataset.mpre }); toast('Modèle créé : complétez les passages « [à compléter] »'); editor(r.id); }));
  $('#mri').addEventListener('click', async () => { const r = await api('POST', '/api/modeles', { preset: 'reglement' }); toast('Modèle de règlement intérieur créé : complétez les passages « [à compléter] »'); editor(r.id); });
  $('#mimp').addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    const title = prompt('Titre du document :', f.name.replace(/\.(docx|pdf)$/i, '')); if (!title) return;
    const r = await fetch(`/api/modeles/import?title=${encodeURIComponent(title)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast(j.error || 'Import impossible'); return; }
    toast(j.kind === 'texte' ? 'Word importé : ajoutez les champs à remplir automatiquement' : 'PDF importé : il sera envoyé tel quel');
    if (j.kind === 'texte') editor(j.id); else re();
  });
  v.querySelectorAll('[data-med]').forEach((b) => b.addEventListener('click', () => editor(Number(b.dataset.med))));
  v.querySelectorAll('[data-map]').forEach((b) => b.addEventListener('click', () => openPdf(`/api/modeles/${b.dataset.map}/apercu.pdf`).catch((e) => toast(e.message))));
  v.querySelectorAll('[data-msend]').forEach((b) => b.addEventListener('click', () => sender(d.templates.find((t) => t.id === Number(b.dataset.msend)))));
  v.querySelectorAll('[data-mdel]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Supprimer ce modèle ? Les documents déjà envoyés restent dans les coffres-forts.')) return; await api('DELETE', `/api/modeles/${b.dataset.mdel}`); re(); }));
  v.querySelectorAll('[data-msui]').forEach((b) => b.addEventListener('click', async () => {
    const rows = await api('GET', `/api/modeles/${b.dataset.msui}/suivi`);
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog wide"><div class="row" style="justify-content:space-between"><h2>Suivi des envois</h2><button type="button" class="ghost small" id="mux">Fermer</button></div>
      <div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Envoyé le</th><th>Ouvert</th><th>Signé / lu</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${pn(r)}</td><td>${fr(r.sent_at.slice(0, 10))}</td><td>${r.first_viewed_at ? fr(r.first_viewed_at.slice(0, 10)) : '—'}</td>
        <td>${!r.action ? '<span class="muted">pour information</span>' : r.action_done_at ? `<span class="pill ok">${r.action === 'sign' ? 'signé' : 'lu'} le ${fr(r.action_done_at.slice(0, 10))}</span>` : '<span class="pill warn">en attente</span>'}</td></tr>`).join('')}</tbody></table></div></div>`;
    document.body.appendChild(box);
    box.querySelector('#mux').addEventListener('click', () => box.remove());
  }));
}

// ---------------- Obligations de l'employeur et grille de salaires ----------------
async function viewObligations(v) {
  const [o, g] = await Promise.all([api('GET', '/api/obligations'), api('GET', '/api/grille')]);
  const ST = { a_faire: '<span class="pill bad">à faire</span>', a_surveiller: '<span class="pill warn">à surveiller</span>', a_jour: '<span class="pill ok">à jour</span>', non_concerne: '<span class="pill">non concerné</span>' };
  const order = { a_faire: 0, a_surveiller: 1, a_jour: 2, non_concerne: 3 };
  const items = [...o.items].sort((a, b) => order[a.status] - order[b.status]);
  const dates = [...new Set(g.rows.map((r) => r.effective_date || ''))];
  v.innerHTML = `<h1>Obligations et conformité</h1>
    <div class="card"><p>Effectif retenu : <strong>${o.headcount} salarié(s)</strong> <small class="muted">(hors apprentis, stagiaires et fiches hors effectif). Pour les cotisations, un seuil n'est franchi qu'après 5 années civiles consécutives ; pour le CSE, après 12 mois consécutifs.</small></p></div>
    <div class="card"><h2>Calendrier des obligations</h2><div class="obl-list">
      ${items.map((x) => `<div class="obl ${x.status}"><div class="row" style="justify-content:space-between;align-items:flex-start;gap:10px">
          <span><strong>${esc(x.title)}</strong> ${ST[x.status]}<small class="muted" style="display:block">${x.from > 1 ? `à partir de ${x.from} salariés` : 'dès le premier salarié'}${x.last ? ` · fait le ${fr(x.last)}` : ''}${x.due ? ` · prochaine échéance ${fr(x.due)}` : ''}${x.note ? ` · ${esc(x.note)}` : ''}</small></span>
          <span class="row" style="flex-shrink:0;gap:6px">${x.internal ? `<a class="btnlike ghost small" href="${x.internal}">Ouvrir</a>` : ''}${x.link ? `<a class="btnlike ghost small" href="${esc(x.link)}" target="_blank" rel="noopener">Site officiel</a>` : ''}${x.concerned && !x.auto && !x.perEmployee ? `<button type="button" class="ghost small" data-odone="${x.key}">${x.last ? 'Mettre à jour' : 'Marquer comme fait'}</button>` : ''}</span></div>
        <p class="small" style="margin:6px 0 0">${esc(x.text)}</p>
        ${x.detail && x.detail.overdue.length ? `<p class="small warn-t" style="margin:6px 0 0">Entretiens en retard : ${x.detail.overdue.map((r) => `${esc(r.name)} (${r.last ? `dernier le ${fr(r.last)}` : `depuis l'entrée`})`).join(', ')}. À suivre et marquer dans RH › Entretiens.</p>` : ''}
        ${x.detail && x.detail.soon.length ? `<p class="small muted" style="margin:4px 0 0">Dans les 3 mois : ${x.detail.soon.map((r) => `${esc(r.name)} (${fr(r.due)})`).join(', ')}.</p>` : ''}</div>`).join('')}</div></div>
    <div class="card"><h2>Grille des salaires minima ${g.idcc ? `(convention ${esc(g.idcc)})` : ''}</h2>
      <p class="small">Recopiez la grille de votre convention collective (texte en vigueur sur Légifrance ou sur le site de votre branche) : une ligne par niveau, au format <code>Niveau ; montant</code> ou <code>Niveau ; libellé ; montant</code>. Le niveau doit être écrit comme la « classification » des fiches salariés. ZotRH ne fournit pas ces montants : ils changent à chaque avenant.</p>
      <form id="grf"><div class="grid">
        <label>Montants<select name="unit"><option value="mensuel" ${g.unit === 'mensuel' ? 'selected' : ''}>mensuels (temps plein)</option><option value="annuel" ${g.unit === 'annuel' ? 'selected' : ''}>annuels (temps plein)</option></select></label>
        <label>En vigueur depuis le<input type="date" name="effective_date" data-allow-empty="1"></label></div>
        <label>Grille<textarea name="text" rows="6" class="mebody" placeholder="A1 ; Employé débutant ; 1 850,00&#10;A2 ; 1 900,00&#10;B1 ; 2 050,00"></textarea></label>
        <button type="submit">Enregistrer la grille</button></form>
      ${g.rows.length ? `<div class="table-wrap"><table><thead><tr><th>Niveau</th><th>Libellé</th><th class="num">Minimum ${g.unit}</th><th>En vigueur depuis</th></tr></thead><tbody>
        ${g.rows.map((r) => `<tr><td>${esc(r.level)}</td><td>${esc(r.label || '')}</td><td class="num">${euros(r.amount_cents)}</td><td>${r.effective_date ? fr(r.effective_date) : '—'}</td></tr>`).join('')}</tbody></table></div>
        <p class="small muted">${dates.length > 1 ? 'Plusieurs grilles enregistrées : la plus récente en vigueur à la date du bulletin s\'applique.' : ''}</p>` : '<p class="muted small">Aucune grille enregistrée : seul le SMIC est contrôlé.</p>'}
      <h3>Contrôle des salaires</h3><div id="grctl"><p class="muted small">Chargement…</p></div></div>`;
  v.querySelectorAll('[data-odone]').forEach((b) => b.addEventListener('click', async () => {
    const date = prompt('Date de réalisation (JJ/MM/AAAA) :', fr(today())); if (!date) return;
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date.trim()); if (!m) { toast('Date au format JJ/MM/AAAA'); return; }
    const note = prompt('Précision (facultatif) : document, prestataire, procès-verbal de carence…', '') || '';
    try { await api('PUT', `/api/obligations/${b.dataset.odone}`, { date: `${m[3]}-${m[2]}-${m[1]}`, note }); toast('Enregistré'); viewObligations(v); } catch (e) { toast(e.message); }
  }));
  onSubmit($('#grf'), async (d) => { const r = await api('PUT', '/api/grille', d); toast(`${r.rows} niveau(x) enregistré(s)`); viewObligations(v); });
  api('GET', '/api/grille/controle').then((rows) => {
    const bad = rows.filter((r) => r.issues.length);
    $('#grctl').innerHTML = `<p class="small">${bad.length ? `<strong class="warn-t">${bad.length} salarié(s) à vérifier</strong>` : '<strong>Tous les salaires de base respectent les minima connus.</strong>'} <span class="muted">Salaire de base ramené au temps plein, comparé au SMIC et au minimum du niveau.</span></p>
      <div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Classification</th><th class="num">Base temps plein</th><th class="num">Minimum applicable</th><th>Contrôle</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.classification || '—')}</td><td class="num">${euros(Math.round(r.full_time * 100))}</td><td class="num">${euros(Math.round(r.floor * 100))}<small class="muted" style="display:block">${r.minimum && r.minimum.monthly >= (r.smic || 0) ? `niveau ${esc(r.minimum.level)}` : 'SMIC'}</small></td>
        <td>${r.issues.length ? r.issues.map((i) => `<small class="warn-t" style="display:block">${esc(i)}</small>`).join('') : '<span class="pill ok">conforme</span>'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Aucun salaire de base renseigné.</td></tr>'}</tbody></table></div>`;
  }).catch((e) => { $('#grctl').innerHTML = `<p class="muted small">${esc(e.message)}</p>`; });
}

// ---------------- Entretiens planifiés ----------------
let ENT_FILTER = { q: '', status: 'a_traiter', rule: '' };
/** Compte rendu d'entretien : réponses du salarié, éléments du dossier, brouillon pré-rempli et formulations. */
async function crEditor(id, onClose) {
  const d = await api('GET', `/api/entretiens/preparations/${id}`);
  const done = d.status === 'termine';
  const val = (s) => (d.report ? d.report[s] : d.draft[s]) || '';
  const box = document.createElement('div'); box.className = 'overlay';
  const f = d.facts;
  box.innerHTML = `<div class="card dialog wide crd"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(d.kind_label)} — ${esc(d.employee.name)}</h2><button type="button" class="ghost small" id="crx">Fermer</button></div>
    <div class="crgrid"><aside class="craside">
      <h3>Préparation du salarié</h3>${d.shared ? d.questions.map((x) => `<div class="small"><strong>${esc(x.label)}</strong><p>${esc(x.answer) || '<em class="muted">pas de réponse</em>'}</p></div>`).join('') : '<p class="small muted">Le salarié n\'a pas encore transmis sa préparation. Vous pouvez rédiger quand même : ses réponses s\'ajouteront au brouillon dès qu\'il les aura transmises (si le compte rendu n\'est pas encore commencé).</p>'}
      <h3>Dans son dossier</h3><ul class="small">
        <li>Poste : ${esc(f.job || '—')}, depuis le ${fr(f.start)}</li><li>Dernier entretien professionnel : ${f.last_pro ? fr(f.last_pro) : 'aucun enregistré'}</li>
        <li>Formations ${d.kind === 'bilan6' ? 'sur 6 ans' : 'depuis'} : ${(d.kind === 'bilan6' ? f.trainings6 : f.trainings).map((t) => esc(`${t.title} (${fr(t.date)})`)).join(', ') || 'aucune enregistrée'}</li>
        ${d.kind === 'bilan6' ? `<li>Évolutions : ${f.moves.map((m) => esc(`${m.label} (${fr(m.date)})`)).join(', ') || 'aucune enregistrée'}</li>` : ''}</ul>
      ${d.notes.map((n) => `<div class="alert low small">${esc(n)}</div>`).join('')}</aside>
    <form id="crf"><label style="max-width:220px">Date de l'entretien<input type="date" name="date" max="${today()}" value="${esc(d.report_date || (d.planned && d.planned <= today() ? d.planned : today()))}" ${done ? 'disabled' : ''}></label>
      ${d.sections.map((s, i) => `<div class="crsec"><label>${esc(s)}<textarea name="s${i}" rows="5" maxlength="4000" ${done ? 'disabled' : ''}>${esc(val(s))}</textarea></label>
        ${done ? '' : `<div class="crchips">${(d.phrases[s] || []).map((ph) => `<button type="button" class="chip" data-ph="${i}" data-txt="${esc(ph)}">+ ${esc(ph.length > 60 ? `${ph.slice(0, 57)}…` : ph)}</button>`).join('')}</div>`}</div>`).join('')}
      ${done ? `<div class="alert info">Compte rendu validé le ${fr(d.report_date)} : il est dans le coffre-fort du salarié (dossier Entretiens), à signer.</div>`
        : `<p class="small muted">Relisez le brouillon : remplacez les « … » et retirez ce qui ne convient pas. À la validation, le compte rendu (PDF à votre logo) part à la signature dans le coffre-fort du salarié, et l'entretien est marqué comme fait.</p>
      <div class="row"><button type="button" class="ghost" id="crsave">Enregistrer le brouillon</button><button type="submit">Valider et envoyer à la signature</button></div>`}</form></div></div>`;
  document.body.appendChild(box);
  const close = () => { box.remove(); if (onClose) onClose(); };
  box.querySelector('#crx').addEventListener('click', close);
  if (done) return;
  const form = box.querySelector('#crf');
  box.querySelectorAll('[data-ph]').forEach((b) => b.addEventListener('click', () => {
    const ta = form.querySelector(`[name="s${b.dataset.ph}"]`);
    ta.value = `${ta.value.trim()}${ta.value.trim() ? '\n' : ''}${b.dataset.txt}`; ta.focus();
  }));
  const payload = () => ({ date: form.date.value, sections: Object.fromEntries(d.sections.map((s, i) => [s, form.querySelector(`[name="s${i}"]`).value])) });
  box.querySelector('#crsave').addEventListener('click', async () => { try { await api('PUT', `/api/entretiens/preparations/${id}/compte-rendu`, payload()); toast('Brouillon enregistré'); } catch (e) { toast(e.message); } });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!confirm('Valider le compte rendu et l\'envoyer à la signature du salarié ?')) return;
    try { await api('POST', `/api/entretiens/preparations/${id}/valider`, payload()); toast('Compte rendu envoyé à la signature ; entretien marqué comme fait'); close(); } catch (e) { toast(e.message); }
  });
}

/** Espace salarié : préparer ses entretiens. Les réponses restent privées tant qu'elles ne sont pas transmises. */
async function viewMesEntretiens(v) {
  const list = await api('GET', '/api/me/entretiens');
  v.innerHTML = `<h1>Mes entretiens</h1><div class="card" id="entmod" hidden></div>
    ${list.length ? '' : '<div class="card"><p class="muted">Aucun entretien à préparer pour le moment. Quand votre responsable vous enverra une préparation, elle apparaîtra ici.</p></div>'}
    ${list.map((p) => `<div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(p.kind_label)}${p.planned ? ` <small class="muted">prévu le ${fr(p.planned)}</small>` : ''}</h2>
        ${p.status === 'termine' ? '<span class="pill ok">entretien réalisé</span>' : p.shared_at ? `<span class="pill ok">transmise le ${fr(p.shared_at.slice(0, 10))}</span>` : '<span class="pill warn">à préparer</span>'}</div>
      ${p.message ? `<p class="small"><em>« ${esc(p.message)} »</em></p>` : ''}
      ${p.status === 'termine' ? `<p class="small">Le compte rendu est dans votre <a href="#/coffre">coffre-fort</a> (dossier Entretiens) : lisez-le et signez-le.</p>` : `
      <p class="small muted">Prenez quelques minutes pour réfléchir à ces questions. ${p.shared_at ? '' : 'Vos réponses restent <strong>privées</strong> tant que vous ne les transmettez pas.'}</p>
      <form data-mef="${p.id}">${p.questions.map((x) => `<label>${esc(x.label)}${x.help ? `<small class="muted" style="display:block;font-weight:400">${esc(x.help)}</small>` : ''}<textarea name="${x.id}" rows="3" maxlength="3000" ${p.shared_at ? 'disabled' : ''}>${esc(x.answer)}</textarea></label>`).join('')}
        ${p.shared_at ? '<p class="small">Préparation transmise : vous pourrez compléter de vive voix pendant l\'entretien.</p>' : '<div class="row"><button type="button" class="ghost" data-mesave>Enregistrer pour plus tard</button><button type="submit">Transmettre à mon responsable</button></div>'}</form>`}</div>`).join('')}`;
  v.querySelectorAll('[data-mef]').forEach((f) => {
    const send = async (share) => {
      const answers = Object.fromEntries([...f.querySelectorAll('textarea')].map((t) => [t.name, t.value]));
      try { await api('PUT', `/api/me/entretiens/${f.dataset.mef}`, { answers, share }); toast(share ? 'Préparation transmise, merci !' : 'Réponses enregistrées (privées)'); if (share) viewMesEntretiens(v); } catch (e) { toast(e.message); }
    };
    f.querySelector('[data-mesave]')?.addEventListener('click', () => send(false));
    f.addEventListener('submit', (ev) => { ev.preventDefault(); if (confirm('Transmettre vos réponses ? Vous ne pourrez plus les modifier ensuite.')) send(true); });
  });
  interviewTemplates($('#entmod'), [], false);
}

/** Modèles d'entretien de l'entreprise : déposés une fois, retrouvés au même endroit (et partagés avec les salariés si on le souhaite). */
async function interviewTemplates(box, rules = [], staff = false) {
  if (!box) return;
  const list = await api('GET', '/api/entretiens/modeles').catch(() => []);
  if (!staff && !list.length) { box.hidden = true; return; }
  box.hidden = false;
  const ruleName = (id) => rules.find((r) => r.id === id)?.name || '';
  const icon = (e) => ({ pdf: 'PDF', doc: 'Word', docx: 'Word', odt: 'Texte', xls: 'Excel', xlsx: 'Excel', ods: 'Tableur' }[e] || e.toUpperCase());
  box.innerHTML = `<h2>${staff ? 'Modèles d\'entretien de l\'entreprise' : 'Modèles d\'entretien'}</h2>
    <p class="small muted" style="margin-top:0">${staff ? 'Déposez ici vos propres trames (Word, PDF, LibreOffice, Excel) : elles sont rangées au même endroit, chiffrées, et téléchargeables à tout moment. Cochez « visible des salariés » pour qu\'ils puissent les préparer.' : 'Les trames de votre entreprise, pour préparer votre entretien.'}</p>
    ${list.length ? `<div class="tpllist">${list.map((t) => `<div class="tplit"><span class="pill">${icon(t.ext)}</span><a href="/api/entretiens/modeles/${t.id}/file" target="_blank" rel="noopener"><strong>${esc(t.title)}</strong></a>
      <small class="muted">${t.rule_id ? esc(ruleName(t.rule_id)) + ' · ' : ''}${staff ? (t.shared ? 'visible des salariés' : 'réservé aux RH') + ' · ' : ''}déposé le ${fr(t.uploaded_at.slice(0, 10))}</small>
      ${staff ? `<span class="acts"><button type="button" class="ghost small" data-tsh="${t.id}" data-v="${t.shared ? 0 : 1}">${t.shared ? 'Masquer aux salariés' : 'Montrer aux salariés'}</button><button type="button" class="ghost small danger" data-tdel="${t.id}">Retirer</button></span>` : ''}</div>`).join('')}</div>` : '<p class="small muted">Aucun modèle déposé pour le moment.</p>'}
    ${staff ? `<form id="tplf" class="row" style="margin-top:10px;flex-wrap:wrap;align-items:flex-end">
      <label style="margin:0">Fichier<input type="file" name="file" accept=".pdf,.doc,.docx,.odt,.xls,.xlsx,.ods" required></label>
      <label style="margin:0">Nom<input name="title" placeholder="ex. Trame entretien annuel 2026"></label>
      <label style="margin:0">Pour<select name="rule_id"><option value="">Tous les entretiens</option>${rules.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}</select></label>
      <label class="check" style="margin:0"><input type="checkbox" name="shared" checked> Visible des salariés</label>
      <button type="submit">Déposer le modèle</button></form>` : ''}`;
  if (!staff) return;
  box.querySelector('#tplf').addEventListener('submit', async (ev) => {
    ev.preventDefault(); const f = ev.target, file = f.file.files[0]; if (!file) return;
    const qs = new URLSearchParams({ name: file.name, title: f.title.value || file.name, rule_id: f.rule_id.value, shared: f.shared.checked ? '1' : '0' });
    const r = await fetch(`/api/entretiens/modeles?${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
    if (!r.ok) { toast((await r.json().catch(() => ({}))).error || 'Envoi impossible'); return; }
    toast('Modèle déposé'); interviewTemplates(box, rules, staff);
  });
  box.querySelectorAll('[data-tsh]').forEach((b) => b.addEventListener('click', async () => { await api('PUT', `/api/entretiens/modeles/${b.dataset.tsh}`, { shared: b.dataset.v === '1' }); interviewTemplates(box, rules, staff); }));
  box.querySelectorAll('[data-tdel]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Retirer ce modèle ?')) return; await api('DELETE', `/api/entretiens/modeles/${b.dataset.tdel}`); interviewTemplates(box, rules, staff); }));
}

// ---------------- Recrutement ----------------
let RECRU_OFFER = '';
async function viewRecrutement(v) {
  const d = await api('GET', '/api/recrutement');
  const fresh = d.candidates.filter((c) => c.stage === 'nouveau').length;
  setBadge('nb-recru', fresh);
  const offerName = (id) => d.offers.find((o) => o.id === id)?.title || 'Candidature spontanée';
  const list = d.candidates.filter((c) => !RECRU_OFFER || String(c.offer_id || 'spont') === RECRU_OFFER);
  const stars = (n) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '');
  v.innerHTML = `<h1>Recrutement</h1>${modeEmploi('recrutement', [
      '<strong>Créez une offre</strong> (poste, contrat, lieu, description) : ZotRH rédige le texte de l\'annonce, à copier sur Indeed, France Travail, LinkedIn ou vos réseaux.',
      '<strong>Publiez-la sur votre page carrières</strong> : un lien public où les candidats déposent leur CV (avec leur consentement RGPD). Les candidatures arrivent ici, rien n\'est à ressaisir.',
      'Vous pouvez aussi <strong>ajouter un candidat à la main</strong> (CV reçu par e-mail, candidature spontanée).',
      '<strong>Faites avancer chaque candidat</strong> dans les colonnes : nouvelle candidature, présélection, entretien, proposition, puis embauché(e) ou non retenu(e). Notez vos impressions d\'entretien sur sa carte.',
      '<strong>Refus</strong> : ZotRH propose un message poli, envoyé par e-mail ou à copier. <strong>Embauche</strong> : un clic crée la fiche salarié et lance le parcours d\'embauche (contrat, DPAE, mutuelle…).',
      'Les candidatures sont effacées automatiquement 2 ans après le dernier contact (RGPD). Aucun tri automatique ni intelligence artificielle : c\'est vous qui décidez.'])}
    <div class="grid">
      <div class="card"><div class="muted small">Postes ouverts</div><div class="kpi">${d.offers.filter((o) => o.status === 'ouvert').length}</div></div>
      <div class="card"><div class="muted small">Nouvelles candidatures</div><div class="kpi" style="color:${fresh ? 'var(--danger)' : 'var(--ok)'}">${fresh}</div></div>
      <div class="card"><div class="muted small">En cours</div><div class="kpi">${d.candidates.filter((c) => ['preselection', 'entretien', 'proposition'].includes(c.stage)).length}</div></div></div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Postes</h2><button type="button" id="ronew">Nouveau poste</button></div>
      ${d.offers.map((o) => `<div class="absent"><span><strong>${esc(o.title)}</strong> <span class="pill ${o.status === 'ouvert' ? 'ok' : ''}">${{ ouvert: 'ouvert', pourvu: 'pourvu', ferme: 'fermé' }[o.status]}</span>${o.published && o.status === 'ouvert' ? ' <span class="pill">sur la page Carrières</span>' : ''}
          <small class="muted" style="display:block">${esc([d.contrats[o.contract_type], o.site_name, o.start_date ? `début ${fr(o.start_date)}` : ''].filter(Boolean).join(' · '))} · ${o.candidates} candidature(s)${o.fresh ? `, dont ${o.fresh} nouvelle(s)` : ''}</small></span>
        <span class="row"><button type="button" class="ghost small" data-roann="${o.id}">Texte de l'annonce</button><button type="button" class="ghost small" data-roed="${o.id}">Modifier</button></span></div>`).join('') || '<p class="muted small">Aucun poste. Créez-en un pour préparer l\'annonce et suivre les candidatures.</p>'}</div>
    <div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Candidatures</h2>
      <span class="row"><select id="rofilt" style="width:auto"><option value="">Tous les postes</option>${d.offers.map((o) => `<option value="${o.id}" ${RECRU_OFFER === String(o.id) ? 'selected' : ''}>${esc(o.title)}</option>`).join('')}<option value="spont" ${RECRU_OFFER === 'spont' ? 'selected' : ''}>Candidatures spontanées</option></select>
      <button type="button" class="ghost" id="rcnew">Ajouter un candidat</button></span></div>
      <div class="kanban">${Object.entries(d.stages).map(([k, l]) => { const col = list.filter((c) => c.stage === k); return `<div class="kcol"><div class="khead">${esc(l)} <small class="muted">${col.length}</small></div>
        ${col.map((c) => `<button type="button" class="kcard" data-rc="${c.id}"><strong>${pn(c)}</strong><small>${esc(offerName(c.offer_id))}</small>
          <small class="muted">${esc(d.sources[c.source] || '')} · ${fr(c.created_at.slice(0, 10))}${c.has_cv ? ' · CV' : ''}</small>${c.rating ? `<small class="stars">${stars(c.rating)}</small>` : ''}${c.interview_at ? `<small>${ICO.cal} ${fr(c.interview_at.slice(0, 10))}${c.interview_at.length > 10 ? ` ${c.interview_at.slice(11, 16)}` : ''}</small>` : ''}</button>`).join('')}</div>`; }).join('')}</div>
      <p class="small muted">Données des candidats : conservées au plus 2 ans après le dernier échange puis effacées automatiquement (recommandation de la CNIL) ; un candidat peut demander leur suppression à tout moment (bouton « Effacer »).</p></div>
    <div class="card"><h2>Page Carrières</h2>
      <p class="small">Une page publique, à votre nom, liste les postes que vous choisissez de publier. Les candidats y postulent avec leur CV, et la candidature arrive directement ici (avec une notification). Facultatif : vous pouvez aussi publier le texte de l'annonce sur France Travail, Indeed ou LinkedIn et saisir les candidats vous-même.</p>
      <form id="rcar"><label class="row small"><input type="checkbox" name="enabled" ${d.careers.enabled ? 'checked' : ''} style="width:auto"> Activer la page Carrières</label>
        <label>Présentation de l'entreprise (facultatif)<textarea name="intro" rows="2" maxlength="1000">${esc(d.careers.intro)}</textarea></label>
        <div class="row"><button type="submit" class="ghost">Enregistrer</button>${d.careers.url && d.careers.enabled ? `<a class="btnlike ghost" href="${esc(d.careers.url)}" target="_blank" rel="noopener">Voir la page</a><button type="button" class="ghost small" id="rcarcp">Copier le lien</button>` : ''}</div></form></div>`;
  const reload = () => viewRecrutement(v);
  $('#rofilt').addEventListener('change', (ev) => { RECRU_OFFER = ev.target.value; reload(); });
  const offerForm = (o = {}) => {
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog wide"><div class="row" style="justify-content:space-between"><h2>${o.id ? 'Modifier le poste' : 'Nouveau poste'}</h2><button type="button" class="ghost small" id="rox">Fermer</button></div>
      <form id="rof"><div class="grid"><label>Intitulé<input name="title" required maxlength="120" value="${esc(o.title || '')}" placeholder="ex. Formateur / Formatrice en anglais"></label>
        <label>Contrat<select name="contract_type">${Object.entries(d.contrats).map(([k, l]) => `<option value="${k}" ${o.contract_type === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>Site<select name="site_id"><option value="">—</option>${d.sites.map((x) => `<option value="${x.id}" ${o.site_id === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
        <label>Début<input type="date" name="start_date" value="${esc(o.start_date || '')}" data-allow-empty="1"></label>
        <label>Heures par semaine<input type="number" step="0.5" name="hours" value="${o.hours ?? 35}"></label>
        <label>Rémunération (texte affiché)<input name="salary_text" maxlength="120" value="${esc(o.salary_text || '')}" placeholder="ex. selon la grille de la convention 1516" data-allow-empty="1"></label></div>
        <label>Missions<textarea name="description" rows="5" maxlength="6000" data-allow-empty="1">${esc(o.description || '')}</textarea></label>
        <label>Profil recherché<textarea name="profile" rows="3" maxlength="3000" data-allow-empty="1">${esc(o.profile || '')}</textarea></label>
        <label class="row small"><input type="checkbox" name="published" ${o.published ? 'checked' : ''} style="width:auto"> Publier sur la page Carrières</label>
        ${o.id ? `<label>Statut<select name="status">${[['ouvert', 'Ouvert'], ['pourvu', 'Pourvu'], ['ferme', 'Fermé']].map(([k, l]) => `<option value="${k}" ${o.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
        <div class="row"><button type="submit">Enregistrer</button>${o.id && !o.candidates ? '<button type="button" class="ghost" id="rodel">Supprimer</button>' : ''}</div></form>
      <p class="small muted">Rappel : l'annonce ne doit mentionner ni âge, ni sexe, ni origine, ni situation de famille, ni aucun autre critère discriminatoire (art. L1132-1). « H/F » est ajouté automatiquement.</p></div>`;
    document.body.appendChild(box);
    box.querySelector('#rox').addEventListener('click', () => box.remove());
    onSubmit(box.querySelector('#rof'), async (x) => { x.published = Boolean(x.published); if (o.id) await api('PUT', `/api/recrutement/offres/${o.id}`, x); else await api('POST', '/api/recrutement/offres', x); box.remove(); toast('Poste enregistré'); reload(); });
    box.querySelector('#rodel')?.addEventListener('click', async () => { if (!confirm('Supprimer ce poste ?')) return; await api('DELETE', `/api/recrutement/offres/${o.id}`); box.remove(); reload(); });
  };
  $('#ronew').addEventListener('click', () => offerForm());
  v.querySelectorAll('[data-roed]').forEach((b) => b.addEventListener('click', () => offerForm(d.offers.find((o) => o.id === Number(b.dataset.roed)))));
  v.querySelectorAll('[data-roann]').forEach((b) => b.addEventListener('click', async () => {
    const r = await api('GET', `/api/recrutement/offres/${b.dataset.roann}/annonce`);
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog wide"><h2>Texte de l'annonce</h2><textarea rows="18" id="roat">${esc(r.text)}</textarea>
      <p class="small muted">À copier sur France Travail (espace recruteur), Indeed, LinkedIn ou votre site. Relisez et adaptez si besoin.</p>
      <div class="row"><button type="button" id="roac">Copier</button><button type="button" class="ghost" id="roax">Fermer</button></div></div>`;
    document.body.appendChild(box);
    box.querySelector('#roax').addEventListener('click', () => box.remove());
    box.querySelector('#roac').addEventListener('click', async () => { try { await navigator.clipboard.writeText(box.querySelector('#roat').value); toast('Annonce copiée'); } catch { box.querySelector('#roat').select(); } });
  }));
  $('#rcnew').addEventListener('click', () => {
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Ajouter un candidat</h2><form id="rcf"><div class="grid"><label>Prénom<input name="first_name" required maxlength="60"></label><label>Nom<input name="last_name" required maxlength="60"></label>
      <label>E-mail<input type="email" name="email" maxlength="120" data-allow-empty="1"></label><label>Téléphone<input name="phone" maxlength="30" data-allow-empty="1"></label>
      <label>Poste<select name="offer_id"><option value="">Candidature spontanée</option>${d.offers.filter((o) => o.status === 'ouvert').map((o) => `<option value="${o.id}">${esc(o.title)}</option>`).join('')}</select></label>
      <label>Source<select name="source">${Object.entries(d.sources).filter(([k]) => k !== 'site').map(([k, l]) => `<option value="${k}" ${k === 'manuel' ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>
      <label>CV (facultatif)<input type="file" id="rccv" accept=".pdf,.doc,.docx,image/*"></label>
      <div class="row"><button type="submit">Ajouter</button><button type="button" class="ghost" id="rcx">Annuler</button></div></form></div>`;
    document.body.appendChild(box);
    box.querySelector('#rcx').addEventListener('click', () => box.remove());
    onSubmit(box.querySelector('#rcf'), async (x) => {
      const r = await api('POST', '/api/recrutement/candidats', x);
      const f = box.querySelector('#rccv').files[0];
      if (f) { const res = await fetch(`/api/recrutement/candidats/${r.id}/cv?name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'Content-Type': f.type || 'application/octet-stream' }, body: f }); if (!res.ok) toast((await res.json()).error); }
      box.remove(); toast('Candidat ajouté'); reload();
    });
  });
  v.querySelectorAll('[data-rc]').forEach((b) => b.addEventListener('click', async () => {
    const c = await api('GET', `/api/recrutement/candidats/${b.dataset.rc}`);
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog wide"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${pn(c)}</h2><button type="button" class="ghost small" id="rdx">Fermer</button></div>
      <p class="small">${esc(offerName(c.offer_id))} · ${esc(d.sources[c.source] || '')} · reçue le ${fr(c.created_at.slice(0, 10))}<br>${c.email ? `${ICO.mail} <a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ''} ${c.phone ? `${ICO.phone} <a href="tel:${esc(c.phone.replace(/[^0-9+]/g, ''))}">${esc(c.phone)}</a>` : ''}</p>
      ${c.message ? `<div class="alert low small"><strong>Message du candidat</strong><br>${esc(c.message)}</div>` : ''}
      <div class="row">${c.has_cv ? '<button type="button" class="ghost small" id="rdcv">Télécharger le CV</button>' : ''}<label class="ghost-file"><input type="file" id="rdcvup" hidden accept=".pdf,.doc,.docx,image/*"><span class="btnlike ghost small">${c.has_cv ? 'Remplacer le CV' : 'Ajouter le CV'}</span></label></div>
      <form id="rdf"><div class="grid"><label>Étape<select name="stage">${Object.entries(d.stages).map(([k, l]) => `<option value="${k}" ${c.stage === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label>Appréciation<select name="rating"><option value="0">—</option>${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${c.rating === n ? 'selected' : ''}>${'★'.repeat(n)}</option>`).join('')}</select></label>
        <label>Entretien le<input type="datetime-local" name="interview_at" value="${esc(c.interview_at || '')}" data-allow-empty="1"></label>
        <label>Poste<select name="offer_id"><option value="">Candidature spontanée</option>${d.offers.map((o) => `<option value="${o.id}" ${c.offer_id === o.id ? 'selected' : ''}>${esc(o.title)}</option>`).join('')}</select></label></div>
        <label>Notes (internes, factuelles et liées au poste)<textarea name="notes" rows="4" maxlength="4000" data-allow-empty="1">${esc(c.notes || '')}</textarea></label>
        <div class="row"><button type="submit">Enregistrer</button>
          ${c.employee_id ? '<span class="pill ok">embauché(e)</span>' : `<button type="button" class="ghost" id="rdhire">Embaucher</button><button type="button" class="ghost" id="rdno">Réponse négative</button>`}
          <button type="button" class="ghost small" id="rddel">Effacer (RGPD)</button></div></form><div id="rdres"></div></div>`;
    document.body.appendChild(box);
    const close = () => { box.remove(); reload(); };
    box.querySelector('#rdx').addEventListener('click', close);
    box.querySelector('#rdcv')?.addEventListener('click', () => download(`/api/recrutement/candidats/${c.id}/cv`, 'CV').catch((e) => toast(e.message)));
    box.querySelector('#rdcvup').addEventListener('change', async (ev) => { const f = ev.target.files[0]; if (!f) return; const res = await fetch(`/api/recrutement/candidats/${c.id}/cv?name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'Content-Type': f.type || 'application/octet-stream' }, body: f }); toast(res.ok ? 'CV enregistré' : (await res.json()).error); });
    onSubmit(box.querySelector('#rdf'), async (x) => { x.rating = Number(x.rating) || 0; x.offer_id = x.offer_id ? Number(x.offer_id) : null; await api('PUT', `/api/recrutement/candidats/${c.id}`, x); toast('Enregistré'); close(); });
    box.querySelector('#rdhire')?.addEventListener('click', async () => {
      const start = prompt('Date d\'embauche (JJ/MM/AAAA) :', ''); if (start === null) return;
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(start.trim());
      const r = await api('POST', `/api/recrutement/candidats/${c.id}/embaucher`, m ? { start_date: `${m[3]}-${m[2]}-${m[1]}` } : {});
      box.querySelector('#rdres').innerHTML = `<div class="alert info">Fiche salarié créée. Rédigez maintenant son contrat (le parcours d'embauche s'enchaîne : invitation, mutuelle, contrat, documents).
        <div class="row"><a class="btnlike" href="#/contrats" id="rdgo">Rédiger le contrat ›</a></div></div>`;
      CT_PRESEL = r.employee_id;
      box.querySelector('#rdgo').addEventListener('click', () => box.remove());
    });
    box.querySelector('#rdno')?.addEventListener('click', async () => {
      const send = c.email && confirm('Envoyer la réponse par e-mail au candidat ? (OK = envoyer, Annuler = afficher le texte à copier)');
      const r = await api('POST', `/api/recrutement/candidats/${c.id}/reponse`, { send });
      box.querySelector('#rdres').innerHTML = r.emailed ? '<div class="alert info">Réponse envoyée par e-mail. Candidature classée « non retenue ».</div>'
        : `<div class="alert low">${r.error ? `E-mail non envoyé (${esc(r.error)}). ` : ''}Texte à envoyer au candidat :<textarea rows="8">${esc(r.text)}</textarea></div>`;
    });
    box.querySelector('#rddel').addEventListener('click', async () => { if (!confirm('Effacer définitivement cette candidature et le CV ?')) return; await api('DELETE', `/api/recrutement/candidats/${c.id}`); toast('Candidature effacée'); close(); });
  }));
  onSubmit($('#rcar'), async (x) => { await api('PUT', '/api/recrutement/carrieres', { enabled: Boolean(x.enabled), intro: x.intro || '' }); toast('Page Carrières enregistrée'); reload(); });
  $('#rcarcp')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(d.careers.url); toast('Lien copié'); } catch { toast(d.careers.url); } });
}

// ---------------- Plan de formation ----------------
let FORM_YEAR = null;
async function viewFormation(v) {
  const d = await api('GET', `/api/formation${FORM_YEAR ? `?year=${FORM_YEAR}` : ''}`);
  FORM_YEAR = d.year;
  const T = d.totals, D = d.dicts;
  const pill = { a_planifier: '', inscrit: 'warn', realise: 'ok', annule: 'bad' };
  v.innerHTML = `<h1>Plan de formation ${d.year}</h1>${modeEmploi('formation', [
      '<strong>Les besoins arrivent tout seuls</strong> : formations obligatoires à renouveler (SST, habilitations…), souhaits exprimés en entretien professionnel, salariés sans formation depuis 2 ans.',
      '<strong>Ajoutez une action au plan</strong> : intitulé, organisme, dates, coût, financement (OPCO, plan, CPF) et participants.',
      '<strong>Quand la formation est faite</strong>, cliquez sur « Réalisée » : elle s\'inscrit dans le Suivi RH de chaque participant (avec la date de renouvellement si besoin) et compte pour l\'entretien professionnel.',
      '<strong>Exportez le plan</strong> en Excel pour votre OPCO, votre CSE ou un audit Qualiopi.'])}
    <div class="card row" style="justify-content:space-between"><span class="row"><button type="button" class="ghost small" id="fyp">‹ ${d.year - 1}</button><strong>${d.year}</strong><button type="button" class="ghost small" id="fyn">${d.year + 1} ›</button></span>
      <span class="row"><button type="button" id="fnew">Ajouter une formation</button><a class="btnlike ghost" href="/api/formation/export.csv?year=${d.year}">Exporter (Excel)</a></span></div>
    <div class="grid">
      <div class="card"><div class="muted small">Actions</div><div class="kpi">${T.actions}</div><div class="small muted">${T.realisees} réalisée(s)</div></div>
      <div class="card"><div class="muted small">Salariés formés ou inscrits</div><div class="kpi">${T.stagiaires}<small>/${T.effectif}</small></div></div>
      <div class="card"><div class="muted small">Heures de formation</div><div class="kpi">${num(T.heures)} h</div></div>
      <div class="card"><div class="muted small">Budget</div><div class="kpi">${euros(T.cout_prevu)}</div><div class="small muted">dont réalisé ${euros(T.cout_realise)}</div></div></div>
    ${d.besoins.length ? `<div class="card"><h2>Besoins détectés (${d.besoins.length})</h2><p class="small muted">D'après le Suivi RH et les préparations d'entretien transmises par les salariés.</p>
      ${d.besoins.map((b, i) => `<div class="absent"><span><strong>${esc(b.name)}</strong> — ${esc(b.reason)}</span><button type="button" class="ghost small" data-fneed="${i}">Ajouter au plan</button></div>`).join('')}</div>` : ''}
    <div class="card"><h2>Actions de formation</h2><div class="table-wrap"><table id="ftab"><thead><tr><th>Formation</th><th>Dates</th><th>Participants</th><th class="num">Heures</th><th class="num">Coût</th><th>Financement</th><th>Statut</th><th></th></tr></thead><tbody>
      ${d.actions.map((a) => `<tr data-emp="${a.participants[0]?.employee_id || ''}" data-type="${a.nature}" data-status="${a.status}" data-from="${a.start_date || ''}" data-to="${a.end_date || ''}" data-name="${esc(`${a.title} ${a.organisme || ''} ${a.participants.map((p) => `${p.first_name} ${p.last_name}`).join(' ')}`)}">
        <td><strong>${esc(a.title)}</strong><small class="muted" style="display:block">${esc([a.organisme, D.natures[a.nature], D.modalites[a.modality]].filter(Boolean).join(' · '))}</small></td>
        <td class="small">${a.start_date ? fr(a.start_date) : 'à planifier'}${a.end_date && a.end_date !== a.start_date ? ` → ${fr(a.end_date)}` : ''}</td>
        <td class="small">${a.participants.map((p) => `${pn(p)}${a.status === 'realise' && !p.present ? ' (absent)' : ''}`).join(', ') || '—'}</td>
        <td class="num">${a.hours ? `${num(a.hours)} h` : '—'}</td><td class="num">${a.cost_cents != null ? euros(a.cost_cents) : '—'}</td><td class="small">${esc(D.financements[a.funding] || '')}</td>
        <td><span class="pill ${pill[a.status]}">${esc(D.statuts[a.status])}</span></td>
        <td><div class="acts">${a.status !== 'realise' ? `<button type="button" class="ghost small" data-fed="${a.id}">Modifier</button>${a.status !== 'annule' ? `<button type="button" class="small" data-fdone="${a.id}">Réalisée</button>` : ''}` : ''}</div></td></tr>`).join('') || '<tr><td colspan="8" class="muted">Aucune formation prévue pour cette année.</td></tr>'}</tbody></table></div>
      <p class="small muted">Une formation marquée « réalisée » est inscrite dans le Suivi RH de chaque participant présent (SST : la date de recyclage est recalculée), ce qui alimente aussi Qualiopi.${d.opco_hint ? ` ${esc(d.opco_hint)}` : ''}</p></div>`;
  const reload = () => viewFormation(v);
  $('#fyp').addEventListener('click', () => { FORM_YEAR = d.year - 1; reload(); });
  $('#fyn').addEventListener('click', () => { FORM_YEAR = d.year + 1; reload(); });
  if ($('#ftab')) tableFilters($('#ftab'), { name: 'formation', types: D.natures, typeLabel: 'Toutes les natures', statuses: D.statuts });
  const form = (a = {}) => {
    const sel = (name, dict, val) => `<select name="${name}">${Object.entries(dict).map(([k, l]) => `<option value="${k}" ${val === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const parts = new Set((a.participants || []).map((p) => p.employee_id));
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog wide"><div class="row" style="justify-content:space-between"><h2>${a.id ? 'Modifier la formation' : 'Nouvelle formation'}</h2><button type="button" class="ghost small" id="ffx">Fermer</button></div>
      <form id="fff"><div class="grid"><label>Intitulé<input name="title" required maxlength="150" value="${esc(a.title || '')}"></label><label>Organisme<input name="organisme" maxlength="150" value="${esc(a.organisme || '')}" data-allow-empty="1"></label>
        <label>Catégorie (Suivi RH)${sel('category', D.categories, a.category || 'metier')}</label><label>Nature${sel('nature', D.natures, a.nature || 'developpement')}</label><label>Modalité${sel('modality', D.modalites, a.modality || 'presentiel')}</label>
        <label>Début<input type="date" name="start_date" value="${esc(a.start_date || '')}" data-allow-empty="1"></label><label>Fin<input type="date" name="end_date" value="${esc(a.end_date || '')}" data-allow-empty="1"></label>
        <label>Durée (heures par participant)<input name="hours" inputmode="decimal" value="${a.hours ?? ''}" data-allow-empty="1"></label><label>Coût total (€)<input name="cost" inputmode="decimal" value="${a.cost_cents != null ? (a.cost_cents / 100).toFixed(2).replace('.', ',') : ''}" data-allow-empty="1"></label>
        <label>Financement${sel('funding', D.financements, a.funding || 'plan')}</label><label>Statut${sel('status', Object.fromEntries(Object.entries(D.statuts).filter(([k]) => k !== 'realise')), a.status || 'a_planifier')}</label></div>
        <h3>Participants</h3><input type="search" id="ffq" placeholder="Rechercher…" style="margin-bottom:6px"><div class="mspick" id="ffp">${d.employees.map((e) => `<label class="row small"><input type="checkbox" value="${e.id}" ${parts.has(e.id) ? 'checked' : ''} style="width:auto"> ${pn(e)}</label>`).join('')}</div>
        <label>Notes<textarea name="notes" rows="2" maxlength="1500" data-allow-empty="1">${esc(a.notes || '')}</textarea></label>
        <div class="row"><button type="submit">Enregistrer</button>${a.id ? '<button type="button" class="ghost" id="ffdel">Supprimer</button>' : ''}</div></form></div>`;
    document.body.appendChild(box);
    box.querySelector('#ffx').addEventListener('click', () => box.remove());
    box.querySelector('#ffq').addEventListener('input', (ev) => { const t = ev.target.value.toLowerCase(); box.querySelectorAll('#ffp label').forEach((l) => { l.hidden = t && !l.textContent.toLowerCase().includes(t); }); });
    onSubmit(box.querySelector('#fff'), async (x) => {
      x.participants = [...box.querySelectorAll('#ffp input:checked')].map((c) => Number(c.value)); x.year = d.year;
      if (a.id) await api('PUT', `/api/formation/${a.id}`, x); else await api('POST', '/api/formation', x);
      box.remove(); toast('Formation enregistrée'); reload();
    });
    box.querySelector('#ffdel')?.addEventListener('click', async () => { if (!confirm('Supprimer cette formation du plan ?')) return; await api('DELETE', `/api/formation/${a.id}`); box.remove(); reload(); });
  };
  $('#fnew').addEventListener('click', () => form());
  v.querySelectorAll('[data-fed]').forEach((b) => b.addEventListener('click', () => form(d.actions.find((a) => a.id === Number(b.dataset.fed)))));
  v.querySelectorAll('[data-fneed]').forEach((b) => b.addEventListener('click', () => { const n = d.besoins[Number(b.dataset.fneed)]; form({ title: n.title, category: n.category, nature: n.nature, participants: [{ employee_id: n.employee_id }] }); }));
  v.querySelectorAll('[data-fdone]').forEach((b) => b.addEventListener('click', () => {
    const a = d.actions.find((x) => x.id === Number(b.dataset.fdone));
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Formation réalisée</h2><p class="small"><strong>${esc(a.title)}</strong></p>
      <form id="fdf"><label>Date de fin<input type="date" name="date" max="${today()}" value="${esc(a.end_date && a.end_date <= today() ? a.end_date : today())}" required></label>
        <p class="small">Décochez les absents :</p>${a.participants.map((p) => `<label class="row small"><input type="checkbox" value="${p.employee_id}" checked style="width:auto"> ${pn(p)}</label>`).join('') || '<p class="muted small">Aucun participant : ajoutez-en d\'abord.</p>'}
        <div class="row"><button type="submit">Valider</button><button type="button" class="ghost" id="fdx">Annuler</button></div></form></div>`;
    document.body.appendChild(box);
    box.querySelector('#fdx').addEventListener('click', () => box.remove());
    onSubmit(box.querySelector('#fdf'), async (x) => {
      const absents = [...box.querySelectorAll('input[type=checkbox]:not(:checked)')].map((c) => Number(c.value));
      const r = await api('POST', `/api/formation/${a.id}/realiser`, { date: x.date, absents }); box.remove(); toast(`Formation inscrite dans le Suivi RH de ${r.presents} salarié(s)`); reload();
    });
  }));
}

async function viewEntretiens(v) {
  const [d, pr] = await Promise.all([api('GET', '/api/entretiens'), api('GET', '/api/entretiens/preparations').catch(() => ({ rows: [] }))]);
  const prepOf = (r) => pr.rows.find((p) => p.employee_id === r.employee_id && p.rule_id === r.rule_id && p.seq === r.seq);
  const PST = { envoyee: 'warn', partagee: 'ok', redaction: 'warn', termine: 'ok' };
  const admin = ME.user.role === 'admin';
  const ST = { en_retard: '<span class="pill bad">en retard</span>', bientot: '<span class="pill warn">dans les 30 jours</span>', a_venir: '<span class="pill">à venir</span>', fait: '<span class="pill ok">fait</span>' };
  const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const rows = d.rows.filter((r) => (!ENT_FILTER.q || norm(`${r.name} ${r.site || ''}`).includes(norm(ENT_FILTER.q)))
    && (!ENT_FILTER.rule || r.rule_id === ENT_FILTER.rule)
    && (ENT_FILTER.status === 'tous' || (ENT_FILTER.status === 'a_traiter' ? ['en_retard', 'bientot'].includes(r.status) : r.status === ENT_FILTER.status)));
  const count = (st) => d.rows.filter((r) => r.status === st).length;
  v.innerHTML = `<h1>Entretiens individuels</h1>
    <div class="card" id="entmod"></div>
    <div class="grid">
      <div class="card"><div class="muted small">En retard</div><div class="kpi" style="color:${count('en_retard') ? 'var(--danger)' : 'var(--ok)'}">${count('en_retard')}</div></div>
      <div class="card"><div class="muted small">Dans les 30 jours</div><div class="kpi">${count('bientot')}</div></div>
      <div class="card"><div class="muted small">Réalisés</div><div class="kpi">${count('fait')}</div><div class="small muted">entretiens après l'entrée</div></div>
    </div>
    <div class="card"><div class="row filters">
      <input id="enq" placeholder="Rechercher un salarié ou un site" value="${esc(ENT_FILTER.q)}" style="flex:1;min-width:200px">
      <select id="enst" style="width:auto">${[['a_traiter', 'À traiter (en retard et 30 jours)'], ['en_retard', 'En retard'], ['bientot', 'Dans les 30 jours'], ['a_venir', 'À venir'], ['fait', 'Faits'], ['tous', 'Tous']].map(([k, l]) => `<option value="${k}" ${ENT_FILTER.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="enru" style="width:auto"><option value="">Tous les entretiens</option>${d.rules.map((r) => `<option value="${esc(r.id)}" ${ENT_FILTER.rule === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select></div>
      <div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Entretien</th><th>Prévu le</th><th>Statut</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td><strong>${esc(r.name)}</strong><small class="muted" style="display:block">${esc(d.contracts[r.contract] || r.contract)}${r.site ? ` · ${esc(r.site)}` : ''}</small></td>
        <td>${esc(r.label)}${r.last_done ? `<small class="muted" style="display:block">dernier le ${fr(r.last_done)}</small>` : ''}</td><td>${fr(r.planned)}</td><td>${ST[r.status]}${r.done_date ? ` <small class="muted">le ${fr(r.done_date)}</small>` : ''}</td>
        <td>${(() => { const p = prepOf(r); if (r.status === 'fait' && !p) return '';
          return `<div class="acts">${p ? `<span class="pill ${PST[p.status]}">${esc(p.status_label)}</span><button type="button" class="small ${p.status === 'termine' ? 'ghost' : ''}" data-encr="${p.id}">${p.status === 'termine' ? 'Voir le compte rendu' : 'Rédiger le compte rendu'}</button>`
            : `<button type="button" class="small" data-enprep="${r.employee_id}|${esc(r.rule_id)}|${r.seq}|${r.planned}">Envoyer la préparation</button>`}
            ${r.status !== 'fait' && (!p || p.status !== 'termine') ? `<button type="button" class="ghost small" data-endone="${r.employee_id}|${esc(r.rule_id)}|${r.seq}">Marquer comme fait</button>` : ''}</div>`; })()}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Aucun entretien pour ce filtre.</td></tr>'}</tbody></table></div>
      <p class="small muted"><strong>Envoyer la préparation</strong> : le salarié reçoit quelques questions dans son espace (Mes entretiens) et vous les transmet quand il le souhaite. <strong>Rédiger le compte rendu</strong> : ZotRH pré-remplit le compte rendu avec ses réponses et son dossier (formations, entretiens passés, évolutions) ; vous relisez, vous complétez, puis il part à la signature dans son coffre-fort et l'entretien est marqué comme fait.</p></div>
    ${admin ? `<div class="card"><details id="enrules"><summary><strong>Paramétrer les entretiens</strong> <small class="muted">rythmes et entretiens propres à l'entreprise</small></summary><div id="enrbox"></div></details></div>` : ''}`;
  let t; $('#enq').addEventListener('input', (ev) => { clearTimeout(t); t = setTimeout(() => { ENT_FILTER.q = ev.target.value; viewEntretiens(v).then(() => { const x = $('#enq'); x.focus(); x.setSelectionRange(x.value.length, x.value.length); }); }, 250); });
  $('#enst').addEventListener('change', (ev) => { ENT_FILTER.status = ev.target.value; viewEntretiens(v); });
  $('#enru').addEventListener('change', (ev) => { ENT_FILTER.rule = ev.target.value; viewEntretiens(v); });
  v.querySelectorAll('[data-enprep]').forEach((b) => b.addEventListener('click', async () => {
    const [employee_id, rule_id, seq, planned] = b.dataset.enprep.split('|');
    const message = prompt('Message pour le salarié (facultatif) :', 'Pour préparer notre entretien, pouvez-vous répondre à ces quelques questions ? Merci !');
    if (message === null) return;
    try { const r = await api('POST', '/api/entretiens/preparations', { employee_id: Number(employee_id), rule_id, seq: Number(seq), planned, message }); toast(`Préparation envoyée (${pr.kinds?.[r.kind] || 'questionnaire'})`); viewEntretiens(v); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-encr]').forEach((b) => b.addEventListener('click', () => crEditor(Number(b.dataset.encr), () => viewEntretiens(v))));
  interviewTemplates($('#entmod'), d.rules, true);
  v.querySelectorAll('[data-endone]').forEach((b) => b.addEventListener('click', async () => {
    const [employee_id, rule_id, seq] = b.dataset.endone.split('|');
    const date = prompt("Date de l'entretien (JJ/MM/AAAA) :", fr(today())); if (!date) return;
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date.trim()); if (!m) { toast('Date au format JJ/MM/AAAA'); return; }
    const note = prompt('Remarque (facultatif) :', '') || '';
    try { await api('POST', '/api/entretiens/fait', { employee_id: Number(employee_id), rule_id, seq: Number(seq), date: `${m[3]}-${m[2]}-${m[1]}`, note }); toast('Entretien enregistré'); viewEntretiens(v); } catch (e) { toast(e.message); }
  }));
  if (admin) $('#enrules').addEventListener('toggle', () => { if ($('#enrules').open) entretiensRules($('#enrbox'), () => viewEntretiens(v)); }, { once: true });
}

async function entretiensRules(box, reload) {
  const d = await api('GET', '/api/entretiens/regles');
  let custom = d.rules.filter((r) => !r.legal);
  const legal = d.rules.filter((r) => r.legal);
  const offs = (r) => (r.offsets || []).map((o) => `${o.n} ${o.unit === 'semaine' ? 'semaines' : o.unit === 'jour' ? 'jours' : 'mois'}`).join(', ');
  const render = () => {
    box.innerHTML = `<h3>Entretiens obligatoires</h3>${legal.map((r) => `<div class="row small" style="gap:8px;margin:6px 0"><strong style="min-width:220px">${esc(r.name)}</strong>tous les <input type="number" min="1" max="${r.max_months}" data-legal="${r.id}" value="${r.every_months}" style="width:80px"> mois <span class="muted">(${esc(r.help)})</span></div>`).join('')}
      <h3>Entretiens de l'entreprise</h3>
      ${custom.map((r, i) => `<div class="enrule"><div class="grid">
        <label>Nom<input data-cn="${i}" value="${esc(r.name)}"></label>
        <label>Quand<select data-cm="${i}"><option value="entree" ${r.mode === 'entree' ? 'selected' : ''}>Après l'entrée (délais)</option><option value="recurrent" ${r.mode === 'recurrent' ? 'selected' : ''}>Régulier (tous les … mois)</option></select></label>
        <label ${r.mode === 'recurrent' ? 'hidden' : ''}>Délais après l'entrée<input data-co="${i}" value="${esc(offs(r))}" placeholder="ex. 5 semaines, 10 semaines ou 1, 2, 3 mois"></label>
        <label ${r.mode === 'recurrent' ? '' : 'hidden'}>Tous les (mois)<input type="number" min="1" max="120" data-ce="${i}" value="${r.every_months || ''}"></label>
        <label ${r.mode === 'recurrent' ? 'hidden' : ''}>Pour les salariés entrés depuis le<input type="date" data-cf="${i}" value="${r.from_date || ''}"></label></div>
        <div class="row small">Contrats : ${Object.entries(d.contracts).map(([k, l]) => `<label class="row small" style="margin:0 8px 0 0"><input type="checkbox" data-cc="${i}" value="${k}" ${r.contracts.includes(k) ? 'checked' : ''} style="width:auto"> ${esc(l)}</label>`).join('')}
        <button type="button" class="ghost small" data-cdel="${i}" style="margin-left:auto">Retirer</button></div></div>`).join('') || '<p class="muted small">Aucun entretien propre à l\'entreprise.</p>'}
      <div class="row"><button type="button" class="ghost" id="enadd">Ajouter un entretien</button><button type="button" class="ghost" id="enex">Exemple : suivi des nouveaux contrats et des apprentis</button></div>
      <button type="button" id="ensave" style="margin-top:10px">Enregistrer</button>`;
    const read = () => { custom = custom.map((r, i) => ({ ...r, name: box.querySelector(`[data-cn="${i}"]`).value, mode: box.querySelector(`[data-cm="${i}"]`).value, offsets: undefined, offsets_text: box.querySelector(`[data-co="${i}"]`).value, every_months: box.querySelector(`[data-ce="${i}"]`).value, from_date: box.querySelector(`[data-cf="${i}"]`).value || undefined, contracts: [...box.querySelectorAll(`[data-cc="${i}"]:checked`)].map((c) => c.value) })); };
    box.querySelectorAll('[data-cm]').forEach((s) => s.addEventListener('change', () => { read(); custom[Number(s.dataset.cm)].mode = s.value; render(); }));
    box.querySelectorAll('[data-cdel]').forEach((b) => b.addEventListener('click', () => { read(); custom.splice(Number(b.dataset.cdel), 1); render(); }));
    box.querySelector('#enadd').addEventListener('click', () => { read(); custom.push({ name: '', mode: 'entree', offsets: [], contracts: ['CDI', 'CDD'] }); render(); });
    box.querySelector('#enex').addEventListener('click', () => { read(); custom.push({ name: 'Entretien de suivi du nouveau contrat', mode: 'entree', offsets: [{ n: 1, unit: 'mois' }, { n: 2, unit: 'mois' }, { n: 3, unit: 'mois' }], contracts: ['CDI', 'CDD'] }, { name: "Entretien de suivi de l'apprenti", mode: 'entree', offsets: [{ n: 5, unit: 'semaine' }, { n: 10, unit: 'semaine' }], contracts: ['APPRENTISSAGE', 'PRO'] }); render(); });
    box.querySelector('#ensave').addEventListener('click', async () => {
      read();
      const legalCfg = Object.fromEntries(legal.map((r) => [r.id, { every_months: box.querySelector(`[data-legal="${r.id}"]`).value }]));
      try { await api('PUT', '/api/entretiens/regles', { legal: legalCfg, custom }); toast('Entretiens enregistrés'); reload(); } catch (e) { toast(e.message); }
    });
  };
  render();
}

// ---------------- Import en masse de dossiers ----------------
/** Panneau d'import : dossiers ou fichiers (PDF, Word, Excel, photos), rangés dans le coffre-fort de chaque salarié. */
async function bulkImportPanel(box, onDone) {
  const emps = (await api('GET', '/api/employees')).filter((e) => e.active || e.exit_date);
  const opts = emps.map((e) => `<option value="${e.id}">${pn(e)}</option>`).join('');
  const entFolders = await api('GET', '/api/docs-entreprise').then((x) => x.folders || []).catch(() => []);
  box.innerHTML = `<div class="dropzone" id="bdz"><strong>Glissez ici les dossiers de vos salariés</strong> <small class="muted">ou utilisez les boutons</small>
      <p class="small muted">Un dossier par salarié (nommé « NOM Prénom » ou avec le matricule), avec ses sous-dossiers : contrats, visites médicales, diplômes, entretiens, mutuelle, anciens bulletins… PDF, Word, Excel et photos.
        Les documents de l'entreprise (livret d'accueil, chartes, règlement intérieur, DUERP, plan de formation, organigramme, DSN, URSSAF…) sont reconnus et rangés dans « Documents de l'entreprise ». Un dossier nommé « Direction » ou « Confidentiel » reste réservé aux administrateurs.</p>
      <div class="row" style="justify-content:center"><label class="ghost-file"><input type="file" id="bdir" webkitdirectory directory multiple hidden><span class="btnlike">Choisir des dossiers</span></label>
      <label class="ghost-file"><input type="file" id="bfiles" multiple hidden><span class="btnlike ghost">Choisir des fichiers (ou un ZIP)</span></label></div></div>
    <div id="bprog"></div><div id="bres"></div>
    <div class="row small" style="margin:8px 0"><button type="button" class="ghost small" id="brenpaie">Renommer les bulletins déjà importés (« Paie mois année »)</button><span class="muted">Les bulletins sont renommés automatiquement à l'import, d'après le mois lu dans le nom du fichier ou dans le bulletin.</span></div>
    <details class="small danger-zone" id="breset"><summary><strong>Recommencer l'import</strong> <small class="muted">retirer les documents déjà importés</small></summary><div id="brbox"><p class="muted">Chargement…</p></div></details>
    <details class="small" id="bjour"><summary><strong>Journal des imports</strong> <small class="muted">ce qui a été rangé, ignoré ou refusé, fichier par fichier</small></summary><div id="bjbox"><p class="muted">Chargement…</p></div></details>
    <p class="small muted">ZotRH reconnaît le salarié par le nom du dossier (sinon du fichier), devine le type de document, conserve vos sous-dossiers dans son coffre-fort et complète sa fiche quand c'est possible : visite médicale, mutuelle, droit à l'image, classification, formation SST, entretiens. Les fichiers déjà présents ne sont pas importés deux fois. Pas de notification aux salariés pendant une reprise.</p>`;
  const results = [];
  let empList = emps;
  const render = () => {
    const ent = results.filter((r) => r.stored && r.company);
    const ok = results.filter((r) => r.stored && !r.company), dup = results.filter((r) => r.duplicate), ko0 = results.filter((r) => !r.stored && !r.duplicate);
    // Fichiers d'une même personne sans fiche (stagiaire, ancien salarié…) : regroupés par dossier
    const groups = new Map();
    for (const r of ko0.filter((x) => x.person)) {
      const k = `${(r.path || '').split('/').slice(0, r.person_depth + 1).join('/')}`;
      if (!groups.has(k)) groups.set(k, { key: k, name: r.person, first: r.person_first, last: r.person_last, depth: r.person_depth, files: [] });
      groups.get(k).files.push(r);
    }
    const ko = ko0.filter((r) => !r.person);
    const gl = [...groups.values()];
    box.querySelector('#bres').innerHTML = !results.length ? '' : `<div class="row" style="gap:8px;margin:10px 0"><span class="pill ok">${ok.length} rangé(s)</span>${ent.length ? `<span class="pill ok">${ent.length} document(s) de l'entreprise</span>` : ''}<span class="pill">${dup.length} déjà présent(s)</span><span class="pill ${ko.length ? 'bad' : ''}">${ko.length} à traiter</span></div>
      ${gl.length ? `<h3>Personnes sans fiche (${gl.length})</h3><p class="small muted">Stagiaires, anciens salariés… : ZotRH a reconnu un dossier au nom d'une personne qui n'a pas encore de fiche. Créez-la (elle n'entre pas dans l'effectif si elle est partie, et les stagiaires n'y comptent jamais), ou rattachez à une fiche existante : tous ses fichiers sont rangés d'un coup, avec leurs sous-dossiers.</p>
        ${gl.map((g, gi) => `<div class="card imp-person"><div class="row" style="justify-content:space-between"><div><strong>${esc(g.name)}</strong> <span class="pill">${g.files.length} fichier(s)</span><small class="muted" style="display:block">${esc(g.key)}</small></div></div>
          <form class="grid ipf" data-g="${gi}"><label>Prénom<input name="first_name" value="${esc(g.first || '')}" required></label><label>Nom<input name="last_name" value="${esc(g.last || '')}" required></label>
            <label>C'est<select name="statut"><option value="stagiaire_fini" ${/stag/i.test(g.key) ? 'selected' : ''}>Un(e) stagiaire (stage terminé)</option><option value="stagiaire">Un(e) stagiaire (stage en cours)</option><option value="ancien" ${/stag/i.test(g.key) ? '' : 'selected'}>Un(e) ancien(ne) salarié(e)</option><option value="actuel">Un(e) salarié(e) en poste</option></select></label>
            <label>Début (facultatif si parti)<input type="date" name="start_date" data-allow-empty="1"></label><label>Fin / départ (facultatif)<input type="date" name="end_date" data-allow-empty="1"></label>
            <div><button type="submit" class="small">Créer la fiche et ranger</button></div></form>
          <div class="row small" style="margin-top:6px">ou rattacher à <select data-gemp="${gi}" style="width:auto"><option value="">— fiche existante —</option>${empList.map((e) => `<option value="${e.id}">${pn(e)}${e.active ? '' : ' (sorti)'}</option>`).join('')}</select><button type="button" class="ghost small" data-ggo="${gi}">Ranger ses ${g.files.length} fichiers</button></div>
          ${g.files.some((r) => !r.file) ? '<p class="small muted">Fichiers lus dans un ZIP : après avoir créé la fiche, importez de nouveau le ZIP, ils seront reconnus automatiquement.</p>' : ''}</div>`).join('')}` : ''}
      ${ko.length ? `<h3>À rattacher</h3>${ko.map((r) => `<div class="absent"><span>${esc(r.path || r.filename)}<small class="muted" style="display:block">${esc(r.reason || '')}</small></span>
        ${r.zipped && !r.file ? '<small class="muted">dans un ZIP : renommez le dossier comme la fiche du salarié, ou importez le fichier seul</small>' : ''}${r.file && !/Format/.test(r.reason || '') ? `<span class="row"><select data-bemp="${r.i}" style="width:auto"><option value="">— Salarié ou dossier de l'entreprise —</option><optgroup label="Salariés">${opts}</optgroup>${entFolders.length ? `<optgroup label="Documents de l'entreprise">${entFolders.map((f) => `<option value="ent:${esc(f.path)}">${esc(f.path.replace(/\//g, ' › '))} (${f.visibility === 'all' ? 'tous les salariés' : f.visibility === 'staff' ? 'responsables' : 'administrateurs'})</option>`).join('')}</optgroup>` : ''}</select><button type="button" class="small" data-bgo="${r.i}">Ranger</button></span>` : ''}</div>`).join('')}` : ''}
      ${ent.length ? `<h3>Documents de l'entreprise (${ent.length})</h3><p class="small muted">Reconnus comme documents de l'entreprise (pas d'un salarié) et rangés dans <a href="#/documents-entreprise">Documents de l'entreprise</a>. Vous pouvez y changer qui peut les voir, dossier par dossier.</p>
        <div class="table-wrap"><table><thead><tr><th>Fichier</th><th>Dossier</th><th>Visible par</th></tr></thead><tbody>${ent.map((r) => `<tr><td>${esc(r.filename)}</td><td>${esc(String(r.folder || '').replace(/\//g, ' › '))}</td><td>${r.visibility === 'all' ? '<span class="pill ok">tous les salariés</span>' : r.visibility === 'staff' ? '<span class="pill">responsables et administrateurs</span>' : '<span class="pill warn">administrateurs uniquement</span>'}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <details ${ok.length < 40 ? 'open' : ''}><summary><strong>Rangés</strong></summary><div class="table-wrap"><table><thead><tr><th>Fichier</th><th>Salarié</th><th>Type</th><th>Dossier</th><th>Fiche complétée</th></tr></thead><tbody>
      ${ok.map((r) => `<tr><td>${esc(r.filename)}</td><td>${esc(r.employee)}<small class="muted" style="display:block">${esc(r.method || '')}</small></td><td>${esc(KINDS[r.kind] || r.kind)}</td><td>${esc(r.folder || '—')}</td><td>${(r.filled || []).map((f) => `<small style="display:block">${esc(f)}</small>`).join('') || '—'}</td></tr>`).join('')}</tbody></table></div></details>`;
    box.querySelectorAll('[data-bgo]').forEach((b) => b.addEventListener('click', async () => {
      const r = results[Number(b.dataset.bgo)], emp = box.querySelector(`[data-bemp="${b.dataset.bgo}"]`).value;
      if (!emp) { toast('Choisissez le salarié ou le dossier'); return; }
      Object.assign(r, emp.startsWith('ent:') ? await send(r.file, r.path, null, undefined, emp.slice(4)) : await send(r.file, r.path, emp)); render();
    }));
    const rangeGroup = async (g, empId) => {
      const files = g.files.filter((r) => r.file);
      let n = 0;
      for (const r of files) { Object.assign(r, await send(r.file, r.path, empId, g.depth)); if (r.stored || r.duplicate) delete r.person; n++; box.querySelector('#bprog').innerHTML = `<p class="small">Rangement : ${n} / ${files.length}</p>`; }
      box.querySelector('#bprog').innerHTML = '';
      render();
    };
    box.querySelectorAll('.ipf').forEach((f) => onSubmit(f, async (d) => {
      const g = gl[Number(f.dataset.g)];
      const e = await api('POST', '/api/import/fiche', d);
      empList = [...empList, e]; toast(`Fiche de ${e.first_name} ${e.last_name} créée`);
      await rangeGroup(g, e.id);
    }));
    box.querySelectorAll('[data-ggo]').forEach((b) => b.addEventListener('click', async () => {
      const g = gl[Number(b.dataset.ggo)], emp = box.querySelector(`[data-gemp="${b.dataset.ggo}"]`).value;
      if (!emp) { toast('Choisissez la fiche'); return; }
      await rangeGroup(g, emp);
    }));
  };
  const batch = `${new Date().toISOString().slice(0, 16).replace('T', ' ')} ${Math.random().toString(36).slice(2, 6)}`;
  const send = async (f, path, empId, depth, companyFolder) => {
    const qs = new URLSearchParams({ filename: f.name, path: path || '', batch }); if (empId) qs.set('employee_id', empId); if (depth !== undefined) qs.set('depth', depth); if (companyFolder) qs.set('company_folder', companyFolder);
    try {
      // Coupure réseau ou serveur occupé : jusqu'à 3 nouvelles tentatives avant de signaler le fichier
      for (let attempt = 0; ; attempt++) {
        let res = null;
        try { res = await fetch(`/api/import/fichier?${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f }); } catch (err) { if (attempt >= 3) throw new Error(`Envoi interrompu (connexion) : ${err.message}`); }
        if (res && res.status < 500 && res.status !== 429 && res.status !== 408) {
          const j = await res.json().catch(() => ({ error: `Réponse illisible du serveur (${res.status})` })); if (!res.ok) throw new Error(j.error);
          return j;
        }
        if (attempt >= 3) throw new Error(res ? `Serveur indisponible (${res.status}) : réessayez ce fichier` : 'Envoi interrompu');
        await new Promise((ok) => setTimeout(ok, 1500 * (attempt + 1)));
      }
    } catch (e) { return { stored: false, filename: f.name, path, reason: e.message }; }
  };
  const run = async (files) => {
    // Fichiers écartés : signalés (jamais ignorés en silence)
    for (const f of files.filter((x) => /^\./.test(x.name) || x.size === 0 || x.size > (/\.zip$/i.test(x.name) ? 60 : 20) * 1024 * 1024)) {
      results.push({ stored: false, filename: f.name, path: f.webkitRelativePath || f.relPath || f.name, reason: f.size === 0 ? 'Fichier vide' : /^\./.test(f.name) ? 'Fichier caché du système (ignoré)' : `Fichier trop volumineux (${Math.round(f.size / 1048576)} Mo ; maximum 20 Mo, 60 Mo pour un ZIP) : compressez-le ou scindez-le`, i: results.length });
    }
    files = files.filter((f) => !/^\./.test(f.name) && f.size > 0 && f.size <= (/\.zip$/i.test(f.name) ? 60 : 20) * 1024 * 1024);
    if (!files.length) { render(); return; }
    if (!KINDS || !Object.keys(KINDS).length) KINDS = await api('GET', '/api/document-kinds').catch(() => ({}));
    const prog = box.querySelector('#bprog');
    let n = 0;
    const queue = [...files];
    const worker = async () => {
      while (queue.length) {
        const f = queue.shift(), path = f.webkitRelativePath || f.relPath || f.name;
        const r = await send(f, path);
        if (r.zip) for (const x of r.results) results.push({ ...x, file: null, zipped: true, i: results.length });
        else results.push({ ...r, file: r.stored || r.duplicate ? null : f, path, i: results.length });
        n++; prog.innerHTML = `<div class="progress"><div style="width:${Math.round(n / files.length * 100)}%"></div></div><small class="muted">${n} / ${files.length} fichier(s)</small>`;
        if (n % 10 === 0 || !queue.length) render();
      }
    };
    await Promise.all([worker(), worker()]);
    render(); toast(`Import terminé : ${results.filter((r) => r.stored).length} document(s) rangé(s)`);
    journal();
    // Contrôle après import : tout est relu et ce qui est sûr est corrigé tout de suite
    const ck = document.createElement('div'); ck.className = 'alert info'; ck.textContent = 'Contrôle du classement en cours (bulletins relus un par un)…';
    box.querySelector('#bres')?.prepend(ck);
    try {
      const r = await api('POST', '/api/documents/verification'), f = r.fixed, L = r.left;
      const fixedTxt = [f.moved_from_hidden && `${f.moved_from_hidden} replacé(s) sur la bonne fiche`, f.bulletins && `${f.bulletins} bulletin(s) remis chez le bon salarié ou au bon mois`, f.refiled && `${f.refiled} reclassé(s) dans leur dossier`, f.dpae && `${f.dpae} DPAE reclassée(s)`, f.renamed && `${f.renamed} renommé(s)`].filter(Boolean).join(', ');
      const left = L.never.length + L.lost.length + L.homonyms.length + L.duplicates.length + L.hidden.length;
      ck.className = `alert ${left ? 'warn' : 'info'}`;
      ck.innerHTML = `<strong>Contrôle après import :</strong> ${fixedTxt ? `corrigé automatiquement : ${fixedTxt}.` : 'tout est rangé chez le bon salarié et au bon mois.'}${left ? ` ${left} point(s) à vérifier : voir l'encadré « Vérification complète des documents » en haut du <a href="#/coffre">Coffre-fort</a>.` : ''}`;
    } catch (e) { ck.remove(); }
    if (onDone) onDone();
  };
  const RES = { range: 'Rangé', doublon: 'Déjà présent (identique)', a_rattacher: 'Salarié non reconnu', refuse: 'Format refusé', erreur: 'Erreur' };
  const journal = async () => {
    const j = await api('GET', '/api/import/journal').catch(() => ({ batches: [], rows: [] }));
    const jb = box.querySelector('#bjbox'); if (!jb) return;
    jb.innerHTML = !j.rows.length ? '<p class="muted">Aucun import enregistré pour le moment (le journal démarre avec cette version).</p>' : `
      <div class="table-wrap"><table><thead><tr><th>Import du</th><th class="num">Fichiers</th><th class="num">Rangés</th><th class="num">Déjà présents</th><th class="num">À rattacher</th><th class="num">Refusés</th></tr></thead><tbody>
        ${j.batches.map((b) => `<tr><td>${dateTime(b.at + 'Z')}</td><td class="num">${b.n}</td><td class="num">${b.ranges}</td><td class="num">${b.doublons}</td><td class="num">${b.a_rattacher}</td><td class="num">${b.refuses}</td></tr>`).join('')}</tbody></table></div>
      <div class="table-wrap"><table id="bjtab"><thead><tr><th>Fichier</th><th>Salarié</th><th>Résultat</th><th>Le</th></tr></thead><tbody>
        ${j.rows.map((r) => `<tr data-emp="${r.employee_id || ''}" data-status="${r.result}" data-from="${r.created_at.slice(0, 10)}" data-name="${esc(`${r.path || r.filename} ${r.first_name || ''} ${r.last_name || ''} ${r.now_first || ''} ${r.now_last || ''} ${r.doc_title || ''}`)}">
          <td>${esc(r.path || r.filename)}</td><td>${r.employee_id ? `${pn(r)}` : '—'}${r.result === 'range' ? (r.doc_id
            ? `<small class="muted" style="display:block;white-space:normal">Aujourd'hui : ${esc(docName({ kind: 'bulletin', period: r.doc_period, title: r.doc_title }))} chez ${esc(pn({ first_name: r.now_first, last_name: r.now_last }))}${r.now_hidden || !r.now_active ? ' <span class="pill warn">fiche masquée ou sortie</span>' : ''} · <a href="#" data-jview="${r.doc_id}" data-t="${esc(r.doc_title || '')}">Voir</a></small>`
            : '<small class="pill warn" style="display:inline-block;margin-top:4px">retiré du coffre-fort depuis</small>') : ''}</td><td><span class="pill ${r.result === 'range' ? 'ok' : r.result === 'doublon' ? '' : 'warn'}">${esc(RES[r.result] || r.result)}</span>${r.reason && r.result !== 'range' ? `<small class="muted" style="display:block;white-space:normal">${esc(r.reason)}</small>` : ''}</td><td>${dateTime(r.created_at + 'Z')}</td></tr>`).join('')}</tbody></table></div>
      <p class="muted">Astuce : tapez le nom d'un salarié dans la recherche pour voir tous les fichiers qui le concernent, y compris ceux qui n'ont pas été rangés (nom de dossier différent de la fiche, format refusé, fichier trop lourd, doublon).</p>`;
    if ($('#bjtab')) tableFilters($('#bjtab'), { name: 'import-journal', statuses: RES });
    box.querySelectorAll('[data-jview]').forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); previewDoc(`/api/documents/${a.dataset.jview}/file`, a.dataset.t); }));
  };
  box.querySelector('#bjour').addEventListener('toggle', (ev) => { if (ev.target.open) journal(); });
  // Remise à zéro : retire les documents importés (ou tous) pour recommencer proprement
  const reset = async () => {
    const rb = box.querySelector('#brbox'); if (!rb) return;
    const c = await api('GET', '/api/import/documents').catch(() => null);
    if (!c) { rb.innerHTML = '<p class="muted">Indisponible.</p>'; return; }
    rb.innerHTML = `<p>Le coffre-fort de <strong>${esc(c.company || '')}</strong> contient <strong>${c.all}</strong> document(s), dont <strong>${c.imported}</strong> repris par import${c.signed ? ` et <strong>${c.signed}</strong> signé(s) électroniquement (preuves conservées dans tous les cas)` : ''}.</p>
      ${c.others?.length ? `<div class="alert info">Vos autres structures ont aussi des documents : ${c.others.map((o) => `${esc(o.name)} (${o.n})`).join(', ')}. La suppression ne concerne que la structure affichée : changez de structure en haut du menu pour les traiter.</div>` : ''}
      <label class="row" style="gap:6px"><input type="radio" name="brscope" value="importes" checked style="width:auto"> Les documents importés seulement (${c.imported})</label>
      <label class="row" style="gap:6px"><input type="radio" name="brscope" value="tous" style="width:auto"> Tous les documents du coffre-fort (${c.all - c.signed}), y compris ceux importés avant le journal des imports</label>
      <p class="muted">Les fiches salariés, le Suivi RH saisi à la main et les paramètres ne sont pas touchés. Le journal des imports est remis à zéro. Cette suppression est définitive.</p>
      <div class="row"><input id="brconf" placeholder="Tapez SUPPRIMER" style="max-width:220px" autocomplete="off"><button type="button" class="danger" id="brgo" disabled>Supprimer les documents</button></div>`;
    const conf = rb.querySelector('#brconf'), go = rb.querySelector('#brgo');
    conf.addEventListener('input', () => { go.disabled = conf.value.trim().toUpperCase() !== 'SUPPRIMER'; });
    go.addEventListener('click', async () => {
      const scope = rb.querySelector('[name="brscope"]:checked').value;
      go.disabled = true;
      try {
        const r = await api('POST', '/api/import/documents/supprimer', { scope, confirm: conf.value });
        toast(`${r.deleted} document(s) supprimé(s).${r.remaining ? ` Il reste ${r.remaining} document(s)${r.kept_signed ? `, dont ${r.kept_signed} signé(s) (preuves)` : ''}${scope === 'importes' ? ' : choisissez « Tous les documents » pour les retirer aussi' : ''}.` : ' Le coffre-fort est vide : vous pouvez relancer l\'import.'}`);
        results.length = 0; render(); reset(); journal();
      } catch (e) { toast(e.message); go.disabled = false; }
    });
  };
  box.querySelector('#brenpaie').addEventListener('click', async (ev) => {
    ev.target.disabled = true; ev.target.textContent = 'Lecture des bulletins…';
    try { const r = await api('POST', '/api/import/bulletins/renommer'); toast(`${r.renamed} bulletin(s) renommé(s)${r.missing.length ? ` ; ${r.missing.length} sans mois lisible (à renommer à la main dans le coffre-fort)` : ''}`); } catch (e) { toast(e.message); }
    ev.target.disabled = false; ev.target.textContent = 'Renommer les bulletins déjà importés (« Paie mois année »)';
  });
  box.querySelector('#breset').addEventListener('toggle', (ev) => { if (ev.target.open) reset(); });
  box.querySelector('#bdir').addEventListener('change', (ev) => run([...ev.target.files]));
  box.querySelector('#bfiles').addEventListener('change', (ev) => run([...ev.target.files]));
  // Glisser-déposer de dossiers : parcours des sous-dossiers. Toute la page accepte le dépôt tant que ce panneau
  // est affiché (sinon le navigateur ouvrirait le fichier à la place de ZotRH). Safari exige dragenter + dragover.
  const dz = box.querySelector('#bdz');
  const walk = (entry, prefix, out) => new Promise((resolve) => {
    if (entry.isFile) entry.file((f) => { f.relPath = `${prefix}${f.name}`; out.push(f); resolve(); }, () => resolve());
    else if (entry.isDirectory) {
      const reader = entry.createReader(), all = [];
      const read = () => reader.readEntries(async (ents) => { if (!ents.length) { for (const e of all) await walk(e, `${prefix}${entry.name}/`, out); resolve(); } else { all.push(...ents); read(); } }, () => resolve());
      read();
    } else resolve();
  });
  const accept = (ev) => {
    if (!dz.isConnected) { off(); return; }
    if (![...(ev.dataTransfer?.types || [])].includes('Files')) return;
    ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; dz.classList.add('over');
  };
  const leave = (ev) => { if (!ev.relatedTarget) dz.classList.remove('over'); };
  const drop = async (ev) => {
    if (!dz.isConnected) { off(); return; }
    if (![...(ev.dataTransfer?.types || [])].includes('Files')) return;
    ev.preventDefault(); dz.classList.remove('over');
    // Les éléments déposés ne sont lisibles que pendant l'événement : on les récupère tout de suite
    const entries = [...(ev.dataTransfer.items || [])].map((it) => (it.kind === 'file' && it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)).filter(Boolean);
    const plain = [...(ev.dataTransfer.files || [])];
    box.querySelector('#bprog').innerHTML = '<p class="small">Lecture des dossiers déposés…</p>';
    const out = [];
    for (const it of entries) await walk(it, '', out);
    const files = out.length ? out : plain.filter((f) => f.size > 0 || f.type);
    if (!files.length) { box.querySelector('#bprog').innerHTML = '<div class="alert medium">Aucun fichier lu dans ce dépôt. Utilisez plutôt le bouton « Choisir des dossiers », ou compressez le dossier en ZIP (clic droit sur le dossier › Compresser) et choisissez le ZIP.</div>'; return; }
    box.querySelector('#bprog').innerHTML = '';
    run(files);
  };
  const off = () => { for (const [t, f] of [['dragenter', accept], ['dragover', accept], ['dragleave', leave], ['drop', drop]]) document.removeEventListener(t, f); };
  for (const [t, f] of [['dragenter', accept], ['dragover', accept], ['dragleave', leave], ['drop', drop]]) document.addEventListener(t, f);
}

// ---------------- Tableau de bord RH ----------------
/** Écran à ouvrir pour traiter une alerte du tableau de bord. */
function alertHref(a) {
  const t = `${a.title} ${a.detail || ''}`;
  const rules = [[/^Obligation|SST|sauveteur|Effectif officiel/i, '#/obligations'], [/mutuelle/i, '#/mutuelle-rh'], [/note\(s\) de frais/i, '#/frais'], [/arr[eê]t/i, '#/arrets'],
    [/annonce/i, '#/annonces'], [/signature|accus[ée] de r[ée]ception|bulletin [ée]lectronique/i, '#/coffre'], [/demande\(s\) de cong/i, '#/conges'], [/pointage|badgeage|retard|d[ée]passement/i, '#/temps-salaries'],
    [/heures sup|contingent|seuil annuel|converties en repos/i, '#/temps-salaries'], [/mat[ée]riel/i, '#/materiel'], [/site/i, '#/parametres'], [/IBAN/i, '#/salaries'],
    [/visite m[ée]dicale|CDD|fin de contrat|p[ée]riode d.essai|entretien/i, '#/suivi'], [/cyclon/i, '#/planning']];
  const h = (rules.find(([re]) => re.test(t)) || [])[1];
  return h && ROUTES[h] && ROUTES[h].roles.includes(ME.user.role) && (!ROUTES[h].show || ROUTES[h].show()) ? h : '';
}

async function viewDashboard(v) {
  const alerts = await api('GET', '/api/alerts');
  const count = (l) => alerts.filter((a) => a.level === l).length;
  if (ME.user.role === 'admin') api('GET', '/api/onboarding').then((o) => {
    const todo = o.steps.filter((x) => !x.done).length;
    let hidden = false; try { hidden = localStorage.getItem('zotrh-onboarding-hidden') === '1'; } catch { /* stockage indisponible */ }
    if (!todo || hidden || !$('#onb')) return;
    $('#onb').innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h2>Premiers pas : ${o.steps.length - todo}/${o.steps.length}</h2><button type="button" class="ghost small" id="onbhide">Masquer</button></div>
      <ol class="onb">${o.steps.map((x) => `<li class="${x.done ? 'done' : ''}"><a href="${x.href}">${x.done ? '✓ ' : ''}${esc(x.label)}</a></li>`).join('')}</ol></div>`;
    $('#onbhide').addEventListener('click', () => { try { localStorage.setItem('zotrh-onboarding-hidden', '1'); } catch { /* */ } $('#onb').innerHTML = ''; });
  }).catch(() => {});
  const first = ME.employee?.first_name || '';
  const lv = { high: 'Urgent', medium: 'À traiter', low: 'À surveiller' };
  const qa = [['#/salaries', 'Ajouter un salarié', ICON_PATHS['#/salaries']], ['#/coffre', 'Déposer des documents', ICON_PATHS['#/coffre']], ['#/variables', 'Préparer la paie', ICON_PATHS['#/variables']], ['#/planning', 'Voir le planning', ICON_PATHS['#/planning']]]
    .filter(([h]) => ROUTES[h] && ROUTES[h].roles.includes(ME.user.role));
  v.innerHTML = `<section class="dash-hero"><div>
      <h1>Bonjour${first ? ` ${esc(first)}` : ''}</h1><p class="muted">${alerts.length ? `${alerts.length} point${alerts.length > 1 ? 's' : ''} à regarder chez <strong>${esc(ME.company.name)}</strong>.` : `Tout est à jour chez <strong>${esc(ME.company.name)}</strong>.`}</p></div>
      <div class="qa">${qa.map(([h, l, ic]) => `<a class="qa-t" href="${h}"><span class="qa-i"><svg class="ic" viewBox="0 0 24 24">${ic || ''}</svg></span>${esc(l)}</a>`).join('')}</div></section>
    <div id="onb"></div>
    <div class="kpis">${['high', 'medium', 'low'].map((l) => `<button type="button" class="kpi-c ${l}" data-lv="${l}"><span class="kpi-dot"></span><span class="kpi-l">${lv[l]}</span><span class="kpi">${count(l)}</span></button>`).join('')}</div>
    <div class="dash-grid">
      <div class="card"><div class="row" style="justify-content:space-between;align-items:center"><h2 style="margin:0">Alertes RH</h2><div class="seg" id="alseg">${[['', 'Tout'], ['high', 'Urgent'], ['medium', 'À traiter'], ['low', 'À surveiller']].map(([k, l]) => `<button type="button" class="${k ? '' : 'on'}" data-lv="${k}">${l}</button>`).join('')}</div></div>
        <div class="alist">${alerts.map((a) => { const h = alertHref(a); return `<${h ? `a href="${h}"` : 'div'} class="al ${a.level}" data-lv="${a.level}"><span class="al-dot"></span><span class="al-b"><strong>${esc(a.title)}</strong>${a.detail ? `<small>${esc(a.detail)}</small>` : ''}</span>${h ? '<span class="al-go">›</span>' : ''}</${h ? 'a' : 'div'}>`; }).join('') || '<p class="muted">Aucune alerte. Tout est à jour.</p>'}</div></div>
      <aside class="dash-side"><div class="card" id="dnews"><h2>Actualités RH</h2><p class="small muted">Chargement…</p></div>
        <div class="card dash-learn"><h2>Un mot à comprendre ?</h2><p class="small muted">Le dictionnaire et les micro-formations expliquent la RH et la paie avec des mots simples.</p><a class="btnlike ghost small" href="#/apprendre">Ouvrir Apprendre</a></div></aside>
    </div>`;
  const filterAl = (l) => {
    v.querySelectorAll('.alist .al').forEach((x) => { x.hidden = Boolean(l) && x.dataset.lv !== l; });
    v.querySelectorAll('#alseg button').forEach((b) => b.classList.toggle('on', b.dataset.lv === l));
  };
  v.querySelectorAll('#alseg button, .kpi-c').forEach((b) => b.addEventListener('click', () => filterAl(b.dataset.lv)));
  newsWidget($('#dnews'), 3);
}

// ---------------- Salariés ----------------
const CONTRACTS = { CDI: 'CDI', CDD: 'CDD', APPRENTISSAGE: 'Apprentissage', STAGE: 'Stage' };

// ---------------- Apprendre : dictionnaire, micro-formations, liens ----------------
let LEARN_TAB = 'dico', LEARN_CAT = '';
async function viewApprendre(v) {
  const d = await api('GET', '/api/apprendre');
  const cats = [...new Set(d.termes.map((t) => t.cat))].sort((a, b) => a.localeCompare(b, 'fr'));
  const tabs = [['dico', `Dictionnaire (${d.termes.length})`], ...(d.modules.length ? [['modules', 'Micro-formations']] : []), ['liens', `Liens et formations${d.liens.length ? ` (${d.liens.length})` : ''}`]];
  if (!tabs.some(([k]) => k === LEARN_TAB)) LEARN_TAB = 'dico';
  const norm = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  v.innerHTML = `<h1>Apprendre</h1>
    <p class="muted">Les mots, les règles et les gestes de la RH et de la paie, expliqués simplement. Informations générales : votre convention collective peut prévoir mieux.</p>
    <div class="tabs">${tabs.map(([k, l]) => `<button type="button" class="btnlike small ${LEARN_TAB === k ? '' : 'ghost'}" data-lt="${k}">${l}</button>`).join('')}</div>
    ${LEARN_TAB === 'dico' ? `<div class="card"><input type="search" id="lq" placeholder="Chercher un mot : CDD, net imposable, carence, DSN…" autocomplete="off">
      <div class="row" style="flex-wrap:wrap;gap:6px;margin:10px 0"><button type="button" class="small ${LEARN_CAT ? 'ghost' : ''}" data-lc="">Tout</button>${cats.map((c) => `<button type="button" class="small ${LEARN_CAT === c ? '' : 'ghost'}" data-lc="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      <div class="glossary">${d.termes.map((t) => `<details class="term" data-cat="${esc(t.cat)}" data-s="${esc(norm(`${t.terme} ${t.def} ${t.ref}`))}"><summary><strong>${esc(t.terme)}</strong> <span class="pill">${esc(t.cat)}</span></summary>
        <p>${esc(t.def || '')}</p>${t.ref ? `<p class="small muted">${/^https:\/\//.test(t.ref) ? `<a href="${esc(t.ref)}" target="_blank" rel="noopener">${esc(t.ref)}</a>` : esc(t.ref)}</p>` : ''}
        <p class="small"><a href="https://code.travail.gouv.fr/recherche?q=${encodeURIComponent(t.terme)}" target="_blank" rel="noopener">En savoir plus sur le Code du travail numérique ›</a>${t.own_id && d.can_edit ? ` · <button type="button" class="linklike small" data-ldel="${t.own_id}">Retirer ce terme</button>` : ''}</p></details>`).join('')}</div>
      <p class="small muted" id="lnone" hidden>Aucun résultat. ${d.can_edit ? 'Ajoutez ce terme ci-dessous pour votre équipe.' : ''}</p>
      ${d.can_edit ? `<details><summary class="small"><strong>Ajouter un terme de votre entreprise</strong></summary><form id="ltf" class="grid"><label>Terme<input name="title" required></label><label>Catégorie<input name="category" list="lcats" placeholder="Entreprise"><datalist id="lcats">${cats.map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
        <label style="grid-column:1/-1">Explication<textarea name="body" rows="3" required></textarea></label><label style="grid-column:1/-1">Référence ou lien (facultatif)<input name="url" placeholder="Accord d'entreprise du…, ou https://…"></label><div><button type="submit">Ajouter</button></div></form></details>` : ''}</div>` : ''}
    ${LEARN_TAB === 'modules' ? `<div class="grid2">${d.modules.map((m) => `<div class="card lmod ${m.done ? 'done' : ''}"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(m.title)}</h2>${m.done ? '<span class="pill ok">Vu</span>' : `<span class="pill">${esc(m.duree)}</span>`}</div>
        <ol>${m.steps.map(([t, x, href]) => `<li><strong>${esc(t)}</strong><br><span class="small">${esc(x)}</span>${href ? ` <a class="small" href="${href}">Ouvrir l'écran ›</a>` : ''}</li>`).join('')}</ol>
        <button type="button" class="ghost small" data-lmod="${m.key}" data-done="${m.done ? 1 : 0}">${m.done ? 'Marquer comme non vu' : 'J\'ai compris'}</button></div>`).join('')}</div>` : ''}
    ${LEARN_TAB === 'liens' ? `<div class="card"><h2>Liens et formations courtes</h2><p class="small muted">Vidéos, articles, webinaires, fiches officielles… choisis par votre service RH pour rester informé.</p>
      ${d.liens.map((l) => `<div class="absent"><span><strong>${l.url ? `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.title)}</a>` : esc(l.title)}</strong>${l.category ? ` <span class="pill">${esc(l.category)}</span>` : ''}${l.audience === 'equipe' ? ' <small class="muted">(administrateurs et responsables)</small>' : ''}${l.body ? `<small class="muted" style="display:block;white-space:pre-line">${esc(l.body)}</small>` : ''}</span>
        <span class="vacts"><button type="button" class="ghost small" data-llink="${l.id}" data-done="${l.done ? 1 : 0}">${l.done ? 'Vu' : 'Marquer vu'}</button>${d.can_edit ? `<button type="button" class="ghost small" data-ldel="${l.id}">Retirer</button>` : ''}</span></div>`).join('') || '<p class="muted small">Aucun lien pour le moment.</p>'}
      ${d.can_edit ? `<details ${d.liens.length ? '' : 'open'}><summary class="small"><strong>Ajouter un lien ou une micro-formation</strong></summary><form id="llf" class="grid"><label>Titre<input name="title" required placeholder="Webinaire Urssaf : la DSN en 30 minutes"></label><label>Lien<input name="url" placeholder="https://…"></label>
        <label>Thème<input name="category" placeholder="Paie, contrats, formation…"></label><label>Pour<select name="audience"><option value="tous">Tout le monde</option><option value="equipe">Administrateurs et responsables</option></select></label>
        <label style="grid-column:1/-1">Ce qu'il faut retenir (facultatif)<textarea name="body" rows="3"></textarea></label><div><button type="submit">Ajouter</button></div></form></details>` : ''}</div>` : ''}`;
  v.querySelectorAll('[data-lt]').forEach((b) => b.addEventListener('click', () => { LEARN_TAB = b.dataset.lt; viewApprendre(v); }));
  const filter = () => {
    const t = norm($('#lq')?.value.trim()); let n = 0;
    v.querySelectorAll('.term').forEach((x) => { const ok = (!LEARN_CAT || x.dataset.cat === LEARN_CAT) && (!t || x.dataset.s.includes(t)); x.hidden = !ok; if (ok) n++; if (t && ok && n <= 3) x.open = true; });
    if ($('#lnone')) $('#lnone').hidden = n > 0;
  };
  $('#lq')?.addEventListener('input', filter);
  v.querySelectorAll('[data-lc]').forEach((b) => b.addEventListener('click', () => { LEARN_CAT = b.dataset.lc; v.querySelectorAll('[data-lc]').forEach((x) => x.classList.toggle('ghost', x !== b)); filter(); }));
  if (LEARN_CAT) filter();
  const mark = async (item, done) => { await api('POST', '/api/apprendre/fait', { item, done }); viewApprendre(v); };
  v.querySelectorAll('[data-lmod]').forEach((b) => b.addEventListener('click', () => mark(`m:${b.dataset.lmod}`, b.dataset.done !== '1')));
  v.querySelectorAll('[data-llink]').forEach((b) => b.addEventListener('click', () => mark(`l:${b.dataset.llink}`, b.dataset.done !== '1')));
  v.querySelectorAll('[data-ldel]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Retirer cet élément ?')) return; await api('DELETE', `/api/apprendre/${b.dataset.ldel}`); viewApprendre(v); }));
  if ($('#ltf')) onSubmit($('#ltf'), async (x) => { await api('POST', '/api/apprendre', { ...x, kind: 'terme' }); toast('Terme ajouté'); viewApprendre(v); });
  if ($('#llf')) onSubmit($('#llf'), async (x) => { await api('POST', '/api/apprendre', { ...x, kind: 'lien' }); toast('Ajouté'); viewApprendre(v); });
}

// ---------------- Indicateurs RH ----------------
const MOIS_COURT = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
/** Histogramme à une série (une couleur), axes discrets, info-bulle au survol, tableau de données à côté. */
function barChart(points, { fmt = (x) => num(x), title = '' } = {}) {
  const W = 640, H = 220, L = 54, B = 26, T = 10, max = Math.max(1, ...points.map((p) => p.value)) * 1.1;
  const step = (W - L - 8) / points.length, bw = Math.max(6, Math.min(36, step - 8));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 2, max].map((v) => ({ v, y: y(v) }));
  const bars = points.map((p, i) => {
    const x = L + i * step + (step - bw) / 2, top = y(p.value), base = H - B, h = Math.max(0, base - top), r = Math.min(4, h / 2);
    const d = h ? `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${base} Z` : '';
    return `<g class="bc-bar" data-tip="${esc(`${p.label} : ${fmt(p.value)}${p.tip ? ` · ${p.tip}` : ''}`)}"><rect x="${L + i * step}" y="${T}" width="${step}" height="${H - T - B}" fill="transparent"></rect>${d ? `<path d="${d}"></path>` : ''}
      <text x="${x + bw / 2}" y="${H - 8}" text-anchor="middle" class="bc-x">${esc(p.short || p.label)}</text></g>`;
  }).join('');
  return `<div class="bc"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
    ${ticks.map((t) => `<line x1="${L}" x2="${W - 4}" y1="${t.y}" y2="${t.y}" class="bc-grid"></line><text x="${L - 6}" y="${t.y + 4}" text-anchor="end" class="bc-y">${esc(fmt(Math.round(t.v * 10) / 10))}</text>`).join('')}
    ${bars}</svg><div class="bc-tip" hidden></div>
    <details class="small"><summary>Voir les données</summary><table><tbody>${points.map((p) => `<tr><td>${esc(p.label)}</td><td class="num">${esc(fmt(p.value))}</td></tr>`).join('')}</tbody></table></details></div>`;
}
function bindCharts(root) {
  root.querySelectorAll('.bc').forEach((c) => {
    const tip = c.querySelector('.bc-tip');
    c.querySelectorAll('.bc-bar').forEach((g) => {
      g.addEventListener('mouseenter', () => { tip.textContent = g.dataset.tip; tip.hidden = false; g.classList.add('on'); });
      g.addEventListener('mousemove', (ev) => { const r = c.getBoundingClientRect(); tip.style.left = `${Math.min(r.width - 180, Math.max(0, ev.clientX - r.left + 12))}px`; tip.style.top = `${ev.clientY - r.top - 36}px`; });
      g.addEventListener('mouseleave', () => { tip.hidden = true; g.classList.remove('on'); });
    });
  });
}
async function viewIndicateurs(v) {
  const d = await api('GET', '/api/indicateurs');
  const k = d.kpis, eur = (x) => `${num(Math.round(x))} €`;
  const label = (p) => `${MOIS_COURT[Number(p.slice(5)) - 1]} ${p.slice(0, 4)}`, short = (p) => MOIS_COURT[Number(p.slice(5)) - 1];
  const tile = (t, val, sub) => `<div class="card"><div class="muted small">${t}</div><div class="kpi">${val}</div>${sub ? `<div class="small muted">${sub}</div>` : ''}</div>`;
  const total = (rows) => Math.max(1, rows.reduce((s, r) => s + r.n, 0));
  const rep = (title, rows, note) => `<div class="card"><h2>${title}</h2>${rows.map((r) => `<div class="repart"><span>${esc(r.label)}</span><span class="rbar"><i style="width:${Math.round(r.n / total(rows) * 100)}%"></i></span><strong>${r.n}</strong></div>${r.names ? `<details class="small"><summary class="muted">Voir les noms</summary><p class="small">${r.names.map(esc).join(', ')}</p></details>` : ''}`).join('') || '<p class="muted small">Aucune donnée.</p>'}${note ? `<p class="small muted">${note}</p>` : ''}</div>`;
  const pay = d.months.filter((m) => m.payroll);
  v.innerHTML = `<h1>Indicateurs RH</h1>
    ${modeEmploi('indicateurs', ['Calculés automatiquement à partir des fiches, des absences, des arrêts et des bulletins de ZotRH, sur les 12 derniers mois.',
      '<strong>Rotation du personnel</strong> : (entrées + sorties) ÷ 2, rapporté à l\'effectif moyen. <strong>Absentéisme</strong> : jours d\'arrêt et d\'absence (hors congés payés) ÷ jours calendaires de présence.',
      'Survolez une barre pour voir le détail ; « Voir les données » affiche le tableau. Un mot inconnu ? Voir Apprendre.'])}
    <div class="grid">${tile('Effectif', k.headcount, `${num(k.etp)} ETP`)}${tile('Entrées / sorties (12 mois)', `${k.entries12} / ${k.exits12}`, `rotation ${num(k.turnover)} %`)}
      ${tile('Absentéisme (12 mois)', `${num(k.absenteeism12)} %`, 'arrêts et absences, hors congés payés')}${tile('Ancienneté moyenne', k.seniority != null ? durYears(k.seniority) : '—', `${k.seniority_permanent != null ? `hors apprentis et stagiaires : ${durYears(k.seniority_permanent)} · ` : ''}${k.under_one_year != null ? `${k.under_one_year} entrée(s) depuis moins d'un an · ` : ''}${k.age != null ? `âge moyen ${num(Math.round(k.age))} ans` : 'âge : dates de naissance à compléter'}`)}
      ${k.payroll12 ? tile(`Coût employeur (${k.payroll12.months} mois)`, eur(k.payroll12.employer_cost), `brut ${eur(k.payroll12.brut)}`) : ''}</div>
    <div class="grid2">
      <div class="card"><h2>Effectif en fin de mois</h2>${barChart(d.months.map((m) => ({ label: label(m.period), short: short(m.period), value: m.headcount, tip: `${num(m.etp)} ETP, ${m.entries} entrée(s), ${m.exits} sortie(s)` })), { title: 'Effectif en fin de mois' })}</div>
      <div class="card"><h2>Taux d'absentéisme</h2>${barChart(d.months.map((m) => ({ label: label(m.period), short: short(m.period), value: m.absenteeism, tip: `${m.absence_days} jour(s)` })), { fmt: (x) => `${num(x)} %`, title: "Taux d'absentéisme" })}</div>
    </div>
    <div class="card"><h2>Coût employeur par mois</h2>${pay.length ? barChart(d.months.map((m) => ({ label: label(m.period), short: short(m.period), value: m.payroll ? m.payroll.employer_cost : 0, tip: m.payroll ? `brut ${eur(m.payroll.brut)}, net payé ${eur(m.payroll.net_paid)}, ${m.payroll.slips} bulletin(s)` : 'pas de bulletin' })), { fmt: eur, title: 'Coût employeur par mois' }) : '<p class="muted small">Apparaît dès que des bulletins sont calculés dans ZotRH.</p>'}</div>
    <div class="grid">${rep('Par contrat', d.by_contract, d.interns_outside ? `Dont ${d.interns_outside} stagiaire(s) hors effectif légal : ils apparaissent ici mais ne comptent pas dans l'effectif. Un nom mal classé ? Corrigez le type de contrat sur sa fiche.` : 'Un nom mal classé ? Corrigez le type de contrat sur sa fiche (Équipe).')}${rep('Par site', d.by_site)}${rep('Par service', d.by_department)}</div>
    <div class="row"><button type="button" class="ghost small" id="indcsv">Exporter les indicateurs (Excel / CSV)</button></div>`;
  bindCharts(v);
  $('#indcsv').addEventListener('click', () => {
    const rows = [['Mois', 'Effectif', 'ETP', 'Entrées', 'Sorties', "Jours d'absence", 'Absentéisme %', 'Brut', 'Coût employeur', 'Net payé'],
      ...d.months.map((m) => [label(m.period), m.headcount, m.etp, m.entries, m.exits, m.absence_days, m.absenteeism, m.payroll?.brut ?? '', m.payroll?.employer_cost ?? '', m.payroll?.net_paid ?? ''])];
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + rows.map((r) => r.map((c) => `"${String(c).replace('.', ',')}"`).join(';')).join('\r\n')], { type: 'text/csv' }));
    a.download = 'indicateurs-rh.csv'; a.click();
  });
}

// ---------------- Simulateur d'embauche ----------------
async function viewSimulateur(v, last = null) {
  const eur = (x) => euros(Math.round(x * 100));
  v.innerHTML = `<h1>Simulateur d'embauche</h1>
    ${modeEmploi('simulateur', ['Avant de recruter ou d\'augmenter quelqu\'un : combien touchera le salarié, et combien cela coûte à l\'entreprise.',
      'Le calcul utilise le même moteur que vos bulletins (Urssaf), avec vos réglages : effectif, LODEOM, mutuelle, prévoyance, versement mobilité.',
      'Partez du <strong>brut</strong>, du <strong>net</strong> souhaité, ou pour un apprenti du <strong>minimum légal</strong> selon son âge et son année.'])}
    <div class="card"><form id="simf" class="grid">
      <label>Je pars de<select name="mode"><option value="brut">Un salaire brut mensuel</option><option value="net">Un salaire net mensuel souhaité</option><option value="apprenti_min">Le minimum légal d'un apprenti</option></select></label>
      <label>Montant (€ par mois)<input name="amount" inputmode="decimal" placeholder="ex. 2 000" data-allow-empty="1"></label>
      <label>Contrat<select name="contract_type"><option value="CDI">CDI</option><option value="CDD">CDD</option><option value="APPRENTISSAGE">Apprentissage</option></select></label>
      <label>Heures par semaine<input name="weekly_hours" value="35" inputmode="decimal"></label>
      <label class="row small" style="gap:6px;align-self:end"><input type="checkbox" name="cadre" style="width:auto"> Cadre</label>
      <label class="simapp">Âge de l'apprenti<input name="age" inputmode="numeric" value="19"></label>
      <label class="simapp">Année du contrat<select name="apprentice_year"><option value="1">1re année</option><option value="2">2e année</option><option value="3">3e année</option></select></label>
      <div><button type="submit">Calculer</button></div></form></div>
    <div id="simres"></div>`;
  const f = $('#simf');
  const toggle = () => { const app = f.contract_type.value === 'APPRENTISSAGE'; v.querySelectorAll('.simapp').forEach((x) => { x.hidden = !app; }); if (!app && f.mode.value === 'apprenti_min') f.mode.value = 'brut'; f.amount.disabled = f.mode.value === 'apprenti_min'; };
  f.contract_type.addEventListener('change', toggle); f.mode.addEventListener('change', () => { if (f.mode.value === 'apprenti_min') f.contract_type.value = 'APPRENTISSAGE'; toggle(); }); toggle();
  onSubmit(f, async (x) => {
    $('#simres').innerHTML = '<p class="muted small">Calcul en cours…</p>';
    const r = await api('POST', '/api/simulateur', { ...x, cadre: Boolean(x.cadre) });
    $('#simres').innerHTML = `<div class="grid">
        <div class="card"><div class="muted small">Salaire brut</div><div class="kpi">${eur(r.brut)}</div><div class="small muted">par mois · ${eur(r.annual.brut)} par an</div></div>
        <div class="card"><div class="muted small">Net avant impôt (versé au salarié)</div><div class="kpi">${eur(r.net_before_tax)}</div><div class="small muted">avant prélèvement à la source</div></div>
        <div class="card"><div class="muted small">Coût pour l'entreprise</div><div class="kpi">${eur(r.employer_cost)}</div><div class="small muted">par mois · ${eur(r.annual.employer_cost)} par an</div></div></div>
      <div class="card"><h2>Le détail</h2>
        <div class="absent"><span>Cotisations salariales</span><strong>${eur(r.employee_contrib)}</strong></div>
        <div class="absent"><span>Cotisations patronales (après réductions)</span><strong>${eur(r.employer_contrib)}</strong></div>
        ${r.reductions ? `<div class="absent"><span>Dont réductions de cotisations (réduction générale ou LODEOM)</span><strong>− ${eur(r.reductions)}</strong></div>` : ''}
        ${r.apprentice ? `<p class="small">Apprenti : minimum légal <strong>${r.apprentice.pct} % du SMIC</strong>, soit ${eur(r.apprentice.min_brut)} brut par mois. ${esc(r.apprentice.note)}</p>` : ''}
        ${r.below_smic ? `<div class="alert medium">Attention : ce brut est inférieur au SMIC pour cet horaire (${eur(r.smic_month)}).</div>` : ''}
        ${r.cdd_end ? `<p class="small">${esc(r.cdd_end.note)}</p>` : ''}
        ${(r.warnings || []).map((w) => `<p class="small muted">${esc(w)}</p>`).join('')}
        <details class="small"><summary>Toutes les cotisations</summary><table><thead><tr><th>Cotisation</th><th class="num">Salarié</th><th class="num">Employeur</th></tr></thead><tbody>${r.lines.map((l) => `<tr><td>${esc(l.label)}</td><td class="num">${eur(l.employee)}</td><td class="num">${eur(l.employer)}</td></tr>`).join('')}</tbody></table></details>
        <p class="small muted">Estimation pour un mois complet (${esc(monthLabel(r.period))}) avec les règles en vigueur ; hors heures supplémentaires, primes et absences. Le minimum de votre convention collective s'applique s'il est plus élevé.</p></div>`;
  });
}

// ---------------- RGPD ----------------
async function viewRgpd(v) {
  const d = await api('GET', '/api/rgpd');
  const emps = await api('GET', '/api/employees');
  const done = d.checks.filter((c) => c.ok).length;
  const dem = d.items.filter((x) => x.kind === 'demande'), vio = d.items.filter((x) => x.kind === 'violation');
  const due = (x) => addDaysStr(x.data.date, 30);
  v.innerHTML = `<h1>RGPD</h1>
    ${modeEmploi('rgpd', ['Comme employeur, vous êtes <strong>responsable des données de votre personnel</strong>. ZotRH fait le gros du travail (hébergement en France, chiffrement, accès par rôle, durées de conservation) ; il vous reste quelques démarches, listées ci-dessous.',
      '<strong>Téléchargez le registre des traitements</strong> et complétez les mentions « à compléter ».', "<strong>Envoyez la note d'information</strong> à tous les salariés avec accusé de lecture (galerie de modèles).",
      "<strong>Notez ici chaque demande</strong> d'un salarié sur ses données (accès, rectification, effacement…) : réponse sous 1 mois. Le bouton « Exporter ses données » prépare la copie demandée.",
      '<strong>En cas de fuite ou de perte de données</strong> (ordinateur volé, e-mail envoyé à la mauvaise personne…), notez-la dans le registre des violations ; si elle présente un risque pour les personnes, déclarez-la à la CNIL sous 72 heures.'])}
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Êtes-vous dans les règles ? ${done}/${d.checks.length}</h2><span class="row"><a class="btnlike ghost small" href="/api/rgpd/registre.xlsx">Registre des traitements (Excel)</a><a class="btnlike ghost small" href="#/modeles">Note d'information (galerie)</a></span></div>
      ${d.checks.map((c) => `<div class="absent"><span><strong>${esc(c.label)}</strong><small class="muted" style="display:block">${esc(c.help)}</small></span><span class="pill ${c.ok ? 'ok' : c.partial ? 'warn' : 'bad'}">${c.ok ? 'Fait' : c.partial ? 'En cours' : 'À faire'}</span></div>`).join('')}
      <h3 style="margin-top:18px">Ce qui reste à faire, ici même</h3>
      <div class="rg-todo">
        ${d.checks.find((c) => c.key === 'note' && !c.ok) ? `<div class="rg-step"><strong>Note d'information aux salariés</strong><span class="small muted">ZotRH l'envoie dans le coffre-fort de chaque salarié qui ne l'a pas encore reçue, avec accusé de lecture.</span><button type="button" id="rgnote">Envoyer la note maintenant</button></div>` : ''}
        <div class="rg-step" id="rg2fa"></div>
      </div>
      <form id="rgset" class="rg-form">
        <label>Contact RGPD : nom ou service, et e-mail<input name="contact" value="${esc(d.settings.contact || '')}" placeholder="ex. Service RH, rh@monentreprise.re" data-allow-empty="1"></label>
        <label class="rg-check"><input type="checkbox" name="geoloc_ok" ${d.settings.geoloc_ok ? 'checked' : ''}><span><strong>Badgeage avec position justifié et annoncé</strong><small class="muted">Cochez si les salariés sont informés que le badgeage vérifie la distance au site.</small></span></label>
        <label class="rg-check"><input type="checkbox" name="dpa_ok" ${d.settings.dpa_ok ? 'checked' : ''}><span><strong>Contrats des sous-traitants conservés</strong><small class="muted">Conditions RGPD d'OVH (hébergeur), de Brevo (e-mails), de votre expert-comptable et de la mutuelle, classées dans vos dossiers.</small></span></label>
        <label class="rg-check"><input type="checkbox" name="ia_ok" ${d.settings.ia_ok ? 'checked' : ''}><span><strong>Accord de traitement de l'assistant IA conservé</strong><small class="muted">Seulement si l'assistant est activé ; sinon, rien à faire.</small></span></label>
        <div><button type="submit">Enregistrer</button></div></form></div>
    <div class="grid2">
      <div class="card"><h2>Demandes des salariés sur leurs données</h2><p class="small muted">Réponse obligatoire sous 1 mois.</p>
        ${dem.map((x) => `<div class="absent"><span><strong>${esc(x.data.personne)}</strong> · ${esc(d.demandes[x.data.type] || x.data.type)}<small class="muted" style="display:block">reçue le ${fr(x.data.date)}${x.status === 'clos' ? ` · close le ${fr(String(x.closed_at).slice(0, 10))}` : ` · réponse avant le ${fr(due(x))}`}${x.data.reponse ? ` · ${esc(x.data.reponse)}` : ''}</small></span>${x.status === 'clos' ? '<span class="pill ok">Close</span>' : `<button type="button" class="ghost small" data-rgclose="${x.id}">Clore</button>`}</div>`).join('') || '<p class="muted small">Aucune demande.</p>'}
        <details><summary class="small"><strong>Noter une demande</strong></summary><form id="rgdem" class="grid"><label>Reçue le<input type="date" name="date" value="${today()}" required></label><label>Personne<input name="personne" required></label>
          <label>Demande<select name="type">${Object.entries(d.demandes).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label><label style="grid-column:1/-1">Détail<input name="detail" data-allow-empty="1"></label><div><button type="submit">Ajouter</button></div></form></details>
        <div class="row" style="margin-top:10px"><select id="rgexp" style="width:auto"><option value="">— Exporter les données d'un salarié —</option>${emps.map((e) => `<option value="${e.id}">${pn(e)}</option>`).join('')}</select><button type="button" class="ghost small" id="rgexpgo">Exporter (ZIP)</button></div></div>
      <div class="card"><h2>Registre des violations de données</h2><p class="small muted">Obligatoire, même pour un incident sans gravité. Déclaration CNIL sous 72 h si risque pour les personnes.</p>
        ${vio.map((x) => `<div class="absent"><span><strong>${fr(x.data.date)}</strong> · ${esc(x.data.nature)}<small class="muted" style="display:block">${esc([x.data.personnes && `personnes : ${x.data.personnes}`, x.data.mesures && `mesures : ${x.data.mesures}`, x.data.cnil ? 'déclarée à la CNIL' : 'non déclarée', x.data.info_personnes ? 'personnes informées' : ''].filter(Boolean).join(' · '))}</small></span></div>`).join('') || '<p class="muted small">Aucune violation enregistrée.</p>'}
        <details><summary class="small"><strong>Noter une violation</strong></summary><form id="rgvio" class="grid"><label>Date<input type="date" name="date" value="${today()}" required></label><label>Nature<input name="nature" required placeholder="Ordinateur volé, e-mail mal adressé…"></label>
          <label>Personnes concernées<input name="personnes" data-allow-empty="1"></label><label>Conséquences possibles<input name="consequences" data-allow-empty="1"></label><label style="grid-column:1/-1">Mesures prises<input name="mesures" data-allow-empty="1"></label>
          <label class="row small"><input type="checkbox" name="cnil" style="width:auto"> Déclarée à la CNIL</label><label class="row small"><input type="checkbox" name="info_personnes" style="width:auto"> Personnes informées</label><div><button type="submit">Ajouter</button></div></form></details></div>
    </div>`;
  const reload = () => viewRgpd(v);
  if ($('#rg2fa')) twoFaCard($('#rg2fa'));
  $('#rgnote')?.addEventListener('click', async (ev) => {
    if (!confirm("Envoyer la note d'information RGPD à chaque salarié qui ne l'a pas encore reçue (avec accusé de lecture) ?")) return;
    ev.target.disabled = true;
    try {
      const m = await api('GET', '/api/modeles');
      const title = m.galerie.info_rgpd?.title || 'Information des salariés sur leurs données (RGPD)';
      const id = m.templates.find((t) => t.title === title)?.id || (await api('POST', '/api/modeles', { preset: 'info_rgpd' })).id;
      const docs = await api('GET', '/api/documents?scope=all');
      const have = new Set(docs.filter((x) => String(x.title || '').startsWith('Information des salariés sur leurs données')).map((x) => x.employee_id));
      const ids = emps.filter((e) => e.active !== 0 && !e.hors_effectif && !have.has(e.id)).map((e) => e.id);
      if (!ids.length) { toast('Tous les salariés ont déjà reçu la note'); return reload(); }
      const r = await api('POST', `/api/modeles/${id}/envoyer`, { employee_ids: ids, action: 'ack', force: true });
      toast(`Note envoyée à ${r.sent} salarié(s)`); reload();
    } catch (e) { toast(e.message); ev.target.disabled = false; }
  });
  onSubmit($('#rgset'), async (x) => { await api('PUT', '/api/rgpd/reglages', { contact: x.contact, geoloc_ok: Boolean(x.geoloc_ok), ia_ok: Boolean(x.ia_ok), dpa_ok: Boolean(x.dpa_ok) }); toast('Enregistré'); reload(); });
  onSubmit($('#rgdem'), async (x) => { await api('POST', '/api/rgpd/items', { kind: 'demande', ...x }); reload(); });
  onSubmit($('#rgvio'), async (x) => { await api('POST', '/api/rgpd/items', { kind: 'violation', ...x, cnil: Boolean(x.cnil), info_personnes: Boolean(x.info_personnes) }); reload(); });
  v.querySelectorAll('[data-rgclose]').forEach((b) => b.addEventListener('click', async () => { const rep = prompt('Réponse apportée (facultatif) :') ?? null; if (rep === null) return; await api('PUT', `/api/rgpd/items/${b.dataset.rgclose}`, { status: 'clos', reponse: rep }); reload(); }));
  $('#rgexpgo').addEventListener('click', () => { const id = $('#rgexp').value; if (!id) { toast('Choisissez un salarié'); return; } location.href = `/api/rgpd/export/${id}`; });
}
/** Nom affiché partout de la même façon : Prénom NOM. */
/** Prénom écrit tout en majuscules (« EMILE ») affiché « Emile ». */
const capFirst = (s) => { const t = String(s || '').trim(); return t && (t === t.toUpperCase() || t === t.toLowerCase()) ? t.toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()) : t; };
function pn(o) { return o ? `${esc(capFirst(o.first_name))} ${esc(String(o.last_name || '').toUpperCase())}` : ''; }
/** Encadré « Mode d'emploi » repliable (ouvert à la première visite). */
function modeEmploi(key, steps) {
  let seen = false; try { seen = localStorage.getItem(`zotrh-me-${key}`) === '1'; localStorage.setItem(`zotrh-me-${key}`, '1'); } catch { /* */ }
  return `<details class="card modeemploi" ${seen ? '' : 'open'}><summary><strong>Mode d'emploi</strong> <small class="muted">comment ça marche, en ${steps.length} étapes</small></summary><ol class="small">${steps.map((x) => `<li>${x}</li>`).join('')}</ol></details>`;
}
/** Fiches en double (même nom et prénom) : proposition de fusion. */
async function dupPanel(box, reload) {
  const groups = await api('GET', '/api/employees/doublons').catch(() => []);
  if (!box || !groups.length) { if (box) box.innerHTML = ''; return; }
  box.innerHTML = `<div class="card alertcard"><h2>Fiches en double</h2><p class="small">Ces fiches portent le même nom. Souvent, l'une a été créée à votre inscription (compte administrateur) et l'autre reprise de votre tableau : gardez la plus complète, l'autre est fusionnée dedans (documents, pointages, congés, suivi RH et compte de connexion compris). L'effectif ne compte plus qu'une personne.</p>
    ${groups.map((g, gi) => `<div class="dupg">${g.map((e, i) => `<label class="row small" style="gap:6px"><input type="radio" name="dupk${gi}" value="${e.id}" ${i === g.reduce((b, x, j) => (x.items > g[b].items ? j : b), 0) ? 'checked' : ''} style="width:auto">
      <span><strong>${pn(e)}</strong> · ${esc(e.job_title || 'sans poste')}${e.start_date ? ` · entrée le ${fr(e.start_date)}` : ''} · ${e.items} élément(s)${e.account ? ' · <span class="pill">compte de connexion</span>' : ''}${e.hors_effectif ? ' · <span class="pill">hors effectif</span>' : ''}</span></label>`).join('')}
      <div class="row"><button type="button" class="small" data-dupgo="${gi}">Garder la fiche cochée et fusionner</button>
      ${g.filter((e) => !e.account && !e.items).map((e) => `<button type="button" class="ghost small danger-t" data-dupdel="${e.id}">Supprimer la fiche vide (${pn(e)})</button>`).join('')}
      ${g.filter((e) => e.account && !e.items).map((e) => `<button type="button" class="ghost small" data-dupadm="${e.id}" title="Le compte d'administration devient un compte de gestion seul, sans fiche salarié">Retirer le compte d'administration des salariés (${pn(e)})</button>`).join('')}</div></div>`).join('')}
    <p class="small muted">Deux choix : <strong>fusionner</strong> (votre compte d'administration devient aussi celui de votre fiche salarié, vous passez de l'un à l'autre avec « Administration ⇄ Mon espace salarié »), ou <strong>retirer le compte d'administration des salariés</strong> (il reste un compte de gestion seul ; pour votre espace salarié, invitez votre vraie fiche avec une autre adresse).</p></div>`;
  box.querySelectorAll('[data-dupdel]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Supprimer cette fiche vide (aucun document, bulletin, pointage ni compte) ?')) return;
    try { await api('DELETE', `/api/employees/${b.dataset.dupdel}/fiche`); toast('Fiche supprimée'); DIR = null; reload(); } catch (e) { toast(e.message); }
  }));
  box.querySelectorAll('[data-dupadm]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm("Retirer le compte d'administration des salariés ? La fiche vide disparaît ; votre compte reste un compte de gestion.")) return;
    try { await api('POST', `/api/employees/${b.dataset.dupadm}/retirer-admin`); toast("Compte d'administration retiré des salariés"); DIR = null; ME = null; reload(); } catch (e) { toast(e.message); }
  }));
  box.querySelectorAll('[data-dupgo]').forEach((b) => b.addEventListener('click', async () => {
    const g = groups[Number(b.dataset.dupgo)], keep = Number(box.querySelector(`[name="dupk${b.dataset.dupgo}"]:checked`).value);
    if (!confirm('Fusionner ces fiches ? La fiche non cochée disparaît, tout ce qui lui était rattaché passe sur la fiche gardée.')) return;
    try { for (const e of g.filter((x) => x.id !== keep)) await api('POST', '/api/employees/fusion', { keep_id: keep, drop_id: e.id }); toast('Fiches fusionnées'); DIR = null; ME = null; reload(); } catch (e) { toast(e.message); }
  }));
}
/** Prénom et nom inversés (tableaux « NOM PRÉNOM » tout en majuscules) : correction en une fois. */
async function namesPanel(box) {
  const rows = await api('GET', '/api/employees/noms-a-verifier').catch(() => []);
  if (!rows.length) { box.innerHTML = ''; return; }
  const opt = (r, k) => `${esc(r[k].first_name)} <strong>${esc(r[k].last_name)}</strong>`;
  box.innerHTML = `<div class="card"><h2>Prénom et nom à remettre dans l'ordre (${rows.length})</h2>
    <p class="small">Ces fiches ont été reprises d'un tableau écrit tout en majuscules : ZotRH ne savait pas quel mot était le prénom. Pour chaque personne, cochez la bonne écriture (<strong>Prénom NOM</strong>), puis enregistrez. ZotRH a déjà coché ce qui lui semble juste d'après les prénoms courants${rows.some((r) => !r.sure) ? ' ; vérifiez surtout les lignes marquées « à vérifier »' : ''}.</p>
    <div class="table-wrap"><table><thead><tr><th>Aujourd'hui</th><th>Écriture 1</th><th>Écriture 2</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${esc(r.first_name)} ${esc(r.last_name)}${r.sure ? '' : ' <span class="pill warn">à vérifier</span>'}${r.active ? '' : ' <span class="pill">sorti</span>'}<small class="muted" style="display:block">${esc(r.job_title || '')}</small></td>
      <td><label class="row small" style="gap:6px;flex-wrap:nowrap"><input type="radio" name="nm${r.id}" value="swap" ${r.suggested === 'swap' ? 'checked' : ''} style="width:auto"> ${opt(r, 'swap')}</label></td>
      <td><label class="row small" style="gap:6px;flex-wrap:nowrap"><input type="radio" name="nm${r.id}" value="keep" ${r.suggested === 'keep' ? 'checked' : ''} style="width:auto"> ${opt(r, 'keep')}</label></td></tr>`).join('')}</tbody></table></div>
    <div class="row"><button type="button" id="nmsave">Enregistrer les ${rows.length} fiches</button><button type="button" class="ghost" id="nmx">Plus tard</button></div>
    <p class="small muted">Rien d'autre ne change : documents, bulletins et historique restent rattachés à la même fiche.</p></div>`;
  box.querySelector('#nmx').addEventListener('click', () => { box.innerHTML = ''; });
  box.querySelector('#nmsave').addEventListener('click', async () => {
    const out = rows.map((r) => { const k = box.querySelector(`[name="nm${r.id}"]:checked`)?.value || r.suggested; return { id: r.id, ...r[k] }; });
    try { const x = await api('POST', '/api/employees/noms', { rows: out }); toast(`${x.updated} fiche(s) corrigée(s)`); DIR = null; ME = null; router(); } catch (e) { toast(e.message); }
  });
}
/** Saisie rapide des coordonnées professionnelles de tous les salariés (annuaire). */
async function coordGrid(box, emps) {
  const list = emps.filter((e) => e.active).sort((a, b) => a.last_name.localeCompare(b.last_name));
  box.innerHTML = `<div class="card"><h2>Coordonnées professionnelles</h2><p class="small muted">Ce sont les coordonnées affichées dans l'annuaire. Tabulation pour passer à la case suivante. Chaque salarié peut aussi compléter les siennes depuis son espace.</p>
    <div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Téléphone pro</th><th>E-mail pro</th></tr></thead><tbody>
    ${list.map((e) => `<tr><td>${pn(e)}</td><td><input data-cp="${e.id}" value="${esc(/\d{6}/.test((e.phone_pro || '').replace(/\s/g, '')) ? e.phone_pro : '')}" inputmode="tel" placeholder="0262…"></td><td><input data-ce="${e.id}" type="email" value="${esc(e.email_pro || '')}" placeholder="prenom.nom@…"></td></tr>`).join('')}</tbody></table></div>
    <div class="row"><button type="button" id="cgsave">Enregistrer</button><button type="button" class="ghost" id="cgx">Fermer</button></div></div>`;
  box.querySelector('#cgx').addEventListener('click', () => { box.innerHTML = ''; });
  box.querySelector('#cgsave').addEventListener('click', async () => {
    const rows = list.map((e) => ({ id: e.id, phone_pro: box.querySelector(`[data-cp="${e.id}"]`).value.trim(), email_pro: box.querySelector(`[data-ce="${e.id}"]`).value.trim() }))
      .filter((r) => { const e = list.find((x) => x.id === r.id); return r.phone_pro !== (/\d{6}/.test((e.phone_pro || '').replace(/\s/g, '')) ? e.phone_pro : '') || r.email_pro !== (e.email_pro || ''); });
    try { const r = await api('POST', '/api/employees/coordonnees', { rows }); toast(`${r.updated} fiche(s) mise(s) à jour`); DIR = null; box.innerHTML = ''; } catch (e) { toast(e.message); }
  });
}
/** Contrôle des salaires de base : fiche ↔ dernier bulletin, salaires identiques, documents communs. */
async function salaryPanel(box) {
  box.innerHTML = '<div class="card"><p class="muted">Lecture des derniers bulletins…</p></div>';
  const r = await api('GET', '/api/salaires/controle');
  const eur = (c) => (c == null ? '—' : `${num(c / 100)} €`);
  const FLAG = { identique: ['warn', 'même montant que d\'autres'], document_commun: ['bad', 'lu dans un document commun'], different: ['bad', 'différent du bulletin'], automatique: ['', 'lu automatiquement'],
    apprenti: ['bad', 'trop élevé pour un apprenti'], trop_eleve: ['bad', 'montant très élevé'], excel: ['', 'venu de l\'import Excel'], origine_inconnue: ['', 'origine inconnue, sans bulletin pour comparer'] };
  const auto = r.rows.filter((x) => x.src).map((x) => x.employee_id);
  const sus = r.suspect_ids || [];
  box.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h2>Contrôler les salaires de base</h2><button type="button" class="ghost small" id="salclose">Fermer</button></div>
    <p class="small muted">Pour chaque salarié en poste : le salaire de la fiche, et celui lu sur son dernier bulletin (seulement si la ligne « Salaire de base » est complète : heures × taux = montant). ${r.suspects ? `<strong>${r.suspects} salaire(s) à regarder en priorité.</strong>` : ''}</p>
    ${sus.length ? `<p><button type="button" id="salsus">Vider les ${sus.length} salaire(s) signalé(s) en rouge ou orange</button> <small class="muted">puis saisissez le bon montant (bulletin ou contrat sous les yeux)</small></p>` : ''}
    ${auto.length ? `<p><button type="button" class="ghost" id="salclear">Vider les ${auto.length} salaire(s) remplis automatiquement</button> <small class="muted">vous les saisirez ensuite à la main, ou avec « Prendre le bulletin »</small></p>` : ''}
    <div class="table-wrap"><table><thead><tr><th>Salarié</th><th class="num">Fiche</th><th class="num">Dernier bulletin</th><th>Remarque</th><th>Corriger</th></tr></thead><tbody>
    ${r.rows.map((x) => `<tr><td><strong>${esc(x.employee)}</strong>${x.src?.title ? `<small class="muted" style="display:block">lu dans « ${esc(x.src.title)} »${x.src.how === 'ia' ? ' (IA)' : ''}</small>` : ''}</td>
      <td class="num">${eur(x.current_cents)}</td>
      <td class="num">${x.read ? `${x.read.value_cents != null ? eur(x.read.value_cents) : '<span class="muted">illisible</span>'}<small style="display:block"><a href="#" data-salv="${x.read.doc.id}" data-t="${esc(x.read.doc.title)}">${esc(x.read.doc.title)}</a></small>` : '<span class="muted">aucun bulletin</span>'}</td>
      <td>${x.flags.map((f) => `<span class="pill ${FLAG[f][0]}">${FLAG[f][1]}${f === 'identique' ? ` (${x.same_count})` : ''}</span>`).join(' ') || '<span class="pill ok">cohérent</span>'}</td>
      <td><form class="row salf" data-id="${x.employee_id}" style="gap:4px;flex-wrap:nowrap"><input name="v" inputmode="decimal" placeholder="montant" style="width:110px" value="${x.read?.value_cents != null && x.read.value_cents !== x.current_cents ? num(x.read.value_cents / 100) : ''}"><button class="small">Enregistrer</button>
        ${x.read?.value_cents != null && x.read.value_cents !== x.current_cents ? `<button type="button" class="ghost small" data-saluse="${x.employee_id}" data-v="${x.read.value_cents / 100}">Prendre le bulletin</button>` : ''}
        ${x.src ? `<button type="button" class="ghost small" data-salok="${x.employee_id}">C'est juste</button>` : ''}
        ${x.current_cents != null ? `<button type="button" class="ghost small" data-salnull="${x.employee_id}">Vider</button>` : ''}</form></td></tr>`).join('')}
    </tbody></table></div><p class="small muted">Le net estimé de la page Salariés est recalculé à partir du salaire de la fiche : il sera juste dès que le brut le sera. Sans taux de prélèvement à la source dans la fiche, « avant impôt » et net sont égaux.</p></div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const act = async (body) => { await api('POST', '/api/salaires/controle', body); toast('Enregistré'); await router(); if ($('#impbox')) salaryPanel($('#impbox')); };
  $('#salclose').addEventListener('click', () => { box.innerHTML = ''; });
  $('#salsus')?.addEventListener('click', () => { if (confirm(`Vider les ${sus.length} salaire(s) signalé(s) ? Ces fiches n'auront plus de salaire de base tant que vous ne l'aurez pas saisi.`)) act({ action: 'clear', employee_ids: sus }); });
  $('#salclear')?.addEventListener('click', () => { if (confirm(`Vider les ${auto.length} salaire(s) remplis automatiquement ? Les salaires saisis à la main ne sont pas touchés.`)) act({ action: 'clear', employee_ids: auto }); });
  box.querySelectorAll('[data-salv]').forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); previewDoc(`/api/documents/${a.dataset.salv}/file`, a.dataset.t); }));
  box.querySelectorAll('.salf').forEach((f) => f.addEventListener('submit', (ev) => { ev.preventDefault(); const v = f.v.value.trim(); if (!v) return toast('Indiquez un montant'); act({ action: 'set', employee_id: Number(f.dataset.id), value: v }); }));
  box.querySelectorAll('[data-saluse]').forEach((b) => b.addEventListener('click', () => act({ action: 'set', employee_id: Number(b.dataset.saluse), value: b.dataset.v })));
  box.querySelectorAll('[data-salok]').forEach((b) => b.addEventListener('click', () => act({ action: 'confirm', employee_id: Number(b.dataset.salok) })));
  box.querySelectorAll('[data-salnull]').forEach((b) => b.addEventListener('click', () => { if (confirm('Vider le salaire de base de cette fiche ?')) act({ action: 'clear', employee_id: Number(b.dataset.salnull) }); }));
}

/** Ce qu'il reste à faire sur les fiches : case par case, avec la raison et l'action à mener. */
async function todoPanel(box, emps, sites) {
  box.innerHTML = '<div class="card"><p class="muted">Lecture des documents des coffres-forts…</p></div>';
  const [r, ia] = await Promise.all([api('GET', '/api/employees/a-completer'), api('GET', '/api/lecture-ia').catch(() => null)]);
  const TAG = { none: ['warn', 'document manquant'], scan: ['warn', 'scan illisible'], unread: ['', 'à vérifier'], employee: ['', 'action du salarié'], check: ['', 'à confirmer'] };
  const b = r.by_reason;
  const ibanIds = r.employees.filter((e) => e.items.some((i) => i.field === 'iban_check')).map((e) => e.employee_id);
  box.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h2>Ce qu'il vous reste à faire (${r.total})</h2><button type="button" class="ghost small" id="todoclose">Fermer</button></div>
    ${r.total ? `<p class="small muted">ZotRH a d'abord relu tous les documents des coffres-forts et rempli ce qu'il a pu. Voici ce qu'il ne peut pas faire seul, et pourquoi :</p>
    <ul class="small">${b.none ? `<li><strong>${b.none} document(s) manquant(s)</strong> : rien dans le coffre-fort pour cette information. Importez le document, ou saisissez l'information.</li>` : ''}
      ${b.scan ? `<li><strong>${b.scan} scan(s) illisible(s)</strong> : le document est une photo ou un scan, sans texte lisible par la machine. Ouvrez-le (bouton « Voir ») et recopiez l'information.</li>` : ''}
      ${b.unread ? `<li><strong>${b.unread} à vérifier</strong> : le document a été lu, mais l'information n'y est pas écrite clairement.</li>` : ''}
      ${b.employee ? `<li><strong>${b.employee} action(s) du salarié</strong> : le bulletin électronique ne vient pas d'un document, le salarié doit se connecter et le confirmer.</li>` : ''}
      ${b.check ? `<li><strong>${b.check} à confirmer</strong> (IBAN lus dans un RIB, salaires lus dans un document)${ibanIds.length ? ` <button type="button" class="ghost small" id="tdibanall">J'ai vérifié les ${ibanIds.length} IBAN</button>` : ''}</li>` : ''}</ul>
    ${ia ? `<div class="alert low" id="iabox" style="display:block;margin:10px 0"><strong>Lecture des scans par l'intelligence artificielle</strong>
      <p class="small" style="margin:4px 0">Pour les documents que ZotRH ne sait pas lire (scans, photos), le document est envoyé à Claude (Anthropic, États-Unis), <strong>sans le nom du salarié</strong>. Seules les cases vides sont remplies ; un IBAN lu ainsi reste à confirmer avec le salarié avant le virement. Le registre RGPD et la note d'information des salariés le mentionnent.</p>
      ${!ia.available ? '<p class="small muted">L\'intelligence artificielle n\'est pas configurée sur ce serveur (même réglage que l\'Assistant RH).</p>' : `<label class="row small" style="gap:6px"><input type="checkbox" id="iaon" ${ia.enabled ? 'checked' : ''}> J'active la lecture des scans par l'IA pour mon entreprise</label>
      ${ia.enabled ? (ia.pending ? `<p style="margin-top:8px"><button type="button" id="iago">Faire lire les documents par l'IA (${ia.pending})</button> <small class="muted">environ 10 secondes par document ; la lecture continue toute seule jusqu'au bout</small></p>` : '<p class="small muted" style="margin-top:6px">Aucun document en attente : l\'IA a déjà lu tous les documents utiles. Ce qui reste ci-dessous est à saisir à la main ou à demander au salarié.</p>') : ''}<div id="iares"></div>`}</div>` : ''}
    <div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Information</th><th>Pourquoi</th><th>Ce qu'il faut faire</th><th></th></tr></thead><tbody>
    ${r.employees.map((e) => e.items.map((i, n) => `<tr>${n ? '<td></td>' : `<td><strong>${esc(e.employee)}</strong></td>`}<td>${esc(i.label)}</td><td><span class="pill ${TAG[i.reason][0]}">${TAG[i.reason][1]}</span></td>
      <td class="small" style="white-space:normal;max-width:520px">${esc(i.todo)}</td>
      <td><span class="slipbtns">${i.field === 'iban_check' ? `<button type="button" class="small" data-tdiban="${e.employee_id}">IBAN vérifié</button>` : ''}${i.doc ? `<button type="button" class="ghost small" data-tdv="${i.doc.id}" data-t="${esc(i.doc.title)}">Voir</button>` : ''}<button type="button" class="ghost small" data-tde="${e.employee_id}">Ouvrir la fiche</button></span></td></tr>`).join('')).join('')}
    </tbody></table></div>` : '<p>Tout est complet : il ne reste rien à faire sur les fiches des salariés en poste.</p>'}</div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('#todoclose').addEventListener('click', () => { box.innerHTML = ''; });
  const ibanOk = async (ids, how) => { for (const id of ids) await api('POST', `/api/employees/${id}/iban-confirme`, { how }); toast(`${ids.length} IBAN confirmé(s)`); todoPanel(box, emps, sites); };
  box.querySelectorAll('[data-tdiban]').forEach((x) => x.addEventListener('click', () => { if (confirm('Avez-vous vérifié cet IBAN avec le salarié (de vive voix, ou sur le RIB qu\'il vous a remis lui-même) ?')) ibanOk([Number(x.dataset.tdiban)], 'liste reste à faire'); }));
  $('#tdibanall')?.addEventListener('click', () => { if (confirm(`Confirmer les ${ibanIds.length} IBAN ? Faites-le seulement si ces RIB vous ont été remis par les salariés eux-mêmes (dossiers d'embauche). Un IBAN modifié plus tard devra de nouveau être confirmé.`)) ibanOk(ibanIds, 'confirmation groupée (RIB des dossiers)'); });
  $('#iaon')?.addEventListener('change', async (ev) => {
    if (ev.target.checked && !confirm('Activer la lecture des scans par l\'IA ? Les documents concernés (RIB, attestations, bulletins…) seront envoyés à Anthropic, sans le nom du salarié. Pensez à renvoyer la note d\'information RGPD aux salariés.')) { ev.target.checked = false; return; }
    await api('PUT', '/api/lecture-ia', { enabled: ev.target.checked }); todoPanel(box, emps, sites);
  });
  $('#iago')?.addEventListener('click', async (ev) => {
    const btn = ev.target, start = ia.pending; btn.disabled = true;
    let read = 0, errors = 0, filled = [], stop = null, reasons = [], remaining = start;
    // Passages successifs de quelques documents, jusqu'au bout ou jusqu'à une erreur générale
    for (;;) {
      btn.textContent = `Lecture en cours… ${start - remaining} / ${start} (ne fermez pas la page)`;
      let x;
      try { x = await api('POST', '/api/lecture-ia/lancer', {}); } catch (err) { stop = err.message || 'Lecture impossible'; break; }
      read += x.read; errors += x.errors; filled = filled.concat(x.filled); reasons = [...new Set(reasons.concat(x.reasons || []))];
      if (x.stop) { stop = x.stop; break; }
      if (!x.remaining || x.remaining >= remaining) { remaining = x.remaining; break; }
      remaining = x.remaining;
    }
    toast(`${read} document(s) lu(s), ${filled.length} fiche(s) complétée(s)`);
    await todoPanel(box, emps, sites);
    const res = $('#iares');
    const list = filled.map((f) => `<li><strong>${esc(f.employee)}</strong> : ${f.fields.map(esc).join(' ; ')} <small class="muted">(${esc(f.source)})</small></li>`).join('');
    if (res) res.innerHTML = `<div class="small" style="margin-top:8px">${stop ? `<div class="alert" style="display:block"><strong>Lecture arrêtée :</strong> ${esc(stop)}</div>` : ''}
      <strong>Résultat : ${read} document(s) lu(s)${errors ? `, ${errors} erreur(s)` : ''}.</strong>
      ${reasons.length && !stop ? `<ul>${reasons.map((r) => `<li class="muted">${esc(r)}</li>`).join('')}</ul>` : ''}
      ${list ? `<ul>${list}</ul>` : read ? '<p class="muted">Aucune nouvelle information trouvée dans ces documents.</p>' : ''}
      ${remaining ? `<p>Il reste ${remaining} document(s) à lire.</p>` : ''}</div>`;
  });
  box.querySelectorAll('[data-tdv]').forEach((x) => x.addEventListener('click', () => previewDoc(`/api/documents/${x.dataset.tdv}/file`, x.dataset.t)));
  box.querySelectorAll('[data-tde]').forEach((x) => x.addEventListener('click', () => employeeForm(emps.find((e) => e.id === Number(x.dataset.tde)), sites, emps)));
}

async function viewEmployees(v) {
  const admin = ME.user.role === 'admin';
  const [emps, sites] = await Promise.all([api('GET', '/api/employees'), api('GET', '/api/sites')]);
  const pay = admin ? new Map((await api('GET', '/api/remunerations').catch(() => [])).map((r) => [r.employee_id, r])) : new Map();
  const perso = admin ? await api('GET', '/api/employees-perso').catch(() => ({})) : {};
  const acc = (e) => (!e.active ? 'sorti' : e.has_account ? 'compte' : e.invited ? 'invite' : 'non_invite');
  const isOld = (e) => !e.active || Boolean(e.exit_date && e.exit_date < today());
  const cur = emps.filter((e) => !isOld(e)), old = emps.filter(isOld);
  const nameCell = (e) => `<td><strong>${pn(e)}</strong>${e.active ? '' : ' <span class="pill">sorti</span>'}${e.hors_effectif ? ' <span class="pill">hors effectif</span>' : ''}
          <span class="slipbtns">${admin ? `<button class="ghost small" data-e="${e.id}">Modifier</button>` : ''}${kebab(`<button data-t="${e.id}">Temps et compteurs</button>${admin ? `${e.active ? `<button data-out="${e.id}">Fin de contrat</button>` : ''}${e.exit_date ? `<button data-fctu="${e.id}">Signalement DSN</button>` : ''}<button data-merge="${e.id}" title="Fiche en double : fusionner avec la bonne fiche, ou supprimer si elle est vide">Fiche en double…</button>` : ''}`)}</span></td>`;
  const money = (n) => (n == null ? '—' : `${num(Math.round(n * 100) / 100)} €`);
  v.innerHTML = `<h1>Salariés</h1>${ME.user.role === 'admin' ? modeEmploi('salaries', ['<strong>Ajoutez</strong> un salarié à la main, ou importez votre tableau Excel : une ligne par personne.',
      '<strong>Complétez chaque fiche</strong> : contrat, heures, salaire de base, classification, taux de prélèvement à la source. Une fiche juste, c\'est un bulletin juste.',
      '<strong>Invitez</strong> les salariés à créer leur espace (badgeage, congés, coffre-fort) avec « Accès des salariés ».',
      'Le suivi au quotidien (intégration, matériel, entretiens, notes) se fait dans Suivi RH.']) : ''}
    ${admin ? `<div class="row" style="margin-bottom:12px"><button id="add">Ajouter un salarié</button>
      <button type="button" class="secondary" id="impbtn">Importer depuis Excel</button>
      <button type="button" class="secondary" id="dosbtn">Importer des dossiers</button>
      <button type="button" class="ghost" id="accbtn">Accès des salariés (invitations)</button>
      <button type="button" class="ghost" id="coordbtn">Coordonnées pro (saisie rapide)</button>
      <button type="button" id="todobtn">Ce qu'il me reste à faire</button>
      <button type="button" class="secondary" id="salchk">Contrôler les salaires</button>
      <button type="button" class="ghost" id="persodocbtn" title="Lit les documents déjà rangés dans les coffres-forts : bulletins, contrats, RIB, attestations de visite médicale et de mutuelle, fiches d'embauche, CV">Compléter les fiches depuis les documents</button>
      <label class="ghost-file"><input type="file" id="dsnfile" accept=".txt,.dsn,text/plain" hidden><span class="btnlike" title="Chargez le fichier DSN du mois (celui déposé sur net-entreprises par votre gestionnaire de paie) : ZotRH compare chaque salarié déclaré avec vos fiches">Comparer mes fiches avec la DSN (net-entreprises)</span></label></div>
      <div id="nombox"></div><div id="dupbox"></div><div id="impbox"></div><div id="dsnres"></div><div id="form"></div>` : ''}
    <div class="tabs" id="emptabs"><button type="button" class="btnlike small" data-tab="cur">Salariés en poste (${cur.length})</button><button type="button" class="btnlike small ghost" data-tab="old">Anciens salariés (${old.length})</button></div>
    <div class="card" id="curcard"><div class="table-wrap"><table id="emptab">
      <thead><tr class="grp"><th colspan="4">Professionnel</th><th colspan="${admin ? 8 : 5}" class="conf">Confidentiel — service RH</th></tr>
        <tr><th>Nom</th><th>Poste</th><th>Coordonnées pro</th><th>Contrat</th><th class="conf-start">Espace salarié</th>${admin ? '<th>Coordonnées perso</th>' : ''}${admin ? '<th class="num">Brut mensuel</th><th class="num">Net estimé</th>' : ''}<th>Visite méd.</th><th>Mutuelle</th><th>Bulletin</th><th>IBAN</th></tr></thead>
      <tbody>${cur.map((e) => `<tr data-emp="${e.id}" data-name="${esc(`${e.first_name} ${e.last_name} ${e.job_title || ''} ${e.department || ''}`)}" data-type="${e.contract_type}" data-status="${acc(e)}">${nameCell(e)}
        <td>${esc(e.job_title || '')}${e.site_name ? `<small class="muted" style="display:block">${esc(e.site_name)}</small>` : ''}</td>
        <td class="small">${e.phone_pro ? `<a href="tel:${esc(e.phone_pro.replace(/[^+0-9]/g, ''))}">${esc(e.phone_pro)}</a>` : ''}${e.email_pro ? `<a style="display:block" href="mailto:${esc(e.email_pro)}">${esc(e.email_pro)}</a>` : ''}${!e.phone_pro && !e.email_pro ? '<span class="muted">—</span>' : ''}</td>
        <td>${CONTRACTS[e.contract_type]}${e.end_date ? `<small class="muted" style="display:block">fin ${fr(e.end_date)}</small>` : ''}${e.weekly_hours && e.weekly_hours !== 35 ? `<small class="muted" style="display:block">${num(e.weekly_hours)} h / sem.</small>` : ''}</td>
        <td class="conf-start">${e.has_account ? '<span class="pill ok">créé</span>' : e.invited ? '<span class="pill warn">invité(e)</span>' : '<span class="pill">non invité(e)</span>'}</td>
        ${admin ? (() => { const p = perso[e.id] || {}; return `<td class="small">${p.phone ? `<a href="tel:${esc(p.phone.replace(/[^+0-9]/g, ''))}">${esc(p.phone)}</a>` : ''}${p.email ? `<a style="display:block" href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : ''}${p.city ? `<small class="muted" style="display:block">${esc(p.city)}</small>` : ''}${!p.phone && !p.email ? '<span class="pill warn">à compléter</span>' : ''}</td>`; })() : ''}
        ${admin ? (() => { const p = pay.get(e.id); return `<td class="num">${money(p?.base_brut)}${e.base_salary_src ? '<small style="display:block"><span class="pill warn" title="Lu dans un document : à vérifier avec « Contrôler les salaires »">à vérifier</span></small>' : ''}</td><td class="num">${p?.estimate ? money(p.estimate.net_paid) : '—'}${p?.estimate ? `<small class="muted" style="display:block">avant impôt ${money(p.estimate.net_before_tax)}</small>` : ''}${p?.last ? `<small class="muted" style="display:block">bulletin ${monthLabel(p.last.period)} : ${money(p.last.net_paid)}</small>` : ''}</td>`; })() : ''}
        <td>${e.medical_visit_date ? fr(e.medical_visit_date) : '<span class="pill warn">à faire</span>'}</td>
        <td>${{ adherent: '<span class="pill ok">adhérent</span>', dispense: e.mutuelle_proof ? '<span class="pill">dispense</span>' : '<span class="pill warn">dispense sans justif.</span>', a_traiter: '<span class="pill warn">à traiter</span>' }[e.mutuelle]}</td>
        <td>${e.ebulletin_optout ? '<span class="pill bad">papier</span>' : e.ebulletin_info_at ? `<span class="pill ok">électronique</span> <small class="muted">informé le ${fr(e.ebulletin_info_at)}</small>` : '<span class="pill warn">non informé</span>'}</td>
        <td>${e.has_iban ? esc(e.iban_masked) : '<span class="pill warn">manquant</span>'}</td>
</tr>`).join('')}</tbody>
    </table></div>${admin ? '<p class="notice">Net estimé : mois complet sans heures supplémentaires ni absence, calculé par le moteur officiel de l\'Urssaf avec le taux de prélèvement à la source de la fiche. Le net réel du mois figure sur le bulletin.</p>' : ''}</div>
    <div class="card" id="oldcard" hidden><p class="small muted">Salariés sortis des effectifs : leur dossier, leurs documents et leurs bulletins restent consultables (conservation légale). Ils ne comptent plus dans les alertes, le planning ni la paie du mois.</p>
    <div class="table-wrap"><table id="oldtab"><thead><tr><th>Nom</th><th>Poste</th><th>Contrat</th><th>Entrée</th><th>Sortie</th><th>Motif de départ</th>${admin ? '<th>Dernier brut</th>' : ''}</tr></thead>
      <tbody>${[...old].sort((x, y) => String(y.exit_date || y.end_date || '').localeCompare(String(x.exit_date || x.end_date || ''))).map((e) => `<tr data-emp="${e.id}" data-name="${esc(`${e.first_name} ${e.last_name} ${e.job_title || ''} ${e.department || ''} ${e.exit_reason || ''}`)}" data-type="${e.contract_type}" data-status="sorti" data-from="${e.exit_date || e.end_date || ''}">
        ${nameCell(e)}<td>${esc(e.job_title || '')}${e.site_name ? `<small class="muted" style="display:block">${esc(e.site_name)}</small>` : ''}</td>
        <td>${CONTRACTS[e.contract_type] || ''}</td><td>${e.start_date ? fr(e.start_date) : '—'}</td>
        <td>${e.exit_date || e.end_date ? `<strong>${fr(e.exit_date || e.end_date)}</strong>` : '<span class="muted">non renseignée</span>'}</td>
        <td>${esc(e.exit_reason || '—')}${e.exit_notes ? `<small class="muted" style="display:block;white-space:normal">${esc(e.exit_notes)}</small>` : ''}</td>
        ${admin ? `<td class="num">${money(pay.get(e.id)?.base_brut)}</td>` : ''}</tr>`).join('') || `<tr><td colspan="${admin ? 7 : 6}" class="muted">Aucun ancien salarié.</td></tr>`}</tbody>
    </table></div></div>`;
  tableFilters($('#emptab'), { name: 'salaries', types: CONTRACTS, typeLabel: 'Tous les contrats', statuses: { compte: 'Espace salarié créé', invite: 'Invité(e), pas encore inscrit(e)', non_invite: 'Pas encore invité(e)' }, period: false, searchLabel: 'Rechercher (nom, poste, service)…' });
  tableFilters($('#oldtab'), { name: 'anciens-salaries', types: CONTRACTS, typeLabel: 'Tous les contrats', searchLabel: 'Rechercher un ancien salarié…' });
  const showTab = (t) => {
    $('#curcard').hidden = t !== 'cur'; $('#oldcard').hidden = t !== 'old';
    v.querySelectorAll('#emptabs [data-tab]').forEach((b) => b.classList.toggle('ghost', b.dataset.tab !== t));
    try { sessionStorage.setItem('zotrh-emp-tab', t); } catch { /* stockage indisponible */ }
  };
  v.querySelectorAll('#emptabs [data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  let tab0 = 'cur'; try { tab0 = sessionStorage.getItem('zotrh-emp-tab') || 'cur'; } catch { /* stockage indisponible */ }
  showTab(old.length ? tab0 : 'cur');
  v.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => viewMyTime(v, b.dataset.t)));
  if (!admin) return;
  $('#add').addEventListener('click', () => employeeForm(null, sites, emps));
  api('GET', '/api/inscription-lien').then((l) => { if (l.pending) { const b = $('#accbtn'); b.innerHTML += ` <span class="pill warn">${l.pending} demande(s)</span>`; } }).catch(() => {});
  $('#accbtn').addEventListener('click', () => accessPanel($('#impbox'), emps));
  $('#coordbtn')?.addEventListener('click', () => coordGrid($('#impbox'), emps));
  if (admin) dupPanel($('#dupbox'), () => router());
  if (admin) namesPanel($('#nombox'));
  $('#dosbtn').addEventListener('click', () => {
    const box = $('#impbox');
    box.innerHTML = '<div class="card"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Importer des dossiers</h2><button type="button" class="ghost small" id="dosx">Fermer</button></div><div id="dospanel"></div></div>';
    box.querySelector('#dosx').addEventListener('click', () => { box.innerHTML = ''; });
    bulkImportPanel(box.querySelector('#dospanel'));
  });
  $('#todobtn')?.addEventListener('click', () => todoPanel($('#impbox'), emps, sites));
  $('#salchk')?.addEventListener('click', () => salaryPanel($('#impbox')));
  api('GET', '/api/employees/a-completer').then((r) => { if (r.total) $('#todobtn').innerHTML += ` <span class="pill warn">${r.total}</span>`; }).catch(() => {});
  $('#persodocbtn')?.addEventListener('click', async (ev) => {
    const b = ev.currentTarget; b.disabled = true; const t = b.textContent; b.textContent = 'Lecture des documents…';
    try {
      const r = await api('POST', '/api/employees/completer-depuis-documents', {});
      const box = document.createElement('div'); box.className = 'overlay';
      box.innerHTML = `<div class="card dialog"><h2>Fiches complétées depuis les documents</h2>
        ${r.moved.length ? `<p class="small"><span class="pill ok">corrigé</span> Adresse professionnelle retirée des coordonnées perso et remise en « pro » : ${r.moved.map(esc).join(', ')}.</p>` : ''}
        ${r.filled.length ? `<p class="small"><strong>${r.filled.length} fiche(s) complétée(s)</strong> à partir des documents (seules les cases vides sont remplies) :</p>
          <ul class="small">${r.filled.map((f) => `<li><strong>${esc(f.employee)}</strong> : ${f.fields.map(esc).join(', ')} <span class="muted">(lu dans « ${esc(f.source)} »)</span></li>`).join('')}</ul>
          <p class="small muted">Vérifiez-les dans la fiche de chaque salarié : une lecture automatique peut se tromper. Chaque salarié peut aussi corriger les siennes dans « Mes coordonnées ».</p>`
        : '<p class="small">Aucune nouvelle information trouvée. Seuls les documents avec du texte sont lisibles (pas les scans en image) : bulletins, contrats, RIB, attestations de visite médicale ou de mutuelle, fiche d\'embauche, CV.</p>'}
        <div class="row"><button type="button" data-x>Fermer</button></div></div>`;
      document.body.appendChild(box);
      box.querySelector('[data-x]').onclick = () => { box.remove(); router(); };
    } catch (e) { toast(e.message); } finally { b.disabled = false; b.textContent = t; }
  });
  $('#impbtn').addEventListener('click', () => {
    const box = $('#impbox');
    box.innerHTML = `<div class="card"><h2>Importer ou mettre à jour des salariés depuis Excel</h2>
      <p class="small">Une ligne par salarié. Colonnes reconnues : <strong>Nom, Prénom, Date d'entrée</strong> (obligatoires), et si vous les avez : Poste, Service, Site, Contrat (CDI, CDD, apprentissage, stage), Date de fin, Heures par semaine, Salaire brut, Matricule, Téléphone pro, E-mail pro, Motif du CDD. L'ordre des colonnes n'a pas d'importance.</p>
      <div class="row"><button type="button" class="ghost" id="imptpl">Télécharger le modèle à remplir</button>
        <label class="ghost-file"><input type="file" id="impfile" accept=".xlsx,.csv,text/csv" hidden><span class="btnlike">Choisir mon fichier (.xlsx ou .csv)</span></label>
        <button type="button" class="ghost" id="impx">Fermer</button></div>
      <p class="small"><strong>Pour mettre à jour les fiches</strong> : importez simplement votre tableau à jour, même avec seulement quelques colonnes (ex. Nom, Prénom, Poste, Téléphone). Seules les colonnes remplies sont prises en compte : rien n'est effacé, et vous voyez <strong>chaque changement (ancienne valeur → nouvelle)</strong> avant d'enregistrer.</p>
      <p class="small muted">Un salarié déjà présent est reconnu par son matricule (s'il est dans le fichier), sinon par son nom et son prénom : il est mis à jour au lieu d'être créé en double. Les colonnes que ZotRH ne connaît pas sont gardées dans une note du dossier de chaque salarié.</p>
      <p class="small"><strong>Ensuite, les documents</strong> (contrats, visites médicales, mutuelle, droit à l'image…) : <a href="#/suivi" id="todocs">importez tous les PDF d'un coup</a>. Chacun est rangé chez le bon salarié d'après le nom du fichier, et la fiche se complète (date de visite, mutuelle, droit à l'image).</p><div id="impres"></div></div>`;
    box.scrollIntoView({ behavior: 'smooth' });
    $('#impx').addEventListener('click', () => { box.innerHTML = ''; });
    $('#todocs').addEventListener('click', () => { SUIVI_TAB = 'import'; });
    $('#imptpl').addEventListener('click', () => download('/api/employees/import/template.csv', 'modele-import-salaries.csv').catch((e) => toast(e.message)));
    $('#impfile').addEventListener('change', async (ev) => {
      const f = ev.target.files[0]; if (!f) return;
      try {
        const r = await fetch('/api/employees/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
        const p = await r.json(); if (!r.ok) throw new Error(p.error);
        $('#impres').innerHTML = `<div class="alert info">${p.summary.create} à créer, ${p.summary.update} à mettre à jour${p.summary.unchanged ? `, ${p.summary.unchanged} déjà à jour` : ''}${p.summary.skipped ? `, <strong>${p.summary.skipped} ignoré(s)</strong> : la raison est indiquée sur chaque ligne` : ''}.
            <small>Colonnes reconnues : ${p.columns.map((c) => `${esc(c.field)} ← « ${esc(c.header)} »`).join(' · ')}${p.ignored_columns.length ? `<br>Autres colonnes (${p.ignored_columns.map((h) => `« ${esc(h)} »`).join(', ')}) : rien n'est perdu, elles sont conservées dans une note du dossier de chaque salarié (Suivi RH).` : ''}</small></div>
          <div class="table-wrap"><table class="imp-table"><thead><tr><th>Salarié</th><th>Action</th><th>Ce qui change / à savoir</th><th>Poste</th><th>Contrat</th><th>Entrée</th></tr></thead><tbody>
          ${p.rows.map((x) => `<tr><td>${pn(x)}</td><td><span class="pill ${x.action === 'ignoré' ? 'bad' : x.action === 'créé' ? 'ok' : x.action === 'inchangé' ? 'muted' : 'warn'}">${esc(x.action)}</span></td>
            <td>${(x.changes || []).map((c) => `<small style="display:block"><strong>${esc(c.label)}</strong> : <s class="muted">${esc(c.before)}</s> → ${esc(c.after)}</small>`).join('')}${[...x.errors.map((e) => `<small class="bad-t" style="display:block">${esc(e)}</small>`), ...x.warnings.map((w) => `<small class="warn-t" style="display:block">${esc(w)}</small>`)].join('') || ((x.changes || []).length ? '' : '<small class="muted">—</small>')}</td>
            <td>${esc(x.job_title || '')}</td><td>${esc(CONTRACTS[x.contract_type] || '')}</td><td>${fr(x.start_date)}</td></tr>`).join('')}</tbody></table></div>
          ${p.summary.create + p.summary.update ? `<button type="button" id="impgo">Enregistrer ${p.summary.create + p.summary.update} salarié(s)</button>` : '<p class="small">Corrigez le fichier puis rechargez-le.</p>'}`;
        $('#impgo')?.addEventListener('click', async () => { try { const x = await api('POST', `/api/employees/import/${p.token}/apply`); toast(`${x.created} salarié(s) créé(s), ${x.updated} mis à jour`); router(); } catch (e) { toast(e.message); } });
      } catch (e) { toast(e.message); } finally { ev.target.value = ''; }
    });
  });
  $('#dsnfile').addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    try {
      const r = await fetch('/api/dsn/check', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: await f.text() });
      const data = await r.json(); if (!r.ok) throw new Error(data.error);
      showDsn(data);
    } catch (e) { toast(e.message); } finally { ev.target.value = ''; }
  });
  function showDsn(data) {
    const d = data.declaration, withIssues = data.rows.filter((r) => r.issues.length);
    $('#dsnres').innerHTML = `<div class="card"><h2>Contrôle DSN — ${esc(d.month || '')}, établissement ${esc(d.nic || '?')} (${esc(d.type || '')})</h2>
      <p class="small muted">Logiciel : ${esc(d.software || '?')} · convention ${esc(d.idcc || '?')} · ${data.rows.length} salarié(s) déclaré(s), ${withIssues.length} avec écart. Le fichier n'est pas conservé.</p>
      ${data.warnings.map((w) => `<div class="alert high">${esc(w)}</div>`).join('')}
      ${data.rows.length ? `<div class="table-wrap"><table><thead><tr><th></th><th>Salarié (DSN)</th><th>Contrat DSN</th><th>Écarts avec ZotRH</th></tr></thead><tbody>
      ${data.rows.map((r, i) => `<tr><td>${r.fix ? `<input type="checkbox" data-fix="${i}" checked style="width:auto">` : ''}</td>
        <td><strong>${esc(r.name)}</strong><small class="muted" style="display:block">matricule ${esc(r.matricule || '—')}</small></td>
        <td>${esc(r.dsn.contract_type)}<small class="muted" style="display:block">${fr(r.dsn.start_date || '')}${r.dsn.end_date ? ` → ${fr(r.dsn.end_date)}` : ''}</small></td>
        <td style="white-space:normal">${r.issues.length ? r.issues.map((x) => `<div>• ${esc(x)}</div>`).join('') : '<span class="pill ok">conforme</span>'}</td></tr>`).join('')}
      </tbody></table></div>
      ${data.rows.some((r) => r.fix) ? '<button id="dsnapply">Appliquer les corrections cochées</button>' : ''}` : '<p class="muted">DSN « néant » : aucun salarié déclaré sur cet établissement.</p>'}
      <p class="notice">Les salariés « absents de ZotRH » sont à créer à la main. Une sortie déclarée passe le salarié en « sorti ». Vérifiez toujours un écart avant de l'appliquer : c'est peut-être la DSN qu'il faut faire corriger par votre gestionnaire de paie.</p></div>`;
    $('#dsnapply')?.addEventListener('click', async () => {
      const updates = [...document.querySelectorAll('[data-fix]:checked')].map((c) => data.rows[Number(c.dataset.fix)]).map((r) => ({ employee_id: r.employee_id, fix: r.fix }));
      try { const r = await api('POST', '/api/dsn/apply', { updates }); toast(`${r.updated} fiche(s) mise(s) à jour`); router(); } catch (e) { toast(e.message); }
    });
  }
  v.querySelectorAll('[data-e]').forEach((b) => b.addEventListener('click', () => employeeForm(emps.find((e) => e.id === Number(b.dataset.e)), sites, emps)));
  v.querySelectorAll('[data-out]').forEach((b) => b.addEventListener('click', () => sortieDialog(emps.find((e) => e.id === Number(b.dataset.out)))));
  v.querySelectorAll('[data-merge]').forEach((b) => b.addEventListener('click', () => {
    const e = emps.find((x) => x.id === Number(b.dataset.merge));
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Fiche en double : ${pn(e)}</h2>
      <p class="small">Cette fiche n'est pas la bonne ? Choisissez la fiche à <strong>garder</strong> : tout ce qui est rattaché à celle-ci (documents, pointages, congés, suivi, compte de connexion) y est transféré, puis cette fiche disparaît.</p>
      <label>Fiche à garder<select id="mgsel"><option value="">— Choisir —</option>${emps.filter((x) => x.id !== e.id).sort((a, c) => a.last_name.localeCompare(c.last_name, 'fr')).map((x) => `<option value="${x.id}">${pn(x)}${x.job_title ? ` — ${esc(x.job_title)}` : ''}</option>`).join('')}</select></label>
      <div class="row"><button type="button" id="mggo">Fusionner dans la fiche choisie</button><button type="button" class="ghost" id="mgx">Annuler</button></div>
      <hr><p class="small muted">Fiche créée par erreur et vide (aucun document, bulletin ni pointage) ?</p><button type="button" class="ghost danger-t small" id="mgdel">Supprimer cette fiche</button></div>`;
    document.body.appendChild(box);
    box.querySelector('#mgx').addEventListener('click', () => box.remove());
    box.querySelector('#mggo').addEventListener('click', async () => {
      const keep = Number(box.querySelector('#mgsel').value); if (!keep) { toast('Choisissez la fiche à garder'); return; }
      if (!confirm('Fusionner ? Cette fiche disparaît, ses données passent sur la fiche gardée.')) return;
      try { await api('POST', '/api/employees/fusion', { keep_id: keep, drop_id: e.id }); box.remove(); toast('Fiches fusionnées'); DIR = null; ME = null; router(); } catch (err) { toast(err.message); }
    });
    box.querySelector('#mgdel').addEventListener('click', async () => {
      if (!confirm('Supprimer définitivement cette fiche vide ?')) return;
      try { await api('DELETE', `/api/employees/${e.id}/fiche`); box.remove(); toast('Fiche supprimée'); DIR = null; router(); } catch (err) { toast(err.message); }
    });
  }));
  v.querySelectorAll('[data-fctu]').forEach((b) => b.addEventListener('click', () => fctuDialog(Number(b.dataset.fctu))));
}

/** Fin de contrat : motif et date, solde de tout compte calculé (modifiable), puis documents et démarches. */
async function sortieDialog(e) {
  const motifs = await api('GET', '/api/sortie/motifs');
  const box = document.createElement('div'); box.className = 'overlay';
  const defMotif = e.contract_type === 'CDD' ? 'fin_cdd' : e.contract_type === 'APPRENTISSAGE' ? 'fin_apprentissage' : 'demission';
  box.innerHTML = `<div class="card dialog wide"><div class="row" style="justify-content:space-between"><h2 style="margin:0">Fin de contrat — ${pn(e)}</h2><button type="button" class="ghost small" id="sox">Fermer</button></div>
    <p class="small muted">${esc(CONTRACTS[e.contract_type] || '')} depuis le ${fr(e.start_date)} · solde de congés : ${num(e.leave_balance_days || 0)} j ouvrables</p>
    <form id="sof" class="grid"><label>Motif<select name="motif">${Object.entries(motifs).map(([k, l]) => `<option value="${k}" ${k === defMotif ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label>Dernier jour du contrat<input type="date" name="exit_date" required value="${esc(e.end_date || today())}"></label>
      <label>Préavis non effectué, payé (mois)<input type="number" name="notice_months_paid" min="0" max="6" step="0.5" value="0"></label>
      ${e.contract_type === 'CDD' ? '<label>Taux de l\'indemnité de fin de CDD (%)<input type="number" name="precarite_rate" min="0" max="20" step="0.5" value="10"></label>' : ''}
      <div><button type="submit">Calculer le solde de tout compte</button></div></form>
    <div id="sores"></div></div>`;
  document.body.appendChild(box);
  box.querySelector('#sox').addEventListener('click', () => { box.remove(); router(); });
  onSubmit(box.querySelector('#sof'), async (d) => {
    const s = await api('POST', `/api/sortie/${e.id}/preview`, d);
    const out = box.querySelector('#sores');
    out.innerHTML = `<h3>Solde de tout compte — ${esc(s.motif)}</h3>
      <p class="small muted">Ancienneté : ${num(Math.floor(s.seniority_months / 12))} an(s) et ${num(Math.round(s.seniority_months % 12))} mois${s.legal_notice_months != null ? ` · préavis légal : ${s.legal_notice_months} mois (la convention peut prévoir plus)` : ''}</p>
      ${s.warnings.map((w) => `<div class="alert medium">${esc(w)}</div>`).join('')}
      <div class="table-wrap"><table><thead><tr><th>Indemnité</th><th>Calcul</th><th class="num">Montant (€, modifiable)</th></tr></thead><tbody>
      ${s.lines.map((l, i) => `<tr><td><strong>${esc(l.label)}</strong></td><td class="small" style="white-space:normal">${esc(l.detail)}</td><td class="num"><input data-sl="${i}" inputmode="decimal" value="${l.amount.toFixed(2)}" style="width:120px;text-align:right"></td></tr>`).join('') || '<tr><td colspan="3" class="muted">Aucune indemnité de fin de contrat pour ce motif.</td></tr>'}</tbody></table></div>
      <p class="small">S'ajoutent le salaire du dernier mois et les éléments habituels, calculés sur le bulletin du mois de sortie.</p>
      <button type="button" id="sogo">Valider la fin de contrat</button>
      <p class="notice">Valider : les indemnités sont reportées sur le dernier bulletin (Préparation de la paie), le solde de congés est remis à zéro, le certificat de travail et le reçu pour solde de tout compte (à signer) sont déposés dans son coffre-fort, le matériel passe « à restituer » et les accès « à fermer ».</p>`;
    out.querySelector('#sogo').addEventListener('click', async () => {
      if (!confirm(`Valider la fin de contrat de ${e.first_name} ${e.last_name} au ${fr(d.exit_date)} ?`)) return;
      const lines = s.lines.map((l, i) => ({ ...l, amount: Number(String(out.querySelector(`[data-sl="${i}"]`).value).replace(',', '.').replace(/\s/g, '')) }));
      try {
        const r = await api('POST', `/api/sortie/${e.id}/apply`, { ...d, lines });
        out.innerHTML = `<div class="alert info">Fin de contrat enregistrée.</div><h3>Démarches</h3>
          ${r.checklist.map((c) => `<div class="small" style="margin:4px 0">${c.done ? '<span class="pill ok">fait</span>' : '<span class="pill warn">à faire</span>'} ${esc(c.text)}</div>`).join('')}
          <div class="row" style="margin-top:10px"><button type="button" id="sofctu">Préparer le signalement DSN de fin de contrat</button><a class="btnlike ghost" href="#/variables">Préparation de la paie ›</a><a class="btnlike ghost" href="#/coffre">Coffre-fort ›</a><a class="btnlike ghost" href="#/materiel">Matériel ›</a></div>`;
        box.querySelector('#sof').remove();
        out.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => box.remove()));
        out.querySelector('#sofctu').addEventListener('click', () => { box.remove(); fctuDialog(e.id); });
      } catch (err) { toast(err.message); }
    });
  });
}

/** Signalement de fin de contrat (FCTU) : vérification des données, puis fichier DSN à contrôler et déposer. */
async function fctuDialog(employeeId) {
  let d;
  try { d = await api('GET', `/api/dsn/fctu/${employeeId}`); } catch (err) { toast(err.message); return; }
  const box = document.createElement('div'); box.className = 'overlay';
  const total = d.months.reduce((a, m) => a + m.brut, 0);
  box.innerHTML = `<div class="card dialog wide"><div class="row" style="justify-content:space-between"><h2>Signalement de fin de contrat — ${esc(d.employee)}</h2><button type="button" class="ghost small" id="fcx">Fermer</button></div>
    <p class="small">Ce signalement en DSN produit l'<strong>attestation employeur</strong> pour France Travail. À déposer sur net-entreprises dès la fin du contrat.</p>
    ${!d.has_reference ? '<div class="alert medium">Importez d\'abord votre dernière DSN (DSN de référence) dans Paie › DSN : elle fournit l\'établissement, les organismes et l\'identité du salarié.</div>' : ''}
    ${!d.has_identity ? '<div class="alert low">Si le salarié n\'est pas dans la DSN de référence, complétez son « Identité pour la DSN » dans sa fiche.</div>' : ''}
    <form id="fcf"><div class="grid">
      <label>Fin du contrat<input value="${fr(d.exit_date)}" disabled></label>
      <label>Code du motif de rupture<input name="motif_code" value="${esc(d.motif_code)}" pattern="[0-9]{3}" maxlength="3" required><small class="muted">proposé d'après le motif enregistré, à vérifier dans le cahier technique DSN</small></label>
      <label>Date de notification (lettre, convention…)<input type="date" name="notification_date" data-allow-empty="1"></label>
      <label>Dernier jour travaillé et payé<input type="date" name="last_worked" value="${d.exit_date}"></label>
      <label>Préavis<select name="notice_type">${Object.entries(d.notice_types).map(([k, l]) => `<option value="${k}" ${k === '90' ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label>Début du préavis<input type="date" name="notice_start" data-allow-empty="1"></label>
      <label>Fin du préavis<input type="date" name="notice_end" data-allow-empty="1"></label>
    </div>
    <h3>Salaires repris (12 derniers mois)</h3>
    <div class="table-wrap"><table><thead><tr><th>Mois</th><th class="num">Brut</th><th class="num">Heures</th></tr></thead><tbody>
      ${d.months.map((m) => `<tr><td>${monthLabel(m.period)}</td><td class="num">${euros(Math.round(m.brut * 100))}</td><td class="num">${m.hours != null ? num(m.hours) : '—'}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Aucun bulletin dans ZotRH</td></tr>'}</tbody>
      <tfoot><tr><th>Total</th><th class="num">${euros(Math.round(total * 100))}</th><th></th></tr></tfoot></table></div>
    ${d.months.length < 12 ? `<p class="small warn-t">${d.months.length} mois dans ZotRH : les salaires des mois précédents (ancien logiciel ou cabinet) sont à compléter lors du dépôt.</p>` : ''}
    <div class="row"><button type="submit">Créer le fichier de test</button></div></form>
    <div id="fcres"></div>
    <p class="notice">Avant tout dépôt réel : contrôlez le fichier avec DSN-VAL (gratuit, net-entreprises), puis déposez-le en mode test. Si vous passez encore par un cabinet, transmettez-lui plutôt ces informations.</p></div>`;
  document.body.appendChild(box);
  box.querySelector('#fcx').addEventListener('click', () => box.remove());
  onSubmit(box.querySelector('#fcf'), async (x) => {
    const r = await api('POST', `/api/dsn/fctu/${employeeId}`, { ...x, test: true });
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.text], { type: 'text/plain' })); a.download = r.filename; a.click();
    box.querySelector('#fcres').innerHTML = `<div class="alert info">Fichier « ${esc(r.filename)} » téléchargé.</div>${[...r.form, ...r.warnings].map((w) => `<div class="small warn-t">${ICO.alert} ${esc(w)}</div>`).join('')}`;
  });
}

/** DPAE : informations prêtes à recopier sur le site officiel, puis suivi (date, numéro, accusé de réception). */
async function dpaeCard(box, empId) {
  const d = await api('GET', `/api/employees/${empId}/dpae`);
  const st = d.status;
  const groups = [...new Set(d.fields.map((x) => x.group))];
  box.innerHTML = `<div class="row" style="justify-content:space-between"><h2 style="margin:0">Déclaration préalable à l'embauche (DPAE)</h2>
      ${st.done_at ? `<span class="pill ok">faite le ${fr(st.done_at)}${st.reference ? ` · n° ${esc(st.reference)}` : ''}</span>` : d.late ? '<span class="pill bad">en retard</span>' : `<span class="pill warn">à faire avant le ${fr(d.due)}</span>`}</div>
    <p class="small">À faire entre le <strong>${fr(d.earliest)}</strong> (8 jours avant) et la prise de poste le <strong>${fr(d.due)}</strong>. ZotRH ne peut pas l'envoyer à votre place : recopiez ces informations sur le site officiel (bouton « Copier »), puis enregistrez ici la date et le numéro.</p>
    ${groups.map((g) => `<h3>${esc(g)}</h3><div class="dpae">${d.fields.filter((x) => x.group === g).map((x) => `<div class="dpae-f ${x.missing ? 'miss' : ''}"><small class="muted">${esc(x.label)}</small>
      <span>${x.missing ? `<em class="warn-t">à compléter</em>${x.hint ? ` <small class="muted">(${esc(x.hint)})</small>` : ''}` : esc(x.value)}</span>${x.missing ? '' : `<button type="button" class="linkbtn" data-dcopy="${esc(x.value)}">Copier</button>`}</div>`).join('')}</div>`).join('')}
    <form id="dpf" class="grid" style="margin-top:10px"><label>Heure d'embauche<input type="time" name="hour" value="${esc(d.fields.find((x) => x.label === 'Heure d\'embauche')?.value || '')}" data-allow-empty="1"></label>
      <label>Service de santé au travail (entreprise)<input name="health_service" maxlength="160" value="${esc(d.fields.find((x) => /santé au travail/.test(x.label))?.value || '')}" data-allow-empty="1"></label>
      <div><button type="submit" class="ghost">Enregistrer</button></div></form>
    <div class="row" style="margin:8px 0">${d.links.map((l) => `<a class="btnlike" href="${esc(l.url)}" target="_blank" rel="noopener">Ouvrir ${esc(l.label)} ›</a>`).join('')}</div>
    <form id="dpd" class="grid"><label>DPAE faite le<input type="date" name="done_at" max="${today()}" value="${esc(st.done_at || '')}" data-allow-empty="1"></label>
      <label>N° de la DPAE (accusé de réception)<input name="reference" maxlength="40" value="${esc(st.reference || '')}" data-allow-empty="1"></label>
      <div><button type="submit">Enregistrer la DPAE</button></div></form>
    <div class="row"><label class="ghost-file"><input type="file" id="dpacc" accept="application/pdf,image/jpeg,image/png" hidden><span class="btnlike ghost small">${st.document_id ? 'Remplacer' : 'Déposer'} l'accusé de réception</span></label>
      ${st.document_id ? '<span class="small muted">Accusé rangé dans le coffre-fort, dossier « Embauche ».</span>' : ''}</div>`;
  box.querySelectorAll('[data-dcopy]').forEach((b) => b.addEventListener('click', async () => { try { await navigator.clipboard.writeText(b.dataset.dcopy); toast('Copié'); } catch { toast(b.dataset.dcopy); } }));
  onSubmit(box.querySelector('#dpf'), async (x) => { await api('PUT', `/api/employees/${empId}/dpae`, { hour: x.hour || '', health_service: x.health_service || '' }); toast('Enregistré'); dpaeCard(box, empId); });
  onSubmit(box.querySelector('#dpd'), async (x) => { await api('PUT', `/api/employees/${empId}/dpae`, { done_at: x.done_at || '', reference: x.reference || '' }); toast('DPAE enregistrée'); dpaeCard(box, empId); });
  box.querySelector('#dpacc').addEventListener('change', async (ev) => {
    const file = ev.target.files[0]; if (!file) return;
    try { const r = await fetch(`/api/employees/${empId}/dpae/accuse`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file }); if (!r.ok) throw new Error((await r.json()).error); toast('Accusé de réception rangé'); dpaeCard(box, empId); } catch (e) { toast(e.message); }
  });
}
function dpaeDialog(empId, onClose) {
  const box = document.createElement('div'); box.className = 'overlay';
  box.innerHTML = '<div class="card dialog wide"><div class="row" style="justify-content:flex-end"><button type="button" class="ghost small" id="dpx">Fermer</button></div><div id="dpin"></div></div>';
  document.body.appendChild(box);
  box.querySelector('#dpx').addEventListener('click', () => { box.remove(); if (onClose) onClose(); });
  dpaeCard(box.querySelector('#dpin'), empId);
}

function employeeForm(e, sites, emps = []) {
  const x = e || { contract_type: 'CDI', weekly_hours: 35, mutuelle: 'a_traiter', active: 1, contact_visibility: 'all' };
  const f = $('#form');
  f.innerHTML = `<div class="card"><h2>${e ? 'Modifier' : 'Nouveau salarié'}</h2><form id="ef">
    <fieldset class="efs"><legend>Identité et poste</legend><div class="grid">
      <label>Prénom<input name="first_name" required value="${esc(x.first_name)}"></label>
      <label>Nom<input name="last_name" required value="${esc(x.last_name)}"></label>
      <label>Matricule de paie<input name="matricule" value="${esc(x.matricule)}" placeholder="ex. 000020"></label>
      <label>Intitulé de poste<input name="job_title" value="${esc(x.job_title)}"></label>
      <label>Service<input name="department" value="${esc(x.department)}"></label>
      <label>Site<select name="site_id" data-allow-empty="1"><option value="">—</option>${sites.map((s) => `<option value="${s.id}" ${s.id === x.site_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
      <label>Responsable (organigramme)<select name="manager_id" data-allow-empty="1"><option value="">— Aucun (haut de l'organigramme) —</option>${emps.filter((m) => m.active && m.id !== e?.id).map((m) => `<option value="${m.id}" ${m.id === x.manager_id ? 'selected' : ''}>${pn(m)}</option>`).join('')}</select></label>
    </div></fieldset>
    <fieldset class="efs"><legend>Contrat et temps de travail</legend><div class="grid">
      <label>Contrat<select name="contract_type">${Object.entries(CONTRACTS).map(([k, l]) => `<option value="${k}" ${k === x.contract_type ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Motif du CDD<input name="cdd_reason" value="${esc(x.cdd_reason)}" placeholder="Remplacement de…, accroissement temporaire…"></label>
      <label>Date d'entrée<input type="date" name="start_date" required value="${esc(x.start_date)}"></label>
      <label>Date de fin (CDD, apprentissage, stage)<input type="date" name="end_date" value="${esc(x.end_date)}" data-allow-empty="1"></label>
      <label>Heures hebdomadaires<input type="number" step="0.5" name="weekly_hours" value="${esc(x.weekly_hours)}"></label>
      <label>Classification (convention)<input name="classification" value="${esc(x.classification)}" placeholder="ex. E1, D1…" data-allow-empty="1"></label>
    </div><div class="row small"><label><input type="checkbox" name="cadre" ${x.cadre ? 'checked' : ''} style="width:auto"> Statut cadre</label></div></fieldset>
    <fieldset class="efs pro"><legend>Coordonnées professionnelles <small>visibles des collègues (annuaire, organigramme)</small></legend><div class="grid">
      <label>Téléphone professionnel<input name="phone_pro" value="${esc(x.phone_pro)}" data-allow-empty="1"></label>
      <label>E-mail professionnel<input type="email" name="email_pro" value="${esc(x.email_pro)}" data-allow-empty="1"></label>
    </div></fieldset>
    <fieldset class="efs conf"><legend>Rémunération et banque <small>confidentiel : administrateur uniquement</small></legend><div class="grid">
      <label>Salaire de base brut mensuel (€) — gratification pour un stagiaire<input name="base_salary" inputmode="decimal" value="${x.base_salary_cents != null ? (x.base_salary_cents / 100).toFixed(2) : ''}" data-allow-empty="1" placeholder="ex. 2092,47"></label>
      <label>Taux de prélèvement à la source (%)<input type="number" step="0.1" min="0" max="43" name="pas_rate" value="${x.pas_rate ?? ''}" data-allow-empty="1" placeholder="vide = taux neutre"></label>
      <label>IBAN ${e?.has_iban ? `(actuel : ${esc(e.iban_masked)})` : ''}<input name="iban" placeholder="${e?.has_iban ? 'Laisser vide pour conserver' : 'FR76…'}" autocomplete="off"></label>
      <label>BIC<input name="bic" value="${esc(x.bic)}"></label>
    </div><div class="row small"><label><input type="checkbox" name="ebulletin_optout" ${x.ebulletin_optout ? 'checked' : ''} style="width:auto"> Refuse le bulletin électronique (remise papier)</label></div></fieldset>
    <fieldset class="efs conf"><legend>Santé, mutuelle et congés <small>confidentiel : administrateur uniquement</small></legend><div class="grid">
      <label>Visite médicale (date)<input type="date" name="medical_visit_date" value="${esc(x.medical_visit_date)}" data-allow-empty="1"></label>
      <label>Mutuelle<select name="mutuelle">${['a_traiter', 'adherent', 'dispense'].map((m) => `<option value="${m}" ${m === x.mutuelle ? 'selected' : ''}>${{ a_traiter: 'À traiter', adherent: 'Adhérent', dispense: 'Dispense' }[m]}</option>`).join('')}</select></label>
      <label>Solde CP (j ouvrables)<input type="number" step="0.5" name="leave_balance_days" value="${esc(x.leave_balance_days ?? 0)}"></label>
    </div>
    <details class="small" ${x.cp_ref_start ? 'open' : ''}><summary><strong>Reprise des congés payés</strong> <span class="muted">pour comparer maintien de salaire et règle du dixième</span></summary><div class="grid">
      <label>Période de référence<select name="cp_ref_start" data-allow-empty="1"><option value="">—</option>${(() => { const y = Number(today().slice(0, 4)), out = []; for (let k = y; k >= y - 2; k--) out.push(`${k - 1}-06-01`, `${k}-06-01`); return [...new Set(out)].sort().reverse(); })().map((d) => `<option value="${d}" ${d === x.cp_ref_start ? 'selected' : ''}>du 01/06/${d.slice(0, 4)} au 31/05/${Number(d.slice(0, 4)) + 1}</option>`).join('')}</select></label>
      <label>Salaire brut de cette période (€)<input name="cp_ref_gross" inputmode="decimal" value="${x.cp_ref_gross_cents != null ? (x.cp_ref_gross_cents / 100).toFixed(2) : ''}" data-allow-empty="1" placeholder="cumul brut des bulletins"></label>
      <label>Congés acquis sur cette période (j)<input type="number" step="0.5" min="0" max="60" name="cp_ref_days" value="${x.cp_ref_days ?? ''}" data-allow-empty="1" placeholder="ex. 30"></label>
    </div><p class="muted">Les montants figurent sur le bulletin de mai du cabinet (cumul brut et congés acquis N-1). Une fois une période complète faite dans ZotRH, ce n'est plus nécessaire.</p></details>
    <div class="row small"><label><input type="checkbox" name="mutuelle_proof" ${x.mutuelle_proof ? 'checked' : ''} style="width:auto"> Justificatif de dispense reçu</label><label><input type="checkbox" name="sst_trained" ${x.sst_trained ? 'checked' : ''} style="width:auto"> Formé SST</label></div></fieldset>
    ${e ? `<fieldset class="efs"><legend>Statut</legend><div class="row small"><label><input type="checkbox" name="active" ${x.active ? 'checked' : ''} style="width:auto"> En poste</label><label title="Par exemple la fiche créée pour un administrateur qui n'est pas salarié de la structure"><input type="checkbox" name="hors_effectif" ${x.hors_effectif ? 'checked' : ''} style="width:auto"> Hors effectif (masqué de l'organigramme, de l'annuaire et du planning)</label></div></fieldset>` : ''}
    <p class="small muted">Les informations personnelles (n° de sécurité sociale, date de naissance, adresse, contacts personnels) sont dans « Identité pour la DSN » et le dossier de Suivi RH : chiffrées et réservées au service RH, jamais visibles des collègues.</p>
    <div class="row"><button type="submit">Enregistrer</button><button type="button" class="ghost" id="cancel">Fermer</button></div>
  </form>
  ${e && ME.user.role === 'admin' ? '<div id="persobox" class="efs conf" style="margin-top:12px"></div><div id="dsnid"></div>' : ''}
  ${e ? `<p class="small muted">${e.has_account ? 'Espace salarié créé.' : e.invited ? 'Invitation envoyée, en attente.' : 'Pas encore d\'espace salarié : invitez la personne quand votre espace sera prêt, avec le bouton « Accès des salariés ».'}</p>` : ''}</div>`;
  f.scrollIntoView({ behavior: 'smooth' });
  $('#cancel').addEventListener('click', () => { f.innerHTML = ''; });
  onSubmit($('#ef'), async (d) => {
    if (d.site_id === '') d.site_id = null; else if (d.site_id) d.site_id = Number(d.site_id);
    if (d.manager_id === '') d.manager_id = null; else if (d.manager_id) d.manager_id = Number(d.manager_id);
    if (d.base_salary !== undefined) d.base_salary = String(d.base_salary).replace(/\s/g, '').replace(',', '.');
    await api(e ? 'PUT' : 'POST', e ? `/api/employees/${e.id}` : '/api/employees', d);
    toast('Salarié enregistré'); router();
  });
  if ($('#dsnid')) dsnIdentity($('#dsnid'), e);
  if ($('#persobox')) (async () => {
    const box = $('#persobox'), p = await api('GET', `/api/employees/${e.id}/perso`).catch(() => ({}));
    box.innerHTML = `<details ${p.email || p.phone ? '' : 'open'}><summary><strong>Coordonnées personnelles</strong> <small class="muted">confidentiel : service RH et salarié uniquement</small>${p.email && p.phone && p.city ? ' <span class="pill ok">complètes</span>' : ' <span class="pill warn">à compléter</span>'}</summary>
      <p class="small muted">Le salarié peut les saisir et les corriger lui-même dans « Mes coordonnées ». ${p.note ? `Ancienne note : « ${esc(p.note)} »` : ''}</p>
      <form id="ppf" class="grid">${persoFields(p)}<div><button type="submit">Enregistrer</button></div></form></details>`;
    onSubmit($('#ppf'), async (d) => { await api('PUT', `/api/employees/${e.id}/perso`, d); toast('Coordonnées personnelles enregistrées'); });
  })();
  // Rôle administrateur : proposé au seul créateur de l'espace, dans la limite prévue
  api('GET', '/api/admins').then((a) => { if (!a.can_grant || a.admins.filter((x) => !x.owner).length >= a.max) f.querySelectorAll('[data-admin-opt]').forEach((o) => o.remove()); }).catch(() => f.querySelectorAll('[data-admin-opt]').forEach((o) => o.remove()));
  if (e && e.contract_type !== 'STAGE') { f.insertAdjacentHTML('beforeend', '<div class="card" id="dpaebox"></div>'); dpaeCard($('#dpaebox'), e.id); }
  if ($('#af')) onSubmit($('#af'), async (d) => { await api('POST', `/api/employees/${e.id}/account`, d); toast('Accès créé'); router(); });
  if ($('#ivf')) onSubmit($('#ivf'), async (d) => {
    const r = await api('POST', `/api/employees/${e.id}/invite`, d);
    const msg = `Bonjour ${r.first_name}, voici le lien pour créer votre espace ZotRH (valable ${r.expires_days} jours) : ${r.url}`;
    if (r.emailed) toast(`Invitation envoyée par e-mail à ${r.email}`); else if (r.email_error) toast(`E-mail non envoyé (${r.email_error}) : transmettez le lien`);
    $('#ivres').innerHTML = `<div class="alert info"><strong>${r.emailed ? 'Invitation envoyée par e-mail' : 'Lien d\'invitation créé'}</strong>${r.email ? ` pour ${esc(r.email)}` : ''}, valable ${r.expires_days} jours. Le salarié choisira lui-même ${r.email ? '' : 'son adresse de connexion et '}son mot de passe.
      <div class="calurl"><input readonly value="${esc(r.url)}" id="ivurl"><button type="button" id="ivcopy">Copier</button></div>
      <div class="row small"><a href="mailto:${encodeURIComponent(r.email || '')}?subject=${encodeURIComponent('Votre espace ZotRH')}&body=${encodeURIComponent(msg)}">Envoyer par e-mail</a>
      <a href="sms:?&body=${encodeURIComponent(msg)}">Envoyer par SMS</a><a href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a></div></div>`;
    $('#ivcopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.url); toast('Lien copié'); } catch { $('#ivurl').select(); } });
  });
}

/** Accès des salariés : invitations envoyées quand l'administrateur le décide, séparément de la création des fiches. */
function accessPanel(box, emps) {
  // Toutes les fiches en poste, y compris « hors effectif » (ex. dirigeant ou administratrice qui veut aussi son espace salarié)
  const list = emps.filter((e) => e.active).sort((a, b) => `${a.last_name} ${a.first_name}`.localeCompare(`${b.last_name} ${b.first_name}`, 'fr'));
  const mine = (e) => ME.employee?.id === e.id;
  const state = (e) => (e.has_account ? '<span class="pill ok">espace créé</span>' : e.invited ? '<span class="pill warn">invitation en attente</span>' : '<span class="pill">pas encore invité(e)</span>');
  box.innerHTML = `<div class="card"><h2>Accès des salariés</h2>
    <p class="small">Créer une fiche n'envoie rien au salarié. Quand votre espace est prêt (sites, règles, documents), créez ici son lien d'invitation et transmettez-le par e-mail, SMS ou WhatsApp. Le lien est valable 7 jours ; le salarié y choisit son mot de passe${''} et son adresse de connexion, que personne ne verra.</p>
    <p class="small muted">${list.filter((e) => e.has_account).length} espace(s) créé(s) · ${list.filter((e) => e.invited && !e.has_account).length} invitation(s) en attente · ${list.filter((e) => !e.invited && !e.has_account).length} pas encore invité(s)</p>
    <div class="table-wrap"><table id="acctab"><thead><tr><th>Salarié</th><th>Espace salarié</th><th>Inviter</th></tr></thead><tbody>
    ${list.map((e) => `<tr data-emp="${e.id}" data-name="${esc(`${e.first_name} ${e.last_name} ${e.job_title || ''}`)}" data-status="${e.has_account ? 'compte' : e.invited ? 'invite' : 'non_invite'}"><td><strong>${pn(e)}</strong>${e.hors_effectif ? ' <span class="pill">hors effectif</span>' : ''}<small class="muted" style="display:block">${esc(e.job_title || '')}</small></td><td>${mine(e) ? '<span class="pill ok">votre compte d\'administration</span>' : state(e)}</td>
      <td style="white-space:normal">${mine(e) ? '<p class="small" style="margin:0">C\'est votre fiche, reliée à votre compte d\'administration. Pour avoir aussi votre espace salarié avec votre adresse personnelle :</p><button type="button" class="small" data-sep="1">Créer mon compte salarié personnel</button><div class="acres"></div>' : e.has_account ? '<span class="muted small">—</span>' : `<form class="row acf" data-id="${e.id}"><input type="email" name="email" placeholder="E-mail (envoi automatique)" style="width:200px;margin:0">
        <select name="role" style="width:auto;margin:0"><option value="employee">Salarié</option><option value="manager">Responsable d'équipe</option><option value="admin" data-admin-opt>Administrateur RH</option></select>
        <button type="submit" class="small">${e.invited ? 'Nouveau lien' : 'Créer le lien'}</button></form><div class="acres"></div>`}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Aucun salarié.</td></tr>'}</tbody></table></div>
    <button type="button" class="ghost" id="accx">Fermer</button></div>`;
  box.insertAdjacentHTML('afterbegin', '<div class="card" id="teamlink"></div><div id="signreqs"></div>');
  tableFilters(box.querySelector('#acctab'), { name: 'acces', statuses: { non_invite: 'Pas encore invité(e)', invite: 'Invitation en attente', compte: 'Espace créé' }, period: false, searchLabel: 'Rechercher un salarié…' });
  box.querySelector('[data-sep]')?.addEventListener('click', async (ev) => {
    try {
      const r = await api('POST', '/api/me/separate'), out = ev.target.nextElementSibling;
      out.innerHTML = `<p class="small">Ouvrez ce lien (valable ${r.expires_days} jours), de préférence dans une fenêtre de navigation privée, et choisissez votre adresse personnelle :</p><div class="calurl"><input readonly value="${esc(r.url)}"><button type="button" class="small">Copier</button></div>`;
      out.querySelector('button').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.url); toast('Lien copié'); } catch { out.querySelector('input').select(); } });
    } catch (e) { toast(e.message); }
  });
  teamSignup(box, emps);
  box.scrollIntoView({ behavior: 'smooth' });
  box.querySelector('#accx').addEventListener('click', () => { box.innerHTML = ''; });
  api('GET', '/api/admins').then((a) => { if (!a.can_grant || a.admins.filter((x) => !x.owner).length >= a.max) box.querySelectorAll('[data-admin-opt]').forEach((o) => o.remove()); }).catch(() => box.querySelectorAll('[data-admin-opt]').forEach((o) => o.remove()));
  box.querySelectorAll('.acf').forEach((f) => onSubmit(f, async (d) => {
    const r = await api('POST', `/api/employees/${f.dataset.id}/invite`, d);
    const msg = `Bonjour ${r.first_name}, voici le lien pour créer votre espace ZotRH (valable ${r.expires_days} jours) : ${r.url}`;
    const out = f.nextElementSibling;
    out.innerHTML = `${r.emailed ? `<div class="alert ok small">Invitation envoyée par e-mail à <strong>${esc(r.email)}</strong>.</div>` : r.email_error ? `<div class="alert medium small">E-mail non envoyé : ${esc(r.email_error)}</div>` : ''}
      <form class="row ivmail" style="margin:4px 0"><input type="email" name="email" required placeholder="Adresse e-mail du salarié" value="${esc(r.email || '')}" style="width:220px;margin:0"><button type="submit" class="small">${r.emailed ? 'Renvoyer par e-mail' : 'Envoyer par e-mail'}</button></form>
      <div class="calurl"><input readonly value="${esc(r.url)}"><button type="button" class="small">Copier</button></div>
      <div class="row small"><a href="mailto:${encodeURIComponent(r.email || '')}?subject=${encodeURIComponent('Votre espace ZotRH')}&body=${encodeURIComponent(msg)}">E-mail</a>
      <a href="sms:?&body=${encodeURIComponent(msg)}">SMS</a><a href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a></div>`;
    out.querySelector('.calurl button').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.url); toast('Lien copié'); } catch { out.querySelector('.calurl input').select(); } });
    onSubmit(out.querySelector('.ivmail'), async (m) => { const x = await api('POST', `/api/employees/${f.dataset.id}/invite/email`, { email: m.email, url: r.url }); toast(`Invitation envoyée à ${x.email}`); });
    toast(r.emailed ? `Invitation envoyée par e-mail à ${r.email}` : 'Lien d\'invitation créé');
  }));
}

/** Lien d'inscription de l'équipe (chacun crée son compte avec son identifiant personnel) et demandes à valider. */
async function teamSignup(box, emps) {
  const lbox = box.querySelector('#teamlink'), rbox = box.querySelector('#signreqs');
  const drawLink = (l) => {
    const msg = l.url ? `Bonjour, voici le lien pour créer votre espace salarié ZotRH avec votre adresse e-mail personnelle : ${l.url}` : '';
    lbox.innerHTML = `<h2>Inscription libre de l'équipe</h2>
      <p class="small">Un seul lien pour toute l'équipe : chaque salarié crée lui-même son compte avec <strong>son e-mail personnel</strong> et son mot de passe, et saisit ses coordonnées personnelles (adresse, téléphone, personne à prévenir). Vous validez ensuite chaque demande en la rattachant à la bonne fiche : personne n'accède à rien sans votre accord.</p>
      ${l.url ? `<div class="calurl"><input readonly value="${esc(l.url)}"><button type="button" class="small" id="tlcopy">Copier</button></div>
        <div class="row small"><a href="sms:?&body=${encodeURIComponent(msg)}">Envoyer par SMS</a><a href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a><a href="mailto:?subject=${encodeURIComponent('Votre espace salarié ZotRH')}&body=${encodeURIComponent(msg)}">E-mail</a>
        <button type="button" class="ghost small" id="tlnew">Changer le lien</button><button type="button" class="ghost small" id="tloff">Désactiver</button></div>
        <p class="small muted">« Changer le lien » rend l'ancien inutilisable (par exemple s'il a circulé hors de l'équipe).</p>`
    : '<button type="button" id="tlnew">Créer le lien d\'inscription</button>'}`;
    lbox.querySelector('#tlcopy')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(l.url); toast('Lien copié'); } catch { lbox.querySelector('input').select(); } });
    lbox.querySelector('#tlnew').addEventListener('click', async () => { if (l.url && !confirm("L'ancien lien ne fonctionnera plus. Continuer ?")) return; try { drawLink(await api('POST', '/api/inscription-lien', { action: 'create' })); } catch (e) { toast(e.message); } });
    lbox.querySelector('#tloff')?.addEventListener('click', async () => { try { drawLink(await api('POST', '/api/inscription-lien', { action: 'disable' })); } catch (e) { toast(e.message); } });
  };
  drawLink(await api('GET', '/api/inscription-lien'));
  const reqs = await api('GET', '/api/inscriptions');
  const pending = reqs.filter((r) => r.status === 'pending'), done = reqs.filter((r) => r.status !== 'pending');
  const free = emps.filter((e) => e.active && !e.has_account && !e.hors_effectif).sort((a, b) => a.last_name.localeCompare(b.last_name));
  rbox.innerHTML = pending.length || done.length ? `<div class="card"><h2>Demandes d'accès (${pending.length} à valider)</h2>
    ${pending.map((r) => `<div class="alert low"><div><strong>${pn(r)}</strong> <small class="muted">née / né le ${fr(r.birth_date)} · ${esc(r.email)} · ${esc(r.phone)}${r.city ? ` · ${esc(r.city)}` : ''} · demande du ${fr(r.created_at.slice(0, 10))}</small></div>
      <form class="row sgf" data-id="${r.id}" style="margin-top:6px"><select name="employee_id" style="width:auto;flex:1;margin:0"><option value="">Nouvelle fiche (nouveau salarié)</option>${free.map((e) => `<option value="${e.id}" ${e.id === r.suggestion ? 'selected' : ''}>Fiche existante : ${pn(e)}${e.job_title ? ` (${esc(e.job_title)})` : ''}</option>`).join('')}</select>
        <label class="sgnew small" ${r.suggestion ? 'hidden' : ''}>Entrée le <input type="date" name="start_date" value="${today()}" style="width:auto;margin:0"></label>
        <button type="submit" class="small">Valider</button><button type="button" class="ghost small" data-sgno="${r.id}">Refuser</button></form>
      ${r.suggestion ? '<small class="muted">Fiche trouvée d\'après le nom : vérifiez avant de valider.</small>' : '<small class="warn-t">Aucune fiche à ce nom : choisissez la bonne fiche dans la liste, ou créez-en une.</small>'}</div>`).join('') || '<p class="muted small">Aucune demande en attente.</p>'}
    ${done.length ? `<details class="small"><summary>Traitées ces 30 derniers jours (${done.length})</summary>${done.map((r) => `<div class="absent"><span>${pn(r)} · ${esc(r.email)}</span><span>${r.status === 'approved' ? '<span class="pill ok">validée</span>' : '<span class="pill">refusée</span>'}</span></div>`).join('')}</details>` : ''}</div>` : '';
  rbox.querySelectorAll('.sgf').forEach((f) => {
    const sync = () => { f.querySelector('.sgnew').hidden = Boolean(f.employee_id.value); };
    f.employee_id.addEventListener('change', sync);
    onSubmit(f, async (d) => {
      const r = await api('POST', `/api/inscriptions/${f.dataset.id}/valider`, { employee_id: d.employee_id ? Number(d.employee_id) : null, start_date: d.start_date });
      toast(r.emailed ? 'Accès ouvert : le salarié a été prévenu par e-mail' : 'Accès ouvert : prévenez le salarié qu\'il peut se connecter');
      DIR = null; router();
    });
  });
  rbox.querySelectorAll('[data-sgno]').forEach((b) => b.addEventListener('click', async () => {
    const reason = prompt('Refuser cette demande ? Motif (facultatif, pour votre historique) :'); if (reason === null) return;
    try { await api('POST', `/api/inscriptions/${b.dataset.sgno}/refuser`, { reason }); toast('Demande refusée'); teamSignup(box, emps); } catch (e) { toast(e.message); }
  }));
}

// Identité DSN d'un salarié (nouvel embauché absent de la DSN de référence)
async function dsnIdentity(box, e) {
  const d = await api('GET', `/api/employees/${e.id}/dsn-identity`);
  const id = d.identity || {};
  const status = d.source === 'zotrh' ? '<span class="pill ok">saisie dans ZotRH</span>' : d.source === 'reference' ? '<span class="pill ok">reprise de la DSN de référence</span>' : '<span class="pill warn">à compléter pour la DSN</span>';
  box.innerHTML = `<details ${d.source ? '' : 'open'}><summary><strong>Identité pour la DSN</strong> ${status}</summary>
    <p class="small muted">Obligatoire pour déclarer un nouvel embauché. Ces données sont chiffrées et réservées au service RH. ${d.source === 'reference' ? 'Ce salarié figure déjà dans la DSN de référence : rien à saisir, sauf changement.' : ''}</p>
    <form id="idf" class="grid">
      <label>NIR (n° de sécurité sociale, avec la clé)<input name="nir" required inputmode="numeric" autocomplete="off" value="${esc(id.nir || '')}" placeholder="2 95 01 97 411 001 23"></label>
      <label>Sexe<select name="sex"><option value="F" ${id.sex === 'F' ? 'selected' : ''}>F</option><option value="M" ${id.sex === 'M' ? 'selected' : ''}>M</option></select></label>
      <label>Nom de naissance<input name="birth_name" value="${esc(id.birth_name || e.last_name)}"></label>
      <label>Nom d'usage<input name="usage_name" value="${esc(id.usage_name || '')}" data-allow-empty="1"></label>
      <label>Prénoms (état civil)<input name="first_names" value="${esc(id.first_names || e.first_name)}"></label>
      <label>Date de naissance<input type="date" name="birth_date" required value="${esc(id.birth_date || e.birth_date || '')}"></label>
      <label>Commune de naissance<input name="birth_place" required value="${esc(id.birth_place || '')}"></label>
      <label>Pays de naissance (code)<input name="birth_country" value="${esc(id.birth_country || 'FR')}" maxlength="2"></label>
      <label style="grid-column:1/-1">Adresse<input name="address" required value="${esc(id.address || '')}"></label>
      <label>Code postal<input name="postcode" required value="${esc(id.postcode || '')}"></label>
      <label>Ville<input name="city" required value="${esc(id.city || '')}"></label>
      <div><button type="submit">Enregistrer l'identité DSN</button></div></form></details>`;
  onSubmit($('#idf'), async (x) => { await api('PUT', `/api/employees/${e.id}/dsn-identity`, x); toast('Identité DSN enregistrée'); dsnIdentity(box, e); });
}

// ---------------- Variables de paie ----------------
function currentPeriod() {
  const d = today(); const endDay = ME.company.period_end_day;
  const [y, m, day] = d.split('-').map(Number);
  if (day <= endDay) return d.slice(0, 7);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

async function viewVariables(v, period = currentPeriod()) {
  if ((NAV_ROLE || ME.user.role) === 'admin') return viewPrepaPaie(v, period);
  return viewVariablesTable(v, period);
}

// Aide sur les éléments de paie : traitement social et fiscal, calcul selon l'unité
const TREAT_SHORT = { brut: 'soumis (brut)', aen: 'avantage en nature', retenue_brut: 'retenue sur le brut', frais: 'non soumis (net)', km: 'frais km (net)', tr: 'titres-restaurant', retenue_net: 'retenue sur le net', info: 'information' };
const TREAT_HELP = {
  brut: "Ajouté au salaire brut : soumis aux cotisations sociales, à la CSG-CRDS et à l'impôt sur le revenu. Il augmente aussi le net imposable.",
  aen: "Avantage fourni par l'entreprise (véhicule, logement, repas, téléphone…) : sa valeur est ajoutée au brut pour les cotisations et l'impôt, puis retirée du net, puisque le salarié l'a déjà reçu.",
  retenue_brut: 'Diminue le salaire brut, donc les cotisations (ex. absence non rémunérée).',
  frais: "Remboursement de dépenses engagées pour le travail : ni cotisations ni impôt dans les limites fixées par l'Urssaf, ajouté au net. Gardez les justificatifs.",
  km: "Kilomètres déclarés × tarif au km de l'entreprise, ajouté au net. Exonéré jusqu'au barème kilométrique fiscal.",
  tr: 'Titres-restaurant : la part payée par le salarié est retenue sur le net (la part employeur est exonérée dans la limite Urssaf).',
  retenue_net: 'Retiré du net à payer, sans effet sur les cotisations (acompte déjà versé, saisie sur salaire…).',
  info: 'Simple information pour le gestionnaire de paie, sans calcul.',
};
const UNIT_HELP = { '€': 'montant en euros', h: 'heures × taux horaire du salarié × majoration', nb: 'nombre × valeur unitaire', km: 'kilomètres × tarif au km', j: 'jours (information)', abo: "prix de l'abonnement × part prise en charge" };
function ppHelp(K, cats) {
  const items = Object.values(K).filter((k) => k.code !== 'commentaire');
  const groups = {};
  for (const k of items) (groups[k.cat || 'info'] = groups[k.cat || 'info'] || []).push(k);
  return `<p class="small">Chaque élément saisi dans « Détail / ajouter » suit un <strong>traitement</strong>, qui décide s'il est soumis aux cotisations et à l'impôt :</p>
    <ul class="small">${Object.entries(TREAT_HELP).filter(([t]) => items.some((k) => k.treatment === t)).map(([t, h]) => `<li><strong>${esc(TREAT_SHORT[t])}</strong> : ${esc(h)}</li>`).join('')}</ul>
    ${Object.entries(groups).map(([c, list]) => `<h3>${esc((cats || {})[c] || c)}</h3><div class="table-wrap"><table><thead><tr><th>Élément</th><th>Traitement</th><th>Saisie</th><th>À savoir</th></tr></thead><tbody>
      ${list.map((k) => `<tr><td>${esc(k.label)}</td><td class="small">${esc(TREAT_SHORT[k.treatment] || '')}</td><td class="small">${esc(UNIT_HELP[k.unit] || '')}${k.rate_pct != null && k.unit === 'h' ? ` (${num(k.rate_pct)} %)` : ''}</td><td class="small">${esc(k.note || '')}</td></tr>`).join('')}</tbody></table></div>`).join('')}
    <p class="small muted">Les plafonds d'exonération changent chaque année : en cas de doute, vérifiez sur urssaf.fr ou auprès de votre gestionnaire de paie. Les éléments proposés se règlent dans « Éléments de paie de l'entreprise » ci-dessous.</p>`;
}

// ---------------- Préparation de la paie : contrôler, compléter, valider, transmettre ----------------
let PP_FILTER = 'all';
async function viewPrepaPaie(v, period) {
  const d = await api('GET', `/api/varsuivi/${period}`);
  const K = d.kinds, sent = ['sent', 'received'].includes(d.status);
  const blocking = d.rows.filter((r) => r.blockers.some((b) => b.level === 'bad'));
  const checked = d.rows.filter((r) => r.checked).length;
  const mode = d.payroll_mode || 'zotrh';
  const M = {
    zotrh: { step: ['Bulletins', 'calcul et validation dans ZotRH'], send: 'Figer le mois et passer aux bulletins', resend: 'Mettre à jour (rectificatif)', sent: 'Figé', received: 'Bulletins validés', file: 'Télécharger le récapitulatif', receivedBtn: 'Bulletins validés' },
    gestionnaire: { step: ['Transmettre', 'au gestionnaire de paie'], send: 'Transmettre au gestionnaire de paie', resend: 'Transmettre le rectificatif', sent: 'Transmis', received: 'Bulletins reçus', file: 'Télécharger le fichier transmis', receivedBtn: 'Bulletins reçus' },
    urssaf: { step: ['Saisir dans le TTS', 'récapitulatif par salarié'], send: 'Figer le mois et télécharger le récapitulatif TTS', resend: 'Nouveau récapitulatif (rectificatif)', sent: 'Récapitulatif prêt', received: 'Bulletins reçus de l\'Urssaf', file: 'Télécharger le récapitulatif TTS', receivedBtn: 'Bulletins reçus' },
  }[mode];
  const statusLabel = { open: 'En cours', verified: 'Vérifié', sent: M.sent, received: M.received };
  const steps = [['Contrôler', 'points bloquants et écarts'], ['Compléter', 'primes, frais, commentaires'], ['Valider', 'chaque salarié puis le mois'], M.step];
  const stepIdx = d.status === 'open' ? (blocking.length ? 0 : checked < d.rows.length ? 2 : 2) : d.status === 'verified' ? 3 : 4;
  const fmt = (i) => (K[i.kind].unit === '€' || K[i.kind].unit === 'abo' ? `${num(i.value)} €` : K[i.kind].unit ? `${num(i.value)} ${K[i.kind].unit}` : '');
  const rows = d.rows.filter((r) => PP_FILTER === 'all' || (PP_FILTER === 'todo' ? !r.checked : PP_FILTER === 'block' ? r.blockers.some((b) => b.level === 'bad') : r.items.length));
  const delta = (r) => (r.delta_hours == null || Math.abs(r.delta_hours) < 0.01 ? '' : `<small class="${Math.abs(r.delta_hours) >= 10 ? 'warn-t' : 'muted'}" title="Mois précédent : ${num(r.prev_hours)} h">${r.delta_hours > 0 ? '▲' : '▼'} ${num(Math.abs(r.delta_hours))} h</small>`);
  const abs = (r) => [['cp_days', 'CP'], ['maladie_days', 'maladie'], ['sans_solde_days', 'sans solde'], ['recup_days', 'récup.'], ['autre_days', 'autre']].filter(([k]) => r[k]).map(([k, l]) => `${num(r[k])} j ${l}`).join(' · ') || '—';
  const rcc = d.overtime_mode === 'rcc';
  v.innerHTML = `<h1>Préparation de la paie</h1>
    <div class="card pp-head"><div class="row" style="justify-content:space-between">
      <div class="row"><label style="margin:0">Mois<input type="month" id="per" value="${period}" style="width:auto"></label>
        <span class="muted small">Période du ${fr(d.start)} au ${fr(d.end)} · à transmettre avant le ${d.cutoff_day}</span></div>
      <span class="pp-status st-${d.status}">${esc(statusLabel[d.status])}${d.version > 1 ? ` · rectificatif n°${d.version - 1}` : ''}</span></div>
      <ol class="pp-steps">${steps.map(([t, s], i) => `<li class="${i < stepIdx ? 'done' : i === stepIdx ? 'now' : ''}"><b>${i < stepIdx ? '✓' : i + 1}</b><span><strong>${t}</strong><small>${s}</small></span></li>`).join('')}</ol>
      <div class="row pp-actions">
        ${d.status === 'open' ? `<button type="button" id="ppverify" ${checked < d.rows.length ? 'class="ghost"' : ''}>Valider le mois${checked < d.rows.length ? ` (${checked}/${d.rows.length} vérifiés)` : ''}</button>` : ''}
        ${d.status === 'verified' ? `<button type="button" id="ppsend">${M.send}</button><button type="button" class="ghost" id="ppreopen">Rouvrir</button>` : ''}
        ${sent && d.changed_since_sent ? `<button type="button" id="ppsend">${M.resend}</button>` : ''}
        ${sent && mode === 'zotrh' ? '<a class="btnlike" href="#/paie">Calculer les bulletins ›</a>' : ''}
        ${sent && mode !== 'zotrh' ? '<a class="btnlike ghost" href="#/coffre">Déposer les bulletins reçus ›</a>' : ''}
        ${d.status === 'sent' ? `<button type="button" class="ghost" id="ppreceived">${M.receivedBtn}</button>` : ''}
        ${sent ? `<button type="button" class="ghost" id="ppfile">${M.file}</button><span class="small muted">${esc(M.sent)} le ${dateTime(d.sent_at)}${d.received_at ? ` · ${esc(M.received.toLowerCase())} le ${dateTime(d.received_at)}` : ''}</span>` : ''}
      </div>
      ${sent && d.changed_since_sent ? '<div class="alert medium">Des éléments ont changé depuis la transmission : envoyez le rectificatif à votre gestionnaire.</div>' : ''}
      ${sent && !d.changed_since_sent ? '<p class="small muted">Mois transmis. Toute modification (élément ajouté, badgeage corrigé) créera un rectificatif à renvoyer.</p>' : ''}</div>
    <div class="grid pp-kpis">
      <div class="card"><div class="muted small">Salariés vérifiés</div><div class="kpi">${checked}<small>/${d.rows.length}</small></div></div>
      <div class="card"><div class="muted small">Points bloquants</div><div class="kpi" style="color:${blocking.length ? 'var(--danger)' : 'var(--ok)'}">${blocking.length}</div></div>
      <div class="card"><div class="muted small">Éléments ajoutés</div><div class="kpi">${d.rows.reduce((a, r) => a + r.items.length, 0)}</div></div>
      <div class="card"><div class="muted small">Primes du mois</div><div class="kpi">${num(d.rows.reduce((a, r) => a + r.items.filter((i) => i.kind === 'prime').reduce((s, i) => s + i.value, 0), 0))} €</div></div>
    </div>
    <div class="card"><div class="row" style="justify-content:space-between">
      <div class="tabs" style="margin:0">${[['all', 'Tous'], ['todo', 'À vérifier'], ['block', 'Bloquants'], ['items', 'Avec éléments']].map(([k, l]) => `<button type="button" class="btnlike small ${PP_FILTER === k ? '' : 'ghost'}" data-ppf="${k}">${l}</button>`).join('')}</div>
      <button type="button" class="ghost small" id="ppall">Tout cocher comme vérifié</button></div>
      <div class="table-wrap"><table class="pp-table" id="pptab"><thead><tr><th>Vérifié</th><th>Salarié</th><th class="num">Heures</th><th class="num">${rcc ? 'Repos acquis' : 'HS 25 / 50 %'}</th><th>Absences</th><th>Éléments ajoutés</th><th>À contrôler</th><th></th></tr></thead><tbody>
      ${rows.map((r) => `<tr class="${r.checked ? 'ok-row' : ''}" data-emp="${r.employee_id}" data-type="${esc(r.contract_type || '')}" data-name="${esc(r.name)}"><td><input type="checkbox" data-ppc="${r.employee_id}" ${r.checked ? 'checked' : ''} style="width:auto"></td>
        <td><strong>${esc(r.name)}</strong><small class="muted" style="display:block">${CONTRACTS[r.contract_type] || ''}${r.matricule ? ` · ${esc(r.matricule)}` : ''}</small></td>
        <td class="num">${num(r.hours_worked)} h ${delta(r)}</td>
        <td class="num">${rcc ? `${num(r.rcc_credit_hours)} h` : `${num(r.overtime_25)} / ${num(r.overtime_50)}`}${r.complementary ? `<small class="muted" style="display:block">compl. ${num(r.complementary)} h</small>` : ''}${r.holiday_hours ? '<small class="warn-t" style="display:block">férié travaillé</small>' : ''}</td>
        <td class="small">${abs(r)}</td>
        <td class="small">${r.items.map((i) => `<span class="pp-item ${i.after_sent ? 'new' : ''}" title="${esc(i.comment || '')}">${i.kind === 'commentaire' ? `${ICO.chat} commentaire` : esc(i.label)} ${fmt(i)}</span>`).join('') || '<span class="muted">—</span>'}</td>
        <td class="small">${r.blockers.map((b) => `<span class="pill ${b.level}">${esc(b.text)}</span>`).join(' ') || '<span class="pill ok">rien à signaler</span>'}</td>
        <td><button type="button" class="ghost small" data-ppd="${r.employee_id}">Détail / ajouter</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted">Aucun salarié pour ce filtre.</td></tr>'}</tbody></table></div>
      <p class="notice">Heures, heures sup, absences et CP sont calculés automatiquement à partir du badgeage, du planning et des congés validés. ${mode === 'zotrh' ? 'Primes, frais, frais kilométriques, avantages en nature, titres-restaurant et acomptes ajoutés ici sont repris dans les bulletins (réglez la valeur du titre-restaurant et le tarif au km dans les paramètres de paie). Une absence se saisit dans Congés et absences ; les heures particulières sont à reporter dans le détail du bulletin.' : mode === 'urssaf' ? 'Le récapitulatif contient une fiche par salarié (heures, absences avec leurs dates, primes) à recopier dans le TTS / TESE de l\'Urssaf.' : 'Tout part dans le fichier transmis au gestionnaire (Excel ou Openpaye).'} Mode de paie : Paramètres › « Comment est faite votre paie ? ».</p></div>
    <div class="card"><details><summary><strong>Aide : comprendre les primes et éléments variables</strong> <small class="muted">ce qui est soumis, ce qui ne l'est pas, comment c'est calculé</small></summary>
      ${ppHelp(K, d.categories)}</details></div>
    <div class="card"><details id="pphist"><summary><strong>Historique des éléments versés</strong> <small class="muted">primes, frais, acomptes… sur 24 mois, par salarié</small></summary><div id="pphistbox"><p class="muted small">Chargement…</p></div></details></div>
    <div class="card"><details id="ppcat"><summary><strong>Éléments de paie de l'entreprise</strong> <small class="muted">primes, avantages, indemnités, retenues : activez ceux qui vous concernent</small></summary><div id="ppcatbox"><p class="muted small">Chargement…</p></div></details></div>
    <div class="card"><details><summary><strong>Exports et réglages</strong> <small class="muted">fichier Excel (CSV), Openpaye, CP acquis</small></summary><div id="ppexports"></div></details></div>
    ${d.history.length ? `<div class="card"><h2>Historique</h2><div class="table-wrap"><table><thead><tr><th>Mois</th><th>Statut</th><th>Transmis le</th><th></th></tr></thead><tbody>
      ${d.history.map((h) => `<tr><td>${monthLabel(h.period)}</td><td><span class="pp-status st-${h.status}">${esc(d.statuses[h.status])}</span>${h.version > 1 ? ` <small class="muted">${h.version - 1} rectificatif(s)</small>` : ''}</td><td>${h.sent_at ? dateTime(h.sent_at) : '—'}</td>
        <td>${h.version ? `<button type="button" class="ghost small" data-pph="${h.period}">Fichier</button>` : ''}<button type="button" class="ghost small" data-ppgo="${h.period}">Ouvrir</button></td></tr>`).join('')}</tbody></table></div></div>` : ''}`;
  const re = () => viewPrepaPaie(v, period);
  $('#per').addEventListener('change', (e) => viewPrepaPaie(v, e.target.value));
  v.querySelectorAll('[data-ppf]').forEach((b) => b.addEventListener('click', () => { PP_FILTER = b.dataset.ppf; re(); }));
  v.querySelectorAll('[data-ppc]').forEach((c) => c.addEventListener('change', async () => {
    const r = d.rows.find((x) => x.employee_id === Number(c.dataset.ppc));
    if (c.checked && r.blockers.some((b) => b.level === 'bad') && !confirm(`${r.name} a encore des points bloquants. Cocher quand même comme vérifié ?`)) { c.checked = false; return; }
    await api('PUT', `/api/varsuivi/${period}/check`, { employee_id: r.employee_id, checked: c.checked }); re();
  }));
  $('#ppall').addEventListener('click', async () => {
    const todo = d.rows.filter((r) => !r.checked && !r.blockers.some((b) => b.level === 'bad'));
    for (const r of todo) await api('PUT', `/api/varsuivi/${period}/check`, { employee_id: r.employee_id, checked: true });
    toast(`${todo.length} salarié(s) cochés${blocking.length ? ` · ${blocking.length} avec points bloquants laissés de côté` : ''}`); re();
  });
  $('#ppverify')?.addEventListener('click', async () => {
    if (checked < d.rows.length && !confirm(`${d.rows.length - checked} salarié(s) ne sont pas cochés comme vérifiés. Valider le mois quand même ?`)) return;
    await api('POST', `/api/varsuivi/${period}/status`, { status: 'verified' }); toast('Mois validé : prêt à transmettre'); re();
  });
  $('#ppreopen')?.addEventListener('click', async () => { await api('POST', `/api/varsuivi/${period}/status`, { status: 'open' }); re(); });
  $('#ppreceived')?.addEventListener('click', async () => { await api('POST', `/api/varsuivi/${period}/status`, { status: 'received' }); toast('Noté : bulletins reçus'); re(); });
  $('#ppsend')?.addEventListener('click', async () => {
    if (!confirm(sent ? `${M.resend} ?` : `${M.send} ?`)) return;
    try { const r = await api('POST', `/api/varsuivi/${period}/send`); await download(`/api/varsuivi/${period}/file`, `variables-${period}.xlsx`); toast(r.rectificatif ? 'Rectificatif prêt : envoyez-le à votre gestionnaire' : 'Fichier prêt : envoyez-le à votre gestionnaire'); re(); } catch (e) { toast(e.message); }
  });
  $('#ppfile')?.addEventListener('click', () => download(`/api/varsuivi/${period}/file`, `variables-${period}.xlsx`).catch((e) => toast(e.message)));
  v.querySelectorAll('[data-pph]').forEach((b) => b.addEventListener('click', () => download(`/api/varsuivi/${b.dataset.pph}/file`, 'variables.xlsx').catch((e) => toast(e.message))));
  v.querySelectorAll('[data-ppgo]').forEach((b) => b.addEventListener('click', () => viewPrepaPaie(v, b.dataset.ppgo)));
  v.querySelectorAll('[data-ppd]').forEach((b) => b.addEventListener('click', () => ppDetail(v, period, d, Number(b.dataset.ppd))));
  tableFilters($('#pptab'), { name: 'prepa-paie', types: CONTRACTS, typeLabel: 'Tous les contrats', period: false });
  $('#pphist').addEventListener('toggle', async (ev) => {
    if (!ev.target.open || $('#pphistbox').dataset.done) return;
    $('#pphistbox').dataset.done = '1';
    const h = await api('GET', '/api/varsuivi/historique/elements');
    const unit = (i) => (i.unit === '€' || i.unit === 'abo' ? `${num(i.value)} €` : i.unit ? `${num(i.value)} ${i.unit}` : '');
    $('#pphistbox').innerHTML = `<div class="table-wrap"><table id="pphtab"><thead><tr><th>Salarié</th><th>Mois</th><th>Élément</th><th>Libellé</th><th class="num">Valeur</th><th>Traitement</th><th>Commentaire</th></tr></thead><tbody>
      ${h.map((i) => `<tr data-emp="${i.employee_id}" data-type="${esc(i.kind)}" data-from="${i.period}-01" data-to="${i.period}-28" data-name="${esc(`${i.last_name} ${i.first_name}`)}">
        <td>${pn(i)}${i.active ? '' : ' <span class="pill">sorti</span>'}</td><td>${monthLabel(i.period)}</td><td>${esc(i.kind_label)}</td><td>${esc(i.label)}</td>
        <td class="num">${unit(i)}</td><td class="small">${esc(TREAT_SHORT[i.treatment] || '')}</td><td class="small">${esc(i.comment || '')}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Aucun élément saisi sur les 24 derniers mois.</td></tr>'}</tbody></table></div>`;
    tableFilters($('#pphtab'), { name: 'prepa-historique', types: Object.fromEntries([...new Map(h.map((i) => [i.kind, i.kind_label]))]), typeLabel: 'Tous les éléments' });
  });
  ppExports($('#ppexports'), period, re);
  $('#ppcat').addEventListener('toggle', () => { if ($('#ppcat').open) payItemsPanel($('#ppcatbox'), re); }, { once: true });
}

/** Catalogue des éléments de paie : activer, régler (taux, montant unitaire), créer ses propres éléments. */
async function payItemsPanel(box, after) {
  const d = await api('GET', '/api/payitems');
  const T = d.treatments, C = d.categories;
  const UNIT = { '€': 'montant en €', h: 'heures', nb: 'nombre', km: 'kilomètres', j: 'jours' };
  const UNIT_ALL = { ...UNIT, abo: "prix de l'abonnement en €" };
  const row = (it) => `<label class="pi-row ${it.enabled ? 'on' : ''}"><input type="checkbox" data-pi="${esc(it.code)}" ${it.enabled ? 'checked' : ''}>
    <span class="pi-main"><strong>${esc(it.label)}</strong>${it.custom ? ' <span class="pill">créé par vous</span>' : ''}<small class="muted">${esc(T[it.treatment])}${it.unit ? ` · saisie en ${UNIT_ALL[it.unit]}` : ''}${it.note ? ` · ${esc(it.note)}` : ''}</small></span>
    ${it.unit === 'abo' ? `<span class="pi-param">prise en charge <input type="number" min="50" max="100" data-rate="${esc(it.code)}" value="${it.rate_pct ?? 50}"> %</span>` : ''}
    ${it.unit === 'h' && it.treatment !== 'info' ? `<span class="pi-param">majoration <input type="number" min="0" max="300" data-rate="${esc(it.code)}" value="${it.rate_pct ?? ''}"> %</span>` : ''}
    ${it.unit === 'nb' && it.treatment !== 'tr' ? `<span class="pi-param">montant unitaire <input inputmode="decimal" data-uv="${esc(it.code)}" value="${it.unit_value ?? ''}" placeholder="€"> €</span>` : ''}</label>`;
  box.innerHTML = `<p class="small">Cochez les éléments qui existent dans votre entreprise (convention collective, accords, usages) : seuls ceux-là sont proposés dans « Détail / ajouter ». Le traitement indique comment l'élément est calculé sur le bulletin quand la paie est faite dans ZotRH.</p>
    ${Object.entries(C).map(([k, l]) => `<h3>${esc(l)}</h3><div class="pi-list">${d.items.filter((it) => it.cat === k).map(row).join('')}</div>`).join('')}
    <h3>Créer un élément</h3>
    <form id="pinew" class="grid"><label>Nom<input name="label" required maxlength="80" placeholder="ex. Prime de jury CCN, Indemnité de tutorat…"></label>
      <label>Traitement<select name="treatment">${Object.entries(T).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
      <label>Saisie en<select name="unit">${Object.entries(UNIT).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
      <div><button type="submit" class="ghost">Ajouter à la liste</button></div></form>
    <button type="button" id="pisave">Enregistrer les éléments de paie</button>
    <p class="notice">Un doute sur le traitement d'un élément (soumis ou non, plafonds d'exonération) ? Demandez à votre gestionnaire de paie ou à l'Urssaf. Les plafonds d'exonération (panier, télétravail, prime de transport, forfait mobilités) sont à respecter : au-delà, le montant devient soumis. L'abonnement de transport en commun est obligatoire (au moins 50 %) dès qu'un salarié en utilise un pour venir travailler.</p>`;
  let custom = d.items.filter((it) => it.custom).map(({ code, label, treatment, unit }) => ({ code, label, treatment, unit }));
  const collect = () => ({
    enabled: [...box.querySelectorAll('[data-pi]')].filter((c) => c.checked).map((c) => c.dataset.pi),
    params: Object.fromEntries(d.items.map((it) => [it.code, { rate_pct: box.querySelector(`[data-rate="${it.code}"]`)?.value ?? undefined, unit_value: box.querySelector(`[data-uv="${it.code}"]`)?.value ?? undefined }])),
    custom,
  });
  onSubmit(box.querySelector('#pinew'), async (x) => {
    custom = [...custom, { label: x.label, treatment: x.treatment, unit: x.unit }];
    await api('PUT', '/api/payitems', collect());
    toast('Élément ajouté et activé'); payItemsPanel(box, after);
  });
  box.querySelector('#pisave').addEventListener('click', async () => { try { await api('PUT', '/api/payitems', collect()); toast('Éléments de paie enregistrés'); after(); } catch (e) { toast(e.message); } });
}

/** Exports des variables (CSV, Openpaye), colonnes Openpaye et enregistrement des CP acquis. */
function ppExports(box, period, re) {
  box.innerHTML = `<div class="row" style="margin:10px 0"><a href="/api/variables?period=${period}&format=csv"><button type="button" class="ghost">Exporter (CSV)</button></a>
      <button type="button" class="ghost" id="ppopx">Exporter pour Openpaye</button><button type="button" class="ghost" id="ppacc">Enregistrer / recalculer les CP acquis</button></div>
    <div id="ppmap"></div>`;
  box.querySelector('#ppopx').addEventListener('click', async () => {
    try {
      const chk = await api('GET', `/api/variables/openpaye?period=${period}&check=1`);
      if (chk.missing_matricule.length && !confirm(`Sans matricule, Openpaye ne pourra pas rattacher : ${chk.missing_matricule.join(', ')}. Exporter quand même ?`)) return;
      download(`/api/variables/openpaye?period=${period}`, chk.filename);
    } catch (e) { toast(e.message); }
  });
  box.querySelector('#ppacc').addEventListener('click', async () => {
    if (!confirm(`Enregistrer les CP acquis sur la période ${period} et mettre à jour les soldes ?`)) return;
    try { const r = await api('POST', `/api/leave-accruals/${period}`); toast(`${r.changed} solde(s) mis à jour`); re(); } catch (e) { toast(e.message); }
  });
  api('GET', '/api/export-mapping').then((m) => {
    box.querySelector('#ppmap').innerHTML = `<details><summary class="small"><strong>Colonnes de l'export Openpaye</strong> — à caler une fois sur votre modèle</summary>
      <form id="ppmf" class="grid">${m.map((f) => `<label>${esc(f.default)}<input name="${f.key}" value="${esc(f.column)}"></label>`).join('')}<div><button type="submit">Enregistrer</button></div></form></details>`;
    onSubmit(box.querySelector('#ppmf'), async (d) => { await api('PUT', '/api/export-mapping', d); toast('Colonnes enregistrées'); });
  }).catch(() => {});
}

function ppDetail(v, period, d, empId) {
  const r = d.rows.find((x) => x.employee_id === empId), K = d.kinds;
  const box = document.createElement('div'); box.className = 'overlay';
  const autoList = [['hours_worked', 'Heures travaillées', 'h'], ['overtime_25', 'Heures sup 25 %', 'h'], ['overtime_50', 'Heures sup 50 %', 'h'], ['rcc_credit_hours', 'Repos compensateur acquis', 'h'], ['recup_hours', 'Récupération prise', 'h'],
    ['complementary_1', 'Heures complémentaires 1er palier', 'h'], ['complementary_2', 'Heures complémentaires 25 %', 'h'], ['holiday_hours', 'Heures un jour férié', 'h'],
    ['cp_days', 'Congés payés pris', 'j'], ['maladie_days', 'Arrêt maladie', 'j'], ['sans_solde_days', 'Sans solde', 'j'], ['recup_days', 'Récupération', 'j'], ['autre_days', 'Autre absence', 'j'], ['cp_acquired', 'CP acquis', 'j']].filter(([k]) => r[k]);
  box.innerHTML = `<div class="card dialog wide"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(r.name)} — ${monthLabel(period)}</h2><button type="button" class="ghost small" id="ppx">Fermer</button></div>
    <div class="grid2"><div><h3>Calculé automatiquement</h3>${autoList.map(([k, l, u]) => `<div class="absent"><span>${l}</span><strong>${num(r[k])} ${u}</strong></div>`).join('') || '<p class="muted small">Rien ce mois-ci.</p>'}
      ${r.prev_hours != null ? `<p class="small muted">Mois précédent : ${num(r.prev_hours)} h travaillées.</p>` : ''}
      ${r.blockers.length ? `<h3>À contrôler</h3>${r.blockers.map((b) => `<div class="alert ${b.level === 'bad' ? 'high' : 'medium'}">${esc(b.text)}</div>`).join('')}<p class="small"><a href="#/ecarts">Corriger dans Prévu / réalisé ›</a></p>` : ''}</div>
    <div><h3>Éléments ajoutés</h3>${r.items.map((i) => `<div class="absent"><span><strong>${esc(i.label)}</strong> ${K[i.kind].unit ? `${num(i.value)} ${K[i.kind].unit === 'abo' ? '€ (abonnement)' : K[i.kind].unit}` : ''}${i.comment ? `<small class="muted" style="display:block">${esc(i.comment)}</small>` : ''}${i.after_sent ? ' <span class="pill warn">après transmission</span>' : ''}</span><button type="button" class="ghost small" data-ppdel="${i.id}">×</button></div>`).join('') || '<p class="muted small">Aucun élément.</p>'}
      <form id="ppf" class="grid" style="margin-top:10px"><label>Élément<select name="kind">${Object.entries(d.categories || {}).map(([ck, cl]) => { const opts = Object.entries(K).filter(([, x]) => x.cat === ck); return opts.length ? `<optgroup label="${esc(cl)}">${opts.map(([k, x]) => `<option value="${k}">${esc(x.label)}</option>`).join('')}</optgroup>` : ''; }).join('')}</select></label>
        <label>Libellé<input name="label" maxlength="120" placeholder="ex. Prime de fin d'année" data-allow-empty="1"></label>
        <label id="ppvl">Montant (€)<input name="value" inputmode="decimal" data-allow-empty="1"></label>
        <label style="grid-column:1/-1">Commentaire pour le gestionnaire<input name="comment" maxlength="500" data-allow-empty="1"></label>
        <div><button type="submit">Ajouter</button></div></form></div></div></div>`;
  document.body.appendChild(box);
  const close = () => { box.remove(); viewPrepaPaie(v, period); };
  box.querySelector('#ppx').addEventListener('click', close);
  const f = box.querySelector('#ppf');
  const unitLabel = () => { const k = K[f.elements.kind.value]; box.querySelector('#ppvl').hidden = !k.unit; box.querySelector('#ppvl').firstChild.textContent = k.unit === '€' ? 'Montant (€)' : k.unit === 'abo' ? "Prix de l'abonnement du mois (€)" : k.unit === 'km' ? 'Kilomètres' : k.unit === 'h' ? 'Heures' : k.unit === 'j' ? 'Jours' : 'Nombre'; f.elements.label.placeholder = k.label; };
  f.elements.kind.addEventListener('change', unitLabel); unitLabel();
  onSubmit(f, async (x) => { await api('POST', `/api/varsuivi/${period}/items`, { employee_id: empId, ...x }); toast('Élément ajouté'); box.remove(); const d2 = await api('GET', `/api/varsuivi/${period}`); ppDetail(v, period, d2, empId); });
  box.querySelectorAll('[data-ppdel]').forEach((b) => b.addEventListener('click', async () => { await api('DELETE', `/api/varsuivi/items/${b.dataset.ppdel}`); box.remove(); const d2 = await api('GET', `/api/varsuivi/${period}`); ppDetail(v, period, d2, empId); }));
}

async function viewVariablesTable(v, period = currentPeriod()) {
  const data = await api('GET', `/api/variables?period=${period}`);
  const rcc = data.overtime_mode === 'rcc';
  v.innerHTML = `<h1>Absences et variables de paie</h1>${absTabs('variables')}${modeEmploi('variables', ['Tout ce qui change d\'un mois à l\'autre se trouve ici : absences, arrêts, heures supplémentaires, primes, frais, acomptes.',
      'Les congés validés et les arrêts saisis remontent tout seuls ; ajoutez le reste salarié par salarié.',
      'Quand un salarié est prêt, cochez-le : la paie du mois peut être calculée quand tout le monde est vérifié.'])}
    <div class="card row"><label style="margin:0">Période<input type="month" id="per" value="${period}"></label>
      <span class="muted small">Du ${fr(data.start)} au ${fr(data.end)} — à transmettre au gestionnaire de paie avant le ${data.cutoff_day}.</span>
      <a href="/api/variables?period=${period}&format=csv"><button type="button">Exporter (CSV)</button></a>
      <button type="button" class="secondary" id="opx">Exporter pour Openpaye</button>
      ${ME.user.role === 'admin' ? '<button type="button" class="ghost" id="acc">Enregistrer / recalculer les CP acquis</button>' : ''}</div>
    ${ME.user.role === 'admin' ? '<div id="opmap"></div>' : ''}
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Salarié</th><th>Contrat</th><th class="num">Heures</th>${rcc ? '<th class="num">Repos acquis (h)</th><th class="num">Récup. prise (h)</th>' : ''}<th class="num">HS 25 %${rcc ? ' à payer' : ''}</th><th class="num">HS 50 %${rcc ? ' à payer' : ''}</th>
        <th class="num">H. compl. ${ME.company.comp_rate1} %</th><th class="num">H. compl. 25 %</th><th class="num">Férié travaillé (h)</th>
        <th class="num">CP acquis</th><th class="num">CP pris</th><th class="num">Récup.</th><th class="num">Sans solde</th><th class="num">Maladie</th><th class="num">Anomalies</th><th class="num">Hors zone</th></tr></thead>
      <tbody>${data.rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${CONTRACTS[r.contract_type]}</td><td class="num">${num(r.hours_worked)}</td>
        ${rcc ? `<td class="num">${num(r.rcc_credit_hours)}</td><td class="num">${num(r.recup_hours)}</td>` : ''}<td class="num">${num(r.overtime_25)}</td><td class="num">${num(r.overtime_50)}</td>
        <td class="num">${num(r.complementary_1)}</td><td class="num">${num(r.complementary_2)}</td><td class="num">${r.holiday_hours ? `<span class="pill warn">${num(r.holiday_hours)}</span>` : 0}</td>
        <td class="num">${num(r.cp_acquired)}${r.cp_acquired_recorded ? '' : ' <small class="muted">prévu</small>'}</td><td class="num">${num(r.cp_days)}</td><td class="num">${num(r.recup_days)}</td><td class="num">${num(r.sans_solde_days)}</td><td class="num">${num(r.maladie_days)}</td>
        <td class="num">${r.anomalies ? `<span class="pill warn">${r.anomalies}</span>` : 0}</td><td class="num">${r.out_of_zone ? `<span class="pill warn">${r.out_of_zone}</span>` : 0}</td></tr>`).join('')}</tbody>
    </table></div><p class="notice">${rcc ? `Heures supplémentaires converties en repos compensateur (non payées) : 1 h à 25 % = 1 h 15 de repos, 1 h à 50 % = 1 h 30${ME.company.rcc_max_hours_year ? `, dans la limite de ${num(ME.company.rcc_max_hours_year)} h par an : au-delà, elles apparaissent « à payer »` : ''}. Les heures complémentaires des temps partiels restent payées.`
      : `Heures supplémentaires calculées par semaine civile, majorations légales par défaut (25 % pour les ${num(ME.company.ot_tier1_hours)} premières heures au-delà de 35 h, puis 50 %).`}
      CP acquis : ${num(ME.company.cp_per_month)} j par mois au prorata de la présence (sans solde : 0, arrêt maladie : 2 j/mois), ajoutés au solde automatiquement à la clôture de la période. Vérifiez les dispositions de votre convention collective.</p></div>`;
  $('#per').addEventListener('change', (e) => viewVariables(v, e.target.value));
  $('#opx').addEventListener('click', async () => {
    try {
      const chk = await api('GET', `/api/variables/openpaye?period=${period}&check=1`);
      if (chk.missing_matricule.length && !confirm(`Sans matricule, Openpaye ne pourra pas rattacher : ${chk.missing_matricule.join(', ')}. Exporter quand même ?`)) return;
      download(`/api/variables/openpaye?period=${period}`, chk.filename);
    } catch (e) { toast(e.message); }
  });
  if ($('#opmap')) {
    api('GET', '/api/export-mapping').then((m) => {
      $('#opmap').innerHTML = `<div class="card"><details><summary><strong>Colonnes de l'export Openpaye</strong> — à caler une fois sur votre modèle</summary>
        <p class="small muted">Openpaye attend un fichier nommé « extractpayroll_AAAA-MM.csv » (une ligne par salarié, identifié par son matricule) et vous laisse associer chaque colonne à l'import (Bulletins → Mode saisie → Importer des variables). Pour les absences, reprenez exactement les codes de motif de votre dossier Openpaye. Une colonne laissée vide garde son nom par défaut.</p>
        <form id="opmf" class="grid">${m.map((f) => `<label>${esc(f.default)}<input name="${f.key}" value="${esc(f.column)}"></label>`).join('')}
          <div><button type="submit">Enregistrer</button></div></form></details></div>`;
      onSubmit($('#opmf'), async (d) => { await api('PUT', '/api/export-mapping', d); toast('Colonnes enregistrées'); });
    }).catch(() => {});
  }
  $('#acc')?.addEventListener('click', async () => {
    if (!confirm(`Enregistrer les CP acquis sur la période ${period} et mettre à jour les soldes ?`)) return;
    try { const r = await api('POST', `/api/leave-accruals/${period}`); toast(`${r.changed} solde(s) mis à jour`); viewVariables(v, period); } catch (e) { toast(e.message); }
  });
}

// ---------------- Suivi RH ----------------
const CL_STATUS = { ok: '<span class="pill ok">fait</span>', dispense: '<span class="pill">dispense</span>', papier: '<span class="pill">papier</span>',
  refus: '<span class="pill bad">refus</span>', a_discuter: '<span class="pill warn">à discuter</span>', justificatif: '<span class="pill warn">justificatif ?</span>',
  a_faire: '<span class="pill warn">à faire</span>', non_concerne: '<span class="pill">non concerné</span>' };
const POLES = { pedagogie: 'Pédagogie', hors_pedagogie: 'Hors pédagogie' };
let SUIVI_TAB = 'liste';
let SV_EXTRA = (() => { try { return localStorage.getItem('zotrh-sv-extra') === '1'; } catch { return false; } })();
/** Qualiopi : les 32 indicateurs, statut, responsable, notes, preuves ; indicateurs RH mis à jour par ZotRH. */
async function qualiopiRef(box) {
  if (!box) return;
  const d = await api('GET', '/api/qualiopi/referentiel');
  const S = d.summary, pct = S.applicable ? Math.round(S.conforme / S.applicable * 100) : 0;
  const pill = { conforme: 'ok', en_cours: 'warn', a_faire: 'bad', non_concerne: '' };
  const empSel = (k) => `<select data-qref="${k}"><option value="">— À désigner —</option>${d.employees.map((e) => `<option value="${e.id}" ${Number(d.cfg.referents[k]) === e.id ? 'selected' : ''}>${pn(e)}</option>`).join('')}</select>`;
  const days = d.cfg.audit_date ? Math.round((Date.parse(d.cfg.audit_date) - Date.parse(today())) / 86400000) : null;
  box.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between;align-items:flex-start"><div><h2 style="margin:0">Référentiel national qualité</h2>
      <p class="small muted" style="margin:4px 0 0">7 critères, 32 indicateurs. ${ICO.refresh} = mis à jour automatiquement par ZotRH (personnel, entretiens, veille). Libellés résumés : référez-vous au guide de lecture officiel.</p></div>
      <div class="qprog"><strong>${S.conforme}/${S.applicable}</strong><small>indicateurs conformes</small><div class="progress"><div style="width:${pct}%"></div></div>
        <small class="muted">${S.en_cours} en cours · ${S.a_faire} à faire</small></div></div>
    <form id="qcfg" class="grid" style="margin-top:10px">
      <label>Prochain audit<input type="date" name="audit_date" value="${esc(d.cfg.audit_date || '')}" data-allow-empty="1"></label>
      ${days != null ? `<div class="small" style="align-self:end">${days >= 0 ? `Audit dans <strong>${days} jour(s)</strong>` : 'Date d\'audit passée'}</div>` : ''}
      <fieldset class="efs" style="grid-column:1/-1"><legend>Vos activités (les indicateurs spécifiques s'affichent si l'activité est cochée)</legend>
        ${Object.entries(d.scopes).map(([k, l]) => `<label class="row small"><input type="checkbox" name="s_${k}" ${d.cfg.scopes[k] ? 'checked' : ''} style="width:auto"> ${esc(l)}</label>`).join('')}</fieldset>
      <fieldset class="efs" style="grid-column:1/-1"><legend>Référents (indicateurs 20 et 26)</legend><div class="grid">
        ${Object.entries(d.referents_labels).map(([k, l]) => `<label>${esc(l)}${empSel(k)}</label>`).join('')}</div></fieldset>
      <div class="row"><button type="submit" class="ghost">Enregistrer</button><a class="btnlike ghost" href="/api/qualiopi/referentiel.csv">Exporter le tableau (CSV)</a></div></form></div>
    ${Object.entries(d.criteres).map(([c, label]) => { const list = d.items.filter((i) => String(i.critere) === c); const ok = list.filter((i) => i.applicable && i.status === 'conforme').length, ap = list.filter((i) => i.applicable).length;
      return `<div class="card"><details ${list.some((i) => i.applicable && i.status === 'a_faire') ? 'open' : ''}><summary><strong>Critère ${c}</strong> — ${esc(label)} <span class="pill ${ok === ap && ap ? 'ok' : ''}">${ok}/${ap}</span></summary>
        ${list.map((i) => `<div class="qind ${i.applicable ? '' : 'na'}"><div class="qhead"><span class="qnum">${i.n}</span><span class="qlab">${esc(i.label)}${i.scope ? ` <small class="muted">(${esc(d.scopes[i.scope])})</small>` : ''}${i.auto ? ' <span title="Mis à jour automatiquement par ZotRH">${ICO.refresh}</span>' : ''}</span>
            ${i.applicable ? `<select data-qst="${i.n}"><option value="">${i.auto ? `Automatique (${esc(d.statuts[i.auto.status])})` : '—'}</option>${Object.entries(d.statuts).filter(([k]) => k !== 'non_concerne' || true).map(([k, l]) => `<option value="${k}" ${i.manual && i.status === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>` : '<span class="pill">non concerné</span>'}
            <span class="pill ${pill[i.status]}">${esc(d.statuts[i.status])}</span></div>
          ${i.applicable ? `${i.auto ? `<ul class="small qauto">${i.auto.evidence.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
          <details class="small"><summary>Responsable, notes et preuves (${i.proofs.length})</summary>
            <div class="grid"><label>Responsable<input data-qown="${i.n}" value="${esc(i.owner)}" maxlength="80"></label><label style="grid-column:span 2">Notes<textarea data-qnote="${i.n}" rows="2" maxlength="2000">${esc(i.note)}</textarea></label></div>
            ${i.proofs.map((p) => `<div class="absent"><span>${ICO.clip} ${esc(p.title)}${p.url ? ` · <a href="${esc(/^https?:/.test(p.url) ? p.url : '#')}" target="_blank" rel="noopener">${esc(p.url)}</a>` : ''}</span><span class="row">${p.has_file ? `<button type="button" class="ghost small" data-qpdl="${p.id}">Télécharger</button>` : ''}<button type="button" class="ghost small" data-qpdel="${p.id}">✕</button></span></div>`).join('')}
            <div class="row"><input data-qptitle="${i.n}" placeholder="Titre de la preuve (ex. Programme de formation 2026)" style="flex:2;min-width:200px"><input data-qpurl="${i.n}" placeholder="Lien ou emplacement (facultatif)" style="flex:2;min-width:160px">
              <label class="ghost-file"><input type="file" data-qpfile="${i.n}" hidden><span class="btnlike ghost small">Fichier…</span></label><button type="button" class="ghost small" data-qpadd="${i.n}">Ajouter</button></div>
            <button type="button" class="small" data-qsave="${i.n}">Enregistrer l'indicateur</button></details>` : ''}</div>`).join('')}</details></div>`; }).join('')}`;
  const reload = () => qualiopiRef(box);
  onSubmit(box.querySelector('#qcfg'), async (x) => {
    await api('PUT', '/api/qualiopi/config', { audit_date: x.audit_date || '', scopes: Object.fromEntries(Object.keys(d.scopes).map((k) => [k, Boolean(x[`s_${k}`])])),
      referents: Object.fromEntries([...box.querySelectorAll('[data-qref]')].map((el) => [el.dataset.qref, el.value || null])) });
    toast('Qualiopi : réglages enregistrés'); reload();
  });
  const saveInd = async (n) => api('PUT', `/api/qualiopi/indicateurs/${n}`, { status: box.querySelector(`[data-qst="${n}"]`)?.value || '', owner: box.querySelector(`[data-qown="${n}"]`)?.value || '', note: box.querySelector(`[data-qnote="${n}"]`)?.value || '' });
  box.querySelectorAll('[data-qst]').forEach((sel) => sel.addEventListener('change', async () => { await saveInd(sel.dataset.qst); toast('Statut enregistré'); reload(); }));
  box.querySelectorAll('[data-qsave]').forEach((b) => b.addEventListener('click', async () => { await saveInd(b.dataset.qsave); toast('Indicateur enregistré'); reload(); }));
  box.querySelectorAll('[data-qpadd]').forEach((b) => b.addEventListener('click', async () => {
    const n = b.dataset.qpadd, title = box.querySelector(`[data-qptitle="${n}"]`).value.trim(), url = box.querySelector(`[data-qpurl="${n}"]`).value.trim(), file = box.querySelector(`[data-qpfile="${n}"]`).files[0];
    if (!title) return toast('Donnez un titre à la preuve');
    try { const r = await fetch(`/api/qualiopi/indicateurs/${n}/preuves?${new URLSearchParams({ title, url })}`, { method: 'POST', headers: { 'Content-Type': file ? (file.type || 'application/octet-stream') : 'application/octet-stream' }, body: file || undefined });
      if (!r.ok) throw new Error((await r.json()).error); toast('Preuve ajoutée'); reload(); } catch (e) { toast(e.message); }
  }));
  box.querySelectorAll('[data-qpdl]').forEach((b) => b.addEventListener('click', () => download(`/api/qualiopi/preuves/${b.dataset.qpdl}/file`, 'preuve').catch((e) => toast(e.message))));
  box.querySelectorAll('[data-qpdel]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Supprimer cette preuve ?')) return; await api('DELETE', `/api/qualiopi/preuves/${b.dataset.qpdel}`); reload(); }));
}

async function viewSuivi(v, openId) {
  const tabs = [['liste', 'Salariés'], ...(ME.company.qualiopi ? [['qualiopi', 'Qualiopi']] : []), ['departs', 'Départs'], ['import', 'Importer l\'historique']];
  v.innerHTML = `<h1>Suivi RH</h1><div class="tabs">${tabs.map(([k, l]) => `<button class="${k === SUIVI_TAB ? '' : 'ghost'}" data-tab="${k}">${l}</button>`).join('')}</div><div id="sv"></div>`;
  v.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { SUIVI_TAB = b.dataset.tab; viewSuivi(v); }));
  const box = $('#sv');
  if (openId) return suiviDossier(v, box, openId);
  if (SUIVI_TAB === 'tableau') SUIVI_TAB = 'liste';
  if (SUIVI_TAB === 'liste') {
    const rows = await api('GET', '/api/suivi/tableau');
    const ST = { ok: ['ok', 'OK'], a_faire: ['bad', 'À faire'], dispense: ['', 'Dispense'], justificatif: ['warn', 'Justificatif'], a_discuter: ['warn', 'À discuter'], refus: ['', 'Refus'], non_concerne: ['', 'Non concerné'], papier: ['', 'Papier'], en_cours: ['warn', 'En cours'] };
    const st = (k) => { const [c, l] = ST[k] || ['', k || '—']; return `<span class="pill ${c}">${esc(l)}</span>`; };
    const eq = (x) => (!x ? '—' : `${x.state === 'oui' ? '<span class="pill ok">Oui</span>' : x.state === 'demande' ? '<span class="pill warn">Demandé</span>' : x.state === 'perso' ? '<span class="pill">Perso</span>' : x.state === 'non' ? 'Non' : esc(x.note || x.state)}${x.ref ? `<small class="muted" style="display:block">${esc(x.ref)}</small>` : ''}`);
    const X = SV_EXTRA;
    const H = ['Département', 'Intitulé de poste', 'Nom et prénom', 'SIRET affilié', 'Rémunération nette', 'Bon essence / frais km', "Date d'embauche", 'Fin de contrat', 'Date de naissance', 'Téléphone / mail', ...(X ? ['Téléphone', 'Ordinateur', 'Autre matériel pro', 'Heures sup', 'Heures à rattraper'] : []), 'Médecine du travail', 'Mutuelle', "Droit à l'image", 'Règlement intérieur', 'Fiche de poste', ...(X ? ['Signature gérant', 'Discipline et suivi', 'Remarque'] : []), 'Type de contrat', 'Heures hebdo', 'ETP', 'Pôle', 'Entretien professionnel'];
    box.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><p class="small muted" style="margin:0">Les colonnes de votre tableau de suivi, à jour en temps réel. Cliquez sur un nom pour ouvrir son dossier (informations, intégration, matériel, entretiens, notes, documents). Faites défiler vers la droite.</p>
      <label class="row small" style="gap:6px;white-space:nowrap"><input type="checkbox" id="svx" ${X ? 'checked' : ''} style="width:auto"> Matériel, heures, discipline et remarques</label></div>
      <div class="table-wrap sticky1"><table id="svfull" class="svfull"><thead><tr>${H.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>
      ${rows.map((r) => `<tr data-emp="${r.id}" data-name="${esc(`${r.name} ${r.job_title || ''} ${r.department || ''}`)}"><td>${esc(r.department || '—')}</td><td>${esc(r.job_title || '—')}</td><td><a href="#" data-open="${r.id}"><strong>${esc(r.name)}</strong></a></td>
        <td>${esc(r.siret || '—')}${r.site ? `<small class="muted" style="display:block">${esc(r.site)}</small>` : ''}</td>
        <td>${r.net ? (r.net.amount != null ? `${num(r.net.amount)} €<small class="muted" style="display:block">${monthLabel(r.net.period)}</small>` : esc(r.net.text)) : '—'}</td><td>${esc(r.benefits || '—')}</td>
        <td>${fr(r.start_date) || '—'}</td><td>${fr(r.end_date) || '—'}</td><td>${fr(r.birth_date) || '—'}</td><td style="white-space:normal;min-width:160px">${esc(r.contact || '—')}</td>
        ${X ? `<td>${eq(r.telephone)}</td><td>${eq(r.ordinateur)}</td><td style="white-space:normal;min-width:160px">${esc(r.autre || '—')}</td><td>${esc(r.overtime || '—')}</td><td>${esc(r.recover || '—')}</td>` : ''}
        <td>${st(r.checklist.medecine)}</td><td>${r.mutuelle === 'adherent' ? st('ok') : r.mutuelle === 'dispense' ? st('dispense') : st('a_faire')}</td><td>${st(r.checklist.droit_image)}</td><td>${st(r.checklist.reglement)}</td><td>${st(r.checklist.fiche_poste)}</td>${X ? `<td>${st(r.checklist.signature_gerant)}</td>
        <td style="white-space:normal;min-width:200px"><small>${esc(r.discipline || '—')}</small></td><td style="white-space:normal;min-width:200px"><small>${esc(r.remark || '—')}</small></td>` : ''}
        <td>${esc(CONTRACTS[r.contract_type] || r.contract_type || '—')}</td><td class="num">${r.weekly_hours ?? '—'}</td><td class="num">${num(r.etp)}</td><td>${POLES[r.pole] || '—'}</td>
        <td><small style="display:block">dernier : ${r.interview.last ? fr(r.interview.last) : 'aucun'}</small><small class="${r.interview.overdue ? 'warn-t' : 'muted'}">${r.interview.overdue ? 'à faire' : `prochain : ${fr(r.interview.next)}`}</small></td></tr>`).join('')}</tbody></table></div>
      <div class="row"><a class="btnlike ghost small" href="/api/suivi/tableau.xlsx">Exporter en Excel</a></div></div>`;
    box.querySelectorAll('[data-open]').forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); viewSuivi(v, a.dataset.open); }));
    $('#svx').addEventListener('change', (ev) => { SV_EXTRA = ev.target.checked; try { localStorage.setItem('zotrh-sv-extra', SV_EXTRA ? '1' : ''); } catch { /* */ } viewSuivi(v); });
    tableFilters($('#svfull'), { name: 'suivi-full', period: false });
  } else if (SUIVI_TAB === 'qualiopi') {
    const d = await api('GET', '/api/qualiopi');
    box.innerHTML = `<div id="qref"><p class="muted small">Chargement du référentiel…</p></div><h2 style="margin-top:22px">Synthèse du personnel (indicateurs 21 et 22)</h2><div class="grid">
        <div class="card"><div class="muted small">Effectif</div><div class="kpi">${d.headcount}</div><div class="small muted">${num(d.etp)} ETP · ${d.apprentices} apprenti(s)</div></div>
        <div class="card"><div class="muted small">Pédagogie / hors pédagogie</div><div class="kpi">${d.pedagogie} / ${d.hors_pedagogie}</div><div class="small muted">formateurs : ${d.trainers.with_cv}/${d.trainers.count} CV, ${d.trainers.with_diploma}/${d.trainers.count} diplômes</div></div>
        <div class="card"><div class="muted small">Entretiens professionnels en retard</div><div class="kpi" style="color:${d.interviews_overdue ? 'var(--danger)' : 'var(--ok)'}">${d.interviews_overdue}</div></div></div>
      <div class="card row" style="justify-content:space-between"><span class="small muted">Synthèse au ${fr(d.generated_at)}, à présenter à l'auditeur (indicateurs 21 et 22 : compétences des intervenants et leur développement).</span>
        <div class="row"><a href="/api/qualiopi?format=csv"><button type="button">Exporter le registre (CSV)</button></a><button type="button" class="ghost" onclick="window.print()">Imprimer</button></div></div>
      <div class="card"><h2>Par service</h2><div class="table-wrap"><table><thead><tr><th>Service</th><th class="num">Effectif</th><th class="num">ETP</th><th class="num">Dont apprentissage</th></tr></thead><tbody>
        ${d.departments.map((x) => `<tr><td>${esc(x.department)}</td><td class="num">${x.headcount}</td><td class="num">${num(x.etp)}</td><td class="num">${x.apprentices}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="card"><h2>Formations à jour</h2>${Object.values(d.coverage).map((c) => `<div class="absent"><span>${esc(c.label)}</span><strong>${c.count} / ${d.headcount}</strong></div>`).join('')}
        <h2>Sauveteurs secouristes par site</h2>${d.sites.map((x) => `<div class="absent"><span>${esc(x.site)}</span><span>${x.sst ? `<span class="pill ok">${x.sst} SST</span>` : '<span class="pill bad">aucun SST</span>'} <small class="muted">sur ${x.headcount}</small></span></div>`).join('')}</div>
      <div class="card"><h2>Registre des compétences</h2><div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Service</th><th>Formations</th><th>CV</th><th>Diplôme</th><th>Dernier entretien</th></tr></thead><tbody>
        ${d.people.map((p) => `<tr><td>${esc(p.name)}<small class="muted" style="display:block">${esc(p.job_title || '')}</small></td><td>${esc(p.department)}</td>
          <td style="white-space:normal">${p.trainings.map((t) => `<span class="pill ${t.expired ? 'bad' : 'ok'}">${esc(t.title)}${t.date ? ` · ${fr(t.date)}` : ''}</span>`).join(' ') || '<span class="muted small">—</span>'}</td>
          <td>${p.cv ? '✓' : (p.pole === 'pedagogie' ? '<span class="pill warn">manquant</span>' : '')}</td><td>${p.diploma ? '✓' : (p.pole === 'pedagogie' ? '<span class="pill warn">manquant</span>' : '')}</td>
          <td>${p.interview_last ? fr(p.interview_last) : '—'}${p.interview_overdue ? ' <span class="pill bad">en retard</span>' : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
    qualiopiRef($('#qref'));
  } else if (SUIVI_TAB === 'departs') {
    const d = await api('GET', '/api/departs');
    box.innerHTML = `<div class="grid"><div class="card"><div class="muted small">Départs sur 12 mois</div><div class="kpi">${d.summary.last12}</div><div class="small muted">taux de rotation ${num(d.summary.turnover_pct)} %</div></div>
      <div class="card"><div class="muted small">Motifs</div>${Object.entries(d.summary.by_reason).map(([k, n]) => `<div class="absent"><span>${esc(k)}</span><strong>${n}</strong></div>`).join('') || '<p class="muted small">—</p>'}</div></div>
      <div class="card"><div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Départ</th><th>Motif</th><th>À restituer</th><th>Accès à fermer</th><th>Documents de fin</th><th></th></tr></thead><tbody>
      ${d.rows.map((r) => `<tr><td><strong>${esc(r.name)}</strong><small class="muted" style="display:block">${esc(r.job_title || r.department || '')}</small></td><td>${fr(r.exit_date)}</td><td>${esc(r.exit_reason || '—')}${r.exit_notes ? `<small class="muted" style="display:block;white-space:normal">${esc(r.exit_notes)}</small>` : ''}</td>
        <td style="white-space:normal">${r.to_return.map((x) => `<span class="pill warn">${esc(x)}</span>`).join(' ') || '<span class="pill ok">rien</span>'}</td>
        <td style="white-space:normal">${r.to_close.map((x) => `<span class="pill warn">${esc(x)}</span>`).join(' ') || '<span class="pill ok">rien</span>'}</td>
        <td style="white-space:normal">${r.docs_todo.map((x) => `<span class="pill warn">${esc(x)}</span>`).join(' ') || '<span class="pill ok">fait</span>'}</td>
        <td><button class="ghost small" data-open="${r.id}">Dossier</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">Aucun départ enregistré</td></tr>'}</tbody></table></div></div>`;
    box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => viewSuivi(v, b.dataset.open)));
  } else {
    box.innerHTML = `<div class="card"><h2>1. Votre tableau de suivi (Excel)</h2>
      <p class="muted small">Onglets reconnus : Salariés, Accès, Actions de compétences, Départs. Les colonnes sont reconnues d'après leur intitulé (Nom & Prénom, Département, Date d'embauche, Mutuelle, Droit à l'image…). Vous voyez un aperçu avant toute modification ; un même fichier peut être réimporté sans créer de doublon. Le fichier n'est pas conservé.</p>
      <label class="ghost-file"><input type="file" id="ixls" accept=".xlsx" hidden><span class="btnlike">Choisir le fichier .xlsx</span></label><div id="ixres"></div></div>
      <div class="card"><h2>2. Documents des salariés (PDF, en lot)</h2>
      <p class="muted small">Déposez les dossiers de vos salariés en une fois : chaque fichier est rangé dans le bon coffre-fort et la fiche est complétée.</p>
      <div id="idpanel"></div><div id="idres"></div></div>
      <div class="card"><h2>3. Autres reprises</h2><ul class="small">
        <li><strong>Anciens bulletins</strong> (un PDF par mois, tous salariés) : Coffre-fort → « Déposer les bulletins du mois ».</li>
        <li><strong>DSN</strong> : Salariés → « Comparer mes fiches avec la DSN (net-entreprises) », pour vérifier contrats, dates et sorties.</li>
        <li><strong>Soldes</strong> de congés et compteurs d'heures : dans la fiche de chaque salarié (solde CP) et « Ajuster le compteur ».</li></ul></div>`;
    $('#ixls').addEventListener('change', async (ev) => {
      const f = ev.target.files[0]; if (!f) return;
      try {
        const res = await fetch('/api/import/suivi', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
        const p = await res.json(); if (!res.ok) throw new Error(p.error);
        $('#ixres').innerHTML = `<div class="alert info">Onglets lus : ${p.sheets.map(esc).join(', ')}. ${p.summary.create} salarié(s) à créer, ${p.summary.update} à mettre à jour, ${p.summary.departures} départ(s), ${p.summary.records} élément(s) de suivi${p.summary.skipped ? `, ${p.summary.skipped} ignoré(s)` : ''}.</div>
          <div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Action</th><th>Onglets</th><th class="num">Éléments</th><th>Points d'attention</th></tr></thead><tbody>
          ${p.rows.map((r) => `<tr><td>${esc(r.name)}${r.departed ? ' <span class="pill">parti</span>' : ''}</td><td>${esc(r.action)}</td><td><small>${r.sheets.map(esc).join(', ')}</small></td><td class="num">${r.records}</td>
            <td style="white-space:normal">${r.warnings.map((w) => `<small class="warn-t" style="display:block">${esc(w)}</small>`).join('')}</td></tr>`).join('')}</tbody></table></div>
          <button id="ixgo">Importer ces données</button>`;
        $('#ixgo').addEventListener('click', async () => { try { const r = await api('POST', `/api/import/suivi/${p.token}/apply`); toast(`${r.created} créé(s), ${r.updated} mis à jour, ${r.records} élément(s) repris`); SUIVI_TAB = 'liste'; viewSuivi(v); } catch (e) { toast(e.message); } });
      } catch (e) { toast(e.message); } finally { ev.target.value = ''; }
    });
    bulkImportPanel($('#idpanel'));
    if ($('#idocs')) $('#idocs').addEventListener('change', async (ev) => {
      const files = [...ev.target.files]; if (!files.length) return;
      const out = $('#idres'); out.innerHTML = '';
      for (const f of files) {
        try {
          const res = await fetch(`/api/import/document?filename=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: f });
          const r = await res.json(); if (!res.ok) throw new Error(r.error);
          out.insertAdjacentHTML('beforeend', `<div class="alert ${r.stored ? 'info' : 'medium'}">${esc(f.name)}<small>${r.stored ? `→ ${esc(r.employee)} · ${esc(r.kind)} (reconnu par ${esc(r.method)})${(r.filled || []).length ? `<br>Fiche complétée : ${r.filled.map(esc).join(' · ')}` : ''}` : esc(r.reason)}</small></div>`);
        } catch (e) { out.insertAdjacentHTML('beforeend', `<div class="alert high">${esc(f.name)}<small>${esc(e.message)}</small></div>`); }
      }
      ev.target.value = '';
    });
  }
}

let DOSSIER_TAB = 'infos';
async function suiviDossier(v, box, id) {
  const d = await api('GET', `/api/suivi/${id}`);
  const e = d.employee, L = d.labels;
  const rec = (k) => d.records.filter((r) => r.kind === k);
  const access = Object.fromEntries(rec('access').map((r) => [r.title, r]));
  const tools = [...new Set([...d.tools, ...Object.keys(access)])];
  const docBadge = (r) => {
    const doc = r.document_id && d.documents.find((x) => x.id === r.document_id);
    if (!doc) return '';
    return doc.action ? (doc.action_done_at ? `<span class="pill ok">${doc.action === 'sign' ? 'signé' : 'reçu'} le ${fr(doc.action_done_at)}</span>` : `<span class="pill warn">en attente de ${doc.action === 'sign' ? 'signature' : 'réception'}</span>`) : '<span class="pill">au coffre-fort</span>';
  };
  const recForm = (kind, fields) => `<form class="recf grid" data-kind="${kind}">${fields}<div><button type="submit">Ajouter</button></div></form>`;
  box.innerHTML = `<div class="card row" style="justify-content:space-between"><div><h2 style="margin:0">${pn(e)}</h2>
      <span class="small muted">${esc(e.job_title || '')} · ${esc(e.department || 'service ?')} · ${CONTRACTS[e.contract_type]} depuis le ${fr(e.start_date)}${e.end_date ? ` jusqu'au ${fr(e.end_date)}` : ''} · ${num(e.etp)} ETP${e.site_name ? ` · ${esc(e.site_name)}${e.site_siret ? ` (SIRET ${esc(e.site_siret)})` : ''}` : ''}${e.manager ? ` · responsable : ${esc(e.manager)}` : ''}</span></div>
      <span class="row"><button type="button" class="ghost" id="dprep" title="Synthèse imprimable pour un entretien individuel ou un point : notes, remarques, discipline, entretiens, formations, matériel">Préparer un entretien / point</button><button class="ghost" id="back">← Retour</button></span></div>
    <div class="tabs dtabs">${[['infos', 'Informations'], ['integ', 'Intégration'], ['materiel', 'Matériel et accès'], ['formations', 'Formations'], ['entretiens', 'Entretiens'], ['notes', 'Notes et suivi'], ['documents', 'Documents'], ['depart', 'Départ']].map(([k, l]) => `<button type="button" class="btnlike small ${DOSSIER_TAB === k ? '' : 'ghost'}" data-dt="${k}">${l}</button>`).join('')}</div>
    <section class="dsec" data-ds="infos" ${DOSSIER_TAB === 'infos' ? '' : 'hidden'}>
    <div class="card"><h2>Informations de suivi</h2><form id="sif" class="grid">
      <label>Service<input name="department" value="${esc(e.department || '')}" data-allow-empty="1"></label>
      <label>Pôle<select name="pole"><option value="">—</option>${Object.entries(POLES).map(([k, l]) => `<option value="${k}" ${k === e.pole ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Date de naissance<input type="date" name="birth_date" value="${esc(e.birth_date || '')}" data-allow-empty="1"></label>
      <label>Téléphone pro <small class="muted">(annuaire)</small><input name="phone_pro" value="${esc(e.phone_pro || '')}" inputmode="tel" data-allow-empty="1"></label>
      <label>E-mail pro <small class="muted">(annuaire)</small><input type="email" name="email_pro" value="${esc(e.email_pro || '')}" data-allow-empty="1"></label>
      <label>Téléphone perso <small class="muted">(RH seulement)</small><input name="perso_phone" inputmode="tel" data-allow-empty="1" placeholder="0692 …"></label>
      <label>E-mail perso <small class="muted">(RH seulement)</small><input type="email" name="perso_email" data-allow-empty="1" placeholder="prenom@…"></label>
      <label>Visite médicale (date)<input type="date" name="medical_visit_date" value="${esc(e.medical_visit_date || '')}" data-allow-empty="1"></label>
      <label>Droit à l'image<select name="image_rights"><option value="">—</option>${[['ok', 'Accepté'], ['refus', 'Refusé'], ['a_discuter', 'À discuter']].map(([k, l]) => `<option value="${k}" ${k === e.image_rights ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label style="grid-column:1/-1">Avantages (carte essence, véhicule, frais…)<input name="benefits" value="${esc(e.benefits || '')}" data-allow-empty="1"></label>
      <div><button type="submit">Enregistrer</button></div></form></div>
    </section>
    <section class="dsec" data-ds="integ" ${DOSSIER_TAB === 'integ' ? '' : 'hidden'}>
    <div class="card"><h2>Intégration et conformité (${d.checklist.done}/${d.checklist.total})</h2>
      ${Object.entries(d.checklist.items).map(([k, st]) => `<div class="absent"><span>${esc(L.checklist[k] || k)}</span><span>${CL_STATUS[st] || esc(st)}
        ${['contrat', 'medecine', 'reglement', 'fiche_poste', 'signature_gerant'].includes(k) && st !== 'ok' ? `<button class="ghost small" data-cl="${k}">Marquer fait</button>` : ''}</span></div>`).join('')}
      <p class="small muted">Les étapes passent à « fait » automatiquement quand le document signé est déposé dans le coffre-fort.</p></div>
    </section>
    <section class="dsec" data-ds="materiel" ${DOSSIER_TAB === 'materiel' ? '' : 'hidden'}>
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Matériel remis</h2><span class="row"><button type="button" class="small" id="dfiche">Envoyer la fiche à signer</button><a class="btnlike ghost small" href="#/materiel">Qui a quoi ›</a></span></div><p class="small muted">La fiche récapitulative liste tout le matériel ci-dessous ; en la signant dans son coffre-fort, le salarié atteste l'avoir reçu.</p>${rec('equipment').map((r) => `<div class="absent"><span><strong>${esc(r.title)}</strong>${r.ref ? ` <small class="muted">n° ${esc(r.ref)}</small>` : ''}${r.date ? ` <small class="muted">· remis le ${fr(r.date)}</small>` : ''}${r.ack_at ? ' <span class="pill ok">signé</span>' : r.remise_doc_id ? ' <span class="pill warn">fiche à signer</span>' : ''}</span><span>
        <select data-rs="${r.id}">${[['remis', 'Remis'], ['a_restituer', 'À restituer'], ['restitue', 'Restitué']].map(([k, l]) => `<option value="${k}" ${k === (r.status || 'remis') ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button class="ghost small" data-rd="${r.id}">Supprimer</button></span></div>`).join('') || '<p class="muted small">Aucun matériel enregistré.</p>'}
      ${recForm('equipment', `<label>Matériel<input name="title" required placeholder="Ordinateur portable n°12, téléphone, badge, clés…"></label><label>Remis le<input type="date" name="date" value="${today()}"></label><input type="hidden" name="status" value="remis">`)}</div>
    <div class="card"><h2>Accès aux outils</h2><div class="tools">${tools.map((t) => { const r = access[t]; const st = r?.status || 'non_attribue';
      return `<button type="button" class="tool ${st}" data-tool="${esc(t)}" data-rid="${r?.id || ''}" data-st="${st}">${esc(t)}<small>${{ ouvert: 'ouvert', a_fermer: 'à fermer', ferme: 'fermé', non_attribue: '—' }[st] || esc(st)}</small></button>`; }).join('')}</div>
      <p class="small muted">Cliquez pour passer : — → ouvert → fermé. Au départ, les accès ouverts passent « à fermer ».</p></div>
    </section>
    <section class="dsec" data-ds="formations" ${DOSSIER_TAB === 'formations' ? '' : 'hidden'}>
    <div class="card"><h2>Formations et compétences</h2>${rec('training').map((r) => `<div class="absent"><span><strong>${esc(r.title)}</strong> <small class="muted">${esc(L.trainings[r.category]?.label || '')}${r.date ? ` · ${fr(r.date)}` : ''}</small>${r.details && r.details !== r.title ? `<small class="muted" style="display:block">${esc(r.details)}</small>` : ''}</span>
        <span>${r.due ? `<span class="pill ${r.expired ? 'bad' : r.soon ? 'warn' : 'ok'}">${r.expired ? 'à renouveler' : 'valable'} jusqu'au ${fr(r.due)}</span>` : ''} <button class="ghost small" data-rd="${r.id}">×</button></span></div>`).join('') || '<p class="muted small">Aucune formation enregistrée.</p>'}
      ${recForm('training', `<label>Type<select name="category">${Object.entries(L.trainings).map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('')}</select></label>
        <label>Intitulé<input name="title" required></label><label>Date<input type="date" name="date"></label><label>Organisme / remarque<input name="details"></label>`)}</div>
    </section>
    <section class="dsec" data-ds="entretiens" ${DOSSIER_TAB === 'entretiens' ? '' : 'hidden'}>
    <div class="card"><h2>Entretiens</h2><p class="small ${d.interview.overdue ? 'bad-t' : 'muted'}">Prochain entretien professionnel : ${fr(d.interview.next)}${d.interview.overdue ? ' (en retard)' : ''}${d.interview.bilan6_due ? ` · état des lieux à 6 ans le ${fr(d.interview.bilan6_due)}` : ''}</p>
      ${(d.module_interviews || []).map((i) => `<div class="absent"><span><strong>${esc(i.name)}</strong> <small class="muted">${fr(i.done_date)} · module Entretiens</small>${i.note ? `<small class="muted" style="display:block;white-space:pre-line">${esc(i.note)}</small>` : ''}</span></div>`).join('')}
      ${rec('interview').map((r) => `<div class="absent"><span><strong>${esc(L.interviews[r.category] || r.title)}</strong> <small class="muted">${fr(r.date)}</small> ${docBadge(r)}${r.details ? `<small class="muted" style="display:block;white-space:pre-line">${esc(r.details)}</small>` : ''}</span><button class="ghost small" data-rd="${r.id}">×</button></div>`).join('') || '<p class="muted small">Aucun entretien enregistré.</p>'}
      ${recForm('interview', `<label>Type<select name="category">${Object.entries(L.interviews).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label><label>Date<input type="date" name="date" required value="${today()}"></label>
        <label style="grid-column:1/-1">Compte rendu (souhaits d'évolution, formations envisagées…)<textarea name="details" rows="2"></textarea></label><input type="hidden" name="title" value="Entretien">`)}</div>
    </section>
    <section class="dsec" data-ds="notes" ${DOSSIER_TAB === 'notes' ? '' : 'hidden'}>
    <div class="card"><h2>Notes RH et discipline <small class="muted">(visibles du seul service RH)</small></h2>
      <p class="small muted">Chaque note se met à jour avec « Modifier » : seule la dernière version s'affiche, les anciennes restent dans « Historique ».</p>
      ${rec('note').filter((r) => r.category !== 'commentaire').map((r) => `<div class="note-item" data-nid="${r.id}"><div class="row" style="justify-content:space-between;align-items:flex-start"><span><strong>${esc(r.title)}</strong>${r.date ? ` <small class="muted">${fr(r.date)}</small>` : ''} ${docBadge(r)}${r.updated_at && r.versions ? ` <small class="muted">· mis à jour le ${fr(String(r.updated_at).slice(0, 10))}</small>` : ''}</span>
        <span class="vacts"><button type="button" class="ghost small" data-nedit="${r.id}">Modifier</button>${r.versions ? `<button type="button" class="ghost small" data-nhist="${r.id}">Historique (${r.versions})</button>` : ''}<button type="button" class="ghost small" data-rd="${r.id}">Supprimer</button></span></div>
        ${r.details ? `<div class="note-body ${String(r.details).length > 400 ? 'clamp' : ''}">${esc(r.details)}</div>${String(r.details).length > 400 ? '<button type="button" class="linklike small" data-nmore>Lire tout</button>' : ''}` : ''}<div class="nhist"></div></div>`).join('') || '<p class="muted small">Aucune note.</p>'}
      <details><summary class="small"><strong>Ajouter une note</strong></summary>${recForm('note', `<label>Objet<select name="category"><option value="suivi">Point de suivi</option><option value="remarque">Remarque</option><option value="felicitations">Félicitations</option><option value="rappel">Rappel à l'ordre</option><option value="avertissement">Avertissement</option><option value="autre">Autre</option></select></label>
        <label>Titre<input name="title" required></label><label>Date<input type="date" name="date" value="${today()}"></label><label style="grid-column:1/-1">Détail<textarea name="details" rows="3"></textarea></label>`)}</details></div>
    <div class="card"><h2>Journal du salarié</h2><p class="small muted">Commentaires de suivi et historique complet (embauche, entretiens, formations, matériel, documents, absences, arrêts), du plus récent au plus ancien.</p>
      ${recForm('note', `<input type="hidden" name="category" value="commentaire"><input type="hidden" name="title" value="Commentaire"><label style="grid-column:1/-1">Ajouter un commentaire<textarea name="details" rows="2" required placeholder="Point fait avec la salariée, à relancer le…"></textarea></label><label>Date<input type="date" name="date" value="${today()}"></label>`)}
      <div class="journal">${(d.history || []).slice(0, 40).map((h) => `<div class="jline"><small class="muted">${fr(h.date)}</small><span class="pill">${esc(h.type)}</span><span>${esc(h.text)}${h.details && h.details !== h.text ? `<small class="muted" style="display:block;white-space:pre-line">${esc(h.details)}</small>` : ''}</span></div>`).join('') || '<p class="muted small">Rien pour le moment.</p>'}
      ${(d.history || []).length > 40 ? `<details><summary class="small">Voir tout l'historique (${d.history.length})</summary>${d.history.slice(40).map((h) => `<div class="jline"><small class="muted">${fr(h.date)}</small><span class="pill">${esc(h.type)}</span><span>${esc(h.text)}</span></div>`).join('')}</details>` : ''}</div></div>
    </section>
    <section class="dsec" data-ds="documents" ${DOSSIER_TAB === 'documents' ? '' : 'hidden'}>
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Envoyer un document à ${esc(e.first_name)}</h2><a class="btnlike ghost small" href="#/modeles">Galerie et éditeur de modèles ›</a></div>
      <p class="small muted">Vos modèles de documents (mis en page comme dans l'éditeur) sont remplis avec les informations de ${esc(e.first_name)}. Aperçu, puis envoi dans son coffre-fort : à signer, à lire ou pour information.</p>
      <div id="dmodeles" class="muted small">Chargement…</div></div>
    <div class="card"><h2>Documents du coffre-fort (${d.documents.length})</h2>${d.documents.map((x) => `<div class="absent"><span>${esc(x.title)}</span><small class="muted">${esc(x.kind)} · ${fr(x.uploaded_at)}${x.action ? (x.action_done_at ? ' · signé' : ' · en attente de signature') : ''}</small></div>`).join('') || '<p class="muted small">Aucun document. Importez-les en lot dans l\'onglet « Importer l\'historique ».</p>'}</div>
    <details class="card"><summary><strong>Comptes rendus guidés</strong> <small class="muted">entretien professionnel, entretien annuel, convocation, avertissement… : ZotRH rédige à partir de vos réponses</small></summary>
      <p class="small muted">ZotRH rédige le document à partir de vos réponses, le dépose dans le coffre-fort du salarié et lui demande de le signer (entretiens) ou d'en accuser réception (courriers). La preuve (date, heure, empreinte du document) est conservée.</p>
      <form id="genf"><div class="grid"><label>Document<select name="template" id="gentpl">${Object.entries(d.templates).map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('')}</select></label>
        <label>Date<input type="date" name="date" required value="${today()}"></label></div><div id="gensec"></div>
        <button type="submit">Générer et envoyer au salarié</button></form></details>
    </section>
    <section class="dsec" data-ds="depart" ${DOSSIER_TAB === 'depart' ? '' : 'hidden'}>
    <div class="card"><h2>Départ</h2>${e.exit_date ? `<p>Départ le <strong>${fr(e.exit_date)}</strong> — ${esc(e.exit_reason || '')}</p>${e.exit_notes ? `<p class="small muted">${esc(e.exit_notes)}</p>` : ''}
      ${rec('checklist').filter((r) => r.category === 'fin_contrat').map((r) => `<div class="absent"><span>${esc(r.title)}</span>${r.status === 'ok' ? CL_STATUS.ok : `<button class="ghost small" data-done="${r.id}">Marquer fait</button>`}</div>`).join('')}`
    : `<form id="depf" class="grid"><label>Date de départ<input type="date" name="exit_date" required></label>
      <label>Motif<select name="exit_reason">${L.exit_reasons.map((x) => `<option>${esc(x)}</option>`).join('')}</select></label>
      <label style="grid-column:1/-1">Commentaire<input name="exit_notes" placeholder="Matériel remis, entretien de départ…"></label>
      <div><button type="submit" class="danger">Enregistrer le départ</button></div></form><p class="small muted">Le matériel passe « à restituer », les accès « à fermer », et la liste des documents de fin de contrat est créée.</p>`}</div>
    </section>`;
  const reload = () => suiviDossier(v, box, id);
  $('#back').addEventListener('click', () => viewSuivi(v));
  box.querySelectorAll('[data-dt]').forEach((b) => b.addEventListener('click', () => {
    DOSSIER_TAB = b.dataset.dt;
    box.querySelectorAll('[data-dt]').forEach((x) => x.classList.toggle('ghost', x !== b));
    box.querySelectorAll('.dsec').forEach((x) => { x.hidden = x.dataset.ds !== DOSSIER_TAB; });
  }));
  $('#dfiche')?.addEventListener('click', async () => { try { const r = await api('POST', `/api/materiel/fiche/${id}/envoyer`); toast(`Fiche envoyée à signer (${r.items} objet(s))`); reload(); } catch (err) { toast(err.message); } });
  box.querySelectorAll('[data-nmore]').forEach((b) => b.addEventListener('click', () => { b.previousElementSibling.classList.remove('clamp'); b.remove(); }));
  box.querySelectorAll('[data-nedit]').forEach((b) => b.addEventListener('click', () => {
    const r = d.records.find((x) => x.id === Number(b.dataset.nedit)), item = b.closest('.note-item');
    item.querySelector('.nhist').innerHTML = `<form class="grid nform"><label>Titre<input name="title" value="${esc(r.title || '')}" required></label><label>Date<input type="date" name="date" value="${r.date || today()}"></label>
      <label style="grid-column:1/-1">Texte à jour <small class="muted">(l'ancienne version est gardée dans l'historique)</small><textarea name="details" rows="6">${esc(r.details || '')}</textarea></label>
      <div class="row"><button type="submit">Enregistrer la mise à jour</button><button type="button" class="ghost" data-ncancel>Annuler</button></div></form>`;
    item.querySelector('[data-ncancel]').addEventListener('click', () => { item.querySelector('.nhist').innerHTML = ''; });
    onSubmit(item.querySelector('.nform'), async (x) => { await api('PUT', `/api/suivi/records/${r.id}`, x); toast('Note mise à jour'); reload(); });
  }));
  box.querySelectorAll('[data-nhist]').forEach((b) => b.addEventListener('click', async () => {
    const zone = b.closest('.note-item').querySelector('.nhist');
    if (zone.innerHTML) { zone.innerHTML = ''; return; }
    const h = await api('GET', `/api/suivi/records/${b.dataset.nhist}/historique`);
    zone.innerHTML = `<div class="note-versions">${h.map((x) => `<div><small class="muted">Version remplacée le ${dateTime(x.changed_at + 'Z')}${x.changed_by ? ` par ${esc(x.changed_by)}` : ''}</small><strong style="display:block">${esc(x.title || '')}${x.date ? ` <small class="muted">${fr(x.date)}</small>` : ''}</strong><div class="note-body">${esc(x.details || '')}</div></div>`).join('')}</div>`;
  }));
  // Modèles de documents : aperçu et envoi à ce salarié
  (async () => {
    const zone = $('#dmodeles'); if (!zone) return;
    const m = await api('GET', '/api/modeles').catch(() => null);
    if (!m) { zone.textContent = 'Indisponible.'; return; }
    const ACT = { sign: 'à signer', ack: 'à lire', none: 'pour information' };
    zone.innerHTML = `${m.templates.length ? m.templates.map((t) => `<div class="absent"><span><strong>${esc(t.title)}</strong> <small class="muted">${esc(ACT[t.action] || '')}</small></span><span class="vacts"><button type="button" class="ghost small" data-dmprev="${t.id}">Aperçu</button><button type="button" class="small" data-dmsend="${t.id}">Envoyer</button></span></div>`).join('')
      : '<p class="small">Aucun modèle pour le moment.</p>'}
      <details><summary class="small"><strong>Partir d'un modèle de la galerie</strong></summary><div class="row" style="flex-wrap:wrap;gap:6px;margin-top:6px">${Object.entries(m.galerie).map(([k, g]) => `<button type="button" class="ghost small" data-dmgal="${k}">${esc(g.title)}</button>`).join('')}</div>
      <p class="small muted">Le modèle est ajouté à vos modèles (modifiable dans l'éditeur), puis vous pouvez l'envoyer.</p></details>`;
    zone.querySelectorAll('[data-dmprev]').forEach((b) => b.addEventListener('click', () => previewDoc(`/api/modeles/${b.dataset.dmprev}/apercu.pdf?employee_id=${id}`, 'Aperçu')));
    zone.querySelectorAll('[data-dmsend]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm(`Envoyer ce document dans le coffre-fort de ${e.first_name} ?`)) return;
      try { await api('POST', `/api/modeles/${b.dataset.dmsend}/envoyer`, { employee_ids: [id] }); toast('Document envoyé'); reload(); } catch (err) { toast(err.message); }
    }));
    zone.querySelectorAll('[data-dmgal]').forEach((b) => b.addEventListener('click', async () => { try { await api('POST', '/api/modeles', { preset: b.dataset.dmgal }); toast('Modèle ajouté à vos modèles'); DOSSIER_TAB = 'documents'; reload(); } catch (err) { toast(err.message); } }));
  })();
  // Synthèse imprimable pour un entretien individuel ou un point salarié
  $('#dprep').addEventListener('click', () => {
    const notesAll = d.records.filter((r) => r.kind === 'note');
    const w = window.open('', '_blank'); if (!w) { toast('Autorisez les fenêtres pour imprimer'); return; }
    const sec = (t, body) => (body ? `<h2>${esc(t)}</h2>${body}` : '');
    w.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Synthèse ${pn(e)}</title><style>body{font:14px/1.5 system-ui,sans-serif;max-width:800px;margin:24px auto;padding:0 16px;color:#222}h1{font-size:20px}h2{font-size:15px;color:#7a1f35;border-bottom:1px solid #ddd;padding-bottom:4px;margin-top:22px}.m{color:#666;font-size:12px}pre{white-space:pre-wrap;font:inherit;margin:4px 0 10px}li{margin:3px 0}@media print{button{display:none}}</style></head><body>
      <button onclick="print()">Imprimer / PDF</button><h1>${pn(e)}</h1><p class="m">${esc([e.job_title, e.department, e.site_name].filter(Boolean).join(' · '))} · ${esc(CONTRACTS[e.contract_type] || '')} depuis le ${fr(e.start_date)} · synthèse du ${fr(today())}</p>
      ${sec('Entretien professionnel', `<p>Dernier : ${d.interview.last ? fr(d.interview.last) : 'aucun'} · prochain : ${fr(d.interview.next)}${d.interview.overdue ? ' (à faire)' : ''}</p>`)}
      ${sec('Notes, remarques et discipline', notesAll.map((r) => `<p><strong>${esc(r.title)}</strong> <span class="m">${fr(r.date)}</span></p><pre>${esc(r.details || '')}</pre>`).join(''))}
      ${sec('Entretiens passés', [...(d.module_interviews || []).map((i) => `<li>${esc(i.name)} — ${fr(i.done_date)}${i.note ? ` : ${esc(i.note)}` : ''}</li>`), ...d.records.filter((r) => r.kind === 'interview').map((r) => `<li>${esc(L.interviews[r.category] || r.title)} — ${fr(r.date)}${r.details ? ` : ${esc(r.details)}` : ''}</li>`)].join('') ? `<ul>${[...(d.module_interviews || []).map((i) => `<li>${esc(i.name)} — ${fr(i.done_date)}${i.note ? ` : ${esc(i.note)}` : ''}</li>`), ...d.records.filter((r) => r.kind === 'interview').map((r) => `<li>${esc(L.interviews[r.category] || r.title)} — ${fr(r.date)}${r.details ? ` : ${esc(r.details)}` : ''}</li>`)].join('')}</ul>` : '')}
      ${sec('Formations', d.records.filter((r) => r.kind === 'training').length ? `<ul>${d.records.filter((r) => r.kind === 'training').map((r) => `<li>${esc(r.title)}${r.date ? ` — ${fr(r.date)}` : ''}${r.due ? ` (valable jusqu'au ${fr(r.due)})` : ''}</li>`).join('')}</ul>` : '')}
      ${sec('Matériel', d.records.filter((r) => r.kind === 'equipment' && !['restitue', 'perdu', 'hs'].includes(r.status)).length ? `<ul>${d.records.filter((r) => r.kind === 'equipment' && !['restitue', 'perdu', 'hs'].includes(r.status)).map((r) => `<li>${esc(r.title)}${r.ref ? ` (n° ${esc(r.ref)})` : ''}</li>`).join('')}</ul>` : '')}
      ${sec('Intégration', `<ul>${Object.entries(d.checklist.items).map(([k, st]) => `<li>${esc(L.checklist[k] || k)} : ${esc(st)}</li>`).join('')}</ul>`)}
      <h2>Points abordés</h2><p class="m">À compléter pendant l'entretien.</p><div style="height:220px;border:1px dashed #ccc;border-radius:6px"></div></body></html>`);
    w.document.close();
  });
  api('GET', `/api/employees/${id}/perso`).then((p) => { const f = $('#sif'); if (!f) return; f.perso_phone.value = p.phone || ''; f.perso_email.value = p.email || ''; }).catch(() => {});
  onSubmit($('#sif'), async ({ perso_phone, perso_email, ...x }) => {
    await api('PUT', `/api/employees/${id}/perso`, { phone: perso_phone || '', email: perso_email || '' });
    await api('PUT', `/api/suivi/${id}`, x); toast('Dossier mis à jour'); reload();
  });
  box.querySelectorAll('.recf').forEach((f) => onSubmit(f, async (x) => { await api('POST', `/api/suivi/${id}/records`, { ...x, kind: f.dataset.kind }); toast('Ajouté'); reload(); }));
  box.querySelectorAll('[data-rd]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Supprimer cet élément ?')) return; await api('DELETE', `/api/suivi/records/${b.dataset.rd}`); reload(); }));
  box.querySelectorAll('[data-rs]').forEach((s) => s.addEventListener('change', async () => { await api('PUT', `/api/suivi/records/${s.dataset.rs}`, { status: s.value }); toast('Statut mis à jour'); }));
  box.querySelectorAll('[data-done]').forEach((b) => b.addEventListener('click', async () => { await api('PUT', `/api/suivi/records/${b.dataset.done}`, { status: 'ok' }); reload(); }));
  box.querySelectorAll('[data-cl]').forEach((b) => b.addEventListener('click', async () => { await api('POST', `/api/suivi/${id}/records`, { kind: 'checklist', category: b.dataset.cl, title: L.checklist[b.dataset.cl], status: 'ok', date: today() }); reload(); }));
  box.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', async () => {
    const next = { non_attribue: 'ouvert', ouvert: 'ferme', a_fermer: 'ferme', ferme: 'ouvert' }[b.dataset.st] || 'ouvert';
    if (b.dataset.rid) await api('PUT', `/api/suivi/records/${b.dataset.rid}`, { status: next, date: today() });
    else await api('POST', `/api/suivi/${id}/records`, { kind: 'access', title: b.dataset.tool, status: next, date: today() });
    reload();
  }));
  const secs = () => {
    const t = d.templates[$('#gentpl').value];
    $('#gensec').innerHTML = t.sections.map((x, i) => `<label>${esc(x)}<textarea data-sec="${i}" rows="2"></textarea></label>`).join('')
      + `<p class="small muted">${t.action === 'sign' ? 'Le salarié signera électroniquement.' : t.action === 'ack' ? 'Le salarié accusera réception électroniquement.' : 'Document informatif, sans signature.'}${t.legal ? ` ${esc(t.legal)}` : ''}</p>`;
  };
  $('#gentpl').addEventListener('change', secs); secs();
  onSubmit($('#genf'), async (x) => {
    const t = d.templates[x.template];
    const answers = {}; box.querySelectorAll('[data-sec]').forEach((ta) => { if (ta.value.trim()) answers[t.sections[Number(ta.dataset.sec)]] = ta.value; });
    if (x.template === 'avertissement' && !confirm('Notifier un avertissement ? C\'est une sanction disciplinaire versée au dossier du salarié.')) return;
    const r = await api('POST', `/api/suivi/${id}/generate`, { template: x.template, date: x.date, answers });
    toast(`${r.title} : déposé dans le coffre-fort${r.action ? ', en attente du salarié' : ''}`); reload();
  });
  if ($('#depf')) onSubmit($('#depf'), async (x) => { if (!confirm('Enregistrer le départ de ce salarié ?')) return; await api('POST', `/api/suivi/${id}/depart`, x); toast('Départ enregistré'); reload(); });
}

// ---------------- Groupe (plusieurs sociétés) ----------------
async function viewGroupe(v) {
  const [ov, acc] = await Promise.all([api('GET', '/api/group/overview').catch((e) => ({ error: e.message })), ME.user.role === 'admin' ? api('GET', '/api/group/access').catch(() => null) : null]);
  v.innerHTML = `<h1>Groupe${ov.group ? ` — ${esc(ov.group.name)}` : ''}</h1>
    ${ov.error ? `<div class="card">${esc(ov.error)}</div>` : `
    <div class="grid">
      <div class="card"><div class="muted small">Effectif du groupe</div><div class="kpi">${ov.totals.headcount}</div><div class="small muted">${num(ov.totals.etp)} ETP · ${ov.totals.apprentices} apprenti(s)</div></div>
      ${ov.regions.map((r) => `<div class="card"><div class="muted small">${esc(r.region)}</div><div class="kpi">${r.headcount}</div><div class="small muted">${r.companies} société(s) · ${num(r.etp)} ETP${r.cost ? ` · coût ${euros(r.cost * 100)}` : ''}</div></div>`).join('')}
    </div>
    ${ov.companies.map((c) => {
      const stat = (n, l, warn) => `<div class="gstat"><strong class="${warn && n ? 'warnt' : ''}">${n}</strong><span>${l}</span></div>`;
      const sl = c.site_list || [];
      return `<div class="card gco">
      <div class="gco-h"><div><h2>${esc(c.name)}</h2><span class="muted small">${c.siren ? `SIREN ${esc(c.siren)}` : ''}${c.region ? ` · ${esc(c.region)}` : ''}</span></div>
        <div>${ME.companies.some((m) => m.company_id === c.id) && c.id !== ME.company.id ? `<button class="ghost small" data-go="${c.id}">Ouvrir</button>` : c.id === ME.company.id ? '<span class="pill ok">société ouverte</span>' : ''}</div></div>
      <div class="gstats">${stat(c.headcount, 'salariés')}${stat(num(c.etp), 'ETP')}${stat(c.apprentices, 'apprentis')}${stat(c.cdd_ending, `fins de contrat dans les 45 jours${c.cdd_ending && c.ending_detail ? ` (${[c.ending_detail.cdd && `${c.ending_detail.cdd} CDD`, c.ending_detail.apprentissage && `${c.ending_detail.apprentissage} apprenti${c.ending_detail.apprentissage > 1 ? 's' : ''}`, c.ending_detail.stage && `${c.ending_detail.stage} stage${c.ending_detail.stage > 1 ? 's' : ''}`].filter(Boolean).join(', ')})` : ''}`, true)}${stat(c.departures_12m, 'départs sur 12 mois')}${stat(c.pending_leaves + c.pending_time, 'demandes à valider', true)}${stat(c.medical_todo, 'visites médicales à faire (stagiaires exclus)', true)}${stat(c.payroll ? monthLabel(c.payroll.period) : '—', c.payroll ? `dernière paie · ${euros(c.payroll.cost * 100)}` : 'dernière paie')}</div>
      <h3 class="gco-t">Établissements</h3>
      ${sl.length ? `<div class="table-wrap"><table class="gsites"><thead><tr><th>Établissement</th><th>SIRET</th><th class="num">Salariés</th></tr></thead><tbody>
        ${sl.map((s) => `<tr><td>${s.none ? `<span class="muted">${esc(s.name)}</span>` : `<strong>${esc(s.name)}</strong>`}</td><td>${s.siret ? esc(String(s.siret).replace(/^(\d{3})(\d{3})(\d{3})(\d{5})$/, '$1 $2 $3 $4')) : s.none ? '' : '<span class="muted small">à renseigner</span>'}</td><td class="num"><strong>${s.headcount}</strong></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted small">Aucun établissement : ajoutez-les dans Paramètres → Sites, avec leur SIRET.</p>'}
    </div>`;
    }).join('')}
    <div>
      <p class="small muted" style="margin:0 4px 16px">${ov.viewer ? 'Vue gérant : lecture seule, consolidée sur toutes les sociétés du groupe. La gestion reste aux administrateurs de chaque société.' : 'Vue des sociétés que vous administrez.'} Chaque société (SIREN) garde sa paie, sa DSN et ses registres séparés.</p></div>`}
    ${ME.user.role === 'admin' ? `<div class="grid2"><div class="card"><h2>Ajouter une société au groupe</h2>
      <p class="small muted">Pour une société sous un autre SIREN (ex. filiale en France). Un nouvel établissement de la même société (même SIREN) s'ajoute dans Paramètres → Sites, avec son SIRET.</p>
      <form id="ncf" class="grid"><label>Raison sociale<input name="name" required></label><label>SIRET du siège<input name="siret" inputmode="numeric" pattern="\\d{14}"></label>
        <label>Secteur de gestion<input name="region" placeholder="France, Réunion…" list="regions"></label><datalist id="regions"><option>Réunion</option><option>France</option></datalist><div><button type="submit">Créer la société</button></div></form></div>
    <div class="card"><h2>Accès par société</h2>
      ${acc ? `${acc.viewers.map((x) => `<div class="absent"><span>${esc(x.email)}</span><span><span class="pill ok">gérant (tout le groupe)</span> <button class="ghost small" data-rmv="${x.user_id}">Retirer</button></span></div>`).join('')}
      ${acc.rows.map((x) => `<div class="absent"><span>${x.name ? `<strong>${esc(x.name)}</strong><small class="muted" style="display:block">${esc(x.email)}</small>` : esc(x.email)}</span><span><span class="pill">${x.role === 'admin' ? 'administrateur' : 'responsable'}</span> ${esc(x.company)} <button class="ghost small" data-rma="${x.user_id}" data-co="${x.company_id}">Retirer</button></span></div>`).join('')}
      ${(acc.pending || []).map((x) => `<div class="absent"><span>${x.name ? `<strong>${esc(x.name)}</strong><small class="muted" style="display:block">${esc(x.email)}</small>` : esc(x.email)}</span><span><span class="pill warn">invitation envoyée</span> <span class="pill">${{ admin: 'administrateur', manager: 'responsable', gerant: 'gérant', gerant_admin: 'gérant administrateur' }[x.role] || x.role}</span> <button class="ghost small" data-rmi="${x.id}">Annuler</button></span></div>`).join('')}
      <h2 style="margin-top:18px">Inviter une personne</h2>
      <p class="small muted">Indiquez son nom et son e-mail : elle reçoit un lien et choisit elle-même son mot de passe. Personne d'autre ne le connaît.</p>
      <form id="gaf" class="grid"><label>Prénom<input name="first_name" required autocomplete="off"></label><label>Nom<input name="last_name" required autocomplete="off"></label>
        <label style="grid-column:1/-1">E-mail<input type="email" name="email" required autocomplete="off"></label>
        <label>Rôle<select name="role"><option value="admin">Administrateur RH de la société</option><option value="manager">Responsable</option><option value="gerant">Gérant (vue de tout le groupe, lecture seule)</option><option value="gerant_admin">Gérant qui gère aussi (administrateur)</option></select></label>
        <p class="small muted" style="grid-column:1/-1;margin:0">« Gérant qui gère aussi » : pour le gérant qui touche à tout. Il voit tout le groupe et administre la société choisie (paie, salariés, paramètres). Il compte parmi les 2 administrateurs maximum.</p>
        <label>Société<select name="company_id">${acc.companies.map((c) => `<option value="${c.id}" ${c.id === ME.company.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label><div><button type="submit">Envoyer l'invitation</button></div></form>` : ''}</div></div>` : ''}`;
  v.querySelectorAll('[data-rmi]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Annuler cette invitation ? Le lien ne fonctionnera plus.')) return; try { await api('DELETE', `/api/group/invite/${b.dataset.rmi}`); toast('Invitation annulée'); viewGroupe(v); } catch (e) { toast(e.message); } }));
  v.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', async () => { await api('POST', '/api/session/company', { company_id: Number(b.dataset.go) }); ME = null; location.hash = ''; router(); }));
  if ($('#ncf')) onSubmit($('#ncf'), async (d) => { await api('POST', '/api/companies', d); toast('Société ajoutée au groupe'); ME = null; router(); });
  if ($('#gaf')) onSubmit($('#gaf'), async (d) => {
    const r = await api('POST', '/api/group/access', { ...d, company_id: Number(d.company_id) });
    if (!r.invited) { toast('Accès donné : cette personne avait déjà un compte, elle se connecte avec son mot de passe habituel'); viewGroupe(v); return; }
    // Invitation du gérant : e-mail envoyé (Brevo) ou message prêt à copier
    const box = document.createElement('div'); box.className = 'overlay';
    const who = `${d.first_name} ${String(d.last_name).toUpperCase()}`.trim();
    box.innerHTML = `<div class="card dialog"><h2>Invitation de ${esc(who)}</h2>
      <p class="small">${r.emailed ? `L'invitation est partie par e-mail à <strong>${esc(d.email)}</strong>. Voici le message envoyé :` : `Les e-mails automatiques ne sont pas activés${r.email_error ? ` (${esc(r.email_error)})` : ''} : copiez ce message et envoyez-le-lui (e-mail, WhatsApp…).`}</p>
      <div class="mailprev"><div class="small muted">Objet : ${esc(r.preview.subject)}</div><p>${esc(r.preview.title)}</p>${r.preview.lines.map((l) => `<p class="small">${esc(l)}</p>`).join('')}<p><span class="btnlike small">Créer mon accès</span></p></div>
      <div class="row"><button type="button" id="gicopy">Copier le message avec le lien</button><button type="button" class="ghost" id="gix">Fermer</button></div>
      <p class="small muted">Le lien est valable 7 jours. Cette personne choisit elle-même son mot de passe.${d.role === 'gerant' ? " Le gérant n'a accès qu'à la vue de pilotage, en lecture seule." : d.role === 'gerant_admin' ? " Ce gérant aura aussi les droits d'administrateur de la société." : ''}</p></div>`;
    document.body.appendChild(box);
    box.querySelector('#gicopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.preview.text); toast('Message copié'); } catch { prompt('Copiez ce message :', r.preview.text); } });
    box.querySelector('#gix').addEventListener('click', () => { box.remove(); viewGroupe(v); });
  });
  v.querySelectorAll('[data-rmv]').forEach((b) => b.addEventListener('click', async () => { try { await api('DELETE', '/api/group/access', { user_id: Number(b.dataset.rmv), role: 'gerant' }); viewGroupe(v); } catch (e) { toast(e.message); } }));
  v.querySelectorAll('[data-rma]').forEach((b) => b.addEventListener('click', async () => { try { await api('DELETE', '/api/group/access', { user_id: Number(b.dataset.rma), company_id: Number(b.dataset.co) }); viewGroupe(v); } catch (e) { toast(e.message); } }));
}

// ---------------- Paie ----------------
const VAR_LABELS = {
  overtime_25: 'Heures sup à 25 % (h)', overtime_50: 'Heures sup à 50 % (h)', complementary: 'Heures complémentaires (h)',
  entry_exit_hours: 'Absence entrée / sortie (h)', absence_hours_unpaid: 'Absence non rémunérée (h)', sick_hours: 'Absence maladie (h)',
  sick_maintain_pct: 'Maintien de salaire maladie (%)', ijss_cents: 'IJSS perçues (centimes)', bonus_cents: 'Prime (centimes)',
  holiday_hours: 'Heures travaillées un jour férié', pas_rate: 'Taux de prélèvement à la source (%)',
  expenses_cents: 'Frais remboursés, non soumis (centimes)', stage_hours: 'Stage : heures de présence du mois',
  aen_cents: 'Avantage en nature (centimes)', advance_cents: 'Acompte déjà versé (centimes)', meal_count: 'Titres-restaurant (nombre)', km: 'Frais kilométriques (km)',
};
let PAIE_PERIOD = null;
/** Droit à la LODEOM : questionnaire et points de vigilance. */
async function lodeomEligibility(box) {
  const e = await api('GET', '/api/lodeom');
  const lvl = { high: 'high', medium: 'medium', low: 'low' };
  box.innerHTML = `${e.issues.map((i) => `<div class="alert ${lvl[i.level] || 'low'}">${esc(i.text)}</div>`).join('')}${e.ok.map((x) => `<div class="small">✓ ${esc(x)}</div>`).join('')}
    <p class="small">Barème appliqué : <strong>${esc(e.bareme)}</strong> · effectif retenu : <strong>${e.headcount}</strong> salarié(s)${e.eligible === false ? ' · <strong>réduction générale appliquée à la place</strong>' : ''}</p>
    <details ${e.info.secteur ? '' : 'open'}><summary><strong>Questionnaire LODEOM</strong> <small class="muted">${e.info.answered_at ? `répondu le ${fr(e.info.answered_at)}` : 'à remplir'}</small></summary>
    <form id="lodf"><label>Secteur d'activité<select name="secteur"><option value="">— Choisir —</option>${Object.entries(e.secteurs).map(([k, l]) => `<option value="${k}" ${e.info.secteur === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label class="row small"><input type="checkbox" name="ca_50m" ${e.info.ca_50m !== false ? 'checked' : ''} style="width:auto"> Chiffre d'affaires annuel inférieur à 50 millions d'euros</label>
      <label class="row small"><input type="checkbox" name="a_jour" ${e.info.a_jour !== false ? 'checked' : ''} style="width:auto"> À jour des déclarations et paiements Urssaf (ou plan d'apurement respecté)</label>
      <button type="submit">Enregistrer</button></form>
    <p class="small muted">Sources : fiche Urssaf « Exonération Lodeom » et BOSS. En cas de doute sur le secteur, demandez confirmation à l'Urssaf (messagerie de votre espace) : la réponse écrite vous protège.</p></details>`;
  onSubmit(box.querySelector('#lodf'), async (d) => { if (!d.secteur) throw new Error('Choisissez le secteur'); await api('PUT', '/api/lodeom', d); toast('Questionnaire enregistré : relancez le calcul de la paie'); lodeomEligibility(box); });
}
async function lodeomCheck(box, period, online) {
  box.innerHTML = '<p class="muted small">Contrôle en cours…</p>';
  const r = await api('GET', `/api/lodeom/${period}${online ? '?online=1' : ''}`);
  const st = { ok: '<span class="pill ok">conforme</span>', gap: '<span class="pill bad">écart</span>', info: '<span class="pill">apprenti</span>', unknown: '<span class="pill warn">à recalculer</span>' };
  const eur = (x) => (x == null ? '—' : euros(Math.round(x * 100)));
  box.innerHTML = `<p class="small">${r.summary.gaps ? `<strong class="warn-t">${r.summary.gaps} bulletin(s) avec un écart</strong>` : '<strong>Tous les bulletins sont conformes à la formule officielle.</strong>'}
      ${r.summary.regul ? ` · Régularisation annuelle cumulée : <strong>${eur(r.summary.regul)}</strong>` : ''}${online ? ` · Simulateur Urssaf : ${r.summary.online_gaps ? `<strong class="warn-t">${r.summary.online_gaps} écart(s) de plus de 1 €</strong>` : 'concordant'}` : ''}</p>
    <div class="table-wrap"><table><thead><tr><th>Salarié</th><th class="num">Brut / SMIC</th><th>Zone</th><th class="num">Appliquée</th><th class="num">Recalculée</th><th>Contrôle</th><th class="num">Cumul de l'année : due / appliquée</th><th class="num">À régulariser</th>${online ? '<th class="num">Simulateur Urssaf</th>' : ''}</tr></thead><tbody>
      ${r.rows.map((x) => `<tr><td>${esc(x.name)}</td><td class="num">${x.ratio != null ? `${num(x.ratio)} × SMIC` : '—'}</td><td>${esc(x.zone || x.note || '')}</td><td class="num">${eur(x.applied)}</td><td class="num">${eur(x.expected)}</td><td>${st[x.status] || ''}</td>
        <td class="num">${x.year ? `${eur(x.year.due)} / ${eur(x.year.applied)}` : '—'}</td><td class="num">${x.year && Math.abs(x.year.regul) > 0.05 ? `<strong>${eur(x.year.regul)}</strong>` : '—'}</td>
        ${online ? `<td class="num">${x.online ? (x.online.error ? `<small class="muted">${esc(x.online.error)}</small>` : `${eur(x.online.amount)}${Math.abs(x.online.diff) > 1 ? ` <span class="pill warn">${eur(x.online.diff)}</span>` : ''}`) : '—'}</td>` : ''}</tr>`).join('') || `<tr><td colspan="${online ? 9 : 8}" class="muted">Aucun bulletin.</td></tr>`}</tbody></table></div>
    <p class="small muted">« Recalculée » : formule officielle (seuils et paramètre T du moteur Urssaf) appliquée au brut et au SMIC du mois. « À régulariser » : réduction due sur le cumul de l'année moins les réductions déjà appliquées (régularisation progressive) ; elle se reporte en DSN avec le code de régularisation. ${r.note ? esc(r.note) : ''}</p>`;
}

/** Moteurs et contrôles de la paie : au choix de l'entreprise. */
async function controlsCard(box) {
  const c = await api('GET', '/api/controles');
  box.innerHTML = `<h2>Moteurs et contrôles de la paie</h2>
    <p class="small">Moteur principal : <strong>moteur officiel de l'Urssaf</strong> (« modèle social »), toujours actif et mis à jour chaque nuit. Ajoutez les contrôles que vous souhaitez :</p>
    <form id="ctrlf">
      <label class="row small" style="flex-wrap:nowrap;align-items:flex-start"><input type="checkbox" name="urssaf_online" ${c.urssaf_online ? 'checked' : ''} style="width:auto;margin-top:3px"> <span><strong>Deuxième avis du simulateur public de l'Urssaf</strong> pour la LODEOM (en ligne : seuls le salaire brut et l'effectif sont envoyés, sans nom).</span></label>
      <label class="row small" style="flex-wrap:nowrap;align-items:flex-start"><input type="checkbox" name="vm_ref" ${c.vm_ref ? 'checked' : ''} style="width:auto;margin-top:3px"> <span><strong>Taux de versement mobilité de référence</strong> quand aucun taux n'est saisi pour un site (source : ${esc(c.vm_ref_source)}). Un avertissement rappelle de le confirmer.</span></label>
      <label class="small" style="display:block;margin-top:8px"><strong>Double calcul avec OpenFisca</strong> (moteur libre de l'administration, indépendant de l'Urssaf) : adresse du service installé sur votre serveur
        <span class="row" style="flex-wrap:nowrap;margin-top:4px"><input name="openfisca_url" value="${esc(c.openfisca_url)}" placeholder="http://127.0.0.1:5055 (vide = désactivé)" data-allow-empty="1" style="flex:1"><button type="button" class="ghost" id="oftest">Tester</button></span></label>
      <p class="small muted">Installation sur le serveur (une fois, environ 500 Mo de mémoire) : <code>bash /opt/zotrh/deploy/openfisca-install.sh</code>. OpenFisca compare les cotisations salariales, le net et le taux de versement mobilité ; il ne couvre ni la LODEOM ni la taxe sur les salaires des Outre-mer.</p>
      <button type="submit">Enregistrer</button></form><div id="ofres"></div>`;
  onSubmit(box.querySelector('#ctrlf'), async (d) => { await api('PUT', '/api/controles', { urssaf_online: d.urssaf_online, vm_ref: d.vm_ref, openfisca_url: d.openfisca_url || '' }); toast('Contrôles enregistrés'); controlsCard(box); });
  box.querySelector('#oftest').addEventListener('click', async () => {
    const r = await api('POST', '/api/controles/openfisca/test').catch((e) => ({ ok: false, error: e.message }));
    box.querySelector('#ofres').innerHTML = r.ok ? `<div class="alert info">OpenFisca répond${r.version ? ` (version ${esc(r.version)})` : ''}.</div>` : `<div class="alert medium">OpenFisca injoignable : ${esc(r.error || '')}. Enregistrez d'abord l'adresse, puis testez.</div>`;
  });
}
async function openfiscaCheck(box, period) {
  box.innerHTML = '<p class="muted small">Double calcul en cours…</p>';
  const r = await api('GET', `/api/openfisca/${period}`);
  const eur = (x) => (x == null ? '—' : euros(Math.round(x * 100)));
  const st = { ok: '<span class="pill ok">concordant</span>', gap: '<span class="pill bad">écart</span>', skip: '<span class="pill">non comparé</span>', error: '<span class="pill warn">erreur</span>' };
  box.innerHTML = `<p class="small">${r.gaps ? `<strong class="warn-t">${r.gaps} bulletin(s) avec un écart entre les deux moteurs</strong>` : '<strong>Les deux moteurs concordent sur tous les bulletins comparés.</strong>'}</p>
    <div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Résultat</th><th class="num">Cotisations salariales ZotRH / OpenFisca</th><th class="num">Net avant impôt ZotRH / OpenFisca</th><th>Versement mobilité</th></tr></thead><tbody>
    ${r.rows.map((x) => `<tr><td>${esc(x.name)}</td><td>${st[x.status] || ''}${x.note ? ` <small class="muted">${esc(x.note)}</small>` : ''}${(x.gaps || []).map((g) => `<small class="warn-t" style="display:block">${esc(g)}</small>`).join('')}</td>
      <td class="num">${x.legal ? `${eur(x.legal.zotrh)} / ${eur(x.legal.openfisca)}` : '—'}</td><td class="num">${x.net ? `${eur(x.net.zotrh)} / ${eur(x.net.openfisca)}` : '<small class="muted">mutuelle ou prévoyance : non comparé</small>'}</td>
      <td>${x.vm ? `${x.vm.site != null ? `${num(x.vm.site)} %` : '—'} / ${num(x.vm.openfisca)} %` : '—'}</td></tr>`).join('')}</tbody></table></div>`;
}

/** Numéros de comptes du journal de paie, modifiables. */
async function comptaAccounts(box) {
  const a = await api('GET', '/api/compta/comptes');
  box.innerHTML = `<form id="cptf"><div class="grid">${Object.entries(a).map(([k, x]) => `<label>${esc(x.label)}<input name="${k}" value="${esc(x.account)}" maxlength="12"></label>`).join('')}</div>
    <button type="submit">Enregistrer</button></form><p class="small muted">Le CSV s'importe dans la plupart des logiciels comptables (journal PAIE, une écriture au dernier jour du mois). Débit = crédit : un écart d'arrondi éventuel est isolé sur son compte.</p>`;
  onSubmit(box.querySelector('#cptf'), async (d) => { await api('PUT', '/api/compta/comptes', d); toast('Comptes enregistrés'); comptaAccounts(box); });
}

async function viewPaie(v) {
  const period = PAIE_PERIOD || today().slice(0, 7); // mois de salaire (calendaire)
  PAIE_PERIOD = period;
  const [data, st, veille] = await Promise.all([api('GET', `/api/paie/${period}`), api('GET', '/api/paie/settings'), api('GET', '/api/veille').catch((e) => ({ error: e.message }))]);
  const done = data.rows.filter((r) => r.totals);
  const sum = (k) => done.reduce((s, r) => s + (r.totals[k] || 0), 0);
  setTimeout(() => api('GET', '/api/effectif').then((e) => { const x = $('#cfpline'); if (x && e.cfp) x.innerHTML = `<p class="small muted">Effectif retenu ${e.year} : <strong>${e.retained}</strong> · formation professionnelle <strong>${String(e.cfp.rate).replace('.', ',')} %</strong> (${esc(e.cfp.reason)})${e.cfp.estimated ? ' · <a href="#/parametres">à vérifier avec l\'effectif officiel Urssaf</a>' : ''}</p>`; }).catch(() => {}), 0);
  v.innerHTML = `<h1>Paie</h1><div id="cfpline"></div>${modeEmploi('paie', ['<strong>Avant de calculer</strong>, vérifiez les variables du mois (absences, arrêts, heures, primes) dans Paie › Absences et variables.',
      '<strong>Calculez</strong> : ZotRH fait les bulletins avec le moteur officiel de l\'Urssaf et affiche des alertes (SMIC, minimum conventionnel, taux manquant…). Lisez chaque alerte avant de valider.',
      '<strong>Validez</strong> : les bulletins arrivent dans le coffre-fort des salariés. En cas d\'erreur découverte après coup, on corrige en reprenant le mois (avant la DSN) ou en régularisant le mois suivant.',
      '<strong>Déclarez</strong> la DSN sur net-entreprises avant le 5 ou le 15 du mois suivant, puis <strong>payez</strong> avec le fichier de virement (Paie › Virements).',
      'Un mot inconnu sur le bulletin ? Menu Équipe › <a href="#/apprendre">Apprendre</a>, micro-formation « Ma première paie ».'])}
    ${data.payroll_live ? '' : `<div class="alert medium">Mode <strong>paie à blanc</strong> : ZotRH calcule les bulletins en parallèle de votre paie actuelle. Comparez-les avec vos bulletins (bouton « Comparer »), puis passez en production dans les paramètres ci-dessous quand les écarts sont nuls.</div>`}
    <div class="card row" style="justify-content:space-between">
      <div class="row"><label style="margin:0">Mois<input type="month" id="pper" value="${period}"></label>
        <button id="prun">Calculer la paie</button>
        <label class="ghost-file"><input type="file" id="pcmp" accept="application/pdf" hidden><span class="btnlike">Comparer avec mes bulletins actuels (PDF)</span></label></div>
      <button id="pval" class="secondary" ${data.payroll_live && done.some((r) => r.status === 'draft') ? '' : 'disabled'}>Valider et publier les bulletins</button></div>
    <div id="pcmpres"></div>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>Salarié</th><th>Contrat</th><th class="num">Brut</th><th class="num">Cotis. salariales</th><th class="num">Net avant impôt</th><th class="num">Impôt (PAS)</th><th class="num">Net payé</th><th class="num">Coût employeur</th><th>Statut</th></tr></thead>
      <tbody>${data.rows.map((r) => `<tr><td><strong>${esc(r.name)}</strong>${r.matricule ? `<small class="muted" style="display:block">${esc(r.matricule)}</small>` : ''}
          ${(r.warnings || []).map((w) => `<small class="warn-t" style="display:block;white-space:normal">${ICO.alert} ${esc(w)}</small>`).join('')}
          ${r.totals ? `<span class="slipbtns"><button class="ghost small" data-pd="${r.employee_id}">Détail</button><button class="ghost small" data-pp="${r.employee_id}">PDF</button></span>` : ''}</td>
        <td>${CONTRACTS[r.contract_type]}</td>
        ${r.totals ? `<td class="num">${euros(r.brut * 100)}</td><td class="num">${euros(r.totals.employee * 100)}</td><td class="num"><strong>${euros(r.totals.net_before_tax * 100)}</strong></td>
          <td class="num">${euros(r.totals.pas * 100)}<small class="muted" style="display:block">${num(r.totals.pas_rate)} %${r.totals.pas_neutral ? ' neutre' : ''}</small></td><td class="num">${euros(r.totals.net_paid * 100)}</td><td class="num">${euros(r.totals.employer_cost * 100)}</td>`
    : '<td colspan="6" class="muted">Non calculé</td>'}
        <td>${{ draft: '<span class="pill warn">brouillon</span>', validated: '<span class="pill ok">validé</span>', todo: '<span class="pill">à calculer</span>' }[r.status]}</td>
</tr>`).join('')}</tbody>
      ${done.length ? `<tfoot><tr><th colspan="2">Total (${done.length})</th><th class="num">${euros(done.reduce((s, r) => s + r.brut, 0) * 100)}</th><th class="num">${euros(sum('employee') * 100)}</th><th class="num">${euros(sum('net_before_tax') * 100)}</th><th class="num">${euros(sum('pas') * 100)}</th><th class="num">${euros(sum('net_paid') * 100)}</th><th class="num">${euros(sum('employer_cost') * 100)}</th><th></th></tr></tfoot>` : ''}
    </table></div><p class="notice">Cotisations calculées par le moteur officiel de l'Urssaf (« modèle social », beta.gouv)${done[0] ? `, version ${esc(done[0].engine_version)}` : ''}, LODEOM comprise. ZotRH propose les heures et absences du mois à partir du badgeage et des congés validés : vérifiez-les dans « Détail » avant de valider.</p></div>
    <div id="pdet"></div>
    <div class="card"><h2>Documents pour le comptable</h2>
      <p class="small muted">À partir des bulletins de ${monthLabel(period)}${done.some((r) => r.status !== 'validated') ? ' (brouillons inclus : à utiliser pour contrôle)' : ''}.</p>
      <div class="row"><button type="button" class="ghost" data-cpt="livre.xlsx" ${done.length ? '' : 'disabled'}>Livre de paie (Excel)</button>
        <button type="button" class="ghost" data-cpt="cotisations.xlsx" ${done.length ? '' : 'disabled'}>Récapitulatif des cotisations (Excel)</button>
        <button type="button" class="ghost" data-cpt="ecritures.csv" ${done.length ? '' : 'disabled'}>Écritures comptables (CSV)</button></div>
      <form id="fecf" class="row" style="margin-top:8px"><label style="margin:0">Du<input type="month" name="from" value="${period.slice(0, 4)}-01"></label><label style="margin:0">au<input type="month" name="to" value="${period}"></label>
        <button type="submit" class="ghost">Écritures pour logiciel comptable (format FEC)</button></form>
      <p class="small muted">Une écriture par mois (journal PAIE), bulletins validés uniquement, au format des écritures comptables (FEC) : s'importe dans la plupart des logiciels (Sage, EBP, Cegid, Quadra, Pennylane…). Transmettez-le à votre expert-comptable.</p>
      <details id="cptacc"><summary><strong>Numéros de comptes</strong> <small class="muted">plan comptable général par défaut, à valider avec votre expert-comptable</small></summary><div id="cptbox"><p class="muted small">Chargement…</p></div></details></div>
    <div class="card" id="bstyle"></div>
    <div class="card" id="lodcard"><h2>Contrôle de la LODEOM</h2><div id="lodelig"><p class="muted small">Chargement…</p></div>
      <div class="row"><button type="button" class="ghost" id="lodrun" ${done.length ? '' : 'disabled'}>Contrôler ${monthLabel(period)}</button><button type="button" class="ghost" id="lodrun2" ${done.length ? '' : 'disabled'}>Contrôler et comparer au simulateur Urssaf</button></div>
      <div id="lodres"></div></div>
    <div class="card" id="ofcard" hidden><h2>Double calcul OpenFisca</h2><p class="small muted">Second moteur indépendant, installé sur votre serveur.</p>
      <button type="button" class="ghost" id="ofrun" ${done.length ? '' : 'disabled'}>Comparer ${monthLabel(period)} avec OpenFisca</button><div id="ofres2"></div></div>
    <div id="pdsn"></div>
    <div class="card"><h2>Veille réglementaire</h2>${veille.error ? `<p class="muted">${esc(veille.error)}</p>` : `
      <div class="grid">
        <div><div class="muted small">Moteur officiel installé</div><div class="kpi" style="font-size:1.4rem">${esc(veille.engine.installed)}</div><div class="small ${veille.engine.latest && veille.engine.latest !== veille.engine.installed ? 'warn-t' : 'muted'}">${veille.engine.latest ? (veille.engine.latest === veille.engine.installed ? 'à jour' : `version ${esc(veille.engine.latest)} disponible`) : `dernière version : ${esc(veille.engine.error || '?')}`}</div></div>
        <div><div class="muted small">SMIC horaire</div><div class="kpi" style="font-size:1.4rem">${num(veille.parameters.current.smic_hourly)} €</div><div class="small muted">au 1er janvier ${Number(today().slice(0, 4)) + 1} dans le moteur : ${num(veille.parameters.next_year.smic_hourly)} €</div></div>
        <div><div class="muted small">Plafond de la Sécurité sociale</div><div class="kpi" style="font-size:1.4rem">${num(veille.parameters.current.pmss)} €</div><div class="small muted">au 1er janvier : ${num(veille.parameters.next_year.pmss)} €</div></div>
      </div>
      <p class="small">${veille.auto_update ? `Mise à jour automatique (chaque nuit, testée avant mise en service) : dernier passage le ${fr(veille.auto_update.date.slice(0, 10))} — ${esc(veille.auto_update.message)}` : 'Mise à jour automatique : pas encore de passage enregistré sur ce serveur (elle tourne chaque nuit une fois la mise à jour installée).'}</p>
      ${veille.alerts.map((a) => `<div class="alert ${a.level}">${esc(a.title)}<small>${esc(a.detail)}</small></div>`).join('')}
      <h2>Sources officielles suivies</h2>${veille.sources.map((x) => `<div class="absent"><strong>${esc(x.name)}</strong><span class="small muted">${esc(x.how)} <a href="${esc(x.url)}" target="_blank" rel="noopener">source</a></span></div>`).join('')}`}</div>
    <div class="card" id="effcard"></div>
    <div class="card" id="ccncard"></div>
    <div class="card"><h2>Taux d'impôt des salariés (prélèvement à la source)</h2>
      <p class="small">Après chaque DSN, l'administration fiscale renvoie le taux de chaque salarié dans un <strong>compte rendu nominatif</strong>. Téléchargez-le sur net-entreprises (espace DSN › comptes rendus › taux de prélèvement à la source) et déposez-le ici : ZotRH met à jour les taux pour les prochains bulletins. Un tableau avec les colonnes Nom, Prénom et Taux fonctionne aussi.</p>
      <label class="ghost-file"><input type="file" id="pasfile" accept=".txt,.xml,.csv,.xlsx,.dsn,text/plain" hidden><span class="btnlike">Déposer le compte rendu des taux</span></label>
      <div id="pasres"></div><p class="notice">Le fichier n'est pas conservé. Les salariés sont reconnus par leur n° de sécurité sociale (identité DSN), sinon par leur matricule ou leurs nom et prénom.</p></div>
    <div class="card"><h2>Paramètres de paie</h2><form id="psf"><div class="grid">
      <label>Adresse de l'établissement (bulletin)<input name="address" value="${esc(st.address || '')}" data-allow-empty="1"></label>
      <label>Code APE<input name="ape" value="${esc(st.ape || '')}" data-allow-empty="1" placeholder="8559A"></label>
      <label>Valeur d'un titre-restaurant (€)<input name="tr_value_euros" inputmode="decimal" value="${st.tr_value_euros ?? ''}" data-allow-empty="1" placeholder="ex. 9"></label>
      <label>Part patronale des titres-restaurant (%)<input type="number" name="tr_employer_pct" min="50" max="60" step="0.1" value="${st.tr_employer_pct ?? ''}" data-allow-empty="1" placeholder="50 à 60"></label>
      <label>Indemnité kilométrique (€ par km)<input name="km_rate" inputmode="decimal" value="${st.km_rate ?? ''}" data-allow-empty="1" placeholder="selon le barème fiscal, ex. 0,636"></label>
      <label>Taux accidents du travail (%)<input type="number" step="0.01" name="at_rate" value="${st.at_rate ?? ''}" data-allow-empty="1"></label>
      <label>L'entreprise facture-t-elle de la TVA ?<select name="tva_regime" id="tvareg"><option value="">— À préciser —</option>${[['assujetti', 'Oui, sur toute son activité'], ['non', 'Non (ex. formation exonérée, association) : taxe sur les salaires'], ['partiel', 'En partie : taxe sur les salaires au prorata']].map(([k, l]) => `<option value="${k}" ${st.tva_regime === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label id="tvarat" ${st.tva_regime === 'partiel' ? '' : 'hidden'}>Part du chiffre d'affaires soumise à la TVA (%)<input type="number" step="0.1" min="0" max="100" name="tva_ratio" value="${st.tva_ratio ?? ''}" data-allow-empty="1" placeholder="rapport d'assujettissement"></label>
      <label>Barème LODEOM<select name="lodeom_bareme">${[['', 'Aucun (réduction générale)'], ['compétitivité', 'Compétitivité'], ['compétitivité renforcée', 'Compétitivité renforcée'], ['innovation et croissance', 'Innovation et croissance']].map(([k, l]) => `<option value="${k}" ${k === (st.lodeom_bareme || '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Complémentaire santé : cotisation totale (€/mois)<input name="mutuelle_euros" inputmode="decimal" value="${st.mutuelle_euros ?? ''}" data-allow-empty="1"></label>
      <label>Part employeur de la mutuelle (%)<input type="number" step="1" min="50" max="100" name="mutuelle_employer_pct" value="${st.mutuelle_employer_pct}"></label>
      <label>Prévoyance tranche 1 : salarié (%)<input type="number" step="0.001" name="prev_employee_pct" value="${st.prev_employee_pct}"></label>
      <label>Prévoyance tranche 1 : employeur (%)<input type="number" step="0.001" name="prev_employer_pct" value="${st.prev_employer_pct}"></label>
      <label>Prévoyance tranche 2 : salarié (%)<input type="number" step="0.001" name="prev_employee_pct_t2" value="${st.prev_employee_pct_t2 ?? ''}" data-allow-empty="1" placeholder="= tranche 1"></label>
      <label>Prévoyance tranche 2 : employeur (%)<input type="number" step="0.001" name="prev_employer_pct_t2" value="${st.prev_employer_pct_t2 ?? ''}" data-allow-empty="1" placeholder="= tranche 1"></label>
    </div>
    <label class="small"><input type="checkbox" name="payroll_live" ${st.payroll_live ? 'checked' : ''} style="width:auto"> Production : ZotRH produit la paie (bulletins publiés au coffre-fort, nets transmis au virement)</label>
    <button type="submit">Enregistrer</button></form>
    <p class="notice">Les valeurs de mutuelle et de prévoyance figurent sur vos contrats (ou sur un bulletin actuel). Le taux AT/MP est sur votre compte accidents du travail (net-entreprises).</p></div>`;
  $('#pper').addEventListener('change', (e) => { PAIE_PERIOD = e.target.value; viewPaie(v); });
  dsnCard($('#pdsn'), period, data.payroll_live);
  lodeomEligibility($('#lodelig')).catch((e) => { $('#lodelig').innerHTML = `<p class="muted small">${esc(e.message)}</p>`; });
  $('#lodrun').addEventListener('click', () => lodeomCheck($('#lodres'), period, false).catch((e) => toast(e.message)));
  api('GET', '/api/controles').then((c) => { $('#ofcard').hidden = !c.openfisca_url; if (!c.urssaf_online) $('#lodrun2').hidden = true; }).catch(() => {});
  $('#ofrun').addEventListener('click', () => openfiscaCheck($('#ofres2'), period).catch((e) => toast(e.message)));
  $('#lodrun2').addEventListener('click', () => lodeomCheck($('#lodres'), period, true).catch((e) => toast(e.message)));
  if ($('#bstyle')) bulletinStyleCard($('#bstyle'));
  if ($('#fecf')) onSubmit($('#fecf'), async (d) => { await download(`/api/compta/fec?from=${d.from}&to=${d.to}`, `ecritures-paie-${d.from}-${d.to}.txt`); });
  v.querySelectorAll('[data-cpt]').forEach((b) => b.addEventListener('click', () => download(`/api/compta/${period}/${b.dataset.cpt}`, `${b.dataset.cpt.split('.')[0]}-${period}.${b.dataset.cpt.split('.')[1]}`).catch((e) => toast(e.message))));
  $('#cptacc').addEventListener('toggle', () => { if ($('#cptacc').open) comptaAccounts($('#cptbox')); }, { once: true });
  $('#prun').addEventListener('click', async () => { $('#prun').disabled = true; try { const r = await api('POST', `/api/paie/${period}/run`); toast(`${r.computed} bulletin(s) calculé(s)`); viewPaie(v); } catch (e) { toast(e.message); $('#prun').disabled = false; } });
  $('#pval').addEventListener('click', async () => {
    if (!confirm(`Valider les bulletins de ${monthLabel(period)} ? Ils seront publiés dans le coffre-fort des salariés et les nets transmis au virement. Un bulletin validé n'est plus modifiable.`)) return;
    try { const r = await api('POST', `/api/paie/${period}/validate`); toast(`${r.validated} bulletin(s) validé(s) et publié(s)`); viewPaie(v); } catch (e) { toast(e.message); }
  });
  v.querySelectorAll('[data-pp]').forEach((b) => b.addEventListener('click', () => window.open(`/api/paie/${period}/${b.dataset.pp}/pdf`, '_blank', 'noopener')));
  v.querySelectorAll('[data-pd]').forEach((b) => b.addEventListener('click', () => paieDetail(v, period, data.rows.find((r) => r.employee_id === Number(b.dataset.pd)))));
  $('#pcmp').addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    try {
      toast('Comparaison en cours…');
      const res = await fetch(`/api/paie/${period}/compare`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: f });
      const r = await res.json(); if (!res.ok) throw new Error(r.error);
      $('#pcmpres').innerHTML = `<div class="card"><h2>Comparaison avec vos bulletins actuels : ${r.matching}/${r.compared} identiques à 5 centimes près</h2>
        <div class="table-wrap"><table><thead><tr><th>Page</th><th>Salarié</th><th class="num">Brut actuel</th><th class="num">Brut ZotRH</th><th class="num">Net actuel</th><th class="num">Net ZotRH</th><th class="num">Écart</th></tr></thead><tbody>
        ${r.rows.map((x) => `<tr><td>${x.page}</td><td>${esc(x.name || 'non reconnu')}</td><td class="num">${x.actual.brut != null ? euros(x.actual.brut * 100) : ''}</td><td class="num">${x.zotrh ? euros(x.zotrh.brut * 100) : '—'}</td>
          <td class="num">${x.actual.net_before_tax != null ? euros(x.actual.net_before_tax * 100) : ''}</td><td class="num">${x.zotrh ? euros(x.zotrh.net_before_tax * 100) : '—'}</td>
          <td class="num">${x.diff == null ? '' : Math.abs(x.diff) <= 0.05 ? '<span class="pill ok">identique</span>' : `<span class="pill bad">${x.diff > 0 ? '+' : ''}${num(x.diff)} €</span>`}</td></tr>`).join('')}</tbody></table></div>
        <p class="notice">Le fichier a été lu puis oublié : il n'est pas conservé. Un écart vient le plus souvent d'une variable du mois (absence, prime, heures) ou d'un paramètre (mutuelle, prévoyance) : ouvrez « Détail » pour corriger.</p></div>`;
    } catch (e) { toast(e.message); } finally { ev.target.value = ''; }
  });
  $('#pasfile')?.addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    try {
      const r = await fetch('/api/pas/import', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
      const p = await r.json(); if (!r.ok) throw new Error(p.error);
      $('#pasres').innerHTML = `<div class="alert info">${p.changes} taux à mettre à jour${p.unmatched ? `, ${p.unmatched} personne(s) non reconnue(s)` : ''}.</div>
        <div class="table-wrap"><table><thead><tr><th>Salarié</th><th>Reconnu par</th><th class="num">Taux actuel</th><th class="num">Nouveau taux</th></tr></thead><tbody>
        ${p.rows.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.found ? esc(x.how) : '<span class="pill warn">non reconnu</span>'}</td><td class="num">${x.old_rate == null ? 'neutre' : `${num(x.old_rate)} %`}</td>
          <td class="num">${x.old_rate === x.new_rate ? `<span class="muted">${num(x.new_rate)} %</span>` : `<strong>${num(x.new_rate)} %</strong>`}</td></tr>`).join('')}</tbody></table></div>
        ${p.changes ? `<button type="button" id="pasgo">Mettre à jour ${p.changes} taux</button>` : '<p class="small muted">Tous les taux sont déjà à jour.</p>'}`;
      $('#pasgo')?.addEventListener('click', async () => { try { const x = await api('POST', `/api/pas/import/${p.token}/apply`); toast(`${x.updated} taux mis à jour`); $('#pasres').innerHTML = ''; } catch (e) { toast(e.message); } });
    } catch (e) { toast(e.message); } finally { ev.target.value = ''; }
  });
  $('#tvareg').addEventListener('change', (e) => { $('#tvarat').hidden = e.target.value !== 'partiel'; });
  ccnCard($('#ccncard'));
  effCard($('#effcard'));
  if (st.tva_regime && st.tva_regime !== 'assujetti') api('GET', `/api/taxe-salaires/${period.slice(0, 4)}`).then((t) => {
    const card = document.createElement('div'); card.className = 'card';
    card.innerHTML = `<h2>Taxe sur les salaires ${t.year}</h2>
      <p class="small">Taux La Réunion : <strong>${num(t.rate)} %</strong>${t.ratio < 1 ? ` sur ${num(Math.round(t.ratio * 1000) / 10)} % des rémunérations` : ''}. Cumul des mois calculés : <strong>${euros(Math.round(t.gross * 100))}</strong> · à payer sur l'année : <strong>${euros(Math.round(t.due * 100))}</strong>${t.note ? ` <small class="muted">(${esc(t.note)})</small>` : ''}.</p>
      <p class="small muted">Déclarée et payée aux impôts (espace professionnel impots.gouv, formulaires 2501 et 2502), pas à l'Urssaf. Rythme selon la taxe de l'année précédente : ${t.rhythm}. Les apprentis sont exonérés. Faites confirmer votre situation par votre centre des impôts.</p>`;
    $('#lodcard').after(card);
  }).catch(() => {});
  onSubmit($('#psf'), async (d) => { d.mutuelle_euros = d.mutuelle_euros === '' || d.mutuelle_euros == null ? '' : String(d.mutuelle_euros).replace(',', '.');
    if (d.km_rate) d.km_rate = String(d.km_rate).replace(',', '.'); await api('PUT', '/api/paie/settings', d); toast('Paramètres de paie enregistrés'); viewPaie(v); });
}

/** Effectif de la Sécurité sociale (loi PACTE) : moyenne de l'année précédente, seuils après 5 années consécutives. */
async function effCard(box) {
  if (!box) return;
  const e = await api('GET', '/api/effectif');
  const yrs = Object.keys(e.years).map(Number).sort();
  const TXT = { 11: 'CFP à 1 % (au lieu de 0,55 %), versement mobilité, forfait social sur la prévoyance, LODEOM selon le secteur', 20: 'Obligation d\'emploi de travailleurs handicapés (6 %)', 50: 'FNAL à 0,50 %, participation à l\'effort de construction, réduction générale (coefficient)', 250: 'Contribution supplémentaire à l\'apprentissage' };
  const cfp = e.cfp ? `<div class="alert ${e.cfp.estimated ? 'medium' : 'info'}"><strong>Formation professionnelle (CFP) ${e.year} : ${String(e.cfp.rate).replace('.', ',')} %</strong> — ${esc(e.cfp.reason)}.
    ${e.cfp.estimated ? '<small>Calcul fait à partir des fiches enregistrées dans ZotRH : si des salariés partis n\'y figurent pas, l\'historique peut être faux. <strong>Saisissez les effectifs officiels de l\'Urssaf</strong> (espace en ligne Urssaf ou compte rendu de DSN) dans « Effectifs des années précédentes » ci-dessous : le bon taux s\'applique alors automatiquement aux prochains bulletins.</small>' : '<small>Calcul basé sur vos effectifs officiels saisis.</small>'}
    <small>${esc(e.cfp.apprentices)} Des bulletins déjà faits avec un mauvais taux se régularisent sur une DSN suivante (cotisation recouvrée par l'Urssaf).</small></div>` : '';
  box.innerHTML = `<h2>Effectif et seuils (Sécurité sociale)</h2>${cfp}
    <p class="small">Pour les cotisations, la LODEOM, la CFP et le versement mobilité, la loi retient l'<strong>effectif moyen de l'année précédente</strong> (moyenne mensuelle, temps partiels au prorata ; apprentis, contrats de professionnalisation, contrats aidés et stagiaires exclus). Un seuil franchi à la hausse ne s'applique qu'après avoir été atteint <strong>5 années civiles de suite</strong> (loi PACTE, art. L130-1 du Code de la sécurité sociale).</p>
    <div class="grid"><div><div class="muted small">Effectif ${e.year - 1}${e.first_year ? ' (première année : effectif du mois)' : ''}</div><div class="kpi">${num(e.base)}</div></div>
      <div><div class="muted small">Effectif retenu pour la paie ${e.year}</div><div class="kpi">${e.retained}</div><div class="small muted">${e.retained < Math.floor(e.base) ? 'seuil atteint mais pas encore applicable (règle des 5 ans)' : 'transmis au moteur de calcul'}</div></div></div>
    <div class="table-wrap"><table><thead><tr><th>Seuil</th><th>Ce qui change</th><th>Situation</th></tr></thead><tbody>
      ${e.seuils.map((x) => `<tr><td><strong>${x.seuil} salariés</strong></td><td class="small">${esc(TXT[x.seuil])}</td><td>${!x.reached ? '<span class="pill">non atteint</span>' : x.applies ? '<span class="pill ok">s\'applique</span>' : `<span class="pill warn">atteint ${x.years_reached} an(s) de suite : s'appliquera en ${x.from_year} si maintenu</span>`}</td></tr>`).join('')}</tbody></table></div>
    <details class="small"><summary><strong>Effectifs des années précédentes</strong> (calculés par ZotRH ou officiels)</summary>
      <p class="muted">L'Urssaf calcule l'effectif à partir de vos DSN et l'indique dans votre espace en ligne (ou dans le compte rendu de la DSN). Saisissez-le pour les années où ZotRH n'a pas tout l'historique : il remplace le calcul.</p>
      <form id="efff"><div class="table-wrap"><table><thead><tr><th>Année</th><th class="num">Calculé par ZotRH</th><th>Effectif officiel (facultatif)</th></tr></thead><tbody>
        ${yrs.map((y) => `<tr><td>${y}</td><td class="num">${e.years[y].calc == null ? '—' : num(e.years[y].calc)}</td><td><input name="y${y}" inputmode="decimal" style="max-width:140px" value="${e.years[y].source === 'officiel' ? String(e.years[y].value).replace('.', ',') : ''}" data-allow-empty="1"></td></tr>`).join('')}</tbody></table></div>
        <button type="submit" class="ghost">Enregistrer</button></form></details>
    <p class="small muted">Les obligations du Code du travail (CSE, règlement intérieur, affichages) suivent leurs propres règles de calcul : voir Obligations et conformité.</p>`;
  onSubmit(box.querySelector('#efff'), async (d) => {
    await api('PUT', '/api/effectif', { years: Object.fromEntries(yrs.map((y) => [y, d[`y${y}`] ?? ''])) });
    toast('Effectifs enregistrés : les prochains bulletins en tiennent compte'); effCard(box);
  });
}

/** Veille de la convention collective : textes publiés, nouveautés détectées chaque semaine. */
async function ccnCard(box) {
  if (!box) return;
  let s; try { s = await api('GET', '/api/veille/convention'); } catch (e) { box.innerHTML = `<h2>Convention collective</h2><p class="muted small">${esc(e.message)}</p>`; return; }
  const fresh = (s?.changes || []).filter((x) => !x.seen);
  box.innerHTML = `<h2>Veille de la convention collective${s?.idcc ? ` (IDCC ${esc(s.idcc)})` : ''}</h2>
    ${!s ? `<p class="small muted">${ME.company.idcc ? 'Première vérification en cours… revenez dans un instant.' : 'Renseignez la convention collective dans les paramètres de l\'entreprise.'}</p>` : `
    <p class="small"><strong>${esc(s.title || '')}</strong><br>Vérifiée chaque semaine sur le Code du travail numérique du ministère du Travail (données Légifrance). Dernière vérification : ${s.checked_at ? dateTime(s.checked_at) : '—'}${s.error ? ` <span class="pill warn">${esc(s.error)}</span>` : ''}.</p>
    ${fresh.map((x) => `<div class="alert ${x.salaires ? 'high' : 'medium'}">${x.salaires ? '<strong>Nouvel avenant sur les salaires minima</strong>' : '<strong>Nouveauté détectée</strong>'} le ${fr(x.date.slice(0, 10))}
      <small>${x.added.length ? x.added.map((t) => `« ${esc(t)} »`).join('<br>') : `${x.new_articles} article(s) nouveau(x) ou modifié(s)`}${x.salaires ? '<br>Vérifiez sa date d\'entrée en vigueur (arrêté d\'extension) puis mettez à jour la grille dans Obligations et conformité.' : ''}</small></div>`).join('')}
    <details class="small"><summary>Textes cités par le ministère (${s.texts.length}) · ${s.articles} article(s) suivis</summary>${s.texts.map((t) => `<div>${esc(t)}</div>`).join('') || '<p class="muted">Aucun texte listé.</p>'}</details>
    <div class="row">${s.url ? `<a class="btnlike ghost small" href="${esc(s.url)}" target="_blank" rel="noopener">Voir la convention (code.travail.gouv.fr)</a>` : ''}${s.legifrance ? `<a class="btnlike ghost small" href="${esc(s.legifrance)}" target="_blank" rel="noopener">Texte intégral (Légifrance)</a>` : ''}
      <button type="button" class="ghost small" id="ccncheck">Vérifier maintenant</button>${fresh.length ? '<button type="button" class="small" id="ccnseen">J\'ai pris connaissance</button>' : ''}</div>`}`;
  box.querySelector('#ccncheck')?.addEventListener('click', async (ev) => { ev.target.disabled = true; try { await api('POST', '/api/veille/convention/check'); toast('Convention vérifiée'); } catch (e) { toast(e.message); } ccnCard(box); });
  box.querySelector('#ccnseen')?.addEventListener('click', async () => { await api('POST', '/api/veille/convention/vu'); ccnCard(box); });
}

// ---------------- DSN ----------------
async function dsnCard(box, period, live) {
  const [ref, exps] = await Promise.all([api('GET', '/api/dsn/reference'), api('GET', '/api/dsn/exports')]);
  const mine = exps.filter((x) => x.period === period);
  box.innerHTML = `<div class="card"><h2>DSN de ${monthLabel(period)}</h2>
    <ol class="small steps"><li><strong>DSN de référence</strong> : importez une fois votre dernière DSN déposée. ZotRH en garde, chiffrées, les informations stables (organismes, contrats prévoyance et mutuelle, identité et NIR des salariés).</li>
      <li><strong>Générer</strong> la DSN du mois à partir des bulletins ZotRH, puis la <strong>contrôler avec DSN-VAL</strong>, l'outil gratuit de net-entreprises.</li>
      <li><strong>Déposer</strong> sur net-entreprises (DSN → dépôt de fichier) : d'abord en <strong>test</strong>, puis en réel une fois la paie en production.</li></ol>
    <div class="absent"><span><strong>DSN de référence</strong> ${ref.present ? `: ${monthLabel(ref.month)} (${esc(ref.from || '')}), ${ref.people} salarié(s), importée le ${fr(ref.imported_at)}` : ': aucune'}</span>
      <label class="ghost-file"><input type="file" id="dref" accept=".txt,.dsn,text/plain" hidden><span class="btnlike">${ref.present ? 'Remplacer' : 'Importer ma dernière DSN'}</span></label></div>
    ${ref.present && ref.missing.length ? `<div class="alert medium">Identité DSN manquante (nouvel embauché ou nom différent) : ${ref.missing.map(esc).join(', ')}<small>Ces salariés seront signalés en erreur : importez une DSN plus récente qui les déclare, ou faites-les figurer sous le même matricule.</small></div>` : ''}
    <div class="row" style="margin-top:10px"><button id="dtest" ${ref.present ? '' : 'disabled'}>Générer la DSN de test</button>
      <button id="dreal" class="secondary" ${ref.present && live ? '' : 'disabled'} title="${live ? '' : 'Disponible quand la paie est en production'}">Générer la DSN réelle</button>
      <a href="https://www.net-entreprises.fr/declaration/outils-de-controle-dsn-val/" target="_blank" rel="noopener" class="small">Télécharger DSN-VAL</a></div>
    <div id="dres">${mine.map((x) => dsnReport(x)).join('')}</div></div>`;
  $('#dref').addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    try { const res = await fetch('/api/dsn/reference', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: await f.text() }); const r = await res.json(); if (!res.ok) throw new Error(r.error); toast(`DSN de référence importée : ${r.people} salarié(s)`); dsnCard(box, period, live); } catch (e) { toast(e.message); } finally { ev.target.value = ''; }
  });
  const build = async (test) => {
    try { const r = await api('POST', `/api/dsn/${period}/build`, { test }); toast(r.errors.length ? `DSN générée avec ${r.errors.length} erreur(s) à corriger` : 'DSN générée'); dsnCard(box, period, live); } catch (e) { toast(e.message); }
  };
  $('#dtest').addEventListener('click', () => build(true));
  $('#dreal').addEventListener('click', () => { if (confirm('Générer la DSN réelle de ce mois ? Elle devra être déposée sur net-entreprises avant l\'échéance (5 ou 15 du mois suivant).')) build(false); });
  box.querySelectorAll('[data-dcmp]').forEach((inp) => inp.addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    try {
      const res = await fetch(`/api/dsn/exports/${inp.dataset.dcmp}/compare`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: await f.text() });
      const r = await res.json(); if (!res.ok) throw new Error(r.error);
      inp.closest('.dsnrep').querySelector('.dcmpres').innerHTML = `<h2>Comparaison : ${r.identical}/${r.compared} salarié(s) sans écart</h2>
        <div class="table-wrap"><table><thead><tr><th>Total</th><th class="num">ZotRH</th><th class="num">Actuel</th><th class="num">Écart</th></tr></thead><tbody>
        ${r.totals.map((t) => `<tr><td>${esc(t.item)}</td><td class="num">${t.zotrh ?? '—'}</td><td class="num">${t.actuel ?? '—'}</td><td class="num">${t.ecart == null ? '' : Math.abs(t.ecart) < 1 ? '<span class="pill ok">≈</span>' : `<span class="pill warn">${num(t.ecart)}</span>`}</td></tr>`).join('')}</tbody></table></div>
        ${r.people.filter((p) => p.diffs.length).map((p) => `<details><summary>${esc(p.name || 'Salarié')} : ${p.found ? `${p.diffs.length} écart(s)` : 'absent de la DSN ZotRH'}</summary>
          ${p.diffs.map((d) => `<div class="small">${esc(d.item)} : ZotRH ${d.zotrh ?? '—'} / actuel ${d.actuel ?? '—'}</div>`).join('')}</details>`).join('')}
        <p class="notice">Le fichier comparé a été lu puis oublié.</p>`;
    } catch (e) { toast(e.message); } finally { ev.target.value = ''; }
  }));
}
function dsnReport(x) {
  const r = x.report;
  return `<div class="dsnrep"><div class="absent"><span><strong>DSN ${x.test ? 'de test' : 'réelle'}</strong> n° ${esc(x.number)} — ${dateTime(x.created_at + 'Z')} · ${r.totals.people} salarié(s) · ${r.lines} lignes${x.source === 'draft' ? ' · <span class="pill warn">paie à blanc</span>' : ''}</span>
    <span class="row"><a href="/api/dsn/exports/${x.id}/file"><button type="button" class="ghost small">Télécharger</button></a>
      <label class="ghost-file"><input type="file" data-dcmp="${x.id}" accept=".txt,.dsn,text/plain" hidden><span class="btnlike small">Comparer avec la DSN actuelle</span></label></span></div>
    ${r.errors.map((e) => `<div class="alert high">${esc(e)}</div>`).join('')}${r.form.map((e) => `<div class="alert high">${esc(e)}</div>`).join('')}
    ${r.warnings.map((w) => `<div class="alert medium">${esc(w)}</div>`).join('')}
    <div class="small muted">URSSAF ${euros(r.totals.urssaf * 100)} · retraite complémentaire ${euros(r.totals.retraite * 100)} · mutuelle ${euros(r.totals.mutuelle * 100)} · prélèvement à la source ${euros(r.totals.pas * 100)} · réduction ${euros(r.totals.reduction * 100)}</div>
    <div class="dcmpres"></div></div>`;
}

function paieDetail(v, period, r) {
  const box = $('#pdet');
  const editable = r.status === 'draft';
  box.innerHTML = `<div class="card"><h2>${esc(r.name)} — ${monthLabel(period)}</h2>
    ${r.regime ? `<p class="small muted">Régime : ${esc(r.regime)}</p>` : ''}
    <form id="pvf"><div class="grid">${Object.entries(VAR_LABELS).map(([k, l]) => `<label>${l}<input type="number" step="0.01" min="0" name="${k}" value="${r.vars[k] ?? ''}" data-allow-empty="1" ${editable ? '' : 'disabled'}></label>`).join('')}</div>
    ${editable ? '<div class="row"><button type="submit">Recalculer</button><button type="button" class="ghost" id="preset">Revenir aux valeurs proposées par ZotRH</button></div>' : '<p class="small muted">Bulletin validé : non modifiable.</p>'}</form>
    <div class="table-wrap"><table><thead><tr><th>Élément</th><th class="num">Part salarié</th><th class="num">Part employeur</th></tr></thead><tbody>
      ${r.gross.map((g) => `<tr><td>${esc(g.label)}${g.base != null ? ` <small class="muted">${num(g.base)} ${g.unit || ''}</small>` : ''}</td><td class="num">${euros(g.amount * 100)}</td><td></td></tr>`).join('')}
      <tr><th>Salaire brut</th><th class="num">${euros(r.brut * 100)}</th><th></th></tr>
      ${r.lines.map((l) => `<tr><td>${esc(l.label)}<small class="muted" style="display:block">${esc(l.group)}</small></td><td class="num">${l.employee ? euros(l.employee * 100) : ''}</td><td class="num">${l.employer ? euros(l.employer * 100) : ''}</td></tr>`).join('')}
      <tr><th>Total cotisations</th><th class="num">${euros(r.totals.employee * 100)}</th><th class="num">${euros(r.totals.employer * 100)}</th></tr>
      <tr><th>Net à payer avant impôt</th><th class="num">${euros(r.totals.net_before_tax * 100)}</th><th></th></tr>
      <tr><td>Net imposable</td><td class="num">${euros(r.totals.net_taxable * 100)}</td><td></td></tr>
      <tr><th>Net payé</th><th class="num">${euros(r.totals.net_paid * 100)}</th><th></th></tr></tbody></table></div></div>`;
  box.scrollIntoView({ behavior: 'smooth' });
  if (!editable) return;
  onSubmit($('#pvf'), async (d) => {
    const vars = {}; for (const [k, val] of Object.entries(d)) if (val !== '' && val != null) vars[k] = Number(val);
    const nr = await api('PUT', `/api/paie/${period}/${r.employee_id}`, { vars }); toast('Bulletin recalculé'); await viewPaie(v); paieDetail(v, period, nr);
  });
  $('#preset').addEventListener('click', async () => { const nr = await api('PUT', `/api/paie/${period}/${r.employee_id}`, { vars: { reset: true } }); await viewPaie(v); paieDetail(v, period, nr); });
}

// ---------------- Virements ----------------
async function viewPayroll(v, period = today().slice(0, 7)) {
  const [rows, ck] = await Promise.all([api('GET', `/api/payroll/${period}`), api('GET', `/api/payroll/${period}/controle`)]);
  const total = rows.reduce((s, r) => s + (r.net_cents || 0), 0);
  const dl = ck.dual, rq = dl.request;
  const approvedOk = !dl.enabled || (rq && rq.status === 'approved' && !rq.stale);
  const blocked = ck.to_confirm.length > 0 || !approvedOk;
  const dualCard = dl.admins < 2 && !dl.enabled ? '' : `<div class="card"><h2>Double validation des virements</h2>
    <p class="small muted">Quand elle est activée, un administrateur prépare le virement et un <strong>autre administrateur</strong> le valide avant qu'il puisse être payé. Si les montants ou les RIB changent après la validation, elle tombe. Chaque étape est envoyée par e-mail à tous les administrateurs.</p>
    <form id="dtog" class="row"><label class="check" style="margin:0"><input type="checkbox" name="enabled" ${dl.enabled ? 'checked' : ''}> Activer la double validation</label>
      <label style="margin:0">Mot de passe<input type="password" name="password" autocomplete="current-password" required></label><button type="submit" class="ghost">Enregistrer</button></form>
    ${!dl.enabled ? '' : !rq || rq.stale ? `${rq?.stale ? '<p class="alert medium">Les montants ou les RIB ont changé depuis la dernière demande : refaites une demande.</p>' : ''}
      <form id="dreq" class="row" style="margin-top:8px">${'{{PASS}}'}<button type="submit" ${ck.count && !ck.to_confirm.length ? '' : 'disabled'}>Demander la validation (${euros(ck.total_cents)})</button></form>`
    : rq.status === 'approved' ? `<p class="alert info">Validé par <strong>${esc(rq.decided_by_name)}</strong> le ${dateTime(rq.decided_at.replace(' ', 'T') + 'Z')} : vous pouvez payer.</p>`
    : rq.requested_by === ck.me ? `<p class="alert low">Demande envoyée le ${dateTime(rq.requested_at.replace(' ', 'T') + 'Z')} : en attente de la validation d'un autre administrateur.</p>`
    : `<div class="alert medium"><strong>${esc(rq.requested_by_name)}</strong> demande la validation du virement : ${rq.count} salarié(s), ${euros(rq.total_cents)}. Vérifiez le contrôle ci-dessus avant de valider.
      <form id="ddec" class="row" style="margin-top:6px"><label style="margin:0">Votre mot de passe<input type="password" name="password" autocomplete="current-password" required></label>
      <button type="submit" data-dec="approve">Valider</button><button type="submit" class="ghost danger" data-dec="reject">Refuser</button></form></div>`}</div>`;
  const pass = `<label style="margin:0">Votre mot de passe<input type="password" name="password" autocomplete="current-password" required></label>
    ${ck.warnings ? '<label class="check" style="margin:0"><input type="checkbox" name="reviewed" required> J\'ai vérifié les points signalés dans le contrôle</label>' : ''}`;
  const checkCard = `<div class="card"><h2>Contrôle avant virement</h2>
    <p class="small muted">ZotRH vérifie chaque ordre avant qu'il parte : les IBAN sont contrôlés (clé de contrôle), chiffrés et masqués ; tout changement de RIB est daté, signalé par e-mail aux administrateurs et au salarié, et doit être confirmé de vive voix avant le paiement ; votre mot de passe est redemandé ; chaque virement préparé est notifié à tous les administrateurs et inscrit au journal. L'argent ne transite jamais par ZotRH : c'est votre banque qui exécute, après votre validation.</p>
    <p><strong>${ck.count} virement(s), total ${euros(ck.total_cents)}</strong></p>
    ${ck.to_confirm.length ? `<div class="alert high"><strong>RIB nouveau ou modifié : à confirmer avant de payer.</strong> Appelez le salarié au numéro que vous connaissiez déjà (jamais à un numéro reçu par e-mail) et faites-lui lire les 4 derniers chiffres de son IBAN.
      ${ck.to_confirm.map((x) => `<div class="row" style="margin-top:6px"><span>${esc(x.name)} · ${esc(x.iban_masked)} · modifié le ${dateTime(x.changed_at.replace(' ', 'T') + 'Z')}</span><button type="button" class="ghost" data-ibok="${x.employee_id}">J'ai confirmé avec le salarié</button></div>`).join('')}</div>` : ''}
    ${ck.company_iban_recent ? '<div class="alert medium">Le compte bancaire de l\'entreprise a été modifié il y a moins de 90 jours : vérifiez qu\'il est bien le vôtre.</div>' : ''}
    ${ck.shared.map((x) => `<div class="alert medium">Même IBAN (${esc(x.iban_masked)}) pour : ${x.names.map(esc).join(', ')}. Normal pour un compte joint, suspect sinon.</div>`).join('')}
    ${ck.variations.map((x) => `<div class="alert medium">${esc(x.name)} : net de ${euros(x.now)} contre ${euros(x.before)} le mois précédent. Écart important à vérifier.</div>`).join('')}
    ${ck.mismatches.map((x) => `<div class="alert medium">${esc(x.name)} : ${euros(x.virement)} au virement mais ${euros(x.bulletin)} sur le bulletin validé.</div>`).join('')}
    ${!ck.warnings && !blocked && ck.count ? '<p class="alert info small">Aucun point signalé.</p>' : ''}</div>`;
  v.innerHTML = `<h1>Virement des salaires</h1>
    <div class="card"><p class="muted small">Vérifiez le <strong>net à payer</strong> de chaque bulletin (repris automatiquement, modifiable), puis générez l'ordre de virement groupé SEPA à importer dans votre banque. Un seul fichier, un seul dépôt, tous les salaires partent ensemble.</p>
      <div class="row"><label style="margin:0">Mois de paie<input type="month" id="per" value="${period}"></label>
        <button type="button" id="prep" class="secondary">Reprendre les nets des bulletins</button></div>
      <p class="small muted">Les montants se remplissent tout seuls quand vous validez les bulletins ZotRH (Paie › Bulletins) ou quand vous déposez le PDF de votre gestionnaire (Coffre-fort › « Déposer les bulletins du mois »). Le bouton relit les bulletins du mois si besoin. Vérifiez toujours le total avant de payer.</p></div>
    <div class="card"><form id="pf"><div class="table-wrap"><table>
      <thead><tr><th>Salarié</th><th>IBAN</th><th class="num">Net à payer (€)</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td>${pn(r)}</td><td>${r.has_iban ? esc(r.iban_masked) : '<span class="pill warn">manquant</span>'}</td>
        <td class="num"><input name="n${r.employee_id}" inputmode="decimal" style="max-width:140px;text-align:right" value="${r.net_cents != null ? (r.net_cents / 100).toFixed(2).replace('.', ',') : ''}"></td></tr>`).join('')}</tbody>
      <tfoot><tr><th colspan="2">Total enregistré</th><th class="num">${euros(total)}</th></tr></tfoot>
    </table></div><button type="submit">Enregistrer les montants</button></form></div>
    ${checkCard}
    ${dualCard.replace('{{PASS}}', pass)}
    ${ME.company.bank_provider_id ? `<div class="card"><h2>Payer via ma banque (${esc(ME.company.bank_provider_name)})</h2>
      <p class="muted small">ZotRH prépare le virement groupé ; vous êtes redirigé(e) vers votre banque pour le valider (code ou empreinte). Les salaires partent du compte de l'entreprise directement vers ceux des salariés.</p>
      <form id="bp" class="row"><label style="margin:0">Date d'exécution<input type="date" name="executionDate" value="${today()}"></label>${pass}
        <button type="submit" class="secondary" ${total && !blocked ? '' : 'disabled'}>Payer les salaires (${euros(total)})</button></form>
      <div id="bplist" class="small"></div></div>` : ''}
    <div class="card"><h2>${ME.company.bank_provider_id ? 'Ou générer le fichier de virement' : "Générer l'ordre de virement"}</h2><form id="sf" class="row">
      <label style="margin:0">Date d'exécution souhaitée<input type="date" name="executionDate" required value="${today()}"></label>${pass}
      <button type="submit" ${total && !blocked ? '' : 'disabled'}>Télécharger le fichier SEPA</button></form>
      <p class="notice">Le fichier (format pain.001, catégorie « salaires ») s'importe dans l'espace « virements groupés » de votre banque. Vérifiez le total avant de valider dans la banque.</p></div>`;
  $('#per').addEventListener('change', (e) => viewPayroll(v, e.target.value));
  if ($('#dtog')) onSubmit($('#dtog'), async (d) => { await api('PUT', '/api/payroll-dual', d); toast(d.enabled ? 'Double validation activée' : 'Double validation désactivée'); viewPayroll(v, period); });
  if ($('#dreq')) onSubmit($('#dreq'), async (d) => { await api('POST', `/api/payroll/${period}/approval`, d); toast('Demande envoyée aux autres administrateurs'); viewPayroll(v, period); });
  if ($('#ddec')) {
    let dec = 'approve';
    $('#ddec').querySelectorAll('[data-dec]').forEach((b) => b.addEventListener('click', () => { dec = b.dataset.dec; }));
    onSubmit($('#ddec'), async (d) => { await api('POST', `/api/payroll/${period}/approval/${rq.id}/${dec}`, d); toast(dec === 'approve' ? 'Virement validé' : 'Virement refusé'); viewPayroll(v, period); });
  }
  v.querySelectorAll('[data-ibok]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Confirmez-vous avoir vérifié ce RIB directement auprès du salarié ?')) return;
    await api('POST', `/api/employees/${b.dataset.ibok}/iban-confirme`, { how: 'confirmé avant virement' }); toast('RIB confirmé'); viewPayroll(v, period);
  }));
  $('#prep').addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    try { const r = await api('POST', `/api/payroll/${period}/reprendre`); toast(`${r.filled} net(s) repris des bulletins${r.missing ? `, ${r.missing} sans bulletin ce mois` : ''}`); viewPayroll(v, period); }
    catch (e) { toast(e.message); ev.target.disabled = false; }
  });
  onSubmit($('#pf'), async (d) => {
    const items = rows.map((r) => ({ employee_id: r.employee_id, net: d[`n${r.employee_id}`] ?? null }));
    await api('PUT', `/api/payroll/${period}`, { items }); toast('Montants enregistrés'); viewPayroll(v, period);
  });
  if (ME.company.bank_provider_id) {
    api('GET', `/api/payroll/${period}/bank-payments`).then((list) => {
      $('#bplist').innerHTML = list.map((bp) => `<div class="alert ${bp.status === 'ACSC' ? 'info' : bp.status === 'RJCT' ? 'high' : 'low'}">
        ${bp.count} virement(s), ${euros(bp.total_cents)} — <strong>${esc(bp.status_label)}</strong><small>Préparé le ${dateTime(bp.created_at + 'Z')}</small></div>`).join('');
    }).catch(() => {});
    onSubmit($('#bp'), async (d) => {
      if (!confirm(`Préparer le virement de ${euros(total)} et l'ouvrir dans votre banque ?`)) return;
      const r = await api('POST', `/api/payroll/${period}/bank-payment`, d);
      window.location.href = r.consent_url;
    });
  }
  onSubmit($('#sf'), async (d) => {
    const res = await fetch(`/api/payroll/${period}/sepa`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
    if (!res.ok) throw new Error((await res.json()).error);
    const blob = await res.blob();
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `virements-salaires-${period}.xml`; a.click();
    toast(`${res.headers.get('X-Transfer-Count')} virement(s), total ${res.headers.get('X-Transfer-Total').replace('.', ',')} €`);
  });
}

// ---------------- Paramètres ----------------
let COMMUNES_RE = null;
async function viewSettings(v) {
  if (!COMMUNES_RE) COMMUNES_RE = await api('GET', '/api/communes').catch(() => []);
  const sites = await api('GET', '/api/sites');
  const c = ME.company;
  v.innerHTML = `<h1>Paramètres</h1>
    <div class="card"><h2>Alerte cyclonique</h2><p class="muted small">En alerte rouge, le badgeage est suspendu et un bandeau prévient tous les salariés.</p>
      <div class="row">${['none', 'vigilance', 'orange', 'rouge'].map((l) => `<button class="${l === c.cyclone_level ? '' : 'ghost'} ${l === 'rouge' ? 'danger' : ''}" data-cy="${l}">${{ none: 'Aucune', vigilance: 'Vigilance', orange: 'Orange', rouge: 'Rouge' }[l]}</button>`).join('')}</div></div>
    ${c.bank_connect_available ? `<div class="card"><h2>Banque connectée</h2>
      <p class="muted small">Choisissez la banque du compte qui paie les salaires pour les virer en un clic depuis ZotRH (via Bridge, prestataire agréé). Vous validez chaque paiement dans votre application bancaire ; l'argent ne transite jamais par ZotRH. Seules les banques qui acceptent le virement groupé sont proposées : sinon, utilisez le fichier SEPA.</p>
      <div class="row"><select id="bank" style="max-width:420px"><option value="">— Aucune (fichier SEPA uniquement) —</option></select><button class="ghost" id="bank-save">Enregistrer</button></div>
      <p class="small" id="bank-cur">${c.bank_provider_name ? `Banque actuelle : <strong>${esc(c.bank_provider_name)}</strong>` : ''}</p></div>` : ''}
    <div class="card"><h2>Comment est faite votre paie ?</h2>
      <p class="small muted">Ce choix adapte le menu Paie. Les variables (heures, absences, primes) sont préparées par ZotRH dans tous les cas.</p>
      <div class="rccq" id="paymode" style="border:0;padding:0">
        ${[['zotrh', 'Dans ZotRH', 'ZotRH calcule les bulletins (moteur officiel de l\'Urssaf) et prépare la DSN, que vous déposez sur net-entreprises. Idéal pour quitter un cabinet, ou faire une paie « à blanc » en parallèle.'],
    ['gestionnaire', 'Par un gestionnaire de paie ou un cabinet', 'ZotRH vérifie les variables et prépare le fichier à transmettre (Excel ou Openpaye). Le cabinet fait les bulletins et la DSN ; vous déposez ses bulletins dans les coffres-forts.'],
    ['urssaf', 'Par l\'Urssaf : TTS (outre-mer) ou TESE (métropole), gratuit', 'Service gratuit de l\'Urssaf réservé aux petites entreprises (conditions sur urssaf.fr). ZotRH prépare un récapitulatif par salarié à recopier dans le TTS ; vous déposez ensuite les bulletins de l\'Urssaf dans les coffres-forts.']]
    .map(([k, l, d]) => `<label class="mcase"><input type="radio" name="payroll_mode" value="${k}" ${(c.payroll_mode || 'zotrh') === k ? 'checked' : ''}><span><strong>${l}</strong><small class="muted">${d}</small></span></label>`).join('')}</div></div>
    <div class="card"><h2>Convention collective</h2>
      <p class="muted small">${c.idcc ? `Convention appliquée : <strong>IDCC ${esc(c.idcc)}</strong>${c.idcc === '1516' ? ' — organismes de formation' : ''}.` : 'Règles légales par défaut.'} Les valeurs restent modifiables si un accord d'entreprise prévoit mieux.</p>
      ${c.idcc !== '1516' ? '<button class="secondary" id="ccn1516">Appliquer la convention 1516 (organismes de formation)</button>' : ''}
      <form id="ccf"><div class="grid">
        <label>Heures sup remplaçables par du repos, par an (vide = sans limite)<input type="number" name="rcc_max_hours_year" data-allow-empty="1" min="0" max="500" value="${c.rcc_max_hours_year ?? ''}"></label>
        <label>Contingent annuel d'heures sup<input type="number" name="overtime_quota_hours" min="1" max="1000" value="${c.overtime_quota_hours}"></label>
        <label>Majoration des heures complémentaires jusqu'à 1/10 du contrat (%)<input type="number" name="comp_rate1" min="10" max="100" value="${c.comp_rate1}"></label>
      </div>
      <fieldset class="rccq"><legend>Heures sup récupérées en repos : combien de repos pour 1 heure sup ?</legend>
        ${[['majore', '1 h 15 de repos (1 h 30 au-delà de 43 h)', 'Règle de la loi, sans accord particulier.'],
    ['accord', `Taux réduit fixé par un accord : 1 h sup = 1 h + <input type="number" name="rcc_rate" min="10" max="50" value="${c.rcc_rate || 10}" style="width:70px;display:inline-block;margin:0 4px"> % de repos`, 'Un accord d\'entreprise (ou de branche) peut baisser la majoration jusqu\'à 10 % : 1 h sup = 1 h 06 de repos.'],
    ['annualise', '1 h = 1 h de repos : temps de travail annualisé', 'Avec un accord d\'aménagement du temps de travail sur l\'année : les heures au-delà de 35 h une semaine se récupèrent heure pour heure. Seules les heures au-delà de 1 607 h dans l\'année sont des heures sup (ZotRH vous alerte).'],
    ['simple', '1 h = 1 h de repos, et la majoration payée sur le bulletin', 'Le salarié récupère l\'heure et touche les 25 % (ou 50 %) en argent.']]
    .map(([k, l, d]) => `<label class="mcase"><input type="radio" name="rcc_equivalence" value="${k}" ${(c.rcc_equivalence || 'majore') === k ? 'checked' : ''}><span><strong>${l}</strong><small class="muted">${d}</small></span></label>`).join('')}
        <p class="small muted">Pourquoi ? Une heure sup non payée doit être compensée par un repos qui vaut autant que le paiement majoré (Code du travail, art. L3121-28 et L3121-33). « 1 h = 1 h » sans rien d'autre n'est possible qu'avec un temps de travail annualisé prévu par accord.</p></fieldset>
      <label class="small"><input type="checkbox" name="cp_sick_full_paid" ${c.cp_sick_full_paid ? 'checked' : ''} style="width:auto"> Maladie indemnisée à taux plein = travail effectif pour les congés payés</label>
      <button type="submit">Enregistrer</button></form>
      <p class="notice">Convention 1516 : contingent de 145 h par an (art. 10-1), heures sup payées ou remplacées par un repos dans la limite de 90 h par an, majorations légales (25 % puis 50 %), heures complémentaires majorées de 20 % jusqu'à 1/10 du contrat, maladie à 100 % comptée pour les CP (art. 12), jour férié travaillé majoré de 100 % ou récupéré.</p></div>
    <div class="card"><h2>Temps de travail (règlement intérieur)</h2><form id="tf"><div class="grid">
      <fieldset class="pmodes" style="grid-column:1/-1"><legend>Heures supplémentaires dans l'entreprise <small class="muted">(cochez seulement ce que vous pratiquez)</small></legend>
        <label class="row small"><input type="checkbox" name="ot_pay" ${c.overtime_both || c.overtime_mode === 'pay' ? 'checked' : ''} style="width:auto"> <span><strong>Payées</strong> sur le bulletin, avec leur majoration</span></label>
        <label class="row small"><input type="checkbox" name="ot_rcc" ${c.overtime_both || c.overtime_mode === 'rcc' ? 'checked' : ''} style="width:auto"> <span><strong>Récupérées en repos</strong> (repos compensateur, non payées)</span></label>
        <label id="otdef" ${c.overtime_both ? '' : 'hidden'}>Pour les nouveaux salariés<select name="overtime_mode"><option value="pay" ${c.overtime_mode === 'pay' ? 'selected' : ''}>Payées</option><option value="rcc" ${c.overtime_mode === 'rcc' ? 'selected' : ''}>Récupérées en repos</option></select></label>
        <small class="muted" id="othint" ${c.overtime_both ? '' : 'hidden'}>Choisissez ensuite pour chacun dans « Règles par salarié » ci-dessous.</small></fieldset>
      <fieldset class="pmodes" style="grid-column:1/-1"><legend>Modes de pointage utilisés <small class="muted">(cochez les deux si cela dépend des salariés)</small></legend>
        <label class="row small"><input type="checkbox" name="pm_free" ${c.punch_both || c.punch_mode === 'free' ? 'checked' : ''} style="width:auto"> <span><strong>Planning libre</strong> : le salarié gère sa semaine, validation en fin de mois (ex. commerciaux, cadres)</span></label>
        <label class="row small"><input type="checkbox" name="pm_validation" ${c.punch_both || c.punch_mode === 'validation' ? 'checked' : ''} style="width:auto"> <span><strong>Validation systématique</strong> de chaque écart avec le planning (ex. personnel de bureau, accueil)</span></label>
        <label id="pmdef" ${c.punch_both ? '' : 'hidden'}>Mode des salariés non répartis (et des nouveaux)<select name="punch_mode"><option value="free" ${c.punch_mode === 'free' ? 'selected' : ''}>Planning libre</option><option value="validation" ${c.punch_mode === 'validation' ? 'selected' : ''}>Validation systématique</option></select></label>
        <small class="muted" id="pmhint" ${c.punch_both ? '' : 'hidden'}>Répartissez ensuite les salariés dans « Règles par salarié » ci-dessous.</small></fieldset>
      <label>Créneau ajouté par un salarié (rendez-vous, salon, soirée…)<select name="proposal_mode">
        <option value="approval" ${c.proposal_mode !== 'inform' ? 'selected' : ''}>Demande : accord du responsable avant d'être compté</option>
        <option value="inform" ${c.proposal_mode === 'inform' ? 'selected' : ''}>Information : ajouté directement, le responsable est prévenu</option></select></label>
      <label>Tolérance avant retard ou écart (minutes)<input type="number" name="punch_tolerance_min" min="0" max="30" value="${c.punch_tolerance_min}"></label>
      <label>Mise en garde à partir de … retards dans le mois<input type="number" name="late_warning_threshold" min="1" max="31" value="${c.late_warning_threshold}"></label>
      <label>Pointeuse QR code sur site<select name="qr_mode">${[['off', 'Désactivée (position seule)'], ['optional', 'Facultative'], ['required', 'Obligatoire sur site (QR + position)']].map(([k, l]) => `<option value="${k}" ${k === c.qr_mode ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>CP acquis par mois (jours ouvrables)<input type="number" name="cp_per_month" step="0.01" min="0" max="5" value="${c.cp_per_month}"></label>
    </div>
    <label class="small"><input type="checkbox" name="overtime_allowed" ${c.overtime_allowed ? 'checked' : ''} style="width:auto"> Le règlement intérieur autorise les heures supplémentaires sans accord préalable</label>
    <label class="small"><input type="checkbox" name="punch_reminders" ${c.punch_reminders !== 0 ? 'checked' : ''} style="width:auto"> Rappels de badgeage sur le téléphone des salariés : arrivée non badgée 15 min après le début prévu, départ non badgé 30 min après la fin prévue, retard à justifier en fin de journée (jamais pendant un congé ou un arrêt)</label>
    <button type="submit">Enregistrer</button></form>
    <p class="notice">Sans heures sup autorisées : en mode « validation », le salarié ne peut pas badger avant son planning sans votre accord, doit demander pour finir plus tard, et reçoit un rappel « allez vous reposer » à l'heure de fin. Dans tous les modes, il est prévenu quand il atteint ses heures de la semaine. Un retard doit toujours être justifié. Attention : des heures réellement travaillées à la demande ou avec l'accord, même tacite, de l'employeur restent dues.</p></div>
    <div class="card" id="exc"></div>
    <div class="card" id="admins"></div>
    <div class="card" id="logocard"></div>
    <div class="card" id="mailcard"></div>
    <div class="card" id="abocard"></div>
    <div class="card" id="sec2fa"></div>
    <div class="card" id="ctrlcard"></div>
    <div class="card"><h2>RGPD</h2><p class="small">Registre des traitements, note d'information des salariés, demandes et violations : tout est dans le menu <a href="#/rgpd">RGPD</a>.</p></div>
    ${ME.employee ? `<div class="card"><h2>Mon compte</h2>
      <p class="small">Ce compte sert à la fois à l'<strong>administration</strong> et à votre <strong>espace salarié</strong> (fiche « ${pn(ME.employee)} »). Vous pouvez les séparer : ce compte devient uniquement votre compte <strong>professionnel</strong> d'administration.</p>
      <div class="grid2"><div><strong class="small">Vous n'avez pas encore de compte personnel</strong><p class="small muted">Créez-le avec votre adresse personnelle, que personne ne verra.</p>
        <button type="button" class="ghost" id="sepbtn">Créer mon compte salarié personnel</button><div id="sepres"></div></div>
      <div><strong class="small">Vous avez déjà un compte salarié personnel</strong><p class="small muted">Choisissez sa fiche : ce compte d'administration s'en détache, et la fiche en double passe « hors effectif » (plus d'apparition en double dans l'organigramme).</p>
        <div class="row"><select id="detsel" style="width:auto;flex:1"><option value="">— Choisir ma fiche personnelle —</option></select><button type="button" class="ghost" id="detbtn">Détacher</button></div></div></div></div>` : ''}
    <div class="card"><h2>Entreprise</h2><form id="cf"><div class="grid">
      <label>Raison sociale<input name="name" value="${esc(c.name)}" required></label>
      <label>SIRET du siège<input name="siret" value="${esc(c.siret)}"></label>
      <label>Secteur de gestion (groupe)<input name="region" value="${esc(c.region || '')}" placeholder="Réunion, France…" data-allow-empty="1"></label>
      <label>IBAN du compte qui paie les salaires ${c.iban_masked ? `(actuel : ${esc(c.iban_masked)})` : ''}<input name="iban" autocomplete="off" placeholder="${c.iban_masked ? 'Laisser vide pour conserver' : 'FR76…'}"></label>
      <label>BIC<input name="bic" value="${esc(c.bic)}"></label>
      <label>Période de paie<select name="period_mode" id="pmode"><option value="civil" ${c.period_end_day >= 31 ? 'selected' : ''}>Mois civil (du 1er au dernier jour du mois)</option><option value="decale" ${c.period_end_day < 31 ? 'selected' : ''}>Décalée (ex. du 26 au 25)</option></select></label>
      <label id="pendl" ${c.period_end_day >= 31 ? 'hidden' : ''}>La période se termine le (jour du mois)<input type="number" min="1" max="28" name="period_end_day" value="${c.period_end_day >= 31 ? 25 : c.period_end_day}"></label>
      <label>Clôture des éléments variables (jour)<input type="number" min="1" max="28" name="variables_cutoff_day" value="${c.variables_cutoff_day}"></label>
      <label>Heures majorées à 25 % avant 50 %<input type="number" step="0.5" min="0" name="ot_tier1_hours" value="${c.ot_tier1_hours}"></label>
      <label class="row small" style="flex-wrap:nowrap;align-items:flex-start;align-self:end"><input type="checkbox" name="qualiopi" ${c.qualiopi ? 'checked' : ''} style="width:auto;margin-top:3px"> <span>Suivi Qualiopi (organisme de formation certifié ou en cours de certification) : synthèse des preuves liées au personnel dans Suivi RH</span></label>
      <label>Géolocalisation au badgeage<select name="geoloc_mode">${[['required', 'Obligatoire'], ['optional', 'Facultative'], ['off', 'Désactivée']].map(([k, l]) => `<option value="${k}" ${k === c.geoloc_mode ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div><button type="submit">Enregistrer</button></form>
    <p class="notice">Avant d'activer la géolocalisation : informez chaque salarié par écrit, inscrivez le traitement au registre RGPD et consultez le CSE s'il existe. La position n'est lue qu'au moment du badgeage.</p></div>
    <div class="card"><h2>Sites</h2><div class="table-wrap"><table><thead><tr><th>Site</th><th>SIRET</th><th>Adresse</th><th class="num">Rayon</th><th></th></tr></thead>
      <tbody>${sites.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(s.siret || '—')}</td><td>${esc(s.address || '')}</td><td class="num">${s.radius_m} m</td><td class="row"><button class="ghost small" data-qr="${s.id}">Affiche QR</button><button class="ghost small" data-semp="${s.id}" data-sname="${esc(s.name)}">Salariés rattachés</button><button class="ghost small" data-rot="${s.id}">Nouveau QR</button><button class="ghost small" data-del="${s.id}">Supprimer</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Aucun site</td></tr>'}</tbody></table></div>
      <div id="sempbox"></div>
      <div class="row" style="margin:10px 0"><button type="button" class="secondary" id="sdisc">Retrouver les établissements de l'entreprise</button><span class="small muted">À partir du SIREN (début du SIRET du siège), dans l'annuaire officiel des entreprises : vous choisissez ceux à ajouter.</span></div>
      <div id="sdiscbox"></div>
      <fieldset class="rccq" id="posite"><legend>Badgeage sur un autre site que celui du salarié : règle des nouveaux salariés</legend>
        <p class="small muted" style="margin:0 0 8px">Exemple : Léa travaille au site Nord. Un jour, elle badge au site Sud (réunion, remplacement…). Que fait ZotRH ? Choisissez ici la règle donnée aux nouveaux salariés ; pour chaque personne, ajustez-la dans « Règles par salarié » (colonne « Badgeage sur un autre site »).</p>
        ${[['own', 'Le badgeage est bloqué : chacun badge uniquement sur son ou ses sites'], ['validate', 'Le badgeage passe, et le responsable est prévenu pour vérifier'], ['all', 'Le badgeage passe librement, quel que soit le site']].map(([k, l]) => `<label class="mcase"><input type="radio" name="posite" value="${k}" ${(c.punch_other_site || 'own') === k ? 'checked' : ''}><span><strong>${l}</strong></span></label>`).join('')}</fieldset>
      <p class="small muted">Un salarié peut être rattaché à plusieurs sites (bouton « Salariés rattachés »). Sans aucun rattachement, il peut badger sur tous les sites. Un rendez-vous planifié hors site reste toujours accepté.</p>
      <h3>Versement mobilité</h3>
      <p class="small muted" style="margin-top:0">Dû à partir de 11 salariés, selon l'intercommunalité de chaque établissement (presque toute La Réunion). Le taux en vigueur se trouve sur urssaf.fr › « Versement mobilité » (recherche par commune) : ZotRH ne l'invente pas.</p>
      <div id="vmbox">${sites.map((s) => `<div class="row vmrow" data-vm="${s.id}"><strong style="min-width:140px">${esc(s.name)}</strong>
        <select data-vmc style="width:auto;flex:1"><option value="">— Commune —</option>${(COMMUNES_RE || []).map((c) => `<option value="${c.insee}" ${c.insee === (s.commune_insee || s.commune_suggest) ? 'selected' : ''}>${esc(c.name)} · ${esc(c.aom_label)}</option>`).join('')}</select>
        <label class="row small" style="margin:0">taux<input data-vmr inputmode="decimal" value="${s.vm_rate ?? ''}" placeholder="%" style="width:80px"> %</label>
        <button type="button" class="ghost small" data-vmsave>Enregistrer</button>${(() => { const ref = (COMMUNES_RE || []).find((c) => c.insee === (s.commune_insee || s.commune_suggest)); return ref && ref.vm_ref != null ? `<small class="muted" style="flex-basis:100%">taux de référence ${esc(ref.aom_label)} : <button type="button" class="linkbtn small" data-vmref="${ref.vm_ref}">${num(ref.vm_ref)} %</button> (depuis le ${fr(ref.vm_ref_since)}, à confirmer sur urssaf.fr)</small>` : ''; })()}${!s.commune_insee && s.commune_suggest ? '<small class="muted" style="flex-basis:100%">commune trouvée dans l\'adresse : vérifiez et enregistrez</small>' : ''}</div>`).join('') || '<p class="muted small">Ajoutez d\'abord vos sites.</p>'}</div>
      <h2>Ajouter un site</h2><form id="sf"><div class="grid">
        <label>Nom<input name="name" required placeholder="Site Nord"></label>
        <label style="grid-column:1/-1">Adresse<span class="row" style="flex-wrap:nowrap"><input name="address" id="saddr" placeholder="ex. 12 rue Juliette Dodu, Saint-Denis" style="flex:1"><button type="button" class="ghost" id="sfind">Trouver</button></span></label>
        <div id="ssugg" style="grid-column:1/-1"></div>
        <label>Latitude <small class="muted">(remplie automatiquement)</small><input name="lat" required inputmode="decimal" placeholder="-20.8957"></label>
        <label>Longitude <small class="muted">(remplie automatiquement)</small><input name="lng" required inputmode="decimal" placeholder="55.5492"></label>
        <label>Rayon (m)<input type="number" name="radius_m" value="150" min="30" max="2000"></label>
        <label>SIRET de l'établissement<input name="siret" inputmode="numeric" pattern="[0-9]{14}" maxlength="14" title="14 chiffres, sans espace" data-allow-empty="1"></label>
      </div><div class="row"><button type="submit">Ajouter</button><button type="button" class="ghost" id="here">Utiliser ma position actuelle</button></div></form></div>`;
  if (c.bank_connect_available) {
    api('GET', '/api/bank/providers').then((list) => {
      $('#bank').insertAdjacentHTML('beforeend', list.map((p) => `<option value="${p.id}" ${p.id === c.bank_provider_id ? 'selected' : ''}>${esc(p.name)}${p.max_transactions ? ` — jusqu'à ${p.max_transactions} salaires par ordre` : ''}${p.sandbox ? ' (test)' : ''}</option>`).join(''));
    }).catch((e) => { $('#bank-cur').textContent = e.message; });
    $('#bank-save').addEventListener('click', async () => {
      try { await api('PUT', '/api/bank/provider', { provider_id: Number($('#bank').value) || null }); toast('Banque enregistrée'); ME = null; router(); } catch (e) { toast(e.message); }
    });
  }
  v.querySelectorAll('[data-cy]').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.cy === 'rouge' && !confirm('Passer en alerte rouge ? Le badgeage sera suspendu pour tous.')) return;
    await api('PUT', '/api/company/cyclone', { level: b.dataset.cy }); ME = null; router();
  }));
  $('#pmode').addEventListener('change', (ev) => { $('#pendl').hidden = ev.target.value === 'civil'; });
  onSubmit($('#cf'), async (d) => {
    if (d.period_mode === 'civil') d.period_end_day = 31;
    delete d.period_mode;
    await api('PUT', '/api/company', d); toast('Paramètres enregistrés'); ME = null; router();
  });
  onSubmit($('#ccf'), async (d) => {
    d.rcc_max_hours_year = d.rcc_max_hours_year === '' || d.rcc_max_hours_year == null ? '' : Number(d.rcc_max_hours_year);
    await api('PUT', '/api/company', d); toast('Règles de la convention enregistrées'); ME = null; router();
  });
  $('#ccn1516')?.addEventListener('click', async () => {
    if (!confirm('Appliquer les règles de la convention des organismes de formation (IDCC 1516) ?')) return;
    try { await api('PUT', '/api/company', { apply_ccn: '1516' }); toast('Convention 1516 appliquée'); ME = null; router(); } catch (e) { toast(e.message); }
  });
  const pmToggle = () => {
    const E = $('#tf').elements, both = E.pm_free.checked && E.pm_validation.checked, ob = E.ot_pay.checked && E.ot_rcc.checked;
    $('#pmdef').hidden = !both; $('#pmhint').hidden = !both; $('#otdef').hidden = !ob; $('#othint').hidden = !ob;
  };
  $('#tf').elements.ot_pay.addEventListener('change', pmToggle); $('#tf').elements.ot_rcc.addEventListener('change', pmToggle);
  $('#tf').elements.pm_free.addEventListener('change', pmToggle); $('#tf').elements.pm_validation.addEventListener('change', pmToggle);
  onSubmit($('#tf'), async (d) => {
    d.punch_modes = [d.pm_free && 'free', d.pm_validation && 'validation'].filter(Boolean);
    if (!d.punch_modes.length) throw new Error('Cochez au moins un mode de pointage');
    if (d.punch_modes.length === 1) d.punch_mode = d.punch_modes[0];
    d.overtime_modes = [d.ot_pay && 'pay', d.ot_rcc && 'rcc'].filter(Boolean);
    if (!d.overtime_modes.length) throw new Error('Cochez au moins un traitement des heures supplémentaires');
    if (d.overtime_modes.length === 1) d.overtime_mode = d.overtime_modes[0];
    delete d.pm_free; delete d.pm_validation; delete d.ot_pay; delete d.ot_rcc;
    await api('PUT', '/api/company', d); toast('Règles de temps de travail enregistrées'); ME = null; router();
  });
  timeExceptions($('#exc'));
  $('#sepbtn')?.addEventListener('click', async () => {
    try {
      const r = await api('POST', '/api/me/separate');
      $('#sepres').innerHTML = `<div class="alert info small">Ouvrez ce lien <strong>dans une fenêtre de navigation privée</strong> (ou sur votre téléphone), valable ${r.expires_days} jours. Choisissez votre adresse personnelle et un mot de passe : ce compte-ci deviendra alors purement administratif.
        <div class="calurl"><input readonly value="${esc(r.url)}" id="sepurl"><button type="button" id="sepcopy">Copier</button></div></div>`;
      $('#sepcopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.url); toast('Lien copié'); } catch { $('#sepurl').select(); } });
    } catch (e) { toast(e.message); }
  });
  if ($('#detsel')) api('GET', '/api/employees').then((emps) => {
    $('#detsel').insertAdjacentHTML('beforeend', emps.filter((x) => x.active && x.has_account && x.id !== ME.employee.id)
      .sort((a, b) => (a.last_name === ME.employee.last_name ? -1 : 0) - (b.last_name === ME.employee.last_name ? -1 : 0))
      .map((x) => `<option value="${x.id}">${pn(x)}${x.job_title ? ` — ${esc(x.job_title)}` : ''}</option>`).join(''));
  }).catch(() => {});
  $('#detbtn')?.addEventListener('click', async () => {
    const id = Number($('#detsel').value); if (!id) return toast('Choisissez votre fiche personnelle');
    if (!confirm('Détacher ce compte d\'administration de votre fiche salarié ? Vous utiliserez votre compte personnel pour votre espace salarié.')) return;
    try { await api('POST', '/api/me/detach', { employee_id: id }); toast('C\'est fait : ce compte est désormais uniquement administratif'); ME = null; VIEW = 'admin'; router(); } catch (e) { toast(e.message); }
  });
  twoFaCard($('#sec2fa')).catch(() => {});
  logoCard($('#logocard')).catch(() => {});
  mailCard($('#mailcard')).catch(() => {});
  if (ME.commerce) aboCard($('#abocard')).catch(() => {}); else $('#abocard')?.remove();
  controlsCard($('#ctrlcard')).catch(() => {});
  api('GET', '/api/admins').then((a) => {
    const named = a.admins.filter((x) => !x.owner).length;
    $('#admins').innerHTML = `<h2>Administrateurs (${named}/${a.max} nommés)</h2>
      ${a.admins.map((x) => `<div class="absent"><span><strong>${esc(x.name)}</strong> ${x.owner ? '<span class="pill">créateur de l\'espace</span>' : ''} <small class="muted">${esc(x.job)}</small></span>
        ${a.can_grant && !x.owner ? `<button type="button" class="ghost small" data-unadmin="${x.id}">Retirer le rôle</button>` : ''}</div>`).join('')}
      <p class="small muted">${a.can_grant ? `Vous êtes le créateur de l'espace : vous seul pouvez nommer jusqu'à ${a.max} administrateurs, depuis la fiche du salarié (« Créer son espace », rôle Administrateur RH). Un salarié ne peut pas le demander lui-même.` : 'Seul le créateur de l\'espace peut nommer ou retirer un administrateur.'}</p>`;
    $('#admins').querySelectorAll('[data-unadmin]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Retirer le rôle d\'administrateur ? La personne garde son espace salarié.')) return;
      try { await api('DELETE', `/api/admins/${b.dataset.unadmin}`); toast('Rôle retiré'); router(); } catch (e) { toast(e.message); }
    }));
  }).catch(() => { $('#admins').remove(); });
  $('#paymode').addEventListener('change', async (ev) => { try { await api('PUT', '/api/company', { payroll_mode: ev.target.value }); toast('Mode de paie enregistré'); ME = null; router(); } catch (e) { toast(e.message); } });
  $('#posite').addEventListener('change', async (ev) => { try { await api('PUT', '/api/company', { punch_other_site: ev.target.value }); ME.company.punch_other_site = ev.target.value; toast('Réglage enregistré'); } catch (e) { toast(e.message); } });
  const discover = async (sirets = '') => {
    const box = $('#sdiscbox'); box.innerHTML = '<p class="muted small">Recherche dans l\'annuaire des entreprises…</p>';
    try {
      const d = await api('GET', `/api/sites/discover${sirets ? `?sirets=${encodeURIComponent(sirets)}` : ''}`);
      const fresh = d.establishments.filter((e) => !e.already);
      box.innerHTML = `<div class="card inset"><h3>${esc(d.name)} — SIREN ${esc(d.siren.replace(/(\d{3})(?=\d)/g, '$1 '))}</h3>
        <p class="small muted">${d.establishments.length} établissement(s) ouvert(s) trouvé(s) dans l'annuaire officiel des entreprises (données INSEE). Cochez ceux à ajouter comme sites de badgeage ; vous pourrez ensuite ajuster le nom et le rayon.</p>
        ${d.establishments.map((e) => `<label class="pick"><input type="checkbox" value="${esc(e.siret)}" ${e.already ? 'disabled checked' : 'checked'}><span><strong>${esc(e.name)}</strong>${e.siege ? ' <span class="pill">siège</span>' : ''}${e.already ? ' <span class="pill ok">déjà ajouté</span>' : ''}
          <small class="muted" style="display:block">SIRET ${esc(e.siret)} · ${esc(e.address)}${e.lat == null ? ' · position à retrouver depuis l\'adresse' : ''}</small></span></label>`).join('')}
        ${d.not_found?.length ? `<div class="alert medium">Introuvable(s) dans l'annuaire ou fermé(s) : ${d.not_found.map(esc).join(', ')}</div>` : ''}
        ${d.open_count > d.establishments.length ? `<p class="small warn-t">L'annuaire indique ${d.open_count} établissements ouverts, ${d.establishments.length} retrouvé(s). Collez les SIRET manquants (sur l'avis de situation INSEE ou annuaire-entreprises.data.gouv.fr) :</p>
          <div class="row"><input id="sdiscsir" placeholder="ex. 97828986600052, 97828986600060" style="flex:1;min-width:240px"><button type="button" class="ghost" id="sdiscgo">Rechercher ces SIRET</button></div>` : ''}
        <div class="row">${fresh.length ? '<button type="button" id="sdiscadd">Ajouter les établissements cochés</button>' : '<span class="small muted">Tous les établissements sont déjà ajoutés.</span>'}<button type="button" class="ghost" id="sdiscx">Fermer</button></div></div>`;
      $('#sdiscx').addEventListener('click', () => { box.innerHTML = ''; });
      $('#sdiscgo')?.addEventListener('click', () => discover($('#sdiscsir').value));
      $('#sdiscadd')?.addEventListener('click', async () => {
        const sirets = [...box.querySelectorAll('input[type=checkbox]:checked:not(:disabled)')].map((x) => x.value);
        try { const r = await api('POST', '/api/sites/import', { sirets }); toast(`${r.created} site(s) ajouté(s)${r.skipped.length ? `, ${r.skipped.length} à ajouter à la main (adresse introuvable)` : ''}`); router(); } catch (e) { toast(e.message); }
      });
    } catch (e) { box.innerHTML = `<div class="alert medium">${esc(e.message)}</div>`; }
  };
  $('#sdisc').addEventListener('click', () => discover());
  v.querySelectorAll('[data-semp]').forEach((b) => b.addEventListener('click', async () => {
    const list = await api('GET', `/api/sites/${b.dataset.semp}/employees`);
    const box = $('#sempbox');
    box.innerHTML = `<div class="card inset"><h3>Salariés rattachés au site « ${esc(b.dataset.sname)} »</h3>
      <div class="pick-grid">${list.map((e) => `<label class="pick"><input type="checkbox" value="${e.id}" ${e.attached ? 'checked' : ''}><span><strong>${pn(e)}</strong>
        <small class="muted">${esc(e.job_title || '')}${e.main ? ' · site principal' : e.attached ? ' · site supplémentaire' : e.main_site ? ` · rattaché(e) à ${esc(e.main_site)}` : ' · aucun site'}</small></span></label>`).join('') || '<p class="muted">Aucun salarié.</p>'}</div>
      <div class="row"><button type="button" id="sempsave">Enregistrer</button><button type="button" class="ghost" id="sempx">Fermer</button></div>
      <p class="small muted">Cocher ajoute ce site à la personne (site principal si elle n'en avait pas, sinon site supplémentaire). Décocher le retire.</p></div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('#sempx').addEventListener('click', () => { box.innerHTML = ''; });
    $('#sempsave').addEventListener('click', async () => {
      const ids = [...box.querySelectorAll('input[type=checkbox]:checked')].map((x) => Number(x.value));
      try { await api('PUT', `/api/sites/${b.dataset.semp}/employees`, { employee_ids: ids }); toast('Rattachements enregistrés'); box.innerHTML = ''; } catch (e) { toast(e.message); }
    });
  }));
  v.querySelectorAll('[data-vmref]').forEach((b) => b.addEventListener('click', () => { b.closest('[data-vm]').querySelector('[data-vmr]').value = b.dataset.vmref; }));
  v.querySelectorAll('[data-vmsave]').forEach((b) => b.addEventListener('click', async () => {
    const row = b.closest('[data-vm]');
    try { await api('PUT', `/api/sites/${row.dataset.vm}/vm`, { commune_insee: row.querySelector('[data-vmc]').value, vm_rate: row.querySelector('[data-vmr]').value }); toast('Versement mobilité enregistré : recalculez la paie du mois'); } catch (e) { toast(e.message); }
  }));
  onSubmit($('#sf'), async (d) => { await api('POST', '/api/sites', { ...d, lat: Number(d.lat), lng: Number(d.lng) }); toast('Site ajouté'); router(); });
  const findAddr = async () => {
    const text = $('#saddr').value.trim();
    if (text.length < 3) { toast('Saisissez l\'adresse du site'); return; }
    try {
      const list = await api('GET', `/api/geocode?q=${encodeURIComponent(text)}`);
      $('#ssugg').innerHTML = list.length ? `<p class="small muted">Choisissez l'adresse exacte :</p>${list.map((x, i) => `<button type="button" class="ghost small sugg" data-i="${i}">${esc(x.label)}</button>`).join(' ')}` : '<p class="small">Adresse introuvable : vérifiez-la, ou utilisez « Ma position actuelle » depuis le site.</p>';
      $('#ssugg').querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => {
        const x = list[Number(b.dataset.i)], f = $('#sf');
        f.address.value = x.label; f.lat.value = x.lat.toFixed(6); f.lng.value = x.lng.toFixed(6);
        $('#ssugg').innerHTML = `<p class="small ok-t">✓ Position trouvée : ${esc(x.label)}</p>`;
      }));
    } catch (e) { toast(e.message); }
  };
  $('#sfind').addEventListener('click', findAddr);
  $('#saddr').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); findAddr(); } });
  $('#here').addEventListener('click', async () => {
    try { const p = await locate(true); $('#sf').lat.value = p.coords.latitude.toFixed(6); $('#sf').lng.value = p.coords.longitude.toFixed(6); } catch (e) { toast(e.message); }
  });
  v.querySelectorAll('[data-qr]').forEach((b) => b.addEventListener('click', () => window.open(`/api/sites/${b.dataset.qr}/qr-poster`, '_blank', 'noopener')));
  v.querySelectorAll('[data-rot]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Générer un nouveau QR code ? L\'affiche actuelle ne fonctionnera plus : il faudra imprimer la nouvelle.')) return;
    await api('POST', `/api/sites/${b.dataset.rot}/qr/rotate`); toast('Nouveau QR code généré : imprimez la nouvelle affiche');
  }));
  v.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Supprimer ce site ?')) return; await api('DELETE', `/api/sites/${b.dataset.del}`); router();
  }));
}

router();

/* ---------- Mutuelle ---------- */
const MUT_STATUS = { adherent: '<span class="pill ok">affilié(e)</span>', dispense: '<span class="pill warn">dispensé(e)</span>', a_traiter: '<span class="pill bad">réponse attendue</span>' };
const MUT_REQ = { draft: 'brouillon', submitted: 'signée, en cours de transmission', transmitted: 'transmise à la mutuelle' };
const costs = (l) => l.map((f) => `<li>${esc(f.label)}${f.cost ? ` <small class="muted">${esc(f.cost)}</small>` : ''}</li>`).join('');

function mutuelleInfoCard(i) {
  return `<div class="card"><h2>La mutuelle de l'entreprise</h2>
    ${i.organisme ? `<p><strong>${esc(i.organisme)}</strong>${i.contrat ? ` <small class="muted">contrat n° ${esc(i.contrat)}</small>` : ''}</p>` : `<p class="muted">Le service RH n'a pas encore renseigné la fiche de la mutuelle.${(NAV_ROLE || ME.user.role) === 'admin' ? ' <a href="#/mutuelle-rh">La renseigner (RH › Mutuelle)</a>' : ''}</p>`}
    ${i.cotisation_cents != null ? `<div class="grid mut-kpi"><div><div class="muted small">Cotisation mensuelle</div><strong>${euros(i.cotisation_cents)}</strong></div>
      <div><div class="muted small">Payée par l'employeur (${num(i.employer_pct)} %)</div><strong>${euros(i.employer_share_cents)}</strong></div>
      <div><div class="muted small">Votre part, retenue sur le bulletin</div><strong>${euros(i.employee_share_cents)}</strong></div></div>` : ''}
    ${i.formulas.length ? `<h3>Couvertures</h3><ul>${costs(i.formulas)}</ul>` : ''}
    ${i.options.length ? `<h3>Options facultatives <small class="muted">(à votre charge)</small></h3><ul>${costs(i.options)}</ul>` : ''}
    ${i.garanties ? `<h3>Garanties</h3><p class="prewrap">${esc(i.garanties)}</p>` : ''}
    <div class="row">${i.site_url ? `<a href="${esc(i.site_url)}" target="_blank" rel="noopener">Espace adhérent</a>` : ''}
      ${i.contact_phone ? `<span class="small">${ICO.phone} ${esc(i.contact_phone)}</span>` : ''}${i.contact_email ? `<span class="small">${ICO.mail} ${esc(i.contact_email)}</span>` : ''}</div></div>`;
}

function mutuelleDocsCard(d, admin, extra = '') {
  if (!d.length && !admin) return '';
  return `<div class="card"><h2>Documents de la mutuelle</h2>${d.map((x) => `<div class="absent"><span><strong>${esc(x.title)}</strong> <small class="muted">${esc(x.type_label)} · ${fr(x.uploaded_at)}${admin && !x.visible ? ' · réservé au service RH' : ''}</small>
      ${x.ack_required ? (x.acked_at ? `<span class="pill ok">reçu le ${fr(x.acked_at)}</span>` : '<span class="pill bad">accusé de réception demandé</span>') : ''}
      ${admin && x.ack_required ? `<button type="button" class="linkbtn" data-macks="${x.id}">${x.ack_count}/${x.ack_total} accusé(s) de réception</button>` : ''}</span>
    <span class="row"><button class="ghost small" data-mfile="${x.id}">Lire</button>${x.ack_required && !x.acked_at ? `<button class="small" data-mack="${x.id}">J'en accuse réception</button>` : ''}
      ${admin ? `<label class="ghost-file"><input type="file" accept="application/pdf" hidden data-mrep="${x.id}" data-type="${x.type}" data-title="${esc(x.title)}" data-ack="${x.ack_required ? 1 : 0}" data-vis="${x.visible ? 1 : 0}"><span class="btnlike ghost small">Nouvelle version</span></label><button class="ghost small" data-march="${x.id}">Retirer</button>` : ''}</span></div>`).join('') || '<p class="muted small">Aucun document déposé.</p>'}${extra}</div>`;
}

function bindMutuelleDocs(v, reload) {
  v.querySelectorAll('[data-mfile]').forEach((b) => b.addEventListener('click', () => download(`/api/mutuelle/documents/${b.dataset.mfile}`, 'mutuelle.pdf').catch((e) => toast(e.message))));
  v.querySelectorAll('[data-mack]').forEach((b) => b.addEventListener('click', async () => { try { await api('POST', `/api/mutuelle/documents/${b.dataset.mack}/ack`); toast('Accusé de réception enregistré'); reload(); } catch (e) { toast(e.message); } }));
}

async function viewMutuelle(v) {
  parcoursBanner(v, true);
  const m = await api('GET', '/api/mutuelle');
  const i = m.info, pending = m.requests.find((r) => r.status === 'submitted');
  v.innerHTML = `<h1>Ma mutuelle</h1>
    <div class="card"><h2>Ma situation : ${MUT_STATUS[m.status]}</h2>
      ${m.requests.filter((r) => r.status !== 'draft').map((r) => `<div class="absent"><span><strong>${r.kind === 'affiliation' ? 'Demande d\'affiliation' : 'Demande de dispense'}</strong>
          <small class="muted">signée le ${fr(r.submitted_at)} · ${MUT_REQ[r.status]}${r.proof_valid_until ? ` · valable jusqu'au ${fr(r.proof_valid_until)}` : ''}</small></span>
          <span class="row">${r.document_id ? `<button class="ghost small" data-mdoss="${r.id}">Dossier complet (PDF)</button>` : ''}</span></div>`).join('') || '<p class="muted small">Aucune demande pour le moment.</p>'}
      ${m.status === 'a_traiter' ? `<div class="alert medium">La mutuelle d'entreprise est obligatoire, sauf cas de dispense prévus par la loi${i.regime_start ? ` (mise en place le ${fr(i.regime_start)})` : ''}. Choisissez ci-dessous : adhérer, ou demander une dispense avec votre justificatif.</div>` : ''}</div>
    ${mutuelleInfoCard(i)}
    ${mutuelleDocsCard(i.documents, false)}
    <div class="card"><h2>Mes démarches</h2>
      <div class="tabs">${!pending && m.status !== 'adherent' ? '<button type="button" data-mk="affiliation">J\'adhère</button>' : ''}${!pending ? `<button type="button" class="ghost" data-mk="dispense">${m.status === 'adherent' ? 'Ma situation change : dispense' : 'Je demande une dispense'}</button>` : ''}
        ${m.status === 'adherent' ? '<button type="button" class="ghost" data-mk="resiliation">Résilier ma mutuelle personnelle</button><button type="button" class="ghost" id="mattest">Attestation d\'affiliation</button>' : ''}</div>
      ${pending ? '<p>Votre demande est signée : le service RH la transmet à la mutuelle.</p>' : ''}
      <form id="mf"></form></div>`;
  bindMutuelleDocs(v, () => viewMutuelle(v));
  v.querySelectorAll('[data-mdoss]').forEach((b) => b.addEventListener('click', () => download(`/api/mutuelle/requests/${b.dataset.mdoss}/dossier.pdf`, 'mutuelle.pdf').catch((e) => toast(e.message))));
  $('#mattest')?.addEventListener('click', async () => { try { const r = await api('POST', '/api/mutuelle/attestation'); toast('Attestation déposée dans votre coffre-fort'); download(`/api/documents/${r.document_id}/file`, 'attestation-mutuelle.pdf'); } catch (e) { toast(e.message); } });
  const form = $('#mf'), p = m.prefill;
  const opt = (arr, cur, empty) => `${empty ? `<option value="">${empty}</option>` : ''}${arr.map((x) => `<option ${cur === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}`;
  const show = (kind) => {
    v.querySelectorAll('[data-mk]').forEach((b) => b.classList.toggle('ghost', b.dataset.mk !== kind));
    form.dataset.kind = kind;
    if (kind === 'affiliation') {
      const ch = (k) => i.champs.includes(k);
      form.innerHTML = `${m.status === 'dispense' ? '<p class="small">Vous étiez dispensé(e) : vous pouvez adhérer à tout moment. Votre dispense prendra fin.</p>' : ''}
        <div class="grid"><label>Date d'effet<input type="date" name="effective_date" value="${m.default_effective}" required></label>
          ${i.formulas.length ? `<label>Couverture<select name="formula">${i.formulas.map((f) => `<option value="${esc(f.label)}">${esc(f.label)}${f.cost ? ` (${esc(f.cost)})` : ''}</option>`).join('')}</select></label>` : ''}
          ${i.options.length ? `<label>Option facultative à ma charge<select name="option"><option value="">Aucune</option>${i.options.map((f) => `<option value="${esc(f.label)}">${esc(f.label)}${f.cost ? ` (${esc(f.cost)})` : ''}</option>`).join('')}</select></label>` : ''}</div>
        <h3>Mes informations pour la mutuelle</h3><div class="grid">
          <label>Nom de naissance<input data-i="birth_name" value="${esc(p.birth_name)}"></label><label>Date de naissance<input type="date" data-i="birth_date" value="${esc(p.birth_date)}"></label>
          ${ch('nir') ? `<label>N° de sécurité sociale<input data-i="nir" value="${esc(p.nir)}" required inputmode="numeric" placeholder="2 95 01 97 411 001 23"></label>` : ''}
          ${ch('adresse') ? `<label>Adresse<input data-i="adresse" value="${esc(p.adresse)}" required></label><label>Code postal<input data-i="cp" value="${esc(p.cp)}" required></label><label>Ville<input data-i="ville" value="${esc(p.ville)}" required></label>` : ''}
          ${ch('telephone') ? `<label>Téléphone<input data-i="telephone" value="${esc(p.telephone)}"></label>` : ''}${ch('email') ? `<label>E-mail<input type="email" data-i="email" value="${esc(p.email)}"></label>` : ''}
          ${ch('situation') ? `<label>Situation familiale<select data-i="situation" required>${opt(m.situations, '', '—')}</select></label>` : ''}
          ${ch('csp') ? `<label>Catégorie socioprofessionnelle<select data-i="csp" required>${opt(m.csp, '', '—')}</select></label>` : ''}
          ${ch('enfants') ? '<label>Enfants à charge<input type="number" min="0" max="20" data-i="enfants"></label>' : ''}</div>
        <h3>Ayants droit à couvrir <small class="muted">(cotisation à votre charge, selon la couverture)</small></h3><div id="mben"></div>
        <button type="button" class="ghost small" id="maddb">+ Ajouter un ayant droit</button>
        ${m.pieces.length ? `<h3>Pièces à joindre</h3><p class="small muted">PDF ou photo. Vous pourrez aussi les remettre plus tard au service RH.</p>${m.pieces.map((pc) => `<label class="mpiece">${esc(pc.label)} <small class="muted">${esc(pc.when_label)}</small><input type="file" accept="application/pdf,image/jpeg,image/png" data-piece="${pc.index}"></label>`).join('')}` : ''}
        ${i.regles ? `<p class="small muted prewrap">${esc(i.regles)}</p>` : ''}
        <label>Commentaire<input name="comment" maxlength="500"></label>
        <button type="submit">Continuer vers la signature</button>`;
      $('#maddb').addEventListener('click', () => $('#mben').insertAdjacentHTML('beforeend', `<div class="grid mbrow"><label>Lien<select data-b="relation">${Object.entries(m.relations).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
        <label>Nom<input data-b="last_name" required maxlength="60"></label><label>Prénom<input data-b="first_name" required maxlength="60"></label><label>Né(e) le<input type="date" data-b="birth_date"></label>
        <label>Profession (CSP)<select data-b="csp">${opt(m.csp, '', '—')}</select></label><label>N° de sécurité sociale<input data-b="nir" inputmode="numeric"></label></div>`));
    } else if (kind === 'dispense') {
      form.innerHTML = `${m.status === 'adherent' ? '<p class="small">En cours de contrat, une dispense n\'est possible que si votre situation change (par exemple : complémentaire santé solidaire, couverture par la mutuelle obligatoire de votre conjoint).</p>' : ''}
      <fieldset class="mcases"><legend>Mon cas</legend>${m.cases.map((c) => `<label class="mcase ${c.unavailable ? 'off' : ''}"><input type="radio" name="dispense_case" value="${c.key}" ${c.unavailable ? 'disabled' : ''} required>
        <span>${esc(c.label)}<small class="muted">${esc(c.ref)}${c.proof ? ' · justificatif obligatoire' : ' · sans justificatif'}${c.annual ? ' · à renouveler chaque année' : ''}${c.unavailable ? `<br>${esc(c.unavailable)}` : ''}</small></span></label>`).join('')}</fieldset>
      <div class="grid"><label id="muntil" hidden><span></span><input type="date" name="coverage_until"></label>
        <label>Organisme qui vous couvre déjà (facultatif)<input name="organisme_autre" maxlength="120"></label>
        <label id="mproof" hidden>Justificatif (PDF ou photo)<input type="file" name="proof" accept="application/pdf,image/jpeg,image/png"></label></div>
      <label>Commentaire<input name="comment" maxlength="500"></label>
      <p class="small muted">En demandant une dispense, vous renoncez aux remboursements du régime, à la part patronale, à la portabilité en cas de chômage et au maintien des garanties de la loi Evin. Vous pourrez adhérer à tout moment.</p>
      <button type="submit">Continuer vers la signature</button>`;
      form.querySelectorAll('[name=dispense_case]').forEach((r) => r.addEventListener('change', () => {
        const c = m.cases.find((x) => x.key === r.value);
        $('#muntil').hidden = !c.until; $('#muntil span').textContent = c.until || ''; form.coverage_until.required = Boolean(c.until);
        $('#mproof').hidden = !c.proof; form.proof.required = c.proof;
      }));
    } else {
      form.innerHTML = `<p class="small">ZotRH prépare la lettre de résiliation de votre mutuelle personnelle : l'adhésion à une mutuelle collective obligatoire permet de la résilier à tout moment. Joignez-y l'attestation d'affiliation (bouton ci-dessus).</p>
        <div class="grid"><label>Ma mutuelle personnelle<input name="organisme" required maxlength="120"></label><label>Son adresse<input name="adresse_organisme" maxlength="200"></label>
          <label>N° de contrat<input name="contrat" maxlength="60"></label><label>Date de fin souhaitée<input type="date" name="date_effet" value="${today()}"></label>
          <label>Motif<select name="motif"><option value="collective">Adhésion à la mutuelle collective obligatoire</option><option value="chatel">Résiliation après un an d'adhésion</option><option value="echeance">Échéance annuelle</option></select></label></div>
        <button type="submit">Préparer ma lettre</button>`;
    }
  };
  v.querySelectorAll('[data-mk]').forEach((b) => b.addEventListener('click', () => show(b.dataset.mk)));
  if (!pending && m.status !== 'adherent') show('affiliation');
  else if (!pending) show('dispense');
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      const kind = form.dataset.kind;
      if (kind === 'resiliation') {
        const r = await api('POST', '/api/mutuelle/resiliation', Object.fromEntries([...form.elements].filter((x) => x.name).map((x) => [x.name, x.value])));
        toast('Lettre déposée dans votre coffre-fort : signez-la et envoyez-la en recommandé');
        await download(`/api/documents/${r.document_id}/file`, 'resiliation-mutuelle.pdf');
        return;
      }
      const body = { kind };
      for (const el of form.elements) if (el.name && el.type !== 'file' && el.value && !(el.type === 'radio' && !el.checked)) body[el.name] = el.value;
      if (kind === 'affiliation') {
        body.infos = Object.fromEntries([...form.querySelectorAll('[data-i]')].map((x) => [x.dataset.i, x.value]));
        body.beneficiaries = [...form.querySelectorAll('.mbrow')].map((row) => Object.fromEntries([...row.querySelectorAll('[data-b]')].map((x) => [x.dataset.b, x.value])));
      }
      const r = await api('POST', '/api/mutuelle/requests', body);
      const put = async (url, file) => { const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file }); if (!res.ok) throw new Error((await res.json()).error); };
      try {
        const proof = form.proof?.files?.[0];
        if (r.needs_proof && proof) await put(`/api/mutuelle/requests/${r.id}/proof`, proof);
        for (const inp of form.querySelectorAll('[data-piece]')) if (inp.files[0]) await put(`/api/mutuelle/requests/${r.id}/pieces/${inp.dataset.piece}`, inp.files[0]);
      } catch (e) { await api('DELETE', `/api/mutuelle/requests/${r.id}`); throw e; }
      mutuelleSign(v, r.id, kind);
    } catch (e) { toast(e.message); } finally { btn.disabled = false; }
  });
}

function mutuelleSign(v, id, kind) {
  const box = document.createElement('div');
  box.className = 'overlay';
  box.innerHTML = `<div class="card dialog"><h2>Signer ma demande ${kind === 'affiliation' ? "d'affiliation" : 'de dispense'}</h2>
    <form id="msg"><label class="row small" style="align-items:flex-start"><input type="checkbox" name="consent" required style="width:auto;margin-top:3px">
      <span>Je certifie l'exactitude de ces informations et je signe électroniquement cette demande. Cette signature a la même valeur que ma signature manuscrite.</span></label>
<label>Recopiez « Lu et approuvé »<input name="mention" required autocomplete="off" placeholder="Lu et approuvé" spellcheck="false"></label>
      <p class="small muted">Fait le <strong>${new Date().toLocaleDateString('fr-FR', { timeZone: 'Indian/Reunion' })}</strong> : la date est ajoutée automatiquement.</p>
            <label>Mon mot de passe ZotRH<input type="password" name="password" required autocomplete="current-password"></label>
      <div class="row"><button type="submit">Signer et envoyer au service RH</button><button type="button" class="ghost" id="mcx">Annuler</button></div></form></div>`;
  document.body.appendChild(box);
  box.querySelector('#mcx').addEventListener('click', async () => { box.remove(); await api('DELETE', `/api/mutuelle/requests/${id}`).catch(() => {}); });
  onSubmit(box.querySelector('#msg'), async (d) => {
    const r = await api('POST', `/api/mutuelle/requests/${id}/sign`, d);
    box.remove();
    if (r.missing?.length) alert(`Demande signée. Pièces encore à remettre au service RH :\n\n- ${r.missing.join('\n- ')}`);
    else toast('Demande signée : le service RH est prévenu. Une copie est dans votre coffre-fort.');
    viewMutuelle(v);
  });
}

// Bien-être : réponse anonyme hebdomadaire, météo de l'équipe (à partir de 5 réponses), contacts d'écoute
const MOOD_LABELS = { top: 'Au top', bien: 'Bien', moyen: 'Moyen', fatigue: 'Fatigué·e', pasbien: 'Pas bien' };
function moodBars(res, threshold) {
  if (!res || !res.counts) return `<p class="muted small">${res && res.total ? `${res.total} réponse(s) pour l'instant. ` : ''}Résultats affichés seulement à partir de ${threshold} réponses, pour que personne ne soit reconnaissable.</p>`;
  const max = Math.max(1, ...Object.values(res.counts));
  return `<div class="mood-bars">${Object.keys(MOOD_LABELS).map((m) => `<div class="repart"><span><i class="mood-dot mood-${m}"></i>${MOOD_LABELS[m]}</span><span class="rbar"><i class="mood-${m}" style="width:${Math.round(res.counts[m] / max * 100)}%"></i></span><strong>${res.counts[m]}</strong></div>`).join('')}</div>
    <p class="small muted">${res.total} réponse(s). Résultats affichés seulement à partir de ${threshold} réponses, pour que personne ne soit reconnaissable.</p>`;
}
function referentCard(ref) {
  const tel = (n) => `<a href="tel:${esc(String(n).replace(/[^\d+]/g, ''))}">${esc(n)}</a>`;
  return `<div class="card"><h2>Besoin d'en parler ?</h2>
    ${ref ? `<p>${esc(ref.note || 'Une personne de confiance t\'écoute, en toute confidentialité et sans passer par la direction.')}</p>
      <p><strong>${esc(ref.name || '')}</strong>${ref.role ? ` <span class="muted">· ${esc(ref.role)}</span>` : ''}<br>${ref.phone ? tel(ref.phone) : ''}${ref.phone && ref.email ? ' · ' : ''}${ref.email ? `<a href="mailto:${esc(ref.email)}">${esc(ref.email)}</a>` : ''}</p>`
    : '<p>Tu peux contacter le <strong>médecin du travail</strong> (service de prévention et de santé au travail) : il est tenu au secret médical et ne rapporte rien à la direction. Demande ses coordonnées au service RH, ou consulte le panneau d\'affichage obligatoire (Communauté › Affichage).</p>'}
    <div class="sos"><div class="small muted" style="letter-spacing:.06em;font-weight:600">EN CAS D'URGENCE</div>
      <div class="sos-row"><a class="sos-num" href="tel:3114">3114</a><span>Prévention du suicide · gratuit, 24 h/24, 7 j/7, aussi à La Réunion</span></div>
      <div class="sos-row"><a class="sos-num" href="tel:15">15</a><span>Samu, urgence médicale</span></div>
      <div class="sos-row"><a class="sos-num" href="tel:112">112</a><span>Numéro d'urgence européen</span></div></div></div>`;
}
async function viewBienEtre(v) {
  const d = await api('GET', '/api/bienetre');
  v.innerHTML = `<h1>Bien-être</h1>
    <div class="card"><p class="muted">Un espace confidentiel. Personne ne voit tes réponses individuelles, pas même la direction : ZotRH ne garde que le nombre total de réponses par humeur, sans ton nom ni l'heure.</p>
      <h2>Comment te sens-tu cette semaine ?</h2>
      ${d.voted ? '<p class="alert low">Merci, ta réponse de la semaine est enregistrée. Tu pourras répondre à nouveau lundi prochain.</p>'
        : `<div class="mood-pick">${d.moods.map((m) => `<button type="button" class="ghost mood-btn" data-mood="${m}"><i class="mood-dot mood-${m}"></i>${MOOD_LABELS[m]}</button>`).join('')}</div>`}</div>
    <div class="card"><h2>La météo de l'équipe</h2>${moodBars(d.team, d.threshold)}
      ${!d.team.counts && d.last_week.counts ? `<h3>La semaine dernière</h3>${moodBars(d.last_week, d.threshold)}` : ''}</div>
    ${referentCard(d.referent)}`;
  v.querySelectorAll('[data-mood]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Répondre « ${MOOD_LABELS[b.dataset.mood]} » pour cette semaine ? (une seule réponse par semaine, anonyme)`)) return;
    try { await api('POST', '/api/bienetre', { mood: b.dataset.mood }); toast('Merci pour ta réponse'); viewBienEtre(v); } catch (e) { toast(e.message); }
  }));
}
async function viewMeteoRh(v) {
  const d = await api('GET', '/api/bienetre/historique');
  const r = d.referent || {};
  const weekLabel = (w) => `semaine ${Number(w.split('-W')[1])}`;
  const shown = d.weeks.filter((w) => w.total).reverse();
  v.innerHTML = `<h1>Météo de l'équipe</h1>
    ${modeEmploi('meteo', ['Chaque semaine, les salariés peuvent dire comment ils se sentent, dans leur espace « Bien-être ».',
      '<strong>Anonymat garanti</strong> : ZotRH n\'enregistre jamais qui a répondu quoi, seulement le total par humeur. Les résultats d\'une semaine n\'apparaissent qu\'à partir de ' + d.threshold + ' réponses.',
      'Indiquez ci-dessous une personne de confiance à contacter (médecin du travail, référent harcèlement, psychologue…) : ses coordonnées s\'affichent dans l\'espace des salariés.'])}
    <div class="card"><h2>12 dernières semaines</h2>${shown.length ? shown.map((w) => `<h3>${weekLabel(w.week)}</h3>${moodBars(w, d.threshold)}`).join('') : '<p class="muted small">Aucune réponse pour le moment.</p>'}</div>
    <div class="card"><h2>Personne à contacter, affichée aux salariés</h2>
      <form id="refform" class="grid2">
        <label>Nom<input name="name" value="${esc(r.name || '')}" placeholder="ex. Dr Martin"></label>
        <label>Fonction<input name="role" value="${esc(r.role || '')}" placeholder="ex. Médecin du travail, référent harcèlement"></label>
        <label>Téléphone<input name="phone" value="${esc(r.phone || '')}" inputmode="tel"></label>
        <label>E-mail<input name="email" value="${esc(r.email || '')}" type="email"></label>
        <label style="grid-column:1/-1">Message (facultatif)<input name="note" value="${esc(r.note || '')}" placeholder="Un référent t'écoute, en toute confidentialité et sans passer par la direction."></label>
        <div><button>Enregistrer</button></div></form>
      <p class="small muted">Sans personne indiquée, les salariés sont invités à contacter le médecin du travail. Les numéros d'urgence (3114, 15, 112) sont toujours affichés.</p></div>`;
  $('#refform').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { await api('PUT', '/api/bienetre/referent', Object.fromEntries(new FormData(ev.target))); toast('Enregistré'); } catch (e) { toast(e.message); }
  });
}
// Pilotage › Impact : 3 familles d'indicateurs mesurées dans l'appli, avec leur méthode de calcul
async function viewImpact(v) {
  const [d, ind] = await Promise.all([api('GET', '/api/impact'), api('GET', '/api/indicateurs').catch(() => null)]);
  const S = d.social, T = d.societal, E = d.environmental, k = ind?.kpis || {};
  const metric = (val, label, how) => `<div class="imp-m"><div class="imp-v">${val}</div><div class="imp-l">${label}</div>${how ? `<div class="imp-h">${how}</div>` : ''}</div>`;
  const na = (txt) => `<span class="imp-na">${txt}</span>`;
  const rows = [
    ['Social et humain', 'Bien-être : réponses « Au top » ou « Bien »', S.wellbeing ? `${S.wellbeing.positive_pct} %` : ''],
    ['Social et humain', 'Participation moyenne au baromètre', S.wellbeing?.participation_pct != null ? `${S.wellbeing.participation_pct} %` : ''],
    ['Social et humain', 'Absentéisme (12 mois)', k.absenteeism12 != null ? `${num(k.absenteeism12)} %` : ''],
    ['Social et humain', 'Heures de formation', S.training_hours], ['Social et humain', 'Salariés formés', S.trained_people],
    ['Sociétal et territorial', 'Jeunes accueillis et formés (apprentis + stagiaires)', T.young_trained],
    ['Sociétal et territorial', 'Salariés de moins de 26 ans', T.under26], ['Sociétal et territorial', 'Part de CDI', T.cdi_pct != null ? `${T.cdi_pct} %` : ''],
    ['Sociétal et territorial', 'Emplois créés (embauches − départs)', T.net_jobs], ['Sociétal et territorial', 'Établissements', T.sites],
    ['Environnemental', 'Feuilles de papier évitées (estimation prudente)', E.sheets_avoided], ['Environnemental', 'Documents dématérialisés', E.documents],
    ['Environnemental', 'Bulletins de paie numériques', E.bulletins], ['Environnemental', 'Contrats signés en ligne', E.signed_contracts],
    ['Environnemental', 'Demandes d\'absence en ligne', E.leave_requests], ['Environnemental', 'Notes de frais en ligne', E.expense_claims],
  ];
  v.innerHTML = `<h1>Impact</h1>
    <p class="muted">3 familles d'indicateurs, mesurées directement dans ZotRH, du ${fr(d.period.from)} au ${fr(d.period.to)}. Chaque chiffre indique sa méthode de calcul : vous pouvez le reprendre tel quel dans un dossier (subvention, label, appel à projets, rapport RSE).</p>
    <div class="imp-grid">
      <div class="imp-card"><div class="imp-top"></div><h2>Social et humain</h2>
        ${metric(S.wellbeing ? `${S.wellbeing.positive_pct} %` : na('—'), 'des réponses au baromètre bien-être sont « Au top » ou « Bien »', S.wellbeing ? `${S.wellbeing.answers} réponses anonymes sur ${S.wellbeing.weeks} semaine(s)${S.wellbeing.participation_pct != null ? `, participation moyenne ${S.wellbeing.participation_pct} %` : ''}. Semaines de moins de 5 réponses exclues.` : 'Apparaît dès qu\'une semaine compte 5 réponses (Mon espace › Bien-être).')}
        ${metric(k.absenteeism12 != null ? `${num(k.absenteeism12)} %` : na('—'), "taux d'absentéisme sur 12 mois", 'Jours d\'arrêt et d\'absence (hors congés payés) ÷ jours de présence.')}
        ${metric(`${num(S.training_hours)} h`, 'de formation', `${S.trained_people} salarié(s) formé(s), ${S.trainings} action(s) du plan de formation.`)}</div>
      <div class="imp-card"><div class="imp-top"></div><h2>Sociétal et territorial</h2>
        ${metric(T.young_trained, 'jeunes accueillis et formés', `${T.apprentices} apprenti(s) et ${T.interns} stagiaire(s) présents sur la période.${T.with_birth ? ` ${T.under26} salarié(s) ont moins de 26 ans.` : ''}`)}
        ${metric(T.cdi_pct != null ? `${T.cdi_pct} %` : na('—'), 'des salariés en CDI', `Sur ${d.headcount} personne(s) dans l'effectif, stagiaires exclus.`)}
        ${metric(`${T.net_jobs > 0 ? '+' : ''}${T.net_jobs}`, 'emploi(s) créé(s) sur 12 mois', `${T.hires} embauche(s), ${T.exits} départ(s), stages exclus${T.sites ? ` · ${T.sites} établissement(s)` : ''}.`)}</div>
      <div class="imp-card"><div class="imp-top"></div><h2>Environnemental</h2>
        ${metric(num(E.sheets_avoided), 'feuilles de papier évitées (estimation)', 'Hypothèse prudente : 1 feuille par document, demande ou note de frais, 2 par contrat signé (un exemplaire par partie). Les archives importées et les bulletins remis en papier ne comptent pas.')}
        ${metric(E.documents, 'documents dématérialisés', `dont ${E.bulletins} bulletin(s) de paie : autant d'impressions et d'envois évités.`)}
        ${metric(E.leave_requests + E.expense_claims + E.signed_contracts, 'démarches faites en ligne', `${E.leave_requests} demande(s) d'absence, ${E.expense_claims} note(s) de frais, ${E.signed_contracts} contrat(s) signé(s).`)}</div>
    </div>
    <div class="row" style="margin-top:12px"><button type="button" class="ghost" id="impcsv">Exporter les indicateurs (Excel / CSV)</button></div>`;
  $('#impcsv').addEventListener('click', () => {
    const cell = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
    const csv = '﻿' + [['Famille', 'Indicateur', 'Valeur'], ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `impact-${d.period.to}.csv`; a.click();
  });
}
// Guide d'utilisation : mode d'emploi pas à pas et catalogue des fonctions, pour chaque profil
const GUIDE = {
  salarie: {
    label: 'Salarié', intro: 'Votre espace personnel : vos horaires, vos absences, vos documents et la vie de l\'équipe, depuis un ordinateur ou votre téléphone.',
    steps: [
      ['Ouvrez le lien d\'invitation reçu par e-mail et choisissez votre mot de passe (10 caractères minimum, difficile à deviner). Vous arrivez sur l\'accueil : chaque tuile ouvre une rubrique.', '#/accueil'],
      ['Sur téléphone, installez l\'application : Mon espace › Application et notifications, puis « Ajouter à l\'écran d\'accueil ». Activez les notifications.', '#/appli'],
      ['Vérifiez vos informations dans Mes coordonnées et dites si vous souhaitez recevoir vos bulletins dans ZotRH ou en papier.', '#/mes-coordonnees'],
      ['Chaque jour : badgez votre arrivée et votre départ (Badger). Votre compteur d\'heures se met à jour dans Mon temps.', '#/badger'],
      ['Pour un congé ou une récupération : Absences › nouvelle demande. Vous êtes prévenu dès qu\'elle est validée.', '#/conges'],
      ['Vos bulletins, contrats et attestations arrivent dans le Coffre-fort. Les documents à signer ou à lire y sont signalés.', '#/coffre'],
    ],
    cat: [
      ['Mon temps de travail', [['#/badger', 'Badger', 'Pointer votre arrivée, vos pauses et votre départ, sur place.'], ['#/temps', 'Mon temps', 'Heures faites, heures supplémentaires, compteur de récupération (RCC) et demande de récupération.'], ['#/planning', 'Planning', 'Vos horaires de la semaine ; saisie de votre semaine de travail habituelle, validée par les RH.']]],
      ['Mes demandes', [['#/conges', 'Absences', 'Demander un congé, une récupération ou une absence, et suivre la réponse ; voir vos soldes.'], ['#/frais', 'Notes de frais', 'Déclarer une dépense avec la photo du justificatif ; remboursement sur le bulletin.']]],
      ['Mes documents et mon dossier', [['#/coffre', 'Coffre-fort', 'Bulletins de paie, contrats, attestations : à consulter, télécharger, signer en ligne.'], ['#/documents-entreprise', "Documents de l'entreprise", 'Règlement intérieur, document unique, notes de service et autres documents mis à disposition.'], ['#/mes-coordonnees', 'Mes coordonnées', 'Adresse, téléphone, contact d\'urgence, choix bulletin papier ou numérique.'], ['#/mes-entretiens', 'Mes entretiens individuels', 'Préparer votre entretien (annuel, professionnel, de suivi), relire et signer le compte rendu.'], ['#/mutuelle', 'Ma mutuelle', 'Garanties, adhésion ou dispense, attestation.']]],
      ['Confiance et sécurité', [['#/signature', 'Signature électronique', 'Signer un document en ligne : lecture, mention « Lu et approuvé », date et mot de passe, avec une preuve.'], ['#/securite', 'Sécurité de mon compte', 'Appareils connectés, dernières connexions, changement de mot de passe.']]],
      ['Bien-être', [['#/bien-etre', 'Bien-être', 'Dire anonymement comment vous allez cette semaine ; contacts d\'écoute et numéros d\'urgence.']]],
      ['Vie de l\'équipe', [['#/equipe', 'Communauté', 'Discussions, annonces, événements, annuaire, actualités et affichage obligatoire.'], ['#/organigramme', 'Organigramme', 'Qui fait quoi dans l\'entreprise.'], ['#/apprendre', 'Apprendre', 'Dictionnaire des mots de la paie et des RH, mini-formations.']]],
    ],
  },
  gerant: {
    label: 'Gérant', intro: 'Une vue d\'ensemble, en lecture, sur la société ou le groupe : effectifs par établissement, indicateurs, vie de l\'équipe. La gestion au quotidien reste faite par l\'administrateur.',
    steps: [
      ['Ouvrez le lien d\'invitation envoyé par l\'administrateur et choisissez votre mot de passe. Vous arrivez sur l\'accueil.', '#/accueil'],
      ['Groupe et gérant : chaque société du groupe, ses établissements (SIRET) et le nombre de salariés rattachés.', '#/groupe'],
      ['Si vous avez plusieurs sociétés, changez de société avec le menu déroulant en haut de l\'accueil.', '#/accueil'],
      ['Consultez les annonces et les actualités de l\'équipe dans Communauté, et l\'organigramme.', '#/equipe'],
      ['Une question sur un chiffre ou un salarié ? Adressez-vous à l\'administrateur : il dispose du détail.', '#/organigramme'],
    ],
    cat: [
      ['Pilotage du groupe', [['#/groupe', 'Groupe et gérant', 'Sociétés, établissements, effectif par SIRET, administrateurs de chaque société.']]],
      ['Vie de l\'équipe', [['#/equipe', 'Communauté', 'Annonces, événements, actualités, affichage obligatoire.'], ['#/organigramme', 'Organigramme', 'Structure de l\'entreprise.'], ['#/apprendre', 'Apprendre', 'Dictionnaire et mini-formations.']]],
    ],
  },
  admin: {
    label: 'Administrateur', intro: 'La gestion RH et paie complète : salariés, temps, absences, documents, paie, obligations légales et pilotage. Un responsable (manager) a accès à une partie de ces écrans pour son équipe.',
    steps: [
      ['Paramètres : vérifiez la société (SIRET, convention collective, sites avec adresse pour le badgeage), ajoutez votre logo, activez la double authentification.', '#/parametres'],
      ['Importez l\'existant : Salariés › import (DSN, Excel), puis le Coffre-fort › Déposer pour les dossiers et bulletins. Lancez « Vérifier le classement des bulletins ».', '#/coffre'],
      ['Invitez les salariés (Salariés › Inviter) : chacun reçoit un lien pour créer son compte.', '#/salaries'],
      ['Organisez le temps : Planning (semaine type ou semaine par semaine), règles d\'heures supplémentaires et de récupération dans Paramètres.', '#/planning'],
      ['Chaque mois : validez les absences et les variables (Paie › Absences et variables), préparez la paie, déposez les bulletins ; ils arrivent dans le coffre-fort de chacun.', '#/variables'],
      ['Suivez les obligations (Pilotage › Obligations et conformité) et les indicateurs (Indicateurs, Impact, Météo de l\'équipe).', '#/obligations'],
    ],
    cat: [
      ['Salariés et dossiers', [['#/salaries', 'Salariés', 'Fiches, invitations, imports, coordonnées pro, salaires.'], ['#/suivi', 'Suivi RH', 'Visites médicales, fins de période d\'essai, titres de séjour, alertes.'], ['#/mutuelle-rh', 'Mutuelle', 'Contrat, adhésions, dispenses à traiter.'], ['#/materiel', 'Matériel', 'Inventaire du matériel prêté, accusés de remise, restitution.']]],
      ['Équipe et temps', [['#/planning', 'Planning', 'Plannings par site, semaine type, import depuis Excel, demandes des salariés.'], ['#/temps-salaries', 'Temps des salariés', 'Badgeages, heures supplémentaires, compteurs, prévu / réalisé.'], ['#/equipe', 'Communauté', 'Annonces, événements, affichage obligatoire, actualités.'], ['#/organigramme', 'Organigramme', 'Import et modification de l\'organigramme.']]],
      ['Paie', [['#/variables', 'Absences et variables', 'Validation des absences, arrêts de travail, primes et variables du mois.'], ['#/paie', 'Bulletins de paie', 'Calcul, livre de paie, cotisations, DSN, écritures comptables.'], ['#/virements', 'Virements', 'Fichier de virement des salaires.'], ['#/frais', 'Notes de frais', 'Validation et remboursement.']]],
      ['Documents', [['#/coffre', 'Coffre-fort', 'Dépôt des bulletins et documents, classement, vérification, signatures.'], ['#/contrats', 'Contrats et avenants', 'Rédaction, signature en ligne, DPAE.'], ['#/documents-entreprise', "Documents de l'entreprise", 'DUERP, règlement intérieur, PV du CSE, DSN, URSSAF : rangés par dossier, avec un accès réglé dossier par dossier.'], ['#/modeles', 'Modèles de documents', 'Vos modèles à l\'en-tête de l\'entreprise.']]],
      ['Recruter et former', [['#/recrutement', 'Recrutement', 'Offres, candidatures, page carrières.'], ['#/formation', 'Plan de formation', 'Actions, participants, heures, financements.'], ['#/entretiens', 'Entretiens individuels', 'Entretiens annuels, professionnels, de suivi et de fin de période : planifiés, préparés, signés.'], ['#/simulateur', 'Simulateur d\'embauche', 'Coût d\'un recrutement, aides et allègements.']]],
      ['Pilotage', [['#/tableau', 'Tableau de bord', 'Ce qui demande votre attention aujourd\'hui.'], ['#/indicateurs', 'Indicateurs', 'Effectif, entrées et sorties, absentéisme, masse salariale, répartitions.'], ['#/impact', 'Impact', 'Indicateurs social, sociétal et environnemental, avec export.'], ['#/meteo', 'Météo de l\'équipe', 'Baromètre bien-être anonyme, personne à contacter.'], ['#/registre', 'Registre du personnel', 'Registre unique tenu automatiquement.'], ['#/obligations', 'Obligations et conformité', 'Seuils d\'effectif, échéances légales, contrôles.'], ['#/contacts', 'Contacts utiles', 'Organismes et interlocuteurs.']]],
      ['Confiance et sécurité', [['#/signature', 'Signature électronique', 'Signature intégrée à ZotRH, sans abonnement à un service extérieur, avec une preuve pour chaque document.'], ['#/protection', 'Protection des données', 'Les mesures qui protègent les données des salariés et de l\'entreprise.'], ['#/banque', 'Paiement des salaires via Bridge', 'Ce qu\'est Bridge, pourquoi nous l\'avons choisi, et ce qui est transmis.'], ['#/securite', 'Sécurité de mon compte', 'Appareils connectés, historique des connexions, mot de passe.']]],
      ['Paramètres', [['#/parametres', 'Paramètres', 'Société, sites, règles de temps, sécurité, logo.'], ['#/groupe', 'Groupe et gérant', 'Sociétés du groupe, invitation du gérant.'], ['#/rgpd', 'RGPD', 'Registre des traitements, demandes des salariés.']]],
    ],
  },
};
/**
 * Catalogue détaillé (plaquette) : pour chaque fonction, ce qu'on peut y faire et ce qu'on y gagne.
 * Clé : « rôle:route » pour une version propre à un espace, sinon « route ». Aucun prix ni promesse chiffrée.
 */
const CATALOGUE = {
  // ---------- Espace salarié ----------
  'salarie:#/badger': { d: ['Un bouton pour l\'arrivée, la pause et le départ, depuis le téléphone ou un ordinateur', 'Contrôle de la présence sur le site quand l\'entreprise l\'a choisi', 'Oubli de badgeage signalé, correction demandée en un message'], g: ['Fini les feuilles d\'heures à remplir de mémoire', 'Vos heures sont comptées exactement, à l\'heure de La Réunion', 'Une preuve claire de votre temps de travail'] },
  'salarie:#/temps': { d: ['Heures faites par jour, par semaine et par mois', 'Heures supplémentaires et majorations calculées selon les règles de l\'entreprise', 'Compteur de récupération (RCC) et demande de récupération'], g: ['Vous savez à tout moment où vous en êtes', 'Pas de surprise sur le bulletin', 'Les échanges avec les RH reposent sur les mêmes chiffres'] },
  'salarie:#/planning': { d: ['Vos horaires de la semaine et des semaines à venir', 'Proposition de votre semaine habituelle, validée par les RH', 'Planning de votre site ou de votre équipe selon les réglages'], g: ['Vous organisez votre vie personnelle à l\'avance', 'Moins d\'appels et de messages pour connaître ses horaires', 'Les changements vous parviennent tout de suite'] },
  'salarie:#/conges': { d: ['Demande de congé, de récupération ou d\'absence en quelques clics', 'Soldes de congés et suivi de chaque demande', 'Notification dès que la demande est validée ou refusée'], g: ['Plus de formulaire papier qui se perd', 'Une réponse traçable et rapide', 'Vos soldes toujours à jour'] },
  'salarie:#/frais': { d: ['Déclaration d\'une dépense avec la photo du justificatif', 'Scanner intégré sur téléphone, plusieurs pages en un PDF', 'Suivi : en attente, validée, remboursée sur le bulletin'], g: ['Le ticket est photographié avant d\'être perdu', 'Remboursement plus rapide', 'Aucun aller-retour de papiers'] },
  'salarie:#/coffre': { d: ['Bulletins de paie, contrats, attestations rangés par dossier', 'Consultation, téléchargement, accusé de lecture et signature en ligne', 'Signature électronique avec preuve téléchargeable'], g: ['Vos documents vous suivent, même après un départ', 'Plus besoin de demander un duplicata', 'Un accès sécurisé et réservé à vous seul'] },
  'salarie:#/mes-coordonnees': { d: ['Adresse, téléphone, contact d\'urgence', 'Choix du bulletin numérique ou papier', 'Coordonnées professionnelles visibles dans l\'annuaire'], g: ['Vos informations restent justes, sans passer par un formulaire', 'Vous décidez de ce qui est partagé', 'Les RH disposent du bon contact en cas d\'urgence'] },
  'salarie:#/mes-entretiens': { d: ['Préparation de votre entretien individuel (annuel, professionnel, de suivi) en amont', 'Lecture et signature du compte rendu', 'Historique de vos entretiens'], g: ['Vous arrivez préparé, avec vos idées notées', 'Vos souhaits d\'évolution sont écrits et conservés', 'Un échange plus utile pour vous et votre responsable'] },
  'salarie:#/mutuelle': { d: ['Garanties de la mutuelle d\'entreprise', 'Adhésion ou dispense en ligne, avec les justificatifs', 'Ayants droit et changement de situation'], g: ['Vous comprenez ce qui est couvert', 'Une démarche faite en une fois, sans papier', 'Votre attestation à portée de main'] },
  'salarie:#/bien-etre': { d: ['Une question par semaine : comment allez-vous ?', 'Réponse anonyme, résultats d\'équipe affichés à partir de 5 réponses', 'Personne de confiance et numéros d\'écoute et d\'urgence'], g: ['Vous pouvez dire comment vous allez sans être identifié', 'L\'entreprise repère un malaise collectif plus tôt', 'Les contacts d\'aide sont toujours à portée de main'] },
  'salarie:#/equipe': { d: ['Annonces et événements de l\'entreprise, avec inscription', 'Discussions d\'équipe et annuaire', 'Actualités et affichage obligatoire consultables à tout moment'], g: ['Toute l\'équipe reçoit la même information, au même moment', 'Les salariés sur le terrain ne sont plus oubliés', 'Les affichages obligatoires sont accessibles même hors des locaux'] },
  'salarie:#/organigramme': { d: ['Structure de l\'entreprise, services et responsables', 'Recherche d\'une personne', 'Coordonnées professionnelles quand elles sont partagées'], g: ['Vous savez à qui vous adresser', 'Les nouveaux arrivants trouvent leurs repères plus vite', 'Une vue toujours à jour'] },
  'salarie:#/apprendre': { d: ['Dictionnaire des mots de la paie et des RH', 'Mini-formations courtes', 'Explications en mots simples'], g: ['Vous comprenez votre bulletin ligne par ligne', 'Vous connaissez mieux vos droits', 'Moins de questions sans réponse'] },
  // ---------- Gérant ----------
  'gerant:#/groupe': { d: ['Chaque société du groupe et ses établissements (SIRET)', 'Effectif par établissement, entrées et fins de contrat à venir', 'Visites médicales à prévoir et administrateurs de chaque société'], g: ['Une vue d\'ensemble du groupe en un écran', 'Vous repérez ce qui demande une décision', 'Sans risque de modifier les données par erreur : lecture seule'] },
  'gerant:#/equipe': { d: ['Annonces, événements et actualités de l\'entreprise', 'Affichage obligatoire', 'Vie de l\'équipe au quotidien'], g: ['Vous suivez le climat de l\'entreprise', 'Vous voyez ce qui est communiqué aux salariés', 'Un seul endroit pour l\'information interne'] },
  'gerant:#/organigramme': { d: ['Structure de chaque société', 'Services et responsables', 'Recherche d\'une personne'], g: ['Une image claire de l\'organisation', 'Un support pour vos décisions', 'Toujours à jour, sans document à refaire'] },
  'gerant:#/apprendre': { d: ['Dictionnaire de la paie et des RH', 'Mini-formations', 'Explications en mots simples'], g: ['Vous comprenez les chiffres présentés', 'Un vocabulaire commun avec vos équipes', 'Des réponses rapides à vos questions'] },
  // ---------- Administrateur ----------
  '#/salaries': { d: ['Fiche complète de chaque salarié : contrat, poste, site, salaire, coordonnées', 'Import depuis la DSN ou un tableau Excel, détection des fiches en double', 'Invitation des salariés à leur espace en un clic'], g: ['Toutes les informations au même endroit, sans tableur', 'Une reprise de l\'existant rapide', 'Des données justes, mises à jour par les salariés eux-mêmes'] },
  '#/suivi': { d: ['Visites médicales, fins de période d\'essai, titres de séjour, formations obligatoires', 'Alertes avant chaque échéance', 'Filtres par site, par contrat, par statut'], g: ['Plus d\'échéance oubliée', 'Vous êtes prêt en cas de contrôle', 'Moins de stress au quotidien'] },
  '#/mutuelle-rh': { d: ['Contrat, formules et options de la mutuelle', 'Adhésions et dispenses signées en ligne par les salariés', 'Dossier complet prêt à transmettre à la mutuelle'], g: ['Les dispenses sont justifiées et conservées', 'Aucune pièce manquante au moment de l\'envoi', 'Un suivi clair de qui est couvert'] },
  '#/materiel': { d: ['Inventaire du matériel prêté : téléphone, ordinateur, clés, tenue', 'Accusé de remise signé par le salarié', 'Restitution suivie au départ'], g: ['Vous savez qui a quoi', 'Le matériel revient au départ du salarié', 'Une preuve en cas de désaccord'] },
  '#/planning': { d: ['Planning par site, semaine type ou semaine par semaine', 'Import depuis Excel et demandes des salariés à valider', 'Partage automatique avec chaque salarié'], g: ['Un planning fait une fois, réutilisé chaque semaine', 'Chacun connaît ses horaires sans relance', 'Les absences apparaissent directement'] },
  '#/temps-salaries': { d: ['Badgeages de toute l\'équipe, oublis signalés', 'Heures supplémentaires, majorations et compteurs de récupération', 'Comparaison prévu / réalisé'], g: ['Des heures justes pour la paie', 'Vous voyez tout de suite les écarts', 'Moins de discussions sur les heures faites'] },
  '#/equipe': { d: ['Annonces, événements avec inscription, discussions', 'Affichage obligatoire en ligne, complété automatiquement depuis vos documents', 'Actualités et annuaire'], g: ['Une communication interne simple et suivie', 'Les obligations d\'affichage sont tenues', 'Une équipe mieux informée, même sur le terrain'] },
  '#/organigramme': { d: ['Import d\'un organigramme existant', 'Modification simple : services, responsables, couleurs', 'Partage avec toute l\'équipe'], g: ['Un organigramme toujours à jour', 'Plus de document à refaire à chaque arrivée', 'Une organisation lisible par tous'] },
  '#/variables': { d: ['Validation des absences et arrêts de travail du mois', 'Primes, heures supplémentaires et éléments variables rassemblés', 'Export prêt pour la paie ou pour votre gestionnaire'], g: ['La préparation de la paie prend moins de temps', 'Aucune absence oubliée sur le bulletin', 'Une transmission propre à votre cabinet'] },
  '#/paie': { d: ['Calcul des bulletins avec les règles de La Réunion (LODEOM, jours fériés locaux)', 'Livre de paie, récapitulatif des cotisations, écritures comptables', 'DSN mensuelle et signalements de fin de contrat', 'Choix du modèle de bulletin (classique, moderne, sobre, compact), couleur et options, avec aperçu'], g: ['Des bulletins vérifiés avant d\'être distribués', 'Les déclarations préparées au même endroit', 'Moins de ressaisies, donc moins d\'erreurs'] },
  '#/virements': { d: ['Nets repris des bulletins validés, fichier SEPA ou paiement direct via votre banque', 'Contrôle avant chaque virement : RIB nouveaux ou modifiés à confirmer de vive voix, RIB partagés, écarts de net, compte de l\'entreprise modifié', 'Mot de passe redemandé, e-mail à tous les administrateurs à chaque virement préparé et à chaque changement de RIB'], g: ['Protection contre la fraude au changement de RIB, la plus courante en paie', 'Un seul virement groupé au lieu de dizaines, sans erreur de saisie', 'L\'argent ne passe jamais par ZotRH : votre banque exécute, après votre validation'] },
  '#/frais': { d: ['Notes de frais déposées par les salariés avec justificatif', 'Validation ou refus en un clic', 'Remboursement reporté sur le bulletin'], g: ['Les justificatifs sont conservés', 'Un suivi clair de ce qui est remboursé', 'Fini les tickets dans les tiroirs'] },
  '#/documents-entreprise': { d: ['Documents de l\'entreprise rangés par dossier : obligations légales, CSE, social et paie, contrôles, juridique', 'Accès réglé dossier par dossier : tous les salariés, responsables, ou administrateurs seuls', 'Date de validité des attestations, rappel des documents que la loi impose de laisser accessibles'], g: ['Chacun sait où trouver le règlement intérieur ou le DUERP', 'Les documents sensibles restent réservés aux bonnes personnes', 'Fichiers chiffrés, chaque ouverture tracée'] },
  '#/coffre': { d: ['Dépôt des bulletins du mois en une fois : répartis et renommés automatiquement', 'Import des dossiers existants, classement vérifié après chaque import', 'Signature et accusé de lecture, avec preuve', 'Option « Réservé RH » : un document rangé dans le dossier du salarié sans qu\'il le voie'], g: ['Fini l\'envoi et l\'impression de dizaines de documents', 'Chaque salarié retrouve ses documents seul', 'Des documents chiffrés et classés au bon endroit'] },
  '#/contrats': { d: ['Rédaction des contrats et avenants à partir de modèles', 'Signature en ligne par l\'employeur puis le salarié', 'Aide à la DPAE'], g: ['Un contrat prêt en quelques minutes', 'Signé sans se déplacer', 'Archivé automatiquement dans le coffre-fort'] },
  '#/modeles': { d: ['Modèles de documents à l\'en-tête de l\'entreprise', 'Galerie de modèles prêts : attestations, notes, courriers', 'Envoi à un ou plusieurs salariés, avec accusé de lecture'], g: ['Des documents homogènes et professionnels', 'Une note envoyée à toute l\'équipe en une fois', 'La preuve de remise conservée'] },
  '#/recrutement': { d: ['Offres d\'emploi et page carrières de l\'entreprise', 'Candidatures centralisées et suivies', 'Passage du candidat retenu à la fiche salarié'], g: ['Aucune candidature perdue dans une boîte mail', 'Un recrutement suivi étape par étape', 'Une embauche sans ressaisie'] },
  '#/formation': { d: ['Plan de formation : actions, participants, heures', 'Financements et présences', 'Historique par salarié'], g: ['Le plan est prêt pour l\'entretien professionnel', 'Vous suivez les obligations de formation', 'Les compétences de l\'équipe sont visibles'] },
  '#/entretiens': { d: ['Tous les entretiens individuels : annuel d\'évaluation, professionnel (obligatoire au moins tous les 2 ans), état des lieux à 6 ans', 'Vos propres rythmes : entretiens de suivi à 1, 2, 3 mois après l\'embauche, suivi des apprentis, entretien tous les 6 mois…', 'Échéancier de chaque salarié, rappels avant la date, préparation par le salarié, aide à la rédaction, compte rendu signé en ligne', 'Vos propres trames d\'entretien (Word, PDF…) rangées au même endroit, partagées avec les salariés si vous le souhaitez'], g: ['Aucun entretien obligatoire oublié : vous êtes protégé en cas de contrôle ou de litige', 'Un vrai temps d\'échange avec chaque salarié, préparé des deux côtés', 'Un historique complet, utile pour la formation et les évolutions'] },
  '#/simulateur': { d: ['Coût d\'une embauche selon le contrat et le salaire', 'Aides et allègements applicables', 'Comparaison de plusieurs hypothèses'], g: ['Vous décidez en connaissant le coût réel', 'Vous n\'oubliez pas une aide', 'Une discussion plus sereine avec le futur salarié'] },
  '#/tableau': { d: ['Ce qui demande votre attention aujourd\'hui', 'Demandes à valider, documents à signer, échéances proches', 'Accès direct à chaque action'], g: ['Vous commencez la journée avec une liste claire', 'Rien ne reste en attente sans le savoir', 'Moins de temps passé à chercher'] },
  '#/indicateurs': { d: ['Effectif, entrées et sorties, absentéisme', 'Masse salariale et répartitions (contrats, âges, sites)', 'Détail nominatif sur chaque chiffre'], g: ['Une vision objective de l\'entreprise', 'Des chiffres prêts pour vos réunions', 'Les tendances visibles avant qu\'elles deviennent des problèmes'] },
  '#/impact': { d: ['Indicateurs social et humain, sociétal et territorial, environnemental', 'Méthode de calcul affichée pour chaque chiffre', 'Export pour vos dossiers et partenaires'], g: ['Vous valorisez ce que l\'entreprise fait déjà', 'Des chiffres sourcés, prêts pour un appel à projets', 'Une démarche RSE sans saisie supplémentaire'] },
  '#/meteo': { d: ['Baromètre bien-être anonyme de l\'équipe, semaine par semaine', 'Résultats affichés seulement à partir de 5 réponses', 'Personne de confiance à désigner'], g: ['Vous sentez le climat de l\'équipe', 'L\'anonymat encourage des réponses sincères', 'Vous agissez avant qu\'une situation se dégrade'] },
  '#/registre': { d: ['Registre unique du personnel tenu automatiquement', 'Mentions obligatoires reprises des fiches', 'Export à présenter en cas de contrôle'], g: ['Une obligation légale tenue sans effort', 'Toujours à jour, à chaque entrée et sortie', 'Prêt en quelques secondes'] },
  '#/obligations': { d: ['Seuils d\'effectif et obligations qui en découlent', 'Calendrier des échéances légales et sociales', 'Contrôles : allègements, contributions, entrées et sorties'], g: ['Vous savez ce qui s\'applique à votre entreprise', 'Les échéances arrivent avec un rappel', 'Moins de risque de pénalité'] },
  '#/contacts': { d: ['Organismes et interlocuteurs utiles', 'Coordonnées de vos partenaires (cabinet, mutuelle, médecine du travail)', 'Liens vers les sites officiels'], g: ['Le bon contact trouvé en un instant', 'Une information partagée entre administrateurs', 'Moins de recherches'] },
  '#/parametres': { d: ['Société, convention collective, sites avec adresse', 'Règles de temps de travail, heures supplémentaires, récupération', 'Logo ajouté en glissant, collant ou choisissant l\'image, avec retrait du fond et rognage automatique', 'Double authentification, notifications'], g: ['ZotRH s\'adapte à votre fonctionnement', 'Les calculs suivent vos règles', 'Un accès protégé à vos données'] },
  '#/groupe': { d: ['Sociétés du groupe et leurs établissements', 'Invitation du gérant en lecture seule, ou gérant qui gère aussi (administrateur)', 'Administrateurs par société'], g: ['Plusieurs sociétés gérées depuis un seul compte', 'Le gérant suit sans risque de modifier, ou gère tout lui-même s\'il le souhaite', 'Une organisation claire des accès'] },
  '#/rgpd': { d: ['Registre des traitements pré-rempli', 'Note d\'information envoyée aux salariés en un clic, avec accusé de lecture', 'Demandes des salariés et registre des violations'], g: ['Votre conformité RGPD guidée pas à pas', 'Les preuves sont conservées', 'Vous répondez dans les délais'] },
  '#/banque': { d: ['Bridge est un prestataire français d\'« open banking », agréé par l\'ACPR (Banque de France) comme établissement de paiement, dans le cadre de la directive européenne sur les services de paiement (DSP2)', 'ZotRH lui transmet uniquement l\'ordre : noms des salariés, IBAN, montants, référence du mois', 'Vous validez le paiement dans votre propre banque, avec votre code ou votre empreinte : ni ZotRH ni Bridge ne voient vos identifiants bancaires', 'Le statut du paiement est relu chez Bridge, jamais supposé'], g: ['Pourquoi Bridge : un acteur régulé, compatible avec de nombreuses banques, qui sait faire les paiements groupés', 'Tous les salaires payés en un clic, directement du compte de l\'entreprise vers ceux des salariés', 'Facultatif : le fichier SEPA reste toujours disponible'] },
  '#/signature': { d: ['Le document doit être ouvert avant de pouvoir être signé', 'Le signataire coche son accord, écrit « Lu et approuvé » ; la date est ajoutée automatiquement', 'Il confirme avec son mot de passe : personne ne peut signer à sa place', 'Une preuve est conservée : empreinte numérique du document (SHA-256), date et heure, appareil, adresse IP', 'Signature électronique simple au sens du règlement européen eIDAS'], g: ['Valable pour la plupart des documents RH : contrats, avenants, règlement intérieur, notes, comptes rendus', 'Si le document est modifié après la signature, l\'empreinte ne correspond plus : la modification se voit', 'Aucun abonnement Yousign ou DocuSign à prendre', 'Pour un acte qui exigerait une signature qualifiée, un prestataire certifié peut être ajouté'] },
  '#/protection': { d: ['Documents et informations sensibles chiffrés, hébergement en France', 'Double authentification pour les administrateurs, mots de passe trop simples refusés', 'Déconnexion automatique après 30 minutes d\'inactivité pour les comptes RH', 'E-mail d\'alerte à chaque connexion depuis un nouvel appareil', 'Nombre d\'essais de connexion limité, journal des actions, sauvegardes chiffrées'], g: ['Chaque salarié ne voit que ce qui le concerne', 'Un accès suspect est repéré et peut être coupé à distance', 'Vous respectez vos obligations RGPD de sécurité', 'Aucun système n\'est infaillible : ces protections se cumulent pour réduire fortement le risque'] },
  '#/securite': { d: ['Liste des appareils connectés, avec la possibilité de les déconnecter', 'Historique des dernières connexions et des essais refusés', 'Changement du mot de passe, mot de passe oublié par e-mail'], g: ['Vous voyez tout de suite une connexion qui n\'est pas la vôtre', 'Un téléphone perdu se déconnecte à distance', 'Votre compte reste sous votre contrôle'] },
};
/** Présentation de ZotRH en tête du catalogue : le but et le pourquoi. */
const ZOTRH_STORY = {
  title: 'Pourquoi ZotRH ?',
  lead: '« Zot », c\'est « vous » en créole réunionnais. ZotRH, c\'est votre RH : un outil fait ici, pour les structures d\'ici.',
  parts: [
    ['D\'où vient ZotRH', 'ZotRH est né à La Réunion, sur le terrain. Dans beaucoup de structures, la RH et la paie reposent sur une ou deux personnes qui jonglent entre tableaux Excel, dossiers papier, e-mails, messageries, plusieurs abonnements et des logiciels pensés pour la métropole, où les règles de l\'île (LODEOM, 20 décembre férié, heure de La Réunion, alertes cycloniques) sont rarement prévues.'],
    ['Pour qui', 'Pour les structures qui veulent réduire leurs coûts (un seul outil au lieu de plusieurs abonnements, moins d\'impression et d\'envois), faciliter le suivi de leurs salariés (échéances, documents, heures, entretiens au même endroit) et en finir avec la dispersion : un seul canal pour informer, faire signer, échanger et travailler, au lieu des e-mails, messageries et papiers éparpillés. Débutant en RH ou non.'],
    ['Notre but', 'Rendre la gestion du personnel simple, sûre et complète pour quelqu\'un qui débute : un seul outil pour les salariés, le temps de travail, les absences, les documents, la paie et les obligations légales, avec des explications en mots simples à chaque étape.'],
    ['Pourquoi c\'est important', 'Une erreur de paie, une échéance oubliée ou un document perdu coûtent cher, en argent comme en confiance. Un salarié bien informé, qui retrouve seul ses documents et ses heures, est un salarié plus serein. Une structure qui respecte ses obligations est une structure protégée.'],
    ['Nos engagements', 'Des règles réunionnaises intégrées et tenues à jour. Des données protégées et hébergées en France. Des écrans pensés pour les débutants, sur ordinateur comme sur téléphone. Un outil qui évolue avec les retours de ceux qui l\'utilisent.'],
  ],
};
const catOf = (role, h) => CATALOGUE[`${role}:${h}`] || CATALOGUE[h] || null;
function viewGuide(v) {
  const viewerOnly = ME.user.role === 'employee' && !ME.employee;
  const mine = viewerOnly ? 'gerant' : (NAV_ROLE || ME.user.role) === 'employee' ? 'salarie' : 'admin';
  // Un salarié voit son guide ; administrateur et responsable voient les trois (pour accompagner leurs équipes)
  const tabs = ME.user.role === 'employee' ? [mine] : ['admin', 'salarie', 'gerant'];
  const pref = (() => { try { return JSON.parse(sessionStorage.getItem('zotrh-guide2') || '{}'); } catch { return {}; } })();
  let cur = tabs.includes(pref.role) ? pref.role : mine, book = ['mode', 'catalogue'].includes(pref.book) ? pref.book : 'mode', list = Boolean(pref.list);
  const save = () => { try { sessionStorage.setItem('zotrh-guide2', JSON.stringify({ role: cur, book, list })); } catch { /* */ } };
  const reachable = (h) => NAV_ENTRIES.some(([x]) => x === h) || h === '#/accueil';
  const draw = () => {
    const g = GUIDE[cur];
    v.innerHTML = `<h1>Guide d'utilisation</h1>
      <div class="guide-bar no-print">
        ${tabs.length > 1 ? `<div class="tabs">${tabs.map((t) => `<button type="button" class="${t === cur ? '' : 'ghost'}" data-gt="${t}">${GUIDE[t].label}</button>`).join('')}</div>` : ''}
        <div class="seg" role="group" aria-label="Livre"><button type="button" class="${book === 'mode' ? 'on' : ''}" data-gb="mode">Mode d'emploi</button><button type="button" class="${book === 'catalogue' ? 'on' : ''}" data-gb="catalogue">Catalogue</button></div>
        <button type="button" class="ghost small" id="glist">${list ? 'Feuilleter le livre' : 'Version liste (imprimable)'}</button>
      </div>
      <div id="gbody"></div>`;
    const body = $('#gbody');
    if (list) {
      body.innerHTML = book === 'mode'
        ? `<div class="card"><h2>${g.label} : mode d'emploi</h2><p>${g.intro}</p><ol class="guide-steps">${g.steps.map(([x]) => `<li>${x}</li>`).join('')}</ol></div>`
        : `<div class="card guide-intro guide-story"><h2>${ZOTRH_STORY.title}</h2><p class="lead">${ZOTRH_STORY.lead}</p>${ZOTRH_STORY.parts.map(([t, x]) => `<h3>${t}</h3><p>${x}</p>`).join('')}</div><div class="card guide-intro"><h2>${g.label} : catalogue des fonctions</h2><p>${g.intro}</p></div><div class="guide-cat">${g.cat.map(([title, items]) => `<div class="card"><h3>${title}</h3>${items.map(([h, l, d]) => { const c = catOf(cur, h); return `<div class="guide-it"><div><strong>${l}</strong><div class="small muted">${d}</div>
          ${c ? `<div class="guide-det"><div><em>Ce que vous pouvez faire</em><ul>${c.d.map((x) => `<li>${x}</li>`).join('')}</ul></div><div><em>Vos avantages</em><ul class="gains">${c.g.map((x) => `<li>${x}</li>`).join('')}</ul></div></div>` : ''}</div>${reachable(h) ? `<a class="small no-print" href="${h}">Ouvrir ›</a>` : ''}</div>`; }).join('')}</div>`).join('')}</div>`;
      body.insertAdjacentHTML('beforeend', '<div class="row no-print" style="margin-top:12px"><button type="button" class="ghost" id="gprint">Imprimer ou enregistrer en PDF</button></div>');
      $('#gprint').addEventListener('click', () => window.print());
    } else flipBook(body, guidePages(cur, book, reachable));
    v.querySelectorAll('[data-gt]').forEach((b) => b.addEventListener('click', () => { cur = b.dataset.gt; save(); draw(); }));
    v.querySelectorAll('[data-gb]').forEach((b) => b.addEventListener('click', () => { book = b.dataset.gb; save(); draw(); }));
    $('#glist').addEventListener('click', () => { list = !list; save(); draw(); });
  };
  draw();
}
/** Pages du livre : couverture, sommaire, une page par étape (mode d'emploi) ou par fonction (catalogue), dos. */
function guidePages(role, book, reachable) {
  const g = GUIDE[role];
  const img = (h, alt) => `<div class="fb-shot"><img src="/guide/${role}-${h.slice(2)}.jpg" alt="${esc(alt)}" loading="lazy" onerror="this.parentElement.remove()"></div>`;
  const open = (h) => (reachable(h) && h !== '#/accueil' ? `<a class="fb-open" href="${h}">Ouvrir cet écran ›</a>` : '');
  const pages = [];
  pages.push(`<div class="fb-cover"><img src="/logo.svg" alt="" width="64" height="64"><div class="fb-brand">Zot<b>RH</b></div>
    <div class="fb-title">${book === 'mode' ? "Mode d'emploi" : 'Catalogue des fonctions'}</div><div class="fb-sub">${g.label}</div><div class="fb-co">${esc(ME.company.name)}</div></div>`);
  if (book === 'mode') {
    pages.push(`<div class="fb-in"><div class="fb-kicker">Pour bien commencer</div><h2>${g.label}</h2><p>${g.intro}</p>
      <ol class="fb-toc">${g.steps.map(([x], i) => `<li><span>${esc(x.split(/[:.]/)[0])}</span><em>p. ${i + 3}</em></li>`).join('')}</ol></div>`);
    g.steps.forEach(([x, h], i) => pages.push(`<div class="fb-in"><div class="fb-kicker">Étape ${i + 1} sur ${g.steps.length}</div>${img(h, `Écran : étape ${i + 1}`)}<p class="fb-text">${x}</p>${open(h)}</div>`));
  } else {
    pages.push(`<div class="fb-in fb-story"><div class="fb-kicker">Notre histoire</div><h2>${ZOTRH_STORY.title}</h2><p class="fb-text"><em>${ZOTRH_STORY.lead}</em></p>${ZOTRH_STORY.parts.slice(0, 1).map(([t, x]) => `<h3>${t}</h3><p>${x}</p>`).join('')}</div>`);
    pages.push(`<div class="fb-in fb-story"><div class="fb-kicker">Notre histoire</div>${ZOTRH_STORY.parts.slice(1, 3).map(([t, x]) => `<h3>${t}</h3><p>${x}</p>`).join('')}</div>`);
    pages.push(`<div class="fb-in fb-story"><div class="fb-kicker">Notre histoire</div>${ZOTRH_STORY.parts.slice(3).map(([t, x]) => `<h3>${t}</h3><p>${x}</p>`).join('')}<p class="fb-text" style="margin-top:18px"><em>Les pages suivantes présentent chaque fonction : ce que vous pouvez y faire, et ce que vous y gagnez.</em></p></div>`);
    // Catalogue compact : plusieurs fonctions par page, sans capture d'écran (les captures restent dans le mode d'emploi)
    const weight = (h) => { const c = catOf(role, h); return c ? 2.2 + [...c.d, ...c.g].reduce((t, x) => t + Math.ceil(x.length / 50), 0) : 3; };
    const chapters = g.cat.map(([title, items]) => {
      const pg = []; let cur = [], w = 2.5; // titre du chapitre sur la première page
      for (const it of items) { const k = weight(it[0]); if (cur.length && w + k > 22) { pg.push(cur); cur = []; w = 1; } cur.push(it); w += k; }
      if (cur.length) pg.push(cur);
      return [title, pg];
    });
    let n = 6; const toc = [];
    for (const [title, pg] of chapters) { toc.push([title, n]); n += pg.length; }
    pages.push(`<div class="fb-in"><div class="fb-kicker">Sommaire</div><h2>Ce que vous pouvez faire</h2><ol class="fb-toc">${toc.map(([t, p]) => `<li><span>${esc(t)}</span><em>p. ${p}</em></li>`).join('')}</ol></div>`);
    for (const [title, pg] of chapters) {
      pg.forEach((items, i) => pages.push(`<div class="fb-in fb-cat"><div class="fb-kicker">${i ? `${title} (suite)` : 'Chapitre'}</div>${i ? '' : `<h2>${title}</h2>`}
        ${items.map(([h, l, d]) => { const c = catOf(role, h); return `<section class="fb-fn"><h3>${l}${reachable(h) && h !== '#/accueil' ? ` <a class="fb-open" href="${h}">Ouvrir ›</a>` : ''}</h3>${c ? '' : `<p>${d}</p>`}
          ${c ? `<div class="fb-cols"><div><em>Ce que vous pouvez faire</em><ul>${c.d.map((x) => `<li>${x}</li>`).join('')}</ul></div><div><em>Vos avantages</em><ul class="gains">${c.g.map((x) => `<li>${x}</li>`).join('')}</ul></div></div>` : ''}</section>`; }).join('')}</div>`));
    }
  }
  // Le dos doit tomber sur une page de gauche : le livre se referme (dos seul), comme il s'ouvre (couverture seule)
  if (pages.length % 2 === 0) pages.push('<div class="fb-in"></div>');
  pages.push(`<div class="fb-cover fb-back"><div class="fb-title" style="font-size:1.4rem">Besoin d'aide ?</div>
    <p>Sur chaque écran, le bloc « Mode d'emploi » et le bouton <strong>?</strong> en haut à droite donnent les détails.</p><p>Les mots de la paie et des RH sont expliqués dans <strong>Apprendre</strong>.</p></div>`);
  return pages.map((html, i) => `${html}${i ? `<div class="fb-num">${i + 1}</div>` : ''}`);
}
/** Livre à feuilleter : double page sur ordinateur, page simple sur téléphone ; clic, flèches du clavier ou glisser du doigt. */
function flipBook(host, pages) {
  host.innerHTML = `<div class="fb-wrap"><button type="button" class="fb-nav prev" aria-label="Page précédente">‹</button>
    <div class="fb-book" tabindex="0" aria-live="polite"></div><button type="button" class="fb-nav next" aria-label="Page suivante">›</button></div>
    <div class="fb-foot"><span id="fbpos"></span></div>`;
  const bookEl = host.querySelector('.fb-book');
  const single = () => matchMedia('(max-width: 820px)').matches;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let i = 0, busy = false;
  const page = (k, cls) => `<div class="fb-page ${cls}">${k >= 0 && k < pages.length ? pages[k] : ''}</div>`;
  const render = () => {
    if (single()) { bookEl.className = 'fb-book one'; bookEl.innerHTML = page(i, 'fb-r'); }
    else { if (i % 2) i -= 1; bookEl.className = 'fb-book two'; bookEl.innerHTML = page(i - 1, 'fb-l') + page(i, 'fb-r'); }
    const last = single() ? pages.length - 1 : pages.length - (pages.length % 2 ? 1 : 0);
    host.querySelector('.prev').disabled = i <= 0; host.querySelector('.next').disabled = i >= last;
    $('#fbpos').innerHTML = (single() ? `Page ${i + 1} sur ${pages.length}` : i >= pages.length ? 'Dos du livre' : `${i ? `Pages ${i}–${Math.min(i + 1, pages.length)}` : 'Couverture'} sur ${pages.length}`)
      + (i >= last && i > 0 ? ' · <button type="button" class="ghost" id="fbclose">Refermer le livre</button>' : '');
    $('#fbclose')?.addEventListener('click', () => { i = 0; render(); });
  };
  // Une page qui tourne : feuille recto (page quittée) / verso (page suivante), pivotant sur la reliure
  const turn = (dir) => {
    if (busy) return;
    const step = single() ? 1 : 2, to = i + dir * step;
    const max = single() ? pages.length - 1 : pages.length;
    if (to < 0 || to > max) return;
    if (still) { i = to; return render(); }
    busy = true;
    const leaf = document.createElement('div');
    if (single()) {
      if (dir > 0) { bookEl.innerHTML = page(to, 'fb-r'); leaf.className = 'fb-leaf r'; leaf.innerHTML = `<div class="fb-face front">${pages[i] || ''}</div><div class="fb-face back"></div>`; }
      else { leaf.className = 'fb-leaf r turned'; leaf.innerHTML = `<div class="fb-face front">${pages[to] || ''}</div><div class="fb-face back"></div>`; }
    } else if (dir > 0) {
      bookEl.innerHTML = page(i - 1, 'fb-l') + page(to, 'fb-r');
      leaf.className = 'fb-leaf r'; leaf.innerHTML = `<div class="fb-face front">${pages[i] || ''}</div><div class="fb-face back">${pages[to - 1] || ''}</div>`;
    } else {
      bookEl.innerHTML = page(to - 1, 'fb-l') + page(i, 'fb-r');
      leaf.className = 'fb-leaf l'; leaf.innerHTML = `<div class="fb-face front">${pages[i - 1] || ''}</div><div class="fb-face back">${pages[to] || ''}</div>`;
    }
    bookEl.appendChild(leaf);
    requestAnimationFrame(() => requestAnimationFrame(() => leaf.classList.toggle('turned')));
    const done = () => { i = to; busy = false; render(); };
    leaf.addEventListener('transitionend', done, { once: true });
    setTimeout(() => { if (busy) done(); }, 900);
  };
  host.querySelector('.prev').addEventListener('click', () => turn(-1));
  host.querySelector('.next').addEventListener('click', () => turn(1));
  bookEl.addEventListener('click', (ev) => {
    if (ev.target.closest('a,button')) return;
    const r = bookEl.getBoundingClientRect(); turn(ev.clientX - r.left < r.width / 2 ? -1 : 1);
  });
  bookEl.addEventListener('keydown', (ev) => { if (ev.key === 'ArrowRight') turn(1); if (ev.key === 'ArrowLeft') turn(-1); });
  let x0 = null;
  bookEl.addEventListener('touchstart', (ev) => { x0 = ev.touches[0].clientX; }, { passive: true });
  bookEl.addEventListener('touchend', (ev) => { if (x0 == null) return; const dx = ev.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 40) turn(dx < 0 ? 1 : -1); });
  addEventListener('resize', () => { if (host.isConnected && !busy) render(); });
  render();
  bookEl.focus({ preventScroll: true });
}
/** Mentions légales du site (éditrice de ZotRH) : seuls les champs remplis sont publiés. */
async function viewMentionsSite(v) {
  const L = await api('GET', '/api/editeur/mentions');
  const f = (k, label, ph, hint = '') => `<label>${label}<input name="${k}" value="${esc(L[k] || '')}" placeholder="${esc(ph)}" data-allow-empty="1" maxlength="300">${hint ? `<small class="muted">${hint}</small>` : ''}</label>`;
  v.innerHTML = `<h1>Mentions légales du site</h1>
    ${modeEmploi('mentions-site', ['Tout site professionnel doit afficher des mentions légales : qui édite le site, comment le contacter, qui l\'héberge. Elles sont publiées sur <a href="/mentions-legales" target="_blank" rel="noopener">la page Mentions légales</a>, en lien en bas de la page d\'accueil.',
      '<strong>Seuls les champs que vous remplissez sont publiés.</strong> Rien n\'est repris de vos informations de facturation.',
      'Pour ne pas publier votre adresse personnelle, indiquez l\'adresse d\'une <strong>domiciliation d\'entreprise</strong> (quelques euros par mois) et une adresse e-mail professionnelle. Le téléphone peut être une ligne professionnelle.'])}
    <form id="mlf" class="card grid">
      ${f('brand', 'Nom commercial', 'ZotRH')}${f('publisher', 'Éditeur (raison sociale, ou nom de l\'entrepreneur)', 'ex. ZotRH, ou Prénom NOM EI', 'Obligatoire. Pour une entreprise individuelle, le nom de l\'entrepreneur est exigé.')}
      ${f('status', 'Statut', 'ex. Entreprise individuelle (micro-entreprise)')}${f('siren', 'SIREN ou SIRET', '123 456 789')}
      ${f('registry', 'Immatriculation', 'ex. Registre national des entreprises')}${f('tva', 'N° de TVA (si vous en avez un)', '')}
      ${f('address', 'Adresse publiée', 'adresse de domiciliation de préférence', 'Évitez votre adresse personnelle : une adresse de domiciliation convient.')}
      ${f('email', 'E-mail de contact', 'contact@zotrh.com')}${f('phone', 'Téléphone (professionnel)', '', 'Facultatif ici ; une ligne professionnelle plutôt que votre numéro personnel.')}
      ${f('director', 'Directrice de la publication', 'en général l\'éditrice')}${f('dpo', 'Contact pour les données personnelles', 'ex. rgpd@zotrh.com')}
      ${f('host_name', 'Hébergeur', 'OVH SAS')}${f('host_address', 'Adresse de l\'hébergeur', '')}${f('host_phone', 'Téléphone de l\'hébergeur', '')}
      <div class="row"><button type="submit">Enregistrer et publier</button><a class="btnlike ghost" href="/mentions-legales" target="_blank" rel="noopener">Voir la page publiée</a></div></form>`;
  onSubmit($('#mlf'), async (d) => { await api('PUT', '/api/editeur/mentions', d); toast('Mentions légales publiées'); });
}

async function viewMutuelleRh(v) {
  const a = await api('GET', '/api/mutuelle/admin');
  const s = a.settings, f = s.formulas || [], o = s.options || [], pc = s.pieces || [];
  setBadge('nb-mut', a.to_transmit.length);
  const rows = (n, arr, name, ph) => [...Array(n).keys()].map((k) => `<div class="grid"><label>${name} ${k + 1}<input data-${name === 'Couverture' ? 'fl' : 'ol'}="${k}" value="${esc(arr[k]?.label || '')}" maxlength="80" placeholder="${ph[k] || ''}"></label><label>Coût ou précision<input data-${name === 'Couverture' ? 'fc' : 'oc'}="${k}" value="${esc(arr[k]?.cost || '')}" maxlength="80"></label></div>`).join('');
  v.innerHTML = `<h1>Mutuelle</h1>
    <div class="card"><h2>À transmettre à la mutuelle (${a.to_transmit.length})</h2>
      ${a.to_transmit.map((r) => `<div class="absent"><span><strong>${pn(r)}</strong> — ${r.kind === 'affiliation' ? `affiliation au ${fr(r.effective_date)}${r.formula ? `, ${esc(r.formula)}` : ''}${r.option ? `, option ${esc(r.option)}` : ''}` : `dispense : ${esc(r.case_label)}`}
          <small class="muted">signée le ${fr(r.submitted_at)}${r.beneficiaries.length ? ` · ayants droit : ${r.beneficiaries.map((b) => `${pn(b)}`).join(', ')}` : ''}${r.organisme_autre ? ` · couvert par ${esc(r.organisme_autre)}` : ''}${r.kind === 'affiliation' ? ` · ${r.pieces_count} pièce(s) jointe(s)` : ''}${r.comment ? ` · « ${esc(r.comment)} »` : ''}</small>
          ${r.missing.length ? `<small class="warn-t" style="display:block;white-space:normal">${ICO.alert} Pièces manquantes : ${esc(r.missing.join(', '))}</small>` : ''}</span>
        <span class="row"><button class="ghost small" data-mdoss="${r.id}">Dossier complet (PDF)</button><button class="small" data-mtx="${r.id}">Marquer transmis</button></span></div>`).join('') || '<p class="muted">Rien à transmettre.</p>'}
      ${a.to_transmit.length && s.transmission_email ? `<p class="small">Envoyez chaque dossier complet à <a href="mailto:${esc(s.transmission_email)}">${esc(s.transmission_email)}</a> (ou sur l'espace entreprise de la mutuelle), puis cliquez sur « Marquer transmis ».</p>` : ''}</div>
    <div class="card"><h2>Situation des salariés</h2><div class="table-wrap"><table id="msit"><thead><tr><th>Salarié</th><th>Contrat</th><th>Statut</th><th>Détail</th></tr></thead><tbody>
      ${a.rows.map((e) => `<tr data-emp="${e.id}" data-type="${esc(e.contract_type || '')}" data-status="${esc(e.mutuelle || '')}" data-name="${esc(`${e.last_name} ${e.first_name}`)}"><td>${pn(e)}${e.alerts.map((x) => `<small class="warn-t" style="display:block;white-space:normal">${ICO.alert} ${esc(x)}</small>`).join('')}</td><td>${CONTRACTS[e.contract_type]}${e.end_date ? `<small class="muted" style="display:block">fin ${fr(e.end_date)}</small>` : ''}</td><td>${MUT_STATUS[e.mutuelle]}</td>
        <td><small>${e.request ? `${e.request.kind === 'dispense' ? esc(e.request.case_label) : 'Demande d\'affiliation'} · ${MUT_REQ[e.request.status]}${e.request.valid_until ? ` · jusqu'au ${fr(e.request.valid_until)}` : ''}` : '—'}</small></td></tr>`).join('')}</tbody></table></div></div>
    <div class="card"><details><summary><strong>Historique des demandes</strong> <small class="muted">${a.history.length} adhésion(s) et dispense(s) signée(s)</small></summary>
      <div class="table-wrap"><table id="mhis"><thead><tr><th>Salarié</th><th>Demande</th><th>Signée le</th><th>Effet</th><th>Statut</th><th></th></tr></thead><tbody>
      ${a.history.map((r) => `<tr data-emp="${r.employee_id}" data-type="${r.kind}" data-status="${r.status}" data-from="${(r.submitted_at || '').slice(0, 10)}" data-name="${esc(`${r.last_name} ${r.first_name}`)}">
        <td>${pn(r)}${r.active ? '' : ' <span class="pill">sorti</span>'}</td>
        <td>${r.kind === 'affiliation' ? `Adhésion${r.formula ? ` (${esc(r.formula)})` : ''}` : `Dispense<small class="muted" style="display:block;white-space:normal">${esc(r.case_label || '')}</small>`}</td>
        <td>${fr((r.submitted_at || '').slice(0, 10))}</td><td>${fr(r.effective_date)}${r.proof_valid_until ? `<small class="muted" style="display:block">jusqu'au ${fr(r.proof_valid_until)}</small>` : ''}</td>
        <td>${MUT_REQ[r.status] || esc(r.status)}${r.transmitted_at ? `<small class="muted" style="display:block">transmise le ${fr(r.transmitted_at.slice(0, 10))}</small>` : ''}</td>
        <td>${r.document_id ? `<button type="button" class="ghost small" data-mhdoc="${r.document_id}">PDF signé</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Aucune demande signée.</td></tr>'}</tbody></table></div></details></div>
    ${mutuelleDocsCard(a.documents, true, `
      <form id="mdocf" class="grid" style="margin-top:12px"><label>Type<select name="type">${Object.entries(a.doc_types).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
        <label>Titre<input name="title" maxlength="150" placeholder="ex. Tableau des garanties 2026"></label><label>Fichier PDF<input type="file" name="file" accept="application/pdf" required></label>
        <label class="row small"><input type="checkbox" name="visible" checked style="width:auto"> Visible des salariés</label>
        <label class="row small"><input type="checkbox" name="ack" style="width:auto"> Demander un accusé de réception</label><div><button type="submit">Déposer</button></div></form>
      <p class="small muted">Ex. : notice d'information et tableau des garanties (visibles), lettre d'information (accusé de réception demandé à chaque salarié), DUE, contrat collectif et devoir de conseil (réservés au service RH ou visibles selon votre choix).</p>`)}
    <div class="card"><h2>Fiche de la mutuelle</h2>
      <form id="msf"><div class="grid"><label>Organisme<input name="organisme" value="${esc(s.organisme || '')}" maxlength="120"></label><label>N° de contrat<input name="contrat" value="${esc(s.contrat || '')}" maxlength="60"></label>
        <label>Mise en place le<input type="date" name="regime_start" value="${esc(s.regime_start || '')}"></label>
        <label>Mise en place par<select name="regime_acte"><option value="due" ${s.regime_acte === 'due' ? 'selected' : ''}>Décision unilatérale de l'employeur (DUE)</option><option value="accord" ${s.regime_acte === 'accord' ? 'selected' : ''}>Accord collectif ou référendum</option></select></label>
        <label>Téléphone<input name="contact_phone" value="${esc(s.contact_phone || '')}" maxlength="40"></label><label>E-mail (salariés)<input name="contact_email" value="${esc(s.contact_email || '')}" maxlength="120"></label>
        <label>Espace adhérent (https://…)<input name="site_url" value="${esc(s.site_url || '')}" maxlength="300"></label><label>E-mail de transmission des dossiers<input name="transmission_email" value="${esc(s.transmission_email || '')}" maxlength="120"></label></div>
        <label>Garanties (résumé affiché aux salariés)<textarea name="garanties" rows="5" maxlength="4000">${esc(s.garanties || '')}</textarea></label>
        <h3>Couvertures</h3>${rows(4, f, 'Couverture', ['Salarié seul', 'Duo : salarié + conjoint', 'Duo : salarié + un enfant', 'Famille'])}
        <h3>Options facultatives <small class="muted">(un seul choix, à la charge du salarié)</small></h3>${rows(3, o, 'Option', [])}
        <label>Règles de changement de niveau<textarea name="regles" rows="2" maxlength="1500" placeholder="ex. Engagement de 12 mois ; changement au 1er janvier, demande avant le 31 octobre.">${esc(s.regles || '')}</textarea></label>
        <h3>Informations demandées par la mutuelle</h3><div class="row">${Object.entries(a.champs_labels).map(([k, l]) => `<label class="row small"><input type="checkbox" data-champ="${k}" ${s.champs.includes(k) ? 'checked' : ''} style="width:auto"> ${esc(l)}</label>`).join('')}</div>
        <h3>Pièces à joindre à l'adhésion</h3>${[...Array(7).keys()].map((k) => `<div class="grid"><label>Pièce ${k + 1}<input data-pl="${k}" value="${esc(pc[k]?.label || '')}" maxlength="120" placeholder="${["Pièce d'identité", 'Attestation de sécurité sociale (moins de 3 mois)', 'Relevé d\'identité bancaire', 'Livret de famille', 'Certificat de scolarité (18-26 ans)', 'Mandat SEPA', 'Justificatif du lien avec le conjoint'][k]}"></label>
          <label>Demandée<select data-pw="${k}">${Object.entries(a.piece_when).map(([w, l]) => `<option value="${w}" ${(pc[k]?.when || 'toujours') === w ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>`).join('')}
        <h3>Dispenses prévues par l'acte de mise en place</h3>
        ${a.acte_cases.map((c) => `<label class="row small"><input type="checkbox" data-acte="${c.key}" ${s.dispenses_acte.includes(c.key) ? 'checked' : ''} style="width:auto"> ${esc(c.label)}</label>`).join('')}
        <p class="small muted">Les autres cas (loi Evin si mise en place par DUE, C2S, contrat individuel en cours, couverture collective du conjoint, plusieurs employeurs, CDD de 3 mois maximum) sont ouverts de droit.</p>
        <button type="submit">Enregistrer la fiche</button></form>
      <p class="small muted">La cotisation et la part employeur se règlent dans Paie › Bulletins de paie › Paramètres de paie${a.info.cotisation_cents != null ? ` (actuellement ${euros(a.info.cotisation_cents)}, dont ${num(a.info.employer_pct)} % employeur)` : ''}.</p></div>`;
  bindMutuelleDocs(v, () => viewMutuelleRh(v));
  tableFilters($('#msit'), { name: 'mutuelle', types: CONTRACTS, typeLabel: 'Tous les contrats', statuses: Object.fromEntries(Object.entries(MUT_STATUS).map(([k, x]) => [k, x.replace(/<[^>]+>/g, '')])), period: false });
  tableFilters($('#mhis'), { name: 'mutuelle-historique', types: { affiliation: 'Adhésions', dispense: 'Dispenses' }, statuses: Object.fromEntries(Object.entries(MUT_REQ).map(([k, x]) => [k, String(x).replace(/<[^>]+>/g, '')])) });
  v.querySelectorAll('[data-mhdoc]').forEach((b) => b.addEventListener('click', () => download(`/api/documents/${b.dataset.mhdoc}/file`, 'mutuelle.pdf').catch((e) => toast(e.message))));
  v.querySelectorAll('[data-mdoss]').forEach((b) => b.addEventListener('click', () => download(`/api/mutuelle/requests/${b.dataset.mdoss}/dossier.pdf`, 'mutuelle.pdf').catch((e) => toast(e.message))));
  v.querySelectorAll('[data-mtx]').forEach((b) => b.addEventListener('click', async () => { await api('POST', `/api/mutuelle/requests/${b.dataset.mtx}/transmitted`); toast('Marqué transmis'); viewMutuelleRh(v); }));
  const upload = async (file, params) => {
    const res = await fetch(`/api/mutuelle/documents?${new URLSearchParams(params)}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file });
    if (!res.ok) throw new Error((await res.json()).error);
    toast('Document déposé'); viewMutuelleRh(v);
  };
  $('#mdocf').addEventListener('submit', (ev) => {
    ev.preventDefault(); const el = ev.target.elements;
    upload(el.file.files[0], { type: el.type.value, title: el.title.value, visible: el.visible.checked ? '1' : '0', ack: el.ack.checked ? '1' : '0' }).catch((e) => toast(e.message));
  });
  v.querySelectorAll('[data-mrep]').forEach((inp) => inp.addEventListener('change', () => {
    const file = inp.files[0]; if (!file) return;
    upload(file, { type: inp.dataset.type, title: inp.dataset.title, visible: inp.dataset.vis, ack: inp.dataset.ack, replace: inp.dataset.mrep }).catch((e) => toast(e.message));
  }));
  v.querySelectorAll('[data-march]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Retirer ce document ? Les accusés de réception restent conservés.')) return;
    await api('DELETE', `/api/mutuelle/documents/${b.dataset.march}`); viewMutuelleRh(v);
  }));
  v.querySelectorAll('[data-macks]').forEach((b) => b.addEventListener('click', async () => {
    const l = await api('GET', `/api/mutuelle/documents/${b.dataset.macks}/acks`);
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Accusés de réception</h2>${l.map((x) => `<div class="absent"><span>${esc(x.name)}</span>${x.at ? `<span class="pill ok">${dateTime(x.at)}</span>` : '<span class="pill bad">pas encore</span>'}</div>`).join('')}<button type="button" class="ghost" id="cx">Fermer</button></div>`;
    document.body.appendChild(box); box.querySelector('#cx').addEventListener('click', () => box.remove());
  }));
  onSubmit($('#msf'), async (d) => {
    d.formulas = [0, 1, 2, 3].map((k) => ({ label: $(`[data-fl="${k}"]`).value, cost: $(`[data-fc="${k}"]`).value })).filter((x) => x.label.trim());
    d.options = [0, 1, 2].map((k) => ({ label: $(`[data-ol="${k}"]`).value, cost: $(`[data-oc="${k}"]`).value })).filter((x) => x.label.trim());
    d.pieces = [...Array(7).keys()].map((k) => ({ label: $(`[data-pl="${k}"]`).value, when: $(`[data-pw="${k}"]`).value })).filter((x) => x.label.trim());
    d.champs = [...v.querySelectorAll('[data-champ]')].filter((x) => x.checked).map((x) => x.dataset.champ);
    d.dispenses_acte = [...v.querySelectorAll('[data-acte]')].filter((x) => x.checked).map((x) => x.dataset.acte);
    d.regime_start = d.regime_start || '';
    await api('PUT', '/api/mutuelle/settings', d); toast('Fiche enregistrée'); viewMutuelleRh(v);
  });
}

/* ---------- Communauté : fil d'actualité et affichage ---------- */
/** Aides et droits des salariés : informations générales et liens officiels, complétés par l'entreprise. */
// ---------------- Actualités : flux officiels et repères calculés par ZotRH ----------------
/** Carte d'article façon magazine : vignette, rubrique, titre, date, résumé. */
const actuWhen = (x) => (x.date ? new Date(x.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const actuImg = (x) => (x.image ? `/api/actualites/image?u=${encodeURIComponent(x.image)}` : '');
function actuCard(x, opts = {}) {
  const tag = x.category || x.source;
  const img = actuImg(x);
  return `<a class="nc${opts.big ? ' big' : ''}${img ? '' : ' noimg'}" ${x.link ? `href="${esc(x.link)}" target="_blank" rel="noopener"` : ''}>
    <div class="nc-img">${img ? `<img src="${img}" alt="" loading="lazy" onerror="this.parentElement.classList.add('ko');this.remove()">` : ''}<span class="nc-src">${esc(x.source)}</span></div>
    <div class="nc-body"><span class="nc-tag">${esc(tag)}</span><strong class="nc-t">${esc(x.title)}</strong>
      ${opts.summary !== false && x.summary ? `<p class="nc-s">${esc(x.summary)}</p>` : ''}<small class="nc-d">${esc(actuWhen(x))}${opts.isNew ? ' · <b>nouveau</b>' : ''}</small></div></a>`;
}
/** Encadré « Actualités RH » (tableau de bord, accueil salarié) : les derniers articles des sources. */
async function newsWidget(box, n = 3) {
  if (!box) return;
  try {
    const d = await api('GET', '/api/actualites');
    const list = d.items.filter((x) => x.link && x.source !== 'ZotRH').slice(0, n);
    if (!list.length) { box.remove(); return; }
    box.innerHTML = `<div class="row" style="justify-content:space-between;align-items:baseline"><h2>Actualités RH</h2><a class="small" href="#/actualites">Tout voir ›</a></div>
      <div class="nw">${list.map((x) => actuCard(x, { summary: false })).join('')}</div>`;
  } catch { box.remove(); }
}

let ACTU_SRC = '';
async function viewActualites(v) {
  v.innerHTML = `${commTabs('actualites')}<div class="card"><p class="muted small">Chargement des actualités…</p></div>`;
  const d = await api('GET', '/api/actualites');
  const icon = { ZotRH: ICO.pinned, 'Convention collective': ICO.doc };
  // Mes thèmes (gardés sur cet appareil) et date de dernière visite (badge « nouveau »)
  let mine = []; let last = ''; try { mine = JSON.parse(localStorage.getItem('zotrh-actu-themes') || '[]'); last = localStorage.getItem('zotrh-actu-seen') || ''; localStorage.setItem('zotrh-actu-seen', new Date().toISOString()); } catch { /* */ }
  mine = mine.filter((k) => d.themes[k]);
  const count = (k) => d.items.filter((x) => (x.themes || []).includes(k)).length;
  // Repères calculés par ZotRH en haut, articles des sources en cartes
  const reperes = d.items.filter((x) => !x.link && (x.source === 'ZotRH' || x.source === 'Convention collective'));
  const arts = d.items.filter((x) => !reperes.includes(x));
  const srcs = [...new Set(arts.map((x) => x.source))];
  if (!srcs.includes(ACTU_SRC)) ACTU_SRC = '';
  v.innerHTML = `${commTabs('actualites')}
    <div class="card"><div class="row" style="justify-content:space-between"><h2>Actualités sociales et RH</h2>${ME.user.role === 'admin' ? '<button type="button" class="ghost small" id="actsrc">Sources</button>' : ''}</div>
      <p class="small muted">Sources : ${d.sources.map(esc).join(', ')}, convention collective et repères de paie suivis par ZotRH${d.updated_at ? ` · mis à jour le ${dateTime(d.updated_at)}` : ''}.</p>
      ${d.errors.length ? `<p class="small muted">${d.errors.map(esc).join(' · ')} : réessayez plus tard.</p>` : ''}
      <div id="actsrcbox"></div>
      <p class="small" style="margin:8px 0 4px"><strong>Mes thèmes</strong> <span class="muted">cliquez pour choisir ce qui vous intéresse (aucun = tout)</span></p>
      <div class="row actthemes" style="flex-wrap:wrap;gap:6px">${Object.entries(d.themes).map(([k, l]) => `<button type="button" class="small ${mine.includes(k) ? '' : 'ghost'}" data-th="${k}">${esc(l)} <small>${count(k)}</small></button>`).join('')}</div>
      <div class="row" style="gap:8px;margin:10px 0"><input type="search" id="actq" placeholder="Rechercher dans les actualités…" style="flex:1"><label class="row small" style="gap:6px;white-space:nowrap"><input type="checkbox" id="actnew" style="width:auto"> Nouvelles depuis ma dernière visite</label></div>
      ${reperes.length ? `<div class="reperes">${reperes.map((x) => `<div class="repere"><span class="pill">${icon[x.source] || ICO.news} ${esc(x.source)}</span><strong>${esc(x.title)}</strong>${x.summary ? `<small class="muted">${esc(x.summary)}</small>` : ''}</div>`).join('')}</div>` : ''}
      ${srcs.length > 1 ? `<div class="row actsrcs" style="flex-wrap:wrap;gap:6px;margin:4px 0 14px">${['', ...srcs].map((x) => `<button type="button" class="small ${x === ACTU_SRC ? '' : 'ghost'}" data-src="${esc(x)}">${x ? esc(x) : 'Toutes les sources'}</button>`).join('')}</div>` : ''}
      <div class="ngrid">${arts.map((x, i) => `<div class="actu${i === 0 ? ' lead' : ''}" data-th="${(x.themes || []).join(' ')}" data-src="${esc(x.source)}" data-new="${last && x.date && x.date > last ? 1 : 0}" data-s="${esc(`${x.title} ${x.summary || ''} ${x.category || ''}`.toLowerCase())}">${actuCard(x, { big: i === 0, isNew: last && x.date && x.date > last })}</div>`).join('') || '<p class="muted">Aucune actualité pour le moment.</p>'}</div>
      <p class="muted small" id="actnone" hidden>Aucune actualité pour ces critères.</p>
      <p class="notice">Informations générales : vérifiez toujours sur le site officiel avant d'agir. Les repères ZotRH (SMIC, plafond) viennent du moteur de calcul officiel de l'Urssaf. Un mot inconnu ? Voir <a href="#/apprendre">Apprendre</a>.</p></div>`;
  const apply = () => {
    const t = $('#actq').value.trim().toLowerCase(), onlyNew = $('#actnew').checked; let n = 0;
    v.querySelectorAll('.actu').forEach((a) => { const th = a.dataset.th.split(' '); const ok = (!mine.length || mine.some((k) => th.includes(k))) && (!t || a.dataset.s.includes(t)) && (!onlyNew || a.dataset.new === '1') && (!ACTU_SRC || a.dataset.src === ACTU_SRC); a.hidden = !ok; if (ok) n++; });
    // La première carte visible est mise en avant
    let first = true; v.querySelectorAll('.actu').forEach((a) => { const lead = !a.hidden && first; if (!a.hidden) first = false; a.classList.toggle('lead', lead); a.querySelector('.nc')?.classList.toggle('big', lead); });
    $('#actnone').hidden = n > 0 || !arts.length;
  };
  v.querySelectorAll('[data-th]').forEach((b) => { if (b.tagName !== 'BUTTON') return; b.addEventListener('click', () => {
    const k = b.dataset.th; mine = mine.includes(k) ? mine.filter((x) => x !== k) : [...mine, k]; b.classList.toggle('ghost', !mine.includes(k));
    try { localStorage.setItem('zotrh-actu-themes', JSON.stringify(mine)); } catch { /* */ } apply();
  }); });
  v.querySelectorAll('[data-src]').forEach((b) => { if (b.tagName !== 'BUTTON') return; b.addEventListener('click', () => { ACTU_SRC = b.dataset.src; v.querySelectorAll('button[data-src]').forEach((x) => x.classList.toggle('ghost', x !== b)); apply(); }); });
  $('#actq').addEventListener('input', apply); $('#actnew').addEventListener('change', apply); apply();
  $('#actsrc')?.addEventListener('click', async () => {
    const box = $('#actsrcbox'); if (box.innerHTML) { box.innerHTML = ''; return; }
    const s = await api('GET', '/api/actualites/sources');
    let extra = s.extra.slice();
    const render = () => {
      box.innerHTML = `<div class="mcols"><p class="small">Sources incluses : ${s.builtin.map(esc).join(', ')}. Ajoutez des flux RSS publics (site officiel, OPCO, branche, Urssaf, presse spécialisée…), adresse en https://.</p>
        ${extra.map((f, i) => `<div class="row"><input data-fn="${i}" value="${esc(f.name)}" placeholder="Nom" style="max-width:200px"><input data-fu="${i}" value="${esc(f.url)}" placeholder="https://…/rss" style="flex:1"><button type="button" class="ghost small" data-fx="${i}">Retirer</button></div>`).join('')}
        <div class="row"><button type="button" class="ghost small" id="fadd">Ajouter une source</button><button type="button" class="small" id="fsave">Enregistrer</button></div></div>`;
      const read = () => { extra = extra.map((f, i) => ({ name: box.querySelector(`[data-fn="${i}"]`).value, url: box.querySelector(`[data-fu="${i}"]`).value })); };
      box.querySelector('#fadd').addEventListener('click', () => { read(); extra.push({ name: '', url: '' }); render(); });
      box.querySelectorAll('[data-fx]').forEach((b) => b.addEventListener('click', () => { read(); extra.splice(Number(b.dataset.fx), 1); render(); }));
      box.querySelector('#fsave').addEventListener('click', async () => { read(); try { await api('PUT', '/api/actualites/sources', { extra: extra.filter((f) => f.url) }); toast('Sources enregistrées'); viewActualites(v); } catch (e) { toast(e.message); } });
    };
    render();
  });
}

async function viewAides(v) {
  const admin = (NAV_ROLE || ME.user.role) === 'admin';
  const d = await api('GET', '/api/aides');
  const visible = d.aides.filter((a) => !a.hidden);
  v.innerHTML = `${commTabs('aides')}
    <div class="card aide-sim"><div><h2 style="margin:0 0 4px">À quelles aides avez-vous droit ?</h2>
      <p class="small" style="margin:0">Le simulateur officiel de l'État estime en quelques minutes vos droits (prime d'activité, aides au logement, santé…), de façon anonyme.</p></div>
      <a class="btnlike" href="${esc(d.simulateur)}" target="_blank" rel="noopener">Faire la simulation</a></div>
    ${Object.entries(d.themes).map(([k, l]) => { const list = visible.filter((a) => a.theme === k); return list.length ? `<h2>${esc(l)}</h2><div class="aides">${list.map((a) => `<div class="card aide">
      <strong>${esc(a.title)}</strong>${a.custom ? ' <span class="pill">entreprise</span>' : ''}
      ${a.who ? `<small class="muted">Pour qui : ${esc(a.who)}</small>` : ''}<p class="small">${esc(a.text)}</p>
      ${a.link ? `<a href="${esc(a.link)}" target="_blank" rel="noopener" class="small">En savoir plus sur ${esc(a.source || a.link)} ›</a>` : ''}</div>`).join('')}</div>` : ''; }).join('')}
    <p class="notice">Informations générales : les montants et les conditions évoluent régulièrement. Vérifiez toujours sur le site officiel avant de faire une demande. Le service RH peut vous orienter.</p>
    ${admin ? `<div class="card"><details><summary><strong>Gérer les aides affichées</strong> <small class="muted">masquer une fiche, ajouter les avantages de l'entreprise (CSE, mutuelle, Action Logement…)</small></summary>
      <h3>Fiches proposées par ZotRH</h3>${d.aides.filter((a) => !a.custom).map((a) => `<label class="row small"><input type="checkbox" data-show="${esc(a.id)}" ${a.hidden ? '' : 'checked'} style="width:auto"> ${esc(a.title)}</label>`).join('')}
      <h3>Fiches de l'entreprise</h3><div id="aidecust">${d.aides.filter((a) => a.custom).map((a) => `<div class="absent" data-cid="${esc(a.id)}"><span><strong>${esc(a.title)}</strong> <small class="muted">${esc(a.text || '')}</small></span><button type="button" class="ghost small" data-cdel="${esc(a.id)}">Retirer</button></div>`).join('') || '<p class="muted small">Aucune fiche ajoutée.</p>'}</div>
      <form id="aidef" class="grid"><label>Titre<input name="title" required maxlength="100" placeholder="ex. Chèques-vacances du CSE"></label>
        <label>Thème<select name="theme"><option value="entreprise">Dans l'entreprise</option>${Object.entries(d.themes).filter(([k]) => k !== 'entreprise').map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
        <label>Pour qui<input name="who" maxlength="200" data-allow-empty="1"></label><label>Lien (facultatif)<input name="link" placeholder="https://…" data-allow-empty="1"></label>
        <label style="grid-column:1/-1">Explication<textarea name="text" rows="2" maxlength="800"></textarea></label><div><button type="submit" class="ghost">Ajouter la fiche</button></div></form>
      <button type="button" id="aidesave">Enregistrer</button></details></div>` : ''}`;
  if (!admin) return;
  let custom = d.aides.filter((a) => a.custom).map(({ id, theme, title, who, text, link }) => ({ id, theme, title, who, text, link }));
  const save = async () => {
    const hidden = [...v.querySelectorAll('[data-show]')].filter((c) => !c.checked).map((c) => c.dataset.show);
    await api('PUT', '/api/aides', { hidden, custom }); toast('Aides enregistrées'); viewAides(v);
  };
  $('#aidesave').addEventListener('click', () => save().catch((e) => toast(e.message)));
  onSubmit($('#aidef'), async (x) => { custom = [...custom, x]; await save(); });
  v.querySelectorAll('[data-cdel]').forEach((b) => b.addEventListener('click', () => { custom = custom.filter((a) => a.id !== b.dataset.cdel); save().catch((e) => toast(e.message)); }));
}

// ---------------- Contacts utiles (administrateurs) ----------------
async function viewContacts(v) {
  const d = await api('GET', '/api/contacts');
  let own = d.own;
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
  const ownCard = (c) => `<div class="card aide contact"><div class="row" style="justify-content:space-between;align-items:flex-start"><strong>${esc(c.name)}</strong><span class="row"><button type="button" class="ghost small" data-ced="${esc(c.id)}">Modifier</button><button type="button" class="ghost small" data-cdl="${esc(c.id)}">Retirer</button></span></div>
    <small class="muted">${esc(d.own_categories[c.cat] || '')}${c.person ? ` · ${esc(c.person)}` : ''}</small>
    <div class="contact-lines">${c.phone ? `<a href="tel:${esc(c.phone.replace(/[^0-9+]/g, ''))}">${ICO.phone} ${esc(c.phone)}</a>` : ''}${c.email ? `<a href="mailto:${esc(c.email)}">${ICO.mail} ${esc(c.email)}</a>` : ''}${c.link ? `<a href="${esc(c.link)}" target="_blank" rel="noopener">${ICO.globe} ${esc(host(c.link))}</a>` : ''}</div>
    ${c.note ? `<p class="small">${esc(c.note)}</p>` : ''}</div>`;
  const visible = d.official.filter((x) => !x.hidden);
  v.innerHTML = `<h1>Contacts utiles</h1>
    <p class="muted">Visible uniquement par les administrateurs.</p>
    <div class="row" style="justify-content:space-between"><h2>Vos contacts</h2><button type="button" id="cadd">Ajouter un contact</button></div>
    <div class="aides">${own.map(ownCard).join('') || '<div class="card muted small">Ajoutez vos interlocuteurs : cabinet comptable, avocat, médecine du travail, mutuelle, prévoyance, OPCO, organisation patronale…</div>'}</div>
    <h2>Services officiels gratuits</h2>
    ${Object.entries(d.categories).map(([k, l]) => { const list = visible.filter((x) => x.cat === k); return list.length ? `<h3>${esc(l)}</h3><div class="aides">${list.map((x) => `<div class="card aide">
      <strong>${esc(x.name)}</strong>${x.free ? ' <span class="pill ok">gratuit</span>' : ''}<p class="small">${esc(x.role)}</p>
      <a href="${esc(x.link)}" target="_blank" rel="noopener" class="small">${esc(host(x.link))} ›</a></div>`).join('')}</div>` : ''; }).join('')}
    <div class="card"><details><summary><strong>Services affichés</strong> <small class="muted">masquez ceux qui ne vous servent pas</small></summary>
      ${d.official.map((x) => `<label class="row small"><input type="checkbox" data-show="${esc(x.id)}" ${x.hidden ? '' : 'checked'} style="width:auto"> ${esc(x.name)}</label>`).join('')}
      <button type="button" id="cshow">Enregistrer</button></details></div>
    <p class="notice">Les coordonnées des services officiels (téléphone, horaires) sont sur leur site : elles changent régulièrement. Les conseils d'une organisation patronale (MEDEF, CPME…) sont en général réservés à ses adhérents.</p>`;
  const save = async (msg) => {
    const hidden = [...v.querySelectorAll('[data-show]')].filter((c) => !c.checked).map((c) => c.dataset.show);
    await api('PUT', '/api/contacts', { hidden, own }); toast(msg); viewContacts(v);
  };
  const edit = (c) => {
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>${c ? 'Modifier le contact' : 'Ajouter un contact'}</h2><form id="cf2"><div class="grid">
      <label>Type<select name="cat">${Object.entries(d.own_categories).map(([k, l]) => `<option value="${k}" ${c?.cat === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label>Nom (organisme, cabinet…)<input name="name" required maxlength="100" value="${esc(c?.name || '')}"></label>
      <label>Interlocuteur<input name="person" maxlength="100" value="${esc(c?.person || '')}" data-allow-empty="1"></label>
      <label>Téléphone<input name="phone" maxlength="30" inputmode="tel" value="${esc(c?.phone || '')}" data-allow-empty="1"></label>
      <label>E-mail<input name="email" type="email" maxlength="120" value="${esc(c?.email || '')}" data-allow-empty="1"></label>
      <label>Site<input name="link" maxlength="300" placeholder="https://…" value="${esc(c?.link || '')}" data-allow-empty="1"></label>
      <label style="grid-column:1/-1">Note<textarea name="note" rows="2" maxlength="500" placeholder="n° d'adhérent, horaires, ce qu'ils traitent…">${esc(c?.note || '')}</textarea></label>
    </div><div class="row"><button type="submit">Enregistrer</button><button type="button" class="ghost" id="cfx">Annuler</button></div></form></div>`;
    document.body.appendChild(box);
    box.querySelector('#cfx').addEventListener('click', () => box.remove());
    onSubmit(box.querySelector('#cf2'), async (x) => {
      const prev = own;
      own = c ? own.map((o) => (o.id === c.id ? { ...x, id: c.id } : o)) : [...own, x];
      try { await save('Contact enregistré'); box.remove(); } catch (e) { own = prev; throw e; }
    });
  };
  $('#cadd').addEventListener('click', () => edit(null));
  $('#cshow').addEventListener('click', () => save('Services enregistrés').catch((e) => toast(e.message)));
  v.querySelectorAll('[data-ced]').forEach((b) => b.addEventListener('click', () => edit(own.find((o) => o.id === b.dataset.ced))));
  v.querySelectorAll('[data-cdl]').forEach((b) => b.addEventListener('click', () => { if (!confirm('Retirer ce contact ?')) return; own = own.filter((o) => o.id !== b.dataset.cdl); save('Contact retiré').catch((e) => toast(e.message)); }));
}

function commTabs(active) {
  const t = (h, k, l, extra = '') => `<a href="${h}" class="btnlike ${active === k ? '' : 'ghost'}">${l}${extra}</a>`;
  return `<h1>Communauté</h1><div class="tabs">${t('#/equipe', 'discussions', 'Discussions', '<span class="nbadge" id="nb-disc" hidden></span>')}${t('#/annuaire', 'annuaire', 'Annuaire')}
    ${t('#/annonces', 'fil', 'Annonces')}${t('#/aides', 'aides', 'Aides et droits')}${t('#/actualites', 'actualites', 'Actualités')}${t('#/affichage', 'affichage', 'Affichage et documents internes', '<span class="nbadge" id="nb-aff" hidden></span>')}</div>`;
}

/** Pastille Communauté : messages non lus + documents à lire. */
function refreshCommBadge() {
  Promise.all([api('GET', '/api/discussions/unread').catch(() => ({ unread: 0 })), api('GET', '/api/affichage').catch(() => ({ to_ack: 0 }))])
    .then(([d, a]) => { setBadge('nb-comm', d.unread + a.to_ack); setBadge('nb-disc', d.unread); setBadge('nb-aff', a.to_ack); });
}
setInterval(() => { if (ME && !document.hidden) refreshCommBadge(); }, 60000);

/* ---------- Discussions (façon WhatsApp) ---------- */
let CHAT_OPEN = null, CHAT_TIMER = null;
const initials = (n) => n.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
const hue = (n) => [...n].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
let PHOTOS = null; // identifiant salarié → date de mise à jour de sa photo
async function loadPhotos() {
  try { PHOTOS = new Map((await api('GET', '/api/photos')).map((p) => [p.employee_id, p.updated_at])); } catch { PHOTOS = new Map(); }
  PHOTOS.co = ME?.company?.id;
}
/** Réduit l'image choisie à 256 px (carré recadré au centre) avant l'envoi : léger et sans métadonnées (GPS…). */
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const side = Math.min(img.width, img.height), c = document.createElement('canvas'); c.width = c.height = 256;
      c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
      URL.revokeObjectURL(url); c.toBlob((b) => (b ? resolve(b) : reject(new Error('Image illisible'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Image illisible')); };
    img.src = url;
  });
}
/** Bloc « Ma photo » : facultatif, modifiable et supprimable à tout moment. */
function photoBlock(name, after) {
  const id = ME.employee?.id; if (!id) return { html: '', bind() {} };
  return {
    html: `<div class="photo-edit">${avatar(name, null, id).replace('class="avatar"', 'class="avatar big"')}<div>
      <strong>Ma photo de profil</strong> <small class="muted">(facultative)</small><div class="row small">
      <label class="btnlike ghost small" style="margin:0">${PHOTOS?.has(id) ? 'Changer' : 'Ajouter une photo'}<input type="file" id="phf" accept="image/jpeg,image/png,image/webp" hidden></label>
      ${PHOTOS?.has(id) ? '<button type="button" class="ghost small" id="phdel">Retirer</button>' : ''}</div>
      <small class="muted">Visible de vos collègues pour mettre un visage sur un nom.</small></div></div>`,
    bind() {
      $('#phf')?.addEventListener('change', async (ev) => {
        try {
          const blob = await shrinkPhoto(ev.target.files[0]);
          const r = await fetch('/api/me/photo', { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
          if (!r.ok) throw new Error((await r.json()).error);
          await loadPhotos(); toast('Photo enregistrée'); after();
        } catch (e) { toast(e.message); }
      });
      $('#phdel')?.addEventListener('click', async () => { await api('DELETE', '/api/me/photo'); await loadPhotos(); toast('Photo retirée'); after(); });
    },
  };
}
/** Pastille ronde : photo de profil si la personne en a mis une, sinon ses initiales. */
const avatar = (n, dot, empId) => {
  const v = empId && PHOTOS && PHOTOS.get(Number(empId));
  return `<span class="avatar" style="background:hsl(${hue(n)} 45% 38%)">${v ? `<img src="/api/photos/${Number(empId)}?v=${encodeURIComponent(v)}" alt="">` : esc(initials(n))}${dot ? `<i class="dot ${dot}"></i>` : ''}</span>`;
};
const shortTime = (iso) => { const d = new Date(iso.replace(' ', 'T') + 'Z'); const t = today(); const ld = new Date(d.getTime() + 4 * 3600000).toISOString().slice(0, 10); return ld === t ? time(d) : fr(ld); };

async function viewDiscussions(v) {
  clearInterval(CHAT_TIMER);
  const rooms = await api('GET', '/api/discussions');
  if (CHAT_OPEN && !rooms.some((r) => r.id === CHAT_OPEN)) CHAT_OPEN = null;
  v.innerHTML = `${commTabs('discussions')}
    <div class="chat ${CHAT_OPEN ? 'has-open' : ''}">
      <aside class="chat-list"><div class="chat-tools"><input id="chq" placeholder="Rechercher" autocomplete="off"><button type="button" id="chnew" title="Nouvelle discussion">＋</button></div>
        <div id="chrooms">${rooms.map((r) => `<button type="button" class="chat-room ${r.id === CHAT_OPEN ? 'active' : ''}" data-room="${r.id}" data-name="${esc(r.name.toLowerCase())}">
          ${avatar(r.name)}<span class="cr-main"><span class="cr-top"><strong>${esc(r.name)}</strong><small>${r.last ? shortTime(r.last.at) : ''}</small></span>
          <span class="cr-bottom"><small class="muted">${r.last ? `${esc(r.last.author)} : ${esc(r.last.text)}` : esc(r.subtitle)}</small>${r.unread ? `<span class="nbadge">${r.unread}</span>` : ''}</span></span></button>`).join('')}</div></aside>
      <section class="chat-pane" id="chpane">${CHAT_OPEN ? '' : '<div class="chat-empty"><p>Choisissez une discussion, ou démarrez-en une avec ＋.</p><p class="small muted">Les messages sont chiffrés. Personne, pas même le service RH, ne lit une conversation dont il ne fait pas partie.</p></div>'}</section>
    </div>`;
  $('#chq').addEventListener('input', (ev) => { const t = ev.target.value.trim().toLowerCase(); v.querySelectorAll('.chat-room').forEach((b) => { b.hidden = t && !b.dataset.name.includes(t); }); });
  v.querySelectorAll('[data-room]').forEach((b) => b.addEventListener('click', () => { CHAT_OPEN = Number(b.dataset.room); viewDiscussions(v); }));
  $('#chnew').addEventListener('click', () => newChat(v));
  if (CHAT_OPEN) openChat(v, CHAT_OPEN);
  refreshCommBadge();
}

async function openChat(v, id) {
  const pane = $('#chpane');
  const c = await api('GET', `/api/discussions/${id}`);
  let lastId = c.messages.length ? c.messages[c.messages.length - 1].id : 0;
  pane.innerHTML = `<header class="chat-head"><button type="button" class="ghost small chat-back" id="chback">‹</button>${avatar(c.name)}<span><strong>${esc(c.name)}</strong>
      <small class="muted">${c.kind === 'direct' ? 'Message privé' : Array.isArray(c.members) ? esc(c.members.join(', ')) : `${c.members} membre(s)`}</small></span>
      ${c.can_add ? '<span class="row" style="margin-left:auto"><button type="button" class="ghost small" id="chadd">Ajouter</button><button type="button" class="ghost small" id="chleave">Quitter</button></span>' : ''}</header>
    <div class="chat-msgs" id="chmsgs"></div>
    <form class="chat-form" id="chform"><textarea name="text" rows="1" maxlength="2000" placeholder="Écrire un message" required></textarea><button type="submit" aria-label="Envoyer">${ICO.send}</button></form>`;
  const box = $('#chmsgs');
  let lastDay = null, lastAuthor = null;
  const add = (list) => {
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    for (const m of list) {
      const day = new Date(new Date(m.at.replace(' ', 'T') + 'Z').getTime() + 4 * 3600000).toISOString().slice(0, 10);
      if (day !== lastDay) { box.insertAdjacentHTML('beforeend', `<div class="chat-day">${day === today() ? "Aujourd'hui" : fr(day)}</div>`); lastDay = day; lastAuthor = null; }
      const showName = !m.mine && m.author !== lastAuthor && c.kind !== 'direct';
      box.insertAdjacentHTML('beforeend', `<div class="msg ${m.mine ? 'mine' : ''}" data-mid="${m.id}">${showName ? `<b style="color:hsl(${hue(m.author)} 55% 32%)">${esc(m.author)}</b>` : ''}
        <span class="${m.deleted ? 'muted' : ''}">${m.deleted ? '<em>Message supprimé</em>' : esc(m.text)}</span><small>${time(new Date(m.at.replace(' ', 'T') + 'Z'))}${m.mine && !m.deleted ? ` <button type="button" class="linkbtn" data-del="${m.id}" title="Supprimer">✕</button>` : ''}</small></div>`);
      lastAuthor = m.author;
    }
    if (atBottom || list.some((m) => m.mine)) box.scrollTop = box.scrollHeight;
  };
  add(c.messages); box.scrollTop = box.scrollHeight;
  box.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-del]'); if (!b || !confirm('Supprimer ce message pour tout le monde ?')) return;
    await api('DELETE', `/api/discussions/${id}/messages/${b.dataset.del}`); viewDiscussions(v);
  });
  const form = $('#chform'), ta = form.text;
  const send = async () => {
    const t = ta.value.trim(); if (!t) return;
    ta.value = ''; ta.style.height = '';
    try { await api('POST', `/api/discussions/${id}/messages`, { text: t }); await poll(); } catch (e) { toast(e.message); ta.value = t; }
  };
  form.addEventListener('submit', (ev) => { ev.preventDefault(); send(); });
  ta.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !matchMedia('(pointer: coarse)').matches) { ev.preventDefault(); send(); } });
  ta.addEventListener('input', () => { ta.style.height = ''; ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`; });
  ta.focus();
  const poll = async () => {
    if (location.hash !== '#/equipe' || CHAT_OPEN !== id) { clearInterval(CHAT_TIMER); return; }
    const r = await api('GET', `/api/discussions/${id}?after=${lastId}`).catch(() => null);
    if (r && r.messages.length) { add(r.messages); lastId = r.messages[r.messages.length - 1].id; }
  };
  CHAT_TIMER = setInterval(() => { if (!document.hidden) poll(); }, 4000);
  $('#chback').addEventListener('click', () => { CHAT_OPEN = null; viewDiscussions(v); });
  $('#chleave')?.addEventListener('click', async () => { if (!confirm('Quitter ce groupe ?')) return; await api('POST', `/api/discussions/${id}/leave`); CHAT_OPEN = null; viewDiscussions(v); });
  $('#chadd')?.addEventListener('click', () => pickPeople('Ajouter au groupe', false, async (ids) => { await api('POST', `/api/discussions/${id}/members`, { user_ids: ids }); viewDiscussions(v); }));
}

/** Choix de personnes (nom, prénom, poste). */
function pickPeople(title, group, done) {
  const box = document.createElement('div'); box.className = 'overlay';
  box.innerHTML = `<div class="card dialog"><h2>${esc(title)}</h2>${group ? '<label>Nom du groupe<input id="pgname" maxlength="60" placeholder="ex. Équipe commerciale"></label>' : ''}
    <input id="pgq" placeholder="Rechercher un collègue" autocomplete="off"><div id="pglist" class="pick-list"></div>
    <div class="row"><button type="button" id="pgok">${group ? 'Créer le groupe' : 'Valider'}</button><button type="button" class="ghost" id="pgcx">Annuler</button></div></div>`;
  document.body.appendChild(box);
  const chosen = new Set();
  const load = async () => {
    const list = await api('GET', `/api/discussions/people?q=${encodeURIComponent($('#pgq').value)}`);
    $('#pglist').innerHTML = list.map((p) => `<label class="pick">${group || !done.single ? `<input type="checkbox" value="${p.id}" ${chosen.has(p.id) ? 'checked' : ''}>` : ''}${avatar(p.name)}<span><strong>${esc(p.name)}</strong><small class="muted">${esc(p.job)}</small></span>${done.single ? `<button type="button" class="small" data-pick="${p.id}">Écrire</button>` : ''}</label>`).join('') || '<p class="muted small">Personne trouvée.</p>';
    $('#pglist').querySelectorAll('input[type=checkbox]').forEach((c) => c.addEventListener('change', () => { const n = Number(c.value); if (c.checked) chosen.add(n); else chosen.delete(n); }));
    $('#pglist').querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => { box.remove(); done([Number(b.dataset.pick)]); }));
  };
  $('#pgq').addEventListener('input', load); load();
  $('#pgcx').addEventListener('click', () => box.remove());
  $('#pgok').hidden = Boolean(done.single);
  $('#pgok').addEventListener('click', async () => {
    if (!chosen.size) { toast('Choisissez au moins une personne'); return; }
    try { await done([...chosen], $('#pgname')?.value); box.remove(); } catch (e) { toast(e.message); }
  });
}

function newChat(v) {
  const box = document.createElement('div'); box.className = 'overlay';
  box.innerHTML = `<div class="card dialog"><h2>Nouvelle discussion</h2><div class="row"><button type="button" id="ncdm">Message à une personne</button><button type="button" class="ghost" id="ncgr">Créer un groupe</button><button type="button" class="ghost" id="nccx">Annuler</button></div></div>`;
  document.body.appendChild(box);
  $('#nccx').addEventListener('click', () => box.remove());
  $('#ncdm').addEventListener('click', () => {
    box.remove();
    const done = async ([uid]) => { const r = await api('POST', '/api/discussions', { kind: 'direct', user_id: uid }); CHAT_OPEN = r.id; viewDiscussions(v); };
    done.single = true;
    pickPeople('Écrire à…', false, done);
  });
  $('#ncgr').addEventListener('click', () => { box.remove(); pickPeople('Nouveau groupe', true, async (ids, name) => { const r = await api('POST', '/api/discussions', { kind: 'group', name, user_ids: ids }); CHAT_OPEN = r.id; viewDiscussions(v); }); });
}

/* ---------- Annuaire : contacts pro et disponibilité ---------- */
const PRESENCE_DOT = { present: 'ok', available: 'ok', rdv: 'away', meeting: 'busy', busy: 'busy', dnd: 'busy', pause: 'away', later: 'off', unknown: 'off', off: 'off', absent: 'abs' };
let ANN_GROUP = (() => { try { return localStorage.getItem('zotrh-ann-group') || 'site'; } catch { return 'site'; } })();
async function viewAnnuaire(v) {
  const list = await api('GET', '/api/annuaire');
  const me = list.find((x) => x.self);
  const sites = [...new Set(list.map((x) => x.site).filter(Boolean))].sort();
  const depts = [...new Set(list.map((x) => x.department).filter(Boolean))].sort();
  const by = ANN_GROUP === 'service' ? 'department' : ANN_GROUP === 'site' ? 'site' : null;
  const groups = by ? [...new Set(list.map((x) => x[by] || ''))].sort((a, b) => (!a) - (!b) || a.localeCompare(b, 'fr')) : [''];
  const contact = (x) => `<div class="contact" data-s="${esc(`${x.name} ${x.job} ${x.department} ${x.site}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase())}" data-site="${esc(x.site)}" data-dept="${esc(x.department || '')}" data-ok="${['present', 'available', 'rdv'].includes(x.presence.code) ? 1 : 0}">
        ${avatar(x.name, PRESENCE_DOT[x.presence.code], x.id)}<div class="ct-main"><strong>${esc(x.name)}</strong>${x.self ? ' <small class="muted">(vous)</small>' : ''}<small class="muted">${esc([x.job, x.site].filter(Boolean).join(' · '))}</small>
          <small class="pres ${PRESENCE_DOT[x.presence.code]}">${esc(x.presence.label)}${x.presence.detail ? ` · ${esc(x.presence.detail)}` : ''}</small></div>
        <div class="ct-actions">${x.phone ? `<a class="btnlike ghost small" href="tel:${esc(x.phone.replace(/[^+0-9]/g, ''))}" title="${esc(x.phone)}">${ICO.phone} ${esc(x.phone)}</a>` : ''}${x.email ? `<a class="btnlike ghost small" href="mailto:${esc(x.email)}">${ICO.mail} E-mail</a>` : ''}
          ${x.user_id && !x.self ? `<button type="button" class="small" data-write="${x.user_id}">Écrire</button>` : ''}</div></div>`;
  v.innerHTML = `${commTabs('annuaire')}
    ${me ? `<div class="card">${photoBlock(me.name).html}<h2>Ma disponibilité ${avatar(me.name, PRESENCE_DOT[me.presence.code], me.id)} <small class="muted">${esc(me.presence.label)}${me.presence.detail ? ` · ${esc(me.presence.detail)}` : ''}</small></h2>
      <div class="row"><select id="pstat" style="width:auto"><option value="auto">Automatique (selon mon badgeage et mon planning)</option><option value="available">Disponible</option><option value="busy">Occupé(e)</option><option value="meeting">En réunion</option><option value="dnd">Ne pas déranger</option></select>
        <input id="pnote" maxlength="80" placeholder="Précision (facultatif), ex. jusqu'à 11 h" style="flex:1;min-width:180px"><button type="button" id="psave">Enregistrer</button></div>
      <p class="small muted">Un statut choisi vaut pour la journée. Vos absences apparaissent sans motif. Seules vos coordonnées professionnelles sont affichées, selon votre choix dans l'organigramme.</p></div>` : ''}
    <div class="card"><div class="row"><input id="aq" placeholder="Rechercher un nom, un poste, un service" style="flex:1;min-width:200px">
      ${sites.length ? `<select id="asite" style="width:auto"><option value="">Tous les sites</option>${sites.map((x) => `<option>${esc(x)}</option>`).join('')}</select>` : ''}
      ${depts.length ? `<select id="adept" style="width:auto"><option value="">Tous les services</option>${depts.map((x) => `<option>${esc(x)}</option>`).join('')}</select>` : ''}
      <span class="row small" style="margin:0">Regrouper :${[['site', `${ICO.pin} par site`], ['service', `${ICO.tag} par service`], ['liste', 'liste']].map(([k, l]) => `<button type="button" class="small ${ANN_GROUP === k ? '' : 'ghost'}" data-ag="${k}">${l}</button>`).join('')}</span>
      <label class="row small" style="margin:0"><input type="checkbox" id="adispo" style="width:auto"> Disponibles maintenant</label></div>
      <div class="annuaire-groups" id="alist">${groups.map((g) => `${by ? `<h3 class="ann-group">${by === 'site' ? ICO.pin : ICO.tag} ${esc(g || (by === 'site' ? 'Sans site' : 'Sans service'))} <small class="muted">${list.filter((x) => (x[by] || '') === g).length}</small></h3>` : ''}
        <div class="annuaire">${list.filter((x) => !by || (x[by] || '') === g).map(contact).join('')}</div>`).join('')}</div></div>`;
  if (me) photoBlock(me.name, () => viewAnnuaire(v)).bind();
  if (me) {
    const cur = ['available', 'busy', 'meeting', 'dnd'].includes(me.presence.code) ? me.presence.code : 'auto';
    $('#pstat').value = cur; if (cur !== 'auto') $('#pnote').value = me.presence.detail || '';
    $('#psave').addEventListener('click', async () => { try { await api('PUT', '/api/me/presence', { status: $('#pstat').value, note: $('#pnote').value }); toast('Disponibilité enregistrée'); viewAnnuaire(v); } catch (e) { toast(e.message); } });
  }
  const filter = () => {
    const words = $('#aq').value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/\s+/).filter(Boolean);
    const site = $('#asite')?.value || '', dept = $('#adept')?.value || '', dispo = $('#adispo').checked;
    v.querySelectorAll('.contact').forEach((c) => { c.hidden = !words.every((w) => c.dataset.s.includes(w)) || (site && c.dataset.site !== site) || (dept && c.dataset.dept !== dept) || (dispo && c.dataset.ok !== '1'); });
    // Un groupe vide (tous ses contacts filtrés) est masqué
    v.querySelectorAll('.ann-group').forEach((h) => { const box = h.nextElementSibling; const n = [...box.children].filter((c) => !c.hidden).length; h.hidden = !n; box.hidden = !n; });
  };
  ['#aq', '#asite', '#adept', '#adispo'].forEach((s2) => $(s2)?.addEventListener('input', filter));
  v.querySelectorAll('[data-ag]').forEach((b) => b.addEventListener('click', () => { ANN_GROUP = b.dataset.ag; try { localStorage.setItem('zotrh-ann-group', ANN_GROUP); } catch { /* stockage indisponible */ } viewAnnuaire(v); }));
  $('#adispo').addEventListener('change', filter);
  v.querySelectorAll('[data-write]').forEach((b) => b.addEventListener('click', async () => {
    const r = await api('POST', '/api/discussions', { kind: 'direct', user_id: Number(b.dataset.write) }); CHAT_OPEN = r.id; location.hash = '#/equipe';
  }));
}

async function viewAffichage(v) {
  const a = await api('GET', '/api/affichage');
  const admin = (NAV_ROLE || ME.user.role) === 'admin';
  const docRow = (d) => `<div class="absent"><span><strong>${esc(d.title)}</strong> <small class="muted">mis en ligne le ${fr(d.uploaded_at)}</small>
      ${d.ack_required ? (d.acked_at ? `<span class="pill ok">lu le ${fr(d.acked_at)}</span>` : '<span class="pill bad">à lire</span>') : ''}
      ${admin && d.ack_required ? `<button type="button" class="linkbtn" data-acks="${d.id}">${d.ack_count}/${d.ack_total} prise(s) de connaissance</button>` : ''}</span>
    <span class="row"><button class="ghost small" data-fdl="${d.id}">Lire</button>
      ${d.ack_required && !d.acked_at ? `<button class="small" data-fack="${d.id}">J'ai pris connaissance</button>` : ''}
      ${admin ? `<label class="ghost-file small"><input type="file" accept="application/pdf" hidden data-frep="${d.id}" data-title="${esc(d.title)}"><span class="btnlike ghost small">Nouvelle version</span></label><button class="ghost small" data-farch="${d.id}">Retirer</button>` : ''}</span></div>`;
  const infos = a.items.filter((x) => x.kind === 'info'), docs = a.items.filter((x) => x.kind === 'document');
  const pill = (s) => ({ ok: '<span class="pill ok">à jour</span>', manquant: '<span class="pill bad">à compléter</span>', non_concerne: '<span class="pill">non concerné</span>' }[s]);
  const meta = (x) => admin ? `<small class="muted" style="display:block">${esc(x.content)} · ${x.mode === 'affichage' ? 'affichage dans les locaux' : 'communication par tout moyen'} · ${x.min > 1 ? `à partir de ${x.min} salariés` : 'dès le 1er salarié'}${x.ref ? ` · ${esc(x.ref)}` : ''}${x.verify ? ' · <em>à vérifier</em>' : ''}${x.note ? `<br>${esc(x.note)}` : ''}</small>` : '';
  v.innerHTML = `${commTabs('affichage')}
    ${admin ? `<div class="card"><h2>Affichage obligatoire : ${a.missing ? `<span class="pill bad">${a.missing} élément(s) à compléter</span>` : '<span class="pill ok">complet</span>'}</h2>
      <p class="small">Effectif pris en compte : <strong>${a.headcount} salarié(s)</strong>. Renseignez une fois les coordonnées ci-dessous : elles sont consultables par tous dans ZotRH et reprises sur le <strong>panneau à imprimer</strong> pour vos locaux (Nord, Ouest, Sud).
      Les mentions « à vérifier » sont à confirmer sur la <a href="${esc(a.official)}" target="_blank" rel="noopener">fiche officielle Service-Public</a>.</p>
      <button type="button" id="panneau">Imprimer le panneau d'affichage (PDF)</button></div>` : `<div class="card"><p class="small">Les informations et documents que l'entreprise met à votre disposition. Les documents marqués « à lire » demandent votre confirmation de lecture.</p>
      <button type="button" class="ghost" id="panneau">Télécharger le panneau d'affichage (PDF)</button></div>`}
    <div class="card"><h2>Contacts et informations utiles</h2>
      ${admin ? `<form id="aff-info">${infos.map((x) => `<fieldset class="affset"><legend>${esc(x.label)} ${pill(x.status)}</legend>${meta(x)}
          <div class="grid">${x.fields.map(([k, l]) => `<label>${esc(l)}<input data-ik="${x.key}" data-if="${k}" value="${esc(x.values[k] || '')}" maxlength="600"></label>`).join('')}</div></fieldset>`).join('')}
        <div class="row"><button type="submit">Enregistrer</button><button type="button" class="ghost" id="aff-auto">Compléter depuis les documents importés</button></div>
        <p class="small muted">ZotRH lit vos documents (règlement intérieur, documents de l'entreprise, attestations de la médecine du travail, DPAE, bulletins, contrats) et remplit seulement les cases vides. Vérifiez ensuite et corrigez si besoin.</p></form>`
      : infos.map((x) => `<div class="affinfo"><strong>${esc(x.label)}</strong>${x.fields.map(([k, l]) => x.values[k] ? `<div>${x.fields.length > 1 ? `<span class="muted">${esc(l)} : </span>` : ''}${esc(x.values[k])}</div>` : '').join('')}</div>`).join('') || '<p class="muted">Rien pour le moment.</p>'}</div>
    ${!admin && !docs.length ? '' : `<div class="card"><h2>Documents à porter à la connaissance des salariés</h2>
      ${docs.map((x) => (admin || x.docs.length) ? `<div class="affdoc"><div class="row" style="justify-content:space-between"><strong>${esc(x.label)}</strong>${admin ? pill(x.status) : ''}</div>${meta(x)}
        ${x.docs.map(docRow).join('')}
        ${admin ? `<label class="ghost-file small"><input type="file" accept="application/pdf" hidden data-fup="${x.key}" data-title="${esc(x.label)}"><span class="btnlike ghost small">${x.docs.length ? 'Ajouter un document' : 'Déposer le PDF'}</span></label>` : ''}</div>` : '').join('')}</div>`}
    <div class="card"><h2>Autres documents internes <small class="muted">(chartes, notes de service, livret d'accueil…)</small></h2>
      ${a.others.map(docRow).join('') || '<p class="muted small">Aucun document.</p>'}
      ${admin ? `<form id="aff-up" class="grid" style="margin-top:10px"><label>Titre<input name="title" required maxlength="150" placeholder="ex. Charte informatique"></label>
        <label>Fichier PDF<input type="file" name="file" accept="application/pdf" required></label>
        <label class="row small"><input type="checkbox" name="ack" style="width:auto" checked> Demander « J'ai pris connaissance »</label><div><button type="submit">Mettre en ligne</button></div></form>` : ''}</div>`;
  setBadge('nb-aff', a.to_ack);
  const upload = async (file, params) => {
    const res = await fetch(`/api/affichage/files?${new URLSearchParams(params)}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file });
    if (!res.ok) throw new Error((await res.json()).error);
    toast('Document mis en ligne'); viewAffichage(v);
  };
  $('#panneau').addEventListener('click', () => download('/api/affichage/panneau.pdf', 'affichage-obligatoire.pdf').catch((e) => toast(e.message)));
  v.querySelectorAll('[data-fdl]').forEach((b) => b.addEventListener('click', () => download(`/api/affichage/files/${b.dataset.fdl}`, 'document.pdf').catch((e) => toast(e.message))));
  v.querySelectorAll('[data-fack]').forEach((b) => b.addEventListener('click', async () => {
    try { await api('POST', `/api/affichage/files/${b.dataset.fack}/ack`); toast('Merci, lecture confirmée'); viewAffichage(v); api('GET', '/api/affichage').then((x) => setBadge('nb-comm', x.to_ack)); } catch (e) { toast(e.message); }
  }));
  if (!admin) return;
  v.querySelectorAll('[data-fup]').forEach((inp) => inp.addEventListener('change', () => {
    const f = inp.files[0]; if (!f) return;
    const title = prompt('Titre du document', inp.dataset.title); if (!title) return;
    upload(f, { title, item: inp.dataset.fup, ack: confirm('Demander à chaque salarié de confirmer « J\'ai pris connaissance » ?') ? '1' : '0' }).catch((e) => toast(e.message));
  }));
  v.querySelectorAll('[data-frep]').forEach((inp) => inp.addEventListener('change', () => {
    const f = inp.files[0]; if (!f) return;
    const title = prompt('Titre de la nouvelle version', inp.dataset.title); if (!title) return;
    upload(f, { title, replace: inp.dataset.frep, ack: '1' }).catch((e) => toast(e.message));
  }));
  v.querySelectorAll('[data-farch]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Retirer ce document de l\'affichage ? Les confirmations de lecture restent conservées.')) return;
    await api('DELETE', `/api/affichage/files/${b.dataset.farch}`); viewAffichage(v);
  }));
  v.querySelectorAll('[data-acks]').forEach((b) => b.addEventListener('click', async () => {
    const list = await api('GET', `/api/affichage/files/${b.dataset.acks}/acks`);
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Prises de connaissance</h2>${list.map((x) => `<div class="absent"><span>${esc(x.name)}</span>${x.at ? `<span class="pill ok">${dateTime(x.at)}</span>` : '<span class="pill bad">pas encore</span>'}</div>`).join('')}
      <button type="button" class="ghost" id="cx">Fermer</button></div>`;
    document.body.appendChild(box); box.querySelector('#cx').addEventListener('click', () => box.remove());
  }));
  $('#aff-info').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const body = {};
    v.querySelectorAll('[data-ik]').forEach((x) => { (body[x.dataset.ik] ||= {})[x.dataset.if] = x.value; });
    try { await api('PUT', '/api/affichage/info', body); toast('Informations enregistrées'); viewAffichage(v); } catch (e) { toast(e.message); }
  });
  $('#aff-auto')?.addEventListener('click', async (ev) => {
    const btn = ev.target; btn.disabled = true; btn.textContent = 'Lecture des documents…';
    try {
      const r = await api('POST', '/api/affichage/auto-remplir');
      const box = document.createElement('div'); box.className = 'overlay';
      box.innerHTML = `<div class="card dialog"><h2>Affichage complété depuis vos documents</h2>
        ${r.filled.length ? `<p class="small">${r.filled.length} information(s) ajoutée(s). Vérifiez-les avant d'imprimer le panneau.</p>${r.filled.map((x) => `<div class="absent" style="display:block"><strong>${esc(x.item_label)} : ${esc(x.field_label)}</strong><div>${esc(x.value)}</div><small class="muted">Lu dans : ${esc(x.source)}</small></div>`).join('')}`
          : '<p class="small">Aucune nouvelle information trouvée dans les documents importés.</p>'}
        ${r.missing.length ? `<p class="small" style="margin-top:12px"><strong>À saisir vous-même</strong> (introuvable dans les documents) :</p><ul class="small">${r.missing.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}
        <button type="button" id="cx">Fermer</button></div>`;
      document.body.appendChild(box); box.querySelector('#cx').addEventListener('click', () => { box.remove(); viewAffichage(v); });
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Compléter depuis les documents importés'; }
  });
  $('#aff-up').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const f = ev.target.file.files[0];
    upload(f, { title: ev.target.elements.title.value, ack: ev.target.elements.ack.checked ? '1' : '0' }).catch((e) => toast(e.message));
  });
}

/* ---------- Contrats et avenants ---------- */
const PSTEP_ICON = { fait: '✓', attente: ICO.wait, a_faire: '•', facultatif: '○', apres: '…' };
const CT_STATUS = { draft: '<span class="pill">projet</span>', sent: '<span class="pill warn">signé par l\'employeur, en attente du salarié</span>', signed: '<span class="pill ok">signé</span>' };
let CT_EDIT = null; // { id, kind, employee_id, data } quand un projet est en cours de modification
let CT_PRESEL = null; // salarié à présélectionner (embauche depuis le recrutement)

/** Lien d'invitation d'un nouvel embauché, à transmettre (e-mail, SMS, WhatsApp). */
function inviteDialog(url, first, email) {
  const msg = `Bonjour ${first}, bienvenue ! Voici le lien pour créer votre espace ZotRH (valable 7 jours). Vous y ferez votre choix de mutuelle, puis vous signerez votre contrat : ${url}`;
  const box = document.createElement('div'); box.className = 'overlay';
  box.innerHTML = `<div class="card dialog"><h2>Fiche de ${esc(first)} créée</h2>
    <p class="small">Transmettez-lui ce lien : elle ou il crée son espace, fait son choix de mutuelle, puis signe son contrat dans son coffre-fort.</p>
    <div class="calurl"><input readonly value="${esc(url)}"><button type="button" class="small" id="ivc">Copier</button></div>
    <div class="row small"><a href="mailto:${encodeURIComponent(email || '')}?subject=${encodeURIComponent('Votre espace ZotRH')}&body=${encodeURIComponent(msg)}">Envoyer par e-mail</a>
      <a href="sms:?&body=${encodeURIComponent(msg)}">SMS</a><a href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a></div>
    <div class="row"><button type="button" class="ghost" id="ivx">Fermer</button></div></div>`;
  document.body.appendChild(box);
  box.querySelector('#ivx').addEventListener('click', () => box.remove());
  box.querySelector('#ivc').addEventListener('click', async () => { try { await navigator.clipboard.writeText(url); toast('Lien copié'); } catch { box.querySelector('input').select(); } });
}

/** Réglages du parcours d'embauche : mutuelle avant le contrat, documents envoyés après sa signature. */
let MOD_OPEN = null; // modèle à ouvrir dans l'éditeur en arrivant sur « Modèles de documents »
async function parcoursCard(box, reload) {
  const cfg = await api('GET', '/api/contrats/parcours');
  const ACT = { sign: 'à signer', ack: 'à lire', none: 'pour information' };
  box.innerHTML = `<h2>Parcours d'embauche</h2>
    <ol class="small steps"><li><strong>Accès salarié</strong> : le nouvel embauché reçoit son lien d'invitation.</li>
      <li><strong>Mutuelle d'abord</strong> : il adhère ou demande une dispense dans son espace.</li>
      <li><strong>Contrat</strong> : signé par vous, il part tout seul dans son coffre-fort dès que la mutuelle est faite.</li>
      <li><strong>Documents après la signature</strong> : envoyés automatiquement, dans l'ordre ci-dessous.</li></ol>
    <form id="pcf"><label class="row small"><input type="checkbox" name="mutuelle_avant" ${cfg.mutuelle_avant ? 'checked' : ''} style="width:auto"> Demander la mutuelle (adhésion ou dispense) <strong>avant</strong> d'envoyer le contrat</label>
      <p class="small muted">Alternance (apprentissage, professionnalisation) : mutuelle facultative, jamais bloquante. Stage : pas de mutuelle. Vous pouvez toujours envoyer un contrat sans attendre.</p>
      <h3>Documents envoyés après la signature du contrat</h3>
      <p class="small muted">Cochez ceux à envoyer. « Modifier » ouvre le document pour adapter le texte ou la mise en page. Les modèles de départ proposés par ZotRH sont créés dans vos modèles dès que vous les cochez.</p>
      <div class="pdocs">
        ${cfg.templates.map((t) => `<div class="pdoc"><label class="row small"><input type="checkbox" data-pt="${t.id}" ${cfg.docs.includes(t.id) ? 'checked' : ''} style="width:auto"> <strong>${esc(t.title)}</strong> <span class="pill">${esc(ACT[t.action] || '')}</span></label>
          <span class="row">${t.kind === 'texte' ? `<button type="button" class="ghost small" data-ped="${t.id}">Modifier</button>` : '<small class="muted">PDF importé</small>'}<button type="button" class="ghost small" data-pdel="${t.id}" title="Supprimer ce modèle">Supprimer</button></span></div>`).join('')}
        ${cfg.presets.map((p) => `<div class="pdoc preset"><label class="row small"><input type="checkbox" data-pp="${p.key}" style="width:auto"> ${esc(p.title)} <span class="pill">${esc(ACT[p.action] || '')}</span> <small class="muted">modèle de départ</small></label>
          <button type="button" class="ghost small" data-pprev="${p.key}">Aperçu</button></div>`).join('')}
      </div>
      <div class="row" style="margin-top:8px"><button type="button" class="ghost small" id="pnew">Ajouter un document</button>
        <label class="ghost-file"><input type="file" id="pimp" accept=".docx,.pdf" hidden><span class="btnlike ghost small">Importer un Word ou un PDF</span></label></div>
      <button type="submit" style="margin-top:10px">Enregistrer le parcours</button></form>`;
  const again = () => parcoursCard(box, reload);
  const openEditor = (id) => { MOD_OPEN = id; location.hash = '#/modeles'; };
  box.querySelectorAll('[data-ped]').forEach((b) => b.addEventListener('click', () => openEditor(Number(b.dataset.ped))));
  box.querySelectorAll('[data-pdel]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Supprimer ce modèle ? Les documents déjà envoyés restent dans les coffres-forts.')) return;
    await api('DELETE', `/api/modeles/${b.dataset.pdel}`); toast('Modèle supprimé'); again();
  }));
  box.querySelectorAll('[data-pprev]').forEach((b) => b.addEventListener('click', () => previewDoc(`/api/modeles/preset/${b.dataset.pprev}/apercu.pdf`, 'Aperçu du modèle')));
  box.querySelector('#pnew').addEventListener('click', async () => { const title = prompt('Titre du document (ex. Livret d\'accueil) :'); if (!title) return; const r = await api('POST', '/api/modeles', { title, action: 'ack', body: '' }); openEditor(r.id); });
  box.querySelector('#pimp').addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    const r = await fetch(`/api/modeles/import?title=${encodeURIComponent(f.name.replace(/\.(docx|pdf)$/i, ''))}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
    const j = await r.json().catch(() => ({})); if (!r.ok) { toast(j.error || 'Import impossible'); return; }
    toast('Document importé : cochez-le pour l\'envoyer après la signature'); again();
  });
  onSubmit(box.querySelector('#pcf'), async (d) => {
    const ids = [...box.querySelectorAll('[data-pt]:checked')].map((c) => Number(c.dataset.pt));
    for (const c of box.querySelectorAll('[data-pp]:checked')) ids.push((await api('POST', '/api/modeles', { preset: c.dataset.pp })).id);
    await api('PUT', '/api/contrats/parcours', { mutuelle_avant: Boolean(d.mutuelle_avant), docs: ids });
    toast('Parcours enregistré : il s\'applique aux prochains contrats'); again();
  });
}

async function viewContrats(v) {
  const [list, opt] = await Promise.all([api('GET', '/api/contrats'), api('GET', '/api/contrats/options')]);
  v.innerHTML = `<h1>Contrats et avenants</h1>${modeEmploi('contrats', ['<strong>Choisissez le type</strong> : CDI, CDD (un motif est obligatoire), apprentissage, stage ou avenant.',
      '<strong>Remplissez</strong> : ZotRH reprend la fiche du salarié et la convention collective, et signale ce qui manque.',
      '<strong>Envoyez</strong> le contrat à signer dans le coffre-fort du salarié : la signature électronique est horodatée.',
      'Pour une embauche, le parcours vous rappelle la DPAE, la mutuelle et la visite médicale.'])}
    <div class="card"><h2>Contrats en cours</h2>
      ${list.map((c) => `<div class="absent"><span><strong>${pn(c)}</strong> — ${esc(c.label)} ${CT_STATUS[c.status]}${c.applied_at ? ' <span class="pill ok">appliqué à la fiche</span>' : ''}
          <small class="muted" style="display:block">effet le ${fr(c.effective_date)} · créé le ${fr(c.created_at)}${c.employer_signed_at ? ` · signé employeur le ${fr(c.employer_signed_at)}` : ''}${c.status === 'sent' ? (c.first_viewed_at ? ' · ouvert par le salarié' : ' · pas encore ouvert par le salarié') : ''}${c.signed_at ? ` · signé salarié le ${fr(c.signed_at)}` : ''}</small>
          ${c.alerts.map((a) => `<small class="warn-t" style="display:block;white-space:normal">${ICO.alert} ${esc(a)}</small>`).join('')}
          ${c.steps ? `<div class="psteps">${c.steps.map((st) => `<span class="pstep ${st.state}" title="${esc(st.detail)}">${PSTEP_ICON[st.state]} ${esc(st.label)}<small>${esc(st.detail)}</small></span>`).join('')}</div>` : ''}</span>
        <span class="row">${c.status === 'draft' ? (c.officiel ? `<button class="ghost small" data-cprev="${c.id}">Fiche de préparation</button><button class="ghost small" data-cedit="${c.id}">Modifier</button><label class="ghost-file"><input type="file" hidden accept="application/pdf,image/jpeg,image/png" data-coff="${c.id}"><span class="btnlike small">Déposer le document signé</span></label>`
          : `<button class="ghost small" data-cprev="${c.id}">Aperçu</button><button class="ghost small" data-cedit="${c.id}">Modifier</button>${c.waiting_mutuelle ? `<button class="ghost small" data-cforce="${c.id}">Envoyer sans attendre la mutuelle</button>` : `<button class="small" data-csend="${c.id}">Signer et envoyer</button>`}`) : `<button class="ghost small" data-cdoc="${c.document_id}">PDF</button>${c.kind === 'stage' ? `<button class="ghost small" data-catt="${c.id}">Attestation de fin de stage</button>` : ''}`}
          ${c.steps?.some((st) => st.key === 'dpae') ? `<button type="button" class="ghost small" data-cdpae="${c.employee_id}">DPAE</button>` : ''}
          ${c.alternance && c.steps?.find((st) => st.key === 'cfa')?.state === 'a_faire' ? `<label class="ghost-file"><input type="file" hidden accept="application/pdf,image/jpeg,image/png" data-ccfa="${c.id}"><span class="btnlike ghost small">Déposer la convention du CFA</span></label>` : ''}
          ${c.status !== 'signed' ? `<button class="ghost small" data-cdel="${c.id}">Annuler</button>` : ''}</span></div>`).join('') || '<p class="muted">Aucun contrat rédigé dans ZotRH pour le moment.</p>'}</div>
    <div class="card"><h2>${CT_EDIT ? 'Modifier le projet' : 'Rédiger un contrat ou un avenant'}</h2>
      <div class="grid"><label>Salarié<select id="cemp" ${CT_EDIT ? 'disabled' : ''}><option value="">— Choisir —</option><option value="new">＋ Nouveau salarié (fiche créée avec le contrat)</option>${opt.employees.map((e) => `<option value="${e.id}">${pn(e)} (${CONTRACTS[e.contract_type]})</option>`).join('')}</select></label>
        <label>Document<select id="ckind" ${CT_EDIT ? 'disabled' : ''}>${Object.entries(opt.kinds).map(([k, x]) => `<option value="${k}">${esc(x.label)}</option>`).join('')}</select></label></div>
      <div id="cnew" class="grid" hidden><label>Prénom<input id="cnfirst" maxlength="60"></label><label>Nom<input id="cnlast" maxlength="60"></label>
        <label>E-mail personnel (facultatif)<input id="cnmail" type="email" maxlength="120" placeholder="pour lui envoyer son invitation"></label></div>
      <p class="small muted">Nouvel embauché : choisissez « Nouveau salarié », sa fiche est créée et remplie à partir du contrat, et un lien d'invitation est prêt à lui transmettre. Pensez à la déclaration préalable à l'embauche (DPAE) sur net-entreprises avant le premier jour.
        Contrat d'apprentissage : formulaire officiel (Cerfa) transmis à l'OPCO ; convention de stage : fournie par l'établissement. Une fois signés, déposez-les dans le coffre-fort.</p>
      <form id="cform"></form></div>
    <div class="card" id="pcfg"></div>`;
  parcoursCard($('#pcfg'), () => viewContrats(v));
  const emp = $('#cemp'), kind = $('#ckind'), form = $('#cform');
  const draw = async () => {
    const isNew = emp.value === 'new';
    $('#cnew').hidden = !isNew;
    if (!emp.value) { form.innerHTML = '<p class="muted small">Choisissez un salarié.</p>'; return; }
    if (isNew && kind.value === 'avenant') { form.innerHTML = '<p class="muted small">Un avenant concerne un salarié déjà présent : choisissez un contrat.</p>'; return; }
    const o = await api('GET', isNew ? '/api/contrats/options' : `/api/contrats/options?employee_id=${emp.value}`);
    const p = CT_EDIT ? { ...CT_EDIT.data, salaire: CT_EDIT.data.salaire_cents != null ? CT_EDIT.data.salaire_cents / 100 : '' } : (o.prefill || { heures: 35, categorie: 'employe', date_fin: '', renouvellements_precedents: 0 });
    const k = kind.value;
    const f = (name, label, attrs = '', val = p[name] ?? '') => `<label>${label}<input name="${name}" value="${esc(val)}" ${attrs}></label>`;
    const sel = (name, label, opts, val = p[name]) => `<label>${label}<select name="${name}">${Object.entries(opts).map(([key, l]) => `<option value="${key}" ${String(val) === key ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
    const cb = (name, label) => `<label class="row small"><input type="checkbox" name="${name}" ${p[name] ? 'checked' : ''} style="width:auto"> ${label}</label>`;
    const sites = Object.fromEntries([['', '— Autre lieu —'], ...o.sites.map((x) => [String(x.id), x.name])]);
    const ident = `<h3>Le salarié</h3><div class="grid">${sel('civilite', 'Civilité', { '': '—', Mme: 'Madame', M: 'Monsieur' })}${f('naissance', 'Date de naissance', 'type="date"')}${f('lieu_naissance', 'Lieu de naissance')}${f('nationalite', 'Nationalité')}${f('adresse', 'Adresse', 'maxlength="200"')}${f('signataire', 'Signataire pour l\'employeur', 'placeholder="ex. Camille Admin, gérante"')}</div>`;
    if (k === 'avenant') {
      form.innerHTML = `${ident}<h3>L'avenant</h3><div class="grid">${sel('avenant_type', 'Objet', o.avenants)}${f('date_effet', 'Date d\'effet', 'type="date" required')}${f('motif_libre', 'Motif (facultatif)')}</div>
        <div class="grid" id="cav"></div><button type="submit">${CT_EDIT ? 'Enregistrer le projet' : 'Créer le projet'}</button>`;
      const av = () => {
        const t = form.avenant_type.value;
        $('#cav').innerHTML = {
          remuneration: f('salaire', 'Nouveau salaire brut mensuel (€)', 'type="number" step="0.01" required'),
          duree: f('heures', 'Nouvelle durée hebdomadaire (h)', 'type="number" step="0.25" required') + f('repartition', 'Répartition entre les jours (obligatoire à temps partiel)') + f('salaire', 'Nouveau salaire brut mensuel (€)', 'type="number" step="0.01"'),
          poste: f('poste', 'Nouveau poste', 'required') + f('classification', 'Classification (grille de la convention)') + sel('categorie', 'Catégorie', { '': '—', ...o.categories }) + f('salaire', 'Nouveau salaire brut mensuel (€)', 'type="number" step="0.01"'),
          lieu: sel('site_id', 'Site', sites) + f('lieu', 'Nouveau lieu de travail', 'required'),
          cdi_transfo: f('salaire', 'Nouveau salaire brut mensuel (€, facultatif)', 'type="number" step="0.01"') + '<p class="small muted">Ancienneté conservée depuis le début du CDD, pas de période d\'essai, pas d\'indemnité de fin de contrat.</p>',
          teletravail: f('jours_teletravail', 'Jours de télétravail', 'placeholder="ex. le mercredi et le vendredi"') + f('lieu_teletravail', 'Lieu', 'placeholder="Domicile"'),
          renouvellement: f('date_fin', 'Nouvelle date de fin', `type="date" required`, '') + `<p class="small muted">Fin actuelle : ${fr(o.prefill.date_fin) || '—'} · renouvellements déjà faits dans ZotRH : ${o.prefill.renouvellements_precedents}. Le renouvellement doit être signé avant le terme.</p>`,
        }[t];
        form.querySelector('[name=site_id]')?.addEventListener('change', (ev) => { const s = o.sites.find((x) => String(x.id) === ev.target.value); if (s) form.lieu.value = `${s.name}${s.address ? `, ${s.address}` : ''}`; });
      };
      form.avenant_type.addEventListener('change', av); av();
    } else if (o.kinds[k].officiel) {
      const st = k === 'stage';
      form.innerHTML = `<div class="alert info">Ce contrat s'établit sur le <strong>${esc(o.kinds[k].officiel)}</strong>. ZotRH vérifie les règles, calcule ${st ? 'la gratification minimale' : 'le salaire minimum légal'} et prépare une fiche avec toutes les informations à reporter. Une fois le document officiel signé, déposez-le ici : il rejoint le coffre-fort et la fiche du salarié est mise à jour.</div>
        ${ident}<h3>${st ? 'Le stage' : 'Le contrat'}</h3><div class="grid">${f('date_debut', 'Date de début', 'type="date" required')}${f('date_fin', 'Date de fin', 'type="date" required')}${f('poste', st ? 'Missions' : 'Poste', 'required')}
          ${sel('site_id', 'Site', sites, String(p.site_id ?? ''))}${f('heures', st ? 'Présence (h par semaine)' : 'Heures par semaine (formation comprise)', 'type="number" step="0.25"', p.heures || 35)}
          ${k === 'professionnalisation' ? sel('pro_nature', 'Nature', { cdd: 'CDD', cdi: 'CDI' }) : ''}</div>
        ${st ? `<h3>L'école et le tutorat</h3><div class="grid">${f('ecole', 'Établissement d\'enseignement', 'required')}${f('formation', 'Formation suivie')}${f('referent', 'Enseignant référent')}${f('tuteur', 'Tuteur dans l\'entreprise', 'required')}
            ${f('gratif_horaire', 'Gratification (€ par heure de présence)', `inputmode="decimal" placeholder="minimum ${o.hourly_cap ? (o.hourly_cap * 0.15).toFixed(2).replace('.', ',') : '4,50'} € si plus de 2 mois"`)}</div>`
          : `<h3>La formation</h3><div class="grid">${f('diplome', k === 'apprentissage' ? 'Diplôme ou titre préparé' : 'Qualification visée', 'required')}${f('niveau', 'Niveau', 'placeholder="ex. 5 (BTS)"')}
            ${f('organisme', k === 'apprentissage' ? 'Centre de formation (CFA)' : 'Organisme de formation', 'required')}${f('uai', 'N° UAI du CFA')}${f('heures_formation', 'Heures de formation', 'type="number"')}
            ${f('formation_debut', 'Début de la formation', 'type="date"')}${f('formation_fin', 'Fin de la formation', 'type="date"')}
            ${f('tuteur', k === 'apprentissage' ? 'Maître d\'apprentissage' : 'Tuteur', 'required')}${f('tuteur_fonction', 'Sa fonction')}</div>
            <h3>Rémunération</h3><div class="grid">${k === 'apprentissage' ? sel('annee', 'Année d\'exécution', { 1: '1re année', 2: '2e année', 3: '3e année' }, String(p.annee || 1)) : ''}
            ${f('salaire', 'Salaire brut mensuel (€)', 'type="number" step="0.01" required')}</div>
            ${k === 'professionnalisation' ? cb('bac_pro', 'Titulaire d\'un bac professionnel ou d\'un titre de niveau 4 ou plus') : ''}`}
        <p class="small muted" id="cmin"></p>
        <div id="cwarn"></div><button type="submit">${CT_EDIT ? 'Enregistrer' : 'Vérifier et préparer'}</button>`;
      form.querySelector('[name=site_id]').addEventListener('change', (ev) => { const s2 = o.sites.find((x) => String(x.id) === ev.target.value); if (s2 && form.lieu) form.lieu.value = s2.name; });
    } else {
      form.innerHTML = `${ident}<h3>Le poste</h3><div class="grid">${f('date_debut', 'Date d\'embauche', 'type="date" required')}${f('poste', 'Poste', 'required')}${f('classification', 'Classification (grille de la convention)', 'placeholder="ex. Employé, palier 3"')}${sel('categorie', 'Catégorie', o.categories)}
          ${sel('site_id', 'Site', sites, String(p.site_id ?? ''))}${f('lieu', 'Lieu de travail')}${f('mobilite', 'Clause de mobilité : zone (facultatif)', 'placeholder="ex. sites de La Réunion"')}</div>
        <label>Principales missions (facultatif)<textarea name="missions" rows="2" maxlength="1500">${esc(p.missions || '')}</textarea></label>
        ${k === 'cdd' ? `<h3>Le CDD</h3><div class="grid">${sel('motif', 'Motif', { '': '— Choisir —', ...o.motifs })}${f('motif_precision', 'Précision du motif', 'placeholder="ex. rentrée de janvier"')}${f('remplace_nom', 'Personne remplacée')}${f('remplace_qualification', 'Sa qualification')}
          ${sel('terme', 'Terme', { precis: 'Date de fin précise', imprecis: 'Terme imprécis (durée minimale)' })}${f('date_fin', 'Date de fin', 'type="date"')}${f('duree_min', 'Durée minimale (terme imprécis)', 'placeholder="ex. 3 mois"')}</div>${cb('renouvelable', 'Renouvelable')}` : ''}
        ${k === 'cdii' ? `<h3>Le travail intermittent</h3><div class="grid">${f('duree_annuelle', 'Durée annuelle minimale (heures)', 'type="number" required')}${f('periodes', 'Périodes travaillées et répartition des heures', 'required placeholder="ex. de septembre à juin, hors vacances scolaires"')}</div>` : ''}
        ${k === 'pec' ? `<h3>Le contrat aidé</h3><div class="grid">${sel('pec_nature', 'Nature', { cdd: 'CDD (6 mois minimum)', cdi: 'CDI' })}${f('date_fin', 'Date de fin (CDD)', 'type="date"')}
          ${sel('prescripteur', 'Prescripteur', { '': '— Choisir —', ...o.prescripteurs })}${f('convention_num', 'N° de la demande d\'aide')}${f('tuteur', 'Tuteur', 'required')}
          <label style="grid-column:1/-1">Actions d'accompagnement et de formation<input name="actions" value="${esc(p.actions || '')}" maxlength="600"></label></div>` : ''}
        <h3>Temps de travail et rémunération</h3><div class="grid">${f('heures', 'Heures par semaine', 'type="number" step="0.25" required')}${f('repartition', 'Horaires / répartition (obligatoire à temps partiel)')}${f('salaire', 'Salaire brut mensuel (€)', 'type="number" step="0.01" required')}${f('avantages', 'Primes et avantages (facultatif)')}
          ${f('essai', 'Période d\'essai', 'type="number" min="0"')}${sel('essai_unite', 'Unité', { jours: 'jours', semaines: 'semaines', mois: 'mois' }, p.essai_unite || (k === 'cdd' ? 'jours' : 'mois'))}</div>
        ${k === 'cdi' ? cb('essai_renouvelable', 'Période d\'essai renouvelable (si la convention le permet)') : ''}
        <p class="small muted" id="cessai"></p>
        <h3>Protection sociale et clauses</h3><div class="grid">${f('retraite', 'Caisse de retraite complémentaire (nom et adresse)')}${f('prevoyance', 'Organisme de prévoyance (nom et adresse)')}</div>
        ${cb('confidentialite', 'Clause de confidentialité')}${cb('exclusivite', 'Clause d\'exclusivité (temps plein uniquement)')}
        <div id="cwarn"></div><button type="submit">${CT_EDIT ? 'Enregistrer le projet' : 'Créer le projet'}</button>`;
      const hint = () => {
        if (k !== 'cdd') { $('#cessai').textContent = `Durée maximale de l'essai initial : ${o.essai_cdi[form.categorie.value]} mois pour cette catégorie (loi) ; la convention collective peut prévoir moins.`; return; }
        const a = form.date_debut.value, b = form.date_fin.value;
        if (!a || !b) { $('#cessai').textContent = 'CDD : 1 jour d\'essai par semaine de contrat, 2 semaines maximum jusqu\'à 6 mois, 1 mois au-delà.'; return; }
        const days = Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
        $('#cessai').textContent = `Ce CDD dure ${days} jours : période d'essai de ${days <= 183 ? Math.min(14, Math.floor(days / 7)) + ' jours' : '1 mois'} maximum.`;
      };
      form.addEventListener('input', hint); hint();
      form.querySelector('[name=site_id]').addEventListener('change', (ev) => { const s = o.sites.find((x) => String(x.id) === ev.target.value); if (s) form.lieu.value = `${s.name}${s.address ? `, ${s.address}` : ''}`; });
    }
  };
  if (CT_EDIT) { emp.value = CT_EDIT.employee_id; kind.value = CT_EDIT.kind; }
  else if (CT_PRESEL) { emp.value = String(CT_PRESEL); CT_PRESEL = null; }
  emp.addEventListener('change', draw); kind.addEventListener('change', draw); draw();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const data = {};
    for (const el of form.elements) if (el.name) data[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      const r = CT_EDIT ? await api('PUT', `/api/contrats/${CT_EDIT.id}`, { data })
        : await api('POST', '/api/contrats', emp.value === 'new' ? { new_employee: { first_name: $('#cnfirst').value, last_name: $('#cnlast').value, email: $('#cnmail').value }, kind: kind.value, data }
          : { employee_id: Number(emp.value), kind: kind.value, data });
      CT_EDIT = null;
      if (r.invite_url && r.invite_emailed) toast(`Invitation envoyée par e-mail à ${$('#cnmail').value}`);
      if (r.invite_url) inviteDialog(r.invite_url, $('#cnfirst').value, $('#cnmail').value);
      if (r.info?.pct) toast(`Préparé. Minimum légal : ${r.info.pct} % du SMIC${r.info.min_cents ? `, soit ${euros(r.info.min_cents)}` : ''}`);
      if (r.warnings?.length) alert(`Projet enregistré. Points à vérifier :\n\n- ${r.warnings.join('\n- ')}`);
      else if (!r.info?.pct) toast('Projet enregistré : vérifiez l\'aperçu puis signez');
      viewContrats(v);
    } catch (e) {
      const box = form.querySelector('#cwarn') || form.insertBefore(Object.assign(document.createElement('div'), { id: 'cwarn' }), btn);
      box.innerHTML = `<div class="alert high"><strong>À corriger avant d'enregistrer :</strong><ul>${e.message.split(' · ').map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
      box.scrollIntoView({ block: 'center' });
    } finally { btn.disabled = false; }
  });
  v.querySelectorAll('[data-cprev]').forEach((b) => b.addEventListener('click', () => download(`/api/contrats/${b.dataset.cprev}/preview.pdf`, 'projet-contrat.pdf').catch((e) => toast(e.message))));
  v.querySelectorAll('[data-coff]').forEach((inp) => inp.addEventListener('change', async () => {
    const file = inp.files[0]; if (!file) return;
    try { const res = await fetch(`/api/contrats/${inp.dataset.coff}/officiel`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file }); if (!res.ok) throw new Error((await res.json()).error); toast('Document signé déposé : fiche du salarié mise à jour à la date de début'); viewContrats(v); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-catt]').forEach((b) => b.addEventListener('click', async () => {
    const h = prompt('Durée effective du stage, en heures de présence :'); if (!h) return;
    const g = prompt('Montant total de la gratification versée, en euros (vide si aucune) :', '');
    try { const r = await api('POST', `/api/contrats/${b.dataset.catt}/attestation-stage`, { heures_effectives: h, gratification_totale: g }); toast('Attestation déposée dans le coffre-fort du stagiaire'); download(`/api/documents/${r.document_id}/file`, 'attestation-stage.pdf'); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-cdoc]').forEach((b) => b.addEventListener('click', () => download(`/api/documents/${b.dataset.cdoc}/file`, 'contrat.pdf').catch((e) => toast(e.message))));
  v.querySelectorAll('[data-cedit]').forEach((b) => b.addEventListener('click', async () => { CT_EDIT = await api('GET', `/api/contrats/${b.dataset.cedit}`); viewContrats(v); }));
  v.querySelectorAll('[data-cdel]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Annuler ce contrat ? S\'il a été envoyé, il sera retiré du coffre-fort du salarié.')) return;
    try { await api('DELETE', `/api/contrats/${b.dataset.cdel}`); viewContrats(v); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-csend]').forEach((b) => b.addEventListener('click', () => {
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Signer pour l'employeur</h2>
      <p class="small">Le document est signé électroniquement au nom de l'employeur, puis déposé dans le coffre-fort du salarié, qui est invité à le lire et à le signer. Vérifiez l'aperçu avant de signer.</p>
      <form id="csg"><label>Recopiez « Lu et approuvé »<input name="mention" required autocomplete="off" placeholder="Lu et approuvé" spellcheck="false"></label>
      <p class="small muted">Fait le <strong>${new Date().toLocaleDateString('fr-FR', { timeZone: 'Indian/Reunion' })}</strong> : la date est ajoutée automatiquement.</p>
      <label>Mon mot de passe ZotRH<input type="password" name="password" required autocomplete="current-password"></label>
      <div class="row"><button type="submit">Signer et envoyer</button><button type="button" class="ghost" id="cx">Annuler</button></div></form></div>`;
    document.body.appendChild(box);
    box.querySelector('#cx').addEventListener('click', () => box.remove());
    onSubmit(box.querySelector('#csg'), async (d) => {
      const r = await api('POST', `/api/contrats/${b.dataset.csend}/send`, d); box.remove();
      if (r.waiting_mutuelle) alert(`Contrat signé pour l'employeur.\n\nIl partira automatiquement dans le coffre-fort du salarié dès qu'il aura fait son choix de mutuelle (adhésion ou dispense)${r.has_account ? '' : ", ce qu'il pourra faire une fois son accès créé avec le lien d'invitation"}.`);
      else toast('Envoyé au salarié pour signature');
      viewContrats(v);
    });
  }));
  v.querySelectorAll('[data-cforce]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm("Envoyer le contrat maintenant, sans attendre le choix de mutuelle du salarié ?")) return;
    const pw = prompt('Votre mot de passe ZotRH, pour confirmer :'); if (!pw) return;
    try { await api('POST', `/api/contrats/${b.dataset.cforce}/send`, { password: pw, sans_mutuelle: true }); toast('Contrat envoyé au salarié'); viewContrats(v); } catch (e) { toast(e.message); }
  }));
  v.querySelectorAll('[data-cdpae]').forEach((b) => b.addEventListener('click', () => dpaeDialog(Number(b.dataset.cdpae), () => viewContrats(v))));
  v.querySelectorAll('[data-ccfa]').forEach((inp) => inp.addEventListener('change', async () => {
    const file = inp.files[0]; if (!file) return;
    try { const res = await fetch(`/api/contrats/${inp.dataset.ccfa}/cfa`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file }); if (!res.ok) throw new Error((await res.json()).error); toast('Convention du CFA rangée dans « Alternance »'); viewContrats(v); } catch (e) { toast(e.message); }
  }));
}

/* ---------- Registre unique du personnel ---------- */
async function viewRegistre(v) {
  const r = await api('GET', '/api/registre');
  const row = (x, stage) => `<tr><td class="num">${x.ordre}</td><td><strong>${esc(x.nom)}</strong>${x.nom_usage ? ` (${esc(x.nom_usage)})` : ''} ${esc(x.prenoms)}
        ${x.missing.length ? `<small class="warn-t" style="display:block;white-space:normal">À compléter : ${esc(x.missing.join(', '))}</small>` : ''}${x.alerts.map((a) => `<small class="warn-t" style="display:block;white-space:normal">${ICO.alert} ${esc(a)}</small>`).join('')}
        <button class="ghost small" data-reg="${x.id}" data-name="${esc(x.prenoms)} ${esc(x.nom)}" data-stage="${stage ? 1 : ''}" style="margin-top:4px">Compléter</button></td><td>${esc(x.nationalite) || '—'}</td><td>${fr(x.naissance) || '—'}</td><td>${esc(x.sexe) || '—'}</td>
      <td>${esc(x.emploi)}${!stage && x.qualification ? `<small class="muted" style="display:block">${esc(x.qualification)}</small>` : ''}</td><td>${fr(x.entree)}</td><td>${fr(x.sortie) || '—'}</td>
      <td>${stage ? `${esc(x.tuteur) || '—'}<small class="muted" style="display:block">${esc(x.lieu)}</small>` : `${esc(x.contrat)}${x.titre ? `<small class="muted" style="display:block">${esc(x.titre)}${x.titre_expire ? `, fin ${fr(x.titre_expire)}` : ''}</small>` : ''}`}</td>
</tr>`;
  v.innerHTML = `<h1>Registre unique du personnel</h1>
    <div class="card"><p class="small">Tenu automatiquement à partir des fiches : chaque embauche est inscrite dans l'ordre chronologique, les stagiaires dans une partie distincte. Les salariés partis restent inscrits 5 ans après leur départ.
      Le registre doit pouvoir être présenté à l'inspection du travail et aux représentants du personnel.</p>
      <div class="row">${r.missing ? `<span class="pill bad">${r.missing} inscription(s) à compléter</span>` : '<span class="pill ok">registre complet</span>'}
        <button type="button" id="regpdf">Télécharger (PDF)</button><a href="/api/registre?format=csv" class="btnlike ghost">Exporter (CSV)</a></div></div>
    <div class="card"><h2>Salariés (${r.salaries.length})</h2><div class="table-wrap"><table><thead><tr><th class="num">N°</th><th>Nom et prénoms</th><th>Nationalité</th><th>Naissance</th><th>Sexe</th><th>Emploi et qualification</th><th>Entrée</th><th>Sortie</th><th>Contrat, titre de travail</th></tr></thead>
      <tbody>${r.salaries.map((x) => row(x, false)).join('')}</tbody></table></div></div>
    <div class="card"><h2>Stagiaires (${r.stagiaires.length})</h2>${r.stagiaires.length ? `<div class="table-wrap"><table><thead><tr><th class="num">N°</th><th>Nom et prénoms</th><th>Nationalité</th><th>Naissance</th><th>Sexe</th><th>Missions</th><th>Début</th><th>Fin</th><th>Tuteur, lieu</th></tr></thead>
      <tbody>${r.stagiaires.map((x) => row(x, true)).join('')}</tbody></table></div>` : '<p class="muted small">Aucun stagiaire inscrit.</p>'}</div>`;
  $('#regpdf').addEventListener('click', () => download('/api/registre?format=pdf', 'registre-du-personnel.pdf').catch((e) => toast(e.message)));
  v.querySelectorAll('[data-reg]').forEach((b) => b.addEventListener('click', async () => {
    const d = await api('GET', `/api/employees/${b.dataset.reg}/registre`);
    const x = [...r.salaries, ...r.stagiaires].find((y) => String(y.id) === b.dataset.reg);
    const box = document.createElement('div'); box.className = 'overlay';
    box.innerHTML = `<div class="card dialog"><h2>Registre : ${esc(b.dataset.name)}</h2><form id="regf" class="grid">
      <label>Nationalité<select name="zone">${Object.entries(r.zones).map(([k, l]) => `<option value="${k}" ${d.zone === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}<option value="" ${d.zone ? '' : 'selected'}>— Non renseignée —</option></select></label>
      <label>Précision (pays)<input name="nationalite" value="${esc(d.nationalite || '')}" maxlength="60" placeholder="ex. Malgache"></label>
      <label>Sexe<select name="sexe"><option value="">—</option>${['Femme', 'Homme'].map((s) => `<option ${(d.sexe || x.sexe) === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label>Date de naissance<input type="date" name="birth_date" value="${esc(x.naissance || '')}"></label>
      <label class="regt">Titre de travail (type)<input name="titre_type" value="${esc(d.titre_type || '')}" placeholder="ex. carte de séjour pluriannuelle"></label>
      <label class="regt">Numéro<input name="titre_numero" value="${esc(d.titre_numero || '')}" maxlength="40"></label>
      <label class="regt">Expire le<input type="date" name="titre_expire" value="${esc(d.titre_expire || '')}"></label>
      ${b.dataset.stage ? `<label>Tuteur du stage<input name="tuteur" value="${esc(d.tuteur || '')}" maxlength="120"></label>` : `<label>Mis à disposition par (intérim, groupement)<input name="mise_a_disposition" value="${esc(d.mise_a_disposition || '')}" maxlength="120"></label>`}
      <p class="small muted" style="grid-column:1/-1">Emploi, qualification, dates et contrat viennent de la fiche du salarié et de ses contrats. Ces informations sont chiffrées.</p>
      <div class="row" style="grid-column:1/-1"><button type="submit">Enregistrer</button><button type="button" class="ghost" id="cx">Fermer</button></div></form></div>`;
    document.body.appendChild(box);
    const f = box.querySelector('#regf');
    const toggle = () => box.querySelectorAll('.regt').forEach((l) => { l.hidden = f.zone.value !== 'AUTRE'; });
    f.zone.addEventListener('change', toggle); toggle();
    box.querySelector('#cx').addEventListener('click', () => box.remove());
    onSubmit(f, async (data) => { await api('PUT', `/api/employees/${b.dataset.reg}/registre`, data); box.remove(); toast('Registre mis à jour'); viewRegistre(v); });
  }));
}

/** Exceptions individuelles aux règles de temps de travail (cases à cocher par salarié). */
async function timeExceptions(box) {
  const x = await api('GET', '/api/time-rules/exceptions');
  const OT = { pay: 'Payées', rcc: 'En repos' }, PM = { free: 'Planning libre', validation: 'Validation' };
  const PR = { approval: 'Demande', inform: 'Information' };
  const ST = { own: 'Bloqué', validate: 'Signalé', all: 'Libre' };
  const cols = [
    x.overtime_both ? ['overtime', 'Heures sup', OT, (e) => e.overtime_mode_override || x.overtime_mode] : null,
    x.punch_both ? ['punch', 'Pointage', PM, (e) => e.punch_mode_override || x.punch_mode] : null,
    ['proposal', 'Créneau ajouté', PR, (e) => e.proposal_mode_override || x.proposal_mode],
    ['site', 'Autre site', ST, (e) => e.punch_site_override || (e.punch_anysite ? 'all' : x.punch_other_site)],
  ].filter(Boolean);
  const fixed = [!x.overtime_both && `heures sup ${OT[x.overtime_mode].toLowerCase()}`, !x.punch_both && `pointage en ${PM[x.punch_mode].toLowerCase()}`].filter(Boolean);
  box.innerHTML = `<h2>Règles par salarié</h2>
    <p class="small">Chaque salarié suit la règle choisie dans sa ligne : par exemple, un commercial n'a pas forcément les mêmes règles qu'un salarié de bureau.${fixed.length ? ` Pour tout le monde : ${fixed.join(', ')} (modifiable dans « Temps de travail » ci-dessus).` : ''}</p>
    <div class="table-wrap"><table class="rules"><thead><tr><th>Salarié</th>${cols.map(([k, l, opts]) => `<th>${esc(l)}<select data-all="${k}" class="mini" aria-label="Appliquer à tous"><option value="">Appliquer à tous…</option>${Object.entries(opts).map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select></th>`).join('')}</tr></thead><tbody>
    ${x.employees.map((e) => `<tr data-id="${e.id}"><td><strong>${pn(e)}</strong>${e.job_title ? `<small class="muted" style="display:block">${esc(e.job_title)}</small>` : ''}</td>
      ${cols.map(([k, , opts, cur]) => `<td><select data-k="${k}">${Object.entries(opts).map(([v, t]) => `<option value="${v}" ${String(cur(e)) === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length + 1}" class="muted">Aucun salarié.</td></tr>`}</tbody></table></div>
    <p class="small muted rules-legend">${x.overtime_both ? '<span><strong>Heures sup</strong> : payées sur le bulletin, ou récupérées en repos.</span>' : ''}${x.punch_both ? '<span><strong>Pointage</strong> : planning libre (validé en fin de mois) ou validation de chaque écart.</span>' : ''}
      <span><strong>Créneau ajouté</strong> : demande d'accord au responsable, ou simple information.</span>
      <span><strong>Autre site</strong> : badgeage bloqué hors de ses sites, signalé au responsable, ou libre partout.</span></p>
    <button type="button" id="excsave">Enregistrer les règles par salarié</button>
    ${x.overtime_both ? '<p class="notice">Le compteur de repos d\'un salarié passé en « récupérées en repos » démarre le jour du changement. Les heures déjà payées ne sont pas reprises.</p>' : ''}`;
  box.querySelectorAll('[data-all]').forEach((s) => s.addEventListener('change', () => {
    if (!s.value) return;
    box.querySelectorAll(`select[data-k="${s.dataset.all}"]`).forEach((x2) => { x2.value = s.value; });
    s.value = '';
  }));
  box.querySelector('#excsave').addEventListener('click', async () => {
    const rows = [...box.querySelectorAll('tr[data-id]')].map((tr) => {
      const r = { id: Number(tr.dataset.id) };
      tr.querySelectorAll('select[data-k]').forEach((s) => { r[s.dataset.k] = s.value; });
      return r;
    });
    try { await api('PUT', '/api/time-rules/exceptions', { rows }); toast('Règles par salarié enregistrées'); timeExceptions(box); } catch (e) { toast(e.message); }
  });
}

/* ---------- Planning fixe ou modulable ---------- */
const WEEKDAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
/** Durée en années lisible : « 10 mois », « 2 ans et 3 mois ». */
function durYears(y) {
  const m = Math.round(Number(y) * 12), a = Math.floor(m / 12), r = m % 12;
  return a ? `${a} an${a > 1 ? 's' : ''}${r ? ` et ${r} mois` : ''}` : `${r} mois`;
}
/** Résumé lisible d'une semaine type : « Lun. 08:00-12:00 · 13:00-17:00 ». */
function tplSummary(slots) {
  return [1, 2, 3, 4, 5, 6, 7].map((wd) => {
    const x = slots.filter((y) => y.weekday === wd);
    if (!x.length) return '';
    return `<div class="tpl-l"><span>${WEEKDAYS[wd - 1]}</span><span>${x.map((y) => `${y.start_time}–${y.end_time}`).join(' · ')}${x.some((y) => y.label) ? ` <small class="pill">${esc(x.find((y) => y.label).label)}</small>` : ''}</span></div>`;
  }).join('') || '<p class="muted small">Aucun créneau.</p>';
}
/** Grille de saisie d'une semaine type (2 créneaux par jour, pause). */
function tplGrid(slots) {
  const inp = (wd, k, f, x) => `<input type="time" aria-label="${WEEKDAYS[wd - 1]} ${k ? 'après-midi' : 'matin'} ${f === 'start_time' ? 'début' : 'fin'}" data-wd="${wd}" data-k="${k}" data-f="${f}" value="${esc(x[f] || '')}">`;
  const row = (wd) => { const d = slots.filter((y) => y.weekday === wd), a = d[0] || {}, p = d[1] || {};
    return `<div class="tplrow4 ${wd > 5 ? 'we' : ''}"><strong>${WEEKDAYS[wd - 1]}</strong>${inp(wd, 0, 'start_time', a)}${inp(wd, 0, 'end_time', a)}<span class="tpl-sep"></span>${inp(wd, 1, 'start_time', p)}${inp(wd, 1, 'end_time', p)}
      <input type="hidden" data-wd="${wd}" data-k="0" data-f="label" value="${esc(a.label || '')}"><input type="hidden" data-wd="${wd}" data-k="1" data-f="label" value="${esc(p.label || '')}"></div>`; };
  return `<div class="tplgrid"><div class="tplhead tplrow4"><span></span><small>Matin : début</small><small>fin</small><span class="tpl-sep"></span><small>Après-midi : début</small><small>fin</small></div>
    ${[1, 2, 3, 4, 5, 6, 7].map(row).join('')}</div>`;
}
function tplRead(box) {
  const slots = [];
  for (let wd = 1; wd <= 7; wd++) for (let k = 0; k < 2; k++) {
    const get = (f) => box.querySelector(`[data-wd="${wd}"][data-k="${k}"][data-f="${f}"]`)?.value || '';
    if (get('start_time') && get('end_time')) slots.push({ weekday: wd, start_time: get('start_time'), end_time: get('end_time'), break_minutes: 0, label: get('label') || null });
  }
  return slots;
}
/** Mon espace : ma semaine de travail habituelle (enregistrée directement par un administrateur ou responsable, proposée par un salarié). */
async function myWeekTemplate(box, v) {
  if (!box) return;
  const t = await api('GET', '/api/me/planning-template').catch(() => null);
  if (!t || t.none) { box.remove(); return; }
  const has = t.slots.length > 0;
  box.innerHTML = `<details ${has || t.pending ? '' : 'open'}><summary><strong>Ma semaine de travail</strong> <small class="muted">${has ? 'horaires habituels, reportés chaque semaine' : 'à renseigner : vos horaires habituels'}</small></summary>
    ${t.pending ? `<div class="alert medium">Semaine type envoyée le ${new Date(t.pending.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('fr-FR')}, en attente de validation par le service RH.<div class="tpl-sum">${tplSummary(t.pending.slots)}</div></div>` : ''}
    ${has ? `<div class="tpl-sum">${tplSummary(t.slots)}</div>` : ''}
    <p class="small muted">Indiquez vos horaires habituels, jour par jour (deux créneaux si vous coupez pour la pause déjeuner). Laissez vide un jour ou une demi-journée de repos. ${t.can_edit ? 'Ils sont reportés automatiquement sur les 8 prochaines semaines.' : 'Le service RH les valide, puis ils sont reportés automatiquement chaque semaine.'}</p>
    <div id="mytplg">${tplGrid(t.pending?.slots || t.slots)}</div>
    <div class="row" style="margin-top:10px"><button type="button" id="mytplsave">${t.can_edit ? 'Enregistrer ma semaine' : 'Envoyer au service RH'}</button><button type="button" class="ghost small" id="mytplcopy" title="Recopier les horaires du lundi sur mardi à vendredi">Même horaire du lundi au vendredi</button></div></details>`;
  $('#mytplcopy').addEventListener('click', () => {
    for (let k = 0; k < 2; k++) for (const f of ['start_time', 'end_time']) {
      const src = box.querySelector(`[data-wd="1"][data-k="${k}"][data-f="${f}"]`).value;
      for (let wd = 2; wd <= 5; wd++) box.querySelector(`[data-wd="${wd}"][data-k="${k}"][data-f="${f}"]`).value = src;
    }
  });
  $('#mytplsave').addEventListener('click', async () => {
    try {
      const r = await api('PUT', '/api/me/planning-template', { slots: tplRead($('#mytplg')) });
      toast(r.applied ? `Semaine enregistrée : ${r.generated} créneau(x) planifié(s)` : 'Semaine type envoyée au service RH');
      viewPlanning(v);
    } catch (e) { toast(e.message); }
  });
}
/** Administration : semaines types proposées par les salariés. */
async function tplRequests(box, v) {
  if (!box) return;
  const list = await api('GET', '/api/planning/requests').catch(() => []);
  if (!list.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="card"><h2>Semaines types à valider <span class="pill warn">${list.length}</span></h2>
    ${list.map((r) => `<div class="tpl-req"><div><strong>${esc(r.first_name)} ${esc(String(r.last_name).toUpperCase())}</strong><div class="tpl-sum">${tplSummary(r.slots)}</div></div>
      <div class="row"><button type="button" class="small" data-tra="${r.id}" data-a="approve">Valider</button><button type="button" class="ghost small" data-tra="${r.id}" data-a="reject">Refuser</button></div></div>`).join('')}</div>`;
  box.querySelectorAll('[data-tra]').forEach((b) => b.addEventListener('click', async () => {
    try { const r = await api('POST', `/api/planning/requests/${b.dataset.tra}/${b.dataset.a}`); toast(b.dataset.a === 'approve' ? `Semaine type validée : ${r.generated} créneau(x) planifié(s)` : 'Demande refusée'); viewPlanning(v); } catch (e) { toast(e.message); }
  }));
}
/** Import des horaires d'équipe : tableau copié depuis Excel, aperçu, puis semaine type pour chacun. */
function importHoraires(box, v) {
  box.innerHTML = `<h3>Importer les horaires de l'équipe</h3>
    <p class="small">Dans Excel, sélectionnez le tableau <strong>avec ses lignes d'en-tête</strong> (« Nom & Prénom », « Horaires », « Formation »…), copiez-le (Cmd + C) et collez-le ici (Cmd + V). ZotRH reconnaît les horaires (« 8h00 - 12h00 / 13h00 - 17h00 »), les demi-journées de repos (« Repos mardi après-midi ») et le jour de formation. Vous voyez le résultat avant d'enregistrer.</p>
    <textarea id="ihtxt" rows="8" placeholder="Collez ici le tableau copié depuis Excel"></textarea>
    <div class="row"><button type="button" id="ihprev">Voir le résultat</button></div><div id="ihres"></div>`;
  let last = null;
  const show = (r) => {
    const ok = r.rows.filter((x) => x.status === 'ok');
    $('#ihres').innerHTML = `<p class="small"><strong>${ok.length}</strong> personne(s) reconnue(s) sur ${r.rows.length}.${r.rows.length - ok.length ? ' Les autres ne sont pas modifiées : vérifiez le nom sur leur fiche salarié.' : ''}</p>
      <div class="table-wrap"><table><thead><tr><th>Personne</th><th>Semaine type lue</th><th>Remarques</th></tr></thead><tbody>
      ${r.rows.map((x) => `<tr><td><strong>${esc(x.name)}</strong>${x.status === 'ok' ? '' : ` <span class="pill warn">${esc(x.status)}</span>`}${x.formation && x.formation !== '-' ? `<small class="muted" style="display:block">formation : ${esc(x.formation)}</small>` : ''}</td>
        <td class="small">${tplSummary(x.slots)}</td><td class="small">${x.notes.map(esc).join('<br>') || '<span class="muted">—</span>'}</td></tr>`).join('')}</tbody></table></div>
      <p class="small muted">Le jour de formation garde les horaires habituels, notés « Formation » : c'est du temps de travail. Un repos « alterné » n'est pas reporté : ajustez ces semaines dans le planning.</p>
      <label class="exc-item"><input type="checkbox" id="ihcontacts" checked> Mettre aussi à jour le téléphone et l'e-mail professionnels des fiches</label>
      <div class="row"><label style="margin:0">Applicable à partir du<input type="date" id="ihfrom" value="${today()}"></label><button type="button" id="ihapply" ${ok.length ? '' : 'disabled'}>Enregistrer ${ok.length} semaine(s) type</button></div>`;
    $('#ihapply')?.addEventListener('click', async () => {
      if (!confirm(`Enregistrer la semaine type de ${ok.length} personne(s) ? Leurs 8 prochaines semaines seront planifiées (les jours déjà modifiés à la main restent inchangés).`)) return;
      try { const a = await api('POST', '/api/planning/import-text', { text: last, apply: true, contacts: $('#ihcontacts').checked, from: $('#ihfrom').value }); toast(`${a.applied} semaine(s) type enregistrée(s)${a.contacts ? `, ${a.contacts} fiche(s) mise(s) à jour` : ''}`); viewPlanning(v); } catch (e) { toast(e.message); }
    });
  };
  $('#ihprev').addEventListener('click', async () => {
    last = $('#ihtxt').value;
    try { show(await api('POST', '/api/planning/import-text', { text: last })); } catch (e) { $('#ihres').innerHTML = `<div class="alert high">${esc(e.message)}</div>`; }
  });
}
async function planningTypes(box, v) {
  const [list, sites] = await Promise.all([api('GET', '/api/planning/types'), api('GET', '/api/sites').catch(() => [])]);
  box.innerHTML = `<div class="card"><h2>Type de planning par salarié</h2>
    <p class="small">Cochez les salariés en <strong>planning fixe</strong> : leur semaine type se reporte automatiquement chaque semaine (8 semaines à l'avance, jours fériés exclus). Une modification ou une suppression ponctuelle reste une exception. Les autres sont en <strong>planning modulable</strong>, construit semaine par semaine.</p>
    <div class="exc-cols"><fieldset class="exc"><legend>Planning fixe</legend>${list.map((e) => `<label class="exc-item"><input type="checkbox" data-fixe="${e.id}" ${e.planning_type === 'fixe' ? 'checked' : ''}>
      <span>${pn(e)}${e.planning_type === 'fixe' ? ` <small class="${e.template_slots ? 'muted' : 'warn-t'}">${e.template_slots ? `${e.template_slots} créneau(x) par semaine` : 'semaine type à saisir'}</small>` : ''}</span>
      ${e.planning_type === 'fixe' ? `<button type="button" class="ghost small" data-tpl="${e.id}" data-name="${pn(e)}">Semaine type</button>` : ''}</label>`).join('')}</fieldset></div>
    <div class="row"><button type="button" id="ptsave">Enregistrer les types de planning</button>${ME.user.role === 'admin' ? '<button type="button" class="ghost" id="ihbtn">Importer les horaires depuis Excel</button>' : ''}</div><div id="tplbox"></div></div>`;
  box.querySelector('#ihbtn')?.addEventListener('click', () => { importHoraires($('#tplbox'), v); $('#tplbox').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  box.querySelector('#ptsave').addEventListener('click', async () => {
    const fixe = [...box.querySelectorAll('[data-fixe]')].filter((c) => c.checked).map((c) => Number(c.dataset.fixe));
    if (list.some((e) => e.planning_type === 'fixe' && !fixe.includes(e.id)) && !confirm('Les salariés décochés repassent en planning modulable : leurs créneaux à venir générés depuis la semaine type seront retirés. Continuer ?')) return;
    try { await api('PUT', '/api/planning/types', { fixe }); toast('Types de planning enregistrés'); viewPlanning(v); } catch (e) { toast(e.message); }
  });
  box.querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', async () => {
    const t = await api('GET', `/api/planning/template/${b.dataset.tpl}`);
    const at = (wd, k, d = '') => t.slots.filter((x) => x.weekday === wd)[k] || d;
    const row = (wd, k) => { const x = at(wd, k, null) || {}; return `<div class="tplrow"><span>${k ? '<small class="muted">2e créneau</small>' : `<strong>${WEEKDAYS[wd - 1]}</strong>`}</span>
      <input type="time" data-wd="${wd}" data-k="${k}" data-f="start_time" value="${esc(x.start_time || '')}"><input type="time" data-wd="${wd}" data-k="${k}" data-f="end_time" value="${esc(x.end_time || '')}">
      <input type="number" min="0" max="240" placeholder="pause (min)" data-wd="${wd}" data-k="${k}" data-f="break_minutes" value="${x.break_minutes ?? ''}">
      <select data-wd="${wd}" data-k="${k}" data-f="site_id"><option value="">—</option>${sites.map((s2) => `<option value="${s2.id}" ${x.site_id === s2.id ? 'selected' : ''}>${esc(s2.name)}</option>`).join('')}</select></div>`; };
    $('#tplbox').innerHTML = `<h3>Semaine type de ${esc(b.dataset.name)}</h3><p class="small muted">Laissez vide un jour non travaillé. Le 2e créneau sert aux journées en deux temps (ex. 8 h-12 h puis 13 h-16 h). Les heures se reportent sur les 8 prochaines semaines ; les jours déjà modifiés à la main restent inchangés.</p>
      <div class="tplhead"><span></span><small>Début</small><small>Fin</small><small>Pause</small><small>Site</small></div>
      ${[1, 2, 3, 4, 5, 6, 7].map((wd) => row(wd, 0) + row(wd, 1)).join('')}
      <div class="row"><label style="margin:0">Applicable à partir du<input type="date" id="tplfrom" value="${today()}"></label><button type="button" id="tplsave">Enregistrer la semaine type</button></div>`;
    $('#tplbox').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('#tplsave').addEventListener('click', async () => {
      const slots = [];
      for (let wd = 1; wd <= 7; wd++) for (let k = 0; k < 2; k++) {
        const get = (f) => $(`#tplbox [data-wd="${wd}"][data-k="${k}"][data-f="${f}"]`).value;
        if (get('start_time') && get('end_time')) slots.push({ weekday: wd, start_time: get('start_time'), end_time: get('end_time'), break_minutes: get('break_minutes') || 0, site_id: get('site_id') || null });
      }
      try { const r = await api('PUT', `/api/planning/template/${b.dataset.tpl}`, { slots, from: $('#tplfrom').value }); toast(`Semaine type enregistrée : ${r.generated} créneau(x) planifié(s)`); viewPlanning(v); } catch (e) { toast(e.message); }
    });
  }));
}

// ---------- Scanner un justificatif avec l'appareil photo (téléphone) ----------
// Sur chaque dépôt qui accepte une photo ou un PDF, un bouton « Scanner » ouvre l'appareil photo : une ou
// plusieurs pages, nettoyées comme un scan (niveaux de gris, contraste), réunies en un seul PDF qui remplace
// le fichier du champ (le dépôt continue comme d'habitude).
async function scanPage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
    const k = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const cx = cv.getContext('2d'); cx.drawImage(img, 0, 0, w, h);
    const d = cx.getImageData(0, 0, w, h), px = d.data;
    // Niveaux : le 2e et le 98e centile de luminosité deviennent noir et blanc (papier blanc, texte net)
    const hist = new Uint32Array(256);
    for (let i = 0; i < px.length; i += 4) hist[(px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) | 0]++;
    const n = w * h; let lo = 0, hi = 255, acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02) { lo = v; break; } }
    acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.02) { hi = v; break; } }
    const span = Math.max(40, hi - lo);
    for (let i = 0; i < px.length; i += 4) {
      const y = px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
      const v = Math.max(0, Math.min(255, ((y - lo) / span) * 255));
      px[i] = px[i + 1] = px[i + 2] = v;
    }
    cx.putImageData(d, 0, 0);
    const blob = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', 0.82));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), w, h, preview: cv.toDataURL('image/jpeg', 0.4) };
  } finally { URL.revokeObjectURL(url); }
}
/** PDF minimal : une page A4 par image JPEG, image centrée et ajustée. */
function jpegsToPdf(pages) {
  const enc = new TextEncoder(), parts = [], offsets = [];
  let len = 0; const add = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
  const obj = (id, body, stream) => { offsets[id] = len; add(`${id} 0 obj\n${body}\n`); if (stream) { add('stream\n'); add(stream); add('\nendstream\n'); } add('endobj\n'); };
  add('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const W = 595.28, H = 841.89, n = pages.length;
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] >>`);
  pages.forEach((p, i) => {
    const pg = 3 + i * 3, im = pg + 1, ct = pg + 2;
    const s = Math.min((W - 40) / p.w, (H - 40) / p.h), dw = p.w * s, dh = p.h * s;
    const draw = enc.encode(`q ${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${((W - dw) / 2).toFixed(2)} ${((H - dh) / 2).toFixed(2)} cm /Im0 Do Q`);
    obj(pg, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${ct} 0 R >>`);
    obj(im, `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>`, p.bytes);
    obj(ct, `<< /Length ${draw.length} >>`, draw);
  });
  const total = 3 + n * 3, xref = len;
  add(`xref\n0 ${total}\n0000000000 65535 f \n${Array.from({ length: total - 1 }, (_, i) => `${String(offsets[i + 1]).padStart(10, '0')} 00000 n \n`).join('')}`);
  add(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}
function scanDialog(target) {
  const pages = [];
  const dlg = document.createElement('dialog'); dlg.className = 'scan-dlg';
  const cam = document.createElement('input'); cam.type = 'file'; cam.accept = 'image/*'; cam.capture = 'environment'; cam.hidden = true;
  const draw = () => {
    dlg.innerHTML = `<h2>Scanner un document</h2>
      <p class="small muted">${pages.length ? `${pages.length} page(s). Ajoutez une page ou terminez : un PDF est créé.` : 'Posez le document à plat, bien éclairé, et prenez-le en photo.'}</p>
      <div class="scan-pages">${pages.map((p, i) => `<figure><img src="${p.preview}" alt="Page ${i + 1}"><button type="button" class="ghost small" data-sdel="${i}">Retirer</button></figure>`).join('')}</div>
      <div class="row"><button type="button" id="scadd">${pages.length ? 'Ajouter une page' : 'Prendre la photo'}</button>${pages.length ? '<button type="button" id="scok">Terminer</button>' : ''}<button type="button" class="ghost" id="scx">Annuler</button></div>`;
    dlg.querySelector('#scadd').onclick = () => cam.click();
    dlg.querySelector('#scx').onclick = () => { dlg.close(); dlg.remove(); };
    dlg.querySelectorAll('[data-sdel]').forEach((b) => { b.onclick = () => { pages.splice(Number(b.dataset.sdel), 1); draw(); }; });
    const ok = dlg.querySelector('#scok');
    if (ok) ok.onclick = () => {
      const file = new File([jpegsToPdf(pages)], `scan-${new Date().toISOString().slice(0, 10)}.pdf`, { type: 'application/pdf' });
      try { const dt = new DataTransfer(); dt.items.add(file); target.files = dt.files; } catch { toast('Votre navigateur ne permet pas le scan : choisissez une photo.'); return; }
      target.dispatchEvent(new Event('change', { bubbles: true }));
      dlg.close(); dlg.remove(); toast(`Document scanné (${pages.length} page${pages.length > 1 ? 's' : ''})`);
    };
  };
  cam.addEventListener('change', async () => {
    const f = cam.files[0]; cam.value = ''; if (!f) return;
    try { pages.push(await scanPage(f)); } catch { toast('Photo illisible, réessayez'); }
    draw();
  });
  dlg.appendChild(cam); document.body.append(dlg, cam); draw(); dlg.showModal(); cam.click();
}
/** Ajoute « Scanner » à côté des dépôts de justificatifs (photo ou PDF acceptés), sur téléphone et tablette. */
function addScanButtons(root = document) {
  if (!matchMedia('(pointer: coarse)').matches || typeof DataTransfer === 'undefined') return;
  root.querySelectorAll('input[type="file"]:not([data-scan])').forEach((inp) => {
    const acc = inp.accept || '';
    if (!/pdf/.test(acc) || !/image/.test(acc) || inp.multiple) return;
    inp.dataset.scan = '1';
    const b = document.createElement('button'); b.type = 'button'; b.className = 'ghost small scan-btn'; b.textContent = 'Scanner';
    b.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); scanDialog(inp); });
    const host = inp.hidden ? inp.closest('label') || inp : inp;
    host.after(b);
  });
}
new MutationObserver(() => addScanButtons()).observe(document.documentElement, { childList: true, subtree: true });
