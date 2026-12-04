# Build plan

How we get from an empty repo to milestone M4.  The milestones themselves are defined in `AGENTS.md`; this file orders the work and records decisions made along the way.

## Phase 0: Setup

- [x] Commit `AGENTS.md` and a `.gitignore`.
- [x] Install the system tools: `gdal`, `nodejs` and `nodejs-npm` (Fedora 45).
- [x] Python: use the system Python 3.15.  `rasterio` publishes cp315 wheels.  `requires-python >= 3.12`.
- [x] Pipeline skeleton: `pyproject.toml` with ruff, mypy (strict) and pytest, and an `arena` CLI whose subcommands are stubs.
- [x] Viewer skeleton: Vite, TypeScript (strict), Three.js, vitest, ESLint and Prettier.
- [x] CI: one workflow that lints and tests both halves.

## Phase 1: Data spike (M0) and contract, in parallel

### Track A: data (M0)

- [x] Check NOAA's `noaabathymetry` package by installing it and reading its source.  Do not guess at its API.
- [x] Fetch the Point Judith Pond tiles and inspect them with `gdalinfo` or QGIS.
- [x] Record the following in `docs/m0-findings.md`:
  - the native resolution
  - the band layout and how `bathy_coverage` behaves
  - what nodata looks like
  - the horizontal CRS and the vertical datum
- [x] Check whether CO-OPS publishes NAVD88 datum offsets for the nearest station.  This decides whether the `--tide-*` override is needed for the pilot.
- **Exit:** meter-scale coverage is confirmed, or the pilot area is changed.  **Done:** the pilot moved to Newport (Fort Adams).

### Track B: contract

- [x] Write `bundle.py` (reader, writer and validator) from the spec, test-first.  The validator also checks that height and mask agree on nodata.
- [x] Generate `arenas/_synthetic/` with a script, not by hand (`python -m walkable_bathymetry.synthetic --out ../arenas/_synthetic`).  It contains:
  - a bowl and a channel
  - a steep slope
  - one large and one small nodata hole
  - a ramp that crosses the tide band
- The viewer is developed against this bundle until M1 lands.

## Phase 2: Arena builder (M1) — done (2026-12-03)

Build the eight build steps from `AGENTS.md` as separate, separately tested modules:

1. Compute the arena square in UTM.
2. Discover and cache the BlueTopo tiles.
3. Mosaic.
4. Reproject and resample.
5. Crop.
6. Fill small holes.
7. Look up the tide station.
8. Quantize and write the bundle.

Tests use synthetic rasters and recorded fixtures, with no network access.  Then add the `inspect`, `preview` and `index` commands.

**Exit:** `arena build` produces a pilot bundle that passes validation.  **Done:** `arenas/newport-fort-adams` (250 px at 4 m, 97.9% measured), plus `arenas/index.json`.

## Phase 3: Viewer MVP (M2) — done (2026-12-03)

This can start once Track B is done.  Work in this order; each step should be something you can demo.

1. Load the bundle: the manifest, a 16-bit PNG decoder, and the CPU heightfield.
2. `heightRule.ts`, the generated GLSL, and the test that they agree, including corner-then-triangle interpolation.
3. The terrain mesh: heights set in the vertex shader, depth coloring and the shelf.
4. The controller: pointer lock, gravity, maximum slope, step-up and noclip.
5. The tide slider, the HUD, and the diorama walls (also shader-driven).
6. Contour lines.

## Phase 4: Polish (M3) and portfolio (M4) — done (2026-12-04)

- **M3:** arena picker (cheap, do it first), quality overlay, minimap, exaggeration slider, then detail textures and the lighting pass.  All done (2026-12-04).  Detail is procedural (no texture assets) and behind a toggle.  A CI smoke test now renders the viewer in headless Chromium, fails on console errors or a blank canvas, and uploads screenshots.
- **M4:** curate arenas early, since some will be dull or have poor coverage.  Then the GitHub Pages deploy, the README, the hero GIF and the architecture diagram.  Done (2026-12-04): three arenas, a Pages deploy on every merge to `main` (https://chryzmo.github.io/walkable-bathymetry/), and the README with a still hero image in place of the GIF.

## Decisions log

- **2026-12-03.**  Spec clarifications in `AGENTS.md`, made before any bundle existed, so `format_version` stays at 1:
  - the pixel-to-UTM formula, with `origin_utm` as the geometric center
  - height and mask must agree on nodata
  - CPU collision applies the rule at the corners, then interpolates over a fixed SW–NE triangulation
  - 16-bit PNG decoding in JavaScript
  - Vite serves `../arenas`; no symlink
- **2026-12-03.**  Python 3.15 (system) for the pipeline.  Node 22 (Fedora) for the viewer.
- **2026-12-03.**  More manifest rules made explicit in `AGENTS.md`, still `format_version` 1:
  - `center` is NAD83 geographic, and `origin_utm` must lie within half a pixel of it once projected
  - `crs` must be the NAD83 UTM zone containing the center
  - bounds on `size_px` and the tide levels
  - `height_scale <= 0.01`
  - unknown keys are rejected
- **Open.**  The tide block requires `station_id` and `station_name`.  An arena built with the `--tide-*` override has no station; decide how to record that in M1.
- **2026-12-03.**  M0 decisions (details in `docs/m0-findings.md`):
  - The pilot moves from Point Judith Pond (no survey data) to Newport (Fort Adams), 41.480, −71.335.
  - 4 m is the normal v1 resolution.
  - The GeoPackage is read with `sqlite3` and `shapely`; no `noaabathymetry` dependency.
  - The arena grid is snapped to the native tile grid.
  - The tide station must be within 25 km by default.
- **2026-12-03.**  M1 decisions:
  - The origin tolerance is checked per axis, so grids aligned to the tile grid always validate.
  - A manual tide override records `station_id: "manual"`.
  - `index.json` is `{"arenas": [...]}` and leaves out `_` development arenas by default.
  - Overlapping tiles: the finest resolution wins, then the newest delivery.
  - Hole filling defaults to 400 m².
- **2026-12-03.**  Walk speed raised from 1.5 to 5 m/s and sprint from 4 to 15 m/s (fly 20 m/s, fly sprint 60 m/s).  The original diver pace felt far too slow for a 1 km arena.
- **2026-12-04.**  M4 arenas.  Added Point Judith (Harbor of Refuge), 4 m with breakwaters, which uses the Newport tide station 21.9 km away, and San Pedro Bay (harbor slips), 2 m with dredged slips and channels.  The M0 Long Beach outer-harbor square was dropped: it is almost all flat dredged floor.  Block Island's Great Salt Pond was dropped: it has no CO-OPS station with NAVD88 datums within 25 km, and we would rather not invent a manual tide range.
- **2026-12-04.**  Lake Anna, VA was requested and checked: no BlueTopo tiles cover it (nearest coverage is the tidal James River, about 40 km east), so it was not added.  See `docs/ideas.md`.
- **2026-12-04.**  The README hero is a still image, not a GIF.  Under CI's software WebGL, each frame costs a page reload, so a GIF needs a scripted camera path in the viewer first.
