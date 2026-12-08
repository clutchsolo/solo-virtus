// Bundle budget check (MASTER_SPEC §8): initial compressed JS ≤ 250 KB.
// Reports gzip sizes of what dist/index.html loads up front, plus the self-hosted font files.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUDGET_JS_GZIP = 250 * 1024;
const dist = new URL('../dist/', import.meta.url);
const html = readFileSync(new URL('index.html', dist), 'utf8');
const gz = (buf) => gzipSync(buf, { level: 9 }).length;
const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

const refs = [...html.matchAll(/<(?:script[^>]*\ssrc|link[^>]*\shref)="\.?\/?([^"]+\.(?:js|css))"/g)].map((m) => m[1]);
const files = refs.map((p) => {
  const buf = readFileSync(new URL(p, dist));
  return { path: p, bytes: buf.length, gzip: gz(buf) };
});
const js = files.filter((f) => f.path.endsWith('.js')).reduce((s, f) => s + f.gzip, 0);
const css = files.filter((f) => f.path.endsWith('.css')).reduce((s, f) => s + f.gzip, 0);
const htmlGz = gz(Buffer.from(html));

const assets = join(dist.pathname.replace(/^\/([A-Za-z]:)/, '$1'), 'assets');
const fonts = readdirSync(assets)
  .filter((f) => f.endsWith('.woff2'))
  .map((f) => ({ file: f, bytes: statSync(join(assets, f)).size }));
const fontTotal = fonts.reduce((s, f) => s + f.bytes, 0);

console.log('Initial assets (gzip):');
for (const f of files) console.log(`  ${f.path}  ${kb(f.bytes)} raw  ${kb(f.gzip)} gzip`);
console.log(`  index.html  ${kb(htmlGz)} gzip`);
console.log(`Initial JS:  ${kb(js)} gzip (budget ${kb(BUDGET_JS_GZIP)})`);
console.log(`Initial CSS: ${kb(css)} gzip`);
console.log('Self-hosted fonts (woff2; browsers fetch only the faces a page uses):');
for (const f of fonts) console.log(`  ${f.file}  ${kb(f.bytes)}`);
console.log(`Fonts total: ${kb(fontTotal)}`);
const initial = new Set(refs.map((p) => p.split('/').pop()));
const lazy = readdirSync(assets)
  .filter((f) => f.endsWith('.js') && !initial.has(f))
  .map((f) => ({ file: f, gzip: gz(readFileSync(join(assets, f))) }));
console.log('Lazy-loaded chunks (gzip, fetched only when needed):');
for (const f of lazy) console.log(`  ${f.file}  ${kb(f.gzip)}`);
console.log(`Total JS (initial + lazy): ${kb(js + lazy.reduce((s, f) => s + f.gzip, 0))} gzip`);
console.log(`Initial transfer upper bound (HTML + JS + CSS gzip + all fonts): ${kb(htmlGz + js + css + fontTotal)}`);

if (js > BUDGET_JS_GZIP) {
  console.error(`FAIL: initial JS ${kb(js)} exceeds the ${kb(BUDGET_JS_GZIP)} budget`);
  process.exit(1);
}
