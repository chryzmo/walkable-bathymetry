# AGENTS.md — walkable-bathymetry

Guidance for AI coding agents (and humans) working in this repository.  Read this file fully before making changes.  When this file and the code disagree, flag it rather than silently picking one.

## What this project is

A prototype that turns a small, user-chosen area of US bathymetry into a walkable 3D scene in the browser.  The water is removed ("drained mode"), and the user explores the bottom of a water body at human walking scale, first person.

It is a personal project and a public portfolio piece.  Code quality, a clear README, and a working GitHub Pages demo matter as much as features.

### Core decisions (do not change without discussion)

- **US waters only.**  The data source is NOAA BlueTopo (CC0).  There is no global fallback in v1.
- **Human scale, brisk pace.**  The world is 1:1 in meters, with an optional vertical exaggeration slider.  Movement is faster than real walking so a 1 km arena can be explored: walk about 5 m/s, sprint about 15 m/s (raised from 1.5 and 4 m/s on 2026-12-03, after the first walk-through felt far too slow).
- **Drained mode only.**  There is no water rendering.  Underwater mode is out of scope.
- **Arena-based.**  Each scene is a fixed square "arena", 1 km × 1 km by default, centered on a lat/lon.  There is no streaming or LOD in v1.
- **Flat shelf border.**  Anything that is dry at the current tide (or has no data) renders as a flat, visually distinct shelf just above the tide line.  The focus is the bottom, not the land.
- **Tide slider.**  The waterline is a runtime value, not baked in.  Its range comes from the nearest NOAA tide station's datums.
- **Browser only, desktop first.**  Three.js on WebGL2, pointer-lock controls.  It must run acceptably on a laptop iGPU.  Phones and tablets are supported on a best-effort basis through touch controls (added 2026-12-09): they must work, but desktop sets the performance budget and the design.

## Architecture

```
  ┌──────────────┐    arena bundle    ┌──────────────┐
  │  pipeline/   │ ─────────────────► │   viewer/    │
  │  Python CLI  │  (files on disk)   │  TS+Three.js │
  └──────────────┘                    └──────────────┘
```

The two halves share **only** the arena bundle format below.  The viewer must never call NOAA services or depend on pipeline code.  The pipeline must never assume anything about the renderer.

### Repository layout

```
walkable-bathymetry/
  AGENTS.md
  README.md
  pipeline/                 # Python package + CLI ("arena")
    src/walkable_bathymetry/
      cli.py
      sources/bluetopo.py   # tile discovery + download + cache
      sources/tides.py      # NOAA tide station lookup + datums
      build.py              # mosaic → reproject → crop → classify → quantize
      bundle.py             # bundle writer/reader + validation
    tests/
    pyproject.toml
  viewer/                   # TypeScript + Three.js + Vite
    src/
      terrain/heightRule.ts # THE display-height rule (see below)
      terrain/mesh.ts
      terrain/shaders/
      player/controller.ts
      ui/                   # HUD, tide slider, minimap, arena picker
    vite.config.ts          # serves ../arenas at /arenas (no symlink)
    package.json
  arenas/                   # committed, curated arena bundles
    index.json
    <arena-name>/
  docs/                     # screenshots, GIFs, design notes
  .github/workflows/
```

## Arena bundle format (the contract)

The current version is `format_version: 1`.  Any change to this section requires bumping the version, updating both reader and writer, and updating this file in the same change.

Each arena is a directory:

```
arenas/<name>/
  manifest.json
  height.png      # 16-bit grayscale PNG
  mask.png        # 8-bit grayscale PNG
  preview.png     # optional top-down hillshade, used for the minimap and README
```

### Grid conventions

- Square grid, `size_px × size_px`, pixel-center registered.
- Projected into the UTM zone containing the arena center, on the NAD83 datum (for example EPSG:26919 for Rhode Island).
- Row 0 is the **north** edge.  Column 0 is the **west** edge.
- `meters_per_pixel` is uniform in both axes.
- `origin_utm` is the geometric center of the square, not a pixel.  For an even `size_px` it falls on a pixel corner.  The center of the pixel at row `r`, column `c` is:

  ```
  easting  = origin_utm.easting  + (c + 0.5 - size_px / 2) * meters_per_pixel
  northing = origin_utm.northing - (r + 0.5 - size_px / 2) * meters_per_pixel
  ```

  The square's outer edges lie at `±size_px * meters_per_pixel / 2` from the origin.
- All elevations are in **meters, relative to NAVD88, positive up**.  Bottom values are negative.

### height.png

`elevation_m = pixel_value * height_scale + height_offset`

Pixel value `0` is reserved for no data.  Valid data uses 1–65535.  The pipeline chooses `height_scale` and `height_offset` per arena so the full range is used.  Precision should be at least 1 cm for typical arenas.  Validation requires `0 < height_scale <= 0.01`, which limits an arena's elevation range to about 655 m.  `elevation_range_m` holds the decoded min and max of the valid pixels exactly.

### mask.png

| value | meaning |
|---|---|
| 0 | no data (always rendered as shelf) |
| 1 | measured bottom (BlueTopo `bathy_coverage` true; note this includes soundings digitized from nautical charts, see `docs/m0-findings.md`) |
| 2 | interpolated bottom (BlueTopo `bathy_coverage` false, or a small hole filled by the pipeline) |

`height.png` and `mask.png` must agree.  A height of `0` means mask `0`, and mask `0` means a height of `0`.  Validation rejects any bundle where they differ.

### manifest.json

```json
{
  "format_version": 1,
  "name": "newport-fort-adams",
  "title": "Newport (Fort Adams)",
  "center": { "lat": 41.40, "lon": -71.50 },
  "crs": "EPSG:26919",
  "origin_utm": { "easting": 0.0, "northing": 0.0 },
  "size_px": 500,
  "meters_per_pixel": 2.0,
  "height_scale": 0.001,
  "height_offset": -30.0,
  "elevation_range_m": { "min": -8.2, "max": 3.1 },
  "tide": {
    "station_id": "XXXXXXX",
    "station_name": "...",
    "mllw": -0.5,
    "msl": 0.0,
    "mhhw": 0.6,
    "default": 0.0
  },
  "sources": [{ "dataset": "NOAA BlueTopo", "tiles": ["..."], "retrieved": "2026-12-03" }],
  "attribution": "Bathymetry: NOAA Office of Coast Survey, BlueTopo (CC0)."
}
```

`origin_utm` is the UTM coordinate of the arena **center** (see Grid conventions for how pixels relate to it).  `center` is NAD83 geographic (EPSG:4269), the same datum as the grid, and `origin_utm` must lie within half a pixel of `center` projected into `crs`, on each axis separately (so a grid snapped to the source tiles always passes).  `crs` must be the NAD83 UTM north zone (EPSG:26901–26923) that contains `center`.  `size_px` is between 2 and 1024.  `tide` must satisfy `mllw < mhhw`, `mllw <= msl <= mhhw`, and `mllw <= default <= mhhw`.  `retrieved` is an ISO date.  The manifest has no keys beyond those shown; `bundle.py` rejects unknown keys.  Tide values are in meters relative to NAVD88.  An arena built with the manual tide override has no station: it records `"station_id": "manual"` and `"station_name": "Manual override (no station)"`, and `msl` defaults to the midpoint of `mllw` and `mhhw` unless given.  The example values are placeholders, not real data.

`arenas/index.json` lists the available arenas for the viewer's picker:

```json
{ "arenas": [{ "name": "newport-fort-adams", "title": "Newport (Fort Adams)", "path": "newport-fort-adams", "preview": "newport-fort-adams/preview.png" }] }
```

`path` and `preview` are relative to the `arenas/` directory; `preview` is present only when the bundle has one.  Arenas whose names start with `_` (such as `_synthetic`) are for development and are left out unless `arena index --include-dev` is used.

## The display-height rule (critical)

The shelf border and the tide slider both come from one function.  It must be implemented **once in TypeScript** (`viewer/src/terrain/heightRule.ts`) and **mirrored exactly in GLSL**.  Collision and rendering must agree, or the player will float or sink.

```
SHELF_LIP = 0.3   // meters above tide

displayHeight(h, mask, tide, exaggeration):
  if mask == 0 or h >= tide:
      return { y: tide + SHELF_LIP, isShelf: true }
  return { y: tide + (h - tide) * exaggeration, isShelf: false }
```

- Exaggeration scales depth **below the current tide line**, so the shelf height stays fixed when exaggeration changes.
- The player controller samples a CPU copy of the decoded heightfield and mask, and must reproduce the surface the GPU draws, as follows:
  1. Apply the rule at each of the cell's four corner pixels.
  2. Interpolate those display heights across the same triangle the mesh uses.

  Do **not** interpolate raw heights first and apply the rule afterwards: that disagrees with the GPU at the shelf edge.
- Triangulation is fixed.  For a cell with corner pixels NW, NE, SW and SE, the triangles are (NW, SW, NE) and (SW, SE, NE), so the diagonal runs SW to NE.  With `u` the eastward fraction and `v` the southward fraction (both 0 to 1, measured from NW):

  ```
  if u + v <= 1:  y = NW + u * (NE - NW) + v * (SW - NW)
  else:           y = SE + (1 - u) * (SW - SE) + (1 - v) * (NE - SE)
  ```

  The mesh builds its own index buffer to match this; it does not rely on `PlaneGeometry`'s internal ordering.
- The walkable area is the rectangle spanned by the pixel centers.  The half-pixel band outside it belongs to the diorama walls.
- For HUD purposes, `isShelf` and source quality at a point come from the nearest pixel.
- There must be a unit test that checks the TS and GLSL versions agree for a set of sample inputs.  Evaluate the GLSL through a small render-to-texture test, or keep the GLSL generated from a shared constants file and test the TS version thoroughly.
- Tide slider changes only update uniforms and the CPU rule's parameters.  They never rebuild geometry.

## Pipeline (Python)

### Setup (Fedora)

```bash
sudo dnf install python3 python3-pip gdal   # gdal CLI tools for inspection
cd pipeline
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
```

Use Python 3.12 or later.  Prefer `rasterio`, `numpy`, `pyproj`, `shapely`, and `requests` over raw GDAL bindings.  Do not depend on NOAA's `noaabathymetry` package: it requires GDAL's Python bindings and `boto3`, and we need only a small part of it (see `docs/m0-findings.md`).  Read the BlueTopo tile scheme GeoPackage with `sqlite3` and `shapely`, and download over HTTPS with `requests`.  Do not guess field names or URLs; the verified ones are recorded in the M0 findings.

### CLI

```bash
arena build --lat 41.480 --lon -71.335 --size 1000 --name newport-fort-adams [--out ../arenas]
arena inspect ../arenas/newport-fort-adams      # print manifest, stats, coverage %
arena preview ../arenas/newport-fort-adams      # write preview.png hillshade
arena index ../arenas                        # regenerate index.json
```

### Build steps

1. Compute the arena square in the local UTM zone from the center and size.
2. Find the BlueTopo tiles that intersect the square, using the newest tile scheme GeoPackage.  Skip undelivered tiles (no `GeoTIFF_Link`).  Download each tile's GeoTIFF and its `.aux.xml` RAT into a cache (`~/.cache/walkable-bathymetry/` by default, overridable by `WB_CACHE_DIR`), and verify both against the published SHA256.  Never re-download a cached tile.  The delivery date is part of the file name, so a re-delivered tile is a new file.  Fail loudly if any tile is in a different UTM zone from the arena, or if its CRS is not NAD83 / UTM + NAVD88.
3. Mosaic the elevation band and the coverage/contributor information needed for the mask.
4. Reproject to the target UTM CRS and resample to the chosen `meters_per_pixel`.  Use bilinear for elevation and nearest for the mask.  Default to the finest native resolution present (usually 4 m; see M0 findings), capped so `size_px <= 1024`.  When the arena uses a native resolution, snap `origin_utm` so the arena grid lines up with the tile grid, which avoids resampling entirely.  The half-pixel origin tolerance in the bundle contract allows this.
5. Crop to the exact square.
6. Fill **small** interior nodata holes (configurable maximum area) by interpolation, and mark them as mask `2`.  Leave large nodata regions as mask `0`.
7. Look up the nearest NOAA CO-OPS tide station with published datums.  Convert MLLW/MSL/MHHW to NAVD88, and record the station.  If no station with a published NAVD88 datum is within 25 km (configurable), fail with a clear error, or use a documented manual override flag (`--tide-mllw/--tide-mhhw`).
8. Quantize, write the bundle, and validate it with `bundle.py` before exiting.

### Pipeline rules

- No network access in tests.  Use small synthetic rasters and recorded fixtures.
- Raw downloaded tiles are **never** committed.  Only processed bundles in `arenas/` are committed, and each should be under about 5 MB.
- Every bundle written must pass validation (dimensions, value ranges, manifest schema).
- Log what was fetched and from where.  Fail loudly on CRS or datum surprises; never silently "fix" them.
- Tooling: `ruff` (lint + format), `mypy` (strict on `src/`), `pytest`.

## Viewer (TypeScript + Three.js)

### Setup

```bash
sudo dnf install nodejs
cd viewer
npm install
npm run dev        # Vite dev server
npm run build      # static build for GitHub Pages
npm test           # vitest
```

### World mapping

- Three.js is Y-up.  The world origin is the arena center.
- `x = easting - origin.easting`
- `z = -(northing - origin.northing)`  (north is −Z)
- `y = displayHeight(...)`

### Rendering

- Decode `height.png` with a JavaScript PNG decoder that keeps 16-bit samples.  `Image`, canvas and `ImageBitmap` decode to 8 bits per channel and destroy precision.  Upload heights to the GPU as a float or 16-bit integer texture.
- Serve `../arenas` from `vite.config.ts` in dev, and copy it into the build output.  Do not use a symlink: the repo may live on a Windows filesystem.
- Build one `PlaneGeometry`-style grid mesh, one vertex per pixel center, using the triangulation defined in the display-height rule.  Heights are computed in the vertex shader from a height texture plus uniforms (tide, exaggeration), so the tide and exaggeration sliders cost nothing.
- Bottom material: color by depth below tide, contour lines every N meters (configurable), slope-based shading (sand/mud on flats, rock on steep slopes) with tiling detail normals.  Detail is cosmetic only and never changes collision.
- Shelf material: flat, neutral, clearly artificial (a subtle grid is fine).  It must never be confused with terrain.
- Optional overlay: tint interpolated cells (mask `2`) so surveyed vs. guessed bottom is visible.
- Arena edges: "diorama" walls that show the cross-section of the bottom down to a base plane.  The player cannot leave the arena.
- Lighting: a single directional sun plus a hemisphere light.  Shadows are optional and off by default on low-end GPUs.

### Player controller

- Pointer-lock first-person controls: WASD, mouse look, Shift to sprint, Space to jump.
- Gravity, a maximum walkable slope (default 45°), and step-up of about 0.4 m.
- A noclip fly toggle (default `F`) for debugging and screenshots.
- Touch (`player/touch.ts`): a floating joystick on the left half of the scene (drag past the ring to sprint), drag to look on the right half, and Jump/Up, Down and Fly buttons.  It feeds the same `MoveInput` as the keyboard, so physics doesn't know which is in use.  Touch never requests pointer lock.  On coarse pointers `body.touch` switches to a compact layout with the tide and view panels behind a Settings button.
- Ground height comes from the shared display-height rule.

### UI

- HUD: depth below current tide at the player's feet, elevation (NAVD88), lat/lon, and source quality (measured or interpolated).
- Tide slider from MLLW to MHHW, with labeled ticks for MLLW/MSL/MHHW.
- Vertical exaggeration slider (1× to 5×).
- Minimap using `preview.png`, with a player position and heading marker.
- Arena picker driven by `arenas/index.json`.
- An attribution line is always visible.

### Viewer rules

- TypeScript `strict`.  ESLint + Prettier.  No `any` without a comment explaining it.
- Performance budget: a 1024×1024 arena at 60 fps on a recent laptop iGPU.  If a feature threatens this, put it behind a toggle.
- No runtime calls to external services.  All data comes from the bundle.

## Milestones

- **M0 — Data spike.**  Fetch BlueTopo for the Point Judith Pond pilot and inspect it in QGIS/`gdalinfo`.  Record the native resolution, nodata patterns, coverage flag behavior, and nearest tide station datums in `docs/m0-findings.md`.  *Done when:* findings are written down, and meter-scale coverage is confirmed or the pilot area is changed.  **Done (2026-12-03):** Point Judith Pond had no survey data, so the pilot moved to Newport (Fort Adams), 41.480, −71.335, at BlueTopo's native 4 m.
- **M1 — Arena builder.**  The `arena build` command produces a validated bundle for the pilot.  Tests cover quantization, mask classification, the hole-filling limits, and bundle validation.  **Done (2026-12-03).**
- **M2 — Viewer MVP.**  Load the bundle, render the mesh with depth color, contours and shelf, walk the bottom, work the tide slider, and show diorama walls and the HUD.  **Done (2026-12-03).**
- **M3 — Polish.**  Quality overlay, minimap, exaggeration slider, detail textures, arena picker, lighting pass.  **Done (2026-12-04):** detail is procedural (no texture assets) and behind a toggle.
- **M4 — Portfolio.**  3–4 curated arenas committed, GitHub Pages deploy via Actions, and a README with a hero GIF, an architecture diagram, a summary of the bundle format, and attribution.  **Done (2026-12-04)**, with one change: the README uses a still hero image (`docs/hero.jpg`, from the CI smoke test), not a GIF.  A GIF needs a scripted camera path; see `docs/ideas.md`.

Work in milestone order.  Don't start viewer features that depend on bundle fields the pipeline doesn't produce yet.  Use a hand-made synthetic bundle (`arenas/_synthetic/`) to develop the viewer in parallel.

## Out of scope for v1

Global data (GEBCO), underwater rendering, streaming/LOD, arenas over about 2 km, a backend service, on-demand arena builds from the browser, a mobile-specific design or performance tier, VR.  Note good ideas in `docs/ideas.md` instead of building them.

## Working agreements for agents

- Make small, focused changes.  One concern per commit.  Write commit messages in the imperative mood.
- Run linters and tests for whichever half you touched before saying the work is done.
- Do not invent external API endpoints, package functions or dataset fields.  Check the docs or the installed package source first.  If you can't verify something, stop and say so.
- Do not change the bundle contract or the display-height rule without updating this file in the same change.
- Do not commit large binaries, raw source data or secrets.
- Keep `README.md` user-facing (what it is, demo link, how to run).  Keep this file contributor-facing.
- Attribute NOAA data wherever it is displayed or redistributed.
