// Zone de livraison ouverte : la ville-province de Kinshasa (une seule définition, pour le site ET le serveur).
// Kinshasa s'étend entre 4° et 5° Sud et entre 15° et 16°32' Est (Maluku, à l'est, est la plus grande commune) :
// boîte avec une petite marge. Limite connue : une boîte simple accepte aussi Brazzaville, de l'autre côté du fleuve.
export const KIN_ZONE = { minLat: -5.1, maxLat: -3.9, minLng: 15.05, maxLng: 16.6 };
export const OUT_OF_ZONE_MSG = 'Point hors de Kinshasa — livraison pas encore ouverte dans cette zone. Posez le point à Kinshasa.';
export function inKinshasa(lat, lng) {
  const a = Number(lat), b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && a >= KIN_ZONE.minLat && a <= KIN_ZONE.maxLat && b >= KIN_ZONE.minLng && b <= KIN_ZONE.maxLng;
}
