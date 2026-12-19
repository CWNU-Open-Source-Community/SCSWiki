import { describe, expect, it } from 'vitest';
import { advanceLens, type Lens, type LensTarget } from '../../docs/.vitepress/theme/home/glass';

const initial = (): Lens => ({ center: 56, width: 104, velocity: 0, widthVelocity: 0 });
const next = { center: 167.5, width: 119 };

function settle(lens: Lens, target: LensTarget, fps: number) {
  for (let frame = 1; frame <= fps; frame++) {
    if (advanceLens(lens, target, 1 / fps)) {
      expect(Math.abs(lens.center - target.center)).toBeLessThan(0.1);
      expect(Math.abs(lens.width - target.width)).toBeLessThan(0.1);
      return frame / fps;
    }
  }
  throw new Error('The lens did not come to rest within a second');
}

describe('liquid selection marker', () => {
  it('leads with the front edge, then contracts and gently overshoots', () => {
    const lens = initial();
    advanceLens(lens, next, 0.08);
    const left = lens.center - lens.width / 2;
    const right = lens.center + lens.width / 2;
    expect(right - 108).toBeGreaterThan(2 * (left - 4));
    expect(lens.width).toBeGreaterThan(next.width * 1.25);
    expect(lens.width).toBeLessThan(next.width * 1.8);
    advanceLens(lens, next, 0.21);
    expect(lens.width).toBeLessThan(next.width);
    expect(lens.center).toBeGreaterThan(next.center);
    expect(lens.center).toBeLessThan(next.center + 4);
  });

  it('carries both velocities through a quick reversal', () => {
    const lens = initial();
    advanceLens(lens, next, 0.05);
    const before = { ...lens };
    advanceLens(lens, initial(), 1 / 240);
    expect(lens.center).toBeGreaterThan(before.center);
    expect(lens.width).toBeGreaterThan(before.width);
    advanceLens(lens, initial(), 0.075);
    expect(lens.velocity).toBeLessThan(0);
    expect(settle(lens, initial(), 60)).toBeLessThan(0.65);
  });

  it.each([30, 60, 90, 120, 144])('arrives at the selected label at %i Hz', (fps) => {
    const lens = initial();
    for (let frame = 0; frame < fps * 0.1; frame++) {
      advanceLens(lens, next, 1 / fps);
    }
    expect(lens.width).toBeGreaterThan(165);
    const remaining = settle(lens, next, fps);
    expect(remaining).toBeGreaterThan(0.3);
    expect(remaining).toBeLessThan(0.5);
  });

  it('keeps a small colour ring bounded under repeated clicks', () => {
    const lens = { ...initial(), center: 24, width: 31 };
    for (const center of [96, 24, 60, 96, 24]) {
      advanceLens(lens, { center, width: 31 }, 0.07);
      expect(lens.width).toBeGreaterThan(24);
      expect(lens.width).toBeLessThan(62);
    }
    expect(settle(lens, { center: 24, width: 31 }, 60)).toBeLessThan(0.65);
  });
});
