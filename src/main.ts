import './style.css';
import { WasmMillBridge } from './wasm/bridge';
import { MillScene } from './render/millScene';
import { SynthAudio } from './audio/synthAudio';
import { evaluateBatch } from './ui/scoring';
import { renderPantoneCard } from './ui/pantoneCard';

async function bootstrap() {
  const canvas = document.getElementById('mill-canvas') as HTMLCanvasElement;
  const presetNameEl = document.getElementById('preset-name')!;
  const targetSwatchEl = document.getElementById('target-swatch')!;
  const mixedSwatchBoxEl = document.getElementById('mixed-swatch-box')!;
  const mixedSwatchEl = document.getElementById('mixed-swatch')!;
  const metricDeEl = document.getElementById('metric-de')!;
  const metricHomogEl = document.getElementById('metric-homog')!;
  const metricTimeEl = document.getElementById('metric-time')!;
  const statusToastEl = document.getElementById('status-toast')!;
  const deltaToastEl = document.getElementById('delta-toast')!;
  const sliceBadgeEl = document.getElementById('slice-badge')!;
  const pigmentLogEl = document.getElementById('pigment-log')!;

  const btnRoll = document.getElementById('btn-roll')!;
  const btnScraper = document.getElementById('btn-scraper')!;
  const btnTurbo = document.getElementById('btn-turbo')!;
  const btnRestart = document.getElementById('btn-restart')!;
  const btnFinish = document.getElementById('btn-finish')!;
  const btnNextTarget = document.getElementById('btn-next-target')!;

  const finishModal = document.getElementById('finish-modal')!;
  const pantoneCanvas = document.getElementById('pantone-canvas') as HTMLCanvasElement;
  const resultGradeEl = document.getElementById('result-grade')!;
  const resultTitleEl = document.getElementById('result-title')!;
  const resultSubEl = document.getElementById('result-sub')!;
  const btnDownloadCard = document.getElementById('btn-download-card')!;
  const btnPlayAgain = document.getElementById('btn-play-again')!;

  let currentPreset = 0;
  let customTargetLabel = '';
  let scraperEnabled = false;
  let turboActive = false;
  let isFinished = false;
  let elapsedSec = 0;
  let metricsAccum = 0;
  let peakContrast = 0;
  let lastSnapshotTime = 0;
  let autoFinishHold = 0;
  let hasAddedPigment = false;
  let deltaToastTimer: number | null = null;
  const pigmentLog: { pid: number; grams: number }[] = [];

  const LOG_META = [
    { label: 'C', name: 'CYAN', hex: '#00a8e8' },
    { label: 'M', name: 'MAGENTA', hex: '#e6007e' },
    { label: 'Y', name: 'YELLOW', hex: '#ffd400' },
    { label: 'K', name: 'BLACK', hex: '#222226' },
    { label: 'W', name: 'WHITE', hex: '#f8f9fa' },
  ];

  const showDeltaToast = (text: string) => {
    deltaToastEl.textContent = text;
    deltaToastEl.classList.remove('hidden');
    // Restart CSS keyframe animation cleanly
    deltaToastEl.style.animation = 'none';
    void deltaToastEl.offsetWidth;
    deltaToastEl.style.animation = '';
    if (deltaToastTimer !== null) window.clearTimeout(deltaToastTimer);
    deltaToastTimer = window.setTimeout(() => {
      deltaToastEl.classList.add('hidden');
    }, 950);
  };

  const renderPigmentLog = () => {
    if (pigmentLog.length === 0) {
      pigmentLogEl.innerHTML = '';
      return;
    }

    const totals = [0, 0, 0, 0, 0];
    let grandTotal = 0;
    for (const entry of pigmentLog) {
      totals[entry.pid] += entry.grams;
      grandTotal += entry.grams;
    }

    const summaryItems = totals
      .map((g, pid) =>
        g > 0
          ? `<span class="log-sum-item"><i class="log-dot" style="background:${LOG_META[pid].hex}"></i>${LOG_META[pid].label} ${g}g</span>`
          : ''
      )
      .filter(Boolean)
      .join('');

    const summaryHtml = `
      <div class="log-summary">
        <div class="log-sum-title">TOTAL ${grandTotal}g (${pigmentLog.length})</div>
        <div class="log-sum-row">${summaryItems}</div>
      </div>
    `;

    const entriesHtml = pigmentLog
      .slice()
      .reverse()
      .map(
        (entry) =>
          `<span class="log-chip"><i class="log-dot" style="background:${LOG_META[entry.pid].hex}"></i>${LOG_META[entry.pid].label} ${entry.grams}g</span>`
      )
      .join('');

    pigmentLogEl.innerHTML = summaryHtml + entriesHtml;
  };

  const bridge = await WasmMillBridge.create(currentPreset);
  const millScene = new MillScene(canvas, bridge);
  const audio = new SynthAudio();

  const unlockAudioOnce = () => audio.unlock();
  window.addEventListener('pointerdown', unlockAudioOnce, { once: true });

  const syncTargetUI = () => {
    const e = bridge.engine;
    const hex =
      '#' +
      [e.target_r(), e.target_g(), e.target_b()]
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
    presetNameEl.textContent = customTargetLabel || e.preset_name(currentPreset);
    targetSwatchEl.style.backgroundColor = hex;
  };

  const resetBatch = (presetIdx: number, randomize = false) => {
    currentPreset = presetIdx % bridge.engine.preset_count();
    bridge.engine.reset(currentPreset);
    if (randomize) {
      const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
      bridge.engine.randomize_target(seed);
      const e = bridge.engine;
      const hex =
        '#' +
        [e.target_r(), e.target_g(), e.target_b()]
          .map((v) => v.toString(16).padStart(2, '0'))
          .join('')
          .toUpperCase();
      customTargetLabel = `Custom ${hex}`;
    } else {
      customTargetLabel = '';
    }
    millScene.resetSnapshot();
    elapsedSec = 0;
    peakContrast = 0;
    autoFinishHold = 0;
    hasAddedPigment = false;
    pigmentLog.length = 0;
    renderPigmentLog();
    isFinished = false;
    turboActive = false;
    btnTurbo.classList.remove('active');
    mixedSwatchBoxEl.classList.add('hidden');
    sliceBadgeEl.classList.add('hidden');
    statusToastEl.classList.add('hidden');
    deltaToastEl.classList.add('hidden');
    finishModal.classList.add('hidden');
    syncTargetUI();
  };

  const finishAndEvaluate = () => {
    if (isFinished) return;
    isFinished = true;
    statusToastEl.classList.add('hidden');

    bridge.engine.refresh_metrics();
    const e = bridge.engine;
    const deltaE = e.delta_e();
    const homog = e.homogeneity();
    const evalRes = evaluateBatch(deltaE, homog, elapsedSec, pigmentLog.length);

    audio.playFinishChime();

    const marbleCanvas = millScene.extractMarbleCanvas();
    renderPantoneCard(pantoneCanvas, {
      presetName: customTargetLabel || e.preset_name(currentPreset),
      targetRgb: [e.target_r(), e.target_g(), e.target_b()],
      mixedRgb: [e.avg_r(), e.avg_g(), e.avg_b()],
      deltaE,
      homogeneity: homog,
      elapsedSec,
      foldCount: e.fold_count(),
      dropCount: pigmentLog.length,
      evalResult: evalRes,
      marbleCanvas,
    });

    resultGradeEl.textContent = evalRes.grade;
    resultTitleEl.textContent = deltaE <= 2.2 ? 'PERFECT MATCH!' : deltaE <= 3.5 ? 'GREAT MATCH!' : 'BATCH COMPLETE';
    resultSubEl.textContent = `SCORE ${evalRes.totalScore} / 100  •  ΔE ${deltaE.toFixed(2)}`;
    finishModal.classList.remove('hidden');
  };

  // Turbo hold (button + Spacebar) for 2.5x milling speed
  const setTurbo = (active: boolean) => {
    turboActive = active && !isFinished;
    btnTurbo.classList.toggle('active', turboActive);
  };
  btnTurbo.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    audio.unlock();
    setTurbo(true);
  });
  window.addEventListener('pointerup', () => setTurbo(false));
  window.addEventListener('pointercancel', () => setTurbo(false));
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !e.repeat && document.activeElement?.tagName !== 'BUTTON') {
      e.preventDefault();
      audio.unlock();
      setTurbo(true);
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') setTurbo(false);
  });

  // Live slice weight badge while dragging across pigment bar
  millScene.onSlicePreview = (info) => {
    if (!info || isFinished) {
      sliceBadgeEl.classList.add('hidden');
      return;
    }
    const meta = LOG_META[info.pid] ?? LOG_META[0];
    sliceBadgeEl.textContent = `${meta.name} · ${info.grams}g`;
    sliceBadgeEl.style.left = `${info.clientX}px`;
    sliceBadgeEl.style.top = `${info.clientY}px`;
    sliceBadgeEl.classList.remove('hidden');
  };

  // Scraper mode toggle
  btnScraper.addEventListener('click', () => {
    scraperEnabled = !scraperEnabled;
    btnScraper.setAttribute('aria-pressed', String(scraperEnabled));
    millScene.setScraperMode(scraperEnabled);
  });

  // Top 3D pigment rack hover/tap pull-out callback
  millScene.onSelectPigment = () => {
    if (isFinished) return;
    audio.unlock();
    scraperEnabled = false;
    btnScraper.setAttribute('aria-pressed', 'false');
  };

  // Chop & drop the sliced pigment chunk onto the roller
  millScene.onChopPigment = (pid, grams) => {
    if (isFinished) return;
    audio.unlock();
    const uNorm = bridge.engine.cut_and_drop_pigment(pid, grams);
    millScene.spawnFallingBlock(pid, uNorm, grams);
    audio.playScraperSlice();
    setTimeout(() => audio.playPigmentDrop(grams), 120);
    hasAddedPigment = true;
    autoFinishHold = 0;
    pigmentLog.push({ pid, grams });
    renderPigmentLog();
    const meta = LOG_META[pid] ?? LOG_META[0];
    showDeltaToast(`+${meta.label} ${grams}g`);
  };

  // Swiss-roll 90-degree vertical re-feed button (progressive roll-up -> 90° rotate -> nip feed)
  btnRoll.addEventListener('click', () => {
    if (isFinished || millScene.isRolling()) return;
    audio.unlock();
    audio.playScraperSlice();
    bridge.engine.refresh_metrics();
    const preHomog = bridge.engine.homogeneity();
    millScene.triggerRollAndRefeed(
      (frac) => bridge.engine.set_peel_progress(frac),
      () => {
        bridge.engine.feed_roll_90();
        bridge.engine.refresh_metrics();
        const gain = Math.round(bridge.engine.homogeneity() - preHomog);
        audio.playPigmentDrop(22);
        audio.playFoldSuccess();
        showDeltaToast(gain > 0 ? `ROLLED! MIX +${gain}%` : 'ROLLED 90°');
        autoFinishHold = 0;
      },
      (delta) => bridge.engine.feed_roll_increment(delta)
    );
    bridge.engine.begin_peel_roll();
  });

  // Scraper fold-back callback (fires on release after peeling from edge)
  millScene.onSliceCut = ({ u1, v1 }) => {
    if (isFinished) return;
    audio.unlock();
    bridge.engine.refresh_metrics();
    const preHomog = bridge.engine.homogeneity();
    bridge.engine.finish_fold_cut(u1, v1);
    bridge.engine.refresh_metrics();
    const gain = Math.round(bridge.engine.homogeneity() - preHomog);
    audio.playScraperSlice();
    audio.playFoldSuccess();
    showDeltaToast(gain > 0 ? `FOLD! MIX +${gain}%` : 'FOLDED!');
    autoFinishHold = 0;
  };

  btnRestart.addEventListener('click', () => resetBatch(currentPreset, Boolean(customTargetLabel)));
  btnNextTarget.addEventListener('click', () => resetBatch(currentPreset + 1, true));
  btnFinish.addEventListener('click', finishAndEvaluate);
  btnPlayAgain.addEventListener('click', () => resetBatch(currentPreset + 1, true));

  btnDownloadCard.addEventListener('click', () => {
    const link = document.createElement('a');
    link.download = `over-milled-${bridge.engine.preset_name(currentPreset).toLowerCase().replace(/\s+/g, '-')}.png`;
    link.href = pantoneCanvas.toDataURL('image/png');
    link.click();
  });

  resetBatch(0, true);

  let lastTime = performance.now();
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    if (!isFinished) {
      elapsedSec += dt;
      const slowFactor = turboActive ? 2.5 : 1.0;
      bridge.engine.step(dt, slowFactor);

      // Update audio modulation using Rust-computed bank average
      audio.updateMillModulation(bridge.engine.bank_avg(), slowFactor);

      // 8 Hz strided metrics polling (ΔE00, homogeneity %, peak-marble trigger)
      metricsAccum += dt;
      if (metricsAccum >= 0.125) {
        metricsAccum = 0;
        bridge.engine.refresh_metrics();
        const e = bridge.engine;
        const de = e.delta_e();
        const homog = e.homogeneity();
        const contrast = e.surface_contrast();

        metricDeEl.textContent = de.toFixed(1);
        metricDeEl.style.color = de <= 3.5 ? '#16a34a' : de <= 7.0 ? '#d97706' : '';
        metricHomogEl.textContent = `${Math.round(homog)}%`;
        metricTimeEl.textContent = `${Math.floor(elapsedSec)}s`;

        // Reveal MIXED confirmation swatch only after silicone is genuinely homogenized (>= 88%)
        if (hasAddedPigment && homog >= 88.0) {
          mixedSwatchEl.style.backgroundColor = `rgb(${e.avg_r()}, ${e.avg_g()}, ${e.avg_b()})`;
          mixedSwatchBoxEl.classList.remove('hidden');
        } else {
          mixedSwatchBoxEl.classList.add('hidden');
        }

        // Offscreen peak-marble snapshot (throttled >= 0.5s, zero GPU stall)
        if (hasAddedPigment && contrast > peakContrast * 0.92 && now - lastSnapshotTime > 500) {
          if (contrast > peakContrast) peakContrast = contrast;
          lastSnapshotTime = now;
          millScene.capturePeakMarble();
        }

        // Smart Auto-Finish: ΔE00 <= 3.5 AND Homogeneity >= 90% held for 0.8s
        if (hasAddedPigment && de <= 3.5 && homog >= 90.0) {
          autoFinishHold += 0.125;
          statusToastEl.textContent = 'TARGET MATCHED! AUTO-FINISHING...';
          statusToastEl.classList.remove('hidden');
          if (autoFinishHold >= 0.8) {
            finishAndEvaluate();
          }
        } else {
          autoFinishHold = 0;
          statusToastEl.classList.add('hidden');
        }
      }
    }

    millScene.syncAndRender(dt, !isFinished);
  };

  requestAnimationFrame(loop);
}

bootstrap();
