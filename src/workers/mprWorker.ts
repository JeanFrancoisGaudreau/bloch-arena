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

/** Apply gentle separable 2D 5-tap Gaussian softening so scouts look like lower-res clinical localizers. */
const applyScoutSoftening = (data: Float32Array, w: number, h: number) => {
  const k0 = 0.06136;
  const k1 = 0.24477;
  const k2 = 0.38774;
  const tmp = new Float32Array(data.length);

  // Horizontal pass
  for (let r = 0; r < h; r++) {
    const off = r * w;
    for (let c = 0; c < w; c++) {
      const c_2 = Math.max(0, c - 2);
      const c_1 = Math.max(0, c - 1);
      const c1 = Math.min(w - 1, c + 1);
      const c2 = Math.min(w - 1, c + 2);
      tmp[off + c] =
        data[off + c_2] * k0 +
        data[off + c_1] * k1 +
        data[off + c] * k2 +
        data[off + c1] * k1 +
        data[off + c2] * k0;
    }
  }

  // Vertical pass
  for (let r = 0; r < h; r++) {
    const r_2 = Math.max(0, r - 2) * w;
    const r_1 = Math.max(0, r - 1) * w;
    const r0 = r * w;
    const r1 = Math.min(h - 1, r + 1) * w;
    const r2 = Math.min(h - 1, r + 2) * w;
    for (let c = 0; c < w; c++) {
      data[r0 + c] =
        tmp[r_2 + c] * k0 +
        tmp[r_1 + c] * k1 +
        tmp[r0 + c] * k2 +
        tmp[r1 + c] * k1 +
        tmp[r2 + c] * k0;
    }
  }

  // Subtle deterministic scout Rician grain (sigma ~ 28)
  let seed = (w * 73856093) ^ (h * 19349663) ^ 0x51a7b3;
  const rng = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const sigma = 28;
  for (let i = 0; i < data.length; i++) {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    const mag = Math.sqrt(-2 * Math.log(u1)) * sigma;
    const ang = 6.283185307179586 * u2;
    const re = data[i] + mag * Math.cos(ang);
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

  let extentAlongNormal = ez;
  let fovRead = ex * 1.04;
  let fovPhase = ey * 1.04;
  if (plane === 'sagittal') {
    extentAlongNormal =
      volumeId === 'cervical' || volumeId === 'thoracic' || volumeId === 'lumbar'
        ? Math.min(ex, 160)
        : ex;
    fovRead = ey * 1.04;
    fovPhase = ez * 1.04;
  } else if (plane === 'coronal') {
    extentAlongNormal = ey;
    fovRead = ex * 1.04;
    fovPhase = ez * 1.04;
  } else {
    extentAlongNormal = ez;
    fovRead = ex * 1.04;
    fovPhase = ey * 1.04;
  }

  // Lower-resolution soft clinical localizers across ALL exams (cap longest axis at 108 px)
  const longestMm = Math.max(fovRead, fovPhase);
  const pxScale = Math.min(1, 108 / Math.max(1, longestMm));
  const outW = Math.max(64, Math.round(fovRead * pxScale));
  const outH = Math.max(64, Math.round(fovPhase * pxScale));

  const numSlices = 23;
  const sliceThickness = 5.0;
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
  const isT2Scout = volumeId === 'cervical' || volumeId === 'thoracic' || volumeId === 'lumbar' || volumeId === 'knee';

  const stack = resliceStack(
    vol,
    {
      trMs: isT2Scout ? 3500 : 550,
      teMs: isT2Scout ? 90 : 12,
      tiMs: 0,
      etl: isT2Scout ? 12 : 1,
      concatenations: 1,
      geometry: geom,
      baseMatrix: 128,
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
      maxThicknessTaps: 3,
      forceOutW: outW,
      forceOutH: outH,
    }
  );

  // Soften every scout slice + recompute auto W/L
  const pool: number[] = [];
  for (const sl of stack.slices) {
    applyScoutSoftening(sl.data, sl.width, sl.height);
    if (sl.index >= Math.floor(numSlices * 0.25) && sl.index <= Math.ceil(numSlices * 0.75)) {
      const step = Math.max(1, Math.floor(sl.data.length / 400));
      for (let i = 0; i < sl.data.length; i += step) {
        if (sl.data[i] > 40) pool.push(sl.data[i]);
      }
    }
  }
  if (pool.length > 40) {
    pool.sort((a, b) => a - b);
    const pLow = pool[Math.floor(pool.length * 0.03)];
    const pHigh = pool[Math.floor(pool.length * 0.985)];
    stack.autoWindow = Math.max(250, Math.round(pHigh - pLow * 0.45));
    stack.autoLevel = Math.max(120, Math.round((pHigh + pLow * 0.3) * 0.5));
  }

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

      const scoutContrast: ContrastType =
        volumeId === 'cervical' ||
        volumeId === 'thoracic' ||
        volumeId === 'lumbar' ||
        volumeId === 'knee'
          ? 'T2'
          : 'T1';
      const scoutVol =
        volumeCache.get(`${volumeId}:${scoutContrast}`) ??
        volumeCache.get(`${volumeId}:T1`)!;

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
