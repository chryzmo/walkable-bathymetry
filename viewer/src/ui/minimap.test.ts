import { describe, expect, it } from 'vitest';

import type { Manifest } from '../bundle/types';
import { minimapHeading, minimapPosition } from './minimap';

// Only the grid fields matter here.
const manifest = { size_px: 250, meters_per_pixel: 4 } as Manifest;

describe('minimapPosition', () => {
  it('puts the arena center in the middle of the map', () => {
    expect(minimapPosition(manifest, 0, 0)).toEqual({ u: 0.5, v: 0.5 });
  });

  it('puts north (-z) at the top and east (+x) at the right', () => {
    expect(minimapPosition(manifest, 0, -500)).toEqual({ u: 0.5, v: 0 });
    expect(minimapPosition(manifest, 500, 0)).toEqual({ u: 1, v: 0.5 });
  });

  it('puts the NW pixel center half a pixel in from the corner', () => {
    // The NW pixel center is at x = z = -(size_px - 1) / 2 * mpp.
    const p = minimapPosition(manifest, -498, -498);
    expect(p.u * 250).toBeCloseTo(0.5, 9);
    expect(p.v * 250).toBeCloseTo(0.5, 9);
  });
});

describe('minimapHeading', () => {
  it('points up at yaw 0 and turns left (counterclockwise) with positive yaw', () => {
    expect(minimapHeading(0)).toBeCloseTo(0);
    expect(minimapHeading(Math.PI / 2)).toBeCloseTo(-Math.PI / 2);
  });
});
