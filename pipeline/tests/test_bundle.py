"""Tests for the arena bundle writer, reader and validator."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from numpy.typing import NDArray
from PIL import Image

from walkable_bathymetry.bundle import (
    FORMAT_VERSION,
    MAX_HEIGHT_SCALE,
    Bundle,
    BundleError,
    Source,
    Tide,
    build_bundle,
    pixel_center_utm,
    project_center,
    quantize,
    read_bundle,
    validate_bundle,
    write_bundle,
)

LAT, LON = 41.40, -71.50
CRS = "EPSG:26919"
TIDE = Tide(
    station_id="TEST001",
    station_name="Test station",
    mllw=-0.5,
    msl=0.0,
    mhhw=0.6,
    default=0.0,
)
SOURCES = (Source(dataset="NOAA BlueTopo", tiles=("TILE_A",), retrieved="2026-12-03"),)


def _elevation(size: int = 8) -> NDArray[np.float64]:
    rows, cols = np.mgrid[0:size, 0:size]
    return -5.0 + 0.5 * rows - 0.25 * cols


def _bundle(
    name: str = "test-arena",
    elevation: NDArray[np.float64] | None = None,
    mask: NDArray[np.uint8] | None = None,
    crs: str = CRS,
) -> Bundle:
    elev = _elevation() if elevation is None else elevation
    m = np.ones(elev.shape, dtype=np.uint8) if mask is None else mask
    return build_bundle(
        name=name,
        title="Test arena",
        center_lat=LAT,
        center_lon=LON,
        crs=crs,
        meters_per_pixel=2.0,
        elevation=elev,
        mask=m,
        tide=TIDE,
        sources=SOURCES,
        attribution="Bathymetry: NOAA Office of Coast Survey, BlueTopo (CC0).",
    )


@pytest.fixture
def written(tmp_path: Path) -> Path:
    out = tmp_path / "test-arena"
    write_bundle(_bundle(), out)
    return out


def _edit_manifest(path: Path, change: Any) -> None:
    manifest_path = path / "manifest.json"
    data = json.loads(manifest_path.read_text())
    change(data)
    manifest_path.write_text(json.dumps(data))


def _png_header(path: Path) -> tuple[int, int]:
    """Return (bit depth, color type) from a PNG's IHDR chunk."""
    raw = path.read_bytes()
    return raw[24], raw[25]


# --- quantization ---------------------------------------------------------


def test_quantize_uses_full_range_and_reserves_zero() -> None:
    elev = np.array([[-8.0, np.nan], [0.0, 3.0]])
    pixels, scale, offset = quantize(elev)
    assert pixels.dtype == np.uint16
    assert pixels[0, 1] == 0
    assert pixels[0, 0] == 1
    assert pixels[1, 1] == 65535
    decoded = pixels[0, 0] * scale + offset
    assert decoded == pytest.approx(-8.0, abs=1e-9)


def test_quantize_round_trip_error_is_within_half_a_step() -> None:
    rng = np.random.default_rng(0)
    elev = rng.uniform(-30.0, 5.0, size=(64, 64))
    pixels, scale, offset = quantize(elev)
    decoded = pixels.astype(np.float64) * scale + offset
    assert np.max(np.abs(decoded - elev)) <= scale / 2 + 1e-12
    assert scale <= MAX_HEIGHT_SCALE


def test_quantize_constant_field() -> None:
    elev = np.full((4, 4), -2.5)
    pixels, scale, offset = quantize(elev)
    assert scale > 0
    assert np.all(pixels > 0)
    assert np.allclose(pixels * scale + offset, -2.5)


def test_quantize_rejects_too_large_a_range() -> None:
    with pytest.raises(BundleError, match="range"):
        quantize(np.array([[-700.0, 0.0]]))


def test_quantize_rejects_all_nodata() -> None:
    with pytest.raises(BundleError, match="no valid"):
        quantize(np.full((2, 2), np.nan))


# --- build_bundle ---------------------------------------------------------


def test_build_bundle_fills_manifest() -> None:
    b = _bundle()
    m = b.manifest
    assert m.format_version == FORMAT_VERSION
    assert m.size_px == 8
    assert m.elevation_min == pytest.approx(float(_elevation().min()), abs=m.height_scale)
    assert m.elevation_max == pytest.approx(float(_elevation().max()), abs=m.height_scale)
    easting, northing = project_center(LAT, LON, CRS)
    assert m.origin_easting == easting
    assert m.origin_northing == northing


def test_build_bundle_rejects_nodata_disagreement() -> None:
    elev = _elevation()
    elev[0, 0] = np.nan
    with pytest.raises(BundleError, match="agree"):
        _bundle(elevation=elev)


def test_build_bundle_rejects_bad_mask_values() -> None:
    mask = np.ones((8, 8), dtype=np.uint8)
    mask[1, 1] = 3
    with pytest.raises(BundleError, match="mask"):
        _bundle(mask=mask)


def test_build_bundle_rejects_non_square() -> None:
    with pytest.raises(BundleError, match="square"):
        _bundle(elevation=np.zeros((4, 6)), mask=np.ones((4, 6), dtype=np.uint8))


# --- grid conventions -----------------------------------------------------


def test_pixel_center_formula_even_size() -> None:
    m = _bundle().manifest  # 8 px at 2 m
    e, n = pixel_center_utm(m, 0, 0)
    assert e == pytest.approx(m.origin_easting - 7.0)
    assert n == pytest.approx(m.origin_northing + 7.0)
    e, n = pixel_center_utm(m, 7, 7)
    assert e == pytest.approx(m.origin_easting + 7.0)
    assert n == pytest.approx(m.origin_northing - 7.0)


def test_pixel_center_formula_odd_size_hits_origin() -> None:
    m = _bundle(elevation=np.full((5, 5), -1.0), mask=np.ones((5, 5), dtype=np.uint8)).manifest
    assert pixel_center_utm(m, 2, 2) == pytest.approx((m.origin_easting, m.origin_northing))


def test_origin_override_within_half_pixel_per_axis(tmp_path: Path) -> None:
    e, n = project_center(LAT, LON, CRS)
    # 1 m off on both axes: 1.41 m diagonally, but within half a 2 m pixel per axis.
    b = build_bundle(
        name="test-arena",
        title="t",
        center_lat=LAT,
        center_lon=LON,
        crs=CRS,
        meters_per_pixel=2.0,
        elevation=_elevation(),
        mask=np.ones((8, 8), dtype=np.uint8),
        tide=TIDE,
        sources=SOURCES,
        attribution="a",
        origin=(e + 1.0, n - 1.0),
    )
    assert b.manifest.origin_easting == e + 1.0
    write_bundle(b, tmp_path / "test-arena")


def test_origin_more_than_half_pixel_off_on_one_axis(written: Path) -> None:
    _edit_manifest(
        written, lambda d: d["origin_utm"].update(northing=d["origin_utm"]["northing"] + 1.1)
    )
    assert any("origin_utm" in e for e in validate_bundle(written))


# --- write / read ---------------------------------------------------------


def test_round_trip(written: Path) -> None:
    original = _bundle()
    loaded = read_bundle(written)
    assert loaded.manifest == original.manifest
    assert np.array_equal(loaded.height, original.height)
    assert np.array_equal(loaded.mask, original.mask)
    assert np.allclose(loaded.elevation(), _elevation(), atol=original.manifest.height_scale)


def test_round_trip_preserves_nodata(tmp_path: Path) -> None:
    elev = _elevation()
    mask = np.ones((8, 8), dtype=np.uint8)
    elev[2:4, 2:4] = np.nan
    mask[2:4, 2:4] = 0
    mask[5, 5] = 2
    write_bundle(_bundle(elevation=elev, mask=mask), tmp_path / "test-arena")
    loaded = read_bundle(tmp_path / "test-arena")
    assert np.array_equal(np.isnan(loaded.elevation()), np.isnan(elev))
    assert loaded.mask[5, 5] == 2


def test_png_formats(written: Path) -> None:
    assert _png_header(written / "height.png") == (16, 0)
    assert _png_header(written / "mask.png") == (8, 0)


def test_manifest_key_order_matches_spec(written: Path) -> None:
    data = json.loads((written / "manifest.json").read_text())
    assert list(data) == [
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
    ]


def test_write_replaces_existing_bundle(tmp_path: Path) -> None:
    out = tmp_path / "test-arena"
    write_bundle(_bundle(), out)
    (out / "preview.png").write_bytes(b"stale")
    write_bundle(_bundle(), out)
    assert not (out / "preview.png").exists()


def test_write_failing_validation_leaves_nothing(tmp_path: Path) -> None:
    out = tmp_path / "test-arena"
    with pytest.raises(BundleError, match="zone"):
        write_bundle(_bundle(crs="EPSG:26918"), out)
    assert not out.exists()
    assert list(tmp_path.iterdir()) == []


def test_read_rejects_invalid_bundle(written: Path) -> None:
    _edit_manifest(written, lambda d: d.update(format_version=2))
    with pytest.raises(BundleError, match="format_version"):
        read_bundle(written)


# --- validation -----------------------------------------------------------


def test_valid_bundle_has_no_errors(written: Path) -> None:
    assert validate_bundle(written) == []


def _set(path: list[str], value: Any) -> Any:
    def change(d: dict[str, Any]) -> None:
        target = d
        for key in path[:-1]:
            target = target[key]
        target[path[-1]] = value

    return change


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (_set(["format_version"], 2), "format_version"),
        (_set(["name"], "other"), "directory"),
        (_set(["surprise"], 1), "unknown"),
        (lambda d: d.pop("title"), "title"),
        (_set(["crs"], "EPSG:4326"), "NAD83 UTM"),
        (_set(["crs"], "EPSG:26918"), "zone"),
        (_set(["origin_utm", "easting"], 0.0), "origin_utm"),
        (_set(["size_px"], 9), "9x9"),
        (_set(["meters_per_pixel"], -1.0), "meters_per_pixel"),
        (_set(["height_scale"], 0.05), "height_scale"),
        (_set(["elevation_range_m", "min"], -100.0), "elevation_range_m"),
        (_set(["tide", "mllw"], 1.0), "tide"),
        (_set(["tide", "default"], 5.0), "tide"),
        (_set(["tide", "station_id"], 7), "station_id"),
        (_set(["sources"], [{"dataset": "x", "tiles": [], "retrieved": "yesterday"}]), "date"),
        (_set(["attribution"], ""), "attribution"),
        (_set(["center", "lat"], True), "center"),
    ],
)
def test_manifest_errors(written: Path, change: Any, message: str) -> None:
    _edit_manifest(written, change)
    errors = validate_bundle(written)
    assert any(message in e for e in errors), errors


def test_missing_files(tmp_path: Path) -> None:
    errors = validate_bundle(tmp_path)
    assert any("manifest.json" in e for e in errors)


def test_missing_height_png(written: Path) -> None:
    (written / "height.png").unlink()
    assert any("height.png" in e for e in validate_bundle(written))


def test_wrong_dimensions(written: Path) -> None:
    Image.fromarray(np.ones((4, 4), dtype=np.uint8)).save(written / "mask.png")
    assert any("mask.png" in e and "8x8" in e for e in validate_bundle(written))


def test_height_must_be_16_bit(written: Path) -> None:
    Image.fromarray(np.ones((8, 8), dtype=np.uint8)).save(written / "height.png")
    assert any("16-bit" in e for e in validate_bundle(written))


def test_bad_mask_value(written: Path) -> None:
    mask = np.ones((8, 8), dtype=np.uint8)
    mask[0, 0] = 3
    Image.fromarray(mask).save(written / "mask.png")
    assert any("mask.png" in e and "3" in e for e in validate_bundle(written))


def test_height_zero_under_data_mask(written: Path) -> None:
    height = np.asarray(Image.open(written / "height.png")).copy()
    height[0, 0] = 0
    Image.fromarray(height).save(written / "height.png")
    assert any("agree" in e for e in validate_bundle(written))


def test_mask_zero_over_valid_height(written: Path) -> None:
    mask = np.ones((8, 8), dtype=np.uint8)
    mask[0, 0] = 0
    Image.fromarray(mask).save(written / "mask.png")
    assert any("agree" in e for e in validate_bundle(written))


def test_preview_must_be_png_if_present(written: Path) -> None:
    (written / "preview.png").write_bytes(b"not a png")
    assert any("preview.png" in e for e in validate_bundle(written))
