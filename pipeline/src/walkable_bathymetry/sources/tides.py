"""Tide datums from NOAA CO-OPS, converted to NAVD88.

CO-OPS publishes each station's datums relative to its own station datum
(``STND``).  A station that also publishes ``NAVD88`` lets us convert:
``height_navd88 = value - navd88_value``.  Endpoints and response shapes are
recorded in ``docs/m0-findings.md``.
"""

from __future__ import annotations

import json
import logging
import math
from typing import Any

from walkable_bathymetry.bundle import Tide
from walkable_bathymetry.sources.http import Fetcher

log = logging.getLogger(__name__)

API = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi"
STATIONS_URL = f"{API}/stations.json?type=waterlevels"
DEFAULT_MAX_STATION_KM = 25.0
MANUAL_STATION_ID = "manual"
MANUAL_STATION_NAME = "Manual override (no station)"
_REQUIRED = ("MLLW", "MSL", "MHHW", "NAVD88")


class TideError(Exception):
    """No usable tide datums could be found."""


def datums_url(station_id: str) -> str:
    return f"{API}/stations/{station_id}/datums.json?units=metric"


def distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance on a spherical Earth."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371.0 * math.asin(math.sqrt(a))


def _json(fetcher: Fetcher, url: str) -> Any:
    return json.loads(fetcher.get(url))


def _station_tide(station: dict[str, Any], fetcher: Fetcher) -> Tide | str:
    """The station's datums in NAVD88, or the reason they are unusable."""
    data = _json(fetcher, datums_url(station["id"]))
    if data.get("units") != "meters":
        return f"units are {data.get('units')!r}, not meters"
    values = {d["name"]: d["value"] for d in data.get("datums") or [] if d.get("value") is not None}
    missing = [name for name in _REQUIRED if name not in values]
    if missing:
        return f"no {', '.join(missing)} datum"
    navd = float(values["NAVD88"])

    def rel(name: str) -> float:
        return round(float(values[name]) - navd, 4)

    msl = rel("MSL")
    return Tide(
        station_id=str(station["id"]),
        station_name=str(station["name"]),
        mllw=rel("MLLW"),
        msl=msl,
        mhhw=rel("MHHW"),
        default=msl,
    )


def find_tide(
    lat: float, lon: float, fetcher: Fetcher, max_km: float = DEFAULT_MAX_STATION_KM
) -> Tide:
    """Datums from the nearest water-level station that publishes NAVD88."""
    stations = _json(fetcher, STATIONS_URL)["stations"]
    nearby = sorted((distance_km(lat, lon, float(s["lat"]), float(s["lng"])), s) for s in stations)
    rejected: list[str] = []
    for km, station in nearby:
        if km > max_km:
            break
        result = _station_tide(station, fetcher)
        if isinstance(result, Tide):
            log.info(
                "tide station %s %s, %.1f km away: MLLW %.3f, MSL %.3f, MHHW %.3f m NAVD88",
                result.station_id,
                result.station_name,
                km,
                result.mllw,
                result.msl,
                result.mhhw,
            )
            return result
        rejected.append(f"{station['id']} {station['name']} ({km:.1f} km): {result}")
    detail = "; ".join(rejected) if rejected else "none in range"
    raise TideError(
        f"no CO-OPS water-level station with NAVD88 datums within {max_km:g} km "
        f"of ({lat}, {lon}).  Checked: {detail}.  Pass --tide-mllw and --tide-mhhw "
        "(meters, NAVD88) to set the tide range by hand, or raise --max-station-km."
    )


def manual_tide(mllw: float, mhhw: float, msl: float | None = None) -> Tide:
    """A tide range given by hand.  MSL defaults to the midpoint."""
    if not mllw < mhhw:
        raise TideError(f"--tide-mllw ({mllw}) must be below --tide-mhhw ({mhhw})")
    mid = round((mllw + mhhw) / 2, 4) if msl is None else msl
    if not mllw <= mid <= mhhw:
        raise TideError(f"--tide-msl ({mid}) must lie between MLLW and MHHW")
    return Tide(
        station_id=MANUAL_STATION_ID,
        station_name=MANUAL_STATION_NAME,
        mllw=mllw,
        msl=mid,
        mhhw=mhhw,
        default=mid,
    )
