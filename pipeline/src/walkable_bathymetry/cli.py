"""Command-line entry point: ``arena build|inspect|preview|index``."""

from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence
from pathlib import Path

from walkable_bathymetry import __version__


def _not_implemented(args: argparse.Namespace) -> int:
    print(f"arena {args.command}: not implemented yet", file=sys.stderr)
    return 2


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="arena", description="Build and inspect walkable bathymetry arena bundles."
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    build = sub.add_parser("build", help="build an arena bundle from BlueTopo")
    build.add_argument("--lat", type=float, required=True, help="center latitude")
    build.add_argument("--lon", type=float, required=True, help="center longitude")
    build.add_argument("--size", type=float, default=1000.0, help="side length in meters")
    build.add_argument("--name", required=True, help="arena directory name")
    build.add_argument("--out", type=Path, default=Path("../arenas"), help="output root")
    build.add_argument("--tide-mllw", type=float, help="manual MLLW override (m, NAVD88)")
    build.add_argument("--tide-mhhw", type=float, help="manual MHHW override (m, NAVD88)")
    build.set_defaults(func=_not_implemented)

    for name, help_text in [
        ("inspect", "print manifest, stats and coverage"),
        ("preview", "write preview.png hillshade"),
    ]:
        p = sub.add_parser(name, help=help_text)
        p.add_argument("arena", type=Path, help="arena bundle directory")
        p.set_defaults(func=_not_implemented)

    index = sub.add_parser("index", help="regenerate index.json")
    index.add_argument("root", type=Path, help="arenas root directory")
    index.set_defaults(func=_not_implemented)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    result: int = args.func(args)
    return result


if __name__ == "__main__":
    sys.exit(main())
