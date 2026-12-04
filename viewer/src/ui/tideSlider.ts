import type { Tide } from '../bundle/types';

/** Tide slider from MLLW to MHHW with labeled MLLW/MSL/MHHW ticks. */
export class TideSlider {
  private readonly input: HTMLInputElement;
  private readonly readout: HTMLElement;

  constructor(root: HTMLElement, tide: Tide, onChange: (value: number) => void) {
    const span = tide.mhhw - tide.mllw;
    const pct = (v: number): string => `${(((v - tide.mllw) / span) * 100).toFixed(2)}%`;
    root.innerHTML = `
      <label for="tide-input">Tide <output></output></label>
      <input id="tide-input" type="range" list="tide-ticks"
             min="${tide.mllw}" max="${tide.mhhw}" step="0.01" value="${tide.default}" />
      <datalist id="tide-ticks">
        <option value="${tide.mllw}"></option>
        <option value="${tide.msl}"></option>
        <option value="${tide.mhhw}"></option>
      </datalist>
      <div class="ticks">
        <span style="left:${pct(tide.mllw)}">MLLW</span>
        <span style="left:${pct(tide.msl)}">MSL</span>
        <span style="left:${pct(tide.mhhw)}">MHHW</span>
      </div>
      <small></small>`;
    const input = root.querySelector('input');
    const readout = root.querySelector('output');
    const station = root.querySelector('small');
    if (!input || !readout || !station) throw new Error('tide slider markup missing');
    // Bundle text goes in as text, never as markup.
    station.textContent =
      tide.station_id === 'manual'
        ? tide.station_name
        : `${tide.station_name} (${tide.station_id})`;
    this.input = input;
    this.readout = readout;
    this.show(tide.default);
    input.addEventListener('input', () => {
      const value = Number(input.value);
      this.show(value);
      onChange(value);
    });
  }

  private show(value: number): void {
    this.readout.textContent = `${value >= 0 ? '+' : ''}${value.toFixed(2)} m NAVD88`;
  }

  get value(): number {
    return Number(this.input.value);
  }
}
