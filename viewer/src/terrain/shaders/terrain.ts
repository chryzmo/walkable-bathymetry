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
uniform vec3 skyColor;
uniform vec3 groundColor;
uniform vec3 fogColor;
uniform float fogDistance;

vec3 shade(vec3 base, vec3 normal, vec3 worldPos) {
  float hemi = normal.y * 0.5 + 0.5;
  vec3 ambient = mix(groundColor, skyColor, hemi) * 0.55;
  float sun = max(dot(normal, sunDirection), 0.0) * 0.8;
  vec3 lit = base * (ambient + vec3(sun));
  float fog = smoothstep(fogDistance * 0.3, fogDistance, distance(worldPos, cameraPosition));
  return mix(lit, fogColor, fog);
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

varying float vElevation;
varying float vShelf;
varying float vMask;
varying vec3 vNormal;
varying vec3 vWorld;

const vec3 SHALLOW = vec3(0.72, 0.66, 0.48);
const vec3 DEEP = vec3(0.16, 0.24, 0.30);
const vec3 ROCK = vec3(0.36, 0.34, 0.32);
const vec3 SHELF = vec3(0.58, 0.58, 0.60);
const vec3 INTERPOLATED = vec3(0.95, 0.45, 0.15);

float gridLine(float coord, float spacing) {
  float c = coord / spacing;
  float w = fwidth(c);
  return 1.0 - smoothstep(0.0, w * 1.5, abs(fract(c - 0.5) - 0.5));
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
    base = mix(SHALLOW, DEEP, smoothstep(0.0, 20.0, depth));
    float steep = smoothstep(0.55, 0.85, 1.0 - n.y); // ~ 25 to 50 degrees
    base = mix(base, ROCK, steep);
    float contour = gridLine(vElevation, contourInterval);
    base = mix(base, base * 0.55, contour * 0.85);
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
