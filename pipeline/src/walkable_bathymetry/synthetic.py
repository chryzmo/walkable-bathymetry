"""Generate the synthetic test arena (``arenas/_synthetic``).

The viewer is developed against this bundle until real arenas exist.  It is
made, not measured, and every feature exists to exercise one viewer behavior:

- a ramp on the west edge that climbs through the whole tide band, so the
  shelf edge moves when the tide slider moves
- a bowl in the north-west, half of it marked as interpolated (mask 2)
- a winding north-south channel on the east side
- a rock block in the south with sheer walls (steeper than the 45 degree
  walk limit) on three sides and a walkable ramp on the north side
- a large nodata region (rendered as shelf) and a 3x3 pixel nodata hole

Run ``python -m walkable_bathymetry.synthetic --out ../arenas/_synthetic``.
"""

from __future__ import annotations

import argparse
import logging
import sys
from collections.abc import Sequence
from pathlib import Path

import numpy as np
from numpy.typing import NDArray

from walkable_bathymetry.bundle import (
    MASK_INTERPOLATED,
    MASK_MEASURED,
    MASK_NODATA,
    Bundle,
    Source,
    Tide,
    build_bundle,
    nad83_utm_crs,
    write_bundle,
)

NAME = "_synthetic"
SIZE_PX = 500
METERS_PER_PIXEL = 2.0
# An arbitrary open-water point; the terrain has nothing to do with the real
# bottom there.  It only has to give the bundle a valid CRS and origin.
CENTER_LAT = 41.0
CENTER_LON = -71.0
RETRIEVED = "2026-12-03"  # fixed so regenerating gives identical files

TIDE = Tide(
    station_id="SYNTHETIC",
    station_name="Synthetic (not a real station)",
    mllw=-0.5,
    msl=0.0,
    mhhw=0.6,
    default=0.0,
)

# Feature placement in local meters: x east, y north, origin at the center.
RAMP_START_X = -300.0  # ramp begins here and climbs westward
RAMP_END_X = -480.0
RAMP_TOP = 2.0
BOWL_CENTER = (-150.0, 200.0)
BOWL_RADIUS = 70.0
BOWL_DEPTH = 7.0
CHANNEL_X = 200.0
CHANNEL_DEPTH = 4.0
BLOCK_X = (50.0, 150.0)
BLOCK_Y = (-350.0, -250.0)
BLOCK_HEIGHT = 4.0
BLOCK_RAMP_LENGTH = 8.0  # north-side ramp: 4 m over 8 m, about 27 degrees
LARGE_HOLE_X = (250.0, 400.0)
LARGE_HOLE_Y = (300.0, 420.0)
SMALL_HOLE_CENTER = (61.0, 61.0)  # on a pixel center (odd meters at 500 px x 2 m)


def _smoothstep(edge0: float, edge1: float, x: NDArray[np.float64]) -> NDArray[np.float64]:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def local_coordinates() -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """Pixel-center coordinates in local meters (x east, y north)."""
    idx = (np.arange(SIZE_PX) + 0.5 - SIZE_PX / 2) * METERS_PER_PIXEL
    x = np.broadcast_to(idx[np.newaxis, :], (SIZE_PX, SIZE_PX)).astype(np.float64)
    y = np.broadcast_to(-idx[:, np.newaxis], (SIZE_PX, SIZE_PX)).astype(np.float64)
    return x, y


def synthetic_terrain() -> tuple[NDArray[np.float64], NDArray[np.uint8]]:
    """Return (elevation in m NAVD88 with NaN for no data, mask)."""
    x, y = local_coordinates()

    # Gentle bottom around -3 m, deepening to -6 m in the south, with ripples.
    elev = -3.0 - 3.0 * _smoothstep(-100.0, -250.0, y)
    elev = elev + 0.3 * np.sin(x / 37.0) * np.cos(y / 53.0) + 0.15 * np.sin(x / 11.0 + y / 17.0)

    # Bowl.
    bx, by = BOWL_CENTER
    r2 = (x - bx) ** 2 + (y - by) ** 2
    elev = elev - BOWL_DEPTH * np.exp(-r2 / BOWL_RADIUS**2)

    # Winding channel.
    center_x = CHANNEL_X + 40.0 * np.sin(y / 90.0)
    elev = elev - CHANNEL_DEPTH * (1.0 - _smoothstep(15.0, 35.0, np.abs(x - center_x)))

    # Rock block: sheer east, west and south walls; ramp up from the north.
    x0, x1 = BLOCK_X
    y0, y1 = BLOCK_Y
    in_x = (x >= x0) & (x <= x1)
    lift = np.where(in_x & (y >= y0) & (y <= y1), BLOCK_HEIGHT, 0.0)
    on_ramp = in_x & (y > y1) & (y <= y1 + BLOCK_RAMP_LENGTH)
    lift = np.where(on_ramp, BLOCK_HEIGHT * (1.0 - (y - y1) / BLOCK_RAMP_LENGTH), lift)
    elev = elev + lift

    # West ramp up through the tide band to a dry plateau.
    west = np.clip((RAMP_START_X - x) / (RAMP_START_X - RAMP_END_X), 0.0, 1.0)
    elev = elev * (1.0 - west) + RAMP_TOP * west

    mask = np.full((SIZE_PX, SIZE_PX), MASK_MEASURED, dtype=np.uint8)

    # East half of the bowl is "interpolated".
    mask[(r2 <= (1.6 * BOWL_RADIUS) ** 2) & (x > bx)] = MASK_INTERPOLATED

    # Large nodata region and a 3x3 pixel hole.
    hx, hy = LARGE_HOLE_X, LARGE_HOLE_Y
    mask[(x >= hx[0]) & (x <= hx[1]) & (y >= hy[0]) & (y <= hy[1])] = MASK_NODATA
    sx, sy = SMALL_HOLE_CENTER
    half = 1.5 * METERS_PER_PIXEL
    mask[(np.abs(x - sx) < half) & (np.abs(y - sy) < half)] = MASK_NODATA

    elev = np.where(mask == MASK_NODATA, np.nan, elev)
    return elev, mask


def synthetic_bundle() -> Bundle:
    elevation, mask = synthetic_terrain()
    return build_bundle(
        name=NAME,
        title="Synthetic test arena",
        center_lat=CENTER_LAT,
        center_lon=CENTER_LON,
        crs=nad83_utm_crs(CENTER_LON),
        meters_per_pixel=METERS_PER_PIXEL,
        elevation=elevation,
        mask=mask,
        tide=TIDE,
        sources=[Source(dataset="Synthetic test terrain", tiles=(), retrieved=RETRIEVED)],
        attribution="Synthetic test terrain; not real bathymetry.",
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Write the synthetic test arena bundle.")
    parser.add_argument(
        "--out", type=Path, required=True, help="bundle directory, e.g. ../arenas/_synthetic"
    )
    args = parser.parse_args(argv)
    if args.out.name != NAME:
        parser.error(f"--out must end in {NAME!r} so the directory matches the manifest name")
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    write_bundle(synthetic_bundle(), args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
