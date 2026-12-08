import { Zip, ZipDeflate, ZipPassThrough, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { ArchiveRejectedError, DEFAULT_LIMITS, buildZip, isSafePath, readZipSafely, type ArchiveLimits } from './archive';

// A20: archive safety. Every hostile archive is rejected with a specific code before limits are exceeded.

const enc = (s: string) => new TextEncoder().encode(s);
/** Streaming writer: lets tests build archives the safe builder refuses (duplicates, odd paths, descriptors). */
function rawZip(files: { name: string; bytes: Uint8Array; deflate?: boolean }[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const z = new Zip((err, chunk) => {
    if (err) throw err;
    chunks.push(chunk);
  });
  for (const f of files) {
    const entry = f.deflate ? new ZipDeflate(f.name, { level: 9 }) : new ZipPassThrough(f.name);
    z.add(entry);
    entry.push(f.bytes, true);
  }
  z.end();
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ArchiveRejectedError) return e.code;
    throw e;
  }
  return 'accepted';
};
const small: ArchiveLimits = { maxArchiveBytes: 5 * 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024, maxEntryBytes: 4 * 1024 * 1024, maxEntries: 10, maxRatio: 100, ratioFloorBytes: 64 * 1024 };

describe('archive round trip', () => {
  it('stores photos uncompressed, deflates JSON and reads back byte-identical content', () => {
    const photo = new Uint8Array(5000).map((_, i) => (i * 7) % 256);
    const zip = buildZip([
      { path: 'manifest.json', bytes: enc('{"a":1}') },
      { path: 'photos/x.png', bytes: photo, store: true },
    ]);
    const files = readZipSafely(zip);
    expect([...files.keys()]).toEqual(['manifest.json', 'photos/x.png']);
    expect(Array.from(files.get('photos/x.png')!)).toEqual(Array.from(photo));
  });

  it('the builder refuses unsafe and duplicate paths', () => {
    expect(() => buildZip([{ path: '../x', bytes: enc('x') }])).toThrow(/Unsafe/);
    expect(() => buildZip([{ path: 'a', bytes: enc('x') }, { path: 'a', bytes: enc('y') }])).toThrow(/Duplicate/);
  });
});

describe('hostile archives are rejected (A20)', () => {
  it('path safety rules', () => {
    for (const p of ['data/x.json', 'photos/abc-1.png', 'README.txt']) expect(isSafePath(p), p).toBe(true);
    for (const p of ['', '/etc/passwd', '../x', 'a/../b', 'a/./b', 'a\\b', 'C:/x', 'a//b', 'a/', 'x\u0000y', 'ü.json', 'a'.repeat(201)]) expect(isSafePath(p), JSON.stringify(p)).toBe(false);
  });

  it('archive larger than the limit → rejected before reading', () => {
    expect(code(() => readZipSafely(new Uint8Array(small.maxArchiveBytes + 1), small))).toBe('too-large');
  });

  it('not a ZIP / damaged / truncated → malformed', () => {
    expect(code(() => readZipSafely(enc('{"days":{}}'.padEnd(64, ' '))))).toBe('malformed');
    const good = buildZip([{ path: 'photos/a.png', bytes: new Uint8Array(3000).map((_, i) => (i * 37) % 253), store: true }, { path: 'manifest.json', bytes: enc('{}') }]);
    expect(code(() => readZipSafely(good))).toBe('accepted');
    for (const cut of [40, Math.floor(good.length / 2), good.length - 10]) expect(code(() => readZipSafely(good.slice(0, cut))), `cut at ${cut} of ${good.length}`).toBe('malformed');
  });

  it('zip bomb (high compression ratio) → aborted early', () => {
    const bomb = zipSync({ 'data/sets.json': [new Uint8Array(3 * 1024 * 1024), { level: 9 }] }); // 3 MB of zeros ≈ 3 KB
    expect(bomb.length).toBeLessThan(20_000);
    expect(code(() => readZipSafely(bomb, small))).toBe('ratio');
  });

  it('entry that lies about its size (descriptor without sizes) → caught while streaming', () => {
    const lying = rawZip([{ name: 'data/a.json', bytes: new Uint8Array(6 * 1024 * 1024), deflate: true }]); // sizes unknown up front
    const r = code(() => readZipSafely(lying, { ...small, maxRatio: 1e9 }));
    expect(['entry-too-large', 'total-too-large']).toContain(r);
  });

  it('entry larger than allowed / total larger than allowed', () => {
    const big = new Uint8Array(4 * 1024 * 1024 + 1).map((_, i) => (i * 31) % 251);
    expect(code(() => readZipSafely(zipSync({ 'a.bin': [big, { level: 0 }] }), { ...small, maxArchiveBytes: 50e6 }))).toBe('entry-too-large');
    const three = zipSync({ 'a.bin': [big.slice(0, 3e6), { level: 0 }], 'b.bin': [big.slice(0, 3e6), { level: 0 }], 'c.bin': [big.slice(0, 3e6), { level: 0 }] });
    expect(code(() => readZipSafely(three, { ...small, maxArchiveBytes: 50e6 }))).toBe('total-too-large');
  });

  it('too many entries', () => {
    const many = zipSync(Object.fromEntries([...Array(11)].map((_, i) => [`f${i}.txt`, [enc('x'), { level: 0 }]])));
    expect(code(() => readZipSafely(many, small))).toBe('too-many-entries');
  });

  it('traversal, absolute, backslash and drive paths', () => {
    for (const name of ['../evil.json', '/abs.json', 'a\\b.json', 'C:/win.json', 'data/../../x']) {
      expect(code(() => readZipSafely(rawZip([{ name, bytes: enc('x') }]))), name).toBe('unsafe-path');
    }
  });

  it('duplicate paths', () => {
    expect(code(() => readZipSafely(rawZip([{ name: 'data/a.json', bytes: enc('1') }, { name: 'data/a.json', bytes: enc('2') }])))).toBe('duplicate-path');
  });

  it('defaults are the documented limits', () => {
    expect(DEFAULT_LIMITS).toMatchObject({ maxArchiveBytes: 1024 ** 3, maxTotalBytes: 2 * 1024 ** 3, maxEntries: 20_000, maxRatio: 100 });
  });
});
