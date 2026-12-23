import type { HandsFreeEvent } from '../adapters/interfaces';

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
 * Turns a camera or microphone off while Folio is hidden and on again when it's back, so
 * neither runs (nor shows as in use) behind another app. Returns a function that ends this.
 */
function offWhileHidden(off: () => void, on: () => Promise<void>, lost: () => void): () => void {
  const change = () => {
    off();
    if (!document.hidden) on().catch(lost);
  };
  document.addEventListener('visibilitychange', change);
  return () => document.removeEventListener('visibilitychange', change);
}

/** Opens the camera or microphone; null (and off again) if it's no longer wanted by then. */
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

// ── Offline Audio Template Fingerprinting (Musical Passages + Custom Voice Phrases) ────────

export type MicTriggerMode = 'passage' | 'voice-phrase' | 'audio-peak';
export type AudioFeatureKind = 'chroma' | 'speech';

export interface AudioTriggerTemplate {
  id: string;
  kind: 'passage' | 'voice-phrase';
  featureKind: AudioFeatureKind;
  action: HandsFreeEvent;
  label: string;
  /** Optional page number filter for score passages (null/undefined = active on any page) */
  pageNumber?: number | null;
  durationMs: number;
  /** Compact sequence of L2-normalized spectral frames (12-bin chroma or 16-bin speech envelope) */
  frames: number[][];
  createdAt: number;
}

const VOICE_PHRASES_STORAGE_KEY = 'folio-voice-phrases-v1';
const SCORE_PASSAGES_PREFIX = 'folio-score-passages-v1:';

export function loadVoicePhraseTemplates(): AudioTriggerTemplate[] {
  try {
    const raw = localStorage.getItem(VOICE_PHRASES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AudioTriggerTemplate[]) : [];
  } catch {
    return [];
  }
}

export function saveVoicePhraseTemplates(templates: AudioTriggerTemplate[]): void {
  try {
    localStorage.setItem(VOICE_PHRASES_STORAGE_KEY, JSON.stringify(templates));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadScorePassageTemplates(scoreId: string): AudioTriggerTemplate[] {
  try {
    const raw = localStorage.getItem(`${SCORE_PASSAGES_PREFIX}${scoreId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AudioTriggerTemplate[]) : [];
  } catch {
    return [];
  }
}

export function deleteScorePassageTemplates(scoreId: string): void {
  try {
    localStorage.removeItem(`${SCORE_PASSAGES_PREFIX}${scoreId}`);
  } catch {
    // Storage unavailable — nothing to clean up
  }
}

export function saveScorePassageTemplates(
  scoreId: string,
  templates: AudioTriggerTemplate[],
): void {
  try {
    localStorage.setItem(`${SCORE_PASSAGES_PREFIX}${scoreId}`, JSON.stringify(templates));
  } catch {
    // Ignore storage quota errors
  }
}

/** Extract L2-normalized 12-bin musical Pitch-Class Chroma vector (C..B) from FFT magnitudes */
function extractChromaFrame(freqBytes: Uint8Array, sampleRate: number, fftSize: number): number[] {
  const chroma = new Array<number>(12).fill(0);
  const binHz = sampleRate / fftSize;
  const minBin = Math.max(1, Math.floor(80 / binHz));
  const maxBin = Math.min(freqBytes.length - 1, Math.ceil(2200 / binHz));

  for (let i = minBin; i <= maxBin; i++) {
    const mag = freqBytes[i] / 255;
    if (mag < 0.08) continue;
    const freq = i * binHz;
    const midi = 12 * Math.log2(freq / 440) + 69;
    const pc = ((Math.round(midi) % 12) + 12) % 12;
    chroma[pc] += mag * mag;
  }

  let norm = 0;
  for (let i = 0; i < 12; i++) norm += chroma[i] * chroma[i];
  norm = Math.sqrt(norm);
  if (norm > 1e-6) {
    for (let i = 0; i < 12; i++) chroma[i] = Math.round((chroma[i] / norm) * 1000) / 1000;
  }
  return chroma;
}

/** Extract L2-normalized 16-bin log-spaced speech spectral envelope (120Hz..4200Hz) */
function extractSpeechFrame(freqBytes: Uint8Array, sampleRate: number, fftSize: number): number[] {
  const bands = 16;
  const vec = new Array<number>(bands).fill(0);
  const binHz = sampleRate / fftSize;
  const fMin = 120;
  const fMax = 4200;
  const ratio = Math.pow(fMax / fMin, 1 / bands);

  for (let b = 0; b < bands; b++) {
    const lo = Math.max(1, Math.floor((fMin * Math.pow(ratio, b)) / binHz));
    const hi = Math.min(
      freqBytes.length - 1,
      Math.max(lo, Math.ceil((fMin * Math.pow(ratio, b + 1)) / binHz)),
    );
    let sum = 0;
    for (let i = lo; i <= hi; i++) {
      const mag = freqBytes[i] / 255;
      sum += mag * mag;
    }
    vec[b] = Math.sqrt(sum / Math.max(1, hi - lo + 1));
  }

  let norm = 0;
  for (let i = 0; i < bands; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm > 1e-6) {
    for (let i = 0; i < bands; i++) vec[i] = Math.round((vec[i] / norm) * 1000) / 1000;
  }
  return vec;
}

function computeRms(timeBytes: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < timeBytes.length; i++) {
    const v = (timeBytes[i] - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / timeBytes.length);
}

/**
 * Tempo-tolerant subsequence cosine similarity between a recorded template and the
 * trailing live feature buffer across 3 playback speeds (0.88x, 1.0x, 1.14x).
 */
function matchTemplateToLive(template: number[][], liveBuf: number[][]): number {
  const m = template.length;
  if (m < 5 || liveBuf.length < Math.ceil(m * 0.85)) return 0;

  const scales = [0.88, 1.0, 1.14];
  let bestSim = 0;
  const dim = template[0].length;

  for (const scale of scales) {
    const winLen = Math.round(m * scale);
    if (winLen < 5 || liveBuf.length < winLen) continue;
    const startIdx = liveBuf.length - winLen;

    let dotSum = 0;
    let activeFrames = 0;

    for (let i = 0; i < m; i++) {
      const tVec = template[i];
      // Map template frame i onto live window
      const liveIdx = startIdx + Math.min(winLen - 1, Math.round((i / Math.max(1, m - 1)) * (winLen - 1)));
      const lVec = liveBuf[liveIdx];

      let dot = 0;
      let lEnergy = 0;
      for (let d = 0; d < dim; d++) {
        dot += tVec[d] * lVec[d];
        lEnergy += lVec[d] * lVec[d];
      }
      if (lEnergy > 0.05) {
        dotSum += dot;
        activeFrames++;
      }
    }

    // Require at least 72% of template frames to have real live audio energy (prevents silence matching)
    if (activeFrames >= m * 0.72) {
      const sim = dotSum / m;
      if (sim > bestSim) bestSim = sim;
    }
  }

  return bestSim;
}

/**
 * Standalone 100% offline audio template recorder for recording a short musical passage (1–5s)
 * or custom voice phrase (0.4–4s) directly from the microphone.
 */
export class AudioTemplateRecorder {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private timer: number | null = null;
  private frames: Array<{ vec: number[]; rms: number }> = [];
  private featureKind: AudioFeatureKind = 'chroma';
  private startedAt = 0;
  private maxDurationMs = 5000;
  private onAutoFinish?: (result: { frames: number[][]; durationMs: number }) => void;

  async start(opts: {
    featureKind: AudioFeatureKind;
    maxDurationMs?: number;
    onProgress?: (elapsedMs: number, level: number) => void;
    onAutoFinish?: (result: { frames: number[][]; durationMs: number }) => void;
  }): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        throw new Error(
          'Browsers block Microphone access on plain http:// LAN links. Open Folio over https:// (or http://localhost:4173/ on this PC) to record audio triggers.',
        );
      }
      throw new Error('Microphone access is not available in this browser.');
    }

    this.cancel();
    this.featureKind = opts.featureKind;
    this.maxDurationMs = opts.maxDurationMs ?? 5000;
    this.onAutoFinish = opts.onAutoFinish;
    this.frames = [];

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: opts.featureKind === 'speech',
        autoGainControl: true,
      },
      video: false,
    });

    const audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.25;
    source.connect(analyser);

    this.stream = stream;
    this.audioCtx = audioCtx;
    this.startedAt = performance.now();

    const freqBuf = new Uint8Array(analyser.frequencyBinCount);
    const timeBuf = new Uint8Array(analyser.fftSize);

    this.timer = window.setInterval(() => {
      if (!this.audioCtx) return;
      analyser.getByteFrequencyData(freqBuf);
      analyser.getByteTimeDomainData(timeBuf);
      const rms = computeRms(timeBuf);
      const vec =
        this.featureKind === 'chroma'
          ? extractChromaFrame(freqBuf, this.audioCtx.sampleRate, analyser.fftSize)
          : extractSpeechFrame(freqBuf, this.audioCtx.sampleRate, analyser.fftSize);
      this.frames.push({ vec, rms });

      const elapsed = performance.now() - this.startedAt;
      opts.onProgress?.(elapsed, Math.min(1, rms * 3.2));

      if (elapsed >= this.maxDurationMs) {
        const res = this.stop();
        this.onAutoFinish?.(res);
      }
    }, 50);
  }

  stop(): { frames: number[][]; durationMs: number } {
    const rawFrames = this.frames;
    this.cleanup();

    if (rawFrames.length === 0) return { frames: [], durationMs: 0 };

    // Auto-trim leading & trailing silence relative to recording peak
    let peakRms = 0;
    for (const f of rawFrames) {
      if (f.rms > peakRms) peakRms = f.rms;
    }
    const gate = Math.max(0.015, peakRms * 0.16);
    let first = 0;
    while (first < rawFrames.length && rawFrames[first].rms < gate) first++;
    let last = rawFrames.length - 1;
    while (last > first && rawFrames[last].rms < gate) last--;

    const trimmed =
      last - first >= 5 ? rawFrames.slice(first, last + 1) : rawFrames;
    const frames = trimmed.map((f) => f.vec);
    return {
      frames,
      durationMs: frames.length * 50,
    };
  }

  cancel(): void {
    this.cleanup();
    this.frames = [];
  }

  private cleanup(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
  }
}

/** What the microphone hears now: 0 to 1, and the recording it is most like. */
export interface MicReading {
  level: number;
  match: number;
  label: string;
}
export const NO_SOUND: MicReading = { level: 0, match: 0, label: '' };

export interface MicHandsFreeOptions {
  mode: MicTriggerMode;
  /** 0.1..1.0 sensitivity (higher = easier to trigger) */
  sensitivity: number;
  cooldownMs: number;
  /** Recorded templates to match when mode is 'passage' or 'voice-phrase' */
  templates?: AudioTriggerTemplate[];
  /** Currently visible page numbers (used to scope per-page musical passage triggers) */
  visiblePages?: number[];
  onTrigger: (event: HandsFreeEvent, matchedLabel?: string) => void;
  onLevel?: (level: number, matchScore: number, matchedLabel: string) => void;
  /** It couldn't start again when Folio came back on screen. */
  onLost?: () => void;
}

/**
 * 100% Offline, Cross-Browser Microphone Hands-Free Controller:
 *  - 'passage':      Matches live music against recorded pitch-class chroma passages (per-page or global)
 *  - 'voice-phrase': Matches live voice against user-recorded custom phrases (no cloud Speech API needed!)
 *  - 'audio-peak':   Matches crisp foot-tap / clap volume peaks
 */
export class MicrophoneHandsFreeController {
  private stream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private timer: number | null = null;
  private lastTriggerAt = 0;
  private active = false;
  private options: MicHandsFreeOptions;
  private liveChromaBuf: number[][] = [];
  private liveSpeechBuf: number[][] = [];
  /** Counts starts and stops: a microphone that answers after a later one is turned off again. */
  private run = 0;
  private stopWatching: (() => void) | null = null;

  constructor(options: MicHandsFreeOptions) {
    this.options = options;
  }

  updateOptions(
    partial: Partial<
      Pick<MicHandsFreeOptions, 'mode' | 'sensitivity' | 'cooldownMs' | 'templates' | 'visiblePages'>
    >,
  ) {
    this.options = { ...this.options, ...partial };
  }

  async start(): Promise<void> {
    this.stop();
    if (!navigator.mediaDevices?.getUserMedia) {
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        throw new Error(
          'Browsers block Microphone access on plain http:// LAN links. Open Folio over https:// (or http://localhost:4173/ on this PC) to use Microphone triggers.',
        );
      }
      throw new Error('Microphone access is not available in this browser.');
    }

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
    const stream = await openMedia(
      {
        audio: {
          echoCancellation: false,
          noiseSuppression: this.options.mode === 'voice-phrase',
          autoGainControl: this.options.mode !== 'audio-peak',
        },
        video: false,
      },
      () => run === this.run,
    );
    if (!stream) return;
    this.active = true;
    this.lastTriggerAt = performance.now();
    this.liveChromaBuf = [];
    this.liveSpeechBuf = [];

    const audioCtx = new AudioContext();
    const source = audioCtx.createMediaStreamSource(stream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.25;
    source.connect(analyser);

    this.stream = stream;
    this.audioCtx = audioCtx;
    this.analyser = analyser;

    const timeBuf = new Uint8Array(analyser.fftSize);
    const freqBuf = new Uint8Array(analyser.frequencyBinCount);

    this.timer = window.setInterval(() => {
      if (!this.active || !this.analyser || !this.audioCtx) return;
      this.analyser.getByteTimeDomainData(timeBuf);

      if (this.options.mode === 'audio-peak') {
        let peak = 0;
        for (let i = 0; i < timeBuf.length; i++) {
          const amp = Math.abs((timeBuf[i] - 128) / 128);
          if (amp > peak) peak = amp;
        }
        this.options.onLevel?.(peak, 0, '');

        const threshold = 0.72 - this.options.sensitivity * 0.56;
        const now = performance.now();
        if (peak >= threshold && now - this.lastTriggerAt >= this.options.cooldownMs) {
          this.lastTriggerAt = now;
          this.options.onTrigger('next-page', 'Sound Peak');
        }
        return;
      }

      // Pattern matching mode ('passage' or 'voice-phrase')
      const rms = computeRms(timeBuf);
      const level = Math.min(1, rms * 3.2);
      // Nothing recorded to listen for yet: only the level is worth working out.
      if (!this.options.templates?.some((t) => t.kind === this.options.mode)) {
        this.options.onLevel?.(level, 0, '');
        return;
      }
      this.analyser.getByteFrequencyData(freqBuf);

      const isPassage = this.options.mode === 'passage';
      const frame = isPassage
        ? extractChromaFrame(freqBuf, this.audioCtx.sampleRate, analyser.fftSize)
        : extractSpeechFrame(freqBuf, this.audioCtx.sampleRate, analyser.fftSize);

      const ring = isPassage ? this.liveChromaBuf : this.liveSpeechBuf;
      ring.push(rms >= 0.014 ? frame : new Array<number>(frame.length).fill(0));
      if (ring.length > 130) ring.shift(); // Keep ~6.5s rolling window

      const allTemplates = this.options.templates ?? [];
      const visible = this.options.visiblePages ?? [];
      const eligible = allTemplates.filter((t) => {
        if (t.kind !== this.options.mode) return false;
        if (isPassage && t.pageNumber && visible.length > 0) {
          return visible.includes(t.pageNumber);
        }
        return true;
      });

      let bestScore = 0;
      let bestTpl: AudioTriggerTemplate | null = null;

      if (rms >= 0.012 && eligible.length > 0) {
        for (const tpl of eligible) {
          const score = matchTemplateToLive(tpl.frames, ring);
          if (score > bestScore) {
            bestScore = score;
            bestTpl = tpl;
          }
        }
      }

      this.options.onLevel?.(level, bestScore, bestTpl?.label ?? '');

      // Threshold: sensitivity 0.15 -> 0.90 (strict), sensitivity 0.55 -> 0.78, sensitivity 0.92 -> 0.66
      const threshold = 0.94 - this.options.sensitivity * 0.3;
      const now = performance.now();
      if (
        bestTpl &&
        bestScore >= threshold &&
        now - this.lastTriggerAt >= this.options.cooldownMs
      ) {
        this.lastTriggerAt = now;
        // Clear rolling buffer so the same audio tail cannot re-trigger immediately
        ring.length = 0;
        this.options.onTrigger(bestTpl.action, bestTpl.label);
      }
    }, 50);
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
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    this.analyser = null;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.liveChromaBuf = [];
    this.liveSpeechBuf = [];
  }
}
