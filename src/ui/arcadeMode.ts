import { EvaluationResult } from './scoring';

export interface StageConfig {
  stage: number;
  maxDeltaE: number;
  minHomog: number;
  minPassScore: number;
  baseTimeSec: number;
  label: string;
}

export interface ClearedStageRecord {
  stage: number;
  targetRgb: [number, number, number];
  mixedRgb: [number, number, number];
  score: number;
  pointsEarned: number;
  earlyClear: boolean;
}

export interface ArcadeRunState {
  stage: number;
  totalScore: number;
  combo: number;
  maxCombo: number;
  bankedSec: number;
  clearedStages: ClearedStageRecord[];
}

export interface StageOutcome {
  passed: boolean;
  earlyClear: boolean;
  pointsEarned: number;
  speedBonus: number;
  nextBankedSec: number;
  nextStageTimeSec: number;
  nextCombo: number;
  config: StageConfig;
}

export const MAX_STAGE_TIME_SEC = 35;
export const MAX_BANKED_SEC = 10;

export function getStageConfig(stage: number): StageConfig {
  if (stage <= 2) {
    return {
      stage,
      maxDeltaE: 4.0,
      minHomog: 90,
      minPassScore: 55,
      baseTimeSec: 25,
      label: 'WARMUP',
    };
  }
  if (stage <= 4) {
    return {
      stage,
      maxDeltaE: 3.4,
      minHomog: 91,
      minPassScore: 62,
      baseTimeSec: 25,
      label: 'STANDARD',
    };
  }
  if (stage <= 7) {
    return {
      stage,
      maxDeltaE: 2.9,
      minHomog: 92,
      minPassScore: 70,
      baseTimeSec: 25,
      label: 'PRO',
    };
  }
  return {
    stage,
    maxDeltaE: 2.4,
    minHomog: 93,
    minPassScore: 75,
    baseTimeSec: 22,
    label: 'MASTER',
  };
}

export function createInitialArcadeRun(): ArcadeRunState {
  return {
    stage: 1,
    totalScore: 0,
    combo: 1.0,
    maxCombo: 1.0,
    bankedSec: 0,
    clearedStages: [],
  };
}

export function getStageTimeLimit(stage: number, bankedSec: number): number {
  const cfg = getStageConfig(stage);
  return Math.min(MAX_STAGE_TIME_SEC, cfg.baseTimeSec + Math.max(0, bankedSec));
}

export function resolveStageOutcome(
  state: ArcadeRunState,
  evalResult: EvaluationResult,
  remainingSec: number,
  isTimeout: boolean
): StageOutcome {
  const config = getStageConfig(state.stage);
  const clampedRem = Math.max(0, remainingSec);

  if (!isTimeout) {
    // Early clear (auto-finish threshold met or manual finish above pass gate)
    const passed = evalResult.totalScore >= config.minPassScore || clampedRem > 0;
    const speedBonus = Math.round(clampedRem * 15);
    const pointsEarned = Math.round((evalResult.totalScore * 3 + speedBonus) * state.combo);
    const nextBankedSec = Math.min(MAX_BANKED_SEC, Math.round(clampedRem * 0.5));
    const nextCombo = Math.min(2.5, Number((state.combo + 0.25).toFixed(2)));
    const nextStageTimeSec = getStageTimeLimit(state.stage + 1, nextBankedSec);

    return {
      passed,
      earlyClear: true,
      pointsEarned,
      speedBonus,
      nextBankedSec,
      nextStageTimeSec,
      nextCombo,
      config,
    };
  }

  // Timeout forced evaluation
  const passed = evalResult.totalScore >= config.minPassScore;
  const pointsEarned = passed ? evalResult.totalScore * 2 : 0;
  const nextStageTimeSec = getStageTimeLimit(state.stage + 1, 0);

  return {
    passed,
    earlyClear: false,
    pointsEarned,
    speedBonus: 0,
    nextBankedSec: 0,
    nextStageTimeSec,
    nextCombo: 1.0,
    config,
  };
}
