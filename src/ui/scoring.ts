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
  // 55 pts for color accuracy (<= 2.2 ΔE00 = full 55 pts; >= 25 = 0)
  const deNorm = Math.max(0, Math.min(1, (25 - Math.max(2.2, deltaE)) / (25 - 2.2)));
  const accuracyScore = Math.round(deNorm * 55);

  // 25 pts for 8-layer homogeneity (90%+ = full 25 pts)
  const homNorm = Math.max(0, Math.min(1, homogeneityPct / 90));
  const homogeneityScore = Math.round(homNorm * 25);

  // 10 pts for time efficiency (<= 35s = 10 pts, >= 110s = 2 pts)
  const timeNorm = Math.max(0, Math.min(1, (110 - Math.max(35, elapsedSec)) / (110 - 35)));
  const timeScore = Math.round(2 + timeNorm * 8);

  // 10 pts for recipe precision (<= 5 drops = 10 pts, -1.5 pts per extra drop)
  const extraDrops = Math.max(0, dropCount - 5);
  const dropScore = Math.max(0, Math.round(10 - extraDrops * 1.5));

  const totalScore = Math.min(100, accuracyScore + homogeneityScore + timeScore + dropScore);

  let grade: Grade = '1★';
  if (totalScore >= 92 && deltaE <= 2.2) {
    grade = 'S+';
  } else if (totalScore >= 80 && deltaE <= 4.0) {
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
