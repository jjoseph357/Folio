import { allowMicrophone } from './audioSession';
import { chromaFrame, FRAME_MS, speechFrame, toDb } from './listening';

/**
 * The one microphone everything in Folio shares. On iPad a second one, opened while the first
 * is on, silences the first for good, so listening for page turns and recording a passage must
 * use the same.
 */

/** What is listened for: it decides how the browser cleans up the sound, and how it is read. */
export type MicKind = 'music' | 'speech' | 'taps';

export interface MicFrame {
  /** How many 50 ms steps this stands for: more than one after a quiet spell or a busy moment. */
  steps: number;
  /** Loudness, in decibels: the average, and the loudest instant. */
  db: number;
  peakDb: number;
  /** Louder than the room. */
  loud: boolean;
  /** The sound's notes or pitch bands (listening.ts); all zeros while quiet or for taps. */
  sound: number[];
}

/** 'deaf': it is on, but not a single sound comes from it, not even the room's. */
export type MicState = 'starting' | 'on' | 'deaf';

export interface MicListener {
  onFrame: (frame: MicFrame) => void;
  onState?: (state: MicState) => void;
  /** It stopped and couldn't be started again. */
  onLost?: () => void;
}

/** Below this nothing counts as sound (a silent room, through an iPad's own microphone). */
const QUIETEST = 0.0009;
/** A working microphone always has some noise. This little, for this long, means it isn't. */
const DEAD = 1e-6;
const DEAD_MS = 2500;
/** Quiet for this long, it is looked at a third as often. */
const RESTING_MS = 3000;

/** Why the microphone can't be used, in plain words. */
export function micProblem(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Folio isn’t allowed to use the microphone. On iPad and iPhone: Settings → Apps → Safari → Microphone → Ask or Allow. Then close Folio and open it again. On a computer, use the icon beside the address.';
  if (name === 'NotFoundError') return 'No microphone was found. Connect one, then try again.';
  if (name === 'NotReadableError' || name === 'AbortError')
    return 'Another app is using the microphone. Close it (or end the call), then try again.';
  return err instanceof Error && err.message ? err.message : 'The microphone could not start. Try again.';
}

class Microphone {
  private readonly listeners = new Set<MicListener>();
  private kind: MicKind = 'music';
  /** Counts starts and stops: a microphone that answers after a later one is turned off again. */
  private run = 0;
  private opening: Promise<void> | null = null;
  private release: (() => void) | null = null;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  // Kept for as long as it listens: a browser may drop a source nothing holds on to.
  private nodes: AudioNode[] = [];
  private timer: number | null = null;
  private stopWaking: () => void = () => undefined;
  private state: MicState = 'starting';
  private openedAt = 0;

  /** Starts listening. The answer stops it; the microphone goes off after the last one. */
  async listen(kind: MicKind, listener: MicListener): Promise<() => void> {
    const first = this.listeners.size === 0;
    this.listeners.add(listener);
    if (first) {
      this.kind = kind;
      document.addEventListener('visibilitychange', this.onVisibility);
    } else if (this.state !== 'starting') listener.onState?.(this.state);
    const stop = () => {
      if (!this.listeners.delete(listener) || this.listeners.size > 0) return;
      document.removeEventListener('visibilitychange', this.onVisibility);
      this.close();
    };
    try {
      await this.open();
    } catch (err) {
      stop();
      throw new Error(micProblem(err));
    }
    return stop;
  }

  /** Off while Folio is hidden, so it neither runs nor shows as in use behind another app. */
  private readonly onVisibility = () => {
    this.close();
    if (!document.hidden) this.open().catch(this.lose);
  };

  private readonly lose = () => {
    if (this.listeners.size === 0) return;
    const all = [...this.listeners];
    this.listeners.clear();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.close();
    for (const l of all) l.onLost?.();
  };

  private open(): Promise<void> {
    this.opening ??= this.start();
    return this.opening;
  }

  private async start(): Promise<void> {
    const run = ++this.run;
    this.tell('starting');
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        window.isSecureContext
          ? 'This browser has no microphone access.'
          : 'Browsers only allow the microphone on https:// addresses. Open Folio at its https:// address.',
      );
    }
    // Before asking: with Folio set to "playback" Safari would end the microphone at once.
    this.release ??= allowMicrophone();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        // Echo cancelling is made for calls: it turns music into mush.
        audio: {
          echoCancellation: false,
          noiseSuppression: this.kind === 'speech',
          autoGainControl: this.kind !== 'taps',
        },
        video: false,
      });
    } catch (err) {
      if (run !== this.run) return;
      throw err;
    }
    if (run !== this.run) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    this.openedAt = performance.now();
    stream.getAudioTracks().forEach((t) => t.addEventListener('ended', () => this.onEnded(run)));

    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    this.ctx = ctx;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    // Long enough to tell low notes apart, and for taps, that no moment goes unheard.
    analyser.fftSize = this.kind === 'speech' ? 2048 : 4096;
    analyser.smoothingTimeConstant = 0.25;
    // Led on to the speakers, silenced: Safari may not run a chain that ends nowhere.
    const silence = ctx.createGain();
    silence.gain.value = 0;
    source.connect(analyser).connect(silence).connect(ctx.destination);
    this.nodes = [source, analyser, silence];
    // Safari starts it asleep when the permission question came between the tap and here, and
    // puts it to sleep for a call or Siri. A touch always wakes it.
    const wake = () => {
      if (this.ctx === ctx && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => undefined);
    };
    ctx.addEventListener('statechange', wake);
    wake();
    this.watch(ctx, analyser, wake);
  }

  /** Looks at the sound 20 times a second, or less often while it is quiet. */
  private watch(ctx: AudioContext, analyser: AnalyserNode, wake: () => void): void {
    const wave = new Float32Array(analyser.fftSize);
    const spectrum = new Float32Array(analyser.frequencyBinCount);
    const nothing = new Array<number>(this.kind === 'speech' ? 16 : 12).fill(0);
    let last = performance.now();
    let heardAt = last;
    let aliveAt = last;
    /** About as loud as it has been lately: halves in 20 seconds. */
    let usual = 0;
    let armed = false;
    const arm = (on: boolean) => {
      if (on === armed) return;
      armed = on;
      for (const type of ['pointerup', 'touchend', 'keydown'] as const) {
        if (on) window.addEventListener(type, wake, true);
        else window.removeEventListener(type, wake, true);
      }
    };
    this.stopWaking = () => arm(false);
    const look = () => {
      const now = performance.now();
      const steps = Math.max(1, Math.min(6, Math.round((now - last) / FRAME_MS)));
      last = now;
      analyser.getFloatTimeDomainData(wave);
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < wave.length; i++) {
        const v = Math.abs(wave[i]);
        sum += v * v;
        if (v > peak) peak = v;
      }
      const rms = Math.sqrt(sum / wave.length);
      if (peak > DEAD) aliveAt = now;
      const asleep = ctx.state !== 'running';
      if (asleep) wake();
      arm(asleep);
      if (now - aliveAt > DEAD_MS) this.tell('deaf');
      else if (peak > DEAD) this.tell('on');

      usual = Math.max(rms, usual * Math.pow(0.5, (steps * FRAME_MS) / 20_000));
      const loud = rms > Math.max(QUIETEST, usual * 0.06);
      if (loud) heardAt = now;
      let sound = nothing;
      if (loud && this.kind !== 'taps') {
        analyser.getFloatFrequencyData(spectrum);
        sound = (this.kind === 'speech' ? speechFrame : chromaFrame)(spectrum, ctx.sampleRate, analyser.fftSize);
      }
      const frame: MicFrame = { steps, db: toDb(rms), peakDb: toDb(peak), loud, sound };
      for (const l of [...this.listeners]) l.onFrame(frame);
      const resting = this.kind !== 'taps' && now - heardAt > RESTING_MS;
      this.timer = window.setTimeout(look, resting ? FRAME_MS * 3 : this.kind === 'taps' ? 80 : FRAME_MS);
    };
    this.timer = window.setTimeout(look, FRAME_MS);
  }

  /** Safari ends it when another app takes the microphone: ask once more, then give up. */
  private onEnded(run: number): void {
    if (run !== this.run || document.hidden) return;
    const lasted = performance.now() - this.openedAt;
    this.close();
    if (lasted < 3000) this.lose();
    else this.open().catch(this.lose);
  }

  private tell(state: MicState): void {
    if (state === this.state) return;
    this.state = state;
    for (const l of [...this.listeners]) l.onState?.(state);
  }

  private close(): void {
    this.run++;
    this.opening = null;
    this.state = 'starting';
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.stopWaking();
    for (const n of this.nodes) n.disconnect();
    this.nodes = [];
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed') ctx.close().catch(() => undefined);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    // Only once the microphone is off: telling Safari sooner would end it noisily.
    this.release?.();
    this.release = null;
  }
}

export const microphone = new Microphone();
