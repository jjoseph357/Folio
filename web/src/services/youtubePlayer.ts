import { PLAYER_ORIGIN } from './youtube';

/**
 * Talks to YouTube's player in its frame, by the messages YouTube's own script sends it. That
 * script isn't loaded: it would run inside Folio, beside the library and its keys. If the player
 * ever stops answering, it still plays; only starting over, repeating and the title are gone.
 *
 * Nothing here polls: the player says where it is a few times a second, only while it plays.
 */

export interface PlayerState {
  /** It answers. */
  ready: boolean;
  playing: boolean;
  /** YouTube's title of the video, once known. */
  title: string;
}

export interface Loop {
  start: number;
  /** Null: the end of the video, whenever that comes. */
  end: number | null;
}

interface Info {
  currentTime?: unknown;
  duration?: unknown;
  playerState?: unknown;
  playbackRate?: unknown;
  videoData?: { title?: unknown };
}

const ENDED = 0;
const PLAYING = 1;
const BUFFERING = 3;
/** After going back to the start, news from before it may still arrive. */
const SETTLE_MS = 600;

export class YouTubePlayer {
  private state: PlayerState = { ready: false, playing: false, title: '' };
  private loop: Loop | null = null;
  private rate = 1;
  private ended = false;
  /** It has played, or was told to. Until then it is sent nowhere: that alone would start it. */
  private started = false;
  /** Where it was, and when that was so. */
  private at = { sec: 0, when: 0 };
  private jumpedAt = -Infinity;
  private helloTimer: number | undefined;
  private endTimer: number | undefined;

  constructor(
    private readonly frame: HTMLIFrameElement,
    private readonly onChange: (state: PlayerState) => void,
    /** It did something it was asked: played, paused, went elsewhere. */
    private readonly onActed: () => void,
  ) {
    window.addEventListener('message', this.onMessage);
    frame.addEventListener('load', this.hello);
  }

  dispose(): void {
    window.removeEventListener('message', this.onMessage);
    this.frame.removeEventListener('load', this.hello);
    window.clearTimeout(this.helloTimer);
    window.clearTimeout(this.endTimer);
  }

  /** Where the recording is now, in seconds. */
  now(): number {
    const { sec, when } = this.at;
    return this.state.playing ? sec + ((performance.now() - when) / 1000) * this.rate : sec;
  }

  pause(): void {
    this.command('pauseVideo');
  }

  /** Plays from there, whatever it was doing. */
  playFrom(sec: number): void {
    this.started = true;
    this.jump(sec);
    this.command('playVideo');
  }

  /** Plays this part over and over, from when it is first played; null plays on. */
  setLoop(loop: Loop | null): void {
    this.loop = loop;
    window.clearTimeout(this.endTimer);
    if (!loop || !this.started) return;
    const now = this.now();
    if (this.ended) this.playFrom(loop.start);
    else if (loop.end !== null && (now < loop.start || now >= loop.end)) this.jump(loop.start);
    else this.awaitEnd();
  }

  private jump(sec: number): void {
    this.jumpedAt = performance.now();
    this.at = { sec, when: this.jumpedAt };
    this.command('seekTo', sec, true);
    this.awaitEnd();
  }

  /** One timer for the end of the part, set again with each word from the player. */
  private awaitEnd(): void {
    window.clearTimeout(this.endTimer);
    const { loop } = this;
    if (!loop || loop.end === null || !this.state.playing) return;
    const left = (loop.end - this.now()) / this.rate;
    this.endTimer = window.setTimeout(() => this.jump(loop.start), Math.max(0, left * 1000));
  }

  /** The player answers once greeted, but may not be listening yet: a few tries, then no more. */
  private readonly hello = (): void => {
    window.clearTimeout(this.helloTimer);
    this.started = false;
    this.update({ ready: false, playing: false });
    let tries = 0;
    const greet = () => {
      if (this.state.ready || tries++ > 20) return;
      this.post({ event: 'listening' });
      this.helloTimer = window.setTimeout(greet, 250);
    };
    greet();
  };

  private command(func: string, ...args: unknown[]): void {
    if (this.state.ready) this.post({ event: 'command', func, args });
  }

  private post(message: object): void {
    this.frame.contentWindow?.postMessage(JSON.stringify({ ...message, id: 1, channel: 'widget' }), PLAYER_ORIGIN);
  }

  private readonly onMessage = (e: MessageEvent): void => {
    if (e.origin !== PLAYER_ORIGIN || e.source !== this.frame.contentWindow || typeof e.data !== 'string') return;
    let info: Info | null | undefined;
    try {
      info = (JSON.parse(e.data) as { info?: Info | null }).info;
    } catch {
      return;
    }
    if (!this.state.ready) this.update({ ready: true });
    if (!info || typeof info !== 'object') return;
    if (typeof info.playbackRate === 'number' && info.playbackRate > 0) this.rate = info.playbackRate;
    const now = performance.now();
    const settling = now - this.jumpedAt < SETTLE_MS;
    const stale = settling && !!this.loop && this.loop.end !== null && Number(info.currentTime) >= this.loop.end;
    if (typeof info.currentTime === 'number' && !stale) {
      this.at = { sec: info.currentTime, when: now };
    }
    if (typeof info.playerState === 'number') {
      const playing = info.playerState === PLAYING || (info.playerState === BUFFERING && this.state.playing);
      // Where it stood still counts from now on, not from when it was last heard of.
      if (playing !== this.state.playing) this.at = { sec: this.now(), when: now };
      this.ended = info.playerState === ENDED;
      this.update({ playing });
      this.onActed();
      if (playing && !this.started) {
        this.started = true;
        if (this.loop && this.loop.end !== null) this.jump(this.loop.start);
      }
      // Also for a part marked to end where the video does: it may be over before its timer.
      if (this.ended && this.loop) this.playFrom(this.loop.start);
    }
    if (typeof info.videoData?.title === 'string') this.update({ title: info.videoData.title.trim() });
    this.awaitEnd();
  };

  private update(change: Partial<PlayerState>): void {
    const next = { ...this.state, ...change };
    if (next.ready === this.state.ready && next.playing === this.state.playing && next.title === this.state.title) return;
    this.state = next;
    this.onChange(next);
  }
}
