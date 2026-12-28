/// <reference lib="webworker" />
import type {
  AcquiredStack,
  AnatomyId,
  ContrastType,
  RegionManifest,
  SequenceParams,
  StandardPlane,
  TissueModel,
  VolumeData,
  VolumeId,
} from '../types/mri';
import { buildTissueModelFromVolumes, synthesizeVolumeForParams } from '../engine/contrastModel';
import { createStandardGeometry } from '../engine/geometry';
import { parseNiftiGzBuffer } from '../engine/niftiLoader';
import { resliceStack } from '../engine/reslicer';

interface LoadAnatomyMsg {
  type: 'LOAD_ANATOMY';
  reqId: number;
  anatomy: AnatomyId;
  volumeId: VolumeId;
  baseUrl: string;
}

interface AcquireSequenceMsg {
  type: 'ACQUIRE_SEQUENCE';
  reqId: number;
  anatomy: AnatomyId;
  volumeId: VolumeId;
  sequenceId: string;
  sequenceName: string;
  params: SequenceParams;
  baseUrl: string;
}

const resolveWorkerUrl = (rawPath: string, baseUrl: string): string =>
  new URL(rawPath.replace(/^\/+/, ''), baseUrl).href;

type WorkerRequest = LoadAnatomyMsg | AcquireSequenceMsg;

const volumeCache = new Map<string, VolumeData>();
const tissueModelCache = new Map<VolumeId, TissueModel>();
const manifestCache = new Map<VolumeId, RegionManifest>();

const collectTransferables = (stacks: AcquiredStack[]): ArrayBuffer[] => {
  const buffers: ArrayBuffer[] = [];
  for (const st of stacks) {
    for (const sl of st.slices) {
      buffers.push(sl.data.buffer);
    }
  }
  return buffers;
};

const getOrLoadVolume = async (
  volumeId: VolumeId,
  contrast: ContrastType,
  url: string
): Promise<VolumeData> => {
  const key = `${volumeId}:${contrast}`;
  const cached = volumeCache.get(key);
  if (cached) return cached;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${resp.status}`);
  }
  const ab = await resp.arrayBuffer();
  const vol = parseNiftiGzBuffer(ab);
  volumeCache.set(key, vol);
  return vol;
};

const ensureTissueModel = async (
  volumeId: VolumeId,
  manifest: RegionManifest,
  baseUrl: string
): Promise<TissueModel> => {
  const cached = tissueModelCache.get(volumeId);
  if (cached) return cached;
  const irKind: 'FLAIR' | 'STIR' = volumeId === 'brain' ? 'FLAIR' : 'STIR';
  const [t1, t2, pd, ir] = await Promise.all([
    getOrLoadVolume(volumeId, 'T1', resolveWorkerUrl(manifest.files.T1, baseUrl)),
    getOrLoadVolume(volumeId, 'T2', resolveWorkerUrl(manifest.files.T2, baseUrl)),
    getOrLoadVolume(volumeId, 'PD', resolveWorkerUrl(manifest.files.PD, baseUrl)),
    getOrLoadVolume(volumeId, irKind, resolveWorkerUrl(manifest.files[irKind], baseUrl)),
  ]);
  const model = buildTissueModelFromVolumes({ t1, t2, pd, ir, irKind });
  tissueModelCache.set(volumeId, model);
  return model;
};

/** Combine cached PD, T1, and T2 volumes into a clinical Fast-GRE / bSSFP localizer source volume. */
const buildFlatScoutVolume = (volumeId: VolumeId): VolumeData => {
  const t1 = volumeCache.get(`${volumeId}:T1`)!;
  const t2 = volumeCache.get(`${volumeId}:T2`) ?? t1;
  const pd = volumeCache.get(`${volumeId}:PD`) ?? t1;
  const isBssfpScout =
    volumeId === 'cervical' ||
    volumeId === 'thoracic' ||
    volumeId === 'lumbar' ||
    volumeId === 'abdomen';
  const wPd = isBssfpScout ? 0.42 : 0.5;
  const wT1 = isBssfpScout ? 0.24 : 0.38;
  const wT2 = isBssfpScout ? 0.34 : 0.12;
  const n = t1.data.length;
  const out = new Int16Array(n);
  const d1 = t1.data;
  const d2 = t2.data;
  const dp = pd.data;
  let maxVal = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.round(wPd * dp[i] + wT1 * d1[i] + wT2 * d2[i]);
    const clamped = v < 0 ? 0 : v > 4095 ? 4095 : v;
    out[i] = clamped;
    if (clamped > maxVal) maxVal = clamped;
  }
  return {
    dims: [...t1.dims] as [number, number, number],
    spacingMm: [...t1.spacingMm] as [number, number, number],
    voxelToWorld: [...t1.voxelToWorld] as VolumeData['voxelToWorld'],
    worldToVoxel: [...t1.worldToVoxel] as VolumeData['worldToVoxel'],
    data: out,
    minVal: 0,
    maxVal: Math.max(1, maxVal),
  };
};

/** Apply 1 pass of a gentle separable 2D 3-tap filter for authentic clinical localizer softness. */
const applyScoutBlur = (data: Float32Array, w: number, h: number) => {
  const k0 = 0.18;
  const k1 = 0.64;
  const tmp = new Float32Array(data.length);

  // Horizontal pass
  for (let r = 0; r < h; r++) {
    const off = r * w;
    for (let c = 0; c < w; c++) {
      const c_1 = Math.max(0, c - 1);
      const c1 = Math.min(w - 1, c + 1);
      tmp[off + c] =
        data[off + c_1] * k0 +
        data[off + c] * k1 +
        data[off + c1] * k0;
    }
  }

  // Vertical pass
  for (let r = 0; r < h; r++) {
    const r_1 = Math.max(0, r - 1) * w;
    const r0 = r * w;
    const r1 = Math.min(h - 1, r + 1) * w;
    for (let c = 0; c < w; c++) {
      data[r0 + c] =
        tmp[r_1 + c] * k0 +
        tmp[r0 + c] * k1 +
        tmp[r1 + c] * k0;
    }
  }
};

/** Zero-anchored muted GRE contrast compression (~134/255 max at default W/L) with subtle Rician grain. */
const applyScoutMuteAndNoise = (
  data: Float32Array,
  w: number,
  h: number,
  sliceIndex: number,
  pHigh: number
) => {
  const denom = Math.max(300, pHigh);
  let seed = (w * 73856093) ^ (h * 19349663) ^ ((sliceIndex + 1) * 83492791) ^ 0x51a7b3;
  const rng = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    const t = Math.max(0, Math.min(1, v / denom));
    const muted = 1780 * Math.pow(t, 0.9);
    const fg = Math.max(0, Math.min(1, (v - 30) / 100));
    const sigma = 6 + 14 * fg;
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    const mag = Math.sqrt(-2 * Math.log(u1)) * sigma;
    const ang = 6.283185307179586 * u2;
    const re = muted + mag * Math.cos(ang);
    const im = mag * Math.sin(ang);
    data[i] = Math.sqrt(re * re + im * im);
  }
};

const scoutPrefix = (volumeId: VolumeId): string => {
  switch (volumeId) {
    case 'cervical':
      return 'Cervical Scout';
    case 'thoracic':
      return 'Thoracic Scout';
    case 'lumbar':
      return 'Lumbar Scout';
    case 'brain':
      return 'Brain Scout';
    case 'shoulder':
      return 'Shoulder Scout';
    case 'knee':
      return 'Knee Scout';
    case 'abdomen':
      return 'Abdomen Scout';
  }
};

const buildScoutStack = (
  vol: VolumeData,
  anatomy: AnatomyId,
  volumeId: VolumeId,
  manifest: RegionManifest,
  plane: StandardPlane
): AcquiredStack => {
  const [ex, ey, ez] = manifest.extentMm;

  // Shared square localizer FOV guarantees identical pxPerMm scale across Sag/Cor/Ax scouts
  // so anatomical dimensions match across all 3 viewports (e.g. Brain height on Sag vs Cor).
  const sharedScoutFovMm = Math.round(Math.max(ex, ey, ez) * 1.05);
  const fovRead = sharedScoutFovMm;
  const fovPhase = sharedScoutFovMm;

  let extentAlongNormal = ez;
  if (plane === 'sagittal') {
    extentAlongNormal =
      volumeId === 'cervical' || volumeId === 'thoracic' || volumeId === 'lumbar'
        ? Math.min(ex, 160)
        : ex;
  } else if (plane === 'coronal') {
    extentAlongNormal = ey;
  } else {
    extentAlongNormal = ez;
  }

  // Calibrated MRI Master / Siemens Fast-GRE & bSSFP localizer resolution
  const scoutMatrix = sharedScoutFovMm >= 260 ? 168 : 152;
  const outW = scoutMatrix;
  const outH = scoutMatrix;

  const numSlices = 21;
  const sliceThickness = 5.5;
  const spacing = Math.max(sliceThickness, extentAlongNormal / Math.max(1, numSlices - 1));
  const geom = {
    ...createStandardGeometry(plane, Math.round(fovRead), Math.round(fovPhase)),
    center: [0, 0, 0] as [number, number, number],
    numSlices,
    sliceThickness,
    sliceGap: Math.max(0, spacing - sliceThickness),
  };

  const prefix = scoutPrefix(volumeId);
  const planeLabel = plane === 'sagittal' ? 'Sag' : plane === 'coronal' ? 'Cor' : 'Ax';
  const label = `${prefix} - ${planeLabel}`;

  const stack = resliceStack(
    vol,
    {
      trMs: 12,
      teMs: 4,
      tiMs: 0,
      etl: 1,
      concatenations: 1,
      geometry: geom,
      baseMatrix: scoutMatrix,
      nex: 1,
      phaseOversampling: 0,
    },
    {
      sequenceId: `scout-${plane}`,
      sequenceName: label,
      anatomy,
      volumeId,
      isScout: true,
      disableNoise: true,
      disableWrap: true,
      maxThicknessTaps: 5,
      forceOutW: outW,
      forceOutH: outH,
    }
  );

  // Pass 1: gentle 3-tap softening and central-slice foreground upper percentile sampling
  const pool: number[] = [];
  for (const sl of stack.slices) {
    applyScoutBlur(sl.data, sl.width, sl.height);
    if (sl.index >= Math.floor(numSlices * 0.25) && sl.index <= Math.ceil(numSlices * 0.75)) {
      const step = Math.max(1, Math.floor(sl.data.length / 400));
      for (let i = 0; i < sl.data.length; i += step) {
        if (sl.data[i] > 90) pool.push(sl.data[i]);
      }
    }
  }
  let pHigh = 2800;
  if (pool.length > 40) {
    pool.sort((a, b) => a - b);
    pHigh = pool[Math.floor(pool.length * 0.985)];
  }

  // Pass 2: zero-anchored muted GRE contrast compression with subtle Rician grain
  for (const sl of stack.slices) {
    applyScoutMuteAndNoise(sl.data, sl.width, sl.height, sl.index, pHigh);
  }

  // Calibrated wide clinical localizer default Window/Level
  stack.autoWindow = 3400;
  stack.autoLevel = 1700;

  return stack;
};

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'LOAD_ANATOMY') {
      const { reqId, anatomy, volumeId, baseUrl } = msg;
      let manifest = manifestCache.get(volumeId);
      if (!manifest) {
        const manifestUrl = resolveWorkerUrl(`volumes/${volumeId}/manifest.json`, baseUrl);
        const mResp = await fetch(manifestUrl);
        if (!mResp.ok) {
          throw new Error(`Failed to fetch manifest for ${volumeId}: HTTP ${mResp.status}`);
        }
        manifest = (await mResp.json()) as RegionManifest;
        manifestCache.set(volumeId, manifest);
      }

      await ensureTissueModel(volumeId, manifest, baseUrl);

      const scoutVol = buildFlatScoutVolume(volumeId);

      const sagittal = buildScoutStack(scoutVol, anatomy, volumeId, manifest, 'sagittal');
      const coronal = buildScoutStack(scoutVol, anatomy, volumeId, manifest, 'coronal');
      const axial = buildScoutStack(scoutVol, anatomy, volumeId, manifest, 'axial');

      const transferables = collectTransferables([sagittal, coronal, axial]);
      (self as unknown as Worker).postMessage(
        {
          type: 'ANATOMY_LOADED',
          reqId,
          anatomy,
          volumeId,
          manifest,
          scouts: { sagittal, coronal, axial },
        },
        transferables
      );
      return;
    }

    if (msg.type === 'ACQUIRE_SEQUENCE') {
      const { reqId, anatomy, volumeId, sequenceId, sequenceName, params, baseUrl } = msg;
      const manifest = manifestCache.get(volumeId);
      if (!manifest) throw new Error(`Volume ${volumeId} not loaded in worker`);
      const model = await ensureTissueModel(volumeId, manifest, baseUrl);

      const synthVol = synthesizeVolumeForParams(model, {
        trMs: params.trMs,
        teMs: params.teMs,
        tiMs: params.tiMs,
        etl: params.etl,
      });

      const stack = resliceStack(synthVol, params, {
        sequenceId,
        sequenceName,
        anatomy,
        volumeId,
      });
      const transferables = collectTransferables([stack]);
      (self as unknown as Worker).postMessage(
        {
          type: 'SEQUENCE_ACQUIRED',
          reqId,
          stack,
        },
        transferables
      );
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({
      type: 'ERROR',
      reqId: msg.reqId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
