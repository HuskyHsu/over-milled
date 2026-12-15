/**
 * Procedural Web Audio API synthesizer with persistent node graph.
 * Safe for iOS Safari (resumes AudioContext on first pointer interaction).
 */
export class SynthAudio {
  private ctx: AudioContext | null = null;
  private motorOsc: OscillatorNode | null = null;
  private motorGain: GainNode | null = null;
  private squishFilter: BiquadFilterNode | null = null;
  private squishGain: GainNode | null = null;
  private initialized = false;

  public unlock(): void {
    if (!this.initialized) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.setupPersistentGraph(this.ctx);
      this.initialized = true;
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private setupPersistentGraph(ctx: AudioContext): void {
    // Low mechanical mill hum
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.value = 58;

    const motorFilter = ctx.createBiquadFilter();
    motorFilter.type = 'lowpass';
    motorFilter.frequency.value = 140;

    this.motorGain = ctx.createGain();
    this.motorGain.gain.value = 0.045;

    osc.connect(motorFilter);
    motorFilter.connect(this.motorGain);
    this.motorGain.connect(ctx.destination);
    osc.start();
    this.motorOsc = osc;

    // Soft filtered pink-ish noise for silicone nip squish
    const bufLen = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    let b0 = 0;
    for (let i = 0; i < bufLen; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.96 * b0 + white * 0.04;
      data[i] = b0 * 2.5;
    }

    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    this.squishFilter = ctx.createBiquadFilter();
    this.squishFilter.type = 'bandpass';
    this.squishFilter.frequency.value = 320;
    this.squishFilter.Q.value = 1.8;

    this.squishGain = ctx.createGain();
    this.squishGain.gain.value = 0.02;

    noiseSrc.connect(this.squishFilter);
    this.squishFilter.connect(this.squishGain);
    this.squishGain.connect(ctx.destination);
    noiseSrc.start();
  }

  public updateMillModulation(rollingBankAvg: number, slowFactor: number): void {
    if (!this.ctx || !this.motorGain || !this.squishGain || !this.squishFilter) return;
    const now = this.ctx.currentTime;
    if (this.motorOsc) {
      this.motorOsc.frequency.setTargetAtTime(52 + 18 * Math.min(3.0, slowFactor), now, 0.08);
    }
    this.motorGain.gain.setTargetAtTime(0.02 + 0.025 * Math.min(2.5, slowFactor), now, 0.08);
    this.squishGain.gain.setTargetAtTime(
      Math.min(0.11, (0.015 + rollingBankAvg * 0.06) * Math.min(2.2, slowFactor)),
      now,
      0.08
    );
    this.squishFilter.frequency.setTargetAtTime(260 + rollingBankAvg * 220 + (slowFactor - 1) * 90, now, 0.08);
  }

  public playPigmentDrop(grams = 15): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const weightNorm = Math.max(0.2, Math.min(1.0, grams / 28));
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(210 - weightNorm * 45, now);
    osc.frequency.exponentialRampToValueAtTime(58, now + 0.14);
    gain.gain.setValueAtTime(0.16 + weightNorm * 0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  public playFoldSuccess(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(380, now);
    osc.frequency.exponentialRampToValueAtTime(560, now + 0.09);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  public playScraperSlice(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.11);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 900;

    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  public playFinishChime(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, i) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.001, now + i * 0.08);
      gain.gain.linearRampToValueAtTime(0.16, now + i * 0.08 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.08 + 0.4);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now + i * 0.08);
      osc.stop(now + i * 0.08 + 0.42);
    });
  }

  public playTargetLockTick(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(987.77, now + 0.09);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  public playStageClearFanfare(combo = 1.0): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const pitchBoost = 1 + Math.min(0.25, Math.max(0, combo - 1) * 0.08);
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = i === notes.length - 1 ? 'sine' : 'triangle';
      osc.frequency.value = freq * pitchBoost;
      const t0 = now + i * 0.065;
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(i === notes.length - 1 ? 0.18 : 0.14, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.48);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.5);
    });
  }
}
