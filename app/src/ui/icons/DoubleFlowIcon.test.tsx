import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DOUBLE_FLOW_PATH, DoubleFlowIcon } from './DoubleFlowIcon';

const APPROVED_PATH = 'M3 8 C6 2 9 2 12 8 S18 14 21 8 M3 16 C6 10 9 10 12 16 S18 22 21 16';

describe('Double Flow icon (DESIGN_SYSTEM.md §6)', () => {
  it('renders exactly the approved SVG', () => {
    expect(DOUBLE_FLOW_PATH).toBe(APPROVED_PATH);
    expect(renderToStaticMarkup(<DoubleFlowIcon />)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        `<path d="${APPROVED_PATH}"></path></svg>`,
    );
  });

  it('can be labelled for screen readers when meaningful', () => {
    const svg = renderToStaticMarkup(<DoubleFlowIcon label="Mobility" size={20} />);
    expect(svg).toContain('role="img"');
    expect(svg).toContain('aria-label="Mobility"');
    expect(svg).toContain('width="20"');
    expect(svg).not.toContain('aria-hidden');
  });

  it('no wheelchair/accessibility symbol is used anywhere in the source', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(tsx?|css)$/.test(f) && !f.endsWith('.test.tsx')) files.push(p);
      }
    };
    walk(root);
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\b(Accessibility|Wheelchair|Accessible)\b/);
  });
});
