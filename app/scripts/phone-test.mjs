// iPhone (Safari) test helper for docs/M2B_PHONE_TEST.md. No dependencies; uses Node and OpenSSL (bundled with Git).
//
//   node scripts/phone-test.mjs prepare --dir <folder outside the repo>
//   node scripts/phone-test.mjs cert    --dir <folder> --ip <computer IP>
//   node scripts/phone-test.mjs ca      --dir <folder> --ip <computer IP> --client <phone IP> [--port 8080]
//   node scripts/phone-test.mjs serve   --dir <folder> --ip <computer IP> --client <phone IP> [--port 8443] [--minutes 120]
//
// "ca" serves only the PUBLIC certificate over plain HTTP (the phone can't trust HTTPS before it has it) and stops
// after the first complete download, or after 10 minutes. "serve" is the HTTPS test server.
//
// Safety: the folder must be outside the repository; only <dir>/site (a copy of app/dist) and <dir>/fixtures are
// served; the server listens on one IP address only, answers one client IP only, GET/HEAD only, and stops itself.
// The certificate authority is limited to the one computer IP, lives 7 days, and its private key file is deleted as
// soon as the server certificate is signed, so this helper can never sign anything else with it. Deletion is an
// ordinary file deletion, not guaranteed secure erasure (PH-4).
//
// PH-1: if certificate generation fails at any point (or is interrupted with Ctrl+C), the whole tls folder, including
//       every temporary private key, is removed before the helper stops.
// PH-2: the folder check resolves symbolic links and junctions (on the folder, its missing parts' nearest existing
//       ancestor, and the site/fixtures/tls subfolders): nothing that really lives inside the repository, or that
//       contains it, is accepted, and link subfolders are refused outright.
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { cpSync, createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { isIP } from 'node:net';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(appDir, '..');

const [command, ...rest] = process.argv.slice(2);
const args = {};
for (let i = 0; i < rest.length; i += 2) args[rest[i].replace(/^--/, '')] = rest[i + 1];

function portArg(fallback) {
  const port = Number(args.port ?? fallback);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail('--port must be between 1024 and 65535.');
  return port;
}

function fail(message) {
  console.error(`\n  STOPPED: ${message}\n`);
  process.exit(1);
}

// The real location of a path: symbolic links and junctions resolved. For a path that doesn't exist yet, the nearest
// existing ancestor is resolved and the missing parts are appended.
function realLocation(p) {
  const missing = [];
  let cur = resolve(p);
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    missing.unshift(basename(cur));
    cur = parent;
  }
  return join(realpathSync.native(cur), ...missing);
}

const caseless = process.platform === 'win32' || process.platform === 'darwin';
function within(child, parent) {
  const rel = relative(caseless ? parent.toLowerCase() : parent, caseless ? child.toLowerCase() : child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

const isLink = (p) => {
  try {
    return lstatSync(p).isSymbolicLink(); // Node reports Windows junctions as symbolic links too
  } catch {
    return false;
  }
};

function testDir() {
  if (!args.dir) fail('--dir is required.');
  const dir = resolve(args.dir);
  const repo = realpathSync.native(repoRoot);
  const real = realLocation(dir);
  if (within(dir, repoRoot) || within(real, repo)) fail('the test folder must be outside the repository.');
  if (within(repo, real)) fail('the test folder must be outside the repository (it may not contain it either).');
  for (const name of ['site', 'fixtures', 'tls']) {
    const sub = join(dir, name);
    if (isLink(sub)) fail(`${sub} is a link or junction; use a plain folder.`);
    if (existsSync(sub) && within(realLocation(sub), repo)) fail('the test folder must be outside the repository.');
  }
  return dir;
}

function ipArg(name) {
  const ip = args[name];
  if (isIP(ip) !== 4) fail(`--${name} must be an IPv4 address (got ${ip ?? 'nothing'}).`);
  if (ip === '0.0.0.0') fail(`--${name} cannot be 0.0.0.0 (that would listen on every network).`);
  return ip;
}

function openssl(argv, opts = {}) {
  const candidates = ['openssl', 'C:/Program Files/Git/usr/bin/openssl.exe', 'C:/Program Files/Git/mingw64/bin/openssl.exe'];
  for (const bin of candidates) {
    try {
      return execFileSync(bin, argv, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`OpenSSL ${argv[0]} failed`, { cause: e });
    }
  }
  throw new Error('OpenSSL was not found (it comes with Git for Windows)');
}

function fingerprint(pemFile) {
  const cert = new X509Certificate(readFileSync(pemFile));
  return cert.fingerprint256.replaceAll(':', ' ');
}

function prepare() {
  const dir = testDir();
  const dist = join(appDir, 'dist');
  if (!existsSync(join(dist, 'index.html'))) fail('app/dist is missing. Run "npm run build" first.');
  rmSync(join(dir, 'site'), { recursive: true, force: true });
  cpSync(dist, join(dir, 'site'), { recursive: true });
  mkdirSync(join(dir, 'fixtures'), { recursive: true });
  console.log(`Copied the built app to ${join(dir, 'site')}`);
}

function cert() {
  const dir = testDir();
  const ip = ipArg('ip');
  const tls = join(dir, 'tls');
  rmSync(tls, { recursive: true, force: true });
  mkdirSync(tls, { recursive: true });
  const f = (name) => join(tls, name);
  writeFileSync(
    f('ca.cnf'),
    [
      '[req]', 'distinguished_name = dn', 'prompt = no', 'x509_extensions = ca_ext',
      '[dn]', 'CN = SOLO Virtus phone test CA (temporary)',
      '[ca_ext]', 'basicConstraints = critical, CA:TRUE, pathlen:0', 'keyUsage = critical, keyCertSign, cRLSign',
      `nameConstraints = critical, permitted;IP:${ip}/255.255.255.255`, 'subjectKeyIdentifier = hash',
    ].join('\n'),
  );
  writeFileSync(
    f('server.cnf'),
    [
      '[ext]', 'basicConstraints = critical, CA:FALSE', 'keyUsage = critical, digitalSignature',
      'extendedKeyUsage = serverAuth', `subjectAltName = IP:${ip}`, 'authorityKeyIdentifier = keyid',
    ].join('\n'),
  );
  const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
  // PH-1: any failure or interruption removes the whole tls folder, temporary private keys included.
  const discard = () => rmSync(tls, { recursive: true, force: true, maxRetries: 3 });
  const onInterrupt = () => {
    discard();
    console.error('\n  STOPPED: interrupted; the certificate folder and every temporary key file were removed.\n');
    process.exit(1);
  };
  process.once('SIGINT', onInterrupt);
  const failAfter = process.env.SV_PHONE_TEST_FAIL_AFTER; // test-only failure injection (phoneTestHelper.test.ts)
  try {
    openssl(['req', '-x509', ...ec, '-keyout', f('ca.key'), '-out', f('ca.crt'), '-days', '7', '-config', f('ca.cnf')]);
    if (failAfter === 'ca') throw new Error('injected failure after the CA key was created');
    openssl(['req', '-new', ...ec, '-keyout', f('server.key'), '-out', f('server.csr'), '-subj', `/CN=${ip}`]);
    if (failAfter === 'server') throw new Error('injected failure after both keys were created');
    openssl(['x509', '-req', '-in', f('server.csr'), '-CA', f('ca.crt'), '-CAkey', f('ca.key'), '-CAcreateserial',
      '-out', f('server.crt'), '-days', '7', '-extfile', f('server.cnf'), '-extensions', 'ext']);
    for (const leftover of ['ca.key', 'ca.srl', 'server.csr', 'ca.cnf', 'server.cnf']) rmSync(f(leftover), { force: true });
    if (existsSync(f('ca.key'))) throw new Error('could not delete the CA private key file');
  } catch (e) {
    discard();
    if (existsSync(tls)) fail(`certificate generation failed (${e.message}), and ${tls} could not be removed: delete it by hand.`);
    fail(`certificate generation failed (${e.message}). The certificate folder and every temporary key file were removed.`);
  } finally {
    process.removeListener('SIGINT', onInterrupt);
  }
  console.log(`Certificates written to ${tls} (valid 7 days, only for ${ip}).`);
  console.log('The CA private key file has been deleted (an ordinary file deletion, not guaranteed secure erasure),');
  console.log('so this helper can no longer sign anything with this CA.');
  console.log(`\nCA fingerprint (SHA-256) to compare on the iPhone:\n  ${fingerprint(f('ca.crt'))}\n`);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.zip': 'application/zip',
  '.webmanifest': 'application/manifest+json',
};

// Resolves a URL path inside root, or null. Rejects traversal, encoded traversal and links pointing outside root.
function inside(root, urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const target = resolve(root, '.' + decoded);
  if (target !== root && !target.startsWith(root + sep)) return null;
  if (!existsSync(target)) return null;
  const real = realpathSync(target);
  if (real !== root && !real.startsWith(root + sep)) return null;
  return real;
}

function serveFile(req, res, file, extra = {}) {
  const size = statSync(file).size;
  res.writeHead(200, { 'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': size, ...extra });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

function handler(client, route) {
  return (req, res) => {
    const from = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    let status = 200;
    const finish = (code, body) => {
      status = code;
      res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(body);
    };
    res.on('finish', () => console.log(`${new Date().toLocaleTimeString()}  ${from}  ${req.method} ${req.url}  ${status === 200 ? res.statusCode : status}`));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (from !== client) {
      status = 403;
      req.socket.destroy();
      console.log(`${new Date().toLocaleTimeString()}  ${from}  REFUSED (not the phone)`);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return finish(405, 'Method not allowed');
    route(req, res, new URL(req.url, 'http://x').pathname, finish);
  };
}

function stopAfter(server, minutes) {
  const timer = setTimeout(() => {
    console.log(`\nStopped automatically after ${minutes} minutes.`);
    server.close();
    process.exit(0);
  }, minutes * 60_000);
  timer.unref();
  process.on('SIGINT', () => {
    console.log('\nStopped.');
    process.exit(0);
  });
}

function listen(server, ip, port, url) {
  server.on('error', (e) => {
    if (e.code === 'EADDRNOTAVAIL') fail(`${ip} is not an address of this computer right now. Check the network.`);
    if (e.code === 'EADDRINUSE') fail(`port ${port} is already in use.`);
    fail(e.message);
  });
  server.listen(port, ip, () => console.log(`Serving ${url}\nPress Ctrl+C to stop.\n`));
}

function ca() {
  const dir = testDir();
  const ip = ipArg('ip');
  const client = ipArg('client');
  const port = portArg(8080);
  const crt = join(dir, 'tls', 'ca.crt');
  if (!existsSync(crt)) fail('run the "cert" step first.');
  if (existsSync(join(dir, 'tls', 'ca.key'))) fail('the CA private key still exists; run the "cert" step again.');
  const server = createHttpServer(
    handler(client, (req, res, path, finish) => {
      if (path !== '/ca.crt') return finish(404, 'Not found');
      const body = readFileSync(crt);
      res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Length': body.length, Connection: 'close' });
      if (req.method === 'HEAD') return res.end();
      // One delivery only: stop accepting connections now, then exit once this response is flushed. The exit
      // never depends on that callback alone: it happens after 3 seconds at most.
      server.close();
      setTimeout(() => process.exit(0), 3000);
      res.end(body, () => {
        console.log('\nCertificate delivered once; stopped. Port is closed.');
        setTimeout(() => process.exit(0), 100);
      });
    }),
  );
  console.log(`This serves ONLY the public CA certificate, over plain HTTP, once (10 minutes at most).\nFingerprint: ${fingerprint(crt)}`);
  stopAfter(server, 10);
  listen(server, ip, port, `http://${ip}:${port}/ca.crt`);
}

function serve() {
  const dir = testDir();
  const ip = ipArg('ip');
  const client = ipArg('client');
  const port = portArg(8443);
  const minutes = Number(args.minutes ?? 120);
  if (!(minutes > 0 && minutes <= 240)) fail('--minutes must be between 1 and 240.');
  const site = join(dir, 'site');
  const fixtures = join(dir, 'fixtures');
  const tls = join(dir, 'tls');
  if (!existsSync(join(site, 'index.html'))) fail('run the "prepare" step first.');
  if (!existsSync(join(tls, 'server.key'))) fail('run the "cert" step first.');
  if (existsSync(join(tls, 'ca.key'))) fail('the CA private key still exists; run the "cert" step again.');
  const siteRoot = realpathSync(site);
  const fixtureRoot = existsSync(fixtures) ? realpathSync(fixtures) : null;
  const names = fixtureRoot ? readdirSync(fixtureRoot).filter((n) => statSync(join(fixtureRoot, n)).isFile()).sort() : [];
  const list = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Synthetic test files</title><h1>Synthetic test files</h1><p>Tap a file, then choose Download. Files go to Files &rarr; Downloads.</p>
<ul>${names.map((n) => `<li><a href="/fixtures/${encodeURIComponent(n)}">${n}</a> (${(statSync(join(fixtureRoot, n)).size / 1048576).toFixed(1)} MB)</li>`).join('')}</ul>
<p><a href="/#/settings">Open the app (Settings)</a></p>`;

  const server = createHttpsServer(
    { key: readFileSync(join(tls, 'server.key')), cert: readFileSync(join(tls, 'server.crt')), minVersion: 'TLSv1.2' },
    handler(client, (req, res, path, finish) => {
      if (path === '/fixtures/' || path === '/fixtures') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'" });
        return res.end(req.method === 'HEAD' ? undefined : list);
      }
      if (path.startsWith('/fixtures/')) {
        const file = fixtureRoot && inside(fixtureRoot, path.slice('/fixtures'.length));
        if (!file || !statSync(file).isFile()) return finish(404, 'Not found');
        return serveFile(req, res, file, { 'Content-Disposition': `attachment; filename="${file.split(sep).pop()}"` });
      }
      const file = inside(siteRoot, path === '/' ? '/index.html' : path);
      if (!file || !statSync(file).isFile()) return finish(404, 'Not found');
      serveFile(req, res, file);
    }),
  );
  console.log(`Serving only ${siteRoot}${fixtureRoot ? ` and ${fixtureRoot}` : ''}\nOnly ${client} is answered. Stops by itself after ${minutes} minutes.`);
  stopAfter(server, minutes);
  listen(server, ip, port, `https://${ip}:${port}/  (test files: https://${ip}:${port}/fixtures/)`);
}

const commands = { prepare, cert, ca, serve };
if (!commands[command]) fail('use one of: prepare, cert, ca, serve (see the top of this file).');
commands[command]();

