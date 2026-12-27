import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Copy,
  GripVertical,
  Loader2,
  Lock,
  Pencil,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import type { SpineScoutType } from '../types/mri';
import { computeSequenceKPIs } from '../engine/kpis';
import { useExamStore } from '../store/useExamStore';
import { usePlanningStore } from '../store/usePlanningStore';

const SPINE_SCOUTS: Array<{ id: SpineScoutType; label: string }> = [
  { id: 'cervical', label: 'Cervical' },
  { id: 'thoracic', label: 'Thoracic' },
  { id: 'lumbar', label: 'Lumbar' },
];

export function ProtocolSidebar() {
  const activeAnatomy = useExamStore((s) => s.activeAnatomy);
  const spineScout = useExamStore((s) => s.spineScout);
  const manifest = useExamStore((s) => s.manifest);
  const isLoadingAnatomy = useExamStore((s) => s.isLoadingAnatomy);
  const sequences = useExamStore((s) => s.sequences);

  const selectSpineScout = useExamStore((s) => s.selectSpineScout);
  const addSequence = useExamStore((s) => s.addSequence);
  const duplicateSequence = useExamStore((s) => s.duplicateSequence);
  const deleteSequence = useExamStore((s) => s.deleteSequence);
  const reorderSequence = useExamStore((s) => s.reorderSequence);
  const renameSequence = useExamStore((s) => s.renameSequence);
  const acquireSequence = useExamStore((s) => s.acquireSequence);

  const selectedSequenceId = usePlanningStore((s) => s.selectedSequenceId);
  const selectSequence = usePlanningStore((s) => s.selectSequence);
  const activeViewportIndex = usePlanningStore((s) => s.activeViewportIndex);
  const assignStackToViewport = usePlanningStore((s) => s.assignStackToViewport);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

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

  const firstEditableIdx = sequences.findIndex((s) => !s.isScout);

  return (
    <aside className="w-[264px] shrink-0 bg-[#111827] border-r border-[#1f2937] flex flex-col overflow-hidden">
      {/* Spine Scout Switcher when Spine exam is active */}
      {activeAnatomy === 'spine' && (
        <div className="px-2 pt-2 pb-1.5 border-b border-[#1f2937] bg-[#0c121e]">
          <div className="grid grid-cols-3 gap-1">
            {SPINE_SCOUTS.map((sc) => (
              <button
                key={sc.id}
                onClick={() => void selectSpineScout(sc.id)}
                disabled={isLoadingAnatomy}
                title={`${sc.label} Scout`}
                className={`py-1 rounded text-[10px] font-semibold border transition-colors ${
                  spineScout === sc.id
                    ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                    : 'bg-[#111827] text-cyan-200/80 border-[#1f2937] hover:bg-[#1a2436]'
                } disabled:opacity-40`}
              >
                {sc.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Sequence Queue Header */}
      <div className="px-2.5 py-2.5 border-b border-[#1f2937] flex items-center justify-between">
        <div>
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
            Sequences ({sequences.length})
          </div>
          {manifest && (
            <div
              className="text-[9px] font-mono text-slate-500 truncate max-w-[130px]"
              title={manifest.sourceAttribution}
            >
              {manifest.extentMm.map((v) => Math.round(v)).join('×')} mm
            </div>
          )}
        </div>
        <button
          onClick={() => addSequence(false)}
          disabled={!manifest || isLoadingAnatomy}
          className="flex items-center gap-1 px-2 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-[10px] font-semibold transition-colors disabled:opacity-40"
        >
          <Plus className="w-3 h-3" />
          Add Sequence
        </button>
      </div>

      {/* Unified Sequence List (Scouts at top + User Sequences below) */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {sequences.map((seq, idx) => {
          const isScout = !!seq.isScout;
          const isSelected = seq.id === selectedSequenceId;
          const kpis = computeSequenceKPIs(seq.params);
          const isCompleted = seq.status === 'completed' && !!seq.acquiredStackId;
          const isAcquiring = seq.status === 'acquiring';
          const isEditing = editingId === seq.id;

          if (isScout) {
            const scoutAccent =
              seq.id === 'scout-sagittal'
                ? 'border-cyan-500/35 text-cyan-300'
                : seq.id === 'scout-coronal'
                ? 'border-orange-500/35 text-orange-300'
                : 'border-sky-500/35 text-sky-300';

            return (
              <div
                key={seq.id}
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
                title="Drag into any of the 3 boxes to display"
                className={`rounded-lg border px-2 py-1.5 transition-all cursor-grab active:cursor-grabbing bg-[#0c121e] ${scoutAccent} hover:bg-[#131d2e]`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 min-w-0">
                    <GripVertical className="w-3 h-3 text-slate-500 shrink-0" />
                    <span className="text-[11px] font-semibold text-slate-100 truncate">
                      {idx + 1}. {seq.name}
                    </span>
                  </div>
                  <span className="text-[8.5px] font-mono font-bold uppercase px-1.5 py-0.5 rounded bg-slate-800/90 text-cyan-300 border border-cyan-500/30 shrink-0">
                    Scout
                  </span>
                </div>
                <div className="flex items-center justify-between text-[9px] font-mono text-slate-400 mt-1 pl-4">
                  <span>
                    {seq.params.geometry.numSlices} sl · {seq.params.geometry.sliceThickness.toFixed(1)} mm · Low-res
                  </span>
                  <span className="text-emerald-400 flex items-center gap-0.5">
                    <CheckCircle2 className="w-2.5 h-2.5" />
                    OK
                  </span>
                </div>
              </div>
            );
          }

          // Completed user sequence: greyed out, labeled "Completed sequence", immutable & draggable into any box
          if (isCompleted) {
            return (
              <div
                key={seq.id}
                draggable
                onDragStart={(e) => {
                  if (seq.acquiredStackId) startDrag(e, seq.acquiredStackId);
                }}
                onClick={() => selectSequence(seq.id, seq.params)}
                onDoubleClick={() => {
                  if (seq.acquiredStackId) {
                    assignStackToViewport(activeViewportIndex, seq.acquiredStackId);
                  }
                }}
                title="Completed sequence (locked). Drag into any of the 3 boxes above to view."
                className={`group rounded-lg border p-2 transition-all cursor-grab active:cursor-grabbing ${
                  isSelected
                    ? 'bg-[#111722] border-slate-600/80'
                    : 'bg-[#0a0e16] border-[#1c2432] hover:border-slate-600/60'
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 min-w-0 flex-1">
                    <GripVertical className="w-3 h-3 text-slate-600 shrink-0" />
                    <span className="text-[11px] font-semibold text-slate-400 truncate">
                      {idx + 1}. {seq.name}
                    </span>
                  </div>
                  <Lock className="w-2.5 h-2.5 text-slate-500 shrink-0" />
                </div>

                <div className="flex items-center justify-between text-[9.5px] font-mono text-slate-500 mt-1 pl-4">
                  <span>
                    TR {seq.params.trMs} / TE {seq.params.teMs}
                    {seq.params.tiMs > 0 ? ` / TI ${seq.params.tiMs}` : ''}
                  </span>
                  <span>{kpis.scanTimeFormatted}</span>
                </div>

                <div className="flex items-center justify-between mt-1.5 pt-1 border-t border-[#1c2432]">
                  <span className="flex items-center gap-1 text-[9.5px] font-mono text-slate-400">
                    <CheckCircle2 className="w-2.5 h-2.5 text-slate-500" />
                    Completed sequence
                  </span>
                  <div
                    className="flex items-center gap-0.5 opacity-75 group-hover:opacity-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => duplicateSequence(seq.id)}
                      title="Clone as a new editable sequence"
                      className="p-0.5 rounded hover:bg-[#1f2a3d] text-slate-500 hover:text-slate-200"
                    >
                      <Copy className="w-2.5 h-2.5" />
                    </button>
                    <button
                      onClick={() => deleteSequence(seq.id)}
                      title="Delete Sequence"
                      className="p-0.5 rounded hover:bg-rose-500/20 text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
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
                <div className="flex items-center justify-between gap-1.5">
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
                        className="text-[11px] font-semibold text-slate-100 truncate"
                      >
                        {idx + 1}. {seq.name}
                      </span>
                    )}
                  </div>
                  {!isEditing && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingId(seq.id);
                        setEditingText(seq.name);
                      }}
                      title="Rename Sequence"
                      className="p-0.5 rounded text-slate-500 hover:text-amber-300 hover:bg-[#273449] shrink-0"
                    >
                      <Pencil className="w-2.5 h-2.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between text-[9.5px] font-mono text-slate-400 mt-1">
                  <span>
                    TR {seq.params.trMs} / TE {seq.params.teMs}
                    {seq.params.tiMs > 0 ? ` / TI ${seq.params.tiMs}` : ''}
                  </span>
                  <span className="text-slate-300">{kpis.scanTimeFormatted}</span>
                </div>

                <div className="flex items-center justify-between mt-1.5 pt-1 border-t border-[#1f2937]/70">
                  <div className="flex items-center gap-1">
                    {isAcquiring ? (
                      <span className="flex items-center gap-1 text-[9.5px] font-mono text-cyan-300">
                        <Loader2 className="w-2.5 h-2.5 animate-spin" />
                        Acquiring...
                      </span>
                    ) : (
                      <span className="text-[9.5px] font-mono text-amber-400/90">
                        {seq.params.geometry.numSlices}sl · {seq.params.geometry.sliceThickness.toFixed(1)}mm
                      </span>
                    )}
                  </div>

                  <div
                    className="flex items-center gap-0.5 opacity-85 group-hover:opacity-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => void acquireSequence(seq.id)}
                      disabled={isAcquiring}
                      title="Acquire Sequence"
                      className="p-0.5 rounded hover:bg-emerald-500/20 text-emerald-400 disabled:opacity-30"
                    >
                      <Play className="w-3 h-3" />
                    </button>
                    <button
                      onClick={() => reorderSequence(seq.id, 'up')}
                      disabled={!canMoveUp}
                      title="Move Up"
                      className="p-0.5 rounded hover:bg-[#273449] text-slate-400 hover:text-white disabled:opacity-25"
                    >
                      <ArrowUp className="w-2.5 h-2.5" />
                    </button>
                    <button
                      onClick={() => reorderSequence(seq.id, 'down')}
                      disabled={!canMoveDown}
                      title="Move Down"
                      className="p-0.5 rounded hover:bg-[#273449] text-slate-400 hover:text-white disabled:opacity-25"
                    >
                      <ArrowDown className="w-2.5 h-2.5" />
                    </button>
                    <button
                      onClick={() => duplicateSequence(seq.id)}
                      title="Duplicate Sequence"
                      className="p-0.5 rounded hover:bg-[#273449] text-slate-400 hover:text-white"
                    >
                      <Copy className="w-2.5 h-2.5" />
                    </button>
                    <button
                      onClick={() => deleteSequence(seq.id)}
                      title="Delete Sequence"
                      className="p-0.5 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-400"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  </div>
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

      <div className="px-2.5 py-1.5 border-t border-[#1f2937] bg-[#0b1019] text-[9.5px] font-mono text-slate-500 leading-snug">
        Drag any <span className="text-slate-300">Completed sequence</span> or{' '}
        <span className="text-cyan-300">Scout</span> into one of the 3 boxes to view it.
      </div>
    </aside>
  );
}
