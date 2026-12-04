"""BlueTopo discovery, download and RAT parsing, against fixtures only."""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from pathlib import Path

import pytest
from conftest import FIXTURES, FakeFetcher, SchemeTile
from shapely.geometry import box

from walkable_bathymetry.sources import bluetopo
from walkable_bathymetry.sources.bluetopo import (
    BlueTopoError,
    Contributor,
    TileRecord,
    fetch_tile,
    fetch_tile_scheme,
    find_tiles,
    latest_tile_scheme_key,
    merge_rats,
    read_rat,
)

LISTING_URL = f"{bluetopo.BUCKET_URL}/?list-type=2&prefix={bluetopo.TILE_SCHEME_PREFIX}"
RECORDED_KEY = "BlueTopo/_BlueTopo_Tile_Scheme/BlueTopo_Tile_Scheme_20261203_131054.gpkg"


def _listing(*items: tuple[str, str], truncated: bool = False, token: str = "") -> bytes:
    contents = "".join(
        f"<Contents><Key>{k}</Key><LastModified>{m}</LastModified></Contents>" for k, m in items
    )
    more = f"<NextContinuationToken>{token}</NextContinuationToken>" if token else ""
    return (
        '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
        f"<IsTruncated>{'true' if truncated else 'false'}</IsTruncated>{more}{contents}"
        "</ListBucketResult>"
    ).encode()


# --- tile scheme ----------------------------------------------------------


def test_latest_key_from_recorded_listing(fake_fetcher: FakeFetcher) -> None:
    fake_fetcher.bodies[LISTING_URL] = (FIXTURES / "bluetopo" / "s3_listing.xml").read_bytes()
    assert latest_tile_scheme_key(fake_fetcher) == RECORDED_KEY


def test_latest_key_picks_newest_and_follows_pages(fake_fetcher: FakeFetcher) -> None:
    p = bluetopo.TILE_SCHEME_PREFIX
    fake_fetcher.bodies[LISTING_URL] = _listing(
        (f"{p}old.gpkg", "2026-01-01T00:00:00.000Z"), truncated=True, token="a/b="
    )
    fake_fetcher.bodies[LISTING_URL + "&continuation-token=a%2Fb%3D"] = _listing(
        (f"{p}new.gpkg", "2026-06-01T00:00:00.000Z"), (f"{p}notes.txt", "2026-12-01T00:00:00.000Z")
    )
    assert latest_tile_scheme_key(fake_fetcher) == f"{p}new.gpkg"


def test_latest_key_fails_when_empty(fake_fetcher: FakeFetcher) -> None:
    fake_fetcher.bodies[LISTING_URL] = _listing()
    with pytest.raises(BlueTopoError, match="no tile scheme"):
        latest_tile_scheme_key(fake_fetcher)


def test_fetch_tile_scheme_caches_by_name(tmp_path: Path, fake_fetcher: FakeFetcher) -> None:
    fake_fetcher.bodies[LISTING_URL] = (FIXTURES / "bluetopo" / "s3_listing.xml").read_bytes()
    fake_fetcher.bodies[f"{bluetopo.BUCKET_URL}/{RECORDED_KEY}"] = b"gpkg bytes"
    first = fetch_tile_scheme(fake_fetcher, tmp_path)
    second = fetch_tile_scheme(fake_fetcher, tmp_path)
    assert first == second
    assert first.read_bytes() == b"gpkg bytes"
    downloads = [u for u in fake_fetcher.calls if u.endswith(".gpkg")]
    assert len(downloads) == 1


# --- find_tiles -----------------------------------------------------------


def test_find_tiles_intersects_and_skips_undelivered(
    tile_scheme_factory: Callable[[list[SchemeTile]], Path],
) -> None:
    scheme = tile_scheme_factory(
        [
            SchemeTile("A", (-71.6, 41.3, -71.5, 41.4), "https://x/A.tiff", utm="19"),
            SchemeTile("B", (-71.5, 41.3, -71.4, 41.4), "https://x/B.tiff", utm="19"),
            SchemeTile("FAR", (-70.0, 40.0, -69.9, 40.1), "https://x/FAR.tiff"),
            SchemeTile("UNDELIVERED", (-71.6, 41.3, -71.4, 41.4), None, resolution=None),
        ]
    )
    found = find_tiles(scheme, box(-71.51, 41.35, -71.49, 41.36))
    assert [t.tile for t in found] == ["A", "B"]
    assert found[0].utm_zone == 19
    assert found[0].geotiff_link == "https://x/A.tiff"


def test_find_tiles_none(tile_scheme_factory: Callable[[list[SchemeTile]], Path]) -> None:
    scheme = tile_scheme_factory([SchemeTile("A", (-71.6, 41.3, -71.5, 41.4), "https://x/A.tiff")])
    assert find_tiles(scheme, box(-60.0, 30.0, -59.9, 30.1)) == []


# --- download -------------------------------------------------------------


def _record(tif: bytes, rat: bytes) -> TileRecord:
    return TileRecord(
        tile="T1",
        geotiff_link="https://bucket/BlueTopo/T1/BlueTopo_T1_20260101.tiff",
        geotiff_sha256=hashlib.sha256(tif).hexdigest(),
        rat_link="https://bucket/BlueTopo/T1/BlueTopo_T1_20260101.tiff.aux.xml",
        rat_sha256=hashlib.sha256(rat).hexdigest(),
        resolution="4m",
        utm_zone=19,
        delivered="2026-01-01",
        footprint=box(0, 0, 1, 1),
    )


def test_fetch_tile_downloads_verifies_and_caches(
    tmp_path: Path, fake_fetcher: FakeFetcher
) -> None:
    record = _record(b"tiff", b"rat")
    fake_fetcher.bodies = {record.geotiff_link: b"tiff", record.rat_link: b"rat"}
    files = fetch_tile(record, fake_fetcher, tmp_path)
    assert files.geotiff.read_bytes() == b"tiff"
    assert files.rat.read_bytes() == b"rat"
    assert files.geotiff.name == "BlueTopo_T1_20260101.tiff"
    fetch_tile(record, fake_fetcher, tmp_path)
    assert len(fake_fetcher.calls) == 2  # second call used the cache


def test_fetch_tile_rejects_bad_checksum(tmp_path: Path, fake_fetcher: FakeFetcher) -> None:
    record = _record(b"tiff", b"rat")
    fake_fetcher.bodies = {record.geotiff_link: b"corrupt", record.rat_link: b"rat"}
    with pytest.raises(BlueTopoError, match="SHA256"):
        fetch_tile(record, fake_fetcher, tmp_path)
    assert not list(tmp_path.rglob("*.tiff"))


def test_fetch_tile_flags_corrupt_cache(tmp_path: Path, fake_fetcher: FakeFetcher) -> None:
    record = _record(b"tiff", b"rat")
    fake_fetcher.bodies = {record.geotiff_link: b"tiff", record.rat_link: b"rat"}
    files = fetch_tile(record, fake_fetcher, tmp_path)
    files.geotiff.write_bytes(b"tampered")
    with pytest.raises(BlueTopoError, match="cached"):
        fetch_tile(record, fake_fetcher, tmp_path)


def test_cache_dir_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("WB_CACHE_DIR", str(tmp_path))
    assert bluetopo.cache_dir() == tmp_path
    monkeypatch.delenv("WB_CACHE_DIR")
    assert bluetopo.cache_dir().name == "walkable-bathymetry"


# --- RAT ------------------------------------------------------------------


def test_read_recorded_rat() -> None:
    rat = read_rat(FIXTURES / "bluetopo" / "BH4ZL5FW_rat.xml")
    assert len(rat) == 7
    generalization = rat[0]
    assert generalization.source_survey_id == "NBS Generalization"
    assert generalization.bathy_coverage is False
    assert any(c.bathy_coverage for c in rat.values())


def test_read_rat_requires_contributor_band(tmp_path: Path) -> None:
    aux = tmp_path / "x.aux.xml"
    aux.write_text('<PAMDataset><PAMRasterBand band="1"/></PAMDataset>')
    with pytest.raises(BlueTopoError, match="no RAT"):
        read_rat(aux)


def _contributor(value: int, bathy: bool, survey: str = "S") -> Contributor:
    return Contributor(value, bathy, survey, "inst", "2020-01-01", "2020-01-02")


def test_merge_rats() -> None:
    a = {1: _contributor(1, True), 2: _contributor(2, False)}
    b = {2: _contributor(2, False), 3: _contributor(3, True)}
    assert sorted(merge_rats([a, b])) == [1, 2, 3]


def test_merge_rats_conflict() -> None:
    with pytest.raises(BlueTopoError, match="differs"):
        merge_rats([{1: _contributor(1, True)}, {1: _contributor(1, False)}])
