# walkable-bathymetry pipeline

A Python CLI (`arena`) that turns NOAA BlueTopo bathymetry into arena bundles for the viewer.  The bundle format and build steps are described in `../AGENTS.md`.

## Setup

```bash
cd pipeline
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
```

## Usage

```bash
arena build --lat 41.480 --lon -71.335 --size 1000 \
    --name newport-fort-adams --title "Newport (Fort Adams)" --out ../arenas
arena inspect ../arenas/newport-fort-adams
arena preview ../arenas/newport-fort-adams
arena index ../arenas
```

`build` downloads BlueTopo tiles and NOAA CO-OPS tide datums.  Tiles are cached in `~/.cache/walkable-bathymetry/`; set `WB_CACHE_DIR` to change that.  If no tide station with NAVD88 datums is within `--max-station-km` (default 25), pass `--tide-mllw` and `--tide-mhhw` instead.

The synthetic test arena is regenerated with `python -m walkable_bathymetry.synthetic --out ../arenas/_synthetic`.

## Checks

```bash
ruff format --check . && ruff check . && mypy && pytest
```

The tests never touch the network.
