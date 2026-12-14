import { describe, expect, it } from 'vitest';
import {
  createInitialArcadeRun,
  getStageConfig,
  getStageTimeLimit,
  resolveStageOutcome,
} from './arcadeMode';
import { evaluateBatch } from './scoring';

describe('arcadeMode', () => {
  it('scales difficulty thresholds across stages', () => {
    const s1 = getStageConfig(1);
    const s3 = getStageConfig(3);
    const s6 = getStageConfig(6);
    const s9 = getStageConfig(9);

    expect(s1.maxDeltaE).toBeGreaterThan(s3.maxDeltaE);
    expect(s3.maxDeltaE).toBeGreaterThan(s6.maxDeltaE);
    expect(s6.maxDeltaE).toBeGreaterThan(s9.maxDeltaE);
    expect(s9.minPassScore).toBeGreaterThan(s1.minPassScore);
  });

  it('caps time bank carryover and stage time limit', () => {
    expect(getStageTimeLimit(1, 0)).toBe(25);
    expect(getStageTimeLimit(2, 10)).toBe(35);
    expect(getStageTimeLimit(2, 20)).toBe(35);
  });

  it('awards speed bonus, combo increment, and banked time on early clear', () => {
    const state = createInitialArcadeRun();
    const evalRes = evaluateBatch(1.5, 95, 10, 2);
    const outcome = resolveStageOutcome(state, evalRes, 12, false);

    expect(outcome.passed).toBe(true);
    expect(outcome.earlyClear).toBe(true);
    expect(outcome.speedBonus).toBe(180);
    expect(outcome.nextBankedSec).toBe(6);
    expect(outcome.nextCombo).toBe(1.25);
    expect(outcome.pointsEarned).toBe(evalRes.totalScore * 3 + 180);
  });

  it('allows advancing on timeout if score meets stage gate, but resets combo & bank', () => {
    const state = { ...createInitialArcadeRun(), stage: 2, combo: 1.75, bankedSec: 5 };
    const passEval = evaluateBatch(4.5, 86, 25, 4); // >= 55 pts
    const outcome = resolveStageOutcome(state, passEval, 0, true);

    expect(outcome.passed).toBe(true);
    expect(outcome.earlyClear).toBe(false);
    expect(outcome.nextCombo).toBe(1.0);
    expect(outcome.nextBankedSec).toBe(0);
  });

  it('fails run on timeout if score is below stage pass gate', () => {
    const state = { ...createInitialArcadeRun(), stage: 5 };
    const weakEval = evaluateBatch(18.0, 50, 25, 6);
    const outcome = resolveStageOutcome(state, weakEval, 0, true);

    expect(outcome.passed).toBe(false);
    expect(outcome.pointsEarned).toBe(0);
  });
});
