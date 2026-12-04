import { describe, expect, it } from 'vitest';

import { utmToLatLon, zoneFromCrs } from './utm';

// Reference values from pyproj (EPSG:269xx -> EPSG:4269).
const REFERENCE: [number, number, number, number, number][] = [
  [19, 305046.0, 4594674.0, 41.47998308, -71.335020567],
  [19, 286554.0, 4586334.0, 41.400227281, -71.553357044],
  [19, 500000.0, 4500000.0, 40.650856517, -69.0],
  [19, 700123.4, 4900000.0, 44.225750398, -66.494392682],
  [11, 390683.0, 3732844.7, 33.730000054, -118.180000148],
];

describe('utmToLatLon', () => {
  it.each(REFERENCE)('zone %i (%f, %f)', (zone, e, n, lat, lon) => {
    const p = utmToLatLon(zone, e, n);
    // 1e-6 degrees is about 0.1 m.
    expect(Math.abs(p.lat - lat)).toBeLessThan(1e-6);
    expect(Math.abs(p.lon - lon)).toBeLessThan(1e-6);
  });
});

describe('zoneFromCrs', () => {
  it('reads NAD83 UTM zones', () => {
    expect(zoneFromCrs('EPSG:26919')).toBe(19);
    expect(zoneFromCrs('EPSG:26911')).toBe(11);
  });

  it('rejects anything else', () => {
    expect(() => zoneFromCrs('EPSG:4326')).toThrow();
    expect(() => zoneFromCrs('EPSG:26924')).toThrow();
  });
});
