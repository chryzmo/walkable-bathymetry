"""BlueTopo tile discovery, download and cache.

BlueTopo lives in the public S3 bucket ``noaa-ocs-nationalbathymetry-pds``,
read here over plain HTTPS.  A tile scheme GeoPackage lists every tile with
links to its GeoTIFF and its raster attribute table (RAT, a ``.aux.xml``
sidecar) and their SHA256 checksums.  Field names and layout are recorded in
``docs/m0-findings.md``.
"""

from __future__ import annotations

import hashlib
import logging
import os
import sqlite3
import struct
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

import shapely
from shapely.geometry.base import BaseGeometry

from walkable_bathymetry.sources.http import Fetcher

log = logging.getLogger(__name__)

BUCKET_URL = "https://noaa-ocs-nationalbathymetry-pds.s3.amazonaws.com"
TILE_SCHEME_PREFIX = "BlueTopo/_BlueTopo_Tile_Scheme/"
DATASET = "NOAA BlueTopo"
CONTRIBUTOR_BAND = 3

_S3_NS = {"s3": "http://s3.amazonaws.com/doc/2006-03-01/"}
# GeoPackage geometry header: envelope sizes by indicator (flags bits 1-3).
_GPKG_ENVELOPE_BYTES = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}


class BlueTopoError(Exception):
    """Tile discovery or download failed in a way the user must know about."""


def cache_dir() -> Path:
    """Root cache directory: ``$WB_CACHE_DIR`` or ``~/.cache/walkable-bathymetry``."""
    env = os.environ.get("WB_CACHE_DIR")
    return Path(env) if env else Path.home() / ".cache" / "walkable-bathymetry"


# --- tile scheme ----------------------------------------------------------


def latest_tile_scheme_key(fetcher: Fetcher) -> str:
    """Return the S3 key of the newest tile scheme GeoPackage."""
    newest: tuple[str, str] | None = None  # (LastModified, Key)
    token: str | None = None
    while True:
        url = f"{BUCKET_URL}/?list-type=2&prefix={TILE_SCHEME_PREFIX}"
        if token:
            url += f"&continuation-token={quote(token, safe='')}"
        root = ET.fromstring(fetcher.get(url))
        for item in root.findall("s3:Contents", _S3_NS):
            key = item.findtext("s3:Key", default="", namespaces=_S3_NS)
            modified = item.findtext("s3:LastModified", default="", namespaces=_S3_NS)
            if key.endswith(".gpkg") and (newest is None or modified > newest[0]):
                newest = (modified, key)
        if root.findtext("s3:IsTruncated", default="false", namespaces=_S3_NS) != "true":
            break
        token = root.findtext("s3:NextContinuationToken", namespaces=_S3_NS)
        if not token:
            raise BlueTopoError("S3 listing was truncated without a continuation token")
    if newest is None:
        raise BlueTopoError(f"no tile scheme GeoPackage found under {TILE_SCHEME_PREFIX}")
    return newest[1]


def fetch_tile_scheme(fetcher: Fetcher, cache: Path) -> Path:
    """Download the newest tile scheme unless it is already cached."""
    key = latest_tile_scheme_key(fetcher)
    dest = cache / "bluetopo" / "tile_scheme" / Path(key).name
    if dest.is_file():
        log.info("tile scheme %s (cached)", dest.name)
        return dest
    url = f"{BUCKET_URL}/{key}"
    _write_atomic(dest, fetcher.get(url))
    log.info("fetched tile scheme %s -> %s", url, dest)
    return dest


@dataclass(frozen=True)
class TileRecord:
    tile: str
    geotiff_link: str
    geotiff_sha256: str
    rat_link: str
    rat_sha256: str
    resolution: str
    utm_zone: int
    delivered: str
    footprint: BaseGeometry  # WGS84 lon/lat


def _gpkg_wkb(blob: bytes) -> bytes:
    if blob[:2] != b"GP":
        raise BlueTopoError("tile scheme geometry is not a GeoPackage blob")
    flags = blob[3]
    envelope = _GPKG_ENVELOPE_BYTES.get((flags >> 1) & 0b111)
    if envelope is None:
        raise BlueTopoError(f"tile scheme geometry has an invalid envelope flag ({flags:#04x})")
    return blob[8 + envelope :]


def _gpkg_envelope(blob: bytes) -> tuple[float, float, float, float] | None:
    """(minx, maxx, miny, maxy) from the blob header, if it carries one."""
    flags = blob[3]
    if (flags >> 1) & 0b111 == 0:
        return None
    order = "<" if flags & 1 else ">"
    minx, maxx, miny, maxy = struct.unpack(order + "4d", blob[8:40])
    return minx, maxx, miny, maxy


def find_tiles(tile_scheme: Path, area: BaseGeometry) -> list[TileRecord]:
    """Delivered tiles whose footprint intersects ``area`` (WGS84 lon/lat)."""
    con = sqlite3.connect(f"file:{tile_scheme}?mode=ro", uri=True)
    try:
        row = con.execute(
            "SELECT c.table_name, g.column_name, c.srs_id FROM gpkg_contents c "
            "JOIN gpkg_geometry_columns g ON g.table_name = c.table_name "
            "WHERE c.data_type = 'features'"
        ).fetchone()
        if row is None:
            raise BlueTopoError(f"{tile_scheme}: no feature table")
        table, geom_col, srs_id = row
        if srs_id != 4326:
            raise BlueTopoError(f"{tile_scheme}: expected EPSG:4326 footprints, got {srs_id}")
        rows = con.execute(
            f'SELECT "{geom_col}", tile, GeoTIFF_Link, GeoTIFF_SHA256_Checksum, RAT_Link, '
            f'RAT_SHA256_Checksum, Resolution, UTM, Delivered_Date FROM "{table}"'
        ).fetchall()
    finally:
        con.close()

    minx, miny, maxx, maxy = area.bounds
    found: list[TileRecord] = []
    for blob, tile, tif, tif_sha, rat, rat_sha, res, utm, delivered in rows:
        if not tif:  # undelivered tile
            continue
        env = _gpkg_envelope(blob)
        if env and (env[0] > maxx or env[1] < minx or env[2] > maxy or env[3] < miny):
            continue
        footprint = shapely.from_wkb(_gpkg_wkb(blob))
        if not footprint.intersects(area):
            continue
        found.append(
            TileRecord(
                tile=tile,
                geotiff_link=tif,
                geotiff_sha256=tif_sha,
                rat_link=rat,
                rat_sha256=rat_sha,
                resolution=res,
                utm_zone=int(utm),
                delivered=delivered,
                footprint=footprint,
            )
        )
    return sorted(found, key=lambda t: t.tile)


# --- tile download --------------------------------------------------------


@dataclass(frozen=True)
class TileFiles:
    record: TileRecord
    geotiff: Path
    rat: Path


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _write_atomic(dest: Path, data: bytes) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part")
    tmp.write_bytes(data)
    tmp.replace(dest)


def _fetch_verified(fetcher: Fetcher, url: str, sha256: str, dest: Path) -> Path:
    if dest.is_file():
        if _sha256(dest) == sha256:
            log.info("%s (cached)", dest.name)
            return dest
        raise BlueTopoError(
            f"cached file {dest} does not match its published SHA256; delete it to re-download"
        )
    data = fetcher.get(url)
    actual = hashlib.sha256(data).hexdigest()
    if actual != sha256:
        raise BlueTopoError(f"{url}: SHA256 {actual} does not match published {sha256}")
    _write_atomic(dest, data)
    log.info("fetched %s -> %s", url, dest)
    return dest


def fetch_tile(record: TileRecord, fetcher: Fetcher, cache: Path) -> TileFiles:
    """Download a tile's GeoTIFF and RAT, verifying both.  Cached files are reused."""
    folder = cache / "bluetopo" / "tiles" / record.tile
    tif = _fetch_verified(
        fetcher,
        record.geotiff_link,
        record.geotiff_sha256,
        folder / Path(record.geotiff_link).name,
    )
    rat = _fetch_verified(
        fetcher, record.rat_link, record.rat_sha256, folder / Path(record.rat_link).name
    )
    return TileFiles(record=record, geotiff=tif, rat=rat)


# --- raster attribute table -----------------------------------------------


@dataclass(frozen=True)
class Contributor:
    value: int
    bathy_coverage: bool
    source_survey_id: str
    source_institution: str
    survey_date_start: str
    survey_date_end: str


def read_rat(path: Path) -> dict[int, Contributor]:
    """Parse the contributor band's RAT from a BlueTopo ``.aux.xml`` sidecar."""
    root = ET.parse(path).getroot()
    band = root.find(f"PAMRasterBand[@band='{CONTRIBUTOR_BAND}']")
    rat = band.find("GDALRasterAttributeTable") if band is not None else None
    if rat is None:
        raise BlueTopoError(f"{path}: no RAT on band {CONTRIBUTOR_BAND}")
    names = [f.findtext("Name") or "" for f in rat.findall("FieldDefn")]
    needed = {"value", "bathy_coverage", "source_survey_id", "source_institution"}
    missing = needed - set(names)
    if missing:
        raise BlueTopoError(f"{path}: RAT is missing fields {sorted(missing)}")
    table: dict[int, Contributor] = {}
    for row in rat.findall("Row"):
        rec = dict(zip(names, (f.text or "" for f in row.findall("F")), strict=True))
        bathy = rec["bathy_coverage"]
        if bathy not in ("0", "1"):
            raise BlueTopoError(f"{path}: unexpected bathy_coverage {bathy!r}")
        value = int(rec["value"])
        table[value] = Contributor(
            value=value,
            bathy_coverage=bathy == "1",
            source_survey_id=rec["source_survey_id"],
            source_institution=rec["source_institution"],
            survey_date_start=rec.get("survey_date_start", ""),
            survey_date_end=rec.get("survey_date_end", ""),
        )
    return table


def merge_rats(tables: list[dict[int, Contributor]]) -> dict[int, Contributor]:
    """Merge per-tile RATs.  Contributor IDs are global; conflicts are an error."""
    merged: dict[int, Contributor] = {}
    for table in tables:
        for value, contributor in table.items():
            existing = merged.setdefault(value, contributor)
            if existing != contributor:
                raise BlueTopoError(f"contributor {value} differs between tiles")
    return merged
