// End-to-end check of the built demo in desktop Chrome at the glasses'
// 600 x 600 size. This is BROWSER verification with a simulated wrist; it is
// not a device test. Usage: npm run build:demo && npm run test:e2e
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PORT = 4173;
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = new URL('./out/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('preview server did not start')), 20000);
  server.stdout.on('data', (d) => d.toString().includes(String(PORT)) && (clearTimeout(t), resolve()));
});

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openPage(path) {
  const context = await browser.newContext({ viewport: { width: 600, height: 600 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  const requests = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfinished', async (r) => {
    const sizes = await r.sizes().catch(() => null);
    requests.push({ url: r.url(), bytes: sizes ? sizes.responseBodySize + sizes.responseHeadersSize : 0 });
  });
  await page.goto(BASE + path, { waitUntil: 'load' });
  return { page, context, errors, requests };
}
const state = (page) => page.evaluate(() => window.wristkitDemo.state);
const shot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(`${name}.png`, OUT)) });

try {
  // ---------- 1. first load budget, no simulator (what the glasses fetch) ----------
  {
    const { page, context, errors, requests } = await openPage('');
    await page.waitForFunction(() => window.wristkitDemo.state.mode === 'dpad', null, { timeout: 8000 });
    const total = requests.reduce((a, r) => a + r.bytes, 0);
    check('first load under 15 requests', requests.length < 15, `${requests.length} requests`);
    check('first load under 300 KB', total < 300 * 1024, `${(total / 1024).toFixed(1)} KB`);
    check('no simulator code on a normal load', !requests.some((r) => r.url.includes('simulator')));
    check('desktop without a band falls back to D-pad mode', (await page.textContent('[data-status]')) === 'D-pad mode');
    await shot(page, '01-home-dpad');

    // D-pad play-through
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'slipstream');
    check('D-pad overlay explains swipes', (await page.textContent('[data-overlay-sub]')).includes('Swipe'));
    await page.keyboard.press('Enter');
    await sleep(300);
    const x0 = (await state(page)).game.shipX;
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await sleep(500);
    const x1 = (await state(page)).game.shipX;
    check('D-pad steers the ship right', x1 > x0 + 60, `${x0.toFixed(0)} -> ${x1.toFixed(0)}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'home');
    const focused = await page.evaluate(() => document.activeElement?.dataset?.go);
    check('Back returns to home and restores focus', focused === 'slipstream', `focus=${focused}`);

    // Dial in D-pad mode: status chip explains the fallback; on-screen Back works.
    await page.keyboard.press('ArrowDown'); // focus emulation in desktop D-pad mode
    check('arrows move menu focus in desktop D-pad mode', (await page.evaluate(() => document.activeElement?.dataset?.go)) === 'dial');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'dial');
    check('wrist screens say when no band is found', (await page.textContent('[data-wchip]')) === 'No Neural Band · using swipes');
    await page.keyboard.press('ArrowRight');
    check('D-pad adjusts the dial', (await state(page)).dialValue === 55, `value ${(await state(page)).dialValue}`);
    await page.click('#dial [data-back]');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'home');
    check('on-screen Back returns home', true);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'slipstream');
    await page.keyboard.press('Enter');
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft'); // steer hard left
    await sleep(500);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const before = (await state(page)).game;
    await sleep(800);
    const after = (await state(page)).game;
    check('Slipstream pauses while the page is hidden', after.phase === 'playing' && after.shipX === before.shipX && (await page.textContent('[data-start]')) === 'Resume');
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    });
    await page.keyboard.press('ArrowDown');
    check('arrows reach Home while Slipstream is paused', (await page.evaluate(() => document.activeElement?.hasAttribute('data-back'))) === true);
    await page.focus('#slipstream [data-start]');
    await page.keyboard.press('Enter');
    await sleep(400);
    const resumed = (await state(page)).game;
    check('resume keeps the ship where it was', Math.abs(resumed.shipX - after.shipX) < 30, `x ${after.shipX.toFixed(0)} -> ${resumed.shipX.toFixed(0)}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'home');
    await page.focus('[data-go="slipstream"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'slipstream');
    check('Start label resets after a previous game', (await page.textContent('[data-start]')) === 'Start');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'home');
    await page.focus('[data-go="pointer"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'pointer');
    for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowUp'); // aim to the top edge, then past it
    const focusIs = (sel) => page.evaluate((q) => document.activeElement?.matches(q) ?? false, sel);
    check('D-pad reaches Pointer Back by pushing past the edge', await focusIs('#pointer [data-back]'));
    await page.keyboard.press('ArrowDown');
    check('D-pad returns from Back to aiming', await focusIs('#pointer [data-pop]'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'home');

    const manifest = await page.request.get(BASE + '.well-known/meta-wearables-manifest.json');
    const mj = await manifest.json().catch(() => null);
    check('wearables manifest served as JSON', manifest.ok() && mj?.version === 1 && mj?.name === 'wristkit');
    const icon = await page.request.get(BASE + 'icons/wristkit.png');
    check('manifest icon resolves', icon.ok() && icon.headers()['content-type']?.includes('png'));
    check('no console errors (D-pad run)', errors.length === 0, errors.join(' | '));
    await context.close();
  }

  // ---------- 2. simulated wrist ----------
  {
    const { page, context, errors } = await openPage('?sim');
    await page.waitForFunction(() => window.wristkitDemo.state.mode === 'sim', null, { timeout: 8000 });
    check('simulator detected after late marker', true);
    await shot(page, '02-home-sim');

    // Slipstream with an autopilot that rolls the wrist towards the next gap
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.wristkitDemo.state.wristStatus === 'ready', null, { timeout: 5000 });
    check('wrist stream settles to ready', true);
    await shot(page, '03-slipstream-ready');
    await page.keyboard.press('Enter');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.evaluate(() => {
      window.__long = [];
      new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(e.duration))).observe({ type: 'longtask', buffered: false });
    });
    const t0 = Date.now();
    let midShot = false;
    while (Date.now() - t0 < 12000) {
      const s = await state(page);
      if (s.game.phase !== 'playing') break;
      const next = s.game.gates.filter((g) => !g.passed).sort((a, b) => b.y - a.y)[0];
      const gapX = next ? next.gapX : 300;
      const roll = ((gapX - 300) / 260) * 32; // inverse of the demo's steer mapping
      await page.evaluate((r) => window.wristSim.setPose({ roll: r }), roll);
      if (!midShot && s.game.score >= 3) {
        await shot(page, '04-slipstream-playing');
        midShot = true;
      }
      await sleep(50);
    }
    let s = await state(page);
    check('wrist roll steers through gates for 12 s without crashing (4x CPU throttle)', s.game.phase === 'playing' && s.game.score >= 5, `score ${s.game.score}, phase ${s.game.phase}`);
    const longTasks = await page.evaluate(() => window.__long);
    check('no long tasks during play at 4x throttle', longTasks.length === 0, `${longTasks.length} long tasks`);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

    // crash on purpose to see game over + persistence
    await page.evaluate(() => window.wristSim.setPose({ roll: 80 }));
    await page.waitForFunction(() => window.wristkitDemo.state.game.phase === 'over', null, { timeout: 15000 });
    s = await state(page);
    const best = await page.evaluate(() => localStorage.getItem('wristkit.slipstream.best'));
    check('game over saves best score', Number(best) === s.game.score && s.game.score > 0, `best=${best}`);
    check('Play again is focused for a pinch', (await page.evaluate(() => document.activeElement?.textContent)) === 'Play again');
    await shot(page, '05-slipstream-over');
    // setPose teleports, which the jump detector treats as a re-settle; ramp like a real wrist instead.
    const rampRoll = async (from, to) => {
      for (let i = 1; i <= 12; i++) {
        await page.evaluate((r) => window.wristSim.setPose({ roll: r }), from + ((to - from) * i) / 12);
        await sleep(30);
      }
    };
    await rampRoll(80, 0); // no teleport, so the stream stays ready and keeps its reference

    // Wrist-mode pause and resume: the ship must stay put even though the wrist moved while paused.
    const shipX = async () => (await state(page)).game.shipX;
    check('wrist stays ready through a natural-speed roll', (await state(page)).wristStatus === 'ready');
    await page.keyboard.press('Enter'); // Play again
    await rampRoll(0, -24); // steer -0.75
    await sleep(400);
    const wristPausedX = await shipX();
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.evaluate(() => window.wristSim.setPose({ roll: 40 })); // wrist moved while paused
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => window.wristkitDemo.state.wristStatus === 'ready', null, { timeout: 5000 });
    await page.focus('#slipstream [data-start]');
    await page.keyboard.press('Enter'); // Resume
    await sleep(400);
    const wristResumedX = await shipX();
    check('wrist resume keeps the ship where it was', Math.abs(wristResumedX - wristPausedX) < 30, `x ${wristPausedX.toFixed(0)} -> ${wristResumedX.toFixed(0)}`);
    await page.evaluate(() => window.wristSim.setPose({ roll: 48 })); // +8 degrees from the resume pose
    await sleep(400);
    const nudgedX = await shipX();
    check('wrist roll after resume steers relative to the resume pose', nudgedX - wristResumedX > 40, `x ${wristResumedX.toFixed(0)} -> ${nudgedX.toFixed(0)}`);
    // A glitched/mirrored reading mid-game re-settles the stream; the ship must not swing to the centre.
    await page.evaluate(() => window.wristSim.setPose({ roll: 120 }));
    await page.waitForFunction(() => window.wristkitDemo.state.wristStatus === 'settling', null, { timeout: 2000 });
    await page.evaluate(() => window.wristSim.setPose({ roll: 48 }));
    await page.waitForFunction(() => window.wristkitDemo.state.wristStatus === 'ready', null, { timeout: 3000 });
    await sleep(300);
    const resettledX = await shipX();
    check('a mid-game re-settle keeps the ship where it was', Math.abs(resettledX - nudgedX) < 30, `x ${nudgedX.toFixed(0)} -> ${resettledX.toFixed(0)}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'home');
    await page.focus('[data-go="slipstream"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.wristkitDemo.state.wristStatus === 'ready', null, { timeout: 5000 });
    await page.keyboard.press('Enter'); // Start a new game at the same pose
    await sleep(500);
    const freshX = await shipX();
    check('a new game after a resume starts centred', Math.abs(freshX - 300) < 15, `x ${freshX.toFixed(0)}`);
    await page.evaluate(() => window.wristSim.setPose({ roll: 0 }));

    // Dial
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'dial');
    await page.waitForFunction(() => window.wristkitDemo.state.wristStatus === 'ready', null, { timeout: 5000 });
    await page.evaluate(() => window.wristSim.setPose({ roll: 30, pitch: 0, yaw: 0 }));
    await sleep(400);
    let dv = (await state(page)).dialValue;
    check('twisting +30 degrees moves the dial +25', Math.abs(dv - 75) <= 1, `value ${dv}`);
    await page.evaluate(() => window.wristSim.setPose({ roll: 30, pitch: 35, yaw: 25 }));
    await sleep(400);
    dv = (await state(page)).dialValue;
    check('dial holds when the whole arm moves (gravity roll)', Math.abs(dv - 75) <= 1, `value ${dv}`);
    await shot(page, '06-dial');
    await page.keyboard.press('Enter'); // lock
    await page.evaluate(() => window.wristSim.setPose({ roll: -40, pitch: 0, yaw: 0 }));
    await sleep(300);
    check('locked dial ignores twist', (await state(page)).dialValue === dv);
    await page.evaluate(() => window.wristSim.setPose({ roll: 0, pitch: 0, yaw: 0 }));

    // Pointer: aim the forearm at each target and pinch
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'pointer');
    await page.waitForFunction(() => window.wristkitDemo.state.wristStatus === 'ready', null, { timeout: 5000 });
    for (let i = 0; i < 8; i++) {
      const { target } = await state(page);
      if (!target) break;
      // pointer x = -yaw / 20deg, y = -pitch / 14deg
      await page.evaluate(([yaw, pitch]) => window.wristSim.setPose({ yaw, pitch }), [-target.x * 20, -target.y * 14]);
      await sleep(450);
      if (i === 3) await shot(page, '07-pointer');
      await page.keyboard.press('Enter');
      await sleep(120);
    }
    const ps = await state(page);
    check('forearm pointing pops all 8 targets', ps.hits === 8, `hits ${ps.hits}`);
    check('pointer reports a completion time', /s$/.test(await page.textContent('[data-time]')));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.wristkitDemo.state.screen === 'home');
    await sleep(100);
    check('sensor stops on the home screen (battery)', (await page.evaluate(() => window.wristSim.activeSensors)) === 0);
    check('no console errors (sim run)', errors.length === 0, errors.join(' | '));
    await context.close();
  }
} catch (err) {
  check('e2e run completed', false, String(err));
} finally {
  await browser.close();
  server.kill();
  writeFileSync(new URL('results.json', OUT), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
