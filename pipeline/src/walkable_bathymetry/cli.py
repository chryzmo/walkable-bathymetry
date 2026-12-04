"""Command-line entry point: ``arena build|inspect|preview|index``."""

from __future__ import annotations

import argparse
import logging
import sys
from collections.abc import Sequence
from pathlib import Path

import numpy as np
from PIL import Image

from walkable_bathymetry import __version__
from walkable_bathymetry.build import (
    DEFAULT_MAX_HOLE_AREA_M2,
    ArenaRequest,
    BuildError,
    build_arena,
)
from walkable_bathymetry.bundle import (
    MASK_INTERPOLATED,
    MASK_MEASURED,
    MASK_NODATA,
    BundleError,
    Tide,
    read_bundle,
    validate_bundle,
    write_bundle,
    write_index,
)
from walkable_bathymetry.preview import render_preview
from walkable_bathymetry.sources.bluetopo import BlueTopoError
from walkable_bathymetry.sources.http import RequestsFetcher
from walkable_bathymetry.sources.tides import (
    DEFAULT_MAX_STATION_KM,
    TideError,
    find_tide,
    manual_tide,
)

log = logging.getLogger("walkable_bathymetry")


def _build(args: argparse.Namespace) -> int:
    manual = (args.tide_mllw, args.tide_mhhw)
    if (manual[0] is None) != (manual[1] is None):
        raise TideError("--tide-mllw and --tide-mhhw must be given together")
    if args.tide_msl is not None and manual[0] is None:
        raise TideError("--tide-msl needs --tide-mllw and --tide-mhhw")
    fetcher = RequestsFetcher()
    manual_range = (
        manual_tide(args.tide_mllw, args.tide_mhhw, args.tide_msl)
        if args.tide_mllw is not None
        else None
    )

    def tide_for(lat: float, lon: float) -> Tide:
        return manual_range or find_tide(lat, lon, fetcher, args.max_station_km)

    request = ArenaRequest(
        lat=args.lat,
        lon=args.lon,
        size_m=args.size,
        name=args.name,
        title=args.title or args.name,
        max_hole_area_m2=args.max_hole_area,
    )
    bundle = build_arena(request, fetcher, tide_for)
    out = args.out / args.name
    write_bundle(bundle, out)
    print(f"wrote {out}")
    return 0


def _inspect(args: argparse.Namespace) -> int:
    bundle = read_bundle(args.arena)
    m = bundle.manifest
    total = bundle.mask.size
    share = {v: 100 * int(np.count_nonzero(bundle.mask == v)) / total for v in (0, 1, 2)}
    size_bytes = sum(f.stat().st_size for f in args.arena.iterdir() if f.is_file())
    side_m = m.size_px * m.meters_per_pixel
    print(f"{m.title} ({m.name})")
    print(f"  center      {m.center_lat}, {m.center_lon}  [{m.crs}]")
    print(f"  grid        {m.size_px} px x {m.meters_per_pixel:g} m = {side_m:g} m square")
    print(f"  elevation   {m.elevation_min:.2f} to {m.elevation_max:.2f} m NAVD88")
    print(f"  precision   {m.height_scale * 100:.3f} cm per step")
    print(
        f"  tide        {m.tide.station_id} {m.tide.station_name}: MLLW {m.tide.mllw:.3f}, "
        f"MSL {m.tide.msl:.3f}, MHHW {m.tide.mhhw:.3f} m NAVD88"
    )
    print(
        f"  coverage    measured {share[MASK_MEASURED]:.1f}%, "
        f"interpolated {share[MASK_INTERPOLATED]:.1f}%, no data {share[MASK_NODATA]:.1f}%"
    )
    for s in m.sources:
        print(f"  source      {s.dataset}, retrieved {s.retrieved}: {', '.join(s.tiles) or '-'}")
    print(f"  files       {size_bytes / 1e6:.2f} MB")
    print(f"  attribution {m.attribution}")
    return 0


def _preview(args: argparse.Namespace) -> int:
    bundle = read_bundle(args.arena)
    path = args.arena / "preview.png"
    Image.fromarray(render_preview(bundle)).save(path, optimize=True)
    errors = validate_bundle(args.arena)
    if errors:
        raise BundleError(errors)
    print(f"wrote {path}")
    return 0


def _index(args: argparse.Namespace) -> int:
    path = write_index(args.root, include_dev=args.include_dev)
    print(f"wrote {path}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="arena", description="Build and inspect walkable bathymetry arena bundles."
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    sub = parser.add_subparsers(dest="command", required=True)

    build = sub.add_parser("build", help="build an arena bundle from BlueTopo")
    build.add_argument("--lat", type=float, required=True, help="center latitude (NAD83)")
    build.add_argument("--lon", type=float, required=True, help="center longitude (NAD83)")
    build.add_argument("--size", type=float, default=1000.0, help="side length in meters")
    build.add_argument("--name", required=True, help="arena directory name")
    build.add_argument("--title", help="display title (default: the name)")
    build.add_argument("--out", type=Path, default=Path("../arenas"), help="output root")
    build.add_argument(
        "--max-hole-area",
        type=float,
        default=DEFAULT_MAX_HOLE_AREA_M2,
        help=f"largest interior nodata hole to fill, m^2 (default {DEFAULT_MAX_HOLE_AREA_M2:g})",
    )
    build.add_argument(
        "--max-station-km",
        type=float,
        default=DEFAULT_MAX_STATION_KM,
        help=f"farthest tide station to use (default {DEFAULT_MAX_STATION_KM:g} km)",
    )
    build.add_argument("--tide-mllw", type=float, help="manual MLLW (m, NAVD88)")
    build.add_argument("--tide-mhhw", type=float, help="manual MHHW (m, NAVD88)")
    build.add_argument("--tide-msl", type=float, help="manual MSL (m, NAVD88; default midpoint)")
    build.set_defaults(func=_build)

    inspect = sub.add_parser("inspect", help="print manifest, stats and coverage")
    inspect.add_argument("arena", type=Path, help="arena bundle directory")
    inspect.set_defaults(func=_inspect)

    preview = sub.add_parser("preview", help="write preview.png hillshade")
    preview.add_argument("arena", type=Path, help="arena bundle directory")
    preview.set_defaults(func=_preview)

    index = sub.add_parser("index", help="regenerate index.json")
    index.add_argument("root", type=Path, help="arenas root directory")
    index.add_argument(
        "--include-dev", action="store_true", help="include arenas whose names start with _"
    )
    index.set_defaults(func=_index)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(levelname)s %(message)s",
    )
    try:
        result: int = args.func(args)
    except (BuildError, BundleError, BlueTopoError, TideError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return result


if __name__ == "__main__":
    sys.exit(main())
