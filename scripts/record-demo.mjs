// Records docs/demo.gif: the built demo driven by the simulated wrist, with a
// side panel showing the simulated wrist pose. Labelled as simulator footage.
// Usage: npm run build:demo && node scripts/record-demo.mjs
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const PORT = 4174;
const BASE = `http://127.0.0.1:${PORT}/`;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((r) => server.stdout.on('data', (d) => d.toString().includes(String(PORT)) && r()));

const wrapper = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#05070b;display:flex;font:600 22px system-ui,sans-serif;color:#f2f6ff}
iframe{width:600px;height:600px;border:0;background:#000}
.side{width:360px;height:600px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;border-left:1px solid #1b2230}
.k{color:#8b97ad;font-size:15px;font-weight:500;text-align:center;max-width:290px;line-height:1.35}
h2{margin:0;color:#46f0ff;font-size:30px}
#roll{font-variant-numeric:tabular-nums;font-size:26px}
</style></head><body>
<iframe id=f src="${BASE}?sim"></iframe>
<div class=side>
 <h2>wristkit</h2>
 <svg width=200 height=200 viewBox="-100 -100 200 200"><circle r=86 fill=none stroke="#1b2230" stroke-width=3 />
  <g id=band><rect x=-70 y=-20 width=140 height=40 rx=20 fill=none stroke="#ffbe55" stroke-width=5 /><circle r=7 cx=0 cy=-20 fill="#ffbe55"/></g></svg>
 <div id=roll>roll 0°</div>
 <div class=k id=label>Wrist pose, seen down the forearm</div>
 <div class=k style="font-size:13px;opacity:.8">Simulated Neural Band input in desktop Chrome.<br>Not footage from the glasses.</div>
</div>
<script>
setInterval(()=>{const s=document.getElementById('f').contentWindow.wristSim; if(!s) return;
 document.getElementById('band').setAttribute('transform','rotate('+s.pose.roll.toFixed(1)+')');
 document.getElementById('roll').textContent='roll '+(s.pose.roll>0?'+':'')+s.pose.roll.toFixed(0)+'°';},33);
</script></body></html>`;

const vidDir = mkdtempSync(join(tmpdir(), 'wristkit-rec-'));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 960, height: 600 } });
const page = await context.newPage();
// Capture frames over the DevTools screencast (no extra downloads needed).
const frames = [];
const cdp = await context.newCDPSession(page);
cdp.on('Page.screencastFrame', async (f) => {
  const file = join(vidDir, `f${String(frames.length).padStart(5, '0')}.jpg`);
  writeFileSync(file, Buffer.from(f.data, 'base64'));
  frames.push({ file, t: f.metadata.timestamp });
  await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
});
await page.route(BASE + '__rec.html', (r) => r.fulfill({ contentType: 'text/html', body: wrapper }));
await page.goto(BASE + '__rec.html');
const app = () => page.frame({ url: /\?sim/ });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const st = () => app().evaluate(() => window.wristkitDemo.state);
const pose = (p) => app().evaluate((p) => window.wristSim.setPose(p), p);

await page.waitForFunction(() => document.getElementById('f').contentWindow.wristkitDemo?.state.mode === 'sim', null, { timeout: 8000 });
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 960, maxHeight: 600, everyNthFrame: 1 });
const t0 = Date.now();
await app().focus('[data-go="slipstream"]');
await sleep(1200);
await page.keyboard.press('Enter');
await app().waitForFunction(() => window.wristkitDemo.state.wristStatus === 'ready');
await sleep(900);
await page.keyboard.press('Enter');
let roll = 0;
const playUntil = Date.now() + 9000;
while (Date.now() < playUntil) {
  const s = await st();
  if (s.game.phase !== 'playing') break;
  const next = s.game.gates.filter((g) => !g.passed).sort((a, b) => b.y - a.y)[0];
  const want = (((next ? next.gapX : 300) - 300) / 260) * 32;
  roll += (want - roll) * 0.35; // a human-ish lag, not a snap
  await pose({ roll });
  await sleep(40);
}
await pose({ roll: 0 });
await page.keyboard.press('Escape');
await sleep(700);
await page.keyboard.press('ArrowDown');
await sleep(400);
await page.keyboard.press('Enter');
await app().waitForFunction(() => window.wristkitDemo.state.wristStatus === 'ready');
for (const target of [35, -25, 15]) {
  for (let i = 0; i < 20; i++) {
    roll += (target - roll) * 0.18;
    await pose({ roll });
    await sleep(40);
  }
  await sleep(300);
}
await sleep(600);
await cdp.send('Page.stopScreencast');
console.log('recorded', ((Date.now() - t0) / 1000).toFixed(1), 's,', frames.length, 'frames');
await context.close();
await browser.close();
server.kill();

// Concat list with each frame's real duration, so the timing is true to life.
const list = frames
  .map((f, i) => `file '${f.file}'\nduration ${Math.max(0.001, ((frames[i + 1]?.t ?? f.t + 0.066) - f.t)).toFixed(4)}`)
  .join('\n') + `\nfile '${frames[frames.length - 1].file}'\n`;
const listFile = join(vidDir, 'list.txt');
writeFileSync(listFile, list);
const input = ['-f', 'concat', '-safe', '0', '-i', listFile];
const palette = join(vidDir, 'p.png');
const vf = 'fps=15,scale=720:-1:flags=lanczos';
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...input, '-vf', `${vf},palettegen=max_colors=96`, palette]);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...input, '-i', palette, '-lavfi', `${vf} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=4`, 'docs/demo.gif']);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...input, '-vf', 'fps=30,scale=960:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '24', '-movflags', '+faststart', 'docs/demo.mp4']);
rmSync(vidDir, { recursive: true, force: true });
console.log('wrote docs/demo.gif and docs/demo.mp4');
