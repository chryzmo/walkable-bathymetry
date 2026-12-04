"""Build an arena: tiles -> mosaic -> crop -> classify -> fill -> quantize.

The steps follow "Build steps" in ``AGENTS.md``.  ``build_arena`` returns an
in-memory :class:`~walkable_bathymetry.bundle.Bundle`; the CLI writes it.
"""

from __future__ import annotations

import logging
from collections import deque
from collections.abc import Callable, Sequence
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import numpy as np
import rasterio
from affine import Affine
from numpy.typing import NDArray
from pyproj import CRS, Transformer
from rasterio.io import DatasetReader
from rasterio.warp import Resampling, reproject
from shapely.geometry import Polygon

from walkable_bathymetry.bundle import (
    MASK_INTERPOLATED,
    MASK_MEASURED,
    MASK_NODATA,
    MAX_SIZE_PX,
    MIN_SIZE_PX,
    NAD83_UTM_EPSG_BASE,
    Bundle,
    Source,
    Tide,
    build_bundle,
    nad83_utm_crs,
    project_center,
    utm_zone,
)
from walkable_bathymetry.sources import bluetopo
from walkable_bathymetry.sources.bluetopo import Contributor, TileFiles
from walkable_bathymetry.sources.http import Fetcher

log = logging.getLogger(__name__)

NAVD88_HEIGHT_EPSG = 5703
DEFAULT_MAX_HOLE_AREA_M2 = 400.0
DISCOVERY_PAD_M = 50.0  # covers the NAD83/WGS84 difference and edge pixels
ATTRIBUTION = "Bathymetry: NOAA Office of Coast Survey, BlueTopo (CC0)."
TIDE_ATTRIBUTION = "Tide datums: NOAA CO-OPS."
_ALIGN_TOLERANCE_M = 1e-6


TideSource = Callable[[float, float], Tide]
"""Returns the tide datums for a (lat, lon)."""


class BuildError(Exception):
    """The arena cannot be built from the available data."""


# --- grid -----------------------------------------------------------------


@dataclass(frozen=True)
class ArenaGrid:
    crs: str
    origin_easting: float
    origin_northing: float
    size_px: int
    meters_per_pixel: float

    @property
    def half_m(self) -> float:
        return self.size_px * self.meters_per_pixel / 2

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        """(west, south, east, north) edges in UTM meters."""
        h = self.half_m
        return (
            self.origin_easting - h,
            self.origin_northing - h,
            self.origin_easting + h,
            self.origin_northing + h,
        )

    @property
    def transform(self) -> Affine:
        west, _, _, north = self.bounds
        mpp = self.meters_per_pixel
        return Affine(mpp, 0.0, west, 0.0, -mpp, north)


def plan_grid(
    easting: float,
    northing: float,
    size_m: float,
    meters_per_pixel: float,
    crs: str,
    snap_to: tuple[float, float] | None = None,
) -> ArenaGrid:
    """A square grid centered near (easting, northing).

    ``snap_to`` is any (x, y) corner of a source pixel on a grid with the
    same spacing.  When given, the arena's pixel edges are moved onto that
    grid, shifting the origin by at most half a pixel on each axis.
    """
    size_px = round(size_m / meters_per_pixel)
    if not MIN_SIZE_PX <= size_px <= MAX_SIZE_PX:
        raise BuildError(
            f"{size_m} m at {meters_per_pixel} m/px is {size_px} px; "
            f"allowed is {MIN_SIZE_PX}-{MAX_SIZE_PX}"
        )
    half = size_px * meters_per_pixel / 2
    if snap_to is not None:
        x0, y0 = snap_to
        west = x0 + round((easting - half - x0) / meters_per_pixel) * meters_per_pixel
        south = y0 + round((northing - half - y0) / meters_per_pixel) * meters_per_pixel
        easting, northing = west + half, south + half
    return ArenaGrid(crs, easting, northing, size_px, meters_per_pixel)


def choose_resolution(native_m: float, size_m: float) -> float:
    """The native resolution, or coarser if needed to keep ``size_px <= 1024``."""
    return max(native_m, size_m / MAX_SIZE_PX)


def discovery_area(easting: float, northing: float, size_m: float, crs: str) -> Polygon:
    """The arena square, padded, as a WGS84 lon/lat polygon for tile lookup."""
    h = size_m / 2 + DISCOVERY_PAD_M
    to_wgs84 = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    steps = [i / 8 for i in range(9)]  # densify edges; UTM edges curve in lon/lat
    ring: list[tuple[float, float]] = []
    ring += [(easting - h + 2 * h * t, northing - h) for t in steps]
    ring += [(easting + h, northing - h + 2 * h * t) for t in steps]
    ring += [(easting + h - 2 * h * t, northing + h) for t in steps]
    ring += [(easting - h, northing + h - 2 * h * t) for t in steps]
    return Polygon([to_wgs84.transform(x, y) for x, y in ring])


# --- tiles ----------------------------------------------------------------


def check_tile_crs(ds: DatasetReader, zone: int, name: str) -> None:
    """Fail unless the tile is NAD83 / UTM ``zone`` N + NAVD88 height."""
    if ds.crs is None:
        raise BuildError(f"{name}: no CRS")
    crs = CRS.from_wkt(ds.crs.to_wkt())
    parts = crs.sub_crs_list if crs.is_compound else [crs]
    horizontal = [p.to_epsg() for p in parts if not p.is_vertical]
    vertical = [p.to_epsg() for p in parts if p.is_vertical]
    expected = NAD83_UTM_EPSG_BASE + zone
    if horizontal != [expected] or vertical != [NAVD88_HEIGHT_EPSG]:
        raise BuildError(
            f"{name}: CRS is {crs.name!r} (horizontal {horizontal}, vertical {vertical}); "
            f"expected EPSG:{expected} + EPSG:{NAVD88_HEIGHT_EPSG} (NAD83 / UTM + NAVD88)"
        )
    if ds.count < bluetopo.CONTRIBUTOR_BAND:
        raise BuildError(f"{name}: expected 3 bands, found {ds.count}")
    if abs(ds.res[0] - ds.res[1]) > _ALIGN_TOLERANCE_M:
        raise BuildError(f"{name}: pixels are not square ({ds.res})")


def common_grid_corner(
    datasets: Sequence[DatasetReader], spacing: float
) -> tuple[float, float] | None:
    """A shared pixel corner if every tile lies on one grid with ``spacing``."""
    corners = []
    for ds in datasets:
        if abs(ds.res[0] - spacing) > _ALIGN_TOLERANCE_M:
            return None
        corners.append((ds.transform.c, ds.transform.f))
    x0, y0 = corners[0]
    for x, y in corners[1:]:
        dx = (x - x0) / spacing
        dy = (y - y0) / spacing
        if abs(dx - round(dx)) > 1e-6 or abs(dy - round(dy)) > 1e-6:
            return None
    return x0, y0


def mosaic(
    datasets: Sequence[DatasetReader], grid: ArenaGrid
) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """Resample elevation (bilinear) and contributor (nearest) onto the grid.

    Earlier datasets win where tiles overlap; pass them in priority order.
    """
    shape = (grid.size_px, grid.size_px)
    elevation = np.full(shape, np.nan)
    contributor = np.full(shape, np.nan)
    for ds in datasets:
        for band, out, method in (
            (1, elevation, Resampling.bilinear),
            (bluetopo.CONTRIBUTOR_BAND, contributor, Resampling.nearest),
        ):
            layer = np.full(shape, np.nan)
            reproject(
                source=rasterio.band(ds, band),
                destination=layer,
                src_transform=ds.transform,
                src_crs=ds.crs,
                src_nodata=np.nan,
                dst_transform=grid.transform,
                dst_crs=ds.crs,  # same CRS as the tile, checked to match the arena
                dst_nodata=np.nan,
                resampling=method,
            )
            fill = np.isnan(out) & ~np.isnan(layer)
            out[fill] = layer[fill]
    return elevation, contributor


# --- mask and holes -------------------------------------------------------


def classify(
    elevation: NDArray[np.float64],
    contributor: NDArray[np.float64],
    contributors: dict[int, Contributor],
) -> NDArray[np.uint8]:
    """Mask per AGENTS.md: 0 no data, 1 measured, 2 interpolated."""
    mask = np.full(elevation.shape, MASK_NODATA, dtype=np.uint8)
    valid = ~np.isnan(elevation)
    known = valid & ~np.isnan(contributor)
    ids = contributor[known].astype(np.int64)
    unknown = sorted(set(np.unique(ids).tolist()) - set(contributors))
    if unknown:
        raise BuildError(f"contributor IDs {unknown[:10]} are not in any tile's RAT")
    measured = (
        np.array([contributors[int(i)].bathy_coverage for i in ids], dtype=bool)
        if ids.size
        else np.zeros(0, dtype=bool)
    )
    mask[known] = np.where(measured, MASK_MEASURED, MASK_INTERPOLATED)
    # Bilinear elevation can reach a pixel whose nearest contributor is nodata.
    mask[valid & np.isnan(contributor)] = MASK_INTERPOLATED
    return mask


def _nodata_regions(nodata: NDArray[np.bool_]) -> list[tuple[NDArray[np.intp], bool]]:
    """4-connected nodata regions as (flat indices, touches the grid edge)."""
    rows, cols = nodata.shape
    flat = nodata.ravel()
    seen = np.zeros(flat.shape, dtype=bool)
    regions: list[tuple[NDArray[np.intp], bool]] = []
    for start in np.flatnonzero(flat):
        if seen[start]:
            continue
        seen[start] = True
        queue = deque([int(start)])
        members = []
        edge = False
        while queue:
            i = queue.popleft()
            members.append(i)
            r, c = divmod(i, cols)
            edge = edge or r == 0 or c == 0 or r == rows - 1 or c == cols - 1
            for j, ok in (
                (i - cols, r > 0),
                (i + cols, r < rows - 1),
                (i - 1, c > 0),
                (i + 1, c < cols - 1),
            ):
                if ok and flat[j] and not seen[j]:
                    seen[j] = True
                    queue.append(j)
        regions.append((np.array(members, dtype=np.intp), edge))
    return regions


def fill_small_holes(
    elevation: NDArray[np.float64], mask: NDArray[np.uint8], max_px: int
) -> tuple[NDArray[np.float64], NDArray[np.uint8], int]:
    """Fill interior nodata regions of at most ``max_px`` pixels.

    Regions touching the grid edge are never filled.  Filled pixels get the
    mean of their already-known 8-neighbors, working inward ring by ring, and
    are marked interpolated.  Returns copies and the number of pixels filled.
    """
    elevation = elevation.copy()
    mask = mask.copy()
    flat_targets = np.zeros(elevation.size, dtype=bool)
    for members, edge in _nodata_regions(np.isnan(elevation)):
        if not edge and members.size <= max_px:
            flat_targets[members] = True
    targets = flat_targets.reshape(elevation.shape)
    filled = int(targets.sum())
    pending = targets.copy()
    while pending.any():
        known = ~np.isnan(elevation)
        values = np.where(known, elevation, 0.0)
        padded_v = np.pad(values, 1)
        padded_k = np.pad(known.astype(np.float64), 1)
        total = np.zeros_like(values)
        count = np.zeros_like(values)
        h, w = values.shape
        for dr in (-1, 0, 1):
            for dc in (-1, 0, 1):
                if dr == 0 and dc == 0:
                    continue
                total += padded_v[1 + dr : 1 + dr + h, 1 + dc : 1 + dc + w]
                count += padded_k[1 + dr : 1 + dr + h, 1 + dc : 1 + dc + w]
        ring = pending & (count > 0)
        if not ring.any():  # cannot happen for interior regions; guard anyway
            raise BuildError("hole filling made no progress")
        elevation[ring] = total[ring] / count[ring]
        pending &= ~ring
    mask[targets] = MASK_INTERPOLATED
    return elevation, mask, filled


# --- orchestration --------------------------------------------------------


@dataclass(frozen=True)
class ArenaRequest:
    lat: float
    lon: float
    size_m: float
    name: str
    title: str
    max_hole_area_m2: float = DEFAULT_MAX_HOLE_AREA_M2


def build_arena(
    request: ArenaRequest,
    fetcher: Fetcher,
    tide_for: TideSource,
    cache: Path | None = None,
    today: date | None = None,
) -> Bundle:
    """Fetch, assemble and quantize one arena.  Nothing is written to ``arenas/``."""
    cache = cache or bluetopo.cache_dir()
    today = today or date.today()
    crs = nad83_utm_crs(request.lon)
    zone = utm_zone(request.lon)
    easting, northing = project_center(request.lat, request.lon, crs)

    scheme = bluetopo.fetch_tile_scheme(fetcher, cache)
    area = discovery_area(easting, northing, request.size_m, crs)
    records = bluetopo.find_tiles(scheme, area)
    if not records:
        raise BuildError(f"no delivered BlueTopo tiles cover ({request.lat}, {request.lon})")
    wrong_zone = [f"{r.tile} (zone {r.utm_zone})" for r in records if r.utm_zone != zone]
    if wrong_zone:
        raise BuildError(
            f"arena is in UTM zone {zone} but needs tiles from other zones: {wrong_zone}"
        )
    log.info("tiles: %s", ", ".join(f"{r.tile} ({r.resolution})" for r in records))
    files = [bluetopo.fetch_tile(r, fetcher, cache) for r in records]
    contributors = bluetopo.merge_rats([bluetopo.read_rat(f.rat) for f in files])

    with ExitStack() as stack:
        opened: list[tuple[TileFiles, DatasetReader]] = []
        for f in files:
            ds = stack.enter_context(rasterio.open(f.geotiff))
            check_tile_crs(ds, zone, f.geotiff.name)
            opened.append((f, ds))
        # Finest resolution first, then the newest delivery, wins overlaps.
        opened.sort(key=lambda fd: fd[0].record.delivered, reverse=True)
        opened.sort(key=lambda fd: float(fd[1].res[0]))  # stable: keeps date order
        datasets = [ds for _, ds in opened]

        native = min(float(ds.res[0]) for ds in datasets)
        mpp = choose_resolution(native, request.size_m)
        corner = common_grid_corner(datasets, mpp) if mpp == native else None
        if corner is None:
            log.warning("arena grid is not aligned with the tiles; resampling bilinearly")
        grid = plan_grid(easting, northing, request.size_m, mpp, crs, snap_to=corner)
        log.info(
            "grid: %d px at %g m, origin %.2f %.2f (%s)",
            grid.size_px,
            mpp,
            grid.origin_easting,
            grid.origin_northing,
            "snapped" if corner else "not snapped",
        )
        elevation, contributor = mosaic(datasets, grid)

    mask = classify(elevation, contributor, contributors)
    max_px = int(request.max_hole_area_m2 // (mpp * mpp))
    elevation, mask, filled = fill_small_holes(elevation, mask, max_px)
    elevation[mask == MASK_NODATA] = np.nan
    _log_coverage(mask, filled)

    tide = tide_for(request.lat, request.lon)
    attribution = ATTRIBUTION
    if tide.station_id != "manual":
        attribution += " " + TIDE_ATTRIBUTION
    return build_bundle(
        name=request.name,
        title=request.title,
        center_lat=request.lat,
        center_lon=request.lon,
        crs=crs,
        meters_per_pixel=mpp,
        elevation=elevation,
        mask=mask,
        tide=tide,
        sources=[
            Source(
                dataset=bluetopo.DATASET,
                tiles=tuple(sorted(f.geotiff.name for f in files)),
                retrieved=today.isoformat(),
            )
        ],
        attribution=attribution,
        origin=(grid.origin_easting, grid.origin_northing),
    )


def _log_coverage(mask: NDArray[np.uint8], filled: int) -> None:
    total = mask.size
    counts = {v: int(np.count_nonzero(mask == v)) for v in (0, 1, 2)}
    log.info(
        "coverage: measured %.1f%%, interpolated %.1f%% (%d px filled), no data %.1f%%",
        100 * counts[MASK_MEASURED] / total,
        100 * counts[MASK_INTERPOLATED] / total,
        filled,
        100 * counts[MASK_NODATA] / total,
    )
