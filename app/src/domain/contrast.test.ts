import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from './contrast';

// Read the tokens from the stylesheet itself, so the test checks what ships.
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8');
const token = (name: string): string => {
  const m = new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!m) throw new Error(`token ${name} not found`);
  return m[1]!;
};

describe('design tokens', () => {
  it('match the approved palette (DESIGN_SYSTEM.md §2)', () => {
    expect(
      ['obsidian', 'graphite', 'marble', 'bronze', 'olive', 'terracotta', 'stone'].map((t) => token(t).toUpperCase()),
    ).toEqual(['#10110F', '#1E211E', '#EAE5D9', '#C6A66B', '#788675', '#B76F65', '#969B91']);
  });

  // Text pairs used in the UI: WCAG AA normal text needs 4.5:1.
  it.each([
    ['marble', 'obsidian'],
    ['marble', 'graphite'],
    ['stone', 'obsidian'],
    ['stone', 'graphite'],
    ['bronze', 'obsidian'],
    ['bronze', 'graphite'],
    ['obsidian', 'bronze'],
  ])('text %s on %s meets 4.5:1', (fg, bg) => {
    expect(contrastRatio(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5);
  });

  // Status colors are used for icons/indicators (non-text): WCAG 1.4.11 needs 3:1.
  it.each([
    ['olive', 'graphite'],
    ['terracotta', 'graphite'],
    ['olive', 'obsidian'],
    ['terracotta', 'obsidian'],
  ])('indicator %s on %s meets 3:1', (fg, bg) => {
    expect(contrastRatio(token(fg), token(bg))).toBeGreaterThanOrEqual(3);
  });

  it('computes known ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBe(1);
  });
});
