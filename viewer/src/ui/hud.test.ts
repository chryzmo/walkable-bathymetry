import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { decodeArena } from '../bundle/load';
import type { Manifest } from '../bundle/types';
import { Heightfield } from '../terrain/heightfield';
import { describePoint } from './hud';

const DIR = fileURLToPath(new URL('../../../arenas/_synthetic', import.meta.url));
const manifest = JSON.parse(readFileSync(`${DIR}/manifest.json`, 'utf8')) as Manifest;
const arena = decodeArena(
  manifest,
  new Uint8Array(readFileSync(`${DIR}/height.png`)),
  new Uint8Array(readFileSync(`${DIR}/mask.png`)),
);
const hf = new Heightfield(arena);
const at = (x: number, z: number, tide = 0) =>
  describePoint(manifest, hf, { x, z, tide, flying: false });

describe('describePoint on the synthetic arena', () => {
  it('reports the arena center position', () => {
    // The origin is the projected center, so (0, 0) is the manifest center.
    expect(at(0, 0).position).toBe('41.00000°, -71.00000°');
  });

  it('reports depth and measured bottom on open bottom', () => {
    const d = at(0, 100);
    expect(d.quality).toBe('Measured');
    expect(d.depth).toMatch(/^\d+\.\d\d m$/);
    expect(d.elevation).toMatch(/m NAVD88$/);
  });

  it('reports dry shelf on the west plateau', () => {
    const d = at(-490, 0);
    expect(d.quality).toBe('Dry at this tide');
    expect(d.depth).toBe('—');
  });

  it('reports interpolated bottom in the east half of the bowl', () => {
    expect(at(-100, -200).quality).toBe('Interpolated');
  });

  it('reports no data in the large hole', () => {
    const d = at(325, -360);
    expect(d.quality).toBe('No data');
    expect(d.elevation).toBe('—');
  });
});
