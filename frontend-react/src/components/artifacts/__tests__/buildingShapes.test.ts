import { describe, expect, it } from 'vitest';
import { BLUEPRINTS, DOTS, LIBRARY, LIBRARY_ORDER, VIEW, along, blocksFilled, blueprintFor, pairByAngle } from '../buildingShapes';

describe('Building dots', () => {
  it('every library shape gives one point per dot, inside the box, at any moment', () => {
    for (const name of LIBRARY_ORDER) {
      for (const t of [0, 1.7, 12.3]) {
        const points = LIBRARY[name](DOTS, t);
        expect(points, name).toHaveLength(DOTS);
        for (const [x, y, z] of points) {
          expect(x, name).toBeGreaterThanOrEqual(0); expect(x, name).toBeLessThanOrEqual(VIEW);
          expect(y, name).toBeGreaterThanOrEqual(0); expect(y, name).toBeLessThanOrEqual(VIEW);
          expect(Math.abs(z), name).toBeLessThanOrEqual(1.01);
        }
      }
    }
  });

  it('only a page, an app and a table get an outline; anything else plays the library', () => {
    expect(blueprintFor('html')).toBe('page');
    expect(blueprintFor('app')).toBe('app');
    expect(blueprintFor('csv')).toBe('table');
    expect(blueprintFor('board')).toBeNull();
    expect(blueprintFor(undefined)).toBeNull();
  });

  it('spreads the dots along the whole outline', () => {
    const points = along(BLUEPRINTS.page.segs, DOTS);
    expect(points).toHaveLength(DOTS);
    const xs = points.map((p) => p[0]);
    expect(Math.min(...xs)).toBeLessThan(45);
    expect(Math.max(...xs)).toBeGreaterThan(210);
  });

  it('fills blocks as characters arrive, and never the last one before it opens', () => {
    expect(blocksFilled(0, 5)).toBe(0);
    expect(blocksFilled(479, 5)).toBe(0);
    expect(blocksFilled(480, 5)).toBe(1);
    expect(blocksFilled(4_000, 5)).toBe(4);
    expect(blocksFilled(100_000, 5)).toBe(4);
    for (let chars = 1; chars < 4_000; chars += 17) expect(blocksFilled(chars, 5)).toBeGreaterThanOrEqual(blocksFilled(chars - 1, 5));
  });

  it('gives every target to exactly one dot, so no two dots stack on one point', () => {
    const from = LIBRARY.sphere(DOTS, 0).map(([x, y]) => [x, y] as [number, number]);
    const slots = pairByAngle(from, LIBRARY.paw(DOTS, 0));
    expect(new Set(slots).size).toBe(DOTS);
  });
});
