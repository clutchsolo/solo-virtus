// Privacy gates (M2-25, M2-26). Runs in CI and before every push.
// 1. No private owner material is tracked by git (paths).
// 2. The production build contains no test fixtures (marker scan of dist/).
// 3. Optional, local only: if SV_PRIVATE_DENYLIST points to a deny-list kept OUTSIDE the repo
//    (one term per line), no tracked text file contains any of those terms.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8' }).split('\0').filter(Boolean);
const failures = [];

const PRIVATE_PATHS = [
  /(^|\/)private\//,
  /(^|\/)solo-virtus-(private|specification|backups|artwork|training)\//,
  /OWNER_PROFILE/i,
  /TRAINING_MATRIX/i,
  /MATRIX_RECONCILIATION/i,
  /TODAY_VISUAL_REFERENCE/i,
  /\.private\.json$/,
  /(^|\/)\.env(\.|$)(?!example)/,
  /solo-virtus-backup.*\.(json|zip)$/,
];
for (const f of tracked) if (PRIVATE_PATHS.some((re) => re.test(f)) && !f.endsWith('.gitignore')) failures.push(`tracked private path: ${f}`);

const dist = join(repoRoot, 'app', 'dist');
if (existsSync(dist)) {
  const MARKERS = ['SYNTHETIC-FIXTURE', 'syntheticProgram', 'Demo program'];
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  for (const f of walk(dist).filter((f) => /\.(js|css|html|json|txt)$/.test(f))) {
    const text = readFileSync(f, 'utf8');
    for (const m of MARKERS) if (text.includes(m)) failures.push(`build output contains fixture marker "${m}": ${f}`);
  }
} else {
  console.log('dist/ not built: skipping the build-output scan');
}

// 4. Secret patterns (A34) in every tracked text file (run after `git add`, before commit/push, and in CI).
//    Patterns are deliberately precise: a Supabase *project* URL is `<20-char ref>.supabase.co`, so links to the
//    supabase.com documentation don't match. No exclusions: a hit always fails; the match itself is never printed.
const SECRETS = [
  ['JSON web token', /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['Supabase secret key', /\bsb_secret_[A-Za-z0-9_-]{8,}/],
  ['Supabase project URL', /\b[a-z0-9]{20}\.supabase\.co\b/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['OpenAI-style key', /\bsk-[A-Za-z0-9]{32,}/],
];
for (const f of tracked) {
  if (/\.(png|jpe?g|webp|gif|woff2?|ico|zip)$/.test(f) || !existsSync(join(repoRoot, f))) continue;
  const text = readFileSync(join(repoRoot, f), 'utf8');
  for (const [what, re] of SECRETS) if (re.test(text)) failures.push(`possible ${what} in ${f}`);
}

const deny = process.env.SV_PRIVATE_DENYLIST;
if (deny) {
  const terms = readFileSync(deny, 'utf8').split(/\r?\n/).map((t) => t.trim()).filter((t) => t && !t.startsWith('#'));
  for (const f of tracked) {
    if (/\.(png|jpe?g|webp|woff2?|ico)$/.test(f) || f.endsWith('package-lock.json')) continue;
    const text = readFileSync(join(repoRoot, f), 'utf8');
    for (const t of terms) if (text.includes(t)) failures.push(`private term found in ${f}`); // the term itself is never printed
  }
  console.log(`Deny-list scan: ${terms.length} terms over ${tracked.length} tracked files`);
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`Privacy check passed: ${tracked.length} tracked files, no private paths, no secret patterns${existsSync(dist) ? ', no fixtures in dist/' : ''}.`);
