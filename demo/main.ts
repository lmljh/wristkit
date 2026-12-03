import { createWrist, waitForWristSensor, type WristFrame, type WristStatus } from '../src/index.js';
import { DEG } from '../src/quat.js';
import { FIELD, GATE_THICKNESS, SHIP_Y, loadBest, newGame, rng, saveBest, startGame, steerFor, step, type GameState } from './game.js';

type ScreenId = 'home' | 'slipstream' | 'dial' | 'pointer';
type Mode = 'checking' | 'wrist' | 'sim' | 'dpad';

const $ = <T extends Element>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
const screens: Record<ScreenId, HTMLElement> = {
  home: $('#home'),
  slipstream: $('#slipstream'),
  dial: $('#dial'),
  pointer: $('#pointer'),
};

const params = new URLSearchParams(location.search);
const wantSim = params.has('sim');
let mode: Mode = 'checking';
let current: ScreenId = 'home';
const storage = (() => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
})();

const wrist = createWrist({ pointerRange: { horizontalDeg: 20, verticalDeg: 14 } });
let wristStatus: WristStatus = 'idle';
wrist.on('status', (s) => {
  wristStatus = s;
  // A re-settle mid-game captures a new reference, so roll restarts at 0.
  // Map that to where the ship is, so it doesn't swing back to the centre.
  if (s === 'ready' && current === 'slipstream' && game.phase === 'playing' && timer !== null) steerBase = steerFor(game.shipX);
  onWristStatus();
});
wrist.on('frame', (f) => onFrame(f));

// ---------- status ----------

const chip = $<HTMLElement>('[data-status]');
const hint = $<HTMLElement>('[data-hint]');

function renderMode(): void {
  const text: Record<Mode, string> = {
    checking: 'Checking for Neural Band…',
    wrist: 'Neural Band ready',
    sim: 'Simulated wrist',
    dpad: 'D-pad mode',
  };
  chip.textContent = text[mode];
  chip.dataset.tone = mode === 'wrist' || mode === 'sim' ? 'ok' : mode === 'dpad' ? 'warn' : '';
  hint.textContent =
    mode === 'dpad'
      ? 'No Neural Band found, so swipes steer instead. On a computer? Add ?sim to the URL.'
      : mode === 'sim'
        ? 'Mouse = aim. Q / E or wheel = roll. Arrows + Enter = D-pad + pinch.'
        : '';
  renderWChip();
}

// Status on the wrist screens, so a missing or unworn band is never silent.
const wchip = $<HTMLElement>('[data-wchip]');
function renderWChip(): void {
  let text = '';
  if (current !== 'home') {
    if (mode === 'dpad') text = current === 'slipstream' ? '' : 'No Neural Band · using swipes';
    else if (wristStatus === 'detecting') text = 'Looking for your Neural Band…';
    else if (wristStatus === 'settling') text = 'Hold your wrist still…';
    else if (wristStatus === 'retrying') text = 'Put on your Neural Band';
  }
  wchip.textContent = text;
  wchip.hidden = text === '';
}

async function detect(): Promise<void> {
  if (wantSim) {
    const { installWristSimulator } = await import('../src/simulator.js');
    (window as any).wristSim = installWristSimulator();
  }
  renderMode();
  const found = await waitForWristSensor(4000);
  mode = found ? (wantSim ? 'sim' : 'wrist') : 'dpad';
  renderMode();
  if (current !== 'home') enterWrist();
}

function usesWrist(id: ScreenId): boolean {
  return id !== 'home';
}

function enterWrist(): void {
  if (mode === 'wrist' || mode === 'sim') void wrist.start();
}

function onWristStatus(): void {
  // Switch to swipes first, so the overlay below renders the D-pad copy.
  if ((wristStatus === 'unavailable' || wristStatus === 'denied') && mode !== 'dpad') {
    mode = 'dpad';
    renderMode();
  }
  if (current === 'slipstream') renderSlipOverlay();
  renderWChip();
}

// ---------- navigation ----------
// Meta's Web Apps docs: the native shell's Back integrates with browser history.
// Each screen also has an on-screen Back button, in case it doesn't on a given build.

function show(id: ScreenId): void {
  if (current === id) return;
  const leaving = current;
  for (const [key, el] of Object.entries(screens)) el.hidden = key !== id;
  current = id;
  if (usesWrist(leaving) && !usesWrist(id)) wrist.stop();
  if (leaving === 'slipstream') stopLoop();
  if (id === 'slipstream') enterSlipstream();
  if (id === 'dial') enterDial();
  if (id === 'pointer') enterPointer();
  if (id === 'home') ($<HTMLElement>(`[data-go="${leaving}"]`) ?? $<HTMLElement>('.tile'))?.focus();
  if (usesWrist(id)) enterWrist();
  renderWChip();
}

function go(id: ScreenId): void {
  history.pushState({ screen: id }, '', location.search || location.pathname);
  show(id);
}

window.addEventListener('popstate', (e) => show((e.state?.screen as ScreenId) ?? 'home'));
window.addEventListener('keydown', (e) => {
  if ((e.key === 'Escape' || e.key === 'Backspace') && current !== 'home') {
    e.preventDefault();
    history.back();
  }
});
document.querySelectorAll<HTMLButtonElement>('[data-go]').forEach((b) =>
  b.addEventListener('click', () => go(b.dataset.go as ScreenId)),
);
document.querySelectorAll<HTMLButtonElement>('[data-back]').forEach((b) => b.addEventListener('click', () => history.back()));

// ---------- shared input ----------

let latest: WristFrame | null = null;
/** Slipstream steer target in [-1, 1]. Wrist frames set it; swipes nudge it; it holds while the stream re-settles. */
let steer = 0;
/** Steer value that wrist roll 0 maps to: 0 for a new game, the ship's position after a resume. */
let steerBase = 0;
const dpadCursor = { x: 0, y: 0 };

function onFrame(f: WristFrame): void {
  latest = f;
  if (current === 'slipstream') steer = Math.max(-1, Math.min(1, steerBase + f.roll / (32 * DEG)));
  if (current === 'dial') updateDialFromWrist(f);
  if (current === 'pointer') moveCursor(f.pointer.x, f.pointer.y);
}

function wristLive(): boolean {
  return wristStatus === 'ready' && latest !== null;
}

// ---------- Slipstream ----------

const canvas = $<HTMLCanvasElement>('#game');
const ctx = canvas.getContext('2d', { alpha: false })!;
const scoreEl = $<HTMLElement>('[data-score]');
const bestEl = $<HTMLElement>('[data-best]');
const overlay = $<HTMLElement>('[data-overlay]');
const overlayTitle = $<HTMLElement>('[data-overlay-title]');
const overlaySub = $<HTMLElement>('[data-overlay-sub]');
const startBtn = $<HTMLButtonElement>('[data-start]');
let game: GameState = newGame();
let best = loadBest(storage);
let timer: number | null = null;
let stars = makeStars();

function makeStars() {
  const r = rng(7);
  return Array.from({ length: 26 }, () => ({ x: r() * FIELD, y: r() * FIELD, s: 0.4 + r() * 0.8 }));
}

function enterSlipstream(): void {
  game = newGame((Date.now() >>> 0) || 1);
  paused = false;
  bestEl.textContent = String(best);
  scoreEl.textContent = '0';
  overlay.hidden = false;
  overlayTitle.textContent = 'Slipstream';
  startBtn.textContent = 'Start';
  renderSlipOverlay();
  draw();
  startBtn.focus();
}

function renderSlipOverlay(): void {
  if (game.phase === 'over' || paused) return;
  if (mode === 'dpad') overlaySub.textContent = 'Swipe left and right to steer. Pinch to start.';
  else if (wristStatus === 'ready') overlaySub.textContent = 'Roll your wrist to steer. Pinch to start.';
  else overlaySub.textContent = 'Hold your wrist level for a moment…';
}

let paused = false;
startBtn.addEventListener('click', () => {
  wrist.recenter();
  // A resumed game keeps the ship where it was: the wrist pose at resume maps
  // to the ship's current position, not to the centre.
  steerBase = paused ? steerFor(game.shipX) : 0;
  steer = steerBase;
  if (!paused) game = startGame(game);
  paused = false;
  overlay.hidden = true;
  startBtn.blur();
  startLoop();
});

// The sensor stops while the page is hidden, so the game must stop too.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden' || current !== 'slipstream' || game.phase !== 'playing' || timer === null) return;
  stopLoop();
  paused = true;
  overlayTitle.textContent = 'Paused';
  overlaySub.textContent = 'Pinch to resume.';
  startBtn.textContent = 'Resume';
  overlay.hidden = false;
  startBtn.focus();
});

function steerInput(): number {
  return steer;
}

function startLoop(): void {
  stopLoop();
  const dt = 1 / 30; // the panel runs at 30 Hz
  timer = window.setInterval(() => {
    game = step(game, dt, steerInput());
    scoreEl.textContent = String(game.score);
    draw();
    if (game.phase === 'over') {
      stopLoop();
      const isBest = game.score > best;
      if (isBest) {
        best = game.score;
        saveBest(storage, best);
        bestEl.textContent = String(best);
      }
      overlayTitle.textContent = isBest && game.score > 0 ? `New best: ${game.score}` : `Score ${game.score}`;
      overlaySub.textContent = 'Pinch to fly again.';
      startBtn.textContent = 'Play again';
      overlay.hidden = false;
      startBtn.focus();
    }
  }, 1000 * dt);
}

function stopLoop(): void {
  if (timer !== null) window.clearInterval(timer);
  timer = null;
}

function draw(): void {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, FIELD, FIELD);
  // drifting specks give a sense of speed without big bright areas
  const v = game.phase === 'playing' ? game.speed / 30 : 0;
  ctx.fillStyle = 'rgba(139,151,173,0.7)';
  for (const s of stars) {
    s.y += v * s.s * 0.6;
    if (s.y > FIELD) s.y -= FIELD;
    ctx.fillRect(s.x, s.y, 2, 2 + v * s.s * 0.5);
  }
  for (const g of game.gates) {
    const left = g.gapX - g.gapWidth / 2;
    const right = g.gapX + g.gapWidth / 2;
    ctx.fillStyle = g.passed ? 'rgba(70,240,255,0.25)' : '#ffbe55';
    ctx.fillRect(0, g.y - GATE_THICKNESS / 2, left, GATE_THICKNESS);
    ctx.fillRect(right, g.y - GATE_THICKNESS / 2, FIELD - right, GATE_THICKNESS);
  }
  const x = game.shipX;
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = game.phase === 'over' ? '#ff5c8a' : '#46f0ff';
  ctx.beginPath();
  ctx.moveTo(x, SHIP_Y - 22);
  ctx.lineTo(x + 16, SHIP_Y + 14);
  ctx.lineTo(x, SHIP_Y + 6);
  ctx.lineTo(x - 16, SHIP_Y + 14);
  ctx.closePath();
  ctx.stroke();
}

// ---------- Dial ----------

const arc = $<SVGPathElement>('[data-arc]');
const needle = $<SVGLineElement>('[data-needle]');
const valueEl = $<HTMLElement>('[data-value]');
const lockBtn = $<HTMLButtonElement>('[data-lock]');
let dialBase = 50;
let dialValue = 50;
let dialLocked = false;

function enterDial(): void {
  dialLocked = false;
  dialBase = dialValue;
  lockBtn.textContent = 'Lock value';
  delete valueEl.parentElement!.dataset.locked;
  renderDial();
  lockBtn.focus();
}

function updateDialFromWrist(f: WristFrame): void {
  if (dialLocked || f.rollConfidence < 0.35) return;
  // 120 degrees of twist covers the full range
  dialValue = Math.round(Math.max(0, Math.min(100, dialBase + (f.roll / (120 * DEG)) * 100)));
  renderDial();
}

function renderDial(): void {
  valueEl.textContent = String(dialValue);
  const a0 = -135 * DEG;
  const a = a0 + (dialValue / 100) * 270 * DEG;
  const pt = (ang: number, r: number) => [150 + r * Math.sin(ang), 150 - r * Math.cos(ang)];
  const [sx, sy] = pt(a0, 118);
  const [ex, ey] = pt(a, 118);
  arc.setAttribute('d', dialValue === 0 ? '' : `M ${sx} ${sy} A 118 118 0 ${a - a0 > Math.PI ? 1 : 0} 1 ${ex} ${ey}`);
  const [nx, ny] = pt(a, 92);
  needle.setAttribute('x2', String(nx));
  needle.setAttribute('y2', String(ny));
}

lockBtn.addEventListener('click', () => {
  dialLocked = !dialLocked;
  lockBtn.textContent = dialLocked ? 'Unlock' : 'Lock value';
  if (dialLocked) valueEl.parentElement!.dataset.locked = '';
  else {
    delete valueEl.parentElement!.dataset.locked;
    dialBase = dialValue;
    wrist.recenter();
  }
});

// ---------- Pointer ----------

const field = $<HTMLElement>('[data-field]');
const cursor = $<HTMLElement>('[data-cursor]');
const hitsEl = $<HTMLElement>('[data-hits]');
const timeEl = $<HTMLElement>('[data-time]');
const popBtn = $<HTMLButtonElement>('[data-pop]');
const ROUNDS = 8;
let target: { x: number; y: number; el: HTMLElement } | null = null;
let hits = 0;
let roundStart = 0;
let pointerRand = rng(1);
let cursorPos = { x: 0, y: 0 };

function enterPointer(): void {
  pointerRand = rng((Date.now() >>> 0) || 1);
  hits = 0;
  roundStart = 0;
  dpadCursor.x = 0;
  dpadCursor.y = 0;
  timeEl.textContent = '';
  popBtn.textContent = 'Pinch to pop';
  field.replaceChildren();
  moveCursor(0, 0);
  spawnTarget();
  popBtn.focus();
}

function spawnTarget(): void {
  const x = (pointerRand() * 2 - 1) * 0.7;
  const y = (pointerRand() * 2 - 1) * 0.6;
  const el = document.createElement('div');
  el.className = 'target';
  el.style.left = `${50 + x * 42}%`;
  el.style.top = `${50 + y * 42}%`;
  field.append(el);
  target = { x, y, el };
  hitsEl.textContent = `${hits} / ${ROUNDS}`;
  checkHot();
}

function moveCursor(x: number, y: number): void {
  cursorPos = { x, y };
  cursor.style.left = `${50 + x * 42}%`;
  cursor.style.top = `${50 + y * 42}%`;
  checkHot();
}

function onTarget(): boolean {
  return !!target && Math.hypot(cursorPos.x - target.x, cursorPos.y - target.y) < 0.2;
}

function checkHot(): void {
  if (!target) return;
  if (onTarget()) target.el.dataset.hot = '';
  else delete target.el.dataset.hot;
}

popBtn.addEventListener('click', () => {
  if (hits >= ROUNDS) {
    enterPointer();
    return;
  }
  if (!target || !onTarget()) {
    cursor.dataset.miss = '';
    setTimeout(() => delete cursor.dataset.miss, 220);
    return;
  }
  if (hits === 0) roundStart = performance.now();
  const el = target.el;
  el.dataset.popped = '';
  setTimeout(() => el.remove(), 200);
  hits += 1;
  target = null;
  if (hits >= ROUNDS) {
    hitsEl.textContent = `${hits} / ${ROUNDS}`;
    timeEl.textContent = `${((performance.now() - roundStart) / 1000).toFixed(1)} s`;
    popBtn.textContent = 'Again';
  } else {
    spawnTarget();
  }
});

// D-pad fallback: arrows steer and aim when there is no live wrist stream.
window.addEventListener('keydown', (e) => {
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!dir) return;
  // Only while the game loop runs: when paused, arrows navigate the overlay.
  if (current === 'slipstream' && game.phase === 'playing' && timer !== null) {
    e.preventDefault();
    if (dir[0]) steer = Math.max(-1, Math.min(1, steer + dir[0] * 0.4));
  } else if (current === 'pointer' && !wristLive() && document.activeElement === popBtn) {
    // Pushing past an edge releases the arrow to focus navigation, so the
    // corner Back button stays reachable by D-pad.
    const atEdge = (v: number, d: number) => d !== 0 && Math.abs(v) >= 1 && Math.sign(d) === Math.sign(v);
    if (atEdge(dpadCursor.x, dir[0]) || atEdge(dpadCursor.y, dir[1])) return;
    e.preventDefault();
    dpadCursor.x = Math.max(-1, Math.min(1, dpadCursor.x + dir[0] * 0.14));
    dpadCursor.y = Math.max(-1, Math.min(1, dpadCursor.y + dir[1] * 0.14));
    moveCursor(dpadCursor.x, dpadCursor.y);
  } else if (current === 'dial' && !dialLocked && dir[0]) {
    e.preventDefault();
    dialValue = Math.max(0, Math.min(100, dialValue + dir[0] * 5));
    dialBase = dialValue - (wristLive() && latest ? (latest.roll / (120 * DEG)) * 100 : 0);
    renderDial();
  }
});

// The glasses runtime moves focus spatially on D-pad input (Meta Web Apps docs).
// Desktop browsers don't, so on desktop (simulator or D-pad fallback) we emulate
// it for arrow keys the app didn't use. preventDefault keeps a native
// spatial-navigation implementation from moving focus a second time.
window.addEventListener('keydown', (e) => {
  if (!(wantSim || mode === 'dpad') || e.defaultPrevented || !e.key.startsWith('Arrow')) return;
  const buttons = [...screens[current].querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.offsetParent !== null);
  if (!buttons.length) return;
  const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const forward = e.key === 'ArrowDown' || e.key === 'ArrowRight';
  const next = buttons[Math.max(0, Math.min(buttons.length - 1, i + (forward ? 1 : -1)))];
  e.preventDefault();
  next.focus();
});

// ---------- boot ----------

history.replaceState({ screen: 'home' }, '', location.search || location.pathname);
renderMode();
draw();
renderDial();
void detect();
(window as any).wristkitDemo = {
  get state() {
    return {
      screen: current,
      mode,
      wristStatus,
      game: { phase: game.phase, score: game.score, shipX: game.shipX, gates: game.gates.map((g) => ({ y: g.y, gapX: g.gapX, passed: g.passed })) },
      dialValue,
      hits,
      target: target ? { x: target.x, y: target.y } : null,
    };
  },
};
