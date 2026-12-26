import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  Flame,
  Minus,
  Play,
  Plus,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Trophy,
  Volume2,
  Waves,
  X,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_METRONOME,
  type BeatAccent,
  type MetronomeConfig,
  type MetronomeSound,
  type PracticeAttempt,
  type TimeSignature,
} from '../types/score';
import { MetronomeEngine } from '../services/metronome';
import {
  MAX_BPM,
  METER_BOTTOMS,
  METER_TOP_MAX,
  METER_TOP_MIN,
  MIN_BPM,
  beatUnit,
  configForMeter,
  isCompound,
  meterCount,
  meterOf,
  subdivisionLabels,
  withCount,
} from '../services/meter';
import { PolyrhythmTrainer } from './PolyrhythmTrainer';
import { safeUuid } from '../utils/uuid';

interface MetronomePanelProps {
  open: boolean;
  scoreTitle: string;
  config: MetronomeConfig;
  practiceLog: PracticeAttempt[];
  sessionId: string;
  onConfigChange: (next: MetronomeConfig) => void;
  onLogAttempt: (attempt: PracticeAttempt) => void;
  onDeleteAttempt: (id: string) => void;
  onVisualBeatFlash: (accent: BeatAccent) => void;
  onRunningChange: (running: boolean) => void;
  onClose: () => void;
}

const SOUND_OPTIONS: { id: MetronomeSound; label: string }[] = [
  { id: 'woodblock', label: 'Woodblock' },
  { id: 'mechanical', label: 'Mechanical' },
  { id: 'click', label: 'Studio Click' },
  { id: 'rimshot', label: 'Rimshot' },
  { id: 'soft', label: 'Soft Pulse' },
];

type MeterPreset = { label: string; ts: TimeSignature; pattern?: BeatAccent[] };

/** One tap each, always visible. */
const MAIN_PRESETS: MeterPreset[] = [
  { label: '2/4', ts: { top: 2, bottom: 4 } },
  { label: '3/4', ts: { top: 3, bottom: 4 } },
  { label: '4/4', ts: { top: 4, bottom: 4 } },
  { label: '6/8', ts: { top: 6, bottom: 8 } },
  { label: '9/8', ts: { top: 9, bottom: 8 } },
  { label: '12/8', ts: { top: 12, bottom: 8 } },
];

/** Behind "More", with the controls for any other meter. */
const MORE_PRESETS: MeterPreset[] = [
  { label: '5/4', ts: { top: 5, bottom: 4 } },
  { label: '2/2', ts: { top: 2, bottom: 2 } },
  { label: '5/8', ts: { top: 5, bottom: 8 } },
  { label: '7/8', ts: { top: 7, bottom: 8 } },
  { label: 'Jazz 2&4', ts: { top: 4, bottom: 4 }, pattern: ['muted', 'accent', 'muted', 'accent'] },
];

const TIME_SIG_PRESETS = [...MAIN_PRESETS, ...MORE_PRESETS];

const samePattern = (a: BeatAccent[], b: BeatAccent[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

interface CelebrationState {
  kind: 'personal-best' | 'session-best' | 'clean';
  title: string;
  subtitle: string;
}

// Built once: toLocaleString makes a new formatter on every call, which is slow.
let dateTimeFormat: Intl.DateTimeFormat | null = null;
function formatDateTime(ts: number): string {
  dateTimeFormat ??= new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return dateTimeFormat.format(ts);
}

export const MetronomePanel: React.FC<MetronomePanelProps> = ({
  open,
  scoreTitle,
  config,
  practiceLog,
  sessionId,
  onConfigChange,
  onLogAttempt,
  onDeleteAttempt,
  onVisualBeatFlash,
  onRunningChange,
  onClose,
}) => {
  const safeConfig = useMemo<MetronomeConfig>(
    () => ({
      ...DEFAULT_METRONOME,
      ...config,
      beatPattern:
        config.beatPattern?.length === config.beatsPerMeasure
          ? config.beatPattern
          : Array.from({ length: Math.max(1, config.beatsPerMeasure || 4) }, (_, i) =>
              i === 0 ? 'accent' : 'normal',
            ),
    }),
    [config],
  );

  const engineRef = useRef<MetronomeEngine | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const confettiCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [tab, setTab] = useState<'metronome' | 'polyrhythm' | 'chart'>('metronome');
  const [running, setRunning] = useState(false);
  const [polyRunning, setPolyRunning] = useState(false);
  const [polyStopSignal, setPolyStopSignal] = useState(0);
  const [activeBeat, setActiveBeat] = useState<number>(-1);
  const [showMissForm, setShowMissForm] = useState(false);
  const [troubleMeasure, setTroubleMeasure] = useState('');
  const [celebration, setCelebration] = useState<CelebrationState | null>(null);
  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
  const [showMoreMeters, setShowMoreMeters] = useState(false);

  const flashRef = useRef(onVisualBeatFlash);
  flashRef.current = onVisualBeatFlash;
  const visualFlashEnabledRef = useRef(safeConfig.visualFlash);
  visualFlashEnabledRef.current = safeConfig.visualFlash;

  // Initialize precision Web Audio engine once
  useEffect(() => {
    const engine = new MetronomeEngine(safeConfig, (info) => {
      if (!info.isSubdivision) {
        setActiveBeat(info.beatIndex);
        if (visualFlashEnabledRef.current && info.accent !== 'muted') {
          flashRef.current(info.accent);
        }
      }
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
      onRunningChange(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    engineRef.current?.updateConfig(safeConfig);
  }, [safeConfig]);

  const stopStandardMetronome = useCallback(() => {
    const engine = engineRef.current;
    if (engine?.isRunning()) {
      engine.stop();
      setRunning(false);
      setActiveBeat(-1);
    }
  }, []);

  const togglePlay = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.isRunning()) {
      engine.stop();
      setRunning(false);
      setActiveBeat(-1);
      onRunningChange(polyRunning);
    } else {
      // Stop polyrhythm cleanly if it was playing
      setPolyStopSignal((n) => n + 1);
      engine.start();
      setRunning(true);
      onRunningChange(true);
    }
  }, [onRunningChange, polyRunning]);

  // Confetti burst animation (strictly finite 1.6s animation, zero idle loop!)
  const launchConfetti = useCallback((goldMode: boolean) => {
    const canvas = confettiCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = (canvas.width = canvas.offsetWidth || 360);
    const h = (canvas.height = canvas.offsetHeight || 220);
    const colors = goldMode
      ? ['#f59e0b', '#fbbf24', '#fde047', '#34d399', '#60a5fa', '#f472b6']
      : ['#10b981', '#34d399', '#6ee7b7', '#fbbf24', '#38bdf8'];

    const particles = Array.from({ length: goldMode ? 55 : 28 }, () => ({
      x: w * 0.5 + (Math.random() - 0.5) * 80,
      y: h * 0.55,
      vx: (Math.random() - 0.5) * 9,
      vy: -Math.random() * 8 - 3,
      size: Math.random() * 5 + 3,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.3,
      color: colors[Math.floor(Math.random() * colors.length)],
      alpha: 1,
    }));

    const start = performance.now();
    const duration = 1450;
    const frame = (now: number) => {
      const elapsed = now - start;
      ctx.clearRect(0, 0, w, h);
      if (elapsed >= duration) return;

      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.24;
        p.rot += p.vrot;
        p.alpha = Math.max(0, 1 - elapsed / duration);
        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.65);
        ctx.restore();
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, []);

  // Practice statistics
  const stats = useMemo(() => {
    let personalBest: number | null = null;
    let sessionBest: number | null = null;
    let firstSuccessBpm: number | null = null;
    let successes = 0;
    let currentStreak = 0;
    const troubleCounts = new Map<string, number>();

    for (const a of practiceLog) {
      if (a.success) {
        successes++;
        currentStreak++;
        if (firstSuccessBpm === null) firstSuccessBpm = a.bpm;
        if (personalBest === null || a.bpm > personalBest) personalBest = a.bpm;
        if (a.sessionId === sessionId && (sessionBest === null || a.bpm > sessionBest)) {
          sessionBest = a.bpm;
        }
      } else {
        currentStreak = 0;
        const m = a.troubleMeasure?.trim();
        if (m) {
          troubleCounts.set(m, (troubleCounts.get(m) ?? 0) + 1);
        }
      }
    }

    const topTroubleSpots = [...troubleCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    const growth =
      personalBest !== null && firstSuccessBpm !== null
        ? personalBest - firstSuccessBpm
        : 0;
    const cleanRate =
      practiceLog.length > 0 ? Math.round((successes / practiceLog.length) * 100) : 0;

    return {
      personalBest,
      sessionBest,
      growth,
      cleanRate,
      currentStreak,
      topTroubleSpots,
    };
  }, [practiceLog, sessionId]);

  const handleLogSuccess = () => {
    const bpm = safeConfig.bpm;
    const prevPb = stats.personalBest;
    const prevSession = stats.sessionBest;

    const attempt: PracticeAttempt = {
      id: safeUuid(),
      bpm,
      success: true,
      timestamp: Date.now(),
      sessionId,
    };
    onLogAttempt(attempt);
    setShowMissForm(false);

    if (prevPb === null || bpm > prevPb) {
      const delta = prevPb !== null ? ` (+${bpm - prevPb} BPM!)` : ' (First clean run!)';
      setCelebration({
        kind: 'personal-best',
        title: `NEW PERSONAL BEST! ${bpm} BPM`,
        subtitle: `You just crushed your record on ${scoreTitle}${delta}`,
      });
      launchConfetti(true);
    } else if (prevSession === null || bpm > prevSession) {
      setCelebration({
        kind: 'session-best',
        title: `SESSION BEST! ${bpm} BPM`,
        subtitle:
          prevPb > bpm
            ? `Only ${prevPb - bpm} BPM away from your Personal Best (${prevPb})`
            : `Matched your all-time Personal Best!`,
      });
      launchConfetti(false);
    } else {
      const nextStreak = stats.currentStreak + 1;
      setCelebration({
        kind: 'clean',
        title: `Clean Run · ${bpm} BPM`,
        subtitle:
          nextStreak >= 2
            ? `${nextStreak} clean runs in a row — try bumping +2 BPM!`
            : `Solid consistency! Ready to push higher.`,
      });
    }

    window.setTimeout(() => {
      setCelebration((cur) => (cur ? null : cur));
    }, 4200);
  };

  const handleLogMiss = (e: React.FormEvent) => {
    e.preventDefault();
    const attempt: PracticeAttempt = {
      id: safeUuid(),
      bpm: safeConfig.bpm,
      success: false,
      troubleMeasure: troubleMeasure.trim() || undefined,
      timestamp: Date.now(),
      sessionId,
    };
    onLogAttempt(attempt);
    setTroubleMeasure('');
    setShowMissForm(false);
  };

  const handleTapTempo = () => {
    const now = performance.now();
    // Taps as far apart as the slowest tempo still count together.
    const taps = tapTimesRef.current.filter((t) => now - t < 60000 / MIN_BPM + 500);
    taps.push(now);
    tapTimesRef.current = taps.slice(-6);
    if (taps.length >= 2) {
      let total = 0;
      for (let i = 1; i < taps.length; i++) total += taps[i] - taps[i - 1];
      const avgMs = total / (taps.length - 1);
      const bpm = Math.round(60000 / avgMs);
      if (bpm >= MIN_BPM && bpm <= MAX_BPM) {
        onConfigChange({ ...safeConfig, bpm });
      }
    }
  };

  const meter = meterOf(safeConfig);
  const compound = isCompound(meter);
  const count = meterCount(meter);
  const unit = beatUnit(meter);
  const subLabels = subdivisionLabels(meter);

  const setMeter = (ts: TimeSignature) => {
    // Keep a compound meter's count (dotted beats or every note) when only the top number changes.
    const keepCount = isCompound(ts) && compound ? { count } : {};
    onConfigChange(configForMeter(safeConfig, { top: ts.top, bottom: ts.bottom, ...keepCount }));
  };

  const applyPreset = (p: MeterPreset) => {
    const next = configForMeter(safeConfig, p.ts);
    onConfigChange(p.pattern ? { ...next, beatPattern: [...p.pattern] } : next);
  };

  const presetActive = (p: MeterPreset) => {
    if (meter.top !== p.ts.top || meter.bottom !== p.ts.bottom) return false;
    const jazz = TIME_SIG_PRESETS.find((x) => x.pattern && x.ts.top === p.ts.top && x.ts.bottom === p.ts.bottom);
    const isJazz = !!jazz?.pattern && samePattern(safeConfig.beatPattern, jazz.pattern);
    return p.pattern ? isJazz : !isJazz;
  };

  // A meter outside the main row shows on the "More" chip, so the current one is always visible.
  const otherMeterActive = !MAIN_PRESETS.some(presetActive);
  const otherMeterLabel = MORE_PRESETS.find(presetActive)?.label ?? `${meter.top}/${meter.bottom}`;

  const cycleBeatAccent = (idx: number) => {
    const cur = safeConfig.beatPattern[idx] ?? 'normal';
    const next: BeatAccent =
      cur === 'accent' ? 'normal' : cur === 'normal' ? 'muted' : 'accent';
    const nextPattern = [...safeConfig.beatPattern];
    nextPattern[idx] = next;
    onConfigChange({ ...safeConfig, beatPattern: nextPattern });
  };

  const setBpm = (bpm: number) => {
    onConfigChange({ ...safeConfig, bpm: Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(bpm))) });
  };

  if (!open) return null;

  // Chart calculations
  const chartW = 420;
  const chartH = 200;
  const padL = 40;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const bpms = practiceLog.map((a) => a.bpm);
  const minBpm = bpms.length ? Math.max(0, Math.floor((Math.min(...bpms) - 10) / 10) * 10) : 60;
  const maxBpm = bpms.length ? Math.ceil((Math.max(...bpms) + 12) / 10) * 10 : 140;
  const bpmSpan = Math.max(20, maxBpm - minBpm);

  const xForIdx = (idx: number) =>
    practiceLog.length <= 1
      ? padL + plotW * 0.5
      : padL + (idx / (practiceLog.length - 1)) * plotW;
  const yForBpm = (bpm: number) =>
    padT + plotH - ((bpm - minBpm) / bpmSpan) * plotH;

  const successLinePath = practiceLog
    .map((a, idx) => (a.success ? { x: xForIdx(idx), y: yForBpm(a.bpm) } : null))
    .filter((pt): pt is { x: number; y: number } => pt !== null)
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');

  const inspectedAttempt =
    practiceLog.find((a) => a.id === selectedAttemptId) ??
    practiceLog[practiceLog.length - 1] ??
    null;

  return (
    <aside
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      aria-label="Metronome and Practice Progress"
      className="fixed top-[calc(var(--safe-top)+3.75rem)] right-[calc(0.75rem+var(--reader-side,0px))] z-40 flex max-h-[calc(100dvh-var(--safe-top)-4.5rem)] w-[min(94vw,430px)] flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-[0_24px_60px_rgba(0,0,0,0.42)]"
    >
      {/* Confetti overlay canvas */}
      <canvas
        ref={confettiCanvasRef}
        className="pointer-events-none absolute inset-0 z-20 h-full w-full"
      />

      {/* Header + Tabs */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex items-center gap-0.5 rounded-full bg-[var(--bg-elevated)] p-0.5">
          <button
            type="button"
            onClick={() => setTab('metronome')}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              tab === 'metronome'
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Timer className="h-3.5 w-3.5" />
            Beat
          </button>
          <button
            type="button"
            onClick={() => setTab('polyrhythm')}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              tab === 'polyrhythm'
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Waves className="h-3.5 w-3.5" />
            Polyrhythm
          </button>
          <button
            type="button"
            onClick={() => setTab('chart')}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              tab === 'chart'
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            Progress ({practiceLog.length})
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close Metronome"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-[var(--bg-elevated)] pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Celebratory Achievement Banner */}
      {celebration && (
        <div
          className={`flex items-center gap-2.5 px-4 py-2.5 text-xs ${
            celebration.kind === 'personal-best'
              ? 'bg-gradient-to-r from-amber-500/25 via-yellow-500/20 to-amber-500/25 text-amber-300'
              : celebration.kind === 'session-best'
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'bg-sky-500/15 text-sky-300'
          }`}
        >
          {celebration.kind === 'personal-best' ? (
            <Trophy className="h-5 w-5 shrink-0 text-amber-400" />
          ) : celebration.kind === 'session-best' ? (
            <Sparkles className="h-5 w-5 shrink-0 text-emerald-400" />
          ) : (
            <Flame className="h-5 w-5 shrink-0 text-sky-400" />
          )}
          <div className="min-w-0">
            <p className="font-bold tracking-tight">{celebration.title}</p>
            <p className="truncate text-[11px] opacity-90">{celebration.subtitle}</p>
          </div>
        </div>
      )}

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
        {tab === 'polyrhythm' ? (
          <PolyrhythmTrainer
            stopSignal={polyStopSignal}
            onWillStart={stopStandardMetronome}
            onRunningChange={(isPlaying) => {
              setPolyRunning(isPlaying);
              onRunningChange(isPlaying || running);
            }}
          />
        ) : tab === 'metronome' ? (
          <>
            {/* BPM Control Row */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setBpm(safeConfig.bpm - 5)}
                  className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1.5 text-xs font-semibold hover:opacity-85"
                >
                  -5
                </button>
                <button
                  type="button"
                  onClick={() => setBpm(safeConfig.bpm - 1)}
                  aria-label="Decrease BPM by 1"
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--bg-elevated)] hover:opacity-85"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="flex flex-col items-center">
                <span className="text-3xl font-bold tabular-nums leading-none">
                  {safeConfig.bpm}
                </span>
                <span
                  title={`Beats per minute, counting ${unit.name} notes`}
                  className="mt-0.5 text-[10px] font-semibold tracking-wider text-[var(--text-muted)]"
                >
                  BPM <span className="normal-case">({unit.symbol})</span>
                  {stats.personalBest ? ` · PB ${stats.personalBest}` : ''}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setBpm(safeConfig.bpm + 1)}
                  aria-label="Increase BPM by 1"
                  className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--bg-elevated)] hover:opacity-85"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setBpm(safeConfig.bpm + 5)}
                  className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1.5 text-xs font-semibold hover:opacity-85"
                >
                  +5
                </button>
              </div>
            </div>

            <input
              type="range"
              aria-label="Tempo BPM"
              min={MIN_BPM}
              max={MAX_BPM}
              value={safeConfig.bpm}
              onChange={(e) => setBpm(Number(e.target.value))}
              className="w-full"
            />

            {/* Start/Stop + Tap Tempo */}
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <button
                type="button"
                onClick={togglePlay}
                className={`inline-flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold transition-colors ${
                  running
                    ? 'bg-red-600 text-white hover:bg-red-700'
                    : 'bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90'
                }`}
              >
                {running ? (
                  <>
                    <Square className="h-4 w-4 fill-current" /> Stop
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4 fill-current" /> Start Metronome
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleTapTempo}
                className="rounded-xl bg-[var(--bg-elevated)] px-4 py-2.5 text-xs font-semibold hover:opacity-85"
              >
                Tap Tempo
              </button>
            </div>

            {/* Interactive Per-Beat Pattern Selector */}
            <div className="flex flex-col gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
              {/* Common time signatures, one tap each; "More" opens the rest */}
              <div className="flex flex-wrap items-center justify-center gap-1">
                {MAIN_PRESETS.map((p) => {
                  const active = presetActive(p);
                  return (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => applyPreset(p)}
                      aria-pressed={active}
                      className={`min-w-11 rounded-full px-2.5 py-1.5 text-xs font-bold tabular-nums ring-1 ${
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)] ring-[var(--accent)]'
                          : 'bg-[var(--bg-surface)] text-[var(--text-muted)] ring-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setShowMoreMeters((v) => !v)}
                  aria-expanded={showMoreMeters}
                  className={`inline-flex items-center gap-0.5 rounded-full px-2.5 py-1.5 text-xs font-bold tabular-nums ring-1 ${
                    otherMeterActive
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] ring-[var(--accent)]'
                      : 'bg-[var(--bg-surface)] text-[var(--text-muted)] ring-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {otherMeterActive ? otherMeterLabel : 'More'}
                  <ChevronDown
                    className={`h-3 w-3 transition-transform ${showMoreMeters ? 'rotate-180' : ''}`}
                  />
                </button>
              </div>

              {/* Compound meters: feel it in big dotted beats or click every eighth */}
              {compound && (
                <div className="flex items-center justify-center gap-0.5 self-center rounded-full bg-[var(--bg-elevated)] p-0.5">
                  {(['grouped', 'each'] as const).map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => onConfigChange(withCount(safeConfig, c))}
                      aria-pressed={count === c}
                      title={
                        c === 'grouped'
                          ? 'Click the big dotted beats, with soft clicks between. Tempo is in dotted beats.'
                          : 'Click every note. Tempo is in single notes.'
                      }
                      className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                        count === c
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {c === 'grouped'
                        ? `In ${meter.top / 3} (${meter.bottom === 8 ? '♩.' : '♪.'})`
                        : `In ${meter.top} (${meter.bottom === 8 ? '♪' : '16th'})`}
                    </button>
                  ))}
                </div>
              )}

              {/* Other time signatures: build any meter, plus less common presets */}
              {showMoreMeters && (
                <div className="flex flex-col gap-2 rounded-xl bg-[var(--bg-surface)] p-2">
                  <div className="flex items-center justify-center gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setMeter({ ...meter, top: meter.top - 1 })}
                          disabled={meter.top <= METER_TOP_MIN}
                          aria-label="Fewer beats per measure"
                          className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--bg-elevated)] text-xs font-bold disabled:opacity-35"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span
                          aria-label="Time signature"
                          className="min-w-10 text-center text-base font-bold tabular-nums"
                        >
                          {meter.top}/{meter.bottom}
                        </span>
                        <button
                          type="button"
                          onClick={() => setMeter({ ...meter, top: meter.top + 1 })}
                          disabled={meter.top >= METER_TOP_MAX}
                          aria-label="More beats per measure"
                          className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--bg-elevated)] text-xs font-bold disabled:opacity-35"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                      <div
                        role="group"
                        aria-label="Note that gets the beat"
                        className="flex items-center gap-0.5 rounded-lg bg-[var(--bg-elevated)] p-0.5"
                      >
                        {METER_BOTTOMS.map((b) => (
                          <button
                            key={b}
                            type="button"
                            onClick={() => setMeter({ top: meter.top, bottom: b })}
                            aria-pressed={meter.bottom === b}
                            className={`min-w-6 rounded-md px-1 py-0.5 text-[11px] font-semibold tabular-nums ${
                              meter.bottom === b
                                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {b}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap justify-center gap-1">
                    {MORE_PRESETS.map((p) => {
                      const active = presetActive(p);
                      return (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => applyPreset(p)}
                          aria-pressed={active}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ${
                            active
                              ? 'bg-[var(--accent)] text-[var(--accent-fg)] ring-[var(--accent)]'
                              : 'bg-[var(--bg-canvas)] text-[var(--text-muted)] ring-[var(--border-subtle)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {safeConfig.beatPattern.map((accent, idx) => {
                  const lit = running && activeBeat === idx;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => cycleBeatAccent(idx)}
                      title={`Beat ${idx + 1}: ${accent} (click to cycle)`}
                      className={`flex h-10 w-10 flex-col items-center justify-center rounded-full text-xs font-bold ${
                        lit ? 'scale-115 ring-2 ring-[var(--text-primary)]' : ''
                      } ${
                        accent === 'accent'
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm'
                          : accent === 'normal'
                            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)]'
                            : 'border border-dashed border-[var(--border-subtle)] text-[var(--text-muted)] opacity-45'
                      }`}
                    >
                      <span>{idx + 1}</span>
                      <span className="text-[8px] leading-none uppercase">
                        {accent === 'accent' ? 'hi' : accent === 'muted' ? 'off' : '•'}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="text-center text-[10px] text-[var(--text-muted)]">
                Tap a beat to accent or silence it
              </p>
            </div>

            {/* Sound, Subdivisions, Volume & Visual Flash */}
            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1 text-[11px] font-medium text-[var(--text-muted)]">
                Sound
                <select
                  aria-label="Metronome sound"
                  value={safeConfig.sound}
                  onChange={(e) =>
                    onConfigChange({
                      ...safeConfig,
                      sound: e.target.value as MetronomeSound,
                    })
                  }
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] outline-none"
                >
                  {SOUND_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  Subdivision
                </span>
                <div className="grid grid-cols-4 gap-1">
                  {([1, 2, 3, 4] as const).map((sub) => (
                    <button
                      key={sub}
                      type="button"
                      onClick={() => onConfigChange({ ...safeConfig, subdivision: sub })}
                      className={`rounded-lg py-1.5 text-xs font-semibold ${
                        safeConfig.subdivision === sub
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'bg-[var(--bg-elevated)] hover:opacity-85'
                      }`}
                    >
                      {subLabels[sub - 1]}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 text-xs">
              <label className="flex flex-1 items-center gap-2 text-[var(--text-muted)]">
                <Volume2 className="h-3.5 w-3.5" />
                <input
                  type="range"
                  aria-label="Metronome volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={safeConfig.volume}
                  onChange={(e) =>
                    onConfigChange({ ...safeConfig, volume: Number(e.target.value) })
                  }
                  className="flex-1"
                />
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                <input
                  type="checkbox"
                  checked={safeConfig.visualFlash}
                  onChange={(e) =>
                    onConfigChange({ ...safeConfig, visualFlash: e.target.checked })
                  }
                />
                Visual Flash
              </label>
            </div>

            {/* Practice Run Outcome Logger */}
            <div className="flex flex-col gap-2.5 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span className="font-semibold">Log This Run ({safeConfig.bpm} BPM)</span>
                {stats.sessionBest && (
                  <span>Session Best: {stats.sessionBest} BPM</span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={handleLogSuccess}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-emerald-500 active:scale-[0.98]"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Nailed It!
                </button>
                <button
                  type="button"
                  onClick={() => setShowMissForm((v) => !v)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600/15 py-2.5 text-xs font-semibold text-rose-400 ring-1 ring-rose-500/30 hover:bg-rose-600/25"
                >
                  <XCircle className="h-4 w-4" />
                  Missed / Slipped
                </button>
              </div>

              {showMissForm && (
                <form onSubmit={handleLogMiss} className="flex gap-1.5">
                  <input
                    type="text"
                    value={troubleMeasure}
                    onChange={(e) => setTroubleMeasure(e.target.value)}
                    placeholder="Which bar/measure? (e.g. m. 24)"
                    autoFocus
                    className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs outline-none focus:border-rose-500"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    Save
                  </button>
                </form>
              )}

              {stats.topTroubleSpots.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                    <AlertCircle className="h-3 w-3 text-rose-400" /> Trouble spots:
                  </span>
                  {stats.topTroubleSpots.map(([measure, count]) => (
                    <span
                      key={measure}
                      className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-400"
                    >
                      {measure} ({count}×)
                    </span>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : (
          /* TAB 2: Historical BPM Progress Chart */
          <div className="flex flex-col gap-4">
            {/* Objective Improvement Summary Cards */}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-center">
                <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-400">
                  <Trophy className="h-3 w-3" /> Personal Best
                </p>
                <p className="mt-0.5 text-lg font-bold tabular-nums">
                  {stats.personalBest ? `${stats.personalBest}` : '—'}
                </p>
                <p className="text-[10px] text-[var(--text-muted)]">BPM</p>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-center">
                <p className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400">
                  <Award className="h-3 w-3" /> Session Best
                </p>
                <p className="mt-0.5 text-lg font-bold tabular-nums">
                  {stats.sessionBest ? `${stats.sessionBest}` : '—'}
                </p>
                <p className="text-[10px] text-[var(--text-muted)]">BPM</p>
              </div>
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-center">
                <p className="text-[10px] font-semibold text-[var(--text-muted)]">
                  Progress
                </p>
                <p className="mt-0.5 text-lg font-bold tabular-nums text-emerald-400">
                  {stats.growth > 0 ? `+${stats.growth}` : `${stats.cleanRate}%`}
                </p>
                <p className="text-[10px] text-[var(--text-muted)]">
                  {stats.growth > 0 ? 'BPM gained' : 'Clean rate'}
                </p>
              </div>
            </div>

            {practiceLog.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-10 text-center text-xs text-[var(--text-muted)]">
                Log your first run on the Metronome tab to track your BPM improvement over time!
              </div>
            ) : (
              <>
                {/* SVG Historical BPM Chart */}
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                  <svg
                    viewBox={`0 0 ${chartW} ${chartH}`}
                    className="h-auto w-full overflow-visible"
                    role="img"
                    aria-label="Historical BPM practice chart"
                  >
                    {/* Horizontal gridlines & Y-axis BPM labels */}
                    {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                      const val = Math.round(minBpm + frac * bpmSpan);
                      const y = yForBpm(val);
                      return (
                        <g key={frac}>
                          <line
                            x1={padL}
                            y1={y}
                            x2={chartW - padR}
                            y2={y}
                            stroke="currentColor"
                            strokeOpacity={0.09}
                            strokeWidth={1}
                          />
                          <text
                            x={padL - 6}
                            y={y + 3}
                            textAnchor="end"
                            fontSize={9}
                            fill="currentColor"
                            opacity={0.55}
                          >
                            {val}
                          </text>
                        </g>
                      );
                    })}

                    {/* Personal Best horizontal reference line */}
                    {stats.personalBest !== null && (
                      <g>
                        <line
                          x1={padL}
                          y1={yForBpm(stats.personalBest)}
                          x2={chartW - padR}
                          y2={yForBpm(stats.personalBest)}
                          stroke="#f59e0b"
                          strokeDasharray="5 4"
                          strokeWidth={1.6}
                        />
                        <text
                          x={chartW - padR}
                          y={yForBpm(stats.personalBest) - 4}
                          textAnchor="end"
                          fontSize={9}
                          fontWeight="bold"
                          fill="#f59e0b"
                        >
                          PB {stats.personalBest}
                        </text>
                      </g>
                    )}

                    {/* Session Best horizontal reference line */}
                    {stats.sessionBest !== null &&
                      stats.sessionBest !== stats.personalBest && (
                        <g>
                          <line
                            x1={padL}
                            y1={yForBpm(stats.sessionBest)}
                            x2={chartW - padR}
                            y2={yForBpm(stats.sessionBest)}
                            stroke="#10b981"
                            strokeDasharray="3 3"
                            strokeWidth={1.4}
                          />
                          <text
                            x={padL + 4}
                            y={yForBpm(stats.sessionBest) - 4}
                            textAnchor="start"
                            fontSize={9}
                            fontWeight="bold"
                            fill="#10b981"
                          >
                            Session {stats.sessionBest}
                          </text>
                        </g>
                      )}

                    {/* Success progression path */}
                    {successLinePath && (
                      <path
                        d={successLinePath}
                        fill="none"
                        stroke="#10b981"
                        strokeWidth={2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}

                    {/* Attempt data points */}
                    {practiceLog.map((attempt, idx) => {
                      const cx = xForIdx(idx);
                      const cy = yForBpm(attempt.bpm);
                      const isSelected = inspectedAttempt?.id === attempt.id;
                      const isPb =
                        attempt.success && attempt.bpm === stats.personalBest;
                      return (
                        <g
                          key={attempt.id}
                          onClick={() => setSelectedAttemptId(attempt.id)}
                          onMouseEnter={() => setSelectedAttemptId(attempt.id)}
                          className="cursor-pointer"
                        >
                          {attempt.success ? (
                            <>
                              <circle
                                cx={cx}
                                cy={cy}
                                r={isSelected ? 6 : 4.2}
                                fill={isPb ? '#f59e0b' : '#10b981'}
                                stroke="#ffffff"
                                strokeWidth={isSelected ? 2 : 1.2}
                              />
                            </>
                          ) : (
                            <g stroke="#f43f5e" strokeWidth={isSelected ? 2.6 : 1.8}>
                              <line x1={cx - 4} y1={cy - 4} x2={cx + 4} y2={cy + 4} />
                              <line x1={cx + 4} y1={cy - 4} x2={cx - 4} y2={cy + 4} />
                            </g>
                          )}
                        </g>
                      );
                    })}

                    {/* X-axis label */}
                    <text
                      x={padL + plotW / 2}
                      y={chartH - 4}
                      textAnchor="middle"
                      fontSize={9}
                      fill="currentColor"
                      opacity={0.55}
                    >
                      Attempts (#1 – #{practiceLog.length})
                    </text>
                  </svg>

                  {/* Selected / Hovered Attempt Date & Time Details */}
                  {inspectedAttempt && (
                    <div className="mt-2 flex items-center justify-between rounded-xl bg-[var(--bg-surface)] px-3 py-2 text-[11px]">
                      <div className="min-w-0">
                        <span className="font-bold">
                          Attempt #{practiceLog.findIndex((a) => a.id === inspectedAttempt.id) + 1} ·{' '}
                          {inspectedAttempt.bpm} BPM
                        </span>
                        <span
                          className={`ml-2 font-semibold ${
                            inspectedAttempt.success ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {inspectedAttempt.success
                            ? 'Clean'
                            : inspectedAttempt.troubleMeasure
                              ? `Missed (${inspectedAttempt.troubleMeasure})`
                              : 'Missed'}
                        </span>
                        <p className="text-[10px] text-[var(--text-muted)]">
                          {formatDateTime(inspectedAttempt.timestamp)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onDeleteAttempt(inspectedAttempt.id)}
                        title="Remove attempt"
                        aria-label="Remove attempt"
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-red-500/10 hover:text-red-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Recent Attempts History List */}
                <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                  {[...practiceLog].reverse().map((attempt, revIdx) => {
                    const num = practiceLog.length - revIdx;
                    return (
                      <button
                        key={attempt.id}
                        type="button"
                        onClick={() => setSelectedAttemptId(attempt.id)}
                        className="flex items-center justify-between rounded-xl bg-[var(--bg-canvas)] px-3 py-1.5 text-left text-[11px] hover:bg-[var(--bg-elevated)]"
                      >
                        <span className="flex items-center gap-2">
                          <span className="font-mono text-[10px] text-[var(--text-muted)]">
                            #{num}
                          </span>
                          <span className="font-semibold">{attempt.bpm} BPM</span>
                          <span
                            className={
                              attempt.success ? 'text-emerald-400' : 'text-rose-400'
                            }
                          >
                            {attempt.success
                              ? '✓ Clean'
                              : attempt.troubleMeasure
                                ? `✗ ${attempt.troubleMeasure}`
                                : '✗ Missed'}
                          </span>
                        </span>
                        <span className="text-[10px] text-[var(--text-muted)]">
                          {formatDateTime(attempt.timestamp)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
