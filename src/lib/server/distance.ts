import { zipLocation } from './geocode';
import { roadMilesBetween } from '@/lib/distance';

/** Estimated road miles between two U.S. ZIP codes, or null if either is unknown (server-side, authoritative for pricing). */
export const zipRoadMiles = (fromZip: unknown, toZip: unknown) => roadMilesBetween(String(fromZip || ''), String(toZip || ''), zipLocation);
