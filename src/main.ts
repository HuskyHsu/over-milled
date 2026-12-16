import './style.css';
import { WasmMillBridge } from './wasm/bridge';
import { MillScene } from './render/millScene';
import { SynthAudio } from './audio/synthAudio';
import { evaluateBatch } from './ui/scoring';
import { renderPantoneCard } from './ui/pantoneCard';
import {
  ArcadeRunState,
  createInitialArcadeRun,
  getStageConfig,
  getStageTimeLimit,
  resolveStageOutcome,
} from './ui/arcadeMode';
import { computeColorHint } from './ui/colorHint';
import { renderArcadeCard } from './ui/arcadeCard';
import { initMobileViewport } from './ui/mobileViewport';

async function bootstrap() {
  const canvas = document.getElementById('mill-canvas') as HTMLCanvasElement;
  const presetNameEl = document.getElementById('preset-name')!;
  const targetSwatchEl = document.getElementById('target-swatch')!;
  const mixedSwatchBoxEl = document.getElementById('mixed-swatch-box')!;
  const mixedSwatchEl = document.getElementById('mixed-swatch')!;
  const metricDeEl = document.getElementById('metric-de')!;
  const metricHomogEl = document.getElementById('metric-homog')!;
  const mixProgressFillEl = document.getElementById('mix-progress-fill') as HTMLElement | null;
  const timePillEl = document.getElementById('time-pill')!;
  const metricTimeLabelEl = document.getElementById('metric-time-label')!;
  const metricTimeEl = document.getElementById('metric-time')!;
  const metricHintEl = document.getElementById('metric-hint')!;
  const statusToastEl = document.getElementById('status-toast')!;
  const deltaToastEl = document.getElementById('delta-toast')!;
  const sliceBadgeEl = document.getElementById('slice-badge')!;
  const pigmentLogEl = document.getElementById('pigment-log')!;
  const targetCardEl = document.querySelector('.target-card') as HTMLElement;

  const stageIntroBannerEl = document.getElementById('stage-intro-banner')!;
  const introKickerEl = document.getElementById('intro-kicker')!;
  const introSwatchEl = document.getElementById('intro-swatch')!;
  const introTitleEl = document.getElementById('intro-title')!;
  const introGoalEl = document.getElementById('intro-goal')!;
  const btnDismissIntro = document.getElementById('btn-dismiss-intro')!;

  const clearBannerEl = document.getElementById('clear-banner')!;
  const clearKickerEl = document.getElementById('clear-kicker')!;
  const clearTitleEl = document.getElementById('clear-title')!;
  const clearTargetSwatchEl = document.getElementById('clear-target-swatch')!;
  const clearMixedSwatchEl = document.getElementById('clear-mixed-swatch')!;
  const clearTargetHexEl = document.getElementById('clear-target-hex')!;
  const clearMixedHexEl = document.getElementById('clear-mixed-hex')!;
  const clearScoreNumEl = document.getElementById('clear-score-num')!;
  const clearScoreMetaEl = document.getElementById('clear-score-meta')!;
  const clearStatsEl = document.getElementById('clear-stats')!;
  const btnNextStage = document.getElementById('btn-next-stage')!;

  const btnModeToggle = document.getElementById('btn-mode-toggle')!;
  const btnCheatToggle = document.getElementById('btn-cheat-toggle')!;
  const btnFullscreen = document.getElementById('btn-fullscreen')!;
  const mobileLaunchOverlay = document.getElementById('mobile-launch-overlay')!;
  const btnMobileStart = document.getElementById('btn-mobile-start')!;
  const btnMobileDismiss = document.getElementById('btn-mobile-dismiss')!;
  const arcadeBarEl = document.getElementById('arcade-bar')!;
  const arcStageEl = document.getElementById('arc-stage')!;
  const arcScoreEl = document.getElementById('arc-score')!;
  const arcComboEl = document.getElementById('arc-combo')!;
  const arcBankEl = document.getElementById('arc-bank')!;
  const cheatBannerEl = document.getElementById('cheat-banner')!;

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
  let gameMode: 'arcade' | 'zen' = 'arcade';
  let cheatEnabled = false;
  let arcadeState: ArcadeRunState = createInitialArcadeRun();
  let stageTimeLimit = getStageTimeLimit(1, 0);
  let stageRemainingSec = stageTimeLimit;
  let stageTransitioning = false;
  let stageTransitionTimer: number | null = null;
  let scraperEnabled = false;
  let turboActive = false;
  let isFinished = false;
  let elapsedSec = 0;
  let metricsAccum = 0;
  let peakContrast = 0;
  let lastSnapshotTime = 0;
  let autoFinishHold = 0;
  let wasLockingTarget = false;
  let hasAddedPigment = false;
  let deltaToastTimer: number | null = null;
  let introBannerTimer: number | null = null;
  let introFadeTimer: number | null = null;
  let zenFinishTimer: number | null = null;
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

  const dismissIntroBanner = () => {
    if (introBannerTimer !== null) {
      window.clearTimeout(introBannerTimer);
      introBannerTimer = null;
    }
    if (stageIntroBannerEl.classList.contains('hidden')) return;
    stageIntroBannerEl.classList.add('is-fading');
    if (introFadeTimer !== null) window.clearTimeout(introFadeTimer);
    introFadeTimer = window.setTimeout(() => {
      stageIntroBannerEl.classList.add('hidden');
      stageIntroBannerEl.classList.remove('is-fading');
    }, 280);
  };

  const showIntroBanner = (hex: string, label: string) => {
    if (introBannerTimer !== null) window.clearTimeout(introBannerTimer);
    if (introFadeTimer !== null) window.clearTimeout(introFadeTimer);

    introSwatchEl.style.backgroundColor = hex;
    if (gameMode === 'arcade') {
      const cfg = getStageConfig(arcadeState.stage);
      const bankNote = arcadeState.bankedSec > 0 ? ` (+${arcadeState.bankedSec}s BANK)` : '';
      introKickerEl.textContent = `STAGE ${arcadeState.stage} · ${cfg.label}`;
      introTitleEl.textContent = `TARGET ${hex}`;
      introGoalEl.textContent = `ΔE ≤ ${cfg.maxDeltaE} · MIX ≥ ${cfg.minHomog}% · ${stageTimeLimit}s${bankNote}`;
      btnDismissIntro.textContent = 'GOT IT · DROP PIGMENT TO START TIMER';
    } else {
      introKickerEl.textContent = 'ZEN BATCH';
      introTitleEl.textContent = label;
      introGoalEl.textContent = 'TARGET ΔE ≤ 3.5 · MIX ≥ 90% · NO TIMER';
      btnDismissIntro.textContent = 'GOT IT · START MIXING →';
    }

    stageIntroBannerEl.classList.remove('hidden', 'is-fading');
    stageIntroBannerEl.style.animation = 'none';
    void stageIntroBannerEl.offsetWidth;
    stageIntroBannerEl.style.animation = '';
  };

  const rgbToHex = (rgb: [number, number, number]) =>
    '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();

  const showClearBanner = (
    kicker: string,
    title: string,
    compare: {
      targetRgb: [number, number, number];
      mixedRgb: [number, number, number];
      score: number;
      deltaE: number;
      homog: number;
    },
    chips: { text: string; tone?: 'gold' | 'green' }[],
    showNextBtn = true
  ) => {
    const targetHex = rgbToHex(compare.targetRgb);
    const mixedHex = rgbToHex(compare.mixedRgb);
    clearKickerEl.textContent = kicker;
    clearTitleEl.textContent = title;
    clearTargetSwatchEl.style.backgroundColor = targetHex;
    clearMixedSwatchEl.style.backgroundColor = mixedHex;
    clearTargetHexEl.textContent = targetHex;
    clearMixedHexEl.textContent = mixedHex;
    clearScoreNumEl.textContent = String(compare.score);
    clearScoreMetaEl.textContent = `ΔE ${compare.deltaE.toFixed(1)} · MIX ${Math.round(compare.homog)}%`;
    clearStatsEl.innerHTML = chips
      .map((c) => `<span class="clear-chip${c.tone ? ` ${c.tone}` : ''}">${c.text}</span>`)
      .join('');
    btnNextStage.classList.toggle('hidden', !showNextBtn);
    clearBannerEl.classList.remove('hidden');
    clearBannerEl.style.animation = 'none';
    void clearBannerEl.offsetWidth;
    clearBannerEl.style.animation = '';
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

  initMobileViewport({
    btnFullscreen,
    overlay: mobileLaunchOverlay,
    btnStart: btnMobileStart,
    btnDismiss: btnMobileDismiss,
    onUnlockAudio: unlockAudioOnce,
    onEnableSensors: () => millScene.enableSensorParallax(),
  });

  const syncCheatUI = () => {
    if (!cheatEnabled) {
      cheatBannerEl.classList.add('hidden');
      return;
    }
    const e = bridge.engine;
    const parts: string[] = [];
    for (let pid = 0; pid < LOG_META.length; pid++) {
      const g = Math.round(e.target_recipe_gram(pid));
      if (g > 0) parts.push(`${LOG_META[pid].label} ${g}g`);
    }
    cheatBannerEl.textContent = parts.length > 0 ? `ANSWER: ${parts.join(' · ')}` : 'ANSWER: BASE';
    cheatBannerEl.classList.remove('hidden');
  };

  const syncArcadeHUD = () => {
    const isArcade = gameMode === 'arcade';
    arcadeBarEl.classList.toggle('hidden', !isArcade);
    btnNextTarget.classList.toggle('hidden', isArcade);
    timePillEl.classList.toggle('hidden', !isArcade);
    btnModeToggle.textContent = isArcade ? 'ARCADE' : 'ZEN';
    btnModeToggle.classList.toggle('active', isArcade);
    metricTimeLabelEl.textContent = 'LEFT';

    if (isArcade) {
      const cfg = getStageConfig(arcadeState.stage);
      arcStageEl.textContent = `STAGE ${arcadeState.stage}`;
      arcScoreEl.textContent = `${arcadeState.totalScore.toLocaleString()} PTS`;
      arcComboEl.textContent = `${arcadeState.combo.toFixed(2)}x`;
      if (arcadeState.bankedSec > 0) {
        arcBankEl.textContent = `+${arcadeState.bankedSec}s BANK`;
        arcBankEl.classList.remove('hidden');
      } else {
        arcBankEl.classList.add('hidden');
      }
      presetNameEl.textContent = `Stage ${arcadeState.stage} · ${cfg.label} (ΔE≤${cfg.maxDeltaE})`;
    }
  };

  const syncTargetUI = (): string => {
    const e = bridge.engine;
    const hex =
      '#' +
      [e.target_r(), e.target_g(), e.target_b()]
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase();
    if (gameMode === 'zen') {
      presetNameEl.textContent = customTargetLabel || e.preset_name(currentPreset);
    }
    targetSwatchEl.style.backgroundColor = hex;
    syncCheatUI();
    syncArcadeHUD();
    return hex;
  };

  const resetBatch = (presetIdx: number, randomize = false) => {
    if (stageTransitionTimer !== null) {
      window.clearTimeout(stageTransitionTimer);
      stageTransitionTimer = null;
    }
    if (zenFinishTimer !== null) {
      window.clearTimeout(zenFinishTimer);
      zenFinishTimer = null;
    }
    stageTransitioning = false;
    currentPreset = presetIdx % bridge.engine.preset_count();
    bridge.engine.reset(currentPreset);
    if (randomize) {
      const seed = (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
      if (gameMode === 'arcade') {
        bridge.engine.randomize_target_for_stage(seed, arcadeState.stage);
      } else {
        bridge.engine.randomize_target(seed);
      }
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
    millScene.resetVisualEffects();
    elapsedSec = 0;
    stageTimeLimit = getStageTimeLimit(arcadeState.stage, arcadeState.bankedSec);
    stageRemainingSec = stageTimeLimit;
    metricTimeEl.classList.remove('time-danger');
    metricHintEl.textContent = 'ADD PIGMENT';
    if (mixProgressFillEl) mixProgressFillEl.style.width = '0%';
    peakContrast = 0;
    autoFinishHold = 0;
    wasLockingTarget = false;
    hasAddedPigment = false;
    pigmentLog.length = 0;
    renderPigmentLog();
    isFinished = false;
    turboActive = false;
    btnTurbo.classList.remove('active');
    targetCardEl.classList.remove('is-close', 'is-matched');
    mixedSwatchBoxEl.classList.add('hidden');
    sliceBadgeEl.classList.add('hidden');
    statusToastEl.classList.add('hidden');
    deltaToastEl.classList.add('hidden');
    clearBannerEl.classList.add('hidden');
    finishModal.classList.add('hidden');
    const targetHex = syncTargetUI();
    const label = customTargetLabel || bridge.engine.preset_name(currentPreset);
    showIntroBanner(targetHex, label);
  };

  const startNewArcadeRun = () => {
    arcadeState = createInitialArcadeRun();
    resetBatch(0, true);
  };

  const resolveArcadeStage = (isTimeout: boolean) => {
    if (isFinished || stageTransitioning) return;
    stageTransitioning = true;
    statusToastEl.classList.add('hidden');

    bridge.engine.refresh_metrics();
    const e = bridge.engine;
    const deltaE = e.delta_e();
    const homog = e.homogeneity();
    const evalRes = evaluateBatch(deltaE, homog, elapsedSec, pigmentLog.length);
    const outcome = resolveStageOutcome(arcadeState, evalRes, stageRemainingSec, isTimeout);

    if (outcome.passed) {
      dismissIntroBanner();
      targetCardEl.classList.remove('is-close');
      targetCardEl.classList.add('is-matched');
      millScene.triggerGoldClearEffect();
      audio.playStageClearFanfare(arcadeState.combo);
      arcadeState.totalScore += outcome.pointsEarned;
      arcadeState.combo = outcome.nextCombo;
      arcadeState.maxCombo = Math.max(arcadeState.maxCombo, outcome.nextCombo);
      arcadeState.bankedSec = outcome.nextBankedSec;
      arcadeState.clearedStages.push({
        stage: arcadeState.stage,
        targetRgb: [e.target_r(), e.target_g(), e.target_b()],
        mixedRgb: [e.avg_r(), e.avg_g(), e.avg_b()],
        score: evalRes.totalScore,
        pointsEarned: outcome.pointsEarned,
        earlyClear: outcome.earlyClear,
      });

      const chips: { text: string; tone?: 'gold' | 'green' }[] = [
        { text: `+${outcome.pointsEarned} PTS`, tone: 'gold' },
      ];
      if (outcome.speedBonus > 0) {
        chips.push({ text: `SPEED +${outcome.speedBonus}`, tone: 'gold' });
      }
      chips.push({ text: `${arcadeState.combo.toFixed(2)}x COMBO` });
      if (outcome.nextBankedSec > 0) {
        chips.push({ text: `+${outcome.nextBankedSec}s BANK`, tone: 'green' });
      }

      showClearBanner(
        outcome.earlyClear ? 'EARLY CLEAR!' : `PASSED (MIN ${outcome.config.minPassScore})`,
        `STAGE ${arcadeState.stage} CLEAR`,
        {
          targetRgb: [e.target_r(), e.target_g(), e.target_b()],
          mixedRgb: [e.avg_r(), e.avg_g(), e.avg_b()],
          score: evalRes.totalScore,
          deltaE,
          homog,
        },
        chips,
        true
      );
      syncArcadeHUD();
    } else {
      // Run Over!
      isFinished = true;
      stageTransitioning = false;
      renderArcadeCard(pantoneCanvas, {
        totalScore: arcadeState.totalScore,
        stagesCleared: arcadeState.clearedStages.length,
        maxCombo: arcadeState.maxCombo,
        clearedStages: arcadeState.clearedStages,
      });
      resultGradeEl.textContent = `S${arcadeState.stage}`;
      resultTitleEl.textContent = 'ARCADE RUN OVER';
      resultSubEl.textContent = `TOTAL ${arcadeState.totalScore.toLocaleString()} PTS  •  ${arcadeState.clearedStages.length} STAGES`;
      btnPlayAgain.textContent = 'NEW RUN';
      finishModal.classList.remove('hidden');
    }
  };

  const finishAndEvaluate = () => {
    if (gameMode === 'arcade') {
      resolveArcadeStage(false);
      return;
    }
    if (isFinished || stageTransitioning) return;
    isFinished = true;
    dismissIntroBanner();
    statusToastEl.classList.add('hidden');
    targetCardEl.classList.remove('is-close');
    targetCardEl.classList.add('is-matched');

    bridge.engine.refresh_metrics();
    const e = bridge.engine;
    const deltaE = e.delta_e();
    const homog = e.homogeneity();
    const evalRes = evaluateBatch(deltaE, homog, elapsedSec, pigmentLog.length);

    millScene.triggerGoldClearEffect();
    audio.playStageClearFanfare(1.0);

    const titleText = deltaE <= 2.2 ? 'PERFECT MATCH!' : deltaE <= 3.5 ? 'GREAT MATCH!' : 'BATCH COMPLETE';
    showClearBanner(
      'ZEN BATCH',
      titleText,
      {
        targetRgb: [e.target_r(), e.target_g(), e.target_b()],
        mixedRgb: [e.avg_r(), e.avg_g(), e.avg_b()],
        score: evalRes.totalScore,
        deltaE,
        homog,
      },
      [
        { text: `GRADE ${evalRes.grade}`, tone: 'gold' },
        { text: `ΔE ${deltaE.toFixed(2)}`, tone: 'green' },
      ],
      false
    );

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
    resultTitleEl.textContent = titleText;
    resultSubEl.textContent = `SCORE ${evalRes.totalScore} / 100  •  ΔE ${deltaE.toFixed(2)}`;
    btnPlayAgain.textContent = 'NEXT BATCH';

    zenFinishTimer = window.setTimeout(() => {
      clearBannerEl.classList.add('hidden');
      finishModal.classList.remove('hidden');
    }, 700);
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

  btnRestart.addEventListener('click', () => {
    if (gameMode === 'arcade') {
      startNewArcadeRun();
    } else {
      resetBatch(currentPreset, Boolean(customTargetLabel));
    }
  });
  btnNextTarget.addEventListener('click', () => resetBatch(currentPreset + 1, true));
  btnNextStage.addEventListener('click', () => {
    if (gameMode !== 'arcade' || !stageTransitioning) return;
    arcadeState.stage += 1;
    resetBatch(arcadeState.stage - 1, true);
  });
  btnFinish.addEventListener('click', finishAndEvaluate);
  btnPlayAgain.addEventListener('click', () => {
    if (gameMode === 'arcade') {
      startNewArcadeRun();
    } else {
      resetBatch(currentPreset + 1, true);
    }
  });

  btnModeToggle.addEventListener('click', () => {
    gameMode = gameMode === 'arcade' ? 'zen' : 'arcade';
    if (gameMode === 'arcade') {
      startNewArcadeRun();
    } else {
      resetBatch(0, true);
    }
  });

  btnCheatToggle.addEventListener('click', () => {
    cheatEnabled = !cheatEnabled;
    btnCheatToggle.classList.toggle('active', cheatEnabled);
    syncCheatUI();
  });

  btnDownloadCard.addEventListener('click', () => {
    const link = document.createElement('a');
    link.download =
      gameMode === 'arcade'
        ? `over-milled-arcade-${arcadeState.totalScore}pts.png`
        : `over-milled-${bridge.engine.preset_name(currentPreset).toLowerCase().replace(/\s+/g, '-')}.png`;
    link.href = pantoneCanvas.toDataURL('image/png');
    link.click();
  });

  btnDismissIntro.addEventListener('click', () => {
    audio.unlock();
    dismissIntroBanner();
  });

  startNewArcadeRun();

  let lastTime = performance.now();
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    if (!isFinished && !stageTransitioning) {
      if (hasAddedPigment && gameMode === 'arcade') {
        elapsedSec += dt;
        stageRemainingSec = Math.max(0, stageRemainingSec - dt);
        if (stageRemainingSec <= 0) {
          resolveArcadeStage(true);
        }
      }

      const slowFactor = turboActive ? 3.5 : 1.75;
      bridge.engine.step(dt, slowFactor);

      // Update audio modulation using Rust-computed bank average
      audio.updateMillModulation(bridge.engine.bank_avg(), slowFactor);

      // 8 Hz strided metrics polling (ΔE00, homogeneity %, peak-marble trigger)
      metricsAccum += dt;
      if (metricsAccum >= 0.125 && !stageTransitioning) {
        metricsAccum = 0;
        bridge.engine.refresh_metrics();
        const e = bridge.engine;
        const de = e.delta_e();
        const homog = e.homogeneity();
        const contrast = e.surface_contrast();

        const stageCfg = getStageConfig(arcadeState.stage);
        const targetDeGate = gameMode === 'arcade' ? stageCfg.maxDeltaE : 3.5;
        const targetHomogGate = gameMode === 'arcade' ? stageCfg.minHomog : 90.0;

        metricDeEl.textContent = de.toFixed(1);
        metricDeEl.style.color = de <= targetDeGate ? '#16a34a' : de <= 7.0 ? '#d97706' : '';
        const homogPct = Math.max(0, Math.min(100, Math.round(homog)));
        metricHomogEl.textContent = `${homogPct}%`;
        if (mixProgressFillEl) mixProgressFillEl.style.width = `${homogPct}%`;

        if (gameMode === 'arcade') {
          const remCeil = Math.ceil(stageRemainingSec);
          metricTimeEl.textContent = `${remCeil}s`;
          metricTimeEl.classList.toggle('time-danger', remCeil <= 5);
        } else {
          metricTimeEl.textContent = `${Math.floor(elapsedSec)}s`;
          metricTimeEl.classList.remove('time-danger');
        }

        if (hasAddedPigment) {
          metricHintEl.textContent = computeColorHint(
            [e.avg_r(), e.avg_g(), e.avg_b()],
            [e.target_r(), e.target_g(), e.target_b()],
            de
          );
        } else {
          metricHintEl.textContent = 'ADD PIGMENT';
        }

        // Reveal MIXED confirmation swatch only after silicone is genuinely homogenized (>= 85%)
        if (hasAddedPigment && homog >= 85.0) {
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

        // Smart Auto-Finish: stage-scaled ΔE00 & Homogeneity held for 0.85s (after roll finishes)
        const isLocking =
          hasAddedPigment && !millScene.isRolling() && de <= targetDeGate && homog >= targetHomogGate;
        const isClose = !isLocking && hasAddedPigment && de <= targetDeGate * 1.4;
        targetCardEl.classList.toggle('is-matched', isLocking);
        targetCardEl.classList.toggle('is-close', isClose);

        if (isLocking) {
          if (!wasLockingTarget) {
            audio.playTargetLockTick();
          }
          wasLockingTarget = true;
          if (gameMode === 'arcade') {
            autoFinishHold += 0.125;
            millScene.setLockGlow(Math.min(0.5, (autoFinishHold / 0.85) * 0.5));
            const lockPct = Math.min(100, Math.round((autoFinishHold / 0.85) * 100));
            statusToastEl.textContent = `TARGET MATCHED! LOCKING ${lockPct}%`;
            statusToastEl.classList.remove('hidden');
            if (autoFinishHold >= 0.85) {
              finishAndEvaluate();
            }
          } else {
            autoFinishHold = 0;
            millScene.setLockGlow(0.35);
            statusToastEl.textContent = 'TARGET MATCHED! PRESS FINISH WHEN READY';
            statusToastEl.classList.remove('hidden');
          }
        } else {
          wasLockingTarget = false;
          autoFinishHold = 0;
          millScene.setLockGlow(0);
          statusToastEl.classList.add('hidden');
        }
      }
    }

    millScene.syncAndRender(dt, !isFinished && !stageTransitioning);
  };

  requestAnimationFrame(loop);
}

bootstrap();
