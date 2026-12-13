import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTE, ROUTES, findRoute, hrefFor, routeFromHash } from '../../renderer/src/routes';

describe('routes', () => {
  it('parses hashes and falls back to home', () => {
    expect(routeFromHash('#/dataset')).toBe('dataset');
    expect(routeFromHash('#/training/run-1')).toBe('training');
    expect(routeFromHash('#dataset')).toBe('dataset');
    expect(routeFromHash('')).toBe(DEFAULT_ROUTE);
    expect(routeFromHash('#/unknown')).toBe(DEFAULT_ROUTE);
    expect(routeFromHash('#/__proto__')).toBe(DEFAULT_ROUTE);
  });
  it('has unique ids and a Checklist step code for every area', () => {
    expect(new Set(ROUTES.map((r) => r.id)).size).toBe(ROUTES.length);
    for (const r of ROUTES) {
      expect(r.step).toMatch(/^BT-0[45]\.\d{2}(\.\d{2})?$/);
      expect(r.planned.length).toBeGreaterThan(0);
      expect(routeFromHash(hrefFor(r.id))).toBe(r.id);
    }
  });
  it('throws for an unknown route id', () => {
    // @ts-expect-error testing a value outside the type
    expect(() => findRoute('nope')).toThrow();
  });
});
