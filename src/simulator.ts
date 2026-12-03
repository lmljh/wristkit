/**
 * A desktop stand-in for the Meta Neural Band wrist sensor, so wrist input
 * can be developed and tested in any browser without the hardware.
 *
 * It installs a fake `RelativeOrientationSensor` that behaves like the
 * glasses runtime as documented: the marker arrives late, readings are
 * w-first unless you ask otherwise, the frame can start mirrored and then
 * settle, heading can drift, and the band can report "not worn" for the
 * first few starts.
 *
 * This is a model of documented behaviour, not a recording of the device.
 */
import { DEG, fromAxisAngle, multiply, type Quat, type QuatOrder } from './quat.js';

export interface Pose {
  /** Degrees, + = forearm swung left (counter-clockwise seen from above). */
  yaw: number;
  /** Degrees, + = forearm raised. */
  pitch: number;
  /** Degrees, + = right-handed twist about the forearm. */
  roll: number;
}

export interface SimulatorOptions {
  /** Delay before the `__imuQuatWrapped` marker appears, ms. Default 300. */
  markerDelayMs?: number;
  /** Advertise this order in `__imuQuatOrder`. Omit to emulate builds without it (w-first). */
  advertiseOrder?: QuatOrder;
  /** Reading rate, Hz. Default 50. */
  rateHz?: number;
  /** Emit a mirrored frame for this long after each start, ms. Default 0. */
  settleFlipMs?: number;
  /** Heading drift, degrees per second. Default 0. */
  driftDegPerSec?: number;
  /** Fail this many starts with NotReadableError before succeeding. Default 0. */
  failStarts?: number;
  /** Fail every start with NotAllowedError. */
  deny?: boolean;
  /** Drive the pose from the mouse and keyboard. Default true. */
  mouse?: boolean;
  /** Degrees of yaw/pitch across the full window when driven by the mouse. */
  mouseRangeDeg?: number;
  /** Target window (defaults to globalThis). */
  target?: any;
}

export interface WristSimulator {
  pose: Pose;
  setPose(p: Partial<Pose>): void;
  /** Number of sensors currently started. */
  readonly activeSensors: number;
  uninstall(): void;
}

/** Quaternion for a pose: yaw about world Z, then pitch about X, then roll about the forearm (Y). */
export function poseToQuat(p: Pose): Quat {
  const qYaw = fromAxisAngle([0, 0, 1], p.yaw * DEG);
  const qPitch = fromAxisAngle([1, 0, 0], p.pitch * DEG);
  const qRoll = fromAxisAngle([0, 1, 0], p.roll * DEG);
  return multiply(multiply(qYaw, qPitch), qRoll);
}

export function installWristSimulator(opts: SimulatorOptions = {}): WristSimulator {
  const win: any = opts.target ?? globalThis;
  const previous = Object.getOwnPropertyDescriptor(win, 'RelativeOrientationSensor');
  const rate = opts.rateHz ?? 50;
  const pose: Pose = { yaw: 0, pitch: 0, roll: 0 };
  let failsLeft = opts.failStarts ?? 0;
  let drift = 0;
  let active = 0;
  const cleanups: Array<() => void> = [];
  const live = new Set<{ stop(): void }>();

  class SimRelativeOrientationSensor extends EventTarget {
    quaternion: number[] | null = null;
    timestamp: number | null = null;
    activated = false;
    private timer: ReturnType<typeof setInterval> | null = null;
    private startedAt = 0;
    private readonly id: string | undefined;

    constructor(options: { sensorId?: string; frequency?: number } = {}) {
      super();
      this.id = options.sensorId;
    }

    start(): void {
      if (this.timer) return;
      if (this.id !== 'emg-wrist') {
        throw new DOMException('Simulator only provides sensorId "emg-wrist"', 'NotSupportedError');
      }
      if (opts.deny) {
        queueMicrotask(() => this.fail('NotAllowedError'));
        return;
      }
      if (failsLeft > 0) {
        failsLeft -= 1;
        queueMicrotask(() => this.fail('NotReadableError'));
        return;
      }
      this.startedAt = performance.now();
      active += 1;
      live.add(this);
      this.activated = true;
      this.timer = setInterval(() => this.emitReading(), 1000 / rate);
    }

    stop(): void {
      if (!this.timer) return;
      clearInterval(this.timer);
      this.timer = null;
      this.activated = false;
      active -= 1;
      live.delete(this);
    }

    private fail(name: string): void {
      const ev: any = new Event('error');
      ev.error = new DOMException(`Simulated ${name}`, name);
      this.dispatchEvent(ev);
      (this as any).onerror?.(ev);
    }

    private emitReading(): void {
      const now = performance.now();
      drift += ((opts.driftDegPerSec ?? 0) * 1000) / rate / 1000;
      let q = poseToQuat({ ...pose, yaw: pose.yaw + drift });
      if (now - this.startedAt < (opts.settleFlipMs ?? 0)) {
        // Before the runtime learns the wrist, the frame is mirrored. Modelled
        // as a half-turn, which is what the app sees: a sudden large jump.
        q = multiply(fromAxisAngle([0, 0, 1], Math.PI), q);
      }
      const ordered = opts.advertiseOrder === 'xyzw' ? [q[0], q[1], q[2], q[3]] : [q[3], q[0], q[1], q[2]];
      this.quaternion = ordered;
      this.timestamp = now;
      const ev = new Event('reading');
      this.dispatchEvent(ev);
      (this as any).onreading?.(ev);
    }
  }

  Object.defineProperty(win, 'RelativeOrientationSensor', {
    value: SimRelativeOrientationSensor,
    configurable: true,
    writable: true,
  });
  const markerTimer = setTimeout(() => {
    (SimRelativeOrientationSensor as any).__imuQuatWrapped = true;
    if (opts.advertiseOrder) (SimRelativeOrientationSensor as any).__imuQuatOrder = opts.advertiseOrder;
  }, opts.markerDelayMs ?? 300);
  cleanups.push(() => clearTimeout(markerTimer));

  if (opts.mouse !== false && win.addEventListener) {
    const span = opts.mouseRangeDeg ?? 50;
    const onMove = (e: MouseEvent) => {
      const w = win.innerWidth || 600;
      const h = win.innerHeight || 600;
      pose.yaw = -((e.clientX / w) * 2 - 1) * (span / 2);
      pose.pitch = -((e.clientY / h) * 2 - 1) * (span / 2);
    };
    const onWheel = (e: WheelEvent) => {
      pose.roll = Math.max(-90, Math.min(90, pose.roll + (e.deltaY > 0 ? 5 : -5)));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'q' || e.key === 'Q') pose.roll = Math.max(-90, pose.roll - 5);
      else if (e.key === 'e' || e.key === 'E') pose.roll = Math.min(90, pose.roll + 5);
      else if (e.key === '0') pose.roll = 0;
    };
    win.addEventListener('mousemove', onMove);
    win.addEventListener('wheel', onWheel, { passive: true });
    win.addEventListener('keydown', onKey);
    cleanups.push(() => {
      win.removeEventListener('mousemove', onMove);
      win.removeEventListener('wheel', onWheel);
      win.removeEventListener('keydown', onKey);
    });
  }

  return {
    pose,
    setPose(p) {
      Object.assign(pose, p);
    },
    get activeSensors() {
      return active;
    },
    uninstall() {
      [...live].forEach((s) => s.stop());
      cleanups.forEach((fn) => fn());
      if (previous) Object.defineProperty(win, 'RelativeOrientationSensor', previous);
      else delete win.RelativeOrientationSensor;
    },
  };
}
