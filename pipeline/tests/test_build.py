"""Arena build steps, and an offline end-to-end build."""

from __future__ import annotations

import hashlib
from datetime import date
from pathlib import Path

import numpy as np
import pytest
import rasterio
from conftest import FIXTURES, FakeFetcher, SchemeTile, write_tile_scheme
from numpy.typing import NDArray
from pyproj import Transformer
from rasterio.transform import from_origin
from shapely.geometry import box

from walkable_bathymetry.build import (
    ArenaRequest,
    BuildError,
    build_arena,
    check_tile_crs,
    choose_resolution,
    classify,
    common_grid_corner,
    fill_small_holes,
    mosaic,
    plan_grid,
)
from walkable_bathymetry.bundle import project_center, read_bundle, write_bundle
from walkable_bathymetry.sources import bluetopo
from walkable_bathymetry.sources.bluetopo import Contributor
from walkable_bathymetry.sources.tides import STATIONS_URL, datums_url, find_tide

CRS_19 = "EPSG:26919"
COMPOUND_19 = "EPSG:26919+5703"
NEWPORT = (41.480, -71.335)
GENERALIZATION = 0
SURVEY = 106871


def _contributors() -> dict[int, Contributor]:
    return {
        GENERALIZATION: Contributor(GENERALIZATION, False, "NBS Generalization", "OCS", "", ""),
        SURVEY: Contributor(SURVEY, True, "H11930_MB_50cm_MLLW_1of3", "OCS", "", ""),
    }


def _write_tile(
    path: Path,
    left: float,
    top: float,
    elevation: NDArray[np.float64],
    contributor: NDArray[np.float64],
    res: float = 4.0,
    crs: str = COMPOUND_19,
) -> Path:
    h, w = elevation.shape
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        width=w,
        height=h,
        count=3,
        dtype="float32",
        crs=rasterio.crs.CRS.from_user_input(crs),
        transform=from_origin(left, top, res, res),
        nodata=float("nan"),
    ) as ds:
        ds.write(elevation.astype("float32"), 1)
        ds.write(np.full((h, w), 0.5, dtype="float32"), 2)
        ds.write(contributor.astype("float32"), 3)
    return path


def _rat_xml(contributors: dict[int, Contributor]) -> bytes:
    fields = [
        "value",
        "count",
        "bathy_coverage",
        "source_survey_id",
        "source_institution",
        "survey_date_start",
        "survey_date_end",
    ]
    defs = "".join(f"<FieldDefn><Name>{f}</Name></FieldDefn>" for f in fields)
    rows = "".join(
        "<Row>"
        + "".join(
            f"<F>{v}</F>"
            for v in (
                c.value,
                1,
                int(c.bathy_coverage),
                c.source_survey_id,
                c.source_institution,
                c.survey_date_start,
                c.survey_date_end,
            )
        )
        + "</Row>"
        for c in contributors.values()
    )
    return (
        '<PAMDataset><PAMRasterBand band="3"><GDALRasterAttributeTable>'
        f"{defs}{rows}</GDALRasterAttributeTable></PAMRasterBand></PAMDataset>"
    ).encode()


# --- grid -----------------------------------------------------------------


def test_plan_grid_without_snap_is_centered() -> None:
    g = plan_grid(1000.0, 2000.0, 1000.0, 4.0, CRS_19)
    assert g.size_px == 250
    assert (g.origin_easting, g.origin_northing) == (1000.0, 2000.0)
    assert g.bounds == (500.0, 1500.0, 1500.0, 2500.0)


@pytest.mark.parametrize("east", [1000.0, 1001.3, 1002.0, 1003.9])
def test_plan_grid_snaps_edges_onto_source_grid(east: float) -> None:
    g = plan_grid(east, 2000.7, 1000.0, 4.0, CRS_19, snap_to=(2.0, 2.0))
    west, south, _, _ = g.bounds
    assert (west - 2.0) % 4.0 == pytest.approx(0.0)
    assert (south - 2.0) % 4.0 == pytest.approx(0.0)
    assert abs(g.origin_easting - east) <= 2.0
    assert abs(g.origin_northing - 2000.7) <= 2.0


def test_plan_grid_rejects_oversize() -> None:
    with pytest.raises(BuildError, match="px"):
        plan_grid(0.0, 0.0, 5000.0, 4.0, CRS_19)


def test_choose_resolution_caps_size() -> None:
    assert choose_resolution(4.0, 1000.0) == 4.0
    assert choose_resolution(2.0, 4096.0) == 4.0


def test_common_grid_corner(tmp_path: Path) -> None:
    z = np.zeros((4, 4))
    a = _write_tile(tmp_path / "a.tif", 286554.0, 4586334.0, z, z)
    b = _write_tile(tmp_path / "b.tif", 286798.0, 4594662.0, z, z)
    c = _write_tile(tmp_path / "c.tif", 286799.0, 4594662.0, z, z)
    with rasterio.open(a) as da, rasterio.open(b) as db, rasterio.open(c) as dc:
        assert common_grid_corner([da, db], 4.0) == (286554.0, 4586334.0)
        assert common_grid_corner([da, dc], 4.0) is None
        assert common_grid_corner([da], 2.0) is None


# --- tile CRS -------------------------------------------------------------


@pytest.mark.parametrize(
    ("crs", "message"),
    [("EPSG:26918+5703", "26918"), ("EPSG:26919", "vertical"), ("EPSG:4326", "expected")],
)
def test_check_tile_crs_rejects(tmp_path: Path, crs: str, message: str) -> None:
    z = np.zeros((4, 4))
    path = _write_tile(tmp_path / "t.tif", 0.0, 16.0, z, z, crs=crs)
    with rasterio.open(path) as ds, pytest.raises(BuildError, match=message):
        check_tile_crs(ds, 19, "t.tif")


def test_check_tile_crs_accepts_bluetopo(tmp_path: Path) -> None:
    z = np.zeros((4, 4))
    with rasterio.open(_write_tile(tmp_path / "t.tif", 0.0, 16.0, z, z)) as ds:
        check_tile_crs(ds, 19, "t.tif")


# --- mosaic ---------------------------------------------------------------


def test_mosaic_on_aligned_grid_copies_values_exactly(tmp_path: Path) -> None:
    rng = np.random.default_rng(1)
    elev = rng.uniform(-10, 0, (40, 40))
    contrib = np.full((40, 40), float(SURVEY))
    path = _write_tile(tmp_path / "t.tif", 1002.0, 2162.0, elev, contrib)
    grid = plan_grid(1082.0, 2082.0, 80.0, 4.0, CRS_19, snap_to=(1002.0, 2162.0))
    with rasterio.open(path) as ds:
        out_elev, out_contrib = mosaic([ds], grid)
    # Grid west edge 1042 = tile column 10; north edge 2122 = tile row 10.
    expected = elev.astype("float32")[10:30, 10:30]
    assert np.array_equal(out_elev, expected.astype(np.float64))
    assert np.all(out_contrib == SURVEY)


def test_mosaic_first_dataset_wins_overlap(tmp_path: Path) -> None:
    ones, twos = np.full((10, 10), -1.0), np.full((10, 10), -2.0)
    c = np.zeros((10, 10))
    a = _write_tile(tmp_path / "a.tif", 0.0, 40.0, ones, c)
    b = _write_tile(tmp_path / "b.tif", 0.0, 40.0, twos, c)
    grid = plan_grid(20.0, 20.0, 40.0, 4.0, CRS_19, snap_to=(0.0, 0.0))
    with rasterio.open(a) as da, rasterio.open(b) as db:
        elev, _ = mosaic([db, da], grid)
    assert np.all(elev == -2.0)


# --- classify -------------------------------------------------------------


def test_classify() -> None:
    elev = np.array([[-1.0, -1.0], [np.nan, -1.0]])
    contrib = np.array([[SURVEY, GENERALIZATION], [np.nan, np.nan]])
    mask = classify(elev, contrib, _contributors())
    assert mask.tolist() == [[1, 2], [0, 2]]


def test_classify_unknown_contributor() -> None:
    with pytest.raises(BuildError, match="12345"):
        classify(np.array([[-1.0]]), np.array([[12345.0]]), _contributors())


# --- hole filling ---------------------------------------------------------


def test_fill_small_holes_respects_size_and_edges() -> None:
    _, cols = np.mgrid[0:30, 0:30]
    elev = -5.0 + 0.1 * cols
    elev[10:12, 10:12] = np.nan  # small interior hole: 4 px
    elev[18:26, 2:10] = np.nan  # large interior hole: 64 px
    elev[0:3, 20:23] = np.nan  # small hole touching the top edge
    mask = np.where(np.isnan(elev), 0, 1).astype(np.uint8)
    out, out_mask, filled = fill_small_holes(elev, mask, max_px=16)
    assert filled == 4
    assert np.all(out_mask[10:12, 10:12] == 2)
    assert np.allclose(out[10:12, 10:12], (-5.0 + 0.1 * cols)[10:12, 10:12], atol=0.05)
    assert np.all(np.isnan(out[18:26, 2:10]))
    assert np.all(np.isnan(out[0:3, 20:23]))
    assert np.all(out_mask[18:26, 2:10] == 0)
    assert np.isnan(elev[10, 10])  # input untouched


# --- end to end -----------------------------------------------------------


def _world(tmp_path: Path) -> tuple[FakeFetcher, float]:
    """Two aligned 4 m tiles around Newport, served through a fake fetcher."""
    tmp_path.mkdir(parents=True)
    e, n = project_center(*NEWPORT, CRS_19)
    # Real 4 m tiles sit on a grid with origins at 2 (mod 4).
    left = (round((e - 900) / 4) * 4) + 2.0
    top = (round((n + 700) / 4) * 4) + 2.0
    size = 300  # 1200 m wide, 1200 m tall
    rows, cols = np.mgrid[0:size, 0:size]
    elev = -20.0 + 0.05 * cols + 0.02 * rows
    contrib = np.where(cols < 150, SURVEY, GENERALIZATION).astype(np.float64)
    elev[100:102, 200:202] = np.nan  # small hole (4 px = 64 m2)
    contrib[100:102, 200:202] = np.nan
    elev[200:240, 60:100] = np.nan  # large hole
    contrib[200:240, 60:100] = np.nan

    # Tile A: north part; tile B: south part, overlapping A by 20 rows.
    a_path = _write_tile(
        tmp_path / "BlueTopo_TA_20260101.tiff", left, top, elev[:170], contrib[:170]
    )
    b_top = top - 150 * 4
    b_path = _write_tile(
        tmp_path / "BlueTopo_TB_20260201.tiff", left, b_top, elev[150:], contrib[150:]
    )

    rat = _rat_xml(_contributors())
    to_ll = Transformer.from_crs(CRS_19, "EPSG:4326", always_xy=True)
    bodies: dict[str, bytes] = {}
    tiles = []
    for name, path, t_top, t_rows in (("TA", a_path, top, 170), ("TB", b_path, b_top, 150)):
        tif = path.read_bytes()
        base = f"https://bucket/BlueTopo/{name}/{path.name}"
        bodies[base] = tif
        bodies[base + ".aux.xml"] = rat
        lon0, lat0 = to_ll.transform(left, t_top - t_rows * 4)
        lon1, lat1 = to_ll.transform(left + size * 4, t_top)
        tiles.append(
            SchemeTile(
                name,
                (lon0, lat0, lon1, lat1),
                base,
                hashlib.sha256(tif).hexdigest(),
                base + ".aux.xml",
                hashlib.sha256(rat).hexdigest(),
                delivered=f"2026-0{1 if name == 'TA' else 2}-01",
            )
        )
    scheme = write_tile_scheme(tmp_path / "Scheme_20261203.gpkg", tiles)
    key = bluetopo.TILE_SCHEME_PREFIX + scheme.name
    bodies[f"{bluetopo.BUCKET_URL}/?list-type=2&prefix={bluetopo.TILE_SCHEME_PREFIX}"] = (
        '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
        "<IsTruncated>false</IsTruncated>"
        f"<Contents><Key>{key}</Key><LastModified>2026-12-03T00:00:00Z</LastModified></Contents>"
        "</ListBucketResult>"
    ).encode()
    bodies[f"{bluetopo.BUCKET_URL}/{key}"] = scheme.read_bytes()
    coops = FIXTURES / "coops"
    bodies[STATIONS_URL] = (coops / "stations_waterlevels.json").read_bytes()
    bodies[datums_url("8452660")] = (coops / "datums_8452660.json").read_bytes()
    return FakeFetcher(bodies=bodies), left


def test_build_arena_end_to_end(tmp_path: Path) -> None:
    fetcher, tile_left = _world(tmp_path / "world")
    request = ArenaRequest(lat=NEWPORT[0], lon=NEWPORT[1], size_m=1000.0, name="np", title="NP")
    bundle = build_arena(
        request,
        fetcher,
        lambda lat, lon: find_tide(lat, lon, fetcher),
        cache=tmp_path / "cache",
        today=date(2026, 12, 3),
    )
    m = bundle.manifest
    assert m.size_px == 250
    assert m.meters_per_pixel == 4.0
    assert m.crs == "EPSG:26919"
    west = m.origin_easting - 500.0
    assert (west - tile_left) % 4.0 == pytest.approx(0.0)  # snapped to tile grid
    assert m.tide.station_id == "8452660"
    assert "CO-OPS" in m.attribution
    assert m.sources[0].tiles == ("BlueTopo_TA_20260101.tiff", "BlueTopo_TB_20260201.tiff")
    assert m.sources[0].retrieved == "2026-12-03"
    values = set(np.unique(bundle.mask).tolist())
    assert values == {0, 1, 2}  # large hole stays nodata; survey and generalization
    write_bundle(bundle, tmp_path / "arenas" / "np")
    assert read_bundle(tmp_path / "arenas" / "np").manifest == m

    # A second build reuses every cached tile.
    tile_calls = [u for u in fetcher.calls if u.startswith("https://bucket/")]
    build_arena(
        request,
        fetcher,
        lambda lat, lon: find_tide(lat, lon, fetcher),
        cache=tmp_path / "cache",
    )
    assert [u for u in fetcher.calls if u.startswith("https://bucket/")] == tile_calls


def test_build_arena_rejects_other_zone_tiles(tmp_path: Path) -> None:
    fetcher, _ = _world(tmp_path / "world")
    scheme = write_tile_scheme(
        tmp_path / "zone18.gpkg",
        [SchemeTile("Z18", (-71.4, 41.4, -71.3, 41.5), "https://bucket/z.tiff", utm="18")],
    )
    key = next(k for k in fetcher.bodies if k.endswith(".gpkg"))
    fetcher.bodies[key] = scheme.read_bytes()
    request = ArenaRequest(lat=NEWPORT[0], lon=NEWPORT[1], size_m=1000.0, name="np", title="NP")
    with pytest.raises(BuildError, match="zone"):
        build_arena(request, fetcher, lambda lat, lon: find_tide(lat, lon, fetcher), tmp_path / "c")


def test_build_arena_no_tiles(tmp_path: Path) -> None:
    fetcher, _ = _world(tmp_path / "world")
    request = ArenaRequest(lat=30.0, lon=-71.0, size_m=1000.0, name="x", title="x")
    with pytest.raises(BuildError, match="no delivered"):
        build_arena(request, fetcher, lambda lat, lon: find_tide(lat, lon, fetcher), tmp_path / "c")


def test_discovery_area_contains_square() -> None:
    from walkable_bathymetry.build import discovery_area

    e, n = project_center(*NEWPORT, CRS_19)
    area = discovery_area(e, n, 1000.0, CRS_19)
    assert area.contains(
        box(NEWPORT[1] - 0.004, NEWPORT[0] - 0.004, NEWPORT[1] + 0.004, NEWPORT[0] + 0.004)
    )
