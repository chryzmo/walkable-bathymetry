// Terrain and wall shaders.  Heights come from the shared display-height rule
// (DISPLAY_HEIGHT_GLSL), evaluated per vertex from the height texture, so tide
// and exaggeration changes are uniform updates only.

import { DISPLAY_HEIGHT_GLSL } from '../heightRule';

/** Height texture access shared by the terrain and wall vertex shaders. */
const HEIGHT_TEXTURE_GLSL = /* glsl */ `
uniform sampler2D heightTex; // RG32F: r = elevation (m NAVD88, 0 where no data), g = mask
uniform int gridSize;
uniform float tide;
uniform float exaggeration;
uniform float metersPerPixel;

${DISPLAY_HEIGHT_GLSL}

vec2 texelAt(ivec2 p) {
  return texelFetch(heightTex, clamp(p, ivec2(0), ivec2(gridSize - 1)), 0).rg;
}

vec2 displayAt(ivec2 p) {
  vec2 t = texelAt(p);
  return displayHeight(t.r, t.g, tide, exaggeration);
}
`;

const LIGHTING_GLSL = /* glsl */ `
uniform vec3 sunDirection;
uniform vec3 sunColor;
uniform vec3 skyColor;
uniform vec3 groundColor;
uniform vec3 fogColor;
uniform float fogDistance;

// Hemisphere ambient plus one directional sun, then distance fog that fades
// into the sky's horizon color.
vec3 shade(vec3 base, vec3 normal, vec3 worldPos) {
  float hemi = normal.y * 0.5 + 0.5;
  vec3 ambient = mix(groundColor, skyColor, hemi) * 0.5;
  vec3 sun = sunColor * max(dot(normal, sunDirection), 0.0) * 0.85;
  vec3 lit = base * (ambient + sun);
  float fog = smoothstep(fogDistance * 0.45, fogDistance, distance(worldPos, cameraPosition));
  return mix(lit, fogColor, fog);
}
`;

/** Cosmetic surface detail: never feeds back into heights or collision. */
const DETAIL_GLSL = /* glsl */ `
uniform float detailStrength; // 0 turns detail off

// Integer hash of a lattice point (GLSL ES 3.00), 0..1.
float hash(vec2 lattice) {
  uvec2 q = uvec2(ivec2(lattice) + 65536);
  uint h = (q.x * 1597334677u) ^ (q.y * 3812015801u);
  h ^= h >> 16;
  h *= 2246822519u;
  h ^= h >> 13;
  return float(h) * (1.0 / 4294967296.0);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float fbm(vec2 p) {
  float sum = 0.0;
  float amplitude = 0.5;
  for (int k = 0; k < 3; k++) {
    sum += amplitude * valueNoise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    amplitude *= 0.5;
  }
  return sum;
}

// Detail relief in meters: patchy sand ripples (~0.8 m wavelength, crests
// wandering through a domain warp) on flats, lumpy rock on steep ground.
float detailHeight(vec2 p, float steep) {
  vec2 q = p + vec2(valueNoise(p * 0.11), valueNoise(p * 0.11 + 31.7)) * 4.0;
  float patches = smoothstep(0.35, 0.75, valueNoise(p * 0.05 + 7.0));
  float ripple = sin(dot(q, vec2(0.83, 0.56)) * 7.85) * 0.008 * patches;
  float rock = (fbm(p * 0.9) - 0.5) * 0.35;
  return mix(ripple, rock, steep);
}

// Bend the normal by the detail relief, fading out with distance.
vec3 detailNormal(vec3 n, vec2 p, float steep, float dist) {
  float fade = detailStrength * (1.0 - smoothstep(10.0, 45.0, dist));
  if (fade < 0.001) return n;
  const float e = 0.05;
  float h0 = detailHeight(p, steep);
  float hx = detailHeight(p + vec2(e, 0.0), steep);
  float hz = detailHeight(p + vec2(0.0, e), steep);
  return normalize(n + vec3(h0 - hx, 0.0, h0 - hz) / e * fade);
}

// Broad color variation so large flats don't look uniform.
float mottle(vec2 p) {
  return mix(1.0, 0.9 + 0.2 * fbm(p * 0.12), detailStrength);
}
`;

export const terrainVertexShader = /* glsl */ `
${HEIGHT_TEXTURE_GLSL}

attribute vec2 cell; // (column, row) of this vertex's pixel

varying float vElevation;
varying float vShelf;
varying float vMask;
varying vec3 vNormal;
varying vec3 vWorld;

void main() {
  ivec2 p = ivec2(cell);
  vec2 t = texelAt(p);
  vec2 d = displayHeight(t.r, t.g, tide, exaggeration);

  // Central differences of displayed height; row + 1 is south (+z).
  float west = displayAt(p + ivec2(-1, 0)).x;
  float east = displayAt(p + ivec2(1, 0)).x;
  float north = displayAt(p + ivec2(0, -1)).x;
  float south = displayAt(p + ivec2(0, 1)).x;
  vNormal = normalize(vec3((west - east) / (2.0 * metersPerPixel), 1.0,
                           (north - south) / (2.0 * metersPerPixel)));

  vElevation = t.r;
  vShelf = d.y;
  vMask = t.g;
  vec4 world = modelMatrix * vec4(position.x, d.x, position.z, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const terrainFragmentShader = /* glsl */ `
uniform float tide;
uniform float contourInterval;
uniform float qualityOverlay; // 1 to mark interpolated bottom

${LIGHTING_GLSL}
${DETAIL_GLSL}

varying float vElevation;
varying float vShelf;
varying float vMask;
varying vec3 vNormal;
varying vec3 vWorld;

// Depth ramp below the current tide, in meters: sand, olive mud, blue-gray.
const vec3 SHALLOW = vec3(0.80, 0.72, 0.52);
const vec3 MID = vec3(0.55, 0.55, 0.40);
const vec3 DEEP = vec3(0.20, 0.29, 0.36);
const float MID_DEPTH = 4.0;
const float DEEP_DEPTH = 12.0;
const vec3 ROCK = vec3(0.36, 0.34, 0.32);
const vec3 SHELF = vec3(0.58, 0.58, 0.60);
const vec3 INTERPOLATED = vec3(0.95, 0.45, 0.15);

float gridLine(float coord, float spacing) {
  float c = coord / spacing;
  float w = fwidth(c);
  float line = 1.0 - smoothstep(0.0, w * 1.5, abs(fract(c - 0.5) - 0.5));
  // A perfectly flat area lying exactly on a line has no gradient, so the
  // line would fill it.  Draw nothing where the coordinate doesn't change.
  return line * smoothstep(1e-5, 1e-4, w);
}

void main() {
  vec3 n = normalize(vNormal);
  vec3 base;
  if (vShelf > 0.5) {
    // Flat and clearly artificial: neutral gray with a faint 10 m grid.
    float g = max(gridLine(vWorld.x, 10.0), gridLine(vWorld.z, 10.0));
    base = mix(SHELF, SHELF * 0.82, g);
    n = vec3(0.0, 1.0, 0.0);
  } else {
    float depth = max(tide - vElevation, 0.0);
    base = mix(SHALLOW, MID, smoothstep(0.0, MID_DEPTH, depth));
    base = mix(base, DEEP, smoothstep(MID_DEPTH, DEEP_DEPTH, depth));
    float steep = smoothstep(0.15, 0.35, 1.0 - n.y); // ~ 30 to 50 degrees
    base = mix(base, ROCK, steep);
    base *= mottle(vWorld.xz);
    n = detailNormal(n, vWorld.xz, steep, distance(vWorld, cameraPosition));

    // Contours: every interval, stronger every fifth; fade where they crowd.
    float crowd = fwidth(vElevation / contourInterval);
    float minor = gridLine(vElevation, contourInterval) * (1.0 - smoothstep(0.15, 0.4, crowd));
    float major = gridLine(vElevation, contourInterval * 5.0) * (1.0 - smoothstep(0.6, 1.5, crowd));
    base = mix(base, base * 0.6, max(minor * 0.55, major * 0.85));
    // Mask 2 (interpolated): orange tint with diagonal hatching.  vMask blends
    // between 1 and 2 across a cell, which softens the boundary.
    float interpolated = clamp(vMask - 1.0, 0.0, 1.0) * qualityOverlay;
    float hatch = gridLine(vWorld.x + vWorld.z, 6.0);
    base = mix(base, INTERPOLATED, interpolated * (0.35 + 0.4 * hatch));
  }
  gl_FragColor = vec4(shade(base, n, vWorld), 1.0);
  #include <colorspace_fragment>
}
`;

export const wallVertexShader = /* glsl */ `
${HEIGHT_TEXTURE_GLSL}

uniform float baseY;

attribute vec2 cell;
attribute float isTop;
attribute vec3 outward;

varying float vY;
varying float vTopY;
varying vec3 vNormal;
varying vec3 vWorld;

void main() {
  float top = displayAt(ivec2(cell)).x;
  float y = isTop > 0.5 ? top : baseY;
  vY = y;
  vTopY = top;
  vNormal = outward;
  vec4 world = modelMatrix * vec4(position.x, y, position.z, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const wallFragmentShader = /* glsl */ `
uniform float tide;
uniform float baseY;

${LIGHTING_GLSL}

varying float vY;
varying float vTopY;
varying vec3 vNormal;
varying vec3 vWorld;

void main() {
  // Cross-section: sediment tones darkening with depth, banded every meter.
  float t = clamp((vTopY - vY) / max(vTopY - baseY, 0.001), 0.0, 1.0);
  vec3 base = mix(vec3(0.55, 0.47, 0.36), vec3(0.24, 0.20, 0.17), t);
  float band = step(0.5, fract(vY));
  base *= 0.94 + 0.06 * band;
  float lip = 1.0 - smoothstep(0.0, 0.08, vTopY - vY); // light edge along the top
  base = mix(base, vec3(0.75), lip * 0.6);
  gl_FragColor = vec4(shade(base, normalize(vNormal), vWorld), 1.0);
  #include <colorspace_fragment>
}
`;
