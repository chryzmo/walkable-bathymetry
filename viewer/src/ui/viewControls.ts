export const MIN_EXAGGERATION = 1;
export const MAX_EXAGGERATION = 5;

export interface ViewControlHandlers {
  onExaggeration(value: number): void;
  onQualityOverlay(on: boolean): void;
  onDetail(on: boolean): void;
}

/** Display options that don't belong to the tide: exaggeration, overlay and detail. */
export class ViewControls {
  private readonly exaggerationOut: HTMLOutputElement;
  private readonly quality: HTMLInputElement;
  private readonly onQualityOverlay: (on: boolean) => void;

  constructor(root: HTMLElement, handlers: ViewControlHandlers) {
    root.innerHTML = `
      <label for="exaggeration-input">Vertical exaggeration <output></output></label>
      <input id="exaggeration-input" type="range"
             min="${MIN_EXAGGERATION}" max="${MAX_EXAGGERATION}" step="0.1" value="1" />
      <label class="check"><input id="quality-input" type="checkbox" />
        Show interpolated bottom <kbd>Q</kbd></label>
      <label class="check"><input id="detail-input" type="checkbox" checked />
        Surface detail</label>`;
    const input = root.querySelector<HTMLInputElement>('#exaggeration-input');
    const out = root.querySelector('output');
    const quality = root.querySelector<HTMLInputElement>('#quality-input');
    const detail = root.querySelector<HTMLInputElement>('#detail-input');
    if (!input || !out || !quality || !detail) throw new Error('view controls markup missing');
    this.exaggerationOut = out;
    this.quality = quality;
    quality.addEventListener('change', () => handlers.onQualityOverlay(quality.checked));
    this.onQualityOverlay = handlers.onQualityOverlay;
    detail.addEventListener('change', () => handlers.onDetail(detail.checked));
    this.showExaggeration(1);
    input.addEventListener('input', () => {
      const value = Number(input.value);
      this.showExaggeration(value);
      handlers.onExaggeration(value);
    });
  }

  toggleQualityOverlay(): void {
    this.quality.checked = !this.quality.checked;
    this.onQualityOverlay(this.quality.checked);
  }

  private showExaggeration(value: number): void {
    this.exaggerationOut.textContent = `${value.toFixed(1)}×`;
  }
}
