'use strict';
// Contrôle de présence sur site au moment du badgeage uniquement.
// Aucun suivi continu de position (recommandation CNIL).

const R = 6371000;
const rad = (x) => (x * Math.PI) / 180;

/** Distance en mètres entre deux points (formule de haversine). */
function distanceMeters(lat1, lng1, lat2, lng2) {
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Rapproche une position des sites de l'entreprise.
 * @returns {{site: object|null, distance: number|null, inZone: boolean}}
 */
function matchSite(position, sites) {
  if (!position || position.lat == null || position.lng == null || !sites.length) {
    return { site: null, distance: null, inZone: false };
  }
  let best = null;
  for (const s of sites) {
    const d = distanceMeters(position.lat, position.lng, s.lat, s.lng);
    if (!best || d < best.distance) best = { site: s, distance: d };
  }
  // La précision GPS du téléphone est ajoutée au rayon toléré (plafonnée à 100 m).
  const tolerance = best.site.radius_m + Math.min(position.accuracy || 0, 100);
  return { site: best.site, distance: Math.round(best.distance), inZone: best.distance <= tolerance };
}

/**
 * Adresse approximative d'une position (badgeage hors zone uniquement), via la Géoplateforme de l'État.
 * Renvoie null si le service ne répond pas. La position n'est envoyée qu'avec ses coordonnées, sans aucun nom.
 */
const REVERSE = process.env.REVERSE_GEOCODER_URL ? [process.env.REVERSE_GEOCODER_URL] : ['https://data.geopf.fr/geocodage/reverse', 'https://api-adresse.data.gouv.fr/reverse/'];
async function reverseGeocode(lat, lng) {
  for (const base of REVERSE) {
    try {
      const r = await fetch(`${base}?lat=${Number(lat).toFixed(5)}&lon=${Number(lng).toFixed(5)}&limit=1`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) continue;
      const j = await r.json();
      const label = j?.features?.[0]?.properties?.label;
      if (label) return String(label).slice(0, 200);
    } catch { /* service suivant */ }
  }
  return null;
}

module.exports = { distanceMeters, matchSite, reverseGeocode };
