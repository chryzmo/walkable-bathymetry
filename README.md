# Walkable Bathymetry

Drain the water out of a harbor and walk around on the bottom.

**[Try it in your browser](https://chryzmo.github.io/walkable-bathymetry/)** (desktop, WebGL2).

Walkable Bathymetry turns a small patch of real US seafloor into a 3D scene you can explore in first person in the browser.  The water is gone: you walk across the bottom at human scale, climb out of channels, and look up at shorelines and breakwaters from below the waterline.  A tide slider moves the shoreline, so you can watch the flats come and go between low and high tide.

![A drained ship channel and slip in San Pedro Bay, seen from above the bottom](docs/hero.jpg)

*San Pedro Bay, California, drained at mean sea level: a dredged ship channel about 24 m deep, with a slip between pier walls beyond it.  Gray squares are land and anything above the tide, shown as a flat shelf.  2 m NOAA BlueTopo data.*

## What you can do

- **Walk the bottom** in first person, at 1:1 scale in meters.  Slopes steeper than 45° stop you, small ledges can be stepped up, and you can jump, sprint or fly.
- **Move the tide** between mean lower low water and mean higher high water, using datums from the nearest NOAA tide station.  Anything above the waterline becomes a flat gray "shelf", so the bottom stays the focus.
- **Read the ground under your feet:** depth below the current tide, elevation, latitude and longitude, and whether that spot was surveyed or interpolated.
- **Exaggerate the relief** up to 5× to bring out gentle features, and **highlight interpolated bottom** to see where the data is a guess.  Up close, procedural sand ripples and rock texture add detail that the 4 m data can't (cosmetic only, and it can be switched off).
- **See the cross-section** in the "diorama" walls around the edge of each arena.

## How it works

The project has two halves that share only a small file format, the **arena bundle**.

```mermaid
flowchart LR
    subgraph NOAA["NOAA open data"]
        BT["BlueTopo tiles<br/>(S3, CC0)"]
        COOPS["CO-OPS tide<br/>station datums"]
    end

    subgraph Pipeline["pipeline/ · Python CLI"]
        direction TB
        D["Find and download tiles<br/>(SHA256-verified cache)"]
        M["Mosaic and crop to a<br/>square in local UTM"]
        C["Classify measured vs.<br/>interpolated; fill small holes"]
        T["Look up tide datums,<br/>convert to NAVD88"]
        Q["Quantize and validate"]
        D --> M --> C --> Q
        T --> Q
    end

    subgraph Bundle["arenas/&lt;name&gt;/"]
        F["manifest.json<br/>height.png (16-bit)<br/>mask.png<br/>preview.png"]
    end

    subgraph Viewer["viewer/ · TypeScript + Three.js"]
        direction TB
        L["Decode bundle"]
        G["GPU terrain mesh:<br/>heights in the vertex shader"]
        P["CPU heightfield:<br/>walking and collision"]
        U["HUD and tide slider"]
        L --> G
        L --> P
        U --> G
        U --> P
    end

    BT --> D
    COOPS --> T
    Q --> F
    F --> L
```

**The pipeline** runs offline, on your machine.  Given a latitude, longitude and size, it finds the [NOAA BlueTopo](https://nauticalcharts.noaa.gov/data/bluetopo.html) tiles that cover the square and downloads and caches them.  It then builds a square grid aligned with the source tiles, so no resampling is needed at native resolution.  Each pixel is marked as measured or interpolated using BlueTopo's per-survey coverage flags.  The tide range comes from the nearest [NOAA CO-OPS](https://tidesandcurrents.noaa.gov/) water-level station, converted to the same vertical datum as the terrain (NAVD88).

**The arena bundle** is a directory of plain files: a JSON manifest (location, grid, scaling, tide datums, sources, attribution) and two grayscale PNGs.  `height.png` stores elevations as 16-bit values, and `mask.png` marks each pixel as measured, interpolated or no data.  Bundles are small (well under a megabyte for a 1 km arena) and are committed to the repository, so the viewer needs no server and makes no calls to outside services.

**The viewer** is a static web app.  It decodes the bundle in the browser (16-bit PNGs need a JavaScript decoder; browsers' built-in decoding would cut them to 8 bits).  The terrain is drawn as one grid mesh, with one vertex per pixel.

One rule decides what you see and what you stand on: **the display-height rule**.  Bottom below the current tide is drawn at its true elevation, and anything at or above the tide, or with no data, is drawn as a flat shelf just above the waterline.  The rule runs per vertex on the GPU, so moving the tide slider only changes a shader uniform.  A CPU copy of the same rule, interpolated over the same triangles, gives the ground height for walking, so you never float above or sink into what's drawn.  A test checks that the GLSL and TypeScript versions agree.

The full bundle format and the contributor guide are in [AGENTS.md](AGENTS.md).

## Running it

### Viewer

You need Node.js 22 or later.

```bash
cd viewer
npm install
npm run dev
```

Open http://localhost:5173.  It loads the first arena in `arenas/index.json`.  To pick one, add `?arena=<name>`, for example `?arena=_synthetic` for the hand-made test arena.

| Control | Action |
|---|---|
| Click | Capture the mouse and start walking |
| W A S D / arrow keys | Move |
| Mouse | Look |
| Shift | Sprint |
| Space | Jump (fly up while flying) |
| F | Toggle flying |
| Q | Highlight interpolated bottom |
| C | Fly down |
| Esc | Release the mouse |

`npm run build` writes a static site to `viewer/dist/`, with the arenas copied in.  It is ready to host on any static file server.  The live demo is deployed this way by `.github/workflows/pages.yml` on every merge to `main`.

### Building an arena

You need Python 3.12 or later.

```bash
cd pipeline
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"

arena build --lat 41.480 --lon -71.335 --size 1000 \
    --name newport-fort-adams --title "Newport (Fort Adams)" --out ../arenas
arena preview ../arenas/newport-fort-adams   # top-down hillshade
arena inspect ../arenas/newport-fort-adams   # summary and coverage
arena index ../arenas                        # update the viewer's arena list
```

- **Cache:** downloaded tiles are cached in `~/.cache/walkable-bathymetry/`; set `WB_CACHE_DIR` to change that.
- **No tide station nearby:** if there's no station with NAVD88 datums within 25 km, `build` stops and says so.  You can then set the tide range by hand with `--tide-mllw` and `--tide-mhhw` (meters, NAVD88).
- **Where to look:** BlueTopo coverage varies a lot.  Some areas are fully surveyed, while others are only a smooth generalized fill.  Well-surveyed harbors and channels make the best arenas.  `arena inspect` shows the measured fraction.

### Tests

```bash
cd pipeline && ruff format --check . && ruff check . && mypy && pytest
cd viewer && npm run lint && npm run typecheck && npm test
```

Neither test suite touches the network.

## Repository layout

```
pipeline/   Python package and the `arena` CLI
viewer/     TypeScript + Three.js viewer (Vite)
arenas/     Committed arena bundles and index.json
docs/       Data notes, plans and images
```

## Scope and limits

- **US waters only.**  BlueTopo covers US coastal and Great Lakes waters.
- **Resolution:** most BlueTopo tiles are 4 m, so the ground is smooth rather than detailed up close.
- **Browsers with WebGL2.**  Built for desktop with mouse and keyboard.  Phones and tablets work with touch controls (left thumb moves, right thumb looks), but large arenas may run slowly on older phones.
- **No water.**  The scene is always drained; there is no underwater rendering.
- **Small arenas:** each arena is a fixed square of up to about 2 km.

## Data and attribution

- **Bathymetry:** [NOAA Office of Coast Survey, BlueTopo](https://nauticalcharts.noaa.gov/data/bluetopo.html), public domain (CC0).  BlueTopo compiles many sources (NOAA hydrographic surveys, US Army Corps of Engineers surveys, airborne lidar, and some soundings from nautical charts), so quality varies from place to place.
- **Tide datums:** [NOAA CO-OPS](https://tidesandcurrents.noaa.gov/).

Each arena's manifest lists the exact tiles and tide station used.  The viewer always shows the attribution.

This project is not affiliated with or endorsed by NOAA.  Don't use it for navigation.

## License

- **Code** (`pipeline/`, `viewer/`): [MIT](LICENSE).
- **Arena bundles** (`arenas/`): public domain under [CC0 1.0](arenas/LICENSE), like the NOAA data they come from.
