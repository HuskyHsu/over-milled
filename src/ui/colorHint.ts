export function computeColorHint(
  avgRgb: [number, number, number],
  targetRgb: [number, number, number],
  deltaE: number
): string {
  if (deltaE <= 3.5) {
    return 'ON TARGET!';
  }

  // Subtractive CMY deficits:
  // If current R is much higher than target R, we need Cyan (+C) to absorb Red.
  // If current G is much higher than target G, we need Magenta (+M) to absorb Green.
  // If current B is much higher than target B, we need Yellow (+Y) to absorb Blue.
  const dC = avgRgb[0] - targetRgb[0];
  const dM = avgRgb[1] - targetRgb[1];
  const dY = avgRgb[2] - targetRgb[2];

  const cues: string[] = [];
  const channels: { label: string; val: number }[] = [
    { label: '+C', val: dC },
    { label: '+M', val: dM },
    { label: '+Y', val: dY },
  ].sort((a, b) => b.val - a.val);

  if (channels[0].val > 18) {
    cues.push(channels[0].label);
  }
  if (channels[1].val > 28) {
    cues.push(channels[1].label);
  }

  const avgLum = 0.2126 * avgRgb[0] + 0.7152 * avgRgb[1] + 0.0722 * avgRgb[2];
  const targetLum = 0.2126 * targetRgb[0] + 0.7152 * targetRgb[1] + 0.0722 * targetRgb[2];
  const lumDiff = avgLum - targetLum;

  if (lumDiff > 26 && cues.length === 0) {
    cues.push('DARKER');
  } else if (lumDiff < -20) {
    cues.push('+WHITE');
  }

  if (cues.length === 0) {
    return 'KEEP MIXING';
  }
  return cues.join(' · ');
}
