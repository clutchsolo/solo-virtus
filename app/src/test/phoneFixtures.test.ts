import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { syntheticProgram } from './syntheticProgram';
import { toBytes, typicalV1Backup } from './v1Fixtures';

// Opt-in generator of SYNTHETIC files for the phone test procedure (docs/M2B_PHONE_TEST.md).
// Run: SV_PHONE_FIXTURES=<folder OUTSIDE the repository> npx vitest run src/test/phoneFixtures.test.ts
// Refuses any folder inside the repository, so the files can never be committed or served by accident.

const out = process.env.SV_PHONE_FIXTURES;
const repoRoot = resolve(__dirname, '../../..');

describe.skipIf(!out)('phone test fixtures (synthetic)', () => {
  it('writes the fixture set outside the repository', () => {
    const dir = resolve(out!);
    const rel = relative(repoRoot, dir);
    expect(rel.startsWith('..') || isAbsolute(rel), 'the fixture folder must be outside the repository').toBe(true);
    mkdirSync(dir, { recursive: true });
    const files: [string, Uint8Array | string][] = [
      ['1-program.json', JSON.stringify(syntheticProgram(), null, 2)],
      ['2-v1-small.json', toBytes(typicalV1Backup({ days: 30, photos: 2, photoBytes: 200 * 1024 }))],
      ['3-v1-three-years.json', toBytes(typicalV1Backup({ days: 1095, photos: 0 }))],
      ['4-v1-three-years-50-photos.json', toBytes(typicalV1Backup({ days: 1095, photos: 50, photoBytes: 600 * 1024 }))],
      ['5-not-a-backup.zip', 'This is not a backup.'],
      ['6-too-big-backup.zip', new Uint8Array(101 * 1024 * 1024)],
      ['7-too-big-v1.json', new Uint8Array(51 * 1024 * 1024).fill(0x20)],
    ];
    for (const [name, data] of files) writeFileSync(join(dir, name), data);
    console.log(`Wrote ${files.length} synthetic files to ${dir}`);
  });
});
