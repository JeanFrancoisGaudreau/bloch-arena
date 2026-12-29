import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Compass,
  Copy,
  GripVertical,
  Loader2,
  Lock,
  Pencil,
  Play,
  Plus,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useExamStore } from '../store/useExamStore';
import { usePlanningStore } from '../store/usePlanningStore';
import { computeSequenceKPIs } from '../engine/kpis';

const QUICK_PLANES = ['AX', 'COR', 'SAG'] as const;
const QUICK_TYPES = ['T1', 'T2', 'DP', 'FLAIR', 'STIR'] as const;

export function ProtocolSidebar() {
  const manifest = useExamStore((s) => s.manifest);
  const isLoadingAnatomy = useExamStore((s) => s.isLoadingAnatomy);
  const sequences = useExamStore((s) => s.sequences);

  const addSequence = useExamStore((s) => s.addSequence);
  const duplicateSequence = useExamStore((s) => s.duplicateSequence);
  const deleteSequence = useExamStore((s) => s.deleteSequence);
  const reorderSequence = useExamStore((s) => s.reorderSequence);
  const renameSequence = useExamStore((s) => s.renameSequence);
  const requestAcquireSequence = useExamStore((s) => s.requestAcquireSequence);

  const selectedSequenceId = usePlanningStore((s) => s.selectedSequenceId);
  const redOverlaySequenceId = usePlanningStore((s) => s.redOverlaySequenceId);
  const selectSequence = usePlanningStore((s) => s.selectSequence);
  const toggleRedOverlaySequence = usePlanningStore((s) => s.toggleRedOverlaySequence);
  const activeViewportIndex = usePlanningStore((s) => s.activeViewportIndex);
  const assignStackToViewport = usePlanningStore((s) => s.assignStackToViewport);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  // Quick-name Star popup state
  const [starSeqId, setStarSeqId] = useState<string | null>(null);
  const [starPlane, setStarPlane] = useState<(typeof QUICK_PLANES)[number]>('AX');
  const [starType, setStarType] = useState<(typeof QUICK_TYPES)[number]>('T2');

  const startDrag = (e: React.DragEvent, stackId: string) => {
    e.dataTransfer.setData('application/x-mri-stack-id', stackId);
    e.dataTransfer.setData('text/plain', stackId);
    e.dataTransfer.effectAllowed = 'copy';
  };

  const commitRename = () => {
    if (editingId) {
      const trimmed = editingText.trim();
      if (trimmed) renameSequence(editingId, trimmed);
    }
    setEditingId(null);
  };

  const openStarPopup = (seqId: string, currentName: string) => {
    const upper = currentName.toUpperCase();
    const matchedPlane = QUICK_PLANES.find((p) => upper.includes(p)) ?? 'AX';
    const matchedType = QUICK_TYPES.find((t) => upper.includes(t)) ?? 'T2';
    setStarPlane(matchedPlane);
    setStarType(matchedType);
    setStarSeqId(seqId);
  };

  const applyStarName = () => {
    if (starSeqId) {
      renameSequence(starSeqId, `${starPlane} ${starType}`);
    }
    setStarSeqId(null);
  };

  const firstEditableIdx = sequences.findIndex((s) => !s.isScout);

  return (
    <>
      <aside className="w-[268px] shrink-0 bg-[#111827] border-r border-[#1f2937] flex flex-col overflow-hidden">
        {/* Sequence Queue Header (Spine switcher & mm extent removed per user request) */}
        <div className="px-3 py-2.5 border-b border-[#1f2937] flex items-center justify-between">
          <div className="text-[11px] font-mono uppercase tracking-wider text-slate-300 font-semibold">
            Sequences ({sequences.length})
          </div>
          <button
            onClick={() => addSequence(false)}
            disabled={!manifest || isLoadingAnatomy}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-[10.5px] font-semibold transition-colors disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Sequence
          </button>
        </div>

        {/* Unified Sequence List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
          {sequences.map((seq, idx) => {
            const isScout = !!seq.isScout;
            const isSelected = seq.id === selectedSequenceId;
            const isRedShown = seq.id === redOverlaySequenceId;
            const kpis = computeSequenceKPIs(seq.params);
            const isCompleted = seq.status === 'completed' && !!seq.acquiredStackId;
            const isAcquiring = seq.status === 'acquiring';
            const isEditing = editingId === seq.id;

            if (isScout) {
              const scoutStyle =
                seq.id === 'scout-sagittal'
                  ? {
                      card: 'bg-[#0a1d2a]/90 border-cyan-500/45 border-l-[3px] border-l-cyan-400 hover:bg-[#0e2636]',
                      icon: 'text-cyan-300',
                      badge: 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50',
                    }
                  : seq.id === 'scout-coronal'
                  ? {
                      card: 'bg-[#20160d]/90 border-orange-500/45 border-l-[3px] border-l-orange-400 hover:bg-[#2b1e12]',
                      icon: 'text-orange-300',
                      badge: 'bg-orange-500/20 text-orange-200 border-orange-400/50',
                    }
                  : {
                      card: 'bg-[#0c1a2e]/90 border-sky-500/45 border-l-[3px] border-l-sky-400 hover:bg-[#11243d]',
                      icon: 'text-sky-300',
                      badge: 'bg-sky-500/20 text-sky-200 border-sky-400/50',
                    };

              return (
                <div
                  key={seq.id}
                  data-testid={`scout-seq-${seq.id}`}
                  draggable={isCompleted}
                  onDragStart={(e) => {
                    if (isCompleted && seq.acquiredStackId) {
                      startDrag(e, seq.acquiredStackId);
                    }
                  }}
                  onDoubleClick={() => {
                    if (seq.acquiredStackId) {
                      assignStackToViewport(activeViewportIndex, seq.acquiredStackId);
                    }
                  }}
                  title="Localizer / Scout — drag into any box or double-click to display"
                  className={`rounded-lg border px-2 py-1.5 transition-all cursor-grab active:cursor-grabbing ${scoutStyle.card}`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1 min-w-0">
                      <GripVertical className="w-3 h-3 text-slate-400/80 shrink-0" />
                      <Compass className={`w-3.5 h-3.5 shrink-0 ${scoutStyle.icon}`} />
                      <span className="text-[11px] font-semibold text-slate-100 truncate">
                        {idx + 1}. {seq.name}
                      </span>
                    </div>
                    <span
                      className={`text-[8.5px] font-mono font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border shrink-0 ${scoutStyle.badge}`}
                    >
                      Scout
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[9px] font-mono text-slate-300/85 mt-1 pl-4">
                    <span>
                      {seq.params.geometry.numSlices} sl · {seq.params.geometry.sliceThickness.toFixed(1)} mm · Localizer
                    </span>
                    <span className="text-emerald-300 flex items-center gap-0.5">
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      OK
                    </span>
                  </div>
                </div>
              );
            }

            // Completed user sequence: double-click toggles RED planning box overlay (does NOT load into viewport!)
            if (isCompleted) {
              return (
                <div
                  key={seq.id}
                  draggable
                  onDragStart={(e) => {
                    if (seq.acquiredStackId) startDrag(e, seq.acquiredStackId);
                  }}
                  onClick={() => selectSequence(seq.id, seq.params)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    selectSequence(seq.id, seq.params);
                    toggleRedOverlaySequence(seq.id);
                  }}
                  title="Double-click to show/hide its red planning box. Drag to a viewport to display images."
                  className={`group rounded-lg border p-2 transition-all cursor-grab active:cursor-grabbing ${
                    isRedShown
                      ? 'bg-red-950/25 border-red-500/80 ring-1 ring-red-500/35'
                      : isSelected
                      ? 'bg-[#111722] border-slate-600/80'
                      : 'bg-[#0a0e16] border-[#1c2432] hover:border-slate-600/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1 min-w-0 flex-1">
                      <GripVertical className="w-3 h-3 text-slate-600 shrink-0" />
                      <span className={`text-[11.5px] font-semibold truncate ${isRedShown ? 'text-red-200' : 'text-slate-400'}`}>
                        {idx + 1}. {seq.name}
                      </span>
                    </div>
                    <Lock className={`w-3 h-3 shrink-0 ${isRedShown ? 'text-red-400' : 'text-slate-500'}`} />
                  </div>

                  <div className="flex items-center justify-between text-[9.5px] font-mono text-slate-500 mt-1 pl-4">
                    <span>
                      TR {seq.params.trMs} / TE {seq.params.teMs}
                      {seq.params.tiMs > 0 ? ` / TI ${seq.params.tiMs}` : ''}
                    </span>
                    <span>{kpis.scanTimeFormatted}</span>
                  </div>

                  <div className="flex items-center justify-between mt-1.5 pt-1 border-t border-[#1c2432]">
                    <span className={`flex items-center gap-1 text-[9.5px] font-mono ${isRedShown ? 'text-red-300' : 'text-slate-400'}`}>
                      <CheckCircle2 className={`w-3 h-3 ${isRedShown ? 'text-red-400' : 'text-slate-500'}`} />
                      Completed sequence
                    </span>
                    <div
                      className="flex items-center gap-1 opacity-80 group-hover:opacity-100"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        onClick={() => duplicateSequence(seq.id)}
                        title="Clone as a new editable sequence"
                        className="p-1 rounded hover:bg-[#1f2a3d] text-slate-400 hover:text-slate-100"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => deleteSequence(seq.id)}
                        title="Delete Sequence"
                        className="p-1 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-400"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            }

            const canMoveUp = firstEditableIdx >= 0 && idx > firstEditableIdx;
            const canMoveDown = idx < sequences.length - 1;

            return (
              <div
                key={seq.id}
                onClick={() => selectSequence(seq.id, seq.params)}
                className={`group rounded-lg border p-2 transition-all cursor-pointer relative overflow-hidden ${
                  isSelected
                    ? 'bg-[#1a2436] border-amber-500/80 shadow-md shadow-amber-500/5'
                    : 'bg-[#0d131f] border-[#1f2937] hover:border-[#334155]'
                }`}
              >
                {isAcquiring && (
                  <div
                    className="absolute inset-y-0 left-0 bg-cyan-500/15 transition-all duration-100 pointer-events-none"
                    style={{ width: `${Math.round(seq.progress * 100)}%` }}
                  />
                )}

                <div className="relative z-10">
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1 min-w-0 flex-1">
                      {isEditing ? (
                        <input
                          autoFocus
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitRename();
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="w-full bg-[#090d14] border border-amber-400 rounded px-1.5 py-0.5 text-[11px] font-semibold text-white outline-none"
                        />
                      ) : (
                        <span
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setEditingId(seq.id);
                            setEditingText(seq.name);
                          }}
                          title="Double-click or click pencil to rename"
                          className="text-[11.5px] font-semibold text-slate-100 truncate"
                        >
                          {idx + 1}. {seq.name}
                        </span>
                      )}
                    </div>
                    {!isEditing && (
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            openStarPopup(seq.id, seq.name);
                          }}
                          title="Quick name sequence (AX/COR/SAG + T1/T2/DP/FLAIR/STIR)"
                          className="p-1 rounded text-amber-400/80 hover:text-amber-300 hover:bg-[#273449]"
                        >
                          <Star className="w-3 h-3" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingId(seq.id);
                            setEditingText(seq.name);
                          }}
                          title="Rename Sequence"
                          className="p-1 rounded text-slate-400 hover:text-amber-300 hover:bg-[#273449]"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-[9.5px] font-mono text-slate-400 mt-1">
                    <span>
                      TR {seq.params.trMs} / TE {seq.params.teMs}
                      {seq.params.tiMs > 0 ? ` / TI ${seq.params.tiMs}` : ''}
                    </span>
                    <span className="text-slate-300">{kpis.scanTimeFormatted}</span>
                  </div>

                  {/* Full-width spaced action icon row (yellow sl/mm text removed!) */}
                  <div
                    className="flex items-center justify-between mt-1.5 pt-1.5 border-t border-[#1f2937]/70"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isAcquiring ? (
                      <span className="flex items-center gap-1 text-[10px] font-mono text-cyan-300">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Acquiring...
                      </span>
                    ) : (
                      <div className="w-full flex items-center justify-around gap-1">
                        <button
                          onClick={() => requestAcquireSequence(seq.id)}
                          disabled={isAcquiring}
                          title="Acquire Sequence"
                          className="p-1 rounded hover:bg-emerald-500/20 text-emerald-400 disabled:opacity-30"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </button>
                        <button
                          onClick={() => reorderSequence(seq.id, 'up')}
                          disabled={!canMoveUp}
                          title="Move Up"
                          className="p-1 rounded hover:bg-[#273449] text-slate-300 hover:text-white disabled:opacity-25"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => reorderSequence(seq.id, 'down')}
                          disabled={!canMoveDown}
                          title="Move Down"
                          className="p-1 rounded hover:bg-[#273449] text-slate-300 hover:text-white disabled:opacity-25"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => duplicateSequence(seq.id)}
                          title="Duplicate Sequence"
                          className="p-1 rounded hover:bg-[#273449] text-slate-300 hover:text-white"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => deleteSequence(seq.id)}
                          title="Delete Sequence"
                          className="p-1 rounded hover:bg-rose-500/20 text-slate-300 hover:text-rose-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          {sequences.length === 0 && (
            <div className="text-center py-6 px-3 text-[11px] text-slate-500">
              Select a region to load scouts.
            </div>
          )}
        </div>
      </aside>

      {/* Star Quick-Name Popup */}
      {starSeqId && (
        <div
          className="fixed inset-0 z-[65] bg-[#06090f]/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setStarSeqId(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[380px] bg-[#0e1420] border border-[#243247] rounded-2xl shadow-2xl p-5 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-white">
                <Star className="w-4 h-4 text-amber-400 fill-amber-400/25" />
                <span>Quick Sequence Name</span>
              </div>
              <button
                onClick={() => setStarSeqId(null)}
                className="p-1 rounded hover:bg-[#1e293b] text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Plane
              </span>
              <div className="grid grid-cols-3 gap-2">
                {QUICK_PLANES.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setStarPlane(p)}
                    className={`py-2 rounded-lg text-xs font-mono font-bold border transition-colors ${
                      starPlane === p
                        ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                        : 'bg-[#090d14] text-slate-300 border-[#243247] hover:border-cyan-500/60'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                Sequence Type
              </span>
              <div className="grid grid-cols-5 gap-1.5">
                {QUICK_TYPES.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setStarType(t)}
                    className={`py-2 rounded-lg text-[11px] font-mono font-bold border transition-colors ${
                      starType === t
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-[#090d14] text-slate-300 border-[#243247] hover:border-amber-500/60'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            <div className="px-3 py-2 rounded-lg bg-[#090d14] border border-[#1f2937] flex items-center justify-between">
              <span className="text-[10.5px] font-mono text-slate-400">Sequence name:</span>
              <span className="text-sm font-mono font-bold text-amber-300">
                {starPlane} {starType}
              </span>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setStarSeqId(null)}
                className="px-3.5 py-1.5 rounded-lg bg-[#111827] hover:bg-[#1e293b] border border-[#263449] text-slate-300 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={applyStarName}
                className="px-4 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold"
              >
                Apply Name
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
