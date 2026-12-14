import { describe, expect, it } from 'vitest';
import { computeColorHint } from './colorHint';

describe('computeColorHint', () => {
  it('returns ON TARGET! when deltaE <= 3.5', () => {
    expect(computeColorHint([200, 100, 50], [198, 101, 51], 2.1)).toBe('ON TARGET!');
  });

  it('suggests +C when red is much higher than target', () => {
    expect(computeColorHint([230, 180, 180], [80, 180, 180], 25)).toContain('+C');
  });

  it('suggests +WHITE when mixed color is too dark', () => {
    expect(computeColorHint([40, 40, 40], [210, 210, 210], 40)).toContain('+WHITE');
  });
});
