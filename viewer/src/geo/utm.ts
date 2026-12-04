// Inverse UTM (north zones) on the GRS80 ellipsoid, for NAD83 coordinates.
// Series from Snyder, "Map Projections: A Working Manual" (USGS PP 1395),
// pp. 63-64.  Accurate to well under a meter within a zone.

const A = 6378137.0;
const F = 1 / 298.257222101;
const K0 = 0.9996;
const FALSE_EASTING = 500000.0;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const E1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));

/** Zone number from a NAD83 UTM CRS string such as "EPSG:26919". */
export function zoneFromCrs(crs: string): number {
  const match = /^EPSG:269(\d\d)$/.exec(crs);
  const zone = match ? Number(match[1]) : Number.NaN;
  if (!(zone >= 1 && zone <= 23)) {
    throw new Error(`not a NAD83 UTM north zone: ${crs}`);
  }
  return zone;
}

/** Latitude and longitude (degrees, NAD83) of a UTM north coordinate. */
export function utmToLatLon(
  zone: number,
  easting: number,
  northing: number,
): { lat: number; lon: number } {
  const x = easting - FALSE_EASTING;
  const m = northing / K0;
  const mu = m / (A * (1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 * E2 * E2) / 256));
  const phi1 =
    mu +
    ((3 * E1) / 2 - (27 * E1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * E1 ** 2) / 16 - (55 * E1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * E1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * E1 ** 4) / 512) * Math.sin(8 * mu);

  const sin1 = Math.sin(phi1);
  const cos1 = Math.cos(phi1);
  const tan1 = Math.tan(phi1);
  const c1 = EP2 * cos1 * cos1;
  const t1 = tan1 * tan1;
  const n1 = A / Math.sqrt(1 - E2 * sin1 * sin1);
  const r1 = (A * (1 - E2)) / (1 - E2 * sin1 * sin1) ** 1.5;
  const d = x / (n1 * K0);

  const lat =
    phi1 -
    ((n1 * tan1) / r1) *
      ((d * d) / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * EP2) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * EP2 - 3 * c1 * c1) * d ** 6) / 720);
  const lon0 = ((zone * 6 - 183) * Math.PI) / 180;
  const lon =
    lon0 +
    (d -
      ((1 + 2 * t1 + c1) * d ** 3) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * EP2 + 24 * t1 * t1) * d ** 5) / 120) /
      cos1;
  return { lat: (lat * 180) / Math.PI, lon: (lon * 180) / Math.PI };
}
