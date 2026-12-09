import { describe, expect, it } from 'vitest';

import { DEAD_ZONE, JOYSTICK_RADIUS, SPRINT_DISTANCE, joystickInput } from './touch';

const R = JOYSTICK_RADIUS;

describe('joystickInput', () => {
  it('ignores drags inside the dead zone', () => {
    expect(joystickInput(0, 0)).toEqual({ forward: 0, right: 0, sprint: false });
    expect(joystickInput(R * DEAD_ZONE * 0.9, 0)).toEqual({ forward: 0, right: 0, sprint: false });
  });

  it('walks forward when dragged up the screen and right when dragged right', () => {
    const up = joystickInput(0, -R);
    expect(up.forward).toBeCloseTo(1);
    expect(up.right).toBeCloseTo(0);
    const right = joystickInput(R, 0);
    expect(right.right).toBeCloseTo(1);
    expect(right.forward).toBeCloseTo(0);
    expect(joystickInput(0, R).forward).toBeCloseTo(-1);
  });

  it('ramps speed from the dead zone to the radius', () => {
    const half = joystickInput(0, -R * (DEAD_ZONE + (1 - DEAD_ZONE) / 2));
    expect(half.forward).toBeCloseTo(0.5);
  });

  it('caps speed at 1 past the radius', () => {
    const d = joystickInput(R * 1.2, -R * 1.2);
    expect(Math.hypot(d.forward, d.right)).toBeCloseTo(1);
    expect(d.forward).toBeCloseTo(Math.SQRT1_2);
  });

  it('sprints only when dragged well past the radius', () => {
    expect(joystickInput(0, -R).sprint).toBe(false);
    expect(joystickInput(0, -R * SPRINT_DISTANCE).sprint).toBe(true);
  });
});
