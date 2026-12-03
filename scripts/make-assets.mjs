// Generates the monochrome glasses icon and the add-to-glasses QR code.
// Usage: node scripts/make-assets.mjs [appUrl]
import { writeFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { chromium } from 'playwright-core';

const appUrl = process.argv[2] ?? 'https://lmljh.github.io/wristkit/';
const deepLink = `fb-viewapp://web_app_deep_link?appName=${encodeURIComponent('wristkit')}&appUrl=${encodeURIComponent(appUrl)}`;

await QRCode.toFile('docs/qr-add-to-glasses.png', deepLink, { width: 360, margin: 2, color: { dark: '#000000', light: '#ffffff' } });
writeFileSync('docs/qr-add-to-glasses.txt', deepLink + '\n');

// Icon: transparent background, white artwork (the system tints it).
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
await page.setContent(`<canvas id=c width=256 height=256></canvas>`);
const dataUrl = await page.evaluate(() => {
  const c = document.getElementById('c');
  const g = c.getContext('2d');
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  g.lineCap = 'round';
  g.lineWidth = 18;
  // an arc with an arrowhead: the twist of a wrist
  g.beginPath();
  g.arc(128, 128, 72, Math.PI * 0.85, Math.PI * 2.05);
  g.stroke();
  const a = Math.PI * 2.05;
  const x = 128 + 72 * Math.cos(a);
  const y = 128 + 72 * Math.sin(a);
  g.beginPath();
  g.moveTo(x + 26, y - 6);
  g.lineTo(x - 4, y + 30);
  g.lineTo(x - 22, y - 14);
  g.closePath();
  g.fill();
  g.beginPath();
  g.arc(128, 128, 20, 0, Math.PI * 2);
  g.fill();
  return c.toDataURL('image/png');
});
writeFileSync('demo/public/icons/wristkit.png', Buffer.from(dataUrl.split(',')[1], 'base64'));
await browser.close();
console.log('wrote demo/public/icons/wristkit.png, docs/qr-add-to-glasses.png for', appUrl);
