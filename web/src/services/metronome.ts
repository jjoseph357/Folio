import type { BeatAccent, MetronomeConfig, MetronomeSound } from '../types/score';

export interface MetronomeTickInfo {
  beatIndex: number;
  subdivisionIndex: number;
  accent: BeatAccent;
  isSubdivision: boolean;
}

/**
 * Sample-accurate Web Audio API lookahead metronome (zero timer drift, 100% offline, 0% idle CPU).
 */
export class MetronomeEngine {
  private ctx: AudioContext | null = null;
  private schedulerId: number | null = null;
  private nextNoteTime = 0;
  private currentStep = 0;
  private running = false;
  private config: MetronomeConfig;
  private onTick: (info: MetronomeTickInfo) => void;

  constructor(config: MetronomeConfig, onTick: (info: MetronomeTickInfo) => void) {
    this.config = config;
    this.onTick = onTick;
  }

  updateConfig(config: MetronomeConfig): void {
    this.config = config;
  }

  isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    if (!this.ctx) {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => undefined);
    }
    this.running = true;
    this.currentStep = 0;
    this.nextNoteTime = this.ctx.currentTime + 0.04;
    this.schedulerId = window.setInterval(() => this.schedule(), 25);
  }

  stop(): void {
    this.running = false;
    if (this.schedulerId !== null) {
      window.clearInterval(this.schedulerId);
      this.schedulerId = null;
    }
  }

  destroy(): void {
    this.stop();
    if (this.ctx) {
      this.ctx.close().catch(() => undefined);
      this.ctx = null;
    }
  }

  private schedule(): void {
    if (!this.running || !this.ctx) return;
    const lookaheadSec = 0.1;
    while (this.nextNoteTime < this.ctx.currentTime + lookaheadSec) {
      const sub = Math.max(1, this.config.subdivision);
      const beats = Math.max(1, this.config.beatsPerMeasure);
      const totalSteps = beats * sub;
      const stepInMeasure = this.currentStep % totalSteps;
      const beatIndex = Math.floor(stepInMeasure / sub);
      const subdivisionIndex = stepInMeasure % sub;
      const isSubdivision = subdivisionIndex > 0;
      const accent: BeatAccent = this.config.beatPattern[beatIndex] ?? 'normal';

      if (accent !== 'muted' && this.config.volume > 0.01) {
        this.playClick(this.nextNoteTime, accent, isSubdivision, this.config.sound, this.config.volume);
      }

      const delayMs = Math.max(0, (this.nextNoteTime - this.ctx.currentTime) * 1000);
      const info: MetronomeTickInfo = {
        beatIndex,
        subdivisionIndex,
        accent,
        isSubdivision,
      };
      window.setTimeout(() => {
        if (this.running) this.onTick(info);
      }, delayMs);

      const secondsPerBeat = 60 / Math.max(25, Math.min(300, this.config.bpm));
      this.nextNoteTime += secondsPerBeat / sub;
      this.currentStep++;
    }
  }

  private playClick(
    time: number,
    accent: BeatAccent,
    isSubdivision: boolean,
    sound: MetronomeSound,
    volume: number,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const gainMul = isSubdivision ? 0.35 : accent === 'accent' ? 1.0 : 0.7;
    const peakGain = Math.min(1, Math.max(0.02, volume * gainMul));

    if (sound === 'rimshot') {
      // Filtered noise transient + woody body ping
      const bufSize = Math.floor(ctx.sampleRate * 0.035);
      const buffer = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufSize * 0.22));
      }
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(
        isSubdivision ? 2400 : accent === 'accent' ? 1850 : 1400,
        time,
      );
      filter.Q.setValueAtTime(3.2, time);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(peakGain * 0.9, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.04);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      noise.start(time);
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    if (sound === 'woodblock') {
      const freq = isSubdivision ? 1280 : accent === 'accent' ? 1050 : 760;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, time);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.62, time + 0.045);
      gain.gain.setValueAtTime(peakGain, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.055);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(time);
      osc.stop(time + 0.06);
      return;
    }

    if (sound === 'mechanical') {
      const freq = isSubdivision ? 2100 : accent === 'accent' ? 1750 : 1200;
      osc.type = 'square';
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(freq, time);
      filter.Q.setValueAtTime(4.5, time);
      osc.frequency.setValueAtTime(freq * 0.5, time);
      gain.gain.setValueAtTime(peakGain * 0.95, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.025);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      osc.start(time);
      osc.stop(time + 0.03);
      return;
    }

    if (sound === 'soft') {
      const freq = isSubdivision ? 620 : accent === 'accent' ? 540 : 390;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, time);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.72, time + 0.07);
      gain.gain.setValueAtTime(peakGain * 0.8, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.08);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(time);
      osc.stop(time + 0.09);
      return;
    }

    // Crisp studio digital click
    const freq = isSubdivision ? 1900 : accent === 'accent' ? 1560 : 1040;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, time);
    gain.gain.setValueAtTime(peakGain, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.032);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.038);
  }
}
