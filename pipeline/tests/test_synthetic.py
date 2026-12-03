"""The synthetic arena must validate and contain every feature it promises."""

from __future__ import annotations

import math
from collections import deque
from pathlib import Path

import numpy as np
import pytest
from numpy.typing import NDArray

from walkable_bathymetry import synthetic
from walkable_bathymetry.bundle import (
    MASK_INTERPOLATED,
    MASK_MEASURED,
    MASK_NODATA,
    Bundle,
    read_bundle,
    write_bundle,
)


@pytest.fixture(scope="module")
def bundle() -> Bundle:
    return synthetic.synthetic_bundle()


def _components(region: NDArray[np.bool_]) -> list[int]:
    """Sizes of 4-connected components of a boolean grid."""
    seen = np.zeros_like(region)
    sizes: list[int] = []
    for start in zip(*np.nonzero(region), strict=True):
        if seen[start]:
            continue
        seen[start] = True
        queue, size = deque([start]), 0
        while queue:
            r, c = queue.popleft()
            size += 1
            for nr, nc in ((r + 1, c), (r - 1, c), (r, c + 1), (r, c - 1)):
                inside = 0 <= nr < region.shape[0] and 0 <= nc < region.shape[1]
                if inside and region[nr, nc] and not seen[nr, nc]:
                    seen[nr, nc] = True
                    queue.append((nr, nc))
        sizes.append(size)
    return sorted(sizes)


def test_writes_a_valid_bundle(tmp_path: Path, bundle: Bundle) -> None:
    out = tmp_path / synthetic.NAME
    write_bundle(bundle, out)
    loaded = read_bundle(out)
    assert loaded.manifest == bundle.manifest
    total = sum(f.stat().st_size for f in out.iterdir())
    assert total < 5_000_000


def test_is_deterministic(bundle: Bundle) -> None:
    again = synthetic.synthetic_bundle()
    assert again.manifest == bundle.manifest
    assert np.array_equal(again.height, bundle.height)


def test_uses_every_mask_value(bundle: Bundle) -> None:
    values = set(np.unique(bundle.mask).tolist())
    assert values == {MASK_NODATA, MASK_MEASURED, MASK_INTERPOLATED}


def test_has_one_large_and_one_small_hole(bundle: Bundle) -> None:
    sizes = _components(bundle.mask == MASK_NODATA)
    assert len(sizes) == 2
    assert sizes[0] == 9
    assert sizes[1] > 1000


def test_ramp_crosses_the_whole_tide_band(bundle: Bundle) -> None:
    tide = bundle.manifest.tide
    row = bundle.elevation()[synthetic.SIZE_PX // 2]
    assert row[0] > tide.mhhw  # dry at every tide
    assert np.nanmin(row) < tide.mllw  # wet at every tide
    # Gentle enough that the shoreline moves visibly as the tide changes.
    ramp_x, _ = synthetic.local_coordinates()
    span = (ramp_x[0] >= synthetic.RAMP_END_X) & (ramp_x[0] <= synthetic.RAMP_START_X)
    slope = np.max(np.abs(np.diff(row[span]))) / synthetic.METERS_PER_PIXEL
    assert math.degrees(math.atan(slope)) < 5


def test_has_walls_steeper_than_the_walk_limit(bundle: Bundle) -> None:
    elev = bundle.elevation()
    mpp = synthetic.METERS_PER_PIXEL
    steepest = max(
        float(np.nanmax(np.abs(np.diff(elev, axis=0)))),
        float(np.nanmax(np.abs(np.diff(elev, axis=1)))),
    )
    assert math.degrees(math.atan(steepest / mpp)) > 55


def test_block_top_stays_underwater(bundle: Bundle) -> None:
    x, y = synthetic.local_coordinates()
    x0, x1 = synthetic.BLOCK_X
    y0, y1 = synthetic.BLOCK_Y
    top = bundle.elevation()[(x > x0) & (x < x1) & (y > y0) & (y < y1)]
    assert np.nanmax(top) < bundle.manifest.tide.mllw


def test_cli_requires_matching_directory_name(tmp_path: Path) -> None:
    with pytest.raises(SystemExit):
        synthetic.main(["--out", str(tmp_path / "wrong-name")])
