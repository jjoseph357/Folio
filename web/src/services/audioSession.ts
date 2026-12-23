/**
 * What Safari on iPad and iPhone is told Folio uses sound for. "playback" makes the metronome
 * heard with Silent Mode on, but it also ends every microphone at once (Audio Session API,
 * "Microphone MediaStreamTrack"), so a microphone in use always comes first.
 */
type SessionType = 'auto' | 'playback' | 'play-and-record';

let microphones = 0;
let playing = false;

function tell(): void {
  const type: SessionType = microphones > 0 ? 'play-and-record' : playing ? 'playback' : 'auto';
  try {
    const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (session && session.type !== type) session.type = type;
  } catch {
    // Not in this browser: nothing to tell.
  }
}

/** Folio plays sound: clicks are heard with Silent Mode on. */
export function allowPlayback(): void {
  playing = true;
  tell();
}

/** Call before asking for the microphone, and the answer once it is off again. */
export function allowMicrophone(): () => void {
  microphones++;
  tell();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    microphones--;
    tell();
  };
}
