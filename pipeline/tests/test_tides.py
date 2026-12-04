"""Tide station lookup and datum conversion, against recorded CO-OPS responses."""

from __future__ import annotations

import pytest
from conftest import FIXTURES, FakeFetcher

from walkable_bathymetry.sources.tides import (
    STATIONS_URL,
    TideError,
    datums_url,
    distance_km,
    find_tide,
    manual_tide,
)

COOPS = FIXTURES / "coops"
NEWPORT_ARENA = (41.480, -71.335)
# Between Conimicut Light (no NAVD88) and Providence; Conimicut is nearest.
UPPER_BAY = (41.72, -71.36)


@pytest.fixture
def coops(fake_fetcher: FakeFetcher) -> FakeFetcher:
    fake_fetcher.bodies[STATIONS_URL] = (COOPS / "stations_waterlevels.json").read_bytes()
    for sid in ("8452660", "8452944", "8447386", "8454000"):
        fake_fetcher.bodies[datums_url(sid)] = (COOPS / f"datums_{sid}.json").read_bytes()
    return fake_fetcher


def test_distance() -> None:
    # One degree of latitude is about 111 km.
    assert distance_km(41.0, -71.0, 42.0, -71.0) == pytest.approx(111.2, abs=0.2)


def test_newport_converts_to_navd88(coops: FakeFetcher) -> None:
    tide = find_tide(*NEWPORT_ARENA, coops)
    assert tide.station_id == "8452660"
    assert tide.station_name == "Newport"
    # Recorded datums: MLLW 0.577, MSL 1.106, MHHW 1.751, NAVD88 1.199 (STND).
    assert tide.mllw == pytest.approx(-0.622)
    assert tide.msl == pytest.approx(-0.093)
    assert tide.mhhw == pytest.approx(0.552)
    assert tide.default == tide.msl


def test_skips_station_without_navd88(coops: FakeFetcher) -> None:
    lat, lon = UPPER_BAY
    tide = find_tide(lat, lon, coops, max_km=40)
    assert tide.station_id == "8454000"  # Providence, the next nearest
    assert datums_url("8452944") in coops.calls


def test_fails_clearly_when_nothing_in_range(coops: FakeFetcher) -> None:
    with pytest.raises(TideError, match="--tide-mllw") as exc:
        find_tide(*UPPER_BAY, coops, max_km=3)
    assert "Conimicut" in str(exc.value)


def test_reports_rejected_stations(coops: FakeFetcher) -> None:
    lat, lon = 41.70, -71.38  # Conimicut Light is the only station within 5 km
    with pytest.raises(TideError, match="no NAVD88 datum"):
        find_tide(lat, lon, coops, max_km=5)


def test_manual_tide_defaults_msl_to_midpoint() -> None:
    tide = manual_tide(-0.6, 0.6)
    assert tide.station_id == "manual"
    assert tide.msl == 0.0
    assert tide.default == 0.0


def test_manual_tide_validates_order() -> None:
    with pytest.raises(TideError):
        manual_tide(0.5, -0.5)
    with pytest.raises(TideError):
        manual_tide(-0.5, 0.5, msl=2.0)
