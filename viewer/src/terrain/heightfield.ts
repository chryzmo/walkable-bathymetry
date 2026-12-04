// CPU copy of the terrain surface, matching what the GPU draws.
//
// The mesh has one vertex per pixel center.  Each cell between four pixel
// centers is split along the SW-NE diagonal into triangles (NW, SW, NE) and
// (SW, SE, NE).  The GPU applies the display-height rule at the vertices and
// interpolates linearly across each triangle, so this class does the same:
// rule first, then interpolate.  See AGENTS.md.

import { MASK_NODATA, type Arena } from '../bundle/types';
import { displayY } from './heightRule';

/**
 * Height at (u, v) in a cell, from its four corner heights.
 * ``u`` runs east and ``v`` runs south, both 0..1 from the NW corner.
 */
export function interpolateCell(
  nw: number,
  ne: number,
  sw: number,
  se: number,
  u: number,
  v: number,
): number {
  if (u + v <= 1) {
    return nw + u * (ne - nw) + v * (sw - nw);
  }
  return se + (1 - u) * (sw - se) + (1 - v) * (ne - se);
}

/** Index buffer for a size x size vertex grid, using the fixed triangulation. */
export function triangleIndices(size: number): Uint32Array {
  const cells = size - 1;
  const out = new Uint32Array(cells * cells * 6);
  let k = 0;
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const nw = r * size + c;
      const ne = nw + 1;
      const sw = nw + size;
      const se = sw + 1;
      out[k++] = nw;
      out[k++] = sw;
      out[k++] = ne;
      out[k++] = sw;
      out[k++] = se;
      out[k++] = ne;
    }
  }
  return out;
}

export interface GridPoint {
  /** Fractional column; 0 is the center of the westernmost pixel. */
  col: number;
  /** Fractional row; 0 is the center of the northernmost pixel. */
  row: number;
}

export class Heightfield {
  readonly size: number;
  readonly metersPerPixel: number;
  /** World x/z of the outermost pixel centers: the walkable square is ±extent. */
  readonly extent: number;
  private readonly elevation: Float32Array;
  private readonly mask: Uint8Array;

  constructor(arena: Arena) {
    this.size = arena.manifest.size_px;
    this.metersPerPixel = arena.manifest.meters_per_pixel;
    this.extent = ((this.size - 1) / 2) * this.metersPerPixel;
    this.elevation = arena.elevation;
    this.mask = arena.mask;
  }

  /** World position of a pixel center.  North is -z. */
  pixelToWorld(row: number, col: number): { x: number; z: number } {
    const half = this.size / 2;
    return {
      x: (col + 0.5 - half) * this.metersPerPixel,
      z: (row + 0.5 - half) * this.metersPerPixel,
    };
  }

  /** Grid coordinates of a world position, clamped to the walkable square. */
  worldToGrid(x: number, z: number): GridPoint {
    const half = this.size / 2;
    const max = this.size - 1;
    return {
      col: clamp(x / this.metersPerPixel + half - 0.5, 0, max),
      row: clamp(z / this.metersPerPixel + half - 0.5, 0, max),
    };
  }

  clampToArena(x: number, z: number, margin = 0): { x: number; z: number } {
    const limit = this.extent - margin;
    return { x: clamp(x, -limit, limit), z: clamp(z, -limit, limit) };
  }

  elevationAtPixel(row: number, col: number): number {
    return this.elevation[row * this.size + col] ?? Number.NaN;
  }

  maskAtPixel(row: number, col: number): number {
    return this.mask[row * this.size + col] ?? MASK_NODATA;
  }

  private displayAtPixel(row: number, col: number, tide: number, exaggeration: number): number {
    const i = row * this.size + col;
    return displayY(this.elevation[i] ?? 0, this.mask[i] ?? MASK_NODATA, tide, exaggeration);
  }

  private cell(p: GridPoint): { r: number; c: number; u: number; v: number } {
    const r = Math.min(Math.floor(p.row), this.size - 2);
    const c = Math.min(Math.floor(p.col), this.size - 2);
    return { r, c, u: p.col - c, v: p.row - r };
  }

  /** Ground height the player stands on: the same surface the GPU draws. */
  displayHeightAt(x: number, z: number, tide: number, exaggeration: number): number {
    const { r, c, u, v } = this.cell(this.worldToGrid(x, z));
    return interpolateCell(
      this.displayAtPixel(r, c, tide, exaggeration),
      this.displayAtPixel(r, c + 1, tide, exaggeration),
      this.displayAtPixel(r + 1, c, tide, exaggeration),
      this.displayAtPixel(r + 1, c + 1, tide, exaggeration),
      u,
      v,
    );
  }

  /** Upward unit normal of the displayed triangle under (x, z). */
  normalAt(x: number, z: number, tide: number, exaggeration: number): [number, number, number] {
    const { r, c, u, v } = this.cell(this.worldToGrid(x, z));
    const d = this.metersPerPixel;
    const nw = this.displayAtPixel(r, c, tide, exaggeration);
    const ne = this.displayAtPixel(r, c + 1, tide, exaggeration);
    const sw = this.displayAtPixel(r + 1, c, tide, exaggeration);
    const se = this.displayAtPixel(r + 1, c + 1, tide, exaggeration);
    // Slopes along +x (east) and +z (south) on the triangle under the point.
    const [dydx, dydz] =
      u + v <= 1 ? [(ne - nw) / d, (sw - nw) / d] : [(se - sw) / d, (se - ne) / d];
    const len = Math.hypot(dydx, 1, dydz);
    return [-dydx / len, 1 / len, -dydz / len];
  }

  /** True elevation (m NAVD88) under (x, z), or null where a corner has no data. */
  rawElevationAt(x: number, z: number): number | null {
    const { r, c, u, v } = this.cell(this.worldToGrid(x, z));
    const corners = [
      this.elevationAtPixel(r, c),
      this.elevationAtPixel(r, c + 1),
      this.elevationAtPixel(r + 1, c),
      this.elevationAtPixel(r + 1, c + 1),
    ] as const;
    if (corners.some(Number.isNaN)) {
      return null;
    }
    return interpolateCell(...corners, u, v);
  }

  /** Mask value of the pixel nearest (x, z). */
  maskAt(x: number, z: number): number {
    const p = this.worldToGrid(x, z);
    return this.maskAtPixel(Math.round(p.row), Math.round(p.col));
  }
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(Math.max(value, lo), hi);
}
