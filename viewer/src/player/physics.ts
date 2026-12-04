// First-person movement on the arena surface.  Pure logic, no DOM or three.js,
// so it can be unit tested.  Ground height must come from the shared
// display-height rule (see Heightfield.displayHeightAt).

export const WALK_SPEED = 5.0; // m/s; faster than real walking so a 1 km arena is explorable
export const SPRINT_SPEED = 15.0;
export const FLY_SPEED = 20.0;
export const FLY_SPRINT_SPEED = 60.0;
export const GRAVITY = 9.81;
export const JUMP_SPEED = 3.2; // about a 0.5 m hop
export const EYE_HEIGHT = 1.7;
export const MAX_SLOPE_DEG = 45;
export const STEP_UP = 0.4; // ledges up to this height can be stepped onto
export const PROBE_DISTANCE = 0.5; // how far ahead a step is measured
const MAX_SLOPE_NORMAL_Y = Math.cos((MAX_SLOPE_DEG * Math.PI) / 180);
const ARENA_MARGIN = 0.25;

export interface Ground {
  heightAt(x: number, z: number): number;
  normalAt(x: number, z: number): readonly [number, number, number];
  clamp(x: number, z: number, margin: number): { x: number; z: number };
}

export interface MoveInput {
  /** -1..1, positive forward. */
  forward: number;
  /** -1..1, positive right. */
  right: number;
  /** -1..1, positive up (fly mode only). */
  up: number;
  sprint: boolean;
  jump: boolean;
}

export class PlayerPhysics {
  x = 0;
  z = 0;
  feetY = 0;
  vy = 0;
  grounded = false;
  flying = false;

  constructor(private readonly ground: Ground) {}

  /** Place the player on the ground at (x, z). */
  spawn(x: number, z: number): void {
    const p = this.ground.clamp(x, z, ARENA_MARGIN);
    this.x = p.x;
    this.z = p.z;
    this.feetY = this.ground.heightAt(p.x, p.z);
    this.vy = 0;
    this.grounded = true;
  }

  toggleFlying(): void {
    this.flying = !this.flying;
    this.vy = 0;
    this.grounded = false;
  }

  /** Advance by ``dt`` seconds.  ``yaw`` is the heading, ``pitch`` the look angle. */
  step(input: MoveInput, yaw: number, pitch: number, dt: number): void {
    if (dt <= 0) return;
    if (this.flying) {
      this.fly(input, yaw, pitch, dt);
      return;
    }
    this.walk(input, yaw, dt);
    this.fall(input, dt);
  }

  private fly(input: MoveInput, yaw: number, pitch: number, dt: number): void {
    const speed = input.sprint ? FLY_SPRINT_SPEED : FLY_SPEED;
    const cp = Math.cos(pitch);
    // Camera looks down -z at yaw 0.
    const fx = -Math.sin(yaw) * cp;
    const fy = Math.sin(pitch);
    const fz = -Math.cos(yaw) * cp;
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const p = this.ground.clamp(
      this.x + (fx * input.forward + rx * input.right) * speed * dt,
      this.z + (fz * input.forward + rz * input.right) * speed * dt,
      ARENA_MARGIN,
    );
    this.x = p.x;
    this.z = p.z;
    this.feetY += (fy * input.forward + input.up) * speed * dt;
    // Never fly below the surface.
    this.feetY = Math.max(this.feetY, this.ground.heightAt(this.x, this.z));
  }

  private walk(input: MoveInput, yaw: number, dt: number): void {
    let fwd = input.forward;
    let right = input.right;
    const len = Math.hypot(fwd, right);
    if (len < 1e-6) return;
    if (len > 1) {
      fwd /= len;
      right /= len;
    }
    const speed = input.sprint ? SPRINT_SPEED : WALK_SPEED;
    const dx = (-Math.sin(yaw) * fwd + Math.cos(yaw) * right) * speed * dt;
    const dz = (-Math.cos(yaw) * fwd - Math.sin(yaw) * right) * speed * dt;
    // Try the full move, then slide along each axis.
    for (const [mx, mz] of [
      [dx, dz],
      [dx, 0],
      [0, dz],
    ] as const) {
      if ((mx !== 0 || mz !== 0) && this.tryMove(mx, mz)) return;
    }
  }

  /** Move by (dx, dz) unless the way is too steep or too high. */
  private tryMove(dx: number, dz: number): boolean {
    const target = this.ground.clamp(this.x + dx, this.z + dz, ARENA_MARGIN);
    const here = this.ground.heightAt(this.x, this.z);
    const there = this.ground.heightAt(target.x, target.z);
    if (there > this.feetY + STEP_UP) return false;
    if (this.grounded && there > here) {
      const [, ny] = this.ground.normalAt(target.x, target.z);
      if (ny < MAX_SLOPE_NORMAL_Y) {
        // Steep: allowed only if it is a small step, not a slope that keeps rising.
        const len = Math.hypot(dx, dz);
        const ahead = this.ground.clamp(
          this.x + (dx / len) * PROBE_DISTANCE,
          this.z + (dz / len) * PROBE_DISTANCE,
          ARENA_MARGIN,
        );
        if (this.ground.heightAt(ahead.x, ahead.z) - here > STEP_UP) return false;
      }
    }
    this.x = target.x;
    this.z = target.z;
    return true;
  }

  private fall(input: MoveInput, dt: number): void {
    const groundY = this.ground.heightAt(this.x, this.z);
    if (this.grounded && input.jump) {
      this.vy = JUMP_SPEED;
      this.grounded = false;
    }
    if (this.grounded) {
      const drop = this.feetY - groundY;
      // Follow the ground down gentle slopes; walk off ledges into a fall.
      if (drop > STEP_UP) {
        this.grounded = false;
      } else {
        this.feetY = groundY;
        return;
      }
    }
    this.vy -= GRAVITY * dt;
    this.feetY += this.vy * dt;
    if (this.feetY <= groundY) {
      this.feetY = groundY;
      this.vy = 0;
      this.grounded = true;
    }
  }

  /** Keep the player on top of the ground after the surface moves (tide change). */
  settle(): void {
    const groundY = this.ground.heightAt(this.x, this.z);
    if (this.feetY < groundY || (this.grounded && !this.flying)) {
      this.feetY = groundY;
    }
  }

  get eyeY(): number {
    return this.feetY + EYE_HEIGHT;
  }
}
