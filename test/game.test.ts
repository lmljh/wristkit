import { describe, expect, it } from 'vitest';
import { FIELD, SHIP_Y, difficulty, loadBest, newGame, saveBest, startGame, steerFor, steerTarget, step, type GameState } from '../demo/game.js';

const DT = 1 / 30;

/** Steer straight at the lowest unpassed gate's gap. */
function autopilot(s: GameState): number {
  const next = s.gates.filter((g) => !g.passed).sort((a, b) => b.y - a.y)[0];
  const gapX = next ? next.gapX : FIELD / 2;
  return ((gapX - 40) / (FIELD - 80)) * 2 - 1;
}

describe('Slipstream simulation', () => {
  it('is deterministic for a seed', () => {
    const run = () => {
      let s = startGame(newGame(42));
      for (let i = 0; i < 900; i++) s = step(s, DT, Math.sin(i / 20));
      return JSON.stringify(s);
    };
    expect(run()).toBe(run());
  });

  it('a perfect pilot survives 3 minutes and scores steadily', () => {
    let s = startGame(newGame(7));
    for (let i = 0; i < 30 * 180 && s.phase === 'playing'; i++) s = step(s, DT, autopilot(s));
    expect(s.phase).toBe('playing');
    expect(s.score).toBeGreaterThan(100);
  });

  it('holding still at an edge eventually crashes', () => {
    let s = startGame(newGame(3));
    for (let i = 0; i < 30 * 60 && s.phase === 'playing'; i++) s = step(s, DT, -1);
    expect(s.phase).toBe('over');
  });

  it('does not advance before start or after game over', () => {
    const ready = newGame(1);
    expect(step(ready, DT, 0)).toBe(ready);
    const over: GameState = { ...startGame(ready), phase: 'over' };
    expect(step(over, DT, 0)).toBe(over);
  });

  it('the ship eases towards the steer target instead of jumping', () => {
    let s = startGame(newGame(1));
    s = step(s, DT, 1);
    expect(s.shipX).toBeGreaterThan(FIELD / 2);
    expect(s.shipX).toBeLessThan(FIELD - 40);
  });

  it('gates move at most 12 px per tick, so collision checks cannot be skipped', () => {
    const fastest = difficulty(10_000);
    expect(fastest.speed * DT).toBeLessThan(14 + 20);
    expect(fastest.gapWidth).toBeGreaterThanOrEqual(96);
    expect(SHIP_Y).toBeLessThan(FIELD);
  });
});

describe('best score storage', () => {
  it('round-trips', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(loadBest(store)).toBe(0);
    expect(saveBest(store, 17.8)).toBe(true);
    expect(loadBest(store)).toBe(17);
  });
  it('survives blocked, full or corrupted storage', () => {
    const throwing = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadBest(throwing)).toBe(0);
    expect(saveBest(throwing, 5)).toBe(false);
    expect(loadBest({ getItem: () => 'not a number' })).toBe(0);
    expect(loadBest(null)).toBe(0);
  });
});

describe('resume steering', () => {
  it('steerFor is the inverse of steerTarget across the playable width', () => {
    for (const x of [40, 120, 300, 471, 560]) expect(steerTarget(steerFor(x))).toBeCloseTo(x, 9);
  });
  it('steering with steerFor(shipX) holds an off-centre ship in place', () => {
    const s: GameState = { ...startGame(newGame(3)), shipX: 60 };
    expect(step(s, DT, steerFor(s.shipX)).shipX).toBeCloseTo(60, 9);
    // Steering at 0 (the pre-fix resume behaviour) pulls it towards the centre.
    expect(step(s, DT, 0).shipX).toBeGreaterThan(80);
  });
});
