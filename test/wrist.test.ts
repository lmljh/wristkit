import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWrist, hasWristSensor, type WristStatus } from '../src/wrist.js';
import { DEG, type Quat } from '../src/quat.js';
import { poseToQuat, type Pose } from '../src/simulator.js';

/** A hand-driven fake of the glasses runtime's wrapped sensor. */
function makeRuntime(opts: { order?: 'wxyz' | 'xyzw'; advertise?: boolean } = {}) {
  const instances: FakeSensor[] = [];
  let startBehaviour: 'ok' | 'notReadable' | 'notAllowed' = 'ok';
  class FakeSensor extends EventTarget {
    static __imuQuatWrapped?: boolean;
    static __imuQuatOrder?: string;
    quaternion: number[] | null = null;
    timestamp: number | null = null;
    started = false;
    constructor(public options: any) {
      super();
      instances.push(this);
    }
    start() {
      if (startBehaviour !== 'ok') {
        const ev: any = new Event('error');
        ev.error = { name: startBehaviour === 'notReadable' ? 'NotReadableError' : 'NotAllowedError' };
        this.dispatchEvent(ev);
        return;
      }
      this.started = true;
    }
    stop() {
      this.started = false;
    }
    emit(q: Quat, t: number) {
      const order = opts.order ?? 'wxyz';
      this.quaternion = order === 'xyzw' ? [...q] : [q[3], q[0], q[1], q[2]];
      this.timestamp = t;
      this.dispatchEvent(new Event('reading'));
    }
  }
  const win: any = { RelativeOrientationSensor: FakeSensor, console };
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as 'visible' | 'hidden' });
  return {
    win,
    doc,
    instances,
    current: () => instances[instances.length - 1],
    inject() {
      FakeSensor.__imuQuatWrapped = true;
      if (opts.advertise) FakeSensor.__imuQuatOrder = opts.order ?? 'wxyz';
    },
    setStart(b: typeof startBehaviour) {
      startBehaviour = b;
    },
  };
}

let clock = 0;
const env = (rt: ReturnType<typeof makeRuntime>) => ({ window: rt.win, document: rt.doc, now: () => clock });

/** Advance fake time and emit poses at 50 Hz from the current sensor. */
function stream(rt: ReturnType<typeof makeRuntime>, ms: number, pose: Pose | ((t: number) => Pose)) {
  for (let t = 0; t < ms; t += 20) {
    clock += 20;
    const p = typeof pose === 'function' ? pose(t) : pose;
    rt.current().emit(poseToQuat(p), clock);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  clock = 0;
});
afterEach(() => vi.useRealTimers());

async function startWhenInjected(rt: ReturnType<typeof makeRuntime>, wrist: ReturnType<typeof createWrist>) {
  const p = wrist.start();
  clock += 300;
  await vi.advanceTimersByTimeAsync(300);
  rt.inject();
  clock += 100;
  await vi.advanceTimersByTimeAsync(100);
  return p;
}

describe('detection', () => {
  it('does not trust a bare RelativeOrientationSensor (no marker)', async () => {
    const rt = makeRuntime();
    expect(hasWristSensor(rt.win)).toBe(false);
    const wrist = createWrist({ env: env(rt), detectTimeoutMs: 1000 });
    const p = wrist.start();
    for (let i = 0; i < 12; i++) {
      clock += 100;
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(await p).toBe('unavailable');
    expect(rt.instances).toHaveLength(0);
  });

  it('waits for the late marker, then settles and becomes ready', async () => {
    const rt = makeRuntime();
    const statuses: WristStatus[] = [];
    const wrist = createWrist({ env: env(rt) });
    wrist.on('status', (s) => statuses.push(s));
    expect(await startWhenInjected(rt, wrist)).toBe('settling');
    expect(rt.current().options).toEqual({ sensorId: 'emg-wrist' });
    stream(rt, 300, { yaw: 0, pitch: 0, roll: 0 });
    expect(wrist.status).toBe('settling');
    stream(rt, 400, { yaw: 0, pitch: 0, roll: 0 });
    expect(wrist.status).toBe('ready');
    expect(statuses).toEqual(['detecting', 'settling', 'ready']);
  });
});

describe('readings', () => {
  it('decodes w-first readings into the right roll and pointer', async () => {
    const rt = makeRuntime({ order: 'wxyz' });
    const wrist = createWrist({ env: env(rt), smoothing: false });
    await startWhenInjected(rt, wrist);
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    stream(rt, 40, { yaw: -11, pitch: 4, roll: 30 });
    const f = wrist.latest!;
    expect(f.roll / DEG).toBeCloseTo(30, 6);
    expect(f.rawPointer.x).toBeCloseTo(11 / 22, 6);
    expect(f.rawPointer.y).toBeCloseTo(-4 / 16, 6);
    expect(f.tilt / DEG).toBeCloseTo(4, 6);
    expect(f.dt).toBeCloseTo(0.02, 6);
  });

  it('honours an advertised x-first order', async () => {
    const rt = makeRuntime({ order: 'xyzw', advertise: true });
    const wrist = createWrist({ env: env(rt), smoothing: false });
    await startWhenInjected(rt, wrist);
    expect(wrist.order).toBe('xyzw');
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    stream(rt, 40, { yaw: 0, pitch: 0, roll: -25 });
    expect(wrist.latest!.roll / DEG).toBeCloseTo(-25, 6);
  });

  it('measures everything from the pose held when it became ready', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt), smoothing: false });
    await startWhenInjected(rt, wrist);
    stream(rt, 800, { yaw: 40, pitch: -10, roll: 20 });
    stream(rt, 40, { yaw: 40, pitch: -10, roll: 20 });
    expect(wrist.latest!.roll).toBeCloseTo(0, 9);
    expect(wrist.latest!.rawPointer.x).toBeCloseTo(0, 9);
  });

  it('re-settles and re-centres after a frame jump (wrist resolved late)', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt), smoothing: false });
    await startWhenInjected(rt, wrist);
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    expect(wrist.status).toBe('ready');
    stream(rt, 40, { yaw: 180, pitch: 0, roll: 0 });
    expect(wrist.status).toBe('settling');
    stream(rt, 500, { yaw: 180, pitch: 0, roll: 0 });
    expect(wrist.status).toBe('ready');
    stream(rt, 40, { yaw: 180, pitch: 0, roll: 0 });
    expect(wrist.latest!.rawPointer.x).toBeCloseTo(0, 9);
  });

  it('recenter() moves the zero to the current pose', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt), smoothing: false });
    await startWhenInjected(rt, wrist);
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    stream(rt, 200, { yaw: -15, pitch: 0, roll: 10 });
    expect(wrist.latest!.rawPointer.x).toBeGreaterThan(0.5);
    wrist.recenter();
    stream(rt, 40, { yaw: -15, pitch: 0, roll: 10 });
    expect(wrist.latest!.rawPointer.x).toBeCloseTo(0, 9);
    expect(wrist.latest!.roll).toBeCloseTo(0, 9);
  });

  it('emits flicks', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt) });
    const flicks: string[] = [];
    wrist.on('flick', (d) => flicks.push(d));
    await startWhenInjected(rt, wrist);
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    stream(rt, 120, (t) => ({ yaw: (-35 * t) / 100, pitch: 0, roll: 0 }));
    expect(flicks).toEqual(['right']);
  });

  it('keeps streaming when a listener throws', async () => {
    const rt = makeRuntime();
    rt.win.console = { error: vi.fn() };
    const wrist = createWrist({ env: env(rt) });
    let n = 0;
    wrist.on('frame', () => {
      throw new Error('boom');
    });
    wrist.on('frame', () => n++);
    await startWhenInjected(rt, wrist);
    stream(rt, 1000, { yaw: 0, pitch: 0, roll: 0 });
    expect(n).toBeGreaterThan(10);
    expect(rt.win.console.error).toHaveBeenCalled();
  });
});

describe('errors and lifecycle', () => {
  it('retries NotReadableError with backoff, then recovers', async () => {
    const rt = makeRuntime();
    rt.setStart('notReadable');
    const wrist = createWrist({ env: env(rt), retry: { baseDelayMs: 100, maxAttempts: 4 } });
    await startWhenInjected(rt, wrist);
    expect(wrist.status).toBe('retrying');
    const before = rt.instances.length;
    await vi.advanceTimersByTimeAsync(100); // 1st retry fails again
    await vi.advanceTimersByTimeAsync(200); // 2nd retry fails again
    expect(rt.instances.length).toBe(before + 2);
    rt.setStart('ok');
    await vi.advanceTimersByTimeAsync(400);
    expect(wrist.status).toBe('settling');
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    expect(wrist.status).toBe('ready');
  });

  it('gives up after maxAttempts', async () => {
    const rt = makeRuntime();
    rt.setStart('notReadable');
    const wrist = createWrist({ env: env(rt), retry: { baseDelayMs: 10, maxAttempts: 2 } });
    await startWhenInjected(rt, wrist);
    await vi.advanceTimersByTimeAsync(1000);
    expect(wrist.status).toBe('unavailable');
  });

  it('treats NotAllowedError as final', async () => {
    const rt = makeRuntime();
    rt.setStart('notAllowed');
    const wrist = createWrist({ env: env(rt) });
    await startWhenInjected(rt, wrist);
    await vi.advanceTimersByTimeAsync(5000);
    expect(wrist.status).toBe('denied');
    expect(rt.instances).toHaveLength(1);
  });

  it('stops the sensor while hidden and restarts when visible', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt) });
    await startWhenInjected(rt, wrist);
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    const first = rt.current();
    rt.doc.visibilityState = 'hidden';
    rt.doc.dispatchEvent(new Event('visibilitychange'));
    expect(wrist.status).toBe('paused');
    expect(first.started).toBe(false);
    rt.doc.visibilityState = 'visible';
    rt.doc.dispatchEvent(new Event('visibilitychange'));
    expect(rt.current()).not.toBe(first);
    expect(rt.current().started).toBe(true);
    expect(wrist.status).toBe('settling');
  });

  it('stop() releases the sensor and ignores later readings', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt) });
    await startWhenInjected(rt, wrist);
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    const s = rt.current();
    wrist.stop();
    expect(s.started).toBe(false);
    expect(wrist.status).toBe('stopped');
    expect(wrist.latest).toBeNull();
    s.emit(poseToQuat({ yaw: 0, pitch: 0, roll: 0 }), 99999);
    expect(wrist.latest).toBeNull();
  });

  it('stop() then start() during detection opens exactly one sensor', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt) });
    const first = wrist.start();
    clock += 100;
    await vi.advanceTimersByTimeAsync(100);
    wrist.stop();
    const second = wrist.start();
    rt.inject();
    clock += 200;
    await vi.advanceTimersByTimeAsync(200);
    await Promise.all([first, second]);
    expect(rt.instances).toHaveLength(1);
    expect(wrist.status).toBe('settling');
  });

  it('stop() from a status listener cancels the pending retry', async () => {
    const rt = makeRuntime();
    rt.setStart('notReadable');
    const wrist = createWrist({ env: env(rt), retry: { baseDelayMs: 100 } });
    wrist.on('status', (s) => s === 'retrying' && wrist.stop());
    await startWhenInjected(rt, wrist);
    expect(vi.getTimerCount()).toBe(0); // no stray retry timer left armed
    const n = rt.instances.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(rt.instances).toHaveLength(n);
    expect(wrist.status).toBe('stopped');
  });

  it('stop() from the settling listener never starts the sensor', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt) });
    wrist.on('status', (s) => s === 'settling' && wrist.stop());
    await startWhenInjected(rt, wrist);
    expect(rt.instances).toHaveLength(1);
    expect(rt.instances[0].started).toBe(false);
    expect(wrist.status).toBe('stopped');
  });

  it('a big change after a long gap is movement, not a frame jump', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt), smoothing: false });
    await startWhenInjected(rt, wrist);
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    clock += 400; // the page hiccupped for 400 ms while the arm turned 60 degrees
    rt.current().emit(poseToQuat({ yaw: 0, pitch: 0, roll: 60 }), clock);
    expect(wrist.status).toBe('ready');
    expect(wrist.latest!.roll / DEG).toBeCloseTo(60, 6);
  });

  it('stop() from the settling listener during a re-settle stays stopped', async () => {
    const rt = makeRuntime();
    const wrist = createWrist({ env: env(rt) });
    await startWhenInjected(rt, wrist);
    stream(rt, 800, { yaw: 0, pitch: 0, roll: 0 });
    expect(wrist.status).toBe('ready');
    let stops = 0;
    wrist.on('status', (s) => s === 'settling' && stops++ === 0 && wrist.stop()); // one-shot
    stream(rt, 20, { yaw: 180, pitch: 0, roll: 0 }); // frame jump -> settling -> stop()
    expect(wrist.status).toBe('stopped');
    expect(rt.current().started).toBe(false);
  });

  it('can be restarted from the final retry listener', async () => {
    const rt = makeRuntime();
    rt.setStart('notReadable');
    const wrist = createWrist({ env: env(rt), retry: { baseDelayMs: 10, maxAttempts: 1 } });
    let restarted = false;
    wrist.on('status', (s) => {
      if (s === 'unavailable' && !restarted) {
        restarted = true;
        rt.setStart('ok');
        wrist.stop();
        void wrist.start();
      }
    });
    await startWhenInjected(rt, wrist);
    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(200);
    expect(restarted).toBe(true);
    expect(wrist.status).toBe('settling');
    expect(rt.current().started).toBe(true);
  });
});
