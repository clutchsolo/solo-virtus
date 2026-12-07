import { describe, expect, it } from 'vitest';
import { menuRoutes, routeFor, routes, tabRoutes } from './routes';

describe('navigation (decision D2)', () => {
  it('has eight pages', () => {
    expect(routes.map((r) => r.label)).toEqual([
      'Today', 'Train', 'Fuel', 'Recover', 'Progress', 'Coach', 'Schedule', 'Settings',
    ]);
  });

  it('puts five primary tabs on mobile and Coach/Schedule/Settings in the header menu', () => {
    expect(tabRoutes.map((r) => r.label)).toEqual(['Today', 'Train', 'Fuel', 'Recover', 'Progress']);
    expect(menuRoutes.map((r) => r.label)).toEqual(['Coach', 'Schedule', 'Settings']);
  });

  it('has unique paths and falls back to Today', () => {
    expect(new Set(routes.map((r) => r.path)).size).toBe(routes.length);
    expect(routeFor('/nope').id).toBe('today');
    expect(routeFor('/coach').id).toBe('coach');
  });
});
