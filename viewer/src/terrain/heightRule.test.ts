import { describe, expect, it } from 'vitest';

import { DISPLAY_HEIGHT_GLSL, SHELF_LIP, displayHeight, displayY } from './heightRule';

/**
 * Turn the generated GLSL into JavaScript by mechanical substitution, so the
 * GLSL text itself is executed.  Only the constructs the rule uses are
 * supported; anything else leaves GLSL syntax behind and fails to compile.
 */
function glslToJs(glsl: string): (h: number, m: number, t: number, e: number) => [number, number] {
  const js = glsl
    .replace(/const float (\w+) =/g, 'const $1 =')
    .replace(
      /vec2 displayHeight\(float h, float mask, float tide, float exaggeration\)/,
      'function displayHeight(h, mask, tide, exaggeration)',
    )
    .replace(/return vec2\((.*)\);/g, 'return [$1];');
  expect(js).not.toMatch(/\b(float|vec2|vec3|int)\b/);
  // Test-only: run the converted GLSL as JavaScript.
  return new Function(`${js}\nreturn displayHeight;`)() as (
    h: number,
    m: number,
    t: number,
    e: number,
  ) => [number, number];
}

describe('displayHeight', () => {
  it('puts no-data cells on the shelf', () => {
    expect(displayHeight(-10, 0, 0.2, 1)).toEqual({ y: 0.2 + SHELF_LIP, isShelf: true });
  });

  it('puts cells at or above the tide on the shelf', () => {
    expect(displayHeight(0.5, 1, 0.5, 1).isShelf).toBe(true);
    expect(displayHeight(3, 2, 0.5, 1)).toEqual({ y: 0.5 + SHELF_LIP, isShelf: true });
  });

  it('scales depth below the tide line', () => {
    expect(displayHeight(-4, 1, 0, 1)).toEqual({ y: -4, isShelf: false });
    expect(displayHeight(-4, 1, 0, 3).y).toBeCloseTo(-12);
    expect(displayHeight(-4, 2, 1, 2).y).toBeCloseTo(1 + -5 * 2);
  });

  it('keeps the shelf height fixed when exaggeration changes', () => {
    for (const e of [1, 2, 5]) {
      expect(displayY(2, 1, 0.3, e)).toBeCloseTo(0.3 + SHELF_LIP);
    }
  });

  it('keeps bottom below the shelf, and never above it anywhere', () => {
    for (let h = -5; h < 1; h += 0.01) {
      const y = displayY(h, 1, 0.6, 1);
      if (h < 0.6) {
        expect(y).toBeLessThan(0.6 + SHELF_LIP);
      }
      expect(y).toBeLessThanOrEqual(0.6 + SHELF_LIP);
    }
  });
});

describe('GLSL mirror', () => {
  it('declares the shared constant', () => {
    expect(DISPLAY_HEIGHT_GLSL).toContain(`const float SHELF_LIP = ${SHELF_LIP};`);
  });

  it('agrees with the TypeScript rule on sample inputs', () => {
    const glsl = glslToJs(DISPLAY_HEIGHT_GLSL);
    const heights = [-30, -5.5, -0.62, -0.0001, 0, 0.0001, 0.55, 3, 18];
    const tides = [-0.622, -0.093, 0, 0.552];
    for (const h of heights) {
      for (const mask of [0, 1, 2]) {
        for (const tide of tides) {
          for (const e of [1, 2.5, 5]) {
            const ts = displayHeight(h, mask, tide, e);
            const [y, shelf] = glsl(h, mask, tide, e);
            expect(y).toBeCloseTo(ts.y, 12);
            expect(shelf === 1).toBe(ts.isShelf);
          }
        }
      }
    }
  });
});
