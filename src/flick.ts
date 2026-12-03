import { DEG, wrapAngle } from './quat.js';

/** Twists are named as the wearer sees them, looking down their own forearm. */
export type FlickDirection = 'left' | 'right' | 'up' | 'down' | 'twist-cw' | 'twist-ccw';

export interface FlickOptions {
  /** Minimum angular speed, degrees per second, to count as a flick. */
  minSpeedDegPerSec?: number;
  /** Minimum total swing, degrees, within the window. */
  minSwingDeg?: number;
  /** Sliding window, ms. */
  windowMs?: number;
  /** Ignore further flicks for this long after one fires, ms. */
  refractoryMs?: number;
}

interface Sample {
  t: number;
  heading: number;
  pitch: number;
  roll: number;
}

/**
 * Detects quick wrist flicks from a stream of (heading, pitch, roll) samples.
 * Works on unwrapped deltas inside a short window, so slow drift never
 * triggers it.
 */
export class FlickDetector {
  private readonly minSpeed: number;
  private readonly minSwing: number;
  private readonly windowMs: number;
  private readonly refractoryMs: number;
  private samples: Sample[] = [];
  private lastFire = -Infinity;

  constructor(opts: FlickOptions = {}) {
    this.minSpeed = (opts.minSpeedDegPerSec ?? 220) * DEG;
    this.minSwing = (opts.minSwingDeg ?? 18) * DEG;
    this.windowMs = opts.windowMs ?? 160;
    this.refractoryMs = opts.refractoryMs ?? 350;
  }

  reset(): void {
    this.samples = [];
  }

  /** Feed one sample. Returns a direction when a flick completes, else null. */
  push(t: number, heading: number, pitch: number, roll: number, rollConfident: boolean): FlickDirection | null {
    this.samples.push({ t, heading, pitch, roll: rollConfident ? roll : NaN });
    while (this.samples.length > 2 && t - this.samples[0].t > this.windowMs) this.samples.shift();
    if (t - this.lastFire < this.refractoryMs || this.samples.length < 2) return null;

    const first = this.samples[0];

    // Heading grows counter-clockwise from above; a swing right lowers it.
    const dx = -wrapAngle(heading - first.heading);
    const dy = pitch - first.pitch;
    const dr = Number.isNaN(roll) || Number.isNaN(first.roll) || !rollConfident ? 0 : wrapAngle(roll - first.roll);

    const candidates: Array<[number, FlickDirection]> = [
      [Math.abs(dx), dx > 0 ? 'right' : 'left'],
      [Math.abs(dy), dy > 0 ? 'up' : 'down'],
      // +roll is right-handed about the forearm, which points away from the
      // wearer, so it looks clockwise from their point of view.
      [Math.abs(dr), dr > 0 ? 'twist-cw' : 'twist-ccw'],
    ];
    candidates.sort((a, b) => b[0] - a[0]);
    const [swing, dir] = candidates[0];
    if (swing < this.minSwing) return null;
    // Peak speed between consecutive samples on the dominant axis, so a rest
    // at the start of the window does not dilute a genuinely fast flick.
    const axisOf = (s: Sample): number =>
      dir === 'left' || dir === 'right' ? -s.heading : dir === 'up' || dir === 'down' ? s.pitch : s.roll;
    let peak = 0;
    for (let i = 1; i < this.samples.length; i++) {
      const a = this.samples[i - 1];
      const b = this.samples[i];
      const dt = (b.t - a.t) / 1000;
      if (dt <= 0) continue;
      const d = Math.abs(wrapAngle(axisOf(b) - axisOf(a)));
      if (Number.isFinite(d)) peak = Math.max(peak, d / dt);
    }
    if (peak < this.minSpeed) return null;
    // Require the dominant axis to clearly dominate, so diagonal waves are ignored.
    if (candidates[1][0] > swing * 0.6) return null;

    this.lastFire = t;
    this.samples = [];
    return dir;
  }
}
