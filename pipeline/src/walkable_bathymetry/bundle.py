"""Arena bundle format (``format_version`` 1): build, write, read and validate.

The bundle is the only contract between the pipeline and the viewer.  The
authoritative description lives in ``AGENTS.md`` ("Arena bundle format"); keep
this module and that section in step.

A bundle directory holds ``manifest.json``, ``height.png`` (16-bit grayscale),
``mask.png`` (8-bit grayscale) and an optional ``preview.png``.
"""

from __future__ import annotations

import json
import logging
import math
import shutil
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray
from PIL import Image
from pyproj import Transformer

log = logging.getLogger(__name__)

FORMAT_VERSION = 1

MASK_NODATA = 0
MASK_MEASURED = 1
MASK_INTERPOLATED = 2
MASK_VALUES = frozenset({MASK_NODATA, MASK_MEASURED, MASK_INTERPOLATED})

HEIGHT_NODATA = 0
HEIGHT_MIN_VALID = 1
HEIGHT_MAX_VALID = 65535
MAX_HEIGHT_SCALE = 0.01  # meters per height step: 1 cm
MIN_SIZE_PX = 2
MAX_SIZE_PX = 1024

ORIGIN_EPSILON_M = 1e-6
CENTER_CRS = "EPSG:4269"  # NAD83 geographic
NAD83_UTM_EPSG_BASE = 26900  # EPSG:26901..26923 = NAD83 / UTM zones 1N..23N
NAD83_UTM_MAX_ZONE = 23

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_PNG_GRAY = 0

_MANIFEST_KEYS = (
    "format_version",
    "name",
    "title",
    "center",
    "crs",
    "origin_utm",
    "size_px",
    "meters_per_pixel",
    "height_scale",
    "height_offset",
    "elevation_range_m",
    "tide",
    "sources",
    "attribution",
)
_TIDE_KEYS = ("station_id", "station_name", "mllw", "msl", "mhhw", "default")
_SOURCE_KEYS = ("dataset", "tiles", "retrieved")


class BundleError(Exception):
    """A bundle could not be built, written or read because it is invalid."""

    def __init__(self, errors: Sequence[str]) -> None:
        self.errors = list(errors)
        super().__init__("invalid arena bundle:\n  " + "\n  ".join(self.errors))


@dataclass(frozen=True)
class Tide:
    """Tide datums from the nearest station, in meters relative to NAVD88."""

    station_id: str
    station_name: str
    mllw: float
    msl: float
    mhhw: float
    default: float


@dataclass(frozen=True)
class Source:
    dataset: str
    tiles: tuple[str, ...]
    retrieved: str  # ISO date


@dataclass(frozen=True)
class Manifest:
    format_version: int
    name: str
    title: str
    center_lat: float
    center_lon: float
    crs: str
    origin_easting: float
    origin_northing: float
    size_px: int
    meters_per_pixel: float
    height_scale: float
    height_offset: float
    elevation_min: float
    elevation_max: float
    tide: Tide
    sources: tuple[Source, ...]
    attribution: str

    def to_json(self) -> dict[str, Any]:
        """Return the manifest as a JSON object, in the order AGENTS.md shows."""
        return {
            "format_version": self.format_version,
            "name": self.name,
            "title": self.title,
            "center": {"lat": self.center_lat, "lon": self.center_lon},
            "crs": self.crs,
            "origin_utm": {"easting": self.origin_easting, "northing": self.origin_northing},
            "size_px": self.size_px,
            "meters_per_pixel": self.meters_per_pixel,
            "height_scale": self.height_scale,
            "height_offset": self.height_offset,
            "elevation_range_m": {"min": self.elevation_min, "max": self.elevation_max},
            "tide": {key: getattr(self.tide, key) for key in _TIDE_KEYS},
            "sources": [
                {"dataset": s.dataset, "tiles": list(s.tiles), "retrieved": s.retrieved}
                for s in self.sources
            ],
            "attribution": self.attribution,
        }

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> Manifest:
        """Build a manifest from JSON that has already passed validation."""
        tide = data["tide"]
        return cls(
            format_version=int(data["format_version"]),
            name=str(data["name"]),
            title=str(data["title"]),
            center_lat=float(data["center"]["lat"]),
            center_lon=float(data["center"]["lon"]),
            crs=str(data["crs"]),
            origin_easting=float(data["origin_utm"]["easting"]),
            origin_northing=float(data["origin_utm"]["northing"]),
            size_px=int(data["size_px"]),
            meters_per_pixel=float(data["meters_per_pixel"]),
            height_scale=float(data["height_scale"]),
            height_offset=float(data["height_offset"]),
            elevation_min=float(data["elevation_range_m"]["min"]),
            elevation_max=float(data["elevation_range_m"]["max"]),
            tide=Tide(
                station_id=str(tide["station_id"]),
                station_name=str(tide["station_name"]),
                mllw=float(tide["mllw"]),
                msl=float(tide["msl"]),
                mhhw=float(tide["mhhw"]),
                default=float(tide["default"]),
            ),
            sources=tuple(
                Source(
                    dataset=str(s["dataset"]),
                    tiles=tuple(str(t) for t in s["tiles"]),
                    retrieved=str(s["retrieved"]),
                )
                for s in data["sources"]
            ),
            attribution=str(data["attribution"]),
        )


@dataclass(frozen=True)
class Bundle:
    manifest: Manifest
    height: NDArray[np.uint16]  # raw pixel values, 0 = no data
    mask: NDArray[np.uint8]

    def elevation(self) -> NDArray[np.float64]:
        """Decoded elevations in meters (NAVD88), NaN where there is no data."""
        m = self.manifest
        elev = self.height.astype(np.float64) * m.height_scale + m.height_offset
        elev[self.height == HEIGHT_NODATA] = np.nan
        return elev


# --- geometry -------------------------------------------------------------


def utm_zone(lon: float) -> int:
    """UTM zone number (1-60) containing a longitude."""
    return min(int((lon + 180.0) // 6.0) + 1, 60)


def nad83_utm_crs(lon: float) -> str:
    """The NAD83 UTM north CRS for the zone containing ``lon``."""
    zone = utm_zone(lon)
    if zone > NAD83_UTM_MAX_ZONE:
        raise BundleError([f"longitude {lon} is in UTM zone {zone}, outside NAD83 zones 1-23"])
    return f"EPSG:{NAD83_UTM_EPSG_BASE + zone}"


def project_center(lat: float, lon: float, crs: str) -> tuple[float, float]:
    """Project a NAD83 lat/lon into ``crs``; returns (easting, northing)."""
    transformer = Transformer.from_crs(CENTER_CRS, crs, always_xy=True)
    easting, northing = transformer.transform(lon, lat)
    return float(easting), float(northing)


def pixel_center_utm(manifest: Manifest, row: int, col: int) -> tuple[float, float]:
    """UTM (easting, northing) of a pixel center.  Row 0 is north, column 0 west."""
    half = manifest.size_px / 2
    mpp = manifest.meters_per_pixel
    easting = manifest.origin_easting + (col + 0.5 - half) * mpp
    northing = manifest.origin_northing - (row + 0.5 - half) * mpp
    return easting, northing


# --- quantization ---------------------------------------------------------


def _decode(pixel: int, scale: float, offset: float) -> float:
    return pixel * scale + offset


def quantize(elevation: NDArray[np.float64]) -> tuple[NDArray[np.uint16], float, float]:
    """Quantize elevations (NaN = no data) to 16-bit pixels.

    Returns ``(pixels, height_scale, height_offset)``.  The lowest valid
    elevation maps to 1 and the highest to 65535; NaN maps to 0.
    """
    valid = ~np.isnan(elevation)
    if not valid.any():
        raise BundleError(["no valid elevation data to quantize"])
    lo = float(np.min(elevation[valid]))
    hi = float(np.max(elevation[valid]))
    steps = HEIGHT_MAX_VALID - HEIGHT_MIN_VALID
    span = hi - lo
    if span > MAX_HEIGHT_SCALE * steps:
        raise BundleError(
            [
                f"elevation range {span:.2f} m is too large for 1 cm precision "
                f"(limit {MAX_HEIGHT_SCALE * steps:.2f} m)"
            ]
        )
    scale = span / steps if span > 0 else 0.001
    offset = lo - HEIGHT_MIN_VALID * scale
    pixels = np.zeros(elevation.shape, dtype=np.uint16)
    scaled = np.rint((elevation[valid] - offset) / scale)
    pixels[valid] = np.clip(scaled, HEIGHT_MIN_VALID, HEIGHT_MAX_VALID).astype(np.uint16)
    return pixels, scale, offset


# --- building -------------------------------------------------------------


def build_bundle(
    *,
    name: str,
    title: str,
    center_lat: float,
    center_lon: float,
    crs: str,
    meters_per_pixel: float,
    elevation: NDArray[np.float64],
    mask: NDArray[np.uint8],
    tide: Tide,
    sources: Sequence[Source],
    attribution: str,
    origin: tuple[float, float] | None = None,
) -> Bundle:
    """Quantize a square elevation grid and assemble an in-memory bundle.

    ``elevation`` is in meters relative to NAVD88, NaN where there is no data,
    and must be NaN exactly where ``mask`` is 0.  ``origin`` is the UTM
    (easting, northing) of the grid center; by default it is the center
    projected into ``crs``.  Pass it when the grid was snapped to a source
    grid.  Nothing is written to disk.
    """
    errors: list[str] = []
    if elevation.ndim != 2 or elevation.shape[0] != elevation.shape[1]:
        raise BundleError([f"elevation grid must be square, got shape {elevation.shape}"])
    if mask.shape != elevation.shape:
        errors.append(f"mask shape {mask.shape} differs from elevation shape {elevation.shape}")
    else:
        bad = sorted(set(np.unique(mask).tolist()) - MASK_VALUES)
        if bad:
            errors.append(f"mask has values outside 0-2: {bad}")
        if not np.array_equal(np.isnan(elevation), mask == MASK_NODATA):
            errors.append("elevation NaN and mask 0 must agree on which cells have no data")
    if errors:
        raise BundleError(errors)

    pixels, scale, offset = quantize(elevation)
    valid_pixels = pixels[pixels != HEIGHT_NODATA]
    easting, northing = origin or project_center(center_lat, center_lon, crs)
    manifest = Manifest(
        format_version=FORMAT_VERSION,
        name=name,
        title=title,
        center_lat=center_lat,
        center_lon=center_lon,
        crs=crs,
        origin_easting=easting,
        origin_northing=northing,
        size_px=int(elevation.shape[0]),
        meters_per_pixel=meters_per_pixel,
        height_scale=scale,
        height_offset=offset,
        elevation_min=_decode(int(valid_pixels.min()), scale, offset),
        elevation_max=_decode(int(valid_pixels.max()), scale, offset),
        tide=tide,
        sources=tuple(sources),
        attribution=attribution,
    )
    return Bundle(manifest=manifest, height=pixels, mask=mask.astype(np.uint8))


# --- writing and reading --------------------------------------------------


def write_bundle(bundle: Bundle, out_dir: Path) -> None:
    """Write a bundle to ``out_dir``, validating it before it replaces anything.

    The files are written to a temporary sibling directory and validated
    there.  Only a valid bundle is moved into place.  An existing bundle at
    ``out_dir`` is replaced whole, so stale files such as an old
    ``preview.png`` do not survive.
    """
    out_dir = Path(out_dir)
    if out_dir.exists() and not _is_replaceable(out_dir):
        raise BundleError([f"{out_dir} exists and is not an arena bundle; refusing to replace it"])
    out_dir.parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=f".{out_dir.name}.tmp-", dir=out_dir.parent))
    try:
        manifest_text = json.dumps(bundle.manifest.to_json(), indent=2) + "\n"
        (tmp / "manifest.json").write_text(manifest_text, encoding="utf-8")
        Image.fromarray(bundle.height.astype(np.uint16)).save(tmp / "height.png", optimize=True)
        Image.fromarray(bundle.mask.astype(np.uint8)).save(tmp / "mask.png", optimize=True)
        errors = validate_bundle(tmp, expected_name=out_dir.name)
        if errors:
            raise BundleError(errors)
        if out_dir.exists():
            shutil.rmtree(out_dir)
        tmp.rename(out_dir)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    log.info("wrote arena bundle %s (%d px)", out_dir, bundle.manifest.size_px)


def _is_replaceable(path: Path) -> bool:
    return path.is_dir() and (not any(path.iterdir()) or (path / "manifest.json").is_file())


def read_bundle(path: Path) -> Bundle:
    """Validate and load a bundle directory."""
    path = Path(path)
    errors = validate_bundle(path)
    if errors:
        raise BundleError(errors)
    data = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
    return Bundle(
        manifest=Manifest.from_json(data),
        height=_load_png(path / "height.png").astype(np.uint16),
        mask=_load_png(path / "mask.png").astype(np.uint8),
    )


# --- validation -----------------------------------------------------------


def validate_bundle(path: Path, expected_name: str | None = None) -> list[str]:
    """Check a bundle directory against the format; return a list of errors.

    ``expected_name`` is the name the manifest must carry; it defaults to
    the directory's own name.
    """
    path = Path(path)
    manifest_path = path / "manifest.json"
    if not manifest_path.is_file():
        return [f"{manifest_path}: missing manifest.json"]
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        return [f"manifest.json: cannot parse: {exc}"]
    if not isinstance(data, dict):
        return ["manifest.json: top level must be an object"]

    errors = _validate_manifest(data, expected_name or path.name)
    size = data.get("size_px")
    if errors or not isinstance(size, int):
        # Image checks depend on a sound manifest; report manifest errors first.
        return errors
    errors += _validate_images(path, data)
    return errors


def _is_number(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


def _is_text(value: object) -> bool:
    return isinstance(value, str) and value.strip() != ""


def _check_keys(obj: object, keys: Sequence[str], where: str, errors: list[str]) -> bool:
    if not isinstance(obj, dict):
        errors.append(f"{where}: must be an object")
        return False
    missing = [k for k in keys if k not in obj]
    unknown = sorted(set(obj) - set(keys))
    if missing:
        errors.append(f"{where}: missing keys {missing}")
    if unknown:
        errors.append(f"{where}: unknown keys {unknown}")
    return not missing


def _validate_manifest(data: dict[str, Any], expected_name: str) -> list[str]:
    errors: list[str] = []
    if not _check_keys(data, _MANIFEST_KEYS, "manifest", errors):
        return errors

    if data["format_version"] != FORMAT_VERSION or isinstance(data["format_version"], bool):
        errors.append(f"format_version: expected {FORMAT_VERSION}, got {data['format_version']!r}")
    for key in ("name", "title", "attribution"):
        if not _is_text(data[key]):
            errors.append(f"{key}: must be a non-empty string")
    if data["name"] != expected_name:
        errors.append(f"name: {data['name']!r} does not match directory {expected_name!r}")

    center_ok = _check_keys(data["center"], ("lat", "lon"), "center", errors)
    if center_ok:
        lat, lon = data["center"]["lat"], data["center"]["lon"]
        if not (_is_number(lat) and _is_number(lon)):
            errors.append("center: lat and lon must be numbers")
            center_ok = False
        elif not (0.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            errors.append(f"center: ({lat}, {lon}) is not in the northern hemisphere")
            center_ok = False

    crs_ok = _validate_crs(data["crs"], data["center"] if center_ok else None, errors)

    size = data["size_px"]
    size_ok = isinstance(size, int) and not isinstance(size, bool)
    if not size_ok or not MIN_SIZE_PX <= size <= MAX_SIZE_PX:
        errors.append(f"size_px: must be an integer from {MIN_SIZE_PX} to {MAX_SIZE_PX}")
    mpp = data["meters_per_pixel"]
    if not (_is_number(mpp) and mpp > 0):
        errors.append("meters_per_pixel: must be a positive number")

    origin = data["origin_utm"]
    if _check_keys(origin, ("easting", "northing"), "origin_utm", errors):
        e, n = origin["easting"], origin["northing"]
        if not (_is_number(e) and _is_number(n)):
            errors.append("origin_utm: easting and northing must be numbers")
        elif center_ok and crs_ok and _is_number(mpp) and mpp > 0:
            pe, pn = project_center(data["center"]["lat"], data["center"]["lon"], data["crs"])
            # Per axis, so a grid snapped to a source grid always passes.
            off = max(abs(e - pe), abs(n - pn))
            if off > mpp / 2 + ORIGIN_EPSILON_M:
                errors.append(
                    f"origin_utm: {off:.2f} m from the projected center on one axis "
                    f"(limit half a pixel, {mpp / 2} m)"
                )

    scale, offset = data["height_scale"], data["height_offset"]
    if not (_is_number(scale) and 0 < scale <= MAX_HEIGHT_SCALE):
        errors.append(f"height_scale: must be a number in (0, {MAX_HEIGHT_SCALE}]")
    if not _is_number(offset):
        errors.append("height_offset: must be a number")

    rng = data["elevation_range_m"]
    if _check_keys(rng, ("min", "max"), "elevation_range_m", errors):
        if not (_is_number(rng["min"]) and _is_number(rng["max"])):
            errors.append("elevation_range_m: min and max must be numbers")
        elif rng["min"] > rng["max"]:
            errors.append("elevation_range_m: min is greater than max")

    _validate_tide(data["tide"], errors)
    _validate_sources(data["sources"], errors)
    return errors


def _validate_crs(crs: object, center: dict[str, Any] | None, errors: list[str]) -> bool:
    prefix = "EPSG:"
    code = crs[len(prefix) :] if isinstance(crs, str) and crs.startswith(prefix) else ""
    zone = int(code) - NAD83_UTM_EPSG_BASE if code.isdigit() else 0
    if not 1 <= zone <= NAD83_UTM_MAX_ZONE:
        errors.append(f"crs: {crs!r} is not a NAD83 UTM north zone (EPSG:26901-26923)")
        return False
    if center is not None:
        expected = utm_zone(center["lon"])
        if zone != expected:
            errors.append(f"crs: {crs} is zone {zone}, but the center is in zone {expected}")
            return False
    return True


def _validate_tide(tide: object, errors: list[str]) -> None:
    if not _check_keys(tide, _TIDE_KEYS, "tide", errors):
        return
    assert isinstance(tide, dict)
    for key in ("station_id", "station_name"):
        if not _is_text(tide[key]):
            errors.append(f"tide.{key}: must be a non-empty string")
    levels = {k: tide[k] for k in ("mllw", "msl", "mhhw", "default")}
    bad = [k for k, v in levels.items() if not _is_number(v)]
    if bad:
        errors.append(f"tide: {bad} must be numbers")
        return
    mllw, msl, mhhw, default = levels["mllw"], levels["msl"], levels["mhhw"], levels["default"]
    if not mllw < mhhw:
        errors.append(f"tide: mllw ({mllw}) must be below mhhw ({mhhw})")
    if not mllw <= msl <= mhhw:
        errors.append(f"tide: msl ({msl}) must lie between mllw and mhhw")
    if not mllw <= default <= mhhw:
        errors.append(f"tide: default ({default}) must lie between mllw and mhhw")


def _validate_sources(sources: object, errors: list[str]) -> None:
    if not isinstance(sources, list):
        errors.append("sources: must be a list")
        return
    for i, source in enumerate(sources):
        where = f"sources[{i}]"
        if not _check_keys(source, _SOURCE_KEYS, where, errors):
            continue
        assert isinstance(source, dict)
        if not _is_text(source["dataset"]):
            errors.append(f"{where}.dataset: must be a non-empty string")
        tiles = source["tiles"]
        if not (isinstance(tiles, list) and all(_is_text(t) for t in tiles)):
            errors.append(f"{where}.tiles: must be a list of strings")
        try:
            date.fromisoformat(source["retrieved"])
        except (TypeError, ValueError):
            errors.append(f"{where}.retrieved: must be an ISO date, got {source['retrieved']!r}")


def _png_header(path: Path) -> tuple[int, int, int, int] | None:
    """Return (width, height, bit depth, color type), or None if not a PNG."""
    with path.open("rb") as f:
        head = f.read(26)
    if len(head) < 26 or head[:8] != _PNG_SIGNATURE or head[12:16] != b"IHDR":
        return None
    width = int.from_bytes(head[16:20], "big")
    height = int.from_bytes(head[20:24], "big")
    return width, height, head[24], head[25]


def _load_png(path: Path) -> NDArray[Any]:
    with Image.open(path) as img:
        return np.asarray(img)


def _check_png(
    path: Path, size: int, depth: int, what: str, errors: list[str]
) -> NDArray[Any] | None:
    if not path.is_file():
        errors.append(f"{path.name}: missing")
        return None
    header = _png_header(path)
    if header is None:
        errors.append(f"{path.name}: not a PNG file")
        return None
    width, height, bit_depth, color = header
    if (bit_depth, color) != (depth, _PNG_GRAY):
        errors.append(f"{path.name}: must be {what}, got bit depth {bit_depth}, color type {color}")
        return None
    if (width, height) != (size, size):
        errors.append(f"{path.name}: must be {size}x{size}, got {width}x{height}")
        return None
    return _load_png(path)


def _validate_images(path: Path, data: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    size: int = data["size_px"]
    height = _check_png(path / "height.png", size, 16, "16-bit grayscale", errors)
    mask = _check_png(path / "mask.png", size, 8, "8-bit grayscale", errors)

    if mask is not None:
        bad = sorted(set(np.unique(mask).tolist()) - MASK_VALUES)
        if bad:
            errors.append(f"mask.png: values outside 0-2: {bad}")

    if height is not None and mask is not None:
        if not np.array_equal(height == HEIGHT_NODATA, mask == MASK_NODATA):
            count = int(np.count_nonzero((height == HEIGHT_NODATA) != (mask == MASK_NODATA)))
            errors.append(f"height.png and mask.png do not agree on no data at {count} pixels")
        valid = height[height != HEIGHT_NODATA]
        if valid.size == 0:
            errors.append("height.png: no valid elevation data")
        else:
            scale, offset = data["height_scale"], data["height_offset"]
            actual = (
                _decode(int(valid.min()), scale, offset),
                _decode(int(valid.max()), scale, offset),
            )
            stated = (data["elevation_range_m"]["min"], data["elevation_range_m"]["max"])
            if not all(
                math.isclose(a, s, abs_tol=1e-9) for a, s in zip(actual, stated, strict=True)
            ):
                errors.append(
                    f"elevation_range_m: states {stated}, but the data decodes to {actual}"
                )

    preview = path / "preview.png"
    if preview.exists() and _png_header(preview) is None:
        errors.append("preview.png: not a PNG file")
    return errors


# --- index ----------------------------------------------------------------

INDEX_FILE = "index.json"


def build_index(root: Path, include_dev: bool = False) -> dict[str, Any]:
    """The ``index.json`` object for every valid bundle directly under ``root``.

    Names starting with ``_`` are development arenas, left out unless
    ``include_dev``.  Invalid bundles are an error, not silently skipped.
    """
    root = Path(root)
    entries: list[dict[str, str]] = []
    errors: list[str] = []
    for path in sorted(p for p in root.iterdir() if (p / "manifest.json").is_file()):
        if path.name.startswith("_") and not include_dev:
            continue
        problems = validate_bundle(path)
        if problems:
            errors += [f"{path.name}: {p}" for p in problems]
            continue
        data = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
        entry = {"name": data["name"], "title": data["title"], "path": path.name}
        if (path / "preview.png").is_file():
            entry["preview"] = f"{path.name}/preview.png"
        entries.append(entry)
    if errors:
        raise BundleError(errors)
    return {"arenas": entries}


def write_index(root: Path, include_dev: bool = False) -> Path:
    index = build_index(root, include_dev)
    path = Path(root) / INDEX_FILE
    path.write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")
    log.info("wrote %s (%d arenas)", path, len(index["arenas"]))
    return path
