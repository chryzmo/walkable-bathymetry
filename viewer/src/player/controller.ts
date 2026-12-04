import type * as THREE from 'three';

import { type MoveInput, PlayerPhysics } from './physics';

const MOUSE_SENSITIVITY = 0.0022; // radians per pixel
const MAX_PITCH = Math.PI / 2 - 0.01;
const MAX_DT = 0.1; // seconds; avoids tunnelling after a stall

/**
 * Pointer-lock first-person controls: WASD to move, mouse to look, Shift to
 * sprint, Space to jump (fly up in noclip), C to fly down, F to toggle noclip.
 */
export class FirstPersonController {
  yaw = 0;
  pitch = 0;
  private readonly keys = new Set<string>();
  private jumpQueued = false;
  private readonly abort = new AbortController();

  constructor(
    readonly physics: PlayerPhysics,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly element: HTMLElement,
    private readonly onLockChange: (locked: boolean) => void = () => undefined,
  ) {
    const signal = this.abort.signal;
    element.addEventListener('click', () => void element.requestPointerLock(), { signal });
    document.addEventListener(
      'pointerlockchange',
      () => {
        if (!this.locked) this.keys.clear();
        this.onLockChange(this.locked);
      },
      { signal },
    );
    document.addEventListener('mousemove', (e) => this.look(e), { signal });
    document.addEventListener('keydown', (e) => this.key(e, true), { signal });
    document.addEventListener('keyup', (e) => this.key(e, false), { signal });
  }

  get locked(): boolean {
    return document.pointerLockElement === this.element;
  }

  private look(e: MouseEvent): void {
    if (!this.locked) return;
    this.yaw -= e.movementX * MOUSE_SENSITIVITY;
    this.pitch = Math.max(
      -MAX_PITCH,
      Math.min(MAX_PITCH, this.pitch - e.movementY * MOUSE_SENSITIVITY),
    );
  }

  private key(e: KeyboardEvent, down: boolean): void {
    if (!this.locked) return;
    if (down && e.code === 'KeyF' && !e.repeat) this.physics.toggleFlying();
    if (down && e.code === 'Space' && !e.repeat) this.jumpQueued = true;
    if (down) this.keys.add(e.code);
    else this.keys.delete(e.code);
    e.preventDefault();
  }

  private input(): MoveInput {
    const k = (code: string): number => (this.keys.has(code) ? 1 : 0);
    const flyUp = this.physics.flying ? k('Space') - k('KeyC') : 0;
    const input = {
      forward: k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown'),
      right: k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft'),
      up: flyUp,
      sprint: this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'),
      jump: this.jumpQueued,
    };
    this.jumpQueued = false;
    return input;
  }

  update(dt: number): void {
    this.physics.step(this.input(), this.yaw, this.pitch, Math.min(dt, MAX_DT));
    this.camera.position.set(this.physics.x, this.physics.eyeY, this.physics.z);
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }

  dispose(): void {
    this.abort.abort();
  }
}
