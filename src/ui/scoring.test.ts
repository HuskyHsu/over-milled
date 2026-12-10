import { describe, expect, it } from 'vitest';
import { evaluateBatch } from './scoring';

describe('evaluateBatch', () => {
  it('awards S+ for near-zero ΔE00, high homogeneity, and fast time', () => {
    const res = evaluateBatch(0.9, 97, 32);
    expect(res.grade).toBe('S+');
    expect(res.totalScore).toBeGreaterThanOrEqual(92);
  });

  it('caps grade below 3★ if ΔE00 > 3.0 even when fast and homogeneous', () => {
    const res = evaluateBatch(6.5, 99, 10);
    expect(res.grade).toBe('2★');
  });

  it('gives lower score for slow completion and excessive drops', () => {
    const fast = evaluateBatch(1.2, 96, 30, 2);
    const slow = evaluateBatch(1.2, 96, 125, 2);
    const manyDrops = evaluateBatch(1.2, 96, 30, 9);
    expect(fast.timeScore).toBe(10);
    expect(slow.timeScore).toBe(2);
    expect(fast.dropScore).toBe(10);
    expect(manyDrops.dropScore).toBe(1);
    expect(fast.totalScore).toBeGreaterThan(slow.totalScore);
    expect(fast.totalScore).toBeGreaterThan(manyDrops.totalScore);
  });
});
