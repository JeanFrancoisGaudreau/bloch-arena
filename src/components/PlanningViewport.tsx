import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Move, RotateCcw, SunMedium } from 'lucide-react';
import type { Point2D } from '../engine/geometry';
import {
  getPlaneEdgeLabels,
  intersectTwoPlanesClipped,
  projectSequenceOntoViewport,
  rotateGeometryAroundAxis,
} from '../engine/geometry';
import { addScaled, normalize } from '../engine/vec3';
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
  | { kind: 'fovU'; sign: 1 | -1; startClientX: number; startClientY: number; startFovRead: number; startFovPhase: number; editsRead: boolean }
  | { kind: 'fovV'; sign: 1 | -1; startClientX: number; startClientY: number; startFovPhase: number }
  | { kind: 'pan'; startClientX: number; startClientY: number; startPanX: number; startPanY: number }
  | { kind: 'wl'; startClientX: number; startClientY: number; startW: number; startL: number };

export function PlanningViewport({ viewportId }: { viewportId: 0 | 1 | 2 }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 400, h: 300 });
  const [isDragOver, setIsDragOver] = useState(false);
  const [panTool, setPanTool] = useState(false);
  const dragRef = useRef<DragMode | null>(null);

  const vp = usePlanningStore((s) => s.viewports[viewportId]);
  const allViewports = usePlanningStore((s) => s.viewports);
  const activeViewportIndex = usePlanningStore((s) => s.activeViewportIndex);
  const activeParams = usePlanningStore((s) => s.activeParams);
  const selectedSequenceId = usePlanningStore((s) => s.selectedSequenceId);
  const showCrossRef = usePlanningStore((s) => s.showCrossRef);
  const showBoxView = usePlanningStore((s) => s.showBoxView);
  const activeAngleHint = usePlanningStore((s) => s.activeAngleHint);

  const setActiveViewportIndex = usePlanningStore((s) => s.setActiveViewportIndex);
  const setViewportSlice = usePlanningStore((s) => s.setViewportSlice);
  const updateViewport = usePlanningStore((s) => s.updateViewport);
  const assignStackToViewport = usePlanningStore((s) => s.assignStackToViewport);
  const setGeometryDirect = usePlanningStore((s) => s.setGeometryDirect);
  const updateGeometry = usePlanningStore((s) => s.updateGeometry);
  const setActiveAngleHint = usePlanningStore((s) => s.setActiveAngleHint);

  const acquiredStacks = useExamStore((s) => s.acquiredStacks);
  const sequences = useExamStore((s) => s.sequences);

  const stack = acquiredStacks[vp.sourceStackId] ?? null;
  const currentSlice = stack ? stack.slices[Math.min(vp.sliceIndex, stack.slices.length - 1)] : null;
  const isActive = activeViewportIndex === viewportId;
  const selectedSeq = sequences.find((s) => s.id === selectedSequenceId) ?? null;
  const canPlan = !!selectedSeq && !selectedSeq.isScout && selectedSeq.status === 'planned';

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

  // Show orange planning box ONLY when an editable (planned) sequence is selected
  const overlay = useMemo(() => {
    if (!currentSlice || !canPlan) return null;
    return projectSequenceOntoViewport(
      currentSlice.plane,
      activeParams.geometry,
      activeParams.phaseOversampling
    );
  }, [currentSlice, canPlan, activeParams.geometry, activeParams.phaseOversampling]);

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

  // Native non-passive wheel listener so preventDefault() produces zero console warnings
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
    if (d.kind === 'fovU' && overlay) {
      const dxMm = (e.clientX - d.startClientX) / tf.pxPerMm;
      const dyMm = (e.clientY - d.startClientY) / tf.pxPerMm;
      const projMm = (dxMm * overlay.boxAxisU.x + dyMm * overlay.boxAxisU.y) * d.sign * 2;
      if (d.editsRead) {
        updateGeometry({ fovRead: Math.round(Math.max(60, Math.min(500, d.startFovRead + projMm))) });
      } else {
        updateGeometry({ fovPhase: Math.round(Math.max(60, Math.min(500, d.startFovPhase + projMm))) });
      }
      return;
    }
    if (d.kind === 'fovV' && overlay) {
      const dxMm = (e.clientX - d.startClientX) / tf.pxPerMm;
      const dyMm = (e.clientY - d.startClientY) / tf.pxPerMm;
      const projMm = (dxMm * overlay.boxAxisV.x + dyMm * overlay.boxAxisV.y) * d.sign * 2;
      updateGeometry({ fovPhase: Math.round(Math.max(60, Math.min(500, d.startFovPhase + projMm))) });
    }
  };

  const endDrag = () => {
    dragRef.current = null;
    setActiveAngleHint(null);
  };

  const boxPts = overlay ? overlay.boxCorners.map(toScreen) : [];
  const boxPolyStr = boxPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const centerPx = overlay ? toScreen(overlay.center) : { x: 0, y: 0 };

  const fovUHandlePos = overlay
    ? ([1, -1] as const).map((sign) => ({
        sign,
        pt: toScreen({
          x: overlay.center.x + overlay.boxAxisU.x * overlay.boxHalfU * sign,
          y: overlay.center.y + overlay.boxAxisU.y * overlay.boxHalfU * sign,
        }),
      }))
    : [];

  const fovVHandlePos =
    overlay && overlay.mode === 'en-face'
      ? ([1, -1] as const).map((sign) => ({
          sign,
          pt: toScreen({
            x: overlay.center.x + overlay.boxAxisV.x * overlay.boxHalfV * sign,
            y: overlay.center.y + overlay.boxAxisV.y * overlay.boxHalfV * sign,
          }),
        }))
      : [];

  // Short center-plane ticks on BOTH opposite sides of the orange box (used when Box View is ON)
  const boxViewCenterTicks = useMemo(() => {
    if (!showBoxView || !overlay || overlay.mode !== 'through-plane') return [];
    const innerFrac = 0.78; // 22% inward from each side edge
    const leftOuter = toScreen({
      x: overlay.center.x - overlay.boxAxisU.x * overlay.boxHalfU,
      y: overlay.center.y - overlay.boxAxisU.y * overlay.boxHalfU,
    });
    const leftInner = toScreen({
      x: overlay.center.x - overlay.boxAxisU.x * (overlay.boxHalfU * innerFrac),
      y: overlay.center.y - overlay.boxAxisU.y * (overlay.boxHalfU * innerFrac),
    });
    const rightOuter = toScreen({
      x: overlay.center.x + overlay.boxAxisU.x * overlay.boxHalfU,
      y: overlay.center.y + overlay.boxAxisU.y * overlay.boxHalfU,
    });
    const rightInner = toScreen({
      x: overlay.center.x + overlay.boxAxisU.x * (overlay.boxHalfU * innerFrac),
      y: overlay.center.y + overlay.boxAxisU.y * (overlay.boxHalfU * innerFrac),
    });
    return [
      { key: 'left', a: leftOuter, b: leftInner },
      { key: 'right', a: rightOuter, b: rightInner },
    ];
  }, [showBoxView, overlay, tf]);

  // Anchor compact blue PE bidirectional arrows at the BOTTOM of the orange planning box
  const peBottomIndicator = useMemo(() => {
    if (!overlay || overlay.peProjectionStrength <= 0.22 || boxPts.length !== 4) return null;
    let bestMid = { x: 0, y: -Infinity };
    let bestEdgeVec = { x: 1, y: 0 };
    for (let i = 0; i < 4; i++) {
      const a = boxPts[i];
      const b = boxPts[(i + 1) % 4];
      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      if (mid.y > bestMid.y) {
        bestMid = mid;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        bestEdgeVec = { x: dx / len, y: dy / len };
      }
    }
    let outX = bestMid.x - centerPx.x;
    let outY = bestMid.y - centerPx.y;
    const outLen = Math.hypot(outX, outY) || 1;
    outX /= outLen;
    outY /= outLen;

    let anchorX = bestMid.x + outX * 11;
    let anchorY = bestMid.y + outY * 11;

    if (overlay.mode === 'en-face') {
      const nearHandle = fovVHandlePos.some(
        (h) => Math.hypot(h.pt.x - bestMid.x, h.pt.y - bestMid.y) < 20
      );
      if (nearHandle) {
        anchorX += bestEdgeVec.x * 26;
        anchorY += bestEdgeVec.y * 26;
      }
    }

    const half = 15;
    const dx = overlay.peDir2D.x;
    const dy = overlay.peDir2D.y;
    return {
      x1: anchorX - dx * half,
      y1: anchorY - dy * half,
      x2: anchorX + dx * half,
      y2: anchorY + dy * half,
      labelX: anchorX + (Math.abs(dy) > 0.7 ? 16 : outX * 11),
      labelY: anchorY + (Math.abs(dy) > 0.7 ? 3 : outY * 11 + 3),
    };
  }, [overlay, boxPts, centerPx.x, centerPx.y, fovVHandlePos]);

  const arrowId = `pe-arrow-${viewportId}`;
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
      {/* Top mini-bar */}
      <div className="h-7 shrink-0 bg-[#0d131f] border-b border-[#1f2937] px-2 flex items-center justify-between gap-1.5 z-10">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: vp.accentColor }} />
          <span className="text-[10px] font-mono font-bold shrink-0" style={{ color: vp.accentColor }}>
            {vp.label}
          </span>
          <select
            value={stackOptions.some((o) => o.id === vp.sourceStackId) ? vp.sourceStackId : ''}
            onChange={(e) => e.target.value && assignStackToViewport(viewportId, e.target.value)}
            onClick={(e) => e.stopPropagation()}
            className="bg-[#090d14] border border-[#1f2937] rounded px-1.5 py-0.5 text-[10px] font-mono text-slate-200 max-w-[160px] truncate outline-none focus:border-amber-500/60"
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
          {stack && (
            <span className="text-[10px] font-mono text-slate-300 mr-0.5">
              {vp.sliceIndex + 1}/{stack.slices.length}
            </span>
          )}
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
        onPointerDown={(e) => {
          if (!currentSlice) return;
          if (e.button === 1 || e.button === 2 || panTool) {
            beginDrag(e, { kind: 'pan', startClientX: e.clientX, startClientY: e.clientY, startPanX: vp.panX, startPanY: vp.panY });
          } else {
            // Left-drag on empty canvas adjusts Window / Level smoothly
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

        {/* Compact readout when viewing a simulated non-scout sequence (positioned top-left so it never overlaps I) */}
        {stack && !stack.isScout && currentSlice && (
          <div className="pointer-events-none absolute top-1.5 left-1.5 max-w-[44%] text-[8.5px] font-mono text-emerald-200/90 bg-black/65 border border-emerald-500/25 px-1.5 py-0.5 rounded leading-tight truncate">
            {stack.sequenceName} · TR {stack.paramsSnapshot.trMs}/TE {stack.paramsSnapshot.teMs}
            {stack.paramsSnapshot.tiMs > 0 ? `/TI ${stack.paramsSnapshot.tiMs}` : ''}
          </div>
        )}

        <svg className="absolute inset-0 w-full h-full overflow-hidden">
          <defs>
            <marker id={arrowId} markerWidth="6" markerHeight="6" refX="4.5" refY="3" orient="auto-start-reverse">
              <polygon points="0 0, 6 3, 0 6" fill="#38bdf8" />
            </marker>
          </defs>

          {crossRefLines.map((ln) => (
            <line
              key={ln.id}
              x1={ln.a.x}
              y1={ln.a.y}
              x2={ln.b.x}
              y2={ln.b.y}
              stroke={ln.color}
              strokeWidth={1.1}
              strokeDasharray="4 4"
              opacity={0.68}
              className="pointer-events-none"
            />
          ))}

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

              {/* Box View ON: transparent interior + ONLY the two short center lines on both sides! */}
              {showBoxView ? (
                boxViewCenterTicks.map((tick) => (
                  <line
                    key={tick.key}
                    x1={tick.a.x}
                    y1={tick.a.y}
                    x2={tick.b.x}
                    y2={tick.b.y}
                    stroke="#fbbf24"
                    strokeWidth={1.6}
                    className="pointer-events-none"
                  />
                ))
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

              {/* Outer orange planning box (always transparent inside) */}
              <polygon
                points={boxPolyStr}
                fill="none"
                stroke="#f59e0b"
                strokeWidth={overlay.intersectsPlane ? 1.6 : 1.1}
                strokeDasharray={overlay.intersectsPlane ? undefined : '5 4'}
                className="pointer-events-none"
              />

              {/* Compact Blue Phase-Encoding (PE) Bidirectional Arrows at the BOTTOM of the Orange Box */}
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

              {/* Corner Rotation Handles */}
              {boxPts.map((pt, idx) => (
                <g
                  key={`rot-${idx}`}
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
                  className="cursor-grab active:cursor-grabbing"
                >
                  <circle cx={pt.x} cy={pt.y} r={10} fill="transparent" />
                  <circle cx={pt.x} cy={pt.y} r={4} fill="#0b0f17" stroke="#fbbf24" strokeWidth={1.8} />
                </g>
              ))}

              {/* Independent FOV Read / Phase Handles */}
              {fovUHandlePos.map(({ sign, pt }) => (
                <g
                  key={`fovu-${sign}`}
                  onPointerDown={(e) =>
                    beginDrag(e, {
                      kind: 'fovU',
                      sign,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      startFovRead: activeParams.geometry.fovRead,
                      startFovPhase: activeParams.geometry.fovPhase,
                      editsRead: overlay!.uAlignWithBoxU,
                    })
                  }
                  className="cursor-ew-resize"
                >
                  <rect x={pt.x - 3.5} y={pt.y - 7} width={7} height={14} rx={2} fill={overlay!.uAlignWithBoxU ? '#22d3ee' : '#38bdf8'} stroke="#0b0f17" strokeWidth={1} />
                </g>
              ))}

              {fovVHandlePos.map(({ sign, pt }) => (
                <g
                  key={`fovv-${sign}`}
                  onPointerDown={(e) =>
                    beginDrag(e, {
                      kind: 'fovV',
                      sign,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      startFovPhase: activeParams.geometry.fovPhase,
                    })
                  }
                  className="cursor-ns-resize"
                >
                  <rect x={pt.x - 7} y={pt.y - 3.5} width={14} height={7} rx={2} fill="#38bdf8" stroke="#0b0f17" strokeWidth={1} />
                </g>
              ))}
            </g>
          )}
        </svg>

        {overlay && !overlay.intersectsPlane && (
          <div className="pointer-events-none absolute top-2 left-2 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-[9px] font-mono text-amber-300">
            Off-plane ({Math.round(overlay.planeDistanceFromCenterMm)}mm)
          </div>
        )}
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
