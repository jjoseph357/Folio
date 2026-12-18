import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Loader2, X } from 'lucide-react';

type Detect = (video: HTMLVideoElement) => Promise<string | null>;

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>;
}
interface BarcodeDetectorClass {
  new (options: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats(): Promise<string[]>;
}

/** The browser's own QR reader where there is one; otherwise a small JS one, loaded now. */
async function makeDetector(): Promise<Detect> {
  const Native = (window as unknown as { BarcodeDetector?: BarcodeDetectorClass }).BarcodeDetector;
  if (Native) {
    try {
      if ((await Native.getSupportedFormats()).includes('qr_code')) {
        const detector = new Native({ formats: ['qr_code'] });
        return async (video) => (await detector.detect(video))[0]?.rawValue ?? null;
      }
    } catch {
      // Fall back below
    }
  }
  const jsQR = (await import('jsqr')).default;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return async (video) => {
    const w0 = video.videoWidth;
    const h0 = video.videoHeight;
    if (!ctx || !w0 || !h0) return null;
    // A smaller picture reads just as well and costs a fraction of the work (and battery).
    const scale = Math.min(1, 640 / Math.max(w0, h0));
    const w = Math.round(w0 * scale);
    const h = Math.round(h0 * scale);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.drawImage(video, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    return jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' })?.data ?? null;
  };
}

/** How often a frame is read, and how long the camera stays on without finding anything. */
const READ_EVERY_MS = 160;
const GIVE_UP_AFTER_MS = 60_000;

type Phase =
  | { kind: 'starting' }
  | { kind: 'scanning' }
  | { kind: 'paused' }
  | { kind: 'error'; message: string };

function cameraError(err: unknown): string {
  const name = (err as DOMException)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return "Folio isn't allowed to use the camera. Allow it for this site in your browser's settings (on iPad: Settings › Apps › Safari › Camera), or type the code instead.";
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No camera found. Type the code instead.';
  }
  if (name === 'NotReadableError') {
    return 'The camera is busy in another app. Close it there and try again.';
  }
  return 'The camera could not be started. Type the code instead.';
}

/**
 * Reads a friend's QR code with the camera. `onResult` gets each code read and says whether it
 * was a Folio one (then the scanner closes); the camera turns off as soon as it's not needed.
 */
const QrScannerDialog: React.FC<{
  onResult: (text: string) => boolean;
  onClose: () => void;
}> = ({ onResult, onClose }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'starting' });
  const [hint, setHint] = useState<string | null>(null);
  const [run, setRun] = useState(0); // bumped by "Scan again"
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: number | null = null;
    let hintTimer: number | null = null;
    let lastWrong = '';

    const stop = () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      if (hintTimer !== null) window.clearTimeout(hintTimer);
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      document.removeEventListener('visibilitychange', onHidden);
    };
    // Never keep the camera on in the background.
    const onHidden = () => {
      if (document.hidden) {
        stop();
        setPhase({ kind: 'paused' });
      }
    };
    document.addEventListener('visibilitychange', onHidden);

    (async () => {
      setPhase({ kind: 'starting' });
      try {
        const [media, detect] = await Promise.all([
          navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          }),
          makeDetector(),
        ]);
        if (stopped) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = media;
        const video = videoRef.current;
        if (!video) return stop();
        video.srcObject = media;
        await video.play().catch(() => undefined);
        setPhase({ kind: 'scanning' });
        const startedAt = Date.now();

        const tick = async () => {
          if (stopped) return;
          if (Date.now() - startedAt > GIVE_UP_AFTER_MS) {
            stop();
            setPhase({ kind: 'paused' });
            return;
          }
          let text: string | null = null;
          try {
            if (video.readyState >= 2) text = await detect(video);
          } catch {
            text = null;
          }
          if (stopped) return;
          if (text) {
            if (onResultRef.current(text)) {
              stop();
              return;
            }
            if (text !== lastWrong) {
              lastWrong = text;
              setHint("That's not a Folio friend code");
              if (hintTimer !== null) window.clearTimeout(hintTimer);
              hintTimer = window.setTimeout(() => setHint(null), 2500);
            }
          }
          timer = window.setTimeout(tick, READ_EVERY_MS);
        };
        tick();
      } catch (err) {
        if (!stopped) {
          stop();
          setPhase({ kind: 'error', message: cameraError(err) });
        }
      }
    })();

    return stop;
  }, [run]);

  const close = useCallback(() => {
    dialogRef.current?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="qr-scan-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,420px)]"
    >
      <div className="flex flex-col gap-3 p-5">
        <div className="flex items-center justify-between">
          <h2 id="qr-scan-title" className="flex items-center gap-2 text-sm font-semibold">
            <Camera className="h-4 w-4 text-[var(--accent)]" /> Scan a friend&rsquo;s code
          </h2>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="relative aspect-square w-full overflow-hidden rounded-2xl bg-black">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            aria-hidden
            className={`h-full w-full object-cover ${phase.kind === 'scanning' ? '' : 'opacity-0'}`}
          />
          {phase.kind === 'scanning' && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-[18%] rounded-2xl border-2 border-white/85 shadow-[0_0_0_999px_rgba(0,0,0,0.35)]"
            />
          )}
          {phase.kind !== 'scanning' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-xs text-white/85">
              {phase.kind === 'starting' && (
                <>
                  <Loader2 className="h-6 w-6 animate-spin" />
                  <span>Starting the camera…</span>
                </>
              )}
              {phase.kind === 'paused' && (
                <>
                  <span>The camera turned off to save battery.</span>
                  <button
                    type="button"
                    onClick={() => setRun((n) => n + 1)}
                    className="rounded-xl bg-white px-4 py-2 text-xs font-semibold text-black"
                  >
                    Scan again
                  </button>
                </>
              )}
              {phase.kind === 'error' && <span className="leading-relaxed">{phase.message}</span>}
            </div>
          )}
          {hint && (
            <p
              role="status"
              className="absolute inset-x-3 bottom-3 rounded-lg bg-black/70 px-3 py-1.5 text-center text-[11px] text-white"
            >
              {hint}
            </p>
          )}
        </div>

        <p className="text-center text-[11px] leading-relaxed text-[var(--text-muted)]">
          On your friend&rsquo;s device: Folio › Friends › <strong>My QR code</strong>.
        </p>
      </div>
    </dialog>
  );
};

export default QrScannerDialog;
