import type { BeatAccent, MetronomeConfig, MetronomeSound } from '../types/score';
import { MAX_BPM, MIN_BPM } from './meter';

export interface MetronomeTickInfo {
  beatIndex: number;
  subdivisionIndex: number;
  accent: BeatAccent;
  isSubdivision: boolean;
}

/**
 * Unlocks Web Audio on iOS/iPadOS Safari & standalone Home Screen Web Apps:
 * 1. Switches Safari's AudioSession to 'playback' so clicks play even when Silent Mode is on.
 * 2. Resumes both 'suspended' and iOS-specific 'interrupted' AudioContext states.
 * 3. Plays a 1-sample silent buffer synchronously inside the tap gesture to wake hardware audio.
 */
export function ensurePlaybackAudioContext(existing: AudioContext | null): AudioContext {
  try {
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession && nav.audioSession.type !== 'playback') {
      nav.audioSession.type = 'playback';
    }
  } catch {
    // AudioSession API not supported on this browser
  }

  const AudioCtxCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const ctx = existing && existing.state !== 'closed' ? existing : new AudioCtxCtor();

  // Asked for even while it still says "running": it may be on its way to sleep (below).
  ctx.resume().catch(() => undefined);

  try {
    const silent = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = silent;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // Non-fatal
  }

  return ctx;
}

/** How far ahead notes are handed to the audio hardware, which plays them on time by itself. */
export const LOOKAHEAD_SEC = 0.1;

/**
 * Milliseconds until the note after the last one scheduled has to be handed over: the scheduler
 * sleeps until then, instead of looking 40 times a second. At most a second, to notice iPadOS
 * interrupting the sound (a phone call), and sooner while it isn't running.
 */
export function nextWakeMs(nextNoteTime: number, now: number, running: boolean): number {
  if (!running) return 50;
  return Math.max(25, Math.min(1000, Math.ceil((nextNoteTime - now - LOOKAHEAD_SEC) * 1000) + 1));
}

/**
 * Lets the audio hardware sleep once the last note has rung out: a running AudioContext keeps
 * it on even in silence. Returns a function that calls it off.
 */
export function sleepAudioSoon(ctx: AudioContext | null): () => void {
  if (!ctx) return () => undefined;
  const timer = window.setTimeout(() => {
    if (ctx.state === 'running') ctx.suspend().catch(() => undefined);
  }, 400);
  return () => window.clearTimeout(timer);
}

/**
 * Sample-accurate Web Audio API lookahead metronome (zero timer drift, 100% offline, 0% idle CPU).
 */
export class MetronomeEngine {
  private ctx: AudioContext | null = null;
  private schedulerId: number | null = null;
  private keepAwake: () => void = () => undefined;
  private nextNoteTime = 0;
  private running = false;
  /** The latest settings from the panel. Sound and volume apply at once. */
  private config: MetronomeConfig;
  /**
   * The beats, subdivision, accents and tempo being played. They change only on a beat, so the
   * measure never loses its place when settings change mid-play.
   */
  private active: MetronomeConfig;
  /** Where the next click falls: beat in the measure, and click within that beat. */
  private beat = 0;
  private sub = 0;
  private onTick: (info: MetronomeTickInfo) => void;

  constructor(config: MetronomeConfig, onTick: (info: MetronomeTickInfo) => void) {
    this.config = config;
    this.active = config;
    this.onTick = onTick;
  }

  updateConfig(config: MetronomeConfig): void {
    this.config = config;
    if (!this.running) this.active = config;
  }

  /**
   * At a beat, takes up the latest settings and works out where the next beat falls in them.
   * Switching a compound meter between dotted beats and every note (4 ↔ 12 beats) keeps the
   * place in the measure; going back to dotted beats waits for the start of a group of three.
   */
  private adoptAtBeat(): void {
    const oldBeats = Math.max(1, this.active.beatsPerMeasure);
    const newBeats = Math.max(1, this.config.beatsPerMeasure);
    let beat = this.beat;
    if (newBeats === oldBeats * 3) {
      beat *= 3;
    } else if (oldBeats === newBeats * 3) {
      if (beat % 3 !== 0) return; // mid-group: keep the old count for now
      beat = Math.floor(beat / 3);
    }
    this.active = this.config;
    this.beat = beat >= newBeats ? 0 : beat;
  }

  isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.keepAwake();
    this.ctx = ensurePlaybackAudioContext(this.ctx);
    this.running = true;
    this.active = this.config;
    this.beat = 0;
    this.sub = 0;
    this.nextNoteTime = this.ctx.currentTime + 0.04;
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
    // Re-anchor cleanly if iOS paused the AudioContext clock while resuming or backgrounded
    if (this.nextNoteTime < this.ctx.currentTime - 0.15) {
      this.nextNoteTime = this.ctx.currentTime + 0.03;
    }
    while (this.nextNoteTime < this.ctx.currentTime + LOOKAHEAD_SEC) {
      const sub = Math.max(1, this.active.subdivision);
      const beatIndex = this.beat;
      const subdivisionIndex = this.sub;
      const isSubdivision = subdivisionIndex > 0;
      const accent: BeatAccent = this.active.beatPattern[beatIndex] ?? 'normal';

      if (accent !== 'muted' && this.config.volume > 0.01) {
        this.playClick(this.nextNoteTime, accent, isSubdivision, this.config.sound, this.config.volume);
      }

      // Only beats are shown, and only while someone can see them.
      if (!isSubdivision && !document.hidden) {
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
      }

      const secondsPerBeat = 60 / Math.max(MIN_BPM, Math.min(MAX_BPM, this.active.bpm));
      this.nextNoteTime += secondsPerBeat / sub;

      this.sub++;
      if (this.sub >= sub) {
        this.sub = 0;
        this.beat++;
        if (this.beat >= Math.max(1, this.active.beatsPerMeasure)) this.beat = 0;
        this.adoptAtBeat();
      }
    }
    this.schedulerId = window.setTimeout(
      () => this.schedule(),
      nextWakeMs(this.nextNoteTime, this.ctx.currentTime, this.ctx.state === 'running'),
    );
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
