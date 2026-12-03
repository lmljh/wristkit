/**
 * Slipstream: steer through gates by rolling your wrist.
 * Pure, deterministic simulation (no DOM), so it can be unit tested.
 * Coordinates are in a 600 x 600 field, y grows downward.
 */

export const FIELD = 600;
export const SHIP_Y = 470;
export const SHIP_HALF_WIDTH = 16;
export const GATE_THICKNESS = 14;

export interface Gate {
  y: number;
  /** Centre of the gap. */
  gapX: number;
  gapWidth: number;
  passed: boolean;
}

export interface GameState {
  phase: 'ready' | 'playing' | 'over';
  shipX: number;
  speed: number;
  gates: Gate[];
  score: number;
  elapsed: number;
  seed: number;
  nextGateIn: number;
}

/** mulberry32: small, fast, deterministic PRNG. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function newGame(seed = 1): GameState {
  return { phase: 'ready', shipX: FIELD / 2, speed: 150, gates: [], score: 0, elapsed: 0, seed, nextGateIn: 0.4 };
}

export function startGame(s: GameState): GameState {
  return { ...newGame(s.seed), phase: 'playing' };
}

/** Gap narrows and speed rises with score, both capped so the game stays fair. */
export function difficulty(score: number): { speed: number; gapWidth: number; spacing: number } {
  return {
    speed: Math.min(150 + score * 7, 360),
    gapWidth: Math.max(190 - score * 4, 96),
    spacing: Math.max(1.55 - score * 0.02, 0.95),
  };
}

/**
 * Advance the game by dt seconds. `steer` is the target ship position in
 * [-1, 1] (wrist roll mapped by the caller); the ship eases towards it so
 * sensor noise never teleports it.
 */
const STEER_MARGIN = 40;

/** Ship x that a steer value in [-1, 1] aims at. */
export function steerTarget(steer: number): number {
  return STEER_MARGIN + ((Math.max(-1, Math.min(1, steer)) + 1) / 2) * (FIELD - 2 * STEER_MARGIN);
}

/** Inverse of {@link steerTarget}: the steer value that holds the ship where it is. */
export function steerFor(shipX: number): number {
  return Math.max(-1, Math.min(1, ((shipX - STEER_MARGIN) / (FIELD - 2 * STEER_MARGIN)) * 2 - 1));
}

export function step(s: GameState, dt: number, steer: number): GameState {
  if (s.phase !== 'playing') return s;
  const rand = rng(s.seed);
  const target = steerTarget(steer);
  const ease = 1 - Math.exp(-dt * 14);
  const shipX = s.shipX + (target - s.shipX) * ease;

  const d = difficulty(s.score);
  let gates = s.gates.map((g) => ({ ...g, y: g.y + d.speed * dt }));
  let nextGateIn = s.nextGateIn - dt;
  let seed = s.seed;
  if (nextGateIn <= 0) {
    const r = rand();
    seed = (s.seed * 1664525 + 1013904223) >>> 0;
    const half = d.gapWidth / 2;
    const gapX = STEER_MARGIN + half + r * (FIELD - 2 * STEER_MARGIN - d.gapWidth);
    gates.push({ y: -GATE_THICKNESS, gapX, gapWidth: d.gapWidth, passed: false });
    nextGateIn += d.spacing;
  }

  let score = s.score;
  let phase: GameState['phase'] = 'playing';
  for (const g of gates) {
    const overlapsRow = g.y + GATE_THICKNESS / 2 >= SHIP_Y - 10 && g.y - GATE_THICKNESS / 2 <= SHIP_Y + 10;
    if (overlapsRow && !g.passed) {
      const inGap = shipX - SHIP_HALF_WIDTH >= g.gapX - g.gapWidth / 2 && shipX + SHIP_HALF_WIDTH <= g.gapX + g.gapWidth / 2;
      if (!inGap) phase = 'over';
    }
    if (!g.passed && g.y - GATE_THICKNESS / 2 > SHIP_Y + 10) {
      g.passed = true;
      score += 1;
    }
  }
  gates = gates.filter((g) => g.y < FIELD + 40);
  return { ...s, phase, shipX, gates, score, speed: d.speed, elapsed: s.elapsed + dt, seed, nextGateIn };
}

/** Best-score persistence that survives storage being full, blocked or cleared. */
export function loadBest(storage: Pick<Storage, 'getItem'> | null | undefined): number {
  try {
    const v = Number(storage?.getItem('wristkit.slipstream.best'));
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  } catch {
    return 0;
  }
}

export function saveBest(storage: Pick<Storage, 'setItem'> | null | undefined, score: number): boolean {
  try {
    storage?.setItem('wristkit.slipstream.best', String(Math.floor(score)));
    return true;
  } catch {
    return false;
  }
}
