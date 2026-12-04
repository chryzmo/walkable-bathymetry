"""Shared test helpers.  Nothing here touches the network."""

from __future__ import annotations

import sqlite3
import struct
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import pytest
import shapely
from shapely.geometry import MultiPolygon, box

FIXTURES = Path(__file__).parent / "fixtures"


@dataclass
class FakeFetcher:
    """Serves canned bodies by URL and records every request."""

    bodies: dict[str, bytes] = field(default_factory=dict)
    calls: list[str] = field(default_factory=list)

    def get(self, url: str) -> bytes:
        self.calls.append(url)
        if url not in self.bodies:
            raise AssertionError(f"unexpected request: {url}")
        return self.bodies[url]


@dataclass(frozen=True)
class SchemeTile:
    tile: str
    bounds: tuple[float, float, float, float]  # lon/lat minx, miny, maxx, maxy
    geotiff_link: str | None
    geotiff_sha256: str = ""
    rat_link: str = ""
    rat_sha256: str = ""
    resolution: str | None = "4m"
    utm: str = "19"
    delivered: str = "2026-01-01 00:00:00"


def _gpkg_blob(geom: MultiPolygon) -> bytes:
    minx, miny, maxx, maxy = geom.bounds
    # Little-endian header with a 32-byte envelope, as in the real tile scheme.
    header = b"GP" + bytes([0, 0b011]) + struct.pack("<i", 4326)
    return header + struct.pack("<4d", minx, maxx, miny, maxy) + shapely.to_wkb(geom)


def write_tile_scheme(path: Path, tiles: list[SchemeTile], table: str = "Scheme") -> Path:
    con = sqlite3.connect(path)
    con.executescript(
        f"""
        CREATE TABLE gpkg_contents (table_name TEXT, data_type TEXT, srs_id INTEGER);
        CREATE TABLE gpkg_geometry_columns (
            table_name TEXT, column_name TEXT, geometry_type_name TEXT,
            srs_id INTEGER, z INTEGER, m INTEGER);
        CREATE TABLE "{table}" (
            fid INTEGER PRIMARY KEY, geom BLOB, tile TEXT, GeoTIFF_Link TEXT, RAT_Link TEXT,
            Delivered_Date TEXT, Resolution TEXT, UTM TEXT,
            GeoTIFF_SHA256_Checksum TEXT, RAT_SHA256_Checksum TEXT);
        """
    )
    con.execute("INSERT INTO gpkg_contents VALUES (?, 'features', 4326)", (table,))
    con.execute(
        "INSERT INTO gpkg_geometry_columns VALUES (?, 'geom', 'MULTIPOLYGON', 4326, 0, 0)",
        (table,),
    )
    for t in tiles:
        con.execute(
            f'INSERT INTO "{table}" (geom, tile, GeoTIFF_Link, RAT_Link, Delivered_Date, '
            "Resolution, UTM, GeoTIFF_SHA256_Checksum, RAT_SHA256_Checksum) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                _gpkg_blob(MultiPolygon([box(*t.bounds)])),
                t.tile,
                t.geotiff_link,
                t.rat_link,
                t.delivered,
                t.resolution,
                t.utm,
                t.geotiff_sha256,
                t.rat_sha256,
            ),
        )
    con.commit()
    con.close()
    return path


@pytest.fixture
def fake_fetcher() -> FakeFetcher:
    return FakeFetcher()


@pytest.fixture
def tile_scheme_factory(tmp_path: Path) -> Callable[[list[SchemeTile]], Path]:
    def make(tiles: list[SchemeTile]) -> Path:
        return write_tile_scheme(tmp_path / "scheme.gpkg", tiles)

    return make
