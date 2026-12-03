import { describe, expect, it } from 'vitest';
import { FlickDetector } from '../src/flick.js';
import { OneEuroFilter } from '../src/filters.js';
import {
  captureReference,
  forearmHeading,
  forearmPitch,
  gravityRoll,
  pointerFrom,
  twistAngle,
} from '../src/inputs.js';
import { DEG, angleBetween, fromAxisAngle, multiply, rotate, toW3C, wrapAngle } from '../src/quat.js';
import { installWristSimulator, poseToQuat } from '../src/simulator.js';

const close = (a: number, b: number, tolDeg = 0.01) => expect(Math.abs(wrapAngle(a - b)) / DEG).toBeLessThan(tolDeg);

describe('toW3C', () => {
  it('reorders w-first readings (current glasses builds)', () => {
    expect(toW3C([1, 0, 0, 0], 'wxyz')).toEqual([0, 0, 0, 1]);
  });
  it('keeps x-first readings', () => {
    expect(toW3C([0, 0, 0, 1], 'xyzw')).toEqual([0, 0, 0, 1]);
  });
  it('normalises', () => {
    const q = toW3C([2, 0, 0, 0], 'wxyz')!;
    expect(Math.hypot(...q)).toBeCloseTo(1, 12);
  });
  it('rejects short, empty, zero and non-finite input', () => {
    expect(toW3C(null, 'wxyz')).toBeNull();
    expect(toW3C([1, 2, 3], 'wxyz')).toBeNull();
    expect(toW3C([0, 0, 0, 0], 'wxyz')).toBeNull();
    expect(toW3C([NaN, 0, 0, 1], 'xyzw')).toBeNull();
  });
});

describe('pose helpers', () => {
  it('forearm pitch and heading follow the pose', () => {
    const q = poseToQuat({ yaw: 30, pitch: 20, roll: 45 });
    close(forearmPitch(q), 20 * DEG);
    close(forearmHeading(q) - forearmHeading(poseToQuat({ yaw: 0, pitch: 0, roll: 0 })), 30 * DEG);
  });
  it('q and -q are the same rotation', () => {
    const q = poseToQuat({ yaw: 10, pitch: 5, roll: 3 });
    expect(angleBetween(q, [-q[0], -q[1], -q[2], -q[3]])).toBeCloseTo(0, 6);
  });
});

describe('gravityRoll', () => {
  it('matches twistAngle when the arm is level and forward', () => {
    for (const r of [-80, -30, 0, 15, 60, 85]) {
      const q = poseToQuat({ yaw: 0, pitch: 0, roll: r });
      close(gravityRoll(q).angle, r * DEG);
      close(twistAngle(q), r * DEG);
    }
  });

  it('stays on the true roll wherever the arm points (no leak)', () => {
    let worstGravity = 0;
    let worstTwist = 0;
    for (const yaw of [-60, -20, 0, 35, 70]) {
      for (const pitch of [-50, -20, 0, 25, 55]) {
        for (const roll of [-60, -15, 0, 30, 75]) {
          const q = poseToQuat({ yaw, pitch, roll });
          worstGravity = Math.max(worstGravity, Math.abs(wrapAngle(gravityRoll(q).angle - roll * DEG)));
          worstTwist = Math.max(worstTwist, Math.abs(wrapAngle(twistAngle(q) - roll * DEG)));
        }
      }
    }
    expect(worstGravity / DEG).toBeLessThan(1e-6);
    // The projection form leaks badly once the arm moves; this is why gravityRoll exists.
    expect(worstTwist / DEG).toBeGreaterThan(10);
  });

  it('reports falling confidence as the forearm nears vertical', () => {
    expect(gravityRoll(poseToQuat({ yaw: 0, pitch: 0, roll: 0 })).confidence).toBeCloseTo(1, 6);
    expect(gravityRoll(poseToQuat({ yaw: 0, pitch: 60, roll: 0 })).confidence).toBeCloseTo(0.5, 6);
    expect(gravityRoll(poseToQuat({ yaw: 0, pitch: 90, roll: 10 })).confidence).toBeLessThan(1e-6);
  });

  it('twistAngle and gravityRoll give identical numbers for q and -q', () => {
    const q = poseToQuat({ yaw: 12, pitch: -8, roll: 30 });
    const n: typeof q = [-q[0], -q[1], -q[2], -q[3]];
    expect(twistAngle(n)).toBeCloseTo(twistAngle(q), 12); // was -330 deg vs +30 deg before wrapping
    expect(gravityRoll(n).angle).toBeCloseTo(gravityRoll(q).angle, 12);
    const level = poseToQuat({ yaw: 0, pitch: 0, roll: 30 });
    expect(twistAngle([-level[0], -level[1], -level[2], -level[3]]) / DEG).toBeCloseTo(30, 9);
  });

  it('wraps across +/-180', () => {
    const q = poseToQuat({ yaw: 0, pitch: 0, roll: 179 });
    const q2 = poseToQuat({ yaw: 0, pitch: 0, roll: -179 });
    expect(Math.abs(wrapAngle(gravityRoll(q).angle - gravityRoll(q2).angle)) / DEG).toBeCloseTo(2, 6);
  });
});

describe('pointerFrom', () => {
  const ref = captureReference(poseToQuat({ yaw: 0, pitch: 0, roll: 0 }));
  const range = { horizontalDeg: 20, verticalDeg: 10 };

  it('is centred at the reference pose', () => {
    const p = pointerFrom(poseToQuat({ yaw: 0, pitch: 0, roll: 40 }), ref, range);
    expect(p.x).toBeCloseTo(0, 9);
    expect(p.y).toBeCloseTo(0, 9);
  });
  it('swinging right moves +x, raising moves -y (CSS up)', () => {
    const p = pointerFrom(poseToQuat({ yaw: -10, pitch: 5, roll: 0 }), ref, range);
    expect(p.x).toBeCloseTo(0.5, 6);
    expect(p.y).toBeCloseTo(-0.5, 6);
  });
  it('clamps to the edges', () => {
    const p = pointerFrom(poseToQuat({ yaw: 80, pitch: -40, roll: 0 }), ref, range);
    expect(p).toEqual({ x: -1, y: 1 });
  });
  it('ignores wrist roll (rotating about the pointing axis)', () => {
    const a = pointerFrom(poseToQuat({ yaw: -7, pitch: 3, roll: 0 }), ref, range);
    const b = pointerFrom(poseToQuat({ yaw: -7, pitch: 3, roll: 70 }), ref, range);
    expect(b.x).toBeCloseTo(a.x, 9);
    expect(b.y).toBeCloseTo(a.y, 9);
  });
});

describe('FlickDetector', () => {
  const feed = (d: FlickDetector, from: number, to: number, ms: number, axis: 'yaw' | 'pitch' | 'roll', t0 = 0) => {
    const out: string[] = [];
    const steps = Math.max(1, Math.round(ms / 20));
    for (let i = 0; i <= steps; i++) {
      const v = from + ((to - from) * i) / steps;
      const pose = { yaw: 0, pitch: 0, roll: 0, [axis]: v };
      const q = poseToQuat(pose);
      const r = gravityRoll(q);
      const dir = d.push(t0 + (ms * i) / steps, forearmHeading(q), forearmPitch(q), r.angle, r.confidence > 0.35);
      if (dir) out.push(dir);
    }
    return out;
  };

  it('detects a fast swing right', () => {
    expect(feed(new FlickDetector(), 0, -35, 100, 'yaw')).toEqual(['right']);
  });
  it('detects up, down and twists', () => {
    expect(feed(new FlickDetector(), 0, 30, 100, 'pitch')).toEqual(['up']);
    expect(feed(new FlickDetector(), 0, -30, 100, 'pitch')).toEqual(['down']);
    // +roll tips the top of the wrist to the right: clockwise to the wearer.
    expect(feed(new FlickDetector(), 0, 40, 100, 'roll')).toEqual(['twist-cw']);
    expect(feed(new FlickDetector(), 0, -40, 100, 'roll')).toEqual(['twist-ccw']);
  });
  it('ignores slow movement and drift', () => {
    expect(feed(new FlickDetector(), 0, -35, 1500, 'yaw')).toEqual([]);
  });
  it('fires once per flick (refractory period)', () => {
    const d = new FlickDetector();
    const a = feed(d, 0, -35, 100, 'yaw', 0);
    const b = feed(d, -35, -70, 100, 'yaw', 120);
    expect([...a, ...b]).toEqual(['right']);
  });
});

describe('OneEuroFilter', () => {
  it('passes a constant through and smooths jitter', () => {
    const f = new OneEuroFilter();
    let maxDev = 0;
    for (let i = 0; i < 200; i++) {
      const noisy = 0.5 + (i % 2 ? 0.05 : -0.05);
      const y = f.filter(noisy, i * 20);
      if (i > 50) maxDev = Math.max(maxDev, Math.abs(y - 0.5));
    }
    expect(maxDev).toBeLessThan(0.02);
  });
});

describe('quaternion composition sanity', () => {
  it('multiply composes rotations about one axis', () => {
    const a = fromAxisAngle([0, 0, 1], 0.3);
    const b = fromAxisAngle([0, 0, 1], 0.4);
    expect(angleBetween(multiply(a, b), fromAxisAngle([0, 0, 1], 0.7))).toBeLessThan(1e-9);
  });
});

describe('roll direction', () => {
  it('+roll moves the top of the wrist to the right (seen by the wearer)', () => {
    // Band top is local +Z. Positive roll should tip it towards world +X (the wearer's right),
    // with the forearm along +Y pointing away from the wearer.
    const q = poseToQuat({ yaw: 0, pitch: 0, roll: 20 });
    const top = rotate(q, [0, 0, 1]);
    expect(top[0]).toBeGreaterThan(0);
    expect(gravityRoll(q).angle).toBeGreaterThan(0);
  });
});

describe('simulator', () => {
  it('uninstall() stops running sensors and restores the global', async () => {
    const target: any = new EventTarget();
    const sim = installWristSimulator({ target, mouse: false, markerDelayMs: 0 });
    const s = new target.RelativeOrientationSensor({ sensorId: 'emg-wrist' });
    s.start();
    expect(sim.activeSensors).toBe(1);
    sim.uninstall();
    expect(sim.activeSensors).toBe(0);
    expect(target.RelativeOrientationSensor).toBeUndefined();
  });
});
