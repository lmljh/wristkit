/**
 * One Euro filter (Casiez, Roussel & Vogel, CHI 2012): low lag when the
 * signal moves fast, heavy smoothing when it is nearly still. Good for a
 * pointer driven by a hand that is never perfectly steady.
 */
export interface OneEuroOptions {
  /** Cutoff (Hz) when still. Lower = smoother, laggier. */
  minCutoff?: number;
  /** How fast the cutoff rises with speed. Higher = less lag on fast moves. */
  beta?: number;
  /** Cutoff (Hz) for the derivative. */
  dCutoff?: number;
}

export class OneEuroFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private x: number | null = null;
  private dx = 0;
  private t: number | null = null;

  constructor(opts: OneEuroOptions = {}) {
    this.minCutoff = opts.minCutoff ?? 1.2;
    this.beta = opts.beta ?? 0.02;
    this.dCutoff = opts.dCutoff ?? 1.0;
  }

  reset(): void {
    this.x = null;
    this.dx = 0;
    this.t = null;
  }

  /** Filter value v sampled at time tMs (milliseconds). */
  filter(v: number, tMs: number): number {
    if (this.x === null || this.t === null) {
      this.x = v;
      this.t = tMs;
      return v;
    }
    const dt = Math.max((tMs - this.t) / 1000, 1e-3);
    this.t = tMs;
    const aD = alpha(this.dCutoff, dt);
    this.dx = aD * ((v - this.x) / dt) + (1 - aD) * this.dx;
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    const a = alpha(cutoff, dt);
    this.x = a * v + (1 - a) * this.x;
    return this.x;
  }
}

function alpha(cutoff: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}
