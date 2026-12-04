// Arena bundle format, version 1.  See "Arena bundle format" in AGENTS.md.

export const FORMAT_VERSION = 1;

export const MASK_NODATA = 0;
export const MASK_MEASURED = 1;
export const MASK_INTERPOLATED = 2;

export interface Tide {
  station_id: string;
  station_name: string;
  mllw: number;
  msl: number;
  mhhw: number;
  default: number;
}

export interface Source {
  dataset: string;
  tiles: string[];
  retrieved: string;
}

export interface Manifest {
  format_version: number;
  name: string;
  title: string;
  center: { lat: number; lon: number };
  crs: string;
  origin_utm: { easting: number; northing: number };
  size_px: number;
  meters_per_pixel: number;
  height_scale: number;
  height_offset: number;
  elevation_range_m: { min: number; max: number };
  tide: Tide;
  sources: Source[];
  attribution: string;
}

export interface IndexEntry {
  name: string;
  title: string;
  path: string;
  preview?: string;
}

export interface ArenaIndex {
  arenas: IndexEntry[];
}

/** A decoded arena, ready for the GPU and the CPU heightfield. */
export interface Arena {
  manifest: Manifest;
  /** Row-major, row 0 north.  Meters NAVD88; NaN where there is no data. */
  elevation: Float32Array;
  /** Row-major mask values (0, 1, 2). */
  mask: Uint8Array;
  /** Optional preview.png URL, for the minimap. */
  previewUrl?: string;
}
