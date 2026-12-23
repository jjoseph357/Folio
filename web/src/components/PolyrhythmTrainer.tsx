import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Minus,
  Play,
  Plus,
  Square,
  TrendingUp,
  Volume2,
} from 'lucide-react';
import {
  buildPolyrhythmTimeline,
  DEFAULT_POLYRHYTHM,
  POLYRHYTHM_PRESETS,
  PolyrhythmEngine,
  type HandMode,
  type PolyrhythmConfig,
  type PolyrhythmEvent,
} from '../services/polyrhythm';

interface PolyrhythmTrainerProps {
  /** Called right before starting so the standard metronome stops cleanly if running */
  onWillStart?: () => void;
  onRunningChange?: (running: boolean) => void;
  /** External stop signal (e.g. when regular metronome starts) */
  stopSignal: number;
}

const RATIOS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

// Geometric Orbit Ring coordinates
const orbitSize = 148;
const cx = orbitSize / 2;
const cy = orbitSize / 2;
const rOuter = 56;
const rInner = 37;

function polarPoint(cx: number, cy: number, r: number, frac: number): { x: number; y: number } {
  const angle = frac * Math.PI * 2 - Math.PI / 2;
  return {
    x: cx + Math.cos(angle) * r,
    y: cy + Math.sin(angle) * r,
  };
}

function formatBeatDecimal(value: number): string {
  if (value === 0) return '0';
  // Format cleanly (e.g. 0.25, 0.5, 0.75, 0.33, 0.67)
  return Number(value.toFixed(2)).toString();
}

export const PolyrhythmTrainer: React.FC<PolyrhythmTrainerProps> = ({
  onWillStart,
  onRunningChange,
  stopSignal,
}) => {
  const [config, setConfig] = useState<PolyrhythmConfig>(DEFAULT_POLYRHYTHM);
  const [running, setRunning] = useState(false);
  const [activeHitStep, setActiveHitStep] = useState<number | null>(null);
  const [cycleCount, setCycleCount] = useState(0);

  const engineRef = useRef<PolyrhythmEngine | null>(null);
  // The needle and the line move every frame; the rest of the trainer only changes on a note.
  const needleRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);

  const timeline = useMemo(
    () => buildPolyrhythmTimeline(config.top, config.bottom),
    [config.top, config.bottom],
  );

  // Create Web Audio Polyrhythm engine once
  useEffect(() => {
    const engine = new PolyrhythmEngine(config, {
      onHit: (evt: PolyrhythmEvent, cycleNum: number) => {
        setActiveHitStep(evt.gridStep);
        setCycleCount(cycleNum);
      },
      onBpmRamp: (newBpm: number) => {
        setConfig((prev) => ({ ...prev, bpm: newBpm }));
      },
    });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
      onRunningChange?.(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    engineRef.current?.updateConfig(config);
  }, [config]);

  const stopEngine = useCallback(() => {
    engineRef.current?.stop();
    setRunning(false);
    setActiveHitStep(null);
    onRunningChange?.(false);
  }, [onRunningChange]);

  // Stop when the parent signals (the standard metronome started). Only a new signal counts:
  // an old one would stop the trainer every time it starts.
  const handledSignalRef = useRef(stopSignal);
  useEffect(() => {
    if (stopSignal === handledSignalRef.current) return;
    handledSignalRef.current = stopSignal;
    if (engineRef.current?.isRunning()) stopEngine();
  }, [stopSignal, stopEngine]);

  // Zero-idle-CPU playhead loop: runs ONLY while polyrhythm is actively playing
  useEffect(() => {
    if (!running) return;
    let frame = 0;
    let rest = 0;
    const tick = () => {
      const engine = engineRef.current;
      if (!engine?.isRunning()) return;
      const progress = engine.getCycleProgress();
      if (needleRef.current) needleRef.current.style.transform = `rotate(${(progress * 360).toFixed(2)}deg)`;
      // The playhead's box is as wide as the way it travels, so moving it is only a transform.
      if (playheadRef.current) {
        playheadRef.current.style.transform = `translateX(${(progress * 100).toFixed(3)}%)`;
      }
      // 60 times a second is smooth: resting first keeps a 120 or 240 Hz screen from doing it at
      // every refresh, for two or four times the work.
      rest = window.setTimeout(() => {
        frame = requestAnimationFrame(tick);
      }, 12);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      window.clearTimeout(rest);
      cancelAnimationFrame(frame);
    };
  }, [running]);

  const togglePlay = () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.isRunning()) {
      stopEngine();
    } else {
      onWillStart?.();
      setCycleCount(0);
      engine.start();
      setRunning(true);
      onRunningChange?.(true);
    }
  };

  const setBpm = (bpm: number) => {
    setConfig((prev) => ({
      ...prev,
      bpm: Math.max(20, Math.min(180, Math.round(bpm))),
    }));
  };

  const swapHands = () => {
    setConfig((prev) => ({
      ...prev,
      top: prev.bottom,
      bottom: prev.top,
    }));
  };

  const topPoints = Array.from({ length: config.top }, (_, i) =>
    polarPoint(cx, cy, rOuter, i / config.top),
  );
  const bottomPoints = Array.from({ length: config.bottom }, (_, i) =>
    polarPoint(cx, cy, rInner, i / config.bottom),
  );
  const topPoly = topPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const bottomPoly = bottomPoints
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');

  const canPlaySubdivisions = timeline.lcm <= 24;

  return (
    <div className="flex flex-col gap-3.5">
      {/* Quick Ratio Presets */}
      <div className="flex flex-wrap gap-1.5">
        {POLYRHYTHM_PRESETS.map((preset) => {
          const active = preset.top === config.top && preset.bottom === config.bottom;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() =>
                setConfig((prev) => ({
                  ...prev,
                  top: preset.top,
                  bottom: preset.bottom,
                }))
              }
              className={`rounded-full px-3 py-1 text-[11px] font-semibold transition-colors ${
                active
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      {/* Custom RH : LH Ratio Pickers + Swap */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5">
        <label className="flex flex-col gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
          Right Hand (Top)
          <select
            aria-label="Right hand polyrhythm notes"
            value={config.top}
            onChange={(e) =>
              setConfig((prev) => ({ ...prev, top: Number(e.target.value) }))
            }
            className="rounded-xl border border-amber-500/30 bg-[var(--bg-surface)] px-2.5 py-1.5 text-sm font-bold text-[var(--text-primary)] outline-none"
          >
            {RATIOS.map((n) => (
              <option key={n} value={n}>
                {n} notes
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={swapHands}
          title="Swap Right & Left Hand"
          aria-label="Swap Right and Left Hand"
          className="mt-4 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-elevated)] hover:opacity-85"
        >
          <ArrowLeftRight className="h-3.5 w-3.5" />
        </button>

        <label className="flex flex-col gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
          Left Hand (Bottom)
          <select
            aria-label="Left hand polyrhythm notes"
            value={config.bottom}
            onChange={(e) =>
              setConfig((prev) => ({ ...prev, bottom: Number(e.target.value) }))
            }
            className="rounded-xl border border-sky-500/30 bg-[var(--bg-surface)] px-2.5 py-1.5 text-sm font-bold text-[var(--text-primary)] outline-none"
          >
            {RATIOS.map((n) => (
              <option key={n} value={n}>
                {n} notes
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Dual Visualizer: Orbit Ring + Interleaved Linear Grid */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
        <div className="flex items-center gap-3">
          {/* Geometric Polyrhythm Orbit */}
          <div className="relative shrink-0">
            {/* Sweeping playhead needle: a box of its own, so turning it draws nothing again. */}
            {running && (
              <div
                ref={needleRef}
                aria-hidden="true"
                className="pointer-events-none absolute w-0.5 origin-bottom rounded-full bg-[var(--text-primary)] opacity-80 will-change-transform"
                style={{ left: cx - 1, top: cy - rOuter - 6, height: rOuter + 6 }}
              />
            )}
            <svg
              className="relative"
              width={orbitSize}
              height={orbitSize}
              viewBox={`0 0 ${orbitSize} ${orbitSize}`}
              role="img"
              aria-label={`${config.top} against ${config.bottom} polyrhythm orbit`}
            >
              <circle
                cx={cx}
                cy={cy}
                r={rOuter}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.1}
                strokeWidth={1.5}
              />
              <circle
                cx={cx}
                cy={cy}
                r={rInner}
                fill="none"
                stroke="currentColor"
                strokeOpacity={0.08}
                strokeWidth={1.5}
              />

              {/* Outer RH polygon (amber) */}
              <polygon
                points={topPoly}
                fill="rgba(245, 158, 11, 0.08)"
                stroke="#f59e0b"
                strokeOpacity={config.handMode === 'bottom' ? 0.25 : 0.7}
                strokeWidth={1.5}
              />
              {/* Inner LH polygon (sky) */}
              <polygon
                points={bottomPoly}
                fill="rgba(56, 189, 248, 0.08)"
                stroke="#38bdf8"
                strokeOpacity={config.handMode === 'top' ? 0.25 : 0.7}
                strokeWidth={1.5}
              />

              {/* RH vertices */}
              {topPoints.map((pt, i) => {
                const step = Math.round((i * timeline.lcm) / config.top);
                const lit = running && activeHitStep === step;
                return (
                  <circle
                    key={`top-${i}`}
                    cx={pt.x}
                    cy={pt.y}
                    r={lit ? 6.5 : i === 0 ? 4.8 : 3.8}
                    fill={i === 0 ? '#fde047' : '#f59e0b'}
                    opacity={config.handMode === 'bottom' ? 0.25 : 1}
                  />
                );
              })}

              {/* LH vertices */}
              {bottomPoints.map((pt, i) => {
                const step = Math.round((i * timeline.lcm) / config.bottom);
                const lit = running && activeHitStep === step;
                return (
                  <circle
                    key={`bot-${i}`}
                    cx={pt.x}
                    cy={pt.y}
                    r={lit ? 6 : i === 0 ? 4.5 : 3.5}
                    fill={i === 0 ? '#7dd3fc' : '#38bdf8'}
                    opacity={config.handMode === 'top' ? 0.25 : 1}
                  />
                );
              })}

              <text
                x={cx}
                y={cy + 4}
                textAnchor="middle"
                fontSize={13}
                fontWeight="bold"
                fill="currentColor"
              >
                {config.top}:{config.bottom}
              </text>
            </svg>
          </div>

          {/* Right side: Live Hand Order & Subdivision Math */}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="text-[11px] text-[var(--text-muted)]">
              <p className="font-semibold text-[var(--text-primary)]">
                Hand Order ({timeline.events.length} hits / beat)
              </p>
              <p className="text-[10px]">
                Grid LCM = {timeline.lcm} · RH {config.bpm * config.top}/m · LH{' '}
                {config.bpm * config.bottom}/m
              </p>
            </div>

            <div className="flex flex-wrap gap-1">
              {timeline.events.map((evt) => {
                const lit = running && activeHitStep === evt.gridStep;
                const badgeColor =
                  evt.kind === 'both'
                    ? 'bg-emerald-500/20 text-[var(--text-primary)] ring-emerald-400/40'
                    : evt.kind === 'top'
                      ? 'bg-amber-500/20 text-[var(--text-primary)] ring-amber-400/40'
                      : 'bg-sky-500/20 text-[var(--text-primary)] ring-sky-400/40';
                return (
                  <span
                    key={evt.gridStep}
                    className={`inline-flex items-baseline gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold ring-1 ${badgeColor} ${
                      lit ? 'scale-115 ring-2 ring-[var(--text-primary)]' : ''
                    }`}
                  >
                    <span>
                      {evt.kind === 'both' ? 'Both' : evt.kind === 'top' ? 'R' : 'L'}
                    </span>
                    <span className="font-mono text-[9px] font-normal opacity-80">
                      {formatBeatDecimal(evt.position)}
                    </span>
                  </span>
                );
              })}
            </div>

            {running && cycleCount > 0 && (
              <span className="text-[10px] font-medium text-[var(--text-muted)]">
                Cycle #{cycleCount}
              </span>
            )}
          </div>
        </div>

        {/* Exact Proportional Linear Timeline with Decimal Beat Positions */}
        <div className="relative flex flex-col gap-3 rounded-xl bg-[var(--bg-surface)] px-3 py-3">
          {running && (
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 inset-y-1 overflow-x-clip">
              <div ref={playheadRef} className="relative left-3 h-full w-[92%] will-change-transform">
                <div className="h-full w-0.5 bg-[var(--text-primary)] opacity-80" />
              </div>
            </div>
          )}

          {/* RH row */}
          <div className="relative h-8 w-full">
            <div className="absolute inset-x-0 top-2.5 h-px bg-amber-500/25" />
            {Array.from({ length: config.top }, (_, i) => {
              const frac = i / config.top;
              const step = Math.round((i * timeline.lcm) / config.top);
              const lit = running && activeHitStep === step;
              return (
                <div
                  key={i}
                  style={{ left: `${frac * 93}%` }}
                  className={`absolute top-0 flex flex-col items-center ${
                    config.handMode === 'bottom' ? 'opacity-25' : ''
                  }`}
                >
                  <span
                    className={`flex h-4.5 w-4.5 items-center justify-center rounded-full text-[9px] font-bold text-black ${
                      i === 0 ? 'bg-amber-300' : 'bg-amber-500'
                    } ${lit ? 'scale-125 ring-2 ring-[var(--text-primary)]' : ''}`}
                  >
                    {i + 1}
                  </span>
                  <span className="mt-0.5 font-mono text-[8.5px] leading-none text-[var(--text-primary)]">
                    {formatBeatDecimal(frac)}
                  </span>
                </div>
              );
            })}
          </div>

          {/* LH row */}
          <div className="relative h-8 w-full">
            <div className="absolute inset-x-0 top-2.5 h-px bg-sky-500/25" />
            {Array.from({ length: config.bottom }, (_, i) => {
              const frac = i / config.bottom;
              const step = Math.round((i * timeline.lcm) / config.bottom);
              const lit = running && activeHitStep === step;
              return (
                <div
                  key={i}
                  style={{ left: `${frac * 93}%` }}
                  className={`absolute top-0 flex flex-col items-center ${
                    config.handMode === 'top' ? 'opacity-25' : ''
                  }`}
                >
                  <span
                    className={`flex h-4.5 w-4.5 items-center justify-center rounded-full text-[9px] font-bold text-black ${
                      i === 0 ? 'bg-sky-300' : 'bg-sky-500'
                    } ${lit ? 'scale-125 ring-2 ring-[var(--text-primary)]' : ''}`}
                  >
                    {i + 1}
                  </span>
                  <span className="mt-0.5 font-mono text-[8.5px] leading-none text-[var(--text-primary)]">
                    {formatBeatDecimal(frac)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Hand Isolation (Practice One Hand Against the Other!) */}
      <div className="grid grid-cols-3 gap-1.5">
        {(
          [
            ['both', 'Both Hands'],
            ['top', `RH Only (${config.top})`],
            ['bottom', `LH Only (${config.bottom})`],
          ] as [HandMode, string][]
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            onClick={() => setConfig((prev) => ({ ...prev, handMode: mode }))}
            className={`rounded-xl py-1.5 text-[11px] font-semibold transition-colors ${
              config.handMode === mode
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:opacity-85'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Macro-Beat Tempo Controls (20–180 BPM) */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setBpm(config.bpm - 5)}
              className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-xs font-semibold hover:opacity-85"
            >
              -5
            </button>
            <button
              type="button"
              onClick={() => setBpm(config.bpm - 1)}
              aria-label="Decrease polyrhythm BPM"
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--bg-elevated)] hover:opacity-85"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="text-center">
            <span className="text-2xl font-bold tabular-nums">{config.bpm}</span>
            <span className="ml-1 text-[10px] font-semibold text-[var(--text-muted)] uppercase">
              BPM / Beat
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setBpm(config.bpm + 1)}
              aria-label="Increase polyrhythm BPM"
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--bg-elevated)] hover:opacity-85"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setBpm(config.bpm + 5)}
              className="rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-xs font-semibold hover:opacity-85"
            >
              +5
            </button>
          </div>
        </div>

        <input
          type="range"
          aria-label="Polyrhythm BPM"
          min={20}
          max={180}
          value={config.bpm}
          onChange={(e) => setBpm(Number(e.target.value))}
          className="w-full"
        />
      </div>

      {/* Play/Stop + Progressive Speed Builder (Auto-Ramp) */}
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
            <Square className="h-4 w-4 fill-current" /> Stop Polyrhythm
          </>
        ) : (
          <>
            <Play className="h-4 w-4 fill-current" /> Start {config.top}:{config.bottom}
          </>
        )}
      </button>

      {/* Auto-Ramp Speed Builder & Micro-Grid Toggle */}
      <div className="flex flex-col gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold">
            <input
              type="checkbox"
              checked={config.autoRamp}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, autoRamp: e.target.checked }))
              }
            />
            <TrendingUp className="h-3.5 w-3.5 text-emerald-400" />
            Auto-Ramp Speed Builder
          </label>

          <label
            className={`inline-flex items-center gap-1.5 ${
              canPlaySubdivisions ? 'cursor-pointer' : 'opacity-40'
            }`}
            title={
              canPlaySubdivisions
                ? `Play faint ${timeline.lcm}-step subdivision guide ticks`
                : 'Available when LCM grid is 24 or smaller'
            }
          >
            <input
              type="checkbox"
              disabled={!canPlaySubdivisions}
              checked={config.playSubdivisions && canPlaySubdivisions}
              onChange={(e) =>
                setConfig((prev) => ({ ...prev, playSubdivisions: e.target.checked }))
              }
            />
            Sub-grid ticks
          </label>
        </div>

        {config.autoRamp && (
          <div className="grid grid-cols-3 gap-2 pt-1 text-[10px] text-[var(--text-muted)]">
            <label className="flex flex-col gap-0.5">
              +BPM
              <input
                type="number"
                min={1}
                max={15}
                value={config.rampStepBpm}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    rampStepBpm: Math.max(1, Math.min(15, Number(e.target.value) || 2)),
                  }))
                }
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs font-semibold text-[var(--text-primary)]"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              Every cycles
              <input
                type="number"
                min={1}
                max={16}
                value={config.rampEveryCycles}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    rampEveryCycles: Math.max(1, Math.min(16, Number(e.target.value) || 4)),
                  }))
                }
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs font-semibold text-[var(--text-primary)]"
              />
            </label>
            <label className="flex flex-col gap-0.5">
              Goal BPM
              <input
                type="number"
                min={30}
                max={180}
                value={config.rampTargetBpm}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    rampTargetBpm: Math.max(30, Math.min(180, Number(e.target.value) || 100)),
                  }))
                }
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs font-semibold text-[var(--text-primary)]"
              />
            </label>
          </div>
        )}

        <label className="flex items-center gap-2 pt-0.5 text-[var(--text-muted)]">
          <Volume2 className="h-3.5 w-3.5" />
          <input
            type="range"
            aria-label="Polyrhythm volume"
            min={0}
            max={1}
            step={0.05}
            value={config.volume}
            onChange={(e) =>
              setConfig((prev) => ({ ...prev, volume: Number(e.target.value) }))
            }
            className="flex-1"
          />
        </label>
      </div>
    </div>
  );
};
