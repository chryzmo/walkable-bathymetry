import type * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { HORIZON_COLOR, SUN_DIRECTION, fogDistance } from './lighting';
import { createSky } from './sky';

describe('sky', () => {
  it('declares every uniform its shaders use', () => {
    const material = createSky().material as THREE.ShaderMaterial;
    const source = `${material.vertexShader}\n${material.fragmentShader}`;
    for (const [, name] of source.matchAll(/uniform\s+\w+\s+(\w+);/g)) {
      expect(material.uniforms, `uniform ${name}`).toHaveProperty(name ?? '');
    }
  });

  it('fades to the fog color at the horizon', () => {
    const material = createSky().material as THREE.ShaderMaterial;
    expect(material.uniforms.horizonColor?.value).toBe(HORIZON_COLOR);
  });
});

describe('lighting', () => {
  it('puts the sun in the northwest sky', () => {
    expect(SUN_DIRECTION.length()).toBeCloseTo(1, 9);
    expect(SUN_DIRECTION.x).toBeLessThan(0); // west
    expect(SUN_DIRECTION.z).toBeLessThan(0); // north
    expect(SUN_DIRECTION.y).toBeGreaterThan(0.5);
  });

  it('scales fog with the arena, with a floor for small arenas', () => {
    expect(fogDistance(1000)).toBe(1600);
    expect(fogDistance(100)).toBe(600);
  });
});
