import zipCities from '@/data/zip-cities.json';
import zipCenters from '@/data/zip-latlng.json';
import canadianCenters from '@/data/canada-city-centers.json';
import { distanceBetween, geohashQueryBounds } from 'geofire-common';
import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';

const normalize = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\bsaint\b/g, 'st').replace(/[^a-z0-9]/g, '');
const cityZips = new Map<string, string>();
for (const [zip, label] of Object.entries(zipCities)) {
  const [name, region] = label.split('|');
  const key = `${region.toLowerCase()}/${normalize(name)}`;
  if (zip in zipCenters && !cityZips.has(key)) cityZips.set(key, zip);
}
/** A city's first ZIP code that has a location, however the city is written ("St. Louis", "Saint Louis"). */
export const cityZip = (region: string, city: string) => cityZips.get(`${region}/${normalize(city)}`) || '';
export function moverCityCenter(region: string, city: string, citySlug: string): [number, number] | null {
  return (canadianCenters as unknown as Record<string, [number, number]>)[`${region}/${citySlug}`] || (zipCenters as unknown as Record<string, [number, number]>)[cityZip(region, city)] || null;
}
/**
 * A provider's saved location comes from their device GPS and is often their home, so
 * public search never measures from it. Distances and radius checks use the centre of
 * the ~5 km grid cell it falls in: precise enough to pick a mover, too coarse to find a
 * house, however many points a caller measures from.
 */
const PUBLIC_CELL_DEG = 0.05;
/** Query radii grow by this much so a provider whose cell centre is in range is always fetched. */
export const PUBLIC_CELL_MARGIN_M = 6000;
const cellCentre = (value: number) => (Math.floor(value / PUBLIC_CELL_DEG) + 0.5) * PUBLIC_CELL_DEG;
export function publicProviderPoint(location: unknown): [number, number] | null {
  const point = location as {lat?: number; lng?: number} | undefined;
  if (typeof point?.lat !== 'number' || typeof point.lng !== 'number' || !Number.isFinite(point.lat) || !Number.isFinite(point.lng) || Math.abs(point.lat) > 90 || Math.abs(point.lng) > 180) return null;
  return [Math.max(-90, Math.min(90, cellCentre(point.lat))), Math.max(-180, Math.min(180, cellCentre(point.lng)))];
}
/** Miles from `center` to the provider's public grid cell (see above), never to their saved point. */
export function providerDistance(center: [number, number] | null, location: unknown) {
  const point = publicProviderPoint(location);
  return center && point ? distanceBetween(center, point) * 0.621371 : null;
}

export function providerServesCity(provider: Record<string, unknown>, region: string, city: string, center: [number, number] | null) {
  const distance = providerDistance(center, provider.location);
  return (Array.isArray(provider.serviceAreaCities) && provider.serviceAreaCities.includes(`${region}/${city}`)) || (distance !== null && distance <= 50);
}

/** Index-backed city coverage + nearby geohash ranges; the public cell distance removes range false positives. */
export async function cityProviderCandidates(db: Firestore, region: string, city: string, center: [number, number] | null) {
  const approved = db.collection('providers').where('status', '==', 'approved');
  const queries = [approved.where('serviceAreaCities', 'array-contains', `${region}/${city}`).get()];
  if (center) for (const [start, end] of geohashQueryBounds(center, 50 * 1609.344 + PUBLIC_CELL_MARGIN_M)) queries.push(approved.orderBy('geohash').startAt(start).endAt(end).get());
  const snapshots = await Promise.all(queries), docs = new Map<string, QueryDocumentSnapshot>();
  for (const snapshot of snapshots) for (const doc of snapshot.docs) docs.set(doc.id, doc);
  return [...docs.values()].filter(doc => providerServesCity(doc.data(), region, city, center));
}
