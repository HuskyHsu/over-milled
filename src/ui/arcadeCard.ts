import { ClearedStageRecord } from './arcadeMode';

export interface ArcadeCardInput {
  totalScore: number;
  stagesCleared: number;
  maxCombo: number;
  clearedStages: ClearedStageRecord[];
}

function rgbToHex(rgb: [number, number, number]): string {
  return (
    '#' +
    rgb
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

/**
 * Renders a downloadable 600x780 Arcade Run Summary Share Card onto Canvas 2D.
 */
export function renderArcadeCard(canvas: HTMLCanvasElement, data: ArcadeCardInput): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const W = canvas.width;
  const H = canvas.height;

  // Clean off-white card stock
  ctx.fillStyle = '#faf8f5';
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = '#e2ddd5';
  ctx.lineWidth = 4;
  ctx.strokeRect(12, 12, W - 24, H - 24);

  // Header banner
  const pad = 36;
  ctx.fillStyle = '#18181b';
  ctx.fillRect(pad, pad, W - pad * 2, 150);

  ctx.fillStyle = '#facc15';
  ctx.font = '800 13px system-ui, sans-serif';
  ctx.fillText('OVER-MILLED! • ARCADE RUN SUMMARY', pad + 24, pad + 34);

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 54px system-ui, sans-serif';
  ctx.fillText(`${data.totalScore.toLocaleString()} PTS`, pad + 24, pad + 96);

  ctx.fillStyle = '#a1a1aa';
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.fillText(
    `STAGES CLEARED: ${data.stagesCleared}   •   MAX COMBO: ${data.maxCombo.toFixed(2)}x`,
    pad + 24,
    pad + 128
  );

  // Section title
  const gridTop = pad + 186;
  ctx.fillStyle = '#3f3f46';
  ctx.font = '800 13px system-ui, sans-serif';
  ctx.fillText('BATCH SWATCHES', pad, gridTop);

  // Swatch grid (up to 12 most recent/first cleared stages)
  const cols = 3;
  const gap = 14;
  const cardW = (W - pad * 2 - gap * (cols - 1)) / cols;
  const cardH = 108;
  const items = data.clearedStages.slice(0, 12);

  if (items.length === 0) {
    ctx.fillStyle = '#f4f1ea';
    ctx.fillRect(pad, gridTop + 18, W - pad * 2, 120);
    ctx.fillStyle = '#71717a';
    ctx.font = '600 15px system-ui, sans-serif';
    ctx.fillText('NO STAGES CLEARED THIS RUN — TRY AGAIN!', pad + 90, gridTop + 84);
  } else {
    items.forEach((item, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const x = pad + col * (cardW + gap);
      const y = gridTop + 16 + row * (cardH + gap);

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, cardW, cardH);
      ctx.strokeStyle = '#e4e4e7';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x, y, cardW, cardH);

      // Mixed main swatch + target corner chip
      ctx.fillStyle = rgbToHex(item.mixedRgb);
      ctx.fillRect(x + 8, y + 8, cardW - 16, 56);
      ctx.fillStyle = rgbToHex(item.targetRgb);
      ctx.fillRect(x + cardW - 34, y + 12, 22, 22);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + cardW - 34, y + 12, 22, 22);

      ctx.fillStyle = '#18181b';
      ctx.font = '800 12px system-ui, sans-serif';
      ctx.fillText(`STAGE ${item.stage}`, x + 10, y + 82);

      ctx.fillStyle = item.earlyClear ? '#16a34a' : '#d97706';
      ctx.font = '700 12px monospace';
      ctx.fillText(`+${item.pointsEarned}`, x + 10, y + 98);
    });
  }

  // Footer
  ctx.fillStyle = '#71717a';
  ctx.font = '600 12px system-ui, sans-serif';
  ctx.fillText('OVER-MILLED! 3D SILICONE COMPOUNDING ARCADE', pad, H - 30);
}
