// THE display-height rule.  See "The display-height rule" in AGENTS.md.
//
// The TypeScript function below is the reference.  The GLSL version is
// generated from the same constant (DISPLAY_HEIGHT_GLSL) and must mirror it
// line for line.  Change both together, and update AGENTS.md in the same
// change.

import { MASK_NODATA } from '../bundle/types';

/** Meters the shelf sits above the current tide. */
export const SHELF_LIP = 0.3;

export interface DisplayHeight {
  y: number;
  isShelf: boolean;
}

/** Display height for one pixel.  Allocation-free; used per frame. */
export function displayY(h: number, mask: number, tide: number, exaggeration: number): number {
  if (mask === MASK_NODATA || h >= tide) {
    return tide + SHELF_LIP;
  }
  return tide + (h - tide) * exaggeration;
}

export function displayHeight(
  h: number,
  mask: number,
  tide: number,
  exaggeration: number,
): DisplayHeight {
  const isShelf = mask === MASK_NODATA || h >= tide;
  return { y: displayY(h, mask, tide, exaggeration), isShelf };
}

function glslFloat(value: number): string {
  const text = String(value);
  return text.includes('.') || text.includes('e') ? text : `${text}.0`;
}

/**
 * GLSL mirror of displayHeight.  Returns vec2(y, isShelf ? 1 : 0).
 * Mask values arrive as floats from a float texture, so 0 is tested as < 0.5.
 */
export const DISPLAY_HEIGHT_GLSL = /* glsl */ `
const float SHELF_LIP = ${glslFloat(SHELF_LIP)};

vec2 displayHeight(float h, float mask, float tide, float exaggeration) {
  if (mask < 0.5 || h >= tide) {
    return vec2(tide + SHELF_LIP, 1.0);
  }
  return vec2(tide + (h - tide) * exaggeration, 0.0);
}
`;
