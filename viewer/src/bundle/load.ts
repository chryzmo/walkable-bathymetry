import { decode } from 'fast-png';

import { FORMAT_VERSION, MASK_NODATA, type Arena, type ArenaIndex, type Manifest } from './types';

export class BundleError extends Error {
  override name = 'BundleError';
}

/**
 * Decode a bundle's PNGs into elevations and a mask.
 *
 * Browsers decode PNGs to 8 bits per channel, which would destroy the
 * height precision, so height.png is decoded here with fast-png.
 */
export function decodeArena(manifest: Manifest, heightPng: Uint8Array, maskPng: Uint8Array): Arena {
  if (manifest.format_version !== FORMAT_VERSION) {
    throw new BundleError(
      `unsupported format_version ${manifest.format_version} (expected ${FORMAT_VERSION})`,
    );
  }
  const size = manifest.size_px;
  const height = decode(heightPng);
  const mask = decode(maskPng);
  checkPng('height.png', height, size, 16);
  checkPng('mask.png', mask, size, 8);

  const raw = height.data;
  const maskData = mask.data;
  if (!(raw instanceof Uint16Array) || !(maskData instanceof Uint8Array)) {
    throw new BundleError('unexpected PNG sample arrays');
  }
  const elevation = new Float32Array(size * size);
  const scale = manifest.height_scale;
  const offset = manifest.height_offset;
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i] ?? 0;
    const nodata = v === 0;
    if (nodata !== (maskData[i] === MASK_NODATA)) {
      throw new BundleError(`height.png and mask.png disagree on no data at pixel ${i}`);
    }
    elevation[i] = nodata ? Number.NaN : v * scale + offset;
  }
  return { manifest, elevation, mask: Uint8Array.from(maskData) };
}

function checkPng(
  name: string,
  png: { width: number; height: number; depth: number; channels: number },
  size: number,
  depth: number,
): void {
  if (png.width !== size || png.height !== size) {
    throw new BundleError(`${name}: ${png.width}x${png.height}, expected ${size}x${size}`);
  }
  if (png.depth !== depth || png.channels !== 1) {
    throw new BundleError(
      `${name}: ${png.depth}-bit, ${png.channels} channel(s); expected ${depth}-bit grayscale`,
    );
  }
}

async function fetchOk(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new BundleError(`${url}: HTTP ${response.status}`);
  }
  return response;
}

/** Load the arena list.  ``root`` is the URL of the arenas directory. */
export async function loadIndex(root: string): Promise<ArenaIndex> {
  return (await (await fetchOk(`${root}/index.json`)).json()) as ArenaIndex;
}

/** Fetch and decode one bundle.  ``url`` is the bundle directory URL. */
export async function loadArena(url: string, previewUrl?: string): Promise<Arena> {
  const manifest = (await (await fetchOk(`${url}/manifest.json`)).json()) as Manifest;
  const [height, mask] = await Promise.all([
    fetchOk(`${url}/height.png`).then((r) => r.arrayBuffer()),
    fetchOk(`${url}/mask.png`).then((r) => r.arrayBuffer()),
  ]);
  const arena = decodeArena(manifest, new Uint8Array(height), new Uint8Array(mask));
  return previewUrl ? { ...arena, previewUrl } : arena;
}
