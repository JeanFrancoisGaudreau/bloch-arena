import { create } from 'zustand';
import {
  createDefaultSatBands,
  normalizeSatBands,
  type AcquiredStack,
  type ProtocolSequence,
  type SaturationBand,
  type SequenceParams,
  type SliceGeometry,
  type StandardPlane,
  type ViewportState,
} from '../types/mri';
import { createStandardGeometry, rotateGeometryAroundAxis } from '../engine/geometry';
import { computeMinTrMs, computeRequiredConcatForTr } from '../engine/kpis';
import { addScaled, normalize } from '../engine/vec3';
import { useExamStore } from './useExamStore';

export type ContrastQuickPreset = 'T1' | 'T2' | 'PD' | 'FLAIR' | 'STIR' | 'TI_OFF';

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
  satBands: createDefaultSatBands(),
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
  satBands: normalizeSatBands(p.satBands),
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
  desiredTrMs: number;
  syncConcatWithTr: boolean;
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
  setSatBandCount: (count: 0 | 1 | 2) => void;
  updateSatBand: (bandId: 1 | 2, patch: Partial<SaturationBand>) => void;
  resetSatBands: () => void;
  setSyncConcatWithTr: (v: boolean) => void;
  applyContrastPreset: (preset: ContrastQuickPreset) => void;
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
  desiredTrMs: defaultParams.trMs,
  syncConcatWithTr: true,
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
      desiredTrMs: defaultParams.trMs,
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
    const p = firstSeq ? cloneParams(firstSeq.params) : cloneParams(defaultParams);
    set({
      viewports,
      selectedSequenceId: firstSeq?.id ?? null,
      activeParams: p,
      desiredTrMs: p.trMs,
      maximizeOutput: false,
    });
  },

  selectSequence: (id, params) => {
    const seq = useExamStore.getState().sequences.find((s) => s.id === id);
    const cloned = cloneParams(params);
    set((st) => ({
      selectedSequenceId: id,
      activeParams: cloned,
      desiredTrMs: cloned.trMs,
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
    const { selectedSequenceId, activeParams, desiredTrMs, syncConcatWithTr } = get();
    const numSlices = activeParams.geometry.numSlices;
    const nextTe = patch.teMs !== undefined ? patch.teMs : activeParams.teMs;
    const nextTi = patch.tiMs !== undefined ? patch.tiMs : activeParams.tiMs;
    const nextEtl = patch.etl !== undefined ? patch.etl : activeParams.etl;
    let nextConcat = activeParams.concatenations;
    let nextTr = activeParams.trMs;
    let nextDesiredTr = desiredTrMs;

    if (patch.concatenations !== undefined) {
      nextConcat = Math.max(1, Math.min(8, Math.round(patch.concatenations)));
      const oldMinTr = computeMinTrMs(numSlices, activeParams.concatenations, nextTe, nextTi, nextEtl);
      const newMinTr = computeMinTrMs(numSlices, nextConcat, nextTe, nextTi, nextEtl);
      if (nextConcat < activeParams.concatenations) {
        // Fewer concatenations pushes TR up if current TR cannot fit all slices per package
        nextTr = Math.max(activeParams.trMs, newMinTr);
      } else if (nextConcat > activeParams.concatenations) {
        if (syncConcatWithTr) {
          if (activeParams.trMs > desiredTrMs) {
            nextTr = Math.max(desiredTrMs, newMinTr);
          } else if (activeParams.trMs <= oldMinTr + 10) {
            nextTr = newMinTr;
          } else {
            nextTr = Math.max(activeParams.trMs, newMinTr);
          }
        } else {
          nextTr = Math.max(activeParams.trMs, newMinTr);
        }
      } else {
        nextTr = Math.max(activeParams.trMs, newMinTr);
      }
    } else if (patch.trMs !== undefined) {
      nextDesiredTr = Math.max(50, Math.min(15000, Math.round(patch.trMs)));
      if (syncConcatWithTr) {
        const curMinTr = computeMinTrMs(numSlices, activeParams.concatenations, nextTe, nextTi, nextEtl);
        const reqConcat = computeRequiredConcatForTr(numSlices, nextDesiredTr, nextTe, nextTi, nextEtl);
        if (nextDesiredTr < curMinTr || activeParams.concatenations > reqConcat) {
          nextConcat = reqConcat;
        }
        nextTr = Math.max(
          nextDesiredTr,
          computeMinTrMs(numSlices, nextConcat, nextTe, nextTi, nextEtl)
        );
      } else {
        nextTr = Math.max(
          nextDesiredTr,
          computeMinTrMs(numSlices, activeParams.concatenations, nextTe, nextTi, nextEtl)
        );
      }
    } else {
      const minTr = computeMinTrMs(numSlices, nextConcat, nextTe, nextTi, nextEtl);
      nextTr = Math.max(activeParams.trMs, minTr);
    }

    const next: SequenceParams = {
      ...activeParams,
      ...patch,
      teMs: nextTe,
      tiMs: nextTi,
      etl: nextEtl,
      concatenations: nextConcat,
      trMs: nextTr,
    };
    set({ activeParams: next, desiredTrMs: nextDesiredTr });
    syncToExamStore(selectedSequenceId, next);
  },

  updateGeometry: (patch) => {
    const { selectedSequenceId, activeParams, desiredTrMs } = get();
    const nextGeom: SliceGeometry = { ...activeParams.geometry, ...patch };
    let nextTr = activeParams.trMs;
    if (patch.numSlices !== undefined) {
      const minTr = computeMinTrMs(
        nextGeom.numSlices,
        activeParams.concatenations,
        activeParams.teMs,
        activeParams.tiMs,
        activeParams.etl
      );
      if (nextGeom.numSlices >= activeParams.geometry.numSlices) {
        nextTr = Math.max(activeParams.trMs, minTr);
      } else {
        nextTr =
          activeParams.trMs > desiredTrMs
            ? Math.max(desiredTrMs, minTr)
            : Math.max(activeParams.trMs, minTr);
      }
    }
    const next: SequenceParams = {
      ...activeParams,
      trMs: nextTr,
      geometry: nextGeom,
    };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  setSyncConcatWithTr: (v) => set({ syncConcatWithTr: v }),

  applyContrastPreset: (preset) => {
    const { selectedSequenceId, activeParams, syncConcatWithTr } = get();
    let target: { trMs: number; teMs: number; tiMs: number; etl: number };
    switch (preset) {
      case 'T1':
        target = { trMs: 550, teMs: 12, tiMs: 0, etl: 1 };
        break;
      case 'T2':
        target = { trMs: 2800, teMs: 95, tiMs: 0, etl: 12 };
        break;
      case 'PD':
        target = { trMs: 2800, teMs: 12, tiMs: 0, etl: 8 };
        break;
      case 'FLAIR':
        target = { trMs: 9000, teMs: 105, tiMs: 2300, etl: 16 };
        break;
      case 'STIR':
        target = { trMs: 4500, teMs: 65, tiMs: 165, etl: 12 };
        break;
      case 'TI_OFF':
        target = {
          trMs: activeParams.trMs,
          teMs: activeParams.teMs,
          tiMs: 0,
          etl: activeParams.etl,
        };
        break;
    }

    const numSlices = activeParams.geometry.numSlices;
    const nextConcat = syncConcatWithTr
      ? computeRequiredConcatForTr(numSlices, target.trMs, target.teMs, target.tiMs, target.etl)
      : activeParams.concatenations;
    const minTr = computeMinTrMs(numSlices, nextConcat, target.teMs, target.tiMs, target.etl);
    const nextTr = Math.max(target.trMs, minTr);
    const next: SequenceParams = {
      ...activeParams,
      trMs: nextTr,
      teMs: target.teMs,
      tiMs: target.tiMs,
      etl: target.etl,
      concatenations: nextConcat,
    };
    set({ activeParams: next, desiredTrMs: target.trMs });
    syncToExamStore(selectedSequenceId, next);
  },

  setGeometryDirect: (geom) => {
    const { selectedSequenceId, activeParams } = get();
    const next: SequenceParams = { ...activeParams, geometry: geom };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  setSatBandCount: (count) => {
    const { selectedSequenceId, activeParams } = get();
    const bands = normalizeSatBands(activeParams.satBands);
    const fovScale = Math.max(80, Math.min(260, activeParams.geometry.fovRead)) * 0.34;
    // When first enabling a band still sitting at origin-ish untouched defaults, place it cleanly near the active FOV box
    if (count >= 1 && !bands[0].enabled) {
      bands[0] = {
        ...bands[0],
        enabled: true,
        center: [
          activeParams.geometry.center[0],
          activeParams.geometry.center[1] + fovScale,
          activeParams.geometry.center[2],
        ],
      };
    } else {
      bands[0] = { ...bands[0], enabled: count >= 1 };
    }
    if (count >= 2 && !bands[1].enabled) {
      bands[1] = {
        ...bands[1],
        enabled: true,
        center: [
          activeParams.geometry.center[0],
          activeParams.geometry.center[1],
          activeParams.geometry.center[2] - fovScale,
        ],
      };
    } else {
      bands[1] = { ...bands[1], enabled: count >= 2 };
    }
    const next: SequenceParams = { ...activeParams, satBands: bands };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  updateSatBand: (bandId, patch) => {
    const { selectedSequenceId, activeParams } = get();
    const bands = normalizeSatBands(activeParams.satBands);
    const idx = bandId === 1 ? 0 : 1;
    bands[idx] = normalizeSatBands([
      idx === 0 ? { ...bands[0], ...patch } : bands[0],
      idx === 1 ? { ...bands[1], ...patch } : bands[1],
    ])[idx];
    const next: SequenceParams = { ...activeParams, satBands: bands };
    set({ activeParams: next });
    syncToExamStore(selectedSequenceId, next);
  },

  resetSatBands: () => {
    const { selectedSequenceId, activeParams } = get();
    const cur = normalizeSatBands(activeParams.satBands);
    const count: 0 | 1 | 2 = cur[0].enabled && cur[1].enabled ? 2 : cur[0].enabled ? 1 : 0;
    const fresh = createDefaultSatBands();
    const fovScale = Math.max(80, Math.min(260, activeParams.geometry.fovRead)) * 0.34;
    fresh[0].enabled = count >= 1;
    fresh[0].center = [
      activeParams.geometry.center[0],
      activeParams.geometry.center[1] + fovScale,
      activeParams.geometry.center[2],
    ];
    fresh[1].enabled = count >= 2;
    fresh[1].center = [
      activeParams.geometry.center[0],
      activeParams.geometry.center[1],
      activeParams.geometry.center[2] - fovScale,
    ];
    const next: SequenceParams = { ...activeParams, satBands: fresh };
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
