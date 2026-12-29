import { create } from 'zustand';
import {
  createDefaultSatBands,
  normalizeSatBands,
  type AcquiredStack,
  type AnatomyId,
  type ProtocolSequence,
  type RegionManifest,
  type SequenceParams,
  type SpineScoutType,
  type VolumeId,
} from '../types/mri';
import { createStandardGeometry } from '../engine/geometry';
import { mprWorkerClient } from '../services/volumeService';
import { downloadExamFile, parseExamFile } from '../utils/examFileIO';
import { usePlanningStore } from './usePlanningStore';

let seqCounter = 1;
const nextSeqId = () => `seq-${Date.now().toString(36)}-${seqCounter++}`;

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

const vecEqual = (a: [number, number, number], b: [number, number, number], eps = 1e-4) =>
  Math.abs(a[0] - b[0]) <= eps &&
  Math.abs(a[1] - b[1]) <= eps &&
  Math.abs(a[2] - b[2]) <= eps;

const satBandsEqual = (a?: SequenceParams['satBands'], b?: SequenceParams['satBands']): boolean => {
  const na = normalizeSatBands(a);
  const nb = normalizeSatBands(b);
  for (let i = 0; i < 2; i++) {
    if (na[i].enabled !== nb[i].enabled) return false;
    if (na[i].enabled) {
      if (Math.abs(na[i].thicknessMm - nb[i].thicknessMm) > 1e-4) return false;
      if (!vecEqual(na[i].center, nb[i].center)) return false;
      if (!vecEqual(na[i].normal, nb[i].normal)) return false;
    }
  }
  return true;
};

/** Returns true when no sequence parameter or planning geometry differs from its initial snapshot. */
export const areSequenceParamsUnchanged = (
  a: SequenceParams,
  b?: SequenceParams
): boolean => {
  if (!b) return false;
  return (
    Math.abs(a.trMs - b.trMs) <= 1e-4 &&
    Math.abs(a.teMs - b.teMs) <= 1e-4 &&
    Math.abs(a.tiMs - b.tiMs) <= 1e-4 &&
    a.etl === b.etl &&
    a.concatenations === b.concatenations &&
    a.baseMatrix === b.baseMatrix &&
    a.nex === b.nex &&
    Math.abs(a.phaseOversampling - b.phaseOversampling) <= 1e-4 &&
    satBandsEqual(a.satBands, b.satBands) &&
    a.geometry.phaseAxis === b.geometry.phaseAxis &&
    Math.abs(a.geometry.fovRead - b.geometry.fovRead) <= 1e-4 &&
    Math.abs(a.geometry.fovPhase - b.geometry.fovPhase) <= 1e-4 &&
    a.geometry.numSlices === b.geometry.numSlices &&
    Math.abs(a.geometry.sliceThickness - b.geometry.sliceThickness) <= 1e-4 &&
    Math.abs(a.geometry.sliceGap - b.geometry.sliceGap) <= 1e-4 &&
    vecEqual(a.geometry.center, b.geometry.center) &&
    vecEqual(a.geometry.e1, b.geometry.e1) &&
    vecEqual(a.geometry.e2, b.geometry.e2) &&
    vecEqual(a.geometry.normal, b.geometry.normal)
  );
};

const defaultSequenceParams = (
  anatomy: AnatomyId,
  manifest: RegionManifest | null
): SequenceParams => {
  const fovRead = Math.round(manifest?.defaultFovReadMm ?? manifest?.defaultFovMm ?? 220);
  const fovPhase = Math.round(manifest?.defaultFovPhaseMm ?? fovRead);
  const geom = createStandardGeometry(
    anatomy === 'spine' ? 'sagittal' : 'axial',
    fovRead,
    fovPhase
  );
  geom.center = [0, 0, 0];
  return {
    trMs: 4000,
    teMs: 95,
    tiMs: 0,
    etl: 12,
    concatenations: 1,
    geometry: geom,
    baseMatrix: 256,
    nex: 2,
    phaseOversampling: 0,
    satBands: createDefaultSatBands(),
  };
};

const makeScoutSequences = (scouts: {
  sagittal: AcquiredStack;
  coronal: AcquiredStack;
  axial: AcquiredStack;
}): ProtocolSequence[] => [
  {
    id: 'scout-sagittal',
    name: scouts.sagittal.sequenceName,
    status: 'completed',
    params: cloneParams(scouts.sagittal.paramsSnapshot),
    acquiredStackId: 'scout-sagittal',
    progress: 1,
    isScout: true,
  },
  {
    id: 'scout-coronal',
    name: scouts.coronal.sequenceName,
    status: 'completed',
    params: cloneParams(scouts.coronal.paramsSnapshot),
    acquiredStackId: 'scout-coronal',
    progress: 1,
    isScout: true,
  },
  {
    id: 'scout-axial',
    name: scouts.axial.sequenceName,
    status: 'completed',
    params: cloneParams(scouts.axial.paramsSnapshot),
    acquiredStackId: 'scout-axial',
    progress: 1,
    isScout: true,
  },
];

interface ExamState {
  examStarted: boolean;
  showRegionPicker: boolean;
  activeAnatomy: AnatomyId;
  spineScout: SpineScoutType;
  activeVolumeId: VolumeId;
  manifest: RegionManifest | null;
  isLoadingAnatomy: boolean;
  loadError: string | null;
  scoutStacks: {
    sagittal: AcquiredStack;
    coronal: AcquiredStack;
    axial: AcquiredStack;
  } | null;
  sequences: ProtocolSequence[];
  acquiredStacks: Record<string, AcquiredStack>;
  inspectedStackId: string | null;
  pendingUnmodifiedSeqId: string | null;
  lastAcquireMs: number | null;
  statusToast: string | null;

  loadAnatomy: (anatomy: AnatomyId, spineScoutOverride?: SpineScoutType) => Promise<void>;
  selectSpineScout: (scout: SpineScoutType) => Promise<void>;
  resetExam: () => void;
  addSequence: (fromSelected?: boolean) => void;
  duplicateSequence: (id: string) => void;
  deleteSequence: (id: string) => void;
  reorderSequence: (id: string, direction: 'up' | 'down') => void;
  renameSequence: (id: string, name: string) => void;
  updateSequenceParams: (id: string, params: SequenceParams) => void;
  setInspectedStackId: (stackId: string | null) => void;
  requestAcquireSequence: (id: string) => void;
  confirmUnmodifiedAcquire: () => Promise<void>;
  cancelUnmodifiedAcquire: () => void;
  acquireSequence: (id: string) => Promise<void>;
  getStackById: (stackId: string) => AcquiredStack | null;
  saveExamToFile: () => void;
  openExamFromFile: (file: File) => Promise<void>;
  importProtocolIntoSession: (
    anatomy: AnatomyId,
    spineScout: SpineScoutType | null,
    protocolSequences: Array<{ name: string; params: SequenceParams }>,
    protocolName: string
  ) => Promise<void>;
  clearToast: () => void;
}

export const useExamStore = create<ExamState>((set, get) => ({
  examStarted: false,
  showRegionPicker: true,
  activeAnatomy: 'brain',
  spineScout: 'cervical',
  activeVolumeId: 'brain',
  manifest: null,
  isLoadingAnatomy: false,
  loadError: null,
  scoutStacks: null,
  sequences: [],
  acquiredStacks: {},
  inspectedStackId: null,
  pendingUnmodifiedSeqId: null,
  lastAcquireMs: null,
  statusToast: null,

  loadAnatomy: async (anatomy: AnatomyId, spineScoutOverride?: SpineScoutType) => {
    const resolvedSpineScout: SpineScoutType =
      spineScoutOverride ?? get().spineScout ?? 'cervical';
    const volumeId: VolumeId = anatomy === 'spine' ? resolvedSpineScout : anatomy;

    set({
      examStarted: true,
      showRegionPicker: false,
      isLoadingAnatomy: true,
      loadError: null,
      activeAnatomy: anatomy,
      spineScout: resolvedSpineScout,
      activeVolumeId: volumeId,
      scoutStacks: null,
      sequences: [],
      acquiredStacks: {},
      inspectedStackId: null,
    });
    usePlanningStore.getState().resetForNewRegion();

    try {
      const { manifest, scouts } = await mprWorkerClient.loadAnatomy(anatomy, volumeId);
      const scoutSeqs = makeScoutSequences(scouts);
      set({
        activeAnatomy: anatomy,
        spineScout: resolvedSpineScout,
        activeVolumeId: volumeId,
        manifest,
        scoutStacks: scouts,
        sequences: scoutSeqs,
        acquiredStacks: {
          'scout-sagittal': scouts.sagittal,
          'scout-coronal': scouts.coronal,
          'scout-axial': scouts.axial,
        },
        inspectedStackId: 'scout-axial',
        isLoadingAnatomy: false,
        loadError: null,
      });
      usePlanningStore.getState().loadScoutsIntoViewports(scouts);
    } catch (err) {
      set({
        isLoadingAnatomy: false,
        loadError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  selectSpineScout: async (scout: SpineScoutType) => {
    const { activeAnatomy, activeVolumeId, isLoadingAnatomy } = get();
    if (isLoadingAnatomy) return;
    if (activeAnatomy === 'spine' && activeVolumeId === scout) return;
    await get().loadAnatomy('spine', scout);
  },

  resetExam: () => {
    set({
      examStarted: false,
      showRegionPicker: true,
      manifest: null,
      isLoadingAnatomy: false,
      loadError: null,
      scoutStacks: null,
      sequences: [],
      acquiredStacks: {},
      inspectedStackId: null,
      pendingUnmodifiedSeqId: null,
      lastAcquireMs: null,
    });
    usePlanningStore.getState().resetForNewRegion();
  },

  addSequence: (fromSelected = false) => {
    const { activeAnatomy, manifest, sequences } = get();
    const planning = usePlanningStore.getState();
    const selectedSeq = sequences.find((s) => s.id === planning.selectedSequenceId);
    const nonScoutCount = sequences.filter((s) => !s.isScout).length;
    const baseParams =
      fromSelected && selectedSeq && !selectedSeq.isScout
        ? cloneParams(planning.activeParams)
        : defaultSequenceParams(activeAnatomy, manifest);
    const id = nextSeqId();
    const newSeq: ProtocolSequence = {
      id,
      name: `Sequence ${nonScoutCount + 1}`,
      status: 'planned',
      params: baseParams,
      initialParams: cloneParams(baseParams),
      progress: 0,
    };
    set({ sequences: [...sequences, newSeq] });
    planning.selectSequence(id, newSeq.params);
  },

  duplicateSequence: (id: string) => {
    const { sequences } = get();
    const idx = sequences.findIndex((s) => s.id === id);
    if (idx < 0 || sequences[idx].isScout) return;
    const orig = sequences[idx];
    const newId = nextSeqId();
    const copy: ProtocolSequence = {
      id: newId,
      name: `${orig.name} (Copy)`,
      status: 'planned',
      params: cloneParams(orig.params),
      initialParams: cloneParams(orig.params),
      progress: 0,
    };
    const next = [...sequences.slice(0, idx + 1), copy, ...sequences.slice(idx + 1)];
    set({ sequences: next });
    usePlanningStore.getState().selectSequence(newId, copy.params);
  },

  deleteSequence: (id: string) => {
    const { sequences, inspectedStackId } = get();
    const target = sequences.find((s) => s.id === id);
    if (!target || target.isScout) return;
    const next = sequences.filter((s) => s.id !== id);
    set({
      sequences: next,
      inspectedStackId:
        target.acquiredStackId && inspectedStackId === target.acquiredStackId
          ? 'scout-axial'
          : inspectedStackId,
    });
    const planning = usePlanningStore.getState();
    if (planning.selectedSequenceId === id) {
      const nextEditable = next.find((s) => !s.isScout && s.status === 'planned') ?? null;
      if (nextEditable) planning.selectSequence(nextEditable.id, nextEditable.params);
      else planning.clearSelection();
    }
    if (target.acquiredStackId) {
      planning.resetViewportsUsingStack(target.acquiredStackId);
    }
  },

  reorderSequence: (id: string, direction: 'up' | 'down') => {
    const { sequences } = get();
    const idx = sequences.findIndex((s) => s.id === id);
    if (idx < 0 || sequences[idx].isScout) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= sequences.length) return;
    if (sequences[targetIdx].isScout) return;
    const next = [...sequences];
    const [item] = next.splice(idx, 1);
    next.splice(targetIdx, 0, item);
    set({ sequences: next });
  },

  renameSequence: (id: string, name: string) => {
    set((st) => ({
      sequences: st.sequences.map((s) =>
        s.id === id && !s.isScout && s.status !== 'completed' ? { ...s, name } : s
      ),
    }));
  },

  updateSequenceParams: (id: string, params: SequenceParams) => {
    set((st) => ({
      sequences: st.sequences.map((s) =>
        s.id === id && !s.isScout && s.status !== 'completed'
          ? { ...s, params: cloneParams(params) }
          : s
      ),
    }));
  },

  setInspectedStackId: (stackId) => set({ inspectedStackId: stackId }),

  requestAcquireSequence: (id: string) => {
    const seq = get().sequences.find((s) => s.id === id);
    if (!seq || seq.isScout || seq.status !== 'planned') return;
    const planning = usePlanningStore.getState();
    const currentParams = planning.selectedSequenceId === id ? planning.activeParams : seq.params;
    if (seq.initialParams && areSequenceParamsUnchanged(currentParams, seq.initialParams)) {
      set({ pendingUnmodifiedSeqId: id });
      return;
    }
    void get().acquireSequence(id);
  },

  confirmUnmodifiedAcquire: async () => {
    const id = get().pendingUnmodifiedSeqId;
    set({ pendingUnmodifiedSeqId: null });
    if (id) await get().acquireSequence(id);
  },

  cancelUnmodifiedAcquire: () => set({ pendingUnmodifiedSeqId: null }),

  acquireSequence: async (id: string) => {
    const { activeAnatomy, activeVolumeId, sequences } = get();
    const seq = sequences.find((s) => s.id === id);
    // Completed sequences and scouts are immutable and cannot be re-acquired
    if (!seq || seq.isScout || seq.status !== 'planned') return;

    const paramsToRun =
      usePlanningStore.getState().selectedSequenceId === id
        ? cloneParams(usePlanningStore.getState().activeParams)
        : cloneParams(seq.params);

    set((st) => ({
      sequences: st.sequences.map((s) =>
        s.id === id ? { ...s, status: 'acquiring', progress: 0.25, params: paramsToRun } : s
      ),
    }));

    try {
      const stack = await mprWorkerClient.acquireSequence(
        activeAnatomy,
        activeVolumeId,
        id,
        seq.name,
        paramsToRun
      );
      const stackKey = `${id}@${stack.acquiredAt}`;
      set((st) => ({
        acquiredStacks: { ...st.acquiredStacks, [stackKey]: stack },
        inspectedStackId: stackKey,
        lastAcquireMs: stack.computeMs ?? null,
        sequences: st.sequences.map((s) =>
          s.id === id
            ? {
                ...s,
                status: 'completed',
                progress: 1,
                acquiredStackId: stackKey,
                modifiedSinceAcquire: false,
                params: paramsToRun,
              }
            : s
        ),
        statusToast: `Completed: ${seq.name} (${stack.computeMs ?? 0} ms)`,
      }));
      setTimeout(() => get().clearToast(), 3000);
    } catch (err) {
      set((st) => ({
        sequences: st.sequences.map((s) =>
          s.id === id ? { ...s, status: 'planned', progress: 0 } : s
        ),
        loadError: err instanceof Error ? err.message : String(err),
      }));
    }
  },

  getStackById: (stackId: string) => get().acquiredStacks[stackId] ?? null,

  saveExamToFile: () => {
    const st = get();
    if (!st.examStarted) return;
    const planning = usePlanningStore.getState();
    const filename = downloadExamFile({
      activeAnatomy: st.activeAnatomy,
      spineScout: st.spineScout,
      volumeId: st.activeVolumeId,
      sequences: st.sequences,
      viewports: planning.viewports,
      inspectedStackId: st.inspectedStackId,
      acquiredStacks: st.acquiredStacks,
    });
    set({ statusToast: `Saved ${filename}` });
    setTimeout(() => get().clearToast(), 3500);
  },

  openExamFromFile: async (file: File) => {
    set({ isLoadingAnatomy: true, loadError: null, showRegionPicker: false, examStarted: true });
    try {
      const data = await parseExamFile(file);
      const { manifest } = await mprWorkerClient.loadAnatomy(data.activeAnatomy, data.volumeId);
      const scoutSag = data.acquiredStacks['scout-sagittal'];
      const scoutCor = data.acquiredStacks['scout-coronal'];
      const scoutAx = data.acquiredStacks['scout-axial'];
      const scouts =
        scoutSag && scoutCor && scoutAx
          ? { sagittal: scoutSag, coronal: scoutCor, axial: scoutAx }
          : null;

      const firstPlanned = data.sequences.find((s) => !s.isScout && s.status === 'planned') ?? null;

      set({
        examStarted: true,
        showRegionPicker: false,
        activeAnatomy: data.activeAnatomy,
        spineScout: data.spineScout,
        activeVolumeId: data.volumeId,
        manifest,
        scoutStacks: scouts,
        sequences: data.sequences,
        acquiredStacks: data.acquiredStacks,
        inspectedStackId: data.inspectedStackId,
        isLoadingAnatomy: false,
        statusToast: `Opened ${file.name} (${data.sequences.filter((s) => !s.isScout).length} sequences)`,
      });
      setTimeout(() => get().clearToast(), 3500);

      usePlanningStore.getState().hydrateFromExam(data.viewports, firstPlanned);
    } catch (err) {
      set({
        isLoadingAnatomy: false,
        showRegionPicker: true,
        examStarted: false,
        loadError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  importProtocolIntoSession: async (
    anatomy: AnatomyId,
    spineScout: SpineScoutType | null,
    protocolSequences: Array<{ name: string; params: SequenceParams }>,
    protocolName: string
  ) => {
    const resolvedSpine: SpineScoutType = spineScout ?? get().spineScout ?? 'cervical';
    const targetVolumeId: VolumeId = anatomy === 'spine' ? resolvedSpine : anatomy;
    const { examStarted, activeAnatomy, activeVolumeId, sequences } = get();

    // Load the anatomy's scouts first if not already loaded for this exact region
    if (!examStarted || activeAnatomy !== anatomy || activeVolumeId !== targetVolumeId) {
      await get().loadAnatomy(anatomy, anatomy === 'spine' ? resolvedSpine : undefined);
    }

    const currentScouts = get().sequences.filter((s) => s.isScout);
    // Keep any existing user sequences only if we're appending? For a clean protocol import, replace with scouts + imported planned sequences (all reset to "planned" / Not Completed, NO images!)
    const imported: ProtocolSequence[] = protocolSequences.map((ps) => {
      const cloned = cloneParams(ps.params);
      return {
        id: nextSeqId(),
        name: ps.name,
        status: 'planned',
        params: cloned,
        initialParams: cloneParams(cloned),
        progress: 0,
      };
    });

    const nextSeqs = [...currentScouts, ...imported];
    set({
      sequences: nextSeqs,
      pendingUnmodifiedSeqId: null,
      statusToast: `Imported "${protocolName}" (${imported.length} seq)`,
    });
    const planning = usePlanningStore.getState();
    if (imported.length > 0) {
      planning.selectSequence(imported[0].id, imported[0].params);
    } else if (sequences.length === 0) {
      planning.clearSelection();
    }
    setTimeout(() => {
      if (get().statusToast?.startsWith('Imported "')) set({ statusToast: null });
    }, 5000);
  },

  clearToast: () => set({ statusToast: null }),
}));
