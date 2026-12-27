import { create } from 'zustand';
import type {
  AcquiredStack,
  ProtocolSequence,
  SequenceParams,
  SliceGeometry,
  StandardPlane,
  ViewportState,
} from '../types/mri';
import { createStandardGeometry, rotateGeometryAroundAxis } from '../engine/geometry';
import { addScaled, normalize } from '../engine/vec3';
import { useExamStore } from './useExamStore';

const defaultParams: SequenceParams = {
  trMs: 4000,
  teMs: 95,
  tiMs: 0,
  etl: 12,
  concatenations: 1,
  geometry: createStandardGeometry('axial', 220, 220),
  baseMatrix: 256,
  nex: 2,
  phaseOversampling: 0,
};

const makeInitialViewports = (): [ViewportState, ViewportState, ViewportState] => [
  {
    id: 0,
    label: 'VP1',
    accentColor: '#22d3ee',
    sourceStackId: 'scout-sagittal',
    sliceIndex: 27,
    zoom: 1,
    panX: 0,
    panY: 0,
    window: 3400,
    level: 1700,
  },
  {
    id: 1,
    label: 'VP2',
    accentColor: '#fb923c',
    sourceStackId: 'scout-coronal',
    sliceIndex: 27,
    zoom: 1,
    panX: 0,
    panY: 0,
    window: 3400,
    level: 1700,
  },
  {
    id: 2,
    label: 'VP3',
    accentColor: '#38bdf8',
    sourceStackId: 'scout-axial',
    sliceIndex: 27,
    zoom: 1,
    panX: 0,
    panY: 0,
    window: 3400,
    level: 1700,
  },
];

const cloneParams = (p: SequenceParams): SequenceParams => ({
  ...p,
  geometry: {
    ...p.geometry,
    center: [...p.geometry.center] as [number, number, number],
    e1: [...p.geometry.e1] as [number, number, number],
    e2: [...p.geometry.e2] as [number, number, number],
    normal: [...p.geometry.normal] as [number, number, number],
  },
});

interface PlanningState {
  selectedSequenceId: string | null;
  redOverlaySequenceId: string | null;
  activeParams: SequenceParams;
  viewports: [ViewportState, ViewportState, ViewportState];
  activeViewportIndex: 0 | 1 | 2;
  showCrossRef: boolean;
  showBoxView: boolean;
  symmetricGrowth: boolean;
  layoutMode: 'quad' | 'split';
  maximizeOutput: boolean;
  activeAngleHint: { viewportId: number; angleDeg: number } | null;

  resetForNewRegion: () => void;
  loadScoutsIntoViewports: (scouts: {
    sagittal: AcquiredStack;
    coronal: AcquiredStack;
    axial: AcquiredStack;
  }) => void;
  hydrateFromExam: (
    viewports: [ViewportState, ViewportState, ViewportState],
    firstSeq: ProtocolSequence | null
  ) => void;
  selectSequence: (id: string, params: SequenceParams) => void;
  toggleRedOverlaySequence: (id: string | null) => void;
  clearSelection: () => void;
  updateParams: (patch: Partial<SequenceParams>) => void;
  updateGeometry: (patch: Partial<SliceGeometry>) => void;
  setGeometryDirect: (geom: SliceGeometry) => void;
  translateInPlane: (dxMm: number, dyMm: number, viewportId: 0 | 1 | 2) => void;
  rotateInViewport: (angleRad: number, viewportId: 0 | 1 | 2) => void;
  swapPhaseFreq: () => void;
  resetOrientation: (plane: StandardPlane | 'active-viewport') => void;
  setActiveViewportIndex: (idx: 0 | 1 | 2) => void;
  setViewportSlice: (idx: 0 | 1 | 2, sliceIndex: number) => void;
  updateViewport: (idx: 0 | 1 | 2, patch: Partial<ViewportState>) => void;
  assignStackToViewport: (idx: 0 | 1 | 2, stackId: string) => void;
  resetViewportsUsingStack: (stackId: string) => void;
  setShowCrossRef: (v: boolean) => void;
  setShowBoxView: (v: boolean) => void;
  setSymmetricGrowth: (v: boolean) => void;
  setLayoutMode: (m: 'quad' | 'split') => void;
  setMaximizeOutput: (v: boolean) => void;
  setActiveAngleHint: (hint: { viewportId: number; angleDeg: number } | null) => void;
}

const syncToExamStore = (id: string | null, params: SequenceParams) => {
  if (id) useExamStore.getState().updateSequenceParams(id, params);
};

export const usePlanningStore = create<PlanningState>((set, get) => ({
  selectedSequenceId: null,
  redOverlaySequenceId: null,
  activeParams: cloneParams(defaultParams),
  viewports: makeInitialViewports(),
  activeViewportIndex: 0,
  showCrossRef: true,
  showBoxView: false,
  symmetricGrowth: true,
  layoutMode: 'quad',
  maximizeOutput: false,
  activeAngleHint: null,

  resetForNewRegion: () => {
    set({
      selectedSequenceId: null,
      redOverlaySequenceId: null,
      activeParams: cloneParams(defaultParams),
      viewports: makeInitialViewports(),
      maximizeOutput: false,
      activeAngleHint: null,
    });
  },

  loadScoutsIntoViewports: (scouts) => {
    const vps = makeInitialViewports();
    const list: AcquiredStack[] = [scouts.sagittal, scouts.coronal, scouts.axial];
    for (let i = 0; i < 3; i++) {
      const st = list[i];
      vps[i].sliceIndex = Math.floor(st.slices.length / 2);
      vps[i].window = st.autoWindow;
      vps[i].level = st.autoLevel;
      vps[i].zoom = 1;
      vps[i].panX = 0;
      vps[i].panY = 0;
    }
    set({ viewports: vps });
  },

  hydrateFromExam: (viewports, firstSeq) => {
    set({
      viewports,
      selectedSequenceId: firstSeq?.id ?? null,
      activeParams: firstSeq ? cloneParams(firstSeq.params) : defaultParams,
      maximizeOutput: false,
    });
  },

  selectSequence: (id, params) => {
    const seq = useExamStore.getState().sequences.find((s) => s.id === id);
    set((st) => ({
      selectedSequenceId: id,
      activeParams: cloneParams(params),
      // Clear any red completed-box overlay when the user selects an editable planned sequence
      redOverlaySequenceId: seq && seq.status === 'planned' ? null : st.redOverlaySequenceId,
    }));
  },

  toggleRedOverlaySequence: (id) => {
    set((st) => ({
      redOverlaySequenceId: id && st.redOverlaySequenceId === id ? null : id,
    }));
  },

  clearSelection: () => set({ selectedSequenceId: null, redOverlaySequenceId: null }),

  updateParams: (patch) => {
    const { selectedSequenceId, activeParams } = get();
    const next: SequenceParams = { ...activeParams, ...patch };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  updateGeometry: (patch) => {
    const { selectedSequenceId, activeParams } = get();
    const next: SequenceParams = {
      ...activeParams,
      geometry: { ...activeParams.geometry, ...patch },
    };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  setGeometryDirect: (geom) => {
    const { selectedSequenceId, activeParams } = get();
    const next: SequenceParams = { ...activeParams, geometry: geom };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  translateInPlane: (dxMm, dyMm, viewportId) => {
    const { viewports, activeParams, selectedSequenceId } = get();
    const vp = viewports[viewportId];
    const stack = useExamStore.getState().getStackById(vp.sourceStackId);
    const slice = stack?.slices[vp.sliceIndex];
    if (!slice) return;
    const nextCenter = addScaled(
      addScaled(activeParams.geometry.center, slice.plane.rowDir, dxMm),
      slice.plane.colDir,
      dyMm
    );
    const next: SequenceParams = {
      ...activeParams,
      geometry: { ...activeParams.geometry, center: nextCenter },
    };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  rotateInViewport: (angleRad, viewportId) => {
    const { viewports, activeParams, selectedSequenceId } = get();
    const vp = viewports[viewportId];
    const stack = useExamStore.getState().getStackById(vp.sourceStackId);
    const slice = stack?.slices[vp.sliceIndex];
    if (!slice) return;
    const axis = normalize(slice.plane.normal);
    const rotGeom = rotateGeometryAroundAxis(activeParams.geometry, axis, angleRad);
    const next: SequenceParams = { ...activeParams, geometry: rotGeom };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  swapPhaseFreq: () => {
    const { activeParams, selectedSequenceId } = get();
    const nextAxis = activeParams.geometry.phaseAxis === 'col' ? 'row' : 'col';
    const next: SequenceParams = {
      ...activeParams,
      geometry: { ...activeParams.geometry, phaseAxis: nextAxis },
    };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  resetOrientation: (plane) => {
    const { activeParams, selectedSequenceId, viewports, activeViewportIndex } = get();
    const old = activeParams.geometry;
    let frame: SliceGeometry;
    if (plane === 'active-viewport') {
      const vp = viewports[activeViewportIndex];
      const st = useExamStore.getState().getStackById(vp.sourceStackId);
      const sl = st?.slices[vp.sliceIndex];
      if (!sl) return;
      frame = {
        ...old,
        e1: [...sl.plane.rowDir] as [number, number, number],
        e2: [...sl.plane.colDir] as [number, number, number],
        normal: [...sl.plane.normal] as [number, number, number],
      };
    } else {
      const std = createStandardGeometry(plane, old.fovRead, old.fovPhase);
      frame = {
        ...old,
        e1: std.e1,
        e2: std.e2,
        normal: std.normal,
      };
    }
    const next: SequenceParams = { ...activeParams, geometry: frame };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  setActiveViewportIndex: (idx) => set({ activeViewportIndex: idx }),

  setViewportSlice: (idx, sliceIndex) => {
    set((st) => {
      const stack = useExamStore.getState().getStackById(st.viewports[idx].sourceStackId);
      const maxIdx = Math.max(0, (stack?.slices.length ?? 1) - 1);
      const clamped = Math.max(0, Math.min(maxIdx, Math.round(sliceIndex)));
      const next = [...st.viewports] as [ViewportState, ViewportState, ViewportState];
      next[idx] = { ...next[idx], sliceIndex: clamped };
      return { viewports: next };
    });
  },

  updateViewport: (idx, patch) => {
    set((st) => {
      const next = [...st.viewports] as [ViewportState, ViewportState, ViewportState];
      next[idx] = { ...next[idx], ...patch };
      return { viewports: next };
    });
  },

  assignStackToViewport: (idx, stackId) => {
    const stack = useExamStore.getState().getStackById(stackId);
    if (!stack || stack.slices.length === 0) return;
    set((st) => {
      const next = [...st.viewports] as [ViewportState, ViewportState, ViewportState];
      next[idx] = {
        ...next[idx],
        sourceStackId: stackId,
        sliceIndex: Math.floor(stack.slices.length / 2),
        window: stack.autoWindow,
        level: stack.autoLevel,
        zoom: 1,
        panX: 0,
        panY: 0,
      };
      return { viewports: next, activeViewportIndex: idx };
    });
  },

  resetViewportsUsingStack: (stackId) => {
    const fallbackIds = ['scout-sagittal', 'scout-coronal', 'scout-axial'];
    const { viewports } = get();
    viewports.forEach((vp, i) => {
      if (vp.sourceStackId === stackId) {
        get().assignStackToViewport(i as 0 | 1 | 2, fallbackIds[i]);
      }
    });
  },

  setShowCrossRef: (v) => set({ showCrossRef: v }),
  setShowBoxView: (v) => set({ showBoxView: v }),
  setSymmetricGrowth: (v) => set({ symmetricGrowth: v }),
  setLayoutMode: (m) => set({ layoutMode: m }),
  setMaximizeOutput: (v) => set({ maximizeOutput: v }),
  setActiveAngleHint: (hint) => set({ activeAngleHint: hint }),
}));
