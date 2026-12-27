import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Compass,
  Loader2,
  Lock,
  Play,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { OversamplingOption, SequenceKPIs } from '../types/mri';
import { computeSequenceKPIs } from '../engine/kpis';
import { directionToAnatomicalLabel, getEncodingAxes } from '../engine/geometry';
import { useExamStore } from '../store/useExamStore';
import { usePlanningStore } from '../store/usePlanningStore';

type ConsoleTab = 'contrast' | 'geometry' | 'resolution';

export function ParameterConsole() {
  const [activeTab, setActiveTab] = useState<ConsoleTab>('contrast');

  const sequences = useExamStore((s) => s.sequences);
  const acquireSequence = useExamStore((s) => s.acquireSequence);
  const renameSequence = useExamStore((s) => s.renameSequence);

  const selectedSequenceId = usePlanningStore((s) => s.selectedSequenceId);
  const activeParams = usePlanningStore((s) => s.activeParams);
  const updateParams = usePlanningStore((s) => s.updateParams);
  const updateGeometry = usePlanningStore((s) => s.updateGeometry);
  const swapPhaseFreq = usePlanningStore((s) => s.swapPhaseFreq);

  const selectedSeq = sequences.find((s) => s.id === selectedSequenceId) ?? null;
  const isCompletedUserSeq = !!selectedSeq && !selectedSeq.isScout && selectedSeq.status === 'completed';
  const isEditable = !!selectedSeq && !selectedSeq.isScout && selectedSeq.status === 'planned';
  const isAcquiring = selectedSeq?.status === 'acquiring';
  const kpis = computeSequenceKPIs(activeParams);
  const enc = getEncodingAxes(activeParams.geometry);
  const peLabel = `${directionToAnatomicalLabel(enc.v)} ↔ ${directionToAnatomicalLabel([
    -enc.v[0],
    -enc.v[1],
    -enc.v[2],
  ])}`;

  return (
    <footer className="h-[192px] shrink-0 bg-[#111827] border-t border-[#1f2937] px-3 py-2 flex items-stretch gap-3 overflow-hidden">
      {/* Unified Tabbed Parameter Deck (ALL numeric parameters are NumberBoxes — NO sliders!) */}
      <div className="flex-1 min-w-0 bg-[#0b1019] border border-[#1f2937] rounded-lg flex flex-col overflow-hidden">
        <div className="h-9 shrink-0 bg-[#0e1522] border-b border-[#1f2937] px-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <TabButton
              active={activeTab === 'contrast'}
              onClick={() => setActiveTab('contrast')}
              icon={<Sparkles className="w-3.5 h-3.5" />}
              label="Contrast & Slices"
            />
            <TabButton
              active={activeTab === 'geometry'}
              onClick={() => setActiveTab('geometry')}
              icon={<Compass className="w-3.5 h-3.5" />}
              label="Geometry"
            />
            <TabButton
              active={activeTab === 'resolution'}
              onClick={() => setActiveTab('resolution')}
              icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
              label="Resolution & Signal"
            />
          </div>

          {isEditable && selectedSeq && (
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[9.5px] font-mono uppercase text-slate-500 shrink-0">Name:</span>
              <input
                type="text"
                value={selectedSeq.name}
                onChange={(e) => renameSequence(selectedSeq.id, e.target.value)}
                placeholder="Sequence name..."
                className="w-44 bg-[#090d14] border border-[#263449] focus:border-amber-400 rounded px-2 py-0.5 text-[11px] font-medium text-white outline-none"
              />
            </div>
          )}
          {isCompletedUserSeq && (
            <span className="flex items-center gap-1 text-[10px] font-mono text-slate-400 px-2 py-0.5 rounded bg-slate-800/70 border border-slate-700">
              <Lock className="w-3 h-3" />
              Completed sequence
            </span>
          )}
        </div>

        <div className="flex-1 px-4 py-2.5 flex items-center overflow-hidden">
          {isCompletedUserSeq ? (
            <div className="w-full text-center text-xs font-mono text-slate-400 flex items-center justify-center gap-2">
              <Lock className="w-4 h-4 text-slate-500 shrink-0" />
              <span>
                Completed sequence — parameters are locked. Drag it into any of the 3 boxes above to view it, or click{' '}
                <span className="text-amber-300 font-semibold">+ Add Sequence</span>.
              </span>
            </div>
          ) : !isEditable ? (
            <div className="w-full text-center text-xs font-mono text-slate-500">
              Click <span className="text-amber-300 font-semibold">+ Add Sequence</span> in the left panel to plan and acquire a sequence.
            </div>
          ) : activeTab === 'contrast' ? (
            <div className="w-full grid grid-cols-3 gap-x-5 gap-y-2.5 items-end">
              <NumberBox
                label="TR"
                unit="ms"
                min={50}
                max={15000}
                step={50}
                value={activeParams.trMs}
                onChange={(v) => updateParams({ trMs: v })}
              />
              <NumberBox
                label="TE"
                unit="ms"
                min={5}
                max={300}
                step={1}
                value={activeParams.teMs}
                onChange={(v) => updateParams({ teMs: v })}
              />
              <NumberBox
                label="TI"
                unit="ms"
                hint={activeParams.tiMs <= 0 ? 'Off' : 'IR'}
                min={0}
                max={5000}
                step={10}
                value={activeParams.tiMs}
                onChange={(v) => updateParams({ tiMs: v })}
              />
              <NumberBox
                label="Slices"
                min={1}
                max={80}
                step={1}
                value={activeParams.geometry.numSlices}
                onChange={(v) => updateGeometry({ numSlices: v })}
              />
              <NumberBox
                label="ETL"
                hint="Echo train"
                min={1}
                max={32}
                step={1}
                value={activeParams.etl}
                onChange={(v) => updateParams({ etl: v })}
              />
              <NumberBox
                label="Concat"
                hint={
                  kpis.effectiveConcat > kpis.concatenations
                    ? `Min ${kpis.minRequiredConcat}`
                    : undefined
                }
                min={1}
                max={8}
                step={1}
                value={activeParams.concatenations}
                onChange={(v) => updateParams({ concatenations: v })}
              />
            </div>
          ) : activeTab === 'geometry' ? (
            <div className="w-full grid grid-cols-3 gap-x-5 gap-y-2.5 items-end">
              <NumberBox
                label="FOV Read"
                unit="mm"
                min={60}
                max={500}
                step={5}
                value={activeParams.geometry.fovRead}
                onChange={(v) => updateGeometry({ fovRead: v })}
              />
              <NumberBox
                label="FOV Phase"
                unit="mm"
                min={60}
                max={500}
                step={5}
                value={activeParams.geometry.fovPhase}
                onChange={(v) => updateGeometry({ fovPhase: v })}
              />
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-slate-400 font-medium">Phase Encoding</span>
                  <span className="font-mono text-amber-300/90">
                    Span {kpis.totalCoverageMm.toFixed(0)} mm
                  </span>
                </div>
                <button
                  onClick={swapPhaseFreq}
                  className="h-9 w-full px-2.5 rounded-md bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-300 text-[10.5px] font-mono font-semibold flex items-center justify-center gap-1.5 transition-colors"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  Swap 90° ({peLabel})
                </button>
              </div>
              <NumberBox
                label="Thickness"
                unit="mm"
                min={0.5}
                max={12.0}
                step={0.5}
                decimals={1}
                value={activeParams.geometry.sliceThickness}
                onChange={(v) => updateGeometry({ sliceThickness: v })}
              />
              <NumberBox
                label="Gap"
                unit="mm"
                min={0.0}
                max={10.0}
                step={0.5}
                decimals={1}
                value={activeParams.geometry.sliceGap}
                onChange={(v) => updateGeometry({ sliceGap: v })}
              />
              <div />
            </div>
          ) : (
            <div className="w-full grid grid-cols-3 gap-x-5 gap-y-2.5 items-center">
              <NumberBox
                label="Base Matrix"
                hint={`${kpis.matrixRead} × ${kpis.matrixPhase}`}
                min={64}
                max={512}
                step={16}
                value={activeParams.baseMatrix}
                onChange={(v) => updateParams({ baseMatrix: v })}
              />
              <NumberBox
                label="NEX"
                min={1}
                max={16}
                step={1}
                value={activeParams.nex}
                onChange={(v) => updateParams({ nex: v })}
              />
              <NumberBox
                label="Phase Oversampling"
                unit="%"
                min={0}
                max={100}
                step={50}
                value={Math.round(activeParams.phaseOversampling * 100)}
                onChange={(v) => {
                  const snapped: OversamplingOption = v >= 75 ? 1.0 : v >= 25 ? 0.5 : 0;
                  updateParams({ phaseOversampling: snapped });
                }}
              />
              <div className="col-span-3 text-[9.5px] font-mono text-slate-500">
                Type a value or hover any box and scroll mouse wheel (hold Shift for 5× step). Base Matrix sets both Read and Phase identically.
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Compact Trade-Off Triangle + BIGGER Scan time / Rel. SNR / Voxel size readouts */}
      <div className="w-[388px] shrink-0 bg-[#0b1019] border border-[#1f2937] rounded-lg p-2 flex items-stretch gap-2">
        <TradeoffTriangleCard kpis={kpis} />

        <button
          disabled={!isEditable || isAcquiring}
          onClick={() => isEditable && selectedSequenceId && void acquireSequence(selectedSequenceId)}
          className="w-[82px] shrink-0 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-700 disabled:text-slate-400 text-slate-950 font-bold text-[10.5px] uppercase tracking-wider flex flex-col items-center justify-center gap-1.5 shadow-lg shadow-emerald-500/20 transition-all px-1 text-center leading-tight"
        >
          {isAcquiring ? (
            <>
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>Run...</span>
            </>
          ) : (
            <>
              <Play className="w-5 h-5 fill-current" />
              <span>Acquire Sequence</span>
            </>
          )}
        </button>
      </div>
    </footer>
  );
}

function TradeoffTriangleCard({ kpis }: { kpis: SequenceKPIs }) {
  const snrColor =
    kpis.snrPercent >= 90 ? '#34d399' : kpis.snrPercent >= 50 ? '#fbbf24' : '#fb7185';
  const voxelStr = `${kpis.pixelReadMm.toFixed(2)}×${kpis.pixelPhaseMm.toFixed(2)}×${kpis.sliceThicknessMm.toFixed(1)}`;

  return (
    <div className="flex-1 min-w-0 bg-[#080d16] border border-[#1f2937] rounded-md px-3 py-2 flex flex-col justify-between">
      {/* Top Apex: BIG Scan Time */}
      <div className="text-center">
        <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
          Scan time
        </div>
        <div className="text-[22px] font-mono font-extrabold text-cyan-100 leading-none mt-0.5">
          {kpis.scanTimeFormatted}
        </div>
      </div>

      {/* Compact Centered SVG Triangle */}
      <div className="flex items-center justify-center my-0.5">
        <svg viewBox="0 0 64 50" className="w-[62px] h-[48px] select-none overflow-visible">
          <defs>
            <linearGradient id="triFillSm" x1="50%" y1="0%" x2="50%" y2="100%">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.08" />
            </linearGradient>
            <linearGradient id="triStrokeSm" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#fbbf24" />
              <stop offset="50%" stopColor="#22d3ee" />
              <stop offset="100%" stopColor="#34d399" />
            </linearGradient>
            <filter id="nodeGlowSm" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <polygon
            points="32,5 6,45 58,45"
            fill="url(#triFillSm)"
            stroke="url(#triStrokeSm)"
            strokeWidth="2.4"
            strokeLinejoin="round"
          />
          <circle cx="32" cy="5" r="3.5" fill="#22d3ee" filter="url(#nodeGlowSm)" />
          <circle cx="6" cy="45" r="3.5" fill={snrColor} filter="url(#nodeGlowSm)" />
          <circle cx="58" cy="45" r="3.5" fill="#34d399" filter="url(#nodeGlowSm)" />
        </svg>
      </div>

      {/* Bottom Corners: BIG Rel. SNR & Voxel Size */}
      <div className="flex items-end justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
            Rel. SNR
          </div>
          <div
            className="text-[21px] font-mono font-extrabold leading-none mt-0.5"
            style={{ color: snrColor }}
          >
            {kpis.snrPercent}%
          </div>
        </div>
        <div className="text-right min-w-0">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
            Voxel size
          </div>
          <div className="text-[14.5px] font-mono font-bold text-emerald-200 leading-tight mt-0.5 whitespace-nowrap">
            {voxelStr} <span className="text-[10px] text-emerald-300/70">mm</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex items-center gap-1.5 px-3 py-1 rounded text-[11px] font-semibold transition-colors ${
        active
          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/50'
          : 'text-slate-400 hover:text-slate-200 hover:bg-[#162032] border border-transparent'
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

function NumberBox({
  label,
  unit,
  hint,
  min,
  max,
  step,
  decimals = 0,
  value,
  onChange,
}: {
  label: string;
  unit?: string;
  hint?: string;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  value: number;
  onChange: (val: number) => void;
}) {
  const formatVal = (v: number) => (decimals > 0 ? v.toFixed(decimals) : String(Math.round(v)));
  const [draft, setDraft] = useState(formatVal(value));
  const [focused, setFocused] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!focused) setDraft(formatVal(value));
  }, [value, focused, decimals]);

  const clampAndRound = (raw: number) => {
    const clamped = Math.max(min, Math.min(max, raw));
    const factor = Math.pow(10, decimals);
    return Math.round(clamped * factor) / factor;
  };

  const handleStep = (dir: 1 | -1, mult = 1) => {
    const next = clampAndRound(valueRef.current + dir * step * mult);
    onChangeRef.current(next);
    setDraft(formatVal(next));
  };

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();
      const dir: 1 | -1 = e.deltaY < 0 ? 1 : -1;
      const mult = e.shiftKey ? 5 : 1;
      const next = clampAndRound(valueRef.current + dir * step * mult);
      onChangeRef.current(next);
      setDraft(formatVal(next));
    };
    el.addEventListener('wheel', onWheelNative, { passive: false });
    return () => el.removeEventListener('wheel', onWheelNative);
  }, [min, max, step, decimals]);

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-1 text-[10px]">
        <span className="text-slate-400 font-medium truncate">
          {label}
          {unit ? <span className="text-slate-500 ml-1">({unit})</span> : null}
        </span>
        {hint && (
          <span className="text-[9.5px] font-mono text-amber-300/90 shrink-0">{hint}</span>
        )}
      </div>

      <div
        ref={boxRef}
        title="Type a number or scroll mouse wheel (Shift for 5× step)"
        className={`h-9 flex items-stretch rounded-md bg-[#111827] border transition-colors overflow-hidden ${
          focused ? 'border-amber-400 ring-1 ring-amber-400/30' : 'border-[#263449] hover:border-[#3b4f6e]'
        }`}
      >
        <input
          type="text"
          inputMode="decimal"
          value={draft}
          onFocus={() => {
            setFocused(true);
            setDraft(formatVal(value));
          }}
          onChange={(e) => {
            const raw = e.target.value;
            setDraft(raw);
            if (raw.trim() === '' || raw === '-') return;
            const parsed = Number(raw);
            if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
              onChange(clampAndRound(parsed));
            }
          }}
          onBlur={() => {
            setFocused(false);
            const parsed = Number(draft);
            if (Number.isFinite(parsed)) {
              const clamped = clampAndRound(parsed);
              onChange(clamped);
              setDraft(formatVal(clamped));
            } else {
              setDraft(formatVal(value));
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              handleStep(1, e.shiftKey ? 5 : 1);
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              handleStep(-1, e.shiftKey ? 5 : 1);
            } else if (e.key === 'Enter') {
              (e.target as HTMLInputElement).blur();
            }
          }}
          className="flex-1 min-w-0 bg-transparent px-2.5 font-mono text-[13px] font-semibold text-slate-100 outline-none"
        />

        <div className="w-6 shrink-0 flex flex-col border-l border-[#1f2937]">
          <button
            type="button"
            tabIndex={-1}
            onClick={() => handleStep(1)}
            className="flex-1 flex items-center justify-center text-slate-400 hover:text-amber-300 hover:bg-[#1a2436] transition-colors"
            aria-label={`Increase ${label}`}
          >
            <ChevronUp className="w-3 h-3" />
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={() => handleStep(-1)}
            className="flex-1 flex items-center justify-center text-slate-400 hover:text-amber-300 hover:bg-[#1a2436] border-t border-[#1f2937] transition-colors"
            aria-label={`Decrease ${label}`}
          >
            <ChevronDown className="w-3 h-3" />
          </button>
        </div>
      </div>
    </div>
  );
}
