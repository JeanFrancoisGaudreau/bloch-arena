import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Info, Move, RotateCcw, SunMedium } from 'lucide-react';
import type { Point2D } from '../engine/geometry';
import {
  getPlaneEdgeLabels,
  intersectTwoPlanesClipped,
  projectSatBandOntoViewport,
  projectSequenceOntoViewport,
  rotateGeometryAroundAxis,
  viewport2DToWorld,
} from '../engine/geometry';
import { normalizeSatBands } from '../types/mri';
import { add, addScaled, normalize, rodriguesRotate, sub } from '../engine/vec3';
import { useExamStore } from '../store/useExamStore';
import { usePlanningStore } from '../store/usePlanningStore';
import {
  computeRenderTransform,
  exportSingleSlicePng,
  renderSliceToCanvas,
} from '../utils/canvasRender';

type DragMode =
  | { kind: 'translate'; startClientX: number; startClientY: number; startCenter: [number, number, number] }
  | { kind: 'rotate'; startAngleRad: number; startGeom: ReturnType<typeof usePlanningStore.getState>['activeParams']['geometry'] }
  | { kind: 'sat-translate'; bandId: 1 | 2; startClientX: number; startClientY: number; startCenter: [number, number, number] }
  | {
      kind: 'sat-rotate';
      bandId: 1 | 2;
      startAngleRad: number;
      startNormal: [number, number, number];
      startCenter: [number, number, number];
      pivotWorld: [number, number, number];
    }
  | { kind: 'pan'; startClientX: number; startClientY: number; startPanX: number; startPanY: number }
  | { kind: 'wl'; startClientX: number; startClientY: number; startW: number; startL: number };

// Crisp custom SVG rotating-arrow cursor for corner rotation handles (replaces large hand icon)
const ROTATE_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 24 24' fill='none' stroke='%23fbbf24' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 12a9 9 0 1 1-3-6.7L21 8'/%3E%3Cpolyline points='21 3 21 8 16 8'/%3E%3C/svg%3E") 11 11, crosshair`;

export function PlanningViewport({ viewportId }: { viewportId: 0 | 1 | 2 }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 400, h: 300 });
  const [isDragOver, setIsDragOver] = useState(false);
  const [isHoveringBoxLine, setIsHoveringBoxLine] = useState(false);
  const [panTool, setPanTool] = useState(false);
  const [showInfo, setShowInfo] = useState(true);
  const dragRef = useRef<DragMode | null>(null);

  const vp = usePlanningStore((s) => s.viewports[viewportId]);
  const allViewports = usePlanningStore((s) => s.viewports);
  const activeViewportIndex = usePlanningStore((s) => s.activeViewportIndex);
  const activeParams = usePlanningStore((s) => s.activeParams);
  const selectedSequenceId = usePlanningStore((s) => s.selectedSequenceId);
  const redOverlaySequenceId = usePlanningStore((s) => s.redOverlaySequenceId);
  const showCrossRef = usePlanningStore((s) => s.showCrossRef);
  const showBoxView = usePlanningStore((s) => s.showBoxView);
  const activeAngleHint = usePlanningStore((s) => s.activeAngleHint);

  const setActiveViewportIndex = usePlanningStore((s) => s.setActiveViewportIndex);
  const setViewportSlice = usePlanningStore((s) => s.setViewportSlice);
  const updateViewport = usePlanningStore((s) => s.updateViewport);
  const assignStackToViewport = usePlanningStore((s) => s.assignStackToViewport);
  const setGeometryDirect = usePlanningStore((s) => s.setGeometryDirect);
  const updateGeometry = usePlanningStore((s) => s.updateGeometry);
  const updateSatBand = usePlanningStore((s) => s.updateSatBand);
  const setActiveAngleHint = usePlanningStore((s) => s.setActiveAngleHint);

  const acquiredStacks = useExamStore((s) => s.acquiredStacks);
  const sequences = useExamStore((s) => s.sequences);
  const activeVolumeId = useExamStore((s) => s.activeVolumeId);
  const examStarted = useExamStore((s) => s.examStarted);

  // Reset viewport info overlay to enabled (true) whenever a new exam/region loads
  useEffect(() => {
    if (examStarted) setShowInfo(true);
  }, [examStarted, activeVolumeId]);

  const stack = acquiredStacks[vp.sourceStackId] ?? null;
  const currentSlice = stack ? stack.slices[Math.min(vp.sliceIndex, stack.slices.length - 1)] : null;
  const isActive = activeViewportIndex === viewportId;
  const selectedSeq = sequences.find((s) => s.id === selectedSequenceId) ?? null;
  const canPlan = !!selectedSeq && !selectedSeq.isScout && selectedSeq.status === 'planned';
  const redSeq = redOverlaySequenceId
    ? sequences.find((s) => s.id === redOverlaySequenceId && !s.isScout && s.status === 'completed') ?? null
    : null;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      if (r.width > 10 && r.height > 10) {
        setSize({ w: r.width, h: r.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const tf = useMemo(() => {
    if (!currentSlice) return { cx: size.w * 0.5, cy: size.h * 0.5, pxPerMm: 1, drawW: 1, drawH: 1 };
    return computeRenderTransform(size.w, size.h, currentSlice, vp.zoom, vp.panX, vp.panY);
  }, [size.w, size.h, currentSlice, vp.zoom, vp.panX, vp.panY]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    if (!currentSlice) {
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#05070c';
        ctx.fillRect(0, 0, c.width, c.height);
      }
      return;
    }
    renderSliceToCanvas(c, currentSlice, size.w, size.h, vp.window, vp.level, vp.zoom, vp.panX, vp.panY);
  }, [currentSlice, size.w, size.h, vp.window, vp.level, vp.zoom, vp.panX, vp.panY]);

  const toScreen = (pt: Point2D) => ({
    x: tf.cx + pt.x * tf.pxPerMm,
    y: tf.cy + pt.y * tf.pxPerMm,
  });

  const edgeLabels = useMemo(
    () => (currentSlice ? getPlaneEdgeLabels(currentSlice.plane) : null),
    [currentSlice]
  );

  const crossRefLines = useMemo(() => {
    if (!showCrossRef || !currentSlice) return [];
    const lines: Array<{ id: number; color: string; a: { x: number; y: number }; b: { x: number; y: number } }> = [];
    allViewports.forEach((other) => {
      if (other.id === viewportId) return;
      const oStack = acquiredStacks[other.sourceStackId];
      const oSlice = oStack?.slices[Math.min(other.sliceIndex, oStack.slices.length - 1)];
      if (!oSlice) return;
      const seg = intersectTwoPlanesClipped(currentSlice.plane, oSlice.plane);
      if (seg) lines.push({ id: other.id, color: other.accentColor, a: toScreen(seg.a), b: toScreen(seg.b) });
    });
    return lines;
  }, [showCrossRef, currentSlice, allViewports, viewportId, acquiredStacks, tf]);

  // Orange editable planning box (ONLY for planned sequences)
  const overlay = useMemo(() => {
    if (!currentSlice || !canPlan) return null;
    return projectSequenceOntoViewport(
      currentSlice.plane,
      activeParams.geometry,
      activeParams.phaseOversampling
    );
  }, [currentSlice, canPlan, activeParams.geometry, activeParams.phaseOversampling]);

  // Red read-only planning box (for double-clicked completed sequences!)
  const redOverlay = useMemo(() => {
    if (!currentSlice || !redSeq) return null;
    return projectSequenceOntoViewport(
      currentSlice.plane,
      redSeq.params.geometry,
      redSeq.params.phaseOversampling
    );
  }, [currentSlice, redSeq]);

  // Editable 3D Spatial Saturation Bands (1 or 2 bands)
  const satOverlays = useMemo(() => {
    if (!currentSlice || !canPlan) return [];
    const bands = normalizeSatBands(activeParams.satBands);
    return bands
      .map((b) => ({ band: b, proj: projectSatBandOntoViewport(currentSlice.plane, b) }))
      .filter((x): x is { band: (typeof bands)[number]; proj: NonNullable<ReturnType<typeof projectSatBandOntoViewport>> } => x.proj !== null);
  }, [currentSlice, canPlan, activeParams.satBands]);

  // Read-only Red Spatial Saturation Bands (when inspecting a completed sequence)
  const redSatOverlays = useMemo(() => {
    if (!currentSlice || !redSeq) return [];
    const bands = normalizeSatBands(redSeq.params.satBands);
    return bands
      .map((b) => ({ band: b, proj: projectSatBandOntoViewport(currentSlice.plane, b) }))
      .filter((x): x is { band: (typeof bands)[number]; proj: NonNullable<ReturnType<typeof projectSatBandOntoViewport>> } => x.proj !== null);
  }, [currentSlice, redSeq]);

  const stackOptions = useMemo(() => {
    const opts: Array<{ id: string; label: string }> = [];
    const seen = new Set<string>();
    sequences.forEach((seq, idx) => {
      if (seq.status === 'completed' && seq.acquiredStackId && acquiredStacks[seq.acquiredStackId]) {
        if (!seen.has(seq.acquiredStackId)) {
          seen.add(seq.acquiredStackId);
          opts.push({ id: seq.acquiredStackId, label: `${idx + 1}. ${seq.name}` });
        }
      }
    });
    return opts;
  }, [sequences, acquiredStacks]);

  // Native non-passive wheel listener
  const vpWheelRef = useRef({ stack, zoom: vp.zoom, sliceIndex: vp.sliceIndex });
  vpWheelRef.current = { stack, zoom: vp.zoom, sliceIndex: vp.sliceIndex };
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();
      const cur = vpWheelRef.current;
      if (!cur.stack) return;
      setActiveViewportIndex(viewportId);
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        updateViewport(viewportId, { zoom: Math.max(0.5, Math.min(5, cur.zoom * factor)) });
        return;
      }
      setViewportSlice(viewportId, cur.sliceIndex + (e.deltaY > 0 ? 1 : -1));
    };
    el.addEventListener('wheel', onWheelNative, { passive: false });
    return () => el.removeEventListener('wheel', onWheelNative);
  }, [viewportId, setActiveViewportIndex, updateViewport, setViewportSlice]);

  const getLocalPos = (e: React.PointerEvent) => {
    const rect = containerRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const beginDrag = (e: React.PointerEvent, mode: DragMode) => {
    e.stopPropagation();
    e.preventDefault();
    setActiveViewportIndex(viewportId);
    dragRef.current = mode;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || !currentSlice) return;
    e.preventDefault();

    if (d.kind === 'pan') {
      updateViewport(viewportId, {
        panX: d.startPanX + (e.clientX - d.startClientX),
        panY: d.startPanY + (e.clientY - d.startClientY),
      });
      return;
    }
    if (d.kind === 'wl') {
      updateViewport(viewportId, {
        window: Math.max(100, Math.min(8000, d.startW + (e.clientX - d.startClientX) * 10)),
        level: Math.max(0, Math.min(4500, d.startL - (e.clientY - d.startClientY) * 6)),
      });
      return;
    }
    if (d.kind === 'translate') {
      const dxMm = (e.clientX - d.startClientX) / tf.pxPerMm;
      const dyMm = (e.clientY - d.startClientY) / tf.pxPerMm;
      const nextCenter = addScaled(
        addScaled(d.startCenter, currentSlice.plane.rowDir, dxMm),
        currentSlice.plane.colDir,
        dyMm
      );
      updateGeometry({ center: nextCenter });
      return;
    }
    if (d.kind === 'rotate' && overlay) {
      const loc = getLocalPos(e);
      const centerPx = toScreen(overlay.center);
      const curAngle = Math.atan2(loc.y - centerPx.y, loc.x - centerPx.x);
      const deltaAngle = curAngle - d.startAngleRad;
      const rot = rotateGeometryAroundAxis(d.startGeom, normalize(currentSlice.plane.normal), deltaAngle);
      setGeometryDirect(rot);
      setActiveAngleHint({ viewportId, angleDeg: Math.round(((deltaAngle * 180) / Math.PI) * 10) / 10 });
      return;
    }
    if (d.kind === 'sat-translate') {
      const dxMm = (e.clientX - d.startClientX) / tf.pxPerMm;
      const dyMm = (e.clientY - d.startClientY) / tf.pxPerMm;
      const nextCenter = addScaled(
        addScaled(d.startCenter, currentSlice.plane.rowDir, dxMm),
        currentSlice.plane.colDir,
        dyMm
      );
      updateSatBand(d.bandId, { center: nextCenter });
      return;
    }
    if (d.kind === 'sat-rotate') {
      const loc = getLocalPos(e);
      const pivotPx = toScreen({
        x: (d.pivotWorld[0] - currentSlice.plane.origin[0]) * currentSlice.plane.rowDir[0] +
           (d.pivotWorld[1] - currentSlice.plane.origin[1]) * currentSlice.plane.rowDir[1] +
           (d.pivotWorld[2] - currentSlice.plane.origin[2]) * currentSlice.plane.rowDir[2],
        y: (d.pivotWorld[0] - currentSlice.plane.origin[0]) * currentSlice.plane.colDir[0] +
           (d.pivotWorld[1] - currentSlice.plane.origin[1]) * currentSlice.plane.colDir[1] +
           (d.pivotWorld[2] - currentSlice.plane.origin[2]) * currentSlice.plane.colDir[2],
      });
      const curAngle = Math.atan2(loc.y - pivotPx.y, loc.x - pivotPx.x);
      const deltaAngle = curAngle - d.startAngleRad;
      const axis = normalize(currentSlice.plane.normal);
      const nextNormal = normalize(rodriguesRotate(d.startNormal, axis, deltaAngle));
      const nextCenter = add(d.pivotWorld, rodriguesRotate(sub(d.startCenter, d.pivotWorld), axis, deltaAngle));
      updateSatBand(d.bandId, { normal: nextNormal, center: nextCenter });
      setActiveAngleHint({ viewportId, angleDeg: Math.round(((deltaAngle * 180) / Math.PI) * 10) / 10 });
      return;
    }
  };

  const endDrag = () => {
    dragRef.current = null;
    setActiveAngleHint(null);
  };

  const buildCenterLine = (ov: NonNullable<typeof overlay>) => {
    if (!showBoxView || ov.mode !== 'through-plane') return null;
    const a = toScreen({
      x: ov.center.x - ov.boxAxisU.x * ov.boxHalfU,
      y: ov.center.y - ov.boxAxisU.y * ov.boxHalfU,
    });
    const b = toScreen({
      x: ov.center.x + ov.boxAxisU.x * ov.boxHalfU,
      y: ov.center.y + ov.boxAxisU.y * ov.boxHalfU,
    });
    return { a, b };
  };

  const buildBottomPeIndicator = (ov: NonNullable<typeof overlay>, pts: Array<{ x: number; y: number }>, cPx: { x: number; y: number }) => {
    if (pts.length !== 4) return null;
    // Contextual PE arrows: only show where phase encoding actively applies in this viewport plane.
    // - Always relevant on en-face planes (PE lies in-plane).
    // - On through-plane viewports, only show when PE lies substantially in-plane AND runs along
    //   the displayed slice edge (boxAxisU) rather than perpendicular into the screen or along slice normal.
    if (ov.peProjectionStrength < 0.55) return null;
    if (ov.mode === 'through-plane') {
      const peAlongBoxU = Math.abs(ov.peDir2D.x * ov.boxAxisU.x + ov.peDir2D.y * ov.boxAxisU.y);
      if (peAlongBoxU < 0.55) return null;
    }
    let bestMid = { x: 0, y: -Infinity };
    for (let i = 0; i < 4; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % 4];
      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      if (mid.y > bestMid.y) bestMid = mid;
    }
    let outX = bestMid.x - cPx.x;
    let outY = bestMid.y - cPx.y;
    const outLen = Math.hypot(outX, outY) || 1;
    outX /= outLen;
    outY /= outLen;
    const anchorX = bestMid.x + outX * 11;
    const anchorY = bestMid.y + outY * 11;
    const half = 15;
    const dx = ov.peDir2D.x;
    const dy = ov.peDir2D.y;
    return {
      x1: anchorX - dx * half,
      y1: anchorY - dy * half,
      x2: anchorX + dx * half,
      y2: anchorY + dy * half,
      labelX: anchorX + (Math.abs(dy) > 0.7 ? 16 : outX * 11),
      labelY: anchorY + (Math.abs(dy) > 0.7 ? 3 : outY * 11 + 3),
    };
  };

  const boxPts = overlay ? overlay.boxCorners.map(toScreen) : [];
  const boxPolyStr = boxPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const centerPx = overlay ? toScreen(overlay.center) : { x: 0, y: 0 };

  const boxViewCenterLine = useMemo(
    () => (overlay ? buildCenterLine(overlay) : null),
    [showBoxView, overlay, tf]
  );

  const peBottomIndicator = useMemo(
    () => (overlay ? buildBottomPeIndicator(overlay, boxPts, centerPx) : null),
    [overlay, boxPts, centerPx.x, centerPx.y]
  );

  // Red read-only overlay computations (for double-clicked completed sequences)
  const redBoxPts = redOverlay ? redOverlay.boxCorners.map(toScreen) : [];
  const redBoxPolyStr = redBoxPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const redCenterPx = redOverlay ? toScreen(redOverlay.center) : { x: 0, y: 0 };
  const redCenterLine = useMemo(
    () => (redOverlay ? buildCenterLine(redOverlay) : null),
    [showBoxView, redOverlay, tf]
  );
  const redPeIndicator = useMemo(
    () => (redOverlay ? buildBottomPeIndicator(redOverlay, redBoxPts, redCenterPx) : null),
    [redOverlay, redBoxPts, redCenterPx.x, redCenterPx.y]
  );

  const arrowId = `pe-arrow-${viewportId}`;
  const redArrowId = `pe-arrow-red-${viewportId}`;
  const planeNames = ['Sagittal', 'Coronal', 'Axial'];

  return (
    <div
      onMouseDown={() => setActiveViewportIndex(viewportId)}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        if (!isDragOver) setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        const sid = e.dataTransfer.getData('application/x-mri-stack-id') || e.dataTransfer.getData('text/plain');
        if (sid && acquiredStacks[sid]) assignStackToViewport(viewportId, sid);
      }}
      className={`relative flex flex-col bg-[#05070c] border rounded-md overflow-hidden min-h-0 min-w-0 transition-colors ${
        isDragOver ? 'border-amber-400 ring-2 ring-amber-400/60' : isActive ? 'border-[#3b4f6e]' : 'border-[#1f2937]'
      }`}
    >
      {/* Top mini-bar (VP1/VP2/VP3 and always-on slice counter removed; Info icon toggle added!) */}
      <div className="h-7 shrink-0 bg-[#0d131f] border-b border-[#1f2937] px-2 flex items-center justify-between gap-1.5 z-10">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: vp.accentColor }} />
          <select
            value={stackOptions.some((o) => o.id === vp.sourceStackId) ? vp.sourceStackId : ''}
            onChange={(e) => e.target.value && assignStackToViewport(viewportId, e.target.value)}
            onClick={(e) => e.stopPropagation()}
            className="bg-[#090d14] border border-[#1f2937] rounded px-1.5 py-0.5 text-[10px] font-mono text-slate-200 max-w-[175px] truncate outline-none focus:border-amber-500/60"
          >
            {stackOptions.length === 0 && <option value="">Empty</option>}
            {stackOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setShowInfo((v) => !v)}
            title="Show/Hide Slice, FOV, Matrix & TR-TE Info"
            className={`p-0.5 rounded transition-colors ${showInfo ? 'bg-cyan-500/25 text-cyan-300' : 'text-slate-400 hover:text-white'}`}
          >
            <Info className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setPanTool((v) => !v)}
            title="Pan Mode"
            className={`p-0.5 rounded ${panTool ? 'bg-cyan-500/25 text-cyan-300' : 'text-slate-400 hover:text-white'}`}
          >
            <Move className="w-3 h-3" />
          </button>
          <button
            onClick={() => stack && updateViewport(viewportId, { window: stack.autoWindow, level: stack.autoLevel })}
            title="Auto Window/Level"
            className="p-0.5 rounded text-slate-400 hover:text-white"
          >
            <SunMedium className="w-3 h-3" />
          </button>
          <button
            onClick={() => updateViewport(viewportId, { zoom: 1, panX: 0, panY: 0 })}
            title="Reset Zoom & Pan"
            className="p-0.5 rounded text-slate-400 hover:text-white"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
          <button
            onClick={() => stack && exportSingleSlicePng(stack, vp.sliceIndex, vp.window, vp.level)}
            disabled={!stack}
            title="Export Current Slice PNG"
            className="p-0.5 rounded text-slate-400 hover:text-emerald-300 disabled:opacity-30"
          >
            <Download className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Canvas + Interactive Planning Overlay */}
      <div
        ref={containerRef}
        onContextMenu={(e) => e.preventDefault()}
        onDoubleClick={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            e.stopPropagation();
            updateViewport(viewportId, { zoom: 1, panX: 0, panY: 0 });
          }
        }}
        onPointerDown={(e) => {
          if (!currentSlice) return;
          if (e.button === 1 || e.button === 2 || panTool) {
            beginDrag(e, { kind: 'pan', startClientX: e.clientX, startClientY: e.clientY, startPanX: vp.panX, startPanY: vp.panY });
          } else {
            beginDrag(e, { kind: 'wl', startClientX: e.clientX, startClientY: e.clientY, startW: vp.window, startL: vp.level });
          }
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className={`relative flex-1 min-h-0 overflow-hidden ${panTool ? 'cursor-grab active:cursor-grabbing' : 'cursor-crosshair'}`}
      >
        <canvas ref={canvasRef} className="w-full h-full block" />

        {!currentSlice && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#06090f]/95">
            <span className="text-[10px] font-mono uppercase tracking-widest text-slate-500">
              {planeNames[viewportId]} Box
            </span>
          </div>
        )}

        {edgeLabels && (
          <>
            <span className="pointer-events-none absolute top-1.5 left-1/2 -translate-x-1/2 text-[10px] font-mono font-bold text-slate-300/85 bg-black/45 px-1 rounded">{edgeLabels.top}</span>
            <span className="pointer-events-none absolute bottom-1.5 left-1/2 -translate-x-1/2 text-[10px] font-mono font-bold text-slate-300/85 bg-black/45 px-1 rounded">{edgeLabels.bottom}</span>
            <span className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-[10px] font-mono font-bold text-slate-300/85 bg-black/45 px-1 rounded">{edgeLabels.left}</span>
            <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] font-mono font-bold text-slate-300/85 bg-black/45 px-1 rounded">{edgeLabels.right}</span>
          </>
        )}

        {/* Sequence & Slice Info Overlay — strictly hidden unless Info icon is active! */}
        {showInfo && stack && currentSlice && (
          <div
            data-testid={`viewport-info-${viewportId}`}
            className="pointer-events-none absolute top-1.5 left-1.5 bg-black/80 border border-cyan-500/40 rounded px-2 py-1 text-[10px] font-mono text-slate-100 leading-snug space-y-0.5 z-10"
          >
            <div>
              <span className="text-cyan-300">Slice:</span> {vp.sliceIndex + 1} / {stack.slices.length}
            </div>
            <div>
              <span className="text-cyan-300">FOV:</span> {Math.round(currentSlice.widthMm)} × {Math.round(currentSlice.heightMm)} mm
            </div>
            <div>
              <span className="text-cyan-300">Matrix:</span> {currentSlice.width} × {currentSlice.height}
            </div>
            <div>
              <span className="text-cyan-300">TR - TE:</span> {stack.paramsSnapshot.trMs} - {stack.paramsSnapshot.teMs} ms
            </div>
          </div>
        )}

        <svg className="absolute inset-0 w-full h-full overflow-hidden">
          <defs>
            <marker id={arrowId} markerWidth="6" markerHeight="6" refX="4.5" refY="3" orient="auto-start-reverse">
              <polygon points="0 0, 6 3, 0 6" fill="#38bdf8" />
            </marker>
            <marker id={redArrowId} markerWidth="6" markerHeight="6" refX="4.5" refY="3" orient="auto-start-reverse">
              <polygon points="0 0, 6 3, 0 6" fill="#f87171" />
            </marker>
            <pattern id={`sat-hatch-1-${viewportId}`} width="10" height="10" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
              <rect width="10" height="10" fill="rgba(168, 85, 247, 0.14)" />
              <line x1="0" y1="0" x2="0" y2="10" stroke="#c084fc" strokeWidth="2.4" strokeOpacity="0.62" />
            </pattern>
            <pattern id={`sat-hatch-2-${viewportId}`} width="10" height="10" patternTransform="rotate(-45 0 0)" patternUnits="userSpaceOnUse">
              <rect width="10" height="10" fill="rgba(232, 121, 249, 0.14)" />
              <line x1="0" y1="0" x2="0" y2="10" stroke="#e879f9" strokeWidth="2.4" strokeOpacity="0.62" />
            </pattern>
            <pattern id={`sat-hatch-red-${viewportId}`} width="10" height="10" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
              <rect width="10" height="10" fill="rgba(239, 68, 68, 0.14)" />
              <line x1="0" y1="0" x2="0" y2="10" stroke="#f87171" strokeWidth="2.2" strokeOpacity="0.58" />
            </pattern>
          </defs>

          {crossRefLines.map((ln) => (
            <g key={ln.id} className="pointer-events-none">
              <line
                x1={ln.a.x}
                y1={ln.a.y}
                x2={ln.b.x}
                y2={ln.b.y}
                stroke="#05070c"
                strokeWidth={3.2}
                strokeDasharray="6 4"
                opacity={0.65}
              />
              <line
                x1={ln.a.x}
                y1={ln.a.y}
                x2={ln.b.x}
                y2={ln.b.y}
                stroke={ln.color}
                strokeWidth={1.85}
                strokeDasharray="6 4"
                opacity={0.95}
              />
            </g>
          ))}

          {/* Read-Only Red Spatial Saturation Bands for Double-Clicked Completed Sequence */}
          {redSatOverlays.map(({ band, proj }) => {
            const polyStr = proj.corners.map(toScreen).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
            const bA1 = toScreen(proj.borderA.a);
            const bA2 = toScreen(proj.borderA.b);
            const bB1 = toScreen(proj.borderB.a);
            const bB2 = toScreen(proj.borderB.b);
            const hPx = toScreen(proj.handle);
            return (
              <g key={`red-sat-${band.id}`} className="pointer-events-none" opacity={0.9}>
                <polygon points={polyStr} fill={`url(#sat-hatch-red-${viewportId})`} />
                <line x1={bA1.x} y1={bA1.y} x2={bA2.x} y2={bA2.y} stroke="#f87171" strokeWidth={1.5} strokeDasharray="5 3" />
                <line x1={bB1.x} y1={bB1.y} x2={bB2.x} y2={bB2.y} stroke="#f87171" strokeWidth={1.5} strokeDasharray="5 3" />
                <rect x={hPx.x - 18} y={hPx.y - 8} width={36} height={16} rx={4} fill="#18080a" stroke="#f87171" strokeWidth={1.1} />
                <text x={hPx.x} y={hPx.y + 3.2} fill="#fca5a5" fontSize="8.5" fontFamily="monospace" fontWeight="bold" textAnchor="middle">
                  SAT {band.id}
                </text>
              </g>
            );
          })}

          {/* Interactive 3D Spatial Saturation Bands (1 or 2 Bands) */}
          {satOverlays.map(({ band, proj }) => {
            const strokeColor = band.id === 1 ? '#c084fc' : '#e879f9';
            const fillUrl = `url(#sat-hatch-${band.id}-${viewportId})`;
            const polyStr = proj.corners.map(toScreen).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
            const bA1 = toScreen(proj.borderA.a);
            const bA2 = toScreen(proj.borderA.b);
            const bB1 = toScreen(proj.borderB.a);
            const bB2 = toScreen(proj.borderB.b);
            const hPx = toScreen(proj.handle);
            const r0Px = toScreen(proj.rotHandles[0]);
            const r1Px = toScreen(proj.rotHandles[1]);

            return (
              <g key={`sat-${band.id}`} data-testid={`sat-band-overlay-${band.id}-${viewportId}`}>
                <polygon
                  points={polyStr}
                  fill={fillUrl}
                  className={proj.mode === 'stripe' ? 'cursor-move' : 'pointer-events-none'}
                  onPointerDown={
                    proj.mode === 'stripe'
                      ? (e) =>
                          beginDrag(e, {
                            kind: 'sat-translate',
                            bandId: band.id,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            startCenter: [...band.center] as [number, number, number],
                          })
                      : undefined
                  }
                />
                <line
                  x1={bA1.x}
                  y1={bA1.y}
                  x2={bA2.x}
                  y2={bA2.y}
                  stroke={strokeColor}
                  strokeWidth={1.7}
                  strokeDasharray="6 3"
                  className="pointer-events-none"
                />
                <line
                  x1={bB1.x}
                  y1={bB1.y}
                  x2={bB2.x}
                  y2={bB2.y}
                  stroke={strokeColor}
                  strokeWidth={1.7}
                  strokeDasharray="6 3"
                  className="pointer-events-none"
                />

                {proj.mode === 'stripe' && (
                  <>
                    {/* Center Translate Handle + SAT Badge */}
                    <g
                      className="cursor-move"
                      onPointerDown={(e) =>
                        beginDrag(e, {
                          kind: 'sat-translate',
                          bandId: band.id,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          startCenter: [...band.center] as [number, number, number],
                        })
                      }
                    >
                      <rect
                        x={hPx.x - 19}
                        y={hPx.y - 8.5}
                        width={38}
                        height={17}
                        rx={4}
                        fill="#130b20"
                        stroke={strokeColor}
                        strokeWidth={1.3}
                      />
                      <text
                        x={hPx.x}
                        y={hPx.y + 3.2}
                        fill={strokeColor}
                        fontSize="8.5"
                        fontFamily="monospace"
                        fontWeight="bold"
                        textAnchor="middle"
                      >
                        SAT {band.id}
                      </text>
                    </g>

                    {/* Rotation Handles along the Sat Band Centerline */}
                    {[r0Px, r1Px].map((rp, rIdx) => (
                      <g
                        key={`sat-rot-${band.id}-${rIdx}`}
                        style={{ cursor: ROTATE_CURSOR }}
                        onPointerDown={(e) => {
                          if (!currentSlice) return;
                          const loc = getLocalPos(e);
                          const pivotWorld = viewport2DToWorld(currentSlice.plane, proj.handle);
                          beginDrag(e, {
                            kind: 'sat-rotate',
                            bandId: band.id,
                            startAngleRad: Math.atan2(loc.y - hPx.y, loc.x - hPx.x),
                            startNormal: [...band.normal] as [number, number, number],
                            startCenter: [...band.center] as [number, number, number],
                            pivotWorld,
                          });
                        }}
                      >
                        <circle cx={rp.x} cy={rp.y} r={10} fill="transparent" />
                        <circle cx={rp.x} cy={rp.y} r={5.8} fill="#130b20" stroke={strokeColor} strokeWidth={1.3} />
                        <path
                          d={`M ${(rp.x + 2.7).toFixed(1)} ${(rp.y - 1.0).toFixed(1)} A 3.0 3.0 0 1 0 ${(rp.x + 1.5).toFixed(1)} ${(rp.y + 2.5).toFixed(1)}`}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={1.1}
                          strokeLinecap="round"
                        />
                      </g>
                    ))}
                  </>
                )}
              </g>
            );
          })}

          {/* Red Read-Only Planning Box for Double-Clicked Completed Sequence */}
          {redOverlay && (
            <g opacity={redOverlay.intersectsPlane ? 0.95 : 0.45} className="pointer-events-none">
              {showBoxView ? (
                redCenterLine && (
                  <g>
                    <line
                      x1={redCenterLine.a.x}
                      y1={redCenterLine.a.y}
                      x2={redCenterLine.b.x}
                      y2={redCenterLine.b.y}
                      stroke="#05070c"
                      strokeWidth={3.8}
                      strokeOpacity={0.7}
                    />
                    <line
                      x1={redCenterLine.a.x}
                      y1={redCenterLine.a.y}
                      x2={redCenterLine.b.x}
                      y2={redCenterLine.b.y}
                      stroke="#f87171"
                      strokeWidth={2.1}
                    />
                  </g>
                )
              ) : (
                redOverlay.sliceLines.map((sl) => {
                  const a = toScreen(sl.seg.a);
                  const b = toScreen(sl.seg.b);
                  const isEdge = sl.index === 0 || sl.index === redOverlay.sliceLines.length - 1;
                  const isCenter = sl.index === Math.floor(redOverlay.sliceLines.length / 2);
                  return (
                    <line
                      key={`red-sl-${sl.index}`}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      stroke="#ef4444"
                      strokeWidth={isEdge ? 1.3 : isCenter ? 1.2 : 0.8}
                      strokeOpacity={sl.isActualIntersection ? (isCenter ? 0.95 : 0.65) : 0.35}
                      strokeDasharray={sl.isActualIntersection ? undefined : '3 4'}
                    />
                  );
                })
              )}
              <polygon
                points={redBoxPolyStr}
                fill="none"
                stroke="#ef4444"
                strokeWidth={redOverlay.intersectsPlane ? 1.9 : 1.2}
                strokeDasharray={redOverlay.intersectsPlane ? undefined : '5 4'}
              />
              {redPeIndicator && (
                <g>
                  <line
                    x1={redPeIndicator.x1}
                    y1={redPeIndicator.y1}
                    x2={redPeIndicator.x2}
                    y2={redPeIndicator.y2}
                    stroke="#f87171"
                    strokeWidth={1.6}
                    markerStart={`url(#${redArrowId})`}
                    markerEnd={`url(#${redArrowId})`}
                  />
                  <text
                    x={redPeIndicator.labelX}
                    y={redPeIndicator.labelY}
                    fill="#f87171"
                    fontSize="8.5"
                    fontFamily="monospace"
                    fontWeight="bold"
                    textAnchor="middle"
                  >
                    PE
                  </text>
                </g>
              )}
            </g>
          )}

          {/* Orange Editable Planning Box */}
          {overlay && (
            <g opacity={overlay.intersectsPlane ? 1 : 0.45}>
              {overlay.oversamplingPolys.map((poly, idx) => (
                <polygon
                  key={`os-${idx}`}
                  points={poly.map(toScreen).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                  fill="rgba(56, 189, 248, 0.08)"
                  stroke="#38bdf8"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                  className="pointer-events-none"
                />
              ))}

              {showBoxView ? (
                boxViewCenterLine && (
                  <g className="pointer-events-none">
                    <line
                      x1={boxViewCenterLine.a.x}
                      y1={boxViewCenterLine.a.y}
                      x2={boxViewCenterLine.b.x}
                      y2={boxViewCenterLine.b.y}
                      stroke="#05070c"
                      strokeWidth={4.2}
                      strokeOpacity={0.78}
                    />
                    <line
                      data-testid={`box-view-center-line-${viewportId}`}
                      x1={boxViewCenterLine.a.x}
                      y1={boxViewCenterLine.a.y}
                      x2={boxViewCenterLine.b.x}
                      y2={boxViewCenterLine.b.y}
                      stroke="#fde047"
                      strokeWidth={isHoveringBoxLine ? 2.7 : 2.3}
                    />
                  </g>
                )
              ) : (
                overlay.sliceLines.map((sl) => {
                  const a = toScreen(sl.seg.a);
                  const b = toScreen(sl.seg.b);
                  const isEdge = sl.index === 0 || sl.index === overlay.sliceLines.length - 1;
                  const isCenter = sl.index === Math.floor(overlay.sliceLines.length / 2);
                  return (
                    <line
                      key={sl.index}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      stroke={sl.index === 0 ? '#fbbf24' : '#f59e0b'}
                      strokeWidth={isEdge ? 1.25 : isCenter ? 1.15 : 0.75}
                      strokeOpacity={sl.isActualIntersection ? (isCenter ? 0.95 : 0.65) : 0.35}
                      strokeDasharray={sl.isActualIntersection ? undefined : '3 4'}
                      className="pointer-events-none"
                    />
                  );
                })
              )}

              {/* Outer orange planning box */}
              <polygon
                points={boxPolyStr}
                fill="none"
                stroke={isHoveringBoxLine ? '#fcd34d' : '#f59e0b'}
                strokeWidth={isHoveringBoxLine ? 2.2 : overlay.intersectsPlane ? 1.6 : 1.1}
                strokeDasharray={overlay.intersectsPlane ? undefined : '5 4'}
                className="pointer-events-none"
              />

              {/* Wide transparent hit-target on all 4 box edges so hovering/dragging any line moves the box */}
              <polygon
                points={boxPolyStr}
                fill="none"
                stroke="transparent"
                strokeWidth={14}
                pointerEvents="stroke"
                className="cursor-move"
                onPointerEnter={() => setIsHoveringBoxLine(true)}
                onPointerLeave={() => setIsHoveringBoxLine(false)}
                onPointerDown={(e) =>
                  beginDrag(e, {
                    kind: 'translate',
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    startCenter: [...activeParams.geometry.center] as [number, number, number],
                  })
                }
              />

              {/* Center-line hit-target in Box View so dragging the center line also moves the box */}
              {showBoxView && boxViewCenterLine && (
                <line
                  x1={boxViewCenterLine.a.x}
                  y1={boxViewCenterLine.a.y}
                  x2={boxViewCenterLine.b.x}
                  y2={boxViewCenterLine.b.y}
                  stroke="transparent"
                  strokeWidth={12}
                  pointerEvents="stroke"
                  className="cursor-move"
                  onPointerEnter={() => setIsHoveringBoxLine(true)}
                  onPointerLeave={() => setIsHoveringBoxLine(false)}
                  onPointerDown={(e) =>
                    beginDrag(e, {
                      kind: 'translate',
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      startCenter: [...activeParams.geometry.center] as [number, number, number],
                    })
                  }
                />
              )}

              {/* Compact Blue Phase-Encoding (PE) Bidirectional Arrows at BOTTOM */}
              {peBottomIndicator && (
                <g className="pointer-events-none">
                  <line
                    x1={peBottomIndicator.x1}
                    y1={peBottomIndicator.y1}
                    x2={peBottomIndicator.x2}
                    y2={peBottomIndicator.y2}
                    stroke="#38bdf8"
                    strokeWidth={1.8}
                    markerStart={`url(#${arrowId})`}
                    markerEnd={`url(#${arrowId})`}
                  />
                  <text
                    x={peBottomIndicator.labelX}
                    y={peBottomIndicator.labelY}
                    fill="#38bdf8"
                    fontSize="8.5"
                    fontFamily="monospace"
                    fontWeight="bold"
                    textAnchor="middle"
                  >
                    PE
                  </text>
                </g>
              )}

              {/* Center Translate Handle */}
              <g
                onPointerDown={(e) =>
                  beginDrag(e, {
                    kind: 'translate',
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    startCenter: [...activeParams.geometry.center] as [number, number, number],
                  })
                }
                className="cursor-move"
              >
                <circle cx={centerPx.x} cy={centerPx.y} r={12} fill="transparent" />
                <circle cx={centerPx.x} cy={centerPx.y} r={5.5} fill="rgba(245, 158, 11, 0.25)" stroke="#fbbf24" strokeWidth={1.6} />
                <line x1={centerPx.x - 4} y1={centerPx.y} x2={centerPx.x + 4} y2={centerPx.y} stroke="#fbbf24" strokeWidth={1.2} />
                <line x1={centerPx.x} y1={centerPx.y - 4} x2={centerPx.x} y2={centerPx.y + 4} stroke="#fbbf24" strokeWidth={1.2} />
              </g>

              {/* Corner Rotation Handles with Rotating Icon + Rotating Cursor */}
              {boxPts.map((pt, idx) => (
                <g
                  key={`rot-${idx}`}
                  style={{ cursor: ROTATE_CURSOR }}
                  onPointerDown={(e) => {
                    const loc = getLocalPos(e);
                    beginDrag(e, {
                      kind: 'rotate',
                      startAngleRad: Math.atan2(loc.y - centerPx.y, loc.x - centerPx.x),
                      startGeom: {
                        ...activeParams.geometry,
                        center: [...activeParams.geometry.center] as [number, number, number],
                        e1: [...activeParams.geometry.e1] as [number, number, number],
                        e2: [...activeParams.geometry.e2] as [number, number, number],
                        normal: [...activeParams.geometry.normal] as [number, number, number],
                      },
                    });
                  }}
                >
                  <circle cx={pt.x} cy={pt.y} r={11} fill="transparent" />
                  <circle cx={pt.x} cy={pt.y} r={6.5} fill="#0b0f17" stroke="#fbbf24" strokeWidth={1.3} />
                  <path
                    d={`M ${(pt.x + 3.1).toFixed(1)} ${(pt.y - 1.2).toFixed(1)} A 3.4 3.4 0 1 0 ${(pt.x + 1.8).toFixed(1)} ${(pt.y + 2.9).toFixed(1)}`}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth={1.2}
                    strokeLinecap="round"
                  />
                  <polyline
                    points={`${(pt.x + 1.5).toFixed(1)},${(pt.y - 3.3).toFixed(1)} ${(pt.x + 3.2).toFixed(1)},${(pt.y - 1.1).toFixed(1)} ${(pt.x + 0.9).toFixed(1)},${(pt.y - 0.7).toFixed(1)}`}
                    fill="none"
                    stroke="#fbbf24"
                    strokeWidth={1.1}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              ))}
            </g>
          )}
        </svg>

        {activeAngleHint && activeAngleHint.viewportId === viewportId && (
          <div className="pointer-events-none absolute top-2 right-2 px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[10px] font-mono font-bold shadow">
            {activeAngleHint.angleDeg > 0 ? `+${activeAngleHint.angleDeg}` : activeAngleHint.angleDeg}°
          </div>
        )}
        {isDragOver && (
          <div className="pointer-events-none absolute inset-0 bg-amber-500/10 flex items-center justify-center">
            <span className="px-3 py-1 rounded bg-amber-500 text-slate-950 text-xs font-bold shadow-lg">
              Drop to Display Sequence
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
