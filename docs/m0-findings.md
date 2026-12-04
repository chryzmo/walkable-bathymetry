# M0 findings: BlueTopo data spike

Done on 2026-12-03 with tile scheme `BlueTopo_Tile_Scheme_20261203_131054.gpkg`.  The spike scripts were throwaway; everything below is reproducible with `curl`, `ogrinfo` and `gdalinfo`.

## Summary

- **The original pilot fails.**  The 1 km square at 41.40, −71.50 (Point Judith Pond) is 99.9% "NBS Generalization": a smooth fill surface with no survey behind it, 4 m resolution and a median uncertainty of 5.9 m.  There is nothing to walk.
- **Meter-scale BlueTopo does not exist in Rhode Island.**  The finest RI tiles are 4 m.  Only 20 tiles nationwide are 2 m, all in Los Angeles and Long Beach harbors.  The underlying surveys are often 0.5–1 m, but BlueTopo resamples them.
- **4 m surveyed bottom is common nearby.**  Three nearby squares are 93–99% surveyed, and Long Beach is 99.8% surveyed at 2 m.
- **The data matches the bundle contract well.**  Tiles are already NAD83 / UTM + NAVD88, so no datum conversion is needed.  The 4 m tiles share a common grid, and tide datums are available relative to NAVD88.
- **Recommendation:** move the pilot to Newport (Fort Adams), 41.480, −71.335, at the native 4 m.  See [Decisions needed](#decisions-needed).

## Access

- **Bucket:** BlueTopo is served from the public S3 bucket `noaa-ocs-nationalbathymetry-pds`.  It is readable over plain HTTPS without credentials.
  - **Listing:** `https://noaa-ocs-nationalbathymetry-pds.s3.amazonaws.com/?list-type=2&prefix=BlueTopo/_BlueTopo_Tile_Scheme/` (S3 ListObjectsV2 XML) returns the current tile scheme.  On the spike date it held exactly one file, 6.7 MB.
- **Tile scheme:** a GeoPackage with one layer of MultiPolygons in WGS84 (EPSG:4326), 12,638 features.  The fields are:
  - `tile`
  - `GeoTIFF_Link` and `RAT_Link` (full HTTPS URLs)
  - `GeoTIFF_SHA256_Checksum` and `RAT_SHA256_Checksum`
  - `Delivered_Date`
  - `Resolution` (a string such as `"4m"`)
  - `UTM` (the zone number, as a string)
- **Tile files:** `BlueTopo/<tile>/BlueTopo_<tile>_<YYYYMMDD>.tiff`, plus a sidecar `.tiff.aux.xml` that holds the raster attribute table (RAT).  The date in the filename changes when a tile is re-delivered, so the cache key should include it.
- **Checksums:** all downloaded files matched their published SHA256.
- **Resolutions in the scheme:** 7,908 tiles at 4 m, 519 at 8 m, 242 at 16 m and 20 at 2 m.  The other 3,949 have no resolution **and no GeoTIFF link**; they are undelivered tiles to skip.

### `noaabathymetry` (v0.8.3)

- **Public API:** `fetch_tiles`, `mosaic_tiles` and `status_tiles`, plus result dataclasses.
- **Dependencies:** it needs GDAL's Python bindings (`from osgeo import gdal`) and `boto3`, uses a SQLite registry per project directory, and downloads through anonymous boto3 S3 clients.
- **Recommendation: don't depend on it.**  `AGENTS.md` prefers rasterio over raw GDAL bindings, and what we need is small:
  - find the newest tile scheme
  - intersect it with one square
  - download two files per tile and check their SHA256
- **How to do that without it:**
  - Plain `requests` against the HTTPS URLs covers the downloads.
  - The GeoPackage is SQLite.  It can be read with `sqlite3`, parsing the geometry blobs (a GeoPackage header followed by WKB) with `shapely.from_wkb`.
  - The alternative is to add `pyogrio` as a dependency.  Decide in M1.
- **Using it as a reference:** its config confirms the field names, the band layout (`Elevation`, `Uncertainty`, `Contributor`), and that the RAT belongs to band 3.

## Tile format

From `gdalinfo` on BH4ZL5FV, BH4ZL5FW and four others:

- **Format:** GeoTIFF with three Float32 bands, internally tiled 512×512, with overviews.
  - Band 1, `Elevation`: meters, positive up.
  - Band 2, `Uncertainty`: meters.
  - Band 3, `Contributor`: a numeric ID that keys into the RAT.
- **CRS:** a compound CRS, `NAD83 / UTM zone 19N + navd88` (EPSG:26919 + EPSG:5103 for RI), and zone 11N for LA.  **This is exactly the contract's horizontal and vertical datum, so no datum transformation is needed.**  The build must still check the CRS of every tile and fail loudly on anything else, for example outside CONUS.
- **Nodata:** `NaN` in all bands.  Elevation and Contributor are NaN in exactly the same pixels in every square examined.
- **Pixel registration:** `AREA_OR_POINT=Area`.  The pixel size is exactly the stated resolution.
- **Grid alignment:**
  - Every RI 4 m tile origin examined is ≡ 2 (mod 4) in both easting and northing, so neighboring tiles share one grid and mosaicking needs no resampling.
  - **Snapping recommendation:** snap the arena grid onto the native grid.  `AGENTS.md` already allows `origin_utm` to sit up to half a pixel from the projected center, and that is enough to snap.  Snapping avoids a bilinear resample (and its blur) entirely when the arena uses the native resolution.
- **Coverage across tiles:** the tile scheme assigns each tile a single UTM zone.  An arena near a zone boundary could need tiles from two zones.  That case is not handled yet; failing loudly is fine for v1.

## Coverage, contributors and the mask

- **RAT fields** (band 3):
  - `value`, `count`
  - `data_assessment`, `coverage`, `bathy_coverage`
  - `feature_least_depth`, `significant_features`, `feature_size`
  - horizontal and vertical uncertainty terms
  - `license_name`, `license_url`
  - `source_survey_id`, `source_institution`
  - `survey_date_start`, `survey_date_end`
- **Contributor IDs are global.**  Across 6 tiles there were 175 distinct IDs; 25 appear in more than one tile, always with identical records apart from `count`.  RATs from several tiles can be merged by `value`.
- **Contributor `0`** is "NBS Generalization" (institution OCS, placeholder date 1807-02-10), with `bathy_coverage=0` and `data_assessment=3`.  It is the fill where no survey exists.
- **`bathy_coverage=1` is broader than "modern survey".**  It includes:
  - NOAA multibeam (`H11930_MB_50cm…`, `H12023_MB_50cm…`)
  - USACE channel condition surveys (`RI_15_PJH_…_CS`)
  - airborne lidar bathymetry and topography (`NCMP`, `JALBTCX`)
  - **soundings digitized from nautical charts** (`US,US,graph,Chart 13219…`)
- **(coverage, bathy_coverage) pairs seen:** (1, 1) 137 times, (0, 0) 30 times, (1, 0) 8 times.  The (1, 0) contributors are real surveys whose gaps were interpolated (`H12023_50cm_MLLW_Xof3.combined`, `Port_areas.interpolated`).  They show up as stripes between survey lines.
- **`data_assessment` values seen:** `1` (174 contributors) and `3` (only the generalization).  **The meaning of these codes has not been checked against NBS documentation.**  Don't encode it until it has been.
- **Mapping to our mask:** the current rule ("1 if `bathy_coverage`, else 2") works as written.  Pixels with contributor 0 or `bathy_coverage=0` become mask 2.
- **Tile-level screening:** the RAT's per-contributor `count` gives a tile's surveyed fraction from a roughly 10 KB download, without fetching the GeoTIFF.  This makes picking curated arenas cheap.

## Nodata and land

- **Land is included.**  Bare-earth lidar gives land elevations up to +22 m in the squares examined.  The display-height rule already turns everything above the tide line into shelf, so no change is needed.
- **Nodata mostly occurs on land:**
  - outside lidar coverage
  - building footprints removed from bare-earth lidar (Newport: 43 regions, the largest 254 px, 29 of them ≤ 4 px)
- **No interior nodata holes below water** in any surveyed square examined.  Hole filling will mostly touch land pixels that end up as shelf anyway, so its maximum size is not critical.

## Tide stations (CO-OPS)

- **Station list:** `https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=waterlevels` returns 303 water-level stations, each with `id`, `name`, `lat` and `lng`.  The `type=tidepredictions` list includes subordinate prediction stations, which are not useful here.
- **Datums:** `…/stations/<id>/datums.json?units=metric` returns `datums`, a list of `{name, description, value}`, all relative to the station datum `STND`.  The response also has an `epoch` field (1983–2001 for the stations below) and `OrthometricDatum: "NAVD88"`.
- **Conversion:** a datum's height relative to NAVD88 is its value minus the `NAVD88` entry's value.

| Station | Distance from candidate | MLLW | MSL | MHHW (m, NAVD88) |
|---|---|---|---|---|
| 8452660 Newport, RI | 2.8 km (Newport); 21.9 km (Harbor of Refuge); 18.6 km (old pilot) | −0.622 | −0.093 | +0.552 |
| 9410678 Long Beach Fire Boat Pier, CA | 3.9 km | −0.115 | +0.748 | +1.561 |
| 9410660 Los Angeles, CA | 8.6 km | −0.062 | +0.799 | +1.611 |

- **MSL is not at NAVD88 zero.**  On the West Coast, MSL is about 0.8 m above NAVD88.  The conversion matters and must not be skipped.
- **Point Judith has no active water-level station.**  The nearest is Newport, 22 km away.  Whether Newport's datums are close enough for Point Judith has not been checked.  "A reasonable distance" for the station lookup still needs a number; 25 km would include Newport for Point Judith.
- **NAVD88 coverage:** not every station publishes a NAVD88 value; only the three above were checked.  Those without one need the `--tide-*` override.

## Candidate squares (1 km, native resolution)

| Square | Center | Resolution | Surveyed | Elevation range (m, NAVD88) | Notes |
|---|---|---|---|---|---|
| Point Judith Pond (original pilot) | 41.400, −71.500 | 4 m | 0.1% | −2.4 to −0.3 | All generalization, featureless; one 695 px nodata patch |
| Great Salt Pond, Block Island | 41.183, −71.583 | 4 m | 96.6% | −15.2 to +21.7 | My coordinates missed the pond; mostly land and nodata |
| Point Judith Harbor of Refuge | 41.365, −71.512 | 4 m | 93.1% | −9.9 to +2.9 | Breakwaters stand out; 2009 NOAA multibeam with striped interpolation; USACE channel surveys |
| **Newport, Fort Adams** | **41.480, −71.335** | **4 m** | **98.7%** | **−25.8 to +18.0** | Shoreline, peninsula and deep channel; 2011 and 2025 NOAA multibeam, lidar; tide station 2.8 km away |
| Long Beach outer harbor | 33.730, −118.180 | 2 m | 99.8% | −26.1 to +5.0 | 2024 Port of Long Beach multibeam (50 cm source); mostly a flat dredged floor around −16 m |

![Four candidate squares at native resolution](m0-candidates.png)

*Top-down view of four squares: Great Salt Pond, Harbor of Refuge, Newport, Long Beach.  Blue is deeper, brown is above 0 m NAVD88, dark gray is nodata, and a red tint marks `bathy_coverage=0`.  Bathymetry: NOAA Office of Coast Survey, BlueTopo (CC0).*

## Decisions needed

1. **Pilot area.**  Recommendation: Newport (Fort Adams), 41.480, −71.335.  It has the most varied terrain, nearly complete survey coverage, and a tide station with NAVD88 datums 3 km away.  Harbor of Refuge is a good second arena, and Long Beach is a good 2 m showcase for M4.
2. **Resolution.**  Accept 4 m as the normal v1 resolution, since meter-scale BlueTopo does not exist outside LA and Long Beach.  A 1 km arena is then 250×250 vertices, well within the performance budget.  Detail normals have to carry the close-up look.  Using the finer source surveys (BAGs) is a v2 idea for `docs/ideas.md`, since `AGENTS.md` keeps v1 to BlueTopo.
3. **Tile discovery:** use `sqlite3` plus `shapely` for the GeoPackage, rather than `noaabathymetry` or `pyogrio`.
4. **Snapping:** snap the arena grid to the native tile grid.
