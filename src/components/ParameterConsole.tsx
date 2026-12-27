import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Compass,
  Loader2,
  Lock,
  Play,
  Sparkles,
} from 'lucide-react';
import type { OversamplingOption, SequenceKPIs } from '../types/mri';
import { computeSequenceKPIs } from '../engine/kpis';
import { getPhaseEncodingDropdownState } from '../engine/geometry';
import { useExamStore } from '../store/useExamStore';
import { usePlanningStore } from '../store/usePlanningStore';

type ConsoleTab = 'contrast' | 'geometry';
type TooltipTarget = 'scanTime' | 'snr' | 'voxelSize' | null;

export function ParameterConsole() {
  const [activeTab, setActiveTab] = useState<ConsoleTab>('contrast');
  const [peMenuOpen, setPeMenuOpen] = useState(false);
  const peDropdownRef = useRef<HTMLDivElement>(null);

  const sequences = useExamStore((s) => s.sequences);
  const requestAcquireSequence = useExamStore((s) => s.requestAcquireSequence);

  const selectedSequenceId = usePlanningStore((s) => s.selectedSequenceId);
  const activeParams = usePlanningStore((s) => s.activeParams);
  const updateParams = usePlanningStore((s) => s.updateParams);
  const updateGeometry = usePlanningStore((s) => s.updateGeometry);

  useEffect(() => {
    if (!peMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (peDropdownRef.current && !peDropdownRef.current.contains(e.target as Node)) {
        setPeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [peMenuOpen]);

  const selectedSeq = sequences.find((s) => s.id === selectedSequenceId) ?? null;
  const isCompletedUserSeq = !!selectedSeq && !selectedSeq.isScout && selectedSeq.status === 'completed';
  const isEditable = !!selectedSeq && !selectedSeq.isScout && selectedSeq.status === 'planned';
  const hasActiveSequence = !!selectedSeq && !selectedSeq.isScout;
  const isAcquiring = selectedSeq?.status === 'acquiring';
  const kpis = computeSequenceKPIs(activeParams);
  const peState = getPhaseEncodingDropdownState(activeParams.geometry);

  return (
    <footer className="h-[30vh] min-h-[248px] max-h-[325px] shrink-0 bg-[#111827] border-t border-[#1f2937] px-3.5 py-2.5 flex items-stretch gap-3.5 relative z-20">
      {/* Unified 2-Tab Parameter Deck — Larger Characters, ~30% Vertical Estate */}
      <div className="flex-1 min-w-0 bg-[#0b1019] border border-[#1f2937] rounded-xl flex flex-col overflow-visible">
        <div className="h-11 shrink-0 bg-[#0e1522] border-b border-[#1f2937] px-3 rounded-t-xl flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TabButton
              active={activeTab === 'contrast'}
              onClick={() => setActiveTab('contrast')}
              icon={<Sparkles className="w-4 h-4" />}
              label="Contrast & Slices"
            />
            <TabButton
              active={activeTab === 'geometry'}
              onClick={() => setActiveTab('geometry')}
              icon={<Compass className="w-4 h-4" />}
              label="Geometry & Resolution"
            />
          </div>

          {isCompletedUserSeq && (
            <span className="flex items-center gap-1.5 text-xs font-mono text-slate-300 px-2.5 py-1 rounded-md bg-slate-800/70 border border-slate-700">
              <Lock className="w-3.5 h-3.5" />
              Completed sequence
            </span>
          )}
        </div>

        <div className="flex-1 px-5 py-3 flex items-center overflow-visible">
          {isCompletedUserSeq ? (
            <div className="w-full text-center text-sm font-mono text-slate-300 flex items-center justify-center gap-2.5">
              <Lock className="w-4 h-4 text-slate-500 shrink-0" />
              <span>
                Completed sequence — parameters are locked. Double-click it on the left to show its{' '}
                <span className="text-red-400 font-semibold">red planning box</span>, or click{' '}
                <span className="text-amber-300 font-semibold">+ Add Sequence</span>.
              </span>
            </div>
          ) : !isEditable ? (
            <div className="w-full text-center text-sm font-mono text-slate-400">
              Click <span className="text-amber-300 font-semibold">+ Add Sequence</span> in the left panel to plan and acquire a sequence.
            </div>
          ) : activeTab === 'contrast' ? (
            <div className="w-full grid grid-cols-4 gap-x-5 gap-y-3.5 items-end">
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
                label="ETL"
                hint="Echo train"
                min={1}
                max={32}
                step={1}
                value={activeParams.etl}
                onChange={(v) => updateParams({ etl: v })}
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
          ) : (
            <div className="w-full grid grid-cols-3 gap-x-6 gap-y-3.5 items-end">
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

              {/* Phase Encoding Direction Dropdown (impossible axis greyed out) */}
              <div className="flex flex-col gap-1.5 relative" ref={peDropdownRef}>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300 font-semibold">Phase Encoding Direction</span>
                  <span className="font-mono text-[11px] text-amber-300/90">
                    Span {kpis.totalCoverageMm.toFixed(0)} mm
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setPeMenuOpen((v) => !v)}
                  className="h-10 w-full px-3 rounded-lg bg-[#111827] hover:bg-[#1a2538] border border-[#263449] hover:border-sky-400/70 text-sky-200 text-sm font-mono font-bold flex items-center justify-between transition-colors"
                >
                  <span>{peState.current}</span>
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                </button>
                {peMenuOpen && (
                  <div className="absolute left-0 right-0 bottom-full mb-1.5 bg-[#0e1524] border border-[#2c3c55] rounded-lg shadow-2xl overflow-hidden z-50">
                    {peState.options.map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        disabled={opt.disabled}
                        onClick={() => {
                          if (!opt.disabled) {
                            updateGeometry({ phaseAxis: opt.targetPhaseAxis });
                            setPeMenuOpen(false);
                          }
                        }}
                        className={`w-full px-3.5 py-2.5 text-left text-sm font-mono font-bold flex items-center justify-between transition-colors ${
                          opt.disabled
                            ? 'bg-[#090d14] text-slate-600 cursor-not-allowed opacity-55'
                            : opt.label === peState.current
                            ? 'bg-sky-500/20 text-sky-300'
                            : 'text-slate-200 hover:bg-[#1a2538]'
                        }`}
                      >
                        <span>{opt.label}</span>
                        {opt.disabled && (
                          <span className="text-[10px] font-sans font-normal text-slate-500">
                            Slice axis
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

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
                warningTooltip={
                  kpis.isNexDiminishingReturns
                    ? `Diminishing returns (NEX ${activeParams.nex}): SNR scales as √NEX while scan time grows linearly. Going from NEX 1 → 4 quadruples scan time for only 2× SNR.`
                    : undefined
                }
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
            </div>
          )}
        </div>
      </div>

      {/* Larger Trade-Off Triangle + Acquire Sequence Button */}
      <div className="w-[432px] shrink-0 bg-[#0b1019] border border-[#1f2937] rounded-xl p-2.5 flex items-stretch gap-2.5 overflow-visible">
        <TradeoffTriangleCard kpis={kpis} hasActiveSequence={hasActiveSequence} />

        <button
          disabled={!isEditable || isAcquiring}
          onClick={() => isEditable && selectedSequenceId && requestAcquireSequence(selectedSequenceId)}
          className="w-[96px] shrink-0 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-700 disabled:text-slate-400 text-slate-950 font-bold text-xs uppercase tracking-wider flex flex-col items-center justify-center gap-2 shadow-lg shadow-emerald-500/20 transition-all px-1.5 text-center leading-tight"
        >
          {isAcquiring ? (
            <>
              <Loader2 className="w-6 h-6 animate-spin" />
              <span>Run...</span>
            </>
          ) : (
            <>
              <Play className="w-6 h-6 fill-current" />
              <span>Acquire Sequence</span>
            </>
          )}
        </button>
      </div>
    </footer>
  );
}

function TradeoffTriangleCard({
  kpis,
  hasActiveSequence,
}: {
  kpis: SequenceKPIs;
  hasActiveSequence: boolean;
}) {
  const [visibleTip, setVisibleTip] = useState<TooltipTarget>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const startHover = (target: Exclude<TooltipTarget, null>) => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      setVisibleTip(target);
    }, 5000);
  };

  const endHover = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setVisibleTip(null);
  };

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const snrColor = !hasActiveSequence
    ? '#64748b'
    : kpis.snrPercent >= 90
    ? '#34d399'
    : kpis.snrPercent >= 50
    ? '#fbbf24'
    : '#fb7185';
  const voxelStr = hasActiveSequence
    ? `${kpis.pixelReadMm.toFixed(2)}×${kpis.pixelPhaseMm.toFixed(2)}×${kpis.sliceThicknessMm.toFixed(1)}`
    : '--×--×--';

  return (
    <div className="flex-1 min-w-0 bg-[#080d16] border border-[#1f2937] rounded-lg px-3.5 py-2.5 flex flex-col justify-between relative overflow-visible">
      {/* Top Apex: Scan Time (5s hover tooltip) */}
      <div
        className="text-center relative cursor-help"
        onMouseEnter={() => startHover('scanTime')}
        onMouseLeave={endHover}
      >
        <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
          Scan time
        </div>
        <div
          className={`text-[26px] font-mono font-extrabold leading-none mt-1 ${
            hasActiveSequence ? 'text-cyan-100' : 'text-slate-500'
          }`}
        >
          {hasActiveSequence ? kpis.scanTimeFormatted : '--:--'}
        </div>

        {visibleTip === 'scanTime' && (
          <div className="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-full mb-2.5 w-64 bg-[#0e1524] border border-cyan-400/55 rounded-lg p-3 shadow-2xl text-left z-50">
            <div className="text-[11px] font-mono font-bold uppercase text-cyan-300 mb-1">
              Increases Scan Time
            </div>
            <p className="text-xs text-slate-200 leading-relaxed">
              ↑ TR, ↑ NEX, ↑ Base Matrix, ↑ Phase Oversampling, ↑ Slices / Concat, or ↓ ETL.
            </p>
          </div>
        )}
      </div>

      {/* Centered Stylized Triangle */}
      <div className="flex items-center justify-center my-1">
        <svg viewBox="0 0 64 50" className="w-[72px] h-[54px] select-none overflow-visible">
          <defs>
            <linearGradient id="triFillSm" x1="50%" y1="0%" x2="50%" y2="100%">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity={hasActiveSequence ? '0.24' : '0.07'} />
              <stop offset="100%" stopColor="#f59e0b" stopOpacity={hasActiveSequence ? '0.10' : '0.03'} />
            </linearGradient>
            <linearGradient id="triStrokeSm" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor={hasActiveSequence ? '#fbbf24' : '#475569'} />
              <stop offset="50%" stopColor={hasActiveSequence ? '#22d3ee' : '#475569'} />
              <stop offset="100%" stopColor={hasActiveSequence ? '#34d399' : '#475569'} />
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
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
          <circle cx="32" cy="5" r="3.6" fill={hasActiveSequence ? '#22d3ee' : '#64748b'} filter={hasActiveSequence ? 'url(#nodeGlowSm)' : undefined} />
          <circle cx="6" cy="45" r="3.6" fill={snrColor} filter={hasActiveSequence ? 'url(#nodeGlowSm)' : undefined} />
          <circle cx="58" cy="45" r="3.6" fill={hasActiveSequence ? '#34d399' : '#64748b'} filter={hasActiveSequence ? 'url(#nodeGlowSm)' : undefined} />
        </svg>
      </div>

      {/* Bottom Corners: Rel. SNR & Voxel Size (each with 5s hover tooltip) */}
      <div className="flex items-end justify-between gap-2">
        <div
          className="min-w-0 relative cursor-help"
          onMouseEnter={() => startHover('snr')}
          onMouseLeave={endHover}
        >
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
            Rel. SNR
          </div>
          <div
            className="text-[24px] font-mono font-extrabold leading-none mt-1"
            style={{ color: snrColor }}
          >
            {hasActiveSequence ? `${kpis.snrPercent}%` : '--%'}
          </div>

          {visibleTip === 'snr' && (
            <div className="pointer-events-none absolute left-0 bottom-full mb-2.5 w-64 bg-[#0e1524] border border-amber-400/55 rounded-lg p-3 shadow-2xl text-left z-50">
              <div className="text-[11px] font-mono font-bold uppercase text-amber-300 mb-1">
                Increases Rel. SNR
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">
                ↑ FOV Read / FOV Phase, ↑ Thickness, ↓ Base Matrix, ↑ NEX (√NEX), ↑ Phase Oversampling, ↑ TR, or ↓ TE / ETL.
              </p>
            </div>
          )}
        </div>

        <div
          className="text-right min-w-0 relative cursor-help"
          onMouseEnter={() => startHover('voxelSize')}
          onMouseLeave={endHover}
        >
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
            Voxel size
          </div>
          <div
            className={`text-[15.5px] font-mono font-bold leading-tight mt-1 whitespace-nowrap ${
              hasActiveSequence ? 'text-emerald-200' : 'text-slate-500'
            }`}
          >
            {voxelStr} <span className={`text-[11px] ${hasActiveSequence ? 'text-emerald-300/75' : 'text-slate-600'}`}>mm</span>
          </div>

          {visibleTip === 'voxelSize' && (
            <div className="pointer-events-none absolute right-0 bottom-full mb-2.5 w-64 bg-[#0e1524] border border-emerald-400/55 rounded-lg p-3 shadow-2xl text-left z-50">
              <div className="text-[11px] font-mono font-bold uppercase text-emerald-300 mb-1">
                Increases Voxel Size
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">
                ↑ FOV Read, ↑ FOV Phase, ↑ Slice Thickness, or ↓ Base Matrix.
              </p>
            </div>
          )}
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
      className={`flex items-center gap-2 px-4 py-1.5 rounded-md text-[13px] font-semibold transition-colors ${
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
  warningTooltip,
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
  warningTooltip?: string;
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
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-1.5 text-xs">
        <span className="text-slate-300 font-semibold truncate flex items-center gap-1.5">
          <span>
            {label}
            {unit ? <span className="text-slate-400 font-normal ml-1">({unit})</span> : null}
          </span>
          {warningTooltip && (
            <span title={warningTooltip} className="inline-flex items-center cursor-help">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            </span>
          )}
        </span>
        {hint && (
          <span className="text-[11px] font-mono text-amber-300/90 shrink-0">{hint}</span>
        )}
      </div>

      <div
        ref={boxRef}
        title="Type a number or scroll mouse wheel (Shift for 5× step)"
        className={`h-10 flex items-stretch rounded-lg bg-[#111827] border transition-colors overflow-hidden ${
          warningTooltip
            ? 'border-amber-500/65 hover:border-amber-400'
            : focused
            ? 'border-amber-400 ring-1 ring-amber-400/30'
            : 'border-[#263449] hover:border-[#3b4f6e]'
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
          className="flex-1 min-w-0 bg-transparent px-3 font-mono text-[15px] font-bold text-white outline-none"
        />

        <div className="w-7 shrink-0 flex flex-col border-l border-[#1f2937]">
          <button
            type="button"
            tabIndex={-1}
            onClick={() => handleStep(1)}
            className="flex-1 flex items-center justify-center text-slate-400 hover:text-amber-300 hover:bg-[#1a2436] transition-colors"
            aria-label={`Increase ${label}`}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={() => handleStep(-1)}
            className="flex-1 flex items-center justify-center text-slate-400 hover:text-amber-300 hover:bg-[#1a2436] border-t border-[#1f2937] transition-colors"
            aria-label={`Decrease ${label}`}
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
