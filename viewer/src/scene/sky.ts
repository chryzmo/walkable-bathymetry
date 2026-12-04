import * as THREE from 'three';

import { HORIZON_COLOR, SUN_COLOR, SUN_DIRECTION, ZENITH_COLOR } from './lighting';

const RADIUS = 3000; // inside the camera's far plane from anywhere in an arena

const vertexShader = /* glsl */ `
varying vec3 vWorld;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const fragmentShader = /* glsl */ `
uniform vec3 horizonColor;
uniform vec3 zenithColor;
uniform vec3 sunColor;
uniform vec3 sunDirection;

varying vec3 vWorld;

void main() {
  vec3 dir = normalize(vWorld - cameraPosition);
  vec3 color = mix(horizonColor, zenithColor, pow(max(dir.y, 0.0), 0.6));
  float glow = pow(max(dot(dir, sunDirection), 0.0), 64.0);
  color += sunColor * glow * 0.35;
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}
`;

/** A gradient sky dome that fades to the fog color at the horizon. */
export function createSky(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      horizonColor: { value: HORIZON_COLOR },
      zenithColor: { value: ZENITH_COLOR },
      sunColor: { value: SUN_COLOR },
      sunDirection: { value: SUN_DIRECTION },
    },
    vertexShader,
    fragmentShader,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(RADIUS, 32, 16), material);
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  return sky;
}
