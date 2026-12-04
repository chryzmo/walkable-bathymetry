import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { encode } from 'fast-png';
import { describe, expect, it } from 'vitest';

import { BundleError, decodeArena } from './load';
import type { Manifest } from './types';

const ARENAS = fileURLToPath(new URL('../../../arenas', import.meta.url));

function readBundle(name: string): { manifest: Manifest; height: Uint8Array; mask: Uint8Array } {
  const dir = `${ARENAS}/${name}`;
  return {
    manifest: JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8')) as Manifest,
    height: new Uint8Array(readFileSync(`${dir}/height.png`)),
    mask: new Uint8Array(readFileSync(`${dir}/mask.png`)),
  };
}

describe.each(['_synthetic', 'newport-fort-adams'])('decodeArena(%s)', (name) => {
  const b = readBundle(name);
  const arena = decodeArena(b.manifest, b.height, b.mask);

  it('decodes every pixel', () => {
    const n = b.manifest.size_px ** 2;
    expect(arena.elevation.length).toBe(n);
    expect(arena.mask.length).toBe(n);
  });

  it('reproduces the manifest elevation range', () => {
    let min = Infinity;
    let max = -Infinity;
    for (const v of arena.elevation) {
      if (!Number.isNaN(v)) {
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
    }
    // Float32 storage: within a millimeter.
    expect(min).toBeCloseTo(b.manifest.elevation_range_m.min, 3);
    expect(max).toBeCloseTo(b.manifest.elevation_range_m.max, 3);
  });

  it('marks no-data pixels as NaN', () => {
    for (let i = 0; i < arena.mask.length; i++) {
      expect(Number.isNaN(arena.elevation[i])).toBe(arena.mask[i] === 0);
    }
  });
});

describe('decodeArena errors', () => {
  const manifest = {
    format_version: 1,
    size_px: 2,
    height_scale: 0.01,
    height_offset: -1,
  } as Manifest;
  const height16 = encode({
    width: 2,
    height: 2,
    depth: 16,
    channels: 1,
    data: Uint16Array.from([1, 2, 3, 0]),
  });
  const mask8 = (values: number[]): Uint8Array =>
    encode({ width: 2, height: 2, depth: 8, channels: 1, data: Uint8Array.from(values) });

  it('decodes a valid tiny bundle', () => {
    const arena = decodeArena(manifest, height16, mask8([1, 1, 2, 0]));
    expect(arena.elevation[0]).toBeCloseTo(-0.99, 5);
    expect(Number.isNaN(arena.elevation[3])).toBe(true);
  });

  it('rejects nodata disagreement', () => {
    expect(() => decodeArena(manifest, height16, mask8([1, 1, 1, 1]))).toThrow(/disagree/);
  });

  it('rejects an 8-bit height.png', () => {
    expect(() => decodeArena(manifest, mask8([1, 1, 1, 0]), mask8([1, 1, 1, 0]))).toThrow(
      BundleError,
    );
  });

  it('rejects other format versions', () => {
    expect(() =>
      decodeArena({ ...manifest, format_version: 2 }, height16, mask8([1, 1, 2, 0])),
    ).toThrow(/format_version/);
  });
});
