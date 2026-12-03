/**
 * createWrist(): a lifecycle wrapper around the Meta Neural Band wrist
 * orientation sensor on Meta Ray-Ban Display Web Apps.
 *
 * It handles the platform details documented by Meta so apps don't have to:
 *  - the `__imuQuatWrapped` marker is injected after load, so detection polls;
 *  - a bare `RelativeOrientationSensor` on other hosts is the browser's own
 *    sensor and must not be used;
 *  - readings arrive w-first on current builds (`__imuQuatOrder`);
 *  - the frame mirrors once the runtime learns which wrist the band is on,
 *    so early readings can jump: wait for the stream to settle, then capture
 *    the reference pose;
 *  - `NotReadableError` (band not worn) is retried with backoff,
 *    `NotAllowedError` is final;
 *  - the sensor is stopped while the page is hidden, to save battery.
 */
import { FlickDetector, type FlickDirection, type FlickOptions } from './flick.js';
import { OneEuroFilter, type OneEuroOptions } from './filters.js';
import {
  captureReference,
  forearmHeading,
  forearmPitch,
  gravityRoll,
  pointerFrom,
  type PointerRange,
  type Reference,
} from './inputs.js';
import { DEG, angleBetween, toW3C, wrapAngle, type Quat, type QuatOrder } from './quat.js';

export type WristStatus =
  | 'idle'
  | 'detecting'
  | 'unavailable'
  | 'denied'
  | 'settling'
  | 'ready'
  | 'retrying'
  | 'paused'
  | 'stopped';

export interface WristFrame {
  /** Milliseconds. Delivery time, so it carries some scheduling jitter. */
  timestamp: number;
  /** Seconds since the previous frame (0 for the first). */
  dt: number;
  /** Orientation in W3C [x, y, z, w] order. */
  quaternion: Quat;
  /** Gravity-anchored roll relative to the reference pose, radians [-PI, PI). */
  roll: number;
  /** Gravity-anchored roll, radians, 0 = across-forearm axis level. */
  rollAbsolute: number;
  /** 0..1. Low when the forearm points near vertical; don't trust roll then. */
  rollConfidence: number;
  /** Forearm elevation relative to the reference pose, radians (+ = raised). */
  tilt: number;
  /** Smoothed laser pointer, x/y in [-1, 1], +x right, +y down. */
  pointer: { x: number; y: number };
  /** Unsmoothed laser pointer. */
  rawPointer: { x: number; y: number };
}

export interface WristOptions {
  pointerRange?: Partial<PointerRange>;
  /** One Euro filter settings for the pointer, or false to disable smoothing. */
  smoothing?: OneEuroOptions | false;
  /** Flick detection settings, or false to disable. */
  flick?: FlickOptions | false;
  /** How long to wait for the glasses runtime to inject the sensor marker. */
  detectTimeoutMs?: number;
  settle?: {
    /** Minimum time from the first reading before the stream can be ready. */
    minMs?: number;
    /** Required time without a frame jump before the stream is ready. */
    quietMs?: number;
    /** A change bigger than this between two readings can be a frame jump… */
    jumpDeg?: number;
    /** …if it also implies a speed no wrist can reach. Default 1500 deg/s. */
    jumpSpeedDegPerSec?: number;
  };
  retry?: { maxAttempts?: number; baseDelayMs?: number };
  /** Stop the sensor while the document is hidden. Default true. */
  pauseWhenHidden?: boolean;
  /** Sampling hint passed to the sensor. Not honoured by current builds. */
  frequency?: number;
  /** Override globals (tests, simulators). */
  env?: Partial<WristEnv>;
}

export interface WristEnv {
  window: any;
  document: any;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
}

type Listener<T> = (value: T) => void;
interface Events {
  frame: WristFrame;
  status: WristStatus;
  flick: FlickDirection;
}

export interface Wrist {
  readonly status: WristStatus;
  /** The most recent frame since the stream became ready, or null. */
  readonly latest: WristFrame | null;
  /** The quaternion order in use ('wxyz' on current builds). */
  readonly order: QuatOrder;
  /** Detect and start the sensor. Resolves with the status after detection. */
  start(): Promise<WristStatus>;
  stop(): void;
  /** Make the current pose the new centre for pointer, tilt and roll. */
  recenter(): void;
  on<K extends keyof Events>(event: K, fn: Listener<Events[K]>): () => void;
}

/** True when the glasses runtime has wrapped RelativeOrientationSensor for the band. */
export function hasWristSensor(win: any = globalThis): boolean {
  const Ctor = win?.RelativeOrientationSensor;
  return typeof Ctor === 'function' && Ctor.__imuQuatWrapped === true;
}

/** Quaternion order advertised by the runtime; builds without it send w-first. */
export function wristQuaternionOrder(win: any = globalThis): QuatOrder {
  return win?.RelativeOrientationSensor?.__imuQuatOrder === 'xyzw' ? 'xyzw' : 'wxyz';
}

/** Poll for the sensor marker, which lands a few hundred ms after load. */
export function waitForWristSensor(
  timeoutMs = 4000,
  env: Partial<WristEnv> = {},
): Promise<boolean> {
  const e = resolveEnv(env);
  return new Promise((resolve) => {
    const started = e.now();
    const tick = () => {
      if (hasWristSensor(e.window)) return resolve(true);
      if (e.now() - started >= timeoutMs) return resolve(false);
      e.setTimeout(tick, 100);
    };
    tick();
  });
}

function resolveEnv(env: Partial<WristEnv>): WristEnv {
  const g: any = globalThis;
  return {
    window: env.window ?? g,
    document: env.document ?? g.document,
    now: env.now ?? (() => (g.performance?.now ? g.performance.now() : Date.now())),
    setTimeout: env.setTimeout ?? ((fn, ms) => g.setTimeout(fn, ms)),
    clearTimeout: env.clearTimeout ?? ((id) => g.clearTimeout(id)),
  };
}

export function createWrist(options: WristOptions = {}): Wrist {
  const env = resolveEnv(options.env ?? {});
  const range: PointerRange = {
    horizontalDeg: options.pointerRange?.horizontalDeg ?? 22,
    verticalDeg: options.pointerRange?.verticalDeg ?? 16,
  };
  const settleMin = options.settle?.minMs ?? 500;
  const settleQuiet = options.settle?.quietMs ?? 400;
  const jump = (options.settle?.jumpDeg ?? 45) * DEG;
  const jumpSpeed = (options.settle?.jumpSpeedDegPerSec ?? 1500) * DEG;
  const maxAttempts = options.retry?.maxAttempts ?? 6;
  const baseDelay = options.retry?.baseDelayMs ?? 500;
  const pauseWhenHidden = options.pauseWhenHidden ?? true;

  const smoothing = options.smoothing === false ? null : options.smoothing ?? {};
  const fx = smoothing ? new OneEuroFilter(smoothing) : null;
  const fy = smoothing ? new OneEuroFilter(smoothing) : null;
  const flick = options.flick === false ? null : new FlickDetector(options.flick ?? {});

  const listeners: { [K in keyof Events]: Set<Listener<Events[K]>> } = {
    frame: new Set(),
    status: new Set(),
    flick: new Set(),
  };

  let status: WristStatus = 'idle';
  let order: QuatOrder = 'wxyz';
  let sensor: any = null;
  let reference: Reference | null = null;
  let latest: WristFrame | null = null;
  let prevQ: Quat | null = null;
  let streamStart: number | null = null;
  let lastJump = -Infinity;
  let lastFrameT: number | null = null;
  let prevT: number | null = null;
  let attempts = 0;
  let retryTimer: unknown = null;
  let wanted = false;
  let visibilityHooked = false;
  /** Bumped by start() and stop(), so a stale async detection can't open a sensor. */
  let generation = 0;

  function emit<K extends keyof Events>(event: K, value: Events[K]): void {
    for (const fn of listeners[event]) {
      try {
        (fn as Listener<Events[K]>)(value);
      } catch (err) {
        // A broken listener must not stop the sensor stream.
        env.window?.console?.error?.(err);
      }
    }
  }

  function setStatus(s: WristStatus): void {
    if (s === status) return;
    status = s;
    emit('status', s);
  }

  function resetStream(): void {
    prevQ = null;
    prevT = null;
    streamStart = null;
    lastJump = -Infinity;
    lastFrameT = null;
    reference = null;
    fx?.reset();
    fy?.reset();
    flick?.reset();
  }

  function onReading(): void {
    const s = sensor;
    if (!s) return;
    // Listeners run synchronously inside setStatus/emit and may call stop() or
    // start(); after each one, bail out if this sensor is no longer current.
    const live = () => sensor === s && wanted;
    const q = toW3C(s.quaternion, order);
    if (!q) return;
    const ts = Number.isFinite(s.timestamp) ? s.timestamp : env.now();
    attempts = 0;

    if (streamStart === null) streamStart = ts;
    const step = prevQ ? angleBetween(prevQ, q) : 0;
    const gap = prevT === null ? 0 : (ts - prevT) / 1000;
    // A real wrist can't turn 45 degrees in one 20 ms reading; a mirrored frame does.
    // After a long gap (a hiccup or a hidden page), a big change is just movement.
    if (prevQ && step > jump && (gap <= 0 || step / gap > jumpSpeed)) {
      // The frame mirrored (wrist resolved) or the stream glitched: re-settle.
      lastJump = ts;
      if (status === 'ready') {
        reference = null;
        setStatus('settling');
        if (!live()) return;
      }
    }
    prevQ = q;
    prevT = ts;

    if (status !== 'ready') {
      if (ts - (streamStart ?? ts) >= settleMin && ts - lastJump >= settleQuiet) {
        reference = captureReference(q);
        fx?.reset();
        fy?.reset();
        flick?.reset();
        lastFrameT = null;
        setStatus('ready');
        if (!live()) return;
      } else {
        setStatus('settling');
        return;
      }
    }
    if (!reference) return;

    const heading = forearmHeading(q);
    const pitch = forearmPitch(q);
    const roll = gravityRoll(q);
    const raw = pointerFrom(q, reference, range);
    const pointer = fx && fy ? { x: fx.filter(raw.x, ts), y: fy.filter(raw.y, ts) } : raw;
    const frame: WristFrame = {
      timestamp: ts,
      dt: lastFrameT === null ? 0 : Math.max(0, (ts - lastFrameT) / 1000),
      quaternion: q,
      roll: roll.confidence > 0 ? wrapAngle(roll.angle - reference.roll) : 0,
      rollAbsolute: roll.angle,
      rollConfidence: roll.confidence,
      tilt: pitch - reference.pitch,
      pointer,
      rawPointer: raw,
    };
    lastFrameT = ts;
    latest = frame;
    emit('frame', frame);
    if (!live()) return;

    if (flick) {
      const dir = flick.push(ts, heading, pitch, roll.angle, roll.confidence > 0.35);
      if (dir) emit('flick', dir);
    }
  }

  function onError(event: any): void {
    const name: string = event?.error?.name ?? 'Error';
    teardownSensor();
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      wanted = false;
      setStatus('denied');
      return;
    }
    scheduleRetry();
  }

  function scheduleRetry(): void {
    if (!wanted) return;
    if (attempts >= maxAttempts) {
      // Clear `wanted` before announcing: a listener may restart us.
      wanted = false;
      setStatus('unavailable');
      return;
    }
    const delay = baseDelay * 2 ** attempts;
    attempts += 1;
    // Arm the timer before announcing, so a listener that calls stop() clears it.
    retryTimer = env.setTimeout(() => {
      retryTimer = null;
      if (wanted) openSensor();
    }, delay);
    setStatus('retrying');
  }

  function teardownSensor(): void {
    if (!sensor) return;
    const s = sensor;
    sensor = null;
    s.removeEventListener?.('reading', onReading);
    s.removeEventListener?.('error', onError);
    try {
      s.stop?.();
    } catch {
      /* already stopped */
    }
  }

  function openSensor(): void {
    teardownSensor();
    resetStream();
    const Ctor = env.window.RelativeOrientationSensor;
    try {
      const opts: Record<string, unknown> = { sensorId: 'emg-wrist' };
      if (options.frequency) opts.frequency = options.frequency;
      const s = new Ctor(opts);
      sensor = s;
      s.addEventListener('reading', onReading);
      s.addEventListener('error', onError);
      setStatus('settling');
      // A status listener may have called stop(); don't start a released sensor.
      if (sensor !== s || !wanted) return;
      s.start();
    } catch (err: any) {
      teardownSensor();
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
        wanted = false;
        setStatus('denied');
      } else {
        scheduleRetry();
      }
    }
  }

  function onVisibility(): void {
    if (!wanted) return;
    if (env.document?.visibilityState === 'hidden') {
      teardownSensor();
      if (retryTimer !== null) {
        env.clearTimeout(retryTimer);
        retryTimer = null;
      }
      setStatus('paused');
    } else if (status === 'paused') {
      attempts = 0;
      openSensor();
    }
  }

  const api: Wrist = {
    get status() {
      return status;
    },
    get latest() {
      return latest;
    },
    get order() {
      return order;
    },
    async start() {
      if (wanted) return status;
      wanted = true;
      attempts = 0;
      const gen = ++generation;
      setStatus('detecting');
      const found = await waitForWristSensor(options.detectTimeoutMs ?? 4000, env);
      if (!wanted || gen !== generation) return status;
      if (!found) {
        wanted = false;
        setStatus('unavailable');
        return status;
      }
      order = wristQuaternionOrder(env.window);
      if (pauseWhenHidden && env.document && !visibilityHooked) {
        env.document.addEventListener('visibilitychange', onVisibility);
        visibilityHooked = true;
      }
      if (pauseWhenHidden && env.document?.visibilityState === 'hidden') {
        setStatus('paused');
      } else {
        openSensor();
      }
      return status;
    },
    stop() {
      wanted = false;
      generation += 1;
      if (retryTimer !== null) {
        env.clearTimeout(retryTimer);
        retryTimer = null;
      }
      teardownSensor();
      resetStream();
      latest = null;
      if (visibilityHooked) {
        env.document?.removeEventListener('visibilitychange', onVisibility);
        visibilityHooked = false;
      }
      setStatus('stopped');
    },
    recenter() {
      if (!prevQ || status !== 'ready') return;
      reference = captureReference(prevQ);
      fx?.reset();
      fy?.reset();
      flick?.reset();
    },
    on(event, fn) {
      listeners[event].add(fn as any);
      return () => listeners[event].delete(fn as any);
    },
  };
  return api;
}
