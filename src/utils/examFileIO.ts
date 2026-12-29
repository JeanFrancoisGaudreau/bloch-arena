import pako from 'pako';
import {
  normalizeSatBands,
  snapPhaseOversampling,
  type AcquiredSlice,
  type AcquiredStack,
  type AnatomyId,
  type ProtocolSequence,
  type SequenceParams,
  type SpineScoutType,
  type ViewportState,
  type VolumeId,
} from '../types/mri';

interface SerializedSlice {
  index: number;
  width: number;
  height: number;
  widthMm: number;
  heightMm: number;
  plane: AcquiredSlice['plane'];
}

interface SerializedStack {
  sequenceId: string;
  sequenceName: string;
  anatomy: AnatomyId;
  volumeId?: VolumeId;
  paramsSnapshot: SequenceParams;
  kpis: AcquiredStack['kpis'];
  autoWindow: number;
  autoLevel: number;
  acquiredAt: number;
  isScout?: boolean;
  computeMs?: number;
  slicesMeta: SerializedSlice[];
  /** Base64-encoded contiguous Uint16Array of all slices in order */
  dataB64: string;
}

export interface KSpaceExamFile {
  magic: 'KSPACE_STUDIO_EXAM_V1';
  version: 1 | 2;
  savedAt: string;
  activeAnatomy: AnatomyId;
  spineScout?: SpineScoutType;
  /** Legacy field kept for backward compatibility when opening older .kspace files */
  spineStation?: string;
  volumeId?: VolumeId;
  sequences: ProtocolSequence[];
  viewports: [ViewportState, ViewportState, ViewportState];
  inspectedStackId: string | null;
  acquiredStacks: Record<string, SerializedStack>;
}

const uint8ToBase64 = (bytes: Uint8Array): string => {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + CHUNK));
    binary += String.fromCharCode.apply(null, Array.from(sub));
  }
  return btoa(binary);
};

const base64ToUint8 = (b64: string): Uint8Array => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

/** Migrate legacy SequenceParams (with irMode / phaseMatrixPercent / bandwidth) into the v2 pure-TI square-matrix shape. */
const migrateParams = (raw: Record<string, unknown>): SequenceParams => {
  const legacyIrMode = typeof raw.irMode === 'string' ? raw.irMode : undefined;
  const rawTi = typeof raw.tiMs === 'number' && Number.isFinite(raw.tiMs) ? raw.tiMs : 0;
  const tiMs = legacyIrMode === 'none' ? 0 : rawTi;
  const rawMatrix = typeof raw.baseMatrix === 'number' && Number.isFinite(raw.baseMatrix) ? raw.baseMatrix : 256;
  const rawOs = typeof raw.phaseOversampling === 'number' ? raw.phaseOversampling : 0;
  const phaseOversampling = snapPhaseOversampling(rawOs);

  return {
    trMs: typeof raw.trMs === 'number' && Number.isFinite(raw.trMs) ? raw.trMs : 4000,
    teMs: typeof raw.teMs === 'number' && Number.isFinite(raw.teMs) ? raw.teMs : 95,
    tiMs: Math.max(0, Math.min(5000, Math.round(tiMs))),
    etl: typeof raw.etl === 'number' && Number.isFinite(raw.etl) ? raw.etl : 12,
    concatenations:
      typeof raw.concatenations === 'number' && Number.isFinite(raw.concatenations)
        ? raw.concatenations
        : 1,
    geometry: raw.geometry as SequenceParams['geometry'],
    baseMatrix: Math.max(64, Math.min(512, Math.round(rawMatrix))),
    nex: typeof raw.nex === 'number' && Number.isFinite(raw.nex) ? raw.nex : 2,
    phaseOversampling,
    satBands: normalizeSatBands(raw.satBands as SequenceParams['satBands']),
  };
};

const serializeStack = (stack: AcquiredStack): SerializedStack => {
  let totalPixels = 0;
  for (const sl of stack.slices) totalPixels += sl.data.length;
  const packed = new Uint16Array(totalPixels);
  let offset = 0;
  const slicesMeta: SerializedSlice[] = [];
  for (const sl of stack.slices) {
    const len = sl.data.length;
    for (let i = 0; i < len; i++) {
      const v = sl.data[i];
      packed[offset + i] = v <= 0 ? 0 : v >= 65535 ? 65535 : Math.round(v);
    }
    offset += len;
    slicesMeta.push({
      index: sl.index,
      width: sl.width,
      height: sl.height,
      widthMm: sl.widthMm,
      heightMm: sl.heightMm,
      plane: sl.plane,
    });
  }
  return {
    sequenceId: stack.sequenceId,
    sequenceName: stack.sequenceName,
    anatomy: stack.anatomy,
    volumeId: stack.volumeId,
    paramsSnapshot: stack.paramsSnapshot,
    kpis: stack.kpis,
    autoWindow: stack.autoWindow,
    autoLevel: stack.autoLevel,
    acquiredAt: stack.acquiredAt,
    isScout: stack.isScout,
    computeMs: stack.computeMs,
    slicesMeta,
    dataB64: uint8ToBase64(new Uint8Array(packed.buffer)),
  };
};

const deserializeStack = (s: SerializedStack): AcquiredStack => {
  const bytes = base64ToUint8(s.dataB64);
  const packed = new Uint16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
  let offset = 0;
  const slices: AcquiredSlice[] = s.slicesMeta.map((m) => {
    const count = m.width * m.height;
    const data = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      data[i] = packed[offset + i];
    }
    offset += count;
    return { ...m, data };
  });
  const migratedParams = migrateParams(s.paramsSnapshot as unknown as Record<string, unknown>);
  return {
    sequenceId: s.sequenceId,
    sequenceName: s.sequenceName,
    anatomy: s.anatomy,
    volumeId: s.volumeId,
    paramsSnapshot: migratedParams,
    kpis: {
      ...s.kpis,
      tiMs: s.kpis.tiMs ?? migratedParams.tiMs,
    },
    slices,
    autoWindow: s.autoWindow,
    autoLevel: s.autoLevel,
    acquiredAt: s.acquiredAt,
    isScout: s.isScout,
    computeMs: s.computeMs,
  };
};

export interface ExportExamInput {
  activeAnatomy: AnatomyId;
  spineScout: SpineScoutType;
  volumeId: VolumeId;
  sequences: ProtocolSequence[];
  viewports: [ViewportState, ViewportState, ViewportState];
  inspectedStackId: string | null;
  acquiredStacks: Record<string, AcquiredStack>;
}

export const downloadExamFile = (input: ExportExamInput): string => {
  const serializedStacks: Record<string, SerializedStack> = {};
  for (const [key, stack] of Object.entries(input.acquiredStacks)) {
    serializedStacks[key] = serializeStack(stack);
  }
  const payload: KSpaceExamFile = {
    magic: 'KSPACE_STUDIO_EXAM_V1',
    version: 2,
    savedAt: new Date().toISOString(),
    activeAnatomy: input.activeAnatomy,
    spineScout: input.spineScout,
    volumeId: input.volumeId,
    sequences: input.sequences,
    viewports: input.viewports,
    inspectedStackId: input.inspectedStackId,
    acquiredStacks: serializedStacks,
  };
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  const gz = pako.gzip(jsonBytes, { level: 5 });
  const blob = new Blob([gz], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const ts = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const filename = `K-Space-Studio-${input.activeAnatomy}-${ts}.kspace`;
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return filename;
};

export interface LoadedExamData {
  activeAnatomy: AnatomyId;
  spineScout: SpineScoutType;
  volumeId: VolumeId;
  sequences: ProtocolSequence[];
  viewports: [ViewportState, ViewportState, ViewportState];
  inspectedStackId: string | null;
  acquiredStacks: Record<string, AcquiredStack>;
}

export const parseExamFile = async (file: File): Promise<LoadedExamData> => {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let jsonBytes: Uint8Array;
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    jsonBytes = pako.ungzip(bytes);
  } else {
    jsonBytes = bytes;
  }
  const text = new TextDecoder().decode(jsonBytes);
  const parsed = JSON.parse(text) as KSpaceExamFile;
  if (parsed.magic !== 'KSPACE_STUDIO_EXAM_V1') {
    throw new Error('Invalid file format: expected a .kspace exam saved by K-Space Studio.');
  }

  const stacks: Record<string, AcquiredStack> = {};
  for (const [key, s] of Object.entries(parsed.acquiredStacks ?? {})) {
    stacks[key] = deserializeStack(s);
  }

  const spineScout: SpineScoutType =
    parsed.spineScout ??
    (parsed.spineStation === 'cervical' ||
    parsed.spineStation === 'thoracic' ||
    parsed.spineStation === 'lumbar'
      ? parsed.spineStation
      : 'cervical');

  const volumeId: VolumeId =
    parsed.volumeId ??
    (parsed.activeAnatomy === 'spine' ? spineScout : parsed.activeAnatomy);

  const migratedSequences: ProtocolSequence[] = (parsed.sequences ?? []).map((seq) => ({
    ...seq,
    params: migrateParams(seq.params as unknown as Record<string, unknown>),
  }));

  // Ensure scout stacks are present in sequences list for legacy v1 files
  const hasScoutSeq = migratedSequences.some((s) => s.isScout);
  if (!hasScoutSeq) {
    const legacyScouts: ProtocolSequence[] = [];
    for (const key of ['scout-sagittal', 'scout-coronal', 'scout-axial'] as const) {
      const st = stacks[key];
      if (st) {
        legacyScouts.push({
          id: key,
          name: st.sequenceName,
          status: 'completed',
          params: st.paramsSnapshot,
          acquiredStackId: key,
          progress: 1,
          isScout: true,
        });
      }
    }
    if (legacyScouts.length > 0) {
      migratedSequences.unshift(...legacyScouts);
    }
  }

  return {
    activeAnatomy: parsed.activeAnatomy,
    spineScout,
    volumeId,
    sequences: migratedSequences,
    viewports: parsed.viewports,
    inspectedStackId: parsed.inspectedStackId ?? null,
    acquiredStacks: stacks,
  };
};
