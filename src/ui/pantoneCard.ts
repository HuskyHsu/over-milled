import { EvaluationResult } from './scoring';

export interface PantoneCardInput {
  presetName: string;
  targetRgb: [number, number, number];
  mixedRgb: [number, number, number];
  deltaE: number;
  homogeneity: number;
  elapsedSec: number;
  foldCount: number;
  dropCount: number;
  evalResult: EvaluationResult;
  marbleCanvas: HTMLCanvasElement;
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
 * Renders a Pantone-style Share Card onto the target 600x780 Canvas 2D element,
 * featuring the final mixed color swatch, target comparison, embedded mid-mix
 * peak marble snapshot, and score metrics.
 */
export function renderPantoneCard(canvas: HTMLCanvasElement, data: PantoneCardInput): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const W = canvas.width;
  const H = canvas.height;

  // Clean off-white Pantone card stock
  ctx.fillStyle = '#faf8f5';
  ctx.fillRect(0, 0, W, H);

  // Subtle outer border
  ctx.strokeStyle = '#e2ddd5';
  ctx.lineWidth = 4;
  ctx.strokeRect(12, 12, W - 24, H - 24);

  const pad = 36;
  const swatchW = W - pad * 2;
  const swatchH = 340;

  // Main final mixed color swatch
  const mixedHex = rgbToHex(data.mixedRgb);
  const targetHex = rgbToHex(data.targetRgb);
  ctx.fillStyle = mixedHex;
  ctx.fillRect(pad, pad, swatchW, swatchH);

  // Small target color chip in top-right corner of the main swatch
  ctx.fillStyle = '#faf8f5';
  ctx.fillRect(pad + swatchW - 118, pad + 14, 104, 54);
  ctx.fillStyle = targetHex;
  ctx.fillRect(pad + swatchW - 112, pad + 20, 44, 42);
  ctx.fillStyle = '#222';
  ctx.font = 'bold 11px system-ui, sans-serif';
  ctx.fillText('TARGET', pad + swatchW - 62, pad + 37);
  ctx.font = '11px monospace';
  ctx.fillText(targetHex, pad + swatchW - 62, pad + 54);

  // Embedded mid-mix peak marble snapshot inset (bottom-right of swatch)
  const insetSize = 152;
  const insetX = pad + swatchW - insetSize - 16;
  const insetY = pad + swatchH - insetSize - 16;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(insetX - 6, insetY - 6, insetSize + 12, insetSize + 28);
  ctx.drawImage(data.marbleCanvas, insetX, insetY, insetSize, insetSize);
  ctx.fillStyle = '#333';
  ctx.font = 'bold 10px system-ui, sans-serif';
  ctx.fillText('PEAK MARBLE SNAPSHOT', insetX + 12, insetY + insetSize + 15);

  // Pantone typography block
  const infoY = pad + swatchH + 46;
  ctx.fillStyle = '#18181b';
  ctx.font = '900 32px system-ui, -apple-system, sans-serif';
  ctx.fillText('OVER-MILLED!', pad, infoY);

  // Grade pill on the right
  ctx.fillStyle = data.evalResult.grade === 'S+' ? '#ff7b00' : '#2c6e7a';
  ctx.fillRect(W - pad - 92, infoY - 30, 92, 42);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 24px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(data.evalResult.grade, W - pad - 46, infoY - 1);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#52525b';
  ctx.font = '600 18px system-ui, sans-serif';
  ctx.fillText(`${data.presetName}  •  ${mixedHex}`, pad, infoY + 34);

  // Divider
  ctx.strokeStyle = '#e4e0d8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(pad, infoY + 56);
  ctx.lineTo(W - pad, infoY + 56);
  ctx.stroke();

  // Metrics grid
  const mY = infoY + 98;
  const cols = [
    { label: 'SCORE', val: `${data.evalResult.totalScore}/100` },
    { label: 'ΔE00', val: data.deltaE.toFixed(2) },
    { label: 'MIX', val: `${data.homogeneity.toFixed(0)}%` },
    { label: 'TIME', val: `${data.elapsedSec.toFixed(1)}s` },
    { label: 'DROPS', val: `${data.dropCount}` },
    { label: 'FOLDS', val: `${data.foldCount}` },
  ];
  const colW = swatchW / cols.length;
  cols.forEach((c, i) => {
    const cx = pad + i * colW;
    ctx.fillStyle = '#71717a';
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.fillText(c.label, cx, mY);
    ctx.fillStyle = '#18181b';
    ctx.font = '800 22px system-ui, sans-serif';
    ctx.fillText(c.val, cx, mY + 28);
  });

  // Footer
  ctx.fillStyle = '#a1a1aa';
  ctx.font = '12px monospace';
  ctx.fillText('TWO-ROLL SILICONE COMPOUNDING • KUBELKA-MUNK + BEER-LAMBERT', pad, H - 34);
}
