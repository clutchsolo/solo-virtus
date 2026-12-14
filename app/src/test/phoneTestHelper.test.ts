import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Safety tests for scripts/phone-test.mjs (docs/M2B_PHONE_TEST.md). Loopback (127.0.0.1) only; nothing leaves this machine.

const script = resolve(__dirname, '../../scripts/phone-test.mjs');
const run = (...argv: string[]) => spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8' });
const runWith = (env: Record<string, string>, ...argv: string[]) => spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8', env: { ...process.env, ...env } });
const repoRoot = resolve(__dirname, '../../..');
const keyFiles = (d: string): string[] => (existsSync(d) ? readdirSync(d, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(key|csr|srl)$/.test(f)) : []);
const IP = '127.0.0.1';

const output = new WeakMap<ChildProcess, string[]>();
function start(...argv: string[]): Promise<ChildProcess> {
  const child = spawn(process.execPath, [script, ...argv]);
  const log: string[] = [];
  output.set(child, log);
  return new Promise((ok, ko) => {
    child.stdout.on('data', (d: Buffer) => {
      log.push(d.toString());
      if (log.join('').includes('Press Ctrl+C')) ok(child);
    });
    child.stderr.on('data', (d: Buffer) => log.push(`[stderr] ${d.toString()}`));
    child.on('exit', (code, signal) => ko(new Error(`exited ${code ?? signal}: ${log.join('')}`)));
  });
}
/** Fails with the step name and the helper's own output instead of an anonymous test timeout. */
function step<T>(label: string, p: Promise<T>, child: ChildProcess | undefined, ms = 8000): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, ko) => {
    timer = setTimeout(() => ko(new Error(`step "${label}" did not finish in ${ms} ms; helper output: ${(child && output.get(child)?.join('')) || '(none)'}`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

type Res = { status: number; headers: Record<string, unknown>; body: string };
function get(port: number, path: string, opts: { ca?: Buffer; method?: string; http?: boolean } = {}): Promise<Res> {
  return new Promise((ok, ko) => {
    const fn = opts.http ? httpRequest : request;
    const req = fn({ host: IP, port, path, method: opts.method ?? 'GET', ca: opts.ca, agent: false }, (res) => {
      let body = '';
      res.on('data', (d: Buffer) => (body += d.toString()));
      res.on('error', ko); // a connection cut mid-response must fail the test, not hang it
      res.on('aborted', () => ko(new Error(`response to ${path} was cut off`)));
      res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', ko);
    req.end();
  });
}

describe('phone test helper', () => {
  let dir: string;
  let ca: Buffer;
  let server: ChildProcess | undefined;
  const PORT = 18443;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sv-phone-helper-'));
    const cert = run('cert', '--dir', dir, '--ip', IP);
    expect(cert.status, cert.stderr).toBe(0);
    ca = readFileSync(join(dir, 'tls', 'ca.crt'));
    mkdirSync(join(dir, 'site', 'assets'), { recursive: true });
    mkdirSync(join(dir, 'fixtures'));
    writeFileSync(join(dir, 'site', 'index.html'), '<!doctype html><title>app</title>');
    writeFileSync(join(dir, 'site', 'assets', 'a.js'), 'export {}');
    writeFileSync(join(dir, 'fixtures', '1-test.json'), '{"synthetic":true}');
    writeFileSync(join(dir, 'outside.txt'), 'MUST NOT BE SERVED');
  }, 30_000);

  afterAll(() => {
    server?.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a folder inside the repository and the all-networks address', () => {
    const inside = run('prepare', '--dir', resolve(__dirname, 'tmp-phone'));
    expect(inside.status).toBe(1);
    expect(inside.stderr).toMatch(/outside the repository/);
    expect(existsSync(resolve(__dirname, 'tmp-phone'))).toBe(false);
    expect(run('serve', '--dir', dir, '--ip', '0.0.0.0', '--client', IP).stderr).toMatch(/every network/);
  });

  it('deletes the signing key and limits the certificates to one address', () => {
    expect(existsSync(join(dir, 'tls', 'ca.key'))).toBe(false);
    expect(existsSync(join(dir, 'tls', 'server.key'))).toBe(true);
    const text = (f: string) => new X509Certificate(readFileSync(join(dir, 'tls', f)));
    expect(text('server.crt').subjectAltName).toBe(`IP Address:${IP}`);
    expect(text('server.crt').verify(text('ca.crt').publicKey)).toBe(true);
    expect(text('ca.crt').ca).toBe(true);
  });

  it('serves only the app copy and the fixtures, over trusted HTTPS, to the allowed client', async () => {
    server = await start('serve', '--dir', dir, '--ip', IP, '--client', IP, '--port', String(PORT), '--minutes', '1');
    expect((await get(PORT, '/', { ca })).status).toBe(200);
    expect((await get(PORT, '/assets/a.js', { ca })).status).toBe(200);
    const fixture = await get(PORT, '/fixtures/1-test.json', { ca });
    expect(fixture.status).toBe(200);
    expect(fixture.headers['content-disposition']).toMatch(/attachment/);
    expect(fixture.headers['cache-control']).toBe('no-store');
    for (const p of ['/../outside.txt', '/%2e%2e/outside.txt', '/fixtures/..%2foutside.txt', '/fixtures/..%2fsite%2findex.html', '/..%5coutside.txt', '/assets/..%2f..%2foutside.txt', '/%00']) {
      const res = await get(PORT, p, { ca });
      expect(res.status, p).toBe(404);
      expect(res.body).not.toContain('MUST NOT');
    }
    expect((await get(PORT, '/', { ca, method: 'POST' })).status).toBe(405);
    await expect(get(PORT, '/')).rejects.toThrow(); // no trusted certificate → refused by the client
    server.kill();
  }, 30_000);

  it('refuses any client other than the phone', async () => {
    server = await start('serve', '--dir', dir, '--ip', IP, '--client', '127.0.0.2', '--port', String(PORT + 1), '--minutes', '1');
    await expect(get(PORT + 1, '/', { ca })).rejects.toThrow();
    server.kill();
  }, 30_000);

  it('delivers only the public certificate once, then stops', async () => {
    server = await step('start the certificate server', start('ca', '--dir', dir, '--ip', IP, '--client', IP, '--port', String(PORT + 2)), undefined);
    const child = server;
    const exited = new Promise<number | string | null>((ok) => child.on('exit', (code, signal) => ok(code ?? signal)));
    expect((await step('request a forbidden path', get(PORT + 2, '/tls/server.key', { http: true }), child)).status).toBe(404);
    const crt = await step('download the public certificate', get(PORT + 2, '/ca.crt', { http: true }), child);
    expect(crt.status).toBe(200);
    expect(crt.body).toBe(ca.toString());
    expect(crt.body).not.toMatch(/PRIVATE KEY/);
    expect(await step('the server stops by itself', exited, child)).toBe(0);
  }, 30_000);

  // PH-1: a failure part-way through certificate generation leaves no private key behind.
  for (const point of ['ca', 'server']) {
    it(`PH-1: a failure after the ${point} key was created removes every temporary key`, () => {
      const d = mkdtempSync(join(tmpdir(), 'sv-phone-ph1-'));
      try {
        const r = runWith({ SV_PHONE_TEST_FAIL_AFTER: point }, 'cert', '--dir', d, '--ip', IP);
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/certificate generation failed .*every temporary key file were removed/);
        expect(existsSync(join(d, 'tls'))).toBe(false);
        expect(keyFiles(d)).toEqual([]);
      } finally {
        rmSync(d, { recursive: true, force: true });
      }
    }, 30_000);
  }

  it('PH-4: the printed message calls key removal an ordinary file deletion', () => {
    const d = mkdtempSync(join(tmpdir(), 'sv-phone-ph4-'));
    try {
      const r = run('cert', '--dir', d, '--ip', IP);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toMatch(/ordinary file deletion, not guaranteed secure erasure/);
      expect(r.stdout).not.toMatch(/cannot sign anything else\./);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);

  // PH-2: links and junctions can't smuggle the repository in. "cert" without --ip stops right after the folder
  // check, so even a broken check could never write anything.
  describe('PH-2: links and junctions', () => {
    let base: string;
    const links: string[] = [];
    const link = (target: string, path: string) => {
      symlinkSync(target, path, 'junction'); // a junction on Windows (no admin rights needed), a symlink elsewhere
      links.push(path);
      return path;
    };
    beforeAll(() => {
      base = mkdtempSync(join(tmpdir(), 'sv-phone-ph2-'));
    });
    afterAll(() => {
      for (const l of links.reverse()) unlinkSync(l); // remove the links themselves first, never their targets
      rmSync(base, { recursive: true, force: true });
    });

    it('refuses a folder that is a link into the repository', () => {
      const l = link(resolve(__dirname), join(base, 'into-repo'));
      const r = run('cert', '--dir', l);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/outside the repository/);
    });

    it('refuses a not-yet-existing folder below a link into the repository', () => {
      const l = link(resolve(__dirname), join(base, 'into-repo-2'));
      const r = run('cert', '--dir', join(l, 'not-yet', 'there'));
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/outside the repository/);
      expect(existsSync(join(__dirname, 'not-yet'))).toBe(false);
    });

    it('refuses a folder that contains the repository', () => {
      const r = run('cert', '--dir', resolve(repoRoot, '..'));
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/may not contain it/);
    });

    it('refuses a site, fixtures or tls subfolder that is a link', () => {
      for (const name of ['site', 'fixtures', 'tls']) {
        const d = mkdtempSync(join(base, `sub-${name}-`));
        link(resolve(__dirname), join(d, name));
        const r = run('cert', '--dir', d);
        expect(r.status, name).toBe(1);
        expect(r.stderr).toMatch(/link or junction/);
      }
    });

    it('still accepts a plain folder outside the repository', () => {
      const d = mkdtempSync(join(base, 'plain-'));
      const r = run('cert', '--dir', d); // passes the folder check, then stops at the missing --ip
      expect(r.stderr).toMatch(/--ip must be an IPv4 address/);
    });
  });
});
