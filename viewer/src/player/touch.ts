import type { MoveInput } from './physics';

export const JOYSTICK_RADIUS = 56; // CSS px; the knob stops at this distance
export const DEAD_ZONE = 0.12; // fraction of the radius that counts as centered
export const SPRINT_DISTANCE = 1.5; // drag this many radii out to sprint
const LOOK_SENSITIVITY = 0.005; // radians per CSS px of drag

/**
 * Turn a joystick drag of (dx, dy) CSS px from where the thumb landed into
 * movement.  Screen y points down, so dragging up walks forward.  The speed
 * ramps from 0 at the dead zone to 1 at the radius; dragging well past the
 * radius sprints.
 */
export function joystickInput(
  dx: number,
  dy: number,
  radius: number = JOYSTICK_RADIUS,
): { forward: number; right: number; sprint: boolean } {
  const len = Math.hypot(dx, dy);
  const reach = len / radius;
  if (reach <= DEAD_ZONE) return { forward: 0, right: 0, sprint: false };
  const magnitude = (Math.min(reach, 1) - DEAD_ZONE) / (1 - DEAD_ZONE);
  return {
    forward: (-dy / len) * magnitude,
    right: (dx / len) * magnitude,
    sprint: reach >= SPRINT_DISTANCE,
  };
}

export interface TouchHandlers {
  /** The first touch on the scene: hide the start overlay. */
  onActivate(): void;
  onToggleFly(): void;
}

interface Drag {
  id: number;
  x0: number;
  y0: number;
  x: number;
  y: number;
}

/**
 * Touch controls: a floating joystick on the left half of the scene, drag to
 * look on the right half, and buttons for jump (or up/down when flying) and
 * fly.  Uses Pointer Events, so each finger is tracked by its pointerId.
 */
export class TouchControls {
  active = false;
  /** Look change (radians) since the controller last took it. */
  yaw = 0;
  pitch = 0;
  private move: Drag | null = null;
  private look: Drag | null = null;
  private jumpQueued = false;
  private upHeld = false;
  private downHeld = false;
  private flyingShown: boolean | null = null;
  private readonly base: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly upButton: HTMLButtonElement;
  private readonly downButton: HTMLButtonElement;
  private readonly flyButton: HTMLButtonElement;
  private readonly abort = new AbortController();

  constructor(
    private readonly surface: HTMLElement,
    private readonly root: HTMLElement,
    private readonly handlers: TouchHandlers,
  ) {
    root.innerHTML = `
      <div class="joystick" hidden><div class="knob"></div></div>
      <div class="buttons">
        <button type="button" class="fly">Fly</button>
        <button type="button" class="down" hidden>Down</button>
        <button type="button" class="up">Jump</button>
      </div>`;
    const q = <T extends HTMLElement>(selector: string): T => {
      const el = root.querySelector<T>(selector);
      if (!el) throw new Error(`touch controls markup missing ${selector}`);
      return el;
    };
    this.base = q('.joystick');
    this.knob = q('.knob');
    this.upButton = q('.up');
    this.downButton = q('.down');
    this.flyButton = q('.fly');

    const signal = this.abort.signal;
    surface.addEventListener('pointerdown', (e) => this.down(e), { signal });
    surface.addEventListener('pointermove', (e) => this.moved(e), { signal });
    surface.addEventListener('pointerup', (e) => this.up(e), { signal });
    surface.addEventListener('pointercancel', (e) => this.up(e), { signal });
    this.hold(this.upButton, (on) => {
      this.upHeld = on;
      if (on) this.jumpQueued = true;
    });
    this.hold(this.downButton, (on) => (this.downHeld = on));
    this.flyButton.addEventListener('pointerdown', () => handlers.onToggleFly(), { signal });
  }

  /** Movement from the touch controls for this frame. */
  read(flying: boolean): MoveInput {
    this.showFlying(flying);
    const stick = this.move
      ? joystickInput(this.move.x - this.move.x0, this.move.y - this.move.y0)
      : { forward: 0, right: 0, sprint: false };
    const input = {
      ...stick,
      up: flying ? Number(this.upHeld) - Number(this.downHeld) : 0,
      jump: this.jumpQueued,
    };
    this.jumpQueued = false;
    return input;
  }

  dispose(): void {
    this.abort.abort();
  }

  private down(e: PointerEvent): void {
    if (e.pointerType !== 'touch') return;
    e.preventDefault();
    if (!this.active) {
      this.active = true;
      this.root.hidden = false;
      this.handlers.onActivate();
    }
    const drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY };
    const rect = this.surface.getBoundingClientRect();
    if (e.clientX < rect.left + rect.width / 2 && !this.move) {
      this.move = drag;
      this.base.style.left = `${e.clientX}px`;
      this.base.style.top = `${e.clientY}px`;
      this.base.hidden = false;
      this.drawKnob();
    } else if (!this.look) {
      this.look = drag;
    } else {
      return;
    }
    this.surface.setPointerCapture(e.pointerId);
  }

  private moved(e: PointerEvent): void {
    if (this.move?.id === e.pointerId) {
      this.move.x = e.clientX;
      this.move.y = e.clientY;
      this.drawKnob();
    } else if (this.look?.id === e.pointerId) {
      this.yaw -= (e.clientX - this.look.x) * LOOK_SENSITIVITY;
      this.pitch -= (e.clientY - this.look.y) * LOOK_SENSITIVITY;
      this.look.x = e.clientX;
      this.look.y = e.clientY;
    }
  }

  private up(e: PointerEvent): void {
    if (this.move?.id === e.pointerId) {
      this.move = null;
      this.base.hidden = true;
    } else if (this.look?.id === e.pointerId) {
      this.look = null;
    }
  }

  private drawKnob(): void {
    if (!this.move) return;
    const dx = this.move.x - this.move.x0;
    const dy = this.move.y - this.move.y0;
    const len = Math.hypot(dx, dy);
    const k = len > JOYSTICK_RADIUS ? JOYSTICK_RADIUS / len : 1;
    this.knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
    this.base.classList.toggle('sprint', joystickInput(dx, dy).sprint);
  }

  /** Call ``set(true)`` while a button is held and ``set(false)`` when it is let go. */
  private hold(button: HTMLElement, set: (on: boolean) => void): void {
    const signal = this.abort.signal;
    button.addEventListener('pointerdown', () => set(true), { signal });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave'] as const) {
      button.addEventListener(type, () => set(false), { signal });
    }
  }

  private showFlying(flying: boolean): void {
    if (flying === this.flyingShown) return;
    this.flyingShown = flying;
    this.upButton.textContent = flying ? 'Up' : 'Jump';
    this.downButton.hidden = !flying;
    this.flyButton.textContent = flying ? 'Walk' : 'Fly';
    if (!flying) this.downHeld = false;
  }
}
