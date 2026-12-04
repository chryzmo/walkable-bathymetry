import { describe, expect, it } from 'vitest';

import {
  EYE_HEIGHT,
  GRAVITY,
  type Ground,
  type MoveInput,
  PlayerPhysics,
  SPRINT_SPEED,
  WALK_SPEED,
} from './physics';

const STILL: MoveInput = { forward: 0, right: 0, up: 0, sprint: false, jump: false };
const FORWARD: MoveInput = { ...STILL, forward: 1 };
const DT = 1 / 60;

/** Ground from a height function, with numerical normals and a square boundary. */
function ground(height: (x: number, z: number) => number, extent = 100): Ground {
  return {
    heightAt: height,
    normalAt(x, z) {
      const e = 1e-3;
      const dx = (height(x + e, z) - height(x - e, z)) / (2 * e);
      const dz = (height(x, z + e) - height(x, z - e)) / (2 * e);
      const len = Math.hypot(dx, 1, dz);
      return [-dx / len, 1 / len, -dz / len];
    },
    clamp(x, z, margin) {
      const l = extent - margin;
      return { x: Math.min(Math.max(x, -l), l), z: Math.min(Math.max(z, -l), l) };
    },
  };
}

function run(p: PlayerPhysics, input: MoveInput, seconds: number, yaw = 0): void {
  for (let t = 0; t < seconds; t += DT) p.step(input, yaw, 0, DT);
}

describe('PlayerPhysics', () => {
  it('walks at diver pace on flat ground, facing north (-z) at yaw 0', () => {
    const p = new PlayerPhysics(ground(() => -3));
    p.spawn(0, 0);
    run(p, FORWARD, 1);
    expect(p.z).toBeCloseTo(-WALK_SPEED, 1);
    expect(p.x).toBeCloseTo(0, 6);
    expect(p.feetY).toBe(-3);
    expect(p.eyeY).toBe(-3 + EYE_HEIGHT);
  });

  it('sprints faster', () => {
    const p = new PlayerPhysics(ground(() => 0));
    p.spawn(0, 0);
    run(p, { ...FORWARD, sprint: true }, 1);
    expect(p.z).toBeCloseTo(-SPRINT_SPEED, 1);
  });

  it('turns with yaw: yaw +90 degrees faces west', () => {
    const p = new PlayerPhysics(ground(() => 0));
    p.spawn(0, 0);
    run(p, FORWARD, 1, Math.PI / 2);
    expect(p.x).toBeCloseTo(-WALK_SPEED, 1);
  });

  it('follows gentle slopes up and down', () => {
    const slope = (_x: number, z: number): number => -z * 0.3; // rises to the north
    const p = new PlayerPhysics(ground(slope));
    p.spawn(0, 0);
    run(p, FORWARD, 2);
    expect(p.grounded).toBe(true);
    expect(p.feetY).toBeCloseTo(slope(p.x, p.z), 6);
  });

  it('cannot climb a slope steeper than 45 degrees', () => {
    // Flat, then a 60-degree wall rising from z = -2 northward.
    const wall = (_x: number, z: number): number => (z < -2 ? (-2 - z) * Math.tan(Math.PI / 3) : 0);
    const p = new PlayerPhysics(ground(wall));
    p.spawn(0, 0);
    run(p, FORWARD, 5);
    expect(p.z).toBeGreaterThan(-2.2);
    expect(p.feetY).toBeLessThan(0.4);
  });

  it('steps up a small ledge such as the shelf lip', () => {
    const ledge = (_x: number, z: number): number => (z < -1 ? 0.3 : 0);
    const p = new PlayerPhysics(ground(ledge));
    p.spawn(0, 0);
    run(p, FORWARD, 3);
    expect(p.z).toBeLessThan(-2);
    expect(p.feetY).toBeCloseTo(0.3, 6);
  });

  it('is blocked by a ledge taller than the step-up height', () => {
    const ledge = (_x: number, z: number): number => (z < -1 ? 0.6 : 0);
    const p = new PlayerPhysics(ground(ledge));
    p.spawn(0, 0);
    run(p, FORWARD, 3);
    expect(p.z).toBeGreaterThanOrEqual(-1); // stops at the foot of the ledge
    expect(p.feetY).toBe(0);
  });

  it('slides along a wall when moving diagonally into it', () => {
    const wall = (_x: number, z: number): number => (z < -1 ? 5 : 0);
    const p = new PlayerPhysics(ground(wall));
    p.spawn(0, 0);
    run(p, { ...FORWARD, right: 1 }, 2);
    expect(p.z).toBeGreaterThan(-1);
    expect(p.x).toBeGreaterThan(1);
  });

  it('walks off a ledge and falls under gravity', () => {
    const drop = (_x: number, z: number): number => (z < -1 ? -5 : 0);
    const p = new PlayerPhysics(ground(drop));
    p.spawn(0, 0);
    run(p, FORWARD, 0.8);
    expect(p.grounded).toBe(false);
    run(p, STILL, 2);
    expect(p.grounded).toBe(true);
    expect(p.feetY).toBe(-5);
  });

  it('jumps about half a meter and lands', () => {
    const p = new PlayerPhysics(ground(() => 0));
    p.spawn(0, 0);
    let peak = 0;
    p.step({ ...STILL, jump: true }, 0, 0, DT);
    for (let i = 0; i < 120; i++) {
      p.step(STILL, 0, 0, DT);
      peak = Math.max(peak, p.feetY);
    }
    expect(peak).toBeGreaterThan(0.4);
    expect(peak).toBeLessThan(0.7);
    expect(p.grounded).toBe(true);
    expect(GRAVITY).toBeCloseTo(9.81);
  });

  it('stays inside the arena', () => {
    const p = new PlayerPhysics(ground(() => 0, 10));
    p.spawn(0, 0);
    run(p, { ...FORWARD, sprint: true }, 10);
    expect(p.z).toBeGreaterThanOrEqual(-10);
    expect(p.z).toBeCloseTo(-9.75, 6);
  });

  it('flies freely in noclip but never below the ground', () => {
    const p = new PlayerPhysics(ground(() => 0));
    p.spawn(0, 0);
    p.toggleFlying();
    run(p, { ...STILL, up: 1 }, 1);
    expect(p.feetY).toBeGreaterThan(5);
    run(p, { ...STILL, up: -1 }, 5);
    expect(p.feetY).toBe(0);
  });

  it('settles onto ground that rose under it (tide change)', () => {
    let level = 0;
    const p = new PlayerPhysics(ground(() => level));
    p.spawn(0, 0);
    level = 0.5;
    p.settle();
    expect(p.feetY).toBe(0.5);
  });
});
