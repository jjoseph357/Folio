export type HandMode = 'both' | 'top' | 'bottom';

export interface PolyrhythmPreset {
  id: string;
  top: number;
  bottom: number;
  label: string;
}

export const POLYRHYTHM_PRESETS: PolyrhythmPreset[] = [
  { id: '3-2', top: 3, bottom: 2, label: '3 : 2' },
  { id: '4-3', top: 4, bottom: 3, label: '4 : 3' },
  { id: '5-3', top: 5, bottom: 3, label: '5 : 3' },
  { id: '5-4', top: 5, bottom: 4, label: '5 : 4' },
  { id: '7-3', top: 7, bottom: 3, label: '7 : 3' },
  { id: '7-4', top: 7, bottom: 4, label: '7 : 4' },
];

import { ensurePlaybackAudioContext, LOOKAHEAD_SEC, nextWakeMs, sleepAudioSoon } from './metronome';

export interface PolyrhythmConfig {
  /** Right hand / top voice divisions per cycle (2..11) */
  top: number;
  /** Left hand / bottom voice divisions per cycle (2..11) */
  bottom: number;
  /** Macro-beat BPM (cycles per minute, 20..180) */
  bpm: number;
  handMode: HandMode;
  /** Play subtle LCM micro-grid ticks when learning slowly (available when LCM <= 24) */
  playSubdivisions: boolean;
  volume: number;
  /** Optional progressive speed builder */
  autoRamp: boolean;
  rampStepBpm: number;
  rampEveryCycles: number;
  rampTargetBpm: number;
}

export const DEFAULT_POLYRHYTHM: PolyrhythmConfig = {
  top: 4,
  bottom: 3,
  bpm: 56,
  handMode: 'both',
  playSubdivisions: false,
  volume: 0.78,
  autoRamp: false,
  rampStepBpm: 3,
  rampEveryCycles: 4,
  rampTargetBpm: 100,
};

export interface PolyrhythmEvent {
  /** Exact normalized position in [0, 1) */
  position: number;
  /** Exact integer step on the LCM grid */
  gridStep: number;
  /** Which hand(s) strike at this moment */
  kind: 'both' | 'top' | 'bottom';
  topIndex: number | null;
  bottomIndex: number | null;
}

export interface PolyrhythmTimeline {
  top: number;
  bottom: number;
  lcm: number;
  events: PolyrhythmEvent[];
}

export function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return Math.max(1, x);
}

export function lcm(a: number, b: number): number {
  return Math.round(Math.abs(a * b) / gcd(a, b));
}

export function buildPolyrhythmTimeline(top: number, bottom: number): PolyrhythmTimeline {
  const t = Math.max(2, Math.min(11, Math.round(top)));
  const b = Math.max(2, Math.min(11, Math.round(bottom)));
  const grid = lcm(t, b);
  const topStride = grid / t;
  const bottomStride = grid / b;

  const events: PolyrhythmEvent[] = [];
  for (let step = 0; step < grid; step++) {
    const isTop = step % topStride === 0;
    const isBottom = step % bottomStride === 0;
    if (!isTop && !isBottom) continue;

    events.push({
      position: step / grid,
      gridStep: step,
      kind: isTop && isBottom ? 'both' : isTop ? 'top' : 'bottom',
      topIndex: isTop ? Math.round(step / topStride) : null,
      bottomIndex: isBottom ? Math.round(step / bottomStride) : null,
    });
  }

  return { top: t, bottom: b, lcm: grid, events };
}

export interface PolyrhythmCallbacks {
  onHit: (event: PolyrhythmEvent, cycleNumber: number) => void;
  onBpmRamp?: (newBpm: number) => void;
}

/**
 * Sample-accurate Web Audio API Polyrhythm Engine.
 * Uses two distinct harmonic marimba/wood voices (bright high RH vs warm low LH) so the ear
 * separates both hands immediately, with optional soft LCM subdivision ticks and Auto-Ramp.
 */
export class PolyrhythmEngine {
  private ctx: AudioContext | null = null;
  private schedulerId: number | null = null;
  private keepAwake: () => void = () => undefined;
  private running = false;
  private config: PolyrhythmConfig;
  private callbacks: PolyrhythmCallbacks;

  private cycleStartTime = 0;
  private cycleDuration = 1;
  private cycleCount = 0;
  private nextStepIndex = 0;
  private nextStepTime = 0;

  constructor(config: PolyrhythmConfig, callbacks: PolyrhythmCallbacks) {
    this.config = config;
    this.callbacks = callbacks;
  }

  updateConfig(next: PolyrhythmConfig): void {
    const ratioChanged = next.top !== this.config.top || next.bottom !== this.config.bottom;
    this.config = next;
    if (this.running && ratioChanged && this.ctx) {
      // Cleanly restart on next micro-beat when ratio changes
      this.nextStepIndex = 0;
      this.cycleStartTime = this.ctx.currentTime + 0.04;
      this.nextStepTime = this.cycleStartTime;
      // The scheduler may be asleep until a step of the old rhythm.
      if (this.schedulerId !== null) window.clearTimeout(this.schedulerId);
      this.schedule();
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Returns exact current playhead position in [0, 1) synced to AudioContext hardware clock.
   */
  getCycleProgress(): number {
    if (!this.running || !this.ctx || this.cycleDuration <= 0) return 0;
    const elapsed = this.ctx.currentTime - this.cycleStartTime;
    if (elapsed < 0) return 0;
    return (elapsed % this.cycleDuration) / this.cycleDuration;
  }

  start(): void {
    if (this.running) return;
    this.keepAwake();
    this.ctx = ensurePlaybackAudioContext(this.ctx);
    this.running = true;
    this.cycleCount = 0;
    this.nextStepIndex = 0;
    this.cycleDuration = 60 / Math.max(18, Math.min(200, this.config.bpm));
    this.cycleStartTime = this.ctx.currentTime + 0.05;
    this.nextStepTime = this.cycleStartTime;
    this.schedule();
  }

  stop(): void {
    if (this.running) this.keepAwake = sleepAudioSoon(this.ctx);
    this.running = false;
    if (this.schedulerId !== null) {
      window.clearTimeout(this.schedulerId);
      this.schedulerId = null;
    }
  }

  destroy(): void {
    this.stop();
    this.keepAwake();
    if (this.ctx) {
      this.ctx.close().catch(() => undefined);
      this.ctx = null;
    }
  }

  private schedule(): void {
    if (!this.running || !this.ctx) return;
    if (this.ctx.state !== 'running') {
      this.ctx.resume().catch(() => undefined);
    }
    if (this.nextStepTime < this.ctx.currentTime - 0.15) {
      this.nextStepTime = this.ctx.currentTime + 0.03;
      this.cycleStartTime = this.nextStepTime;
    }
    while (this.nextStepTime < this.ctx.currentTime + LOOKAHEAD_SEC) {
      const t = Math.max(2, Math.min(11, this.config.top));
      const b = Math.max(2, Math.min(11, this.config.bottom));
      const grid = lcm(t, b);
      const topStride = grid / t;
      const bottomStride = grid / b;

      if (this.nextStepIndex === 0) {
        this.cycleStartTime = this.nextStepTime;
        this.cycleDuration = 60 / Math.max(18, Math.min(200, this.config.bpm));
        this.cycleCount++;

        // Progressive Auto-Ramp: gently bump tempo every N completed cycles
        if (
          this.config.autoRamp &&
          this.cycleCount > 1 &&
          (this.cycleCount - 1) % Math.max(1, this.config.rampEveryCycles) === 0 &&
          this.config.bpm < this.config.rampTargetBpm
        ) {
          const nextBpm = Math.min(
            this.config.rampTargetBpm,
            this.config.bpm + Math.max(1, this.config.rampStepBpm),
          );
          this.config = { ...this.config, bpm: nextBpm };
          this.cycleDuration = 60 / nextBpm;
          const delayMs = Math.max(0, (this.nextStepTime - this.ctx.currentTime) * 1000);
          window.setTimeout(() => {
            if (this.running) this.callbacks.onBpmRamp?.(nextBpm);
          }, delayMs);
        }
      }

      const step = this.nextStepIndex;
      const isTop = step % topStride === 0;
      const isBottom = step % bottomStride === 0;
      const isDownbeat = step === 0;

      if (this.config.volume > 0.01) {
        const playTop = isTop && this.config.handMode !== 'bottom';
        const playBottom = isBottom && this.config.handMode !== 'top';

        if (playTop && playBottom) {
          this.playTone(this.nextStepTime, 880, 0.09, this.config.volume * 0.9, 'triangle');
          this.playTone(this.nextStepTime, 440, 0.11, this.config.volume * 0.75, 'sine');
        } else if (playTop) {
          this.playTone(
            this.nextStepTime,
            isDownbeat ? 987.77 : 783.99, // B5 / G5 bright RH voice
            0.075,
            this.config.volume * 0.78,
            'triangle',
          );
        } else if (playBottom) {
          this.playTone(
            this.nextStepTime,
            isDownbeat ? 392.0 : 329.63, // G4 / E4 warm LH voice
            0.095,
            this.config.volume * 0.82,
            'sine',
          );
        } else if (this.config.playSubdivisions && grid <= 24) {
          // Ultra-soft LCM grid guide tick when learning slowly
          this.playTone(this.nextStepTime, 1680, 0.018, this.config.volume * 0.16, 'sine');
        }
      }

      if ((isTop || isBottom) && !document.hidden) {
        const evt: PolyrhythmEvent = {
          position: step / grid,
          gridStep: step,
          kind: isTop && isBottom ? 'both' : isTop ? 'top' : 'bottom',
          topIndex: isTop ? Math.round(step / topStride) : null,
          bottomIndex: isBottom ? Math.round(step / bottomStride) : null,
        };
        const cycleNum = this.cycleCount;
        const delayMs = Math.max(0, (this.nextStepTime - this.ctx.currentTime) * 1000);
        window.setTimeout(() => {
          if (this.running) this.callbacks.onHit(evt, cycleNum);
        }, delayMs);
      }

      const stepDur = this.cycleDuration / grid;
      this.nextStepTime += stepDur;
      this.nextStepIndex = (this.nextStepIndex + 1) % grid;
    }
    this.schedulerId = window.setTimeout(
      () => this.schedule(),
      nextWakeMs(this.nextStepTime, this.ctx.currentTime, this.ctx.state === 'running'),
    );
  }

  private playTone(
    time: number,
    freq: number,
    duration: number,
    peakGain: number,
    waveform: OscillatorType,
  ): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = waveform;
    osc.frequency.setValueAtTime(freq, time);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.94, time + duration);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(Math.min(1, peakGain), time + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0008, time + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + duration + 0.01);
  }
}
