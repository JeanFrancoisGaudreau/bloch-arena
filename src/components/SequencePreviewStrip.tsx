import { useEffect, useRef } from 'react';
import type { AcquiredStack } from '../types/mri';
import type { AuthUser } from '../services/authService';
import { useAuthStore } from '../store/useAuthStore';
import { useExamStore } from '../store/useExamStore';
import { usePlanningStore } from '../store/usePlanningStore';
import { renderSliceToCanvas } from '../utils/canvasRender';

const MIN_BLACK_BOX_SLOTS = 10;

const formatUserSignatureName = (user: AuthUser): string => {
  const first = user.firstName?.trim() ?? '';
  const last = user.lastName?.trim() ?? '';
  if (first || last) return `${first} ${last}`.trim();
  const raw = user.username.trim();
  if (!raw) return '';
  return raw
    .split(/[._\-\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};

function PreviewCard({
  stackId,
  stack,
  name,
  onDoubleClick,
}: {
  stackId: string;
  stack: AcquiredStack;
  name: string;
  onDoubleClick: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const midSlice = stack.slices[Math.floor(stack.slices.length / 2)];

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !midSlice) return;
    renderSliceToCanvas(c, midSlice, 84, 46, stack.autoWindow, stack.autoLevel, 1, 0, 0);
  }, [midSlice, stack.autoWindow, stack.autoLevel]);

  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-mri-stack-id', stackId);
        e.dataTransfer.setData('text/plain', stackId);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onDoubleClick={onDoubleClick}
      title={`${name} (${stack.slices.length} slices) — drag into any box above or double-click to view`}
      className="w-[88px] min-w-[88px] h-[64px] shrink-0 bg-[#020408] border border-[#2b394e] hover:border-amber-400/80 rounded-md overflow-hidden flex flex-col cursor-grab active:cursor-grabbing transition-colors"
    >
      <div className="flex-1 min-h-0 flex items-center justify-center bg-black overflow-hidden">
        <canvas ref={canvasRef} className="w-[84px] h-[46px] block" />
      </div>
      <div className="h-[16px] shrink-0 bg-[#0b1019] border-t border-[#1f2937] px-1.5 flex items-center justify-between gap-1">
        <span className="text-[8.5px] font-mono text-slate-200 truncate">{name}</span>
        <span className="text-[8px] font-mono text-slate-500 shrink-0">{stack.slices.length}</span>
      </div>
    </div>
  );
}

export function SequencePreviewStrip() {
  const authUser = useAuthStore((s) => s.user);
  const sequences = useExamStore((s) => s.sequences);
  const acquiredStacks = useExamStore((s) => s.acquiredStacks);
  const activeViewportIndex = usePlanningStore((s) => s.activeViewportIndex);
  const assignStackToViewport = usePlanningStore((s) => s.assignStackToViewport);

  // Strictly exclude localizers/scouts — only show simulated user sequences!
  const completedUserSeqs = sequences.filter(
    (s) =>
      !s.isScout &&
      s.status === 'completed' &&
      !!s.acquiredStackId &&
      !!acquiredStacks[s.acquiredStackId]
  );

  const emptySlotCount = Math.max(0, MIN_BLACK_BOX_SLOTS - completedUserSeqs.length);
  const signatureName = authUser ? formatUserSignatureName(authUser) : '';

  return (
    <div
      data-testid="sequence-preview-strip"
      className="h-[74px] shrink-0 bg-[#080c14] border border-[#1f2937] rounded-md px-2 py-1 flex items-center gap-3 overflow-hidden"
    >
      <div className="shrink-0 max-w-[78%] flex items-center gap-1.5 overflow-x-auto">
        {completedUserSeqs.map((seq) => {
          const stackId = seq.acquiredStackId!;
          const stack = acquiredStacks[stackId];
          return (
            <PreviewCard
              key={stackId}
              stackId={stackId}
              stack={stack}
              name={seq.name}
              onDoubleClick={() => assignStackToViewport(activeViewportIndex, stackId)}
            />
          );
        })}

        {Array.from({ length: emptySlotCount }).map((_, idx) => (
          <div
            key={`empty-slot-${idx}`}
            className="w-[88px] min-w-[88px] h-[64px] shrink-0 bg-[#010204] border border-[#141b27] rounded-md"
          />
        ))}
      </div>

      {signatureName && (
        <div className="flex-1 min-w-[140px] h-full pl-3 pr-2 border-l border-[#1f2937] flex items-center justify-center">
          <span
            data-testid="user-signature-name"
            title={`Signed in as ${signatureName}`}
            className="text-[19px] leading-snug font-medium italic text-cyan-200/95 tracking-wide text-center px-1 whitespace-normal break-words line-clamp-2 select-none"
            style={{ fontFamily: "'Segoe UI', 'Inter', system-ui, sans-serif" }}
          >
            {signatureName}
          </span>
        </div>
      )}
    </div>
  );
}
