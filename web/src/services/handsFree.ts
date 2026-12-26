import type { HandsFreeEvent } from '../adapters/interfaces';
import {
  FRAME_MS,
  matchNeeded,
  meterOf,
  packFrames,
  PassageMatcher,
  pickPassage,
  tapNeededDb,
  trimSilence,
  unpackFrames,
} from './listening';
import { microphone, type MicFrame, type MicKind, type MicState } from './micInput';

export type CameraGestureMode = 'head-tilt' | 'look-lr' | 'blink';

export interface CameraMetrics {
  leftEnergy: number;
  rightEnergy: number;
  /** -1 (looking left) .. 0 (center) .. +1 (looking right) */
  gazeBalance: number;
  /** 0 (eyes open) .. 1 (strong blink closure) */
  blinkLevel: number;
  cooldownActive: boolean;
}

export interface CameraHandsFreeOptions {
  mode: CameraGestureMode;
  /** 0.1 (least sensitive) .. 1.0 (most sensitive) */
  sensitivity: number;
  /** Milliseconds between triggers to prevent accidental double turns */
  cooldownMs: number;
  onTrigger: (event: HandsFreeEvent) => void;
  onMetrics?: (metrics: CameraMetrics) => void;
  /** The camera's picture: a new one each time it starts, none while Folio is hidden. */
  onStream?: (stream: MediaStream | null) => void;
  /** It couldn't start again when Folio came back on screen. */
  onLost?: () => void;
}

/**
 * Turns the camera off while Folio is hidden and on again when it's back, so it neither runs
 * (nor shows as in use) behind another app. Returns a function that ends this.
 */
function offWhileHidden(off: () => void, on: () => Promise<void>, lost: () => void): () => void {
  const change = () => {
    off();
    if (!document.hidden) on().catch(lost);
  };
  document.addEventListener('visibilitychange', change);
  return () => document.removeEventListener('visibilitychange', change);
}

/** Opens the camera; null (and off again) if it's no longer wanted by then. */
async function openMedia(
  constraints: MediaStreamConstraints,
  wanted: () => boolean,
): Promise<MediaStream | null> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    if (!wanted()) return null;
    throw err;
  }
  if (wanted()) return stream;
  stream.getTracks().forEach((t) => t.stop());
  return null;
}

/**
 * Low-power on-device camera gesture detector (12-15 fps at 128x96 grayscale, 100% offline).
 * Supports three selectable modes:
 *  - 'head-tilt': Left / right edge zone motion (head tilt or quick hand wave)
 *  - 'look-lr':   Signed horizontal optical flow across the face region (look right -> next, look left -> prev)
 *  - 'blink':     Upper-face eye-band vertical contrast drop (deliberate double-blink or long blink -> next;
 *                 distinct left/right wink -> prev/next)
 */
export class CameraHandsFreeController {
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private prevGray: Uint8Array | null = null;
  /** The frame before the last one, written over by the next. */
  private spareGray: Uint8Array | null = null;
  private timer: number | null = null;
  private lastTriggerAt = 0;
  private options: CameraHandsFreeOptions;
  private active = false;
  /** Counts starts and stops: a camera that answers after a later one is turned off again. */
  private run = 0;
  private stopWatching: (() => void) | null = null;

  // Blink / Wink state
  private leftEyeEma = 0;
  private rightEyeEma = 0;
  private eyeClosedFrames = 0;
  private blinkCount = 0;
  private firstBlinkAt = 0;
  private lastWinkSide: 'left' | 'right' | null = null;

  // Look Left/Right smoothed directional impulse
  private flowSmooth = 0;

  constructor(options: CameraHandsFreeOptions) {
    this.options = options;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 128;
    this.canvas.height = 96;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  updateOptions(
    partial: Partial<Pick<CameraHandsFreeOptions, 'mode' | 'sensitivity' | 'cooldownMs'>>,
  ) {
    const modeChanged = partial.mode && partial.mode !== this.options.mode;
    this.options = { ...this.options, ...partial };
    if (modeChanged) {
      this.resetDetectors();
    }
  }

  private resetDetectors() {
    this.leftEyeEma = 0;
    this.rightEyeEma = 0;
    this.eyeClosedFrames = 0;
    this.blinkCount = 0;
    this.firstBlinkAt = 0;
    this.lastWinkSide = null;
    this.flowSmooth = 0;
    this.lastTriggerAt = performance.now();
  }

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        throw new Error(
          'Browsers block Camera access on plain http:// LAN links. Open Folio over https:// (or http://localhost:4173/ on this PC) to use Camera gestures.',
        );
      }
      throw new Error('Camera access is not available in this browser.');
    }
    this.stop();
    this.stopWatching = offWhileHidden(
      () => this.close(),
      () => this.open(),
      () => {
        this.stop();
        this.options.onLost?.();
      },
    );
    try {
      await this.open();
    } catch (err) {
      this.stop();
      throw err;
    }
  }

  private async open(): Promise<void> {
    const run = ++this.run;
    const wanted = () => run === this.run;
    const stream = await openMedia(
      {
        video: {
          facingMode: 'user',
          width: { ideal: 160 },
          height: { ideal: 120 },
          frameRate: { ideal: 15, max: 20 },
        },
        audio: false,
      },
      wanted,
    );
    if (!stream) return;

    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    try {
      await video.play();
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      if (!wanted()) return;
      throw err;
    }
    if (!wanted()) {
      video.srcObject = null;
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    this.stream = stream;
    this.video = video;
    this.prevGray = null;
    this.active = true;
    this.resetDetectors();

    this.timer = window.setInterval(() => this.sampleFrame(), 72); // ~14 fps low-power cadence
    this.options.onStream?.(stream);
  }

  stop(): void {
    this.stopWatching?.();
    this.stopWatching = null;
    this.close();
  }

  private close(): void {
    this.run++;
    this.active = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
      this.video = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      this.options.onStream?.(null);
    }
    this.prevGray = null;
  }

  private sampleFrame(): void {
    if (!this.active || !this.video || !this.ctx) return;
    if (this.video.readyState < 2) return;

    const w = this.canvas.width;
    const h = this.canvas.height;
    // Mirror horizontally so moving/looking right matches the right side of the preview
    this.ctx.save();
    this.ctx.scale(-1, 1);
    this.ctx.drawImage(this.video, -w, 0, w, h);
    this.ctx.restore();

    const frame = this.ctx.getImageData(0, 0, w, h).data;
    const gray = this.spareGray ?? new Uint8Array(w * h);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      gray[i] = (frame[p] * 77 + frame[p + 1] * 150 + frame[p + 2] * 29) >> 8;
    }

    const now = performance.now();
    const cooldownActive = now - this.lastTriggerAt < this.options.cooldownMs;

    if (this.prevGray) {
      if (this.options.mode === 'head-tilt') {
        this.processHeadTilt(gray, this.prevGray, w, h, now, cooldownActive);
      } else if (this.options.mode === 'look-lr') {
        this.processLookLeftRight(gray, this.prevGray, w, h, now, cooldownActive);
      } else {
        this.processBlink(gray, this.prevGray, w, h, now, cooldownActive);
      }
    }

    this.spareGray = this.prevGray;
    this.prevGray = gray;
  }

  private processHeadTilt(
    gray: Uint8Array,
    prev: Uint8Array,
    w: number,
    h: number,
    now: number,
    cooldownActive: boolean,
  ): void {
    let leftSum = 0;
    let rightSum = 0;
    const leftBound = Math.floor(w * 0.36);
    const rightBound = Math.floor(w * 0.64);
    let leftPixels = 0;
    let rightPixels = 0;

    for (let y = 10; y < h - 10; y++) {
      const row = y * w;
      for (let x = 6; x < w - 6; x++) {
        const diff = Math.abs(gray[row + x] - prev[row + x]);
        if (diff < 18) continue;
        if (x < leftBound) {
          leftSum += diff;
          leftPixels++;
        } else if (x > rightBound) {
          rightSum += diff;
          rightPixels++;
        }
      }
    }

    const normLeft = Math.min(1, leftSum / Math.max(1, (h - 20) * (leftBound - 6) * 26));
    const normRight = Math.min(1, rightSum / Math.max(1, (h - 20) * (w - 6 - rightBound) * 26));
    const threshold = 0.42 - this.options.sensitivity * 0.32;

    this.options.onMetrics?.({
      leftEnergy: normLeft,
      rightEnergy: normRight,
      gazeBalance: normRight - normLeft,
      blinkLevel: 0,
      cooldownActive,
    });

    if (!cooldownActive && (leftPixels > 32 || rightPixels > 32)) {
      if (normRight >= threshold && normRight > normLeft * 1.25) {
        this.lastTriggerAt = now;
        this.options.onTrigger('next-page');
      } else if (normLeft >= threshold && normLeft > normRight * 1.25) {
        this.lastTriggerAt = now;
        this.options.onTrigger('prev-page');
      }
    }
  }

  /**
   * Signed 1D Lucas-Kanade horizontal optical flow over the central face box.
   * Positive dx => looking/turning right (Next Page), negative dx => looking/turning left (Prev Page).
   */
  private processLookLeftRight(
    gray: Uint8Array,
    prev: Uint8Array,
    w: number,
    h: number,
    now: number,
    cooldownActive: boolean,
  ): void {
    const x0 = Math.floor(w * 0.22);
    const x1 = Math.floor(w * 0.78);
    const y0 = Math.floor(h * 0.16);
    const y1 = Math.floor(h * 0.74);

    let sumIxIt = 0;
    let sumIx2 = 0;
    let activeCount = 0;

    for (let y = y0; y < y1; y++) {
      const row = y * w;
      for (let x = x0; x < x1; x++) {
        const ix = (gray[row + x + 1] - gray[row + x - 1]) * 0.5;
        const it = gray[row + x] - prev[row + x];
        if (Math.abs(ix) < 6) continue;
        sumIxIt += ix * it;
        sumIx2 += ix * ix;
        if (Math.abs(it) > 8) activeCount++;
      }
    }

    // dx = -sum(Ix*It) / sum(Ix^2) gives horizontal pixel displacement to the right
    const rawDx = sumIx2 > 2000 && activeCount > 25 ? -sumIxIt / (sumIx2 + 1200) : 0;
    const clampedDx = Math.max(-2.5, Math.min(2.5, rawDx));
    this.flowSmooth = this.flowSmooth * 0.45 + clampedDx * 0.55;

    const norm = Math.max(-1, Math.min(1, this.flowSmooth / 1.1));
    const threshold = 0.62 - this.options.sensitivity * 0.42; // 0.20..0.56

    this.options.onMetrics?.({
      leftEnergy: norm < 0 ? -norm : 0,
      rightEnergy: norm > 0 ? norm : 0,
      gazeBalance: norm,
      blinkLevel: 0,
      cooldownActive,
    });

    if (!cooldownActive) {
      if (norm >= threshold) {
        this.lastTriggerAt = now;
        this.flowSmooth = 0;
        this.options.onTrigger('next-page');
      } else if (norm <= -threshold) {
        this.lastTriggerAt = now;
        this.flowSmooth = 0;
        this.options.onTrigger('prev-page');
      }
    }
  }

  /**
   * Eye-band vertical contrast tracker: open eyes (iris + lashes + sclera) have strong
   * vertical gradient; closing eyelids sharply lowers vertical contrast relative to the
   * adaptive open-eye baseline.
   *  - Deliberate long blink (~0.32s) OR double blink within 1.15s -> Next Page
   *  - Clear one-eye wink (left eye -> Prev, right eye -> Next)
   */
  private processBlink(
    gray: Uint8Array,
    prev: Uint8Array,
    w: number,
    h: number,
    now: number,
    cooldownActive: boolean,
  ): void {
    const y0 = Math.floor(h * 0.24);
    const y1 = Math.floor(h * 0.54);
    const lx0 = Math.floor(w * 0.26);
    const lx1 = Math.floor(w * 0.48);
    const rx0 = Math.floor(w * 0.52);
    const rx1 = Math.floor(w * 0.74);

    // Measure outer-frame motion so head shaking does not trigger false blinks
    let outerDiff = 0;
    let outerCount = 0;
    for (let y = 8; y < h - 8; y += 2) {
      const row = y * w;
      for (let x = 6; x < Math.floor(w * 0.16); x += 2) {
        outerDiff += Math.abs(gray[row + x] - prev[row + x]);
        outerCount++;
      }
      for (let x = Math.floor(w * 0.84); x < w - 6; x += 2) {
        outerDiff += Math.abs(gray[row + x] - prev[row + x]);
        outerCount++;
      }
    }
    const avgOuterMotion = outerDiff / Math.max(1, outerCount);

    const measureEyeContrast = (xStart: number, xEnd: number) => {
      let gradSum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const up = (y - 1) * w;
        const dn = (y + 1) * w;
        for (let x = xStart; x < xEnd; x++) {
          gradSum += Math.abs(gray[dn + x] - gray[up + x]);
          count++;
        }
      }
      return gradSum / Math.max(1, count);
    };

    const leftC = measureEyeContrast(lx0, lx1);
    const rightC = measureEyeContrast(rx0, rx1);

    if (this.leftEyeEma === 0 || this.rightEyeEma === 0) {
      this.leftEyeEma = leftC;
      this.rightEyeEma = rightC;
      return;
    }

    // Drop ratio (0 = open, higher = closed/smoothed eyelid)
    const leftDrop = Math.max(0, (this.leftEyeEma - leftC) / Math.max(4, this.leftEyeEma));
    const rightDrop = Math.max(0, (this.rightEyeEma - rightC) / Math.max(4, this.rightEyeEma));
    const bothDrop = (leftDrop + rightDrop) * 0.5;
    const dropThreshold = 0.27 - this.options.sensitivity * 0.17; // 0.10..0.24

    // Update open-eye baseline slowly ONLY when eyes appear open and head is steady
    if (avgOuterMotion < 12 && bothDrop < dropThreshold * 0.7) {
      this.leftEyeEma = this.leftEyeEma * 0.94 + leftC * 0.06;
      this.rightEyeEma = this.rightEyeEma * 0.94 + rightC * 0.06;
    }

    const blinkLevel = Math.min(1, bothDrop / Math.max(0.08, dropThreshold * 1.4));
    this.options.onMetrics?.({
      leftEnergy: Math.min(1, leftDrop / Math.max(0.08, dropThreshold * 1.4)),
      rightEnergy: Math.min(1, rightDrop / Math.max(0.08, dropThreshold * 1.4)),
      gazeBalance: 0,
      blinkLevel,
      cooldownActive,
    });

    if (cooldownActive || avgOuterMotion > 15) {
      this.eyeClosedFrames = 0;
      return;
    }

    const bothClosed = leftDrop >= dropThreshold && rightDrop >= dropThreshold;
    const leftWink = leftDrop >= dropThreshold * 1.15 && rightDrop < dropThreshold * 0.55;
    const rightWink = rightDrop >= dropThreshold * 1.15 && leftDrop < dropThreshold * 0.55;

    if (bothClosed || leftWink || rightWink) {
      this.eyeClosedFrames++;
      if (leftWink) this.lastWinkSide = 'left';
      else if (rightWink) this.lastWinkSide = 'right';
      else this.lastWinkSide = null;

      // Intentional long blink (~0.35s = 5 frames at 72ms) -> trigger immediately
      if (this.eyeClosedFrames >= 5) {
        this.lastTriggerAt = now;
        this.eyeClosedFrames = 0;
        this.blinkCount = 0;
        if (this.lastWinkSide === 'left') {
          this.options.onTrigger('prev-page');
        } else {
          this.options.onTrigger('next-page');
        }
        this.lastWinkSide = null;
      }
    } else if (this.eyeClosedFrames >= 2) {
      // Short deliberate blink released -> count for double-blink (ignores single accidental blinks!)
      if (now - this.firstBlinkAt > 1150) {
        this.blinkCount = 1;
        this.firstBlinkAt = now;
      } else {
        this.blinkCount++;
        if (this.blinkCount >= 2) {
          this.lastTriggerAt = now;
          this.blinkCount = 0;
          this.options.onTrigger('next-page');
        }
      }
      this.eyeClosedFrames = 0;
      this.lastWinkSide = null;
    } else {
      this.eyeClosedFrames = 0;
      this.lastWinkSide = null;
    }
  }
}

// ── Turning pages by sound: a passage played, a spoken cue, a tap or clap ────────

export type MicTriggerMode = 'passage' | 'voice-phrase' | 'audio-peak';

export interface AudioTriggerTemplate {
  id: string;
  kind: 'passage' | 'voice-phrase';
  featureKind: 'chroma' | 'speech';
  action: HandsFreeEvent;
  label: string;
  /** The page it turns (none: any page). */
  pageNumber?: number | null;
  /** Learned while the piece was played: it is how the last page on screen ends. */
  learned?: boolean;
  /** With half-page turns: learned at the turn that shows half of the next page. */
  half?: boolean;
  /** The same music comes earlier on the page too, so it may turn early. */
  repeats?: boolean;
  durationMs: number;
  /** What it sounds like, 20 frames a second: 12 numbers each for music, 16 for speech. */
  frames: number[][];
  createdAt: number;
}

const VOICE_PHRASES_STORAGE_KEY = 'folio-voice-phrases-v1';
const SCORE_PASSAGES_PREFIX = 'folio-score-passages-v1:';

/** As kept in localStorage: the frames as short text (older ones have them as lists). */
type StoredTemplate = Omit<AudioTriggerTemplate, 'frames'> & { frames?: number[][]; packed?: string };

function loadTemplates(key: string): AudioTriggerTemplate[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]') as StoredTemplate[];
    if (!Array.isArray(parsed)) return [];
    return parsed.map(({ packed, ...t }) => ({
      ...t,
      frames: packed ? unpackFrames(packed, t.featureKind === 'speech' ? 16 : 12) : (t.frames ?? []),
    }));
  } catch {
    return [];
  }
}

function saveTemplates(key: string, templates: readonly AudioTriggerTemplate[]): boolean {
  try {
    if (templates.length === 0) localStorage.removeItem(key);
    else
      localStorage.setItem(key, JSON.stringify(templates.map(({ frames, ...t }) => ({ ...t, packed: packFrames(frames) }))));
    return true;
  } catch {
    // No room left, or a private window: they last until the score is closed.
    return false;
  }
}

export const loadVoicePhraseTemplates = () => loadTemplates(VOICE_PHRASES_STORAGE_KEY);
export const saveVoicePhraseTemplates = (templates: AudioTriggerTemplate[]) =>
  saveTemplates(VOICE_PHRASES_STORAGE_KEY, templates);
export const loadScorePassageTemplates = (scoreId: string) => loadTemplates(SCORE_PASSAGES_PREFIX + scoreId);
export const saveScorePassageTemplates = (scoreId: string, templates: AudioTriggerTemplate[]) =>
  saveTemplates(SCORE_PASSAGES_PREFIX + scoreId, templates);

export function deleteScorePassageTemplates(scoreId: string): void {
  try {
    localStorage.removeItem(`${SCORE_PASSAGES_PREFIX}${scoreId}`);
  } catch {
    // Storage unavailable — nothing to clean up
  }
}

const kindFor = (mode: MicTriggerMode): MicKind =>
  mode === 'passage' ? 'music' : mode === 'voice-phrase' ? 'speech' : 'taps';

/** Records a passage or a spoken cue, a few seconds long. Nothing leaves the device. */
export class AudioTemplateRecorder {
  private stopMic: (() => void) | null = null;
  private frames: Array<{ sound: number[]; db: number }> = [];
  /** Counts recordings: one stopped while the microphone was still starting stays stopped. */
  private run = 0;

  async start(opts: {
    featureKind: 'chroma' | 'speech';
    maxDurationMs?: number;
    onProgress?: (elapsedMs: number, level: number) => void;
    onAutoFinish?: (result: { frames: number[][]; durationMs: number }) => void;
    onLost?: () => void;
  }): Promise<void> {
    this.cancel();
    const run = this.run;
    const max = opts.maxDurationMs ?? 5000;
    const stop = await microphone.listen(opts.featureKind === 'speech' ? 'speech' : 'music', {
      onFrame: (f) => {
        if (run !== this.run) return;
        for (let i = 0; i < f.steps; i++) this.frames.push({ sound: f.sound, db: f.db });
        const elapsed = this.frames.length * FRAME_MS;
        opts.onProgress?.(elapsed, meterOf(f.db));
        if (elapsed >= max) opts.onAutoFinish?.(this.stop());
      },
      onLost: () => {
        if (run === this.run) opts.onLost?.();
      },
    });
    if (run !== this.run) stop();
    else this.stopMic = stop;
  }

  stop(): { frames: number[][]; durationMs: number } {
    const heard = this.frames;
    this.cancel();
    // Much quieter than the loudest moment is the silence before and after.
    const loudest = heard.reduce((max, f) => Math.max(max, f.db), -Infinity);
    const frames = trimSilence(heard.map((f) => (f.db < loudest - 16 ? f.sound.map(() => 0) : f.sound)));
    return { frames, durationMs: frames.length * FRAME_MS };
  }

  cancel(): void {
    this.run++;
    this.stopMic?.();
    this.stopMic = null;
    this.frames = [];
  }
}

/** What the microphone hears now, for the meters: all from 0 to 1. */
export interface MicReading {
  level: number;
  /** How loud a tap has to be. */
  needed: number;
  /** How much it sounds like the recording it is most like, and that one's name. */
  match: number;
  label: string;
  state: MicState;
}
export const NO_SOUND: MicReading = { level: 0, needed: 1, match: 0, label: '', state: 'starting' };

export interface MicHandsFreeOptions {
  mode: MicTriggerMode;
  /** 0.1..1.0 sensitivity (higher = easier to trigger) */
  sensitivity: number;
  cooldownMs: number;
  /** What to listen for when mode is 'passage' or 'voice-phrase' */
  templates: AudioTriggerTemplate[];
  /** The pages on screen, in reading order. */
  visiblePages: number[];
  /** Half of the next page already shows (half-page turns); null when they are off. */
  halfShown: boolean | null;
  /** Folio itself is playing a recording: what is heard now isn't the player. */
  recordingPlays?: boolean;
  onTrigger: (event: HandsFreeEvent, by: AudioTriggerTemplate | null) => void;
  onReading?: (reading: MicReading) => void;
  /** It stopped and couldn't start again. */
  onLost?: () => void;
}

/** How a page ends, as heard while the reader turned it. */
export interface LearnedTurn {
  frames: number[][];
  repeats: boolean;
}

/** The most kept of one page while learning: a minute and a half. */
const LEARN_FRAMES = 1800;

/** Turns pages by sound, and learns how pages end while someone plays and turns them. */
export class MicrophoneHandsFreeController {
  private options: MicHandsFreeOptions;
  private stopMic: (() => void) | null = null;
  /** Counts starts and stops, as the microphone may still be starting when it is turned off. */
  private run = 0;
  private lastTriggerAt = 0;
  private state: MicState = 'starting';
  private readonly matchers = new Map<string, { template: AudioTriggerTemplate; matcher: PassageMatcher }>();
  /** How loud it is around the taps, in decibels. */
  private aroundDb = -60;
  /** Everything heard on this page while learning; null when it isn't learning. */
  private heard: number[][] | null = null;

  constructor(options: MicHandsFreeOptions) {
    this.options = options;
  }

  updateOptions(
    partial: Partial<Pick<MicHandsFreeOptions, 'sensitivity' | 'templates' | 'visiblePages' | 'halfShown' | 'recordingPlays'>>,
  ) {
    this.options = { ...this.options, ...partial };
  }

  async start(): Promise<void> {
    this.stop();
    const run = this.run;
    this.lastTriggerAt = performance.now();
    const stop = await microphone.listen(kindFor(this.options.mode), {
      onFrame: (f) => {
        if (run === this.run) this.hear(f);
      },
      onState: (state) => {
        this.state = state;
        if (run === this.run) this.options.onReading?.({ ...NO_SOUND, state });
      },
      onLost: () => {
        if (run !== this.run) return;
        this.stop();
        this.options.onLost?.();
      },
    });
    if (run !== this.run) stop();
    else this.stopMic = stop;
  }

  stop(): void {
    this.run++;
    this.stopMic?.();
    this.stopMic = null;
    this.matchers.clear();
    this.heard = null;
  }

  /** While learning, pages turn only by hand. */
  learn(on: boolean): void {
    this.heard = on ? [] : null;
  }

  /** The reader went to another page some other way: what was heard doesn't belong to it. */
  forgetPage(): void {
    if (this.heard) this.heard = [];
  }

  /** The page was just turned by hand: how it ended. Null when too little was heard. */
  async learnTurn(): Promise<LearnedTurn | null> {
    const heard = this.heard;
    if (!heard) return null;
    this.heard = [];
    // After the turn itself is on screen, a little at a time.
    const pause = () => new Promise<void>((r) => window.setTimeout(r, 30));
    await pause();
    return pickPassage(heard, pause);
  }

  private hear(f: MicFrame): void {
    if (this.options.recordingPlays) {
      this.matchers.clear();
      return;
    }
    const { mode, sensitivity, cooldownMs, onReading } = this.options;
    const now = performance.now();
    const ready = now - this.lastTriggerAt >= cooldownMs;
    if (mode === 'audio-peak') {
      const needed = tapNeededDb(sensitivity, this.aroundDb);
      onReading?.({ ...NO_SOUND, level: meterOf(f.peakDb), needed: meterOf(needed), state: this.state });
      if (f.peakDb >= needed) {
        if (ready) {
          this.lastTriggerAt = now;
          this.options.onTrigger('next-page', null);
        }
      } else this.aroundDb += (Math.max(-75, f.db) - this.aroundDb) * 0.06;
      return;
    }
    if (this.heard) {
      for (let i = 0; i < f.steps; i++) this.heard.push(f.sound);
      if (this.heard.length > LEARN_FRAMES + 200) this.heard.splice(0, this.heard.length - LEARN_FRAMES);
      onReading?.({ ...NO_SOUND, level: meterOf(f.db), state: this.state });
      return;
    }

    let match = 0;
    let best: AudioTriggerTemplate | null = null;
    for (const template of this.options.templates) {
      const known = this.matchers.get(template.id);
      if (!this.wanted(template)) {
        if (known) this.matchers.delete(template.id);
        continue;
      }
      const matcher = known?.template === template ? known.matcher : new PassageMatcher(template.frames);
      if (known?.template !== template) this.matchers.set(template.id, { template, matcher });
      let score = 0;
      for (let i = 0; i < f.steps; i++) score = matcher.push(f.sound);
      if (score > match) {
        match = score;
        best = template;
      }
    }
    onReading?.({ level: meterOf(f.db), needed: 1, match, label: best?.label ?? '', state: this.state });
    if (best && ready && match >= matchNeeded(sensitivity)) {
      this.lastTriggerAt = now;
      this.matchers.clear();
      this.options.onTrigger(best.action, best);
    }
  }

  /** Whether a recording can turn what is on screen now. */
  private wanted(t: AudioTriggerTemplate): boolean {
    const { mode, visiblePages, halfShown } = this.options;
    if (t.kind !== mode || t.frames.length < 5) return false;
    if (t.kind !== 'passage' || !t.pageNumber || visiblePages.length === 0) return true;
    if (!t.learned) return visiblePages.includes(t.pageNumber);
    return t.pageNumber === visiblePages[visiblePages.length - 1] && (!t.half || halfShown === false);
  }
}
