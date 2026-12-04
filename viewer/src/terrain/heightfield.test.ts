import { describe, expect, it } from 'vitest';

import type { Arena, Manifest } from '../bundle/types';
import { displayY } from './heightRule';
import { Heightfield, interpolateCell, triangleIndices } from './heightfield';

function makeArena(size: number, mpp: number, elevation: number[], mask: number[]): Arena {
  const manifest = { size_px: size, meters_per_pixel: mpp } as Manifest;
  return {
    manifest,
    elevation: Float32Array.from(elevation),
    mask: Uint8Array.from(mask),
  };
}

/** Deterministic pseudo-random numbers for repeatable tests. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function randomArena(size: number, mpp: number, seed: number): Arena {
  const rand = rng(seed);
  const elevation: number[] = [];
  const mask: number[] = [];
  for (let i = 0; i < size * size; i++) {
    const nodata = rand() < 0.1;
    elevation.push(nodata ? Number.NaN : -10 + rand() * 11);
    mask.push(nodata ? 0 : rand() < 0.7 ? 1 : 2);
  }
  return makeArena(size, mpp, elevation, mask);
}

describe('interpolateCell', () => {
  it('hits the corners', () => {
    expect(interpolateCell(1, 2, 3, 4, 0, 0)).toBe(1);
    expect(interpolateCell(1, 2, 3, 4, 1, 0)).toBe(2);
    expect(interpolateCell(1, 2, 3, 4, 0, 1)).toBe(3);
    expect(interpolateCell(1, 2, 3, 4, 1, 1)).toBe(4);
  });

  it('is continuous across the SW-NE diagonal', () => {
    for (let t = 0; t <= 1; t += 0.125) {
      const a = interpolateCell(0, 5, -3, 9, t, 1 - t);
      const b = interpolateCell(0, 5, -3, 9, t + 1e-9, 1 - t + 1e-9);
      expect(b).toBeCloseTo(a, 6);
    }
  });
});

describe('triangleIndices', () => {
  it('makes two upward-facing triangles per cell with the SW-NE diagonal', () => {
    const size = 3;
    const idx = triangleIndices(size);
    expect(idx.length).toBe(2 * 2 * 6);
    // First cell: NW=0, NE=1, SW=3, SE=4.
    expect(Array.from(idx.slice(0, 6))).toEqual([0, 3, 1, 3, 4, 1]);
    const hf = new Heightfield(makeArena(size, 2, Array(9).fill(-1), Array(9).fill(1)));
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map((i) => {
        const p = hf.pixelToWorld(Math.floor((i ?? 0) / size), (i ?? 0) % size);
        return [p.x, 0, p.z] as const;
      });
      if (!a || !b || !c) throw new Error('bad index');
      const e1 = [b[0] - a[0], b[2] - a[2]] as const;
      const e2 = [c[0] - a[0], c[2] - a[2]] as const;
      // y component of e1 x e2 in a (x, y, z) right-handed frame.
      const ny = e1[1] * e2[0] - e1[0] * e2[1];
      expect(ny).toBeGreaterThan(0);
    }
  });
});

describe('Heightfield', () => {
  const tide = 0.1;

  it('maps pixel centers to world and back', () => {
    const hf = new Heightfield(randomArena(4, 2, 1));
    expect(hf.pixelToWorld(0, 0)).toEqual({ x: -3, z: -3 });
    expect(hf.pixelToWorld(3, 3)).toEqual({ x: 3, z: 3 });
    expect(hf.worldToGrid(-3, -3)).toEqual({ col: 0, row: 0 });
    expect(hf.extent).toBe(3);
  });

  it('applies the rule at pixel centers', () => {
    const arena = randomArena(6, 4, 2);
    const hf = new Heightfield(arena);
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 6; c++) {
        const { x, z } = hf.pixelToWorld(r, c);
        const i = r * 6 + c;
        const expected = displayY(arena.elevation[i] ?? 0, arena.mask[i] ?? 0, tide, 2);
        expect(hf.displayHeightAt(x, z, tide, 2)).toBeCloseTo(expected, 5);
      }
    }
  });

  it('matches the rendered mesh: corner rule, then the mesh triangle', () => {
    const size = 8;
    const arena = randomArena(size, 4, 3);
    const hf = new Heightfield(arena);
    const idx = triangleIndices(size);
    const verts = Array.from({ length: size * size }, (_, i) => {
      const { x, z } = hf.pixelToWorld(Math.floor(i / size), i % size);
      return { x, z, y: displayY(arena.elevation[i] ?? 0, arena.mask[i] ?? 0, tide, 1.5) };
    });
    const rand = rng(9);
    for (let n = 0; n < 500; n++) {
      const x = (rand() * 2 - 1) * hf.extent;
      const z = (rand() * 2 - 1) * hf.extent;
      let meshY: number | null = null;
      for (let t = 0; t < idx.length && meshY === null; t += 3) {
        const a = verts[idx[t] ?? 0];
        const b = verts[idx[t + 1] ?? 0];
        const c = verts[idx[t + 2] ?? 0];
        if (!a || !b || !c) throw new Error('bad index');
        const det = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
        const w1 = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / det;
        const w2 = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / det;
        const w3 = 1 - w1 - w2;
        if (w1 >= -1e-9 && w2 >= -1e-9 && w3 >= -1e-9) {
          meshY = w1 * a.y + w2 * b.y + w3 * c.y;
        }
      }
      expect(meshY).not.toBeNull();
      expect(hf.displayHeightAt(x, z, tide, 1.5)).toBeCloseTo(meshY ?? Number.NaN, 4);
    }
  });

  it('reports an upward normal matching the surface slope', () => {
    const hf = new Heightfield(randomArena(8, 2, 4));
    const rand = rng(5);
    for (let n = 0; n < 100; n++) {
      // Stay inside one triangle so finite differences see one plane.
      const x = (rand() * 2 - 1) * (hf.extent - 1);
      const z = (rand() * 2 - 1) * (hf.extent - 1);
      const [nx, ny, nz] = hf.normalAt(x, z, tide, 1);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 9);
      expect(ny).toBeGreaterThan(0);
      const h = 1e-4;
      const y0 = hf.displayHeightAt(x, z, tide, 1);
      const sameTriangle = (dx: number, dz: number): boolean => {
        const g0 = hf.worldToGrid(x, z);
        const g1 = hf.worldToGrid(x + dx, z + dz);
        const side = (g: { col: number; row: number }): boolean =>
          g.col - Math.floor(g.col) + (g.row - Math.floor(g.row)) <= 1;
        return (
          Math.floor(g0.col) === Math.floor(g1.col) &&
          Math.floor(g0.row) === Math.floor(g1.row) &&
          side(g0) === side(g1)
        );
      };
      if (sameTriangle(h, 0) && sameTriangle(0, h)) {
        const dydx = (hf.displayHeightAt(x + h, z, tide, 1) - y0) / h;
        const dydz = (hf.displayHeightAt(x, z + h, tide, 1) - y0) / h;
        expect(-nx / ny).toBeCloseTo(dydx, 3);
        expect(-nz / ny).toBeCloseTo(dydz, 3);
      }
    }
  });

  it('returns raw elevation only where all corners have data', () => {
    const elevation = Array<number>(16).fill(-1);
    const mask = Array<number>(16).fill(1);
    elevation[15] = Number.NaN; // pixel (3, 3), the SE corner
    mask[15] = 0;
    const hf = new Heightfield(makeArena(4, 2, elevation, mask));
    expect(hf.rawElevationAt(-3, -3)).toBe(-1);
    expect(hf.rawElevationAt(2, 2)).toBeNull();
    expect(hf.maskAt(3, 3)).toBe(0);
    expect(hf.maskAt(-3, -3)).toBe(1);
  });

  it('clamps positions to the walkable square', () => {
    const hf = new Heightfield(randomArena(4, 2, 6));
    expect(hf.clampToArena(100, -100, 0.5)).toEqual({ x: 2.5, z: -2.5 });
    expect(Number.isFinite(hf.displayHeightAt(1e6, 1e6, tide, 1))).toBe(true);
  });
});
