import { Zip, ZipDeflate, ZipPassThrough, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { ArchiveRejectedError, DEFAULT_LIMITS, FORMAT_CEILING, buildZip, isSafePath, readZipSafely, type ArchiveLimits } from './archive';
const FORMAT_CEILING_FOR_TEST = FORMAT_CEILING;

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

describe('F11: limits constrain actual resource use', () => {
  const patch32 = (b: Uint8Array, at: number, v: number) => new DataView(b.buffer, b.byteOffset).setUint32(at, v, true);
  const patch16 = (b: Uint8Array, at: number, v: number) => new DataView(b.buffer, b.byteOffset).setUint16(at, v, true);
  /** Offset of the first central-directory header. */
  const cdStart = (b: Uint8Array) => {
    for (let i = 0; i < b.length - 4; i++) if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x01 && b[i + 3] === 0x02) return i;
    throw new Error('no directory');
  };

  it('a 40 MB zip bomb is refused with every single allocation ≤ ~16.5 MB (sliced decompression)', () => {
    const bomb = zipSync({ 'data/a.json': [new Uint8Array(40 * 1024 * 1024), { level: 9 }] });
    let largest = 0;
    const r = code(() => readZipSafely(bomb, { ...small, maxRatio: 1e9, maxEntryBytes: 1e9, maxTotalBytes: 1e9 }, (n) => (largest = Math.max(largest, n))));
    expect(r).toBe('accepted'); // allowed by these generous limits, so it is fully read…
    expect(largest).toBeLessThanOrEqual(16.5 * 1024 * 1024); // …but never in one huge allocation
    expect(code(() => readZipSafely(bomb, small))).toBe('entry-too-large'); // the size limit refuses it up front…
    expect(code(() => readZipSafely(bomb, { ...small, maxEntryBytes: 1e9, maxTotalBytes: 1e9 }))).toBe('ratio'); // …and so does the ratio limit alone
  });

  it('a bomb whose sizes are only in a data descriptor is caught by the directory preflight', () => {
    const lying = rawZip([{ name: 'data/x.json', bytes: new Uint8Array(20 * 1024 * 1024), deflate: true }]);
    expect(code(() => readZipSafely(lying, { ...small, maxEntryBytes: 1e9, maxTotalBytes: 1e9 }))).toBe('ratio');
  });

  it('a directory that under-declares an entry size is caught while streaming (size-mismatch), before the declared size is exceeded by much', () => {
    const z = zipSync({ 'data/a.json': [new Uint8Array(3 * 1024 * 1024).fill(7), { level: 9 }] });
    patch32(z, cdStart(z) + 24, 1000); // claim the entry is 1000 bytes
    let largest = 0;
    expect(code(() => readZipSafely(z, FORMAT_CEILING_FOR_TEST, (n) => (largest = Math.max(largest, n))))).toBe('size-mismatch');
    expect(largest).toBeLessThanOrEqual(16.5 * 1024 * 1024);
  });

  it('encrypted entries, unknown compression methods, ZIP64 markers and multi-part archives are unsupported', () => {
    const base = () => zipSync({ 'data/a.json': [enc('{"a":1}'), { level: 6 }] });
    const enc1 = base();
    patch16(enc1, cdStart(enc1) + 8, 0x1);
    expect(code(() => readZipSafely(enc1))).toBe('unsupported');
    const m = base();
    patch16(m, cdStart(m) + 10, 12); // bzip2
    expect(code(() => readZipSafely(m))).toBe('unsupported');
    const z64 = base();
    patch32(z64, cdStart(z64) + 24, 0xffffffff);
    expect(code(() => readZipSafely(z64))).toBe('unsupported');
  });

  it('local headers must match the directory (a renamed local entry is refused)', () => {
    const z = zipSync({ 'data/a.json': [enc('{"a":1}'), { level: 0 }] });
    z[30] = 'X'.charCodeAt(0); // first byte of the local file name
    expect(code(() => readZipSafely(z))).toBe('malformed');
  });

  it('entries pointing outside the archive data are refused', () => {
    const z = zipSync({ 'data/a.json': [enc('{"a":1}'), { level: 0 }] });
    patch32(z, cdStart(z) + 42, z.length); // local header offset beyond the data
    expect(code(() => readZipSafely(z))).toBe('malformed');
  });
});
