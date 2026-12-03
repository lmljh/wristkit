// Reproduces the README size claims: bundles each entry with Vite (Rollup), minified, then gzips it.
// Usage: npm run build && npm run size
import { gzipSync } from 'node:zlib';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const dir = mkdtempSync(join(tmpdir(), 'wristkit-size-'));
const dist = resolve('dist');
writeFileSync(join(dir, 'create-wrist.js'), `export { createWrist } from ${JSON.stringify(join(dist, 'index.js'))};\n`);
const entries = [
  ['createWrist (and what it uses)', join(dir, 'create-wrist.js')],
  ['everything in "wristkit"', join(dist, 'index.js')],
  ['"wristkit/simulator"', join(dist, 'simulator.js')],
];
for (const [name, entry] of entries) {
  const out = await build({ logLevel: 'silent', configFile: false, build: { write: false, minify: true, lib: { entry, formats: ['es'], fileName: 'x' } } });
  const code = out[0].output[0].code;
  console.log(`${name.padEnd(34)} ${(code.length / 1024).toFixed(2)} KB min  ${(gzipSync(code).length / 1024).toFixed(2)} KB gzip`);
}
rmSync(dir, { recursive: true, force: true });
