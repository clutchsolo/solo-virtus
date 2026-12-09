import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GENERATED_MIGRATION, generatedMigrationSql } from './serverSchemas';

// Drift test (M3a, O3-8): the server's validation schemas must be exactly the ones generated from the client's
// zod schemas. To regenerate after an approved schema change: SV_GEN_SERVER_SCHEMAS=1 npx vitest run serverSchemas
// (and remember that an applied migration is immutable: a real change needs a new migration and schema_version).

const file = resolve(__dirname, '../../../supabase/migrations', GENERATED_MIGRATION);

describe('server validation schemas', () => {
  it.skipIf(!process.env.SV_GEN_SERVER_SCHEMAS)('regenerates the migration (opt-in)', () => {
    writeFileSync(file, generatedMigrationSql());
  });

  it('match the client zod schemas (no drift)', () => {
    expect(readFileSync(file, 'utf8').replaceAll('\r\n', '\n')).toBe(generatedMigrationSql());
  });
});
