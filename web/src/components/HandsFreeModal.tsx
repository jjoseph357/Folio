import React, { useEffect, useRef, useState } from 'react';
import {
  BatteryWarning,
  ChevronDown,
  Camera,
  Eye,
  Mic,
  MoveHorizontal,
  Music,
  Square,
  Trash2,
  TriangleAlert,
  Volume2,
  Waves,
  X,
} from 'lucide-react';
import { WindowHeader } from './WindowHeader';
import {
  AudioTemplateRecorder,
  type AudioTriggerTemplate,
  type CameraGestureMode,
  type CameraMetrics,
  type MicReading,
  type MicTriggerMode,
} from '../services/handsFree';
import { matchNeeded } from '../services/listening';
import { safeUuid } from '../utils/uuid';
import { useSignal, type Signal } from '../utils/signal';

interface HandsFreeModalProps {
  open: boolean;
  currentPage: number;
  cameraEnabled: boolean;
  cameraMode: CameraGestureMode;
  cameraStream: MediaStream | null;
  cameraSensitivity: number;
  cameraMetrics: Signal<CameraMetrics>;
  micEnabled: boolean;
  micMode: MicTriggerMode;
  micSensitivity: number;
  micReading: Signal<MicReading>;
  passageTemplates: AudioTriggerTemplate[];
  voiceTemplates: AudioTriggerTemplate[];
  error: { from: 'camera' | 'mic'; text: string } | null;
  onToggleCamera: () => void;
  onCameraModeChange: (mode: CameraGestureMode) => void;
  onCameraSensitivityChange: (v: number) => void;
  onToggleMic: () => void;
  /** Closes this window and learns the turns while the piece is played. */
  onLearnTurns: () => void;
  /** Forgets how a page ends, or all of them. */
  onForgetLearned: (pageNumber: number | null) => void;
  onMicModeChange: (m: MicTriggerMode) => void;
  onMicSensitivityChange: (v: number) => void;
  onSavePassageTemplate: (tpl: AudioTriggerTemplate) => void;
  onDeletePassageTemplate: (id: string) => void;
  onSaveVoiceTemplate: (tpl: AudioTriggerTemplate) => void;
  onDeleteVoiceTemplate: (id: string) => void;
  onClose: () => void;
}

const CAMERA_MODES: Array<{
  id: CameraGestureMode;
  label: string;
  hint: string;
  icon: React.ReactNode;
}> = [
  {
    id: 'head-tilt',
    label: 'Head Tilt / Wave',
    hint: 'Tilt head or wave hand right → Next, left → Prev',
    icon: <Waves className="h-3.5 w-3.5" />,
  },
  {
    id: 'look-lr',
    label: 'Look Left / Right',
    hint: 'Glance or turn right → Next, glance left → Prev',
    icon: <MoveHorizontal className="h-3.5 w-3.5" />,
  },
  {
    id: 'blink',
    label: 'Blink / Wink',
    hint: 'Double blink or hold blink (~0.35s) → Next · Left wink → Prev',
    icon: <Eye className="h-3.5 w-3.5" />,
  },
];

type RecordingTarget =
  | { kind: 'passage'; pageScoped: boolean }
  | { kind: 'voice-phrase'; action: 'next-page' | 'prev-page' };

/** What the camera sees. Changes 14 times a second, so it draws on its own. */
function CameraMeters({ mode, metrics }: { mode: CameraGestureMode; metrics: Signal<CameraMetrics> }) {
  const now = useSignal(metrics);
  return (
    <>
      {mode === 'head-tilt' && (
        <>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="w-10 text-[var(--text-muted)]">Prev</span>
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                style={{ width: `${Math.round(now.leftEnergy * 100)}%` }}
                className="h-full bg-blue-500 transition-[width] duration-75"
              />
            </div>
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="w-10 text-[var(--text-muted)]">Next</span>
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                style={{ width: `${Math.round(now.rightEnergy * 100)}%` }}
                className="h-full bg-amber-500 transition-[width] duration-75"
              />
            </div>
          </div>
        </>
      )}

      {mode === 'look-lr' && (
        <div className="flex flex-col gap-1 text-[11px]">
          <div className="flex justify-between text-[10px] text-[var(--text-muted)]">
            <span>◀ Look Left (Prev)</span>
            <span>Look Right (Next) ▶</span>
          </div>
          <div className="relative h-2.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
            <div className="absolute inset-y-0 left-1/2 w-px bg-[var(--border-subtle)]" />
            <div
              style={{
                left: `${50 + Math.min(0, now.gazeBalance) * 50}%`,
                width: `${Math.abs(now.gazeBalance) * 50}%`,
              }}
              className={`absolute inset-y-0 transition-all duration-75 ${
                now.gazeBalance >= 0 ? 'bg-amber-500' : 'bg-blue-500'
              }`}
            />
          </div>
        </div>
      )}

      {mode === 'blink' && (
        <div className="flex items-center gap-2 text-[11px]">
          <span className="w-10 text-[var(--text-muted)]">Blink</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
            <div
              style={{ width: `${Math.round(now.blinkLevel * 100)}%` }}
              className="h-full bg-emerald-500 transition-[width] duration-75"
            />
          </div>
        </div>
      )}
    </>
  );
}

/** What the microphone hears. Changes 20 times a second, so it draws on its own. */
function MicMeters({
  mode,
  reading,
  thresholdPct,
}: {
  mode: MicTriggerMode;
  reading: Signal<MicReading>;
  thresholdPct: number;
}) {
  const { level, needed, match, label, state } = useSignal(reading);
  return (
    <>
      {state === 'deaf' && (
        <p role="alert" className="flex gap-2 rounded-xl bg-amber-500/15 px-3 py-2 text-xs leading-relaxed">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-[light-dark(#b45309,#fbbf24)]" aria-hidden />
          <span>
            The microphone is on, but nothing comes from it. Tap Listening to turn it off, then on again. If that
            doesn’t help, close other apps that use it, or unplug the headset.
          </span>
        </p>
      )}
      <div className="flex items-center gap-2 text-[11px]">
        <span className="w-12 text-[var(--text-muted)]">Hears</span>
        <div className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
          <div style={{ width: `${Math.round(level * 100)}%` }} className="h-full bg-emerald-500" />
          {mode === 'audio-peak' && state === 'on' && (
            <div
              title="How loud a tap or clap has to be"
              style={{ left: `${Math.round(needed * 100)}%` }}
              className="absolute inset-y-0 w-0.5 bg-[var(--text-primary)]"
            />
          )}
        </div>
      </div>

      {mode !== 'audio-peak' && (
        <div className="flex items-center gap-2 text-[11px]">
          <span className="w-12 text-[var(--text-muted)]">Match</span>
          <div className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
            <div
              style={{ width: `${Math.min(100, Math.round(match * 100))}%` }}
              className="h-full bg-[var(--accent)]"
            />
            <div
              title={`Trigger threshold (${thresholdPct}%)`}
              style={{ left: `${thresholdPct}%` }}
              className="absolute inset-y-0 w-0.5 bg-[var(--text-primary)]"
            />
          </div>
          <span className="w-9 text-right text-[10px] font-semibold tabular-nums text-[var(--text-muted)]">
            {Math.round(match * 100)}%
          </span>
        </div>
      )}

      {label && mode !== 'audio-peak' && (
        <p className="text-[10px] text-[var(--text-muted)]">
          Closest match: <span className="font-semibold text-[var(--text-primary)]">{label}</span> (triggers at {thresholdPct}%)
        </p>
      )}
    </>
  );
}

export const HandsFreeModal: React.FC<HandsFreeModalProps> = ({
  open,
  currentPage,
  cameraEnabled,
  cameraMode,
  cameraStream,
  cameraSensitivity,
  cameraMetrics,
  micEnabled,
  micMode,
  micSensitivity,
  micReading,
  passageTemplates,
  voiceTemplates,
  error,
  onToggleCamera,
  onCameraModeChange,
  onCameraSensitivityChange,
  onToggleMic,
  onLearnTurns,
  onForgetLearned,
  onMicModeChange,
  onMicSensitivityChange,
  onSavePassageTemplate,
  onDeletePassageTemplate,
  onSaveVoiceTemplate,
  onDeleteVoiceTemplate,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const recorderRef = useRef<AudioTemplateRecorder | null>(null);

  const [passagePageScoped, setPassagePageScoped] = useState(true);
  const [recording, setRecording] = useState<{
    target: RecordingTarget;
    elapsedMs: number;
    level: number;
  } | null>(null);
  const [recordError, setRecordError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      recorderRef.current?.cancel();
      setRecording(null);
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    return () => {
      recorderRef.current?.cancel();
    };
  }, []);

  // The preview plays only while it shows: a hidden one still decodes every camera frame.
  useEffect(() => {
    const video = previewVideoRef.current;
    if (!video) return;
    const stream = open ? cameraStream : null;
    if (video.srcObject !== stream) video.srcObject = stream;
    if (stream) {
      video.play().catch(() => undefined);
    }
  }, [cameraStream, open]);

  const commitRecorded = (
    target: RecordingTarget,
    result: { frames: number[][]; durationMs: number },
  ) => {
    setRecording(null);
    if (result.frames.length < 5) {
      setRecordError('Recording was too short or silent — try speaking or playing a bit louder.');
      return;
    }
    setRecordError(null);

    if (target.kind === 'passage') {
      const pageNum = target.pageScoped ? currentPage : null;
      const tpl: AudioTriggerTemplate = {
        id: safeUuid(),
        kind: 'passage',
        featureKind: 'chroma',
        action: 'next-page',
        label: pageNum ? `Page ${pageNum} Passage` : 'Any Page Passage',
        pageNumber: pageNum,
        durationMs: result.durationMs,
        frames: result.frames,
        createdAt: Date.now(),
      };
      onSavePassageTemplate(tpl);
    } else {
      const tpl: AudioTriggerTemplate = {
        id: safeUuid(),
        kind: 'voice-phrase',
        featureKind: 'speech',
        action: target.action,
        label: target.action === 'next-page' ? 'Custom "Next" Phrase' : 'Custom "Prev" Phrase',
        pageNumber: null,
        durationMs: result.durationMs,
        frames: result.frames,
        createdAt: Date.now(),
      };
      onSaveVoiceTemplate(tpl);
    }
  };

  const startRecording = async (target: RecordingTarget) => {
    setRecordError(null);
    recorderRef.current?.cancel();
    const rec = new AudioTemplateRecorder();
    recorderRef.current = rec;
    const isPassage = target.kind === 'passage';
    setRecording({ target, elapsedMs: 0, level: 0 });
    try {
      await rec.start({
        featureKind: isPassage ? 'chroma' : 'speech',
        maxDurationMs: isPassage ? 5000 : 3500,
        onProgress: (elapsedMs, level) => {
          setRecording((cur) => (cur ? { ...cur, elapsedMs, level } : null));
        },
        onAutoFinish: (res) => commitRecorded(target, res),
        onLost: () => {
          setRecording(null);
          setRecordError('The microphone stopped. Try recording again.');
        },
      });
    } catch (err) {
      setRecording(null);
      setRecordError(err instanceof Error ? err.message : 'Could not access microphone');
    }
  };

  const stopRecordingNow = () => {
    if (!recording || !recorderRef.current) return;
    const target = recording.target;
    const res = recorderRef.current.stop();
    commitRecorded(target, res);
  };

  const activeCameraMeta =
    CAMERA_MODES.find((m) => m.id === cameraMode) ?? CAMERA_MODES[0];

  const recorded = passageTemplates.filter((t) => !t.learned);
  const learnedPages = [...new Set(passageTemplates.filter((t) => t.learned).map((t) => t.pageNumber ?? 0))]
    .sort((x, y) => x - y)
    .map((page) => ({ page, repeats: passageTemplates.some((t) => t.learned && t.pageNumber === page && t.repeats) }));
  const nextVoiceTpl = voiceTemplates.find((t) => t.action === 'next-page') ?? null;
  const prevVoiceTpl = voiceTemplates.find((t) => t.action === 'prev-page') ?? null;
  const matchThresholdPct = Math.round(matchNeeded(micSensitivity) * 100);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby="handsfree-dialog-title"
      onClose={onClose}
      className="folio-dialog !max-w-[min(94vw,560px)]"
    >
      <div className="flex min-h-0 flex-col">
        <WindowHeader
          id="handsfree-dialog-title"
          title="Hands-Free Page Turning"
          onClose={onClose}
        />

        <div className="folio-window-body flex flex-col gap-4 px-5 pt-4 pb-5 sm:px-6 sm:pb-6">
          {/* Short Battery Consumption Notice */}
          <div className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
            <BatteryWarning className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            <span>
              Keeping the camera or microphone active uses a bit more battery — turn hands-free off
              when you finish playing.
            </span>
          </div>

          {typeof window !== 'undefined' && !window.isSecureContext && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-600 dark:text-amber-400">
              <p className="font-semibold">HTTPS required for Camera &amp; Microphone</p>
              <p className="mt-0.5 leading-relaxed opacity-90">
                Safari and Chrome block camera &amp; mic access on plain{' '}
                <code>http://</code> LAN addresses for security. They unlock automatically on{' '}
                <code>https://</code> or on <code>http://localhost:4173/</code> on the host PC.
              </p>
            </div>
          )}

          {/* Camera Gesture Card */}
          <section className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--accent)]">
                  <Camera className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold">Camera Gestures</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">{activeCameraMeta.hint}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onToggleCamera}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors pointer-coarse:min-h-11 pointer-coarse:px-4 ${
                  cameraEnabled
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                }`}
              >
                {cameraEnabled ? 'Active' : 'Enable'}
              </button>
            </div>

            {error?.from === 'camera' && (
              <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-[light-dark(#b91c1c,#fca5a5)]">
                {error.text}
              </p>
            )}

            {/* 3 Camera Gesture Options */}
            <div className="grid grid-cols-3 gap-1.5">
              {CAMERA_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onCameraModeChange(m.id)}
                  aria-pressed={cameraMode === m.id}
                  className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-[11px] font-semibold transition-colors pointer-coarse:min-h-11 ${
                    cameraMode === m.id
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                  }`}
                >
                  {m.icon}
                  <span className="truncate">{m.label}</span>
                </button>
              ))}
            </div>

            {cameraEnabled && (
              <div className="flex items-center gap-3">
                <div className="relative h-20 w-28 shrink-0 overflow-hidden rounded-xl bg-black">
                  <video
                    ref={previewVideoRef}
                    muted
                    playsInline
                    className="h-full w-full -scale-x-100 object-cover"
                  />
                  {cameraMode === 'head-tilt' && (
                    <>
                      <div className="pointer-events-none absolute inset-y-0 left-0 w-[36%] border-r border-dashed border-white/40 bg-blue-500/10" />
                      <div className="pointer-events-none absolute inset-y-0 right-0 w-[36%] border-l border-dashed border-white/40 bg-amber-500/10" />
                    </>
                  )}
                  {cameraMode === 'look-lr' && (
                    <div className="pointer-events-none absolute inset-x-[22%] top-[16%] bottom-[26%] rounded-lg border border-dashed border-amber-400/70" />
                  )}
                  {cameraMode === 'blink' && (
                    <div className="pointer-events-none absolute inset-x-[26%] top-[24%] bottom-[46%] rounded-md border border-dashed border-emerald-400/80 bg-emerald-500/10" />
                  )}
                </div>

                <div className="flex flex-1 flex-col gap-2">
                  {open && <CameraMeters mode={cameraMode} metrics={cameraMetrics} />}

                  <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span>Sensitivity</span>
                    <input
                      type="range"
                      aria-label="Camera gesture sensitivity"
                      min={0.15}
                      max={0.95}
                      step={0.05}
                      value={cameraSensitivity}
                      onChange={(e) => onCameraSensitivityChange(Number(e.target.value))}
                      className="w-32"
                    />
                  </label>
                </div>
              </div>
            )}
          </section>

          {/* Microphone Trigger Card (100% Offline Audio Matching) */}
          <section className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--accent)]">
                  <Mic className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold">Microphone Trigger</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Turns the page when it hears the end of it, a word you choose, or a tap or clap. The sound
                    never leaves this device.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onToggleMic}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors pointer-coarse:min-h-11 pointer-coarse:px-4 ${
                  micEnabled
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
                }`}
              >
                {micEnabled ? 'Listening' : 'Enable'}
              </button>
            </div>

            {(error?.from === 'mic' || recordError) && (
              <p role="alert" className="rounded-xl bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-[light-dark(#b91c1c,#fca5a5)]">
                {recordError || error?.text}
              </p>
            )}

            {/* What to listen for */}
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => onMicModeChange('passage')}
                aria-pressed={micMode === 'passage'}
                className={`flex items-center justify-center gap-1 rounded-xl px-2 py-2 text-[11px] font-semibold transition-colors pointer-coarse:min-h-11 ${
                  micMode === 'passage'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-elevated)] hover:opacity-85'
                }`}
              >
                <Music className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">The Music</span>
              </button>
              <button
                type="button"
                onClick={() => onMicModeChange('voice-phrase')}
                aria-pressed={micMode === 'voice-phrase'}
                className={`flex items-center justify-center gap-1 rounded-xl px-2 py-2 text-[11px] font-semibold transition-colors pointer-coarse:min-h-11 ${
                  micMode === 'voice-phrase'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-elevated)] hover:opacity-85'
                }`}
              >
                <Mic className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">A Word</span>
              </button>
              <button
                type="button"
                onClick={() => onMicModeChange('audio-peak')}
                aria-pressed={micMode === 'audio-peak'}
                className={`flex items-center justify-center gap-1 rounded-xl px-2 py-2 text-[11px] font-semibold transition-colors pointer-coarse:min-h-11 ${
                  micMode === 'audio-peak'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-elevated)] hover:opacity-85'
                }`}
              >
                <Volume2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Tap or Clap</span>
              </button>
            </div>

            {/* Mode 1: Record Musical Passage */}
            {micMode === 'passage' && (
              <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                  Play the piece and turn the pages as you always do. Folio remembers how each page ends, and turns it
                  for you from then on.
                </p>
                <button
                  type="button"
                  onClick={onLearnTurns}
                  disabled={recording !== null}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
                >
                  <Music className="h-4 w-4" aria-hidden />
                  {learnedPages.length > 0 ? 'Learn More Turns While I Play' : 'Learn My Turns While I Play'}
                </button>

                {learnedPages.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold">
                        Knows the end of {learnedPages.length === 1 ? '1 page' : `${learnedPages.length} pages`}
                      </h3>
                      <button
                        type="button"
                        onClick={() => onForgetLearned(null)}
                        className="-my-2 min-h-11 px-2 text-xs font-medium underline underline-offset-2"
                      >
                        Forget All
                      </button>
                    </div>
                    <ul aria-label="Pages Folio turns" className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                      {learnedPages.map(({ page, repeats }) => (
                        <li key={page}>
                          <button
                            type="button"
                            onClick={() => onForgetLearned(page)}
                            title={`Forget how page ${page} ends${repeats ? '. It may turn early: the same music comes earlier on the page' : ''}`}
                            aria-label={`Forget page ${page}${repeats ? ', which may turn early' : ''}`}
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-[var(--bg-canvas)] px-3 text-xs font-medium ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-elevated)] pointer-coarse:min-h-11"
                          >
                            {repeats && (
                              <TriangleAlert className="h-3.5 w-3.5 text-[light-dark(#b45309,#fbbf24)]" aria-hidden />
                            )}
                            Page {page} <X className="h-3 w-3" aria-hidden />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <details className="group" open={recorded.length > 0 || undefined}>
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 text-xs font-medium [&::-webkit-details-marker]:hidden">
                    <ChevronDown className="h-3.5 w-3.5 -rotate-90 group-open:rotate-0" aria-hidden />
                    Record one passage yourself
                  </summary>
                <div className="flex flex-col gap-2.5">
                <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                  Play the last 2 to 5 seconds before the turn.
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-full bg-[var(--bg-elevated)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setPassagePageScoped(true)}
                      className={`rounded-full px-2.5 py-1 font-semibold pointer-coarse:min-h-10 ${
                        passagePageScoped
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      Page {currentPage} Only
                    </button>
                    <button
                      type="button"
                      onClick={() => setPassagePageScoped(false)}
                      className={`rounded-full px-2.5 py-1 font-semibold pointer-coarse:min-h-10 ${
                        !passagePageScoped
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      Any Page
                    </button>
                  </div>

                  {recording?.target.kind === 'passage' ? (
                    <button
                      type="button"
                      onClick={stopRecordingNow}
                      className="inline-flex items-center gap-1.5 rounded-full bg-red-600 px-3.5 py-1.5 pointer-coarse:min-h-11 text-xs font-semibold text-white"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      Stop ({(recording.elapsedMs / 1000).toFixed(1)}s / 5s)
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={recording !== null}
                      onClick={() =>
                        startRecording({ kind: 'passage', pageScoped: passagePageScoped })
                      }
                      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 pointer-coarse:min-h-11 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
                    >
                      <span className="h-2 w-2 rounded-full bg-red-500 ring-2 ring-white/70" />
                      Record Passage
                    </button>
                  )}
                </div>

                {recording?.target.kind === 'passage' && (
                  <div className="flex items-center gap-2 text-[11px] text-red-500">
                    <span className="font-semibold">Recording…</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                      <div
                        style={{ width: `${Math.round(recording.level * 100)}%` }}
                        className="h-full bg-red-500 transition-[width] duration-75"
                      />
                    </div>
                  </div>
                )}

                {recorded.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {recorded.map((tpl) => (
                      <div
                        key={tpl.id}
                        className="flex items-center justify-between rounded-lg bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <Music className="h-3.5 w-3.5 text-[var(--accent)]" />
                          <span className="font-medium">{tpl.label}</span>
                          <span className="rounded-full bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)] tabular-nums">
                            {(tpl.durationMs / 1000).toFixed(1)}s
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => onDeletePassageTemplate(tpl.id)}
                          aria-label={`Delete ${tpl.label}`}
                          className="rounded-full p-1 text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                </div>
                </details>
              </div>
            )}

            {/* Mode 2: Record Your Own Custom Voice Phrase (100% Offline) */}
            {micMode === 'voice-phrase' && (
              <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  Record yourself saying a short word, such as &ldquo;Turn!&rdquo; or &ldquo;Go!&rdquo;. It works in
                  every score.
                </p>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {/* Next Phrase */}
                  <div className="flex flex-col gap-1.5 rounded-xl bg-[var(--bg-canvas)] p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">Next Page Cue</span>
                      {nextVoiceTpl && (
                        <button
                          type="button"
                          onClick={() => onDeleteVoiceTemplate(nextVoiceTpl.id)}
                          aria-label="Delete Next Page Cue"
                          className="rounded p-0.5 text-[var(--text-muted)] hover:text-red-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    {recording?.target.kind === 'voice-phrase' &&
                    recording.target.action === 'next-page' ? (
                      <button
                        type="button"
                        onClick={stopRecordingNow}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        Stop ({(recording.elapsedMs / 1000).toFixed(1)}s)
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={recording !== null}
                        onClick={() =>
                          startRecording({ kind: 'voice-phrase', action: 'next-page' })
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
                      >
                        <Mic className="h-3.5 w-3.5" />
                        {nextVoiceTpl
                          ? `Re-record (${(nextVoiceTpl.durationMs / 1000).toFixed(1)}s)`
                          : 'Record "Next"'}
                      </button>
                    )}
                  </div>

                  {/* Prev Phrase */}
                  <div className="flex flex-col gap-1.5 rounded-xl bg-[var(--bg-canvas)] p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold">Prev Page Cue</span>
                      {prevVoiceTpl && (
                        <button
                          type="button"
                          onClick={() => onDeleteVoiceTemplate(prevVoiceTpl.id)}
                          aria-label="Delete Prev Page Cue"
                          className="rounded p-0.5 text-[var(--text-muted)] hover:text-red-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    {recording?.target.kind === 'voice-phrase' &&
                    recording.target.action === 'prev-page' ? (
                      <button
                        type="button"
                        onClick={stopRecordingNow}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white"
                      >
                        <Square className="h-3 w-3 fill-current" />
                        Stop ({(recording.elapsedMs / 1000).toFixed(1)}s)
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={recording !== null}
                        onClick={() =>
                          startRecording({ kind: 'voice-phrase', action: 'prev-page' })
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:opacity-85 disabled:opacity-40"
                      >
                        <Mic className="h-3.5 w-3.5" />
                        {prevVoiceTpl
                          ? `Re-record (${(prevVoiceTpl.durationMs / 1000).toFixed(1)}s)`
                          : 'Record "Prev"'}
                      </button>
                    )}
                  </div>
                </div>

                {recording?.target.kind === 'voice-phrase' && (
                  <div className="flex items-center gap-2 text-[11px] text-red-500">
                    <span className="font-semibold">Listening…</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                      <div
                        style={{ width: `${Math.round(recording.level * 100)}%` }}
                        className="h-full bg-red-500 transition-[width] duration-75"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Live Mic Level, Match Meter & Sensitivity Slider */}
            {(micEnabled || micMode === 'audio-peak') && (
              <div className="flex flex-col gap-2">
                {micEnabled && open && (
                  <MicMeters mode={micMode} reading={micReading} thresholdPct={matchThresholdPct} />
                )}

                <label className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span>
                    {micMode === 'audio-peak' ? 'Trigger Sensitivity' : `Match Sensitivity (triggers ≥ ${matchThresholdPct}%)`}
                  </span>
                  <input
                    type="range"
                    aria-label="Microphone trigger sensitivity"
                    min={0.15}
                    max={0.92}
                    step={0.05}
                    value={micSensitivity}
                    onChange={(e) => onMicSensitivityChange(Number(e.target.value))}
                    className="w-32"
                  />
                </label>
              </div>
            )}
          </section>
        </div>
      </div>
    </dialog>
  );
};
