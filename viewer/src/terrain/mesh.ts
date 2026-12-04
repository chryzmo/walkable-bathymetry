import * as THREE from 'three';

import { MASK_NODATA, type Arena } from '../bundle/types';
import {
  GROUND_AMBIENT,
  HORIZON_COLOR,
  SKY_AMBIENT,
  SUN_COLOR,
  SUN_DIRECTION,
  fogDistance,
} from '../scene/lighting';
import { triangleIndices, type Heightfield } from './heightfield';
import {
  terrainFragmentShader,
  terrainVertexShader,
  wallFragmentShader,
  wallVertexShader,
} from './shaders/terrain';

export const DEFAULT_CONTOUR_INTERVAL_M = 1;
const WALL_BASE_MARGIN_M = 2;

export interface TerrainOptions {
  tide: number;
  exaggeration: number;
  contourInterval?: number;
}

/**
 * Materials use three.js's default GLSL handling: shaders are compiled as
 * GLSL ES 3.00 (so texelFetch works) and gl_FragColor is mapped to the output.
 * Setting glslVersion to GLSL3 would remove that mapping.
 *
 * The arena terrain and its diorama walls.  Heights are computed on the GPU
 * from the height texture; ``setTide`` and ``setExaggeration`` only update
 * uniforms and never rebuild geometry.
 */
type TerrainUniforms = {
  heightTex: THREE.IUniform<THREE.DataTexture>;
  gridSize: THREE.IUniform<number>;
  tide: THREE.IUniform<number>;
  exaggeration: THREE.IUniform<number>;
  metersPerPixel: THREE.IUniform<number>;
  contourInterval: THREE.IUniform<number>;
  qualityOverlay: THREE.IUniform<number>;
  baseY: THREE.IUniform<number>;
  sunDirection: THREE.IUniform<THREE.Vector3>;
  sunColor: THREE.IUniform<THREE.Color>;
  skyColor: THREE.IUniform<THREE.Color>;
  groundColor: THREE.IUniform<THREE.Color>;
  fogColor: THREE.IUniform<THREE.Color>;
  fogDistance: THREE.IUniform<number>;
  detailStrength: THREE.IUniform<number>;
};

export class Terrain {
  readonly group = new THREE.Group();
  private readonly uniforms: TerrainUniforms;
  private readonly minElevation: number;
  private readonly disposables: { dispose(): void }[] = [];

  constructor(arena: Arena, heightfield: Heightfield, options: TerrainOptions) {
    const size = arena.manifest.size_px;
    this.minElevation = arena.manifest.elevation_range_m.min;

    const texture = heightTexture(arena);
    this.uniforms = {
      heightTex: { value: texture },
      gridSize: { value: size },
      tide: { value: options.tide },
      exaggeration: { value: options.exaggeration },
      metersPerPixel: { value: arena.manifest.meters_per_pixel },
      contourInterval: { value: options.contourInterval ?? DEFAULT_CONTOUR_INTERVAL_M },
      qualityOverlay: { value: 0 },
      baseY: { value: 0 },
      sunDirection: { value: SUN_DIRECTION },
      sunColor: { value: SUN_COLOR },
      skyColor: { value: SKY_AMBIENT },
      groundColor: { value: GROUND_AMBIENT },
      fogColor: { value: HORIZON_COLOR },
      fogDistance: { value: fogDistance(size * arena.manifest.meters_per_pixel) },
      detailStrength: { value: 1 },
    };

    const terrainGeometry = terrainGrid(heightfield);
    const terrainMaterial = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: terrainVertexShader,
      fragmentShader: terrainFragmentShader,
    });
    const terrain = new THREE.Mesh(terrainGeometry, terrainMaterial);
    // Heights live in the shader, so the CPU bounding volume is meaningless.
    terrain.frustumCulled = false;

    const wallGeometry = wallStrip(heightfield);
    const wallMaterial = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: wallVertexShader,
      fragmentShader: wallFragmentShader,
      side: THREE.DoubleSide,
    });
    const walls = new THREE.Mesh(wallGeometry, wallMaterial);
    walls.frustumCulled = false;

    this.group.add(terrain, walls);
    this.disposables.push(texture, terrainGeometry, terrainMaterial, wallGeometry, wallMaterial);
    this.updateBase();
  }

  setTide(tide: number): void {
    this.uniforms.tide.value = tide;
    this.updateBase();
  }

  setExaggeration(exaggeration: number): void {
    this.uniforms.exaggeration.value = exaggeration;
    this.updateBase();
  }

  /** Mark interpolated bottom (mask 2) so it stands out from measured bottom. */
  setQualityOverlay(on: boolean): void {
    this.uniforms.qualityOverlay.value = on ? 1 : 0;
  }

  /** Cosmetic sand-ripple and rock detail; costs fragment shader time. */
  setDetail(on: boolean): void {
    this.uniforms.detailStrength.value = on ? 1 : 0;
  }

  /** The wall base sits a little below the deepest displayed point. */
  private updateBase(): void {
    const tide = this.uniforms.tide.value;
    const exaggeration = this.uniforms.exaggeration.value;
    const deepest = tide + Math.min(this.minElevation - tide, 0) * exaggeration;
    this.uniforms.baseY.value = deepest - WALL_BASE_MARGIN_M;
  }

  dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

function heightTexture(arena: Arena): THREE.DataTexture {
  const n = arena.manifest.size_px;
  const data = new Float32Array(n * n * 2);
  for (let i = 0; i < n * n; i++) {
    const mask = arena.mask[i] ?? MASK_NODATA;
    const h = arena.elevation[i] ?? Number.NaN;
    data[2 * i] = mask === MASK_NODATA || Number.isNaN(h) ? 0 : h;
    data[2 * i + 1] = mask;
  }
  const texture = new THREE.DataTexture(data, n, n, THREE.RGFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** One vertex per pixel center, triangulated as in heightfield.ts. */
function terrainGrid(hf: Heightfield): THREE.BufferGeometry {
  const n = hf.size;
  const positions = new Float32Array(n * n * 3);
  const cells = new Float32Array(n * n * 2);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const i = r * n + c;
      const { x, z } = hf.pixelToWorld(r, c);
      positions.set([x, 0, z], i * 3);
      cells.set([c, r], i * 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('cell', new THREE.BufferAttribute(cells, 2));
  geometry.setIndex(new THREE.BufferAttribute(triangleIndices(n), 1));
  return geometry;
}

interface RingPoint {
  row: number;
  col: number;
  side: number; // 0 north, 1 east, 2 south, 3 west
}

const OUTWARD: [number, number, number][] = [
  [0, 0, -1],
  [1, 0, 0],
  [0, 0, 1],
  [-1, 0, 0],
];

/** Perimeter pixel centers, clockwise from the NW corner, side by side. */
export function perimeter(n: number): RingPoint[] {
  const ring: RingPoint[] = [];
  for (let c = 0; c < n; c++) ring.push({ row: 0, col: c, side: 0 });
  for (let r = 0; r < n; r++) ring.push({ row: r, col: n - 1, side: 1 });
  for (let c = n - 1; c >= 0; c--) ring.push({ row: n - 1, col: c, side: 2 });
  for (let r = n - 1; r >= 0; r--) ring.push({ row: r, col: 0, side: 3 });
  return ring;
}

/** A vertical strip around the arena from the terrain edge down to the base. */
function wallStrip(hf: Heightfield): THREE.BufferGeometry {
  const ring = perimeter(hf.size);
  const count = ring.length * 2;
  const positions = new Float32Array(count * 3);
  const cells = new Float32Array(count * 2);
  const isTop = new Float32Array(count);
  const outward = new Float32Array(count * 3);
  ring.forEach((p, i) => {
    const { x, z } = hf.pixelToWorld(p.row, p.col);
    for (let k = 0; k < 2; k++) {
      const v = i * 2 + k;
      positions.set([x, 0, z], v * 3);
      cells.set([p.col, p.row], v * 2);
      isTop[v] = k === 0 ? 1 : 0;
      outward.set(OUTWARD[p.side] ?? [0, 0, 0], v * 3);
    }
  });
  const index: number[] = [];
  for (let i = 0; i + 1 < ring.length; i++) {
    const a = i * 2;
    const b = a + 2;
    // Corner pixels appear once per side; don't join the end of one side
    // to the start of the next.
    if (ring[i]?.side !== ring[i + 1]?.side) continue;
    index.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('cell', new THREE.BufferAttribute(cells, 2));
  geometry.setAttribute('isTop', new THREE.BufferAttribute(isTop, 1));
  geometry.setAttribute('outward', new THREE.BufferAttribute(outward, 3));
  geometry.setIndex(index);
  return geometry;
}
