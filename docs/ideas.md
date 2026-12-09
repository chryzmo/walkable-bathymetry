# Ideas for later

Good ideas that are out of scope for v1.  Note them here instead of building them.

- **Finer source surveys.**  BlueTopo resamples surveys that are often 0.5–1 m down to 4 m (see `docs/m0-findings.md`).  NOAA's survey BAGs or the NBS navigation products could give meter-scale arenas in well-surveyed harbors.  V1 stays on BlueTopo.
- **Data assessment overlay.**  The BlueTopo RAT carries per-contributor survey IDs, dates and uncertainty.  A viewer overlay could show which survey each patch of bottom came from and when.
- **Shadows.**  The terrain uses custom shader materials, so three.js shadow maps would need their shadow chunks wired into those shaders.  A cheaper option is baking a horizon-based shadow or ambient-occlusion term per pixel from the heightfield.  Either way it belongs behind a toggle, off by default on low-end GPUs.
- **Frame-time readout.**  A small fps/frame-time overlay (for example behind a debug key) would make the 60 fps iGPU budget easy to check as features land.
- **Inland lakes and reservoirs (for example Lake Anna, VA).**  BlueTopo has no tiles there; it covers tidal waters and the Great Lakes.  Supporting them would need another bathymetry source, such as a state or USGS lake survey where one exists, and a fixed pool level or reservoir-level range in place of tide datums.  Both would need a bundle format change.
- **Hero GIF.**  A short fly-through for the README.  The viewer would need a debug-only scripted camera path (for example behind a URL parameter) so a headless browser can capture frames without reloading; the CI smoke test could then record them and `ffmpeg` could assemble the GIF.
