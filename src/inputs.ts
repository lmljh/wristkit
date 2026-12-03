/**
 * Pure functions that derive one interaction quantity from a wrist
 * quaternion (W3C [x, y, z, w]). No Euler decomposition: each quantity is
 * computed directly, as Meta's Web Apps docs recommend.
 */
import {
  ACROSS_AXIS,
  FOREARM_AXIS,
  WORLD_UP,
  clamp,
  cross3,
  dot3,
  rotate,
  wrapAngle,
  type Quat,
  type Vec3,
} from './quat.js';

/** Unit vector along the forearm, in the world frame. */
export function forearmDirection(q: Quat): Vec3 {
  return rotate(q, FOREARM_AXIS);
}

/**
 * Elevation of the forearm above the horizon, in radians (-PI/2..PI/2).
 * Gravity-referenced, so it does not drift.
 */
export function forearmPitch(q: Quat): number {
  return Math.asin(clamp(forearmDirection(q)[2], -1, 1));
}

/**
 * Heading of the forearm around world up, in radians. The band has no
 * magnetometer, so this drifts slowly: only use it as an offset from a
 * reference captured at the start of an interaction.
 */
export function forearmHeading(q: Quat): number {
  const f = forearmDirection(q);
  return Math.atan2(f[1], f[0]);
}

/**
 * Signed twist about the forearm axis (radians), by projection. This is the
 * simple form from Meta's docs: fine for a short gesture with the arm held
 * still, but it leaks when the whole arm moves. Prefer {@link gravityRoll}
 * for anything steered for more than a moment.
 */
export function twistAngle(q: Quat): number {
  const d = q[0] * FOREARM_AXIS[0] + q[1] * FOREARM_AXIS[1] + q[2] * FOREARM_AXIS[2];
  // Wrap, so q and -q (the same orientation) give the same angle.
  return wrapAngle(2 * Math.atan2(d, q[3]));
}

export interface RollReading {
  /** Roll about the forearm in radians, [-PI, PI). 0 = across-axis level. */
  angle: number;
  /**
   * 0..1. How well gravity resolves the roll. Falls to 0 as the forearm
   * approaches vertical, where roll about gravity is undefined.
   */
  confidence: number;
}

/**
 * Gravity-anchored roll: the angle between the across-forearm axis and the
 * horizontal, measured in the plane perpendicular to the forearm. Unlike
 * {@link twistAngle} it does not leak when the arm points somewhere new and
 * does not accumulate drift over a long session, because the reference is
 * gravity itself. Returns confidence 0 (and angle 0) when the forearm is
 * vertical.
 */
export function gravityRoll(q: Quat): RollReading {
  const f = rotate(q, FOREARM_AXIS);
  const a = rotate(q, ACROSS_AXIS);
  const upDotF = dot3(WORLD_UP, f);
  const u: Vec3 = [WORLD_UP[0] - upDotF * f[0], WORLD_UP[1] - upDotF * f[1], WORLD_UP[2] - upDotF * f[2]];
  const confidence = Math.hypot(u[0], u[1], u[2]);
  if (confidence < 1e-6) return { angle: 0, confidence: 0 };
  const uHat: Vec3 = [u[0] / confidence, u[1] / confidence, u[2] / confidence];
  const hHat = cross3(f, uHat);
  // Sign matches twistAngle: positive for a right-handed rotation about +Y.
  const angle = Math.atan2(-dot3(a, uHat), dot3(a, hHat));
  return { angle: wrapAngle(angle), confidence: clamp(confidence, 0, 1) };
}

export interface PointerRange {
  /** Degrees of forearm swing from centre to the left/right edge. */
  horizontalDeg: number;
  /** Degrees of forearm raise/lower from centre to the top/bottom edge. */
  verticalDeg: number;
}

export interface Reference {
  heading: number;
  pitch: number;
  roll: number;
}

export function captureReference(q: Quat): Reference {
  return { heading: forearmHeading(q), pitch: forearmPitch(q), roll: gravityRoll(q).angle };
}

/**
 * Laser-pointer position in normalised screen space: x and y in [-1, 1],
 * (0, 0) at the reference pose, +x right, +y down (CSS convention).
 */
export function pointerFrom(q: Quat, ref: Reference, range: PointerRange): { x: number; y: number } {
  const yaw = wrapAngle(forearmHeading(q) - ref.heading);
  const pitch = forearmPitch(q) - ref.pitch;
  // Heading grows counter-clockwise seen from above, so swinging right lowers it.
  const x = clamp(-yaw / (range.horizontalDeg * (Math.PI / 180)), -1, 1);
  const y = clamp(-pitch / (range.verticalDeg * (Math.PI / 180)), -1, 1);
  return { x, y };
}
