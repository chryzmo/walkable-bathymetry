import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { decodeArena } from '../bundle/load';
import type { Manifest } from '../bundle/types';
import { Heightfield, triangleIndices } from './heightfield';
import { Terrain, perimeter } from './mesh';

const DIR = fileURLToPath(new URL('../../../arenas/_synthetic', import.meta.url));
const manifest = JSON.parse(readFileSync(`${DIR}/manifest.json`, 'utf8')) as Manifest;
const arena = decodeArena(
  manifest,
  new Uint8Array(readFileSync(`${DIR}/height.png`)),
  new Uint8Array(readFileSync(`${DIR}/mask.png`)),
);
const terrain = new Terrain(arena, new Heightfield(arena), { tide: 0, exaggeration: 1 });
const meshes = terrain.group.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh);

describe('Terrain', () => {
  it('builds a terrain mesh and a wall mesh', () => {
    expect(meshes).toHaveLength(2);
  });

  it('uses shaders that three.js can compile', () => {
    for (const mesh of meshes) {
      const material = mesh.material as THREE.ShaderMaterial;
      // With GLSL3, three.js no longer maps gl_FragColor to an output.
      if (material.glslVersion === THREE.GLSL3) {
        expect(material.fragmentShader).not.toMatch(/\bgl_FragColor\b/);
      }
      for (const source of [material.vertexShader, material.fragmentShader]) {
        expect(source).not.toMatch(/#version/);
      }
    }
  });

  it('declares every uniform the shaders use', () => {
    for (const mesh of meshes) {
      const material = mesh.material as THREE.ShaderMaterial;
      const declared = [material.vertexShader, material.fragmentShader]
        .join('\n')
        .matchAll(/uniform\s+\w+\s+(\w+);/g);
      for (const [, name] of declared) {
        if (name === undefined || ['cameraPosition'].includes(name)) continue;
        expect(material.uniforms, `uniform ${name}`).toHaveProperty(name);
      }
    }
  });

  it('indexes the full terrain grid', () => {
    const terrainMesh = meshes[0];
    expect(terrainMesh?.geometry.index?.count).toBe(triangleIndices(manifest.size_px).length);
  });

  it('builds wall quads along all four sides', () => {
    const n = manifest.size_px;
    const walls = meshes[1];
    // (n - 1) quads per side, two triangles each.
    expect(walls?.geometry.index?.count).toBe(4 * (n - 1) * 6);
    expect(perimeter(n)).toHaveLength(4 * n);
  });
});
