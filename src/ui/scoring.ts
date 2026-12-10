export type Grade = 'S+' | '3★' | '2★' | '1★';

export interface EvaluationResult {
  accuracyScore: number;
  homogeneityScore: number;
  timeScore: number;
  dropScore: number;
  totalScore: number;
  grade: Grade;
}

/**
 * Computes final 0-100 score and grade combining ΔE00 (55 pts),
 * 8-layer homogeneity % (25 pts), elapsed time vs 45s par (10 pts),
 * and recipe precision / fewer pigment drops (10 pts).
 * Color accuracy gates prevent S+/3★ if ΔE00 > 3.0.
 */
export function evaluateBatch(
  deltaE: number,
  homogeneityPct: number,
  elapsedSec: number,
  dropCount = 3
): EvaluationResult {
  // 55 pts for color accuracy (<= 1.5 ΔE00 = full 55 pts; >= 25 = 0)
  const deNorm = Math.max(0, Math.min(1, (25 - Math.max(1.5, deltaE)) / (25 - 1.5)));
  const accuracyScore = Math.round(deNorm * 55);

  // 25 pts for 8-layer homogeneity (95%+ = full 25 pts)
  const homNorm = Math.max(0, Math.min(1, homogeneityPct / 95));
  const homogeneityScore = Math.round(homNorm * 25);

  // 10 pts for time efficiency (<= 45s = 10 pts, >= 120s = 2 pts)
  const timeNorm = Math.max(0, Math.min(1, (120 - Math.max(45, elapsedSec)) / (120 - 45)));
  const timeScore = Math.round(2 + timeNorm * 8);

  // 10 pts for fewer adjustments (<= 3 drops = 10 pts, -1.5 pts per extra drop)
  const extraDrops = Math.max(0, dropCount - 3);
  const dropScore = Math.max(0, Math.round(10 - extraDrops * 1.5));

  const totalScore = Math.min(100, accuracyScore + homogeneityScore + timeScore + dropScore);

  let grade: Grade = '1★';
  if (totalScore >= 92 && deltaE <= 1.5) {
    grade = 'S+';
  } else if (totalScore >= 80 && deltaE <= 3.0) {
    grade = '3★';
  } else if (totalScore >= 60) {
    grade = '2★';
  }

  return {
    accuracyScore,
    homogeneityScore,
    timeScore,
    dropScore,
    totalScore,
    grade,
  };
}
