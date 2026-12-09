import { MASK_INTERPOLATED, MASK_MEASURED, type Manifest } from '../bundle/types';
import { utmToLatLon, zoneFromCrs } from '../geo/utm';
import { displayHeight } from '../terrain/heightRule';
import type { Heightfield } from '../terrain/heightfield';

export interface HudState {
  x: number;
  z: number;
  tide: number;
  flying: boolean;
}

/** What the HUD shows for a point; pure so it can be tested. */
export function describePoint(
  manifest: Manifest,
  heightfield: Heightfield,
  state: HudState,
): { depth: string; elevation: string; position: string; quality: string } {
  const h = heightfield.rawElevationAt(state.x, state.z);
  const mask = heightfield.maskAt(state.x, state.z);
  const shelf = h === null || displayHeight(h, mask, state.tide, 1).isShelf;
  const zone = zoneFromCrs(manifest.crs);
  const { lat, lon } = utmToLatLon(
    zone,
    manifest.origin_utm.easting + state.x,
    manifest.origin_utm.northing - state.z,
  );
  let quality = 'No data';
  if (h !== null && shelf) quality = 'Dry at this tide';
  else if (mask === MASK_MEASURED) quality = 'Measured';
  else if (mask === MASK_INTERPOLATED) quality = 'Interpolated';
  return {
    depth: shelf || h === null ? '—' : `${(state.tide - h).toFixed(2)} m`,
    elevation: h === null ? '—' : `${h.toFixed(2)} m NAVD88`,
    position: `${lat.toFixed(5)}°, ${lon.toFixed(5)}°`,
    quality,
  };
}

export class Hud {
  private readonly fields: Record<
    'depth' | 'elevation' | 'position' | 'quality' | 'mode',
    HTMLElement
  >;

  constructor(root: HTMLElement) {
    root.innerHTML = `
      <dl>
        <dt>Depth below tide</dt><dd data-f="depth"></dd>
        <dt>Elevation</dt><dd data-f="elevation"></dd>
        <dt>Position</dt><dd data-f="position"></dd>
        <dt>Source</dt><dd data-f="quality"></dd>
        <dt>Mode</dt><dd data-f="mode"></dd>
      </dl>`;
    const get = (name: string): HTMLElement => {
      const el = root.querySelector<HTMLElement>(`[data-f="${name}"]`);
      if (!el) throw new Error(`HUD field ${name} missing`);
      return el;
    };
    this.fields = {
      depth: get('depth'),
      elevation: get('elevation'),
      position: get('position'),
      quality: get('quality'),
      mode: get('mode'),
    };
  }

  update(manifest: Manifest, heightfield: Heightfield, state: HudState): void {
    const d = describePoint(manifest, heightfield, state);
    this.fields.depth.textContent = d.depth;
    this.fields.elevation.textContent = d.elevation;
    this.fields.position.textContent = d.position;
    this.fields.quality.textContent = d.quality;
    const mode = state.flying ? 'Flying' : 'Walking';
    // The F key means nothing on a phone; the touch layout has a Fly button.
    const hint = document.body.classList.contains('touch')
      ? ''
      : state.flying
        ? ' (F to walk)'
        : ' (F to fly)';
    this.fields.mode.textContent = mode + hint;
  }
}
