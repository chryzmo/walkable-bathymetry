"""Top-down hillshade preview (``preview.png``) for the minimap and README."""

from __future__ import annotations

import numpy as np
from numpy.typing import NDArray

from walkable_bathymetry.bundle import MASK_NODATA, Bundle

SUN_AZIMUTH_DEG = 315.0
SUN_ALTITUDE_DEG = 45.0
DEPTH_RAMP_M = 15.0  # depth below MSL at which the color ramp saturates

_SHALLOW = np.array([0.80, 0.86, 0.70])
_DEEP = np.array([0.08, 0.22, 0.48])
_SHELF = np.array([0.62, 0.60, 0.56])
_NODATA = np.array([0.25, 0.25, 0.25])


def hillshade(elevation: NDArray[np.float64], meters_per_pixel: float) -> NDArray[np.float64]:
    """Lambertian hillshade in [0, 1].  NaN cells are treated as flat."""
    z = np.where(np.isnan(elevation), np.nanmean(elevation), elevation)
    dz_dy, dz_dx = np.gradient(z, meters_per_pixel)
    # Row 0 is north, so +row is south; flip to a north-positive gradient.
    slope = np.arctan(np.hypot(dz_dx, dz_dy))
    aspect = np.arctan2(-dz_dy, -dz_dx)
    az = np.radians(90.0 - SUN_AZIMUTH_DEG)
    alt = np.radians(SUN_ALTITUDE_DEG)
    shade = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    clipped: NDArray[np.float64] = np.clip(shade, 0.0, 1.0)
    return clipped


def render_preview(bundle: Bundle) -> NDArray[np.uint8]:
    """RGB image: depth-colored hillshade, shelf above MSL, gray where no data."""
    m = bundle.manifest
    elevation = bundle.elevation()
    shade = hillshade(elevation, m.meters_per_pixel)
    depth = np.clip((m.tide.msl - elevation) / DEPTH_RAMP_M, 0.0, 1.0)
    depth = np.nan_to_num(depth)
    color = _SHALLOW * (1 - depth[..., None]) + _DEEP * depth[..., None]
    dry = np.nan_to_num(elevation, nan=-np.inf) >= m.tide.msl
    color[dry] = _SHELF
    lit = color * (0.45 + 0.55 * shade[..., None])
    lit[bundle.mask == MASK_NODATA] = _NODATA
    return (np.clip(lit, 0.0, 1.0) * 255).round().astype(np.uint8)
