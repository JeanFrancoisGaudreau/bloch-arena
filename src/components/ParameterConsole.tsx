import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Compass,
  Link2,
  Loader2,
  Lock,
  Play,
  RotateCcw,
  Slash,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { normalizeSatBands, snapPhaseOversampling, type SequenceKPIs } from '../types/mri';
import { computeMinTrMs, computeSequenceKPIs } from '../engine/kpis';
import { getPhaseEncodingDropdownState } from '../engine/geometry';
import { useExamStore } from '../store/useExamStore';
import { type ContrastQuickPreset, usePlanningStore } from '../store/usePlanningStore';

type ConsoleTab = 'contrast' | 'geometry';
type TooltipTarget = 'scanTime' | 'snr' | 'voxelSize' | null;

const TR_TE_PRESETS: Array<{
  id: Extract<ContrastQuickPreset, 'T1' | 'T2' | 'PD'>;
  label: string;
  sub: string;
}> = [
  { id: 'T1', label: 'T1', sub: 'TR 550 · TE 12' },
  { id: 'T2', label: 'T2', sub: 'TR 2800 · TE 95' },
  { id: 'PD', label: 'PD', sub: 'TR 2800 · TE 12' },
];

const TI_PRESETS: Array<{
  id: Extract<ContrastQuickPreset, 'TI_OFF' | 'FLAIR' | 'STIR'>;
  label: string;
  sub: string;
}> = [
  { id: 'TI_OFF', label: 'Off', sub: 'TI 0 ms' },
  { id: 'FLAIR', label: 'FLAIR', sub: 'TI 2300 · TR 9000 / TE 105' },
  { id: 'STIR', label: 'STIR', sub: 'TI 165 · TR 4500 / TE 65' },
];

export function ParameterConsole() {
  const [activeTab, setActiveTab] = useState<ConsoleTab>('contrast');
  const [peMenuOpen, setPeMenuOpen] = useState(false);
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const peDropdownRef = useRef<HTMLDivElement>(null);
  const presetPopoverRef = useRef<HTMLDivElement>(null);

  const sequences = useExamStore((s) => s.sequences);
  const requestAcquireSequence = useExamStore((s) => s.requestAcquireSequence);

  const selectedSequenceId = usePlanningStore((s) => s.selectedSequenceId);
  const redOverlaySequenceId = usePlanningStore((s) => s.redOverlaySequenceId);
  const activeParams = usePlanningStore((s) => s.activeParams);
  const syncConcatWithTr = usePlanningStore((s) => s.syncConcatWithTr);
  const updateParams = usePlanningStore((s) => s.updateParams);
  const updateGeometry = usePlanningStore((s) => s.updateGeometry);
  const setSatBandCount = usePlanningStore((s) => s.setSatBandCount);
  const updateSatBand = usePlanningStore((s) => s.updateSatBand);
  const resetSatBands = usePlanningStore((s) => s.resetSatBands);
  const setSyncConcatWithTr = usePlanningStore((s) => s.setSyncConcatWithTr);
  const applyContrastPreset = usePlanningStore((s) => s.applyContrastPreset);

  useEffect(() => {
    if (!peMenuOpen && !presetMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (peMenuOpen && peDropdownRef.current && !peDropdownRef.current.contains(e.target as Node)) {
        setPeMenuOpen(false);
      }
      if (
        presetMenuOpen &&
        presetPopoverRef.current &&
        !presetPopoverRef.current.contains(e.target as Node)
      ) {
        setPresetMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [peMenuOpen, presetMenuOpen]);

  const selectedSeq = sequences.find((s) => s.id === selectedSequenceId) ?? null;
  const isCompletedUserSeq =
    !!selectedSeq && !selectedSeq.isScout && selectedSeq.status === 'completed';
  // Only show the red read-only parameter tabs when the user explicitly double-clicks a completed sequence
  const isInspectingCompleted =
    isCompletedUserSeq && redOverlaySequenceId === selectedSeq?.id;
  const isEditable = !!selectedSeq && !selectedSeq.isScout && selectedSeq.status === 'planned';
  const showParameters = isEditable || isInspectingCompleted;
  const isReadOnly = isInspectingCompleted;
  const hasActiveSequence = !!selectedSeq && !selectedSeq.isScout;
  const isAcquiring = selectedSeq?.status === 'acquiring';
  const displayedParams = isInspectingCompleted && selectedSeq ? selectedSeq.params : activeParams;
  const baselineParams = selectedSeq?.initialParams ?? displayedParams;
  const kpis = computeSequenceKPIs(displayedParams, baselineParams);
  const peState = getPhaseEncodingDropdownState(displayedParams.geometry);
  const satBands = normalizeSatBands(displayedParams.satBands);
  const activeSatCount: 0 | 1 | 2 =
    satBands[0].enabled && satBands[1].enabled ? 2 : satBands[0].enabled ? 1 : 0;

  // Absolute physical min TR across up to 8 concatenations when Sync is on; else current concat's min TR
  const trMinBound = syncConcatWithTr
    ? computeMinTrMs(
        displayedParams.geometry.numSlices,
        8,
        displayedParams.teMs,
        displayedParams.tiMs,
        displayedParams.etl
      )
    : kpis.minTrMs;

  const choosePreset = (preset: ContrastQuickPreset) => {
    applyContrastPreset(preset);
    setPresetMenuOpen(false);
  };

  return (
    <footer className="h-[30vh] min-h-[260px] max-h-[340px] shrink-0 bg-[#111827] border-t border-[#1f2937] px-3.5 py-2.5 flex items-stretch gap-3.5 relative z-20">
      {/* Unified 2-Tab Parameter Deck — Full Estate Horizontal Tiles */}
      <div className="flex-1 min-w-0 bg-[#0b1019] border border-[#1f2937] rounded-xl flex flex-col overflow-visible">
        <div className="h-11 shrink-0 bg-[#0e1522] border-b border-[#1f2937] px-3.5 rounded-t-xl flex items-center justify-between gap-2 overflow-x-auto">
          <div className="flex items-center gap-2 shrink-0">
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

          <div className="flex items-center gap-2.5 shrink-0">
            {showParameters && (
              <div
                data-testid="sat-bands-toolbar"
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border ${
                  isReadOnly
                    ? 'bg-red-950/20 border-red-500/40'
                    : 'bg-[#090e17] border-[#223047]'
                }`}
              >
                <span
                  className={`flex items-center gap-1 text-[11.5px] font-mono font-bold uppercase tracking-wide mr-0.5 ${
                    isReadOnly ? 'text-red-400' : 'text-purple-300'
                  }`}
                >
                  <Slash className="w-3.5 h-3.5" />
                  Sat Bands
                </span>
                {([0, 1, 2] as const).map((cnt) => {
                  const selected = activeSatCount === cnt;
                  const lbl = cnt === 0 ? 'Off' : cnt === 1 ? '1 Band' : '2 Bands';
                  return (
                    <button
                      key={cnt}
                      type="button"
                      disabled={isReadOnly}
                      data-testid={`sat-count-${cnt}`}
                      onClick={() => !isReadOnly && setSatBandCount(cnt)}
                      className={`px-2 py-0.5 rounded text-[11.5px] font-mono font-bold transition-colors ${
                        isReadOnly
                          ? selected
                            ? 'bg-red-500/25 text-red-300 border border-red-500/50 cursor-not-allowed'
                            : 'text-red-400/45 cursor-not-allowed'
                          : selected
                          ? 'bg-purple-500/25 text-purple-200 border border-purple-400/60'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-[#151f32] border border-transparent'
                      }`}
                    >
                      {lbl}
                    </button>
                  );
                })}

                {activeSatCount >= 1 && (
                  <div className="flex items-center gap-1.5 pl-1.5 ml-0.5 border-l border-[#243247]">
                    <span
                      className={`text-[11px] font-mono ${
                        isReadOnly ? 'text-red-300/80' : 'text-slate-400'
                      }`}
                    >
                      Width
                    </span>
                    <button
                      type="button"
                      disabled={isReadOnly}
                      onClick={() => {
                        if (isReadOnly) return;
                        const nextW = Math.max(10, satBands[0].thicknessMm - 5);
                        updateSatBand(1, { thicknessMm: nextW });
                        if (activeSatCount === 2) updateSatBand(2, { thicknessMm: nextW });
                      }}
                      className={`px-1.5 py-0.2 rounded border text-xs font-mono font-bold ${
                        isReadOnly
                          ? 'border-red-500/35 text-red-400/50 cursor-not-allowed'
                          : 'border-[#2c3c55] text-slate-300 hover:text-purple-200 hover:bg-[#172236]'
                      }`}
                      title="Decrease saturation band thickness (-5 mm)"
                    >
                      -
                    </button>
                    <span
                      data-testid="sat-band-thickness"
                      className={`text-xs font-mono font-bold min-w-[44px] text-center ${
                        isReadOnly ? 'text-red-400' : 'text-purple-200'
                      }`}
                    >
                      {Math.round(satBands[0].thicknessMm)} mm
                    </span>
                    <button
                      type="button"
                      disabled={isReadOnly}
                      onClick={() => {
                        if (isReadOnly) return;
                        const nextW = Math.min(120, satBands[0].thicknessMm + 5);
                        updateSatBand(1, { thicknessMm: nextW });
                        if (activeSatCount === 2) updateSatBand(2, { thicknessMm: nextW });
                      }}
                      className={`px-1.5 py-0.2 rounded border text-xs font-mono font-bold ${
                        isReadOnly
                          ? 'border-red-500/35 text-red-400/50 cursor-not-allowed'
                          : 'border-[#2c3c55] text-slate-300 hover:text-purple-200 hover:bg-[#172236]'
                      }`}
                      title="Increase saturation band thickness (+5 mm)"
                    >
                      +
                    </button>
                    {!isReadOnly && (
                      <button
                        type="button"
                        onClick={resetSatBands}
                        title="Reset saturation band positions & angles"
                        className="p-1 rounded text-slate-400 hover:text-purple-200 hover:bg-[#172236]"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {isInspectingCompleted && (
              <span
                data-testid="completed-sequence-badge"
                className="flex items-center gap-1.5 text-xs font-mono font-semibold text-red-400 px-2.5 py-1 rounded-md bg-red-950/35 border border-red-500/45"
              >
                <Lock className="w-3.5 h-3.5" />
                Completed sequence
              </span>
            )}
          </div>
        </div>

        <div className="flex-1 px-4 py-3 flex flex-col justify-between gap-2.5 overflow-visible min-h-0">
          {!showParameters ? (
            <div className="flex-1 w-full text-center text-sm font-mono text-slate-400 flex items-center justify-center">
              <span>
                Click <span className="text-amber-300 font-semibold">+ Add Sequence</span> in the
                left panel to plan and acquire a sequence.
              </span>
            </div>
          ) : activeTab === 'contrast' ? (
            <>
              {/* Quick Star Preset Bar directly above TR / TE / TI */}
              <div className="w-full grid grid-cols-4 gap-2.5 items-center shrink-0">
                <div
                  className={`col-span-3 flex items-center justify-between border rounded-md px-3 py-1 relative ${
                    isReadOnly
                      ? 'bg-red-950/20 border-red-500/35'
                      : 'bg-[#0d1421] border-[#1d2a3d]'
                  }`}
                  ref={presetPopoverRef}
                >
                  <button
                    type="button"
                    disabled={isReadOnly}
                    data-testid="contrast-preset-star"
                    onClick={() => !isReadOnly && setPresetMenuOpen((v) => !v)}
                    className={`flex items-center gap-1.5 px-2 py-0.5 rounded border text-xs font-semibold transition-colors ${
                      isReadOnly
                        ? 'bg-red-950/30 border-red-500/35 text-red-400/75 cursor-not-allowed'
                        : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/45 text-amber-300'
                    }`}
                    title={
                      isReadOnly
                        ? 'Read-only completed sequence'
                        : 'Quick TR, TE (T1 / T2 / PD) and TI (Off / FLAIR / STIR) presets'
                    }
                  >
                    <Star className={`w-3.5 h-3.5 ${isReadOnly ? 'text-red-400/70' : 'fill-amber-300/30'}`} />
                    <span>Quick TR / TE / TI</span>
                  </button>

                  <span
                    className={`text-[11px] font-mono hidden sm:inline ${
                      isReadOnly ? 'text-red-300/80' : 'text-slate-400'
                    }`}
                  >
                    {kpis.slicesPerConcat} sl/concat · ~{Math.round(kpis.sliceTimeMs)} ms/sl · Min TR{' '}
                    <span className={`font-semibold ${isReadOnly ? 'text-red-400' : 'text-amber-300'}`}>
                      {kpis.minTrMs} ms
                    </span>
                  </span>

                  {!isReadOnly && presetMenuOpen && (
                    <div
                      data-testid="contrast-preset-popover"
                      className="absolute left-0 bottom-full mb-2 w-[380px] max-w-[92vw] bg-[#0d1422] border border-amber-500/45 rounded-xl shadow-2xl p-3.5 z-50 space-y-3"
                    >
                      <div className="flex items-center justify-between border-b border-[#1f2937] pb-2">
                        <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-300">
                          <Star className="w-3.5 h-3.5 fill-amber-300/30" />
                          <span>Contrast Quick Presets</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setPresetMenuOpen(false)}
                          className="text-slate-400 hover:text-white p-0.5 rounded"
                          aria-label="Close quick presets"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div>
                        <div className="text-[10.5px] font-mono uppercase tracking-wider text-slate-400 mb-1.5">
                          Quick TR &amp; TE (Weighting)
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {TR_TE_PRESETS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => choosePreset(p.id)}
                              className="flex flex-col items-center justify-center rounded-lg bg-[#111929] hover:bg-amber-500/20 border border-[#243247] hover:border-amber-400/70 py-2 px-1.5 transition-colors"
                            >
                              <span className="text-sm font-bold text-white">{p.label}</span>
                              <span className="text-[10px] font-mono text-amber-300/90 mt-0.5">
                                {p.sub}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="text-[10.5px] font-mono uppercase tracking-wider text-slate-400 mb-1.5">
                          Quick TI (Inversion Recovery)
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {TI_PRESETS.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => choosePreset(p.id)}
                              className="flex flex-col items-center justify-center rounded-lg bg-[#111929] hover:bg-cyan-500/20 border border-[#243247] hover:border-cyan-400/70 py-2 px-1.5 transition-colors text-center"
                            >
                              <span className="text-sm font-bold text-white">{p.label}</span>
                              <span className="text-[9.5px] font-mono text-cyan-300/90 mt-0.5 leading-tight">
                                {p.sub}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div
                  className={`text-[11px] font-mono text-right pr-1 truncate ${
                    isReadOnly ? 'text-red-300/80' : 'text-slate-400'
                  }`}
                >
                  Span{' '}
                  <span className={`font-semibold ${isReadOnly ? 'text-red-400' : 'text-amber-300'}`}>
                    {kpis.totalCoverageMm.toFixed(0)} mm
                  </span>
                </div>
              </div>

              {/* 4x2 Parameter Tiles Grid */}
              <div className="flex-1 w-full grid grid-cols-4 gap-2.5 min-h-0">
                <NumberBox
                  label="TR"
                  subLabel={`ms · Min ${kpis.minTrMs}`}
                  testId="param-tr"
                  min={trMinBound}
                  max={15000}
                  step={50}
                  readOnly={isReadOnly}
                  value={displayedParams.trMs}
                  onChange={(v) => updateParams({ trMs: v })}
                />
                <NumberBox
                  label="TE"
                  subLabel="ms"
                  testId="param-te"
                  min={5}
                  max={300}
                  step={1}
                  readOnly={isReadOnly}
                  value={displayedParams.teMs}
                  onChange={(v) => updateParams({ teMs: v })}
                />
                <NumberBox
                  label="TI"
                  subLabel={displayedParams.tiMs <= 0 ? 'ms · Off' : 'ms · IR active'}
                  testId="param-ti"
                  min={0}
                  max={5000}
                  step={10}
                  readOnly={isReadOnly}
                  value={displayedParams.tiMs}
                  onChange={(v) => updateParams({ tiMs: v })}
                />
                <NumberBox
                  label="ETL"
                  subLabel="Echo train"
                  testId="param-etl"
                  min={1}
                  max={32}
                  step={1}
                  readOnly={isReadOnly}
                  value={displayedParams.etl}
                  onChange={(v) => updateParams({ etl: v })}
                />
                <NumberBox
                  label="Slices"
                  subLabel={`${kpis.maxSlicesPerTr} max / TR`}
                  testId="param-slices"
                  min={1}
                  max={80}
                  step={1}
                  readOnly={isReadOnly}
                  value={displayedParams.geometry.numSlices}
                  onChange={(v) => updateGeometry({ numSlices: v })}
                />
                <NumberBox
                  label="Thickness"
                  subLabel="mm"
                  testId="param-thickness"
                  min={0.5}
                  max={12.0}
                  step={0.5}
                  decimals={1}
                  readOnly={isReadOnly}
                  value={displayedParams.geometry.sliceThickness}
                  onChange={(v) => updateGeometry({ sliceThickness: v })}
                />
                <NumberBox
                  label="Gap"
                  subLabel="mm"
                  testId="param-gap"
                  min={0.0}
                  max={10.0}
                  step={0.5}
                  decimals={1}
                  readOnly={isReadOnly}
                  value={displayedParams.geometry.sliceGap}
                  onChange={(v) => updateGeometry({ sliceGap: v })}
                />
                <NumberBox
                  label="Concat"
                  subLabel={
                    kpis.effectiveConcat > kpis.concatenations
                      ? `Min ${kpis.minRequiredConcat} req`
                      : `${kpis.slicesPerConcat} sl / pkg`
                  }
                  testId="param-concat"
                  min={1}
                  max={8}
                  step={1}
                  readOnly={isReadOnly}
                  value={displayedParams.concatenations}
                  onChange={(v) => updateParams({ concatenations: v })}
                  headerExtra={
                    <button
                      type="button"
                      disabled={isReadOnly}
                      data-testid="concat-sync-toggle"
                      onClick={() => !isReadOnly && setSyncConcatWithTr(!syncConcatWithTr)}
                      title={
                        isReadOnly
                          ? 'Read-only completed sequence'
                          : syncConcatWithTr
                          ? 'Concat ↔ TR sync is ON (adjusting TR or Concat keeps both synchronized)'
                          : 'Concat ↔ TR sync is OFF (manual Concat; TR stays ≥ Min TR)'
                      }
                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9.5px] font-mono font-bold uppercase border transition-colors ${
                        isReadOnly
                          ? 'bg-red-950/30 border-red-500/35 text-red-400/75 cursor-not-allowed'
                          : syncConcatWithTr
                          ? 'bg-cyan-500/20 border-cyan-400/55 text-cyan-300'
                          : 'bg-slate-800/70 border-slate-600 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Link2 className="w-2.5 h-2.5" />
                      Sync
                    </button>
                  }
                />
              </div>
            </>
          ) : (
            /* Geometry & Resolution Tab — 3x2 Spacious Parameter Tiles */
            <div className="flex-1 w-full grid grid-cols-3 gap-3 min-h-0">
              <NumberBox
                label="FOV Read"
                subLabel="mm · Frequency"
                testId="param-fov-read"
                min={60}
                max={500}
                step={5}
                readOnly={isReadOnly}
                value={displayedParams.geometry.fovRead}
                onChange={(v) => updateGeometry({ fovRead: v })}
              />
              <NumberBox
                label="FOV Phase"
                subLabel="mm · Phase"
                testId="param-fov-phase"
                min={60}
                max={500}
                step={5}
                readOnly={isReadOnly}
                value={displayedParams.geometry.fovPhase}
                onChange={(v) => updateGeometry({ fovPhase: v })}
              />

              {/* Phase Encoding Direction Dropdown Tile */}
              <div
                className={`border rounded-lg px-4 py-3 flex items-center justify-between gap-3 relative transition-colors ${
                  isReadOnly
                    ? 'bg-red-950/15 border-red-500/40'
                    : 'bg-[#0f1624] border-[#1e2b3e] hover:border-[#324663]'
                }`}
                ref={peDropdownRef}
              >
                <div className="min-w-0 flex flex-col justify-center">
                  <span
                    className={`text-[15px] font-bold leading-tight truncate ${
                      isReadOnly ? 'text-red-400' : 'text-slate-100'
                    }`}
                  >
                    Phase Encoding Direction
                  </span>
                  <span
                    className={`text-[12.5px] font-mono mt-1 ${
                      isReadOnly ? 'text-red-300/80' : 'text-amber-300/90'
                    }`}
                  >
                    Span {kpis.totalCoverageMm.toFixed(0)} mm
                  </span>
                </div>

                <button
                  type="button"
                  disabled={isReadOnly}
                  onClick={() => !isReadOnly && setPeMenuOpen((v) => !v)}
                  className={`h-10 w-[112px] shrink-0 px-3 rounded-md border text-[15px] font-mono font-bold flex items-center justify-between transition-colors ${
                    isReadOnly
                      ? 'bg-[#12090b] border-red-500/45 text-red-400 cursor-not-allowed'
                      : 'bg-[#090e17] hover:bg-[#141f31] border-[#263449] hover:border-sky-400/70 text-sky-200'
                  }`}
                >
                  <span>{peState.current}</span>
                  <ChevronDown className={`w-4 h-4 shrink-0 ${isReadOnly ? 'text-red-400/60' : 'text-slate-400'}`} />
                </button>

                {!isReadOnly && peMenuOpen && (
                  <div className="absolute right-0 bottom-full mb-1.5 w-[176px] bg-[#0e1524] border border-[#2c3c55] rounded-lg shadow-2xl overflow-hidden z-50">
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
                subLabel={`${kpis.matrixRead} × ${kpis.matrixPhase} px`}
                testId="param-matrix"
                min={64}
                max={512}
                step={16}
                readOnly={isReadOnly}
                value={displayedParams.baseMatrix}
                onChange={(v) => updateParams({ baseMatrix: v })}
              />
              <NumberBox
                label="NEX"
                subLabel="Averages"
                testId="param-nex"
                min={1}
                max={16}
                step={1}
                readOnly={isReadOnly}
                value={displayedParams.nex}
                onChange={(v) => updateParams({ nex: v })}
                warningTooltip={
                  !isReadOnly && kpis.isNexDiminishingReturns
                    ? `Diminishing returns (NEX ${displayedParams.nex}): SNR scales as √NEX while scan time grows linearly. Going from NEX 1 → 4 quadruples scan time for only 2× SNR.`
                    : undefined
                }
              />
              <NumberBox
                label="Phase Oversampling"
                subLabel="% · No-wrap (10% step)"
                testId="param-oversampling"
                min={0}
                max={100}
                step={10}
                snapToStep
                readOnly={isReadOnly}
                value={Math.round(displayedParams.phaseOversampling * 100)}
                onChange={(v) => {
                  updateParams({ phaseOversampling: snapPhaseOversampling(v / 100) });
                }}
              />
            </div>
          )}
        </div>
      </div>

      {/* Clean 3-Indicator Readout Panel (Triangle Removed) + Acquire Button */}
      <div className="w-[412px] shrink-0 bg-[#0b1019] border border-[#1f2937] rounded-xl p-2.5 flex items-stretch gap-2.5 overflow-visible">
        <SequenceReadoutPanel kpis={kpis} hasActiveSequence={hasActiveSequence} />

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

function SequenceReadoutPanel({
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
    <div
      data-testid="sequence-readout-panel"
      className="flex-1 min-w-0 flex flex-col justify-between gap-2 overflow-visible"
    >
      {/* Scan Time Card */}
      <div
        className="flex-1 bg-[#080d16] border border-[#1f2937] hover:border-cyan-500/45 rounded-lg px-3.5 py-2 flex items-center justify-between gap-2 relative cursor-help transition-colors"
        onMouseEnter={() => startHover('scanTime')}
        onMouseLeave={endHover}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              hasActiveSequence ? 'bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.65)]' : 'bg-slate-600'
            }`}
          />
          <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300 truncate">
            Scan time
          </span>
        </div>
        <span
          data-testid="readout-scan-time"
          className={`text-[23px] font-mono font-extrabold leading-none shrink-0 ${
            hasActiveSequence ? 'text-cyan-200' : 'text-slate-500'
          }`}
        >
          {hasActiveSequence ? kpis.scanTimeFormatted : '--:--'}
        </span>

        {visibleTip === 'scanTime' && (
          <div className="pointer-events-none absolute right-0 bottom-full mb-2 w-64 bg-[#0e1524] border border-cyan-400/55 rounded-lg p-3 shadow-2xl text-left z-50">
            <div className="text-[11px] font-mono font-bold uppercase text-cyan-300 mb-1">
              Increases Scan Time
            </div>
            <p className="text-xs text-slate-200 leading-relaxed">
              ↑ TR, ↑ NEX, ↑ Base Matrix, ↑ Phase Oversampling, ↑ Slices / Concat, or ↓ ETL.
            </p>
          </div>
        )}
      </div>

      {/* Rel. SNR Card */}
      <div
        className="flex-1 bg-[#080d16] border border-[#1f2937] hover:border-amber-500/45 rounded-lg px-3.5 py-2 flex items-center justify-between gap-2 relative cursor-help transition-colors"
        onMouseEnter={() => startHover('snr')}
        onMouseLeave={endHover}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0"
            style={{
              backgroundColor: snrColor,
              boxShadow: hasActiveSequence ? `0 0 8px ${snrColor}99` : undefined,
            }}
          />
          <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300 truncate">
            Rel. SNR
          </span>
        </div>
        <span
          data-testid="readout-snr"
          className="text-[23px] font-mono font-extrabold leading-none shrink-0"
          style={{ color: snrColor }}
        >
          {hasActiveSequence ? `${kpis.snrPercent}%` : '--%'}
        </span>

        {visibleTip === 'snr' && (
          <div className="pointer-events-none absolute right-0 bottom-full mb-2 w-64 bg-[#0e1524] border border-amber-400/55 rounded-lg p-3 shadow-2xl text-left z-50">
            <div className="text-[11px] font-mono font-bold uppercase text-amber-300 mb-1">
              Increases Rel. SNR
            </div>
            <p className="text-xs text-slate-200 leading-relaxed">
              ↑ FOV Read / FOV Phase, ↑ Thickness, ↓ Base Matrix, ↑ NEX (√NEX), ↑ Phase Oversampling, ↑ TR, or ↓ TE / ETL.
            </p>
          </div>
        )}
      </div>

      {/* Voxel Size Card */}
      <div
        className="flex-1 bg-[#080d16] border border-[#1f2937] hover:border-emerald-500/45 rounded-lg px-3 py-2 flex items-center justify-between gap-2 relative cursor-help transition-colors"
        onMouseEnter={() => startHover('voxelSize')}
        onMouseLeave={endHover}
      >
        <div className="flex items-center gap-2 shrink-0">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              hasActiveSequence ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]' : 'bg-slate-600'
            }`}
          />
          <span className="text-[11.5px] font-mono font-bold uppercase tracking-wider text-slate-300 whitespace-nowrap">
            Voxel size
          </span>
        </div>
        <span
          data-testid="readout-voxel"
          className={`text-[14.5px] font-mono font-bold leading-none whitespace-nowrap shrink-0 ${
            hasActiveSequence ? 'text-emerald-200' : 'text-slate-500'
          }`}
        >
          {voxelStr}{' '}
          <span className={`text-[11px] ${hasActiveSequence ? 'text-emerald-300/75' : 'text-slate-600'}`}>
            mm
          </span>
        </span>

        {visibleTip === 'voxelSize' && (
          <div className="pointer-events-none absolute right-0 bottom-full mb-2 w-64 bg-[#0e1524] border border-emerald-400/55 rounded-lg p-3 shadow-2xl text-left z-50">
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
      className={`flex items-center gap-2 px-4 py-1.5 rounded-md text-sm font-semibold transition-colors ${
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
  subLabel,
  headerExtra,
  warningTooltip,
  testId,
  min,
  max,
  step,
  decimals = 0,
  snapToStep = false,
  readOnly = false,
  value,
  onChange,
}: {
  label: string;
  subLabel?: string;
  headerExtra?: React.ReactNode;
  warningTooltip?: string;
  testId?: string;
  min: number;
  max: number;
  step: number;
  decimals?: number;
  snapToStep?: boolean;
  readOnly?: boolean;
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
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

  useEffect(() => {
    if (!focused || readOnly) setDraft(formatVal(value));
  }, [value, focused, decimals, readOnly]);

  const clampAndRound = (raw: number) => {
    const clamped = Math.max(min, Math.min(max, raw));
    const stepped =
      snapToStep && step > 0 ? min + Math.round((clamped - min) / step) * step : clamped;
    const bounded = Math.max(min, Math.min(max, stepped));
    const factor = Math.pow(10, decimals);
    return Math.round(bounded * factor) / factor;
  };

  const handleStep = (dir: 1 | -1, mult = 1) => {
    if (readOnlyRef.current) return;
    const next = clampAndRound(valueRef.current + dir * step * mult);
    onChangeRef.current(next);
    setDraft(formatVal(next));
  };

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheelNative = (e: WheelEvent) => {
      if (readOnlyRef.current) return;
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
    <div
      className={`border rounded-lg px-4 py-3 flex items-center justify-between gap-3 transition-colors h-full ${
        readOnly
          ? 'bg-red-950/15 border-red-500/40'
          : warningTooltip
          ? 'bg-[#0f1624] border-amber-500/55 hover:border-amber-400/80'
          : focused
          ? 'bg-[#0f1624] border-amber-400/75'
          : 'bg-[#0f1624] border-[#1e2b3e] hover:border-[#324663]'
      }`}
    >
      <div className="min-w-0 flex flex-col justify-center">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span
            className={`text-[15.5px] font-bold leading-tight ${
              readOnly ? 'text-red-400' : 'text-slate-100'
            }`}
          >
            {label}
          </span>
          {!readOnly && warningTooltip && (
            <span title={warningTooltip} className="inline-flex items-center cursor-help">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            </span>
          )}
          {headerExtra}
        </div>
        {subLabel && (
          <span
            className={`text-[12.5px] font-mono mt-1 truncate ${
              readOnly ? 'text-red-300/80' : 'text-amber-300/85'
            }`}
          >
            {subLabel}
          </span>
        )}
      </div>

      <div
        ref={boxRef}
        title={
          readOnly
            ? 'Read-only completed sequence parameter'
            : 'Type a number or scroll mouse wheel (Shift for 5× step)'
        }
        className={`w-[104px] h-10 shrink-0 flex items-stretch rounded-md border transition-colors overflow-hidden ${
          readOnly
            ? 'bg-[#12090b] border-red-500/45 cursor-not-allowed'
            : warningTooltip
            ? 'bg-[#090e17] border-amber-500/65 hover:border-amber-400'
            : focused
            ? 'bg-[#090e17] border-amber-400 ring-1 ring-amber-400/30'
            : 'bg-[#090e17] border-[#263449] hover:border-[#3b4f6e]'
        }`}
      >
        <input
          type="text"
          inputMode="decimal"
          data-testid={testId}
          value={draft}
          disabled={readOnly}
          readOnly={readOnly}
          onFocus={() => {
            if (readOnly) return;
            setFocused(true);
            setDraft(formatVal(value));
          }}
          onChange={(e) => {
            if (readOnly) return;
            const raw = e.target.value;
            setDraft(raw);
            if (raw.trim() === '' || raw === '-') return;
            const parsed = Number(raw);
            if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
              onChange(clampAndRound(parsed));
            }
          }}
          onBlur={() => {
            if (readOnly) return;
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
            if (readOnly) return;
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
          className={`flex-1 min-w-0 bg-transparent px-2.5 font-mono text-[17px] font-bold text-right outline-none ${
            readOnly ? 'text-red-400 cursor-not-allowed' : 'text-white'
          }`}
        />

        <div className={`w-6 shrink-0 flex flex-col border-l ${readOnly ? 'border-red-500/30' : 'border-[#1f2937]'}`}>
          <button
            type="button"
            tabIndex={-1}
            disabled={readOnly}
            onClick={() => handleStep(1)}
            className={`flex-1 flex items-center justify-center transition-colors ${
              readOnly
                ? 'text-red-400/40 cursor-not-allowed'
                : 'text-slate-400 hover:text-amber-300 hover:bg-[#1a2436]'
            }`}
            aria-label={`Increase ${label}`}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            tabIndex={-1}
            disabled={readOnly}
            onClick={() => handleStep(-1)}
            className={`flex-1 flex items-center justify-center border-t transition-colors ${
              readOnly
                ? 'text-red-400/40 border-red-500/30 cursor-not-allowed'
                : 'text-slate-400 hover:text-amber-300 hover:bg-[#1a2436] border-[#1f2937]'
            }`}
            aria-label={`Decrease ${label}`}
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
