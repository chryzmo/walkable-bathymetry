import * as THREE from 'three';

// One place for the scene's light and sky colors, shared by the terrain
// shaders and the sky dome so the fog meets the horizon seamlessly.

const SUN_ELEVATION_DEG = 35;

/**
 * Direction toward the sun: from the northwest, like the preview hillshade,
 * and low enough to bring out relief.  North is -z, west is -x.
 */
export const SUN_DIRECTION = (() => {
  const e = (SUN_ELEVATION_DEG * Math.PI) / 180;
  const h = Math.cos(e) / Math.SQRT2;
  return new THREE.Vector3(-h, Math.sin(e), -h);
})();

export const SUN_COLOR = new THREE.Color(1.0, 0.94, 0.84);
export const SKY_AMBIENT = new THREE.Color(0.7, 0.8, 0.9);
export const GROUND_AMBIENT = new THREE.Color(0.45, 0.38, 0.3);
/** Sky at the horizon; also the fog and page background color. */
export const HORIZON_COLOR = new THREE.Color(0xb7c8d4);
export const ZENITH_COLOR = new THREE.Color(0x6f97bd);

/** Fog reaches full strength at this multiple of the arena's width. */
const FOG_ARENA_WIDTHS = 1.6;
const MIN_FOG_DISTANCE_M = 600;

export function fogDistance(arenaWidthM: number): number {
  return Math.max(arenaWidthM * FOG_ARENA_WIDTHS, MIN_FOG_DISTANCE_M);
}
