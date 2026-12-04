export const MIN_EXAGGERATION = 1;
export const MAX_EXAGGERATION = 5;

export interface ViewControlHandlers {
  onExaggeration(value: number): void;
}

/** Display options that don't belong to the tide: vertical exaggeration. */
export class ViewControls {
  private readonly exaggerationOut: HTMLOutputElement;

  constructor(root: HTMLElement, handlers: ViewControlHandlers) {
    root.innerHTML = `
      <label for="exaggeration-input">Vertical exaggeration <output></output></label>
      <input id="exaggeration-input" type="range"
             min="${MIN_EXAGGERATION}" max="${MAX_EXAGGERATION}" step="0.1" value="1" />`;
    const input = root.querySelector<HTMLInputElement>('#exaggeration-input');
    const out = root.querySelector('output');
    if (!input || !out) throw new Error('view controls markup missing');
    this.exaggerationOut = out;
    this.showExaggeration(1);
    input.addEventListener('input', () => {
      const value = Number(input.value);
      this.showExaggeration(value);
      handlers.onExaggeration(value);
    });
  }

  private showExaggeration(value: number): void {
    this.exaggerationOut.textContent = `${value.toFixed(1)}×`;
  }
}
