/**
 * Quaternion and vector helpers. Every quaternion in this library is in
 * W3C order: [x, y, z, w]. Convert raw device readings with {@link toW3C}
 * once, at the boundary.
 */

export type Quat = readonly [number, number, number, number];
export type Vec3 = readonly [number, number, number];

/** The axis that runs along the forearm, in the band's own frame (Meta docs). */
export const FOREARM_AXIS: Vec3 = [0, 1, 0];
/** An axis lying across the forearm, in the band's own frame. */
export const ACROSS_AXIS: Vec3 = [1, 0, 0];
/** World up. Readings are gravity-referenced with +Z up (Meta docs). */
export const WORLD_UP: Vec3 = [0, 0, 1];

export type QuatOrder = 'wxyz' | 'xyzw';

/**
 * Reorder a raw reading into W3C [x, y, z, w] and normalise it.
 * Current glasses builds send w-first ('wxyz'); newer builds advertise the
 * order in `RelativeOrientationSensor.__imuQuatOrder`. Returns null for
 * missing, short, non-finite or zero-length input.
 */
export function toW3C(raw: ArrayLike<number> | null | undefined, order: QuatOrder): Quat | null {
  if (!raw || raw.length < 4) return null;
  const q: [number, number, number, number] =
    order === 'xyzw' ? [raw[0], raw[1], raw[2], raw[3]] : [raw[1], raw[2], raw[3], raw[0]];
  return normalize(q);
}

export function normalize(q: Quat): Quat | null {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!Number.isFinite(n) || n < 1e-9) return null;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

export function conjugate(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

/** Hamilton product a * b (apply b, then a). */
export function multiply(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

/** Rotate vector v by unit quaternion q. */
export function rotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

/** Quaternion for a rotation of `angle` radians about unit `axis`. */
export function fromAxisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

/** Smallest angle (radians, 0..PI) between the rotations a and b. q and -q are the same rotation. */
export function angleBetween(a: Quat, b: Quat): number {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, d));
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Wrap an angle to [-PI, PI). */
export function wrapAngle(a: number): number {
  const x = (a + Math.PI) % (2 * Math.PI);
  return (x < 0 ? x + 2 * Math.PI : x) - Math.PI;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export const DEG = Math.PI / 180;
